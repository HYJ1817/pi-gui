# 子代理 P1：Pi-GUI 现有架构映射

日期：2026-11-30。基线：`main@f7fbe339e9503206c6ca6761f6a9774a196b5f11`。本报告描述该提交的源码，不将历史文档阶段说明当成当前状态。参考：[上游源码分析](subagent-p1-reference-analysis.md) · [推荐设计](subagent-p1-technical-design.md) · [实施计划](subagent-p1-implementation-plan.md)。

## 1. 勘察结论

Pi-GUI 已具备原生子代理需要的大部分执行基础：独立 Pi RPC 进程、同项目／跨项目多会话并行、稳定 conversation 与临时 owner、独立流事件、停止屏障、原生历史、受控 Worktree、共享写工具调度，以及第三方子代理的紧凑展示。缺少的是**应用托管任务关系和可靠结果交付**，不是另一个 session pool。

推荐在现有 Runtime Registry 上增加父子任务服务，通过随 Pi 启动的自带 Extension 暴露原生委派工具。Classic 父会话只需要小型 owner 适配，子会话仍统一进入现有 Registry。普通会话不迁移，不改现有供应商配置，不替换思考动画。[G01](#g01) [G02](#g02) [G03](#g03) [G06](#g06)

`docs/worktrees.md` 的“只有一个 Pi child”明确属于早期 P32.2；`docs/architecture.md` 也保留历史阶段段落。当前必须以 `server.js` 已装配的 `createRuntimeRegistry/createSessionRuntime` 和并行验收文档为准，不能据旧段落再建一套多会话运行架构。[G01](#g01) [G02](#g02)

## 2. 当前执行与事件调用链

```text
Classic
  server.js → createRuntime + createRpcBridge
             → 已证明的 createPiLaunch → pi --mode rpc
  publish → 原有 SSE → public/app.js → Classic 时间线

普通并行会话
  ordinarySessions.open（从已登记 project 和 scanner 证明身份）
    → runtimeRegistry.openProjectSession
    → launchRecord（持久 record、owner、root lease）
    → factory(context, emit)
    → createSessionRuntime（独立 runtime / guardian / rpc bridge）
    → 私有工具桥、model generation、process/change/plan bridges
    → registry.emit(owner + eventSequence)
    → SSE runtime_event / runtime_state
    → runtime-store.receive → runtime-conversation / execution timeline

受控工作区会话
  worktrees.withWorkspace(id, epoch)
    → 同一个 runtimeRegistry.start / factory
```

Registry 持有 `records/lives/leases`，factory 由组合根注入。持久 conversationId 与每次运行新建的 runtimeId/runtimeGeneration 分开；owner 还含 backendInstance、projectId、repoId、workspaceId、workspaceEpoch、sessionId。每个异步写回都必须重新核对完整归属，不能只用 cwd、PID 或当前 UI 焦点。[G01](#g01)

`launchRecord` 已将实际 Pi 启动等待移出全局登记队列，避免一个慢启动阻塞无关会话。子代理接入必须保留这个特性；不能把“等待子任务结束”放进 Registry 的全局 serialize 队列。[G01](#g01)

## 3. 复用、扩展、新增矩阵

| 能力 | 当前真实 owner／接缝 | 处理结论 |
| --- | --- | --- |
| Pi 可执行入口与环境 | `pi-launch`、`rpc-bridge`；同安装身份用于 Runtime | 直接复用；不从 PATH 另找子 Pi，不复制真实 auth |
| 多会话注册与进程生命期 | `runtime-registry.launchRecord/factory/retire` | 直接复用；增加后端内部幂等子会话入口，不能复制 lives/process map |
| 普通项目会话定位 | `ordinary-sessions.workspaceFor/validate/open` | 复用受信解析；agent/renderer 不提供任意 cwd、sessionLocator 或 native UUID |
| Worktree 身份／Git 原语 | `worktrees.prepare/create/withWorkspace/remove`、`lib/git-worktree` | 扩展自动任务的内部准入；保留原预检、目录身份、journal 和保守清理 |
| RPC 与 Stop | `rpc-bridge.request/send/abortAndWait` | 原样保留核心屏障；在屏障外组合关联子树取消 |
| 后台独立进程 | `session-runtime` + `pi-supervisor` + managed process | 复用创建与清理证据；不把 spawn／abort accepted 当 cleanup confirmed |
| 共享工作区写工具协调 | `session-tool-scheduler` + tool guard 私有 capability | 复用；增加受信编排控制工具分类、任务级共享写占用、Git common-dir 协调 |
| 模型及供应商 | 现有 provider 配置、model RPC、安全投影、config sync | 复用 get_available_models/set_model/get_state；只增加逐任务 selection，不改全局默认；见 [G15](#g15) |
| Extension 注册／注入 | `plan-bridge`、`session-tool-bridge` 等自带扩展模式 | 新增自带 orchestration Extension/bridge；通用 Extension Registry 保持只读 |
| MCP | `mcp-native/mcp-manager` 管 Pi 原生管理面 | 维持现状；不新建 MCP client、凭据库或连接管理器；见 [G15](#g15) |
| 计划工具 | `gui_plan` 自带扩展、plan projection | 继续表达清单；计划项 ID 不承担子代理执行身份 |
| 工具流与历史 | session-runtime 白名单投影、session-history、execution timeline | 扩展受信子代理事件与稳定详情引用；不用原始 details 贯穿前端 |
| 第三方子代理卡片 | `subagent-activity`、`tool-view` | 复用视觉／折叠原语，分开 native 与 external 来源及控制能力 |
| 前端会话状态 | `runtime-store`、runtime-state、execution-timeline-state | 复用序号与 owner 检查；新增任务 reducer 只是服务端任务的只读投影 |
| 父子任务、交付、重启协调 | 现有 Registry 没有该领域实体 | 必须新增轻量任务服务与本地任务存储；不再持有一套 session 生命周期 |

源码索引：[G01](#g01)–[G16](#g16)。

## 4. 关键边界与实施陷阱

### 4.1 两种父身份，一套子会话运行体系

Classic 由 `runtime.js` 和主 rpc 持有，Runtime 使用完整 Registry owner。应用层需要 `ParentScope = ClassicScope | RuntimeScope`：Classic 必须绑定 generation、bridge 实例／run、native session 与当前执行分支；Runtime 使用完整 owner 加分支／执行归属。两者都由后端捕获。子代理一律由 Runtime Registry 创建，parentTaskId 只是任务关系，不能拿它冒充 runtimeId。[G01](#g01) [G02](#g02) [G05](#g05)

切换 UI 焦点不会终止后台会话；Classic 的 new/switch/fork、cwd 改变、bridge 重启则可能改变来源权限。来源被替换时旧任务停止自动投递；历史关系保留，只能在重新证明同一原生父 session 和分支后读取，不能绑定到“现在的主聊天”。

### 4.2 不可绕过的停止语义

`abortAndWait` 先取消关联浏览器操作，再 clear_queue、abort，依赖权威应答或 settled 后 idle 回读解除。超时保留屏障；重复 Stop 共用 Promise。Registry 只在确认 Stop 后记录 interrupted，未确认不会留下取消证据。[G05](#g05)

新编排层需要先冻结来源 spawn／wake，再调用原有父 Stop 与每个 child 的现有 abortAndWait。不能为了尽快收口直接清 Registry live、标记所有子项 cancelled 或释放未知 writer。任务终态与资源清理状态要分别表达。无原生任务的普通 Stop 路径保持当前行为。

### 4.3 共享写工具并非文件事务

现有调度器对 canonical root 及祖先／后代根的交叠协调 writer；只有证明为 builtin 的 read/ls/find/grep 可旁路，未知工具／shell 按 writer。每个 channel 的 128 个在途 call 是协议防护，不是会话并发数量上限。[G06](#g06)

必须补上两个接缝：

1. 编排工具如果被当作 writer，父工具等待子结果时会占住租约，子 edit/write 排队，形成等待环。仅对确认来自**当前自带扩展路径与启动身份**的控制工具分类，不按 `subagent` 等工具名全局放行。子实际工具仍通过原守卫。
2. 现有工具级串行并不防止“读旧内容—另一会话改写—再整段 write”的覆盖，也不覆盖 worktree 之间共享 Git common directory 的管理冲突。默认并发写采用独立 worktree；共享目录写任务需要任务级互斥，shell／未知工具额外按 common-dir 保守协调。不能声称现有工具队列已使多个写 Agent 无冲突。

调度器明确不是 OS 沙箱，外部编辑器、外部 shell、逃逸 cwd 的命令与后台脱离进程是残余边界。结果采纳继续显式进行，不自动 merge/reset/stash。[G06](#g06) [G07](#g07)

现有 `worktrees.createImpl` 会调用全局 checkBusy，组合根 busyReason 包含 Classic Pi 活动、Stop／维护和 managed process 清理；直接在活跃父工具里调用现有公开创建入口会被拒绝。P2 需要专用内部创建准入：只排除经过证明的请求父活动及兼容的并行执行，继续检查维护、Stop、写冲突、Git／目录身份；不能给所有调用设置 busyReason=null。现有 UI 创建／切换／删除的闸门不变，内部创建不得调用 activate。当前 `worktrees.js` 已明确取消按累计条目数／manifest 总大小拒绝准入，旧 P32.2 文档的 256／1 MiB 不是当前产品限制。[G16](#g16)

### 4.4 当前卡片是观察层

`subagent-activity.js` 明确不解析脚本、不注册 agent、不执行编排；只有有生产者身份的 results 或 parentToolCallId 绑定的 workflowChildren 才生成紧凑列表。最多展示 24 行、8000 字符 facts 是展示预算，不应变成原生任务准入上限。完整清单应分页／按需读，不能丢掉第 25 个任务。[G09](#g09)

`tool-view` 使用 textContent 和语义适配器，不把原始 args/details 放 DOM。它目前的子行不具备原生 child conversation 的详情／取消授权。新增按钮必须由服务端 task→conversation 关系解析目标，不能直接把第三方 details.runId 送去控制 Registry。[G09](#g09)

### 4.5 实时与历史都必须接入安全投影

Runtime `projectRuntimeEvent` 对工具结果只保留允许字段，不能假设 Extension 在 details 里加字段，UI 就一定收得到。历史也经过 `readSessionMessages`、工具摘要及执行投影，且存在截断窗口。应新增单一的原生任务安全投影，分别在 Classic、Runtime、历史处接线，稳定 taskId 与任务存储用于跨窗口关联。[G03](#g03) [G10](#g10)

完整过程复用子会话原生记录和已有执行详情。热缓冲、历史窗口、工具原文不可用时明确给出 unavailable/truncated；不能用父卡片摘要假称“完整 transcript 已恢复”。

### 4.6 模型与扩展配置不另起炉灶

项目模型不直接作为未经核对的 Pi 启动参数：无效 provider/model 可能让非交互 Pi 退出。子会话启动后，用现有 RPC 发现模型、设置并回读，确认实际 provider/model 后才发送 task；失败不能悄悄换模型或改父默认。[G03](#g03) [G11](#g11)

Extension Registry 的发现只读，不执行第三方包，也不证明工具已生效。新桥沿自带扩展 materializeDir/prepare/invalidate 模式接入；本机 Pi 实际 API 的源码 probe + 当前启动 hello 才能决定可用，版本矩阵和“已安装”不作执行准入。[G04](#g04) [G11](#g11)

## 5. UI 规范与冻结区域

P1 只设计。后续复用现有 `.tl-subagent-*` 的紧凑行、工具展开收起和详情加载模式。T3 参考主要是轻量状态行和可进入子时间线的关系，不复制其 React、Atom 或多供应商 UI 结构。

新展示沿 `public/index.html` 实际样式加载入口和全局设计规范：`--font-sans/--font-mono`、`--text-*`、`--ds-text-*`、语义状态色、`--ui-space-*`、既有圆角和图标；取消用行内 ghost/icon action，状态同时有文字；不新造高亮大容器、重复边框或冗余副标题。键盘可展开、进入、返回和取消，列表状态更新不抢焦点、不滚动父聊天。[G09](#g09) [G14](#g14)

**思考动画冻结**：`public/thinking-dots.js`、`public/thinking-dots.css` 及 Classic/Runtime 中现有启动、停止、替换文字、三点／四点时序的调用区域不在改动范围。`runtime-conversation.js` 等文件可能需要详情接线，但不得修改其思考动画代码；P2 以这些片段和资源的摘要／交互对照证明保留。不得为子任务数量、错误、取消或主代理等待状态改写父思考动画。[G12](#g12)

## 6. 分支、工作树与并行开发状态

本次核查时：当前 main 与远端一致，已跟踪工作区无差异；有 **961 个已有未跟踪文件**（聚合为 `.t3-ref/`、`spike/`、构建临时对象和日志等），全部保留，不纳入提交。已登记 **74 个 Git worktree**。数量是核查时快照，不代表它们全部正在开发。

| 分支／状态 | 与后续子代理实施的关系 |
| --- | --- |
| `feat/visual-replies-p2@e1e07436` | 相对 main 有 22 个产品文件差异，含 server.js、execution-timeline、messages；另有已跟踪 delivery 文档本地修改。P2 接线前重新核对，不覆盖 |
| `feat/mobile-remote-protocol-v1@60d243a2` | 相对 main 有 15 个产品路径差异，含 server.js/router。事件协议不得擅自复用其远端权限或改变其协议 |
| `feat/visual-replies-p2-b/c/d` | 分别存在 HTML 存储／UI 相关分歧，可能与消息、时间线、详情接线交叠；当前无自动合并动作 |
| `feat/visual-replies-p2-a@dfdc1dde` | 已跟踪 Electron fixture 存在本地修改；真实窗口验收不得覆盖该 worktree |
| `feat/claude-thinking-dots@6a8fee9c` | `main...branch` 产品差异为空；仍按用户要求冻结思考动画 |
| provider-auth-rebuild、extensions-market-phase2b、skills-management-phase2a、unified-file-viewer、sidebar-surface-system | 检查到的 worktree 已跟踪文件干净，`main...branch` 产品差异为空；不能把旧分支名当成待集成的新实现 |
| 开放 PR `#120 docs/ui-moments-integration-p0 → main` | 本次查询仅有这一开放 PR；文档入口可能交叠，P1 不修改导航文件 |

方法：`git fetch origin --prune`、`git worktree list --porcelain`、选定工作树 `git status --porcelain --untracked-files=no`、`git diff --name-only main...<branch> -- server public extensions server.js`、GitHub open PR 查询。空 merge-base diff 仅说明没有分支独有产品差异，不是对工作树所有未跟踪内容的清洁证明；未全量打开 74 个 worktree 的私人文件。

本次仅增加四个独立文档，因此不产生产品文件合并冲突；P2 前必须重新获取 main，以上状态不构成未来安全集成保证。

## 7. 固定本项目源码索引

以下链接都固定到研究基线；后续实施以当时源码再次核对。

- <a id="g01"></a>**G01 Registry**：[runtime-registry.js:28–110](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/runtime-registry.js#L28-L110)、[428–640](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/runtime-registry.js#L428-L640)、[879–919](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/runtime-registry.js#L879-L919)，`launchRecord/start/openProjectSession/command/retire`。
- <a id="g02"></a>**G02 组合根**：[server.js:1507–1601](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server.js#L1507-L1601)，`ordinarySessions/runtimeRegistry/factory`。
- <a id="g03"></a>**G03 Runtime adapter／投影**：[session-runtime.js:88–178](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-runtime.js#L88-L178)、[184–278](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-runtime.js#L184-L278)、[305–426](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-runtime.js#L305-L426)。
- <a id="g04"></a>**G04 自带桥／发现**：[plan-bridge.js:1–23](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/plan-bridge.js#L1-L23)；[extension-registry.js:1–120](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/extension-registry.js#L1-L120)。
- <a id="g05"></a>**G05 Stop 与启动扩展**：[rpc-bridge.js:399–445](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/rpc-bridge.js#L399-L445)、[798–999](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/rpc-bridge.js#L798-L999)。
- <a id="g06"></a>**G06 写调度／守卫**：[session-tool-scheduler.js:10–80](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-tool-scheduler.js#L10-L80)；[tool-guard/index.js:114–171](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/extensions/pi-gui-tool-guard/index.js#L114-L171)；[session-tool-bridge.js:24–87](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-tool-bridge.js#L24-L87)。
- <a id="g07"></a>**G07 工作区准入**：[ordinary-sessions.js:18–124](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/ordinary-sessions.js#L18-L124)；[worktrees.js:145–230](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/worktrees.js#L145-L230)、[256–282](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/worktrees.js#L256-L282)。
- <a id="g08"></a>**G08 私有工具 capability**：[session-tool-bridge.js:114–237](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-tool-bridge.js#L114-L237)，`route/prepare/hello/begin/end`。
- <a id="g09"></a>**G09 现有子代理展示**：[subagent-activity.js:1–132](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/subagent-activity.js#L1-L132)；[tool-view.js:179–269](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/tool-view.js#L179-L269)。
- <a id="g10"></a>**G10 原生历史／时间线**：[session-history.js:44–132](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-history.js#L44-L132)；[execution-timeline-adapter.js:328–394](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/execution-timeline-adapter.js#L328-L394)。
- <a id="g11"></a>**G11 模型与兼容原则**：[session-runtime.js:325–361](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/session-runtime.js#L325-L361)；[pi-compat-matrix.js:1–28](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/pi-compat-matrix.js#L1-L28)；[架构的启动模型说明](architecture.md#启动参数哪些能传哪些不能)。
- <a id="g12"></a>**G12 Runtime 前端／思考调用**：[runtime-store.js:53–80](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/runtime-store.js#L53-L80)、[540–600](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/runtime-store.js#L540-L600)；[runtime-conversation.js:1–78](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/runtime-conversation.js#L1-L78)。
- <a id="g13"></a>**G13 计划桥**：[plan-bridge.js](../server/plan-bridge.js)、[原生计划扩展](../extensions/pi-gui-plan/index.js)、[前端计划模型](../public/plan-model.js)。
- <a id="g15"></a>**G15 模型／MCP 现有 owner**：[providers.js:124–196](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/providers.js#L124-L196)；[runtime-models.js:85–127](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/runtime-models.js#L85-L127)；[mcp-manager.js:1–100](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/mcp-manager.js#L1-L100)。
- <a id="g16"></a>**G16 Worktree 全局准入与无累计配额**：[worktrees.js:28–87](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server/worktrees.js#L28-L87)；[server.js:768–783](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/server.js#L768-L783)。
- <a id="g14"></a>**G14 UI 规范与加载入口**：[全局 UI 规范](ui/design-system.md)、[index.html:8–20](https://github.com/HYJ1817/pi-gui/blob/f7fbe339e9503206c6ca6761f6a9774a196b5f11/public/index.html#L8-L20)、[公共 Token](../public/tokens.css)、[公共组件](../public/ui/primitives.js)。
