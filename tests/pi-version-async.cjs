/* 离线异步探测。慢进程用当前 Node 启动，其余边界用可控的进程或 Promise。 */
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { test, before } = require('node:test');

let createPiVersion, createPiVersionProbeAsync, createPiUpdate, PI_PACKAGE;
before(async () => {
  ({ createPiVersion, createPiVersionProbeAsync } = await import('../server/pi-version.js'));
  ({ createPiUpdate, PI_PACKAGE } = await import('../server/pi-update.js'));
});

function cachedUpdater(version) {
  let requests = 0;
  const update = createPiUpdate({
    env: {},
    readVersion: version.readAsync,
    fetchImpl: async () => {
      requests++;
      return Response.json({ ok: true, version: '1.2.4', packageName: PI_PACKAGE });
    },
  });
  return { update, requests: () => requests };
}

test('远端命中缓存，三个并发检查只启动一次慢 CLI，10ms 定时器在结果返回前执行', async t => {
  let launches = 0;
  let installed = '1.2.3';
  const version = createPiVersion({
    probeVersionAsync: createPiVersionProbeAsync({
      launcher: args => {
        launches++;
        assert.deepEqual(args, ['--version']);
        return {
          command: process.execPath,
          spawnArgs: ['-e', `setTimeout(() => console.log("${installed}"), 200)`],
          shell: false,
        };
      },
    }),
  });
  const { update, requests } = cachedUpdater(version);
  assert.equal((await update.readStatus()).currentVersion, '1.2.3');
  assert.equal(launches, 1);
  launches = 0;
  const start = performance.now();
  let timerMs = null;
  const timer = setTimeout(() => { timerMs = performance.now() - start; }, 10);
  t.after(() => clearTimeout(timer));
  const results = await Promise.all([update.readStatus(), update.readStatus(), update.readStatus()]);
  const elapsedMs = performance.now() - start;
  t.diagnostic(`CLI=${launches}, remote=${requests()}, timer=${timerMs}ms, checks=${elapsedMs}ms`);
  assert.notEqual(timerMs, null);
  assert.equal(launches, 1);
  for (const status of results) {
    assert.equal(status.cached, true);
    assert.equal(status.currentVersion, '1.2.3');
    assert.equal(status.updateAvailable, true);
  }
  installed = '1.2.4';
  const upgraded = await update.readStatus();
  assert.equal(upgraded.currentVersion, installed);
  assert.equal(upgraded.updateAvailable, false);
  assert.equal(launches, 2);
  assert.equal(requests(), 1);
});

test('可信 package.json 在 TTL 内识别外部升级，畸形版本保留证据且不启动 CLI', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-version-async-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = version => fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
  let probes = 0;
  const version = createPiVersion({
    resolvePackageDir: () => dir,
    probeVersionAsync: () => { probes++; return '9.9.9'; },
    now: () => 1000,
  });
  const { update, requests } = cachedUpdater(version);
  write('1.2.3');
  assert.equal((await update.readStatus()).updateAvailable, true);
  write('1.2.4');
  assert.equal((await update.readStatus()).currentVersion, '1.2.4');
  assert.equal(requests(), 1);
  assert.equal(version.read().source, 'package.json');
  write('invalid');
  assert.equal((await version.readAsync({ force: true })).status, 'malformed');
  assert.equal(probes, 0);
});

test('异步探测失败后下次检查立即重试，继续复用远端缓存', async () => {
  let calls = 0;
  const version = createPiVersion({ probeVersionAsync: async () => {
    if (++calls === 1) throw new Error('failed');
    return '1.2.3';
  } });
  const { update, requests } = cachedUpdater(version);
  assert.equal((await update.readStatus()).errorCode, 'version-unknown');
  assert.equal((await update.readStatus()).currentVersion, '1.2.3');
  assert.equal(calls, 2);
  assert.equal(requests(), 1);
});

test('异步读取不调用旧同步探测，既有 read() 仍可独立使用', async () => {
  let calls = 0;
  const version = createPiVersion({ probeVersion: () => { calls++; return '1.2.3'; } });
  assert.equal((await version.readAsync()).status, 'unknown');
  assert.equal(calls, 0);
  assert.equal(version.read().value, '1.2.3');
  assert.equal(calls, 1);
});

function pendingVersions() {
  let key = 'A';
  let syncCalls = 0;
  const pending = [];
  const version = createPiVersion({
    identityKey: () => key,
    probeVersion: () => { syncCalls++; return '1.0.0'; },
    probeVersionAsync: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })),
  });
  return { version, pending, change: value => { key = value; }, syncCalls: () => syncCalls };
}

