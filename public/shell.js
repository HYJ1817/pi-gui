/* 应用外壳状态：连接指示、状态文案、标题，以及「有没有项目」决定的整体形态。
 *
 * 单独成模块的原因：这几个东西被 rpc.js、usage.js、projects.js 同时需要，
 * 而它们本身又不属于任何一个业务域。放在这里可以避免
 * projects → app → projects 这类循环。 */

import { $, el, S, ownsWorkspace } from './state.js';
import { fetchStatus } from './api.js';
import { maintenanceCopy } from './status-copy.js';
import { projectDisplayName } from './util.js';
import { generatedWorktreeBranch } from './session-title.js';
import { updateSendState, renderModelControls } from './composer.js';
import { toast } from './ui/toast.js';
import { setApplicationNotice } from './ui/application-notices.js';
import { onUiLanguageChange, uiText } from './ui-language.js';

const maintenanceEnglish = Object.freeze({
  'capability-install': { label: 'Pi is installing an extension (brief pause)', busy: 'Pi is installing an extension. You can continue when it finishes…' },
  'extension-remove': { label: 'Pi is removing an extension (brief pause)', busy: 'Pi is removing an extension. You can continue when it finishes…' },
  'extension-update': { label: 'Pi is updating an extension (brief pause)', busy: 'Pi is updating an extension. You can continue when it finishes…' },
  'pi-update': { label: 'Pi is updating (brief pause)', busy: 'Pi is updating. You can continue when it finishes…' },
  default: { label: 'Pi is under maintenance (brief pause)', busy: 'Pi is under maintenance. You can continue when it finishes…' },
});
function maintenanceText(reason, field) {
  return uiText(maintenanceCopy(reason)[field], maintenanceEnglish[reason]?.[field] || maintenanceEnglish.default[field]);
}

export function setConn(kind, text) {
  el.conn.className = 'conn' + (kind ? ' ' + kind : '');
  el.connText.textContent = text;
}

export function setTransportOnline(online, recovering = false) {
  const wasFrozen = S.transportFrozenAt;
  const hadConnection = S.transportOnline || S.transportRecovering;
  S.transportOnline = online !== false;
  S.transportRecovering = recovering === true;
  S.transportFrozenAt = S.transportOnline && !S.transportRecovering ? null : wasFrozen ?? Date.now();
  if (hadConnection && !S.transportOnline && !S.transportRecovering) {
    // A second cut can happen while the original clock is still frozen.
    // Retire reconnect-only reads on every cut, not just the first freeze.
    document.dispatchEvent(new window.Event('pi-gui:classic-transport-loss'));
  }
  setApplicationNotice('transport', online === false);
  setBridgeState(S.bridgeState);
  if (wasFrozen !== S.transportFrozenAt) document.dispatchEvent(new window.Event('pi-gui:classic-transport'));
}

let bridgeReconciler = null;
export function setBridgeReconciler(fn) { bridgeReconciler = fn; }
let bridgeDetail = '';

export function setStatus(text) {
  el.statusText.textContent = text || '';
}

/** 设置 bridge 状态。
 *
 * `maintenanceReason` 只在维护态有意义（后端 `pauseForMaintenance(reason)` 给的）：
 * 「正在更新 pi」与「正在安装扩展」都说成同一句，用户会以为界面在骗他。
 * 不传就沿用当前记住的那个原因 —— ready / starting 等状态会把它清掉。 */
export function setBridgeState(state, detail = '', maintenanceReason = null) {
  S.bridgeState = state;
  bridgeDetail = detail || '';
  S.maintenanceReason = state === 'maintenance' ? (maintenanceReason || S.maintenanceReason) : null;
  const labels = {
    'no-project': ['', uiText('未选择项目', 'No project selected')],
    'environment-required': ['', uiText('等待安装运行环境', 'Waiting to install the runtime')],
    starting: ['busy', uiText('正在启动 pi…', 'Starting pi…')],
    ready: ['ok', uiText('已连接', 'Connected')],
    restarting: ['busy', uiText('正在重启 pi…', 'Restarting pi…')],
    exited: ['bad', detail || uiText('pi 已退出', 'pi has exited')],
    error: ['bad', uiText('pi 启动失败', 'pi failed to start')],
    /* 短时维护态（Pi 自更新 / Capability 安装）。用 busy 而不是 bad：
     * 这是**计划内**的停机，进程是 GUI 自己停的，完成后会自动重启 ——
     * 标成红色会让人以为 pi 崩了，进而去点「重启 Pi」，反而打断维护。 */
    maintenance: ['busy', maintenanceText(S.maintenanceReason, 'label')],
  };
  const [kind, label] = labels[state] || ['', detail];
  if (S.transportOnline === false) setConn('bad', uiText('与 Pi GUI 后端连接断开', 'Disconnected from the Pi GUI backend'));
  else setConn(kind, label);
  applyProjectState();
}

