import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { materializeDir } from '../../lib/assets.js';
import { json } from '../http-utils.js';
import { createSubagentAuthority } from './authority.js';

export const SUBAGENT_BODY_MAX_BYTES = 64 * 1024;
export const SUBAGENT_DELIVERY_CUSTOM_TYPE = 'pi-gui-subagent-delivery';
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_DELIVERY_SUMMARY_BYTES = 12 * 1024;
const MAX_DELIVERY_BATCH = 4;
const MAX_LONG_POLL_MS = 25_000;
const RECONCILE_MIN_MS = 1_000;
const RECONCILE_MAX_MS = 10_000;
const REQUEST_TIMEOUT_MS = 50_000;
const ROUTES = new Set(['/hello', '/tool', '/deliveries', '/delivery-permit', '/ack']);
const TOOLS = new Set(['gui_subagent_spawn', 'gui_subagent_status', 'gui_subagent_wait', 'gui_subagent_cancel']);
const failure = code => Object.assign(Error('Native subagent bridge unavailable.'), { code });
const fail = code => { throw failure(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value);
const closed = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const byteLength = value => Buffer.byteLength(value, 'utf8');
const digest = value => createHash('sha256').update(value, 'utf8').digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string'
  && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function sourceFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw Error();
    const real = fs.realpathSync.native(file);
    const bytes = fs.readFileSync(fd);
    const after = fs.fstatSync(fd), named = fs.statSync(file);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs
      || after.dev !== named.dev || after.ino !== named.ino || fs.realpathSync.native(file) !== real) throw Error();
    return { text: bytes.toString('utf8'), stamp: createHash('sha256')
      .update(JSON.stringify([real, stat.dev, stat.ino, stat.birthtimeMs])).update(bytes).digest('hex') };
  } finally { fs.closeSync(fd); }
}
const stamp = file => sourceFile(file).stamp;

function revokeDeliveryFence(binding) {
  binding.deliveryEpoch = null;
  try { fs.unlinkSync(binding.fenceFile); binding.fenceRevocationPending = false; }
  catch (error) { binding.fenceRevocationPending = error?.code !== 'ENOENT'; }
  return !binding.fenceRevocationPending;
}

/** Static source evidence only. It is not a live Pi/runtime capability proof. */
export function probeSubagentSource(launch) {
  try {
    const root = launch?.packageDir?.();
    if (typeof root !== 'string' || !path.isAbsolute(root)) return { state: null, digest: null };
    const files = [
      'dist/core/extensions/types.d.ts',
      'dist/core/extensions/runner.js',
      'dist/core/extensions/loader.js',
      'dist/core/agent-session.js',
      'dist/core/session-manager.js',
    ].map(relative => path.join(root, relative));
    const sources = files.map(sourceFile);
    const [types, runner, loader, agentSession, sessionManager] = sources.map(source => source.text);
    const supported = types.includes('registerTool<') && types.includes('sendMessage<T = unknown>')
      && types.includes('deliverAs?: "steer" | "followUp" | "nextTurn"') && types.includes('isIdle(): boolean') && types.includes('abort(): void')
      && ['session_start', 'session_shutdown', 'agent_settled', 'before_agent_start', 'session_before_compact'].every(name => types.includes(name))
      && runner.includes('this.runtime.sendMessage = actions.sendMessage') && loader.includes('registerTool')
      && agentSession.includes('sendCustomMessage(message, options)')
      && agentSession.includes('_appendCustomMessage(appMessage)')
      && sessionManager.includes('type: "custom_message"') && sessionManager.includes('appendCustomMessageEntry')
      && ['getSessionId()', 'getLeafId()', 'getBranch('].every(name => sessionManager.includes(name));
    return { state: supported, digest: digest(sources.map(source => source.stamp).join('\n')) };
  } catch { return { state: null, digest: null }; }
}

