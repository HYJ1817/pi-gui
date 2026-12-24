# Runtime 工具、历史与上下文修复验收

## 范围及基线

分支 `fix/runtime-recovery-history`，Windows，Node v24.22.1。本地分阶段验证的源码归入 `696339b6`、`b492c877`、`0481085b`。开发基线 `cd960b62` 与 PR 基线 `15015562` 的 Git 树相同。工具协调、写锁和子代理持久化按高风险处理。

- 长会话测试验证切换模型后可以回看超出实时窗口的原生正文。历史上限为 4096 条正文、24 MiB，每页显示 20 条。实时执行窗口仍受 240 块、1 MiB 限制。Classic 保留旧读取上限。
- 离线覆盖了并发冲突、会话状态超时与 max 思考档兼容三条可复现路径。通用 unavailable 错误本身不足以定位单次子代理失败的唯一原因。
- 已验证的会话在短暂失联后可重新核实身份。父写与子代理控制冲突会明确告知应分开调用，等待中的旧写入会被取消，已取得的写锁仍由原调用释放。草稿不自动重发。审批设置、工作区隔离与凭据保护保持原样。
- 已有子代理任务账本仍使用 v1。max 选择的标记存放在同级私有目录 `subagent-thinking`，新代码重启后可还原。旧代码可以读账本，但不识别单独保存的 max 档。

## 实际渲染

使用本地 HTTP fixture、真实生产页面样式和会话组件，在 Headless Chrome 159.0.8154.113 验证 1320×820、700×600 两种窗口的深浅主题。网络、Pi 事件及重启回调均为离线模拟。四组都显示了 git、成功和 1.2 秒。点击重启后草稿保持，发送次数仍为一次。历史页显示 23 条正文中的前 20 条，有 10 个用户导航标记，可定位换模型前的回复、翻页并返回。宽屏展开上下文后模拟值从 12% 刷新到 24%。技能竞态、模型切换事件和消息结束触发刷新由代码测试覆盖。

- [宽屏深色工具详情与重启](runtime-scope/dark-1320.png)
- [窄屏浅色历史页](runtime-scope/light-700-history.png)
- [四组窗口的交互与尺寸记录](runtime-scope/renderer.json)

## 离线验证

以下为分套件执行 `node tests/<名称>.cjs` 的结果。计数单位沿用各套件，含用例和断言，不合并统计。

| 路径 | 通过结果 |
| --- | --- |
| 工具协调 | session-tool-bridge 77/77，session-tool-scheduler 9/9，native-subagent-tool-policy 20/20（186 断言） |
| 子代理 | native-subagent-extension 14，native-subagent-service 29，native-subagent-store 32，native-subagent-conversation 10 |
| 子代理集成 | native-subagent-protocol 14，native-subagent-coordination 11，native-subagent-bridge 13，native-subagent-runtime 24/24。native-subagent-production 原有 25 项通过，增加 max 后另跑 high 与 max 的启动、配置、发送、结束和回传链路，2/2 通过、48 条断言 |
| 审批与停止 | approvals 98/98，compaction 22，stop-barrier 28/28，gui-browser-stop 16/16 |
| 会话界面 | conversation-flow 61，runtime-conversation 369/369，runtime-scope-ui 8/8，runtime-resources 70/70 |
| 恢复与历史 | runtime-history-search 49/49，runtime-store 145/145，session-ux-p5-recovery 13，session-ux-p5-runtime-recovery 54，history-tool-summary 43/43，history-tool-summary-http 14/14 |
| 传输与后端 | session-runtime 26/26，runtime-events 14/14，runtime-http 19/19 |
| 技能与用量 | agent-capability-pages 56/56，usage-quota 280/280 |

stop-barrier 首次定向执行通过 17/27。该测试执行生产路由，但模拟的 primaryToolGuard 缺少新增的 recoverState 方法，导致 503。已同步该测试和 gui-browser-stop 的模拟对象，并新增恢复期间停止的用例，验证旧输入不会补发、新输入只发送一次。两套重跑均通过，原有断言未删除。

首次 `npm test` 在 html-artifact-process 的进程启动和后续断言失败，该套件单独重试 9/9 通过。第二次 `npm test` 通过该套件，随后在 agent-execution-ui 的历史节点顺序断言处停止（278/279）。测试原先未计入顶部新增的 earlier 按钮，现已同时断言按钮位置与原有时间线的每个元素，定向重跑 279/279 通过。session-ux-p5-runtime 5/5、session-ux-p5-view 14/14、gui-browser-ui 31/31、session-ux-p5-model 和 ui2-runtime-display 87/87 均通过。`git diff --check` 通过，四份交互记录和证据链接均已校验。

两次完整执行均返回 1。Windows 文件符号链接测试因 EPERM 或无创建权限跳过。完整重试在最后几处修改前启动，变更后另行补跑相关定向测试。尚无最终源码的完整通过证明。

## Classic 压缩与克隆专项

用户选择继续修复并定向复核这两个入口。修改前，已验证会话的状态查询超时，恢复响应后首次直接压缩仍返回 `tool_guard_unavailable`。原因是 RPC 同时检查发送、压缩和克隆的审批就绪状态，但路由只在发送前尝试恢复。

现在 `server.js` 的 commandAdmission 对 compact 和 clone 调用 `recoverState({ approvalOnly: true })`。仅当之前的查询失联且审批开启时才重新读取会话状态。审批关闭时不为这两条命令增加状态读取。文件变更捕获依旧只用于消息，路由在等待后再次核对停止状态和身份。

新增 10 项离线回归，执行真实路由、Classic 分支处理、工具协调和 RPC 桥，使用模拟 Pi 子进程。两个入口各测 5 种情况，均通过。已恢复时只提交一次，无需先发消息。仍离线时不会执行。审批关闭时不额外读取状态。恢复期间点击停止或会话被替换时，旧命令均未写入子进程。

本次重跑 session-tool-bridge 77/77、stop-barrier 28/28、gui-browser-stop 16/16、compaction 22/22、session-tree-scope 37/37（317 条断言）、approvals 98/98、provider-auth-runtime 111/111。三份本次变更的 JavaScript 文件均通过语法检查。本次按用户要求定向验证，未再次运行完整套件。

## 审查、范围及回退

- 前两轮提出的历史摘要丢失、压缩和超长正文无法访问、旧版账本不兼容、max 重启丢失、写锁冲突与失联恢复问题已修改并通过相关定向测试。
- 第三轮独立功能复核通过。故障复核确认前轮三项已修复，另提出 Classic 开启审批后直接压缩或克隆可能被拒绝的问题（Important）。专项修复和复核已完成。另将 Classic 原始响应的大小和条数上限与 Runtime 分开，新增大响应回归测试通过。
- 两名独立审查者分别对上述 Classic 专项做功能和故障静态复核，均确认原 Important 已解决，新增 Blocker 0、Important 0。复核限于路由、工具协调和对应测试，执行结果来自作者的离线验证。
- 未使用真实账号或付费模型，未对真实会话写盘，未重建或启动安装包。没有远端 CI、合并或发布结论。
- 回退时先停止相关任务，保留用户会话、任务账本和独立标记。在单独目录执行 `git worktree add --detach <空目录> cd960b625a3f7525ee96523103a5fe120dc07abe`，按开发文档从基线构建。旧版本无法为 max 任务恢复该档位，需保留新代码和标记以便切回。