let classicTitle = el.title?.textContent || '新会话', runtimeTitle = null;
let runtimeProjectPath = '', runtimeWorktree = null;
let worktreeProject = () => null;
export function setWorktreeProjectResolver(resolve) { worktreeProject = resolve; }
/* Display projection only. Runtime's workspace travels with its title; the
 * classic status/cwd must never label a different conversation's topbar. */
export function syncTitleProject() {
  const context = $('titleProjectContext'), label = $('titleProject');
  if (!context || !label) return;
  const runtime = $('workspace')?.dataset.workspaceView === 'runtime';
  const path = runtime ? runtimeProjectPath : S.hasProject ? S.cwd : '';
  const tree = runtime ? runtimeWorktree : null;
  const parent = path && (!runtime || tree) ? worktreeProject(path, tree) : null;
  if (tree || parent) {
    const branch = tree?.branch;
    const name = branch && !generatedWorktreeBranch(tree) ? branch : uiText('工作树', 'Worktree');
    label.textContent = [parent?.name || projectDisplayName(parent?.path), name].filter(Boolean).join(' · ');
  } else label.textContent = path ? projectDisplayName(path) || path : '';
  context.hidden = !path;
  context.title = path;
  if (tree || parent) label.title = label.textContent + '\n' + path;
  else label.removeAttribute('title');
  if (el.title) el.title.title = el.title.textContent;
}
export function setTitleText(t) {
  if (!t) return;
  classicTitle = t;
  if ($('workspace')?.dataset.workspaceView !== 'runtime') el.title.textContent = t;
  syncTitleProject();
}
export function setRuntimeTitle(t, projectPath = '', worktree = null) {
  runtimeTitle = t || null;
  runtimeProjectPath = projectPath;
  runtimeWorktree = worktree;
  if ($('workspace')?.dataset.workspaceView === 'runtime' && el.title) el.title.textContent = runtimeTitle || classicTitle;
  syncTitleProject();
}
document.addEventListener('pi-gui:workspace-view', event => {
  if (el.title) el.title.textContent = event.detail?.view === 'runtime' ? runtimeTitle || classicTitle : classicTitle;
  syncTitleProject();
});

/** 「有没有项目」决定整块界面的形态。
 *
 * 没有项目时 pi 是不启动的，任何命令都会 503。所以这里必须把输入区锁掉并
 * 换成引导文案 —— 否则用户对着一个看起来能输入、按了却只弹错误提示的界面，
 * 只会以为是程序坏了。
 *
 * 幂等：loadStatus / 增删项目后都会调，重复调用无副作用。 */
export function applyProjectState() {
  syncTitleProject();
  const ready = S.hasProject;
  /* 维护态（Pi 正在被 self-update 替换，或在装扩展）**不是错误态**：进程是
   * GUI 自己停的，完成后会自动重启，会话与草稿都还在。所以输入区不锁死 ——
   * 让人能继续打字、看得见自己写的内容，只是发送键按住（见 composer.js：它看
   * bridgeState），并用 placeholder 说明在等什么。锁成灰色 +「等待 pi 就绪…」
   * 会让人以为 pi 崩了。文案按 `maintenance.reason` 说清是哪一种维护。 */
  const maintenance = S.bridgeState === 'maintenance';
  const canUse = ready && !S.switching && (S.bridgeState === 'ready' || maintenance);
  el.welcomeRestore.hidden = !S.restoring;
  el.welcomeReady.hidden = S.restoring || !ready;
  el.welcomeNoProj.hidden = S.restoring || ready;
  el.composerBox.classList.toggle('is-locked', !canUse);
  el.input.disabled = !canUse;
  el.input.placeholder = !ready
    ? uiText('先添加一个文件夹', 'Add a folder first')
    : S.switching
      ? uiText('正在切换项目…', 'Switching projects…')
      : maintenance
        ? maintenanceText(S.maintenanceReason, 'busy')
        : canUse
          ? uiText('随心输入', 'Type a message')
          : uiText('等待 pi 就绪…', 'Waiting for pi…');
  el.btnAttach.disabled = !canUse;
  el.btnModel.disabled = !canUse;
  renderModelControls();
  updateSendState();
}

