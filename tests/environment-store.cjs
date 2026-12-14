const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
  const target = `node_modules/@earendil-works/pi-coding-agent/${shimTarget}`.replaceAll('/', '\\');
  fs.writeFileSync(bin, `@ECHO off\r\nSET dp0=%~dp0\r\nSET "_prog=node"\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`);
  touch(path.join(prefix, 'pi'));
  return bin;
}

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
  touch(paths.piBin);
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
