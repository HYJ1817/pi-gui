#!/usr/bin/env node
/**
 * Pi GUI —— 后端装配层。
 *
 * 这个文件只负责「把各模块接起来」，不再承载具体业务处理：
 *
 *   1. 读环境变量、算路径与版本号
 *   2. 建共享运行态（runtime）与事件总线（sse）
 *   3. 按依赖顺序装配各模块（auth / rpc-bridge / projects / providers / uploads / git-routes）
 *   4. 交给 router 组成请求分发
 *   5. 启动 pi 桥接、listen、管生命周期
 *
 * 业务实现按职责分在 server/ 下：
 *   server/auth.js        访问控制（令牌 + Origin）与身份探测
 *   server/rpc-bridge.js  pi 子进程：spawn / JSONL 解析 / stdin / 重启
 *   server/pi-launch.js   **launch identity**：spawn 的命令、`--version` 与能力
 *                         探测读的那个包，全部同源于这一处（P20.5）
 *   server/sse.js         事件总线：clients / backlog / seq
 *   server/projects.js    项目列表、目录浏览、切换项目
 *   server/providers.js   ~/.pi/agent/models.json 的读写与模型拉取
 *   server/project-config.js  <project>/.pi-gui/config.json 的读写与 pi 启动参数
 *   server/skills.js      Skills 的发现 / 详情 / 启停（只读 pi 的官方机制，不自造一套）
 *   server/mcp.js         MCP 能力报告（**读本机那份 pi 包**给证据：0.87.0 没有
 *                         built-in `mcp`、0.99.x 有；不列 Server，如实回三值）
 *   server/sessions.js    会话列表与切换（pi 有 switch_session 但没有「列出会话」的 RPC）
 *   server/update-check.js 版本检查：只读 GitHub Release 元数据（不下载、不安装、不联网以外无副作用）
 *   server/uploads.js     附件上传与落盘
 *   server/git-routes.js  Git 接口的 HTTP 适配（业务在 lib/git.js）
 *   server/router.js      路由表与静态资源
 *   server/runtime.js     共享运行态（cwd / shuttingDown）的唯一权威
 *   server/http-utils.js  json / readBody / readRawBody
 *
 * 协议要点（摘自 pi 官方 docs/rpc.md）见 server/rpc-bridge.js。
 */

import http from 'node:http';
import { createHtmlWidgetStore } from './server/html-widget-store.js';
import { createHtmlWidgetService } from './server/html-widget-service.js';
import { createHtmlWidgetHttp } from './server/html-widget-http.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { isSea } from './lib/assets.js';
import { closeNativeFiles } from './lib/secure-files.js';
import { createAuth } from './server/auth.js';
import { createEventBus } from './server/sse.js';
import { createGitRoutes } from './server/git-routes.js';
import { createProjects, resolveInitialCwd, resolveCompatibilityRpcEnv, sendProjectStorageError } from './server/projects.js';
import { createWorktrees, worktreeProjectId } from './server/worktrees.js';
import { samePath } from './lib/git-worktree.js';
import { createProjectConfig, createProjectConfigScope } from './server/project-config.js';
import { createSpecs } from './server/specs.js';
import { createFiles } from './server/files.js';
import { createFileSearchScope } from './server/file-search-scope.js';
import { createFileEditor } from './server/file-editor.js';
import { createExternalGrants, projectExternalGrantError } from './server/external-grants.js';
import { createTerminal } from './server/terminal.js';
import { createProviders } from './server/providers.js';
import { createProviderManagement } from './server/provider-management.js';
import { guardNativeCredentialTarget, own, targetChanged } from './server/provider-config-records.js';
import { createProviderCredentialSdk } from './server/provider-credential-sdk.js';
import { createProviderCredentialBridge } from './server/provider-credential-bridge.js';
import { createDiscoveryConsentStore } from './server/provider-discovery-consent.js';
import { createAuthSdk, sanitizeModelEvent } from './server/provider-auth-sdk.js';
import { createModelGeneration, safeMessage } from './server/model-generation.js';
import { createProviderAuth } from './server/provider-auth.js';
import { createDraftModelOptions } from './server/draft-model-options.js';
import { createProviderConfigSync, runtimeSessionWitnessAsync, runtimeWitnessCurrent } from './server/provider-config-sync.js';
import { createQuotaManager } from './server/quota.js';
import { createRouter } from './server/router.js';
import { createReviewCommentStore } from './server/review-comment-store.js';
import { createReviewCommentAuthority } from './server/review-comment-authority.js';
import { createReviewCommentRoutes } from './server/review-comment-routes.js';
import { createCollabStore } from './server/collab-store.js';
import { createCollabAuthority } from './server/collab-authority.js';
import { createCollabService } from './server/collab-service.js';
import { createCollabRoutes } from './server/collab-routes.js';
import { createCollabProposalSource } from './server/collab-proposal-source.js';
import { createProposalQueue } from './server/collab-proposal-queue.js';
import { createSessionExport } from './server/session-export.js';
import { historyMessageText, readClassicTaskRecap, readSessionMessages, readSessionText } from './server/session-history.js';
import { createRuntimeMessageImageReader } from './server/runtime-message-images.js';
import { isTerminalSuccess, parseSessionTitleContext } from './server/session-title-context.js';
import { createRpcBridge } from './server/rpc-bridge.js';
import { createPiSupervisor } from './server/pi-supervisor.js';
import { launchOwnedProcess } from './server/process-runner.js';
import { createGuiBrowserLaunch } from './server/gui-browser-launch.js';
import { createProcessBridge } from './server/process-bridge.js';
import { createClassicBranch } from './server/classic-branch.js';
import { createSessionChangeStore } from './server/session-change-store.js';
import { createSessionChangeBridge } from './server/session-change-bridge.js';
import { createSessionRevertRoutes } from './server/session-revert-routes.js';
import { createSessionEvidenceAdmission } from './server/session-evidence-admission.js';
import { createSessionToolScheduler } from './server/session-tool-scheduler.js';
import { createSessionToolBridge } from './server/session-tool-bridge.js';
import { createPlanBridge } from './server/plan-bridge.js';
import { createMessageEditLaunch } from './server/message-edit-launch.js';
import { createMessageEditService } from './server/message-edit.js';
import { createMessageEditRoutes } from './server/message-edit-routes.js';
import { createClassicEditRecovery } from './server/message-edit-recovery.js';
import { createOrdinarySessions, createClassicNativeReader, isProjectWorkspace, toolWorkspaceRoot, assertSharedSessionTools } from './server/ordinary-sessions.js';
import { createSessionRevertAuthority, createSessionRevertMutationAuthority } from './server/session-revert-authority.js';
import { createSessionRevertAdmission } from './server/session-revert-admission.js';
import { inspectFileMetadata } from './server/session-revert-metadata.js';
import { observeFileObject } from './server/session-revert-object-observer.js';
import { createSessionRevertStopAndDrain } from './server/session-revert-object-runtime-authority.js';
import { projectProcessEvent } from './server/process-activity.js';
import { createExtensionRegistry } from './server/extension-registry.js';
import { createRuntime } from './server/runtime.js';
import { createRuntimeRegistry, workspaceConflict } from './server/runtime-registry.js';
import { createExecutionToolProjection, executionSubmission, readExecutionBranch } from './server/execution-timeline.js';
import { createExecutionTimelineCapture } from './server/execution-timeline-capture.js';
import { createExecutionTimelineStore } from './server/execution-timeline-store.js';
import { projectExecutionHistory, readStoredExecutionHistory, runtimeExecutionIdentity, RUNTIME_HISTORY_LIMITS } from './server/execution-timeline-history.js';
import { createRuntimePromptSuggestion } from './server/runtime-prompt-suggestion.js';
import { createRuntimeRoutes } from './server/runtime-routes.js';
import { createSessionRuntime } from './server/session-runtime.js';
import { createNativeSubagents } from './server/subagents/orchestration.js';
import { createSubagentParent } from './server/subagents/parent.js';
import { createSubagentStore } from './server/subagents/store.js';
import { createSubagentConversations } from './server/subagents/conversation.js';
import { createSubagentConversationStore } from './server/subagents/conversation-store.js';
import { createNativeToolPolicy, createSubagentToolPolicy, bindNativeToolPolicy } from './server/subagents/tool-policy.js';
import { probeSubagentModelSelection } from './server/subagents/capabilities.js';
import { readSubagentNativeHistory } from './server/subagents/native-history.js';
import { createSubagentDisplaySources } from './server/subagents/display-source.js';
import { createSubagentRoutes } from './server/subagents/routes.js';
import { createSubagentWorkspaceCoordinator, resolveToolCommonDir, resolveTaskProject } from './server/subagents/workspace.js';
import { createSubagentMutationAdmission } from './server/subagents/mutation-admission.js';
import { createSubagentCoordinationProof } from './server/subagents/coordination.js';
import { createHtmlArtifactStore } from './server/html-artifact-store.js';
import { createHtmlRenderBridge } from './server/html-render-bridge.js';
import { createHtmlPreviewClient } from './server/html-preview-client.js';
import { createHtmlResourcePreparer } from './server/html-resource-preparer.js';
import { projectHtmlArtifacts, createHtmlArtifactProjection } from './server/html-artifact-projection.js';
import { createHtmlArtifactHttp, createHtmlArtifactAuthority } from './server/html-artifact-http.js';
import { createHtmlArtifactReconciler } from './server/html-artifact-sessions.js';
import { createHtmlArtifactMaintenance } from './server/html-artifact-maintenance.js';
import { createCandidateRuns } from './server/candidate-runs.js';
import { createCandidateRoutes } from './server/candidate-routes.js';
import { createRuntimeBrowserGateway } from './server/runtime-browser-launch.js';
import { createDiagnostics } from './server/diagnostics.js';
import { createLogService } from './server/logging.js';
import { createMcp } from './server/mcp.js';
import { createMcpNative } from './server/mcp-native.js';
import { createMcpConfigStore } from './server/mcp-config.js';
import { createMcpMarket } from './server/mcp-market.js';
import { createParentMarketNetwork } from './server/market-network.js';
import { createMcpImporter } from './server/mcp-import.js';
import { createMcpManager } from './server/mcp-manager.js';
import { createMcpDiagnose } from './server/mcp-diagnose.js';
import { createProjectTrust, scopedProjectTrustIdentity } from './server/project-trust.js';
import { createPiBuiltins } from './server/pi-builtins.js';
import { createPiLaunch, resolveExecutable } from './server/pi-launch.js';
import { createPiVersion, createPiVersionProbe, createPiVersionProbeAsync } from './server/pi-version.js';
import { createEnvironmentStore } from './server/environment-store.js';
import { createEnvironmentSetup, findNpmCli } from './server/environment-setup.js';
import { createEnvironmentInstall } from './server/environment-install.js';
import { createEnvironmentRoutes } from './server/environment-routes.js';
import { cleanupStaleTemp } from './server/environment-download.js';
import { createApprovalProbe } from './server/approval-probe.js';
import { createSessions } from './server/sessions.js';
import { createSessionSearch, createRuntimeSearchCandidates } from './server/session-search.js';
import { createAgentHistory } from './server/agent-history.js';
import { queryHistory } from './extensions/pi-gui-history/history.js';
import { projectExtensionUi } from './lib/extension-ui-model.js';
import { createCompactionReader, projectCompactionEvent } from './server/compaction.js';
import { createSessionTitleStore } from './server/session-title-store.js';
import { createPromptSuggestionSettings } from './server/prompt-suggestion-settings.js';
import { createToolApprovalSettings } from './server/tool-approval-settings.js';
import { createSessionTitleSdk, credentialFileStamp } from './server/session-title-sdk.js';
import { createSessionTitles } from './server/session-titles.js';
import { createPiCompat } from './server/pi-compat.js';
import { createPiProbes } from './server/pi-probes.js';
import * as piCompatMatrix from './server/pi-compat-matrix.js';
import { createSkills } from './server/skills.js';
import { createUpdateCheck } from './server/update-check.js';
import { createAppUpdateMaintenance } from './server/app-update-maintenance.js';
import { createPiUpdate, isOffline } from './server/pi-update.js';
import { compareVersions, lookupPiVersion } from './server/pi-compat-matrix.js';
import { createCapabilityInstall } from './server/capability-install.js';
import { createExtensionMarket } from './server/extension-market.js';
import { createExtensionPackages } from './server/extension-packages.js';
import { createPiActivity } from './server/pi-activity.js';
import { createAgentRegistry } from './server/agents/index.js';
import { createPiInteractive } from './server/agents/pi-interactive.js';
import { installation as piReviewInstallation } from './server/agents/pi-interactive-profile.js';
import { reviewModels, pinReviewSource, createPiReviewProfile } from './server/agents/pi-review-profile.js';
import { createStorePermissions } from './server/subagents/store-permissions.js';
import { readMagpieCatalog } from './server/agents/codex-magpie.js';
import { takeExternalSettings } from './server/agent-platform/external.js';
import { createExternalProfile } from './server/agents/external-profile.js';
import { resolveEntry } from './server/agents/cli.js';
import { createChatAgentHost } from './server/agent-platform/chat-host.js';
import { createAgentPlatform } from './server/agent-platform/index.js';
import { createProviderUpdates } from './server/agent-platform/provider-updates.js';
import { createProviderInstaller } from './server/agent-platform/provider-install.js';
import { installation as verifiedCodex } from './server/agents/codex-interactive.js';
import { createAgentTeamsService } from './server/agent-teams/index.js';
import { createAgentIntegrationService } from './server/agent-integration/index.js';
import { createLedger } from './server/agent-delegations/ledger.js';
import { createDelegations } from './server/agent-delegations/index.js';
import { commandOf, parentScope, digest as delegationDigest } from './server/agent-delegations/contract.js';
import { createReviewPermits } from './server/agent-platform/permits.js';
import { createPiDelegationHook } from './server/agents/pi-delegation.js';
import { requestId as reviewRequestId } from './server/agents/pi-delegation-extension.js';
import { activePath } from './server/session-edit-target.js';
import { createAgentMaterial, screen } from './server/agent-material/index.js';
import { createStoreDisk } from './server/subagents/store-fs.js';
import { createPlanStore } from './server/planner/store.js';
import { createScheduler } from './server/planner/scheduler.js';
import { createVerifier } from './server/planner/verifier.js';
import { createPlanner } from './server/planner/index.js';
import { createTaskScope } from './server/planner/project-tasks.js';
/* P9：独立验证要真的跑一条命令，而全项目唯一的 spawn 出口在 cli.js。
 * planner/ 下的模块不许跨目录 import（tests/modules.cjs 的守卫），
 * 所以执行能力**在这里注入**过去 —— 与 scheduler 拿 gitStatus 是同一种装配。 */
import { runShellCommand, runCli, runPiSelfUpdate, killTree } from './server/agents/cli.js';
import { gitStatus, worktreeTree, treeDiff, treeNumstat } from './lib/git.js';
import { createUploads, createUploadConversationGuard } from './server/uploads.js';
import { probeOccupiedPort } from './server/port-owner.js';
import { json, readRawBody, createHttpListener } from './server/http-utils.js';
import { createCapabilityScope } from './server/capability-scope.js';
import { resolveDataDir, isSeaRuntime, isPiGuiSourceRepo, getProtectedRoots } from './server/data-dir.js';
import { createSystemStorage } from './server/system-storage.js';
import { startSystemNetwork } from './server/system-network-agent.js';
import systemNetworkPolicy from './lib/system-network-policy.cjs';

