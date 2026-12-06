# Browser P3 验收记录

## 最终定向修复（2026-12-04）

本节记录用户指定基线 `6e4029a7bc9cff7e8955ccf4ca66b88daf08d61a` 之后的三项修复。下方“修复前历史记录”保留原 P3 证据，不能代替本轮验证。分支为 `feat/browser-live-preview-p3`，P2 合并基线为 `fa5a9dd637ece7a1c75f159b710730d19658f744`。该 main 精确提交的 push CI [run 47270743027](https://github.com/HYJ1817/pi-gui/actions/runs/47270743027)、attempt 1，五个 canonical 分组、build、gate 成功；不将它记为本轮完整证明。

本轮验证发生在上述 HEAD 加待提交 diff，摘要记录产品/测试 SHA-256，专项前后 `identityStable=true`。产品与定向回归提交为 `6b8eecdc39a46e5bb6a47fcc93e576c386c45515`，提交后逐项核对与已验产品 hash 一致。最终报告提交可由 `git log -1 --format=%H -- docs/browser-live-preview-p3-acceptance.md` 定位。用户最新要求为“先别 PR，只推送”，本轮不创建 PR，不合并、不打 tag、不发布。完整 canonical 留待后续 PR CI，当前为**待验证**。

### 根因与最小修复

生产 `app.js` 先切换 renderer 当前会话，再经 `createSessionFocus` 请求主进程焦点。原小窗会在主进程仍聚焦旧 Runtime 时请求订阅；收到 `not_focused` 后保留失败请求，相同 Tab 的后续刷新不会再次订阅。旧 Electron 夹具先 `host.focus` 再切 renderer，掩盖了这一顺序。

`browser-live-preview.js` 复用 `onFocus` 和完整 owner 校验，为请求捕获当前焦点确认序号。只有被 `not_focused` 拒绝的当前请求遇到新的匹配确认，且原 `wanted()` 条件仍成立，才恢复一次。焦点先于 invoke 拒绝回复到达时也会比较序号并消费该确认。原 focus、可信 sender、权限、Tab 和 generation 校验保持；没有固定延迟、持续轮询或无限重试。用户收起、历史视图、结束任务、换 owner、隐藏窗口均继续阻止恢复。

`runtime-secondary.js` 将 P2 已有 `onOpen({scope,tabId})` 送入现有 `openBrowserPreview` 路径，先核对目标 Tab，再使用原工作台展示原页面。展示意图代次拒绝迟到的 preferences/status/select/control 及 A→B→A 回调。自动打开的工作台在用户尚未操作时可跟随新 Agent 目标；用户选择 Tab、导航、接管、隐藏或切换工具后停止自动跟随。小窗展开和接管仍使用精确 Runtime/Tab；原生接管同步发布的 `onTabs(control=user)` 不会作废本次显式接管。

设置沿用 P2 Browser preferences 的原子存储、可信 preload IPC、现有设置行/开关/选择器与主题 Token。保存成功才广播完整快照，renderer 先订阅变更后读取初值，拒绝迟到读取/保存覆盖。工作台 `autoShowAgent` 与小窗偏好独立。

| 小窗设置 | 默认值 | 实际消费者 |
| --- | --- | --- |
| Agent 浏览时自动显示 | 开 | 小窗显示及订阅资格；关闭立即释放预览，不结束 Agent |
| 默认状态 | 展开 | 当前及后续小窗，用户主动收起意图优先 |
| 尺寸 | 中 | 260 / 340 / 440 px，受容器宽度限制；不改网页 viewport |
| 任务结束保留画面 | 开 | 终态停止订阅；关闭时释放最后一帧并隐藏小窗 |
| 收起后自动恢复 | 下一任务 | 只在后续任务开始清除主动收起；“不自动恢复”保持到用户手动展开 |

### 修复前失败与修复后结果

| 场景/命令 | 修复前 | 修复后 |
| --- | --- | --- |
| `node tests/browser-live-preview.cjs` 焦点回归 | `focus event after refusal: matching confirmation renews subscription` 失败 | 原 59 项保留，新增 36 项，95/95 |
| `node tests/browser-live-electron.cjs --focus-regression` | 26 passed / 1 failed，匹配 focus 后仍超时 | 29/29，拒绝先到和确认先到均恢复，无新工具触发 |
| store/设置页 | 缺少五字段、成功保存缺事件、缺少五控件；原 17 个工作台断言仍通过 | store 62/62，UI 26/26，设置 Electron 42/42 |

失败摘要见 [焦点红证据](evidence/browser-live-preview-p3/final-fix/focus-red-summary.json)、[焦点修复后证据](evidence/browser-live-preview-p3/final-fix/focus-green-summary.json) 与 [设置红绿证据](evidence/browser-live-preview-p3/settings-red-summary.json)。失败运行未追认通过，未删原断言、降低门槛或减少图像字节。

### 定向测试

| 命令 | 实测结果 |
| --- | ---: |
| `node tests/browser-live-preview.cjs` | 95/95 |
| `node tests/browser-live-stream.cjs` | 16/16 场景、169/169 断言，skip 0 |
| `node tests/runtime-secondary.cjs` | 53/53（原 33 项保留） |
| `node tests/browser-access-store.cjs` | 62/62 |
| `node tests/browser-workbench-ui.cjs` | 26/26（原 17 项保留） |
| `node tests/browser-viewport-safety.cjs` | 40/40 |
| `node tests/runtime-conversation.cjs` / `runtime-browser.cjs` / `runtime-nav.cjs` | 170/170、126/126、36/36 |
| `node tests/browser-runtime-tabs.cjs` / `browser-agent-actions.cjs` / `browser-profiles.cjs` / `browser-network-boundary.cjs` | 59/59、25/25、13/13、12/12 |
| `node tests/thinking-dots.cjs` / `thinking-availability.cjs` | 90/90、34/34 |
| `node tests/split-workbench-ui.cjs` | 31/31，skip 0 |
| `node tests/electron-guard.cjs` / `modules.cjs` / `session-runtime.cjs` | 130/130、122/122、12/12 |
| `node tests/ci-test-plan.cjs` | 410 leaves、5 groups、coverage exact |

主要新增覆盖：A→B→C→D→A、focus 两种回复顺序和重复事件、旧 generation/owner/订阅、迟到成功 lease 自行释放、旧帧/终止不得污染新帧、历史/主动收起/任务结束不复活、自动 Tab 定位与用户选择、同步接管事件、五项偏好即时生效及迟到读取拒绝。没有添加新 canonical 套件或运行时依赖。最后复跑的 11 个相关入口日志位于 TEMP `pi-gui-p3-final-targeted`；其他定向结果来自本轮作者和独立审查运行。

### 真实 Electron 与实际产物

环境均为 Windows x64、Electron 44.4.3、Chromium 152.0.7977.130，正常 sandbox/context isolation，无 `--no-sandbox`。所有项目、会话、Profile 和页面写入均为 TEMP；不调用模型、不下载依赖。

| 层次 | 命令 | 结果与证据范围 |
| --- | --- | --- |
| 源码生产模块 + 合成外壳 | `node tests/browser-live-electron.cjs` | 94/94，exit 0，默认 120 秒 soak；真实 host/preload/扩展/Chromium/解码/工作台，[摘要](evidence/browser-live-preview-p3/final-fix/source-summary.json) |
| 实际打包模块 + 合成外壳 | `node tests/browser-live-electron.cjs --packaged-host` | 94/94，exit 0，同样 120 秒，[摘要](evidence/browser-live-preview-p3/final-fix/packaged-summary.json) |
| 包内未经替换的 renderer + 合成 backend | `node tests/browser-live-electron.cjs --packaged-host --full-renderer` | 49/49，exit 0；真实 app.js/session-selection/runtime-conversation/runtime-secondary，主动延后 focus 和 invoke 回复，A→B→C→D→A、换代保持同 WebContents、真实 onOpen 目标和用户选页保护，[摘要](evidence/browser-live-preview-p3/final-fix/packaged-renderer-summary.json) |
| 生产设置模块 + 真实 Electron IPC | `node tests/browser-workbench-electron.cjs --p2` | 42/42，exit 0；保存、事件、重读、P2 权限/Profile/工作台，[摘要](evidence/browser-live-preview-p3/settings-ui/settings-results.json) |
| 完整源码生产链 + TEMP fake Pi | `node tests/browser-live-electron.cjs --production-app` | 18/18，exit 0，identityStable=true；未经替换的 main/backend/Registry/renderer，[摘要](evidence/browser-live-preview-p3/final-fix/production-source-summary.json)、[实际界面](evidence/browser-live-preview-p3/final-fix/production-source.png) |
| 实际包完整生产链 + TEMP fake Pi | `node tests/browser-live-electron.cjs --packaged-host --production-app` | 18/18，exit 0，identityStable=true；实际包 main.cjs/server.cjs/renderer，[摘要](evidence/browser-live-preview-p3/final-fix/production-packaged-summary.json)、[实际界面](evidence/browser-live-preview-p3/final-fix/production-packaged.png) |
| 实际应用两进程设置重启 | 首进程 `PI_GUI_P3_SETTINGS_ONLY=1`，第二进程同 TEMP world、`PI_GUI_P3_RESTART_ONLY=1` | 保存 9/9 + 重启 8/8，两次 exit 0；五字段读回、关闭自动显示无帧/无小窗、开启后 large + collapsed，[配对摘要](evidence/browser-live-preview-p3/final-fix/settings-restart-summary.json)、[实际收起卡片](evidence/browser-live-preview-p3/final-fix/production-restarted-settings.png) |

两次完整生产运行均由原生侧栏执行 A→B→C→D→A，每次等待该 Runtime 的四个新帧且实际解码尺寸为 640×400；切换阶段没有新工具触发恢复。四个任务持续 running，四个 close 均 ok；9 次主进程 focus 事件均观测到 renderer 已经选中准确会话。帧总数 A/B/C/D 为 16/12/12/5。源码报告 SHA-256 `828600aa0ca7ee2e07e2b0236b4f3db8ae671d137b2c9a81ac9b338f7d379eb4`，包报告 `c41d636d250160dfc370a2828a70cf8c1bf12dd1e7acb39a3bff1d39e206d69e`。这里才覆盖生产会话切换顺序；49 项合成 backend 层只用于可控延迟/乱序，不能替代该层。

重启两进程使用同一 TEMP 项目、数据和 Profile，不清空偏好文件；两个独立 evidence 目录避免覆盖首报告。26 个产品、main/backend 和夹具文件前后一致。最终首进程报告 SHA-256 `2faf92e816e7915a1cbd050b3c8e79a394698c4381655fbd0e6c49bbac730435`，重启报告 `977ec99a8c453744a6442cb3fc55a6e50a86c15df8d614d410277a54e388682f`。读回五字段的持久性已验证；retain/reopen 的任务结束行为来自定向模块测试，未将该配对冒充所有设置的完整端到端证明。

首轮 9/9 + 7/7 的截图未显示卡片，不作为可见证据。夹具截图分支随后增加 `scrollIntoView`、两次 `requestAnimationFrame` 和实际 rect/style/hit 断言；最后 9/9 + 8/8 中小窗实际为 `440×73.333 px`、opacity 1、在视口内且 hitInside=true，人工查看截图有完整收起卡片。滚动前后 rect 相同，原报告不足以确认当时绘制状态。该增量仅修改测试截图分支，未改产品和四会话分支；18/18 的旧夹具 hash 据实保留，未冒充该增量后的新运行。

重启复现：先设置 `$env:PI_GUI_P3_SETTINGS_ONLY='1'` 运行 production-app，从输出 `P3 evidence` 取得 TEMP world 与 `launches.json` 的最终 Electron 路径。第二进程设 `PI_GUI_P3_ROOT` 为同 world，`PI_GUI_P3_EVIDENCE` 为新的 `evidence-restart` 目录，`PI_GUI_P3_PRODUCTION_APP=1`、`PI_GUI_P3_RESTART_ONLY=1`、`PI_GUI_P3_SETTINGS_ONLY=0`、`PI_GUI_P3_NODE` 为 node.exe 路径、`PI_GUI_P3_MODULE_ROOT` 为空，使用最终 Electron 路径运行同一绝对 `tests/browser-live-electron.cjs`，并等待退出。执行记录与参数见配对摘要；本轮 TEMP 自动配对脚本为 `C:\Users\21022\AppData\Local\Temp\browser-p3-settings-restart-pair.cjs`。

生产夹具失败历史另见 [压力失败摘要](evidence/browser-live-preview-p3/final-fix/production-stress-failure-summary.json)：原默认每 800 ms 无限 snapshot，A/B 共 109 次工具开始，变更采集 journal 在 46,737 ms 内处理 17 条 unknown_tool gap；C 已收到准确 send-click、Registry running，但在发送前等待中未到达 Pi。gap 和 settings 使用现有串行 evidence store 队列是可定位的负载线索，未将某个具体锁声称为已经实证的根因。最终夹具默认每任务一次正式 open 后保持 streaming，由真实 Chromium 动画持续出帧；未绕过工具/采集 guard，未改产品队列或延迟。旧压力模式保留 `PI_GUI_P3_REPEAT_TOOLS=1`，**尚未通过完整生产压力验收**；不把负载隔离记作产品修复。

源码 120 秒工作集增长 `67,287.2 KiB`，低于原 `163,840 KiB` 门槛；收起后下降 `109,704 KiB`。IPC p95 `1 ms`、解码 p95 `3 ms`、最大同时解码 1；A rootFrames/ACK `503/503`，B/C/D 各 `4/4`，最大在途 1，`capture=0`。包内 120 秒数值见对应摘要。录制和预览共用 CDP 源、隐藏小窗后台工具/网页继续、停止最后消费者释放源均在 94 项中实际断言。

构建执行 `npm run fixtures`、`npm run build:app -- --rebuild`，最终 `npm run test:app` **27/27**。六个关键 renderer 文件（preview JS/CSS、secondary、settings、app、session-selection）与 `dist-app/Pi GUI-win32-x64/resources/app` 逐项 SHA-256 相同，生产产品文件随后保持冻结。共享 Electron 路径偶发系统码 `2147483651` 时，使用既有离线同字节 TEMP 副本，SHA-256 `bf0fe749904ca9f713ccfb2427c519fa39d0bbd0337ba411ba08785802e8d548`；正常 sandbox 未绕过。

验收驱动末尾额外修正了两处测试问题：所有模式先强制校验退出码及 `identityStable`；完整 renderer/生产模式只有帧元数据，不误入需要 JPEG 文件的旧视频编码。强化后打包 renderer 49/49 已重跑。两个 120 秒运行的产品/测试身份与摘要保留，不将随后仅测试驱动差异伪记为新 soak。

### 截图与连续画面

设置页复用原平铺分组，无额外卡片边框、高亮区域和长说明。实测宽/窄为 1320×820、700×600 CSS px，DPR 1.5；所有页面 scrollWidth 等于窗口宽度。四张设置及四张小窗图均人工查看，标题省略、控件、比例、滚动和深浅主题未见阻断问题；截图来自真实 Electron 渲染的生产模块，外部内容为 TEMP fixture。

| 主题与窗口 | 设置页 | 实时小窗 |
| --- | --- | --- |
| 深色宽窗 | [设置图](evidence/browser-live-preview-p3/settings-ui/settings-preview-1320-dark.png) | [预览图](evidence/browser-live-preview-p3/final-fix/preview-dark-1320.png) |
| 浅色宽窗 | [设置图](evidence/browser-live-preview-p3/settings-ui/settings-preview-1320-light.png) | [预览图](evidence/browser-live-preview-p3/final-fix/preview-light-1320.png) |
| 深色窄窗 | [设置图](evidence/browser-live-preview-p3/settings-ui/settings-preview-700-dark.png) | [预览图](evidence/browser-live-preview-p3/final-fix/preview-dark-700.png) |
| 浅色窄窗 | [设置图](evidence/browser-live-preview-p3/settings-ui/settings-preview-700-light.png) | [预览图](evidence/browser-live-preview-p3/final-fix/preview-light-700.png) |

连续实际帧：[源码 WebM](evidence/browser-live-preview-p3/final-fix/source-continuous.webm)、[包内 WebM](evidence/browser-live-preview-p3/final-fix/packaged-continuous.webm)。尺寸测量见 [measurements.json](evidence/browser-live-preview-p3/settings-ui/measurements.json)。完整逐帧 JPEG/日志留 TEMP，仅保留代表图、视频与摘要。

### 实际修改文件与 T3 参考

产品仅七个文件：`public/browser-live-preview.js`（焦点恢复与偏好消费者）、`public/browser-live-preview.css`（两档额外尺寸）、`public/runtime-secondary.js`（准确 Tab 与展示意图）、`public/browser-settings.js`（原页五项控件）、`electron/browser-access-store.cjs`（闭集偏好与持久化）、`electron/browser-runtime-host.cjs`（保存后广播）、`electron/preload.cjs`（事件与 disposer）。`public/app.js`、`session-selection.js`、`runtime-conversation.js` 及思考动画无本轮 diff；主进程焦点/权限/Profile/浏览器帧源机制未修改。

相关回归修改：`tests/browser-live-preview.cjs`、`runtime-secondary.cjs`、`browser-access-store.cjs`、`browser-workbench-ui.cjs`；Electron 专项修改：`tests/browser-live-electron.cjs`、`tests/fixtures/browser-live-shell.html`、`browser-settings-electron-scenarios.cjs`，新增 `browser-live-full-app.js`、`browser-live-production-app.cjs`、`browser-live-pi.cjs`。文档为本记录、原 P3 plan/reference 与其必要证据。无版本/依赖/workflow 变更。

T3 固定 revision `58c7ed114815d56d1ffdb91780d725051cc343e1`，详细链接见 [reference 第 13 节](browser-live-preview-p3-reference.md#13-最终修复采用的源码对照)：`agentOpenedPreviews.ts:43–62、87–124`（精确 Tab/首次快照基线）、`previewStateStore.ts:184–249、307–371`（事件与快照代次）、`rightPanelStore.ts:536–542、561–608、839–875、1225–1231`（用户动作与自动展示）、`previewMiniPlayerStore.ts:15–150`（source/尺寸/关闭独立）、`ThreadPreviewMiniPlayer.tsx:132–165、241–244、474–483`（复用源/展开/关闭）。五项同名偏好是 Pi-GUI 适配，不声称 T3 原版有五个同名选项。

### 独立审查、剩余边界与回滚

本轮已有独立功能审查与独立故障/权限边界审查，产品均未发现可证实的 Blocker/Important。功能审查独立运行 10 套 844/844；故障审查 6 套 531/531 加 TEMP 对抗 24/24，共 555/555，涵盖重复 redraw 不循环、早 focus 一次消费、迟到 lease 释放、旧帧 ACK、历史不复活和 foreign sender/child frame/origin/原型键偏好拒绝。最后冻结的七产品文件、全部回归及 Electron 夹具增量已再经独立上下文只读复审，**Blocker 0 / Important 0 / Nit 0 / Pre-existing 0**；另独立重跑四套 **236/236**，syntax/diff 检查 exit 0。见 [复审摘要与产品 hash](evidence/browser-live-preview-p3/final-fix/review-summary.json)。审查不代替各层实际运行或用户验收。

未验证：完整 canonical（用户明确交后续 PR CI，当前不创建 PR，分支 push 不触发该仓库 main/PR CI）、真实 Pi/供应商/模型、OS 权限弹窗、NSIS 安装/原位置升级、macOS/Linux、包内设置页的独立视觉交互、英文长文案布局、无限高频 snapshot 的完整生产压力验收。定向、正常负载下完整生产链及重启通过不等于用户已完成人工验收。

交付状态：三项定向开发已完成；本地定向、真实生产源码/包及设置重启均有通过证据，独立复审无新增阻断；完整 canonical 与人工验收仍待完成。仅授权中文提交并推送既有分支，未创建 PR，未取得合并或发布许可。

回滚按提交边界：回退本轮产品和相关回归提交，再按需回退 Electron 验收基建、文档证据提交，重新 `npm run build:app -- --rebuild`。新增偏好向后兼容，无迁移；停止小窗订阅不关闭 Agent、Tab 或 Profile，不删除 P1 录像。合并和发布未授权。

---

## 修复前历史记录（截至 `6e4029a7`）

以下各节保留当时的环境、结论与未验证项，仅用于追溯。

## 基线与交付边界

- 分支为 `feat/browser-live-preview-p3`。重构到 P2 合并后的 `origin/main` 基线 `fa5a9dd637ece7a1c75f159b710730d19658f744`；P2 来自 PR #128，P3 实现提交从 `10c08835` 开始，源码和验收文档提交从 `afe42d22` 开始。
- 最终交付提交可用 `git log -1 --format=%H -- docs/browser-live-preview-p3-acceptance.md` 定位。真实 Electron 专项绑定的 HEAD 为 `afe42d228f469e7a9700450225825c3c330c1650`；其后的交付差异只包含紧凑预览帧规格、精确规格回归、packaged-host 平铺 preload 夹具映射、本验收记录和证据文件。专项报告在产品/测试文件前后均记录 `identityStable=true`。
- P3 在会话执行过程中显示 Agent 实际操作的同一 Chromium 页面。小窗随会话和窗口可见性切换，保留后台任务与录制生命周期；展开和接管使用既有工作台。身份、权限、P1 兼容接口及变更文件见 [实现说明](browser-live-preview-p3.md)。T3 Code 分析固定于 `58c7ed114815d56d1ffdb91780d725051cc343e1`，见 [源码参考](browser-live-preview-p3-reference.md)。
- 页面帧来自既有 WebContents 的 Chromium screencast，不创建第二个 WebContents、不轮询 `capturePage()`、不修改页面 viewport。真实 Chromium ACK 与 renderer ACK 分离，所有订阅按 Runtime、Tab、文档、generation 和订阅序号隔离。
- 纯预览流使用 `640×400`、JPEG 质量 60、`everyNthFrame=3`；仅录制保留 P1 原 `960×640`、质量 65、`everyNthFrame=2`。预览先启动后加入录制时，共享源保持紧凑规格以避免重启中断；这是已记录的性能/画质取舍。

## 定向回归

| 检查 | 实测结果 |
| --- | ---: |
| `npm run test:browser-live-preview` | stream 16/16 场景、169/169 断言；preview 59/59 |
| `node tests/browser-runtime-tabs.cjs` | 59/59 |
| browser actions / profiles / access / network | 25/25、13/13、17/17、12/12 |
| `npm run test:browser-workbench` | 工作台 17/17；viewport 40/40（原 36 项保留） |
| runtime-conversation / secondary / nav / browser | 170/170、33/33、36/36、126/126 |
| thinking-dots / thinking-availability | 90/90、34/34 |
| electron-guard / modules / app-check | 130/130、122/122、27/27 |
| 组合审查同口径累计 | 1191/1191；viewport 的 40 项为 `node:test` 用例，其余按各套件断言口径 |
| `node tests/ci-test-plan.cjs` | 唯一 canonical 链 410 个叶子，完整映射到五组 |

组合独立审查结论为 Blocker 0 / Important 0 / Minor 1。P2 的 `logicalSession/sessionDenials`、`syncAccess/saveAccess`、Tab/Profile rebind、Profile `inUse`、preferences、崩溃恢复、多标签工作台、自动展示和链接目标均保留。Minor 是旧验收文档仍写 rebase 前基线；本文件已经改用最终口径。

## 真实 Electron 源码验收

`node tests/browser-live-electron.cjs` 使用默认 120 秒 soak、原 `160 MiB = 163840 KiB` 门槛，实测 **94 passed / 0 failed，exit 0**。环境为 Windows x64、Electron 44.4.3、Chromium 152.0.7977.130、正常 sandbox/context isolation、无 `--no-sandbox`。共享 Electron 路径首次返回系统码 `2147483651`，测试按既有逻辑使用同字节 TEMP 副本；两份 binary SHA-256 均为 `bf0fe749904ca9f713ccfb2427c519fa39d0bbd0337ba411ba08785802e8d548`。

120 秒预览流的工作集首/末稳定值为 `1,211,533.6 / 1,300,314.8 KiB`，增长 **+88,781.2 KiB**，低于原门槛；峰值 `1,350,836 KiB`。GPU 首/末为 `270,162.4 / 377,086.0 KiB`，增长 `+106,923.6 KiB`；最后 30 秒总工作集斜率为 `-18,591.19 KiB/min`。收起预览后的 30 秒内，总工作集下降 `111,147.6 KiB`、GPU 下降 `111,798.4 KiB`。

IPC 帧时延 p95 为 2 ms，JPEG 解码 p95 为 3 ms，最大并发解码为 1。A Runtime 的 manifest 含 194 张不同 JPEG，最长连续不同帧为 63；B/C/D 各含 4 张不同帧，且均在切到时满足连续 4 帧真实解码。A root frame / ACK 为 `503 / 503`，B/C/D 均为 `4 / 4`，所有运行时最大在途帧为 1、`capture=0`。四个后台网页和四 Runtime 工具流在 soak 期间持续前进，跨会话导航与后台任务未被切换中断。

四 Profile、指定非选中 Tab、同一 WebContents/Profile 展开、HttpOnly 登录状态与 local state 保留、显式接管、收起/离开/窗口隐藏停止帧源、普通工具继续、录制共源、历史不重开浏览器、普通对话与既有思考动画路径不变均有实测断言。本阶段没有修改思考动画文件。

验收材料：

- [连续真实画面 WebM](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/live-preview-continuous.webm)，142,614 bytes，SHA-256 `23e64bd9bfdecd0d5552bbdc449a9a3ddad6e8a9b591051d9d3d6ef58ea3e74d`。
- [四布局与连续画面说明](evidence/browser-live-preview-p3/README.md)、[资源曲线](evidence/browser-live-preview-p3/resource-curves.png)、[可校验摘要](evidence/browser-live-preview-p3/acceptance-summary.json)。
- 源码专项完整报告保留在 TEMP，SHA-256 为 `f67935de8ed9531f5dc7c4503b67f45c5334768e729c82fd99569aa7b659be93`；仓库摘要绑定同一测试身份和关键指标。

## 打包产物验收

`npm run build:app -- --rebuild` 从当前源码重建成功，生成 `dist-app/Pi GUI-win32-x64`。`npm run test:app` 为 **27/27**。Packaged-host 真实 Electron 专项为 **94/94、exit 0**，环境仍为正常 sandbox/context isolation，打包文件路径、HTTP bridge、preload 和 Chromium 帧链均来自实际产物。

packaged-host 工作集增长 `+98,994 KiB`，仍低于原门槛；收起 30 秒后工作集下降 `111,132 KiB`，GPU 下降 `112,059.2 KiB`。A/B/C/D 每页继续满足连续 4 个不同真实帧，A root frame / ACK 为 `503 / 503`，其余为 `4 / 4`。入口 `Pi GUI.exe` 为 246,324,736 bytes，SHA-256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`。

packaged-host 的完整报告 SHA-256 为 `65f050c3a8b4da6a75b76da15575a7c0e619b8eb4ff750e8f5c325dd3e27aa4c`，[摘要](evidence/browser-live-preview-p3/packaged-acceptance-summary.json) 与 [连续画面](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/live-preview-packaged.webm) 已保存。

## 先失败、后定位

1. ACK 故障注入先复现了协议 ACK 永久悬挂、旧 ACK 失败清除新订阅和 `stopScreencast` 悬挂阻断后续订阅；最终回归覆盖协议期限、订阅代次、迟到结果和停止超时恢复。
2. 首轮功能审查先复现同 Tab 导航显示旧文档像素，以及无关 active Tab 失效令健康显式目标停播。两者分别通过文档换代清理目标可用性和以显式目标订阅结果判定，并保留为永久回归。
3. Windows parked Runtime 首次稳定出现最高页面之外的其他 Runtime 无连续帧。直接 `setBackgroundThrottling(false)` 只能暂时恢复，新文档又失效；最终仅在 Runtime 已有 `dom-ready` 路径重新同步原设置。真实 controller/Agent probe 四页累计 366/366/367/368 帧，慢资源加载期间仍连续出帧，几何、层级、焦点和 viewport 未改。
4. 原 `960×640 / q65 / every2` 预览流在 P2 合并后真实 Electron 为 93/94，唯一失败是工作集增长 `321,487.2 KiB`；收起后 GPU 下降约 `250,827.2 KiB`。该红证据已保留在 [historical-failure-summary.json](evidence/browser-live-preview-p3/historical-failure-summary.json)。按 340 px 小窗实际像素需求将纯预览降为 `640×400 / q60 / every3` 后，同一代码和相同门槛转绿；没有提高门槛或删除断言。
5. packaged-host 首次为 12/13，原因是产物平铺了 `electron/preload.cjs`，夹具仍寻找 `resources/app/electron/preload.cjs`。失败报告摘要已保留；只修夹具路径映射，不改产品后 packaged-host 94/94 转绿。

## 回滚

回退 P3 功能、专项和验收提交，再按仓库既有命令重建 Electron。P1 数据与用户 Profile 由原 Runtime 持有，P3 无数据迁移。停止预览订阅不关闭 Agent 任务或页面；回滚不会删除 P1 数据。

## 未验证边界

- 按任务要求没有反复运行完整 `npm test`，也没有把本地定向结果写成完整 canonical 或远端 CI 通过。
- 真实 Electron 专项使用 TEMP 网页、生产 preload/Runtime/extension/Chromium 帧链和合成应用外壳；未覆盖完整应用组合中的真实 Pi/模型、原生权限对话框、重启持久化和其他平台。
- 已验证 `dist-app` 解包应用的 packaged-host 路径和 `test:app`，未生成或安装 NSIS 安装器。
- 合并与发布未执行。
