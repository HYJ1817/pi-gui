# T3 Code 多执行器工作台调研

核对 [官方仓库](https://github.com/pingdotgg/t3code) 时 main 为 [f5923bde](https://github.com/pingdotgg/t3code/commit/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd)。下文固定链接对应此快照。部分固定源码请求限流，另查的官方 main 以浮动链接标明。未运行 T3 Code。

## 源码和官方文档确认的行为

1. [providerInstance.ts](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/packages/contracts/src/providerInstance.ts) 区分驱动种类与实例 ID。实例有显示名、驱动、启用、环境、usageAccess 和具体配置。[ProviderInstanceRegistry](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/ProviderInstanceRegistry.ts) 对账并保留不可用实例，服务端解析秘密引用。[driver.ts](https://github.com/pingdotgg/t3code/blob/main/packages/provider-core/src/server/driver.ts) 将认证、工作目录快照、连续性身份和执行适配器归入实例。
2. [ProviderRegistry](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/apps/server/src/provider/ProviderRegistry.ts) 汇总快照、刷新单实例并流式通知。[server.ts](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/server.ts) 区分 ready、warning、error、disabled 和 authenticated、unauthenticated、unknown。模型有 slug、名称、子提供方与可缺省能力。工作区还有技能、命令和选项。[ACP 文档](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md) 区分内置驱动与外部协议，认证可由 Agent 管理，用量可缺失。
3. [ModelPickerContent](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/apps/web/src/components/chat/ModelPickerContent.tsx#L395) 按实例组织模型，另有[跨实例搜索排名](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/apps/web/src/components/chat/ModelPickerContent.tsx#L719)。[ComposerFooterControls](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ComposerFooterControls.tsx) 比较实例和模型，规范化并记忆模型选项。[ModelSelection](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/packages/contracts/src/modelSelection.ts) 保存 instanceId、model 和可选 options，兼容旧 provider。推理参数依赖相应能力。
4. [Thread](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/packages/contracts/src/orchestrationV2.ts#L632) 有当前选择，[Run](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/packages/contracts/src/orchestrationV2.ts#L996) 有本次选择，[Subagent](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/packages/contracts/src/orchestrationV2.ts#L1220) 也可带选择。Run 记录不足以独立证明远端实际用的模型。已有线程切换有[交接能力位](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/packages/contracts/src/orchestrationV2.ts#L387)及 [ChatView.logic](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/ChatView.logic.ts) 限制。[输入框说明](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/docs/user/composer.md#L61) 说明跨提供方不能续原生历史时会交接部分上下文。交接排除附件和内部推理。提及模型与直接改选是两种操作。
5. [子代理说明](https://github.com/pingdotgg/t3code/blob/main/docs/user/subagents.md) 描述子任务与权限继承。并行编辑可选独立 worktree，未提交内容不会自动复制，共用目录则可能编辑同一文件。子任务权限受父项限制，父停止会传播，原生子代理可只读投影。[Pi 说明](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-pi.md) 包含原生会话、扩展、技能、模型认证及 delegate_task 子线程。工具权限不能提供操作系统级隔离。
6. [ThreadLaunchService](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/orchestration-v2/ThreadLaunchService.ts) 处理根目录和工作树。[ProviderSessionManager](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/orchestration-v2/ProviderSessionManager.ts) 区分原生线程、选择、运行策略和环境。[ProviderAdapter](https://github.com/pingdotgg/t3code/blob/main/packages/provider-core/src/server/ProviderAdapter.ts) 传递 cwd、审批、沙箱和模式上限，区分完成、中断、取消、失败、线程去向和后台任务丢失。协议有[重试次数和延迟](https://github.com/pingdotgg/t3code/blob/f5923bdea434ba6f1637f0c27a3c5b6e8722e0bd/packages/contracts/src/orchestrationV2.ts#L2108)。
7. 从输入到回执的链路如下。各模块分别可查 [ws.ts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/ws.ts)、[EventSink](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/orchestration-v2/EventSink.ts) 与上面的 Registry 和 Adapter。

```text
配置快照和变化 → 输入框选择 → WS launchThread(commandId, modelSelection, 模式, 工作区策略, 消息)
→ ThreadMessageIntake → 编排和 Provider 执行 → 原生事件 → 领域事件和前端投影
命令提交 → EventSink 按 commandId 去重 → 事务内事件、投影、outbox 和命令回执
```

accepted 表示命令已受理，最终状态还要看执行事件。两条链路描述职责，不规定所有事件的抵达顺序。

## 结构推断与未知

从驱动和子线程契约推断，Agent 常指具体执行器或子任务角色。未确认通用的独立人格目录、任意执行器与任意模型的交叉组合、每个驱动一致的超时和费用硬上限。也未确认统一团队盲审、部分成功聚合或所有任务失败时自动恢复的产品协议。不能据此推断这些能力一定缺失。

## Pi GUI 决策

借鉴实例和模型分离、按次保留配置、服务端裁决与命令去重。这里 Codex、Pi 可共用经本机 Magpie 提供的 Grok 路由。Grok 路由不证明 Grok Build CLI 可用。已有项目 Pi 归 Runtime Registry 和 Pi RPC 管理，独立聊天另用受限资格。切换时保留本地时间线，跨执行器不默认转送历史。委派、并行和团队保留现有材料确认、角色和清理屏障。具体组合校验、审阅聚合和回执投影由本项目定义，见[工作台规划](../plans/multi-agent-provider-workbench-plan.md)。
