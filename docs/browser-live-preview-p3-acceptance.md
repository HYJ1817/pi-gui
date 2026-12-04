# Browser P3 验收记录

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

- [连续真实画面 WebM](evidence/browser-live-preview-p3/live-preview-continuous.webm)，142,614 bytes，SHA-256 `23e64bd9bfdecd0d5552bbdc449a9a3ddad6e8a9b591051d9d3d6ef58ea3e74d`。
- [四布局与连续画面说明](evidence/browser-live-preview-p3/README.md)、[资源曲线](evidence/browser-live-preview-p3/resource-curves.png)、[可校验摘要](evidence/browser-live-preview-p3/acceptance-summary.json)。
- 源码专项完整报告保留在 TEMP，SHA-256 为 `f67935de8ed9531f5dc7c4503b67f45c5334768e729c82fd99569aa7b659be93`；仓库摘要绑定同一测试身份和关键指标。

## 打包产物验收

`npm run build:app -- --rebuild` 从当前源码重建成功，生成 `dist-app/Pi GUI-win32-x64`。`npm run test:app` 为 **27/27**。Packaged-host 真实 Electron 专项为 **94/94、exit 0**，环境仍为正常 sandbox/context isolation，打包文件路径、HTTP bridge、preload 和 Chromium 帧链均来自实际产物。

packaged-host 工作集增长 `+98,994 KiB`，仍低于原门槛；收起 30 秒后工作集下降 `111,132 KiB`，GPU 下降 `112,059.2 KiB`。A/B/C/D 每页继续满足连续 4 个不同真实帧，A root frame / ACK 为 `503 / 503`，其余为 `4 / 4`。入口 `Pi GUI.exe` 为 246,324,736 bytes，SHA-256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`。

packaged-host 的完整报告 SHA-256 为 `65f050c3a8b4da6a75b76da15575a7c0e619b8eb4ff750e8f5c325dd3e27aa4c`，[摘要](evidence/browser-live-preview-p3/packaged-acceptance-summary.json) 与 [连续画面](evidence/browser-live-preview-p3/live-preview-packaged.webm) 已保存。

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
