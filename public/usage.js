/* 状态与用量：模型 / 思考档位 / 上下文占用 / token 与成本 / 远端额度。
 *
 * 两层数据模型（P21）：
 *   - LocalUsage：来自 Pi/模型返回的真实 usage（session total、当前 turn、context 占用、cache）
 *   - RemoteQuota：来自各 Provider 稳定官方额度接口，无标准接口一律 unsupported
 *
 * 字段没有证据就 null；0 只能表示真实 0。
 */

import { el, S, setUsageRenderHook } from './state.js';
import { fmt } from './util.js';
import { onUiLanguageChange, uiText } from './ui-language.js';
import { openPop, pop, currentAnchor, popVisible, closePop } from './ui/popover.js';
import { setStreaming } from './messages.js';
import { draftSync } from './draft.js';
import { withModelCapability, modelCapability, modelIdentity } from './model-capabilities.js';
import { thinkingAvailability } from './thinking-availability.js';
import { renderModelControls } from './composer.js';
import { renderAttachments, restoreSubmittedUploads } from './attachments.js';
import { observeFallbackState } from './fallback.js';
import { logRendererEvent } from './log-client.js';
import { setTitleText } from './shell.js';
import { titleKey, titleSnapshot } from './title-revision.js';
import { requestSessionStats } from './session-stats.js';
import { readRemoteQuota, runtimeSessionAction, sendCommand } from './api.js';
import { getRuntimeTransport, onRuntimeChange } from './runtime-state.js';
import { renderPercent, resetNumberMotion } from './ui/number-motion.js';
import {
  beginThroughputTurn,
  noteAssistantStart,
  noteAssistantEnd,
  settleThroughputTurn,
  resetThroughput,
  throughputSnapshot,
  throughputFields,
} from './turn-throughput.js';

/* 能力未知只用于低频诊断日志；它不是业务判定，视图仍由 model-capabilities 决定。 */
function contextWindowMissing(c) {
  return c?.contextWindow === null || c?.contextWindow === undefined;
}

const positiveNumber = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

/** 两个模型身份是否能确认是同一个。
 *  只有两边都具备完整的 providerId + modelId，且两个字段逐一相等时，
 *  才允许把统计载荷里的 contextWindow 当作当前模型的容量。
 *  任意一边缺字段（哪怕两边缺得一模一样、或只剩 modelId 相同）都无法
 *  证明是同一个模型，一律拒绝 —— 身份不完整时宁可显示「未知」，
 *  也不能让旧模型的容量借着「都是未知身份」溜到新模型上。 */
function identityCompatible(a, b) {
  const aComplete = Boolean(a?.providerId && a?.modelId);
  const bComplete = Boolean(b?.providerId && b?.modelId);
  if (!aComplete || !bComplete) return false;
  return a.providerId === b.providerId && a.modelId === b.modelId;
}

/* 最近一次被接受的统计属于哪一代请求。`object` 用来识别外部直接
 * 赋值 S.stats 的情况（测试 / 旧路径），此时没有请求身份可用。 */
let statsRecord = null;

function currentStatsRecord() {
  if (!S.stats) {
    statsRecord = null;
    return null;
  }
  if (!statsRecord || statsRecord.object !== S.stats) {
    statsRecord = {
      object: S.stats,
      identity: modelIdentity(S.state?.model),
      seq: 0,
      workspace: S.workspaceGeneration,
      sessionId: S.stats.sessionId || null,
    };
  }
  return statsRecord;
}

/** 当前模型可用的上下文容量。只认完整 providerId + modelId 的元数据；
 *  先看 get_state 的模型（Pi 运行态），再按同一身份查可用模型列表。 */
function modelContextWindow() {
  const model = S.state?.model;
  if (!model || typeof model !== 'object') return null;
  const identity = modelIdentity(model);
  if (!identity.providerId || !identity.modelId) return null;

  const own = modelCapability(model);
  if (own?.contextWindow != null) {
    return { value: own.contextWindow, source: own.evidence?.contextWindow || 'model' };
  }
  const raw = positiveNumber(model.contextWindow);
  if (raw != null) return { value: raw, source: 'model' };

  const listed = (S.models || []).find((m) =>
    m && m.providerId === identity.providerId && m.modelId === identity.modelId);
  if (!listed) return null;
  const cap = modelCapability(listed);
  if (cap?.contextWindow != null) {
    return { value: cap.contextWindow, source: cap.evidence?.contextWindow || 'model' };
  }
  const listedRaw = positiveNumber(listed.contextWindow);
  return listedRaw != null ? { value: listedRaw, source: 'model' } : null;
}

/** 上下文用量的唯一投影：已用 token 来自当前会话统计；容量来自当前
 *  已确认模型的 contextWindow。统计里的 contextWindow 只在它确实属于
 *  同一模型时作为回退证据 —— 模型切换后旧统计的容量绝不沿用。
 *
 *  `pending` 表示 set_model / get_state 回读尚未完成：此时保留已用
 *  token（同一会话不因换模型清零），但容量显示为「同步中」，不展示
 *  上一模型的旧容量。 */
export function contextUsage() {
  const ctx = S.stats?.contextUsage || null;
  const used = ctx && typeof ctx.tokens === 'number' && Number.isFinite(ctx.tokens) && ctx.tokens >= 0
    ? ctx.tokens
    : null;
  const pending = S.modelSwitchPending === true;

  let limit = null;
  let source = null;
  if (!pending) {
    const fromModel = modelContextWindow();
    if (fromModel) {
      limit = fromModel.value;
      source = fromModel.source;
    } else {
      const record = currentStatsRecord();
      const fromStats = positiveNumber(ctx?.contextWindow);
      if (fromStats != null && record
        && identityCompatible(record.identity, modelIdentity(S.state?.model))) {
        limit = fromStats;
        source = 'session-stats';
      }
    }
  }

  const percent = used != null && limit != null ? (used / limit) * 100 : null;
  return { used, limit, percent, pending, source };
}

export function nativeContextUsage(stats) {
  const context = stats?.contextUsage;
  const used = Number.isFinite(context?.tokens) && context.tokens >= 0 ? context.tokens : null;
  const limit = positiveNumber(context?.contextWindow);
  return { used, limit, percent: used != null && limit != null ? used / limit * 100 : null, pending: false };
}

/* ---------- 辅助工具 ---------- */

/** 货币符号：只有**有证据**的单位才有符号。
 *  USD → $、CNY → ¥，其它（含 null / undefined / TOKENS / CUSTOM）一律**不加符号**。
 *  没有证据时把数值标成 $ 就是编造单位 —— 尤其不能默认成美元。 */
export function currencySymbol(currency) {
  if (currency === 'USD') return '$';
  if (currency === 'CNY') return '¥';
  return '';
}

/** 格式化金额或额度数值（无单位时只输出数值） */
export function fmtCurrency(amount, currency = null) {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—';
  return currencySymbol(currency) + amount.toFixed(4);
}

/** 格式化简短金额（保留 2 位小数，无单位时只输出数值） */
export function fmtBalanceShort(amount, currency = null) {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—';
  return currencySymbol(currency) + amount.toFixed(2);
}

/** 数值缺省语义：只有真的有限数字才显示数字，null/undefined 一律「—」。
 *  这跟 `|| 0` 的区别就是 0 与「没有数据」的分界：0 是真实 0，必须显示 0。 */
