# 开发文档导航

每次任务必读 [AGENTS.md](../AGENTS.md) 和 [REVIEW.md](../REVIEW.md)，再按下表选择相关文档。
先核对当前代码和调用边界，复用既有模块；无需无差别通读全部文档。

## 规则与文档职责

| 入口 | 职责 |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | 开发规则、安全硬约束与操作授权 |
| [REVIEW.md](../REVIEW.md) | 代码审查、验收结论与合并门槛 |
| [security.md](security.md) | 安全、凭据、身份隔离、真实数据与受控写入边界 |
| [ui/design-system.md](ui/design-system.md) | 唯一全局视觉、交互与实际渲染验收规范 |
| [coding-style.md](coding-style.md) | 代码风格、模块组织、异步生命周期与规模软阈值 |
| [acceptance.md](acceptance.md) | 开发者验收材料、证据分层与精简模板；审查标准仍依 REVIEW |
| [architecture.md](architecture.md) | 系统结构、依赖方向、状态归属与模块地图 |
| [development.md](development.md) | 日常开发与构建 |
| [testing.md](testing.md#测试执行政策) | 测试执行政策、分层与证据范围 |
| [releasing.md](releasing.md) | 唯一正式发版流程与发布证明 |
| [reviews.md](reviews.md) | 产品内 Planner 的人工审阅功能，与仓库代码审查不同 |
| [agent-history.md](agent-history.md) | Agent 回查会话正文、工具结果和压缩摘要的入口、引用与授权范围 |
| [compaction.md](compaction.md) | 定向压缩和按需阅读已保存的摘要 |
| [extension-ui.md](extension-ui.md) | 标准扩展的通知、状态、文本部件和草稿建议 |

任务目标与授权按当前用户要求确定，判断顺序见 [AGENTS.md](../AGENTS.md#二任务范围与判断顺序)。
安全与数据保护规则按对应权威文档执行。架构原则约束职责、依赖和状态归属，技术方案可在任务范围内依据证据调整。
示例、参考、阶段分工和历史验收不增加当前强制规则。发现冲突时核对适用范围和实际调用链，修改唯一来源，其余位置保留链接。

## 按任务选择

优先阅读现行契约。以下阶段方案、参考和验收只对各自提交与环境有效，按需展开。

| 任务 | 优先阅读 | 按影响追加 |
| --- | --- | --- |
| 代码规范与开发验收材料 | [代码规范](coding-style.md)、[验收材料](acceptance.md) | [开发约束](../AGENTS.md)、[审查规则](../REVIEW.md)、[测试政策](testing.md#测试执行政策) |
| 日常交付工具 | [PR 模板](../.github/PULL_REQUEST_TEMPLATE.md)、[EditorConfig](../.editorconfig)、[文件规模报告](../scripts/report-file-size.mjs) | [代码规范](coding-style.md)、[验收材料](acceptance.md)、[审查规则](../REVIEW.md) |
| UI 开发与审查 | [全局 UI/UX 设计规范](ui/design-system.md)，唯一全局视觉与交互规范，含实际渲染验收 | [工作区与生命周期](work-surfaces.md)、[应用外壳](app-shell.md)、[会话界面](conversation-ui.md)、[输入区](composer-ui.md)、[能力展示](capability-ux.md)、[六处局部动效](ui/ui-moments-effects.md) |
| 模型加载与会话运行动效 | [模型目录与会话确认](architecture.md#模型目录预览与会话确认) | [实施计划](model-loading-session-motion-plan.md)、[验收材料与待验证项](model-loading-session-motion-acceptance.md)、[代表证据](ui/model-loading-session-motion-evidence/README.md)、[全局 UI](ui/design-system.md)、[局部动效](ui/ui-moments-effects.md)、[测试政策](testing.md#测试执行政策) |
| 侧栏调宽与统一材质 | [全局 UI](ui/design-system.md)、[应用外壳](app-shell.md) | [源码对照](sidebar-surface-reference.md)、[阶段验收](sidebar-surface-acceptance.md) |
| Generative UI / 持久交互组件 | [功能、架构与安全边界](generative-ui.md)、[固定源码对照](generative-ui-reference.md) | [实际验证与限制](generative-ui-acceptance.md)、[全局 UI](ui/design-system.md)、[测试政策](testing.md#测试执行政策) |
| Visual Replies P2（阶段记录） | [逐项覆盖、真实样例矩阵与未验证索引](visual-replies-p2-coverage.md) | [E 规范链与准确 CI 证据](visual-replies-p2-e-acceptance.md)、[测试政策](testing.md#测试执行政策)；模拟、真实 Pi/模型、正常沙箱与产物分别证明，索引不代表整体通过 |
| 普通会话交互修复 | [本地验收、候选包与待验边界](runtime-conversation-polish-acceptance.md) | [会话界面](conversation-ui.md)、[输入区](composer-ui.md)、[会话文件链接](file-links.md)、[安全](security.md) |
| 会话内文件引用、工作区外访问与外部编辑器 | [功能与安全边界](file-links.md) | [验收材料](file-links-acceptance.md)、[截图证据](file-links-evidence/README.md)、[全局 UI/UX 设计规范](ui/design-system.md)、[测试政策](testing.md#测试执行政策) |
| Surface 与通用文件预览（阶段记录） | [工作区与生命周期](work-surfaces.md)、[统一预览契约](unified-file-viewer-contract.md)、[最终整改验收与未决项](surface-final-acceptance.md) | [最终整改参考调用链](surface-final-reference.md)、[第二阶段历史验收](unified-file-viewer-acceptance.md)、[早期参考调研](unified-file-viewer-reference.md)、[选中态白线历史专项](unified-file-viewer-selection-fix.md)；局部通过不代表整体通过 |
| 会话过程审计与 P4-A/B/C/E | [会话界面](conversation-ui.md)、[全局 UI](ui/design-system.md) | [源码对照审计](session-ux-comparison-audit.md)、[P4 规划](session-ux-phase4-plan.md)、[第一阶段验收](session-ux-phase1-acceptance.md)、[第二阶段验收](session-ux-phase2-acceptance.md)、[第三阶段验收](session-ux-phase3-acceptance.md)、[第四阶段 A 验收](session-ux-phase4a-acceptance.md)、[第四阶段 B/C 验收](session-ux-phase4bc-acceptance.md)、[P4-C 方案与实施](session-ux-phase4c-visual-proposal.md)、[P4-E 验收](session-ux-phase4e-acceptance.md)、[测试政策](testing.md#测试执行政策)、[一阶段截图](ui/session-ux-phase1-evidence/README.md)、[二阶段证据](ui/session-ux-phase2-evidence/README.md)、[P4-A 证据](ui/session-ux-phase4a-evidence/after/measurements.json)、[P4-B/C 证据](ui/session-ux-phase4bc-evidence/p4c/measurements.json)、[P4-E 证据](ui/session-ux-phase4e-evidence/measurements.json) |
| Conversation 展示重构（工作记录） | [源码对照审计](conversation-timeline-audit.md)、[验收材料](conversation-timeline-acceptance.md) | [会话界面](conversation-ui.md)、[全局 UI/UX 设计规范](ui/design-system.md)、[测试政策](testing.md#测试执行政策) |
| PI-Desktop 重构历史 | [修复与验收材料](ui/pi-desktop-final-remediation-acceptance.md) | [原独立审计](ui/pi-desktop-final-audit.md)、[分批修复计划](ui/pi-desktop-final-remediation-plan.md)、[参考档案](ui/pi-desktop-reference/README.md) |
| Git Changes 与 Diff | [Git Changes](git-changes.md)、[工作区](work-surfaces.md) | [架构](architecture.md)、[安全](security.md)；行级评论当前设计见 [持久化说明](git-changes.md#九行级评论持久化t3-b)，历史 [T3-A 验收](T3-A-acceptance.md) 与 [T3-B 验收](T3-B-acceptance.md) 仅证明各自提交 |
| 协同流程图编辑 | [Z4-2 契约](Z4-2-contract.md)、[验收状态](Z4-2-acceptance.md) | [独立审查](Z4-2-reviews.md)、[Agent 来源研究](Z4-2-agent-source-research.md)；Z4-3 接入真实 Agent 建议来源：[来源契约](Z4-3-agent-source-contract.md)、[验收状态](Z4-3-acceptance.md) |
| 并行输入、思考等级与历史工具摘要 | [会话界面](conversation-ui.md)、[输入区](composer-ui.md)、[模型与架构](architecture.md) | [Z5 规划](Z5-roadmap.md)、[Z5 审计](Z5-0-product-audit.md)、[Z5-1 验收](Z5-1-acceptance.md)、[Z5-2 验收](Z5-2-acceptance.md)、[Z5-3 验收](Z5-3-acceptance.md)、[Z5-3B 验收](Z5-3B-acceptance.md)、[Z5-Final 验收](Z5-final-acceptance.md) |
| [聊天里的多 Agent 协作](chat-agents.md) | [独立 Agent 对话](agent-platform-chat.md)、[工作台验收与截图](agent-workbench-acceptance.md)、[工作台规划](plans/multi-agent-provider-workbench-plan.md)、[T3 Code 调研](research/t3-code-agent-architecture.md) | [委派和验收范围](agent-platform.md)、[重试与审阅](agent-platform-planner.md)、[隔离预览](agent-platform-integration.md)、[团队](agent-platform-teams.md)、[进程管理](p31-managed-process.md) |
| Planner、Review、Verification | [Planner](planner.md)、[工作流与数据契约](workflows.md)、[人工审阅](reviews.md) | [审批](approvals.md)、[测试政策](testing.md#测试执行政策) |
| 普通多会话统一运行时（阶段记录） | [会话](sessions.md)、[架构](architecture.md) | [固定源码对照](unified-session-runtime-reference.md)、[目标矩阵与验收记录](unified-session-runtime-acceptance.md)、[全局 UI/UX 设计规范](ui/design-system.md)、[测试政策](testing.md#测试执行政策)；专项证据不代表完整验收、合并或发布许可 |
| Runtime、Worktree、多会话 | [会话](sessions.md)、[Worktree](worktrees.md)、[架构](architecture.md) | [运行恢复](runtime-recovery.md)、[进程管理](p31-managed-process.md)、[安全](security.md)、[并行专项验收与待验证项](parallel-runtime-acceptance.md)、[无数量上限增量验收](parallel-runtime-unlimited-acceptance.md)、[T3 源码参考](parallel-runtime-reference-t3.md)、[PI-Desktop 源码参考](parallel-runtime-reference-pi-desktop.md) |
| 战略 P5 重连出口 | [重连与补充修复验收](reconnection-exits-acceptance.md) | [运行恢复](runtime-recovery.md)、[测试政策](testing.md#测试执行政策) |
| P3 历史阅读体验与恢复可靠性 | [P3 历史阅读验收](history-reading-acceptance.md) | [历史阅读证据](ui/history-reading-evidence/README.md)、[运行恢复](runtime-recovery.md)、[会话界面](conversation-ui.md)、[测试政策](testing.md#测试执行政策) |
| AI 会话标题（自动 / 手动） | [会话：AI 自动标题](sessions.md#ai-自动标题与手动标题的优先级) | [供应商认证](provider-auth.md)、[架构](architecture.md)、[验收记录](ai-session-title-acceptance.md) |
| 历史消息编辑 / 重新发送 / 重新生成 | [会话界面：历史消息编辑](conversation-ui.md#历史消息编辑与重新生成)、[验收记录](message-edit-resend-acceptance.md) | [会话](sessions.md)、[安全](security.md)、[测试政策](testing.md#测试执行政策) |
| Browser 与 Electron | [浏览器 Runtime P1](browser-runtime-p1.md)、[P2 设置与工作台](browser-settings-p2.md)、[会话实时预览 P3](browser-live-preview-p3.md)、[Browser](browser.md)、[Classic Agent Control](agent-browser.md) | [P1 验收](browser-runtime-p1-acceptance.md)、[P2 验收](browser-settings-p2-acceptance.md)、[P3 验收](browser-live-preview-p3-acceptance.md)、[P3 源码参考](browser-live-preview-p3-reference.md)、[架构](architecture.md)、[安全](security.md)、[构建](development.md) |
| 系统设置：电源、托盘、网络、数据与缓存 | [P2 最终定向修复](system-settings-p2-final-fix.md)、[P2 实现与安全边界](system-settings-p2-acceptance.md)、[P1 + P2 联合验收](system-settings-final-acceptance.md) | [P1 历史验收](system-settings-p1-acceptance.md)、[真实截图与最小证据](ui/system-settings-p2-evidence/README.md)、[全局 UI/UX 设计规范](ui/design-system.md)、[测试政策](testing.md#测试执行政策) |
| 安全、路径及权限 | [安全](security.md)、[架构](architecture.md) | [审批](approvals.md)、相关功能的写入/恢复设计；历史 P33 材料见下文 |
| CI 与测试 | [测试政策与分层](testing.md)、[开发构建](development.md) | 当前 `package.json`、`scripts/test-group-plan.mjs`、`scripts/run-test-group.mjs` 和相关 workflow/测试；不从旧验收报告抄测试清单 |
| 安装、更新及发布 | [发版](releasing.md)、[更新](updates.md)、[应用内更新](windows-in-app-update.md)、[首次环境安装](environment-setup.md) | [构建](development.md)、[签名](code-signing.md)、[兼容升级](upgrade-playbook.md)、[安全](security.md)、[应用更新偏好验收](in-app-update-preferences-acceptance.md) |
| 供应商表单、Key、授权与保存 | [安全条件](security.md#p25-原生认证边界)、[前端合同](provider-management-frontend-contract.md)、[认证与接口地图](provider-auth.md) | [用量与额度](usage-quota.md)、[额度生命周期 P4 验收](quota-lifecycle-acceptance.md)、[历史重构与替代说明](provider-management-rebuild-plan.md#13-2026-12-08-内联-key-与网络兼容调整) |
| Pi 与扩展兼容 | [Pi 兼容](pi-compatibility.md)、[兼容升级](upgrade-playbook.md) | [供应商认证](provider-auth.md)、[MCP](mcp.md)、[扩展](extensions.md)、[项目配置](project-config.md) |
| 技能 / 扩展 / MCP 页面与并行开发 | [Agent 能力入口与边界](agent-capabilities.md)（协作与信任来源）、[第三阶段集成验收与截图](agent-capabilities-phase3-final-acceptance.md) | [扩展](extensions.md)、[能力展示](capability-ux.md)、[MCP](mcp.md)、[工作区与生命周期](work-surfaces.md) |

## 当前设计、历史方案和验收记录

2026-12-30 [项目任务入口与 P0 验收](project-tasks.md)说明来源、分页、只读返回及跨项目隔离。另见[渲染数据](ui/project-tasks/summary.json)。

2026-12-29 [任务回顾、交付与工作流](task-workbench.md)说明待处理中心、Diff 引用及其余八方向的当前入口和权限边界；[验收记录](task-workbench-acceptance.md)单列累计测试、浏览器证据与独立复审缺口。

2026-12-26 [手动重启影响核验与配套修复验收](runtime-restart-acceptance.md)记录有工作时的取消和确认、空闲直达、异常恢复、开发进程实测、界面和独立审查范围。

2026-12-26 [项目设置保稿与会话恢复验收](project-settings-recovery-acceptance.md)记录设置冲突、交互组件平台提示、工作树切换和子代理历史的本地验证范围。

2026-12-22 两份问题报告的修复、真实供应商/Pi RPC、UI 及独立审查证据见[问题清单修复验收](dec22-bugfix-acceptance.md)。证据只适用于其记录的提交与环境。

<details>
<summary>按阶段追溯方案、证据与未决项</summary>


- **全项目 UI 审计**记录已审计代码基线的具体问题、截图、待验证项及整改顺序。开展整改前核对目标代码与报告基线。[全项目 UI/UX 审计报告](ui/PI-GUI-UI-FULL-AUDIT.md)
- **设计系统建立时的现状审查**保留当时的 Token、组件实现与历史发现，便于追溯规范来源。[设计系统现状审查](ui/design-system-audit.md)
- **当前设计入口**是上表中的功能文档。文档若包含历史段落，先读其当前实现说明，再核对正在使用的代码与边界。
- **历史方案**记录当时的设想，不代表已实现或已批准。例如 [P32 设计探索](p32-design-spike.md)、[T2-B 计划](T2-B-plan.md)、[Windows 更新计划](windows-in-app-update-plan.md)。
- **更新偏好与安全退出安装**的当前实现、测试数字、隔离 Windows 安装/回滚证据和未验证边界见[应用更新偏好验收](in-app-update-preferences-acceptance.md)；正式发版仍只依 [releasing.md](releasing.md)。
- **全局按钮设计系统**的五种语义变体、全站迁移、测试数字与真实 Electron 前后截图见[按钮设计系统验收](ui/global-button-design-acceptance.md)；规范入口是 [全局 UI/UX 设计规范](ui/design-system.md#按钮语义系统)。
- **全局字体**的 Allo + MiSans 资源、偏好兼容、定向回归与待验收矩阵见[字体接入记录](ui/global-typography-acceptance.md)；角色与例外只在[全局规范](ui/design-system.md#排版)维护。
- **验收记录**绑定当时的提交、环境和验证范围。例如 [T2-A](T2-A-acceptance.md)、[T2-B](T2-B-acceptance.md)、[T3-A](T3-A-acceptance.md)、[终端 P2](terminal-p2-acceptance.md)、[终端 P3-A](terminal-p3-keep-alive-acceptance.md)、[终端 P3-B](terminal-p3b-termination-acceptance.md) 和 [CI 优化验收](ci-optimization-acceptance.md)。其中的数字和通过结论不能直接用于新的行为提交。
- 终端 P3-B 的 [Windows 进程终止设计](terminal-p3-process-termination-design.md) 记录现状、威胁模型、候选方案与验证计划；身份门控 + 有界重试已在该阶段实现并单独验收，仍不是 PID 复用误杀的完整修复，可选的 P3-C Job 模式见 [Windows 终端 Job Object](terminal-job-object.md)。
- **治理阶段记录**见 [G0-A](G0-A-acceptance.md)、[G0-B](G0-B-acceptance.md)、[G1](G1-acceptance.md)、[G2](G2-acceptance.md) 与 [G3 本地交付/待 PR 验收](G3-acceptance.md)；G2 [性能基线](G2-ci-baseline.md) 单列历史样本，G3 报告另列调度、文档分类与未启用的保护草案，当前规范以上方权威入口为准，阶段报告保留各自证据范围。
- **仓库清理**的分支、工作树和历史材料统计见[仓库治理记录](repository-cleanup-report.md#2026-12-06-全局仓库治理)。
- **P33 写入/撤销边界**涉及长期安全资格：[安全回退设计](p33-1-safe-session-revert-design.md)、[安全验证记录](p33-4b-safety-validation.md)、[后续安全契约提案](p33-4d-security-contract-proposal.md) 与 [D6 最终验收](p33-d6-final-acceptance.md) 均保留各自阶段范围。后续修改须沿代码核对当前资格，不能凭设计或旧报告推定已开放写入能力。

本导航只提供阅读路径，不赋予推送、合并、修改仓库设置或发布权限；授权以 [AGENTS.md](../AGENTS.md) 为准。

v0.30.0 正式版本的发布准备与全阶段联合验证记录见 [Z5-Final 发布验收](Z5-final-acceptance.md)；正式步骤仍唯一依 [releasing.md](releasing.md)。历史 v0.29.0 见 [G4 发布验收](G4-acceptance.md)。

Diff 区间评论的当前语义与 v1 兼容见 [T3-C 功能说明](git-changes.md#十多行区间评论t3-c)，
[T3-C 验收](T3-C-acceptance.md) 仅证明对应提交；不替代后续提交的验证。

从评论选择、预览并确认修改任务见 [T4-A 当前行为](git-changes.md#十一准备修改任务t4-a)；
[T4-A 验收](T4-A-acceptance.md) 记录其提交与实测范围。它不生成补丁或隔离执行代码。

T4-B 受限候选执行见[设计与安全边界](T4-B-design.md)及[验收记录](T4-B-acceptance.md)：
明确确认后使用受控 Worktree 和原执行机制生成真实 Diff；不应用到原项目，独立外部审查状态以验收记录为准。

T4-C 的[采纳设计](T4-C-design.md)沿可信快照冲突检查进入明确确认、Windows NTFS 受控写入和单独授权恢复。
当前验证、平台限制和待独立验收项目见 [T4-C 验收](T4-C-acceptance.md)。

- Provider Auth 重构的固定 SHA 行为/尺寸/SDK 与不可照搬边界见[源码对照](provider-auth-rebuild-reference.md)。
- Provider Auth 重构的作者自测、冻结失败与证据范围见[重构验收材料](provider-auth-rebuild-acceptance.md)，[41 张永久代表图与最小摘要](ui/provider-auth-rebuild-evidence/README.md)可直接审查。[PR #117](https://github.com/HYJ1817/pi-gui/pull/117)现已合并；原报告中 CI run `46171569428`、`46209346577` 的失败及当时待新 CI、无合并授权，均属于对应阶段历史，不追认成功。报告分别保留真实形状 OAuth fixture、私有 TEMP 存储、Chromium、凭据窗口及隔离 SEA 的实测范围；正常生产沙箱/完整桌面资格与真实 OAuth 的未验证项仍按该报告记账。

2026-12-06 导航状态核对：[Legacy UI 与 Browser 集中验收](ui/legacy-ui-browser-cleanup-acceptance.md)对应的 [PR #134](https://github.com/HYJ1817/pi-gui/pull/134)已合并。合并提交 `c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a` 的 [main CI](https://github.com/HYJ1817/pi-gui/actions/runs/47629248235) 已通过，各报告仍以其标明的提交和环境为准。

</details>
