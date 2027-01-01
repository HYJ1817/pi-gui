'use strict';
// Real local routing, disk, material verification, external slots and both
// production driver factories. Only fixture peers can be launched.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createRouter } = require('../server/router.js');
const { createAuth } = require('../server/auth.js');
const { createAgentPlatform } = require('../server/agent-platform/index.js');
const { createLedger } = require('../server/agent-delegations/ledger.js');
const { createDelegations } = require('../server/agent-delegations/index.js');
const { createStoreDisk } = require('../server/subagents/store-fs.js');
const { createAgentMaterial, screen } = require('../server/agent-material/index.js');
const { createOrdinarySessions } = require('../server/ordinary-sessions.js');
const { externalSlot } = require('../server/runtime-external.js');
const { createAgentRegistry } = require('../server/agents/index.js');
const { createPiProfile, createPiInteractive } = require('../server/agents/pi-interactive.js');
const { createRpcBridge } = require('../server/rpc-bridge.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');

const profiles = [['pi', 'Pi', 'fixture/reader'], ['codex', 'Codex', 'demo-small']].map(([id, name, model]) =>
  ({ id, name, available: true, models: [{ id: model, name: model }] }));

async function open({ world = testTemp('pi-delegations-route-'), assets, permits } = {}) {
  function dir(name) {
    const file = path.join(world, name);
    fs.mkdirSync(file);
    return fs.realpathSync.native(file);
  }
  const dataDir = dir('data'), roots = [dir('a'), dir('b')];
  const { projectDirectory } = createOrdinarySessions({ getProjects: () => roots.map(path => ({ path })) });
  const entries = roots.map((cwd, i) => {
    fs.writeFileSync(path.join(cwd, 'notice.txt'), 'selected-' + i);
    fs.writeFileSync(path.join(cwd, 'private.txt'), 'password=synthetic-only');
    const workspace = projectDirectory(cwd);
    const { projectId, workspaceId, workspaceEpoch } = workspace;
    const owner = { projectId, workspaceId, workspaceEpoch, conversationId: 'fixture-' + i,
      backendInstance: 'backend', runtimeId: 'runtime-' + i, runtimeGeneration: 'one', sessionId: 'parent-' + i };
    return { workspace, owner, branchEpoch: 2 };
  });
  const byId = id => entries.find(entry => entry.owner.conversationId === id);
  const parent = [], reviews = [], slots = new Set(), disposals = [], inputs = [];
  const config = { pi: 'early', codex: 'normal', accepted: true };
  const registry = {
    executionBranch(owner, _, capture) {
      if (config.historyUnavailable) return null;
      const cut = { leafId: 'fixture', branchEpoch: byId(owner.conversationId).branchEpoch };
      capture([], cut, () => config.boundary ?? null);
      return cut;
    },
    getOwner: id => byId(id)?.owner,
    isExecutionBranchCurrent: (owner, epoch) => byId(owner.conversationId)?.branchEpoch === epoch,
    async reserveExternal(args) {
      const slot = externalSlot(args, {
        admit() {}, current: value => slots.has(value), remove: value => slots.delete(value),
      });
      slots.add(slot);
      return slot.lease;
    },
    async command(owner, command, { requestConnected, confirmPrompt }) {
      if (!requestConnected() || !confirmPrompt) throw Error('stale');
      if (config.busy) return { ok: false, notSent: true, reason: 'runtime_busy' };
      if (config.stopping) return { ok: false, notSent: true, reason: 'stop_in_progress' };
      parent.push({ owner, command });
      if (config.lost) throw Object.assign(Error('runtime_busy'), { code: 'runtime_busy' });
      return config.accepted ? { ok: true, disposition: 'started' } : { ok: true };
    },
  };
  const codex = createAgentRegistry({ env: {} }).get('codex');
  const qualification = {
    profiles: () => profiles,
    delegation: () => true,
    review(scope, target, task) {
      const pi = target === 'pi';
      const prior = task.threadId && reviews.find(r => r.target === target && r.owner === scope.owner);
      if (task.threadId && !prior) return null;
      const root = prior?.root || dir('profile-' + reviews.length);
      const cwd = prior?.cwd || dir(path.join(path.basename(root), 'work'));
      const home = prior?.home || dir(path.join(path.basename(root), 'home'));
      const materialDigest = task.material.digest;
      const params = { root, cwd, home, offlineLaunch: () => ({ executable: process.execPath, args: [
        path.join(__dirname, 'fixtures', pi ? 'pi-interactive-peer.cjs' : 'codex-interactive-server.cjs'), config[target],
      ] }) };
      const issue = authorize => pi ? createPiProfile({ ...params, authorize, materialDigest }) :
        codex.createProfile({ ...params, authorize, accountId: 'user-test', identity: prior?.identity,
          resumeThreadId: task.threadId ?? undefined });
      const { identity } = issue(() => false);
      reviews.push({ owner: scope.owner, target, root, cwd, home, identity, materialDigest });
      return { cwd, identity, model: task.model, threadId: task.threadId, materialDigest,
        claim: ({ authorize }) => issue(proof => proof.scope === 'simulation' && authorize(proof)),
        dispose: () => disposals.push(root) };
    },
  };
  function driver(target, create) {
    return options => {
      const instance = create(options);
      return { ...instance, turn(input) {
        inputs.push({ target, text: input.text });
        return instance.turn(input);
      }, async close() {
        const receipt = await instance.close();
        return config.afterClose ? config.afterClose(receipt) : receipt;
      } };
    };
  }
  const platform = createAgentPlatform({ dataDir, protectedRoots: () => roots,
    taskScope: id => ({ scope: byId(id).workspace }), projectDirectory, registry, closing: () => false,
    drivers: { codex: driver('codex', codex.createInteractive),
      pi: driver('pi', opts => createPiInteractive(opts, { createRpcBridge, createPiSupervisor, launchOwnedProcess })) },
    qualification, createMaterial: createAgentMaterial, screen, createDelegations, createLedger, permits,
    createStoreDisk: options => createStoreDisk({ ...options, privacyCheck: () => true,
      checkpoint: stage => config.checkpoint?.(stage) }) });
  const server = http.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = 'http://127.0.0.1:' + port;
  const auth = createAuth({ port, token: 'fixture' });
  const router = createRouter({ auth, agentPlatform: platform });
  server.on('request', (req, res) => {
    if (assets && req.url !== '/api/agent-platform') return assets(req, res);
    return router(req, res);
  });
  async function request(record, method, params = {}, area = 'delegations') {
    const response = await fetch(baseUrl + '/api/agent-platform', { method: 'POST',
      headers: { 'x-pi-gui-token': 'fixture', 'content-type': 'application/json',
        'x-pi-gui-planner-conversation': record.owner.conversationId },
      body: JSON.stringify({ ...record, area, method, params }) });
    return response.json();
  }
  async function close() {
    await Promise.allSettled([...slots].map(slot => slot.release()));
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  return { world, baseUrl, a: entries[0], b: entries[1], config, reviews, parent, slots, inputs, disposals, request, close };
}
// Real in-memory approval and native hook, without a driver or native transport.
function permitFixture() {
  const { createReviewPermits } = require('../server/agent-platform/permits.js');
  const { commandOf, digest, parentScope } = require('../server/agent-delegations/contract.js');
  const { requestId } = require('../server/agents/pi-delegation-extension.js');
  const { createPiDelegationHook } = require('../server/agents/pi-delegation.js');
  const { activePath } = require('../server/session-edit-target.js');
  const config = { branchReads: 0, probes: 0, bridgeRun: 1, elapsed: 0 };
  const permits = createReviewPermits({ commandOf, requestId, now: () => Date.now() + config.elapsed,
    createHook: options => createPiDelegationHook({ ...options, commandOf, digest, parentScope, activePath }) });
  function compose({ registry }) {
    const read = registry.executionBranch;
    registry.executionBranch = (...args) => {
      config.branchReads++;
      return config.unreadable ? null : read(...args);
    };
    return { permits, qualification: {
      profiles() { config.probes++; return profiles; },
      delegation() { config.probes++; return true; },
    } };
  }
  function attach(entry) {
    return permits.attach({ owner: entry.owner, getOwner: () => entry.owner, isCurrent: () => true },
      { getState: () => ({ state: 'ready', bridgeRun: config.bridgeRun }) });
  }
  return { compose, attach, config };
}
module.exports = { open, profiles, permitFixture };
