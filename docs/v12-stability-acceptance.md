# v1.2 稳定性回归与 Windows 验收

**本地验证完成，独立审查待补。** 串行 `npm test` 退出 0，七组共 460 条命令通过。Windows 包内真实 Pi 验证 61 项通过，另有真实 Pi 消息编辑 16 项通过。平台跳过及交付限制见下文。

## 范围与版本

本轮按 [REVIEW.md](../REVIEW.md) 评为高风险，涉及消息归属、用户数据、恢复与凭据存储。基线为 `origin/main` 的 `5d23584c088eb2e86da571c12fc0d1d41b1ddb41`，分支为 `fix/v12-stability`。对照 `4a47ab3d..5d23584` 的 #160–#174 检查相邻路径。报告提交前重新查询远端，main 未前移。

- 当前产品提交为 `c417cf6c44879cbe240efec1318eee0a3936b3c5`。主流程复核范围为 `5d23584c..c417cf6c` 的 20 个提交，共 53 个文件。
- 桌面驱动最近一次变更为 `07fe0fbbaea13bfb24f40c3e73338f42e4016da3`，首次改稿保留核对原文覆盖 Runtime `6e93438e2628e29da56ab13c0e0337c845657c07` 与 Classic `3be3b12ab8284487eed26df0c3f6f0dccbc3d4c6`。
- 此记录的提交可由 `git log -1 --format=%H -- docs/v12-stability-acceptance.md` 定位。以下数字为作者在 Windows x64 10.0.26300、Node 24.22.1、Electron 44.4.3、Pi 1.10.0 上的实测。日志代号用于在本机隔离目录中查找同名 `.log` 与 `.exit`，不把用户数据、原始协议或凭据提交到仓库。

## 失败复现与复验

| 问题 | 修复前观察 | 处理与验证 |
| --- | --- | --- |
| HTTP 派发后 Pi 拒绝 | `classic-red` 21/22，正文被清空。Runtime 预检失败时启动状态和原文不一致，独立弹窗 `red-dialog` 也清空正文 | `19ca449f`、`a58be4c3` 按请求和运行身份等待实时回执。中央和弹窗按两种顺序交付 HTTP 与 SSE，`high-risk-regressions` 28/28，`runtime-conversation` 304/304，含无回显拒绝后的图片与手动重试 |
| 快速提交和新编辑 | `reddebounce` 接纳后仍读到 `partial`，`redclassic2` 切回原会话丢失附件，`rededitfallback` 92/93，备用结束吞掉同文重输 | `6641e272`、`e6b8c12c` 分开处理待写输入、已提交附件与编辑代次。`stop-barrier` 26/26，`model-fallback` 93/93，含超时、断线、重复和迟到事件 |
| Classic 在回执前刷新 | `redreload` 的新稿可取回，原文为空。对应离线测试 `redreloadtest` 25/26 | `3be3b12a` 首次编辑替换原文时即留存。`classic16` 26/26，模拟 RPC、真实沙箱 Electron 的 `reload22` 在派发后编辑再重新加载同源页面，核实原文、新稿和零自动发送。另测另一窗口修改及显式清除后的迟到回执 |
| 异常退出时缺少待核对记录 | `red` 同后端运行崩溃后读不到首条和两条排队正文。`redpeer3` 关闭弹窗后未保留原文。`redlostowner` 主界面和弹窗均在改稿后、回执前退出时丢失原文 | `19ca449f`、`a58be4c3`、`6e93438e` 在原身份内记下被替换的原文，按明确归属的终态收口。`runtime-draft` 50/50，`runtime-store` 125/125，两个改稿后退出用例及早到正常终态均通过 |
| Windows 凭据资格 | `red-acl2` 同级活动改变共享祖先时间戳，资格误拒绝。共享 TEMP 有不安全权限时的跳过单独保留 | `cde9ebce` 仅对符合条件的目录时钟变化复核路径身份、所有者及 DACL 摘要。私有目录、文件见证和独立写授权保留。`acl2` 45/45、零跳过，危险 ACL 仍被拒绝 |
| 凭据已写入却提示登录超时 | `coreF`、`coreJ` 的 OAuth 显式重试失败。`release17` 用隔离 SDK 替身记录到原生登录 2367 ms 已完成，清理写入记录耗至 3892 ms，3000 ms 时误触发超时。独立延迟清理测试 `redrelease` 复现已完成操作被中止 | `3651d0fb` 把原生登录计时器的清理移到写入记录清理之前，仍持有独占权直至清理和新鲜回读。清理失败返回未确认。`release18` 158/158，原期限下首次真超时，显式重试第 2706 ms 完成原生登录，第 4406 ms 清理完毕，回读成功，仅写入一次 |
| 独立草稿索引 | `red-index` 缺失索引后没有不可用标记，损坏索引影响历史。`redupload` 身份不明仍允许新增附件 | `97ac64b8`、`2ae0cf96`、`784bdc6c` 隔离不可用草稿。分别对两次替换注入 EACCES。`ordinary-session-runtime` 43/43，`runtime-registry` 103/103，附件收据 39/39 |
| 文件树刷新 | `red` 在途读取之后的一批新变化没有触发补读 | `747b009b` 显式意图合并并串行补读，周期检查不排队。`tree2` 30/30，包含前台恢复、跨项目、隐藏、搜索、展开和预览保留 |
| 模型回退和标题 | `redfallback` 90/91，普通拒绝后备用状态未退出。`redpeer` 历史事件能触发切换。`redtitle` 91/92，备用接纳漏发标题 | `6641e272`、`a58be4c3`、`b49e6e45`。Runtime 备用 70/70，标题界面 79 项通过。HTTP 派发、拒绝、无关 ID、重放和本地处理均不生成首条临时标题 |

