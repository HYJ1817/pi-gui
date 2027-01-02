/* HTTP 层。
 *
 * **这是前端唯一发起 fetch 的地方。** 其他模块只调用这里的语义化函数，
 * 不直接写 fetch —— 这样「有哪些后端接口、各自怎么处理失败」只有一处答案。
 *
 * 失败一律结构化返回（带 ok / error / network 三个字段），不抛异常：
 * 读操作可以据此静默降级，写操作可以据此弹提示。
 * 「用户点了按钮却什么都没发生」是最糟的体验，所以写操作必须能说出原因。 */

import { feedbackContext, toast } from './ui/toast.js';
import { S } from './state.js';
import { runtimeSubmissionBlocksLifecycle } from './runtime-state.js';
import { MESSAGE_IMAGE_EXTENSIONS, MESSAGE_IMAGE_LIMIT } from './message-image-model.js';
import { isOpaqueId, providerContractError, validateProviderRequest } from './provider-management/contract.js';

/* 日志模块不直接 import 本文件（会成环）。由装配层注入一个只读报告器，
 * 只传 /api/... 路由与状态码，不传 URL 查询串或错误正文。 */
let requestFailureReporter = null;
let modelCatalogAuthRevision = '';
// 复用现有读回，不额外轮询。只比较公开认证事实和管理修订号，不保留凭据或账户信息。
let quotaAuthFacts, quotaConfigRevision;
let quotaAuthReadSerial = 0;
let quotaManagementReadSerial = 0;
function observeQuotaSource(auth, revision) {
  let changed = false;
  if (Array.isArray(auth?.providers)) {
    // 与 server/provider-management.js 的 projectAuth 使用共同的公开字段。
    const facts = JSON.stringify(auth.providers.map(p => [p?.providerId, p?.source === 'native-oauth',
      ['oauth', 'api-key', 'environment'].includes(p?.authType) ? p.authType : null,
      p?.authenticated, p?.credentialStored, p?.authConfigured]).sort());
    changed = quotaAuthFacts !== undefined && quotaAuthFacts !== facts;
    quotaAuthFacts = facts;
  }
  if (typeof revision === 'string') {
    changed ||= quotaConfigRevision !== undefined && quotaConfigRevision !== revision;
    quotaConfigRevision = revision;
  }
  if (changed && globalThis.document) document.dispatchEvent(new window.CustomEvent('pi-gui:quota-source-change'));
}

function observeModelCatalogResponse(url, result, mutation = false) {
  if (result?.ok !== true) return;
  const route = requestRoute(url);
  if (route === '/api/provider-auth') observeQuotaSource(result);
  const flow = result.flow;
  let changed = mutation && (['/api/project-config', '/api/project-config/scoped', '/api/restart', '/api/provider-management/commit', '/api/provider-management/sync'].includes(route)
    || /^\/api\/providers(?:\/[^/]+)?$/.test(route));
  if (route === '/api/provider-auth' && result.readbackFresh === true && flow?.state === 'success') {
    const revision = JSON.stringify([flow.id, flow.revision]);
    changed = revision !== modelCatalogAuthRevision;
    modelCatalogAuthRevision = revision;
  }
  if (changed) {
    quotaAuthReadSerial++;
    quotaManagementReadSerial++;
    if (globalThis.document) document.dispatchEvent(new window.CustomEvent('pi-gui:model-catalog-change'));
  }
}
export function confirmProviderAuth(event) {
  if (event.state === 'success' && event.readbackFresh === true && event.snapshot?.readbackFresh === true) {
    observeModelCatalogResponse('/api/provider-auth', event.snapshot);
  }
}

export function setRequestFailureReporter(fn) { requestFailureReporter = typeof fn === 'function' ? fn : null; }
function requestRoute(url) {
  try {
    const pathname = new URL(String(url), 'http://127.0.0.1').pathname;
    return /^\/api\/[A-Za-z0-9_./-]{1,80}$/.test(pathname) ? pathname : '/api/unknown';
  } catch { return '/api/unknown'; }
}
function reportRequestFailure(url, status) {
  if (!requestFailureReporter) return;
  try { requestFailureReporter(requestRoute(url), status === 0 ? 'network' : 'http', Number.isFinite(status) ? status : 0); } catch { /* logging only */ }
}

/* App-wide storage metadata and explicit diagnostics, independent of workspaces. */
export const fetchSystemStorage = ({ inspect } = {}) =>
  getJSON('/api/system/storage' + (inspect === 'plans' ? '?inspect=plans' : ''));
/* 用户级认证不携带 workspace/model generation。 */
export const readRemoteQuota = (providerId, context, force, signal) =>
  getJSON('/api/quota/' + encodeURIComponent(providerId) + '?context=' + encodeURIComponent(context) + (force ? '&force=1' : ''),
    { Accept: 'application/json' }, { signal });

export const fetchProviderAuth = () => getJSON('/api/provider-auth');
export const loginProviderAuth = (providerId) => sendJSON('/api/provider-auth/login', { body: { providerId, authType: 'oauth' }, applicationScoped: true });
export const logoutProviderAuth = (providerId) => sendJSON('/api/provider-auth/logout', { body: { providerId }, applicationScoped: true });
export const respondProviderAuth = (flowId, promptId, value) => sendJSON('/api/provider-auth/respond', { body: { flowId, promptId, value }, applicationScoped: true });
export const cancelProviderAuth = (flowId) => sendJSON('/api/provider-auth/cancel', { body: { flowId }, applicationScoped: true });
export const syncProviderAuth = () => sendJSON('/api/provider-auth/sync', { body: {}, applicationScoped: true });

export async function downloadSessionHtml(owner = null) {
  try {
    const headers = owner ? { 'X-Pi-Gui-Runtime-Owner': JSON.stringify(owner) }
      : S.legacyOwner ? { 'X-Pi-Gui-Owner': JSON.stringify(S.legacyOwner) } : {};
    const response = await fetch('/api/session-export', { method: 'POST', headers });
    if (!response.ok) return await response.json();
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'pi-session.html';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true };
  } catch { return { ok: false, error: '无法下载会话 HTML，请重试' }; }
}

/** GET 一个 JSON 接口。网络层失败返回 {ok:false, network:true}。 */
export async function getJSON(url, headers, { signal } = {}) {
  const route = requestRoute(url);
  const quotaSerial = route === '/api/provider-auth' ? ++quotaAuthReadSerial : null;
  try {
    const init = {};
    if (headers) init.headers = headers;
    if (signal) init.signal = signal;
    const r = await fetch(url, init);
    if (!signal?.aborted && r.status >= 500) reportRequestFailure(url, r.status);
    const result = await r.json();
    if (r.ok !== false && (route !== '/api/provider-auth' || quotaSerial === quotaAuthReadSerial)) observeModelCatalogResponse(url, result);
    return result;
  } catch (err) {
    const aborted = signal?.aborted || err?.name === 'AbortError';
    if (!aborted) reportRequestFailure(url, 0);
    return { ok: false, error: err.message, network: true, ...(aborted ? { aborted: true } : {}) };
  }
}

/** POST / DELETE 一个 JSON 接口。网络层失败同样返回结构化结果，不抛。 */
export async function sendJSON(url, { method = 'POST', body, contentType, headers, applicationScoped = false, signal } = {}) {
  if (url === '/api/restart' || url === '/api/sessions/switch' || url.includes('/open-session')
    || (url === '/api/command' && ['abort', 'new_session', 'fork', 'clone', 'switch_session', 'steer', 'follow_up'].includes(body?.type))) S.cancelFallback?.('user-operation');
  const opts = { method };
  if (signal) opts.signal = signal;
  if (contentType) {
    opts.headers = { 'Content-Type': contentType };
    opts.body = body;
  } else {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body || {});
  }
  if (!applicationScoped && S.legacyOwner) opts.headers = { ...opts.headers, 'X-Pi-Gui-Owner': JSON.stringify(S.legacyOwner) };
  if (headers) opts.headers = { ...opts.headers, ...headers };
  try {
    const r = await fetch(url, opts);
    if (!signal?.aborted && r.status >= 500) reportRequestFailure(url, r.status);
    const result = await r.json();
    if (signal?.aborted) return { ok: false, network: true, aborted: true };
    if (r.ok !== false) observeModelCatalogResponse(url, result, true);
    return result;
  } catch (err) {
    // Intentional cancellation (pagehide, removal, switch) is not a network fault.
    const aborted = signal?.aborted || err?.name === 'AbortError';
    if (!aborted) reportRequestFailure(url, 0);
    return { ok: false, error: err.message, network: true, ...(aborted ? { aborted: true } : {}) };
  }
}

/* ---------- pi 的 RPC 命令 ---------- */

/** 把一条 RPC 命令发进后端。这是驱动 pi 的唯一出口。 */
export async function sendCommand(cmd, { notify = true, backgroundRead = false, signal } = {}) {
  const context = feedbackContext();
  const wire = Number.isInteger(S.bridgeRun) ? { ...cmd, __bridgeRun: S.bridgeRun } : cmd;
  const j = await sendJSON('/api/command', { body: wire, signal });
  if (j.network) {
    if (notify) toast('无法连接后端：' + j.error, 'error', { context });
    /* `network` 要带出去：调用方（例如 stop）据此分清「后端明确回答」
     * 与「根本没问到」—— 后者不能当作停止已经结束。 */
    return { ok: false, network: true };
  }
  if (!j.ok && notify && !(backgroundRead && j.code === 'stale_runtime' && context !== feedbackContext())) {
    toast(j.error || '命令发送失败', 'error', { context });
  }
  return j;
}

