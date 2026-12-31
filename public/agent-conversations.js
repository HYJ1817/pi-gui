import { createPicker } from './ui/picker.js';
import { uiText as t, onUiLanguageChange } from './ui-language.js';

const owners = new WeakMap();
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(id);
// Match the routes in lib/agent-versions.js by ID, never by display name.
const magpieProviders = new Map([
  ['workbuddy/deepseek-v4.1-flash', ['WorkBuddy', 'WorkBuddy']],
  ['raccoon/sn-deepseek-v4-1-flash-1214', ['小浣熊', 'Raccoon (小浣熊)']],
  ['grok/grok-4.7', ['Grok', 'Grok']],
]);
const validModel = id => typeof id === 'string' &&
  (/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) || magpieProviders.has(id));
const statuses = ['completed', 'failed', 'interrupted'];

function outgoingSummary(model, simulated, counts) {
  if (simulated) return t('仅发送至离线模拟端，不消耗真实额度。模型 ',
    'Offline simulation only. No real quota used. Model ') + model + ' · ' + counts;
  const route = magpieProviders.get(model);
  if (!route) return t('将以下内容发给 OpenAI 的 Codex，使用模型 ', 'Send the content below to OpenAI Codex using ') +
    model + t('。会消耗账号额度，可能产生费用。', '. Uses account quota and may incur charges. ') + counts;
  const provider = t(...route);
  return [
    t(`Codex 经本地 Magpie 将请求发送给 ${provider}，消耗 ${provider} 额度，可能产生费用。`,
      `Codex sends this request via local Magpie to ${provider}. It uses that provider’s quota and may incur charges.`),
    t('外发内容包括该独立会话的上下文、当前问题和附加材料。',
      'This sends the context of this independent chat, your current question and any attached material.'),
    t('此模式仅允许所选文本，不发送项目其他文件，不能写入文件或调用工具。',
      'Only selected text is allowed. No other project files are sent. Codex cannot write files or call tools.'),
    model + ' · ' + counts,
  ].join('\n');
}

function explain(code) {
  const labels = {
    not_installed: ['未找到 Codex。', 'Codex is not installed.'],
    unsupported_platform: ['当前平台不支持此连接。', 'Unsupported platform.'],
    login_required: ['请先在专用配置中独立登录 Codex。', 'Sign in to the dedicated Codex profile first.'],
    qualification_required: ['主机未授权独立对话。使用 Magpie 需由主机显式开启，仍可查看历史。',
      'Chat is not authorized. The host must explicitly enable Magpie. History remains available.'],
    unavailable: ['暂时无法连接 Codex，请重新检测。', 'Codex is unavailable. Check again.'],
    dedicated_profile_missing: ['主机尚未启用 Magpie。可编辑草稿或查看历史。', 'Magpie is not enabled on this host. You can draft messages or read history.'],
    invalid_configuration: ['Magpie 配置无效，请核对项目目录和 Codex 配置文件。', 'Invalid Magpie configuration. Check the project directory and Codex configuration file.'],
    storage_unverified: ['无法核实 Magpie 存储目录的安全性，已停用发送。', 'Magpie storage could not be verified. Sending is disabled.'],
    version_mismatch: ['Codex 版本不兼容。', 'Incompatible Codex version.'],
    model_unavailable: ['此模型已不可用，请重新检测。', 'Model unavailable. Check again.'],
    profile_changed: ['配置已变更，请重新检测。原对话只能在原配置下继续。', 'Profile changed. Check again. Resuming requires the original profile.'],
    history_mismatch: ['原生历史与本地记录不一致，已停止续聊。', 'Native history differs from this record. Cannot resume.'],
    conflict: ['会话已更新，请刷新后核对。', 'Conversation changed. Refresh and review.'],
    stale_workspace: ['项目已切换，请重新打开对话。', 'Workspace changed. Reopen conversations.'],
    cleanup_pending: ['进程清理尚未确认。', 'Process cleanup is unconfirmed.'],
    input_limit: ['消息和材料过长，请缩短后再试。', 'Shorten the message or attachments.'],
    material_changed: ['材料已变化，请重新核对。', 'Material changed. Review it again.'],
    invalid_material: ['无法核对材料，请重新选择。', 'Cannot verify the material. Select it again.'],
    unknown: ['发送结果未知，请先核对历史，避免重复计费。', 'Delivery is uncertain. Check history before sending again.'],
    storage: ['无法验证对话记录，已停止读写。', 'Cannot verify conversation storage.'],
    privacy_unavailable: ['无法验证存储权限。', 'Cannot verify storage permissions.'],
    capacity: ['对话存储已达到上限。', 'Conversation storage is full.'],
    native_rejected: ['Codex 拒绝了本次请求，未接收消息。草稿已保留，可编辑后重新核对发送。',
      'Codex rejected this request and did not accept the message. Edit the saved draft and review it before sending again.'],
    cleanup_unverified: ['无法核实原进程是否已退出。此记录只读，请人工确认原进程已退出后另开对话。',
      'The original process exit cannot be verified. This record is read-only. Manually confirm the process has exited before starting a new chat.'],
    stopped: ['已在发送前中断，草稿已保留。', 'Stopped before sending. Draft kept.'],
    sensitive_input: ['消息可能含有敏感信息，已阻止发送。', 'Potentially sensitive message blocked.'],
    material_incomplete: ['材料不完整，请重新选择。', 'Incomplete material. Select it again.'],
    read: ['历史读取失败，请刷新。', 'Could not read history. Refresh to retry.'],
    failed: ['操作失败，已保留草稿。', 'Action failed. Draft kept.'],
  };
  return t(...(Object.hasOwn(labels, code) ? labels[code] : labels.failed));
}

