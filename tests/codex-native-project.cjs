'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { INTERNAL_ENV_KEYS } = require('../server/child-env.js');
const driver = import('../server/agents/codex-interactive.js');
const profiles = import('../server/agents/codex-profile.js');
const base = testTemp('pi-codex-native-');
const model = 'provider/demo:small';

function project() {
  const root = fs.mkdtempSync(path.join(base, 'project-'));
  const cwd = path.join(root, 'real project'), home = path.join(root, 'native home');
  fs.mkdirSync(cwd);
  fs.mkdirSync(home);
  for (const name of ['.git', '.codex', '.agents']) fs.mkdirSync(path.join(cwd, name));
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'Native project instructions');
  fs.writeFileSync(path.join(home, 'config.toml'), 'model_provider = "configured-provider"');
  fs.writeFileSync(path.join(home, 'auth.json'), '{"fixture":"PRIVATE_FIXTURE_VALUE"}');
  fs.mkdirSync(path.join(home, 'skills'));
  return { cwd, home };
}

async function open(t, locations, mode = 'native', options = {}) {
  const { createCodexProfile, createCodexInteractive } = await driver;
  const events = [];
  const configured = fs.existsSync(path.join(locations.home, 'config.toml'));
  const profile = createCodexProfile({ ...locations, fullAccess: true, authorize: () => true,
    offlineLaunch: () => ({ executable: process.execPath,
      args: [path.join(__dirname, 'fixtures', 'codex-interactive-server.cjs'), mode] }), ...options });
  const instance = createCodexInteractive({ profile, cwd: locations.cwd, onEvent: e => events.push(e) });
  t.after(async () => {
    const receipt = await instance.close();
    assert.equal(receipt.exited, true);
    if (receipt.launched && process.platform === 'win32') {
      assert.equal(receipt.cleanup, 'confirmed');
      assert.equal(receipt.proof.nativeExitCode, 0);
      assert.equal(receipt.proof.activeProcesses, 0);
    }
    assert.equal(JSON.stringify(events).includes('PRIVATE_FIXTURE_VALUE'), false);
    assert.equal(fs.readFileSync(path.join(locations.cwd, 'AGENTS.md'), 'utf8'), 'Native project instructions');
    assert.equal(fs.existsSync(path.join(locations.home, 'config.toml')), configured);
  });
  const calls = () => fs.readFileSync(path.join(locations.home, 'calls'), 'utf8').trim().split('\n');
  return { instance, profile, events, calls };
}

