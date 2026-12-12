# P7 最终独立代码审查

结论：本分工代码审查通过；未解决 Blocker 0 / Important 0 / Nit 0。审查共发现 Important 1 项（I-GIT-TREE-01），最终最小增量已修复并复核。未发现可证实的阻断问题；该结论不替代完整 canonical、真实 UI、产物、合并或发布许可。

变更范围：`<P7-worktree>`，分支 `fix/p7-final-acceptance`，HEAD `da452d2c`（含 `a088fc02`），相对 `origin/main` 完整 8 文件 diff，以及未提交的 `lib/git.js`、`tests/git.cjs`、`tests/app-check.cjs`、`tests/secure-files-transport.cjs`。只读审查，所有补充夹具和输出均在 TEMP。审查读取 AGENTS.md、REVIEW.md、测试政策、全局 UI 规范相关边界，参考既有 matrix.md 和 conditional.md；未继承它们的总体验收结论。

风险级别：高。涉及后端实例身份/回放以及 Git 命令执行与故障清理。

## I-GIT-TREE-01 · Important · 已验证，已修复

修前位置：`lib/git.js:164` 的 taskkill 1000 ms 取消计时与 `lib/git.js:151–160` 的取消后直接终止原 ChildProcess；修前 `lib/git.js:210–216` 的 1500 ms 结果收口只保证请求结束。最终位置：`lib/git.js:53` 为 GIT_STOP_TIMEOUT_MS=8000，停止动作引用该常量，`lib/git.js:216` 的硬收口引用常量+500。

前提：Windows Git for Windows 的 `cmd/git.exe` launcher 下有实际 Git、shell、textconv 子进程。Node 24.22.1 / Windows 11 x64 build 26200。TEMP 仓库配置 `.gitattributes` 中 `sample.dat diff=fixture`，textconv 使用纯本地 Node helper，helper 再产生一个 Node leaf 并保持存活。

复现：实际执行 `runGit(root, ['-C', root, 'diff', '--no-ext-diff', '--', 'sample.dat'], { timeout: 2500 })`。这是 `gitDiff` 现有参数允许的 textconv 行为，未依赖生产应用不会发起的 alias；另有更早 alias 子树交叉证据。

实际：两轮 textconv 均在 4022/4048 ms 返回 `{ ok:false, timedOut:true }`，CIM 按唯一 TEMP 命令行标记查询后均仍有内层 Git、shell、top Node 和 leaf Node 共 4 个活进程。初始 alias 共 8/8 轮出现相同 4 个残留；额外 2 轮跟踪确认 `child.kill(0)` 为 true，taskkill 约 1016 ms 被主动 SIGTERM，随后原外层 Git 被 SIGKILL，未等到 taskkill 成功。每轮残留均已按夹具命令行身份清理。

预期与影响：超时应获得有界结果，同时给 Windows 终止树动作足够的受控完成预算。当前 1 秒新预算会在本机 taskkill 正常需要约 1.4–1.6 秒时提前结束它，产生可重复的孤儿进程，后续重复 Git 请求可持续累积资源。

证据：`final-review-git-tree.{cjs,json}`、`final-review-git-tree-trace.{cjs,json}`、`final-review-git-textconv.cjs`、`final-review-git-textconv-red.json`。初次探针因查询脚本括号拼写错误退出，未产生有效结论；随后修正并完整运行，上述有效记录分开保存。

TEMP 最小方案试验：只复制同源 lib/git.js 到 TEMP，将 Windows taskkill 预算改为既有 Terminal 的 8000 ms、硬收口改为 8500 ms；保留原 ChildProcess 句柄探活、已退出根不派发 taskkill、root exit 后取消 taskkill、首因锁定和错误捕获。真实 alias 3/3 无残留（3928/4270/4121 ms），真实 textconv 2/2 无残留（4131/3842 ms）；6 种生命周期注入 6/6 保持预期（exited、unknown、timeout、budget、treeError、exitDuringKill，含晚到 close/error）。这不是通过增加测试等待掩盖失败：旧 1 秒产品预算实际中止正常 taskkill；新产品预算来源是 `server/terminal-process.js:97` 已有 8000 ms，仍需由最终仓库改动及真实回归证明。未修改仓库。

方案边界：没有证明 OS PID 复用窗口已原子消除；taskkill 进程退出 0 本身也不是独立的整树清理证明。上述成功结论来自各轮真实 CIM 命令行标记查询为 0。生产修复不应新增未经验证的 cleanupVerified=true 声称。测试 race guard 需覆盖新的硬收口，原故障断言不得删除。

## 其余差异结论

