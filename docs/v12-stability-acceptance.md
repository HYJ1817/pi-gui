# v1.2 稳定性回归与 Windows 验收

## PR #175 第二次整改

[草稿 PR 及最新检查](https://github.com/HYJ1817/pi-gui/pull/175/checks) · [上一轮交付快照](https://github.com/HYJ1817/pi-gui/blob/7583ac045ad997ab9d9ff1c7e1ac3d3dc9d925c0/docs/v12-stability-acceptance.md)

### 本轮范围与证据归属

- 风险为高。远端 main 为 `5d23584c088eb2e86da571c12fc0d1d41b1ddb41`，整改起点为 `7583ac045ad997ab9d9ff1c7e1ac3d3dc9d925c0`。上轮 [CI 50352856573](https://github.com/HYJ1817/pi-gui/actions/runs/50352856573) 仅作基线。用户首轮验收发现的三项 P1 和 Windows 风险均实测复现。
- 重建和运行 Windows 包时为 `2e97e96f6a0f5f2f98f53f50098f21d2c7389759`。后续 `a1389908b03b73a5f23140ed83ab947f8b447921` 只增加两处测试，产品文件相同。含本报告及截图的交付提交用 `git log -1 --format=%H -- docs/v12-stability-acceptance.md` 查询。最终 SHA、该 SHA 对应的 PR CI 运行及检查结论在 PR 正文和交付消息记录。
- 本次不改变正式安装、全局 npm、用户数据、存储格式、UI 布局或思考动效。所有可写操作针对隔离工作树及临时测试数据。以下按代码变更、Windows 真实操作、模拟故障、独立审查和远端检查分别记录。

### 故障复现与修复

| 问题及日志 | 修复前的可复现行为 | 修改及复验 |
| --- | --- | --- |
| P1-01，`redRetry` | Runtime 首发收到 Pi 预检 429 拒绝，备用接纳，输入仍为原文，附件与未确认状态没有随备用请求结算。 | `73a1170e` 在备用派发前登记本次提交的原生回执，核对相同后端、运行代次、会话及请求。等待期间沿用同一提交锁，连续拒绝仍可切换。全部拒绝、停止、换代或结果未知不清稿，接纳时只清提交版本及其附件。 |
| P1-01 关联，`preBuild`、`redGen` | 真实 Pi 先接纳，回环主模型生成失败，备用成功。打包界面仍提示上轮待核对。离线复现发现旧请求的中断行残留。 | 按服务端 `execution_submission.fallbackOf` 关联请求，只在匹配成功终态清除该链的旧行。发出后执行失败时保留原文供只读核对。两次生成失败再成功、原生接纳早于 HTTP、等待期间改稿或同文重输、切换、停止、重启及全部预检拒绝均已回归。 |
| P1-02，`redClassic` | `stop-barrier` 26/27。两次各 70,000 字符的原文在页面累计为 140,002，窗口存储仅有 70,000。 | `c69da86a` 将未确认文本累计上限统一为 262,144 个 UTF-16 码元，包含分隔符。配额不足时保留页面副本并提示刷新前复制。已测超限、配额、清除失败、后续可写和真实刷新，未截断原文。 |
| P1-02 关联，`redReview` | Runtime 旧行和新原文各 70,000 字符，超过核对上限，首次改稿零警告。 | 两个输入界面共用 `watchSubmittedPrompt`。首次失败即时提示一次，允许后续补存。容量释放后可写回，原有行保留。Runtime 上限仍为 131,072 个码元。 |
| 读取异常，`redRead`、`redDismiss` | 旧版只对目标键的 `getItem` 注入异常，写入仍可用。Classic 和 Runtime 均覆盖未读出的旧正文。查看后另一窗口新增一行，旧版清除返回成功，两行一起消失。 | `a710d4bd` 区分键不存在与不可读。Classic 新原文单独保留并告警，清除此副本只重新显示旧记录。Runtime 读取或解析失败拒绝修改，写入与删除均回读。复测 `read-confirm` 保留 140,002 字符及原 Runtime 行并提示一次。`greenDismiss` 拒绝删除且保留两行。恢复读取后只删除已核对行。 |
| P1-03，`redLaunch` | 初次校验后异步删除索引，启动意外成功。 | `48d2afc7` 复核内存对象、请求、类别与磁盘，覆盖准入、配置解析、工厂、启动、ready 回调、resume 和 open 复用。失效后同步撤销归属，清理确认后释放租约。六种注入均须拒绝，清单不变，损坏或缺失的索引未被改写，历史可开，恢复原索引后可显式重试。另测其他项目与并行实例隔离。 |
| Windows ACL，`redWin` | 在隔离目录第二次原生权限读取后改变祖先 ACL 并增删同级目录，写授权得到 true，紧接着重新检查得到 false。 | `423ecd73` 保留路径、对象身份及私有文件检查。两次权限摘要一致但目录时钟仍变时，在 PowerShell 进程就绪后用完整见证包围实时权限读取，返回前再核对。仅纯时钟变化最多重新取样 16 次，无法确认即拒绝。原生复验拒绝变更，合成凭据字节未变。 |

### Windows 实测

Windows x64 10.0.26300，Node 24.22.1，Electron 44.4.3，Pi 1.10.0。用本机已有 Electron 缓存运行 `npm run build:app -- --rebuild`，以 `dist-app/Pi GUI-win32-x64/Pi GUI.exe` 的隔离副本、正常沙箱和真实 Pi 执行。五阶段分别核验 763 个 public 文件、后端、原生助手、驱动身份和进程清理。以下为最终包的结果。

| 运行及证据目录后缀 | 操作和结果 | 观察进程数 |
| --- | --- | ---: |
| `stableR3 / 12kTqv` | 回环模型，连续操作 17/17，冷重启 6/6。三个会话，附件，限流后仅一次备用请求，审批，追加和停止，文件树保留预览，Pi 异常退出，重启核对。共 7 次回环请求，重启及核对未重发。 | 23、15 |
| `credR3 / ONdZfa` | 原生凭据管理 3/3。538 次同级活动期间成功保存，合成密钥未进入模型配置，模型请求为零。 | 16 |
| `motionR3 / FdWYQo` | 真实 Pi 配合回环模型，38/38。模型选择、并发工具、审批、停止、失败后再次发送、滚动和减少动态效果，16 次回环请求。 | 40 |
| `dsR3175 / zjIT2G` | 用户授权的 WorkBuddy DeepSeek 专项 9/9。隔离驱动只选 `magpie/workbuddy/deepseek-v4.1-flash`。本地 small 模型返回一次 429，携合成附件的备用请求真实返回 77，Pi 读回目标模型。直接发送真实返回 219。切回另一个会话仍有新稿及附件。目标会话共三条 prompt 命令，包含首次本地模型的生成失败，无工具调用。 | 18 |

每阶段均退出 0，清理报告确认，无残留、身份未知、强制终止或跟踪错误。真实模型只接收隔离测试内容，未对真实供应商制造限流。两次真实回答只证明所测请求，不推断服务稳定性与计费。早期 `ds1` 在旧包也得到两次回答，不计入本表。

- 入口 SHA-256 为 `5d9149de7b415d93e7325a09d1286cbe860563f1091c53964fbf3c6c9fd5e7ce`，包内后端为 `9a2734b5e3f7b44a36b68d1791d78f7ae3648192d5b487c62a538a535e11db16`，public 清单为 `bf7b997a49659c515294fe3e5ae72164952890f828a8a76362c3fedf19de7b39`。
- [正常沙箱桌面截图](ui/evidence/v12-stability/desktop.jpg) 上排为回环备用完成及冷重启核对，下排为 WorkBuddy 回退成功和独立会话未发送稿。使用 1320×820 与约 700×600 的窗口，DPR 1.5，图片按比例缩小，均为合成数据。

### 真实渲染与模拟边界

- `classR3175` 加载包内页面及模块，模拟 HTTP 和 Pi 拒绝。累计 140,002 字符在同窗口真实刷新后逐字一致，保留新稿，零自动发送。深浅色、中英文、1320×820 与 700×600 共 8 组，DPR 1.5。窄窗 4 组用 Enter 展开，Tab 到只读字段和按钮，鼠标清除后新稿仍在。初次启动临时驱动继承了 Electron 的 Node 模式，退出 9，清除该进程的模式变量后按正常沙箱重跑。
- `rtcFinal` 在相同尺寸对主界面和独立面板注入配额错误，中文深色和英文浅色合计 8 组。首次改稿即时警告，拒绝后对应界面仍有提示，每组一次派发且保留新编辑。临时 HTTP 驱动最初重复返回同一对象，触发 `_runtimeReadSequence` 重定义错误。改为逐次返回独立解析对象后按原断言通过。[窄窗存储告警截图](ui/evidence/v12-stability/review-storage.jpg) 上排为 Classic，下排为 Runtime 弹窗和主界面。
- `doubleR3175` 真实 Chromium 152.0.7977.130，两个沙箱窗口与模拟回执，19/19。检查跨窗口改稿、无关回执、迟到接纳、导航与刷新。保留生产单主窗口限制。
- `suiteR3` 的真实 Pi 编辑专项 16/16，使用回环模型，8 次请求、1 个会话文件，覆盖丢弃真实导航回执、丢弃已接纳发送回执、重启和分支恢复。未实际安装、升级、签名发布或接触真实用户会话。

### 本地定向回归

- `regression175final` 针对 `a1389908` 使用 `node --test --test-concurrency=1` 串行跑 23 个测试文件。Node 报告 190 项通过，失败、取消和跳过均为零。独立脚本内的断言与 Node 用例有包含关系，不相加。覆盖普通发送、steer、停止与重发、换代和迟到回执、标题和输入预测、附件及核对、历史编辑与分支、文件树刷新。
- 代表性脚本内结果包括 Runtime 对话 314/314、回退 70/70、Classic 回退 93/93、停止屏障 27/27、附件 82/82、Runtime 附件 39/39、草稿 50/50、普通会话 49/49、注册表 103/103、刷新回归 23/23、消息编辑服务和界面分别 60/60、52/52，高风险回归 28/28。新增断言在已有用例内执行，部分套件计数不变。
- 同一命令链继续执行 `npm run test:session-title-ai`、`npm run test:surfaces`、`npm run test:session-ux-p5-recovery`，退出 0。文件面板生命周期 30/30，文件恢复竞态 37/37，Runtime 恢复 45/45，含弹窗和主界面的配额告警。
- `provider175final` 在 `a1389908` 运行供应商管理、OAuth、授权集成和界面、认证、网络策略、凭据打开与修复专项，依次通过 417、84、81、158、41、28 项。最后的凭据桌面驱动 24 个断言通过，整个命令链退出 0。
- `aclFull` 的供应商存储 46/46、认证 158/158、集成 33/33。第二轮独立审查后，`aclRepeat175` 在未插桩 Windows 代码上连续执行两个原生场景 5 轮，均 2/2，无跳过。每轮含每 10 ms 增删无关同级目录时的一次资格判断和两次写授权，以及变更权限后的拒绝。
- `helper175` 在临时模块副本中用三种独立的真实 PowerShell 脚本代替权限查询，观察原有进程处理的失败分支。意外输出、退出码 12 和挂起分别在 481、419、10,057 ms 返回 false，均观察到进程关闭，原超时值保持 10,000 ms。这是进程故障模拟，权限正确性由原版 Windows 原生测试单独证明。
- `node scripts/run-test-group.mjs --validate` 解析 460 条命令，Core 79、UI 73、Security 69、Native 39、Faults 68、Integration 66、Runtime 66。按[测试执行政策](testing.md#测试执行政策)，本轮完整证明使用当前 PR CI。本地定向结果及上一轮的串行结果均不作本轮完整证明。

<details>
<summary>重跑本轮定向测试</summary>

在隔离 Windows TEMP 中执行，PATH 优先使用 System32 和 Git 的 cmd 目录。真实 Pi 编辑及桌面专项需另按测试文档准备环境。

```sh
node --test --test-concurrency=1 tests/stop-barrier.cjs tests/model-fallback.cjs tests/runtime-fallback.cjs tests/runtime-conversation.cjs tests/runtime-draft.cjs tests/runtime-attachment-draft.cjs tests/runtime-store.cjs tests/runtime-registry.cjs tests/runtime-http.cjs tests/ordinary-session-runtime.cjs tests/session-ux-p5-runtime-recovery.cjs tests/high-risk-regressions.cjs tests/conversation-flow.cjs tests/attachments.cjs tests/runtime-prompt-suggestion.cjs tests/session-title-ui.cjs tests/files-surface-lifecycle.cjs tests/message-edit-service.cjs tests/message-edit-ui.cjs tests/session-runtime.cjs tests/runtime-nav.cjs tests/runtime-finish-ui.cjs tests/session-tree-scope.cjs
npm run test:session-title-ai
npm run test:surfaces
npm run test:session-ux-p5-recovery
npm run test:provider-management
node tests/provider-auth.cjs
npm run test:provider-p2
```

</details>

### 独立审查与处置

第二轮由两个独立的 WorkBuddy DeepSeek 上下文只读核验 `7583ac04..2b0004e679ddd1cda25cd5a59df020ef8f431887`，并回看 main 以来的相关代码。两项审查均判定该中间提交不通过。两份报告各列两项 Blocker，去重后为同一组读故障。无 Important。审查期间分支继续前进，旧结论按目标快照归属。

| 编号 | 证据与处置 |
| --- | --- |
| 功能 B-01、故障 F2 | Classic 已存 140,002 字符遇读取异常被 5 个字符覆盖。已在 `a710d4bd` 修复，复跑同一探针保留完整旧值。 |
| 功能 B-02、故障 F1 | Runtime 写入与清除把不可读当成空列表。已在 `a710d4bd` 修复，`a1389908` 增加清除与双界面回归。 |
| 故障 F3，Nit | start 阶段测试曾允许意外成功。已在 `2e97e96f` 与其他阶段统一为 `assert.rejects`。 |

独立故障审查另测 Windows 配置存储 46/46、OAuth 158/158、原生文件 59/59、HTML 只读维护 36/36 场景共 299 断言，以及权限摘要不匹配、成功和见证异常时子进程退出。插入同步日志增加延迟后，连续目录活动场景曾出现一次保守拒绝，未见错误授权。极端持续变动下若无法取得稳定见证，存储仍会拒绝操作。最后一次核验之后的外部权限变化也无法由先前结果保证。

第三轮复审范围为 `2b0004e6..a1389908b03b73a5f23140ed83ab947f8b447921`。两轮之间后端代码未改变。功能复审独立执行 5 套测试和自有故障探针，B-01、B-02 已关闭，Blocker、Important 和 Nit 均为 0。独立故障注入复审另跑 6 套测试和 32 项探针，F1、F2、F3 均已关闭，Blocker 0、Important 0、Nit 1。两项增量复审均通过。合并与发布均未授权。

**N-1，非阻断，已复现，未修复。** `public/runtime-draft.js` 的 `writeRuns` 写入成功后，若紧随的验证读取恰好抛错，调用者会收到失败提示。下一次编辑或拒绝收尾时，`watchSubmittedPrompt` 可能对同一请求再次追加相同正文。作者用 `duplicate175` 在第二次读取注入一次异常，实际为一条警告、原文从一份变两份，“只有一份”的断言失败。新稿仍在，没有额外命令。该情况影响只读核对显示和可用容量。第三轮保留已复审代码，后续处理需区分同次保存重试与用户有意输入相同的追加指令。

### 限制与回滚

- 已验证另一窗口在查看后、清除前新增记录的时序。浏览器的 `localStorage` 跨进程读改写没有原子比较交换，本次未证明任意两次同时写入均不会冲突。
- 此专项没有验证不同 Windows 版本、非 Windows 原生权限、硬件断电、正式安装升级、外部供应商真实限流或其他模型。Classic 附件只能在尚存的原页面按身份恢复。超容量或禁用存储时请按提示在刷新前复制。独立弹窗使用共享提交与恢复机制，仍按既有设计由中央会话提供自动模型回退。
- 先退出应用、确认后端停止，按[索引与备份](runtime-recovery.md#项目草稿索引与备份)保存同一时点的数据和浏览器配置副本。在干净交付提交上新建本地回滚分支，确认区间后逐一反向撤销本轮提交。若需撤销整个 PR，将起点改为 `5d23584c088eb2e86da571c12fc0d1d41b1ddb41`。恢复数据须单独核查，回滚代码不能复原存储内容。
- 在 `a1389908` 重跑 `rollback175final`，索引替换后子进程以 79 退出。原清单逐字节不变，只恢复两份有依据的草稿，孤立索引无效。用 `425eb18a576036dcf5aa667d0dd78316c3307f6f` 读取并新增一条历史再升级，原两份独立身份保留，成对备份恢复逐字节一致。
- 已在 `a1389908` 对本轮与整个 PR 两个范围执行 `git diff --binary` 配合 `git apply --reverse --check --whitespace=error -`，并在隔离 Git 索引反向应用补丁，均与起点文件树完全相同。未对工作区或用户数据执行回滚。以下操作仅在决定回滚后进行。

```sh
git switch -c rollback/v12-review
git log --oneline 7583ac045ad997ab9d9ff1c7e1ac3d3dc9d925c0..HEAD
git revert --no-commit 7583ac045ad997ab9d9ff1c7e1ac3d3dc9d925c0..HEAD
git diff --cached --check
```

---

## 上轮历史材料，截止 7583ac04

下方保留上次交付时的记录。文中的“本轮”、测试统计、独立审查状态及回滚范围均指首次交付，后续结果以上方整改记录为准。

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
