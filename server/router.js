/* HTTP 路由表 + 静态资源。
 *
 * 全部用原生 node:http，不引入任何框架 —— 路由就是一张有序的 if 表。
 * **顺序即语义**，几处「必须排在前面」的注释都是踩过的坑，改动前先读一遍。
 *
 * 这里只做「请求 → 处理器」的分发，不含业务逻辑：各处理器由 server.js 装配好
 * 之后注入进来（见 createRouter 的参数）。于是依赖方向永远是
 *
 *     server.js → router.js → 各处理器模块
 *
 * router 不 import server.js，也不 import 任何一个业务模块。
 */
import path from 'node:path';
import { readPublic } from '../lib/assets.js';
import { compactCommand } from '../lib/compaction-command.js';
import { json, readRawBody, parseJsonObject, requestUrl, sendRequestError } from './http-utils.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  try {
    rel = decodeURIComponent(rel);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad request');
    return;
  }

  // 挡目录穿越。打包成 exe 后资源是内存里的 key，更要自己把关。
  const norm = path.posix.normalize(rel.replace(/\\/g, '/'));
  if (norm.startsWith('..') || norm.includes('/../') || path.isAbsolute(norm)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Forbidden');
    return;
  }

  try {
    const data = readPublic(norm);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(norm).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}

// 带图的 prompt 要装 base64，手机截图动辄 3-5MB，编码后还要涨三分之一，
// 所以这里给足余量；上限可用环境变量覆盖。
const MAX_COMMAND_BYTES = Number(process.env.PI_GUI_MAX_COMMAND_BYTES || 96 * 1024 * 1024);

/**
 * @param auth          本地访问控制（denyRequest / handleHealth）
 * @param sse           事件总线（subscribe）
 * @param rpc           pi 桥接（send / request / abortAndWait / restart / getState）
 * @param providers     供应商（handle / handleModels）
 * @param projects      项目（handle / handleFs）
 * @param projectConfig 当前项目的配置（handle）
 * @param specs         只读 Specs 文档树与正文（handle）
 * @param files         只读项目文件树与预览（handle）
 * @param terminal      项目命令终端（handle）
 * @param skills        Skills（handle）
 * @param mcp           MCP 能力报告（handle）
 * @param mcpNative     P20.6 原生 MCP 状态与受控动作（handleServers / handleStatus）
 * @param mcpManager    P20.7 配置编辑 / 市场 / 外部导入（config / market / import）
 * @param extensions    Extension 只读注册表（handle）
 * @param extensionPackages 已安装的 Pi 包清单与受控操作（handle；GET/POST）
 * @param extensionMarket   Extension 插件市场目录（handle；GET/POST）
 * @param sessions      会话列表与切换（handle）
 * @param sessionSearch 会话全文搜索（handle）
 * @param planner       Planner / Agent 编排（handle）
 * @param gitRoutes     Git 路由（handle）
 * @param uploads       附件上传（handle）
 * @param diagnostics   诊断信息（handle）
 * @param updateCheck   版本检查（handle）
 * @param piUpdate      Pi 运行时更新（handle）
 * @param capabilityInstall Known Capability 一键安装（handle；POST）
 * @param environment   首次启动环境检测与安装（handle；GET/POST）
 * @returns {import('node:http').RequestListener}
 */
