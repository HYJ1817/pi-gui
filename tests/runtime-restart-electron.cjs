'use strict';
// Windows-only, offline. Run with node tests/runtime-restart-electron.cjs.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

function launch() {
  assert.equal(process.platform, 'win32', 'Requires Windows Job Objects');
  const root = require('./fixtures/test-temp.cjs').testTemp('pi-runtime-restart-', { evidence: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(Path|PATHEXT|COMSPEC|SystemRoot|WINDIR|SystemDrive|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(name)));
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'PI_CODING_AGENT_DIR', 'PI_GUI_DATA']) {
    env[key] = path.join(root, key);
    fs.mkdirSync(env[key]);
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = path.join(root, 'gitconfig');
  env.RESTART_NODE = process.execPath;
  // The Windows sandbox needs a copy in the accessible fixture directory.
  const engine = path.join(root, 'engine');
  fs.cpSync(path.dirname(require('electron')), engine, { recursive: true });
  const file = path.join(root, 'report.json');
  console.log('Runtime restart evidence', file);
  const child = spawnSync(path.join(engine, 'electron.exe'), [
    '--user-data-dir=' + path.join(root, 'profile/userData'), '--disable-background-networking',
    '--disable-component-update', '--disable-sync', __filename,
  ], { cwd: root, env, windowsHide: true, timeout: 150000, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    console.error('Electron restart qualification failed', child.status ?? child.signal);
    process.exitCode = 1;
    return;
  }
  const result = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(result.passed && result.disposed && result.sandboxed);
  assert.deepEqual(result.cases.map(c => c.name), ['cancel', 'stale-ready', 'confirm', 'idle', 'replacement', 'revision']);
  console.log('Runtime restart Windows Electron 6/6', result.cases);
}

// The owner is the real Process manager. A private pipe and matching writer
// in the file independently witness the managed child, without PID polling.
async function withCounter({ cwd, until, now }, manager, evidence, exercise, previous) {
  const name = previous?.name || 'restart-' + randomUUID();
  const file = path.join(cwd, name + '.jsonl');
  if (!previous) fs.copyFileSync(path.join(__dirname, 'fixtures/runtime-restart-electron-counter.cjs'), path.join(cwd, name + '.cjs'));
  const offset = previous ? fs.statSync(file).size : 0;
  // Only count fully written lines. The guardian may stop a writer mid-record.
  const records = () => fs.existsSync(file) ? fs.readFileSync(file).subarray(offset).toString().split('\n').slice(0, -1).map(line => JSON.parse(line)) : [];
  const ticks = () => records().filter(r => Number.isInteger(r.n)).length;
  let writer = '', peer;
  evidence.connections = 0;
  const pipe = net.createServer(socket => {
    if (++evidence.connections !== 1) return socket.destroy();
    peer = socket;
    socket.setEncoding('utf8');
    socket.on('data', chunk => { writer += chunk; });
    socket.on('error', () => {}); // Termination can reset the named pipe.
    socket.once('close', () => { evidence.disconnectedMs = now(); evidence.atDisconnect = ticks(); });
  });
  try {
    await new Promise((resolve, reject) => {
      pipe.once('error', reject);
      pipe.listen('\\\\.\\pipe\\' + name, resolve);
    });
    const generation = manager.snapshot().generation;
    const { process: task } = previous ? await manager.action('restart', previous.identity, generation) : await manager.action('start', {
      command: process.env.RESTART_NODE, args: [name + '.cjs'], ready: { type: 'log', marker: 'tick 1', timeoutMs: 15000 },
    }, generation);
    const identity = { id: task.id, revision: task.revision };
    const status = await manager.action('status', { ...identity, waitReady: true }, generation);
    assert.equal(status.process.state, 'ready');
    await until(() => writer && ticks() >= 2 && records()[0].writer === writer, 'child identity and progress');
    assert.notEqual(writer, previous?.writer);
    await exercise(ticks, identity);
    await until(() => evidence.disconnectedMs && manager.snapshot().activeCount === 0, 'child exit and guardian cleanup');
    const rows = records();
    evidence.ticks = ticks();
    evidence.done = rows.at(-1)?.n === 'done';
    assert.equal(evidence.connections, 1);
    assert.equal(evidence.atDisconnect, evidence.ticks);
    assert.ok(rows.every(r => r.writer === writer));
    assert.deepEqual(rows.map(r => r.n), Array.from({ length: evidence.ticks }, (_, i) => i + 1).concat(evidence.done ? ['done'] : []));
    return { name, identity, writer };
  } finally {
    peer?.destroy();
    pipe.close();
  }
}

async function exercise(host) {
  const { registry, current, report, page, until, now, flush, sessionId, capture } = host;
  const id = current().conversationId;
  const adapter = () => registry.getAdapter(current().owner);
  const view = () => page(id => {
    const layer = document.getElementById('confirmLayer');
    const box = document.querySelector('.runtime-processes');
    const restart = [...document.querySelectorAll('.runtime-controls button')].find(b => /^(重启|Restart)$/.test(b.innerText));
    return { prompts: panel.prompts, asking: !layer.hidden, message: layer.innerText,
      enabled: !!restart?.getClientRects().length && !restart.disabled, generation: panel.runtimeStore.get(id)?.owner?.runtimeGeneration,
      readyRow: !!box?.querySelector('.wt-row') && /\bready\b/.test(box.innerText),
      rowActions: box?.querySelectorAll('.wt-row button').length, grant: /允许此会话的 Process|Allow Process for this session/.test(box?.innerText),
      revoke: /禁用 Process|Disable Process/.test(box?.innerText) };
  }, id);
  async function click(selector, label) {
    await until(() => page((selector, pattern) => {
      const buttons = [...document.querySelectorAll(selector + ' button')].filter(b => !b.disabled && b.getClientRects().length &&
        new RegExp(pattern, 'i').test((b.getAttribute('aria-label') || b.innerText).trim()));
      if (buttons.length !== 1) return false;
      buttons[0].click();
      return true;
    }, selector, label.source), 'button ' + label);
  }
  const processes = () => click('.runtime-controls', /^(开发进程|Development processes)$/);
  const calls = (action, from) => report.calls.slice(from).filter(call => call.action === action);
  async function enableCounter() {
    const manager = adapter().managed.manager;
    assert.equal(manager.snapshot().enabled, false);
    await processes();
    await click('.runtime-processes', /^(允许此会话的 Process|Allow Process for this session)$/);
    await until(async () => manager.snapshot().enabled && (await view()).revoke, 'granted permission');
    return manager;
  }

  async function restart(name, item, ticks, identity) {
    const old = adapter(), manager = old.managed.manager, owner = current().owner;
    const before = await view();
    const active = !!ticks;
    assert.equal(current().activity, 'idle');
    assert.ok(before.generation && before.generation === owner.runtimeGeneration);
    assert.equal(before.readyRow, name !== 'idle');
    item.readyRow = before.readyRow;
    item.initialActions = before.rowActions;
    if (before.readyRow) assert.ok(item.initialActions > 0);
    await capture('before-' + name);
    item.active = manager.snapshot().activeCount;
    assert.equal(item.active, active ? 1 : 0);
    const from = report.calls.length;
    if (active) item.atClick = ticks();
    await click('.runtime-controls', /^(重启|Restart)$/);
    const first = await until(async () => {
      const ui = await view();
      return ui.asking || calls('restart', from).some(r => r.status) ? ui : null;
    }, 'restart decision');
    if (active && !first.asking) {
      item.probes = calls('restart-impact', from).length;
      item.requests = calls('restart', from).length;
      item.prompts = first.prompts - before.prompts;
      assert.equal(calls('restart', from)[0].status, 200, 'unexpected rejection before confirmation');
      await until(() => item.disconnectedMs && old.cleanupConfirmed(), 'premature interruption');
      item.ticks = ticks();
      item.oldCleanup = old.cleanupConfirmed();
      assert.fail('受管进程仍在运行，确认前已重启');
    }
    assert.equal(first.asking, active, 'unaffected work must not prompt');
    if (active) {
      await capture('confirm-' + name);
      assert.match(first.message, /进程|process/i);
      assert.match(first.message, /停止|中断|结束|stop|interrupt/i);
      assert.ok(calls('restart-impact', from).some(r => r.status === 200 && r.current), 'prompt before impact result');
      item.atPrompt = ticks();
      await until(() => ticks() > item.atPrompt, 'ordinary progress while deciding');
      item.atDecision = ticks();
      assert.equal(manager.snapshot().activeCount, 1);
      const task = manager.snapshot().processes.find(p => p.id === identity.id);
      assert.equal(task?.revision, identity.revision);
      assert.equal(calls('restart', from).length, 0, 'restart before decision');
      await click('#confirmCard[role="dialog"]', name === 'cancel' ? /^(取消|Cancel)$/ : /重启|restart|^(确认|继续|Confirm|Continue)$/);
      await until(async () => !(await view()).asking, 'dismiss confirmation');
    }
    if (name === 'cancel') {
      await until(() => item.disconnectedMs && manager.snapshot().activeCount === 0, 'natural completion');
      const task = manager.snapshot().processes.find(p => p.id === identity.id);
      item.exitCode = task?.exitCode;
      assert.ok(task?.cleanupConfirmed && item.exitCode === 0 && task.revision === identity.revision);
      assert.deepEqual(current().owner, owner);
      assert.ok(adapter() === old);
      assert.equal(old.cleanupConfirmed(), false);
    } else {
      const result = await until(async () => {
        assert.equal((await view()).asking, false, 'unexpected confirmation');
        return calls('restart', from).find(r => r.status);
      }, 'restart response');
      assert.equal(result.status, 200);
      await until(() => current().lifecycle === 'ready' && current().owner?.sessionId === sessionId &&
        current().owner.runtimeGeneration !== owner.runtimeGeneration, 'new runtime binding');
      await flush();
      await until(async () => {
        const ui = await view();
        return ui.enabled && ui.generation === current().owner.runtimeGeneration;
      }, 'new panel owner');
      item.oldCleanup = old.cleanupConfirmed();
      item.replaced = current().conversationId === id && adapter().managed.manager !== manager;
      assert.equal(item.oldCleanup, true);
      assert.equal(item.replaced, true);
      assert.equal(manager.snapshot().activeCount, 0);
      const after = await view();
      item.oldActions = after.rowActions;
      assert.equal(item.oldActions, 0, 'old process actions retained before manual refresh');
      assert.equal(after.revoke, false);
      item.readable = (await registry.read(current().owner, { type: 'get_state' })).sessionId === sessionId;
      assert.equal(item.readable, true);
      await processes();
      await until(async () => (await view()).grant, 'new manager available without permission');
      await capture('after-' + name);
      const fresh = adapter().managed.manager.snapshot();
      assert.ok(!fresh.enabled && !fresh.activeCount && !fresh.processes.length);
    }
    const requests = calls('restart', from), probes = calls('restart-impact', from);
    item.prompts = (await view()).prompts - before.prompts;
    item.requests = requests.length;
    item.probes = probes.length;
    item.checkedMs = now();
    assert.equal(item.prompts, active ? 1 : 0);
    assert.equal(item.requests, name === 'cancel' ? 0 : 1);
    assert.ok(probes.length && probes.every(r => r.status === 200 && r.current));
    assert.ok(requests.every(r => r.current && r.ms >= probes[0].replyMs));
  }

  await until(async () => (await view()).enabled, 'initial panel');
  for (const name of ['cancel', 'stale-ready', 'confirm', 'idle']) {
    const item = { name };
    report.cases.push(item);
    if (name === 'cancel' || name === 'confirm') {
      const manager = await enableCounter();
      await withCounter(host, manager, item, async (ticks, identity) => {
        await processes();
        await until(async () => (await view()).readyRow, 'ready row');
        await restart(name, item, ticks, identity);
      });
      if (name === 'cancel') {
        assert.ok(item.done && item.ticks === 60 && item.ticks > item.atDecision);
      } else {
        assert.ok(!item.done && item.ticks >= item.atDecision && item.ticks < 60);
      }
    } else {
      // Do not refresh after natural completion. The panel still holds 'ready'.
      await restart(name, item);
    }
  }
  // Same count, different live process. Consent for the first writer must
  // never terminate the second, even if the panel still shows the first row.
  const manager = await enableCounter(), owner = current().owner;
  for (const name of ['replacement', 'revision']) {
    const item = { name, original: {}, replacement: {} };
    report.cases.push(item);
    const from = report.calls.length, before = await view();
    const first = await withCounter(host, manager, item.original, async ticks => {
      await processes();
      await until(async () => (await view()).readyRow, 'original row');
      await click('.runtime-controls', /^(重启|Restart)$/);
      await until(async () => (await view()).asking, 'original prompt');
      assert.equal(manager.snapshot().activeCount, 1);
      item.original.atPrompt = ticks();
    });
    assert.ok(item.original.done && item.original.ticks === 60);
    await withCounter(host, manager, item.replacement, async (ticks, identity) => {
      item.sameId = identity.id === first.identity.id;
      assert.equal(item.sameId, name === 'revision');
      if (item.sameId) assert.equal(identity.revision, first.identity.revision + 1);
      assert.equal(manager.snapshot().activeCount, 1);
      assert.equal(calls('restart', from).length, 0);
      assert.equal((await view()).asking, true);
      item.replacement.atDecision = ticks();
      await click('#confirmCard[role="dialog"]', /重启|restart/);
      const response = await until(() => calls('restart', from).find(r => r.status), 'old consent rejected');
      item.status = response.status;
      assert.equal(response.status, 409);
      await until(async () => (await view()).enabled && await page(() =>
        [...document.querySelectorAll('.wt-notice')].some(n => n.getClientRects().length &&
          /工作已有变化，未重启|Session activity changed/.test(n.innerText))), 'visible retry notice');
      assert.equal(manager.snapshot().activeCount, 1);
    }, name === 'revision' ? first : null);
    assert.ok(item.replacement.done && item.replacement.ticks === 60);
    assert.deepEqual(current().owner, owner);
    assert.equal(adapter().managed.manager, manager);
    item.prompts = (await view()).prompts - before.prompts;
    item.requests = calls('restart', from).length;
    item.probes = calls('restart-impact', from).length;
    assert.deepEqual([item.prompts, item.requests, item.probes], [1, 1, 1]);
  }
  assert.equal(calls('restart', 0).length, 5);
  assert.ok(!report.calls.some(c => c.action === 'close' || ['restart', 'stop'].includes(c.process)));
}

if (!process.versions.electron) launch();
else {
  const { app } = require('electron');
  require('./fixtures/runtime-restart-electron-host.cjs').run(exercise).then(() => app.exit(0), error => {
    console.error(error);
    app.exit(1);
  });
}
