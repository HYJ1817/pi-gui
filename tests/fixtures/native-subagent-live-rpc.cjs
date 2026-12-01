/* RPC waiter ownership for the opt-in driver; no Pi import or network by itself. */
'use strict';
function createRpcWaiters({ timeoutMs = 30000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const pending = new Map();
  async function request(id, send) {
    if (pending.has(id)) throw Error('duplicate_rpc_id');
    const controller = new AbortController();
    let timer, settle;
    const result = new Promise((resolve, reject) => {
      let settled = false;
      settle = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimer(timer); pending.delete(id);
        error ? reject(error) : resolve(value);
      };
      pending.set(id, frame => settle(frame.success === false ? Error('rpc_failed') : null, frame.data));
      timer = setTimer(() => { settle(Error('rpc_timeout')); controller.abort(); }, timeoutMs);
    });
    // Attach before invoking send: an immediate SSE failure or a timeout while
    // HTTP is pending must never become an unhandled rejection.
    result.catch(() => {});
    try {
      const sent = Promise.resolve().then(() => send(controller.signal)).then(response => {
        if (!response?.ok) throw Error('rpc_rejected');
      });
      const [, value] = await Promise.all([sent, result]);
      return value;
    } finally {
      settle(Error('rpc_cancelled'));
      controller.abort();
      clearTimer(timer); pending.delete(id);
    }
  }
  function deliver(frame) { pending.get(frame.id)?.(frame); }
  function close() { for (const [id, receive] of pending) receive({ id, success: false }); }
  return { request, deliver, close, get size() { return pending.size; } };
}
module.exports = { createRpcWaiters };