/* ---------- 历史用户消息编辑 ---------- */

export const messageEditPreflight = body => sendJSON('/api/message-edit', { body: { action: 'preflight', ...body } });
export const messageEditResend = body => sendJSON('/api/message-edit', { body: { action: 'resend', ...body } });
/* status 是 GET，不会经过 sendJSON 的 owner 头注入；路由同样要求逐字段
 * owner 核对，缺头会得到 409 stale_runtime，让“断线后按 requestId 查询”
 * 永远查不到真实状态。这里必须显式带上当前 owner。 */
export const messageEditStatus = requestId => getJSON(
  '/api/message-edit/status?' + new URLSearchParams({ requestId }),
  S.legacyOwner ? { 'X-Pi-Gui-Owner': JSON.stringify(S.legacyOwner) } : undefined,
);
export const messageEditRecover = requestId => sendJSON('/api/message-edit', { body: { action: 'recover', requestId } });

/* Native subagent actions resolve permissions from the stable parent on the
 * backend; the renderer never supplies an executable owner or a session path. */
export const querySubagentTasks = body => sendJSON('/api/subagents/query', { body, applicationScoped: true });
export const cancelSubagentTasks = body => sendJSON('/api/subagents/cancel', { body, applicationScoped: true });
export const fetchSubagentHistory = (body, { signal } = {}) => sendJSON('/api/subagents/history', { body, applicationScoped: true, signal });
export const fetchSubagentConversation = (body, { signal } = {}) => sendJSON('/api/subagents/conversation', { body, applicationScoped: true, signal });
export const sendSubagentConversation = body => sendJSON('/api/subagents/conversation-send', { body, applicationScoped: true });
export const stopSubagentConversation = body => sendJSON('/api/subagents/conversation-stop', { body, applicationScoped: true });

/* ---------- 状态 / 项目 ---------- */

export const fetchStatus = signal => getJSON('/api/status', undefined, { signal });
export const checkClassicClone = (id, revision, source, signal) => sendJSON('/api/command/clone-status', {
  body: { id, revision }, headers: { 'X-Pi-Gui-Owner': JSON.stringify(source) }, signal,
});
let runtimeReadSequence = 0;
export async function fetchRuntimeSessions({ signal } = {}) {
  const sequence = ++runtimeReadSequence;
  const snapshot = await getJSON('/api/runtime-sessions', undefined, { signal });
  // Local ordering only; never sent to backend or displayed. Resource counts
  // have no backend revision, so views must reject delayed earlier readbacks.
  if (snapshot && typeof snapshot === 'object') Object.defineProperty(snapshot, '_runtimeReadSequence', { value: sequence });
  return snapshot;
}
/* P32.4：只读历史。只传 conversationId —— 路径由后端从 registry 记录里取。 */
export const fetchRuntimeHistory = (conversationId, { signal } = {}) =>
  getJSON('/api/runtime-sessions?' + new URLSearchParams({ conversationId }), undefined, { signal });

export async function fetchRuntimeMessageImage(scope, image, { signal } = {}) {
  try {
    const response = await fetch('/api/runtime-sessions/message-image', { method: 'POST', signal, redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, image }) });
    if (!response.ok) return { ok: false, retry: response.status === 429 || response.status === 404 };
    const mime = response.headers.get('content-type');
    const bytes = Number(response.headers.get('content-length'));
    if (!Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, mime) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > MESSAGE_IMAGE_LIMIT) {
      await response.body?.cancel();
      return { ok: false };
    }
    const blob = await response.blob();
    return blob.size === bytes && blob.type === mime ? { ok: true, blob } : { ok: false };
  } catch { return { ok: false, retry: !signal?.aborted }; }
}

/* HTML Artifact bytes are a separate, scoped read. Keep the reference and the
 * complete captured scope together so a late response cannot be retargeted. */
export const readHtmlArtifact = (id, scope, { signal } = {}) =>
  sendJSON('/api/html-artifacts/read', { body: { id, scope }, applicationScoped: true, signal });
export const htmlWidgetAction = (body, { signal } = {}) =>
  sendJSON('/api/html-widgets', { body, applicationScoped: true, signal });

export const getClassicExecutionHistory = ({ owner, branchEpoch }, { signal } = {}) =>
  sendJSON('/api/execution-history', { body: { owner, branchEpoch }, applicationScoped: true, signal });
// Manual Classic task recap uses the same owner-bound route with a separate
// read-only projection. It does not require persisted execution evidence.
export const getClassicBranchHistory = ({ owner, branchEpoch }, { signal } = {}) =>
  sendJSON('/api/execution-history', { body: { owner, branchEpoch, mode: 'task-recap' }, applicationScoped: true, signal });
export const readCompactionSummary = (body, { signal } = {}) =>
  sendJSON('/api/compaction-summary', { body, applicationScoped: true, signal });
let observeRuntimeOperation = () => {};
export function setRuntimeOperationObserver(fn) { observeRuntimeOperation = fn; }
export function runtimeSessionAction(body, { signal } = {}) {
  if (signal?.aborted) return Promise.resolve({ ok: false, network: true, aborted: true });
  // Every controller (including an already open sidebar menu or Settings
  // confirmation) rechecks here immediately before sending. Recovery reads,
  // resume and Stop are not lifecycle replacement.
  if (['restart', 'close'].includes(body?.action) && runtimeSubmissionBlocksLifecycle(body.owner)) {
    return Promise.resolve({ ok: false, code: 'runtime_submission_pending' });
  }
  observeRuntimeOperation(body);
  return sendJSON('/api/runtime-sessions', { body, applicationScoped: true, signal });
}
export const runtimeEditPreflight = (owner, edit) => runtimeSessionAction({ action: 'edit-preflight', owner, edit });
export const runtimeEditResend = (owner, edit) => runtimeSessionAction({ action: 'edit-resend', owner, edit });
export const runtimeEditStatus = (owner, requestId) => runtimeSessionAction({ action: 'edit-status', owner, requestId });
export const runtimeEditRecover = (owner, requestId) => runtimeSessionAction({ action: 'edit-recover', owner, requestId });
// Explicit content opt-in; preview/confirmation data is never persisted here.
export const previewSessionRevert = ({ evidenceIds, mode = 'confirmed_limited', conversationId, owner, evidenceRevision, includeDiff = false }) =>
  sendJSON('/api/session-revert/preview', { body: { evidenceIds, mode, includeDiff,
    ...(conversationId ? { conversationId } : {}), ...(owner ? { owner } : {}),
    ...(evidenceRevision !== undefined ? { evidenceRevision } : {}) } });
// Protocol only; P33.5 supplies the actual confirmation interface.
export const prepareSessionRevert = body => sendJSON('/api/session-revert/prepare', { body });
export const applySessionRevert = body => sendJSON('/api/session-revert/apply', { body });
export const cancelSessionRevert = body => sendJSON('/api/session-revert/cancel', { body });
export const previewSessionRevertRecovery = body => sendJSON('/api/session-revert/recover-preview', { body });
export const fetchSessionEvidence = body => sendJSON('/api/session-revert/query', { body });
/** Fetch into memory first; caller checks that the captured view is still current. */
export async function downloadSessionRevertBackup(body, isCurrent = () => true) {
  try {
    const response = await fetch('/api/session-revert/export', { method:'POST',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
    if (!response.ok) return await response.json();
    const blob = await response.blob();
    if (!isCurrent()) return {ok:false,code:'stale_runtime'};
    const url=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=url; anchor.download=body.exportName;document.body.append(anchor);anchor.click();anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);return {ok:true};
  } catch {return {ok:false,code:'export_unavailable'};}
}
export const fetchDiagnostics = () => getJSON('/api/diagnostics');
/** Renderer 结构化日志批量上报；不经过业务状态机。
 *
 * 特意不复用 sendJSON：日志通道自己失败时不能再走 requestFailureReporter
 * 生成新的日志事件（那会形成“上报失败 → 再记一条失败”的反馈回路）。
 * 这里保留 HTTP 状态码，客户端据此区分暂时断线与不可恢复错误。 */
export async function sendLogEvents(events) {
  try {
    const response = await fetch('/api/logs/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
    });
    let result = null;
    try { result = await response.json(); } catch { /* 非 JSON 响应按无效响应处理 */ }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        ...(result && typeof result.code === 'string' ? { code: result.code } : {}),
      };
    }
    if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.ok !== 'boolean') {
      return { ok: false, status: response.status, code: 'invalid_response' };
    }
    return { ...result, status: response.status };
  } catch {
    /* 不把 fetch 的异常正文带出去；调用方只需要“没拿到响应”。 */
    return { ok: false, network: true, status: 0 };
  }
}
export const fetchLogsStatus = () => getJSON('/api/logs/status');
export const fetchLogEntries = (params = {}) => getJSON('/api/logs/entries?' + new URLSearchParams(params));
export const updateLogSettings = patch => sendJSON('/api/logs/settings', { body: patch });
export const clearLogs = () => sendJSON('/api/logs/clear', { body: { confirm: true } });
export const previewLogExport = windowMinutes => sendJSON('/api/logs/export/preview', { body: { windowMinutes } });

