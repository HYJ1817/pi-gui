import { captureSecondaryPresentation, openSecondarySurface } from './ui/secondary-surface.js';
import { createPaneHeader } from './right-pane.js';
import { artifactIconButton } from './html-artifact-controls.js';

const active = new WeakMap();

/** Borrow live nodes with an atomic DOM move. append/remove would reload the
 * iframe. The inline wrapper remains connected and retains conversation owner
 * and timeline disposal; the pane owns only this temporary presentation. */
export function createHtmlWidgetPanel({ wrapper, nodes, document: doc, id, title,
  isCurrent, present, report, onChange = () => {} }) {
  let surface = null, root = null, opening = false, disposed = false, sequence = 0;
  const markers = nodes.map(node => { const marker = doc.createComment('widget-inline'); node.before(marker); return marker; });
  const placeholder = doc.createElement('button');
  placeholder.type = 'button'; placeholder.className = 'btn ghost tiny html-widget-return';
  placeholder.textContent = '正在右侧查看 · 返回消息'; placeholder.hidden = true; wrapper.append(placeholder);
  function sync() {
    if (!root) return;
    for (const key of ['state', 'artifactId', 'capped']) {
      if (wrapper.dataset[key] !== undefined) root.dataset[key] = wrapper.dataset[key];
    }
    root.setAttribute('aria-busy', wrapper.getAttribute('aria-busy') || 'false');
  }
  function restore() {
    if (active.get(doc) === api) active.delete(doc);
    if (!root) return;
    for (let index = 0; index < nodes.length; index++) {
      const marker = markers[index];
      if (!marker.parentNode) continue;
      if (wrapper.isConnected && nodes[index].isConnected && typeof marker.parentNode.moveBefore === 'function') {
        marker.parentNode.moveBefore(nodes[index], marker.nextSibling);
      } else marker.parentNode.insertBefore(nodes[index], marker.nextSibling); // teardown after owner removal
    }
    placeholder.hidden = true; delete wrapper.dataset.panel;
    root = null;
    if (!disposed && isCurrent()) void present(false);
    onChange(false);
  }
  function close() {
    const preparing = opening && !root;
    ++sequence; opening = false;
    const previous = surface; surface = null;
    restore(); previous?.close();
    if (preparing && !disposed && isCurrent()) void present(false);
  }
  function returnToMessage() {
    close();
    wrapper.querySelector('.html-widget-panel-toggle')?.focus({ preventScroll: true });
  }
  async function open() {
    if (disposed || !isCurrent() || opening || wrapper.dataset.state !== 'ready') return false;
    if (surface?.isCurrent()) { surface.activate(); return true; }
    if (typeof wrapper.moveBefore !== 'function') { report('当前浏览器无法保留页面交互状态，请使用全屏查看。'); return false; }
    // Reserve the pane before requesting the frame's scroll bookmark. If two
    // documents reply out of order only the latest user intent may mount.
    active.get(doc)?.close(); active.set(doc, api);
    const captured = ++sequence, sameWorkspace = captureSecondaryPresentation(); opening = true;
    try {
      const prepared = await present(true);
      if (captured !== sequence) return false;
      if (!prepared || disposed || !isCurrent() || !sameWorkspace() || wrapper.closest('[hidden]')) {
        close(); return false;
      }
      surface = openSecondarySurface('html-widget-' + id, (host, instance) => {
        const back = artifactIconButton(doc, 'close', '返回消息中的组件'); back.onclick = returnToMessage;
        const head = createPaneHeader({ title, actions: [back] });
        root = doc.createElement('div'); root.className = 'html-artifact html-widget-panel';
        host.classList.add('html-widget-surface'); host.append(head.el, root);
        sync();
        const bar = nodes.find(node => node.classList.contains('html-widget-bar'));
        if (bar) {
          head.title.parentNode.moveBefore(bar, head.title);
          head.title.remove();
        }
        for (const node of nodes) if (node !== bar) root.moveBefore(node, null);
        placeholder.hidden = false; wrapper.dataset.panel = 'true';
        instance.onDispose(() => { surface = null; back.onclick = null; restore(); });
        instance.onVisibility(visible => {
          onChange(visible);
          if (!visible) queueMicrotask(() => { if (surface === instance && !instance.isVisible()) close(); });
        });
      }, { label: title, temporary: true });
      if (!surface) { close(); report('右侧面板已满，请关闭一个标签后重试。'); return false; }
      onChange(true); return true;
    } catch {
      if (captured !== sequence) return false;
      close(); report('右侧面板暂时不可用，已保留消息中的组件。'); return false;
    } finally { if (captured === sequence) opening = false; }
  }
  placeholder.onclick = returnToMessage;
  const api = { open, close, sync, isOpen: () => Boolean(root),
    dispose() { if (disposed) return; disposed = true; close(); placeholder.onclick = null; placeholder.remove(); for (const marker of markers) marker.remove(); },
  };
  return api;
}
