'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { deflateSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const { open, profiles } = require('./agent-delegations-fixture.cjs');
const { createDispatch } = require('../server/agent-platform/dispatch.js');
const { commandOf } = require('../server/agent-delegations/contract.js');
const { testTemp } = require('./fixtures/test-temp.cjs');

// Supply a fixed base and index without running git commit or any hooks.
async function patchBase(cwd) {
  const { runGit } = await import('../lib/git.js');
  function write(name, bytes) {
    const file = path.join(cwd, '.git', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  function store(kind, body) {
    const bytes = Buffer.concat([Buffer.from(kind + ' ' + Buffer.byteLength(body) + '\0'), Buffer.from(body)]);
    const id = createHash('sha1').update(bytes).digest('hex');
    write('objects/' + id.slice(0, 2) + '/' + id.slice(2), deflateSync(bytes));
    return id;
  }
  const blob = store('blob', 'base-text\n');
  const tree = store('tree', Buffer.concat([Buffer.from('100644 notice.txt\0'), Buffer.from(blob, 'hex')]));
  const author = 'Fixture <local@example.invalid> 1700000000 +0000';
  const head = store('commit', 'tree ' + tree + '\nauthor ' + author + '\ncommitter ' + author + '\n\nFixture\n');
  write('HEAD', 'ref: refs/heads/main\n');
  write('refs/heads/main', head + '\n');
  write('config', '[core]\nrepositoryformatversion = 0\nbare = false\n');
  const env = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, HOME: cwd, TEMP: cwd, TMP: cwd,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(cwd, 'no-config'), GIT_ALLOW_PROTOCOL: '' };
  const index = await runGit(cwd, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'read-tree', tree], { env });
  assert.ok(index.ok);
}

async function setup(t, patch = false) {
  const f = await open();
  t.after(f.close);
  const { request, a } = f;
  if (patch) await patchBase(a.workspace.cwd);
  const selection = { files: ['notice.txt'], patch };
  const { result } = await request(a, 'preview', { selection }, 'material');
  const material = { selection, digest: result.digest };
  const members = profiles.map(p => ({ target: p.id, model: p.models[0].id, prompt: 'review-' + p.id }));
  const batch = { type: 'delegate', commandId: 'initial', material, members };
  const act = cmd => request(a, 'act', cmd);
  const read = async () => (await request(a, 'read')).result.items;
  return { ...f, material, batch, act, read };
}

test('P2 HTTP fan-out, scoped Codex resume, single return and history mismatch', { skip: process.platform !== 'win32' }, async t => {
  const f = await setup(t, true);
  const { batch, act, read, material, request, a, b, inputs } = f;
  const first = await act(batch);
  assert.equal(first.ok, true, JSON.stringify(first));
  const [row] = await read();
  assert.equal(row.status, 'completed', JSON.stringify(row.members));
  assert.equal(first.result.item.members[0].text, undefined);
  assert.deepEqual(row.members.map(m => m.text), ['核查 1', '你好🌿1']);
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0].text.slice(inputs[0].text.indexOf('\n')), inputs[1].text.slice(inputs[1].text.indexOf('\n')));
  for (const { text, target } of inputs) {
    assert.match(text, /selected-0/);
    assert.match(text, /-base-text/);
    assert.equal(text.split('\n')[0], 'review-' + target);
    assert.doesNotMatch(text, /synthetic-only|parent-|selected-1/);
  }
  assert.equal((await act(batch)).result.replayed, true);
  assert.equal(inputs.length, 2);
  assert.deepEqual((await request(b, 'read')).result.items, []);
  assert.equal((await request({ ...a, branchEpoch: 1 }, 'read')).ok, false);
  assert.equal((await request(b, 'act', { type: 'deliver', mode: 'manual', id: row.id, commandId: 'foreign' })).ok, false);
  const follow = { type: 'followup', commandId: 'next', id: row.members[1].id, material, prompt: 'clarify' };
  assert.equal((await act({ ...follow, id: row.members[0].id })).ok, false);
  assert.equal(f.reviews.length, 2);
  const second = await act(follow);
  assert.equal(second.result.item.status, 'completed', JSON.stringify(second));
  assert.equal(inputs.length, 3);
  assert.equal(inputs[2].target, 'codex');
  assert.equal(second.result.item.members[0].threadId, row.members[1].threadId);
  assert.equal(f.parent.length, 0);
  const send = { type: 'deliver', mode: 'manual', id: row.id, revision: row.revision, commandId: 'back' };
  for (const mode of ['auto', 'tool']) assert.equal((await act({ ...send, mode })).ok, false);
  const results = await Promise.all([act(send), act({ ...send, commandId: 'also' })]);
  assert.ok(results.some(r => r.result?.replayed));
  assert.equal((await read())[0].receipt.state, 'accepted');
  assert.equal(f.parent.length, 1);
  assert.deepEqual(f.parent[0].owner, a.owner);
  assert.equal(f.parent[0].command.id, row.receipt.deliveryId);
  assert.deepEqual(JSON.parse(f.parent[0].command.message).members.map(m => m.text), row.members.map(m => m.text));
  f.config.accepted = false;
  const uncertain = { ...send, id: second.result.item.id, revision: second.result.item.revision, commandId: 'lost' };
  assert.equal((await act(uncertain)).result.item.receipt.state, 'unknown');
  assert.equal((await act({ ...uncertain, commandId: 'again' })).result.replayed, true);
  assert.equal(f.parent.length, 2);
  const file = path.join(f.reviews.find(r => r.target === 'codex').home, 'turns.json');
  const turns = JSON.parse(fs.readFileSync(file, 'utf8'));
  turns[0].items[0].content[0].text = 'unrelated prompt';
  fs.writeFileSync(file, JSON.stringify(turns));
  const refused = await act({ ...follow, id: second.result.item.members[0].id, commandId: 'third' });
  assert.equal(refused.result.item.members[0].reason, 'history_mismatch');
  assert.equal(inputs.length, 3);
  assert.equal(f.slots.size, 0);
  assert.equal(f.disposals.length, 4);
  assert.equal(fs.readFileSync(path.join(a.workspace.cwd, 'notice.txt'), 'utf8'), 'selected-0');
});

