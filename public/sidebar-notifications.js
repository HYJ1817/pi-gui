/* The bell is always an entry point, never an unread counter. Reuse the run's
 * notice projection and move the live connection details, not a stale copy. */
import { $ } from './state.js';
import { renderExtensionNotices } from './extension-notices.js';
import { createAnchoredMenu } from './ui/anchored-menu.js';

export function initSidebarNotifications() {
  const button = $('sidebarNotifications'), home = $('sidebarNoticeHome');
  const content = $('sidebarNoticeContent'), list = $('sidebarNoticeList'), empty = $('sidebarNoticeEmpty');
  if (!button || !home || !content) return;

  const refresh = () => {
    renderExtensionNotices(list, { compact: true });
    empty.hidden = !list.hidden;
  };
  const events = ['pi-gui:extension-notices', 'pi-gui:workspace-generation', 'pi-gui:feedback-context', 'pi-gui:capability-bridge-ready'];
  const panel = createAnchoredMenu({
    anchor: button, role: 'dialog', label: '通知', className: 'sidebar-notice-panel', initialFocus: 'none',
    build(node) {
      node.tabIndex = -1; // Arrow/PageDown scroll long notices. Escape returns to the bell.
      node.append(content);
      refresh();
      for (const type of events) document.addEventListener(type, refresh);
    },
    onClose() {
      for (const type of events) document.removeEventListener(type, refresh);
      list.replaceChildren();
      home.append(content);
    },
  });
  button.onclick = () => {
    if (panel.isOpen()) panel.close();
    else if (panel.open()) panel.element()?.focus({ preventScroll: true });
  };
}
