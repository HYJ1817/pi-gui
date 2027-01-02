import { resourceEl as el } from './ui/resource-dom.js';
import { createIcon } from './ui/icons.js';
import { uiText as t } from './ui-language.js';
import { reviewerName } from './agent-model-list.js';

const name = id => id === 'pi-runtime' ? 'Pi' : reviewerName(id);
const available = row => row?.state === 'available' && !!row.ticket;
const updating = () => t('正在更新…', 'Updating…');
function explanation(row) {
  if (row?.state === 'running') return updating();
  if (row?.state === 'error') return t('未能检查更新，请刷新重试。', 'Update check failed. Refresh to retry.');
  if (!row?.latest) return '';
  if (row.state === 'incompatible') return t('当前协议不支持 ', 'Unsupported by this protocol: ') + 'v' + row.latest;
  if (row.state === 'manual') return t('请手动更新至 ', 'Update manually to ') + 'v' + row.latest;
  return available(row) ? t('更新至 ', 'Update to ') + 'v' + row.latest : '';
}
function failure(state) {
  if (state === 'busy') return t('正在使用，请稍后重试', 'In use. Retry later');
  if (state === 'stale') return t('安装或会话已变化，请刷新', 'Installation or session changed. Refresh');
  if (state === 'timeout') return t('更新超时，请刷新核对版本', 'Timed out. Refresh to verify');
  if (state === 'unverified') return t('未能验证新版本', 'New version unverified');
  return t('更新失败，请刷新重试', 'Update failed. Refresh to retry');
}

function confirmation(rows) {
  const pi = rows.find(row => row.id === 'pi-runtime');
  const lines = [];
  if (rows.some(row => row.kind === 'npm')) lines.push(t('将更新本机已有的全局 npm 安装。', 'Updates the existing global npm installations.'));
  if (rows.some(row => row.kind === 'native')) lines.push(t('将使用 Claude 官方安装程序。', 'Uses the official Claude installer.'));
  if (pi) {
    lines.push(t('更新期间会暂时停止当前 Pi 进程，完成后自动重新启动。不会更新 Extension、模型目录或 Node。',
      'Pi will stop temporarily and restart. Extensions, model catalogs and Node will not be updated.'));
    if (pi.unverified) lines.push(t('这个 Pi 版本尚未经过 Pi GUI 的完整兼容验收。更新后会重新进行能力探测，未知能力会安全降级。',
      'This Pi version has not been fully tested. Features will be checked again after the update.'));
  }
  return {
    title: rows.length > 1 ? t('更新全部可用的提供方？', 'Update all available providers?') :
      t('更新 ', 'Update ') + name(rows[0].id) + t('？', '?'),
    message: lines.join('\n'),
    details: rows.map(row => ({ label: name(row.id), text: 'v' + row.current + ' → v' + row.latest })),
    okText: t('更新', 'Update'), cancelText: t('取消', 'Cancel'),
  };
}

// A confirmed batch belongs to this app window. Reopening settings during
// an install waits for its receipt before probing executables being replaced.
let batch;
async function applyBatch(owner, targets, progress) {
  const results = [];
  // Pi is last because its update restarts the session's runtime.
  const ordered = [...targets.filter(row => row.id !== 'pi-runtime'), ...targets.filter(row => row.id === 'pi-runtime')];
  for (const row of ordered) {
    row.state = 'running';
    progress(row.id);
    let state = 'stale';
    if (owner.current()) {
      try { ({ state } = await owner.updates('apply', { ticket: row.ticket, confirm: true })); }
      catch { state = 'failed'; }
    }
    row.state = state;
    results.push({ id: row.id, state });
  }
  const updated = results.filter(item => item.state === 'updated').map(item => name(item.id));
  const failed = results.filter(item => item.state !== 'updated');
  return [...(updated.length ? [t('已更新 ', 'Updated ') + updated.join(', ')] : []),
    ...failed.map(item => name(item.id) + ' · ' + failure(item.state))].join('  /  ');
}