export function fmtMaybeNumber(v) {
  return typeof v === 'number' && Number.isFinite(v) ? fmt(v) : '—';
}

/** 金额缺省语义（同上；无单位时只输出数值）。 */
export function fmtMaybeMoney(v, currency = null) {
  return typeof v === 'number' && Number.isFinite(v) ? fmtCurrency(v, currency) : '—';
}

/** Structured identity first; old ID-only state uses a unique legacy match. */
function resolveProvider(modelObj) {
  if (!modelObj) return null;
  if (typeof modelObj.providerId === 'string' && modelObj.providerId) return modelObj.providerId;
  if (typeof modelObj.provider === 'string' && modelObj.provider) return modelObj.provider;
  const rawId = modelObj.id || modelObj.name;
  if (typeof rawId === 'string') {
    // 查 S.models 列表
    const found = (S.models || []).filter((m) => m.id === rawId || m.name === rawId);
    if (found.length === 1 && (found[0].providerId || found[0].provider)) return found[0].providerId || found[0].provider;
    if (found.length > 1) return null;
    // 兼容 provider/model 命名
    if (rawId.includes('/')) {
      return rawId.split('/')[0];
    }
  }
  return null;
}

/* ---------- 远端额度 (Remote Quota) 管理与拉取 ---------- */

/* 一次只展示当前视图的一份额度。金额仍由 Classic S 或 Runtime scope
 * 持有。query 只记录本次读取的资格，成功后仅允许同一来源重开复核缓存。 */
const details = document.getElementById('usageDetails');
const quotaButton = document.getElementById('uQuotaRefresh');
const quotaSource = document.getElementById('uQuotaSource');
const quotaScope = () => runtimeUsage || S;
const tipOpen = () => popVisible() && currentAnchor() === el.btnCtx && pop.classList.contains('tip-mode');
const sidebar = document.getElementById('projectSidebar');
const detailsOpen = () => details?.open && !sidebar?.hidden;
const expanded = () => detailsOpen() || (!runtimeUsage && tipOpen());
let query = null;
let classicReadback = null;
let quotaRequestSequence = 0;
const quotaNonce = () => globalThis.crypto?.randomUUID?.() || `quota-${Date.now()}-${++quotaRequestSequence}`;

function online() {
  if (S.transportOnline === false || S.transportRecovering) return false;
  if (!runtimeUsage) return true;
  const transport = getRuntimeTransport();
  return transport.online && !transport.recovering;
}

function classicSource() {
  const { providerId, modelId } = modelIdentity(S.state?.model);
  return JSON.stringify([S.workspaceGeneration, S.bridgeInstance, S.bridgeRun, S.state?.sessionId,
    S.legacyOwner?.sessionId, providerId, modelId]);
}

function quotaConnection() {
  return runtimeUsage ? getRuntimeTransport().epoch : null;
}

function canQuery() {
  if (!online()) return false;
  // Runtime model callbacks can settle after a test or surface has closed.
  // Do not touch the detached page while deciding whether a refresh is usable.
  if (!globalThis.document) return false;
  const view = document.getElementById('workspace')?.dataset.workspaceView;
  if (view && view !== (runtimeUsage ? 'runtime' : 'chat')) return false;
  if (runtimeUsage) return Boolean(runtimeUsage.owner?.sessionId && runtimeUsage.ready && !runtimeUsage.modelPending);
  return S.bridgeState === 'ready' && !S.switching && !S.modelSwitchPending && !S.modelWriteUnconfirmed
    && Boolean(S.state?.sessionId && S.currentProviderId && modelIdentity(S.state.model).modelId)
    && (!S.legacyOwner || S.legacyOwner.sessionId === S.state.sessionId);
}

function ownsQuery(ticket) {
  return ticket === query && ticket.scope === quotaScope() && ticket.epoch === S.quotaEpoch
    && ticket.connection === quotaConnection() && (runtimeUsage || ticket.source === classicSource())
    && canQuery();
}

function retireQuota(stale = true) {
  const scope = quotaScope();
  const previous = query;
  query = null;
  if (previous) {
    clearTimeout(previous.timer);
    previous.controller.abort();
    previous.resolveState?.(null);
  }
  scope.quotaStale = stale && Boolean(previous || scope.remoteQuota || scope.quotaStale);
  scope.quotaLoading = false;
  scope.remoteQuota = null;
  // 已打开的会话统计是快照，只撤销其中已过期的额度，不动成本等本地数据。
  if (globalThis.document) {
    for (const row of document.querySelectorAll('[data-quota-snapshot]')) row.remove();
  }
}

export function invalidateQuota() {
  S.quotaEpoch++;
  retireQuota();
  renderRemoteQuota();
}

export function invalidateClassicQuota() {
  if (!runtimeUsage) invalidateQuota();
}

// 普通状态可能来自另一页或上次连接。单独匹配本次只读 RPC，不让迟到的
// get_state 进入通用 applyState，改动标题、草稿或正在进行的模型切换。
export function acceptQuotaState(event) {
  if (event.command !== 'get_state' || !event.id?.startsWith?.('quota-state-')) return false;
  if (!event._replay && query?.stateId === event.id && ownsQuery(query)) {
    query.resolveState?.(event.success ? event.data : null);
    query.resolveState = null;
  }
  return true;
}

function readClassicState(ticket) {
  ticket.stateId = 'quota-state-' + quotaNonce();
  return new Promise(resolve => {
    ticket.resolveState = resolve;
    void sendCommand({ type: 'get_state', id: ticket.stateId }, { notify: false, signal: ticket.controller.signal })
      .then(result => { if (!result.ok) resolve(null); });
  });
}

function finishQuota(ticket, result) {
  if (!ownsQuery(ticket) || !ticket.scope.quotaLoading) return;
  if (!expanded()) return invalidateQuota();
  clearTimeout(ticket.timer);
  ticket.resolveState = null;
  ticket.scope.quotaLoading = false;
  ticket.scope.remoteQuota = result;
  renderRemoteQuota();
}

async function syncRemoteQuota(force = false) {
  const scope = quotaScope();
  if (!expanded() || !canQuery() || scope.quotaLoading) return;
  const previous = !force && query && ownsQuery(query) && scope.remoteQuota?.status === 'ok' ? query : null;
  retireQuota(false);
  const ticket = query = { scope, epoch: ++S.quotaEpoch, connection: quotaConnection(),
    source: runtimeUsage ? null : classicSource(), controller: new AbortController() };
  scope.quotaLoading = true;
  renderRemoteQuota();
  const signal = ticket.controller.signal;
  ticket.timer = setTimeout(() => {
    if (query !== ticket) return;
    ticket.controller.abort();
    ticket.resolveState?.(null);
    finishQuota(ticket, { status: 'timeout' });
  }, 20_000);
  try {
    const state = runtimeUsage
      ? await runtimeSessionAction({ action: 'read', owner: scope.owner, command: { type: 'get_state' } }, { signal })
        .then(result => result.ok ? result.data : null)
      : await readClassicState(ticket);
    if (!ownsQuery(ticket) || signal.aborted) return;
    if (!expanded()) return invalidateQuota();
    const session = runtimeUsage ? scope.owner.sessionId : S.state.sessionId;
    if (!state || state.sessionId !== session) return finishQuota(ticket, { status: 'error' });
    const model = ticket.model = modelIdentity(state.model);
    const { providerId, modelId } = model;
    if (!providerId || !modelId) return finishQuota(ticket, null);
    if (!runtimeUsage) S.currentProviderId = providerId;
    ticket.context = previous && identityCompatible(previous.model, model) ? previous.context : quotaNonce();
    const result = await readRemoteQuota(providerId, ticket.context, force, signal);
    const quota = result.ok && result.quota;
    if (result.providerExists === false) return finishQuota(ticket, null);
    if (!quota || quota.providerId !== providerId) return finishQuota(ticket, { status: 'error', providerId });
    const empty = quota.status === 'ok' && !Number.isFinite(quota.balance?.amount)
      && !quota.balances?.some?.(balance => Number.isFinite(balance?.amount))
      && !Number.isFinite(quota.windows?.used) && !Number.isFinite(quota.windows?.limit);
    finishQuota(ticket, empty ? { ...quota, status: 'empty', providerId } : quota);
  } catch {
    finishQuota(ticket, { status: 'error' });
  }
}

