import { htmlWidgetAction } from './api.js';
import { uiText } from './ui-language.js';
import { projectHtmlArtifactReference } from './html-artifact-model.js';
import { widgetJson, validWidgetState, validWidgetMessage, widgetRequestId } from './html-widget-contract.js';

const STATE_EVENT = 'pi-gui:html-widget-state';
const random = view => Array.from(view.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
const failure = code => ({ ok: false, code });
const UNSUPPORTED = 'secure_files_unsupported';

export function unsupportedWidgetStorageText() {
  return uiText('当前平台或磁盘不支持保存交互组件。需要 Windows x64 和本机固定 NTFS 磁盘。可改用文字或普通图表，图表无法保存状态或向助手提交数据。',
    'This platform or drive cannot save widgets. They require Windows x64 and a fixed local NTFS drive. Use text or a regular chart without saved state or submissions to the assistant.');
}

/** The conversation/viewer owns this controller. A secondary Surface only
 * borrows its DOM and visibility; it never becomes a state or session owner. */
export function createHtmlWidgetController({ reference, scope, document: doc, isCurrent,
  request = htmlWidgetAction, post, onWidget = () => {}, onState = () => {}, report = () => {}, onRetry = () => {},
  onPendingSubmissions = () => {} }) {
  const view = doc.defaultView, id = reference.widgetId, instanceId = random(view);
  const scopeKey = JSON.stringify([scope?.conversationId || '', scope?.sessionId || '',
    Object.entries(scope?.owner || {}).sort(([a], [b]) => a.localeCompare(b))]);
  let artifact = reference, latest = reference, state = null, generation = 0, disposed = false;
  let visible = false, ready = false, timer = null, syncing = false, failedSubmit = null, retrying = false;
  let writes = Promise.resolve(), pending = 0, lastTelemetry = -Infinity;
  const requests = new Set(), commandIds = new Set(), commands = new Map();
  const failedSubmissions = new Map();
  let durablePending = [], submitting = false, receiptRevision = 0;
  let submissionNotice = null;
  let storageUnsupported = false, dismissStorageNotice = null;
  function reportSubmission(requestId, text) {
    submissionNotice = { requestId, dismiss: report(text) };
  }
  function clearSubmissionNotice() {
    if (typeof submissionNotice?.dismiss === 'function') submissionNotice.dismiss();
    submissionNotice = null;
  }
  const alive = () => !disposed && isCurrent();
  const readOnly = () => artifact.id !== latest.id;
  function retryCandidate() {
    failedSubmit = [...failedSubmissions.values()].at(-1)?.fields || null; onRetry(Boolean(failedSubmit));
  }
  function stopStorage() {
    if (storageUnsupported) return;
    storageUnsupported = true;
    view.clearTimeout(timer); timer = null;
    // A transport failure may have preceded the storage error. Retire the
    // retry control without losing the submissions that still lack receipts.
    const unresolved = [...failedSubmissions.values()].filter(item => item.uncertain);
    failedSubmissions.clear(); retryCandidate(); clearSubmissionNotice();
    if (unresolved.length) markUnknown(unresolved.map(item => item.fields));
    dismissStorageNotice = report(unsupportedWidgetStorageText());
    // Sync and toolbar retry have no corresponding iframe request to reject.
    if (ready) post({ action: 'storage-unsupported' });
  }
  const isUnknown = requestId => durablePending.some(item => item.requestId === requestId && item.status === 'unknown');
  const blocked = value => failure(value.action === 'submit' && isUnknown(value.requestId) ? 'widget_submission_unknown' : UNSUPPORTED);
  const envelope = () => ({ state: widgetJson(state.state), revision: state.revision });
  const noticeFor = (code, fallback) => code === 'widget_state_conflict' ? '状态已在另一视图更新，请检查后重试。'
    : code === 'widget_state_quota' ? '组件数据已达上限。'
    : code === 'widget_historical_readonly' || code === 'widget_read_only' ? '正在查看历史版本，请返回最新版本后操作。'
    : code === 'widget_submission_unknown' ? '提交结果待确认，数据已保留。'
    : code === 'widget_unavailable' ? '暂时无法完成操作，请重试。'
    : code === 'widget_submission_limit' ? '提交次数已达上限。'
    : code === 'widget_submission_conflict' ? '提交内容与先前请求不一致。'
    : fallback;
  function settleFrame(requestId, ok) {
    if (alive() && ready && widgetRequestId(requestId)) post({ action: 'settled', requestId, ok,
      ...(!ok ? { code: 'widget_submission_unknown' } : {}) });
  }
  const snapshot = () => {
    if (state && ready && alive()) post({ action: 'snapshot', state: envelope(), readOnly: readOnly() });
  };
  function adopt(value, broadcast = false) {
    if (!validWidgetState(value) || (state && value.revision < state.revision)) return false;
    const changed = !state || value.revision > state.revision;
    state = { state: widgetJson(value.state), revision: value.revision };
    if (changed) {
      snapshot(); onState(envelope());
      if (broadcast) doc.dispatchEvent(new view.CustomEvent(STATE_EVENT, { detail: {
        scopeKey, id, schema: artifact.stateSchema, state: envelope(), source: instanceId,
      } }));
    }
    return true;
  }
  function shared(event) {
    const value = event.detail;
    if (!alive() || !state || value?.scopeKey !== scopeKey || value.id !== id
      || value.schema !== artifact.stateSchema || value.source === instanceId) return;
    if (value.state?.revision > state.revision) adopt(value.state);
  }
  doc.addEventListener(STATE_EVENT, shared);
  async function call(action, fields = {}, expectedGeneration = generation) {
    if (!alive() || expectedGeneration !== generation) return failure('widget_disposed');
    const controller = new AbortController(); requests.add(controller);
    const timeout = view.setTimeout(() => controller.abort(), 12000);
    try {
      const result = await request({ action, scope, id, artifactId: artifact.id, instanceId, ...fields }, { signal: controller.signal });
      if (!alive() || expectedGeneration !== generation) return failure('widget_disposed');
      if (state && result?.ok === false && result.code === UNSUPPORTED) stopStorage();
      return result;
    } catch { return { ...failure('widget_unavailable'), network: true }; }
    finally { view.clearTimeout(timeout); requests.delete(controller); }
  }
  function widgetInfo(value) {
    const next = projectHtmlArtifactReference(value?.latest);
    if (value?.id !== id || next?.widgetId !== id || !Array.isArray(value.versions) || value.versions.length > 128) return false;
    const versions = value.versions.map(projectHtmlArtifactReference);
    if (versions.some(ref => !ref || ref.widgetId !== id) || !versions.some(ref => ref.id === next.id)) return false;
    if (next.widgetVersion >= latest.widgetVersion) latest = next;
    snapshot(); onWidget({ id, title: typeof value.title === 'string' ? value.title.slice(0, 160) : next.title, latest, versions });
    return true;
  }
  function pendingSubmissions(values) {
    if (!Array.isArray(values) || values.length > 8) return;
    const next = [];
    for (const item of values) {
      if (!widgetRequestId(item?.requestId) || typeof item.summary !== 'string' || !item.summary.trim()
        || item.summary.length > 240 || typeof item.artifactId !== 'string' || !/^[a-f0-9]{64}$/.test(item.artifactId)
        || !['accepted', 'queued', 'unknown'].includes(item.status)) return;
      let data; try { data = widgetJson(item.data); } catch { return; }
      next.push({ requestId: item.requestId, summary: item.summary, artifactId: item.artifactId, status: item.status, data });
    }
    durablePending = next;
    for (const item of next) {
      failedSubmissions.delete(item.requestId);
      settleFrame(item.requestId, item.status !== 'unknown');
    }
    // The receipt list now owns this status. An unrelated write or viewer
    // error may have replaced our notice in the meantime.
    if (submissionNotice && !failedSubmissions.has(submissionNotice.requestId)) clearSubmissionNotice();
    retryCandidate();
    onPendingSubmissions(next);
  }
  function markUnknown(submissions) {
    const next = durablePending.filter(item => !submissions.some(value => value.requestId === item.requestId));
    for (const fields of submissions) next.push({ ...fields, artifactId: artifact.id, status: 'unknown' });
    pendingSubmissions(next.slice(-8));
  }
  function collectCommands(values) {
    if (!Array.isArray(values) || values.length > 8 || readOnly()) return;
    for (const item of values) {
      if (!widgetRequestId(item?.requestId) || typeof item.code !== 'string'
        || new TextEncoder().encode(item.code).length > 8192 || commandIds.has(item.requestId) || commands.size >= 4) continue;
      commandIds.add(item.requestId);
      while (commandIds.size > 128) commandIds.delete(commandIds.values().next().value);
      commands.set(item.requestId, { code: item.code, timer: null, generation });
    }
    flushCommands();
  }
  function flushCommands() {
    if (!alive() || !visible || !ready || readOnly()) return;
    for (const [requestId, item] of commands) {
      if (item.timer !== null) continue;
      item.timer = view.setTimeout(() => {
        commands.delete(requestId);
        void call('run-result', { requestId, result: { ok: false, code: 'timeout' } }, item.generation);
      }, 3000);
      post({ action: 'run', requestId, code: item.code });
    }
  }
  function schedule() {
    view.clearTimeout(timer); timer = null;
    if (!storageUnsupported && alive() && visible && state) timer = view.setTimeout(() => { timer = null; void sync(); }, 3000);
  }
  async function sync() {
    if (storageUnsupported || !alive() || !visible || !state || syncing) return;
    syncing = true; const captured = generation, receiptsAtStart = receiptRevision;
    try {
      const result = await call('sync', {}, captured);
      if (captured !== generation || !alive() || storageUnsupported) return;
      if (result?.ok === true && validWidgetState(result.state)) {
        // While Pi admits a submit, the durable marker has no final status.
        // An overlapping sync can return it as unknown, even after the ACK.
        if (!submitting && receiptsAtStart === receiptRevision) pendingSubmissions(result.pendingSubmissions);
        adopt(result.state);
        if (widgetInfo(result.widget)) collectCommands(result.commands);
      }
    } finally { syncing = false; schedule(); }
  }
  function response(requestId, result) {
    if (!alive() || !ready) return;
    const code = typeof result?.code === 'string' && /^[a-z0-9_]{1,80}$/.test(result.code) ? result.code : 'widget_failed';
    post({ action: 'response', requestId, ok: result?.ok === true,
      ...(state ? { state: envelope() } : {}), ...(result?.ok === true && result.receipt ? { receipt: result.receipt } : {}),
      ...(result?.ok === true ? {} : { code }) });
  }
  async function submit(fields, captured = generation) {
    if (readOnly()) return failure('widget_read_only');
    if (isUnknown(fields.requestId)) return failure('widget_submission_unknown');
    submitting = true;
    let result;
    try { result = await call('submit', fields, captured); }
    finally { submitting = false; receiptRevision++; }
    if (captured !== generation || !alive()) return failure('widget_disposed');
    const receipt = result?.receipt;
    if (result?.code === 'widget_submission_unknown' || result?.ok === false
      && (result.submissionUnknown === true || storageUnsupported && result.network === true)) {
      markUnknown([fields]);
      return failure('widget_submission_unknown');
    }
    if (result?.ok === true && ['accepted', 'queued'].includes(receipt?.status) && receipt.requestId === fields.requestId) {
      failedSubmissions.delete(fields.requestId); retryCandidate();
      // A retry already in flight can still confirm this exact submission.
      if (isUnknown(fields.requestId)) pendingSubmissions(durablePending.filter(item => item.requestId !== fields.requestId));
      settleFrame(fields.requestId, true);
      if (!storageUnsupported) reportSubmission(fields.requestId, receipt.status === 'queued' ? '已排队发送给 Agent。' : '已发送给 Agent。');
      return { ok: true, receipt: { status: receipt.status, requestId: receipt.requestId } };
    }
    if (storageUnsupported) return blocked({ action: 'submit', requestId: fields.requestId });
    const previous = failedSubmissions.get(fields.requestId);
    if (failedSubmissions.size < 8 || previous) failedSubmissions.set(fields.requestId, {
      fields, uncertain: previous?.uncertain || result?.network === true,
    });
    retryCandidate();
    reportSubmission(fields.requestId, noticeFor(result?.code, '发送未完成，数据已保留。请重试。'));
    return result?.ok === true ? failure('widget_invalid_receipt') : result;
  }
  function handle(value) {
    if (!alive() || !state || !ready || !validWidgetMessage(value)) return false;
    const captured = generation;
    if (value.action === 'telemetry') {
      const now = view.performance.now();
      if (now - lastTelemetry >= 1000) { lastTelemetry = now; void call('telemetry', { errors: value.errors }, captured); }
      return true;
    }
    if (value.action === 'run-result') {
      const item = commands.get(value.requestId);
      if (item?.timer !== null && item?.generation === generation) {
        view.clearTimeout(item.timer); commands.delete(value.requestId);
        void call('run-result', { requestId: value.requestId, result: widgetJson(value.result) }, captured);
      }
      return true;
    }
    if (value.action === 'scroll') return false; // The viewer owns presentation.
    if (storageUnsupported) { response(value.requestId, blocked(value)); return true; }
    if (readOnly()) { report('正在查看历史版本，请返回最新版本后操作。'); response(value.requestId, failure('widget_read_only')); return true; }
    if (pending >= 8 || retrying || value.action === 'submit' && failedSubmissions.size >= 8 && !failedSubmissions.has(value.requestId)) {
      response(value.requestId, failure('widget_busy')); return true;
    }
    pending++;
    const work = async () => {
      if (!alive() || captured !== generation) return;
      let result;
      if (storageUnsupported) result = blocked(value);
      else if (readOnly()) result = failure('widget_read_only');
      else if (value.action === 'submit') result = await submit({ requestId: value.requestId, summary: value.summary, data: widgetJson(value.data) }, captured);
      else {
        result = await call('state', { expectedRevision: state.revision,
          ...(value.action === 'state-set' ? { value: widgetJson(value.value) } : { patch: widgetJson(value.patch) }) }, captured);
        if (captured !== generation || !alive()) return;
        if (!storageUnsupported && result?.code === 'widget_state_conflict') {
          const refreshed = await call('read', {}, captured);
          if (captured !== generation || !alive()) return;
          if (refreshed?.ok === true && validWidgetState(refreshed.state)) { adopt(refreshed.state); widgetInfo(refreshed.widget); }
        }
        if (validWidgetState(result?.state)) adopt(result.state, true);
        if (result?.ok === true && !validWidgetState(result.state)) result = failure('widget_invalid_state');
        if (result?.ok !== true) {
          if (storageUnsupported) result = failure(UNSUPPORTED);
          else report(noticeFor(result?.code, '状态未保存，请检查最新内容后重试。'));
        }
      }
      if (captured === generation) response(value.requestId, result);
    };
    writes = writes.then(work, work).catch(() => {
      if (captured === generation) response(value.requestId, failure('widget_failed'));
    }).finally(() => { pending--; });
    return true;
  }
  function reset() {
    ++generation; ready = false; state = null;
    storageUnsupported = false;
    if (typeof dismissStorageNotice === 'function') dismissStorageNotice();
    dismissStorageNotice = null;
    view.clearTimeout(timer); timer = null;
    for (const controller of requests) controller.abort();
    for (const item of commands.values()) view.clearTimeout(item.timer);
    commands.clear(); failedSubmissions.clear(); failedSubmit = null; onRetry(false); clearSubmissionNotice();
  }
  return {
    async hydrate(next) {
      reset(); artifact = next; const captured = generation;
      const result = await call('read', {}, captured);
      if (captured !== generation || !alive()) return null;
      if (result?.ok === false && result.code === UNSUPPORTED) return failure(UNSUPPORTED);
      if (result?.ok !== true || !validWidgetState(result.state)) return null;
      if (!widgetInfo(result.widget) || !adopt(result.state)) return null;
      pendingSubmissions(result.pendingSubmissions);
      collectCommands(result.commands); schedule();
      return { id, version: artifact.widgetVersion, state: envelope(), readOnly: readOnly() };
    },
    handle, sync,
    setLatest(next) { if (next.widgetId === id && next.widgetVersion >= latest.widgetVersion) { latest = next; snapshot(); } },
    setReady(next) {
      ready = next;
      if (ready && storageUnsupported) post({ action: 'storage-unsupported' });
      if (ready) { snapshot(); flushCommands(); }
    },
    setVisible(next) {
      const becameVisible = next && !visible; visible = next; schedule(); flushCommands();
      if (becameVisible && state) void sync();
    },
    async retry() {
      if (storageUnsupported || !alive() || !failedSubmit || retrying || pending || readOnly()) return false;
      retrying = true;
      try { return (await submit(failedSubmit))?.ok === true; } finally { retrying = false; }
    },
    readOnly, dispose() { if (disposed) return; disposed = true; reset(); doc.removeEventListener(STATE_EVENT, shared); },
  };
}