/** 生成并保存故障报告 ZIP。响应是二进制，所以不经过 sendJSON。 */
export async function downloadLogReport({ windowMinutes = 30, description = '', repro = '' } = {}) {
  try {
    const response = await fetch('/api/logs/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, windowMinutes, description, repro }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      return { ok: false, network: false, code: body?.code || 'export_failed', reason: body?.reason || null };
    }
    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="?([^"\s;]+)"?/i);
    const filename = match ? match[1] : 'pi-gui-bugreport.zip';
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true, blob, filename };
  } catch {
    return { ok: false, network: true, code: 'export_failed', reason: null };
  }
}
export const fetchProcesses = () => getJSON('/api/processes');
export const controlProcess = body => sendJSON('/api/processes',{body});
export const fetchProcessLogs = (generation,id,revision,cursor=0) => getJSON('/api/processes?'+new URLSearchParams({generation,id,revision,cursor}));
export const fetchProjects = () => getJSON('/api/projects');
export const fetchWorktrees = project => getJSON('/api/worktrees?' + new URLSearchParams({ project }));
export async function worktreeAction(action, args, contextGeneration) {
  if (action !== 'open') return sendJSON('/api/worktrees', { body: { action, ...args, contextGeneration } });
  const controller = new AbortController();
  let timer;
  const request = sendJSON('/api/worktrees', {
    body: { action, ...args, contextGeneration }, signal: controller.signal,
  });
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, network: true, timedOut: true, code: 'worktree_open_unknown' });
    }, 10000);
  });
  try { return await Promise.race([request, deadline]); }
  finally { clearTimeout(timer); }
}

/** 版本检查（P5）。后端只读公开 GitHub Release 元数据，不下载、不安装。
 *
 *  `force` 绕过后端 30 分钟的缓存 —— 只有用户**主动**点「检查更新」时才用；
 *  自动检查走缓存，避免每次启动都打 GitHub（也避开限流）。
 *  后端对并发请求做了 single-flight，所以连点也不会打出一串请求。 */
export const fetchUpdate = (force = false) => getJSON('/api/update' + (force ? '?force=1' : ''));

/** Pi 运行时更新（Built-in Pi Updater）。
 *
 *  与上面的 `fetchUpdate` 是**两件事**：那个问「Pi GUI 自己要不要升级」，
 *  这个问「本机装着的那个 pi（外部程序）要不要升级」。后端也是两个模块、
 *  两份缓存，互不复用 —— `pi-update` 与 `update` 在代码里必须分得清。
 *
 *  检查失败会带 `errorCode`（offline / network / timeout / invalid-response /
 *  foreign-package），它**只影响这一块 UI**，不影响启动 / 聊天 / 其它面板。
 *  `force` 只有用户主动点「检查 Pi 更新」时才用，绕过后端 30 分钟缓存。 */
export const fetchPiUpdate = (force = false) => getJSON('/api/pi-update' + (force ? '?force=1' : ''));

/** 启动 Pi 更新（写操作）。
 *
 *  更新确认只传动作、确认标志、版本和后端签发的 confirmationId。
 *  `action:'update'` / `confirm:true` / 两个 expected 版本号。`__expectedCwd`
 *  是「工作区没在切」的守卫（与 mcp-native 的 staleGuard 同一套）——
 *  点按钮那一刻的 cwd 带上去，切了项目就让后端拒掉，而不是去替换正在换的 runtime。
 *
 *  **不接受任何执行参数**：没有 command、没有 args、没有 URL。后端跑什么
 *  由它自己证明（官方包 + 官方入口），前端说什么都不算。 */
export const postPiUpdate = (body) =>
  sendJSON('/api/pi-update', { body: { ...body, __expectedCwd: S.cwd } });

/* ---------- 首次环境检查 / 安装 ----------
 *
 * 这是**第三件事**，别和上面两个混：
 *   /api/update     —— Pi GUI 自己要不要升级；
 *   /api/pi-update  —— 本机已装的 Pi 运行时要不要升级；
 *   /api/environment—— 本机有没有 Node / Pi / Git，缺的怎么装。
 *
 * 前端只送组件 id、后端给的 planId 与布尔确认；不送路径、URL、命令或参数。
 * 安装是用户级、无提权的，真正的下载/校验/解压/npm 全在后端。写操作都带
 * applicationScoped：环境是整机共享的，不属于某个项目，不能带项目级 owner 头。 */

/** 读取环境报告。后端有 5 秒缓存，正常打开界面不需要 force。 */
export const fetchEnvironment = (force = false) =>
  getJSON('/api/environment' + (force ? '?recheck=1' : ''));

/** 用户主动点「重新检查」时清缓存并在本地探测，由后端清理已失效的推迟记录。 */
export const recheckEnvironment = () => sendJSON('/api/environment/recheck', { applicationScoped: true });

/** 启动安装任务。`planId` 是检测时报告给出的计划指纹：环境在确认期间变了，
 *  后端会拒掉并要求重新检查，而不是照着旧计划装错东西。 */
export const startEnvironmentInstall = ({ planId, components, consent }) =>
  sendJSON('/api/environment/install', {
    applicationScoped: true,
    body: { planId, components, consent: consent === true },
  });

/** 读一次安装任务（轮询兜底；正常情况下走 SSE `environment_job`）。 */
export const fetchEnvironmentJob = (id) =>
  getJSON('/api/environment/job?id=' + encodeURIComponent(String(id || '')));

/** 取消安装：后端会杀掉子进程树并清理这次任务的临时目录。 */
export const cancelEnvironmentInstall = (id) =>
  sendJSON('/api/environment/cancel', { applicationScoped: true, body: { id } });

/** 手动指定 Pi 可执行文件路径；传 null 清除。环境变量 PI_BIN 存在时后端拒绝。 */
export const setEnvironmentPiPath = (path) =>
  sendJSON('/api/environment/pi-path', { applicationScoped: true, body: { path } });

/** 推迟独立于完成记录，只有完成向导才要求必需项就绪。 */
export const ackEnvironmentSetup = ({ completed = false, skippedOptional = false, deferKey } = {}) =>
  sendJSON('/api/environment/ack', { applicationScoped: true, body: deferKey ? { deferKey } : { completed, skippedOptional } });

export const createProject = (path, name) => sendJSON('/api/projects', { body: { path, name } });
export const deleteProject = (path) => sendJSON('/api/projects?path=' + encodeURIComponent(path), { method: 'DELETE' });
export const activateProject = (path) => sendJSON('/api/projects/activate', { body: { path } });
export const listDirectory = (target) =>
  getJSON('/api/fs' + (target ? '?path=' + encodeURIComponent(target) : ''));

export const restartBackend = () => sendJSON('/api/restart');

/* ---------- 当前项目的配置 ---------- */

/** No target retains the Classic preference-restore contract. A settings panel
 * passes its captured target for both reads and writes; the current selection
 * and Classic cwd/owner cannot silently replace it after an await. */
export const fetchProjectConfig = (target = null, { signal } = {}) => target?.kind === 'runtime'
  ? getJSON('/api/project-config/scoped', { 'X-Pi-Gui-Project-Scope': JSON.stringify(target.scope) }, { signal })
  : getJSON('/api/project-config', target?.owner ? { 'X-Pi-Gui-Owner': JSON.stringify(target.owner) } : undefined, { signal });

export const fetchDraftModelOptions = (scope, { signal } = {}) =>
  getJSON('/api/project-config/model-options', { 'X-Pi-Gui-Project-Scope': JSON.stringify(scope) }, { signal });

export const saveProjectConfig = (config, target = null, { signal } = {}) => target?.kind === 'runtime'
  ? sendJSON('/api/project-config/scoped', { method: 'PUT', body: config, signal, applicationScoped: true,
    headers: { 'X-Pi-Gui-Project-Scope': JSON.stringify(target.scope) } })
  : sendJSON('/api/project-config', { method: 'PUT', signal, body: { ...config, __expectedCwd: target ? target.cwd : S.cwd },
    ...(target ? { applicationScoped: true, headers: target.owner ? { 'X-Pi-Gui-Owner': JSON.stringify(target.owner) } : {} } : {}) });

/* ---------- 供应商 ---------- */

export const fetchProviders = () => getJSON('/api/providers');
export const saveProvider = (name, config) => sendJSON('/api/providers', { body: { name, config } });
export const deleteProvider = (name) => sendJSON('/api/providers/' + encodeURIComponent(name), { method: 'DELETE' });
export const fetchProviderModels = (payload) => sendJSON('/api/providers/models', { body: payload });

const providerManagementRoot = '/api/provider-management';
async function providerManagementPost(route, kind, body) {
  let safe;
  try { safe = validateProviderRequest(kind, body); }
  catch (error) { return providerContractError('invalid_request', error.fieldErrors); }
  const options = { body: safe, applicationScoped: true };
  if (!['drafts', 'credential-stage', 'commit'].includes(kind)) return sendJSON(providerManagementRoot + route, options);
  // 只停止等待本地端点，不宣称取消写盘或重发提交；重试仍使用原 requestId。
  const controller = new AbortController();
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      resolve({ ok: false, network: true, aborted: true });
      controller.abort();
    }, 45000);
  });
  const request = sendJSON(providerManagementRoot + route, { ...options, signal: controller.signal });
  try { return await Promise.race([request, deadline]); }
  finally { clearTimeout(timer); }
}
/** 供应商管理快照。
 *
 * 这里不能复用 getJSON：调用方必须拿到 HTTP 状态，才能区分
 * 「管理功能明确未启用（422 unsupported）」与「服务器/权限/合同异常」。
 * 后者绝不能降级到旧 /api/providers 写入。失败原因只保留固定结构，
 * 不把响应正文或网络异常文本当成能力判断依据。 */
