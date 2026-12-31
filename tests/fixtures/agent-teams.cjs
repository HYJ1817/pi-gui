'use strict';
const { testTemp } = require('./test-temp.cjs');
const { createStoreDisk } = require('../../server/subagents/store-fs.js');

const scope = { projectId: 'project-a', taskId: 'research-1' };
const roles = Array.from({ length: 16 }, (_, index) => ({
  name: ['代码复核', '回归复核', '流程复核'][index] || 'Review ' + (index + 1),
  duty: '独立检查证据 ' + (index + 1), output: '结论、依据与缺口', profile: 'offline',
  model: 'same-model', thinking: 'default', toolLimit: 0,
}));
const grant = {
  allowed: true, exchangeApproved: true, canEdit: true, canRecord: true, mode: 'fixture', isolated: true, readOnly: true,
  expiresAt: Date.now() + 3_600_000, profiles: [{ id: 'offline', model: 'same-model' }],
  material: { id: 'M1', digest: 'a'.repeat(64), immutable: true, complete: true },
};
function reply(request, overrides = {}) {
  const { role, commandId } = request;
  const against = role.name === roles[1].name;
  return {
    status: 'returned', mode: 'fixture', commandId, materialDigest: request.material.digest,
    promptDigest: request.promptDigest, profile: role.profile, model: role.model,
    isolated: true, readOnly: true, terminal: true, complete: true, truncated: false,
    delegationId: 'd-' + commandId, attemptId: 'a-' + commandId, threadRef: commandId,
    resultRef: 'r-' + commandId, evidenceRef: against ? 'evidence-2' : 'evidence-1', evidenceVerified: true,
    tokens: 12, costUsd: null, verdict: against ? 'disputes' : 'supports',
    claim: against ? '未跟踪文件未纳入提交。' : '已提交的变更有完整记录。',
    ...overrides,
  };
}
async function fixture(options = {}) {
  const { createAgentTeamsService } = await import('../../server/agent-teams/index.js');
  const calls = [];
  const config = {
    dataDir: testTemp('pi-agent-teams-'), authorize: () => grant, challengeEnabled: true,
    current: () => true, createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }),
    delegateReadOnly: (owner, request) => { calls.push(request); return reply(request); },
    ...options,
  };
  const service = createAgentTeamsService(config);
  const read = () => service.read(scope);
  const act = async (command, view) => service.act(scope, { revision: (view || await read()).revision, ...command });
  const save = (count = 3) => act({ type: 'savePreset', name: '独立复核', roles: roles.slice(0, count) });
  const start = async (extra = {}) => {
    const view = await read();
    return act({ type: 'start', presetId: view.presets[0].id, issue: '仅靠同一提交能否覆盖选定改动？',
      mode: 'fixture', materialDigest: grant.material.digest, maxTokens: 1200, durationMs: 600000, ...extra }, view);
  };
  return { config, calls, service, read, act, save, start };
}

module.exports = { scope, roles, grant, reply, fixture };

const { randomUUID, createHash } = require('node:crypto');
const wireHash = text => createHash('sha256').update(text).digest('hex');
const reviewers = ['pi', 'codex'].map(id => ({
  id, available: true, models: [{ id: id === 'pi' ? 'example/review' : 'test-model' }],
}));
const roster = roles.slice(0, 3).map((role, i) => {
  const p = reviewers[i % 2];
  return { ...role, profile: p.id, model: p.models[0].id };
});
function receipt(task, overrides = {}) {
  const against = task.target === 'codex';
  return { status: 'completed', threadId: randomUUID(), turnId: randomUUID(), profileIdentity: 'a'.repeat(64),
    inputDigest: wireHash(task.prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + task.material.text),
    text: JSON.stringify({ verdict: against ? 'disputes' : 'supports',
      claim: against ? 'B 尚未通过。' : 'A 已通过。', quote: against ? 'B pending' : 'A passed' }), ...overrides };
}
async function reviewFixture(overrides = {}, config = {}, body = 'A passed\nB pending\nselected-only\n') {
  const { createAgentMaterial } = await import('../../server/agent-material/index.js');
  const cwd = testTemp('pi-agent-teams-material-');
  const fs = require('node:fs'), path = require('node:path');
  fs.writeFileSync(path.join(cwd, 'checks.txt'), body);
  fs.writeFileSync(path.join(cwd, 'hidden.txt'), 'sibling-only');
  const selected = createAgentMaterial({ cwd });
  const selection = { files: ['checks.txt'] };
  const snapshot = await selected.preview(selection);
  const material = { selection, digest: snapshot.digest };
  const tasks = [];
  const review = {
    profiles: () => reviewers,
    verify: ref => selected.verify(ref.selection, ref.digest),
    dispatch(task) { tasks.push(task); return receipt(task); },
    ...overrides,
  };
  const f = await fixture({ delegateReadOnly: null, authorize: () => ({
    allowed: true, canManual: true, canRecord: true, canEdit: true,
  }), review, ...config });
  const view = await f.act({ type: 'savePreset', name: '发布前核对', roles: roster });
  const command = { type: 'startReview', commandId: randomUUID(), scopeKey: view.scopeKey, revision: view.revision,
    presetId: view.presets[0].id, presetVersion: 1, issue: '所有检查都已通过吗？',
    material, materialDigest: snapshot.digest, confirm: true };
  return { ...f, command, view, cwd, snapshot, tasks, review };
}
Object.assign(module.exports, { reviewFixture, receipt, roster, reviewers });

