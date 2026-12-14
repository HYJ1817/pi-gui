# V100 Windows 恢复修复验收

## 范围与交付身份

本轮在 `fix/v100-windows-regressions` 工作树完成 V100 验收后整改，基线为
`92ce6900c30b2e99fd32fd9dac6cf9098659222c`。开始修改前核对远端同名分支仍指向该基线，未修改版本号、未合并 `main`、未发版。

行为提交按可回滚边界拆分如下。

- `b558733a` 修复环境向导推迟状态和 Pi 安装身份竞态。
- `9dbab384` 修复协同面板失效恢复、重新授权和建议轮询竞态。
- `ff917af2` 修复压缩生命周期、停止屏障、右栏恢复和 Worktree 技能作用域。

本报告和五张代表截图属于单独的材料提交。报告自身的最终 SHA 用下面命令取得，避免把报告的自引用写入文件。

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
- `public/collab-panel.js:203-271` 对每个打开、生成和轮询请求保存序号及 editor ID。重新生成会使旧轮询失效，重新打开会重新获得当前作用域和服务端授权。
- `docs/Z4-2-contract.md` 记录入口、资源释放和迟到结果约束。

`node tests/collab-panel.cjs` 为 **19/19**，`node tests/collab-panel-agent.cjs` 为 **11/11**。真实 Electron 测试覆盖普通目录缺少 Git、初始化 Git 后重查、会话历史待建立、过期编辑器和新旧建议交错。

### 右栏恢复与 Worktree 技能作用域

右栏之前只按工具名恢复，Runtime 换代后会复用旧 DOM。技能页按侧栏主项目归组，导致 Worktree 的读取、停用和重启目标落到主项目。

- `public/ui/secondary-surface.js:23-209,433-619` 保存后端实例、工作区、会话和原生身份组成的 `rebindKey`，只在完整身份一致时重新挂载。
- `public/app.js:429-438,1596-1617` 按 `workspace.cwd` 查询登记的技能项目，Worktree 未登记时保持 `project=none`，重启前再次验证工作区和 owner。
- `tests/panel-restore-ui.cjs` 为 **38/38**，覆盖主项目归组、异目录 Worktree、未登记 Worktree、单次 PUT 和只命中 Worktree Runtime 的重启。

## 测试与实测证据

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

## 独立审查

功能审查和故障恢复审查均在最终源码上只读复核通过。两位审查者分别核对 `server/environment-setup.js`、`server/pi-launch.js` 的 W2 身份边界，并复跑 **36/36**。当前没有未解决的 Blocker 或 Important。

## 失败记录与未验证项

- 完整 `npm test` 没有形成通过证明。首次运行保留了 `motion-session-refresh` 的异步清理错误，重跑保留了 `html-artifact-process` 的 `fixture_timeout:server_listen`，续跑在历史 canonical ordinal 130 处中断。记录和日志保存在 `%TEMP%\pi-v100-windows-4PXKS0`，本轮没有把定向结果表述为完整 canonical 通过。
- 没有运行 PR CI 或 main CI，没有重建和验收打包产物，没有真实 Pi、真实模型、外部网络、Linux 或跨分支组合验证。
- 持续磁盘写入失败时，当前进程会保持可见错误并继续尝试清理。若直到退出仍无法写盘，磁盘上的旧推迟记录会影响下次启动，需在数据目录恢复可写后重新检查。
- 压缩缺少启动证据时继续等待严格的原生状态读回，用户仍可停止或重启当前会话。该保守等待是已知限制。

## 回滚与状态

单独回滚行为时按 `ff917af2`、`9dbab384`、`b558733a` 的逆序撤销。报告和截图提交不包含产品行为。当前分支已完成本地提交，待推送到原 `origin/fix/v100-windows-regressions`，不执行合并、发布或版本变更。