onUiLanguageChange(() => {
  syncTitleProject();
  if (S.transportOnline === false) setConn('bad', uiText('与 Pi GUI 后端连接断开', 'Disconnected from the Pi GUI backend'));
  else setBridgeState(S.bridgeState, bridgeDetail, S.maintenanceReason);
});

/* 核心能力不可用时给**一次**明显提示。
 *
 * 刻意不做常驻横幅（§17）：这类问题少见，常驻的大警告会变成噪声。
 * 措辞按事实说 —— 「关键能力不可用」，不说「pi 版本不支持」
 * （那需要证据，而我们只有能力证据；版本号本身不参与判定）。 */
let compatWarned = false;
function warnIfIncompatible() {
  if (compatWarned || !S.compat || S.bridgeState === 'environment-required') return;
  if (S.compat.status !== 'incompatible') return;
  compatWarned = true;
  const miss = (S.compat.missing || []).join('、');
  toast(`pi 的关键能力不可用${miss ? '（' + miss + '）' : ''} —— 部分功能暂时用不了。详情见侧栏「诊断」。`, 'error');
}

/** 回读 /api/status。
 *  S.cwd 用于把相对路径补成绝对路径；hasProject 决定输入框解不解锁。 */
export async function loadStatus(generation = S.workspaceGeneration) {
  const instanceAtRead = S.bridgeInstance;
  const sessionAtRead = S.legacyOwner?.sessionId;
  const j = await fetchStatus();
  if (!ownsWorkspace(generation)) return;
  if (instanceAtRead !== S.bridgeInstance && j?.bridgeInstance !== S.bridgeInstance) return;
  // A native fork/session switch need not advance the bridge revision. A
  // status read spanning that handoff cannot reinstall the former owner.
  if (j?.bridgeInstance === S.bridgeInstance && j?.bridgeRun === S.bridgeRun
    && sessionAtRead !== S.legacyOwner?.sessionId && j?.legacyOwner?.sessionId !== S.legacyOwner?.sessionId) return;
  S.restoring = false;
  if (j && j.ok !== false) {
    if (bridgeReconciler && j.bridgeState) {
      S.compat = j.compat || null;
      bridgeReconciler(j);
      warnIfIncompatible();
      return j;
    }
    S.cwd = j.cwd || '';
    // hasProject 由后端显式给出；老后端没有这个字段时退回「cwd 非空」的判断
    S.hasProject = j.hasProject ?? Boolean(S.cwd);
    if (!S.switching && Number.isInteger(j.bridgeRun)) S.bridgeRun = j.bridgeRun;
    /* 兼容摘要（P4）。老后端 / 单测没有这个字段 → 保持 null（= 全部按可用处理）。 */
    S.compat = j.compat || null;
    warnIfIncompatible();
    /* 维护态（Pi 自更新 / Capability 安装）。**必须从 /api/status 读一次**：
     * SSE 不重放，刷新页面之后就只剩这一个来源了 —— 否则界面会显示成
     * 「pi 未运行」，一个计划内的停机被读成故障。切项目期间不动它：
     * 那时正在走的是 restarting，别把两个状态混起来。
     * reason 一并带过来：「正在更新 pi」和「正在安装扩展」是两句不同的话。 */
    if (j.maintenance && !S.switching) {
      setBridgeState('maintenance', '', typeof j.maintenance.reason === 'string' ? j.maintenance.reason : null);
    }
  }
  applyProjectState();
  return j;
}
