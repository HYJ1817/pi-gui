# V100 Windows 恢复修复验收

## 范围与交付身份

本轮在 `fix/v100-windows-regressions` 工作树完成 V100 验收后整改，基线为
`92ce6900c30b2e99fd32fd9dac6cf9098659222c`。开始修改前核对远端同名分支仍指向该基线，未修改版本号、未合并 `main`、未发版。

行为提交按可回滚边界拆分如下。

- `b558733a` 修复环境向导推迟状态和 Pi 安装身份竞态。
- `9dbab384` 修复协同面板失效恢复、重新授权和建议轮询竞态。
- `ff917af2` 修复压缩生命周期、停止屏障、右栏恢复和 Worktree 技能作用域。

首轮报告与五张代表截图见 `d6786c39b45c62ba5c84af9166e822a301ce4a3f`，推送记录见 `309c134e210c2eb3efb555c9d5118d90e9d539d0`。后续 W5 补验以该提交为基线，行为提交为 `1d7962c055b480bc26925d1c2d15c98757b15a42`。包含本次补验和三张新截图的材料提交可用下面命令定位。

```powershell
git log -1 --format=%H -- docs/v100-windows-recovery-acceptance.md
```

## 修复内容

### 上下文压缩与停止

根因是压缩开始、结束事件和 `compact` RPC 回执没有共同的请求身份。回执丢失或停止应答迟到时，前端和 Registry 会分别清除状态，下一条输入可能被当作旧回合的追加指令，或者继续收到 `runtime_busy`。

- `server/runtime-registry.js:361-461` 为每次手动和自动压缩建立独立 ID、代际、超时核对和原生 `get_state` 读回。没有开始证据时不会用一次空闲读回释放预约。
- `server/rpc-bridge.js:927-1100` 把 `compact` 纳入停止屏障，要求 `isStreaming === false`、`isCompacting === false` 和 `pendingMessageCount === 0`，并清理精确匹配的压缩命令。
- `server/session-runtime.js:902-915` 传递严格读回选项及压缩停止回调。`public/runtime-store.js:58-1255` 以 `compactionId`、`compactionRevision` 和事件序列拒绝迟到事件。
- `public/runtime-resources.js:16-96` 让 Composer、命令面板和独立会话弹窗共享同一个请求范围的停止状态。`public/runtime-conversation.js:1419-1430` 保留草稿和附件，跨会话切换后只操作原 owner。

修复前的真实 Electron 复现保留在 `%TEMP%\pi-v100-recovery-desktop-l1Dqhs\run-mmfr6k\evidence\runtime.json`。该次已收到 `clear_queue`、`abort` 和取消终态，18 秒内仍未恢复空闲。修复后的回归覆盖手动和自动压缩、回执丢失、停止失败、旧事件迟到、A→B→A、草稿保留和重发防重复。

### 环境向导推迟记录与安装身份

根因是旧检测在异步版本读取、RPC 探测或报告字段收集期间继续使用 A 安装身份，先清理了推迟记录或发布了 A 的缓存，随后身份才变成 B。

- `server/pi-launch.js:374-381` 用 `identitySnapshot()` 同时取得入口和身份键。
- `server/environment-setup.js:661-809` 在检测开始捕获身份，在清理推迟记录、更新 `currentFailure`、写入 RPC 缓存和发布报告前再次核对。失效请求抛出 `identity-changed`，结果只保存在当前请求对象中。
- `server/environment-store.js:183-190,347-357` 区分配置不可读和默认配置，并按预期摘要清除推迟记录。`server/environment-routes.js:28-36,149-157` 拒绝过期确认。
- `public/environment-setup.js:30-54,683-859` 丢弃旧窗口响应，关闭向导后继续更新提示点，清理失败时保留可见错误。

向导回归 `node tests/environment-setup.cjs` 为 **36/36**。监督方提供的原始身份探针 `C:\Users\21022\AppData\Local\Temp\pi-supervisor-1215-TbLKeF\identity.cjs` 在读取版本和 RPC 两个窗口均得到 `identity-changed`，A 的推迟记录保持不变，恢复 A 后仍识别为同一推迟故障。

### 协同面板恢复

根因是 Git 或会话历史消失后旧编辑器仍占用单例，面板隐藏了有效的重查入口，迟到的状态轮询还可能覆盖新的编辑器。

