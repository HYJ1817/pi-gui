import { uiText as t } from './ui-language.js';
import { attachmentSendBlocked } from './attachment-types.js';
import { primarySessionPreview } from './session-title.js';

// Stable transcript identity is distinct from the full owner authorizing a
// request. A restarted runtime must never inherit an old request's callbacks.
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, canonical(value[key])])) : value;
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const encode = value => JSON.stringify(canonical(value));
const terminal = status => ['completed', 'failed', 'interrupted'].includes(status);
const names = { codex: 'Codex', pi: 'Pi', claude: 'Claude Code', gemini: 'Gemini CLI', opencode: 'OpenCode' };
const messages = {
  attachments_unsupported: ['此执行器暂不支持附件，原文和附件已保留。', 'Attachments are not supported here. Your draft and attachments are kept.'],
  attachments_unavailable: ['附件尚未就绪或原文件路径不可用，原文和附件已保留。', 'Attachments are not ready or their original files are unavailable. Your draft and attachments are kept.'],
  stale_workspace: ['会话已变化，请重新核对后发送。', 'The conversation changed. Review before sending again.'],
  unknown: ['发送结果待核对，请勿重复发送。', 'Delivery is uncertain. Do not resend.'],
  cleanup_pending: ['回复已保留，进程清理尚未确认。', 'The reply is kept. Process cleanup is not confirmed.'],
  unavailable: ['当前无法发送，请稍后重试。', 'Cannot send right now. Try again later.'],
  invalid_request: ['请选择执行器并输入消息。', 'Choose an executor and enter a message.'],
  permission_denied: ['消息或历史包含当前 Agent 不支持的内容，草稿已保留。', 'This agent cannot accept this message or history. Draft kept.'],
  history_unavailable: ['会话历史未就绪，请稍后重试。', 'History is not ready. Try again shortly.'],
  sensitive_input: ['消息可能含敏感内容，未发送。', 'Message may contain sensitive content. Nothing was sent.'],
  input_limit: ['消息超出原生输入上限，已保留草稿。', 'Message exceeds the native input limit. Draft kept.'],
  secret: ['消息可能含敏感内容，未发送。', 'Message may contain sensitive content. Nothing was sent.'],
  handoff_limit: ['交接内容过长，未发送。', 'History exceeds the transfer limit. Nothing was sent.'],
  model_unavailable: ['模型不可用，请重新选择。', 'Model unavailable. Choose another model.'],
  stopped: ['已停止，消息未发送。', 'Stopped before sending.'],
  cli_not_sent: ['消息未发送，原文已保留。', 'The message was not sent. Your draft is kept.'],
};
const failure = (code, fields = {}) => Object.assign(Error(code), { code, ...fields });
const codeOf = error => Object.hasOwn(messages, error?.code) ? error.code :
  Object.hasOwn(messages, error?.message) ? error.message : 'unavailable';
const bound = binding => {
  try { return binding?.current?.() === true; } catch { return false; }
};

export function primaryAgentBindingKey(binding) {
  if (!binding?.workspace || typeof binding.current !== 'function') throw failure('stale_workspace');
  return encode([binding.workspace, binding.conversationId ?? null, binding.owner?.sessionId ?? binding.recoverySession ?? null, binding.branchEpoch]);
}

async function defaultConfirm(options) {
  const { confirmModal } = await import('./ui/modal.js');
  return confirmModal(options);
}

// No textarea or native Pi state is owned here. accepted:false means there is
// no confirmed acceptance; unknown:true additionally forbids a retry.
export function handoffNotice(counts) {
  const n = counts?.omitted;
  if (!Number.isSafeInteger(n) || n <= 0) return '';
  return t('历史过长，本次交接省略了 ' + n + ' 轮对话。当前消息已完整保留。',
    'History too long. Omitted ' + n + ' exchanges from this handoff. Your current message is intact.');
}

