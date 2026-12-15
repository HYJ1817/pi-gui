const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { npmShim } = require('./fixtures/pi-npm-shim.cjs');

async function fixture(t) {
  const { createEnvironmentStore, NODE_LTS, GIT_MINIGIT } = await import('../server/environment-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-environment-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { PATH: 'fixture-system-path', PI_GUI_RUNTIME_DIR: path.join(root, 'runtime') };
  const options = { dataDir: path.join(root, 'data'), env };
  return { root, options, store: createEnvironmentStore(options), createEnvironmentStore, NODE_LTS, GIT_MINIGIT };
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'fixture');
}

function installPi(prefix, version, { name = '@earendil-works/pi-coding-agent', shimTarget = 'dist/bundle/cli.js' } = {}) {
  const packageDir = path.join(prefix, 'node_modules', '@earendil-works', 'pi-coding-agent');
  const bin = path.join(prefix, 'pi.cmd');
  const cli = 'dist/bundle/cli.js';
  touch(path.join(packageDir, cli));
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name, version, bin: { pi: cli } }));
  fs.writeFileSync(bin, npmShim(shimTarget));
  touch(path.join(prefix, 'pi'));
  return bin;
}

for (const line of ['EXIT /b', 'GOTO start', 'other.exe %*']) {
  test(`Windows 拒绝转发前额外执行 ${line} 的 shim`, async t => {
    const { root, options, createEnvironmentStore } = await fixture(t);
    const prefix = path.join(root, 'npm');
    const bin = installPi(prefix, '1.10.0');
    fs.writeFileSync(bin, npmShim().replace('SETLOCAL', `SETLOCAL\r\n${line}`));
    const store = createEnvironmentStore({ ...options, isWin: true, env: { APPDATA: root, PATH: prefix } });
    const managed = installPi(store.paths().piPrefix, '1.8.0');
    assert.equal(store.effectivePiBin().bin, managed);
    const { createPiLaunch } = await import('../server/pi-launch.js');
    const explicit = createPiLaunch({ piBin: bin });
    assert.equal(explicit.packageDir(), null);
    assert.equal(explicit.cliEntry().ok, false);
  });
}

test('选定用户 npm 后重验同长度同时间替换，删除期间拒绝启动，同位置升级后恢复', async t => {
  const { root, options, createEnvironmentStore } = await fixture(t);
  const { createPiLaunch } = await import('../server/pi-launch.js');
  const prefix = path.join(root, 'npm');
  const bin = installPi(prefix, '1.10.0');
  const env = { APPDATA: root, PATH: prefix };
  const store = createEnvironmentStore({ ...options, isWin: true, env });
  installPi(store.paths().piPrefix, '1.8.0');
  const launch = createPiLaunch({ getSelection: store.resolvePiSelection, isWin: true, env });
  assert.equal(launch.bin, bin);
  const key = launch.identityKey();
  const stamp = fs.statSync(bin);
  fs.writeFileSync(bin, npmShim().replace('cli.js', 'alt.js'));
  fs.utimesSync(bin, stamp.atime, stamp.mtime);
  assert.equal(launch.bin, null);
  assert.equal(launch.launcher(['--mode', 'rpc']), null);
  assert.equal(launch.packageDir(), null);
  assert.equal(launch.cliEntry().ok, false);
  fs.unlinkSync(bin);
  assert.equal(launch.bin, null);
  installPi(prefix, '1.11.0');
  assert.equal(launch.bin, bin);
  assert.notEqual(launch.identityKey(), key);
  assert.equal(launch.cliEntry().version, '1.11.0');
  const rpc = launch.launcher(['--mode', 'rpc']);
  assert.equal(rpc.shell, false);
  assert.deepEqual(rpc.spawnArgs, [launch.cliEntry().entryPath, '--mode', 'rpc']);
  fs.unlinkSync(launch.cliEntry().entryPath);
  assert.equal(launch.bin, null);
});

