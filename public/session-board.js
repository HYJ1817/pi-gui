import { resourceEl as el } from './ui/resource-dom.js';
import { createPicker } from './ui/picker.js';
import { openModal } from './ui/modal.js';
import { uiText as t } from './ui-language.js';
import { S } from './state.js';
import { createPlan, fetchPlan, fetchPlans, fetchRuntimeHistory, gitConversationScope } from './api.js';
import { getRuntimeTransport, onRuntimeChange, runtimeStore } from './runtime-state.js';
import { nativeSubagentStore } from './subagent-model.js';
import { sameStableLocator } from './runtime-draft.js';
import {
  boardDraft, boardSavedHistory, boardSession, matchesBoardRoot, projectBoardPlan, projectBoardSession,
} from './session-board-model.js';

const BATCH = 12;
const button = (label, run, variant = 'ghost tiny') => {
  const node = el('button', 'btn ' + variant, label);
  node.type = 'button';
  node.onclick = () => { if (node.isConnected && !node.disabled) run(); };
  return node;
};
const sourceLabel = kind => ({
  step: t('步骤', 'Step'), child: t('子代理', 'Subagent'), session: t('会话', 'Session'), planner: 'Planner',
})[kind];

// Only a confirmed create receipt can join a source and a saved Planner row.
// This is a bounded renderer-local convenience, not an attempt/session link.
// It never writes to disk and never treats a matching title as a Planner link.
const imports = new Map();
const saving = new Set();

function editDraft(source, { canSave, save, created, ownDialog }) {
  const title = el('input', 'ds-input');
  const description = el('textarea', 'ds-input');
  title.maxLength = 200;
  description.maxLength = 8000;
  title.value = source.title.slice(0, title.maxLength);
  description.value = (source.description || (source.title.length > 200 ? source.title : '')).slice(0, description.maxLength);
  const clipped = source.truncated || source.title.length > 200 || source.description?.length > 8000;
  let mounted = true;
  openModal((card, close) => {
    ownDialog(close);
    const heading = el('h3', '', t('新建 Planner 任务', 'New Planner task'));
    heading.id = 'sessionBoardDraftHeading';
    const intro = el('p', 'sb-note', sourceLabel(source.kind) + ' · ' + source.sessionTitle);
    const fields = el('div', 'sb-fields');
    const titleLabel = el('label', '', t('任务标题', 'Task title'));
    const detailLabel = el('label', '', t('任务描述', 'Description'));
    titleLabel.append(title);
    detailLabel.append(description);
    fields.append(intro, titleLabel, detailLabel);
    if (clipped) fields.append(el('p', 'sb-note', t('已截取部分内容，请核对。', 'Some text was shortened. Check before saving.')));
    fields.append(el('p', 'sb-note', t('仅保存为单任务计划。执行需在计划中另行确认。',
      'Saves a one-task plan. Execution requires a separate action in Plans.')));
    const error = el('p', 'sb-error');
    error.setAttribute('role', 'alert');
    const actions = el('div', 'modal-actions');
    const cancel = button(t('取消', 'Cancel'), close, '');
    const confirm = button(t('确认创建', 'Confirm creation'), async () => {
      if (!mounted || !canSave()) {
        error.textContent = t('来源或权限已变更，请刷新看板。', 'Source or access changed. Refresh the board.');
        return;
      }
      if (!title.value.trim()) {
        title.setAttribute('aria-invalid', 'true');
        error.textContent = t('请输入任务标题。', 'Enter a task title.');
        title.focus();
        return;
      }
      error.textContent = '';
      confirm.disabled = cancel.disabled = title.disabled = description.disabled = true;
      confirm.setAttribute('aria-busy', 'true');
      const result = await save(boardDraft(title.value, description.value));
      if (!mounted) return;
      if (result.ok) {
        close();
        created();
        return;
      }
      error.textContent = result.uncertain
        ? t('创建结果未确认，请先刷新计划列表核对。', 'Creation unconfirmed. Check Plans before retrying.')
        : t('创建失败，请核对来源后重试。', 'Creation failed. Check the source and retry.');
      confirm.removeAttribute('aria-busy');
      cancel.disabled = title.disabled = description.disabled = false;
      confirm.disabled = !!result.uncertain;
      (confirm.disabled ? cancel : title).focus();
    }, 'primary');
    title.oninput = () => title.removeAttribute('aria-invalid');
    actions.append(cancel, confirm);
    card.append(heading, fields, error, actions);
  }, () => { mounted = false; ownDialog(null); },
  { className: 'wide sb-draft', labelledBy: 'sessionBoardDraftHeading', initialFocus: title });
}

