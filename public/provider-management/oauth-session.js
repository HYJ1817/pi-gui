/* A view of the one application-owned Pi auth flow, not another auth owner.
 * The backend owns credentials, prompts, deadlines and definitive outcomes. */
const TERMINAL = new Set(['success', 'failed', 'cancelled']);
const STATES = new Set(['starting', 'waiting-browser', 'waiting-device-code', 'waiting-input', 'verifying', ...TERMINAL]);
const ERROR_CODES = new Set(['busy', 'unsupported', 'stale', 'input', 'timeout', 'unsafe-url', 'secret-input-not-supported', 'native-auth-failed', 'unconfirmed']);
const cleanups = new Map();
let lastCancelled = null;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const failure = code => ({ ok: false, code });
const errorCode = response => ERROR_CODES.has(response?.code) ? response.code : 'unconfirmed';

function validFlow(flow) {
  return flow && typeof flow.id === 'string' && flow.id.length > 0 && flow.id.length <= 200
    && typeof flow.providerId === 'string' && ['login', 'logout'].includes(flow.operation)
    && Number.isSafeInteger(flow.generation) && flow.generation >= 0
    && Number.isSafeInteger(flow.revision) && flow.revision >= 0 && STATES.has(flow.state);
}
function sameFlow(left, right) {
  return validFlow(left) && validFlow(right) && left.id === right.id
    && left.providerId === right.providerId && left.operation === right.operation && left.generation === right.generation;
}
const activeFlow = flow => validFlow(flow) && !TERMINAL.has(flow.state);
const validSnapshot = value => value?.ok === true && !value.network && Array.isArray(value.providers)
  && (value.status === undefined || Number.isInteger(value.status) && value.status >= 200 && value.status < 300)
  && value.capability && typeof value.capability === 'object' && (value.flow === null || validFlow(value.flow));

