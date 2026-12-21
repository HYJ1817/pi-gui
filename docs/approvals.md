# Approval / Permission（P19）

这份文档回答一个问题：**Pi GUI 到底能不能拦住一次工具调用？**

答案是：**能拦，但只在特定条件下**。P19 的第一原则是「没有真实拦截能力就不要画成能拦截」，
所以下面每一句都标了真实出处的证据（原始核对对象是本机装的 **pi 0.87.0** 包，
路径相对于 pi 包根）。

> **P20.5 复核对（0.99.1）**：这套机制**没有变**。`ToolCallEventResult` 仍是
> `block?` / `reason?` / `terminate?`（`terminate` **0.87.0 就有，不是 0.99 新增**）；
> `extension_ui_request` 的
> 9 个方法一字不差；`ctx.ui.custom()` 在 RPC 下依旧返回 `undefined`
> （0.99.1 的 `docs/rpc-extension-ui.md` 明确列出）。核心依然没有自带审批闸门。
> 所以 P19 的结论与实现**不需要迁移**。见
> [pi-compatibility.md](pi-compatibility.md) §〇。

## 一、真实能力（核对到 pi 0.87.0，0.99.1 已复核）

| 能力 | 真实出处 | 结论 |
|---|---|---|
| **Extension 可以在工具执行前阻断** | `docs/extensions.md`：`pi.on("tool_call", …)`「Fired after `tool_execution_start`, before the tool executes. **Can block.**」；`dist/core/extensions/types.d.ts` 的 `ToolCallEventResult` 有 `block?: boolean` | **支持**（在 Extension 侧）|
| **扩展可以问用户，并阻塞等待回答** | `docs/rpc.md`：对话框方法（`select`/`confirm`/`input`/`editor`）「emit an `extension_ui_request` on stdout and **block until** the client sends back an `extension_ui_response` with the matching `id`」 | **支持**（RPC 子协议）|
| **Pi 核心自带审批弹窗 / 全局权限闸门** | `docs/usage.md`：「It intentionally does not include built-in MCP, sub-agents, **permission popups**, plan mode…」 | **不支持** |
| **普通会话逐次确认** | `extensions/pi-gui-tool-guard/index.js` 在 Pi 进程内注册 `tool_call`，通过 RPC 请求用户确认 | **由内置守卫支持**，默认关闭 |
| **用 `ctx.ui.custom()` 画审批框的扩展** | `dist/modes/rpc/rpc-mode.js`：`async custom() { // Custom UI not supported in RPC mode; return undefined }` | **在 Pi GUI 里退化为不弹窗**（拿不到对话框）|

**官方/第三方 permission 扩展**（例如 `pi-ask-permission`、`pi-edit-approval`、
`@thurstonsand/pi-permissions`）就是靠上表前两行工作的：`tool_call` 里
`await ctx.ui.confirm(...)`，用户点「拒绝」→ 返回 `{ block: true }` → 工具不执行。
Pi GUI 也提供独立的内置守卫，普通会话可直接开启逐次确认。

### 典型写法（pi docs/extensions.md 原文示例）

```js
pi.on("tool_call", async (event, ctx) => {
  const ok = await ctx.ui.confirm("Dangerous!", "Allow rm -rf?");
  if (!ok) return { block: true, reason: "Blocked by user" };
});
```

## 二、Pi GUI 真正做了什么

```
Pi 进程里的 Extension
  └ ctx.ui.confirm/select/input/editor
      └ RPC: extension_ui_request（阻塞）
          └ SSE → approval.js observeApprovalEvent（workspace/run 守卫）
              └ 统一确认层（#confirmLayer）或输入弹层（#modal）
                  └ 用户决定 → extension_ui_response（明确协议命令）
                      └ Extension 拿到 true/false → { block: true } 或放行
```

- **允许 / 拒绝是真的**：应答走 `extension_ui_response`，`confirm` 的
  `{confirmed:false}` 或 `{cancelled:true}` 在 `rpc-mode.js` 里都被解析成 `false`
  （**fail-closed**），权限扩展据此返回 `{block:true}`，工具就不会执行。
- **协议应答只有一次性**。每次请求使用新的 `id`，`supportsPersistentDecision()` 恒为 `false`。
  内置守卫可通过真实的选择项请求本会话相同参数授权，通用对话框不会为扩展自行添加选项。
- **不做风险分级**：协议里没有结构化风险字段 → `risk` 恒为 `unknown`。
  不从标题/正文的自然语言猜「这是不是危险命令」。
- **不是 OS sandbox**：这里拦的是「有 Extension 来问」的调用；进程权限、
  文件系统、网络仍由操作系统和 pi 进程本身决定。

### 统一确认 foundation

