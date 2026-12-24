/* Runtime 执行时间线的**纯数据投影**（无 DOM、无 I/O）。
 *
 * 它解决的是一件事：Runtime 原来只有聚合正文与扁平工具状态，无法证明
 * 「计划、思考、工具、正文」谁先发生。这里按 Pi 的真实消息/事件顺序
 * 投影出有界 block 列表；视图只按这个列表渲染，**不做 DOM 重排来伪造顺序**。
 *
 * 两条输入路径共用同一套 block 形状：
 *   1. 实时：runtime-store.js 直接消费已通过 owner/eventSequence 校验的事件；
 *   2. 历史：session-history.js 把原生 JSONL 的 message body 交给
 *      timelineFromMessages()，get_messages 恢复也走同一个纯函数。
 *
 * 安全边界：block 只保留用户可读的最小字段。工具 args / result 正文、
 * 环境变量、凭据、原始输出一律不进入投影。计划只保留 plan-model.js
 * 已白名单化的任务字段；思考只保留文本本身。
 */

import { planFromToolEntry, PLAN_TOOL_NAME } from './plan-model.js';
import { htmlArtifactFromToolResult } from './html-artifact-model.js';
import { messageImageReferences } from './message-image-model.js';
import { compactWidgetSubmission } from './html-widget-send-model.js';

export const MAX_BLOCKS = 240;
export const MAX_TIMELINE_CHARS = 1024 * 1024;
export const MAX_BLOCK_TEXT = 48 * 1024;
export const MAX_THINKING_TEXT = 64 * 1024;
export const MAX_USER_TEXT = 16 * 1024;
export const MAX_TOOLS_PER_GROUP = 100;
export const MAX_CONTENT_SEGMENTS = 100;

/** Pi resets the ordinal after each successful retry, even within a run. */
export function nextRetryState(retry, event) {
  switch (event.type) {
    case 'auto_retry_start': {
      const attempt = Number.isSafeInteger(event.attempt) && event.attempt > 0 ? event.attempt : null;
      if (retry && retry.attempt === attempt) return retry;
      const maxAttempts = Number.isSafeInteger(event.maxAttempts) && event.maxAttempts > 0 ? event.maxAttempts : null;
      return { attempt, maxAttempts, waiting: true };
    }
    case 'agent_start':
    case 'message_start':
      if (event.type === 'message_start' && event.message?.role !== 'assistant') return retry;
      return retry?.waiting ? { ...retry, waiting: false } : retry;
    case 'auto_retry_end':
      if (retry?.attempt && Number.isSafeInteger(event.attempt) && event.attempt !== retry.attempt) return retry;
      return null;
    case 'stop_state':
    case 'execution_branch':
    case 'agent_settled':
    case 'execution_stop':
      return null;
    case 'bridge_status':
      return event.state === 'ready' ? retry : null;
    default:
      return retry;
  }
}

const SAFE_TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/;

/* Pi 的 Usage 里可以进入历史投影的字段。它们是每条 assistant 消息自己的
 * 用量，不是会话累计；成本单独保留为 costTotal（仍只接受 Pi 已算好的数，
 * 不由渲染端乘单价或补货币符号）。 */
export const USAGE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'reasoning', 'totalTokens'];
/* 单条 assistant 消息的 usage 只会挂到它自己产生的 block 上，且只挂一次。
 * 顺序同时是归属优先级：正文 > Thinking > 工具组 > Plan（plan-only 消息）。
 * 非 Plan block 用 `usage`；同一 turnId 的 Plan 会复用同一张卡，因此 Plan 用
 * `usages` 数组按消息顺序保留每一条真实 usage，不覆盖先前消息。 */
export const USAGE_BLOCK_KINDS = ['assistant', 'thinking', 'tools', 'plan'];
const USAGE_CHARS = 64;

/** 白名单投影：只保留非负安全整数的 token 字段与非负有限的 costTotal。
 *  既接受原生 `usage.cost.total`，也接受已经投影过的 `usage.costTotal`，
 *  因此同一条消息无论走原生 JSONL 还是已有 block，都会得到同一形状。 */
export function usageProjection(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const key of USAGE_FIELDS) {
    const value = raw[key];
    if (Number.isSafeInteger(value) && value >= 0) out[key] = value;
  }
  const cost = raw.costTotal ?? raw.cost?.total;
  if (Number.isFinite(cost) && cost >= 0) out.costTotal = cost;
  return Object.keys(out).length ? out : null;
}