- `public/collab-panel.js:49-188` 增加「重新检查」，在前置条件失效时停止轮询、销毁画布和确认框、撤销下载链接，并保留精确 editor ID 供清理。
- `9dbab384` 的 `public/collab-panel.js:203-271` 通过请求序号及 editor ID 过滤迟到结果。重新打开会重新取得当前作用域和服务端授权。生成与查询交错时的归属规则已在 W5 补验中修正。
- `docs/Z4-2-contract.md` 记录入口、资源释放和迟到结果约束。

首轮 `node tests/collab-panel.cjs` 为 **19/19**，`node tests/collab-panel-agent.cjs` 为 **11/11**。首轮 Electron 覆盖普通目录缺少 Git、初始化 Git 后重查、会话历史待建立和过期编辑器。新旧建议交错的首轮证据来自 JSDOM。下文 W5 补验提供本次 Electron 直接证据。

### 右栏恢复与 Worktree 技能作用域

右栏之前只按工具名恢复，Runtime 换代后会复用旧 DOM。技能页按侧栏主项目归组，导致 Worktree 的读取、停用和重启目标落到主项目。

- `public/ui/secondary-surface.js:23-209,433-619` 保存后端实例、工作区、会话和原生身份组成的 `rebindKey`，只在完整身份一致时重新挂载。
- `public/app.js:429-438,1596-1617` 按 `workspace.cwd` 查询登记的技能项目，Worktree 未登记时保持 `project=none`，重启前再次验证工作区和 owner。
- `tests/panel-restore-ui.cjs` 为 **38/38**，覆盖主项目归组、异目录 Worktree、未登记 Worktree、单次 PUT 和只命中 Worktree Runtime 的重启。

## 首轮测试与实测证据

### 定向回归

最终定向结果日志为 `%TEMP%\pi-win-final-KonDbJ\verified-bc53db5b\results.log`，共 **59 套件**，报告合计 **2700 个用例或断言**，失败和跳过均为 0。关键套件如下。

- Environment setup **36/36**。
- Runtime registry **86/86**，包含 15/15 个刷新回归。
- Runtime UI **19/19**。
- Conversation flow **41/41**。
- Parallel runtime integration **51/51**。
- Collab panel **19/19**，Collab panel agent **11/11**。
- Panel restore UI **38/38**。
- Surface tabs **174/174**，修复前失败位置为 `tests/surface-tabs.cjs:309`。
- Stop barrier **19/19**，Thinking dots **100/100**。

`git diff --check` 在提交前通过。修复后 `surface-tabs.cjs` 的原失败位置已在最终日志中为 174/174。

### Windows 正常沙箱 Electron

Windows 10.0.26200、Electron 44.4.3、Chromium 152.0.7977.130、Node 24.22.1。生产入口使用正常沙箱 BrowserWindow、preload、服务端 HTTP/SSE 和隔离 TEMP Pi RPC 子进程。最终证据索引为 `%TEMP%\pi-v100-recovery-desktop-l1Dqhs\evidence.md`。

- 主流程 **44/44**，Worktree W1 **11/11**，退出码均为 0。进程清理复核中残留和未知进程均为 0。
- 环境向导四组宽窄和深浅组合共 40 次环境 API、24 张截图。
- 主流程覆盖稍后设置、重新检查就绪后直接退出、重启后同一故障再次提示、Git 恢复、压缩停止和自动恢复、A→B→A 右栏恢复。
- W1 覆盖 Worktree 未登记、技能读取和确认停用、单次设置写入、Worktree Runtime 重启及父会话保持运行。
- 两份最终摘要均记录 29 个源文件 SHA-256，和最终工作树逐项核对为零差异。

代表截图保存在仓库中。

- [向导恢复就绪](ui/evidence/v100-windows-recovery/wizard-ready.png)
- [同类故障再次提示](ui/evidence/v100-windows-recovery/wizard-recurrence.png)
- [压缩期间保留草稿](ui/evidence/v100-windows-recovery/compaction-draft.png)
- [Runtime 重启后右栏恢复](ui/evidence/v100-windows-recovery/surface-rebound.png)
- [Worktree Runtime 重启](ui/evidence/v100-windows-recovery/worktree-restarted.png)

## 首轮独立审查

功能审查和故障恢复审查均在最终源码上只读复核通过。两位审查者分别核对 `server/environment-setup.js`、`server/pi-launch.js` 的 W2 身份边界，并复跑 **36/36**。当前没有未解决的 Blocker 或 Important。

## 首轮失败记录与未验证项

