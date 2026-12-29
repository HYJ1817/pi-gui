/* Controlled “fill, never send” bridge for review feedback.
 *
 * It only targets the composer that is already visible for the focused
 * conversation. Existing text is preserved by appending, and an `input` event
 * is dispatched so the existing classic/runtime draft owners persist it.
 */
import { el, S } from './state.js';
import { gitConversationScope } from './api.js';
import { runtimeComposerInput, workspaceView } from './ui/workspace-surface.js';
import { runtimeStore, runtimeSubmissionPending } from './runtime-state.js';
import { projectRuntimeDraftKey } from './runtime-draft.js';

const SEPARATOR = '\n\n';

function sharedConversation(input) {
  return input && input.closest?.('.runtime-conversation[data-conversation-id]');
}

function fillTextarea(input, text, extra) {
  if (!input || input.disabled || input.readOnly) return { ok: false, error: '当前输入框不可写入。' };
  if (!text) return { ok: false, error: '没有可填入的审查意见。' };
  const original = String(input.value || '');
  const appended = Boolean(original.trim());
  /* Never rewrite the user's draft, including trailing whitespace. */
  const prefix = original ? original + SEPARATOR : '';
  const limit = Number(input.maxLength) > 0 ? Number(input.maxLength) : 256 * 1024;
  if (prefix.length + text.length > limit) {
    return { ok: false, error: '原草稿加上审查意见超过输入框上限，已保留审查意见供复制。' };
  }
  // Use the native setter so framework/value trackers observe this assignment
  // just like a paste. The explicit input event keeps the existing draft owner.
  const TextArea = input.ownerDocument?.defaultView?.HTMLTextAreaElement;
  const proto = TextArea && input instanceof TextArea ? TextArea.prototype : null;
  const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(input, prefix + text);
  else input.value = prefix + text;
  try {
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } catch {
    /* The draft owner may not be installed in a headless test. */
  }
  input.focus();
  try {
    input.setSelectionRange(input.value.length, input.value.length);
  } catch {
    /* Selection APIs are optional in a minimal DOM. */
  }
  return { ok: true, appended, ...extra };
}

// A first-message draft has a registered workspace but no running Agent.
// Only an explicit quote from a Diff read for this very draft may target it.
export function reviewProjectDraft() {
  const id = gitConversationScope();
  const record = id && runtimeStore.get(id);
  const item = record?.item;
  if (!item || item.conversationId !== id || !item.workspace?.projectId || record.owner
      || item.lifecycle !== 'dormant' || item.activity !== 'idle'
      || item.projectDraft !== true || item.provisional !== true || item.hasHistory !== false
      || item.nativeSessionId || item.error || runtimeSubmissionPending(id)) return null;
  const key = projectRuntimeDraftKey(item);
  return key && { key, backendEpoch: runtimeStore.backendEpoch(), projectId: item.workspace.projectId };
}

export function fillReviewComposer(text, { projectDraft = null } = {}) {
  const view = workspaceView();
  if (view === 'chat') {
    if (!S.hasProject || S.switching || S.stopping || S.submitting || S.bridgeState !== 'ready') {
      return { ok: false, error: '当前会话尚未就绪，已保留审查意见供复制。' };
    }
    if (projectDraft || gitConversationScope()) {
      return { ok: false, error: '当前是并行会话视图，未找到对应的经典输入框。' };
    }
    return fillTextarea(el.input, text, { target: 'classic' });
  }

  if (view !== 'runtime') {
    return { ok: false, error: '当前不在可填写的会话视图。' };
  }
  const id = gitConversationScope();
  if (!id) return { ok: false, error: '无法确定当前并行会话，已保留审查意见供复制。' };
  const record = runtimeStore.get(id);
  if (projectDraft) {
    const current = reviewProjectDraft();
    if (!current || current.key !== projectDraft.key || current.backendEpoch !== projectDraft.backendEpoch
        || current.projectId !== projectDraft.projectId) {
      return { ok: false, error: '项目草稿已变化，请刷新差异后重新选择。' };
    }
  } else if (!record?.owner) {
    return { ok: false, error: '当前并行会话没有可用的 Agent，已保留审查意见供复制。' };
  } else if (record.item?.lifecycle !== 'ready' || record.item?.activity === 'stopping') {
    return { ok: false, error: '当前并行会话未就绪或正在停止，已保留审查意见供复制。' };
  }
  const input = runtimeComposerInput();
  const root = sharedConversation(input);
  if (!root || root.dataset.conversationId !== id) {
    return { ok: false, error: '当前并行会话身份不一致，未填入输入框。' };
  }
  return fillTextarea(input, text, { target: 'runtime', conversationId: id });
}
