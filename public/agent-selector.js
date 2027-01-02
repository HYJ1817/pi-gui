import { createPicker } from './ui/picker.js';
import { createSettingsRow } from './ui/primitives.js';
import { createAgentIcon, openAgentModels, closeAgentModels } from './agent-model-menu.js';
import { externalAgent, modelName, reviewerName } from './agent-model-list.js';
import { createIcon } from './ui/icons.js';
import { uiText as t } from './ui-language.js';

// Match lib/agent-versions.js and server/agent-platform/catalog.js. Display
// names and the runtime group picked in the UI never grant a model route.
const routes = new Map([
  ['workbuddy/deepseek-v4.1-flash', ['workbuddy', 'WorkBuddy', 'WorkBuddy']],
  ['raccoon/sn-deepseek-v4-1-flash-1214', ['raccoon', '小浣熊', 'Raccoon (小浣熊)']],
  ['grok/grok-4.7', ['grok', 'Grok', 'Grok']],
]);
export const codexModel = id => typeof id === 'string' &&
  (/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) || routes.has(id));
export const piModel = id => typeof id === 'string' && id.startsWith('magpie/') && routes.has(id.slice(7));
export const nativeCodexModel = id => typeof id === 'string' &&
  /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,255}$/.test(id);
export const nativeExternalModel = (id, agent) => typeof id === 'string' && id.length <= 256 && !id.includes('..') &&
  /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/.test(agent === 'claude' ? id.replace(/\[1m\]$/, '') : id);
export const externalModel = id => nativeExternalModel(id) && !routes.has(id) && !piModel(id);
const route = id => routes.get(piModel(id) ? id.slice(7) : id);
const driverName = id => id === 'pi-runtime' ? 'Pi' : reviewerName(id);
const unknown = () => t('未知', 'Unknown');
const list = values => Array.isArray(values) ? values.filter(v => typeof v === 'string' && v) : [];
const reasoningName = value => value === 'default' ? t('默认', 'Default') : value || unknown();
const keyOf = ({ provider, agent, model }) => JSON.stringify([provider, agent, model]);
export const nativeDefault = () => t('跟随 CLI 设置', 'Use CLI settings');
const modelLabel = row => row.id === 'native/default' ? nativeDefault() : modelName(row);
const toolsName = tools => tools.includes('*') ? t('原生全部工具', 'All native tools') :
  tools.length ? tools.join(', ') : t('无工具', 'No tools');

export function sameSelection(a, b) {
  return !!a && !!b && keyOf(a) === keyOf(b) && a.reasoning === b.reasoning && a.permission === b.permission &&
    Array.isArray(a.tools) && Array.isArray(b.tools) && JSON.stringify(a.tools) === JSON.stringify(b.tools);
}

export function executionLabel(execution) {
  const { agent, provider, model, reasoning, tools, permission, context } = execution;
  return [driverName(agent), provider, model === 'native/default' ? nativeDefault() : model,
    t('推理 ', 'Reasoning ') + reasoningName(reasoning),
    permission === 'isolated' && t('隔离', 'Isolated'),
    permission === 'full' && t('完整权限', 'Full access'),
    Array.isArray(tools) && toolsName(tools),
    context === 'fresh' && t('新上下文', 'Fresh context'),
    context === 'resume' && t('续接上下文', 'Resumed context')].filter(Boolean).join(' · ');
}

