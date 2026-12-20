# 会话阅读与执行反馈审计

普通会话以 Pi 的真实事件决定进度，读者决定是否跟到末尾。用户发言、最终回答、错误和审批各自可见。连续的思考、工具与中间说明共享工作记录，结束时收成一行耗时与动作，展开后仍可逐步查看。原生审批、任务、工具详情和编辑入口沿用各自的权限与身份检查。

## 对照范围

- pi-GUI 基线为 [main f3fdf261](https://github.com/HYJ1817/pi-gui/commit/f3fdf26148ade0f66ac6244981f54ff70cd60d46)。与 [#175](https://github.com/HYJ1817/pi-gui/pull/175) 的 `7f0e20e2` 同树 `bfc2e1a182ed506edab6e17dc58db5f439b73eed`。基线 [push CI 50432872968](https://github.com/HYJ1817/pi-gui/actions/runs/50432872968) attempt 1 的计划、七组、Electron 和 gate 全部通过。
- T3 Code 从 [4110f289](https://github.com/pingdotgg/t3code/tree/4110f2899bc1b3355b34f721d862d2b72fc2f183) 开始审计，本次对照固定到 [cf5b30db](https://github.com/pingdotgg/t3code/tree/cf5b30db1d2b1659988d2399aaac7a11186264e9)，[桌面源码](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/desktop/package.json) 版本 0.1.17。[MIT 许可](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/LICENSE) 允许使用、修改和分发。复制实质性代码时保留 T3 Tools Inc. 的版权与许可声明，仓库已有[随应用分发的声明](../public/ui/T3-MIT-LICENSE.txt)。沿用已引入的界面基础样式和组件，在现有 DOM 与 Pi 事件模型中实现同类交互。没有添加框架、依赖或产品联网行为。
- 实机对照用本机已安装的 **T3 Code 0.1.16**，隔离启动其生产服务和 Electron 窗口。T3 与前后两份 pi-GUI 都让真实 Pi 在临时 `Sketch` 项目里读取 `fixture.txt`。回环模型检查真实工具返回的 `Review the draft.` 后给出相同 Markdown 回答。T3 实机折叠标题为 `Worked for 6.1s`，保留了项目未信任提示。该观察只支持交互比较，版本与计时不用于性能排名。

## 从源码到改动

以下 T3 路径以 [apps/web/src/components](https://github.com/pingdotgg/t3code/tree/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components) 为起点，服务端和公共包注明独立路径。

| 环节 | T3 Code 的实现依据 | pi-GUI 基线问题与本轮处理 |
| --- | --- | --- |
| 首次发送与恢复 | [ChatView](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components/ChatView.tsx) 用 `displayedTimelineKey` 交接草稿、路由和会话。[ThreadTimeline](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components/chat/ThreadTimeline.tsx) 单独消费当前时间线。 | 原有启动、等待、模型读取与选中条件互相覆盖。[runtime-feedback.js](../public/runtime-feedback.js) 统一派生可见阶段。[runtime-conversation.js](../public/runtime-conversation.js) 仅在未建立原生会话、无历史且未派发时允许原稿再次发送。回执不明仍须先核对。 |
| 流式与长历史 | [增量条目](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/hooks/useIncrementalTimelineEntries.ts) 按会话和语言复用条目。[行投影](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components/chat/MessagesTimeline.logic.ts) 的 `replaceStreamingMessageRows` 校验上下文再替换尾行。 | 过去每个正文增量都可能触发测量。现在首段、类型变化、审批和终态及时显示，同一段连续文字或思考按显示帧更新，原生事件仍逐个入库。设置或 Planner 覆盖时停画并保留回执与重连。保留 240 块执行窗口与字符预算，搜索命中更早正文时每页 20 条。 |
| 用户、助手与执行 | `chat/TimelineUserMessageRow.tsx` 独立排列用户气泡和媒体。`TimelineAssistantRows.tsx` 区分过程与回答。[工作记录](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components/chat/TimelineWorkGroupRows.tsx) 用短标题就地展开，按轮次、尝试与已进入正文的追加指令分段。 | Runtime 和 Classic 已计算动作，样式却把摘要裁到 1px。[共享工作记录](../public/conversation-work-log.js) 将耗时、摘要、箭头放在一起，单步状态独立结束，历史或等待步骤保持静态。能核实目标才去重。工具失败、计划与最终回答不被普通折叠吞掉。保留 Markdown、代码、媒体预览、可定位文件与引用。 |
| 追加、停止与中断 | [Orchestrator](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/server/src/orchestration-v2/Orchestrator.ts) 区分中断请求、向供应商发出中断和实际结算。[共享工作流](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/packages/client-runtime/src/work-log/threadFeed.ts) 保持未接收的追加指令与当前工作分离。 | 原来客户端待停与服务端停止中的发送条件不同，已停止轮次可能只显示中断。[运行状态](../public/runtime-store.js) 按当前分支、尝试与请求识别停止。匿名终态还须同次停止中事件。等待确认期间禁发，排队提示只属于发出它的输入区，等原生回声才进入时间线。 |
| 报错与备用 | [ThreadErrorBanner](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components/chat/ThreadErrorBanner.tsx) 按线程与错误来源呈现简短原因和可用操作。 | 过去未切换也可能常驻备用详情，重绘还会丢焦点。现在保留行内披露节点与重试资格，实际切换才提示。后台沿用 Registry 未读结果，按会话、请求及终态去重，设置覆盖时也能查看。全局提示不夹带标题、模型标识或供应商原文。 |
| 压缩与用量 | `chat/compaction.logic.ts` 隔离手动命令可用性与实际进度。[BackgroundCompaction](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/server/src/orchestration-v2/BackgroundCompaction.ts) 用原会话与历史位置判断结果是否仍适用。 | 继续由 Pi 判定压缩阈值。识别固定的摘要失败包装，区分失败、取消、成功、跳过与未知。只在成功手动压缩后的下一次独立输入前加一条内存分隔，历史重建不推测。切换语言保持统计的未知、失败和有效读数。关闭已写入历史的后台会话后只补读它的项目。 |
| 阅读与布局 | [useTimelineFollow](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components/chat/useTimelineFollow.ts) 与 `useTimelinePositionRestore.ts` 按访问恢复位置。T3 当前重新跟随阈值是 40px。[中键处理](https://github.com/pingdotgg/t3code/blob/cf5b30db1d2b1659988d2399aaac7a11186264e9/apps/web/src/components/chat/timelineViewport.ts) 以实际向上位移为准。 | 过去距底 160px 内可能覆盖主动上翻。[阅读位置](../public/reading-position.js) 独立记录读者意图，主动离底后到 8px 内恢复。短导航列纵向滚轮交给所属正文，长列仍独立滚动。切换时取消旧动画，折叠、窗口、输入区与审批变高时保留阅读锚点。 |

### 对照时保留的 Pi 行为

继续走 `pi --mode rpc` 和现有 Runtime Registry。一次发送的接纳、轮次结算、历史落盘各自确认，不从动画、耗时或摘要推断成功。工具详情、子任务和浏览器复用各自的权限与数据来源。语言切换只替换系统文案，不重取任务清单，不翻译用户输入、文件、命令和结果。保留 `thinking-dots` 与 `thinking-float` 四个源文件，继续响应减少动态效果偏好。

上游后续变更还核对了单条命令结束、未聚焦快照、导航列滚轮、压缩后用量、未接纳的追加指令，以及用户行对无关环境更新的订阅。采用相同的行为边界。T3 的 React 列表、跨设备环境和后台压缩任务与 Pi 的数据契约不同，沿用本地有界记录、原生统计和分支身份。详细交互见[会话界面](conversation-ui.md)，共用规则见[全局 UI 规范](ui/design-system.md)。

从 [108dedb4 到 cf5b30db 的差异](https://github.com/pingdotgg/t3code/compare/108dedb4647f799153be3f24018633f7fcec9658...cf5b30db1d2b1659988d2399aaac7a11186264e9) 中，还复核了以下几处与会话直接相关的变化。许可和桌面版本不变。

- [轮内透明重试](https://github.com/pingdotgg/t3code/commit/abedb259) 用请求归属区分被替代的片段。Pi 的独立重试与备用尝试保留已产生的工具结果与中断记录，不能随新回答删除。
- [打开长会话](https://github.com/pingdotgg/t3code/commit/c37fae3b) 减少整段历史读取，[回滚时使旧压缩失效](https://github.com/pingdotgg/t3code/commit/16af1964) 避免错用旧结果。Pi 的执行投影、按需翻页、分支与尝试校验分别承担这些职责。
- [菜单外点关闭](https://github.com/pingdotgg/t3code/commit/cfe4cff2) 在本地已有[命令菜单处理](../public/ui/inline-command-menu.js)。[带内嵌 HTML 的标题](https://github.com/pingdotgg/t3code/commit/8522b572) 涉及不同渲染方式，本地 [Markdown](../public/markdown.js) 继续转义原生 HTML。

## 实机对照

同一任务的宽窗折叠效果，点击缩略图可查看原尺寸。下方均为桌面截图的无损转码。浅色、英文与审批场景另列，避免把不同动作或主题误当成同一对照。

| pi-GUI 基线 | 本次构建 | T3 Code 实机 |
| --- | --- | --- |
| [![原先的工作标题与右端箭头](assets/conversation-experience/before.webp)](assets/conversation-experience/before.webp) | [![耗时、读取次数与箭头相邻](assets/conversation-experience/after.webp)](assets/conversation-experience/after.webp) | [![T3 工作记录折叠状态](assets/conversation-experience/t3-finished.webp)](assets/conversation-experience/t3-finished.webp) |

| 实测 | 之前 | 现在 |
| --- | --- | --- |
| 首次启动被拒 | 在尚无原生实例时提示重启 | 注入启动拒绝，模型请求数为 0，原稿可编辑。手动再发一次，只有一条提示和一次带读取结果的续答。 |
| 动作摘要与折叠入口 | 摘要可见宽度 1px，箭头与摘要相距宽窗 665px、窄窗 361px | 中文摘要宽 54.22px，英文 130% 字号宽 50.55px，间距约 6px。深浅主题标题对比分别为 9.04∶1、5.45∶1，七组视图均无横向页面溢出。 |
| 上翻与跟随 | 距底不足 160px 时，后到的贴底事件或下一帧可能将正文拉回 | 真实滚轮上翻 56px，再增长 244px，最大位移 0。按 End、在底部按向下键仍跟随。滚轮落在短导航列上同样生效。 |
| 中键自动滚动 | Windows 中键放开后上移 84.67px，正文再增 610px 后回到距底 0 | 相同位置按下、松开中键、指针上移 65px 再停止，实际正文上翻 86.67px。正文再增 610px，`scrollTop` 保持 441.33px。单击不移动时仍跟随。 |
| 工作面板与分屏 | 进入分屏、切回或退出时，重新插入节点会使列表回到开头，焦点也可能丢失 | 保留工具实例。实机在 500px 处进入分屏，再滚至 870px，切到 Specs、重新打开分屏、退出后均为 870px。 |
| 审批出现和改窗 | 整改中间版本实测宽窗离底 165px、窄窗 381px，跳底按钮侵入审批区 154.58px | 已贴底时两种宽度离底均约 0.33px。上翻 180px 再调整窗口，`scrollTop` 保持 356.67px，按钮与审批区留出 10.42px。 |

| 审批区修正前，按钮落入选项行 | 审批区修正后，按钮留在正文内 | 英文窄窗，展开与键盘焦点 |
| --- | --- | --- |
| [![修正前](assets/conversation-experience/approval-before.webp)](assets/conversation-experience/approval-before.webp) | [![修正后](assets/conversation-experience/approval-after.webp)](assets/conversation-experience/approval-after.webp) | [![英文字号 130%](assets/conversation-experience/narrow-en.webp)](assets/conversation-experience/narrow-en.webp) |

## 打包验收

行为提交 `1e17f22d58ad4601c233ce0d406c0ec8fb4dfd71`。Windows x64 上通过 `npm run build:app -- --rebuild` 离线重建 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`。在独立 TEMP 副本上加载观察入口，生产 main、后端和渲染资源保持原样。Electron 44.4.3、Pi 1.10.0，正常沙箱，隔离项目、用户目录和会话数据。DPR 1.5，宽窗 1320×820。系统最小窗口实际为 701×602，比较组保留原生读数并校准至 700×600 CSS 像素复测。数字只描述该环境。

| 身份 | SHA-256 |
| --- | --- |
| 桌面宿主 | `5d9149de7b415d93e7325a09d1286cbe860563f1091c53964fbf3c6c9fd5e7ce` |
| 后端 | `754bfaabc6393b2ed714da6df85a0a0ebe51be76ab9854eae34233680084a16b` |
| 764 个公开 UI 文件，源码与包内清单一致 | `fc34bd48da749e0b3c4c38847cdacce77b39304be24516bac5974005a15480be` |

基线从 `git archive f3fdf261` 在隔离目录重建。对照组 12/12、动效组 38/38、稳定性 17/17 加重启 6/6。基线与当前组的共同场景使用相同问题和回环协议。新增检查单独记入当前组，不能用项数差推断体验或速度提升。

本轮命令和环境变量见[测试入口](testing.md)。下表各场景单独启动。除特别注明，均为真实 Pi、回环模型协议、实际工具与临时项目。各项同时核对检查结果、产物身份和进程清理，分母不跨组累加。

| 专项 | 结果 | 实际操作和结果 |
| --- | ---: | --- |
| 模型、运行与动效 | 48/48 | 模型读取失败与重开、快速切换与确认、思考等级、read/write/edit/bash、并行命令、真实扩展审批、失败后单次重试并续发、三路后台任务、停止、减少动态效果。[展开记录](assets/conversation-experience/steps.webp) |
| 中英文和尺寸矩阵 | 40/40 | 深浅宽窄、英文 130%、悬停与键盘焦点、设置返回、启动拒绝与手动重试。中文和英文来回切换未丢正文。 |
| 压缩与关闭恢复 | 16/16 | 回环用量 116128/128000 触发真实 Pi 自动压缩。完成后未知显示「—」。手动取消保留草稿，503 只提示一次。[失败界面](assets/conversation-experience/compaction-error.webp) 重试成功后只有一条边界。续发后和关闭恢复后都为 6%，保持原 Session ID，Runtime 换代。 |
| #175 稳定性与冷启动 | 23/23 + 6/6 | 并行草稿和附件、追加、停止清队列、429 后一次自动备用、设置覆盖时只出现一次结果、原会话核对、单个 Pi 异常退出、重启不重发。[备用详情](assets/conversation-experience/fallback.webp) |
| 七会话与双子任务 | 51/51 + 12/12 | 七路真实 Pi 流重叠，16 次切换全部匹配标题、正文和输入。复制、分支、Planner 归属、停止和重启独立。两父会话的原生子任务同时流式输出，跨父取消被拒，取消 A 后 B 继续。重启只恢复选中会话，休眠会话续发只有一个写入实例。 |
| 附件冷启动 | 13/13 + 17/17 | 发送前重启，校验恢复中的附件、就绪状态、原始图片字节、原生历史和接纳后的草稿清除。 |
| 长历史 | 14/14 | 262 条原生消息，仅最近 240 块在执行窗口。搜索第一条、前后翻页、返回最近记录，焦点和另一份草稿保留，模型请求 0。[第一页](assets/conversation-experience/history.webp) |
| 会话视觉与导航 | 35/35 | 草稿模型、图片预览与历史、文件链接与右键菜单、思考动画。标记上滚轮使正文从 278.67px 移到 182.67px。 |
| 工作面板与分屏 | 9/9 | 临时 Git 项目 83 条变更。通过真实滚轮阅读，切换 Specs、回切与退出后仍为同一列表节点。原会话正文与 40 字符草稿均保留。[分屏截图](assets/conversation-experience/split-review.webp) |
| 浏览器预览 | 19/19 | 生产 main、后端、Registry、Chromium 和官方浏览器扩展。用临时 Pi 夹具与本地页面，外部请求由拒绝代理处理。四个会话切换 A→B→C→D→A，无新工具调用仍能恢复预览。55 个预览帧、5 次聚焦、无渲染异常。受限步骤按语言显示「打开内置浏览器」，区分调用结束与结果可读。[预览截图](assets/conversation-experience/browser.webp) |
| 浏览器宿主与重启 | 69/69 + 8/8 | 真实 Chromium、本地站点与隔离用户目录。重启后核对会话 Cookie 和本地存储，受保护端点收到 0 次请求。 |
| WorkBuddy DS | 14/14 | 在同一重建包上单独验证授权的真实模型，隔离启动器仅配置 `magpie/workbuddy/deepseek-v4.1-flash`。第一轮 16 + 9 得 25，第二轮读取临时 `alpha.txt` 和 `beta.txt` 中的 17 与 26，得 43。共 17 个流式片段，2 次成功读取，其他工具 0。未使用仓库默认真实模型。[结果截图](assets/conversation-experience/workbuddy-ds.webp) |

另以同一打包入口和临时观察脚本补测 Markdown，10/10。宽浅和窄深均显示引用、列表、代码和表格，代码完成前没有复制按钮，完成后只有一个。窄窗正文宽 403px，代码内部宽 1396px，表格内部宽 1451px。横向滚轮使代码滚动 125.33px，页面横向位置仍为 0。未写系统剪贴板。

七段原速 WebM 均为 1980×1230。重新逐帧解码，共 919 帧、约 53.8 秒，解码错误 0。采集侧记录 958 个帧样本，样本数与编码后可解码的帧数分开统计，不据此声称 60fps。完整录像和原始记录限本机，仓库只保存代表截图。动效主进程树观察到 41 个进程，清理确认、残余 0。浏览器预览单独核对启动退出码、沙箱与模块摘要。

开发期间 29 个相关脚本退出码为 0。代表性结果包括会话交互 56/56、Runtime 会话 315/315、运行状态 133/133、备用 75/75、草稿 50/50、附件草稿 39/39、执行视图 266/266、用量 280/280、思考圆点 100/100。中键修正后复跑 7 个受影响脚本通过。以上均为定向验证，完整测试见 PR 对应的运行。

## 独立审查与失败处置

按恢复和会话隔离的高风险边界处理。三轮独立审查分为功能与故障两条线。下列处置与桌面数据由开发者复验。

| 轮次 | 发现 | 处置与复验 |
| --- | --- | --- |
| 首轮，功能与故障各有 1 项 Important | 向下键、嵌套滚动和按下未移动的滚动条会解除跟随。历史末页焦点、匿名迟到停止和隐藏时备用通知也有缺口。 | 已修复。按实际方向和滚动容器判断，页边界移交可用控件。停止需要匹配请求或同次停止中事件。按未读结果通知。 |
| 第二轮，`9dfa5730` 两份结论均未通过 | 滚轮上翻 56px 后，前一帧的贴底事件仍可夺回跟随。设置覆盖时备用结果仍可能漏报。 | 已修复。`0611ce50` 等待实际位移，`2c6c7b2a` 把活动会话可见性、备用与未读结算统一起来。第三轮复核了两条路径。 |
| 第三轮功能，`eea4a30f` | 有条件通过。0 Blocker、1 Important、1 Nit、1 项既有问题。压缩失败小字直接使用状态色，滚动条在容器外松开可能留下拖动起点，英文子任务与受限详情残留中文。 | 已修复。`e13623c4` 改用公共错误前景，并在滚动结束时清拖动状态。`3438a931` 补齐子任务、操作和受限文案。浅色失败实测对比 14.44∶1。 |
| 第三轮故障，`eea4a30f` | 通过。0 Blocker、0 Important、1 Nit。设置覆盖时增量已暂停，结构性事件仍可能触发隐藏时间线重绘。 | 已修复。`e13623c4` 对隐藏视图停止结构绘制，保留状态与回执更新。回切后补绘，后台备用结果仍可从通知进入。 |

第三轮功能审查按指定提交核对源码，测试期间工作区曾前进。故障审查使用该提交的独立干净导出。两者均未独立跑外部模型或打包桌面。首发拒绝、审批区尺寸、上述审查修复、验收驱动、中键跟随、分屏和受限浏览器文案的后续增量由作者核对与实测，未获得最终提交的独立签字。第二轮最初两次审查任务未完成，已重试并取得两份有效结论。三轮后未追加自动审查。

### 复验中保留的失败

- 首次基线的旧选择器超时。第二次基线 38 项界面检查完成，但一个短命 Git 进程身份未能确认，整次判失败。第三次 38 项通过且清理确认。早期比较驱动还遇到系统最小尺寸取整、键盘目标和悬停色干扰，现保留原生视口，另行校准精确窄窗，并分别观察悬停和键盘焦点。
- 曾遇到首发阶段读取 `get_state` 超时，临时实例未建立、零模型请求、保留原稿，进程追踪也未通过。以确定性拒绝重现不合适的重启提示并改为手动发送。旧包与变更后源码不一致时专项拒绝运行，重新构建后才计入。固定观察 390ms 曾没有发生正文增长，现要求真实增长并计算期间最大漂移。
- 修复短导航列滚轮前，落在标记上的滚轮使正文位置维持在 278.67px。修复后验证实际滚动，保留 500 条标记各自的命中区。隐藏结构重绘修复后，原有 DOM 夹具没有像生产入口那样显示宿主，UI4 曾为 54/57。补齐激活条件后 57/57，仍断言审批归属与通知内容。
- 首次上下文观察器不识别空广播，修正后暴露关闭已落盘后台会话丢行。现在等待真实侧栏可用并通过菜单关闭、重新打开，核对同一个原生会话与新的 Runtime。失败读取与未知统计均保留。错误分类只剥离固定包装，不从动态文本搜数字。
- 七会话验收先后在选择阶段停于 6/7 和 13/14。注册、HTTP 响应结束、原生结算和侧栏实际可点击并不同步。现等待选中身份、后台结算、稳定位置和命中目标，仍通过真实点击验证标题、输入与正文。浏览器验收最初通过 2 项后，旧版两行临时启动脚本无法证明包身份，触发 `tool_guard_unavailable`。改用仓库既有 npm 模板，生产守卫不变。
- 中键缺陷由后续 T3 源码差异引出。临时桌面探针记录可信指针与原生滚动，比较静止正文和流式正文，结果见上表。既有 `conversation-flow` 脚本补入该场景后为 55/56，修复后 56/56，另验 Esc、失焦、链接和跨会话清理。

### PR 首次检查与追加验证

- [首次 CI 50523012870](https://github.com/HYJ1817/pi-gui/actions/runs/50523012870) 在 `143769d1` 上执行，attempt 1 共 8 项通过。core 第 30 条命令的日志界面用例为 30/31，gate 因测试矩阵失败而未通过。旧夹具按中文标签构造输入，缺少生产环境的主输入框层级。`d9938f52` 用真实层级、英文主输入框和同名审批框验证引用归属。日志详情先展开再检查键盘焦点，最终 31/31。
- 本机继续检查时，core 第 50 条 Electron 进程曾以 2147483651 退出。改用校验过的同版本官方包后又遇到系统分配 6665，被 Chromium 拒绝。`dd5bfb3d` 复用已有回环监听策略，重新申请可用端口，不绕过浏览器限制。凭据桌面回归 24/24。随后本机 core 79/79 条命令退出正常，按环境跳过了共享 TEMP 祖先权限相关的 6 项测试、文件符号链接权限相关的 4 项和 1 项需对象平台支持的检查。默认跳过的真实 Pi 消息编辑另以专用入口运行，16/16。`049d6194` 在请求之前记录游标，快速结算不再空等。
- 分屏验收先为 23/25，再为 25/26。`0e7d0fd2` 保留同一宿主，在已连接的容器间移动节点，退出时先归还再清理。Z1 为 26/26，另在打包桌面检查真实 Git 列表、原回答、同一节点与 40 字符草稿。
- 压缩恢复曾 14/16，超时点为选中会话，缺少日志证明当次具体原因。定向观察 16/16，连续六次关闭与恢复 36/36。`264da949` 将两条路径统一到同一坐标的命中检查与单次点击。稳定性组曾在主阶段 23 项通过后因短命控制台进程身份无法确认而失败，整次未计入通过。分屏临时探针首次 8/9，过早写下一份草稿触发保护，改为等待实际读文件结果后复测。
- 中文实机里的浏览器工作行最初只写着英文结果不可用。`1e17f22d` 按 18 个已登记动作给出中性名称，保留受限提示与原调用状态。离线回归 31/31，仍检查未知动作、隐私字段和结果证明。浏览器生产实机比上次多验该行的名称、调用状态和详情提示。

### 交付与边界

- 全局规则随 `66a6ee6a` 和本次文档提交更新。阅读意图、审批区避让、中键位移和面板借用规则分别对应 `0611ce50`、`4cedda42`、`a75414b4`、`0e7d0fd2`。依据为上表的真实窗口、滚动、审批与分屏复现。业务阶段、工作摘要、备用与用量边界留在会话文档。
- 未改变 Pi 安装、会话文件、真实项目或凭据。匿名终止在缺少请求和停止握手时仍以中断表示。当前有序事件和停止期发送锁下，独立审查没有复现旧终态跨到新尝试。若将来更改事件顺序或解锁时机，应重验。独立手动压缩分隔只在当次运行中可证实，重载后保留原生历史，不合成摘要。
- 真实供应商限流、网络故障和进程崩溃不在真实 DS 账户上诱发。故障检查使用临时服务、隔离进程或离线回归。没有逐项重跑其他操作系统、所有第三方扩展或安装器。构建沿用现有 [PDF 字体来源待核对项](pdf-font-license-verification.md)，此次交付不含安装、签名、Tag 或发布。
- 完整测试按[项目政策](testing.md#测试执行政策)取最终 PR 对应提交的 CI 和 gate。最终运行号、attempt、提交和结论随 PR 记录。局部回滚可按提交反向撤销测试和对应行为，整体回滚按相反顺序恢复至基线并重新构建，不回写会话或清空用户数据。
