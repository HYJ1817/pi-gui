# 测试分层与 CI

本文是测试执行政策与证据有效范围的权威说明。开发硬约束与授权见
[AGENTS.md](../AGENTS.md)，审查与合并门槛见 [REVIEW.md](../REVIEW.md)，
正式发布步骤只见 [releasing.md](releasing.md)。下方阶段记录中的数字以当时提交和环境为限。

## 测试执行政策

**完整 canonical 的唯一来源是 `package.json` 的 `test` 链及 npm 前后置生命周期，包含递归展开的 alias。**
本地 `npm test` 串行执行；CI 从同一来源生成隔离分组。定向测试是开发反馈，不能代替约定的完整证明。

| 时机 | 执行要求 |
| --- | --- |
| 开发前 | 核对基线 SHA、完整 CI 的 run、event、attempt 与 gate，运行必要的本地定向基线。有可信覆盖时复用。缺少完整证明、测试链或环境的实质差异影响结论时，补完整基线。高风险另做相关安全与故障基线 |
| 开发循环 | 运行新增功能、缺陷回归、受影响模块与相邻边界的定向测试；不要求每次小修改重跑完整 `npm test` |
| 功能稳定后 | 需要完整证明时，已有推送和 PR 授权且完整 CI 可用，默认使用覆盖最终行为的当前 PR CI。无可信完整 CI 时运行本地 `npm test`。用户指定入口时依其要求。结果未出标「待验证」，失败须保留并处置 |
| PR / main | 保留当前 workflow 的完整 canonical 分组、打包检查与最终 `CI gate`；PR 证明不替代发布所需的 main 精确 SHA 证明 |
| 正式发布 | 只按 [releasing.md](releasing.md) 的精确 SHA CI 证明复用已验证测试；构建、安装、产物和上传校验继续执行 |
| 纯文档 / 无行为影响的说明 | 自查 diff、链接与事实一致性，说明原因后可跳过完整 `npm test`；影响测试/发布输入的文件须另核对实际影响，不能仅因扩展名为 Markdown 就免验 |

用户明确排除的验证不执行，也不通过分组或逐套件穷举绕过。已启动的相关执行应停止并保留中断记录，缺少的完整证明继续标为未验证。

### 测试临时目录

单进程负责收尾的 Node 测试可调用 `tests/fixtures/test-temp.cjs` 的 `testTemp('pi-example-')` 创建独立目录。
创建者退出时校验目录身份并同步清理，删除失败会报告并设置非零退出码。只处理本进程创建并登记的目录，禁止按前缀扫描共享 TEMP 删除历史数据。
桌面驱动可传 `{ evidence: true }`，仅保留非空的 `evidence/` 和根目录的 `report.json`、`results.json`、`safety.json`。其他需要复核的产物须先复制到证据目录。
跨进程重启（如 Browser P3 的 `PI_GUI_P3_SETTINGS_ONLY=1`）、由父进程复核完整环境的 Sidebar 和自行确认子进程退出的 dev-server 由调用方管理目录。
强制终止、系统断电时退出钩子可能无法运行。清理回归可独立运行 `node tests/test-temp.cjs`。