export function outgoingSummary({ model, selection }, simulated, counts, view, handoff) {
  const service = route(model);
  const provider = service ? t(service[1], service[2]) : 'OpenAI';
  const agent = driverName(selection?.agent ?? 'codex');
  const fullAccess = selection?.permission === 'full';
  const billing = simulated ? t('仅发送至离线模拟端，不消耗真实额度。模型 ',
    'Offline simulation only. No real quota used. Model ') + model : fullAccess ?
    t('通过本机 ' + agent + ' 使用原生配置的模型服务和账号额度，可能产生费用。',
      'Uses the model service and account configured in ' + agent + '. Quota and charges may apply.') : service ?
    t(agent + ' 经本地 Magpie 将请求发送给 ' + provider + '，消耗 ' + provider + ' 额度，可能产生费用。',
      agent + ' sends this request via local Magpie to ' + provider + '. It uses that provider’s quota and may incur charges.') :
    externalAgent(selection?.agent)
      ? t('通过本机 ' + agent + ' 向外部模型服务发送以下内容，使用模型 ',
        'Send this content via ' + agent + ' to the external model service using ') + model +
        t('。使用所配置账号的额度，可能产生费用。', '. Uses the configured account’s quota and may incur charges.')
      : t('将以下内容发给 OpenAI 的 Codex，使用模型 ', 'Send the content below to OpenAI Codex using ') +
        model + t('。会消耗账号额度，可能产生费用。', '. Uses account quota and may incur charges.');
  if (!selection && (!service || simulated)) return billing + ' · ' + counts;

  const last = view?.turns.at(-1)?.execution;
  const resume = (selection?.agent === 'codex' || fullAccess) && view?.model === model && view.turns.length > 0 &&
    (!last || sameSelection(last, selection));
  const context = !selection ? t('外发内容包括该独立会话的上下文、当前问题和附加材料。',
    'This sends the context of this independent chat, your current question and any attached material.') :
    resume ? t('核验后续接当前上下文，包含本段已完成的对话、当前问题和附加材料。',
      'After verification, resume with completed exchanges from this segment, the question and attached material.') :
      t('使用新上下文，只发送当前问题和附加材料，不传递历史消息。',
        'Fresh context. Only this question and attached material are sent. No chat history is shared.');
  return [billing, handoff ?? context, fullAccess ?
    t('在当前项目中使用原生账号、配置、技能和 MCP，可读取、写入文件及运行命令。',
      'Uses native accounts, configuration, skills and MCP in this project, with file reads, writes and commands.') :
    t('仅允许所选文本，不发送项目其他文件，不能写入文件或调用工具。',
      'Only selected text is allowed. No other project files are sent. The agent cannot write files or call tools.'),
  (selection ? executionLabel(selection) : model) + ' · ' + counts].join('\n');
}

export function reasonText(code) {
  const reasons = {
    unsupported: ['暂不支持交互对话', 'Interactive chat unsupported'],
    disabled: ['已停用', 'Disabled'],
    model_unavailable: ['模型不可用', 'Model unavailable'],
    profile_changed: ['执行器已变化，请重启后重新检测', 'Executor changed. Restart and check again.'],
    qualification_required: ['尚未获得授权', 'Not authorized'],
    workspace_in_use: ['工作目录正在使用', 'Workspace in use'],
    conflict: ['检测进行中', 'Check in progress'],
    cleanup_pending: ['清理未确认', 'Cleanup unconfirmed'],
    login_required: ['需要登录', 'Sign-in required'],
    not_installed: ['未安装', 'Not installed'],
    version_mismatch: ['版本不兼容', 'Incompatible version'],
    dedicated_profile_missing: ['未配置独立环境', 'Dedicated profile missing'],
    catalog_incomplete: ['模型目录不完整', 'Incomplete model catalog'],
    models_unavailable: ['未找到模型', 'No models found'],
    account_unverified: ['账户状态未确认', 'Account unverified'],
    account_changed: ['账户已变化，请刷新', 'Account changed. Refresh to retry.'],
    handshake_mismatch: ['Codex 启动信息不匹配', 'Codex handshake mismatch'],
    request_timeout: ['检测超时，请刷新', 'Check timed out. Refresh to retry.'],
    native_rejected: ['无法读取 CLI 状态，请刷新', 'Could not read CLI status. Refresh to retry.'],
    invalid_installation: ['安装不完整', 'Incomplete installation'],
    invalid_configuration: ['配置无效', 'Invalid configuration'],
    storage_unverified: ['存储未核实', 'Storage unverified'],
    unsupported_platform: ['当前平台不支持', 'Unsupported platform'],
  };
  return Object.hasOwn(reasons, code) ? t(...reasons[code]) : t('不可用', 'Unavailable');
}

export function accountName(value) {
  if (value === 'yes' || value === 'authenticated') return t('已认证', 'Authenticated');
  if (value === 'no' || value === 'unauthenticated') return t('未认证', 'Unauthenticated');
  if (value === 'local') return t('本机路由', 'Local route');
  return unknown();
}

