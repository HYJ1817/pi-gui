import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const failure = code => Object.assign(Error(code === 'tool_approval_required'
  ? '这次调用需要工具审批，未执行。 / Tool approval is now required; this call did not run.'
  : 'Workspace tool coordination unavailable; restart this session before retrying.'), {code});
// No raw arguments, command text or contents enter this transport. Native policy
// adds only a private registry-source proof (never logs/renderer/diagnostics).
// begin may wait for another writer; hello/end/fault have a finite control budget.
export function toolTransport(connection, action, body, {signal,timeoutMs = action === 'begin' ? 0 : 8000} = {}) {
  return new Promise((resolve,reject) => {
    let target;
    try { target = new URL(connection.url); if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !connection.token) throw Error(); }
    catch { reject(failure('tool_guard_unavailable')); return; }
    if (signal?.aborted) { reject(failure('tool_wait_cancelled')); return; }
    const payload = Buffer.from(JSON.stringify(body));
    let done = false, timer;
    const finish = (error,value) => {
      if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort',abort);
      if (error) reject(error); else resolve(value);
    };
    const abort = () => { finish(failure('tool_wait_cancelled')); req.destroy(); };
    const req = http.request(new URL('/'+action,target),{method:'POST',headers:{'content-type':'application/json','content-length':payload.length,'x-pi-gui-tool-token':connection.token}},res => {
      const chunks = []; let size = 0;
      res.on('data',chunk => { size += chunk.length; if (size > 4096) { finish(failure('tool_guard_unavailable')); req.destroy(); } else chunks.push(chunk); });
      res.on('error',() => finish(failure('tool_guard_unavailable')));
      res.on('aborted',() => finish(failure('tool_guard_unavailable')));
      res.on('end',() => {
        try {
          const value = JSON.parse(Buffer.concat(chunks));
          if (res.statusCode !== 200 || value.ok !== true) {
            const code = ['tool_state_unavailable','tool_writer_busy','stale_runtime','tool_edit_interrupted','tool_guard_initializing','invalid_request','tool_wait_cancelled','unauthorized','tool_policy_denied','tool_lease_upgrade','tool_approval_required'].includes(value.code) ? value.code : 'tool_guard_unavailable';
            finish(failure(code)); return;
          }
          finish(null,value);
        } catch { finish(failure('tool_guard_unavailable')); }
      });
    });
    req.on('error',() => finish(failure('tool_guard_unavailable')));
    signal?.addEventListener('abort',abort,{once:true});
    if (timeoutMs > 0) timer = setTimeout(() => { finish(failure('tool_guard_unavailable')); req.destroy(); },timeoutMs);
    req.end(payload);
  });
}

// Fixed labels and sizes only. This text goes through Pi's ordinary confirm
// channel, which is also visible in session event buffers.
function approvalSummary(name, input, cwd, source) {
  if (source?.source !== 'builtin') return '扩展工具，无法核实操作范围。 / Extension tool, scope unknown.';
  if (name === 'bash' && typeof input?.command === 'string') {
    const bytes = Buffer.byteLength(input.command);
    return `执行 Shell 命令（${bytes} 字节），可能修改文件或访问网络。 / Shell command (${bytes} bytes), may modify files or access the network.`;
  }
  const action = { read: '读取文件', write: '写入或覆盖文件', edit: '修改文件', ls: '列出目录', grep: '搜索内容', find: '查找文件' };
  if (!Object.hasOwn(action, name)) return '操作范围未知。 / Scope unknown.';
  const target = input?.path;
  let scope = '路径范围未知 / path unknown';
  if (typeof target === 'string' && target && !/^(?:~|@|file:|[a-z]:[^\\/])/i.test(target)) {
    const relative = path.relative(cwd, path.resolve(cwd, target));
    const outside = path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep);
    scope = outside ? '路径指向工作目录外 / outside working directory' : '路径位于工作目录内 / inside working directory';
    scope += '（未核实链接 / links unchecked）';
  }
  const size = name === 'write' && typeof input?.content === 'string' ? Buffer.byteLength(input.content) : null;
  return `${action[name]} · ${scope}` + (size === null ? '' : ` · ${size} 字节 / bytes`);
}

