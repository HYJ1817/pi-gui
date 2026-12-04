# Browser Runtime P1 专项修复验收材料

## 目标与身份

- 目标与交付：修复 PR #127 在 P1 验收中发现的模块依赖、点击目标、权限撤权、人工接管、原生授权竞态、资源回收和 Electron 焦点问题，并保持现有 Runtime、Tab、Profile、Agent Tool、多会话架构及 P2/P3 接口。
- 起点：`7de2c62903a7ab8921aa2570f539b10df2597ce6`。起点 CI `47158464677` 的 `Tests (core)` 与 `CI gate` 失败，相关根因是 `server/subagents/tool-policy.js` 反向依赖官方 Extension 内的契约文件。
- 分支：`feat/browser-runtime-p1`。
- 交付提交：包含本报告的提交。提交后可用 `git log -1 --format=%H -- docs/browser-runtime-p1-acceptance.md` 解析。
- 风险级别：高。改动涉及 Agent 页面执行权限、人工接管、原生授权、上传下载、Profile 租约和 Chromium 生命周期。
- 证据范围：下列作者自测、打包和真实 Electron 结果均绑定本报告提交前的工作区差异。最终 exact-head PR CI 在推送后记录，不能用起点 CI 代替。
- 独立复审：按本轮“自己实现”的明确要求未调用子代理。当前证据是作者自测和真实桌面运行，P1 最终人工验收仍由用户完成。

## 修复问题与根因

| 问题 | 根因 | 修复 |
| --- | --- | --- |
| 模块依赖违规 | 共享工具契约位于 Extension 目录，子代理策略反向引用 `extensions/pi-gui-browser/runtime-contract.cjs` | 将单一契约移至 [lib/browser-runtime-contract.cjs](../lib/browser-runtime-contract.cjs)。Extension、Electron fallback、子代理策略、打包 staging、测试和文档统一引用该文件。正式 Extension 来源摘要与子代理工具权限校验保留。 |
| 元素引用与实际命中目标可能不一致 | 点击前只检查引用元素的风险，没有把坐标处真实命中的元素、文档代次和遮挡状态作为同一动作门槛 | [browser-agent-actions.cjs](../electron/browser-agent-actions.cjs) 在指针移动、按下和释放边界验证实际命中身份。DOM 变化、滚动、弹层、跨域 iframe 和 OOPIF 的引用与文档代次会重新校验。授权后再次验证目标、文档、控制修订和生命周期。双击、拖拽、键盘、上传和焦点输入使用同一身份规则。 |
| 撤权或人工接管后仍可能读到页面元数据 | Runtime 状态投影与 Agent 能力过滤分散，顶层 `status`、`list_tabs`、`page`、`dialog` 字段可能在禁用后继续暴露页面信息 | [browser-runtime-host.cjs](../electron/browser-runtime-host.cjs) 与 [browser-agent.cjs](../electron/browser-agent.cjs) 统一权限投影。禁用或接管后停止读取受保护页面，隐藏标题、URL、对话框、可用 Profile 和页面诊断。`invalidate` 与生命周期回调不会重新启用已撤销能力。交还控制后只恢复对应标签页。 |
| 原生授权结果可能作用于切换后的页面 | 授权等待期间可能发生会话、标签页、导航、接管、撤权或 Runtime 销毁，旧回执只依赖请求 ID | [browser-runtime-host.cjs](../electron/browser-runtime-host.cjs) 与 [main.cjs](../electron/main.cjs) 将授权绑定到 Runtime、Tab、文档、控制修订和操作。等待完成后重新读取当前身份。过期回执只作废原操作，不会落到后续页面或其他 Runtime。每个 Runtime 保留自己的操作路径，没有新增全局浏览器队列或会话数量限制。 |
| `close()` 可能过早报告成功并泄漏 Profile 租约 | Tab 关闭在底层 Chromium 确认前返回，异步销毁失败可能被丢失 | [browser-runtime-tabs.cjs](../electron/browser-runtime-tabs.cjs)、[browser-runtime-host.cjs](../electron/browser-runtime-host.cjs)、[browser-view.cjs](../electron/browser-view.cjs) 与 [browser-profiles.cjs](../electron/browser-profiles.cjs) 区分关闭中、已确认关闭和失败。关闭等待 Chromium 回执并处理超时、异常、重复关闭、Runtime 释放和后续重试。只有确认资源安全释放后才归还 Profile 租约，失败路径保留租约供恢复。 |
| 导航、弹窗和 Agent 合成输入被误判为用户接管 | 焦点变化被当成用户输入，模态文件框与应用切换也会触发接管，导致并发操作被误取消 | [browser-view.cjs](../electron/browser-view.cjs) 只把真实 `before-mouse-event` 和 `before-input-event` 视为用户接管。Agent CDP `Input.*` 命令使用受保护的输入区间。`setControl` 同步原生 Agent 控制状态，导航、弹窗交还和 Agent 合成鼠标事件不再误撤权。 |

