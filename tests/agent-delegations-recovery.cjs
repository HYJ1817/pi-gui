'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { testTemp } = require('./fixtures/test-temp.cjs');

const scope = { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch',
  conversationId: 'conversation', nativeSessionId: 'native', branchEpoch: 3 };
const cmd = { type: 'delegate', commandId: 'start', target: 'pi', model: 'fake', prompt: 'test',
  material: { digest: 'a'.repeat(64), text: 'preview', included: ['fixture'], excluded: [], truncated: false } };
const result = { text: 'reply', threadId: 'thread', turnId: 'turn', status: 'completed' };
const send = id => ({ type: 'deliver', mode: 'manual', id, commandId: 'send' });
const stop = ({ id, revision }) => ({ type: 'stop', id, revision, commandId: 'halt' });
const create = async (dataDir, options = {}) => {
  const { createDelegations } = await import('../server/agent-delegations/index.js');
  const { createStoreDisk } = await import('../server/subagents/store-fs.js');
  return createDelegations({ dataDir, isCurrent: () => true,
    createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }), ...options });
};

function allowFixtureUsers(file, inherited = false) {
  const executable = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
  const result = spawnSync(executable, [file, '/grant', '*S-1-5-32-545:' + (inherited ? '(OI)(CI)' : '') + '(R)'],
    { windowsHide: true, stdio: 'ignore', timeout: 10000 });
  assert.equal(result.status, 0);
}

// A separate Node instance leaves without running finally blocks. The test
// parent created and owns the entire fixture. No server, model or user profile.
async function interrupted(dir, stage) {
  if (['release', 'retained', 'no-ack', 'failed', 'cancel'].includes(stage)) {
    const { createDispatch } = await import('../server/agent-platform/dispatch.js');
    const identity = 'b'.repeat(64), instanceId = 'original', model = cmd.model;
    const dispatch = createDispatch({
      current: () => true, verifyRoot() {},
      profileFor: () => ({ cwd: dir, identity, model, materialDigest: cmd.material.digest,
        claim: () => ({ identity }) }),
      registry: { reserveExternal: () => ({ instanceId, cwd: dir, assertCurrent() {},
        release() {
          if (stage !== 'retained') process.exit(44);
          throw Error('release failed');
        } }) },
      drivers: { codex: ({ onEvent }) => ({
        probe: () => ({ available: true, models: [{ id: model }] }),
        start: () => ({ threadId: result.threadId, model }),
        interrupt() {},
        async turn() {
          fs.appendFileSync(path.join(dir, 'turns'), 'sent\n');
          if (stage === 'no-ack') return result;
          onEvent({ instanceId, type: 'accepted', source: 'codex', threadId: result.threadId, turnId: result.turnId });
          if (stage === 'failed') throw Error('unconfirmed');
          if (stage === 'cancel') await service.act(scope, stop(service.read(scope).items[0]));
          return result;
        },
      }) },
    });
    const service = await create(dir, { dispatch });
    const { item } = await service.act(scope, { ...cmd, target: 'codex' });
    assert.equal(item.members[0].cleanupRetryable, true);
    process.exit(45);
  }
  const service = await create(dir, {
    dispatch: async () => {
      if (stage === 'dispatch') process.exit(41);
      return result;
    },
    deliver: async () => process.exit(42),
  });
  if (stage === 'stop') {
    await service.act(scope, stop(service.read(scope).items[0]));
    process.exit(43);
  }
  const { item } = await service.act(scope, cmd);
  await service.act(scope, send(item.id));
}