export async function fetchProviderManagement({ signal } = {}) {
  const quotaSerial = ++quotaManagementReadSerial;
  const authSerial = ++quotaAuthReadSerial;
  try {
    const response = await fetch(providerManagementRoot, signal ? { signal } : undefined);
    if (response.status >= 500) reportRequestFailure(providerManagementRoot, response.status);
    let body;
    try {
      body = await response.json();
    } catch {
      return { ok: false, code: 'invalid_response', message: '供应商管理接口返回了无法识别的响应。', status: response.status };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, code: 'invalid_response', message: '供应商管理接口返回了无法识别的响应。', status: response.status };
    }
    if (response.status === 200 && body.ok && !signal?.aborted && quotaSerial === quotaManagementReadSerial) {
      observeQuotaSource(authSerial === quotaAuthReadSerial ? body.auth : null, body.revision);
    }
    return { ...body, status: response.status };
  } catch (err) {
    if (!signal?.aborted) reportRequestFailure(providerManagementRoot, 0);
    return { ok: false, code: 'unavailable', message: '无法连接供应商管理接口。', error: err.message, network: true, status: 0 };
  }
}
export async function fetchProviderServiceCache(serviceId) {
  const route = `${providerManagementRoot}/services/${encodeURIComponent(serviceId)}/cache`;
  try {
    const response = await fetch(route);
    if (response.status >= 500) reportRequestFailure(route, response.status);
    let body;
    try { body = await response.json(); } catch {
      return { ok: false, code: 'invalid_response', message: '供应商缓存接口返回了无法识别的响应。', status: response.status };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, code: 'invalid_response', message: '供应商缓存接口返回了无法识别的响应。', status: response.status };
    }
    return { ...body, status: response.status };
  } catch (err) {
    reportRequestFailure(route, 0);
    return { ok: false, code: 'unavailable', message: '无法连接供应商缓存接口。', error: err.message, network: true, status: 0 };
  }
}
export const saveProviderDraft = payload => providerManagementPost('/drafts', 'drafts', payload);
export const commitProviderDraft = payload => providerManagementPost('/commit', 'commit', payload);
/* 表单内直接输入 API Key（P0 整改）：暂存/清除/放弃都经同一受认证管理通道。
 * 密钥只出现在这一个请求体里；请求体不写入访问日志（供应商管理路由从不记录 body）。 */
export const stageProviderCredential = payload => providerManagementPost('/credential-stage', 'credential-stage', payload);
export const authorizeProviderDiscovery = payload => providerManagementPost('/discovery-authorizations', 'authorize', payload);
export const revokeProviderDiscovery = payload => providerManagementPost('/discovery-authorizations/revoke', 'revoke', payload);
export const discoverProviderModels = payload => providerManagementPost('/discover', 'discover', payload);
export const testProviderConnection = payload => providerManagementPost('/test', 'test', payload);
export const testProviderModel = payload => providerManagementPost('/model-test', 'model-test', payload);
export const syncProviderConfiguration = payload => providerManagementPost('/sync', 'sync', payload);
export const fetchProviderOperation = id => isOpaqueId(id) ? getJSON(providerManagementRoot + '/operations/' + id) : Promise.resolve(providerContractError('invalid_request'));
export const cancelProviderOperation = (id, payload) => isOpaqueId(id) ? providerManagementPost('/operations/' + id + '/cancel', 'cancel', payload) : Promise.resolve(providerContractError('invalid_request'));

/* ---------- Git 变更 ---------- */

/* P32.4-C：Changes 要跟随 focused 的并行会话。这里**只放 conversationId** ——
 * 工作区根由后端从 registry 记录解析；前端永远不提交文件系统路径。 */
let gitConversationId = null;
export function setGitConversationScope(id) {
  const next = typeof id === 'string' && id ? id : null;
  if (next === gitConversationId) return;
  gitConversationId = next;
  document.dispatchEvent(new window.CustomEvent('pi-gui:git-scope'));
}
export function gitConversationScope() { return gitConversationId; }
const gitScopeHeaders = (id = gitConversationId) => (id ? { 'X-Pi-Gui-Conversation': id } : undefined);

/* Specs reuse the focused conversation scope used by Changes. The backend
 * resolves that ID to a workspace root; no filesystem path crosses the wire. */
export const fetchSpecs = () => getJSON('/api/specs', gitScopeHeaders());
export const fetchSpecDocument = (id, workspace, generation) => getJSON(
  '/api/specs/document?' + new URLSearchParams({ id, workspace: workspace?.id || '', generation: String(generation ?? '') }),
  gitScopeHeaders()
);

/* Files and Terminal reuse the focused conversation's workspace scope.
 * The renderer sends only the opaque workspace token and a relative path. */
export const fetchFiles = (dir = '', options = {}) => {
  const { workspace, generation, root = '', hidden = false, signal } = options;
  const headers = typeof options.conversationId === 'string' && options.conversationId
    ? fileLinkHeaders(options.conversationId)
    : gitScopeHeaders();
  return getJSON(
  '/api/files?' + new URLSearchParams({
    dir,
    ...(root ? { root } : {}),
    links: 'metadata',
    workspace: workspace?.id || '',
    generation: String(generation ?? ''),
    hidden: hidden ? '1' : '0',
  }),
  headers, { signal });
};

/* `workspace` 是文件树的不透明令牌；消息引用没有令牌，改用消息自己的
 * 工作区根 + 后端签发的 fileId。两者后端都会复核，页面只能让它失败。 */
export const fetchFileDocument = (
  filePath,
  workspace,
  generation,
  /* 不提供“当前焦点会话”的默认值：调用方必须显式给出这条文件所属的
   * conversationId（经典会话传 null）。否则切到别的会话后，一个迟到的
   * 文档请求会落到错误的工作区。 */
  { root = '', fileId = '', conversationId = null, signal } = {},
) => getJSON(
  '/api/files/document?' + new URLSearchParams({
    path: filePath,
    workspace: workspace?.id || '',
    generation: String(generation ?? ''),
    ...(root ? { root } : {}),
    ...(fileId ? { fileId } : {}),
  }),
  fileLinkHeaders(conversationId),
  { signal },
);

/* 消息内文件引用使用**消息自己的会话身份**，而不是当前全局焦点。
 * 经典会话没有 id，此时不带请求头，由后端使用经典聊天的工作区。
 * 第二个参数必须由调用方显式给出（包括经典会话的 null），避免回落到焦点会话。 */
const fileLinkHeaders = (conversationId) => (typeof conversationId === 'string' && conversationId
  ? { 'X-Pi-Gui-Conversation': conversationId }
  : undefined);

export const fetchFileMetadata = (
  filePath,
  conversationId,
  { root = '', fileId = '', workspace, generation, includeLinks = false, signal } = {},
) => getJSON(
  '/api/files/metadata?' + new URLSearchParams({
    path: filePath,
    ...(includeLinks ? { links: 'metadata' } : {}),
    ...(root ? { root } : {}),
    ...(fileId ? { fileId } : {}),
    ...(workspace?.id ? { workspace: workspace.id } : {}),
    ...(generation !== undefined && generation !== null ? { generation: String(generation) } : {}),
  }),
  fileLinkHeaders(conversationId),
  { signal },
);

export const beginFileEdit = (filePath, conversationId, binding = {}, { signal } = {}) => sendJSON(
  '/api/files/edit', {
    body: { path: filePath, workspace: binding.workspace || '', generation: binding.generation, fileId: binding.fileId || '' },
    headers: fileLinkHeaders(conversationId), signal,
  },
);

export const saveFileEdit = (body, conversationId, { signal } = {}) => sendJSON(
  '/api/files/save', { body, headers: fileLinkHeaders(conversationId), signal },
);

export const findWorkspaceFile = (name, conversationId, { root = '', signal } = {}) => getJSON(
  '/api/files/find?' + new URLSearchParams({ name, ...(root ? { root } : {}) }),
  fileLinkHeaders(conversationId),
  { signal },
);