test('P2 HTTP busy before write persists the reason and only one fresh manual retry can deliver', async t => {
  const { batch, act, read, config, parent, inputs } = await setup(t);
  const initial = await act({ ...batch, members: batch.members.slice(0, 1) });
  assert.equal(initial.result.item.status, 'completed');
  const { id, revision, receipt } = initial.result.item;
  const send = { type: 'deliver', mode: 'manual', id, revision, commandId: 'busy' };
  config.busy = true;
  const refused = await act(send);
  assert.equal(refused.result.item.receipt.state, 'pending');
  assert.equal(refused.result.item.receipt.reason, 'runtime_busy');
  assert.equal(refused.result.item.members[0].text, undefined);
  config.busy = false;
  const [row] = await read();
  assert.deepEqual(row.receipt, refused.result.item.receipt);
  config.boundary = 'different-branch';
  assert.deepEqual(await read(), []);
  assert.equal((await act({ ...send, revision: row.revision, commandId: 'other-branch' })).code, 'not_found');
  config.boundary = null;
  assert.equal((await act(send)).result.replayed, true);
  assert.equal((await act({ ...send, revision: row.revision })).code, 'command_conflict');
  assert.equal((await act({ ...send, commandId: 'stale' })).code, 'conflict');
  assert.equal(parent.length, 0);
  const responses = await Promise.all(['retry-a', 'retry-b'].map(commandId =>
    act({ ...send, commandId, revision: row.revision })));
  assert.deepEqual(responses.map(r => r.result.replayed).sort(), [false, true]);
  const [done] = await read();
  assert.equal(done.receipt.state, 'accepted');
  assert.equal(done.receipt.reason, undefined);
  assert.equal(done.receipt.deliveryDigest, row.receipt.deliveryDigest);
  assert.equal(parent.length, 1);
  assert.equal(parent[0].command.id, receipt.deliveryId);
  assert.equal(JSON.parse(parent[0].command.message).members[0].text, row.members[0].text);
  assert.equal(inputs.length, 1);
});

test('P2 HTTP parent stop refuses before writing and permits one explicit manual retry', async t => {
  const { batch, act, read, config, parent } = await setup(t);
  const initial = await act({ ...batch, members: batch.members.slice(0, 1) });
  const { id, revision } = initial.result.item;
  const send = { type: 'deliver', mode: 'manual', id, revision, commandId: 'during-stop' };
  config.stopping = true;
  const { receipt } = (await act(send)).result.item;
  assert.equal(receipt.state, 'pending');
  assert.equal(receipt.reason, 'stop_in_progress');
  config.stopping = false;
  assert.equal((await act(send)).result.replayed, true);
  assert.equal(parent.length, 0);
  const retry = { ...send, revision: (await read())[0].revision, commandId: 'after-stop' };
  assert.equal((await act(retry)).result.item.receipt.state, 'accepted');
  assert.equal((await act(retry)).result.replayed, true);
  assert.equal(parent.length, 1);
});

