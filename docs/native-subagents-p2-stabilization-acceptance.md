# 原生子代理 P2 收敛修复验收

日期：2026-12-01～02。仅处理结果回传阻塞、终态任务资源清理入口、长期运行资源与投影开销三个问题。

- 分支：`feat/native-subagents-p2`。
- before HEAD：`13219d8756d5a62968c1ee8d97c20f1f90d67d2d`；核对后远端与本地一致。该 SHA 未查到可信完整 CI，不追认成功。
- 行为提交 `d85e74ae`，测试基建提交 `2a5a8534`；真实模型验收驱动修正提交 `690c12d9`（仅 `tests/`）；证据覆盖这些提交的实际文件树。仅补报告的交付 SHA 用 `git log -1 --format=%H -- docs/native-subagents-p2-stabilization-acceptance.md` 定位。
- 风险：高，涉及 native 结果持久化证据、Stop/owner 换代和资源释放资格。
- 不纳入、不删除任务外的既有未跟踪文件；不新增依赖、设置项或第二套 Runtime/进程池。

## 三个根因与修复

1. **结果回传**：原来 bridge 用整个 inflight 集合作为下一批准入条件，单条 ACK 异常会阻塞后续。现在 `service.claimDeliveries` 把上一传输窗口独立转为持久化 `delivery_unknown`，仅认领新 pending。bridge 保持单窗口、每批 4 条和 64 KiB 响应限制；独立 worker 依 native branch、owner、digest 和磁盘证据对账，不重发未知结果。Extension 只留当前批次和在途 ACK，不将 send 返回当作落盘证明。Stop 在发送前核对私有 fence；session mutation 撤销失败时拒绝写入。
2. **终态清理**：原来 GUI 按执行终态屏蔽 cancel，忽略服务层 cleanup 状态。现在 `needsTaskStop`、routes/service 和原始运行 owner 共同决定清理资格，沿用按钮和接口，终态显示「重试清理」。只更新 cleanup，不改执行结果/历史；确认清理后隐藏无效操作。重启后缺少原始可信清理 owner 的历史保持只读，不强制解锁或删除 Worktree/分支。
3. **资源和投影**：原来结束记录、监听器和临时文件权限缓存缺少释放，单项进度重复广播整组、同一批帧重复同步写盘。现在确认释放后回收运行对象，scheduler 真正空闲后通知 workspace group 回收；仅发布改变的 task，同一事件循环合批累计进度。生命周期转移、revision、snapshot 和重连恢复保留。

## 修改范围及对象生命周期

主要函数：`bridge.route/scheduleReconciliation/resetScope`、`authority.reconcileDelivery`、`parent.invalidateScope/stop`、Extension `deliveryLoop/permit/acknowledge`、`service.claimDeliveries/reconciliationReceipts/canStopFromUi/retryCleanupFromUi/changed`、`orchestration.cancelFromUi/observeProgress/onCleanupConfirmed`、`workspace.release/unref`、`conversation.finish`。`rpc-bridge`、`child-env` 和 `server.js` 只补对应撤销/隔离/清理接线。

前端只改 `subagent-model.js` 的 cleanup 权限、revision 合并及未挂载父快照回收，`subagent-tasks.js` 的增量更新和销毁，`tool-view.js` 的清理文案与焦点退出。未改 CSS、布局或思考动画。

| 对象 | 创建/使用 | 释放/异常保留 |
| --- | --- | --- |
| children / byConversation | workspace 准备前记录 task，Registry reserve 后关联 conversation | cleanup 确认且 lease 已释放后删除；owner 不匹配/资源未知保留，不停止替代 owner |
| parents / parent.scopes | 私有 hello 绑定当前 RPC launch | 撤销时同步移除；stop Promise 到 finally 移除 |
| service.scopes / roots / stopTasks | 当前授权 scope 和持久 root 索引；仅保留需停止/清理任务 | frozen、root 已关闭且无未清理资源后移除；未知清理和磁盘失败的最后可信 Stop 清单保留 |
| work / cancellations / accepting / launchPermits | 排队、准备、取消、幂等请求、启动授权 | Promise finally 移除；持久幂等证据仍在 ledger |
| workspace.tasks / groups / abort listener | 准备及工作区协调 | 确认 release 后移除 task/监听器；最后用户退出且 scheduler 真正空闲才删 group |
| conversation.runs / waiters / allowedCommands | 显式续聊执行、ready 等待、窄命令许可 | cleanup 确认移除 run；waiter/命令 finally 删除；未知清理保留 journal 与运行 owner |
| receipts / attempted / sending | 后端证明用 WeakSet；Extension 的旧全历史集合被当前批次与单个 ACK Promise 取代 | 证明 finally 删除；批次最多 4 条、Promise 结束释放，不丢持久 outbox |
| poll / reconciliation / timer / AbortController | 每个已绑定 launch 一个传输窗口和对账 worker | 每请求 finally、scope reset、dispose 取消/清除；未知结果留盘不自动重发 |
| frontend parents / tasks / rows / listeners | 挂载视图固定当前父快照，事件按 task revision 合并 | 未挂载父快照只缓存最近 12 个；视图释放 rows/subscription；历史仍能重新加载，不设并发数上限 |
| store 文件身份/权限缓存 | 校验真实持久文件和受控目录 | 根文件保留替换/消失检测；一次性 lock/temp 的权限缓存 finally 移除 |

