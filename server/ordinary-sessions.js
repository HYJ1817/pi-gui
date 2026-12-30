import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalPath, normalizeForCompare } from '../lib/safe-path.js';
import { repository } from '../lib/git-worktree.js';

const fail = code => { throw Object.assign(Error(code), { code }); };
const hash = v => createHash('sha256').update(v).digest('hex').slice(0,24);
const same = (a,b) => normalizeForCompare(a) === normalizeForCompare(b);
const closed = (v,keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k=>keys.includes(k));
export const isProjectWorkspace = w => typeof w?.workspaceId === 'string' && w.workspaceId.startsWith('project-');
export const rootsOverlap = (a,b) => {
  const inside = (x,y) => {const p=path.relative(x,y);return !p || p!=='..'&&!p.startsWith('..'+path.sep)&&!path.isAbsolute(p);};
  return inside(normalizeForCompare(a),normalizeForCompare(b)) || inside(normalizeForCompare(b),normalizeForCompare(a));
};
// Shared project admission waits for the existing child's bounded startup
// proof, not for its model turn. Non-overlapping projects never wait here.
export async function assertSharedSessionTools(workspace, others, primary = null) {
  const proofs = [], peers = [];
  // A child can finish while the next sibling is starting. Collect overlapping
  // adapters first; do not keep an early native proof across N serial startups.
  for (const other of others) if (rootsOverlap(other.workspace.root, workspace.root)) {
    if (!isProjectWorkspace(other.workspace)) fail('workspace_in_use');
    const clean = () => other.isRetiredClean?.() === true;
    try {
      const adapter = other.waitForStart ? await other.waitForStart() : other.adapter;
      peers.push({ adapter, clean });
    } catch (error) {
      if (!clean()) throw error;
      proofs.push(clean);
    }
  }
  for (const { adapter, clean } of peers) {
    if (clean()) { proofs.push(clean); continue; }
    if (!adapter?.assertToolGuardReady) fail('tool_guard_unavailable');
    let proof;
    try { proof = await adapter.assertToolGuardReady(); }
    catch (error) {
      if (clean()) { proofs.push(clean); continue; }
      throw error;
    }
    if (typeof proof !== 'function') fail('tool_guard_unavailable');
    // A fully retired peer has neither an owner nor a writer. Merely closing
    // its RPC, losing its handshake, or beginning cleanup is never sufficient.
    proofs.push(() => clean() || proof());
  }
  if (primary) {
    const cwd = primary.getCwd(), expected = { ...primary.getOwner() }, sessionEpoch = primary.getSessionEpoch();
    // Private switch/new/fork replies do not publish get_state or refresh the
    // owner cache. The RPC epoch changes synchronously when mutation is sent.
    const current = () => !primary.isShuttingDown() && !primary.isSessionChanging()
      && primary.getCwd() === cwd && primary.getSessionEpoch() === sessionEpoch
      && Object.entries(expected).every(([key, value]) => key === 'sessionId' && value === null || primary.getOwner()[key] === value);
    const overlaps = Boolean(cwd && rootsOverlap(await (primary.getRoot || toolWorkspaceRoot)(cwd), workspace.root));
    if (!current()) fail('tool_guard_unavailable');
    let native = null;
    if (overlaps) {
      const deadline = Date.now() + 30000;
      while (current() && primary.getState().state === 'starting' && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 20));
      if (!current() || primary.getState().state !== 'ready') fail('tool_guard_unavailable');
      const guardProof = await primary.assertReady();
      if (typeof guardProof === 'function') proofs.push(guardProof);
      native = (await primary.readState())?.sessionId;
      if (!current() || typeof native !== 'string' || !native || !primary.ready(cwd, native)) fail('tool_guard_unavailable');
    }
    const proven = { ...primary.getOwner() };
    // Even a non-overlapping Classic must not change cwd/launch while later
    // workspace/native validation is awaited. Never replay an old root verdict.
    proofs.push(() => !primary.isShuttingDown() && !primary.isSessionChanging()
      && primary.getCwd() === cwd && primary.getSessionEpoch() === sessionEpoch
      && Object.entries(proven).every(([key, value]) => key === 'sessionId' && value === null && overlaps
        ? primary.getOwner()[key] === null || primary.getOwner()[key] === native : primary.getOwner()[key] === value)
      && (!overlaps || primary.getState().state === 'ready' && primary.ready(cwd, native)));
  }
  const current = () => proofs.every(proof => proof());
  if (!current()) fail('tool_guard_unavailable');
  return current;
}
export async function toolWorkspaceRoot(cwd) {
  try {return canonicalPath((await repository(cwd)).root);}
  catch(e) {if(e.code!=='not_git')throw e;return canonicalPath(cwd);}
}

