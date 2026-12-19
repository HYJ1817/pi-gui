import { $ } from './state.js';
import { applicationNotices, subscribeApplicationNotices } from './ui/application-notices.js';
import { createAnchoredMenu } from './ui/anchored-menu.js';
import { createBackgroundTaskNotices } from './background-task-notices.js';

export function initSidebarNotifications({ selected = () => null, fallbackState } = {}) {
  const button = $('sidebarNotifications'), home = $('sidebarNoticeHome');
  const content = $('sidebarNoticeContent'), list = $('sidebarNoticeList'), empty = $('sidebarNoticeEmpty');
  if (!button || !home || !content || !list || !empty) return;

  function render(notices, result) {
    const focused = list.contains(document.activeElement);
    const rows = notices.map(({ text }) => {
      const row = document.createElement('li');
      row.textContent = text;
      return row;
    });
    if (result) {
      const row = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn ghost tiny';
      open.textContent = result.text;
      open.onclick = () => {
        if (!panel.isOpen() || !list.contains(open)) return;
        panel.close();
        result.open();
      };
      row.append(open);
      rows.push(row);
    }
    list.replaceChildren(...rows);
    list.hidden = !rows.length;
    empty.hidden = !list.hidden;
    if (focused) (list.querySelector('button') || panel.element())?.focus({ preventScroll: true });
  }
  const panel = createAnchoredMenu({
    anchor: button, role: 'dialog', label: '通知', className: 'sidebar-notice-panel', initialFocus: 'none',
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
    button.toggleAttribute('data-has-notices', notices.length > 0 || Boolean(result));
    button.toggleAttribute('data-connection-issue', Boolean(offline));
    button.title = offline ? `通知：${offline.text}` : result ? '通知：' + result.text : notices.length ? '通知：有应用提醒' : '通知';
    button.setAttribute('aria-label', button.title);
    if (panel.isOpen()) render(notices, result);
  };
  const tasks = createBackgroundTaskNotices({ selected, changed: refresh, fallbackState });
  const unsubscribe = subscribeApplicationNotices(refresh);
  tasks.restore();
  button.onclick = () => {
    if (panel.isOpen()) panel.close();
    else if (panel.open()) (list.querySelector('button') || panel.element())?.focus({ preventScroll: true });
  };
  return { settledWhileAway: tasks.settledWhileAway, fallbackChanged: tasks.fallbackChanged, dispose() {
    tasks.dispose(); unsubscribe(); panel.destroy(); button.onclick = null;
  } };
}