function capabilities(row) {
  const labels = new Map([['chat', t('对话', 'Chat')], ['interrupt', t('中断', 'Interrupt')],
    ['resume', t('续接', 'Resume')], ['tools', t('工具', 'Tools')], ['extensions', t('扩展', 'Extensions')],
    ['approvals', t('审批', 'Approvals')]]);
  return list(row.capabilities).map(key => labels.get(key) || key).join(' · ');
}

const enabled = row => row?.enabled === true && row.available === true;
const validRow = row => typeof row?.id === 'string' && row.id && typeof row.name === 'string';
export const validCatalog = data => Array.isArray(data?.providers) && Array.isArray(data.agents) &&
  Array.isArray(data.models) && data.providers.every(validRow) && data.agents.every(validRow) &&
  data.models.every(m => validRow(m) && typeof m.provider === 'string' && typeof m.agent === 'string');

// Keep the two sources separate even when a project provider or model ID
// equals an independent one. The original project row stays with its owner.
export function legacyCatalog(models, reason) {
  const codex = { id: 'codex', name: 'Codex', enabled: true, available: !!models.length, reason, modelCount: models.length };
  return { legacy: true, providers: [{ ...codex, kind: 'runtime' }], agents: [codex],
    models: models.map(m => ({ ...m, provider: route(m.id)?.[0] ?? 'codex', agent: 'codex',
      available: true, reasoning: ['default'], tools: [], permission: 'isolated' })) };
}

export const localModel = id => routes.has(id);

// Both entry points must agree on the models a host has actually qualified.
// A failed Codex check does not revoke a separately verified Pi route.
export function chatProfile(result) {
  const evidence = result?.evidence;
  const native = evidence?.scope === 'native' || evidence?.scope === 'simulation' && evidence.fullAccess === true;
  if (typeof result?.available !== 'boolean' || !Array.isArray(result.models) ||
      !result.models.every(m => (native ? nativeCodexModel(m?.id) : codexModel(m?.id)) && typeof m.name === 'string') ||
      (result.catalog !== undefined && !validCatalog(result.catalog))) throw Error('failed');
  const simulated = evidence?.scope === 'simulation' && evidence.production === false;
  const qualified = evidence?.source === 'codex' && evidence.transport === 'stdio' &&
    ['dedicated', 'native'].includes(evidence.scope) && evidence.production === true && evidence.handshake === 'yes' &&
    evidence.catalog === 'yes' && ['yes', 'local'].includes(evidence.account) &&
    (evidence.scope === 'native' || result.models.every(m => localModel(m.id) === (evidence.account === 'local')));
  const available = result.available && result.models.length > 0 && (simulated || qualified);
  return { simulated, available, models: available ? result.models : [] };
}

// Native --model overrides are device preferences, never a source of
// permissions. Only a verified native driver can contribute its template.
const customKey = id => 'pi-gui.agent-models.v1.' + id;
export function validCustomModel(id, agent) {
  // Model IDs are labels stored in plain text, never account settings.
  return nativeExternalModel(id, agent) && !['default', 'native/default'].includes(id) && !id.includes('://') &&
    !/(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|password|passwd|secret|token|authorization|cookie|private[_-]?key|credential):/i.test(id) &&
    !/\b(?:(?:sk-|rk-|pk-|gh[pousr]_|npm_|AKIA|ASIA|AIza)[\w-]{8,}|github_pat_|xox[baprs]-|eyJ[\w-]{5,}\.[\w-]+\.[\w-]+)/i.test(id);
}
export function customModels(agent) {
  try {
    const saved = JSON.parse(localStorage.getItem(customKey(agent)) || '[]');
    return Array.isArray(saved) ? [...new Set(saved.filter(id => validCustomModel(id, agent)))] : [];
  } catch { return []; }
}
export function saveCustomModels(agent, models) {
  if (!externalAgent(agent) || !models.every(id => validCustomModel(id, agent))) throw Error('model_unavailable');
  if (models.length) localStorage.setItem(customKey(agent), JSON.stringify([...new Set(models)]));
  else localStorage.removeItem(customKey(agent));
}

