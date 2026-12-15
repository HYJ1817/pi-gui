// The Classic writer changes its own active file. Keep the operation with
// that writer, even if the requesting page closes, and never replay a clone.
const conflict = new Set(['clone', 'new_session', 'switch_session', 'fork', 'navigate_tree',
  'prompt', 'steer', 'follow_up', 'compact']);
const stale = () => Object.assign(Error('请先核对当前会话。'), { code: 'stale_runtime' });
const same = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(k => a[k] === b[k]);

export function createClassicBranch({ rpc, owner }) {
  let flight = null;
  function send(cmd) {
    if (flight && conflict.has(cmd.type)) throw Object.assign(Error('正在核对复制结果。'), { code: 'runtime_busy' });
    if (cmd.type !== 'clone') {
      if (flight?.uncertain && cmd.type === 'get_state' && cmd.id) flight.readbackId = cmd.id;
      return rpc.send(cmd);
    }
    const source = owner();
    if (!source?.sessionId || !cmd.id || rpc.providerSessionChanging()) throw stale();
    const operation = { id: cmd.id, source, epoch: rpc.providerSessionEpoch() };
    flight = operation;
    try { return rpc.send(cmd); }
    catch (error) {
      // A partial stdin write may still be acknowledged later.
      if (!rpc.providerSessionChanging()) flight = null;
      throw error;
    }
  }
  function reset() { flight = null; }
  // If the private readback times out, do not unlock the writer on a timer.
  // Only a new state request (e.g. after reload) may settle this operation.
  function reconcile(event) {
    const op = flight;
    if (!op?.uncertain || !op.readbackId || event.type !== 'response' || event.command !== 'get_state'
        || event.id !== op.readbackId || event.success !== true || String(event.bridgeRun) !== op.source.runtimeGeneration
        || typeof event.data?.sessionId !== 'string' || !event.data.sessionId) return null;
    flight = null;
    if (rpc.providerSessionEpoch() !== op.epoch + 2 || rpc.providerSessionChanging()
        || !same(owner(), op.source) || event.data.sessionId === op.source.sessionId) return null;
    return op.source;
  }

  async function confirm(event, publish) {
    const op = flight;
    if (!op || op.checking || op.id !== event.id || String(event.bridgeRun) !== op.source.runtimeGeneration) return;
    op.checking = true;
    const finish = (success, data, code) => {
      if (flight !== op) return;
      flight = null;
      publish({ type: 'response', command: 'clone', id: op.id, bridgeRun: event.bridgeRun, success, data, code }, op.source);
    };
    const unknown = () => finish(false, null, 'branch_unconfirmed');
    // The RPC ledger advances once on admission and once on matched success.
    // Any other session mutation invalidates this proof, including a round trip.
    const epoch = op.epoch + (event.success === true ? 2 : 1);
    const current = () => rpc.providerSessionEpoch() === epoch && !rpc.providerSessionChanging();
    if (!current() || !same(owner(), op.source)) return unknown();
    if (event.success !== true) return finish(false, null, 'pi_request_failed');
    if (event.data?.cancelled === true) return finish(true, { cancelled: true });
    const state = await rpc.request({ type: 'get_state' }, { timeoutMs: 8000, strict: true });
    if (flight !== op) return;
    const sessionId = state?.sessionId;
    if (current() && same(owner(), op.source) && (typeof sessionId !== 'string' || !sessionId)) {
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
