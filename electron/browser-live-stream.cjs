'use strict';

const { randomUUID } = require('node:crypto');
const fault = code => Object.assign(new Error(code), { code });
const RECORDING_CAST_OPTIONS = { format:'jpeg', quality:65, maxWidth:960, maxHeight:640, everyNthFrame:2 };
// The in-conversation preview is rendered in a 340px card. Keep enough pixels
// for DPR 1.5 and responsive expansion while avoiding continuous full-page
// JPEG production at a resolution the compact surface cannot display.
const PREVIEW_CAST_OPTIONS = { format:'jpeg', quality:60, maxWidth:640, maxHeight:400, everyNthFrame:3 };
const MAX_FRAME = 4 * 1024 * 1024;

// One owner per Agent CDP connection. Chromium acks never wait for the renderer;
// renderer delivery retains only one in-flight frame and one newest replacement.
function createBrowserLiveStream({ command, recordingFrame = () => {}, ackTimeoutMs = 5000, protocolAckTimeoutMs = 5000, commandTimeoutMs = 5000 }) {
  const subscriptions = new Map();
  const protocolAcks = new Set();
  let recording = false, running = false, disposed = false, transition = null;
  function reconcile() {
    if (transition) return transition;
    const task = Promise.resolve().then(async () => {
      // Changes while a command is pending coalesce into the current desired
      // state, rather than appending a new promise for every IPC subscription.
      for (;;) {
        const wanted = !disposed && (recording || subscriptions.size > 0);
        if (wanted === running) return;
        let timer;
        try {
          await Promise.race([
            command(wanted ? 'Page.startScreencast' : 'Page.stopScreencast', wanted ? (recording ? RECORDING_CAST_OPTIONS : PREVIEW_CAST_OPTIONS) : {}),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(fault('preview_transition_timeout')), commandTimeoutMs);
              timer.unref?.();
            }),
          ]);
        } catch (error) {
          // The command may have taken effect without returning. A fresh
          // request must reassert its desired state rather than wait forever;
          // the late response owns no assignment to this replacement state.
          running = null;
          throw error;
        } finally { clearTimeout(timer); }
        running = wanted;
      }
    });
    transition = task;
    const settled = () => { if (transition === task) transition = null; };
    void task.then(settled, settled);
    return task;
  }
  function release(subscription, code) {
    if (!subscriptions.delete(subscription.id)) return;
    clearTimeout(subscription.timer);
    subscription.signal?.removeEventListener('abort', subscription.abort);
    subscription.latest = null;
    subscription.inFlight = null;
    subscription.cancel?.();
    if (code) {
      try { subscription.send({ ...subscription.identity, code }); } catch {}
    }
    void reconcile().catch(() => {});
  }
  function clearPreview(code) {
    for (const subscription of subscriptions.values()) release(subscription, code);
  }
  function acknowledgeChromium(sessionId) {
    // A protocol response may arrive after unsubscribe/re-subscribe on the
    // same CDP connection. Its failure belongs only to the consumers that
    // observed that frame, never to their replacement leases.
    const pending = { consumers:[...subscriptions.values()] };
    protocolAcks.add(pending);
    const finish = failed => {
      if (!protocolAcks.delete(pending)) return;
      clearTimeout(pending.timer);
      const consumers = pending.consumers; pending.consumers = null;
      if (failed) for (const consumer of consumers) {
        if (subscriptions.get(consumer.id) === consumer) release(consumer, 'preview_unavailable');
      }
    };
    pending.timer = setTimeout(() => finish(true), protocolAckTimeoutMs);
    pending.timer.unref?.();
    void Promise.resolve().then(() => command('Page.screencastFrameAck', {sessionId}))
      .then(() => finish(false), () => finish(true));
  }
  function deliver(subscription, frame) {
    if (!subscriptions.has(subscription.id)) return;
    if (!subscription.current()) return release(subscription, 'stale_preview');
    if (!subscription.ready || subscription.inFlight) { subscription.latest = frame; return; }
    subscription.latest = null;
    const sequence = ++subscription.sequence;
    subscription.inFlight = sequence;
    subscription.timer = setTimeout(() => release(subscription, 'preview_ack_timeout'), ackTimeoutMs);
    subscription.timer.unref?.();
    try { subscription.send({ ...subscription.identity, sequence, ...frame }); }
    catch { release(subscription, 'preview_unavailable'); }
  }
  return {
    async subscribe({ scope, tabId, send, current = () => true, signal }) {
      if (disposed || signal?.aborted || !current()) return { ok:false, code:'stale_preview' };
      const id = randomUUID();
      const subscription = { id, identity:{scope,tabId,subscriptionId:id}, send, current, signal,
        sequence:0, inFlight:null, latest:null, ready:false };
      subscription.abort = () => release(subscription, 'stale_preview');
      const cancelled = new Promise(resolve => { subscription.cancel = resolve; });
      subscriptions.set(id, subscription);
      signal?.addEventListener('abort', subscription.abort, { once:true });
      let timer;
      try {
        await Promise.race([reconcile(), cancelled, new Promise((_, reject) => {
          timer = setTimeout(() => reject(fault('preview_start_timeout')), 5000);
          timer.unref?.();
        })]);
        if (!subscriptions.has(id) || !current()) { release(subscription); return { ok:false, code:'stale_preview' }; }
        // Give the IPC invoke reply an event turn before any initial CDP frame.
        setImmediate(() => {
          subscription.ready = true;
          if (subscription.latest) deliver(subscription, subscription.latest);
        });
        return { ok:true, subscriptionId:id, tabId };
      } catch {
        release(subscription, 'preview_unavailable');
        return { ok:false, code:'preview_unavailable' };
      } finally { clearTimeout(timer); subscription.cancel = null; }
    },
    unsubscribe(id, code) {
      const subscription = subscriptions.get(id);
      if (!subscription) return { ok:false, code:'stale_preview' };
      release(subscription, code);
      return { ok:true };
    },
    ack(id, sequence) {
      const subscription = subscriptions.get(id);
      if (!subscription || !Number.isSafeInteger(sequence) || subscription.inFlight !== sequence) return { ok:false, code:'stale_preview_frame' };
      if (!subscription.current()) { release(subscription, 'stale_preview'); return { ok:false, code:'stale_preview' }; }
      clearTimeout(subscription.timer);
      subscription.inFlight = null;
      const latest = subscription.latest;
      subscription.latest = null;
      if (latest) deliver(subscription, latest);
      return { ok:true };
    },
    frame(params) {
      if (disposed) return;
      // All root frame events have exactly one protocol owner, even when a frame
      // is too large or there are no renderer consumers left.
      acknowledgeChromium(params.sessionId);
      if (typeof params.data !== 'string' || !params.data.length || params.data.length > MAX_FRAME) return;
      const timestamp = Date.now();
      if (recording) recordingFrame(params.data, timestamp);
      const frame = { mimeType:'image/jpeg', data:params.data, timestamp };
      const metadata = params.metadata;
      if (Number.isFinite(metadata?.deviceWidth) && metadata.deviceWidth > 0) frame.width = metadata.deviceWidth;
      if (Number.isFinite(metadata?.deviceHeight) && metadata.deviceHeight > 0) frame.height = metadata.deviceHeight;
      for (const subscription of subscriptions.values()) deliver(subscription, frame);
    },
    async startRecording() {
      if (disposed) throw fault('browser_unavailable');
      if (recording) throw fault('recording_active');
      recording = true;
      try { await reconcile(); }
      catch (error) { recording = false; void reconcile().catch(() => {}); throw error; }
    },
    stopRecording() { recording = false; return reconcile(); },
    clearPreview: (code = 'stale_preview') => clearPreview(code),
    hasPreview: () => subscriptions.size > 0,
    dispose(code = 'browser_unavailable') {
      disposed = true;
      recording = false;
      clearPreview(code);
      for (const pending of protocolAcks) { clearTimeout(pending.timer); pending.consumers = null; }
      protocolAcks.clear();
      void reconcile().catch(() => {});
    },
  };
}

module.exports = { createBrowserLiveStream };