// A statistics dialog is a snapshot, never a new quota query. A late stats
// read must not borrow the reading of another Runtime or the Classic window.
export function statsQuota(owner, sessionId) {
  if (!query || !ownsQuery(query)) return null;
  if (owner) {
    if (sessionId !== owner.sessionId || !sameUsageOwner(runtimeUsage?.owner, owner)) return null;
  } else if (runtimeUsage || sessionId && sessionId !== S.state?.sessionId) return null;
  return query.scope.remoteQuota;
}

export function quotaLabel(q) {
  if (!online()) return uiText('已断开', 'Offline');
  if (quotaScope().quotaLoading) return uiText('查询中…', 'Loading…');
  if (!q) return quotaScope().quotaStale ? uiText('已失效', 'Expired') : '—';
  if (q.status === 'unsupported') return uiText('不支持', 'Unsupported');
  if (q.status === 'auth_error') return uiText('认证失败', 'Auth failed');
  if (q.status === 'unavailable') return uiText('不可用', 'Unavailable');
  if (q.status === 'timeout') return uiText('查询超时', 'Timed out');
  if (q.status === 'empty') return uiText('暂无数据', 'No data');
  if (q.status !== 'ok') return uiText('查询失败', 'Failed');
  const balances = Array.isArray(q.balances) ? q.balances.filter(b => Number.isFinite(b?.amount)) : [];
  if (balances.length) return balances.map(b => fmtBalanceShort(b.amount, b.currency)).join(' | ');
  if (Number.isFinite(q.balance?.amount)) return fmtBalanceShort(q.balance.amount, q.balance.currency);
  if (Number.isFinite(q.windows?.limit) || Number.isFinite(q.windows?.used)) {
    return `${fmtMaybeNumber(q.windows?.used)} / ${fmtMaybeNumber(q.windows?.limit)}`;
  }
  return '—';
}

function updateQuotaButton(button, scope) {
  if (!button) return;
  const status = scope.remoteQuota?.status;
  const retry = ['error', 'unavailable', 'timeout', 'empty', 'auth_error'].includes(status);
  if (!scope.quotaLoading || !button.textContent) {
    button.textContent = retry ? uiText('重试', 'Retry') : uiText('刷新', 'Refresh');
  }
  const hide = status === 'unsupported' || !canQuery();
  if (hide && button === quotaButton && document.activeElement === button) {
    details.querySelector('summary').focus({ preventScroll: true });
  }
  button.hidden = hide;
  button.setAttribute('aria-disabled', String(scope.quotaLoading));
  button.onclick = event => {
    event.stopPropagation();
    if (!button.hidden && !scope.quotaLoading) void syncRemoteQuota(true);
  };
}

// 另一窗口切换模型后，专用读回可能比本页模型控件更新。只标明金额来源，不改写选择。
function quotaSourceLabel() {
  const model = query?.model;
  if (!model || quotaScope().remoteQuota?.status !== 'ok') return '';
  const displayed = runtimeUsage ? runtimeUsage.displayModel : modelIdentity(S.state?.model);
  return identityCompatible(model, displayed) ? '' : `${model.providerId} / ${model.modelId}`;
}

export function renderRemoteQuota() {
  if (!globalThis.document) return;
  if (!runtimeUsage && S.modelSwitchPending) classicReadback = null;
  if (query && !ownsQuery(query)) retireQuota();
  const scope = quotaScope();
  if (el.uQuota) el.uQuota.textContent = quotaLabel(scope.remoteQuota);
  if (quotaSource) {
    const label = quotaSourceLabel();
    quotaSource.textContent = label;
    quotaSource.hidden = !label;
  }
  updateQuotaButton(quotaButton, scope);
  if (tipOpen()) paintCtxTip();
}

function collapseQuota() {
  if (!expanded() && quotaScope().quotaLoading) invalidateQuota();
}

pop.addEventListener('pi-gui:popover-close', collapseQuota);
// 浮层挂在 body 末尾，键盘从原按钮直接进入其中的唯一操作。
el.btnCtx?.addEventListener('keydown', event => {
  if (!tipOpen() || event.key !== 'Tab' || event.shiftKey) return;
  const action = pop.querySelector('.tip-refresh-btn:not([hidden])');
  if (action) { event.preventDefault(); action.focus(); }
});
pop.addEventListener('keydown', event => {
  if (tipOpen() && event.key === 'Tab' && event.shiftKey) {
    event.preventDefault();
    el.btnCtx.focus();
  }
});
// 折叠整个侧栏也结束这次展开。之后仍可单独打开输入区浮层。
if (sidebar) new window.MutationObserver(records => {
  if (!records.some(record => record.oldValue === null)) return;
  if (tipOpen()) closePop();
  if (details?.open) details.open = false;
  collapseQuota();
}).observe(sidebar, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
// 原生 toggle 会把同一轮事件中的关→开合并为一次。仍要先撤销旧请求。
if (details) new window.MutationObserver(records => {
  if (details.open && !records.some(record => record.oldValue === null)) return;
  if (details.open && records.some(record => record.oldValue !== null) && !tipOpen() && quotaScope().quotaLoading) invalidateQuota();
  if (!detailsOpen()) return collapseQuota();
  if (runtimeUsage) setRuntimeUsageScope(runtimeUsage.owner, true);
  if (!tipOpen() || runtimeUsage || !query) void syncRemoteQuota();
}).observe(details, { attributes: true, attributeFilter: ['open'], attributeOldValue: true });
document.addEventListener('pi-gui:model-catalog-change', invalidateQuota);
document.addEventListener('pi-gui:quota-source-change', invalidateQuota);
document.addEventListener('pi-gui:classic-transport', renderRemoteQuota);
function stopPercentMotion() {
  resetNumberMotion(el.uPct);
  resetNumberMotion(el.ctxPct);
}
// These labels, like the usage render hook, live for the whole renderer.
for (const event of ['resize', 'blur', 'pagehide']) window.addEventListener(event, stopPercentMotion);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopPercentMotion(); });
document.addEventListener('pi-gui:workspace-view', stopPercentMotion);
document.addEventListener('pi-gui:session-switch', () => {
  if (runtimeUsage) return;
  stopPercentMotion();
  classicReadback = null;
  S.currentProviderId = null;
  invalidateQuota();
});
document.addEventListener('pi-gui:session-evidence-context', () => {
  if (!runtimeUsage && query && !ownsQuery(query)) invalidateQuota();
});
onRuntimeChange(frame => {
  if (frame?.type !== 'runtime_transport') return;
  if (runtimeUsage) invalidateQuota();
  else renderRemoteQuota();
});