// Only repaint version/status slots. A slow registry response must not
// replace the search field, move focus, or reset the model pane's scroll.
export function providerUpdates({ actions, nav, details, refresh, notice, reload, confirm }) {
  const all = el('button', 'btn tiny ghost agent-provider-update-all');
  all.type = 'button';
  all.hidden = true;
  actions.append(all);
  let rows = [], checking = false, busy = false, active = '', project, timer;
  const find = id => rows.find(row => row.id === id);
  function paint() {
    const pending = active || rows.some(row => row.state === 'running');
    all.hidden = !pending && !rows.some(available);
    all.disabled = busy || !!pending;
    all.textContent = pending ? updating() : t('全部更新', 'Update all');
    all.setAttribute('aria-busy', String(!!pending));
    for (const button of nav.children) {
      const row = find(button.dataset.agent);
      const info = button.querySelector('.agent-provider-list-title');
      const version = info.querySelector('.settings-description');
      if (row?.current && !version) info.append(el('span', 'settings-description', 'v' + row.current));
      const message = explanation(row);
      const title = [button.dataset.summary, message].filter(Boolean).join(' · ');
      button.title = title;
      button.setAttribute('aria-label', title);
      button.querySelector('.agent-provider-update-icon')?.remove();
      if ((row?.latest && message) || row?.state === 'running') {
        const icon = createIcon('update', { size: 14, className: 'agent-provider-update-icon' });
        info.append(icon);
      }
      const status = button.querySelector('.agent-provider-name > .settings-description');
      if (status) status.textContent = row?.state === 'running' ? updating() : button.dataset.status;
    }
    const header = details.querySelector('.agent-provider-header');
    if (!header) return;
    const row = find(header.dataset.provider);
    if (row?.current && header.dataset.provider === 'pi-runtime') {
      header.querySelector('.agent-provider-identity .settings-description').textContent =
        t('当前项目', 'Current project') + ' · v' + row.current;
    }
    const slot = header.querySelector('.agent-provider-upgrade');
    slot.replaceChildren();
    const message = explanation(row);
    slot.hidden = !message;
    if (available(row)) {
      const button = el('button', 'btn tiny ghost', message);
      button.type = 'button';
      button.disabled = busy || !!pending;
      button.prepend(createIcon('update', { size: 14 }));
      button.onclick = () => void run([row]);
      slot.append(button);
    } else if (message) slot.append(el('span', 'settings-description', message));
  }
  function clear() {
    clearTimeout(timer);
    project = null;
    rows = [];
    checking = false;
    notice.textContent = '';
    all.hidden = true;
  }
  function rejoin(owner) {
    if (!batch) return false;
    project = owner;
    refresh.disabled = true;
    notice.textContent = updating();
    batch.then(summary => {
      if (project !== owner) return;
      refresh.disabled = false;
      void reload(summary);
    });
    return true;
  }
  async function check(owner, force) {
    if (!owner.updates) return;
    project = owner;
    checking = true;
    try {
      const result = await owner.updates('check', { force });
      if (project !== owner || !owner.current()) return;
      const tracking = rows.some(row => row.state === 'running');
      rows = result.rows;
      if (rows.some(row => row.state === 'running')) {
        timer = setTimeout(() => void check(owner, false), 2500);
      } else if (tracking) return void reload('');
      if (force && result.offline) notice.textContent = t('离线模式，已跳过更新检查。', 'Offline. Update check skipped.');
      else if (force && rows.some(row => row.state === 'error')) {
        notice.textContent = rows.filter(row => row.state === 'error').map(row => name(row.id)).join('、') +
          t(' 未能检查更新。', ' could not check for updates.');
      }
    } catch {
      if (project === owner && owner.current()) notice.textContent = t('未能检查更新，请刷新重试。', 'Update check failed. Refresh to retry.');
    } finally {
      if (project === owner) {
        checking = false;
        if (owner.current()) paint();
      }
    }
  }
  async function run(targets) {
    const owner = project;
    if (batch || busy || checking || !targets.length || !owner?.current() || !targets.every(available)) return;
    busy = true;
    refresh.disabled = true;
    let summary;
    try {
      const accepted = await confirm(confirmation(targets));
      if (accepted !== true || project !== owner || !owner.current()) return;
      notice.textContent = '';
      batch = applyBatch(owner, targets, id => {
        active = id;
        if (project === owner) paint();
      }).catch(() => failure('failed')).finally(() => { batch = null; });
      summary = await batch;
    } finally {
      active = '';
      busy = false;
      refresh.disabled = false;
      if (project === owner && !summary) paint();
    }
    if (project !== owner) return;
    await reload(summary);
  }
  all.onclick = () => void run(rows.filter(available));
  return { clear, check, paint, rejoin, busy: () => busy };
}