- Bridge：`createObservationSet` 由已通过 app.js 权威身份检查的 bridge_status 切换 instance，六类观察复用相同身份规则；相同 generation/run 的新实例清空、同实例重复 ready 保留、旧实例迟到 start/update/end 拒绝。`createToolReplay` 在 SSE 去重前捕获最小观察字段，最多 800 条、绑定 generation/instance/run，在有效 ready snapshot 后才录入。服务端真实顺序是 backlog → bridge_snapshot → live，捕获不改变 S.seq、审批和原消息路由，连接中断与快照后清理 pending。`da452d2c` 修复的旧回放先于 snapshot 场景，本轮实际 `node tests/bridge-state-recovery.cjs` 为 101/101、退出 0。未发现可证实的额外 Important/Blocker。
- 传输夹具：IPC ready 在协议 handler 注册后发出，不写协议 stdout；五种故障仍精确断言 timeout/communication_lost/output_budget/stderr_budget/protocol_invalid、后续新进程 ok 恢复，并新增 index===2。writer unknown、等待真实 close、idle EOF 原断言保留，另有 cold launch deadline。独立专项 `node --test --test-name-pattern='native (hang|exit|overflow|stderr|wrong|cold launch)|idle leases' tests/secure-files-transport.cjs` 为 8/8、失败 0、跳过 0、退出 0；文件语法检查退出 0。未发现 Important/Blocker。
- app-check：markerPids / parentPid / killMarker 均已 async，全部调用点均 await；进程 marker、终端 state===exited 和停止后 marker 消失的严格断言仍保留。异步 CIM 给 fetch/socket 事件循环正常运行机会，未对停止请求添加重试。`node --check tests/app-check.cjs` 退出 0。本分工未运行真实打包 app-check/CIM，不将源码复核算作真实打包通过。

验证边界：本分工未运行完整 npm test、打包构建、安装/签名、真实 Pi/模型、真实 Electron UI 或 Linux/macOS/ARM64。Git 测试只覆盖本机 Windows、可正常完成的 taskkill 与模拟失败，OS PID 复用/极端挂死树清理仍不是已解决结论。root 正在执行的 canonical、真实桌面和产物由对应记录独立证明。

回滚：本次审查未改仓库；夹具均在 TEMP。产品可回退 P7 Git 未提交增量或修复提交，但旧基线有已证实的无限等待/裸 PID 问题，不能将回退解释为安全恢复；应优先修正新预算并保留所有安全约束。合并/发布仍分别需要用户授权。

## 最终增量复核与关闭记录

实施者只修正原有产品终止预算：`GIT_STOP_TIMEOUT_MS=8000`，硬收口为 8500 ms。未改变原进程句柄探活、已退出不派发 taskkill、父进程退出取消迟到 taskkill、首因锁定、stderr 上限、迟到 close/error 防护；未新增未经 OS 树确认的 cleanupVerified。测试仍保留全部旧断言，新增真实 Git launcher → inner Git → sh → Node → leaf 已就绪、超时有界失败、按唯一命令行标记零残留三条；故障注入增加六条实际预算断言，guard 从 2500 改 10000 以覆盖产品明确的 8500 ms 硬界。

已完整复核最终两个文件 diff，`git diff --check` 退出 0。最终 SHA-256：

- `lib/git.js`：A52874ED4F7E94EC726F98B3A307C9D7E9C0DDF6B807AA943B3CB2DCFBD474DA。
- `tests/git.cjs`：C3895627AEFFD32038284B8B37F7C3E1579CAC6C6E35854816DCA3B4D609A6CD。

实施者对应运行：`node tests/git.cjs` 修前 172/173（0 skip，唯一失败为真实四进程残留）→ 最终 179/179（0 skip），真实链 ready、elapsed 6568 ms、remaining=[]；六种原故障注入均保留断言，8510–8521 ms 硬收口，exitDuringKill 17 ms。`node tests/p1-git-security.cjs` 最终 56/56、0 failed。日志为 git-fix-red.log、git-fix-green.log、git-fix-security.log，已逐项读取真实树和故障记录。修前/修后总数增加 6 是新预算断言，未删旧断言；更早 P7 170/170 到最终 179/179 则包含真实树新增 3 条与预算新增 6 条。

审查者对最终仓库代码另行实际运行 textconv：1/1（top/leaf 已就绪、runGit 4180 ms、有界 timedOut、CIM 标记残留 0），证据 final-review-git-textconv-final.cjs / final-review-git-textconv-final.json。该运行与 TEMP 同源模块试验分开，最终关闭依据包括真实仓库代码回归。

最终处置：I-GIT-TREE-01 已修复。未解决 Blocker 0 / Important 0。尚未验证 OS PID reuse 非原子窗口、root 自然退出与极端 taskkill 挂死后的全部后代清理；故障注入只证明原进程退出时停止委托及请求收口，不声称所有退出路径均有整树 OS 清理收据。完整 canonical、重建产物与真实桌面由主代理独立完成和报告。未执行 commit、push、merge、tag 或 release。
