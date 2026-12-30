/* 设置 › Agent 能力 › 技能 —— 技能列表、创建 / 编辑 / 导入 / 扫描、以及市场入口。
 *
 * 事实来源只有 `/api/skills`（server/skills.js：扫描 + pi get_commands 交叉核对）。
 * 本页不缓存第二份清单：每次 load 整体替换 `state.data`，筛选只是对它的投影。
 *
 * 页面以 MCP 管理页为版式参照；分组、发现目录、导入及行尾开关对照 PI-Desktop AgentSkillsPage。
 * 页头放刷新、市场和新建；下方工具栏只负责范围、搜索、项目和外部扫描。
 * 技术细节（路径、停用规则、加载状态、SKILL.md 全文）只收在展开详情里。
 *
 * 启停写的是 pi 自己的 settings.json；创建 / 编辑 / 删除 / 导入都落在服务端枚举过的写入目标里。
 * 所有迟到结果都由「页面未关 + 工作区代数未变 + 请求令牌」三重校验丢弃。
 *
 * 生命周期：设置详情卡关闭（返回、切到别的设置页、Esc）时 presentDetail 调 onClose，
 * 这里置 disposed 并摘掉监听；之后所有迟到的异步结果都会被丢弃。
 * 工作区换代时不自动重读，而是把列表换成「项目已切换」的提示，避免对着旧项目的数据启停。 */

import { S, ownsWorkspace } from '../state.js';
import {
  deleteSkill, fetchSkills, gitConversationScope, restartBackend, setSkillEnabled, undoSkillChange,
} from '../api.js';
import { runtimeStore } from '../runtime-state.js';
import { samePath } from '../util.js';
import { createIcon } from '../ui/icons.js';
import { confirmModal, confirmSurfaceMeta, dismissConfirm } from '../ui/modal.js';
import { createBadge, createSegmentedControl, createSettingsToggle } from '../ui/primitives.js';
import { createProjectPicker } from '../ui/project-picker.js';
import { resourceEl as el, resourceNote as note } from '../ui/resource-dom.js';
import { renderSkillDetail } from './detail.js';
import { openSkillEditor } from './editor.js';
import { openSkillExternal } from './external.js';
import { openSkillImport } from './import.js';
import { renderSkillsMarket } from './market.js';
import { createLayoutMotion } from '../ui/layout-motion.js';
import {
  SKILL_SCOPE_LABEL, SKILL_SCOPE_ORDER, filterSkills, groupSkillsByScope, isSkillOn,
  marketInstalledNames, skillContextProject, skillGroupRoots, skillProjectOptions, skillScopeCounts,
  skillDisplayStatus, skillScopeRoots, skillScopeTitle, skillToggleCopy, skillWritableTargets,
} from './model.js';

/** 全部视图里即使为空也要出现的分组（空分组显示空状态，说明「这里没有」而不是「没读到」）。 */
const ALWAYS_SHOWN = Object.freeze(['user', 'project']);
const TRUST_NOTE = '当前项目未被信任，pi 不会加载项目级技能，项目里的技能显示为「未加载（项目未信任）」。这是 pi 的默认行为，不是配置丢了。';
const PI_SILENT_NOTE = 'Pi 未应答 · 加载状态未知';
const STALE_TEXT = '项目已切换，刷新后查看当前项目的技能。';
const EMPTY_DIR = '此目录中没有技能';
const EMPTY_NO_PROJECT = '还没有打开项目';
const EMPTY_FILTERED = '没有符合筛选条件的技能';

/** 设置菜单「技能」旁的数字：只显示发现了几个（读失败就清空，不留旧数）。 */
function writeSkillBadge(result) {
  const badge = document.getElementById('skillCount');
  if (!badge) return;
  if (!result || result.ok === false || !result.counts) {
    badge.textContent = '';
    badge.removeAttribute('title');
    return;
  }
  const total = result.counts.total || 0;
  badge.textContent = total ? String(total) : '';
  badge.title = `发现 ${total} 个 Skill（其中已加载 ${result.counts.enabled || 0} 个）`;
}

const skillBadgeState = { request: 0, pendingKey: '', pending: null };

export function clearSkillsBadge() {
  skillBadgeState.request++;
  skillBadgeState.pending = null;
  skillBadgeState.pendingKey = '';
  writeSkillBadge(null);
}

function skillBadgeContext() {
  const generation = S.workspaceGeneration;
  const conversationId = gitConversationScope() || '';
  const owner = conversationId ? runtimeStore.get(conversationId)?.owner : null;
  return {
    generation, conversationId,
    key: JSON.stringify([generation, conversationId,
      owner ? [owner.runtimeId, owner.runtimeGeneration, owner.sessionId || ''] : null]),
  };
}