test('无托管版按绝对 PATH 顺序选定首个安装，同一快照只读取一次 shim 与清单', async t => {
  const { root, options, createEnvironmentStore } = await fixture(t);
  const { createPiLaunch } = await import('../server/pi-launch.js');
  const { createPiVersion } = await import('../server/pi-version.js');
  const custom = path.join(root, 'custom prefix');
  const standard = path.join(root, 'npm');
  const bin = installPi(custom, '1.15.0');
  installPi(standard, '1.10.0');
  const env = { APPDATA: root, PATH: ['.', `"${custom}"`, standard].join(path.delimiter), PATHEXT: '.cmd' };
  const store = createEnvironmentStore({ ...options, env, isWin: true });
  const launch = createPiLaunch({ getSelection: store.resolvePiSelection, isWin: true, env, getCwd: () => standard });
  assert.equal(launch.bin, bin);
  assert.equal(launch.cliEntry().npmPrefix, fs.realpathSync.native(custom));
  const version = createPiVersion({ resolveIdentity: launch.resolveIdentity });
  const read = fs.readFileSync;
  const files = [];
  t.mock.method(fs, 'readFileSync', function(file, ...args) {
    files.push(path.basename(file));
    return read.call(this, file, ...args);
  });
  assert.equal((await version.readAsync()).value, '1.15.0');
  assert.deepEqual(files, ['pi.cmd', 'package.json']);
  env.PATH = standard;
  installPi(store.paths().piPrefix, '1.16.0');
  fs.unlinkSync(bin);
  assert.equal(launch.launcher(['--version']), null);
  installPi(custom, '1.17.0');
  assert.equal(version.read().value, '1.17.0');
  fs.writeFileSync(bin, 'exit /b');
  assert.equal(launch.launcher(['--mode', 'rpc']), null);
});

test('Windows 自动发现跳过未加入 PATH 的项目入口，随后可发现新安装', async t => {
  const { root, options, createEnvironmentStore } = await fixture(t);
  const { createPiLaunch } = await import('../server/pi-launch.js');
  const project = path.join(root, 'project');
  installPi(project, '1.15.0');
  const env = { APPDATA: root, PATH: '', PATHEXT: '.cmd' };
  const store = createEnvironmentStore({ ...options, env, isWin: true });
  const launch = createPiLaunch({ getSelection: store.resolvePiSelection, isWin: true, env, getCwd: () => project });
  assert.deepEqual(store.effectivePiBin(), { bin: null, source: 'path', locked: false });
  assert.equal(launch.cliEntry().ok, false);
  assert.equal(launch.launcher(['--version']), null);
  env.PATH = path.join(root, 'npm');
  touch(path.join(env.PATH, 'pi'));
  assert.equal(launch.bin, null, 'npm 原位替换期间不锁定无后缀的 POSIX 脚本');
  installPi(env.PATH, '1.10.0');
  assert.equal(launch.cliEntry().version, '1.10.0');
});

test('仅有标准用户 npm 时错误 shim 拒绝启动，原位修复恢复', async t => {
  const { root, options, createEnvironmentStore } = await fixture(t);
  const prefix = path.join(root, 'npm');
  const env = { APPDATA: root, PATH: prefix, PATHEXT: '.cmd' };
  const store = createEnvironmentStore({ ...options, env, isWin: true });
  const bin = installPi(prefix, '1.10.0', { shimTarget: 'other.js' });
  assert.deepEqual(store.effectivePiBin(), { source: 'path', bin: null, locked: true });
  installPi(prefix, '1.11.0');
  assert.equal(store.effectivePiBin().bin, bin);
});

test('Windows 双安装选用 PATH 中更新的用户 npm Pi，RPC 和包版本指向同一份安装', async t => {
  const { root, options, createEnvironmentStore } = await fixture(t);
  const { createPiLaunch } = await import('../server/pi-launch.js');
  const { createPiVersion } = await import('../server/pi-version.js');
  const appData = path.join(root, 'app data');
  const prefix = path.join(appData, 'npm');
  const project = path.join(root, 'project');
  installPi(project, '9.9.9');
  const globalBin = installPi(prefix, '1.10.0');
  const env = { ...options.env, APPDATA: appData, PATH: ['.', project, prefix].join(path.delimiter) };
  const config = { ...options, env, isWin: true };
  const store = createEnvironmentStore(config);
  const managed = installPi(store.paths().piPrefix, '1.8.0');
  assert.deepEqual(store.effectivePiBin(), { source: 'path', bin: globalBin, locked: false });
  const launch = createPiLaunch({ env, isWin: true, getPiBin: () => store.effectivePiBin().bin, getCwd: () => project });
  assert.equal(launch.bin, globalBin);
  assert.equal(launch.cliEntry().version, '1.10.0');
  assert.equal(createPiVersion({ resolvePackageDir: launch.packageDir }).read().value, '1.10.0');

  const manual = installPi(path.join(root, 'manual'), '1.5.0');
  assert.equal(store.setPiBinOverride(manual).ok, true);
  assert.deepEqual(store.effectivePiBin(), { source: 'override', bin: manual, locked: true });
  assert.equal(store.effectivePiBin({ envPiBin: managed }).bin, managed);
  assert.equal(store.setPiBinOverride(null).ok, true);
  installPi(store.paths().piPrefix, '1.11.0');
  assert.equal(store.effectivePiBin().bin, globalBin);
  assert.equal(createEnvironmentStore(config).effectivePiBin().bin, managed);
});

