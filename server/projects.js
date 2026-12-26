/* 项目（工作目录）。
 *
 * pi 的会话按 cwd 分目录存储，而 RPC 协议本身没有「切换工作目录」的命令，
 * 所以「切换项目」= 用新的 cwd 重启子进程。
 *
 * ---------- cwd 的归属 ----------
 *
 * currentCwd **不存在这个文件里** —— 它是共享运行态，唯一权威在 runtime.js。
 * 这里只通过 runtime 读写，绝不自己缓存一份。切换项目的写路径只有一处
 * （下面的 activate 分支）：先 setCurrentCwd，再 restartPi，顺序不能反。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { json, readBody, parseJsonObject, sendRequestError } from './http-utils.js';
import { nativeIdentity, readPersistenceFile, replacePersistenceFile } from './persistence-file.js';
import { skillId } from './skills-identity.js';
import { capture, captureSync, writeSync, LIMITS } from '../lib/secure-files.js';

const manifestErrors = {
  projects_corrupt: '项目清单格式损坏，请先恢复原文件。',
  projects_read_failed: '无法读取项目清单，请检查数据目录后重试。',
  projects_write_failed: '项目清单未能保存，请检查磁盘空间、权限或文件占用后重试。',
  projects_write_conflict: '项目清单已变化，请刷新后重试。',
  projects_commit_unknown: '无法确认项目清单是否已保存，请刷新核对。',
  projects_storage_unsupported: '当前数据目录不支持安全保存项目清单，请使用本地固定 NTFS 卷。',
};

function manifestError(code, reason) {
  return Object.assign(new Error(manifestErrors[code]), { code, reason });
}

function writeFailureReason(error) {
  const native = { '00000070': 'ENOSPC', 'c000007f': 'ENOSPC', '0000045d': 'EIO', 'c0000185': 'EIO',
    '00000020': 'EBUSY', 'c0000043': 'EBUSY', '00000005': 'EACCES', 'c0000022': 'EACCES' };
  if (Object.hasOwn(native, error.detail?.status)) return native[error.detail.status];
  return ['ENOSPC', 'EIO', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code) ? error.code : undefined;
}

function readManifest(file) {
  let snapshot;
  try { snapshot = readPersistenceFile(file, LIMITS.rawBytes); }
  catch { throw manifestError('projects_read_failed'); }
  if (snapshot.bytes === null) return { snapshot, active: '', items: [] };
  let raw;
  try { raw = JSON.parse(snapshot.bytes.toString('utf8')); }
  catch { throw manifestError('projects_corrupt'); }
  if (!Array.isArray(raw?.items) || raw.items.some(item => typeof item?.path !== 'string' || !item.path.trim())
    || (raw.active !== undefined && typeof raw.active !== 'string')) throw manifestError('projects_corrupt');
  return { snapshot, active: raw.active || '', items: raw.items };
}

function throwWriteError(error) {
  if (error.code === 'secure_files_commit_unknown') throw manifestError('projects_commit_unknown');
  if (['secure_files_unsupported', 'secure_files_root_invalid'].includes(error.code)) {
    throw manifestError('projects_storage_unsupported');
  }
  if (['projects_write_conflict', 'secure_files_stale', 'persistence_stale'].includes(error.code)
    || error.detail?.status === 'c0190001') {
    throw manifestError('projects_write_conflict');
  }
  throw manifestError('projects_write_failed', writeFailureReason(error));
}

function saveManifest(file, { active, items }, snapshot, prepared) {
  const bytes = Buffer.from(JSON.stringify({ active, items }, null, 2) + '\n');
  try {
    if (bytes.length > LIMITS.rawBytes) throw manifestError('projects_write_failed');
    if (process.platform !== 'win32') {
      const mode = snapshot.target ? Number(snapshot.target.mode & 0o777n) : 0o600;
      return replacePersistenceFile(file, bytes, { previous: snapshot, maxBytes: LIMITS.rawBytes, mode });
    }
    const root = path.dirname(file), name = path.basename(file);
    const expected = prepared ?? captureSync(root, name);
    if (expected.root.identity !== nativeIdentity(snapshot.root) || (snapshot.target === null
      ? expected.target.type !== 'missing'
      : expected.target.identity !== nativeIdentity(snapshot.target)
        || expected.target.contentHash !== createHash('sha256').update(snapshot.bytes).digest('hex'))) {
      throw manifestError('projects_write_conflict');
    }
    writeSync(root, name, bytes, { expected, rootWitness: expected, staged: true });
  } catch (error) {
    throwWriteError(error);
  }
}

export function sendProjectStorageError(res, error) {
  if (Object.hasOwn(manifestErrors, error?.code)) {
    json(res, error.code === 'projects_write_conflict' ? 409 : 500,
      { ok: false, code: error.code, error: error.message, reason: error.reason });
    return true;
  }
  return false;
}

function projectErrorResponse(res, error, fallbackStatus = 500) {
  if (sendRequestError(res, error)) return;
  if (sendProjectStorageError(res, error)) return;
  if (error?.code === 'stale_workspace') {
    return json(res, 409, { ok: false, code: 'stale_workspace', error: '工作区已变化，请刷新后重试。' });
  }
  if (fallbackStatus === 409) {
    return json(res, 409, { ok: false, code: error.code || 'workspace-busy', error: '工作区操作尚未完成，请刷新后重试。' });
  }
  return json(res, 500, { ok: false, code: 'internal_error', error: '项目操作未完成，请重试。' });
}

/**
 * 启动时该用哪个目录当项目。
 *
 * 优先 PI_CWD（开发与自动化测试用它把工作目录隔离到临时目录）；
 * 否则读 projects.json 里上次激活的项目；都没有就是 null。
 *
 * 早先这里兜底成 process.cwd()，桌面版又把后端进程的 cwd 设成用户主目录，
 * 于是**首次启动直接落在用户主目录**，还会把该目录下的 pi 历史会话整段恢复出来。
 * 用户第一眼看到一堆跟自己无关的对话，完全不知道发生了什么。
 * 宁可空着、让界面明确提示「添加文件夹」，也不要猜一个目录。
 *
 * 返回 null 之后所有下游都要能接受它：rpc-bridge.start 会跳过，
 * 前端会切到「未选项目」形态。
 *
 * @param projectsFile projects.json 的绝对路径
 * @param env          环境变量来源，默认 process.env
 */