// A restored ordinary history can arrive before Classic's private RPC hello.
// Wait only for that launch, then prove its native writer; unknown is never null.
export function createClassicNativeReader(primary, { startupTimeoutMs = 30000 } = {}) {
  return async () => {
    const cwd = primary.getCwd();
    if (cwd === null || cwd === '') return null;
    const generation = primary.getWorkspaceGeneration(), sessionEpoch = primary.getSessionEpoch();
    const launch = primary.getState(), owner = { ...primary.getOwner() };
    if (typeof cwd !== 'string' || !launch.bridgeInstance || !Number.isSafeInteger(launch.bridgeRun) || launch.bridgeRun < 1)
      fail('session_unavailable');
    const current = () => {
      const state = primary.getState(), now = primary.getOwner();
      return !primary.isShuttingDown() && !primary.isMaintenance() && !primary.isSessionChanging()
        && primary.getCwd() === cwd && primary.getWorkspaceGeneration() === generation
        && primary.getSessionEpoch() === sessionEpoch && state.bridgeInstance === launch.bridgeInstance && state.bridgeRun === launch.bridgeRun
        && now && Object.keys(now).length === Object.keys(owner).length
        && Object.entries(owner).every(([key, value]) => Object.hasOwn(now, key)
          && (key === 'sessionId' && value === null ? now[key] === null || typeof now[key] === 'string' && Boolean(now[key]) : now[key] === value));
    };
    const deadline = Date.now() + startupTimeoutMs;
    while (current() && primary.getState().state === 'starting' && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 20));
    if (!current() || primary.getState().state !== 'ready') fail('session_unavailable');
    let state;
    try { state = await primary.readState({ strict: true, timeoutMs: 1000 }); }
    catch { fail('session_unavailable'); }
    const native = state?.sessionId, cached = primary.getOwner()?.sessionId;
    if (!current() || primary.getState().state !== 'ready' || state?.__error
      || typeof native !== 'string' || !native || cached !== null && cached !== native) fail('session_unavailable');
    return native;
  };
}