test('并发强制读取共享同一探测，诊断同步读取避免再启动 CLI', async () => {
  const { version, pending, syncCalls } = pendingVersions();
  const first = version.readAsync();
  const second = version.readAsync({ force: true });
  assert.equal(version.read().status, 'unknown');
  assert.equal(syncCalls(), 0);
  assert.equal(pending.length, 1);
  pending[0].resolve('1.2.3');
  assert.equal((await first).value, '1.2.3');
  assert.deepEqual(await second, version.read());
  assert.equal(syncCalls(), 0);
});

test('探测期间身份变化，迟到结果既不返回版本也不缓存', async () => {
  const { version, pending, change } = pendingVersions();
  const old = version.readAsync();
  change('B');
  pending[0].resolve('1.0.0');
  assert.equal((await old).status, 'unknown');
  assert.equal(version.peek(), null);
});

for (const operation of ['reset', 'A → B → A']) {
  test(`${operation} 后旧探测同 key 迟到，无法覆盖新缓存`, async () => {
    const { version, pending, change } = pendingVersions();
    const old = version.readAsync();
    if (operation === 'reset') version.reset();
    else {
      change('B');
      assert.equal(version.peek(), null);
      change('A');
    }
    assert.equal(pending[0].signal.aborted, true);
    const fresh = version.readAsync();
    pending[1].resolve('2.0.0');
    assert.equal((await fresh).value, '2.0.0');
    pending[0].resolve('1.0.0');
    assert.equal((await old).status, 'unknown');
    assert.equal(version.peek().value, '2.0.0');
  });
}

test('peek 不泄露内部 key，不复用过期或跨身份缓存', async () => {
  let key = 'A';
  let now = 0;
  const version = createPiVersion({
    identityKey: () => key,
    now: () => now,
    ttlMs: 10,
    probeVersionAsync: async () => '1.2.3',
  });
  await version.readAsync();
  assert.equal('key' in version.peek(), false);
  now = 10;
  assert.equal(version.peek(), null);
  await version.readAsync();
  key = 'B';
  assert.equal(version.peek(), null);
  key = 'A';
  assert.equal(version.peek(), null);
});

function fakeProbe(options = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const killed = [];
  const probe = createPiVersionProbeAsync({
    launcher: () => ({ command: 'fixture', spawnArgs: ['--version'], shell: false }),
    spawnProcess: () => child,
    killProcess: proc => killed.push(proc),
    ...options,
  });
  return { child, killed, probe };
}

for (const reason of ['timeout', 'reset', 'error', 'overflow']) {
  test(`${reason} 结束进程树、关闭输出并只结算一次`, async () => {
    const { child, killed, probe } = fakeProbe({ timeoutMs: reason === 'timeout' ? 20 : 8000, maxOutputBytes: 8 });
    const version = createPiVersion({ probeVersionAsync: probe });
    const result = version.readAsync();
    child.stdout.write('1.2.3');
    if (reason === 'reset') version.reset();
    if (reason === 'error') child.emit('error', new Error('failed'));
    if (reason === 'overflow') child.stderr.write('溢出');
    assert.equal((await result).status, 'unknown');
    child.emit('close', 0);
    assert.deepEqual(killed, [child]);
    assert.equal(child.stdout.destroyed, true);
    assert.equal(child.stderr.destroyed, true);
  });
}

test('非零退出即使输出版本也按失败处理', async () => {
  const { child, probe } = fakeProbe();
  const result = probe();
  child.stdout.write('1.2.3');
  child.emit('close', 1);
  assert.equal(await result, null);
});

test('系统工具不可用时，超时探测仍能终止真实 CLI 并返回未知', async t => {
  const { killTree } = await import('../server/agents/cli.js');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-no-taskkill-'));
  t.after(() => fs.rmdirSync(empty));
  let closed;
  const probe = createPiVersionProbeAsync({
    launcher: () => ({ command: process.execPath, spawnArgs: ['-e', 'setTimeout(() => {}, 5000)'] }),
    timeoutMs: 50,
    spawnProcess: (...args) => {
      const child = spawn(...args);
      closed = once(child, 'close');
      return child;
    },
    killProcess: (child, opts) => {
      // 仅在同步创建 taskkill 子进程时隔离搜索目录，禁止修改用户 PATH。
      const previous = process.env.PATH;
      try {
        process.env.PATH = empty;
        killTree(child, opts);
      } finally {
        if (previous === undefined) delete process.env.PATH;
        else process.env.PATH = previous;
      }
    },
  });
  assert.equal(await probe(), null);
  const [code, signal] = await closed;
  assert.ok(signal || code !== 0, 'CLI 应被终止，不能等到其自然结束');
});

test('启动失败或入口不可用时返回未知，不尝试另一个入口', async () => {
  let fallback = 0;
  const unavailable = fakeProbe({ launcher: () => null, resolveEntry: () => { fallback++; } });
  assert.equal(await unavailable.probe(), null);
  assert.equal(fallback, 0);
  const failed = fakeProbe({ spawnProcess: () => { throw new Error('failed'); } });
  assert.equal(await failed.probe(), null);
});