/* ---------- Local Usage 更新 ---------- */

/** 会话身份变了（new / switch / fork）→ 会话级用量必须**立刻**清掉。
 *  旧会话的额度也随读取资格一起撤下。 */
export function clearSessionUsage() {
  if (!runtimeUsage) retireQuota();
  resetThroughput();
  S.stats = null;
  statsRecord = null;
  Object.assign(S.localUsage, {
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    totalTokens: null,
    contextUsed: null,
    contextLimit: null,
    contextPercent: null,
    estimatedCost: null,
    lastTurn: null,
    source: 'none',
    updatedAt: null,
  });
  renderUsageState();
}

export function applyState(d) {
  observeFallbackState(d);
  S.ready = true;
  const previousModel = modelIdentity(S.state?.model);
  const nextModel = modelIdentity(d.model);
  /* provider + model 才是身份。只比 modelId 会把两个供应商下的同名模型
   * 当成同一次切换，旧容量/旧档位就留下来了。 */
  const changedModel = previousModel.modelId !== nextModel.modelId
    || previousModel.providerId !== nextModel.providerId;
  if (changedModel) {
    if (statsRecord) statsRecord.motionSource = null;
    S.thinkingLevels = [];
    S.thinkingReadStatus = 'unconfirmed';
    /* 换模型就换了计时口径：旧模型未收尾的响应不能把时长记到新模型头上。 */
    resetThroughput();
  }

  /* 覆盖旧 state **之前**先比 sessionId：Session A 的统计绝不能留到 Session B。
   * 不等随后的 get_session_stats —— 那一刻界面就该已经干净了。 */
  const previousSessionId = S.localUsage.sessionId || S.state?.sessionId || null;
  const nextSessionId = typeof d?.sessionId === 'string' && d.sessionId ? d.sessionId : null;
  /* 原生会话名只是标题裁决的输入之一。这里只观察「同一个会话的原生名变了」，
   * 交给侧栏刷新去问后端的权威标题 —— **不直接写顶部标题**，否则用户确认过
   * 的 AI 标题会被 get_state.sessionName 覆盖。 */
  const previousSessionName = typeof S.state?.sessionName === 'string' ? S.state.sessionName.trim() : '';
  if (previousSessionId && nextSessionId && previousSessionId !== nextSessionId) {
    S.thinkingLevels = [];
    S.thinkingReadStatus = 'unconfirmed';
    clearSessionUsage();
  }

  if (d.model) {
    const providerId = resolveProvider(d.model);
    const identity = modelIdentity({ ...d.model, providerId });
    const listed = S.models.find(m => m.providerId === identity.providerId && m.modelId === identity.modelId);
    d = { ...d, model: withModelCapability({ ...listed, ...d.model, providerId,
      capability: d.model.capability,
      capabilities: { ...listed?.capability?.capabilities, ...d.model.capabilities },
    }) };
  }
  S.state = d;

  /* 同一个会话的原生名变化 = 用户在 Pi 那边改了名。刷新权威列表，由后端
   * 统一裁决（原生名可能输给已确认的 pi-GUI 手动标题）。切换会话不在这里
   * 触发 —— switch 路径已经带回了目标会话的标题与修订号。 */
  const nextSessionName = typeof d.sessionName === 'string' ? d.sessionName.trim() : '';
  if (nextSessionId && nextSessionName) {
    /* 首次加载还没有侧栏快照时，用 Pi 原生名占位；一旦已有权威快照
     *（列表 / 切换应答 / SSE 给过的标题），就不许 get_state 再覆盖 ——
     * 否则旧的原生名会把用户确认过的标题顶回去。 */
    const known = titleSnapshot(titleKey('classic', nextSessionId));
    if (!known) setTitleText(nextSessionName);
  }
  if (nextSessionId && previousSessionId === nextSessionId && nextSessionName !== previousSessionName) {
    document.dispatchEvent(new CustomEvent('pi-gui:native-title', {
      detail: { sessionId: nextSessionId, name: nextSessionName },
    }));
  }

  /* 模型变了：Pi 的统计缓存键包含当前模型，必须重新取一次，才能让
   * 已用 token 与新的 contextWindow 对齐。请求会登记当前身份，迟到的
   * 旧应答由 applyStats 的代次检查丢掉。 */
  if (changedModel && S.hasProject && S.bridgeState === 'ready') {
    requestSessionStats();
  }

  if (nextSessionId) {
    S.localUsage.sessionId = nextSessionId;
  }
  // 身份写入后再对齐；draftSync 用内部旧 key 归档输入，不会把旧文本带入新会话。
  draftSync();
  if (nextSessionId) restoreSubmittedUploads(nextSessionId);

  if (d.model) {
    const modelName = d.model.name || d.model.id || '模型';
    el.modelText.textContent = modelName;
    el.btnModel.title = `切换模型：${modelName}`;
    el.btnModel.setAttribute('aria-label', `切换模型：${modelName}`);

    S.localUsage.modelId = d.model.id || d.model.name || null;
    S.localUsage.providerId = resolveProvider(d.model);
  }

  if (!d.model) {
    el.modelText.textContent = '模型不可用';
    el.btnModel.title = '切换模型';
    el.btnModel.setAttribute('aria-label', '切换模型');
    S.localUsage.modelId = null;
    S.localUsage.providerId = null;
  }
  S.currentProviderId = S.localUsage.providerId;
  const source = classicSource();
  if (!runtimeUsage && (classicReadback !== source || !S.currentProviderId)) {
    S.quotaEpoch++;
    retireQuota(Boolean(S.currentProviderId));
  }
  classicReadback = source;

  renderModelControls();
  renderAttachments();

  el.footName.textContent = d.sessionName || '本地会话';
  // A late model/levels read must not restart the active Thinking animation.
  if (S.streaming !== Boolean(d.isStreaming)) setStreaming(Boolean(d.isStreaming));
  /* 模型/会话身份变化后立刻重画：侧栏、chip、浮层、统计面板都从
   * contextUsage() 这一份投影取值，不各自缓存容量。 */
  renderUsageState();
}

/**
 * 把用量相关的 DOM **一次画完**（侧栏 + 上下文 chip）。
 *
 * 所有入口都走这里：applyStats / workspace reset / 会话切换 / Provider 变化。
 * 这样「state → DOM」只有一份实现 —— 不会出现两套各自漏一格的 reset 逻辑。
 * 缺失一律显示「—」，**0 只可能来自真实数字 0**。
 */
let runtimeUsage = null;
const sameUsageOwner = (a, b) => a === b || Boolean(a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(key => a[key] === b[key]));

// Bind the animation to the model at read time. A language change can repaint
// cached statistics after a switch, but cannot qualify them for the new model.
function observePercentModel(scope, value) {
  const model = modelIdentity(value?.model);
  const confirmed = !value?.pending && !value?.writeUnconfirmed && value?.readStatus === 'success'
    && model.providerId && model.modelId;
  if (!confirmed || !scope.motionSource || !identityCompatible(scope.displayModel, model)) {
    scope.motionSource = confirmed ? {} : null;
    resetNumberMotion(el.uPct);
  }
  scope.displayModel = model;
}