// Ordinary session identity is proved from registered project + native scanner.
// No renderer-supplied root, file path, native UUID or execution owner is used.
export function createOrdinarySessions({ getProjects, sessions, getRegistry, currentNative = () => null, resolveRoot = toolWorkspaceRoot } = {}) {
  function projectDirectory(project) {
    if (typeof project !== 'string') fail('unknown_project');
    const registered = getProjects().find(p => same(p.path, project));
    if (!registered) fail('unknown_project');
    const cwd = path.resolve(registered.path);
    let real, stat;
    try {
      real = canonicalPath(cwd);
      stat = fs.statSync(real);
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) fail('workspace_unavailable');
      throw error;
    }
    if (!stat.isDirectory()) fail('workspace_unavailable');
    const realKey = normalizeForCompare(real);
    const projectId = hash(realKey);
    return { projectId, workspaceId: 'project-' + projectId,
      workspaceEpoch: hash(JSON.stringify([realKey, stat.dev, stat.ino, stat.birthtimeMs])), cwd };
  }
  async function resolveWorkspace(project) {
    const directory = projectDirectory(project);
    const root = await resolveRoot(directory.cwd);
    return { ...directory, repoId: hash(normalizeForCompare(root)), root, branch: '' };
  }
  function confirmWorkspace(workspace) {
    const current = projectDirectory(workspace.cwd);
    if (current.cwd !== workspace.cwd || current.workspaceId !== workspace.workspaceId
      || current.workspaceEpoch !== workspace.workspaceEpoch) fail('stale_workspace');
    return workspace;
  }
  async function workspaceFor(project) {
    return confirmWorkspace(await resolveWorkspace(project));
  }
  async function assertNativeAvailable(sessionId) {
    if(!sessionId)return;
    const native=await currentNative();
    if(native!==null && (typeof native!=='string'||!native))fail('session_unavailable');
    if(native===sessionId)fail('session_in_use');
  }
  async function validate(expected,sessionId=null) {
    const current=await workspaceFor(expected.cwd);
    if(Object.keys(current).some(k=>current[k]!==expected[k]))fail('stale_workspace');
    await assertNativeAvailable(sessionId);
    return confirmWorkspace(current);
  }
  async function withWorkspace(identity,action) {
    /* P0 附件超时定位：上传会话守卫每次要为**每个已注册项目**做 git 工作区
     * 解析（每个项目两次 rev-parse），注册项目多时单次上传的守卫链是秒级。
     * workspaceId 完全由免 git 的目录身份决定 —— 先用它预筛，只有命中的项目
     * 才付 git 解析成本；epoch 与 stale 语义不变。 */
    for(const p of getProjects()) {
      let directory;
      try { directory=projectDirectory(p.path); }
      catch { continue; } // An unrelated offline registration is not authority over this target.
      if(directory.workspaceId!==identity.id) continue;
      let workspace;
      try { workspace=await resolveWorkspace(p.path); }
      catch { continue; }
      if(workspace.workspaceEpoch!==identity.epoch)fail('stale_workspace');
      // Recheck on the same synchronous path as the scoped action, after Git resolution.
      return action(confirmWorkspace(workspace));
    }
    fail('unknown_workspace');
  }
  return {
    // Identity only. No Git root discovery, session binding or lease.
    projectDirectory, workspaceFor, validate, withWorkspace,
    // Backend-owned dormant record only; the renderer cannot supply a native
    // UUID or locator. Resume must re-prove the same authority as initial open.
    async withResume(target,action) {
      if(!isProjectWorkspace(target?.workspace))fail('invalid_request');
      // Resolve the target directly: an unrelated offline project must not
      // prevent restoration of this still-registered, unchanged workspace.
      return action(await validate(target.workspace,target.sessionId));
    },
    async open(args) {
      if(!closed(args,['project','session','requestId','allowThird','readOnly','reuseDraft','freshDraft']) || typeof args.project!=='string'
        || (args.session!=null && (typeof args.session!=='string'||!/^[a-f0-9]{16}$/.test(args.session)))
        || (args.readOnly!==undefined && typeof args.readOnly!=='boolean')
        || (args.reuseDraft!==undefined && (args.reuseDraft!==true || !args.readOnly || args.session!=null))
        || (args.freshDraft!==undefined && (args.freshDraft!==true || !args.readOnly || args.session!=null || args.reuseDraft))
        || (args.requestId!==undefined && (typeof args.requestId!=='string'||!/^[a-f\d-]{36}$/.test(args.requestId))))fail('invalid_request');
      if(args.session==null&&!args.requestId)fail('invalid_request');
      const workspace=await workspaceFor(args.project);
      const resolve = sessions.resolveProjectSessionAsync || sessions.resolveProjectSession;
      const target=args.session ? await resolve.call(sessions,args.session,args.project) : null;
      if(args.session && !target)fail('session_unavailable');
      if(!args.readOnly) await assertNativeAvailable(target?.sessionId);
      let identity=null,locator=null;
      if(target) {const stat=fs.statSync(target.file);identity={dev:stat.dev,ino:stat.ino,birthtimeMs:stat.birthtimeMs};locator=fs.realpathSync(target.file);}
      return getRegistry().openProjectSession({workspace:confirmWorkspace(workspace),sessionId:target?.sessionId||null,sessionLocator:locator,sessionIdentity:identity,
        sessionName:target?.title||'',...(target?.createdAt?{createdAt:target.createdAt}:{}),
        ...(args.requestId?{requestId:args.requestId}:{}),...(args.readOnly?{readOnly:true}:{}),
        ...(args.reuseDraft?{reuseDraft:true}:{}),...(args.freshDraft?{freshDraft:true}:{})});
    },
  };
}
