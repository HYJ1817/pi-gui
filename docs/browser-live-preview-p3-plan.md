# Browser P3：会话实时浏览小窗实施计划

**目标：** 在普通会话及有资格绑定的子会话内呈现同一 Runtime/Tab 的实时网页画面，独立管理画面订阅，不改变 Agent 的浏览任务生命周期。

**架构：** 继续由 Runtime Registry 持有 owner、Electron Browser Host 持有 Runtime、Tab 持有 WebContentsView。浏览活动是 Tab 执行的有界元数据投影；小窗读取已经接受的会话运行状态。Chromium screencast 与 P1 recording 共用单一帧源，可信 preload 提供独立订阅及确认接口。

**技术栈：** 原生 ESM、Electron CommonJS、Chromium CDP、现有 CSS Token/公共按钮/图标；不新增依赖。

## 基线和并行边界

- P3 分支：`feat/browser-live-preview-p3`。
- 独立工作树：`C:\Users\21022\.codex\worktrees\browser-live-preview-p3\pi-GUI`。
- 开发基线：`cc724629061d84cb043134731dbf6ec8218fc516`，合并 P1 PR #127。最终交付前已重构到 P2 合并后的 `fa5a9dd637ece7a1c75f159b710730d19658f744`，并重新完成组合回归。
- P1 PR head：`797d62f02e489854c41242c186f62cc19ed90c8a`。完整 PR CI run `47253017272`，core/ui/security/native/faults、build、gate 均成功；Devin 检查说明实际跳过完整审查，不当作独立代码复审。
- main 精确 SHA 的 push run `47259832059`、attempt 1 已核对为成功；五个 canonical 分组、Electron build 与 gate 均成功。
- 本地定向基线：P1 五套件 `32 + 25 + 13 + 11 + 12 = 93` 项，Runtime Host `96/96`，Runtime Secondary `26/26`。
- P2 设置、权限/Profile 管理、标签栏和工作台由其现有 owner 负责。P3 仅追加工作台定位入口，不重写工作台；不改思考动画。
- 用户要求专项及必要回归，完整 canonical 交给后续 P3 PR CI，结果出来前保持待验证；本轮按最新指示不创建 PR。

## 方案取舍

1. 采用同一 Chromium 页的 screencast 推送。与逐次 `capturePage()` 轮询相比，它避免重复重型捕获，并能使用 ACK 约束在途帧。保留单次 capture 接口兼容 P1。
2. 不创建第二 WebContents，不复制 Cookie/Profile，不调整页面 viewport。小窗仅按真实比例缩放帧。
3. 每个订阅一个在途帧，最多另保留一个最新帧；渲染端解码同样有界。订阅、帧和异步回写校验完整 scope、Tab 和订阅身份。
4. 停订阅仅释放观察资源。后台 Agent、标签、录制、登录状态和工具队列保持各自生命周期。
5. 连续浏览任务复用一个会话小窗。工具结束可更新活动文字；整体执行结束停止帧流并保留最后一帧。历史恢复只显示已保存的执行投影，不能触发 Runtime 分配。

## 并行实施

- [x] 源码研究：固定 T3 revision，读取活动、mini player、frame/ACK、接管和展开链，交付可定位引用及技术取舍。见 [参考记录](browser-live-preview-p3-reference.md)。
- [x] Electron 帧源：`electron/browser-live-stream.cjs`、`browser-agent.cjs`、`browser-runtime-host.cjs`、`preload.cjs`；包含 recording 共用、focus/销毁释放、ACK 超时和拒绝边界。`browser-view.cjs` 在 Runtime 文档就绪时同步后台渲染设置。
- [x] 活动与 UI：`browser-runtime-tabs.cjs` 的追加投影、`public/browser-live-preview.js` 和 CSS、`runtime-conversation.js` 最小挂载；独立 owner、折叠、终态和视图生命周期。
- [x] 展开路由：`runtime-secondary.js` 校验捕获 owner 和既有 Tab，必要时 select/control 后打开既有工作台；`app.js` 只注入回调。定向回归 `33/33`，保留原 26 项并新增 7 项。
- [x] 定向回归接入：新离线套件挂入 `package.json` 唯一 canonical 链；Electron 专项独立入口。
- [x] 真实 Electron：TEMP 网页、独立 Profile、四会话、真实动作和生产帧链；源码与 packaged-host 均为 94/94，连续帧/视频、时延/内存/积压、隐藏/结束停止资源和工作台同页证明见 [验收记录](browser-live-preview-p3-acceptance.md)。
- [x] 独立功能与安全/故障审查；最终组合审查为 Blocker 0 / Important 0，修复只基于可证实发现。
- [x] fixtures、离线重建、产物摘要/针对性产物验证和中文提交；本轮按用户最新范围只推送分支，不创建 PR，合并和发布未授权。

