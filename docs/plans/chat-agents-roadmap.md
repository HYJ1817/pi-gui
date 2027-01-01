# 统一聊天与多 Agent 协作实施路线图

2026-12-31 · 产品方向已讨论 · 从 `feat/chat-agents@503317d1` 开始，已包含 `main@4bac1b1d`。工作树 `C:\pi-GUI-chat-agents`。开发者按以下依赖和复选框推进，每批先写反例，再实现、验收、复核。原[工作台计划](multi-agent-provider-workbench-plan.md)记录上一批，[当前契约](../agent-platform-chat.md)说明已上线到分支的能力。本文描述目标，不能据此宣称驱动已经可用。

**目标**　始终围绕一个项目、一条对话和一个输入框工作。任意具备对应能力的执行器或专业角色都可主聊。切换能接着做，邀请可单独追问，负责人能自动分工、验收和汇总。Pi 提供完整的原生生态。团队引用和长期团队会话排在最后。

**架构**　沿用原生 JS、Node、Electron、Runtime Registry、Pi RPC 和现有私有账本。逻辑会话串联多个执行段，子任务只保留指向各自原生对话的引用。显示名、图标、模型别名和提示词均不能授予执行资格。复用公共选择器、右侧工作面板和设置行。无新依赖，不修改上游和 Pi 会话格式。

## 1. 起点与产品边界

| 用户看到的操作 | 当前可复用 | 目标和不可混淆的行为 |
| --- | --- | --- |
| 选模型 | `public/agent-selector.js` 的 `agentDirectory` 已分辨服务和驱动。当前仍有多字段表单 | 一个触发器，图标加模型名。展开后左边按 Agent，右边按模型。搜索和收藏能跨 Agent。看目录、切左列、悬停都不执行 |
| 换主 Agent | 独立聊天能保存选择和归属。项目 Pi 会回到原入口。独立 Pi 一次性，Codex 仅续当前兼容段 | 同一输入和可见历史。换主执行者只影响下次发送。运行中的回执写回原轮次，无空白跳转 |
| `@文件` | `public/ui/inline-command-menu.js` 现有文件补全 | 插入路径，保留带空格路径和 `@types/pkg`。不会调用模型或自动上传 |
| `@正在工作的成员` | 原生子代理已能读历史，在服务端允许时继续同一子会话 | 补充原任务。无发送资格显示原因并保留草稿，绝不静默另起任务 |
| `@角色` 或多个角色 | 已有委派、并发和团队审阅 | 建立本次任务的新成员，主 Agent 不变。选中后才能绑定，纯文本和引用中的 `@` 不派工 |
| 侧聊和讨论 | 现有 `openSecondarySurface`、子代理、工作区、Diff、Terminal | 列表、单聊和讨论逐层替换。关闭只隐藏。群里仅主动发言、决策、问题和结果。独立盲审在封存前不可见其他首答 |
| 保存专业角色 | 现有模型、技能、扩展、MCP、工具及项目管理 | 配置引用已有资源。保存对话为角色时只提取可编辑职责和设置，排除私人对话正文、工具输出及凭据 |
| 调度和团队 | 现有团队偏独立评审，尚非通用调度器 | 允许手动、并行和自动分工。一个操作一个有效负责人。团队预设可先在管理和执行中复用，`@团队` 与默认团队会话单独后置 |