export function observeRuntimeQuotaModel(id, value) {
  const scope = runtimeUsage;
  if (!scope?.owner || scope.owner.conversationId !== id) return;
  const pending = Boolean(value?.pending || value?.writeUnconfirmed);
  const previousSource = scope.motionSource;
  observePercentModel(scope, value);
  const changed = query?.model && !identityCompatible(query.model, scope.displayModel);
  scope.modelPending = pending;
  if (query && (pending || changed || value?.readStatus === 'stale')) invalidateQuota();
  else renderRemoteQuota();
  // The first stats request can precede native model confirmation. Re-read
  // under the confirmed source rather than adopting its unqualified cache.
  if (scope.motionSource && !previousSource && scope.ready && !scope.deferRead) {
    setRuntimeUsageScope(scope.owner, true);
  }
}

export function setRuntimeUsageScope(owner, refresh = false, { modelChanged = false, lifecycle, modelState, deferRead = false } = {}) {
  // undefined leaves Runtime; null is an ordinary conversation without a live owner.
  if (owner === undefined) {
    if (runtimeUsage) { retireQuota(); runtimeUsage = null; renderUsageState(); }
    return;
  }
  const changed = !runtimeUsage || !sameUsageOwner(runtimeUsage.owner, owner);
  if (changed) {
    if (tipOpen()) closePop();
    retireQuota();
    resetNumberMotion(el.ctxPct);
    const model = typeof modelState === 'function' ? modelState() : modelState;
    runtimeUsage = { owner: owner && { ...owner }, stats: null, remoteQuota: null, quotaLoading: false,
      statsRequest: 0, ready: lifecycle == null || lifecycle === 'ready', modelPending: Boolean(model?.pending || model?.writeUnconfirmed) };
    observePercentModel(runtimeUsage, model);
    paintUsageTotals(nativeContextUsage(null), null);
    renderRemoteQuota();
  }
  const scope = runtimeUsage;
  scope.deferRead = deferRead;
  const ready = lifecycle == null ? scope.ready : lifecycle === 'ready';
  if (modelChanged || ready !== scope.ready) {
    if (scope.motionSource) scope.motionSource = {};
    resetNumberMotion(el.uPct);
    scope.ready = ready;
    invalidateQuota();
  }
  if (!owner || !changed && !refresh) return;
  const revision = ++scope.statsRequest;
  if (deferRead) {
    // A covered turn may have settled after an in-flight stats request.
    // Retire it and show unknown until the next live update or explicit read.
    scope.stats = scope.statsSource = null;
    scope.statsFailed = false;
    paintUsageTotals(nativeContextUsage(null), null);
    return;
  }
  const source = scope.ready ? scope.motionSource : null;
  void runtimeSessionAction({ action: 'read', owner, command: { type: 'get_session_stats' } }).then(result => {
    if (runtimeUsage !== scope || scope.statsRequest !== revision) return;
    // 最新统计未能读取或身份不符时，旧轮次的数值不再代表当前窗口。
    const verified = result.ok && result.data?.sessionId === owner.sessionId;
    scope.stats = verified ? result.data : null;
    scope.statsSource = source;
    scope.statsFailed = !verified;
    paintUsageTotals(nativeContextUsage(scope.stats), scope.stats);
  });
}

export function renderUsageState() {
  const view = contextUsage();

  /* LocalUsage 的上下文字段也跟同一份投影走。没有统计时保持 null，
   * 不把「当前模型容量」冒充成「已经用掉的会话数据」。 */
  if (S.stats) {
    S.localUsage.contextUsed = view.used;
    S.localUsage.contextLimit = view.limit;
    S.localUsage.contextPercent = view.percent;
  }

  if (!runtimeUsage) paintUsageTotals(view, S.stats);
  renderCtxChip();
  renderRemoteQuota();
}

function classicPercentSource() {
  if (S.switching || S.modelSwitchPending || S.modelWriteUnconfirmed || !S.state?.sessionId
    || !statsRecord?.motionSource || statsRecord.object !== S.stats) return null;
  return statsRecord.motionSource === classicSource() ? statsRecord.motionSource : null;
}

function paintUsageTotals(view, stats) {
  const pct = view.percent, t = stats?.tokens;
  const source = runtimeUsage
    ? (runtimeUsage.statsSource === runtimeUsage.motionSource ? runtimeUsage.motionSource : null)
    : classicPercentSource();
  renderPercent(el.uPct, pct == null ? null : Math.round(pct), source, view.limit);
  if (el.uCtxBar) {
    const clamped = pct == null ? 0 : Math.max(0, Math.min(100, pct));
    el.uCtxBar.style.width = clamped + '%';
    el.uCtxBar.style.background = pct == null ? 'var(--ui-text-muted)' : pct > 85 ? 'var(--err)' : pct > 65 ? 'var(--warn)' : 'var(--ui-text-muted)';
  }
  if (el.uNote) {
    const limit = view.pending ? uiText('同步中', 'Syncing')
      : view.limit == null ? uiText('未知', 'Unknown') : fmt(view.limit);
    const value = view.used == null ? '—' : `${fmt(view.used)} / ${limit}`;
    el.uNote.textContent = runtimeUsage?.statsFailed
      ? uiText('上下文统计读取失败', 'Could not read context usage')
      : uiText('上下文 ', 'Context ') + value;
  }

  if (el.uTok) {
    el.uTok.textContent = t && (t.input != null || t.output != null)
      ? `${fmtMaybeNumber(t.input)} / ${fmtMaybeNumber(t.output)}`
      : '—';
  }
  if (el.uCache) el.uCache.textContent = t ? fmtMaybeNumber(t.cacheRead) : '—';
  if (el.uCost) el.uCost.textContent = typeof stats?.cost === 'number' ? '$' + stats.cost.toFixed(4) : '—';
}

export function applyStats(d, meta = null) {
  if (!d || typeof d !== 'object') return;

  /* 过期检查：换了工作区 / 会话之后，旧请求的统计不能再写进来。
   * 模型身份不在这里拒绝 —— 同一会话换模型时已用 token 仍然有效，
   * 只是容量不再采用旧统计的 contextWindow（见 contextUsage）。 */
  if (meta?.stale) return;
  if (meta && meta.workspace !== S.workspaceGeneration) return;
  const currentSessionId = S.state?.sessionId || S.localUsage.sessionId || null;
  if (!S.modelSwitchPending && d.sessionId && currentSessionId && d.sessionId !== currentSessionId) return;

  const previous = currentStatsRecord();
  if (meta && previous?.seq && meta.seq < previous.seq) return;

  // The display fallback for replies without an id must not qualify them
  // for motion. Only a retained request can attest to the original model.
  const currentModel = modelIdentity(S.state?.model);
  statsRecord = {
    object: d,
    identity: meta?.identity || currentModel,
    motionSource: !S.modelSwitchPending && !S.modelWriteUnconfirmed && !S.switching
      && meta?.sessionId === S.state?.sessionId && identityCompatible(meta?.identity, currentModel) ? classicSource() : null,
    seq: meta?.seq ?? 0,
    workspace: meta?.workspace ?? S.workspaceGeneration,
    sessionId: d.sessionId || meta?.sessionId || null,
  };
  S.stats = d;
  const t = d.tokens || {};

  // 同步更新 LocalUsage（0 是真实 0；缺失保持 null）
  S.localUsage.sessionId = d.sessionId || S.state?.sessionId || S.localUsage.sessionId || null;
  S.localUsage.inputTokens = t.input != null ? t.input : null;
  S.localUsage.outputTokens = t.output != null ? t.output : null;
  S.localUsage.cacheReadTokens = t.cacheRead != null ? t.cacheRead : null;
  S.localUsage.cacheWriteTokens = t.cacheWrite != null ? t.cacheWrite : null;
  S.localUsage.totalTokens = t.total != null ? t.total : null;
  S.localUsage.estimatedCost = typeof d.cost === 'number' ? d.cost : null;
  S.localUsage.source = 'session_stats';
  S.localUsage.updatedAt = new Date().toISOString();

  renderUsageState();

  // 统计面板是一次性拉取，拿到数据后回调渲染
  if (S.onStats) {
    const fn = S.onStats;
    S.onStats = null;
    fn(d);
  }
}