export function safeToolName(value) {
  return typeof value === 'string' && SAFE_TOOL_NAME.test(value) ? value : 'unknown_tool';
}

export function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n');
}

export function contentThinking(content) {
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'thinking' && typeof part.thinking === 'string')
    .map(part => part.thinking).join('\n\n');
}

/**
 * 把 Pi 的权威 content 展开成按真实顺序排列的正文/Thinking 段。
 * 连续的同类 part 合并；中间夹了别的类型、或夹了一次工具调用，就另起一段。
 * 工具调用本身不在这里生成 block —— 它的可视位置由真实 tool_execution_*
 * 事件决定，message_end 不能替尚未执行的工具伪造时间线节点；但它是一条
 * 真实的 content 边界，不能把工具两侧的同类文本合并成一段。
 *
 * 从末尾取最近的完整段，保留原生 part 索引，便于与已裁剪的流式节点对齐。
 */
export function contentSegments(content, limit = MAX_CONTENT_SEGMENTS) {
  const out = [];
  if (typeof content === 'string') {
    if (content) out.push({ kind: 'assistant', text: content, index: 0, endIndex: 0 });
    return out;
  }
  if (!Array.isArray(content)) return out;
  let current = null;
  for (let index = content.length - 1; index >= 0; index--) {
    const part = content[index];
    if (part?.type === 'toolCall') current = null;
    if (part?.type !== 'thinking' && part?.type !== 'text') continue;
    const value = part[part.type];
    if (typeof value !== 'string' || !value) continue;
    const kind = part.type === 'thinking' ? 'thinking' : 'assistant';
    if (current?.kind === kind) {
      current.text = value + (kind === 'thinking' ? '\n\n' : '\n') + current.text;
      current.index = index;
    } else {
      if (out.length >= limit) break;
      current = { kind, text: value, index, endIndex: index };
      out.push(current);
    }
  }
  return out.reverse();
}

/** 与 runtime-store 的正文上限同一条策略：按字节留末尾，不切出半个字符。 */
export function boundText(value, limit) {
  const text = String(value ?? '');
  // A UTF-16 code unit occupies at most three UTF-8 bytes, including lone
  // surrogates. Most deltas and short blocks never need an encoder allocation.
  if (!text || text.length * 3 <= limit) return { text, truncated: false };
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= limit) return { text, truncated: false };
  return {
    text: new TextDecoder().decode(bytes.slice(-limit)).replace(/^�+/, ''),
    truncated: true,
  };
}

export function boundUserText(value) {
  const compact = compactWidgetSubmission(value);
  return compact === null ? boundText(value, MAX_USER_TEXT) : { text: compact, truncated: false };
}

export function toolChars(tool) {
  return 24 + (tool?.summary ? JSON.stringify(tool.summary).length : 0);
}

export function blockChars(block) {
  if (!block) return 0;
  /* Plan 可能携带多条消息 usage；兼容旧响应的单条 `usage`。 */
  const usageChars = ((block.usage ? 1 : 0) + (Array.isArray(block.usages) ? block.usages.length : 0)) * USAGE_CHARS;
  if (block.kind === 'user' || block.kind === 'assistant' || block.kind === 'thinking') {
    return block.text.length + usageChars;
  }
  if (block.kind === 'tools') return block.tools.reduce((sum, tool) => sum + toolChars(tool), usageChars);
  if (block.kind === 'plan') {
    return (block.plan?.tasks || []).reduce((sum, task) => sum + task.title.length + task.id.length, 0)
      + (block.plan?.explanation?.length || 0) + usageChars;
  }
  if (block.kind === 'html_artifact') {
    return (block.artifact?.title?.length || 0) + 192;
  }
  return 0;
}

/** 有界化：保留最近 block，并给出明确的 truncated 标记。 */
export function boundTimeline(blocks, {
  maxBlocks = MAX_BLOCKS,
  maxChars = MAX_TIMELINE_CHARS,
} = {}) {
  const list = Array.isArray(blocks) ? blocks.filter(Boolean) : [];
  let truncated = false;
  let chars = list.reduce((sum, block) => sum + blockChars(block), 0);
  while (list.length > maxBlocks || chars > maxChars) {
    if (list.length <= 1) break;
    const removed = list.shift();
    chars -= blockChars(removed);
    truncated = true;
  }
  return { blocks: list, truncated };
}