## 同级目录和原生文件访问

- `runtimeM2`、`runtimeN2` 和单跑 `session19` 均在 `ownedSessions()` 后立即换名时出现 EBUSY，会话安全检查 39/40。改用带观测的临时脚本也曾一次无阻塞，不能据此判为修复。原生助手的 raw 响应在读取对象释放之前发出，客户端收完最后一个字节时，Windows 仍可拒绝目录换名。复制助手并在最后一次 flush 后暂停，空文件令整个原始响应只有头部。原实现 `redraw` 换名失败，`bc74ee283b5725c72f05e1ee7570648773d2da06` 在句柄保护下读完并冻结字节和见证，先释放句柄再发送。相同暂停点 `greenraw` 换名成功。`rawFull` 顺序运行原生文件 59/59、传输测试和会话安全 40/40，退出 0。原有目录替换、拒绝读取与内外文件保护断言未改，未给换名添加重试。
- `coreP1` 的 HTML 维护 CLI 默认计划返回失败。`htmlProbe` 对照空闲、无关同级目录创建和缺失会话根出现。后两种都返回不完整，旧实现把未枚举的所有祖先也按时间戳判定库存变化。独立检查点 `redhtml` 在扫描后只创建同级目录即失败。`c417cf6c` 只对候选计划区分祖先与已枚举目录，核验目录类型、设备和文件编号、创建时间、模式及属主字段。原清单和文件的完整检查保留。相同 CLI 注入下只有会话根出现仍拒绝，`greenhtml2` 覆盖祖先替换、清单变化和扫描根重叠，36/36、299 个断言、零跳过。原生写入互斥要求和自动回收禁用状态未变。旧失败没有记录现场祖先数据，无法判定每次都由同一干扰触发。

Classic 的附件只能在当前渲染进程内，按原会话及桥接身份暂存。完整重启后无法还原 Classic 附件字节。未确认的原文使用窗口会话存储，超出上限或浏览器拒绝存储时不能保证刷新恢复。Runtime 独立草稿只保留服务端上传收据和展示元数据，恢复仍依赖会话和工作区的服务端复核。索引无法证明身份时保留原件并拒绝该草稿的写入。

## 索引故障与降级

`rollback1` 使用临时数据目录。在发布索引后立即让子进程以 79 退出，原清单逐字节不变，重启得到两份原草稿，孤立条目没有创建第三份。用 `git archive` 导出的 `425eb18a576036dcf5aa667d0dd78316c3307f6f` 实际读取并新增一条清单记录，再升级后两份草稿身份均保留。恢复成对备份后两个文件的字节均与备份一致。覆盖的是替换之间的进程退出，未模拟断电或存储控制器故障。

## 验证入口

Windows 先将 System32 和 Git/cmd 放在 Git Bash 工具之前，TMP、TEMP、TMPDIR 指向当前用户专属的短路径，并确认祖先权限合格。所有写入均使用临时 fixture。分组用独立的 Windows 格式 `PI_GUI_CI_TEMP`，不修改共享目录权限。

