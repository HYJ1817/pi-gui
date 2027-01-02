'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { testTemp } = require('./test-temp.cjs');

async function fixture({ world = testTemp('pi-platform-http-'), assets, qualification, driver, compose } = {}) {
  const { createRouter } = await import('../../server/router.js');
  const { createAuth } = await import('../../server/auth.js');
  const { createOrdinarySessions } = await import('../../server/ordinary-sessions.js');
  const { createTaskScope } = await import('../../server/planner/project-tasks.js');
  const { createAgentPlatform } = await import('../../server/agent-platform/index.js');
  const { createAgentMaterial, screen } = await import('../../server/agent-material/index.js');
  const { createAgentTeamsService } = await import('../../server/agent-teams/index.js');
  const { createAgentIntegrationService } = await import('../../server/agent-integration/index.js');
  const { createLedger } = await import('../../server/agent-delegations/ledger.js');
  const { createStorePermissions } = await import('../../server/subagents/store-permissions.js');
  const { createDelegations } = await import('../../server/agent-delegations/index.js');
  const { createStoreDisk } = await import('../../server/subagents/store-fs.js');
  const dir = name => {
    const cwd = path.join(world, name);
    fs.mkdirSync(cwd, { recursive: true });
    return fs.realpathSync.native(cwd);
  };
  const dataDir = dir('data');
  const roots = ['A', 'B', 'classic'].map(n => dir('Project-' + n));
  const { projectDirectory } = createOrdinarySessions({ getProjects: () => roots.map(path => ({ path })) });
  const calls = [], actions = [], records = new Map();
  const [a, b, classic] = roots.map((cwd, i) => {
    const notice = path.join(cwd, 'notice.txt');
    if (!fs.existsSync(notice)) fs.writeFileSync(notice, 'Example ' + i, { flag: 'wx' });
    const conversationId = i === 2 ? null : '10000000-0000-4000-8000-00000000000' + (i + 1);
    const name = i ? 'B' : 'A';
    const id = createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex');
    const workspace = i === 2 ? { cwd, workspaceEpoch: '9' } : projectDirectory(cwd);
    const owner = { backendInstance: 'backend', projectId: workspace.projectId || id, repoId: i === 2 ? null : 'repo',
      workspaceId: workspace.workspaceId || id, workspaceEpoch: workspace.workspaceEpoch, conversationId: conversationId || 'classic-chat',
      runtimeId: i === 2 ? 'bridge' : 'rt-' + name, runtimeGeneration: i === 2 ? '1' : 'one', sessionId: i === 2 ? 'classic' : 's-' + name };
    const entry = { conversationId, workspace, owner, branchEpoch: 2 };
    records.set(conversationId, entry);
    return entry;
  });
  function branch(record, capture) {
    const entries = record.entries ?? [];
    const cut = { leafId: entries.at(-1)?.id ?? null, branchEpoch: record.branchEpoch };
    capture(entries, cut, () => record.branchBoundary ?? null);
    return cut;
  }
  const { createRuntimeRegistry } = await import('../../server/runtime-registry.js');
  const { RUNTIME_HISTORY_LIMITS } = await import('../../server/execution-timeline.js');
  const { historyMessageText } = await import('../../server/session-history.js');
  const { isTerminalSuccess } = await import('../../server/session-title-context.js');
  const probes = createRuntimeRegistry({ dataDir });
  const registry = {
    reserveProbe: probes.reserveProbe,
    executionBranch: (owner, _, capture) => branch(records.get(owner.conversationId), capture),
    getOwner: id => records.get(id)?.owner,
    historyTarget: id => {
      const record = records.get(id);
      return record && { cwd: record.workspace.cwd, sessionId: record.owner?.sessionId ?? record.sessionId ?? null, locator: { ...record.workspace, conversationId: id }, restricted: record.restricted };
    },
    workspaceIdentityOf: id => {
      const w = records.get(id)?.workspace;
      return w && { id: w.workspaceId, epoch: w.workspaceEpoch };
    },
    isExecutionBranchCurrent: (owner, epoch) => records.get(owner.conversationId)?.branchEpoch === epoch,
    command: () => { actions.push('command'); throw Error('unexpected command'); },
  };
  const settings = { managed: false };
  const taskScope = createTaskScope({ projectDirectory, getRegistry: () => registry,
    runtime: { getCurrentCwd: () => roots[2], getWorkspaceGeneration: () => 9 },
    worktrees: { taskSnapshot: () => settings } });
  const detect = ({ instanceId }) => {
    actions.push('driver');
    if (driver) return driver();
    return { probe: async () => ({ available: false, reason: 'qualification_required', models: [] }),
      close: async () => ({ instanceId, cleanup: 'confirmed', exited: true, temporaryRemoved: true }) };
  };
  const platform = createAgentPlatform({ dataDir, protectedRoots: () => roots, taskScope, projectDirectory, registry,
    classicOwner: () => classic.owner, classicBranch: () => classic.branchEpoch, closing: () => !!settings.closed,
    readClassicBranch: (_, capture) => branch(classic, capture),
    captureGuard: () => () => {}, historyMessageText, isTerminalSuccess, historyLimits: RUNTIME_HISTORY_LIMITS,
    drivers: { codex: detect, pi: detect }, qualification, createMaterial: createAgentMaterial, screen,
    createDelegations, createLedger, createStorePermissions, createStoreDisk, createTeams: createAgentTeamsService, createIntegration: createAgentIntegrationService,
    ...compose?.({ dataDir, projectDirectory, roots, registry }) });
  const server = http.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = 'http://127.0.0.1:' + port;
  const auth = createAuth({ port, token: 'fixture' });
  const router = createRouter({ auth, agentPlatform: platform, requireLegacyScope: () => true, legacyScope: () => classic.owner });
  server.on('request', (req, res) => {
    if (req.url !== '/api/agent-platform' && assets) return assets(req, res);
    calls.push(req.method);
    return router(req, res);
  });
  async function request(record, area, method, params = {}, options = {}) {
    const { conversationId, owner, workspace, branchEpoch } = record;
    const headers = { 'x-pi-gui-token': 'fixture', 'content-type': 'application/json',
      ...(conversationId ? { 'x-pi-gui-planner-conversation': conversationId } : { 'x-pi-gui-owner': JSON.stringify(owner) }),
      ...options.headers };
    const body = { owner, workspace, branchEpoch, area, method, params, ...options.body };
    const response = await new Promise((resolve, reject) => {
      // Native fixture work can block this process past the idle timeout.
      // Each call tests the route over a fresh connection without retrying writes.
      const req = http.request(baseUrl + '/api/agent-platform', { method: options.verb || 'POST', headers, agent: false }, resolve);
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    return { status: response.statusCode, ...JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }
  return { dataDir, settings, actions, calls, a, b, classic, baseUrl, request,
    close: async () => {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      await probes.dispose();
    } };
}
const { isOffline } = require('../../server/pi-update.js');
const { compareVersions, lookupPiVersion } = require('../../server/pi-compat-matrix.js');
const updatePolicy = { isOffline, compareVersions, lookupPiVersion };
module.exports = { fixture, updatePolicy };
