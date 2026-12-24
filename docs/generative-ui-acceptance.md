# Generative UI 升级：实现、验证与未解决项

下文先保留 2026-12-23 的 PR #187 历史验收。该记录只证明当时提交与环境，不能当作当前分支结论。

## 当前分支复核（feat/planner-history-composer）

基线：`origin/main` = `80a5bd1ea5427237272a9bc083b885e16be9f37a`，工作分支起点 `f628879dca10df35ae77e02bfa3a3bf2c13ee9ea`。本次修复宿主重试成功后 iframe 仍保留失败 `requestId`、状态冲突错误码不一致，以及 Classic 压缩期间切换页面丢失停止能力。

已修复并有离线回归：
- 宿主「重试发送」成功后向 iframe 发送 `settled`，结束对应失败身份；再次提交相同内容生成新请求。连续 10 次失败并结算后仍可提交。结果未知继续复用原身份。
- 状态冲突统一为 `widget_state_conflict`，宿主与 iframe 都给出「状态已在另一视图更新」。
- I07 对应当前默认测试 `source replacement invalidates old fullscreen restore without resetting retained geometry` 已通过；历史撤回候选与失败记录仍保留在下文。

本轮实测（修复后工作区，提交前）：
- `npm run test:html-widgets`：store 29、service 42、extension 25、frame 34、timeline 8，full-client `--check-driver` 通过。
- `node tests/compaction.cjs`：21/21。含重连收口：压缩请求已接受但尚未收到 `compaction_start` 就断线时，空闲快照丢掉本地 pending，再次压缩可发出。修复前同一复现里，开始后断线为 2 次请求，开始前断线为 1 次；修复后两条都是 2 次。
- `node tests/extension-ui.cjs`：10/10。`node tests/agent-history.cjs`：29/29。`npm run test:planner`：144 + 41。`node tests/runtime-conversation.cjs`：369/369。`node tests/bridge-state-recovery.cjs`：216/216。
- Widget 生产客户端 UI：`PI_GUI_WIDGET_UI=1`，Electron 44.4.3 TEMP 副本，正常沙箱，87/87，19 图。read/state 仍为注入夹具，不证明真实后端或模型。
- 正常沙箱原生安全：`node tests/html-artifact-electron.cjs`，54/54，含 `stun-udp-and-turn-tcp-zero-arrivals`。这是当前套件结果；下文 24/25 是旧套件历史失败。
- `node tests/session-runtime.cjs` 起初两次停在 `fixture_timeout`。复查确认是本分支 `f628879d` 把 `pendingPrompt` 在 `agent_start` 时清掉，但 PR 观察仍要求 `pendingPrompt && runActive`，导致已准入回合的工具配对无法产出链接。已改为用持续到 `agent_settled` 的 `admitted` 标志；修复后本地 26/26。
- PR CI `Tests (ui)` 在 `6a970c5` 失败：`tests/modules.cjs` 拒绝 `server/compaction.js` 引用 `extensions/pi-gui-history/history.js`。摘要阅读改为使用 `lib/history-text.js`；扩展目录仍自带同一判断，因为 SEA 只展开该扩展目录。本地 `node tests/modules.cjs`：138/138。
- `node tests/agent-history-sdk.cjs` 对已安装 Pi 1.11.0：通过。
- 真实模型专项 `html-widget-real-pi.cjs`：Pi 1.11.0 与工具资格通过，但两次授权调用均在首轮得到空助手内容且 `stopReason=error`，6/7，未完成 make/submit 同链。不把该失败写成产品通过，也不据此否定离线回归。
- 本地完整客户端 `html-widget-full-client.cjs --local`：生产 Electron 正常沙箱 + 真实 Pi 1.11.0 + 本地协议模型，29/29。覆盖并行会话提交隔离、停止、503、断线重连后显式重提、长历史分页、真实压缩后组件身份/状态/交互、Agent 改状态与 restore。这不是外部付费模型，也不是打包产物。

独立复审（只读，范围 `f628879d..db328f24`）：通过，Blocker 0 / Important 0。剩余风险包括重连恢复依赖 `classicCompacting` 快照、重建 pending 时缺少原 `owned()` 核对，以及压缩切页的真实 Electron 渲染未在该审查中复跑。

仍未在本轮完成：外部模型完整同链、打包产物。完整 canonical 以 PR CI 为准。