async function fetchAsset(pathname, conversationId, signal) {
  try {
    const res = await fetch(pathname, {
      headers: fileLinkHeaders(conversationId),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      return { ok: false, code: body?.code || 'asset_unavailable', error: body?.error || '无法读取图片。' };
    }
    const type = res.headers.get('content-type') || '';
    if (!type.startsWith('image/')) return { ok: false, code: 'unsupported_type', error: '这个格式不支持内联预览。' };
    return { ok: true, blob: await res.blob(), type };
  } catch (error) {
    const aborted = error?.name === 'AbortError';
    return { ok: false, code: aborted ? 'aborted' : 'network', error: error.message, ...(aborted ? { aborted: true } : {}) };
  }
}

/** 图片预览走 fetch 而不是 <img src>：会话身份必须随请求头发出去。 */
export function fetchFileAsset(
  filePath,
  conversationId,
  { root = '', fileId = '', workspace, generation, signal } = {},
) {
  const query = new URLSearchParams({
    path: filePath,
    ...(root ? { root } : {}),
    ...(fileId ? { fileId } : {}),
    ...(workspace?.id ? { workspace: workspace.id } : {}),
    ...(generation !== undefined && generation !== null ? { generation: String(generation) } : {}),
  });
  return fetchAsset('/api/files/asset?' + query, conversationId, signal);
}

/* ---------- 工作区外文件（只能在已有授权下读取） ---------- */

const externalHeaders = (conversationId) => fileLinkHeaders(conversationId);

export const fetchExternalFileMetadata = (filePath, grantId, conversationId, { signal } = {}) => getJSON(
  '/api/files/external/metadata?' + new URLSearchParams({ path: filePath, grant: grantId }),
  externalHeaders(conversationId),
  { signal },
);

export function fetchExternalFileDocument(filePath, grantId, conversationId, { signal } = {}) {
  return getJSON(
    '/api/files/external/document?' + new URLSearchParams({ path: filePath, grant: grantId }),
    externalHeaders(conversationId),
    { signal },
  );
}

export function fetchExternalFileAsset(filePath, grantId, conversationId, { signal } = {}) {
  return fetchAsset(
    '/api/files/external/asset?' + new URLSearchParams({ path: filePath, grant: grantId }),
    conversationId,
    signal,
  );
}

/* Unified preview content is binary and bounded by backend policy. The client
 * consumes chunks sequentially; the authorization identity is repeated for each
 * chunk so each read observes the current workspace/grant ledger. */
async function fetchPreviewBytes(url, conversationId, signal, range) {
  try {
    const response = await fetch(url, { headers: { ...fileLinkHeaders(conversationId), ...(range ? { Range: range } : {}) }, ...(signal ? { signal } : {}) });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      return { ok: false, code: body?.code || 'content_unavailable', error: body?.error || '无法读取文件。' };
    }
    const declared = Number(response.headers.get('content-length'));
    const limit = 8 * 1024 * 1024;
    if (Number.isFinite(declared) && declared > limit) { await response.body?.cancel?.(); return { ok: false, code: 'oversized' }; }
    let bytes;
    if (response.body?.getReader) {
      const reader = response.body.getReader(), chunks = []; let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read(); if (done) break;
          total += value.byteLength;
          if (total > limit) { await reader.cancel(); return { ok: false, code: 'oversized' }; }
          chunks.push(value);
        }
      } finally { reader.releaseLock?.(); }
      bytes = new Uint8Array(total); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    } else {
      bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > limit) return { ok: false, code: 'oversized' };
    }
    const contentRange = response.headers.get('content-range') || '';
    const matched = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
    if (range && (!matched || response.status !== 206)) return { ok: false, code: 'file_changed' };
    return { ok: true, bytes, type: response.headers.get('content-type') || '',
      ...(matched ? { rangeStart: Number(matched[1]), rangeEnd: Number(matched[2]), rangeTotal: Number(matched[3]) } : {}) };
  } catch (error) {
    return { ok: false, code: error?.name === 'AbortError' ? 'aborted' : 'network', aborted: error?.name === 'AbortError' };
  }
}
function previewIdentityParams(filePath, conversationId, options = {}) {
  return new URLSearchParams({
    path: filePath,
    fileId: options.fileId || '',
    ...(options.root ? { root: options.root } : {}),
    ...(options.workspace?.id ? { workspace: options.workspace.id } : {}),
    ...(options.generation !== undefined && options.generation !== null ? { generation: String(options.generation) } : {}),
    ...(typeof conversationId === 'string' && conversationId ? { conversation: conversationId } : {}),
  });
}
export async function fetchFilePreviewContent(filePath, conversationId, { root = '', fileId = '', workspace, generation, range, signal } = {}) {
  const query = previewIdentityParams(filePath, conversationId, { root, fileId, workspace, generation });
  return fetchPreviewBytes('/api/files/content?' + query, conversationId, signal, range);
}
export async function fetchExternalFilePreviewContent(filePath, grantId, fileId, conversationId, { range, signal } = {}) {
  const query = new URLSearchParams({ path: filePath, grant: grantId, fileId,
    ...(typeof conversationId === 'string' && conversationId ? { conversation: conversationId } : {}) });
  return fetchPreviewBytes('/api/files/external/content?' + query, conversationId, signal, range);
}
export function filePreviewMediaUrl(request) {
  const external = request?.external === true;
  const query = external
    ? new URLSearchParams({ path: request.path || '', grant: request.grantId || '', fileId: request.fileId || '' })
    : previewIdentityParams(request?.path || '', request?.conversationId, { ...request, root: request?.cwd || '' });
  if (request?.conversationId) query.set('conversation', request.conversationId);
  return `/api/files/${external ? 'external/' : ''}content?${query}`;
}
export const searchWorkspaceFiles = (q, conversationId, { workspace, generation, root = '', hidden = false, signal } = {}) => getJSON(
  '/api/files/search?' + new URLSearchParams({ q: String(q || '').slice(0, 200), ...(root ? { root } : {}), links: 'metadata',
    workspace: workspace?.id || '', generation: String(generation ?? ''), hidden: hidden ? '1' : '0' }),
  fileLinkHeaders(conversationId), { signal },
);

export const fetchExternalGrants = (conversationId) => getJSON(
  '/api/files/grants',
  externalHeaders(conversationId),
);

export const revokeExternalGrant = (grantId, conversationId) => sendJSON(
  '/api/files/grants/revoke',
  { body: { id: grantId }, headers: externalHeaders(conversationId) },
);

/** 用系统默认程序打开 / 在文件管理器中显示前，先让后端认可这个相对路径。
 *  返回的绝对路径只用于 Electron 主进程与“复制完整路径”。
 *  文件引用必须带 `root` + `fileId`；文件树用 `workspace` + `generation`。 */
export function authorizeFileOpen(request, conversationId) {
  const source = typeof request === 'string' ? { path: request } : (request || {});
  const id = source.conversationId !== undefined ? source.conversationId : conversationId;
  return sendJSON('/api/files/open-target', {
    body: {
      path: source.path,
      root: source.root || source.cwd || '',
      fileId: source.fileId || '',
      workspace: source.workspace || null,
      generation: source.generation,
      action: source.action || 'open',
    },
    headers: fileLinkHeaders(id),
  });
}

export function authorizeExternalFileOpen({ path, grantId, conversationId, action = 'open' } = {}) {
  return sendJSON('/api/files/external/open-target', {
    body: { path, grant: grantId, action },
    headers: fileLinkHeaders(conversationId),
  });
}

export const fetchTerminalStatus = () => getJSON('/api/terminal/status', gitScopeHeaders());

/* A terminal session is authorized against the workspace that started it.
 * `gitConversationId` changes (or is cleared by `showChat()`) before a project
 * switch reaches the terminal, so Stop must keep the scope captured at start
 * time. Otherwise the backend refuses the scoped stop and the PTY outlives the
 * workspace it belongs to. Only the opaque conversation id is retained; the
 * workspace root still resolves inside the backend. */
const terminalScopes = new Map();
function rememberTerminalScope(id, conversationId) {
  if (typeof id !== 'string' || !id || terminalScopes.has(id)) return;
  terminalScopes.set(id, conversationId);
}
function rememberListedScopes(sessions, conversationId) {
  if (!Array.isArray(sessions)) return;
  for (const session of sessions) rememberTerminalScope(session?.id, conversationId);
}

export const startTerminal = ({ cols, rows } = {}) => {
  const conversationId = gitConversationId;
  return sendJSON('/api/terminal', {
    headers: gitScopeHeaders(conversationId),
    body: { action: 'start', ...(Number.isFinite(cols) && Number.isFinite(rows) ? { cols, rows } : {}) },
  }).then((result) => {
    /* A reused session belongs to the conversation that spawned it. Do not let
     * a later start from a sibling conversation replace the scope that is
     * allowed to stop it after a workspace change. */
    rememberTerminalScope(result?.session?.id, conversationId);
    return result;
  });
};

/* P2: always create a new tab in the focused workspace. The server owns the
 * session id and the workspace binding; the renderer only reports dimensions. */
export const createTerminal = ({ cols, rows } = {}) => {
  const conversationId = gitConversationId;
  return sendJSON('/api/terminal', {
    headers: gitScopeHeaders(conversationId),
    body: { action: 'create', ...(Number.isFinite(cols) && Number.isFinite(rows) ? { cols, rows } : {}) },
  }).then((result) => {
    rememberTerminalScope(result?.session?.id, conversationId);
    return result;
  });
};

/* Only the sessions of the focused workspace come back. The server filters by
 * workspace identity; the renderer never guesses another workspace's ids. */
export const listTerminals = () => {
  /* Capture the scope at request time. If the user switches workspace while
   * the list is in flight, the response still describes the old workspace;
   * tagging those ids with the new conversation would make their close/stop
   * headers wrong even after the user returns. */
  const conversationId = gitConversationId;
  return sendJSON('/api/terminal', {
    headers: gitScopeHeaders(conversationId),
    body: { action: 'list' },
  }).then((result) => {
    rememberListedScopes(result?.sessions, conversationId);
    return result;
  });
};