export function primaryDirectory(result) {
  const { models } = chatProfile(result);
  if (!result.catalog) throw Error('catalog');
  const aliases = result.catalog.agents.find(row => row.id === 'claude')?.configuration?.aliases;
  const catalog = { ...result.catalog, models: [...result.catalog.models] };
  const codex = new Set(models.map(model => model.id));
  const base = agentDirectory(catalog, null, codex);
  for (const { row, available } of base.entries) {
    if (!available || !externalAgent(row.agent) || row.permission !== 'full' || row.id !== 'native/default') continue;
    const names = row.agent === 'claude' ? new Map([
      ['opus', 'Claude Opus'], ['sonnet', 'Claude Sonnet'], ['haiku', 'Claude Haiku'],
    ]) : new Map();
    const known = new Set(catalog.models.filter(item => item.agent === row.agent).map(item => item.id));
    for (const id of [...names.keys(), ...customModels(row.agent)]) {
      if (known.has(id)) continue;
      known.add(id);
      catalog.models.push({ ...row, id, name: names.get(id) ?? id, verified: false,
        source: names.has(id) ? 'alias' : 'custom' });
    }
  }
  // Keep the launch ID bound to the alias. Its configured target is a display
  // hint, never an additional route or a replacement for the user's choice.
  if (aliases) catalog.models = catalog.models.map(row => {
    if (row.agent !== 'claude' || !['opus', 'sonnet', 'haiku'].includes(row.id)) return row;
    const target = aliases[row.id];
    return validCustomModel(target, 'claude') ? { ...row, aliasTarget: target } : row;
  });
  return agentDirectory(catalog, null, codex);
}

export function agentDirectory(catalog, project, codex) {
  const groups = [], agents = [], entries = [], values = new Set();
  function add(source, runtime) {
    const providers = source.providers.map(row => ({ ...row, value: runtime && groups.some(p => p.id === row.id)
      ? 'project:' + row.id : row.id, runtime }));
    const drivers = source.agents.filter(a => (a.id === 'pi-runtime') === runtime);
    groups.push(...providers);
    agents.push(...drivers);
    const seen = new Map();
    for (const original of source.models) {
      const row = original.id === 'native/default' ? { ...original, name: nativeDefault() } : original;
      const driver = drivers.find(a => a.id === row.agent);
      const provider = providers.find(p => p.id === row.provider) ||
        (source.legacy && providers.find(p => p.id === row.agent));
      const aggregate = providers.find(p => p.kind === 'runtime' && p.id === row.agent);
      const group = aggregate || provider;
      if (!driver || !group) continue;
      const levels = runtime || row.permission === 'full'
        ? [...new Set(['default', ...list(row.reasoning)])] : ['default'];
      const permission = row.permission === 'isolated' && Array.isArray(row.tools) && !row.tools.length ||
        row.permission === 'full' && Array.isArray(row.tools) && row.tools.length === 1 && row.tools[0] === '*' &&
        (row.agent === 'codex' || externalAgent(row.agent));
      const allowed = runtime ? row.permission === 'project' : (permission && list(row.reasoning).includes('default') &&
        (row.agent === 'pi' ? piModel(row.id) : row.agent === 'codex' ? row.provider === (routes.get(row.id)?.[0] ?? 'codex') &&
          (row.permission === 'full' ? nativeCodexModel(row.id) : codexModel(row.id)) && codex.has(row.id) :
          externalAgent(row.agent) && row.provider === row.agent &&
            (row.permission === 'full' ? nativeExternalModel(row.id, row.agent) : externalModel(row.id))));
      const available = allowed && row.available === true && enabled(driver) && enabled(group) && enabled(provider);
      const key = keyOf({ ...row, model: row.id });
      const entry = { key, row, driver, provider, group, levels, available, runtime, value: row.id };
      if (seen.has(key)) {
        seen.get(key).available = false;
        continue;
      }
      if (values.has(row.id)) entry.value = key;
      values.add(entry.value);
      seen.set(key, entry);
      entries.push(entry);
    }
  }
  if (catalog) add(catalog, false);
  if (project) add(project, true);
  const resolve = choice => choice && entries.find(m => m.key === keyOf(choice));
  function choose(entry, group = entry.group, reasoning = entry.levels[0]) {
    const { provider, agent, id } = entry.row;
    return { provider, agent, model: id, reasoning, group: group.value };
  }
  function initial(view) {
    if (!view) {
      const first = entries.find(e => e.available && !e.runtime);
      return first && choose(first);
    }
    const last = view.live?.execution || view.turns.at(-1)?.execution;
    const model = last?.model || view.model;
    const agent = last?.agent || (piModel(model) ? 'pi' : 'codex');
    const entry = entries.find(e => e.row.id === model && e.row.agent === agent && (!last || e.row.provider === last.provider));
    return { provider: last?.provider ?? entry?.row.provider, agent, model,
      reasoning: last?.reasoning ?? 'default', group: entry?.group.value };
  }
  function selection(choice) {
    const entry = resolve(choice);
    if (!entry?.available || entry.runtime || !entry.levels.includes(choice.reasoning)) return null;
    const { provider, agent, id } = entry.row;
    return { provider, agent, model: id, reasoning: choice.reasoning, tools: [...entry.row.tools], permission: entry.row.permission };
  }
  // Only originally eligible rows can come back. A visibility change must
  // never make a duplicate route, disabled driver or malformed row usable.
  const projectRows = entries.filter(entry => entry.runtime && entry.available);
  function refreshProject(eligible) {
    let changed = false;
    for (const entry of projectRows) {
      const available = eligible(entry.row);
      if (entry.available !== available) changed = true;
      entry.available = available;
    }
    return changed;
  }
  return { groups, agents, entries, resolve, choose, initial, selection, refreshProject };
}

