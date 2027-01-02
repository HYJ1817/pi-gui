/* Presentation only. The submission lease, Pi receipt and attempt settlement
 * remain independent and are never inferred from the displayed phase. */
import { uiText } from './ui-language.js';
import { safeFallbackFailure } from './model-fallback.js';

const HISTORY_TARGET_TRIMMED = '搜索命中位于已裁剪的只读历史之外，当前仅保留最近内容，无法定位。';
const HISTORY_TARGET_MISSING = '当前只读历史中找不到这次搜索命中的内容（可能已被改写或删除）。';
export const historyTargetText = trimmed => trimmed
  ? uiText(HISTORY_TARGET_TRIMMED, 'The search match is outside the trimmed read-only history. Only recent content is kept, so it cannot be located.')
  : uiText(HISTORY_TARGET_MISSING, 'The search match is not in the current read-only history. It may have been changed or deleted.');
// A first send can fail before a child or even a native session exists.
// Keep the message beside this draft and point to Send, not a dead Restart action.
const draftStartNotices = new Map([
  ['maintenance', ['会话正在维护，消息未发送。草稿已保留，请稍后再试。',
    'The session is under maintenance. Your message was not sent. Your draft was kept. Try again shortly.']],
  ['tool_guard_unavailable', ['工作区写入保护暂不可用。消息未发送，草稿已保留，请稍后再次发送。',
    'Workspace write protection is unavailable. Your draft was kept. Try sending again shortly.']],
  ['runtime_start_failed', ['会话启动失败，消息未发送。草稿已保留，请稍后再次发送。',
    'The session could not start. Your draft was kept. Try sending again shortly.']],
  ['pi_entry_unproven', ['无法启动 Pi，消息未发送。请检查环境设置后再次发送。',
    'Pi could not start. Nothing was sent. Check the environment settings before sending again.']],
]);
export function draftStartNotice(record, code) {
  const item = record?.item;
  if (record?.owner || item?.lifecycle !== 'dormant' || !item.provisional || item.hasHistory || item.nativeSessionId) return '';
  return draftStartNotices.get(code)?.[0] || '';
}
const RUNTIME_NOTICE_TEXT = new Map([
  ...draftStartNotices.values(),
  ['正在确认上次发送，请稍后再试。', 'Confirming the last send. Try again shortly.'],
  ['任务正在停止，消息未发送，草稿已保留。', 'The task is stopping. Your message is saved as a draft.'],
  ['压缩期间消息未发送，草稿已保留。', 'Compaction is in progress. Your message is saved as a draft.'],
  ['当前任务暂时无法追加指令，消息未发送，草稿已保留。', 'The task cannot accept instructions right now. Your message is saved as a draft.'],
  ['消息未发送，草稿已保留。请在发送按钮可用后重试。', 'Your draft was kept. Try again when Send is available.'],
  ['新消息未发送，草稿已保留。', 'The new message was not sent. Your draft was kept.'],
  ['当前模型触发限流', 'The current model reached its rate limit'],
  ['当前模型额度已耗尽', 'The current model has exhausted its quota'],
  ['模型连接中断，未自动重发。请先核对执行结果', 'The model connection was interrupted. Check what ran before resending. No automatic resend was made.'],
  ['模型服务暂时不可用', 'The model service is temporarily unavailable'],
  ['模型服务端暂时出错', 'The model service encountered a temporary error'],
  ['当前模型不可用', 'The current model is unavailable'],
  ['当前模型认证失败，自动备用未执行', 'Authentication failed. Automatic fallback was skipped'],
  ['供应商因内容策略拦截了请求，自动备用未执行', 'The provider blocked the request under its content policy. Automatic fallback was skipped'],
  ['请求与模型不兼容，自动备用未执行', 'The request is incompatible with the model. Automatic fallback was skipped'],
  ['上下文超出上限，自动备用未执行', 'The context limit was exceeded. Automatic fallback was skipped'],
  ['请求已取消', 'The request was cancelled'],
  ['模型请求失败，无法确认可安全重试', 'The model request failed. It may be unsafe to retry'],
  ['会话历史身份已变化，请重新搜索。', 'The session history identity changed. Search again.'],
  ['历史分支已变化，已返回当前会话。', 'History changed. Returned to the current conversation.'],
  ['附件草稿未能保存到本地，刷新前请保留原文件。', 'The attachment draft could not be saved locally. Keep the original file before refreshing.'],
  ['此会话尚不能恢复附件，刷新后需重新添加。', 'Attachments cannot be restored for this session yet. Add them again after refreshing.'],
  ['无法读取本地附件草稿，请核对附件后再发送。', 'The attachment draft could not be read. Check your attachments before sending.'],
  ['附件已发送，请刷新后核对本地草稿。', 'Attachments sent. Refresh to check the local draft.'],
  ['附件已从草稿移除，服务端未确认撤销附件。', 'The attachment was removed from the draft, but the server did not confirm its removal.'],
  ['附件所属会话已变化，请移除后重新添加。', 'The attachment session changed. Remove it and add it again.'],
  ['附件预览未能读取原文件，请重试。', 'The attachment preview could not read the original file. Try again.'],
  ['发送未获确认，草稿已保留。请刷新状态；不会自动重试。', 'Send was not confirmed. The draft was kept. Refresh status. It will not retry automatically.'],
  ['停止未获确认，请刷新状态。', 'Stop was not confirmed. Refresh status.'],
  ['操作未获确认，请刷新状态；不会自动重试。', 'The operation was not confirmed. Refresh status. It will not retry automatically.'],
  ['会话尚未就绪或运行身份已变化，草稿已保留。', 'The session is not ready or its runtime identity changed. The draft was kept.'],
  ['历史尚未同步，草稿已保留。请重试发送。', 'History has not synced yet. The draft was kept. Try sending again.'],
  ['模型偏好尚未得到 Pi 确认，草稿已保留。请重新选择模型后发送。', 'Pi has not confirmed the model preference. The draft was kept. Select the model again before sending.'],
  ['附件尚未就绪或已变化，草稿已保留。', 'Attachments are not ready or have changed. The draft was kept.'],
  ['当前模型不支持图片，请移除图片或切换模型。', 'The current model does not support images. Remove them or switch models.'],
  ['图片总大小超出发送容量，请分次发送。', 'The total image size exceeds the send limit. Send the images in separate batches.'],
  ['无法读取待发送的图片，草稿已保留。', 'The image to send could not be read. The draft was kept.'],
  ['会话或附件状态已变化，草稿已保留。', 'The session or attachment state changed. The draft was kept.'],
  ['草稿已更新，请重新确认发送。', 'The draft was updated. Confirm sending again.'],
  ['无法保存发送状态，草稿已保留。', 'The send state could not be saved. The draft was kept.'],
  ['连接或附件状态已变化，草稿已保留。', 'The connection or attachment state changed. The draft was kept.'],
  ['Pi 拒绝了追加指令，草稿已保留。', 'Pi rejected the follow-up instruction. The draft was kept.'],
  ['任务已变化，追加指令未发送，草稿已保留。', 'The task changed. The follow-up instruction was not sent, and the draft was kept.'],
  ['发送未获确认，草稿已保留。', 'Send was not confirmed. The draft was kept.'],
  ['操作未完成', 'Operation was not completed'],
  ['暂时无法读取子会话历史，请刷新记录重试。', 'Unable to read sub-session history. Refresh the record and try again.'],
  ['暂时读不到原生历史。请重试恢复，或新建对话。', 'Native history could not be read. Retry recovery or start a new chat.'],
  ['读取历史失败。', 'Failed to read history.'],
  ['草稿超过本地恢复上限，刷新前请复制完整文本。', 'This draft exceeds the local recovery limit. Copy the full text before refreshing.'],
  ['草稿仅在本次窗口保留，刷新前请复制完整文本。', 'This draft is kept only in this window. Copy the full text before refreshing.'],
  ['此会话已有任务正在执行，草稿已保留；可以切到其它会话继续。', 'This session already has a task running. The draft was kept, so you can switch to another session.'],
  ['工具写入协调未能就绪，输入已保留；请等待任务结束后，手动重启受影响会话再试。', 'Tool-write coordination is unavailable. The input was kept. Wait for the task to finish, then restart the affected session and try again.'],
  ['清理未完成。请等待清理完成后再试。', 'Cleanup is still in progress. Wait for it to finish, then try again.'],
  ['已记录完成', 'Recorded complete'],
  ['结果报错', 'Result error'],
  ['状态未知', 'Status unknown'],
  ['工具记录格式无法解析', 'Tool record format could not be parsed'],
  ['工具结果关联不完整', 'Tool results are not fully linked'],
  ['工具记录超出摘要预算', 'Tool records exceed the summary budget'],
  ['工具记录超出历史保留窗口', 'Tool records exceed the retained history window'],
  ['历史记录不可用', 'History records are unavailable'],
  ['模型暂不可用', 'Model unavailable'],
  ['暂不可用', 'Unavailable'],
  ['推理不可用', 'Reasoning unavailable'],
  ['还没有读到当前模型', 'The current model has not been read yet'],
  ['推理等级读取失败', 'Failed to read reasoning levels'],
  ['推理等级已过期', 'Reasoning levels are stale'],
  ['推理等级数据无效', 'Reasoning level data is invalid'],
  ['推理等级尚未确认', 'Reasoning levels are not confirmed'],
  ['此模型不支持推理', 'This model does not support reasoning'],
  ['推理能力未知', 'Reasoning capability is unknown'],
  ['Pi 未提供可选思考等级', 'Pi did not provide selectable reasoning levels'],
  [HISTORY_TARGET_TRIMMED, 'The search match is outside the trimmed read-only history. Only recent content is kept, so it cannot be located.'],
  [HISTORY_TARGET_MISSING, 'The search match is not in the current read-only history. It may have been changed or deleted.'],
]);
export function runtimeNoticeText(text) {
  const english = RUNTIME_NOTICE_TEXT.get(text);
  return english ? uiText(text, english) : text;
}