export function createPrimaryAgentChat({ invoke, confirm = defaultConfirm, notify = () => {}, pollMs = 750 } = {}) {
  if (typeof invoke !== 'function') throw TypeError('invoke is required');
  const entries = new Map(), listeners = new Set();
  let disposed = false;
  const ownerKey = binding => encode(binding.owner ?? null);
  function entryFor(binding) {
    const key = primaryAgentBindingKey(binding);
    let entry = entries.get(key);
    if (!entry) {
      if (entries.size >= 64) {
        const oldest = [...entries].find(([, value]) => !value.job && !value.saving && !value.read?.cleanupPending);
        if (!oldest) throw failure('unavailable');
        clearTimeout(oldest[1].timer);
        entries.delete(oldest[0]);
      }
      entry = { key, binding, selection: null, selectionRevision: 0, read: null, job: null, error: '', version: 0,
        commandIds: new Map() };
      entries.set(key, entry);
    }
    if (ownerKey(entry.binding) !== ownerKey(binding)) {
      // A new owner must recover from the server, never an old in-flight read.
      if (!binding.recoverySession) entry.read = null;
      entry.version++;
      entry.restoring = null;
      entry.saving = null;
      entry.retrySelection = false;
      if (entry.job?.sent) entry.job.unknown = true;
    }
    entry.binding = binding;
    return entry;
  }
  function capture(binding) {
    return { ...binding, owner: copy(binding.owner), workspace: copy(binding.workspace) };
  }
  function owns(entry, request) {
    return !disposed && entries.get(entry.key) === entry && ownerKey(entry.binding) === ownerKey(request);
  }
  function stateOf(entry, lightweight = false) {
    const job = entry.job, read = entry.read;
    const unknown = job?.unknown === true || read?.status === 'unknown';
    const live = read?.live ? { ...read.live,
      prompt: read.live.prompt ?? job?.prompt ?? '', execution: read.live.execution ?? job?.selection,
    } : null;
    return copy({
      key: entry.key, conversationId: entry.binding.conversationId ?? null, selectionRevision: entry.selectionRevision, restored: !!read, selection: entry.selection, id: read?.id, revision: read?.revision ?? 0,
      nativeOnly: read?.nativeOnly === true, saving: !!entry.saving,
      needsPiHandoff: read?.needsPiHandoff, turnCount: read?.turns?.length ?? 0,
      sessionPreview: primarySessionPreview({ turns: read?.turns, live, unknown }),
      turns: lightweight ? [] : read?.turns ?? [], live, status: read?.status ?? 'idle',
      busy: !!job || read?.cleanupPending === true || read?.status === 'running' || read?.status === 'unknown',
      running: read?.status === 'running' || job?.phase === 'sending' && !unknown && !job.settled && !job.rejected,
      stopping: job?.stopping === true, cleanupPending: read?.cleanupPending === true,
      preparing: job?.phase === 'preparing', confirming: job?.phase === 'confirming',
      unknown,
      commandId: job?.commandId ?? read?.commandId, error: entry.error,
      nativeInputs: lightweight ? [] : read?.nativeInputs ?? [],
      activeSelection: job?.selection ?? null, draftRevision: job?.draftRevision,
    });
  }
  function publish(entry, code = '') {
    if (disposed) return;
    if (code) entry.error = code;
    const state = stateOf(entry);
    for (const listener of listeners) {
      try { listener(state, entry.key, bound(entry.binding)); } catch { /* Observers cannot settle a request. */ }
    }
    if (code && bound(entry.binding)) {
      try { notify(t(...messages[code]), state); } catch { /* Notification is an observer. */ }
    }
  }
  async function call(method, params, binding) {
    const response = await invoke(method, params, binding);
    if (response?.ok === false) throw failure(response.code || 'unavailable', {
      accepted: response.accepted, acceptance: response.acceptance,
    });
    return response?.ok === true && Object.hasOwn(response, 'result') ? response.result : response;
  }
  function matches(read, job) {
    return read?.commandId === job.commandId || read?.live?.commandId === job.commandId ||
      read?.turns?.some(turn => turn.commandId === job.commandId);
  }
  function apply(entry, read, job = entry.job) {
    if (!read || !Number.isSafeInteger(read.revision) || read.revision < 0 ||
        !Array.isArray(read.turns) || job && !matches(read, job)) return false;
    if (entry.read && read.revision < entry.read.revision) return false;
    const nativeInputs = read.nativeInputs ?? entry.read?.nativeInputs;
    entry.read = copy(read);
    if (nativeInputs) entry.read.nativeInputs = nativeInputs;
    if (entry.selectionRevision === 0 && read.selection !== undefined) entry.selection = copy(read.selection);
    const last = entry.read.turns.at(-1);
    if (last && !read.live && read.status === 'idle' && read.commandId && !read.sendError &&
        (!job || read.revision > job.revision)) entry.commandIds.set(last.turnId, read.commandId);
    for (const turn of entry.read.turns) {
      if (!turn.commandId && entry.commandIds.has(turn.turnId)) turn.commandId = entry.commandIds.get(turn.turnId);
    }
    // A renderer reload can rediscover a still-running server job. Its exact
    // command and current owner permit read/stop, never another submit.
    if (!job && !entry.job && read.status === 'running' && read.commandId &&
        read.live?.commandId === read.commandId) {
      job = entry.job = { commandId: read.commandId, binding: capture(entry.binding),
        selection: copy(read.live.execution ?? entry.selection), prompt: read.live.prompt ?? '',
        revision: read.revision, sent: true, phase: 'sending', accepted: false };
    }
    if (job) {
      const turn = read.turns.findLast(row => row.commandId === job.commandId) ??
        (read.commandId === job.commandId && read.status === 'idle' && !read.live &&
          !read.sendError && read.revision > job.revision && !read.turns.at(-1)?.commandId ? read.turns.at(-1) : null);
      // A pending server job is not a native acknowledgement. Older hosts do
      // not publish live.turnId/accepted, so keep the draft until settlement.
      const nativeAccepted = read.live?.commandId === job.commandId &&
        (read.live.accepted === true || typeof read.live.turnId === 'string' && !!read.live.turnId);
      job.accepted ||= nativeAccepted || !!turn && terminal(turn.status);
      if (nativeAccepted) job.unknown = false;
      job.completed = turn?.status === 'completed';
      if (turn && terminal(turn.status) && !read.live && read.status !== 'running') {
        job.settled = true;
        job.unknown = false;
        job.stopping = false;
        if (!read.cleanupPending && !job.promise) entry.job = null;
      }
      if (!turn && !read.live && read.status === 'idle' &&
          read.sendError && read.sendError !== 'unknown') {
        job.rejected = true;
        job.unknown = false;
        if (!job.promise && !read.cleanupPending) entry.job = null;
      }
    }
    entry.error = read.cleanupPending ? 'cleanup_pending' : read.status === 'unknown' || job?.unknown ? 'unknown' :
      read.sendError ? codeOf({ code: read.sendError }) : '';
    publish(entry);
    return true;
  }
  function schedule(entry) {
    clearTimeout(entry.timer);
    if (disposed || pollMs <= 0 || !entry.job || entry.job.settled || !bound(entry.binding)) return;
    if (entry.job.unknown && (entry.job.retries ?? 0) >= 6) return;
    const delay = entry.job.unknown ? pollMs * 2 ** (entry.job.retries = (entry.job.retries ?? 0) + 1) : pollMs;
    entry.timer = setTimeout(() => { void refresh(entry.binding); }, delay);
  }
  async function reconcile(entry, binding, job) {
    const version = ++entry.version;
    const commandId = job?.sent ? job.commandId : binding.recoverySession && entry.read?.commandId;
    const read = await call('read', commandId ? { commandId } : {}, binding);
    if (!owns(entry, binding) || entry.version !== version || job && entry.job !== job) return false;
    return apply(entry, read, job);
  }
  async function refresh(binding) {
    const entry = entryFor(binding), request = capture(binding);
    if (disposed || !bound(binding)) return stateOf(entry);
    try {
      if (await reconcile(entry, request, entry.job) && !request.recoverySession &&
          entry.retrySelection && !entry.saving && !entry.job && bound(request)) {
        await persistSelection(request, entry.selection);
      }
    }
    catch (error) {
      // Passive discovery can run while native history is still starting.
      if (owns(entry, request) && entry.job?.sent && !entry.job.settled) {
        if (!entry.job.promise && !entry.job.unknown) {
          entry.job.unknown = true;
          publish(entry, 'unknown');
        }
      }
    }
    schedule(entry);
    return stateOf(entry);
  }
  function restore(binding) {
    const entry = entryFor(binding);
    if (entry.restoring) return entry.restoring;
    const pending = refresh(binding).finally(() => {
      if (entry.restoring === pending) entry.restoring = null;
    });
    return entry.restoring = pending;
  }
  async function readyForPi(binding) {
    const entry = entryFor(binding), revision = entry.selectionRevision;
    if (!entry.read) await restore(binding);
    if (revision !== entry.selectionRevision || !owns(entry, binding) || !bound(binding)) return false;
    const saving = entry.saving || (entry.retrySelection && !entry.selection && persistSelection(binding, null));
    if (saving && !await saving) return false;
    if (!owns(entry, binding) || !bound(binding) || !entry.read || entry.selection ||
        revision !== entry.selectionRevision || stateOf(entry, true).busy) {
      if (owns(entry, binding)) publish(entry, entry.read ? 'stale_workspace' : 'history_unavailable');
      return false;
    }
    return true;
  }
  function result(job, extra = {}) {
    return { handled: true, accepted: job.accepted === true, completed: job.completed === true,
      commandId: job.commandId, draftRevision: job.draftRevision, ...extra };
  }
  async function run(entry, job, text) {
    const request = job.binding;
    try {
      const saving = entry.saving || (entry.retrySelection && persistSelection(request, job.selection));
      if (saving && (!await saving || entry.selectionRevision !== job.selectionRevision || !bound(request))) {
        throw failure('stale_workspace');
      }
      const plan = await call('prepare', { prompt: job.message, selection: job.selection }, request);
      if (!owns(entry, request) || !bound(request) || job.cancelled ||
          entry.selectionRevision !== job.selectionRevision) throw failure('stale_workspace');
      if (!plan?.proof || typeof plan.contextText !== 'string') throw failure('unavailable');
      if (job.selection.permission === 'full') {
        const notice = handoffNotice(plan.contextCounts);
        if (notice) {
          try { notify(notice); } catch { /* Notifications are observers. */ }
        }
      } else {
        job.phase = 'confirming';
        publish(entry);
        const approved = await confirm({
          title: t('确认发送', 'Confirm send'),
          source: names[job.selection.agent] || job.selection.agent,
          message: t('将当前问题及以下上下文发给所选模型服务，可能产生额度消耗和费用。',
            'Send this question and the context below to the selected model service. Quota and charges may apply.'),
          context: plan.contextText,
          details: [{ label: t('本次问题', 'Question'), text },
            { label: t('模型', 'Model'), text: job.selection.model }],
          risk: typeof plan.summary === 'string' ? plan.summary : plan.summary &&
            Number.isSafeInteger(plan.summary.included) && Number.isSafeInteger(plan.summary.omitted)
            ? t(`包含 ${plan.summary.included} 段历史，遗漏 ${plan.summary.omitted} 段。`,
              `${plan.summary.included} history groups included, ${plan.summary.omitted} omitted.`) : '',
          okText: t('确认发送并使用额度', 'Send and use quota'),
        });
        if (approved !== true || job.cancelled) return result(job, { cancelled: true });
      }
      if (!owns(entry, request) || !bound(request) || entry.selectionRevision !== job.selectionRevision) {
        throw failure('stale_workspace');
      }
      job.phase = 'sending';
      job.sent = true;
      publish(entry);
      schedule(entry);
      const read = await call('submit', { commandId: job.commandId, prompt: job.message,
        selection: job.selection, proof: plan.proof, confirm: true }, request);
      if (!owns(entry, request)) return result(job, { unknown: true, error: 'stale_workspace' });
      // Invalidate reads begun before this authoritative submit receipt.
      ++entry.version;
      if (!apply(entry, read, job)) throw failure('unknown');
      if (job.rejected) return result(job, { error: entry.error, cleanupPending: read.cleanupPending === true });
      if (entry.job === job && !job.settled && !read.live) throw failure('unknown');
      return result(job, { cleanupPending: read.cleanupPending === true });
    } catch (error) {
      if (!owns(entry, request)) return result(job, { unknown: job.sent === true, error: 'stale_workspace' });
      const unsent = !job.sent || error?.accepted === false || error?.acceptance === 'not_sent';
      if (!unsent) {
        job.unknown = true;
        publish(entry, 'unknown');
        try { await reconcile(entry, request, job); } catch { /* Keep the original unknown command locked. */ }
      } else {
        job.rejected = true;
        publish(entry, codeOf(error));
      }
      return result(job, { unknown: job.unknown === true, error: entry.error,
        cleanupPending: entry.read?.cleanupPending === true });
    } finally {
      job.promise = null;
      if (!job.sent || (job.rejected || job.settled) && !entry.read?.cleanupPending) {
        if (entry.job === job) entry.job = null;
      }
      publish(entry);
      schedule(entry);
    }
  }
  function submit({ binding, text, attachments = [], message, draftRevision } = {}) {
    const entry = entryFor(binding);
    if (entry.job?.promise && entry.job.prompt === text && entry.job.draftRevision === draftRevision &&
        !entry.job.settled && !entry.job.rejected) return entry.job.promise;
    const denied = code => {
      publish(entry, code);
      return Promise.resolve({ handled: true, accepted: false, error: code, draftRevision });
    };
    if (disposed || !bound(binding)) return denied('stale_workspace');
    if (!Array.isArray(attachments) || attachments.length && entry.selection?.permission !== 'full') {
      return denied('attachments_unsupported');
    }
    if (attachments.length && (typeof message !== 'string' || !message.trim() || attachments.some(a =>
      !a || a.loading || attachmentSendBlocked(a) || typeof a.path !== 'string' || !a.path || !message.includes(a.path)))) {
      return denied('attachments_unavailable');
    }
    if (entry.job || entry.read?.cleanupPending || entry.read?.status === 'running' || entry.read?.status === 'unknown') {
      return denied(entry.read?.cleanupPending ? 'cleanup_pending' : 'unknown');
    }
    if (!entry.selection || typeof text !== 'string' || !text.trim() && !attachments.length) return denied('invalid_request');
    const job = entry.job = { binding: capture(binding), commandId: globalThis.crypto.randomUUID(),
      selection: copy(entry.selection), selectionRevision: entry.selectionRevision,
      revision: entry.read?.revision ?? 0, draftRevision, prompt: text, message: attachments.length ? message : text,
      phase: 'preparing', accepted: false };
    entry.error = '';
    job.promise = Promise.resolve().then(() => run(entry, job, text));
    publish(entry);
    return job.promise;
  }
  async function interrupt(binding) {
    const entry = entryFor(binding), job = entry.job;
    if (!job) return { handled: false };
    if (!job.sent) { job.cancelled = true; publish(entry); return { handled: true, requested: true }; }
    if (job.stopping) return job.stopPromise;
    // Selection may have changed; only the captured request owns this stop.
    job.stopping = true;
    job.stopPromise = Promise.resolve().then(async () => {
      try {
        const request = binding.recoverySession ? capture(binding) : job.binding;
        const response = await call('interrupt', { commandId: job.commandId }, request);
        const read = Number.isSafeInteger(response?.revision) && Array.isArray(response.turns);
        if (owns(entry, request) && entry.job === job && read) {
          ++entry.version;
          apply(entry, response, job);
        }
        if (owns(entry, request) && entry.job === job && response?.requested !== true) {
          if (!read) { job.stopping = false; publish(entry, 'unknown'); }
        }
        return { handled: true, requested: read || response?.requested === true };
      } catch {
        if (owns(entry, binding)) { job.stopping = false; publish(entry, 'unknown'); }
        return { handled: true, requested: false };
      } finally { schedule(entry); }
    });
    publish(entry);
    return job.stopPromise;
  }
  async function cleanup(binding) {
    const entry = entryFor(binding), request = binding.recoverySession ? capture(binding) : entry.job?.binding ?? capture(binding);
    if (!entry.read?.cleanupPending || !bound(binding)) return stateOf(entry);
    try {
      const commandId = entry.job?.commandId ?? entry.read.commandId;
      const read = await call('cleanup', { ...(entry.read.id && { id: entry.read.id }),
        ...(commandId && { commandId }) }, request);
      if (owns(entry, request) && Array.isArray(read?.turns)) {
        ++entry.version;
        if (apply(entry, read)) return stateOf(entry);
      }
      await reconcile(entry, request, entry.job);
    } catch { if (owns(entry, request)) publish(entry, 'cleanup_pending'); }
    return stateOf(entry);
  }
  async function persistSelection(binding, selection) {
    const entry = entryFor(binding), request = capture(binding);
    if (disposed || !bound(request)) return false;
    const revision = entry.selectionRevision;
    // Serialize writes for this owner. A late acknowledgement must not change
    // the local choice, including an explicit switch back to project Pi.
    const save = async () => {
      if (!owns(entry, request) || !bound(request) || revision !== entry.selectionRevision) return false;
      try {
        await call('select', { selection: copy(selection) }, request);
        if (owns(entry, request) && revision === entry.selectionRevision) entry.retrySelection = false;
        return true;
      } catch (error) {
        if (owns(entry, request) && revision === entry.selectionRevision) {
          entry.retrySelection = true;
          publish(entry, codeOf(error));
        }
        return false;
      }
    };
    const pending = (entry.saving || Promise.resolve()).then(save).finally(() => {
      if (entry.saving === pending) { entry.saving = null; publish(entry); }
    });
    return entry.saving = pending;
  }
  return {
    recoveryBinding(binding) {
      // A dormant snapshot may have no execution epoch. The only usable epoch
      // is the one that admitted this exact command in this native session.
      let candidate = null;
      for (const entry of entries.values()) {
        if (!entry.job?.sent && !(entry.read?.cleanupPending && entry.read.commandId)) continue;
        const captured = { ...binding, branchEpoch: entry.binding.branchEpoch };
        if (entry.key !== primaryAgentBindingKey(captured)) continue;
        if (candidate) return null;
        candidate = captured;
      }
      return candidate;
    },
    select(binding, selection) {
      const entry = entryFor(binding);
      if (disposed || !bound(binding)) return false;
      if (selection !== null && (!names[selection?.agent] || typeof selection.model !== 'string' || !selection.model)) return false;
      entry.selection = copy(selection);
      entry.selectionRevision++;
      publish(entry);
      return true;
    },
    snapshot: binding => stateOf(entryFor(binding)),
    status: binding => stateOf(entryFor(binding), true),
    submit, interrupt, refresh, restore, readyForPi, cleanup, persistSelection,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() {
      disposed = true;
      for (const entry of entries.values()) clearTimeout(entry.timer);
      listeners.clear();
      // In-flight commands are not cancelled or resent by view disposal.
      entries.clear();
    },
  };
}
