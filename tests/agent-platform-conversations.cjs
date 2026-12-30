'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const command = { commandId: 'command-1', revision: 0, model: 'demo-small', prompt: 'first', confirm: true };
const material = { digest: 'a'.repeat(64), text: 'fixture attachment' };
const windows = process.platform === 'win32';
const tick = () => new Promise(resolve => setImmediate(resolve));
const code = code => ({ code });
async function setup() {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createConversations } = await import('../server/agent-platform/conversations.js');
  const { privateJournal, digest } = await import('../server/agent-platform/journal.js');
  const { createCodexInteractive, createCodexProfile } = await import('../server/agents/codex-interactive.js');
  const base = testTemp('pi-external-chat-');
  const directory = (name, parent = base) => {
    const value = path.join(parent, name);
    fs.mkdirSync(value);
    return value;
  };
  const dataDir = directory('storage');
  const scope = { cwd: directory('project'), projectId: 'p', workspaceId: 'w', workspaceEpoch: '1' };
  const root = directory('dedicated');
  const cwd = directory('work', root);
  const home = directory('home', root);
  const registry = createRuntimeRegistry({ dataDir });
  const live = { allow: true, current: true, mode: 'normal', launches: 0, receipts: [], protected: [scope.cwd] };
  const current = s => s.cwd === scope.cwd && live.current;
  const { createStoreDisk } = await import('../server/subagents/store-fs.js');
  const storage = { dataDir, createStoreDisk, current, protectedRoots: () => live.protected };
  const journal = privateJournal(storage);
  const offlineLaunch = () => {
    live.launches++;
    return { executable: process.execPath, args: [path.join(__dirname, 'fixtures', 'codex-interactive-server.cjs'), live.mode] };
  };
  const options = { root, cwd, home, accountId: 'user-test', offlineLaunch };
  const { identity } = createCodexProfile({ ...options, authorize: () => false });
  const profileFor = () => ({ identity, cwd, claim: args => createCodexProfile({ ...options, identity, ...args }) });
  const createDriver = args => {
    assert(args.profile, 'no native discovery in offline tests');
    const driver = createCodexInteractive(args);
    return { ...driver, async close() {
      const closed = await driver.close();
      live.receipts.push(closed);
      return closed;
    } };
  };
  const make = overrides => createConversations({ journal, registry, current, createDriver, profileFor,
    enabled: s => s.projectId === 'p' && live.allow, ...overrides });
  return { make, scope, registry, live, home, root, dataDir, journal, digest, storage, privateJournal, profileFor,
    service: make(), peer: path.join(home, 'calls') };
}

test('real driver, offline stdio, real registry, two launches, persisted resume, exact replay and denial count',
  { skip: !windows && 'Windows Job proof required for resume' }, async () => {
    const { service, make, scope, registry, live, peer, home, storage, privateJournal, journal } = await setup();
    const catalog = await service.probe(scope);
    assert.equal(catalog.available, true);
    assert.equal(catalog.evidence.production, false);
    assert.equal(catalog.evidence.scope, 'simulation');
    assert.equal(registry.liveCount(), 0);
    live.mode = 'deny';
    const work = service.submit(scope, command, material);
    const running = await service.submit(scope, command, material);
    assert.equal(running.live.commandId, command.commandId);
    assert.equal(service.read(scope).items[0].commandId, command.commandId);
    const first = await work;
    assert.equal(first.driverScope, 'simulation');
    assert.equal(first.turns[0].denied, 4);
    assert.equal(first.turns[0].text, '你好🌿1');
    assert.equal(first.turns[0].materialDigest, material.digest);
    assert(!JSON.stringify(journal.read(scope)).includes(material.text));
    const next = make({ journal: privateJournal(storage) });
    assert.deepEqual(next.read(scope, first.id), first);
    const second = { ...command, id: first.id, commandId: 'command-2', revision: 1, prompt: 'second' };
    live.mode = 'normal';
    const result = await next.submit(scope, second);
    assert.equal(result.turns[1].text, '你好🌿2');
    assert.deepEqual(await next.submit(scope, command, material), first);
    assert.equal(live.launches, 3);
    assert(live.receipts.every(r => r.proof.activeProcesses === 0 && r.proof.nativeExitCode === 0));
    assert.equal(registry.liveCount(), 0);
    assert(!JSON.stringify(result).includes('PRIVATE_FIXTURE_VALUE'));
    await assert.rejects(next.submit(scope, command, { ...material, text: 'changed' }), code('conflict'));
    const turns = path.join(home, 'turns.json');
    const input = JSON.parse(fs.readFileSync(turns, 'utf8'));
    input[0].items[0].content[0].text = 'modified';
    fs.writeFileSync(turns, JSON.stringify(input));
    await assert.rejects(next.submit(scope, { ...second, revision: 2, commandId: 'command-3' }), code('history_mismatch'));
    const frames = fs.readFileSync(peer, 'utf8').trim().split('\n');
    assert.equal(frames.filter(m => m === 'thread/resume').length, 1);
    assert.equal(frames.filter(m => m === 'turn/start').length, 2);
    assert.deepEqual(fs.readdirSync(scope.cwd), []);
  });