## 最终定向修复（基线 `6e4029a7`）

- 焦点恢复：保留 `app.js` 先展示 renderer、再通过 `createSessionFocus` 串行确认主进程的生产顺序。`browser-live-preview.js` 监听既有 `onFocus`，为请求捕获焦点确认序号；`not_focused` 只等待新的匹配确认，确认先于失败回复时消耗该确认恢复一次。owner、Tab、任务、历史、折叠和可见性守卫继续决定是否订阅，不新增延迟或轮询。
- 标签定位：`runtime-secondary.js` 使用 `onOpen` 的完整 scope 与 tabId，通过既有工作台定位。捕获展示意图代次，拒绝 A→B→A 的迟到回调；已展示的工作台保留用户选择。
- 小窗设置：扩展现有 Browser preferences 存储和可信 preload 事件，提供自动显示、默认展开、三档尺寸、保留末帧和主动收起后的恢复策略。五项均由实时小窗消费，工作台 `autoShowAgent` 独立保留。复用设置行、开关、选择器与 Token。
- 先红后绿：在 `tests/browser-live-preview.cjs` 和真实 Electron 专项补 renderer 先切换的两种焦点响应顺序，再实现恢复。其余边界以定向回归验证，完整 canonical 留待后续 PR CI，当前保持待验证。
- 实测层次：现有真实 Chromium/host/preload 专项、未经替换的生产 app 会话切换路径、重建后的实际产物分别记录；以 TEMP fake Pi 和本地站点隔离写入，不调用真实模型。
- 收尾：更新现有验收文件与最小截图/失败证据，独立功能及故障边界复审，中文提交并推送既有分支。用户随后明确“先别 PR，只推送”，本轮不创建 PR，等待人工验收。

## 追加 preload 契约

```js
subscribePreview(scope, tabId) // -> { ok, subscriptionId, tabId }
unsubscribePreview(scope, subscriptionId)
ackPreview(scope, subscriptionId, sequence)
onPreviewFrame(callback) // -> disposer
// 帧：{ scope, tabId, subscriptionId, sequence,
//       mimeType: 'image/jpeg', data, width?, height?, timestamp }
// 错误：{ scope, tabId, subscriptionId, code }
```

订阅必须来自可信应用主 frame，且 Runtime 是当前 focus。离开 focus 释放旧订阅；不能因为旧订阅结束而关闭页面或撤销 Agent 控制。迟到的 frame/subscribe/status 只释放其自身资源，不能作用于新 owner。

## 验证与证据

离线回归先红后绿，覆盖背压、ACK、录制共用、迟到结果、scope/Tab/代次拒绝、导航及销毁、会话 A→B→C→D→A、后台任务继续、折叠及页面隐藏、整体结束、历史不启动、接管与展开。UI 使用实际生产 CSS，深浅主题 × 宽/窄窗口、中文/英文长标签及键盘。

真实 Electron 证据记录来源 SHA/工作区差异、正常 sandbox、窗口与页面几何、真实工具动作、帧身份/数量/时间戳/摘要、连续画面、三会话以上隔离、内存采样及停订阅后计数。不能以截图文件存在或单帧代替实时验收。无模型调用和依赖下载；测试写盘仅限 TEMP。未运行、失败及环境限制如实保留。