export const readTerminal = (id, since = 0) => getJSON(
  '/api/terminal?' + new URLSearchParams({ id, since: String(since) }),
  gitScopeHeaders()
).then((result) => {
  /* Keep the captured scope after a normal exit: closing or restarting the tab
   * still needs the conversation that owns the session. */
  if (result?.code === 'terminal_missing') terminalScopes.delete(id);
  return result;
});
export const writeTerminal = (id, data) => sendJSON('/api/terminal', { headers: gitScopeHeaders(), body: { action: 'input', id, data } });
export const resizeTerminal = (id, cols, rows) => sendJSON('/api/terminal', {
  headers: gitScopeHeaders(),
  body: { action: 'resize', id, cols, rows },
});
/* Keep Alive is a per-session server flag, not a heartbeat. Use the scope
 * captured when the session was created/listed so a focus change cannot make
 * an otherwise valid request look cross-workspace. */
export const setTerminalKeepAlive = (id, enabled) => {
  const conversationId = terminalScopes.get(id);
  return sendJSON('/api/terminal', {
    headers: gitScopeHeaders(conversationId),
    body: { action: 'keep-alive', id, enabled: enabled === true },
  }).then((result) => {
    if (result?.code === 'terminal_missing') terminalScopes.delete(id);
    return result;
  });
};
export const stopTerminal = (id) => {
  const conversationId = terminalScopes.get(id);
  return sendJSON('/api/terminal', {
    headers: gitScopeHeaders(conversationId),
    body: { action: 'stop', id },
  }).then((result) => {
    /* The shell is gone but an exited tab may still be restarted in place; the
     * scope stays until `closeTerminal` removes the tab. */
    if (result?.code === 'terminal_missing') terminalScopes.delete(id);
    return result;
  });
};

/* Close the tab: stop the shell and forget its record. Uses the scope captured
 * when the session was created/listed so a focus change does not leave an
 * untracked PTY behind. */
export const closeTerminal = (id) => {
  const conversationId = terminalScopes.get(id);
  return sendJSON('/api/terminal', {
    headers: gitScopeHeaders(conversationId),
    body: { action: 'close', id },
  }).then((result) => {
    if (result?.ok || result?.code === 'terminal_missing'
      || result?.code === 'stale_workspace' || result?.code === 'unknown_conversation') {
      terminalScopes.delete(id);
    }
    return result;
  });
};

export const fetchGitStatus = () => getJSON('/api/git/status', gitScopeHeaders());

/* Headers are captured by the review coordinator before an async operation.
 * No cwd, file path or permanent storage key is inferred by the renderer. */
export const fetchReviewComments = headers => getJSON('/api/review-comments', headers);
export const persistReviewComments = (body, headers) => sendJSON('/api/review-comments', { body, headers });
export const candidateRunAction = (body, headers) => sendJSON('/api/candidate-runs', {body,headers});
export const collabDocumentAction = (body, headers) => sendJSON('/api/collab-documents', {body,headers});

/** 拉某个文件的 diff。`context` 为 undefined 时不传，由 git 用默认上下文；
 *  传数字或 'all' 则是用户显式要求展开更多上下文 —— 这必须重新问后端，
 *  前端无法从已截断的正文里补出被 git 裁掉的上下文行。 */
export const fetchGitDiff = (path, context) =>
  sendJSON('/api/git/diff', { headers: gitScopeHeaders(), body: context === undefined || context === null ? { path } : { path, context } });

/** 撤销单个文件。两个布尔是**授权开关**，默认全关：
 *  deleteUntracked 允许删除未跟踪文件，unstage 允许取消暂存（会改 index）。 */
export const restoreGitPath = (path, { deleteUntracked = false, unstage = false } = {}, conversationId = gitConversationId) =>
  sendJSON('/api/git/restore', {
    headers: gitScopeHeaders(conversationId),
    body: { path, deleteUntracked: Boolean(deleteUntracked), unstage: Boolean(unstage) },
  });

/** 撤销全部。不接受 path —— 作用于整个工作区。
 *
 *  不带 `planned` 是**干跑**：只拿回计划（会恢复几个 / 取消暂存几个 / 删几个），
 *  一个字都不动。用户看过计划点头后再带 `planned: true` 重发，这次才真的执行。
 *  两个布尔是授权开关：unstage 允许取消暂存（会改 index），
 *  deleteUntracked 允许删除未跟踪文件。 */
export const restoreAllGitPaths = ({ deleteUntracked = false, unstage = false, planned = false } = {}, conversationId = gitConversationId) =>
  sendJSON('/api/git/restore-all', {
    headers: gitScopeHeaders(conversationId),
    body: { deleteUntracked: Boolean(deleteUntracked), unstage: Boolean(unstage), planned: Boolean(planned) },
  });

/** 只做校验并拿回绝对路径；真正「用系统默认程序打开」由 Electron 侧完成。 */
export const resolveGitOpenTarget = (path) => sendJSON('/api/git/open', { headers: gitScopeHeaders(), body: { path } });

/* ---------- Skills（列表 / 详情 / 启停 + 第二阶段 A 的管理接口） ----------
 *
 * 管理接口显式带 `?project=<项目 ID>|none`：技能页的项目选择器只是换一个
 * **查看 / 管理** 的对象，不切换真实工作区。写操作缺这个参数，服务端直接 400；
 * 页面看到的项目与服务端写入的项目因此不会对不上。 */
const skillsUrl = (path, project) => path + (project ? '?project=' + encodeURIComponent(project) : '');
const skillsSend = (path, project, options = {}) => sendJSON(skillsUrl(path, project), {
  ...options, headers: { ...gitScopeHeaders(), ...options.headers },
});

/** 当前可用的 Skills。后端会自己去问当前会话的 pi（get_commands）确认哪些真的加载了，
 *  所以这个接口可能比普通 GET 慢一点（一次 RPC 往返）。 */
export const fetchSkills = (project) => getJSON(skillsUrl('/api/skills', project), gitScopeHeaders());

/** 单个 Skill 的详情（含 SKILL.md 正文供编辑器读取）。id 是后端给的稳定 ID ——
 *  前端**不传路径**，路径由后端在自己的索引里查。 */
export const fetchSkillDetail = (id, project) => getJSON(skillsUrl('/api/skills/' + encodeURIComponent(id), project), gitScopeHeaders());

/** 编辑器读取可写的 SKILL.md 源文件：正文、表单投影、换行 / BOM、baseHash。
 *  只有落在可写技能目录里的技能才有这个接口的结果；只读技能会返回 403 与原因。 */
export const fetchSkillSource = (id, project) =>
  getJSON(skillsUrl('/api/skills/' + encodeURIComponent(id) + '/source', project), gitScopeHeaders());

/** 启用 / 停用。后端会写进 pi 官方的 settings.json（用户级写全局、项目级写项目），
 *  返回里带 restartRequired —— pi 只在启动时读 settings，所以要重启才生效。 */
export const setSkillEnabled = (id, enabled, project) =>
  skillsSend('/api/skills/' + encodeURIComponent(id), project, { method: 'PUT', body: { enabled } });

/** 新建：{ name, description, body, target, ... }，服务端校验名称与 frontmatter。 */
export const createSkill = (project, body) => skillsSend('/api/skills/create', project, { body });
/** 只校验、不落盘（编辑器实时提示用）。project 决定「同名检查」看的是哪个项目。 */
export const checkSkill = (project, body) => skillsSend('/api/skills/check', project, { body });
/** 保存编辑（表单 mode:form 或源文件 mode:raw，带 baseHash 防覆盖别人的修改）。 */
export const saveSkill = (id, project, body) =>
  skillsSend('/api/skills/' + encodeURIComponent(id) + '/source', project, { method: 'PUT', body });
/** 删除：进回收站，返回可撤销令牌。 */
export const deleteSkill = (id, project) =>
  skillsSend('/api/skills/' + encodeURIComponent(id), project, { method: 'DELETE' });
/** 撤销一次写入（安装 / 编辑 / 删除 / 导入）。令牌由服务端发。 */
export const undoSkillChange = (token) => skillsSend('/api/skills/undo/' + encodeURIComponent(token), null, {});

/** 导入暂存：把选中的文件（base64）交给服务端生成计划；这一步什么都不写。 */
export const stageSkillImport = (body) => skillsSend('/api/skills/import/stage', null, { body });
/** 导入提交：带上计划令牌与目标位置，服务端重新校验后落盘。 */
export const commitSkillImport = (project, body) => skillsSend('/api/skills/import/commit', project, { body });

/** 扫描其他 Agent 工具的技能目录（只读）。 */
export const scanExternalSkills = (project) => getJSON(skillsUrl('/api/skills/external', project), gitScopeHeaders());
/** 导入扫描结果里勾选的技能。 */
export const importExternalSkills = (project, body) => skillsSend('/api/skills/external/import', project, { body });

/** 技能市场：状态只读本机缓存；下面三个动作才会联网，全部由用户手势触发。 */
export const fetchSkillMarket = () => getJSON('/api/skills/market', gitScopeHeaders());
export const refreshSkillMarket = (body) => skillsSend('/api/skills/market/refresh', null, { body });
export const skillMarketSources = (body) => skillsSend('/api/skills/market/sources', null, { body });
export const previewSkillMarketEntry = (body) => skillsSend('/api/skills/market/preview', null, { body });
export const fetchSkillMarketFile = (previewId, path) =>
  getJSON('/api/skills/market/preview/' + encodeURIComponent(previewId) + '/file?' + new URLSearchParams({ path }), gitScopeHeaders());