function abortable(signal, operation) {
  if (signal.aborted) return Promise.reject(failure('cancelled'));
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(failure('cancelled')); };
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) fail('cancelled');
      return operation();
    }).then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

function parseJsonBody(req, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      req.off('data', data); req.off('end', end); req.off('error', errored);
      signal.removeEventListener('abort', abort);
      if (error) { req.resume(); reject(error); } else resolve(value);
    };
    const errored = () => finish(failure('invalid_request'));
    const abort = () => finish(failure('cancelled'));
    const data = chunk => {
      size += chunk.length;
      if (size > SUBAGENT_BODY_MAX_BYTES) { chunks.length = 0; finish(failure('body_too_large')); }
      else chunks.push(chunk);
    };
    const end = () => {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        finish(null, JSON.parse(text));
      } catch { finish(failure('invalid_request')); }
    };
    if (signal.aborted) return abort();
    if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') return finish(failure('invalid_request'));
    const advertised = req.headers['content-length'];
    if (advertised !== undefined && (!/^\d+$/.test(advertised) || Number(advertised) > SUBAGENT_BODY_MAX_BYTES)) {
      return finish(failure(Number(advertised) > SUBAGENT_BODY_MAX_BYTES ? 'body_too_large' : 'invalid_request'));
    }
    req.on('data', data); req.once('end', end); req.once('error', errored);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function writeJson(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(value));
  if (payload.length > MAX_RESPONSE_BYTES) return json(res, 413, { ok: false, code: 'response_too_large' });
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length });
  res.end(payload);
}

function requestController(binding, req, res) {
  const controller = new AbortController();
  binding.requests.add(controller);
  const close = () => { if (!res.writableEnded) controller.abort(); };
  const abort = () => controller.abort();
  const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
  req.once('aborted', abort); res.once('close', close);
  return { signal: controller.signal, release() {
    clearTimeout(timer); binding.requests.delete(controller);
    req.off('aborted', abort); res.off('close', close);
  } };
}

function validateDelivery(row) {
  if (!closed(row, ['deliveryId', 'digest', 'contentDigest', 'summary']) || !identifier(row.deliveryId)
    || !/^[a-f0-9]{64}$/.test(row.digest) || !/^[a-f0-9]{64}$/.test(row.contentDigest)
    || typeof row.summary !== 'string' || byteLength(row.summary) > MAX_DELIVERY_SUMMARY_BYTES
    || digest(row.summary) !== row.digest) return null;
  return { deliveryId: row.deliveryId, digest: row.digest, contentDigest: row.contentDigest, summary: row.summary };
}

function errorCode(error) {
  return ['invalid_request', 'body_too_large', 'stale_scope', 'native_history_unavailable', 'not_ready', 'cancelled', 'unavailable']
    .includes(error?.code) ? error.code : 'unavailable';
}

/**
 * One private loopback capability per parent Pi launch; no session/task pool.
 * captureScope/validateScope own an opaque private witness, never UI focus.
 * dispatch(scope, {tool, toolCallId, input}, signal) owns domain validation.
 * getDeliveries(scope, {signal, waitMs, limit}) MUST durably claim no more
 * than `limit` pending rows (1..4) before returning {deliveryId,digest=sha256(summary UTF8),
 * contentDigest,summary}; each summary is at most 12 KiB UTF-8. Inflight/unknown rows must
 * never automatically become pending, including after process restart.
 * onInvalidate(scope,{reason}) is called synchronously after revoke/abort.
 * The composition root should freeze immediately, then initiate stopScope.
 */
