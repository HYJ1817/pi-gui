/* P1：Runtime 并行会话的**逐会话**模型故障转移协调器。
 *
 * 这是 Classic public/fallback.js 能力向 Runtime 世界的迁移，不是复刻：
 *
 * ---------- 与 Classic 实现的对应 ----------
 *
 * - 身份判据：Classic 用 workspaceGeneration/cwd/session/bridgeRun/instance，
 *   这里用 runtime owner 全键比较（backendInstance/projectId/repoId/
 *   workspaceId/workspaceEpoch/conversationId/runtimeId/runtimeGeneration/
 *   sessionId）。owner 任何一项变化（重启、关闭、换 native 会话）即失效，
 *   与 Classic 的 owns() 语义一一对应。
 * - 安全重试条件**原样保留**（这是本功能的实质）：
 *   outcome==='failed' 且 hasVisibleOutput===false 且 failure.retryable；
 *   auth_error / context_overflow / request_incompatible / user_cancelled /
 *   unknown 一律不重试；重试前会话必须不在 streaming（activity!=='running'）；
 *   模型切换必须由 Pi 读回确认；能力不匹配走 capability_mismatch 转移链。
 * - 服务端证据链不变：generationResult/generationRequestId 由 server 的
 *   model-generation 按 session 生成并经 runtime SSE 投影；重试命令携带
 *   __fallbackOwner，过期的重试在服务端直接被拒（guardCommand）。
 * - payload 纪律不变：消息正文与图片只活在闭包，不进 store、不进历史。
 *
 * ---------- 与 Classic 实现的不同 ----------
 *
 * - 没有全局 active 单例：coordinator 按 conversationId 分槽，A 的故障转移
 *   与 B 的生成互不取消。
 * - 不读 S.cwd/S.state/S.streaming/S.models —— 那些是 Classic 单会话全局态。
 *   候选模型的能力证据来自**该会话自己的** Pi 读回（runtime-models），
 *   项目配置走 /api/project-config/scoped 的会话守卫而不是当前项目焦点。
 * - 状态展示由 runtime-conversation 的 composer 按会话渲染，不占 Classic
 *   composer 的 fallbackStatus 盒。
 */

import { normalizeFallbackConfig, sameModel, safeFallbackFailure, safeFallbackTransition, nextFallbackCandidate, createFallbackRuntime } from './model-fallback.js';
import { modelIdentity, modelCapability } from './model-capabilities.js';

const OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
const sameOwner = (a, b) => Boolean(a && b && OWNER_KEYS.every(k => Object.hasOwn(a, k) && Object.hasOwn(b, k) && a[k] === b[k]));
let commandSequence = 0;
const fallbackId = () => globalThis.crypto?.randomUUID?.() || `runtime-fallback-${Date.now()}-${++commandSequence}`;