let providerDiscoveryConsents = null;
const systemNetworkStartup = startSystemNetwork(process.env, {
  onEndpointPolicyChange: () => providerDiscoveryConsents?.revokeLocalEndpoints(),
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 7788);
const PI_BIN = process.env.PI_BIN || 'pi';
const IS_WIN = process.platform === 'win32';

/* 应用身份。
 *
 * Electron 启动时要判断「7788 上跑的到底是不是 Pi GUI」，而不是
 * 「7788 上有没有人监听」—— 后者会把任何一个恰好占了这个端口的程序
 * 当成自己的后端，然后加载出一个别人的页面。判断依据就是这两个字段。 */
const APP_ID = 'pi-gui';
const PROTOCOL = 1;

/* 版本号。
 *
 * 构建脚本用 esbuild `--define:__PI_GUI_VERSION__` 注入 —— 打包后没有
 * package.json 可读（SEA 里根本没有这个文件，Electron 的 resources/app
 * 那份是构建时另写的精简版）。直接 `node server.js` 开发时没有这个常量，
 * 退回读磁盘上的 package.json。
 * 注意 `typeof` 对未声明的标识符是合法的，不会抛 ReferenceError。 */
const VERSION = typeof __PI_GUI_VERSION__ === 'undefined' ? readOwnVersion() : __PI_GUI_VERSION__;

function readOwnVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/* 本地日志在其它模块之前建立：后端启动失败、Pi 起不来这些事件也必须留下线索。
 * 日志目录由服务层固定（PI_GUI_LOG_DIR / PI_GUI_DATA / 系统应用数据），
 * 从不使用项目目录；Electron 主进程会把它指到同一个 userData/logs。 */
let diagnosticsRef = null;
const logging = createLogService({
  version: VERSION,
  appRoot: __dirname,
  getDiagnostics: () => diagnosticsRef?.readSnapshot?.() || null,
});
logging.installCrashMonitor();

// 数据目录：projects.json 和上传缓存放这里。
//
// 默认使用独立的用户数据目录（%APPDATA%/pi-gui、~/Library/Application Support/pi-gui
// 或 ~/.local/share/pi-gui），彻底脱离代码仓库与项目目录，避免 safe-path 冲突与
// 真实用户数据意外受 git 追踪或清理影响。
// 支持显式环境变量 PI_GUI_DATA 覆盖；首次迁移会自动将旧代码目录下的已有数据平滑复制，
// 绝不静默覆盖已有文件，防止数据丢失。
//
// 这是**唯一**计算数据目录的地方，其余模块一律由这里注入 —— 打包形态
// （源码 / SEA / Electron）变化时只改这一处。
const runningInSea = isSea();
// SEA 模式为自包含二进制，无源码树 appRoot；源码开发与 Electron 模式下 __dirname 为应用/源码根。
const sourceRoot = runningInSea ? null : __dirname;
const externalSettings = takeExternalSettings(process.env);
const DATA_DIR = resolveDataDir({
  env: process.env,
  appRoot: sourceRoot,
  sourceRoot,
  isSea: runningInSea,
  log: (event, details) => {
    try {
      logging.log('app', event, details);
    } catch {}
  },
});
const toolApprovalSettings = createToolApprovalSettings({ dataDir: DATA_DIR });

/* 首次环境安装的持久状态与受管运行时目录。
 *
 * **BASE_ENV 必须在 applyManagedPath 之前拍快照**：环境检测要能区分
 * 「系统里本来就有 Node」与「Pi GUI 自己装到用户目录里的 Node」。如果先改
 * PATH 再检测，我们自己装的 Node 会被误报成系统 Node，用户在设置里就再也
 * 看不出真实来源。
 *
 * applyManagedPath 只改本进程的 PATH，不写注册表、不改用户环境变量。 */
const BASE_ENV = Object.freeze({ ...process.env });
const desktopEnvironment = process.env.PI_GUI_DESKTOP === '1';
const environmentStore = createEnvironmentStore({ dataDir: DATA_DIR, env: process.env });
environmentStore.applyManagedPath(process.env);
try { cleanupStaleTemp(environmentStore.paths().root); } catch { /* 清理失败不影响启动 */ }

// pi 的用户级自定义供应商配置。
// 注意：这是「用户配置」，与 pi 自身的 models-store.json（模型目录缓存）不是一回事。
const agentDirOverride = process.env.PI_CODING_AGENT_DIR;
const MODELS_JSON = path.join(agentDirOverride ? path.resolve(agentDirOverride.replace(/^~(?=[\\/]|$)/, os.homedir())) : path.join(os.homedir(), '.pi', 'agent'), 'models.json');

// 本应用自己的项目列表
const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');

// ---------- 装配 ----------

/* 共享运行态。currentCwd 的唯一权威 —— 见 server/runtime.js 的说明。 */
const runtime = createRuntime({ initialCwd: resolveInitialCwd(PROJECTS_FILE) });

/* ---------- launch identity（P20.5 Blocker A）----------
 *
 * 「现在启动主聊天 Pi，实际会执行哪个入口、那个入口属于哪个包」——
 * **整个后端只有这一个答案**，由 `server/pi-launch.js` 算，这里建一次、
 * 注入给所有要问它的模块：
 *
 *   rpc-bridge      → 真正 spawn（`launch` 参数直接吃它的 `bin`）
 *   pi-version      → `packageDir()` 当版本真值；`launcher()` 出 `--version` 命令
 *   pi-builtins     → `packageDir()` 当 built-in / ExtensionAPI 检视的包
 *   mcp / approval  → `packageDir()` 当能力探测的包
 *   diagnostics     → `summary()`（脱敏）当「启动的到底是哪个 pi」
 *
 * 为什么必须这么收：**spawn 看 PATH，而两份旧的包目录清单都不看 PATH。**
 * 机器上同时装着全局 0.99.1 与 `PI_BIN` 指向的另一份时，RPC 起的是 A、
 * 版本探测读的是 B —— 于是「运行中 Pi 的版本」报的是别的安装。
 * 现在两件事出自同一个对象，不可能各走各的。
 *
 * `packageDir()` 拿不到就回 null —— 不回退到「常见全局安装位置」清单，
 * 那正是这个 bug 的来源。少知道一点也比说错强（见该模块文件头）。
 *
 * 放在 runtime 之后建，是因为 `getCwd` 要读 runtime（惰性求值，但顺序上
 * 紧跟着它更好懂）。 */
const piLaunch = createPiLaunch({
  piBin: PI_BIN,
  /* 启动、版本探测和能力检视共用 store 的入口选择。显式配置优先，
   * Windows 同时存在托管版和用户 npm 版时由 store 比较版本。 */
  getSelection: environmentStore.resolvePiSelection,
  env: process.env,
  getCwd: () => runtime.getCurrentCwd(),
});

const sse = createEventBus({ getBridgeSnapshot: () => ({ ...rpc.getState(), legacyOwner: primaryOwner(), ...piActivity.turnState(),
  classicCompacting: piActivity.compacting() }) });

const auth = createAuth({
  token: process.env.PI_GUI_TOKEN,
  port: PORT,
  appId: APP_ID,
  protocol: PROTOCOL,
  version: VERSION,
});

/* Classic 配置仍由 runtime cwd 定位；普通会话只接受 Registry 与登记工作区
 * 共同验证的 captured scope。两条入口都不接受调用方指定写盘路径。 */
const projectConfig = createProjectConfig({
  runtime,
  env: process.env,
  getClassicScope: () => ({ ...primaryOwner(), sessionEpoch: rpc.providerSessionEpoch() }),
  withScopedProject: createProjectConfigScope({
    getRegistry: () => runtimeRegistryRef,
    withWorkspace: withWorkspaceIdentity,
  }),
  readModelOptions: options => draftModelOptions.read(options),
  restartPi: () => {
    /* 配置保存触发的自动重启同样要服从编辑事务锁：事务的 RPC 通道被换掉
     * 之后，导航/prompt 的应答就再也无法核对。 */
    if (messageEditService.busy(primaryNativeSession, rpc.getState().bridgeRun)) {
      throw Object.assign(Error('消息编辑事务进行中，请稍候。'), { code: 'edit_in_progress' });
    }
    rpc.restart();
  },
});

/* Pi 版本真值（P20.5）。
 *
 * 在这之前「当前跑的是哪个 pi」是隐式的：文档写着「兼容基线 0.87.0」，
 * 用户机器上却可能装着 0.99.1 —— 于是「文档说没有原生 MCP」被当成了
 * 「你的 pi 没有原生 MCP」。这个模块把它变成一个有出处的状态：
 * `{ value, source, status, updatedAt }`。
 *
 * 取值顺序（越靠前越无副作用）：
 *   1. **属于 launch identity 的那个** pi 包的 `package.json`（纯文件读）；
 *      `resolvePackageDir` 就是 `piLaunch.packageDir()` —— 与 bridge 实际
 *      spawn 的入口**绑定**（P20.5 Blocker A）。证明不了它回 null，
 *      于是第 1 步不成立，**绝不会退回去读另一份全局安装的 package.json**；
 *   2. 受控的 `pi --version`（`piLaunch.launcher()`）：与 bridge **同一个
 *      launch spec**，只多一个 `--version`；
 *   3. 都拿不到 → unknown。
 *
 * 惰性求值 + TTL 缓存：`read()` 才会真的去读文件。
 *
 * （旧版这里有两条路径：先问 agent registry 的 npm 扫描，再退回
 * `locatePiPackage()` 的「常见全局位置」清单 —— 两份都**不看 PATH，而 spawn 看**。
 * 那就是身份分叉的根源，现在整条删掉。） */

const piVersion = createPiVersion({
  resolveIdentity: piLaunch.resolveIdentity,
  probeVersion: createPiVersionProbe({ launcher: piLaunch.launcher }),
  probeVersionAsync: createPiVersionProbeAsync({ launcher: piLaunch.launcher, killProcess: killTree }),
  /* P23：兼容矩阵只用来回答「这个版本我们核过没有」（verifiedAgainst）。
   * **不参与能力判定** —— 能力走 pi-probes。 */
  matrix: piCompatMatrix,
});

/* 首次启动环境检测（只读）。
 *
 * 它与 bridge / 版本探测看的是**同一份 launch identity**：Pi 的入口与版本
 * 不在这里另算一遍。系统 Node 按 `BASE_ENV` 判断，受管 Node 单独列出来，
 * Electron 自带 Node 也单独说明 —— 三者不混成一句「有 Node」。
 *
 * RPC 探测只在确实找到 Pi 时运行，12 秒超时，结果缓存 60 秒；探测失败
 * 只影响「Pi 是否 ready」，不会抛到 HTTP 层。 */
const environmentSetup = createEnvironmentSetup({
  store: environmentStore,
  piLaunch,
  piVersion,
  baseEnv: BASE_ENV,
  isWin: IS_WIN,
  killTree,
});

/* 首次环境安装（受控写路径）。
 *
 * 与 Pi GUI 更新、Pi 运行时更新是**三个独立状态机**：
 *   - 这里只装 Node / Pi / Git，且只在用户确认后、且组件确实缺失时；
 *   - 已有 Pi（PI_BIN / 手动路径 / PATH / 受管目录）不会被重装或覆盖；
 *   - 没有后台轮询，没有自动重试。 */
const environmentInstall = createEnvironmentInstall({
  setup: environmentSetup,
  store: environmentStore,
  piLaunch,
  piVersion,
  runCli,
  env: process.env,
  isWin: IS_WIN,
  desktop: desktopEnvironment,
  canInstall: () => !updateMaintenance.locked(),
  onEvent: job => {
    try { sse.publish({ type: 'environment_job', job }); } catch { /* 推事件失败不影响安装 */ }
  },
  /* 安装器已重新检测并验证 Node/Pi，启动当前项目的 RPC。 */
  onInstalled: () => { if (environmentInstalledHandler) environmentInstalledHandler(); },
});
environmentSetup.setJobProvider(() => environmentInstall.currentJob());
let environmentInstalledHandler = null;

/* Pi built-in 能力探测（P20.5）。
 * built-ins（`llama.cpp` / `codemode` / `tool-search` / `mcp`）编译在 pi 包里，
 * **不是**用户装的 npm extension —— 所以它们既不该被 Registry 的目录扫描发现，
 * 也不该被硬编码成「当前一定启用」。这里只读 pi 包的源码文本给证据。 */
const piBuiltins = createPiBuiltins({ resolvePackageDir: piLaunch.packageDir, identityKey: piLaunch.identityKey, env: process.env });

/* Pi 兼容层（P4）。
 *
 * 它在**最前面**建，因为 rpc-bridge 与 sessions 都要把它当观察者注入进去。
 * 它只累积证据、不参与判断，所以谁先谁后不影响行为。
 *
 * 版本探测是**惰性**的（report() 被调用时才求值），所以这里引用后面才建的
 * agentRegistry 不会踩 TDZ；万一真求值失败，pi-compat 自己会把它当「版本未知」，
 * 而那**不是**判不兼容的理由（见该模块头部的规矩 1）。 */
const piCompat = createPiCompat({
  piVersionProbe: () => {
    // 走规范版本状态，拿不到就回 null（pi-compat 会显示「版本未知」）
    const state = piVersion.read();
    return state && state.value ? state.value : null;
  },
  versionSourceProbe: () => {
    const state = piVersion.read();
    return state ? { source: state.source, status: state.status, updatedAt: state.updatedAt } : null;
  },
  /* P23：版本有没有被兼容矩阵核对过。与「值从哪来」分开摆 ——
   * 升级之后最常见的状态就是「读到了新版本，但矩阵里还没有它」。 */
  versionVerifiedProbe: () => {
    const state = piVersion.read();
    return state
      ? { verification: state.verification, verifiedAgainst: state.verifiedAgainst, relative: state.relative }
      : null;
  },
});

/* pi 桥接。projectLaunch 就是 projectConfig 本身 —— rpc-bridge 只认
 * prepareLaunch()（spawn 前，允许写文件）与 launchArgs()（纯读）两个方法，
 * 不知道配置里有什么。见 server/rpc-bridge.js 的参数说明。 */
let extensionRegistryRef = null;
/* P23：probe 表在 mcpNative 之后才建（它要读原生摘要），但 bridge 的 publish
 * 回调在那之前就装好了 —— 所以同样用「先声明、运行期回填」的引用占位。 */
let probesRef = null;
let providerAuthRef = null;
/* 会话标题服务在 sessions / runtime registry 之后创建；rpc.publish 早于它们，
 * 所以和 providerAuthRef 一样先留引用占位，运行期回填。 */
let sessionTitlesRef = null;
/* Z4-3：Agent 建议来源的事件 tap 与生成通道。collab 区块在后面才创建实例，
 * 这里先声明、运行期回填（与 probesRef 同一模式）。 */
let collabProposalsRef = null;
/* Pi 更新的后端闸门要用的两个「后端自己的」忙信号（不信前端的 disabled）：
 *   - piActivity：主会话有没有在干活（规则在 server/pi-activity.js —— 按 Pi 1.0.0
 *     的真实事件语义：agent_start → agent_settled，agent_end **不算结束**；
 *     以及「prompt 已提交、agent_start 还没到」的竞态）
 *   - cliInFlight：正在跑的 Pi CLI 动作（MCP add/remove/login/logout 等）
 * 两者都只增删计数，不读任何用户数据。 */
const piActivity = createPiActivity();
const modelGeneration = createModelGeneration();
let primaryNativeSession = null;
let primarySessionWitnessEpoch = null;
let classicExecutionEpoch = 0;
let classicExecutionWitness = null;
let classicExecutionTools = createExecutionToolProjection();
const classicHtmlProjection = createHtmlArtifactProjection();
let classicHistoryRevision = 0;
const executionTimelineStore = createExecutionTimelineStore({ dataDir: DATA_DIR });
const htmlArtifactStore = createHtmlArtifactStore({ dataDir: DATA_DIR });
// One private Electron channel serves every native Pi owner. Preview scheduling
// belongs to Chromium, not to the ordinary-session admission policy.
const htmlPreviewClient = createHtmlPreviewClient();
const previewHtml = (input, options) => htmlPreviewClient.preview(input, options);
// Both temporary inspection and immutable publication embed the same explicitly
// declared public resources; generated pages never acquire a network capability.
const prepareHtml = createHtmlResourcePreparer().prepare;
const htmlWidgetStore = createHtmlWidgetStore({ dataDir: DATA_DIR });
const htmlWidgets = createHtmlWidgetService({ artifacts: htmlArtifactStore, stateStore: htmlWidgetStore, prepareHtml });
// A dead v2 owner can be recovered only under the shared kernel gate. A live,
// legacy/torn, or unknown owner stays unavailable; startup never steals it.
void htmlArtifactStore.recoverLock().catch(error => {
  // Recovery failure degrades Artifact storage, not the rest of startup. Never
  // print the system exception, owner record, path or snapshot payload.
  console.warn(['html_artifact_storage_busy', 'html_artifact_storage_unsafe',
    'html_artifact_storage_corrupt', 'html_artifact_storage_release_failed'].includes(error?.code)
    ? error.code : 'html_artifact_storage_failed');
});
let htmlReconciler = null;
const htmlPublication = { begin: () => htmlReconciler?.begin() };
const classicExecutionIdentity = scope => ({ kind: 'classic', workspaceId: scope.workspaceKey, sessionId: scope.sessionId });
const classicExecutionCapture = createExecutionTimelineCapture({
  store: executionTimelineStore,
  identity: classicExecutionIdentity,
  readBranch: () => classicExecutionBranch(primaryOwner()),
});

function sameClassicOwner(expected, current) {
  return expected && typeof expected === 'object' && !Array.isArray(expected)
    && Object.keys(expected).length === Object.keys(current).length
    && Object.keys(current).every(key => Object.hasOwn(expected, key) && expected[key] === current[key]);
}

function classicExecutionBranch(expected, onVerifiedPath = null,
  { pathOnly = false, verifyHistoryState, maxResponseBytes, branchIdentity } = {}) {
  const branchEpoch = classicExecutionEpoch;
  const nativeEpoch = rpc.providerSessionEpoch();
  return readExecutionBranch({
    scope: { kind: 'classic', bridgeInstance: expected.runtimeId, bridgeRun: Number(expected.runtimeGeneration),
      workspaceKey: expected.workspaceId, workspaceGeneration: Number(expected.workspaceEpoch),
      sessionId: expected.sessionId },
    branchEpoch, onVerifiedPath, pathOnly, verifyHistoryState, maxResponseBytes, branchIdentity,
    readState: () => rpc.request({ type: 'get_state' }, { strict: true, timeoutMs: 3000 }),
    readEntries: () => rpc.request({ type: 'get_entries' }, { strict: true, timeoutMs: 3000,
      maxResponseBytes: verifyHistoryState ? RUNTIME_HISTORY_LIMITS.bytes : maxResponseBytes ?? null }),
    isCurrent: () => classicExecutionEpoch === branchEpoch && rpc.providerSessionEpoch() === nativeEpoch
      && primarySessionWitnessEpoch === nativeEpoch && sameClassicOwner(expected, primaryOwner()),
  });
}

function capturePrimaryHistoryGuard(scope) {
  if (scope?.conversationId) return undefined;
  const expected = scope?.owner, branchEpoch = classicExecutionEpoch;
  const nativeEpoch = rpc.providerSessionEpoch(), revision = classicHistoryRevision;
  return () => {
    if (branchEpoch !== classicExecutionEpoch || nativeEpoch !== rpc.providerSessionEpoch() ||
      revision !== classicHistoryRevision || !sameClassicOwner(expected, primaryOwner()) ||
      piActivity.busy() || rpc.stopState()?.pending) {
      throw Object.assign(Error('stale_parent'), { code: 'stale_parent' });
    }
  };
}

function publishClassicExecution(event) {
  event = projectCompactionEvent(event);
  if (event.type === 'extension_ui_request' && ['notify', 'setStatus', 'setWidget', 'setTitle', 'set_editor_text'].includes(event.method)) {
    event = projectExtensionUi(event);
    if (!event) return;
  }
  const legacyOwner = primaryOwner();
  const nativeEpoch = rpc.providerSessionEpoch();
  const previous = classicExecutionWitness;
  if (previous && (previous.nativeEpoch !== nativeEpoch || previous.bridgeRun !== legacyOwner.runtimeGeneration)) {
    classicExecutionEpoch++;
    classicExecutionWitness = null;
    classicExecutionTools = createExecutionToolProjection();
    classicExecutionCapture.reset();
  }
  const sessionId = primarySessionWitnessEpoch === nativeEpoch ? legacyOwner.sessionId : null;
  const sessionBound = classicExecutionWitness?.sessionId === null && Boolean(sessionId);
  classicExecutionWitness = { nativeEpoch, bridgeRun: legacyOwner.runtimeGeneration, sessionId };
  let activity = null;
  try { activity = classicExecutionTools.observe(event); } catch { /* observation only */ }
  const observedAt = Date.now();
  if (['execution_submission', 'message_start', 'message_end', 'agent_start', 'agent_settled',
    'bridge_status', 'execution_branch'].includes(event.type)) classicHistoryRevision++;
  const frame = { ...event, activity: activity || undefined, detailRef: undefined,
    legacyOwner, executionClassic: { branchEpoch: classicExecutionEpoch, sessionId,
      observedAt, ...(sessionBound ? { sessionBound: true } : {}) } };
  const outbound = classicHtmlProjection(frame);
  sse.publish(outbound);
  frame._seq = outbound._seq;
  try {
    classicExecutionCapture.observe(event, { observedAt, sequence: frame._seq,
      stopPending: event.type === 'stop_state' && event.pending === true && rpc.stopState()?.pending === true });
    if (sessionId && !piActivity.busy() && (!previous || sessionBound
        || event.type === 'response' && event.command === 'get_state')) void classicExecutionCapture.checkpoint();
  } catch { /* history evidence cannot gate the Classic bridge */ }
}

function observeClassicSubmission(command, edit = null) {
  try {
    const id = edit?.requestId || (typeof command.id === 'string' ? command.id : randomUUID());
    const event = executionSubmission({ ...command, id }, edit?.targetEntryId);
    if (event) publishClassicExecution({ ...event, bridgeRun: rpc.getState().bridgeRun });
  } catch { /* observation only */ }
}
let cliInFlight = 0;
let updatingProvider = false;
const processManagers = new Set();
const mutationAdmission = createSessionRevertAdmission();
const toolScheduler = createSessionToolScheduler({admission:mutationAdmission});
// Tool guards use the original admission; other GUI writers cannot bypass the
// task's common-dir scope via Git/revert/candidate HTTP actions.
const externalMutationAdmission = createSubagentMutationAdmission({admission:mutationAdmission,
  isCoordinating:()=>toolScheduler.coordinating()});
let nativeSubagentsRef = null, nativeWorkspaceRef = null, nativeConversationsRef = null;
const nativeRuntimeConversations = new Set();
const nativeParentPolicy = createNativeToolPolicy({role:'parent'});
// The orchestration bridge owns installing its extension. The guard only binds
// its exact source; loading the same extension twice would duplicate hooks/tools.
const bindRuntimeToolPolicy = (policy, launch) => {
  const bound = bindNativeToolPolicy(policy,launch);
  return bound.role === 'parent' ? Object.freeze({...bound,args:Object.freeze([])}) : bound;
};
function primaryToolOwner(epoch = rpc.providerSessionEpoch()) {
  const owner = primaryOwner();
  // The last public readback is not native authority after a mutation. Reuse its
  // existing epoch, rather than letting an A cache reject the real B hello.
  return {...owner,sessionId:primarySessionWitnessEpoch === epoch ? owner.sessionId : null};
}
function primaryToolCurrent(witness, changing = false) {
  if (!witness || typeof witness.sessionId !== 'string' || !witness.sessionId) return false;
  const state = rpc.getState(), owner = primaryToolOwner(), initial = witness.owner.sessionId === null;
  return !runtime.isShuttingDown() && ['starting','ready'].includes(state.state) && state.piRunning && !state.stop?.pending
    && state.bridgeInstance === witness.bridgeInstance && state.bridgeRun === witness.bridgeRun && state.pid === witness.pid
    && runtime.getCurrentCwd() === witness.cwd && rpc.providerSessionEpoch() === witness.sessionEpoch && rpc.providerSessionChanging() === changing
    && (initial || witness.owner.sessionId === witness.sessionId)
    && (owner.sessionId === witness.sessionId || initial && owner.sessionId === null)
    && sameClassicOwner(initial ? {...witness.owner,sessionId:owner.sessionId} : witness.owner,owner);
}
function primaryToolAdvance(previous, witness) {
  return Boolean(previous && witness && witness.sessionEpoch > previous.sessionEpoch
    && previous.cwd === witness.cwd && previous.bridgeInstance === witness.bridgeInstance
    && previous.bridgeRun === witness.bridgeRun && previous.pid === witness.pid
    && sameClassicOwner({...previous.owner,sessionId:null},{...witness.owner,sessionId:null}));
}
const primaryToolGuard = createSessionToolBridge({scheduler:toolScheduler,launch:piLaunch,toolPolicy:nativeParentPolicy,bindToolPolicy:bindRuntimeToolPolicy,getCwd:()=>runtime.getCurrentCwd(),
  history: request => agentHistory(request),
  getRoot:()=>toolWorkspaceRoot(runtime.getCurrentCwd()),
  resolveCoordination:({root})=>resolveToolCommonDir(root),allowLegacyPolicy:()=>!toolScheduler.coordinating(),
  readState:()=>rpc.request({type:'get_state'},{strict:true,timeoutMs:1000}),
  capture:sessionId => {
    const state = rpc.getState(), sessionEpoch = rpc.providerSessionEpoch();
    return { owner:primaryToolOwner(sessionEpoch), sessionId, cwd:runtime.getCurrentCwd(), sessionEpoch,
      bridgeInstance:state.bridgeInstance, bridgeRun:state.bridgeRun, pid:state.pid };
  },
  isCurrent:primaryToolCurrent,
  canRevalidate:(previous,witness) => primaryToolAdvance(previous,witness) && primaryToolCurrent(witness),
  isInitializing:(previous,witness) => primaryToolAdvance(previous,witness) && primaryToolCurrent(witness,true) && rpc.providerSessionPending(),
  onEvent:publishClassicExecution,requireToolApproval:toolApprovalSettings.requireApproval,
  approvalRevision:toolApprovalSettings.revision});
const primaryNativeParent = createSubagentParent({launch:piLaunch,kind:'classic',
  getBranchEpoch: () => classicExecutionEpoch,
  capture:sessionId=>{const state=rpc.getState(),sessionEpoch=rpc.providerSessionEpoch();return {owner:primaryToolOwner(sessionEpoch),sessionId,
    cwd:runtime.getCurrentCwd(),sessionEpoch,bridgeInstance:state.bridgeInstance,bridgeRun:state.bridgeRun,pid:state.pid};},
  isCurrent:primaryToolCurrent,read:type=>rpc.request({type},{strict:true,timeoutMs:3000}),getToolGuard:()=>primaryToolGuard,
  readPersisted:async scope=>{const target=await sessions.resolveByUuidAsync(scope.nativeSessionId);return readSubagentNativeHistory(target?.file,target);},
  engine:{registerParent:(...args)=>nativeSubagentsRef.registerParent(...args),invalidateParent:(...args)=>nativeSubagentsRef.invalidateParent(...args),
    dispatch:(...args)=>nativeSubagentsRef.dispatch(...args),confirmReceipt:(...args)=>nativeSubagentsRef.confirmReceipt(...args),
    stopConversationsConfirmed:scope=>nativeSubagentsRef.stopConversationsConfirmed(scope),get service(){return nativeSubagentsRef.service;}},
});
const primaryToolLaunch = primaryToolGuard;
const processAdmission = () => !toolScheduler.coordinating()
  && [...processManagers].reduce((n, manager) => n + manager.snapshot().activeCount, 0) <= 8;
const htmlRenderBridge = createHtmlRenderBridge({ store: htmlArtifactStore, publication: htmlPublication,
  widgets: htmlWidgets,
  preview: previewHtml, prepareHtml,
  launch: piLaunch, getCwd: () => runtime.getCurrentCwd(),
  readState: () => rpc.request({ type: 'get_state' }, { strict: true, timeoutMs: 1500 }),
  readEntries: () => rpc.request({ type: 'get_entries' }, { strict: true, timeoutMs: 1500 }),
  capture: sessionId => {
    const state = rpc.getState(), sessionEpoch = rpc.providerSessionEpoch();
    return { owner: primaryToolOwner(sessionEpoch), sessionId, cwd: runtime.getCurrentCwd(), sessionEpoch,
      bridgeInstance: state.bridgeInstance, bridgeRun: state.bridgeRun, pid: state.pid };
  },
  isCurrent: primaryToolCurrent,
  scopeForWitness: witness => ({ kind: 'classic', bridgeInstance: witness.bridgeInstance, bridgeRun: witness.bridgeRun,
    workspaceKey: witness.owner.workspaceId, workspaceGeneration: Number(witness.owner.workspaceEpoch), sessionId: witness.sessionId }),
  canRevalidate: (previous, witness) => primaryToolAdvance(previous, witness) && primaryToolCurrent(witness),
});
const guiBrowserLaunch = createGuiBrowserLaunch({ launch: piLaunch });
const planBridge = createPlanBridge();
const messageEditLaunch = createMessageEditLaunch();
const managedProcesses = createProcessBridge({runtime,launch:piLaunch,getRpcState:()=>({ ...rpc.getState(), clonePending: classicBranch.pending() }),guiPort:()=>server.address()?.port,processAdmission,mutationAdmission});
let evidenceStore = null;
const getEvidenceStore = () => evidenceStore ||= createSessionChangeStore({ dataDir: DATA_DIR });
// Start legacy reconciliation independently of requests, without blocking GUI.
const evidenceAdmission = createSessionEvidenceAdmission(getEvidenceStore);
function evidenceScope(owner, nativeSessionId) {
  return { runtimeOwner: { ...owner, sessionId: nativeSessionId }, conversationId: owner.conversationId,
    nativeSessionId, workspaceId: owner.workspaceId, workspaceEpoch: owner.workspaceEpoch };
}
const sessionChanges = createSessionChangeBridge({ store: getEvidenceStore, launch: piLaunch,
  admission: mutationAdmission, inspectFileMetadata, inspectObjectEvidence:observeFileObject,
  notify: event => sse.publish(event),
  resolveScope: async () => {
    const state = await rpc.request({ type: 'get_state' });
    if (!state?.sessionId || state.__error) throw Error('capture_unavailable');
    primaryNativeSession = state.sessionId;
    return evidenceScope(primaryOwner(), state.sessionId);
  },
  withAuthority: action => {
    const cwd = runtime.getCurrentCwd(), epoch = runtime.getWorkspaceGeneration();
    if (!cwd) throw Error('capture_unavailable');
    return worktrees.withActivation(cwd, async () => {
      if (runtime.getCurrentCwd() !== cwd || runtime.getWorkspaceGeneration() !== epoch) throw Error('stale_workspace');
      return action({ root: fs.realpathSync(cwd) });
    });
  },
});
processManagers.add(managedProcesses.manager);
function observeForStructuredLog(event) {
  if (event && event.type === 'bridge_status') {
    logging.log('pi-bridge', 'bridge.state', {
      state: event.state || 'unknown', phase: event.phase, reason: event.reason,
      bridgeRun: Number.isInteger(event.bridgeRun) ? event.bridgeRun : undefined,
    });
  }
  if (event && event.type === 'response' && event.success === false) {
    const operation = typeof event.command === 'string' ? event.command : 'unknown';
    if (operation === 'set_model') logging.log('pi-bridge', 'bridge.model_switch_failed', { phase: 'response', code: 'command_failed' });
    else if (operation === 'set_thinking_level') logging.log('pi-bridge', 'bridge.thinking_failed', { phase: 'response', code: 'command_failed' });
    logging.log('pi-bridge', 'bridge.command_failed', { operation, code: 'command_failed' });
  }
}

/* 历史消息编辑事务是**应用级**状态机，按 native sessionId 串行；Classic 与
 * 各 Runtime 各自持有一份实例，互不共享锁。只发布 requestId/entry id/错误码，
 * 不发布消息正文或图片。
 *
 * 必须在 rpc 之前创建：bridge 的 publish 要用它收集 prompt 接受证据，而
 * `get_state` / `get_entries` 这类 request 应答不会广播给 Renderer。 */
const messageEditService = createMessageEditService({
  publish: event => publishClassicExecution({ ...event, bridgeRun: rpc.getState().bridgeRun }),
  logEvent: (event, details) => logging.log('runtime', event, details),
});

// Honor explicit Pi trust decisions. A new project gets full native
// resources for this RPC launch, without writing global trust.json.
function approveProject(cwd) {
  return skills.readProjectTrust(cwd, { assumeResources: true })?.trustOverride === true;
}
const rpc = createRpcBridge({
  runtime, approveProject,
  // Registration and activation can change without recreating this bridge.
  // Ordinary native history must not be reclaimed by --continue or a pinned restart.
  env: process.env,
  allowSessionRestore: () => resolveCompatibilityRpcEnv(PROJECTS_FILE, process.env, runtime.getCurrentCwd()).PI_NO_CONTINUE !== '1',
  captureProviderLaunch: scope => captureProviderLaunch(scope, piLaunch, piLaunch.cliEntry()),
  providerSessionChanged: () => providerConfigSync.observe(),
  observeReadySession: sessionId => {
    primaryNativeSession = sessionId;
    primarySessionWitnessEpoch = rpc.providerSessionEpoch();
  },
  browserLaunch: guiBrowserLaunch,
  processLaunch: managedProcesses,
  sessionChangeLaunch: sessionChanges,
  /* Pi 更新前的暂停要确认**整棵进程树**都退出了（Windows 上经 npm .cmd 启动时，
   * 只 kill 外层包装不足以说明 pi 本体已停）。原语在这里注入：rpc-bridge 自己
   * 不认识业务模块（有架构守卫钉着），复用的是 agents/cli.js 里验证过的 killTree。 */
  killProcessTree: killTree,
  logEvent: (event, details) => logging.log('pi-bridge', event, details),
  publish: function publishPi(event, cloneSource = null) {
    if (event.type === 'response' && event.command === 'clone' && !cloneSource) {
      void classicBranch.confirm(event, publishPi);
      return;
    }
    try { observeForStructuredLog(event); } catch { /* observation only */ }
    /* Z4-3：建议提取只认这里的原始事件（rpc-bridge 已盖服务端 bridgeRun）。
     * 无进行中生成时是 O(1) 快速返回，不影响普通聊天路径。 */
    try { collabProposalsRef?.observeClassic(event); } catch { /* observation only */ }
    if (event.type === 'bridge_status' && event.state !== 'ready') {
      primaryNativeSession = null;
      classicBranch.reset();
    }
    const recoveredSource = classicBranch.reconcile(event);
    if (recoveredSource === false) {
      // Complete the caller's read without applying obsolete state or
      // treating it as a fresh native session witness.
      publishClassicExecution({ type: 'response', command: 'get_state', id: event.id,
        bridgeRun: event.bridgeRun, success: false, code: 'state_superseded', error: '会话状态已变化，请重新读取。' });
      return;
    }
    if (event.type === 'response' && (event.command === 'get_state' || cloneSource && event.success)
        && typeof event.data?.sessionId === 'string') {
      primaryNativeSession = event.data.sessionId;
      primarySessionWitnessEpoch = rpc.providerSessionEpoch();
    }
    event = projectProcessEvent(event);
    managedProcesses.observe(event, cloneSource || recoveredSource);
    extensionRegistryRef?.observe(event);
    sessionChanges.observe(event);
    /* bridge 生命周期一变，runtime probe（RPC / 工具事件 / 原生 MCP）就没有意义了 ——
     * 旧 run 的结论不许留在表里。维护态也算：那一刻 runtime 正要被换掉。 */
    if (event?.type === 'bridge_status'
      && ['starting', 'restarting', 'exited', 'error', 'no-project', 'maintenance'].includes(event.state)) {
      probesRef?.reset();
    }
    /* 主会话活动状态：真实事件语义见 server/pi-activity.js 的文件头。
     * 这里只转发，规则只有一份（可测）。 */
    piActivity.observe(event);
    if (event.type === 'agent_start') event = { ...event, classicTurnId: piActivity.turnState().classicTurnId };
    primaryToolGuard.observe(event);
    /* 编辑事务只把 user message / agent_start 当补充证据，不改变任何 SSE 帧。 */
    try { messageEditService.observe(event, primaryNativeSession); } catch { /* observation only */ }
    providerAuthRef?.observeRuntime(event);
    if (event.type === 'bridge_status' || event.type === 'agent_settled' ||
        event.type === 'response' && ['get_state','new_session','switch_session','fork','clone'].includes(event.command)) providerConfigSync.observe();
    // Only the generation coordinator may author these fields.
    const { generationRequestId: _requestId, generationResult: _result, ...observed } = event;
    const projected = modelGeneration.observe(event?.type === 'extension_error'
      ? { ...observed, error: '扩展执行或加载错误；详情请查看本机 Pi 日志。' }
      : sanitizeModelEvent(observed, event?.type === 'response' && ['get_state', 'get_available_models', 'set_model', 'cycle_model'].includes(event.command) ? providers.readModelsConfig() : null,
        cloneSource && event.code === 'branch_unconfirmed' ? 'branch_unconfirmed' : null));
    /* 自动标题只消费 model-generation 已归一化的终态；失败/中断/空回复
     * 不会提交任务。这里不等待模型调用，也不改变任何 SSE 帧。 */
    try { sessionTitlesRef?.observeClassic(projected); } catch { /* observation only */ }
    // This event is minted only after the GUI's own command admission succeeds.
    if (projected.type !== 'execution_submission') publishClassicExecution(projected);
  },
  piBin: PI_BIN,
  launch: piLaunch,
  hasRuntimeDependencies: environmentSetup.hasRuntimeDependencies,
  isWin: IS_WIN,
  projectLaunch: projectConfig,
  compat: piCompat,
  toolLaunch: primaryToolLaunch,
  subagentLaunch: primaryNativeParent,
  planLaunch: planBridge,
  editLaunch: messageEditLaunch,
  htmlLaunch: htmlRenderBridge,
});
const classicBranch = createClassicBranch({ rpc, owner: primaryOwner });

/* 安装完成后重新解析入口。start 合并已在启动或运行的桥；没有项目就延迟。 */
environmentInstalledHandler = () => {
  invalidatePiCaches();
  if (!runtime.getCurrentCwd()) return;
  void rpc.start();
};

/* 依赖方向：projects → rpc 通过**注入回调**表达，而不是 import ——
 * 否则 projects ↔ rpc-bridge 会成环。
 *
 * RPC 启动准备负责一次异步配置读取与指令同步；项目切换只发起重启，
 * 不在共享后端重复进行同步文件调用。 */
/* Planner 的引用占位。projects 的闸门要用到它，但 planner 依赖 runtime / sse，
 * 只能排在 projects 之后 —— 所以先声明、后回填（闸门只在请求时被调用）。 */
let plannerRef = null;
let worktreesRef = null;
let runtimeRegistryRef = null;
let candidateRunsRef = null;
/* P9 收口：Verifier 的引用占位，同一个理由 —— Scheduler 的闸门要问
 * 「现在有没有独立验证在跑」，而 verifier 自己又要拿 scheduler（问「有没有计划在跑」）。
 * 两边都不 import 对方，只在这里互相拿到一个**只读**的轻量函数。 */
let verifierRef = null;

const projects = createProjects({
  projectsFile: PROJECTS_FILE,
  runtime,
  restartPi: () => rpc.restart(),
  isWin: IS_WIN,
  /* §40：有计划正在执行时拒绝切项目。plannerRef 稍后才赋值，所以这里用
   * 惰性读取 —— 闸门只在用户真的点「切换」时才会被调用，那时它已经就位。
   * P9 收口：**独立验证也算「正在这个工作区里干活」**，规则与两条文案都在
   * planner 那边（`projectSwitchBlockReason`）—— 放那边才测得到，
   * 这里只做一行透传，规则只有一份。 */
  hasLiveSessions: () => Boolean(runtimeRegistryRef?.liveCount()),
  beforeActivate: () => messageEditService.busy(primaryNativeSession, rpc.getState().bridgeRun) ? '消息编辑事务进行中，请稍候。'
    : piBusyReason(false)?.error || null,
  removalResources: () => ({ registry: runtimeRegistry, terminal, manager: managedProcesses.manager, rpc, scheduler: toolScheduler }),
  getWorkspaceProject: cwd => worktreesRef?.projectFor(cwd),
  projectIdentity: worktreeProjectId,
  withActivation: (cwd, action) => worktreesRef ? worktreesRef.withActivation(cwd, action) : action(),
});

const worktrees = createWorktrees({
  dataDir: DATA_DIR, getProjects: () => projects.read().items,
  withTaskCreation:(args,run)=>nativeWorkspaceRef.withTaskCreation(args,run),
  getContext: () => ({ cwd: runtime.getCurrentCwd(), generation: runtime.getWorkspaceGeneration() }),
  busyReason: () => piBusyReason()?.code || (rpc.stopState()?.pending || ['starting', 'restarting', 'maintenance'].includes(rpc.getState().state) ? 'workspace_busy' : null)
    || (managedProcesses.manager.snapshot().cleanupPending || managedProcesses.manager.snapshot().processes.some(p => !p.cleanupConfirmed) ? 'workspace_busy' : null),
  activate: cwd => projects.activatePath(cwd, { validated: true }),
  isWorkspaceInUse: root => runtimeRegistryRef?.inUse(root) === true,
  onMissing: async workspace => {
    if (runtimeRegistryRef) await runtimeRegistryRef.invalidateWorkspace(workspace.id);
    if (!workspace.current) return;
    runtime.setCurrentCwd(null);
    rpc.restart();
    await managedProcesses.invalidate({ disable: true, revoke: true });
  },
});
worktreesRef = worktrees;

/* P2：供应商凭据桥。原生资格和权限修复经 Electron main 的直属 IPC 握手；
 * 已认证的管理 HTTP 仅在该桌面资格下提供内联暂存/撤销入口。
 * 供应商管理与密钥输入自 P6 起默认开启；管理员可用 `PI_GUI_PROVIDER_MANAGEMENT=0`
 * 或 `PI_GUI_PROVIDER_KEY_INPUT=0` 显式关闭（兼容回滚）。关闭时管理路由返回
 * unsupported / 快照能力恒为 false，私桥动作与 SDK 暂存一律 unsupported。
 * 授权绑定存储同为内存态，随进程/草稿生命周期失效。 */
const enabledByDefault = value => !/^(?:0|false|off|no)$/i.test(String(value ?? '').trim());
const providerKeyInputEnabled = enabledByDefault(process.env.PI_GUI_PROVIDER_KEY_INPUT);
const providerManagementEnabled = enabledByDefault(process.env.PI_GUI_PROVIDER_MANAGEMENT);
// 管理关闭时也不保留秘密输入面：没有管理草稿，密钥输入本身不可用，桥不必可达。
const providerNativeCredentialEnabled = Boolean(process.send && process.connected && providerKeyInputEnabled && providerManagementEnabled);
const providerAuthPath = path.join(path.dirname(MODELS_JSON), 'auth.json');
/* Read-only qualification is cached and asynchronous. Input uses memory only;
 * every native write prepares and qualifies storage afresh. */
const providerStorageQualified = async () => {
  if (!(process.send && process.connected) || !providerKeyInputEnabled || !providerManagementEnabled) return false;
  try { return await providers.store.qualifyCredentialStorage({ authPath: providerAuthPath }) === true; }
  catch { return false; }
};
const providerCredentials = createProviderCredentialSdk({ resolvePackageDir: piLaunch.packageDir, identityKey: piLaunch.identityKey,
  authPath: providerAuthPath, enabled: providerKeyInputEnabled,
  // 实际写入/清除前必须重新见证，并把准备阶段创建的私有 auth.json 复核一遍。
  authorizeStorage: ({ prepare }) => prepare ? providers.store.prepareCredentialStorage({ authPath: providerAuthPath }) :
    providers.store.authorizeCredentialStorage({ authPath: providerAuthPath }) });
const providerMutationBlocked = () => providerAuthRef?.inFlight() || updateMaintenance.locked() ||
  piUpdate.isRunning() || capabilityInstall.isRunning() || cliInFlight > 0;
const providers = createProviders({ modelsJson: MODELS_JSON, metadataPath: path.join(DATA_DIR, 'provider-management.json'),
  inspectCredential: providerCredentials.inspect, mutationBlocked: providerMutationBlocked, onChanged: () => providerConfigSync.observe() });
void providers.store.recoverPending().catch(() => { /* Endpoints surface the fixed recovery error. */ });
const providerConfigSync = createProviderConfigSync({ store: providers.store,
  targets: () => [...classicProviderTargets(), ...(runtimeRegistryRef?.providerSyncTargets() ?? [])],
  authMutationActive: () => providerAuthRef?.inFlight() === true,
  blocked: () => Boolean(runtime.isShuttingDown() || providerMutationBlocked() || rpc.maintenanceState() || plannerRef?.projectSwitchBlockReason()),
});
async function readPromptCredentialGeneration() {
  try {
    const first = credentialFileStamp(providerAuthPath, MODELS_JSON);
    const state = await providers.store.readSyncEvidence();
    if (!first || state.unconfirmed || !state.native || credentialFileStamp(providerAuthPath, MODELS_JSON) !== first) return null;
    return { native: state.native, stamp: first };
  } catch { return null; }
}
function usesGuiAgentProfile({ cwd, agentDir, args }) {
  if (args.some(arg => arg === '--agent-dir' || arg.startsWith('--agent-dir='))) return false;
  const agent = agentDir ? path.resolve(cwd, agentDir.replace(/^~(?=[\\/]|$)/, os.homedir())) : path.join(os.homedir(), '.pi', 'agent');
  return !path.relative(path.dirname(MODELS_JSON), agent);
}
async function captureProviderLaunch(scope, launch, entry) {
  if (!entry?.ok || !usesGuiAgentProfile(scope)) return null;
  return providerConfigSync.capture({ identity: launch.identityKey(), version: entry.version, agent: path.dirname(MODELS_JSON) });
}
const endpointNetworkPolicy = () => ({ relaxed: systemNetworkStartup?.relaxed === true,
  generation: systemNetworkStartup?.endpointGeneration,
  controlPorts: [PORT, ...(systemNetworkStartup?.controlPorts || [])] });
providerDiscoveryConsents = createDiscoveryConsentStore({ strict: true, identityKey: piLaunch.identityKey,
  networkPolicy: endpointNetworkPolicy });
const storedDiscoveryTarget = draft => {
  if (!draft || draft.authMode !== 'pi-credential') return false;
  try {
    const current = providers.store.read();
    const previous = own(current.config.providers, draft.providerId);
    if (!previous || targetChanged(previous, draft.connection)) return false;
    guardNativeCredentialTarget(current, draft, { builtIn: false }, 'apply-staged');
    return true;
  } catch { return false; }
};
const providerManagement = createProviderManagement({ store: providers.store, inspectCredential: providerCredentials.inspect,
  readAuth: () => providerAuthRef?.snapshot(), refreshAuth: () => providerAuthRef?.read(),
  mutationBlocked: providerMutationBlocked, enabled: providerManagementEnabled,
  runtimeSync: providerConfigSync,
  invalidateDraft: id => providerCredentialBridge.invalidateDraft(id),
  discovery: providerManagementEnabled ? { consentStore: providerDiscoveryConsents, launchIdentity: piLaunch.identityKey,
    authorizeNative: (draft, options) => providerCredentialBridge.authorizeDiscovery(draft, options),
    nativeCurrent: (grant, draft) => providerCredentialBridge.currentDiscovery(grant, draft),
    verifyNative: (grant, draft) => providerCredentialBridge.verifyDiscovery(grant, draft),
    executeNative: (grant, draft, options) => providerCredentialBridge.runDiscovery(grant, draft, options),
    /* 缓存首屏的凭据代次证据：只读快照（literal/revision/workerEpoch），无秘密。 */
    storedEvidence: providerId => providerCredentials.inspectDiscovery(providerId),
  } : null,
  nativeCredentials: providerNativeCredentialEnabled ? {
    authorize: (binding, options) => providerCredentialBridge.authorizeNative(binding, options),
    stageInline: (request, options) => providerCredentialBridge.stageInline(request, options),
    discardInline: (request, options) => providerCredentialBridge.discardInline(request, options),
    persist: (approval, options) => providerCredentialBridge.persistApproved(approval, options),
    qualifyAfter: (approval, options) => providerCredentialBridge.qualifyAfterNative(approval, options),
  } : null,
  /* desktopCapability 是 async（含 SDK 资格探测），必须 await——传返回
   * Promise 的函数，provider-management 在 snapshot() 里等待。 */
  desktopCapabilities: () => providerCredentialBridge.desktopCapability() });
const providerCredentialBridge = createProviderCredentialBridge({ sdk: providerCredentials,
  draftLookup: providerManagement.draftSnapshot, consentStore: providerDiscoveryConsents,
  storedDiscoveryTarget,
  draftFrozen: providerManagement.draftFrozen, forgetDraft: providerManagement.forgetDraft,
  nativePersistence: () => providerManagementEnabled && providerStorageQualified(),
  planStorageRepair: process.platform === 'win32' ? () => providers.store.planCredentialStorageRepair({ authPath: providerAuthPath }) : null,
  repairStorage: process.platform === 'win32' ? planId => providers.store.repairCredentialStorage({ authPath: providerAuthPath, planId }) : null,
  mutationBlocked: providerMutationBlocked, maintenanceLocked: () => updateMaintenance.locked(),
  enabled: providerKeyInputEnabled && providerManagementEnabled });
const authSdk = createAuthSdk({ resolvePackageDir: piLaunch.packageDir, identityKey: piLaunch.identityKey, authPath: providerAuthPath, modelsPath: MODELS_JSON });
const draftModelOptions = createDraftModelOptions({ catalog: options => authSdk.catalog(options), identityKey: piLaunch.identityKey,
  settingsPath: path.join(path.dirname(MODELS_JSON), 'settings.json'), modelsPath: MODELS_JSON, authPath: providerAuthPath,
  readModelsConfig: providers.readModelsConfig });
const quota = createQuotaManager({ readModelsConfig: providers.readModelsConfig, nativeAdapter: authSdk });
const uploads = createUploads({ dataDir: DATA_DIR });
const gitRoutes = createGitRoutes({
  runtime, admission: externalMutationAdmission, protectedRoots: [uploads.uploadDir],
  /* P32.4-C：Changes 跟随 focused 会话。前端只给 conversationId（请求头），
   * registry 只提供 workspace identity；P32.2 在整个 Git 操作期间持锁，
   * 验证并提供 authoritative root。**不接受 Renderer 传路径**。
   * registry 在下面才建，所以用惰性引用，不把装配顺序倒过来。
   * 解析不出来就明确拒绝，**不回落**到经典 currentCwd。 */
  withScopedWorkspace: (req, action) => {
    const id = req.headers?.['x-pi-gui-conversation'];
    if (id === undefined) return action(null);
    const identity = typeof id === 'string' && id ? runtimeRegistryRef?.workspaceIdentityOf?.(id) : null;
    if (!identity) throw Object.assign(Error('unknown_conversation'), { code: 'unknown_conversation' });
    return withWorkspaceIdentity(identity, workspace => {
      // A dormant conversation still has a Git workspace, but no live ledger.
      // Revalidate the captured owner after Git returns, never borrow a restart.
      const owner = runtimeRegistryRef.getOwner(id);
      return action(workspace.root, (status, exclusions) => {
        if (!owner || owner.workspaceId !== identity.id || owner.workspaceEpoch !== identity.epoch) return;
        let adapter;
        try { adapter = runtimeRegistryRef.getAdapter(owner); } catch { return; }
        adapter?.markSessionEdits?.(status, exclusions);
      }, identity);
    });
  },
});
/* Specs, Files and Terminal share the focused conversation's project cwd.
 * Changes uses the Git worktree root instead; these three read the project
 * directory so a repo checked out in a subdirectory keeps its own files. */
const workspaceScopeForConversation = async (conversationId) => {
  if (conversationId === undefined) {
    return {
      root: runtime.getCurrentCwd(),
      scopeId: 'classic-chat',
      generation: String(runtime.getWorkspaceGeneration()),
      conversationId: null,
      /* Classic chat has no durable conversation identity. Terminals bind to
       * the folder itself so switching projects away and back reconnects to
       * the same PTYs instead of killing them on every generation bump. */
      stable: true,
    };
  }
  const identity = typeof conversationId === 'string' && conversationId
    ? runtimeRegistryRef?.workspaceIdentityOf?.(conversationId)
    : null;
  if (!identity) throw Object.assign(Error('unknown_conversation'), { code: 'unknown_conversation' });
  return withWorkspaceIdentity(identity, workspace => ({
    root: workspace.cwd,
    scopeId: workspace.workspaceId,
    generation: workspace.workspaceEpoch,
    conversationId,
  }));
};
const workspaceScopeForRequest = (req) => workspaceScopeForConversation(req.headers?.['x-pi-gui-conversation']);
const specs = createSpecs({ scopeForRequest: workspaceScopeForRequest });
const externalGrants = desktopEnvironment
  ? createExternalGrants({
      env: process.env,
      /* Pi 的 agent 目录（auth.json 等）与应用数据目录不能作为工作区外文件授权。 */
      protectedRoots: [path.dirname(MODELS_JSON), DATA_DIR],
      /* 授权目录被替换/授权对象消失时账本会自动逐出授权；与显式撤销一样，
       * 要让渲染进程关掉对应的外部标签、清掉缓存 —— 用同一个事件通道。 */
      onEvict: (grant) => {
        try { sse.publish({ type: 'external_grants', detail: { revoked: grant.id } }); } catch { /* 推送只尽力而为 */ }
      },
    })
  : null;
const fileEditor = createFileEditor({
  protectedRoots: [uploads.uploadDir, DATA_DIR, path.dirname(MODELS_JSON)],
  withScope: async (req, workspace, action) => {
    const conversationId = req.headers?.['x-pi-gui-conversation'];
    if (typeof conversationId === 'string' && conversationId) {
      const identity = runtimeRegistryRef?.workspaceIdentityOf?.(conversationId);
      if (!identity) throw Object.assign(Error(), { code: 'unknown_conversation' });
      return withWorkspaceIdentity(identity, async current => {
        if (!samePath(current.cwd, workspace.root)) throw Object.assign(Error(), { code: 'workspace_changed' });
        const target = runtimeRegistryRef?.historyTarget?.(conversationId);
        if (target?.restricted) throw Object.assign(Error(), { code: 'edit_forbidden' });
        if (candidateRunsRef?.busy?.()) throw Object.assign(Error(), { code: 'tool_coordination_active' });
        const release = externalMutationAdmission.enterWriter(current.cwd);
        try { return await action(); } finally { release(); }
      });
    }
    const current = runtime.getCurrentCwd();
    if (!current || !samePath(current, workspace.root)) throw Object.assign(Error(), { code: 'workspace_changed' });
    if (candidateRunsRef?.busy?.()) throw Object.assign(Error(), { code: 'tool_coordination_active' });
    const release = externalMutationAdmission.enterWriter(current);
    try { return await action(); } finally { release(); }
  },
});
const files = createFiles({
  scopeForRequest: workspaceScopeForRequest,
  scopeForSearch: createFileSearchScope({
    getProjects: () => projects.read().items,
    getRegistry: () => runtimeRegistryRef,
    fallback: workspaceScopeForRequest,
  }),
  protectedRoots: [uploads.uploadDir],
  grants: externalGrants,
  mainOwnedPersistence: Boolean(desktopEnvironment),
  editor: fileEditor,
  publish: event => sse.publish(event),
});
/* The desktop build has a token (auth.isDevMode is false), so the terminal is
 * enabled there. A plain `npm start` browser session needs an explicit opt-in;
 * this keeps a new shell capability from appearing just because the dev page
 * was opened. The router still applies Origin + token gates to every call. */
const terminal = createTerminal({
  scopeForRequest: workspaceScopeForRequest,
  canOpen: scope => {
    if (scope.stable) return scope.root === runtime.getCurrentCwd() && scope.generation === String(runtime.getWorkspaceGeneration());
    const project = worktrees.projectFor(scope.root) || scope.root;
    return projects.read().items.some(item => samePath(item.path, project));
  },
  /* P2 keeps a workspace's terminals alive when the user focuses another
   * workspace; returning to the first workspace reconnects to the same PTYs.
   * Each session is therefore validated against its *own* conversation, not
   * against whatever is focused right now. This is what makes cross-workspace
   * isolation meaningful: a focused conversation can never reach or retire a
   * sibling workspace's terminal, and a deleted conversation/workspace is
   * still confirmed by resolving that same conversation.
   *
   * Classic chat has no conversation id; its stored workspace is stable, so
   * the sweep re-stats that folder directly instead of following the global
   * cwd (which changes on every project switch).
   *
   * If the registry cannot answer, return null; the sweep keeps the session
   * rather than treating a transient error as proof of a workspace change. */
  scopeForSession: async (session) => {
    if (session.conversationId === undefined) {
      return { ...session.workspace, stable: true };
    }
    let snapshot;
    try { snapshot = runtimeRegistryRef?.snapshot?.(); } catch { return null; }
    if (!snapshot?.ok) return null;
    return workspaceScopeForConversation(session.conversationId);
  },
  enabled: !auth.isDevMode || process.env.PI_GUI_ENABLE_TERMINAL === '1',
});

/* Skills 与 MCP。
 *
 * 依赖方向照旧：两者都只读 runtime，Skills 额外通过注入拿到 rpc —— 因为
 * 「pi 实际加载了哪些 skill」只有 pi 自己说了算（RPC get_commands），
 * 而这个答案不能靠 Pi GUI 猜。rpc 只在 server.js 里装配，模块之间不互相 import。
 *
 * 带 X-Pi-Gui-Conversation 时，cwd 与 get_commands 改问该 Runtime 会话；
 * 没有这个头时仍是 Classic 桥。env 传 process.env 是有意的：pi 的 agent 目录
 * （PI_CODING_AGENT_DIR）与主目录（HOME）决定了去哪找 skill，必须和 spawn pi
 * 时用的是同一份环境，否则会出现「界面说有一堆 skill、pi 一个都没加载」。 */
const capability = createCapabilityScope({
  runtime, rpc, registry: () => runtimeRegistryRef, withWorkspace: withWorkspaceIdentity,
});
function bindCapabilityHandle(target) {
  const original = target.handle;
  target.handle = (req, res, url) => capability.run(req, () => original(req, res, url)).catch(error => {
    if (res.headersSent) return undefined;
    const stale = ['invalid_scope', 'unknown_conversation', 'stale_workspace', 'unknown_workspace', 'workspace_unavailable', 'workspace_in_use'].includes(error?.code);
    if (stale) return json(res, 409, { ok: false, code: 'workspace-stale', error: '当前会话的项目不可用。' });
    return json(res, 500, { ok: false, code: 'scope_failed', error: '读取当前项目失败。' });
  });
}
const skills = createSkills({
  approveUnspecified: true,
  runtime: capability.runtime, rpc: capability.rpc, env: process.env,
  // 写入类操作需要数据目录（回收站、撤销令牌、市场缓存）与项目列表（显式选择写入哪个项目）
  dataDir: DATA_DIR,
  getProjects: () => projects.read().items,
});
bindCapabilityHandle(skills);
const mcpWorkspace = new AsyncLocalStorage();
const mcpRuntime = {
  getCurrentCwd() {
    const scope = mcpWorkspace.getStore();
    return scope ? (scope.current() ? scope.cwd : null) : runtime.getCurrentCwd();
  },
  getWorkspaceGeneration() {
    return mcpWorkspace.getStore()?.epoch || runtime.getWorkspaceGeneration();
  },
};
const mcpRpc = {
  request(command) {
    const scope = mcpWorkspace.getStore();
    if (!scope) return rpc.request(command);
    return scope.owner && scope.current() ? runtimeRegistryRef.read(scope.owner, command).catch(() => null) : null;
  },
  getState() {
    const scope = mcpWorkspace.getStore();
    if (!scope) return rpc.getState();
    try {
      const state = scope.owner && scope.current() && runtimeRegistryRef.getAdapter(scope.owner)?.getState();
      return state ? { ...state, bridgeState: state.state, bridgeRun: scope.owner.runtimeId } : {};
    } catch { return {}; }
  },
};
function mcpTrust() {
  return skills.readProjectTrust(mcpRuntime.getCurrentCwd(), { requireSaved: true });
}
/* P20.6 Native MCP 状态与受控动作。
 *
 * 状态真相只有两条官方路：`pi mcp list --json`（显式刷新才跑，会启动用户
 * 的 stdio servers，所以绝不轮询）与两处 mcp.json 的安全结构解析。
 * 跑的入口从 launch identity 派生（与 bridge 同一份包），经 agents/cli.js
 * 的 runCli（shell:false + args 数组）—— 与 planner 注入 runShellCommand
 * 同一种装配，不新增 spawn 出口。 */
const mcpNative = createMcpNative({
  runtime: mcpRuntime,
  env: process.env,
  resolvePackageDir: piLaunch.packageDir,
  resolveEntry: piLaunch.cliEntry,
  /* P20.6-Fix：runtime / replaced 缓存的第二个分键维度。
   * 「A 项目里 MCP 全连上」与「这个 pi 包里 builtin:mcp 被扩展接管」都是
   * **当前 workspace + 当前这份 pi** 的事实 —— 换项目或换 pi 实例后必须失效。
   * identityKey 是不透明哈希（不含路径原文），只参与内部比较，永不进响应。 */
  resolveLaunchIdentity: piLaunch.identityKey,
  readTrust: mcpTrust,
  rpc: mcpRpc,
  runCli: async (entry, args, opts) => {
    if (toolScheduler.coordinating()) return { ok: false, spawnFailed: true, admission: 'coordinating' };
    const scoped = mcpWorkspace.getStore();
    if (scoped && !scoped.current()) return { ok: false, spawnFailed: true, admission: 'workspace_changed' };
    if (mcpRuntime.getCurrentCwd()) mutationAdmission.assertAllowed(mcpRuntime.getCurrentCwd());
    if (providerManagement.nativeInFlight()) return { ok: false, spawnFailed: true, admission: 'credential_busy' };
    /* 守卫按动作的**作用面**分两层：login/logout 不带 `-l`，写的是所有 pi
     * 进程共享的 agent 目录 mcp-auth.json —— 只要有任何独立会话存活就必须
     * 拒绝，scoped 身份不能为它开口（两个 pi 对同一 JSON 是非原子写，运行中
     * 会话的 token 刷新可能被覆盖）。工作区级 add/remove（带 `-l`）只写目标
     * 项目的 mcp.json，pi 只在启动时读它，scoped 时可以放行。 */
    const globalAuthAction = Array.isArray(args) && args[0] === 'mcp' && ['login', 'logout'].includes(args[1]);
    if (globalAuthAction && runtimeRegistryRef?.liveCount()) return { ok: false, spawnFailed: true, admission: 'active_auth_sessions' };
    if (!scoped && runtimeRegistryRef?.liveCount()) return { ok: false, spawnFailed: true, admission: 'active_sessions' };
    /* 记在飞的 CLI 动作数：Pi 更新前要确认没有别的 pi 进程正在跑
     * （MCP login/logout 这类动作与替换 runtime 文件互斥）。 */
    cliInFlight += 1;
    try {
      return await runCli({
        entry,
        args,
        cwd: opts && opts.cwd,
        env: {},
        timeoutMs: opts && opts.timeoutMs,
        maxStdoutBytes: 64 * 1024,
      });
    } finally {
      cliInFlight -= 1;
    }
  },
  piBuiltins: (cwd) => piBuiltins.read({ cwd }),
  /* P23：schema 漂移的观察出口 —— 上游给了闭集之外的运行时状态 / exposure 时，
   * 记一条「来源 + 字段名 + 类型」（没有值）。 */
  onDrift: (source, field, value) => piCompat.observeUnknownEnum(source, field, value),
});
const mcp = createMcp({
  runtime: mcpRuntime,
  env: process.env,
  piBin: PI_BIN,
  /* 包目录与版本都来自同一个 launch identity —— `/api/mcp` 说的「这个 pi」
   * 必须是 bridge 正在跑的那个，而不是另一份安装（P20.5 Blocker A）。 */
  resolvePackageDir: piLaunch.packageDir,
  piVersion: () => piVersion.read(),
  // 与 /api/mcp 共用同一份 built-in 探测（它自己带 cwd 维度的缓存）
  piBuiltins: (cwd) => piBuiltins.read({ cwd }),
  // 原生摘要（上次算出的，不触发 spawn；没算过就是 null）
  nativeSummary: () => mcpNative.peekSummary(),
});
/* MCP 管理（P20.7）：配置编辑 / 启停 / 测试 / 市场 / 外部导入。
 *
 * 状态真值仍然只有 mcpNative 一条链；这些模块只改 Pi 自己会读的
 * `mcp.json`（原子写 + 备份 + 信任闸门），不建立第二套 runtime。
 * 项目信任源与 Skills / extension-registry 完全相同，避免三个地方各判一次。 */
const mcpConfigStore = createMcpConfigStore({
  runtime: mcpRuntime,
  env: process.env,
  readTrust: mcpTrust,
  networkPolicy: endpointNetworkPolicy,
});
/* 只有 Electron 直属子进程才有这条 IPC 通道；网页版 / SEA 独立运行时为 null，
 * 市场网络层会据此退回「没有可信代理栈」的 fail-closed 行为。 */
const marketNetwork = createParentMarketNetwork();
// The desktop market is governed by the Main bridge, not the environment
// projection for external Pi/npm/Git clients. Standalone behavior is unchanged.
const desktopMarketPolicy = desktopEnvironment && marketNetwork && typeof systemNetworkStartup?.relaxed === 'boolean';
/* 市场网络层看到的环境。MCP 市场与 Extension 插件市场共用这一份，
 * 两个市场的代理 / 内网判定因此不可能各走各的。 */
const marketEnv = desktopMarketPolicy ? { ...systemNetworkPolicy.withoutProxyEnvironment(process.env),
  PI_GUI_NETWORK_RELAXED: systemNetworkStartup?.relaxed ? '1' : '0' } : process.env;
const mcpMarket = createMcpMarket({
  dataDir: DATA_DIR,
  configStore: mcpConfigStore,
  env: marketEnv,
  network: marketNetwork,
});
/* 技能市场与 MCP 市场共用同一条主进程代理桥，线路与策略口径保持一致；
 * 网页版 / 测试没有桥，市场层会按「没有可信代理栈」拒绝代理线路。 */
skills.configureMarket({
  network: marketNetwork,
  env: desktopMarketPolicy ? { ...systemNetworkPolicy.withoutProxyEnvironment(process.env),
    PI_GUI_NETWORK_RELAXED: systemNetworkStartup?.relaxed ? '1' : '0' } : process.env,
});
/* 桌面版主进程会打开这个开关：启动后就在后台预取完整 Registry 目录，
 * 第一次打开市场不必等数分钟。不阻塞启动；失败静默，打开市场时会重试
 * 并显示明确错误。网页版 / 测试不设置这个变量，保持原有按需加载。 */
if (process.env.PI_GUI_PREFETCH_REGISTRY === '1') {
  mcpMarket.warmRegistryCatalog();
}
const mcpImporter = createMcpImporter({
  runtime: mcpRuntime,
  env: process.env,
  configStore: mcpConfigStore,
  listServers: async () => (await mcpNative.summary()).servers,
  readTrust: mcpTrust,
});
/* MCP stdio 诊断启动：Pi 1.11.0 的 list 报告没有服务退出码，用户确认后由 GUI 按同一份
 * mcp.json 再启动一次（cross-spawn，与 Pi 同语义），只回退出码与脱敏后的输出尾部。
 * 准入与 `pi mcp list` 相同：子任务协调中、工作区已变化或会话回退占用时不启动。 */
const mcpDiagnose = createMcpDiagnose({
  runtime: mcpRuntime,
  env: process.env,
  readTrust: mcpTrust,
  killTree,
  admit() {
    if (toolScheduler.coordinating()) return 'coordinating';
    const scoped = mcpWorkspace.getStore();
    if (scoped && !scoped.current()) return 'workspace-stale';
    try {
      if (mcpRuntime.getCurrentCwd()) mutationAdmission.assertAllowed(mcpRuntime.getCurrentCwd());
    } catch {
      return 'workspace-busy';
    }
    return null;
  },
});
const mcpManager = createMcpManager({
  runtime: mcpRuntime,
  diagnose: mcpDiagnose,
  // No persistent grant from an unauthenticated development server.
  projectTrust: auth.isDevMode ? null : createProjectTrust({
    runtime: mcpRuntime, agentDir: skills.agentDir, homeDir: skills.homeDir,
    scope() {
      const current = mcpWorkspace.getStore();
      return current ? scopedProjectTrustIdentity(current, runtimeRegistryRef) : ['classic', runtime.getWorkspaceGeneration()];
    },
    assertAllowed: cwd => mutationAdmission.assertAllowed(cwd),
  }),
  mcpNative,
  configStore: mcpConfigStore,
  market: mcpMarket,
  importer: mcpImporter,
});
async function handleScopedMcp(req, res, url) {
  try {
    const header = req.headers['x-pi-gui-mcp-workspace'];
    if (typeof header !== 'string' || header.length > 4096) throw Error('invalid_scope');
    /* 畸形编码 / 非 JSON 都是客户端输入失败（invalid_scope），不能让
     * decodeURIComponent 的 URIError 漏到 F6 的内部错误分支 —— 那会把一个
     * 可重试的作用域问题误报成 500 服务器故障。 */
    let target = null;
    try { target = JSON.parse(decodeURIComponent(header)); } catch { throw Error('invalid_scope'); }
    if (!target || typeof target !== 'object' || Array.isArray(target) || Object.keys(target).length !== 1)
      throw Error('invalid_scope');
    const id = typeof target.conversationId === 'string' && /^[a-f\d-]{36}$/i.test(target.conversationId) ? target.conversationId : null;
    const registered = typeof target.project === 'string' && target.project
      ? await ordinarySessions.workspaceFor(target.project) : null;
    const identity = id ? runtimeRegistryRef.workspaceIdentityOf(id)
      : registered ? { id: registered.workspaceId, epoch: registered.workspaceEpoch } : null;
    if (!identity) throw Error('stale_workspace');
    return await withWorkspaceIdentity(identity, workspace => {
      const real = fs.realpathSync(workspace.cwd), stat = fs.statSync(real);
      const current = () => {
        try {
          const currentIdentity = id ? runtimeRegistryRef.workspaceIdentityOf(id) : identity;
          const now = fs.statSync(workspace.cwd);
          return currentIdentity?.id === identity.id && currentIdentity?.epoch === identity.epoch
            && (id || projects.read().items.some(item => path.resolve(item.path) === workspace.cwd))
            && fs.realpathSync(workspace.cwd) === real && now.dev === stat.dev && now.ino === stat.ino && now.birthtimeMs === stat.birthtimeMs;
        } catch { return false; }
      };
      if (!current()) throw Error('stale_workspace');
      const scope = { cwd: workspace.cwd, epoch: workspace.workspaceEpoch, conversationId: id, owner: id ? runtimeRegistryRef.getOwner(id) : null, current };
      return mcpWorkspace.run(scope, () => {
        if (url.pathname === '/api/mcp') return mcp.handle(req, res, url);
        if (url.pathname === '/api/mcp/servers') return mcpNative.handleServers(req, res);
        if (url.pathname === '/api/mcp/status') return mcpNative.handleStatus(req, res);
        return mcpManager.handle(req, res, url);
      });
    });
  } catch (error) {
    /* F6：作用域证明与工作区身份链的失败是 409；真正的内部异常不能也报成
     * 「工作区不可用」—— 那会把真实故障掩盖成误导性的重试提示。 */
    if (res.headersSent) return;
    const scopeFailures = ['invalid_scope', 'stale_workspace', 'unknown_workspace', 'unknown_project', 'workspace_unavailable', 'workspace_in_use'];
    if (scopeFailures.includes(error?.code) || scopeFailures.includes(error?.message)) {
      return json(res, 409, { ok: false, code: 'workspace-stale', error: 'MCP 工作区不可用。' });
    }
    json(res, 500, { ok: false, code: 'mcp_internal_error', error: 'MCP 管理操作遇到内部错误。' });
  }
}
/* P19：approval 能力报告（只读本机 pi 包，不执行它的代码）。 */
const approvalProbe = createApprovalProbe({ env: process.env, piBin: PI_BIN, resolvePackageDir: piLaunch.packageDir });
const extensions = createExtensionRegistry({
  runtime: capability.runtime, rpc: capability.rpc, env: process.env,
  extraReport: () => ({ guiBrowser: guiBrowserLaunch.report() }),
  readTrust: async () => {
    const cwd = capability.runtime.getCurrentCwd();
    return cwd ? skills.readProjectTrust(cwd) : null;
  },
});
bindCapabilityHandle(extensions);
extensionRegistryRef = extensions;

/* P23：能力 probe 表。**汇总，不是新事实源** —— built-in 清单复用
 * `pi-builtins` 的解析，MCP 原生结论取 `mcpNative` 的摘要，RPC / 工具事件取
 * `piCompat` 的能力三值。只读、限长、不执行 pi 的代码、不联网。 */
const probes = createPiProbes({
  resolvePackageDir: piLaunch.packageDir,
  identityKey: piLaunch.identityKey,
  compat: piCompat,
  mcpNative,
});
probesRef = probes;

/* Planner 用 pi 跑任务时的独立会话目录。
 *
 * 这个常量要**在三个地方用同一个值**，所以只算一次：
 *   - 给 pi 适配器当 `--session-dir`（任务的会话落在这里）；
 *   - 给 sessions 当 extraSessionRoots（P7 的「从任务打开会话」要能定位到它们）；
 *   - 给测试与诊断引用。
 * 三处各写一遍 path.join(DATA_DIR, 'planner-sessions') 迟早会漂，而漂掉的症状是
 * 「会话明明存在却打不开」——极难查。 */
const PLANNER_SESSION_DIR = path.join(DATA_DIR, 'planner-sessions');

/* 会话列表。pi 的 RPC 里有 switch_session 却没有「列出会话」——
 * 它的 TUI picker 不对外，所以列表得我们自己扫 <agentDir>/sessions/。
 * 归属判定只认每个会话文件 header 里的 cwd，不信目录名。
 * 归档 / 回收站是 Pi GUI 自己的状态，落在 <PI_GUI_DATA>/（不进 pi 的目录）。
 *
 * P7：extraSessionRoots 把 Planner 的会话目录也交给它 —— 只用于「按会话 id
 * 精确定位」（从任务跳到会话），**不进侧栏的会话列表**。 */
/* 会话标题的持久化与设置。先于 createSessions 创建：列表扫描时必须能同步
 * 合并自动/手动标题；服务本身稍后再建（它要读 rpc 状态与 registry）。
 * 只写 <DATA_DIR> 下自己的两个 JSON，不碰 Pi 的会话文件。 */
const sessionTitleStore = createSessionTitleStore({
  dataDir: DATA_DIR,
  logEvent: (event, details) => logging.log('session-title', event, details),
});

const sessions = createSessions({
  runtime,
  rpc,
  env: process.env,
  dataDir: DATA_DIR,
  compat: piCompat,
  extraSessionRoots: [PLANNER_SESSION_DIR],
  runtimeHistoryTargets: cwd => runtimeRegistryRef?.projectHistoryTargets(cwd) || [],
  subagentSessionIds: cwd => runtimeRegistryRef?.subagentSessionIds(cwd),
  getProjects: () => projects.read().items,
  readHistory: (file, expected) => readSessionMessages(file, { expected }),
  switchBlocked: target => piActivity.busy() || rpc.stopState()?.pending || runtimeRegistryRef?.ownsNativeSession(target?.sessionId)
    ? 'session_running'
    : messageEditService.busy(primaryNativeSession, rpc.getState().bridgeRun) ? 'edit_in_progress' : false,
  mutationBlocked: sessionId => Boolean(sessionId && messageEditService.busyForSession(sessionId)),
  runtimeMutationBlocked: sessionId => runtimeRegistryRef?.ownsNativeSession(sessionId) === true,
  titles: sessionTitleStore,
});

/* 独立标题模型调用：与 provider-auth 共用 Pi 的公开 SDK、auth.json 与
 * models.json；凭据只留在 worker，主进程只拿固定错误码与纯文本标题。 */
const independentModelOptions = {
  resolvePackageDir: piLaunch.packageDir,
  identityKey: piLaunch.identityKey,
  authPath: providerAuthPath,
  modelsPath: MODELS_JSON,
  env: process.env,
};
const sessionTitleSdk = createSessionTitleSdk(independentModelOptions);
const promptModelSdk = createSessionTitleSdk(independentModelOptions);

const sessionTitles = sessionTitlesRef = createSessionTitles({
  store: sessionTitleStore,
  sdk: sessionTitleSdk,
  readSessionText,
  /* 手动入口只接受当前经典项目内的 stable id；Runtime 只接受 registry 已
   * 证明过的 conversationId。两者都走后端解析，不接受 Renderer 传路径。
   * 任意会话改名 / 生成还要求项目身份，由 sessions 的受信项目列表核对。 */
  resolveClassic: id => sessions.resolveProjectSession(id, runtime.getCurrentCwd()),
  resolveClassicProject: (id, project) => sessions.resolveProjectSession(id, project),
  resolveRuntime: id => {
    try { return runtimeRegistryRef?.historyTarget(id) || null; } catch { return null; }
  },
  rpcRequest: cmd => rpc.request(cmd),
  getPrimarySessionId: () => primaryNativeSession,
  getCurrentCwd: () => runtime.getCurrentCwd(),
  publish: event => sse.publish(event),
  logEvent: (event, details) => logging.log('session-title', event, details),
});

/* 会话全文搜索（P3）。**注入** sessions 实例而不是 import —— 模块之间不许互相
 * import，而搜索必须复用同一处归属判定（见 server/session-search.js 的文件头）。
 * 它只回答「关键词命中哪些会话的哪些消息」，切会话仍然走 sessions.switchTo。 */
const sessionSearch = createSessionSearch({ runtime, sessions,
  runtimeCandidates: createRuntimeSearchCandidates({ worktrees, projectIdentity: worktreeProjectId,
    getOrdinarySessions: () => ordinarySessions, getRegistry: () => runtimeRegistryRef }),
  readRuntimeCandidate: (target, maxBytes) => readSessionText(target.sessionLocator, { expected: target, maxBytes }),
});
const agentHistory = createAgentHistory({
  sessionSearch, queryHistory, getProjects: () => projects.read().items,
  readTrust: (cwd, options) => skills.readProjectTrust(cwd, options),
  projectFor: cwd => worktrees.projectFor(cwd) || cwd,
  workspaceIdentity: worktrees.historyIdentity,
});

/* Planner / Multi-Agent 编排层（P5）。
 *
 * 说清楚一件事：**pi 没有原生 sub-agent / plan mode**，所以这一层是
 * Pi GUI 自己的编排，不是 pi 的能力。界面文案也不许写成「pi 的多 Agent」。
 *
 * 依赖方向（照旧：server.js 装配，模块之间不互相 import）：
 *   Agent Registry  ← 唯一认识各 adapter 的地方
 *   Plan Store      ← 计划持久化（<DATA_DIR>/plans/）
 *   Scheduler       ← 只执行，不认识「怎么生成计划」
 *   Planner（路由） ← 只生成/编辑，不认识「怎么执行」
 *
 * sessionDir 给 pi 适配器一个**独立会话目录**：Planner 任务用 pi 跑时
 * 会话落在那里，不会混进 ~/.pi/agent/sessions/。这一点很关键 —— 主聊天用的是
 * `--continue`（取该 cwd 下最近的会话），混进去就会让用户下次聊天莫名其妙
 * 接上某个任务的上下文。
 *
 * gitStatus 注入给 scheduler 用：每个 task 前后各取一次工作区快照，
 * 差集就是「执行期间观察到的工作区变化」（不声称是 Agent 改的）。 */
const agentRegistry = createAgentRegistry({
  env: process.env,
  externalRuntime: { supervisorFactory: createPiSupervisor, launchOwnedProcess },
  piLaunch,
  sessionDir: PLANNER_SESSION_DIR,
});
const planStore = createPlanStore({ dataDir: DATA_DIR });
/* 崩溃恢复**只在进程启动时做一次**（§31）。早先写成「每次读计划都恢复」，
 * 结果前端一轮询详情就把正在跑的任务翻成了 interrupted —— 光看文件分不出
 * 「上个进程死了」和「本进程正在跑」。 */
const planRecovery = planStore.recoverAll();
const scheduler = createScheduler({
  store: planStore,
  registry: agentRegistry,
  runtime,
  publish: sse.publish,
  gitStatus,
  /* 「现在有没有独立验证在跑」—— 只注入这一个**只读**函数，Scheduler 不认识
   * Verifier。verifierRef 稍后才回填，闸门只在请求时被调用，那时它已经就位。 */
  hasActiveVerification: () => verifierRef?.hasRunning() ?? true,
  /* P10：历史变更证据的采集原语（临时 index + 两棵树比 diff）。注入而不是让
   * Scheduler import —— 与 gitStatus 同一种做法。 */
  gitEvidence: { worktreeTree, treeDiff, treeNumstat },
});
/* P9 独立验证执行器。放在 scheduler 之后建 —— 它要问「这个计划现在是不是
 * 正在执行」（`scheduler.activePlanId()`），那条规则只写在 Verifier 里，
 * route 不重复判一次。 */
const verifier = createVerifier({
  store: planStore,
  runtime,
  scheduler,
  runShell: runShellCommand,
  publish: sse.publish,
});
/* 回填上面那个占位 —— Scheduler 的闸门从这一刻起能问到「有没有验证在跑」。 */
verifierRef = verifier;
/* projects 在 planner 之前建好了，所以用上面那个可变引用回填 —— 避免为了
 * 一个闸门把装配顺序搅乱（projects 需要 planner，planner 又需要 runtime）。
 *
 * P7：planner 额外拿到 sessions —— 「从任务打开会话」要复用现有的会话切换
 * （switch_session + 前端 afterSessionSwitch 的重建链路），不能另起一套。
 * 这里同样是**注入**而不是让 planner import sessions（模块之间不互相 import）。
 *
 * P9：planner 再拿到 verifier —— 验证的路由挂在 Planner 的接口下，
 * 但「能不能跑、跑什么」的判断全在 Verifier 里。 */
const taskScope = createTaskScope({
  runtime, worktrees, getRegistry: () => runtimeRegistryRef,
  projectDirectory: cwd => ordinarySessions.projectDirectory(cwd),
});
const planner = createPlanner({
  taskScope,
  withConversation: (conversationId, action) => {
    const identity = runtimeRegistryRef.workspaceIdentityOf(conversationId);
    if (!identity) throw Error('stale_workspace');
    return withWorkspaceIdentity(identity, workspace => {
      const target = runtimeRegistryRef.historyTarget(conversationId);
      if (!target || target.locator.workspaceId !== identity.id || target.locator.workspaceEpoch !== identity.epoch
        || target.locator.projectId !== workspace.projectId || !samePath(target.cwd, workspace.cwd))
        throw Error('stale_workspace');
      const projectName = projects.read().items.find(item => samePath(item.path, workspace.cwd))?.name || null;
      return action({ cwd: workspace.cwd, sessionId: target.sessionId, projectId: workspace.projectId,
        workspaceId: identity.id, workspaceEpoch: identity.epoch, ...(projectName ? { projectName } : {}) });
    });
  },
  executionBlocked: cwd => {
    if (updatingProvider || piUpdate.isRunning()) return { kind: 'provider-update' };
    if (toolScheduler.coordinating()) return { kind: 'coordination' };
    try {
      if (cwd) {
        const root = fs.realpathSync(cwd);
        // The decision stands even if the diagnostic lookup fails.
        if (runtimeRegistryRef?.inUseOverlapping(root)) return runtimeRegistryRef.overlapSummary(root) || true;
        mutationAdmission.assertAllowed(root);
      }
    } catch { return true; }
    return false;
  },
  runtime,
  registry: agentRegistry,
  store: planStore,
  scheduler,
  verifier,
  env: process.env,
  sessions,
});
plannerRef = planner;

/* P2 diagnostics：只读运行态与能力摘要，不读取会话正文、配置文件内容或环境变量。
 * 输出还会在模块内部做路径与 secret 脱敏，适合后续直接用于故障报告。 */
const diagnostics = createDiagnostics({
  runtime,
  runtimePiRunning: () => runtimeRegistryRef?.piRunning(),
  rpc,
  agentRegistry,
  mcp,
  compat: piCompat,
  /* P20.5：诊断里的「pi 是哪个」要和真正跑起来的那个同源。
   * `launch` 给脱敏摘要（source / basename / known），`piVersion` 给规范版本状态。 */
  launch: piLaunch.summary,
  withPreparedVersion: piVersion.withPreparedVersion,
  piVersion: () => piVersion.read(),
  /* P23：能力 probe 表 / 兼容矩阵摘要 / Native MCP 状态 / 关键 Extension 版本。
   * 全部惰性求值 —— 诊断面板打开时才去算，且只读。 */
  probes: () => probes.report(),
  compatMatrix: () => piCompatMatrix.matrixSummary(),
  mcpNative: () => mcpNative.peekSummary(),
  extensions: () => extensions.peek(),
  /* Pi 运行时更新：只读缓存/最近一次结果，**不发请求**（诊断不该打公网）。 */
  piUpdate: () => piUpdate.snapshot(),
  /* 首次环境安装：只给状态/版本/来源的脱敏摘要，没有路径或命令输出。 */
  environment: () => environmentSetup.diagnosticsSummary(),
  dataDir: DATA_DIR,
  version: VERSION,
  env: process.env,
});
diagnosticsRef = diagnostics;

/* P5 版本检查：只读公开 GitHub Release 元数据，判断有没有新版。
 *
 * 版本号**从上面那个 VERSION 注入** —— 那是全项目版本号的唯一真相
 * （打包期由 esbuild 写死，开发期读 package.json）。这里刻意不自己再读一次
 * package.json：两份来源迟早会漂，而「诊断说 0.11.1、更新检查说 0.11.0」
 * 这种自相矛盾极难排查。
 *
 * fetch 用全局的（Node ≥ 22 自带），不注入就代表走真实网络；
 * 测试一律显式注入假 fetch，所以**默认测试不访问公网**。 */
const updateCheck = createUpdateCheck({ version: VERSION });

/* Pi 运行时更新（Built-in Pi Updater）。
 *
 * 与上面那个 `updateCheck` **完全分离**：那个管 Pi GUI 自己的 Release，
 * 这个管本机装着的 pi。两者各有自己的状态、端点（`/api/update` vs
 * `/api/pi-update`）与文案，绝不互相复用缓存。
 *
 * 三条装配要点，每一条都是这一轮的安全边界：
 *   1. **目标从 launch identity 派生**：`piLaunch.cliEntry()`
 *      给出「这份 pi 自己的官方 CLI 入口」。解析不出来就拒绝更新（`unsupported`），
 *      **不退回 PATH 上的 `pi`** —— 那会重新制造「两份 pi identity」。
 *   2. **闸门在后端**：前端按钮 disable 只是体验，这里再查一遍
 *      （生成中 / Planner 任务 / 独立验证 / 在飞的 CLI 动作 / 工作区切换）。
 *   3. **成功后清掉所有与 Pi 包 identity 绑定的缓存**再重新读版本；
 *      读到旧版本就判失败（exit 0 ≠ 更新完成）。 */

/* ---------- 三个「当前这份 Pi」的共享原语 ----------
 *
 * Pi 自更新与 Capability 安装是**两条独立的写路径**（一个换 pi 本体、一个装
 * Extension），但它们对「当前这份 Pi」的认定必须完全一致，否则又会绕回 P20.5
 * 的「两份 identity」。所以下面三件事各只写一遍，两个模块都从这里取：
 *
 *   1. `resolvePiCliEntry()` —— 官方 CLI 入口（`piLaunch.cliEntry()`）；
 *   2. `runPiCliCommand()`  —— 跑一条官方 CLI 命令（`agents/cli.js` 的 runCli，
 *      shell:false + args 数组 + 超时 + 有界输出 + 记在飞的 CLI 动作数）；
 *   3. `piBusyReason()`     —— 「现在忙不忙」的**唯一服务端判据**（Pi Updater 与
 *      Capability 安装共用；前端 disabled 只是体验，闸门是这一个）。
 *
 * `invalidatePiCaches()` 同理：identity 一失效，所有按 identity / cwd 分键的
 * 结论（版本 / built-in / probe / 原生 MCP / compat）都必须重新解析。 */

function resolvePiCliEntry() {
  let entry = null;
  try {
    entry = piLaunch.cliEntry();
  } catch {
    entry = null;
  }
  return entry && entry.ok ? { ok: true, entry } : { ok: false, code: 'no-proven-entry' };
}

function runPiCliCommand(args, opts = {}) {
  if (toolScheduler.coordinating()) return Promise.resolve({ok:false,spawnFailed:true,error:'子任务仍在使用工作区，请先停止并确认清理。'});
  if (providerManagement.nativeInFlight()) return Promise.resolve({ ok: false, spawnFailed: true, error: '供应商凭据正在保存，请稍后重试。' });
  if (runtimeRegistryRef?.liveCount()) return Promise.resolve({ ok: false, spawnFailed: true, error: '请先关闭独立会话，再执行 Pi CLI 管理操作。' });
  const { entry } = resolvePiCliEntry();
  if (!entry || (opts.entry && (opts.entry.identityKey !== entry.identityKey || opts.entry.entryPath !== entry.entryPath))) {
    return Promise.resolve({ ok: false, spawnFailed: true, error: '没有证明到这份 Pi 的官方入口' });
  }
  /* npm 在 Windows 上会搜索当前目录。受控扩展操作用空目录启动，
   * 让项目内的 npm.cmd 和 .npmrc 无法改变这次操作。 */
  const packageCwd = opts.agentDir ? fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-package-')) : null;
  cliInFlight += 1;
  const options = {
    entry,
    args,
    timeoutMs: (opts && opts.timeoutMs) || 5 * 60 * 1000,
    maxStdoutBytes: (opts && opts.maxStdoutBytes) || 4000,
  };
  const operation = opts.selfUpdate ? runPiSelfUpdate(options) : runCli({
    ...options,
    cwd: packageCwd || runtime.getCurrentCwd() || undefined,
    env: opts.agentDir ? { PI_CODING_AGENT_DIR: opts.agentDir } : {},
  });
  return operation.finally(() => {
    cliInFlight -= 1;
    if (packageCwd) {
      try { fs.rmdirSync(packageCwd); } catch { /* Pi may still hold a handle or have written files here. */ }
    }
  });
}

/** 清掉所有与 Pi 包 identity 绑定的缓存。**顺序即语义**：identity 先失效。 */
function invalidatePiCaches() {
  piLaunch.reset();
  providerDiscoveryConsents.dispose();
  piVersion.reset();
  piBuiltins.reset();
  probes.reset();
  mcpNative.reset();
  piCompat.reset();
  probesRef?.reset();
  /* 环境报告里的 Pi 版本 / RPC 结论也绑在这份 identity 上；更新完必须重算。 */
  environmentSetup.invalidate();
}

/**
 * 「Pi 现在忙不忙」—— Pi 更新与 Capability 安装**共用这一份**判据。
 * 顺序无所谓，但每一条都是「现在改 Pi 的运行时 / 跑一条会动 Pi 的命令」时
 * 必须先确认没有的事：
 *   - 主会话在生成（规则在 server/pi-activity.js，按 Pi 1.0.0 的真实事件语义）
 *   - 有在飞的 Pi CLI 动作（MCP add/remove/login/logout，见 cliInFlight）
 *   - Pi 自更新正在跑
 *   - 另一次 Capability 安装正在跑
 *   - Planner 任务或独立验证在跑（规则只有一份：projectSwitchBlockReason）
 * `piUpdate` / `capabilityInstall` 在下面才建 —— 这里是**惰性**读取，
 * 闸门只在请求时被调用，那时它们已经就位。
 */
function piBusyReason(includeAuth = true) {
  if (toolScheduler.coordinating()) return {code:'busy-subagents',error:'子任务仍在使用工作区，请先停止并确认清理。'};
  if (providerManagement.nativeInFlight()) return { code: 'busy-auth', error: '供应商凭据正在保存，请稍后重试。' };
  if (includeAuth && providerAuthRef?.inFlight()) return { code: 'busy-auth', error: '供应商认证或模型同步正在进行，请稍后再试' };
  const turn = piActivity.busy();
  if (turn) return turn;
  /* 编辑事务期间不允许更新 Pi、安装扩展、应用更新或任何会重启当前 Pi 的
   * 维护动作：它们会销毁事务的 RPC 通道与恢复能力。 */
  if (messageEditService.busy(primaryNativeSession, rpc.getState().bridgeRun)) {
    return { code: 'busy-edit', error: '消息编辑事务进行中，请稍候。' };
  }
  if (runtimeRegistryRef?.busy()) return { code: 'busy-runtime', error: '独立会话仍在运行、停止或清理，请先完成该操作。' };
  if (cliInFlight > 0) return { code: 'busy-cli', error: '有一个 Pi CLI 动作正在执行（例如 MCP 登录），请稍后再试' };
  if (piUpdate && piUpdate.isRunning()) return { code: 'busy-pi-update', error: 'Pi 更新正在进行中，请稍后再试' };
  if (capabilityInstall && capabilityInstall.isRunning()) return { code: 'busy-install', error: '另一个扩展安装、卸载或更新正在进行中，请稍后再试' };
  if (plannerRef) {
    /* 规则只有一份（planner 的 projectSwitchBlockReason：计划在跑 / 独立验证在跑） */
    const reason = plannerRef.projectSwitchBlockReason();
    if (reason) return { code: 'busy-plan', error: reason };
  }
  return null;
}

const piUpdate = createPiUpdate({
  env: process.env,
  guiVersion: VERSION,
  readVersion: opts => piVersion.readAsync(opts),
  resolveIdentity: () => piLaunch.resolveIdentity(),
  currentCwd: () => runtime.getCurrentCwd(),
  resolveUpdaterTarget: () => resolvePiCliEntry(),
  runUpdater: (args, opts) => {
    /* 参数由 pi-update 固定为 ['update','--self']；entry 也由它一路带过来
     * （闸门检查过的那一份）。这里只负责接到与 MCP 动作同一条 runCli 上
     * （shell:false + args 数组 + 超时 + 有界输出）。 */
    return runPiCliCommand(args, { ...opts, selfUpdate: true });
  },
  pauseBridge: async reason => { await runtimeRegistryRef?.closeAll(); return rpc.pauseForMaintenance(reason); },
  resumeBridge: () => rpc.resumeFromMaintenance(),
  invalidateCaches: invalidatePiCaches,
  busyReason: piBusyReason,
});

/* Known Capability 一键安装（P24 收口）。
 *
 * 与上面那个 piUpdate **完全分离**：那个换 pi 本体，这个装 Extension；
 * 端点、allowlist、文案、状态各有一套。共用的只有三件事，且都来自上面那三个
 * 共享原语：**当前这份 Pi 的入口**、**同一条 runCli 出口**、**同一份忙判据**。
 *
 * 三条装配要点：
 *   1. **renderer 只能送 capabilityId**：source 由 `server/capability-install.js`
 *      的固定 allowlist 决定，未知 id fail closed ⇒ 它不是任意包安装入口。
 *   2. **固定 argv**：`['install', <allowlisted source>, '--no-approve']` ——
 *      不带 `-l` / `--local`（用户级安装，跨项目可用），不带 `--approve`。
 *   3. **维护期间才动 Pi**：与自更新同一套 pause / resume 与失败语义；
 *      退出码 0 只说明命令跑完，**装没装由 Registry 重新发现回答**。 */
const capabilityInstall = createCapabilityInstall({
  currentCwd: () => runtime.getCurrentCwd(),
  busyReason: piBusyReason,
  resolveInstallTarget: () => resolvePiCliEntry(),
  runInstall: (args, opts) => runPiCliCommand(args, opts),
  pauseBridge: async reason => { await runtimeRegistryRef?.closeAll(); return rpc.pauseForMaintenance(reason); },
  resumeBridge: () => rpc.resumeFromMaintenance(),
  invalidateCaches: invalidatePiCaches,
});

/* Extension 插件市场与包管理（第二阶段 B）。
 *
 * 市场只读目录：网络层就是 MCP 市场那一套（同一个 fetchJson、同一份 marketEnv、
 * 同一条主进程代理桥），所以 HTTPS:443 / 固定 DNS / 不跟重定向 / 代理与内网判定
 * 都不另写一份。它没有启动预取，没有用户同意就不发任何请求。
 *
 * 包管理不自己执行任何东西：安装 / 卸载 / 更新都交给上面的 `capabilityInstall`
 * （同一把锁、同一份忙判据、同一条 runCli 出口、固定 argv）。
 * 两者互相引用（市场要标「已安装」，包管理要问「目录里有没有这个包」），
 * 所以包管理这一侧用运行期回填的引用。 */
let extensionPackagesRef = null;
const extensionMarket = createExtensionMarket({
  dataDir: DATA_DIR,
  fetchJson: (url, opts) => mcpMarket._internals.fetchJson(url, { ...opts, env: marketEnv, network: marketNetwork }),
  readPiVersion: () => piVersion.read()?.value ?? null,
  readInstalled: () => extensionPackagesRef?.installedIndex() ?? null,
  canManage: () => extensionPackagesRef?.canManageAgentDir() === true,
  operations: capabilityInstall,
});
bindCapabilityHandle(extensionMarket);
const extensionPackages = extensionPackagesRef = createExtensionPackages({
  runtime: capability.runtime,
  env: process.env,
  operations: capabilityInstall,
  catalog: extensionMarket,
});
bindCapabilityHandle(extensionPackages);

const providerAuth = providerAuthRef = createProviderAuth({
  adapter: authSdk,
  startBlocked: () => providerManagement.nativeInFlight() || updateMaintenance.locked() || cliInFlight > 0 || piUpdate.isRunning() || capabilityInstall.isRunning(),
  acquireMutation: providers.store.acquireOAuthWrite,
  busyReason: () => piBusyReason(false),
  customProviders: () => Object.keys(providers.readModelsConfig().providers || {}),
  readModels: async () => {
    if (!runtime.getCurrentCwd() || !rpc.getState().piRunning) return null;
    const result = await rpc.request({ type: 'get_available_models' });
    return Array.isArray(result?.models) ? result.models : null;
  },
  runtimeSync: providerConfigSync.oauthSnapshot,
  retryRuntimeSync: providerConfigSync.retry, observeRuntimeSync: providerConfigSync.observe,
});

const runtimeBrowser = createRuntimeBrowserGateway();
const ordinarySessions = createOrdinarySessions({getProjects:()=>projects.read().items,sessions,getRegistry:()=>runtimeRegistryRef,
  currentNative:createClassicNativeReader({getCwd:runtime.getCurrentCwd,getWorkspaceGeneration:runtime.getWorkspaceGeneration,
    getOwner:primaryOwner,getState:rpc.getState,getSessionEpoch:rpc.providerSessionEpoch,
    isShuttingDown:runtime.isShuttingDown,isMaintenance:rpc.maintenanceState,isSessionChanging:rpc.providerSessionChanging,
    readState:options=>rpc.request({type:'get_state'},options)})});
function withWorkspaceIdentity(identity, action) {
  return typeof identity?.id === 'string' && identity.id.startsWith('project-')
    ? ordinarySessions.withWorkspace(identity,action) : worktrees.withWorkspace(identity,action);
}
const conversationWorkspaces = {withWorkspace:withWorkspaceIdentity};
let reviewPermits, platformHost;
const runtimeRegistry = runtimeRegistryRef = createRuntimeRegistry({
  dataDir: DATA_DIR, executionStore: executionTimelineStore,
  publish: event => { sse.publish(event); nativeSubagentsRef?.observe(event); nativeConversationsRef?.observe(event); try { collabProposalsRef?.observeRuntime(event); } catch { /* observation only */ } void candidateRunsRef?.observe(event).catch(() => {}); },
  resolveExecutionProfile: args => nativeConversationsRef?.resolveExecutionProfile(args) || nativeSubagentsRef.resolveExecutionProfile(args),
  providerLifecycle: providerConfigSync.observe,
  logEvent: (event, details) => logging.log('runtime', event, details),
  /* 标题的读取与触发都走注入：registry 不 import 标题模块，也不往会话
   * 文件里写任何东西。 */
  sessionTitle: {
    resolve: (record, options) => sessionTitles.resolveRuntimeRecord(record, options),
    observe: payload => sessionTitles.observeRuntimeTurn(payload),
    readHistoryTitle: target => {
      const legacy = sessionTitleStore.entry('classic:' + target.sessionId);
      if (legacy?.manual?.title || legacy?.auto?.title) return legacy.manual?.title || legacy.auto.title;
      const result = readSessionText(target.sessionLocator, { expected: target });
      return result.ok ? parseSessionTitleContext(result.text)?.userText || '' : '';
    },
  },
  externalCount: () => Number(Boolean(runtime.getCurrentCwd())) + cliInFlight + Number(Boolean(plannerRef?.projectSwitchBlockReason())),
  beforeStart: workspace => runtime.isShuttingDown() || providerAuth.inFlight() || piUpdate.isRunning() || capabilityInstall.isRunning()
    || rpc.maintenanceState() || plannerRef?.activeWorkspaceRoots().some(cwd => workspaceConflict(workspace.root, cwd))
    || cliInFlight ? 'maintenance' : null,
  beforeCommand: (cmd,live) => nativeConversationsRef?.beforeCommand(cmd,live.record)
    || (['prompt','steer','follow_up'].includes(cmd.type) && candidateRunsRef?.busy() && !candidateRunsRef.owns(runtimeRegistryRef.getOwner(live.record.conversationId)) ? 'runtime_busy' : null),
  admission: (args, action, target) => target && isProjectWorkspace(target.workspace)
    ? ordinarySessions.withResume(target, action) : worktrees.withWorkspace(args, workspace => {
    const current = runtime.getCurrentCwd(), relative = current ? path.relative(workspace.root, fs.realpathSync(current)) : null;
    if (relative !== null && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      const error = new Error('workspace_in_use'); error.code = 'workspace_in_use'; throw error;
    }
    return action(workspace);
  }),
  resolveWorkspace: args => worktrees.withWorkspace(args, workspace => workspace),
  validateWorkspace: (workspace, sessionId) => isProjectWorkspace(workspace) ? ordinarySessions.validate(workspace, sessionId)
    : worktrees.withWorkspace({ id: workspace.workspaceId, epoch: workspace.workspaceEpoch }, () => {}),
  sharedAdmission: (workspace, others) => assertSharedSessionTools(workspace, others, {
    getCwd: runtime.getCurrentCwd, getOwner: primaryOwner, isShuttingDown: runtime.isShuttingDown,
    getState: rpc.getState, getSessionEpoch: rpc.providerSessionEpoch, isSessionChanging: rpc.providerSessionChanging,
    assertReady: () => primaryToolGuard.assertReady(),
    readState: () => rpc.request({type:'get_state'},{strict:true,timeoutMs:1000}), ready: (cwd, native) => primaryToolGuard.ready(cwd, native),
  }),
  onFocus: async owner => { if (!owner) { await runtimeBrowser.focus(null); return; } const { repoId, ...scope } = owner; await runtimeBrowser.focus(scope); },
  factory: async (context, emit) => {
    /* 独立会话与主聊天必须用**同一个有效 Pi 入口**。环境安装可能刚把
     * 受管 Pi 放到用户目录；这里在创建时取一次，避免又回到「两套身份」。 */
    const launch = piLaunch;
    const launchKey = launch.identityKey();
    if (!launch.cliEntry().ok) throw new Error('pi_entry_unproven');
    // Starting a new ambient-extension Runtime during a coordinated task must
    // first prove its policy. Restricted children cannot prompt before readiness.
    if (!context.executionProfile && toolScheduler.coordinating()) bindRuntimeToolPolicy(nativeParentPolicy,launch);
    if (context.executionProfile) nativeRuntimeConversations.add(context.owner.conversationId);
    const browser = await runtimeBrowser.allocate(launch, context.owner, { isolated: Boolean(context.executionProfile) })
      .catch(() => null);
    let adapter, reviewSession;
    try {
      if (launch.identityKey() !== launchKey) throw new Error('pi_entry_unproven');
      const review = reviewPermits && !context.executionProfile && platformHost.reviewParent?.(context.workspace);
      adapter = await createSessionRuntime({ context, approveProject, piLaunch: launch, env: process.env, dataDir: DATA_DIR,
        extraArgs: review ? ['--extension', path.join(sourceRoot, 'server/agents/pi-delegation-extension.js')] : [],
        emit(event) { emit(event); reviewSession?.observe(event); },
        history: agentHistory,
      guiPort: () => server.address()?.port, browser, processAdmission, readModelsConfig: providers.readModelsConfig, mutationAdmission, toolScheduler,
      requireToolApproval: () => toolApprovalSettings.requireApproval(),
      approvalRevision: toolApprovalSettings.revision,
      parentToolPolicy:nativeParentPolicy,createSubagentToolPolicy,bindToolPolicy:bindRuntimeToolPolicy,probeSubagentModelSelection,
      resolveToolCoordination: context.executionProfile
        ? ()=>nativeConversationsRef?.toolOptions(context.executionProfile.taskId,context.getOwner())
          || nativeWorkspaceRef.toolOptions(context.executionProfile.taskId) : ({root})=>resolveToolCommonDir(root),
      createSubagentParent: options => nativeSubagentsRef.createParent({...options,
        getBranchEpoch: context.getBranchEpoch,
        readPersisted:()=>{const target=runtimeRegistryRef.historyTarget(context.owner.conversationId);return readSubagentNativeHistory(target?.sessionLocator,target);}}),
      captureProviderLaunch, usesPromptAgentProfile: usesGuiAgentProfile, readPromptCredentialGeneration, htmlArtifactStore, htmlPublication, previewHtml, prepareHtml, htmlWidgets,
      logEvent: (source, event, details) => logging.log(source, event, details),
      candidateAudit: context.workspace.branch?.startsWith('pi-gui/t4b/') ? event => candidateRunsRef?.audit(context.getOwner(),event) : null,
      createChanges: ({ launch, context, requestState }) => createSessionChangeBridge({ store: getEvidenceStore, launch,
        admission: mutationAdmission, inspectFileMetadata, inspectObjectEvidence:observeFileObject,
        notify: event => emit(event),
        resolveScope: async () => {
          const state = await requestState();
          let owner = context.getOwner();
          // Startup hello may finish just before registry's independent private
          // native-session readback binds the owner. Wait briefly, never invent it.
          for (let attempt = 0; owner.sessionId === null && context.isCurrent() && attempt < 25; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 20)); owner = context.getOwner();
          }
          if (!context.isCurrent() || !state?.sessionId || state.__error || owner.sessionId !== state.sessionId) throw Error('stale_runtime');
          return evidenceScope(owner, state.sessionId);
        },
        withAuthority: action => withWorkspaceIdentity({ id: context.workspace.workspaceId, epoch: context.workspace.workspaceEpoch }, async workspace => {
          if (!context.isCurrent()) throw Error('stale_runtime'); return action(workspace);
        }),
      }),
    });
      if (review) reviewSession = reviewPermits.attach(context, adapter);
    }
    catch (error) { nativeRuntimeConversations.delete(context.owner.conversationId); await browser?.dispose(); throw error; }
    if (adapter.managed) processManagers.add(adapter.managed.manager);
    const dispose = adapter.dispose;
    adapter.dispose = async () => {
      reviewSession?.dispose();
      await dispose();
      nativeRuntimeConversations.delete(context.owner.conversationId);
      if(adapter.managed)processManagers.delete(adapter.managed.manager);
    };
    return adapter;
  },
});
const validateRuntimeWorkspace = owner => withWorkspaceIdentity({ id: owner.workspaceId, epoch: owner.workspaceEpoch }, () => {});
/* The shared text-only Pi SDK worker takes the actual reply's exact model.
 * No new auth, endpoint, continuation, fallback or tool capability. */