/* ---------- 本轮生成速度（TPS） ----------
 *
 * 计时在 turn-throughput.js；这里只负责把它并进 lastTurn 这一份投影，
 * 以及让已经打开的上下文浮层跟着刷新。 */

function refreshUsagePopover() {
  if (tipOpen()) paintCtxTip();
}

function syncThroughputToLastTurn() {
  const lt = S.localUsage?.lastTurn;
  if (lt) Object.assign(lt, throughputFields());
  refreshUsagePopover();
}

/** 新 Agent turn：开始计时（app.js 的 agent_start 调用）。 */
export function beginUsageTurn() {
  /* 新 turn = 新的一轮「最近一轮用量」。上一轮的 token/成本不能留下来
   * 和这一轮的估算速度拼成一条记录；session 级累计统计不受影响。 */
  S.localUsage.lastTurn = null;
  beginThroughputTurn();
  refreshUsagePopover();
}

/** assistant message_start：记录单条响应的单调起点。 */
export function onAssistantMessageStart(evt, at) {
  if (evt?._replay) return;
  noteAssistantStart(evt, at);
}

/** assistant message_end：结算单条响应；没有 usage 时也保留估算/时长口径。 */
export function onAssistantMessageEnd(evt, at) {
  if (evt?._replay) return;
  noteAssistantEnd(evt, at);
  syncThroughputToLastTurn();
}

/** agent_settled：本轮收尾，界面不再显示「生成中…」。 */
export function onTurnThroughputSettled() {
  settleThroughputTurn();
  syncThroughputToLastTurn();
}

/** 接收来自 message_update 或 message_end 的单轮真实 usage */
export function onTurnUsage(usage, meta = {}) {
  if (!usage || typeof usage !== 'object') return;

  S.localUsage.lastTurn = {
    inputTokens: usage.input != null ? usage.input : null,
    outputTokens: usage.output != null ? usage.output : null,
    cacheReadTokens: usage.cacheRead != null ? usage.cacheRead : null,
    cacheWriteTokens: usage.cacheWrite != null ? usage.cacheWrite : null,
    cacheWrite1hTokens: usage.cacheWrite1h != null ? usage.cacheWrite1h : null,
    reasoningTokens: usage.reasoning != null ? usage.reasoning : null,
    totalTokens: usage.totalTokens != null ? usage.totalTokens : null,
    estimatedCost: typeof usage.cost?.total === 'number' ? usage.cost.total : null,
    /* 同一轮可能有多次 assistant 响应（中间夹工具调用），时间与输出都按
     * 本轮累计；单条 usage 仍按 Pi 的原值展示。 */
    ...throughputFields(),
  };

  if (meta.provider) S.localUsage.providerId = meta.provider;
  if (meta.model) S.localUsage.modelId = meta.model;
  S.localUsage.source = meta.source || 'message_end';
  S.localUsage.updatedAt = new Date().toISOString();
  refreshUsagePopover();
}

/* ---------- 上下文占用指示器 ---------- */

const RING_LEN = 2 * Math.PI * 15.5;

export function ctxPct() {
  return contextUsage().percent;
}

export function renderCtxChip() {
  const view = contextUsage();
  const pct = view.percent;

  if (pct == null) {
    renderPercent(el.ctxPct, null);
    el.ctxRing.style.strokeDashoffset = String(RING_LEN);
    el.btnCtx.className = 'ctx-chip';
    el.btnCtx.setAttribute('aria-label', view.used == null
      ? uiText('上下文占用：暂无数据', 'Context usage unavailable')
      : view.pending ? uiText('上下文占用：模型同步中', 'Context usage, syncing model')
        : uiText('上下文占用：容量未知', 'Context window unknown'));
    return;
  }

  const clamped = Math.max(0, Math.min(100, pct));
  const rounded = Math.round(clamped);
  renderPercent(el.ctxPct, rounded, runtimeUsage ? null : classicPercentSource(), view.limit);
  el.ctxRing.style.strokeDashoffset = String(RING_LEN * (1 - clamped / 100));
  el.btnCtx.className = 'ctx-chip' + (clamped > 85 ? ' hot' : clamped > 65 ? ' warn' : '');
  el.btnCtx.setAttribute('aria-label', uiText('上下文占用：', 'Context usage: ') + rounded + '%');
}

/* 生成速度只从「本轮累计输出 / 本轮累计响应时长」算；任何一边缺证据
 * 都显示「—」，绝不把 0 或墙钟差当成速度。历史重建不会产生计时，因此
 * 老会话不会凭空出现一个看似精确的数字。 */
function throughputDisplay(snapshot) {
  if (snapshot.generating) {
    return { value: '生成中…', title: '本轮仍在生成，结束后显示实测速度' };
  }
  /* 本轮速度只读 throughputSnapshot：它按「响应」逐条配对输出与时长，
   * 不要求 lastTurn 存在，也不回退到上一轮/上一模型的 lastTurn 字段。
   * 这样换 turn、换模型或会话隔离后不会把旧速度重新显示出来；
   * 中断响应没有最终 usage 时，仍然由当前账本的估算结果提供速度。 */
  const output = snapshot.outputTokens;
  const duration = snapshot.durationMs;
  const estimated = Boolean(snapshot.estimated);
  const hasOutput = typeof output === 'number' && Number.isFinite(output) && output > 0;
  const hasDuration = typeof duration === 'number' && Number.isFinite(duration) && duration > 0;
  if (!hasOutput || !hasDuration) {
    return { value: '—', title: '缺少本轮输出 Token 或响应时间' };
  }
  const rate = Math.round(output / (duration / 1000));
  if (!(rate > 0)) return { value: '—', title: '缺少本轮输出 Token 或响应时间' };
  return {
    value: `${estimated ? '≈ ' : ''}${rate} tokens/s`,
    title: estimated
      ? `按可见文本估算的输出 ${fmt(output)} token / 实测 ${(duration / 1000).toFixed(1)} 秒`
      : `本轮输出 ${fmt(output)} token / 响应 ${(duration / 1000).toFixed(1)} 秒`,
  };
}

/** 弹出上下文与额度明细 Tip */
export function openCtxTip() {
  if (runtimeUsage || el.btnCtx.closest('[hidden]')) return;
  const opening = !tipOpen();
  paintCtxTip();
  if (opening && (!detailsOpen() || !query)) void syncRemoteQuota();
}