参考固定版本 [T3 模型触发器](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/apps/web/src/components/chat/ProviderModelPicker.tsx#L575-L599)、[交接策略](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/apps/server/src/orchestration-v2/Orchestrator.ts#L11741-L11829)、[历史优先级](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/packages/provider-core/src/server/handoffBudget.ts#L427-L473)、[子线程差异](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/docs/user/subagents.md)。参考 Alma [Lead](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/docs/lead.md)、[Swarm](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/docs/swarm.md)、[固定小队](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/website/docs-src/zh/features/legion.md)、[角色配置](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/shared/lib/managedAgents.ts#L10-L35)、[长任务复盘](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/postmortem/609-the-squad-stood-still-and-nobody-was-told.md)。借鉴交互与恢复机制，不复制实现、地图、军衔或独立的频道产品。

## 2. 实施顺序与职责

主线 `P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 → P8`。每步先交付可单独检查的结果。P0 确定布局前不重写正式输入框。P1 的结果保全和 P2 的目录投影可以在原型评阅期间独立推进。扩展驱动逐个取得资格，不能因一个外部 CLI 缺失阻塞已可用的 Pi 和 Codex。P8 排在前面各项验收之后。

| 阶段 | 交付物 | 用户如何判断通过 |
| --- | --- | --- |
| P0 | 可交互视觉原型、截图和操作脚本 | 在普通、协作、设置之间走一遍，确认密度和手感 |
| P1 | 委派结果及清理状态分离 | 已完成的答案不会因清理失败消失，重试不重新执行 |
| P2 | 同一主输入框、模型选择和时间线 | 同名模型分得清，切换后草稿、滚动和旧消息仍在 |
| P3 | 自动交接和受控回查 | Pi → Codex → Pi 能继承已改要求、验证结果和待办 |
| P4 | 专业角色、项目偏好、真实执行资格 | 配置一次后可用于主聊和委派，能力缺失能解释 |
| P5 | 邀请、并行、原生子任务、右栏 | 可从同一个入口追问、停止、查看和带回结果 |
| P6 | 团队预设、隔离开发、独立验收 | 任务不争写，失败者可返工，完成者不重跑 |
| P7 | 主 Agent 自主调度、恢复和汇总 | 重启、卡住、切换负责人后仍然单人负责、结果可追踪 |
| P8 | 最后开放团队引用和长期会话 | 临时邀请与长期绑定互不污染，旧会话仍能打开 |

### P0　先看真实尺寸和交互

以下只标记离线原型已实现并通过浏览器检查。布局仍待用户评阅，演示数据和操作不代表生产功能。

- [x] 在 `prototype/chat-agents/` 建离线页面、演示数据、交互和渲染脚本。读取 `public/tokens.css`、`public/ui/icons.js`、公共 Picker 和现有字体。只使用虚构项目、线程和能力，禁止调用产品 API。原型及截图不进客户端包。
- [x] 先验证默认聊天。普通状态没有常驻协作卡片、权限开关或四个字段。图标在悬停和无障碍名称里说明执行器。推理仅在有真实档位时呈现。右栏关闭时主区居中。
- [x] 再验证选择器和交接。模型跨组搜索、收藏、同名来源、空结果、方向键、Enter、Esc、焦点返回。演示 A→B→A，标记首交接或增量，旧消息归属不变。交接说明按需打开。
- [x] 演示 `@` 文件、原成员和新角色、并行摘要、成员列表、单聊、团队讨论。成员列表双行，重要问题优先，点击进入详细视图。保持每个输入框草稿。缩窄时右栏改为独立覆盖视图，退出恢复主输入焦点。
- [x] 演示自定义角色与团队分工设置，沿用扁平行。提供中英、深浅和窄窗对照。固定团队只演示配置，不开放团队聊天入口。
- [x] 运行 `node prototype/chat-agents/verify.cjs`，以 Chrome 实际指针、键盘、视口命中、截图验证关键路径。交付可打开预览及证据，先根据评阅调整，再将视觉方案接入主界面。

### P1　先修复普通委派清理覆盖结果

- [x] 在 `tests/agent-delegations.cjs`、`tests/agent-platform-http.cjs` 或对应既有离线套件构造原生成功、释放拒绝、第二次清理成功。先证明当前丢答或状态误报。核对团队已通过的相邻路径。
- [x] 沿 `server/agent-platform/dispatch.js` → `server/agent-delegations/index.js` → `ledger.js` 保留校验后的结果和原实例清理句柄。执行结果、是否可继续以及清理状态分别保存。释放未确认不可重派、覆盖旧实例或复用资源。重试只能调用原清理操作。
- [x] 验证失败、取消、提交结果未知、清理重试并发、工作区重绑与进程重启。重启后内存句柄丢失仍保留结果并明确待核查。`node tests/agent-delegations.cjs`、`node tests/agent-delegations-recovery.cjs`、`node tests/agent-platform-http.cjs`、`node tests/agent-teams.cjs`。失败前后的原生发送次数都应为 1。

### P2　统一目录和主聊天

本批已从 Classic 和 Runtime 模型菜单接入独立聊天。项目 Pi 和独立聊天各自保留输入区、材料和历史，仍需完成统一时间线与原位切换。实测与限制见[本地验收](../agent-workbench-acceptance.md)。

- [x] 先给 `tests/agent-workbench-ui.cjs` 添加同模型跨驱动、同驱动跨服务、缺失授权和目录重复的用例。`public/agent-selector.js` 的 `agentDirectory` 是可选组合的来源，新增 `public/agent-model-list.js` 只做可见分组、收藏和搜索投影，保留原键和选择对象。服务名仅在重名时常显。模型、实例和项目域不能靠显示名反查。
- [x] 在 `public/ui3-model-picker.js` 和 `public/ui3-model.css` 扩展现有模型弹层，沿用 `ui/popover.js`、真实推理级别和现有 Pi 回读。输入框显示图标和模型，同时为读屏保留完整名称。现有 Pi 用户无需启用独立执行环境。历史收藏失效时可管理，不能自动选中替代模型。
- [ ] `public/chat-agents.js`、`agent-project-pi.js`、`agent-conversations.js` 负责当前草稿、选择和请求代次。`public/runtime-conversation.js` 与 Classic 复用同一桥接。先做单一路由判定，再提交一次。项目 Pi 走原生 RPC，隔离执行走已有服务。选择本身不发送消息，不复制附件，不切换页面。
- [ ] 由逻辑聊天持有排序和执行来源。旧数据原位可读。新消息在受理时冻结选择，流式事件绑定原 turn，迟到回执不能改变新草稿。失效时保持输入，明确提示，不自动换代理。项目 A/B、分支、重启、运行中切换、无可用驱动均验证。
- [ ] `node tests/ui3-model.cjs`、`node tests/ui3-composer.cjs`、`node tests/agent-workbench-ui.cjs`、`node tests/agent-platform-chat-shell.cjs`。在两种界面点击模型、回读、发送、取消和重新进入。检查项目 Pi 与隔离 Pi 的权限差异可辨。

### P3　跨执行器上下文交接

本批已验证独立聊天内的 Codex 与隔离 Pi 双向交接，支持预览、续接、增量补回、重建和重置。交接限定在该聊天内的已完成消息，按实际传输字节限额。下列项目上下文、模型窗口估算和跨来源回查仍保留为后续目标。

- [x] 新增 `server/agent-platform/handoff.js` 负责选择与预算，`conversations.js`、`segments.js` 和 `journal.js` 持有源分支、目标原生段、已覆盖轮次与交接回执。先在 `tests/agent-workbench.cjs` 验证同段续接、首次跨段、切回增量、目标失效时重建。在核对发送时生成预览，确认时重新核验。打开和预选没有外发。
- [ ] 确认同一原生段可续接时优先续接。新目标选取原始需求、最新纠正、约束、已完成与待办、工作树和验证摘要、子任务引用、近期回复。回到可验证的旧段仅补它未见部分。一次性 Pi 不伪造原生续接。目标不支持时显式提示受限，不能静默丢历史。
- [ ] 预算按目标模型可用窗口扣除本次输入、系统指令和输出预留。优先完整消息，记录省略范围和可回查引用。必要要求超限时提示缩减或定向选择，禁止悄悄截断用户最后修正。历史作为历史，不能重放工具或把旧指令变成新授权。
- [ ] `server/agent-history.js` 与既有 `gui_history_search/read` 只在原身份和分支范围回查。附件原件、私密推理、凭据和原始工具载荷不自动交接。已批准范围内自动进行，实际跨出授权服务、项目或材料边界才提示。交接失败保留草稿，不推进已读位置。
- [ ] `node tests/agent-platform-conversations.cjs`、`node tests/agent-workbench.cjs`、`node tests/agent-history.cjs`、`node tests/agent-platform-http.cjs`。覆盖 A→B→A 双返回顺序、并发修正、历史压缩、服务变化、重复 commandId、分叉后引用失效和断电。断言实际驱动输入与调用次数，不只看页面历史。

### P4　专业 Agent、项目能力和外部驱动

已接入项目角色管理、版本冲突、引用和项目偏好，详情见[本批验收](../agent-collaboration-acceptance.md)。已授权的隔离 Pi 和 Codex 可执行只读委派。偏好不能增加权限。Claude Code、Gemini CLI、OpenCode 已新增一次性独立聊天和成功回复后的只读委派路径，见[外部驱动验收](../agent-external-acceptance.md)。真实账号资格、角色主聊和扩展能力执行仍待验证或实现。

- [x] `public/agent-profiles.js`、`server/agent-platform/profiles.js`（新增）管理带版本的角色。基本字段为稳定 ID、名称、图标、职责、默认执行器和模型、推理。高级字段引用技能、扩展、MCP、工具、可委派对象、工作环境及预算。只存引用，运行时校验。先测试引用丢失、重名、成环和配置更新不影响已派发任务。
- [ ] 按「模型与供应商、Agent、技能、扩展、MCP、权限与审批、系统」组织现有入口。Agent 下设连接、自定义 Agent、团队、默认行为。保存会话为角色只生成可编辑草案，需主动保存。优先展示常用行。失效引用、加载失败与无配置分开。
- [ ] 受信任项目允许设置完全权限偏好，减少逐步询问。主输入框不增加常驻开关。实际能力取项目授权、驱动资格、角色和上级委派限制的交集。隔离聊天仍无工具。跨域、写回、外发和发布按各自授权执行。已加载、已授权和实际使用分别取证。
- [ ] 对 `server/agents/`、`server/agent-platform/catalog.js`、`qualification.js` 建驱动准入矩阵。先验项目 Pi、隔离 Pi、Codex，再逐个接入 Claude Code、Grok Build、Antigravity、OpenCode、Gemini 等。每个取公开接口的安装/认证、模型枚举、流式事件、原生历史、取消、清理和费用证据。Magpie 上的 Grok 模型不代表 Grok CLI。未取得真实资格时仅在管理页说明。
- [ ] 扩展 `tests/agent-platform-qualification.cjs`、`tests/agent-platform-ui.cjs` 与 `tests/agent-workbench.cjs`，直接用 `node` 运行。验证禁用驱动、权限缩减、伪造模型组合和旧配置恢复。真实安装、账号及付费验证单独记录。

### P5　临时协作和右侧会话

已接入 Runtime 的 `@` 候选、右栏材料确认、批量邀请、追问、单人和整批停止、手动带回。原生子代理继续走已有入口。成员讨论与右栏原生子会话统一导航尚未完成。

- [x] `public/ui/inline-command-menu.js` 沿用文件搜索，在独立 `@` 位置分组展示文件、已在场成员和可邀请角色。保留 IME、路径粘贴和方向键。选择只绑定草稿，编辑破坏标记时解除引用。提交时复核任务、角色版本、项目和父分支，同一成员去重，禁止按文本猜目标。
- [ ] `public/agent-delegations.js`、`agent-task-receipt.js` 映射一次或并行邀请。主对话只更新一条摘要。一个成员失败不清掉其他结果。结果未知先对账。支持停止单人、停止本批、查看过程和带回，关闭面板不隐式停止或消费结果。
- [ ] `public/subagent-conversation.js`、`server/subagents/conversation.js` 复用原生子会话。区分可发送、忙、仅可看、清理中、已失效。未支持忙时追加的驱动先保留草稿，能排队的显示投递回执。用户回答须送达后才移除问题。不可发送时提供回到负责人的操作。
- [ ] 用右栏原工具标签打开列表→单聊或讨论，返回恢复滚动、草稿、焦点和原工具。日志、费用和工具轨迹按需展开，Diff 与终端用已有入口。讨论仅显式发言，定向唤醒，避免成员互相无界触发。盲审在封存前不共享首答。
- [ ] `node tests/native-subagent-conversation.cjs`、`node tests/native-subagent-conversation-ui.cjs`、`node tests/agent-delegations-ui.cjs`、`node tests/agent-platform-chat-shell.cjs`。覆盖多轮追问、切换项目迟到回包、关闭重开、消息重复、同名成员和多成员部分失败。

### P6　团队配置、隔离工作和验收

预设已支持依赖、负责人、目录、并发上限和逐项验收。工作流仅派发只读盲审。隔离预览仍为单独入口，不会自动启动分区开发、竞选或写回。

- [ ] `server/agent-teams/contract.js`、`store.js` 与 `public/agent-teams.js` 扩展版本化成员、职责、依赖、目录范围、验收条件及并发上限。复用已有审阅流程。预设先在设置及任务执行处使用。可选串行、分区并行、独立竞选、逐步审查，竞选必须独立副本。
- [ ] `server/agent-delegations/` 与 `server/agent-integration/` 在启动前核对基线、未提交改动、文件冲突和工作树。重叠写入要重分工、串行或隔离；目录声明不能替代写权限。试合基于指定版本，差异变更使旧确认失效。无隐含提交、合并或发布。
- [x] 为每项保留负责人、命令、证据引用、验收状态、返工关系。原生结束、结果返回、验收通过、用户采纳分别表示。未确认执行不能算成功。仅失败项返工。独立审阅不提前暴露其他成员结论。
- [ ] `node tests/agent-teams.cjs`、`node tests/agent-teams-ui.cjs`、`node tests/agent-integration.cjs`、`node tests/native-subagent-worktrees.cjs`。覆盖依赖成环、同文件并写、脏基线、取消后残留、部分成功、盲审封存、试合后基线漂移。

### P7　自动调度和持续恢复

已按用户保存的任务图调度，可暂停、停止、移交、对账、继续和返工，输出一份分类摘要。启动和续跑均需明确确认。模型自主拆解、无人值守唤醒与提醒尚未接入。

- [ ] 新增 `server/agent-teams/coordinator.js`，使用现有团队存储和任务 ID。拆解目标→核对能力和范围→派工→等待→读取证据→返工或验收→汇总。每批明确负责人和递增代次。手动操作优先，限制嵌套、重试、并发和可执行预算；未知费用不能声称硬限额。
- [ ] 换主聊时保留原工作线程。调度权转移先冻结旧派工，核对未决命令和已投递结果，再更新唯一负责人。新负责人能力不足时保留原负责人并说明。旧回执仍归原任务，旧负责人不能继续发新命令。暂停、停止区别明确，人工停止后不自动唤醒。
- [ ] 投递意图和回执可恢复，未确认不删除，结果未知先对账。恢复时读取未完成任务和待答问题。无人运行且无进展时有界提醒，持续无进展交给用户。每次交接、压缩和新成员开工都保留用户目标及最新约束。只维护一份「需要你 / 进行中 / 已完成」摘要。
- [ ] 在 `tests/agent-teams.cjs` 与 `tests/agent-delegations-recovery.cjs` 注入负责人崩溃、成员完成时负责人忙、重复投递、断网重启、丢确认、超预算与人工停止。每个命令最多一次受理，旧代次无法派工，所有结果和疑问均可定位。

### P8　最后开放团队引用和长期会话

已实现宿主授权下的分支绑定、解绑、删除与冻结版本，并做离线验证。生产宿主未授予绑定资格。前置验收完成前，保持 `@团队` 和新会话默认团队关闭。

- [ ] 仅在 P0–P7 通过相应验收后，在 `public/ui/inline-command-menu.js` 加 `@团队`，在新会话入口加可选默认团队。临时引用只影响本次操作，长期绑定需要明确选择，团队由一名负责人统一回复。侧栏仍是一条会话。
- [x] `server/agent-teams/store.js` 冻结已用预设版本；改名、删除或撤销成员后旧历史可读，下一次执行需重新核定。绑定与解绑不调用模型。
- [ ] 生产入口启用后，验证解除绑定后可继续单人聊天，团队与角色同名时按类型和 ID 定位。
- [ ] `node tests/agent-teams-ui.cjs`、`node tests/agent-platform-chat-shell.cjs` 覆盖临时邀请后普通发送、长期团队重启、解除绑定、删除模板、拒绝循环嵌套和旧历史读取。

## 3. 跨阶段验证和交付

| 风险 | 必须观察到的反例或证据 |
| --- | --- |
| 身份混淆 | A→B→A 两个返回顺序和重启。检查 workspace、owner、branch、原生段与请求代次，不能只比较当前页面标题 |
| 交接失真 | 用合成指令修改早期约束，核对目标输入、历史引用、省略范围、无重复工具执行、无旧分支材料 |
| 重发与早退 | 首答、确认丢失、释放失败分别注入。按实际 driver.turn、清理和投递次数断言，重复命令返回原结果 |
| UI 密度 | 1320×820、700×600，深浅、中英、长名称、缩放、键盘、触屏、焦点还原和减少动画。测量可点区域和遮挡，保留状态截图。所有可见变更遵循[设计规范](../ui/design-system.md) |
| 权限与数据 | 临时 fixture，真实项目只读。禁止显式授权范围外的联网、模型调用和安装。无日志原文、密钥或动态键。跨域交接按[安全边界](../security.md)验收 |

**并行边界**　主界面负责人维护输入、弹层及导航；执行负责人维护身份、段和历史；协作负责人维护委派、回执和团队。`public/app.js`、`runtime-conversation.js`、`server/agent-platform/index.js`、测试链和文档导航由集成人统一修改。团队引用不提前接入。每人仅编辑指定工作树，不覆盖主树的 `docs/research/`。

**退回方式**　原型独立于生产入口。正式 UI 先保留旧入口和原始执行路径，逐项替换后移除重复项。账本只增量演进，未知版本拒绝写，禁止旧程序写入新结构。退回前冻结新派工，核对存量进程、投递和清理，保留项目原生历史及私有账本备份。`PI_GUI_CHAT_AGENTS=0` 只按现有能力关闭真实派发，不当作数据迁移。

**验证边界**　功能分支基线无对应 GitHub Actions 运行。用户已排除本地全量 `npm test`，不通过逐组穷举替代。原型浏览器脚本作为单独视觉专项。新默认套件纳入现有链和生命周期。每批按 [REVIEW](../../REVIEW.md) 完成功能、故障和权限复核，按[验收要求](../acceptance.md)记录通过、失败、未测、证据与回滚。真实驱动、Electron、安装包和完整 CI 分开报告。提交、推送、PR、合并和发布分别按当前授权执行。
