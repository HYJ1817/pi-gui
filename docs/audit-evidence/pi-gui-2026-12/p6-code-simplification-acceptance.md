# P6 代码精简与架构治理验收

## 版本与范围

基准 `530271adebbdc2edc01e77e5899db52183c7232a` 为 #144 合并点，与 P5 PR 最终提交 `0ebc0da8` 的 Git 树均为 `491db660`。独立分支 `refactor/p6-code-simplification` 从干净工作树开始，原 main 的未跟踪文件未带入。生产最终提交 `f6d1c25d`，完整代码和回归提交为 `6559b1c8bc7e008e299defdf8cd27a57503ff62e`。后续仅补验收证据。

本报告的最终签核记录在 [P6 PR #145 正文与 Checks](https://github.com/HYJ1817/pi-gui/pull/145)。以正文所列 40 位 head、run、attempt、复审范围和 job 为准，必须与 GitHub 当前 head 相符。记录放在 PR 元数据中，避免为写入提交自身 SHA 或结果而改变被测提交。未取得同 SHA 终态前为待验。无合并或发布授权。

## 同口径核算

Windows x64，Node 24.22.1。按 Git blob 读数，文本换行归一 LF，末行非空也算一行，二进制只计文件与字节。两端分别为基准、含测试的代码提交。报告和入口图单列，防止文档增量掩盖实现变化。

| 类别 | 文件 | 物理行 | 字节 |
|---|---:|---:|---:|
| 生产，含原生、资源、vendor 和安装入口 | 716 → 718 | 208095 → 207836 | 35422527 → 35411610 |
| 其中 JS / CJS / MJS | 620 → 622 | 184259 → 184000 | 9064474 → 9053557 |
| 其中 CSS | 40 | 17026 | 665794 |
| 测试 | 651 | 230221 → 230327 | 14958061 → 14964863 |
| tests/fixtures | 156 | 23192 | 1853788 |
| docs、根文档和许可证 | 1875 | 355352 | 142301288 |
| 脚本 | 42 | 9281 | 567403 |
| 生成 xterm | 6 | 407 | 356933 |
| 生成 lock | 1 | 4814 | 170400 |
| 设计与原型 | 865 | 231648 | 56576939 |
| 配置与 CI | 11 | 1343 | 79530 |
| 证据提交新增文档和图 | +2 | +1455 | +692175 |

生产含 xterm 为 722 → 724 文件，208502 → 208243 行，35779460 → 35768543 字节。净减 259 行、10917 字节。未通过移动目录、压缩格式、删除测试或引入依赖缩小统计范围。

| 结构指标 | 前 | 后 |
|---|---:|---:|
| ESM / CJS 导出位点 | 2708 / 273 | 2717 / 273 |
| 文件加导出名去重 | 2970 | 2979 |
| preload 成员 / IPC handle 字面量位点 | 80 / 38 | 80 / 38 |
| HTTP 路径字面量去重，含客户端与前缀 | 162 | 162 |
| 可解析模块引用 / 仓内唯一有向文件对 | 2444 / 1809 | 2458 / 1822 |
| 重复函数体组 / 涉及位置 / 跨文件组 | 72 / 179 / 52 | 67 / 161 / 47 |
| 直接 assert 调用点 / 断言辅助候选 | 32039 / 17968 | 32046 / 17983 |
| canonical 命令 | 455 | 455 |

重复按 Acorn 函数体至少 25 token、保留标识符和字面量、忽略空白注释分组，作用域与参数仍须人工复核。测试辅助调用可能包含 assert，不把两列相加，也不等同实际执行数。代价为新增 2 个共享叶模块、9 个内部导出和 13 对依赖边。旧导出保留，无新增 HTTP、preload、Pi 协议或持久化接口。共享叶模块均不反向导入业务消费者。

## 入口及事实来源

[逐文件入口图](p6-entry-graph.json) 以代码提交为坐标。1323 个来源，11172 条连接，另有 282 处动态线索及 1006 处非模块契约线索。每行按行号、类型、目标、状态解读。两版均无 JS 解析失败或人工入口定位失败。生产中仍有 38 处 AST 无法直接确定的调用，部分已有人工补边。动态注册、复制到包和可被 HTTP 读取都不能单独证明执行。保留所有未定入口。

| 类别 | 路径及职责 |
|---|---|
| 生产启动 | 启动 cmd、server.js 组合根 → router / HTTP 工具 → 注入的业务工厂。桌面 electron/main.cjs → 后端子进程或 server.cjs，preload.cjs → IPC handler。Browser host、权限与窗口生命周期仍归 main。 |
| 会话 | Classic runtime.js 与并行 runtime-registry.js 各持身份。ordinary-sessions.js 做准入，session-history.js 与 sessions.js 读取 Pi JSONL。派生缓存只复用本次授权后可用的摘要。消息、计划、Git 和历史投影各保留原 owner 与回写守卫。 |
| 事件 | public/index.html → app.js → EventSource /api/events → router.js / sse.js。rpc-bridge.js ↔ 外部 pi stdio。bridge 状态、工具事件进入原 feature 路由。ESM import 2180 → 2194，re-export 18，require 221，require.resolve 3，字面量动态 import 22。 |
| 动态 | pi-launch 与扩展路径加载 Browser、工具守卫、revert、process、subagents、HTML、plan、edit。pi.on、registerTool、registerCommand、SDK 导入、MCP 注册、Skills 与插件发现需运行时配置。保留外部命令、环境与故障语义。 |
| 隔离执行 | Office、PDF.js、Provider 凭据、auth/title eval Worker、session-revert-worker 与 node-pty worker 分列。未发现自有 Service Worker 注册。维护 CLI、runner、guardian、PowerShell helper 与子进程通道均不按静态 import 裁剪。 |
| 资源和打包 | HTML script/link、动态样式、tokens、primitives、字体、图标、iframe、PDF worker 和第三方资源分别登记。build-app.mjs 复制 public、桌面及扩展，build-exe.mjs 将后端与显式资源清单注入 SEA。两者均保留原生模块和 Windows Job helper。 |
| 测试 | package.json 递归 alias 与生命周期 → run-test-group.mjs。tests/esm-bundle.cjs 供 jsdom，fixtures 与构建脚本也有独立 loader。测试引用不等于线上使用。 |

未从生产根闭包到达的 provider-auth-runtime.js 及 session-revert-object 的 material-reader、recovery-reader、routes、service、writer 均有测试或隔离资格入口，全部保留。未改变全局样式、字体、透明度、思考和执行动画、会话动效。未发现足以证明可删的跨主题选择器、token、依赖或开关。未将 Runtime 的 undefined 处理改成通用 DOM 工厂的 null 判断。保留 GUI Browser 的整数 run、switching 与空快照语义，保留原生 MCP 的独立 setup。未合并 Provider 认证与普通 API 的凭据处理，也未合并不同的路径准入、严格写入、超时或恢复策略。

## 删除与合并依据

以下私有标识符在基准 AST、全树文本、注入返回值、事件注册及测试链接器中无外部调用或可反射出口。前端均为 module 词法绑定，入口图中 HTML、Worker、IPC、扩展与 runner 不按这些名称查找。打包复制整个前端模块或打包后端依赖，未以被删符号为入口。定向 V8 覆盖仅为旁证。常量初始化会执行，所以核查其构造、读取和副作用。未删除路由、事件类型或实际使用的身份校验。

| 提交与位置 | 变化、保留行为 | 对照验证 |
|---|---|---|
| 40eb6496 · mcp-market / skills-market-network | 两套 NO_PROXY、代理桥意图和固定 IP lookup → market-request。只共享线路和 TLS 参数。Skills 白名单、独立 agent:false、各自 DNS/错误投影、MCP Registry 单次连接池及 finally 销毁仍分开。 | mcp-market 72、network 19、skills-market 113 → 115、system-network-agent-p2 11、extension-market 139、modules 129。补固定期望矩阵及多余 agent 实参测试。 |
| 2d49451f · 五个 capabilities | 五份事件时序 → tool-observation 按实例独立 Set。四份守卫和扩展投影各归一处。每次 observe 不再生成被丢弃的快照。Web / Memory / Subagent 保留布尔表，Browser 最近 3 项，MCP 按 server 聚合最近 5 项，重复不提升排名。 | capability 74 → 75，browser 215、memory 235、subagents 141、web-access 66、mcp-native 206、capability-install 83、session-title-ui 72。 |
| 339345ed · rpc / runtime-store | 唯一写入 stateReads 的 readState 无调用。删序号、Map 及三处清理，保留旧 composer-state- 响应拦截。当前 refreshModelState、generation、bridgeInstance、workspace、isSameIdentity 继续工作。删未接入的 canInheritDraft。 | 两函数 V8 调用 0，refreshModelState 有调用，isSameIdentity 实测 17 次。model-capabilities 36 → 37、model-fallback 77、runtime-store 51、hotfix 45。 |
| 339345ed · app / planner / skills/page | 删空 Set expandedModelProviders、两个无消费者的 getElementById 结果 globalMenu/globalMore、未读 EVIDENCE_LABEL 和冻结常量 RESTART_COPY。真实菜单绑定归 settings-surface，未删重启动作。 | planner 130、skills-ui 44、smoke 1347。 |
| 339345ed · provider-management | 删未注册的 focusSetup 与 notifyTest。实际对话框、发现和测试状态继续走原控制器。 | V8 两函数 0，openProviderDialog 有调用。management-ui 116、management-p5 57、overhaul-ui 49。 |
| ec69a025 · sessions / message-edit | 删 textOf、无消费者的 path.join 结果 FLAGS 及未接入的 readEntriesWithRetry。FLAGS_FILE 仍配合 root/file witness。保留 transactionSnapshot、unknown 与实际轮询。 | 两函数 V8 0。sessions 139、message-edit-service 60、races 32、p5-session-derived-cache 14 场景 98 断言、cache-security 6 场景 231 断言。 |
| ec69a025 · mcp-config / import / native | 删 rawEntry、cleanText、native 局部 clip 和只供它使用的 MAX_ERROR_CHARS。保留保存时的原始表读取与 keep、仍在调用的其他 clip 和凭据投影。 | 三函数 V8 0。mcp-config 45、mcp-import 14、mcp-native 206。 |
| f6d1c25d · sessions / session-plans / session-search / planner / notice / shortcut-help | 六份逐字符相同的节点创建函数 → resourceEl 具名别名。保持 createElement、className、非空 String 和 textContent。无新订阅、定时器或样式。 | shortcut-settings 29、p5-renderer-responsiveness 12、session-ux-p5-ui 17、smoke 1347、session-search 128、planner 130。 |

以上为通过数，重叠套件不累加。session-search 两次本机均因创建符号链接权限跳过 5i 一项，不计为通过。开发中直接转导出不被 jsdom 链接器支持，改用具名导入与本地导出后重验，无修改链接器。a4224735 单独提交回归。未删旧断言。

## 产物与桌面

同机离线 npm ci，使用已缓存 Electron 44.4.3，依次 fixtures、build:exe、build:app -- --rebuild。重建过程中源代码固定，最终提交与生产目录一致。

| 产物 | 基准字节 | P6 字节 |
|---|---:|---:|
| build/Pi GUI.exe | 148525056 | 148514816 |
| build/node_modules 23 个 sidecar 文件 | 2454778 | 2454778 |
| build/server.cjs | 4822390 | 4818141 |
| dist-app 全目录，1065 → 1066 文件 | 393826617 | 393816118 |

test:app 27/27。首次 test:exe 在并行测量期间共享 TEMP 下 52/57，bridge error、Pi 未就绪和 PDF 提取三项失败。未见对应新缓存目录。原生发布小样在默认与独立 TEMP 均成功。另建 TEMP/TMP，重建夹具后同一 EXE 57/57，未修改产物、超时或断言。首次根因未确证，不据此认定共享目录故障已修复。

同一 EXE 随后在默认 TEMP 单独执行也为 57/57，资源目录从未存在变为存在，仍不把这次成功解释为首个失败已修复。Browser packaged-host 专项确认正常沙箱、重启后 HttpOnly cookie 与 localStorage 持久化，重启部分 8/8，受保护 fixture 收到请求为 0。

audit-p5-desktop-performance.cjs 观察打包副本，原 main、后端和 public 字节保留，只在 TEMP 改入口接观察器。正常沙箱、离线 Pi 夹具。首次冷启动 19 项完成，但进程跟踪 12 个、残留 1、清理错误 1，判失败，热启动未到达。随后未查到携带该 world 路径的存活进程，不能追认清理成功。独立新 world，增加外部 CIM 观察，冷、热各跟踪 12 个，残留、未知、终止和错误均 0。报告 normal-sandbox，1/1 样本完成 22 项，含历史首绘、滚动、输入搜索、命中定位、A→B→A、两个后台响应期间搜索、重启恢复及 owner/model 确认。外层 PowerShell 未返回可靠退出码，按驱动报告和两份 cleanup 判定。无真实用户数据、商业模型、签名或发布操作。

真实 Terminal 原脚本首先在单次 API 快照时误判 Pi 未运行，并提前打开面板。隔离复现为 36/38，Pi 稍后 ready，ConPTY 全过程可运行，第二个失败为后台已有 CURSOR_POS 而 xterm 尚未绘制。6559b1c8 保留全部 38 个 check、cursor 三条原断言和现有超时预算，启动 40 秒内等待后端与 renderer 的 cwd、bridgeInstance、bridgeRun、session/runtime owner 一致，cursor 用既有 15 秒 waitFor 等待原定行列。相同产物修复后 38/38、exit 0，覆盖字体、交互、REPL、Ctrl+C、ANSI、alt-screen、resize、多 tab、KeepAlive 和退出树清理。原“无 backend session”未捕获精确销毁事件，不归因为已证实的同一原因。已目视检查多终端截图，界面为原样式；fixture 未实现的子代理接口显示读取失败提示，未作为真实功能通过证据。

## P5 对照

同机运行合并版本的 scripts/audit-p5-*-performance.cjs。下列毫秒为各脚本 p50，均保留失败分母。session 每侧 1000 条 × 64 KiB、10 次，renderer 正常沙箱 1000 行各 15 次，runtime 两端均以 candidate 模式从当时工作区快照独立运行 7 次。两端均有构建或测试并发，机器负载不等，限于明显回退筛查，不能归因加速或外推 P95/P99。

| 操作 | 基准 | P6 |
|---|---:|---:|
| 列表冷 / 热 | 3421 / 2438 | 2134 / 2123 |
| 搜索冷 / 热 | 6284 / 6194 | 4718 / 4584 |
| 绘制 / 点击至绘制 | 402 / 494 | 359 / 456 |
| 后端就绪 / 新 Runtime 就绪 | 554 / 2570 | 523 / 2214 |
| 模型权威读取 / 恢复 | 238 / 1937 | 188 / 1377 |
| 历史首次 / 重读 | 19.6 / 24.7 | 17.5 / 16.6 |
| 打开历史 / 项目激活 | 2092 / 1615 | 1871 / 1424 |
| 激活后配置首次 / 重读 | 5.2 / 4.8 | 6.3 / 4.9 |
| 三后台 health / list | 0.69 / 25.1 | 0.69 / 24.1 |

列表和搜索各自原生读取字节两端均为 65536000 和 115867648。配置首次约 +1.2 ms，未改配置路径。未见核心交互明显回退。P5 既有同步等待、P1 读取干扰与高延迟、P2 故障恢复、P3 warm 资源验证边界、P4 多会话扩展专项的历史限制仍按各自记录管理。未以本次小样本替代原阶段验收。

## 审查、CI 与遗留

高风险复核，重点检查网络、身份、旧消息与资源生命周期。代码轮功能、安全、架构与性能独立意见未发现新增 Blocker 或 Important。功能组对照 6895 次快照、11032 次守卫、100 次 setup 一致。app.js 实际静态链接 276 个模块，19 个变更前端模块均在内。安全组独立对照 6144 组路由、64 组固定连接参数、192 组 lookup 回调一致。架构组另验 5272 次快照、9376 次守卫、25 次投影、1536 组线路和 48 组连接参数。

- 历史观察边界。public/app.js 862–897 收到新 bridgeInstance 的 ready、workspaceGeneration 与 bridgeRun 数字却相同且无 starting 时，Browser/MCP 可沿用旧观察。两版相同 jsdom 复现，starting 会清空。仅展示证据，不用于权限。MCP 最近列表虽限 5 项，本轮去重集合仍随不同 server 数增长。
- 基准 main run [48932673530](https://github.com/HYJ1817/pi-gui/actions/runs/48932673530/attempts/1) 首次 core 在 ordinary-session-runtime.cjs 第 171 行未得到预期的替换文件拒绝。P5 同树 [48878972348](https://github.com/HYJ1817/pi-gui/actions/runs/48878972348) 成功，本机 39/39，不能重现该次失败。保留文件身份断言与拒绝路径。未把历史成功当作 PR 结论。
- P6 首轮 [48936073693](https://github.com/HYJ1817/pi-gui/actions/runs/48936073693) head 为 ae0555ad，合成提交为 85deb06f，core 在第 16/367 命令失败，p1-session-read-contention 为 8/9、264 断言。list.ok 在连续追加下返回 false。P5 已规定有限读窗耗尽后 list/search 返回 session_lookup_unconfirmed，而旧测试同时持续追加最多 256 次并强求成功，两者由 f6022f58 同时引入。P5/P6 TEMP 确定性对照 10 场景、385 断言一致。6559b1c8 保留成功场景三轮并发读及原成功、UUID、完整 bytes/hash 断言，每轮在首个读派发时触发一次真实子进程追加。另新增 list/search 持续失效场景，强断言四读原 witness、无重新捕获、零 raw 发布、明确错误码和空结果，安静后恢复。定向及独立复跑均为 11/11、390 断言、0 失败。未改变生产拒绝语义、删断言、跳过场景或调大等待。首次 CI 其他五组与 Electron 成功，gate 失败如实保留，最终结果见 PR 签核。
- 独立功能复核 ae0555ad 为 B0/I0。安全、架构及生命周期最终复核该 HEAD 为 B0/I0/N0、历史 1，另实测 416 组线路、96 组连接参数、192 组 lookup、1255 次快照与 576 次守卫一致。6559b1c8 两项测试增量已独立复核 B0/I0/N0，并独立执行争用回归 11/11、390 断言。最新证据提交还须核对，最终绑定记录见 PR。
- node scripts/run-test-group.mjs --validate 共 455 条，core 367、ui 28、security 28、native 10、faults 22。完整执行采用当前 PR canonical CI。最终 SHA、完整五组、Electron、gate、独立复审结论和后续调查见文首签核记录。未另跑本地整链。外部真实代理、其他平台与发布链未验。

## 回滚

先撤最新证据和 6559b1c8，再撤 ae0555ad、a4224735，随后按 f6d1c25d、ec69a025、339345ed、2d49451f、40eb6496 逆序 revert。单类可单独回退，对应新增断言可保留在原实现上。重新生成 fixtures、SEA、Electron 并复验。无 schema、缓存格式、凭据或用户数据迁移，不删除用户缓存。等待用户验收。
