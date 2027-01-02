import { fetchSystemStorage, fetchDiagnostics } from './api.js';
import { confirmModal } from './ui/modal.js';
import { createSettingsCard, createSettingsRow, createSettingsToggle, createSegmentedControl } from './ui/primitives.js';
import { createSystemNetworkCard } from './system-settings-network.js';
import { createSystemStorageControl, createCacheBreakdown } from './system-settings-storage.js';

const PRESERVED = '聊天记录、设置、凭据、附件、模型和插件数据均会保留。';
const SOURCE_LABELS = {
  'electron-user-data': 'Electron 默认用户数据目录',
  environment: '由 PI_GUI_DATA 指定',
  managed: '由固定启动引导配置管理',
  'resolver-default': '应用默认目录',
};

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(label, className = 'btn', run, disabled = false) {
  const element = node('button', label, className);
  element.type = 'button';
  element.disabled = disabled;
  if (run) element.onclick = run;
  return element;
}

function status(id) {
  const element = node('p', '', 'system-status');
  element.id = id;
  element.setAttribute('role', 'status');
  return element;
}

function message(element, text, tone) {
  element.textContent = text;
  element.classList.toggle('is-error', tone === 'error');
}

function sizeText(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return '大小未知';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (unit < units.length - 1 && bytes >= 1024) { bytes /= 1024; unit++; }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[unit]}`;
}

function directoryValue(initial) {
  const path = node('code', initial, 'system-path');
  const source = node('span');
  const detail = node('div', '', 'system-path-detail');
  detail.setAttribute('role', 'status');
  detail.append(path, source);
  return { detail, value: path, source, update(value, origin = '') { path.textContent = value; source.textContent = origin; } };
}

function planStorageInspection({ current, fetchStorage, row }) {
  const reasons = { 'invalid-json': 'JSON 格式损坏', 'invalid-plan': '计划格式无效',
    unreadable: '无法读取文件', 'unsafe-file': '不是可读取的普通文件' };
  const failures = { 'directory-unavailable': '无法读取计划存储目录。', 'unsafe-directory': '计划存储目录不是普通目录。',
    'scan-changed': '检查期间文件发生变化，请重新检查。', 'inspection-unavailable': '检查暂时不可用，请重试。' };
  const result = node('div', '尚未检查。', 'system-status');
  result.id = 'system-plan-inspection';
  result.setAttribute('role', 'status');
  const inspect = button('检查本机计划存储', 'btn ghost', check);
  inspect.id = 'system-plan-inspect';
  inspect.setAttribute('aria-describedby', result.id);
  const section = node('div');
  section.append(row('本机全部计划存储', inspect,
    '涵盖本机应用数据目录中的所有项目。点击后检查全部计划文件。'), result);
  let busy = false;
  async function check() {
    if (busy || !current()) return;
    busy = true;
    inspect.disabled = true;
    inspect.setAttribute('aria-busy', 'true');
    message(result, '正在检查本机全部计划存储…');
    const response = await fetchStorage({ inspect: 'plans' }).catch(() => ({ ok: false }));
    if (!current()) return;
    busy = false;
    inspect.disabled = false;
    inspect.removeAttribute('aria-busy');
    const value = response?.ok === true ? response.planInspection : null;
    const valid = value?.scope === 'local-all-plans' && ['ready', 'partial', 'unavailable'].includes(value.status)
      && Number.isSafeInteger(value.scanned) && value.scanned >= 0 && Array.isArray(value.broken)
      && value.broken.every(issue => typeof issue?.file === 'string' && issue.file
        && issue.file !== '.' && issue.file !== '..' && !/[\\/]/.test(issue.file))
      && (value.status !== 'ready' || value.brokenCount === value.broken.length && value.scanned >= value.brokenCount);
    if (!valid) {
      message(result, '无法完成计划存储检查，请重试。', 'error');
      return;
    }
    const complete = value.status === 'ready';
    message(result, complete
      ? value.brokenCount ? `${value.brokenCount} 个计划文件无法读取。` : '未发现无法读取的计划文件。'
      : '检查未完成。' + (Object.hasOwn(failures, value.code) ? failures[value.code] : '请重新检查。')
        + (value.broken.length ? `已发现 ${value.broken.length} 个无法读取的计划文件，总数尚未确认。` : ''), complete ? '' : 'error');
    if (!value.broken.length) return;
    const files = node('ul', '', 'system-plan-inspection-files');
    for (const issue of value.broken) {
      const item = node('li');
      item.append(node('code', issue.file, 'system-path'),
        node('span', '：' + (Object.hasOwn(reasons, issue.reason) ? reasons[issue.reason] : '无法读取文件')));
      files.append(item);
    }
    result.append(files);
  }
  return section;
}

function storageCard({ desktop, call, current, fetchStorage }) {
  const data = directoryValue('正在读取…');
  const browser = directoryValue(desktop ? '正在读取…' : '当前为网页版，无 Electron 浏览器数据目录。');
  const agent = directoryValue('正在读取…');
  const cacheSize = node('span', desktop ? '正在统计…' : '仅桌面版可统计和清理。');
  cacheSize.id = 'system-cache-size';
  cacheSize.setAttribute('role', 'status');
  const feedback = status('system-cache-feedback');
  const migration = createSystemStorageControl({ desktop, call, current, sizeText });
  const breakdown = createCacheBreakdown(sizeText);
  let supported = false, busy = false, bytes = null, cleanable = false;
  const refreshButton = button('重新统计', 'btn ghost', refresh, true);
  const clearButton = button('清理缓存…', 'btn danger ghost', clear, true);
  clearButton.setAttribute('aria-describedby', `${cacheSize.id} ${feedback.id}`);
  const actions = node('div', '', 'system-actions');
  actions.id = 'system-cache-actions';
  actions.append(refreshButton, clearButton);
  const row = (label, control, detail, help) => createSettingsRow({
    label, control, detail, help, flat: true, divider: false, extraClass: 'system-settings-row',
  });
  function paint() {
    refreshButton.disabled = busy || !supported;
    clearButton.disabled = busy || !supported || !cleanable;
  }
  function cacheSummary(result) {
    if (result?.scope === 'system-cache-p2') {
      const diskKnown = Number.isSafeInteger(result.diskBytes) && result.diskBytes >= 0;
      const memoryKnown = Number.isSafeInteger(result.memoryBytes) && result.memoryBytes >= 0;
      const buckets = Array.isArray(result.buckets) ? result.buckets : [];
      const hasMeasuredBucket = buckets.some(bucket => bucket.status === 'ready' || bucket.status === 'empty');
      const hasUnknownBucket = buckets.some(bucket => bucket.status === 'unknown');
      const value = `磁盘 ${sizeText(result.diskBytes)} · 内存 ${sizeText(result.memoryBytes)}`;
      if (result.status === 'partial' || result.status === 'unknown'
        && (diskKnown || memoryKnown || hasMeasuredBucket && hasUnknownBucket)) return `部分不可用 · ${value}`;
      if (result.status === 'unknown') return result.ok === false ? '统计失败' : '大小未知';
      if (result.ok === false) return `统计失败 · ${value}`;
      return sizeText(result.bytes);
    }
    if (result?.status === 'partial') return `部分不可用 · ${sizeText(result.bytes)}`;
    if (!result || result.ok !== true) return '统计失败';
    if (result.status === 'unknown') return '大小未知';
    return sizeText(result.bytes);
  }
  function renderSize(result) {
    bytes = Number.isSafeInteger(result?.bytes) && result.bytes >= 0 ? result.bytes : null;
    cleanable = bytes > 0 || result?.ok === true && result?.buckets?.some(bucket => bucket.cacheBytes > 0);
    cacheSize.textContent = cacheSummary(result);
    breakdown.update(result);
  }
  async function measure() {
    const result = await call('measureCache');
    if (current()) renderSize(result);
    return result;
  }
  async function refresh() {
    if (!supported || busy) return;
    busy = true;
    const hadFocus = document.activeElement === refreshButton;
    paint();
    message(feedback, '正在统计…');
    const result = await measure();
    if (!current()) return;
    busy = false;
    paint();
    if (hadFocus && document.activeElement === document.body) refreshButton.focus();
    message(feedback, result.ok ? '' : result.error || '缓存统计失败，请重试。', result.ok ? '' : 'error');
  }
  async function clear() {
    if (!supported || busy || !cleanable) return;
    // Re-read immediately before asking for consent. The main-process ticket
    // expires and can only clear this fixed bucket once.
    busy = true;
    paint();
    message(feedback, '正在统计…');
    try {
      const preview = await measure();
      if (!current()) return;
      if (!preview.ok || !preview.ticket) {
        message(feedback, preview.error || '缓存统计失败，请重试。', 'error');
        return;
      }
      if (preview.status === 'empty' || preview.bytes === 0 && !preview.buckets?.some(bucket => bucket.cacheBytes > 0)) { message(feedback, '当前没有可清理缓存。'); return; }
      // Don't overwrite another confirmation opened while measurement awaited.
      if (document.getElementById('confirmLayer')?.hidden === false) {
        message(feedback, '请先处理当前确认，再重试清理。');
        return;
      }
      message(feedback, '');
      let result;
      await confirmModal({ title: '清理缓存？', danger: true, okText: '清理缓存',
        message: preview.scope === 'system-cache-p2'
          ? `预计清理磁盘 ${sizeText(preview.diskBytes)}、内存 ${sizeText(preview.memoryBytes)} 的已验证缓存。容量可能在运行时再生，磁盘释放以清理后实测为准。${PRESERVED}`
          : `预计清理 ${sizeText(preview.bytes)} 内置浏览器 HTTP 内存缓存。${PRESERVED}`,
        onDecide: async decision => {
          if (decision === true && current()) result = await call('clearCache', preview.ticket);
          // The ticket is one-shot; results belong beside the cache row, not
          // in a confirmation that would allow resubmitting the same ticket.
          return true;
        }, submittingText: '正在清理…',
      });
      if (!current() || !result) return;
      renderSize(result);
      if (result.status === 'cleared') message(feedback, result.scope === 'system-cache-p2'
        ? result.diskReleaseConfirmed ? `缓存已清理。实测磁盘文件占用减少 ${sizeText(result.releasedDiskBytes)}。`
          : '缓存已清理；未确认磁盘占用下降，不宣称释放磁盘空间。' : '缓存已清理。');
      else if (result.status === 'empty') message(feedback, '当前没有可清理缓存。');
      else if (result.status === 'partial') message(feedback, `清理未完全确认。${result.diskReleaseConfirmed ? `实测磁盘文件占用减少 ${sizeText(result.releasedDiskBytes)}。` : ''}${result.error || ''}`, 'error');
      else message(feedback, result.error || '清理缓存失败，请重试。', 'error');
    } finally {
      if (current()) {
        busy = false;
        paint();
        // The confirmation layer restores its previous focus asynchronously;
        // an empty cache can disable its original trigger.
        if (document.activeElement === document.body) (clearButton.disabled ? refreshButton : clearButton).focus();
      }
    }
  }
  const primary = node('div', '', 'system-storage-primary');
  primary.id = 'system-storage-primary';
  primary.append(
    row('数据保存路径', migration.change, data.value,
      '迁移范围、安全检查和旧目录保留方式会在确认前列出。'),
    migration.feedback,
    row('可清理缓存', actions, cacheSize,
      '只清理可验证的缓存，不清除 Cookie 或登录状态；磁盘释放仅按实测下降报告。'),
    feedback,
  );
  const directories = node('div', '', 'system-storage-directories');
  directories.append(
    row('数据目录来源', null, data.source),
    row('Electron 浏览器数据目录', null, browser.detail),
    row('Pi Agent 配置目录', null, agent.detail, '此目录由 Pi 管理，不属于可清理缓存。'),
  );
  const details = node('details', '', 'system-settings-disclosure');
  details.id = 'system-storage-details';
  details.append(node('summary', '存储详情'), directories, breakdown.detail,
    planStorageInspection({ current, fetchStorage, row }));
  const card = createSettingsCard({ title: '存储', children: [primary, details] });
  async function loadPaths() {
    const result = await fetchStorage().catch(() => ({ ok: false }));
    if (!current()) return;
    const storage = result.ok ? result.storage : null;
    const available = typeof storage?.dataDirectory === 'string' && storage.dataDirectory;
    data.update(available || '无法读取数据目录。', available ? SOURCE_LABELS[storage.source] || '' : '');
    agent.update(storage?.piAgentDirectory || '无法读取 Pi Agent 目录。', storage?.piAgentDirectory
      ? (storage.piAgentSource === 'environment' ? '由 PI_CODING_AGENT_DIR 指定' : 'Pi 默认目录') : '');
  }
  function adoptDesktop(snapshot) {
    if (!desktop) return;
    browser.update(snapshot?.browserDirectory || '无法读取 Electron 浏览器数据目录。',
      snapshot?.browserDirectory ? '主窗口 Session · 由 Electron 管理' : '');
    migration.adopt(snapshot?.storage);
    supported = snapshot?.capabilities?.cache === true;
    if (supported) void refresh();
    else { cacheSize.textContent = '当前环境不支持缓存管理。'; paint(); }
  }
  return { card, loadPaths, adoptDesktop };
}

function desktopCards({ desktop, call, current }) {
  let snapshot = null, busy = false;
  const feedback = status('system-preference-feedback');
  const powerReason = status('system-power-reason');
  const trayReason = status('system-tray-reason');
  const labels = { keepAwake: '保持电脑唤醒', preventDisplaySleep: '阻止屏幕休眠' };
  const switches = Object.fromEntries(Object.entries(labels).map(([key, ariaLabel]) => [key,
    createSettingsToggle({ disabled: true, ariaLabel, onChange: value => save(key, value) })]));
  const behavior = createSegmentedControl({ ariaLabel: '关闭主窗口时', options: [
    { value: 'tray', label: '关闭到托盘', disabled: true },
    { value: 'quit', label: '退出应用', disabled: true },
  ], onChange: value => save('closeBehavior', value) });
  const quit = button('退出应用…', 'btn', requestQuit, true);
  const quitFeedback = status('system-quit-feedback');
  quit.setAttribute('aria-describedby', quitFeedback.id);
  const row = (label, control, detail, help) => createSettingsRow({
    label, control, detail, help, flat: true, divider: false, extraClass: 'system-settings-row',
  });
  function paint() {
    const writable = !busy && snapshot && snapshot.persistence !== 'unavailable';
    for (const [key, toggle] of Object.entries(switches)) {
      const value = snapshot?.effective[key];
      toggle.setChecked(value === true);
      toggle.setDisabled(!writable || snapshot.capabilities.power !== true || value === null);
      toggle.element.setAttribute('aria-describedby', `${powerReason.id} ${feedback.id}`);
    }
    behavior.setValue(snapshot?.effective.closeBehavior ?? '');
    behavior.setDisabled(!writable || snapshot.capabilities.tray !== true);
    quit.disabled = busy || !snapshot;
  }
  async function save(key, value) {
    if (busy || !snapshot) return;
    const focused = document.activeElement;
    busy = true;
    paint(); // Unconfirmed edits do not appear effective, even while saving.
    message(feedback, '正在保存系统设置…');
    const result = await call('set', key, value);
    if (!current()) return;
    // The main process may have committed even if the reply was interrupted.
    const next = result.snapshot || (await call('state')).snapshot;
    if (!current()) return;
    snapshot = next || null;
    busy = false;
    paint();
    const uncertain = '未能确认设置是否已保存，请重新打开此页。';
    const text = result.ok ? ['已保存。', next?.error].filter(Boolean).join(' ')
      : result.snapshot?.error || [uncertain, next?.error].filter(Boolean).join(' ');
    message(feedback, text, next?.error || !result.ok ? 'error' : '');
    if (focused?.isConnected && !focused.disabled && document.activeElement === document.body) focused.focus();
  }
  async function requestQuit() {
    if (!snapshot || quit.disabled || document.getElementById('confirmLayer')?.hidden === false) return;
    // app.quit remains subject to the existing update/maintenance gates.
    await confirmModal({ title: '退出 pi-GUI？', okText: '退出应用',
      message: '退出会结束本机服务及应用内正在运行的任务。要让任务继续运行，请取消并使用关闭到托盘。',
      onDecide: async decision => {
        if (decision !== true || !current()) return true;
        const result = await call('quit');
        if (current()) message(quitFeedback, result.ok ? '已请求退出，正在检查应用状态。' : '无法请求退出，请使用应用退出快捷键。', result.ok ? '' : 'error');
        return true;
      },
    });
  }
  const power = createSettingsCard({ title: '电源', children: [
    row(labels.keepAwake, switches.keepAwake, null, '运行期间阻止电脑自动休眠，屏幕仍可关闭。'),
    row(labels.preventDisplaySleep, switches.preventDisplaySleep, null,
      '单独阻止屏幕休眠；不会拦截主动休眠、关机或合上笔记本盖子。'),
    powerReason,
  ] });
  const close = createSettingsCard({ title: '关闭行为', children: [
    row('关闭主窗口时', behavior, null, '关闭到托盘会保留窗口、任务和待处理的审批。'),
    trayReason,
    row('退出应用', quit),
    quitFeedback,
  ] });
  function adopt(result) {
    snapshot = result.ok ? result.snapshot : null;
    const unavailable = desktop ? '当前环境不支持此设置。' : '仅桌面版可用。';
    message(powerReason, snapshot?.capabilities.power === true
      ? Object.values(snapshot.effective).includes(null) ? '部分电源状态无法确认。' : ''
      : unavailable);
    message(trayReason, snapshot?.capabilities.tray === true ? '' : unavailable);
    paint();
    message(feedback, snapshot?.error || (desktop && !snapshot ? '无法读取桌面系统设置，请重新打开此页。' : ''), 'error');
  }
  return { power, close, feedback, adopt };
}

// 只读已有脱敏快照；不触发环境探测、安装、更新，也不把存储路径拼进诊断。
function runtimeCard({ current, readDiagnostics }) {
  const summary = node('div', '', 'system-runtime-summary');
  summary.id = 'system-runtime-summary';
  const diagnostics = node('div', '', 'system-runtime-diagnostic-rows');
  const details = node('details', '', 'system-settings-disclosure');
  details.id = 'system-runtime-diagnostics';
  details.append(node('summary', '诊断详情'), diagnostics);
  const alert = node('p', '', 'system-status system-runtime-alert');
  alert.id = 'system-runtime-alert';
  alert.setAttribute('role', 'alert');
  alert.hidden = true;
  const feedback = status('system-runtime-feedback');
  let busy = false;
  const refresh = button('刷新', 'btn ghost', load);
  refresh.setAttribute('aria-label', '刷新系统运行环境');
  const card = createSettingsCard({ title: '运行环境', action: refresh, children: [summary, alert, details, feedback] });
  const tri = (value, yes = '正常', no = '不可用') => value === true ? yes : value === false ? no : '未知';
  const labels = { 'data-readable': '应用数据可读', 'data-writable': '应用数据可写',
    'project-readable': '项目可读', 'project-writable': '项目可写', 'pi-running': 'Pi 运行' };
  const failedChecks = {
    'data-readable': '应用数据当前不可读。',
    'data-writable': '应用数据当前不可写。',
    'project-readable': '当前项目不可读。',
    'project-writable': '当前项目不可写。',
  };
  const row = (target, label, value) => target.append(createSettingsRow({
    label, control: node('span', String(value), 'system-runtime-value'), flat: true, divider: false,
    extraClass: 'system-settings-row',
  }));
  async function load() {
    if (busy) return;
    busy = true; refresh.disabled = true;
    message(feedback, '正在读取运行环境…');
    const result = await readDiagnostics().catch(() => ({ ok: false }));
    if (!current()) return;
    busy = false; refresh.disabled = false;
    const d = result?.ok !== false && result?.diagnostics;
    if (!d) { message(feedback, '无法读取运行环境，请重试。', 'error'); return; }
    summary.replaceChildren();
    diagnostics.replaceChildren();
    const os = [d.system?.os || d.system?.platform, d.system?.release, d.system?.arch].filter(Boolean).join(' · ') || '未知';
    row(summary, '操作系统与架构', os);
    row(summary, 'Node.js', d.system?.node || '未知');
    const running = Object.hasOwn(d.pi || {}, 'running') ? d.pi.running : d.bridge?.piRunning;
    row(summary, 'Pi 运行状态', tri(running, '运行中', '未运行'));
    if (Object.hasOwn(d.pi || {}, 'runtimeRunning')) {
      row(diagnostics, '独立会话 Pi', tri(d.pi.runtimeRunning, '运行中', '未运行'));
      row(diagnostics, '经典会话 Pi', tri(d.bridge?.piRunning, '运行中', '未运行'));
    }
    row(diagnostics, 'Pi Bridge 运行标识', Number.isFinite(d.bridge?.bridgeRun) ? d.bridge.bridgeRun : '未知');
    row(diagnostics, '当前项目', tri(d.project?.selected, '已选择', '未选择'));
    const checks = d.checks || [];
    for (const check of checks) {
      if (check.id !== 'pi-running') row(diagnostics, labels[check.id] || '其他运行检查', tri(check.ok));
    }
    const failures = checks.filter(check => check.ok === false && failedChecks[check.id]);
    const alerts = [...new Set(failures.map(check => failedChecks[check.id]))];
    if (d.project?.selected === true && running === false) alerts.unshift('当前没有运行中的 Pi 会话。');
    if (!result.ok) alerts.push('系统诊断读取失败。');
    alert.textContent = [...new Set(alerts)].join(' ');
    alert.hidden = alerts.length === 0;
    message(feedback, '');
  }
  return { card, load };
}

export function openSystemSettings({ present, fetchStorage = fetchSystemStorage, readDiagnostics = fetchDiagnostics } = {}) {
  let active = true;
  const current = () => active;
  const desktop = window.piGuiDesktop;
  const bridge = desktop?.systemSettings;
  const call = async (operation, ...args) => {
    try { return await bridge?.[operation](...args) || { ok: false }; }
    catch { return { ok: false }; }
  };
  return present(card => {
    const head = node('header', '', 'system-heading');
    head.append(node('h2', '系统', 'settings-page-title'));
    const runtime = runtimeCard({ current, readDiagnostics });
    const storage = storageCard({ desktop, call, current, fetchStorage });
    const settings = desktopCards({ desktop, call, current });
    const network = createSystemNetworkCard({ desktop, call, current });
    card.append(head, runtime.card, network.card, storage.card, settings.power, settings.close, settings.feedback);
    void runtime.load();
    void storage.loadPaths();
    void call('state').then(result => {
      if (!current()) return;
      settings.adopt(result);
      network.adopt(result.ok ? result.snapshot : null);
      storage.adoptDesktop(result.ok ? result.snapshot : null);
    });
  }, () => { active = false; }, { className: 'system-settings-card' });
}