- 完整 `npm test` 没有形成通过证明。首次运行保留了 `motion-session-refresh` 的异步清理错误，重跑保留了 `html-artifact-process` 的 `fixture_timeout:server_listen`，续跑在历史 canonical ordinal 130 处中断。记录和日志保存在 `%TEMP%\pi-v100-windows-4PXKS0`，本轮没有把定向结果表述为完整 canonical 通过。
- 没有运行 PR CI 或 main CI，没有重建和验收打包产物，没有真实 Pi、真实模型、外部网络、Linux 或跨分支组合验证。
- 持续磁盘写入失败时，当前进程会保持可见错误并继续尝试清理。若直到退出仍无法写盘，磁盘上的旧推迟记录会影响下次启动，需在数据目录恢复可写后重新检查。
- 压缩缺少启动证据时继续等待严格的原生状态读回，用户仍可停止或重启当前会话。该保守等待是已知限制。

## W5 补验 · 生成回执与一次性状态交错

### 根因和修复

基线 `309c134e` 在发出 `generate` 前就让在途查询失效。重开面板时，若首个查询已读到 `running`，第二次生成被拒后面板失去跟踪原任务的机会。反过来，若首个查询到达服务端较晚，它可能读走新任务唯一的取消终态。丢掉这次响应后，面板会一直显示正在生成。

