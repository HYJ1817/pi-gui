# 统一普通会话运行时：源码对照与采用边界

研究日期：2026-12-02。本文是源码研究，不是功能验收；目标与证据缺口见
[验收材料](unified-session-runtime-acceptance.md)。开发规则、审查门槛分别依
[AGENTS.md](../AGENTS.md)、[REVIEW.md](../REVIEW.md)。

## 1. 来源、固定身份与研究限制

本轮实际只读本机文件；没有下载、安装、执行参考项目、调用模型或修改参考代码。
pi-GUI 调查基线为 `0fe1a2fc4c31900025f3272b46c9e7e71745d5ac`，分支
`fix/unified-session-runtime`，其上有正在协作的未提交行为变更。下文 pi-GUI
符号对应读取时的工作区，不等于一个已冻结、已通过验收的最终提交。

| 来源 | 本轮实际读取对象 | 固定方式与限制 |
| --- | --- | --- |
| T3 Code | 本机 `C:/pi-gui-reference/t3code` 的 `apps/`、`packages/` 实际源码 | Git HEAD `ccc1feb15572c422fbdce26ba6077b91459cfd47`；origin 为 `https://github.com/pingdotgg/t3code.git`。参考目录另有无关媒体删除，不能说整个工作区干净；本轮所读业务源码未见工作区修改 |
| PI-Desktop | 本机 `C:/pi desktop/PI-Desktop/resources/agent-runtime/sidecar.js` 及 `resources/app.asar` 内实际 JavaScript | ASAR 内 `/package.json` 为 `@pi-desktop/desktop`、版本 `0.23.0`；源 Git SHA 未知，无 source map，不能反推 TypeScript/Rust 源文件行号 |
| 旧研究 | [T3 旧对照](parallel-runtime-reference-t3.md)、[PI-Desktop 旧对照](parallel-runtime-reference-pi-desktop.md)、[子代理参考分析](subagent-p1-reference-analysis.md) | 仅用来找路径与问题。旧 TEMP checkout 只剩目录或缺少源码/有效 Git 元数据；没有把旧分析充作本轮源码复核 |

旧研究分别记过 T3 的 `d5d5c17ecb1c7289dc50a6ac602197560e8668bf`、
`399e8087a02162d9c8436af704683dc1476abfb1`，以及 PI-Desktop 的
`71c637bf823dcec9c9eb3e33a8514826925cd436`、
`62532ce130a3b03329965ad72e01064b00031062`。**本轮没有恢复这些版本的有效
checkout**，不能将其版本、源码位置、功能或许可结论移植到本轮安装包证据。

### PI-Desktop 安装文件指纹

以下均为本轮只读所得；ASAR 内容直接解析读取，未落盘提取或执行。

| 对象（相对 `resources/`） | 字节数 | SHA-256 |
| --- | ---: | --- |
| `agent-runtime/sidecar.js` | 360402 | `fa9a77a2441e4a6364bc048a82c2a2d3a6442dbcafe80b40277f809d21544916` |
| `app.asar` 内 `/out/main/chunks/index-DXmJuPwE.js` | 3656172 | `5e999d6e51dd70c7d2eb5f0d34974e7678739ef658a1310afd4661bf9795811a` |
| `app.asar` 内 `/out/renderer/assets/index-DGJA1nF8.js` | 1044312 | `cc83452a957c1d544e81e702a2f66cac34cd30355a1450b5730eb25c08b56767` |

下文压缩 bundle 的 `char` 是将文件按 UTF-8 解码后的 **0 起始字符偏移**，不是
字节偏移；`line` 是辅助定位。必须同时核对文件摘要和符号，不能把偏移用于其他版本。

## 2. T3 Code：按目标、执行尝试和连接分层

本节链接固定到上述 `ccc1feb…` 提交，不指向浮动 main。

### 2.1 发送目标先捕获，运行目录从目标解析