if (process.argv[2] === '--interrupt') {
  interrupted(process.argv[3], process.argv[4]).catch(() => { process.exitCode = 2; });
} else {
  for (const stage of ['no-ack', 'failed', 'cancel']) {
    test(`orphaned ${stage} release blocks a new command even after a process restart`, async () => {
      const dir = testTemp('pi-delegation-orphan-');
      const child = spawnSync(process.execPath, [__filename, '--interrupt', dir, stage], {
        cwd: dir, windowsHide: true, timeout: 20000, env: { ...process.env, NODE_TEST_CONTEXT: '' },
      });
      assert.equal(child.status, 44, child.stderr?.toString());
      const attempts = [];
      const service = await create(dir, { dispatch(_, member) { attempts.push(member.target); return result; } });
      const command = { ...cmd, target: 'codex' };
      const [item] = service.read(scope).items, [member] = item.members;
      assert.equal(member.status, 'unknown');
      assert.equal(member.text, undefined);
      assert.equal(member.cleanupReason, 'cleanup_unconfirmed');
      assert.equal(member.cleanupPending, true);
      assert.equal(member.cleanupRetryable, false);
      assert.equal(item.stopRequested, stage === 'cancel');
      assert.ok((await service.act(scope, command)).replayed);
      await assert.rejects(service.act(scope, { ...command, commandId: 'new' }), { code: 'cleanup_pending' });
      await assert.rejects(service.act(scope, { type: 'cleanup', id: member.id, commandId: 'retry' }), { code: 'not_found' });
      await service.act(scope, { ...cmd, commandId: 'unrelated-pi' });
      assert.deepEqual(attempts, ['pi']);
      assert.equal(fs.readFileSync(path.join(dir, 'turns'), 'utf8'), 'sent\n');
    });
  }

  for (const outcome of ['answer', 'no-ack', 'released']) {
    test(`recover a lost settlement and ${outcome} without sending or releasing twice`, async () => {
      const { createStoreDisk } = await import('../server/subagents/store-fs.js');
      const { createLedger } = await import('../server/agent-delegations/ledger.js');
      const dir = testTemp('pi-delegation-republish-');
      let failing = false, calls = 0, releases = 0, writes = 0;
      const ledger = createLedger(dir, opts => createStoreDisk({ ...opts, privacyCheck: () => true,
        checkpoint() { writes++; if (failing) throw Error('unavailable'); } }));
      const stopBinding = { owner: 'original' };
      const service = await create(dir, { ledger, stopBinding, dispatch(_, __, { onCleanup, onResult }) {
        calls++;
        failing = true;
        try {
          if (outcome === 'no-ack') throw Error('unverified');
          onResult(result);
          return result;
        } finally {
          if (outcome === 'released') releases++;
          else onCleanup(() => { releases++; });
        }
      } });
      await assert.rejects(service.act(scope, cmd), { code: 'ledger_unavailable' });
      failing = false;
      const own = await create(dir, { ledger, stopBinding });
      const beforeRead = writes;
      const [item] = own.read(scope).items, [member] = item.members;
      assert.equal(member.cleanupRetryable, true);
      assert.equal(member.cleanupPending, true);
      assert.equal(member.text, outcome === 'no-ack' ? undefined : result.text);
      assert.equal(item.receipt.state, 'withheld');
      assert.equal(writes, beforeRead, 'no writes on read');
      const retry = { type: 'cleanup', id: member.id, revision: item.revision, commandId: 'repair' };
      const other = await create(dir, { ledger, stopBinding: { owner: 'other' } });
      assert.equal(other.read(scope).items[0].members[0].cleanupRetryable, false);
      await assert.rejects(other.act(scope, retry), { code: 'not_found' });
      assert.ok((await service.act(scope, cmd)).replayed);
      await assert.rejects(service.act(scope, { ...cmd, commandId: 'more' }), { code: 'cleanup_pending' });
      assert.equal((await own.act(scope, retry)).item.members[0].text, undefined);
      assert.ok((await own.act(scope, retry)).replayed);
      const [saved] = (await create(dir)).read(scope).items;
      assert.equal(saved.members[0].text, outcome === 'no-ack' ? undefined : result.text);
      assert.equal(saved.members[0].cleanupConfirmed, true);
      assert.equal(saved.receipt.state, outcome === 'no-ack' ? 'withheld' : 'pending');
      assert.equal(calls, 1);
      assert.equal(releases, 1);
      const revived = await create(dir, { dispatch: () => ({ ...result, threadId: 'fresh', turnId: 'fresh' }) });
      assert.equal((await revived.act(scope, { ...cmd, commandId: 'new' })).item.status, 'completed');
    });
  }

  test('save a missing settlement even when the original close result is permanently unknown', async () => {
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    const dir = testTemp('pi-delegation-save-only-');
    let failing = false, releases = 0, calls = 0;
    const service = await create(dir, {
      createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true,
        checkpoint() { if (failing) throw Error('unavailable'); } }),
      dispatch(_, __, { onCleanup, onResult }) {
        calls++;
        failing = true;
        try { onResult(result); }
        finally { onCleanup(() => { releases++; }, undefined, () => false); }
      },
    });
    await assert.rejects(service.act(scope, cmd), { code: 'ledger_unavailable' });
    failing = false;
    const [item] = service.read(scope).items, [member] = item.members;
    assert.equal(member.text, result.text);
    assert.equal(member.settlementPending, true);
    assert.equal(member.cleanupRetryable, false);
    assert.equal(item.receipt.state, 'withheld');
    const save = { type: 'cleanup', id: member.id, commandId: 'save', revision: item.revision };
    assert.equal((await service.act(scope, save)).item.members[0].text, undefined);
    assert.equal((await service.act(scope, save)).replayed, true);
    for (const owner of [service, await create(dir)]) {
      const [row] = owner.read(scope).items, [saved] = row.members;
      assert.equal(saved.text, result.text);
      assert.equal(saved.settlementPending, undefined);
      assert.equal(saved.cleanupConfirmed, undefined);
      assert.equal(saved.cleanupRetryable, false);
      assert.equal(saved.cleanupReason, 'cleanup_unconfirmed');
      assert.equal(row.receipt.state, 'pending');
      await assert.rejects(owner.act(scope, { ...save, revision: row.revision, commandId: 'new' }), { code: 'not_found' });
    }
    await assert.rejects(service.act(scope, { ...cmd, commandId: 'again' }), { code: 'cleanup_pending' });
    assert.equal(calls, 1);
    assert.equal(releases, 0);
  });

  test('Stop reaches only the running sibling and can be replayed during release', async t => {
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    t.after(() => gate.resolve());
    const signals = {};
    const own = await create(testTemp('pi-delegation-release-stop-'), {
      stopBinding: { owner: 'original' },
      async dispatch(_, { target }, { signal, onResult, onReleaseStart }) {
        signals[target] = signal;
        if (target === 'codex') onResult(result);
        else await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        onReleaseStart();
        if (target === 'pi') started.resolve();
        await gate.promise;
        if (signal.aborted) throw Object.assign(Error('stopped'), { code: 'stopped' });
        return result;
      },
    });
    const first = own.act(scope, { type: 'delegate', material: cmd.material, commandId: 'pair',
      members: ['codex', 'pi'].map(target => ({ target, model: 'fake', prompt: 'test' })) });
    const [item] = own.read(scope).items;
    assert.deepEqual(own.activeStops().items, [{ id: item.id }]);
    const halt = stop(item);
    await own.act(scope, halt);
    assert.equal(signals.codex.aborted, false);
    assert.equal(signals.pi.aborted, true);
    await started.promise;
    assert.deepEqual(own.activeStops().items, []);
    assert.equal((await own.act(scope, halt)).replayed, true);
    gate.resolve();
    await first;
    assert.equal(own.read(scope).items[0].members[0].text, result.text);
  });

  test('cleanup retains its slot at the 4096 ordinary command limit', async () => {
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    const { createLedger } = await import('../server/agent-delegations/ledger.js');
    const dir = testTemp('pi-delegation-full-');
    const ledger = createLedger(dir, opts => createStoreDisk({ ...opts, privacyCheck: () => true }));
    let releases = 0;
    ledger.update(scope, data => {
      data.commands = Array.from({ length: 4095 }, (_, i) => ({ type: 'stop', commandId: 'old-' + i }));
      return true;
    });
    const service = await create(dir, { ledger, dispatch(_, __, { onCleanup }) {
      onCleanup(() => { releases++; });
      return result;
    } });
    const { item } = await service.act(scope, cmd);
    const retry = { type: 'cleanup', id: item.members[0].id, commandId: 'retry' };
    assert.ok((await service.act(scope, retry)).item.members[0].cleanupConfirmed);
    assert.ok((await service.act(scope, retry)).replayed);
    assert.equal(releases, 1);
    await assert.rejects(service.act(scope, { ...cmd, commandId: 'more' }), { code: 'ledger_full' });
  });

  test('near the byte ceiling, admission reserves space for results and cleanup before dispatch', async () => {
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    const { createLedger } = await import('../server/agent-delegations/ledger.js');
    const dir = testTemp('pi-delegation-bytes-');
    const ledger = createLedger(dir, opts => createStoreDisk({ ...opts, privacyCheck: () => true }));
    let sends = 0;
    ledger.update(scope, data => {
      data.padding = 'x'.repeat(16 * 1024 * 1024 - 8192);
      return true;
    });
    const service = await create(dir, { ledger, dispatch() {
      sends++;
      return { ...result, text: '"'.repeat(32768) };
    } });
    await assert.rejects(service.act(scope, cmd), { code: 'ledger_full' });
    assert.equal(sends, 0);
  });

  test('a second writer cannot consume the original host’s pending answer budget', async t => {
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    const { createLedger } = await import('../server/agent-delegations/ledger.js');
    const dir = testTemp('pi-delegation-reserved-');
    const open = () => createLedger(dir, opts => createStoreDisk({ ...opts, privacyCheck: () => true }));
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    t.after(() => gate.resolve());
    const ledger = open();
    ledger.update(scope, data => {
      data.padding = 'x'.repeat(16 * 1024 * 1024 - 74 * 1024);
      return true;
    });
    const text = '"'.repeat(32768);
    let releases = 0;
    const own = await create(dir, { ledger, async dispatch(_, __, { onCleanup }) {
      entered.resolve();
      await gate.promise;
      onCleanup(() => { releases++; });
      return { ...result, text };
    } });
    const task = own.act(scope, cmd);
    await Promise.race([entered.promise, task.then(() => assert.fail('dispatch was not reached'))]);
    const other = open();
    assert.throws(() => other.update(scope, data => {
      data.padding += 'x'.repeat(8192);
      return true;
    }), { code: 'ledger_full' });
    assert.equal(own.read(scope).items[0].members[0].resultReserved, undefined);
    gate.resolve();
    const { item } = await task;
    assert.equal(own.read(scope).items[0].members[0].text, text);
    await own.act(scope, { type: 'cleanup', id: item.members[0].id, commandId: 'r'.repeat(200) });
    const member = other.read(scope).items[0].members[0];
    assert.equal(member.resultReserved, undefined);
    assert.equal(member.cleanupConfirmed, true);
    assert.equal(releases, 1);
  });

  test('a cold v1 orphan does not displace a saved reply at the byte ceiling', async () => {
    const { digest } = await import('../server/agent-delegations/contract.js');
    const { randomUUID } = await import('node:crypto');
    const dir = testTemp('pi-delegation-orphan-return-');
    const service = await create(dir, { dispatch: () => result });
    const { item } = await service.act(scope, cmd);
    const root = path.join(dir, 'agent-delegations', 'subagent-tasks');
    const file = path.join(root, fs.readdirSync(root).find(name => name.endsWith('.json')));
    const { data } = JSON.parse(fs.readFileSync(file));
    data.version = 1;
    delete data.items[0].members[0].cleanupConfirmed;
    const orphan = { ...data.items[0], id: randomUUID(), revision: 1, commandId: 'lost',
      receipt: { deliveryId: randomUUID(), state: 'waiting' },
      members: [{ id: randomUUID(), commandId: randomUUID(), target: 'pi', model: 'fake',
        promptDigest: 'c'.repeat(64), status: 'dispatching', threadId: null }] };
    data.items.push(orphan);
    data.commands.push({ type: 'delegate', commandId: orphan.commandId, batchId: orphan.id,
      requestDigest: orphan.requestDigest });
    data.padding = '';
    const encode = () => Buffer.from(JSON.stringify({ data, checksum: digest(data) }));
    data.padding = 'x'.repeat(16 * 1024 * 1024 - 32 * 1024 - encode().length);
    const legacy = encode();
    fs.writeFileSync(file, legacy);
    let deliveries = 0, attempts = 0;
    const reopened = await create(dir, {
      dispatch: () => { attempts++; return result; },
      deliver: () => { deliveries++; return { accepted: true }; },
    });
    assert.equal(reopened.read(scope).items[1].members[0].cleanupReason, 'cleanup_unconfirmed');
    assert.equal((await reopened.act(scope, cmd)).replayed, true);
    assert.deepEqual(fs.readFileSync(file), legacy);
    assert.equal((await reopened.act(scope, send(item.id))).item.receipt.state, 'accepted');
    assert.equal((await reopened.act(scope, send(item.id))).replayed, true);
    assert.equal(deliveries, 1);
    assert.equal(JSON.parse(fs.readFileSync(file)).data.version, 2);
    await assert.rejects(reopened.act(scope, { ...cmd, commandId: 'more' }), { code: 'cleanup_pending' });
    assert.equal(attempts, 0);
  });

  for (const stage of ['release', 'retained']) {
    test(`restart during ${stage} preserves the answer without restoring a lease`, async () => {
      const dir = testTemp('pi-delegation-cleanup-restart-');
      const child = spawnSync(process.execPath, [__filename, '--interrupt', dir, stage], {
        cwd: dir, windowsHide: true, timeout: 20000, env: { ...process.env, NODE_TEST_CONTEXT: '' },
      });
      assert.equal(child.status, stage === 'release' ? 44 : 45, child.stderr?.toString());
      let effects = 0;
      const service = await create(dir, { dispatch() { effects++; }, deliver() { effects++; } });
      const [item] = service.read(scope).items, [member] = item.members;
      assert.equal(member.text, result.text);
      assert.equal(member.status, 'completed');
      assert.equal(member.cleanupPending, true);
      assert.equal(member.cleanupRetryable, false);
      assert.equal(member.cleanupReason, 'cleanup_unconfirmed');
      assert.equal(member.canFollowUp, false);
      assert.equal(item.receipt.state, 'pending');
      const command = { ...cmd, target: 'codex' };
      assert.equal((await service.act(scope, command)).replayed, true);
      await assert.rejects(service.act(scope, { ...command, commandId: 'new' }), { code: 'cleanup_pending' });
      await assert.rejects(service.act(scope, { type: 'followup', commandId: 'more', id: member.id,
        prompt: 'clarify', material: cmd.material }), { code: 'cleanup_pending' });
      await assert.rejects(service.act(scope, { type: 'cleanup', id: member.id, commandId: 'retry' }), { code: 'not_found' });
      assert.deepEqual(service.read(scope).items, [item]);
      assert.equal(fs.readFileSync(path.join(dir, 'turns'), 'utf8'), 'sent\n');
      assert.equal(effects, 0);
    });
  }

  test('lost answer acknowledgement and failed release publication keep the original receipt recoverable', async () => {
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    let turns = 0, releases = 0, writes = 0;
    const service = await create(testTemp('pi-delegation-checkpoint-'), {
      dispatch(_, __, { onResult }) {
        turns++;
        try { onResult(result); }
        finally { releases++; }
        return result;
      },
      createStoreDisk(opts) {
        const disk = createStoreDisk({ ...opts, privacyCheck: () => true });
        return { ...disk, write(...args) {
          if (++writes === 3) throw Error('confirmation write failed');
          disk.write(...args);
          if (writes === 2) throw Error('answer acknowledgement lost');
        } };
      },
    });
    await assert.rejects(service.act(scope, cmd), { code: 'ledger_unavailable' });
    const [item] = service.read(scope).items, [member] = item.members;
    assert.equal(member.text, result.text);
    assert.equal(member.cleanupRetryable, true);
    assert.equal((await service.act(scope, cmd)).replayed, true);
    await service.act(scope, { type: 'cleanup', id: member.id, commandId: 'confirm' });
    const [saved] = service.read(scope).items;
    assert.equal(saved.members[0].cleanupConfirmed, true);
    assert.deepEqual(saved.receipt, item.receipt);
    assert.equal(turns, 1);
    assert.equal(releases, 1);
  });

  test('a failed cleanup publication retries only the ledger write, never the released lease', async () => {
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    let turns = 0, releases = 0, fail = true;
    const service = await create(testTemp('pi-delegation-cleanup-ledger-'), {
      dispatch(_, __, { onCleanup }) {
        turns++;
        onCleanup(() => { releases++; });
        return result;
      },
      createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true,
        checkpoint() { if (fail && releases) throw Error('write failed'); } }),
    });
    const { item } = await service.act(scope, cmd);
    const retry = { type: 'cleanup', id: item.members[0].id, commandId: 'retry' };
    await assert.rejects(service.act(scope, retry), { code: 'ledger_unavailable' });
    assert.equal(service.read(scope).items[0].members[0].cleanupPending, true);
    fail = false;
    await service.act(scope, retry);
    const [saved] = service.read(scope).items[0].members;
    assert.equal(saved.cleanupConfirmed, true);
    assert.equal(saved.canFollowUp, false);
    assert.equal(saved.text, result.text);
    assert.equal(turns, 1);
    assert.equal(releases, 1);
  });

  test('a v1 ledger upgrades only on mutation and unknown versions reject even valid checksums', async () => {
    const { digest } = await import('../server/agent-delegations/contract.js');
    const dir = testTemp('pi-delegation-version-');
    const service = await create(dir, { dispatch: () => result });
    const { item } = await service.act(scope, cmd);
    const root = path.join(dir, 'agent-delegations', 'subagent-tasks');
    const file = path.join(root, fs.readdirSync(root).find(name => name.endsWith('.json')));
    const { data } = JSON.parse(fs.readFileSync(file));
    delete data.items[0].members[0].cleanupConfirmed;
    function writeVersion(version) {
      data.version = version;
      fs.writeFileSync(file, JSON.stringify({ data, checksum: digest(data) }));
      return fs.readFileSync(file);
    }
    const legacy = writeVersion(1);
    const reopened = await create(dir, { deliver: () => ({ accepted: true }) });
    assert.equal(reopened.read(scope).items[0].members[0].text, result.text);
    assert.equal((await reopened.act(scope, cmd)).replayed, true);
    assert.deepEqual(fs.readFileSync(file), legacy);
    await reopened.act(scope, send(item.id));
    assert.equal(JSON.parse(fs.readFileSync(file)).data.version, 2);
    for (const version of [3, 4]) {
      // v3 requires the member controls schema. v4 is not known.
      const future = writeVersion(version);
      const other = await create(dir);
      await assert.rejects(other.act(scope, stop(item)), { code: 'ledger_corrupt' });
      assert.deepEqual(fs.readFileSync(file), future);
    }
  });

  test('Windows TEMP: a long-lived delegation ledger rechecks privacy before a new branch writes',
    { skip: process.platform !== 'win32' }, async () => {
      const { createStoreDisk } = await import('../server/subagents/store-fs.js');
      const { createStorePermissions } = await import('../server/subagents/store-permissions.js');
      const dataDir = testTemp('pi-delegation-acl-');
      let started = 0;
      const service = await create(dataDir, { createStoreDisk, dispatch: () => { started++; return result; } });
      await service.act(scope, cmd);
      const dir = path.join(dataDir, 'agent-delegations', 'subagent-tasks');
      const names = fs.readdirSync(dir);
      assert.equal(names.length, 1);
      const file = path.join(dir, names[0]), bytes = fs.readFileSync(file);
      allowFixtureUsers(dir, true);
      assert.throws(() => createStorePermissions().check(dir, true),
        { code: 'subagent_storage_private_unavailable' });
      await assert.rejects(service.act({ ...scope, branchEpoch: 4 }, cmd), { code: 'privacy_unavailable' });
      assert.throws(() => service.read(scope), { code: 'privacy_unavailable' });
      assert.equal(started, 1);
      assert.deepEqual(fs.readdirSync(dir), names);
      assert.deepEqual(fs.readFileSync(file), bytes);
    });

  test('Windows TEMP: recheck the staged file ACL before publishing a delegation revision',
    { skip: process.platform !== 'win32' }, async () => {
      const { createStoreDisk } = await import('../server/subagents/store-fs.js');
      const dataDir = testTemp('pi-delegation-staged-acl-');
      const dir = path.join(dataDir, 'agent-delegations', 'subagent-tasks');
      let started = 0, stage = 0;
      const service = await create(dataDir, {
        createStoreDisk: opts => createStoreDisk({ ...opts, checkpoint() {
          if (++stage !== 1) return;
          const staged = fs.readdirSync(dir).filter(name => name.endsWith('.tmp'));
          assert.equal(staged.length, 1);
          allowFixtureUsers(path.join(dir, staged[0]));
        } }),
        dispatch: () => { started++; return result; },
      });
      await assert.rejects(service.act(scope, cmd), { code: 'privacy_unavailable' });
      assert.equal(stage, 1);
      assert.equal(started, 0);
      assert.deepEqual(fs.readdirSync(dir), []);
      assert.equal(service.read(scope).items.length, 0);
    });

  test('request-local services can share a host ledger without receiving store credentials', async () => {
    const { createDelegations } = await import('../server/agent-delegations/index.js');
    const { createLedger } = await import('../server/agent-delegations/ledger.js');
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    const ledger = createLedger(testTemp('pi-agent-delegations-host-'),
      opts => createStoreDisk({ ...opts, privacyCheck: () => true }));
    const service = () => createDelegations({ ledger, isCurrent: () => true, dispatch: () => result });
    const { item } = await service().act(scope, cmd);
    assert.equal(service().read(scope).items[0].id, item.id);
    assert.equal((await service().act(scope, cmd)).replayed, true);
  });

  for (const stage of ['dispatch', 'delivery']) {
    test('process interruption during ' + stage + ' leaves only an unknown, never a replay', async () => {
      const dataDir = testTemp('pi-agent-delegations-crash-');
      const child = spawnSync(process.execPath, [__filename, '--interrupt', dataDir, stage], {
        cwd: dataDir, windowsHide: true, timeout: 20000, env: { ...process.env, NODE_TEST_CONTEXT: '' },
      });
      assert.equal(child.status, stage === 'dispatch' ? 41 : 42, child.stderr?.toString());
      let effects = 0;
      const fail = () => { effects++; throw Error('duplicate'); };
      const service = await create(dataDir, { dispatch: fail, deliver: fail });
      const [item] = service.read(scope).items;
      assert.equal(item.status, stage === 'dispatch' ? 'unknown' : 'completed');
      assert.equal(item.receipt.state, stage === 'dispatch' ? 'withheld' : 'unknown');
      assert.equal((await service.act(scope, cmd)).replayed, true);
      if (stage === 'dispatch') {
        await assert.rejects(service.act(scope, send(item.id)), { code: 'delivery_unavailable' });
        await assert.rejects(service.act(scope, { type: 'followup', id: item.members[0].id,
          material: cmd.material, prompt: 'next', commandId: 'more' }), { code: 'followup_unavailable' });
      } else {
        assert.equal((await service.act(scope, send(item.id))).replayed, true);
        const lost = await service.act(scope, { ...send(item.id), mode: 'tool', commandId: 'another' });
        assert.equal(lost.item.receipt.state, 'unknown');
        assert.equal(lost.item.receipt.deliveryId, item.receipt.deliveryId);
      }
      assert.equal(effects, 0);
    });
  }

  test('replaying a durable Stop aborts live reviewer work after the first receipt was lost', async () => {
    const dataDir = testTemp('pi-agent-delegations-stop-');
    const held = Promise.withResolvers(), signals = [];
    const service = await create(dataDir, {
      dispatch: async (_, __, { signal }) => {
        signals.push(signal);
        await held.promise;
        return result;
      },
    });
    const task = service.act(scope, cmd);
    for (let i = 0; i < 100 && !signals.length; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(signals.length, 1);
    const [row] = service.read(scope).items;
    const halt = stop(row);
    const child = spawnSync(process.execPath, [__filename, '--interrupt', dataDir, 'stop'], {
      cwd: dataDir, windowsHide: true, timeout: 20000, env: { ...process.env, NODE_TEST_CONTEXT: '' },
    });
    assert.equal(child.status, 43, child.stderr?.toString());
    assert.equal((await service.act(scope, halt)).replayed, true);
    assert.equal(signals[0].aborted, true);
    held.resolve();
    const settled = await task;
    assert.equal(settled.item.stopRequested, true);
    assert.equal(settled.item.receipt.state, 'withheld');
  });

  test('a durable Stop replay cannot cancel a bound flight from another generation or ledger', async t => {
    const { createLedger } = await import('../server/agent-delegations/ledger.js');
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    const dataDir = testTemp('pi-agent-delegations-stop-owner-');
    const openLedger = () => createLedger(dataDir, opts => createStoreDisk({ ...opts, privacyCheck: () => true }));
    const ledger = openLedger(), held = Promise.withResolvers();
    const stopBinding = { scope: { owner: { runtimeGeneration: 'original' } }, branchEpoch: 3 };
    let signal;
    const service = await create(dataDir, { ledger, stopBinding, dispatch: async (_, __, options) => {
      signal = options.signal;
      await held.promise;
      return result;
    } });
    const task = service.act(scope, cmd);
    t.after(async () => { held.resolve(); await task; });
    assert.ok(signal && !signal.aborted);
    const halt = stop(service.read(scope).items[0]);
    // The child cannot see the parent's controllers. It simulates a durable
    // Stop receipt with no cancellation acknowledgement in the host process.
    const child = spawnSync(process.execPath, [__filename, '--interrupt', dataDir, 'stop'], {
      cwd: dataDir, windowsHide: true, timeout: 20000, env: { ...process.env, NODE_TEST_CONTEXT: '' },
    });
    assert.equal(child.status, 43, child.stderr?.toString());
    for (const options of [
      { ledger },
      { ledger, stopBinding: { ...stopBinding, scope: { owner: { runtimeGeneration: 'new' } } } },
      { ledger: openLedger(), stopBinding },
    ]) {
      const outside = await create(dataDir, options);
      await assert.rejects(outside.act(scope, halt), { code: 'stale_parent' });
      assert.equal(signal.aborted, false);
    }
    assert.equal((await service.act(scope, halt)).replayed, true);
    assert.equal(signal.aborted, true);
    held.resolve();
    assert.equal((await task).item.receipt.state, 'withheld');
  });

  test('real private disk, reopened snapshots, single writer and damaged evidence', async () => {
    const dataDir = testTemp('pi-agent-delegations-private-');
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    let attempts = 0;
    const options = { createStoreDisk, dispatch: () => { attempts++; return result; } };
    const service = await create(dataDir, options);
    const { item } = await service.act(scope, cmd);
    assert.equal(item.status, 'completed');
    const second = await create(dataDir, options);
    assert.equal(second.read(scope).items[0].members[0].text, result.text);
    const folder = path.join(dataDir, 'agent-delegations', 'subagent-tasks');
    const name = fs.readdirSync(folder).find(f => f.endsWith('.json'));
    const file = path.join(folder, name);
    const lock = path.join(folder, '.writer-' + path.basename(name, '.json') + '.lock');
    fs.writeFileSync(lock, 'unresolved', { flag: 'wx', mode: 0o600 });
    await assert.rejects(second.act(scope, { ...cmd, commandId: 'new' }), { code: 'ledger_busy' });
    assert.equal(fs.readFileSync(lock, 'utf8'), 'unresolved');
    fs.unlinkSync(lock);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    record.data.items[0].members[0].text = 'tampered';
    fs.writeFileSync(file, JSON.stringify(record));
    assert.throws(() => service.read(scope), { code: 'ledger_corrupt' });
    await assert.rejects(second.act(scope, cmd), { code: 'ledger_corrupt' });
    assert.equal(attempts, 1);
  });

  test('lost disk acknowledgement after the rename cannot authorize another dispatch or send', async () => {
    const { createStoreDisk } = await import('../server/subagents/store-fs.js');
    for (const failAt of [1, 2, 3, 4]) {
      const dataDir = testTemp('pi-agent-delegations-ack-');
      let count = 0, sent = 0, delivered = 0;
      const options = {
        dispatch: () => { sent++; return result; },
        deliver: () => { delivered++; return { accepted: true }; },
        createStoreDisk(opts) {
          const disk = createStoreDisk({ ...opts, privacyCheck: () => true });
          return { ...disk, write(...args) {
            disk.write(...args);
            if (++count === failAt) throw Error('ack lost');
          } };
        },
      };
      const service = await create(dataDir, options);
      await assert.rejects(async () => {
        const { item } = await service.act(scope, cmd);
        await service.act(scope, send(item.id));
      }, { code: 'ledger_unavailable' });
      const second = await create(dataDir, options);
      const { item, replayed } = await second.act(scope, cmd);
      assert.equal(replayed, true);
      assert.equal(item.status, failAt === 1 ? 'unknown' : 'completed');
      assert.equal(item.receipt.state, ['withheld', 'pending', 'unknown', 'accepted'][failAt - 1]);
      if (failAt > 2) {
        const loser = await second.act(scope, { ...send(item.id), mode: 'tool', commandId: 'other' });
        assert.equal(loser.replayed, true);
      }
      assert.equal(sent, failAt === 1 ? 0 : 1);
      assert.equal(delivered, failAt === 4 ? 1 : 0);
    }
  });

  for (const failAt of [1, 2, 3, 4]) {
    test('failed atomic write ' + failAt + ' cannot authorize a second external effect', async () => {
      const dataDir = testTemp('pi-agent-delegations-fault-');
      const { createStoreDisk } = await import('../server/subagents/store-fs.js');
      let count = 0, sent = 0, delivered = 0;
      const options = {
        dispatch: async () => { sent++; return result; },
        deliver: async () => { delivered++; return { accepted: true }; },
        createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true,
          checkpoint() { if (++count === failAt) throw Error('fixture'); } }),
      };
      const service = await create(dataDir, options);
      const run = async () => {
        const { item } = await service.act(scope, cmd);
        await service.act(scope, send(item.id));
      };
      await assert.rejects(run, { code: 'ledger_unavailable' });
      assert.equal(sent, failAt === 1 ? 0 : 1);
      assert.equal(delivered, failAt === 4 ? 1 : 0);
      const reopened = await create(dataDir, options);
      const [row] = reopened.read(scope).items;
      if (failAt === 1) assert.equal(row, undefined);
      else if (failAt === 2) assert.equal(row.status, 'unknown');
      else assert.equal(row.receipt.state, failAt === 3 ? 'pending' : 'unknown');
      if (row) {
        await reopened.act(scope, cmd);
        if (failAt === 4) await reopened.act(scope, { ...send(row.id), commandId: 'other' });
      }
      assert.ok(sent <= 1 && delivered <= 1);
    });
  }
}
