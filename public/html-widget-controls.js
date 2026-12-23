import { artifactIconButton } from './html-artifact-controls.js';
import { openActionMenu, closeActionMenu } from './ui/action-menu.js';

export function createHtmlWidgetControls({ document: doc, reference, onSelect, onPanel, onRetry }) {
  const node = doc.createElement('div'); node.className = 'html-widget-bar';
  node.setAttribute('role', 'group'); node.setAttribute('aria-label', '组件版本与查看方式');
  const title = doc.createElement('span'); title.className = 'html-widget-title'; title.textContent = reference.title;
  const version = doc.createElement('button'); version.type = 'button'; version.className = 'btn ghost tiny';
  version.setAttribute('aria-haspopup', 'menu');
  const latest = doc.createElement('button'); latest.type = 'button'; latest.className = 'btn ghost tiny'; latest.hidden = true;
  latest.textContent = '返回最新';
  const retry = doc.createElement('button'); retry.type = 'button'; retry.className = 'btn tiny'; retry.hidden = true; retry.textContent = '重试发送';
  const panel = artifactIconButton(doc, 'panel', '在右侧面板查看组件', 'html-widget-panel-toggle');
  let current = reference, newest = reference, versions = [reference], disposed = false;
  function update(ref = current, info) {
    current = ref;
    if (info) { newest = info.latest; versions = info.versions; title.textContent = info.title; }
    version.textContent = 'v' + current.widgetVersion;
    version.setAttribute('aria-label', `查看组件版本，当前第 ${current.widgetVersion} 版`);
    version.disabled = versions.length <= 1;
    latest.hidden = current.id === newest.id; node.dataset.historical = String(current.id !== newest.id);
  }
  version.onclick = () => openActionMenu(version, [...versions].sort((a, b) => b.widgetVersion - a.widgetVersion).map(ref => ({
    label: `v${ref.widgetVersion}${ref.id === newest.id ? ' · 最新' : ''}${ref.id === current.id ? ' · 当前' : ''}`,
    onClick: () => { if (!disposed) onSelect(ref, ref.id !== newest.id); },
  })));
  latest.onclick = () => onSelect(newest, false); panel.onclick = onPanel;
  retry.onclick = async () => {
    if (retry.disabled) return; retry.disabled = true; retry.setAttribute('aria-busy', 'true');
    try { await onRetry(); } finally { if (!disposed) { retry.disabled = false; retry.removeAttribute('aria-busy'); } }
  };
  node.append(title, version, latest, retry, panel); update();
  return { node, panel, update, setRetry: value => { retry.hidden = !value; },
    dispose() { disposed = true; if (version.getAttribute('aria-expanded') === 'true') closeActionMenu({ restoreFocus: false });
      for (const button of [version, latest, retry, panel]) button.onclick = null; },
  };
}
