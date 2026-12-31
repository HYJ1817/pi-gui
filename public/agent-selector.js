import { createPicker } from './ui/picker.js';
import { createSettingsRow } from './ui/primitives.js';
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
const route = id => routes.get(piModel(id) ? id.slice(7) : id);
const driverName = id => id === 'codex' ? 'Codex' : id === 'pi' ? 'Pi' : t('项目 Pi', 'Project Pi');
const unknown = () => t('未知', 'Unknown');
const list = values => Array.isArray(values) ? values.filter(v => typeof v === 'string' && v) : [];
const reasoningName = value => value === 'default' ? t('默认', 'Default') : value || unknown();
const keyOf = ({ provider, agent, model }) => JSON.stringify([provider, agent, model]);

export function sameSelection(a, b) {
  return !!a && !!b && keyOf(a) === keyOf(b) && a.reasoning === b.reasoning && a.permission === b.permission &&
    Array.isArray(a.tools) && Array.isArray(b.tools) && JSON.stringify(a.tools) === JSON.stringify(b.tools);
}

export function executionLabel(execution) {
  const { agent, provider, model, reasoning, tools, permission, context } = execution;
  return [driverName(agent), provider, model, t('推理 ', 'Reasoning ') + reasoningName(reasoning),
    permission === 'isolated' && t('隔离', 'Isolated'),
    Array.isArray(tools) && (tools.length ? tools.join(', ') : t('无工具', 'No tools')),
    context === 'fresh' && t('新上下文', 'Fresh context'),
    context === 'resume' && t('续接上下文', 'Resumed context')].filter(Boolean).join(' · ');
}

export function outgoingSummary({ model, selection }, simulated, counts, view) {
  const service = route(model);
  const provider = service ? t(service[1], service[2]) : 'OpenAI';
  const agent = driverName(selection?.agent ?? 'codex');
  const billing = simulated ? t('仅发送至离线模拟端，不消耗真实额度。模型 ',
    'Offline simulation only. No real quota used. Model ') + model : service ?
    t(agent + ' 经本地 Magpie 将请求发送给 ' + provider + '，消耗 ' + provider + ' 额度，可能产生费用。',
      agent + ' sends this request via local Magpie to ' + provider + '. It uses that provider’s quota and may incur charges.') :
    t('将以下内容发给 OpenAI 的 Codex，使用模型 ', 'Send the content below to OpenAI Codex using ') +
      model + t('。会消耗账号额度，可能产生费用。', '. Uses account quota and may incur charges.');
  if (!selection && (!service || simulated)) return billing + ' · ' + counts;

  const last = view?.turns.at(-1)?.execution;
  const resume = selection?.agent === 'codex' && view?.model === model && view.turns.length > 0 &&
    (!last || sameSelection(last, selection));
  const context = !selection ? t('外发内容包括该独立会话的上下文、当前问题和附加材料。',
    'This sends the context of this independent chat, your current question and any attached material.') :
    resume ? t('核验后续接当前上下文，包含本段已完成的对话、当前问题和附加材料。',
      'After verification, resume with completed exchanges from this segment, the question and attached material.') :
      t('使用新上下文，只发送当前问题和附加材料，不传递历史消息。',
        'Fresh context. Only this question and attached material are sent. No chat history is shared.');
  return [billing, context, t('仅允许所选文本，不发送项目其他文件，不能写入文件或调用工具。',
    'Only selected text is allowed. No other project files are sent. The agent cannot write files or call tools.'),
  (selection ? executionLabel(selection) : model) + ' · ' + counts].join('\n');
}

function reasonText(code) {
  const reasons = {
    unsupported: ['暂不支持交互对话', 'Interactive chat unsupported'],
    disabled: ['已停用', 'Disabled'],
    model_unavailable: ['模型不可用', 'Model unavailable'],
    qualification_required: ['尚未获得授权', 'Not authorized'],
    workspace_in_use: ['工作目录正在使用', 'Workspace in use'],
    conflict: ['检测进行中', 'Check in progress'],
    cleanup_pending: ['清理未确认', 'Cleanup unconfirmed'],
    login_required: ['需要登录', 'Sign-in required'],
    not_installed: ['未安装', 'Not installed'],
    version_mismatch: ['版本不兼容', 'Incompatible version'],
    dedicated_profile_missing: ['未配置独立环境', 'Dedicated profile missing'],
    invalid_configuration: ['配置无效', 'Invalid configuration'],
    storage_unverified: ['存储未核实', 'Storage unverified'],
    unsupported_platform: ['当前平台不支持', 'Unsupported platform'],
  };
  return Object.hasOwn(reasons, code) ? t(...reasons[code]) : t('不可用', 'Unavailable');
}

