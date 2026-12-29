import { uiText } from './ui-language.js';
import { checkpointFromHistory } from './task-checkpoint-model.js';
import { mountTaskRecap } from './task-checkpoint-view.js';

// Keep this in step with lib/compaction-command.js. Reject excess paste in
// place: silently cutting an instruction can reverse the user's intent.
const MAX_INSTRUCTIONS = 4096;

// A Classic page only acknowledges the command it submitted. Manual Pi
// lifecycle events have no request ID, so they never confirm a saved entry.
export function createClassicCompaction({ pageId, send, notify, active }) {
  let sequence = 0, pending = null;
  function reset() {
    if (pending?.started) active(false);
    pending = null;
  }
  function reconcile() {
    if (pending && !pending.current()) reset();
  }
  function restore({ recreate = false } = {}) {
    if (pending?.started) {
      active(true);
      return;
    }
    if (!recreate) return;
    pending = { id: pending?.id || null, current: pending?.current || (() => true), started: true };
    active(true);
  }
  function settleIdle({ recover = false } = {}) {
    // A reconnect snapshot can prove the bridge is idle even when this page
    // never saw compaction_start. Ordinary /api/status reads can be older than
    // a just-accepted compact, so they must not drop that admission window.
    if (pending?.sending) return;
    if (!recover && pending?.accepted && !pending.started && !pending.ended) return;
    reset();
  }
  async function start(customInstructions, current, branchEpoch) {
    reconcile();
    if (pending && !pending.ended && (pending.started || pending.sending || pending.accepted)) {
      notify(uiText('正在压缩上下文，请稍候。', 'Compaction is in progress.'), 'warn');
      return { ok: false };
    }
    if (!current()) return { ok: false };
    const id = 'classic-compact-' + pageId + '-' + ++sequence;
    const request = pending = { id, current, sending: true, started: false };
    let result;
    try { result = await send({ type: 'compact', id, branchEpoch, ...(customInstructions?.trim() ? { customInstructions } : {}) }); }
    catch { result = { ok: false, network: true }; }
    // The SSE response may have won the race with the POST acknowledgement.
    if (request.answered) return { ok: true };
    if (pending !== request || !current()) return result;
    request.sending = false;
    request.accepted = result?.ok === true;
    if (!result?.ok) {
      if (!result?.network && !request.started) reset();
      notify(result?.network ? uiText('未确认是否开始压缩，请核对会话状态。', 'Compaction was not confirmed. Check the session.')
        : uiText('未能开始压缩，请确认会话空闲后重试。', 'Could not start compaction. Check that the session is idle.'), 'warn');
    } else if (!request.started && !request.ended) notify(uiText('已请求压缩上下文', 'Compaction requested'), 'info');
    return result;
  }
  function observe(event) {
    if (event._replay) return;
    reconcile();
    if (!pending) return;
    if (event.type === 'compaction_start' && event.reason === 'manual' && !pending.ended) {
      pending.started = true;
      active(true);
    } else if (event.type === 'compaction_end' && event.reason === 'manual' && pending.started) {
      pending.started = false;
      pending.ended = true;
      pending.cancelled = event.aborted === true;
      active(false);
    } else if (event.type === 'response' && event.command === 'compact' && event.id === pending.id) {
      pending.answered = true;
      const cancelled = pending.cancelled || event.aborted;
      reset();
      if (cancelled) notify(uiText('已取消上下文压缩', 'Compaction cancelled'), 'info');
      else if (event.compactionCode === 'too_small') notify(uiText('会话太短，暂时无需压缩。', 'This conversation is too short to compact.'), 'info');
      else if (event.compactionCode === 'already_compacted') notify(uiText('上下文已经压缩。', 'Context already compacted.'), 'info');
      else if (event.success === true) notify(uiText('上下文压缩完成', 'Compaction completed'), 'info');
      else notify(uiText('上下文压缩未完成，请核对会话后重试。', 'Compaction did not complete. Check the session before retrying.'), 'warn');
    }
  }
  return { start, observe, reset, reconcile, restore, settleIdle };
}

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function button(text, action, className = 'btn') {
  const el = node('button', className, text);
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
}

function statusLine() {
  const status = node('div', 'compaction-notice');
  status.setAttribute('role', 'status');
  return status;
}

