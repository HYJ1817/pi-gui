'use strict';
// Paid, standalone only. Set PI_GUI_REVIEW_LIVE to the exact model below and
// run node tests/agent-platform-parent-live.cjs --live-workbuddy.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, randomInt } = require('node:crypto');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { createPlatformHost } = require('../server/agent-platform/host.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { readExecutionBranch } = require('../server/execution-timeline.js');
const { assertSharedSessionTools, createOrdinarySessions } = require('../server/ordinary-sessions.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { reviewModel, pinReviewSource, createPiReviewProfile } = require('../server/agents/pi-review-profile.js');
const { installation } = require('../server/agents/pi-interactive-profile.js');
const { hash, stamp } = require('../server/agents/pi-interactive-scope.js');
const { createPiInteractive } = require('../server/agents/pi-interactive.js');
const { createRpcBridge } = require('../server/rpc-bridge.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');

const model = 'magpie/workbuddy/deepseek-v4.1-flash';
const dependencies = { createRpcBridge, createPiSupervisor, launchOwnedProcess };
const primer = 'Reply only READY now. My next message will be a JSON review batch. ' +
  'For that next message reply only with the exact value of members[0].text, without quotes or punctuation.';

// Test-only glue. Keep the entire interactive driver (including its turn guard,
// transcript checks and supervisor). Its private request() normally consumes the
// prompt response. Use the bridge's public send() for this command alone so Pi
// sees the Registry ID and the Registry receives Pi's original response frame.
function parentAdapter(context, emit, proof, modelsFile, sourceCurrent) {
  const instanceId = context.owner.runtimeId;
  let rpc, profile, driver, binding, current, cleaned = false;
  function bridge(options) {
    rpc = createRpcBridge({ ...options, publish(event) {
      if (event.type === 'response' && event.command === 'prompt') {
        if (current && event.id === current.command.id && !current.received &&
            Buffer.byteLength(JSON.stringify(event)) <= current.limit) {
          current.received = true;
          emit(event);
          current.ack.resolve(event.success === true ? event.data : null);
        } else proof.unmatched++;
        return;
      }
      options.publish(event);
      if (event.type !== 'bridge_stderr' && event.type !== 'bridge_parse_error') emit(event);
    } });
    return { ...rpc, request(cmd, opts) {
      if (cmd.type !== 'prompt') return rpc.request(cmd, opts);
      const work = current;
      assert.ok(opts.strict && work && !work.sent && cmd.message === work.command.message);
      work.limit = opts.maxResponseBytes;
      const timer = setTimeout(work.ack.resolve, opts.timeoutMs, null);
      try {
        const { id } = work.command;
        assert.ok(typeof id === 'string' && id && !proof.ids.includes(id));
        work.beforeSend();
        work.sent = true;
        proof.ids.push(id);
        rpc.send({ ...cmd, id });
        work.written.resolve();
        return work.ack.promise.finally(() => clearTimeout(timer));
      } catch (error) {
        clearTimeout(timer);
        throw error;
      }
    } };
  }

  async function start() {
    const root = proof.root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'pi-parent-live-'));
    const witness = stamp(root);
    const materialDigest = hash(primer);
    try {
      createStorePermissions().check(root, true, true);
      assert.ok(stamp(root) === witness && sourceCurrent());
      profile = createPiReviewProfile({ root, modelsFile, materialDigest, ...reviewModel,
        qualify: p => p.scope === 'dedicated' && p.version === '1.12.0' && p.model === model &&
          p.provider === reviewModel.provider && p.materialDigest === materialDigest && sourceCurrent() });
    } catch (error) {
      if (fs.existsSync(root) && stamp(root) === witness && !fs.readdirSync(root).length) fs.rmdirSync(root);
      throw error;
    }
    const authorize = p => context.isCurrent() && p.instanceId === instanceId && p.identity === profile.identity &&
      (p.action !== 'turn' || binding && p.threadId === binding.threadId &&
        context.getOwner().sessionId === binding.threadId && current?.requestConnected() &&
        p.inputDigest === hash(current.command.message) && current.command.message === proof.expected);
    driver = createPiInteractive({ cwd: profile.cwd, instanceId, profile: profile.claim({ authorize }) },
      { ...dependencies, createRpcBridge: bridge });
    const catalog = await driver.probe();
    assert.ok(catalog.available && catalog.evidence.production && catalog.evidence.version === '1.12.0', catalog.reason);
    binding = await driver.start({ model });
    assert.ok(binding.threadId && binding.model === model);
    proof.session = binding.threadId;
  }

  function send(command, { beforeSend, requestConnected }) {
    assert.ok(command.type === 'prompt' && command.message === proof.expected && !current);
    const work = current = { command, beforeSend, requestConnected,
      written: Promise.withResolvers(), ack: Promise.withResolvers() };
    // Registry waits only for the write and native receipt. The test waits
    // separately for the driver to verify settlement and get_messages.
    proof.done = driver.turn({ text: command.message }).catch(error => {
      work.written.reject(error);
      return null;
    }).finally(() => { current = null; });
    return work.written.promise;
  }
  return {
    start, send, getState: () => rpc?.getState() ?? { state: 'starting' },
    executionBranch: (scope, branchEpoch, detailTarget, onVerifiedPath, options) => readExecutionBranch({
      scope, branchEpoch, detailTarget, onVerifiedPath, ...options, isCurrent: context.isCurrent,
      readState: () => rpc.request({ type: 'get_state' }, { strict: true, timeoutMs: 3000 }),
      readEntries: args => rpc.request({ type: 'get_entries', ...args },
        { strict: true, timeoutMs: 3000, maxResponseBytes: options.maxResponseBytes }),
    }),
    request(cmd) {
      assert.ok(['get_state', 'get_messages'].includes(cmd.type));
      return rpc.request(cmd, { strict: true, timeoutMs: 10000, maxResponseBytes: 1024 * 1024 });
    },
    cleanupConfirmed: () => cleaned,
    async dispose() {
      current?.ack.resolve(null);
      if (driver) {
        const receipt = await driver.close();
        assert.ok(receipt.instanceId === instanceId && receipt.cleanup === 'confirmed' && receipt.exited);
      }
      profile?.dispose();
      cleaned = !proof.root || !fs.existsSync(proof.root);
    },
  };
}

