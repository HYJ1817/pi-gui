import { isDeepStrictEqual as same } from 'node:util';
import { CODEX_EFFORTS, CODEX_PLANS, CLAUDE_ALIASES, CLAUDE_EFFORTS, CLAUDE_ACCOUNT_TYPES,
  EXTERNAL_CHAT_AGENTS, REVIEW_AGENTS, MAGPIE_MODELS, nativeCliModel } from '../../lib/agent-versions.js';
import { check } from './journal.js';

const adapters = [
  ['codex', 'Codex'], ['pi', 'Pi'], ['claude', 'Claude Code'], ['antigravity', 'Antigravity'],
  ['gemini', 'Gemini CLI'], ['opencode', 'OpenCode'],
];
const routes = [['grok', 'Grok'], ['workbuddy', 'WorkBuddy'], ['raccoon', 'Raccoon']];
export const externalAgents = EXTERNAL_CHAT_AGENTS;
export const reviewTargets = REVIEW_AGENTS;
const version = value => /^\d+\.\d+\.\d+$/.test(value) ? value : null;
const routeId = model => model.slice(model.indexOf('/') + 1);
export const piModel = model => typeof model === 'string' && model.startsWith('magpie/') &&
  MAGPIE_MODELS.includes(routeId(model));
export const codexModel = model => MAGPIE_MODELS.includes(model) ||
  typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model);
export const nativeCodexModel = model => typeof model === 'string' &&
  /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,255}$/.test(model);
export const nativeExternalModel = nativeCliModel;
export const externalModel = model => nativeExternalModel(model) &&
  !MAGPIE_MODELS.includes(model) && !piModel(model);
const modelFor = (agent, model, permission) => agent === 'pi' ? piModel(model) :
  agent === 'codex' ? (permission === 'full' ? nativeCodexModel(model) : codexModel(model)) :
    externalAgents.includes(agent) && (permission === 'full' ? nativeExternalModel(model, agent) : externalModel(model));

// The local service and the executing program are separate identities.
// No display name, client-supplied provider or model prefix grants a route.
export function selectionFor(agent, model, permission = 'isolated', reasoning = 'default') {
  check(reasoning === 'default' || permission === 'full' && (
    agent === 'claude' && CLAUDE_EFFORTS.includes(reasoning) ||
    agent === 'codex' && CODEX_EFFORTS.includes(reasoning)));
  check(modelFor(agent, model, permission));
  check(permission === 'isolated' || permission === 'full' && (agent === 'codex' || externalAgents.includes(agent)));
  const id = agent === 'pi' ? routeId(model) : model;
  const provider = agent === 'pi' ? (MAGPIE_MODELS.includes(id) ? id.split('/')[0] : 'pi') :
    agent === 'codex' ? (MAGPIE_MODELS.includes(id) ? id.split('/')[0] : 'codex') : agent;
  return { provider, agent, model, reasoning, tools: permission === 'full' ? ['*'] : [], permission };
}

export function selectionOf(command) {
  const value = command.selection;
  const expected = selectionFor(value === undefined ? 'codex' : value?.agent, command.model, value?.permission, value?.reasoning);
  check(value === undefined || same(value, expected));
  return expected;
}

export function validExecution(execution) {
  try {
    const { context, ...selection } = execution;
    return (context === 'fresh' || context === 'resume' && (selection.agent === 'codex' || selection.permission === 'full')) &&
      same(selection, selectionFor(selection.agent, selection.model, selection.permission, selection.reasoning));
  } catch { return false; }
}

function modelRow(agent, id, name, fullAccess = false, efforts) {
  const { provider, permission, tools } = selectionFor(agent, id, fullAccess ? 'full' : 'isolated');
  const levels = !fullAccess ? [] : agent === 'claude' ? CLAUDE_EFFORTS :
    agent === 'codex' && Array.isArray(efforts) ? CODEX_EFFORTS.filter(level => efforts.includes(level)) : [];
  return { provider, agent, id, name, available: true, reasoning: ['default', ...levels], permission,
    tools, contextWindow: null, cost: null, budget: null };
}

