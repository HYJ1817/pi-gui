import { appDownloadProgress, appUpdateSnapshot, isNewerAppVersion, requestAppUpdateDownload } from './app-update.js';
import { createIcon } from './ui/icons.js';
import { toast } from './ui/toast.js';

function sidebarState(s) {
  if (!s || !['installed', 'portable'].includes(s.mode) || s.automaticUnsupportedReason === 'platform' ||
      s.automaticUnsupportedReason === 'development' || s.completion?.phase === 'waiting') return null;
  const offersDownload = ['idle', 'failed', 'cancelled'].includes(s.phase);
  const target = offersDownload ? s.discovery?.latestVersion : s.version || s.discovery?.latestVersion;
  if (s.ignoredVersion ? s.ignoredVersion === target : s.ignored) return null;
  if (s.phase === 'downloading') {
    const progress = appDownloadProgress(s);
    return progress ? {kind:'progress', percent:progress.percent, label:`正在下载 ${progress.percent}% · 查看更新详情`}
      : {kind:'unknown', label:'正在获取下载信息 · 查看更新详情'};
  }
  if (s.phase === 'verifying') return {kind:'verifying', label:'正在校验安装包 · 查看更新详情'};
  if (s.phase === 'ready' && isNewerAppVersion(s.version, s.currentVersion)) {
    // Even when a newer release exists, explain the cached package on the info page first.
    return {kind:'ready', label:`v${s.version} 已校验 · 查看更新详情`};
  }
  if (!offersDownload || s.discovery?.status !== 'available' || !isNewerAppVersion(target, s.currentVersion)) return null;
  // An older transaction may still be marked failed after a newer release is found.
  const retry = s.pausedVersion === target || ((!s.version || s.version === target) && (s.phase !== 'idle' || s.paused));
  return {kind:retry ? 'retry' : 'download', target};
}

const glyphs = {download:'arrowDown', starting:'arrowDown', progress:'arrowDown', unknown:'arrowDown', verifying:'clock', ready:'check', retry:'refresh'};

// Shell-lifetime button. Snapshot pushes only repaint it; never initiate a download here.
export function bindSidebarUpdate(button, {openDetails, returnFocus}) {
  const fill = button.querySelector('.sidebar-update-fill');
  let icon = button.querySelector('[data-icon]'), pending = null, failedFor = null;
  const current = () => typeof globalThis.piGuiDesktop?.appUpdate?.download === 'function' ? sidebarState(appUpdateSnapshot()) : null;
  function paint() {
    const view = current();
    if (pending && pending.target !== view?.target) pending.stale = true;
    if (failedFor !== view?.target) failedFor = null;
    if (!view) {
      if (button.ownerDocument.activeElement === button) returnFocus();
      button.hidden = true;
      return;
    }
    let {kind, label} = view;
    if (view.target) {
      if (pending) { kind = 'starting'; label = pending.stale ? '正在等待上一次下载请求结束' : '正在请求下载更新'; }
      else if (kind === 'retry' || failedFor) { kind = 'retry'; label = `重新下载 v${view.target}`; }
      else label = `下载 Pi GUI v${view.target}`;
    }
    if (glyphs[kind] !== icon.dataset.icon) {
      const next = createIcon(glyphs[kind], {ownerDocument:button.ownerDocument});
      icon.replaceWith(next); icon = next;
    }
    if (view.percent !== undefined) fill.setAttribute('stroke-dashoffset', String(100 - view.percent));
    button.dataset.state = kind;
    button.title = label;
    button.setAttribute('aria-label', label);
    if (kind === 'starting') button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
    button.hidden = false;
  }
  button.addEventListener('click', async () => {
    const view = current();
    if (!view || button.hidden) return;
    if (!view.target) { openDetails(); return; }
    if (pending) return;
    const attempt = {target:view.target, stale:false};
    pending = attempt; failedFor = null; paint();
    function reportFailure() {
      if (attempt.stale || current()?.target !== attempt.target) return;
      failedFor = attempt.target;
      toast(`v${attempt.target} 下载请求失败，可从侧栏重试。`, 'warning', {
        action: { label: '查看详情', run: openDetails },
      });
    }
    try {
      const result = await requestAppUpdateDownload();
      if (result?.ok === false && result.code !== 'cancelled') reportFailure();
    } catch {
      reportFailure();
    } finally {
      pending = null;
      paint();
    }
  });
  return paint;
}