## 定向验证

Windows 11 x64、离线 fixture；写入均为临时测试数据。数字区分 node:test 用例与自定义检查/断言，不将 skip 加入分母。

| 命令 | 实际结果 |
| --- | --- |
| `npm run test:native-subagents` | node:test 219/219，通过；1 个平台 skip；后续 10 个套件全部通过：runtime 23、launch 22、env 30、tool-policy 16 场景/159 断言、leases 12 场景/96 断言、registry 33、worktrees 68、workspace 21 场景/115 断言、UI 90、conversation UI 56 |
| `npm run test:session-concurrency` | 217/217：9 + 52 + 8 + 18 + 48 + 44 + 38；包含十个真实 guardian/RPC fixture 子进程 |
| `npm run test:runtime` | 23 个叶套件全部通过；含 Registry 55/55、资源清理 18/18、Runtime conversation 123/123 |
| `npm run test:worktrees` | 88/88：生命周期 58、HTTP 14、UI 16 |
| `npm run test:subagents` | 141/141 |

新增回归覆盖：单条确认/持久化失败与兄弟结果继续交付、多批次、busy followUp/idle wake、已落盘 ACK 丢失、已发送未落盘、迟到确认、Stop 后迟到批次/permit、新用户轮次、多父隔离、错误 digest/sibling branch、终态清理重试/重复/失败、owner 换代、重启只读、同 revision 撤销与新 snapshot、单项增量和视图释放。

PR CI 首轮在 faults/core 两组暴露两处 P1 遗留的测试基建问题，均未改产品行为：

- `tests/gui-browser-stop.cjs`、`tests/stop-barrier.cjs` 的 `server.js` 装配片段缺少 P1 新增的 `externalMutationAdmission`、原生子代理工厂和父级 Stop 入口。补齐真实工厂与生产依赖形状后分别 13/13、19/19。abort 的旧断言「Promise 身份不变」与父级停止屏障不兼容，改为断言屏障被调用、且交回的仍是 bridge 的真实应答对象，失败仍原样抛出。
- `tests/modules.cjs` 的精确跨目录放行清单漏了 `subagents/conversation.js`、`subagents/orchestration.js` 对 `worktree-task-scope.js` 的导入（`workspace.js` 已放行同一文件）。补齐后 122/122。
- 本机 PowerShell 执行策略禁止 `-File` 运行未签名脚本，`session-revert-inplace-safety.cjs` 需以 `PSExecutionPolicyPreference=Bypass` 运行；放行后 faults 组 22/22。该限制只影响本机复验，不改测试断言。

## 负载实测

`node --expose-gc --test tests/native-subagent-load.cjs`：1/1，通过。3 批 × 12 项，共 36 项；4 个普通会话 peer，1,728 个子代理进度帧、576 个普通会话帧，分页 25 + 11。真实 ledger/磁盘与生产 orchestration，Registry/RPC peer 为进程内替身，不是 12 个真实 Pi/模型进程。

修复前留存采样 `TEMP/pi-gui-p2-load-baseline.log`：53,320ms、47,628 次任务投影、2,030 次写盘、309,212,655 读取字节、61,842,799 写入字节。当前 GC 采样：13,417ms、324 次投影、338 次写盘、49,178,845 读取字节、10,271,505 写入字节；同步文件操作累计 416.44ms。耗时是该机器上的样本，不作稳定性能阈值。

每批结束活动子代理和 workspace abort listener 均为 0。GC 后 heap 从 8,694,560 到 10,262,448 字节；RSS 从 63,848,448 到 98,631,680 字节。夹具自身保留测量清单、持久历史和 reservation，不能据此宣称长期零泄漏。前端反复开关详情/续聊及超分页窗口另有 UI 和真实 Chromium 回归。

