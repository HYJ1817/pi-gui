// Serialized into the already restricted opaque realm, before model HTML.
// Inline run scripts have exactly that realm's capabilities; no eval, host
// handles or network are added. Timeouts are cooperative, not a CPU sandbox.
export function installHtmlWidgetRuntime(view, configuration, post, cloneJson) {
  const { widget, hostOrigin, id, nonce } = configuration;
  if (!widget) return null;
  const doc = view.document;
  const receive = view.addEventListener.bind(view), remove = view.removeEventListener.bind(view);
  const setTimer = view.setTimeout.bind(view), clearTimer = view.clearTimeout.bind(view);
  const raf = view.requestAnimationFrame.bind(view), scrollTo = view.scrollTo.bind(view);
  const create = doc.createElement.bind(doc);
  const clone = value => cloneJson(value, 65536);
  const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  const random = () => Array.from(view.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  let state = clone(widget.state.state), revision = widget.state.revision, readOnly = widget.readOnly === true;
  let disposed = false, storageUnsupported = false, mutation = Promise.resolve(), telemetryTimer = null;
  const pending = new Map(), listeners = new Set(), failedSends = new Map(), errors = new Map(), runs = new Map();
  const error = code => Object.assign(new Error(
    code === 'widget_read_only' || code === 'widget_historical_readonly' ? '正在查看历史版本，请返回最新版本后操作。'
      : code === 'widget_state_conflict' || code === 'widget_revision_conflict' ? '状态已在另一视图更新，请检查后重试。'
      : code === 'widget_submission_unknown' ? '提交结果待确认，数据已保留。'
      : code === 'widget_state_quota' ? '组件数据已达上限。'
      : code === 'widget_state_invalid' || code === 'widget_invalid_state' ? '组件数据无效。'
      : code === 'widget_timeout' ? '操作超时，请重试。'
      : code === 'widget_busy' ? '请稍候再试。'
      : code === 'widget_retry_required' ? '请先重试未完成的提交。'
      : code === 'widget_disposed' ? '组件已关闭。'
      : code === 'secure_files_unsupported' ? '当前平台或磁盘不支持保存交互组件。需要 Windows x64 和本机固定 NTFS 磁盘。'
      : code === 'widget_unavailable' ? '暂时无法完成操作，请重试。'
      : code === 'widget_submission_limit' ? '提交次数已达上限。'
      : code === 'widget_submission_conflict' ? '提交内容与先前请求不一致。'
      : '操作未完成，已保留数据，请重试。'), { code });
  const settleSend = (requestId, ok) => {
    for (const [signature, item] of failedSends) {
      if (item.id !== requestId) continue;
      if (ok) failedSends.delete(signature);
      else item.unknown = true;
    }
  };
  const send = value => { if (!disposed) post({ type: 'widget', ...value }); };
  const boundedText = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '';
  function recordError(kind, reason, fallback) {
    if (disposed) return;
    let message = '', stack = '';
    try {
      message = boundedText(typeof reason === 'string' ? reason : reason?.message, 1000);
      stack = boundedText(reason?.stack, 3000);
    } catch { /* An untrusted reason can expose throwing accessors. */ }
    const row = { kind, message: message || boundedText(fallback, 1000) || 'Widget runtime error', ...(stack ? { stack } : {}) };
    const signature = JSON.stringify(row);
    if (!errors.has(signature) && errors.size < 20) errors.set(signature, row);
    if (telemetryTimer !== null) return;
    telemetryTimer = setTimer(() => {
      telemetryTimer = null;
      const batch = [];
      for (const row of errors.values()) {
        if (new TextEncoder().encode(JSON.stringify([...batch, row])).length > 60000) break;
        batch.push(row);
      }
      if (batch.length) send({ action: 'telemetry', errors: batch });
      errors.clear();
    }, 1000);
  }
  function snapshot(next) {
    if (!next || !Number.isSafeInteger(next.revision) || next.revision < revision
      || !next.state || typeof next.state !== 'object' || Array.isArray(next.state)) return;
    let copy; try { copy = clone(next.state); } catch { return; }
    if (next.revision === revision) return;
    state = copy; revision = next.revision;
    for (const fn of listeners) { try { fn(clone(state)); } catch (error) { recordError('error', error); } }
  }
  function request(action, payload, stableId = random()) {
    if (disposed) return Promise.reject(error('widget_disposed'));
    if (storageUnsupported) return Promise.reject(error('secure_files_unsupported'));
    if (readOnly) return Promise.reject(error('widget_read_only'));
    if (pending.size >= 16 || pending.has(stableId)) return Promise.reject(error('widget_busy'));
    return new Promise((resolve, reject) => {
      const timer = setTimer(() => { pending.delete(stableId); reject(error('widget_timeout')); }, 15000);
      pending.set(stableId, { resolve, reject, timer });
      send({ action, requestId: stableId, ...payload });
    });
  }
  function write(action, field, value) {
    let copy;
    try {
      copy = clone(value);
      if (!copy || typeof copy !== 'object' || Array.isArray(copy)) throw error('widget_invalid_state');
    } catch { return Promise.reject(error('widget_invalid_state')); }
    const next = mutation.then(() => request(action, { [field]: copy }));
    mutation = next.catch(() => {});
    return next;
  }
  async function submit(data, options = {}) {
    const summary = options?.summary;
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 240 || /[\x00-\x1f\x7f]/.test(summary)) {
      throw error('widget_invalid_summary');
    }
    const copy = clone(data), signature = JSON.stringify([summary, copy]);
    let item = failedSends.get(signature);
    // Freeze the bounded identities so a late toolbar receipt can still mark
    // its submission unknown. No retry or new allocation after this point.
    if (storageUnsupported) throw error(item?.unknown ? 'widget_submission_unknown' : 'secure_files_unsupported');
    if (!item) {
      if (failedSends.size >= 8) throw error('widget_retry_required');
      item = { id: random(), unknown: false }; failedSends.set(signature, item);
    }
    try {
      const result = await request('submit', { summary, data: copy }, item.id);
      failedSends.delete(signature); return result;
    } catch (reason) {
      if (reason?.code === 'widget_submission_unknown') {
        item.unknown = true; failedSends.set(signature, item);
      }
      throw reason;
    }
  }
  const api = Object.freeze({
    state: Object.freeze({
      get: () => clone(state), set: value => write('state-set', 'value', value),
      update: patch => write('state-update', 'patch', patch),
      subscribe(fn) {
        if (typeof fn !== 'function' || disposed) return () => {};
        if (listeners.size >= 64) throw error('widget_busy');
        listeners.add(fn); return () => listeners.delete(fn);
      },
    }),
    send: submit, widget: Object.freeze({ id: widget.id, version: widget.version }),
    ready: Promise.resolve(),
  });
  try { Object.defineProperty(view, 'pi', { value: api, writable: false, configurable: false }); }
  catch { return null; }

  function run(value) {
    if (readOnly || !requestId(value.requestId) || typeof value.code !== 'string'
      || new TextEncoder().encode(value.code).length > 8192 || runs.size >= 4 || runs.has(value.requestId)) return;
    const key = '__piWidgetRun_' + random(), script = create('script');
    const finish = result => {
      const item = runs.get(value.requestId);
      if (!item) return;
      runs.delete(value.requestId); clearTimer(item.timer); script.remove();
      try { delete view[key]; } catch { /* local realm cleanup */ }
      let json; try { json = cloneJson(result, 16384); } catch { json = { ok: false, code: 'invalid_result' }; }
      send({ action: 'run-result', requestId: value.requestId, result: json });
    };
    runs.set(value.requestId, { timer: setTimer(() => finish({ ok: false, code: 'timeout' }), 3000), script, key });
    Object.defineProperty(view, key, { configurable: true, value: finish });
    // textContent is parsed only as a script in THIS realm. The callback grants
    // no authority; arbitrary widget scripts can already send their own data.
    script.textContent = '(async()=>{\n' + value.code + '\n})().then(value=>window[' + JSON.stringify(key)
      + ']?.(value===undefined?null:value),()=>window[' + JSON.stringify(key) + ']?.({ok:false,code:"execution_failed"}));';
    (doc.body || doc.documentElement).append(script);
  }
  function onMessage(event) {
    if (disposed || event.source !== view.parent || event.origin !== hostOrigin) return;
    const value = event.data;
    if (!value || value.schemaVersion !== 1 || value.type !== 'widget' || value.id !== id || value.nonce !== nonce) return;
    const fields = { snapshot: ['state', 'readOnly'], response: ['requestId', 'ok', 'state', 'receipt', 'code'],
      settled: ['requestId', 'ok', 'code'], 'storage-unsupported': [], run: ['requestId', 'code'],
      'capture-scroll': ['requestId'], 'restore-scroll': ['scroll'] };
    if (!Object.hasOwn(fields, value.action) || Object.keys(value).some(key =>
      !['schemaVersion', 'type', 'id', 'nonce', 'action', ...fields[value.action]].includes(key))) return;
    try { cloneJson(value, 96 * 1024); } catch { return; }
    if (value.action === 'storage-unsupported') storageUnsupported = true;
    else if (value.action === 'snapshot') {
      if (typeof value.readOnly !== 'boolean') return;
      readOnly = value.readOnly; snapshot(value.state);
    } else if (value.action === 'response') {
      const item = pending.get(value.requestId);
      if (!item || typeof value.ok !== 'boolean') return;
      pending.delete(value.requestId); clearTimer(item.timer);
      if (!value.ok && value.code === 'secure_files_unsupported') storageUnsupported = true;
      if (value.state) snapshot(value.state);
      if (value.ok) item.resolve(value.receipt ? clone(value.receipt) : clone(state));
      else item.reject(error(typeof value.code === 'string' ? value.code : 'widget_failed'));
    } else if (value.action === 'settled') {
      if (!requestId(value.requestId) || typeof value.ok !== 'boolean') return;
      if (value.ok ? value.code !== undefined : value.code !== 'widget_submission_unknown') return;
      settleSend(value.requestId, value.ok);
    } else if (value.action === 'run') run(value);
    else if (value.action === 'capture-scroll' && requestId(value.requestId)) {
      send({ action: 'scroll', requestId: value.requestId, scroll: { left: view.scrollX, top: view.scrollY } });
    } else if (value.action === 'restore-scroll' && value.scroll && Number.isFinite(value.scroll.left)
      && Number.isFinite(value.scroll.top)) scrollTo({ ...value.scroll, behavior: 'instant' });
  }
  const onError = event => {
    const resource = event.target && event.target !== view && event.target !== doc;
    recordError(resource ? 'resource' : 'error', resource ? null : event.error,
      resource ? 'Resource failed: ' + (event.target.tagName || 'element') : event.message);
  };
  const onRejection = event => recordError('rejection', event.reason, 'Unhandled promise rejection');
  receive('message', onMessage); receive('error', onError, true); receive('unhandledrejection', onRejection);
  const restore = () => { if (widget.scroll) raf(() => raf(() => {
    if (!disposed) scrollTo({ ...widget.scroll, behavior: 'instant' });
  })); };
  doc.addEventListener('DOMContentLoaded', restore, { once: true });
  return { dispose() {
    if (disposed) return;
    disposed = true; clearTimer(telemetryTimer);
    remove('message', onMessage); remove('error', onError, true); remove('unhandledrejection', onRejection);
    doc.removeEventListener('DOMContentLoaded', restore);
    for (const item of pending.values()) { clearTimer(item.timer); item.reject(error('widget_disposed')); }
    for (const item of runs.values()) { clearTimer(item.timer); item.script.remove(); delete view[item.key]; }
    runs.clear(); pending.clear(); listeners.clear(); failedSends.clear(); errors.clear();
  } };
}