## 修改文件

- 共享契约与打包：[lib/browser-runtime-contract.cjs](../lib/browser-runtime-contract.cjs)、[electron/browser-tool-contract.cjs](../electron/browser-tool-contract.cjs)、[extensions/pi-gui-browser/index.js](../extensions/pi-gui-browser/index.js)、[server/subagents/tool-policy.js](../server/subagents/tool-policy.js)、[scripts/build-app.mjs](../scripts/build-app.mjs)。
- Runtime、Agent 与原生控制：[electron/browser-runtime-host.cjs](../electron/browser-runtime-host.cjs)、[electron/browser-runtime-tabs.cjs](../electron/browser-runtime-tabs.cjs)、[electron/browser-view.cjs](../electron/browser-view.cjs)、[electron/browser-agent.cjs](../electron/browser-agent.cjs)、[electron/browser-agent-actions.cjs](../electron/browser-agent-actions.cjs)、[electron/browser-agent-bridge.cjs](../electron/browser-agent-bridge.cjs)、[electron/main.cjs](../electron/main.cjs)。
- 回归测试：[tests/browser-runtime-tabs.cjs](../tests/browser-runtime-tabs.cjs)、[tests/browser-agent-actions.cjs](../tests/browser-agent-actions.cjs)、[tests/browser-runtime-electron.cjs](../tests/browser-runtime-electron.cjs)、[tests/runtime-browser.cjs](../tests/runtime-browser.cjs)、[tests/electron-guard.cjs](../tests/electron-guard.cjs)、[tests/native-subagent-tool-policy.cjs](../tests/native-subagent-tool-policy.cjs)。
- 文档：[docs/browser-runtime-p1.md](browser-runtime-p1.md) 更新契约位置与当前修复说明。
- 未修改思考动画、P2 设置页 UI、P3 实时小窗 UI 和已完成的多会话产品结构。

## 定向回归

| 命令或场景 | 实际结果 | 覆盖 |
| --- | --- | --- |
| `node tests/modules.cjs` | `122/122` | 模块依赖规范。共享契约不再由 `server/` 反向引用 `extensions/`。未改测试规则、白名单或跳过项。 |
| `npm run test:browser-runtime-p1` | `93/93`。标签 `32`、动作 `25`、Profile `13`、访问配置 `11`、网络边界 `12` | Runtime、引用目标、关闭状态、Profile 租约、权限与网络闭集 |
| `node tests/runtime-browser.cjs` | `96/96` | Runtime HTTP 与 IPC、owner 隔离、授权身份、会话切换和并行分配 |
| `node tests/electron-guard.cjs` | `130/130` | Electron IPC、Native input、沙箱与操作边界 |
| `node tests/browser.cjs` | `215/215` | 原有外部 Browser Use 行为回归 |
| `npm run test:agent-browser` | `160/160`，分项为 `21`、`22`、`25`、`31`、`30`、`18`、`13` | Agent 策略、控制、桥、工具、UI、host 与 Stop |
| `npm run test:browser-workbench` 与 viewport 专项 | `17/17`、`36/36` | 浏览器工作台和原生视图布局接口 |
| `PI_GUI_AGENT_BROWSER_PI_LOAD=1 node tests/gui-browser-tools.cjs` | 正式 Pi loader `5/5` | 随包 Extension 实际加载并注册 Classic 与 Runtime 工具，未发起模型调用 |
| `node tests/native-subagent-tool-policy.cjs` | `17` 个场景、`166` 条断言 | 正式 Extension 来源摘要、子代理工具策略、契约漂移和错误来源拒绝 |
| `node tests/native-subagent-runtime.cjs` | `23/23` | 原生子代理 Runtime 隔离与生命周期 |
| `npm run build:app -- --rebuild` | 成功 | 使用已有 Electron `44.4.3` 离线缓存重建 Windows x64 包。共享契约已进入 `resources/app/lib/browser-runtime-contract.cjs`。 |

未重复运行本地完整 `npm test`，遵循本轮“不反复执行耗时全量”的要求。当前代码的完整 canonical 证明以推送后的 PR #127 exact-head CI 为准，取得结果前保持“待验证”。

## 真实 Electron 验收

最终运行命令如下，使用正常启用 Sandbox 的 Electron，未使用 `--no-sandbox`、`--ignore-certificate-errors` 或其他证书降级参数。

```powershell
$env:PI_GUI_BROWSER_VERIFY_EXTERNAL='1'
$env:PI_GUI_BROWSER_EVIDENCE='C:\Users\21022\.codex\worktrees\browser-runtime-p1\pi-GUI\docs\evidence\browser-runtime-p1\remediation'
node tests/browser-runtime-electron.cjs --packaged-host --native-dialogs
```

