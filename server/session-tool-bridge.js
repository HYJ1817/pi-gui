import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { materializeDir } from '../lib/assets.js';
import { json, readRawBody } from './http-utils.js';
import { probeSessionToolGuard } from './pi-probes.js';

const fail = code => { throw Object.assign(Error('Workspace tool coordination unavailable; restart this session before retrying.'), { code }); };
const closed = (v, keys) => v && !Array.isArray(v) && typeof v === 'object' && Object.keys(v).every(k => keys.includes(k));
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 256;
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const canonical = p => { const v = fs.realpathSync.native(p); return process.platform === 'win32' ? v.toLowerCase() : v; };
const stamp = p => {
  const s = fs.statSync(p); if (!s.isFile() || s.size > 512*1024) throw Error();
  const bytes = fs.readFileSync(p);
  return JSON.stringify([canonical(p),s.dev,s.ino,s.birthtimeMs,s.mtimeMs,s.size,createHash('sha256').update(bytes).digest('hex')]);
};
const directory = p => { const s = fs.statSync(p); return JSON.stringify([canonical(p),s.dev,s.ino,s.birthtimeMs]); };
const historyNames = new Set(['gui_history_search', 'gui_history_read']);
function historyExtension(launch, fixture) {
  try {
    if (!fixture) {
      const pkg = launch.packageDir();
      const manager = fs.readFileSync(path.join(pkg, 'dist/core/session-manager.d.ts'), 'utf8');
      const api = fs.readFileSync(path.join(pkg, 'dist/core/extensions/types.d.ts'), 'utf8');
      const readOnly = /type\s+ReadonlySessionManager\s*=\s*Pick<SessionManager,([^;]+)>/.exec(manager)?.[1];
      if (!readOnly || !['getSessionId', 'getSessionFile', 'getLeafId', 'getBranch', 'getEntries'].every(name => readOnly.includes('"' + name + '"'))
        || !api.includes('registerTool<')) return null;
    }
    const dir = materializeDir('extensions/pi-gui-history'), file = path.join(dir, 'index.js');
    const files = [file, path.join(dir, 'history.js')].map(target => [target, stamp(target)]);
    const key = canonical(file);
    return { file, current: () => files.every(([target, version]) => stamp(target) === version),
      matches: source => source?.source === 'cli' && source.scope === 'temporary' && source.origin === 'top-level'
        && source.baseDir == null && source.changelogPath == null && path.isAbsolute(source.path) && canonical(source.path) === key };
  } catch { return null; } // Optional capability. Missing assets never prevent ordinary chat.
}
const gitMarker = root => {
  const marker = path.join(root,'.git'), stat = fs.lstatSync(marker,{throwIfNoEntry:false});
  if (!stat) return 'absent';
  if (stat.isSymbolicLink()) fail('stale_workspace');
  return stat.isDirectory() ? directory(marker) : stamp(marker);
};