test('Windows 同版、旧版、预发行版、未知版本、错误包或入口及不在 PATH 的 npm 安装保留托管 Pi', async t => {
  const { root, options, createEnvironmentStore } = await fixture(t);
  const appData = path.join(root, 'appdata');
  const prefix = path.join(appData, 'npm');
  const project = path.join(root, 'project');
  installPi(project, '9.9.9');
  for (const sample of [
    { version: '1.8.0' }, { version: '1.7.0' }, { version: '1.10.0-beta.1' }, { version: 'broken' },
    { version: '1.10.0', name: 'other-package' }, { version: '1.10.0', shimTarget: 'other.js' },
    { version: '1.10.0', managedVersion: 'unknown' },
    { version: '1.10.0', searchPath: ['.', project, 'appdata/npm'].join(path.delimiter) },
  ]) {
    const env = { ...options.env, APPDATA: appData, PATH: sample.searchPath || prefix };
    const store = createEnvironmentStore({ ...options, env, isWin: true });
    const managed = installPi(store.paths().piPrefix, sample.managedVersion || '1.8.0');
    installPi(prefix, sample.version, sample);
    assert.deepEqual(store.effectivePiBin(), { source: 'managed', bin: managed, locked: false }, JSON.stringify(sample));
  }
});

test('managed versions survive reopening and only the supplied PATH is updated', async t => {
  const { options, store, createEnvironmentStore, NODE_LTS, GIT_MINIGIT } = await fixture(t);
  const paths = store.paths();
  assert.equal(store.managedNodeDir(), null);
  touch(path.join(paths.nodeDir(NODE_LTS.version), 'node.exe'));
  touch(paths.gitBin(GIT_MINIGIT.version));
  installPi(paths.piPrefix, '1.5.2');
  assert.equal(store.recordManaged({ nodeVersion: NODE_LTS.version, gitVersion: GIT_MINIGIT.version, piVersion: '1.5.2' }), true);
  const reopened = createEnvironmentStore(options);
  assert.equal(reopened.managedNodeDir(), paths.nodeDir(NODE_LTS.version));
  assert.equal(reopened.effectivePiBin().source, 'managed');
  assert.equal(reopened.managedGitBin(), paths.gitBin(GIT_MINIGIT.version));
  const target = { ...options.env };
  const original = process.env.PATH;
  assert.deepEqual(reopened.applyManagedPath(target), { changed: true, count: 2 });
  assert.deepEqual(reopened.applyManagedPath(target), { changed: false, count: 2 });
  assert.equal(options.env.PATH, 'fixture-system-path');
  assert.equal(process.env.PATH, original);
});

test('startup recovers interrupted state and preserves explicit Pi precedence', async t => {
  const { root, options, store, createEnvironmentStore } = await fixture(t);
  const manual = path.join(root, 'manual', process.platform === 'win32' ? 'pi.cmd' : 'pi');
  touch(manual);
  touch(store.paths().piBin);
  assert.equal(store.setPiBinOverride(manual).ok, true);
  assert.equal(store.recordJob({ id: 'fixture-job', state: 'running' }), true);
  const reopened = createEnvironmentStore(options);
  assert.equal(reopened.read().lastJob.state, 'interrupted');
  assert.equal(reopened.effectivePiBin().bin, manual);
  assert.deepEqual(reopened.effectivePiBin({ envPiBin: 'external' }), { bin: 'external', source: 'env', locked: true });
  const projection = reopened.redactPath(store.paths().piBin);
  assert.ok(!projection.includes(root));
});

test('an unreadable or malformed existing environment cannot be replaced by display defaults', async t => {
  const { options, store, createEnvironmentStore } = await fixture(t);
  const file = path.join(options.dataDir, 'environment.json');
  assert.equal(store.recordSetup({ completedAt: 'completed', skippedOptionalAt: 'skipped' }), true);
  const saved = fs.readFileSync(file);
  for (const code of ['EBUSY', 'EACCES', 'ENOENT']) {
    const fsApi = { ...fs, readFileSync() { throw Object.assign(new Error(code), { code }); } };
    const blocked = createEnvironmentStore({ ...options, fsApi });
    assert.equal(blocked.read().setup.completedAt, null);
    assert.equal(blocked.recordSetup({ deferredKey: 'e'.repeat(64) }), false, code);
    assert.deepEqual(fs.readFileSync(file), saved);
  }
  for (const source of ['{', 'null', '[]', '"text"', ' '.repeat(65536) + '{}']) {
    fs.writeFileSync(file, source);
    assert.equal(store.recordSetup({ deferredKey: 'e'.repeat(64) }), false);
    assert.equal(fs.readFileSync(file, 'utf8'), source);
  }
});