test('native profile keeps project instructions, normal home and CLI configuration while excluding host IPC secrets', async () => {
  const { createCodexProfile, claimCodexProfile } = await profiles;
  const locations = project();
  const privateKeys = INTERNAL_ENV_KEYS.flatMap(key => [key, key.toLowerCase()]);
  const hostCodexKeys = [
    'BROWSER_USE_ACCESS_PIPE_PATH', 'CODEX_APP_RUNTIME_CLI_PATH', 'CODEX_APP_TOOLS_PIPE_PATH',
    'CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'CODEX_MCP_NODE_PATH', 'CODEX_MCP_PARENT_BINDING',
    'CODEX_MCP_PARENT_PID', 'CODEX_PERMISSION_PROFILE', 'CODEX_POWERSHELL_PATH',
    'CODEX_SAGE_BACKFILL_TRACKER_TAB_REUSE', 'CODEX_SESSION_ID', 'CODEX_SHELL',
    'CODEX_TASK_WORKSPACE_VERIFYING_IDENTITY', 'CODEX_TECTONIC_PATH', 'CODEX_THREAD_ID',
    'CODEX_TOOL_CALL_ID', 'CODEX_VERSION', 'CODEX_WINDOWS_REGISTERED_CORE',
    'CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY',
  ];
  const keys = [...new Set([...privateKeys, ...hostCodexKeys, 'HTTP_PROXY', 'CODEX_FIXTURE_ACCOUNT'])];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    for (const key of [...privateKeys, ...hostCodexKeys]) process.env[key] = 'PRIVATE_FIXTURE_VALUE';
    process.env.HTTP_PROXY = 'http://pi-gui:pi-proxy-token-' + 'a'.repeat(64) + '@127.0.0.1:12345';
    process.env.CODEX_FIXTURE_ACCOUNT = 'native-account-environment';
    const capability = createCodexProfile({ ...locations, fullAccess: true, authorize: () => true });
    const owner = claimCodexProfile(capability, locations.cwd, 'native-environment');
    try {
      owner.guard('launch');
      assert.equal(owner.scope, 'native');
      assert.equal(owner.fullAccess, true);
      assert.equal(owner.env.CODEX_HOME, locations.home);
      assert.equal(owner.env.HOME, process.env.HOME);
      assert.equal(owner.env.USERPROFILE, process.env.USERPROFILE);
      const pathName = Object.keys(owner.env).find(name => name.toUpperCase() === 'PATH');
      assert.equal(owner.env[pathName] === process.env.PATH, true);
      assert.equal(owner.env.CODEX_FIXTURE_ACCOUNT, 'native-account-environment');
      assert(!Object.keys(owner.env).some(name => /^PI_GUI_/i.test(name)));
      for (const key of [...privateKeys, 'HTTP_PROXY']) assert.equal(owner.env[key], undefined, key);
      for (const key of hostCodexKeys) assert.equal(owner.env[key], undefined, key);
      fs.writeFileSync(path.join(locations.home, 'config.toml'), 'updated native configuration');
      assert.equal(createCodexProfile({ ...locations, fullAccess: true, authorize: () => true }).identity, capability.identity);
      assert.throws(() => createCodexProfile({ ...locations, fullAccess: true, identity: capability.identity,
        sourceIdentity: 'another-installation', authorize: () => true }), { code: 'scope_changed' });
    } finally { owner.release(); }
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

for (const [mode, account] of [['native', 'yes'], ['native-api', 'yes'], ['native-local', 'local']]) {
  test(mode + ' uses full native tools and configured provider with immediate scoped approval callbacks', async t => {
    const locations = project();
    const { instance, events, calls } = await open(t, locations, mode);
    const probe = await instance.probe();
    assert.equal(probe.available, true);
    assert.equal(probe.evidence.account, account);
    assert.deepEqual(probe.models, [{ id: model, name: 'Small' }]);
    await instance.start({ model });
    assert.deepEqual(await instance.turn({ text: mode === 'native-local' ? 'q'.repeat(70000) : 'native question' }),
      { turnId: 'turn-1', status: 'completed', text: '你好🌿1' });
    assert.equal(fs.readFileSync(path.join(locations.cwd, 'native-tool-result'), 'utf8'), 'native fixture command completed');
    await instance.close();
    assert.deepEqual(calls().filter(name => name.startsWith('deny-')),
      [106, 101, 102, 103, 104, 105, 107, 108].map(id => 'deny-' + id));
    assert.equal(events.filter(e => e.type === 'approval_resolved' && e.granted).length, 4);
    assert.equal(events.filter(e => e.type === 'tool' && e.kind === 'mcpToolCall').length, 2);
    assert.equal(events.filter(e => e.type === 'terminal').length, 1);
  });
}

test('native probe recognizes same-owner routing and publishes effective configuration metadata', async t => {
  const locations = project();
  const { instance } = await open(t, locations, 'native-initial-account');
  const probe = await instance.probe();
  assert.equal(probe.available, true);
  assert.equal(probe.evidence.accountType, 'chatgpt');
  assert.equal(probe.evidence.planType, 'plus');
  assert.deepEqual(probe.configuration, {
    command: process.execPath, configDirectory: locations.home, model, provider: 'configured-provider',
    reasoningEffort: 'ultra', serviceTier: 'default',
  });
  assert.deepEqual(probe.models[0].reasoning, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
  assert(!JSON.stringify(probe).includes('PRIVATE_FIXTURE_VALUE'));
});

test('same-owner routing may finish after account/read and extra effort names do not disable the catalog', async t => {
  const late = await open(t, project(), 'native-late-routing');
  assert.equal((await late.instance.probe()).available, true);
  const next = await open(t, project(), 'native-new-effort');
  const probe = await next.instance.probe();
  assert.equal(probe.available, true);
  assert.equal(probe.configuration.reasoningEffort, 'new-effort');
  assert(!Object.hasOwn(probe.configuration, 'serviceTier'));
  assert.equal(probe.models[0].reasoning, undefined);
});

test('other account updates invalidate discovery even before the first account/read', async t => {
  for (const mode of ['native-early-change', 'native-early-login', 'native-early-oauth', 'native-late-change']) {
    const { instance, calls } = await open(t, project(), mode);
    const result = await instance.probe();
    assert.equal(result.reason, 'account_changed', mode);
    assert.equal(result.available, false);
    assert(!result.configuration && !result.evidence.accountType);
    assert(!calls().includes('turn/start'));
    await instance.close();
  }
});

test('native effective project model remains selectable when the CLI advertises only its built-in catalog', async t => {
  const { instance, calls, events } = await open(t, project(), 'native-configured-model');
  const probe = await instance.probe();
  assert.equal(probe.available, true);
  assert(probe.models.some(row => row.id === model), 'effective native model must be included');
  assert(probe.models.some(row => row.id === 'catalog-only'), 'advertised models remain available');
  assert(!JSON.stringify(probe).includes('PRIVATE_FIXTURE_VALUE'));
  await instance.start({ model });
  assert.equal((await instance.turn({ text: 'use the configured native model' })).status, 'completed');
  assert(calls().includes('config/read'));
  assert.equal(events.filter(event => event.type === 'terminal').length, 1);
});

test('native configuration model metadata is validated without publishing its other fields', async t => {
  const { instance, calls } = await open(t, project(), 'native-bad-config-model');
  const probe = await instance.probe();
  assert.equal(probe.available, false);
  assert.equal(probe.reason, 'catalog_incomplete');
  assert(!JSON.stringify(probe).includes('PRIVATE_FIXTURE_VALUE'));
  assert(!calls().includes('turn/start'));
});

for (const [name, text, mode = 'native-local'] of [
  ['600000-byte plain input', 'q'.repeat(600000)],
  ['one MiB input with sixfold JSON escaping', '\u0001'.repeat(1024 * 1024 - 1) + 'q'],
  ['one MiB escaped input echoed before turn acknowledgement', '\u0001'.repeat(1024 * 1024 - 1) + 'q', 'native-early-input'],
]) {
  test('native stdio preserves ' + name + ' through the full echoed terminal frame', async t => {
    const locations = project();
    const { instance, calls, events } = await open(t, locations, mode);
    const { threadId } = await instance.start({ model });
    assert.deepEqual(await instance.turn({ text }), { turnId: 'turn-1', status: 'completed', text: '你好🌿1' });
    assert.equal(calls().filter(name => name === 'turn/start').length, 1);
    const turns = JSON.parse(fs.readFileSync(path.join(locations.home, 'turns.json'), 'utf8'));
    assert.equal(turns[0].items[0].content[0].text, text);
    assert.equal((await instance.history({ threadId })).turns[0].messages[0].text, text);
    assert.equal(events.filter(event => event.type === 'terminal').length, 1);
    assert.equal((await instance.turn({ text: 'continue after the large input' })).turnId, 'turn-2');
  });
}

test('native resume retains original session and projects only user and assistant text from tool and reasoning history', async t => {
  const locations = project();
  const first = await open(t, locations);
  const { threadId } = await first.instance.start({ model });
  await first.instance.turn({ text: 'first native question' });
  await first.instance.close();
  const next = await open(t, locations, 'native', { identity: first.profile.identity, resumeThreadId: threadId });
  assert.deepEqual(await next.instance.history({ threadId }), { threadId, turns: [{
    turnId: 'turn-1', status: 'completed', messages: [
      { role: 'user', text: 'first native question' }, { role: 'assistant', text: '你好🌿1' },
    ],
  }] });
  await next.instance.start({ model, threadId });
  assert.equal((await next.instance.turn({ text: 'continue in native session' })).turnId, 'turn-2');
  assert.equal(next.calls().filter(name => name === 'thread/start').length, 1);
  assert.equal(next.calls().filter(name => name === 'thread/resume').length, 1);
});

test('native tool-only completion keeps its successful session resumable without inventing assistant text', async t => {
  const locations = project();
  const first = await open(t, locations, 'native-tool-only');
  const { threadId } = await first.instance.start({ model });
  assert.deepEqual(await first.instance.turn({ text: 'complete the project tool action' }),
    { turnId: 'turn-1', status: 'completed', text: '' });
  await first.instance.close();
  const next = await open(t, locations, 'native', { identity: first.profile.identity, resumeThreadId: threadId });
  assert.deepEqual(await next.instance.history({ threadId }), { threadId, turns: [
    { turnId: 'turn-1', status: 'completed', messages: [{ role: 'user', text: 'complete the project tool action' }] },
  ] });
  await next.instance.start({ model, threadId });
  assert.equal((await next.instance.turn({ text: 'continue after the tool-only completion' })).turnId, 'turn-2');
});

test('native profiles allow independent conversations to share the normal Codex home', async t => {
  const locations = project();
  const a = await open(t, locations), b = await open(t, locations);
  assert.equal(a.profile.identity, b.profile.identity);
  assert.equal((await a.instance.probe()).available, true);
  assert.equal((await b.instance.probe()).available, true);
});

test('a native environment account can initialize its missing CODEX_HOME without writing auth or config', async t => {
  const locations = project();
  const home = path.join(path.dirname(locations.home), 'new-native-home');
  const { createCodexProfile } = await profiles;
  const profile = createCodexProfile({ cwd: locations.cwd, home, fullAccess: true, authorize: () => false });
  assert(fs.statSync(home).isDirectory());
  assert.deepEqual(fs.readdirSync(home), []);
  assert.equal(createCodexProfile({ cwd: locations.cwd, home, fullAccess: true,
    identity: profile.identity, authorize: () => false }).identity, profile.identity);
  // The process peer records fixture calls/history only. Native configuration
  // and credential files remain absent before and after dispatch.
  const session = await open(t, { ...locations, home }, 'native-api');
  assert.equal((await session.instance.probe()).available, true);
  await session.instance.start({ model });
  assert.equal((await session.instance.turn({ text: 'use the native environment account' })).status, 'completed');
  assert(!fs.existsSync(path.join(home, 'auth.json')) && !fs.existsSync(path.join(home, 'config.toml')));
});

test('native login missing, owner revocation and replaced project identities stop before model dispatch', async t => {
  const login = await open(t, project(), 'native-login');
  assert.equal((await login.instance.probe()).reason, 'login_required');
  assert(!login.calls().includes('model/list'));
  let allowed = true;
  const revoked = await open(t, project(), 'native', { authorize: () => allowed });
  await revoked.instance.start({ model });
  allowed = false;
  await assert.rejects(revoked.instance.turn({ text: 'must not send' }),
    { code: 'qualification_required', acceptance: 'not_sent' });
  assert(!revoked.calls().includes('turn/start'));
  const { createCodexProfile, claimCodexProfile } = await profiles;
  const locations = project();
  const capability = createCodexProfile({ ...locations, fullAccess: true, authorize: () => true });
  fs.renameSync(locations.cwd, locations.cwd + '-old');
  fs.mkdirSync(locations.cwd);
  const owner = claimCodexProfile(capability, locations.cwd, 'replaced-project');
  try { assert.throws(() => owner.guard('launch'), { code: 'scope_changed' }); }
  finally { owner.release(); }
});

test('native Stop denies callbacks arriving after interruption and confirms the original turn terminal', async t => {
  const { instance, events, calls } = await open(t, project(), 'native-wait');
  await instance.start({ model });
  const turn = instance.turn({ text: 'wait for stop' });
  while (!events.some(event => event.type === 'accepted')) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(await instance.interrupt(), { turnId: 'turn-1', status: 'interrupted' });
  assert.equal((await turn).status, 'interrupted');
  await instance.close();
  assert.equal(calls().filter(name => name === 'turn/interrupt').length, 1);
  assert(calls().includes('deny-9001'));
});