const promptSuggestionSettings = createPromptSuggestionSettings({ dataDir: DATA_DIR, publish: event => sse.publish(event) });
const runtimePromptSuggestion = createRuntimePromptSuggestion({
  registry: runtimeRegistry, sdk: promptModelSdk, validateWorkspace: validateRuntimeWorkspace, settings: promptSuggestionSettings,
  readPromptCredentialGeneration,
});
const runtimeRoutes = createRuntimeRoutes({ registry: runtimeRegistry,
  suggestPrompt: runtimePromptSuggestion,
  readMessageImage: createRuntimeMessageImageReader({ registry: runtimeRegistry,
    validateWorkspace: validateRuntimeWorkspace, getClassicOwner: primaryOwner }),
  beforeAction:body=>{if(candidateRunsRef?.busy()&&(['start','resume'].includes(body.action)||body.action==='open-session'&&body.args?.readOnly!==true))throw Object.assign(Error('runtime_busy'),{code:'runtime_busy'});},
  openSession:args=>ordinarySessions.open(args),
  validateWorkspace: validateRuntimeWorkspace,
  /* P32.4：只读历史。目标路径来自 registry 记录（后端持有、绑定时已证明），
   * Renderer 只给 conversationId —— 不接受任何来自前端的路径。 */
  readHistory: (locator, target) => readStoredExecutionHistory(locator, target,
    executionTimelineStore.list(runtimeExecutionIdentity(target.locator))) || readSessionMessages(locator, {
      expected: target, nativeBranch: true, maxBytes: RUNTIME_HISTORY_LIMITS.bytes, maxMessages: RUNTIME_HISTORY_LIMITS.messages,
    }) });
