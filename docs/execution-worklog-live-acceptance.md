# 会话执行过程与工作记录优化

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