- [`useComposerSend.ts:930–964`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/apps/web/src/components/chat/useComposerSend.ts#L930-L964)
  在准备异步发送前捕获 `threadIdForSend = activeThread.id` 和
  `snapshotComposerSend(...)`。文件、图像及正文属于这次发送快照。
- 同文件 `1465–1564`，`startThreadTurn` 显式携带捕获的 `threadId`、message ID、
  model selection、runtime mode 等；后续清理检查 route/thread 身份，而不是把新
  active thread 当作旧请求的接收者。
- [`RuntimePolicy.ts:132–201`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/apps/server/src/orchestration-v2/RuntimePolicy.ts#L132-L201)
  的 `RuntimePolicyV2.resolve` 从目标 thread 的 `worktreePath` 或已登记项目的
  `workspaceRoot` 取得 cwd，并解析目标 runtime/interaction policy。

可采用的是“发起时绑定目标与快照”；不是照搬 T3 的 route/store/Effect 类型体系。

### 2.2 Provider session 与 Pi 连接不是 UI 选中项

- [`ProviderSessionManager.ts:3015–3179`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/apps/server/src/orchestration-v2/ProviderSessionManager.ts#L3015-L3179)
  的 `open` 以 `providerSessionId` 加锁，查 session Map，管理 scope、adapter runtime、
  attached app thread、订阅者与 busy turns。复用前校验 provider 是否支持在同一 session
  附着多个 app thread，不支持时拒绝额外附着。
- [`provider-pi/.../adapter.ts:100–215`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/packages/provider-pi/src/server/adapter.ts#L100-L215)
  的 `PiProviderCapabilitiesV2` 明确
  `supportsMultipleProviderThreadsPerSession = false`、
  `pendingRequestsSurviveRestart = false`、`exposesNativeTurnId = false`，
  native turn identity 为 weak。此处 `supportsNativeResume = false` 的能力项不能
  被扩大解释成“Pi 不支持磁盘 session 恢复”。
- 同文件 `470–611`，`openSession` / `startConnection` 根据目标 runtime policy
  取得 cwd，构造 `buildPiRpcLaunch`，创建 `makePiRpcConnection` 并绑定 scope finalizer。
  launch 环境带捕获的 thread/MCP 上下文；这不是共享“当前 UI 会话”的单例 RPC。
- [`rpc.ts:295–329,427–473`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/packages/provider-pi/src/server/rpc.ts#L295-L329)
  的连接内 `pendingRequests` 按 request ID 路由应答；`failTransport` 清理该连接的 pending
  与队列。`request` 把 pending 建立在写入之前，并处理 transport-down、超时和取消。

因此不能由“T3 有 provider session 复用”推导“一个 Pi RPC 进程可任意混跑五个普通对话”。

### 2.3 事件先证明归属，持久写入时再证明当前尝试

- [`RunExecutionService.ts:410–509`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/apps/server/src/orchestration-v2/RunExecutionService.ts#L410-L509)
  的 `routeProviderEvent` 维护 owned thread、child thread、run、provider turn 关系。
  `app_thread.created` 只有在 subagent lineage 且 parent 已 owned 时才纳入；turn 更新还
  对照 `runAttemptId` 等证据。并非看 renderer 此刻激活哪条 thread。
- [`EventSink.ts:545–579`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/apps/server/src/orchestration-v2/EventSink.ts#L545-L579)
  的 `writeIfRunCurrent` 在写入事务中查 `runId + threadId`、expected status 和
  `activeAttemptId`，不匹配即不提交。入口曾经验证过，并不足以授权迟到写入。
- 同文件 `788–889`，`commitCommand` 先 `insertIfAbsent` command receipt，再追加事件、
  应用投影、入 effect outbox，提交后才发布；重复 command 返回已有结果。这是 T3 的
  事务持久化实现，不代表 pi-GUI 必须新增 SQL/outbox。

### 2.4 Stop、子树和进程重启有不同边界

- `provider-pi/.../adapter.ts:3640–3703` 的 `interruptTurn` 校验当前
  `providerTurnId`。普通路径清 native queue 后请求 abort；特殊 compact/restart/settle
  路径可以终止连接。写入 abort 与实际 settled 不是同一个事实。
- [`ThreadManagementService.ts:1619–1718`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/apps/server/src/orchestration-v2/ThreadManagementService.ts#L1619-L1718)
  的 `stopDelegatedTasks` 只处理目标 thread 的 `app_owned` delegation；本地 child 去重后
  逐子树 stop，远端 child 有独立路径，并聚合失败。`provider_native` 观察记录不自动
  取得 app-owned 子任务的执行控制能力。
- [`ProviderRuntimeRecoveryService.ts:1110–1193`](https://github.com/pingdotgg/t3code/blob/ccc1feb15572c422fbdce26ba6077b91459cfd47/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts#L1110-L1193)
  在 startup/shutdown 读取恢复投影，结合 `continueThreadsAfterServerUpdate` 设置协调，
  再处理 process-loss outbox，必要时重新排入 resends。该策略属于 T3，**不授权 pi-GUI
  在应用重启后自动续跑旧任务或重新调用模型**。

T3 的数据流可归纳为：目标 thread/草稿快照 → thread runtime policy → 独立能力约束下的
provider session/连接 → run attempt/lineage 归属 → 事务当前性校验 → 持久事件与 UI 投影。
这只是本轮所读调用链，不是对其全部并发或安全性质的认证。

## 3. PI-Desktop 0.23.0：共享 sidecar，按 session 的 runtime 与事件

本节是安装 JavaScript 的静态阅读；不是旧研究中 0.24 beta 的 TS/Rust 源码复核，也没有
运行 PI-Desktop。普通 SDK runtime 路径与 `native-pi:` 路径必须分开描述。

### 3.1 Renderer 捕获发送会话，后台事件进入原会话缓存

对象：`/out/renderer/assets/index-DGJA1nF8.js`，主要代码在 line 28。

| 定位 | 实际符号/行为 | 可借鉴点 |
| --- | --- | --- |
| char `678520` 附近 | `sendPrompt:async(x,P,N,L)` 使用显式目标 `N`，否则在开始时取 `activeSessionId`；发送防重 key 与 session 关联 | await 之后不能重新选择发送目标；不等于任意跨会话复用同一输入草稿 |
| char `626502` 附近 | 按 session 加载 detail，与 retained/live transcript 合并并防迟到覆盖 | 历史加载和 live 投影必须按身份合并，不能清空后台状态后重画 |
| char `630700` 附近 | helper 暴露 `cacheBackgroundTranscriptEvent`（压缩别名 `O`） | 切走不是取消，也不是忽略该 session 的所有事件 |
| char `727437` 附近 | event handler 检查 `envelope.sessionId !== activeSessionId`，先写后台 cache；权限/ask 请求仍按原 session 入队，终态刷新列表，再 return | 非当前会话仍需保留输出、审批与终态；不能仅靠这段 cache 代码宣称永久完整历史 |

### 3.2 主进程以 session/turn 执行，不以查看者执行

对象：`/out/main/chunks/index-DXmJuPwE.js`，下列 IPC 代码在 line 298。

- char `2171152`：`registerAgentIpc` 注入 `activeTurns`、
  `acquireSessionOperation`、`finishTurn`、`lockAbortReason`、持久 outbox 等。
- char `2174817`：普通 `agentPrompt` 在 session operation 内读该 session 的 detail/settings，
  解析其 runtime launch；`native-pi:` 在前面走独立分支，限制不能混作普通 SDK 能力。
- char `2178879`：普通 prompt 路径调用 Host `session.beginTurn`，要求非空 durable turn ID，
  再以 `req.sessionId` 写 `activeTurns` 并 `recordTurnStart`。这里是普通路径；同 bundle
  更早的 `session.beginTurn` 命中还包括 UI probe，不能拿第一个文本命中代替调用链。
- char `2187656`：`agentAbort` 取得该 session operation，捕获 `activeTurns.get(sessionId)`；
  如果请求的 turn 已过期，返回未 abort。工具取消、sidecar abort 与 `finishTurn` 均带
  原 session/turn，而不是终止全局所有会话。
- line 836、char `3180133` 附近：`emitAgentEvent` 先经过
  `isStaleTerminalEvent`，再进入 agent host bridge 和 renderer；工具索引组合
  `sessionId` 与 `toolCallId`。本轮没有完整审查该 stale predicate 的所有实现分支，
  不能由其名称推断任意迟到事件都已被拒绝。

### 3.3 Sidecar 中一条 session 一个对象，而非一条 session 一个 RPC 子进程

对象：`agent-runtime/sidecar.js`，line 312–313。

- char `349672` 附近：`F = new Map` 保存 session runtime，`nn` 是 Host proxy。
- char `350865`：`async function ei(t,e,n)` 以 `String(t.sessionId)` 查 `F`。若该对象
  `isRunning`，拒绝 busy；`firstMismatch` 比较目标 provider/model、mode、project/workspace、
  instructions、工具/子代理等配置。兼容才复用，不兼容会 dispose/delete 后按该 session
  历史构造 runtime（压缩类名 `Zr`）。
- char `216449` 附近、line 269：`firstMismatch` 比较的是配置结构/字段，其中含认证配置
  字段名；本研究没有读取实际用户凭据，也不应把真实配置值写入报告。
- char `355598`：`case "agent.prompt"` 取得该 session runtime 与 turn ID，启动异步 prompt，
  错误以原 `sessionId/turnId` 的 `agent.event` 发送；RPC 返回 `{ accepted, turnId }` 不代表
  推理已完成。
- char `357376`：`case "agent.abort"` 先核 current turn，await Host 的计划 abort 后，再核
  `F.get(sessionId) === capturedRuntime` 和 current turn，才 abort 捕获对象。迟到 stop
  不能误杀替换后的 runtime。
- `agent.stopSubagents` 按 session 查 Map 后处理 delegation IDs；`agent.stop` 使用
  graceful stop，不能与硬 abort 混称。`agent.disposeSession` dispose 后删除该 session
  runtime；`native-pi:` 另交专用服务。

这条普通路径的数据流是：发送时 session 快照 → 主进程 session operation/durable turn →
sidecar session runtime Map → 带 session/turn 的异步 event → 当前视图或后台 cache。
它说明对象身份和路由模式，不证明共享 SDK runtime 与外部 RPC 进程具有相同资源/故障边界。

## 4. 对 pi-GUI 的映射：优先复用已经存在的抽象

以下文件均相对本仓库。位置以符号为主，因为协作中的行号仍会移动。

| 职责 | 本轮实际读到的 pi-GUI 实现 | 采用方向与不能省略的条件 |
| --- | --- | --- |
| 普通入口与导航意图 | `public/session-selection.js` 的 `createSessionSelection`；`public/app.js` 的 `openProjectSession`、`newOrdinarySession`、`openProjectConversation` | 普通新建/打开复用 `open-session`；intent token 防迟到 open/latest 改选中。切换只呈现，不隐式 stop |
| 焦点资源同步 | `createSessionFocus`、`syncSelectedFocus` | 按 owner 值串行合并 focus/blur；HTTP 应答不重新选 view。backend focus 用于 Browser/attention 等资源，不成为第二个导航权威 |
| 后端稳定定位 | `server/ordinary-sessions.js` 的 `workspaceFor`、`open`、`withResume`、`assertNativeAvailable` | 从已登记项目及真实路径推导 workspace；renderer 不提供 session 路径或自造 native UUID。仅验证目标项目，不因无关离线项目阻断 |
| 持久会话与 live 资源 | `server/runtime-registry.js` 的 `openProjectSession`、`resume`、`command`、`retire`、`restart` | records/lives 分离；历史 readOnly 注册不启动 Pi。完整 owner 含 backend、project/repo/workspace/epoch、conversation/runtime/generation/session；await 后再验 |
| 统一显示投影 | `public/runtime-store.js` 的 `stableIdentity`、`fresh`；`public/sessions.js` 的 `projectSessionRows` | native session 合并磁盘/managed 行；高亮来自 renderer selected conversation，不用 focused 偷换。不能把 DOM、工具数量或 stdout 当执行事实 |
| 草稿、附件与发送 | `public/runtime-conversation.js` 的 `waitForReadyOwner`、`submitOrdinary`、`clearSubmittedDraft`；`public/runtime-attachment-draft.js`、`server/uploads.js` | 目标及 revision 固定。发送成功且 owner、稳定 locator、正文与 revision 匹配后清除原正文草稿。附件逐会话恢复，原始附件按服务端持久归属授权，原生图片字节在发送或预览时按需读取 |
| 复制与分叉 | `public/tree.js`、`server/runtime-routes.js` 的 branch 动作和 `server/runtime-registry.js` 的 `branch` | 完整 owner 发起复制或节点分叉，按原生 Pi 结果确认独立历史及运行身份。历史可保留已有文件引用和图像，草稿归属仍属于源会话 |
| 默认模型与自动备用 | `server/session-runtime.js` 的 `publishReadyAfterPreferences`、`public/runtime-fallback.js` 和 `server/model-generation.js` | 项目默认模型在具备条件时通过目标会话的 Pi RPC 应用。备用重试需要服务端生成归属及同一 owner，经原生模型切换确认后才可重发 |
| 每会话模型/思考等级 | `public/runtime-models.js` 的 per-conversation entries、`current`、读写 RPC | entry 绑定 owner/token；命令后读权威状态确认，不以 Classic 的全局配置代替普通 Runtime |
| 原生历史/搜索 | `server/session-history.js` 的 `nativeHistoryLines`、`readSessionMessages`；`server/session-search.js` | 共用 persisted leaf 的 parent 链，消息从 `entry.message` 读取。畸形完整 tree 不降级为物理追加并集；截断不伪造 userIndex |
| 迟到恢复 | `public/runtime-recovery.js` 的 owner-bound `restore` / `one` | history/events 读取前后核 owner；允许按确切目标 hydrate，不让旧 generation 覆盖新 view |
| 子代理显示与控制 | `server/subagents/display-source.js` 的 `runtimeSource`、`classicSource`；`server/subagents/routes.js` 的 `verifiedParent`、`ownsAnchor` | parent/native branch/task/child 归属和 capability 分开；旧 Classic 历史兼容只供读取，不转移执行权限，不把 child 注册成普通 session |
| 标题/导出/统计/右侧能力 | `server/session-title-context.js`、`public/app.js` 的 selected-target 动作、`server/session-export.js`、`public/runtime-secondary.js` | 复用既有业务模块，迁移目标与授权。标题在素材边界排除附件运输；统计、导出及预览仍需各自的 late-owner/集成验证 |
| 退役与停止清理 | Registry `retire` / `close` / `restart`、现有 session runtime factory | request accepted、abort ACK、settled、进程树消失和 lease 释放分别证明；清理失败保留 `cleanup_pending`，不提前把资源报告为空闲 |

实际偏离“另造并行会话系统”的设想：普通入口直接使用现有 Registry、session runtime factory、
原生 JSONL 与公共 conversation；`runtime-nav.js` 的旧独立管理界面在当前 diff 中已收敛为
导航适配，而不只是 CSS 隐藏。仓库仍有 Classic 历史/工具兼容路径，不能宣称已经删除全部
Classic 实现。上述是静态接线事实，是否覆盖所有菜单和后台异常仍须验收。

## 5. 禁止照搬及必须保留的安全边界

1. **不引入第二个会话事实来源。** 不为模仿 T3 增加 SQL/Effect/provider-session 数据库；
   不为模仿 PI-Desktop 改 Pi schema、fork/monkey patch Pi 或改用户全局 npm。pi-GUI 仍只通过
   外部 `pi --mode rpc` 的 stdio 使用 Pi。
2. **不伪造 multiplex。** 一条 RPC 的 request ID 不能代替完整 Runtime owner；没有上游
   能力证据时，不能把多个普通对话塞进同一 Pi 对话状态。
3. **不复制旧数量政策。** 旧并行文档中的 2/3 会话限制不是本目标的产品规则；5+ 普通
   会话及不存在人为数量门槛需要实际验证。系统资源不足仍须明确失败，不能无限承诺容量。
4. **选择、执行、持久身份分开。** backendInstance/runtimeGeneration 过期后，旧响应不能
   改当前选择、清新草稿、恢复审批或控制新进程；稳定 locator 不单独授权 live 操作。
5. **只读历史不授予执行。** `readOnly` 是“不为查看而启动 Pi”，不是给任意路径读权限，
   也不是整个项目的 OS 只读沙箱。已有 parent 历史可读不等于 child 可发言/取消。
6. **共享 workspace 仍共享文件。** cwd/Runtime 隔离不隔离 Git、任意 shell 和外部程序。
   既有工具协调/写租约不能宣传成 OS sandbox；不满足共享工具准入条件时应拒绝或明确受限。
7. **不自动恢复外部副作用。** T3 的 restart continuation/outbox 不构成自动重发 prompt、
   自动批准工具或后台调用模型的授权；pi-GUI 重启先恢复 dormant 记录，显式操作才启动。
8. **不提前释放资源。** dispose/abort 出错、确认不完整时保留退役占用与错误状态；不能为了
   让界面“马上可用”释放原 workspace/native session 的安全约束。
9. **不照搬权限策略或许可结论。** T3 当前所读 `LICENSE` 为 MIT，实质复制仍需保留要求的
   版权/许可；本文只借鉴架构。旧 PI-Desktop 文档记过 LGPL v3，但本轮未恢复其对应源码与
   LICENSE，不能认证 0.23.0 安装 bundle 的许可；不得未经核查复制其实现或引入依赖。
10. **不把静态阅读当实测。** bundle 的 session Map、T3 的 owner 校验只能支持设计判断，
    不替代 pi-GUI 的最终代码审查、故障注入、真实渲染、真实 Pi 或授权模型证据。

## 6. 明确保留的缺口

- PI-Desktop 旧固定 Git SHA 的完整 TS/Rust 源码本轮未恢复，安装包源码提交未知；Host 内部
  持久化/文件锁实现、完整 stale-event predicate、native 分支与远端分支没有完整复核。
- T3 的参考提交是本机可用固定版本，不声称上游最新；本轮没有对整个 T3 做并发安全审计。
- pi-GUI 的协作 diff 尚未冻结。普通菜单统计/导出、侧栏生命周期动作、所有 legacy consumer
  的最终接线要由实现者和独立审查确认，不能由本文的局部阅读背书。
- 本轮未跑产品测试、参考程序、Electron、真实 Pi、外部模型或构建；历史测试来源与最终
  待验收项只在[验收材料](unified-session-runtime-acceptance.md)中记录，不在本文宣布通过。
