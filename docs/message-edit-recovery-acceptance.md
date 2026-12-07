# 消息编辑事务恢复：PR #137 增量验收

- 目标：仅修复清理失败无法重试与接受确认时序竞争；不改变多会话架构、消息/Composer 布局或已验收动效。
- 分支：`fix/message-edit-html-composer`；before HEAD：`ad2c19631f6b04b8637e3c2f8cb00c1a577eeb06`。
- 证据状态：本报告对应上述 HEAD 加待提交 diff。独立增量复审受基础设施阻塞；本报告不代表代码验收或合并许可。
- 环境：Windows、Node v24、Electron 44.4.3、外部 Pi 1.8.0；所有验证写入都在唯一 `os.tmpdir()` fixture。
- 基线完整 CI：[47681296242](https://github.com/HYJ1817/pi-gui/actions/runs/47681296242)，head `ad2c1963`；五组 canonical、产物检查、CI gate 成功。此基线不证明当前新增 diff。

## 实现与安全边界

1. `server/session-runtime.js`、`server/pi-supervisor.js` 按资源记录清理进度；并发调用共用一次尝试，失败项允许重试，成功项不重复执行。事务记录保留到原清理权威确认结束。
2. `server/runtime-registry.js` 允许同一事务重试已 retired 的原 Runtime；确认 adapter、绑定资源和 lease 全部清理后才移除 live。完成凭证只提供原事务 status/recover，不授予执行权限，也不能创建第二个 writer。
3. `server/message-edit-recovery.js` 组合 Classic 的维护暂停、资源清理、writer/工具 lease 确认和原 session 文件恢复。整树退出确认失败时保留维护屏障；wrapper 退出不构成成功凭证。
4. `server/message-edit.js` 用绑定原 owner、bridgeRun 与 native session 的新鲜快照确认活动分支。`message_start`、一次 idle、读取失败或相同文本的废弃分支不能独立认领接受；Pi 1.8 的事务内元数据链仍兼容。
5. 未知发送结果保留保护，不回滚或重发。导航尚未完成且编辑 prompt 未发送时，显式恢复可以隔离原执行通道，即使 Pi 的导航钩子持续报告 busy；只读 status 不隔离。Stop 会吊销事务最初捕获的发送守卫。
6. `public/ui/message-edit.js` 用本地持久化保留恢复句柄与草稿；旧 sessionStorage 首次读取迁移。应用后端换代后只降为草稿，须重载原生历史并重新预检 session/entry，不能自动重放。

没有新增依赖、下载或全局 Pi/npm 修改；生产实现只使用外部 RPC 和公开扩展契约。工具权限、owner/generation、工作区、原生 session 和稳定 entry/parent/leaf 校验继续适用。历史编辑不自动撤销已执行文件/工具动作。

## 定向测试

命令均实际运行并以 exit 0 结束；表内数字来自本次输出，skip 不计入分母。

| 命令 | 结果 |
| --- | --- |
| `node tests/message-edit-service.cjs` | 60/60 |
| `node --test tests/message-edit-races.cjs` | 22/22，0 skip |
| `node tests/message-edit-http.cjs` | 12/12 |
| `node tests/message-edit-ui.cjs` | 52/52 |
| `node tests/session-runtime.cjs` | 14/14 |
| `node tests/runtime-registry.cjs` | 62/62 |
| `node tests/pi-supervisor.cjs` | 28/28，真实 Windows guardian/RPC/整树清理 |
| `node tests/pi-update.cjs` | 175/175 |
| `node tests/bridge-state-recovery.cjs` | 78/78 |
| `node tests/native-subagent-launch.cjs` | 22/22 |
| `npm run test:session-concurrency` | exit 0，51.6s；包含 parallel integration 50/50、scoped mutation 70 cases / 582 assertions、driver safety 39/39；完整输出留 TEMP |
| `npm run build:app -- --rebuild` | exit 0；SEA 141.0 MB，Electron 整包 375.0 MB |
| `npm run test:app` | 27/27，25.3s |
| `node scripts/run-test-group.mjs --validate` | 430 canonical leaves：core 348 / UI 28 / security 28 / native 4 / faults 22；仅清单校验 |
| `git diff --check` | 通过 |

新增竞态套件覆盖迟到落盘、状态/恢复并发、owner/bridge/native session 换代、Stop、相同文本废弃分支、retired 清理重试、部分成功不重放、Classic 原树确认、child `close` 与 `exit` 区分、非 Windows 进程组确认路径、原文件恢复、B/C 并行隔离。调度由事件或 Promise 屏障控制，不用固定 sleep 选取竞态时序。

相对 PR 基线，UI 从 46 增至 52、session-runtime 从 13 增至 14，新增竞态 22 项；没有删除无关测试或削弱断言。canonical leaves 从 429 增至 430，因为新增竞态套件进入唯一 `npm test` 链。完整本地 `npm test` 按用户约定未运行；新增提交的完整 PR CI 待验证。

## 打包后的真实 Windows Electron / Pi

真实 `dist-app/Pi GUI-win32-x64` 复制至 TEMP 后启动；生产 main/backend/renderer/guardian 保持原文件内容。仅 TEMP 副本的应用入口挂接观察 bootstrap；这区别于零观察层启动。正常沙箱：`sandbox=true`、`contextIsolation=true`、`webSecurity=true`，没有 `--no-sandbox`。

普通场景重跑：phase1 **18/18**、完整应用重启后 phase2 **6/6**，两次 exit 0；16 个回环确定性模型请求，Renderer console error 均为 0，10 张截图。

证据根：`%TEMP%/pi-gui-real-acc-Eh8OY5/evidence`；报告 `phase1.json` / `phase2.json`；日志 `%TEMP%/pr137-normal-electron-final.log`。覆盖首条/中间/连续编辑、思考等级变化、模型失败后编辑、重启恢复、多会话，以及此前 HTML 和 Composer 已验收行为的保留。

故障专项入口：`PI_GUI_EDIT_RECOVERY_ELECTRON=1 node tests/fixtures/message-edit-recovery-electron.cjs`。实际 Pi 使用隔离 agent 目录的公开 `session_before_tree` / `before_agent_start` 钩子，以 Promise 屏障暂停导航/发送；清理失败由对应 TEMP prompt 目录内非空文件触发。真实 Pi CLI、生产后端、RPC 应答及 guardian 均不替换。模型只访问回环服务，不使用用户 auth 或外部付费供应商。

故障专项结果：**faults 12/12 + restart 5/5**，两个 phase 均 exit 0，`EDIT_RECOVERY_REAL_ACCEPTANCE_PASSED`。覆盖：真实导航钩子阻塞时唯一恢复句柄、首次清理失败显式返回 `cleanup_pending`、清理未确认前拒绝重开、B/C 保持原 owner 继续运行、旧时间线卸载后仍保留清理重试入口、重复恢复共享一次尝试、隔离后草稿与权威历史保留、迟到接受不重发、应用完整重启后草稿保留且不自动重放、重启后同一 native session 且编辑恰好接受一次。

证据根：`%TEMP%/pi-gui-edit-recovery-*`（最新一次见该目录下 `evidence/faults.json`、`restart.json` 与 `cleanup-failed-protected.png`）；日志 `%TEMP%/pr137-fault-electron-hooks-final.log`。

## 首次失败与修复历史

- 原传输代理夹具改变了启动身份，Runtime 不能确认 Pi 包；改为真实 `pi.cmd` 与公开扩展钩子。直接以 `.js` 入口作为 Classic shell 命令同样无法完成启动，不作为通过结果。
- Pi 自动扩展发现只认 `.js` / `.ts`；夹具最初的 `.mjs` 未加载。TEMP 项目原来没有 instructions，无法按真实启动参数找到 prompt 资源；补充仅该 TEMP 项目的配置。
- 真实导航钩子被阻塞时 Pi 报 busy，显式恢复未进入清理。新增确定性断言在修复前失败、修复后通过；仅扩展“导航中且编辑 prompt 未发送”的显式隔离路径，保留清理确认屏障。
- 故障夹具最初只等待提交按钮启用，早于异步预检完成，误报草稿未恢复。证据显示草稿仍为 `draft:true`、原 session/entry 不变；夹具改为等待真实编辑目标预检完成，没有以产品改动掩盖该假红。
- 首次失败和重跑保留于各自 TEMP world 与 `pr137-fault-electron-hooks-v*.log`，不覆盖为成功。

## 独立审查与剩余事项

原 pi-subagents workflow `bd4e2e24-693c-435b-a8b7-8569405c6a9e` 的两项独立审查均未启动：宿主 `@earendil-works/pi-coding-agent` 无法提供 `@earendil-works/chord`、`@earendil-works/chord/context`。本轮只读解析复核仍为 `MODULE_NOT_FOUND`；未修改全局 npm。0/2 是基础设施失败，不是审查通过或代码失败。

经用户批准改用已安装的只读审查程序后：`claude` CLI 返回供应商 429（周配额耗尽），`codex` CLI 返回 ChatGPT 用量上限，二者都未产生结论。最终使用本机 `pi` CLI 的新进程、新上下文，仅启用 `read/grep/find/ls`（无 bash、无写入）完成两轮只读审查，模型为 `magpie/xingchiapi/gpt-6.1-sol`。审查者未运行测试或应用，只读 diff 与代码。

第一轮（安全）：Blocker 4 / Important 3 / Pre-existing 1。处置：

- 已修复：完成凭证改为按 `conversationId + requestId` 建键，并要求与 retired `closedOwner` 全字段一致；`recover` 的会话归属核对移到任何终态返回之前；受限 Runtime 的 `dispose` 不再无条件调用空的 `messageEdit`；跨消息接回事务时不再用当前消息文本覆盖原草稿。
- 误报（已核对代码）：受管进程 `invalidate()` 会 await `terminate()` 并在 `stop_unconfirmed` 时 reject，Classic 隔离的 `Promise.allSettled` 因此返回 `cleanup_pending`；不存在“后台吞掉失败后仍报告 completed”的路径。
- 设计内行为：`started` 应答即视为已接受；未知结果一律保留保护并走隔离，不用一次 idle 快照回滚。

第二轮（功能 + 安全）：Important 5，均已修复：

- Runtime 清理失败后刷新渲染器会丢失可用的恢复身份：持久化记录现在保存完整原 owner，`resumeRuntimePendingEdit` 与恢复按钮优先使用该 owner，而不是退役后已轮换 `runtimeGeneration` 的实时快照。
- Classic 重试把 `exit` 当成 `close`：现在要求 child 真正 `close`；`exit` 单独到达不再构成清理完成。
- 生产 `killTree(confirm)` 对已退出 child 直接返回 false，Classic 无整树凭证时无法收敛：这是有意的 fail-closed。测试已改为断言“每次重试都保持 `cleanup_pending`、不创建替代 writer”，不再用伪造的第二次成功掩盖该行为；逃生路径是关闭会话/应用（文档化的不可确认状态出口）。
- 非 Windows 上 `killTree(confirm)` 恒为 false：已补 POSIX 进程组确认（`kill(-pid)` 后以 `ESRCH` 证明整组消失，5s 上限）。macOS/Linux 未实机验证。

剩余风险：Classic 的整树凭证只覆盖“确认原语成功”的情形；wrapper 自行退出且无凭证时事务会保持保护直到用户关闭会话/应用。真实 Windows `taskkill` 与 POSIX 进程组行为在故障注入下各有一条静态路径证据，平台实机矩阵仍不完整。

真实模型供应商、macOS/Linux、安装/升级/签名不在本次证明内。构建保留既有字体源对应许可审查与 SEA 签名警告；真实窗口退出阶段保留既有 `visual-replies-release-frame` handler 警告，两阶段 exit 0 不等于主进程零警告。

回滚：按业务 / 测试 / 文档提交边界逆序 revert 本轮增量，再执行 `npm run build:app -- --rebuild`；不删除或重写原生会话文件。运行中的 writer 必须先按正常清理契约退出，回滚不替代清理确认。

当前状态：实现与本地定向验证已有证据；故障专项、独立复审及新提交 CI 分别记账。PR #137 保持 Draft；不合并、不发版。历史基线记录见 [message-edit-resend-acceptance.md](message-edit-resend-acceptance.md)，当前产品行为见 [conversation-ui.md](conversation-ui.md#历史消息编辑与重新生成)。