function failureReason(failure) {
  if (!failure) return '';
  const reason = runtimeNoticeText(failure.reason);
  if (!failure.statusCode) return reason;
  return reason + uiText(`（HTTP ${failure.statusCode}）`, ` (HTTP ${failure.statusCode})`);
}

function compactionStatus(result) {
  switch (result?.code) {
    case 'too_small': return uiText('上下文较短，无需压缩。', 'The context is short enough already.');
    case 'already_compacted': return uiText('上下文已压缩，无需重复操作。', 'The context has already been compacted.');
    case 'cancelled': return uiText('上下文压缩已取消。', 'Context compaction was cancelled.');
    case 'completed': return uiText('上下文压缩完成。', 'Context compaction completed.');
    case 'failed': {
      const reason = failureReason(result.failure) || uiText('请检查模型后重试', 'Check the model and try again');
      const retry = result.failure?.retryable ? uiText('请稍后重试。', ' Try again later.') : '';
      return uiText(`上下文压缩失败，${reason}。`, `Context compaction failed. ${reason}.`) + retry;
    }
    case 'unknown': return uiText('上下文压缩结果未确认，请检查会话状态。', 'Compaction is unconfirmed. Check the session status.');
    default: return '';
  }
}

// Only closed projections reach this label. In particular, never interpret
// a raw provider message, stack, request id or arbitrary diagnostic text.
export function generationFailureText(value) {
  const failure = safeFallbackFailure(value);
  const code = failure.statusCode ? uiText(`（HTTP ${failure.statusCode}）`, ` (HTTP ${failure.statusCode})`) : '';
  const prefix = value?.preflight ? uiText('发送失败：', 'Send failed: ') : uiText('生成失败：', 'Generation failed: ');
  const reason = {
    connection_failed: uiText('无法连接模型服务', 'Could not connect to the model service'),
    request_timeout: uiText('模型请求超时', 'The model request timed out'),
    provider_network_error: uiText('模型服务报告网络错误', 'The model service reported a network error'),
  }[failure.detail] || {
    rate_limited: uiText('请求触发限流', 'The model reached its rate limit'),
    auth_error: uiText('供应商认证失败', 'Provider authentication failed'),
    content_blocked: uiText('供应商因内容策略拦截了请求', 'The provider blocked the request under its content policy'),
    request_incompatible: uiText('请求与模型不兼容', 'The request is incompatible with this model'),
    model_config_invalid: uiText('Pi 拒绝了整份模型配置，请检查 models.json 和空 apiKey', 'Pi rejected the entire model configuration. Check models.json for an empty apiKey'),
    model_not_selected: uiText('Pi 没有可用或已选定的模型', 'Pi has no available or selected model'),
    context_overflow: uiText('上下文超出模型上限', 'The model context limit was exceeded'),
    unknown: uiText('供应商未返回可显示的详情', 'No further provider details are available'),
  }[failure.class] || runtimeNoticeText(failure.reason);
  const hint = {
    auth_error: uiText('请检查供应商登录状态或 API Key。', 'Check the provider sign-in or API key.'),
    content_blocked: uiText('请检查并调整请求内容。', 'Review and adjust the request content.'),
    request_incompatible: uiText('请检查模型支持的输入类型。', 'Check the input types this model supports.'),
    context_overflow: uiText('请压缩上下文或缩短输入。', 'Compact the context or shorten the input.'),
    rate_limited: uiText('请稍后再试。', 'Wait a moment before retrying.'),
    quota_exhausted: uiText('请检查供应商余额或额度。', 'Check the provider balance or quota.'),
    provider_unavailable: uiText('请检查网络和供应商服务状态。', 'Check connectivity and provider status.'),
    retryable_provider_error: uiText('请检查供应商服务状态。', 'Check provider status.'),
    model_unavailable: uiText('请检查所选模型是否可用。', 'Check the selected model.'),
    model_config_invalid: uiText('请在供应商设置确认认证方式后重新保存，再重新加载会话配置。', 'Confirm authentication in Providers, save again, then reload the session configuration.'),
    model_not_selected: uiText('请检查供应商登录和 models.json；空 apiKey 会使整份模型配置失效，可在供应商设置确认后重新保存。', 'Check provider sign-in and models.json. An empty apiKey invalidates the entire model configuration; confirm authentication in Providers and save again.'),
    unknown: uiText('请先核对执行结果，避免重复发送。', 'Check what ran before resending.'),
  }[failure.class] || '';
  return prefix + reason + code + (hint ? uiText('。', '. ') + hint : '');
}