---

记录日期：2026-12-23。**功能候选已实现，整体代码验收未通过；以草稿 PR 交付，禁止据此合并或发布。**
正常 Electron 专项确认了基线嵌套文档的 TURN TCP 外发；独立原生安全复审未完成。
真实模型、后端和生产客户端已有分层实证，但没有完成“完整生产应用 + 外部模型 + 所有用户行为”的同一条 E2E。

## 身份、范围与参考

- 独立 worktree：`C:/Users/21022/.t3/worktrees/pi-GUI/feat-generative-ui-widg-bff48fb92e4f7d44`，分支 `feat/generative-ui-widgets`。未修改另一任务的检出、数据或进程。
- 开始时 main：`3f40997afa322f286d5469b56f2485c37f29a1a1`；功能提交：`0a9ed53f`。随后同步 main `1f67100801d33116695d54881229ba59847d5198`，集成提交 `b8d93574`。
- 最终交付身份由包含本报告的提交定位：`git log -1 --format=%H -- docs/generative-ui-acceptance.md`。测试记录按各自源码散列限定，不能将提交前的 dirty 运行称作最终干净提交的 CI。
- Pi Roam 官方源码：`earendil-works/pi@fae3cd3f980d74370c01f2e8569d2dd4bc48bad7`。
- T3 Code 官方源码：`pingdotgg/t3code@22589b5c3920f0b10d138189f71d10343361aee2`。
- 已实际拉取源码，沿工具契约、Agent 指导、状态桥、发送队列、版本、frame、timeline 与侧栏调用链阅读；逐文件定位及采纳依据见[固定源码研究](generative-ui-reference.md)。不是只按 README 实现。

没有新增 npm 依赖、修改上游 Pi、改写其会话 schema、安装全局包或调整 CI gate。所有写用例采用自有 TEMP fixture。没有交付重建的安装包或可执行程序。

