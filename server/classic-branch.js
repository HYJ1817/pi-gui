// The Classic writer changes its own active file. Keep the operation with
// that writer, even if the requesting page closes, and never replay a clone.
const conflict = new Set(['clone', 'new_session', 'switch_session', 'fork', 'navigate_tree',
  'prompt', 'steer', 'follow_up', 'compact']);
const stale = () => Object.assign(Error('请先核对当前会话。'), { code: 'stale_runtime' });
const same = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(k => a[k] === b[k]);

export function createClassicBranch({ rpc, owner }) {
  let flight = null;
  const superseded = new Set();
  function release(op) {
    for (const id of op.reads) {
      superseded.add(id);
      if (superseded.size > 32) superseded.delete(superseded.values().next().value);
    }
    flight = null;
  }
  function send(cmd) {
    if (flight && conflict.has(cmd.type)) throw Object.assign(Error('正在核对复制结果。'), { code: 'runtime_busy' });
    if (cmd.type !== 'clone') {
      if (cmd.type === 'get_state' && cmd.id) {
        superseded.delete(cmd.id);
        if (flight) {
          if (flight.reads.size >= 32) throw stale();
          flight.reads.add(cmd.id);
        }
      }
      return rpc.send(cmd);
    }
    const source = owner();
    if (!source?.sessionId || !cmd.id || rpc.providerSessionChanging()) throw stale();
    const operation = { id: cmd.id, source, epoch: rpc.providerSessionEpoch(), reads: new Set() };
    flight = operation;
    try { return rpc.send(cmd); }
    catch (error) {
      // A partial stdin write may still be acknowledged later.
      if (!rpc.providerSessionChanging()) flight = null;
      throw error;
    }
  }
  function reset() { flight = null; superseded.clear(); }
  // If the private readback times out, do not unlock the writer on a timer.
  // Only a new state request (e.g. after reload) may settle this operation.
  function reconcile(event) {
    if (event.type !== 'response' || event.command !== 'get_state') return null;
    // Never let a second, older state response undo the settled identity.
    if (superseded.delete(event.id)) return false;
    const op = flight;
    if (!op || !op.reads.delete(event.id) || event.success !== true) return null;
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
    release(op);
    return sessionId === op.source.sessionId ? null : op.source;
  }

  async function confirm(event, publish) {
    const op = flight;
    if (!op || op.checking || op.id !== event.id || String(event.bridgeRun) !== op.source.runtimeGeneration) return;
    op.checking = true;
    const finish = (success, data, code) => {
      if (flight !== op) return;
      release(op);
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
      publish({ type: 'response', command: 'clone', id: op.id, bridgeRun: event.bridgeRun,
        success: false, code: 'branch_unconfirmed' }, op.source);
      return;
    }
    if (!current() || typeof sessionId !== 'string' || !sessionId || sessionId === op.source.sessionId
        || !(same(owner(), op.source) || same(owner(), { ...op.source, sessionId }))) return unknown();
    finish(true, { sessionId, sessionName: typeof state.sessionName === 'string' ? state.sessionName : '' });
  }
  return { send, confirm, reset, reconcile, pending: () => Boolean(flight) };
}
