import { resourceEl as el } from './ui/resource-dom.js';
import { createIcon } from './ui/icons.js';
import { createSelectionMotion } from './ui/selection-motion.js';
import { openWorkSurface, projectWorkSurface } from './ui/workspace-surface.js';
import { onUiLanguageChange, uiText as t } from './ui-language.js';
import { onRuntimeChange, runtimeStore } from './runtime-state.js';
import { nativeSubagentStore } from './subagent-model.js';
import { projectTaskPlans, projectTaskSources } from './project-task-model.js';
import { createTaskQuery } from './project-task-query.js';
import { agentPlatformRequest } from './api.js';
import { classicExecutionBranchEpoch } from './execution-timeline-state.js';
import { S } from './state.js';
import { mountAgentPlatform } from './agent-platform.js';
import { confirmModal, confirmSurfaceMeta, dismissConfirm } from './ui/modal.js';

const icons = { planner: 'task', step: 'layers', approval: 'lock', session: 'conversation', child: 'layers' };
const batch = 60;
function button(label, cls, run, icon) {
  const node = el('button', cls, label);
  node.type = 'button';
  if (icon) node.prepend(createIcon(icon, { size: 15 }));
  node.onclick = run;
  return node;
}

function rowNode(row, inspect) {
  const node = button('', 'project-task-row', () => inspect(row));
  const body = el('span', 'pt-body');
  body.append(el('span', 'pt-title', row.title), el('span', 'pt-meta', row.source));
  body.title = [row.title, row.source, row.fact].filter(Boolean).join('\n');
  const state = el('span', 'pt-state', row.status);
  if (row.action && row.action !== row.status) state.append(el('span', 'pt-meta', row.action));
  node.append(createIcon(icons[row.kind], { size: 16 }), body, state, createIcon('chevronRight', { size: 14 }));
  return node;
}

function attemptTime({ startedAt, finishedAt }) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(new Date(startedAt).getTime())) return '';
  const time = new Date(startedAt).toLocaleString(t('zh-CN', 'en'));
  const seconds = Number.isFinite(finishedAt) && finishedAt >= startedAt ? (finishedAt - startedAt) / 1000 : null;
  return [t('开始于 ', 'Started ') + time,
    seconds == null ? '' : t(`耗时 ${seconds.toFixed(1)} 秒`, `Duration ${seconds.toFixed(1)}s`)].filter(Boolean).join(' · ');
}

