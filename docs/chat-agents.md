# 在聊天里切换 Agent 和协作

基线为 pi-GUI `abf34e66`。目标是从输入区直接选择独立对话或邀请其他 Agent，回到原聊天仍能找到进度和结果。只用 Pi 的人不用配置协作。项目任务保留跨会话查找、定位到本次尝试与管理计划。

## 多 Provider 工作台

当前行为见[独立 Agent 对话](agent-platform-chat.md)，依据见[新版调研](research/t3-code-agent-architecture.md)和[首批实施规划](plans/multi-agent-provider-workbench-plan.md)。后续按[统一聊天与协作路线图](plans/chat-agents-roadmap.md)推进。下文保留早期调研的版本和背景。

Classic 和 Runtime 的模型菜单都可以进入独立聊天。项目 Pi 保留原生工具、扩展和审批，切换时不会自动转移项目会话或材料。独立聊天内可以在 Codex 和隔离 Pi 之间切换，核对历史后继续同一条对话。普通委派的答案与清理状态分开，清理重试不再发起模型请求。

### 角色和邀请

打开项目后进入「设置 → Agent → 角色与团队」，也可以从聊天的 Agent 菜单打开「Agent 角色」。手动填写职责或点击「从当前输入生成草稿」，核对后再保存。这个操作只读取当前项目聊天的输入文字，不提取历史、附件或工具输出。保存角色或设置项目偏好不会授权运行。技能、扩展、MCP、工具、委派对象和预算可声明，当前只读执行器不能满足的约束会阻止邀请。

在已有父会话且具备委派资格的 Runtime 输入框输入独立的 `@`，从菜单选择角色或可追问成员。也可以继续搜索文件。纯文本、复制的名称和路径不会触发委派。可一次选择最多 16 个角色，或单独追问一位成员。提交草稿只会打开右栏。核对接收方、任务和材料，再点击「确认邀请」才会外发，可能产生费用。退出面板不会停止任务。可查看结果，停止单人或本批，手动带回符合条件的结果。已停止者的迟到答复不带回。

### 团队任务

在「团队 → 团队预设 → 任务依赖与验收」配置负责人、任务依赖、材料目录、验收条件、并发上限和尝试次数。每个成员只能读取同一份已确认材料，所选内容须同时符合所有目录限制。负责人是本轮记录的协调人。任务图由用户填写，模型不自行拆解目标，不会获得写权限。暂停仅阻止新派发，永久停止会终止本批。中断后先核对回执，再重新确认继续或返工。原生回执、封存、验收和采纳分别记录。详见[团队流程](agent-platform-teams.md)和[本地验收](agent-collaboration-acceptance.md)。

`prototype/chat-agents/` 是独立的离线演示。运行 `node prototype/chat-agents/verify.cjs` 在临时目录生成页面和 Chrome 证据。演示中的成员讨论、主聊角色切换和固定团队聊天仍未在正式入口开放。

## 早期 T3 Code 源码核对