- **证明绑定代码状态。** 同一代码状态已有有效完整证明时不无故重复；记录被验证提交、工作区差异、命令、环境、退出码和实际数量。基线 CI 只证明基线，不证明新增改动；旧验收报告不能替代新行为提交的证据。
- **变化后补验。** 完整验证后又改行为、测试链、构建/发布输入或权限边界，重跑受影响检查并使最终完整证明覆盖新代码状态。若随后只补验收文字，区分行为提交与文档提交，不把旧运行声称为新 SHA 的 CI；正式发布仍须取得发布提交自身的成功 main push CI。
- **完整与专项各自独立。** 高风险变更保留 REVIEW 要求的安全、故障与环境验证，不能因耗时跳过。UI 布局须有真实交互/截图，产物、正常沙箱、安装升级等按影响专项验收；`--no-sandbox` 的交互结果不是正常沙箱证明。
- **失败如实记录。** 失败、取消、意外跳过或未运行均不是通过。中断后按同一代码状态和同一 canonical 清单续跑，保留首次失败、重跑与最终唯一命令集合，并写明「累计验证」，不能称单次 `npm test` 成功。
- **数量使用实测。** 套件数量与断言数量分别记录；skip 单列，不计入通过分子分母。断言减少须解释；不能为了提速删除安全断言或将失败改成 skip。
- **审查按增量收敛。** 验证与独立审查分别提供证据；审查轮次和复审范围按 [REVIEW.md](../REVIEW.md#4-审查轮次与收敛)，不因一次小修复自动重启整套审查或无故重复已完成的全量验证。

以上不改变 CI 触发、测试清单、gate 或发布脚本，也不授予联网模型调用、推送、合并、tag 或发布权限。

下文按领域检索。阶段标题下的命令、版本与计数只记录对应提交。当前清单用 `node scripts/run-test-group.mjs --validate` 核对，按输入、行为、失败边界和执行层判断覆盖是否重复。

## 多会话并行专项验证

手动重启影响核验的离线回归包括 `node --test tests/runtime-restart-impact.cjs`、`node --test tests/subagent-restart-impact.cjs tests/subagent-restart-failsafe.cjs`、`node --test tests/session-runtime-actions.cjs` 和 `node tests/runtime-ui.cjs`。这些检查随默认链执行，分别验证登记表、子任务、追问清理重试、侧栏与独立会话面板。`node tests/runtime-conversation.cjs` 还覆盖短轮结束到本地交付之间的重启、取消及计时到期。

Windows 另运行 `npm run test:runtime-restart:electron`。它把本机已安装的 Electron 复制到临时目录，在正常沙箱里打开生产面板，接入生产路由、登记表、适配器、Process 管理器和真实计数子进程。Pi 协议和会话历史使用临时夹具。独立管道和顺序落盘证明工作是否继续。六组依次覆盖取消、已结束但仍显示就绪、确认中断、纯空闲、同数量换进程和同一进程 ID 换代。后两组在确认框打开期间替换工作，要求旧决定被拒绝、界面告知原因、新工作完整执行。摘要见[手动重启验收](runtime-restart-acceptance.md)。

离线 POSIX 退出专项：准备项目已有依赖与预览资源后运行
`node tests/fixtures/owned-shutdown-posix.cjs`。在临时目录启动实际后端和夹具 Pi，分别验证
SIGTERM、拒绝停止、桌面父子握手后再收到信号。观察同组命令、单独分组命令和无关对照进程；
不代替 Windows 真机退出验证。跨平台停止屏障和 Runtime 并发用例仍走原有默认套件。

模型加载与执行动效的离线回归由 `npm run test:model-session-motion` 纳入既有 `test:motion` 链，覆盖草稿目录与偏好、执行步骤原位浮字和真实运行侧栏双星。可选真实环境驱动在 canonical 中只运行 `--check-driver`，不加载本机 Pi、Chrome、Electron 或模型配置。

运行 `node tests/unified-session-runtime-electron.cjs --packaged --history-pages` 可单独验证正常沙箱的长历史定位。它在隔离项目中通过 Pi SessionManager 生成 262 条消息，核对 240 块执行投影，再从另一份未发送草稿搜索第一条提问、前后翻页并返回最近时间线。检查焦点、草稿、模型调用数与进程清理。该专项使用本地模型协议夹具，不能与其他模式混用。

同一入口只带 `--packaged` 时，运行七会话并发与重启恢复。以后台会话的原生结算和当前选择核对焦点，再等待侧栏目标稳定且能命中后发送真实指针事件。统一会话与压缩恢复驱动共用 `tests/fixtures/session-row-click.cjs`。滚动后跨两帧核对行身份、启用状态、中心位置与实际命中，用该坐标只点击一次，再验证会话归属。仅有回环响应结束不能证明处理完成。`--packaged --attachment-restart` 和 `--packaged --conversation-polish` 分别检查冷启动附件字节与会话交互，单独运行。

运行 `node tests/browser-live-electron.cjs --production-app --packaged-host` 验证四会话浏览器预览。入口和包内模块来自重建产物，隔离项目中的临时 Pi 使用仓库的 npm 启动模板和官方浏览器扩展，本地测试站点无须真实模型。核对报告中的 `identityStable`、沙箱和上下文隔离、预览归属以及启动进程退出码。受限工作行应显示内置浏览器动作名，没有结果详情时不依据预览推断结果。

`node tests/z1-electron.cjs` 用真实 Chromium 检查日志键盘操作、引用目标和分屏长列表的滚动与焦点。用 `Z1_EVIDENCE_DIR` 指向临时证据目录，需指定同版本官方 Electron 时设置 `Z1_ELECTRON_BINARY`。本地 Chromium 夹具使用系统分配的回环端口，遇到浏览器禁用端口则重新申请。

真实 Pi 消息编辑专项单独设置 `PI_GUI_MESSAGE_EDIT_FIXTURE=1`，运行 `node tests/message-edit-real-pi.cjs`。在发请求前记录事件游标，等待对应的 `agent_settled`，超时即失败。项目与会话均在临时目录内。

在已重建的 Windows 打包入口上设置 `PI_GUI_MODEL_MOTION_REAL=1`，使用以下互斥模式运行 `node tests/model-session-motion-electron.cjs`。各模式单独启动，避免残留环境变量影响下一项。对照基线时，将 `MODEL_MOTION_ROOT` 指向基线包所在检出根目录。

| 附加环境变量 | 核对范围 |
| --- | --- |
| 无 | 模型读取与确认、思考、文件与并行命令、审批、停止、重试、流式阅读、后台和减少动态效果。上滚后须观察到正文实际增长并核对期间的最大滚动位移。 |
| `MODEL_MOTION_CONVERSATION=1` | 对照同一读文件问题，验证首次启动拒绝后手动发送、折叠、真实键盘焦点、不同主题、宽窄、英文和 130% 字号。记录系统原生视口和 DPI，遇到系统最小尺寸取整时另校准 CSS 视口。附加 `MODEL_MOTION_BASELINE=1` 可只记录原版本已有的比较项。 |
| `MODEL_MOTION_CONTEXT=1` | 回环响应提供高用量，由真实 Pi 触发自动压缩。核对未知用量、手动取消、503、重试、草稿、恢复后边界及侧栏读数。 |
| `MODEL_MOTION_STABILITY=1` | 附件、后台自动备用及覆盖页、消息确认、排队、审批、进程异常、重启、断线重连、回执丢失及 HTML 产物。并读 exercise 与恢复两阶段的检查及清理记录。 |

`PI_GUI_MODEL_MOTION_REAL=1 node tests/model-session-motion-electron.cjs` 是独立 Windows 正常沙箱打包专项；先重建 `dist-app`，再将包复制到唯一 TEMP，用观察 bootstrap 加载生产 main/backend/renderer。它使用真实 Pi、隔离 agent/project/data 与确定性回环模型服务，通过公开扩展 hook 保持实际工具步骤可观测，并记录原速视频、RPC 时序及身份清理结果。它不使用真实账号、外部付费模型或用户项目；模拟模型服务、真实 Pi 工具执行、正常沙箱和包内 UI 分别记录，不据此声称外部供应商性能。`node tests/fixtures/model-loading-measure.cjs` 另测真实 Pi stdio 控制面读取，零 prompt；其亚毫秒结果不能代替 Electron 交互耗时。

在上述 Windows 专项中另设 `MODEL_MOTION_STABILITY=1`，同一隔离目录先跑多会话、附件、回环模型 429 后的自动切换与核对记录清理、审批、追加、停止和单个 Pi 进程退出，再冷启动核对历史与第三份草稿。单独设 `MODEL_MOTION_CREDENTIAL=1` 验证合成凭据在同级目录持续变化时的保存。每个阶段须分别检查界面报告、资源清单和进程清理结果。Windows 上退出中的 Electron 子进程可能仍在进程列表中且已释放命令行，仅当系统明确报告退出、句柄数为零且创建时间已知时，桌面驱动才按已退出处理，继续保留其父子链。身份不明的活动进程不得终止，也不能通过验收。

`node tests/z5-runtime-input-electron.cjs` 在正常沙箱的独立 Chromium 窗口中使用同源存储和模拟 RPC，覆盖另一窗口改稿、无关回执、导航与刷新。该证据独立于生产单主窗口和真实 Pi 的专项。

Browser P3 的 `npm run test:browser-live-preview` 随同唯一 `npm test` 链执行，验证共享 screencast、背压/ACK、作用域和生命周期拒绝，以及会话小窗的解码、可见性与活动投影。`npm run test:browser-live-preview:electron` 是独立离线桌面专项，通过 TEMP 站点、真实 Runtime Browser Host、生产 preload 和真实 Chromium 页面获取连续帧，不依赖真实 Pi 或模型。专项包含多 Runtime、隐藏/结束释放、同页工作台及有界资源观测；源码参考、实测范围和未验证项见 [P3 实施计划](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/browser-live-preview-p3-plan.md) 与对应验收材料。真实桌面结果与完整 canonical CI 分别记录。

`npm run test:session-concurrency` 仍从 `package.json` 进入 canonical，包含工具 scheduler、
私有 bridge、ordinary-session resolver/runtime，并新增 `tests/parallel-runtime-integration.cjs`。
后者使用 `os.tmpdir()` 的假 Pi 1.6 公共契约与原生形状 JSONL，实际跑生产 Registry、
session-runtime、guardian/RPC 子进程、bundled guard、私有 HTTP 和共享工具调度。
覆盖十个真实 guardian/RPC 子进程重叠（同项目与不同项目混合）、共享根写工具等待、
独立根前进、相同请求/工具/审批 ID、六十次焦点切换与同 ID 并行读取、第三个及以后无需确认、
Stop 隔离、单次启动失败隔离、持久化、确认清理和重启 dormant/旧 owner 拒绝。
十个是回归的最低负载，不是产品上限；不设会话数量准入配额。
这是离线真实进程集成，**不是实际 Pi 或模型验收**。
同一 canonical alias 还运行观察驱动的 `--check-driver` 和 `--check-safety`：前者编译 renderer
模板，后者使用 TEMP、合成进程身份和两个隔离 Git 仓库验证环境覆盖清除、退出身份、缺阶段/
异常退出/隐私与清理失败的 fail-closed 结论。两模式均不加载 Electron、Pi、用户模型配置或网络；
可选的实际 Pi 纯解析器读取是显式专项，不进入默认 canonical，不使 CI 依赖真 Pi。

`npm run test:parallel-live`（`node tests/parallel-runtime-live.cjs`）是独立的 Windows Electron / 真 Pi / 真模型专项。
默认在任何 fixture、import 或 spawn 前退出且不算通过；仅显式 `PI_GUI_PARALLEL_LIVE=1`
才会调用已配置模型并消耗额度。不得把该环境变量写入 canonical/CI，不自动下载 Pi 或依赖，
不复制真实 auth，不修改真实项目/session；全部可写目录隔离在 `os.tmpdir()`。
打包层还需显式 `PI_GUI_PARALLEL_PACKAGED=1`，默认读取已重建的 `dist-app/Pi GUI-win32-x64`，
复制到 TEMP 后用观察 bootstrap 加载未修改的生产 main/backend/renderer；不关闭正常 sandbox。
身份摘要必须说明入口观察层与正式零插桩启动的区别。

真实专项结果、时间区间/截图、首次失败、独立审查、未验证矩阵与回滚统一见
[并行专项验收记录](parallel-runtime-acceptance.md)。不以 fixture、API accepted、截图文件存在
或 source capability true 代替真实 Pi hook、模型任务重叠和实际窗口交互的证据。

## 首次环境安装验证

`npm run test:environment` 已纳入 canonical `test` 链，包含六个离线套件：
`environment-download`（下载白名单、校验、解压与目录替换原语）、
`environment-store`（受管版本、PATH 和中断状态持久化）、
`environment-setup`（检测、兼容性、RPC 握手、手动路径与脱敏）、
`environment-install`（一次性许可、HTTP 边界、安装状态机、目录锁、取消与失败隔离）、
`environment-electron`（原生对话框和主进程 IPC 的调用边界）、
`environment-ui`（纯展示模型与 jsdom 四页流程）。

全部使用 `os.tmpdir()` 下的 fixture、注入的下载/命令替身和假安装器，
不修改真实用户的 Node、Pi、Git，也不访问网络。jsdom 不证明排版；
向导的检查、确认、安装、验证四页另需真实浏览器截图，见
[environment-setup.md](environment-setup.md#九测试与验收)。

## G3 调度与文档候选分类

打包检查在 test-plan 成功后与七组测试运行于不同 runner，各自 checkout、准备依赖和 fixture；
不共享测试组产物。最终 CI gate 仍同时要求计划、完整测试矩阵和打包成功，G2 证据完整性检查保持。
组内顺序、C: profile TEMP、端口与 Native 安全标准不变；实际 wall 收益须由同状态 PR CI 证明。

`node scripts/classify-doc-pr.mjs --event pull_request --base <完整SHA> --head <完整SHA>` 仅作只读候选诊断。
白名单精确限定两篇历史视觉报告，见 [G3 验收报告](G3-acceptance.md)；混合/未知/敏感、删除/重命名/类型变化或范围异常不减测。
候选结果不验证调用者提供 SHA 的 PR 来源，也不等于文档检查通过。生产 CI 未调用分类器，始终完整 canonical 和构建，
包括 main push 和合格文档 PR；`requiredMode` 始终为 full。回归入口仍为 `npm run test:ci`。
保护方案只是 [disabled 配置草案](G3-main-ruleset.proposed.json)，另需用户管理授权才可启用，不由 CI 自动应用。

## G2 CI 证据与离线桌面 smoke

`scripts/run-test-group.mjs` 仍是唯一分组执行器；每组内顺序、TEMP 隔离和失败短路由执行器保证。
`--results` 输出 schema v2：初始化、每个叶命令开始/结束均通过同目录临时文件、flush、rename 保存。
记录 GitHub SHA/run/attempt/event、Node/OS/arch、完整有序计划摘要及 pending/running/passed/failed/cancelled/interrupted/skipped 状态。
没有结果不等于成功；强杀留下 running 时，只能解释为未完成。可处理信号尽力存 cancelled，无法保证硬终止后的 artifact 上传。

`scripts/ci-results.mjs` 可只读解析 v1 的数字 status 为 exitCode，但 v1 缺少 run attempt 和计划身份，不能作本轮完整 CI 证明。
v2 的 sha 为 `GITHUB_SHA`（PR 可能为合成 merge SHA）；历史 Actions API 的 head_sha 另列，不能混为同一身份。
`scripts/summarize-ci-results.mjs --input <artifact目录> --json <报告路径> --summary <Markdown路径> --require-complete`
按当前 package 的 canonical 计划核对全部分片 artifact、命令顺序、SHA、run、attempt 和计划摘要；缺失、错误身份或未完成记录返回非零。
每组诊断 summary 不改变测试退出码；最终 CI gate 仍检查所有既有上游成功，新增完整证据检查也不得放行缺失结果。
离线核对同一轮时设置 `GITHUB_SHA`、`GITHUB_RUN_ID`、`GITHUB_RUN_ATTEMPT`、`GITHUB_EVENT_NAME`，将各组 `results.json` 放在与产物同名的子目录中。兼容旧的无编号目录，同组同时存在两个版本时拒绝。跨轮核对还需 `GITHUB_REPOSITORY`、`CI_HEAD_SHA` 和只读 `GITHUB_TOKEN`。
Actions gate 另加 `--actions`，按 `test-results-<group>-attempt-<n>` 和 `ci-evidence-summary-<n>` 隔离尝试。首次只接受当前尝试。单独重跑时用只读 Jobs API 的 `filter=all` 核对同一 run、PR head（或 push SHA）、组名和尝试。GitHub 给沿用的成功 job 分配新 ID，只有相邻尝试均成功且 runner ID、开始与结束时间完全相同，才追溯到原始尝试的证据。新执行必须有自己的结果，旧结果无法补位。任何来源无法确认、记录过期、API 失败或分片缺失都阻断 gate。证据过期后应完整重跑。历史统计按实际执行去重，累计重跑需同时报告首次结果和重跑等待。
组 artifact 和汇总保留 7 天，只上传结构化 JSON；不归档凭据、用户会话或原始模型 payload。

定向回归：`npm run test:ci`，包含持久化/中断、汇总和历史统计 fixture；新增三套件已注册在 canonical，安全命令继续在 Windows 执行。
历史性能采样与口径见 [G2 性能基线](G2-ci-baseline.md)，它只读已有 Actions，不触发大量新运行。

`npm run test:electron-smoke` 是独立 Windows 正常沙箱专项：生产 server/renderer/preload、既有 Browser 控制器及假 Pi，
临时 Git/userData、loopback 页面、1200/760px 几何、模态遮挡、销毁重开及按创建身份核对进程退出。没有外部 CDP 调试端口。
通过 `G2_SMOKE_OUTPUT` 指定证据目录；父窗口与原生页面分别截图，不合成像素。该入口不支持静默关闭沙箱；
不支持的平台或启动环境阻塞必须非零退出并保留未验证结论。本机共享 Electron 路径异常时，可显式指定同版本、同摘要的
私有离线 `ELECTRON_OVERRIDE_DIST_PATH`，但不能因此声称默认路径或其他环境也已通过。
当前仅取得本地正常沙箱证据，尚未证明 GitHub Windows runner 稳定性，故保留专项入口，暂不扩展 CI 必需步骤或仓库设置。
本轮证据与待远端验证项见 [G2 验收材料](G2-acceptance.md)；历史 CI 不替代 G2 新代码的完整证明。

## Z4-2 协同文档验证

Z4-6 稳定性补验见 [验收矩阵](Z4-6-test-matrix.md) 与 [验收报告](Z4-6A-acceptance.md)。
`test:collab` 复用原套件并增加有90秒总上限的 `tests/collab-stability.cjs`：40轮混合通道
存储/建议历史、40轮面板导出销毁、40轮画布复制布局及PNG资源上限；只证明TEMP离线状态机。
可用 `node --expose-gc tests/collab-stability.cjs` 补充短程GC后heap取样，不等于长时内存资格。
三个既有Electron专项继续独立于无桌面canonical；生产力与高级编辑runner分别支持
`Z44B_OUTPUT`、`Z45_OUTPUT`，避免覆盖历史验收素材。
`node scripts/verify-collab-real-pi.mjs <absolute-pi.cmd> <absolute-result.json>` 是显式调用的
本机Pi控制面探针，不纳入canonical、不发送模型prompt；使用临时HOME/agent/session及既有网络守卫。
真实模型、运行中取消和打包窗口仍须单列证明，不从控制面或fake Pi结果推断。

Z4-2 的 `npm run test:collab` 随 `npm test` 运行原型 49 项历史基线及生产数据、存储、
完整 Owner、服务、真实 Router HTTP、画布与面板套件。原型没有被生产入口导入。
`npm run test:collab:electron` 是需离线桌面运行时的正常沙箱专项，使用 TEMP Git/fake Pi、
生产 server/renderer/preload，独立验证交互、持久化、Runtime 与项目隔离和原生 Browser 遮挡；
不属于无桌面 canonical，未执行或失败时必须单列。证据范围与当前状态见 [Z4-2 验收](Z4-2-acceptance.md)。

`npm run test:collab:packaged` 在离线重建后实际启动 App 内嵌后端和 SEA，核对八项前端资源摘要、认证和无 Owner 拒写；它只证明产物后端，不冒充完整桌面 UI。

## T3-B 评论持久化验证

T4-C 在同一个 `test:candidates` 链中增加 adoption、writer、write-faults、transactions、apply、recovery-errors 及 UI 套件。
`npm run test:candidates:crash-electron` 是需要已准备离线 Electron 的补充专项，沿用其他 Electron 专项的单独入口，不属于无桌面 canonical。它在 TEMP fixture 的五个确定阶段强杀应用进程树，再以未插桩后端验证日志、遗留锁、原文件/index 和 UI 拒绝继续写入；结果与平台限制见 [T4-C 验收](T4-C-acceptance.md)。
写入全部使用临时 Git fixture。正常沙箱专项为 `T4C_APPLY_ADOPTION=1 node tests/candidate-electron.cjs`（PowerShell 设置局部环境变量）；
覆盖只读预检、来源冲突、确认后真实写入、index 保留、重启、stale 评论、第二次有效任务和 Stop、四档窗口与 Browser 遮挡。
故障与恢复由原生 helper、控制器、UI 及上述五阶段强杀专项分别验证；关键矩阵不代表已覆盖所有原生系统调用内部中断或断电场景。
数字、跳过、失败历史与未验证项见 [T4-C 验收](T4-C-acceptance.md)。

T4-B 的 `npm run test:candidates` 随 `npm test` 纳入五个候选输入/存储/运行/HTTP/UI 套件。
正常沙箱专项为 `node tests/candidate-electron.cjs`，使用独立临时 Git 与 fake Pi，覆盖审批、真实文件差分、重启、Stop、
原项目/index/草稿不变及原生 Browser 遮挡。重建后运行 `node tests/candidate-packaged.cjs` 核验 App/SEA 的新资源及授权边界。
这些专项不替代完整 canonical 或独立审查；数字、失败历史及平台限制见 [T4-B 验收](T4-B-acceptance.md)。

T4-A 的 `npm run test:review-tasks` 随既有 `test:diff-comments` 纳入 canonical，
覆盖纯任务投影、容量整体拒绝、引用数据、选择与过期快照、刷新进行中、经典/并行 Composer
和草稿隔离。`npm run test:review-tasks:electron` 复用临时真实 Git + 正常沙箱 Electron，
验证选择/返回/填入、Specs/Browser 原生遮挡、四档宽度与未发送/未改源文件；数字与失败历史见
[T4-A 验收](T4-A-acceptance.md)。不替代完整 canonical、独立验收或 T4-B 隔离执行验证。

T3-C 扩展同一 canonical alias：`test:diff-comments` 增加区间解析/schema/匹配与 UI，
`test:review-comments` 增加 v1→v2 原子升级和故障验证；原套件断言保留。
`npm run test:diff-comment-ranges:electron` 复用生产后端重启夹具，正常沙箱下保存单行 v1、
加入区间升级、退出/重启恢复编辑、修改临时代码后过期、删除并再次重启。
`npm run test:diff-comment-ranges:split` 扩展原 Electron 夹具验证 Specs/Browser、原生视图遮挡、
四档窄窗和长行横向滚动。专项入口不替代 canonical；数字与失败历史见 [T3-C 验收](T3-C-acceptance.md)。

`npm run test:review-comments` 已进入 canonical，覆盖真实临时文件、损坏/版本/UTF-8、
CAS/残留锁、链接与目录替换、完整 owner、真实 Git Worktree + Runtime Registry 重建、
认证 HTTP 与前端异步协调。Windows 文件占用使用真实 FileShare fixture；
EACCES/EPERM/ENOSPC 和 flush 后目录替换另有明确的故障注入，不冒充真实磁盘耗尽。
T3-A 的单元、Changes 与 Specs 分屏回归继续保留，并增加失败保留正文和关闭时迟到保存检查。

`npm run test:review-comments:electron` 是专项：四个独立 Electron/后端进程共用专用临时数据，
保存→退出→恢复并修改→重启后删除→再重启确认删除。默认正常沙箱；辅助诊断可显式
`T3B_TEST_NO_SANDBOX=1`，结果必须分开记录。既有 `test:diff-comments:electron` 覆盖原生 Browser 分屏生命周期。
验收数字与环境只见 [T3-B 验收](T3-B-acceptance.md)，不替代当前提交的完整证明。

## 2026-10-19 原始审查剩余回归

`npm test` 新增 `tests/review-regressions.cjs`，覆盖附件解析期间的发送闸门、
DOCX XML 顺序、Classic 防抖草稿隔离、历史失效/最新 800 条/搜索定位、
中央与弹窗审批的提交/失败/owner 竞争及其他审批输入保留。
原 `tests/high-risk-regressions.cjs` 继续执行。

真实交互单独跑 `node tests/review-electron.cjs`，使用完整生产 app/CSS、受信
键鼠和离线 fixture，输出截图与报告到本次独立 `os.tmpdir()` 目录。此夹具的
`--no-sandbox` 不作为产品沙箱证明。打包后运行
`node tests/review-packaged.cjs <绝对构建根>`，检查 App/SEA 实际 DOCX 上传和
随包的九个修改模块是否与源码摘要一致；它需要事先构建，不属于无产物的基础 CI。

本机若系统 TEMP 对原生子进程不可写，可仅为测试进程指定独立 TEMP/TMP/TMPDIR；
普通 Git 测试可用 `GIT_CEILING_DIRECTORIES` 保持“非 Git 目录”fixture 的语义，
但 Worktree 安全封装有意清除 Git 环境变量，因此完整验证不能统一使用仓库内 TEMP。
本机可只为实际使用 esbuild 的套件单独指定可写 TEMP，其余 fixture 留在仓库外；
不得放宽产品的环境清理或路径断言。并行验证应分别设置 HTTP 及 `UI2C_CDP_PORT`。
`ui2-visual` 默认让浏览器分配 CDP 端口；首选 Chromium 连续两次未能暴露
DevTools 时，会换用同机另一个 Chromium（例如 Edge）再试一次。这是对 CI
冷启动 / 单一浏览器启动噪声的测试夹具兜底，不改变布局判据或产品行为。
`session-ux-phase4d` 在开始断言前先等页面 boot 的历史渲染落定：慢机上 boot
的异步重建可能落在断言中间并换掉线程。`HARNESS_BOOT_DELAY_MS` 只用于复现
该竞态（默认 250ms 不变），不改变产品行为或断言判据。
若沙箱阻止打包产物的子进程在仓库外新建数据目录，可仅对 `app-check` /
`exe-check` 使用隔离的仓库内 TEMP；这是夹具放行，不是产品目录或 CI 默认路径。
遇到 PowerShell 策略限制时先核实失败原因，测试进程策略不替代 SACL 权限，
真实跳过必须照实记录。详见[本轮验收记录](remaining-review-fixes-20261019.md)。

## 2026-10-18 高风险问题回归

`npm test` 纳入 `tests/high-risk-regressions.cjs`，使用实际上传路由、临时文件、
Runtime store/视图、registry，以及接临时假 Pi 的真实 RPC bridge/guardian。
覆盖百分号文件名、同毫秒上传、排他创建碰撞与重试上限、两处会话输入面在
延迟发送期间的新草稿、owner 换代，以及追加失败/乱序响应/停止屏障。
所有内容与项目均为 `os.tmpdir()` fixture，不调用模型或真实 Pi。

真实 Electron 交互单独运行 `node tests/high-risk-electron.cjs`。它用生产
renderer/CSS、受信鼠标/文本输入和受控 API 响应，覆盖中央与弹窗各六种草稿
情形，保存响应前后截图和 `report.json`。输出位置由运行时打印的独立临时
目录确定。该测试启动参数包含 `--no-sandbox`，仅作为交互证据，不作为
Electron 沙箱或真实 Pi 验收；不修改产品启动参数。

## UI-5 本地日志

`npm test` 新增 `test:logging`：`tests/logging.cjs`（核心/持久化/轮转/分页/ZIP/HTTP）、
`tests/logging-leaks.cjs`（注入秘密后扫描落盘、状态、条目和 ZIP 每个文件）、
`tests/logging-secret-state.cjs`（敏感判定无状态化：连续/交错/字段顺序/多事件，
以及 JSONL、崩溃文件、API、ZIP 的端到端扫描）、`tests/logging-client.cjs`
（Renderer 断线恢复、退避、后端重启、队列上限、日志关闭、不可恢复错误、页面重载、
恢复后落盘与 ZIP）与 `tests/logging-ui.cjs`（jsdom 交互、恶意 HTML、清理确认、导出降级）。
这些套件只写 `os.tmpdir()` fixture，不读用户真实日志或项目。

打包后另跑：

```text
node tests/logging-packaged.cjs --output-root <最终隔离构建根>
node tests/ui5-logs-electron.cjs
```

前者启动 `resources/app/server.cjs` 并验证实际打包日志落盘、Renderer 事件、读取、预览和 ZIP；
后者用真实 Electron + visual-harness 截图 700/900/1200/1536、Dark/Light、连续开关。
两者需要图形/构建环境，因此不强制放进无图形的 CI；其实际结果记录在 UI-5 验收报告。

## P25.1 真机问题回归

`npm test` 增加 `tests/hotfix.cjs`（22 条）和 `tests/hotfix-ui.cjs`（10 条）。
fixture 覆盖内部数字 RPC response、超时晚响应、canonical PI_BIN 与 Planner、
Diagnostics、当前项目关闭/重启/显式重新激活、忙碌闸门、用户级 Auth、
HTML 项目外导出与失败清理，以及空项目 CTA、Web/Electron 文件能力。
所有写盘均在 `os.tmpdir()` 的假项目中；不执行真实 OAuth、不写真实 Pi 凭据。
现有 runtime Auth fixture 增至 36 条，确认私有 Promise 回读不依赖 SSE。
smoke 仍为 1324 条，更新三个旧行为断言，没有删除断言。

真实截图：启动 `HARNESS_PORT=18797` 的独立 visual harness，执行
`node tests/hotfix-shot.cjs`，生成 `.shots/p25-1/` 的六张截图。
覆盖 700/900/1200px、Web 差异与说明、Electron openPath 能力、
当前项目关闭后的欢迎区、可见侧栏 CTA 及既有目录选择器。
使用独立端口，避免与现有服务/单文件 EXE 测试的默认端口冲突。

## P31 Managed Dev Process

`npm test` 包含 manager、private tool bridge、Stop barrier、DOM stale ownership 和 Windows/POSIX guardian 协议五个离线套件。它们使用 `os.tmpdir()` fixture 和注入的进程句柄，不依赖真 Pi、系统端口常量或真实账号。

真实测试显式开启：

```powershell
$env:PI_GUI_PROCESS_LIVE='1'
$env:P31_VITE_CLI='existing-vite-installation/bin/vite.js'
npm run test:process-live
```

不自动下载 Vite/Flask。Vite 从已有安装读取，所有项目文件、热更新和服务运行目录均为临时 fixture；Python 使用标准库 `http.server`。`P31_PYTHON` / `P31_NODE` 可指定现有可执行文件。Electron 用真实 public renderer、preload、右栏、P29 Browser controller 与私有工具 HTTP bridge，不调用模型或真实 Pi。`.shots/p31` 保存状态/分辨率截图。Windows live 会实际运行 Job Object 并验证主进程退出和 backend 突然退出时的后代端口消失；POSIX 真机需在对应内核运行同一 live 入口，注入协议测试不代表真机结果。

## P25 供应商与认证

认证测试使用 `os.tmpdir()` 内的假 Pi 包、公开 SDK 与 provider fixture，
不依赖真 Pi，不访问认证服务器，不写用户真实凭据。覆盖 descriptor 三值、
浏览器/设备码/授权回复/方法选择、取消与超时、错误投影、秘密隔离、
缺公开 API 降级、身份变化、项目切换、模型回读及忙时延迟同步。
本机 Pi 1.0.0 的公开 ModelRuntime 与 RPC 入口核对是只读事实核验，
不作为 CI 必需条件，也不以真实登录验证远端账号。

`npm test` 包含 `tests/provider-auth.cjs`（105 条）与
`tests/provider-auth-runtime.cjs`（33 条）；smoke 为 1324 条，较本轮基线增加 27 条。
打包后设置 `PI_GUI_AUTH_PACKAGED_SERVER` 为 `resources/app/server.cjs` 的绝对路径、
`PI_GUI_AUTH_PACKAGED_EXE` 为桌面 `Pi GUI.exe` 的绝对路径，再运行
`node tests/provider-auth.cjs`，可增加 10 条真实 Electron 后端 HTTP/worker 夹具验证。
默认未设置时不执行这些断言，不计入测试分子或分母。

`tests/visual-harness.cjs` 提供安全 `{ok, capability, providers, flow, sync}`
快照，POST `/api/__provider-auth/<phase>` 手动切相位：`native-list`、`browser`、
`device`、`select`、`unknown`、`connected`。这些 fixture 不启动 OAuth、
不打开授权地址、不保存凭据，也不修改 Composer 模型。
GET `/api/provider-auth` 与 POST `login/logout/respond/cancel/sync` 使用产品端点形状。

启动独立 harness 后运行：

```text
node tests/cdp-shot.cjs --url=http://127.0.0.1:7789/ --tag=p25 --auth-only=true
```

真实 Chrome 生成 24 张 `P25-auth-<phase>-<width>x<height>` 截图，覆盖
700×600、900×700、1200×800、1536×900。结构判据检查 modal 视口边界、
内部滚动与横向溢出、Composer 不位移、方法选择与安全凭据视图；
完整截图入口也包含这组场景。每轮应重新启动有状态 harness。

## P16 Web Activity

`npm run test:web`（纳入唯一入口 `npm test`）使用 0.33.0 真实 schema 的
离线 result fixtures 与 DOM。覆盖三种 renderer、并发/identity、取消与错误、
历史一致性、缺字段、结构化来源与危险 URL、Electron 校验、能力证据重置、
手工安装降级与重启复用。默认不联网、不装包、不调用模型或消耗 quota。
`shots:harness` 的 156 场景验证紧凑 Web Activity 与全文不铺开。
真实联网验收仅按 [Web Access](web-access.md) 手工步骤显式执行。

这份文档回答一个问题：**改了代码之后，该跑哪些测试、在哪里跑。**
这份文档讲**分层与边界**：哪些测试进 CI、哪些要真 pi、哪些只在发布前跑。
每条套件具体覆盖什么，README 里只留一句话索引，细节不重复维护。

## 一、总览

| 层 | 命令 | 需要什么 | 跑在哪 |
|---|---|---|---|
| **A. 基础测试** | `npm test` | Node ≥ 22.19 与已准备的项目依赖；Native/权限相关限制见对应套件 | main push / PR 到 main（CI）；本地按[测试执行政策](#测试执行政策) |
| **B. 打包验证** | `npm run test:exe` / `test:app` | 先跑 `npm run fixtures` 与 `build:exe` / `build:app` | CI 的 build-check job |
| **B2. 终端运行时验收** | `npm run test:terminal:source` / `test:terminal:electron` | 源码需 Windows/ConPTY；Electron 还需先跑 `build:app -- --rebuild`，Electron 44.4.3 | 本地 Windows（非 CI、非无桌面 canonical） |
| **C. 安装程序验证** | `npm run test:portable` / `test:installer` | 先跑 `build:installer`，且本机有 NSIS | 手动（release-check）或本地 |
| **D. 真 pi 验证** | `npm run test:skills-live` / `test:reliability-live` / `test:inject` | 本机装了 `pi` | 只在本地 / 手动 |
| **E. 界面视觉核对** | `npm run harness` + `shots` / `test:window` | 真浏览器 / 真窗口 | 只在本地 |

> **B 层要先跑 `npm run fixtures`。** 它生成测试用的 docx / png / pdf
> （放在 `os.tmpdir()/pi-gui-fixtures`）。PDF 以前只能靠 LibreOffice 转，
> runner 上没有 → 那几条断言在干净机器上必然红。现在脚本内置了一个
> **纯 Node 写的最小 PDF**，任何机器都能生成；有 LibreOffice 时仍会用
> 它转出的中文版覆盖掉（本地行为不变）。
> 想强制走最小 PDF 那条路（复现 CI）：`PI_GUI_SKIP_LIBREOFFICE=1 npm run fixtures`。

`test:terminal:source` 启动普通 `node server.js`，从仓库 `node_modules/node-pty` 加载
原生模块，在临时 cwd/data 中启动真实 PowerShell。它创建三个独立会话，验证并行命令的
时序与输出隔离、`node -v`、`PI_GUI_TOKEN` 不进入 PTY 子环境、workspace B 只能列出自己的
终端且伪造 A 的 id 被拒绝、回到 A 后接管同一批 PTY 和缓冲、关闭一个标签只树杀自己的
进程树，并等待真实退出状态。它只证明源码 Node 运行时。空闲计时在假 PTY 套件中用
短 `idleMs` 覆盖：持续 `read` 不会续期、输入和新输出会续期、历史读取与 `resize` 不会、
多终端时钟独立、面板隐藏不终止、自然退出清除计时器、停止失败由 sweep 在预算内重试；
真实 source 运行不等待生产 30 分钟窗口。

P3-A Keep Alive 也在这两个层验证：假 PTY 用短 `idleMs` 覆盖默认关闭、静默不超时、
关闭后重新计满窗口、多终端独立、手动停止/关闭、workspace 变更、dispose、重启重置、
伪造/跨 workspace 请求、并发开关和迟到响应；真实 source 只验证会话能接受并列出
服务端标志，不等待 30 分钟。Electron 套件另外验证工具条按钮、标签图钉与切换标签后的
状态一致。

P3-B 的终止门控分两层验证。假 PTY 通过可注入的 identity provider 覆盖
`match` / `gone` / `mismatch` / `unknown`、无身份、`taskkill` 失败、有界重试、单飞与
`killUnconfirmed` 不谎报退出，并断言 Windows 不调用 `pty.kill()`；身份查询以 0 退出
但输出为空同样归为 `unknown`。结构检查要求 Electron 的 `killServer` 只在
`verdict === 'match'` 分支执行 `taskkill`、其它判决写跳过事件，并检查抓取回调使用
spawn 时的局部 pid 与 win32 守卫——去掉 match 守卫会让该检查变红。真实 source 套件
用真实 PowerShell `Get-Process` 身份查询和真实 `taskkill` 对一个带命令行 marker 的
无害 sentinel 验证 `match` 会结束、`mismatch`（创建时间 +1）与查询失败不会调用
`taskkill` 且 sentinel 仍活。测试不制造真实 PID 复用（不可控且 flaky）；查询与
`taskkill` 之间仍有 TOCTOU，这一点不能由测试全绿推翻。冷 runner 上首次身份抓取
可能超过 2.5 s，门控在 PTY 首次输出后对 `unknown` 结果重试一次；canonical 测试的
exit 等待窗口是 30 s，但仍只接受真实 `exited`。app-check 与 source-check 失败时
会带上 `[kill]` 结构轨迹（不含 PID/路径）以及 shell/child 是否仍存活，用来区分
“门控没杀”和“杀了但 ConPTY 没发 exit”。

`test:terminal:electron` 与 B 层不是同一个运行时：`test:app` 用 Node 启动打包后的
`server.cjs`（随包 node-pty），`test:exe` 验证 Node SEA 便携版；两者都不能替代 Electron
自带 Node 的加载路径。该专项把 `dist-app/Pi GUI-win32-x64` 复制到 `os.tmpdir()` 的
独立目录（祖先路径没有 `node_modules`），用真实 Electron 44.4.3、临时 `PI_GUI_DATA` /
`PI_CWD` / fake Pi 启动，经 CDP 驱动真实 xterm。除 P1 的 PowerShell、`node -v`、Node REPL、
Ctrl+C、ANSI 颜色、光标定位、alternate screen、resize、面板关闭/重开的缓冲重放外，
P2 还通过界面按钮创建三个标签、验证并行输出与各自视图、切换标签不重建 PTY、关闭一个
标签不影响其余会话、关闭并重开面板后按 `list` 恢复两个标签，最后在两个会话内各启动一个
带命令行标记的 Node 子进程，验证关闭应用后两组进程树都按身份清理。加
`--shots <dir>` 会写出真实窗口截图；仓库的 P2 证据在 `docs/terminal-p2-evidence/`。
非 Windows 或缺少构建产物返回 exit 2（skip）；Windows 上无桌面会话、Electron 起不来或
任一断言失败会明确非零退出，不得记为通过。运行前必须重建 `build:app`。

## 二、`npm test` 的定位

**`package.json` 的 `test` 链及 npm 前后置生命周期是测试入口的唯一真相。** 本地 `npm test`
完整串行执行；CI 用 `scripts/run-test-group.mjs` 在运行时递归展开同一份链，再按
`core` / `ui` / `security` / `native` / `faults` / `integration` / `runtime` 分到独立 Windows runner。
提交前运行 `node scripts/run-test-group.mjs --validate --list` 检查并集、顺序、重复和文件存在性，再运行 `npm run test:ci` 验证故障与证据路径。此次基线展开 456 条，分片依次为 78、72、69、38、67、66、66 条。实际数量以当次计划为准。

- 优先复用连续、等价的 `npm run` 别名，避免本地命令链触及 Windows `cmd.exe` 长度上限。整理前后须比对展开后的完整命令、顺序、分组及生命周期，不能只比较数量。
- 预检支持 `tests/`、`prototype/` 下的 JS 文件。普通 `node 文件 [参数]` 只检查入口，`node --test 文件…` 逐个检查。新增命令形式须同步更新解析和回归测试；入口缺失或命令无法识别时不生成 CI 矩阵。
- `npm run test:ci` 会实际执行工作流的 PowerShell 门禁脚本。Windows 需要 `powershell.exe`，其他平台需要 PowerShell 7 的 `pwsh` 位于 PATH。缺失时修复环境再重跑；启动失败不算负向用例通过，也不能跳过。

### CI 负载均衡维护

- 分片名用于定位 runner。`scripts/test-group-plan.mjs` 先放置真实 Electron（core）、需要 `v0.24.0` 历史的读取测试（security）和已有 HTML Artifact 分组约束。多文件 `node --test` 整条执行。嵌套 npm 生命周期在同机顺序执行。当前根 `pretest` 只包含相互独立的检查。增加跨命令前置状态时必须显式审查依赖，根 `posttest` 将使整条链绑定到同一组，空组校验会阻止直接并行。
- 其余命令按耗时从长到短分配给累计负载最小的组，同分依次采用原命令次序和固定组序，最后恢复各组内原顺序。`SECONDS` 仅记录首个测试文件对应的重命令秒数，删除或新增命令只需通过 npm 测试链。新命令和短命令初始按 2.4 秒分配。增加运行环境依赖时同步检查亲和规则和 workflow 准备步骤。
- 首次采样使用成功运行 49134151929、49137940294、49148299994、49168231895、49188195759、49195995703。维护时取近期至少五次完整成功的同平台运行，从每组 JSON 提取 `durationMs`，按完整命令取中位数，更新 ≥20 秒的成本和其余均值。单列失败、取消、缺失和重试，禁止将未执行计为零。检查新增慢命令和最长分片与组中位数的比值。若最近五次有三次超过 1.25，或完整 CI 经常超过 20 分钟，复查排队、安装、慢命令和并行配额，回放候选权重后用实际 PR CI 验收。调整组数还要比较所有 runner 累计占用和峰值并发。
- 计划与 gate 关闭自动 npm 缓存，避免安装前抢占不可变缓存键。安装任务按 `package-lock.json` 和 `package.json` 缓存 npm 下载，始终执行 `npm ci` 和 postinstall。仅 security 拉取历史，其余浅检出。Electron 在 core 和独立 build 内分别准备和校验。禁止跨任务复用可写工作区、`node_modules`、测试数据或已解包运行时。冷热对照同时检查实际缓存字节数、恢复、安装、保存和总耗时。

P1 文件系统安全回归已登记进同一 canonical 链，在 Windows 分片中执行。
`tests/secure-files.cjs` 直接验证统一 Windows writer 的对象身份、relative open、
事务提交 / 回滚、move、mutate、大文件流式哈希、nested lock 拒绝与最终 writer
reparse 注入；`tests/p1-git-security.cjs` 覆盖 Git restore 的 tracked/untracked、
index v2/v3/v4、REUC resolve-undo、missing parent、legacy `crlf` / EOL oracle、
linked worktree 指针与 final writer replacement；`tests/p1-project-config-security.cjs`
覆盖 Classic 与 Runtime scoped 的 `.pi-gui` junction、witness 替换、生成指令和
partial save；`tests/p1-session-security.cjs` 覆盖普通 / scoped 删除的恶意会话 ID、
await 窗口、sessions root、workspace、DATA/trash、hardlink、列表与搜索 containment。
这些套件必须使用 `os.tmpdir()` fixture；P0 探针中已修复项的确定性注入点可以复用，
但断言方向必须转为「安全性质成立」。不得用静态 junction 用例代替最终 writer 竞态，
也不得因事务或原生能力失败而降低断言、静默 skip 或吞异常。

`tests/p1-native-module-resolution.cjs` 由 `test:p1-closeout` 进入同一 canonical 链，
按历史耗时分配到 Windows 分片。async/sync 各用独立 Node 子进程与 TEMP `PSModulePath`，放入导出
`Add-Type` 的模块及同名系统模块 fixture；固定系统 manifest 导入后不得出现环境模块
导入标记。断言真实 capture/read 的字节、hash、truncated、stale writer、create-only
碰撞拒绝、sentinel 不变及后续读取恢复，不用耗时阈值代替模块身份判据。

`tests/html-artifact-process.cjs` 的有界结构观察器默认保持生产 bootstrap、helper
与 stdin 请求字节原样，仅记录实际 spawn/error、写入完成/背压、输出字节数和 HTTP
时序，不记录 PID、路径、payload 或错误正文。`spawn` 表示调用边界，`spawned` 才是
子进程创建事件；write 完成也不证明 helper 已处理请求。失败时保留首次时间线，并在
清理末尾追加同一有界时间线，以观察迟到输出。需要 PowerShell 内部阶段诊断时，显式设置
`PI_GUI_HTML_PROCESS_NATIVE_STAGES=1`；该模式会改变命令文本，只作定位证据，不能作为
未插桩产品的启动性能证明。两种模式保持同一超时、生产调用链和断言；IPC 256 项、
stage 32 项和 stderr 固定标记过滤上限不变。

P1 收尾的 `tests/secure-files-transport.cjs` 与 `tests/p1-session-budget.cjs` 同样由
`package.json` 生命周期进入 canonical 链。前者用确定性 helper fixture 验证 hang、
crash、EPIPE、错 ID、输出超限、取消、队列背压、迟到响应、派发前 owner 复核与熔断；
mock clock 另验证默认 30 秒 idle、1024 次请求边界、remaining lifetime 定时器、
timer 尚未执行时的 dispatch 到期拒绝，以及 busy 跨 lifetime 仅完成当前一次。
真实父子 Node 用例另验证 idle 自然退出与 helper stdin EOF、busy timeout、writer
unknown 等待延迟退出，以及显式 close 等待真实 child close。
读取 raw-v1 另验证逐字节碎片、正文 LF/CR/NUL、空行与混合失败、非整数/负数/重叠偏移、
总长度不符、错误格式、header/body 超限、截断/多余字节及未完成正文的取消/关闭。
scopes-v1 验证相同目录值的单消息去重、完整值还原、非法/越界引用与字段冲突；真实
native 回归同时验证逐项不同的 expected target 仍独立拒绝、逻辑展开预算及后续恢复。
后者用真实会话结构验证 4/6/7/8 MiB 读取、正文首中尾搜索、历史展示、批量字节预算
及传输失败后缓存恢复。容量回归必须断言实际返回字节、内容 hash 和 truncated，
不能只断言调用了读取接口。writer 故障回归同时检查真实文件/index 状态、锁清理和
不自动重放，不能假定 timeout 意味着未提交。

同一 `test:p1-closeout` 生命周期还登记摘要双批与搜索首批预取回归：摘要使用 257 个
真实形状会话，覆盖相同 native UUID 的标题副作用顺序、失败批、stale 补读和后续
恢复。其调度用假 helper 必须返回当前协议的 `complete`、read-tag witness、
`readState` 和绑定实际字节 SHA 的 `readVersion`；缺失或错误证明按整批未确认拒绝，
不得发布该批标题或改走未验证标量读取。窗口变化补读须复用原 leaf witness。
此套件只证明调度和协议消费，真实 Windows native 内容资格由相邻专项证明。
搜索用真实 Windows native 验证命中/未命中、Runtime 结果余量、实际字节
预算，以及 summary 前后 leaf/parent/root 替换。断言包括完整响应 hash、实际返回
字节和替代对象/sentinel hash，不能仅观察 helper 调用次数。
`p1-search-cache-refresh` 另覆盖 summary 后同一对象追加、同尺寸恢复 mtime 的重写、
serial proof 和替代 leaf/root 拒绝；每次请求都须实际读取 bounded body window，cache
只复用与本次返回字节 SHA、offset、bytes、size 和原授权链一致的解析结果。零字节或
metadata proof 不能恢复旧正文。断言正文 bytes/hash、完整响应、截断预算与后续请求恢复，
不以调用计数代替语义。

`tests/p1-session-read-contention.cjs` 同样经 `test:p1-closeout` 进入 canonical，按历史耗时调度。使用 TEMP 中真实 Windows native R-only oplock，观察原始
请求/响应而不改字节：覆盖窗口内追加触发 break、原授权有限重试及耗尽 unknown、
leaf/root 替换拒绝、预存 writable mapping 拒绝 grant，以及非共享拒绝不重试授权。
断言原 root witness、同一 leaf identity、实际 raw 正文 bytes/hash、summary 与恢复结果，
并核对原文件及 sentinel 不变；非 Windows 明示未运行 native 资格，不计成功断言。
`tests/runtime-registry.cjs` 用 Promise 门固定刷新完成顺序，覆盖 ready/settled 未确认时
保留 child/slot/lease、拒绝 prompt 与允许 Stop，同 generation 较旧 null/reject、换代、
退役/恢复、后续当前证明恢复、重复 ready pending、独立生成错误和有界标题资格兑现。
另覆盖工具/配置 admission 等待期间刷新失败，最终同步 `beforeSend` 拒绝且零实际发送；
Stop 继续使用独立路径。
原拒绝追加的红点见 [I-READ-INTERFERENCE 历史证据](audit-evidence/pi-gui-2026-12/p1-filesystem-acceptance.md#最终重跑暴露-native-reader-拒绝合法追加i-read-interference)。
本轮资格同时验证 reader 的实际返回内容和独立 Pi 形状 child 的合法追加 bytes/hash、
零 EBUSY、同尺寸恢复 mtime 的重写、截断以及不完整 JSONL 尾部的 unknown 与恢复；
不能仅断言子进程仍存活。纯 read witness 不得进入 writer，Classic/project 变更前须以原
身份提升为严格 witness，重验同一读取内 header/cwd；最终 writer 竞态断言全部保留。
这两层分别验证文件读取和 Registry 状态；定向通过不代表完整压力测试、打包资格和
精确 HEAD canonical CI 已完成，最终数字以本轮验收记录为准。

业务 locator 迁移为异步后，真实副作用前必须同步重验原业务身份。Planner/侧栏
复用 sessions 的 Classic switch scope，测试同项目 session epoch、restart、A→B→A、
changing 与最后同步回调造成的 owner 变化，并验证旧请求零 RPC；编辑恢复覆盖 await
返回的额外 microtask 与逐项资源清理之间的换代；Runtime branch 定位用生产 adapter
验证 normal/branch 模式固定、owner、retired 和 dispose，不能仅用 fake adapter 证明。

性能对照使用同机器、同 fixture 比较 P1 前、原 P1 与整改后三组代码，记录实际结果
数量、helper 启动/操作次数及事件循环延迟。读链语义失败应明确记录，不能把丢掉
会话之后更快的耗时当成性能改善。性能专项不引入摘要索引、倒排索引或授权缓存。
两份 opt-in `scripts/audit-p1*-performance.cjs` 的 cold 观测等待须超过当前 30 秒 helper
idle 租约；旧 2.1 秒只适用于旧 2 秒租约，不能据此将新版本热 helper 写成 cold。
旧报告仍按当时源码 hash/runner 与冷态定义解释，不因修改脚本而追溯重标数据。

打包 `app-check` / `exe-check` 通过真实 HTTP 的既有有界 readiness 窗口，同时断言
`piRunning=true` 与私有 RPC `bridgeState=ready`。HTTP 已监听可以合法返回 starting，
异步安全准备尚未 spawn 子进程，不能用第一个 200 响应代替生命周期确认。保持断言数量、
原等待期限和失败状态拒绝，不为此阻塞产品 HTTP、提高 timeout 或绕过 RPC 启动链。

P15 的 `tests/extensions.cjs` 使用 `os.tmpdir()` 中的 Pi 目录和假 RPC，覆盖发现、
作用域、重复、坏 metadata、缺失 package、路径越界、command 关联、未知工具、
状态区分、重启与项目隔离、错误脱敏和不支持的写操作。P15-Fix 增加目录 manifest、
settings 目录解析、override 优先级、package filter、空 filter、manifest glob 与路径保护
的 parity fixture，以及纯 helper 直接测试（包括空 manifest 与 filter 回退的源码差异）。
符号链接 fixture 若无系统权限会跳过并单独报告，不计入通过数量。`tests/smoke.cjs` 检查
扩展页「已安装」的列表与详情渲染。它们不启动真 Pi、不安装包、不访问网络。
Pi RPC 没有 tool registry，真实 tool 来源需要上游新增可验证接口后才能做 live 对拍。
（P20.5 在 **0.99.1** 上再次确认、P20.6-Fix 在 **0.99.2** 上第三次确认：
33 条 RPC 命令里没有一条返回已注册工具清单，`rpc-types.d.ts` 两版 diff 为空。
`tests/pi-version.cjs` 把这条钉住了。）

`npm test` 包含全部默认自动化套件；当前叶子数量和分组以 `--validate` 从 `package.json`
展开的结果为准，耗时与执行状态以当次运行记录为准。
[CI 性能优化审计](ci-optimization-audit.md) 记录当时的资源边界与优化背景，不是当前数量或耗时的证明。

> `daily-use`（P24）是**纯逻辑**套件：快捷键注册表、行内 `/` 命令注册表模型、状态文案。
> 它不碰 DOM、不碰网络、不碰真 pi —— 所以这些规则在任何机器上结论都一样。
> DOM 行为（行内菜单真的能开、草稿真的落盘、状态条真的渲染）在 `smoke` 的 P24 / P36 段，
> 快捷键设置与真实排版在 `shortcut-settings` / `shortcut-electron`。

> `reliability` / `interactions` / `port-owner` 是早期套件，只打印
> `X: passed`、不报条数（断言失败就直接抛）。**没有数字不等于没有断言**，
> 所以别拿这张表去推「总共有多少条」—— 那个数字看 `npm test` 的实际输出。

`workflow-relations`（P7）测的是任务 ↔ 会话 / 任务 ↔ 文件的全部关系语义，
见 [workflows.md](workflows.md)。它和 `planner` 一样全程 `os.tmpdir()` + fake adapter，
**不 spawn 真 Agent、不联网、不消耗额度** —— 所以能进默认 CI。

`attempt-lifecycle`（P8-B）测的是 retry / cancel / stop / shutdown / restart 对**历史**的影响：
允许重试的状态表、Retry = 新 attempt 而不是重写历史、每次 attempt 的
session/files/snapshot/outcome 各自独立、终态 Plan 重试后能再次执行、
下游重新评估且历史保留、取消与关闭只形成一条记录、硬崩恢复补的那条「结论明确、
细节留空」、以及 A→B 的核心 E2E。

它的 **G 段**（`G. Active Plan 的生命周期操作作用于 active.plan`）测的是运行期所有权：
计划仍 active 时 retry 已完成的任务被拒（`plan-active`）且**不会自动执行**；
cancel / skip 一个尚未开始的任务时改的是 **Scheduler 的 `active.plan`**，所以在
Scheduler 收尾整份写盘之后**改动仍然在**（不会被冲回 `pending`），并且那个任务
**从未被执行、不产生假 attempt**；非 active 时 cancel / skip 的行为不变。
这几段的判据都刻意用「Scheduler 收尾之后磁盘上的状态」，而不是「接口返回了什么」
—— 原来的缺陷正是「接口返回 ok、磁盘随后被覆盖」。

`reviews`（P8-A）测的是人工审阅的数据契约：归一化与旧数据兼容、`verificationSnapshot`
的冻结时机、审阅资格（成功可接受、失败/取消/中断不可接受、运行中不可审阅）、
按 attempt 精确定位、`revision` 冲突（含**真的并发**两个请求只允许一个成功）、
持久化与清除、重试不覆盖历史、计划编辑不擦审阅、跨项目 403、隐私，
以及写盘失败必须如实报错。同样全程 fixture。

`review-gate`（P11 / P12，217 条）测**人工验收门控**（可选的工作流策略）：把审阅从「事后记录」
升级成「下游要不要等」的条件。同样全程 fixture（真 git + fake adapter，不 spawn 真 Agent）：

- **A / B 段**（纯函数）：`reviewGateState` 只看**最新一次成功** attempt 的 review
  （**旧 accepted 不跨 Attempt 继承**）；`dependencyStateOf` 的原因与优先级 ——
  **执行失败 > 等人工验收**，上游真失败了绝不能说成「在等验收」。
- **C / D 段**（端到端）：门控真的挡住调度（下游 `blocked` + `waiting-review`，
  Plan `paused`）；accepted 之后下游变 `ready` 但**不自动执行**；多级门控；
  无门控时行为与旧实现完全一致；最后一个 gated 任务没被接受时 Plan **不能**
  `completed`，接受之后 `completed`，再改回 `needs_changes` 又退回 `paused`。
- **E 段**：Retry 之后门控**重新关上** —— Attempt1 的 accepted 不被沿用，
  Attempt2 成功 + pending 时下游重新 `blocked`。
- **F 段**：Verification 结果（跑过 / 通过 / 失败）与 `changeEvidence` 都**不参与**门控；
  failed / cancelled / skipped / interrupted 的依赖者各说各的原因，**不冒充**「等验收」；
  老 Plan 缺字段 → false，schemaVersion 不变。
- **G 段**：revision 冲突与写盘失败都**不改变 DAG**；`PUT Plan` 可开/关门控并**就地重算**
  下游；重启后从持久化 review 重算；跨项目审阅被拒。
- **H 段**：门控字段里只有任务 id 与稳定枚举，没有可注入的内容（标题是不可信文本）。
- **I 段（P12 · Blocker A）**：`required` 把「有没有成功产出」和「有没有过」分开 ——
  失败 / 取消 / 中断 / 跳过 / 还没跑 → `required=false`，于是这些**不进「等验收」**：
  gated 任务跑失败时 Plan 是 `failed`（或与**无门控的同构计划完全同态**的
  `paused + dependency-blocked`），`workflowReason` 不是 `waiting-review`，
  `reviewGateSummary.waiting` 不算它。`status=success` 却没有成功 attempt 的老数据
  仍按等验收处理（不静默放行下游）。
- **J 段（P12 · Blocker B）**：真并发窗口（A 立刻成功、X 拖住 session、B 依赖 A）——
  运行中把 A 标 accepted 后，**这一轮**不启动 B（attempts 仍为 0），
  无关的 X 照常跑完，Plan 落 `ready`，用户再点开始才执行 B → `completed`；
  反向（accepted → needs_changes / pending）则回到 `blocked + waiting-review`。
  还断言 accepted 没被 Scheduler 的整份写盘冲掉。
- **K 段（P12 · Retry × Barrier，22 条）**：真并发的**第三条**路 ——
  A 成功 + 已验收 → **Retry A** → A 回到 pending（attempt1 的 accepted 留在历史里）
  → session 开始 → A 的 attempt2 成功、在窗口里被 accepted。
  老判据 `enabled && !satisfied` 在 session 开始时**看不见**这道门，
  于是这一轮把下游跑掉；修好后下游 **attempts=0**、Plan 落 `ready`，
  用户再点开始才跑 → `completed`。顺带钉住 Retry 只动当前态、
  两次 attempt 的 review 互不污染、验收确实发生在 session 进行中。
- **L 段（7 条）**：`reviewGateSummary` 三个数各数什么 ——
  `satisfied` 只数 `required && satisfied`（「当前失败 + 历史 accepted」= 0），
  `waiting` 只数 `required && !satisfied`；老数据 `success` 无成功 attempt 仍算 `waiting`。
- **M / N 段（12 条）**：barrier 的两条边界 —— 多级门控（中间那道门是在 session 里
  通过的，最后一级也不自动跑）与多上游（只记没通过的那个，已验收的不挡人）。
  这两段**修复前后都绿**，是钉住不是反证。
- **O 段（21 条）**：判据矩阵。`shouldCheckpointGate()` 的 14 种输入（disabled /
  成功四态 / Retry 后的 pending / ready / failed / cancelled / interrupted / skipped /
  running / 没跑过 / 老数据），加上 `gateCheckpointsFor()` 直接断言 **checkpoint 的
  内容**（`{downB: ['gateC']}` 这种），把「下游跑没跑」的端到端反推换成看得见的表；
  还断言 `reviewGateState` 的历史语义**没被改**（Retry 后仍 `satisfied=true, required=false`）。

> **守卫验证过会红**：把门控判定临时退回旧行为（忽略门控 / 拿**第一次**成功尝试），
> 本套件 **27 条**失败 —— 包括「下游直接跑掉」与「旧 accepted 被沿用」这两条 blocker。
>
> **P12 的两条 blocker 同样验证过会红**：拿这份测试跑**改动前**的实现 → **23 条**失败
> （I 段 19 条 = Blocker A，J 段 4 条 = Blocker B，其中「B 在这一轮被自动执行掉了」
> 是那条正主）。
>
> **Retry × Barrier（本轮）的反证也先跑过一遍**：测试先加在**改动前**的实现上 →
> `review-gate` **188 passed / 7 failed** —— 4 条是正主（K14「downB 这一轮被自动执行
> 掉了」+ K17 / K18 / K20，Plan 直接跑成了 `completed`），2 条是 C2 汇总
> （L1 / L6：把「当前失败 + 历史 accepted」算进 `satisfied`），1 条是我夹具写错
> （L4 把从没跑过的任务设成 `status=success`，撞上 §5.9 的老数据例外，改回 `pending`
> 后按设计通过）。同一份测试跑 `smoke` → **808/809**（G17 显示「门控已通过」）。
> 改判据之后：`review-gate` **217/0**、`smoke` **809/809**。

`smoke` 里的 **P11 / P12 段**（17 条）测门控的**前端行为**：`人工门控` 标记与五种状态文案
（含 P12 新增的「执行未成功 · 门控未开始」—— 执行失败时**不能**写「等待人工验收」，
更不能写「门控已通过」：`required=false` 必须排在 `satisfied` **前面**判，
否则 Retry 之后「当前没成功 + 历史 accepted」会被显示成已通过）、
下游「等待人工验收：<上游 id>」、上游失败时**不**说成等验收、Plan 顶部那句
「已暂停：等待人工验收」与门控汇总、任务上的勾选框（默认状态 + 勾选后保持）、
以及恶意 task id / 上游 id 全部按纯文本渲染。

`smoke` 里的 **P13 段**（39 条 = 主体 29 + 收尾 10，`smoke` 从 809 涨到 848）测
Planner 的收敛行为 —— 界面状态全部是 **runtime 推导 / 前端内存**，一条都不落盘：

- **下一步**（`derivePlanAttention`，纯函数）：七个分支各给一条断言
  （验证在跑 → 执行中 → 失败 → 被阻塞 → 等验收 → 收尾 → 可执行），一次只有
  **一个**主焦点，次级信息进第二行（「另有 N 个任务等待验收」）；
  给 CTA 的只有 `ready` / `focus-task` 两种，`running` 与收尾态**不给**按钮。
- **Attempt 默认只展开最新一次**：旧的收起但**内容仍在 DOM 里**；折叠头是真
  `<button>` + `aria-expanded` + `aria-controls`；展开/收起记在 `attemptOpen`，
  重绘、切计划、SSE 事件都**不许**把它改回去（Blocker 2）。
- **交互必需优先于默认**：审阅草稿 / 正在清除 / 独立验证在跑的那条**强制展开**
  （Blocker 3），用户显式收起**也认**（用户选择 > 交互必需 > 默认）。
- **focus 到 attempt**：`openPlanner({planId, taskId, attempt})` 打开面板就展开
  那一条老尝试并滚到视口内（Blocker 4）。
- **Review 草稿跨折叠不丢**：折叠头在 DOM 里、编辑态在 body 里 —— 收起后再展开，
  输入框与文字原样回来；切换计划 / 关面板才丢（**没保存的不该被持久化**，§四十五）。
- **§二十九文案**：`required=false` 且任务还是 `pending/ready/blocked/running` 时写
  「尚未产生新结果 · 门控未开始」（还没跑过 ≠ 执行未成功），真失败/取消/中断/跳过
  才保留 P12 那句「执行未成功」；`no-successful-attempt` 分支不动。
- **动作层级**：等待人工验收时任务上的主动作是「验收结果」（不是 Retry），
  执行结果 / 证据 / 打开会话都排在它后面；点它会跳到该 attempt 的审阅编辑器。
- **P13 收尾 A：runnable 的口径**（A10–A12）：`有 N 个任务可以执行` 的 N
  **只数 `status === 'ready'`** —— 断言写的是**精确文案** `有 1 个任务可以执行`
  （夹具 = A ready + B pending(dependsOn A) + C success）；`/可以执行/` 这种正则
  对旧实现照样绿，等于没测。ready 计划数不出 ready 任务 → 降级 `计划待执行`，
  **不拿 pending 凑数**。反证实测：旧实现（`ready || pending`）跑 A10/A11 红，
  实际输出 `有 2 个任务可以执行`。
- **P13 收尾 B：折叠头的人工验收一格**（B11–B17）：成功三态照实显示
  （`待审阅` / `已接受` / `需修改`）；failed / cancelled / interrupted + `pending`
  **不渲染这一格**（R4–R6，执行状态那一格照常）、失败 + `需修改` 仍显示（R7，
  人为标记不被抹掉）；历史隔离（§二十五）：`pair` 的 Attempt 1 成功·已接受
  不被 `task.status=failed` 改写，Attempt 2 失败不写「待审阅」。断言看
  `.planner-att-review` **元素在不在**（`null`），不是看文字包不包含。反证实测：
  旧实现（`REVIEW_STATE[reviewOf(a).status]`）跑 B14/B15/B17 红，实际输出
  `{"review":"待审阅","state":"失败"}`、`{"cancelled":"待审阅","interrupted":"待审阅"}`。

> **夹具共享的坑**（记在这里免得再踩一次）：P13 段一开始直接拿 `stubPlanReview`
> 测草稿，结果两条断言红 —— 因为**前面的 P8-C 段会就地改这个夹具**（保存审阅、
> 开验证），跑到 P13 时它已经不是原样了。现在 P13 用的是进程启动时拍下的快照
> `stubPlanDraft`。**看数据被改过没有，别信「我这个段没改它」。**

`smoke`（`npm run test:ui`）里的 **P8-C 段**（63 条）测人工审阅的**前端行为** ——
后端契约已经有 `reviews` 覆盖，所以这一段只测界面怎么解释它：

- 三种审阅态的文案；状态**带文字**不只靠颜色；失败 / 取消 / 被中断
  **只有「需要修改」**；运行中的那一次不给审阅操作。
- 点状态按钮只进编辑态、**不发请求**；说明 `maxlength=1000` 与字数反馈；
  保存带上 `expectedRevision`（夹具里是 3，用来证明它**不是写死的 0**）。
- 保存**不顺手重试任务**（只允许 `PUT …/review`，没有 retry / cancel / skip）。
- 清除走**同一个** API（`status=pending`）且先确认。
- 保存失败显示**后端原话**、输入不丢、按钮变「重试」；
  冲突显示「已在其他窗口被修改」+「重新加载」、**本地输入不丢**、
  **不自动重试**（只发一次请求）、不 last-write-wins；
  「重新加载」只重拉一次 plan detail。
- 验证快照三种情形（`command` / `description` / 无快照 + 「当前任务验证要求」）
  与「尚未独立确认」；全卡片**不出现**「验证通过 / 已验证」字样。
- 当前 diff 的**两个分支**：把 Git 工作区状态打桩成「只有 mod-0 还有差异」，
  于是「给按钮」与「已无该文件的未提交差异」都被真的断言到。
- 说明的 XSS：`<img onerror>` / `<script>` / `<svg onload>` 一律按纯文本渲染，
  **DOM 里注入节点数为 0**。
- Plan 汇总的**最新一次 attempt 规则**与分母（失败 / 取消 / 被中断不进「待审阅」）。
- **stale 守卫**：保存还没回来就切项目（`S.workspaceGeneration++`），
  响应回来后**界面零变化**，别的 attempt 也不受影响。
- **收口两项**（P8 最终验收的 blocker）：
  * 汇总把 `interrupted` **单列**成「中断」，不并进「失败」——
    含一条「中断为 0 时不显示『中断 0』」的断言（换一个没有 interrupted 的
    夹具真的重画一次），以及「明细里仍写『被中断』」的对照断言。
  * 切项目之后旧面板的临时状态被清理：**不留永久「正在保存…」**、
    旧面板被收成提示且**没有可点的审阅控件**；再加一组**实例隔离**断言 ——
    旧面板的响应回来时**不会关掉后来打开的新 Planner**、也不往它里面写提示。
    （modal 只有一个槽位且没有实例 token，所以这条边界必须真的测。）

`verification`（P9，86 条）测 **Pi GUI 自己跑命令**这件事。绝大多数用**注入的假
`runShell`**（确定性、不 spawn 真进程），只有最后一节故意用真 shell 跑一条无害命令，
证明那条路真的通：

- 跑起来、拿到真结果：启动先落盘 `running`（结论字段一律为空）→ 结束写
  `passed` / `failed`，退出码 / 耗时 / 输出摘要齐全；命令起不来与超时都算 `failed`
  并说明原因（不冒充「跑失败了」）。
- 输出上限：落盘摘要截到 2000 字符、**保留末尾**、带 `truncated`，
  并断言计划文件实际大小仍在 KB 级。
- 准入拒绝（`code` 是契约）：`no-command`（含「只有 description」那条独立措辞）、
  `attempt-not-found`、`invalid-cwd`（目录不存在 / `../` 逃逸）、`workspace-stale`、
  `no-project`、`plan-active`、`already-running`。
- 收口：停止 → `interrupted`；优雅退出 → `interrupted` 且退出之后回来的结果
  **不会**把它改写；硬崩 → `recoverAll()` 才翻；**普通 `load()` 绝不翻**
  （否则前端轮询会把正在跑的那次标成中断）。
- 不变式：验证**不改** `task.status` / `outcomeStatus`、不自动 Retry、
  验证通过不把 `needs_changes` 改成 `accepted`、验证失败不改写 `accepted`。
- Retry：旧 attempt 的验证结果原样保留，新 attempt 默认没有，两者命令各自独立。
- **两个写者**（三组）：验证跑着时保存审阅 → 两边都在；已有验证结果时保存审阅 →
  验证结果不丢；Scheduler 整份写盘 → 验证证据不丢。
  最后一组**验证过会红**：去掉 `mergeExternalAttemptState` 里那行合并，它立刻报 `null`。
- 重复验证是**替换**不是追加；老计划（没有该字段）读得出来且照常能验证；
  `schemaVersion` 仍是 1。

`smoke` 里的 **P9 段**（27 条）测验证的**前端行为**：有命令才给「运行验证」、
只有 description 不给按钮、四种状态文案（都带文字）、命令 / **执行目录** / 退出码 /
耗时 / 输出摘要、长命令与长目录有 `title`、**输出与目录都按纯文本渲染
（XSS 注入节点为 0）**、点运行/停止调对接口、被拒绝时显示后端原话、
**老 attempt 的 fallback 有明确说明**（不冒充冻结记录）、切项目后旧响应不写界面，
以及**验证在跑时的动作锁**（开始执行 / 保存修改 / 删除计划 / 重试 被禁用 +
把原因写出来，锁释放后恢复）。

**验证在跑时的排他（P9 收口）** 在后端由 `verification.cjs` 的 **L 段**（49 条）盯：
计划在跑时**任何** Plan 的验证都拒绝（含「同一个 workspace 的另一个 Plan」）、
同一 attempt 连点是 `already-running`、另一条是 `verification-active`、
反向闸门（Scheduler / Retry / PUT / DELETE / 切项目）、**Review 保存仍允许**、
以及各种收尾（通过 / 失败 / 起不来 / 超时 / 中断）之后**锁都释放**。
`M 段`（32 条）盯 **cwd 快照**：attempt 开始时冻结、改 task 不影响旧快照、
Retry 冻结新值、两次互不覆盖、老 attempt 走 fallback 且**标记来源**、
绝对路径 / `../` / 已删除目录一律 `invalid-cwd`（不退到 fallback 静默跑别处）。

`evidence`（P10，100 条）测**历史变更证据**（attempt 冻结的 Diff），全程 `os.tmpdir()`
上的真 git 仓库 + 注入的假执行器：

- **A 段**（纯函数）：unified diff 切块（带空格 / 带 TAB 的路径、`rename from|to`）、
  numstat 与 diff 文本两条来源合并、上限与截断标记、认不出的值退成默认（不猜）。
- **B 段**（真 git 端到端）：modified / added（untracked 新文件）/ deleted / rename /
  binary；路径一律**项目相对**、证据里**没有**绝对路径与临时目录泄露；
  以及 **dirty 基线**这条 blocker —— 执行前用户已改过时，patch 必须是 `2 → 3`
  而**不是** `1 → 3`。
- **C 段**（冻结，P10 的核心）：执行之后继续改工作区 / 变回 clean / 又产生新 diff，
  旧 attempt 的证据**一个字节都不变**；Retry 后两条 attempt 的证据互相独立。
- **D 段**：采不到证据**不是任务失败**（非 git 项目、没接采集、采集抛错、任务本身失败
  时照采）；**中断与硬崩不伪造** post 快照，如实标 `unavailable` + 原因；
  老 attempt 没有该字段 → 归一化成 `null`（**不假装有 Diff**）。
- **E 段**：四条写盘路径（Review / PUT Plan / Scheduler 收尾 / **Verifier 收尾**）
  都**不许**覆盖已落盘的证据。Verifier 那条刻意制造「验证还在跑」的窗口 ——
  期间把证据写进磁盘，再放行收尾，钉子就是「这几秒里别人写的东西没被盖掉」。
- **F 段**：文件数 / 单文件 / 总量三处上限、截断有显式标记、计划文件没膨胀到失控、
  XSS 载荷**原样**存进 patch（当文本，不做任何编码）。
- **G 段**（防回归）：用同一套组装逻辑喂两种**错误基线**做对照 ——
  「按当前工作区重算」给出 `1 → 999`、「拿 HEAD 当基线」给出 `1 → 3`，
  两者都与 B 段 / C 段的断言**不可能同时成立**。所以那两条断言只要被改坏就必红。
- **H 段**（项目只是仓库的子目录）：另建一个**独立的仓库**（`repo2/project` +
  `repo2/sibling`），当前项目是它的子目录，sibling 的改动由 fake 写出 `../sibling/…`
  模拟。钉住：只采项目内的变化、路径**不带仓库前缀**、sibling 全程不出现、
  只有 sibling 变化时是 `available + files=[]`、dirty 基线仍是 `2 → 3`、
  以及跨边界 rename 的安全降级（项目内 → 外 `deleted`、外 → 内 `added`）。
  ⚠️ 修这条边界时**最容易被忽略的是「只改 `worktreeTree` 不改 diff」** ——
  H 段会红。
- **I 段**（路径契约）：手工篡改的 `path` / `oldPath`（绝对路径 / 盘符 / UNC /
  `..` / 空段 / 超长）一律丢掉那条 evidence file，合法路径原样保留 ——
  并且与 `filesChanged` 用的是**同一个**判据（同输入同输出）。

`smoke` 里的 **P10 段**测前端：两个入口措辞分开（「查看当前 Diff」/「查看本次 Diff」）、
面板写明「之后的修改不会改变这里的内容」、文件默认收起 + 可全部展开、
`unavailable` / 老 attempt **不给按钮也不假装有**、binary / 截断 / 大量文件的说明、
以及路径与 patch **全部纯文本**（XSS 注入节点为 0）。

最后三个里，`version-consistency` 与 `release-artifacts` 是**发版守卫**：
前者管 package / lock / tag 一致与「构建链路里有没有写死版本号」，
后者管发布目录的资产命名、校验和与 P5 兼容性，**外加发布编排的分支表**
（用注入的假 gh 测：已发布必须拒绝、只剩 draft 才复用、核对不过绝不 publish）。
两者都在 `os.tmpdir()` 上跑 fixture，不需要先构建 —— 所以放在默认 CI 里是便宜的。

它们的共同约束（新加测试时要守住）：

- **不联网。** 上游接口一律打桩（`models-api` 自己起一个假供应商；
  `update-check` 把 `fetch` 作为依赖注入，默认测试**绝不**打真 GitHub）。
- **不 spawn 真 pi。** 需要 pi 的地方用桩 rpc，或者把 `PI_BIN` 指到不存在的命令。
- **不碰真实用户目录。** 数据目录、agent 目录、HOME 一律用 `os.tmpdir()`；
  写盘的用例（改 settings、会话改名/删除）**必须**走临时 fixture。
- **不需要模型额度。** 一条 prompt 都不发。
- **不需要显示器。** jsdom 跑前端，打包验证用 `node` 直接跑打包后的 `server.cjs`。
- **不依赖「跑测试这台机器装了什么」。** 要探测外部程序的地方用 **fixture 驱动**
  —— 造一个假的全局 npm 目录、把 `env.APPDATA` 指过去；要验「能 spawn 外部命令」
  就给一个假的 `.cmd` shim，而不是断言「本机装了 pi」。

最后一条是真实踩出来的，值得单独讲（三处都让 CI 红过）：

> **① `tests/planner.cjs`** 原来断言「pi 能被探测到，且能力里有 toolEvents」，
> 而它拿的是 `process.env`。结果这条断言**在开发机上是绿的、在干净的 CI runner 上直接红**
> —— 它测的不是 registry 的逻辑，而是那台机器的状态。
>
> 探测逻辑真正依赖的是 `env.APPDATA\npm\node_modules` 这条路径（`server/agents/cli.js`
> 的 `npmGlobalRoots`），而 `env` 本来就是注入进 registry 的 —— 所以这件事**本来就能测**。
> 现在用 fixture 造出「什么都没装」与「装了 pi + codex」两种世界，分别断言
> `not-installed`、`entry-missing`、版本号、入口类型，以及 `auto` 的解析规则。
>
> **② `tests/app-check.cjs` / `tests/exe-check.cjs`** 同样断言「pi 子进程已拉起」。
> 这里要验的其实是**打包出来的应用还能不能 spawn 外部命令并跟踪它的生命周期**，
> 与「本机装没装 pi」无关。现在给一个假的 `.cmd` shim（`PI_BIN` 指过去），
> 它只负责活着 —— 断言因此在任何机器上都确定。
>
> **③ 这两个测试还依赖 PDF 固件**，而固件原本只能靠 LibreOffice 转（见上面 B 层的说明）。
>
> ⚠️ 顺带一个坑：本地模拟 CI 时**只把全局 npm bin 从 PATH 里摘掉是不够的** ——
> 那条路径跟 PATH 无关，`pi` 照样会被探测到，于是模拟是绿的、真 CI 是红的。
> 模拟干净 runner 要把 `APPDATA` / `LOCALAPPDATA` 也一起指走。

## 三、CI 里跑什么

这里列出三条测试/发布路径；签名 workflow 的用途另见 [code-signing.md](code-signing.md)：

| workflow | 触发 | 内容 | 为什么这样分 |
|---|---|---|---|
| `ci.yml` | main push、PR 到 main、手动 | `test-plan` 通过后，七组测试 matrix 与 `build-check` 并行，最终由 `ci-gate` 汇总 | 完整 canonical 检查。每个分片内串行、组间独立 runner；任何组失败、取消、跳过或未执行均不得提供成功 gate |
| `release-check.yml` | **手动**（`workflow_dispatch`） | 始终运行完整 `npm test` 和 App/SEA 打包检查；可选 installer job 再构建并验证 portable/安装程序与正式资产 | 不创建 Release；安装验证以手动输入 `installer` 为条件，默认 true，实际耗时以运行记录为准 |
| `release.yml` | **推送 tag `v*`** | 精确 SHA 的 main push CI 证明 → `release:check`（含 `--ci-sha`、`--with-installer`）→ 已验证资产 → 独立 publish job | 正式发布复用已成功的完整测试证明，其余验证和 draft/上传/发布守卫见 [releasing.md](releasing.md) |

三者调用的是**同一套 npm 脚本**，没有各自手写构建逻辑 ——
`release.yml` 更是直接调那一条 `npm run release:check` 入口。

`build-check` 先重建，再由 `test:app` 启动包内后端、`test:exe` 启动 SEA 验证运行行为。
Electron 界面需另行实测。安装和便携版由启用对应选项的手动检查或正式发布工作流验证。
[独立 Visual Replies 安全专项](../.github/workflows/visual-replies-security.yml)仅手动触发，不能替代默认链。

### Node 版本：产品最低 22.19，CI 固定 24.22.1

`package.json` 的 `engines.node` 是 **`>=22.19`** —— 这个下限由依赖链决定，
不是随手定的：

| 来源 | 要求 | 说明 |
|---|---|---|
| `pi-coding-agent`（被 GUI 驱动的那个 pi） | `>= 22.19.0` | 装 pi 本身的要求，也是这里的下限来源 |
| `pdfjs-dist` | `>=22.13.0 \|\| >=24` | **运行时依赖**，PDF 抽取用 |
| `electron` / `@electron/packager` 等 11 个 | `>= 22.12.0` | 开发依赖（打包链路） |

取其中最严的一条 ⇒ **22.19**。

CI 固定 Node **24.22.1**，与当前开发机一致（2026 年 10 月 Node.js 安全修复版本）。Node 22 已从持续集成移除，不再作为
每次提交的兼容性门；这不改变 `engines.node >=22.19` 的产品声明。原因是 Electron、
pdfjs 和开发依赖仍允许该下限，而移除 CI 覆盖本身不构成提高产品最低版本的依据。
Release 与 Release Check 也固定 24.22.1。手动 Release Check 仍完整串行测试；
正式 Release 复用同一 SHA 的成功 main 完整 CI，不再重复这次 `npm test`，证明缺失或失败即阻断。

## 四、不进默认 CI 的测试

### D. 真 pi 验证

| 命令 | 要真 pi | 会发 prompt | 说明 |
|---|---|---|---|
| `npm run test:skills-live` | ✅ | ❌ | 拉起真 pi 用真 `get_commands` 对拍；启动 6 次 pi，约 2-3 分钟 |
| `npm run test:reliability-live` | ✅ | ❌ | 异步链路与状态审计的真机对拍 |
| `npm run test:inject` | ✅ | ⚠️ 会发一条 `ping` | 断言点在 provider 请求**之前**（扩展在 `before_agent_start` dump 系统提示词），但严格说仍可能产生一次极小的模型调用 |

**为什么不进 CI**：CI 里不装 `pi-coding-agent`（它是被 GUI 驱动的外部程序，
不是这个仓库的依赖）。装了也会让每次 push 多花几分钟，还会因为模型调用产生额度
消耗 —— 而这三条要验的是「pi 真的会那样应答」，属于**发布前 / 改动协议相关代码后**
才需要跑的验证。

### C. 安装程序

`test:portable` / `test:installer` 需要先 `npm run build:installer --zip`，
而 `build:installer` 需要 **NSIS 的 `makensis`**（本机是从 electron-builder 的缓存里
白捡的，见 `scripts/util.mjs` 的 `findMakensis()`）。GitHub 的 windows runner
不预装 NSIS，要现装。

因此它们放在**手动触发**的 `.github/workflows/release-check.yml` 里，
并且可以用输入项关掉（`installer: false`）。

`test:installer` 会真的安装、建快捷方式、启动一次、再卸载。runner 是一次性虚拟机，
所以这是安全的；但它比 CI 慢一个量级，不该挂在每次 push 上。

> ⚠️ **受限环境里 `reg.exe` 会被安全策略拉黑** —— 那时 4 条注册表断言
> （以及解析不到桌面目录时的桌面快捷方式断言）会被**跳过**，而不是误报失败；
> 跳过的条目会在输出里逐条点名。GitHub runner 上一般都能跑全。

### E. 界面视觉核对

jsdom **不做布局**（`getBoundingClientRect()` 恒为 0，也不套用外部样式表），
所以「排版对不对」在 `npm test` 里是测不出来的 —— 断言全绿也说明不了问题。

| 命令 | 用途 |
|---|---|
| `npm run harness` | 起视觉夹具（静态托管真 `public/`，`/api/*` 全换成脚本数据） |
| `npm run shots:harness` | 用无头 Chrome + CDP 截图 |
| `npm run test:window` | 窗口状态记忆（关掉再开，窗口不能每次变大一点） |

改了 `public/` 里的样式或布局之后，**必须真看一眼截图**，不能只看测试是不是绿的。

**P8-C 人工审阅的场景**（`shots:harness` 的 11–22）：夹具在
`tests/visual-harness.cjs` 的 `PLAN_DETAIL` 与 `PLAN_STRESS` 里，
**全部是脚本数据，不跑任何 Agent**。它把审阅 UI 的每条分支都摆了出来：

| 场景 | 验什么 |
|---|---|
| `11-rev-summary` | Plan 顶部两行汇总（执行结果 / 成功结果审阅） |
| `12-rev-pending` | 成功 + 待审阅 + 验证要求（`description`）+ 会话 + 当前 Diff 入口 |
| `13-rev-accepted` | 已接受 + 说明 + `reviewedAt` |
| `14-rev-needs-changes` | 需修改 |
| `15-rev-retry-history` | Attempt 1 已接受 + Attempt 2 执行中（运行期不给审阅操作） |
| `16-rev-failed` | 失败的 Attempt **只有**「需要修改」 |
| `17-rev-null-snapshot` | 没有历史验证要求 → 另起一行标「当前任务验证要求」 |
| `18-rev-editor` | 编辑态：状态选择 + 说明 + 字数 + 保存 |
| `19-rev-conflict` | 冲突：本地输入保留、等用户点「重新加载」 |
| `20-stress-long-note` | 压力：1000 字说明 + 20 个变更文件 + 超长路径 |
| `21-stress-many-attempts` | 压力：10 次尝试 |
| `22-stress-narrow-700` | 压力：窄窗口 700px（脚本会打印是否横向溢出，判据是**数值**不是肉眼） |

**P9 独立验证的场景**（`shots:harness` 的 24–30）：

| 场景 | 验什么 |
|---|---|
| `24-verify-never` | 从未验证 ——「尚未独立确认」+「运行验证」 |
| `25-verify-passed` | 通过 —— 命令 / 退出码 / 耗时 / 输出摘要 |
| `26-verify-failed` | 失败 —— 失败输出 +「输出已截断」 |
| `27-verify-interrupted` | 已中断 +「重新运行验证」+ **老 attempt 的 fallback 说明**（黄色、明说证据强度更低） |
| `28-verify-running` | 正在验证… +「停止验证」（且**没有**结果行） |
| `29-verify-long` | 压力：长命令（带满参数）+ 长输出（含超长无空格行） |
| `30-verify-narrow-700` | 压力：窄窗口 700px 下的验证明细 |

> 夹具里 `live` 任务确实有一条验证在跑，所以 plan-1 的那些场景**同时**显示
> 「验证在跑」的动作锁（开始 / 编辑 / 删除 / 重试 被禁用 + 原因写在进度行里）——
> 摆出来界面才是一致的。`29-verify-long` 里那条超长**执行目录**（与长命令、
> 长输出挤在同一张卡片上）是这一轮新加的排版压力项。

**P10 历史变更证据的场景**（`shots:harness` 的 31–37）：

| 场景 | 验什么 |
|---|---|
| `31-attempt-diff` | 历史 Diff 面板：标题 +「之后的修改不会改变这里的内容」+ 路径 + `+n −n` |
| `32-attempt-diff-added-deleted` | 新增（A）/ 删除（D）的类型标记与增删行数 |
| `33-attempt-diff-binary` | 展开二进制那行：只说「二进制文件已变化，不展示文本 Diff」，**没有** patch 块 |
| `34-attempt-diff-truncated` | 展开被截断那行：patch + 文件级「已截断」（面板级另有一处「历史 Diff 已截断」） |
| `35-attempt-diff-unavailable` | 采不到的 attempt：卡片上如实写原因，**不给按钮** |
| `36-attempt-diff-long` | 压力：超长路径 + 超长单行 patch（脚本会打印是否横向溢出） |
| `37-attempt-diff-narrow-700` | 压力：窄窗口 700px 下的历史 Diff |

> ⚠️ **33 与 34 要各自展开对应的那一行再取景**：`shot()` 截的是**整个视口**
> （`Page.captureScreenshot` 不带 `clip`），两行同在一张卡片上、滚动位置又一样时，
> 都是收起状态就会截出**同一张图** —— 那样等于有一条没验。
> `35` 拍的是 attempt 卡片而不是弹层：`unavailable` 时**根本没有**可点的入口。

**P11 / P12 人工验收门控的场景**（`shots:harness` 的 38–45，夹具是 `plan-gate`）：

| 场景 | 验什么 |
|---|---|
| `38-review-gate-pending` | 执行成功但**等待人工验收**（badge + 文案 + 第几次尝试） |
| `39-review-gate-accepted` | 已接受 → 「门控已通过」 |
| `40-review-gate-needs-changes` | 需修改 → 「需要修改 · 门控未通过」 |
| `41-review-gate-downstream-blocked` | 下游「等待人工验收：gated-a」（**带上游 id**，不只写「blocked」） |
| `42-review-gate-plan-paused` | Plan 顶部「已暂停：等待人工验收」+「人工门控 1/5 已通过 · 待验收 3」（`satisfied` 只数**已放行**的，历史 accepted 不算） |
| `43-review-gate-editor` | 任务上的「需要人工验收后再继续下游」勾选框 |
| `44-review-gate-narrow-700` | 压力：700px 下**超长标题** + 门控行 + 下游等待原因 |
| `45-review-gate-retry-pending` | P12→P13：重试排队中 —— attempt1 曾被接受（历史），当前这次还没跑 → 「尚未产生新结果 · 门控未开始」，**不是**「门控已通过」，也**不是**「执行未成功」（§二十九：还没发生的执行不算失败） |

**P13 下一步 / Attempt 折叠的场景**（`shots:harness` 的 46–56，夹具见下）：

| 场景 | 夹具 | 验什么 |
|---|---|---|
| `46-next-action-ready` | `plan-ux` | 下一步：`有 1 个任务可以执行` + **「开始执行」**（唯一给 CTA 的分支）。P13 收尾起 `mustTrue` 检查文案**精确等于**这句话（数量是数出来的，不是写死的） |
| `47-next-action-review` | `plan-wait` | 下一步：`验收 gated-main 的最新成功结果` + 「查看任务」（点名到任务，不写「去验收」） |
| `48-next-action-verification` | `plan-1` | 下一步：`正在独立验证 live · 第 1 次尝试` —— 优先级最高，**压掉**「开始执行」 |
| `49-attempt-history-collapsed` | `plan-1` | 历史默认收起：两条尝试 → `aria-expanded` 依次 `false,true`，旧那条 `body.hidden=true` |
| `50-attempt-history-expanded` | `plan-1` | 手动展开后 `true,true`，展开内容**有实际高度**（不是空壳） |
| `51-attempt-history-10` | `plan-stress` | 10 次尝试只展开 1 条（第 10 次），9 条历史一条不少 |
| `52-attempt-head-summary` | `plan-1` | 折叠头四个维度各占一格：执行 / 验证 `正在验证…` / 验收 `已接受` / 证据；验证在跑 → 强制展开 |
| `53-focus-attempt` | `plan-1` | `openPlanner({taskId, attempt:1})` 新开面板就展开**老那一条**并滚进视口（默认规则会收着它） |
| `54-next-action-narrow-700` | `plan-ux` | 700px：下一步那一行不横向溢出、CTA 仍在视口里 |
| `55-next-action-blocked` | `plan-gate` | 下一步：`处理被阻塞的任务 gated-faildown` —— 「被阻塞」排在「等验收」**之前**，这一支的优先级看得见 |
| `56-attempt-failed-compact` | `plan-1` | **P13 收尾**：失败的 Attempt 折叠头**没有** `.planner-att-review`（结构判据），验证 / 证据两格照常，展开的审阅区仍写「待审阅」—— 收起 ≠ 删状态 |

> 夹具全是**新计划**（`plan-ux` / `plan-wait`），不是改旧的：`plan-gate` 里有一条
> `dependency-failed` 的下游（P11 的场景要它），为了截图好看去动它会把 P11/P12 的
> 断言一起带跑偏。计划列表的顺序就是 `pickPlan(i)` 的下标，**改顺序会打乱所有场景号**。

> **结构判据（P13 新增）**：`shotOf()` 的第 5 个参数 `mustTrue` 是**必须为真的
> 页面表达式** —— 因为「收起 / 展开」在截图和 `textContent` 里**长得一模一样**
> （收起的节点还在 DOM 里，文本照样算进去）。折叠头是不是真 `button`、
> `aria-expanded` 的值、`hidden`、展开后的实际高度，全靠它算出来；任一条不成立
> 就进失败清单、`cdp-shot.cjs` 以退出码 1 结束。P13 收尾先跑红再改的：
> 修复前 `56-attempt-failed-compact` 报 `结构判据不成立 —— 折叠头没有「待审阅」`
> （退出码 1），改完 46–56 全部 ✓。

> **截图的判据不靠人眼**：`shotOf()` 现在会把「被取景的那个元素」打出来 ——
> 矩形在不在视口里、归一化后的文本、以及该场景的关键词齐不齐 —— 并把关键词缺失 /
> 取景中心不在视口内记成失败，`cdp-shot.cjs` 有失败就以退出码 1 结束。
> 所以上面这两张表的每一行都有日志里的机器可查对应物（本轮 38–56 全部 ✓）。
> 判据用「取景中心落在视口内」而不是「矩形完全在视口内」：1000 字说明、10 次尝试
> 这类比视口还高的元素，后者按构造就永远失败。

**P14-A App Shell 的场景**（`shots:harness` 的 57–66，另有 `900/1200/1536-shell-width`）：全局导航与三列布局、多个 Session 及选中态、侧栏折叠、用量摘要和明细、More、Planner / 文件变更激活态、700px 与三档更宽视口。每个场景都检查目标在视口内，并用 `mustTrue` 验证唯一激活项、入口 handler、侧栏显隐和水平溢出；截图留在 `.shots/` 供人工复看。

## 五、发布前验证（F 层）

发布命令、版本准备、tag、精确 SHA 证明、安装与上传校验统一见
[releasing.md](releasing.md)，此处不维护第二份步骤清单。
本机 `release:check` 默认完整测试；正式 Release 仅在脚本证明同一 SHA 的 main 完整 CI
与 gate 成功后复用测试结果。`release:prepare` 的跳过测试模式不构成正式发布证明。

`--with-installer` 会真正安装、启动和卸载应用，只在隔离测试环境按授权执行；
不得以本机已安装的用户应用验证。手动 Release Check 不创建 Release，但仍有安装等副作用。
源码、产物、安装、正常沙箱与原位置升级证据分别报告，不能凭一个环境成功推定另一环境成功。

> ⚠️ **`test:portable` / `test:installer` 必须在 runner 上真跑过一次。**
> 它们的失败模式常常是环境相关的，而本机环境比 runner **更宽松**：
> 仓库与 `TEMP` 都在 `C:`，而 runner 的 workspace 在 `D://`、`TEMP` 在 `C://`。
> 已经因此漏过一次（同盘限制，本机永远不触发）——见
> [development.md](development.md) 的「坑」一节。本机想复现跨盘可以用
> `subst D: <某个目录>` 造一个第二盘再把 `TEMP` 指过去。

## 六、环境隔离（改测试时的硬要求）

测试跑在开发机上，所以**任何一处忘了隔离都会打到真实数据**。已经踩过的坑：

- 为了验证会话改名，对着用户真实项目跑了一次 `set_session_name` —— pi 往他的会话
  文件里追加了一行。**写盘的用例一律用 `os.tmpdir()` 的 fixture。**
- `tests/dev-server.cjs` 一度没设 `PI_GUI_DATA`，于是 `server.js` 把仓库根当数据目录、
  读到了开发机上的 `projects.json`，把上次的项目当初始 cwd，**真的拉起了一个 pi 会话**。
  现在它显式隔离，并且有一条守卫断言「工作目录为空」盯着这件事。
- `tests/planner.cjs` 一度断言「本机装了 pi」—— 见上一节，它让第一次 CI 直接红。

CI 上这些坑大多不会触发（干净检出里没有 `projects.json`、runner 上没装 pi），
但**「靠开发机的偶然状态碰巧不触发」不算隔离** —— 行为必须在任何机器上都一样。
上面第二条与第三条都是**被 CI 抓出来的**，不是靠 code review 看出来的。

## 七、已知风险

1. **部分测试套件硬编码端口**（`tests/*.cjs` 里的 `7791`–`7799`）。
   这些端口落在**某些机器**的 Windows 动态端口范围里 —— 默认动态范围是
   49152 起，但有些机器被改成从很低的端口开始，那就正好覆盖了 7791–7799。
   被别的进程当临时源端口占掉时 `listen` 会报 `EACCES`，表现为随机假红。
   GitHub 的 windows runner 用默认动态范围，所以 CI 上不会撞到；
   但本机如果出现 `EACCES`，需要把端口改成动态分配。
2. **`docs/testing.md` 里的断言数量会随测试增长而过时**。它们只是「这些套件确实
   在断言东西」的量级参考，不参与任何判断 —— 真实数字以 `npm test` 的输出为准。
   不要为同步它们引入脚本生成文档。

## 八、相关文档

- [architecture.md](architecture.md) — 模块地图与数据目录
- [development.md](development.md) — 构建与发版（`test:app` / `test:exe` /
  `test:portable` / `test:installer` 需要先构建）
- [sessions.md](sessions.md) / [planner.md](planner.md) /
  [extensions.md](extensions.md) — 各子系统末尾都列了自己的测试入口
- [reviews.md](reviews.md) / [workflows.md](workflows.md) — 人工审阅与任务工作流的
  语义（审阅的**前端行为**测在 `smoke` 的 P8-C 段里，见第二节）
- [security.md](security.md) — 安全守卫由哪些测试盯着
- [diagnostics.md](diagnostics.md) — 诊断快照的采集范围、脱敏与隐私边界
- [pi-compatibility.md](pi-compatibility.md) — 兼容层测什么、升级 pi 后怎么验
- [updates.md](updates.md) — 版本检查测什么、为什么默认测试不访问 GitHub
- [releasing.md](releasing.md) — 发版流程（F 层在哪一步跑、产物守卫查什么）

## 九、P14-B Conversation 视觉验证

`npm run test:ui` 在 jsdom 中验证消息节点与控件语义、Thinking 默认折叠及用户选择在流式结束后的保留、工具详情与状态文字、多附件、Minimap 的当前项。jsdom 不计算真实布局，因此它的 class 或 `aria-expanded` 结果不能证明用户看到了什么。

启动 `npm run harness` 后运行 `npm run shots:harness`，CDP 在真实 Chrome 中对 69–85 场景截图并运行 `mustTrue` 结构判据：Bubble 的实际右对齐和最大宽度、Assistant 透明背景、Thinking 内容高度、Tool 状态、附件数量与高度、Minimap 定位、长代码的内部滚动，以及 700/900/1200/1536px 的无页面横向溢出。场景 57–68 仍先在原对话夹具上运行。截图保存在被忽略的 `.shots/`。

### Agent 执行过程视觉验收

`npm run test:agent-execution:visual` 用真实 Electron + Chromium 加载生产 `public/` ESM/CSS，由 `tests/visual-harness.cjs` 提供离线脚本事件；不启动真 pi、不调用模型、不写用户会话。它检查任务列表的默认展开、真实计数、长标题换行与折叠保持，Thinking 的默认折叠和增量不收回，工具组的真实次数/状态/默认折叠/单条详情，回到底部按钮的 44px 尺寸、运行四点、悬停箭头、点击只滚当前容器，以及深浅色、700px 和 Runtime A/B 会话隔离。截图、`report.json` 与交互录制写入 `.shots/agent-execution/`；该专项不属于无桌面 canonical，视觉证据仍以真实截图为准。

## 十、P14-C Composer 视觉验证

`shots:harness` 的 86–104 场景覆盖空态、单行、三行、textarea 达到高度上限、单/多/解析中附件、拖入态、Model/Thinking/Context 弹层、运行态 Stop、无项目锁定视觉夹具、700/900/1200/1536px、700×600，以及长 URL/路径/中文。`mustTrue` 检查真实矩形：Composer 与 `#stream` 同轴且在视口内；CSS 留白变量与实测高度相符；末条消息能滚到 Composer 上方；达到上限时 textarea 内滚；弹层在 Composer 上方且不被裁切；窄屏控件都在容器内且页面无横向溢出。锁定场景只在浏览器测试夹具中模拟已有的禁用状态，不修改项目选择逻辑。

源码与产物按[实际交付入口](development.md)分别验收，完整回归按[测试执行政策](#测试执行政策)执行。

## 十一、P14-D Work Surface 验证

`test:ui` 检查四个一级视图、Rail 唯一激活、Chat 与 Composer 节点身份、草稿/附件/滚动保留、后台流式消息、二级 Modal 关闭后原视图保留和 Surface 容器唯一性。CDP 105–124 场景检查 Planner、Changes、Skills/MCP 的真实 Stage 布局，以及四档宽度和低高度；每张图附 `mustTrue` 结构判据。历史 Diff 仍检查二级 Modal。完整说明见 [work-surfaces.md](work-surfaces.md)。

## 十二、P14-E 中性控件与日用验证

`test:ui` 静态检查交互选择器不再引用旧黄色 token 或已知琥珀色字面量，同时验证成功会话切换、一级视图替换后的焦点及 Tab ARIA 关联。警告色 token 和状态呈现仍保留。`shots:harness` 从 126 起检查真实计算后的按钮文字、背景和边框颜色，覆盖 Chat、Composer、Popover、Planner、Git、Extensions、Modal、Confirm；响应式场景检查 700px、低高度及页面滚动边界。计算颜色只约束交互元素，允许警告、错误、成功、运行和 Diff 的语义色。真实 Electron 窗口仍需单独检查标题栏、拖拽区与原生窗口按钮避让。

Electron 的 `shots:app` 可带 `--size=700x600 --view=planner` 在隔离数据目录启动的打包应用中复核最小窗口、Stage 边界和标题栏；`test:guard` 检查最小窗口与状态恢复使用同一阈值。

CDP 场景 153 使用 701×602 复现 Windows DPI 取整，断言项目侧栏收窄且 Planner 列表与详情上下排列；仅测恰好 700px 会漏掉这一种真实窗口差异。

## P17 Subagent 验证

npm test 串行包含 tests/subagents.cjs（也可 npm run test:subagents）。fixtures 对照 0.73.1 的 SingleResult/WorkflowChildSummary/WaitCompletion，默认完全离线；不安装、不读真实 Agent、不启动真实 child 或 detached runner。UI smoke 验证实际 SSE stale/并发/Stop/Git 防抖/重启确认；真实 Chrome 场景 157/158 检查 workflow 与 background launch。live 人工流程见 [subagents.md](subagents.md)。

Supervisor fixtures 对照同一 revision 的 native-supervisor-channel.ts：status 的 pending 是数字，pending/list 是 public metadata 数组，reply 返回 replyTo/runId/agent。
hostile extra fields 验证 message/root/path/凭据及 raw output 不进入 DOM，包含未知 action、历史、安全降级和 runtime observation reset/stale。
现有 Subagent/Web/Planner 断言保留；真实 Chrome 场景 159 检查 Supervisor 标签、安全 metadata 与 raw payload 排除。

## P18 Pi Memory 验证

npm test 串行包含 tests/memory.cjs（也可 npm run test:memory，236 条）。
fixtures 对照 **pi-memory 0.4.2 的真实 tool schema 与 details 形状**（v0.4.2 tag 与
npm 发布包指向同一 commit `39e6b998`，`index.ts` 逐字节相同），
默认完全离线：不安装 Extension、不装 / 不跑 qmd、不读 `~/.pi/agent/memory`、
不改真实记忆、不联网、不调用模型。

覆盖：7 个真实工具（memory_write / memory_read / memory_search / memory_forget /
memory_restore / memory_status / scratchpad）的识别与生命周期文案；query / match
的边界；`count` / `removed` / `restored` 的真实性（缺字段不写成 0）；
`mode` 只信 result；`needsEmbed` / `embedStarted`；forget 的可恢复语义但
**不显示 recovery ID 与 recoveryPath**；status 的 qmd / collection / embeddings；
敏感字段（path/recoveryPath/dir/preview/content/env/token/apiKey/embedding/vector…）
在投影与 DOM 中都不出现；raw args/details/result 文本不进 DOM；hostile HTML 惰性；
runtime observation 的 generation / bridge run 隔离与 restart 清空；
installed / configured / loaded 三值；历史与实时同一投影、缺 details 降级。
回归：Session Search / Planner / Web / Subagent / Extension Registry / Changes 账本
与 git 刷新都不受影响。

P18-Fix 之后，契约测试还明确覆盖四件事：

- **请求意图 ≠ 成功证据**：`args.target` / `args.action` / `args.date` 只用于
  running 与请求信息；success 文案必须由 result `details` 证明。
  `memory_read` 四个 target、`scratchpad` 五个 action 各有「有证据 → 成功文案」与
  「只有 `{}` → …result unavailable」两条成对断言，`memory_write` 同理。
- **soft-failure（`details: {}`）**：既不误报 success，也不被强行改成 error
  （0.87.0 不传播 Extension 的 `isError`，GUI 只能断言「没有成功证据」；
  **0.99.1 会传播**，但「只认结构化证据」的策略在两个版本下都成立）。
- **`refresh` snapshot mode**：v0.4.2 的 `getSnapshotMode()` 只返回
  `stable` / `per-turn`（`refresh` 是仓库 main 上未发布的第三种）；
  测试钉住 `stable` / `per-turn` 会展示，`refresh` 这类不在白名单的**非空字符串**
  显示 `Snapshot: unrecognized`（不回显原值），字段缺失则完全不显示这一行。
- **history soft-failure 一致**：`memory_read`（`args.target=daily` + `{}` +
  raw `No daily log…`）与 `scratchpad`（`args.action=done` + `{}` +
  raw `No matching open item…`）在历史重建里同样降级为 result unavailable，
  raw 文本（含路径、SECRET、`<img onerror>`、`<script>`）不进 DOM。

UI smoke 的 P18 段落走真实 SSE：并发 id 隔离、逆序完成、`.tl-args` 为空、
不额外刷新 Git、不进 Changes 账本、不发 RPC、Runtime evidence 显示、
切项目期间丢弃旧事件、Stop 收尾、重启清空观察、旧 workspace 的确认框不重启。

真实 Chrome 场景 160/161/162 检查：写入与检索的文案、记忆正文与绝对路径不在 DOM、
recovery ID 与路径不展示、Extensions 页 Pi Memory 设置区的固定命令与真实运行观察。
这一轮同时修了 harness 的失真：真实 SSE 事件带 `bridgeRun`，harness 以前不带，
导致 Extensions 页的 runtimeObserved 在真实浏览器里永远显示「尚未观察到调用」
（fixture 不照真实形状造，把观察链路整条藏住了）。

live 是人工流程（不属于默认 CI，本阶段未执行），步骤见 [memory.md](memory.md)。
没有现场安装与真实模型时不能声称 live 通过。默认测试**不需要** qmd 或任何网络。

## P19 Approval 验证

npm test 串行包含 tests/approvals.cjs（也可 npm run test:approvals，80 条）。
完全离线：不装 permission Extension、不 spawn pi、不读真实 `~/.pi`、不执行 pi 代码；
能力探测跑在 `os.tmpdir()` 造的假 pi 包上。

覆盖：模型的真实字段与边界（缺失 `id` 拒弹、未知 method 拒绝、title/message/option 上限、
`scope`/`action` 恒为 null、`risk` 恒为 unknown、没有持久化决定）；
四种对话框的展示与应答（`confirm` 走统一确认层、`select`/`input`/`editor` 走输入弹层）；
`allowed`/`denied`/`answered`/`cancelled`/`expired` 五种终态；
重放去重（pending 与已结算都不重弹）；陈旧守卫（generation / bridgeRun / switching）；
桥接重启本地作废且**不发应答**；Stop fail-closed 取消并收卡；`timeout` 只收卡不发应答；
恶意 HTML 惰性、额外字段（env/token/apiKey/authorization/cookie/command/rawArgs）不投影；
**不存在「总是允许」按钮**；能力块在 unsupported 时明确说清且没有假按钮；
后端探测三值 + 缺包未知 + 不泄露 pi 包路径；
统一确认 foundation 回归（`confirmModal` / `dismissConfirm` / danger 无 Enter 捷径）。
回归：Session Search / Planner / Web / Subagent / Memory 都不受影响。

UI smoke 的 P19 段落走真实 SSE：统一确认层弹出、只有一次性的允许/拒绝、
重放不重复弹窗、允许走 `extension_ui_response`、已结算不再弹、Stop 取消并收卡、
切项目同步期间不弹新请求、重启清空并收卡。

live（人工，本阶段未执行）：装一个真实的 permission Extension，确认「拒绝」真的让
这次工具调用没有执行 —— 这是唯一能证明端到端拦截的步骤，见 [approvals.md](approvals.md)。

## P20 Browser Use 验证

npm test 串行包含 tests/browser.cjs（也可 npm run test:browser，215 条）。
**完全离线**：不启动 Chrome / Playwright、不联网、不登录任何站点、不安装任何包。
fixtures 对照 pi-browser-harness **0.11.0** 发布 tarball 的 `src/util/tool.ts` 与
`src/domains/*`（tag v0.11.0 与发布包逐字节相同）。

覆盖：全部 **40 个**动作的 start/success/error；`details.ok` 成功证据与闭集 `kind`
（`ok:false` 优先于 pi 的 `isError`；缺证据只显示「结果不可用」，不拿请求参数顶成成功）；
navigate / open_urls 的真实字段；**输入内容与凭据的脱敏**（type / fill / fill_form 的 value、
select 的原始值、`press_key` 的单字符、`handle_dialog` 的 promptText、`http_get` 的请求头）；
**原始页面内容不投影**（execute_js 的求值结果、read_page 的正文与标题、snapshot 的落盘路径、
network/console 的记录、upload/download/pdf/screenshot 的本机路径）；URL scheme 与
query/fragment 拒绝；并发与逆序完成；取消 / 中断不残留 spinner；历史重建与实时一致且不铺
raw JSON；运行观察（发现 ≠ 观察到、重启/切项目/旧 run 清空、最近列表有界）；
Web / Subagent / Memory / Planner 回归；DOM 渲染（含 `outerHTML` 级别的脱敏断言）与
未知工具 fallback；设置区纪律（复用 `restartBackend`、**不假装有审批**）。

`shots:harness` 的场景 **165-browser-activity** 用 `PRIVATE_*` marker 证明输入内容、
页面正文、页面标题、点击到的页面文本、本机路径、上游错误原文都不进 DOM。

真实浏览器验收（opt-in，**不在 CI 里**）：`PI_GUI_BROWSER_LIVE=1 npm run test:browser-live`。
它拉起真的 `pi --mode rpc`（`--no-session` + 临时工作目录），让模型真的调浏览器工具，
把真实事件喂给同一个 `browserActivity`；不带那个环境变量时只打印手工清单并退出 0
（既不会在 CI 误跑，也不会让手滑的人花掉额度）。
**本阶段没有执行真实浏览器验收** —— 见 [browser.md](browser.md#十一验证)。

## P20.5 Pi 0.99 兼容迁移验证

`npm run test:pi-version`（已纳入 `npm test`，**136 条**）—— 完全离线：
不启动 pi、不联网、不读用户的真实 `~/.pi`、不执行任何 Extension。
所有 pi 包都在 `os.tmpdir()` 里现造（**一个「断言这台机器装了什么」的测试都不许有**）。

覆盖：

- **版本真值**：`known` / `unknown` / `malformed` 三态；两种来源
  （`package.json` 优先、`pi --version` 兜底、都没有 → `none`）；畸形版本**不退回**兜底
  （它是有信息的结果）；探测抛错 / 非零退出 / 空输出都降级成 unknown；
  TTL 缓存与 `force` 刷新；`updatedAt` 是 ISO。
- **兜底探测的形状**：命令成形走 `launcher()`（= 与 `rpc-bridge` 同一份
  `formatLaunch()`；POSIX 是 `shell: false` + args 数组，Windows 是命令串 + `shell: true`）、
  有超时、有输出上限。注入的 `run` 能原样收到那份 spec，钉住「两边不是各拼各的」。
- **launch identity（Blocker A）**：明确路径的入口 → 绑到它自己那份包；
  入口不存在 → `packageDir = null`（**旁边躺着真包也不去捡**）；
  裸命令按 PATH / PATHEXT（Windows 先 cwd）解析；没有 PATH → `null`；
  **★ 分叉回归**：`PATH` 指向 A、"常见全局位置"里藏着 B 时绑 A，且版本 / built-in
  探测跟着一起读 A；显式指向 B 时才绑 B；`summary()` 只有枚举与 basename；
  Windows 下切 cwd 会重新解析（缓存按 cwd 分键）。
- **`formatLaunch` 契约**：POSIX 走数组不拼串；Windows 拼串、空 args、`shell: true`。
- **built-in 解析**：用 **0.87.0 与 0.99.1 的真实原文**当 fixture
  （0.87 只有 `llama.cpp` 且 `hidden: true`；0.99 四个且后三个 `replaceable: true`）；
  形状不认识 → `null`，**不返回空数组冒充「没有」**。
- **built-in 能力**：0.99 形态 / 0.87 形态 / 包找不到 三种；`getAllTools` 两版都有
  （**不是新能力**）；RPC 命令表读出来且确认没有工具清单命令；
  **缓存按 cwd 分键**（切项目不会拿到上一个项目的结论）。
- **MCP 三态**：`true` / `false`（0.87 legacy）/ `null`（形状不认识或包找不到）；
  `servers` 永远是空数组（不编造 Server）。
- **`get_commands` ≠ tool registry**：它返回 slash command / prompt 模板 / skill，
  命令表里确实有 `get_commands`，但 `toolListCommand === false`。
- **脱敏**：`mcp.json` 里的 `Authorization` / `env` 密钥 / Server 名 / 配置内容
  一个字节都不进报告；报告里没有 pi 包绝对路径（`piPackageDir` 已移除，
  换成布尔 `piPackageFound`）。
- **schema drift**：缺 `sessionFile` → 记 `missing-field`；未知事件 → 记
  `unknown-event` 但 payload 不进记录；版本源的未知枚举被归一（不回显原值）。

配套更新的既有套件：`tests/skills.cjs` 的 MCP 段（L1–L36，182 → 196）重写成
「0.87 形态 / 0.99 形态 / 形状不认识 / 配置脱敏 / 无项目」五个 fixture；
`tests/smoke.cjs` 的 MCP 标签页断言改成检查新的事实（版本与来源、built-in 清单、
RPC 事实、配置只报存在性）—— 1023 → 1043。

## P20.6 Native MCP 集成验证

`npm run test:mcp`（已纳入 `npm test`，**374 条**，含市场网络策略 / 代理桥 19 条）—— 完全离线：
不启动 pi、不起真实 MCP server、不联网、不 OAuth、不读用户真实目录。
`pi mcp list --json` 与各动作的执行一律注入假 runCli；配置文件全在
`os.tmpdir()`。契约基线 **pi 0.99.2**。`npm run test:ui`（smoke，1051 → **1062**）
另有 MCP 标签页的界面行为（状态横幅、server 行、刷新/移除/添加 wiring、
trust 提示、workspace 隔离文案、unsupported 声明、无凭据字段）与 P15 Extension 页回归。

分组（详见 [mcp.md](mcp.md) 末节）：

| 组 | 内容 |
|---|---|
| **A. cache / workspace isolation** | A 刷新 → 切 B → B 看不到 A 的 runtime；A `replaced=true` → 切 B → B 重新 probe；同 cwd+identity 的 TTL 复用与过期重跑；launch identity 变化不复用；`reset()` 清 runtime + command probe；无 identity 注入时仍按 cwd 隔离 |
| **B. project trust** | 未信任 + project add/remove → 拒绝且 `runCli` 0 次；已信任 → 正常；未信任下 user scope 仍可用；trust 未知 / 抛异常 → fail closed；未信任项目 `.pi/settings.json` 的 `-builtin:mcp` 不影响 native；已信任时正确变 disabled；用户级与项目级覆盖关系 |
| **C. secret API contract** | header value / env value / `oauth` / `auth` / 常见 token 字段 → `secret-input-unsupported` 且不调 `runCli`、不回显值；`bearerTokenEnvVar` 只传名字被允许；success 响应不含配置原文；`mcp-auth.json` 含 token 也一个字节都不进报告 |
| **D. 0.99.2 fixture / schema** | `codemode-deferred` 归一为 `codemode`（含 `toolExposure` 值）；`description` 单行化 + 限长；`auth` 计入 `hasSecrets`；`resources` / `resourceTemplates` / `toolExposure` / `note` 接收与脱敏；`--description` argv |
| **E. unknown enum / schema fallback** | 闭集外的 `state` → `unknown`（不回显原文）；未知 `scope` / `exposure` → `null`；`resources` 只收非负整数；`source` / `command` / `url` / `headers` / `env` / 未知字段一律不取 |
| **F. 回归** | 配置安全解析、入口派生、scope/状态机、list 合并与脱敏、动作 argv 与校验、stale、unsupported、前端语义投影与运行观察 |
| **G. 覆盖受 trust 约束**（Fix-2 A） | trusted 同名 → 用户级 `overridden`；untrusted / unknown 同名 → 用户级继续 active、项目项 untrusted / trust-unknown；trusted 但项目项 invalid → 用户级不被覆盖；不同名互不覆盖；项目文件坏 JSON 不误标；`readConfigs` 本身不产出 `overridden` |
| **H. raw MCP tool name**（Fix-2 B） | `get-user` / `tool name` / `a/b` / `x:y` / `工具搜索` / `emoji-🔎` 不被过滤；控制字符（NUL/CR/LF/C0/C1）被替换、不产生换行注入；纯控制字符名从列表丢但仍计入 `toolCount`；超长安全截断；非字符串丢弃且不 `String()`；`tools` 非数组 → `null`；展示列表 ≤200 而 `toolCount` 是上游数量；`toolExposure` 键同样是 raw name |
| **I. 两层命名边界**（Fix-2 B） | CLI 侧不做 `-`→`_` 归一；Timeline 侧仍按注册后标识符解析；raw 名（无 `mcp__` 前缀）不匹配 → generic fallback；CLI 侧不再导出 tool 名字符集正则；`mcp-activity` 资源工具与 `mcp__` 解析无回归 |
| **J. 上游校验逐条对拍**（Fix-3） | 33 条「上游会拒绝」用例（`args` 非 string[]、`env` 非 string→string、`cwd` 非 string、`timeout` ≤ 0、`description` 非 string、URL 非 http/https、`headers` 非 string→string、`oauth` 各字段非法、`auth` 非法/项目文件禁用、`toolExposure` 非法整条拒、未知 `type`、`sse`、缺 command/url）+ 12 条「上游会接受」用例（防误拒）；namespace 冲突（同文件 / 跨文件 / 同名不算冲突 / 不同名）；超长 server 名上游接受而动作入参拒绝 |
| **J2. 端到端覆盖**（Fix-3） | 截图场景（trusted 项目同名项 `args:[123]` 非法 → 用户级继续生效）；namespace 冲突不覆盖；合法同名项**照常覆盖**（反向证明）；项目文件带 `auth` 不覆盖；用户级自己非法时两侧都如实报 invalid |

**live MCP 测试本轮未执行**（不进 CI）。真机流程（手工）：配一个本地 stdio
fixture server → 打开 MCP 页 → 刷新状态见 connected + 工具数 → 调一次工具见
Timeline 语义行 → logout 清理。不要用真实远端 server，不要做真 OAuth 登录。

## P21-Fix-2 Usage / Quota 验证

`npm run test:quota`（**190 条**，已并入 `npm test`，完全离线）。P21-Fix-2 把这一套从
「有假断言的 83 条」重写成真实契约测试：

- **严格 URL 的 mock**：mock fetch 只认识白名单 URL，其它一律 `throw new Error("unexpected URL")`
  —— 杜绝「mock 不区分 URL」导致的假绿。OpenRouter 只允许 `https://openrouter.ai/api/v1/key`；
  DeepSeek 只允许 `https://api.deepseek.com/user/balance`。
- **NewAPI 两个 endpoint 各返回不同 fixture**，断言两个 URL **各调用正好一次**、
  只带 `Authorization: Bearer`（`New-Api-User` 只在配了 `quotaUserId` 时才带）；
  `hard_limit_usd=100` + `total_usage=2500` → `used=25` / `remaining=75`
  （这两个数是**站点展示数值**，单位未知，见下）。
- **`resetAt` 语义**：`limit_reset="monthly"` + `expires_at=2027-12-31T23:59:59Z` → `resetAt === null`，
  且 `expires_at` 绝不成为 `resetAt`；只有能解析成日期的 `limit_reset` 才保留。
- **DeepSeek 多币种**：CNY 110 + USD 15 → `balances.length === 2`、**不相加**、primary 优先 CNY。
- **缓存身份**：环境变量改值（`$ENV_VAR` 字符串没变）必须重新 fetch；`quotaAdapter` 去掉后
  不再命中 newapi 缓存；in-flight 按身份隔离（A 的慢请求 resolve 不污染 B）；
  `clearCache(providerId)` 真能清掉。
- **错误与脱敏**：401 / 网络错误 / 畸形响应 / 未配置 Key 的文案都是白名单，
  不含 `ECONNREFUSED`、主机端口、路径或响应体；HTTP handler 内部抛异常时只回
  `{ ok:false, error:"额度查询失败" }`。
- **前端 DOM（jsdom）**：`resetUsageState()` 同时清 JS 与 DOM（`uTok/uCache/uCost/uQuota/uPct`
  全部 `—`、进度条 0%、ctx chip `—`）；`beginWorkspaceSwitch` 后旧数字立刻消失；
  session A→B 时会话用量立刻清（`stats`/totals/`lastTurn` 全空）；
  新模型解析不出 Provider 时清旧 quota 且 epoch 失效；多币种渲染不再 `ReferenceError`
  并显示 `¥110.00 | $15.00`；`null → —` 与真实 `0 → 0`；恶意币种字符串只当文本。
- **静态守卫**：P21 相关源码不含 U+FFFD / GBK 乱码标记，也不再有 `fmt(x || 0)` 这类兜底。

删掉的假断言：`check(..., true)` × 3、`check('fixed_malformedRes', true)`、
`/* removed check */`、两处 `console.log(JSON.stringify(...))` 调试输出。

**live 未执行**：只有 `LIVE_PROVIDER_TEST=1` 才可能连真机；默认不计入 CI。

## P21-Fix-3 Usage / Quota 事实收口验证

`npm run test:quota` 现在 **204 条**（+14）。本轮只动两处逻辑与事实文档：

- **NewAPI 不再强制 `quotaUserId`**：没有它也会正常调两个 endpoint（断言 status 为 `ok`、
  两个 URL 各一次、`used = 25` / `remaining = 75`）；默认**不发** `New-Api-User`，
  配了才发（旧部署兼容）。没配 `quotaAdapter` → `unsupported` 且**零请求**；
  没配 `apiKey` → `auth_error` 且**零请求**。
- **NewAPI cache endpoint identity 含 base path**：`https://example.com/api-a` → `api-b`
  必须换身份并重新 fetch（两套 fixture 返回不同数值，证明没有串缓存）；
  `https://example.com/api-b/` 与 `/api-b` 是**同一**身份（命中缓存）。
  OpenRouter / DeepSeek 用固定 canonical endpoint，baseUrl 带路径不影响身份。

## P21-Fix-4 Usage / Quota 单位语义收口验证

`npm run test:quota` 现在 **229 条**（+25）。本轮只动 NewAPI 的单位语义与前端货币符号：

- **后端不再把 NewAPI 数值标成 USD**：`balance.currency === null`、`windows.unit === null`，
  且整个 quota 对象里**不出现** `USD` / `CNY` 字符串；`used = total_usage/100 = 25`、
  `limit = 100`、`remaining = 75` 的数值不变（变量名也从 `usedUsd`/`remainingUsd`
  改成 `used`/`remaining`）。
- **前端 unknown currency**：`currencySymbol()` 只认 `USD → $`、`CNY → ¥`，
  其它/null/undefined/TOKENS 一律**空**；`fmtCurrency` / `fmtBalanceShort` / `fmtMaybeMoney`
  默认单位改为 `null`，不再把未知单位默认成美元。
- **DOM**：NewAPI 的 `{amount:75, currency:null}` + `{used:25, limit:100, remaining:75, unit:null}`
  → 侧栏 `75.00`（不含 `$`/`¥`/`USD`/`CNY`）；Popover 出现「剩余额度 / 已使用 / 总额度」三行
  且带「单位未知」标注，正文里**没有** `$`/`¥`/`USD`/`CNY`。
- **回归**：OpenRouter 仍是 `$8.00`（Popover 有 `USD`、且 remaining 与余额同值时不出现重复行、
  没有「单位未知」标注）；DeepSeek 仍是 `¥110.00 | $15.00` 与 `(CNY)`/`(USD)` 逐条；
  恶意币种字符串现在**根本不进 DOM**（未知单位不加币种标注）。

⚠️ **上游核对边界（如实记录）**：
- **能核实的**：Pi 侧是本机 `@earendil-works/pi-coding-agent@0.99.2` 与其依赖
  `@earendil-works/pi-ai@0.99.2` 的类型定义**逐条读出来**的（wire `Usage`、
  `get_session_stats` 的 `tokens`/`cost`/`contextUsage`、`contextWindow` 而非 `limit`、
  compaction 后 `tokens`/`percent` 可为 null）。
- **取不到的**：`web_fetch` 对本机是阻断的（`raw.githubusercontent.com`、`github.com`、
  `doc.newapi.pro`、`deepwiki.com` 全部解析到非公网 IP），所以 **QuantumNous/new-api 与
  OpenRouter 的 upstream 源码/文档无法直接阅读**。NewAPI 的 `quota_display_type`
  语义（USD/CNY/TOKENS/CUSTOM、`TotalUsage = amount * 100`、CNY 按
  `quota / QuotaPerUnit * USDExchangeRate` 折算）来自本轮任务给出的 upstream 说明，
  检索仅能佐证 new-api 有独立的额度显示单位与货币换算模块。
  **代码方向取安全侧**：拿不到权威单位就不标单位、不猜、不转换 —— 这一侧的结论
  不依赖于该说明的具体细节是否逐字准确。

## P22 / P36 Capability UX 验证

三层，各管一段（**不要把 DOM 断言当排版证明**）：

| 层 | 命令 | 条数 | 量什么 |
|---|---|---|---|
| 纯投影 | `npm run test:capability`（进 `npm test`） | 74 | 四值状态、`null` 不冒充 `false`、built-in 与 Native MCP、unknown Extension、运行观察重置、`restartRequired`、无自动安装、Registry 无特化 |
| DOM（jsdom） | `npm run test:ui` 的「Agent 能力」段 | — | 扩展 / 技能 / MCP 配置三个入口、已安装能力的 setup 在自己包详情内、未安装包仍可从插件市场安装、旧能力状态页与独立「已知能力」说明区不再渲染、Registry 仍可诊断、设置导航不再出现「能力状态」 |
| 拆分边界（jsdom） | `npm run test:agent-capabilities`（进 `npm test`） | 55 | 见下方「三入口拆分」 |
| 真实 Electron | `npm run test:shortcuts:electron` | 104 | 设置导航七组（「Agent 能力」只有技能，扩展在主导航）、快捷键八条、旧命令面板 ID 安全忽略、扩展两个页签 / 技能 / MCP 配置在 1320×820 / 700×600 暗亮布局、共享项目选择器的打开 / 键盘 / Escape 回焦、主导航「扩展」选中态的计算样式（暗亮两套）、两个页面的实测排版（见下方「版式」） |

关键判定（写错任何一条，界面就开始撒谎）：

- **`null` 只显示「未知（无法确认）」**：`tests/capability.cjs` 用「发现失败」的
  Registry 报告钉住 `installed` / `configured` / `loaded` 全是 `null`；
  smoke 那一段临时把 `/api/extensions` 换成 `{ok:false}`，断言详情里是
  「未知（无法确认）」而**不是**「未安装」。
- **Native MCP 不显示 npm 安装命令**：纯测断言 `installCommand === null` 且
  说明里含「没有安装命令」；截图 173 断言详情里**没有** `<code>` 元素、
  也没有任何按钮（一个伪造开关都不给）。
- **built-in 不伪装成普通 Extension**：`builtin:` 前缀 + `pi 内置扩展` 来源徽标 +
  「不由 Extension Registry 的目录扫描发现」；「启用 / 加载」显示**不适用**而不是「否」。
- **unknown Extension 不丢**：registry fixture 里放一个完全不认识的包，
  断言它在扩展页「已安装」里仍在、状态是未知、坏掉的那条带自己的诊断。
- **运行观察随 bridge run 重置**：观察实例在 `bridge_status` 的
  starting / restarting / exited / error / no-project 上清空；换 workspace
  generation 也不沿用（纯测直接对 `createWebObservation()` 断言）。
- **stale workspace**：`tests/agent-capability-pages.cjs` 在 Registry 读取途中与读完之后
  各调一次 `beginWorkspaceSwitch()`，断言列表与计数清空并显示「项目已切换」，刷新后才重读。
- **无自动安装**：四个 `*Setup()` 都声明 `automaticInstall === false`；
  投影层与视图层都不出现 `child_process` / `execFile` / `spawn(` / `node:fs`；
  能力 setup 里没有任意包名输入；插件市场的安装只接受目录里已有的条目，包名由服务端受控清单决定。
- **Registry 无特化**：直接读 `server/extension-registry.js` 与
  `lib/extension-paths.js` 的源码，断言里面**不出现**任何 feature 包名
  （`pi-web-access` / `pi-subagents` / `pi-memory` / `pi-browser-harness`）、
  工具名（`web_search` / `memory_search` / `browser_navigate`）或 `nativeState`。

### 三入口拆分（`tests/agent-capability-pages.cjs`，46 条；含扩展市场 2B 的 4 条）

技能 / 扩展 / MCP 从同一个工作区拆成三个入口后的边界（入口说明见
[agent-capabilities.md](agent-capabilities.md)）。jsdom + 注入的 `fetch`，可以挂起任一请求
再手动放行，所以「迟到结果」是真的迟到，不靠计时器碰运气：

- **静态边界**：三方互不 import、页面只被 `app.js`（能力报告只被 `mcp-settings.js`）引用、
  只经 `api.js` 读各自的接口（无 `fetch(` / `'/api/` 字面量 / 动态 import / 浏览器存储）、
  无模块级可变状态也不写 `S`、市场没有安装路径、导出名在整张图里唯一、样式表各链接一次，
  主导航「扩展」的 `aria-current` 有画出来的选中态、当前会话行同时让出高亮（规则本身；
  真实画面由 `shortcut-electron` 量计算样式）；
- **纯投影**：技能 state / loaded 三值、筛选与计数、未知作用域归入「其他」；扩展事实行
  `null` 显示「未知 / 无法确认」；
- **生命周期**：关闭后 document 监听净增为 0、迟到的清单 / 详情 / 报告不写进页面、
  读取途中与读完后换项目都只给「项目已切换」提示（不自动重读）、确认框在换项目或关页后
  才被点下不发写请求、页签切换与筛选不重复请求（展开项的 `SKILL.md` 不重读）、
  展开另一条技能后再展开原来那条会重读、被取代的迟到详情不写进页面，
  本次运行的扩展提示显示在页签之上、切页签仍在；
- **相邻套件**：`tests/mcp-management-ui.cjs` 断言 `/api/mcp/servers` 读取失败时页尾报告写
  「读不到原生 MCP 摘要」、不沿用上一次的「生效中」，重试读到后恢复；`tests/ui-ia.cjs` 断言
  设置搜索按「技能 / skill / Agent 能力 / 扩展 / mcp / 能力报告」各自落到技能或 MCP 配置。

- **版式（8 条：组头发现目录与扩展分组的纯投影 2 条 + DOM 结构 6 条）**：技能页只有一个标题，作用域分段 / 搜索 / 项目选择在第一行，扫描 / 新建 / 市场在第二行、全局级在项目级之前且组头带
  发现目录（`roots` 里存在的根，一个都不存在时给默认位置，不借别的作用域）与条数、空组说清缺什么、
  筛选无结果只出一个空状态、`--skill` 条目出现才显示「临时」页签（条目消失后回落到「全部」）、
  未信任项目的行带警告徽标且只有一条信任说明；扩展页只有一个「扩展」标题、页签与搜索同一行、
  刷新在页头、卡片按「需要处理 / 已加载 / 未加载 / 加载状态未知」分组（`loaded: null` 不并进「未加载」）、
  详情懒建且重开不重建、详情里不重复简介与错误、搜索计数「找到 N 个，共 M 个」只在搜索时出现、
  插件市场页签不带「已安装」的搜索、空 Registry / 读取失败是带下一步的瓦片（失败时页签计数是空不是 0）。

19 个定向变异（去掉某条守卫或规则）中 18 个被杀死；剩下的「能力报告忽略 dispose」是等价变异
（dispose 同时让请求序号失效，迟到结果已被序号挡住），行为上不可区分。
版式另做 15 个定向变异（分组顺序、「临时」页签隐藏与回落、筛选空状态、未开项目文案、启用行的徽标、
组头发现目录、错误并进「未加载」、详情提前建 / 每次重建、市场沿用搜索、无搜索时的计数、
失败计成 0、展开态类名、错误阶段丢失），全部被杀死。
主导航选中态的两条 CSS 规则另在真实 Electron 里各删一次，`shortcut-electron` 都各有两条断言失败。

`shortcut-electron` 里与版式相关的实测（jsdom 不做布局，只能在这里量）：扩展页一屏只有一个可见的
「扩展」（工作区标题栏那份 `display:none`）、分组顺序、1320 下搜索在页签行右侧、刷新与标题同一水平线、
卡片多列且不横向溢出、展开详情只撑高自己那张卡（邻卡不动）、整页在 `.extensions-scroll` 里滚动而
Work Surface 自身保持 `overflow:hidden`（`scrollTop` 为 0，与 Planner / Changes 同一契约）；技能页分组顺序、组头路径有宽度、
作用域分段 / 搜索 / 项目选择同一行（中线差 < 2px）、开关在行内且距右缘 10–18px、状态点在图标右下、无横向溢出；700px 下仍只有一个标题、
卡片都在视口内。`tests/visual-harness.cjs` 的 `/api/skills` 夹具照 `server/skills.js` 的 `listPayload`
造（roots / rootLabel / settingsPath / disablePattern / toggleable，详情带 skill / readable / bytes），
否则截图里看不到开关与组头路径。

公共原语的新增能力（`createSegmentedControl` 的 `count` / `setCount` / `setOptionHidden`）在
`tests/primitives.cjs` 直接断言：没声明 `count` 的项不生成节点、`0` 照常显示、`null` 留空、
只隐藏指定项、两者都不触发 `onChange`。

`tests/cdp-shot.cjs`（`npm run shots`，手动、不进 `npm test`）的 115 / 118 / 132 / 155 四步跟到新结构：
状态徽标改由分组承载（改写后的断言不会落成空集上的 `every`）、MCP 截图改到「MCP 配置」页并断言
页尾能力报告已移除、项目切换是共享 listbox picker、扩展详情点卡片里的「详情」。原 118 里
「启停只能走 /mcp」一条已被 P20.7 的受控启停取代，改为断言开关写的是 pi 自己的 `mcp.json`。
132（技能页灰阶）现在是设置详情页，设置页的契约是画布 `.work-surface.settings-detail` 自身 `overflow-y:auto`，
所以这一步把通用的「内部滚动容器承担滚动」换成「设置详情画布承担滚动」（同时断言画布里就是技能页），
其余视口判据不变；扩展页的 142 / 145 / 155 照旧过通用判据（滚动在 `.extensions-scroll` 里）。

⚠️ **测试占用的固定端口别去蹲**：`visual-harness` 默认 7789、`dev-server` 7791、
`git.cjs` 7799；CDP 9222–9225。跑截图 harness 用表外端口
（本次用 `HARNESS_PORT=7800` + `CDP_PORT=9233`）。

⚠️ **同一个 harness 进程不要连着跑两次 `cdp-shot`**：harness 的内存夹具是有状态的
（会话、Git 干净开关、对话推送），第二轮会看到第一轮留下的世界，
表现为 59 / 125 这类**与本次改动无关**的取景失败。每轮截图前重启 harness。

### Skills 2A（管理功能与版式重建）

服务端与页面套件由 `npm run test:skills` 串起（已进 `npm test`）。本轮实跑 **1080 通过、
5 条因环境跳过**（符号链接权限 / 跨盘回收站一类，跳过不计入分子分母）：

| 套件 | 条数 | 量什么 |
|---|---|---|
| `tests/skills.cjs` | 196 | 发现顺序、同名优先级、启停规则、项目信任、加载三值；MCP 段沿用 |
| `tests/skills-document.cjs` | 53 | frontmatter 逐字解析、BOM / 换行、表单合成与 `rewriteFrontmatterKey` |
| `tests/skills-files.cjs` | 181 | 包校验（穿越 / 链接 / 大小 / 非法名）、原子落盘、回收站与令牌 |
| `tests/skills-manage.cjs` | 218 | 四个写入目标、信任判定表、新建 / 安装冲突、撤销、路由与方法 |
| `tests/skills-manage-edit.cjs` | 180 | 编辑 `baseHash`、备份保留、删除 / 覆盖撤销、链接交换 G1–G20、写操作串行 |
| `tests/skills-import.cjs` | 123 | 暂存 / 提交两步、冲突重试、未信任项目拒绝 |
| `tests/skills-market.cjs` | 113 | 目录解析、缓存与刷新、预览令牌、完整性、安装不联网、主机白名单 |
| `tests/skills-ui.cjs` | 16 | jsdom：列表 / 编辑器 / 导入 / 扫描 / 市场的迟到结果与网络手势 |

页面级回归另在 `tests/smoke.cjs`（1337 条；技能页新增启用 / 加载徽标分离、坏技能行内报错、
未信任行、重启提示走页内、PUT 只走 ID 路径；原状态筛选的 2 条改成 2 条徽标断言，总数不变）、
`tests/ui-ia.cjs`（32 条）与 `tests/agent-capability-pages.cjs`（55 条）。

真实渲染三层（都不进默认 CI）：`tests/skills-visual.cjs` 截 46 张（1320×820 / 700×600，
深浅色，列表 / 空 / 错误 / 成功 / 新建 / 编辑 / 导入 / 市场 / 预览 / 扫描；700×600 另截
滚到底并断言最后分组离窗口底部 ≥ 24px）；
`npm run test:shortcuts:electron` 104 条，其中技能页实测分组顺序、组头路径宽度、第一行三件
中线差 < 2px、开关距右缘 10–18px、状态点在图标右下、700px 无横向溢出，并补拍项目选择器打开态；
`tests/capability-pages-visual.cjs` 57 张（四组尺寸主题 + 菜单 / 焦点 / 选中态，19 条计算样式），
`tests/capability-pages-electron.cjs` 70 张 / 48 条测量（1320×820、700×600、深浅色、
125% / 150% 字体缩放、项目菜单与四处表单选择器菜单打开态、旧缓存状态行、技能列表
滚到底，DPR 1.5；`MCP_MARKET_STALE=1` 时多 4 张状态行截图并断言无横幅底色 / 左缘条）。
`npm run shots`（`tests/cdp-shot.cjs`）的未信任技能步骤断言行内「未加载（项目未信任）」。

未运行（如实记录）：完整 `npm test`（以 PR CI 为准）、`npm run test:skills-live`（真 pi）、
`npm run shots` 全矩阵、`npm run test:exe`。

## P23 Long-term Compatibility / Upgrade Safety 验证

四层，各管一段：

| 层 | 命令 | 条数 | 量什么 |
|---|---|---|---|
| 离线契约 | `npm run test:probes`（进 `npm test`） | 62 | 兼容矩阵、probe 三值与**抛错**、缓存 / stale / restart invalidation、版本 `verifiedAgainst` 四态、schema 漂移只记字段名与类型、诊断五块集成与脱敏 |
| P20.5 既有 | `npm run test:pi-version` | 136 | 版本真值（known / malformed / unknown）、built-in 探测、launch identity 同源 |
| DOM（jsdom） | `npm run test:ui` 的 P23 段 | 16 | 诊断五个新小节、三值文案、摘要脱敏与剪贴板、漂移记录与清空 |
| **真实 pi** | `npm run test:probes-live [-- --strict]` | opt-in | 对着本机真装着的 pi 打一张 probe 表；`--strict` 在「版本不在矩阵里」时退出码 1 |

关键判定：

- **未知版本是安全的**：`verification` 有四个值，`unverified`（矩阵里没有这个版本）
  **不影响功能**，只是不能声称「核对过」。没注入矩阵 → `unchecked`；版本读不到 → `unknown`。
- **probe 拿不到就是未知**：读不到包 / 文件是目录 / 形状不认识，三种情形分开断言
  （分别是 `null` / `null` / `false`）；一条 probe 抛错不影响其它 probe。
- **缓存与失效**：TTL 内不重读、`force` 立即重读、launch identity 一变立即重算、
  `reset()` 后 runtime probe 立刻回未知。
- **漂移不带值**：往漂移记录里塞 secret 与对象，断言序列化结果里既没有值、
  也没有对象键名；前端环同一条断言，另有「同一条只记一次」与「bridge 重启清空」。
- **诊断脱敏**：整份快照（含 probe 证据 / 矩阵 / Native MCP / Extension 版本）
  不含注入的 secret 与绝对路径；`privacy` 五个标记恒为 `false`。
- **两处判定不许各说各话**：`tests/pi-probes.cjs` 用同一份假包同时跑
  `server/approval-probe.js`（P19）与 `server/pi-probes.js`（P23），断言结论一致 ——
  这条正是为了挡住「文档措辞变了，一处改了另一处没改」。
- **契约措辞与位置漂移**：0.87 的「Can block」与 0.99.2 的
  「can mutate input or block execution」两侧各一条 fixture；对话框契约在
  `docs/rpc.md`（旧）与 `docs/rpc-extension-ui.md`（0.99.2）两侧各一条，并断言
  证据指认真正命中的文件。

⚠️ **`npm run test:probes-live` 不进 CI**：它断言的是「这台机器上装的 pi 现在长什么样」，
在 CI 上必红。它属于升级流程第 5 步（见 [upgrade-playbook.md](upgrade-playbook.md)）。

## UX Bugfix（v0.17.0 之后）验证

这一轮修的是四个真实使用中暴露的界面问题（不是新功能）：

| 层 | 命令 | 量什么 |
|---|---|---|
| DOM（jsdom） | `npm run test:ui` | 项目行没有常驻 `.pj-path`、路径进了 `title` / aria-label；标题区域（`.pj-select`，箭头是装饰）的结构、`aria-expanded` / `aria-controls`、折叠-展开-多项目-搜索的交互与「点标题 / 点加号 / 点三点互不误触」；minimap 紧凑聚簇（跨度、等距、居中、顺序）、`scrollTo` 落点、**不许调用 `scrollIntoView`** |
| 样式表文本 | `npm run test:server` | 全局 `::-webkit-scrollbar`（10px / 深灰 `#2c2c2c` / 轨道透明 / 同时覆盖横向 / 有 `@supports` 兜底 / 没有 `scrollbar-width:none`）、删掉了旧的重复补丁、`.stage-head` 有显式背景且抬在正文之上、`.stage` 是 `overflow:clip`、**`--titlebar` 与 `electron/main.cjs` 的 `titleBarOverlay.color` 同值** |
| 真实 Chrome | `npm run harness` + `npm run shots:harness` | 场景 UX-01 ～ UX-09（见下） |

`mustTrue` 判据（一律是结构事实，不是像素值）：

- **UX-02**：诊断内容区 `getComputedStyle(el, '::-webkit-scrollbar')`
  是 10px、滑块 `rgb(44,44,44)`、轨道透明，且这个容器**真的能滚**
  （判滚动条不能只看样式：不可滚的容器上有没有滚动条都无所谓）。
  UX-01 原先量的是命令面板；面板在 P36 移除后这一条一并删除。
- **UX-03 / UX-04**：`.project.active` 与 `.pj-sess` 的 `offsetHeight` 差 ≤ 2px、
  项目行 ≤ 36px、没有 `.pj-path`、路径在 `title` 上、标题触发器 `aria-expanded` /
  `aria-controls` 正确、会话块仍是项目行的 `nextElementSibling`；
  折叠后会话块 `hidden`、`aria-expanded=false`、**会话行仍在 DOM 里**、项目行还在。
- **UX-05**：24 次提问 → 24 条 marker；整组跨度 < 导航容器高的 1/3、
  纵向居中（±4px）、相邻等距；当前项只有一条且更宽；导航列自己不出现滚动条；
  整组不越过顶栏与输入区。
- **UX-06**（这一轮最重要的回归）：跳转前后记录 `.stage-head` / `#chatView` /
  `#chatComposer` 的矩形与 `.stage` / 文档的 `scrollTop`，断言三个外层的
  top / bottom / height **一个像素都不动**、`.stage` 与文档恒为 0，
  只有 `#stream.scrollTop` 变了；目标消息落在滚动区里且顶部余量 0～40px。
  覆盖第一条、中间一条、最后一条、**很长回答之后的那一条**、历史恢复之后。
- **UX-07 / UX-08**：`.stage-head` 的 top=0、height=46、右边缘铺满、
  背景 = `rgb(13,13,13)` 且 `--titlebar === '#0d0d0d'`、底部分隔线 1px；
  拖拽区 `-webkit-app-region` 仍是 drag、顶栏按钮仍是 no-drag；
  Chat / 任务 / 文件变更 / 扩展来回切换与长对话滚动之后都重测一遍。
- **UX-09**：700×600、900×700、1200×800、1536×900 四档抽查顶栏稳定性、
  项目行与会话行高度接近、导航聚簇（窄窗口按既有策略隐藏则不判）、无横向溢出；
  另存一张 700×600 的顶栏截图。

⚠️ **滚动条在截图里看不到**：`cdp-shot.cjs` 用 `--hide-scrollbars` 启动 Chrome
（既有的全量截图都依赖它，不动）。所以滚动条的判据走 computed style ——
Chrome 里 `getComputedStyle(el, '::-webkit-scrollbar')` 仍然会回样式表里写的宽度，
`offsetWidth - clientWidth` 则为 0。想看真实滚动条外观要用 `npm run shots:app`
（Electron，无此开关）。

⚠️ 长会话夹具是 `GET /api/__conversation?what=long-thread&turns=N`
（`tests/visual-harness.cjs`）。它**故意不改 `P14B_MESSAGES`** ——
场景 80-minimap 钉死了「4 个用户 Turn」。用完在后续场景里用
`?what=fixture` / `?what=reset` 换回去。

## Pi 运行时更新（Built-in Pi Updater）验证

`npm run test:pi-update`（**173 条**，已纳入 `npm test`，完全离线）——
`tests/pi-update.cjs`。守卫的是「Pi 更新」这条路径的边界：**自动检查可以，
自动安装禁止**（见 [updates.md](updates.md) 第二部分、
[security.md](security.md) 的「Pi 运行时更新边界」）。

**一条真实网络请求都不发，也绝不跑真 pi 的 updater**：检查用的 `fetch`、
更新用的 runner、bridge 用的子进程全部是注入的替身（假子进程带
`stdin/stdout/stderr`，与 `reliability` 同一套）。不碰全局 npm、不读用户真实数据。

段与覆盖（A–J 十段；「静态边界扫描」那 4 条在 D 段里，不在单独一段）：

| 段 | 量什么 |
|---|---|
| **A. 检查** | TTL 命中与 `force` 绕缓存、并发 single-flight（只打一次公网）、超时（`AbortError`）→ `timeout`、网络失败 → `network`、非 2xx → `http-error`、失败不进缓存、`PI_OFFLINE` 的取值判定、响应形状不认识、**`packageName` 不是官方包名 → `foreign-package` 且拒绝更新**、**响应字段严格落在白名单里**、请求隐私（固定 URL、无 query；header 只有 `User-Agent` 与 `Accept`；GET、无 body、带超时信号） |
| **B. 更新动作** | `confirm` 缺失 → 拒绝；`expectedCurrentVersion` / `expectedLatestVersion` 对不上 → `stale-current` / `stale-target`；已是最新 → `no-update`（**不起子进程**）；**执行的参数精确等于 `['update','--self']`**；renderer 传的 `command` / `args` / `packageName` / `version` / `url` / `installCommand` / `env` 全部无效；后端闸门（注入的 `busyReason`，如「回答仍在生成」）→ 拒绝并带上可执行原因；工作区过期守卫 → `workspace-stale`；暂停失败 → `pause-failed`；并发只允许一条（`update-running`） |
| **C. 维护暂停**（真 bridge） | 暂停立刻发 `maintenance/pausing`、挂起请求安全 settle、child 被要求退出且**等它真的退出才 resolve**；退出后发 `maintenance/stopped` 且**不自动重启**（等过一个 backoff 窗口也不拉新 child）；维护期间 `send()` 拒绝、`request()` 回 `null`；重复暂停 → `already-in-maintenance`；`getState().maintenance` 读得出来（刷新页面才显示得对）；`resume` **只启动一个新 child、只发一次 starting**、再 resume → `not-paused`；**维护之后的意外退出仍走正常重启**（`crashStreak` 没被维护搞脏） |
| **D. 身份** | 官方入口的解析次数有界（检查阶段为算 `canUpdate` 一次、闸门一次），**执行时用的是闸门解析出的那个 entry 对象**（`===` 同一个，不是重新找的一份）；解析不出来 → 拒绝且**不 fallback 到 PATH 上的 `pi`**；外加**静态边界扫描**：模块里没有 `child_process` / `spawn(` / `execFile`，没有 `npm install` / `pnpm` / `bun` / `curl` / `--all` / `--extensions` / `--models`，`server.js` 的 updater 目标确实来自 `buildPiEntry(piLaunch.packageDir())` |
| **E. 缓存失效与版本复验** | **退出码 0 ≠ 完成**：先清 identity 绑定缓存、再 `force` 重读版本（两次调用的**顺序**也被断言）；版本没变 → `verify-failed`（不报成功）；updater 非 0 / 起不来 / 超时 → 对应错误码；**复验失败与每一条执行层失败都必须恢复 bridge**（否则永久停在维护态）；成功后检查缓存作废 |
| **F. HTTP 层** | 非 GET/POST → **405**；请求体不是 JSON → **400 `bad-body`**；合法 POST → **202 accepted + `phase:'updating'`**（前端据此轮询）；后台跑完相位变 `latest`；离线 GET → **200 + `ok:false`/`offline`**（业务结果不用 5xx） |
| **G. 更新状态与检查缓存分开** | 更新**期间**的 GET 不许回更新前那份 TTL 缓存（必须是真实相位 `updating` + `running:true` + `canUpdate:false`，且**不打公网**）；成功终态 `latest` + `installedVersion`；**失败终态 `failed` + `errorCode` + 脱敏 error**，连续轮询都保持 failed、**不新打公网、不会变回 available**；只有用户显式 `force=1` 才允许用新检查覆盖终态；`verifying` / `restarting` 两个中间相位在钩子上如实出现；诊断 `snapshot()` 同步反映终态 |
| **H. 暂停超时** | 子进程**永远不退出**时 `pauseForMaintenance` 必须回 `{ok:false, code:'pause-timeout'}`（**不是** `ok:true/stopped:true`）：维护态被撤销、如实发一个 `ready`、不产生第二个 child、之后的退出仍走正常重启路径；updater 侧收到 `pause-timeout` 时**一次都不跑**（`runArgs.length === 0`）、不 resume、不碰缓存 |
| **I. 活动生命周期与闸门** | 按 Pi 1.0.0 的真实语义：`prompt` 已被桥接受但 `agent_start` 未到 → 忙；`agent_start` → 忙；**`agent_end(willRetry=true)` 之后仍忙**；第二轮 run 的 `agent_end` 也仍忙；**只有 `agent_settled` 放行**；`disposition=handled` 撤回 pending、`queued`/`started` 继续保持；六种 bridge 终止态（含 `maintenance`）与 `new_session` 都确定收口；把 activity 接到真实 `busyReason` 上验证「忙 → 拒绝且 updater 一次不跑」 |
| **J. 暂停失败也必须落 failed 终态** | 三条暂停失败路径（`pause-timeout` / `pause-failed` / `already-in-maintenance` → `update-running`）逐条断言：POST 被接受之后 **GET 必须是 `ok:false` + `phase:'failed'` + `running:false`**（**绝不能是 `latest`**）、`errorCode` 正确、error 已脱敏、版本上下文（0.99.2 → 1.0.0）保留、`updateAvailable:false`、**updater 一次都没跑**、**不 resume**（维护态不是我们的）、**不 invalidateCaches**、连续 GET 保持 failed、诊断快照同步、`force` 才允许离开终态；外加两条不变量：终态存在就必须有 `result`，以及「自相矛盾状态（终态 + `result:null`）**fail closed**、绝不报 latest」；再把成功 / updater 失败 / 复验失败三条执行层路径的 `ok` 与相位一致性钉住 |

前端侧（`npm run test:ui` / `tests/smoke.cjs`）走的是**真实轮询路径** ——
`checkPiUpdate` → 真 POST → `runPiUpdate` → `pollOnce` 每 2s 一次：
逐相位观察到 `updating → verifying → restarting → latest`、**忙态期间按钮全程
disabled**、到终态**停止轮询**、以及「更新失败经轮询到达界面且不会被下一轮
检查变回 available」。暂停失败（`pause-timeout`）另有一条：轮询到达后必须是
`failed` + 真实暂停原因、**绝不出现「已是最新版本」**、不继续轮询、按钮不卡死。
（不能用手工 `force` 一次检查来假装轮询结束：那条路径绕开 `pollOnce`，
而这次修的正是轮询 —— 正是这条测试抓出了 `pollOnce` 丢掉 `ok:false`
失败终态的真实缺陷。）

## P24 收口：侧栏动作菜单 + Capability 一键安装验证

这一轮有三块，各自有独立入口，**默认全部离线**：

| 命令 | 套件 | 条数 | 量什么 |
|---|---|---|---|
| `npm run test:capability` | `tests/capability.cjs` | **74** | 适用性收口（NA 不画 / 未声明不画 / **`null` 仍显示「未知（无法确认）」** / 诊断无错误不画）、一键安装的按钮形态与确认文案、四值投影与既有回归 |
| `npm run test:capability-install` | `tests/capability-install.cjs` | **38** | 受控安装的全部边界（见下） |
| `npm run test:sidebar-menu` | `tests/sidebar-menu.cjs` | **37** | 动作菜单的 DOM 行为 + 两个调用点的静态边界 |
| `npm run test:ui` | `tests/smoke.cjs` | **1337** | 真实点击链路（jsdom 里的整个应用），含**项目菜单作用域**、**安装真实性**与**能力 setup 归属**三组回归 |
| `npm run shots:harness` | `tests/cdp-shot.cjs` | 场景 +8 | 真 Chrome 的排版与运行状态 |

### T1 Specs

| 命令 | 套件 | 条数 | 量什么 |
|---|---|---|---|
| `npm run test:specs` | `tests/specs.cjs` + `tests/specs-ui.cjs` | **43** | 后端发现/隔离/读取降级 18 条；jsdom 树、链接、刷新、stale、截断/不完整扫描与空态 25 条 |
| `npm run test:specs:electron` | `tests/specs-electron.cjs` | **10** | production Electron entry、跨文档锚点、未索引路径拒绝、1200/720 布局、空态和三张真实截图；不依赖真 Pi |

### 两个 correctness blocker 的回归（`tests/smoke.cjs`）

- **项目菜单作用域**：只有当前项目那一行有「项目设置」——非当前项目的菜单
  只剩「移除项目」；点它的三点只开菜单，**不切项目、不重启 Pi**
  （断言 `workspaceGeneration` 不变、`/api/projects/activate` 与 `/api/restart`
  一次都没发）；非当前项目的「移除项目」确认框对着**这一行**，
  `DELETE /api/projects?path=…` 的目标也是这一行的 path；当前项目点「项目设置」
  仍走既有 `openProjectSettings()`（同一个弹层）。
- **安装真实性**：四个 feature 设置区（Web / Subagents / Memory / Browser）
  各跑一遍「命令成功 → Registry 重读」——Registry 没有它时**绝不出现「已安装」**
  （状态行仍是「未安装」）；Registry 确认 `installed=true` 但 `loaded` 无证据时，
  只说「已安装」+「未知（无法确认）」，**不写「已确认加载」**，且动作区不再有
  安装按钮；`installed=true` 初始状态下动作区没有那个 disabled 的「已安装」。
  防线另测：直接 `renderSetupSection(model, { onRecheck: null })` 时，命令成功
  也只停在「命令已完成，待确认」（disabled）；`installed=null` 且没有
  recheck 入口时连按钮都不画。

### 一键安装（`tests/capability-install.cjs`，用 fake runner）

**一次真实的 `npm install` / `pi install` 都不会发生**：`runInstall` 是替身，
断言的是「这条命令会被怎么拼、什么时候被允许跑、跑完之后说什么」。

- **allowlist**：`web` / `subagents` / `memory` / `browser` → 四个固定 source；
  未知 id、空值、非字符串、`__proto__` / `constructor` / `toString` 这类原型键
  **一律 fail closed**。另有**交叉核对**：把 `public/*-capabilities.js` 里的 `installId`
  与 `server/capability-install.js` 的 allowlist 对表，两边漂了就红。
- **固定 argv**：逐条断言恰好是 `['install', <source>, '--no-approve']`，
  且没有 `-l` / `--local` / `--approve` / `-a` / `--all` / `--self` / `--extensions`
  / `--models` / `--force` / `--extension`。
- **renderer 不能指定任何执行参数**：body 里塞 `source` / `packageName` / `command`
  / `args` / `url` / `npmCommand` / `registry` 之后，argv 一个字节都不变。
- **闸门**：`confirm !== true` → `confirm-required`；忙（`busy-turn` / `busy-plan` /
  `busy-cli` / `busy-pi-update` / `busy-install`）→ 拒绝且**不动 Pi**；
  忙判据自己抛错 → `busy-unknown`（fail closed）；工作区过期（`__expectedCwd`
  与 `expectedCwd` 都认）→ `workspace-stale`；证明不到官方入口 → `unsupported`。
- **单飞**：并发第二次 → `install-running`，runner 只被调一次；跑完锁释放。
- **维护语义**：`pause-failed` / `pause-timeout` → 失败且**一次都不跑**、**不 resume**；
  `already-in-maintenance` → `install-running` 且**不掀别人的维护态**；
  成功路径的顺序断言是 `pause > run > invalidate > resume`，reason 是
  `capability-install`；runner 失败 / 超时 / 抛错**都要 resume**；
  resume 自己抛错不会盖掉真正的失败原因。
- **事实边界**：成功只回 `commandCompleted:true` + `loaded:null`；
  响应里没有 stdout / stderr / 绝对 Pi 路径 / 入口 / 环境变量。
- **脱敏**：`C:\Users\...` 路径、`Bearer <值>`、`token=`、`npm_...` 全部变占位符。
- **装配**：分别检查 Pi 更新、能力安装和应用更新维护工厂实际收到共享忙判据。各入口验证忙时拒绝、不启动执行及空闲恢复。Pi 更新与能力安装另核对
  `resolvePiCliEntry()` 与 `invalidatePiCaches()`；`runPiCliCommand` 只传 `env: {}`；
  router 的 `/api/capabilities/install` 排在 405 兜底之前。

### 侧栏动作菜单（`tests/sidebar-menu.cjs`，jsdom）

- **行为**：单例、挂在 `body` 上、`role=menu` / `menuitem` / `separator`、
  锚定下方右对齐 / 下方放不下时向上翻转 / 右边缘夹紧 / 上方也放不下时不出负坐标、
  打开后焦点在第一项、ArrowUp/Down 循环、Home/End、Enter/Space 执行、
  Escape 关闭并还焦点、点外部（mousedown）关闭、点菜单内部不关闭、resize 关闭、
  页面滚动关闭而菜单自己滚动不关、点项**先关闭再执行**、关闭后没有残留监听器。
- **调用点静态边界**：项目行不再有 `.pj-del`、会话行不再有 `.pj-sess-act`
  （注意 `.pj-sess-acts` 容器仍然在），字符图标 ✎ / ⤓ / ✕ / ↩ 不再出现，
  每行只有一个三点；菜单项复用既有的 `openProjectSettings` / `removeProject` /
  `startRename` / `doArchive` / `doDelete`（不复制实现）；移除前必须确认；
  **「项目设置」只在当前项目那一行出现**（`openProjectSettings()` 读的是当前
  激活项目的配置，非当前项目给这个入口等于改错项目）；两个 trigger 都拦掉冒泡；菜单里没有置顶 / 分区 / 分支 / 资源管理器这些 Pi GUI
  不存在的功能；CSS 里 trigger 默认透明、hover / focus-within / `aria-expanded=true`
  时可见，菜单 `position:fixed` + `z-index:30`（弹层之下）、danger 只在 hover 变红。
- **真实链路**在 `npm run test:ui`：点 `…` → 菜单 → 项目设置（走既有弹层）/
  移除前的确认（文案说明不删磁盘文件）/ 重命名（仍是行内输入框，立即进入编辑）/
  归档 → `POST /api/sessions/archive` / 删除前二次确认 → `POST /api/sessions/delete`；
  以及「点三点不切项目、不折叠、不切会话」。重命名走
  `POST /api/session-titles/rename`，当前 / 未打开的历史 / 预览 / 已归档行都能用，
  不激活会话；`sessionNaming` 不可用**不再**禁用重命名（它只写 pi-GUI 元数据）。
  写入期间切到别的行，结果仍落在原目标；修订冲突会采纳后端权威值并允许重试；
  失败恢复原标题。菜单键盘导航跳过禁用项。

### 真 Chrome（`npm run shots:harness`）

新增 8 个场景（`UX-MENU-01…05b` / `UX-CAP-01…03c`），每个都带结构判据：

- 菜单挂在 `body` 上、**完全在视口内**、**不盖住对话区**、宽度 180–240px、
  item 高 30–38px、每项都有 SVG 图标、单实例；
- danger 项**静止时没有红底**、hover 时才上色，且文字不是纯红；
- 项目行 ≤ 36px、会话行与项目行差 ≤ 2px（trigger 不撑高行）；
- Native MCP 详情里没有「不适用」、没有「安装状态」那一行、没有安装按钮、
  字段行数 ≤ 4；
- 未安装能力的按钮是「安装」、`installed` 如实说「未安装」、复制命令仍在；
- 安装确认框（命令 / 权限 / 用户级 / 会自动重启）、安装中（按钮 disabled）、
  以及「命令跑完但 Registry 没确认到」时如实提示、不伪造已加载。

⚠️ 夹具侧新增 `POST /api/capabilities/install`（**不执行任何命令**，
只回形状正确的响应）与 `/api/__capability/install-hold|install-release`
（把请求挂住，用来截「安装中…」那一帧）。harness 有状态，**每轮截图前重启**。