// Only project recognized fields on explicit inspection. Filter the whole
// body before clipping, including the old half of each replacement.
const sensitive = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|token|passw|secret|credential|authorization|cookie|api[_ -]?key|bearer|private[ _-]?(?:key|value)|[a-z]+:\/\/|[a-z0-9_-]{32}|(?:sk-|gh[pousr]_)[a-z0-9_-]{10}|(?:^|[\\/])(?:\.env\b|\.ssh\b|id_rsa\b|auth\.json\b)|\.(?:pem|pfx|key)\b/i;
function fileChangeDetails(name, input) {
  const { path: target } = input;
  const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
  const pair = change => exact(change, ['oldText','newText'])
    && typeof change.oldText === 'string' && typeof change.newText === 'string';
  let change;
  if (name === 'write' && exact(input, ['path','content']) && typeof input.content === 'string') {
    change = { content: input.content };
  } else if (name === 'edit') {
    if (exact(input, ['path','edits']) && Array.isArray(input.edits) && input.edits.length
      && input.edits.length <= 16 && input.edits.every(pair)) change = { edits: input.edits };
    else if (exact(input, ['path','oldText','newText']) && pair({oldText:input.oldText,newText:input.newText})) {
      change = { oldText: input.oldText, newText: input.newText };
    }
  }
  const safePath = typeof target === 'string' && target.trim() && target.length <= 420
    && !/[\r\n\t]/.test(target) && !sensitive.test(target);
  const values = change?.edits ? change.edits.flatMap(e => [e.oldText, e.newText]) : Object.values(change || {});
  if (!safePath || !change || values.some(value => sensitive.test(value))) {
    const shown = safePath ? { path: target } : {};
    if (name === 'write' && typeof input.content === 'string') shown.contentBytes = Buffer.byteLength(input.content);
    return { text: name + ' · ' + JSON.stringify(shown) + ' · 部分参数已隐藏 / Some fields hidden', complete:false };
  }
  return { text: name + ' · ' + JSON.stringify({path:target, ...change}), complete:true };
}

function approvalDetails(name, input) {
  if (name === 'write' || name === 'edit') return fileChangeDetails(name, input);
  const fields = {
    read: ['path','offset','limit'], ls: ['path','limit'], find: ['path','pattern','limit'],
    grep: ['path','pattern','glob','ignoreCase','literal','context','limit'],
    bash: ['command','timeout'],
  };
  const shown = {};
  let complete = true;
  for (const [key,value] of Object.entries(input)) {
    if (!fields[name].includes(key)) { complete = false; continue; }
    if (typeof value === 'string') {
      if (value.length > 420 || /[\r\n\t]/.test(value) || sensitive.test(value)
        || key === 'command' && !/^(?:git (?:status|diff|log|show|branch)|pwd|ls|dir)(?: [\w./-]+)*$/.test(value)) {
        complete = false; continue;
      }
    } else if (!Number.isSafeInteger(value) && typeof value !== 'boolean') { complete = false; continue; }
    shown[key] = value;
  }
  const details = JSON.stringify(shown);
  const suffix = complete ? '' : ' · 部分参数已隐藏 / Some fields hidden';
  return { text: name + ' · ' + details + suffix, complete };
}

const deny = '拒绝 / Reject', once = '允许一次 / Allow once';
const inspect = '查看参数 / View arguments';
const remember = '本会话始终允许相同参数 / Always allow identical arguments this session';