```sh
node --test tests/files-surface-lifecycle.cjs tests/provider-config-store.cjs
node --test tests/runtime-registry.cjs tests/ordinary-session-runtime.cjs tests/attachments.cjs
node --test tests/model-fallback.cjs tests/stop-barrier.cjs tests/session-title-ui.cjs tests/conversation-flow.cjs
node --test tests/session-ux-p5-runtime-recovery.cjs tests/runtime-conversation.cjs tests/runtime-draft.cjs tests/runtime-attachment-draft.cjs tests/runtime-store.cjs tests/high-risk-regressions.cjs tests/conversation-flow.cjs tests/runtime-fallback.cjs
node tests/secure-files.cjs && node tests/secure-files-transport.cjs && node tests/p1-session-security.cjs
node tests/html-artifact-maintenance.cjs
node tests/provider-auth.cjs
node --test tests/provider-auth-rebuild-integration.cjs tests/provider-auth-rebuild-ui.cjs
node --test tests/native-subagent-live-driver.cjs
node scripts/run-test-group.mjs --validate
node scripts/run-test-group.mjs --group "$group" --results "$results"
npm test
```

`editfallback` 和 `lostowner2` 分别报告 55 和 101 项通过，均零失败、零跳过。Node 测试项与脚本内部检查数有包含关系，不能相加。进程追踪离线 107/107，观察启动器语法 2/2。

## 打包运行

```sh
npm run build:app -- --rebuild
MODEL_MOTION_STABILITY=1 PI_GUI_MODEL_MOTION_REAL=1 node tests/model-session-motion-electron.cjs
MODEL_MOTION_CREDENTIAL=1 PI_GUI_MODEL_MOTION_REAL=1 node tests/model-session-motion-electron.cjs
PI_GUI_MODEL_MOTION_REAL=1 node tests/model-session-motion-electron.cjs
node tests/z5-runtime-input-electron.cjs
```