Classic 的 `confirm` 类请求走 `ui/modal.js` 的 `confirmModal` —— **和撤销文件、删除会话、
重启 Pi 是同一层、同一套危险语义**（危险操作用 `.btn.danger`，键盘 Enter 不会误确认）。
`select` / `input` / `editor` 需要真正的输入控件，走 `#modal`，但生命周期由
`approval.js` 的同一张表管理。P19 删掉了 `app.js` 里原先自己实现的三套对话框函数
（`uiSelect` / `uiConfirm` / `uiInput`）。Runtime 在所属会话内显示审批卡片，按原会话身份应答。

## 三、生命周期

| 状态 | 何时进入 |
|---|---|
| `pending` | 收到 `extension_ui_request` 且通过身份 + 陈旧守卫 |
| `allowed` / `denied` | `confirm` 类请求被允许 / 拒绝（Esc、点遮罩、被别的确认框顶掉都算拒绝 —— fail-closed）|
| `answered` / `cancelled` | `select` / `input` / `editor` 提交了值 / 被取消 |
| `expired` | 请求自带 `timeout`，到点后 Pi 侧已用默认值 resolve（GUI 只收卡片，**不发应答**）；或桥接/工作区已变、`agent_settled` 后仍挂着 |

守卫：

- **身份**：`requestId` 就是 Pi 给的 `id`；没有 `id` 的请求**不弹窗**（没法应答，就不让用户对着空气点）。
- **防重放**：同一个 `id` 在 pending 或已结算时再来（SSE backlog / 重连补发）**不重复弹窗**。
- **陈旧**：workspaceGeneration / bridgeRun 不匹配、或正在切项目（`S.switching`）时直接丢弃。
- **桥接重启 / 退出 / 无项目**：所有 pending 本地作废并收卡，**不给一个已经不存在的进程发应答**。
- **Stop / 中断**：所有 pending 收到 `{cancelled:true}`（fail-closed）并收卡，不留永远等的卡片。
- **`agent_settled`**：Pi 已收尾，还挂着的对话框不可能再被应答 → 本地作废。

## 四、安全投影

对话框是**不可信输入**（来自第三方 Extension）：

- 只投影协议真实字段：`id`、`method`、`title`、`message`、`options`、`placeholder`、`prefill`、`timeout`。
- `title` ≤ 200 字符、`message` ≤ 600、每个显示 label ≤ 80 字符且最多 100 条、`prefill` ≤ 2000。
- 一律 `textContent`：`<img onerror>`、`<script>` 只是文本。
- 事件里多出来的字段（`env`、`token`、`apiKey`、`authorization`、`cookie`、`command`、`rawArgs`…）
  **不投影**，也不进 DOM。
- 后端能力报告只回**出处片段**（文件名 + 行号 + 原文截断），**不回 pi 包目录的绝对路径**。
- 原始 payload 不进日志、不进诊断、不进 renderer。

## 五、能力报告

`GET /api/approvals/capability`（后端只读本机 pi 包，不执行它的代码）返回四项三值结论：
`toolCallHook` / `uiPromptDialog` / `coreApproval` / `customUiOverRpc`，每项都带
「文件名:行号 + 原文」的证据。找不到证据就是 `null`（未知），**不猜**。

### 执行工具前确认

「对话」设置中的**执行工具前确认**按应用保存，默认关闭。开启后，普通 Classic 和 Runtime
会话的内置守卫默认通过 `ctx.ui.select` 或 `ctx.ui.confirm` 逐次询问，包含只读工具。
用户明确允许后才申请执行租约。拒绝、取消、120 秒超时、后端失联、会话身份变化或守卫未就绪
都会阻止本次调用。父会话的一次 `gui_subagent_spawn` 调用即使包含多个任务也只确认一次；
下一次调用重新确认。受限子任务使用独立策略，第三方扩展也可自行请求确认。

`GET /api/approvals/settings` 读取服务端设置，`PUT` 仅接受布尔值 `enabled`。设置不可读时
守卫阻止调用，界面禁用开关并提供「重置为关闭」。保存失败时恢复上次确认值并显示错误。

确认提示显示经过限制的工具名。内置文件工具补充操作类别、按输入路径判断的目录范围和可用的写入字节数。
该范围未解析符号链接，不是实际写入边界。内置 bash 提示命令字节数和可能的副作用，
扩展工具提示范围未知。首屏不含原始参数。「查看参数」不会放行工具，两步共用 120 秒预算。
详情用纯文本展示内置工具的路径、行数、搜索参数和部分简单命令（如 `git status --short`）。
写入展示 `content`，编辑展示 `edits[]` 中每处替换前后的文本，也兼容单组替换。
路径或正文命中敏感规则、结构不完整时隐藏正文。未知扩展参数和复杂命令不预览。
详情超过 190 个 UTF-16 码元时只能逐次确认，超过 550 时明示截断。省略字段会提示。
预览进入普通 Pi 对话框事件流和缓存。路径、搜索词和正文可能含隐私，筛选无法识别所有秘密，
请只在受信任的客户端查看。