export const installSkillMarketEntry = (project, body) => skillsSend('/api/skills/market/install', project, { body });

/** MCP 原生能力摘要由服务端诊断保留；MCP 管理页不再渲染能力报告。 */
/* P20.6 原生 MCP：Server 明细（GET，轻量摘要 + 上次运行时状态）与
 * 显式状态刷新（POST，会启动用户的 stdio servers，只在用户手势时调用）。 */
function mcpHeaders(workspace) {
  if (!workspace) return undefined;
  const target = workspace.conversationId ? { conversationId: workspace.conversationId } : { project: workspace.projectPath };
  return { 'X-Pi-Gui-Mcp-Workspace': encodeURIComponent(JSON.stringify(target)) };
}
const mcpGet = (url, workspace) => getJSON(url, mcpHeaders(workspace));
const mcpSend = (url, body, workspace, signal) => sendJSON(url, {
  signal,
  body: { ...body, __expectedCwd: workspace ? workspace.projectPath : S.cwd },
  ...(workspace ? { headers: mcpHeaders(workspace), applicationScoped: true } : {}),
});
export const fetchMcpServers = workspace => mcpGet('/api/mcp/servers', workspace);
export const refreshMcpStatus = workspace => mcpSend('/api/mcp/status', {}, workspace);
/** 受控动作：add / remove / login / logout（enable 等走 /mcp TUI，不在此）。 */
export const mcpServerAction = (payload, workspace) => mcpSend('/api/mcp/servers', payload, workspace);

/* P20.7 MCP 管理：配置编辑 / 启停 / 测试 / 市场 / 外部导入。
 *
 * 这些接口**不传凭据值以外的东西**给 renderer：读取详情时 env/header 的
 * 敏感字面值只回 `secret:true`，UI 用 `keep` 语义保留；市场安装只传
 * catalogId，command / url 由服务端目录模板决定。 */
export const fetchMcpConfig = workspace => mcpGet('/api/mcp/config', workspace);
export const fetchMcpConfigDetail = (scope, name, workspace) =>
  mcpGet('/api/mcp/config?' + new URLSearchParams({ scope, name }), workspace);
export const mcpConfigAction = (payload, workspace, signal) => mcpSend('/api/mcp/config', payload, workspace, signal);
export const fetchMcpMarket = (params = {}, workspace) => mcpGet('/api/mcp/market?' + new URLSearchParams(params), workspace);
export const fetchMcpMarketSources = workspace => mcpGet('/api/mcp/market/sources', workspace);
export const mcpMarketAction = (payload, workspace) => mcpSend('/api/mcp/market', payload, workspace);
export const fetchMcpImport = workspace => mcpGet('/api/mcp/import', workspace);
export const mcpImportApply = (payload, workspace) => mcpSend('/api/mcp/import', payload, workspace);
/* P19 的只读协议探测仍由服务端与文档保留；扩展页不再读取它。 */
export const fetchExtensions = () => getJSON('/api/extensions', gitScopeHeaders());

/** 已知第三方 Capability 的一键安装（`POST /api/capabilities/install`）。
 *
 *  body **只送 `capabilityId`**（外加仓库惯例的工作区过期守卫 `__expectedCwd`）
 *  —— 包名由后端的固定 allowlist 决定，前端传什么都不算，所以这个接口在结构上
 *  不可能是「任意包安装 / 命令执行」入口。未知 id 后端 fail closed。
 *
 *  安装期间后端会暂停并重启 Pi，一次请求可能持续几分钟；`ok:true` 只代表
 *  **官方安装命令跑完了**，装没装由随后的 `fetchExtensions()` 重新发现回答
 *  （`loaded` 在拿到 Pi 的加载证据之前一律是未知）。 */
export const installCapability = (capabilityId) =>
  sendJSON('/api/capabilities/install', { body: { capabilityId, confirm: true, __expectedCwd: S.cwd } });

/* ---------- Extension 包管理与插件市场（第二阶段 B） ---------- */

/** 已安装的 Pi 包清单：两级 settings.json 里登记的包 + 盘上读到的事实（只读，不联网）。 */
export const fetchExtensionPackages = () => getJSON('/api/extensions/packages', gitScopeHeaders());

/** 受控包操作：`install` / `remove` / `update`。
 *
 *  body **只送动作名与受控 id**：安装送市场条目 id（`npm:<包名>`），卸载 / 更新送清单里的
 *  `pkg_…`。实际来源与命令参数全部由后端解析，renderer 送不进任何命令片段。
 *  调用前必须已经过用户确认（`confirm: true` 是后端闸门的一格，不是确认本身）。
 *
 *  一次请求会暂停并重启 Pi，可能持续几分钟；`ok:true` 只说明后端在命令结束后
 *  **重新读盘确认过**结果（`code` 给出结论），加载状态仍以随后的 Registry 为准。 */
export const extensionPackageAction = (action, id) =>
  sendJSON('/api/extensions/packages', { body: { action, id, confirm: true, __expectedCwd: S.cwd }, headers: gitScopeHeaders() });

/** 插件市场目录的一页。没有用户同意时后端只回内置条目，不发任何网络请求。 */
export const fetchExtensionMarket = (params = {}) =>
  getJSON('/api/extensions/market?' + new URLSearchParams(params), gitScopeHeaders());
export const fetchExtensionMarketItem = (id) =>
  getJSON('/api/extensions/market/item?' + new URLSearchParams({ id }), gitScopeHeaders());
/** 市场动作：`consent`（同意读取在线目录）/ `revoke`（撤回并清缓存）/ `refresh`（重新读取目录）。 */
export const extensionMarketAction = (action) => sendJSON('/api/extensions/market', { body: { action }, headers: gitScopeHeaders() });

/* ---------- 附件上传 ---------- */

const uploadHeaders = conversation => conversation
  ? { 'X-Pi-Gui-Upload-Conversation': JSON.stringify(conversation) } : undefined;

/** 上传走裸二进制（文件名放 query），省掉 multipart 解析。 */
export const uploadFile = (file, name, { signal, conversation = null } = {}) =>
  sendJSON('/api/upload?name=' + encodeURIComponent(name), {
    body: file,
    contentType: 'application/octet-stream',
    applicationScoped: conversation !== null,
    headers: uploadHeaders(conversation),
    signal,
  });

/** 恢复已上传附件的元数据及内联正文。原始字节按需单独读取。 */
export const rehydrateUploads = (items, conversation, { signal } = {}) =>
  sendJSON('/api/upload/rehydrate', {
    body: { items },
    applicationScoped: true,
    headers: uploadHeaders(conversation),
    signal,
  });

export const retireUpload = (serverId, conversation) => sendJSON(
  '/api/upload?' + new URLSearchParams({ serverId }),
  { method: 'DELETE', applicationScoped: true, headers: uploadHeaders(conversation) }
);

export async function readUploadFile(serverId, conversation, { signal } = {}) {
  const url = '/api/upload/content?' + new URLSearchParams({ serverId });
  try {
    const response = await fetch(url, { headers: uploadHeaders(conversation), signal, cache: 'no-store' });
    if (!response.ok) {
      if (response.status >= 500) reportRequestFailure(url, response.status);
      return { ok: false, ...(await response.json()) };
    }
    return { ok: true, blob: await response.blob() };
  } catch (error) {
    const aborted = error?.name === 'AbortError';
    if (!aborted) reportRequestFailure(url, 0);
    return { ok: false, network: true, aborted };
  }
}

/* ---------- Planner / Agent 编排（P5） ---------- */

/** 本机检测到哪些 Agent、各自能力。前端只消费统一 capability，不写 if codex / if claude。 */
const plannerHeaders = conversationId => conversationId ? { 'X-Pi-Gui-Planner-Conversation': conversationId } : undefined;
const plannerGet = (url, conversationId) => getJSON(url, plannerHeaders(conversationId));
const plannerSend = (url, options, conversationId) => sendJSON(url, {
  ...options, ...(conversationId ? { applicationScoped: true, headers: { ...options.headers, ...plannerHeaders(conversationId) } } : {}),
});
export const fetchAgents = conversationId => plannerGet('/api/agents', conversationId);

/** 当前项目的计划列表（摘要）。 */
export const fetchPlans = conversationId => plannerGet('/api/plans', conversationId);
export const agentPlatformRequest = (conversationId, body) =>
  plannerSend('/api/agent-platform', { body }, conversationId);
export function fetchProjectTasks({ conversationId, workspace }, cursor, signal) {
  const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : '';
  return getJSON('/api/plans/project-tasks/list' + query, {
    ...plannerHeaders(conversationId),
    'X-Pi-Gui-Task-Scope': encodeURIComponent(JSON.stringify(workspace)),
  }, { signal });
}

export const fetchPlan = (id, conversationId) => plannerGet('/api/plans/' + encodeURIComponent(id), conversationId);

/** 手工新建（空计划或带 tasks）。Planner 不是唯一入口 —— AI 不可用时执行器照样能用。 */
export const createPlan = (body, conversationId) => plannerSend('/api/plans', { body }, conversationId);

/** 让 Planner 生成计划。失败时返回 ok:false + 原因 + 原始输出（诊断区用），不是 500。 */
export const generatePlan = (body, conversationId) => plannerSend('/api/plans/generate', { body }, conversationId);

