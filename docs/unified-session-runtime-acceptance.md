# 统一普通会话运行时：目标与验收材料

初始记录日期为 2026-12-02。当前交付状态见[最终整改证据](#13-最终整改证据2026-12-03)。前面的记录对应各自阶段和提交。
源码来源、实际读到的函数/数据流及禁止照搬项见
[源码对照](unified-session-runtime-reference.md)。本文件遵循
[REVIEW.md](../REVIEW.md)、[开发验收材料](acceptance.md)和
[测试执行政策](testing.md#测试执行政策)，不另设合并门槛。

## 1. 交付身份与本次文档范围

| 项目 | 实际状态 |
| --- | --- |
| before HEAD | `0fe1a2fc4c31900025f3272b46c9e7e71745d5ac` |
| 分支 | `fix/unified-session-runtime` |
| 当前行为代码身份 | 上述 HEAD + 多人协作的未提交 diff；不是不可变交付树 |
| 最终行为 SHA / 最终报告 SHA | 待主线程冻结与提交后记录；本次文档作者没有提交 |
| 本次允许修改 | 仅 `docs/unified-session-runtime-reference.md`、本文件 |
| 本次没有修改 | 产品源码、测试、测试入口、依赖、导航文档、构建/发布配置及参考程序 |
| 本次执行范围 | 本机源码/历史记录只读研究、两份 Markdown 编写与离线文档校验；没有网络/模型调用 |

本次文档无产品行为变化。产品实现由主线程与其他协作者收敛；本文不能替其宣布开发完成、
最终集成成功或用户已接受。后续归档需补最终 diff/提交身份，以及每项证据实际覆盖的树；
不能因 HEAD 未变，就把不同未提交 diff 的测试视为同一代码状态。

## 2. 目标与当前架构根因

### 2.1 产品目标

- 普通“新对话”天然独立运行；同项目及跨项目 **5 个以上普通会话**可同时执行，不另开
  “并行会话”产品入口、专用页面或第二份会话管理体系，不施加旧 2/3 会话的人为门槛。
- 侧栏选中、顶栏标题、消息区域、输入框和右侧关联能力指向同一会话。切换只改变展示，
  不停止后台执行；输出、工具、审批、完成/失败标记仍归属原会话。
- 草稿、附件、滚动、模型和思考等级逐会话保持；迟到响应不能改选中或串改新目标状态。
- Stop、恢复/重试、restart、close 只作用于目标 owner；进程异常和应用重启不能伪装成
  仍在运行，也不能自动重发外部副作用。
- 两个主会话同时使用原生子代理时，parent/branch/task/child 归属、取消和结果隔离；
  child 不混入普通会话注册。历史只读兼容不得升级成执行权限。
- 不改思考动画，不重设计无关页面；保留工具折叠、文件链接、右侧预览、导出、统计、
  历史搜索、标题和附件等已有能力。
- Runtime 隔离不代表文件系统隔离；同 workspace/Git 的写入仍共享，需保留既有协调边界。

### 2.2 根因与正在复用的抽象

以下是当前 diff 的架构调查，不是对最终行为的通过判定。

| 根因/失配 | 具体边界 | 当前收敛方向与验收重点 |
| --- | --- | --- |
| 普通会话与旧 Runtime 管理双轨 | `app.js` 的普通入口、旧 `runtime-nav.js` 独立导航、Classic 兼容 consumer | 普通入口复用 Registry 和公共 conversation；当前 diff 已大幅删除旧导航逻辑，但仍需确认没有残余 UI/事件处理器或绕回 Classic 的普通动作 |
| 选中与后端 focus 曾可成为两个“当前会话” | 侧栏高亮、异步 focus HTTP、顶栏/右栏 consumer | `createSessionSelection` 管导航意图，`createSessionFocus` 只同步资源；用户切换后旧应答不得反向选中 |
| 全局上下文被异步操作晚读 | 模型、统计、导出、Git/预览、重命名、附件回调 | 动作开始捕获目标/owner；await 后核身份；结果仅写原目标。不能只修中央聊天而遗漏菜单与旁路 |
| 发送/清草稿把“收到 ACK”当成“仍是这份草稿” | dormant 首次发送、ready/session ID 绑定、编辑中的草稿及上传 | `submitOrdinary` / `clearSubmittedDraft` 以 owner、stable locator、draft revision、正文和附件 revision 证明；失败保留原草稿，不清后来编辑 |
| 持久记录、live 进程与展示混在一起 | 打开历史、重启、关闭、资源退役、cold startup | Registry records/lives 分离；历史 readOnly 不启动 Pi；清理未确认保留 `cleanup_pending`，不得提前复用 native session 或写租约 |
| 历史/搜索把物理追加顺序误当有效分支 | JSONL v2/v3 parent tree、搜索 ordinal、truncated tail | 复用 `nativeHistoryLines` 的 persisted-leaf 父链；畸形完整 tree 拒绝，截断不伪造 userIndex；不能把 abandoned sibling 算作当前分支 |
| 子代理查看与控制能力被隐式“当前父会话”污染 | parent source、native anchor、task mapping、旧 Classic 历史 | 复用 display source 与 routes 的 parent/native branch/owner witness；可读历史与可发言/取消独立证明 |

可复用的已有能力包括 Runtime Registry、session runtime factory、每连接 RPC pending、原生
JSONL、工具 guard/调度、标题服务、附件管线、子代理 display source 和公共 UI tokens。
不需要新数据库、新 SDK runtime 或自造 Pi session schema。

## 3. 最终目标矩阵（全部须绑定最终代码状态）

状态用语：“静态接线已读”只说明找到实现；“历史专项报告”只说明收到旧报告；缺少本轮
最终证据仍统一标为 **待验证**。fixture 必须按上游真实 schema 构造；会写盘的用例只用
`os.tmpdir()` 中的隔离数据，不能拿用户真实会话/项目验证写操作。

| ID | 场景与操作 | 必须观察到的结果/故障注入 | 当前证据与状态 |
| --- | --- | --- | --- |
| M01 | 同一项目创建并同时发送至少 5 个普通会话，扩至 5+ | 普通入口相同；有独立 execution owner、输出/工具/审批；无旧数量准入门槛。资源失败有明确错误而非串用进程 | Registry/入口静态接线已读；最终自动与真实运行待验证 |
| M02 | 至少两个项目交错开会话；含无关离线项目 | cwd、项目身份和侧栏归属正确；离线无关项目不阻断目标；切换不把配置/工具结果带到另一项目 | `ordinary-sessions` 目标解析已读；最终集成待验证 |
| M03 | 后台持续输出时高频 A→B→C 切换 | 侧栏、顶栏、消息、composer、右栏一致；后台继续；滚动恢复，不把 A 的完成误显示为 C 的完成 | selection/focus/store 静态接线已读；Electron 待验证 |
| M04 | open/latest/focus/history/model 请求人为延迟并倒序完成 | 最新导航意图保留；旧 owner/旧 generation 应答不改选中、不覆盖新历史/模型；关闭页后应答不复活视图 | intent/token/owner 实现已读；最终故障注入待验证 |
| M05 | 每会话独立草稿；发送中继续编辑并切走/切回 | ACK 只清发送时同 owner/revision/正文的草稿；后来编辑和别的会话草稿保留；请求失败也保留 | 历史 composer 报告见第 4 节；最终状态待验证 |
| M06 | dormant 首次发送，延迟 resume/ready/native history，再切换或 restart | ready/session 绑定前不向错误目标发送；晚到启动不清新 draft；只发一次，不把只读历史打开变成隐式 prompt | `waitForReadyOwner` / `submitOrdinary` 已读；真实 Pi 分层待验证 |
| M07 | 每会话不同模型与思考等级，后台运行时反复切换 | UI/RPC 状态归属目标；设置失败不伪报成功；旧配置读取不覆盖新 owner；不回读 Classic 全局值 | runtime-models per-owner 缓存已读；最终自动/真实模型待验证 |
| M08 | A/B 同时生成，Stop A；注入迟到 abort 与 abort failure | B 不受影响；请求接受、abort ACK、settled、进程清理分开记录；失败不报告“已停止/已释放” | Registry 退役链已读；故障注入与真实 Pi 待验证 |
| M09 | 仅对 A 执行 restart/close/resume，重复点按并延迟清理 | 动作防重、generation 作废；侧栏/历史刷新；旧响应拒绝；cleanup pending 时不启动冲突替代 runtime；其他会话继续 | 侧栏 lifecycle 迁移曾有历史待办；当前最终修复与重跑待验证 |
| M10 | 一个 Pi 进程崩溃、EOF、启动失败、transport timeout | 只终结所属 pending/事件资源；草稿/历史可读；其他会话不掉线；进程身份按命令/见证而非单看 PID | 最终故障注入与进程树证据待验证 |
| M11 | 应用/后端重启，恢复多个历史及原 live 记录 | 恢复 dormant/不可继续的显式状态；不显示虚假 running，不自动模型续跑；backendInstance 变化拒绝旧动作 | 持久/live 抽象已读；cold-start Electron/Pi 待验证 |
| M12 | 分支、重复 prompt、畸形 header/entry、缺父及截断历史 | 历史与搜索同一有效 parent 链；不命中 abandoned sibling；ordinal 正确，截断 userIndex 为 null；畸形不线性降级 | 历史专项有报告；最终集成待验证 |
| M13 | A、B 主会话同时 spawn 子代理；交错读取、send、cancel | child/task/native branch 只属其 parent；A cancel 不碰 B；旧 anchor/readOnly 不获得执行权限；child 不进普通列表 | display/routes 已读；历史权限专项有报告；真实两主运行待验证 |
| M14 | 子会话切换/关闭/restart 后，旧审批与历史请求迟到 | 只更新原记录或拒绝；不能授予新 generation 权限，不能把查看历史当执行控制 | source fingerprint/owner witness 已读；最终权限复审待验证 |
| M15 | 多会话附件选择、上传、拖放、删除、pagehide/pageshow | 目标 scope 与 page epoch 固定；晚上传不串入另一 draft；发送/失败/释放 preview 不污染其他会话 | 历史附件专项有报告；Electron 附件与最终集成待验证 |
| M16 | 纯附件/图像开场、后续改标题/自动标题与切换 | 标题素材排除运输包装，标题 revision 不倒退；侧栏/顶栏一致；不泄露附件正文到诊断 | title context/UI 静态读取及历史报告；最终渲染待验证 |
| M17 | A/B 不同会话下执行导出、统计、rename、命令、右侧预览/Git | 每次捕获目标；统计不混 Classic context/token/quota；导出不导错会话；迟到结果不写当前目标 | 历史导出报告与菜单/统计待办；最终全链路待验证 |
| M18 | 核对普通入口及 UI 回归，覆盖长标题/长工具链/暗浅主题/窄窗口 | 无独立“新建并行会话”或旧管理页残留；保留思考动画、工具折叠、文件链接、预览与键盘路径 | 当前 diff 已删旧导航主体；真实截图及行为对比待验证 |
| M19 | 同 workspace/Git 同时工具操作、审批中关闭与清理失败 | 既有 guard/租约准入有效；不声称任意 shell 已事务化；未确认清理不释放共享写入保护 | 安全边界调查完成，专项故障注入/安全复审待验证 |
| M20 | 重新构建并运行实际用户产物 | 构建对应最终源码；产物与源码一致，实际多会话可用；明确正常沙箱与任何 workaround 的证据差别 | 本次文档作者未构建/未运行；待主线程交付 |

上述矩阵是目标/验收责任，不是另一份 `npm test` 套件清单。最终 canonical 入口仍唯一为
`package.json` 的 `npm test` 链；新增套件是否接入也须按最终 package.json 核对。

## 4. 已恢复的历史测试报告：不继承为最终通过

来源：[统一多会话并行架构与状态隔离](t3-thread://v2/54c2be41-16aa-490a-8cc2-bfd447f6c2a5/f9bbdddf-3ef5-4140-9701-e5cfc0a7c97f)。
本轮实际读取该线程消息，并将“报告文字”“原始工具结果”和“本轮运行”区分。
这些报告均覆盖当时 `0fe1a2fc… + 未提交 diff`，**没有各自的最终 tree digest**；本轮没有
重新运行。除特别注明的 cases/assertions 外，不将原报告未细分的计数擅自改称 case 数。

| 历史来源 | 命令/覆盖线索 | 原报告实际数字 | 证据边界 |
| --- | --- | --- | --- |
| position 1026，`2026-12-02T04:48:09.792Z` 汇总 | Composer；具体命令、完整 stdout/退出码待原运行者补齐 | `263/263`，skip `0` | 当时专项报告；不是最终集成、canonical 或渲染证据 |
| 同上 | 附件；命令待补齐 | `62/62`，skip `0` | 同上 |
| 同上 | 标题；命令与 skip 待补齐 | `72/72` | 同上 |
| 同上转述独立测试任务 | 导出；命令、退出码、skip 待补齐 | `45/45` | 独立专项转述；不能推出菜单最终接线通过 |
| 同上转述子会话权限任务 | 子会话权限；命令待补齐 | `21/21 cases`，`471 assertions`，skip `0` | 不证明两个真实主会话/模型并行 |
| position 1037，`2026-12-02T05:02:04.539Z` 历史/搜索子任务最终报告 | `node tests/runtime-history-search.cjs` | `43/43`；基线 `37/37` | 当时该子任务所见代码状态；本轮未重跑 |
| 同上 | `node tests/history-tool-summary.cjs` | `42/42 cases`、`194/194 assertions`；基线 `38/38 cases`、`168/168 assertions` | 计数增加来自新增分支/畸形与摘要回归；不替代最终总链 |
| 同上 | `node tests/session-search.cjs` | `96/96`；基线 `72/72`；symlink skip `1`（与基线相同） | skip 单列，不算分子分母；不能据跨机器不同计数判定删测 |
| 同上，相邻回归 | modules、stable-session-order | `122/122`、`41/41` | 相邻专项，不是完整 canonical |
| 同上，性能样本 | 200 个 fixture 会话搜索 | `105 ms`，最大 event loop `59 ms`，冷读 `423 KiB`，热跑 `53 ms` | 仅该 fixture/环境样本，不作为生产容量保证 |

该历史/搜索任务还报告五个相关文件 `node --check` 及工作区 `git diff --check` exit 0，
并只读本机 Pi 1.7.0 的 session-manager 构造 fixture；其上游文件摘要为
`bd7a15cc87b3e0ee99c9093fcd4b66694eb6fb6a0db9a809fe03d4fa80242e1f`。
本轮没有重验这个上游文件，不能称为本轮 Pi 实测或用它断言未来上游兼容性。

### 基线 CI 与当前 diff CI 不是同一证据

旧线程 position 12 的工具结果记录 run `46736426625`：workflow `CI`，event `push`，
head SHA `0fe1a2fc4c31900025f3272b46c9e7e71745d5ac`，conclusion `success`；后续汇总称
`8/8 jobs`。链接：<https://github.com/HYJ1817/pi-gui/actions/runs/46736426625>。
主线程已在 2026-12-02 只读复核：attempt `1`，8/8 jobs（含完整五组测试、打包与最终
CI gate）成功。该结果仍只证明准确 main 基线，不证明当前未提交行为 diff 或未来 PR。
当前 diff 的完整 canonical/CI：**未运行，不作通过声明**。2026-12-02 用户明确表示
“npm test不必做”，本次不再以本地全量 `npm test` 作为交付等待项；这不等于当前 PR CI
已通过，也不是合并、发版或高风险人工审批授权。保留定向验证与实际运行证据。

## 5. 历史失败、取消与待收敛事项

以下是恢复线索，不将旧失败无条件判定为当前仍有同一 bug，也不在没有重跑时标“已修复”。
最终报告需写处置、修复 diff、命令/退出码与覆盖树。

1. **菜单装配**：旧线程顶部菜单集成曾因 `ReferenceError: openBrowser is not defined`
   失败。需在最终 app 装配状态重跑，不能仅凭某函数单测成功关闭此项。
2. **统计目标**：旧线程指出 Runtime 统计可能混读 Classic 上下文、思考 token、provider
   quota；当时修复调用未成功执行。最终 selected-owner 统计及迟到响应回归待确认。
3. **侧栏 lifecycle**：旧管理动作迁移时曾报告 pending 去重、close/restart 后刷新未齐；
   后续实现可能已变化，最终只对最新 diff 检查并复测，不重复假定旧问题存在。
4. **历史/搜索**：曾按物理追加并集计数，产生 abandoned sibling 命中和错误 ordinal。
   历史子任务报告已改为 persisted-leaf 父链并通过其专项，仍欠最终集成证明。
5. **夹具形状**：history summary 初版 assistant `content` 用字符串导致假红，修成合法
   数组后才验证无 `type`/重复 session header 问题。后续不得靠放松 fixture 掩盖产品缺陷。
6. **Artifact 集成失败**：旧完整链中出现实际 `html_artifact_storage_busy`、预期
   `html_artifact_storage_release_failed` 的失败。干净基线单跑 `35/35 cases`、
   `274 assertions` 不能解释集成环境的失败原因；完整链不得标为通过，需最终定位或重跑证据。

本轮文档研究未运行产品测试，因此无本轮产品测试失败/取消或减少断言的结论。最终运行若
比基线少断言，必须列出少了哪些与原因；不能用 skip、提前返回或缩小入口换取“全绿”。

## 6. 证据分层与尚未运行项

| 证据层 | 本次文档作者实际执行/状态 | 最终还需提供 |
| --- | --- | --- |
| 静态研究 | 只读当前 pi-GUI 实现、固定 T3 源码、PI-Desktop 安装 JavaScript及旧线程；范围见源码对照 | 最终 diff 身份；协作完成后的引用与接线复核 |
| 文档校验 | 仅两份 Markdown 的离线相对链接/格式与范围检查；具体结果由交付消息报告 | 后续改文档后按实际内容重验 |
| 本地定向产品测试 | **未运行**；这是文档窄范围任务，旧数字不算本轮运行 | 最终 owner/selection、菜单动作、draft/附件/模型、历史/搜索、子代理与资源专项的命令、退出码、数字和日志 |
| 完整 canonical | **未运行；用户于 2026-12-02 明确本次不必做 `npm test`**，不列为本次交付等待项 | 不冒充全量通过；保留定向测试与真实运行证据，CI 与人工审批另行记录 |
| 当前 PR CI / main CI | 本轮未查询或创建 PR，未触发 CI；旧 main push 记录见第 4 节 | 各自 URL、event、attempt、head/merge SHA、实际范围与 gate，分别记录 |
| 独立功能/安全审查 | 本轮没有再委派、没有执行完整 diff 审查；源码研究不等于独立通过意见 | 按高风险边界提供独立功能及安全/故障注入审查，逐项处置发现 |
| 真实 Electron / 视觉 | **未运行**；没有本轮截图、窗口尺寸或交互录屏 | 最终源码/产物入口、Electron 版本、fixture、窗口尺寸、沙箱模式、M01–M18 的代表性截图/操作证据；jsdom 不证明布局 |
| 真实 Pi（可不调用模型） | **未运行** | 在临时 fixture 中证明启动、身份/版本、cwd、独立连接、恢复、abort/退出/清理；测试默认仍不依赖本机真 Pi |
| 外部模型 | **未运行、未调用** | 另获明确授权后记录供应商/模型、会话归属、调用数与脱敏结果；真实模型证据不替代离线 canonical |
| 构建产物 | **未构建/未验证**；本次只写文档 | 行为作者修改了 public/server，交付前须 `npm run build:exe` 或 `npm run build:app -- --rebuild`，记录源身份/产物摘要并实际运行；否则明确仅源码版可见 |
| 正常沙箱 | **未运行** | 正常模式证据独立记录；若仅 `--no-sandbox` 可启动，不能称生产沙箱通过，需记录平台与限制 |
| 安装/原位置升级 | **未运行** | 若纳入本次交付范围，须另有隔离升级/恢复证明；源码或新装 CI 不自动证明旧安装升级 |

所有真实程序/模型测试都必须保留授权与 fixture 边界；不启动参考项目，不读取实际 auth
值，不把用户正文、附件正文、原始 RPC payload 或供应商密钥归档到日志/诊断报告。
截图也应使用合成内容并清理凭据/真实路径等敏感信息。

## 7. 风险、回滚与人工决策

### 风险分级

- 本次**两份文档**为低风险、无运行行为变化。
- 整体**普通多会话整改**按高风险处理：涉及进程执行、会话恢复、owner/capability、
  多项目路径、共享 workspace 写入/工具调度、权限审批和资源清理。常规 UI 单测通过不能
  降低这些边界所需的故障注入、安全审查与用户明确审批。
- 未确认风险包括旧 owner 串流/误杀、清新 draft、隐式模型续跑、旧审批能力复活、提前
  释放写租约、输出/历史丢失以及打包版仍旧。它们是待验收边界，不是在无复现时新增的
  已确认缺陷数量。本文不虚报 `Blocker 0` 或“独立复审通过”。

### 回滚边界（准备方案，不执行回滚）

1. 两份新文档可作为独立文档提交回退；未提交时仅移除/还原这两份由本任务创建的文件，
   先确认无后续协作者修改。不得为回滚本文而恢复整个工作区。
2. 行为实现需按可回滚边界提交并记录最终 SHA；回滚用对应行为提交的 revert/已验证修复，
   保留其他未提交工作，不使用整体 `reset --hard` 或通配恢复。
3. 行为回退不能删除原生 JSONL、用户项目或会话元数据。先在临时 fixture 验证旧/新版本
   对持久 records 的兼容；若不兼容，明确迁移/备份恢复方案并取得人工批准，不猜测可逆。
4. 先协调停止需退役的 runtime、确认 cleanup/lease 状态，再切换构建；未确认清理时保留
   `cleanup_pending`，不能借回滚绕过保护。回退不自动撤销共享文件系统上的工具副作用。
5. 产物回退使用可定位的前一已验证构建，保留其版本/摘要；发布、替换安装、tag、远端操作
   均不包含在本文权限内，不能拿“回滚方案”当执行授权。

### 待人工决定与最终结论

- 最终源码与高风险边界是否验收，须在目标矩阵、canonical、独立审查及必要真实证据齐备后
  由用户决定；缺失项须作为残余风险明确呈现，不能用研究文档替代审批。
- 如需模型调用、额外网络、扩大测试/安装数据范围或依赖引入，另行明确授权；本任务没有
  获得这些权限，也没有执行。
- 推送、PR、合并、tag 和发版分别遵守任务授权与 AGENTS.md；本次文档作者均未执行。

| 结论 | 本文件记录的状态 |
| --- | --- |
| 两份文档交付 | 源码依据、目标矩阵、历史证据与缺口已组织；离线校验结果见交付消息 |
| 产品开发完成 | 由主线程确认；本文不宣告 |
| 代码验收通过 | **待验证** |
| 允许合并 | **本文不授予，须用户明确批准当前范围** |
| 允许发布 | **本文不授予，须另行明确授权并走发布流程** |

## 8. 主线程集成增量（2026-12-02，进行中）

第 1–7 节中“文档作者未运行”的表述保留原研究任务范围；以下是后续主线程实际执行的
增量证据，不把研究者的窄范围交付冒充产品验收。当前仍为基线 HEAD 加未提交 diff；
完整 canonical、真实窗口与独立复审未全部收敛，**整体仍待验证**。

### 当前已确认的修复与回归

- Runtime 统计曾实际混读 Classic provider quota。现仅渲染捕获 owner 的统计；没有可归属
  的上下文数据时显示 `—`，不借用 Classic context、reasoning tokens 或 quota。
- 侧栏与命令入口共用逐 conversation 生命周期 single-flight；执行前重验完整 owner。
  restart/close 的资源读回若遇到 mutation 之前的 GET，必须串行追加一次 mutation 后读回；
  失败有界，不因读回失败重发已接受的操作，也不把 A 的迟到通知投到 B。
- 独立后端审查确认已注册 `PI_CWD` 启动时 Classic `--continue` 可占住普通历史 writer。
  已用 `resolveCompatibilityRpcEnv` 保持兼容桥 fresh；未放宽单 native writer 保护。
  未登记的显式 cwd 保留 Classic continuation 兼容。修复后的独立复审/真实首次发送仍待验。
- session-actions 初次 rename 失败属于非法 A/B UUID 夹具，已改合法 UUID；没有放宽生产
  ID 校验。修正夹具后暴露的统计串读才是上述实际产品缺陷。

主线程实际执行 `npm run test:session-concurrency`，退出码 `0`（后续新增叶子后按套件复跑）：

| 叶命令/套件 | 实测结果 | 证据范围 |
| --- | --- | --- |
| `tests/session-tool-scheduler.cjs` | 9/9 | TEMP/离线调度 |
| `tests/session-tool-bridge.cjs` | 52/52 | 私有能力、native hello 与写入租约 |
| `tests/ordinary-session-resolver.cjs` | 21/21（原 10 项保留，逐步新增至 21） | 注册、路径、启动 env 策略、撤销登记竞态 |
| `tests/ordinary-session-runtime.cjs` | 22/22 | 普通恢复、writer、dormant 与跨项目 |
| `tests/session-selection.cjs` | 5/5，fail 0、skip 0 | 导航意图与资源 focus |
| `tests/session-actions.cjs` | 8/8，fail 0、skip 0 | 真实 app 装配的菜单/命令，jsdom 非布局证明 |
| `tests/session-runtime-actions.cjs` | 17/17 cases、100 assertions，fail 0、skip 0 | 真实侧栏菜单、防重、旧 owner 与有界尾读 |
| `tests/session-scoped-mutations.cjs` | 70/70 cases、582 assertions，fail 0、skip 0 | 跨项目归档/删除目标与写入前复核，jsdom 非布局证明 |
| `tests/session-tree-scope.cjs` | 15/15 cases、107 assertions，fail 0、skip 0 | 当时的 Runtime 分支树读取作用域。当前复制与分叉走专用 branch 动作，实测见 §11 |
| `tests/project-config-scope.cjs` | 14/14 cases、91 assertions，fail 0、skip 0 | 普通会话项目设置目标、并发失效与 Classic 兼容 |
| `tests/parallel-runtime-integration.cjs` | 48/48 | 十个真实 guardian/RPC 子进程、假 Pi 原生契约，不是真 Pi/模型 |
| `tests/fixtures/parallel-runtime-electron.cjs --check-driver` | 50/50，25 templates | renderer 模板语法，不启动 Electron/Pi/模型 |
| 同一驱动 `--check-safety` | 39/39 | TEMP、合成进程身份与失败关闭，不启动 Electron/Pi/模型 |
| `tests/unified-session-runtime-electron.cjs --check-driver` | 2/2 | 真实 Electron 驱动模板/结构检查，不启动 Electron/Pi/模型 |
| 同一驱动 `--check-safety` | 6/6 | TEMP、环境白名单、进程身份与失败关闭 |

新增套件均已接入原 `test:session-concurrency`，`tests/ci-test-plan.cjs` 实测
`397 leaves across 5 groups; coverage exact`，不维护第二份 canonical 清单。
该 alias 的专项成功不等于完整 `npm test` 成功；用户已明确本次不要求全量。

### 构建准备与未完成边界

已读本机安装与锁文件，Electron 为 `44.4.3`。可信既有缓存 zip 实测 `158247567 bytes`，
SHA-256 `790a355b684d5c7cc8dc3cdd8c4cca7c4b2d054685427c7554a956879a82e70b`，
与本机 Electron npm 包内 `checksums.json` 一致。随后执行既有脚本：
`node scripts/build-app.mjs --rebuild --output-root <全新系统 TEMP>`，并设置现有
`PI_GUI_ELECTRON_ZIP_DIR` 离线入口；没有下载或覆盖用户正在使用的构建。

- 构建根：`C:/Users/21022/AppData/Local/Temp/pi-unified-runtime-build-btem3H`。
  `2026-12-02T06:17:02.991Z` 至 `06:17:24.794Z`，退出码 `0`；907 assets，
  SEA `136.2 MB`，桌面整包 `370.1 MB`（构建脚本口径）。
- 构建前后 680 个生产构建输入 digest 均为
  `a516f27d4e9fdf85b488a59edd097a0f9cc38f035aeca96e3a41223fffe58e74`，未被构建脚本改写。
- `node tests/review-packaged.cjs <上述构建根>`：`4/4`，fail `0`、skip `0`。
  实际启动 App 内嵌 Node 与 SEA 后端，验证鉴权、TEMP DOCX 上传/解析及九个静态模块摘要；
  不启动项目或 Pi，不等同桌面窗口多会话验收。
- 另对本次 20 个修改/新增 public 文件逐一核对源码与随包文件，`20/20` 字节摘要一致。
  staging 与随包后端 bundle 一致，SHA-256
  `c57a33fbb5967040eae0cdbfab11a41769d5a45dc0e0de48657ffa767661feeb`。
- 保留构建原告警：PDF.js Liberation 字体来源对应关系仍需许可审阅；SEA 注入有原签名
  warning。这次只做本地重建和验证，不构成签名、再分发许可或正式发布。

搜索修复已由实现者交还并纳入上述构建：新增 24 条回归先出现 `111/120`（9 条失败），
修复后 `120/120`；原 Windows 文件 symlink skip `1` 保留，未删既有断言。

后续又完成两轮全新输出根重建，均未覆盖用户现有构建：

- `pi-unified-runtime-final-H05I7Y`：668 个生产构建输入，前后 digest
  `e7f0c591cbd637a249e39474ee4298cc5b4a9931f2bb21c709d77a92b5163ccb` 一致；
  `review-packaged` `4/4`；22 个修改/新增 public 文件与随包摘要 `22/22` 一致。
- `pi-unified-runtime-final-xVjHhO`：`08:57:57Z` 至 `08:58:27Z`，668 个输入，digest
  `cf72a4e0a337b80f75b53f74a56e4886df0934dff6c66608b28bfa1884a59df7` 前后一致；
  `review-packaged` `4/4`；25 个修改/新增 public 文件与随包摘要 `25/25` 一致，
  staging 与随包后端 bundle 一致（`6da72a4bab4e642c80f2fb8a4f7e5af4c994d4467f41b60033935056ea2988da`）。
- 构建源码快照已被本轮后续修复（登记撤销竞态、历史恢复等）改变，两个构建只作为
  中间检查点，最终交付前须再次全新重建并重验。构建原告警与未签名状态不作任何放宽。

### 删除旧控件后的等价回归迁移

测试协作者完成同轮离线复跑并交还九个文件写所有权：

| 套件 | 实测结果 | 耗时 |
| --- | --- | --- |
| `runtime-conversation.cjs` | 132/132 | 2388 ms |
| `runtime-resources.cjs` | 68/68 | 8023 ms |
| `thinking-dots.cjs` | 90/90 | 790 ms |
| `runtime-finish-ui.cjs` | 49/49 | 784 ms |
| `ui2-runtime-display.cjs` | 83/83 | 1352 ms |
| `session-ux-phase3.cjs` | 212/212，failed 0 | 1222 ms |
| `review-regressions.cjs` | 32/32 scenarios，failed 0、skipped 0 | 2468 ms |
| `conversation-flow.cjs` | 23/23 tests，fail/cancelled/skipped 均 0 | 2188 ms |
| `file-links-runtime.cjs` | 8 checks passed | 639 ms |

其余计数型套件无新增 skip 路径；九套均退出 `0`。没有删既有断言，原
runtime-conversation `123` 增至 `132`：七条实际 Send 冷恢复边界、一条权威 ready 后
清旧摘要、一条显式返回 Runtime 后正确 focus。普通动作经生产侧栏菜单，普通历史自动
读取；未恢复旧管理栏、未虚造 channel、未直接调用 API 冒充 UI。思考动画原有 CSS、
时序、phase、reduced-motion 断言保留；以 finally 清理测试资源而非延长超时。
这些仍是 jsdom/离线证明，不是像素验收。

### Artifact 旧失败的本轮预检

主线程实际执行 `npm run test:html-artifacts`，退出 `0`。其中维护套件
`35/35 scenarios、274 assertions、skip 0`，锁套件 `42/42 scenarios、327 assertions、skip 0`；
原 store 为 `135/135 scenarios、542 assertions、skip 3`，skip 单列，不计入分子分母。
本轮该 alias 未复现旧 `storage_busy` / `storage_release_failed` 失败；没有改 Artifact
实现，也没有由此宣称定位或修复了旧集成失败根因。完整 canonical 仍须独立完成。

### 独立审查发现与后续修复（未整体关闭）

- 前端首轮完整复审：Blocker 0、Important 4，结论**不通过**。分别为跨项目历史归档/删除
  仍走 Classic cwd、分支树误读/操作 Classic、项目设置误读写 Classic，以及自动历史失败
  被永久缓存。前三项正按捕获目标与可信 workspace scope 修复，尚待最终集成与独立复审。
- 自动历史缓存缺陷已有正式首红：新增回归在“服务恢复后显式重新选择同一会话会只读
  重试”失败。修复后 `node tests/runtime-conversation.cjs` 在主线程最新源码上实测
  `143/143`（原 132 项全保留，后续回归补至 143），并复跑 `thinking-dots.cjs` `90/90`、
  `runtime-finish-ui.cjs` `49/49`。
  失败只允许新一次明确选择重试，后台重画不自动循环，不补发 resume/prompt，草稿保留。
  独立复审尚未关闭此项。相邻历史回归还复现了显式搜索成功后返回会话行被自动读取
  抹掉旧位置，现成功的显式 dormant 历史也复用同一可信缓存；原搜索定位断言全部保留。
- 原生历史冷恢复新增离线首红：仅标题确认造成 revision 更新时，旧 cut 被正确拒绝，
  但首次发送前的历史同步不再获取新 cut。现保持全部 commit guard，只在同 record、完整
  owner、cursor、branch、ready/idle、无审批/编辑且仍需原生历史时，允许至多一次新的只读
  cut 获取。覆盖连续 revision 变化无循环、两调用 single-flight，以及 cursor/branch/
  owner/approval/edit/running 变化不重试。`session-ux-p5-runtime-recovery.cjs` 实测 `4/4`，
  fail/skip/cancelled 均 0（原 3 cases 保留、新增 1 case 含 8 种竞态）；
  `session-background-recovery.cjs` `6/6`、store `43/43`、resources `68/68`、
  history/search `43/43`。旧历史测试的 request.resolve 改为等待真实请求开始的微任务，
  未延长计时器、未删断言。真实 Pi 回归与独立审查尚待完成。
- 前端第二轮增量复审：Blocker 0、Important 1，结论**不通过**。发现异步验证期间撤销
  项目登记后，进行中的 scoped 项目设置保存仍会落盘（TEMP 故障注入 6/6：登记删除返回
  200 后保存仍写 `WRITE-AFTER-REMOVAL`，随后读取 409）。按用户决定以较高严重性计为
  Blocker 1，详见下文“B1 修复与重建”；修复后独立定向安全复审已通过。主线程又在最新
  源码上补一条“异步解析期间撤销登记不能授权待执行动作”回归，`ordinary-session-resolver.cjs`
  实测 `21/21`（B1 时 20/20，再增 1 条），同步复核未取代原有 owner/epoch/native 校验。
- 后端第二轮增量复审：Blocker 0、Important 3，结论**不通过**。分别为兼容桥恢复策略
  对空白 `PI_CWD` / 动态注册及 pinned restart 覆盖不全，生产搜索候选项目身份装配不符，
  以及 Windows directory junction 别名导致重复搜索/归档边界失效。
- 启动策略已补动态 `allowSessionRestore`，在每次实际启动时重新判定登记状态和 cwd；
  策略异常保持 fresh，未登记显式 cwd 的 Classic pinned restart 兼容保留。新增测试经历
  两次首红后 `ordinary-session-resolver.cjs` 实测 `17/17`（原 14 项保留、新增 3 项），
  同轮 `ordinary-session-runtime.cjs` `22/22`、旧 `project-config.cjs` `115/115`。
  后端第三轮独立增量复审仍在进行。搜索 R2/R3 修复已由实现者冻结：生产装配共用
  `createRuntimeSearchCandidates` 分别查询普通项目与 worktree，互不吞错并按 conversation
  去重；junction 别名按 realpath 配合同一物理文件证明，仍保留受信读取与 scanner 的稳定
  ID、归档状态、搜索权限。主线程实测 `session-search.cjs` `127/127`，`skipped=1` 为原有
  Windows symlink 分支保留；`server.js` 候选装配改为惰性 `getOrdinarySessions`，修复了
  真实后端启动的 `ordinarySessions` 初始化顺序错误（纯 TEMP 无项目启动可复现），
  `dev-server.cjs` `43/43`。
- 同一工作区资格解析还复现了：列表前方任一无关离线项目 ENOENT 会阻断有效目标的
  `withWorkspace`，包括新 scoped settings。现不可用候选不参与授权，目标仍须 id/epoch
  精确匹配；未知目标与旧 epoch 继续拒绝。新增正式首红后 resolver `18/18`、ordinary
  runtime `22/22`，原 17 项保留、新增 1 项。未对离线目标授予写入权限。
- 三套新增 scoped mutations / tree / project config 回归，以及真实 Electron 驱动的
  `--check-driver` / `--check-safety` 已接入原 `test:session-concurrency`。此处仅记录 canonical
  注册完成，不表示这些正在修改的套件或该 alias 已在新状态整体通过。真实 Pi/Electron
  运行不进入默认测试依赖。

### 实际 Electron/Pi：正常沙箱首发已运行，原生历史首发仍待验证

早期正常/显式 no-sandbox 启动在 observer 前退出，原因是驱动拿 packaged Electron 按开发
入口启动；这些首次失败保留，不冒称产品回归或 STATUS_BREAKPOINT。改用既有同版本完整
开发 Electron 的 TEMP 副本后，正常 sandbox 首个新会话 preflight 实测 `7/7`、退出 `0`：
真实 Pi `1.7.0`、生产 main/backend/preload/renderer，loopback 模型协议 fixture，无外部推理。
证据位于 `C:/Users/21022/AppData/Local/Temp/pi-unified-runtime-K1SaV8/evidence/`；主线程
已实际查看 `preflight-production-entry.png`，不是空白窗口，不存在旧中央管理栏。

随后用上游公开 SessionManager 在 TEMP 创建真实 schema 原生历史，自动只读打开成功且
普通 writer 数为 0；首次发送则等待历史同步超时。该次 preflight 为 `7/8`、
`completed=false`，证据位于 `C:/Users/21022/AppData/Local/Temp/pi-unified-runtime-aBDHLF/evidence/`。
observer 清理退出码为 0 **不等于**验收成功：report.failed 为 1。当前捕获到恢复 owner 与
原 native session 一致，但 `needsNativeHistory` 未解除。结构诊断发现驱动的 get_state
轮询可能与 hydrate 并行改变 revision，正在移除该额外轮询作控制试验；不能据此直接
断言产品根因，亦不得降低历史同步 guard 或用额外 prompt 掩盖失败。

上述 btem3H 构建是**中间检查点**：后续生产修复已改变源码，不能当作最终产物。待源码
冻结后须全新输出根重建并重验。七会话矩阵、双主子代理、四组实际截图、完整 canonical
与独立复审仍未全部完成。2026-12-02 用户随后明确“npm test不必做”，本次停止等待本地
全量 canonical，仍保留上述定向验证、真实应用复验和重建要求。一次全量启动包装命令在
创建 TEMP 日志目录时因 shell 转义语法错误退出 `1`，重定向未建立，**npm test 本身没有
开始执行**；不重试，也不存在该次 npm 子进程遗留。未调用外部模型；未提交、推送、创建
PR、合并、打 tag 或发布。

## 9. 接手后的回归与实际应用验证（2026-12-02）

当前工作树为 `fix/unified-session-runtime`，基线 `0fe1a2fc4c31900025f3272b46c9e7e71745d5ac`
加未提交协作改动。以下 TEMP 目录名对应本机系统临时目录。完整 `npm test` 按用户要求未运行，
未调用外部模型。

| 证据 | 命令与结果 | 证据位置 |
| --- | --- | --- |
| 多会话离线集成 | `npm run test:session-concurrency` 退出 0。实际进程的集成 48/48，项目归档/删除 70/70（582 断言），分支树 15/15（107 断言），项目设置 14/14（89 断言），各套件无失败或跳过 | 运行记录 |
| 历史、权限与资源 | 12 个定向套件全部退出 0，包括 sessions 101/101、session-search 127/127（原文件 symlink skip 1）、runtime-history-search 43/43、runtime-resources 68/68、native-subagent-routes 21/21（471 断言）、runtime-registry 55/55 | `pi-unified-targeted-Zi4dET/summary.json` 及各套件日志 |
| 源码 Electron 原生历史首发 | Electron 44.4.3、Pi 1.7.0、正常沙箱、loopback 模型协议夹具。9/9、退出 0，进程清理确认且无残留。注册项目的原生历史先只读显示，首次发送复用既有原生会话及唯一 writer | `pi-unified-runtime-00m4CX/evidence/preflight.json` 与 `preflight-production-entry.png`（1320×820 CSS px，DPR 1.5，深色） |

### 新会话发送竞态

七会话实测首轮停在 `stream_started_A`，测试退出 1，loopback 服务收到 0 个模型请求，
草稿保留，进程清理确认且无残留。见 `pi-unified-runtime-5qVyqi/evidence/summary.json`。
进一步使用同一入口短测 5 个新会话，其中 4 个在发送时收到 `stale_runtime`，见
`pi-unified-runtime-DVcgnT/evidence/preflight.json`。Registry 的 bridge ready 可以先于原生 ID
绑定，原 composer 在这段时间已启用发送，完整 owner 刚绑定后会拒绝仍携带空 ID 的请求。

现有活动会话的 composer 等待原生 ID 绑定再启用发送，发送前再次核对完整 owner。复用原草稿，
仍由用户显式发送。新增 3 条断言，首条在修复前失败，修复后 `runtime-conversation` 143/143。
相邻 `thinking-dots` 90/90、`runtime-finish-ui` 49/49。

同一五会话短测重跑，5/5 首次发送均获得 ACK 并收到对应流。随后进程观察返回
`process_identity_unknown`，运行整体退出 1。兜底清理报告已确认已知进程退出，
独立进程列表未见该 TEMP 标记的残留。该轮只记录发送结论，清理资格仍由完整验收判定。
见 `pi-unified-runtime-doAj4G/evidence/` 中的 `preflight.json` 与 `summary.json`。

### 会话关联任务

Smoke 迁移发现普通会话的关联任务窄条缺少入口。现由选中会话提供原生 ID，在其工作目录与
Classic Planner 当前项目一致时复用现有反查。切换会话会清除旧结果，迟到响应不能画到另一项目。
跨项目的 Planner 查询及任务导航仍受原有 Classic 工作区边界约束。
`node tests/session-actions.cjs` 新增装配回归起初未收到查询，修复后 8/8。
既有 Planner 关联套件 `node tests/workflow-relations.cjs` 71 通过、0 失败。

正常沙箱源码 Electron 实测 14/14、退出 0，完成真实点击并定位到 Planner 对应任务。
1320×820 和 700×600 CSS px 均各测深、浅主题，DPR 1.5。宽屏窄条显示双语夹具，
窄窗按现有断点隐藏，四种条件均无横向溢出。见
`pi-unified-runtime-HgA0f5/evidence/preflight.json` 和四张 `planner-relation-*.png`。
前两轮驱动先因 Windows 管道损坏中文期望值、后因读取任务标题输入框的 `textContent` 误报。
最终验证生产 Planner 的目标任务确实获得定位，清理确认且无进程残留。

### 本地重建与独立复审

- 离线重建 `node scripts/build-app.mjs --rebuild --output-root <TEMP>` 退出 0。
  构建前后 668 个生产输入一致，SHA-256 为
  `f312d7e8d139b0a8bd51bb839bf1d19c4b965102a49ef351bda1296dfb9b492d`。
  23/23 个改动的渲染端文件与随包文件逐字节一致，staging 后端与随包后端一致，SHA-256 为
  `40c1fe306a86ce94a9637bcceaa4434002520ac645023be298b3e311abffb5f0`。
  见 `pi-unified-runtime-final-Wn9PGx/build-proof.json` 及 `source-packaged-verification.json`。
- 对该构建的 `node tests/review-packaged.cjs <TEMP>` 退出 0，4/4，覆盖 Electron 随包后端及
  SEA 后端的 DOCX 解析和 9 个相关渲染模块摘要。见 `pi-review-packaged-9XJXA8/`。
- 后端第三轮及前端第二轮独立复审均判定不通过。两者确认同一未解决的安全问题：
  普通会话项目配置保存链路在异步工作区验证完成后，仍需重新证明登记与实际目录身份。
  以较高严重性计为 **Blocker 1**。旧项目恢复与搜索的 R1–R3 修复、归档/删除定向回归
  已由后端复审验证。前端复审后的新会话发送及关联任务增量有定向回归，独立复审尚未完成。
  主线程依收敛规则暂停修补，随后用户明确选择保留功能并授权修复与定向安全复审。

### B1 修复与重建

普通项目的解析器先取得已登记目录身份。异步解析根目录后，在调用工作区动作的同步路径上
重新读取登记，核对物理路径和目录身份派生的 epoch。失去证明时不会调用动作。Scoped
配置仍复核 Registry 的 owner，随后同步读取、合并并原子保存设置。

新增两条 resolver 回归，首红命中权限校验缺失，修复后 resolver 20/20。
普通运行时 22/22、项目设置 scoped 14/14（89 断言）、Classic 配置 115/115、
生产装配 dev-server 43/43、会话搜索 127/127（保留文件 symlink skip 1）。
完整 `test:session-concurrency` 专项复跑退出 0，实际子进程集成仍为 48/48。
专项日志为 `pi-unified-concurrency-bcd70847732f48a09f5f04ff44115e03.log`。

修复后的本地重建目录为 `pi-unified-runtime-final-nO9oJL`，退出 0。构建前后
668 个生产输入 SHA-256 一致，值为
`f3282e83f89cd91623690b4c30a4d0de5108aca18f242fe45c2394a9eb37c214`。
23/23 个修改的 renderer 文件与源码一致，随包后端及 staging SHA-256 为
`6da72a4bab4e642c80f2fb8a4f7e5af4c994d4467f41b60033935056ea2988da`。
该产物的 `review-packaged.cjs` 4/4、退出 0，证据位于 `pi-review-packaged-YYeAxR`。
Pi 星驰 GPT-6.1 Sol `max` 独立定向安全复审通过，B1 关闭，新增 Blocker 0、Important 0。
独立复跑 resolver 20/20、scoped settings 14/14（89 断言）、ordinary runtime 22/22。
Worktree 分流通过静态核对。范围与限制见
[复审项目设置写入前的身份校验](t3-thread://v2/54c2be41-16aa-490a-8cc2-bfd447f6c2a5/thread:delegated-task:command%3Amcp%3A8b59c536-ef95-442d-af84-0af24034e5c0%3Adelegate-task%3A0e6b8163-e054-424d-9068-c6df6d556d45)。

### 项目设置可见目标与打包版

正常沙箱源码 Electron 首次检查发现设置描述用了会话标题。装配测试将项目名称与会话标题
分开构造，两个检查首红。现在打开弹窗时以所选工作目录取得并捕获项目显示名，复用应用
顶栏原有显示规则。定向复跑 14/14、91 断言。真实窗体验收 9/9、退出 0，证明标签为第二
项目，保存写入该临时项目且未写 Classic 项目，仍保留当前普通会话。报告与截图位于
`pi-unified-runtime-8J4Uy2/evidence`。

Pi 独立打包测试对 `nO9oJL` 和 `Wn9PGx` 各 19/19，覆盖直接启动打包 exe、4 个普通
会话的真实 Pi 循环协议夹具、20 次一致性切换与 20 次快速跨项目切换、草稿、Stop 和四组
渲染。两个构建分别获进程清理确认。独立报告为
`pi-unified-packaged-independent-20261202-1602/REPORT.md`。运行使用 CDP 和主进程观察，
生产文件未改，网络隔离未作为该运行的通过结论。

包含项目显示名修复的构建为 `pi-unified-runtime-final-KpSuR6`，重建退出 0。
668 个生产输入 SHA-256 为 `1d34db1889cb5d28b17db1650cbea1c54b429395b3bd3ee28f2da3a89644bfa6`，
25/25 个变更的渲染文件与源码一致，随包后端摘要与 `nO9oJL` 相同。
`review-packaged.cjs` 对该构建 4/4，证据位于 `pi-review-packaged-Mz7Wr5`。

### 星驰真实模型长时并行

用户另行授权星驰真实模型实测，要求至少 5 个普通会话并行超过 10 分钟。该授权用于
本节专项。实际配置为 `magpie/xingchiapi/gpt-6.1-sol`，运行时回读档位为 `max`。
模型凭据仅由子进程环境提供，所有可写路径为 TEMP。正式打包 main、前端和后端按原字节
运行，TEMP 副本通过观察入口驱动可信点击。

首轮 5 个普通任务启动，只有 4 个在窗口内取得首个真实回复并进入检查点。有一轮构造
普通会话时误把启动期休眠记录当作新会话，未发出真模型请求。保留两轮失败与清理证据。
使用 `KpSuR6` 的一次完整长测 9/9、退出 0。候选 7 个会话，6 个进入计时并完成。
6 个任务的连续重叠为 679,815 ms，原生 JSONL 首末模型消息交集为 661,927 ms。
每会话 10 条真实星驰回复、9 个成功检查点及匹配的独立最终输出。共 60 条模型回复、
54 个检查点，已核对实际模型 ID、正输出用量及检查点顺序。38 个已观测进程无残留。
证据见 `pi-parallel-live-7ZQWde/evidence/summary.json`、
`exercise.json` 和 `sustained-native-verification.json`。计时包含原生工具等待与多轮
真实推理，单个模型 HTTP 流未被用作连续时长判据。

这轮进行时 Smoke 迁移确认一个键盘焦点回归，选中普通历史后重画移除原按钮，焦点落到
页面主体。现仅在原焦点按钮被移除且没有其他焦点承接时，将焦点移到所选会话输入框。
含该修改的产物 `pi-unified-runtime-final-guf69A` 离线重建退出 0。构建前后 668 个生产输入
SHA-256 相同，均为 `76b508fe4e4ec7b6f8cd11a38e4b7808d6a19d8db376cbf05aac87137a34ee14`。
25/25 个变更渲染文件与源码一致，后端摘要仍为 `6da72a4bab4e642c80f2fb8a4f7e5af4c994d4467f41b60033935056ea2988da`。
在最终 Windows 产物上另跑同一星驰长测，证据目录 `pi-parallel-live-OoSw2A/evidence`。

### 正常沙箱全流程与冷恢复复跑

2026-12-02 复跑 `node tests/unified-session-runtime-electron.cjs`（正常 sandbox、
loopback 模型协议夹具，TEMP 世界 `pi-unified-runtime-4zxavx`），两阶段均退出 0：
练习 40/40、恢复 11/11，合计 51/51；21 个模型夹具请求、598 个 SSE 事件；
16/16 次侧栏切换一致；停止/重启/关闭、真实 native write+read、双父原生子代理、
四组布局矩阵全部通过。两阶段进程清理 confirmed、residual=0。
共 6 张截图：1320×820 与 700×600（dpr 1.5）明暗各两张、双父原生子代理一张、
重启后历史与实时回合一张；逐张查看确认无横向溢出、菜单在视口内、长标题省略、
草稿、子代理行与恢复后的历史/发送结果均正确。证据位于
`pi-unified-runtime-4zxavx/evidence`。

该轮之前的 `OcRwDu` 练习阶段为 40/40，恢复阶段停在 `production_app_ready` 60 秒
超时（3/4）。核对结论：运行器为每个阶段重新分配随机端口，而 localStorage 按
origin（含端口）隔离，重启阶段读不到上一阶段的已选会话和草稿；不是产品缺陷。
使用同一 TEMP profile 与同一端口定向复现后，启动即恢复 `view=runtime`、选中目标
会话、composer 可见且草稿存在。修复只改测试驱动：多阶段运行复用同一个空闲端口。
失败证据保留在 `pi-unified-runtime-OcRwDu/evidence/recovery.json`。失败帧停留在
Classic 时另见原生子代理面板的一次读取失败提示；该面板不在普通会话路径内，本轮
未修改，未据此下产品结论。

构建新鲜度：按 `xVjHhO` 的 668 个生产输入重算，
`cf72a4e0a337b80f75b53f74a56e4886df0934dff6c66608b28bfa1884a59df7` 与
`build-proof.json` 的 after 一致；本轮只改测试与文档，生产源未变，无需重建。

## 10. PR #126 最终整改复核

工作树位于 `fix/unified-session-runtime`，远端起点为
`ad5be3e8874cefb33f31dd300ea59404a336b6d0`。
[PR CI 46856314022](https://github.com/HYJ1817/pi-gui/actions/runs/46856314022)
第 1 次运行以 PR 合成提交 `6a53477f339b3f8e7cfc7e95f746737049254a1e`
执行，core、ui、faults 和 CI gate 均失败。下述改动在本地工作树。

其中 smoke 单次失败「P7. 打开成功后收起弹层」已闭环定位：**夹具前提混合，
非产品回归**。统一运行时的作用域合同生效后，P7 段第 1 步点选普通会话会让
Planner 按合同捕获会话作用域，第 4 步「打开会话」因此走 preview（只读历史）
路径——而 3-5 段断言的前提是 Classic 上下文。修复（`2f9dfaec`）：第 3 段前
插入 `showChat`（归属作用域的唯一解除点，模拟用户回到 Classic），结尾窄条
清空断言前补 `renderProjects`（真实世界「换项目/列表变化」必然伴随重画，
只改数据不重画是模拟不可能状态）。本地连续 4 次 full smoke 1341/1341 通过
（含修复前可复现的 1340/1341 对照）。

### 功能与调用链

| 功能 | 普通会话入口与归属 | 验证范围与剩余问题 |
| --- | --- | --- |
| 新建、打开、关闭、停止、恢复、重启 | `public/session-selection.js` 捕获导航意图，`server/ordinary-sessions.js` 证明登记项目与文件，Registry 持有运行生命周期 | 定向生命周期及 Windows 协议夹具。应用重启按原生身份恢复，首次发送再接管 writer |
| 历史、搜索、标题 | `runtimeStore`、历史 API 和 scoped 搜索使用 conversation、workspace、native ID。手动和 AI 标题服务各自回读目标 | 源码和已有定向测试。付费 AI 标题生成本轮未实测 |
| 归档、删除 | 项目列表和其它项目展开列表复用现有菜单、登记项目 mutation API 和后台 writer 保护 | `session-scoped-mutations`。过期菜单响应不会刷新新项目，删除走回收站 |
| 分叉、复制、历史编辑 | 原分支树发起 scoped branch，历史编辑事务仍走 Runtime edit API | 复制和首节点分叉在真实 Pi 上通过。源会话的 Pi 实例会在原 native ID 下重建。首节点无历史时沿用原生新 UUID 启动 |
| 模型、思考、用量 | 普通会话无已保存的模型选择、也未显式指定模型或供应商时，ready 前调用目标 Pi RPC 应用项目默认模型。恢复采用会话已保存的选择。侧栏与统计面板读取所选 owner | 两个项目的实际模型与思考偏好读回，逐会话自动备用的证据见 §12–13 |
| 附件、引用与预览 | `runtime-conversation` 捕获上传身份，`server/uploads.js` 持久保存附件归属并授权恢复及读取 | 附件冷恢复与原生图片发送见 §13。已发送历史中的引用沿用原文件路径 |
| 浏览器、终端和开发进程 | `runtime-secondary`、Runtime 浏览器网关和 Electron scoped host，资源由 workspace 或 owner 持有 | 源码和既有隔离验证。完整打包长时交互矩阵待验证 |
| 审批、MCP、Skill、扩展 | 普通 Runtime 审批事件带完整 owner。Skills 页面以所选登记项目为初始目标。Pi 按目标 cwd 加载能力 | MCP 管理页面仍调用 Classic 项目切换和 CLI 管理，扩展管理的项目级状态仍需复核 |
| 原生子代理及续聊 | Registry 和原生任务 ledger 按父 conversation 及 task ID 定位 | 两个普通父会话并行子代理、仅取消目标已实测。子代理续聊待完整打包交互复跑 |
| Planner、Git、Worktree | Planner 捕获 conversation，由 Registry 解析 project/workspace。Git、Files、Terminal 使用现有 secondary scope | 独立项目的查询、创建与误投拒绝。Planner 同根执行仍保留既有写入协调边界，跨项目执行和任务导航全矩阵待验证 |
| 快捷键、菜单、重连与重启 | 快捷键、命令面板、侧栏、右键菜单共用正常入口。选择 token 拒绝过期切换，冷恢复依据 Registry 和 native 文件 | 16 次可信切换、四组菜单与布局。Registry 有单会话异常退出验证，完整应用重连和长期监听变化待验证 |

### 分叉身份与兼容边界

本机 Pi 的 `rpc-mode.js` 中 `clone` 委托给当前 leaf 的
`fork(..., { position: "at" })`。`agent-session-runtime.js` 会替换执行
该操作的 Pi session。分支已有对话时，`session-manager.js` 会落盘。
Registry 锁住源归属，回读新 native ID、检查会话文件并确认原 writer 退役，
再分别登记新历史和恢复原实例。发起时的导航意图允许成功时打开新分支，
并让随后选择的会话保留焦点。

已核对 T3 Code `ccc1feb15572c422fbdce26ba6077b91459cfd47` 的
`packages/provider-pi/src/server/adapter.ts:2909`，跨 cwd 分支使用隔离
Pi 连接，再核对衍生文件与连接释放。PI-Desktop 0.23.0 安装 sidecar
字符偏移 `224051` 和 `355335` 分别展示显式 host session ID
的扩展调用，以及按目标 ID 执行的 native fork。

Classic 命令与历史展示兼容层继续服务旧入口、旧数据和显式切换旧工作区。
它持有独立的 legacy owner 与 Stop 屏障。普通分叉专用路由验证完整 owner
和命令形状，拒绝旧 owner、任意 RPC 和前端传入路径。Planner 历史沿用
受控任务会话索引，按明确归属的项目读取。


## 11. 独立复审闭环（WorkBuddy deepseek-v4.1-flash）

两轮独立复审（功能 + 安全/故障注入，均为只读、离线、TEMP 夹具）之后的处置记录。
复审原文保存在 T3 委派线程，不复述；此处只登记结论、修复位置与证据。

### 已修复并回归

| 编号 | 问题 | 修复位置 | 回归 |
| --- | --- | --- | --- |
| 功能 I1 / 安全 I-1 | 分叉收尾 `retire` 失败把 `live.branching` 永久钉死，租约不可释放 | `server/runtime-registry.js` `branch()`：retire 失败时释放标记后原样抛出 | `tests/ordinary-session-runtime.cjs` 第 23 条（故障注入：cleanup 失败后 close/restart 可完成清理、租约释放、同工作区可再开） |
| 安全 I-2 | `unflushedBranch` 持久字段使整份 manifest 对旧版本非法 | 同文件：标记移出 manifest，改用 `branch-pending/<conversationId>` side-car；序列化时剥离，落盘身份后随 save 清理 | 同套件第 24 条（manifest 不含该键、side-car 形状受控、重载恢复内存标记、身份落盘后清除） |
| 功能 I2 / I4 | Classic 视图下 Planner/技能/MCP 与「项目设置」入口按上一条普通会话定作用域；徽标与页面不同源 | `public/app.js`：进入 Classic 聊天才解除运行时归属（覆盖页保持作用域），同时复位 `conversationProjectPath`；三处入口统一经 `scopedRuntimeConversation()`（只认 `gitConversationScope`） | `tests/session-actions.cjs` 第 9-10 条（Classic 下 planner 不带 scoped header；runtime 覆盖页保持作用域；返回 Classic 再解除） |
| 安全 I-3 | Planner 执行 ↔ 运行时会话的互斥从「任意存活」收窄到「路径包含」，同库 worktree 无协调 | `lib/git-common.js`（新增同步协调键探测，键未知按保守重叠）；`server/runtime-registry.js` 启动捕获 `gitCommon`，`inUseOverlapping` 增加同库判定 | `tests/runtime-registry.cjs` 第 56-59 条（同库 worktree 重叠、非 Git 不重叠、未知键保守、关闭解除）；`tests/native-subagent-coordination.cjs` 静态断言同步更新 |
| 安全 N-1 | 只读任务历史页把路径当项目名 | `server/planner/index.js` + `server.js`：scoped 历史携带登记项目名 | `tests/planner.cjs` 124/124 |
| 安全 N-2 | 「思考档位下次启动生效」文案与行为不符 | `public/project-config.js`：改为「仅首次启动套用，之后以会话内记录为准」 | ux-state 15/15 |
| 安全 I-4 | branch/unflushed 无离线回归 | 见上两条新回归 | 同上 |
| 功能 I3 | `tests/ux-state.cjs` 红 | 夹具补齐 `open-session` 的 requestId 形态与 project 查询串 | ux-state 15/15 |

### 分叉真实 Pi 证据（补充 I-5）

`%TEMP%\pi-unified-runtime-8bbrK6\evidence\exercise.json`：44 条检查中含 4 条
克隆/分叉断言（克隆 native 独立、源与克隆 owner 独立且对端继续流式、首节点分叉
在落盘前已有独立 native、首条 prompt 保持 native 身份且排除所选旧轮），均已在真实
Pi 上执行。同轮 43/44，失败点在之后的 `native-image-attachment`（condition_timeout），
与分叉无关。完整打包矩阵仍以最终验收为准。

### 回滚说明更新

`unflushedBranch` 不再进入 manifest（序列化剥离 + side-car）。回退到本 PR 之前的
版本不需要清理或迁移 `conversations.json`；残留的 `branch-pending/` 目录被旧版本
自然忽略。原生 JSONL、用户项目文件与回收站内容不受影响。

### 复审保留的待验证/残余项

- MCP/Skills workspace scope（`mcp-market.js`/`mcp-settings.js`/`server/skills.js`）在第二轮
  复审范围之外，最终冻结后需要独立复审复核。
- 真实 Pi 的复制和分叉结果见本节专项记录，包含首节点落盘前身份及首轮发送。该轮图片步骤的失败单列。
- 跨项目/跨 worktree 并发写入的真实故障注入未做（协调键语义已离线回归）。

## 12. 最终整改（P0/P1/P2）

用户验收提出的四项整改及处置。提交按回滚边界拆分：`a78cba59`（P0/P2）、
`1a5fccb7`（P1 故障转移）。

### P0：历史附件超时与托盘就绪验证

现象：`native-image-attachment` 在部分运行中 condition_timeout（43/44），但
分叉/复制相关断言全部通过。定位结论：**产品功能正确，成本真实**。失败运行与
通过运行中 `.uploads` 均落盘成功；trace 证据显示服务端写入在失败运行中于
drop 后约 4.5s 完成（总预算 10s 边缘抖动），而插桩通过的复现运行总耗时 596ms。
成本来源：上传会话守卫 `withWorkspace` 此前为**每个已注册项目**做 git 工作区
解析（每项目两次 rev-parse），注册项目多时单次上传守卫链达秒级。

处置（两路）：
- 产品优化：`server/ordinary-sessions.js` 的 `withWorkspace` 先用免 git 的
  目录身份预筛，只有命中的项目才付 git 解析成本；epoch 与 stale 语义不变。
  回归：ordinary-session-runtime 24/24、session-scoped-mutations 70/70、
  session-change-startup 11/11、runtime-http 17/17。
- 驱动证据化：观察者的附件步骤预算放宽到 20s（不断言速度），并新增
  `uploadTrace`（/api/upload 时序与结果码，不含文件名/内容）与每秒托盘
  DOM 采样，速度本身由证据呈现而不是被阈值隐藏。

复现验证：修复后定向复跑 49/49，`uploadTrace` 单条 596ms，托盘 1s 内就绪。

### P2：早期附件草稿重启恢复（历史记录）

本阶段首次让已上传附件进入冷恢复。下列机制与测试数字对应 `a78cba59`，当前行为见 §13。

- 服务端新增 `POST /api/upload/rehydrate`：按 serverId 在**与上传完全相同的
  会话守卫**授权下重取正文/图片字节；逐条降级（服务端文件被清理的条目
  `upload_unavailable`），不整批失败；serverId 正则约束在 `.uploads` 内，
  图片按扩展名白名单回 MIME 并以 dataUrl 内联（≤8 MiB）。
- 客户端 `public/runtime-attachment-draft.js`：只持久化元数据
  （serverId/name/size/mimeType/kind —— 不记正文、dataUrl、路径），key 复用
  文本草稿的稳定 locator；每次列表变化即写，空列表清除持久副本（发送成功
  路径同步清理，重启后不会把已发出的附件摆回托盘）。
- 恢复纪律与文本草稿一致：每个 (会话, locator) 只尝试一次；尝试期间用户动过
  列表（revision 变化）整体放弃；网络层失败不烧机会但只在重新进入会话时
  重试（不逐 draw 锤击）；409 stale_workspace 等服务端明确拒绝按正常失败
  降级并如实提示。
- 顺带修复：`loadHistory` 成功路径此前无条件清空 `view.notice`，会吃掉同时
  异步完成的附件恢复降级提示 —— 现在只清历史读取自己的提示集合。

测试：runtime-attachment-draft 24/24（元数据存取/过滤/上限/重建形状）；
attachments 69/69（新增 7 条 rehydrate：图片字节回取、文本抽取、逐条降级、
非法 serverId、stale scope 拒绝、auth 先于解析、目录约束）；
runtime-conversation 154/154（新增 10 条 P2 集成：冷启动恢复、会话守卫头、
部分/全部失败降级、无元数据零请求、网络失败重入重试）。

### P1：早期逐会话模型故障转移（历史记录）

之前：`public/fallback.js` 持有全局 active 状态，依赖 S.cwd/S.state/S.streaming
与 Classic 事件 —— 普通会话统一到 Runtime 后自动备用模型实际不可用。现在：

- 新增 `public/runtime-fallback.js`：按 conversationId 分槽的协调器。
  身份判据为 runtime owner 全键比较（backendInstance/projectId/repoId/
  workspaceId/workspaceEpoch/conversationId/runtimeId/runtimeGeneration/
  sessionId），A 的故障转移与 B 的生成互不取消。
- **原样保留 Classic 安全重试条件**：仅 outcome=failed 且
  hasVisibleOutput=false 且 failure.retryable 才切换；
  auth_error/context_overflow/request_incompatible/user_cancelled/unknown
  一律不重试；重试前会话不得处于 running；切换必须由 Pi 读回确认；
  能力不匹配走 capability_mismatch 转移链；链耗尽如实停止。
- 证据链复用服务端按会话的 `generationResult`/`generationRequestId`
  （model-generation 按 session 生成并经 runtime SSE 投影）；`set_model`
  与重发 prompt 携带 `__fallbackOwner`，过期重试在服务端被 guardCommand 拒绝。
- 配置读取走 `/api/project-config/scoped` 会话守卫而非 Classic 项目焦点；
  候选能力证据来自该会话自己的 Pi 读回（runtime-models），不用全局发现列表。
- 发送前装配：装配失败（无配置/未启用/await 期间身份变化）一律回退普通发送，
  用户输入绝不因备用配置问题丢失。状态展示为 composer 内逐会话 details 盒，
  不占 Classic composer。
- Classic 会话（`chat` 视图）的 fallback.js 保持不动 —— 它服务的是 Classic
  单桥，不属于本次整改范围。

测试：runtime-fallback 31/31（arm 前提、证据链、五个否定面重试条件、链耗尽、
能力不匹配、逐会话隔离、owner 变化取消、装配期身份变化放弃、queued 直收）；
model-fallback 75/75（Classic 无回归）；runtime-models 52/52；smoke 1341/1341。

### P1：MCP/扩展管理收敛复核

已确认存在的机制（整改前已就位，本次复核验证）：
`server.js` 的 `handleScopedMcp` + `mcpWorkspace`（AsyncLocalStorage）让
scoped 请求的 cwd/RPC/trust 全部解析到目标会话工作区；unscoped CLI 管理在
有存活 runtime 会话时被拒绝（`liveCount` 守卫）。扩展/能力安装的
`pauseForMaintenance` 只暂停 Classic bridge。

独立复审（WorkBuddy deepseek，只读，复核范围为 server.js scoped 链、
mcp-config/mcp-native/mcp-manager、ALS 并发、扩展安装维护路径）：复核验证
TOCTOU 写（fileFor 与 writeAtomic 之间无 await）、scope 逃逸 fail-closed、
ALS 互不干扰、扩展安装双重门（先 closeAll 后 pause + liveCount 拒绝）均成立；
六项发现逐项处置：

- **F1（阻断，已修复）**：scoped 身份此前能为 login/logout 开口 —— 这两个
  动作不带 `-l`，写的是所有 pi 进程共享的 agent 目录 `mcp-auth.json`（非原子写），
  运行中会话的 token 刷新可能被覆盖。现在只要有独立会话存活，login/logout 在
  spawn 之前拒绝；带 `-l` 的项目级 add/remove 不受影响（收窄按作用面精确分层）。
  回归证据：mcp-scoped-runtime 31/31 中的实测链 —— live 会话期间 scoped
  login/logout 在 spawn 前被拒（零 argv 痕迹）、带 `-l` 的 remove 放行、
  会话关闭后 logout 重新放行。
- **F2（阻断，已闭环）**：整条 scoped MCP 链在 tests/ 下零命中。新增
  `tests/mcp-scoped-runtime.cjs`（31/31，已加入 test:mcp 链）：真实 server.js +
  隔离假 pi 包驱动真实 Runtime 会话，覆盖畸形头 fail-closed、未注册项目、
  未知会话、写读落点、跨项目隔离、并发 ALS 不串台、无头写入拒绝、F1 收窄回归。
  **套件实测暴露并驱动修复了一个真缺陷**：畸形编码头（`%%%not-json`）的
  URIError 会漏进 F6 的 500 分支误报服务器故障 —— 已归并为 invalid_scope（409）。
- **F3（已修复）**：归属作用域还在但 store 里会话已消失时，MCP 管理页不再
  静默退回 Classic 项目；明确提示并拒绝打开。
- **F4（接受为文档约束）**：worktree 项目级 MCP 写落在 GUI 数据目录是既有
  设计（项目 mcp.json 由 cwd 决定），不改行为。
- **F5（已修复）**：projectGate 是写路径唯一 await，epoch 恰在此期间失效时
  TypeError 曾被折成误导性 write-failed —— 四个写入口如实报告 stale-workspace。
- **F6（已修复）**：scoped 链 catch 分流：作用域失败 409 workspace-stale，
  真内部异常 500 mcp_internal_error。

回归证据：mcp-config 44/44、mcp-manager 24/24、mcp-market 与 mcp-market-network、
mcp-import、mcp-management-ui 41/41、mcp-native 203/203（Pi 契约基线 1.0.0）、
mcp-scoped-runtime 31/31 —— test:mcp 链整链 exit 0。

「正在执行任务时管理其他项目的 MCP 配置是否影响后台会话」的复核结论：
scoped 写只落目标项目的 `.pi/mcp.json`，pi 只在启动时读它 —— 存活会话不受影响；
login/logout 是唯一的共享凭据写面，已被 F1 守卫在 spawn 前拦截。

### 真实模型验收

`node tests/unified-session-runtime-electron.cjs --packaged --real-model --soak`：
**进行中，证据待登记**。产物新鲜度：重建后 548 个生产输入与打包内容字节一致。

首轮（12/14）暴露的渲染进程连环崩溃已定位修复，机制四环闭合：

- **现象**：浸泡约 4.5 分钟后渲染进程爆发 750 次完全相同的
  `HierarchyRequestError`（栈顶 `conversation-work-log.js:28` 的
  `moveBefore`，经 `removeRows` ← activity disclosure 在 turn 完成时自动关闭）。
  首次抛错中断执行视图挂载，之后每轮重画都炸 —— composer 死亡、续写全部
  超时、并行度崩塌。
- **机制**：`moveBefore` 是单棵树内的状态保持原子移动，跨游离树移动只有
  `insertBefore` 合法。统一运行时下块节点与执行视图常在同一轮
  renderTimeline 首次创建：双方都在 detached 状态却分属不同游离树，旧守卫
  `node.isConnected === parent.isConnected`（false===false）形同虚设。
  jsdom 没有 `moveBefore`，全套件天然看不见；Classic 路径节点先挂载进文档
  再被搬运，几乎不踩中。真实 Chromium 探测确认**同根是合法性的充要条件**
  （8 格连接×同根矩阵）。合成复现产出与生产完全一致的错误栈（含三步
  steer 迁移序列），未修复代码对照必炸。
- **修复**：`moveBefore` 仅在 `getRootNode()` 相等时使用；`createLog.release()`
  同款错误守卫一并修正。另加取证绊线：宿主排序真喂入祖先环时跳过该次非法
  移动并记录结构身份（无文本内容），单点缺陷不再拖垮渲染进程。
- **回归**：`tests/execution-view-dom-ordering.cjs`（真实 Chromium fuzz：
  native 合法性矩阵 + 最小复现序列 + 阳性对照绊线 + matrix/edges/random
  约 2500+ 次 update 的结构不变量），修复后零错误。
- **第二轮验收**：浸泡十分钟零渲染错误、零取证触发，并行创建与七次跨项目
  切换全部通过；死于浸泡并行度断言 —— 根因是工作负载错位：6000 词手册
  诱导模型一次性 Write 巨型文件，token 流集中在工具调用内部、文本 chunk
  不增长，7 条会话「运行中」却只测出 1-4 条流式活跃。第三轮改为纯文本流
  工作负载（明确禁止工具落盘），并收紧续写 margin 与 focus 重试。

- **第三轮验收**（纯文本流工作负载）：并行创建、切换一致性、零渲染错误全部
  通过，大部分窗口 active=5-7；死于并行度断言 —— 两处驱动器测量缺陷：
  完全相同的首轮 prompt 让完成时刻聚簇、多条会话同时进入窗口边界的续写
  间隙（t=499/t=600 同窗口跌破 5）；尾部不足 30 秒的截断窗口被计入全窗口
  断言（测量伪影）。处置：各会话篇幅错开 ±25%（`wordsFor`）、排除窗口不满
  30 秒的尾部样本、续写上限 4→8。
- **第四轮验收**（14/16）：浸泡系列 `[7,7,7,7,7,7,6,4,6,6,6,6,4,1]`，
  零渲染错误、零取证触发、零会话错误、七次跨项目切换一致 —— 崩溃修复在
  真实负载下彻底站住。两处失败均定位于驱动器：
  1. 并行度（t=362/t=590 各 4）：续写保活只在采样窗口边界服务，会话在窗口
     开始后不久结束就静默等到下个边界 —— 窗口内大段无 chunk 是驱动器服务
     节奏的产物。处置：续写改为 8 秒连续服务节奏（`service()` 内嵌于休眠
     切片），margin 截止移除（尾部断粮对矩阵阶段本无价值，reprime 会把
     每条会话重新推回流式）。窗口内 chunk 增长的测量语义不变。
  2. `type-insert-text` span 的 check_failed：失败时选中会话竟是被停掉的
     A、托盘无影无踪 —— 现有证据无法区分「选中漂移/托盘消失/文件名断言
     形状」三种机制。处置：附件阶段在 type/drop/upload 三时点记录选中、
     托盘 HTML 与草稿长度，并加 3 秒选择粘滞探测 —— 再现时必须能直接回答
     「选中何时离开 D、托盘里到底有什么」。
- **第五轮验收**（23/26）：**并行度合同全部达成** —— 10 分钟浸泡 14 个
  全窗口样本**全部 active=7**（无一跌破 5），零渲染错误、零取证触发、
  零会话 error、七次跨项目切换一致、侧栏无重复行、内存增长 118MB
  （上限 1GiB）、7 会话累计 26,790 个 message_update chunk / 900KB JSONL。
  8 秒连续服务节奏完全消除了续写间隙伪影。三处失败全在此前从未执行到
  的隔离矩阵段（各轮都死在更早阶段），逐项定位于驱动器：
  1. 停止后 chunk delta=3（容差 +2）：在途 SSE 排干需要几秒，容差拍脑袋。
     改为排水曲线（idle 后 2s/8s/13s 三点，8 秒后 5 秒窗口零增长才合格）。
  2. peersAdvanced 仅 [G]：浸泡后 service() 停摆，矩阵期间会话按自己节奏
     写完就静默 —— 测的是模型写作耐力而非隔离性。服务改为贯穿矩阵全程，
     frozen 集合排除被断言对象；菜单交互期间暂停服务。
  3. 停止目标自身必须在流：reprime 后等待全员 running 才冻结 A。
  处置提交 `a0cfedd2`。
- **独立复审**（pi 星驰 6.1 sol max，只读，范围 cd536f7d/c274dc9c/105fe7b7/
  94d4ffcb 四提交）：正确性、取证内容、阳性对照、P7 await 语义逐项核验。
  处置：CONFIRMED null 防护前置 + 取证值截断（`880ebf31`，产品）；
  并发瞬时证据 simultaneous + error 一见即计 + 续写失败预算（`64a74e58`，
  驱动器）；release 覆盖缺口登记为后续事项（release 在验收中被真实世界
  高强度行使 —— 每次焦点切换卸载视图，整轮零渲染错误）；证据语义、
  CI 环境假红、服务递归等其余各项结论为无问题。
- **第六轮验收**（28/30）：浸泡 13 个全窗口样本**全部 active=7**（连续
  第二轮无一跌破 5），零渲染错误、零取证、零会话 error；32,656 chunk /
  1.03MB，内存增长 181MB。**隔离矩阵首次全绿**：停止排水曲线教科书级
  （aStopRef 1403 → drain 1405/1405/1405，在途 2 帧排干后完全平坦 ——
  停止语义与「排干非缺陷」的判定双双验证）；Stop A 对等流在进、B owner
  不变；Restart B 仅轮换 B runtime、保留原生身份、退役 owner 正确
  stale_runtime。唯一失败是 Planner 作用域断言 —— 定位为**驱动器夹具
  逻辑错误**：Planner 按设计是项目级作用域（server/planner handleScoped
  解析 scope.cwd，跨项目 403），负探针误用同项目的 C（C/E/G 同项目一）。
  修正为跨项目 D 负例 + 同项目 C 正对照（`46a47eca`）。
- **第七轮验收**（32/33，产物与最终代码同源 —— 707 文件字节比对零偏差）：
  浸泡 13 窗口连续第三轮**全部 active=7**，新增 simultaneous 瞬时并发断言
  通过；零渲染错误、零取证、零会话 error。隔离矩阵连续第二轮全绿，
  排水曲线完全平坦（1344→1344×3，零在途）。**Planner 项目级作用域双向
  验证通过**（跨项目 403 + 同项目可读）。唯一失败 condition_timeout
  （sidebar_row）：planner-scoped-ui 后 Planner 覆盖面从未关闭，它覆盖
  整个应用表面含侧栏行 —— focus(D) 永远等不到行可见。驱动器修复
  （`38e5ab6a`）：断言后点击「返回应用」回到会话。同机制回头解释了
  第四轮的「选中回跳 A」假象：那轮死在 planner requireCheck 本身
  （post-matrix-state 阶段标未更新），**不存在选择漂移的产品缺陷**。
- **第八轮验收：46/46 全绿，EXIT 0 —— 真实模型验收门正式关闭。**
  打包产物与推送 HEAD 同源（`880ebf31` 后重建，707 文件字节比对零偏差），
  Windows 生产沙箱、Devin SWE 2.1 真实模型、七会话并行。
  - **浸泡（32/32）**：13 个全窗口样本全部 active=7（连续第四轮），
    simultaneous 瞬时并发系列 [7,7,7,6,7,6,7,7,7,6,7,7,6] 全部 ≥5 ——
    「至少五会话并行十分钟以上」从窗口语义到瞬时语义双证。零渲染错误、
    零取证触发、零会话 error、侧栏无重复行、内存增长 133MB（1GiB 内）、
    内存曲线平稳。8,262 chunk / 953KB。
  - **隔离矩阵**：停止排水曲线 1044→1046/1046/1046（在途 2 帧后完全平坦）；
    Stop A 对等流在进、B owner 不变；Restart B 仅轮换 B runtime 保留原生
    身份、退役 owner 正确 stale_runtime；Planner 项目级作用域双向通过；
    post-matrix 5 条对等仍在流。
  - **附件与恢复（14/14，P2 端到端证据首次全绿）**：浸泡中真实图片拖入
    会话 D 托盘上传成功（选择漂移诊断全程无漂移）；应用真实冷重启后 —
    会话按原生身份休眠恢复且不自动启动 writer、模型手册历史完整渲染、
    **逐会话草稿 `RECOVERY_DRAFT_独立恢复` 原样存活**、**已上传附件按
    serverId 从服务端 rehydrate 回托盘**、无降级提示；移除附件后首轮
    发送以**同一原生会话 + 新 runtime 身份**恢复、writer 恰好一个、
    仍是授权真实模型。
  - 选择漂移诊断探针全程记录（after-type/after-drop/after-upload），
    无漂移 —— 第四轮的「回跳」假象正式归档为覆盖面机制误解。

**本轮真实模型证据**覆盖普通会话并行、隔离、渲染稳定性、Planner 作用域、附件托盘和草稿冷恢复。
该轮在重启后移除图片才发送正文，因此恢复图片的原生发送由 §13 继续验证。自动备用和 MCP 的
定向验证见上文各自小节（runtime-fallback 31/31、test:mcp 整链与 scoped 复审）。
证据目录：`%TEMP%\pi-unified-runtime-8vgQyr\evidence`（exercise.json /
recovery.json / 截图，含逐样本 per-session chunk 明细）。

## PR CI 闭环（2026-12-03，`a6288b76` 全绿）

推送 `b9933300` 后的 PR CI（core 组首次越过早前 native-subagent-ui 阻塞点）
暴露两处真实缺陷，均已修复并随 `a6288b76` 验证：

1. **Planner 审阅写入归属重查漏传 cwd（潜伏产品回归）**：`be951559` 把
   `ownedByCurrentProject` 从自解析 cwd 改造为显式参数后，`writeAttemptReview`
   的归属重查未跟着传 —— cwd 落 undefined 恒 false，同项目写审阅也一律
   403。reviews.cjs C17-F35 共 28 条断言成片失败。**这不是测试夹具问题，
   是统一运行时上线后人工审阅（工作流门控）完全写不进去的真实功能缺陷。**
   修复 `a6288b76`（writeAttemptReview 接收并按路由入口的 cwd 重查）；同
   commit 其余签名转换的调用点逐一核对无同类遗漏。reviews.cjs 修复后
   133/133。
2. **终端身份探测冷启动超预算（打包验收 flake，机制级产品可靠性）**：
   `[kill]` 轨迹显示连续两次 spawn 抓取均 query_failed 约 2.5s（探针超时
   被杀），杀门按设计 fail-closed，终端卡 closing。根因是探测成本大头在
   PowerShell 自身冷启动（按机器缓存），干净 runner 上超 2.5s 抓取预算，
   首次输出重试仍在同一冷窗口内。修复 `01680264`：server 与 Electron main
   启动各发一次抛弃式预热（失败静默、每进程一次、不放宽任何判定）。
   本地无法证明冷启动假设（本机缓存常热），CI 冷 runner 是唯一复现环境；
   本轮 Electron build check 全绿与该假设一致，单次通过不构成根除证明，
   失败形状与残余风险已登记于 terminal-p3 设计文档。

**本地预冲刷**：CI 从未执行的 core 组尾部 72 个叶子（reviews.cjs 之后全部，
含 mcp-scoped-runtime / session-runtime / runtime-* / message-edit 系列）
本地按 CI 端口环境串行跑完：**72/72 通过（5.0 分钟）**，无更多潜伏回归。

**该阶段 CI（`a6288b76`）：8/8 全绿** —— Validate complete test plan、
Tests (core/ui/security/native/faults)、Electron build check、CI gate。
这是本分支 canonical 全量证明首次完整执行（此前 core 组从未跑完）。

**验收证据有效性复核**：两个修复均不触碰真实模型验收 46/46 的覆盖路径 ——
预热只影响终端拆卸时序（验收不使用终端面板），Planner 修复只影响人工审阅
**写入**（验收探针为只读作用域验证，双向均通过）。46/46 证据保持有效，
无需重跑。dist-app 产物已按最终 HEAD 重打包（server.cjs 与 build 字节一致，
修复在包内验证通过），供用户验收。

## 13. 最终整改证据（2026-12-03）

本轮从 PR #126 的 `207cd587939f366ed0837f5feabc89c25a045292` 继续。基线
[PR CI 46974720506](https://github.com/HYJ1817/pi-gui/actions/runs/46974720506)
是 `pull_request` 第 1 次运行，8/8 jobs 与 CI gate 通过；它只证明基线，不证明本轮改动。基线完整测试链为
401 canonical leaves。最终行为提交为 `c08b2b718ae3a72ea43bd2ee856786ab45c1eff7`；验收文档提交随后登记。

| 问题 | 根因与本轮修复 | 本轮证据 |
| --- | --- | --- |
| P0 附件归属与 Files/Git Changes 旁路 | `server/uploads.js` 持久保存由 Registry 授权的 `conversationId / workspaceId / workspaceEpoch` 归属，恢复、原始读取和撤销逐条校验；Files 与 Git 路径/祖先/别名检查排除上传存储，同时保留已发送历史引用 | 附件安全增量复审：Blocker 0 / Important 0；实际会话 guard TEMP 探针 22/22，8 个实现/测试文件 `node --check` 8/8。动态 HTTP/文件系统完整套件未由该复审重跑，主线程相关定向套件见下 |
| P1 冷恢复完整性 | 删除八条人为上限；正文与原始图片不进入 localStorage，恢复时按需读取并校验真实图片签名；保留逐项失败状态，不静默丢弃或降级 | `attachments.cjs` 75/75（失败 0、skip 0）；`runtime-attachment-draft.cjs` 27/27；实际打包冷恢复 11/11 条目（9 ready、二进制为 reference），其中 PNG 9,440,223 bytes |
| P1 冷恢复与发送竞态 | `public/runtime-conversation.js` 在异步请求前装载逐项占位，恢复完成前阻止发送；身份、revision、记录实例及 owner 仍匹配时才接纳迟到结果 | `runtime-conversation.cjs` 166/166；真实打包驱动暂停 rehydrate，验证草稿保留、Send disabled、可信 Enter 无法提交，再恢复后发送 |
| P1 自动备用生命周期 | `public/runtime-fallback.js`、`server/model-generation.js`、Runtime 路由/Registry/RPC 按 owner、生成证据及连接状态收口；关闭、Stop、新发送、取消、拒绝、超时/网络故障后不能旧请求复活 | `runtime-fallback.cjs` 69/69、`model-fallback.cjs` 77/77、`runtime-models.cjs` 52/52、`parallel-runtime-integration.cjs` 50/50；独立功能复审 0 发现，另有 TEMP 故障探针 12/12 |
| 新发现：大图响应断开 Pi 通道 | 打包冷恢复第一次通过托盘/身份检查后，Pi 输出包含大图内容的 RPC JSONL；guardian 曾把 stdout/stderr 整块 Base64 放进单帧，超过 1 MiB 即关闭 socket。`runtime-child.cjs` 现按 64 KiB 有界分片、逐流暂停并等待 socket 写回调；子进程退出帧等待在途输出完成 | 故障首红：新加 `large-output` 回显回归在修复前因 guardian 已退出而失败；修复后 `pi-supervisor.cjs` 28/28。独立故障复审 0 发现，边界 fixture 21/21，含双路各 14,000,014 字节摘要、UTF-8 分割、500 ms socket 停顿、停止隔离与退出顺序 |

### 附件归属与兼容

草稿归属绑定 Registry 确认的 conversationId、workspaceId 与 workspaceEpoch，不依赖易变的 runtime generation；暂停、重启和同会话恢复继续有效，工作区身份变化则拒绝。复制与分叉保持 Pi 原生历史语义：已存在于派生历史的内容仍可由历史引用读取，未发送草稿归源会话，派生会话使用自己的上传。撤销删除草稿授权 receipt 但保留原文件，以免破坏既有历史路径引用；GUI 上传/预览入口仍按 receipt 进行授权，原生工具遵循既有文件权限。

旧版本未保存服务端归属的未发送附件，其原文件不会被删除，但仅凭本地 serverId 无法安全证明原会话，因此恢复提示重新添加。已发送消息与 Pi 原生历史不被撤销；既有历史图像在当前 timeline 投影仍可能显示“附件暂不可恢复”占位（本轮不改变历史图像预览功能），这与本次草稿托盘冷恢复无关。失败草稿条目留在托盘。每批恢复控制请求规模，但应用层没有附件总数上限；仍受已有上传大小、传输及模型能力约束。

### 定向测试

本地未运行完整 `npm test`（依用户预先选择，由当前 PR CI 提供完整 canonical 证明）。以下为实际运行数字；基线 401 leaves 不作为本轮通过数：

| 命令/套件 | 结果 |
| --- | --- |
| `tests/smoke.cjs` | 1342/1342 |
| `tests/attachments.cjs` | 75/75，failed 0、skipped 0 |
| `runtime-attachment-draft.cjs` / `runtime-conversation.cjs` | 27/27；166/166 |
| `runtime-fallback.cjs` / `model-fallback.cjs` / `runtime-models.cjs` | 69/69；77/77；52/52 |
| `parallel-runtime-integration.cjs` / `runtime-changes.cjs` | 50/50；75/75 |
| `tests/git.cjs` | 161/161 |
| `file-preview-backend.cjs` | 32 checks / 277 assertions，10,396 ms |
| `server-security.cjs` / `runtime-http.cjs` / `session-runtime.cjs` / `runtime-events.cjs` | 44/44；17/17；10/10；14/14 |
| `thinking-dots.cjs` | 90/90；动画样式、节奏与交互未改 |
| Electron driver `--check-driver` / `--check-safety` | 3/3；6/6 |
| `scripts/run-test-group.mjs --validate` | 测试计划结构验证成功：401 canonical leaves；不是本地运行 401 项 |
| `git diff --check` | 退出码 0 |

功能/故障增量复审范围 `207cd587..6c78f55a`：附件/文件安全复审 Blocker 0、Important 0；恢复/备用复审 Blocker 0、Important 0、Nit 0。安全复审的限制是未重跑完整 HTTP/文件系统套件；动态边界由上述主线程回归和历史测试断言补足。大图 guardian 增量复审范围是 `6c78f55a` 上的两个文件，Blocker 0、Important 0；其独立 TEMP 故障 fixture 21/21。三项复审均不是 PR CI 或用户审批。

### 打包 Electron + 实际 Pi 冷恢复与原生图片发送

命令：`node tests/unified-session-runtime-electron.cjs --packaged --attachment-restart`，退出码 0；实际运行 Windows Electron 44.4.3、Pi 1.7.0、正常 sandbox（`sandbox=true`、`contextIsolation=true`、`nodeIntegration=false`），生产 Pi RPC / Registry / UI。模型端点是隔离的 loopback 协议 fixture，未调用外部模型、未读取用户 auth；因此这是**真实 Pi 原生消息与字节验收**，不是外部模型质量证明。

两段真实应用进程共 **30/30 checks、failed 0**：prepare 13/13，recover 17/17。第一个进程上传 11 项后正常关闭；第二次冷启动将同一个原生 session 发现为 dormant。驱动暂停 `/api/upload/rehydrate`，实际确认保存的正文可见、发送按钮禁用且可信 Enter 不清空草稿；释放后 11 项完整恢复：PNG、PDF、Word、7 个文本文件均 ready，普通二进制为既有 reference 形态。随后不移除图片、不替换附件，直接用生产 Send 在同一原生 session、不同 backend/runtime generation 下发送。

冷恢复 PNG 为 2048×1536、9,440,223 bytes（大于 8 MiB、小于 32 MiB），SHA-256 `df0fb831617ee107fc0d464f2561922abc00a577af542ae1cdfa6495f43e21a3`。Pi 原生 session JSONL 记录恰好一条匹配的 user turn，其中一个 native `ImageContent` 的 MIME、长度与 SHA 完全一致；loopback provider 收到的图像摘要也完全一致，正文/文档 marker 共 10 项；发送成功后恢复草稿清空。进程清理 `residual=0 / unknown=0`。

第一次同样的打包场景实测为 27/28，失败 `cold-attachment-native-send`；初始 1×1 图像对照通过，说明错误不在恢复占位，而在较大 RPC 输出。新增的 TEMP supervisor 回归先在修复前红，随后分帧修复并由打包场景闭环通过。历史 `§12` 的 46/46 在重启后主动移除了图片才发正文，仍只作为当时覆盖面的历史证据；**不把它追认成冷恢复图片发送证明**。

真实窗口 screenshot（1320×820 CSS px、DPR 1.5）已实看：`attachment-before-cold-restart.png`、`attachment-cold-restore-pending.png`、`attachment-cold-restore-ready.png`、`attachment-cold-restore-ready-light.png`、`attachment-cold-native-send.png`，最新产物证据目录 `%TEMP%\pi-unified-runtime-d9W1eK\evidence\`。各次布局测量 `scrollWidth=1320`，暗/浅主题均无横向溢出；未改 CSS 或思考动画。截断提示文案恢复为 PR 基线既有的“仅显示最近输出 / 仅显示最近输出与执行记录”；Runtime 模型选择器样式在 PR 基线中已存在，普通会话统一到 Runtime 后展示其会话级选择器，本轮没有重设计该样式。

### 打包来源一致性

在行为提交 `c08b2b718ae3a72ea43bd2ee856786ab45c1eff7` 后执行 `npm.cmd run build:app -- --rebuild`，退出码 0。构建日志保留 Liberation 字体源许可对应关系未解决的既有法律审查警告；本构建不是签名或发布批准。

修复文件 `extensions/pi-gui-process/runtime-child.cjs` 源码、Electron staging 和 `dist-app/Pi GUI-win32-x64/resources/app/` 三者逐字节一致：3,351 bytes，SHA-256 `8337623df944a86a91d4b8b115927c8470e27c7e3c81910b0ecfff8d61bbb601`。打包 Electron 可执行文件 246,324,736 bytes，SHA-256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`；打包验收的 source/package identity guard 通过。

### 当前状态、风险与回滚

- 当前 PR 分支完整 canonical **待验证**：需将本轮提交推送后由当前 PR CI 对最终 HEAD 执行完整 test chain、打包检查及 gate。基线 CI 不可替代；本地没有运行全量 `npm test`。
- 实际模型、其他操作系统与 Windows 以外 DPI 未在此验收；附件安全复审未单独重跑所有 HTTP/文件系统套件，仍由对应主线程离线测试和 CI 补证。
- 退回旧版会重新引入附件归属绕过及 >1 MiB guardian 输出关闭问题，且旧版不能消费新 receipt；不要把回滚当作无风险数据迁移。用户附件和 Pi session 文件均不由本轮清理。
- 按回滚边界分别撤销行为修复与测试/文档提交，并对退回版本重建 `dist-app`。无新增依赖、无真实项目写入、无合并、tag 或发布；代码最终验收及合并许可仍由用户决定。

## 14. 空会话与状态提示验收（2026-12-03）

点击新建时只建立当前应用内的草稿。切换会话保留各自的输入，通过首次发送准入后保存历史。原有空记录、已发送历史、已存在的原生会话和分支保留。空草稿跳过无父会话的子任务读取。启动事件缺口由受身份、游标和分支保护的只读回读修复，焦点更新改变修订号时最多重新读取一次。超过显示长度的老会话继续显示截断提示。

| 验证 | 实测结果 |
| --- | --- |
| 会话持久化、发送边界 | `ordinary-session-runtime` 34/34，`session-runtime` 12/12，`runtime-registry` 59/59，`runtime-http` 17/17 |
| 前端与恢复 | `runtime-conversation` 170/170，`runtime-store` 51/51，`runtime-nav` 36/36，`runtime-ui` 16/16，`native-subagent-ui` 91/91，P5 恢复 4/4，后台恢复 6/6 |
| 并行和子任务 | `parallel-runtime-integration` 50/50，`npm run test:runtime` 和 `npm run test:native-subagents` 退出 0。新的桌面驱动语法 2/2、安全 15/15 |
| 独立复核 | 发送持久化有独立功能与安全复核，最后的回读增量复审无阻断项。复审发现的长会话反复回读已通过定向回归闭环 |
| 正常沙箱 Electron，隔离 Pi fixture | 源码和最终打包各 20/20，每组 6 张截图。各组验证空草稿、切换、首发、重启及老历史。宽窄窗口与深浅主题均有实渲染证据 |

实际 Windows 用户窗口使用原 exe 路径和 `C:\新建文件夹 (2)` 项目。Computer Use 插件重连后仍报 Windows 原生管道不可用，现场改用 Windows 鼠标和键盘操作实际窗口。连续新建两个草稿后，项目持久记录仍为 14 条，切回草稿 A 恢复输入。默认 OpenCode Go 首次发送已存为第 15 条，原生模型返回额度或限流类生成错误。另开一条草稿用 WorkBuddy 发送，首条消息和 `空会话验收-6392：391` 各出现一次，原生停止原因为 `stop`，没有工具调用，项目持久记录为 16 条。正常重启后，未发送草稿退出列表，两个已发送的验收会话和原有历史仍可读。

最终包在独立目录离线重建。exe 和后端 bundle 的 SHA-256 分别为 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`、`d278522ea33df0f75f03865e2713931483c31477389bfcb95ae4eeba11de8aaf`，与真实 WorkBuddy 测试所用包一致。后续收窄前端自动回读范围，并校验消息数组。换上最终包后再次确认可读 WorkBuddy 结果，空草稿面板干净，项目持久记录仍为 16 条。当前 exe 位于工作树 `dist-app/Pi GUI-win32-x64/`，原包保留在同级 `Pi GUI-win32-x64.before-empty-session/`，最终替换前的中间包保留在同级 `Pi GUI-win32-x64.before-review-delta/`。需回退时先正常退出，再恢复备份目录名。

现场证据位于 `%TEMP%\pi-empty-session-fix-82SDs2`，其中 `actual-final-empty.png` 和 `actual-final-restored.png` 是正常用户窗口截图，`final-artifact-identity.json` 记录字节核对。最终隔离截图与报告分别位于 `%TEMP%\pi-empty-session-58HJUO\evidence` 和 `%TEMP%\pi-empty-session-jYCh6K\evidence`。两次启动空会话截断失败保留在 `%TEMP%\pi-empty-session-JQY6zY\evidence` 和 `%TEMP%\pi-empty-session-YKQSdw\evidence`。

首轮完整 `npm test` 揭示并行 fixture 无原生历史，第 11 条原本应保留的会话已补真实形状的身份，保留 11 条恢复断言。次轮在 Classic P4-D 第 13 条失败，独立复跑同一套件 14/14。用户随后明确说明全量无需运行，最终重跑已主动停止，现场无该次测试的残余进程。日志 `canonical-review-final.log` 和中断退出码供复查，本次没有最终全量通过结论。

## 15. PR #126 模块边界收尾（2026-12-03）

CI Run `47032332934` 在 `tests/modules.cjs` 发现 `server/uploads.js` 直接跨目录导入 `public/attachment-types.js`。先撤回测试中的 public 模块白名单，复现为 `121/122`，唯一失败明确指向 `server/uploads.js → ../public/attachment-types.js`；没有删除、跳过或放宽断言。

修复沿用 `lib/model-capabilities.js → public/model-capabilities.js` 的共享入口模式：新增 `lib/attachment-types.js` 后端入口，重新导出浏览器仍在使用的同一份纯实现；`server/uploads.js` 只导入 lib 入口。MIME 归类和图片签名校验仍只有一份实现。

| 验证 | 实测结果 |
| --- | --- |
| 模块与附件定向 | `modules` 122/122，`attachments` 75/75，`runtime-attachment-draft` 27/27，`runtime-conversation` 170/170 |
| Electron 打包 | `npm run build:app -- --rebuild` 退出 0；重建后 `app-check` 27/27 |
| 单文件 EXE | 同次重建生成 `build/Pi GUI.exe`；`exe-check` 57/57，确认后端模块与图片识别可加载 |

最终重建后的 Electron 入口 SHA-256 为 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`，Electron 与 SEA 的 `server.cjs` 同为 4,373,224 字节、SHA-256 `d278522ea33df0f75f03865e2713931483c31477389bfcb95ae4eeba11de8aaf`；单文件入口为 142,983,680 字节、SHA-256 `933d262b8ba5f1a3e529ec495f7f5ccdaaed75693f5e17c2834837463307751f`。按用户要求未在本地运行完整 `npm test`，也未重复真实模型压力测试；canonical 完整证明以最终推送后的 exact-head CI 为准。

首次推送后的 CI Run `47133632183` 继续暴露了具体 UI 回归：`ui2-runtime-display.cjs` 第 316 条仍要求思考能力未知时在可见状态区写明原因，但统一模型芯片临时删掉了 `availability.detail`。本地先复现同一断言失败，恢复可见说明后 `ui2-runtime-display` 83/83；思考是否可用、禁用逻辑和动画均未改变。
