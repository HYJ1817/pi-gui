import { createPicker } from './ui/picker.js';
import { createSettingsRow } from './ui/primitives.js';
import { resourceEl as el } from './ui/resource-dom.js';
import { uiText as t } from './ui-language.js';

import { externalAgent, reviewerIds as targets, reviewerName } from './agent-model-list.js';
const references = ['skills', 'extensions', 'mcp', 'tools'];
const referenceList = text => text.split(/[,，\n]/u).map(item => item.trim()).filter(Boolean);
const isRef = id => /^[a-z0-9][a-z0-9._:@/+~-]{0,159}$/i.test(id) && !id.includes('..') && !id.includes('://');
const nameKey = text => text.trim().normalize('NFKC').toLowerCase();
// Reject obvious credentials before copying composer text. The host screens every saved field.
const sensitive = text => /(?:\b(?:bearer|basic)\s+\S+|(?:api[_-]?key|password|secret|token|authorization|cookie|credential)["']?\s*[:=]|\b(?:sk-|rk-|pk-|gh[pousr]_|github_pat_|xox[baprs]-|npm_)[\w-]{8,}|-----BEGIN .*KEY)/iu.test(text);
const option = (value, label) => ({ value, label });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let sequence = 0;

// Preserve the user's exact text (including incomplete numeric input) across refresh and localization.
function formOf(profile) {
  return {
    id: profile?.id ?? '', version: profile?.version, name: profile?.name ?? '',
    icon: profile?.icon ?? 'agent', duty: profile?.duty ?? '',
    agent: profile?.executor.agent ?? 'codex', model: profile?.executor.model ?? '',
    reasoning: profile?.reasoning ?? 'default', environment: profile?.environment ?? '',
    ...Object.fromEntries(references.map(key => [key, profile?.[key]?.join(', ') ?? ''])),
    delegates: [...(profile?.delegates ?? [])].sort(),
    maxTokens: String(profile?.budget?.maxTokens ?? ''), maxDurationMs: String(profile?.budget?.maxDurationMs ?? ''),
  };
}

function profileOf(draft) {
  const { id, version, agent, model, reasoning, delegates } = draft;
  const number = text => text.trim() ? Number(text) : null;
  return {
    id, ...(id && { version }), name: draft.name.trim(), icon: draft.icon.trim() || 'agent',
    duty: draft.duty.trim().replace(/\s*\r?\n\s*/gu, ' '), executor: { agent, model }, reasoning,
    ...Object.fromEntries(references.map(key => [key, referenceList(draft[key])])),
    delegates: [...delegates], environment: draft.environment.trim(),
    budget: { maxTokens: number(draft.maxTokens), maxDurationMs: number(draft.maxDurationMs) },
  };
}

function invalidField(draft, profiles) {
  const profile = profileOf(draft);
  if (!profile.name || profile.name.length > 64) return ['name', 'name'];
  if (profiles.some(p => p.id !== profile.id && nameKey(p.name) === nameKey(profile.name))) return ['name', 'duplicate'];
  if (!profile.duty || profile.duty.length > 220) return ['duty', 'duty'];
  if (sensitive(profile.duty)) return ['duty', 'sensitive_input'];
  if (profile.icon.length > 32) return ['icon', 'icon'];
  if (!targets.includes(draft.agent)) return ['agent', 'driver_unavailable'];
  for (const key of references) {
    const ids = profile[key];
    if (ids.length > 128 || new Set(ids).size !== ids.length || ids.some(id => !isRef(id))) return [key, 'refs'];
  }
  if (profile.environment && !isRef(profile.environment)) return ['environment', 'refs'];
  for (const [key, min, max] of [['maxTokens', 1, 1000000], ['maxDurationMs', 1000, 86400000]]) {
    const value = profile.budget[key];
    if (value != null && (!/^\d+$/.test(draft[key].trim()) || value < min || value > max)) return [key, key];
  }
}

function explanation(code) {
  switch (code) {
    case 'name': return t('请填写名称，最多 64 个字符。', 'Enter a name of up to 64 characters.');
    case 'duplicate': return t('名称已被使用，请换一个名称。', 'This name is taken. Choose another.');
    case 'duty': return t('请填写职责，最多 220 个字符。', 'Enter a duty of up to 220 characters.');
    case 'icon': return t('图标标识最多 32 个字符。', 'Use up to 32 characters for the icon ID.');
    case 'refs': return t('请检查引用标识，去掉重复项、空格和网址。', 'Check the IDs and remove duplicates, spaces and URLs.');
    case 'maxTokens': return t('请输入 1 至 1,000,000 的整数。', 'Enter a whole number from 1 to 1,000,000.');
    case 'maxDurationMs': return t('请输入 1,000 至 86,400,000 的整数。', 'Enter a whole number from 1,000 to 86,400,000.');
    case 'stale_workspace': case 'stale_parent': return t('当前项目或会话已变化，请重新打开。', 'Reopen the editor in the current project or session.');
    case 'conflict': case 'profile_changed': case 'not_found':
      return t('版本冲突，请重新检测并核对草稿。', 'Version conflict. Check again and review your draft.');
    case 'profile_cycle': return t('角色不能循环委派，请调整可委派角色。', 'Remove the cycle in the delegation list.');
    case 'invalid': case 'invalid_profile': return t('请检查必填项、长度和引用格式。', 'Check required fields, lengths and reference IDs.');
    case 'sensitive_input': case 'secret': return t('请移除可能的凭据或敏感内容。', 'Remove possible credentials or sensitive content.');
    case 'reference_unavailable': return t('引用不存在或暂不可用，请检查高级设置。', 'A reference is missing or unavailable. Check advanced settings.');
    case 'driver_unavailable': return t('当前执行器未接入委派。', 'This executor is not connected for delegation.');
    case 'model_unavailable': return t('当前模型不可用，请重新选择。', 'The model is unavailable. Choose another.');
    case 'qualification_required': return t('尚未取得委派资格。', 'Delegation is not qualified.');
    case 'login_required': return t('需要登录后重新检测。', 'Sign in and check again.');
    case 'not_installed': return t('未安装。', 'Not installed.');
    case 'permission_denied': return t('当前委派不支持所选权限或推理设置。', 'The current delegation cannot use these permissions or reasoning settings.');
    case 'budget_unknown': return t('当前执行器无法保证预算限制。', 'The executor cannot enforce these limits.');
    case 'storage': case 'privacy_unavailable': return t('无法安全访问角色配置，请检查存储后重试。', 'Check private storage access and try again.');
    case 'capacity': return t('角色配置已达上限。', 'Profile storage is full.');
    default: return '';
  }
}

export function mountAgentProfiles(container, { invoke, readDraft } = {}) {
  const root = el('section', 'ap-profiles-page');
  const prefix = 'ap-profiles-' + ++sequence;
  root.setAttribute('aria-labelledby', prefix + '-heading');
  container.append(root);
  let state, base = formOf(), draft = formOf(), advanced = false, disposed = false;
  let generation = 0, loading = false, writing = '', failed = false, pendingRefresh = false;
  let notice, confirmation, errorField;
  const pickers = [];
  const dirty = () => !same(draft, base);
  const selected = () => state?.profiles.find(item => item.id === draft.id);
  const stale = () => !!draft.id && (selected()?.version !== draft.version || !same(formOf(selected()), base));
  const field = key => root.querySelector('[data-field="' + key + '"]');
  const action = key => root.querySelector('[data-profile-action="' + key + '"]');
  const locked = () => disposed || !!writing || loading || !!confirmation;
  const clearPickers = () => { for (const picker of pickers.splice(0)) picker.destroy(); };
  function load(profile) {
    base = formOf(profile);
    draft = structuredClone(base);
    notice = errorField = confirmation = null;
  }
  function status() {
    const node = root.querySelector('.ap-profile-status');
    if (!node) return;
    const text = notice?.text() || '';
    node.hidden = !text;
    node.textContent = text;
    node.classList.toggle('ap-profile-error', !!notice?.error);
    node.setAttribute('role', notice?.error ? 'alert' : 'status');
  }
  function feedback(text, error = false, key = null) {
    notice = { text, error };
    errorField = key;
    status();
  }
  function changed() {
    if (errorField) {
      notice = null;
      field(errorField)?.removeAttribute('aria-invalid');
      field(errorField)?.removeAttribute('aria-describedby');
      errorField = null;
    }
    if (!notice?.error) { notice = null; status(); }
    action('reset').hidden = !dirty() && !stale();
    action('save').disabled = locked() || failed || stale() || !dirty();
  }
  function button(key, label, run, kind = 'ghost', disabled = false) {
    const b = el('button', 'btn tiny ' + kind, label);
    b.type = 'button';
    b.dataset.profileAction = key;
    b.disabled = disabled;
    b.onclick = () => { if (!disposed && !b.disabled && root.contains(b)) run(); };
    return b;
  }
  function row(label, control, detail = '') {
    return createSettingsRow({ label, control, detail, flat: true, divider: false });
  }
  function input(key, label, { multiline = false, numeric = false, detail } = {}) {
    const node = el(multiline ? 'textarea' : 'input', 'ds-input');
    node.dataset.field = key;
    node.setAttribute('aria-label', label);
    node.autocomplete = 'off';
    if (key === 'name' || key === 'duty') node.required = true;
    if (numeric) node.inputMode = 'numeric';
    if (multiline) node.rows = 3;
    node.value = draft[key];
    node.disabled = writing === 'remove' || !!confirmation;
    node.oninput = () => {
      if (node.disabled || !root.contains(node)) return;
      draft[key] = node.value;
      changed();
    };
    return row(label, node, detail);
  }
  function picker(key, label, value, options, select, disabled = false, fallbackLabel) {
    const control = createPicker({ document, field: key, label, value, options, fallbackLabel,
      tabBehavior: 'advance', disabled: disabled || locked(),
      onSelect(next) {
        if (locked() || !root.contains(control.element)) return false;
        select(next);
      } });
    pickers.push(control);
    return control;
  }

  function choose(profile, duty = '') {
    load(profile);
    if (duty) {
      draft.duty = duty;
      feedback(() => t('已生成草稿，请核对职责并填写名称后保存。', 'Review the draft duty and enter a name before saving.'));
    }
    render('name');
  }
  function request(kind, run) {
    if (locked()) return;
    if (kind !== 'remove' && !dirty()) return run();
    confirmation = { kind, run, previous: document.activeElement?.dataset.profileAction };
    render('cancel');
  }
  function cancel() {
    const previous = confirmation.previous;
    confirmation = null;
    render(previous || 'profile');
  }
  function fromInput() {
    let text;
    try { text = readDraft(); } catch { /* A detached composer has no input to copy. */ }
    if (typeof text !== 'string' || !text.trim()) {
      feedback(() => t('当前输入为空或不可用。', 'The current input is empty or unavailable.'), true);
      return;
    }
    const duty = text.trim().replace(/\s+/gu, ' ');
    if (sensitive(duty)) {
      feedback(() => explanation('sensitive_input'), true);
      return;
    }
    if (duty.length > 220) {
      feedback(() => t('请先将当前输入精简为 220 个字符以内的职责。', 'Shorten the current input to a duty of at most 220 characters.'), true);
      return;
    }
    choose(null, duty);
  }
  function renderHeader() {
    const title = el('h3', '', t('Agent 角色', 'Agent profiles'));
    title.id = prefix + '-heading';
    const tools = el('div', 'ap-profile-actions');
    const detect = button('detect', t('检测资格', 'Check eligibility'), () => refresh(), 'ghost', locked());
    detect.setAttribute('aria-busy', String(loading));
    tools.append(title, detect);
    root.append(tools);
    if (!state) return;
    const actions = el('div', 'ap-profile-actions');
    if (state.profiles.length) {
      const options = state.profiles.map(p => option(p.id, p.name + ' · v' + p.version));
      const pick = picker('profile', t('已保存角色', 'Saved profiles'), draft.id, options, id => {
        request('switch', () => choose(state.profiles.find(p => p.id === id)));
      }, false, draft.id ? base.name : t('新角色草稿', 'New profile draft'));
      actions.append(pick.element);
    } else root.append(el('p', 'ap-profile-note', t('还没有角色。', 'No saved profiles.')));
    actions.append(button('new', t('新建角色', 'New profile'), () => request('new', () => choose()), 'ghost', locked()));
    if (readDraft) actions.append(button('from-input', t('从当前输入生成草稿', 'Draft from current input'),
      () => request('from-input', fromInput), 'ghost', locked()));
    root.append(actions);
  }

  function renderExecutor() {
    const driver = id => state.drivers.find(item => item.id === id);
    const current = driver(draft.agent);
    const qualified = !loading && !failed && targets.includes(draft.agent) &&
      current?.status === 'qualified' && current.models?.length > 0;
    const models = qualified ? current.models : [];
    const agentLabel = t('执行器', 'Executor');
    const agents = targets.filter(id => !externalAgent(id) || driver(id)?.status === 'qualified' || id === draft.agent)
      .map(id => option(id, driver(id)?.name || reviewerName(id)));
    const executor = picker('agent', agentLabel, draft.agent, agents, agent => {
      draft.agent = agent;
      draft.model = '';
      notice = errorField = null;
      render('agent');
    }, false, t('选择执行器', 'Choose executor'));
    const reason = loading ? '' : failed ? t('资格读取失败。', 'Eligibility check failed.')
      : !targets.includes(draft.agent) ? explanation('driver_unavailable')
      : qualified ? t('已核实委派模型。执行前会再次核验。', 'Delegation models verified. Checked again before execution.')
      : explanation(current?.reason) || (current?.status === 'unavailable'
        ? t('当前不可用。', 'Currently unavailable.') : t('资格未知。', 'Eligibility unknown.'));
    root.append(row(agentLabel, executor.element, reason));
    const label = t('模型', 'Model');
    const options = [option('', t('暂不指定', 'Unspecified'))];
    for (const model of models) {
      const duplicate = models.some(item => item.id !== model.id && item.name === model.name);
      options.push(option(model.id, duplicate ? model.name + ' · ' + model.id : model.name || model.id));
    }
    const missing = draft.model && !models.some(item => item.id === draft.model);
    if (missing) options.push({ ...option(draft.model, draft.model + t('（不可用）', ' (unavailable)')), disabled: true });
    const model = picker('model', label, draft.model, options, value => {
      draft.model = value;
      render('model');
    }, !models.length && !draft.model);
    root.append(row(label, model.element, !draft.model || missing
      ? t('可保存角色，选择已核实的模型后才能委派。', 'You can save the profile. Delegation needs a verified model.') : ''));
    const levels = [
      ['default', '默认', 'Default'], ['off', '关闭', 'Off'], ['minimal', '极低', 'Minimal'],
      ['low', '低', 'Low'], ['medium', '中', 'Medium'], ['high', '高', 'High'], ['max', '最高', 'Max'],
    ];
    const reasoningLabel = t('推理', 'Reasoning');
    const thinking = picker('reasoning', reasoningLabel, draft.reasoning,
      levels.map(([value, zh, en]) => option(value, t(zh, en))), value => { draft.reasoning = value; changed(); });
    root.append(row(reasoningLabel, thinking.element));
    const issues = state.issues.filter(issue => issue.id === draft.id);
    if (issues.length) root.append(el('p', 'ap-profile-note ap-profile-error',
      t('已保存的角色暂不能委派。', 'The saved profile cannot be delegated to yet. ') +
      issues.map(issue => explanation(issue.code) || t('请重新检测资格。', 'Check eligibility again.')).join(' ')));
  }

  function renderAdvanced() {
    const details = el('details', 'ap-profile-advanced');
    details.open = advanced;
    details.ontoggle = () => { if (root.contains(details)) advanced = details.open; };
    details.append(el('summary', '', t('高级设置', 'Advanced settings')));
    if (draft.id) details.append(row(t('角色 ID', 'Profile ID'), el('code', '', draft.id)));
    details.append(input('icon', t('图标标识', 'Icon ID')),
      el('p', 'ap-profile-note', t('多个引用用逗号分隔。暂不支持的配置可以保存，委派时不会自动忽略限制。',
        'Separate IDs with commas. Unsupported settings can be saved. Delegation cannot bypass these limits.')),
      input('skills', t('技能引用', 'Skill IDs')), input('extensions', t('扩展引用', 'Extension IDs')),
      input('mcp', t('MCP 引用', 'MCP IDs')), input('tools', t('工具引用', 'Tool IDs')),
      input('environment', t('工作环境引用', 'Environment ID')));
    const list = el('div', 'ap-profile-delegates');
    const label = t('可委派角色', 'Delegation targets');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', label);
    const roles = new Map(state.profiles.filter(p => p.id !== draft.id && targets.includes(p.executor.agent))
      .map(p => [p.id, p.name]));
    for (const id of draft.delegates) if (!roles.has(id)) roles.set(id, t('不可用', 'Unavailable') + ' · ' + id);
    for (const [id, name] of roles) {
      const item = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.value = id;
      box.checked = draft.delegates.includes(id);
      box.disabled = !!confirmation || !!writing;
      box.onchange = () => {
        if (box.disabled || !root.contains(box)) return;
        draft.delegates = [...list.querySelectorAll('input:checked')].map(node => node.value).sort();
        changed();
      };
      item.append(box, el('span', '', name));
      list.append(item);
    }
    if (!roles.size) list.append(el('span', 'ap-profile-note', t('暂无其他角色', 'No other profiles')));
    details.append(row(label, list),
      input('maxTokens', t('Token 上限', 'Token limit'), { numeric: true }),
      input('maxDurationMs', t('最长时间（毫秒）', 'Time limit (ms)'), { numeric: true }));
    root.append(details);
  }

  function renderActions() {
    if (stale()) root.append(el('p', 'ap-profile-note ap-profile-error',
      t('角色版本已变化。草稿已保留，请核对后重置到最新版本。', 'The profile changed. Review your draft before resetting to the latest version.')));
    const controls = el('div', 'ap-profile-actions');
    const reset = button('reset', t('重置', 'Reset'), () => request('reset', () => choose(selected())), 'ghost', locked());
    reset.hidden = !dirty() && !stale();
    controls.append(button('save', t('保存角色', 'Save profile'), save, 'primary', locked() || failed || !dirty() || stale()), reset);
    if (draft.id) controls.append(button('remove', t('删除角色', 'Delete profile'), () => request('remove', () =>
      write('remove', { id: draft.id, version: draft.version })), 'danger ghost', locked() || failed || stale()));
    root.append(controls);
    if (confirmation) {
      const removing = confirmation.kind === 'remove';
      const prompt = el('div', 'ap-profile-actions');
      prompt.setAttribute('role', 'group');
      prompt.setAttribute('aria-labelledby', prefix + '-confirm');
      const message = el('span', 'ap-profile-note', removing
        ? t('确认删除角色「' + base.name + '」并舍弃此角色的草稿？', 'Delete “' + base.name + '” and discard its draft?')
        : t('舍弃当前草稿并继续？', 'Discard this draft and continue?'));
      message.id = prefix + '-confirm';
      prompt.append(message, button('cancel', t('取消', 'Cancel'), cancel), button('confirm',
        removing ? t('确认删除', 'Delete profile') : t('舍弃草稿', 'Discard draft'), () => {
          const { run } = confirmation;
          confirmation = null;
          run();
          if (root.contains(prompt)) render();
        }, 'danger'));
      root.append(prompt);
    }
  }
  function renderPreference() {
    const label = t('项目权限偏好', 'Project permission preference');
    const pref = picker('preference', label, state.preference, [
      option('ask', t('按需询问', 'Ask as needed')), option('full', t('偏好完全权限', 'Prefer full access')),
    ], preference => write('preference', { preference }), failed);
    root.append(row(label, pref.element, t('单独保存偏好，不授予权限。执行仍需通过项目授权和委派限制检查。',
      'Saved separately. Grants no access. Project permissions and delegation limits still apply.')));
    const other = state.drivers.filter(driver => driver.id !== 'claude-code' &&
      (!targets.includes(driver.id) || externalAgent(driver.id) && driver.status !== 'qualified'));
    if (other.length) {
      root.append(el('p', 'ap-profile-note', other.map(driver => driver.name || driver.id).join(t('、', ', ')) +
        t(' 仅供管理，不能用于委派。', ' are listed for management only and cannot receive delegations.')));
    }
  }

  function render(focus) {
    if (disposed) return;
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    const key = focus || active?.dataset?.field || active?.dataset?.profileAction;
    const range = active && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    clearPickers();
    root.replaceChildren();
    root.setAttribute('aria-busy', String(loading || !!writing));
    renderHeader();
    if (state) {
      root.append(input('name', t('名称', 'Name')), input('duty', t('职责', 'Duty'), { multiline: true }));
      renderExecutor();
      renderAdvanced();
      renderActions();
    }
    const message = el('div', 'ap-profile-note ap-profile-status');
    message.id = prefix + '-feedback';
    if (errorField) field(errorField).closest('.ds-settings-row').after(message);
    else if (failed) action('detect').parentNode.after(message);
    else root.append(message);
    status();
    if (errorField) {
      field(errorField).setAttribute('aria-invalid', 'true');
      field(errorField).setAttribute('aria-describedby', message.id);
    }
    if (state) renderPreference();
    if (key) {
      const next = field(key) || action(key);
      next?.focus();
      if (!focus && range && next?.setSelectionRange) next.setSelectionRange(...range);
    }
  }
  root.onkeydown = event => {
    if (event.key === 'Escape' && !event.isComposing && confirmation) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  async function refresh() {
    if (disposed) return;
    if (writing) { pendingRefresh = true; return; }
    const ticket = ++generation;
    loading = true;
    confirmation = null;
    render();
    try {
      const result = await invoke('read', {});
      if (disposed || ticket !== generation) return;
      if (!Number.isSafeInteger(result?.revision) || result.revision < (state?.revision ?? 0) ||
        !Array.isArray(result.profiles) || !Array.isArray(result.drivers) || !Array.isArray(result.issues)
        || !['ask', 'full'].includes(result.preference)) throw Error('unavailable');
      const first = !state;
      state = structuredClone(result);
      failed = false;
      notice = errorField = null;
      if (!dirty()) load(first || draft.id ? selected() ?? state.profiles[0] : null);
    } catch (error) {
      if (disposed || ticket !== generation) return;
      failed = true;
      feedback(() => t('角色配置读取失败。', 'Could not load profiles. ') +
        (explanation(error?.code || error?.message) || t('请重新检测。', 'Check again.')), true);
    } finally {
      if (!disposed && ticket === generation) { loading = false; render(); }
    }
  }
  function save() {
    const invalid = invalidField(draft, state.profiles);
    if (invalid) {
      const [key, code] = invalid;
      if (field(key)?.closest('details')) advanced = true;
      feedback(() => explanation(code), true, key);
      render(key);
      return;
    }
    void write('save', { profile: profileOf(draft) });
  }

  // One revision covers profiles and preference. Never replay a write after rebind,
  // and never promote a draft to a newer profile version on a background read.
  async function write(method, params) {
    if (locked() || failed || (method !== 'preference' && stale())) return;
    const ticket = ++generation;
    const { revision } = state;
    const sent = structuredClone(draft);
    writing = method;
    notice = errorField = null;
    render();
    try {
      const result = await invoke(method, { revision, ...params });
      if (disposed || ticket !== generation) return;
      if (result?.revision !== revision + 1) throw Error('conflict');
      if (method === 'preference') {
        if (result.preference !== params.preference) throw Error('conflict');
        state.preference = result.preference;
        feedback(() => t('项目偏好已保存，未更改授权。', 'Preference saved. Permissions unchanged.'));
      } else if (method === 'remove') {
        if (result.removed !== params.id) throw Error('conflict');
        state.profiles = state.profiles.filter(profile => profile.id !== params.id);
        state.issues = state.issues.filter(issue => issue.id !== params.id);
        load(state.profiles[0]);
        feedback(() => t('角色已删除。', 'Profile deleted.'));
      } else {
        const next = result.profile;
        if (!next?.id || !Array.isArray(result.issues) || next.version !== (sent.version ?? 0) + 1 ||
          (sent.id ? next.id !== sent.id : state.profiles.some(p => p.id === next.id))) throw Error('conflict');
        state.profiles = sent.id ? state.profiles.map(p => p.id === sent.id ? next : p) : [...state.profiles, next];
        state.issues = result.issues;
        if (same(draft, sent)) load(next);
        else {
          base = formOf(next);
          draft.id = next.id;
          draft.version = next.version;
        }
        feedback(dirty() ? () => t('已保存提交时的版本。新编辑仍在草稿中。', 'Saved. Later edits remain in your draft.')
          : () => t('角色已保存。', 'Profile saved.'));
      }
      state.revision = result.revision;
    } catch (error) {
      if (disposed || ticket !== generation) return;
      const code = error?.code || error?.message;
      feedback(() => (method === 'preference' ? t('偏好保存失败。', 'Could not save preference. ')
        : method === 'remove' ? t('角色删除失败。', 'Could not delete profile. ') : t('角色保存失败。', 'Could not save profile. ')) +
        (explanation(code) || t('请重新检测并核对结果。', 'Check again to verify the outcome.')), true);
    } finally {
      if (!disposed && ticket === generation) {
        writing = '';
        // A disabled trigger drops focus to body. Do not reclaim it from a later edit or another surface.
        const restore = document.activeElement === document.body && root.isConnected;
        render(restore ? (method === 'preference' ? 'preference' : method === 'remove' ? 'name' : undefined) : undefined);
        if (pendingRefresh) { pendingRefresh = false; void refresh(); }
      }
    }
  }
  const ready = refresh();
  return {
    ready, refresh, hasDraft: () => !disposed && dirty(), localize: () => render(),
    leave() { for (const picker of pickers) picker.close(); },
    rebind() {
      if (disposed) return;
      generation++;
      writing = '';
      pendingRefresh = false;
      return refresh();
    },
    dispose() {
      disposed = true;
      generation++;
      clearPickers();
      root.remove();
    },
  };
}