## 渲染、兼容与产物

- 真实 Chromium：879/879、118 张 PNG；Classic/Runtime、1320×820/700×600、深浅主题、100%/150% 字体，含终态清理/重试/焦点和详情/续聊。`TEMP/pi-native-subagent-ui-vkEGaW/measurements.json` 的 24 个来源摘要全部与当前源码一致。代表图为同目录 `terminal-cleanup-retry.png`、`terminal-cleanup-confirmed.png`。不是正常沙箱 Electron 或原生 DPI 证明。
- 真实 Pi 1.7.0 公共控制面实测：`get_state/get_entries`、Extension hello、fence 创建/撤销均成功，模型调用 0。该历史实测后只改了撤销失败处理与测试，不扩展 Pi API。真实模型交付见下节实测。
- `npm run build:app -- --rebuild` 成功，SEA 136.2 MB、桌面整包 370.1 MB。使用 SHA-256 已与本地 Electron 包校验单匹配的 44.4.3 缓存，无下载。3 个前端文件、Extension 和 bundle 逐字节一致（5/5）；server.cjs 为 4,294,700 字节。
- `CHECK_PORT=18792 npm run test:app`：27/27。SEA 首次用系统 TEMP 和 18791 端口启动失败，30 秒未监听、stdout 为空。按既有测试政策仅将该产物验证进程的 TEMP/TMP/TMPDIR 指到唯一 `.probe/native-p2-execheck-CbSFXJ`，先生成 fixture 再以 18793 端口重跑：57/57。未改产品代码或放宽断言；首次环境失败保留，重跑不证明默认系统 TEMP 路径通过。

## 真实模型交付实测

用户明确授权使用 `magpie` 供应商的 `workbuddy/deepseek-v4.1-flash`（本机 127.0.0.1 代理）进行真实模型调用，不受额度限制。所有写入均在 `os.tmpdir()` 独立 fixture；未读取或写入用户真实会话、项目或凭据。

最终有效运行：`PI_GUI_NATIVE_LIVE=1`，2026-12-01 18:50:54–19:08:43 UTC，证据 `TEMP/pi-native-live-WF1S3K/evidence/summary.json`，日志 `TEMP/pi-gui-native-live-workbuddy-20261202-r8.log`。结果 **31/31、completed=true**；本机 Pi 1.7.0、Node v24.22.1、Windows 11 x64，父 RPC 确认实际模型为 `magpie / workbuddy/deepseek-v4.1-flash`。

- 3 个并发子代理各完成 12 个独立 bash 阶段和阶段间 read 回读（每个 24 个模型工具消息）；任务墙钟 897,664 / 942,170 / 966,117 ms，三者重叠 890,676 ms，workload 活跃约 313 s/个；报告字节与 `result-*.json` 最终值全部匹配，上下文隔离断言通过。
- 三个自然完成结果全部持久化为 `recorded` 并回到父会话；终态 cleanup 全部 `confirmed`。
- 2 个 hold 子任务：单任务取消与父 Stop 都观察到 workload 进程退出（各自 confirmed，residual 0，unknown 0）。
- 进程身份清理 confirmed：observed 191、residual 0、unknown 0、backend exit 0；headless Chrome 关闭确认。
- 隐私扫描 842 个常规文件 / 63,813,080 字节，0 命中；源 `models.json`/`settings.json` 与 fixture 配置未变；未保存原始 payload。
- 截图（TEMP 同目录）：`01-three-real-native-children-running.png`、`02-three-children-after-five-minutes.png`、`03-three-real-native-children-completed.png`、`04-isolated-cancel-and-parent-stop.png`。

验收驱动修正（均为证据/环境问题，未改产品行为；提交 `690c12d9`，离线回归 106/106）：

1. 旧驱动假设每批任务锚定自己的 spawn 消息；实现按父 scope 保留首个已验证控制调用锚点。改为稳定锚点 + 精确 `requestKey`（绑定 spawn toolCallId）、同会话/回合校验，并补伪造、跨会话、晚于 spawn 的锚点拒绝用例。
2. 终态快照撞上进程退出竞态时 `unknown` 非零；增加有界落定复验，`residual>0` 立即失败，不掩盖泄漏。
3. 模型在同一回合发出多个只读预检（如 `ls -la && cat workload.cjs | head`）；接收先于第一阶段完成且不执行 workload 的预检，仍拒绝预检执行 workload。
4. 清理判定把 PID 复用但命令行不可读的进程计为 unknown；按创建时间判定为不同身份。
5. 新会话尚未落盘时查询返回瞬时 `history_unavailable`；驱动继续轮询；一次 setup 抖动重跑。

