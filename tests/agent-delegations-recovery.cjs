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

// A separate Node instance leaves without running finally blocks. The test
// parent created and owns the entire fixture. No server, model or user profile.
async function interrupted(dir, stage) {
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
