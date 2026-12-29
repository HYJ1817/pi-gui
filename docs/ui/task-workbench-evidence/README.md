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