// Pi reports both ordinary failures and aborts as isError. Only recognize
// its abort result in the tool batch immediately preceding an aborted
// response. The latter can be empty and leave no block of its own.
export function interruptedToolResults(messages) {
  const interrupted = new Map();
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role !== 'assistant' || messages[i].stopReason !== 'aborted') continue;
    let start = i - 1;
    while (messages[start]?.role === 'toolResult') start--;
    const response = messages[start];
    if (start === i - 1 || response?.role !== 'assistant' || response.stopReason !== 'toolUse') continue;
    const batch = nativeToolResults(messages.slice(start, i)).get(response);
    for (const result of batch.values()) {
      if (result.isError !== true || !Array.isArray(result.content) || result.content.length !== 1) continue;
      const part = result.content[0];
      if (part?.type !== 'text' || typeof part.text !== 'string') continue;
      if (part.text === 'Operation aborted' || ['bash', 'powershell'].includes(result.toolName)
          && (part.text === 'Command aborted' || part.text.endsWith('\n\nCommand aborted'))) {
        interrupted.set(result, response);
      }
    }
  }
  return interrupted;
}

function toolState(result, interrupted) {
  if (!result) return 'incomplete';
  if (interrupted) return 'interrupted';
  return result.isError === true ? 'error' : 'success';
}

function durationOf(assistant, result) {
  const start = Number.isFinite(assistant?.timestamp) ? assistant.timestamp : null;
  const end = Number.isFinite(result?.timestamp) ? result.timestamp : null;
  if (start === null || end === null || end < start) return null;
  return Math.min(end - start, 24 * 60 * 60 * 1000);
}

/**
 * 从 Pi 原生消息投影执行时间线。消息顺序就是记录顺序；同一个 assistant
 * message 内部按 content part 的顺序展开，因此「文本 / 思考 / 工具」的相对
 * 位置来自真实内容，而不是渲染时猜的类别排序。
 *
 * messageMeta 可选，与 messages 一一对应：{ messageId, userIndex }。
 * 它只服务于历史搜索定位，不参与内容判断。
 */