- `server/collab-service.js:96` 和 `:147` 在服务端分配生成任务 ID，并将查询到的任务 ID 交给面板。`server/collab-proposal-source.js:334` 和 `:395` 按工作区和会话身份匹配任务。`server/collab-routes.js:27` 在 `collab_generation_active` 的 HTTP 409 回执中返回已有任务的 ID。客户端不能指定该 ID。文档编辑、预览和接受继续走各自的授权与版本校验。
- `public/collab-panel.js:201` 和 `:256` 保持每面板至多一个状态查询。若期间发起生成，查询结果等待生成回执，再按会话、编辑器和任务 ID 核对。重复请求被拒时继续跟踪原任务。普通拒绝保留错误。旧编辑器、旧取消和旧建议均不能提前结束新任务的轮询。通道在确认前撤回任务时，重开的面板根据服务端空闲响应恢复输入。
- [面板契约](Z4-2-contract.md)和[建议来源契约](Z4-3-agent-source-contract.md#生成回执与状态查询)记录同一编辑器的轮询及一次性终态规则。沿用现有输入、按钮、建议卡、状态区和样式。

### 故障对照与定向回归

Windows 10.0.26200、Node v24.22.1。下表为隔离的 JSDOM、真实协同服务与离线 Pi 通道实测。两个 Runtime 复验脚本在 `%TEMP%\v100-final-review-am3ndsx4`，以当前检出路径为参数，基线均退出 1，修复后均退出 0。

| 场景 | 基线 `309c134e` | 修复 `1d7962c0` |
| --- | --- | --- |
| `verify-w5.cjs` 在重复生成被拒后放行初始 `running`，再完成原任务 | 1 次指令、0 次预览，服务端已有待决建议 | 1 次指令、1 次预览，文档版本 1，输入和按钮可用 |
| `verify-cancelled.cjs` 在取消后放行最先发出的查询 | 读到 `failed` 后累计查询 14 次，输入和按钮仍禁用 | 累计查询 2 次，显示「生成已取消」，输入和按钮可用 |
| Classic 重开后重复生成 | 1 次指令、0 次预览 | 1 次指令、1 次预览，文档版本 1 |

本机日志根为 `%TEMP%\pi-gui-w5-TPRliF`。Runtime 对照见 `baseline-runtime.log`、`r2-runtime.log`、`baseline-cancelled.log`、`r2-cancelled.log`，Classic 对照见 `baseline\tests\active.json` 和 `final\tests\active.json`。基线原测试 11/11。新增回归先后捕获预览次数 0、运行中任务缺少 ID 和初版修复在通道拒绝后仍禁用输入，见 `red-panel.log`、`red-flow.log`、`red-armed.log`。

- `npm.cmd run test:collab` 的 21 个命令均退出 0。原型 49 项通过，其余 20 个套件共 721/721 项、2,562 次断言。`collab-store` 因当前 Windows 账户缺少文件符号链接权限跳过 1 项，单列于通过数之外。详见 `test-collab.log`。
- 面板生成使用内存请求流经过生产路由，**17/17**，本次链内 238 次断言。原断言全部保留，新增 6 个用例。每次状态请求都校验 URL，轮询次数影响断言总数。普通面板 **19/19**、建议来源 **32/32**、服务流程 **12/12**、HTTP **8/8**。
- 相邻套件 `node tests/surface-tabs.cjs` **174/174**、`node tests/panel-restore-ui.cjs` **38/38**，均退出 0。日志为 `surface-tabs.log` 和 `panel-restore-ui.log`。`git diff --check` 通过。

### Windows 正常沙箱 Electron 补验

从生产 main、preload、Runtime、HTTP/SSE 入口运行，启用沙箱和上下文隔离。使用临时 Git 项目及离线合成 Pi CLI，鼠标和键盘操作中文界面。Electron 44.4.3、Chromium 152.0.7977.130，浅色 1320×820、深色 701×602 CSS 像素，DPR 1.5、缩放 100%。只延迟发送请求或交付响应。运行时为 `309c134e` 加 W5 工作树差异，38 个源码文件的 SHA-256 已全部匹配行为提交 `1d7962c0`。

- 基线复现检查 30/30，确认预览缺失和取消后持续禁用。修复版 **33/33**，驱动和 Electron 均退出 0。14 个进程均确认退出，残留 0、身份未知 0。
- 右栏关闭重开，延迟首个运行中响应，再点击「让 Agent 修改」。`running`、HTTP 409 和 `ready` 属于同一任务，指令 1 次、预览 1 次、可见卡片 1 张、差异 1 条。最多一个查询在途，完成后 3.5 秒内无后续查询。[重开后原建议](ui/evidence/v100-windows-recovery/w5-recovered.png)
- 暂缓首个查询，在会话中停止生成后再放行。生成回执早于和晚于取消终态两种顺序都恢复输入与按钮，分别继续观察 4.7 秒和 3.3 秒，均已停轮。[取消先于回执](ui/evidence/v100-windows-recovery/w5-cancelled.png)
- Enter 正常生成可预览并拒绝。暂扣旧取消直到新任务开始，新任务只新增一次预览。旧编辑器的 `running` 在关面板、停止和重开之后返回，新编辑器保留取消状态及可用输入。17 个检查点的文档均为版本 1，文件字节摘要一致。[旧取消迟到后显示新建议](ui/evidence/v100-windows-recovery/w5-late-cancel.png)

实机日志根为 `%TEMP%\pi-w5-electron-1Ym9lz`，驱动为 `run.cjs`。基线见 `run-00Yqwd\evidence\comparison.json`，最终版见 `run-3Jh6uF\evidence` 内的 `W5-electron.md`、`comparison.json`、`summary.json` 和 10 张截图。最终 `summary.json` 的 SHA-256 为 `559baa83b79424ebd2269dfc785d8fe0ba2c2840854ddc1787cdd543dc309f18`。首次基线副本缺少预生成的 `fflate.js`，补齐后完成复现。中间版 `run-l3rUrf` 的界面检查通过，退出跟踪先报告 1 个残留、复查有 1 个身份未知，驱动失败。两次记录均保留。

### W5 独立审查与边界

按高风险执行独立功能和故障恢复审查。首轮两类 Important 均在复审中确认已修复，未解决的 Blocker 和 Important 各 0。两组复验均使用生产路由、真实 service/source、JSDOM 与隔离通道。功能复验 **6/6**，故障复验由首轮 **7/11** 收敛至 **24/24**，两组覆盖有重叠。记录见 `%TEMP%\pi-w5-functional-cyP1nE\round2functional-results.json` 和 `%TEMP%\pi-w5-fault-Uu92xE\route-r2\review.json`。

- 通道仍在等待确认时返回 `running`，随后通道拒绝。初版会覆盖拒绝提示，重开时还会持续禁用。修复后普通拒绝优先，重开的面板在确认空闲后停轮。同一编辑器与重开两条路径都实测能再次发起。通道内部等待再拒绝的时序由离线故障注入覆盖。
- 首个查询已经读到旧取消或历史待决建议，此时前一编辑器的生成才获受理。重复请求收到 409 后，旧结果曾提前停轮。修复后按 409 返回的已有任务 ID 隔离，原任务只预览一次。复审还覆盖旧会话失效、普通保存交错、重试及请求字段校验。

本轮完成 W5 源码、定向测试、桌面实测和独立复审。完整 canonical 证明待主线集成后的 PR CI，首轮完整测试中断记录见上文。此次交付范围为原分支源码，打包产物、真实 Pi、真实模型及其他平台未验证。

## 回滚与状态

单独回滚 W5 时执行 `git revert 1d7962c055b480bc26925d1c2d15c98757b15a42`，同步撤回前后端回执契约和定向回归。若还需回滚首轮行为，依次撤销 `ff917af2`、`9dbab384`、`b558733a`。材料提交仅包含报告与截图。交付分支为 `origin/fix/v100-windows-regressions`，主线集成与 PR 由总监督处理。