首份候选与本报告提交为 `0a7bdb5d126405779f0d92a539610f2ae6562a39`，已推送 [草稿 PR #187](https://github.com/HYJ1817/pi-gui/pull/187)。随后增量复审修复 I06（展示切换抢占恢复），并发现 I07（旧文档恢复回调禁用新版本全屏）。I07 候选修复引入尺寸缓存回归，已整体撤回，I07 保持未解决。首次 PR CI 不证明后续 head。

## 审计和实现

基线已有成熟的不可变 HTML 快照、typed toolResult 引用、会话归属核验、延迟挂载、主题、滚动测量、暂停与原 iframe 全屏。普通 HTML 内部可以交互，但没有独立业务状态、结构化提交、连续版本和 Agent 运行反馈闭环。

本次保留这些所有者，在其上增加稳定 widgetId；不复制会话、聊天队列、工作区、Artifact 引擎或多人协作服务。详细模块审计和保存/故障语义见[功能与架构](generative-ui.md)。

| Pi Roam 设计 | pi-GUI 候选实现 | 差异与边界 |
| --- | --- | --- |
| make / write / edit / read | 单一 html_widget 工具的 action，稳定身份、精确替换、baseVersion CAS | 版本来自成功原生 toolResult，最多 128；无自动源码驱逐 |
| state / change_state、pi.state | 独立 secure-files CAS ledger；get/set/update/subscribe | 64 KiB 对象、schema 分离、冲突明确失败；无自动迁移 |
| pi.send | 绑定会话/组件/版本的结构化提交与可读摘要 | 复用 Runtime/Classic followUp；pending receipt 持久化，结果不明不自动重放 |
| errors / frames / run | 去重有界错误、活跃实例、精确实例内调试 | run 超时只停止等待，不能抢占同步 JS；运行观察不持久化 |
| open / 历史版本 | 原卡片定位、历史固定、返回最新、恢复为新版本 | 分叉继承 HTML，业务数据按新会话隔离 |
| 独立工作区 | 内嵌、共享右栏、全屏借用原 iframe | moveBefore 保留 realm；会话切换/源码变更允许重新挂载 |
| 模型使用指导 | 常驻短提示 + help 按需文档和示例 | 不永久注入整份 API，普通文字任务不强制生成 UI |
| 多人服务/协作 | 未移植 | 本次服务个人桌面场景 |

Widget 默认控件沿共享主题变量、字体、公共图标与按钮体系；普通 html_render 不注入 Widget 表单样式。没有改动思考动画。右栏复用现有 Surface、标签与调宽机制；移除重复面板标题。后续真实验证发现面板内全屏消耗同一滚动书签，已改为 panel/fullscreen 分层保存，并加入嵌套恢复测试。

## 自动化和专项实测

完整本地 npm test 未运行；完整 canonical 证明交给准确 PR head 的 CI。专项不能代替 canonical，也不能相互授予资格。精简长期证据与代表截图见[证据目录](ui/generative-ui-evidence/README.md)，完整日志保留在本 worktree `.shots/generative-ui/`。

| 层次 / 入口 | 结果 | 解释 |
| --- | --- | --- |
| npm run test:html-artifacts，集成 main 后及 I06 重跑 | 两轮 exit 0；旧 store 显式 skip 3 | 原 HTML、preview 和 Widget 同一默认入口。首轮 Widget 124/124；I06 重跑 29+41+25+23+7 = 125/125、skip 0，日志 I06-html-artifacts-final.log。3 项 Windows file-symlink 权限不足未执行 |
| node tests/runtime-conversation.cjs | 369/369 | main 的 queue.dispose 与 Widget 用户摘要/稳定卡片集成 |
| node tests/session-runtime.cjs | 26/26 | main 的 export 错误分类与 Widget RPC 投影集成 |
| node tests/runtime-registry.cjs | 104/104，另 refresh 23/23 | 会话归属与 Widget followUp admission |
| node tests/modules.cjs | 修正注释后 138/138 | 首次 137/138：既有源码扫描把纯投影注释中的英文 window 误判为 DOM；仅改注释为 range，未改行为或减断言 |
| node scripts/run-test-group.mjs --validate | exit 0 | 新套件进入唯一测试链；分组并集校验通过 |
| HTML UI + frame + Widget frame，最终候选 | 73/73 | 原 43 项 frame 回归 + 29 项 HTML UI + I06 新回归；I06 修复前新测试 0/1，原断言保留。未采纳的 I07 候选探针另存，不声称覆盖 I07 |
| 真实 Pi + 外部模型 + production 后端/合成 host 中 production frame | 27/27，222539ms，Pi/frame exit 0 | Pi 1.11.0；magpie / xingchiapi/gpt-6.1-sol；4 次 prompt 派发，保留 openai-responses 覆盖 |
| 原 HTML 完整生产客户端离线专项 | 36/36，49798ms，generate/restore exit 0 | 6 类真实指针交互、A→B→A、两进程重启、后续流式文字、深浅/宽窄；60 图 |
| Widget 生产客户端 UI 专项，最终候选 | **86/86，19 图，exit 0，errors 0** | 11 个源码散列与交付文件一致；保留原四种主题/尺寸矩阵及全部断言。新增 ACK 前同步注入面板动作的故障场景，普通矩阵仍使用真实指针 |
| 正常沙箱原生网络专项 | **24/25，exit 1** | 基线和当前候选同样失败：stun-udp-and-turn-tcp-zero-arrivals；UDP 0、TURN TCP 1 |

真实模型专项验证 help/list/make、普通 html_render、idle submit 后同组件 v2、历史提交拒绝、errors/frames/run/read/edit 到 v3、busy followUp 到 v4、重建 store/service 恢复状态。错误 telemetry 明确为合成注入；不是实际触发 JS 异常后完整应用自动修复的同链 E2E。提交从 scoped HTTP 驱动，没有实际点击 iframe 的 pi.send 按钮。

生产 UI 专项加载生产 main/preload/viewer/native registration，但 HTML read、Widget 状态请求由测试注入。它证明实际布局、指针、主题、同一 iframe 与临时输入保留，不证明真实后端持久化或外部模型。普通 HTML 专项则经过真实生产后端与扩展、离线 Pi/SDK double，不能称为真实模型。

最终 UI 命令为 `node -e "process.env.ELECTRON_OVERRIDE_DIST_PATH='C:/Users/21022/AppData/Local/Temp/pi-generative-electron-startup-mxyxcvom/electron-runtime';process.env.PI_GUI_WIDGET_UI='1';require('./tests/html-widget-frame.cjs')"`。原始报告和代表图见[Widget UI 报告](ui/generative-ui-evidence/widget-ui-report.json)，完整 19 图和日志保留在 `.shots/generative-ui/final-widget-ui-I06-20261223/` 与 `.shots/generative-ui/I06-widget-ui-final3.log`。新增边界为 ACK 前同任务内合成面板动作，不能称作完整真实指针 E2E；原矩阵记录真实命中、focus、缩放、reduced motion 与 dispose。截图中的子任务读取失败属于离线 Classic 夹具，不用于授予该路径资格。

Electron 为 44.4.3 / Chromium 152.0.7977.130，Windows x64，sandbox/contextIsolation/webSecurity 开启，没有 no-sandbox。共享安装路径在进入 JS 前出现 STATUS_BREAKPOINT；逐文件核对相同的完整 73 文件 TEMP 副本可以正常运行。所有专项只给子进程设置 ELECTRON_OVERRIDE_DIST_PATH，没有改系统环境；这不证明原路径问题已解决或打包产物已验证。

## 用户场景覆盖

| 场景 | 已有实证 | 未验证边界 |
| --- | --- | --- |
| 1 图表实时调参 | 真实模型生成 SVG/表单，frame 执行；生产客户端普通图表指针交互 | 新 Widget 图表真实参数控件与完整应用/模型同链 |
| 2 表单提交后继续任务 | scoped HTTP → 真实 Pi followUp → 同 Widget 新版本 | 完整应用内点击提交并观察真实模型继续 |
| 3 清单切会话恢复 | 状态持久化、归属/CAS 离线回归；普通 HTML 真实 A→B→A | 新 Widget 业务状态的整客户端 A→B→A |
| 4 应用重启恢复 | Widget store/service 重建；普通 HTML 两进程客户端恢复 | Widget 源码、业务状态、原生历史整应用冷重启合链 |
| 5 连续修改同组件 | 真实模型同 widgetId v1→v4；稳定时间线离线回归 | 全部版本在真实生产时间线显示的一体化流程 |
| 6 历史/最新/恢复 | 版本、只读、restore、历史固定和更新离线回归 | 完整客户端中多版本用户指针流程 |
| 7 错误获取与修复 | frame 捕捉回归；真实模型读取合成 errors 并 edit/run | 真实错误发生、传输、自修复的同链验收 |
| 8 内嵌/放大/右栏 | 最终生产客户端 UI 86/86；原 iframe/realm/输入/滚动，嵌套全屏及恢复等待期间面板动作 | 真实后端与模型同链未验证；I07 仍未解决 |
| 9 多会话并行 | scope/owner 验证、Runtime registry 回归，旧 HTML 双会话 | 两个新 Widget 在真实客户端并行提交 |
| 10 Agent 忙时提交 | 真实 Pi queued，随后同组件 v4 | 真实 iframe 按钮到生产时间线 |
| 11 停止/错误/断连/恢复 | admission、已知拒绝重试、未知 receipt、不重复派发等离线回归 | 各类真实客户端故障组合 |
| 12 长历史/分页/压缩 | 有界投影 reanchor、get_messages typed recovery、超长摘要回归 | 真实长会话分页及 Pi 压缩后整客户端恢复 |
| 13 深浅/窗口尺寸 | 生产 Electron dark/light × 宽/窄，焦点、125%/fit/reduced motion；最终实际 CSS 视口 1320×820 / 701×602 | 未测其他操作系统/DPI 组合 |
| 14 旧 Artifact 兼容 | 36/36 客户端、默认 HTML/preview 套件 | 全平台/安装包 |
| 15 聊天/工具/流/滚动 | 369/369 会话回归、旧客户端后续流；原思考动画未改 | 完整 canonical 待 PR CI；未人工覆盖所有普通聊天路径 |

其他回归覆盖跨视图状态冲突、损坏/写入失败保留、配额、取消后不落盘、发布 reservation 清理、长提交摘要、继承分支 open、未知提交去重和重启待确认。

## 独立复审与失败处置

风险等级为高（状态写入、会话恢复与 iframe 边界）。独立功能与故障审查各两轮收敛；并未把作者测试当独立审查。

- Banach：I01–I05 全部修复；首轮发现 reopen 信号丢失、继承分支 open 归属、get_messages 丢 typed Widget、长历史裁剪丢组件、超长提交先截断协议。第二轮原探针 5/5、新增回归 6/6，范围内未发现剩余阻断问题。
- Meitner：F1–F4 全部修复；初始状态写入缺 stale check、无源码变化时漏状态初始化、receipt 结算争用、取消后的未发布 reservation 永久阻塞。第二轮 store/service 70/70、原故障 4/4、补充 3/3，范围内未发现剩余阻断问题。
- 独立原生安全 reviewer 两次因 provider 过滤而未产出结论，**没有安全审查通过证据**。故障审查的通过不能代替原生隔离资格。
- UI 旧 81/81 后发生 37/1/43，保留原报告和失败图；分层书签修复后 81/81，I06 后 86/86。driver 保留 identity/scroll 并分别记录值。新增 ACK 故障 driver 开发的三次失败（4/1、3/1、5/1）均保留：后注册的 Window listener 未拦住先注册监听，以及重派仍在 dispatch 的原事件；最终改为先注册监听、同任务注入面板动作、携带原 source/origin/data 的独立 MessageEvent 中继，不修改生产超时或降低断言。
- 原生基线测试把 900ms 外层结果当成 1200ms 后代结果；修正为等待后代后确认 TURN TCP 1。基线旧模块与当前候选均可复现，不将它写成新增 Widget 独有缺陷。
- 子 preload 只覆盖部分新文档；Connection-Allowlist 试验触发 Chromium bad Mojo；Session proxy 试验仍有 DNS-prefetch。候选均未取得完整资格，全部撤回，未加入交付代码或修改测试断言换取通过。

## CI、结论与回滚

展示增量已连续复审三轮：I06 先复现后修复，独立复查确认；I07 被独立复现，候选使用 setFrame 取消旧 transition，却把新文档高度重置为 320px，而旧 resize controller 对相同的 600px 测量去重，结果为 600→320→320。该候选生产补丁与尚未采纳的 I07 默认测试均撤回；原有断言未减少。I07 红探针、撤回补丁与独立结论保存在本地 `.shots/generative-ui/I07-red.log`、`I07-withdrawn-candidate.patch`、`I07-independent-review.json`。没有把 74/74 或包含该候选的 UI 86/86 当最终代码资格。最终采用 I06 复查通过、11 个源码散列相符的 86/86 报告，及撤回后的 73/73 回归。

按 [REVIEW 第 4 节](../REVIEW.md#4-审查轮次与收敛)，第三轮仍未收敛后停止该类自动修补/复审循环，交由用户决定是否继续有目标的处理；不因回滚候选就把 I07 标成已修复。最小处置摘要见[展示增量复审](ui/generative-ui-evidence/presentation-review.json)。

PR 创建后，以平台显示的准确 head SHA、检查结果和链接为准；本报告不预填尚未发生的 CI 成功。草稿状态不表示测试成功，也不授权合并。

首次 PR head `0a7bdb5d` 的 [CI 51150795612](https://github.com/HYJ1817/pi-gui/actions/runs/51150795612) 实际运行于合并树 `95ee9c35cb682c1a20cfd6889893a17816e46b34`：6 个检查成功，core/security/integration 和 CI gate 失败。core 与 integration 均为 Stop VM 夹具缺少新增的 htmlWidgetHttp 绑定，已在本地复现、仅补可选路由绑定后通过 15/15 与 27/27，未改变生产行为或断言。security 在 ordinary-session-runtime 的替换文件身份用例出现 Missing expected rejection；本地同入口 50/50，未查明 CI 原因，未修改该用例或将其标记已解决。下一 head 的 CI 继续作为独立证据；前轮失败保留于 [离线记录](ui/generative-ui-evidence/offline-summary.json)。

本次交付包含功能候选和可审查的失败证据，**尚不满足用户所要求的全部成熟验收**。需解决 I07、原生网络隔离缺口，并完成表格列出的完整生产客户端/外部模型同链验证；没有把这些项目标记为“已完成”。

回滚：在 feature 分支回退功能提交（0a9ed53f），若已做后续修复同时回退相应功能增量；同步 main 的提交无需回滚到主线。新增状态文件和不可变 HTML 不主动删除，保留数据后可重新升级。旧版本仍可读取普通 HTML，但不具备 Widget 状态/持续交互语义。未更改用户真实会话文件、依赖或全局设置。