function metric(value) {
  return Number.isFinite(value) && value >= 0 || typeof value === 'string' && value && value !== 'unknown'
    ? String(value) : unknown();
}

function registryInfo(row) {
  const status = enabled(row) ? externalAgent(row.id) ? t('已配置', 'Configured') : t('可用', 'Available') : reasonText(row.reason);
  return [status, t('账号 ', 'Account ') + accountName(row.account), t('版本 ', 'Version ') + metric(row.version),
    t('模型 ', 'Models ') + metric(row.modelCount), capabilities(row)].filter(Boolean).join(' · ');
}

function costs(value) {
  if (!value || typeof value !== 'object') return metric(value);
  const rates = [['input', t('输入', 'Input')], ['output', t('输出', 'Output')],
    ['cacheRead', t('缓存读取', 'Cache read')], ['cacheWrite', t('缓存写入', 'Cache write')]]
    .filter(([key]) => Number.isFinite(value[key]) && value[key] >= 0)
    .map(([key, label]) => label + ' ' + value[key]);
  return rates.length ? rates.join(' / ') + t('（目录费率）', ' (catalog rates)') : unknown();
}

function parameterInfo({ row, runtime, levels }) {
  const fullAccess = row.permission === 'full';
  const tools = runtime && !list(row.tools).length ? unknown() : toolsName(list(row.tools));
  return [...(externalAgent(row.agent) && !fullAccess ? [row.verified ? t('已收到回复', 'Reply verified') :
    t('待首次回复验证', 'Awaiting first reply')] : []), t('权限 ', 'Permissions ') +
    (runtime ? 'Pi' : fullAccess ? t('完整权限', 'Full access') : t('隔离', 'Isolated')),
    t('推理 ', 'Reasoning ') + levels.map(reasoningName).join(', '), t('工具 ', 'Tools ') + tools,
    t('上下文窗口 ', 'Context window ') + metric(row.contextWindow),
    t('费用 ', 'Cost ') + costs(row.cost), t('预算 ', 'Budget ') + metric(row.budget)].join(' · ');
}

const registryLabel = p => p.kind === 'runtime' ? p.name + t(' · 运行器', ' · Runtime') :
  p.runtime ? p.name : p.name + t(' · 模型服务', ' · Service');
const searchWords = row => row && [row.id, row.name, ...list(row.capabilities), registryInfo(row)].join(' ');