只有来源唯一且参数完整可核验的内置 `read`、`ls`、`find`、`grep`、`write`、`edit` 才提供「本会话始终允许」。
守卫在租约获准并复核后才记住工具来源、完整输入与设置版本的摘要，上限 64 项。
它只匹配同一会话、工作目录和相同参数，不保证文件内容、链接目标或搜索结果不变。
重新启动会话或切换设置即可清除。未获明确授权的调用仍逐次询问，命令和第三方工具
不复用授权。确认前不会占用写锁，提交前后复核会话、工具注册表及输入。

### 扩展选择项

Classic 对话框最多展示 100 个 label，并通过 `optionValues` 映射回完整合法原值。单个 select
原值最多 4096 个 UTF-16 码元，所有原值合计最多 256 KiB（UTF-8）。相同前缀与空白值生成可区分的
短 label。Classic 合并完全相同的原值，Runtime 的恢复和实时路径保留各项顺序和符合限额的原值。

## 六、明确不做

- 不做 RBAC / 策略引擎 / 云策略；设置只控制普通会话的逐次确认，不做「按路径自动白名单」。
- 不从模型文本猜风险，不自动扩大用户选定的授权范围。
- 不修改第三方 Extension，不自动安装 package（包括 permission 扩展）。
- 不做 Browser Use、不做 OS sandbox。
- **不用「先放行再假装取消」冒充审批**：`tool_execution_start` 之后 Pi GUI 没有任何
  取消通道，所以绝不根据它画一个假的取消。

## 七、验证

`npm run test:approvals`（已并入 `npm test`，完全离线）：模型字段与边界、
四种对话框、allow/deny/answered/cancelled/expired、缺失 id 拒弹、重放去重、
陈旧守卫、桥接重启、Stop、超时、恶意 HTML 惰性、额外字段不投影、
通用确认不添加授权、内置文件工具授权隔离与失效、能力块不出现假按钮、能力探测（fixture 世界 + 缺包未知 + 不泄露路径）、
以及 Session Search / Planner / Web / Subagent / Memory 回归。

`tests/smoke.cjs` 的 P19 段落走**真实 SSE**：统一确认层弹出、只有一次性的允许/拒绝、
重放不重复弹窗、允许走 `extension_ui_response`、已结算不再弹、Stop 取消并收卡、
切项目同步期间不弹新请求、重启清空并收卡。

`tests/session-tool-bridge.cjs` 离线验证内置守卫的设置读取、拒绝及单次允许。
真实 Pi 端到端验证单列，在普通会话开启逐次确认后核对拒绝时工具未执行。P19 阶段未执行 live。

## 八、MCP 调用也走这条管道（P20.6）

pi 原文（`docs/mcp.md` Permissions）：**Every MCP call goes through pi's tool
pipeline**，`tool_call` / `tool_result` 扩展处理器（含 permission gate）对
`mcp__<server>__<tool>` 自动生效 —— 所以 P19 的确认层对 MCP 工具**天然起作用**，
不需要新代码，也不需要在 MCP 侧另起一套审批。

GUI 侧的三条边界（见 [mcp.md](mcp.md)）：

- **不按工具名猜危险程度**：没有真实 `extension_ui_request` 就不画 Allow / Deny；
- **annotations 未经 RPC 暴露**（`pi.getAllTools()` 是扩展进程内 API），
  所以不显示 `readOnlyHint` / `destructiveHint`，只在文档记录；
- **OAuth 不经过审批管道**：MCP 的 in-session 交互只有 `ctx.ui.notify/select/input`
  （无 `confirm`），经同一 extension_ui 链路承接；浏览器授权由 pi 自己开，
  Pi GUI 不读、不缓存、不复制任何 token / clientSecret。

## 九、相关文件

- `public/approval-model.js` —— 规范化模型（纯函数）
- `public/approval.js` —— 存储 / 生命周期 / 统一确认层渲染 / 能力块
- `server/approval-probe.js` —— 只读能力探测（复用 `server/mcp.js` 的 pi 包定位）
- `public/ui/modal.js` —— `confirmModal`（统一确认 foundation）+ `dismissConfirm`
- `tests/approvals.cjs` —— 离线契约
- [security.md](security.md) / [pi-compatibility.md](pi-compatibility.md) / [architecture.md](architecture.md)
