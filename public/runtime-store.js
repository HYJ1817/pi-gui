import { summaryOf } from './execution-timeline-model.js';
import { normalizePlan, PLAN_TOOL_NAME } from './plan-model.js';
import { resolveTitleSnapshot, titleKey } from './title-revision.js';
import {
  MAX_BLOCK_TEXT,
  MAX_THINKING_TEXT,
  MAX_TIMELINE_CHARS,
  MAX_TOOLS_PER_GROUP,
  MAX_BLOCKS,
  MAX_USER_TEXT,
  blockChars, toolChars,
  boundText,
  boundUserText,
  contentText,
  contentSegments,
  nextRetryState,
  timelineFromMessages,
  usageProjection,
  USAGE_BLOCK_KINDS,
} from './runtime-timeline.js';
import { htmlArtifactFromToolResult, projectHtmlArtifactReference } from './html-artifact-model.js';
import { messageImageReferences } from './message-image-model.js';
import { normalizeSelectOptions, FIRE_AND_FORGET_METHODS, isDialogRequest } from './approval-model.js';
import { consumeExtensionUi, createExtensionUiState } from './extension-ui-model.js';
import { safeFallbackFailure } from './model-fallback.js';

// Only use the server's activity projection, never raw tool arguments or results.
function toolFacts(activity) {
  if (activity?.kind !== 'tool') return undefined;
  const { fileName, command, requestedRange, lineRange, diffStat, hitCount, fileCount } = activity;
  return summaryOf({ fileName, command, requestedRange, lineRange, diffStat, hitCount, fileCount });
}

const same = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
// Retained timeline cards can outlive a branch. Their text stays readable,
// but a task projection may only reuse plans observed on its current branch.
const planOrigins = new WeakMap();
function rememberPlan(record, plan) {
  planOrigins.set(plan, { record, branchEpoch: record.branchEpoch, owner: record.owner && { ...record.owner } });
}
export function isRuntimePlanCurrent(record, plan) {
  const origin = planOrigins.get(plan);
  return Boolean(origin && origin.record === record && origin.branchEpoch === record.branchEpoch
    && (origin.owner === record.owner || same(origin.owner, record.owner)));
}
function stableIdentity(item, owner) {
  const conversationId = item?.conversationId || owner?.conversationId;
  const itemWs = item?.workspace;
  if (itemWs && owner) {
    if (itemWs.projectId && owner.projectId && itemWs.projectId !== owner.projectId) return null;
    if (itemWs.workspaceId && owner.workspaceId && itemWs.workspaceId !== owner.workspaceId) return null;
    if (itemWs.workspaceEpoch && owner.workspaceEpoch && itemWs.workspaceEpoch !== owner.workspaceEpoch) return null;
  }
  const projectId = itemWs?.projectId || owner?.projectId;
  const workspaceId = itemWs?.workspaceId || owner?.workspaceId;
  const workspaceEpoch = itemWs?.workspaceEpoch || owner?.workspaceEpoch;
  if (item?.nativeSessionId && owner?.sessionId && item.nativeSessionId !== owner.sessionId) {
    return null; // 身份冲突
  }
  const nativeSessionId = item?.nativeSessionId || owner?.sessionId || null;
  return { conversationId, projectId, workspaceId, workspaceEpoch, nativeSessionId };
}
function isSameIdentity(prior, nextItem) {
  if (!prior || !nextItem) return false;
  const id1 = stableIdentity(prior.item, prior.owner);
  const id2 = stableIdentity(nextItem, nextItem.owner);
  if (!id1 || !id2) return false;
  if (id1.conversationId !== id2.conversationId) return false;
  if (id1.projectId !== id2.projectId || id1.workspaceId !== id2.workspaceId || id1.workspaceEpoch !== id2.workspaceEpoch) return false;
  if (id1.nativeSessionId && id1.nativeSessionId === id2.nativeSessionId) return true;
  if (!id1.nativeSessionId && id2.nativeSessionId) return true;
  if (!id1.nativeSessionId && !id2.nativeSessionId) return true;
  return false;
}
// A startup gap can precede any transcript, including older empty sessions.
export function hasRuntimeStartupGap(record) {
  return record.truncated && (record.item.provisional === true
    || (record.item.hasHistory === false && !record.text && !record.timeline.length));
}

// A start frame can precede its Registry snapshot. The snapshot can also keep
// a reservation after the end frame, while Pi's idle state is being checked.
export function isRuntimeCompacting(record) {
  return record?.compacting === true || record?.item?.compacting === true;
}

export function runtimeCompactionId(record) {
  if (record?.compacting && record.compactionId) return record.compactionId;
  return record?.item?.compactionId;
}