export function createSubagentBridge({ launch, supported, authority, captureScope, validateScope,
  readState, readEntries, readPersistedEntries, sessionFromScope, resolveActivePath,
  dispatch, getDeliveries, deliveryReceipt, deliveryPermits, reconciliationReceipts, ack, onInvalidate, probeSource = probeSubagentSource } = {}) {
  const owner = authority || createSubagentAuthority({ captureScope, validateScope, readState, readEntries,
    readPersistedEntries, sessionFromScope, resolveActivePath });
  if (typeof dispatch !== 'function' || typeof getDeliveries !== 'function' || typeof deliveryReceipt !== 'function') {
    throw new TypeError('Subagent bridge requires dispatch and delivery callbacks.');
  }
  let server = null, binding = null, disposed = false, preparing = null, revision = 0;
  const sourceKey = () => launch?.identityKey?.() ?? launch?.packageDir?.() ?? null;

  function valid(b) {
    try {
      const evidence = typeof supported === 'boolean' ? { state: supported, digest: b.sourceDigest } : probeSource(launch);
      return !disposed && binding === b && !b.revoked && b.source === sourceKey()
        && stamp(b.extension) === b.extensionStamp && evidence?.state === true && evidence.digest === b.sourceDigest;
    } catch { return false; }
  }
  function invalidateBinding(b, reason = 'revoked') {
    if (!b || b.revoked) return;
    revision++;
    b.revoked = true;
    b.controller.abort();
    for (const request of b.requests) request.abort();
    b.requests.clear(); b.poll = null; b.reconciliation = null; clearTimeout(b.reconcileTimer); b.reconcileTimer = null;
    if (binding === b) binding = null;
    try { return revokeDeliveryFence(b); }
    finally {
      try { fs.rmdirSync(path.dirname(b.fenceFile)); } catch { /* Preserve unrelated entries. */ }
      notifyInvalidated(b.scope, reason);
    }
  }
  function resetScope(b, reason, paused = false) {
    if (!b || b.revoked) return;
    revision++;
    const scope = b.scope;
    b.scope = null; b.nativeSessionId = null; b.hello = null; b.paused = paused;
    b.controller.abort();
    for (const request of b.requests) request.abort();
    b.requests.clear(); b.poll = null; b.reconciliation = null; clearTimeout(b.reconcileTimer); b.reconcileTimer = null;
    b.controller = new AbortController();
    b.reconcileOffset = 0; b.reconcileDelay = RECONCILE_MIN_MS;
    const revoked = revokeDeliveryFence(b);
    if (!revoked) b.paused = true;
    notifyInvalidated(scope, reason);
    return revoked;
  }
  function notifyInvalidated(scope, reason) {
    if (scope && typeof onInvalidate === 'function') {
      try { Promise.resolve(onInvalidate(scope,Object.freeze({reason}))).catch(() => {}); } catch { /* Authority is already revoked. */ }
    }
  }
  function check(b, sessionId) {
    if (!valid(b)) { invalidateBinding(b, 'source_changed'); fail('stale_scope'); }
    if (b.paused || b.nativeSessionId !== sessionId || !b.scope) fail('stale_scope');
    owner.isCurrent(b.scope, sessionId);
  }

  async function route(req, res) {
    const b = binding;
    if (req.method !== 'POST' || req.headers.origin !== undefined || !b
      || !same(req.headers['x-pi-gui-subagent-token'], b.token)) {
      return json(res, 403, { ok: false, code: 'unauthorized' });
    }
    if (!ROUTES.has(req.url)) return json(res, 404, { ok: false, code: 'not_found' });
    const request = requestController(b, req, res);
    const { signal } = request;
    try {
      if (!valid(b)) { invalidateBinding(b, 'source_changed'); fail('stale_scope'); }
      if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') fail('invalid_request');
      const body = await parseJsonBody(req, signal);
      if (!object(body) || !identifier(body.sessionId)) fail('invalid_request');
      if (signal.aborted || b.paused) fail('cancelled');
      if (b.reusable && !b.scope && req.url !== '/hello') fail('unavailable');

      if (req.url === '/hello') {
        if (!closed(body, ['sessionId'])) fail('invalid_request');
        if (b.scope) {
          check(b, body.sessionId);
          return writeJson(res, 200, { ok: true });
        }
        if (!b.hello) {
          const hello = Promise.resolve().then(() => owner.verifyHello(body.sessionId));
          b.hello = hello;
          void hello.catch(() => { if (b.hello === hello) b.hello = null; });
        }
        const scope = await abortable(signal, () => b.hello);
        if (!valid(b) || signal.aborted) fail('stale_scope');
        owner.isCurrent(scope, body.sessionId);
        if (!b.deliveryEpoch) {
          if (b.fenceRevocationPending && !revokeDeliveryFence(b)) fail('unavailable');
          const epoch = randomBytes(16).toString('hex');
          fs.writeFileSync(b.fenceFile, epoch, { flag: 'wx', mode: 0o600 });
          b.deliveryEpoch = epoch;
        }
        b.nativeSessionId = body.sessionId; b.scope = scope;
        return writeJson(res, 200, { ok: true });
      }

      check(b, body.sessionId);
      const scope = b.scope;
      if (req.url === '/tool') {
        if (!closed(body, ['sessionId', 'messageId', 'toolCallId', 'tool', 'input'])
          || !identifier(body.messageId) || !identifier(body.toolCallId) || !TOOLS.has(body.tool)
          || !object(body.input)) fail('invalid_request');
        await abortable(signal, () => owner.verifyToolCall(scope, body.sessionId, body));
        check(b, body.sessionId);
        const result = await abortable(signal, () => dispatch(scope, { tool: body.tool, toolCallId: body.toolCallId, input: body.input }, signal));
        check(b, body.sessionId);
        if (signal.aborted) fail('cancelled');
        return writeJson(res, 200, { ok: true, result });
      }

      if (req.url === '/deliveries') {
        if (!closed(body, ['sessionId', 'waitMs']) || body.waitMs !== undefined
          && (!Number.isSafeInteger(body.waitMs) || body.waitMs < 0 || body.waitMs > MAX_LONG_POLL_MS)) fail('invalid_request');
        // One transport window per launch. An earlier outstanding long poll
        // cannot retire a batch the Extension has not received yet.
        if (b.poll) return writeJson(res, 200, { ok: true, deliveries: [] });
        b.poll = request;
        const pending = getDeliveries(scope, {
          signal, waitMs: body.waitMs ?? MAX_LONG_POLL_MS, limit: MAX_DELIVERY_BATCH,
        });
        scheduleReconciliation(b, scope, body.sessionId);
        const rows = await abortable(signal, () => pending);
        check(b, body.sessionId);
        if (signal.aborted || b.scope !== scope) fail('cancelled');
        if (!Array.isArray(rows) || rows.length > MAX_DELIVERY_BATCH) fail('unavailable');
        const deliveries = rows.map(validateDelivery);
        if (deliveries.some(delivery => !delivery)
          || new Set(deliveries.map(delivery => delivery.deliveryId)).size !== deliveries.length) fail('unavailable');
        const responseSize = byteLength(JSON.stringify({ ok: true, deliveries }));
        if (responseSize > MAX_RESPONSE_BYTES - 256) fail('unavailable');
        return writeJson(res, 200, { ok: true, deliveries });
      }

      if (req.url === '/delivery-permit') {
        if (!closed(body, ['sessionId', 'receipts']) || !Array.isArray(body.receipts)
          || !body.receipts.length || body.receipts.length > MAX_DELIVERY_BATCH
          || !body.receipts.every(receipt => closed(receipt, ['deliveryId', 'digest', 'contentDigest'])
            && identifier(receipt.deliveryId) && /^[a-f0-9]{64}$/.test(receipt.digest)
            && /^[a-f0-9]{64}$/.test(receipt.contentDigest))) fail('invalid_request');
        const allowed = deliveryPermits ? deliveryPermits(scope, body.receipts) : body.receipts
          .filter(receipt => ['inflight', 'delivery_unknown'].includes(deliveryReceipt(scope, receipt)))
          .map(receipt => receipt.deliveryId);
        check(b, body.sessionId);
        if (!allowed.length || signal.aborted || b.scope !== scope) fail('cancelled');
        return writeJson(res, 200, { ok: true, allowed, deliveryEpoch: b.deliveryEpoch });
      }

      if (req.url === '/ack') {
        if (!closed(body, ['sessionId', 'deliveryId', 'digest', 'contentDigest']) || !identifier(body.deliveryId)
          || !/^[a-f0-9]{64}$/.test(body.digest) || !/^[a-f0-9]{64}$/.test(body.contentDigest)) fail('invalid_request');
        const receipt = { deliveryId: body.deliveryId, digest: body.digest, contentDigest: body.contentDigest };
        const state = deliveryReceipt(scope, receipt);
        if (!state) fail('invalid_request');
        const result = state === 'recorded' ? { state } : await abortable(signal,
          () => owner.reconcileDelivery(scope, body.sessionId, receipt, ack));
        check(b, body.sessionId);
        if (signal.aborted || b.scope !== scope) fail('cancelled');
        return writeJson(res, 200, { ok: true, state: result.state });
      }
    } catch (error) {
      if (!signal.aborted && error?.code === 'stale_scope') {
        if (b.reusable && valid(b)) resetScope(b,'stale_scope',b.paused);
        else invalidateBinding(b,'stale_scope');
      }
      if (!res.destroyed) return writeJson(res, error?.code === 'invalid_request' ? 400
        : error?.code === 'body_too_large' ? 413 : 409, { ok: false, code: errorCode(error) });
    } finally {
      if (b.poll === request) b.poll = null;
      request.release();
    }
  }

  async function listen() {
    if (server) return;
    server = http.createServer((req, res) => { void route(req, res); });
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    server.headersTimeout = 10_000;
    server.maxHeadersCount = 32;
    await new Promise((resolve, reject) => {
      const failed = error => { server?.off('listening', ready); reject(error); };
      const ready = () => { server?.off('error', failed); resolve(); };
      server.once('error', failed); server.once('listening', ready);
      server.listen(0, '127.0.0.1');
    });
  }

  function prepare() {
    if (preparing) return preparing;
    invalidateBinding(binding, 'replaced');
    preparing = (async () => {
      if (disposed) return null;
      const evidence = typeof supported === 'boolean' ? { state: supported, digest: 'injected-fixture' } : probeSource(launch);
      if (evidence?.state !== true || typeof evidence.digest !== 'string') return null;
      const extension = path.join(materializeDir('extensions/pi-gui-subagents'), 'index.js');
      const extensionStamp = stamp(extension);
      let fenceFile;
      try { fenceFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-subagent-fence-')), 'scope'); }
      catch { return null; }
      const b = { token: randomBytes(32).toString('hex'), source: sourceKey(), sourceDigest: evidence.digest,
        extension, extensionStamp, nativeSessionId: null, scope: null, hello: null, fenceFile, deliveryEpoch: null,
        controller: new AbortController(), requests: new Set(),
        poll: null, reconciliation: null, reconcileOffset: 0, reconcileDelay: RECONCILE_MIN_MS, reconcileTimer: null, revoked: false };
      binding = b;
      try { await listen(); } catch { invalidateBinding(b, 'unavailable'); return null; }
      if (!valid(b)) { invalidateBinding(b, 'source_changed'); return null; }
      return {
        args: ['--extension', extension], extensionPaths: [extension],
        env: { PI_GUI_SUBAGENT_URL: `http://127.0.0.1:${server.address().port}`, PI_GUI_SUBAGENT_TOKEN: b.token,
          PI_GUI_SUBAGENT_FENCE: b.fenceFile },
      };
    })().finally(() => { preparing = null; });
    return preparing;
  }

  function scheduleReconciliation(b, scope, sessionId) {
    if (!reconciliationReceipts || b.reconciliation || b.reconcileTimer) return;
    const signal = b.controller.signal;
    let retry = false, confirmed = false;
    // Native evidence reads and ACK persistence never sit on the delivery
    // response path. Keep one bounded worker per currently bound launch.
    const job = Promise.resolve().then(async () => {
      if (signal.aborted || b.scope !== scope) return;
      check(b, sessionId);
      const offset = b.reconcileOffset;
      const { receipts, next } = reconciliationReceipts(scope, offset, MAX_DELIVERY_BATCH);
      b.reconcileOffset = next;
      retry = receipts.length > 0 || next !== offset;
      for (const receipt of receipts) {
        if (signal.aborted || b.scope !== scope) return;
        const result = await abortable(signal, () => owner.reconcileDelivery(scope, sessionId, receipt, (verifiedScope, proof) => {
          if (signal.aborted || b.scope !== verifiedScope) fail('cancelled');
          check(b, sessionId);
          return ack(verifiedScope, proof);
        }));
        confirmed ||= result.state === 'recorded';
      }
    }).catch(error => {
      if (!signal.aborted && b.scope === scope && error?.code === 'stale_scope') {
        if (b.reusable && valid(b)) resetScope(b, 'stale_scope', b.paused);
        else invalidateBinding(b, 'stale_scope');
      }
    }).finally(() => {
      if (b.reconciliation !== job) return;
      b.reconciliation = null;
      if (!retry || signal.aborted || b.scope !== scope) {
        b.reconcileDelay = RECONCILE_MIN_MS;
        return;
      }
      b.reconcileDelay = confirmed ? RECONCILE_MIN_MS : Math.min(b.reconcileDelay * 2, RECONCILE_MAX_MS);
      b.reconcileTimer = setTimeout(() => {
        b.reconcileTimer = null;
        scheduleReconciliation(b, scope, sessionId);
      }, b.reconcileDelay);
      b.reconcileTimer.unref?.();
    });
    b.reconciliation = job;
  }

  async function reconcileDelivery(delivery) {
    const b = binding, scope = b?.scope, sessionId = b?.nativeSessionId;
    if (!scope || !sessionId) return { state: 'unknown' };
    try {
      check(b, sessionId);
      const state = deliveryReceipt(scope, delivery);
      if (!state) return { state: 'unknown' };
      if (state === 'recorded') return { state };
      const result = await abortable(b.controller.signal, () => owner.reconcileDelivery(scope, sessionId, delivery, ack));
      if (b.scope !== scope) return { state: 'unknown' };
      check(b, sessionId);
      return result;
    } catch (error) {
      if (b.scope === scope && error?.code === 'stale_scope') invalidateBinding(b, 'stale_scope');
      return { state: 'unknown' };
    }
  }

  return Object.freeze({
    available: () => !disposed,
    revision: () => revision,
    prepare,
    invalidate(reason = 'revoked') { invalidateBinding(binding, reason); },
    pause() { invalidateBinding(binding, 'paused'); },
    // Explicit backend rebind boundary for a still-running parent Pi. It retains
    // this launch's transport token, never the revoked scope/root or its outbox.
    // No model/HTTP caller can unpause it; the RPC owner does so only on a new turn.
    suspend(reason = 'parent_stopped') { if (binding) binding.reusable = true; return resetScope(binding,reason,true); },
    sessionChanged() { if (binding) binding.reusable = true; return resetScope(binding,'session_changed',false); },
    resume() { const b = binding; if (!b?.reusable || !valid(b)) return false; b.paused = false; return true; },
    reconcileDelivery,
    status: () => Object.freeze({ prepared: Boolean(binding && !binding.revoked), verified: Boolean(binding?.scope && !binding.revoked) }),
    async dispose() {
      if (disposed) return;
      disposed = true;
      invalidateBinding(binding, 'disposed');
      await preparing?.catch(() => {});
      if (server) {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        server = null;
      }
    },
  });
}
