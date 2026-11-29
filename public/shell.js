/* 应用外壳状态：连接指示、状态文案、标题，以及「有没有项目」决定的整体形态。
 *
 * 单独成模块的原因：这几个东西被 rpc.js、usage.js、projects.js 同时需要，
 * 而它们本身又不属于任何一个业务域。放在这里可以避免
 * projects → app → projects 这类循环。 */

import { $, el, S, ownsWorkspace } from './state.js';
import { fetchStatus } from './api.js';
import { maintenanceCopy } from './status-copy.js';
import { samePath } from './util.js';
import { updateSendState, renderModelControls } from './composer.js';
import { toast } from './ui/toast.js';

export function setConn(kind, text) {
  el.conn.className = 'conn' + (kind ? ' ' + kind : '');
  el.connText.textContent = text;
  const bell = $('sidebarNotifications');
  if (bell) {
    bell.toggleAttribute('data-connection-issue', kind === 'bad');
    bell.title = kind === 'bad' ? `通知：${text}` : '通知';
    bell.setAttribute('aria-label', bell.title);
  }
}

export function setTransportOnline(online) {
  S.transportOnline = online;
  setBridgeState(S.bridgeState);
}

let bridgeReconciler = null;
export function setBridgeReconciler(fn) { bridgeReconciler = fn; }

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
  S.maintenanceReason = state === 'maintenance' ? (maintenanceReason || S.maintenanceReason) : null;
  const labels = {
    'no-project': ['', '未选择项目'],
    'environment-required': ['', '等待安装运行环境'],
    starting: ['busy', '正在启动 pi…'],
    ready: ['ok', '已连接'],
    restarting: ['busy', '正在重启 pi…'],
    exited: ['bad', detail || 'pi 已退出'],
    error: ['bad', 'pi 启动失败'],
    /* 短时维护态（Pi 自更新 / Capability 安装）。用 busy 而不是 bad：
     * 这是**计划内**的停机，进程是 GUI 自己停的，完成后会自动重启 ——
     * 标成红色会让人以为 pi 崩了，进而去点「重启 Pi」，反而打断维护。 */
    maintenance: ['busy', maintenanceCopy(S.maintenanceReason).label],
  };
  const [kind, label] = labels[state] || ['', detail];
  if (S.transportOnline === false) setConn('bad', '与 Pi GUI 后端连接断开');
  else setConn(kind, label);
  applyProjectState();
}

let classicTitle = el.title?.textContent || '新会话', runtimeTitle = null;
let runtimeProjectPath = '';
/* Display projection only. Runtime's workspace travels with its title; the
 * classic status/cwd must never label a different conversation's topbar. */
export function syncTitleProject() {
  const context = $('titleProjectContext'), label = $('titleProject');
  if (!context || !label) return;
  const runtime = $('workspace')?.dataset.workspaceView === 'runtime';
  const path = runtime ? runtimeProjectPath : S.hasProject ? S.cwd : '';
  const row = [...document.querySelectorAll('#projects .project')]
    .find(node => samePath(node.dataset.projectPath, path));
  label.textContent = path ? row?.querySelector('.pj-name')?.textContent || path.split(/[\\/]/).filter(Boolean).pop() || path : '';
  context.hidden = !path;
  context.title = path;
  if (el.title) el.title.title = el.title.textContent;
}
export function setTitleText(t) {
  if (!t) return;
  classicTitle = t;
  if ($('workspace')?.dataset.workspaceView !== 'runtime') el.title.textContent = t;
  syncTitleProject();
}
export function setRuntimeTitle(t, projectPath = '') {
  runtimeTitle = t || null;
  runtimeProjectPath = projectPath;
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
    ? '先添加一个文件夹'
    : S.switching
      ? '正在切换项目…'
      : maintenance
        ? maintenanceCopy(S.maintenanceReason).busy
        : canUse
          ? '随心输入'
          : '等待 pi 就绪…';
  el.btnAttach.disabled = !canUse;
  el.btnModel.disabled = !canUse;
  renderModelControls();
  updateSendState();
}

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
  const j = await fetchStatus();
  if (!ownsWorkspace(generation)) return;
  if (instanceAtRead !== S.bridgeInstance && j?.bridgeInstance !== S.bridgeInstance) return;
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