export function createProviderOAuthSession({ providerId, operation = 'login', api, onTerminal = () => {}, pollInterval = 800,
  releaseAttempts = 20, readTimeout = 15000, validateUrl = () => true } = {}) {
  let flow = null, snapshot = null, state = 'starting', code = null, readbackFresh = false;
  let disposed = false, closing = false, responding = null, timer = null;
  let epoch = 0, reads = 0, appliedRead = 0, startTask = null, cancelTask = null, retryTask = null;
  let terminalTask = null, terminalKey = null, terminalResult = null, securityCode = null;
  const listeners = new Set();
  const getState = () => ({ state, readbackFresh, errorCode: securityCode || code, flow, snapshot, closing, responding: Boolean(responding) });
  function emit() {
    if (disposed) return;
    for (const listener of listeners) { try { listener(getState()); } catch { /* View errors cannot break native cleanup. */ } }
  }
  function fail(localCode, nextState = 'unconfirmed') { readbackFresh = false; code = localCode; state = nextState; emit(); return failure(localCode); }
  function outcome() { return { providerId, operation, state, readbackFresh, flowId: flow?.id || null, snapshot }; }
  async function request(method, ...args) {
    let deadline;
    try {
      const response = Promise.resolve().then(() => api[method](...args));
      if (method !== 'read') return await response;
      return await Promise.race([response, new Promise(resolve => {
        deadline = setTimeout(() => resolve(failure('timeout')), readTimeout);
      })]);
    } catch { return failure('unconfirmed'); }
    finally { clearTimeout(deadline); }
  }
  function stopTimer() { clearTimeout(timer); timer = null; }
  function schedule() {
    stopTimer();
    if (disposed || (flow && TERMINAL.has(flow.state))) return;
    timer = setTimeout(async () => { timer = null; await refresh(); schedule(); }, pollInterval);
    timer?.unref?.();
  }
  function terminal() {
    if (!flow || !TERMINAL.has(flow.state)) return null;
    const key = `${flow.id}:${flow.generation}`;
    if (terminalKey === key) return terminalTask;
    terminalKey = key;
    const captured = flow, token = epoch;
    stopTimer();
    readbackFresh = false;
    terminalTask = (async () => {
      // Only a dedicated, identity-matching GET can confirm a terminal write.
      // A POST's old success and a later failed/foreign GET are not evidence.
      const sequence = ++reads;
      const fresh = await request('read');
      if (disposed || token !== epoch || !sameFlow(flow, captured) || sequence < appliedRead) {
        return { ...outcome(), state: 'unconfirmed', readbackFresh: false };
      }
      appliedRead = sequence;
      const matches = validSnapshot(fresh) && sameFlow(fresh.flow, captured)
        && fresh.flow.revision === captured.revision && fresh.flow.state === captured.state;
      const stored = matches ? fresh.providers.find(item => item.providerId === providerId)?.credentialStored : null;
      readbackFresh = Boolean(matches && fresh.readbackFresh === true
        && (fresh.flow.state !== 'success' || stored === (operation === 'login')));
      if (matches) { flow = fresh.flow; snapshot = fresh; }
      else snapshot = null;
      state = readbackFresh ? flow.state : 'unconfirmed';
      code = readbackFresh ? (ERROR_CODES.has(flow.errorCode) ? flow.errorCode : null) : 'unconfirmed';
      terminalResult = outcome();
      // A failed read may be retried without replaying the native operation.
      if (!readbackFresh) { terminalKey = null; terminalTask = null; }
      try { onTerminal(terminalResult); } catch { /* Consumer owns its refresh failure. */ }
      emit();
      return terminalResult;
    })();
    return terminalTask;
  }
  function inspectSafety() {
    if (!flow || TERMINAL.has(flow.state) || securityCode) return;
    const prompt = flow.prompt;
    if (prompt && !['select', 'text', 'manual_code'].includes(prompt.type)) securityCode = 'secret-input-not-supported';
    if (flow.url && !validateUrl(flow.url)) securityCode = 'unsafe-url';
    if (securityCode) {
      // Never render or submit an unsupported/secret prompt. Cancellation still
      // targets the exact native flow and retains the real terminal outcome.
      void cancel();
    }
  }
  function apply(value, { bind = false } = {}) {
    if (!validSnapshot(value) || !validFlow(value.flow)) return false;
    const incoming = value.flow;
    if (incoming.providerId !== providerId || incoming.operation !== operation) return false;
    if (!flow) { if (!bind) return false; flow = incoming; }
    else {
      if (!sameFlow(flow, incoming) || incoming.revision < flow.revision) return false;
      if (TERMINAL.has(flow.state) && !TERMINAL.has(incoming.state)) return false;
      flow = incoming;
    }
    // Do not expose a terminal success before its separate GET has settled.
    readbackFresh = false;
    snapshot = value; state = TERMINAL.has(flow.state) ? 'verifying' : flow.state;
    code = ERROR_CODES.has(flow.errorCode) ? flow.errorCode : null;
    if (responding && responding.promptId !== flow.prompt?.id) responding = null;
    inspectSafety(); emit();
    if (TERMINAL.has(flow.state)) terminal();
    return true;
  }
  async function readSnapshot(token = epoch) {
    const sequence = ++reads;
    const value = await request('read');
    if (disposed || token !== epoch || sequence < appliedRead) return null;
    appliedRead = sequence;
    if (!validSnapshot(value)) {
      fail('read-failed'); return null;
    }
    return value;
  }
  async function refresh() {
    if (flow && TERMINAL.has(flow.state)) { await terminal(); return snapshot || failure('unconfirmed'); }
    const value = await readSnapshot();
    if (!value) return failure('unconfirmed');
    if (flow) {
      apply(value);
      if (terminalTask && TERMINAL.has(flow.state)) await terminalTask;
    }
    return value;
  }
  async function begin() {
    if (!['login', 'logout'].includes(operation)) return fail('unsupported');
    const token = epoch;
    const pendingCleanup = cleanups.get(providerId);
    if (pendingCleanup) await pendingCleanup;
    if (disposed || token !== epoch) return failure('unconfirmed');
    const initial = await readSnapshot(token);
    if (!initial) return failure('unconfirmed');
    snapshot = initial;
    if (activeFlow(initial.flow)) {
      if (initial.flow.providerId !== providerId || initial.flow.operation !== operation) return fail('busy');
      apply(initial, { bind: true }); schedule(); return initial;
    }
    // Observe before dispatch. Polls that beat the POST response are not allowed
    // to choose an identity; the POST response (or fresh recovery GET) pins it.
    schedule();
    const predecessor = lastCancelled && sameFlow(initial.flow, lastCancelled) ? lastCancelled : null;
    for (let attempt = 0; attempt < releaseAttempts; attempt++) {
      if (closing && attempt > 0) return failure('unconfirmed');
      const started = await request('start', providerId);
      if (disposed || token !== epoch) return failure('unconfirmed');
      if (apply(started, { bind: true })) return started;
      // A lost/busy start reply may hide a real flow. Resume only this provider;
      // never cancel or adopt a different provider's global operation.
      const fresh = await readSnapshot(token);
      if (fresh && activeFlow(fresh.flow)) {
        if (fresh.flow.providerId !== providerId || fresh.flow.operation !== operation) return fail('busy');
        apply(fresh, { bind: true }); return fresh;
      }
      if (started?.code === 'busy' && predecessor && fresh && sameFlow(fresh.flow, predecessor)) {
        await delay(pollInterval); continue;
      }
      return fail(started?.ok === true ? 'invalid-response' : errorCode(started));
    }
    return fail('busy');
  }
  function start() {
    if (startTask) return startTask;
    startTask = begin();
    return startTask;
  }
  async function performCancel() {
    closing = true; emit(); stopTimer();
    await start();
    if (!flow) { closing = false; emit(); return outcome(); }
    if (TERMINAL.has(flow.state)) {
      lastCancelled = { ...flow };
      await terminal(); closing = false; emit(); return terminalResult || outcome();
    }
    const captured = flow, token = epoch;
    const response = await request('cancel', captured.id);
    if (disposed || token !== epoch || !sameFlow(flow, captured)) return outcome();
    apply(response);
    if (!TERMINAL.has(flow.state)) await refresh();
    closing = false;
    if (!TERMINAL.has(flow.state)) { fail('cancel-failed', flow.state); schedule(); return { ...outcome(), state: 'unconfirmed' }; }
    lastCancelled = { ...flow };
    await terminal(); emit(); return terminalResult || outcome();
  }
  function cancel() {
    if (cancelTask) return cancelTask;
    const task = performCancel();
    cancelTask = task;
    cleanups.set(providerId, task);
    void task.finally(() => {
      if (cleanups.get(providerId) === task) cleanups.delete(providerId);
      if (cancelTask === task) cancelTask = null;
    });
    return task;
  }
  async function respond(promptId, value) {
    const prompt = flow?.prompt;
    if (operation !== 'login' || disposed || closing || responding || state !== 'waiting-input' || prompt?.id !== promptId
      || !['select', 'text', 'manual_code'].includes(prompt?.type)
      || typeof value !== 'string' || !value.trim() || value.length > 8192
      || (prompt.type === 'select' && !prompt.options?.some(option => option.id === value))) return failure('stale');
    const captured = flow, token = epoch, requestIdentity = { promptId };
    responding = requestIdentity; code = null; emit();
    const response = await request('respond', captured.id, promptId, value);
    if (disposed || token !== epoch || !sameFlow(flow, captured)) return failure('stale');
    if (responding === requestIdentity) responding = null;
    if (response?.ok === true) apply(response);
    else {
      await refresh();
      if (flow.prompt?.id === promptId) fail('respond-failed', flow.state);
    }
    emit(); return response?.ok === true ? { ok: true } : failure(errorCode(response));
  }
  function retry() {
    if (retryTask) return retryTask;
    retryTask = (async () => {
      // An uncertain terminal write may already have committed. Retry its GET,
      // never replay login/logout merely because the readback was unavailable.
      if (flow && TERMINAL.has(flow.state) && state === 'unconfirmed') return terminal();
      const ended = await cancel();
      if (flow && !TERMINAL.has(flow.state)) return ended;
      epoch++; stopTimer(); flow = null; snapshot = null; state = 'starting'; code = null; readbackFresh = false;
      closing = false; securityCode = null; responding = null; startTask = null;
      terminalTask = null; terminalKey = null; terminalResult = null; emit();
      return start();
    })().finally(() => { retryTask = null; });
    return retryTask;
  }
  return {
    start, refresh, cancel, retry, respond, getState,
    subscribe(listener) { listeners.add(listener); listener(getState()); return () => listeners.delete(listener); },
    dispose() { disposed = true; epoch++; stopTimer(); listeners.clear(); },
  };
}
