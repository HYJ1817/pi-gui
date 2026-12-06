# 全局按钮设计系统证据

2026-12-06 资料精简：Hover、Pressed 原图与 `after-info-dark-font125.png` 相同，后者作为本地代表图。合并 2 张字节完全相同的 PNG，保留其余截图、原始测量、失败记录与验证结论。JSON 中的文件名和原图数量仍标识原运行范围；[原始目录](https://github.com/HYJ1817/pi-gui/tree/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/ui/global-button-design-evidence)固定到精简前完整 SHA，不能据此认为本地目录仍含全部原图。

- 采集时间：2026-11-19
- 采集方式：真实 Electron（`--no-sandbox`，1320×820 content size，另 700×600 与 125% zoom）加载生产 `public/`，后端为离线 `tests/visual-harness.cjs`；无真 Pi、无用户数据。
- 主题：`document.documentElement.dataset.theme` 切换 dark/light。
- 计算样式：`getComputedStyle` 与 `getBoundingClientRect`，原始数据见 `before-info-dark-buttons.json`、`after-info-dark-buttons.json`、`after-states-dark-buttons.json`。
- `before-*` 来自基线 `49071b10`；`after-*` 来自本分支工作区。
- 文件命名对应页面与状态；`after-confirm-danger-*`、`after-environment-wizard-*`、`after-mcp-form-*`、`after-info-focus-ring-dark` 由补充取证脚本采集。
- `after-viz-card-*` 与 `after-viz-panel-*` 由补充取证脚本通过应用自身的 `messages.js` 重建真实会话卡片后采集；对应计算样式在 `viz-card-*.json`、`viz-panel-*.json`。

完整结论、测试数字与未运行项见[验收报告](../global-button-design-acceptance.md)。