export function workbenchCatalog(codex, pi, enabled = true, external = []) {
  const models = codex.available && enabled ? codex.models.map(m => modelRow('codex', m.id, m.name,
    codex.evidence?.scope === 'native' || codex.evidence?.fullAccess === true, m.reasoning)) : [];
  if (enabled && pi?.available === true && piModel(pi.model)) models.push(modelRow('pi', pi.model, pi.model));
  for (const row of enabled && Array.isArray(external) ? external : []) {
    if (!externalAgents.includes(row?.id) || !row.enabled || !row.available || !Array.isArray(row.models)) continue;
    for (const model of row.models) {
      if (modelFor(row.id, model?.id, row.fullAccess === true ? 'full' : 'isolated') && typeof model.name === 'string') {
        models.push({ ...modelRow(row.id, model.id, model.name, row.fullAccess === true), verified: model.verified === true,
          ...(model.source === 'configuration' && { source: 'configuration' }) });
      }
    }
  }
  const agents = adapters.map(([id, name]) => {
    const externalRow = Array.isArray(external) ? external.find(row => row?.id === id) : null;
    // Keep detected external drivers visible with their qualification reason.
    // `enabled` here means the host exposes the driver row. A model is still
    // unavailable until an independent qualification proof supplies it.
    const supported = enabled && (['codex', 'pi'].includes(id) || externalRow != null);
    const modelCount = models.filter(m => m.agent === id).length;
    const evidence = id === 'codex' ? codex.evidence : id === 'pi' ? pi : null;
    const account = id === 'pi' && modelCount ? 'local' : evidence?.account ?? externalRow?.account ?? 'unknown';
    const reason = !enabled ? 'disabled' : !supported ? 'unsupported' : modelCount ? '' :
      externalRow?.reason || (id === 'codex' ? codex.reason : pi?.reason) || 'qualification_required';
    const versionValue = evidence?.version ?? externalRow?.version;
    const fullAccess = models.some(model => model.agent === id && model.permission === 'full');
    const capabilities = modelCount ? fullAccess ? ['chat', 'resume', 'interrupt', 'tools', 'extensions'] :
      id === 'codex' ? ['chat', 'resume', 'interrupt'] :
      ['chat', 'interrupt'] : [];
    return { id, name, enabled: supported, available: !!modelCount, reason, modelCount,
      version: version(versionValue), account, capabilities,
      ...(id === 'codex' && evidence?.accountType && { accountType: evidence.accountType }),
      ...(id === 'codex' && account === 'yes' && evidence?.accountType === 'chatgpt' &&
        typeof evidence.planType === 'string' && Object.hasOwn(CODEX_PLANS, evidence.planType) &&
        { plan: CODEX_PLANS[evidence.planType] }),
      ...(id === 'codex' && codex.configuration && { configuration: codex.configuration }),
      ...(id === 'claude' && CLAUDE_ACCOUNT_TYPES.includes(externalRow?.accountType) && { accountType: externalRow.accountType }),
      ...(id === 'claude' && ['request_timeout', 'native_rejected', 'login_required', 'account_unverified'].includes(externalRow?.probeReason) &&
        { probeReason: externalRow.probeReason }),
      ...(id === 'claude' && externalRow?.configuration && { configuration: {
        ...(externalRow.configuration.aliases && { aliases: Object.fromEntries(CLAUDE_ALIASES.flatMap(alias => {
          const target = externalRow.configuration.aliases[alias];
          return nativeCliModel(target, 'claude') ? [[alias, target]] : [];
        })) }),
        ...Object.fromEntries(['command', 'configDirectory', 'model'].flatMap(key => {
          const value = externalRow.configuration[key];
          return typeof value === 'string' && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value) ? [[key, value]] : [];
        })),
      } }) };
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
