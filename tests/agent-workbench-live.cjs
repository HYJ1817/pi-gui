'use strict';
// Explicit opt-in only. Never use real sessions, project files or arbitrary routes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
const { createCodexInteractive, createCodexProfile } = require('../server/agents/codex-interactive.js');
const { readMagpieCatalog } = require('../server/agents/codex-magpie.js');
const { createPiInteractive } = require('../server/agents/pi-interactive.js');
const { reviewModels, pinReviewSource, createPiReviewProfile } = require('../server/agents/pi-review-profile.js');
const { installation } = require('../server/agents/pi-interactive-profile.js');
const { createRpcBridge } = require('../server/rpc-bridge.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');

test('Grok only, Codex → isolated Pi → Codex on one logical chat', {
  skip: !process.argv.includes('--live-grok'),
}, async t => {
  const modelId = 'grok/grok-4.7';
  const piModel = 'magpie/' + modelId;
  let registry, launches = 0;
  const f = await fixture({ compose({ dataDir, roots, projectDirectory, registry: parent }) {
    registry = createRuntimeRegistry({ dataDir });
    const qualification = createChatAgentHost({
      dataDir, projectDirectory, protectedRoots: () => roots, reviewModel: piModel,
      codexConfig: path.join(os.homedir(), '.codex', 'config.toml'),
      modelsFile: path.join(os.homedir(), '.pi', 'agent', 'models.json'),
    }, { pi: { reviewModels, pinReviewSource, installation, createPiReviewProfile },
      createStorePermissions, createCodexProfile });
    function watch(agent, options) {
      const actual = agent === 'pi'
        ? createPiInteractive(options, { createRpcBridge, createPiSupervisor, launchOwnedProcess })
        : createCodexInteractive(options);
      return { ...actual, async start(input) {
        assert.equal(input.model, agent === 'pi' ? piModel : modelId);
        assert.equal(input.threadId, undefined);
        return actual.start(input);
      }, async turn(input) {
        assert.match(input.text, /^Reply with the single digit [123] and nothing else\.$/);
        launches++;
        return actual.turn(input);
      } };
    }
    return { registry: { ...parent, reserveExternal: registry.reserveExternal }, qualification, readMagpieCatalog,
      drivers: { codex: options => watch('codex', options), pi: options => watch('pi', options) } };
  } });
  t.after(async () => { await f.close(); await registry.dispose(); });
  f.a.owner = null;
  const ask = async (method, params) => {
    const start = performance.now();
    const response = await f.request(f.a, 'conversations', method, params);
    const label = params?.selection;
    t.diagnostic([method, label?.agent, label?.provider, label?.model, response.code ?? 'ok',
      Math.round(performance.now() - start) + 'ms'].filter(Boolean).join(' '));
    assert.ok(response.ok, response.code);
    return response.result;
  };
  const { catalog } = await ask('probe');
  const pairs = ['codex', 'pi', 'codex'];
  let row, first;
  for (const [index, agent] of pairs.entries()) {
    const model = agent === 'pi' ? piModel : modelId;
    const status = catalog.agents.find(a => a.id === agent);
    assert.ok(status.available, status.reason);
    assert.ok(catalog.models.some(m => m.provider === 'grok' && m.agent === agent && m.id === model));
    const selection = { provider: 'grok', agent, model, reasoning: 'default', permission: 'isolated', tools: [] };
    const params = { id: row?.id, commandId: randomUUID(), revision: index, confirm: true, model, selection,
      prompt: 'Reply with the single digit ' + (index + 1) + ' and nothing else.' };
    first ??= params;
    const next = await ask('submit', params);
    assert.equal(next.id, row?.id ?? next.id);
    row = next;
    assert.equal(row.revision, index + 1);
    const turn = row.turns.at(-1);
    assert.equal(turn.status, 'completed');
    assert.deepEqual(turn.execution, { ...selection, context: 'fresh' });
    assert.equal(turn.text.trim(), String(index + 1));
    assert.equal(registry.liveCount(), 0);
  }
  const history = await ask('read', { id: row.id });
  assert.deepEqual(history.turns.map(m => m.execution.agent), pairs);
  assert.deepEqual((await ask('submit', first)).turns, row.turns.slice(0, 1));
  assert.equal(launches, 3);
});