export function createRuntimeStore({ limit = 1024 * 1024, onApprovalsReconciled = null } = {}) {
  let backend = null, backendEpoch = 0, resources = null, resourceReadSequence = 0, approvalExpiredObserver = null; const records = new Map();
  const discardedDrafts = new Set();
  // A successful approval response does not advance the event cursor.
  // A delayed read can still include that request alongside newer events.
  const answeredApprovals = new WeakMap();
  const approvalReadCursor = new WeakMap();

  function wasAnswered(record, request, sequence = null) {
    const answered = answeredApprovals.get(record);
    const previous = answered?.get(request.id);
    if (!previous || previous.deadline !== (request.approvalDeadline ?? null)) return false;
    // Only an explicit later request proves reuse of a deadline-less ID.
    if (sequence === null || sequence <= previous.cursor) return true;
    answered.delete(request.id);
    return false;
  }

  /* Backend replacement removes old rows from the visible registry, but keep a
   * bounded-in-memory handoff until the new registry proves the same stable
   * conversation. This lets a delayed ready row inherit draft/history without
   * exposing old sessions while the replacement snapshot is empty. */
  let detachedRecords = null;
  const executionWitnesses = new WeakMap();
  const contentIndices = new WeakMap();
  // Native start/end events can still bind a steer when P5 coverage is partial.
  const subsequentRunInputs = new WeakSet();
  const echoedInputs = new WeakSet();
  let rejectObserver = null;
  const reject = (reason, extra = {}) => { try { rejectObserver?.(reason, extra); } catch { /* observation only */ } };
  const bound = text => {
    if (text.length * 3 <= limit) return text;
    const bytes = new TextEncoder().encode(text);
    if (bytes.length <= limit) return text;
    return new TextDecoder().decode(bytes.slice(-limit)).replace(/^�+/, '');
  };

  /* ---------- 有界执行时间线 ----------
   *
   * 为什么放在 store 里：owner / eventSequence / generation 的校验只在这里做。
   * 时间线如果由视图自己从 DOM 或工具计数重建，就绕过了这些校验，也无法证明
   * 计划、思考、工具、正文的真实先后。store 只保留可展示的最小 block，
   * 工具 args / result 正文仍不进入。
   */
  function fresh(item, baseRevision = 0) {
    return {
      item, owner: item.owner, cursor: 0, text: '', tools: [], plan: null, planCalls: new Map(),
      draft: '', draftRevision: baseRevision, approvals: [], approvalTimers: new Map(), truncated: false,
      extensionUi: null, extensionBridgeRun: null,
      timeline: [], timelineSeq: 0, timelineChars: 0, timelineTruncated: false,
      userIndexSeq: 0, pendingEdit: null, needsNativeHistory: item.hasHistory === true,
      executionRevision: 0, recoveredExecution: null,
      executionLive: { frame: null, input: null, echo: null, responseSequence: null },
      /* Pi 的回合边界：`agent_settled` 在整个 session 级 run 结束时发出（自动
       * 重试、压缩、steering/follow-up 都在它之前跑完）。下一次 `agent_start`
       * 若发生在 settled 之后，才是真正的新用户任务；运行中追加消息不会发
       * 新的 agent_start。不要用「看到一条 user 消息」当新回合判据。 */
      settled: true, retry: null, compacting: false, compactionId: null, compactionSequence: 0,
      compactionRevision: 0, compactionResult: null,
      generationFailure: null, generationInputId: null, activePromptId: null,
      // Presentation only: a running snapshot may precede the first Pi frame.
      waitingForOutput: item.activity === 'running',
      runReceivedInput: false,
      turnAttemptSeq: 0,
      activeTurnInput: null,
      turnStates: new WeakMap(),
      branchEpoch: Number.isSafeInteger(item?.execution?.branchEpoch) ? item.execution.branchEpoch : 0,
      /* Display-only observation time. It is never used as P5 run evidence;
       * the native fallback uses it to label a settled turn's wall clock. */
      settledAt: null,
      backendHandoff: false,
      /* 真实思考状态：仅由 Pi 协议事件 thinking_start / thinking_delta 点亮，
       * 思考结束、正文生成、工具调用、审批等待、停止、出错或回合结束时立即归零。 */
      thinkingActive: false,
      assistant: null, planBlock: null, thinkingBlock: null,
    };
  }

  function recomputeTimelineChars(r) {
    r.timelineChars = r.timeline.reduce((sum, block) => sum + blockChars(block), 0);
  }

  function trimTimeline(r, keep) {
    if (r.timeline.length <= MAX_BLOCKS && r.timelineChars <= MAX_TIMELINE_CHARS) return;
    const current = r.assistant;
    const protectedBlocks = new Set([keep, r.planBlock, r.thinkingBlock, current?.text, current?.thinking, current?.tools]);
    // Older segments of the same streaming reply count toward the window too.
    // Keep only the open tails and drop evicted references from reconciliation.
    while (r.timeline.length > MAX_BLOCKS || r.timelineChars > MAX_TIMELINE_CHARS) {
      let index = -1;
      for (let i = 0; i < r.timeline.length; i++) {
        if (!protectedBlocks.has(r.timeline[i])) { index = i; break; }
      }
      if (index < 0) break;
      const [removed] = r.timeline.splice(index, 1);
      if (current) {
        const parts = removed.kind === 'assistant' ? current.texts : removed.kind === 'thinking'
          ? current.thinkings : removed.kind === 'tools' ? current.toolGroups : null;
        const at = parts?.indexOf(removed) ?? -1;
        if (at >= 0) parts.splice(at, 1);
      }
      r.timelineChars -= blockChars(removed);
      r.timelineTruncated = true;
    }
    if (r.timelineChars > MAX_TIMELINE_CHARS) r.timelineTruncated = true;
  }

  function branchEpochOf(r, frame = null) {
    if (Number.isSafeInteger(frame?.execution?.branchEpoch)) return frame.execution.branchEpoch;
    if (Number.isSafeInteger(r?.item?.execution?.branchEpoch)) return r.item.execution.branchEpoch;
    return Number.isSafeInteger(r?.branchEpoch) ? r.branchEpoch : 0;
  }

  // Pi may drop generation ownership after steer. An anonymous Stop then
  // needs the preceding bridge handshake on this exact attempt, not just a
  // matching conversation or a stale 'stopping' snapshot.
  const pendingStops = new WeakSet();

  function observeStop(r, event, gap) {
    const attempt = r.activeTurnInput && r.turnStates.get(r.activeTurnInput);
    if (!attempt || attempt.settled || attempt.branchEpoch !== r.branchEpoch || gap) return false;
    if (event.type === 'stop_state' && event.state === 'stopping' && event.pending === true) {
      pendingStops.add(attempt);
      return false;
    }
    const terminal = event.type === 'execution_stop'
      || event.type === 'stop_state' && event.state === 'stopped' && event.pending === false
      || event.type === 'agent_settled' && event.aborted === true;
    if (!terminal) return false;
    const request = r.activePromptId || r.generationInputId;
    return event.generationRequestId ? event.generationRequestId === request : pendingStops.has(attempt);
  }

  function beginTurnAttempt(r, block, branchEpoch) {
    if (!r || !block || block.kind !== 'user') return;
    r.activeTurnInput = block;
    r.runReceivedInput = true;
    r.turnStates.set(block, { attemptId: ++r.turnAttemptSeq, branchEpoch, settled: false });
  }

  function latestTurnInput(r) {
    if (!r || !Array.isArray(r.timeline)) return null;
    for (let index = r.timeline.length - 1; index >= 0; index--) {
      const block = r.timeline[index];
      if (block?.kind === 'user' && !subsequentRunInputs.has(block)) return block;
    }
    return null;
  }

  const blankText = value => typeof value === 'string' && !/\S/.test(value);

  // An empty message_end alone may still be followed by tools or a retry.
  // Only the same live prompt's successful, output-free settlement can explain
  // why its user row has no reply. Never infer this from a gap or old history.
  function rememberEmptyReply(r, event) {
    const result = event.generationResult, id = result?.requestId;
    const input = r.activeTurnInput, attempt = input && r.turnStates.get(input);
    if (id && event.aborted === false && result.outcome === 'success' && result.hasVisibleOutput === false
      && id === event.generationRequestId && id === r.activePromptId && id === r.generationInputId
      && id === r.assistant?.emptyRequestId && !r.settled
      && attempt && !attempt.settled && attempt.branchEpoch === r.branchEpoch && !pendingStops.has(attempt)) {
      // Deltas may already have created display rows. Only drop a wholly
      // blank suffix of this input, never its raw stream or a prior answer.
      const index = r.timeline.lastIndexOf(input);
      if (index < 0) return;
      const reply = r.timeline.slice(index + 1);
      if (!reply.every(block => block.kind === 'assistant' && blankText(block.text))) return;
      if (reply.length) {
        r.timeline.splice(index + 1);
        for (const block of reply) r.timelineChars -= blockChars(block);
        resetAssistant(r);
      }
      attempt.emptyReply = true;
    }
  }

  function settleActiveTurn(r, branchEpoch, stopped) {
    if (!r) return;
    let target = r.activeTurnInput;
    if (target && !r.timeline.includes(target)) target = null;
    if (!target) {
      const latest = latestTurnInput(r);
      const state = latest ? r.turnStates.get(latest) : null;
      if (latest && (!state || state.settled === false)) target = latest;
    }
    if (target) {
      const existing = r.turnStates.get(target);
      r.turnStates.set(target, {
        attemptId: existing ? existing.attemptId : ++r.turnAttemptSeq,
        branchEpoch,
        settled: true,
        ...(stopped && target === r.activeTurnInput && existing?.branchEpoch === branchEpoch && !existing.settled
          ? { stopped: true } : {}),
        ...(existing?.emptyReply && existing.branchEpoch === branchEpoch ? { emptyReply: true } : {}),
        ...(existing?.branchEpoch === branchEpoch && existing.failure ? { failure: existing.failure } : {}),
      });
    }
    r.activeTurnInput = null;
  }

  function sameExecutionMetadata(a, b) {
    return Number.isSafeInteger(a?.branchEpoch) && a.branchEpoch === b?.branchEpoch
      && Number.isSafeInteger(a.startSequence) && a.startSequence === b.startSequence;
  }

  function witness(r, value, initialInput = false) {
    const { frame, input, responseSequence } = r.executionLive;
    if (!frame) return;
    if (initialInput) r.executionLive.input = value;
    const inputSequence = initialInput ? frame.sequence : executionWitnesses.get(input)?.inputSequence;
    if (inputSequence == null) return;
    executionWitnesses.set(value, { ...frame, inputSequence, responseSequence });
    if (value.kind === 'user') r.executionLive.echo = value;
  }

  function observeExecutionFrame(r, frame, previousCursor) {
    const live = r.executionLive;
    const meta = frame.execution;
    const verified = sameExecutionMetadata(meta, r.item.execution)
      && Number.isSafeInteger(frame.eventSequence) && frame.eventSequence > meta.startSequence;
    if (live.input && (!verified || frame.eventSequence > previousCursor + 1
        || !sameExecutionMetadata(executionWitnesses.get(live.input), meta))) {
      executionWitnesses.delete(live.input);
      live.input = null;
      live.echo = null;
      live.responseSequence = null;
    }
    live.frame = verified ? { branchEpoch: meta.branchEpoch, startSequence: meta.startSequence,
      sequence: frame.eventSequence } : null;
    if (frame.event.type !== 'message_update') r.executionRevision++;
  }

  function appendBlock(r, block, keep = true) {
    witness(r, block, block.kind === 'user' && !r.executionLive.input);
    if (!Number.isFinite(block.at)) block.at = Date.now();
    block.id = 'b' + (++r.timelineSeq);
    r.timeline.push(block);
    r.timelineChars += blockChars(block);
    trimTimeline(r, keep ? block : null);
    return block;
  }

  function setTimelineText(r, block, text, max) {
    const before = blockChars(block);
    const bounded = block.kind === 'user' ? boundUserText(text) : boundText(text, max);
    block.text = bounded.text;
    block.at = Date.now();
    block.truncated = block.truncated || bounded.truncated;
    r.timelineChars += blockChars(block) - before;
    trimTimeline(r, block);
  }

  function reconcileExecutionInput(r, message) {
    const { echo, frame } = r.executionLive;
    r.executionLive.echo = null;
    if (!frame || !echo || !r.timeline.includes(echo)) return;
    const proof = executionWitnesses.get(echo);
    if (!sameExecutionMetadata(proof, frame)) return;
    proof.contentSequence = frame.sequence;
    setTimelineText(r, echo, contentText(message.content), MAX_USER_TEXT);
    const imageRefs = messageImageReferences(message.imageRefs);
    echo.hasImages = imageRefs.length > 0 || Array.isArray(message.content) && message.content.some(part => part?.type === 'image');
    if (imageRefs.length) echo.imageRefs = imageRefs;
    else if (!echo.hasImages) delete echo.imageRefs;
  }

  function ensureAssistant(r) {
    if (!r.assistant) {
      r.assistant = { text: null, thinking: null, thinkingPart: null, tools: null, tail: null, texts: [], thinkings: [], toolGroups: [] };
    }
    return r.assistant;
  }

  function resetAssistant(r) {
    r.assistant = null;
  }

  /* 实时 delta 的顺序就是 Pi 推送的真实顺序。`tail` 记录这条 assistant 消息
   * 最近写过的 block：正文/思考/工具交错出现时，各自另起一个新 block，而不是
   * 追加到更早的同类 block 上（那会把后来的正文挪到工具前面）。 */
  function assistantTextBlock(r, index) {
    const assistant = ensureAssistant(r);
    if (assistant.text && assistant.tail === assistant.text) return assistant.text;
    const block = { kind: 'assistant', text: '', state: 'streaming', truncated: false };
    if (Number.isSafeInteger(index)) contentIndices.set(block, index);
    assistant.text = block;
    assistant.texts.push(block);
    assistant.tail = block;
    appendBlock(r, block);
    return block;
  }

  /* Indexed Thinking can resume after a text or tool part. Keep the original
   * segment for legacy unindexed continuations, which may arrive late. */
  function assistantThinkingBlock(r, index) {
    const assistant = ensureAssistant(r);
    if (!assistant.thinking || (index !== null && assistant.tail !== assistant.thinking
        && index !== assistant.thinkingPart?.index)) {
      if (assistant.thinking?.state === 'streaming') assistant.thinking.state = 'returned';
      const block = { kind: 'thinking', text: '', state: 'streaming', truncated: false };
      if (index !== null) contentIndices.set(block, index);
      assistant.thinking = block;
      assistant.thinkingPart = null;
      assistant.thinkings.push(block);
      r.thinkingBlock = block;
      appendBlock(r, block);
    }
    assistant.tail = assistant.thinking;
    return assistant.thinking;
  }

  function assistantToolGroup(r) {
    const assistant = ensureAssistant(r);
    if (!assistant.tools || assistant.tail !== assistant.tools) {
      const block = { kind: 'tools', tools: [], truncated: false };
      assistant.tools = block;
      assistant.toolGroups.push(block);
      appendBlock(r, block);
    }
    assistant.tail = assistant.tools;
    return assistant.tools;
  }

  /* message_end 的 content 是这条 assistant 消息的权威全文。流式期间可能
   * 已经创建了部分 block；这里按 content 的真实顺序补齐缺失段，并复用已有
   * 节点覆盖权威文本。已有节点不移动（保留真实到达位置与展开状态），缺失
   * 节点按 content 顺序依次接在前一段之后（前一段可能是本轮刚补建的节点），
   * 只有第一段缺前驱时才向前找最近的已有段。工具 block 的位置只由
   * tool_execution_* 事件决定，message_end 不创建也不移动工具节点。 */
  function contentBlock(kind) {
    return { kind, text: '', state: 'streaming', truncated: false };
  }

  function insertBlockAt(r, block, anchor, afterAnchor = false) {
    witness(r, block);
    block.id = 'b' + (++r.timelineSeq);
    const index = anchor ? r.timeline.indexOf(anchor) : -1;
    if (index >= 0) r.timeline.splice(index + (afterAnchor ? 1 : 0), 0, block);
    else r.timeline.push(block);
  }

  function reconcileAssistantContent(r, assistant, content, textState, thinkingState) {
    // The display window can be larger than the P5 part index budget. Read
    // one extra segment to distinguish a full window from a clipped one.
    const segments = contentSegments(content, MAX_BLOCKS + 1);
    const clipped = segments.length > MAX_BLOCKS;
    if (clipped) {
      segments.shift();
      r.timelineTruncated = true;
    }
    const existing = { assistant: assistant.texts, thinking: assistant.thinkings };
    const used = new Set();
    const plans = segments.map(segment => {
      // Match the source part even when older blocks were evicted. Legacy
      // deltas without indices still reuse their nodes in arrival order.
      const found = existing[segment.kind].find(candidate => {
        if (used.has(candidate)) return false;
        const index = contentIndices.get(candidate);
        return index === undefined || index >= segment.index && index <= segment.endIndex;
      });
      const block = found || contentBlock(segment.kind);
      used.add(block);
      contentIndices.set(block, segment.index);
      return { segment, block, created: !found };
    });

    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      const limit = plan.segment.kind === 'thinking' ? MAX_THINKING_TEXT : MAX_BLOCK_TEXT;
      const bounded = boundText(plan.segment.text, limit);
      plan.block.text = bounded.text;
      plan.block.truncated = bounded.truncated;
      plan.block.at = Date.now();
      if (!plan.created) continue;
      /* 链式锚点：每一段接在前一段之后。前一段要么是已有节点，要么是上一轮
       * 刚插入、已经在 timeline 里的节点；这样连续补建多段时顺序不会倒置。
       * 若改用「最近的已有前驱」或「后面的已有节点」当锚点，多段会堆在同一
       * 锚点一侧（思考一 → 思考二 → 正文一）。 */
      const previous = plans[i - 1]?.block;
      if (previous) {
        insertBlockAt(r, plan.block, previous, true);
        continue;
      }
      const next = plans.slice(i + 1).find(candidate => !candidate.created && r.timeline.includes(candidate.block));
      insertBlockAt(r, plan.block, next ? next.block : null, false);
    }

    /* 权威 content 覆盖了某类内容时，该类型的多余流式残片必须移除，避免
     * 同一段正文/思考显示两次；权威 content 完全没有该类型时保留流式输出
     * （中断或空正文场景下，已经真实出现过的内容不能凭空消失）。 */
    for (const kind of ['assistant', 'thinking']) {
      if (!clipped && !plans.some(plan => plan.segment.kind === kind)) {
        for (const block of existing[kind]) used.add(block);
        continue;
      }
      for (const block of existing[kind]) {
        if (used.has(block)) continue;
        removeBlock(r, block);
      }
    }

    assistant.texts = r.timeline.filter(block => block.kind === 'assistant' && used.has(block));
    assistant.thinkings = r.timeline.filter(block => block.kind === 'thinking' && used.has(block));
    assistant.text = assistant.texts.at(-1) || null;
    assistant.thinking = assistant.thinkings.at(-1) || null;
    r.thinkingBlock = assistant.thinking;
    if (plans.length) assistant.tail = plans.at(-1).block;
    // Apply the budget once after all replacements. Trimming against both
    // stale drafts and new text could evict a node still needed by a later part.
    recomputeTimelineChars(r);
    trimTimeline(r, assistant.tail);
    for (const block of assistant.texts) block.state = textState;
    for (const block of assistant.thinkings) block.state = thinkingState;
  }

  function findTimelineTool(r, event) {
    for (let i = r.timeline.length - 1; i >= 0; i--) {
      const block = r.timeline[i];
      if (block.kind !== 'tools') continue;
      const tool = block.tools.findLast(item => item.id === event.toolCallId);
      if (!tool) continue;
      if (!['running', 'waiting'].includes(tool.state) || event.toolName != null && tool.name !== event.toolName) return null;
      return { tool, block };
    }
    return null;
  }

  function interruptOpenBlocks(r) {
    for (const tool of r.tools) if (['running', 'waiting'].includes(tool.state)) tool.state = 'interrupted';
    for (const block of r.timeline) {
      if (block.state === 'streaming') block.state = 'interrupted';
      if (block.kind !== 'tools') continue;
      for (const tool of block.tools) {
        if (!['running', 'waiting'].includes(tool.state)) continue;
        tool.state = 'interrupted';
        tool.waiting = false;
      }
    }
  }

  function setPlanBlock(r, block, plan) {
    if (!block) return;
    const before = blockChars(block);
    block.plan = plan;
    r.timelineChars += blockChars(block) - before;
    trimTimeline(r, block);
  }

  function removeBlock(r, block) {
    const index = r.timeline.indexOf(block);
    if (index < 0) return;
    r.timeline.splice(index, 1);
    r.timelineChars -= blockChars(block);
  }

  function applyPlanStart(r, event) {
    const callId = event.toolCallId;
    const prior = r.plan;
    const priorBlock = r.planBlock || null;
    const call = { plan: prior, block: priorBlock, createdBlock: null };
    if (callId) {
      r.planCalls.set(callId, call);
      if (r.planCalls.size > 16) r.planCalls.delete(r.planCalls.keys().next().value);
    }
    const plan = normalizePlan(event.plan);
    if (!plan) return;
    rememberPlan(r, plan);
    if (!r.planBlock) {
      const block = appendBlock(r, { kind: 'plan', plan });
      if (r.assistant) r.assistant.tail = block;
      r.planBlock = block;
      call.createdBlock = block;
    } else {
      setPlanBlock(r, r.planBlock, plan);
    }
    r.plan = plan;
  }

  function applyPlanEnd(r, event) {
    const callId = event.toolCallId;
    const call = callId ? r.planCalls.get(callId) : null;
    const plan = normalizePlan(event.plan);
    if (plan) {
      rememberPlan(r, plan);
      if (!r.planBlock) r.planBlock = appendBlock(r, { kind: 'plan', plan });
      else setPlanBlock(r, r.planBlock, plan);
      r.plan = plan;
      if (callId) r.planCalls.delete(callId);
      return;
    }
    if (!call) return;
    if (callId) r.planCalls.delete(callId);
    /* 扩展明确拒绝（或没有返回有效 details）：回到本次调用前的真实状态。
     * 本次调用新建的乐观卡片必须删掉；上一张计划必须恢复。 */
    r.plan = call.plan;
    if (call.plan) {
      if (!r.planBlock) r.planBlock = appendBlock(r, { kind: 'plan', plan: call.plan });
      else setPlanBlock(r, r.planBlock, call.plan);
    } else {
      if (call.createdBlock) removeBlock(r, call.createdBlock);
      r.planBlock = null;
    }
  }

  function clearCurrentPlan(r) {
    r.plan = null; r.planCalls.clear(); r.planBlock = null;
  }

  /* ---------- 历史消息编辑：只替换目标 block 和它之后的旧 block ----------
   *
   * 提交前由调用方 beginUserEdit 捕获旧 block 引用。之后无论 HTTP 结果先到
   * 还是 message_start 先到，都只删除这些引用 —— 新 run 已经追加的 assistant/
   * 工具 block 不在集合里，不会被误删。 */
  function resetEditedTail(r, oldBlocks) {
    const oldToolIds = new Set();
    for (const block of oldBlocks) {
      if (block.kind === 'tools') for (const tool of block.tools || []) oldToolIds.add(String(tool.id));
    }
    if (oldToolIds.size) r.tools = r.tools.filter(tool => !oldToolIds.has(String(tool.id)));
    const assistantBlocks = r.assistant
      ? [r.assistant.text, r.assistant.thinking, r.assistant.tools,
        ...(r.assistant.texts || []), ...(r.assistant.thinkings || []), ...(r.assistant.toolGroups || [])].filter(Boolean)
      : [];
    if (!r.assistant || assistantBlocks.every(block => oldBlocks.has(block))) resetAssistant(r);
    else if (r.assistant.tail && oldBlocks.has(r.assistant.tail)) r.assistant.tail = null;
    if (r.planBlock && oldBlocks.has(r.planBlock)) { r.planBlock = null; r.plan = null; }
    if (r.thinkingBlock && oldBlocks.has(r.thinkingBlock)) r.thinkingBlock = null;
    for (const [callId, call] of [...r.planCalls]) {
      if (call.block && oldBlocks.has(call.block)) r.planCalls.delete(callId);
    }
    for (const block of oldBlocks) {
      r.turnStates.delete(block);
      subsequentRunInputs.delete(block);
    }
    if (r.activeTurnInput && oldBlocks.has(r.activeTurnInput)) r.activeTurnInput = null;
    r.settled = false;
    r.settledAt = null;
  }

  function applyUserEditInternal(r, pending, text, entryId, hasImages = pending?.target?.hasImages === true) {
    if (!pending?.target || !r.timeline.includes(pending.target)) return false;
    const bounded = boundUserText(String(text ?? ''));
    if (!bounded.text && !hasImages) return false;
    if (!pending.eventApplied) executionWitnesses.delete(pending.target);
    pending.target.text = bounded.text;
    if (hasImages) pending.target.hasImages = true;
    pending.target.truncated = pending.target.truncated || bounded.truncated;
    if (typeof entryId === 'string' && entryId) pending.target.messageId = entryId;
    for (const block of pending.oldBlocks) {
      const index = r.timeline.indexOf(block);
      if (index >= 0) r.timeline.splice(index, 1);
    }
    resetEditedTail(r, pending.oldBlocks);
    // Editing a prior supplemental/steer user message starts an independent new
    // turn at this target; clear its old supplemental mark and stale recovered cut.
    subsequentRunInputs.delete(pending.target);
    r.recoveredExecution = null;
    const epoch = branchEpochOf(r);
    const existing = r.turnStates.get(pending.target);
    if (!pending.applied && !pending.eventApplied || !existing || existing.settled !== false || r.activeTurnInput !== pending.target) {
      beginTurnAttempt(r, pending.target, epoch);
    } else if (existing.branchEpoch !== epoch) {
      r.turnStates.set(pending.target, { ...existing, branchEpoch: epoch, settled: false });
    }
    // A replacement prunes native user entries, including any fallback echo
    // with no visible block. Only the first acknowledgment resets the index.
    if (!pending.applied) r.userIndexSeq = pending.userIndex + 1;
    r.text = bounded.text;
    recomputeTimelineChars(r);
    pending.applied = true;
    return true;
  }

  function beginUserEdit(id, expectedOwner, userIndex) {
    const r = records.get(id);
    if (!r || r.needsNativeHistory || !same(r.owner, expectedOwner) || !Number.isInteger(userIndex)) return null;
    const target = r.timeline.find(block => block.kind === 'user' && block.userIndex === userIndex);
    if (!target) return null;
    const index = r.timeline.indexOf(target);
    const pending = { userIndex, target, oldBlocks: new Set(r.timeline.slice(index + 1)), applied: false, eventApplied: false };
    r.pendingEdit = pending;
    return pending;
  }

  function applyUserEdit(id, expectedOwner, pending, { text, entryId } = {}) {
    const r = records.get(id);
    if (!r || !same(r.owner, expectedOwner) || r.pendingEdit !== pending) return false;
    return applyUserEditInternal(r, pending, text, entryId);
  }

  function cancelUserEdit(id, expectedOwner, pending) {
    const r = records.get(id);
    if (!r || !same(r.owner, expectedOwner) || r.pendingEdit !== pending) return false;
    r.pendingEdit = null;
    return true;
  }

  function clearCompaction(record) {
    record.compacting = false;
    record.compactionId = null;
    record.compactionSequence = 0;
  }

  function clearTransientActivity(record) {
    record.queueCount = null;
    if (record.activeTurnInput) pendingStops.delete(record.turnStates.get(record.activeTurnInput));
    record.waitingForOutput = false;
    record.thinkingActive = false;
    record.retry = null;
    // A history refresh, event gap or turn settlement is not a readback of a
    // specific compaction. Legacy frames have no request id to reconcile.
    if (!record.compactionId) clearCompaction(record);
  }

  function clearOperationResults(record) {
    record.executionLive.submissionId = null;
    record.generationInputId = null;
    record.generationFailure = null;
    record.compactionResult = null;
  }

  function compactionResult(event) {
    if (event.aborted === true) return { code: 'cancelled' };
    if (['too_small', 'already_compacted'].includes(event.compactionCode)) return { code: event.compactionCode };
    if (event.errorMessage || event.success === false) {
      return { code: 'failed', failure: event.failure ? safeFallbackFailure(event.failure) : null };
    }
    return { code: event.success === true ? 'completed' : 'unknown' };
  }

  // Annotate the next observed input only. Neither the summary nor a synthetic
  // message belongs in Pi history, replay indices or execution witnesses.
  const pendingBoundaries = new WeakMap();
  const compactedInputs = new WeakSet();
  function observeCompaction(record, event) {
    const response = event.type === 'response' && event.command === 'compact';
    const covered = record.item.eventSequence >= record.cursor;
    if (event.type === 'compaction_start') {
      if (covered) return;
      if (!isRuntimeCompacting(record) || event.compactionId !== runtimeCompactionId(record)) record.compactionRevision++;
      record.compacting = true;
      record.compactionId = event.compactionId || null;
      record.compactionSequence = record.cursor;
      record.compactionResult = null;
    } else if (event.type === 'compaction_end' || response) {
      const incoming = event.compactionId || (response && event.id);
      const active = runtimeCompactionId(record);
      if ((incoming && active && incoming !== active) || (covered && !active)) return;
      // Only legacy frames lack the request-bound snapshot. An end result
      // with an id may still be awaiting the Registry's native-state check.
      if (!record.compactionId) clearCompaction(record);
      if ((response || event.reason === 'manual') && (!record.compactionResult || record.compactionResult.code === 'unknown')) {
        record.compactionResult = compactionResult(event);
        if (record.compactionResult.code === 'completed' && (active ? incoming === active : !incoming) && !record.activeTurnInput) {
          pendingBoundaries.set(record, { runtime: record.owner?.runtimeId, generation: record.owner?.runtimeGeneration,
            branch: record.branchEpoch, after: record.timeline.at(-1) });
        }
      }
    } else if (!record.compactionId && ['agent_start', 'execution_branch', 'stop_state'].includes(event.type)) {
      clearCompaction(record);
    }
  }

  function rememberFailure(r, event) {
    const result = event.generationResult;
    if (event.aborted || result?.outcome !== 'failed') return;
    const preflight = event.type === 'response';
    if (preflight && (event.success !== false || !event.id || event.id !== result.requestId)) return;
    // A repeated terminal frame must not replace the settled turn's reason
    // or retire its one permitted manual retry. Legacy frames may omit IDs.
    if (!preflight && r.settled && !r.activeTurnInput) return;
    if (event.generationRequestId && event.generationRequestId !== result.requestId) return;
    if (r.generationInputId && r.generationInputId !== result.requestId) return;
    const failure = safeFallbackFailure(result.failure);
    if (failure.class === 'user_cancelled') return;
    const input = r.activeTurnInput;
    // A failed prompt can have no user echo at all. Only bind the projected
    // cause to a positively identified live attempt, never to the latest row.
    // Keep replay authority separate; history and later attempts cannot gain it.
    const attempt = input && r.turnStates.get(input);
    // P5 also permits submission → untagged user echo → agent_start. That
    // verified execution scope may explain the failure, never grant a replay.
    const live = r.executionLive;
    const submissionId = live.frame && live.input === input && live.submissionId;
    const matched = !preflight && result.requestId && (r.generationInputId || submissionId) === result.requestId
      && attempt && !attempt.settled && attempt.branchEpoch === r.branchEpoch && r.timeline.includes(input);
    if (matched) attempt.failure = failure;
    r.waitingForOutput = false;
    // Only a complete plain-text echo from this very request may be resent.
    // No guessing from a previous user row when preflight had no echo.
    const retryable = failure.retryable && failure.source === 'pi-assistant' && result.hasVisibleOutput === false
      && matched && r.generationInputId === result.requestId && input === r.timeline.at(-1) && !input.truncated && !input.hasImages && !input.imageRefs?.length
      && input.text.trim() && !input.text.trimStart().startsWith('/') && !input.text.includes('<pi-file ')
      && !input.text.includes('【附件】');
    r.generationFailure = { ...failure, preflight, preflightId: preflight ? event.id : null,
      attemptId: matched ? attempt.attemptId : null,
      retryInput: retryable ? input : null };
  }

  function finishRun(r, confirmed = false, stopped = false) {
    const active = (confirmed && r.settledAt === null) || !r.settled || r.activeTurnInput || r.executionLive.input
      || r.timeline.some(block => block.state === 'streaming')
      || r.tools.some(tool => tool.state === 'running' || tool.state === 'waiting');
    clearApprovalTimers(r);
    r.approvals = [];
    clearTransientActivity(r);
    interruptOpenBlocks(r);
    if (active) {
      settleActiveTurn(r, r.branchEpoch, stopped);
      r.settledAt = Date.now();
    }
    r.settled = true;
    r.activePromptId = null;
    r.generationInputId = null;
    r.executionLive = { frame: null, input: null, echo: null, responseSequence: null };
  }

  function discardProjectDraft(id) {
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/.test(id) || discardedDrafts.has(id)) return false;
    const record = records.get(id);
    if (record) clearApprovalTimers(record);
    discardedDrafts.add(id);
    records.delete(id);
    return true;
  }
  function seed(snapshot) {
    if (!snapshot || snapshot.ok === false || typeof snapshot.backendInstance !== 'string' || !Array.isArray(snapshot.items)) return false;
    const sequence = snapshot._runtimeReadSequence;
    if (Number.isInteger(sequence)) {
      if (sequence < resourceReadSequence) { reject('stale_snapshot'); return false; }
      resourceReadSequence = sequence;
    }
    const backendChanged = snapshot.backendInstance !== backend;
    const previousOwners = backendChanged
      ? new Map([...records.values()].map(record => [record.item?.conversationId, record.owner])) : null;
    if (backendChanged) {
      detachedRecords = new Map([...records.values()].map(record => [record.item?.conversationId, record]));
      for (const record of records.values()) {
        clearApprovalTimers(record);
        record.extensionUi = null;
        record.extensionBridgeRun = null;
        answeredApprovals.delete(record);
        record.backendHandoff = true;
        /* 旧 backend 的 owner 不能再用于 send/stop。保留 item、timeline 和
         * draft 供恢复提示使用，直到新快照重新绑定权威 owner。 */
        record.owner = null;
      }
      /* A new backend snapshot is authoritative for the set of conversations.
       * Keep detached records only as recovery candidates for rows present in
       * this snapshot. An empty snapshot must not expose old conversations. */
      records.clear();
      discardedDrafts.clear();
      resources = null;
      backend = snapshot.backendInstance;
      backendEpoch++;
    }
    // Only complete authoritative snapshots update occupancy. SSE items cannot
    // prove that cleanup finished, or account for the classic external child.
    if (['liveCount', 'totalCount'].every(k => Number.isInteger(snapshot[k]) && snapshot[k] >= 0)) {
      resources = { liveCount: snapshot.liveCount, totalCount: snapshot.totalCount };
      if (Array.isArray(snapshot.discardedDrafts)) for (const id of snapshot.discardedDrafts) discardProjectDraft(id);
    }
    for (const rawItem of snapshot.items || []) {
      if (discardedDrafts.has(rawItem?.conversationId)) continue;
      /* 快照 / runtime_state 都可能迟到。标题按持久修订号裁决：旧数据里的
       * 标题不会覆盖已经采纳的新标题（同一修订才允许被刷新）。 */
      const effective = resolveTitleSnapshot(titleKey('runtime', rawItem?.conversationId), {
        title: rawItem?.title,
        source: rawItem?.titleSource,
        revision: rawItem?.titleRevision,
      });
      const item = effective && effective.title
        ? {
          ...rawItem,
          title: effective.title,
          titleSource: effective.source || rawItem.titleSource,
          titleRevision: effective.revision,
        }
        : rawItem;
      const prior = records.get(item.conversationId);
      if (!backendChanged && prior && Number.isInteger(item.revision) && item.revision < (prior.item.revision || 0)) { reject('stale_revision'); continue; }
      const detached = !prior && detachedRecords?.get(item.conversationId);
      const priorRecord = prior || detached || null;
      if (detachedRecords) detachedRecords.delete(item.conversationId);
      if (detached) records.set(item.conversationId, priorRecord);
      // 两次没有 owner 的快照仍是同一条关闭记录；只读资源预检不能换掉它。
      /* During a backend handoff the detached record's owner has already been
       * nulled above. Comparing that null with the dormant snapshot would make
       * the first replacement row look unchanged and leak its old cursor,
       * approvals, and execution state. Force the handoff path once, then use
       * the new owner normally on later snapshots. */
      const ownerUnchanged = priorRecord && !backendChanged && (priorRecord.owner === item.owner || same(priorRecord.owner, item.owner));
      const sameRuntime = priorRecord?.owner && item.owner && priorRecord.owner.runtimeId === item.owner.runtimeId
        && priorRecord.owner.runtimeGeneration === item.owner.runtimeGeneration;
      const identityPrior = priorRecord && (previousOwners?.has(item.conversationId) || detached)
        ? { ...priorRecord, owner: previousOwners?.get(item.conversationId) || priorRecord.owner } : priorRecord;
      const sameIdentity = priorRecord && isSameIdentity(identityPrior, item);
      if (priorRecord && (backendChanged || !sameIdentity || !sameRuntime)) pendingBoundaries.delete(priorRecord);
      if (!ownerUnchanged && !sameRuntime) {
        /* 后端换代时同一稳定会话仍可能出现在权威快照中。保留旧时间线、
         * 草稿和审批外的视图状态，替换 owner 后从 cursor=0 重新取权威历史，
         * 避免把一次未知执行直接清成空白。 */
        const oldActive = priorRecord?.item?.activity === 'running' || priorRecord?.item?.activity === 'stopping'
          || isRuntimeCompacting(priorRecord) || priorRecord?.settled === false || priorRecord?.activeTurnInput;
        if (priorRecord && sameIdentity && (backendChanged || priorRecord.backendHandoff)) {
          priorRecord.owner = item.owner;
          priorRecord.item = item;
          priorRecord.cursor = 0;
          // Branch epochs, like event cursors, belong to one backend only.
          priorRecord.branchEpoch = branchEpochOf({ item });
          priorRecord.truncated = true;
          // Even an idle handoff drops the old execution timeline below.
          // Its retained text is a reading aid, not a recovered live window.
          priorRecord.needsNativeHistory = oldActive || priorRecord.needsNativeHistory || item.hasHistory === true;
          clearApprovalTimers(priorRecord);
          if (priorRecord.approvals.length) priorRecord.approvalInvalidated = true;
          priorRecord.approvals = [];
          priorRecord.tools = [];
          priorRecord.plan = null;
          priorRecord.planBlock = null;
          priorRecord.planCalls.clear();
          priorRecord.pendingEdit = null;
          priorRecord.recoveredExecution = null;
          interruptOpenBlocks(priorRecord);
          /* The old execution timeline belongs to the dead backend. Keep the
           * bounded text summary above as read-only context, while requiring a
           * fresh native history cut before projecting new execution blocks. */
          priorRecord.timeline = [];
          priorRecord.timelineSeq = 0;
          priorRecord.timelineChars = 0;
          priorRecord.timelineTruncated = false;
          priorRecord.assistant = null;
          priorRecord.thinkingBlock = null;
          priorRecord.userIndexSeq = 0;
          clearTransientActivity(priorRecord);
          // A replacement backend cannot confirm the prior owner's operation.
          clearCompaction(priorRecord);
          clearOperationResults(priorRecord);
          priorRecord.settled = true;
          priorRecord.activePromptId = null;
          priorRecord.activeTurnInput = null;
          priorRecord.executionLive = { frame: null, input: null, echo: null, responseSequence: null };
          priorRecord.backendHandoff = !item.owner;
          records.set(item.conversationId, priorRecord);
          onApprovalsReconciled?.(priorRecord, { snapshot: backendChanged });
          continue;
        }
        const nextRevision = priorRecord ? (sameIdentity ? priorRecord.draftRevision : (priorRecord.draftRevision || 0) + 1) : 0;
        const next = fresh(item, nextRevision);
        if (priorRecord) clearApprovalTimers(priorRecord);
        if (sameIdentity) {
          next.draft = priorRecord.draft;
          next.approvalInvalidated = Boolean(priorRecord.approvalInvalidated || priorRecord.approvals.length);
        }
        records.set(item.conversationId, next);
        // Only a newly discovered identity or backend may consume an old
        // marker. Replacing a known live owner retires its own marker.
        onApprovalsReconciled?.(next, { snapshot: backendChanged || !sameIdentity });
        continue;
      }
      if (sameRuntime && priorRecord.owner.sessionId && !item.owner.sessionId) continue;
      if (!ownerUnchanged) answeredApprovals.delete(priorRecord);
      if (!sameIdentity) {
        priorRecord.approvalInvalidated = false;
        priorRecord.draft = '';
        priorRecord.draftRevision = (priorRecord.draftRevision || 0) + 1;
      }
      const becameIdle = item.activity === 'idle' && ['running', 'stopping'].includes(priorRecord.item.activity);
      const coversStart = item.eventSequence >= priorRecord.compactionSequence;
      const startedCompaction = item.compacting && (!priorRecord.compactionId || coversStart)
        && (!isRuntimeCompacting(priorRecord) || item.compactionId !== runtimeCompactionId(priorRecord));
      const startedRun = item.activity === 'running' && priorRecord.item.activity === 'idle';
      // A crash before the first settlement can leave only the session ID in
      // the registry. Binding the resumed owner proves the file for the first
      // time, even when all startup events arrived without a gap.
      if (sameRuntime && sameIdentity && !priorRecord.owner.sessionId && item.owner.sessionId
        && priorRecord.item.nativeSessionId === item.owner.sessionId
        && priorRecord.item.hasHistory === false && item.hasHistory === true) {
        priorRecord.needsNativeHistory = true;
      }
      priorRecord.owner = item.owner;
      priorRecord.item = item;
      // Only a snapshot covering the observed start may retire its local flag.
      // Old servers omit both fields, including during preflight compaction.
      if (typeof item.compacting === 'boolean' && coversStart) clearCompaction(priorRecord);
      const branchEpoch = branchEpochOf(priorRecord);
      if (!ownerUnchanged || !sameIdentity || priorRecord.branchEpoch !== branchEpoch
        || !['ready', 'starting'].includes(item.lifecycle)) priorRecord.extensionUi = null;
      if (!sameIdentity || priorRecord.branchEpoch !== branchEpoch || item.lifecycle && item.lifecycle !== 'ready') {
        priorRecord.queueNotice = null;
        clearCompaction(priorRecord);
        clearOperationResults(priorRecord);
      } else if (startedCompaction) {
        priorRecord.compactionRevision++;
        priorRecord.compactionResult = null;
      } else if (startedRun) {
        if (priorRecord.settled) priorRecord.waitingForOutput = true;
        priorRecord.generationFailure = null;
        priorRecord.compactionResult = null;
      }
      // An idle transition ends pending retries. Repeated idle snapshots can
      // still describe threshold compaction before the first agent_start.
      if (item.activity === 'idle' && priorRecord.settled) priorRecord.waitingForOutput = false;
      if (becameIdle || !sameIdentity || priorRecord.branchEpoch !== branchEpoch || item.error || (item.lifecycle && item.lifecycle !== 'ready')) {
        clearTransientActivity(priorRecord);
      }
      priorRecord.branchEpoch = branchEpoch;
      // A snapshot may be the only evidence of a failed bridge after an SSE gap.
      if (item.lifecycle === 'error' && item.error === 'runtime_unavailable') {
        if (sameIdentity && priorRecord.approvals.length) priorRecord.approvalInvalidated = true;
        finishRun(priorRecord);
        onApprovalsReconciled?.(priorRecord);
      }
      if (item.lifecycle !== 'ready' || item.activity !== 'running') priorRecord.thinkingActive = false;
    }
    if (backendChanged) detachedRecords = null;
    return true;
  }
  function applyDetailed(frame, { fallbackInputSequence = null } = {}) {
    if (frame.type === 'runtime_draft_discarded' && frame.backendInstance === backend) {
      return discardProjectDraft(frame.conversationId) ? { ok: true } : { ok: false, reason: 'replay' };
    }
    if (frame._replay) { reject('replay'); return { ok: false, reason: 'replay' }; }
    if (frame.type === 'runtime_state' && frame.owner?.backendInstance === backend) {
      const record = records.get(frame.owner.conversationId);
      if (!record) { reject('unknown_conversation'); return { ok: false, reason: 'unknown_conversation' }; }
      if (record.owner && (record.owner.runtimeId !== frame.owner.runtimeId || record.owner.runtimeGeneration !== frame.owner.runtimeGeneration)
        && !(Number.isInteger(frame.item?.revision) && frame.item.revision > (record.item.revision || 0))) {
        reject('stale_generation');
        return { ok: false, reason: 'stale_generation' };
      }
      seed({ backendInstance: backend, items: [frame.item] }); return { ok: true };
    }
    if (frame.type === 'runtime_closed' && frame.backendInstance === backend) {
      const r = records.get(frame.conversationId);
      if (!r || !r.owner || r.owner.runtimeId !== frame.owner?.runtimeId || r.owner.runtimeGeneration !== frame.owner?.runtimeGeneration) {
        reject('closed_owner_mismatch');
        return { ok: false, reason: 'closed_owner_mismatch' };
      }
      if (r.approvals.length) r.approvalInvalidated = true;
      answeredApprovals.delete(r);
      r.item = frame.item; r.owner = null;
      r.extensionUi = null;
      r.extensionBridgeRun = null;
      clearCompaction(r);
      clearOperationResults(r);
      finishRun(r);
      return { ok: true };
    }
    if (frame.type !== 'runtime_event' || frame.owner?.backendInstance !== backend) {
      reject('backend_mismatch');
      return { ok: false, reason: 'backend_mismatch' };
    }
    const r = records.get(frame.owner.conversationId);
    if (!r || !same(r.owner, frame.owner)) {
      reject('owner_mismatch');
      return { ok: false, reason: 'owner_mismatch' };
    }
    if (frame.eventSequence <= r.cursor) {
      reject('sequence_not_advanced', { sequenceGap: 0 });
      return { ok: false, reason: 'sequence_not_advanced' };
    }
    const branchEpoch = branchEpochOf(r, frame);
    const gap = frame.eventSequence > r.cursor + 1;
    const extensionUi = frame.event.type === 'extension_ui_request' && FIRE_AND_FORGET_METHODS.includes(frame.event.method);
    if (extensionUi && (!Number.isSafeInteger(frame.eventSequence) || !Number.isSafeInteger(frame.event.bridgeRun)
      || frame.event.bridgeRun < 1 || !Number.isSafeInteger(frame.execution?.branchEpoch) || branchEpoch < r.branchEpoch
      || r.extensionBridgeRun !== null && frame.event.bridgeRun !== r.extensionBridgeRun)) {
      reject('owner_mismatch');
      return { ok: false, reason: 'owner_mismatch' };
    }
    if (gap || branchEpoch !== r.branchEpoch || frame.event.type === 'execution_branch'
      || frame.event.type === 'bridge_status' && (frame.event.state !== 'ready'
        || r.extensionBridgeRun !== null && frame.event.bridgeRun !== r.extensionBridgeRun)) r.extensionUi = null;
    if (frame.event.type === 'bridge_status' && Number.isSafeInteger(frame.event.bridgeRun)) r.extensionBridgeRun = frame.event.bridgeRun;
    if (gap || branchEpoch !== r.branchEpoch || frame.event.type === 'execution_branch'
      || frame.event.type === 'bridge_status' || frame.event.type === 'agent_start'
      || frame.event.type === 'execution_submission' && frame.event.command === 'prompt') {
      r.queueNotice = null;
      r.queueCount = null;
    }
    if (gap) r.truncated = true;
    if (branchEpoch !== r.branchEpoch || frame.event.type === 'execution_branch'
      || frame.event.type === 'bridge_status' && frame.event.state !== 'ready') clearCompaction(r);
    if (gap || branchEpoch !== r.branchEpoch || frame.event.type === 'execution_branch'
      || frame.event.type === 'bridge_status' && frame.event.state !== 'ready') pendingBoundaries.delete(r);
    if (gap || branchEpoch !== r.branchEpoch) {
      clearTransientActivity(r);
      clearOperationResults(r);
    }
    observeExecutionFrame(r, frame, r.cursor);
    r.cursor = frame.eventSequence; const e = frame.event;
    if (e.type === 'queue_update') {
      r.queueCount = Number.isSafeInteger(e.count) && e.count >= 0 ? e.count : null;
    }
    if (e.type === 'stop_state' && e.state === 'stopped' && e.pending === false) {
      // The last queue snapshot can race delivery. Count only Pi's own clear result.
      r.queueNotice = e.queue === 'cleared'
        ? Number.isSafeInteger(e.clearedCount) && e.clearedCount > 0 ? e.clearedCount : null
        : e.queue === 'unknown' || e.queue === 'unsupported' ? 'unconfirmed' : null;
    }
    r.branchEpoch = branchEpoch;
    r.retry = nextRetryState(r.retry, e);
    if (e.type === 'execution_submission' || e.type === 'execution_branch' || e.type === 'agent_start' && r.settled
      || e.type === 'bridge_status' && e.state !== 'ready') {
      const submissionId = r.executionLive.submissionId;
      clearOperationResults(r);
      if (r.executionLive.frame && e.type === 'execution_submission' && e.command === 'prompt' && typeof e.id === 'string') {
        r.executionLive.submissionId = e.id;
      } else if (e.type === 'agent_start' && submissionId && submissionId === e.generationRequestId) {
        r.executionLive.submissionId = submissionId;
      }
    }
    if (e.type === 'execution_submission' && e.command === 'prompt') r.activePromptId = e.id;
    if (e.type === 'agent_start' && e.generationRequestId) r.activePromptId = e.generationRequestId;
    const cancelled = observeStop(r, e, gap);
    if (e.type === 'agent_settled' && !gap && !cancelled) rememberEmptyReply(r, e);
    if (e.type === 'execution_branch' || e.type === 'execution_stop'
      || e.type === 'agent_settled' && (!e.generationRequestId || r.activePromptId === e.generationRequestId)
      || e.type === 'response' && e.command === 'prompt' && e.id === r.activePromptId
        && (e.success === false || e.data?.disposition === 'handled')) r.activePromptId = null;
    observeCompaction(r, e);
    if (e.type === 'agent_settled' || e.type === 'response' && e.command === 'prompt') rememberFailure(r, e);

    if (e.type === 'execution_branch') {
      if (r.pendingEdit?.target && (r.pendingEdit.applied || r.pendingEdit.eventApplied)
        && r.timeline.includes(r.pendingEdit.target)) {
        beginTurnAttempt(r, r.pendingEdit.target, r.branchEpoch);
        r.settled = false;
        r.settledAt = null;
      }
    }
    if (e.type === 'execution_submission' && e.fallbackOf) {
      const priorInput = latestTurnInput(r);
      if (priorInput) {
        beginTurnAttempt(r, priorInput, r.branchEpoch);
        r.settled = false;
        r.settledAt = null;
      }
    }

    /* ---------- 回合边界：只认 Pi 的真实 agent_start / agent_settled ---------- */
    if (r.assistant && (e.type === 'agent_start' || e.type === 'auto_retry_start')) r.assistant.emptyRequestId = null;
    if (e.type === 'bridge_status' && e.state !== 'ready' && r.approvals.length) r.approvalInvalidated = true;
    if (e.type === 'agent_start') {
      const invalidated = r.approvalInvalidated;
      r.approvalInvalidated = false;
      if (invalidated) onApprovalsReconciled?.(r, { newRun: true });
      /* 上一轮已 settled → 本次是新的 session 级 run（真正的新任务），
       * 旧计划卡片留在时间线里，但「当前计划」从这里切换。
       * 上一轮未 settled → 同一任务内的重试/压缩/继续，不得清计划。 */
      if (r.settled !== false) {
        r.waitingForOutput = true;
        clearCurrentPlan(r);
        if (!r.activeTurnInput) r.runReceivedInput = false;
      }
      r.settled = false;
      r.settledAt = null;
      r.thinkingActive = false;
    }
    if (e.type === 'agent_settled' || e.type === 'agent_end' || e.type === 'turn_end') r.thinkingActive = false;
    const ended = e.type === 'agent_settled' || e.type === 'execution_stop'
      || e.type === 'bridge_status' && ['error', 'exited'].includes(e.state) || e.type === 'stop_state' && e.pending === false;

    if (e.type === 'tool_execution_start' || e.type === 'message_end' && e.message?.role === 'assistant'
      || e.type === 'message_update' && (['toolcall_start', 'thinking_start'].includes(e.assistantMessageEvent?.type)
        || ['thinking_delta', 'text_delta'].includes(e.assistantMessageEvent?.type) && e.assistantMessageEvent.delta)) {
      r.waitingForOutput = false;
    }
    if (e.type === 'message_start' && e.message?.role === 'assistant') {
      /* 新的 assistant 消息 = 上一条消息的工具批次结束。 */
      r.text += '\n';
      resetAssistant(r);
      r.thinkingBlock = null;
      r.thinkingActive = false;
      r.executionLive.echo = null;
      r.executionLive.responseSequence = r.executionLive.frame?.sequence ?? null;
    }
    if (e.type === 'message_start' && e.message?.role === 'user') {
      r.generationInputId = null;
      /* 运行中的 steer / follow-up 也走 message_start user，但不会发新的
       * agent_start（已核对 pi 1.5 的 runAgentLoop / runLoop），因此这里
       * 只记录用户输入，**不**切换计划。计划切换只发生在 agent_start 的真实
       * 任务边界（见上）。
       *
       * 编辑请求未结算时可能先到达另一条输入。比较完整正文，不能仅凭截断后的
       * 相同尾部把无关输入覆盖到原消息。 */
      const incomingText = contentText(e.message.content);
      const bounded = boundUserText(incomingText);
      r.executionLive.echo = null;
      r.executionLive.responseSequence = null;
      const imageRefs = messageImageReferences(e.message.imageRefs);
      const hasImages = imageRefs.length > 0 || Boolean(r.executionLive.frame && Array.isArray(e.message.content)
        && e.message.content.some(part => part?.type === 'image'));
      const fallbackInput = r.executionLive.frame && Number.isSafeInteger(fallbackInputSequence)
        ? r.timeline.find(block => {
          const proof = executionWitnesses.get(block);
          return block.kind === 'user' && proof?.sequence === fallbackInputSequence
            && proof.inputSequence === fallbackInputSequence && sameExecutionMetadata(proof, frame.execution);
        }) : null;
      if (r.pendingEdit && !r.pendingEdit.eventApplied && (bounded.text || hasImages)
        && (typeof r.pendingEdit.editText !== 'string' || incomingText === r.pendingEdit.editText)) {
        const acceptedBeforeEcho = r.pendingEdit.applied;
        if (applyUserEditInternal(r, r.pendingEdit, bounded.text, null, hasImages || r.pendingEdit.target.hasImages === true)) {
          witness(r, r.pendingEdit.target, true);
          if (imageRefs.length) {
            r.pendingEdit.target.imageRefs = imageRefs;
            if (!acceptedBeforeEcho) delete r.pendingEdit.target.messageId;
          }
          r.runReceivedInput = true;
          r.pendingEdit.eventApplied = true;
        }
      } else if (fallbackInput) {
        // P5-A verified this echo against an already owned user input. Preserve
        // the original block, keeping the native index for later edits.
        r.userIndexSeq++;
        resetAssistant(r);
        r.executionLive.input = fallbackInput;
        r.settled = false;
        r.settledAt = null;
        beginTurnAttempt(r, fallbackInput, r.branchEpoch);
      } else if (bounded.text || hasImages) {
        resetAssistant(r);
        const boundary = pendingBoundaries.get(r);
        pendingBoundaries.delete(r);
        const atBoundary = boundary && boundary.runtime === r.owner.runtimeId && boundary.generation === r.owner.runtimeGeneration
          && boundary.branch === r.branchEpoch && boundary.after === r.timeline.at(-1);
        const input = appendBlock(r, { kind: 'user', text: bounded.text, truncated: bounded.truncated,
          userIndex: r.userIndexSeq++, ...(hasImages ? { hasImages } : {}), ...(imageRefs.length ? { imageRefs } : {}) });
        echoedInputs.add(input);
        if (!r.settled && (r.runReceivedInput || r.activeTurnInput)) {
          subsequentRunInputs.add(input);
          r.runReceivedInput = true;
        } else {
          if (atBoundary) compactedInputs.add(input);
          beginTurnAttempt(r, input, r.branchEpoch);
          if (typeof e.generationRequestId === 'string') r.generationInputId = e.generationRequestId;
        }
      }
    }
    if (e.type === 'message_update') {
      const update = e.assistantMessageEvent;
      if (update?.type === 'thinking_start') {
        r.thinkingActive = true;
      } else if (update?.type === 'thinking_delta') {
        r.thinkingActive = true;
        if (typeof update.delta === 'string' && update.delta) {
          const index = Number.isSafeInteger(update.contentIndex) ? update.contentIndex : null;
          const block = assistantThinkingBlock(r, index);
          const priorPart = r.assistant.thinkingPart;
          const prefix = index !== null && priorPart?.index !== index
            ? (block.text ? block.text + '\n\n' : '') : priorPart?.prefix || '';
          r.assistant.thinkingPart = index === null ? null : { index, prefix };
          const separator = index !== null && priorPart?.index !== index && block.text ? '\n\n' : '';
          block.state = 'streaming';
          setTimelineText(r, block, block.text + separator + update.delta, MAX_THINKING_TEXT);
        }
      } else if (update?.type === 'thinking_end') {
        r.thinkingActive = false;
        if (typeof update.content === 'string') {
          const index = Number.isSafeInteger(update.contentIndex) ? update.contentIndex : null;
          const block = assistantThinkingBlock(r, index);
          block.state = 'returned';
          const part = r.assistant.thinkingPart;
          const prefix = index === null ? '' : part?.index === index ? part.prefix : block.text ? block.text + '\n\n' : '';
          setTimelineText(r, block, prefix + update.content, MAX_THINKING_TEXT);
          r.assistant.thinkingPart = index === null ? null : { index, prefix };
        } else if (r.assistant?.thinking?.state === 'streaming') {
          r.assistant.thinking.state = 'returned';
        }
      } else if (update?.type === 'text_delta') {
        r.thinkingActive = false;
        if (typeof update.delta === 'string' && update.delta) {
          r.text += update.delta;
          const block = assistantTextBlock(r, update.contentIndex);
          setTimelineText(r, block, block.text + update.delta, MAX_BLOCK_TEXT);
        }
      } else if (update && ['text_start', 'text_end', 'toolcall_start', 'toolcall_delta', 'toolcall_end', 'done', 'error'].includes(update.type)) {
        r.thinkingActive = false;
      }
    }
    if (e.type === 'message_end' && e.message?.role === 'user') reconcileExecutionInput(r, e.message);
    if (e.type === 'message_end' && e.message?.role === 'assistant') {
      r.thinkingActive = false;
      const message = e.message;
      const state = message.stopReason === 'aborted' ? 'interrupted'
        : message.stopReason === 'error' || message.errorMessage ? 'error' : 'complete';
      const assistant = ensureAssistant(r);
      const content = message.content;
      const blank = blankText(content) || Array.isArray(content) && content.every(part => part?.type === 'text' && blankText(part.text));
      assistant.emptyRequestId = state === 'complete' && ['stop', 'length'].includes(message.stopReason) && blank
        ? e.generationRequestId : null;
      const textState = state;
      const thinkingState = state === 'interrupted' ? 'interrupted' : state === 'error' ? 'error' : 'complete';
      // As with an empty array, retain actual deltas when the final body is blank.
      const finalContent = blank && assistant.texts.some(block => !blankText(block.text)) ? [] : content;
      reconcileAssistantContent(r, assistant, finalContent, textState, thinkingState);
    }
    /* ---------- 计划：同一回合只有一张卡；拒绝时回到上一张 ---------- */
    if (e.type === 'tool_execution_start' && (e.toolName === PLAN_TOOL_NAME || e.plan)) {
      applyPlanStart(r, e);
    }
    if (e.type === 'tool_execution_end' && (e.plan || r.planCalls.has(e.toolCallId))) {
      applyPlanEnd(r, e);
    }
    /* ---------- 普通工具：按真实事件顺序进入当前 assistant 消息的组 ---------- */
    if (e.type === 'tool_execution_start') r.thinkingActive = false;
    if (e.type === 'tool_execution_start' && e.toolName !== PLAN_TOOL_NAME) {
      r.tools.push({ id: e.toolCallId, name: e.toolName, state: 'running' });
      if (r.tools.length > 100) r.tools.shift();
      const group = assistantToolGroup(r);
      group.at = Date.now();
      if (group.tools.length >= MAX_TOOLS_PER_GROUP) group.truncated = true;
      else {
        const activity = { id: e.toolCallId, name: e.toolName, state: 'running', waiting: false, durationMs: null };
        const summary = toolFacts(e.activity);
        if (summary) activity.summary = summary;
        witness(r, activity);
        group.tools.push(activity);
        r.timelineChars += toolChars(activity);
        trimTimeline(r, group);
      }
    }
    if (e.type === 'tool_execution_end' || e.type === 'tool_wait_state') {
      const flat = r.tools.findLast(tool => tool.id === e.toolCallId);
      const ended = e.type === 'tool_execution_end';
      const waiting = !ended && e.waiting === true;
      const state = waiting ? 'waiting' : 'running';
      if (flat && ['running', 'waiting'].includes(flat.state) && (e.toolName == null || flat.name === e.toolName)) {
        flat.state = ended ? e.isError ? 'error' : 'done' : state;
      }
      const match = findTimelineTool(r, e);
      if (match) {
        const { tool, block } = match;
        tool.state = ended ? e.isError ? 'error' : 'success' : state;
        tool.waiting = waiting;
        if (ended) {
          block.at = Date.now();
          const summary = toolFacts(e.activity);
          if (summary) {
            const before = toolChars(tool);
            tool.summary = summary;
            r.timelineChars += toolChars(tool) - before;
            trimTimeline(r, block);
          }
          if (Number.isFinite(e.durationMs) && e.durationMs >= 0) tool.durationMs = Math.min(e.durationMs, 24 * 60 * 60 * 1000);
        }
      }
    }
    if (e.type === 'tool_execution_end') {
      /* html_render is a typed sibling block, not a detail row. It is appended
       * at the result event's real position and contains only the reference. */
      const artifact = e.isError === true ? null : htmlArtifactFromToolResult(e.result);
      const reopened = artifact?.widgetId && e.result?.details?.reopened === true;
      if (reopened) {
        r.timeline = r.timeline.map(block => block.kind === 'html_artifact' && block.artifact?.widgetId === artifact.widgetId
          ? { ...block, reopenSequence: (block.reopenSequence || 0) + 1 } : block);
      }
      if (artifact && (reopened || artifact.toolCallId === e.toolCallId && artifact.sessionId === r.owner?.sessionId)
          && !r.timeline.some(block => block.kind === 'html_artifact' && block.artifact?.id === artifact.id)) {
        const previous = artifact.widgetId && r.timeline.find(block => block.kind === 'html_artifact' && block.artifact?.widgetId === artifact.widgetId);
        const block = previous ? { ...previous, artifact } : appendBlock(r, { kind: 'html_artifact', artifact });
        if (previous) r.timeline = r.timeline.map(item => item === previous ? block : item);
        const assistant = ensureAssistant(r);
        assistant.tools = null;
        assistant.tail = block;
      }
    }
    if (extensionUi && ['ready', 'starting'].includes(r.item.lifecycle)) {
      const state = r.extensionUi ??= createExtensionUiState();
      const item = consumeExtensionUi(state, e);
      // Only a synchronous listener for this exact live frame can offer the
      // suggestion. Background records and recovery never retain draft text.
      if (item?.method === 'set_editor_text' && !gap && r.owner.sessionId && r.item.lifecycle === 'ready') {
        state.editorSequence = frame.eventSequence;
        state.editorRevision = r.draftRevision;
      }
    }
    if (isDialogRequest(e)) {
      r.thinkingActive = false;
      if ((!Number.isSafeInteger(e.approvalDeadline) || e.approvalDeadline > Date.now())
          && !wasAnswered(r, e, frame.eventSequence)) {
        const selectOptions = e.method === 'select' ? normalizeSelectOptions(e.options) : { labels: [], values: [] };
        const approval = { id: e.id, method: e.method, title: String(e.title || '').slice(0, 200), message: String(e.message || '').slice(0, 600), options: selectOptions.values, optionLabels: selectOptions.labels,
          ...(Number.isSafeInteger(e.approvalDeadline) ? { approvalDeadline: e.approvalDeadline } : {}) };
        for (const old of r.approvals.filter(item => item.id === approval.id)) clearApprovalTimer(r, old.id, old.approvalDeadline ?? null);
        r.approvals = r.approvals.filter(item => item.id !== approval.id);
        r.approvalInvalidated = false;
        r.approvals.push(approval);
        scheduleApprovalExpiry(r, approval);
        if (r.approvals.length > 32) {
          const removed = r.approvals.shift();
          clearApprovalTimer(r, removed.id, removed.approvalDeadline ?? null);
        }
      }
    }
    if (e.type === 'extension_ui_expired') {
      const expired = r.approvals.filter(approval => approval.id === e.id
        && (e.approvalDeadline == null || approval.approvalDeadline === e.approvalDeadline));
      for (const approval of expired) clearApprovalTimer(r, approval.id, approval.approvalDeadline ?? null);
      r.approvals = r.approvals.filter(approval => !expired.includes(approval));
      if (expired.length && !r.approvals.length) r.approvalInvalidated = true;
    }
    if (['stop_state', 'auto_retry_start', 'compaction_start', 'execution_branch', 'extension_error'].includes(e.type)) {
      r.thinkingActive = false;
    }
    if (ended) {
      finishRun(r, e.type !== 'bridge_status', cancelled);
      if (e.type === 'agent_settled' || e.type === 'execution_stop') r.pendingEdit = null;
    } else if (e.type === 'bridge_status' && e.state !== 'ready') {
      clearApprovalTimers(r);
      r.approvals = [];
      clearTransientActivity(r);
      interruptOpenBlocks(r);
    }
    r.executionLive.frame = null;
    if (e.type === 'message_start' || e.assistantMessageEvent?.type === 'text_delta') {
      const bounded = bound(r.text);
      if (bounded !== r.text) { r.text = bounded; r.truncated = true; }
    }
    return { ok: true };
  }
  function apply(frame, execution) { return applyDetailed(frame, execution).ok; }

  /* 工具条目也只复制渲染真正需要的字段；args/output/result 等原始载荷
   * 不得随历史 block 进入 store。 */
  function cloneTool(tool) {
    if (!tool || typeof tool !== 'object') return {};
    const copy = {};
    if (typeof tool.id === 'string') copy.id = tool.id;
    if (typeof tool.name === 'string') copy.name = tool.name;
    if (typeof tool.state === 'string') copy.state = tool.state;
    copy.waiting = tool.waiting === true;
    const summary = summaryOf(tool.summary);
    if (summary) copy.summary = summary;
    if (tool.durationMs === null || (Number.isFinite(tool.durationMs) && tool.durationMs >= 0)) {
      copy.durationMs = tool.durationMs;
    }
    return copy;
  }

  function cloneBlock(block) {
    /* 历史 block 也可能来自别的进程/旧响应。按既有 block 契约逐字段构造，
     * 而不是对象展开：message、args、secret、extra 等附加属性没有入口。
     * plan 再走一次 normalizePlan，任务也只保留 plan-model 白名单字段。 */
    let copy;
    if (block.kind === 'user') {
      const bounded = boundUserText(typeof block.text === 'string' ? block.text : '');
      copy = { kind: 'user', text: bounded.text, truncated: block.truncated === true || bounded.truncated };
      if (block.hasImages === true) copy.hasImages = true;
      const imageRefs = messageImageReferences(block.imageRefs);
      if (imageRefs.length) copy.imageRefs = imageRefs;
      if (typeof block.messageId === 'string') copy.messageId = block.messageId;
      if (Number.isInteger(block.userIndex)) copy.userIndex = block.userIndex;
    } else if (block.kind === 'assistant' || block.kind === 'thinking') {
      copy = {
        kind: block.kind,
        text: typeof block.text === 'string' ? block.text : '',
        state: typeof block.state === 'string' ? block.state : '',
        truncated: block.truncated === true,
      };
      if (block.kind === 'assistant' && typeof block.messageId === 'string') copy.messageId = block.messageId;
      if (block.kind === 'thinking' && typeof block.sourceMessageId === 'string') copy.sourceMessageId = block.sourceMessageId;
    } else if (block.kind === 'tools') {
      copy = {
        kind: 'tools',
        tools: Array.isArray(block.tools) ? block.tools.map(cloneTool) : [],
        truncated: block.truncated === true,
      };
    } else if (block.kind === 'plan') {
      const plan = normalizePlan(block.plan);
      if (!plan) return null;
      copy = { kind: 'plan', plan };
      /* Plan 卡可能被同一 turnId 的多条消息复用；保留每条消息的 usage，
       * 不覆盖。旧响应只有单条 `usage` 时规范化为 `usages: [usage]`。 */
      const rawUsages = Array.isArray(block.usages) ? block.usages : (block.usage ? [block.usage] : []);
      const usages = [];
      for (const raw of rawUsages) {
        const usage = usageProjection(raw);
        if (usage) usages.push(usage);
      }
      if (usages.length) copy.usages = usages;
    } else if (block.kind === 'html_artifact') {
      const artifact = projectHtmlArtifactReference(block.artifact);
      if (!artifact) return null;
      copy = { kind: 'html_artifact', artifact };
    } else return null;
    if (typeof block.id === 'string') copy.id = block.id;
    /* 非 Plan block 用单条 usage；user 不在白名单内，不能承载用量。 */
    if (block.kind !== 'plan') {
      const usage = USAGE_BLOCK_KINDS.includes(block.kind) ? usageProjection(block.usage) : null;
      if (usage) copy.usage = usage;
    }
    return copy;
  }

  function setHistoryTimeline(r, timeline, truncated, preserveIds = false) {
    const list = Array.isArray(timeline) ? timeline.filter(block => block && typeof block.kind === 'string') : [];
    const bounded = [];
    for (const block of list) {
      if (block.kind === 'user' || block.kind === 'assistant' || block.kind === 'thinking') {
        if (typeof block.text !== 'string' || !block.text && !(block.kind === 'user' && block.hasImages === true)) continue;
      } else if (block.kind === 'tools') {
        if (!Array.isArray(block.tools) || !block.tools.length) continue;
      } else if (block.kind === 'plan') {
        if (!normalizePlan(block.plan)) continue;
      } else if (block.kind === 'html_artifact') {
        const artifact = projectHtmlArtifactReference(block.artifact);
        if (!artifact || bounded.some(item => item.kind === 'html_artifact' && item.artifact.id === artifact.id)) continue;
      } else continue;
      const copy = cloneBlock(block);
      if (copy) bounded.push(copy);
    }
    r.timeline = preserveIds ? bounded : bounded.map((block, index) => ({ ...block, id: 'h' + (index + 1) }));
    for (const block of r.timeline) if (block.kind === 'plan') rememberPlan(r, block.plan);
    r.timelineSeq = bounded.length;
    r.needsNativeHistory = false;
    r.userIndexSeq = r.timeline.reduce((max, block) => block.kind === 'user'
      ? Math.max(max, Number.isInteger(block.userIndex) ? block.userIndex + 1 : max)
      : max, 0);
    /* 旧响应可能没有 userIndex：按出现顺序兜底，保证后续实时用户消息接在
     * 历史序号之后，而不是从 0 重来。 */
    r.userIndexSeq = Math.max(r.userIndexSeq, r.timeline.filter(block => block.kind === 'user').length);
    r.pendingEdit = null;
    r.recoveredExecution = null;
    clearTransientActivity(r);
    // 只替换同一事件位置的正文时保留结果。旧输入已失去实时回声的依据。
    r.generationInputId = null;
    if (r.generationFailure) r.generationFailure = { ...r.generationFailure, attemptId: null, retryInput: null };
    r.executionLive = { frame: null, input: null, echo: null, responseSequence: null };
    recomputeTimelineChars(r);
    r.timelineTruncated = truncated === true;
    r.assistant = null;
    r.planBlock = null;
    r.thinkingBlock = null;
    trimTimeline(r, null);
    const planBlocks = r.timeline.filter(block => block.kind === 'plan');
    r.planBlock = planBlocks.length ? planBlocks[planBlocks.length - 1] : null;
    r.plan = r.planBlock?.plan || null;
    const thinkingBlocks = r.timeline.filter(block => block.kind === 'thinking');
    r.thinkingBlock = thinkingBlocks.length ? thinkingBlocks[thinkingBlocks.length - 1] : null;
    r.planCalls.clear();
    /* 历史里的工具是权威摘要；但事件重放可能已经记录了历史窗口里没有的真实
     * 工具（例如 get_messages 只返回正文、或工具调用已被截断）。恢复时合并
     * 两者，避免把正在运行/已中断的工具状态从会话摘要里抹掉。同 id 以历史
     * 状态为准。 */
    const tools = [];
    for (const block of r.timeline) {
      if (block.kind !== 'tools') continue;
      for (const tool of block.tools) {
        tools.push({ id: tool.id, name: tool.name, state: tool.state === 'success' ? 'done' : tool.state === 'incomplete' ? 'interrupted' : tool.state });
      }
    }
    const knownTools = new Set(tools.map(tool => String(tool.id)));
    r.tools = [...tools, ...r.tools.filter(tool => !knownTools.has(String(tool.id)))].slice(-100);
    pendingBoundaries.delete(r);
    r.turnStates = new WeakMap();
    r.activeTurnInput = null;
    r.runReceivedInput = false;
    const historyEpoch = branchEpochOf(r);
    for (const block of r.timeline) {
      if (block.kind === 'user') {
        r.turnStates.set(block, { attemptId: ++r.turnAttemptSeq, branchEpoch: historyEpoch, settled: true });
      }
    }
    r.settled = true;
    trimTimeline(r, null);
  }

  function canRecoverExecutionHistory(record, expected) {
    const { owner, cursor, branchEpoch, serverCursor = cursor, revision, idleItem } = expected;
    const ownedCut = record && owner?.sessionId && Number.isSafeInteger(branchEpoch)
      && Number.isSafeInteger(serverCursor) && serverCursor >= cursor
      && records.get(owner.conversationId) === record && same(record.owner, owner)
      && record.cursor === cursor && record.item.execution?.branchEpoch === branchEpoch
      && (revision === undefined || revision === record.item.revision)
      && record.item.lifecycle === 'ready' && record.item.activity === 'idle'
      && !record.approvals.length && !record.pendingEdit;
    if (!ownedCut) return false;
    // The owner-scoped events response describes the authoritative idle state
    // at its cursor, even when the ring omitted the final settle or body frame.
    if (same(idleItem?.owner, owner) && idleItem.execution?.branchEpoch === branchEpoch
        && idleItem.lifecycle === 'ready' && idleItem.activity === 'idle') return true;
    return serverCursor === cursor && record.settled !== false && !record.executionLive.input
      && !record.assistant?.texts.some(block => block.state === 'streaming')
      && record.thinkingBlock?.state !== 'streaming'
      && !record.tools.some(tool => tool.state === 'running' || tool.state === 'waiting');
  }

  // Hand the verified, bounded message window to open readers before dropping
  // it. Do not retain a second full transcript for every background runtime.
  const historyReaders = new Set();
  function captureHistoryReaders(record) {
    return Array.from(historyReaders, capture => capture(record)).filter(Boolean);
  }
  function recoverExecutionHistory(record, expected, payload, readers) {
    if (!canRecoverExecutionHistory(record, expected) || payload?.ok !== true
        || payload.cursor !== (expected.serverCursor ?? expected.cursor) || payload.branchEpoch !== expected.branchEpoch
        || !same(payload.owner, expected.owner) || payload.sessionId !== expected.owner.sessionId
        || payload.locator?.nativeSessionId !== payload.sessionId
        || ['conversationId', 'projectId', 'workspaceId', 'workspaceEpoch']
          .some(key => payload.locator[key] !== expected.owner[key])) return false;
    const execution = payload.execution;
    if (!Array.isArray(execution?.timeline) || !Array.isArray(payload.messages)) return false;
    const ids = new Set();
    for (const block of execution.timeline) {
      if (typeof block?.id !== 'string' || !/^h[1-9][0-9]*$/.test(block.id) || ids.has(block.id)) return false;
      ids.add(block.id);
    }
    interruptOpenBlocks(record);
    if (payload.cursor !== record.cursor) clearOperationResults(record);
    setHistoryTimeline(record, execution.timeline, execution.truncated === true, true);
    const plain = payload.messages.filter(message => ['user', 'assistant'].includes(message?.role))
      .map(message => typeof message.text === 'string' ? message.text : contentText(message.content)).join('\n\n');
    record.text = bound(plain);
    record.truncated = payload.truncated === true || record.text !== plain;
    record.cursor = payload.cursor;
    record.recoveredExecution = { scope: expected, data: execution.p5 ?? null };
    for (const read of readers ?? captureHistoryReaders(record)) read(payload);
    return true;
  }

  function loadHistory(id, messages, expectedOwner, expectedCursor, execution = null) {
    const r = records.get(id);
    if (!r || !same(r.owner, expectedOwner) || r.cursor !== expectedCursor || !Array.isArray(messages)) return false;
    const list = messages;
    const text = list.filter(m => ['user', 'assistant'].includes(m.role)).map(m => contentText(m.content)).join('\n\n');
    r.text = bound(text);
    // This owner/cursor-matched read replaces the missing live cut, including
    // a genuinely empty new session. A prior event gap is no longer evidence
    // of missing body; a bounded native read still reports real truncation.
    r.truncated = r.text !== text;
    const projected = execution?.timeline;
    if (Array.isArray(projected)) {
      setHistoryTimeline(r, projected, execution.truncated === true);
    } else {
      const built = timelineFromMessages(list, { toolSummary: call => toolFacts(call.activity) });
      // Pi's effective context may be short after compaction, even when the
      // native branch still has many more messages available for browsing.
      setHistoryTimeline(r, built.blocks, built.truncated || list.some(message => message.role === 'compactionSummary'));
    }
    return true;
  }

  function recoverLegacyExecutionHistory(record, expected, messages) {
    if (!canRecoverExecutionHistory(record, expected)) return false;
    interruptOpenBlocks(record);
    if (!loadHistory(expected.owner.conversationId, messages, expected.owner, expected.cursor)) return false;
    if (expected.serverCursor !== undefined && expected.serverCursor !== record.cursor) clearOperationResults(record);
    record.cursor = expected.serverCursor ?? expected.cursor;
    return true;
  }

  return { seed, apply, applyDetailed, resources: () => resources && { ...resources }, get: id => records.get(id), values: () => [...records.values()],
    isDiscardedDraft: id => discardedDrafts.has(id),
    backendInstance: () => backend,
    // Records may survive handoff for recovery; backend-scoped work may not.
    backendEpoch: () => backendEpoch,
    canRecoverExecutionHistory, recoverExecutionHistory, recoverLegacyExecutionHistory,
    captureHistoryReaders,
    onRecoveredHistory(capture) { historyReaders.add(capture); return () => historyReaders.delete(capture); },
    isSupplementalRunInput: block => subsequentRunInputs.has(block),
    isEchoedInput: block => echoedInputs.has(block),
    followsManualCompaction: block => compactedInputs.has(block),
    turnSettlement(record, block) {
      if (!record || !block || !record.turnStates) return null;
      return record.turnStates.get(block) || null;
    },
    /* Appended blocks alone carry accepted live provenance. History copies, stale
     * branch frames and obsolete generations cannot acquire a Timeline binding. */
    executionWitness(record, value) {
      const evidence = executionWitnesses.get(value);
      return sameExecutionMetadata(evidence, record?.item?.execution) ? evidence : null;
    },
    /* 标题是显示字段，不参与 owner / revision / eventSequence 判据。
     * 只就地改 item，**不广播** —— 标题更新不应触发整块列表重画。
     * titleRevision 是后端持久化的标题修订号；比当前旧的一律丢弃，
     * 这样迟到的 SSE / 旧快照都不能把用户刚改的名字改回去。 */
    patchTitle(id, payload) {
      const r = records.get(id);
      const value = payload && typeof payload === 'object' ? payload : null;
      const title = typeof payload === 'string' ? payload : value?.title;
      const revision = Number.isSafeInteger(value?.revision) && value.revision >= 0 ? value.revision : 0;
      if (!r || !r.item || typeof title !== 'string' || !title) return false;
      if (revision < (r.item.titleRevision || 0)) return false;
      const source = typeof value?.source === 'string' && value.source ? value.source : r.item.titleSource;
      r.item = { ...r.item, title, ...(source ? { titleSource: source } : {}), titleRevision: revision };
      return true;
    },
    setRejectObserver(fn) { rejectObserver = typeof fn === 'function' ? fn : null; },
    setApprovalExpiredObserver(fn) { approvalExpiredObserver = typeof fn === 'function' ? fn : null; },
    reconcileApprovals(owner, approvals, cursor) {
      const r = records.get(owner?.conversationId);
      if (!r || !same(r.owner, owner) || r.cursor > cursor || !Array.isArray(approvals)) return false;
      const sameList = (left, right) => Array.isArray(left) && Array.isArray(right)
        && left.length === right.length && left.every((value, index) => value === right[index]);
      const sameRequest = (left, right) => Boolean(left && right)
        && left.id === right.id && left.method === right.method && left.title === right.title
        && left.message === right.message
        && (left.approvalDeadline ?? null) === (right.approvalDeadline ?? null)
        && sameList(left.options, right.options) && sameList(left.optionLabels, right.optionLabels);
      const current = approvals.filter(a => !wasAnswered(r, a))
        .filter(a => !Number.isSafeInteger(a.approvalDeadline) || a.approvalDeadline > Date.now())
        .map(a => {
          const selectOptions = a.method === 'select' ? normalizeSelectOptions(a.options) : { labels: [], values: [] };
          return { id: a.id, method: a.method, title: String(a.title || '').slice(0, 200),
            message: String(a.message || '').slice(0, 600), options: selectOptions.values,
            optionLabels: selectOptions.labels,
            ...(Number.isSafeInteger(a.approvalDeadline) ? { approvalDeadline: a.approvalDeadline } : {}) };
        });
      const live = new Map(current.map(a => [a.id, a]));
      for (const old of r.approvals) {
        const replacement = live.get(old.id);
        if (!sameRequest(old, replacement)) {
          clearApprovalTimer(r, old.id, old.approvalDeadline ?? null);
        }
      }
      r.approvals = r.approvals.filter(a => {
        const replacement = live.get(a.id);
        return sameRequest(a, replacement);
      });
      if (live.size) r.approvalInvalidated = false;
      for (const approval of live.values()) if (!r.approvals.some(old => old.id === approval.id)) {
        r.approvals.push(approval);
        scheduleApprovalExpiry(r, approval);
      }
      if (cursor > r.cursor) {
        for (const a of r.approvals) approvalReadCursor.set(a, Math.max(cursor, approvalReadCursor.get(a) || 0));
      }
      onApprovalsReconciled?.(r);
      return true;
    },
    beginApproval(owner, approval) {
      const r = records.get(owner?.conversationId);
      if (!r || !same(r.owner, owner) || !r.approvals.includes(approval) || approval.submitting) return false;
      if (Number.isSafeInteger(approval.approvalDeadline) && Date.now() >= approval.approvalDeadline) {
        expireApproval(r, approval);
        return false;
      }
      approval.submitting = true; return true;
    },
    finishApproval(owner, approval, success) {
      const r = records.get(owner?.conversationId);
      if (!r || !r.approvals.includes(approval)) return;
      // 同一代 runtime 补齐 sessionId 时仍可能保留此对象；只释放旧请求的 pending，
      // 不把旧 owner 的成功当成新 owner 的审批完成。
      if (success && same(r.owner, owner)) {
        const answered = answeredApprovals.get(r) || new Map();
        const now = Date.now();
        for (const [id, entry] of answered) {
          if (entry.deadline !== null && entry.deadline <= now) answered.delete(id);
        }
        answered.delete(approval.id);
        answered.set(approval.id, { deadline: approval.approvalDeadline ?? null,
          cursor: Math.max(r.cursor, approvalReadCursor.get(approval) || 0) });
        // Match the Registry's bounded window, including requests without a timeout.
        if (answered.size > 32) answered.delete(answered.keys().next().value);
        answeredApprovals.set(r, answered);
        r.approvals = r.approvals.filter(a => a !== approval);
        clearApprovalTimer(r, approval.id, approval.approvalDeadline ?? null);
      }
      else delete approval.submitting;
    },
    beginUserEdit,
    applyUserEdit,
    cancelUserEdit,
    history: loadHistory,
  };

  function clearApprovalTimer(record, id, deadline = null) {
    const current = record?.approvalTimers?.get(id);
    if (!current || deadline !== null && current.deadline !== deadline) return;
    clearTimeout(current.timer);
    record.approvalTimers.delete(id);
  }

  function clearApprovalTimers(record) {
    for (const current of record?.approvalTimers?.values() || []) clearTimeout(current.timer);
    record?.approvalTimers?.clear();
  }

  function expireApproval(record, approval) {
    clearApprovalTimer(record, approval.id, approval.approvalDeadline);
    record.approvals = record.approvals.filter(item => item !== approval);
    if (!record.approvals.length) record.approvalInvalidated = true;
    try { approvalExpiredObserver?.({ owner: record.owner, id: approval.id, approvalDeadline: approval.approvalDeadline }); }
    catch { /* observer only */ }
  }

  function scheduleApprovalExpiry(record, approval) {
    const deadline = approval.approvalDeadline;
    if (!Number.isSafeInteger(deadline)) return;
    const existing = record.approvalTimers.get(approval.id);
    if (existing?.deadline === deadline) return;
    clearApprovalTimer(record, approval.id);
    const timer = setTimeout(() => {
      if (record.approvalTimers.get(approval.id)?.timer !== timer) return;
      record.approvalTimers.delete(approval.id);
      const current = records.get(record.item.conversationId);
      const pending = record.approvals.find(item => item === approval);
      if (current !== record || !pending) return;
      expireApproval(record, pending);
    }, Math.max(0, deadline - Date.now()));
    record.approvalTimers.set(approval.id, { deadline, timer });
  }
}
