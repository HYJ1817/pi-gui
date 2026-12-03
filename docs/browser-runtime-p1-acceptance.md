# Browser Runtime P1 验收记录

## 范围

- Pi-GUI 基线 `3525e60905e0986450660c7d0185c3a09938e1b0`，Node.js `v24.22.1`，Windows x64。本次未调整对话思考动画。
- 基线的 GitHub Actions run `47146782199`，`push`，attempt 1。完整测试、Electron 构建和 `CI gate` 均通过。 [基线流水线](https://github.com/HYJ1817/pi-gui/actions/runs/47146782199)
- 高风险边界包括浏览器访问权限、私有桥、Profile 数据和原生文件选择。作者已检查调用边界。按本轮要求由作者自己实现和验证，独立复审、真实桌面专项及人工验收仍待完成。
- 协议与接口见 [P1 文档](browser-runtime-p1.md)，源码对照见 [T3 浏览器源码映射](browser-runtime-p1-reference.md)。

## 当次已实测

| 命令 | 结果与范围 |
| --- | --- |
| `npm run test:browser-runtime-p1` | 67/67。标签生命周期 17、动作闭集与 CDP 分派 14、Profile 元数据与租约 13、访问配置 11、网络拦截判定 12 |
| `node tests/runtime-browser.cjs` | 61/61。私有 HTTP/IPC、多 owner、一次性预检、主动标签创建、跨 owner 拒绝、并行分配 40 个 Runtime |
| `npm run test:agent-browser` | 160/160。策略 21、控制 22、桥 25、工具 31、UI 30、host 18、Stop 13 |
| `PI_GUI_AGENT_BROWSER_PI_LOAD=1 node tests/gui-browser-tools.cjs` | 正式 Pi loader 附加 5/5。实载 Classic 12 个工具和 Runtime 18 个工具。未发起模型调用 |
| `npm run test:browser-workbench`、`node tests/runtime-secondary.cjs` | DOM 工作台 17/17、原生视图接口夹具 36/36、Runtime 前端 26/26 |
| `node tests/electron-guard.cjs`、`node tests/browser.cjs` | 安全 guard 128/128、外部 Browser Use 回归 215/215 |
| `node tests/native-subagent-runtime.cjs`、`node tests/native-subagent-tool-policy.cjs` | 子代理 Runtime 23/23。策略 17/17 场景、166 断言，包含包来源、契约漂移和错误来源拒绝 |
| `npm run test:session-concurrency` | 退出 0。真实守护进程与模拟 Pi RPC 对接并行集成 50/50，浏览器无关的隔离和 Stop 检查通过 |
| `node scripts/run-test-group.mjs --validate` | 408 条 canonical leaf，从 `npm test` 展开。core 326、ui 28、security 28、native 4、faults 22 |
| `node tests/browser-runtime-render.cjs` | 24/24，实际 Chrome 渲染和鼠标接管、交还。1320×820 和 700×600，DPR 1，深浅主题各一组 |
| `npm run build:app -- --rebuild` | 使用已有 Electron 44.4.3 离线缓存完成 Windows x64 包。已核实包内 browser tool contract 可按实际文件布局加载全部 18 项 |

打包入口 `dist-app/Pi GUI-win32-x64/Pi GUI.exe` 约 234.9 MB，整包约 370.3 MB。入口 SHA-256 为 `AF72F1525F37DC1D09A76834C7645A5684F6AE5937FB95991176B39D5C3ADE6D`，包内后端为 `3C16537DE657D49E6C1717AAF79BB05C3B03E803AE9BC63257985AFF453AF9C7`。源代码和包内 Runtime host、工具栏、Activity 渲染及 Extension 入口逐文件 SHA-256 对照一致。以上为构建和制品核对。

## 工具栏渲染

夹具加载了生产工具栏、Token 和页面样式。Native IPC 由固定状态和操作回执替代，覆盖接管、交还、页面空态文案和按钮边界。中文界面保留四张截图。 [深色宽屏](evidence/browser-runtime-p1/browser-control-dark-1320.png) · [深色窄屏](evidence/browser-runtime-p1/browser-control-dark-700.png) · [浅色宽屏](evidence/browser-runtime-p1/browser-control-light-1320.png) · [浅色窄屏](evidence/browser-runtime-p1/browser-control-light-700.png)

## 桌面验收待完成

`npm run test:browser-runtime-p1:electron` 使用新的 TEMP Profile，启动两个独立 Electron 进程。测试覆盖 Agent Detached 开页、页面/跨域 iframe、并发 Runtime、子代理隔离、普通表单、文件选择和下载、接管、撤权、应用端口拦截及 Cookie/localStorage 重启。可用 `PI_GUI_BROWSER_VERIFY_EXTERNAL=1` 加跑公开 HTTPS 读取，使用 `PI_GUI_BROWSER_EVIDENCE` 导出 PNG。

本机正常沙箱启动退出 `2147483651 (0x80000003)`，尚未到达浏览器断言。旧 P29 Electron 入口也在启动阶段退出。诊断启动能进入主进程，但 Chromium 对 TEMP Profile 的目录操作及夹具文件写入返回 `EPERM`，强制软件渲染的正常沙箱启动复现相同退出码。本次没有 Electron 原生窗口截图或真实页面结果。浏览器操作、平台沙箱、公开网站、Cookie 重启、弹窗登录和正常 Windows 产品启动保持待验收。禁止用上述定向断言推定这些场景通过。

## 完整测试

本机冻结基线的 `npm test` 在 `tests/html-artifact-maintenance.cjs:81` 停止。开发过程一次 Node 24 core 运行在既有 `session-ux-phase4d.cjs` 的长历史搜索落点检查停止。在冻结的远端 main 上单独重跑同一套件，复现相同断言及相同状态值，13/14。该 core 运行发生在工作区继续开发期间，记录用于诊断。当前代码的完整 canonical 证明以本次完整重跑与 PR CI 为准，待取得最终结果。

## 验收判断

本次可复核交付为实现、定向测试、可运行的真实 Electron 夹具与 Windows 重建产物。待办包括正常沙箱和真实 Chromium 证据、Electron 原生视图的视觉矩阵、独立安全复审与当前提交完整 CI。P3 可以消费同一 Tab 的状态及截图帧。跨站自定义交互的业务后果、特殊网站弹窗登录和服务器浏览器模式不在本轮已验证结论内。