function paintCtxTip() {
  const restoreFocus = pop.contains(document.activeElement) && document.activeElement.classList.contains('tip-refresh-btn');
  const view = contextUsage();

  pop.innerHTML = '';
  const box = document.createElement('div');

  // 1. 上下文背景信息 (Context Window)
  const head = document.createElement('div');
  head.className = 'tip-head';
  head.textContent = '背景信息窗口:';

  if (view.used == null) {
    const dim = document.createElement('div');
    dim.className = 'tip-dim';
    dim.textContent = '暂无上下文数据';
    box.append(head, dim);
  } else {
    const big = document.createElement('div');
    big.className = 'tip-big';
    const dim = document.createElement('div');
    dim.className = 'tip-dim';

    if (view.pending) {
      big.textContent = `已用 ${fmt(view.used)}`;
      dim.textContent = '正在同步新模型的上下文容量…';
    } else if (view.limit == null) {
      big.textContent = `已用 ${fmt(view.used)}`;
      dim.textContent = '容量未知（当前模型未提供 contextWindow）';
    } else {
      const pct = Math.round(view.percent);
      const left = Math.max(0, 100 - pct);
      big.textContent = `${pct}% 已用 (剩余 ${left}%)`;
      dim.textContent = `已用 ${fmt(view.used)} 标记, 共 ${fmt(view.limit)}`;
    }
    box.append(head, big, dim);
  }

  // 2. 会话累计用量 (Session Usage)
  const tokens = S.stats?.tokens || {};
  const details = [
    ['输入', tokens.input == null ? null : fmt(tokens.input)],
    ['输出', tokens.output == null ? null : fmt(tokens.output)],
    ['缓存读取', tokens.cacheRead == null ? null : fmt(tokens.cacheRead)],
    ['缓存写入', tokens.cacheWrite == null ? null : fmt(tokens.cacheWrite)],
    ['累计成本', typeof S.stats?.cost === 'number' ? '$' + S.stats.cost.toFixed(4) : null],
  ].filter(([, value]) => value != null);

  if (details.length) {
    const extra = document.createElement('div');
    extra.className = 'tip-extra';

    const secTitle = document.createElement('div');
    secTitle.className = 'tip-sec-title';
    secTitle.textContent = '会话累计用量';
    extra.appendChild(secTitle);

    for (const [label, value] of details) {
      const row = document.createElement('div');
      row.className = 'tip-row';
      const name = document.createElement('span');
      name.textContent = label;
      const amount = document.createElement('span');
      amount.textContent = value;
      row.append(name, amount);
      extra.appendChild(row);
    }
    box.appendChild(extra);
  }

  // 3. 本轮 Turn 用量 (Last Turn Usage)
  const lt = S.localUsage?.lastTurn;
  const throughput = throughputSnapshot();
  /* attempts 表示本轮已经结束过 assistant 响应。即使没有 lastTurn（中断且
   * 没有最终 usage），也要把「生成速度 —」显示出来；不为显示 TPS 伪造 usage。
   * 换会话/工作区/模型后 resetThroughput 会把 attempts 清零，页面不会残留。 */
  if (throughput.generating || throughput.attempts > 0
    || (lt && (lt.inputTokens != null || lt.outputTokens != null))) {
    const turnSec = document.createElement('div');
    turnSec.className = 'tip-extra';

    const secTitle = document.createElement('div');
    secTitle.className = 'tip-sec-title';
    secTitle.textContent = '最近一轮用量';
    turnSec.appendChild(secTitle);

    const turnItems = [
      ['本轮输入', lt?.inputTokens == null ? null : fmt(lt.inputTokens)],
      ['本轮输出', lt?.outputTokens == null ? null : fmt(lt.outputTokens)],
      ['本轮缓存读取', lt?.cacheReadTokens == null ? null : fmt(lt.cacheReadTokens)],
      ['本轮缓存写入', lt?.cacheWriteTokens == null ? null : fmt(lt.cacheWriteTokens)],
      ['思考 Token', lt?.reasoningTokens == null ? null : fmt(lt.reasoningTokens)],
      ['本轮预估成本', lt?.estimatedCost == null ? null : '$' + lt.estimatedCost.toFixed(4)],
    ].filter(([, v]) => v != null);

    for (const [label, value] of turnItems) {
      const row = document.createElement('div');
      row.className = 'tip-row';
      const name = document.createElement('span');
      name.textContent = label;
      const amount = document.createElement('span');
      amount.textContent = value;
      row.append(name, amount);
      turnSec.appendChild(row);
    }

    const speed = throughputDisplay(throughput);
    const speedRow = document.createElement('div');
    speedRow.className = 'tip-row tip-speed-row';
    const speedName = document.createElement('span');
    speedName.textContent = '生成速度';
    const speedValue = document.createElement('span');
    speedValue.className = 'tip-speed';
    speedValue.textContent = speed.value;
    if (speed.title) speedValue.title = speed.title;
    speedRow.append(speedName, speedValue);
    turnSec.appendChild(speedRow);
    box.appendChild(turnSec);
  }

  // 4. 供应商远端额度 (Remote Quota)
  const quotaSec = document.createElement('div');
  quotaSec.className = 'tip-extra tip-quota-section';

  const qHead = document.createElement('div');
  qHead.className = 'tip-quota-head';
  const qTitle = document.createElement('span');
  qTitle.className = 'tip-sec-title';
  const source = quotaSourceLabel() || query?.model?.providerId || S.currentProviderId || resolveProvider(S.state?.model) || '当前供应商';
  qTitle.textContent = uiText(`远端额度 (${source})`, `Remote quota (${source})`);
  qHead.appendChild(qTitle);

  if (S.currentProviderId) {
    const btnRefresh = document.createElement('button');
    btnRefresh.type = 'button';
    btnRefresh.className = 'btn ghost micro tip-refresh-btn';
    updateQuotaButton(btnRefresh, S);
    qHead.appendChild(btnRefresh);
  }
  quotaSec.appendChild(qHead);

  const q = S.remoteQuota;
  if (S.quotaLoading) {
    const r = document.createElement('div');
    r.className = 'tip-dim';
    r.textContent = uiText('正在获取供应商额度…', 'Loading quota…');
    quotaSec.appendChild(r);
  } else if (!q) {
    const r = document.createElement('div');
    r.className = 'tip-dim';
    r.textContent = !online() || S.quotaStale ? quotaLabel(null) : uiText('暂无远端额度信息', 'Quota unknown');
    quotaSec.appendChild(r);
  } else if (q.status === 'empty' || q.status === 'timeout') {
    const dim = document.createElement('div');
    dim.className = 'tip-dim';
    dim.textContent = quotaLabel(q);
    quotaSec.appendChild(dim);
  } else if (q.status === 'ok') {
    /* 行一律用 DOM 构建：这里出现过 innerHTML 插值，动态值（币种/金额/限额）
     * 都来自远端响应，绝不能拼进 HTML。 */
    const addRow = (label, value) => {
      const row = document.createElement('div');
      row.className = 'tip-row';
      const name = document.createElement('span');
      name.textContent = label;
      const amount = document.createElement('span');
      amount.textContent = value;
      row.append(name, amount);
      quotaSec.appendChild(row);
    };

    /* 多币种逐条展示（DeepSeek 可能同时有 CNY 与 USD），**不相加**。
     * 单位未知（currency 为 null，例如 NewAPI）时不加货币符号、也不编一个币种名。 */
    const label = (base, currency) => (currencySymbol(currency) ? `${base} (${currency})` : base);
    const balances = Array.isArray(q.balances)
      ? q.balances.filter((b) => b && typeof b.amount === 'number')
      : [];
    if (balances.length > 0) {
      for (const b of balances) {
        addRow(label(uiText('剩余额度', 'Remaining'), b.currency), fmtCurrency(b.amount, b.currency));
        if (b.granted != null) addRow(label('赠送额度', b.currency), fmtCurrency(b.granted, b.currency));
        if (b.toppedUp != null) addRow(label('充值额度', b.currency), fmtCurrency(b.toppedUp, b.currency));
      }
    } else if (q.balance && typeof q.balance.amount === 'number') {
      addRow(label(q.kind === 'key-quota' ? uiText('Key 剩余额度', 'Key remaining') : uiText('剩余额度', 'Remaining'), q.balance.currency), fmtCurrency(q.balance.amount, q.balance.currency));
      if (q.balance.granted != null) addRow(label('赠送额度', q.balance.currency), fmtCurrency(q.balance.granted, q.balance.currency));
      if (q.balance.toppedUp != null) addRow(label('充值额度', q.balance.currency), fmtCurrency(q.balance.toppedUp, q.balance.currency));
    }

    /* 限额窗口拆成独立行（不再挤成一行 "used / limit"）：
     * 「已使用」「总额度」照实显示；「额度剩余」只在它和上面的余额**不是同一个数**时才加，
     * 免得 OpenRouter（limit_remaining 就是 remaining）出现两行重复。 */
    if (q.windows && (q.windows.limit != null || q.windows.used != null)) {
      addRow(q.kind === 'key-quota' ? 'Key 已用额度' : '已使用', fmtMaybeNumber(q.windows.used));
      addRow(q.kind === 'key-quota' ? 'Key 限额' : '总额度', fmtMaybeNumber(q.windows.limit));
      const shownBalance = q.balance && typeof q.balance.amount === 'number' ? q.balance.amount : null;
      const duplicate = shownBalance != null && typeof q.windows.remaining === 'number'
        && Math.abs(q.windows.remaining - shownBalance) < 1e-9;
      if (q.windows.remaining != null && !duplicate) addRow('额度剩余', fmtMaybeNumber(q.windows.remaining));
    }

    /* 数值没有任何单位证据时，明确说清是「无单位数值」，并说明由谁决定单位。 */
    const hasSymbol = Boolean(currencySymbol(q.balance?.currency))
      || (Array.isArray(q.balances) && q.balances.some((b) => currencySymbol(b?.currency)));
    const hasUnit = Boolean(q.windows?.unit) || hasSymbol;
    if ((q.balance || q.windows || q.balances) && !hasUnit) {
      const note = document.createElement('div');
      note.className = 'tip-dim';
      note.textContent = '单位未知：由供应商站点的展示单位设置决定，Pi GUI 不猜货币';
      quotaSec.appendChild(note);
    }
  } else if (q.status === 'unsupported') {
    const dim = document.createElement('div');
    dim.className = 'tip-dim';
    dim.textContent = q.message || '该供应商当前没有已验证的远端额度接口';
    quotaSec.appendChild(dim);
  } else if (q.status === 'auth_error') {
    const dim = document.createElement('div');
    dim.className = 'tip-dim tip-warn';
    dim.textContent = q.message || 'API Key 无效或未授权查询额度';
    quotaSec.appendChild(dim);
  } else if (q.status === 'unavailable') {
    const dim = document.createElement('div');
    dim.className = 'tip-dim tip-warn';
    dim.textContent = q.message || '额度服务暂时无法连接';
    quotaSec.appendChild(dim);
  } else {
    const dim = document.createElement('div');
    dim.className = 'tip-dim tip-warn';
    dim.textContent = q.message || '额度查询失败';
    quotaSec.appendChild(dim);
  }

  // 余额未知时，接口仍可能提供有效的速率限制。
  if (['ok', 'empty'].includes(q?.status) && Number.isFinite(q.rateLimit?.requests)) {
    const row = document.createElement('div');
    row.className = 'tip-row';
    const name = document.createElement('span');
    name.textContent = '速率限制';
    const val = document.createElement('span');
    val.textContent = `${fmtMaybeNumber(q.rateLimit.requests)} req / ${q.rateLimit.interval || ''}`;
    row.append(name, val);
    quotaSec.appendChild(row);
  }
  box.appendChild(quotaSec);

  pop.appendChild(box);
  openPop(el.btnCtx, { tip: true });
  if (restoreFocus) (pop.querySelector('.tip-refresh-btn:not([hidden])') || el.btnCtx).focus({ preventScroll: true });
}