export function createRouter({
  auth,
  sse,
  rpc,
  providers,
  providerAuth = null,
  providerManagement = null,
  sessionExport = null,
  projects,
  projectConfig,
  specs = null,
  files = null,
  terminal = null,
  skills,
  mcp,
  mcpNative = null,
  mcpManager = null,
  scopedMcp = null,
  approvalProbe,
  extensions,
  extensionPackages = null,
  extensionMarket = null,
  sessions,
  sessionSearch,
  sessionTitles = null,
  toolApprovalSettings = null,
  promptSuggestionSettings = null,
  planner,
  agentPlatform,
  gitRoutes,
  uploads,
  currentUploadConversation = null,
  diagnostics,
  environment = null,
  systemStorage = null,
  logging = null,
  updateCheck,
  piUpdate = null,
  capabilityInstall = null,
  quota = null,
  compat = null,
  processes = null,
  worktrees = null,
  runtimeSessions = null,
  subagents = null,
  classicExecutionHistory = null,
  compactionSummary = null,
  htmlArtifacts = null,
  htmlWidgets = null,
  messageEdit = null,
  reviewComments = null,
  collabDocuments = null,
  candidateRuns = null,
  sessionChanges = null,
  sessionRevert = null,
  legacyScope = null,
  classicEpoch = () => null,
  requireLegacyScope = () => false,
  commandAdmission = async () => false,
  restartGuard = async () => {},
}) {
  function requestOwner(req) {
    try { return JSON.parse(req.headers['x-pi-gui-owner'] || 'null'); } catch { return null; }
  }
  function matchesLegacyOwner(req) {
    const expected = requestOwner(req);
    const actual = legacyScope?.();
    return expected && actual && Object.keys(expected).length === Object.keys(actual).length
      && Object.keys(actual).every(k => expected[k] === actual[k]);
  }
  async function recoverClone(req, res) {
    try {
      const body = parseJsonObject((await readRawBody(req, 2048)).toString('utf8'));
      if (Object.keys(body).length !== 2 || !body.id || typeof body.id !== 'string' || body.id.length > 256
          || typeof body.revision !== 'string' || !/^\d{1,16}\.\d{1,16}$/.test(body.revision)) {
        return json(res, 400, { ok: false, code: 'invalid_request' });
      }
      const result = rpc.recoverClone(body, requestOwner(req));
      return json(res, result.ok ? 200 : 409, result);
    } catch (error) {
      if (!sendRequestError(res, error)) return json(res, 400, { ok: false, code: 'invalid_request' });
    }
  }
  function handleCommand(req, res) {
    // 必须按 Buffer 累积再一次性解码：逐块 body += chunk 会在 chunk 边界
    // 把多字节字符切开，中文就会变成乱码。
    return readRawBody(req, MAX_COMMAND_BYTES)
      .then(async (buf) => {
        let cmd;
        try {
          cmd = parseJsonObject(buf.toString('utf8'));
          if (typeof cmd.type !== 'string' || !cmd.type || cmd.type.length > 128
            || cmd.id !== undefined && (typeof cmd.id !== 'string' || cmd.id.length > 256)
            || ['prompt', 'steer', 'follow_up'].includes(cmd.type) && typeof cmd.message !== 'string') throw new Error();
        } catch {
          return json(res, 400, { ok: false, error: '命令不是合法 JSON' });
        }
        const compactEpoch = cmd.branchEpoch;
        if (cmd.type === 'compact') {
          cmd = compactCommand(cmd, { classic: true });
          if (!cmd) return json(res, 400, { ok: false, code: 'invalid_command', error: '请检查压缩说明的格式和长度。' });
        }
        if (rpc.getState?.().hasProject === false) return json(res, 503, {
          ok: false, code: 'no_project', error: '还没有选择项目，请先在左侧添加文件夹。',
        });
        try {
          const admissionGuard = rpc.captureCommandGuard?.(cmd);
          if (worktrees && cmd.type !== 'abort') await worktrees.validateCurrent();
          if (cmd.type === 'export_html') return json(res, 400, { ok: false, error: '请使用安全会话导出入口' });
          if (typeof cmd.id === 'number') return json(res, 400, { ok: false, error: '客户端请求 ID 必须为字符串' });
          /* Stop 是**权威停止**，不是 fire-and-forget：它等的是 Pi 那条 abort
           * 应答（官方语义：应答发出时会话已经空闲）。所以它有自己的出口，
           * 不能混进下面「桥已接受就算成功」的通用路径。
           * `ok:true` 才代表停止已确认；`stop_unconfirmed` 代表**没确认**
           * ——那时后端的停止屏障仍然挂着，新的 prompt / steer 照样发不出去。 */
          if (cmd.type === 'abort') {
            const stop = await rpc.abortAndWait(cmd);
            return json(res, stop.ok ? 200 : 503, stop.ok
              ? { ok: true, stop: { evidence: stop.evidence, queue: stop.queue } }
              : { ok: false, code: stop.code, error: stop.error });
          }
          if (await commandAdmission(cmd)) return json(res, 200, { ok: true });
          admissionGuard?.();
          if (Object.hasOwn(cmd, '__classicTurn')) {
            const turn = cmd.__classicTurn;
            if (!['steer', 'follow_up'].includes(cmd.type) || !matchesLegacyOwner(req)
                || typeof turn !== 'string' || !turn || turn !== rpc.getState().classicTurnId) {
              return json(res, 409, { ok: false, code: 'stale_runtime', error: '本轮已结束或会话已变化，请核对后再发送。' });
            }
            delete cmd.__classicTurn;
          }
          if (cmd.type === 'compact') {
            if (!matchesLegacyOwner(req)) return json(res, 409, { ok: false, code: 'stale_runtime', error: '会话已变化，请重新确认压缩。' });
            if (compactEpoch !== classicEpoch()) return json(res, 409, { ok: false, code: 'stale_history', error: '会话分支已变化，请重新确认压缩。' });
            if (rpc.getState?.().classicRunActive) return json(res, 409, { ok: false, code: 'runtime_busy', error: '请等当前任务结束后再压缩上下文。' });
          }
          // Clone always targets one native source, even without parallel
          // runtimes. Recheck after body/admission awaits, just before write.
          if (cmd.type === 'clone' && !matchesLegacyOwner(req)) {
            return json(res, 409, { ok: false, code: 'stale_runtime', error: '原会话已变化，请核对后再复制。' });
          }
          await rpc.send(cmd);
          return json(res, 200, { ok: true });
        } catch (err) {
          /* `code` 是稳定标识（例如 stop_in_progress）—— 前端据它区分
           * 「正在停止」与真正的失败，不去匹配文案。 */
          const codes = new Set(['stop_in_progress', 'stale_runtime', 'stale_workspace', 'runtime_busy', 'edit_in_progress',
            'tool_guard_unavailable', 'capture_unavailable', 'evidence_privacy_unavailable', 'maintenance', 'cancelled',
            'workspace_unavailable', 'workspace_in_use', 'workspace_archived', 'subagent_stop_fence_unconfirmed']);
          return json(res, 503, { ok: false, code: codes.has(err?.code) ? err.code : 'command_failed', error: '命令执行未完成，请刷新状态后重试。' });
        }
      })
      .catch(err => { if (!sendRequestError(res, err)) throw err; });
  }

  return function route(req, res) {
    let url;
    try { url = requestUrl(req); }
    catch (error) { return sendRequestError(res, error); }

    // 身份探测：必须排在鉴权之前（见 auth.js 的 handleHealth 说明）
    if (url.pathname === '/api/health' && req.method === 'GET') return auth.handleHealth(res);

    /* 其余 /api/* 一律先过访问控制。
     * 注意是「全部」而不是挑几个敏感的 —— 逐个列敏感项迟早会漏一个，
     * 而漏掉的那个正好是新加的功能。静态资源不受影响。 */
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const denied = auth.denyRequest(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
    }

    // App-level storage metadata and explicit diagnostics, independent of session owners.
    if (url.pathname === '/api/system/storage') {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      return systemStorage ? systemStorage.handle(req, res) : json(res, 503, { ok: false, code: 'storage_unavailable' });
    }
    if (url.pathname === '/api/prompt-suggestions/settings') {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      return promptSuggestionSettings?.handle(req, res) ?? json(res, 503, { ok: false, code: 'prompt_settings_unavailable' });
    }
    if (url.pathname === '/api/approvals/settings') {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      return toolApprovalSettings ? toolApprovalSettings.handle(req, res) : json(res, 503, { ok: false, code: 'approval_settings_unavailable' });
    }
    if (url.pathname === '/api/events' && req.method === 'GET') return sse.subscribe(req, res);
    if (['/api/provider-management','/api/providers','/api/provider-auth'].some(prefix => url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
    }
    if (url.pathname === '/api/provider-management' || url.pathname.startsWith('/api/provider-management/')) {
      return providerManagement ? providerManagement.handle(req, res, url) : json(res, 503, { ok: false, code: 'unavailable' });
    }
    /* 用户级 Pi 原生认证与管理页面同属 application scope：它没有
     * Classic owner，但仍已通过 token + Host + Origin 的本地访问控制。 */
    if (url.pathname === '/api/provider-auth' || url.pathname.startsWith('/api/provider-auth/')) {
      if (!providerAuth) return json(res, 503, { ok: false, error: '认证模块未启用' });
      return providerAuth.handle(req, res, url);
    }
    /* 日志是应用级能力：认证已完成，但不能因为并行会话活着就要求经典 owner。 */
    if (url.pathname === '/api/logs' || url.pathname.startsWith('/api/logs/')) {
      return logging ? logging.handle(req, res, url) : json(res, 503, { ok: false, code: 'logs_unavailable' });
    }
    /* 首次环境检测与安装也是**应用级**能力：它回答的是「这台机器能不能跑 Pi」，
     * 与当前聊天会话无关。所以必须在 legacy owner 检查**之前**——
     * 否则环境没装好、根本没有经典会话时，向导自己先被 409 挡住。
     * GET 与 POST 都有（安装/取消/确认），也必须在下面的 GET/405 兜底之前。 */
    if (url.pathname === '/api/environment' || url.pathname.startsWith('/api/environment/')) {
      if (!environment) return json(res, 503, { ok: false, code: 'not-wired', error: '环境模块未装配' });
      return environment.handle(req, res, url);
    }
    if (url.pathname === '/api/runtime-sessions/message-image') return runtimeSessions?.handleMessageImage
      ? runtimeSessions.handleMessageImage(req, res) : json(res, 503, { ok: false, code: 'runtime_unavailable' });
    if (url.pathname === '/api/runtime-sessions') return runtimeSessions ? runtimeSessions.handle(req, res) : json(res,503,{ok:false,code:'runtime_unavailable'});
    if (url.pathname.startsWith('/api/subagents/')) return subagents ? subagents.handle(req, res, url) : json(res,503,{ok:false,code:'subagent_operation_unavailable'});
    // Scope authority belongs to the artifact reader, not the focused Classic chat.
    if (url.pathname === '/api/html-artifacts/read') {
      return htmlArtifacts ? htmlArtifacts.handle(req, res) : json(res, 409, { ok: false, code: 'reference_pending' });
    }
    if (url.pathname === '/api/html-widgets') return htmlWidgets
      ? htmlWidgets.handle(req, res) : json(res, 409, { ok: false, code: 'reference_pending' });
    if (url.pathname === '/api/execution-history') {
      return classicExecutionHistory ? classicExecutionHistory(req, res) : json(res, 409, { ok: false, code: 'history_unavailable' });
    }
    if (url.pathname === '/api/compaction-summary') {
      return compactionSummary ? compactionSummary(req, res) : json(res, 409, { ok: false, code: 'summary_unavailable' });
    }
    /* 历史消息编辑必须绑定当前 Classic owner；路由自身逐字段核对 owner，
     * 所以放在应用级接口之后、legacy owner 通用检查之前，GET status 也能用。 */
    if (url.pathname === '/api/message-edit' || url.pathname.startsWith('/api/message-edit/')) {
      return messageEdit ? messageEdit.handle(req, res, url) : json(res, 503, { ok: false, code: 'edit_unavailable' });
    }
    if (url.pathname === '/api/review-comments') return reviewComments ? reviewComments.handle(req, res, url) : json(res,503,{ok:false,code:'comment_storage_unavailable'});
    if (url.pathname === '/api/collab-documents') return collabDocuments ? collabDocuments.handle(req,res,url) : json(res,503,{ok:false,code:'collab_storage_unavailable'});
    if (url.pathname === '/api/candidate-runs') return candidateRuns ? candidateRuns.handle(req,res,url) : json(res,503,{ok:false,code:'candidate_unavailable'});
    if (url.pathname === '/api/session-change/evidence') return sessionChanges ? sessionChanges.handle(req, res, url) : json(res,503,{ok:false,code:'capture_unavailable'});
    if (url.pathname.startsWith('/api/session-revert/')) return sessionRevert ? sessionRevert.handle(req, res, url) : json(res,503,{ok:false,code:'preview_unavailable'});
    /* 会话标题是**应用级**能力：自动开关与手动生成都可能针对非当前会话，
     * 因此必须在 legacy owner 检查之前，且不能挂在 /api/sessions/ 前缀下
     *（会被会话模块整个吃掉）。GET/PUT/POST 都有，也在 405 兜底之前。 */
    if (url.pathname === '/api/session-titles' || url.pathname.startsWith('/api/session-titles/')) {
      return sessionTitles ? sessionTitles.handle(req, res, url) : json(res, 503, { ok: false, code: 'title_unavailable' });
    }
    // Runtime export validates the full captured owner itself. An invalid owner
    // header cannot select the Classic handler or inherit Classic authority.
    if (url.pathname === '/api/session-export' && Object.hasOwn(req.headers, 'x-pi-gui-runtime-owner')) {
      return sessionExport ? sessionExport.handle(req, res) : json(res, 503, { ok: false, error: '导出模块未启用' });
    }
    const uploadScope = req.headers['x-pi-gui-upload-conversation'];
    let uploadOperation;
    if (url.pathname === '/api/upload' && req.method === 'POST' && Object.hasOwn(req.headers, 'x-pi-gui-upload-conversation')) uploadOperation = 'handle';
    if (url.pathname === '/api/upload/rehydrate' && req.method === 'POST') uploadOperation = 'rehydrate';
    if (url.pathname === '/api/upload/content' && req.method === 'GET') uploadOperation = 'content';
    if (url.pathname === '/api/upload' && req.method === 'DELETE') uploadOperation = 'remove';
    if (uploadOperation) {
      if (!uploads?.[uploadOperation] || !currentUploadConversation) return json(res, 503, { ok: false, code: 'uploads_unavailable' });
      return uploads[uploadOperation](req, res, url, { current: () => currentUploadConversation(uploadScope) });
    }
    if (url.pathname === '/api/project-config/scoped') return projectConfig.handleScoped(req, res);
    if (url.pathname === '/api/project-config/model-options') return projectConfig.handleModelOptions(req, res);
    if (['/api/mcp', '/api/mcp/servers', '/api/mcp/status', '/api/mcp/config',
      '/api/mcp/market', '/api/mcp/market/sources', '/api/mcp/import'].includes(url.pathname)
      && Object.hasOwn(req.headers, 'x-pi-gui-mcp-workspace')) {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      return scopedMcp ? scopedMcp(req, res, url)
        : json(res, 409, { ok: false, code: 'workspace-stale' });
    }
    if ((url.pathname === '/api/agents' || url.pathname === '/api/plans' || url.pathname.startsWith('/api/plans/'))
      && Object.hasOwn(req.headers, 'x-pi-gui-planner-conversation')) {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      return planner.handleScoped(req, res, url);
    }
    // Only these two registered-project mutations are independent of Classic.
    // Sessions resolves their stable id itself; all other session POSTs retain
    // the owner gate below, and the local Host policy is not bypassed either.
    if (url.pathname === '/api/sessions/project-archive' || url.pathname === '/api/sessions/project-delete') {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      return sessions.handle(req, res, url);
    }
    // The confirmed copy may already be active. The writer verifies both the
    // original owner in this header and its own current identity in one step.
    if (url.pathname === '/api/command/clone-status' && req.method === 'POST' && rpc.recoverClone) {
      return recoverClone(req, res);
    }
    if (url.pathname === '/api/agent-platform') {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      if (!Object.hasOwn(req.headers, 'x-pi-gui-planner-conversation') && requireLegacyScope() && !matchesLegacyOwner(req))
        return json(res, 409, { ok: false, code: 'stale_runtime' });
      return agentPlatform ? agentPlatform.handle(req, res) : json(res, 503, { ok: false, code: 'unavailable' });
    }
    if (req.method !== 'GET' && requireLegacyScope()) {
      if (!matchesLegacyOwner(req)) {
        return json(res, 409, { ok: false, code: 'stale_runtime', error: '请求缺少当前会话身份，请同步状态后重试。' });
      }
    }
    if (url.pathname === '/api/processes') return processes ? processes.handle(req,res,url) : json(res,503,{ok:false,code:'process_unavailable'});
    if (url.pathname === '/api/worktrees') return worktrees ? worktrees.handle(req,res,url) : json(res,503,{ok:false,code:'worktrees_unavailable'});
    if (url.pathname === '/api/command' && req.method === 'POST') return handleCommand(req, res);
    if (url.pathname === '/api/session-export') {
      if (!sessionExport) return json(res, 503, { ok: false, error: '导出模块未启用' });
      return sessionExport.handle(req, res);
    }
    if (url.pathname === '/api/status' && req.method === 'GET') {
      const st = rpc.getState();
      /* Pi 兼容摘要（P4）：前端据此**局部降级**（隐藏改名、禁用切换…）。
       * 只加字段不删字段，老前端不受影响；没注入 compat 时（单测）就不加。 */
      if (compat && typeof compat.summary === 'function') {
        try {
          st.compat = compat.summary();
        } catch {
          /* 兼容摘要拿不到不该让 /api/status 挂掉 */
        }
      }
      return json(res, 200, st);
    }
    if (url.pathname === '/api/diagnostics') {
      return diagnostics.handle(req, res, url);
    }
    /* 版本检查（P5）。独立顶层路径，**必须排在下面 `req.method !== 'GET' → 405`
     * 之前** —— 它自己要能给 POST 回 405（而不是被兜底吞掉，那种静默失败
     * 前端只会看到一个没有 JSON 的 405）。 */
    if (url.pathname === '/api/update') {
      if (!updateCheck) return json(res, 503, { ok: false, error: '更新检查未启用' });
      return updateCheck.handle(req, res, url);
    }
    /* Pi 运行时更新（Built-in Pi Updater）。**与上面那条完全分离**：
     * 那个是「Pi GUI 自己要不要升级」，这个是「它驱动的 pi 要不要升级」。
     * 同样必须排在下面 405 兜底之前 —— 真正的更新是 POST。 */
    if (url.pathname === '/api/pi-update') {
      if (!piUpdate) return json(res, 503, { ok: false, code: 'not-wired', error: 'Pi 更新模块未装配' });
      return piUpdate.handle(req, res, url, json);
    }
    /* Known Capability 一键安装（POST）。**独立顶层路径**，与 /api/extensions
     * （通用只读发现）刻意分开：这个端点只认 capabilityId，自己从固定 allowlist
     * 取 source，所以它不可能是「任意包安装 / 命令执行」入口。
     * 同样必须排在下面 405 兜底之前 —— 它本身是 POST。 */
    if (url.pathname === '/api/capabilities/install') {
      if (!capabilityInstall) return json(res, 503, { ok: false, code: 'not-wired', error: 'Capability 安装模块未装配' });
      return capabilityInstall.handle(req, res, url, json);
    }
    // 必须排在下面那条前缀匹配之前 —— 否则 /api/providers/models 会被
    // 当成「保存一个叫 models 的供应商」，而且前端拿不到任何报错。
    if (url.pathname === '/api/providers/models' && req.method === 'POST') {
      return providers.handleModels(req, res);
    }
    if (url.pathname === '/api/providers' || url.pathname.startsWith('/api/providers/')) {
      return providers.handle(req, res, url);
    }
    /* 远端额度（P21）。独立顶层路径，必须排在 405 兜底之前。 */
    if (url.pathname === '/api/quota' || url.pathname.startsWith('/api/quota/')) {
      if (quota) return quota.handle(req, res, url);
      return json(res, 503, { ok: false, error: 'Quota 模块未装配' });
    }
    /* 项目配置单独一条顶层路径，**刻意不挂在 /api/projects/ 下面**。
     *
     * 挂成 /api/projects/config 的话，就必须排在下面那条前缀匹配之前 ——
     * 那是本文件里第三处「顺序即语义」的坑（前两处见 providers/models 与 git）。
     * 而这种坑漏掉的代价是静默的：GET 会返回项目列表，PUT 会落进 405，
     * 前端拿到的都不是报错，是一个看起来正常但完全不对的结果。
     * 换成独立路径就没有这个约束，也不用在注释里维护「谁必须排在谁前面」。 */
    if (url.pathname === '/api/project-config') {
      return projectConfig.handle(req, res, url);
    }
    /* Specs is a read-only project surface. It has its own top-level path so it
     * cannot be swallowed by the projects prefix or the non-GET fallback. */
    if (url.pathname === '/api/specs' || url.pathname === '/api/specs/document') {
      return specs ? specs.handle(req, res, url) : json(res, 503, { ok: false, code: 'specs_unavailable' });
    }
    /* Files is read-only and uses the same focused-conversation workspace
     * resolution as Specs / Changes. It has its own top-level path so the
     * projects prefix and the GET/405 fallback cannot swallow it. */
    if (url.pathname === '/api/files' || url.pathname.startsWith('/api/files/')) {
      return files ? files.handle(req, res, url) : json(res, 503, { ok: false, code: 'files_unavailable' });
    }
    /* Terminal is a POST-capable top-level path. The module itself enforces
     * the desktop/local-development enable switch; the router still applies
     * the normal Origin + token gate to every /api request above. */
    if (url.pathname === '/api/terminal' || url.pathname === '/api/terminal/status') {
      return terminal ? terminal.handle(req, res, url) : json(res, 503, { ok: false, code: 'terminal_unavailable' });
    }
    /* 扩展能力（Skills / MCP）。和 project-config 同理用独立顶层路径，
     * 不挂在别的前缀下面，省掉一条「谁必须排在谁前面」的隐式约束。
     *
     * 位置要求：**必须排在下面 `req.method !== 'GET' → 405` 之前** ——
     * 启停 skill 用的是 PUT。 */
    if (url.pathname === '/api/skills' || url.pathname.startsWith('/api/skills/')) {
      return skills.handle(req, res, url);
    }
    if (url.pathname === '/api/mcp') {
      return mcp.handle(req, res, url);
    }
    /* P20.6 原生 MCP：Server 明细（GET）与受控动作（POST add/remove/login/logout）。
     * 独立顶层路径，不挂在 /api/mcp 下面（与 skills 同一条理由：省掉顺序约束）。
     * 状态刷新（POST，会启动用户的 stdio servers）只在用户手势时调用。 */
    if (url.pathname === '/api/mcp/servers') {
      if (mcpNative) return mcpNative.handleServers(req, res);
      return json(res, 503, { ok: false, code: 'not-wired', error: 'MCP 原生模块未装配' });
    }
    if (url.pathname === '/api/mcp/status') {
      if (mcpNative) return mcpNative.handleStatus(req, res);
      return json(res, 503, { ok: false, code: 'not-wired', error: 'MCP 原生模块未装配' });
    }
    /* P20.7 MCP 管理：配置详情/保存/删除/启停/测试、市场、外部工具导入。
     * 独立顶层路径；GET 与 POST 都有，必须排在 405 兜底之前。 */
    if (url.pathname === '/api/mcp/config'
      || url.pathname === '/api/mcp/market' || url.pathname === '/api/mcp/market/sources'
      || url.pathname === '/api/mcp/import') {
      if (mcpManager) return mcpManager.handle(req, res, url);
      return json(res, 503, { ok: false, code: 'not-wired', error: 'MCP 管理模块未装配' });
    }
    /* P19：approval 能力报告（只读本机 pi 包）。GET，必须排在 405 兜底之前。 */
    if (url.pathname === '/api/approvals/capability') {
      if (approvalProbe) return approvalProbe.handle(req, res, url);
      return json(res, 200, { ok: false, piVersion: null, checks: {}, dialogMethods: null });
    }
    if (url.pathname === '/api/extensions') {
      return extensions.handle(req, res, url);
    }
    /* Extension 包管理与插件市场（第二阶段 B）。都是**精确路径**，不做前缀匹配，
     * 所以与上面的 /api/extensions 没有顺序约束；GET 与 POST 都有，必须排在 405
     * 兜底之前。这两条会触发安装 / 联网，额外要求 Host 也是本机自身
     * （与供应商、系统存储接口同一条 denyLocalHost）。 */
    if (url.pathname === '/api/extensions/packages'
      || url.pathname === '/api/extensions/market' || url.pathname === '/api/extensions/market/item') {
      const denied = auth.denyLocalHost?.(req);
      if (denied) return json(res, denied.code, { ok: false, error: denied.error });
      const target = url.pathname === '/api/extensions/packages' ? extensionPackages : extensionMarket;
      if (target) return target.handle(req, res, url);
      return json(res, 503, { ok: false, code: 'not-wired', error: 'Extension 包管理模块未装配' });
    }
    /* 会话全文搜索（P3）。
     * **必须排在下面 `/api/sessions/` 前缀匹配之前** —— 否则会被会话模块整个吃掉，
     * 症状是静默的（搜索请求拿到的是会话列表 / 405）。这与 providers/models
     * 和 project-config 那两处是同一类坑：顺序即语义。 */
    if (url.pathname === '/api/sessions/search') {
      return sessionSearch.handle(req, res, url);
    }
    /* 会话列表与切换。切换是 POST，**必须排在 405 兜底之前**。 */
    if (url.pathname === '/api/sessions' || url.pathname.startsWith('/api/sessions/')) {
      return sessions.handle(req, res, url);
    }
    /* Planner / Agent 编排（P5）。和上面同理用独立顶层路径。
     * 位置要求：**必须排在下面 `req.method !== 'GET' → 405` 之前** ——
     * 计划的所有操作都是 POST / PUT / DELETE。 */
    if (url.pathname === '/api/agents' || url.pathname === '/api/plans' || url.pathname.startsWith('/api/plans/')) {
      return planner.handle(req, res, url);
    }
    if (url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/')) {
      return projects.handle(req, res, url);
    }
    if (url.pathname === '/api/fs' && req.method === 'GET') {
      return projects.handleFs(res, url);
    }
    // 必须排在下面「req.method !== 'GET' → 405」之前
    if (url.pathname === '/api/git' || url.pathname.startsWith('/api/git/')) {
      return gitRoutes.handle(req, res, url);
    }
    if (url.pathname === '/api/upload' && req.method === 'POST') {
      return uploads.handle(req, res, url);
    }
    if (url.pathname === '/api/restart' && req.method === 'POST') {
      /* 编辑事务在飞时重启 bridge 会让导航后的目标会话失去可恢复通道；
       * 与命令闸门使用同一套后端约束，不依赖 Renderer 禁用按钮。 */
      return Promise.resolve()
        .then(() => restartGuard())
        .then(() => {
          rpc.restart();
          json(res, 200, { ok: true });
        })
        .catch(() => json(res, 503, { ok: false, code: 'edit_in_progress', error: '重启暂不可用，请稍后重试。' }));
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end('Method not allowed');
      return;
    }
    serveStatic(res, url.pathname);
  };
}