## 独立审查与完整证明

- 独立安全/故障审查使用用户指定 `xingchiapi/gpt-6.1-sol`、`effort=max`：Blocker 0 / Important 0，未发现可证实的安全阻断。独立运行 bridge 13、delivery 15、extension 9、production 19、routes 16、store 30 个 node:test 用例以及 workspace/launch/load；另造 TEMP 反例：同批首条 ACK 持续写盘失败时首条保持 unknown，其他三条 recorded。审查未编辑源码。
- 独立功能复审同样使用用户指定 `xingchiapi/gpt-6.1-sol`、`effort=max`：结论 no confirmed findings，Blocker 0 / Important 0，未编辑源码。复审在输出调用链明细时收到 `Claude API server error` 中断，结论段已完整返回；中断后的明细未送达，不为其补充未给出的结论。
- 本轮一次最终 `npm test` 退出码 1，日志 `TEMP/pi-gui-p2-canonical-verified-20261201.log`；最后通过 Object confirmation 45/45 后，未修改的 `tests/session-revert-sacl-witness.cjs` 输出 `witness_unavailable`，后续链未运行。完整 canonical 未通过；不修范围外系统，不将定向通过冒充完整证明。
- PR CI 首轮（run 46723424783，merge SHA 218cd8b）faults 与 core 均失败于上述装配/放行遗漏；修复后 faults 组本地 22/22、模块 122/122，最终完整 CI 以 PR #125 检查页为准。
- 审查来源：[安全边界独立审查](t3-thread://v2/54c2be41-16aa-490a-8cc2-bfd447f6c2a5/thread:delegated-task:command%3Amcp%3Aa7f8ea01-2231-4b84-a830-e841bc8a2266%3Adelegate-task%3A618d5a8d-2494-4673-8147-1c02ef816936)、[功能独立复审](t3-thread://v2/54c2be41-16aa-490a-8cc2-bfd447f6c2a5/thread:delegated-task:command%3Amcp%3Aa7f8ea01-2231-4b84-a830-e841bc8a2266%3Adelegate-task%3A8a650263-ded3-4ed7-88b6-0b8896e12143)。最初一次原生 Agent 启动曾因 429 配额失败；后续按用户指定模型重新启动成功，不以作者自查替代独立审查。

## 冻结功能、限制和回滚

默认 write/独立 Worktree、显式 read、模型自主委派、并行/独立上下文、供应商/模型选择及继承、直接续聊、正常工具调用语义、既有布局/交互/思考动画和普通会话多并行保持不变。Runtime Registry 仍唯一持有进程生命周期；task/runtime 数量无固定准入上限，协议分页/字节预算不是并发配额。

未验证：12 个真实 native Pi 同时执行（本轮为 3 个并发 + 2 个串行 hold）、正常沙箱打包窗口交互（本轮 headless Chrome）、长时 soak/断电。完整 CI 首轮未通过，修复后的最终运行见 PR #125 检查页（本文写作时待验证）。真实模型交付已在本节配置下实测通过，不覆盖其他供应商或模型。停止后未落盘的 unknown 保守不重发，需保留历史对账/用户知情处置，不伪造 exactly-once 保证。无有效原始清理 owner 的重启历史不授予 Stop 权限。

回滚：按逆序 revert 本轮测试/证据提交和业务修复提交后重新 `npm run build:app -- --rebuild`；不删除任务账本/会话、Worktree 或未合并分支，不重置真实项目。回滚前如存在 inflight/unknown，应先显式停用相关任务并保留账本，旧逻辑仍可能恢复整体阻塞。

用户在收尾阶段明确要求「npm test 不必进行」，故不再运行或续跑完整链，不以完整 canonical 阻塞本轮提交推送；历史失败仍如实保留，不声称完整通过。

结论：三个修复已实现，定向验证、产物、安全/功能两项独立审查及真实模型交付实测均通过（31/31、completed=true）；本地完整 canonical 未通过且按用户决定不再续跑，PR CI 首轮暴露的 P1 装配夹具/依赖放行遗漏已修复（本地 13/13、19/19、122/122，faults 22/22），最终完整 CI 见 PR #125。12 并发等未验证项保留。用户已明确要求在无问题时创建 PR 并合并，本轮据此执行；未获发版授权。
