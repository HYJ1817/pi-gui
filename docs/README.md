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

优先阅读当前功能契约。验证范围以实际运行的提交、环境和测试入口为准。

| 任务 | 优先阅读 | 按影响追加 |
| --- | --- | --- |
| 代码规范与开发验收材料 | [代码规范](coding-style.md)、[验收材料](acceptance.md) | [开发约束](../AGENTS.md)、[审查规则](../REVIEW.md)、[测试政策](testing.md#测试执行政策) |
| 日常交付工具 | [PR 模板](../.github/PULL_REQUEST_TEMPLATE.md)、[EditorConfig](../.editorconfig)、[文件规模报告](../scripts/report-file-size.mjs) | [代码规范](coding-style.md)、[验收材料](acceptance.md)、[审查规则](../REVIEW.md) |
| UI 开发与审查 | [全局 UI/UX 设计规范](ui/design-system.md)，唯一全局视觉与交互规范，含实际渲染验收 | [工作区与生命周期](work-surfaces.md)、[应用外壳](app-shell.md)、[会话界面](conversation-ui.md)、[输入区](composer-ui.md)、[能力展示](capability-ux.md)、[六处局部动效](ui/ui-moments-effects.md) |
| 模型加载与会话动效 | [模型目录与会话确认](architecture.md#模型目录预览与会话确认)、[会话界面](conversation-ui.md) | [全局 UI](ui/design-system.md)、[局部动效](ui/ui-moments-effects.md) |
| 侧栏与应用表面 | [应用外壳](app-shell.md)、[全局 UI](ui/design-system.md) | [侧栏源码对照](sidebar-surface-reference.md) |
| 持久交互组件与 Visual Replies | [Generative UI](generative-ui.md)、[源码对照](generative-ui-reference.md) | [交互预览覆盖缺口](visual-replies-p2-coverage.md)、[静态降级与限制](visual-replies-p3-final-acceptance.md) |
| 文件引用、预览与外部编辑器 | [文件访问边界](file-links.md)、[统一预览契约](unified-file-viewer-contract.md) | [工作区与生命周期](work-surfaces.md)、[未决项](surface-final-acceptance.md)、[PDF 字体许可](pdf-font-license-verification.md) |
| Git Changes 与 Diff | [Git Changes](git-changes.md)、[工作区](work-surfaces.md) | [受限候选执行](T4-B-design.md)、[确认采纳与恢复](T4-C-design.md)、[安全](security.md) |
| 协同流程图编辑 | [协同契约](Z4-2-contract.md)、[建议来源](Z4-3-agent-source-contract.md) | [大事务设计](Z4-5-large-transaction-design.md) |
| 并行输入、思考等级与历史工具摘要 | [会话界面](conversation-ui.md)、[输入区](composer-ui.md) | [模型能力](model-capabilities.md)、[架构](architecture.md) |
| [聊天里的多 Agent 协作](chat-agents.md) | [统一聊天与协作路线图](plans/chat-agents-roadmap.md)、[主聊天切换 Agent](agent-platform-chat.md)、[主聊天验收](agent-primary-acceptance.md)、[工作台验收与截图](agent-workbench-acceptance.md)、[角色、邀请和团队验收](agent-collaboration-acceptance.md)、[工作台规划](plans/multi-agent-provider-workbench-plan.md)、[T3 Code 调研](research/t3-code-agent-architecture.md) | [委派和验收范围](agent-platform.md)、[重试与审阅](agent-platform-planner.md)、[隔离预览](agent-platform-integration.md)、[团队](agent-platform-teams.md)、[进程管理](p31-managed-process.md) |
| Planner、Review、Verification | [Planner](planner.md)、[工作流与数据契约](workflows.md)、[人工审阅](reviews.md) | [审批](approvals.md)、[测试政策](testing.md#测试执行政策) |
| 项目任务、交付与工作流 | [项目任务](project-tasks.md)、[任务回顾与交付](task-workbench.md) | [子代理](subagents.md)、[计划](planner.md) |
| Runtime、Worktree 与多会话 | [会话](sessions.md)、[Worktree](worktrees.md)、[架构](architecture.md) | [运行恢复](runtime-recovery.md)、[进程管理](p31-managed-process.md)、[统一运行时对照](unified-session-runtime-reference.md) |
| 自动标题、历史阅读、编辑与重新发送 | [会话](sessions.md)、[会话界面](conversation-ui.md) | [运行恢复](runtime-recovery.md)、[供应商认证](provider-auth.md) |
| Browser 与 Electron | [浏览器 Runtime](browser-runtime-p1.md)、[设置与工作台](browser-settings-p2.md)、[会话实时预览](browser-live-preview-p3.md) | [Browser](browser.md)、[Classic Agent Control](agent-browser.md)、[安全](security.md)、[构建](development.md) |
| 系统设置、网络、数据与缓存 | [实现与安全边界](system-settings-p2-acceptance.md)、[恢复与限制](system-settings-p2-final-fix.md) | [全局 UI](ui/design-system.md)、[测试政策](testing.md#测试执行政策) |
| 安全、路径与撤销 | [安全](security.md)、[架构](architecture.md)、[审批](approvals.md) | [安全回退设计](p33-1-safe-session-revert-design.md)、[写入资格与限制](p33-d6-final-acceptance.md) |
| Windows 终端 | [进程终止设计](terminal-p3-process-termination-design.md) | [Job Object](terminal-job-object.md)、[安全](security.md) |
| CI 与测试 | [测试政策与分层](testing.md)、[开发构建](development.md) | 当前 `package.json`、`scripts/test-group-plan.mjs`、`scripts/run-test-group.mjs` 和相关 workflow/测试；不从旧验收报告抄测试清单 |
| 安装、更新及发布 | [发版](releasing.md)、[更新](updates.md)、[应用内更新](windows-in-app-update.md)、[首次环境安装](environment-setup.md) | [构建](development.md)、[签名](code-signing.md)、[兼容升级](upgrade-playbook.md)、[安全](security.md) |
| 供应商表单、Key、授权与保存 | [安全条件](security.md#p25-原生认证边界)、[前端合同](provider-management-frontend-contract.md)、[认证与接口地图](provider-auth.md) | [用量与额度](usage-quota.md)、[内联 Key 与网络兼容](provider-management-rebuild-plan.md#13-2026-12-08-内联-key-与网络兼容调整) |
| Pi 与扩展兼容 | [Pi 兼容](pi-compatibility.md)、[兼容升级](upgrade-playbook.md) | [供应商认证](provider-auth.md)、[MCP](mcp.md)、[扩展](extensions.md)、[项目配置](project-config.md) |
| 技能、扩展与 MCP | [Agent 能力入口与边界](agent-capabilities.md)、[扩展](extensions.md)、[MCP](mcp.md) | [能力展示](capability-ux.md)、[工作区与生命周期](work-surfaces.md) |