export function createAgentSelector({ directory, doc, el, onSelect, refreshProject }) {
  const controls = el('div', 'ac-selectors');
  const extras = el('div', 'ac-selector-extra');
  const model = el('button', 'btn ghost tiny ac-model-trigger');
  model.type = 'button';
  model.dataset.field = 'codex-model';
  model.setAttribute('aria-haspopup', 'dialog');
  model.setAttribute('aria-expanded', 'false');
  model.setAttribute('aria-controls', 'composerPopover');
  const details = el('details', 'ac-details ac-hint');
  const summary = el('summary', '', t('参数与能力', 'Parameters and capabilities'));
  const rows = el('div', 'ac-facts');
  rows.tabIndex = 0;
  details.append(summary, rows);
  extras.append(details);
  let choice, locked, disposed = false, lastKey;
  const reasoning = createPicker({ document: doc, className: 'ac-picker', field: 'agent-reasoning',
    label: t('推理强度', 'Reasoning'), fallbackLabel: reasoningName('default'), align: 'start', tabBehavior: 'advance',
    onSelect(value) {
      const entry = directory.resolve(choice);
      if (disposed || locked || !entry?.available || !entry.levels.includes(value)) return false;
      onSelect({ ...choice, reasoning: value });
    },
  });
  controls.append(model, reasoning.element);
  const searchText = entry => [
    entry.row.permission, parameterInfo(entry), ...list(entry.row.reasoning), ...list(entry.row.tools),
    searchWords(entry.driver), searchWords(entry.provider), searchWords(entry.group),
  ].join(' ');
  model.addEventListener('click', () => {
    if (disposed || locked) return;
    refreshProject?.();
    reasoning.close();
    const { resolve, choose, groups } = directory;
    const words = new Map(directory.entries.map(entry => [entry, searchText(entry)]));
    openAgentModels({ anchor: model, el, directory, selected: resolve(choice), searchText: entry => words.get(entry),
      unavailable(query) {
        const terms = query.toLowerCase().split(/\s+/);
        return groups.filter(row => !enabled(row) && terms.every(term => searchWords(row).toLowerCase().includes(term)))
          .map(row => row.name + ' · ' + reasonText(row.reason)).join(' · ');
      },
      onChoose(entry) {
        if (!disposed && !locked && entry.available) onSelect(choose(entry, entry.group,
          entry === resolve(choice) ? choice.reasoning : undefined));
      },
    });
  });
  model.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    model.click();
  });

  function facts(entry, group) {
    const fields = [];
    const add = (label, detail) => fields.push(createSettingsRow({ label, detail, flat: true, divider: false }));
    if (entry) {
      add(entry.row.id === 'native/default' ? nativeDefault() : entry.row.id, parameterInfo(entry));
      if (entry.provider && entry.provider !== group) add(registryLabel(entry.provider), registryInfo(entry.provider));
      add('Agent · ' + entry.driver.name, registryInfo(entry.driver));
    }
    if (group) add(registryLabel(group), registryInfo(group));
    for (const row of directory.groups) {
      if (row !== group && !enabled(row)) add(registryLabel(row), registryInfo(row));
    }
    rows.replaceChildren(...fields);
  }

  function close() {
    closeAgentModels(model);
    reasoning.close();
  }
  return {
    controls, extras, close,
    replaceDirectory(next) {
      close();
      directory = next;
      lastKey = null;
    },
    update(next, disabled, chatId) {
      const entry = directory.resolve(next);
      const stamp = JSON.stringify([next, disabled, chatId, entry?.available]);
      if (stamp === lastKey) return;
      close();
      lastKey = stamp;
      choice = next;
      locked = disabled;
      const label = entry ? modelLabel(entry.row) : next
        ? modelLabel({ id: next.model, agent: next.agent }) : t('选择模型', 'Choose model');
      const name = next ? driverName(next.agent) : '';
      model.dataset.value = entry?.value ?? next?.model ?? '';
      model.dataset.agent = next?.agent ?? '';
      model.dataset.provider = next?.provider ?? '';
      model.title = [name, label, entry?.provider?.name, next?.model !== label && next?.model,
        next && !entry?.available && reasonText('model_unavailable')].filter(Boolean).join(' · ');
      model.setAttribute('aria-label', model.title);
      model.disabled = locked;
      model.replaceChildren(createAgentIcon(next?.agent, 16, doc),
        el('span', 'ac-model-name', label), createIcon('chevronDown', { size: 13, ownerDocument: doc }));
      const levels = entry?.levels || [];
      reasoning.element.hidden = !entry?.available || levels.length <= 1;
      reasoning.setOptions(levels.map(value => ({ value, label: reasoningName(value) })),
        { value: next?.reasoning, disabled: locked || reasoning.element.hidden });
      facts(entry, entry?.group);
    },
    destroy() {
      disposed = true;
      closeAgentModels(model);
      reasoning.destroy();
      controls.remove();
      extras.remove();
    },
  };
}