test('real interrupt waits for terminal and rejects an unrelated owner or command',
  { skip: !windows && 'Windows Job proof required' }, async () => {
    const { service, scope, live, registry, peer } = await setup();
    live.mode = 'wait';
    const task = service.submit(scope, command);
    const [{ id }] = service.read(scope).items;
    try {
      await assert.rejects(service.interrupt({ ...scope, workspaceEpoch: '2' }, id, command.commandId), code('missing'));
      await assert.rejects(service.interrupt(scope, id, 'command-x'), code('missing'));
      const deadline = Date.now() + 15000;
      while (!fs.existsSync(peer) || !fs.readFileSync(peer, 'utf8').includes('turn/start')) {
        assert(Date.now() < deadline);
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      assert.deepEqual(await service.interrupt(scope, id, command.commandId), { requested: true });
      assert.equal((await task).turns[0].status, 'interrupted');
      assert.equal(registry.liveCount(), 0);
    } finally {
      await service.interrupt(scope, id, command.commandId).catch(() => {});
      await task.catch(() => {});
    }
  });

test('disabled, async or missing eligibility only permits explicit empty-home discovery, never grants models', async () => {
  const { make, scope, registry, dataDir } = await setup();
  for (const enabled of [undefined, () => false, async () => true, () => 'yes']) {
    const seen = [];
    const service = make({ enabled, profileFor: assert.fail, createDriver: ({ instanceId, ...extra }) => {
      assert.deepEqual(extra, {});
      return { probe: async () => {
        seen.push('probe');
        return { available: true, models: [{ id: 'private' }], token: 'secret', evidence: {
          scope: 'empty_home', handshake: 'yes', source: 'codex', transport: 'stdio', production: true } };
      }, close: async () => {
        seen.push('close');
        return { instanceId, cleanup: 'confirmed', exited: true, launched: true, temporaryRemoved: true };
      } };
    } });
    assert.deepEqual(service.read(scope), { items: [] });
    await assert.rejects(service.submit(scope, command), code('qualification_required'));
    assert.deepEqual(seen, []);
    const result = await service.probe(scope);
    assert.equal(result.reason, 'qualification_required');
    assert.equal(result.available, false);
    assert.equal(result.evidence.production, false);
    assert.deepEqual(result.models, []);
    assert(!JSON.stringify(result).includes('secret'));
    assert.deepEqual(seen, ['probe', 'close']);
    assert.equal(registry.liveCount(), 0);
  }
  assert(!fs.existsSync(path.join(dataDir, 'agent-conversations')));
});

test('shutdown drains an in-flight empty-home detector and prevents another launch', async () => {
  const { scope, make, registry } = await setup();
  const probe = Promise.withResolvers(), finish = Promise.withResolvers();
  let closed = 0, launches = 0;
  const service = make({ enabled: () => false, createDriver: ({ instanceId }) => {
    launches++;
    return { probe: () => probe.promise, async close() {
      closed++;
      await finish.promise;
      probe.resolve({ available: false });
      return { instanceId, cleanup: 'confirmed', exited: true, launched: true, temporaryRemoved: true };
    } };
  } });
  const pending = service.probe(scope);
  assert.equal(registry.liveCount(), 1);
  assert(registry.busy() && registry.updateBusy());
  const stopping = registry.prepareShutdown();
  await tick();
  assert.equal(closed, 1);
  assert.equal(registry.liveCount(), 1);
  finish.resolve();
  assert.equal(await stopping, true);
  await pending;
  assert.equal(registry.liveCount(), 0);
  await assert.rejects(service.probe(scope), code('stale_runtime'));
  await registry.dispose();
  assert.equal(launches, 1);
  assert.equal(closed, 1);
});

test('discovery requires the exact instance and removal, retries previous cleanup before any spawn', async () => {
  const { scope, make } = await setup();
  let launched = 0, attempt = 0;
  const service = make({ enabled: () => false, createDriver: ({ instanceId }) => {
    launched++;
    return { probe: async () => ({ available: false, models: [], reason: 'not_installed' }),
      close: async () => ({ instanceId: ++attempt === 1 ? 'foreign' : instanceId, launched: true,
        temporaryRemoved: attempt !== 2, cleanup: 'confirmed', exited: true }) };
  } });
  await assert.rejects(service.probe(scope), code('cleanup_pending'));
  await assert.rejects(service.probe(scope), code('cleanup_pending'));
  assert.equal(launched, 1);
  assert.equal((await service.probe(scope)).reason, 'not_installed');
  assert.equal(launched, 2);
});

function fakeDriver(options = {}) {
  return ({ instanceId, onEvent }) => {
    const threadId = 'native-thread', turnId = 'native-turn';
    const event = { source: 'codex', instanceId, threadId, turnId, scope: 'simulation' };
    return {
      async probe() {
        return { available: true, models: [{ id: command.model, name: 'Small' }], evidence: {
          source: 'codex', transport: 'stdio', scope: 'simulation', production: false,
          handshake: 'yes', account: 'yes', catalog: 'yes' } };
      },
      async start() { return { threadId, model: command.model }; },
      async turn() {
        onEvent({ ...event, type: 'accepted', seq: 1 });
        onEvent({ ...event, type: 'delta', seq: 2, text: 'partial' });
        for (const extra of [{ seq: 2 }, { turnId: 'other' }, { threadId: 'other' }, { instanceId: 'other' }]) {
          onEvent({ ...event, type: 'delta', seq: 3, text: 'wrong', ...extra });
        }
        await options.wait?.();
        return { turnId, status: 'completed', text: 'complete' };
      },
      async close() { return { instanceId, cleanup: 'confirmed', exited: true }; },
      ...options,
    };
  };
}

test('unproven release keeps Registry slot and durable barrier, only original scope can retry', async () => {
  const { registry, scope, make } = await setup();
  let attempts = 0;
  const service = make({ createDriver: args => fakeDriver({ close: async () => ({
    instanceId: ++attempts === 1 ? 'foreign' : args.instanceId, cleanup: 'confirmed', exited: true,
  }) })(args) });
  await assert.rejects(service.submit(scope, command), code('cleanup_pending'));
  const [item] = service.read(scope).items;
  assert(item.cleanupPending);
  assert.equal(item.cleanupRetryable, true);
  assert.equal(registry.liveCount(), 1);
  const recreated = make();
  assert.equal(recreated.read(scope, item.id).cleanupPending, true);
  assert.equal(recreated.read(scope, item.id).cleanupRetryable, false);
  await assert.rejects(recreated.cleanup(scope, item.id), code('missing'));
  await assert.rejects(service.cleanup({ ...scope, projectId: 'another' }, item.id), code('missing'));
  const next = { ...command, revision: 1, id: item.id, commandId: 'command-2' };
  await assert.rejects(service.submit(scope, next), code('cleanup_pending'));
  assert.deepEqual(await service.cleanup(scope, item.id), { released: true });
  assert.equal(registry.liveCount(), 0);
  const restored = await service.submit(scope, command);
  assert.equal(restored.cleanupPending, false);
  assert.equal(restored.turns.length, 1);
  assert.equal(attempts, 2);
});

test('conversation journal rejects prior valid snapshots after subsequent commands', async () => {
  const { journal, scope, dataDir } = await setup();
  journal.change(scope, data => { data.commands.push({ id: 'first' }); });
  const folder = path.join(dataDir, 'agent-conversations', 'subagent-conversations');
  const file = path.join(folder, fs.readdirSync(folder).find(n => n.endsWith('.json')));
  const saved = fs.readFileSync(file);
  journal.change(scope, data => { data.commands.push({ id: 'second' }); });
  fs.writeFileSync(file, saved);
  assert.throws(() => journal.read(scope), code('storage'));
  assert.throws(() => journal.change(scope, () => {}), code('storage'));
});

test('known native rejection survives an independent cleanup failure', async () => {
  const { scope, make, registry, journal } = await setup();
  let attempts = 0;
  const service = make({ createDriver: args => fakeDriver({
    history: async () => ({ threadId: 'native-thread', turns: [] }),
    turn: async () => { throw Object.assign(Error('private'), { acceptance: 'rejected', code: 'native_rejected' }); },
    close: async () => ({ instanceId: args.instanceId, exited: true,
      cleanup: ++attempts === 1 ? 'unknown' : 'confirmed' }),
  })(args) });
  await assert.rejects(service.submit(scope, command), code('cleanup_pending'));
  const [row] = service.read(scope).items;
  assert.equal(row.cleanupRetryable, true);
  assert.equal(journal.read(scope).commands.at(-1).error, 'native_rejected');
  await service.cleanup(scope, row.id);
  const retry = { ...command, id: row.id, commandId: 'command-2' };
  await assert.rejects(service.submit(scope, retry), code('native_rejected'));
  assert.equal(attempts, 3);
  assert.equal(registry.liveCount(), 0);
});

test('stale project during a turn: no stale receipt, no second launch, no live state after recreation', async () => {
  const { scope, make, live, registry } = await setup();
  let finish;
  const service = make({ createDriver: fakeDriver({ wait: () => new Promise(resolve => { finish = resolve; }) }) });
  const work = service.submit(scope, command);
  await tick();
  const [item] = service.read(scope).items;
  assert.equal(service.read(scope, item.id).live.text, 'partial');
  const other = { ...scope, workspaceEpoch: '2' };
  assert.deepEqual(service.read(other), { items: [] });
  assert.throws(() => service.read(other, item.id), code('missing'));
  assert.equal(make().read(scope, item.id).status, 'unknown');
  live.current = false;
  finish();
  await assert.rejects(work, code('stale_workspace'));
  assert.equal(registry.liveCount(), 0);
  live.current = true;
  assert.equal(service.read(scope, item.id).status, 'unknown');
  await assert.rejects(service.submit(scope, command), code('unknown'));
  await assert.rejects(service.submit(scope, { ...command, id: item.id, commandId: 'command-2' }), code('conflict'));
});

test('a rejected native turn stays rejected when the same launch also needs cleanup', async () => {
  const { scope, make, registry } = await setup();
  let attempts = 0;
  const service = make({ createDriver: args => fakeDriver({
    turn: async () => { throw Object.assign(Error('private'), { acceptance: 'rejected', code: 'native_rejected' }); },
    close: async () => ({ instanceId: args.instanceId, exited: true, cleanup: ++attempts === 1 ? 'unknown' : 'confirmed' }),
  })(args) });
  await assert.rejects(service.submit(scope, command), code('cleanup_pending'));
  const [row] = service.read(scope).items;
  assert.equal(row.status, 'idle');
  assert.ok(row.cleanupRetryable);
  assert.equal(row.sendError, 'native_rejected');
  await service.cleanup(scope, row.id);
  assert.equal(make().read(scope, row.id).sendError, 'native_rejected');
  await assert.rejects(service.submit(scope, command), code('native_rejected'));
  assert.equal(registry.liveCount(), 0);
  assert.equal(attempts, 2);
});

test('a failed preflight retains its own receipt and releases only the unbound placeholder', async () => {
  const { scope, make, registry } = await setup();
  for (const failure of ['login_required', 'model_unavailable']) {
    let attempts = 0, launches = 0;
    const service = make({ createDriver: args => {
      launches++;
      return fakeDriver({
        probe: async () => ({ available: false, reason: failure }),
        start: assert.fail, turn: assert.fail,
        close: async () => ({ instanceId: args.instanceId, exited: true, cleanup: ++attempts === 1 ? 'unknown' : 'confirmed' }),
      })(args);
    } });
    const request = { ...command, commandId: 'command-' + failure };
    await assert.rejects(service.submit(scope, request), code('cleanup_pending'));
    const [row] = service.read(scope).items;
    assert.equal(row.sendError, failure);
    assert.equal(row.unbound, true);
    assert.equal(row.status, 'idle');
    assert.equal(row.cleanupRetryable, true);
    await service.cleanup(scope, row.id);
    const reopened = make();
    assert.deepEqual(reopened.read(scope), { items: [] });
    await assert.rejects(reopened.submit(scope, request), code(failure));
    assert.equal(launches, 1);
    assert.equal(attempts, 2);
    assert.equal(registry.liveCount(), 0);
  }
});

test('unknown acceptance is durable, a proven rejection does not create a fake answer', async () => {
  const { scope, make } = await setup();
  for (const acceptance of ['rejected', 'unknown']) {
    let calls = 0;
    const service = make({ createDriver: fakeDriver({ turn: async () => {
      calls++;
      throw Object.assign(Error('private'), { acceptance });
    }, start: async () => ({ threadId: acceptance, model: command.model }) }) });
    const input = { ...command, commandId: 'command-' + acceptance };
    const expected = acceptance === 'unknown' ? 'unknown' : 'native_rejected';
    await assert.rejects(service.submit(scope, input), code(expected));
    await assert.rejects(service.submit(scope, input), code(expected));
    assert.equal(calls, 1);
    const [item] = service.read(scope).items;
    assert.equal(item.status, acceptance === 'unknown' ? 'unknown' : 'idle');
    assert.deepEqual(service.read(scope, item.id).turns, []);
  }
});

test('inputs, scope, profile and model restrictions deny before dispatch', async () => {
  const { scope, make, live, root, registry, service, profileFor } = await setup();
  for (const input of [{ confirm: 1 }, { id: '' }, { prompt: ' ' }, { revision: -1 }, { model: '../bad' }]) {
    await assert.rejects(service.submit(scope, { ...command, ...input }), code('invalid_request'));
  }
  await assert.rejects(service.submit(scope, { ...command, prompt: '中'.repeat(30000) }), code('input_limit'));
  await assert.rejects(service.submit(scope, command, { ...material, truncated: true }), code('invalid_material'));
  live.protected.push(root);
  await assert.rejects(service.submit(scope, command), code('profile_changed'));
  live.protected.pop();
  const wrong = make({ profileFor: () => ({ ...profileFor(), identity: 'a'.repeat(64) }) });
  await assert.rejects(wrong.probe(scope), code('profile_changed'));
  const unproven = make({ createDriver: fakeDriver({ probe: async () => ({ available: true,
    models: [{ id: command.model, name: 'Small' }] }) }) });
  await assert.rejects(unproven.submit(scope, { ...command, commandId: 'command-2' }), code('qualification_required'));
  assert.equal(live.launches, 0);
  assert.equal(registry.liveCount(), 0);
  assert.deepEqual(service.read(scope), { items: [] });
});

test('private store checks lock, checksum, hard links, deleted records, protected roots and owner replacement', async () => {
  const { scope, journal, dataDir, live, storage, privateJournal } = await setup();
  live.protected.push(dataDir);
  assert.throws(() => journal.change(scope, assert.fail), code('storage'));
  live.protected.pop();
  journal.change(scope, () => {});
  const dir = path.join(dataDir, 'agent-conversations', 'subagent-conversations');
  const [file] = fs.readdirSync(dir);
  const record = path.join(dir, file);
  const saved = fs.readFileSync(record);
  const lock = path.join(dir, '.writer-' + file.slice(0, -5) + '.lock');
  fs.writeFileSync(lock, '');
  assert.throws(() => journal.change(scope, assert.fail), code('conflict'));
  fs.unlinkSync(lock);
  const copy = path.join(dataDir, 'hard-link');
  fs.linkSync(record, copy);
  assert.throws(() => journal.read(scope), code('storage'));
  fs.unlinkSync(copy);
  fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(saved), checksum: 'bad' }));
  assert.throws(() => journal.change(scope, assert.fail), code('storage'));
  fs.writeFileSync(record, saved);
  assert.equal(journal.read(scope).revision, 1);
  fs.unlinkSync(record);
  assert.throws(() => journal.read(scope), code('storage'));
  const base = path.dirname(dir);
  fs.renameSync(base, path.join(dataDir, 'old'));
  fs.mkdirSync(base);
  assert.throws(() => journal.read(scope), code('storage'));
  const denied = privateJournal({ ...storage, createStoreDisk: opts => storage.createStoreDisk({
    ...opts, privacyCheck: () => false }) });
  assert.throws(() => denied.change(scope, assert.fail), code('privacy_unavailable'));
});
