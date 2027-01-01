# 架构

## Generative UI

html_widget 复用 HTML Artifact 的不可变源码与原生结果归属，新增独立于源码的有界业务状态 CAS；新 writer 经 lib/secure-files。生成页面只通过所属 viewer 的窄消息桥读写状态与提交结构化输入；发送仍走现有 Runtime/Classic 的原生 prompt/followUp 队列。右栏借用同一 iframe 和现有 Surface 所有者，不另建会话、消息或面板系统。详细所有权、版本/schema、错误调试与失败恢复见 [Generative UI](generative-ui.md)。

## 模型目录预览与会话确认

草稿的 `GET /api/project-config/model-options` 复用 `createProjectConfigScope` 的 captured conversation/workspace/epoch/owner 校验，并在异步读取结束后再次验证。`draft-model-options.js` 仅提供本地 Pi 公共 SDK 的可用目录和默认偏好，缓存绑定 launch identity 与配置/认证/设置文件指纹；不启动 Pi、不创建原生会话、不持有当前模型或可用思考等级事实。目录由既有 `provider-auth-sdk` 私有 worker 白名单投影，凭据与原始 SDK 对象不跨 worker 边界。

没有显式默认配置时，目录 worker 复用同一 `ModelRuntime`，通过 Pi 公开 `createAgentSession`、内存 settings/session、固定空资源加载器及空工具解析隐式默认身份，随后 dispose；不复制 Pi 的默认模型表、不导入私有 resolver、不执行 prompt 或扩展。新增内存解析阶段不写会话文件、不启动进程；既有认证可用性读取仍保留 SDK 的临时文件锁语义。captured 项目的 `.pi/settings.json` 与全局设置合并，逐模型 thinking 优先于全局 thinking。展示偏好与写入 override 分离：只有用户主动选择或显式环境/项目偏好可请求写入，普通默认预览不覆盖 Pi 的实际初始选择；首发必须再经对应原生会话确认。

`public/runtime-models.js` 继续按完整 owner 隔离当前模型与思考等级：同作用域读取合并，写入串行并等待原生命令响应，随后并行 `get_state` / `get_available_thinking_levels`。普通切换复用有效目录，配置/认证/重载事件失效目录；迟到结果不得覆盖新 owner 或用户意图，未确认写入保持保护。草稿可以先显示偏好，首发前仍经相同 Runtime 的权威回读与必要设置确认。界面动画只消费现有真实执行状态，详见会话与动效文档。

本文负责系统结构、模块职责与状态归属。开发规则见 [AGENTS.md](../AGENTS.md)，
代码审查见 [REVIEW.md](../REVIEW.md)，按任务选择文档见 [文档导航](README.md)。
文中的阶段记录须结合当前代码阅读，不替代测试执行政策或正式发布流程。

## CI 调度与验收证据