const htmlArtifactAuthority = createHtmlArtifactAuthority({
  registry: runtimeRegistry, sessions, getClassicOwner: primaryOwner,
  getClassicCwd: () => runtime.getCurrentCwd(), readClassicBranch: classicExecutionBranch,
});
const htmlArtifacts = createHtmlArtifactHttp({ store: htmlArtifactStore, resolveScope: htmlArtifactAuthority,
  logEvent: (event, details) => logging.log('runtime', event, details) });
const htmlWidgetHttp = createHtmlWidgetHttp({ widgets: htmlWidgets, stateStore: htmlWidgetStore, resolveScope: htmlArtifactAuthority,
  async submit(scope, command) {
    if (scope?.conversationId && scope.conversationId !== 'classic-chat') {
      if (!scope.owner) throw Object.assign(Error('runtime_not_ready'), { code: 'runtime_not_ready' });
      const item = runtimeRegistry.snapshot().items.find(item => item.conversationId === scope.conversationId);
      const queued = item?.activity === 'running';
      await runtimeRegistry.command(scope.owner, command, { queueIfBusy: true });
      return { status: queued ? 'queued' : 'accepted' };
    }
    const expected = JSON.stringify(scope?.owner), current = () => JSON.stringify(primaryOwner()) === expected;
    if (!scope?.owner || !current()) throw Object.assign(Error('stale_runtime'), { code: 'stale_runtime' });
    const guard = rpc.captureCommandGuard?.(command);
    await worktrees.validateCurrent();
    if (candidateRunsRef?.busy()) throw Object.assign(Error('runtime_busy'), { code: 'runtime_busy' });
    await sessionChanges.assertReady();
    guard?.();
    if (!current()) throw Object.assign(Error('stale_runtime'), { code: 'stale_runtime' });
    const queued = piActivity.busy();
    await classicCommandRpc.send(command);
    return { status: queued ? 'queued' : 'accepted' };
  },
});
const htmlArtifactRoots = () => {
  const snapshot = runtimeRegistry.snapshot();
  if (!snapshot.ok) throw Error('registry_unavailable');
  return [...sessions.artifactSessionRoots(), ...snapshot.items.map(item => runtimeRegistry.historyTarget(item.conversationId)?.sessionLocator).filter(Boolean)];
};
htmlReconciler = createHtmlArtifactReconciler({ store: htmlArtifactStore, roots: htmlArtifactRoots });
// Native Pi append/branch/copy writers do not share the store lock. Automatic
// GC stays disabled; interrupted temporary inventories remain as evidence until
// explicit CLI cleanup under the shared kernel gate.
const runtimeHealthTimer = setInterval(() => { void runtimeRegistry.healthCheck().catch(() => {}); }, 5000);
runtimeHealthTimer.unref();