本次只读检出 [d47ddecd](https://github.com/pingdotgg/t3code/tree/d47ddecd843bea215af1c1d540dc9c0464c559fd)，按调用链核对。以下是借鉴的行为和取舍。没有安装 T3 依赖、执行 T3 或复制其组件。

| 场景 | T3 的实现 | 在 pi-GUI 中的选择 |
| --- | --- | --- |
| 选择对话对象 | [ComposerFooterControls.tsx](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/web/src/components/chat/ComposerFooterControls.tsx#L277-L355) 同时比较实例和模型，退回单选时恢复实例偏好。[ProviderAdapterRegistry.ts](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts#L158-L210) 单独提供续接身份。 | 选择器放在输入区。Pi 和 Codex 分开保存模型、草稿、原生线程。切换只改变可见对话，交接只带用户决定的文字或材料。 |
| 同时选择多个模型 | [ChatComposer.tsx](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/web/src/components/chat/ChatComposer.tsx#L4963-L4975) 把多选限定在草稿。[useComposerSend.ts](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/web/src/components/chat/useComposerSend.ts#L1548-L1565) 和 [chatViewSend.ts](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/web/src/components/chat/chatViewSend.ts#L94) 另起并行线程。 | 用明确的「协作」动作选择成员或团队预设。普通切换、提及、浏览和打开历史不派工，不自动新建 Git 工作树。 |
| 父子关系 | [契约](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/packages/contracts/src/orchestrationV2.ts#L1214-L1235) 分开记录来源、子线程和原生引用。[Orchestrator.ts](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/server/src/orchestration-v2/Orchestrator.ts#L12890-L12950) 关联父任务与子执行。 | 普通委派保留父会话、分支和回执，团队审查沿用封存与证据。只有原所有者能追问、停止、带回。原生子代理继续走原路径。 |
| 进度与详情 | [threadSubagentsPanel.logic.ts](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/web/src/components/chat/threadSubagentsPanel.logic.ts#L133-L171) 区分已投影子项与正在活动的线程。[ThreadSubagentsPanel.tsx](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/web/src/components/chat/ThreadSubagentsPanel.tsx#L157-L166) 按父环境聚焦侧聊。 | 原聊天只显示紧凑摘要，细节用已有右栏。关掉面板不停止工作。返回、失败、未知和带回分开。 |
| 隔离与试合 | [ThreadLaunchService.ts](https://github.com/pingdotgg/t3code/blob/d47ddecd843bea215af1c1d540dc9c0464c559fd/apps/server/src/orchestration-v2/ThreadLaunchService.ts#L2118-L2147) 由宿主按父工作区选择仓库。 | 从工作面板进入已有隔离预览，操作私有副本。切换聊天、切换项目、选择团队都不授予写回或合并权限。 |

## 实施顺序与验收

1. 先打通自用环境。复用本机已配置的 Magpie 和受管进程，支持 Grok。减少逐项目手工启动配置，保留显式配置的作用域。查看历史不启动外部进程。测试默认关闭、项目 A/B、配置变化、恢复和清理。
2. 接入聊天。Classic 和普通会话使用同一个 Agent 入口。独立 Codex 对话共用聊天布局、项目侧栏，切换时保留 Pi 原节点。验证长消息、续聊、切回原草稿、旧响应迟到、未安装与不可用状态。
3. 接入协作。复用现有委派、团队和试合组件与右栏生命周期。委派记录能从原聊天找回。隐藏或重新打开不派发、不消费结果。保留原生子代理和 Planner 的状态来源，减少项目任务和设置里的重复路径。
4. 验收覆盖临时项目、两种返回顺序、跨分支拒绝、外发内容、窄窗与桌面、键盘、主题、缩放和真实模型。记录失败和未验证项。独立功能审查和故障边界审查后按回滚边界提交，通过 PR 的完整 CI 核对最终版本。

权限以用户主动选择的宿主、项目、材料和动作确定。真实验证只发合成问题和临时文件。模型可用、实际派发、完成、带回和人工接受分别取证。

## 切换与恢复验收

- [聊天恢复约定](agent-platform-chat.md#数据和恢复)覆盖草稿、首次启动 Pi 和迟到回执。`node tests/agent-platform-ui.cjs` 检查切到 B 前后两种回包顺序、材料变更、旧检测、团队重读、隐藏标签的许可和独立对话回执。`node tests/agent-platform-http.cjs` 检查派发前及完成后的身份变化和项目失效。
- `node tests/agent-platform-chat-shell.cjs` 使用真实 Chromium 和回环服务。在 700 × 600 窄窗模拟原生分叉，通知仍可见时用 `elementFromPoint` 核对委派菜单项，再实际点击。草稿应可恢复，材料须重新确认，新分支不能出现旧批次。
- 单独授权后可用 `node tests/agent-platform-chat-live.cjs --live --draft --promote` 验证首次启动 Pi 时的真实 Codex 回执。该用例模拟 Pi 身份变化，保留真实模型应答、清理与重启续聊。`node tests/agent-platform-pi.cjs --grok --live-pair --live-teams` 分别验证双人委派与追问、三人独立盲审。两条命令都可能消耗额度。
- Windows 桌面端通过 Electron 的 Node 模式运行 Pi 只读审阅。单文件 SEA 无法把自身当作通用 JavaScript 解释器，该入口停用 Pi 只读审阅。普通 Pi 聊天与 Codex 有各自的启动检查。
