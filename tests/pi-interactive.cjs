'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { test } = require('node:test');
const { randomUUID, createHash } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const api = (async () => {
  const { createPiInteractive, createPiProfile } = await import('../server/agents/pi-interactive.js');
  const { createRpcBridge } = await import('../server/rpc-bridge.js');
  const { createPiSupervisor } = await import('../server/pi-supervisor.js');
  const { launchOwnedProcess } = await import('../server/process-runner.js');
  return { createPiProfile, createPiInteractive: options =>
    createPiInteractive(options, { createRpcBridge, createPiSupervisor, launchOwnedProcess }) };
})();
const model = 'fixture/reader';
const materialDigest = 'a'.repeat(64);
const hash = text => createHash('sha256').update(text).digest('hex');

async function peer(t, mode = 'early', authorize = () => true) {
  const { createPiInteractive, createPiProfile } = await api;
  const root = testTemp('pi-interactive-'), cwd = path.join(root, 'cwd'), home = path.join(root, 'home');
  fs.mkdirSync(cwd); fs.mkdirSync(home);
  const instanceId = randomUUID(), events = [], accepted = Promise.withResolvers();
  const options = { root, cwd, home, authorize, materialDigest,
    offlineLaunch: () => ({ executable: process.execPath, args: [path.join(__dirname, 'fixtures/pi-interactive-peer.cjs'), mode] }) };
  const profile = createPiProfile(options);
  const driver = createPiInteractive({ cwd, instanceId, profile, onEvent(event) {
    events.push(event);
    if (event.type === 'accepted') accepted.resolve();
  } });
  t.after(async () => {
    const closed = await driver.close();
    assert.deepEqual(closed, { instanceId, cleanup: 'confirmed', exited: true });
  });
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
  return { root, cwd, home, driver, events, accepted, instanceId, options, profile, calls };
}

test('server-issued identity only, empty namespace and synchronous launch guard', async t => {
  const { createPiProfile, createPiInteractive } = await api;
  const { cwd, home, options, profile, driver } = await peer(t, 'early', async () => true);
  const forged = createPiInteractive({ profile: { ...profile }, cwd });
  assert.equal((await forged.probe()).reason, 'invalid_profile');
  await forged.close();
  assert.equal((await driver.probe()).reason, 'qualification_required');
  assert.deepEqual(fs.readdirSync(home), []);
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'should never be observed');
  assert.throws(() => createPiProfile(options), { code: 'invalid_profile' });
  await assert.rejects(createPiInteractive().start({ model }), { code: 'qualification_required' });
});

test('isolated RPC launch, exact model readback, two early completions and no native persistence', async t => {
  const proofs = [];
  const { home, cwd, driver, events, instanceId, calls } = await peer(t, 'early', proof => { proofs.push(proof); return true; });
  const catalog = await driver.probe();
  assert.equal(catalog.available, true, catalog.reason);
  assert.equal(catalog.evidence.production, false);
  assert.equal(catalog.evidence.scope, 'simulation');
  assert.deepEqual(catalog.models, [{ id: model, name: model }]);
  const launch = JSON.parse(fs.readFileSync(path.join(home, 'launch'), 'utf8'));
  assert.equal(launch.home, home);
  assert.equal(launch.cwd, cwd);
  for (const name of ['PATH', 'NODE_OPTIONS', 'PI_GUI_TOKEN', 'PI_GUI_SUPERVISOR_TOKEN', 'OPENAI_API_KEY', 'HTTP_PROXY']) {
    assert.equal(launch.keys.some(key => key.toUpperCase() === name), false);
  }
  for (const arg of ['--no-session', '--offline', '--no-approve', '--no-tools', '--no-mcp', '--no-extensions',
    '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes']) assert.ok(launch.args.includes(arg));
  assert.deepEqual(launch.args.slice(0, 2), ['--mode', 'rpc']);
  assert.deepEqual(launch.args.slice(-2), ['--agent-dir', home]);
  assert.equal(launch.args.some(arg => ['--extension', '--tools', '--continue', '--session'].includes(arg)), false);
  await assert.rejects(driver.start({ model, threadId: 'foreign' }), { code: 'thread_mismatch' });
  const binding = await driver.start({ model });
  assert.ok(binding.threadId);
  for (const text of ['!shell', '/command', '@file']) await assert.rejects(driver.turn({ text }), { code: 'invalid_input' });
  const a = driver.turn({ text: '检查选定材料 A' });
  await assert.rejects(driver.turn({ text: 'busy' }), { code: 'busy' });
  const first = await a;
  assert.equal(first.text, '核查 1');
  assert.deepEqual(await driver.start(binding), binding);
  const next = await driver.turn({ text: '只复核原材料' });
  assert.equal(next.status, 'completed');
  assert.equal(next.text, '核查 3');
  assert.notEqual(first.turnId, next.turnId);
  assert.equal(calls().filter(type => type === 'prompt').length, 2);
  assert.deepEqual(proofs.filter(p => p.action === 'turn').map(p => [p.materialDigest, p.inputDigest]),
    [[materialDigest, hash('检查选定材料 A')], [materialDigest, hash('只复核原材料')]]);
  assert.deepEqual(events.map(e => e.type), ['accepted', 'delta', 'terminal', 'accepted', 'delta', 'terminal']);
  assert.ok(events.every((e, i) => e.seq === i + 1 && e.instanceId === instanceId && e.threadId === binding.threadId));
  assert.ok(!JSON.stringify(events).includes('hidden'));
  assert.deepEqual(fs.readdirSync(cwd), []);
  await assert.rejects(driver.turn({ text: 'third' }), { code: 'turn_limit' });
});

test('cancellation waits for the settled event and idle readback', async t => {
  const { driver, accepted, calls } = await peer(t, 'hold');
  await driver.start({ model });
  const work = driver.turn({ text: 'read' });
  await accepted.promise;
  const a = driver.interrupt(), b = driver.interrupt();
  const result = await work;
  assert.equal(result.status, 'interrupted');
  assert.equal((await a).turnId, result.turnId);
  assert.deepEqual(await a, await b);
  assert.equal(calls().filter(c => c === 'abort').length, 1);
});

for (const [mode, code] of [['disconnect', 'connection_lost'], ['tool', 'tool_not_allowed'],
  ['approval', 'tool_not_allowed'], ['switched', 'binding_mismatch'], ['wrong-history', 'history_mismatch'],
  ['error', 'incomplete_answer']]) {
  test(mode + ' fails closed without another prompt', async t => {
    const { driver, calls, events } = await peer(t, mode);
    await driver.start({ model });
    await assert.rejects(driver.turn({ text: 'only once' }), e => e.code === code
      && (mode === 'disconnect' ? e.acceptance === 'unknown' : ['unknown', 'accepted'].includes(e.acceptance)));
    await assert.rejects(driver.turn({ text: 'only once' }));
    assert.equal(calls().filter(c => c === 'prompt').length, 1);
    assert.equal(events.some(e => e.type === 'delta'), false);
  });
}

test('stale permission before dispatch and unexpected extension commands deny action', async t => {
  const { driver, calls } = await peer(t, 'early', proof => proof.action !== 'turn');
  await driver.start({ model });
  await assert.rejects(driver.turn({ text: 'deny' }), { code: 'qualification_required', acceptance: 'not_sent' });
  assert.equal(calls().includes('prompt'), false);
  const second = await peer(t, 'extension');
  assert.equal((await second.driver.probe()).reason, 'resources_unverified');
  assert.equal(second.calls().includes('prompt'), false);
});
