import { $ } from './state.js';
import { applicationNotices, subscribeApplicationNotices } from './ui/application-notices.js';
import { createAnchoredMenu } from './ui/anchored-menu.js';
import { createBackgroundTaskNotices } from './background-task-notices.js';

export function initSidebarNotifications({ selected = () => null, fallbackState, reminders = null } = {}) {
  const button = $('sidebarNotifications'), home = $('sidebarNoticeHome');
  const content = $('sidebarNoticeContent'), list = $('sidebarNoticeList'), empty = $('sidebarNoticeEmpty');
  if (!button || !home || !content || !list || !empty) return;
  const title = content.querySelector('.sidebar-notice-title');
  const defaultTitle = title?.textContent;
  const actions = new WeakMap();

  function render(notices, result) {
    const reminderEntries = reminders?.entries?.() || [];
    if (title) title.textContent = (result || reminderEntries.length) && !notices.length ? '待我处理' : defaultTitle;
    const focused = list.contains(document.activeElement);
    const previous = actions.get(document.activeElement);
    let restoreFocus;
    const rows = notices.map(({ text }) => {
      const row = document.createElement('li');
      row.textContent = text;
      return row;
    });
    const groups = [...(result?.groups || [])];
    if (reminderEntries.length) groups.splice(groups[0]?.label === '待审批' ? 1 : 0, 0, {
      label: '任务提醒',
      entries: reminderEntries.map(entry => ({ label: entry.label, open: entry.open })),
    });
    for (const group of groups) {
      const heading = document.createElement('li');
      heading.className = 'sidebar-notice-group';
      heading.textContent = `${group.label}（${group.entries.length}）`;
      rows.push(heading);
      group.entries.forEach((entry, index) => {
        const row = document.createElement('li');
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'btn ghost tiny sidebar-notice-action';
        const suffix = group.entries.length > 1 ? ` ${index + 1}` : '';
        open.textContent = `打开${entry.label}会话${suffix}`;
        actions.set(open, entry.open);
        if (previous === entry.open) restoreFocus = open;
        open.onclick = () => {
          if (!panel.isOpen() || !list.contains(open)) return;
          panel.close();
          entry.open();
        };
        row.append(open);
        rows.push(row);
      });
    }
    list.replaceChildren(...rows);
    list.hidden = !rows.length;
    empty.hidden = !list.hidden;
    if (focused) (restoreFocus || panel.element())?.focus();
  }
  const panel = createAnchoredMenu({
    anchor: button, role: 'dialog', label: '通知', className: 'sidebar-notice-panel', initialFocus: 'none', tabBehavior: 'within',
    build(node) {
      node.dataset.materialKind = 'composer';
      node.tabIndex = -1;
      node.append(content);
      render(applicationNotices(), tasks.summary());
    },
    onAfterClose() {
      home.append(content);
      list.replaceChildren();
    },
  });
  const refresh = () => {
    const notices = applicationNotices();
    const result = tasks.summary();
    const offline = notices.find(item => item.key === 'transport');
    const reminderEntries = reminders?.entries?.() || [];
    button.toggleAttribute('data-has-notices', notices.length > 0 || Boolean(result) || reminderEntries.length > 0);
    button.toggleAttribute('data-connection-issue', Boolean(offline));
    button.title = offline ? `通知：${offline.text}` : reminderEntries.length ? '通知：' + reminderEntries.length + ' 个任务提醒'
      : result ? '通知：' + result.text : notices.length ? '通知：有应用提醒' : '通知';
    button.setAttribute('aria-label', button.title);
    if (panel.isOpen()) render(notices, result);
  };
  const tasks = createBackgroundTaskNotices({ selected, changed: refresh, fallbackState, reminders });
  const unsubscribe = subscribeApplicationNotices(refresh);
  const unsubscribeReminders = reminders?.subscribe?.(refresh);
  tasks.restore();
  button.onclick = () => {
    if (panel.isOpen()) panel.close();
    else if (panel.open()) (list.querySelector('button') || panel.element())?.focus({ preventScroll: true });
  };
  return { settledWhileAway: tasks.settledWhileAway, fallbackChanged: tasks.fallbackChanged,
    openNext: tasks.openNext,
    dispose() {
      tasks.dispose(); unsubscribe(); unsubscribeReminders?.(); panel.destroy(); button.onclick = null;
    } };
}