复用本地 Electron ZIP 缓存。构建入口 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`，整包 376.3 MB。复制产物到隔离目录，使用观察启动器加载生产主进程、后端及页面。正常沙箱、真实 Pi、合成凭据、确定性回环模型。各运行的 763 个前端文件逐项匹配，后端和驱动摘要一致。构建目录中的原生助手与源码逐字节相符。观察窗口使用中文界面、1320×820 和 700×600 两种内容区尺寸、默认应用缩放及深浅主题。截图和报告在隔离 TEMP 下的 `pi-model-motion-<后缀>/evidence/`。

| 身份 | SHA-256 |
| --- | --- |
| Windows 入口 | `5d9149de7b415d93e7325a09d1286cbe860563f1091c53964fbf3c6c9fd5e7ce` |
| 包内 server.cjs | `60496d93ee7cdf67da3dfedd73fd6fba4cdc58284047b18bae2522c4d07be6e5` |
| 包内 secure-files/native.ps1 | `48902c1ceee3002d51806c59a691a6c6494269546f0905a3f78cc9517c9e0acf` |
| public 清单摘要 | `7c6b305c3faded58d9f5164bde35e91d2ec3267f0ea32682f5e37308dca5fdbe` |

| 运行和本机证据目录后缀 | 结果 | 核验 |
| --- | --- | --- |
| stable23 / ilUzYw | 连续 14/14，冷重启 6/6 | 三个独立草稿、两种模型带附件并行、追加、审批、停止、文件创建后自动刷新并保持预览、单个 Pi 退出。冷重启恢复第三份草稿及附件、只读原文和历史，不恢复旧审批。共 5 个模型请求，重启与核对零重发 |
| motion22 / 7HzMiU | 38/38 | 首发、模型和思考档位读回、失败恢复、并行工具、审批、滚动、窄窗口、减少动效与后台三会话。16 个回环模型请求 |
| cred22 / WWgTIZ | 3/3 | 在 537 次无关同级目录创建和删除期间，经实际服务管理界面保存到隔离 auth.json。models.json 未含合成凭据，模型请求为零 |

上述四阶段进程观测数依次为 20、13、48、15。清理均确认，残留、未知、错误、强制终止为零，`trackingError` 均为空。`stable22 / giL263` 的 14 项操作通过，观察到一个命令行未知的 conhost.exe，追踪结果不完整，退出 1，未进入冷重启。同一包未改观察判据，`stable23` 全程复跑并核对清理。早期运行在界面通过后出现 `process_cleanup_unconfirmed`，仍按失败记录。CIM 保留了已释放命令行的进程行，独立观测到系统退出信号和零句柄。观测器在创建时间可用且两者均成立时保留父子链并按已退出处理，身份不明的活动进程仍阻断验收。cred13 仍有一次未确认，单独重跑 cred14 通过。motion13 并行开窗时在 `model-row` 等待超时，截图中弹层已关闭，单独重跑 motion14 通过，未证实弹层关闭的具体原因。

生产入口拒绝第二个主窗口，保留该约束。双窗口用 `window22` 独立正常沙箱、同源 Chromium 152.0.7977.130、模拟 HTTP 与 Pi 帧，19/19。Classic 的 `render22` 使用包内页面、样式和真实提交模块，模拟拒绝，在 1320×820 和 700×600、DPR 1.5、中文与英文、明暗主题共八个组合中实测只读原文、新稿、清除动作与几何边界。`controls22` 在窄窗口的四组语言和主题组合中用 Electron 发送键盘与指针输入。Enter 展开，Tab 顺序到达只读原文与按钮，点击清除保留新稿。早期两次临时驱动分别误清了焦点及缺少字符事件，纠正驱动后全通过。人工核对了 `classic-render22/contact.jpg` 和 `final22.jpg`。`reload22` 在发送回执前刷新，仍能读到新编辑及原文，未自动重试。英文下核对控件显示英文，原有模型标签与空错误的兜底通知仍可显示中文，本轮未做全页翻译。生产截图包括 `parallel-narrow.png`、`files-refreshed.png`、`crash-before-restart.png`、`restart-review.png` 和 `background-light-narrow.png`。未改通用设计规范、思考动画或生产窗口策略。未验证正式安装覆盖升级、真实付费模型、外部凭据和两个生产主窗口。


单独执行 `PI_GUI_MESSAGE_EDIT_FIXTURE=1 node tests/message-edit-real-pi.cjs`。默认命令只输出专项开关提示。开启后 `editReal22` 在真实 Pi 1.10.0、回环模型、临时项目和会话目录上 16/16，八次模型请求，仅一份原生会话文件。故意吞掉已执行命令的响应后，核对原会话确认已接纳，未重新发送，也未回滚到旧分支。

## 本地完整回归的核验方法

清单由 `node scripts/run-test-group.mjs --validate` 产生。串行 `offline13` 从 `4e13d09b` 启动且中途有后续代码提交，在 Git 进程树测试处报 178/179、退出 1。`serial22` 在干净的 `c417cf6c` 上串行执行 `npm test`，包含 pretest 和主链，运行到消息编辑专项开关检查并退出 0。日志有 17 行跳过提示及 8 条 jsdom 缺少 Canvas 上下文的诊断。字体测量的 jsdom 降级不提供像素级证明。此前未留下退出码的 `offline2` 与 `ui2` 不计通过。最后的分组结果只统计相同产品提交与相同清单的记录。按实际 SHA、分组、命令序号、命令原文、起止时间、状态、信号和退出码逐项比对。未填写 GitHub Actions 身份或将本机结果当作远端 gate。

之前在 `3651d0fb` 仅有六组共 394 条通过，Runtime 第 50 条的目录换名失败。随后 `bc74ee28` 的 `coreP1` 在第 13 条失败，`securityP1`、`uiP2`、`faultsP3` 在第 47、27、50 条附近中断，没有退出码。`runtimeQ1` 和 `coreQ2` 运行中有 HTML 维护提交，不用于最终结果。新一轮仅使用 `c417cf6c` 的独立记录。

七个分组共 460 条命令，退出码均为 0。计划 SHA-256 为 `140e6d13d28affa5c83f8bf2bbb6edaff36c33cd6cfd64e7f37ca520d2944a4d`。原始记录为各日志代号后附 `-results` 的文件，核对结果为 `canonical-c417cf6c-proof.json`。最后一列仅统计可识别的跳过日志行，不能当成跳过用例总数。

| 分组 | 日志代号 | 通过的叶命令 | 跳过提示行 |
| --- | --- | ---: | ---: |
| core | `coreR2` | 79/79 | 5 |
| ui | `uiR3` | 73/73 | 7 |
| security | `securityR3` | 69/69 | 1 |
| native | `nativeR1` | 39/39 | 2 |
| faults | `faultsR1` | 68/68 | 0 |
| integration | `integrationR2` | 66/66 | 0 |
| runtime | `runtimeR1` | 66/66 | 2 |

`integrationR2` 中原生文件 59/59，`runtimeR1` 中会话安全 40/40、消息编辑服务 60/60，`securityR3` 中 Git 安全 56/56，`coreR2` 中供应商管理批次通过 416 项。运行时看到平台限制的项目单独列在下节。

复跑时保留原请求和断言，降低共用机器上的套件并发量。以下失败有后续通过记录，但没有证据把每条都确定归因于负载。

- `integrationJ` 在观察另一终端退出时首个终端已经退出。`integrationM1` 通过原有独立空闲计时、输入续期与只读观察测试。
- `coreL2` 的 HTML 维护默认 plan 响应缺少预期策略，`coreM1` 搜索 4 个有效会话得到零项。`coreN1` 按原始输入通过同一维护测试、5 种会话大小、3 个搜索位置、历史读取及 8 MiB 分批检查。
- `runtimeJ` 的投递测试有一次 ECONNRESET，另有三项原生子任务夹具超时。`runtimeL2` 已通过投递与默认工具授权，三路并行仍有两项超时。`startup20` 在原 15 秒期限失败后继续观察，分别在 20095 ms 和 16611 ms 到达三路运行与完成，每路一次 prompt。该诊断仍按失败记录，未放宽原测试限时。原测试依赖确定性的模拟 Pi 子进程，与本轮独立审查工具的启动故障无关。

## 扩展检查、限制与处置

追查 `4a47ab3d..5d23584` 的测试修改，核对了 #160–#174 中会话并行、预测、模型、标题、服务配置、文件面板及设置相关改动。重点包括运行中追加和停止、同一 owner 的迟到帧、Tab 插入与 IME、标题优先级、文件预览、终端和浏览器工作台、切换项目及跨窗口草稿。同一轮发现的模拟协议问题已在 `19ca449f`、`6641e272`、`a58be4c3`、`619be748`、`04823eff` 和 `b49e6e45` 修正。替换了依赖旧 HTTP 表达式的标题源码正则，改为驱动真实 submit 和 response。未发现新增 `.only()`。旧版给四个 Windows 凭据用例增加的环境跳过条件在本机隔离 TEMP 内未触发；新增压力用例在同一环境实际执行。文件符号链接权限、POSIX 权限位、SACL 特权与限定 Windows 构建上的对象恢复矩阵仍有平台跳过，不计作已验证。

保留失败记录。Git Bash 最初选错 whoami，切到 System32 后仍有共享 TEMP 权限不合格。另有三项 Git 索引长路径场景在建 fixture 时失败，换用短路径后 security 通过。第一次 integration 在双输入区的 HTTP 夹具失败，修正后又遇到一次配置目录换名 EBUSY，未改变原场景，重跑通过。core 的 OAuth 显式重试失败见前表。另一次主题测试在清理时比较了正反斜杠两种 TEMP 表示，改用 Windows 原生路径。`coreI` 的 Git 超时检查中，4 个后代进程均可见且清理成功，但 Git Bash 直接启动的命令行是 `git`，未经过 Windows Git 启动器，无法满足 `git.exe` 见证。优先使用 `Git/cmd` 后 `git14` 179/179，原断言和超时均保留。

## 独立审查与回滚

独立功能与故障注入工作流 `d7c5e628-9af0-4986-91e1-5f84d0d0c1d9` 以及覆盖最终提交的同协议重试 `e394a8dc-4612-4058-8576-4d87cc371bef` 均在启动阶段失败。重试的功能进程 `c534a63c-8880-4228-a027-0b234563529d` 和故障注入进程 `b2a655be-f322-4ad2-b941-a012cfb7d51e` 均无报告。宿主 Pi 1.10.0 的依赖解析缺少 `@earendil-works/chord` 和 `@earendil-works/chord/context`。未修改全局安装。`pi-subagents` 执行规则要求改用其他方式前获得明确许可。尚无独立审查结论，不能据作者自测宣布 Blocker 和 Important 已清零。本报告记录提交前的本地结果。PR CI 和人工验收另行记录，合并和发布未授权。

回滚先停止隔离应用及其后端，按[索引与备份](runtime-recovery.md#项目草稿索引与备份)保存同一时点完整副本。若需对照基线，在新目录执行以下命令，保留当前修复分支与证据。

```sh
git worktree add --detach ../pi-v12-baseline-check 5d23584c088eb2e86da571c12fc0d1d41b1ddb41
```

在修复分支执行 `git diff --binary 5d23584c..c417cf6c | git apply --reverse --check --whitespace=error -` 已通过，未执行实际撤销。若要在分支上生成撤销变更，先在干净的交付提交创建专用回滚分支，确认以下区间只含本次提交。仅撤销该范围，禁止覆盖后来用户修改。

```sh
git switch -c rollback/v12-stability
git log --oneline 5d23584c..c417cf6c
git revert --no-commit 5d23584c..c417cf6c
git diff --cached --check
```

回滚代码不会复原被写入的数据。恢复时在隔离副本核对两份元数据、草稿、上传和历史，确认后再决定是否切换。旧版仍可能重现本报告列出的缺陷。
