/* Git 变更的 HTTP 路由适配层。
 *
 * **这里只有「把 HTTP 映射成业务调用」，没有 Git 逻辑。** 真正的实现全在
 * lib/git.js（状态 / diff / 撤销 / 打开目标解析）—— 那是一个独立业务模块，
 * 拆后端时不该动它一行。
 *
 * 设计要点：
 *   - **不是 Git 仓库不是错误。** Pi GUI 允许打开普通文件夹，那种情况下 Agent
 *     照常工作，只是没有变更信息。所以一律回 200 + isRepo:false，让前端安静降级，
 *     而不是弹一串错误提示。
 *   - 真正的错误（路径越权、git 未安装）也用 200 + ok:false 回，但带明确的
 *     error 文案 —— 前端只有「解析 JSON 看 ok」这一条路径，不必同时处理
 *     HTTP 错误码和业务错误两套逻辑。唯一的例外是**路径越权**：那属于明确的
 *     拒绝，用 403 表态，便于审计与测试。
 *   - 路径安全统一由 lib/safe-path.js 把关（见那里的说明）。这里只负责把
 *     结果映射成 HTTP 语义。
 *
 * 写操作有两条**默认关闭**的闸门（删未跟踪文件 / 取消暂存）。没有授权时后端
 * 不会动手，而是回 `needsPlan` / `needsUnstage` / `needsConfirm` + 一份计划，
 * 由前端问过用户再带授权重发 —— 所以这里不需要为「需要确认」单独设计状态码。
 */
import { gitDiff, gitRestore, gitStatus, resolveOpenTarget, restoreAllGit } from '../lib/git.js';
import { json, readBody, parseJsonObject, sendRequestError } from './http-utils.js';

/** 越权类错误 → 403；参数缺失 → 400；其余（非仓库 / git 未安装 / 没有改动 / 需确认）→ 200。 */
function gitStatusOf(result) {
  if (result.ok) return 200;
  if (result.code === 'empty') return 400;
  if (result.code === 'absolute' || result.code === 'escape' || result.code === 'symlink' || result.code === 'illegal' || result.code === 'protected_path') {
    return 403;
  }
  return 200;
}

/**
 * @param runtime 共享运行态（要 cwd）。只读，不改。
 * @param withScopedWorkspace 可选的会话 authority wrapper。必须在整个 action
 *        完成后才释放 P32.2 lifecycle lock；action(null) 仅用于经典请求。
 */
export function createGitRoutes({ runtime, withScopedWorkspace = null, admission = null, protectedRoots = [], readStatus = gitStatus }) {
  // Batch only requests admitted before the scan starts. Each caller retains
  // its own workspace lock and marks its own copy with session-specific edits.
  const pending = new Map();
  async function status(cwd, identity) {
    if (!cwd || !identity?.id || !identity.epoch) return readStatus(cwd, { protectedRoots });
    const key = JSON.stringify([cwd, identity.id, identity.epoch]);
    let batch = pending.get(key);
    if (!batch) {
      batch = { count: 0 };
      pending.set(key, batch);
      batch.read = new Promise(resolve => setImmediate(resolve)).then(() => {
        if (pending.get(key) === batch) pending.delete(key);
        return readStatus(cwd, { protectedRoots });
      });
    }
    batch.count++;
    const result = await batch.read;
    return batch.count > 1 ? structuredClone(result) : result;
  }
  async function admitted(req, res, url, cwd, markSessionEdits, identity) {
    const writing = req.method === 'POST' && ['restore', 'restore-all'].includes(url.pathname.slice('/api/git/'.length));
    if (writing) pending.clear();
    const release = writing && cwd ? admission?.enterWriter(cwd) : null;
    try { return await operate(req, res, url, cwd, markSessionEdits, identity); } finally { release?.(); }
  }
  async function handle(req, res, url) {
    try {
      if (!withScopedWorkspace) return await admitted(req, res, url, runtime.getCurrentCwd());
      return await withScopedWorkspace(req, (cwd, markSessionEdits, identity) => cwd === null
        ? admitted(req, res, url, runtime.getCurrentCwd()) : admitted(req, res, url, cwd, markSessionEdits, identity));
    } catch (error) {
      return json(res, 409, { ok: false, isRepo: false, code: error.code || 'workspace_unavailable',
        error: '这条会话的工作区当前不可用，请刷新后重试。' });
    }
  }
  function operate(req, res, url, cwd, markSessionEdits, identity) {
    const sub = url.pathname.slice('/api/git/'.length);

    if (sub === 'status' && req.method === 'GET') {
      return status(cwd, identity)
        .then(r => {
          if (r.ok && r.isRepo) markSessionEdits?.(r, protectedRoots);
          return json(res, 200, r);
        })
        .catch((err) => json(res, 200, { ok: false, isRepo: false, files: [], error: String(err.message) }));
    }

    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });

    // 没有项目时这些操作都无从谈起，直接给出可执行的指引
    if (!cwd) {
      return json(res, 200, { ok: false, isRepo: false, noProject: true, error: '还没有选择项目：先在左侧「添加文件夹」选一个目录。' });
    }

    return readBody(req)
      .then(async (raw) => {
        let payload;
        try {
          payload = parseJsonObject(raw);
        } catch {
          return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
        }

        /* 撤销全部。不接受 path —— 它作用于整个工作区，多一个参数只会让
         * 「到底撤了什么」变得含糊。放在 `path` 校验**之前**，因为它本来就不需要。 */
        if (sub === 'restore-all') {
          const r = await restoreAllGit(cwd, {
            deleteUntracked: payload.deleteUntracked === true,
            unstage: payload.unstage === true,
            planned: payload.planned === true,
            protectedRoots,
          });
          return json(res, gitStatusOf(r), r);
        }

        if (payload.path !== undefined && typeof payload.path !== 'string') return json(res, 400, { ok: false, code: 'invalid_request' });
        const rel = payload.path ?? '';
        if (!rel.trim()) return json(res, 400, { ok: false, error: '缺少 path' });

        if (sub === 'diff') {
          const r = await gitDiff(cwd, rel, { context: payload.context, protectedRoots });
          return json(res, gitStatusOf(r), r);
        }

        if (sub === 'restore') {
          const r = await gitRestore(cwd, rel, {
            deleteUntracked: payload.deleteUntracked === true,
            unstage: payload.unstage === true,
            protectedRoots,
          });
          return json(res, gitStatusOf(r), r);
        }

        if (sub === 'open') {
          /* 只做校验并给出绝对路径 —— **不在这里打开文件**。
           * 浏览器模式下后端没有「用系统默认程序打开」的能力，桌面版则由 Electron
           * 主进程拿着这个绝对路径去 shell.openPath。好处是「什么算项目内的文件」
           * 只有这一处答案，Electron 那边不必再实现一遍同样的判断。 */
          const r = resolveOpenTarget(cwd, rel, { protectedRoots });
          return json(res, gitStatusOf(r), r);
        }

        return json(res, 404, { ok: false, error: '未知的 Git 接口' });
      })
      .catch(err => { if (!sendRequestError(res, err)) json(res, 500, { ok: false, code: 'internal_error', error: 'Git 操作未完成，请重试。' }); });
  }

  return { handle };
}