test('P2 HTTP runtime_busy exception after writing does not reopen the receipt', async t => {
  const { batch, act, read, config, parent } = await setup(t);
  const initial = await act({ ...batch, members: batch.members.slice(0, 1) });
  const { id, revision } = initial.result.item;
  const send = { type: 'deliver', mode: 'manual', id, revision, commandId: 'lost' };
  config.lost = true;
  const lost = await act(send);
  assert.equal(lost.result.item.receipt.state, 'unknown');
  config.lost = false;
  const [row] = await read();
  assert.equal(row.receipt.reason, 'delivery_unconfirmed');
  const retry = await act({ ...send, revision: row.revision, commandId: 'retry' });
  assert.equal(retry.result.replayed, true);
  assert.equal(retry.result.item.receipt.state, 'unknown');
  assert.equal(parent.length, 1);
});

test('P2 HTTP held Pi: stop original peer, fence late result and reject material changes', async t => {
  const f = await setup(t);
  const { batch, act, read, a } = f;
  f.config.pi = 'hold';
  const cmd = { ...batch, members: batch.members.slice(0, 1) };
  const task = act(cmd);
  const calls = () => {
    const file = f.reviews.length && path.join(f.reviews[0].home, 'calls');
    return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
  };
  for (let i = 0; i < 200 && !calls().includes('prompt'); i++) await delay(25);
  const [row] = await read();
  assert.equal(row.status, 'dispatching', JSON.stringify(row));
  assert.ok(calls().includes('prompt'));
  const stopped = await act({ type: 'stop', id: row.id, revision: row.revision, commandId: 'stop' });
  assert.equal(stopped.result.item.stopRequested, true);
  assert.equal((await task).result.item.receipt.state, 'withheld');
  assert.equal((await read())[0].members[0].reason, 'stopped');
  assert.equal(calls().filter(s => s === 'abort').length, 1);
  assert.equal(f.disposals.length, 1);
  assert.equal(f.slots.size, 0);
  assert.equal(f.parent.length, 0);
  fs.writeFileSync(path.join(a.workspace.cwd, 'notice.txt'), 'changed');
  assert.equal((await act({ ...cmd, commandId: 'other' })).code, 'material_changed');
  assert.equal(f.reviews.length, 1);
});

test('single Pi model, preflight, reservation and cleanup ownership', async () => {
  const cwd = testTemp('pi-delegations-dispose-');
  const model = 'magpie/workbuddy/deepseek-v4.1-flash';
  const material = { digest: 'c'.repeat(64), included: ['fixture'], excluded: [], truncated: false, text: 'notice' };
  const task = { target: 'pi', model, material, prompt: 'review', id: 'member' };
  const input = { ...task, commandId: 'start', type: 'delegate' };
  delete input.id;
  assert.equal(commandOf(input).members[0].model, model);
  assert.throws(() => commandOf({ ...input, prompt: 'AIza' + 'x'.repeat(32) }), { code: 'sensitive_input' });
  for (const stage of ['preflight', 'reserve', 'claim', 'turn', 'release', 'unknown', 'success', 'wrong-turn']) {
    const events = [];
    function step(name) {
      events.push(name);
      if (name === stage) throw Error(name);
    }
    const identity = 'a'.repeat(64);
    const send = createDispatch({
      current: () => true, verifyRoot() {},
      profileFor: () => ({ cwd, identity, model: stage === 'preflight' ? 'other' : model, materialDigest: material.digest,
        claim() { step('claim'); return { identity }; }, async dispose() { step('dispose'); } }),
      registry: { reserveExternal({ cleanup }) {
        step('reserve');
        return { cwd, instanceId: 'instance', assertCurrent() {}, async release() {
          await cleanup({});
          step('release');
          if (stage === 'unknown') return { cleanup: 'unknown' };
        } };
      } },
      drivers: { pi: ({ instanceId, onEvent }) => ({
        probe: () => ({ available: true, models: [{ id: model }] }),
        start: () => ({ model, threadId: 'child' }),
        turn() {
          step('turn');
          onEvent({ type: 'accepted', source: 'pi', instanceId, threadId: 'child', turnId: 'one' });
          return { turnId: stage === 'wrong-turn' ? 'two' : 'one', status: 'completed', text: 'done' };
        },
        close() { step('close'); },
      }) },
    });
    const signal = new AbortController().signal;
    await assert.rejects(send({}, { ...task, threadId: 'child' }, { signal }), { code: 'thread_mismatch' });
    assert.deepEqual(events, []);
    if (stage === 'success') assert.equal((await send({}, task, { signal })).text, 'done');
    else await assert.rejects(send({}, task, { signal }));
    const uncertain = ['release', 'unknown'].includes(stage);
    assert.equal(events.filter(event => event === 'dispose').length, uncertain ? 0 : 1);
    if (events.includes('release') && !uncertain) assert.deepEqual(events.slice(-2), ['release', 'dispose']);
  }
});