export function timelineFromMessages(messages, { messageMeta = null, onBlock = null, nativePath = false, toolSummary = null } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const results = new Map();
  const interrupted = interruptedToolResults(list);
  const byResponse = nativePath ? nativeToolResults(list) : null;
  for (const message of list) {
    if (message?.role !== 'toolResult' || typeof message.toolCallId !== 'string') continue;
    results.set(message.toolCallId, message);
  }

  const blocks = [];
  const artifactIds = new Set();
  const widgetBlocks = new Map();
  let id = 0;
  let index = 0;
  let userSequence = 0;
  /* V1 记录没有运行边界，只能按用户消息归并（legacyTurnPlan）。带 turnId 的
   * 计划来自扩展在真实新回合写入的 details，可跨 steer 的用户消息归并到同一张
   * 卡，同时不会把两个真实任务合并。两种记录可以同时存在。 */
  let legacyTurnPlan = null;
  const planByTurnId = new Map();
  let messageAt = null;
  const add = block => {
    if (messageAt !== null && !Number.isFinite(block.at)) block.at = messageAt;
    block.id = 'h' + (++id);
    blocks.push(block);
    onBlock?.(block.id, index);
    return block;
  };

  for (; index < list.length; index++) {
    const message = list[index];
    messageAt = Number.isFinite(message?.timestamp) ? message.timestamp : null;
    if (!message || typeof message !== 'object') continue;
    const meta = messageMeta?.[index] || {};

    if (message.role === 'user') {
      const userIndex = Number.isInteger(meta.userIndex) ? meta.userIndex : userSequence;
      userSequence += 1;
      const bounded = boundUserText(contentText(message.content));
      const parts = Array.isArray(message.content) ? message.content : [];
      const imageRefs = messageImageReferences(message.imageRefs ?? (meta.messageId
        ? parts.slice(0, MAX_CONTENT_SEGMENTS).flatMap((part, index) => part?.type === 'image' ? [{ index, mimeType: part.mimeType }] : []) : []));
      const hasImages = imageRefs.length > 0 || nativePath && parts.some(part => part?.type === 'image');
      if (!bounded.text && !hasImages) continue;
      add({
        kind: 'user',
        text: bounded.text,
        truncated: bounded.truncated,
        messageId: typeof meta.messageId === 'string' ? meta.messageId : null,
        userIndex,
        ...(hasImages ? { hasImages } : {}),
        ...(imageRefs.length ? { imageRefs } : {}),
      });
      legacyTurnPlan = null;
      continue;
    }

    if (message.role === 'toolResult') {
      /* Typed html_render details are a sibling timeline block at the native
       * toolResult position. Never put the reference in a tool detail payload
       * and never inspect ordinary result text for HTML. */
      const artifact = htmlArtifactFromToolResult(message);
      // open returns the original immutable snapshot, including its original
      // publishing call identity. A confirmed reopen is recent activity even
      // when that snapshot was already seen outside the retained timeline.
      const reopened = artifact?.widgetId && message.toolName === 'html_widget' && message.details?.reopened === true;
      if (artifact && (reopened || artifact.toolCallId === message.toolCallId && !artifactIds.has(artifact.id))) {
        artifactIds.add(artifact.id);
        if (artifact.widgetId && widgetBlocks.has(artifact.widgetId)) {
          const previous = widgetBlocks.get(artifact.widgetId);
          if (boundTimeline(blocks).blocks.includes(previous)) previous.artifact = artifact;
          else {
            // An update is recent activity even when the first card has left
            // the retained history range. Match the live store: publish one
            // card at this native result instead of updating an evicted row.
            blocks.splice(blocks.indexOf(previous), 1);
            widgetBlocks.set(artifact.widgetId, add({ kind: 'html_artifact', artifact }));
          }
        } else {
          const block = add({ kind: 'html_artifact', artifact });
          if (artifact.widgetId) widgetBlocks.set(artifact.widgetId, block);
        }
      }
      continue;
    }
    if (message.role !== 'assistant') continue;

    /* 连续的同类型 content part 合并；一旦中间夹了别的类型（工具/思考/正文），
     * 后面的正文必须另起一段，不能并回更早的同类 block —— 那会改变真实顺序。 */
    const owned = [];
    /* 本条消息更新/创建的计划卡。同一 turnId 会复用它，所以它可能不在
     * owned 里；usage 仍需能落到这张卡上。 */
    let messagePlan = null;
    const seenTools = new Set();
    const content = Array.isArray(message.content) ? message.content : [];
    let kind = null, current = null;

    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'thinking' && typeof part.thinking === 'string') {
        if (kind !== 'thinking') {
          current = add({ kind: 'thinking', text: '', state: 'complete', truncated: false,
            ...(typeof meta.messageId === 'string' ? { sourceMessageId: meta.messageId } : {}) });
          owned.push(current);
          kind = 'thinking';
        }
        const next = current.text + (current.text ? '\n\n' : '') + part.thinking;
        const bounded = boundText(next, MAX_THINKING_TEXT);
        current.text = bounded.text;
        current.truncated = current.truncated || bounded.truncated;
        continue;
      }
      if (part.type === 'text' && typeof part.text === 'string') {
        if (kind !== 'assistant') {
          /* messageId 只服务历史搜索定位：搜索索引的是 assistant 正文，
           * 时间线也必须能按同一条原始消息 id 找到对应的正文行。 */
          current = add({
            kind: 'assistant', text: '', state: 'complete', truncated: false,
            messageId: typeof meta.messageId === 'string' ? meta.messageId : null,
          });
          owned.push(current);
          kind = 'assistant';
        }
        const next = current.text + (current.text ? '\n' : '') + part.text;
        const bounded = boundText(next, MAX_BLOCK_TEXT);
        current.text = bounded.text;
        current.truncated = current.truncated || bounded.truncated;
        continue;
      }
      if (part.type !== 'toolCall' || typeof part.id !== 'string' || seenTools.has(part.id)) continue;
      seenTools.add(part.id);
      const name = safeToolName(part.name);
      const result = (byResponse ? byResponse.get(message)?.get(part.id) : results.get(part.id)) || null;
      if (name === PLAN_TOOL_NAME) {
        const plan = planFromToolEntry({ name: PLAN_TOOL_NAME, args: part.arguments, details: result?.details });
        if (!plan) continue;
        /* 有 turnId 时按真实运行归并；没有时退回用户回合，并明确标记该段
         * 归属无法确认。计划卡的位置取该任务第一次真实调用。 */
        if (plan.turnId) {
          let block = planByTurnId.get(plan.turnId);
          if (!block && legacyTurnPlan) {
            /* 同一用户回合内从旧记录升级到带 turnId 的更新，沿用原卡。 */
            block = legacyTurnPlan;
            legacyTurnPlan = null;
            planByTurnId.set(plan.turnId, block);
          }
          if (block) block.plan = plan;
          else { block = add({ kind: 'plan', plan }); planByTurnId.set(plan.turnId, block); owned.push(block); }
          messagePlan = block;
        } else if (legacyTurnPlan) {
          legacyTurnPlan.plan = plan;
          messagePlan = legacyTurnPlan;
        } else {
          legacyTurnPlan = add({ kind: 'plan', plan });
          owned.push(legacyTurnPlan);
          messagePlan = legacyTurnPlan;
        }
        kind = 'plan';
        continue;
      }
      if (kind !== 'tools') {
        current = add({ kind: 'tools', tools: [], truncated: false });
        owned.push(current);
        kind = 'tools';
      }
      if (current.tools.length >= MAX_TOOLS_PER_GROUP) { current.truncated = true; continue; }
      const summary = toolSummary?.(part, result);
      current.tools.push({
        ...(summary ? { summary } : {}),
        id: 't' + (id + 1) + '-' + current.tools.length,
        name,
        state: toolState(result, interrupted.get(result) === message),
        waiting: false,
        durationMs: durationOf(message, result),
      });
    }

    /* 一条 assistant 消息的真实终态；只在历史记录里存在可信依据时才标注。 */
    const state = message.stopReason === 'aborted' ? 'interrupted'
      : message.stopReason === 'error' || message.errorMessage ? 'error' : 'complete';
    for (const block of owned) {
      if (block.kind === 'assistant') block.state = state;
      if (block.kind === 'thinking' && state === 'interrupted') block.state = 'interrupted';
    }
    /* 单条消息的真实 usage 只挂一次：优先最后一个正文本 block，其次
     * Thinking，再次工具组，最后 Plan。这样只思考、只调工具或只提交计划的
     * 消息也有真实用量，但不会为它伪造一条空的 assistant 消息。
     * Plan 复用旧卡时它不在 owned 里，使用本条消息的 messagePlan 兜底；
     * Plan 的 usage 追加到 usages，不覆盖先前消息。 */
    const usage = usageProjection(message.usage);
    if (usage) {
      let target = null;
      for (const kind of USAGE_BLOCK_KINDS) {
        for (let i = owned.length - 1; i >= 0; i--) {
          if (owned[i].kind === kind) { target = owned[i]; break; }
        }
        if (target) break;
      }
      if (!target && messagePlan) target = messagePlan;
      if (target?.kind === 'plan') {
        if (!Array.isArray(target.usages)) target.usages = [];
        target.usages.push(usage);
      } else if (target) {
        target.usage = usage;
      }
    }
  }

  const bounded = boundTimeline(blocks);
  /* 给历史 UI 一个可解释的边界状态：verified 表示这张卡的更新都带真实
   * turnId；unknown 表示只有旧记录，按用户消息分组；mixed 表示两者混用。 */
  const plans = bounded.blocks.filter(block => block.kind === 'plan');
  const verified = plans.filter(block => typeof block.plan?.turnId === 'string' && block.plan.turnId).length;
  const planBoundary = !plans.length ? null : verified === plans.length ? 'verified' : verified ? 'mixed' : 'unknown';
  return { ...bounded, planBoundary };
}

function nativeToolResults(messages) {
  const results = new Map();
  let declared = new Map();
  let current = null;
  for (const message of messages) {
    if (message?.role === 'assistant') {
      declared = new Map();
      current = new Map();
      results.set(message, current);
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part?.type !== 'toolCall' || typeof part.id !== 'string') continue;
        declared.set(part.id, declared.has(part.id) ? null : safeToolName(part.name));
      }
    } else if (message?.role === 'toolResult' && current) {
      const name = declared.get(message.toolCallId);
      if (name && name === safeToolName(message.toolName)) current.set(message.toolCallId, message);
      else if (current.has(message.toolCallId)) current.delete(message.toolCallId);
      declared.delete(message.toolCallId);
    } else if (message?.role === 'user') {
      declared.clear();
      current = null;
    }
  }
  return results;
}

/** 实时 store 用的小工具：把一个 block 的文本改掉并同步 truncated 标记。 */
export function setBlockText(block, text, limit) {
  const bounded = boundText(text, limit);
  block.text = bounded.text;
  block.truncated = block.truncated || bounded.truncated;
  return block;
}