function primaryOwner() {
  const state = rpc.getState(), cwd = runtime.getCurrentCwd() || '';
  const workspace = createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex');
  return { backendInstance: runtimeRegistryRef?.snapshot().backendInstance || state.bridgeInstance,
    projectId: workspace, repoId: null, workspaceId: workspace, workspaceEpoch: String(runtime.getWorkspaceGeneration()),
    conversationId: 'classic-chat', runtimeId: state.bridgeInstance, runtimeGeneration: String(state.bridgeRun), sessionId: primaryNativeSession };
}

async function serveClassicExecutionHistory(req, res) {
  const unavailable = () => json(res, 409, { ok: false, code: 'history_unavailable' });
  if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'invalid_request' });
  try {
    const body = JSON.parse((await readRawBody(req, 8192)).toString('utf8'));
    const taskRecap = body?.mode === 'task-recap';
    const keys = taskRecap ? ['owner', 'branchEpoch', 'mode'] : ['owner', 'branchEpoch'];
    if (!body || Object.keys(body).length !== keys.length || keys.some(key => !Object.hasOwn(body, key))
      || !Number.isSafeInteger(body.branchEpoch)) return unavailable();
    const expected = body.owner;
    const branchEpoch = classicExecutionEpoch;
    const revision = classicHistoryRevision;
    const current = () => expected?.sessionId && sameClassicOwner(expected, primaryOwner())
      && branchEpoch === body.branchEpoch && classicExecutionEpoch === branchEpoch
      && classicHistoryRevision === revision && !piActivity.busy() && !rpc.stopState()?.pending;
    if (!current()) return unavailable();
    if (taskRecap) {
      await worktrees.validateCurrent();
      if (!current()) return unavailable();
      const history = await readClassicTaskRecap(expected, classicExecutionBranch, current);
      if (!history || !current()) return unavailable();
      return json(res, 200, { ...history, owner: primaryOwner(), branchEpoch });
    }
    const records = executionTimelineStore.list({ kind: 'classic',
      workspaceId: expected.workspaceId, sessionId: expected.sessionId });
    if (!records.length) return unavailable();
    await worktrees.validateCurrent();
    if (!current()) return unavailable();
    let history = null;
    const branch = await classicExecutionBranch(expected, (entries, witness) => {
      history = projectExecutionHistory(entries, records, { sessionId: expected.sessionId, leafId: witness.leafId, classic: true });
    });
    if (!branch || !history || !current()) return unavailable();
    const raw = await rpc.request({ type: 'get_messages' }, { strict: true, timeoutMs: 3000 });
    // The old response is the content boundary, including its compaction semantics.
    // Equality fences the complete native interval; no individual message is paired by text.
    if (!current() || !Array.isArray(raw?.messages)) return unavailable();
    const messages = projectHtmlArtifacts(raw.messages);
    if (JSON.stringify(messages) !== JSON.stringify(history.messages)) return unavailable();
    return json(res, 200, { ...history, owner: primaryOwner(), branchEpoch, messages: messages.map(safeMessage) });
  } catch { return unavailable(); }
}