test('live WorkBuddy DS child to live Pi parent via HTTP and Runtime Registry',
  { skip: !process.argv.includes('--live-workbuddy') }, async t => {
    assert.ok(process.env.PI_GUI_REVIEW_LIVE === model && reviewModel.model === model, 'explicit model consent required');
    const modelsFile = path.join(os.homedir(), '.pi', 'agent', 'models.json');
    const sourceCurrent = pinReviewSource(modelsFile);
    const proof = { expected: primer, ids: [], unmatched: 0 };
    const admissions = [];
    let registry, childRoot, childCount = 0;
    const f = await fixture({ compose({ dataDir, roots, projectDirectory, registry: lookup }) {
      const sessions = createOrdinarySessions({ getProjects: () => [{ path: roots[0] }] });
      registry = createRuntimeRegistry({ dataDir, resolveWorkspace: args => sessions.workspaceFor(args.project),
        validateWorkspace: sessions.validate, sharedAdmission: assertSharedSessionTools,
        beforeCommand(cmd) { admissions.push(cmd.id); },
        factory: (context, emit) => parentAdapter(context, emit, proof, modelsFile, sourceCurrent) });
      // The fixture's taskScope captured this lookup object before compose().
      // Route project resolution and all platform operations to the same Registry.
      lookup.historyTarget = registry.historyTarget;
      lookup.workspaceIdentityOf = registry.workspaceIdentityOf;
      const pi = { ...reviewModel, installation, pinReviewSource,
        createPiReviewProfile(options) {
          assert.ok(proof.material && options.materialDigest === proof.material);
          return createPiReviewProfile({ ...options, qualify: p => options.qualify(p) && sourceCurrent() &&
            p.version === '1.12.0' && (p.action !== 'turn' || p.inputDigest === proof.childInput) });
        } };
      const qualification = createPlatformHost({ dataDir, protectedRoots: () => roots, projectDirectory,
        reviewProject: roots[0], reviewModel: model, modelsFile }, { pi, createStorePermissions });
      return { registry, qualification, drivers: { codex: assert.fail, pi(opts) {
        assert.ok(++childCount === 1 && sourceCurrent());
        childRoot = path.dirname(opts.cwd);
        assert.ok(childRoot !== proof.root && path.dirname(childRoot) === fs.realpathSync.native(os.tmpdir()));
        return createPiInteractive(opts, dependencies);
      } } };
    } });
    t.after(async () => {
      try { await f.close(); } finally { await registry.dispose(); }
      assert.ok(!fs.existsSync(proof.root) && (!childRoot || !fs.existsSync(childRoot)));
      if (proof.root && childRoot) t.diagnostic('Registry disposed, both private roots removed');
    });

    const workspace = f.a.workspace;
    const { conversationId } = await registry.start({ project: workspace.cwd });
    const owner = registry.getOwner(conversationId);
    assert.ok(proof.session && owner.sessionId === proof.session);
    const branchEpoch = registry.events(owner).item.execution.branchEpoch;
    const parent = { conversationId, workspace, owner, branchEpoch };
    const call = async (area, method, params) => {
      const reply = await f.request(parent, area, method, params);
      assert.ok(reply.ok && reply.status === 200, reply.code);
      return reply.result;
    };
    const act = params => call('delegations', 'act', params);
    const read = async () => (await call('delegations', 'read')).items;
    const receipts = () => registry.events(owner).events.filter(({ event }) =>
      event.type === 'response' && event.command === 'prompt');
    async function completed(index, expected) {
      const frame = receipts()[index];
      assert.ok(frame && frame.owner.sessionId === proof.session && frame.event.id === proof.ids[index] &&
        frame.event.success === true && frame.event.data.disposition === 'started');
      const result = await proof.done;
      assert.ok(result?.status === 'completed' && result.text.trim() === expected, 'unexpected parent answer');
      const { events, item } = registry.events(owner);
      const settled = events.filter(({ event, eventSequence }) => event.type === 'agent_settled' &&
        eventSequence > frame.eventSequence && event.aborted === false);
      assert.ok(settled.length === 1 && item.activity === 'idle' && item.owner.sessionId === proof.session);
    }
    const initial = await registry.command(owner, { type: 'prompt', message: primer }, { confirmPrompt: true });
    assert.ok(initial.ok && initial.disposition === 'started');
    await completed(0, 'READY');
    t.diagnostic('Pi 1.12.0 parent bound, initial prompt started and settled');

    const label = 'ORCHID' + randomInt(100000, 1000000);
    const sample = 'The sample label is ' + label + '.';
    const file = path.join(workspace.cwd, 'notice.txt');
    const excluded = path.join(workspace.cwd, 'unselected.txt');
    fs.writeFileSync(file, sample);
    fs.writeFileSync(excluded, 'NEVER_SENT', { flag: 'wx' });
    const selection = { files: ['notice.txt'] };
    const preview = await call('material', 'preview', { selection });
    const header = { kind: 'file', path: 'notice.txt', version: 'working', bytes: Buffer.byteLength(sample), digest: hash(sample) };
    assert.ok(preview.text === JSON.stringify(header) + '\n' + sample + '\n');
    const cmd = { type: 'delegate', target: 'pi', model, commandId: randomUUID(),
      prompt: 'Return only the sample label including its digits, without punctuation.',
      material: { selection, digest: preview.digest } };
    proof.material = preview.digest;
    proof.childInput = hash(cmd.prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + preview.text);
    const { item } = await act(cmd);
    assert.equal(item.status, 'completed', item.members[0].reason);
    assert.ok((await act(cmd)).replayed && childCount === 1 && !fs.existsSync(childRoot));
    assert.equal(registry.snapshot().liveCount, 1);
    const [row] = await read();
    const [member] = row.members;
    assert.ok(row.id === item.id && row.materialDigest === preview.digest && row.receipt.state === 'pending' &&
      member.threadId && member.threadId !== proof.session && member.text.trim() === label &&
      member.resultDigest === hash(member.text) && member.model === model);
    assert.equal(proof.ids.length, 1);
    t.diagnostic('one distinct child completed, label and digest verified, lease released');

    const { id, target, status, resultDigest, text } = member;
    proof.expected = JSON.stringify({ batchId: row.id, materialDigest: preview.digest,
      members: [{ id, target, model, status, resultDigest, text }] });
    const back = { type: 'deliver', id: row.id, revision: row.revision, commandId: randomUUID(), mode: 'manual' };
    const stale = await f.request({ ...parent, branchEpoch: branchEpoch + 1 }, 'delegations', 'act', back);
    assert.ok(!stale.ok && stale.code === 'stale_parent' && proof.ids.length === 1);
    const returned = await act(back);
    assert.equal(returned.item.receipt.state, 'accepted');
    assert.ok(proof.ids[1] && proof.ids[1] !== row.receipt.deliveryId && receipts().length === 2);
    await completed(1, label);
    assert.ok((await act({ ...back, commandId: randomUUID() })).replayed);
    const [record] = await read();
    assert.ok(record.receipt.state === 'accepted' && record.receipt.deliveryDigest === hash(proof.expected));
    assert.ok(admissions.length === 2 && admissions[1] === row.receipt.deliveryId);
    assert.ok(proof.ids.length === 2 && receipts().length === 2 && proof.unmatched === 0);
    const { messages } = await registry.read(owner, { type: 'get_messages' });
    const content = msg => typeof msg.content === 'string' ? msg.content :
      msg.content.filter(part => part.type === 'text').map(part => part.text).join('');
    assert.ok(messages.length === 5 && messages[3].role === 'user' && content(messages[3]) === proof.expected &&
      messages[4].role === 'assistant' && content(messages[4]).trim() === label);
    const state = await registry.read(owner, { type: 'get_state' });
    assert.ok(state.sessionId === proof.session && !state.sessionFile && !state.isStreaming && !state.pendingMessageCount);
    assert.ok(fs.readFileSync(file, 'utf8') === sample && fs.readFileSync(excluded, 'utf8') === 'NEVER_SENT');
    await registry.close(owner);
    assert.equal(registry.snapshot().liveCount, 0);
    t.diagnostic('stale branch rejected, one manual return, matching native started, settled, history and answer verified, replay suppressed');
    t.diagnostic('WorkBuddy DS, parent turns=2, child turns=1, unmatched prompt receipts=0, remaining leases=0');
  });