function accountName(value) {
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
const inGroup = (provider, model) => provider.kind === 'runtime' ? provider.id === model.agent : provider.id === model.provider;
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

export function agentDirectory(catalog, project, codex) {
  const groups = [], agents = [], entries = [], values = new Set();
  function add(source, runtime) {
    const providers = source.providers.map(row => ({ ...row, value: runtime && groups.some(p => p.id === row.id)
      ? 'project:' + row.id : row.id, runtime }));
    const drivers = source.agents.filter(a => (a.id === 'pi-runtime') === runtime);
    groups.push(...providers);
    agents.push(...drivers);
    const seen = new Map();
    for (const row of source.models) {
      const driver = drivers.find(a => a.id === row.agent);
      const provider = providers.find(p => p.id === row.provider) ||
        (source.legacy && providers.find(p => p.id === row.agent));
      const aggregate = providers.find(p => p.kind === 'runtime' && p.id === row.agent);
      const group = aggregate || provider;
      if (!driver || !group) continue;
      const levels = runtime ? [...new Set(['default', ...list(row.reasoning)])] : ['default'];
      const allowed = runtime ? row.permission === 'project' : (row.permission === 'isolated' && list(row.reasoning).includes('default') &&
        Array.isArray(row.tools) && !row.tools.length && row.provider === (route(row.id)?.[0] ?? 'codex') &&
        (row.agent === 'pi' ? piModel(row.id) : row.agent === 'codex' && codex.has(row.id)));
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
    return { provider, agent, model: id, reasoning: choice.reasoning, tools: [], permission: 'isolated' };
  }
  return { groups, agents, entries, resolve, choose, initial, selection };
}

function metric(value) {
  return Number.isFinite(value) && value >= 0 || typeof value === 'string' && value && value !== 'unknown'
    ? String(value) : unknown();
}

function registryInfo(row) {
  const status = enabled(row) ? t('可用', 'Available') : reasonText(row.reason);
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
  const tools = list(row.tools).join(', ') || (runtime ? unknown() : t('无', 'None'));
  return [t('权限 ', 'Permissions ') + (runtime ? t('项目 Pi', 'Project Pi') : t('隔离', 'Isolated')),
    t('推理 ', 'Reasoning ') + levels.map(reasoningName).join(', '), t('工具 ', 'Tools ') + tools,
    t('上下文窗口 ', 'Context window ') + metric(row.contextWindow),
    t('费用 ', 'Cost ') + costs(row.cost), t('预算 ', 'Budget ') + metric(row.budget)].join(' · ');
}

const registryLabel = p => p.kind === 'runtime' ? p.name + t(' · 运行器', ' · Runtime') :
  p.runtime ? p.name : p.name + t(' · 模型服务', ' · Service');
const searchWords = row => row && [row.id, row.name, ...list(row.capabilities), registryInfo(row)].join(' ');
const inProvider = (group, entry) => group.runtime === entry.runtime && inGroup(group, entry.row);

export function createAgentSelector({ directory, doc, el, onSelect }) {
  const { entries, agents, groups, resolve, choose } = directory;
  const controls = el('div', 'ac-selectors');
  const extras = el('div', 'ac-selector-extra');
  const search = el('div', 'ds-search-field ds-search-control ac-search');
  const input = el('input');
  input.type = 'text';
  input.setAttribute('role', 'searchbox');
  input.dataset.conversation = 'search';
  input.placeholder = t('搜索服务、Agent、模型或能力', 'Search providers, agents, models or capabilities');
  input.setAttribute('aria-label', input.placeholder);
  const clear = el('button', 'icon-btn');
  clear.type = 'button';
  clear.setAttribute('aria-label', t('清空搜索', 'Clear search'));
  clear.append(createIcon('close', { size: 14, ownerDocument: doc }));
  search.append(createIcon('search', { size: 14, ownerDocument: doc }), input, clear);
  const result = el('div', 'ac-hint ac-results');
  result.setAttribute('role', 'status');
  const details = el('details', 'ac-details ac-hint');
  const summary = el('summary', '', t('参数与能力', 'Parameters and capabilities'));
  const rows = el('div', 'ac-facts');
  rows.tabIndex = 0;
  details.append(summary, rows);
  extras.append(search, details, result);
  let choice, locked, composing = false, disposed = false, query = '', lastKey;
  const words = new Map(entries.map(entry => {
    const { row, driver, provider, group } = entry;
    return [entry, [row.id, row.name, row.permission, parameterInfo(entry), ...list(row.reasoning), ...list(row.tools),
      searchWords(driver), searchWords(provider), searchWords(group)].join(' ').toLowerCase()];
  }));

  function picker(field, label, select) {
    const node = el('div', 'ac-field');
    const component = createPicker({ document: doc, className: 'ac-picker', label, field,
      fallbackLabel: t('请选择', 'Choose'), align: 'start', tabBehavior: 'advance',
      onSelect(value) {
        if (disposed || locked) return false;
        const next = select(value);
        if (!next) return false;
        input.value = query = '';
        onSelect(next);
      },
    });
    node.append(el('span', 'ac-hint', label), component.element);
    controls.append(node);
    return component;
  }

  let matched = [], visible = [];
  const currentGroup = () => groups.find(p => p.value === choice?.group);
  const provider = picker('agent-provider', t('提供方', 'Provider'), value => {
    const group = groups.find(p => p.value === value);
    const options = matched.filter(e => e.available && inProvider(group, e));
    const entry = options.find(e => e === resolve(choice)) || options.find(e => e.driver.id === choice?.agent) || options[0];
    return entry && choose(entry, group, entry === resolve(choice) ? choice.reasoning : undefined);
  });
  const agent = picker('agent', 'Agent', id => {
    const group = currentGroup();
    const options = matched.filter(e => e.available && e.driver.id === id);
    const compatible = group && options.find(e => inProvider(group, e));
    return compatible ? choose(compatible, group) : options.length && choose(options[0]);
  });
  const model = picker('codex-model', t('模型', 'Model'), value => {
    const entry = visible.find(e => e.value === value && e.available);
    const group = currentGroup();
    return entry && choose(entry, group && inProvider(group, entry) ? group : entry.group);
  });
  const reasoning = picker('agent-reasoning', t('推理强度', 'Reasoning'), value => {
    const entry = resolve(choice);
    return entry?.available && entry.levels.includes(value) && { ...choice, reasoning: value };
  });

  function facts(entry, group) {
    const fields = [];
    const add = (label, detail) => fields.push(createSettingsRow({ label, detail, flat: true, divider: false }));
    if (entry) {
      add(entry.row.id, parameterInfo(entry));
      if (entry.provider && entry.provider !== group) add(registryLabel(entry.provider), registryInfo(entry.provider));
      add('Agent · ' + entry.driver.name, registryInfo(entry.driver));
    }
    if (group) add(registryLabel(group), registryInfo(group));
    for (const row of groups) {
      if (row !== group && !enabled(row)) add(registryLabel(row), registryInfo(row));
    }
    rows.replaceChildren(...fields);
  }

  function render() {
    const terms = query.trim().toLowerCase().split(/\s+/);
    const matches = text => terms.every(term => text.toLowerCase().includes(term));
    const entry = resolve(choice);
    const group = currentGroup();
    matched = query ? entries.filter(e => matches(words.get(e))) : entries;
    const unavailable = [];
    function options(items, current, belongs, label) {
      return items.flatMap(row => {
        const value = row.value ?? row.id;
        const included = matched.some(e => belongs(row, e));
        const found = included || matches(searchWords(row));
        if (!found && value !== current) return [];
        const disabled = !enabled(row) || !matched.some(e => e.available && belongs(row, e));
        const reason = !enabled(row) ? reasonText(row.reason) : !included && query ?
          t('不在搜索结果中', 'Outside search') : reasonText('model_unavailable');
        if (query && found && disabled && !enabled(row)) unavailable.push(row.name + ' · ' + reason);
        return [{ value, disabled, label: label(row) + (disabled ? ' · ' + reason : ''), title: registryInfo(row) }];
      });
    }
    provider.setOptions(options(groups, choice?.group, inProvider, registryLabel), { value: choice?.group, disabled: locked });
    agent.setOptions(options(agents, choice?.agent, (a, e) => a.id === e.driver.id, a => a.name),
      { value: choice?.agent, disabled: locked });
    visible = query ? matched : matched.filter(e => (!group || inProvider(group, e)) && (!choice || e.driver.id === choice.agent));
    const models = visible.map(e => {
      const { row } = e;
      const name = row.name && row.name !== row.id ? row.name + ' · ' + row.id : row.id;
      const label = (query || !group ? e.driver.name + ' · ' + row.provider + ' · ' : '') + name;
      return { value: e.value, label: label + (e.available ? '' : ' · ' + reasonText(row.reason)), title: label, disabled: !e.available };
    });
    const value = entry?.value ?? choice?.model;
    if (choice && !visible.includes(entry)) {
      models.unshift({ value, label: choice.model + ' · ' + (entry ? t('当前', 'Current') : reasonText('model_unavailable')), disabled: true });
    }
    model.setOptions(models, { value, disabled: locked });
    reasoning.setOptions((entry?.levels ?? []).map(value => ({ value, label: reasoningName(value) })),
      { value: choice?.reasoning, disabled: locked || !entry?.available || entry.levels.length <= 1 });
    input.disabled = locked;
    clear.hidden = !input.value;
    clear.disabled = locked;
    result.hidden = !query;
    result.textContent = !query ? '' : [matched.length ? t('匹配模型 ', 'Matching models ') + matched.length :
      t('没有匹配模型', 'No matching models'), ...new Set(unavailable)].join(' · ');
    facts(entry, group);
  }

  function filter() {
    clear.hidden = !input.value;
    if (query === input.value.trim()) return;
    query = input.value.trim();
    render();
  }
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; filter(); });
  input.addEventListener('input', event => { if (!composing && !event.isComposing) filter(); });
  input.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      clear.click();
    } else if (event.key === 'ArrowDown' && matched.length) {
      event.preventDefault();
      model.trigger.click();
    }
  });
  clear.addEventListener('click', () => { input.value = ''; filter(); input.focus(); });

  return {
    controls, extras,
    update(next, disabled, chatId) {
      const key = JSON.stringify([next, disabled, chatId]);
      if (key === lastKey) return;
      lastKey = key;
      choice = next;
      locked = disabled;
      render();
    },
    destroy() {
      disposed = true;
      for (const component of [provider, agent, model, reasoning]) component.destroy();
      controls.remove();
      extras.remove();
    },
  };
}
