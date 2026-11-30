# 子代理 P1：参考实现源码分析

日期：2026-11-30。范围：源码研究、架构映射和后续方案；没有实现产品功能。配套：[现有架构](subagent-p1-architecture-mapping.md) · [技术设计](subagent-p1-technical-design.md) · [实施计划与验收](subagent-p1-implementation-plan.md)。

## 1. 取证范围与版本

以下均实际获取默认分支源码后阅读，使用固定 SHA 定位，不用 README、截图或设计提案替代实现。这里的“最新”指本次获取时观察到的远端默认分支，不代表其后的上游提交。T3 首次拉取时远端继续前进，因此再次 fetch 并冻结到下表版本。

| 仓库 | 本次固定 commit SHA | 提交时间 | 获取与核验 |
| --- | --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code) | `399e8087a02162d9c8436af704683dc1476abfb1` | 2026-11-30 10:52:39 UTC | shallow clone、再次 fetch main、固定检出；读取 apps/packages，研究路径 `git diff HEAD` 为空 |
| [Pi Coding Agent](https://github.com/earendil-works/pi) | `8bc3b1f06967d72bf3e03456e901bd9c7ae1f147` | 2026-11-30 10:43:48 UTC | shallow clone；获取时 `ls-remote HEAD` 与本地一致 |
| Pi 官方子代理示例 | 与上述 Pi 同一 SHA | 同上 | `packages/coding-agent/examples/extensions/subagent/`，不是独立 npm 扩展仓库 |
| [PI-Desktop](https://github.com/vastsa/PI-Desktop) | `62532ce130a3b03329965ad72e01064b00031062` | 2026-11-30 00:52:16 UTC | shallow clone；获取时 `ls-remote HEAD` 与本地一致 |
| Pi-GUI | `f7fbe339e9503206c6ca6761f6a9774a196b5f11` | 本项目研究基线 | `main` 与 `origin/main` 同步；映射见配套文档 |

参考副本在本机 TEMP 中取得，未纳入项目。T3 初次检出遇到 Windows 长路径问题，恢复为 apps/packages/docs/scripts 的 sparse checkout，再以 `core.longpaths=true` 固定上述提交；研究目录逐项无源码差异。没有执行参考仓库代码、安装其依赖或调用真实模型。源码可证明链路存在，不能替代实际 T3 窗口、供应商或故障场景的运行验收。

## 2. 核心结论：T3 有两条不同的子代理链

**应用托管委派**：Pi 通过 T3 注入的 Extension 调用 `delegate_task`，Extension 转发给 T3 自有 MCP HTTP 服务；后端建立真正的子 thread/run，复用既有运行和持久化体系。**供应商原生／扩展观察**：Pi 已加载的 `subagent` 工具由其扩展自己执行，T3 adapter 把工具 details 与异步 widget 快照投影成子代理记录。后者没有因此自动变成应用托管子线程。[T01](#t01) [T02](#t02) [T04](#t04) [T09](#t09)

不能把这两条链合并描述为“T3 内置了 pi-subagents”，也不能把 Pi 官方示例等同于第三方 `nicobailon/pi-subagents`。本次研究第三方扩展的证据限于 T3 adapter 对其协议的消费；没有以安装在本机的第三方包替代官方示例源码。

### 2.1 能力注入完整链

```text
makePiAdapterV2.openSession
  → materializePiT3McpExtension
  → buildPiRpcLaunch(--mode rpc, --extension <私有桥>)
  → makePiRpcConnection / Pi CLI
  → Extension createMcpClient.connect + listTools
  → pi.registerTool(mcp__t3-code__delegate_task, TypeBox schema)
  → execute → MCP tools/call
  → toolkits/orchestrator/handlers.delegate_task
  → OrchestratorMcpService.delegateTask
  → ThreadManagementService.dispatch(delegated_task.request)
  → Orchestrator.dispatchDelegatedTaskRequest
  → child thread.created + message.dispatch
  → 原有 EffectWorker / RunExecutionService / ProviderSessionManager
```

Pi 仍是独立 RPC 进程，既不是在 T3 进程里直接 `createAgentSession()`，也不是只靠配置原生 `mcp.json`。`buildPiRpcLaunch` 清除继承的 T3 MCP 凭据，再注入当前会话的 endpoint/bearer；Extension 是实际的 HTTP client 和工具注册者。[T01](#t01) [T02](#t02)

桥接源码使用 MCP `initialize`、工具发现和调用；工具 schema 从服务端 JSON Schema 转成 TypeBox。新 Pi 支持 exposure 时，核心工具直接暴露，其余可延迟发现，并处理 `mcp__t3_code__` 别名；旧能力路径直接注册公开工具。模型侧结果来自 MCP content，脚本结构化结果独立，错误传播 `isError`，details 只记 server/tool。[T02](#t02)

`before_agent_start` 将编排说明加入 system prompt 的 section，必要时返回追加后的完整 system prompt。没有改写普通用户文本，因此保留开头 slash command。工具 schema 和提示让模型有能力决定是否调用；没有在这一链路发现“调度层根据任务复杂度自行生出委派”的实现。[T03](#t03)

当前提示实际说普通编码任务不需要 T3 工具；同供应商原生工具与 `delegate_task` 有选择规则；子代理默认自己完成任务，只有任务授权时再委派。因此“用户未逐次点名也能调用”属于模型在工具、提示、项目指令和授权约束下的决策，**不等于 T3 强制所有任务自动拆解**。Pi-GUI 想更积极地自主委派，应制定自己的适量委派提示，不能声称该策略已经由 T3 调度器实现。[T03](#t03)

### 2.2 工具定义与调用边界

| 工具 | 真实输入／输出与约束 |
| --- | --- |
| `orchestrator_capabilities` | 列出实际 provider instances、模型、选项、runtime modes；不是静态模型名表 |
| `delegate_task` | `task`，可选 `title/role/target/isolation/mode/timeoutMs/clientRequestId/runtimeMode/interactionMode`；target 可含 providerInstanceId、driverKind、model、options、远端 environment/project |
| `delegate_task` 返回 | taskId、childThreadId（远端可 null）、childRunId、childNodeId、status、workState、model/executedModel、summary、resultContextTransferId、pending question/approval、waitTimedOut、next 等 |
| `task_status` | 读取 task，不创建新任务；任务权限来自当前 MCP thread scope |
| `task_cancel` | taskId、幂等请求键；校验子树权限后停止关联任务，并处置结果唤醒 |

输入 `isolation` 默认 `shared`，另有 `worktree`；`mode` 默认 `async`，`wait` 最长 45 秒，等待超时**不取消任务**。`clientRequestId` 对应稳定 command ID；重复接受的调用回放 receipt，不再创建一份子代理。服务端还核对当前 MCP 会话是否拥有活跃父 run、项目/provider 是否可用、目标权限是否越过父级。不能把 title、模型传来的 thread ID 或工具名本身当授权。[T04](#t04) [T05](#t05)

### 2.3 创建、上下文、模型与并行

`dispatchDelegatedTaskRequest` 依据 command ID 派生 task node、child thread、child message、turn item 身份。任务记录标记 `origin:"app_owned"`；子 thread 的 lineage 指向父任务，子 run 使用普通 `message.dispatch`。子代理只收到明确 task，不复制父会话历史；spawn context-transfer 是来源关联，并非完整上下文克隆。[T05](#t05) [T06](#t06)

默认 provider instance 和同实例模型继承父 selection；明确 target 可换其他可用 adapter/provider/model，选项经过对应描述符校验。跨 Coding Agent、跨模型是 T3 的应用级能力，依赖其多 adapter registry；Pi-GUI 无须为这个目标复制整层多 Agent 抽象。[T07](#t07)

不同子 thread 可以独立运行；EffectWorker 负责持久 effect 调度和取消，RunExecutionService 订阅并归集 provider 事件。worker 默认 4 是内部 effect worker 数，并不是产品子代理数量上限；源码还让长时间未完成的 effect 让出 claim slot，原运行仍保留自己的 running 记录。不能从该常数推导“最多四个子代理”。[T08](#t08)

递归在数据与生命周期上有子树关系，`stopDelegatedTasks` 会递归处理后代；提示默认要求子代理不再委派。当前检查的本地 `delegate_task` 准入路径没有证实统一硬深度上限；MCP HTTP 中用于报告的 depth 截断不能当作递归准入。不能据此保证任意递归安全，也不能声称递归完全不存在。[T03](#t03) [T05](#t05) [T12](#t12)

### 2.4 生命周期、回传、异常与 Worktree

| 情况 | 源码中的实际行为 |
| --- | --- |
| 创建与运行 | 新 thread/run/执行 node 及父时间线子代理项一起进入应用事件体系；workspace 准备可能先于 provider turn |
| 等待／暂停 | `waiting` 可表示问题、审批或后台等待；`task_cancel` 不是暂停后原地恢复 API。本次未证实通用 OS suspend/resume 工具 |
| 父正常结束当前轮 | 异步子任务可继续；完成通过 delegated completion 计划唤醒父线程，不把父本轮结束直接当作子任务取消 |
| 单独取消 | 读取并校验目标子树；停止子线程与后代，结果 delivery 被 dispose，避免取消后重新唤醒父级 |
| 主线程 Stop | `dispatchThreadStop` 发出关联 `delegated-tasks.stop` effect，`ThreadManagementService.stopDelegatedTasks` 沿 app_owned 子树停止，不等于停止所有无关线程 |
| 进程退出 | Pi adapter 声明原生扩展后台任务随 Pi 进程结束，pending background work 会影响 session 保活。此声明不能证明所有外部脱离进程均被 OS 杀死 |
| 失败／重试 | MCP 请求幂等与 effect outbox 重试、进程绑定 effect 的不可安全重放处理分别存在；不等于任何有文件副作用的失败任务都会自动重跑 |
| 历史恢复 | 子代理 projection 存入数据库，与事件序列、thread snapshot/replay 一起恢复；不是重新解析卡片文字生成子任务 |
| worktree | 解析父 checkout 的实际 HEAD，经 ThreadLaunchService.prepareRun 建立独立 checkout；未提交修改不复制。shared 是共同 checkout，不能当文件隔离 |

依据：[T05](#t05) [T08](#t08) [T10](#t10) [T11](#t11) [T12](#t12) [T13](#t13) [T16](#t16)。

销毁进程与删除历史是两件事。应用级 child 属于后端 ProviderSessionManager 的运行 scope，task_cancel 不等于删除 thread/history。后端 shutdown 遍历现有 provider sessions 调用 releaseEntry，再关闭 session scopes；scope 关闭有超时和晚到收尾记录。重启恢复对丢失原生进程的 provider_native 子项收敛取消，对被切断的 app_owned blocking wait 则转为 completionWake=always，让后续结果走恢复交付。不能从父 Pi 一个进程退出推断独立 app_owned child 已级联停止；正常 Stop 的明确级联见 T11/T12，非正常父进程退出的所有组合未作运行验证。[T20](#t20)

结果回传不是“工具输出一段文本就结束”这么简单。`syncDelegatedParentTask` 的收敛路径读取子 run，生成 `subagent_result` context-transfer，更新父 subagent/node/turn item，再由 `planDelegatedCompletionDelivery` 合并并发完成结果、创建或补充 wake message。delivery 有 pending/claimed/acknowledged/delivered/disposed 等状态；已取消、已归档／删除、已封闭的来源不继续自动唤醒。重复子 run 的结果 transfer 会被识别。[T10](#t10)

worktree 独立的是目录与 index 等工作副本状态；共享 Git common directory 的 refs、部分管理操作和外部 shell 行为仍需额外协调。不能从 T3 具有 worktree 参数推断它提供 OS 沙箱、任意 shell 的事务隔离或自动冲突合并。[T13](#t13)

### 2.5 Pi 扩展原生子代理的观察链

```text
Pi tool_execution_update/end(subagent)
  → Pi adapter emitSubagentTasks(details.results[])
  → emitSubagent(origin=provider_native, childThreadId=null)
  → subagent.updated + turn_item.updated

第三方异步扩展 setWidget("subagent-async", structured snapshot)
  → adapter updateAsyncRun
  → 同一原生观察投影 + background_work.updated
```

这里 task identity 来自父 toolCallId 加 task key。官方示例结果和第三方 async snapshot 不能混为同一协议。`childThreadId:null` 是重要能力边界：不能凭观察到 result 自动创造可继续聊天的应用线程。[T09](#t09)

### 2.6 前端、完整过程和历史链

```text
adapter.events
  → RunExecutionService.ingestDelivered
  → ProviderEventIngestor.ingestNormalized
  → 应用 event store / subagents projection
  → ws.subscribeOrchestrationV2Thread(snapshot/replay/live sequence)
  → orchestrationV2Projection: upsert subagent.updated
  → V2LifecycleRow.SubagentTimelineLink / ThreadRelationshipsControl
  → app_owned childThreadId: SideThreadPane 的原有线程展示
```

[T14](#t14) [T15](#t15) [T16](#t16) [T17](#t17)。

时间线采用紧凑行：头像／状态、名称、进度或结果摘要、耗时和可进入详情的箭头，hover card 补充模型、任务和结果。多任务由 `deriveThreadTurnSubagents` 按当前轮、仍活跃项与稳定时间排序聚合，关系面板提供多个子项和停止动作；不是每项再包一层重边框大卡片。真正完整执行过程来自子 thread 的普通时间线，而不是在父消息里无限追加全部 transcript。[T17](#t17) [T18](#t18)

不同 origin 的动作受能力限制。关系面板的单独停止对 app_owned 开放，对 provider_native 仅有明确供应商能力条件（如 Claude 的强 native ref）；不能宣称 T3 能直接单独取消所有 Pi 扩展子代理。NativeChildWorkDialog 是另一个按需读取的只读详情入口，也不是所有原生子代理都保证拥有完整记录。[T18](#t18) [T19](#t19)

## 3. Pi 公共接口与官方示例

### 3.1 Extension、SDK、RPC 的分工

- `ExtensionAPI.registerTool` 注册 TypeBox schema、执行函数和来源信息；execute 获得 toolCallId、params、AbortSignal、onUpdate、ctx。loader 将工具放入 extension tools 并刷新有效工具集。[P01](#p01)
- `before_agent_start` 可增加提示，`session_start/session_shutdown/agent_settled` 提供生命周期接缝。工具结果 content 用于模型上下文，details 可服务 UI；不能把任意 details 直接暴露到 GUI。[P01](#p01) [P02](#p02)
- `sendMessage` 能将 custom message 注入同一会话；流式期间可 followUp，空闲时 `triggerTurn:true` 开新一轮。`sendUserMessage` 会启动用户消息语义的回合。`appendEntry` 只存扩展 metadata，不进入 LLM。Extension 公开 sendMessage 返回 void，不能把“调用返回”当持久化 ACK。[P02](#p02)
- Pi 的 session v3 是 append-only tree，普通消息嵌在 `entry.message`。SessionManager 持久化工具结果和 custom messages；GUI 不应修改其 schema 或自己追加伪装消息。[P03](#p03)
- SDK `createAgentSession` 可配置 cwd、modelRuntime、model、tools、自定义工具、resourceLoader、sessionManager，适合嵌入，但会让宿主承担这一整套 runtime 生命周期。[P04](#p04)
- RPC 的命令集包含 prompt/steer/follow_up/abort/clear_queue、模型和历史读写，没有“远程注册一个任意工具”或“sendCustomMessage”命令。工具注入仍需 Extension。RPC mode 订阅 AgentSession 事件输出 JSONL，`abort` 等待 session.abort；普通 prompt accepted 也不表示任务完成。[P05](#p05)

### 3.2 官方 subagent 示例真实实现

`examples/extensions/subagent/index.ts` 注册 **一个 `subagent` 工具**，参数是单任务 `agent+task`、`tasks[]` 或 `chain[]`，三种模式互斥；每项可指定 cwd，另有 user/project/both agentScope 和 project agents 信任确认。agent 配置从 Markdown frontmatter 读取，model/tools/systemPrompt 分别影响子进程。[P06](#p06)

`runSingleAgent` 使用本机 Pi invocation，以 `--mode json -p --no-session` 启动独立进程；task 和追加 system prompt 构成其上下文，不复制父 history。agent 未指定 model 时继承 dispatching session 的 provider/model 与 thinking；指定则使用 agent.model。stdout 只收 message_end 的 user/assistant/toolResult 来累计过程、usage 和最终文本；onUpdate 返回 details.results，最终由同一工具结果回父模型。[P06](#p06)

示例真实具有 `MAX_PARALLEL_TASKS=8` 和 `MAX_CONCURRENCY=4`，SIGTERM 后五秒 SIGKILL、spawn/exit/signal/model stopReason 错误区分与临时 prompt 文件清理。它没有给每个任务建立 Pi-GUI conversation/owner、可独立取消的 GUI 控制接口或持久化 child session；`--no-session` 尤其不满足完整历史恢复目标。示例的并发常数不能直接继承为本产品限制。[P06](#p06)

示例给子进程配置 cwd，不创建 Git worktree，不协调多个进程的写入／Git 管理。其进程入口也未在这条路径为所有 ambient extensions 建立产品级递归／能力上限。项目 agent 的信任确认不等于文件系统沙箱。它适合轻量命令式委派对照，不宜作为本产品完整运行体系的第二个进程管理器。[P06](#p06)

## 4. PI-Desktop 辅助对照

不能把当前 PI-Desktop 概括成“另一个 pi --mode rpc GUI”。其常规 `packages/agent-runtime/src/runtime.ts` 直接构建 pi-agent-core `new Agent`，连接 Desktop 自己的 provider、工具和事件体系；另有 `native-pi-session.ts.openRuntime` 使用公开 `createAgentSession` 打开原生 Pi 历史的独立通路，带 trust、文件 lease 和扩展绑定。[D01](#d01) [D02](#d02)

插件 `contributes.agentExtensions` 由 main 的 `registerAgentExtensions` 校验 permission 与插件内路径，真正加载在 agent sidecar；main 不因为插件声明就执行 Extension。可借鉴来源归属、按会话释放和加载／可用证据分离，不复制其 Host/Rust/sidecar／自有 Agent runtime 架构。[D03](#d03)

## 5. 固定源码索引

下列为真实读取的主要证据窗口；同 ID 在配套文档中复用。链接固定到本次 commit，范围不是对整个文件的实现保证。

### T3

- <a id="t01"></a>**T01 启动**：[adapter.ts:474–615](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-pi/src/server/adapter.ts#L474-L615)，`makePiAdapterV2/openSession/startConnection`；[mcpInjection.ts:249–324](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-pi/src/server/mcpInjection.ts#L249-L324)，`buildPiRpcLaunch`。
- <a id="t02"></a>**T02 工具桥**：[mcpExtensionSource.ts:16–200](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-pi/src/server/mcpExtensionSource.ts#L16-L200) 和 [410–553](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-pi/src/server/mcpExtensionSource.ts#L410-L553)，`createMcpClient/registerTools/ensureStarted`。
- <a id="t03"></a>**T03 提示**：[orchestrationInstructions.ts:5–41](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-core/src/server/orchestrationInstructions.ts#L5-L41)；[mcpExtensionSource.ts:579–602](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-pi/src/server/mcpExtensionSource.ts#L579-L602)，`before_agent_start`。
- <a id="t04"></a>**T04 协议**：[orchestratorMcp.ts:102–260](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/contracts/src/orchestratorMcp.ts#L102-L260)；[tools.ts:78–135](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/mcp/toolkits/orchestrator/tools.ts#L78-L135)；[handlers.ts:19–43](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/mcp/toolkits/orchestrator/handlers.ts#L19-L43)。
- <a id="t05"></a>**T05 委派／取消入口**：[OrchestratorMcpService.ts:2970–3250](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/mcp/OrchestratorMcpService.ts#L2970-L3250)，`delegateTask/taskStatus/cancelTask`。
- <a id="t06"></a>**T06 子线程创建**：[Orchestrator.ts:10272–10535](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/Orchestrator.ts#L10272-L10535)，`dispatchDelegatedTaskRequest`。
- <a id="t07"></a>**T07 模型继承／选择**：[OrchestratorMcpService.ts:1745–1889](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/mcp/OrchestratorMcpService.ts#L1745-L1889)，`resolveTarget`。
- <a id="t08"></a>**T08 执行／调度**：[EffectWorker.ts:875–1004](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/EffectWorker.ts#L875-L1004)、[1086–1176](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/EffectWorker.ts#L1086-L1176)；[RunExecutionService.ts:1255–1285](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/RunExecutionService.ts#L1255-L1285) 和 [1814–1855](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/RunExecutionService.ts#L1814-L1855)。
- <a id="t09"></a>**T09 原生观察**：[adapter.ts:1525–1664](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-pi/src/server/adapter.ts#L1525-L1664) 和 [1835–1885](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/provider-pi/src/server/adapter.ts#L1835-L1885)，`emitSubagentTasks/emitSubagent/updateAsyncRun`。
- <a id="t10"></a>**T10 结果／唤醒**：[Orchestrator.ts:15583–15768](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/Orchestrator.ts#L15583-L15768)、[16024–16183](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/Orchestrator.ts#L16024-L16183)、[17474–17514](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/Orchestrator.ts#L17474-L17514)。
- <a id="t11"></a>**T11 Stop**：[Orchestrator.ts:15151–15223](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/Orchestrator.ts#L15151-L15223)；[EffectWorker.ts:748–766](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/EffectWorker.ts#L748-L766)。
- <a id="t12"></a>**T12 子树收尾**：[ThreadManagementService.ts:1815–1913](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/ThreadManagementService.ts#L1815-L1913)。
- <a id="t13"></a>**T13 Worktree**：[ThreadLaunchService.ts:734–972](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/ThreadLaunchService.ts#L734-L972)，workspace provision；[ThreadLaunchService.ts:1779–1856](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/ThreadLaunchService.ts#L1779-L1856)，`prepareRun/scheduleRunPreparation`；父 HEAD 选择见 T05。
- <a id="t14"></a>**T14 事件归一**：[ProviderEventIngestor.ts:578–633](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/ProviderEventIngestor.ts#L578-L633)，`subagent.updated/turn_item.updated`。
- <a id="t15"></a>**T15 前端 reducer**：[orchestrationV2Projection.ts:387–412](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/client-runtime/src/state/orchestrationV2Projection.ts#L387-L412)。
- <a id="t16"></a>**T16 持久化／恢复**：[Subagents.ts:1–28](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/persistence/Migrations/OrchestrationV2/Subagents.ts#L1-L28)；[ws.ts:936–1030](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/ws.ts#L936-L1030)。
- <a id="t17"></a>**T17 行与多任务聚合**：[V2LifecycleRow.tsx:448–638](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/web/src/components/chat/V2LifecycleRow.tsx#L448-L638)；[threadSubagents.ts:33–132](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/packages/client-runtime/src/state/threadSubagents.ts#L33-L132)。
- <a id="t18"></a>**T18 单独停止能力门控**：[ThreadRelationshipsControl.tsx:813–894](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/web/src/components/chat/ThreadRelationshipsControl.tsx#L813-L894)；[ProviderSubagentBar.tsx:19–91](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/web/src/components/chat/ProviderSubagentBar.tsx#L19-L91)。
- <a id="t19"></a>**T19 原生只读过程入口**：[NativeChildWorkDialog.tsx:1–146](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/web/src/components/chat/NativeChildWorkDialog.tsx#L1-L146)。

- <a id="t20"></a>**T20 关停／恢复归属**：[ProviderSessionManager.ts:1588–1624](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/ProviderSessionManager.ts#L1588-L1624)、[3347–3378](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/ProviderSessionManager.ts#L3347-L3378)；[ProviderRuntimeRecoveryService.ts:840–928](https://github.com/pingdotgg/t3code/blob/399e8087a02162d9c8436af704683dc1476abfb1/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts#L840-L928)。

### Pi 与 PI-Desktop

- <a id="p01"></a>**P01 工具／事件 API**：[types.ts:605–696](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/extensions/types.ts#L605-L696)、[1660–1735](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/extensions/types.ts#L1660-L1735)；[loader.ts:300–313](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/extensions/loader.ts#L300-L313)。
- <a id="p02"></a>**P02 注入／持久化语义**：[types.ts:1787–1807](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/extensions/types.ts#L1787-L1807)；[agent-session.ts:2463–2540](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/agent-session.ts#L2463-L2540)。
- <a id="p03"></a>**P03 原生记录形状**：[session-manager.ts:41–67](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/session-manager.ts#L41-L67)。
- <a id="p04"></a>**P04 SDK**：[sdk.ts:48–119](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/sdk.ts#L48-L119)。
- <a id="p05"></a>**P05 RPC**：[rpc-types.ts:20–76](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/modes/rpc/rpc-types.ts#L20-L76)；[rpc-mode.ts:323–350](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/modes/rpc/rpc-mode.ts#L323-L350)、[409–462](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/modes/rpc/rpc-mode.ts#L409-L462)。
- <a id="p06"></a>**P06 官方示例**：[index.ts:38–39](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/examples/extensions/subagent/index.ts#L38-L39)、[362–576](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/examples/extensions/subagent/index.ts#L362-L576)、[580–669](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/examples/extensions/subagent/index.ts#L580-L669)、[768–900](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/examples/extensions/subagent/index.ts#L768-L900)。
- <a id="p07"></a>**P07 限定扩展加载**：[resource-loader.ts:720–755](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/resource-loader.ts#L720-L755)，noExtensions 仍处理显式 CLI extension paths；须对实际运行 Pi 再探测，不能只按版本推断。
- <a id="p08"></a>**P08 会话级模型变更**：[agent-session.ts:2651–2678](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/agent-session.ts#L2651-L2678)、[2780–2805](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/core/agent-session.ts#L2780-L2805)；[rpc-mode.ts:488–509](https://github.com/earendil-works/pi/blob/8bc3b1f06967d72bf3e03456e901bd9c7ae1f147/packages/coding-agent/src/modes/rpc/rpc-mode.ts#L488-L509)，set_model 不传 persist，仅显式 persist 才写全局默认。
- <a id="d01"></a>**D01 Desktop 常规 Agent**：[runtime.ts:2249–2270](https://github.com/vastsa/PI-Desktop/blob/62532ce130a3b03329965ad72e01064b00031062/packages/agent-runtime/src/runtime.ts#L2249-L2270)。
- <a id="d02"></a>**D02 原生 Pi 会话路径**：[native-pi-session.ts:1339–1427](https://github.com/vastsa/PI-Desktop/blob/62532ce130a3b03329965ad72e01064b00031062/packages/agent-runtime/src/native-pi-session.ts#L1339-L1427)。
- <a id="d03"></a>**D03 扩展归属与 sidecar**：[plugin-runtime.ts:3827–3877](https://github.com/vastsa/PI-Desktop/blob/62532ce130a3b03329965ad72e01064b00031062/apps/desktop/electron/main/plugin-runtime.ts#L3827-L3877)；[runtime/sidecar.ts:390–475](https://github.com/vastsa/PI-Desktop/blob/62532ce130a3b03329965ad72e01064b00031062/apps/desktop/electron/main/runtime/sidecar.ts#L390-L475)。

## 6. 证据限制

本报告没有真实 T3 UI 截图或模型执行证据；UI 结论属于组件及状态流源码分析。没有把 T3 设计文档、测试名称或本机第三方扩展运行行为追认为 T3 产品能力。未证实的通用暂停、硬递归上限、所有原生子代理的独立取消／完整 transcript、任意 shell 的文件系统隔离均保持未验证。