// Each dialog owns its request. The reused modal card, the selected
// conversation ID and a matching response alone cannot authorize a paint.
export function createCompactionDialogs({ openModal, read, readClassic, subscribe }) {
  let reconcile = null, retireClassic = null;
  function open(target, title, build) {
    if (!target.current()) return;
    const life = new AbortController();
    const current = () => !life.signal.aborted && target.current();
    let unsubscribe;
    openModal((card, close) => {
      const heading = node('h3', '', title);
      heading.id = 'compactionTitle';
      card.append(heading);
      reconcile = () => { if (!current()) close(); };
      unsubscribe = subscribe(reconcile);
      const listen = (event, handler) => document.addEventListener(event, handler, { signal: life.signal });
      for (const name of ['pi-gui:workspace-view', 'pi-gui:session-evidence-context', 'pi-gui:classic-transport']) listen(name, reconcile);
      if (target.owner.conversationId === 'classic-chat') {
        retireClassic = close;
        listen('pi-gui:session-switch', close);
        listen('pi-gui:workspace-generation', close);
      }
      build({ card, close, current, signal: life.signal });
    }, () => {
      life.abort();
      unsubscribe?.();
      reconcile = null;
      retireClassic = null;
    }, { className: 'wide compaction-dialog', labelledBy: 'compactionTitle' });
  }

  function configure(target) {
    open(target, uiText('定向压缩', 'Compact with instructions'), ({ card, close, current }) => {
      const label = node('label', 'compaction-label', uiText('优先保留什么（可选）', 'What should be kept? (optional)'));
      const input = node('textarea', 'modal-input');
      input.id = label.htmlFor = 'compactionInstructions';
      input.rows = 4;
      input.placeholder = uiText('例如，保留回归结论、待验证的假设和禁止修改的范围。',
        'For example, keep test results, open questions and files that must stay unchanged.');
      const status = statusLine();
      status.id = 'compactionInstructionsStatus';
      input.setAttribute('aria-describedby', status.id);
      const actions = node('div', 'modal-actions');
      const cancel = button(uiText('取消', 'Cancel'), close);
      const submit = button(uiText('开始压缩', 'Compact'), async () => {
        if (!current()) return close();
        if (input.readOnly || !validate()) return;
        input.readOnly = true;
        submit.disabled = true;
        cancel.textContent = uiText('关闭', 'Close');
        status.textContent = uiText('正在提交…', 'Submitting…');
        const instructions = input.value.trim() ? input.value : undefined;
        let result;
        try { result = await target.submit(instructions); }
        catch { result = { ok: false, network: true }; }
        if (!current()) return close();
        if (result?.ok) return close();
        status.dataset.state = 'error';
        if (result?.network) {
          status.textContent = uiText('未确认是否开始压缩，请核对会话状态后再试。', 'Compaction was not confirmed. Check the session before retrying.');
          return;
        }
        status.textContent = uiText('未能开始压缩，请确认会话空闲后重试。', 'Could not start compaction. Wait for the session to be idle and retry.');
        cancel.textContent = uiText('取消', 'Cancel');
        input.readOnly = false;
        submit.disabled = false;
        input.focus();
      }, 'btn primary');
      function validate() {
        const over = input.value.length > MAX_INSTRUCTIONS;
        input.setAttribute('aria-invalid', String(over));
        submit.disabled = over;
        status.dataset.state = over ? 'error' : '';
        status.textContent = over ? uiText('压缩说明超过 4096 个字符，请缩短后再提交。', 'Shorten the instructions to 4096 characters or fewer.')
          : uiText('说明仅用于本次压缩。留空时使用默认方式。', 'Instructions apply only to this compaction. Leave blank for the default.');
        return !over;
      }
      input.addEventListener('input', validate);
      validate();
      actions.append(cancel, submit);
      card.append(label, input, status, actions);
    });
  }

  function summaries(target) {
    open(target, uiText('已保存的压缩摘要', 'Saved compaction summaries'), ({ card, close, current, signal }) => {
      const status = statusLine();
      const meta = node('p', 'compaction-meta');
      const text = node('div', 'compaction-text');
      text.tabIndex = 0;
      text.setAttribute('role', 'region');
      text.setAttribute('aria-label', uiText('摘要正文', 'Summary text'));
      const references = node('div', 'compaction-references');
      const feedback = statusLine();
      const actions = node('div', 'modal-actions');
      const older = button(uiText('更早一条', 'Older'), () => summary?.olderEntryId && load(summary.olderEntryId));
      const newer = button(uiText('更新一条', 'Newer'), () => summary?.newerEntryId && load(summary.newerEntryId));
      const refresh = button(uiText('刷新', 'Refresh'), () => load());
      const dismiss = button(uiText('关闭', 'Close'), close);
      actions.append(older, newer, refresh, dismiss);
      card.append(meta, status, text, references, feedback, actions);
      let summary = null, leafId = null, revision = 0;

      function reference(label, entryId) {
        const row = node('div', 'compaction-reference');
        const key = node('code', '', entryId);
        const copy = button(uiText('复制引用', 'Copy reference'), async () => {
          const version = revision;
          if (!current()) return close();
          try {
            await navigator.clipboard.writeText('gui_history_read ' + JSON.stringify({ entryId }));
            if (current() && version === revision) feedback.textContent = uiText('已复制，可粘贴给当前会话的 Agent 回查。', 'Reference copied. Paste it into this conversation to ask the agent to look it up.');
          } catch {
            if (current() && version === revision) feedback.textContent = uiText('复制失败，请手动选择条目编号。', 'Copy failed. Select the entry ID manually.');
          }
        }, 'btn tiny ghost');
        copy.setAttribute('aria-label', label + ' · ' + copy.textContent);
        row.append(node('span', '', label), key, copy);
        references.append(row);
      }

      async function load(entryId) {
        if (!current()) return close();
        const version = ++revision;
        const { owner, branchEpoch } = target;
        const body = { owner, branchEpoch, ...(entryId ? { entryId, leafId } : {}) };
        summary = null;
        meta.textContent = text.textContent = feedback.textContent = '';
        references.replaceChildren();
        if (actions.contains(document.activeElement)) dismiss.focus();
        text.hidden = older.hidden = newer.hidden = older.disabled = newer.disabled = true;
        refresh.disabled = true;
        status.dataset.state = '';
        status.textContent = uiText('正在核对当前分支…', 'Checking the current branch…');
        // The modal card reserves aria-busy for uninterruptible writes.
        // A read must remain dismissible with Escape while Pi is responding.
        text.setAttribute('aria-busy', 'true');
        let result;
        try { result = await read(body, { signal }); }
        catch { result = { ok: false }; }
        if (!current()) return close();
        if (version !== revision) return;
        refresh.disabled = false;
        text.removeAttribute('aria-busy');
        if (!result?.ok || entryId && (result.summary?.entryId !== entryId || result.leafId !== leafId)
          || result.summary !== null && (typeof result.summary?.text !== 'string' || !result.summary.entryId
            || !result.leafId || !['pi', 'extension', 'unknown'].includes(result.summary.source))) {
          status.dataset.state = 'error';
          status.textContent = uiText('无法核对当前分支的摘要，请刷新后重试。', 'Could not verify the current branch. Refresh to try again.');
          return;
        }
        if (!result.summary) {
          status.textContent = uiText('当前分支还没有已保存的压缩摘要。', 'There are no saved compaction summaries on this branch.');
          return;
        }
        summary = result.summary;
        leafId = result.leafId;
        meta.textContent = [summary.newerEntryId ? uiText('当前分支', 'Current branch') : uiText('当前分支最新摘要', 'Latest on this branch'),
          summary.source === 'extension' ? uiText('扩展生成', 'From an extension')
            : summary.source === 'pi' ? uiText('Pi 生成', 'From Pi') : uiText('来源未标注', 'Source not recorded'),
          summary.timestamp && new Date(summary.timestamp).toLocaleString(),
          Number.isSafeInteger(summary.tokensBefore) ? uiText('压缩前 ', 'Before compaction ') + summary.tokensBefore.toLocaleString() + ' tokens' : '',
        ].filter(Boolean).join(' · ');
        status.textContent = summary.truncated ? uiText('正文过长，仅显示开头部分。可复制摘要引用继续回查。', 'Only the beginning is shown. Copy the summary reference to look up more.') : '';
        text.hidden = false;
        text.textContent = summary.text || uiText('（摘要正文为空）', '(Empty summary)');
        text.scrollTop = 0;
        reference(uiText('摘要条目', 'Summary entry'), summary.entryId);
        if (summary.originalEntryId) reference(uiText('保留范围前的消息', 'Message before retained context'), summary.originalEntryId);
        older.disabled = older.hidden = !summary.olderEntryId;
        newer.disabled = newer.hidden = !summary.newerEntryId;
        if (entryId && document.activeElement === dismiss) text.focus();
      }
      void load();
    });
  }
  function recap(target) {
    open(target, uiText('任务回顾', 'Task recap'), ({ card, close, current, signal }) => {
      const loading = node('div', 'task-recap-loading', uiText('正在核对当前分支…', 'Checking the current branch…'));
      loading.setAttribute('role', 'status');
      card.append(loading);
      const owner = target.owner && { ...target.owner };
      const branchEpoch = target.branchEpoch;
      const readHistory = innerSignal => readClassic?.({ owner, branchEpoch }, { signal: innerSignal });
      void Promise.resolve(readHistory(signal)).then(packet => {
        if (!current()) return;
        loading.remove();
        const data = packet?.ok ? checkpointFromHistory(packet) : checkpointFromHistory(null);
        const readSummary = read ? async innerSignal => {
          if (!current()) return null;
          return read({ owner, branchEpoch }, { signal: innerSignal });
        } : null;
        mountTaskRecap({
          card, close, current, signal, data, before: null,
          initialError: packet?.ok !== true,
          historyLabel: uiText('当前 Classic 分支', 'Current Classic branch'),
          readHistory, readSummary,
        });
      }).catch(() => {
        if (!current()) return;
        loading.remove();
        mountTaskRecap({ card, close, current, signal, data: checkpointFromHistory(null), before: null,
          initialError: true, historyLabel: uiText('当前 Classic 分支', 'Current Classic branch'), readHistory, readSummary: null });
      });
    });
  }
  return { configure, summaries, recap, reconcile: () => reconcile?.(), retireClassic: () => retireClassic?.() };
}