| 场景 | 结果 |
| --- | --- |
| 打包 Electron 主场景 | `70/70`。实际加载 `dist-app/Pi GUI-win32-x64` 内的生产主进程、Runtime 与 Extension。 |
| 重启后的 Cookie 与 localStorage | `8/8`。HttpOnly Cookie 和 localStorage 跨 Electron 进程重启保留。 |
| 受保护内网端点 | 命中 `0`。主导航、重定向、子资源、iframe 与 WebSocket 边界没有放宽。 |
| 页面操作 | 通过 AX 快照、引用定位、普通与双击点击、输入、select、键盘、滚轮、滚动后再次点击、遮挡失败与跨域 iframe 操作。 |
| 标签页与弹窗 | 新窗口进入所属 Runtime，切换、关闭和回退到原活动标签通过。 |
| 人工接管与交还 | 接管后拒绝 Agent 写入并停止受保护读取。交还后旧定位引用失效，新快照和操作恢复。 |
| 原生上传与下载 | 真实 Windows 打开对话框选择 `upload.txt`，真实保存对话框写入 `download.txt`，内容核对通过。 |
| 多会话并行 | 三个独立 Runtime owner 同时导航、读取和输入。子代理不能读取父 Runtime 的 Tab。会话切换不停止后台 Runtime。 |
| 截图、捕获与录制 | Detached viewport PNG、Renderer capture PNG、Chromium screencast 帧和 renderer frame readback 通过。 |
| 后台与隐藏 | Runtime 页面位于应用内容层之下，应用前台内容不遮挡后台操作。后台导航与读取继续完成。 |
| 公开 HTTPS | `https://www.iana.org/` 加载并通过真实 Chromium 快照读取标题内容。 |

真实页面截图见 [runtime-browser-p1.png](evidence/browser-runtime-p1/remediation/runtime-browser-p1.png)，大小为 `8114` 字节，SHA-256 为 `0D0AFD661F8984CD750C8587CF380A37615F99EFC0F0D68E4114057E2AF197F8`。

打包目录为 `dist-app/Pi GUI-win32-x64`，共 `1026` 个文件、`388292334` 字节、约 `370.3 MiB`。入口 `Pi GUI.exe` 为 `246324736` 字节、约 `234.9 MiB`，SHA-256 为 `AF72F1525F37DC1D09A76834C7645A5684F6AE5937FB95991176B39D5C3ADE6D`。包内后端 `resources/app/server.cjs` 的 SHA-256 为 `8AC22DD748F1C125B9AE182D85DCC5BED00AC6E0C2C41CD8FE506029FA3BF358`。

## 失败与修复历史

- 前一轮真实交互授权、上传、下载通过后，三个 Runtime 并发中的一次操作返回 `cancelled`。根因是导航或模态焦点转移被当成人工接管。最终控制同步修复后，同一最终运行的三 Runtime 并发返回 `ok,ok,ok`。
- 本次第一次复跑原生弹窗时，自动化只打开了文件选择器的“打开”拆分菜单，没有确认默认文件，上传操作按设计超时。该轮没有通过。随后对文件对话框执行明确的文件选择动作，完整上传、下载和后续并发场景在新进程中通过。
- 最终 stderr 出现 Electron `CloseMessageBox called with nonexistent ID`。测试继续完成且退出码为 `0`，但本次没有单独证明该原生消息在实际产品关闭流程中的全部影响，保留为残余观察项。
- 公开 IANA 页面加载时，页面内第三方搜索资源出现一次 TLS 握手失败。主页面成功加载并由 Chromium 读取，不据此声明所有第三方子资源均可用。

## 限制与残余风险

- 未执行独立子代理复审，原因是本轮用户明确要求由主 Agent 自行实现。
- Windows x64 正常沙箱真实 Electron 已通过。其他平台、代理网络、企业证书环境、特殊系统登录弹窗和异常磁盘条件未验证。
- 页面业务语义、验证码、密码与支付字段仍需用户接管。P1 不推断任意站点的业务后果。
- 持续视频编码、P3 实时小窗 UI 和 P2 设置页 UI 不属于本轮交付。
- 最终 exact-head PR CI、用户最终 P1 验收和人工合并决定仍待完成。

## 回滚

代码按三个提交边界回退，依次为共享契约与打包、Runtime 与 Electron 行为修复、验收材料。回退后关闭对应 Agent 权限即可停用能力。Chromium Profile 数据留在原有用户数据目录，不因代码回退自动删除。构建产物可删除后从回退后的源码重建。

## 结论

- 开发完成：是。约定修复与针对性回归已实现。
- 代码验收通过：待 exact-head PR CI 与用户 P1 最终验收。
- 允许合并：未授权。
- 允许发布：未授权。
