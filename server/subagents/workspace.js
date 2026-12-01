import fs from 'node:fs';
import path from 'node:path';
import { canonicalPath } from '../../lib/safe-path.js';
import { repository, samePath, fileIdentity } from '../../lib/git-worktree.js';
import { createTaskLeaseScope } from './task-leases.js';
import { isProjectWorkspace } from '../ordinary-sessions.js';
import { taskCreationSettled } from '../worktree-task-scope.js';

const fail = code => { throw Object.assign(Error('Native task workspace unavailable.'), {code}); };
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
function proof(callback, context) {
  const result = callback?.(context);
  if (result instanceof Promise) void result.catch(() => {});
  if (result !== true) fail('tool_coordination_unproven');
}

// repository() intentionally folds most Git failures into not_git for legacy
// UI. That is not enough evidence to bypass common-dir coordination. Prove absence
// of metadata on the full canonical ancestor chain; unreadable/broken metadata or
// a bare repository remains unknown, never a proven non-Git null.
function gitMetadata(root) {
  for (let dir = root;; dir = path.dirname(dir)) {
    if (fs.lstatSync(path.join(dir,'.git'),{throwIfNoEntry:false})) return true;
    if (['HEAD','objects','refs'].every(name => fs.lstatSync(path.join(dir,name),{throwIfNoEntry:false}))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}
// Used by EVERY ordinary/Classic/Runtime tool guard at launch, not just children.
export async function resolveToolCommonDir(root) {
  const real = canonicalPath(root), identity = fileIdentity(real), metadata = gitMetadata(real);
  let commonDir = null;
  if (metadata) {
    let repo;
    try {repo = await repository(real);} catch (error) {if (error.code === 'not_git') fail('tool_coordination_unproven'); throw error;}
    if (!samePath(repo.root, real)) fail('stale_workspace');
    commonDir = repo.common;
  }
  if (fileIdentity(real) !== identity || !samePath(canonicalPath(root), real) || metadata !== gitMetadata(real)) fail('stale_workspace');
  return {commonDir};
}

// A registered main checkout is not a managed Worktrees entry. Resolve its
// project through the ordinary-session authority, including the complete pinned
// workspace identity; never fall back to an arbitrary cwd or containing project.
export async function resolveTaskProject(workspace, { ordinarySessions, worktrees }) {
  if (isProjectWorkspace(workspace)) return (await ordinarySessions.validate(workspace)).cwd;
  return worktrees.projectFor(workspace.cwd);
}

// No second process owner or lock pool. All IO admission goes through scheduler;
// all Git creation/journaling stays in Worktrees. The callbacks are backend-only
// capabilities, never fields from renderer/model JSON. participantsReady must
// reconcile unguarded runtimes, managed/background processes, Git/maintenance and
// other external-to-scheduler writers, and prevent them starting while coordinated.
export function createSubagentWorkspaceCoordinator({scheduler, getWorktrees, resolveParentWorkspace,
  resolveProject = workspace => workspace.cwd, participantsReady, canCreateTask} = {}) {
  const tasks = new Map(), groups = new Map();
  let disposed = false;
  function check(record, coordination = true) {
    if (disposed || record.cancelled || record.signal?.aborted) fail('stale_parent_scope');
    record.parent.check();
    if (record.parent.valid() !== true) fail('stale_parent_scope');
    if (record.workspace) for (const d of record.directories) {
      if (fileIdentity(d.path) !== d.identity || !samePath(canonicalPath(d.path),d.path)) fail('stale_workspace');
    }
    if (coordination) {
      const context = Object.freeze({scope:record.scope, taskId:record.taskId, workspace:record.workspace, commonDir:record.commonDir});
      proof(participantsReady, context); proof(canCreateTask, context);
    }
  }
  function retain(record) {
    const id = key(record.commonDir);
    let group = groups.get(id);
    if (!group?.scope.keepOpen()) {
      group = { users: 0, scope: null };
      const owned = group;
      group.scope = createTaskLeaseScope(scheduler, record.commonDir, {
        participantsReady: () => { check(record); return true; },
        onClose: () => { if (groups.get(id) === owned && owned.users === 0) groups.delete(id); },
      });
      groups.set(id,group);
    }
    group.users++; record.group = group;
  }
  function unref(record) {
    if (!record.group) return;
    const group = record.group; record.group = null;
    if (--group.users === 0) group.scope.closeWhenIdle();
  }
  function release(record, options) {
    if (options?.confirmed !== true || record.released || record.preparing) return false;
    // confirmCleanup must detach the exact child channel first. A boolean from
    // Stop accepted, agent_settled or a timeout is not sufficient evidence.
    if (record.writer && record.writer.status() !== 'released' && !record.writer.release(true)) return false;
    record.released = true;
    record.signal?.removeEventListener('abort',record.abort);
    if (tasks.get(record.taskId) === record) tasks.delete(record.taskId);
    unref(record);
    return true;
  }
  function cancel(record) {
    record.cancelled = true; record.writer?.cancel();
  }
  function facade(record) {
    return Object.freeze({
      release: options => release(record,options), cancel: () => cancel(record),
      status: () => record.released ? 'released' : record.writer?.status() || (record.cancelled ? 'cleanup_pending' : 'active'),
    });
  }
  function toolOptions(taskId) {
    const record = tasks.get(taskId);
    if (!record || record.released || record.preparing) fail('invalid_task_lease');
    check(record, record.access === 'write' || record.isolation === 'worktree');
    return Object.freeze({commonDir:record.commonDir,
      ...(record.access === 'write' && record.isolation === 'shared' ? {taskLease:record.writer.binding} : {})});
  }
  async function withTaskCreation({taskId}, run) {
    const record = tasks.get(taskId);
    if (!record?.preparing || record.isolation !== 'worktree' || record.creationEntered || record.writer?.status() !== 'active') fail('task_creation_denied');
    record.creationEntered = true; check(record);
    return run(Object.freeze({project:record.project,
      parent:Object.freeze({root:record.workspace.root,cwd:record.workspace.cwd,common:record.commonDir,
        workspaceId:record.workspace.workspaceId,workspaceEpoch:record.workspace.workspaceEpoch}),
      verify:() => {check(record); return record.preparing && record.writer.status() === 'active';}}));
  }
  async function prepareWorkspace(scope, task, {parent,signal,onWaiting} = {}) {
    if (!uuid(task?.taskId) || !['read','write'].includes(task.access) || !['shared','worktree'].includes(task.isolation)
      || typeof parent?.check !== 'function' || typeof parent?.valid !== 'function' || typeof resolveParentWorkspace !== 'function') fail('workspace_unavailable');
    if (tasks.has(task.taskId)) fail('task_workspace_exists');
    const record = {taskId:task.taskId,scope,parent,signal,access:task.access,isolation:task.isolation,preparing:true,
      cancelled:false,released:false,workspace:null,commonDir:null,directories:[],writer:null,group:null};
    record.lease = facade(record); record.abort = () => cancel(record);
    tasks.set(record.taskId,record); signal?.addEventListener('abort',record.abort,{once:true});
    try {
      check(record,false);
      const resolved = await resolveParentWorkspace(scope,task,{parent}); check(record,false);
      if (!resolved?.root || !resolved.cwd || !resolved.workspaceId || !resolved.workspaceEpoch) fail('workspace_unavailable');
      const expectedCwd = parent.workspace?.cwd || parent.witness?.cwd;
      if (!expectedCwd || !samePath(resolved.cwd,expectedCwd)) fail('stale_workspace');
      record.workspace = Object.freeze({...resolved});
      record.directories = [...new Set([resolved.root,resolved.cwd])].map(p => ({path:canonicalPath(p),identity:fileIdentity(p)}));
      const {commonDir} = await resolveToolCommonDir(resolved.root); record.commonDir = commonDir;
      const coordinated = task.access === 'write' || task.isolation === 'worktree';
      check(record,coordinated);
      if (coordinated) {
        // Non-Git remains shared-read; explicit shared write there needs its own
        // proved admission policy, never a fake common-dir or silent worktree.
        if (!commonDir) fail(task.isolation === 'worktree' ? 'isolation_unavailable' : 'tool_coordination_unproven');
        retain(record);
        record.writer = record.group.scope.acquire(resolved.root,{onState:state=>onWaiting?.(state.waiting)});
        await record.writer.ready; check(record);
        if (task.isolation === 'worktree') {
          const project = await resolveProject(record.workspace,parent); check(record);
          if (typeof project !== 'string') fail('unknown_project');
          record.project = project;
          const manager = getWorktrees?.();
          if (typeof manager?.createTask !== 'function') fail('isolation_unavailable');
          const created = await manager.createTask({taskId:record.taskId}); check(record);
          // Bounded Git operation has finished. Keep the coordination scope for
          // the child's lifetime, but do not serialize native edits across trees.
          if (!record.writer.release(true)) fail('tool_coordination_unproven');
          record.writer = null;
          // createTask already proved/journaled this exact identity under its
          // operation scope. Do not re-enter the public global-generation path:
          // a Runtime parent's authority is independent of Classic UI focus.
          const child = created.workspace;
          const workspace = {projectId:child.projectId,repoId:child.repoId,workspaceId:child.id,workspaceEpoch:child.epoch,
            cwd:child.cwd,root:child.path,branch:child.branch};
          check(record);
          record.workspace = Object.freeze(workspace);
          record.directories = [...new Set([workspace.root,workspace.cwd])].map(p => ({path:canonicalPath(p),identity:fileIdentity(p)}));
        }
      }
      check(record,coordinated); record.preparing = false;
      return {...record.workspace,taskLease:record.lease};
    } catch (error) {
      record.preparing = false;
      if (error.code === 'partial_creation' && !taskCreationSettled(error)) {
        // Unknown Git/identity/cleanup leaves both directory journal AND active
        // lease for an explicit owner cleanup decision. Never delete or force.
        cancel(record);
      } else {
        record.writer?.cancel();
        release(record,{confirmed:true});
      }
      throw error;
    } finally { if (record.released) signal?.removeEventListener('abort',record.abort); }
  }
  return Object.freeze({prepareWorkspace,withTaskCreation,toolOptions,
    taskLease:taskId => tasks.get(taskId)?.lease || null,
    cancel(taskId) {const record = tasks.get(taskId); if (record) cancel(record);},
    dispose() {disposed = true; for (const record of tasks.values()) if (!record.released) cancel(record);},
  });
}