export function stoppingRun(record, view) {
  return Boolean(view.pendingStop || record?.item?.activity === 'stopping' || record?.item?.stop?.pending);
}

export function waitingForReply(record, view) {
  return Boolean(!stoppingRun(record, view) && !view.pendingHistory && !view.history
    && record?.waitingForOutput && record.item.lifecycle === 'ready' && !record.item.error
    && !record.approvals.length && !record.retry);
}

const phase = (kind, text = '', runCue = false) => ({ kind, text, runCue });

export function conversationPhase(record, view, {
  blocked, launching, waiting, compacting, compactText, recovery, attributed, fallbackBusy, primaryState,
}) {
  const item = record?.item;
  const failure = record?.generationFailure;
  // A disconnected transport cannot prove current activity.
  if (blocked) return phase('offline');
  if (item?.error === 'cleanup_pending') return phase('error', uiText('清理未完成', 'Cleanup incomplete'));
  if (item?.lifecycle === 'disposing') return phase('closing', uiText('清理中', 'Cleaning up'));
  if (recovery) return phase('error');
  if (item?.lifecycle === 'error') return phase('error', uiText('运行异常，请检查会话状态。', 'Runtime error. Check the session status.'));
  if (compacting) return phase('compacting', compactText);
  if (stoppingRun(record, view)) return phase('stopping', uiText('正在停止', 'Stopping'));
  if (item?.error && item.error !== 'generation_failed') {
    return phase('error', uiText('运行异常，请检查会话状态。', 'Runtime error. Check the session status.'));
  }
  if (launching) return phase('launching', uiText('正在启动…', 'Starting…'), true);
  if (view.pendingHistory) return phase('loading', uiText('读取会话记录…', 'Reading session history…'));
  if (view.autoResuming && !record?.owner) return phase('restoring');
  if (item?.lifecycle === 'starting') return phase('launching', uiText('启动会话…', 'Starting session…'));
  if (!view.history && item?.lifecycle === 'ready') {
    if (record.approvals.length) return phase('approval');
    const retry = record.retry;
    if (retry) {
      const label = retry.waiting ? uiText('等待重试', 'Waiting to retry') : uiText('正在重试', 'Retrying');
      const count = retry.attempt ? ' · ' + retry.attempt + (retry.maxAttempts ? '/' + retry.maxAttempts : '') : '';
      return phase('retry', label + count);
    }
    if (waiting) return phase('waiting', record.activeTurnInput ? '' : uiText('正在处理…', 'Working…'), true);
    if (record.compactionResult && !item.error && !failure?.preflight) {
      const result = record.compactionResult;
      const kind = result.code === 'completed' ? 'compacted'
        : result.code === 'failed' ? 'compaction-failed'
        : result.code === 'cancelled' ? 'compaction-cancelled'
        : result.code === 'unknown' ? 'compaction-unknown' : 'compaction-skipped';
      return phase(kind, compactionStatus(result));
    }
  }
  if (!view.history && (item?.error || failure?.preflight) && record.settled && item.activity !== 'running' && !fallbackBusy) {
    // Only an exact attempt may own an inline error. A preflight with no echo
    // belongs beside the retained input, never under an earlier successful reply.
    return phase('error', attributed() ? '' : generationFailureText(failure), true);
  }
  if (record?.approvalInvalidated && !view.history?.page && item?.activity !== 'running') return phase('interrupted', uiText(
    '上次运行的待审批请求已失效，请核对执行记录。',
    'Pending approvals from the previous run have expired. Check the execution history.'));
  if (view.history?.page) return phase('history', uiText('只读历史正文 · 执行步骤已截断', 'Read-only messages · Execution steps trimmed'));
  if (record?.timelineTruncated || view.history?.execution?.truncated || record?.truncated || view.history?.truncated) {
    return phase('partial');
  }
  if (primaryState?.unknown) return phase('error', uiText(
    '发送结果待核对，请勿重复发送。', 'Delivery is uncertain. Do not resend.'));
  if (primaryState?.turnCount > 0 || primaryState?.live || item?.primaryHistory && !primaryState?.restored) return phase('idle');
  if (!record?.owner && item?.lifecycle === 'dormant' && item.provisional === true && !item.draftUnavailable
    && !item.hasHistory && !view.history && !record.timeline.length && !record.text) return phase('draft');
  if (view.history) return phase('history');
  return phase(item?.activity === 'running' ? 'running' : 'idle');
}