function laneView(key, label, rows, renderRow) {
  const section = el('section', 'sb-lane');
  section.dataset.lane = key;
  const heading = el('h3');
  heading.id = 'sb-' + key;
  section.setAttribute('aria-labelledby', heading.id);
  heading.append(el('span', '', label), el('span', 'sb-count', rows.length));
  section.append(heading);
  if (!rows.length) section.append(el('p', 'sb-note', t('暂无项目', 'No items')));
  let index = 0;
  const more = button(t('加载更多', 'Load more'), () => append(true), 'tiny');
  section.append(more);
  function append(focus) {
    const batch = rows.slice(index, index + BATCH).map(renderRow);
    more.before(...batch);
    index += batch.length;
    more.hidden = index >= rows.length;
    if (focus) batch[0]?.querySelector('button')?.focus();
  }
  append(false);
  return section;
}

export function createSessionBoard(pane, { conversationId, plannerAlive, viewSession, viewAttempt, viewTask, onCreated }) {
  const workspace = { ...runtimeStore.get(conversationId)?.item.workspace };
  const cwd = conversationId ? workspace.cwd : S.cwd;
  const epoch = runtimeStore.backendEpoch(), generation = S.workspaceGeneration;
  const initialScope = gitConversationScope();
  const currentSession = id => boardSession(runtimeStore.get(id), workspace, runtimeStore.backendInstance());
  const anchor = conversationId && currentSession(conversationId);
  const owns = () => plannerAlive() && initialScope === gitConversationScope() && generation === S.workspaceGeneration
    && (conversationId ? (!initialScope || initialScope === conversationId) && epoch === runtimeStore.backendEpoch()
      && anchor && sameStableLocator(anchor.locator, currentSession(conversationId)?.locator)
      : !S.switching && S.hasProject && cwd && cwd === S.cwd);
  const online = () => {
    const state = getRuntimeTransport();
    return state.online && !state.recovering && !state.failed && !state.readOnly;
  };
  let active = false, version = 0, navigation = 0, closeDraft, draftSource, picker, offRuntime, offChildren, controller;
  let selected = conversationId, saved = null, busy = false, partial = false, failed = false;
  let sessions = [], sources = [], plans = [], queue = [], sourceError = '';
  const current = () => active && owns();
  const status = el('div', 'sb-note');
  status.setAttribute('role', 'status');
  const toolbar = el('div', 'sb-tools');
  const grid = el('div', 'sb-grid');
  const refresh = button(t('刷新', 'Refresh'), () => load(false), 'tiny');
  const next = button(t('加载更多计划', 'Load more plans'), () => load(true), 'tiny');
  const read = button(t('读取历史步骤', 'Load saved steps'), readSteps, 'tiny');
  const draft = button(t('从会话建任务', 'Task from session'), () => create(selectedSource()), 'tiny');
  const jump = button(t('查看会话', 'View session'), () => go(selectedSource()));
  const selectedSource = () => sessions.find(row => row.locator.conversationId === selected);
  function hint(text) { status.textContent = text; }
  function selectSource() {
    const row = selectedSource();
    const record = runtimeStore.get(selected);
    read.hidden = !row || !!record?.owner || !record?.item.hasHistory || !!record.timeline.length;
    read.disabled = busy || !online();
    jump.disabled = !row || busy || !online();
    draft.disabled = !row || busy || !online() || imported(row) || saving.has(row.key);
  }
  function scopeLost() {
    if (!active) return;
    leave();
    pane.append(el('p', 'sb-note', t('工作区或会话不可用，请重新打开任务页。', 'Workspace or session unavailable. Reopen Tasks.')));
  }
  function sourceNow(row) {
    if (!row || !current() || !online()) return null;
    const id = row.locator.conversationId;
    const session = currentSession(id);
    if (!sameStableLocator(row.locator, session?.locator) || row.scopeKey !== session.scopeKey) return null;
    if (row.kind === 'session' || row.kind === 'planner') return session;
    const record = runtimeStore.get(id);
    return projectBoardSession(session, record, historyFor(record)).rows.find(candidate => candidate.key === row.key);
  }
  function historyFor(record) {
    const session = saved && currentSession(record.item.conversationId);
    return saved && saved.record === record && saved.revision === record.item.revision && !record.owner
      && saved.scopeKey === session?.scopeKey && sameStableLocator(saved.locator, session?.locator) ? saved : null;
  }
  function imported(row) {
    const key = imports.get(row.key);
    return !!key && plans.some(plan => plan.key === key);
  }
  function go(row) {
    navigation++;
    if (!sourceNow(row) || !viewSession(row.locator)) hint(t('无法打开原会话，请刷新。', 'Cannot open source. Refresh the board.'));
  }
  function create(row) {
    const stamp = version;
    const canSave = () => {
      const latest = sourceNow(row);
      return stamp === version && latest?.editable && latest.scopeKey === row.scopeKey
        && latest.title === row.title && latest.revision === row.revision
        && latest.description === row.description && !imported(row) && !saving.has(row.key);
    };
    if (!canSave()) return hint(t('来源已变化，请刷新。', 'Source changed. Refresh the board.'));
    navigation++;
    editDraft(row, {
      canSave, ownDialog: fn => { closeDraft = fn; draftSource = fn ? row : null; },
      async save(body) {
        saving.add(row.key);
        try {
          const response = await createPlan(body, conversationId);
          const plan = response?.plan;
          if (!response?.ok || !plan?.id || !matchesBoardRoot(plan, cwd) || !Array.isArray(plan.tasks)
              || plan.tasks.length !== 1 || plan.tasks[0]?.id !== body.tasks[0].id) {
            return { ok: false, uncertain: response?.network || response?.ok !== false };
          }
          const [entry] = projectBoardPlan(plan);
          imports.set(row.key, entry.key);
          if (imports.size > 500) imports.delete(imports.keys().next().value);
          if (current() && stamp === version) {
            plans.unshift(entry);
            void onCreated();
          }
          return { ok: true };
        } finally { saving.delete(row.key); }
      },
      created() {
        draw();
        hint(t('已创建计划，尚未执行。', 'Plan created. Execution has not started.'));
        grid.querySelector('[data-kind="planner"] button')?.focus();
      },
    });
  }
  function card(row) {
    const node = el('article', 'sb-item');
    node.dataset.kind = row.kind;
    const details = el('div', 'sb-note', sourceLabel(row.kind) + ' · ' + row.status);
    const title = el('h4', '', row.title);
    const subtitle = el('div', 'sb-note', [row.planTitle, row.sessionTitle].filter(Boolean).join(' · '));
    node.append(details, title, subtitle);
    if (row.summary) {
      const disclosure = el('details');
      disclosure.append(el('summary', '', row.truncated ? t('结果摘要（已截取）', 'Summary (partial)') : t('结果摘要', 'Result summary')),
        el('p', '', row.summary));
      node.append(disclosure);
    }
    if (row.restricted) node.append(el('span', 'sb-note', t('无详情权限', 'Details unavailable')));
    const actions = el('div', 'sb-actions');
    const stamp = version;
    function navigate(open) {
      const intent = ++navigation;
      const valid = () => stamp === version && current() && intent === navigation;
      if (valid()) void open(valid);
    }
    if (row.kind === 'planner') {
      actions.append(button(t('查看任务', 'View task'), () =>
        navigate(valid => viewTask(row.planId, row.taskId, valid, row.attempt)), 'tiny'));
      if (row.attempt) actions.append(button(t('执行会话', 'Run history'), () =>
        navigate(valid => viewAttempt(row.planId, row.taskId, row.attempt, valid))));
    }
    if (row.locator) {
      const open = button(t('原会话', 'Source'), () => go(row));
      open.disabled = !online();
      actions.append(open);
      if (row.editable) {
        const make = button(t('建任务', 'Create task'), () => create(row), 'tiny');
        make.disabled = !online() || busy || saving.has(row.key);
        actions.append(make);
      }
    }
    node.append(actions);
    return node;
  }

  function draw() {
    if (!current()) return scopeLost();
    const rows = [], links = new Map();
    for (const row of [...sessions, ...sources]) {
      if (imported(row)) links.set(imports.get(row.key), row);
      else if (row.kind !== 'session') rows.push(row);
    }
    for (const plan of plans) {
      const parent = links.get(plan.key);
      rows.push(parent ? { ...plan, locator: parent.locator, scopeKey: parent.scopeKey, sessionTitle: parent.sessionTitle } : plan);
    }
    const lanes = [['todo', t('待办', 'To do')], ['doing', t('执行中', 'In progress')],
      ['review', t('待验收', 'In review')], ['done', t('完成', 'Done')]];
    grid.replaceChildren(...lanes.map(([key, label]) => laneView(key, label, rows.filter(row => row.lane === key), card)));
    refresh.disabled = next.disabled = busy;
    refresh.setAttribute('aria-busy', String(busy));
    next.hidden = !queue.length;
    picker?.setDisabled(busy);
    selectSource();
    hint([sourceError, busy ? t('读取中…', 'Loading…') : '',
      failed ? t('部分计划读取失败，请刷新重试。', 'Could not read all plans. Refresh to retry.') : '',
      queue.length ? t('还有 ' + queue.length + ' 个计划未加载。', queue.length + ' plans left to load.') : '',
      !conversationId ? t('打开项目会话后可汇集会话任务。', 'Open a project session to include its tasks.')
        : !online() ? t('会话状态未确认。', 'Session status unconfirmed.')
        : partial ? t('仅显示已读取的步骤和子代理结果。', 'Only loaded steps and subagents are shown.')
          : t('当前工作区 · 已加载的会话与计划', 'Current workspace · Loaded sessions and plans'),
    ].filter(Boolean).join(' '));
  }
  function collect() {
    sources = [];
    sessions = [];
    partial = false;
    if (conversationId) for (const record of runtimeStore.values()) {
      const session = boardSession(record, workspace, runtimeStore.backendInstance());
      if (!session) continue;
      sessions.push(session);
      const data = projectBoardSession(session, record, historyFor(record));
      partial ||= data.partial;
      sources.push(...data.rows);
    }
    if (!selectedSource()) selected = sessions[0]?.locator.conversationId;
    picker?.setOptions(sessions.map(row => ({ value: row.locator.conversationId, label: row.title })), { value: selected });
  }
  async function readSteps() {
    const row = selectedSource(), record = runtimeStore.get(selected);
    if (!sourceNow(row) || busy || record.owner || !record.item.hasHistory || record.timeline.length) return;
    const stamp = ++version, revision = record.item.revision;
    controller = new AbortController();
    busy = true;
    draw();
    const result = await fetchRuntimeHistory(selected, { signal: controller.signal });
    if (version !== stamp || !current()) return;
    const projection = record === runtimeStore.get(selected) && record.item.revision === revision
      && sourceNow(row) && boardSavedHistory(result, row.locator);
    saved = projection ? { ...projection, record, revision, locator: row.locator, scopeKey: row.scopeKey } : null;
    sourceError = projection ? t('已读取所选会话的历史步骤。', 'Loaded saved steps for the selected session.')
      : t('无法核对历史步骤，请刷新后重试。', 'Could not verify saved steps. Refresh and retry.');
    busy = false;
    collect();
    draw();
  }

  async function load(more) {
    if (!current()) return scopeLost();
    if (busy) return;
    const stamp = ++version;
    const valid = () => stamp === version && current();
    busy = true;
    sourceError = '';
    if (!more) {
      collect();
      failed = false;
      plans = [];
      queue = [];
      draw();
      const result = await fetchPlans(conversationId);
      if (!valid()) return;
      const ids = new Set();
      failed = !result?.ok || !Array.isArray(result.plans) || !!result.broken?.length
        || !!result.partial || !!result.truncated || !!result.hasMore;
      if (result?.ok && Array.isArray(result.plans)) for (const item of result.plans) {
        if (!matchesBoardRoot(item, cwd) || !/^[a-zA-Z0-9_-]{1,80}$/.test(item.id)) { failed = true; continue; }
        ids.add(item.id);
      }
      queue = [...ids];
    }
    draw();
    // Plan detail includes attempts and evidence. Limit both concurrent reads
    // and the number of plans touched by a single explicit request.
    const batch = queue.splice(0, BATCH);
    for (let i = 0; i < batch.length; i += 3) {
      const ids = batch.slice(i, i + 3);
      const results = await Promise.all(ids.map(id => fetchPlan(id, conversationId)));
      if (!valid()) return;
      results.forEach((result, index) => {
        const plan = result?.plan;
        if (!result?.ok || plan?.id !== ids[index] || !matchesBoardRoot(plan, cwd) || !Array.isArray(plan.tasks)) {
          failed = true;
        } else plans.push(...projectBoardPlan(plan));
      });
    }
    busy = false;
    draw();
  }

  function changed(frame) {
    if (!current()) return scopeLost();
    if (frame?.type === 'runtime_event' && !frame.event?.plan
        && !['agent_settled', 'execution_branch', 'bridge_status'].includes(frame.event?.type)) return;
    if (draftSource && !sourceNow(draftSource)?.editable) closeDraft?.();
    collect();
    draw();
  }
  function leave() {
    if (!active) return;
    active = false;
    version++;
    closeDraft?.();
    controller?.abort();
    offRuntime?.();
    offChildren?.();
    document.removeEventListener('pi-gui:git-scope', changed);
    document.removeEventListener('pi-gui:workspace-generation', changed);
    picker?.destroy();
    picker = saved = null;
    sessions = sources = plans = queue = [];
    busy = false;
    grid.replaceChildren();
    toolbar.replaceChildren();
    pane.replaceChildren();
  }
  function enter() {
    if (active) return;
    active = true;
    if (!owns()) return scopeLost();
    if (conversationId) {
      picker = createPicker({ label: t('来源会话', 'Source session'), fallbackLabel: t('暂无会话', 'No sessions'),
        className: 'sb-source', tabBehavior: 'advance', align: 'start', onSelect(id) { selected = id; selectSource(); } });
      toolbar.append(picker.element, draft, jump, read);
    }
    toolbar.append(next, refresh);
    pane.replaceChildren(toolbar, status, grid);
    offRuntime = onRuntimeChange(changed);
    offChildren = nativeSubagentStore.subscribe(() => changed());
    document.addEventListener('pi-gui:git-scope', changed);
    document.addEventListener('pi-gui:workspace-generation', changed);
    void load(false);
  }
  return { enter, leave, dispose: leave, isCurrent: current };
}
