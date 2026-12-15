// The Classic writer changes its own active file. Keep the operation with
// that writer, even if the requesting page closes, and never replay a clone.
const conflict = new Set(['clone', 'new_session', 'switch_session', 'fork', 'navigate_tree',
  'prompt', 'steer', 'follow_up', 'compact']);
const stale = () => Object.assign(Error('请先核对当前会话。'), { code: 'stale_runtime' });
const same = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(k => a[k] === b[k]);

export function createClassicBranch({ rpc, owner }) {
  let flight = null;
  let last = null, generation = 0;
  const revision = () => `${rpc.providerSessionEpoch()}.${generation}`;
  const issuedReads = new Map();
  let readSequence = 0;

  // Reads issued before admission, confirmation or a failed private readback
  // cannot release a newer writer or restore an old native identity.
  function readState(cmd) {
    const id = cmd.id || `classic-state-${++readSequence}`;
    if (issuedReads.has(id) || issuedReads.size >= 1024) throw stale();
    issuedReads.set(id, revision());
    try { return rpc.send({ ...cmd, id }); }
    catch (error) { issuedReads.delete(id); throw error; }
  }

  function release(op, result) {
    generation++;
    last = { id: op.id, revision: op.revision, source: op.source, at: revision(), result };
    flight = null;
  }
  function send(cmd) {
    if (flight && conflict.has(cmd.type)) throw Object.assign(Error('正在核对复制结果。'), { code: 'runtime_busy' });
    if (cmd.type === 'get_state') return readState(cmd);
    if (cmd.type !== 'clone') return rpc.send(cmd);
    const source = owner();
    const { __cloneRevision, ...wire } = cmd;
    if (!source?.sessionId || !cmd.id || rpc.providerSessionChanging()
        || __cloneRevision !== undefined && __cloneRevision !== revision()) throw stale();
    flight = { id: cmd.id, source, epoch: rpc.providerSessionEpoch(), revision: revision() };
    generation++;
    try { return rpc.send(wire); }
    catch (error) {
      // A partial stdin write may still be acknowledged later.
      if (!rpc.providerSessionChanging()) release(flight, { success: false, code: 'pi_request_failed' });
      throw error;
    }
  }
  function reset() { flight = null; last = null; generation++; issuedReads.clear(); }
  // If the private readback times out, do not unlock the writer on a timer.
  // Only a new state request (e.g. after reload) may settle this operation.
  function reconcile(event) {
    if (event.type !== 'response' || event.command !== 'get_state') return null;
    const issued = issuedReads.get(event.id);
    if (!issued) return null;
    issuedReads.delete(event.id);
    const op = flight;
    if (issued !== revision()) {
      // A model confirmation already in progress can still finish on the
      // original session. It must never settle a copy or change its owner.
      const request = op || last;
      const unchanged = op ? !op.checking && rpc.providerSessionEpoch() <= op.epoch + 2
        : last?.at === revision() && (last.result.code === 'not_dispatched' || last.result.data?.cancelled);
      if (unchanged && issued === request.revision && same(owner(), request.source)
          && String(event.bridgeRun) === request.source.runtimeGeneration
          && event.data?.sessionId === request.source.sessionId) return null;
      return false;
    }
    if (!op || event.success !== true) return null;
    const sessionId = event.data?.sessionId, observed = owner();
    if (String(event.bridgeRun) !== op.source.runtimeGeneration || typeof sessionId !== 'string' || !sessionId
        || !(same(observed, op.source) || same(observed, { ...op.source, sessionId }))) return false;
    if (!op.uncertain) {
      // A public read sent after admission may finish before the private
      // check. Keep only its identity; success still requires the Pi reply.
      if (sessionId !== op.source.sessionId) op.observed = { sessionId };
      return null;
    }
    if (rpc.providerSessionEpoch() !== op.epoch + 2 || rpc.providerSessionChanging()) return false;
    release(op, sessionId === op.source.sessionId ? { success: false, code: 'branch_unconfirmed' }
      : { success: true, data: { sessionId } });
    return sessionId === op.source.sessionId ? null : op.source;
  }

  async function confirm(event, publish) {
    const op = flight;
    if (!op || op.checking || op.id !== event.id || String(event.bridgeRun) !== op.source.runtimeGeneration) return;
    op.checking = true;
    const finish = (success, data, code) => {
      if (flight !== op) return;
      release(op, { success, data, code });
      publish({ type: 'response', command: 'clone', id: op.id, bridgeRun: event.bridgeRun, success, data, code }, op.source);
    };
    const unknown = () => finish(false, null, 'branch_unconfirmed');
    // The RPC ledger advances once on admission and once on matched success.
    // Any other session mutation invalidates this proof, including a round trip.
    const epoch = op.epoch + (event.success === true ? 2 : 1);
    const current = () => rpc.providerSessionEpoch() === epoch && !rpc.providerSessionChanging();
    // A concurrent public state read may already have observed the copy.
    // All other source fields, and eventually that exact new ID, must match.
    const sameScope = () => {
      const observed = owner();
      return same(observed, { ...op.source, sessionId: observed?.sessionId });
    };
    if (!current() || !sameScope()) return unknown();
    if (event.success !== true) return finish(false, null, 'pi_request_failed');
    if (event.data?.cancelled === true) return finish(true, { cancelled: true });
    const readback = await rpc.request({ type: 'get_state' }, { timeoutMs: 8000, strict: true });
    if (flight !== op) return;
    const state = readback?.sessionId ? readback : op.observed;
    const sessionId = state?.sessionId;
    if (current() && sameScope() && (typeof sessionId !== 'string' || !sessionId)) {
      op.uncertain = true;
      generation++;
      publish({ type: 'response', command: 'clone', id: op.id, bridgeRun: event.bridgeRun,
        success: false, code: 'branch_unconfirmed' }, op.source);
      return;
    }
    if (!current() || typeof sessionId !== 'string' || !sessionId || sessionId === op.source.sessionId
        || !(same(owner(), op.source) || same(owner(), { ...op.source, sessionId }))) return unknown();
    finish(true, { sessionId, sessionName: typeof state.sessionName === 'string' ? state.sessionName : '' });
  }
  // This check and send() run synchronously on the same writer. Advancing the
  // revision before reporting a missing POST also fences late HTTP admission.
  function recover({ id, revision: expected }, source) {
    const current = owner();
    const unavailable = { ok: false, code: 'stale_runtime' };
    const matches = op => op?.id === id && op.revision === expected && same(op.source, source);
    if (matches(flight) && same(current, { ...source, sessionId: current?.sessionId })) {
      return flight.uncertain ? { ok: true, id, success: false, code: 'branch_unconfirmed', legacyOwner: current }
        : { ok: true, id, pending: true };
    }
    if (!flight && matches(last) && last.at === revision()) {
      const sessionId = last.result.data?.sessionId || source.sessionId;
      if (!same(current, { ...source, sessionId })) return unavailable;
      return { ok: true, id, legacyOwner: current, ...last.result };
    }
    if (flight || !source?.sessionId || !same(source, current) || expected !== revision()
        || rpc.providerSessionChanging()) return unavailable;
    const result = { success: false, code: 'not_dispatched' };
    release({ id, revision: expected, source }, result);
    return { ok: true, id, legacyOwner: current, ...result };
  }

  return { send, confirm, reset, reconcile, revision, recover, pending: () => Boolean(flight) };
}
