# 统一聊天与多 Agent 协作实施路线图

更新于 2027-01-02，按 `main@2ddc29d2` 核对。[PR #205](https://github.com/HYJ1817/pi-gui/pull/205) 和 [PR #206](https://github.com/HYJ1817/pi-gui/pull/206) 已合并。早期设计见[工作台计划](multi-agent-provider-workbench-plan.md)，当前操作见[主聊天](../agent-platform-chat.md)和[角色与团队](../chat-agents.md)。

## 1. 当前进度

**主聊天已可用。** 在同一个输入框切换执行器、继续会话和交接文本都已接入。团队目前可以按用户配置的任务图做只读审阅。让主 Agent 自主拆解目标、安排多人开发和汇总交付仍是后续目标。

| 阶段 | 状态 | 已交付 | 剩余工作 |
| --- | --- | --- | --- |
| P0 交互原型 | 已完成 | 离线原型、截图和浏览器交互验证 | 无，原型演示的功能另行验收 |
| P1 委派结果 | 已完成 | 清理失败保留答案，重试清理不会重复执行 | 无 |
| P2 统一主聊天 | 基本完成 | 两栏选模型、底部推理滑杆、跨来源搜索、同一草稿与时间线 | 跨 Agent 模型收藏 |
| P3 上下文交接 | 部分完成 | 原生会话续接、跨执行器文本交接、切回 Pi 增量补充 | 按模型窗口分配上下文，交接关键任务信息，按来源回查 |
| P4 角色与驱动 | 部分完成 | 项目 Pi 和四种外部 CLI 主聊、提供方设置、项目角色管理 | 角色主聊与能力调用、设置入口整理、驱动实测 |
| P5 邀请与侧聊 | 部分完成 | Runtime 邀请、追问、停止、手动带回 | Classic 邀请、右栏统一进入子会话、成员讨论 |
| P6 团队与验收 | 部分完成 | 团队预设、依赖、只读盲审、逐项验收与返工 | 分区并行开发、独立方案竞选、试合与写回接入团队流程 |
| P7 调度与恢复 | 部分完成 | 按用户任务图调度、暂停、转交、恢复核对和汇总 | 主 Agent 自主拆解、派工、持续跟进和无进展提醒 |
| P8 长期团队 | 正式入口未开放 | 已离线验证团队绑定、解绑和版本冻结 | `@团队`、新会话默认团队、负责人统一回复 |

**范围变更 · 2027-01-02**　已取消旧独立聊天记录迁入。旧工作台的 `agent-conversations` 记录保留原位，不导入主聊天，也不新增展示入口。这项工作已从 P2 待办及验收条件中移除。项目 Pi 原生历史与当前 `agent-primary` 会话的读取和恢复照常保留。

### 验收依据

- [PR #206 检查](https://github.com/HYJ1817/pi-gui/actions/runs/53225722154)（`be720fef`）和[合并后 main 检查](https://github.com/HYJ1817/pi-gui/actions/runs/53228272630)（`2ddc29d2`）均通过 10/10 项，七组共 525/525 条测试命令。仅覆盖对应提交已纳入 CI 的范围。
- [主聊天验收](../agent-primary-acceptance.md)记录了 Classic 与 Runtime 的六组浏览器布局。PR #206 修复后，Windows 打包应用启动及重启检查通过 33/33，使用临时项目和离线替身。
- [真实模型专项](../agent-primary-acceptance.md#真实模型专项)曾以 WorkBuddy 和小浣熊分别验证 Codex、Claude Code、Gemini CLI，Pi 父会话使用测试替身。OpenCode 真实模型和完整桌面真实账号流程仍待验证。
- [工作台验收](../agent-workbench-acceptance.md)记录 P0、P1 和早期独立工作台的结果。[协作验收](../agent-collaboration-acceptance.md)记录 P4–P8 的角色、邀请、只读团队流程与离线绑定。各报告中的分支、版本和未测项对应各自批次。

## 2. 分阶段清单

勾选项表示在所写范围内已实现，未勾选项列出剩余实现或验收工作。P2 的收藏和 P3 的交接可以分别推进。各驱动逐个核验，P8 的正式入口在前置阶段验收后开放。

**架构**　沿用原生 JS、Node、Electron、Runtime Registry、Pi RPC 和现有私有账本。逻辑会话串联多个执行段，子任务只保留指向各自原生对话的引用。显示名、图标、模型别名和提示词均不能授予执行资格。复用公共选择器、右侧工作面板和设置行，不修改上游和 Pi 会话格式。

### P0　先看真实尺寸和交互

以下勾选项仅适用于[离线原型](../../prototype/chat-agents/)。成员讨论、角色主聊等演示的正式进度见 P4–P8。

- [x] 在 `prototype/chat-agents/` 建离线页面、演示数据、交互和渲染脚本。读取 `public/tokens.css`、`public/ui/icons.js`、公共 Picker 和现有字体。只使用虚构项目、线程和能力，禁止调用产品 API。原型及截图不进客户端包。
- [x] 先验证默认聊天。普通状态没有常驻协作卡片、权限开关或四个字段。图标在悬停和无障碍名称里说明执行器。推理仅在有真实档位时呈现。右栏关闭时主区居中。
- [x] 再验证选择器和交接。模型跨组搜索、收藏、同名来源、空结果、方向键、Enter、Esc、焦点返回。演示 A→B→A，标记首交接或增量，旧消息归属不变。交接说明按需打开。
- [x] 演示 `@` 文件、原成员和新角色、并行摘要、成员列表、单聊、团队讨论。成员列表双行，重要问题优先，点击进入详细视图。保持每个输入框草稿。缩窄时右栏改为独立覆盖视图，退出恢复主输入焦点。
- [x] 演示自定义角色与团队分工设置，沿用扁平行。提供中英、深浅和窄窗对照。固定团队只演示配置，不开放团队聊天入口。
- [x] 运行 `node prototype/chat-agents/verify.cjs`，以 Chrome 实际指针、键盘、视口命中、截图验证关键路径。

### P1　先修复普通委派清理覆盖结果

- [x] 在 `tests/agent-delegations.cjs`、`tests/agent-platform-http.cjs` 或对应既有离线套件构造原生成功、释放拒绝、第二次清理成功。先证明当前丢答或状态误报。核对团队已通过的相邻路径。
- [x] 沿 `server/agent-platform/dispatch.js` → `server/agent-delegations/index.js` → `ledger.js` 保留校验后的结果和原实例清理句柄。执行结果、是否可继续以及清理状态分别保存。释放未确认不可重派、覆盖旧实例或复用资源。重试只能调用原清理操作。
- [x] 验证失败、取消、提交结果未知、清理重试并发、工作区重绑与进程重启。重启后内存句柄丢失仍保留结果并明确待核查。`node tests/agent-delegations.cjs`、`node tests/agent-delegations-recovery.cjs`、`node tests/agent-platform-http.cjs`、`node tests/agent-teams.cjs`。失败前后的原生发送次数都应为 1。

### P2　统一目录和主聊天

- [x] Classic 和普通 Runtime 共用原输入框与时间线。左栏选来源、右栏选模型，推理滑杆在下方。支持跨来源搜索，按执行器区分同名模型。浏览目录或切换来源不发送消息。
- [x] 主聊天只显示一个项目 Pi。Codex、Claude Code、Gemini CLI 和 OpenCode 在当前项目使用原生 CLI。切换保留草稿和旧消息，已受理请求按原执行者结算，迟到回执不覆盖新草稿。选择失效时保留输入，不自动改用其他模型。
- [x] 已验证模型和档位回读、切换与发送、停止、重启恢复和分支归属。回归入口包括 `tests/ui3-model.cjs`、`tests/ui3-composer.cjs`、`tests/primary-agent-chat.cjs`、`tests/agent-platform-chat-shell.cjs` 和 `tests/empty-session-electron.cjs`。
- [ ] **跨 Agent 模型收藏。** 在现有两栏菜单收藏和取消收藏不同来源的模型，与「最近使用」分开。重开后保持收藏，同名模型可区分来源，失效项可移除且不会选中替代模型。复用 `public/agent-selector.js` 的目录标识和 `public/agent-model-list.js` 的收藏筛选，在 `public/ui3-model-picker.js` 接入并补回归。

### P3　跨执行器上下文交接

- [x] 同一执行器可续接原生会话。切换时按核实过的项目、分支和轮次交接完整问答。切回 Pi 只补它尚未收到的内容。各执行器保留自己的原生会话 ID。
- [x] `server/agent-platform/primary.js` 和 `handoff.js` 目前按 1 MiB 的 UTF-8 输入空间安排当前消息与历史，优先保留当前输入，按整轮省略并提示数量。工具输出、私密推理和附件原件不会自动随历史转发。
- [ ] 按目标模型的可用上下文窗口预留系统指令、当前输入和输出空间。交接原始需求、最新修正、约束、已完成与待办、工作树和验证摘要、子任务引用及近期回复。关键要求放不下时明确提示，不能静默丢弃。
- [ ] 用 `server/agent-history.js` 和 `gui_history_search/read` 在原身份与分支范围回查省略内容。授权范围内自动交接，超出已授权的服务、项目或材料范围时提示用户。交接失败保留草稿和已读位置，历史不得重放工具或产生新授权。
- [ ] 在 `tests/agent-native-host.cjs`、`tests/agent-platform-conversations.cjs`、`tests/agent-history.cjs` 和 `tests/agent-platform-http.cjs` 核对新策略。覆盖 Pi → Codex → Pi、并发纠正、压缩、分支失效、重启和重复命令，检查实际输入及发送次数。

### P4　专业 Agent、项目能力和外部驱动

- [x] 本地修复，尚未合并。提供方设置读取 Codex 的实际账户类型、项目配置和模型档位。项目 Pi 区分当前会话、草稿预览和未运行历史的项目默认值。当前范围和验证见[主聊天验收](../agent-primary-acceptance.md)。
- [x] 「设置 → 智能体提供方」支持查看状态、调整菜单显示，也可为 Claude、Gemini 和 OpenCode 配置自定义模型。Claude 和 Codex 可按所选模型的能力调节推理强度。主聊天和普通任务使用 CLI 支持的完整权限。项目 Pi 启动时尊重已保存的拒绝和全局 `never`，不写入持久信任。
- [x] `public/agent-profiles.js` 与 `server/agent-platform/profiles.js` 支持项目角色、版本冲突检测、能力引用和项目偏好。可从当前输入生成职责草稿并手动保存。符合条件的角色可参与只读委派。
- [ ] 支持直接选择专业角色主聊，按角色配置实际调用技能、扩展、MCP、工具和委派对象，区分配置、加载和实际使用。主聊天的完整权限不会自动授予只读委派或团队审阅。
- [ ] 整理 Agent 设置中的连接、自定义角色、团队和默认行为入口，区分未配置、引用失效与加载失败。保存会话为角色时只提取可编辑的职责和设置，排除历史正文、工具输出及凭据。
- [ ] 逐项补齐驱动的安装、认证、模型枚举、流式事件、原生历史、取消、清理和费用证据。核验 OpenCode 真实模型及完整桌面流程。Grok Build、Antigravity 等原生驱动单独核验，使用 Magpie 的 Grok 模型不代表已接入 Grok CLI。
- [ ] 在 `tests/agent-platform-qualification.cjs`、`tests/agent-platform-ui.cjs` 和 `tests/agent-workbench.cjs` 补角色主聊的失效引用、权限变化、伪造模型组合及旧配置恢复用例。

### P5　临时协作和右侧会话

- [x] 已有父会话且具备委派资格的 Runtime 可用 `@` 选择文件、在场成员或可邀请角色。只有从菜单选定才绑定成员，纯文本、带空格的文件路径和 `@types/pkg` 不派工。编辑破坏标记时解除绑定。
- [x] 在右栏核对任务、材料和成员后确认邀请，主 Agent 保持不变。可批量邀请、追问可续成员、停止单人或整批、手动带回结果。关闭面板不停止任务。原生子代理仍有自己的入口。
- [ ] 补齐 Classic 邀请，统一主对话中的批次摘要。成员部分失败时保留其他结果，结果未知先对账。复用 `public/agent-delegations.js` 和 `public/agent-task-receipt.js`。
- [ ] 将原生子会话接入同一右栏。区分可发送、忙、仅可看、清理中和失效状态。不能追加时说明原因并保留草稿，可以排队时显示投递回执。追问继续原任务，确认送达后才移除待答问题。
- [ ] 支持从成员列表进入单聊或讨论，返回恢复滚动、草稿、焦点和原工具。日志、费用和工具轨迹按需展开，Diff 与终端用已有入口。讨论只展示显式发言，定向唤醒成员，盲审封存前不共享首答。
- [ ] 在 `tests/native-subagent-conversation.cjs`、`tests/native-subagent-conversation-ui.cjs`、`tests/agent-delegations-ui.cjs` 和 `tests/agent-platform-chat-shell.cjs` 验证统一入口。覆盖多轮追问、切换项目后迟到回包、关闭重开、重复消息、同名成员和部分失败。

### P6　团队配置、隔离工作和验收

- [x] [团队预设](../agent-platform-teams.md)支持负责人、任务依赖、材料目录、验收条件、并发上限和尝试次数。当前流程只派发只读盲审，成员读取同一份已确认材料。
- [x] 独立意见封存后逐项验收，区分原生结束、结果返回、验收通过和用户采纳。返工保留前次尝试及证据，已成功项不重跑。
- [ ] 将独立的[隔离预览](../agent-platform-integration.md)接入团队流程，支持串行、分区并行开发、独立副本竞选和逐步审查。把目录约束与实际写权限分别核对。
- [ ] 多人开发前核对基线、未提交改动、文件冲突和工作树。重叠写入要重分工、串行或隔离。试合基于指定版本，差异变更使旧确认失效。写回、提交、合并和发布分别授权。
- [ ] 在 `tests/agent-teams.cjs`、`tests/agent-teams-ui.cjs`、`tests/agent-integration.cjs` 和 `tests/native-subagent-worktrees.cjs` 验证组合流程。覆盖依赖成环、同文件并写、脏基线、取消后残留、部分成功、盲审封存和试合后基线漂移。

### P7　自动调度和持续恢复

- [x] `server/agent-teams/coordinator.js` 已按用户保存的任务图调度，记录唯一负责人、代次与命令回执。支持暂停、停止、移交、核对未决结果、继续、返工和分类汇总。启动和续跑仍需确认。
- [ ] 由主 Agent 拆解目标、核对能力和范围、派工、等待、读取证据、决定返工或验收并汇总。明确重试、并发、嵌套和可执行预算，未知费用不承诺硬上限。
- [ ] 衔接主聊切换与负责人交接。保留工作线程，移交前冻结旧派工并核对未决命令。新负责人能力不足时保留原负责人并说明，旧回执仍归原任务。
- [ ] 恢复未完成任务和待答问题，支持后台唤醒和无进展提醒，人工停止后不自动唤醒。交接、压缩和新成员开工时保留用户目标及最新约束，维护一份「需要你 / 进行中 / 已完成」摘要。
- [ ] 在 `tests/agent-teams.cjs` 与 `tests/agent-delegations-recovery.cjs` 注入负责人崩溃、成员完成时负责人忙、重复投递、断网重启、丢确认、超预算与人工停止。每个命令最多一次受理，旧代次无法派工，所有结果和疑问均可定位。

### P8　最后开放团队引用和长期会话

- [x] 离线验证已覆盖宿主授权下的分支绑定、解绑、重启和预设版本冻结。修改或删除预设后，旧快照仍可读。绑定和解绑不调用模型。生产宿主尚未授予 `canBindTeams`。
- [ ] 仅在 P0–P7 通过相应验收后，在 `public/ui/inline-command-menu.js` 加 `@团队`，在新会话入口加可选默认团队。临时引用只影响本次操作，长期绑定需要明确选择，团队由一名负责人统一回复。侧栏仍是一条会话。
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

**退回方式**　退回前冻结新派工，核对存量进程、投递和清理，保留项目原生历史及私有账本备份。未知账本版本拒绝写入。`PI_GUI_CHAT_AGENTS=0` 可关闭外部派发与自动交接，保留项目 Pi 和磁盘记录。

**验证边界**　按[测试政策](../testing.md#测试执行政策)、[审查规则](../../REVIEW.md)和[验收要求](../acceptance.md)记录通过、失败、未测、证据与回滚。真实驱动、Electron、安装升级和完整 CI 分开报告。当前不在本地运行全量 `npm test` 或等价分组。提交、推送、PR、合并和发布分别按当次授权执行。

## 4. 设计参考

参考固定版本 [T3 模型触发器](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/apps/web/src/components/chat/ProviderModelPicker.tsx#L575-L599)、[交接策略](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/apps/server/src/orchestration-v2/Orchestrator.ts#L11741-L11829)、[历史优先级](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/packages/provider-core/src/server/handoffBudget.ts#L427-L473)、[子线程差异](https://github.com/pingdotgg/t3code/blob/f00fdfdd89cd31d163a3d894aa5915e418456b58/docs/user/subagents.md)。参考 Alma [Lead](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/docs/lead.md)、[Swarm](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/docs/swarm.md)、[固定小队](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/website/docs-src/zh/features/legion.md)、[角色配置](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/shared/lib/managedAgents.ts#L10-L35)、[长任务复盘](https://github.com/yetone/alma/blob/aa32d98937f0d292776dc9506bc61e6d6f725583/postmortem/609-the-squad-stood-still-and-nobody-was-told.md)。借鉴交互与恢复机制，不复制实现、地图、军衔或独立的频道产品。