function skillContextMatchesCurrent(result, project) {
  const conversationId = gitConversationScope();
  // Classic 的选择器可以浏览别的项目。只有默认读取或服务端确认的当前工作区能更新全局数字。
  if (!conversationId) return result?.context?.live === true || (project == null && result?.context?.live !== false);
  const cwd = runtimeStore.get(conversationId)?.item?.workspace?.cwd;
  return Boolean(cwd && result?.cwd) && samePath(cwd, result.cwd);
}

/** 启动 / 换项目 / 切会话 / 运行实例换代后刷新徽标。旧作用域的迟到结果直接丢弃。 */
export function loadSkillsBadge() {
  const context = skillBadgeContext();
  if (skillBadgeState.pending && skillBadgeState.pendingKey === context.key) return skillBadgeState.pending;
  const sequence = ++skillBadgeState.request;
  const pending = fetchSkills().then((result) => {
    if (sequence !== skillBadgeState.request) return result;
    if (!ownsWorkspace(context.generation) || skillBadgeContext().key !== context.key) return result;
    writeSkillBadge(result);
    return result;
  }).finally(() => {
    if (skillBadgeState.pending === pending) {
      skillBadgeState.pending = null;
      skillBadgeState.pendingKey = '';
    }
  });
  skillBadgeState.pending = pending;
  skillBadgeState.pendingKey = context.key;
  return pending;
}

export function openSkillsSettings({ present, project = null, restart = restartBackend, canRestart }) {
  let page = null;
  present((card) => {
    card.setAttribute('aria-label', '技能');
    page = createSkillsPage(card, { project, restart, canRestart });
  }, () => {
    page?.dispose();
    page = null;
  }, { className: 'skills-page' });
}

function actionButton(label, iconName, className, onClick) {
  const button = el('button', 'btn' + (className ? ' ' + className : ''));
  button.type = 'button';
  if (iconName) button.append(createIcon(iconName, { size: 14 }));
  button.append(el('span', '', label));
  button.onclick = onClick;
  return button;
}

function iconButton(iconName, label, onClick) {
  /* 只挂共享的 .icon-btn：再叠 .btn 会被 32px 最小高度和左右内边距挤成一条竖线。 */
  const button = el('button', 'icon-btn skills-icon-btn');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(createIcon(iconName, { size: 15 }));
  button.onclick = onClick;
  return button;
}

/** 空状态瓦片：图标片 + 一句话 + 可选说明与动作（重试 / 刷新）。 */
function emptyState(text, { icon = 'book', hint = '', action = null, className = '' } = {}) {
  const box = el('div', 'skills-empty' + (className ? ' ' + className : ''));
  const chip = el('span', 'skills-empty-icon');
  chip.append(createIcon(icon, { size: 16 }));
  box.append(chip, el('div', 'skills-empty-title', text));
  if (hint) box.append(el('div', 'skills-empty-text', hint));
  if (action) box.append(actionButton(action.label, action.icon || null, 'tiny', action.onClick));
  return box;
}