export function resolveInitialCwd(projectsFile, env = process.env) {
  const fromEnv = String(env.PI_CWD || '').trim();
  if (fromEnv) return path.resolve(fromEnv);

  try {
    const active = readManifest(projectsFile).active.trim();
    // 上次的项目可能已经被删掉/移走/拔了盘 —— 那就当作没有，别开在一个不存在的目录上
    if (active && fs.statSync(active).isDirectory()) return path.resolve(active);
  } catch {
    /* 保持服务可用，项目接口独立报告清单读取错误。 */
  }
  return null;
}

/** Evaluate the actual launch cwd each time; registration can change without recreating the bridge. */
export function resolveCompatibilityRpcEnv(projectsFile, env = process.env, cwd = String(env.PI_CWD || '').trim()) {
  let managed = !String(env.PI_CWD || '').trim();
  if (!managed) {
    const normalize = value => {
      const resolved = path.resolve(value);
      return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
    };
    try {
      const data = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
      const actualCwd = normalize(cwd);
      managed = Array.isArray(data?.items) && data.items.some(item => typeof item?.path === 'string' && normalize(item.path) === actualCwd);
    } catch { /* An unregistered explicit cwd retains Classic compatibility. */ }
  }
  // Ordinary history owns registered projects, including explicit PI_CWD launches.
  // Keep Classic fresh rather than weakening the single-native-writer guard.
  return managed ? { ...env, PI_NO_CONTINUE: '1' } : env;
}