// One list, with the same lifetime as the workspace surface. Opening from
// settings retains its existing sidebar and return affordance.
export function openProjectTasks({ scope, fromSettings, resume, navigate, restore = {}, onCollaborate, onLeave }) {
  const shell = fromSettings ? 'planner' : 'tasks';
  let active;
  const instance = openWorkSurface(shell, (host, life) => {
    host.classList.add('project-tasks');
    const main = el('section', 'pt-page');
    const toolbar = el('div', 'pt-toolbar');
    const back = button(t('返回会话', 'Back to chat'), 'btn tiny ghost project-tasks-back', resume, 'chevronLeft');
    const refresh = button('', 'icon-btn project-tasks-refresh', () => query.load(), 'refresh');
    refresh.title = t('刷新项目任务', 'Refresh project tasks');
    refresh.setAttribute('aria-label', refresh.title);
    const planner = button(t('管理计划', 'Manage plans'), 'btn tiny pt-manage', () => enter(null));
    const collaborate = button(t('协作', 'Collaborate'), 'btn tiny ghost pt-collaborate', openPlatform);
    toolbar.append(back, refresh, collaborate, planner);
    const heading = el('div', 'pt-heading');
    const title = el('h2', '', t('项目任务', 'Project tasks'));
    const field = el('label', 'project-tasks-search ds-search-field ds-search-control');
    const input = el('input');
    input.type = 'search';
    input.placeholder = t('搜索任务或来源', 'Find tasks or sources');
    input.setAttribute('aria-label', input.placeholder);
    input.value = restore.search || '';
    field.append(createIcon('search', { size: 14 }), input);
    heading.append(title, field);
    const filters = el('div', 'ds-filter-chips');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', t('任务状态', 'Task status'));
    const note = el('div', 'pt-note');
    note.setAttribute('role', 'status');
    const list = el('div', 'pt-list');
    const more = button(t('继续加载计划', 'Load more plans'), 'btn tiny project-tasks-more', () => query.load(true));
    const content = el('div', 'pt-content');
    content.append(heading, filters, note, list, more);
    const detail = el('section', 'project-task-detail');
    detail.hidden = true;
    main.append(toolbar, content, detail);
    host.append(main);

    const workspace = scope.workspace;
    const name = workspace.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || workspace.cwd;
    const branch = runtimeStore.get(scope.conversationId)?.item?.workspace?.branch;
    projectWorkSurface(shell, { title: scope.ready ? [name, branch].filter(Boolean).join(' · ') : title.textContent });

    let filter = restore.filter || 'all', limit = restore.limit || batch;
    let page = {}, selected = null, savedTop = 0, composing = false, frame = null;
    let rows = [], plans = [], stale = false;
    const nodes = new Map();
    const labels = {
      all: t('全部', 'All'), todo: t('待我处理', 'Needs attention'),
      doing: t('进行中', 'In progress'), done: t('历史', 'History'),
    };
    const chips = Object.entries(labels).map(([id, label]) => {
      const chip = button(label, 'ds-segment-item', () => {
        if (id === filter) return;
        motion.capture();
        filter = id;
        resetList();
        motion.sync();
      });
      chip.dataset.lane = id;
      filters.append(chip);
      return chip;
    });
    const motion = createSelectionMotion(filters, { selectedSelector: '.is-active' });
    const current = () => life.isCurrent() && !stale && scope.ready && scope.current();
    let platform;
    const parent = () => {
      const record = scope.conversationId && runtimeStore.get(scope.conversationId);
      const owner = scope.conversationId ? record?.owner : S.legacyOwner;
      return { owner, branchEpoch: scope.conversationId ? record?.branchEpoch : classicExecutionBranchEpoch(owner) };
    };
    function leavePlatform(next, switching = false) {
      const view = platform;
      if (!view || !view.panel.hasDraft()) return next();
      if (view.confirming || !document.getElementById('confirmLayer')?.hidden) return true;
      view.confirming = true;
      const revision = view.edits;
      void confirmModal({
        title: t('舍弃协作草稿？', 'Discard collaboration drafts?'),
        message: t('未保存的内容和材料选择会丢失。不会中断已发出的请求。',
          'Unsaved edits and material selections will be lost. Submitted requests will not be interrupted.'),
        okText: switching ? t('舍弃并切换', 'Discard and switch') : t('舍弃并返回', 'Discard and return'),
        cancelText: t('取消', 'Cancel'), danger: true, meta: { agentPanel: view.id },
      }).then(ok => {
        view.confirming = false;
        if (ok === true && view === platform && current() && view.valid() && revision === view.edits) next();
      });
      // Claim the sidebar action synchronously so it cannot fall back to a
      // second navigation path while the confirmation is still open.
      return true;
    }
    function closePlatform(focus = true) {
      if (!platform) return;
      const view = platform;
      platform = null;
      if (confirmSurfaceMeta()?.agentPanel === view.id) dismissConfirm();
      host.removeEventListener('input', view.changed, true);
      view.panel?.dispose();
      main.hidden = false;
      main.scrollTop = view.top;
      if (focus) collaborate.focus({ preventScroll: true });
    }
    function openPlatform() {
      if (!current() || platform || selected) return;
      const expected = structuredClone(parent());
      if (!expected.owner || !workspace.workspaceEpoch) return invalidate();
      // A session requested before entering collaboration must not replace it on late registration.
      onCollaborate?.();
      const stamp = JSON.stringify(expected);
      const view = platform = { top: main.scrollTop, valid: () => stamp === JSON.stringify(parent()),
        id: Symbol(), edits: 0, changed() { view.edits++; } };
      host.addEventListener('input', view.changed, true);
      const active = () => platform === view && current() && view.valid();
      main.hidden = true;
      view.panel = mountAgentPlatform(host, {
        mode: 'collaboration',
        onPi: () => { if (active()) leavePlatform(resume); },
        onBack: () => { if (view === platform) leavePlatform(closePlatform); },
        async invoke(area, method, params) {
          if (!active()) throw Error('stale_workspace');
          const response = await agentPlatformRequest(scope.conversationId, { ...expected, workspace, area, method, params });
          if (!active()) throw Error('stale_workspace');
          if (response?.ok !== true) {
            const error = Error(response?.code || (method === 'submit' ? 'unknown' : 'unavailable'));
            if (response?.accepted === false) error.accepted = false;
            throw error;
          }
          return response.result;
        },
      });
      host.querySelector('.ap-header button')?.focus();
    }
    const query = createTaskQuery(scope, next => {
      if (!life.isCurrent()) return;
      if (next.stale || !scope.current()) return invalidate();
      page = next;
      plans = projectTaskPlans(page.items || []);
      draw();
    });

    function invalidate() {
      if (!life.isCurrent() || stale) return;
      const inside = host.contains(document.activeElement);
      stale = true;
      closePlatform(false);
      query.dispose();
      plans = rows = [];
      nodes.clear();
      detail.replaceChildren();
      detail.hidden = true;
      content.hidden = false;
      selected = null;
      list.replaceChildren();
      collaborate.disabled = refresh.disabled = planner.disabled = more.hidden = filters.hidden = field.hidden = true;
      note.textContent = t('工作区已变化，请重新打开项目任务。', 'Workspace changed. Reopen project tasks.');
      if (inside) back.focus();
    }

    function enter(row) {
      if (!current()) return invalidate();
      const fresh = row && (row.kind === 'planner' ? plans : projectTaskSources(scope).rows).find(r => r.key === row.key);
      if (row && !fresh) return changedDetail();
      const state = { filter, limit, search: input.value, key: selected?.key, top: selected ? savedTop : main.scrollTop,
        loaded: page.items?.length };
      navigate(fresh, state);
    }
    function changedDetail() {
      const message = el('p', 'pt-note', t('来源已变化，请返回列表核对。', 'Source changed. Check the list again.'));
      if (detail.querySelector('.pt-changed')) return;
      message.classList.add('pt-changed');
      detail.replaceChildren(toList, message);
      if (document.activeElement === document.body) toList.focus();
    }
    function closeDetail() {
      const key = selected?.key;
      selected = null;
      detail.hidden = true;
      detail.replaceChildren();
      content.hidden = false;
      collaborate.hidden = planner.hidden = false;
      main.scrollTop = savedTop;
      const node = nodes.get(key)?.node;
      (node?.isConnected ? node : input).focus({ preventScroll: true });
    }
    const toList = button(t('返回列表', 'Back to list'), 'btn tiny ghost', closeDetail, 'chevronLeft');
    function inspect(row) {
      if (!current()) return invalidate();
      if (!selected) savedTop = main.scrollTop;
      selected = row;
      content.hidden = true;
      collaborate.hidden = planner.hidden = true;
      detail.hidden = false;
      const action = button(row.kind === 'planner' ? (row.attempt ? t('在计划中查看本次尝试', 'Open attempt in Planner') : t('在计划中查看', 'Open in Planner'))
        : row.kind === 'approval' ? t('前往审批', 'Go to approval')
        : t('定位到会话', 'Show in conversation'), 'btn project-task-open', () => enter(row));
      detail.replaceChildren(toList, el('p', 'pt-meta', row.source), el('h2', '', row.title));
      if (!row.fact?.includes(row.status)) detail.append(el('p', 'pt-status', row.status));
      if (row.fact) detail.append(el('p', 'pt-fact', row.fact));
      if (row.summary) detail.append(el('p', 'pt-summary', row.summary + (row.truncated ? '…' : '')));
      if (row.kind === 'planner') {
        const when = attemptTime(row);
        if (when) detail.append(el('p', 'pt-meta', when));
        const ids = el('details', 'pt-meta pt-reference');
        ids.append(el('summary', '', t('来源标识', 'Source IDs')), el('p', '', [row.planId, row.taskId].filter(Boolean).join(' · ')));
        detail.append(ids);
      }
      if (page.workspaceUnverified) detail.append(el('p', 'pt-note', unverified));
      detail.append(action);
      main.scrollTop = 0;
      toList.focus({ preventScroll: true });
    }

    function resetList() {
      limit = batch;
      main.scrollTop = 0;
      renderList();
    }
    function renderList() {
      for (const chip of chips) {
        const on = chip.dataset.lane === filter;
        chip.classList.toggle('is-active', on);
        chip.setAttribute('aria-pressed', String(on));
      }
      const term = input.value.trim().toLowerCase();
      const results = rows.filter(r => (filter === 'all' || r.lane === filter)
        && (!term || [r.title, r.source, r.status, r.planId, r.taskId].some(v => v?.toLowerCase().includes(term))));
      const shown = results.slice(0, limit);
      const focused = document.activeElement;
      const visible = new Set();
      let next = list.firstChild;
      for (const row of shown) {
        const stamp = JSON.stringify([row.status, row.source, row.title, row.action, row.fact]);
        let entry = nodes.get(row.key);
        if (stamp !== entry?.stamp) {
          const node = rowNode(row, () => inspect(rows.find(r => r.key === row.key)));
          entry = { stamp, node };
          nodes.set(row.key, entry);
        }
        visible.add(row.key);
        if (entry.node !== next) list.insertBefore(entry.node, next);
        next = entry.node.nextSibling;
      }
      while (next) { const old = next; next = next.nextSibling; old.remove(); }
      for (const key of nodes.keys()) if (!visible.has(key)) nodes.delete(key);
      if (results.length > shown.length) {
        list.append(button(t('显示更多记录', 'Show more records'), 'btn ghost tiny pt-expand', () => {
          limit += batch;
          renderList();
          nodes.get(results[shown.length].key)?.node.focus();
        }));
      }
      if (focused?.isConnected && list.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true });
      if (!results.length && rows.length && (filter !== 'all' || term)) {
        list.append(el('p', 'pt-empty', t('已加载的记录中没有匹配项', 'No matches in loaded records')));
      }
    }

    const unverified = t('工作树尚未核实', 'Worktree unverified');
    function draw() {
      if (!current()) return invalidate();
      const source = projectTaskSources(scope);
      const all = [...source.rows, ...plans];
      rows = ['todo', 'doing', 'done'].flatMap(lane => all.filter(r => r.lane === lane));
      const messages = [];
      if (page.loading) messages.push(t('正在读取计划…', 'Loading plans…'));
      if (page.error) messages.push(page.conflict ? t('计划已变化，请刷新', 'Plans changed. Refresh to continue')
        : t('计划读取失败，请刷新重试', 'Could not read plans. Refresh to retry'));
      if (page.partial) messages.push(t('部分计划无法读取', 'Some plans could not be read'));
      if (page.hasMore) messages.push(t('还有计划未加载', 'More plans available'));
      if (page.workspaceUnverified) messages.push(unverified);
      if (source.unknown) messages.push(t('会话任务尚未核实', 'Session tasks unverified'));
      else if (source.partial) messages.push(t('会话记录不完整', 'Session records incomplete'));
      if (messages.length && (rows.length || page.hasMore || page.partial || source.partial)) {
        messages.unshift(t('部分结果', 'Partial results'));
      } else if (!messages.length) {
        const count = rows.filter(row => row.lane === 'todo').length;
        messages.push(rows.length ? t(`共 ${rows.length} 条 · ${count} 条待处理`, `${rows.length} records · ${count} need attention`)
          : t('当前项目暂无任务', 'No tasks in this project'));
      }
      if (page.busy) messages.push(t('执行资源已占用', 'Execution resources busy'));
      const message = messages.join(' · ');
      if (note.textContent !== message) note.textContent = message;
      note.classList.toggle('pt-error', !!page.error);
      refresh.disabled = more.disabled = !!page.loading;
      more.hidden = !page.hasMore;
      list.setAttribute('aria-busy', String(!!page.loading));
      renderList();
      if (selected && !rows.some(r => r.key === selected.key && r.status === selected.status && r.fact === selected.fact
        && r.revision === selected.revision && r.summary === selected.summary && r.title === selected.title
        && r.source === selected.source && r.restricted === selected.restricted)) changedDetail();
      if (restore.key && !page.loading) {
        const node = nodes.get(restore.key)?.node;
        if (!node && page.hasMore && page.items.length < restore.loaded) return void query.load(true);
        main.scrollTop = restore.top;
        (node || input).focus({ preventScroll: true });
        restore = {};
      }
    }

    function update(event) {
      if (!scope.ready || stale) return;
      if (!scope.current() || platform && !platform.valid()) return invalidate();
      if (frame != null || event?.event?.type === 'message_update') return;
      frame = window.requestAnimationFrame(() => { frame = null; draw(); });
    }
    function keydown(e) {
      if (!life.isCurrent() || e.defaultPrevented || composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && host.contains(e.target)) {
        e.preventDefault();
        if (platform) leavePlatform(closePlatform);
        else if (selected) closeDetail();
        else if (input.value) { input.value = ''; resetList(); input.focus(); }
        else resume();
      }
      const group = filters.contains(e.target) ? chips : list.contains(e.target) ? [...list.querySelectorAll('button')] : [];
      const index = group.indexOf(e.target);
      const dir = ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : 0;
      if (index < 0 || !dir) return;
      e.preventDefault();
      const target = group[(index + dir + group.length) % group.length];
      target.focus();
      if (group === chips) target.click();
    }
    input.oncompositionstart = () => { composing = true; };
    input.oncompositionend = () => { composing = false; resetList(); };
    input.oninput = e => { if (!composing && !e.isComposing) resetList(); };
    host.addEventListener('keydown', keydown);
    const events = ['pi-gui:workspace-generation', 'pi-gui:git-scope', 'pi-gui:classic-approval',
      'pi-gui:session-evidence-context', 'pi-gui:classic-transport'];
    events.forEach(name => document.addEventListener(name, update));
    const unsubscribe = [onRuntimeChange(update), nativeSubagentStore.subscribe(update),
      onUiLanguageChange(() => queueMicrotask(() => {
        if (life.isCurrent() && !platform) navigate(undefined, { filter, search: input.value, limit });
      }))];
    life.onDispose(() => {
      closePlatform(false);
      onLeave?.();
      query.dispose();
      motion.dispose();
      if (frame != null) window.cancelAnimationFrame(frame);
      unsubscribe.forEach(off => off());
      events.forEach(name => document.removeEventListener(name, update));
      host.removeEventListener('keydown', keydown);
    });
    active = { back, input, current, closePlatform, leavePlatform, hasDraft: () => Boolean(platform?.panel.hasDraft()) };
    if (scope.ready) void query.load();
    else {
      collaborate.disabled = planner.disabled = refresh.disabled = more.hidden = filters.hidden = field.hidden = true;
      note.textContent = scope.conversationId
        ? t('会话所属工作区尚未核实，请重新选择会话。', 'Workspace unverified. Reselect the conversation.')
        : t('请先选择项目', 'Choose a project first');
    }
  });
  const focus = () => active.leavePlatform(() => {
    active.closePlatform(false);
    (scope.ready && active.current() ? active.input : active.back).focus({ preventScroll: true });
  });
  if (instance.isCurrent()) focus();
  function switchSession(next) {
    return active.leavePlatform(() => {
      active.closePlatform(false);
      return next();
    }, true);
  }
  return { ...instance, focus, current: active.current, hasDraft: active.hasDraft,
    resume: () => active.leavePlatform(resume), switchSession };
}