function classicProviderTargets() {
  const state = rpc.getState();
  if (!state.piRunning && state.bridgeState !== 'starting') return [];
  const identity = () => {
    const epoch = rpc.providerSessionEpoch();
    return { owner: { ...primaryOwner(), sessionId: primarySessionWitnessEpoch === epoch ? primaryNativeSession : null }, epoch };
  };
  const currentIdentity = identity();
  const key = JSON.stringify(currentIdentity);
  const launch = rpc.providerLaunch();
  const cwd = runtime.getCurrentCwd();
  return [{ id: 'classic', kind: 'classic', key, launch, ready: state.bridgeState === 'ready' && Boolean(launch),
    current: () => cwd === runtime.getCurrentCwd() && key === JSON.stringify(identity()) && rpc.getState().bridgeState === 'ready' &&
      rpc.providerLaunch() === launch && launch.binding.identity === piLaunch.identityKey(),
    busy: () => Boolean(piActivity.busy() || rpc.getState().stop?.pending || rpc.updateBusy() ||
      managedProcesses.manager.snapshot().processes.some(process => !process.cleanupConfirmed)),
    request: type => rpc.request({ type }, { timeoutMs: 3000, strict: true }),
    session: value => currentIdentity.owner.sessionId && value.sessionId !== currentIdentity.owner.sessionId ? null : runtimeSessionWitnessAsync(value, sessions.resolveByUuidAsync),
    witnessCurrent: runtimeWitnessCurrent,
  }];
}

const environmentRoutes = createEnvironmentRoutes({
  setup: environmentSetup,
  install: environmentInstall,
  desktop: desktopEnvironment,
  pathBusyReason: () => {
    const busy = piBusyReason();
    if (busy) return busy;
    const state = rpc.getState();
    if (runtimeRegistryRef?.liveCount() || state.piRunning || state.stop?.pending || rpc.maintenanceState() ||
        ['starting', 'restarting', 'stopping', 'maintenance'].includes(state.state)) {
      return { code: 'busy-runtime', error: '请先关闭正在使用 Pi 的会话，再更改安装路径。' };
    }
    return null;
  },
  onReady: () => {
    if (rpc.getState().state === 'environment-required') void rpc.start();
  },
  onPiPathChanged: () => {
    invalidatePiCaches();
    if (rpc.getState().state === 'environment-required') void rpc.start();
  },
});
const revertAuthority = createSessionRevertAuthority({ classicBridge:sessionChanges, classicOwner:primaryOwner,
      classicNativeState:()=>rpc.request({type:'get_state'}), classicBusy:()=>Boolean(piActivity.busy() || rpc.getState().stop?.pending),
      registry:runtimeRegistry, worktrees:conversationWorkspaces, classicRoot:()=>runtime.getCurrentCwd() });
const revertMutationAuthority = createSessionRevertMutationAuthority({ withAuthority: revertAuthority, admission: externalMutationAdmission,
  stopAndDrain: createSessionRevertStopAndDrain({ admission:mutationAdmission, registry:runtimeRegistry, worktrees:conversationWorkspaces,
    classic:{ root:()=>runtime.getCurrentCwd(), blocked:()=>Boolean(plannerRef?.projectSwitchBlockReason()||cliInFlight),
      manager:managedProcesses.manager, abort:command=>rpc.abortAndWait(command) } }) });