export const updatePlan = (id, body, conversationId) => plannerSend('/api/plans/' + encodeURIComponent(id), { method: 'PUT', body }, conversationId);
export const deletePlan = (id, conversationId) => plannerSend('/api/plans/' + encodeURIComponent(id), { method: 'DELETE' }, conversationId);

export const startPlan = (id, conversationId) => plannerSend('/api/plans/' + encodeURIComponent(id) + '/start', {}, conversationId);
export const stopPlan = (id, conversationId, runId) => plannerSend(
  '/api/plans/' + encodeURIComponent(id) + '/stop',
  runId === undefined ? {} : { headers: { 'X-Pi-Gui-Planner-Run': runId } },
  conversationId
);

/** 单个任务的三个操作。cancelled 与 failed 分开，前端也按不同颜色呈现。 */
const taskUrl = (id, taskId, action) =>
  '/api/plans/' + encodeURIComponent(id) + '/tasks/' + encodeURIComponent(taskId) + '/' + action;
export const retryPlanTask = (id, taskId, conversationId) => plannerSend(taskUrl(id, taskId, 'retry'), {}, conversationId);
export const cancelPlanTask = (id, taskId, conversationId, expected) => plannerSend(taskUrl(id, taskId, 'cancel'), { body: expected }, conversationId);
export const skipPlanTask = (id, taskId, conversationId) => plannerSend(taskUrl(id, taskId, 'skip'), {}, conversationId);

/* ---------- 人工审阅（P8-C） ---------- */

/** 保存 / 清除某次尝试的人工审阅。
 *
 *  `PUT /api/plans/:planId/tasks/:taskId/attempts/:attempt/review`
 *  body = `{ status, note, expectedRevision }`，status 只有三个值。
 *
 *  ⚠️ **冲突判定看 body 里的 `code`，不要看 HTTP 状态码。**
 *
 *  上面这两个 helper 只做 `await r.json()`，**从不读 `r.status` / `r.ok`** ——
 *  所以 409 到这里就是一个普通对象，唯一能识别它的是
 *  `code === 'review-conflict'`。不要改成 `res.status === 409`：那会在
 *  「后端换了个状态码」或「哪天加了 res.ok 判断」时静默失效，
 *  而失效的表现是**把冲突当成保存成功**（最糟的一种）。
 *
 *  后端在这些情形回的是**同一个 200**（都属于「业务上不允许」，不是协议错误）：
 *  目标状态与执行结论不符（例如给失败的执行标「已接受」）、note 超长、
 *  attempt 还在执行还没有记录。所以调用方要**一律先看 `r.ok`，再看 `r.code`**。 */
export const updateAttemptReview = (planId, taskId, attempt, body, conversationId) =>
  plannerSend(
    '/api/plans/' +
      encodeURIComponent(planId) +
      '/tasks/' +
      encodeURIComponent(taskId) +
      '/attempts/' +
      encodeURIComponent(attempt) +
      '/review',
    { method: 'PUT', body }, conversationId
  );

/* ---------- 独立验证（P9） ---------- */

/** 对某一次已经结束的尝试**启动**一次由 Pi GUI 自己执行的验证。
 *
 *  跑的是那次尝试开始时冻结的 `verificationSnapshot.command` —— 不是当前
 *  `task.verification`，也不会由 description 猜一条命令出来。后端才是这些
 *  规则的权威；前端不复制一份判断。
 *
 *  返回体一律带稳定 `code`（前端 HTTP 层只消费 JSON body，拿不到状态码语义）：
 *    `already-running` / `no-command` / `plan-active` / `workspace-stale` /
 *    `attempt-not-found` / `invalid-cwd` / `no-project`
 *  `ok:true` 时带 `verification`（一条 `status:'running'` 的记录）——
 *  真正的结果走 SSE 的 `verification_end`，或下一次读取计划详情。 */
const verifyUrl = (planId, taskId, attempt) =>
  '/api/plans/' +
  encodeURIComponent(planId) +
  '/tasks/' +
  encodeURIComponent(taskId) +
  '/attempts/' +
  encodeURIComponent(attempt) +
  '/verify';

export const verifyPlanAttempt = (planId, taskId, attempt, conversationId) => plannerSend(verifyUrl(planId, taskId, attempt), {}, conversationId);

/** 停止正在跑的那一次验证。
 *  取消之后后端会把它收成 `interrupted`（不是 failed —— 你没跑完，不是它错了）。 */
export const stopPlanAttemptVerification = (planId, taskId, attempt, conversationId) =>
  plannerSend(verifyUrl(planId, taskId, attempt) + '/stop', {}, conversationId);

/* ---------- 任务 ↔ 会话 / 任务 ↔ 文件（P7） ---------- */

/** 打开某个任务某次尝试对应的会话。
 *
 *  **只传 planId / taskId / attempt，不传会话路径** —— 后端自己去解析那条会话
 *  到底在哪个文件，并核对它确实属于当前项目。真正的切换复用现有的
 *  `switch_session` 链路，前端不需要（也不应该）另写一套加载。
 *  失败一律是 200 + ok:false（「这次执行没有关联会话」是正常结果，不是错误）。 */
export const openPlanTaskSession = (planId, taskId, attempt, preview = false, conversationId) =>
  plannerSend(
    taskUrl(planId, taskId, 'open-session') + (attempt ? '?attempt=' + encodeURIComponent(attempt) : '') + (preview ? (attempt ? '&' : '?') + 'preview=1' : ''),
    {}, conversationId
  );

/** 反向查询：这个会话被哪些计划的哪些任务用过（会话头部那条「关联任务」用）。
 *  `sessionId` 是 pi 的会话 id（列表接口已经给了），不是路径。 */
export const fetchSessionPlans = (sessionId, conversationId) =>
  plannerGet('/api/plans/relations?sessionId=' + encodeURIComponent(sessionId), conversationId);

/* ---------- 会话列表与切换 ---------- */

/** 当前项目的会话列表。pi 的 RPC 没有「列出会话」，这是后端扫 sessions 目录得到的。
 *  返回里带 currentId（哪个是界面正在显示的）。 */
export const fetchSessions = (project = null) => getJSON('/api/sessions' + (project === null ? '' : '?project=' + encodeURIComponent(project)));

/** 切到某个会话。**只传后端给的稳定 ID**，不传路径 —— 后端会在自己的索引里
 *  解析，并核对那条会话确实属于当前项目。 */
export const switchSession = (id) => sendJSON('/api/sessions/switch', { body: { id } });
export const fetchSessionHistory = (id, project) => getJSON('/api/sessions/history?' + new URLSearchParams({ id, ...(project ? { project } : {}) }));

/** 给**当前**会话起个名字（pi 的 set_session_name 只作用于当前会话）。 */
export const renameSession = (name) => sendJSON('/api/sessions/name', { body: { name } });

/** Registered-project actions do not activate or borrow the Classic owner.
 * Omitting project preserves the old Classic API for its existing callers. */
export const archiveSession = (id, archived = true, project = null, sessionId = null) => project === null
  ? sendJSON('/api/sessions/archive', { body: { id, archived } })
  : sendJSON('/api/sessions/project-archive', { body: { id, archived, project, sessionId }, applicationScoped: true });

/** 删除会话（后端是软删除：文件移进 Pi GUI 的回收站目录，不是 unlink）。 */
export const deleteSession = (id, project = null, sessionId = null) => project === null
  ? sendJSON('/api/sessions/delete', { body: { id } })
  : sendJSON('/api/sessions/project-delete', { body: { id, project, sessionId }, applicationScoped: true });

/* ---------- 会话标题（AI） ---------- */

/** 读取自动标题设置与当前 Pi 的独立模型调用能力。应用级，不属于某个项目。 */
export const fetchSessionTitleSettings = () => getJSON('/api/session-titles/settings');

/** 开启 / 关闭自动标题。重新开启只对之后新建的会话生效（后端记录 enabledAt）。 */
export const updateSessionTitleSettings = (autoEnabled) =>
  sendJSON('/api/session-titles/settings', { method: 'PUT', body: { autoEnabled }, applicationScoped: true });

/** 手动生成标题。scope=classic 时传 stable id；scope=runtime 时传 conversationId。
 *  两者都由后端解析归属，前端不传路径。 */
export const generateSessionTitle = (target) =>
  sendJSON('/api/session-titles/generate', { body: target, applicationScoped: true });

/** 采纳一次需要确认的生成结果（当前标题是手动标题时）。 */
export const applySessionTitle = (proposalId) =>
  sendJSON('/api/session-titles/apply', { body: { proposalId }, applicationScoped: true });

/** 任意会话的手动改名（不切会话、不重启 Pi、不写 Pi 的 JSONL）。
 *  classic：scope + id（稳定 ID）+ project（项目路径）+ title + expectedRevision；
 *  runtime：scope + conversationId + title + expectedRevision。
 *  真实目标由后端用受信项目列表 / registry 解析，前端不传文件路径。 */
export const renameSessionTitle = (target) =>
  sendJSON('/api/session-titles/rename', { body: target, applicationScoped: true });

/** Search the selected registered project without activating Classic. The
 * project hint is checked against the saved project list, never a session path. */
export const searchSessions = (q, scope = 'active', project = null, { signal } = {}) =>
  getJSON('/api/sessions/search?' + new URLSearchParams({ q, scope, ...(project ? { project } : {}) }), undefined, { signal });
