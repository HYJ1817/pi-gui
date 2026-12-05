import { $ } from './state.js';
import { applicationNotices, subscribeApplicationNotices } from './ui/application-notices.js';
import { createAnchoredMenu } from './ui/anchored-menu.js';

export function initSidebarNotifications() {
  const button = $('sidebarNotifications'), home = $('sidebarNoticeHome');
  const content = $('sidebarNoticeContent'), list = $('sidebarNoticeList'), empty = $('sidebarNoticeEmpty');
  if (!button || !home || !content || !list || !empty) return;

  function render(notices) {
    list.replaceChildren(...notices.map(({ text }) => {
      const row = document.createElement('li');
      row.textContent = text;
      return row;
    }));
    list.hidden = !notices.length;
    empty.hidden = !list.hidden;
  }
  const panel = createAnchoredMenu({
    anchor: button, role: 'dialog', label: '通知', className: 'sidebar-notice-panel', initialFocus: 'none',
    build(node) {
      node.dataset.materialKind = 'composer';
      node.tabIndex = -1;
      node.append(content);
      render(applicationNotices());
    },
    onAfterClose() {
      home.append(content);
      list.replaceChildren();
    },
  });
  const refresh = () => {
    const notices = applicationNotices();
    const offline = notices.find(item => item.key === 'transport');
    button.toggleAttribute('data-has-notices', notices.length > 0);
    button.toggleAttribute('data-connection-issue', Boolean(offline));
    button.title = offline ? `通知：${offline.text}` : notices.length ? '通知：有应用提醒' : '通知';
    button.setAttribute('aria-label', button.title);
    if (panel.isOpen()) render(notices);
  };
  const unsubscribe = subscribeApplicationNotices(refresh);
  refresh();
  button.onclick = () => {
    if (panel.isOpen()) panel.close();
    else if (panel.open()) panel.element()?.focus({ preventScroll: true });
  };
  return () => { unsubscribe(); panel.destroy(); button.onclick = null; };
}