export function installToolGuard(pi, connection) {
  let state = null, disposed = false, epoch = 0;
  const leases = new Map();
  const post = (s,action,body,options = {}) => connection.post
    ? connection.post(action,{sessionId:s.native,...body},options)
    : toolTransport(connection,action,{sessionId:s.native,...body},options);
  function valid(s,ctx) {
    return !disposed && state === s && !s.controller.signal.aborted && ctx.cwd === s.cwd && ctx.sessionManager.getSessionId() === s.native;
  }
  function check(s,ctx) { if (!valid(s,ctx)) throw failure('stale_runtime'); if (s.failed) throw failure('tool_guard_unavailable'); }
  function start(ctx) {
    state?.controller.abort();
    state = {native:ctx.sessionManager.getSessionId(),cwd:ctx.cwd,epoch:++epoch,controller:new AbortController(),failed:false,pending:null,verified:false,grants:new Set()};
    return state;
  }
  function delay(ms,signal) {
    return new Promise((resolve,reject) => {
      const finish = cancelled => { clearTimeout(timer); signal.removeEventListener('abort',abort); if (cancelled) reject(failure('stale_runtime')); else resolve(); };
      const abort = () => finish(true), timer = setTimeout(() => finish(false),ms);
      if (signal.aborted) abort(); else signal.addEventListener('abort',abort,{once:true});
    });
  }
  async function markFailed(s) {
    s.failed = true; s.verified = false;
    // session_start cannot await get_state: Pi binds extensions before attaching
    // stdin (1.6 rpc-mode.js:249,663). Report a fixed private terminal fault after
    // bounded initialization instead of swallowing the asynchronous exception.
    try { await post(s,'fault',{}, {signal:s.controller.signal,timeoutMs:1000}); }
    catch { s.faultUnconfirmed = true; } // backend initialization deadline also revokes
  }
  async function hello(ctx) {
    const s = state || start(ctx); check(s,ctx);
    if (!s.pending) {
      s.pending = (async () => {
        const deadline = Date.now() + 8000;
        for (let attempt = 0; attempt < 3 && Date.now() < deadline; attempt++) {
          check(s,ctx);
          try {
            const result = await post(s,'hello',{}, {signal:s.controller.signal,timeoutMs:Math.max(1,deadline-Date.now())});
            check(s,ctx); if (Date.now() >= deadline) throw failure('tool_guard_unavailable');
            // The real private transport must carry the server's explicit
            // policy bit. Test/in-process adapters from older callers may omit
            // it and retain the historical disabled default.
            if (!connection.post && typeof result.approvalRequired !== 'boolean') throw failure('tool_guard_unavailable');
            s.verified = true;
            if (s.revision !== result.approvalRevision || !result.approvalRequired) s.grants.clear();
            s.revision = result.approvalRevision;
            return { approvalRequired:result.approvalRequired === true, revision:s.revision };
          } catch (error) {
            if (!valid(s,ctx)) throw failure('stale_runtime');
            // A verified session may lose this call to Stop. Never retry it
            // across resume or turn a single interruption into a session fault.
            if (s.verified && ['tool_state_unavailable','tool_edit_interrupted','tool_wait_cancelled'].includes(error?.code)) throw error;
            if (['stale_runtime','invalid_request','unauthorized','tool_wait_cancelled'].includes(error?.code)) {
              await markFailed(s); throw failure(error.code);
            }
            // initializing is a non-authorizing hint, not a new session or a new
            // budget. Keep the same controller/native/cwd and the same 3 tries.
            if (attempt < 2 && Date.now() < deadline) await delay(Math.min((connection.retryDelayMs ?? 100) * (attempt+1),deadline-Date.now()),s.controller.signal);
          }
        }
        // A lost hello reply grants no execution. Keep a previously verified
        // session retryable, but require a new hello and begin for every call.
        if (s.verified) throw failure('tool_state_unavailable');
        await markFailed(s);
        throw failure('tool_guard_unavailable');
      })().finally(() => { s.pending = null; });
    }
    const policy = await s.pending; check(s,ctx);
    return { state:s, ...policy };
  }
  pi.on('session_start',(_event,ctx) => {
    const s = start(ctx);
    // Do not clear outstanding leases on session replacement. Their execution
    // outcome is unknown until the owning end/settled or confirmed parent cleanup.
    void hello(ctx).catch(async () => { if (valid(s,ctx) && !s.failed) await markFailed(s); });
  });
  pi.on('session_shutdown',() => { state?.controller.abort(); });
  const stateUnavailable = () => ({block:true,reason:'Session state could not be verified. This tool did not run. Retry when the session responds.'});
  const cancelledCall = () => ({block:true,reason:'Tool call cancelled. This tool did not run.'});
  pi.on('tool_call',async(event,ctx) => {
    let proof;
    try { proof = await hello(ctx); }
    catch (error) {
      if (error?.code === 'tool_state_unavailable' && state?.verified) return stateUnavailable();
      if (error?.code === 'tool_edit_interrupted') return {block:true,reason:'Edit confirmation interrupted. This tool did not run.'};
      if (error?.code === 'tool_wait_cancelled' && state?.verified) return cancelledCall();
      throw error;
    }
    const { state:s, approvalRequired } = proof; check(s,ctx);
    if (ctx.signal?.aborted) return cancelledCall();
    if (leases.has(event.toolCallId)) throw failure('invalid_request');
    const snapshot = () => {
      const matches = pi.getAllTools().filter(t => t.name === event.toolName);
      if (connection.policyProof && matches.length !== 1) throw failure('tool_policy_denied');
      const source = matches[0]?.sourceInfo;
      const evidence = {name:event.toolName,source:source ? Object.fromEntries(['source','path','scope','origin','baseDir','changelogPath'].filter(key => source[key] !== undefined).map(key => [key,source[key]])) : null};
      return {source,evidence,unique:matches.length === 1,identity:JSON.stringify([matches.length,evidence])};
    };
    // Capture values, not a reference to mutable sourceInfo. The registry is read
    // again before and after the awaited grant; source overrides cannot inherit a
    // previous builtin/control classification.
    const observed = snapshot(), source = observed.source, sourceIdentity = observed.identity;
    const readOnly = ['read','ls','find','grep'].includes(event.toolName) && source?.source === 'builtin';
    const { toolCallId } = event;
    const input = approvalRequired ? JSON.stringify(event.input) : null;
    const lease = {id:randomUUID(),state:s,submitted:false}; leases.set(toolCallId,lease);
    const signal = ctx.signal ? AbortSignal.any([s.controller.signal,ctx.signal]) : s.controller.signal;
    function checkCall() {
      check(s,ctx);
      if (signal.aborted || leases.get(toolCallId) !== lease || event.toolCallId !== toolCallId
        || snapshot().identity !== sourceIdentity || approvalRequired && JSON.stringify(event.input) !== input) throw failure('stale_runtime');
    }
    let audit;
    try {
      let approvalApproved = false, grant = null, rememberGrant = false;
      if (approvalRequired) {
        const name = /^[A-Za-z0-9_.:-]{1,80}$/.test(event.toolName) ? event.toolName : 'tool';
        if (typeof ctx.ui?.confirm !== 'function') return {block:true,reason:'Tool approval is unavailable.'};
        try {
          const summary = approvalSummary(name, event.input, ctx.cwd, source);
          const reviewable = observed.unique && source?.source === 'builtin' && typeof ctx.ui.select === 'function'
            && ['read','ls','find','grep','write','edit','bash'].includes(name) && event.input && typeof event.input === 'object';
          if (!reviewable) {
            approvalApproved = await ctx.ui.confirm('确认工具执行 / Confirm tool execution',
              `${name} · ${summary}\n不会展示原始参数。是否仅允许本次调用？ / Raw arguments hidden. Allow this call once?`, {signal,timeout:120000}) === true;
          } else {
            const details = approvalDetails(name, event.input);
            const grantable = ['read','ls','find','grep','write','edit'].includes(name);
            if (grantable && details.complete && details.text.length <= 190 && Number.isSafeInteger(proof.revision)) {
              grant = createHash('sha256').update(JSON.stringify([sourceIdentity,input,proof.revision])).digest('hex');
            }
            approvalApproved = !!grant && s.grants.has(grant);
            if (!approvalApproved) {
              const deadline = Date.now() + 120000;
              const decision = await ctx.ui.select(name + ' · ' + summary, [deny,inspect,once], {signal,timeout:120000});
              checkCall();
              approvalApproved = decision === once;
              if (decision === inspect && deadline > Date.now()) {
                const options = {signal,timeout:Math.max(1,deadline-Date.now())};
                if (details.text.length <= 190) {
                  const choice = await ctx.ui.select(details.text, grant ? [deny,once,remember] : [deny,once], options);
                  rememberGrant = !!grant && choice === remember;
                  approvalApproved = choice === once || rememberGrant;
                } else {
                  const message = details.text.length <= 550 ? details.text : details.text.slice(0,550).replace(/[\ud800-\udbff]$/, '') + '…（已截断 / truncated）';
                  approvalApproved = await ctx.ui.confirm('仅允许本次？ / Allow once?',message,options) === true;
                }
              }
            }
          }
        } catch {
          return {block:true,reason:'Tool approval is unavailable.'};
        }
        if (!approvalApproved || signal.aborted) return {block:true,reason:'Tool call was not approved.'};
        checkCall();
      }
      if (connection.audit) {
        audit = {kind:readOnly?'read':'unknown',path:null,expectedHash:null};
        const normalize = v => { let p = String(v||''); try { if (p.startsWith('file:')) p = fileURLToPath(p); } catch { return ''; } p = p.replaceAll('\\','/'); return process.platform === 'win32' ? p.toLowerCase() : p; };
        if (['write','edit'].includes(event.toolName) && (source?.source === 'builtin' || connection.revertSource && normalize(source?.path) === normalize(connection.revertSource)) && typeof event.input?.path === 'string') {
          const target = path.resolve(ctx.cwd,event.input.path), relative = path.relative(ctx.cwd,target).replaceAll('\\','/');
          audit.kind = event.toolName; audit.path = relative;
          if (relative && relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative)) {
            if (event.toolName === 'write' && typeof event.input.content === 'string') audit.expectedHash = createHash('sha256').update(event.input.content).digest('hex');
            if (event.toolName === 'edit' && typeof event.input.oldText === 'string' && typeof event.input.newText === 'string') {
              try {
                const st = await fs.lstat(target); check(s,ctx);
                if (st.isFile() && !st.isSymbolicLink() && st.size <= 1024*1024) {
                  const before = await fs.readFile(target,'utf8'); check(s,ctx);
                  if (before.includes(event.input.oldText) && before.split(event.input.oldText).length === 2) audit.expectedHash = createHash('sha256').update(before.replace(event.input.oldText,event.input.newText)).digest('hex');
                }
              } catch { check(s,ctx); /* unknown intended bytes stays unconfirmed */ }
            }
          }
        }
      }
      checkCall();
      const captureRegistry = () => connection.policyProof && event.toolName === 'gui_subagent_spawn'
        ? pi.getActiveTools().filter(name => ['read','ls','find','grep','edit','write','bash'].includes(name)).sort().map(name => {
          const matches = pi.getAllTools().filter(tool => tool.name === name);
          if (matches.length !== 1) throw failure('tool_policy_denied');
          const source = matches[0].sourceInfo;
          return {name,source:source ? Object.fromEntries(['source','path','scope','origin','baseDir','changelogPath']
            .filter(key => source[key] !== undefined).map(key => [key,source[key]])) : null};
        }) : undefined;
      const registry = captureRegistry(), registryIdentity = JSON.stringify(registry);
      lease.submitted = true;
      await post(s,'begin',{callId:lease.id,toolCallId,readOnly,approvalApproved,
        ...(grant ? {approvalRevision:proof.revision} : {}),
        ...(connection.policyProof?{launchProof:connection.policyProof,evidence:observed.evidence,...(registry?{registry}:{})}:{}),...(audit?{audit}:{})},{signal});
      checkCall();
      if (JSON.stringify(captureRegistry()) !== registryIdentity) throw failure('stale_runtime');
      if (rememberGrant && s.revision === proof.revision) {
        if (s.grants.size >= 64) s.grants.delete(s.grants.values().next().value);
        s.grants.add(grant);
      }
    } catch (error) {
      // Explicit denials happen before a grant. Never replay /begin or
      // treat an ambiguous transport failure as proof of non-execution.
      if (error?.code === 'tool_state_unavailable') return stateUnavailable();
      if (error?.code === 'tool_writer_busy') return {block:true,reason:'Workspace writes and subagent controls must run separately. This tool did not run. Retry it separately when the other call finishes.'};
      throw error;
    } finally {
      if (!lease.submitted && leases.get(toolCallId) === lease) leases.delete(toolCallId);
    }
  });
  const end = async id => {
    const lease = leases.get(id); if (!lease) return;
    if (!lease.ending) lease.ending = post(lease.state,'end',{callId:lease.id},{timeoutMs:8000}).then(() => {
      if (leases.get(id) === lease) leases.delete(id);
    }).finally(() => { lease.ending = null; });
    await lease.ending;
  };
  // Parent execution_end follows all result hooks, including errors/blocked
  // calls. Nested calls retain their parent's lease until the parent ends.
  pi.on('tool_execution_end',event => end(event.toolCallId));
  pi.on('tool_result',event => event.parentToolCallId ? end(event.toolCallId) : undefined);
  pi.on('agent_settled',async () => { for (const id of [...leases.keys()]) await end(id); });
  return {dispose() { disposed = true; state?.controller.abort(); }, status:() => ({failed:state?.failed === true,verified:state?.verified === true,leases:leases.size})};
}

export default function toolGuardExtension(pi) {
  const connection = {url:process.env.PI_GUI_TOOL_URL,token:process.env.PI_GUI_TOOL_TOKEN,policyProof:process.env.PI_GUI_TOOL_POLICY_PROOF,audit:process.env.PI_GUI_CANDIDATE_AUDIT === '1',revertSource:process.env.PI_GUI_TOOL_REVERT_SOURCE};
  if (connection.url && connection.token) installToolGuard(pi,connection);
}