// 受保护根目录装配：区分应用可执行文件目录 (exeDir)、真正的源码仓库根目录 (verifiedSourceRoot) 和用户项目根目录。
// 便携版 exeDir/data 正常作为应用存储，严禁将 exeDir 误作为受保护根；若用户将 EXE 放入项目目录，该项目由 projects/currentCwd 覆盖拦截。
const resolveStoreProtectedRoots = () => getProtectedRoots({
  sourceRoot,
  isSea: runningInSea,
  execPath: process.execPath,
  projects: projects?.read?.()?.items || [],
  activeCwd: runtime?.getCurrentCwd(),
});
const nativeSubagentStore=createSubagentStore({dataDir:DATA_DIR,protectedRoots:resolveStoreProtectedRoots});
const nativeCoordinationReady = createSubagentCoordinationProof({scheduler:toolScheduler,admission:mutationAdmission,
  classic:()=>({running:rpc.getState().piRunning === true,stopping:Boolean(rpc.stopState()?.pending),guard:primaryToolGuard}),
  registry:()=>runtimeRegistry,restrictedStarting:id=>nativeRuntimeConversations.has(id),managers:()=>processManagers,
  blocked:()=>Boolean(runtime.isShuttingDown() || providerAuth.inFlight() || providerManagement.nativeInFlight()
    || piUpdate.isRunning() || capabilityInstall.isRunning() || environmentInstall.busy() || rpc.maintenanceState()
    || plannerRef?.projectSwitchBlockReason() || cliInFlight || candidateRunsRef?.busy()),
});
nativeWorkspaceRef = createSubagentWorkspaceCoordinator({scheduler:toolScheduler,getWorktrees:()=>worktrees,
  participantsReady:nativeCoordinationReady,canCreateTask:nativeCoordinationReady,
  resolveProject:workspace=>resolveTaskProject(workspace,{ordinarySessions,worktrees}),
  resolveParentWorkspace:async(scope,task,{parent})=>{
    parent.check();
    let workspace=parent.workspace;
    if(workspace)workspace=await withWorkspaceIdentity({id:workspace.workspaceId,epoch:workspace.workspaceEpoch},value=>value);
    else {
      const project=worktrees.projectFor(parent.witness.cwd);
      if(project){
        const list=await worktrees.list({project}), item=list.items.find(item=>samePath(item.cwd,parent.witness.cwd));
        if(!item)throw Object.assign(Error('stale_workspace'),{code:'stale_workspace'});
        workspace=await worktrees.withWorkspace({id:item.id,epoch:item.epoch},value=>value);
      } else workspace=await ordinarySessions.workspaceFor(parent.witness.cwd);
    }
    parent.check();return workspace;
  },
});
const nativeSubagents=nativeSubagentsRef=createNativeSubagents({store:nativeSubagentStore,getRegistry:()=>runtimeRegistryRef,
  stopConversations:(anchor,scope)=>nativeConversationsRef?.stopParent(anchor,scope),
  prepareWorkspace:nativeWorkspaceRef.prepareWorkspace,getLease:nativeWorkspaceRef.taskLease,
  publish:(event,scope)=>{let anchor=null;try{anchor=scope.parentAnchor;}catch{}
    if(anchor)sse.publish({...event,parent:{...anchor,scope:scope.displayScope}});},
});
const subagentDisplaySources = createSubagentDisplaySources({ getRegistry: () => runtimeRegistryRef,
  classic: {
    resolveSessionAsync: id => sessions.resolveByUuidAsync(id),
    capture: () => ({ cwd: runtime.getCurrentCwd(), generation: runtime.getWorkspaceGeneration() }),
    isCurrent: witness => witness.cwd === runtime.getCurrentCwd() && witness.generation === runtime.getWorkspaceGeneration(),
    async readLive(sessionId) {
      if (sessionId !== primaryNativeSession) return null;
      const expected = primaryOwner(), branchEpoch = classicExecutionEpoch, nativeEpoch = rpc.providerSessionEpoch();
      const isCurrent = () => sameClassicOwner(expected, primaryOwner()) && branchEpoch === classicExecutionEpoch
        && nativeEpoch === rpc.providerSessionEpoch() && primarySessionWitnessEpoch === nativeEpoch;
      let native = null;
      const branch = await classicExecutionBranch(expected, (entries, witness) => {
        native = { entries: structuredClone(entries), leafId: witness.leafId };
      });
      if (!branch || !native || !isCurrent()) throw Object.assign(Error('history_unavailable'), { code: 'history_unavailable' });
      return { ...native, isCurrent };
    },
  },
});
const nativeConversations = nativeConversationsRef = createSubagentConversations({
  journal:createSubagentConversationStore({dataDir:DATA_DIR,protectedRoots:resolveStoreProtectedRoots}),
  getRegistry:()=>runtimeRegistryRef,prepareWorkspace:nativeWorkspaceRef.prepareWorkspace,
  toolOptions:nativeWorkspaceRef.toolOptions,getLease:nativeWorkspaceRef.taskLease,
  publish:event=>sse.publish(event),
});
const nativeSubagentRoutes = createSubagentRoutes({ store: nativeSubagentStore, ...subagentDisplaySources,
  conversations:nativeConversations,
  canCancelTask: task => nativeSubagents.canCancelTask(task),
  cancelTasks: (anchor, taskIds, tasks) => nativeSubagents.cancelFromUi(anchor, taskIds, tasks),
});
const reviewCommentStore=createReviewCommentStore({dataDir:DATA_DIR,protectedRoots:resolveStoreProtectedRoots});
const reviewCommentAuthority=createReviewCommentAuthority({registry:runtimeRegistry,withWorkspace:withWorkspaceIdentity,
  classic:{cwd:()=>runtime.getCurrentCwd(),generation:()=>runtime.getWorkspaceGeneration(),owner:primaryOwner,state:()=>rpc.request({type:'get_state'}),
    resolveSession:id=>sessions.resolveByUuidAsync(id),withWorkspace:(cwd,action)=>worktrees.withActivation(cwd,action)}});
const collabStore=createCollabStore({dataDir:DATA_DIR,protectedRoots:resolveStoreProtectedRoots});
const collabAuthority=createCollabAuthority({registry:runtimeRegistry,withWorkspace:withWorkspaceIdentity,
  classic:{cwd:()=>runtime.getCurrentCwd(),generation:()=>runtime.getWorkspaceGeneration(),owner:primaryOwner,state:()=>rpc.request({type:'get_state'}),
    resolveSession:id=>sessions.resolveByUuidAsync(id),withWorkspace:(cwd,action)=>worktrees.withActivation(cwd,action)}});
// Z4-3：Agent 建议唯一可信来源 = 服务端已验证事件入口（docs/Z4-3-agent-source-contract.md）。
// 生成复用当前 Pi RPC 通道与既有执行队列/停止屏障；HTTP 只引用后端 proposalId。
const collabProposals = collabProposalsRef = createCollabProposalSource({
  queue: createProposalQueue(),
  channels: {
    classic: {
      /* 完整通道身份（与 authority 的 expectedIdentity 同形状逐项比对）：
       * dispatch 前项目/会话已切换的旧请求在此 fail closed。 */
      captureIdentity: () => ({ kind: 'classic', bridgeRun: rpc.getState().bridgeRun,
        cwd: runtime.getCurrentCwd(), workspaceGeneration: String(runtime.getWorkspaceGeneration()),
        sessionId: primaryOwner().sessionId }),
      sendPrompt: async (_conversationId, message, verify) => {
        const cwdAtStart = runtime.getCurrentCwd();
        const status = rpc.getState();
        if (!cwdAtStart || status.bridgeState !== 'ready' || !status.piRunning) {
          throw Object.assign(Error(), { code: 'collab_generate_unavailable' });
        }
        if (status.stop?.pending) throw Object.assign(Error(), { code: 'collab_agent_busy' });
        if (candidateRunsRef?.busy()) throw Object.assign(Error(), { code: 'collab_agent_busy' });
        /* 编辑事务拥有这个 native session 时，collab 生成不能绕过 /api/command
         * 的闸门直接往同一 Pi 写 prompt：它会插在导航与重发之间，或把重发挤成
         * queued，让事务在错误的历史上收口。 */
        if (messageEditService.blocksCommand(primaryNativeSession, 'prompt', { bridgeRun: status.bridgeRun })) {
          throw Object.assign(Error(), { code: 'edit_in_progress' });
        }
        verify?.();
        const runAtStart = status.bridgeRun;
        // capture 就绪检查由 collab 路由的 beforeAuthority 在取工作区锁之前完成，
        // 这里不能嵌套 withActivation（与 authority 的 withWorkspace 同锁会自锁）。
        const state = await rpc.request({ type: 'get_state' }, { timeoutMs: 15000 });
        // 异步边界后复核：bridge 换代或切项目 = 归属身份已失效，不发起。
        if (rpc.getState().bridgeRun !== runAtStart || runtime.getCurrentCwd() !== cwdAtStart) {
          throw Object.assign(Error(), { code: 'collab_generate_failed' });
        }
        verify?.();
        if (!state || state.__error) throw Object.assign(Error(), { code: 'collab_generate_unavailable' });
        if (state.isStreaming || state.isCompacting) throw Object.assign(Error(), { code: 'collab_agent_busy' });
        // 写 stdin 前的最后一次 Owner 生命周期验证。
        verify?.();
        /* get_state 是异步边界；在真正写 prompt 前再查一次编辑事务，避免
         * 事务在这段窗口里拿到锁后仍被插入一条 collab prompt。检查与写入之间
         * 没有 await，单线程下不会被其它 HTTP 处理器插队。 */
        if (messageEditService.blocksCommand(primaryNativeSession, 'prompt', { bridgeRun: rpc.getState().bridgeRun })) {
          throw Object.assign(Error(), { code: 'edit_in_progress' });
        }
        const response = await rpc.request({ type: 'prompt', message }, { timeoutMs: 30000 });
        if (!response || response.__error) throw Object.assign(Error(), { code: 'collab_generate_rejected' });
        // 应答后再次复核：prompt 已接受但 bridge 换代 = 事件归属不可判定，按失败收口。
        if (rpc.getState().bridgeRun !== runAtStart) throw Object.assign(Error(), { code: 'collab_generate_failed' });
        verify?.();
        // handled = 被扩展消费（没有本次 run）；queued = 已有 run 在跑。都不视为发起成功。
        if (response.disposition !== 'started') throw Object.assign(Error(), { code: 'collab_generate_rejected' });
      },
    },
    runtime: {
      captureIdentity: conversationId => {
        const owner = runtimeRegistryRef?.getOwner(conversationId);
        if (!owner) throw Object.assign(Error(), { code: 'collab_generate_unavailable' });
        return { kind: 'runtime', ...owner };
      },
      sendPrompt: async (conversationId, message, verify) => {
        const owner = runtimeRegistryRef?.getOwner(conversationId);
        if (!owner) throw Object.assign(Error(), { code: 'collab_generate_unavailable' });
        verify?.();
        // registry.command 内部完成 owner 逐项核验、runtime_busy/stop_in_progress
        // 拒绝与 pendingTurns 记账 —— 完全复用既有执行队列，不新建第二个 Pi。
        await runtimeRegistryRef.command(owner, { type: 'prompt', message });
        // 异步边界后复核：命令已写入但代次已变（会话重启）= 事件归属不可判定。
        const after = runtimeRegistryRef?.getOwner(conversationId);
        if (!after || after.runtimeGeneration !== owner.runtimeGeneration) {
          throw Object.assign(Error(), { code: 'collab_generate_failed' });
        }
        verify?.();
      },
    },
  },
  logEvent: (event, details) => logging.log('collab', event, details),
});
const collabService=createCollabService({store:collabStore,proposals:collabProposals});
const candidateRuns=candidateRunsRef=createCandidateRuns({dataDir:DATA_DIR,worktrees,registry:runtimeRegistry,readComments:scope=>reviewCommentStore.read(scope),
  projectFor:cwd=>worktrees.projectFor(cwd)||projects.read().items.find(p=>samePath(p.path,cwd))?.path,
  admission:externalMutationAdmission,contextGeneration:()=>runtime.getWorkspaceGeneration(),busy:(ownAdmission=false)=>Boolean(piBusyReason()||rpc.stopState()?.pending||rpc.maintenanceState()||toolScheduler.busy()||!ownAdmission&&mutationAdmission.busy()),
  protectedRoots:resolveStoreProtectedRoots});
const isolateClassicEdit = createClassicEditRecovery({
  resolveSessionAsync: sessionId => sessions.resolveByUuidAsync(sessionId),
  ownsSession: sessionId => runtimeRegistry.ownsNativeSession(sessionId),
  captureScope: () => ({ cwd: runtime.getCurrentCwd(), generation: runtime.getWorkspaceGeneration(), bridgeRun: rpc.getState().bridgeRun }),
  scopeCurrent: scope => scope.cwd === runtime.getCurrentCwd() && scope.generation === runtime.getWorkspaceGeneration()
    && scope.bridgeRun === rpc.getState().bridgeRun,
  pause: () => rpc.pauseForMaintenance('message-edit-recovery', { confirmTree: true }),
  resume: options => rpc.resumeFromMaintenance(options),
  resources: [() => managedProcesses.invalidate(), () => sessionChanges.invalidate(), () => primaryToolGuard.invalidate()],
  releaseLeases: [() => sessionChanges.confirmWritersStopped(), () => primaryToolGuard.confirmCleanup()],
});
const messageEditRoutes = createMessageEditRoutes({
  service: messageEditService,
  getOwner: primaryOwner,
  request: async (cmd, { nav = false } = {}) => {
    const timeoutMs = !nav && cmd?.type === 'prompt' ? 30000 : undefined;
    const result = await rpc.request(cmd, timeoutMs ? { timeoutMs } : undefined);
    /* null 只代表“没等到应答”，不能证明命令没执行；__error 是 Pi 明确拒绝。 */
    if (result === null) return { ok: false, code: 'pi_timeout', unknown: true };
    if (Object.hasOwn(result, '__error')) return { ok: false, code: result.__code || 'pi_request_failed', unknown: false };
    return { ok: true, data: result };
  },
  commandName: () => messageEditLaunch.command(),
  editToken: () => messageEditLaunch.token(),
  getSessionId: () => primaryNativeSession,
  busyReason: () => piActivity.busy() ? 'session_streaming' : rpc.stopState()?.pending ? 'stop_in_progress' : null,
  getBridgeRun: () => rpc.getState().bridgeRun,
  getWorkspaceGeneration: () => runtime.getWorkspaceGeneration(),
  getCwd: () => runtime.getCurrentCwd(),
  captureCommandGuard: rpc.captureCommandGuard,
  /* 重发 prompt 与普通 prompt 走同一组前置闸门：候选任务互斥、变更采集就绪、
   * 工作区写入互斥、模型代际；导航命令不开 run，不走这里。 */
  beforePrompt: async cmd => {
    if (candidateRuns.busy()) throw Object.assign(Error('候选任务正在执行，请先完成或停止。'), { code: 'runtime_busy' });
    await primaryToolGuard.recoverState();
    await sessionChanges.assertReady();
    if (runtime.getCurrentCwd()) mutationAdmission.assertAllowed(runtime.getCurrentCwd());
    modelGeneration.guardCommand(cmd);
  },
  afterPrompt: (cmd, edit) => {
    modelGeneration.noteCommandAccepted(cmd);
    piActivity.noteCommandAccepted(cmd);
    observeClassicSubmission(cmd, edit);
    primaryToolGuard.resume();
  },
  beforeNavigation: () => {
    classicExecutionEpoch++;
    classicExecutionTools = createExecutionToolProjection();
    classicExecutionCapture.reset();
  },
  isolateForRecovery: isolateClassicEdit,
});
const classicCommandRpc = {
    ...rpc,
    getState: () => ({ ...rpc.getState(), legacyOwner: primaryOwner(), ...piActivity.turnState(),
      classicCompacting: piActivity.compacting(), cloneRevision: classicBranch.revision() }),
    recoverClone: classicBranch.recover,
    send: (cmd) => {
      if (cmd.type === 'compact' && primarySessionWitnessEpoch !== rpc.providerSessionEpoch()) {
        throw Object.assign(Error('会话正在切换，请稍后再压缩。'), { code: 'stale_runtime' });
      }
      if (cmd.type === 'compact' && (piActivity.busy() || rpc.stopState()?.pending)) {
        throw Object.assign(Error('请等当前任务结束后再压缩。'), { code: 'runtime_busy' });
      }
      if (['prompt', 'steer', 'follow_up'].includes(cmd.type) && piActivity.compacting()) {
        throw Object.assign(Error('请等压缩结束。'), { code: 'runtime_busy' });
      }
      if (['new_session', 'switch_session', 'fork', 'clone'].includes(cmd.type) && (piActivity.busy() || rpc.stopState()?.pending || cmd.type==='switch_session'&&runtimeRegistry.liveCount())) throw new Error('session_running');
      /* 编辑事务在飞时不允许任何会改变目标历史、owner 或 bridge 代次的命令。
       * 事务自己的导航 / prompt 走 `rpc.request`，不经过这里。读取、Stop 与
       * 审批应答显式放行；前端 disabled 之外的这层保护同样重要：双击、旧标签页、
       * 手工 HTTP 都不能在导航和重发之间插进一条消息或切换会话。 */
      if (messageEditService.blocksCommand(primaryNativeSession, cmd.type, { bridgeRun: rpc.getState().bridgeRun })) {
        throw Object.assign(Error('消息编辑事务进行中，请稍候。'), { code: 'edit_in_progress' });
      }
      if (['prompt', 'steer', 'follow_up'].includes(cmd.type) && runtime.getCurrentCwd()) mutationAdmission.assertAllowed(runtime.getCurrentCwd());
      modelGeneration.guardCommand(cmd);
      const { __fallbackOwner, ...wire } = cmd;
      const result = wire.type === 'abort' ? primaryNativeParent.stop(()=>rpc.abortAndWait(wire)).then(report=>{
        if(report.parent.status==='rejected')throw report.parent.reason;return report.parent.value;
      }) : classicBranch.send(wire);
      modelGeneration.noteCommandAccepted(cmd);
      piActivity.noteCommandAccepted(cmd);
      observeClassicSubmission(cmd);
      if (['prompt','steer','follow_up'].includes(cmd.type)) primaryToolGuard.resume();
      return result;
    },
    abortAndWait: (cmd) => {
      modelGeneration.guardCommand(cmd);
      const { __fallbackOwner, ...wire } = cmd;
      modelGeneration.noteCommandAccepted(cmd);
      piActivity.noteCommandAccepted(cmd);
      return primaryNativeParent.stop(()=>rpc.abortAndWait(wire)).then(report=>{
        if(report.parent.status==='rejected')throw report.parent.reason;return report.parent.value;
      });
    },
  };