function check(value, code = 'read') {
  if (!value) throw Error(code);
}

function rowValid(row) {
  return validId(row?.id) && validModel(row.model) && typeof row.title === 'string' &&
    Number.isSafeInteger(row.revision) && row.revision >= 0 && typeof row.cleanupPending === 'boolean' &&
    ['running', 'idle', 'unknown'].includes(row.status);
}

function detail(value, id) {
  check(rowValid(value) && (!id || value.id === id) && Array.isArray(value.turns) &&
    value.turns.every(turn => typeof turn?.prompt === 'string' && typeof turn.text === 'string' &&
      statuses.includes(turn.status) && typeof turn.turnId === 'string'));
  check(value.status === 'running' ? validId(value.live?.commandId) && typeof value.live.text === 'string' : !value.live);
  return value;
}

function snapshot(material) {
  const value = material?.();
  if (value === null || material == null) return null;
  check(value && typeof value.text === 'string' && typeof value.digest === 'string' && value.digest &&
    typeof value.truncated === 'boolean', 'invalid_material');
  const count = n => {
    if (Array.isArray(n)) return n.length;
    check(Number.isSafeInteger(n) && n >= 0, 'invalid_material');
    return n;
  };
  return { text: value.text, digest: value.digest, included: count(value.included),
    excluded: count(value.excluded), truncated: value.truncated };
}