function createSkillsPage(card, { project, restart, canRestart }) {
  const scoped = project !== null;
  const state = {
    data: null, loading: false, stale: false, error: '', diagnostics: [],
    loadedGeneration: S.workspaceGeneration,
    scope: '', query: '', openId: '', busyIds: new Set(),
    project, view: 'list', notice: null, needsReload: false,
  };
  let disposed = false;
  let loadToken = 0;
  let detailSeq = 0;
  let openDetail = null; // { id, data, node }：当前展开项的详情节点
  let market = null;
  let projectEpoch = 0;
  let closeProjectDialog = null;
  const confirmOwner = {};

  function projectOperation() {
    const project = state.project;
    const epoch = projectEpoch;
    const generation = state.loadedGeneration;
    return {
      project,
      isCurrent: () => !disposed && !state.stale && project === state.project
        && epoch === projectEpoch && ownsWorkspace(generation),
    };
  }

  function invalidateProjectOperations() {
    projectEpoch += 1;
    state.busyIds.clear();
    if (confirmSurfaceMeta()?.owner === confirmOwner) dismissConfirm();
    closeProjectDialog?.();
    closeProjectDialog = null;
    setNotice(null);
    state.needsReload = false;
  }

  function openProjectDialog(open, options, onCompleted) {
    const operation = projectOperation();
    if (!operation.isCurrent() || !state.data) return;
    closeProjectDialog = open({
      ...options, project: operation.project, data: state.data,
    }, (result) => { if (operation.isCurrent()) onCompleted(result); }).close;
  }

  /* ---------- 骨架：只建一次，筛选与刷新不重建输入框（焦点和输入法状态不丢） ---------- */
  const head = el('header', 'skills-head');
  const refresh = actionButton('刷新', 'refresh', 'ghost', () => { void load(state.project ?? undefined); });
  refresh.setAttribute('aria-label', '刷新技能列表');
  const marketButton = actionButton('市场', 'market', 'ghost', openMarket);
  const createButton = actionButton('新建', 'plus', 'primary', openCreate);
  const actionsBar = el('div', 'skills-actions-bar');
  const runtimeStatus = el('span', 'settings-inline-status');
  runtimeStatus.setAttribute('role', 'status');
  runtimeStatus.hidden = true;
  actionsBar.append(runtimeStatus, refresh, marketButton, createButton);
  head.append(el('h2', 'skills-title settings-page-title', '技能'), actionsBar);

  const toolbar = el('div', 'skills-toolbar');
  const scopeControl = createSegmentedControl({
    ariaLabel: '按作用域筛选',
    value: '',
    options: [
      { value: '', label: '全部', count: null },
      { value: 'user', label: SKILL_SCOPE_LABEL.user, count: null },
      { value: 'project', label: SKILL_SCOPE_LABEL.project, count: null },
      { value: 'temporary', label: SKILL_SCOPE_LABEL.temporary, count: null },
    ],
    onChange: (value) => { state.scope = value; renderBody(); },
  });
  scopeControl.element.classList.add('skills-scope');
  const search = el('label', 'skills-search ds-search-field ds-search-control');
  search.append(createIcon('search', { size: 14, className: 'skills-search-icon' }));
  const searchInput = el('input', 'skills-search-input');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索技能';
  searchInput.setAttribute('aria-label', '搜索技能');
  searchInput.oninput = () => { state.query = searchInput.value; renderBody(); };
  search.append(searchInput);
  const projectField = el('div', 'skills-project');
  projectField.append(el('span', 'skills-project-label', '项目'));
  const projectPicker = createProjectPicker({
    value: '',
    options: [],
    label: '查看哪个项目的技能',
    fallbackLabel: '当前项目',
    disabled: true,
    onSelect: (value) => { void switchProject(value); return true; },
  });
  const projectTrust = el('details', 'settings-inline-status');
  projectTrust.hidden = true;
  projectTrust.append(el('summary', '', '项目未信任'), el('p', '', TRUST_NOTE));
  projectField.append(projectPicker.element, projectTrust);
  const scanButton = actionButton('从其他工具扫描', 'scan', 'ghost skills-scan', openScan);
  toolbar.append(scopeControl.element, search, projectField, scanButton);

  const noticeHost = el('div', 'skills-notice-host');
  noticeHost.setAttribute('aria-live', 'polite');
  const notes = el('div', 'skills-notes');
  const content = el('div', 'skills-content');
  const skillMotion = createLayoutMotion(content, {
    itemSelector: '.skill-row[data-skill-id]',
    keyFor: row => row.dataset.skillId,
  });
  const inner = el('div', 'skills-inner ds-readable-badges');
  inner.append(head, noticeHost, notes, toolbar, content);
  card.append(inner);

  /* ---------- 操作结果：内联提示（成功不弹 Toast） ---------- */
  // 服务端的 restartRequired 依据 Classic 进程。Runtime 只认打开页面时的运行实例。
  function needsRestart(result, changed) {
    if (!scoped) return result.restartRequired === true;
    return (result.restartRequired === true || changed) && canRestart?.(state.project) === true;
  }

  function setNotice(notice) {
    if (notice && notice.restart) {
      const details = notice.details || [];
      if (!details.some((line) => /重启/.test(line))) {
        notice = { ...notice, details: [...details, 'pi 只在启动时读 settings.json，重启后生效。'] };
      }
    }
    state.notice = notice && (notice.text || (notice.details || []).length) ? notice : null;
    renderNotice();
  }

  function renderNotice() {
    if (disposed) return;
    noticeHost.replaceChildren();
    const notice = state.notice;
    if (!notice) return;
    const box = el('div', 'skills-notice is-' + (notice.tone || 'success'));
    const glyph = el('span', 'skills-notice-icon');
    glyph.append(createIcon(notice.tone === 'error' ? 'warning' : notice.tone === 'warn' ? 'warning' : 'check', { size: 14 }));
    const body = el('div', 'skills-notice-body');
    body.append(el('div', 'skills-notice-text', notice.text || '完成'));
    for (const detail of notice.details || []) body.append(el('div', 'skills-notice-detail', detail));
    const actions = el('div', 'skills-notice-actions');
    if (notice.undo) {
      const undo = actionButton('撤销', 'refresh', 'ghost tiny', async () => {
        const operation = projectOperation();
        if (!operation.isCurrent() || state.notice !== notice) return;
        undo.disabled = true;
        undo.setAttribute('aria-busy', 'true');
        const result = await undoSkillChange(notice.undo);
        if (!operation.isCurrent() || state.notice !== notice) return;
        if (!result || result.ok === false) {
          setNotice({ tone: 'error', text: (result && result.error) || '撤销失败' });
          return;
        }
        setNotice({
          tone: 'success',
          text: result.name ? `已撤销：${result.name}` : '已撤销这次改动。',
          details: result.warnings || [],
          restart: needsRestart(result, notice.restart),
        });
        await load(operation.project ?? undefined);
      });
      actions.append(undo);
    }
    if (notice.restart) {
      const restartButton = actionButton('重启 pi', 'refresh', 'tiny', async () => {
        const operation = projectOperation();
        if (!operation.isCurrent() || state.notice !== notice) return;
        restartButton.disabled = true;
        restartButton.setAttribute('aria-busy', 'true');
        const result = await restart(operation.project);
        if (!operation.isCurrent() || state.notice !== notice) return;
        if (result?.cancelled) {
          restartButton.disabled = false;
          restartButton.removeAttribute('aria-busy');
          restartButton.focus();
          return;
        }
        if (!result || result.ok === false) {
          setNotice({ tone: 'error', text: (result && result.error) || '重启失败' });
          return;
        }
        setNotice({ tone: 'success', text: '已请求重启 pi，稍等一下。' });
      });
      actions.append(restartButton);
    }
    const close = iconButton('close', '关闭提示', () => setNotice(null));
    close.classList.add('skills-notice-close');
    actions.append(close);
    box.append(glyph, body, actions);
    noticeHost.append(box);
  }

  /**
   * 写入类操作成功后的统一收尾：内联提示 + 撤销 / 重启入口 + 重读列表。
   * 市场视图里不重建列表（市场自己会更新已安装徽标），回到列表时再重读。
   */
  function afterMutation(result, fallbackText, { animate = false } = {}) {
    setNotice({
      tone: 'success',
      text: result.notice || fallbackText,
      details: result.warnings || [],
      undo: typeof result.undo === 'string' ? result.undo : '',
      restart: needsRestart(result, result.metaChanged === true || Boolean(result.scope) || result.imported > 0),
    });
    state.needsReload = true;
    if (state.view !== 'market') void load(state.project ?? undefined, { animate });
  }

  /* ---------- 读取 ---------- */
  function syncScopeCounts() {
    const counts = skillScopeCounts(state.data?.skills);
    for (const value of ['', 'user', 'project', 'temporary']) {
      scopeControl.setCount(value, state.data ? (value ? counts[value] : counts.all) : null);
    }
    scopeControl.setOptionHidden('temporary', !counts.temporary);
    if (state.scope === 'temporary' && !counts.temporary) {
      state.scope = '';
      scopeControl.setValue('');
    }
  }

  function syncProjects() {
    const options = state.data ? skillProjectOptions(state.data) : [];
    const value = state.project ?? (state.data ? skillContextProject(state.data) : 'none');
    // 读取失败时 data 为空、state.project 还留着上次的项目：补一条同值选项，
    // 否则控件找不到当前值，会显示成空白。
    if (!options.some((option) => option.value === value)) options.push({ value, label: '当前项目' });
    projectPicker.setOptions(options, { value, disabled: state.loading || state.stale });
  }

  /** 没有清单 / 工作区已切换时，动作按钮不能假装还能用：它们都依赖当前清单里的写入目标。 */
  function syncActions() {
    const ready = Boolean(state.data) && !state.stale;
    for (const button of [scanButton, createButton, marketButton]) button.disabled = !ready;
  }

  function renderNotes() {
    notes.replaceChildren();
    const runtimeUnknown = !state.stale && state.data?.piReachable === false;
    runtimeStatus.textContent = runtimeUnknown ? PI_SILENT_NOTE : '';
    runtimeStatus.hidden = !runtimeUnknown;
    const trust = state.data?.trust;
    projectTrust.hidden = state.stale || !state.data?.hasProject || !trust?.requiresTrust || trust.trusted !== false;
    if (projectTrust.hidden) projectTrust.open = false;
    /* 列表已过期时，旧项目的信任状态 / 诊断也不再代表任何东西。 */
    if (state.stale) return;
    const data = state.data;
    if (!data) {
      for (const d of state.diagnostics) notes.append(note(d.message, 'warn'));
      return;
    }
    for (const d of data.diagnostics || []) notes.append(note(d.message, 'warn'));
  }

  function renderBody(options = {}) {
    return skillMotion.update(() => renderBodyNow(), {
      animate: options.animate === true,
      animateExits: options.animateExits ?? options.animate === true,
    });
  }

  function renderBodyNow() {
    if (disposed || state.view === 'market') return;
    syncActions();
    const previousRows = new Map([...content.querySelectorAll('.skill-row[data-skill-id]')]
      .map(row => [row.dataset.skillId, row]));
    content.replaceChildren();
    if (state.loading && !state.data) {
      content.append(emptyState('正在读取技能…', { icon: 'refresh', className: 'is-loading' }));
      return;
    }
    if (state.stale) {
      content.append(emptyState(STALE_TEXT, {
        icon: 'refresh',
        action: { label: '刷新', icon: 'refresh', onClick: () => { void load(scoped ? state.project : undefined); } },
      }));
      return;
    }
    if (state.error) {
      content.append(emptyState(state.error, {
        icon: 'warning',
        action: { label: '重试', icon: 'refresh', onClick: () => { void load(state.project ?? undefined); } },
      }));
      return;
    }
    const all = state.data?.skills || [];
    const filtering = Boolean(state.query.trim() || state.scope);
    const items = filterSkills(all, { scope: state.scope, query: state.query });
    if (filtering && !items.length) {
      content.append(emptyState(EMPTY_FILTERED, { icon: 'search' }));
      return;
    }
    const shown = new Map(groupSkillsByScope(items).map((group) => [group.scope, group.items]));
    // 全部视图：全局级 / 项目级常驻（为空时给空状态），临时 / 其他只在有条目时出现；
    // 搜索或按作用域筛选时只留有匹配的分组，免得一屏都是「没有匹配」。
    const scopes = state.scope
      ? [state.scope]
      : [...SKILL_SCOPE_ORDER, 'other'].filter((scope) => shown.has(scope) || (!filtering && ALWAYS_SHOWN.includes(scope)));
    for (const scope of scopes) content.append(renderGroup(scope, shown.get(scope) || [], previousRows));
  }

  function importTargetFor(scope) {
    return skillWritableTargets(state.data, scope)[0] || null;
  }

  function renderGroup(scope, items, previousRows) {
    const section = el('section', 'skills-group');
    section.dataset.scope = scope;
    const title = el('h3', 'skills-group-title', skillScopeTitle(scope));
    title.id = `skillsGroup-${scope}`;
    section.setAttribute('aria-labelledby', title.id);
    const groupHead = el('header', 'skills-group-head');
    // 发现目录优先取服务端的 roots（空分组也能说明放在哪里会被发现），旧形状回退到条目自带的 rootLabel。
    const roots = skillScopeRoots(state.data?.roots, scope);
    const labels = roots.length ? roots.map((root) => root.label) : skillGroupRoots(items);
    const path = el('span', 'skills-group-path', labels.join(' · '));
    path.title = roots.length ? roots.map((root) => root.dir).join('\n') : labels.join('\n');
    const glyph = el('span', 'skills-group-glyph');
    glyph.append(createIcon(scope === 'user' ? 'globe' : scope === 'project' ? 'folder' : 'book', { size: 16 }));
    const heading = el('div', 'skills-group-heading');
    const titleLine = el('div', 'skills-group-title-line');
    titleLine.append(title, el('span', 'skills-group-count', String(items.length)));
    heading.append(titleLine, path);
    groupHead.append(glyph, heading);
    if (scope === 'user' || scope === 'project') {
      const target = importTargetFor(scope);
      const importActions = el('div', 'skills-group-actions');
      for (const [label, icon] of [['导入文件', 'fileText'], ['导入目录', 'folder']]) {
        const button = actionButton(label, icon, 'ghost tiny', () => openImport(target ? target.key : ''));
        button.disabled = !target;
        // 两组都有导入入口，读屏时也要能区分目标目录。
        button.setAttribute('aria-label', target ? `${label}到 ${target.label}` : label);
        button.title = target ? `${label} · ${target.label}` : '这个作用域没有可写的目录';
        importActions.append(button);
      }
      groupHead.append(importActions);
    }
    section.append(groupHead);
    if (!items.length) {
      section.append(scope === 'project' && state.data?.hasProject === false
        ? emptyState(EMPTY_NO_PROJECT, { icon: 'folder', className: 'skills-empty-group' })
        : emptyState(EMPTY_DIR, { className: 'skills-empty-group' }));
      return section;
    }
    const list = el('div', 'skills-rows');
    list.setAttribute('role', 'list');
    for (const skill of items) list.append(renderRow(skill, previousRows.get(skill.id)));
    section.append(list);
    return section;
  }

  function renderRow(skill, previous = null) {
    const display = skillDisplayStatus(skill);
    const open = skill.id === state.openId;
    const item = el('div', 'skill-row' + (open ? ' is-open' : ''));
    item.setAttribute('role', 'listitem');
    item.dataset.skillId = skill.id;
    const line = el('div', 'skill-row-line');
    const main = el('button', 'skill-row-main');
    main.type = 'button';
    main.setAttribute('aria-expanded', String(open));
    const detailId = `skillDetail-${skill.id}`;
    main.setAttribute('aria-controls', detailId);
    const glyph = el('span', 'skill-glyph');
    glyph.append(createIcon('book', { size: 16 }));
    const dot = el('span', 'ext-dot ' + display.dot);
    dot.setAttribute('aria-hidden', 'true');
    glyph.append(dot);
    const text = el('span', 'skill-row-text');
    text.append(el('span', 'skill-name', skill.name));
    if (skill.description) text.append(el('span', 'skill-row-desc', skill.description));
    main.append(glyph, text);
    main.onclick = () => {
      state.openId = open ? '' : skill.id;
      renderBody(); // 行会重建：把焦点还给同一行，键盘用户不丢位置
      [...content.querySelectorAll('.skill-row')].find((row) => row.dataset.skillId === skill.id)
        ?.querySelector('.skill-row-main')?.focus();
    };
    const actions = el('div', 'skill-row-actions');
    const badge = createBadge({ text: display.label, tone: display.tone });
    badge.id = `skillStatus-${skill.id}`;
    main.setAttribute('aria-describedby', badge.id);
    actions.append(badge);
    if (skill.toggleable) {
      const toggle = renderToggle(skill);
      toggle.setAttribute('aria-describedby', badge.id);
      actions.append(toggle);
    }
    line.append(main, actions);
    item.append(line);
    if (open) item.append(openDetailFor(skill, detailId));
    if (!previous) return item;
    previous.className = item.className;
    previous.setAttribute('role', item.getAttribute('role'));
    previous.dataset.skillId = skill.id;
    previous.replaceChildren(...item.childNodes);
    return previous;
  }

  /* 筛选 / 输入搜索词会整表重绘；展开项的详情（含已读到的 SKILL.md）原样挪进新行，
   * 只有换了展开项或重读了清单才重建并重新请求。 */
  function openDetailFor(skill, detailId) {
    if (openDetail && openDetail.id === skill.id && openDetail.data === state.data) return openDetail.node;
    const node = el('div', 'skill-detail');
    node.id = detailId;
    const seq = ++detailSeq;
    const operation = projectOperation();
    renderSkillDetail(node, skill, {
      isLive: () => operation.isCurrent() && seq === detailSeq
        && state.openId === skill.id && state.data === openDetail?.data,
      project: state.project ?? undefined,
      onEdit: (target) => openEdit(target),
      onDelete: (target) => { void removeSkill(target); },
    });
    openDetail = { id: skill.id, data: state.data, node };
    return node;
  }

  function renderToggle(skill) {
    const control = createSettingsToggle({
      checked: isSkillOn(skill),
      disabled: state.busyIds.has(skill.id),
      ariaLabel: `${isSkillOn(skill) ? '停用' : '启用'}技能 ${skill.name}`,
      onChange: (want) => { void toggleSkill(skill, want, control); },
    });
    control.element.classList.add('skill-toggle');
    return control.element;
  }

  /* ---------- 启停：确认 → 写 settings → 内联提示（含重启）→ 重读 ---------- */
  async function toggleSkill(skill, want, control) {
    const operation = projectOperation();
    if (!operation.isCurrent()) return;
    const ok = await confirmModal({ ...skillToggleCopy(skill, want), meta: { owner: confirmOwner } });
    if (!operation.isCurrent()) return;
    if (!ok) { control.setChecked(!want); return; }
    state.busyIds.add(skill.id);
    control.setDisabled(true);
    const result = await setSkillEnabled(skill.id, want, operation.project);
    if (!operation.isCurrent()) return;
    state.busyIds.delete(skill.id);
    control.setDisabled(false);
    if (!result || result.ok === false) {
      control.setChecked(!want);
      setNotice({ tone: 'error', text: (result && result.error) || '操作失败' });
      return;
    }
    setNotice({
      tone: 'success',
      text: result.notice || (want ? `已启用 ${skill.name}。` : `已停用 ${skill.name}。`),
      details: result.warnings || [],
      restart: needsRestart(result, result.changed === true),
    });
    await load(operation.project);
  }

  /* ---------- 创建 / 编辑 / 删除 / 导入 / 扫描 ---------- */
  function openCreate() {
    openProjectDialog((options, onSaved) => openSkillEditor({ ...options, onSaved }), { mode: 'create' },
      (result) => afterMutation(result, result.name ? `已创建 ${result.name}。` : '已创建技能。', { animate: true }));
  }

  function openEdit(skill) {
    if (!skill) return;
    openProjectDialog((options, onSaved) => openSkillEditor({ ...options, onSaved }), { mode: 'edit', skill },
      (result) => afterMutation(result, result.changed === false ? '文件内容没有变化。' : `已保存 ${skill.name}。`));
  }

  async function removeSkill(skill) {
    const operation = projectOperation();
    if (!operation.isCurrent()) return;
    const target = skill.manage?.target || skill.path || '技能目录';
    const ok = await confirmModal({
      title: `删除技能「${skill.name}」？`,
      message: `会把这个技能从 ${target} 移进 pi-GUI 的回收站（如果可用），不是直接抹掉。pi 重启后才会停止加载它。`,
      okText: '删除',
      danger: true,
      meta: { owner: confirmOwner },
    });
    if (!ok || !operation.isCurrent()) return;
    const result = await deleteSkill(skill.id, operation.project);
    if (!operation.isCurrent()) return;
    if (!result || result.ok === false) {
      setNotice({ tone: 'error', text: (result && result.error) || '删除失败' });
      return;
    }
    state.openId = '';
    openDetail = null;
    afterMutation(result, result.name ? `已删除 ${result.name}。` : '已删除。', { animate: true });
  }

  function openImport(targetPreset = '') {
    openProjectDialog((options, onImported) => openSkillImport({ ...options, onImported }), { targetPreset },
      (result) => afterMutation(result, result.name
        ? `已导入 ${result.name}（${result.fileCount || 1} 个文件）。`
        : '已导入技能。', { animate: true }));
  }

  function openScan() {
    openProjectDialog((options, onImported) => openSkillExternal({ ...options, onImported }), {},
      (result) => afterMutation(result, `已导入 ${result.imported} 个技能。`, { animate: true }));
  }

  /* ---------- 市场子视图 ---------- */
  function openMarket() {
    const operation = projectOperation();
    if (!operation.isCurrent() || !state.data || state.view === 'market') return;
    skillMotion.cancel();
    state.view = 'market';
    state.openId = '';
    setNotice(null);
    head.remove();
    card.setAttribute('aria-label', '技能市场');
    toolbar.hidden = true;
    notes.hidden = true;
    noticeHost.hidden = true;
    content.replaceChildren();
    const host = el('div', 'skills-market-host');
    content.append(host);
    market = renderSkillsMarket(host, {
      project: operation.project,
      isCurrent: operation.isCurrent,
      listData: state.data,
      installedNames: marketInstalledNames(state.data.skills),
      onBack: () => { closeMarket(); marketButton.focus(); },
      onInstalled: () => { if (operation.isCurrent()) state.needsReload = true; },
    });
    host.querySelector('.skills-market-back').focus();
  }

  function closeMarket() {
    if (state.view !== 'market') return;
    state.view = 'list';
    market?.dispose();
    market = null;
    inner.prepend(head);
    card.setAttribute('aria-label', '技能');
    toolbar.hidden = false;
    notes.hidden = false;
    noticeHost.hidden = false;
    if (state.needsReload) {
      state.needsReload = false;
      void load(state.project ?? undefined);
      return;
    }
    renderBody();
  }

  /* ---------- 项目上下文 ---------- */
  async function switchProject(value) {
    if (value === state.project) return;
    /* 用户是从这个控件选的：真实浏览器在 loading 禁用按钮时会丢焦点；
     * 读完后只在焦点确实落到 body（没人接手）时还回触发器。 */
    const restorePickerFocus = document.activeElement === projectPicker.trigger
      || projectPicker.element.contains(document.activeElement);
    invalidateProjectOperations();
    state.project = value;
    projectPicker.setValue(value);
    if (state.view === 'market') closeMarket();
    state.openId = '';
    openDetail = null;
    state.data = null;
    state.error = '';
    state.diagnostics = [];
    state.stale = false;
    detailSeq += 1;
    syncScopeCounts();
    renderNotes();
    state.loading = true;
    renderBody();
    await load(value);
    if (restorePickerFocus && !disposed && !state.stale
      && (document.activeElement === document.body || document.activeElement === null)) {
      projectPicker.focus();
    }
  }

  /* ---------- 读取 ---------- */
  function markStale() {
    if (disposed) return;
    skillMotion.cancel();
    state.stale = true;
    state.loading = false;
    content.classList.remove('is-loading');
    /* 旧项目 / 旧工作区的读取错误必须跟着一起过期。即使刚才的读取失败了
     * （state.data 为空），也不能把上一次的错误当成当前项目的结论继续显示。 */
    state.error = '';
    state.diagnostics = [];
    invalidateProjectOperations();
    if (state.view === 'market') closeMarket();
    syncProjects();
    renderNotes();
    renderBody();
  }

  async function load(project, { animate = false } = {}) {
    const token = ++loadToken;
    const badgeContext = skillBadgeContext();
    const badgeRequest = skillBadgeState.request;
    const generation = S.workspaceGeneration;
    /* 背景重读（Pi 就绪、刷新）可能正好发生在项目菜单打开时：菜单会因
     * loading 禁用而收起，读完后把焦点还给触发器，而不是丢到 body。 */
    const restorePickerFocus = projectPicker.isOpen();
    state.loading = true;
    refresh.disabled = true;
    projectPicker.setDisabled(true);
    content.classList.add('is-loading');
    if (!state.data) renderBody();
    const result = await fetchSkills(project === null ? undefined : project);
    if (disposed || token !== loadToken) return;
    state.loading = false;
    refresh.disabled = false;
    projectPicker.setDisabled(false);
    content.classList.remove('is-loading');
    if (!ownsWorkspace(generation)) { markStale(); return; }
    state.stale = false;
    state.loadedGeneration = generation;
    if (!result || result.ok === false) {
      state.data = null;
      state.error = (result && result.error) || '读取技能失败';
      state.diagnostics = (result && result.diagnostics) || [];
      if (result && result.code === 'project-gone') state.project = scoped ? 'none' : null;
    } else {
      state.data = result;
      state.error = '';
      state.diagnostics = [];
      state.project = skillContextProject(result);
      if (state.openId && !(result.skills || []).some((skill) => skill.id === state.openId)) {
        state.openId = '';
        openDetail = null;
      }
    }
    syncScopeCounts();
    syncProjects();
    renderNotes();
    renderBody({ animate, animateExits: animate });
    if (badgeContext.key === skillBadgeContext().key && badgeRequest === skillBadgeState.request
      && skillContextMatchesCurrent(result, project)) {
      // 这次页面读取晚于正在飞行的后台请求，后续刷新也不能再复用那份旧请求。
      skillBadgeState.request++;
      skillBadgeState.pending = null;
      skillBadgeState.pendingKey = '';
      writeSkillBadge(result);
    }
    if (restorePickerFocus && !state.stale) projectPicker.focus();
  }

  /* 工作区换代（切项目 / 重启 pi）后旧清单一律作废，无论上次读取成功与否。
   * 只在上次成功时标记过期，会让一次失败之后切换项目的页面继续停在旧错误上。 */
  const onGeneration = () => { if (disposed) return; loadToken += 1; markStale(); };
  const onConversation = () => {
    if (disposed || !scoped) return;
    state.project = '';
    state.data = null;
    state.error = '';
    state.diagnostics = [];
    state.openId = '';
    state.notice = null;
    state.stale = false;
    state.loading = false;
    detailSeq += 1;
    openDetail = null;
    invalidateProjectOperations();
    if (state.view === 'market') closeMarket();
    syncScopeCounts();
    syncProjects();
    renderNotes();
    renderBody();
    void load('');
  };
  const refreshAfterRestart = () => {
    if (!disposed && !state.stale && ownsWorkspace(state.loadedGeneration)) {
      void load(state.project ?? undefined);
    }
  };
  document.addEventListener('pi-gui:workspace-generation', onGeneration);
  document.addEventListener('pi-gui:git-scope', onConversation);
  document.addEventListener('pi-gui:capability-bridge-ready', refreshAfterRestart);
  syncScopeCounts();
  syncProjects();
  void load(project ?? undefined);

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      skillMotion.dispose();
      invalidateProjectOperations();
      loadToken += 1;
      detailSeq += 1;
      openDetail = null;
      market?.dispose();
      market = null;
      projectPicker.destroy();
      document.removeEventListener('pi-gui:workspace-generation', onGeneration);
      document.removeEventListener('pi-gui:git-scope', onConversation);
      document.removeEventListener('pi-gui:capability-bridge-ready', refreshAfterRestart);
    },
  };
}