// Real lease lifecycle and wire construction. Only the two local drivers and
// qualification issuer are synthetic. No executable or model can be selected.
function dispatchFixture({ afterClose, refuse = false, defer, missingAcceptance = false } = {}) {
  const { createRuntimeRegistry } = require('../../server/runtime-registry.js');
  const { createDispatch } = require('../../server/agent-platform/dispatch.js');
  const assert = require('node:assert/strict');
  const fs = require('node:fs'), path = require('node:path');
  const world = testTemp('pi-teams-dispatch-');
  const registry = createRuntimeRegistry({ dataDir: world });
  const events = [], accepted = [], tasks = new Map();
  const owner = { nativeSessionId: 'parent' };
  const shared = fs.mkdtempSync(path.join(world, 'codex-'));
  function profileFor(parent, target, task) {
    if (refuse) return null;
    assert.equal(parent, owner);
    assert.equal(task.threadId, undefined);
    assert.equal(task.history, undefined);
    const cwd = target === 'codex' ? shared : fs.mkdtempSync(path.join(world, 'pi-'));
    const identity = wireHash(cwd);
    tasks.set(cwd, task);
    return { cwd, identity, model: task.model, materialDigest: task.material.digest,
      claim({ authorize, resumeThreadId }) {
        assert.equal(resumeThreadId, undefined);
        return { identity, authorize };
      } };
  }
  const driver = target => ({ cwd, instanceId, onEvent, profile }) => {
    const task = tasks.get(cwd);
    const threadId = randomUUID(), turnId = randomUUID();
    events.push('open:' + target);
    return {
      probe() { return { available: true, models: [{ id: task.model }] }; },
      start({ model, threadId: resume }) {
        assert.equal(resume, undefined);
        return { threadId, model };
      },
      async turn({ text }) {
        assert.equal(text, task.prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + task.material.text);
        assert.equal(profile.authorize({ instanceId, identity: profile.identity, cwd, action: 'turn', model: task.model,
          materialDigest: task.material.digest, threadId, inputDigest: wireHash(text) }), true);
        accepted.push({ target, instanceId, threadId, cwd, text });
        if (!missingAcceptance) onEvent({ type: 'accepted', source: target, instanceId, threadId, turnId });
        await defer?.(target);
        return { status: 'completed', turnId, text: receipt(task).text };
      },
      async close() {
        events.push('close:' + target);
        await afterClose?.(target, instanceId);
        return { instanceId, cleanup: 'confirmed', exited: true };
      },
    };
  };
  const drivers = { pi: driver('pi'), codex: driver('codex') };
  const dispatch = createDispatch({ registry, current: parent => parent === owner, profileFor,
    drivers, verifyRoot: root => assert.equal(root, world) });
  const qualification = { delegation: () => true, profiles: () => reviewers,
    review: (_, target, task) => profileFor(owner, target, task) };
  const compose = ({ registry: parent }) => ({ drivers, qualification,
    registry: { ...parent, reserveExternal: registry.reserveExternal } });
  return { dispatch: (task, options) => dispatch(owner, task, options), events, accepted, registry, compose, qualification };
}
module.exports.dispatchFixture = dispatchFixture;

async function teamPlatform(assets, { afterClose, defer, historyAvailable = () => true } = {}) {
  const { fixture: platform } = require('./agent-platform.cjs');
  let context;
  const d = dispatchFixture({ defer, afterClose: target => afterClose?.(context, target) });
  const service = await platform({ compose(options) {
    context = options;
    const setup = d.compose(options);
    setup.registry.executionBranch = (...args) => historyAvailable() && options.registry.executionBranch(...args);
    return setup;
  }, assets });
  const { a, request } = service;
  const fs = require('node:fs'), path = require('node:path');
  fs.writeFileSync(path.join(a.workspace.cwd, 'checks.txt'), 'A passed\nB pending\nselected-only\n');
  const saved = await request(a, 'teams', 'act', { type: 'savePreset', revision: 0, name: '发布前核对', roles: roster });
  if (!saved.ok) { await service.close(); throw Error(saved.code); }
  return { ...service, ...d, view: saved.result, async close() { await service.close(); await d.registry.dispose(); } };
}
module.exports.teamPlatform = teamPlatform;