/**
 * @param projectsFile projects.json 的绝对路径
 * @param runtime      共享运行态（读 cwd、写 cwd）
 * @param restartPi    切换项目后重启 pi 的回调（注入而不是 import，
 *                     避免 projects ↔ rpc-bridge 互相 import）
 * @param isWin        是否 Windows（影响盘符列举与路径大小写归一）
 * @param hasLiveSessions 打开的独立会话仍持有运行实例，即使空闲也不能切换 Classic 工作区。
 * @param beforeActivate 可选的「切换前闸门」。返回非空字符串 = 拒绝切换，
 *                     字符串就是给用户看的原因。存在的理由是 Planner：
 *                     有计划正在跑的时候切项目，会让某个 task 的输出归属
 *                     变得说不清（见 server/planner/index.js 的说明）。
 */
export function createProjects({ projectsFile, runtime, restartPi, isWin, beforeActivate = null, hasLiveSessions = () => false,
  getWorkspaceProject = () => null, withActivation = (_cwd, action) => action(), projectIdentity = () => null,
  captureManifest = capture, removalResources = null }) {
  const persisted = () => readManifest(projectsFile);
  function read() {
    const cfg = persisted(), cwd = runtime.getCurrentCwd();
    return { ...(!cfg.snapshot.target ? { manifestMissing: true } : {}),
      active: (cfg.snapshot.target && getWorkspaceProject(cwd)) || cwd || '', items: cfg.items };
  }

  let mutations = Promise.resolve(), pendingMutations = 0;
  // Acquire the worktree lifecycle lock before this queue. Reading the snapshot
  // inside the queued action prevents overlapping preparations losing updates.
  function mutate(action) {
    pendingMutations++;
    const result = mutations.then(action);
    mutations = result.catch(() => {});
    return result.finally(() => { pendingMutations--; });
  }

  // Keep the synchronous compatibility API, but never let it overtake a queued
  // mutation. Other processes remain subject to the native snapshot comparison.
  function write(data, snapshot = persisted().snapshot) {
    if (pendingMutations) throw manifestError('projects_write_conflict');
    saveManifest(projectsFile, data, snapshot);
  }

  function owner() {
    return { cwd: runtime.getCurrentCwd(), generation: runtime.getWorkspaceGeneration?.() };
  }
  function checkOwner(expected) {
    if (runtime.isShuttingDown?.() || runtime.getCurrentCwd() !== expected.cwd
      || runtime.getWorkspaceGeneration?.() !== expected.generation) {
      throw Object.assign(new Error('stale_workspace'), { code: 'stale_workspace' });
    }
  }
  async function prepare() {
    if (process.platform !== 'win32') return undefined;
    try { return await captureManifest(path.dirname(projectsFile), path.basename(projectsFile)); }
    catch (error) { throwWriteError(error); }
  }

  // 返回 null 表示读不了（不存在 / 无权限），与「空目录」区分开
  function readDirs(dir) {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => {
          try {
            return e.isDirectory() && !e.name.startsWith('.');
          } catch {
            return false;
          }
        })
        .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
        .slice(0, 400);
    } catch {
      return null;
    }
  }

  function listDirectory(target) {
    if (!target) {
      if (isWin) {
        const drives = [];
        for (let i = 67; i <= 90; i++) {
          const d = String.fromCharCode(i) + ':\\';
          try {
            if (fs.existsSync(d)) drives.push({ name: d, path: d });
          } catch {
            /* 盘符不存在或无权限 */
          }
        }
        return { path: '', parent: null, dirs: drives };
      }
      const home = os.homedir();
      return { path: home, parent: path.dirname(home), dirs: readDirs(home) || [] };
    }

    const resolved = path.resolve(target);
    if (!fs.existsSync(resolved)) return { error: `目录不存在：${resolved}` };

    const dirs = readDirs(resolved);
    if (dirs === null) return { error: `无法读取（可能没有权限）：${resolved}` };

    const parent = path.dirname(resolved);
    return {
      path: resolved,
      parent: parent === resolved ? null : parent,
      dirs,
    };
  }

  function handleFs(res, url) {
    const target = url.searchParams.get('path') || '';
    try {
      const r = listDirectory(target);
      if (r.error) return json(res, 200, { ok: false, error: r.error });
      return json(res, 200, { ok: true, ...r });
    } catch (err) {
      return json(res, 500, { ok: false, error: String(err.message) });
    }
  }

  // Windows 与 macOS 的路径不区分大小写，去重必须归一后再比，
  // 否则同一个目录换个大小写就能重复加进来。
  function samePath(a, b) {
    if (!a || !b) return false;
    const norm = (s) => {
      const t = String(s).replace(/[\\/]+$/, '');
      return isWin || process.platform === 'darwin' ? t.toLowerCase() : t;
    };
    return norm(a) === norm(b);
  }

  function activationBlock() {
    if (hasLiveSessions()) return { ok: false, code: 'active_sessions',
      error: '仍有独立会话打开，空闲会话也会阻止切换。请先关闭所有独立会话。' };
    const reason = beforeActivate?.();
    return reason ? { ok: false, code: 'plan-running', error: reason } : null;
  }

  // 移除只撤销登记，不是 Stop。独立会话可在非当前项目运行，且 idle、
  // 启动中、正在清理和清理失败都仍持有租约。不能先删清单再等 healthCheck
  // 退役：此时会话已失去工作区授权，用户也失去了可操作的入口。
  function removalBlockReason(target, removingCurrent) {
    if (removalResources) {
      const { registry, terminal, manager, rpc, scheduler } = removalResources();
      const owns = cwd => samePath(target, cwd) || samePath(target, getWorkspaceProject(cwd));
      if (registry.usesWorkspace(owns)) return '项目仍有打开或清理中的会话。请先停止任务并关闭相关会话，确认清理完成后再移除。';
      if (terminal.usesWorkspace(owns)) return '项目终端尚未退出。请先停止终端，确认退出后再移除。';
      if (manager.usesWorkspace(owns)) return '项目的开发进程尚未退出。请先停止进程，确认退出后再移除。';
      if (removingCurrent) {
        const state = rpc.getState();
        if (state.stop?.pending || ['starting', 'restarting', 'maintenance'].includes(state.state)
          || (state.piRunning && state.state !== 'ready') || rpc.updateBusy() || scheduler.busy()) {
          return '当前工作区的任务或停止操作尚未完成。请确认任务结束后再移除。';
        }
      }
    }
    return removingCurrent ? activationBlock()?.error : null;
  }

  async function activatePath(target, { validated = false } = {}) {
    const resolved = path.resolve(String(target || ''));
    const action = () => mutate(async () => {
      const current = owner();
      const blocked = () => {
        checkOwner(current);
        try { if (!fs.statSync(resolved).isDirectory()) throw Error(); }
        catch { return { ok: false, code: 'directory-unavailable', error: '目录不可用，请重新选择工作区。' }; }
        return activationBlock();
      };
      const initial = blocked();
      if (initial) return initial;
      const cfg = persisted();
      const parent = getWorkspaceProject(resolved);
      // Persist the actual workspace for restart, while retaining the original project row/order.
      cfg.active = resolved;
      if (!parent && !cfg.items.some(p => samePath(p.path, resolved))) cfg.items.push({ path: resolved, name: path.basename(resolved) || resolved });
      const expected = await prepare();
      const late = blocked();
      if (late) return late;
      // Do not await between the final admission check, confirmed staged
      // publication and live owner change. An unknown result never reaches cwd.
      saveManifest(projectsFile, cfg, cfg.snapshot, expected);
      runtime.setCurrentCwd(resolved);
      restartPi();
      return { ok: true, cwd: resolved };
    });
    return validated ? action() : withActivation(resolved, action);
  }

  function handle(req, res, url) {
    if (req.method === 'GET') {
      try {
        const listing = read();
        return json(res, 200, { ok: true, ...listing, cwd: runtime.getCurrentCwd(),
          items: listing.items.map(item => ({ ...item, worktreeProjectId: projectIdentity(item.path), skillsProjectId: skillId(item.path) })) });
      } catch (error) { return projectErrorResponse(res, error); }
    }

    if (req.method === 'POST' && url.pathname === '/api/projects') {
      return readBody(req)
        .then(async (raw) => {
          let payload;
          try {
            payload = parseJsonObject(raw);
          } catch {
            return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
          }

          if (typeof payload.path !== 'string' || payload.name !== undefined && typeof payload.name !== 'string') return json(res, 400, { ok: false, code: 'invalid_request' });
          const target = payload.path.trim();
          if (!target) return json(res, 400, { ok: false, error: '路径必填' });

          const resolved = path.resolve(target);
          let stat;
          try {
            stat = fs.statSync(resolved);
          } catch {
            return json(res, 400, { ok: false, error: `目录不存在：${resolved}` });
          }
          if (!stat.isDirectory()) {
            return json(res, 400, { ok: false, error: `不是目录：${resolved}` });
          }

          return mutate(async () => {
            const current = owner();
            checkOwner(current);
            const cfg = persisted();
            if (!cfg.items.some((p) => samePath(p.path, resolved))) {
              cfg.items.push({
                path: resolved,
                name: String(payload.name || '').trim() || path.basename(resolved) || resolved,
              });
              const expected = await prepare();
              checkOwner(current);
              try { if (!fs.statSync(resolved).isDirectory()) throw Error(); }
              catch { return json(res, 400, { ok: false, code: 'directory-unavailable', error: '目录不可用，请重新选择工作区。' }); }
              saveManifest(projectsFile, cfg, cfg.snapshot, expected);
            }
            return json(res, 200, { ok: true, path: resolved });
          });
        })
        .catch((err) => projectErrorResponse(res, err));
    }

    if (req.method === 'DELETE') {
      const raw = url.searchParams.get('path') || '';
      if (!raw.trim()) return json(res, 400, { ok: false, error: '路径必填' });
      const resolved = path.resolve(raw);
      const remove = () => mutate(async () => {
        const current = owner(), cwd = current.cwd;
        checkOwner(current);
        const removingCurrent = samePath(resolved, cwd) || samePath(resolved, getWorkspaceProject(cwd));
        const initial = removalBlockReason(resolved, removingCurrent);
        if (initial) return json(res, 409, { ok: false, code: 'workspace-busy', error: initial });
        const cfg = persisted();
        const before = cfg.items.length;
        cfg.items = cfg.items.filter((p) => !samePath(p.path, resolved));
        if (removingCurrent || samePath(cfg.active, resolved)) cfg.active = '';
        const expected = await prepare();
        checkOwner(current);
        // No await between the final ownership check and synchronous publication.
        const late = removalBlockReason(resolved, removingCurrent);
        if (late) return json(res, 409, { ok: false, code: 'workspace-busy', error: late });
        saveManifest(projectsFile, cfg, cfg.snapshot, expected);
        if (removingCurrent) {
          runtime.setCurrentCwd(null);
          restartPi();
        }
        return json(res, 200, { ok: true, removed: resolved, closedWorkspace: removingCurrent, count: before - cfg.items.length });
      });
      try { return Promise.resolve(withActivation(resolved, remove)).catch(err => projectErrorResponse(res, err, 409)); }
      catch (err) { return projectErrorResponse(res, err, 409); }
    }

    if (req.method === 'POST' && url.pathname === '/api/projects/activate') {
      return readBody(req)
        .then(async (raw) => {
          let payload;
          try {
            payload = parseJsonObject(raw);
          } catch {
            return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
          }

          if (typeof payload.path !== 'string') return json(res, 400, { ok: false, code: 'invalid_request' });
          const result = await activatePath(payload.path);
          return json(res, result.ok ? 200 : result.code === 'directory-unavailable' ? 400 : 409, result);
        })
        .catch((err) => projectErrorResponse(res, err));
    }

    return json(res, 405, { ok: false, error: 'Method not allowed' });
  }

  return { handle, handleFs, read, write, samePath, listDirectory, activatePath };
}