`package.json` 持有完整测试链。`scripts/test-group-plan.mjs` 递归展开生命周期，按环境依赖和历史耗时分配不可拆的命令批次。`scripts/run-test-group.mjs` 校验计划、输出矩阵，再在各自 Windows VM 的独立 checkout、用户目录 TEMP 和端口段内串行执行。打包使用另一台 VM，在计划通过后并行运行。调度规则和权重更新见[测试规范](testing.md#ci-负载均衡维护)。

`scripts/ci-results.mjs` 持久化每组进度和有序计划摘要。`scripts/summarize-ci-results.mjs` 从同一 checkout 重建计划，单独重跑时向 Actions 核对每个分片实际执行的尝试。`CI gate` 同时要求证据完整、计划成功、测试矩阵成功和 Electron 构建验证成功。发布仍由 `scripts/verify-ci-proof.mjs` 独立验证精确提交的 main push 和最终 gate，详见[发布流程](releasing.md)。

## T1 只读 Specs

`server/specs.js` 只发现当前项目的根 `SPEC.md` 与 `specs/` 下 Markdown，返回不透明文档 ID；
正文请求重新发现并按 ID 定位，所有读取继续经过 `lib/safe-path.js` 的 lexical/realpath 边界。
经典项目使用 runtime cwd/generation，并行会话复用 Changes 的 conversation scope，由后端解析
登记的 `workspace.cwd`。`public/specs-panel.js` 复用右栏 surface、Markdown 渲染器和现有工作区
generation 防护；无缓存、无文件监听、无项目写入。见 [specs.md](specs.md)。

## T2-A Split Workbench

`public/ui/split-workbench.js` 是右栏内的可选布局容器：上方挂载 Specs，
下方挂载 Changes。布局容器只保存有界比例和窄高回退状态；两个业务模块通过
`mountSpecsPanel()` / `mountChangesPanel()` 复用原有渲染、状态、请求与安全校验，
不复制文档索引或 Git 事实源。`openSecondarySurface()` 仍保留单实例 API，但将所有
disposer 改为集合，使一个工作台可以可靠释放两个子面板。高度不足时容器切换为
Specs / Changes 单面板页签，不压缩聊天区。见 [specs.md](specs.md) 与
[工作区与生命周期](work-surfaces.md)。

## T2-B Browser + Changes

同一分屏容器通过有界 Browser adapter 挂载 `createBrowserSurface()` 的原有节点。
经典 Browser 与 Runtime Browser 各自保留原控制器，独占/分屏切换不重新创建页面；
真正关闭仍走原有销毁或 Runtime owner 的 detach/dispose 路径。
`right-pane.js` 仍是 viewport 测量和遮挡的唯一 owner，观察实际 viewport 而非整个右栏，
合并弹窗、隐藏页签与拖动遮挡；重新显示先上报新 bounds，再解除遮挡。
主进程 `browser-view.cjs` 将 CSS 坐标按主窗口 zoom 转为 DIP、继续 clamp，并在有效
bounds 设置之后才 attach。partition、导航策略、Agent bridge 与 owner 验证不变。

## P32.2 Worktree 生命周期

`lib/git-worktree.js` 复用有界 Git runner，提供 canonical repository/inventory/commit/ref 查询。
`server/worktrees.js` 持有 GUI manifest、目录/epoch 所有权、确认 nonce、健康检测和保守移除；
组合根把项目 activation、generation、Stop/Planner/Process 清理闸门注入该模块。
`public/worktrees.js` 从项目三点菜单打开原生弹窗，复用项目切换和菜单/焦点基础设施。
本阶段仍只有一个 Pi child / bridge，不启用并行 session。见 [worktrees.md](worktrees.md)。

## P29 内置浏览器 Agent Control

`electron/browser-view.cjs` 保持 WebContentsView / 独立 session / 导航 / bounds 的唯一宿主。
`browser-agent-policy.cjs` 是闭集纯策略；`browser-agent.cjs` 唯一执行 CDP、维护文档 refs 与有界
console/network，`browser-agent-bridge.cjs` 提供专用随机端口 capability 和 run/abort 世代。
`browser-agent-host.cjs` 装配 IPC 与安全状态投影，main 只启动和收尾。
`server/gui-browser-launch.js` 检视同一 Pi 启动身份的官方入口，通过私有 launch 参数加载
`extensions/pi-gui-browser/index.js`；Extension 只注册工具与转发请求，不持有 CDP。
主 GUI token 和桥管理 token 不继承给 Pi，工具 token 不进入 renderer/诊断。
`public/gui-browser-activity.js` 与 `gui-browser-capabilities.js` 独立于外部 Browser Use。
Extension Registry 只通过通用 extraReport 注入组合根的补充能力事实，扫描和加载判断不特化。
所有 actions 默认关闭、loopback-only、串行执行，跨 browser/document/Pi run 的陈旧结果丢弃。
见 [agent-browser.md](agent-browser.md)。

## P28 自动模型备用

项目配置 v2 增加默认关闭的有序 fallback，旧 v1 读取不写盘。
`public/model-fallback.js` / `lib/model-fallback.js` 提供共享纯分类、策略和安全记录；
`server/model-generation.js` 在 SSE 前管理普通 prompt 归属与错误安全投影。
`public/fallback.js` 是单请求协调器，复用 `rpc.js` 串行模型切换与 Pi state/levels 回读，
不伪造当前模型。未输出且可靠的生成故障才可重放，用户操作及 generation 变化失效。
Auth、Quota、Planner 与能力目录保持原职责。详见 [model-fallback.md](model-fallback.md)。

## 统一模型能力与能力感知 UI

模型能力以白名单 `capability` 描述附在既有模型对象上，保留 legacy 字段。
`public/model-capabilities.js` 为前后端共享纯逻辑，后端通过
`lib/model-capabilities.js` 使用；现有 `publicModel/sanitizeModelEvent` 是运行时安全出口，
`server.js` 注入用户配置，不把 capability 放入 RPC 桥接或 Auth/Quota 状态。
逐字段优先级为 Pi runtime → 用户显式配置 → Provider metadata；缺失保持 null，
同 providerId + modelId 才能补充。模型选择器展示纯投影，Composer 的思考候选仍
只来自 Pi RPC，图片入口与发送仅在明确 false 时限制。详见
[model-capabilities.md](model-capabilities.md)。

## P25 供应商与认证

聊天仍由 `rpc-bridge` 通过 stdio 驱动；认证另走同一 launch identity 的 Pi
**公开 ModelRuntime SDK**。`provider-auth-sdk` 在私有 worker 中读取认证元数据并
调用原生 OAuth，`provider-auth` 管理用户级单航班流程与聊天同步；
认证交互由 `public/provider-management/oauth-login.js` 和账户对话框渲染，`public/provider-auth.js` 仅校验授权 URL。OAuth token、SDK Credential 和旧 Key 原值不从
worker 投影给页面，模型仍由聊天 RPC 回读。

合格桌面的供应商表单经受认证的 `credential-stage` 路由向私有 worker 暂存本次新值。
内存暂存、网络使用和原生保存各自核验。Electron 持有桌面资格与原生权限修复确认。
[认证模块地图](provider-auth.md#凭据边界与聊天同步) · [安全条件](security.md#p25-原生认证边界) · [接口合同](provider-management-frontend-contract.md)

Windows 存储资格和权限修复由 `server/provider-config-store.js`、`server/provider-storage-acl.js` 与 Electron 原生确认协作。
参见[权限修复守卫](security.md#windows-凭据权限的确认修复)与[保存前复核](security.md#p25-原生认证边界)。

供应商对话框先呈现已有快照，后台单飞获取桌面 status，只更新凭据区域；管理快照请求也
复用在飞读取，不在窗口重新获焦时全量刷新。发现模式来自后端真实 transport 的四个原生
hook 接线，独立于首次握手与存储资格；模式声明不替代每次发现/测试的私有授权。
认证生命周期独立于项目与 Composer，身份改变会取消旧流程。详见
[provider-auth.md](provider-auth.md)。

## P23 长期兼容与升级安全

四个模块，都不新增事实源：

- `server/pi-compat-matrix.js` —— **小型、明确、可核对**的 metadata：已验证的 Pi 版本、
  关键 Extension release、Native MCP 契约、已知上游差异。纯数据 + 纯查询，
  不联网、不读文件、不 spawn。它只回答「这个版本我们核过没有」，**不作能力判据**。
- `server/pi-probes.js` —— probe registry（14 条）。source probe 只 `readFileSync`
  pi 包的已知相对路径并限长；runtime probe 只读 `pi-compat` 的能力三值与
  `mcp-native` 的摘要。缓存绑定 `(launch identity, 包目录)`，bridge 生命周期一变就 reset。
- `server/pi-version.js` 多了一个维度：`verifiedAgainst` / `verification`
  （矩阵由调用方注入，模块本身不认识矩阵）。
- `public/schema-drift.js` —— 渲染进程侧的漂移环：只记来源 + 字段名（我们代码里的字面量）
  + `typeof`，随 bridge 重启清空，进「日志与诊断」的故障排查详情。

`server/pi-compat.js` 新增 `observeUnknownField/Enum`（`category: 'schema'`，
**连对象键名都不记**），`server/mcp-native.js` 多一个可选的 `onDrift` 出口。
`server/diagnostics.js` 多了 probe / 矩阵 / Native MCP / Extension 版本四块
（全部惰性、全部可选注入）。流程见 [upgrade-playbook.md](upgrade-playbook.md)。

## P22 Capability 投影层

`public/capability-model.js` 是**纯函数**投影层：把三条已经带出处的证据
（Extension Registry、各 feature 的 generation/bridgeRun 范围运行观察、
P20.5 built-in 与 P20.6 原生状态）折成一张统一状态表。
它不 import `state.js`、不碰 DOM、不缓存任何东西 —— 缓存就是会过期的第二份真相。
`public/ui/capability-setup.js` 是唯一一套 setup 布局，也是全仓库唯一的
「安装后重启 Pi」实现（`confirmModal` → `ownsWorkspace(generation)` → `restartBackend()`）。
P36 移除了独立的 `capability-view.js`；之后 `extensions.js` 的 Extensions / Skills / MCP
三个标签又拆成三个独立入口（`public/extensions/`、`public/skills/`、`public/mcp-settings.js`，
见 [agent-capabilities.md](agent-capabilities.md)）。能力投影继续服务扩展页：已安装的已知能力
在自己的包详情里渲染 setup，未安装时由插件市场负责安装；Approval 的协议证据在安全文档中，
不再单独渲染报告。`server/extension-registry.js` **一个字节都没为 P22 改**：它继续 generic。
详见 [Capability UX](capability-ux.md)。

## P16 Web adapter

`public/web-activity.js` 在现有 ToolEntry → tool-view 边界做纯语义投影，
实时与历史共用，实例 identity/并发/取消仍由现有 Timeline 管理。
`web-capabilities.js` 独立维护 generation/bridge run 范围的实际调用证据，
`web-access.js` 将事件观察、只读 discovery 与 Extensions 设置区连接。
不修改通用 Registry，不发搜索请求，不接触供应商 credential。
Electron 的 `openWebUrl` 是独立 http/https IPC；Release 外链白名单不变。
参见 [Web Access 数据流与限制](web-access.md)。

面向维护者。这份文档回答「系统是怎么组成的、状态放在哪、为什么这么切」。
用户视角的功能说明在 [README](../README.md)，安全边界在 [security.md](security.md)。

## 原会话编辑与 HTML 资源读取

消息编辑继续由 `server/message-edit.js` 独占事务事实源：稳定 native 目标、幂等 requestId、
导航/接受证据与恢复锁集中持有；Registry 只核验 owner/workspace 并投影互斥状态。
Pi 1.8 `_recordSelection()` 新增的非消息元数据链可连接到目标父节点，但不能跨越旧条目或
其它消息认领接受。无法确认时不重发 prompt；有界恢复失败必须经宿主确认隔离后才收口，
Runtime 复用整树清理与 lease 屏障，Classic 复用维护暂停与精确 session 文件恢复，
不修改原生历史文件。前端仅持有恢复句柄/失败草稿，不成为历史事实源。

HTML 查看器的资源归属来自 `html-artifact-http` 的 authority 与原生分支引用，不来自
页面传入的 artifact id。历史展示在两阶段 owner/nativeSessionId 绑定期间暂缓读取，
身份或 branchEpoch 改变即卸载旧 viewer、取消请求并按新作用域重建；同分支严格前向追加
可继续授权既有引用。存储忙/未落盘与永久缺失分别处理，诊断只记阶段/错误码，完整性、
CSP、iframe sandbox 与 Electron frame 注册边界保持不变。行为细节见
[历史消息编辑与重新生成](conversation-ui.md#历史消息编辑与重新生成)。

## 一、进程与信任边界

| 所有者 | 能力与责任 |
| --- | --- |
| Electron 主进程 | 启动直属后端，生成应用令牌，按目标注入请求头。核验 IPC 来源，管理窗口、原生 Browser、系统网络、权限修复与安装更新。通过 preload 仅暴露对应能力。 |
| Renderer | 原生 ESM 表单、状态投影与交互。路径按用途最小展示。合格桌面的受控表单可短暂持有本次新 Key，既有凭据不回填。页面不裁定后端或原生权限。 |
| Node 后端 | 对本地 HTTP / SSE 按入口校验 Host、Origin 和应用认证。持有资源身份、执行与文件写入守卫、Pi 启动身份及私有 worker 生命周期。 |
| Pi 与受控适配器 | 公开 RPC、SDK、扩展和 CLI 各自遵守功能合同。凭据、标题等 worker 只向调用方投影允许的结果。 |

浏览器、远程或复用后端的能力按资格降级。涉及多个进程时沿实际调用链分别检查[安全边界](security.md)，不能把 UI 状态当作操作授权。

## 二、pi RPC bridge（`server/rpc-bridge.js`）

聊天桥接只把 pi 当子进程按官方 RPC 协议对话（`pi --mode rpc`）。
认证、目录解析和标题服务可在受控 worker 使用同一启动身份的公开 SDK。禁止导入上游私有模块或让 HTTP 指定加载路径。缺少能力时按对应功能降级。
维护 CLI、扩展及会话文件的适用范围见 [Pi 兼容边界](pi-compatibility.md#一边界在哪)。

几个必须守住的点：

- **stdout 只按 LF 切分**。pi 的 JSONL 协议一条一行，用 readline 之类的
  会把 `\r\n` 或超长行处理成别的东西。
- **诊断输出走 stderr**，不污染 stdout 的 JSONL。
- **令牌从 pi 的环境里摘掉**。pi 自带 bash 工具，环境变量对它（以及它跑的
  任何命令）都是可读的；令牌一旦进工具输出就会随对话进模型上下文。
- **`request()` 是请求/应答配对**（按 id）。它**永不 reject**，失败一律回 null ——
  调用方要的是「拿不到就降级」，而不是让一个读接口抛 500。
  超时、子进程退出、重启时统一 `settleAllPending(null)`，不让调用方干等超时。
  数字 ID 的后端应答（含启动就绪确认）只在后端消费，不广播给 Renderer。
- **停止是一座屏障**（`abortAndWait()`）。`abort` 的官方契约是「中止当前操作
  **并等会话变成空闲之后**才应答」，所以「写进 stdin」不等于停了 —— 这中间那段
  窗口正是「新消息被当成 steer 排进旧 run」的入口。屏障立起来之后
  `prompt` / `steer` / `follow_up` / `compact` 一律拒绝（稳定错误 `stop_in_progress`），
  **写不到 pi 的 stdin**：前端 disabled、双击、旧 tab、手工 HTTP 都绕不过它。
  顺序固定：browser 取消确认（P29）→ `clear_queue` → `abort` → 等权威应答。
  `clear_queue` 必须在 abort **之前**：官方文档明确说 abort 会把**还留在队列里**的
  steering / follow-up 继续跑完（不先清队列 = 旧队列把 agent 重新拉起来）。
  解除依据为本次 `abort` 的成功应答、`agent_settled` 后原生空闲读回，或旧进程退出与换代。
  Runtime 手动压缩已确认启动时，还可凭 `abort` 写出后发起的同一停止代际、同一原生会话空闲读回解除。
  空闲读回要求 `get_state` 成功，且 `isStreaming === false`、`isCompacting === false`、
  `pendingMessageCount === 0` 同时成立。超时只触发核对，缺少证据时继续阻止发送。
  重复点 Stop 复用同一个 Promise，不会写出第二条 clear_queue / abort。
- **没有项目就不启动 pi**。pi 的 cwd 只能在启动时确定；随便挑一个目录当 cwd
  会凭空造出一批会话文件，还会把那个目录的历史会话显示给用户。

### 启动参数：哪些能传，哪些不能

这是实测出来的硬约束（pi 源码 `dist/main.js` 的 `hasRuntimeErrors` 分支）：

> **非交互模式（含 `--mode rpc`）下，任何 error 级启动诊断都会 `process.exit(1)`。**

| 参数 | 后果 |
|---|---|
| `--provider <不存在>` | **exit 1** |
| `--model <provider>/<id>` 整体不存在 | **exit 1** |
| `--provider <有效> --model <不存在>` | 只 warning，不退出 |
| `--thinking <非法值>` | 只 warning，不退出 |

所以**项目配置里的模型绝不能当启动参数传**：引用一过期，pi 就退出 → 桥接每
`RESTART_DELAY_MS`（1200ms）重启一次 → 项目彻底打不开。模型改成
「pi 起来后用 `get_available_models` 核对 + `set_model` 落地」——
那条路失败只回 `{success:false}`，不退出、不动当前模型。

思考档位与项目指令走启动参数是安全的（前者只 warning，后者见
[project-config.md](project-config.md)）。

## 三、HTTP + SSE

- **路由表顺序即语义**（`server/router.js`）。几处「必须排在前面」的注释都是
  踩过的坑，典型的是 `/api/providers/models` 必须排在 `/api/providers` 前缀匹配
  之前，否则会被当成「保存一个叫 models 的供应商」，而且前端拿不到任何报错。
- **`/api/project-config` 刻意不挂在 `/api/projects/` 前缀下** —— 那个前缀匹配会
  把它吃掉，症状是静默的（GET 返回项目列表、PUT 落进 405）。
- **项目设置的并发保存**。Classic 和普通会话的 GET 都返回 `revision`。PUT 必须用同一目标打开时的值作为 `expectedRevision`。它用于比较文件和目标身份，不能代替会话授权，也与配置格式字段 `version` 无关。文件版本不匹配时返回 `409 project_config_changed`，前端保留草稿，交由用户[核对最新设置](project-config.md#保存时遇到提示怎么办)。
- Classic 单独重建缺失的启动指令文件时，原生文件事务同时核对 `.pi-gui/config.json` 的打开版本和目标仍然缺失。普通保存分两步写配置和同步指令。若配置已写入但指令同步失败，标记为等待应用，不自动重启 Pi。
- **SSE 事件总线**（`server/sse.js`）：`clients` / `backlog`（800 条）/
  `_seq`（单调序号）/ 25s ping。断线重连靠 `_seq` 去重，并按 `bridgeRun`
  过滤掉旧 pi 的事件。
- 选 SSE 而不是 WebSocket：只需要服务端单向推，SSE 在 HTTP 上就能跑，
  不用引入协议升级、心跳和重连状态机。

## 四、项目生命周期与状态防护

前端有两个「代次」概念，**它们是两件不同的事，不要混**：

| 名字 | 表示什么 | 防的是 |
|---|---|---|
| `workspaceGeneration` | 前端最后一次**项目选择** | 旧项目的 HTTP 结果更新到新项目的 UI 上 |
| `bridgeRun` | 后端每次**启动 pi** 的运行代次 | 旧 pi 的应答/事件更新到当前会话上 |

配套的几条规则：

- **项目选择按点击顺序排队**：中间未开始的跳过，最后一次生效。
- **切换期间锁定输入**；新 pi 的 `get_state` 与 `get_messages` 都回来后才解锁。
  同步超时会释放切换状态并给出可执行提示，而不是一直锁着。
- **RPC 命令带期望的 `bridgeRun`**，后端在写进 pi stdin 之前核对 ——
  避免旧请求抵达新进程。
- **项目配置保存带期望 cwd**，后端读请求体后核对 —— 避免旧表单写进新项目。
- **重启合并**：连续调用 `restart()` 不会重复 kill / spawn；进程退出后
  只安排一个替换进程。启动失败用 `close` 兜底（ENOENT 可能只有
  `error` + `close`，没有 `exit`），失败重启走指数退避。
- **崩溃收尾**：桥接退出时把还挂在 `running` 的工具条目收成「未完成」，
  不让界面永远转下去。

### Classic 首次加载与停止归属

`/api/status` 从 Pi 活动状态投影 `classicRunActive`。首次加载有活动任务时，页面优先读取状态、思考档位和原生历史，待 `get_messages` HTTP 请求返回后再取统计、树和模型目录，给事件流和停止操作留出连接。每页生成独立的请求前缀，读取结果同时校验工作区、桥接实例和运行代次。

`rpc.js` 的 `captureClassicBootReplay` 在首次历史读取期间收集当前助手增量及尚未写入原生历史的并行调用。`message_end` 才确认消息提交，单个 `tool_execution_end` 可能先于整批工具的结果。恢复只衔接与本页原生快照的 owner、会话及分支一致的事件，已提交结果优先。续帧先到时先恢复已验证的前缀，旧页回执与旧分支回放不能抢占当前历史。恢复工具详情时跳过变更记账和 Git 刷新。

`get_messages` 从发起起最多等 5 秒。首次恢复最多缓存 800 帧，按 SSE `data` 字符串累计最多 8,388,608 个 UTF-16 码元。读取失败、超时或已确认的当前输出超限时，按序展示可确认归属的内容并恢复实时派发。未确认的回放超限时释放缓存，继续等待本页原生历史。首个 `bridge_snapshot` 前始终校验回放归属。若先收到结算，立即展示已确认的结果，在原截止时间内允许完整历史替换。新一轮开始或用户追加输入时先展示可恢复的输出，再让旧读取失效。

Classic 停止归属需要同一轮的有效停止屏障、末条助手消息的 `aborted`、原生整树唯一的响应标识和严格的分支区间绑定。提供方响应标识仅在内存中匹配。P5 记录沿用原生条目 `finalResponseId`，增加可选 `stopOwned: true`。读取时再核对末项及原生停止原因，Classic 历史与 `get_messages` 完整区间匹配后经过 `safeMessage` 投影。旧记录按现有证据降级。

### Runtime 原生会话绑定与刷新

恢复期间捕获的发送意图可以跨越 `starting → ready` 的首次原生身份绑定。该路径要求同一 store 记录、完整运行代次、工作区和预期的 `nativeSessionId`，同时复核用户选择和写入意图。`runtime-models.js` 在已绑定的 owner 上确认模型及思考等级。新会话结算和原生历史定位分两步完成，自动子任务查询与重连刷新须等定位证据，实时任务事件仍按父会话处理。

Runtime 输入框追加携带 `steerCursor`。Registry 用 `agent_start` 序号与当前序号限定可接受范围，在准入前、异步校验后及 `beforeSend` 写入前核对活动轮次。服务端为请求生成独立 RPC ID，匹配 `steer` 回执。明确拒绝返回 `prompt_rejected`，10 秒超时、结算、停止或运行实例失效导致确认丢失时返回 `acceptance_unknown`。回显依据原生事件顺序归入本轮。

`runtime_event` 逐条按序投影。纯增量帧省去重复的 `runtime_state`，进入历史恢复需求时发出状态变化。生产视图合并同一绘制帧内的工具刷新，结构变化及终态及时刷新。正文快速更新须核实会话、记录、分支、块和裁剪边界，权威末帧按原生内容索引校正。历史恢复沿用已有窗口与原生消息回退。

`session-runtime.js` 的 `sessionLocator` 固定 normal/branch 模式与完整 owner，
按该 Runtime 的 `workspace.cwd` 调用 sessions 的严格 UUID 定位；列表和搜索继续
best-effort。未完成的枚举或读取抛出 `session_lookup_unconfirmed`，不能作为会话消失的证明。

`runtime-registry.js` 每次刷新另持有唯一 token，在 `get_state` 与 locator 等待后
核对完整 owner（含 runtime generation）、活动实例归属、非 branching 和 adapter
仍为 ready。同 generation 的较旧刷新也会失效，其成功、null 或异常均不得覆盖新证明。
当前刷新读取未确认时保留 child、slot 和 workspace lease，进入受保护的 error 状态；
新 prompt 被拒绝，adapter 工具/配置准入等待后，最终 `rpc.send` 前的同步 `beforeSend`
还须复核 lifecycle ready 且无 `sessionRefreshBlocked`。Stop 保持独立路径，
同 owner 且 adapter 仍 ready 时继续可用。后续当前证明可恢复
可用状态，显式 restart/close 仍负责原有清理；已证实的身份冲突继续走既有拒绝路径。
成功可见输出的自动标题资格最多暂存一条 owner/result，不暂存未确认 locator，
由后续当前证明兑现。状态与标题细节见 [会话](sessions.md#十八普通会话自动恢复与实例保留生命周期)。

### 异步链路审计结论（P4 阶段整理）

| 链路 | 原有风险 | 处理 |
|---|---|---|
| 项目切换 | A 的状态、历史、Git 或 Skills 晚于 B 返回 | generation 与请求序号 |
| 模型恢复 | A 的配置或模型列表在 B ready 后触发 `set_model` | generation、bridgeRun、cwd 三重核对 |
| pi restart | 连续调用重复 kill 或 spawn | 合并正在执行的重启；退出后只安排一个替换进程 |
| pi 启动失败 | ENOENT 可能只有 `error` + `close`，没有 `exit` | `close` 兜底收尾；失败重启指数退避 |
| RPC request | 子进程退出或重启后 pending 等到超时 | 立即 settle 并清理计时器；stdin 异步写错误也 settle |
| SSE | 重连会补发 backlog | `_seq` 去重，并按 bridgeRun 过滤旧 pi 事件 |
| Tool Timeline | pi 崩溃后 running 留在界面 | bridge exit 时收成未完成；历史重建覆盖旧 DOM |
| Git status | 旧请求和新请求乱序 | generation 加单模块请求序号，保留 Git 作为权威 |
| CLI 端口占用 | 任意服务被当成 Pi GUI 打开 | 健康检查核对 app 与 protocol |
| Remote Quota | 快速切 Provider 时旧请求晚于新请求返回 | S.quotaEpoch 与 Provider 校验，丢弃迟到响应 |
| 应用关闭 | `closeAll()` 没显式清除 SSE ping | 逐连接清 timer 后结束流 |

覆盖情况：`test:reliability-live` 用隔离的真实 pi 目录覆盖 A→B→A、配置保存、
连续手动重启、Skill 停用后重启、SSE 断开与 backlog 重连；`e2e:app` 用打包的
Electron 应用覆盖消息发送与错误呈现、窗口内 A→B→A、配置触发重启、关闭重开后
恢复。配置损坏、目录权限、磁盘写失败已由定向自动测试覆盖主要响应路径，
尚未逐项在真实桌面手工复现。

## 五、Git 刷新的状态模型

- **以 Git 为准**：界面上的数字来自 `git status`，不是「Agent 声称改过什么」。
- **写操作后自动刷新**（`write` / `edit` / `bash`），防抖 450ms ——
  连续改多个文件只查一次 `git status`。
- **加请求序号**：旧请求回来晚了不覆盖新结果。前端还有一层
  `workspaceGeneration` 过滤，跨项目的旧结果直接丢。
- 所有 Git 命令都指定项目目录、走参数数组、`shell: false`，路径经
  `lib/safe-path.js` 校验，并带超时与输出字节上限。

用户可见的行为见 [git-changes.md](git-changes.md)。

## 六、前端渲染管线

应用壳默认使用浏览器直接加载的原生 ES Modules，`app.js` 负责装配。终端和预览使用本地分发依赖。
涉及 vendor 时核对同步脚本、清单、许可和离线可用性。源码刷新、SEA 内嵌与 Electron 组装分别见[开发与构建](development.md)。

### Tool Timeline：一套中间结构，两条数据来源

实时事件与历史消息**各自解析成同一个 `ToolEntry`**，视图只认它：

```
SSE 事件流  ──┐
              ├──→ ToolEntry ──→ tool-view.js
get_messages ─┘
```

「刷新前后语义一致」是**结构性保证**，不靠对齐两套代码维持 —— 因为压根只有一套。
`tool-model.js` / `tool-history.js` 是纯数据 + 纯函数，不碰 DOM，所以能单测。

分组边界 = 一条 assistant 消息里的全部 toolCall（真实边界，不用「超过几秒算一组」
这种猜测）。限流三档：流式重画 150ms、时长 ticker 300ms、Git 刷新防抖 450ms。

**退化情况都有明确归宿，都不允许静默消失**：

| 情况 | 呈现 |
|---|---|
| 有 `toolCall` 没有 `toolResult`（中断 / 崩溃 / 会话被切走） | 「未完成」，虚线圆圈 |
| 有 `toolResult` 没有 `toolCall`（孤儿） | 就地降级成一条，不吞掉 |
| 未知工具（扩展注册的 / 以后新加的） | 「执行工具 + 原始名字」，不报错 |
| `agent_settled` 时还有条目在 running | 收成「未完成」 |
| 只有 `toolCall` 的助手消息 | 整条外壳（含「Pi」角色行）收掉，不留空白 |

### 任务列表：一条真实事件，两侧共用同一份契约

`gui_plan` 是 GUI 自带扩展注册的 Pi 工具（`extensions/pi-gui-plan/index.js`）。
它每次返回完整任务列表与状态，`details` 随 toolResult 落进会话。Classic 直接消费
原始 SSE 的 args / details；Runtime 的 `projectRuntimeEvent` 只对 `gui_plan`
放行一份**窄白名单投影**（`server/plan-projection.js`：id / title / status /
retained），其它工具的 args/result 仍然不出后端。两条链路在渲染前都再走一次
`public/plan-model.js` 的契约校验，失败就不画卡。

`public/plan-view.js` 按稳定 id 复用行，不整表重建；`public/plan-live.js` 只负责
Classic 的 start/end 接线，Runtime 则把计划放进 `runtime-store` 的每会话记录。
历史按用户回合归并（`collectPlanTurns`），不用工具调用数推断进度。

### 几条 pi 协议事实（实测得出，代码里没有一处靠猜）

- `tool_execution_update.partialResult` 是**累积值**不是增量 → 整体替换；
  但空文本不覆盖已有内容（`bash` 的 `onUpdate` 会先发一次空的）。
- `tool_execution_end` **不保证带** `toolName` / `args` → 工具名与参数在
  `start` 时存进 entry。
- 协议里**没有结构化退出码**（`bash` 的 `details` 只有 `truncation` /
  `fullOutputPath`），只能从输出文本解析 pi 自己拼的 `Command exited with code N`；
  **解析不到就不显示，绝不按 `isError` 猜一个数字**。
- `toolResult` 是**独立的一条消息**，不在 `assistant.content[]` 里；
  配对键 `toolResult.toolCallId === toolCall.id`。
- 历史里**没有工具级起止时间戳** → 时长靠两条消息的 timestamp 估算，比实时值略大。
- `edit` 的 `details.diff` 是**单次**改动量，只作兜底；文件级权威 `+N −M` 由
  `git status` 给。
- `result.content` 是**单一文本流**，stdout / stderr 无法分离。
- 一条 assistant 消息可带**多个** toolCall，后面跟同样多条 toolResult，顺序可靠。

### 为什么零 `innerHTML`

`tool-view.js` 一次 `innerHTML` 都不用（除自己写死的 SVG 图标常量），
所有文本走 `textContent` —— 「记得转义」这件事不需要被记住。
`extensions/`、`skills/`、`mcp-settings.js` / `planner.js` 同样如此。理由见 [security.md](security.md)。

## 七、模块地图

### 后端

- `server.js` — **装配层**。只做：读环境变量、建共享运行态、按依赖顺序组装各模块、
  创建 HTTP server、启动 pi 桥接、listen、管生命周期。具体业务在 `server/` 下。
- `server/` — 各职责模块。全部由 `server.js` 装配，**业务模块之间不互相 import**
  （依赖方向永远是 `server.js → 模块`）。可以被 import 的只有**叶子原语**：
  `http-utils.js`、`child-env.js`、`lib/`，以及同目录的 `pi-launch.js`；`tests/modules.cjs` 把这条
  边界钉死（含 `rpc-bridge.js` 的白名单）：
  - `child-env.js` — 子进程共用的私有控制面能力清单与环境投影。Pi、终端与原生 Agent
    复用同一处删除私有令牌和内部代理；保留 CLI 原生账号、配置及普通代理，不持有业务状态或执行 I/O。
  - `auth.js` — 访问控制（令牌 + Origin）与身份探测端点。令牌定长比较，
    错误信息不回显收到的值
  - `pi-launch.js` — **launch identity**：`PI_BIN` / PATH 解析出入口、向上绑包、
    `formatLaunch()` 成形启动命令。`rpc-bridge` 的 spawn、`pi --version` 探测、
    built-in / MCP / approval 能力探测**共用这一处**，所以「启动的那份 pi」和
    「探测读的那份 pi」不可能分叉（P20.5 Blocker A）。纯 fs，不执行 shell。
  - `rpc-bridge.js` — pi 子进程：spawn / stdout JSONL 解析（**只按 LF 切分**）/
    stdin 写入 / 崩溃重启 / `request()` 配对。**令牌在这里从 pi 的环境里摘掉**
  - `plan-bridge.js` — `gui_plan` 扩展的 launch provider：两条 pi 启动路径都通过
    `--extension` 注入同一份扩展；不持有会话状态
  - `plan-projection.js` — Runtime 出站边界：只把 `gui_plan` 的 version 1 契约
    收窄成 id / title / status / retained，数量与长度有硬上限
  - `pi-compat.js` — **pi 兼容层**：能力探测、response 形状规范化、协议异常记录。
    **只观察、不参与判断**，也不联网 / 不发请求 / 不碰磁盘 —— 证据全部来自
    bridge 与 sessions 已有的链路。见 [pi-compatibility.md](pi-compatibility.md)
  - `sse.js` — 事件总线：clients / backlog / `_seq`。断线重连靠 `_seq` 去重
  - `runtime.js` — 共享运行态（`currentCwd` / `shuttingDown`）的**唯一权威**。
    拆模块最容易出的问题是 cwd 漂移，所以这两个变量只在这里存一份
  - `projects.js` — 项目列表、目录浏览、切换项目；`activate` 是 cwd 的唯一写路径，
    另有 `beforeActivate` 闸门（Planner 运行中拒绝切项目）
  - `project-config.js` — 项目偏好的读取 / 校验 / 归一化 / 原子写入 / 默认值，
    以及「给 pi 的启动参数」。**不存任何密钥**，唯一对外暴露的项目来源是
    `runtime.getCurrentCwd()` —— 接口不接受客户端传路径。
    见 [project-config.md](project-config.md)
  - `providers.js` — `~/.pi/agent/models.json` 的读写、供应商 CRUD、模型拉取
  - `quota.js` — 供应商远端额度 (`RemoteQuota`) 与官方适配器 (OpenRouter / DeepSeek / NewAPI)，TTL 缓存，密钥脱敏，按需刷新。无官方公开端点一律 unsupported。见 [usage-quota.md](usage-quota.md)
  - `skills.js` — Skill 的发现 / 详情 / 启停。**移植 pi 自己的规则**（发现位置、
    两种 collect 模式、同名优先级、信任闸门、override 语法），每条都注明源码出处。
    2A 的写入侧拆在同级模块：`skills-routes.js`（`/api/skills/*` 路由）、`skills-manage.js`
    （新建 / 编辑 / 删除 / 撤销与信任判定）、`skills-document.js`（SKILL.md 解析与合成）、
    `skills-files.js`（原子落盘、回收站）、`skills-import.js` / `skills-external.js`（导入与扫描）、
    `skills-market*.js`（目录、网络与预览令牌）。`skills.js` 仍是加载状态的唯一事实来源。
    见 [agent-capabilities.md](agent-capabilities.md)
   - `mcp.js` — MCP **能力报告**（不是 MCP 管理器）。去读**与 launch identity
     绑定的**那份 pi 包、给出「支不支持」的结论与原文证据，并列出官方替代路径
     extension 下已有哪些东西。**只读名字，不读内容、不执行**。
     原生摘要只读 `mcp-native` 的缓存视图（同步、不 spawn）
   - `mcp-market.js` — 内置离线目录 + 官方 Registry 完整目录（cursor 全量拉取、
     按 server name 去重、latest 版本、本地搜索 / 分类 / 分页 / 内存与磁盘缓存、
     过期后台刷新（前端轮询刷新状态并自动更新当前页）、桌面版启动后台预取）+
     受控第三方源；
     市场请求按线路分流：直连固定已校验 IP，代理线路交给 Electron 主进程的
     Chromium 网络栈。`lib/market-network-policy.cjs` 是两侧共用的地址 / 线路判定。
     见 [mcp.md](mcp.md)
   - `market-network.js` — 后端侧的私有 IPC 客户端（仅 Electron 直属子进程
     存在）；只发 URL / 上限，不带 method / headers / 代理凭据
   - `mcp-native.js` — P20.6 **原生 MCP 状态与受控动作**。状态真相只有两条官方路：
     `pi mcp list --json`（显式刷新才跑，60s 缓存，不轮询）与两处 `mcp.json`
     的安全结构解析（secret 值不进报告）；动作只代理官方 CLI
     （add / remove / login / logout，`shell:false` + args 数组 + stale 守卫）。
     入口从 launch identity 派生，证明不了就不代执行。
     **派生结论（runtime 状态 / `replaced`）的缓存按 `(cwd, launch identity)`
     复合键存** —— 换项目或换 pi 实例后立即失效，不会把上一个 workspace 的
     结论带过去；`project` scope 的写操作另有 project trust 闸门（fail closed）；
     add 接口在 HTTP 边界拒收一切凭据值。失败行另给脱敏后的 `errorDetail`。见 [mcp.md](mcp.md)
   - `mcp-output.js` — 叶子模块，无 I/O：MCP 错误与诊断输出的脱敏投影，以及 Pi 配置值模板
     （`$VAR` / `${VAR}` / `$$` / `$!`）的复刻；不执行 `!命令`
   - `mcp-diagnose.js` — stdio 条目的「诊断启动」：按页面确认时的 revision 从 mcp.json 重读条目，
     信任与准入通过后用 `cross-spawn` 启动一次、不发 MCP 消息，最多观察 10 秒后结束进程树，
     只回退出码等闭集字段与脱敏输出。`killTree` 与准入判断由 `server.js` 注入。见 [mcp.md](mcp.md#诊断启动)
  - `extension-registry.js` — 只读发现 Pi 的本地与 npm Extension 候选项；用
    `get_commands.sourceInfo.path` 关联可验证命令。已注册工具列表当前不在 Pi RPC 中，
    所以 capability registry 不猜工具归属。Pi 重启和项目切换清掉上一轮错误证据。
    共享 `lib/extension-paths.js` 解析目录入口、package manifest glob 与资源 filter，
    不执行候选代码，也不调用 Pi package resolver。
    **它保持 generic，`actions.install === false`**：一键安装不在这个模块里
    （见下面的 `capability-install.js`），因为那会让只读发现变成插件商店。
  - `capability-install.js` — **Known Capability Installer**（P24）：受控的一键安装。
    固定 allowlist（`capabilityId` → `npm:pi-*`）、固定 argv
    `['install', <source>, '--no-approve']`（不带 `-l`：用户级）、同步闸门 + 单飞锁、
    维护暂停 / 恢复（与 Pi 更新同一套安全规则）、脱敏错误；
    **退出码 0 只回 `commandCompleted`，装没装由 Registry 重新发现回答**。
    入口与执行分别复用 `server.js` 的 `resolvePiCliEntry()` / `runPiCliCommand()`
    —— 与 Pi 更新同源，不可能各解析出不同的 pi。见 [security.md](security.md)
  - `sessions.js` — 会话列表 / 切换 / 归档 / 删除；标题读取按「头部 + 尾部确认
    最新原生名」处理大文件，并提供受信的项目内会话解析（改名服务复用，
    Renderer 不提交文件路径）。异步 UUID 定位可要求完整读取，供 Runtime 绑定使用；
    普通列表/搜索保持 best-effort。见 [sessions.md](sessions.md)
  - `session-titles.js` — AI 标题的触发 / 生成 / 归属校验 / 降级，以及
    **任意会话重命名**的权威服务（稳定身份 + 修订号，不激活会话、不写 Pi 的
    JSONL）；运行时不阻塞回复。配套 `session-title-context.js`（纯解析与输出校验）、
    `session-title-store.js`（Pi GUI 自己的标题、修订与设置元数据）、
    `session-title-sdk.js`（隔离 worker 里复用 Pi ModelRuntime 做一次有界文本生成，
    auth / models 配置变化会重建 worker）。
    经典会话与 Runtime 并行会话都经注入触发，模块之间不互相 import。
    见 [sessions.md](sessions.md#ai-自动标题与手动标题的优先级)
  - `update-check.js` — **版本检查**：只读公开 GitHub Release 元数据，判断有没有新版。
    自带 SemVer 纯函数、30 分钟内存缓存、single-flight 与错误分类；
    **不下载、不安装、不发 telemetry、请求不带任何凭据**，
    响应里的外链先过一遍白名单。见 [updates.md](updates.md)
  - `agents/` — Agent 适配器与 registry。**唯一认识各 CLI 的地方**，Planner 不直接
    spawn 任何东西。所有调用都是 `shell:false` + 参数数组；`.cmd` shim 会被解析成
    包里真正的入口（`.js` 用 `process.execPath` 跑，`.exe` 直接跑）；取消走
    `taskkill /T` 收整棵进程树。见 [planner.md](planner.md)
    - `cli.js` — 共享的进程执行层（spawn / 行切分 / 超时 / 取消 / stdout 上限）
    - `pi.js` / `codex.js` / `claude.js` / `opencode.js` / `gemini.js` — 各 CLI 的适配
    - `fake.js` — 测试用适配器（确定性、进程内、不消耗额度）
    - `index.js` — registry：register / detect / get / list / resolveAuto
  - `planner/` — Planner / 多 Agent 编排。**Planner 与 Executor 严格分开**，
    见 [planner.md](planner.md)
    - `model.js` — Plan / Task 模型、DAG 校验、cwd 安全（复用 `lib/safe-path.js`）
    - `store.js` — 计划持久化（`<DATA_DIR>/plans/`，原子写，崩溃恢复只在启动时做）
    - `scheduler.js` — 只负责执行已确认的计划：依赖推进、串行、失败暂停、取消、重试；
      每次尝试记下关联会话与执行期间变化的文件（P7，见 [workflows.md](workflows.md)）
    - `index.js` — HTTP 路由 + 计划生成（用 pi 适配器 + 独立会话，不污染主聊天）；
      另含「从任务打开会话」与「会话 → 任务」反查两条 P7 接口
  - `uploads.js` — 附件上传与落盘（`safeName`）
  - `terminal.js` / `terminal-process.js` / `lib/process-identity.cjs` — 工作区范围的 PTY 账本（多会话、绝对游标、上限、scope sweep）与进程原语（受信目录加载 node-pty、ConPTY spawn、Windows 身份门控的 `taskkill /T` 与有界重试）。身份查询与 `taskkill` 之间仍有 TOCTOU，完整修复属于 P3-C。HTTP 动作、标签语义与工作区隔离见 [work-surfaces.md](work-surfaces.md)
  - `review-comment-authority.js` / `review-comment-store.js` / `review-comment-routes.js` — 当前 owner/稳定身份取证、有界原子存储与认证 HTTP；见 [行级评论持久化](git-changes.md#九行级评论持久化t3-b)
  - `git-routes.js` — Git 接口的 **HTTP 适配层**，业务逻辑全在 `lib/git.js`
  - `router.js` — 路由表与静态资源。**顺序即语义**
  - `http-utils.js` — `json` / `readBody` / `readRawBody`。被五条链路共用，
    不能各复制一份
  - `port-owner.js` — 端口占用探测

### 共享库

- `lib/assets.js` — 静态资源解析（SEA 内嵌 vs 读磁盘两套模式）
- `lib/git.js` — Git 状态 / diff / 撤销。默认只读；写操作只有「撤销单个文件」
  与「撤销全部」，且两条权限闸门（删未跟踪文件、取消暂存）默认关闭
- `lib/secure-files.js` / `server/secure-files-native.ps1` — Windows x64 NTFS
  文件 writer 安全边界。固定本地卷锚点后按已持有目录句柄相对打开，拒绝
  reparse/device/hardlink；root、父链、源与目的地 witness 独立验证，最终写入
  使用 TxF 加事务内 fresh witness 与提交后结果复核。Git restore、会话回收站、
  项目配置写入等新增 writer 不得另建第二套文件安全体系。
  helper 与私有 guardian 一样，从固定 `$PSHOME` 系统 Utility manifest 加载
  `Add-Type`，避免环境模块发现参与原生边界的编译入口。
  纯读取显式使用 `readOnly:true`：目录链仍严格持有，只有普通文件 leaf 使用
  READ/WRITE share（不允许 delete），配合相对打开的 R-only oplock 验证短时读取窗口。
  窗口变更或无法确认时不返回字节；有界重试只沿用原 root/父链/leaf 身份。
  read-tag witness 不能进入 writer，变更入口在原授权内按严格共享模式重新读取并核对
  header 归属，取得 writer witness 后，在 RPC await 前后保持完整版本绑定。
  `readMany` 每项关闭 leaf/lease 后才编码，不将长时句柄占用转嫁给 Pi 追加。
  `lib/session-jsonl.js` 统一有界窗口分行；解析缓存只复用本次实际正文摘要对应的解析结果。
  Registry 的未确认保护继续适用；并发资格与最终验收状态见
  [当前 P1 证据](audit-evidence/pi-gui-2026-12/p1-filesystem-acceptance.md#本轮读取架构调整)。
- `lib/secure-files-transport.js` — 上述原生边界的有界异步传输。短期租约只复用
  PowerShell/C# 编译，不复用文件授权、事务或对象句柄；JSON header 的版本和请求 ID
  隔离消息，执行超时、队列条数/字节、输出预算、取消、熔断和关闭由该模块持有。
  每个 native operation 独立清理资源。派发前业务 owner/generation 复核由调用方
  通过同步 `beforeDispatch` 提供，文件最终 writer 验证仍由 native 持有。
  writer 丢失确认返回未知提交并只读复核，不重放；Git 两阶段发布分别记录
  worktree/index 状态，不能把第二阶段失败解释为第一阶段未发生。
  原生协议先限制字节及严格 JSON 对象图，再单次解析；入队 payload 固定成发送快照。
  异步 read/readMany 协商 raw-v1，以有界 JSON header 加精确长度的原始正文传输，
  避免正文的 Base64 与大字符串序列化；同步 JSON 合同及全部 writer 协议保持兼容。
  完整正文、行数与连续 offset/length 校验成功前不交付结果，协议失败终止对应租约。
  read/readMany/list 的 scopes-v1 将同一消息内值相同的目录 witness 字段编表，
  省去重复 wire/解析，不改变逐项目标解析、父链采样或原 Match 时点。原 expected
  witness 展开后共享本消息的只读表成员；每请求重新打开 Scope，绝不跨消息复用授权。
  原始 wire 和逻辑展开 metadata 各限 4 MiB，索引与格式由两端检查。列表/搜索仅将
  运输 batch 总预算使用到 native 已有的 8 MiB，保持每文件及总搜索读取预算。
  未知提交的端点观察共用 5 秒总期限，只描述当前状态，不能证明事务提交归属。
  编译租约 idle 30 秒、life 120 秒、最多 1024 请求；timer 和实际 dispatch 均检查
  到期，busy 到期不重放或中断提交，当前请求仍受 30 秒硬超时约束，完成后退役。
  空闲 child、三条 pipe 和 timer 不保活 Node；派发及终止前恢复 ref，busy、显式关闭
  和 writer 未知提交均等待真实 child close。stdin EOF 使 helper 自然退出。
  摘要最多并发预读两份各 8 MiB 的批次正文，按原候选顺序解析及调用标题 reconcile；
  stale 单项及 tail 补读、字符串和解析对象另占内存，16 MiB 不是总驻留内存上限。
  搜索首个正文批次按剩余结果额度取项，后续仍最多 128 项；每项原 witness、实时
  native Match、8 MiB 批次和 48 MiB 请求读取预算不变。
- `lib/git-index.js` — restore 专用 Git index 读写模型；Git 只作有界 reader，
  index 最终由统一文件 writer 发布，REUC 用户状态保留，未知 / mandatory extension
  fail closed
- `lib/safe-path.js` — 项目内路径校验，被 diff / 打开 / 撤销三条链路共用
- `lib/session-id.js` — 会话 id 的**唯一**校验处（字符集抄自 pi 的
  `assertValidSessionId`）。planner 拼 id 与 sessions 收前端输入都用它 ——
  同一约束两个消费者，各写一份迟早会漂
- `lib/models-api.js` — 从供应商 `/models` 拉模型列表（路径回退、按 API 类型适配）
- `lib/extract.js` — docx / pdf / 图片的文本抽取（pdfjs）
- `lib/redact.js` — **脱敏唯一实现**（第一行 + 路径 / `Bearer <值>` / `token=` /
  `npm_` 形态 → 占位符）。Pi 运行时更新与 Capability 安装共用它：
  这条边界各写一份正则迟早会分叉，而分叉的那份就是泄露面
- `lib/message-image-model.js` / `lib/thinking-availability.js` — 与 `lib/attachment-types.js`、
  `lib/model-capabilities.js` 相同的后端共享纯合同入口，分别转发 `public/message-image-model.js`
  （无依赖图片引用与容量白名单纯合同）和 `public/thinking-availability.js`（仅依赖
  `public/model-capabilities.js` 的思考档位纯校验）；`tests/modules.cjs` 校验其零 DOM / I/O 纯度，
  不扩大 `server/` 直接引用 `public/` 的白名单
- `server/pi-compat-matrix.js` / `server/pi-probes.js` — P23 兼容矩阵与 probe registry
  （纯 metadata + 只读探测；不联网、不 spawn、不执行第三方代码）

### 前端

`public/` — 原生 ES Module，`app.js` 只做装配，其余按职责分模块：

- `api.js` 网络 / `state.js` 状态 / `shell.js` 外壳 / `util.js` 工具
- `markdown.js` Markdown 渲染（安全设计见 [security.md](security.md)）
- `messages.js` 对话流 / `composer.js` 输入框 / `attachments.js` 附件
- `tools.js` + `tool-model.js` + `tool-view.js` + `tool-history.js` 工具时间线
- `terminal-panel.js` 面板编排 / `terminal-session.js` 每会话 xterm 控制器 /
  `terminal-tabs.js` 标签条；PTY 与账本归后端，切换标签和关闭面板不重建会话
- 语义适配器（按工具名匹配，互不依赖包名）：`web-activity.js` / `subagent-activity.js` /
  `memory-activity.js` / `browser-activity.js` / `mcp-activity.js`（`mcp__` 与资源工具，
  只投影 server / tool / 状态）；各自的 `*-capabilities.js` 管状态证据与运行观察
- `review-comment-persistence.js` — 按需恢复、确认后提交模型、迟到响应和 CAS 冲突保护；`review-comment-data.js` 的纯 schema 经 `lib/` 适配器供后端复用
- `git.js` 变更面板 / `diff.js` unified diff 渲染 / `changes.js` 会话改动账本
- `sessions.js` 侧栏会话列表 / `conversation-nav.js` 会话内提问导航 /
  `tree.js` 分支树 / `session-plans.js` 会话标题旁的「关联任务」窄条（P7）
- `session-title.js` 纯标题投影（当前项目 / 当前会话）/
  `title-revision.js` 前端标题修订权威（列表、切换应答、SSE、Runtime store
  共用的低修订 / 同修订冲突门槛）/ `session-titles.js` 标题事件就地应用、
  设置缓存、手动「AI 生成标题」与任意会话重命名入口；经典会话行与
  `runtime-nav.js` 的并行会话行共用该入口与同一个后端服务，
  不重建列表、不改排序
- `extensions/` 扩展页（「已安装」通用 Registry + 包清单，已安装能力在包详情内；「插件市场」安装 / 更新）/ `skills/` 技能页
  （列表、行内详情、新建 / 编辑、导入、扫描、市场）/ `mcp-settings.js` MCP 管理页 /
  `ui/resource-dom.js` 三者共用的造节点工具
  （入口与归属见 [agent-capabilities.md](agent-capabilities.md)）/
  `planner.js` 任务面板 / `project-config.js` 项目设置
- `capability-model.js` 纯投影（四值状态、**适用性收口**、结论行、过滤器、
  setup 视图模型）/ `ui/capability-setup.js` 唯一一套 setup 布局 +
  唯一的一键安装 + 唯一的「安装后重启 Pi」（P22 / P24；独立能力状态页已在 P36 移除）
- `ui/action-menu.js` 侧栏行动作菜单（项目行与会话行**共用一套**）：单例、
  锚定 trigger、视口内翻转与夹紧、`role=menu` 语义、键盘导航、Escape 还焦点、
  点外部 / resize / 滚动关闭。与 composer 的 `ui/popover.js` 刻意分开
  （那个是「输入框上方的单例选择器」，语义与定位方向都不同）
- `providers.js` 模型供应商 / `usage.js` 用量与状态 / `ui/` 通用组件
  （`modal.js` / `popover.js` / `toast.js`）
- `schema-drift.js` — P23 渲染进程侧的 schema 漂移环（来源 + 字段名 + 类型，**不记值**），
  由四个语义适配器与 tool-view 上报，进「日志与诊断」的故障排查详情
- P24 日常使用面（理由见 [daily-use.md](daily-use.md)）：
  - `shortcuts.js` —— **唯一的键盘入口**：注册表 + 三态覆盖（默认 / 自定义 / 禁用）+
    `pi-gui.keybindings.v1` 持久化 + 冲突与保留键检查 + 平台显示；
    零 DOM 依赖（设置页在 `ui/shortcut-help.js`），所以能离线单测
  - `palette-model.js` 命令注册与搜索排序（纯逻辑），唯一消费者是
    `ui/inline-command-menu.js` 的 Composer 行内 `/` 菜单；独立命令面板
    与 `palette.js` 已在 P36 移除
  - `draft.js` —— 未发送草稿：key = workspace 哈希 + 会话哈希，**只存纯文本**
    （附件二进制 / 抽取正文 / 本机路径一律不进 `localStorage`）
  - `status-copy.js` 启动 / 连接 / 兼容状态的**唯一文案来源**（每条带可执行的下一步）/
    `ui/notice.js` 常驻状态条（Stage 顶部，最多一层）
  - `ui/shortcut-help.js` 快捷键设置：从注册表渲染，录制 / 禁用 / 单项与全部恢复

### 桌面与构建

- `electron/main.cjs` — 主进程，拉起内嵌后端、管窗口与导航
- `electron/preload.cjs` — 渲染进程与主进程之间**唯一的桥**
  （只暴露「用系统默认程序打开文件」）
- `electron/net-probe.cjs` — 端口探测与 URL 判定（纯逻辑，不依赖 electron，可单测）
- `electron/market-network.cjs` — MCP 市场系统代理桥：`Session.resolveProxy` +
  `Session.fetch`，固定 GET / 请求头 / 不跟随重定向 / 有界响应；代理地址与
  认证信息不出主进程（纯逻辑，可注入 session 单测）
- `installer/pi-gui.nsi` — 安装程序脚本（NSIS）
- `assets/icon-src.png` — 图标母图；`scripts/make-icon.mjs` 读它、切圆角、
  编码成 `build/icon.ico`（不在就退回程序化绘制的 π）
- `scripts/` — 构建脚本，`scripts/util.mjs` 是共用小工具。见 [development.md](development.md)

## 八、模型供应商与模型列表

`provider.js` 读写 **`~/.pi/agent/models.json`**（pi 自己的配置，Pi GUI 只代写，
不额外存一份）。`lib/models-api.js` 负责从供应商的 `/models` 拉列表。

- **拉取由后端代发**，不从浏览器直连 —— 后者会撞 CORS。
- **按 API 类型自动选对路径和鉴权头**：`openai-completions` /
  `anthropic-messages` / `google-generative-ai`。
- **失败时逐级回退路径段重试**，所以 base 填成厂商的兼容子路径
  （比如 `https://api.deepseek.com/anthropic`）也能找到真正的模型列表。
- **能带回多少取决于供应商的接口**：OpenRouter 和 Google 回得比较全；
  OpenAI / DeepSeek / Anthropic 的 `/models` 基本只有一个 id，那就只填 id。

### 远端配额（Remote Quota）支持矩阵

各供应商在远端配额接口上的支持情况不同，严禁抓取网页、伪造接口或冒充标准：
- **OpenRouter**：`GET https://openrouter.ai/api/v1/key` —— 用**普通当前 API Key** 读它自己的
  per-key 限额（`limit` / `limit_remaining` / `usage` / `rate_limit`）。
  **不调用** Management-only 的 `/api/v1/credits`，**不使用**已废弃的 `/api/v1/auth/key`
  （这两个是更早版本的实现，已不在代码里）。
- **DeepSeek**：`GET https://api.deepseek.com/user/balance`；`balance_infos` 可含多币种
  （CNY/USD），逐条展示、**不相加**。
- **NewAPI**：仅在用户显式配置 `quotaAdapter: "newapi"` 时启用；用
  `Authorization: Bearer <API key>` 调 `/dashboard/billing/subscription` 与
  `/dashboard/billing/usage`（`used = total_usage / 100`，`remaining = hard_limit_usd - used`）。
  不冒充通用 OpenAI 标准；`quotaUserId` 只是**旧部署的可选兼容**（配了才带 `New-Api-User` 头，
  没配照常查询）—— 历史文档把它写成必填是错的。
  ⚠️ **`hard_limit_usd` / `total_usage` 是历史字段名，数值不保证是美元**：NewAPI 会按站点的
  `quota_display_type`（USD / CNY / TOKENS / CUSTOM）换算成**站点展示单位**，而这两个 endpoint
  不带可靠单位元数据 → Pi GUI 保留数值、`currency`/`unit` 返回 `null`，界面显示**纯数值**
  （不印 `$`/`¥`，不猜 CNY/TOKENS/CUSTOM，不做跨单位转换或相加）。
- **Sub2API**：`unsupported` —— 当前没有经过核实的稳定契约，Pi GUI 不猜、不试。
  （历史文档曾把 Sub2API 与 NewAPI 并列写成支持 `/api/v1/user/dashboard`，那是错的。）
- **仅本地用量（无远端配额）**：OpenAI、Anthropic、Google、Groq、Mistral、Ollama 等因无官方公开/稳定配额 endpoint，状态一律返回 `unsupported`。用户可在界面清晰看到其本地消耗（`LocalUsage`：输入/输出/缓存/上下文），不会将其混淆为额度错误。详见 [usage-quota.md](usage-quota.md)。

模型列表每行一个，`id` 之后是显示名，再往后都是 `key=value` 参数
（`ctx` / `max` 是 `contextWindow` / `maxTokens` 的简写）：

```
deepseek-chat
qwen3-max|Qwen3 Max
anthropic/claude-sonnet-4|Claude Sonnet 4|contextWindow=200000|maxTokens=64000|reasoning=true|input=text,image
```

> 参数必须带 `=` —— 否则没法区分那到底是显示名还是一个开关。

**`!command` 形式的 API Key 不会被拉取功能执行** —— 那等于给一个网页界面开了
任意命令执行。这种 key 手填模型列表仍然可用。详见 [security.md](security.md)。

## 九、数据存储

| 位置 | 内容 | 谁写 |
|---|---|---|
| `<PI_GUI_DATA>/projects.json` | 项目列表与上次激活的项目 | Pi GUI |
| `<PI_GUI_DATA>/plans/` | Planner 计划与执行历史 | Pi GUI |
| `<PI_GUI_DATA>/trash-sessions/` | 被删除的会话文件（软删除） | Pi GUI |
| `<PI_GUI_DATA>/session-flags.json` | 归档列表 + 已删除记录 | Pi GUI |
| `<PI_GUI_DATA>/.uploads/` | 附件缓存 | Pi GUI |
| `<项目>/.pi-gui/config.json` | 项目偏好 | Pi GUI（跟着项目走） |
| `~/.pi/agent/models.json` | 供应商、模型、允许的变量引用和既有配置兼容 | Pi 配置，普通写入不接收新 Key 原文 |
| Pi 的 `auth.json` | 原生 API Key 和 OAuth 凭据 | 由 Pi AuthStorage 管理，原生保存需独立存储资格 |
| `~/.pi/agent/sessions/<cwd 编码>/` | 会话 `.jsonl` | **pi** |
| `~/.pi/agent/skills/`、`~/.agents/skills/`、`<项目>/.pi/skills/`、`<项目>/.agents/skills/` | Skills | 用户；Pi GUI 在确认后写入（可撤销） |
| `<PI_GUI_DATA>/skills-trash/` | 删除 / 覆盖 / 编辑前的技能备份（撤销令牌在内存里，30 分钟） | Pi GUI |
| `<PI_GUI_DATA>/skills-market/` | 市场目录缓存与自定义目录源 | Pi GUI |

`PI_GUI_DATA` 缺省是「代码/exe 所在目录」：开发时是项目根，单文件 exe 是便携模式，
Electron 版由主进程指到 `%APPDATA%\Pi GUI`（装在 Program Files 下时那里不可写）。

**这是唯一计算数据目录的地方**，其余模块一律由 `server.js` 注入 ——
打包形态（源码 / SEA / Electron）变化时只改这一处。

## 十、贯穿全局的设计原则

1. **依赖方向**：有状态的跨子系统协作默认由组合入口注入。纯契约与工具按模块地图及 `tests/modules.cjs` 的导入边界共享，禁止引入环或复制可写状态。
2. **单一权威**：经典 cwd 由 runtime 持有，并行会话以 registry 的完整 owner 和代次为准。资源解析与数据目录各有权威来源。
3. **测试守卫要跟着目录结构走**。`tests/modules.cjs` 的依赖方向守卫与
   `tests/server-security.cjs` 的源码集合都必须是**递归**的：加了子目录之后
   只看顶层会让守卫整个漏出扫描范围却仍然全绿，那种假绿比没有守卫更危险。
4. **不可信输入一律当不可信**：模型输出、被执行的程序输出、Markdown、
   Agent 的 stdout、客户端传的一切。
5. **退化情况不许静默消失**：缺数据、未知类型、坏文件都要有明确归宿。
6. **不伪造能力**：能力以当前运行 Pi 的真实 probe、协议证据或真实 runtime event
   为准；拿不到证据就保持 unknown，不根据历史版本、包名或工具名猜测。
   例如当前 Pi 已原生支持 MCP，但 sub-agent / plan mode 是否原生存在仍应按
   当前版本事实判断。不发明一套看起来像的东西。

## P17 Subagent adapter

subagent-activity.js 仅投影白名单，subagent-capabilities.js 管 workspace/run 观察与 stale guard，subagents.js 提供手动设置。Timeline 保存 partial details，实时和历史复用 tool-view；completion 复用 Git 防抖。Planner / execution_event、Registry 与后端不改。见 [subagents.md](subagents.md)。

## P18 Memory adapter

`public/memory-activity.js` 把 **pi-memory 0.4.2** 的 7 个真实工具
（memory_write / memory_read / memory_search / memory_forget / memory_restore /
memory_status / scratchpad）投影成白名单事实：只给操作、query、数量、scope 与
allowlist 元数据，`path` / `recoveryPath` / `dir` / 预览与记忆正文一律不投影。
`memory-capabilities.js` 独立维护 installed / configured / loaded 三值与
generation+bridgeRun 范围内的真实调用观察，`memory.js` 连接 SSE 观察与
Extensions 设置区，`tool-view.js` 把语义结果接到既有 Timeline（实时与历史同一投影，
identity 仍是 toolCallId）。后端、通用 Registry、会话搜索与 Planner 均不参与。
Memory 工具不是写文件的工具：不进 Changes 账本、不触发 Git 刷新。
见 [memory.md](memory.md)。

## P19 Approval adapter

`public/approval-model.js` 把 Pi 的扩展对话框（`extension_ui_request` 的
`select`/`confirm`/`input`/`editor`）规范化成只含真实字段的请求对象；
`public/approval.js` 是它的存储、生命周期与 UI：按 `requestId`（=Pi 给的 `id`）
去重防重放，按 workspaceGeneration / bridgeRun 做陈旧守卫，桥接重启与 Stop
分别「本地作废」与「fail-closed 取消 + 收卡」，决定经 `extension_ui_response`
走明确协议命令。`confirm` 类请求复用 `ui/modal.js` 的 `confirmModal`
（与撤销文件、删除会话同一层），因此不再存在两套并行确认 UI ——
`app.js` 里原先自绘的三种对话框已删除，只留 fire-and-forget 方法。
`server/approval-probe.js` 只读本机 pi 包，报告 `tool_call` 阻断、
对话框子协议、核心无内置审批、RPC 下 `custom()` 退化这四件事（三值 + 出处）。
后端不下发任何策略，也不实现权限系统。见 [approvals.md](approvals.md)。

## P20 Browser adapter

`public/browser-activity.js` 把 **pi-browser-harness 0.11.0** 的 40 个 `browser_*` 工具
投影成白名单事实。它是纯函数（无 DOM、无 IO、无包名依赖），实时与历史复用同一条路径，
identity 仍是 `toolCallId`。

成功证据只有一条：`details.ok === true`（该 Extension 的 `registerBrowserTool` 统一加上），
失败走闭集 `details.kind`。拿不到 `ok:true` 就说「结果不可用」，**不拿请求参数顶成成功**；
不解析 result 正文（正文里就是页面内容）。

投影纪律比前几轮更严：输入内容（`fill.value` / `type.text` / `fill_form` 的字段值 /
`press_key` 的单字符 / `handle_dialog.promptText`）**默认完全不显示**；
页面正文、页面标题、控制台与网络记录、`execute_js` 的求值结果、
本机绝对路径（截图 / PDF / 上传 / 下载）与 `http_get` 的请求头**一律不投影**。
`browserHost()` / `safeBrowserUrl()` 做两级 URL 过滤，后者**再拒掉带 query/fragment 的地址**
（令牌通常挂在 query 上）。截图只显示「Captured page screenshot」+ 格式 ——
0.11.0 把图片存到文件，result 里没有 image block，GUI 不去读那个文件。

`browser-capabilities.js` 独立维护 installed / configured / loaded 三值与
generation+bridgeRun 范围内的真实调用观察（只记「观察到几个 / 最近哪几个」，不逐工具列），
`browser.js` 连接 SSE 观察与 Extensions 设置区，`tool-view.js` 的语义链加一项
（并把「结构化来源」的渲染从 Web 专用改成通用）。通用 Registry、Web adapter、
Memory / Subagent adapter 与 Planner 均不改。见 [browser.md](browser.md)。

> **没有审批流。** pi-browser-harness 没有 `pi.on("tool_call")` 拦截，也没有
> `ctx.ui.confirm`，所以按 [approvals.md](approvals.md) 的规矩，
> GUI 不为浏览器动作提供任何允许 / 拒绝按钮，也不画假 modal。

## P20.5 Pi 版本真值与 built-in 能力探测

这一层不引入任何新 UI 面，只把两个之前**隐式**的事实变成有出处的状态。

### launch identity：`server/pi-launch.js`

**「现在启动主聊天 Pi，实际会执行哪个入口、那个入口属于哪个包」——整个后端只有
一个答案**，在 `server.js` 里建一次，注入给所有要问它的模块。

- `environmentStore.resolvePiSelection()` 按[安装识别顺序](environment-setup.md#已有-pi-的识别顺序)选择入口。
  Windows 自动发现使用 PATH 中的绝对目录和 PATHEXT，跳过项目 cwd 的隐式搜索。
  `identity()` 返回 `{ bin, source, entryKnown, packageDir, packageDirKnown }`，其中
  `env` 表示路径，`path` 表示裸命令。向导另从 store 区分环境变量、手动路径、托管与 PATH。
- `inspectPiEntry()` 复核入口文件、包名、清单声明的 CLI 与实际文件。Windows npm
  安装还核对完整 shim 模板。只有验证通过才提供 `packageDir` 和 `cliEntry()`。
- `launcher(args)` 给 RPC 和版本探测返回同一启动规格。验证过的 npm 安装通过 Node
  直接运行包内 CLI，参数使用数组，`shell: false`。自定义入口沿用 `formatLaunch()`。
- `summary()` → `{ source, binName, entryKnown, packageDirKnown }` ——
  **只有枚举与 basename**，renderer / Diagnostics 只拿这个。

**为什么必须收成一处**：旧实现有两条互不相干的路径 —— `rpc-bridge` 用
`PI_BIN || 'pi'`（看 PATH），而版本 / built-in / MCP 探测用「agent registry 的 npm 扫描
+ 常见全局安装位置清单」（**不看 PATH**）。机器上装着两份 pi 时，RPC 起的是 A、
探测读的是 B，于是「运行中 Pi 的版本」报的是别的安装。这就是 P20.5 的 Blocker A。

消费方：`rpc-bridge`（`launch` 参数）· `pi-version`（`packageDir` + `launcher`）·
`pi-builtins`（`packageDir`）· `mcp` / `approval-probe`（`resolvePackageDir`）·
`diagnostics`（`summary`）。

`server/pi-version.js` —— **运行中版本**的规范状态 `{ value, source, status, updatedAt }`：

- 取值顺序：**与 launch identity 绑定的那个** pi 包的 `package.json`（纯文件读，
  首选；证明不了就回 null，此时才轮到下一步）→ 受控的 `pi --version`
  （与 bridge **同一个 launch spec**，只多一个 `--version`）
  → 都拿不到就是 `unknown`。
- **绝不退回「常见全局安装位置」清单** —— 那是身份分叉的来源。
- `status` 三态：`known` / `malformed`（读到了但不是版本号）/ `unknown`。
  畸形**不退回**兜底探测 —— 那本身是有信息的结果。
- `read()` 保持同步契约。更新检查通过 `readAsync({ force: true })` 复核本机版本，
  远端版本单独缓存。CLI 探测按身份合并并设超时，身份变化使旧结果失效。
  环境检测在 Pi 探测结束后和缓存报告前均校验身份。

`server/pi-builtins.js` —— **built-in 扩展与相关能力**的只读探测：

- 解析 pi 包 `dist/extensions/index.js` 的 `builtInExtensions` 字面量
  （`parseBuiltInExtensions()` 是纯函数，用两个真实版本的原文当 fixture）。
- 读 `dist/core/extensions/types.d.ts` 找 `registerMcpServer` / `getMcpServers` /
  `getAllTools`；读 `dist/modes/rpc/rpc-types.d.ts` 拿 RPC 命令名集合
  （用来证明**没有**工具清单命令）。
- MCP 配置文件**只 stat 不读内容**；缓存按 **cwd** 分键，切项目不会返回上一个项目的结论。
- **不 import pi 的任何模块、不 spawn、不 require** —— 只有几个限长的 `readFileSync`。

两者的结论都汇进 `server/mcp.js` 的 `/api/mcp` 报告（`version` / `builtins` /
`extensionApi` / `rpc` / `mcpConfig` / `mcpCli`）。这份报告继续由诊断与开发排查消费；
MCP 管理页不再渲染页尾能力报告。
`server/pi-compat.js` 的报告多一个 `versionSource`（版本值的出处），
让 Diagnostics 能区分「文档里的基线」与「你机器上跑的那个」。

**Registry 继续 generic**：built-ins 编译在 pi 包里，不是用户装的 extension，
所以既不进 Registry 的目录扫描，也不在 Registry 里特化 `builtin:mcp`。
见 [pi-compatibility.md](pi-compatibility.md) §〇 与 [extensions.md](extensions.md#mcp)。

## P20.6 Native MCP 集成

用 pi 原生的 MCP，不自建 client runtime（`server/mcp-native.js` + MCP 配置页
管理面 + `mcp-activity.js` 语义行，见 [mcp.md](mcp.md)）：

- 状态真相只有两条官方路 —— `pi mcp list --json`（显式刷新才跑，会启动用户的
  stdio servers，所以 60s 缓存、不轮询）与两处 `mcp.json` 的安全结构解析；
  人类文本与 TUI 不解析，RPC 里没有 MCP 接口（33 条，0.99.1 / 0.99.2 各确认一次）
- 跑的入口从 launch identity 派生（`packageDir` + 包内真 js +
  `process.execPath`，经 `agents/cli.js` 的 `runCli`），证明不了就不代执行
- 动作只代理官方 CLI（add / remove / login / logout）；enable / disable /
  reconnect / 改 exposure 没有 shell 接口，不伪造开关
- OAuth 全程 pi 负责；in-session 的 select / input 经 P19 管道自动承接
- `mcp__` 调用走 Tool Timeline 语义行（只投影 server / tool / 状态）；
  annotations 未经 RPC 暴露，不猜；`ui://` 与 MCP Apps 不渲染

### P20.6-Fix 的四条收口

| 面 | 做法 |
|---|---|
| **缓存跨 workspace 串状态** | runtime 状态与 `replaced` probe 的缓存改成 **keyed cache**：`key = canon(cwd) + launchIdentityKey`。读写前算一次 key，不符即当没有缓存；`peekStatus` / `peekSummary` 同样带 workspace 守卫。TTL 仍在，仍无轮询，`reset()` 一次清空三者 |
| **project trust 边界** | 上游 `pi mcp add/remove -l` 不查 trust → GUI 自己立闸：`scope=project` 的写操作只有 `trusted === true` 才执行，`false` / `null` / 抛异常一律 fail closed。项目 `.pi/settings.json` 也只在 `trusted === true` 时参与 `builtin:mcp` 判定。trust 真值仍只有注入的 `readTrust` 一处 |
| **secret contract** | add 接口只收「无 secret value」的配置：`headers[].value` / `env[].value` / `oauth` / `auth` / 常见 token 字段在 HTTP 边界拒绝，不调 `runCli`、不回显值。唯一保留的引用字段是 `bearerTokenEnvVar`（只传变量名） |
| **runtime parser** | `state` / `scope` / `exposure` / `tools` / `toolExposure` / `resources` 全部 allowlist；闭集外折成 `unknown` / `null`；`source` / `command` / `url` / `headers` / `env` 与未知字段一律不取 |

### P20.6-Fix-2 的两条事实修正

| 面 | 做法 |
|---|---|
| **覆盖关系受 trust 约束** | `readConfigs()` **只产出文件事实**（有哪些 server / scope / 配置结构），不再在那里决定 `overridden` —— 那时还不知道 trust。`summary()` 拿到 `tr` 后才用 `projectTrusted(tr)` 算出 `loadableProjectNames`，用户级条目的 `overridden` 由它决定。未信任 / 未知时该集合为空 ⇒ 不可能出现「用户级被一个不会被加载的项目项覆盖掉、两条都不生效」。判定用 `parseMcpServers` 认可的 `projectServers`（= Pi 会接受并加载的条目），不用原始 JSON key 是否存在 |
| **两层命名不共用规则** | **A. CLI raw MCP tool name**（`list --json` 的 `tools[]`，server 原始名字）走 `sanitizeMcpRawToolName()`：只做安全文本边界（去控制字符 / 单行化 / trim / 限长截断），**没有字符集白名单**。**B. 注册后的 Pi tool identifier**（`mcp__<server>__<tool>`）仍由 `public/mcp-activity.js` 的 `MCP_TOOL_RE` 解析。`toolCount` 是上游合法字符串项的数量，**不因字符集或展示边界缩水** |

### P20.6-Fix-3：把「Pi 会加载的条目」变成真的

Fix-2 让覆盖依赖「Pi 会接受并加载的 project entry」，但当时的 `parseMcpServers()`
只做结构解析 —— 上游会拒绝、GUI 认为合法的条目（如 `args: [123]`）仍会被算进
覆盖集合，于是同一个覆盖 bug 以更隐蔽的形式复活。

| 面 | 做法 |
|---|---|
| **配置校验** | `parseMcpServers()` **逐条复刻** `validateMcpServerConfig()`（`src/core/mcp-servers.ts`）：名字 / `exposure` / `toolExposure`（非法**整条拒**）/ `enabled` / `description` / `timeout` / `type`（含 `sse` 拒绝）/ `url`（可解析 + http(s)）/ `headers`（string→string）/ `oauth`（`validateOAuth` 全字段）/ `auth`（`{provider}` + https 或 loopback）/ `args`（string[]）/ `env`（string→string）/ `cwd`（string）/ 两条分支的优先级。另复刻 `readConfigFile()` 的 **namespace 冲突**（`mcpNamespace` 相等且名字不同 → 后者被拒，判据跨文件累积）与 **`auth` 不得出现在项目文件** |
| **覆盖集合** | 仍是 `parseMcpServers` 认可的 `projectServers` —— 但现在它真的等于「Pi 会加载的条目」。`readConfigs()` 按上游顺序（先 global 后 project）传 `takenNames`，namespace 冲突判据与上游一致 |
| **server 名长度** | 配置解析用上游规则（**不限长度**）；GUI 只在 `add` / `remove` **动作入参**上加 64 字符上限（输入侧防御，不影响配置判定） |
