import { iconMarkup } from './ui/icons.js';
import { S } from './state.js';
import { uiText } from './ui-language.js';
import { activateProject, fetchWorktrees, worktreeAction } from './api.js';
import { openModal, closeModal, confirmModal, dismissConfirm } from './ui/modal.js';
import { openActionMenu, closeActionMenu, MENU_ICONS } from './ui/action-menu.js';
import { openRuntimeSessions } from './runtime-sessions.js';

const healthLabels = { healthy: '可用', missing: '目录已丢失', unavailable: '身份无法确认', changed: '分支已变化', locked: 'Git 已锁定', creating: '创建未完成' };
function node(tag, className, text) {
  const e = document.createElement(tag); if (className) e.className = className; if (text !== undefined) e.textContent = text; return e;
}
function button(text, run, className = 'btn') { const b = node('button', className, text); b.type = 'button'; b.onclick = run; return b; }

// This is an explicit Classic activation, independent of sidebar browsing.
// As with a managed open, losing the receipt cannot justify another write.
async function openMainWorkspace(cwd) {
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => resolve({ ok: false, network: true, timedOut: true }), 10000);
  });
  try { return await Promise.race([activateProject(cwd), deadline]); }
  finally { clearTimeout(timer); }
}

// One existing runtime, explicit workspace identity. No child is spawned by listing.
export function openWorktreeManager(project, { activateWorkspace } = {}) {
  let alive = true, busy = false, confirming = false, order = 0, contextGeneration;
  const generation = S.workspaceGeneration;
  const current = () => alive && generation === S.workspaceGeneration;
  const switched = () => { if (alive && !current()) closeModal(); };
  const navigationEvents = ['pi-gui:workspace-generation'];
  for (const name of navigationEvents) document.addEventListener(name, switched);
  openModal((card, close) => {
    card.classList.add('wide', 'wt-manager');
    card.setAttribute('aria-label', '工作区管理');
    const head = node('div', 'wt-head');
    const headRuntime = button(uiText('独立会话', 'Isolated sessions'), () => { close(); openRuntimeSessions(project); });
    headRuntime.classList.add('ghost');
    const headClose = button(uiText('关闭', 'Close'), close);
    headClose.classList.add('ghost');
    head.append(node('h3', '', '工作区管理'), headRuntime, headClose);
    card.append(head);
    card.append(node('p', 'modal-desc', `${project.name || '项目'} · 独立会话须使用不同工作区。`));
    const notice = node('div', 'wt-notice'); notice.setAttribute('role', 'status'); card.append(notice);
    const list = node('div', 'wt-list'); card.append(list);
    const form = node('form', 'wt-form');
    const source = node('input'); source.value = 'HEAD'; source.maxLength = 200;
    const branch = node('input'); branch.placeholder = '自动生成独立分支'; branch.maxLength = 160;
    for (const [text, input] of [['源提交 / 本地分支', source], ['新分支（可选）', branch]]) {
      const label = node('label'); label.append(node('span', '', text), input); form.append(label);
    }
    const createButton = button('创建工作区', () => create()); createButton.classList.add('primary'); form.append(createButton);
    form.onsubmit = e => { e.preventDefault(); void create(); }; card.append(form);
    function lock(value) {
      busy = value;
      for (const b of card.querySelectorAll('button, input')) {
        if (b !== head.lastChild) b.disabled = value || b.dataset.unavailable === 'true';
      }
      createButton.disabled = busy || !Number.isInteger(contextGeneration);
    }
    function error(result) { notice.textContent = result?.error || '操作未完成，请刷新重试。'; }
    async function openWorkspace(row, trigger) {
      if (busy || !current() || !activateWorkspace || !Number.isInteger(contextGeneration)) return;
      const expected = contextGeneration;
      lock(true);
      trigger.setAttribute('aria-busy', 'true');
      notice.textContent = uiText('正在打开工作区…', 'Opening worktree…');
      async function submitOpen() {
        // Queued opens may still be dismissed. After dispatch, the server can
        // commit the switch even if the user closes the dialog or aborts fetch.
        card.setAttribute('aria-busy', 'true');
        headClose.disabled = true;
        card.focus();
        const preserveFocusOnMask = event => {
          if (event.target === document.querySelector('#modal')) event.preventDefault();
        };
        document.addEventListener('mousedown', preserveFocusOnMask, true);
        try {
          if (row.kind === 'main') return await openMainWorkspace(row.cwd);
          return await worktreeAction('open', { id: row.id, epoch: row.epoch }, expected);
        } finally {
          document.removeEventListener('mousedown', preserveFocusOnMask, true);
          if (current()) {
            card.removeAttribute('aria-busy');
            headClose.disabled = false;
          }
        }
      }
      try {
        const result = await activateWorkspace(row, submitOpen, current);
        if (result?.staleIntent) { notice.textContent = ''; return; }
        if (!current()) return;
        if (result === false || result?.ok === true) return close();
        if (!result || result.network || typeof result.ok !== 'boolean') {
          await load(uiText('打开结果未知，请核对当前工作区。', 'Open result unknown. Check the current worktree. '), true);
        } else if (result.code === 'active_sessions') {
          notice.textContent = uiText(result.error || '请在「独立会话」中逐一选择「关闭会话」后重试。',
            'Open sessions block switching, even when idle. In Isolated sessions, choose Close session for each open session and try again.');
        } else error(result);
      } finally {
        if (current()) {
          trigger.removeAttribute('aria-busy');
          lock(false);
          if (document.activeElement === document.body || document.activeElement === card) {
            (trigger.isConnected ? trigger : headClose).focus();
          }
        }
      }
    }
    async function action(name, row, extra = {}) {
      if (busy || !current() || !Number.isInteger(contextGeneration)) return; lock(true);
      try {
        const result = await worktreeAction(name, { id: row.id, epoch: row.epoch, ...extra }, contextGeneration);
        if (!current()) return;
        if (!result || result.network) await load(uiText('操作结果未知，请核对工作区。', 'Result unknown. Check the worktrees. '), true);
        else if (!result.ok) error(result);
        else if (name === 'remove') await load(uiText('工作区已移除。', 'Worktree removed. '));
        else await load(extra.archived ? uiText('工作区已归档。', 'Worktree archived. ') : uiText('工作区已取消归档。', 'Worktree unarchived. '));
      } finally { if (current()) {
        lock(false);
        if (document.activeElement === document.body) {
          const refreshed = [...list.querySelectorAll('.wt-row')].find(e => e.dataset.workspaceId === row.id);
          (refreshed?.querySelector('.row-action-trigger:not([disabled])') || head.lastChild).focus();
        }
      } }
    }
    async function create() {
      if (busy || !current() || !Number.isInteger(contextGeneration)) return;
      lock(true); notice.textContent = '';
      try {
        const args = { project: project.path, source: source.value.trim() || 'HEAD' };
        if (branch.value.trim()) args.branch = branch.value.trim();
        const plan = await worktreeAction('prepare', args, contextGeneration);
        if (!current()) return; if (!plan?.ok) return error(plan);
        confirming = true;
        const accepted = await confirmModal({ title: '创建独立工作区', okText: '创建工作区',
          message: `${plan.plan.branch}\n基于 ${plan.plan.sourceHash.slice(0, 12)}。${plan.plan.mainDirty ? '主工作区有未提交修改，这些修改不会复制到新工作区。' : '新工作区只包含选定提交。'}不自动 stash/reset，不改变主工作区；会占用额外磁盘空间。` });
        confirming = false; if (!accepted || !current()) return;
        const result = await worktreeAction('create', { nonce: plan.nonce }, contextGeneration);
        if (!current()) return;
        if (!result || result.network) await load(uiText('创建结果未知，请核对工作区。', 'Creation result unknown. Check the worktrees. '), true);
        else if (!result.ok) error(result);
        else { branch.value = ''; await load(uiText('工作区已创建。', 'Worktree created. ')); }
      } finally { if (current()) { lock(false); if (document.activeElement === document.body) createButton.focus(); } }
    }
    async function load(receipt = '', uncertain = false) {
      // Only a fresh inventory authorizes another action. A successful write
      // and its subsequent refresh have independent outcomes.
      if (uncertain) notice.textContent = receipt;
      contextGeneration = undefined;
      createButton.disabled = true;
      const request = ++order;
      const result = await fetchWorktrees(project.path);
      if (!current() || request !== order) return;
      const retrying = Boolean(list.querySelector('.wt-retry'));
      list.replaceChildren();
      if (!result?.ok || !Number.isInteger(result.contextGeneration) || !Array.isArray(result.items)) {
        notice.textContent = receipt + uiText('工作区列表读取失败，请重试。', 'Could not refresh the worktree list. Try again.');
        const retry = button(uiText('重试', 'Retry'), () => {
          retry.disabled = true;
          void load(receipt, uncertain);
        }, 'btn wt-retry');
        list.append(retry);
        if (retrying || busy) retry.focus();
        return;
      }
      notice.textContent = uncertain ? receipt : '';
      contextGeneration = result.contextGeneration;
      createButton.disabled = busy;
      if (retrying) createButton.focus();
      for (const row of result.items) {
        const item = node('div', 'wt-row'), info = node('div', 'wt-info'); item.dataset.workspaceId = row.id;
        info.append(node('div', 'wt-name', row.kind === 'main' ? '主工作区' : row.branch || '未命名工作区'));
        info.append(node('div', 'modal-desc', [row.kind === 'external' ? '外部工作区 · 仅查看' : healthLabels[row.health] || row.health,
          row.archived ? '已归档' : '', row.current ? '当前' : ''].filter(Boolean).join(' · ')));
        item.append(info);
        if (row.kind !== 'external') {
          const usable = row.health === 'healthy' && !row.archived && !row.current;
          const open = button(row.current ? '当前' : uiText('打开', 'Open'), () => openWorkspace(row, open));
          open.classList.add('ghost'); open.dataset.unavailable = String(!usable); open.disabled = busy || !usable; item.append(open);
          if (row.kind === 'managed') {
            const menu = button('', () => openActionMenu(menu, [
              { label: '独立会话', disabled: row.health !== 'healthy' || row.archived || row.current, onClick: () => { close(); openRuntimeSessions(project, row); } },
              { label: row.archived ? '取消归档' : '归档', icon: MENU_ICONS.archive, disabled: row.current, onClick: () => action('archive', row, { archived: !row.archived }) },
              ...(row.health !== 'healthy' ? [{ label: '以此分支新建', onClick: () => { source.value = row.branch; source.focus(); } }] : []),
              { label: '移除工作区', icon: MENU_ICONS.trash, danger: true, disabled: row.current || row.health !== 'healthy', onClick: async () => {
                confirming = true; const yes = await confirmModal({ title: '移除工作区', message: '仅移除已合并且干净的受控工作区。分支保留；有未提交或 ignored 文件时将拒绝。', okText: '移除工作区', danger: true });
                confirming = false; if (yes && current()) await action('remove', row);
              } },
            ]), 'row-action-trigger');
            menu.setAttribute('aria-label', `${row.branch} 的操作`); item.append(menu);
            menu.innerHTML = iconMarkup('more');
          }
        }
        list.append(item);
      }
    }
    void load();
  }, () => {
    alive = false; order++;
    for (const name of navigationEvents) document.removeEventListener(name, switched);
    closeActionMenu(); if (confirming) dismissConfirm();
  });
}
