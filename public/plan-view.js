import { iconMarkup } from './ui/icons.js';
/* 任务列表的 DOM 层。
 *
 * 只认 plan-model.normalizePlan() 的结果。所有任务标题都走 textContent；
 * 唯一的 innerHTML 是本文件里写死的状态图标常量，不含任何外部文本。
 *
 * 更新策略：按稳定 id 复用 <li>，只改真正变化的文字 / 状态 / 顺序。
 * 流式期间计划可能连续更新十几次，整表 replaceChildren() 会让滚动位置和
 * 键盘焦点一起跳；这里只动变化的节点。用户手动折叠后，后续更新不碰
 * aria-expanded / hidden —— 展开状态属于用户，不属于数据。
 */

import { planStatusLabel } from './plan-model.js';
import { createDisclosureMotion } from './ui/disclosure-motion.js';

const ICON = {
  pending: iconMarkup('pending'),
  in_progress: iconMarkup('progress'),
  completed: iconMarkup('check'),
  failed: iconMarkup('close'),
  cancelled: iconMarkup('minus'),
};

let planId = 0;

function setText(node, value) {
  const next = String(value ?? '');
  if (node.textContent !== next) node.textContent = next;
}

function createRow() {
  const row = document.createElement('li');
  row.className = 'plan-item';
  const icon = document.createElement('span');
  icon.className = 'plan-icon';
  const title = document.createElement('span');
  title.className = 'plan-text';
  const state = document.createElement('span');
  state.className = 'plan-state';
  row.append(icon, title, state);
  row._planRow = { icon, title, state, status: null, iconStatus: null };
  return row;
}

function updateRow(row, task, stalled) {
  const p = row._planRow;
  row.dataset.status = task.status;
  row.dataset.retained = task.retained ? 'true' : 'false';
  const label = planStatusLabel(task.status);
  row.setAttribute('aria-label', `${task.title}，${label || '状态未知'}`);
  if (p.iconStatus !== task.status) {
    p.iconStatus = task.status;
    p.icon.innerHTML = ICON[task.status] || ICON.pending;
  }
  setText(p.title, task.title);
  /* 完成与待处理不额外挂状态文字：一个干净的对勾 / 低对比圆点已经说明了，
   * 右侧再写「已完成 / 待处理」只会让列表变吵。失败、取消、进行中必须写。 */
  p.stalled = stalled;
  setText(p.state, stateTextFor(task, stalled));
}

function stateTextFor(task, stalled) {
  if (task.status === 'in_progress' && stalled) return '未完成';
  return ['in_progress', 'failed', 'cancelled'].includes(task.status) ? planStatusLabel(task.status) : '';
}

/** 执行已经结束但计划里仍有 in_progress：不伪造 completed，也不继续显示「进行中」。
 *  数据状态保持扩展最后一次真实上报的值，只把**展示文案**改成「未完成」。 */
export function setPlanStalled(card, stalled, unconfirmed = '') {
  const p = card?._plan;
  if (!p) return;
  const value = stalled === true;
  // Transport loss pauses the pulse, but unlike a settled turn it is not
  // evidence that a task was left unfinished.
  p.unconfirmed = unconfirmed;
  card.toggleAttribute('data-unconfirmed', Boolean(unconfirmed));
  card.dataset.stalled = String(value || Boolean(unconfirmed));
  for (const row of p.rows.values()) {
    const status = row.dataset.status;
    if (status !== 'in_progress') continue;
    const label = unconfirmed || stateTextFor({ status }, value);
    setText(row._planRow.state, label);
    row.setAttribute('aria-label', `${row._planRow.title.textContent}，${label}`);
  }
  syncNow(card);
}

/* 折叠后的摘要：真实完成数 + 当前 in_progress 任务的短标题。
 * 展开时列表本身已经显示了当前任务，标题不再重复；折叠时才显示。
 * 执行已结束但任务仍 in_progress 时用「未完成」，不冒充「正在执行」。 */
function syncNow(card) {
  const p = card?._plan;
  if (!p) return;
  const task = p.currentTask;
  if (!task) {
    p.now.hidden = true;
    setText(p.now, '');
    p.now.removeAttribute('title');
    return;
  }
  p.now.hidden = false;
  const stalled = card.dataset.stalled === 'true';
  setText(p.now, `${p.unconfirmed || (stalled ? '未完成' : '正在执行')}：${task.title}`);
  p.now.title = task.title;
}

export function renderPlan(plan) {
  const card = document.createElement('section');
  card.className = 'plan-card';
  card.setAttribute('aria-label', '任务列表');

  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'plan-head';
  head.setAttribute('aria-expanded', 'true');

  const title = document.createElement('span');
  title.className = 'plan-title';
  title.textContent = '任务列表';
  const count = document.createElement('span');
  count.className = 'plan-count';
  const now = document.createElement('span');
  now.className = 'plan-now';
  now.hidden = true;
  const chev = document.createElement('span');
  chev.className = 'plan-chev';
  chev.innerHTML = iconMarkup('chevronRight');
  head.append(title, count, now, chev);

  const list = document.createElement('ol');
  list.className = 'plan-list';
  list.id = 'plan-list-' + ++planId;
  head.setAttribute('aria-controls', list.id);

  card.append(head, list);
  card._plan = { head, count, now, list, rows: new Map(), collapsed: false, currentTask: null };
  const disclosure = createDisclosureMotion(list, { anchor: head, container: card });

  head.addEventListener('click', () => {
    const p = card._plan;
    if (!p) return;
    disclosure.run(() => {
      p.collapsed = !p.collapsed;
      list.hidden = p.collapsed;
      head.setAttribute('aria-expanded', String(!p.collapsed));
    }, { animate: card._plan.automatic !== true });
  });

  updatePlan(card, plan);
  return card;
}

/** 就地更新。返回是否真的应用了这个 plan。 */
export function updatePlan(card, plan) {
  const p = card?._plan;
  if (!p || !plan || !Array.isArray(plan.tasks) || !plan.tasks.length) return false;

  const countText = `${plan.completed}/${plan.total}`;
  setText(p.count, countText);
  p.count.setAttribute('aria-label', `已完成 ${countText}`);

  const stalled = card.dataset.stalled === 'true';
  p.currentTask = plan.tasks.find(task => task.status === 'in_progress') || null;
  const wanted = new Set();
  plan.tasks.forEach((task, index) => {
    wanted.add(task.id);
    let row = p.rows.get(task.id);
    if (!row) {
      row = createRow();
      p.rows.set(task.id, row);
    }
    updateRow(row, task, stalled);
    const current = p.list.children[index];
    if (current !== row) p.list.insertBefore(row, current || null);
  });

  for (const [id, row] of p.rows) {
    if (wanted.has(id)) continue;
    row.remove();
    p.rows.delete(id);
  }

  p.list.hidden = p.collapsed === true;
  p.head.setAttribute('aria-expanded', String(!p.collapsed));
  syncNow(card);
  return true;
}