/* ---------- 可用模型 / 思考档位 ---------- */

let modelWaiters = [];

export function onModels(d) {
  const list = Array.isArray(d) ? d : d?.models;
  S.models = (Array.isArray(list) ? list : []).map(withModelCapability).filter(m => m?.modelId);
  const unknownCapability = S.models.filter(m => {
    const c = m.capability || {};
    return contextWindowMissing(c) && !['imageInput', 'reasoning', 'toolCalling'].some(k => c.capabilities?.[k] !== null && c.capabilities?.[k] !== undefined);
  }).length;
  if (unknownCapability) logRendererEvent('ui.model_capability_unknown', { count: unknownCapability });
  /* 模型列表晚于 get_state 到达时，当前模型的 contextWindow 可能
   * 这时才变得可解析 —— 用量视图要跟着刷新。 */
  renderUsageState();
  if (modelWaiters.length) {
    const ws = modelWaiters;
    modelWaiters = [];
    for (const w of ws) w(S.models);
  }
}

/** 拿到可用模型列表；已经在手就立刻返回，否则等一次应答（最多 timeoutMs）。 */
export function whenModels(timeoutMs = 4000) {
  if (S.models.length) return Promise.resolve(S.models);
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      modelWaiters = modelWaiters.filter((w) => w !== onReady);
      resolve([]);
    }, timeoutMs);
    function onReady(list) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(list);
    }
    modelWaiters.push(onReady);
  });
}

export function onThinkingLevels(d) {
  const list = Array.isArray(d) ? d : d?.levels;
  const availability = thinkingAvailability({ model: S.state?.model, levels: list });
  S.thinkingLevels = availability.levels;
  S.thinkingReadStatus = !Array.isArray(list) || availability.state === 'invalid' ? 'invalid' : 'success';
  renderModelControls();
}

/* 注册用量 DOM 渲染钩子：workspace reset（state.js 的 resetUsageState）
 * 与正常更新走**同一条**渲染路径，不存在第二份 reset 逻辑。 */
setUsageRenderHook(() => { retireQuota(false); classicReadback = null; renderUsageState(); });
onUiLanguageChange(() => {
  // Reuse the selected owner's last reading. A language change neither
  // requests provider data nor clears a failed or pending observation.
  if (runtimeUsage) paintUsageTotals(nativeContextUsage(runtimeUsage.stats), runtimeUsage.stats);
  else {
    paintUsageTotals(contextUsage(), S.stats);
    renderCtxChip();
  }
  renderRemoteQuota();
});
