import { isDeepStrictEqual as same } from 'node:util';
import { MAGPIE_MODELS } from '../../lib/agent-versions.js';
import { check } from './journal.js';

const adapters = [
  ['codex', 'Codex'], ['pi', 'Pi'], ['claude', 'Claude'], ['antigravity', 'Antigravity'],
  ['gemini', 'Gemini'], ['opencode', 'OpenCode'],
];
const routes = [['grok', 'Grok'], ['workbuddy', 'WorkBuddy'], ['raccoon', 'Raccoon']];
const version = value => /^\d+\.\d+\.\d+$/.test(value) ? value : null;
const routeId = model => model.slice(model.indexOf('/') + 1);
export const piModel = model => typeof model === 'string' && model.startsWith('magpie/') &&
  MAGPIE_MODELS.includes(routeId(model));
export const codexModel = model => MAGPIE_MODELS.includes(model) ||
  typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model);

// The local service and the executing program are separate identities.
// No display name, client-supplied provider or model prefix grants a route.
export function selectionFor(agent, model) {
  check(agent === 'pi' ? piModel(model) : agent === 'codex' && codexModel(model));
  const id = agent === 'pi' ? routeId(model) : model;
  const provider = MAGPIE_MODELS.includes(id) ? id.split('/')[0] : 'codex';
  return { provider, agent, model, reasoning: 'default', tools: [], permission: 'isolated' };
}

export function selectionOf(command) {
  const value = command.selection;
  const expected = selectionFor(value === undefined ? 'codex' : value?.agent, command.model);
  check(value === undefined || same(value, expected));
  return expected;
}

export function validExecution(execution) {
  try {
    const { context, ...selection } = execution;
    return (context === 'fresh' || context === 'resume' && selection.agent === 'codex') &&
      same(selection, selectionFor(selection.agent, selection.model));
  } catch { return false; }
}

function modelRow(agent, id, name) {
  const { provider, permission } = selectionFor(agent, id);
  return { provider, agent, id, name, available: true, reasoning: ['default'], permission,
    tools: [], contextWindow: null, cost: null, budget: null };
}

export function workbenchCatalog(codex, pi, enabled = true) {
  const models = codex.available && enabled ? codex.models.map(m => modelRow('codex', m.id, m.name)) : [];
  if (enabled && pi?.available === true && piModel(pi.model)) models.push(modelRow('pi', pi.model, pi.model));
  const agents = adapters.map(([id, name]) => {
    const supported = enabled && ['codex', 'pi'].includes(id);
    const modelCount = models.filter(m => m.agent === id).length;
    const evidence = id === 'codex' ? codex.evidence : id === 'pi' ? pi : null;
    const account = id === 'pi' && modelCount ? 'local' : evidence?.account ?? 'unknown';
    const reason = !enabled ? 'disabled' : !supported ? 'unsupported' : modelCount ? '' :
      (id === 'codex' ? codex.reason : pi?.reason) || 'qualification_required';
    return { id, name, enabled: supported, available: !!modelCount, reason, modelCount,
      version: version(evidence?.version), account,
      capabilities: !modelCount ? [] : id === 'codex' ? ['chat', 'resume', 'interrupt'] : ['chat', 'interrupt'] };
  });
  const providers = agents.map(a => ({ ...a, kind: 'runtime' }));
  for (const [id, name] of routes) {
    const entries = models.filter(m => m.provider === id);
    const modelCount = new Set(entries.map(m => m.agent === 'pi' ? routeId(m.id) : m.id)).size;
    providers.push({ id, name, kind: 'route', enabled, available: !!modelCount, modelCount,
      version: null, account: modelCount ? 'local' : 'unknown', capabilities: modelCount ? ['chat'] : [],
      reason: modelCount ? '' : enabled ? 'model_unavailable' : 'disabled' });
  }
  return { providers, agents, models };
}