// One private capability per launched child. Renderer never chooses a root or
// supplies a lock owner. Revocation/Stop cancel waiting calls, never active writers.
// The existing RPC owner supplies the synchronous session-mutation witness; it is
// not reconstructed from a possibly stale get_state response.
export function createSessionToolBridge({ scheduler, launch, getCwd, getRoot = getCwd, readState, supported, toolPolicy: defaultToolPolicy = null, bindToolPolicy = null, history = null,
  capture = () => null, isCurrent = () => true, canRevalidate = () => false, isInitializing = () => false, onEvent = () => {}, audit = null,
  initializationMs = 30000, readTimeoutMs = 1000, retryDelayMs = 50, resolveCoordination = null, allowLegacyPolicy = () => false,
  requireToolApproval = () => false, approvalRevision = () => 0, getPendingEditAcceptance = () => null, isStoppingEdit = null } = {}) {
  let server = null, binding = null, disposed = false, preparing = null, preparingOptions = null, revision = 0;
  const bindings = new Set();
  const sourceKey = () => launch.identityKey?.() ?? launch.packageDir?.() ?? null;
  function sourceStamp() {
    if (supported !== undefined) return null; // explicit offline-fixture contract
    const pkg = launch.packageDir();
    return [stamp(path.join(pkg,'dist/core/extensions/types.d.ts')),stamp(path.join(pkg,'dist/core/session-manager.d.ts'))].join('|');
  }
  function valid(b) {
    try {
      return !disposed && binding === b && !b.revoked && b.cwd === directory(getCwd()) && b.rootIdentity === directory(b.rootPath)
        && b.source === sourceKey() && b.contract === sourceStamp() && b.guardStamp === stamp(b.guardPath)
        && (!b.toolPolicy || b.toolPolicy.current()) && (!b.commonPath || b.commonIdentity === directory(b.commonPath))
        && (b.gitMarker === undefined || b.gitMarker === gitMarker(b.rootPath));
    } catch { return false; }
  }
  function check(b, witness, epoch = b.epoch, revalidating = false) {
    if (!valid(b)) fail('tool_guard_unavailable');
    if (b.epoch !== epoch || !isCurrent(witness)) fail('stale_runtime');
    if (b.witness && !isCurrent(b.witness)
      && !(revalidating && !b.paused && !b.calls.size && canRevalidate(b.witness,witness))) fail('stale_runtime');
  }
  function revalidation(b, witness) {
    // Only the owner may prove that the original child's session epoch advanced
    // and its existing RPC ledger settled. A fresh capture alone proves nothing.
    return Boolean(b.witness && !isCurrent(b.witness) && !b.paused && !b.calls.size && canRevalidate(b.witness,witness));
  }
  function cancelWaits(b) { for (const cancel of [...b.waits]) cancel(); }
  function retire(b) {
    if (b.revoked && !b.calls.size) { b.channel.close(false); if (!b.taskBound) bindings.delete(b); }
  }
  function revoke(b) {
    if (!b || b.revoked) return;
    revision++; b.revoked = true; b.epoch++; b.channel.pause(); cancelWaits(b); b.finishInitial(false); retire(b);
  }
  // All timers/listeners belong to this exact binding. RPC reads cannot be
  // cancelled remotely; their late result is ignored and never changes readiness.
  function bounded(b, operation, timeoutMs) {
    return new Promise(resolve => {
      let done = false;
      const finish = value => { if (done) return; done = true; clearTimeout(timer); b.waits.delete(cancel); resolve(value); };
      const cancel = () => finish(null), timer = setTimeout(cancel, timeoutMs);
      b.waits.add(cancel);
      if (operation) Promise.resolve().then(() => done ? null : operation()).then(finish, () => finish(null));
    });
  }
  async function current(b, expected, witness, epoch = b.epoch, revalidating = false) {
    const verify = () => check(b,witness,epoch,revalidating);
    verify();
    if (!text(expected)) fail('stale_runtime');
    // Concurrent hello/assertReady readers share verification, not separate
    // initialization attempts. Every caller still checks its own full witness.
    if (!b.reading || b.reading.sessionId !== expected || b.reading.epoch !== epoch || !isCurrent(b.reading.witness)) {
      const reading = { sessionId:expected, epoch, witness };
      reading.promise = (async () => {
        let missingOnly = true;
        for (let attempt = 0; attempt < 3; attempt++) {
          verify();
          const state = await bounded(b,readState,readTimeoutMs);
          verify();
          if (state && !Object.hasOwn(state,'__error')) {
            if (state.sessionId !== expected) {
              // A fresh proof for the old native may race the real new hello.
              // Reject it, but do not poison that hello's bounded recovery. No
              // native is rebound here; ordinary unexplained drift still revokes.
              if (b.native && !revalidating) revoke(b);
              fail('stale_runtime');
            }
            b.readUnavailable = false;
            return;
          }
          if (state !== null) missingOnly = false;
          if (attempt < 2) { await bounded(b,null,retryDelayMs); verify(); }
        }
        // No reply is not proof of a new native session. Invalidate every
        // admission proof and block this call. Existing leases still belong
        // to their callers. Only a fresh strict read can restore readiness.
        if (missingOnly && b.native === expected && !revalidating) {
          revision++;
          b.readUnavailable = true;
          for (const [id, call] of b.calls) {
            if (!call.granted) b.channel.cancel(id);
          }
          fail('tool_state_unavailable');
        }
        if (b.native) revoke(b);
        fail('tool_guard_unavailable');
      })().finally(() => { if (b.reading === reading) b.reading = null; });
      b.reading = reading;
    }
    await b.reading.promise;
    verify();
  }
  function unrelated(b, event) {
    // Pi 1.6 rpc-mode.js forwards runner ext.path as extensionPath. loader.js
    // retains the supplied full path; command:*, <boundary>, missing/relative
    // paths are not proven extension identities. Never guess by basename.
    try {
      let source = event.extensionPath;
      if (typeof source !== 'string' || !source || /[\x00-\x1f\x7f]/.test(source)) return false;
      if (source.startsWith('file:')) { const url = new URL(source); if (url.search || url.hash) return false; source = fileURLToPath(url); }
      if (!path.isAbsolute(source) || !fs.statSync(source).isFile()) return false;
      return canonical(source) !== canonical(b.guardPath) && (!b.toolPolicy?.controlPath || canonical(source) !== canonical(b.toolPolicy.controlPath));
    } catch { return false; }
  }
  async function route(req,res) {
    const b = [...bindings].find(candidate => same(req.headers['x-pi-gui-tool-token'],candidate.token));
    if (req.method !== 'POST' || req.headers.origin || !b) return json(res,403,{ok:false,code:'unauthorized'});
    try {
      const body = JSON.parse((await readRawBody(req,req.url === '/begin' || req.url === '/history' ? 16*1024 : 4096)).toString('utf8'));
      if (disposed) fail('tool_guard_unavailable');
      if (req.url === '/end') {
        if (!closed(body,['sessionId','callId']) || !text(body.callId)) fail('invalid_request');
        const call = b.calls.get(body.callId);
        // A queued begin cancelled by Stop never acquired a writer. Pi still
        // emits execution_end/settled for that blocked call; ending an absent
        // lease is an idempotent no-op, not a new guard failure or a lock release.
        if (!call && body.sessionId === b.native && text(b.native)) return json(res,200,{ok:true});
        if (!call || call.sessionId !== body.sessionId) fail('stale_runtime');
        // A genuine execution_end remains usable after revocation/Stop. Only
        // this record's end or authoritative settled/cleanup may release it.
        await audit?.({phase:'end',callId:body.callId});
        if (disposed || b.calls.get(body.callId) !== call) fail('stale_runtime');
        b.channel.release(body.callId); b.calls.delete(body.callId); retire(b);
        return json(res,200,{ok:true});
      }
      if (b !== binding || !valid(b)) fail('tool_guard_unavailable');
      const witness = capture(body.sessionId); let epoch = b.epoch;
      if (req.url === '/fault') {
        if (!closed(body,['sessionId']) || !text(body.sessionId)) fail('invalid_request');
        // Exhausting a real session_start's transition budget is terminal too.
        // Revocation never releases its outstanding/unknown writer leases.
        const advancing = isInitializing(b.witness,witness) || canRevalidate(b.witness,witness);
        if (b.native && body.sessionId !== b.native) {
          if (!advancing) fail('stale_runtime');
        } else if (!advancing) check(b,witness,epoch);
        revoke(b); return json(res,200,{ok:true});
      }
      if (req.url === '/hello') {
        if (!closed(body,['sessionId']) || !text(body.sessionId)) fail('invalid_request');
        const changingNative = Boolean(b.native && body.sessionId !== b.native);
        // This is only a non-authorizing retry hint for an actual in-flight RPC
        // mutation. It must not bind a native, finish initialization or touch leases.
        if (changingNative && !b.paused && !b.calls.size && isInitializing(b.witness,witness)) fail('tool_guard_initializing');
        // Stop invalidates this proof, not a previously verified parent. Both
        // captures must still belong to the same owner, including during Stop.
        const interrupted = () => {
          if (!valid(b) || b.native !== body.sessionId) return false;
          const owned = w => isCurrent(w) || isStoppingEdit?.(w);
          if (owned(b.witness) && owned(witness)) return true;
          // Classic has no Stop-only predicate. While paused it rejects even
          // the current owner. Exact snapshots can only classify cancellation:
          // resume and the next hello still require the owner's live checks.
          return !isStoppingEdit && b.paused && witness?.owner && witness.sessionId === body.sessionId
            && isDeepStrictEqual(b.witness,witness) && isDeepStrictEqual(witness,capture(body.sessionId));
        };
        // After Stop, the child's HTTP hello can overtake the RPC reply for
        // an explicit edit. Wait for the owner to resume *this* submission.
        // No /begin, changing native, approval or lease can use that wait.
        const edit = b.paused && b.native === body.sessionId && isCurrent(witness) && getPendingEditAcceptance();
        const rejectEdit = () => {
          // A second Stop cancels the outstanding call, not the whole
          // extension. A replaced owner or binding remains terminal.
          if (interrupted()) fail('tool_edit_interrupted');
          fail('stale_runtime');
        };
        if (edit) {
          check(b,witness,epoch);
          if (await bounded(b,() => edit,readTimeoutMs) !== true || res.destroyed || b.epoch !== epoch) rejectEdit();
          check(b,witness,epoch);
        }
        if (b.paused && !edit && interrupted()) fail('tool_wait_cancelled');
        if (b.paused || !isCurrent(witness)) fail('stale_runtime');
        const refreshing = revalidation(b,witness), previousNative = b.native;
        check(b,witness,epoch,refreshing);
        if (changingNative) {
          if (b.calls.size || !refreshing) fail('stale_runtime');
          // Retire old reads/proofs, but retain the original child's hello fact
          // until both the owner and a new strict native read have been proved.
          revision++; b.epoch++; epoch = b.epoch;
        }
        try {
          await current(b,body.sessionId,witness,epoch,refreshing);
          check(b,witness,epoch,refreshing);
          if (b.paused || b.native !== previousNative && b.native !== body.sessionId) fail('stale_runtime');
          b.native = body.sessionId; b.witness = witness; b.finishInitial(true);
        } catch (error) {
          if (edit && b.epoch !== epoch) rejectEdit();
          if (previousNative === body.sessionId && !refreshing && b.lastPauseEpoch > epoch && interrupted()) fail('tool_wait_cancelled');
          if (changingNative && b.epoch === epoch) revoke(b);
          throw error;
        }
        return json(res,200,{ok:true,approvalRequired:requireToolApproval() === true,approvalRevision:approvalRevision()});
      }
      if (body.sessionId !== b.native || !text(b.native)) fail('stale_runtime');
      if (req.url === '/history') {
        if (!b.history || !closed(body, ['sessionId','toolCallId','action','input']) || !text(body.toolCallId)
          || !['search','read'].includes(body.action)) fail('invalid_request');
        // Only the verified, already approved tool execution may use this
        // binding. The extension's launch token alone cannot authorize a read.
        const calls = [...b.calls.values()].filter(call => call.toolCallId === body.toolCallId);
        const call = calls[0];
        if (calls.length !== 1 || call.kind !== 'history' || call.toolName !== 'gui_history_' + body.action) fail('tool_policy_denied');
        const controller = new AbortController();
        const cancel = () => controller.abort();
        const verify = () => {
          check(b, witness, epoch);
          if (controller.signal.aborted || res.destroyed || b.paused || !call.granted || call.epoch !== epoch
            || !isCurrent(call.witness) || ![...b.calls.values()].includes(call) || !b.history.current()) fail('stale_runtime');
        };
        b.waits.add(cancel); res.once('close', cancel);
        try {
          verify();
          const data = await history({ cwd: getCwd(), action: body.action, input: body.input, signal: controller.signal, verify });
          verify();
          return json(res, 200, { ok: true, data });
        } finally { b.waits.delete(cancel); res.off('close', cancel); }
      }
      if (req.url !== '/begin') fail('invalid_request');
      if (!closed(body,['sessionId','callId','toolCallId','readOnly','approvalApproved','approvalRevision',...(b.toolPolicy?['evidence','launchProof','registry']:[]),...(audit?['audit']:[])]) || !text(body.callId) || !text(body.toolCallId) || typeof body.readOnly !== 'boolean'
        || Object.hasOwn(body,'approvalApproved') && typeof body.approvalApproved !== 'boolean' || b.calls.has(body.callId)) fail('invalid_request');
      // The extension reports a registry observation, not its own authorization.
      // Only the policy and per-launch proof bound by backend prepare can classify
      // control/native tools; a request's readOnly flag is ignored on this path.
      let classification = b.toolPolicy
        ? same(body.launchProof,b.policyProof) ? b.toolPolicy.classify(body.evidence) : fail('tool_policy_denied')
        : {readOnly:body.readOnly,kind:'unknown'};
      if (b.history && historyNames.has(body.evidence?.name)) {
        if (!b.history.current() || !b.history.matches(body.evidence.source)) fail('tool_policy_denied');
        classification = { readOnly: true, kind: 'history' };
      }
      const spawnControl = b.toolPolicy?.role === 'parent' && classification.kind === 'control'
        && body.evidence?.name === 'gui_subagent_spawn';
      if (spawnControl && !Object.hasOwn(body,'registry') || !spawnControl && Object.hasOwn(body,'registry')) fail('tool_policy_denied');
      const parentBuiltins = spawnControl ? b.toolPolicy.captureBuiltins(body.registry) : null;
      if (body.audit !== undefined && (!closed(body.audit,['kind','path','expectedHash']) || !['read','write','edit','unknown'].includes(body.audit.kind)
        || body.audit.path !== null && (typeof body.audit.path !== 'string' || body.audit.path.length > 512)
        || body.audit.expectedHash !== null && !/^[a-f0-9]{64}$/.test(body.audit.expectedHash))) fail('invalid_request');
      if (b.paused) fail('tool_wait_cancelled');
      const refreshing = revalidation(b,witness);
      await current(b,b.native,witness,epoch,refreshing);
      check(b,witness,epoch,refreshing);
      const checkApproval = () => {
        if (requireToolApproval() && body.approvalApproved !== true
          || Object.hasOwn(body,'approvalRevision') && body.approvalRevision !== approvalRevision()) fail('tool_approval_required');
      };
      checkApproval();
      b.witness = witness;
      if (b.paused || b.calls.has(body.callId)) fail('tool_wait_cancelled');
      // A nested control call under codemode/another writer would still inherit
      // that outer writer's lifetime. Refuse instead of allowing parent wait to
      // hold the workspace while waiting for its child to acquire the same lock.
      // Include queued writers. Registration is synchronous, so either arrival
      // order reserves its place before the scheduler can yield to the other.
      for (const existing of b.calls.values()) {
        if (classification.kind === 'control' && !existing.readOnly
          || !classification.readOnly && existing.kind === 'control') fail('tool_writer_busy');
      }
      const admissionRevision = revision;
      const call = {toolCallId:body.toolCallId,toolName:body.evidence?.name ?? null,kind:classification.kind,
        parentBuiltins,sessionId:body.sessionId,witness,epoch,readOnly:classification.readOnly,granted:false};
      b.calls.set(body.callId,call);
      const disconnected = () => b.channel.cancel(body.callId);
      res.once('close',disconnected);
      try {
        await b.channel.acquire(body.callId,classification); call.granted = true;
        check(b,witness,epoch);
        if (admissionRevision !== revision || b.readUnavailable) fail('tool_state_unavailable');
        await audit?.({phase:'begin',callId:body.callId,audit:body.audit});
        check(b,witness,epoch);
        if (admissionRevision !== revision || b.readUnavailable) fail('tool_state_unavailable');
        checkApproval();
        if (b.paused || res.destroyed || b.calls.get(body.callId) !== call) fail('tool_wait_cancelled');
      } catch (error) {
        // Acquisition failure never owned a writer. Once granted, loss of an ACK
        // is unknown execution, not permission to release another session's lock.
        if (!call.granted && b.calls.get(body.callId) === call) b.calls.delete(body.callId);
        retire(b);
        if (!call.granted && b.readUnavailable && b.epoch === epoch && valid(b)) fail('tool_state_unavailable');
        throw error;
      } finally { res.off('close',disconnected); }
      return json(res,200,{ok:true});
    } catch(e) { return json(res,409,{ok:false,code:['tool_state_unavailable','tool_writer_busy','stale_runtime','tool_edit_interrupted','tool_guard_initializing','invalid_request','tool_wait_cancelled','stale_workspace','workspace_revert_busy','tool_policy_denied','tool_lease_upgrade','tool_approval_required'].includes(e.code)?e.code:'tool_guard_unavailable'}); }
  }
  function controlCall(toolCallId, toolName) {
    const b = binding;
    if (!b || !text(toolCallId) || !valid(b) || b.paused || !b.native || b.toolPolicy?.role !== 'parent') fail('tool_policy_unproven');
    const matches = [...b.calls.values()].filter(call => call.toolCallId === toolCallId);
    if (matches.length !== 1) fail('tool_policy_unproven');
    const call = matches[0], witness = capture(b.native);
    if (!call.granted || call.kind !== 'control' || call.toolName !== toolName
      || call.epoch !== b.epoch || !isCurrent(call.witness)) fail('tool_policy_unproven');
    check(b,witness,b.epoch);
    return call;
  }
  return {
    available: () => true,
    revision: () => revision,
    restartWrites() {
      // A call keeps its identity from queueing through grant. Revoked bindings
      // can still own writers until their end, settlement or confirmed cleanup.
      const writes = [];
      for (const b of bindings) {
        for (const call of b.calls.values()) if (!call.readOnly) writes.push(call);
      }
      return writes;
    },
    parentCapable: () => Boolean(binding?.toolPolicy?.role === 'parent' && valid(binding)),
    coordinationReady() {
      try { const b = binding; return Boolean(b?.toolPolicy && b.gitMarker !== undefined && !b.paused && !b.readUnavailable
        && valid(b) && b.native && b.witness && isCurrent(b.witness)); }
      catch { return false; }
    },
    prepare(options = {}) {
      if (!closed(options,['toolPolicy','taskLease','commonDir'])) fail('invalid_request');
      const prepared = {toolPolicy:defaultToolPolicy,...options};
      if (defaultToolPolicy && prepared.toolPolicy !== defaultToolPolicy) fail('tool_policy_unproven');
      if (preparing) {
        if (['toolPolicy','taskLease','commonDir'].some(k => prepared[k] !== preparingOptions[k])
          || Object.hasOwn(prepared,'commonDir') !== Object.hasOwn(preparingOptions,'commonDir')) fail('tool_policy_unproven');
        return preparing;
      }
      // Snapshot the backend options before awaiting. No request body can select
      // policy, workspace/common-dir or the opaque scheduler task binding.
      preparingOptions = prepared;
      preparing = (async () => {
        revoke(binding);
        const capable = supported !== undefined ? supported : probeSessionToolGuard(launch.packageDir()).state === true;
        if (disposed || !await capable) return null;
        const cwd = directory(getCwd()), source = sourceKey(), contract = sourceStamp();
        const guardPath = path.join(materializeDir('extensions/pi-gui-tool-guard'),'index.js'), guardStamp = stamp(guardPath);
        // Cross-subsystem policy comes only from the composition root. A missing
        // binder/result must not silently downgrade a restricted child to legacy.
        let toolPolicy = null, legacyPolicy = false;
        if (prepared.toolPolicy != null) {
          try { toolPolicy = typeof bindToolPolicy === 'function' ? bindToolPolicy(prepared.toolPolicy,launch) : fail('tool_policy_unproven'); }
          catch (error) {
            // Composition may preserve ordinary chat on an unknown parent source.
            // Such a channel is explicitly uncoordinated; scheduler refuses it
            // whenever a native scope exists. Restricted launch still checks its
            // complete allowlist/proof and cannot use this fallback.
            if (allowLegacyPolicy() !== true || Object.hasOwn(prepared,'commonDir') || prepared.taskLease != null) throw error;
            legacyPolicy = true;
          }
        }
        if (prepared.toolPolicy != null && !legacyPolicy && (!toolPolicy || typeof toolPolicy.current !== 'function' || typeof toolPolicy.classify !== 'function'
          || !['parent','child','session'].includes(toolPolicy.role) || !['read','write'].includes(toolPolicy.access)
          || toolPolicy.role === 'parent' && typeof toolPolicy.captureBuiltins !== 'function'
          || !Array.isArray(toolPolicy.args) || toolPolicy.args.some(arg => typeof arg !== 'string')
          || !toolPolicy.current())) fail('tool_policy_unproven');
        const rootPath = await getRoot(), rootIdentity = directory(rootPath);
        const marker = (!legacyPolicy && resolveCoordination !== null) || Object.hasOwn(prepared,'commonDir') ? gitMarker(rootPath) : undefined;
        // Composition-only resolver runs for EVERY ordinary/parent/child launch,
        // before registration. Never infer non-Git from a failed/unknown probe.
        let coordination = prepared;
        if (!legacyPolicy && resolveCoordination !== null) {
          const resolved = await resolveCoordination(Object.freeze({root:rootPath,cwd:getCwd()}));
          if (!closed(resolved,['commonDir','taskLease']) || !Object.hasOwn(resolved,'commonDir')
            || Object.keys(resolved).some(k => Object.hasOwn(prepared,k) && prepared[k] !== resolved[k])) fail('tool_coordination_unproven');
          coordination = {...prepared,...resolved};
        }
        if (coordination.taskLease != null && (toolPolicy?.role !== 'child' || toolPolicy.access !== 'write' || !coordination.commonDir)) fail('tool_policy_unproven');
        if (Object.hasOwn(coordination,'commonDir') && !toolPolicy) fail('tool_policy_unproven');
        const commonPath = coordination.commonDir ?? null, commonIdentity = commonPath ? directory(commonPath) : null;
        if (Object.hasOwn(coordination,'commonDir') && marker !== gitMarker(rootPath)) fail('stale_workspace');
        if (disposed || cwd !== directory(getCwd()) || rootIdentity !== directory(rootPath) || source !== sourceKey() || contract !== sourceStamp() || toolPolicy && !toolPolicy.current()) return null;
        const b = {token:randomUUID(),policyProof:toolPolicy?randomUUID():null,toolPolicy,taskBound:coordination.taskLease!=null,gitMarker:Object.hasOwn(coordination,'commonDir')?marker:undefined,commonPath,commonIdentity,cwd,source,contract,guardPath,guardStamp,rootPath,rootIdentity,native:null,epoch:0,lastPauseEpoch:0,revoked:false,paused:false,calls:new Map(),waits:new Set()};
        b.initial = new Promise(resolve => {
          let done = false;
          b.finishInitial = value => { if (done) return; done = true; clearTimeout(b.initialTimer); resolve(value); };
        });
        b.channel = scheduler.channel(rootPath,{onState:state => onEvent({type:'tool_wait_state',toolCallId:b.calls.get(state.callId)?.toolCallId,waiting:state.waiting}),
          ...(Object.hasOwn(coordination,'commonDir')?{commonDir:coordination.commonDir}:{}),...(coordination.taskLease!=null?{taskLease:coordination.taskLease}:{})});
        binding = b; bindings.add(b);
        b.initialTimer = setTimeout(() => revoke(b),initializationMs);
        if (!server) {
          server = http.createServer((req,res) => { void route(req,res); }); server.requestTimeout = 10000; server.headersTimeout = 10000;
          await new Promise((resolve,reject) => { const error = e => { server.off('listening',ready); reject(e); }; const ready = () => { server.off('error',error); resolve(); }; server.once('error',error); server.once('listening',ready); server.listen(0,'127.0.0.1'); });
        }
        if (!valid(b)) { revoke(b); return null; }
        b.installed = true;
        b.history = history && toolPolicy && toolPolicy.role !== 'child' ? historyExtension(launch, supported !== undefined) : null;
        const historyArgs = b.history ? ['--extension', b.history.file] : [];
        return {args:[...(toolPolicy?.args || []),'--extension',guardPath,...historyArgs],env:{PI_GUI_TOOL_URL:`http://127.0.0.1:${server.address().port}`,PI_GUI_TOOL_TOKEN:b.token,
          ...(toolPolicy?{PI_GUI_TOOL_POLICY_PROOF:b.policyProof}:{}),
          ...(audit?{PI_GUI_CANDIDATE_AUDIT:'1',PI_GUI_TOOL_REVERT_SOURCE:path.join(materializeDir('extensions/pi-gui-revert'),'index.js')}:{})}};
      })().finally(() => { preparing = null; preparingOptions = null; });
      return preparing;
    },
    ready(cwd = getCwd(), sessionId = binding?.native) {
      try { const b = binding; return Boolean(b && valid(b) && !b.readUnavailable && b.native && b.native === sessionId && b.cwd === directory(cwd) && b.witness !== undefined && isCurrent(b.witness)); }
      catch { return false; }
    },
    assertApprovalReady() {
      if (requireToolApproval() && !this.ready()) fail('tool_guard_unavailable');
    },
    async recoverState({ approvalOnly = false } = {}) {
      if (binding?.readUnavailable && (!approvalOnly || requireToolApproval())) await this.assertReady();
    },
    assertControlCall(toolCallId, toolName) { controlCall(toolCallId,toolName); return true; },
    captureParentBuiltins(toolCallId) {
      const call = controlCall(toolCallId,'gui_subagent_spawn');
      if (!Array.isArray(call.parentBuiltins)) fail('tool_policy_unproven');
      return Object.freeze([...call.parentBuiltins]);
    },
    status: () => ({installed:Boolean(binding?.installed && !disposed),verified:Boolean(binding?.native && !binding.readUnavailable && !binding.revoked && !disposed)}),
    async assertReady() {
      const b = binding, expectedRevision = revision;
      if (!b || !valid(b)) fail('tool_guard_unavailable');
      if (!b.native) await bounded(b,() => b.initial,initializationMs);
      if (!valid(b) || !b.native) fail('tool_guard_unavailable');
      if (revision !== expectedRevision) fail('stale_runtime');
      const witness = capture(b.native), epoch = b.epoch, refreshing = revalidation(b,witness);
      try { await current(b,b.native,witness,epoch,refreshing); }
      catch (error) {
        if (error.code === 'tool_state_unavailable') fail('tool_guard_unavailable');
        throw error;
      }
      check(b,witness,epoch,refreshing);
      b.witness = witness;
      return () => revision === expectedRevision && b.epoch === epoch && valid(b) && isCurrent(witness);
    },
    resume() {
      const b = binding;
      if (!b || !valid(b) || b.readUnavailable || !b.native || b.witness === undefined || !isCurrent(b.witness)) return false;
      b.paused = false; b.channel.resume(); return true;
    },
    pause() { revision++; const b = binding; if (!b) return; b.paused = true; b.lastPauseEpoch = ++b.epoch; b.channel.pause(); cancelWaits(b); },
    observe(event) {
      const b = binding; if (!b) return;
      if (event.type === 'agent_settled') { b.channel.settle(); b.calls.clear(); }
      if (event.type === 'extension_error' && !unrelated(b,event)) revoke(b);
    },
    invalidate() { revoke(binding); },
    confirmCleanup() { for (const b of bindings) { revoke(b); b.channel.close(true); } bindings.clear(); },
    async dispose() {
      disposed = true;
      for (const b of bindings) { revoke(b); b.channel.close(false); }
      if (server) { server.closeIdleConnections?.(); await new Promise(resolve=>server.close(resolve)); server = null; }
    },
  };
}