platformHost = createChatAgentHost({
  dataDir: DATA_DIR, protectedRoots: resolveStoreProtectedRoots,
  projectDirectory: cwd => ordinarySessions.projectDirectory(cwd), modelsFile: MODELS_JSON,
  reviewProject: process.env.PI_GUI_REVIEW_PROJECT,
  reviewModel: process.env.PI_GUI_REVIEW_MODEL,
  codexConfig: process.env.PI_GUI_CODEX_CONFIG ?? path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'),
  disabled: process.env.PI_GUI_CHAT_AGENTS === '0',
}, {
  registry: agentRegistry, externalSettings, resolveEntry, createExternalProfile,
  createStorePermissions, createCodexProfile: agentRegistry.get('codex').createProfile,
  pi: { reviewModels, pinReviewSource, createPiReviewProfile, installation: piReviewInstallation },
});
if (platformHost.reviewParent && process.env.PI_GUI_REVIEW_TOOLS === '1') {
  reviewPermits = createReviewPermits({ commandOf, requestId: reviewRequestId,
    createHook: options => createPiDelegationHook({ ...options, commandOf, parentScope, activePath, digest: delegationDigest }) });
}
const route = createRouter({
  agentPlatform: createAgentPlatform({
    providerUpdates: createProviderUpdates({
      installer: createProviderInstaller({ host: platformHost, protectedRoots: resolveStoreProtectedRoots,
        findNpmCli, resolveExecutable, resolveEntry, verifiedCodex, run: runCli }),
      piUpdate, isOffline, compareVersions, lookupPiVersion, currentCwd: () => runtime.getCurrentCwd(),
      busy: () => runtime.isShuttingDown() || updateMaintenance.locked() || environmentInstall.busy() ||
        rpc.maintenanceState() || piBusyReason() || candidateRuns.busy(),
      async withCli(work, id) {
        updatingProvider = true;
        cliInFlight++;
        try { return await work(); } finally {
          cliInFlight--;
          updatingProvider = false;
          agentRegistry.get(id)?.invalidateDetection();
        }
      },
    }),
    qualification: platformHost, permits: reviewPermits, readMagpieCatalog,
    chatEnabled: process.env.PI_GUI_CHAT_AGENTS !== '0',
    dataDir: DATA_DIR, protectedRoots: resolveStoreProtectedRoots, taskScope,
    projectDirectory: cwd => ordinarySessions.projectDirectory(cwd), registry: runtimeRegistry,
    classicOwner: primaryOwner, classicBranch: () => classicExecutionEpoch, readClassicBranch: classicExecutionBranch,
    captureGuard: capturePrimaryHistoryGuard, historyMessageText, isTerminalSuccess, historyLimits: RUNTIME_HISTORY_LIMITS,
    closing: runtime.isShuttingDown,
    drivers: { codex: agentRegistry.get('codex').createInteractive,
      pi: options => createPiInteractive(options, { createRpcBridge, createPiSupervisor, launchOwnedProcess }) },
    createMaterial: createAgentMaterial, screen, createDelegations, createLedger, createStoreDisk, createStorePermissions,
    createTeams: createAgentTeamsService, createIntegration: createAgentIntegrationService,
  }),
  toolApprovalSettings, promptSuggestionSettings,
  systemStorage: createSystemStorage({ dataDir: DATA_DIR, piAgentDir: path.dirname(MODELS_JSON), env: process.env,
    executionMode: process.env.PI_GUI_DESKTOP === '1' ? 'electron' : runningInSea ? 'portable-sea' : 'source-web',
    artifactStats: () => htmlArtifactStore.stats(), planInspection: () => planStore.inspectStorage() }),
  collabDocuments: createCollabRoutes({service:collabService,withAuthority:collabAuthority,
    /* 只有 Classic 生成需要 capture 就绪检查（与 authority 同锁，必须前置）。
     * Runtime 生成（带已验证会话头）复用 registry.command 的既有 admission、
     * 工具安全校验与停止屏障，不依赖 Classic capture 状态。 */
    beforeAuthority: async (request, req) => {
      if (request?.action === 'generate' && req?.headers?.['x-pi-gui-conversation'] === undefined) {
        await sessionChanges.assertReady();
      }
    }}),
  reviewComments: createReviewCommentRoutes({store:reviewCommentStore,withAuthority:reviewCommentAuthority}),
  candidateRuns: createCandidateRoutes({runs:candidateRuns,withAuthority:reviewCommentAuthority}),
  sessionRevert: createSessionRevertRoutes({ store:getEvidenceStore, withAuthority:revertAuthority, withMutationAuthority:revertMutationAuthority,
    withReadAdmission:()=>evidenceAdmission.assertReady() }),
  commandAdmission: async cmd => {
    const message = ['prompt', 'steer', 'follow_up'].includes(cmd.type);
    if (message && candidateRuns.busy()) throw Object.assign(Error('候选任务正在执行，请先完成或停止。'), { code: 'runtime_busy' });
    if (!runtime.getCurrentCwd()) return false;
    if (cmd.type === 'prompt' && cmd.message?.trim() === '/gui-capture disable') { await sessionChanges.disable(); return true; }
    // RPC checks approval readiness for all five commands. Only messages
    // need file-change capture. The router rechecks Stop and owner after await.
    if (message) {
      await primaryToolGuard.recoverState();
      await sessionChanges.assertReady();
    } else if (cmd.type === 'compact' || cmd.type === 'clone') {
      await primaryToolGuard.recoverState({ approvalOnly: true });
    }
    return false;
  },
  restartGuard: async () => {
    if (messageEditService.busy(primaryNativeSession, rpc.getState().bridgeRun)) {
      throw Object.assign(Error('消息编辑事务进行中，请稍候。'), { code: 'edit_in_progress' });
    }
  },
  sessionChanges: { async handle(req, res) {
    if (req.method !== 'GET') return json(res, 405, { ok: false, code: 'method_not_allowed' });
    try {
      const conversationId = req.headers['x-pi-gui-conversation'];
      let bridge = sessionChanges;
      if (conversationId) {
        const item = runtimeRegistry.snapshot().items.find(item => item.conversationId === conversationId);
        if (!item?.owner) {
          const target = runtimeRegistry.historyTarget(conversationId), identity = runtimeRegistry.workspaceIdentityOf(conversationId);
          if (!target?.sessionId || !identity) return json(res, 409, { ok: false, code: 'no_evidence' });
          return await withWorkspaceIdentity(identity, async workspace => {
            const stat = fs.statSync(workspace.root);
            const summary = await (await getEvidenceStore()).summaryPersistent({ projectId: workspace.projectId, repoId: workspace.repoId,
              workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, conversationId, nativeSessionId: target.sessionId,
              workspaceFingerprint: createHash('sha256').update(JSON.stringify([stat.dev, stat.ino, stat.birthtimeMs])).digest('hex') });
            return json(res, 200, { ok: true, ...summary, sourceVerified: false, reason: 'runtime_closed', externalConcurrencyUnexcluded: true });
          });
        }
        bridge = runtimeRegistry.getAdapter(item.owner).changes;
      }
      return json(res, 200, await bridge.summary());
    } catch { return json(res, 409, { ok: false, code: 'capture_unavailable' }); }
  } },
  runtimeSessions: runtimeRoutes,
  subagents: nativeSubagentRoutes,
  classicExecutionHistory: serveClassicExecutionHistory,
  compactionSummary: createCompactionReader({ classicBranch: classicExecutionBranch, classicOwner: primaryToolOwner,
    classicEpoch: () => classicExecutionEpoch, validateClassic: () => worktrees.validateCurrent(), registry: runtimeRegistry }),
  htmlArtifacts,
  htmlWidgets: htmlWidgetHttp,
  messageEdit: messageEditRoutes,
  legacyScope: primaryOwner,
  classicEpoch: () => classicExecutionEpoch,
  requireLegacyScope: () => runtimeRegistry.liveCount() > 0,
  worktrees,
  processes: managedProcesses,
  auth,
  sse,
  /* 给 router 的 rpc 包一层：**命令被 bridge 接受之后**通知活动状态。
   * 这是「prompt 已经发出去、agent_start 还没到」那个窗口的唯一来源 ——
   * 只靠 pi 的事件会在这段窗口里误判成空闲，从而允许更新。
   * send 抛错（桥没接受）时不标记：没发出去的命令不该让人以为在跑。
   *
   * `abortAndWait` 走同一套前置检查与记账（它不会写进 pi 的 stdin 之外的地方，
   * 但同样是「用户下的一条命令」）—— 这里显式列出来，别让 `...rpc` 把它
   * 悄悄漏过守卫。 */
  rpc: classicCommandRpc,
  providers,
  providerAuth,
  providerManagement,
  currentUploadConversation: createUploadConversationGuard({ registry: runtimeRegistry, withWorkspace: withWorkspaceIdentity }),
  sessionExport: createSessionExport({ rpc, runtime, resolvePackageDir: piLaunch.packageDir,
    async resolveConversation(owner) {
      const adapter = runtimeRegistry.getAdapter(owner);
      const identity = runtimeRegistry.workspaceIdentityOf(owner.conversationId);
      if (!identity || !owner.sessionId) return null;
      const cwd = await withWorkspaceIdentity(identity, workspace => workspace.cwd);
      return { cwd,
        current: () => withWorkspaceIdentity(identity, () => runtimeRegistry.getAdapter(owner) === adapter),
        request: outputPath => adapter.request({ type: 'export_html', outputPath }),
      };
    },
  }),
  projects,
  projectConfig,
  specs,
  files,
  terminal,
  skills,
  mcp,
  mcpNative,
  mcpManager,
  scopedMcp: (...args) => handleScopedMcp(...args),
  approvalProbe,
  extensions,
  sessions,
  sessionSearch,
  sessionTitles,
  planner,
  gitRoutes,
  uploads,
  diagnostics,
  environment: environmentRoutes,
  logging,
  updateCheck,
  piUpdate,
  capabilityInstall,
  extensionPackages,
  extensionMarket,
  quota,
  compat: piCompat,
});

const updateMaintenance = createAppUpdateMaintenance({
  busyReason: piBusyReason,
  otherBusy: () => rpc.stopState()?.pending || ['starting','restarting','maintenance'].includes(rpc.getState().state)
    || rpc.updateBusy() || runtimeRegistry.updateBusy()
    || candidateRuns.busy()
    || toolScheduler.busy() || mutationAdmission.busy() || environmentInstall.busy()
    || [...processManagers].some(manager => manager.snapshot().activeCount || manager.snapshot().cleanupPending),
  storageBusy: () => terminal.maintenanceBusy(),
  closeSessions: () => runtimeRegistry.closeAll(),
  pause: () => rpc.pauseForMaintenance('app-update', { graceful: true }),
  resume: () => rpc.resumeFromMaintenance(),
});
const htmlArtifactMaintenance = createHtmlArtifactMaintenance({ store: htmlArtifactStore,
  roots: htmlArtifactRoots, maintenance: updateMaintenance });
// Direct-parent IPC only. Live calls can inspect/plan. Even the standalone CLI
// cannot authorize snapshot deletion without native exclusion; no such provider
// is installed. It can explicitly recover proven-dead locks / unpublished temps.
if (process.send) process.on('message', async message => {
  if (message?.type !== 'html-artifact-maintenance' || !Number.isSafeInteger(message.id)) return;
  const result = await htmlArtifactMaintenance.run({ action: message.action });
  process.send?.({ type: 'html-artifact-maintenance', id: message.id, ...result });
});
const server = http.createServer(createHttpListener((req,res) => {
  if (updateMaintenance.locked() && req.method !== 'GET' && req.method !== 'HEAD') {
    const denied = auth.denyRequest(req);
    if(denied)return json(res,denied.code,{ok:false,error:denied.error});
    res.writeHead(503, {'Content-Type':'application/json'});
    res.end(JSON.stringify({ok:false,code:'app_update_maintenance',error:'正在准备应用更新，请稍后重试。'}));
    return;
  }
  updateMaintenance.track(req,res);
  return route(req, res);
}, { onError: sendProjectStorageError }));

// This installation channel belongs to the directly spawned Electron backend.
if (desktopEnvironment && process.send) process.on('message', async message => {
  if (message?.type !== 'environment-install' || !Number.isSafeInteger(message.id)) return;
  let result = { ok: false, code: 'install-unavailable', error: '安装服务暂不可用，请重试。' };
  try {
    if (!runtime.isShuttingDown() && !updateMaintenance.locked()) {
      if (message.action === 'approve') result = environmentInstall.approveDesktop(message);
      if (message.action === 'start') result = await environmentInstall.startDesktop(message);
      if (message.action === 'set-pi-path') result = await environmentRoutes.setPiPath(message.path);
    }
  } catch { /* Reply with the fixed failure projection. */ }
  if (process.connected) process.send({ type: 'environment-install-result', id: message.id, result }, () => {});
});
// Only the Electron parent owns this channel. No token, path or command payload.
if (process.send) process.on('message', async message => {
  if (!message || message.type !== 'app-update' || !Number.isSafeInteger(message.id)) return;
  const owner = message.id < 0 ? 'storage' : 'update';
  let result={ok:false,code:'invalid_action'};
  try {
    if (!runtime.isShuttingDown()) {
      if(message.action==='inspect') result=updateMaintenance.inspect(owner);
      if(message.action==='prepare') result=await updateMaintenance.prepare(owner);
      if(message.action==='release') result=await updateMaintenance.release(owner);
    }
    if(message.action==='shutdown' && updateMaintenance.owns(owner) && !runtime.isShuttingDown()) {
      process.send?.({type:'app-update',id:message.id,ok:true});
      await shutdown();return;
    }
  } catch {result={ok:false,code:'cleanup_pending'};}
  process.send?.({type:'app-update',id:message.id,...result});
});

// 工作区外文件的授权通道。和 environment-install 一样只属于直接拉起本后端的
// Electron 父进程：HTTP 渲染进程没有 create/revoke-any 入口。主进程在原生
// 对话框里取得用户确认后才发 `create`；路径的规范化与敏感目录判断仍在后端。
if (desktopEnvironment && externalGrants && process.send) process.on('message', async message => {
  if (message?.type !== 'files-grant' || !Number.isSafeInteger(message.id)) return;
  let result = { ok: false, code: 'invalid_request' };
  try {
    if (message.action === 'restore') {
      /* 长期授权的持久化属于 Electron 主进程的既有系统设置设施。后端重启后
       * 只接收主进程保存的记录，并逐条重新校验；HTTP 侧没有这个入口。 */
      result = externalGrants.restore(message.grants);
    } else {
      const conversationId = message.conversationId === null || message.conversationId === undefined
        ? undefined
        : (typeof message.conversationId === 'string' ? message.conversationId : undefined);
      const scope = await workspaceScopeForConversation(conversationId);
      if (message.action === 'inspect') {
        result = externalGrants.inspect({ rawPath: message.path, scopeKind: message.scopeKind, scope });
      } else if (message.action === 'create') {
        result = externalGrants.create({
          approval: message.approval,
          scopeKind: message.scopeKind,
          persistent: message.persistent === true,
          scope,
        });
      } else if (message.action === 'list') {
        result = externalGrants.list(scope);
      } else if (message.action === 'revoke') {
        result = externalGrants.revoke({ id: message.grantId, scope });
      }
    }
  } catch (error) {
    result = projectExternalGrantError(error);
  }
  if (process.connected) process.send({ type: 'files-grant-result', id: message.id, result }, () => {});
});

/* P2：供应商凭据私有通道。只有 Electron main（直属父进程）能走到这里；
 * 帧校验、epoch、flow/nonce 绑定全部在桥内完成。应答只含固定字段，
 * 永不回显输入值；id 只用于父子配对。 */
if (process.send) process.on('message', async message => {
  if (!message || message.type !== 'provider-credential' || !Number.isSafeInteger(message.id)) return;
  const { id, ...frame } = message; // 关联 id 不属于冻结合同帧
  let result = { ok: false, code: 'invalid_request' };
  try { result = await providerCredentialBridge.handle(frame); }
  catch { result = { ok: false, code: 'invalid_request' }; }
  process.send?.({ type: 'provider-credential', id, ...result });
});

// ---------- 生命周期 ----------

// The Windows desktop asks for cleanup over its private parent pipe before
// its existing identity-checked tree teardown. A concurrent signal shares the
// same per-owner stop requests; neither path assumes an ACK proves OS cleanup.
let pendingQuit = null, finalizing = false;
function prepareToolShutdown() {
  if (pendingQuit) return pendingQuit;
  runtime.setShuttingDown(true);
  async function cancel(action) {
    try { if (await action() === true) return; } catch { /* unconfirmed */ }
    console.warn('Pi 工具停止未获确认，外部命令可能仍在运行。');
  }
  pendingQuit = {
    classic: cancel(() => rpc.prepareShutdown(Boolean(piActivity.busy()) || rpc.updateBusy())),
    sessions: cancel(() => runtimeRegistry.prepareShutdown()),
  };
  return pendingQuit;
}

if (process.send) process.on('message', async message => {
  if (message?.type !== 'environment-cleanup-on-quit') return;
  const { classic, sessions } = prepareToolShutdown();
  await Promise.all([environmentInstall.dispose(), classic, sessions]);
  if (process.connected) process.send({ type: 'environment-cleanup-complete' }, () => {});
});

async function shutdown() {
  if (finalizing || (!pendingQuit && runtime.isShuttingDown())) return;
  finalizing = true;
  const { classic, sessions } = prepareToolShutdown();
  // Don't leave Classic running while unrelated owners drain.
  const classicCleanup = classic.then(() => rpc.stop()).catch(() => false);
  await sessions;
  await nativeConversations.dispose();
  await nativeSubagents.dispose();
  await primaryNativeParent.dispose();
  nativeWorkspaceRef.dispose();
  await htmlReconciler.dispose();
  await htmlRenderBridge.dispose();
  htmlPreviewClient.dispose();
  /* Await cancellation and the job's staging cleanup before closing the process. */
  await environmentInstall.dispose();
  await terminal.dispose();
  marketNetwork?.dispose();
  providerAuth.dispose();
  try { sessionTitles.dispose(); promptModelSdk.dispose(); } catch { /* 独立 worker 收尾失败不挡住退出 */ }
  providerCredentialBridge.dispose();
  void providerCredentials.dispose();
  clearInterval(runtimeHealthTimer);
  await sessionChanges.dispose();
  await primaryToolGuard.dispose();
  try { await candidateRuns.dispose(); } catch { /* pending cleanup remains fail-closed */ }
  try { await runtimeRegistry.dispose(); } catch { console.warn('会话清理未获确认，外部命令可能仍在运行。'); }
  worktrees.dispose();
  /* 有计划在跑就先收尾：abort 当前 Agent，并把 running 的 task 标成 interrupted
   * 再落盘。不这么做的话它们会以 running 留在盘上，下次启动才被恢复 ——
   * 中间那段时间界面会显示一个永远不会动的「运行中」。 */
  try {
    scheduler.shutdown();
  } catch {
    /* 收尾失败不能挡住退出 */
  }
  /* P9：正在跑的独立验证也要收口。它和上面那条是同一个理由 ——
   * 进程一走，那条「正在验证…」就永远不会有下文了，留在盘上就是撒谎。
   * 这里是**同步**做法（SIGINT 里没有第二次机会），能顺带记下真实耗时。 */
  try {
    verifier.shutdown();
  } catch {
    /* 同上：收尾失败不能挡住退出 */
  }
  sse.closeAll();
  if (await classicCleanup === false) console.warn('Pi 进程树清理未获确认。');
  try { await managedProcesses.dispose(); } catch { /* Pipe EOF / Job close is also an exit cleanup boundary. */ }
  try { await mcpDiagnose.dispose(); } catch { /* 诊断进程树收尾失败不挡住退出 */ }
  await closeNativeFiles();
  try { logging.dispose(); } catch { /* 日志收尾不能挡住退出 */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

/* 双击启动时自动打开浏览器（PI_GUI_OPEN=1 或 --open）。
 * 打包成 exe 后默认就开 —— 它本来就是给双击用的。
 * 注意 Windows 的 start 是 cmd 内建命令，必须经 cmd /c 调用。 */
const AUTO_OPEN =
  process.env.PI_GUI_OPEN === '1' ||
  process.argv.includes('--open') ||
  (isSea() && process.env.PI_GUI_OPEN !== '0');

function openBrowser(url) {
  const [bin, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(bin, args, { stdio: 'ignore', detached: true }).unref();
  } catch {
    /* 打不开就算了，控制台里印了地址 */
  }
}

// 端口被占用：多半是已经开着一个，直接把浏览器指过去，别报一堆错吓人
server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    runtime.setShuttingDown(true);
    rpc.stop();
    const owner = await probeOccupiedPort(PORT);
    if (owner === 'pi-gui') {
      console.log(`端口 ${PORT} 上已有 Pi GUI。直接使用 http://127.0.0.1:${PORT}`);
      if (AUTO_OPEN) openBrowser(`http://127.0.0.1:${PORT}`);
      setTimeout(() => process.exit(0), 400);
      return;
    }
    logging.log('app', 'electron.backend_start_failed', { phase: 'port_in_use', code: 'EADDRINUSE' });
    logging.dispose();
    console.error(`端口 ${PORT} 已被其他程序占用。请关闭占用程序，或设置 PORT 使用其他端口。`);
    process.exit(1);
    return;
  }
  console.error('\n  启动失败：' + err.message + '\n');
  process.exit(1);
});

worktrees.monitor();
worktrees.validateCurrent().then(() => rpc.start(), () => { runtime.setCurrentCwd(null); rpc.start(); });
/* Windows 终端拆卸的身份探测走 PowerShell；它的冷启动在干净 runner 上会
 * 超过 2.5s 抓取预算（CI 实测连续两次超时、终端停在 closing）。启动时
 * 预热一次探针路径，失败静默 —— 探测语义不变，只是让它来得及成功。 */
try { require('./lib/process-identity.cjs').warmIdentityProbeCache(); } catch { /* 预热失败不影响任何判定 */ }
/* 显式绑定回环地址。
 *
 * 不要依赖 Node 的默认行为，也不要写 '0.0.0.0' —— 这个服务能驱动 pi 执行
 * 任意命令，一旦暴露到局域网就是一台无认证的远程 shell。
 * 日志里也只用 127.0.0.1，不给任何「可以从别的机器访问」的暗示。 */
server.listen(PORT, '127.0.0.1', () => {
  const currentCwd = runtime.getCurrentCwd();
  console.log('');
  console.log('  Pi GUI 已启动');
  console.log(`  → http://127.0.0.1:${PORT}`);
  console.log(`  → 数据目录: ${DATA_DIR}`);
  console.log(`  → 工作目录: ${currentCwd || '（未选择 —— 在界面里「添加文件夹」）'}`);
  if (currentCwd) console.log(`  → pi 子进程参数数量: ${rpc.getState().argCount}`);
  if (currentCwd) {
    // 配置读不出来不是致命问题（会退回默认值），但启动日志里得看得见，
    // 否则用户只会觉得「我设的模型怎么没生效」。
    void projectConfig.readAsync({ cwd: currentCwd }).then(cfg => {
      if (runtime.isShuttingDown() || runtime.getCurrentCwd() !== currentCwd) return;
      const bits = [];
      if (cfg.config && cfg.config.model) bits.push(`模型偏好 ${cfg.config.model.provider}/${cfg.config.model.id}`);
      if (cfg.config && cfg.config.thinking) bits.push(`思考 ${cfg.config.thinking}`);
      if (cfg.config && cfg.config.instructions.trim()) bits.push(`项目指令 ${cfg.config.instructions.length} 字`);
      console.log(`  → 项目配置: ${bits.length ? bits.join('，') : '（未设置）'}  [${cfg.path}]`);
      for (const w of cfg.warnings) console.log(`  ! ${w}`);
    });

    /* 扩展能力摘要。
     *
     * Skills 这段是异步的 —— 「哪些真的被 pi 加载了」要问 pi（RPC get_commands），
     * 不能靠数文件。所以它会在下面那几行之后才打印出来。
     * 项目未被信任时必须显式说出来，否则用户只会觉得「我明明放了 skill 怎么没生效」。 */
    skills
      .readIndex()
      .then((idx) => {
        const loaded = idx.skills.filter((s) => s.state === 'enabled').length;
        console.log(
          `  → Skills: 发现 ${idx.skills.length} 个，pi 已加载 ${idx.piReachable ? loaded : '？（pi 未应答）'}  [${idx.agentDir}]`,
        );
        for (const r of idx.roots) {
          if (r.scope === 'project' && r.exists) {
            console.log(`      ${r.blockedByTrust ? '（未加载：项目未被信任）' : ''} ${r.dir}`);
          }
        }
        if (idx.trust.requiresTrust && !idx.trust.trusted) {
          console.log('  ! 项目未被信任：pi 在非交互模式下不加载项目级 Skills / Extensions');
        }
      })
      .catch(() => {
        /* 摘要打不出来不影响服务 */
      });

    const mcpReport = mcp.readReport();
    console.log(
      `  → MCP: ${mcpReport.supported === false ? 'pi 无原生 MCP 支持' : mcpReport.supported === true ? '检测到 MCP 相关模块（Pi GUI 尚未适配）' : '无法检测'}${mcpReport.piVersion ? `  [pi ${mcpReport.piVersion}]` : ''}`,
    );

    /* Planner / Agent 编排。必须说清「这是 Pi GUI 自己的编排，不是 pi 的能力」——
     * pi 0.87.0 没有原生 sub-agent / plan mode。 */
    const agentList = agentRegistry.list();
    const okAgents = agentList.filter((a) => a.available);
    console.log(
      `  → Agent: ${okAgents.length ? okAgents.map((a) => `${a.id} ${a.version || '?'}`).join(' / ') : '本机没有可用的 Agent'}${agentList.length > okAgents.length ? `（不可用：${agentList.filter((a) => !a.available).map((a) => a.id).join(' ')}）` : ''}`
    );
    console.log(`  → Planner: Pi GUI 自己的编排层（pi 没有原生 sub-agent / plan mode）`);
    if (planRecovery.recovered > 0) {
      console.log(`  ! 计划恢复：${planRecovery.recovered} 个计划上次被中断，已标成 interrupted（可重试）`);
    }
  }
  console.log(
    auth.isDevMode
      ? '  → 访问控制: 开发模式（未配置令牌，仅校验请求来源；仅供本机开发使用）'
      : '  → 访问控制: 令牌校验已启用（由桌面端注入，浏览器直连会被拒）'
  );
  console.log('');
  if (AUTO_OPEN) openBrowser(`http://127.0.0.1:${PORT}`);
});
