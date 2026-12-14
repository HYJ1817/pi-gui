# 会话执行过程与工作记录优化

前半部分保留 PR #150 原始 Linux 验收记录，含当时的参考版本与未验证项。本轮记录从[源码复审与整改](#源码复审与整改)开始，另见 [Windows Runtime 实机验收](#windows-runtime-实机验收)中的首次失败、复测和同机性能对照。

## 范围和参考

基线：`172584d5b67595029a527c9129b40093ed2d77f0`（PR #149 合并后的 main，精确 push CI 成功）。T3 Code 参考固定到 `3f8d8df3c090d08352043872a3c922fb8be1584c`。本轮从运行中的 Thinking / tool activity 延伸到工作组、追加输入、并行、详情、历史和降级视图；保留现有 Pi 协议、执行模型、owner/generation、受控工具详情和动画参数，不引入依赖、网络请求或新状态来源。

| T3 源码（固定提交） | 核对点 | pi-GUI 实施 |
| --- | --- | --- |
| [MessagesTimeline.logic.ts](https://github.com/pingdotgg/t3code/blob/3f8d8df3c090d08352043872a3c922fb8be1584c/apps/web/src/components/chat/MessagesTimeline.logic.ts)（liveWorkEntryLabel、activeToolEntries、work-live） | 最新活动以响应、尝试和已知边界确定；有意义的动作名；等待与失败分开处理 | 复用原生实时证据，前段和后段独立状态、当前步骤取有真实运行证据的实际顺序；历史不合成活动 |
| [TimelineWorkGroupRows.tsx](https://github.com/pingdotgg/t3code/blob/3f8d8df3c090d08352043872a3c922fb8be1584c/apps/web/src/components/chat/TimelineWorkGroupRows.tsx)（WorkingTimer、ExpandedWorkGroupEntries、LiveWorkEntryTimelineRow） | 独立计时、按稳定键保留组、展开和随尾部更新、当前行紧凑展示 | 每段拥有独立行缓存、详情 lease 和披露；原生降级仅有可信时间时计时；检查中的详情、焦点及选择不被分页或结算移走；紧凑原位浮字 |
| [WorkLog.tsx](https://github.com/pingdotgg/t3code/blob/3f8d8df3c090d08352043872a3c922fb8be1584c/apps/web/src/components/chat/WorkLog.tsx) 与 [TimelineWorkEntryRow.tsx](https://github.com/pingdotgg/t3code/blob/3f8d8df3c090d08352043872a3c922fb8be1584c/apps/web/src/components/chat/TimelineWorkEntryRow.tsx) | 紧凑活动行和原地详情 | 复用 pi-GUI 24px 行、原生图标和已有样式 Token，修复不可见箭头，保留原有明细字段与访问控制 |

保留现有产品默认打开运行中工作和用户显式选择；不照搬 T3 的 React/LegendList 或添加其 shimmer，也不扩大历史读取或修改 P5 数据归属。已结束任务的主折叠仍展示整轮耗时，早期活动段在本轮仍运行时只用自己的观测边界。未知时长省略。

## 已确认发现及处置

| 发现 | 定位与触发 | 修复与验证 |
| --- | --- | --- |
| F1 | `execution-timeline-view.js` 原 turn 层共享 rows；两段并行／追加输入后后段更新清空前段 | 每个 segment 独立缓存；迁移前释放旧详情 lease；两段同时展开、独立开合和结算回归 |
| F2 | 早期段和尾段共享 turnStatus；续段用最后完成时间冻结当前时钟；无结束时间时无计时 | `ui/turn-fold.js:segmentFoldState`，区分活跃后段和上一个已经结束的段；真实旧段并行仍活动；无证据不造时钟 |
| F3 | P5 默认自动收起忽略查看详情、文本选择、焦点；滚动分页可以移走检查中的旧行 | 保留交互中的行和披露；显式选择仍优先 |
| F4 | 折叠运行步骤只展示 generic title，工具与 Thinking 原生回退不一致；工作摘要一项被双重计数 | 安全动作／参数摘要、native 当前活动识别、正确单行计数；同名 basename 不当成文件 identity |
| F5 | 原生降级在无事件时不推进耗时；Classic 正常 live 输入未携带当前保守计时标记 | 活跃视图持有一个计时器，停用/切出释放；已接受本轮输入写 display-only 时间，interrupt 清除，真实 settled 覆盖 |
| F6 | 新的 Classic 输入计时暴露 SSE echo 先到、延迟 HTTP ACK 后到会重复重绘原输入，擦除时间 | echo 已应用后 ACK 只确认，不二次重绘/重绑；生产 Classic 编辑夹具回归 |
| F7 | 实际 P5 group 的 marker border 被后置 CSS 清零且无 svg；当前步骤被标题弹性推到最右侧 | 共用现有 chevron SVG、折叠态 transform none、展开旋转 90°；当前步骤紧跟计时标题；深浅色和宽/窄 viewport 真实渲染 |

独立审查确认 F1–F5 与 F6、F7 的最终增量；审查和测试/发布许可分开。无新增服务端读写、权限、身份或持久化 schema。UI 与原生数据测试覆盖历史、恢复、编辑、并行、详情及动画；没有宣称真实模型运行结果。

## 实测

Node 24 / Linux，使用锁文件依赖，未新增依赖，真实数据零写入。五个新增 DOM 回归场景使用同一测试文件覆盖原始基线，5/5 在旧代码失败；修复后全部通过。

| 命令／范围 | 结果 |
| --- | --- |
| `node --test tests/turn-fold.cjs tests/conversation-work-fold.cjs tests/session-ux-p5-view.cjs tests/conversation-flow.cjs` | 54/54 |
| `node tests/ui2-classic.cjs` | 55/55 |
| `npm run test:session-ux-p5-ui` | view 9/9、Classic 17/17、Runtime 3/3 |
| `npm run test:session-ux-p5-recovery` | 22/22；历史、重连和持久化 |
| `node tests/execution-step-float.cjs` | 57/57；原浮字动画状态不变 |
| `node tests/global-motion-disclosure.cjs` | 20/20 |
| `node tests/message-edit-ui.cjs` | 52/52 |
| `node scripts/run-test-group.mjs --validate` | 456 叶命令，原有五组完整映射 |
| `node tests/execution-view-dom-ordering.cjs` | Windows-only harness，Linux 跳过，不计通过 |

以上存在重复覆盖，不相加作为独立数量。完整 canonical 及准确 PR CI 待远端运行；Windows 正常 sandbox、打包和真实 Pi/模型未验证。Linux 无可执行系统 Chromium；安装锁定 Electron 后以实际 Chromium 离屏页面、生产 CSS 和生产 view 复验（no-sandbox，不冒充正常桌面环境）。最初 capturePage 返回 1×1；改用 CDP 的 viewport 与 captureScreenshot 重试，产出 1000×340 / 700×340，并实测折叠箭头 14px、标题到当前项间隔 6px、状态正确、真实动画节点 2 个。

复现（Linux，已安装仓库 Electron）：`EXECUTION_RENDER_OUT=docs/ui/execution-worklog-live-evidence node_modules/electron/dist/electron --no-sandbox --headless --ozone-platform=headless tests/fixtures/execution-worklog-render.cjs`。夹具不依赖真实账号、模型或用户数据。

- [运行中展开（深色）](ui/execution-worklog-live-evidence/expanded-dark.png)
- [运行中折叠（深色）](ui/execution-worklog-live-evidence/collapsed-dark.png)
- [700px 浅色折叠](ui/execution-worklog-live-evidence/collapsed-light-700.png)

回滚：按本 PR 的完整提交回退，源码、测试与验收记录一并撤销。无用户数据迁移或外部服务变更。

## 源码复审与整改

本轮从独立工作树核对 [main `172584d5`](https://github.com/HYJ1817/pi-gui/commit/172584d5b67595029a527c9129b40093ed2d77f0) 到 [PR #150 原提交 `e28888b5`](https://github.com/HYJ1817/pi-gui/commit/e28888b59f73d1d1b2ee8b021c5d83e1be3a749d) 的完整差异、测试和上文验收记录。后者是前者的直接子提交，也是本次工作区验证的起点。涉及会话恢复、运行归属和输入写入，按高风险审查。实现沿用 Pi RPC、Runtime Registry、原生会话文件、P5 执行记录与现有依赖。用户可从会话执行中的输入框、工作记录和历史消息进入相应功能。行为契约见[会话界面](conversation-ui.md)、[架构](architecture.md)和[全局 UI/UX 规范](ui/design-system.md#对话与执行过程)。

### T3 Code 源码对照

首次拉取官方 `main` 后按 [35fb9a82](https://github.com/pingdotgg/t3code/tree/35fb9a82230a56167612031306efbe74b0375825) 追踪以下桌面链路，表中行号对应这次拉取。随后再次获取 [ade55e2c](https://github.com/pingdotgg/t3code/tree/ade55e2c2f2705d5c8477f9a9312feac8b142ae1) 并复核链路增量。下表服务端文件位于 `apps/server/src/orchestration-v2/`，客户端状态位于 `packages/client-runtime/src/state/`，聊天组件位于 `apps/web/src/components/chat/`。

| 环节 | T3 Code 源码与行为 | pi-GUI 采用方式 |
| --- | --- | --- |
| Provider | `packages/provider-pi/src/server/adapter.ts:953,2537–2819` 用原生序号、内容索引及调用身份归并流式消息和工具，收到用户回显后消费排队输入。 | `execution-timeline-adapter.js` 保留每个真实回显的位置。RPC 应答负责确认提交，用户消息负责划分追加段。 |
| 轮次与尝试 | `ProviderTurnStartService.ts:2872–2885`、`RunExecutionService.ts:437,517,975–1080`、`ProviderRuntimeRecoveryService.ts:501–750` 分别校验 run、attempt、provider turn 和恢复归属。 | 用现有 turn、attempt、owner、运行代次和分支证据划定活动范围。重试、压缩续跑和最终结算分别处理。 |
| 事件与投影 | `ProviderEventIngestor.ts:680–819` 归约工具、子代理、消息、计划和追加。`EventSink.ts:575–673` 提交后发布。`ThreadLiveEventCoalescer.ts:18–76` 仅合并同一线程、run、实体的可替换更新。 | `runtime-registry.js` 逐条发出 `runtime_event`，省去纯内容帧的重复状态广播，保留首次越过回放预算的状态。`runtime-conversation.js` 合帧绘制工具，审批与结算即时处理。 |
| 重连与历史 | `ThreadStream.ts:119–140,346–425` 限制重放，超界切快照。客户端 `threadStream.ts:45–107` 校验游标，`orchestrationV2Projection.ts:212,333,535,620` 投影正文和活动，`threadHistoryMerge.ts:156,360` 合并历史，`threadDetail.ts:231–295` 区分结构和正文变化。 | 复用原有恢复窗口，按会话、分支和游标接收快照。缺乏执行记录时回退原生历史。只有同一轮的已验证别名可继承展开选择。 |
| 工作活动 | `apps/web/src/session-logic.ts:319–512,615–666,1027–1159` 按执行节点与 run 定位 attempt，统一工具、重试、压缩与错误状态。`apps/web/src/hooks/useIncrementalTimelineEntries.ts:46–83` 复用稳定投影。 | `ui/work-presentation.js` 复用 Browser、MCP 和常用工具分类，Skill 使用已知工具名。只展示当前权限内的文件、命令和子任务摘要，保留工具失败和随后成功的回复。 |
| 分段与当前步骤 | `MessagesTimeline.logic.ts:1198–1294,1375–1561,1694–1711,2027–2175` 按响应分组，在本轮尝试中定位活动。`:2990–3198` 和 `useTimelineRows.ts:54–113` 复用结构稳定的行。 | `execution-timeline-view.js` 与 `conversation-work-log.js` 按追加输入分段，按真实运行项统计并行和选择当前动作。等待、停止和结算撤下活动动画，保留原浮字及四点动画参数。 |
| 工作行与详情 | `TimelineWorkGroupRows.tsx:118,177–352,669–774` 分开处理 `WorkingTimer`、`ExpandedWorkGroupEntries` 与 `LiveWorkEntryTimelineRow`。`TimelineWorkEntryRow.tsx:274–328,402–462,633–878` 按稳定键展开详情。`WorkLog.tsx:153–184` 判断输出尾部跟随。 | 复用 24px 原生活动行、手动披露、受控详情和耗时证据。切离 Runtime 暂停视图计时与预览，保留内容节点。 |
| 虚拟列表与阅读锚点 | `MessagesTimeline.tsx:1854–1889,2005–2052` 复用行并保留选区跨越的范围。`useTimelineFollow.ts:165–249,435–484`、`useTimelinePositionRestore.ts:54`、`timelineScrollAnchoring.ts:94–116` 按线程处理滚动意图和恢复。 | 沿用每次 40 项的按需加载，保留活动、选区、焦点和展开详情所需的行。人在底部时跟随，上滚后按原阅读位置恢复。 |
| Markdown | `apps/web/src/components/ChatMarkdown.tsx:542–575,2321–2408` 和 `markdownStreamBlocks.ts:1–135` 区分稳定块与开放尾块，考虑跨块语法。 | Classic 与 Runtime 共用 `markdown.js` 的 `updateMessageMarkdown`。原解析器仍解析全文，比较转义后的顶层渲染结果，只替换变化部分。末帧释放上次绘制缓存，文件链接和图表沿用原有处理。 |

第二次拉取中，`MessagesTimeline.logic.ts` 在缺少子代理、折叠或附加行时复用已有数据，`threadDetail.ts` 从 `quietThreadAtomFamily` 取结构，`threadStatus.ts` 独立判断待处理请求。`ChatMarkdown.tsx` 从所属文档读取选区，`MessagesTimeline.tsx` 为上下文压缩复用 `WorkLogRow` 并支持错误文本。对应实现采用结构稳定时只更新流式尾节点、单独处理审批、从节点所属文档取选区、压缩复用一条活动行。pi-GUI 继续使用原生 DOM 和现有分页。另核对移动端 `packages/client-runtime/src/work-log/threadFeed.ts` 的 `buildThreadFeed`，本次实机范围为桌面端。

交付前再次拉取上游 [2a81d47e](https://github.com/pingdotgg/t3code/tree/2a81d47ea6ea6d59ff250f06e3018dd0cf50f8b9)。核对 `ProviderEventIngestor`、`EventSink` 和 `ProjectionStore` 的提交时去重与批量写入、`RunExecutionService` 对可见线程用量的刷新、`foregroundWork` 依据运行身份区分工具结束和整轮结束。`threadDetail.ts` 按上次观察到的结构校验行索引，`TimelineWorkEntryRow` 统一问题与回答附件的历史投影。pi-GUI 在现有投影上复核当前尾块、前后台绘制范围及整轮结算，沿用 Pi 和 P5 的存储与附件权限契约。

### 复现、修复与回归入口

| 可复现问题 | 根因与处置 | 回归入口（`tests/`） |
| --- | --- | --- |
| 在 40 项活动中从第 1 行选到第 4 行，再追加 3 项，选区中间两行消失。展开后切换会话也可能失去原节点。 | 旧逻辑只看选区端点。`ui/text-selection.js` 用 `Range.intersectsNode` 保留相交范围，切换时暂停绘制，恢复同一会话时复用节点。 | `session-ux-p5-view.cjs`、`conversation-flow.cjs`、`file-links-ui.cjs` |
| 实时手动展开 `activity:b3`，同轮恢复为 `activity:h3` 后折叠。 | 原分段键依赖临时块 ID。`execution-timeline-view.js` 在已核实别名的同一轮内按追加顺序读取偏好，兼容旧键，HTML 边界单独计。 | `session-ux-p5-view.cjs`、`session-ux-p5-runtime-recovery.cjs` |
| Classic 最终消息的多段 Thinking 倒序，正文后出现的 Thinking 被提前。Runtime 交错片段重建时错位，超长回复尾部丢失。 | `classic-execution-view.js` 只提取连续前置思考并保序。`runtime-store.js` 和 `runtime-timeline.js` 按原生内容索引校正末帧，历史保留思考来源。覆盖 101、240、300 段及超长文本。Runtime 窗口上限为 240 块、1,048,576 字符预算，P5 默认提取 100 段。 | `session-ux-p5-ui.cjs`、`runtime-store.cjs`、`session-ux-p5-runtime.cjs` |
| 重试编号重新从 1 开始时被旧记录吞掉。生成前的压缩缺少反馈。等待中的工具计入并行，最后一项等待时仍显示运行。 | `nextRetryState` 按本次重试生命周期去重。生成前的自动压缩只关联唯一待处理 prompt。工作行按真实状态显示等待、运行、失败和耗时。工具 ID 复用时校验最新活动及工具名，Diff 读新旧计数字段。 | `session-ux-p5-model.cjs`、`runtime-store.cjs`、`session-ux-p5-view.cjs`、`ui2-classic.cjs` |
| 追加可能在 Pi 确认前清稿，跨轮送达或被同文回显混淆。确认期间 Stop 可能不可用。 | `runtime-routes.js` 将追加请求的 `cursor` 传给 Registry 的 `steerCursor`。准入、异步校验后和写入前核对活动轮次，按独立请求 ID 与命令匹配应答。拒绝或确认丢失保留草稿，等待时仍能停止。原生回显按事件次序逐条显示。 | `runtime-registry.cjs`、`session-ux-p5-model.cjs`、`conversation-flow.cjs` |
| 断线和实例关闭后仍有运行行。首次恢复中发送可能卡住，新会话刚结算时子任务读取返回 409。 | `runtime-store.js` 关闭未结束的块并清理暂态。`runtime-models.js` 在同记录、代次、工作区、预期原生身份及发送意图均一致时允许首次绑定。`subagent-tasks.js` 等待历史可读再查清单，实时事件照常到达，失败保留已有内容和刷新入口。 | `runtime-store.cjs`、`runtime-models.cjs`、`native-subagent-ui.cjs`、`conversation-flow.cjs` |

**Pi 追加与故障注入。** 隔离 Pi 1.10.0 接入本机协议夹具，首个回答阻塞期间追加两次。两次排队应答在序号 12、14，用户回显在 23、33，均缺 `generationRequestId`。序号 47 开始下一轮。两个生产适配器均得到本轮追加 2 条、下一轮 0 条，首轮完成且记录完整。另用受控适配器扣留应答，实钟 10006.7 ms 后返回 `acceptance_unknown`。迟到的旧成功应答未覆盖新请求的拒绝，结算后回到空闲。

### 同机微基准

Windows、Node 24.22.1，比较原 PR 和各项修复落地后的工作树。下表分别测量归约、无布局的 DOM 更新及含布局的渲染。完整桌面交互数据另见[与原 PR 同机对照](#与原-pr-同机对照)。

| 负载与计量方式 | 原 PR | 整改后 |
| --- | --- | --- |
| P5 与 store 同步接收 5,000 次 `abc中文` 增量，输出均为 25,000 字符，按运行次序列 4 次耗时 | 253、229、201、198 ms | 94、83、76、71 ms |
| jsdom，`conversation-flow.cjs` 的 Runtime 入口，已有 20 轮，连续 3 批各 100 个 Markdown 增量。记录每批耗时和 `MutationObserver` 记录数 | 574.773、941.997、3836.125 ms，每批 8,900 条 | 30.328、69.289、99.442 ms，每批 100 条 |
| Electron 44.4.3 正常沙箱，7,480 字符前缀、161 个节点，追加 40 次再收末帧，读取 `offsetHeight`，5 组中位耗时与顶层移除次数 | 228.2 ms，6,601 次 | 42.4 ms，40 次 |

jsdom 三批结束时两侧输出元素数均依次为 982、1,182、1,382。流式更新只在会话、记录、分支、块、裁剪边界与当前尾节点全部匹配时跳过重新分组。短字符串先按 UTF-8 最大字节数判断是否需要编码，超限仍走原边界处理。Electron 微基准首次启动遇到 `EPERM`，使用 TEMP 中相同版本的 Electron 副本完成沙箱复测。

### 本轮 Runtime 定向自验与独立复审

以下均在原 PR 加对应工作区差异上分批运行。脚本内断言、Node 测试项和重复覆盖的套件分别计数。

- `npm run test:runtime` 退出 0，覆盖 26 个文件。Chrome 152.0.7977.130 的 `execution-view-dom-ordering.cjs` 完成 7/7 组，4,397 次更新、10,529 次保留状态的移动和 185,311 次不变量检查，耗时 49.1 秒。
- `npm run test:session-ux-p5-model` 记录 30 个适配器组、61 个模型断言、7 个服务端组。`npm run test:session-ux-p5-ui` 的视图 14/14、Classic 21/21、Runtime 3/3。`node scripts/run-test-group.mjs --validate` 核对 456 条叶命令，五组分别为 368、28、28、10、22。
- `node --test --test-reporter=spec` 定向运行会话、工作组、Runtime、P5、文件链接、图表、浏览器、技能、MCP 与动画等 25 个文件，110/110，跳过 0。脚本内 Registry 79/79、store 71/71、模型 105/105、当前步骤浮字 57/57。此前一轮定向检查 105/106，唯一失败项为子任务查询时机，夹具的会话标识不符合原生 UUID 形状。换用合法身份后核对历史就绪前零次请求、就绪后一次请求。
- `npm run test:browser-live-preview:electron -- --production-app` 通过 18/18。生产 Electron 主进程、正常沙箱、真实 Chromium 及浏览器扩展，临时模拟 Pi，覆盖四会话工作台和侧栏切换。

独立功能与安全审查采用两个独立上下文，针对上述 Runtime 及共用投影增量进行三轮核对。编号限本轮，原 Linux 部分的发现单独保留。

| 轮次 | 功能审查 | 安全与故障注入审查 |
| --- | --- | --- |
| R1 | F1 会话切换丢节点，F2 交错 Thinking 移位，F3 追加确认期间 Stop 不可用，F4 全等待误报运行。另查出长消息尾部丢失。 | 1 项 Blocker、4 项 Important。S1 回执与草稿确认，S2 追加跨轮，S3 高频事件重复发布状态，S4 多次无 ID 回显，S5 断线后结算。 |
| R2 | 上列功能问题均已修复，复核 91/91。 | S1–S5 均已修复，复核 40/40，包含拒绝、迟到应答和身份变更。 |
| R3 | 覆盖模型交接、活动标签、子任务查询与合帧等后续变化，10 文件 57/57，跳过 0。 | 7 文件 51/51，跳过 0。两项审查均未发现可证实的新增阻断。 |

### 验证边界与回滚

外部模型实测范围为用户授权的 WorkBuddy DS 纯文本及并行读取。重试、上下文压缩等故障由本机协议夹具驱动。外部 MCP 服务、真实 Skill 执行、外部网站流程、其他设备 DPI、长期内存驻留、重新打包及安装升级均未验证。收录截图只包含隔离合成任务，原始会话、模型载荷和分析日志留在临时环境。

需要撤销本轮时，先让正在追加的请求完成或确认停止，在独立分支执行 `git revert c72ba1bdb8a589e3acc690c11ec2c52f6c1a4b72`，同步撤销对应文档和截图提交。重新启动服务与客户端，核对历史回退、追加、停止和多会话切换。原生 Pi 会话格式沿用原契约。Classic 停止归属采用 P5 可选证据，回退时保留已有会话和执行记录，缺证据的历史按原生消息显示。运行中的外部工具与模型调用结果须按各自任务核对。

## Windows Runtime 实机验收

2026-12-13（UTC），在 PR #150 原提交 `e28888b59f73d1d1b2ee8b021c5d83e1be3a749d` 及基于它的整改工作树上，运行正常沙箱的 Electron 44.4.3 源码入口和 Pi 1.10.0 RPC。每组独立创建 TEMP 项目、Pi 配置和 Electron 用户目录。临时驱动沿用 [统一会话桌面验收](../tests/unified-session-runtime-electron.cjs) 和 [观察器](../tests/fixtures/unified-session-runtime-observer.cjs)，通过桌面输入操作界面，对照运行事件、HTTP 结果、DOM、逐帧采样和截图，结束时通过生产 API 关闭所属运行实例。

### 发现与复测

| 首次观察 | 复测结果 |
| --- | --- |
| 长命令中，第一条追加仍等 Pi 确认，500 ms 后录入第二条会把两条内容连在一起。双会话组 19/21。 | 等待确认时输入框暂时只读，显示“正在确认追加指令…”。逐条确认后，两条指令按序各出现一次，处于同一 `.execution-turn`，下一轮独立显示。 |
| WorkBuddy DS 首轮原有 17 项检查均通过，截图却显示“子任务读取失败”。离线复现时，首轮结算后 5 ms，`hasHistory=false` 的会话请求子任务清单，返回 `409 history_unavailable`，提示持续至第二轮。 | 补查实际请求及界面。新会话结算后 32 ms，`hasHistory=true`、owner 已就绪且绑定会话 ID，清单读取成功。真实模型组 3 次查询均为 HTTP 200，重试与子代理组 10 次均为 HTTP 200。 |
| 原流程 21/22，恢复历史后立即发送超时。专项两次复现，分别为 9/12 和 11/12，前者还包含两次子任务错误。点击时生命周期为 `starting`，临时 owner 的会话 ID 尚为空，转为 `ready` 后模型确认失败并保留草稿。 | 修复临时 owner 转为已绑定身份时的模型确认。历史可见约 650 ms 后点击，点击前后均记录到 `starting` 和空会话 ID。就绪后原会话只发一次，三轮回复各显示一次，草稿清空。 |

驱动也曾在启动时检查已清理的模型环境变量，导致发送前中止（6/7）。改为检查隔离设置和 Pi `get_state`。长流程与重试共用项目时，已有空草稿使等待新会话超时（27/28），改为各自在独立 TEMP 环境运行。下表保留各组修复后的复测结果。

### 五组桌面检查

| 场景 | 通过 | 实测内容 |
| --- | ---: | --- |
| WorkBuddy DS | 21/21 | 经已有 magpie 网关调用 `workbuddy/deepseek-v4.1-flash`。心算 16 + 9 答 25，工具调用为零。分别读取只含 17 和 26 的两个合成文件，两个 `read` 重叠约 78 ms，均成功，展开后核对两个工具行文件名，最终答 43。两轮共 65 次活动采样，未见空浮字。 [真实模型工作记录](ui/execution-worklog-live-evidence/win-ds-expanded.png) |
| 长流程与恢复 | 27/27 | 长 Thinking 期间上翻历史，8 次采样核对浮字与四点动效，另测减弱动态。缺失文件后继续并行执行 node、git，查看详情并保留 `seed.txt` 选区和焦点。结算及恢复后均为 7 条工具记录，展开状态保留，Diff 显示 `+1 −1`。深浅色各测 1320×820 / 100% 和 700×600 / 130%，DPR 1.5。 [窄窗并行执行](ui/execution-worklog-live-evidence/win-active-light-700.png) · [恢复时的详情权限与 Diff](ui/execution-worklog-live-evidence/win-restored.png) |
| 重试、压缩与子代理 | 21/21 | 协议夹具首次返回 503，Pi 等待 3 秒后重试。界面显示“等待重试 · 1/2”，成功后清除。上下文自动压缩时只显示一个活动，生成摘要后可继续发送。真实子 Pi 经历运行和完成，清单与界面一致。 |
| 编辑、压力、并行与追加 | 37/37 | 编辑重发替换原答，重新生成只保留一个答案。两会话并行并反复切换，停止 A 时 B 的 owner 和流仍有效，A 可在原会话继续。执行长命令时两次追加，核对等待状态、只读、确认后清除及后续轮次。 [追加确认中](ui/execution-worklog-live-evidence/win-pending-0.png) |
| 恢复中发送 | 18/18 | 首次启动和恢复期间各观察到一次 `execution-history` 返回 `history_unavailable`，分别在 19 ms 和 7 ms 后请求 `get_messages` 并成功恢复正文。两条历史回复与新回复各一次，4 次子任务查询均为 HTTP 200，结算时底部间距和活动动画数均为零。 |

五组共 **124/124** 项检查，包含每次启动、沙箱、截图溢出及进程清理等重复检查。各组在相应修复落地后分批运行，最后一次模型绑定修复定向复测了恢复中发送。仅 WorkBuddy DS 组使用授权的外部模型，其余四组使用本地可控模型协议驱动真实 Pi。上述结果限于 Windows Runtime 源码入口，未覆盖 Classic 实机、打包程序、其他设备 DPI、长时间内存驻留或外部模型的故障注入。完整套件及最终提交的 CI 另记。

### 与原 PR 同机对照

同机各测一次。先完成编辑、重新生成和压力会话的首轮短回复，再从发送压力指令前采样到该轮空闲。Pi 分 4 批各执行 24 次原生读取，随后夹具按约 2 ms 间隔发送 800 个 Markdown 片段。两次都确认 96 次读取成功、末段文本可见、工作记录可展开。帧间隔来自 `requestAnimationFrame`，长任务来自 `PerformanceObserver`，DOM 数量和变更仅统计会话输出区，峰值每 200 ms 采样。

| 指标 | 原 PR #150 | 整改后 |
| --- | ---: | ---: |
| 采样时长 / 帧数 | 23.23 s / 1417 | 22.91 s / 3287 |
| 帧间隔 p95 / p99 | 30.3 / 91.0 ms | 12.1 / 18.2 ms |
| 最长帧间隔 / 超过 42 ms 的帧数 | 1690.7 ms / 46 | 272.8 ms / 4 |
| 长任务数 / 累计时长 | 29 / 8650 ms | 4 / 755 ms |
| DOM 元素峰值 / 结束时 | 2117 / 997 | 2135 / 997 |
| DOM 变更记录数 | 13599 | 4641 |
| 添加 / 移除节点次数 | 9303 / 9298 | 3280 / 3195 |

同帧合并工具更新、减少重复选区检查和子代理重绘后，输出区变更记录与长任务累计耗时下降。峰值元素数增加 18 个，结束时相同。仍观察到 272.8 ms 的最长帧间隔，单次样本无法判断长期内存变化或其他机器上的延迟分布。

## Windows Classic 实机验收

在 Windows 上使用相同版本的 Pi、Electron 和隔离方式，基于统一会话桌面驱动在 TEMP 追加 Classic 场景。本地模型协议夹具控制响应和故障出现的时机，Pi 实际执行命令、追加、停止和会话操作。驱动采集原生事件、输入次数、选区、按钮和工具状态，结算后重新加载页面并核对原生分支。首次驱动有两处误判，分别修正鼠标悬停操作和中文编码后重跑。

| 场景 | 原 PR 或整改中观察到的问题 | 最终复测 |
| --- | --- | --- |
| 停止、重新生成、编辑重发 | 原生历史 3 条用户输入，刷新 7.4 秒后仍有 5 条。首轮修复后 13/14，已取消的回答被标为错误。 | 14/14。停止流式回答用时 110 ms，编辑与重新生成后原答被替换，刷新保留 3/3 条，取消准确。 |
| 长 Thinking、读取失败、两条并行命令、展开与选区、两次追加 | 两条命令约 6.3 秒和 9.3 秒，选区稳定，两次追加各一次。编辑后实时 7 条用户输入，刷新后 9 条。首轮修复后 24/25，剩余取消误标。 | 25/25。流式停止用时 116 ms，刷新后 7/7 条，保留目标分支。两组主动停止都在可验证的原生回复上记录 `stopOwned`。 |
| 503、停止长命令、恢复、上下文压缩 | 原重试等待约 3020 ms，正文与底栏重复提示。停止后恢复并完成新回复 3.4 秒，底栏仍显示已停止。 | 16/16。重试在原位置显示一次并退出，命令停止用时 1902 ms，后续任务清除停止状态。观察到原生压缩及后续终态。 |
| 96 次成功读取、800 段 Markdown、长命令期间刷新 | 原版刷新后 2.1 秒显示欢迎页，5.05 秒和结算后 1.75 秒都只有 1/3 条输入。首轮修复后 11/12，停止按钮未及时出现。 | 12/12。2.1 秒时 3/3 条输入、上一轮末尾、当前命令及停止按钮均可见，结算保留原生历史和两轮最终回复。压力轮结束时输出区 1015 个元素，与原版相同。 |

四组最终复测合计 **67/67**，包含沙箱、窗口溢出和清理等重复检查，各进程退出码均为 0。首轮整改 64/67 的三项失败均已复验。Pi 1.10.0 的 `agent-loop.js` 和 `bash.js` 在命令停止和普通命令错误时均可返回 `isError: true` 和空 `details`，因此保留工具错误详情及计数，单独按轮次证据判断用户停止。

### 活动会话重新加载

另一次计时探针 12/12。Windows 的会话变更记录写入在工作区锁内检查目录权限。原先 6 个启动请求一起等待工作区校验，占满浏览器同源连接，SSE 排队 2352 ms，回放 800 帧只需约 15 ms。仅提前安排订阅时仍排队 2219 ms。现在保留权限检查，优先取状态和历史，延后统计、会话树和模型目录。该次 SSE 排队 690 ms。以下时间相对 Electron 的 `did-finish-load`，包括页面加载期间已发起的请求。

- −345 ms 收到状态，−342 ms 停止按钮显示。+360 ms 看到「当前会话」和「正在恢复执行记录…」。[加载期间](ui/execution-worklog-live-evidence/classic-360ms.png)
- +366 ms 到达第一帧，+383 ms 收到第 800 帧与桥接快照。+1935 ms 收到 `get_state`，+1942 ms 收到 `get_messages`，+1995 ms 恢复三条用户输入和当前命令。+2105 ms 原标题、真实耗时与动作可见，停止按钮启用，命中区域 28×28 CSS px。[恢复执行](ui/execution-worklog-live-evidence/classic-2100ms.png)

### 独立功能与故障复核

| 触发条件与定位 | 修复及复验 |
| --- | --- |
| `public/messages.js`、`turn-outcome.js` 和 `server/execution-timeline-capture.js`。刷新后，旧记录把未知中断归给用户，真正的主动停止又可能被标红。 | 已修复。按同轮停止屏障和唯一原生末条证据绑定。旧记录保留中断或实际错误。Phase 1 从 89/94 到 94/94，Classic 历史从 0/1 到 1/1。停止屏障 19/19。 |
| `public/app.js`、`rpc.js`。旧页请求编号碰撞，首次历史读取期间断线会绘制旧分支输入，或只保留新增量的后缀。 | 已修复。引入页级请求前缀，重连期间持续检查实例、代次、owner 和分支，按两种读取顺序衔接未提交内容。四种断线时机的 8 项断言通过。故障复核 7 文件 24/24，内存驱动实际历史路由 12/12，覆盖身份变化、占用、停止和安全错误。 |
| `public/rpc.js`、`tools.js`。并行工具的单项结束先于整批原生 `toolResult`，回放时提前丢掉已结束调用，输出丢失。 | 已修复。在原生提交前保留单项结果。两个时序的 6 项断言通过，交互探针 12/12。详情可展开，结算保留原节点，计数正确。650 ms 观察窗内回放只有启动的 1 次 Git 状态请求，实时路径含工具完成共 2 次。 |
| `public/runtime-store.js`。运行或停止过渡到空闲的快照保留重试状态，导致 `thinking-dots.cjs` 失败。 | 已修复。区分进入空闲和重复空闲快照。快照竞态独立复核 16/16，包含较旧修订与读取序号、生成前压缩和结束后的清理。 |

功能和故障复核均已收敛，已确认且待解决的 Blocker 0、Important 0。末轮 `node --test --test-reporter=spec` 初测 19 文件 64/65。修复状态清理后，加入 `runtime-store.cjs` 并重跑全部 20 文件，66/66，跳过 0，耗时 74 秒。内部断言含桥接恢复 154/154、思考动画 100/100、Runtime store 73/73。P5 恢复四组 10/10、9/9、1/1、4/4，P5 UI 三组 14/14、21/21、3/3。先前开发过程还修正了测试中缺失的活动状态接口和历史 DOM 残留。

代码与回归测试提交为 `c72ba1bdb8a589e3acc690c11ec2c52f6c1a4b72`。桌面证据按各次运行时的整改工作树记录，末次 Runtime 空闲转换调整由状态、动画和快照竞态测试覆盖。完整测试分组、Electron 构建检查和最终 gate 以 [PR #150](https://github.com/HYJ1817/pi-gui/pull/150) 对应推送提交的 CI 为准。原提交的运行 `49148299994` 仅用于基线核对。

### 推送后的故障回归

`d00aea15` 的 [CI 运行 49163980260](https://github.com/HYJ1817/pi-gui/actions/runs/49163980260) 有 6 项通过。`faults` 在第 6 条命令 `gui-browser-stop.cjs` 退出，余下 16 条未执行。`CI gate` 因测试矩阵失败而阻断，测试计划和构建检查均通过。

本地复现 `TypeError: piActivity.state is not a function`。浏览器停止测试模拟的活动对象只记录已接受命令，缺少 `/api/status` 读取 Classic 运行状态所需的 `state()`。测试改用生产 `createPiActivity()`，保留命令断言，并通过 HTTP 验证接受提示时尚未运行、`agent_start` 后运行、`agent_end` 后仍在结算、`agent_settled` 后清除。Windows x64、Node 24.22.1 下修复工作树的浏览器停止用例 14/14，完整 `faults` 分组 22/22 条命令通过。
