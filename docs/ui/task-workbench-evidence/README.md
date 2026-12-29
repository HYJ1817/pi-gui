# 任务工作台代表证据

范围与限制见[验收记录](../../task-workbench-acceptance.md)。截图来自 2026-12-29 的生产模块、实际 CSS、真实 Chromium 与离线 fixture。只保留已人工查看的代表图，完整矩阵留在 TEMP。

| 文件 | 实测场景 |
| --- | --- |
| [recap-700-en-dark.png](recap-700-en-dark.png) | 700×600、英文界面、深色、大字号，压缩前检查点逐字核对与来源展开 |
| [receipts-700-en-light.png](receipts-700-en-light.png) | Classic、700×600、英文、浅色、150% 字号，执行与收录/验收状态区分 |
| [templates-700-en-dark.png](templates-700-en-dark.png) | 700×600、英文、深色，项目模板字段与共享 Picker 焦点 |
| [board-700-light.png](board-700-light.png) | 700×600、中文、浅色，会话步骤与 Planner 待办分源展示 |
| [budget-700-dark.png](budget-700-dark.png) | 700×600、中文、深色，预算和提醒设置，无自动发送 |
| [delivery-700-light.png](delivery-700-light.png) | 700×600、中文、浅色，工作区 Git、捕获和已知 PR，未知提交保持未知 |

[最小摘要](summary.json)包含截图 SHA-256、浏览器、源码摘要、矩阵数量与规模样本。截图内会话、项目、PR 和模型均为夹具，不代表真实执行或远端状态。实际 CSS 视口、DPR、字号、交互和对比度的完整测量来自以下路径：

- `%TEMP%\pi-task-checkpoint-v27ZRS\evidence\measurements.json`
- `%TEMP%\pi-subagent-receipts-bpwEew\report.json`
- `%TEMP%\pi-workflow-templates-0tuPkM\evidence`
- `%TEMP%\pi-quick-actions-2zD2n2\finish-joint\measurements.json`
- `%TEMP%\pi-scale-ui-3lXSNv\report.json`

生成器分别为 `tests/task-checkpoint-shots.cjs`、`tests/subagent-receipts-shots.cjs`、`tests/workflow-templates-visual.cjs`、`tests/session-scale-chromium.cjs`；联合驱动保留为 `%TEMP%\pi-quick-actions-2zD2n2\finish-joint.cjs`。使用系统已安装浏览器，不下载依赖。

## 2026-12-29 后续验收

渲染对象为 `9d03bc22` 加验收时的工作区修复，四个行为文件以摘要绑定。Windows、Chrome `159.0.8154.113`、DPR 1、100% 字号。生产页面及模块接入离线 HTTP/SSE 夹具，用真实指针依次打开看板、延迟任务读取、刷新或离开、切换分支并重新进入。旧步骤退出看板，Planner 自身记录保留；无横向溢出，无运行时异常，也没有创建任务、修改 Runtime 或调用模型。

| 文件 | 实测场景 |
| --- | --- |
| [board-branch-review-1320-light.png](board-branch-review-1320-light.png) | 1320×820、浅色，切换分支后不再列出旧步骤 |
| [board-branch-review-700-dark.png](board-branch-review-700-dark.png) | 700×600、深色，中英文夹具，部分记录提示与 Planner 来源保持可读 |

[本轮最小摘要](board-review-summary.json)绑定四个行为文件的 SHA-256，包含三组实际状态、四项交互检查和异常数量。运行驱动及完整截图在 `%TEMP%\pi-accept-fe4d36c9\board-render.cjs` 和 `board-render-vmcqCz\`。另重新运行了任务回顾与项目模板的既有浏览器矩阵，分别保存在 `%TEMP%\pi-task-checkpoint-OUecVJ\evidence\`、`%TEMP%\pi-workflow-templates-EbIpI0\evidence\`；它们早于本轮仅影响看板的修复，不能单独证明修复后的行为。