// A mount owns exactly one workspace generation. The host must bind invoke to
// that generation and dispose on departure. No drafts or profile data go to storage.
export function mountConversations(container, { invoke, material = null, onProfile, chat = false, onHistory } = {}) {
  owners.get(container)?.dispose();
  const doc = container.ownerDocument;
  function el(tag, className = '', text = '') {
    const node = doc.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }
  function button(name, action, variant = 'ghost tiny') {
    const b = el('button', 'btn ' + variant);
    b.type = 'button';
    b.dataset.conversation = name;
    b.addEventListener('click', () => { if (alive() && !b.disabled && !b.hidden) action(); });
    return b;
  }
  const root = el('section', 'agent-conversations');
  const header = el('div', 'ac-row');
  const title = el('h3', 'ac-title');
  const refresh = button('refresh', () => load(selected));
  const create = button('new', () => select('', true), 'tiny');
  const cancel = button('cancel', () => select(back || null));
  const profileRow = el('div', 'ac-row');
  const probe = button('probe', detect, 'tiny');
  const capability = el('div', 'ac-hint');
  const setup = el('details', 'ac-setup ac-hint');
  const setupLabel = el('summary');
  const setupText = el('div');
  setup.append(setupLabel, setupText);
  const error = el('div', 'ac-error');
  const transcript = el('div', 'ac-log');
  const history = el('div', 'ac-stack');
  const live = el('div', 'ac-message');
  const status = el('div', 'ac-hint');
  const editor = el('div', 'ac-stack');
  const input = el('textarea', 'ds-input ac-prompt');
  const actions = el('div', 'ac-row');
  const review = button('review', preview, 'primary');
  const stop = button('interrupt', interrupt);
  const cleanup = button('cleanup', release, 'tiny');
  const confirmation = el('div', 'ac-stack');
  const summary = el('div', 'ac-hint ac-summary');
  const contents = el('div', 'ac-preview');
  const send = button('confirm', submit, 'primary');
  const edit = button('edit', () => { invalidate(); paint(); input.focus(); });
  const acknowledge = button('acknowledge', () => {
    returned.delete(selected);
    paint();
    input.focus();
  });
  const confirmActions = el('div', 'ac-row');
  const nav = el('div', 'ac-nav');
  const modelSlot = el('div', 'ac-model');
  const drafts = new Map();
  const returned = new Map();
  const alive = () => !disposed && owners.get(container) === api && root.parentNode === container;
  let disposed = false, selected = chat ? '' : null, back = null, items = null, view = null;
  let loading = false, detecting = false, available = false, models = [], reason = '', draftModel = '';
  let epoch = 0, readVersion = 0, job = null, timer, pendingAction = null;
  let simulated = false, navKey = '', modelKey = '';
  let reviewState = null, issue = '', dataError = '', historyPicker, modelPicker, painted, shownTurns = 20;
  const model = () => selected === '' ? draftModel : view?.model;
  const target = () => selected !== null && (selected === '' || view?.id === selected);
  const currentJob = () => job && selected === job.key;
  const permitted = () => available && models.some(m => m.id === model()) &&
    (!view?.driverScope || (view.driverScope === 'simulation') === simulated);
  const blocked = () => !target() || detecting || loading || !permitted() || !!job ||
    !!pendingAction || !!dataError || !!returned.get(selected)?.unknown ||
    (selected !== '' && (view.status !== 'idle' || view.cleanupPending));
  const invalidate = () => { reviewState = null; contents.replaceChildren(); };
  const report = code => { issue = code; paint(); };
  const stamp = () => ({ epoch, selected, version: ++readVersion });
  const active = ref => alive() && ref.epoch === epoch && ref.selected === selected && ref.version === readVersion;
  const jobId = () => view?.live?.commandId;
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  input.rows = 3;
  input.maxLength = 32000;
  input.autocomplete = 'off';
  input.dataset.conversation = 'prompt';
  input.addEventListener('input', () => {
    if (!alive() || !target()) return;
    const previous = returned.get(selected);
    if (previous?.issue === 'native_rejected' || previous?.sendError) returned.delete(selected);
    if (previous?.editable) previous.unknown = !input.value.trim() || input.value === previous.prompt;
    drafts.set(selected, input.value);
    invalidate();
    paint();
  });
  transcript.tabIndex = 0;
  transcript.append(history, live);
  capability.setAttribute('role', 'status');
  status.setAttribute('role', 'status');
  error.setAttribute('role', 'alert');
  title.hidden = chat;
  header.append(title, refresh, create, cancel);
  profileRow.append(probe, modelSlot);
  actions.append(stop, cleanup, acknowledge, review);
  editor.append(input, actions);
  contents.tabIndex = 0;
  confirmActions.append(edit, send);
  confirmation.append(summary, contents, confirmActions);
  if (chat) header.prepend(nav);
  root.append(header, ...(chat ? [] : [nav]), transcript, status, error, profileRow, capability, setup, editor, confirmation);
  container.replaceChildren(root);

  function pickerOptions() {
    const options = (items ?? []).map(row => {
      const state = row.cleanupPending && row.cleanupRetryable !== true ? t('只读 · 退出未核实', 'Read-only · Exit unverified') :
        row.cleanupPending ? t('待清理', 'Cleanup pending') :
        row.status === 'running' ? t('进行中', 'Running') : row.status === 'unknown' ? t('结果未知', 'Unknown') : '';
      const origin = row.driverScope === 'simulation' && t('离线模拟', 'Offline simulation');
      return { value: row.id, label: [state, origin, row.title, row.model].filter(Boolean).join(' · ') };
    });
    if (selected === '' || drafts.get('') || job?.key === '') {
      options.unshift({ value: '', label: job?.key === '' ? t('正在发送新对话', 'Sending new chat') : t('新草稿', 'New draft') });
    }
    const next = JSON.stringify([selected, options]);
    if (navKey === next) return;
    navKey = next;
    onHistory?.(options, selected);
    historyPicker.setOptions(options, { value: selected ?? '--', disabled: !options.length });
  }

  function localize() {
    invalidate();
    navKey = modelKey = '';
    historyPicker?.destroy();
    modelPicker?.destroy();
    historyPicker = createPicker({
      document: doc, className: 'ac-picker', label: t('Codex 历史', 'Codex history'), fallbackLabel: t('选择历史对话', 'Select a conversation'),
      field: 'codex-history', align: 'start', tabBehavior: 'advance', onSelect: id => select(id),
    });
    modelPicker = createPicker({
      document: doc, className: 'ac-picker', label: t('Codex 模型', 'Codex model'), fallbackLabel: t('选择模型', 'Choose model'),
      field: 'codex-model', align: 'start', tabBehavior: 'advance',
      onSelect(id) {
        if (!alive() || selected !== '' || detecting || !available || currentJob()) return false;
        draftModel = id;
        invalidate();
        paint();
      },
    });
    nav.append(historyPicker.element);
    modelSlot.append(modelPicker.element);
    setupLabel.textContent = t('如何启用 Magpie', 'How to enable Magpie');
    setupText.textContent = t(
      '默认读取本机 Codex 配置中的 Magpie。如需同时限定项目和配置，可将 PI_GUI_REVIEW_PROJECT 设为项目绝对路径，PI_GUI_CODEX_CONFIG 设为配置文件绝对路径。修改后重启主机。',
      'Magpie is read from your local Codex configuration. Optionally restrict projects via PI_GUI_REVIEW_PROJECT or set PI_GUI_CODEX_CONFIG for a custom path. Restart after edits.');
    refresh.textContent = t('刷新', 'Refresh');
    title.textContent = t('独立 Codex 对话', 'Independent Codex chat');
    cancel.textContent = t('收起草稿', 'Hide draft');
    stop.textContent = t('中断本轮', 'Interrupt turn');
    cleanup.textContent = t('重试清理', 'Retry cleanup');
    acknowledge.textContent = t('已核对历史，继续编辑', 'History checked, keep editing');
    review.textContent = t('核对发送', 'Review request');
    edit.textContent = t('返回编辑', 'Back to edit');
    send.textContent = t('确认外发并使用额度', 'Send and use quota');
    input.placeholder = t('给 Codex 的消息', 'Message Codex');
    input.setAttribute('aria-label', input.placeholder);
    transcript.setAttribute('aria-label', t('Codex 对话记录', 'Codex conversation'));
    contents.setAttribute('aria-label', t('本次外发内容', 'Outgoing content'));
    painted = null;
    pickerOptions();
    updateModels();
    paint();
  }

  function updateModels() {
    const choices = models.map(m => ({ value: m.id, label: m.name || m.id, title: m.id }));
    if (model() && !models.some(m => m.id === model())) choices.unshift({ value: model(), label: model(), disabled: true });
    const next = JSON.stringify([model(), choices]);
    if (modelKey === next) return;
    modelKey = next;
    modelPicker.setOptions(choices, { value: model() || '' });
  }

  function timeline() {
    const turns = view?.turns || [];
    const key = [selected, view?.revision, shownTurns, !!view?.live, !!items, !!dataError, !!loading && !view].join('/');
    const follow = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 8;
    if (painted !== key) {
      const first = painted === null;
      painted = key;
      history.replaceChildren();
      if (turns.length > shownTurns) {
        const more = button('more', () => {
          const height = transcript.scrollHeight, top = transcript.scrollTop;
          shownTurns += 20;
          timeline();
          transcript.scrollTop = top + transcript.scrollHeight - height;
          transcript.focus({ preventScroll: true });
        });
        more.textContent = t('查看更早消息', 'Earlier messages') + ' · ' + (turns.length - shownTurns);
        history.append(more);
      }
      for (const turn of turns.slice(-shownTurns)) {
        const label = turn.status === 'failed' ? t('失败', 'Failed') :
          turn.status === 'interrupted' ? t('已中断', 'Interrupted') : t('已完成', 'Completed');
        const info = ['Codex', view.driverScope === 'simulation' && t('离线模拟', 'Offline simulation'), label, turn.materialDigest && t('含材料', 'With material'),
          turn.denied > 0 && t('已拒绝 ', 'Denied ') + turn.denied].filter(Boolean).join(' · ');
        history.append(el('div', 'ac-message ac-user', turn.prompt), el('div', 'ac-hint', info),
          el('div', 'ac-message', turn.text));
      }
      if (!turns.length && !view?.live) {
        const empty = loading ? t('读取中…', 'Loading…') : dataError ? '' :
          selected === '' ? t('输入消息后，可在发送前核对外发内容。', 'Review what leaves this workspace before sending.') :
          view ? t('暂无已保存的消息', 'No saved messages') :
          items?.length ? t('选择一段历史，或开始新对话。', 'Choose a conversation or start a new one.') :
          t('暂无 Codex 对话', 'No Codex conversations yet');
        history.append(el('div', 'ac-empty', empty));
      }
      if (first) transcript.scrollTop = transcript.scrollHeight;
    }
    const text = view?.live?.text || '';
    live.hidden = !text;
    if (text !== live.textContent) {
      if (live.firstChild && text.startsWith(live.textContent)) live.firstChild.appendData(text.slice(live.textContent.length));
      else live.textContent = text;
    }
    if (follow) transcript.scrollTop = transcript.scrollHeight;
  }

  function paint() {
    if (!alive()) return;
    const editing = target() && !reviewState;
    const running = view?.status === 'running';
    const saved = returned.get(selected);
    const pending = currentJob() || !!(selected && job?.id === selected);
    const locked = !!pendingAction;
    const modelMissing = available && model() && !permitted();
    const unknown = view?.status === 'unknown' || saved?.unknown;
    const cleanupLost = view?.cleanupPending && view.cleanupRetryable !== true;
    const statusText = [];
    if (unknown) statusText.push(explain('unknown'));
    if (view?.cleanupPending) statusText.push(explain(cleanupLost ? 'cleanup_unverified' : 'cleanup_pending'));
    if (running || pending) {
      statusText.push(pendingAction === 'interrupt' || (jobId() && saved?.stopping === jobId())
        ? t('正在等待中断结果…', 'Waiting for the stop result…')
        : running ? t('Codex 正在回复…', 'Codex is responding…') : t('正在等待发送回执…', 'Waiting for receipt…'));
      if (view?.live?.denied > 0) statusText.push(t('已拒绝越权请求 ', 'Requests denied ') + view.live.denied);
    } else if (job) statusText.push(t('另一段对话正在发送。', 'Another message is in flight.'));
    if (loading) statusText.push(t('正在读取历史…', 'Reading history…'));
    setText(status, statusText.join(' · '));
    const refusal = view?.sendError === 'native_rejected' && !saved && !drafts.has(selected)
      ? t('Codex 拒绝了上次请求，未接收消息。', 'Codex rejected the last request and did not accept the message.') : '';
    const messages = [dataError, issue, saved?.issue === 'unknown' ? '' : saved?.issue].filter(Boolean).map(explain);
    setText(error, [...new Set([...messages, refusal].filter(Boolean))].join(' '));
    error.hidden = !error.textContent;
    status.hidden = !status.textContent;
    if (loading || detecting) root.setAttribute('aria-busy', 'true');
    else root.removeAttribute('aria-busy');
    refresh.disabled = loading;
    create.hidden = selected === '';
    setText(create, drafts.get('') ? t('返回草稿', 'Resume draft') : t('新对话', 'New chat'));
    cancel.hidden = chat || selected !== '' || pending;
    setText(probe, detecting ? t('检测中…', 'Checking…') :
      available ? t('重新检测', 'Check again') : t('检测 Codex', 'Check Codex'));
    probe.disabled = detecting || !!job || !!reviewState;
    const badge = available && simulated ? t('离线模拟 · ', 'Offline simulation · ') :
      available && models.some(m => magpieProviders.has(m.id)) ? 'Magpie · ' : '';
    setText(capability, badge + (detecting ? t('正在检查专用配置和模型…', 'Checking profile and models…') :
      reason ? explain(reason) : modelMissing ? explain(view?.driverScope &&
        (view.driverScope === 'simulation') !== simulated ? 'profile_changed' : 'model_unavailable') :
      !available ? t('检测会启动本机 Codex。查看历史无需检测。',
        'Checking starts local Codex. History works offline.') :
      selected && model() ? t('此对话固定使用 ', 'Using the original model ') + model() :
      t('可用模型 ', 'Available models ') + models.length));
    setup.hidden = detecting || !['dedicated_profile_missing', 'invalid_configuration'].includes(reason);
    if (setup.hidden) setup.open = false;
    modelSlot.hidden = !target();
    modelPicker.setDisabled(selected !== '' || !available || detecting || pending || !!reviewState);
    editor.hidden = !editing || !!cleanupLost && !input.value;
    input.readOnly = !!pending || !!cleanupLost || !!view?.unbound;
    stop.hidden = !running || !!cleanupLost;
    stop.disabled = locked || !jobId() || saved?.stopping === jobId();
    cleanup.hidden = !view?.cleanupPending || cleanupLost;
    cleanup.disabled = cleanup.hidden || locked || pending || loading || !!dataError;
    acknowledge.hidden = !!cleanupLost || !saved?.unknown || !!dataError || loading || running || view?.status === 'unknown';
    review.hidden = running || !!view?.cleanupPending || !!unknown;
    review.disabled = blocked() || !input.value.trim();
    confirmation.hidden = !reviewState;
    send.disabled = !reviewState || blocked();
    timeline();
  }

  function schedule() {
    clearTimeout(timer);
    if (!alive() || loading || (!currentJob() && view?.status !== 'running')) return;
    timer = setTimeout(() => load(selected, true), 450);
  }

  function update(row) {
    if (row && view?.id !== row.id) painted = null;
    view = row;
    if (row) {
      const { turns, live, ...info } = row;
      const index = items.findIndex(item => item.id === row.id);
      if (index < 0) items.unshift(info);
      else items[index] = info;
    }
    pickerOptions();
    updateModels();
  }

  async function load(key, poll = false) {
    if (!alive() || key !== selected) return;
    clearTimeout(timer);
    const ref = stamp();
    const sending = currentJob() ? job : null;
    if (!poll) {
      invalidate();
      loading = true;
      paint();
    }
    try {
      let row = null;
      if (!poll || !key) {
        const result = await invoke('read', {});
        if (!active(ref)) return;
        check(Array.isArray(result?.items) && result.items.every(rowValid) &&
          new Set(result.items.map(item => item.id)).size === result.items.length);
        items = result.items;
      }
      if (key) {
        row = detail(await invoke('read', { id: key }), key);
        if (!active(ref)) return;
      } else if (sending) {
        // First submit allocates its native record on the server. Only the
        // command receipt can associate it with this unsaved draft.
        for (const candidate of items.filter(i => i.status === 'running' && (!i.commandId || i.commandId === sending.commandId))) {
          const found = detail(await invoke('read', { id: candidate.id }), candidate.id);
          if (!active(ref) || sending !== job) return;
          if (found.live?.commandId === sending.commandId) {
            sending.id = candidate.id;
            row = found;
            break;
          }
        }
      }
      if (!active(ref)) return;
      if (row && view?.id === row.id) check(row.revision >= view.revision);
      if (key && sending && row?.live) check(row.live.commandId === sending.commandId);
      // While detached we cannot read with another conversation's owner.
      // On return, reconcile only an unchanged draft and its exact receipt.
      const saved = returned.get(key);
      if (!sending && saved?.unknown && saved.commandId && drafts.get(key) === saved.prompt) {
        const id = key || items.find(item => item.commandId === saved.commandId)?.id;
        const found = row || (id && detail(await invoke('read', { id }), id));
        if (!active(ref)) return;
        if (returned.get(key) === saved && drafts.get(key) === saved.prompt &&
          found?.commandId === saved.commandId && found.model === saved.model && found.status === 'idle' &&
          found.revision === saved.revision + 1 && found.turns.at(-1)?.prompt === saved.prompt &&
          found.turns.at(-1).status === 'completed') {
          returned.delete(key);
          drafts.delete(key);
          selected = found.id;
          input.value = drafts.get(selected) || '';
          dataError = issue = '';
          loading = false;
          update(found);
          paint();
          return;
        }
      }
      dataError = '';
      update(row);
    } catch (err) {
      if (active(ref)) dataError = ['storage', 'privacy_unavailable', 'stale_workspace'].includes(err.message)
        ? err.message : 'read';
    } finally {
      if (active(ref)) {
        loading = false;
        paint();
        schedule();
      }
    }
  }

  function select(id, focus = false) {
    if (!alive() || id === selected) return;
    if (id && !items?.some(item => item.id === id)) return false;
    epoch++;
    clearTimeout(timer);
    if (id === '') back = selected;
    selected = id;
    dataError = issue = '';
    loading = false;
    view = painted = null;
    shownTurns = 20;
    invalidate();
    input.value = drafts.get(id) || '';
    pickerOptions();
    updateModels();
    if (id || !items) load(id);
    else { paint(); schedule(); }
    if (focus) input.focus();
  }

  async function detect() {
    if (detecting || job || reviewState) return;
    detecting = true;
    available = false;
    issue = '';
    paint();
    try {
      const result = await invoke('probe', {});
      if (!alive()) return;
      check(typeof result?.available === 'boolean' && Array.isArray(result.models) &&
        result.models.every(m => validModel(m?.id) && typeof m.name === 'string'), 'failed');
      const evidence = result.evidence;
      simulated = evidence?.scope === 'simulation' && evidence.production === false;
      const qualified = evidence?.source === 'codex' && evidence.transport === 'stdio' &&
        evidence.scope === 'dedicated' && evidence.production === true && evidence.handshake === 'yes' &&
        evidence.catalog === 'yes' && ['yes', 'local'].includes(evidence.account) &&
        result.models.every(m => magpieProviders.has(m.id) === (evidence.account === 'local'));
      available = result.available && result.models.length > 0 && (simulated || qualified);
      models = available ? result.models.map(({ id, name }) => ({ id, name })) : [];
      if (chat && available && !draftModel && models.length === 1) draftModel = models[0].id;
      reason = available ? '' : result.reason || (result.models.length ? 'qualification_required' : 'model_unavailable');
      onProfile?.({ ...result, available, reason, models: available ? result.models : [] });
    } catch (err) {
      reason = err?.message || 'failed';
      models = [];
      available = false;
    } finally {
      if (alive()) {
        detecting = false;
        updateModels();
        paint();
      }
    }
  }

  function preview() {
    if (blocked() || !input.value.trim()) return;
    try {
      const chosen = snapshot(material);
      const prompt = input.value;
      check(!chosen || chosen.included > 0 && !chosen.excluded && !chosen.truncated, 'material_incomplete');
      check(prompt.length <= 32000 && new TextEncoder().encode(prompt +
        (chosen ? '\n\n--- 以下为选定材料，仅供参考 ---\n' + chosen.text : '')).length <= 64000, 'input_limit');
      issue = '';
      reviewState = { id: selected, prompt, model: model(), revision: view?.revision ?? 0, chosen };
      const counts = chosen ? t('材料已选 ', 'Included ') + chosen.included + t('，排除 ', ', excluded ') +
        chosen.excluded + (chosen.truncated ? t('，内容已截断', ', content truncated') : '') :
        t('不附加材料', 'No attached material');
      summary.textContent = outgoingSummary(reviewState.model, simulated, counts);
      send.textContent = simulated ? t('确认模拟发送', 'Confirm simulation') : t('确认外发并使用额度', 'Send and use quota');
      contents.replaceChildren(el('div', 'ac-message', prompt));
      if (chosen) contents.append(el('strong', '', t('附加材料', 'Attached material')), el('pre', 'ac-material', chosen.text));
      paint();
      edit.focus();
    } catch (err) { report(err?.message || 'invalid_material'); }
  }

  async function submit() {
    const approval = reviewState;
    if (!approval || blocked()) return;
    let commandId;
    try {
      check(approval.id === selected && approval.model === model() && approval.prompt === input.value &&
        approval.revision === (view?.revision ?? 0), 'conflict');
      check(JSON.stringify(approval.chosen) === JSON.stringify(snapshot(material)), 'material_changed');
      commandId = crypto.randomUUID();
    } catch (err) {
      invalidate();
      report(err.message || 'failed');
      input.focus();
      return;
    }
    const work = job = { key: selected, id: selected || null, commandId };
    const { prompt, revision, model: chosenModel } = approval;
    returned.delete(selected);
    pickerOptions();
    issue = '';
    invalidate();
    paint();
    input.focus();
    schedule();
    let row, failure;
    try {
      const result = await invoke('submit', { commandId, ...(work.id ? { id: work.id } : {}),
        revision, model: chosenModel, prompt, confirm: true });
      if (!alive()) return;
      row = detail(result, work.id);
      check((!row.commandId || row.commandId === commandId) && row.model === chosenModel && row.revision === revision + 1 &&
        row.turns.at(-1)?.prompt === prompt && row.status === 'idle', 'unknown');
    } catch (err) {
      row = null;
      failure = err?.message || 'unknown';
      // A failed POST may have committed. Never resubmit automatically. Only
      // an exact server command receipt can associate the new history entry.
      if (alive() && ['cleanup_pending', 'unknown', 'unavailable', 'stale_workspace', 'superseded'].includes(failure)) {
        try {
          let id = work.id;
          if (!id) {
            const list = await invoke('read', {});
            if (!alive()) return;
            id = list.items.find(item => rowValid(item) && item.commandId === commandId)?.id;
          }
          if (id) {
            const saved = detail(await invoke('read', { id }), id);
            if (saved.commandId === commandId && saved.model === chosenModel &&
              (saved.status === 'unknown' || saved.cleanupPending ||
                saved.revision === revision + 1 && saved.turns.at(-1)?.prompt === prompt)) row = saved;
          }
        } catch { /* Keep the draft and original uncertainty. */ }
      }
    }
    if (!alive() || job !== work) return;
    job = null;
    const dest = row?.id ?? work.key;
    if (row?.status === 'idle' && row.revision === revision + 1 &&
      row.turns.at(-1)?.prompt === prompt && row.turns.at(-1).status === 'completed') {
      if (drafts.get(work.key) === prompt) drafts.delete(work.key);
      returned.delete(work.key);
    } else {
      // A failed preflight can leave a cleanup handle but no native chat.
      // Its transient row must never own the new-chat draft.
      if (row && !row.unbound && dest !== work.key) {
        drafts.set(dest, prompt);
        drafts.delete(work.key);
      }
      const uncertain = !row && !['native_rejected', 'input_limit', 'conflict', 'model_unavailable', 'qualification_required',
        'history_mismatch', 'invalid_material', 'profile_changed', 'stopped', 'material_incomplete',
        'material_changed', 'sensitive_input', 'login_required', 'not_installed', 'unsupported_platform', 'version_mismatch'].includes(failure);
      const message = row?.sendError || (row?.status === 'unknown' || row?.cleanupPending ? '' :
        ['cleanup_pending', 'capacity', 'storage', 'privacy_unavailable', 'stale_workspace'].includes(failure) ? failure :
        uncertain ? 'unknown' : failure || (row.turns.at(-1)?.status === 'failed' ? 'failed' : ''));
      returned.set(dest, { issue: message, sendError: row?.sendError, unknown: uncertain, editable: failure === 'unavailable',
        prompt, commandId, model: chosenModel, revision });
    }
    if (selected === work.key) {
      readVersion++;
      loading = false;
      if (row) {
        selected = row.id;
        issue = '';
        input.value = drafts.get(row.unbound ? '' : selected) || '';
        dataError = '';
        update(row);
        paint();
      } else {
        paint();
        load(selected);
      }
    } else {
      // Preserve the current view's identity, focus, text and scroll.
      if (row) {
        items = [row, ...items.filter(item => item.id !== row.id)];
        pickerOptions();
      }
      paint();
      if (selected === row?.id) load(selected);
    }
  }

  async function action(name, params) {
    if (pendingAction || !view || view.id !== params.id) return;
    const generation = epoch;
    pendingAction = name;
    issue = '';
    paint();
    try {
      const result = await invoke(name, params);
      if (!alive() || generation !== epoch) return;
      check(name === 'cleanup' ? result?.released === true : result?.requested === true, 'failed');
      if (name === 'cleanup' && view?.id === params.id && view.unbound) {
        items = items.filter(item => item.id !== params.id);
        returned.delete(params.id);
        select('', true);
        back = null;
        return;
      }
      if (name === 'interrupt' && jobId() === params.commandId) {
        returned.set(selected, { ...returned.get(selected), stopping: params.commandId });
      }
    } catch (err) {
      if (alive() && generation === epoch) issue = err?.message || 'failed';
    } finally {
      pendingAction = null;
      if (alive()) {
        paint();
        if (generation === epoch) load(selected, true);
      }
    }
  }

  function interrupt() {
    if (view?.status === 'running' && jobId()) action('interrupt', { id: view.id, commandId: jobId() });
  }
  function release() {
    if (view?.cleanupPending && view.cleanupRetryable === true) action('cleanup', { id: view.id });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    unsubscribe();
    historyPicker.destroy();
    modelPicker.destroy();
    drafts.clear();
    returned.clear();
    invalidate();
    input.value = '';
    root.remove();
    if (owners.get(container) === api) owners.delete(container);
  }
  const api = {
    dispose, ready: null, selectChat: id => select(id, true), refresh: () => load(selected),
    hasDraft: () => [...drafts.values()].some(Boolean),
    materialChanged() {
      if (!reviewState) return;
      invalidate();
      report('material_changed');
    },
  };
  owners.set(container, api);
  const unsubscribe = onUiLanguageChange(() => { if (alive()) localize(); });
  localize();
  api.ready = load(selected);
  return api;
}