export function createRuntimeFallback({ store, subscribe, action, models, config, notify = () => {}, onStatusChange = () => {} }) {
  /* conversationId -> 槽位。完成的快照保留到下一次 arm 或 owner 失效，
   * 让用户切回来仍能看到「发生了什么」—— 与 Classic details 盒的语义一致。 */
  const slots = new Map();
  let alive = true;

  const recordOf = conversationId => store.get(conversationId);
  const titleOf = conversationId => {
    const item = recordOf(conversationId)?.item;
    return item?.title || item?.sessionName || item?.workspace?.branch || '并行会话';
  };
  const ownerCurrent = slot => {
    const owner = recordOf(slot.conversationId)?.owner;
    return sameOwner(owner, slot.owner) && sameOwner(slot.owner, owner);
  };
  const owns = slot => alive && slots.get(slot.conversationId) === slot && ownerCurrent(slot);

  function publish(slot) {
    if (alive) onStatusChange(slot.conversationId);
  }
  function finish(slot, result, { notice = '' } = {}) {
    if (slots.get(slot.conversationId) !== slot) return;
    slot.runtime.finish(result);
    slot.active = false;
    slot.command = null; // 终态释放正文与图片缓冲，与 Classic 一致
    publish(slot);
    if (notice) notify(`${titleOf(slot.conversationId)}：${notice}`, result === 'completed' ? 'info' : 'warn');
  }
  function cancel(conversationId, { dropSnapshot = false } = {}) {
    const slot = slots.get(conversationId);
    if (!slot) return;
    if (slot.active) finish(slot, 'cancelled');
    if (dropSnapshot && slots.get(conversationId) === slot && !slot.active) slots.delete(conversationId);
  }

  /* ---------- arm：发送前装配。返回要使用的（可能带 id 的）命令 ----------
   *
   * 与 Classic startFallbackRequest 同样的纪律：装配失败（无配置、未启用、
   * 身份在 await 期间变化）一律回退到普通发送，绝不因为自动备用丢掉用户
   * 的这一次输入。调用方在发送路径里必须按普通发送处理 null。 */
  async function arm(conversationId, command) {
    if (!alive || !command || command.type !== 'prompt') return null;
    if (command.message?.trimStart().startsWith('/')) return null;
    const record = recordOf(conversationId);
    const owner = record?.owner ? { ...record.owner } : null;
    if (!owner?.sessionId || record.item?.lifecycle !== 'ready') return null;
    if (record.item?.activity === 'running') return null;
    const workspace = record.item?.workspace;
    if (!workspace?.workspaceId || !workspace?.workspaceEpoch) return null;

    const scope = { conversationId, workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, owner };
    const conf = await config(scope);
    /* await 之后必须重新证明： owner 变化（重启/关闭）时这次装配作废。
     * 配置守卫在服务端已经按同一 scope 校验过；这里是客户端自己的判据。 */
    if (!alive || !sameOwner(recordOf(conversationId)?.owner, owner)) return null;
    if (!conf?.ok) return null;
    const currentModel = models?.get(conversationId)?.model;
    const original = modelIdentity(currentModel);
    if (!original.providerId || !original.modelId) return null;
    const fallbackConfig = normalizeFallbackConfig(conf.config?.fallback, currentModel);
    if (!fallbackConfig.enabled) return null;
    /* 等待期间另一轮生成开始了：不重试语义作废（与 Classic S.streaming 判据对应）。 */
    if (recordOf(conversationId)?.item?.activity === 'running') return null;

    cancel(conversationId, { dropSnapshot: true });
    const requestId = fallbackId();
    const slot = {
      conversationId, owner, active: true, processing: false, requestId,
      command: { ...command, images: command.images?.map(image => ({ ...image })) },
      requirements: { textInput: true, imageInput: Boolean(command.images?.length) },
      config: fallbackConfig,
      runtime: createFallbackRuntime({ generation: requestId, originalModel: original }),
    };
    slots.set(conversationId, slot);
    publish(slot);
    return { ...command, id: requestId };
  }

  /* ---------- 事件观察：订阅 runtime SSE 帧 ---------- */
  async function completeAttempt(slot, result) {
    if (!owns(slot)) return;
    if (result.outcome === 'success') {
      return finish(slot, 'completed', {
        notice: slot.runtime.snapshot().history.length ? '已使用备用模型完成请求，当前模型配置保持不变。' : '',
      });
    }
    const mismatch = result.transitionType === 'capability_mismatch' && ['textInput', 'imageInput'].includes(result.capability);
    const failure = mismatch ? safeFallbackTransition(result) : safeFallbackFailure(result.failure);
    if (!mismatch && (result.outcome !== 'failed' || result.hasVisibleOutput !== false || !failure.retryable)) {
      return finish(slot, 'stopped', { notice: result.hasVisibleOutput ? '已有回答或工具活动，自动备用未执行。' : failure.reason });
    }
    const entry = models?.get(slot.conversationId);
    if (!owns(slot)) return;
    if (!entry || entry.readStatus !== 'success' || !Array.isArray(entry.models) || !entry.models.length) {
      return finish(slot, 'stopped', { notice: '未能确认该会话的可用模型列表，自动备用未执行。' });
    }
    const chosen = nextFallbackCandidate({ ...slot.config, attemptedModels: slot.runtime.snapshot().attemptedModels, models: entry.models, requirements: slot.requirements });
    if (!chosen.candidate) return finish(slot, 'exhausted', { notice: '备用模型已耗尽或不适合当前请求，已停止自动切换。' });
    const candidate = chosen.candidate;
    slot.runtime.attempt(candidate, failure, chosen.unconfirmed);
    publish(slot);
    notify(`${titleOf(slot.conversationId)}：${failure.reason}，正在尝试 ${candidate.providerId} / ${candidate.modelId}${chosen.unconfirmed.length ? '（输入能力未确认）' : ''}。`, 'info');

    /* 模型切换必须带 __fallbackOwner：服务端只在「这次切换属于已终结的那次
     * 生成」时放行，否则直接拒绝 —— 用户自己并行开始的另一轮不受污染。
     * 确认判据与 Classic 相同：读回的实际模型必须与候选一致。 */
    const switched = await switchModel(slot, candidate);
    if (!owns(slot)) return;
    if (!switched) return finish(slot, 'stopped', { notice: 'Pi 未确认备用模型，已停止自动切换。' });
    slot.runtime.confirmed(candidate);
    publish(slot);
    /* 用 Pi 读回的**真实**能力而不是发现期旧列表复查输入要求。 */
    const confirmed = models?.get(slot.conversationId)?.model;
    const check = nextFallbackCandidate({ chain: [candidate], models: confirmed ? [confirmed] : [], requirements: slot.requirements });
    if (!check.candidate) {
      slot.processing = false;
      return completeAttempt(slot, { transitionType: 'capability_mismatch', capability: check.skipped[0]?.capability });
    }
    if (recordOf(slot.conversationId)?.item?.activity === 'running') {
      return finish(slot, 'stopped', { notice: 'Pi 已开始另一轮工作，自动备用未执行。' });
    }
    const previous = slot.requestId;
    slot.requestId = fallbackId();
    slot.processing = false;
    const response = await action({ action: 'command', owner: { ...slot.owner },
      command: { ...slot.command, id: slot.requestId, __fallbackOwner: previous } });
    if (!owns(slot)) return;
    if (!response?.ok) finish(slot, 'stopped');
  }

  async function switchModel(slot, candidate) {
    const owner = { ...slot.owner };
    const result = await action({ action: 'command', owner, command: {
      type: 'set_model', provider: candidate.providerId, modelId: candidate.modelId,
      id: fallbackId(), __fallbackOwner: slot.requestId,
    } });
    if (!owns(slot) || !result?.ok) return false;
    /* 与 Classic 一样读回确认。runtime-models 的 mutate 也做读回，但它不携带
     * __fallbackOwner（服务端会拒），所以这里自己发命令再触发一次刷新读回。 */
    const refreshed = await models?.refresh(slot.conversationId);
    if (!owns(slot) || refreshed !== true) return false;
    const current = modelIdentity(models?.get(slot.conversationId)?.model);
    return sameModel(current, candidate);
  }

  function observe(frame) {
    if (!alive || frame?.type !== 'runtime_event') return;
    const conversationId = frame.owner?.conversationId;
    const slot = conversationId && slots.get(conversationId);
    if (!slot) return;
    /* owner 不匹配即作废 —— 重启后的新 owner 帧绝不作用于旧故障转移。 */
    if (!sameOwner(frame.owner, slot.owner) || !ownerCurrent(slot)) {
      cancel(conversationId, { dropSnapshot: true });
      return;
    }
    if (!slot.active) return;
    const event = frame.event;
    if (event.type === 'agent_start' && event.generationRequestId !== slot.requestId) {
      cancel(conversationId);
      return;
    }
    if (event.type === 'agent_settled' && !event.generationResult) {
      finish(slot, 'stopped', { notice: 'Pi 未提供可归属的生成结果，自动备用未执行。' });
      return;
    }
    if (event.type === 'response' && event.command === 'prompt' && event.id === slot.requestId && event.success
      && ['queued', 'handled'].includes(event.data?.disposition)) {
      finish(slot, 'completed');
      return;
    }
    const result = event.generationResult;
    if (!result || result.requestId !== slot.requestId || slot.processing) return;
    slot.processing = true;
    /* 与 Classic 相同：agent_settled 的界面收尾优先，Pi 自己的重试生命周期
     * 优先 —— 微任务之后再判定。 */
    queueMicrotask(() => { void completeAttempt(slot, result); });
  }

  const unsubscribe = subscribe(frame => {
    try { observe(frame); } catch { /* observation never breaks the runtime stream */ }
  });

  return {
    arm,
    cancel,
    /* 渲染用只读快照；没有槽位返回 null。 */
    snapshot(conversationId) {
      const slot = slots.get(conversationId);
      return slot ? slot.runtime.snapshot() : null;
    },
    active(conversationId) {
      const slot = slots.get(conversationId);
      return Boolean(slot?.active);
    },
    dispose() {
      alive = false;
      unsubscribe();
      slots.clear();
    },
  };
}
