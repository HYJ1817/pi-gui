# MCP（Pi 原生集成）

Pi GUI **使用 pi 原生的 MCP，不内置独立 MCP runtime**：不自己实现 MCP client、
不管理连接、不存 token。所有状态与动作都走 pi 官方的路，拿不到证据就保持
unknown，不猜。

管理面（新增 / 编辑 / 启停 / 删除）写的是 **Pi 原生 `mcp.json`**，不是另一套
`.agents/servers` 或 GUI 私有存储。CLI 没有 shell 接口的动作由受控配置写入完成；
运行时状态仍然只认 `pi mcp list --json`，**「配置已保存」「连接成功」「Agent
会话已加载」是三个独立状态**，界面不合并。

核对对象：pi **0.99.2** 发布包（`docs/mcp.md`、`docs/cli.md` 的 MCP commands、
`dist/core/mcp-servers.d.ts`、`dist/extensions/mcp/{cli,config,runtime,tools}.d.ts`）。
历史验证基线 0.87.0 没有原生 MCP；上一轮基线 0.99.1 的差异见
[pi-compatibility](pi-compatibility.md) §0.99.1 → 0.99.2。

## 状态从哪来（三条官方路，不解析人类文本）

| 来源 | 内容 | 什么时候跑 |
|---|---|---|
| `pi mcp list --json` | 每台 server 的 state / tools / resources / error（官方结构化输出） | 显式「刷新状态」使用 60s TTL 缓存，「测试连接」强制查询一次，**绝不轮询** |
| 两处 `mcp.json` 的安全结构解析 | 名 / scope / enabled / exposure / description / transport 类型 / toolExposure 键 | 随摘要自动读（只取结构） |
| 内置 probe + `get_commands` + settings | `builtin:mcp` 在不在包里、有没有扩展注册 `/mcp`、有没有 `-builtin:mcp` | 随摘要自动读 |

`pi mcp list` 的裸人类输出与 `/mcp` TUI 文本**绝不解析** —— 文案不是 API。

刷新报告的 `exitCode` 和显式测试的 `listExitCode`（安全整数）只代表本次 `pi mcp list` 进程。
用 Pi 1.10.0 / 1.11.0 和临时 stdio 服务实测，服务退出 3 时列表命令退出 1，服务行只有
`failed` 和 `error:"MCP connection closed\n<stderr 尾部>"`，没有服务退出码
（pi-mcp 的 `StdioTransport` 在 `close` 事件里不保留退出码）。刷新和测试不从文本猜数字；
行内提示指向详情里的「诊断启动」，由它取得真实退出码（见下文「诊断启动」）。
详情窗口里同一条状态改说“见下方”“点下方诊断启动”，因为输出和按钮就在状态下面。

仅在失败的 stdio 行识别已核对的 `MCP connection closed` 格式。后端把紧随换行的
最多 2000 个字符归为模块缺失、权限不足、文件缺失、地址占用或有未分类输出，作为行内线索。
没有尾部时提示连接关闭且没有 stderr，格式不符时保留通用指引。
列表进程的 stderr 不归给单台服务。

失败行另带 `errorDetail: {text, truncated}`：Pi 报告的 `error` 原文经 `server/mcp-output.js`
脱敏后的显示面，只在详情里用 `textContent` 渲染。脱敏依次去掉 ANSI 与控制字符；遮住该条目
env / headers 解析出的值和敏感键的字面值、敏感请求头、敏感键赋值、Bearer / Basic、常见 token
形态与 JWT、URL 中的用户信息和查询串；把主目录折成 `~`；只留最后 60 行、4000 字符。
Pi 已把 stderr 截到 2000 字符时首行可能是半截，整行丢掉。这只降低泄露面，不保证穷尽，
所以 `errorDetail` 不写日志、不进诊断包，已连接的行不带它。

### 诊断启动

详情里的「诊断启动」只对 stdio 条目出现，项目条目还要求项目已信任（与 Pi 是否运行项目命令同一判据）。
确认框列出将运行的命令、参数和工作目录；参数含疑似凭据时只显示数量。确认后后端
（`server/mcp-diagnose.js`）：

1. 只接收 `scope` / `name` / `expectedRevisions`（两份 mcp.json 的 revision）。命令、参数、
   env、cwd 一律从磁盘上的 mcp.json 重新读取，revision 与页面不一致就拒绝（`stale-config`），
   用户确认的命令就是将运行的命令；
2. 按 `parseMcpServers` 确认 Pi 会接受该条目，项目覆盖条目合并全局 base；
3. 按 Pi `createDefaultTransport` 得出启动参数：`~` 按 `os.homedir()` 展开，cwd 相对工作区解析，
   env 按 Pi 模板规则解析（`$VAR` / `${VAR}` / `$$` / `$!`，缺失或空串算缺失）。子进程环境先用
   `scrubInternalEnv` 去掉 Pi GUI 私有键，引用私有键视同缺失。env 值以 `!` 开头时 Pi 会执行
   shell 命令取值，诊断启动**不执行**，直接拒绝（`command-value`）；
4. 用与 Pi 相同的 `cross-spawn` 启动（stdio 全管道、Windows 隐藏窗口、POSIX 独立进程组），
   **不发送任何 MCP 消息**。最多观察 10 秒：进程自己退出就记录退出码或信号；否则用
   `killTree` 结束整棵进程树，结束判据是管道关闭，不看 PID；8 秒内没确认就如实报告「未能确认」；
5. 只返回闭集字段：`outcome`（`exited` / `running` / `not-started`）、`exitCode`、`signal`、
   `startError`（`not-found` / `permission` / `cwd-missing` / `env-missing` / `invalid-args` /
   `spawn-failed`）、`missingEnv`、`stopped`、`elapsedMs`，以及按上面规则脱敏的 stderr / stdout 尾部。
   未能启动时的输出来自启动器（例如 cmd.exe），不返回。

同一时间只运行一项诊断（`busy`）；子任务协调中、工作区已切换或正在回退时拒绝；Pi GUI 退出时
结束仍在观察的进程树。Windows 上 GBK 等 ANSI 代码页的输出在 UTF-8 解码出替换字符时按系统代码页解码。
已知限制：服务自己退出后留下的孙进程不清理；首次 `npx` 下载超过 10 秒时会被当作仍在运行并结束。

命令来源切换为自定义时聚焦可执行文件输入框；切回预设保留尚未提交的自定义值，保存仅写当前选项。

RPC 命令面在 0.99.1 与 0.99.2 上**逐字节相同**（`dist/modes/rpc/rpc-types.d.ts`
两版 diff 为空），仍然没有任何 MCP 管理/状态接口，所以也没有 RPC 路可走。

注意：`list --json` **会启动你配置的 stdio servers**（远端还会联网）——
这正是它只在用户手势时跑的原因。自动返回的永远是轻量摘要。

测试反馈只落在所选工作区内的同名、同范围服务行和详情。查询未完成、Pi 启动异常、
列表超时、报告无法解析或缺少目标行均不等同于该服务连接失败；只有明确的连接状态才用于
给出地址、命令或授权等排查方向。横幅的「定位服务」只恢复目标行和焦点，绝不启动测试。
任意 CLI 附注只报告存在，不从原文猜测项目信任或要求重启；信任状态仍来自独立的结构化判断。

### `list --json` 的实测形状（0.99.2）

```jsonc
{
  "servers": [{
    "name": "docs", "scope": "global" | "project",   // CLI 只能产出这两个（见下）
    "source": "<配置文件绝对路径>",
    "enabled": true, "exposure": "codemode",
    "transport": "<命令串或 URL>", "state": "connected",
    "tools": ["read_file"],                       // MCP server 原始 tool.name
    "toolExposure": { "read_file": "direct" },    // 仅在确有覆盖时出现
    "resources": 3, "resourceTemplates": 1,       // 仅在该 server 提供资源时出现
    "error": "…"                                   // 仅在未 connected 且确实有错时出现
  }],
  "errors": ["…"],
  "note": "…"   // 仅当项目未信任且存在 <项目>/.pi/mcp.json 时出现
}
```

`source` / `transport` 都是**原文**（绝对路径 / 命令 / URL），Pi GUI 一个字节
都不投影 —— 只留 `transportType: 'stdio' | 'http'` 这个类型面。

### `scope`：类型上有三值，CLI 实际只产两个

`McpServerEntry.scope`（0.99.2 `src/extensions/mcp/config.ts`）的类型是
`"global" | "project" | "extension"`，但**只有前两个会出现在 `pi mcp list --json` 里**：

| 值 | 谁产生 | CLI 看得到吗 |
|---|---|---|
| `global` | `~/.pi/agent/mcp.json` | ✅ |
| `project` | `<项目>/.pi/mcp.json`（仅项目被信任时） | ✅ |
| `extension` | session 内的 MCP 扩展（`mcp/index.ts` 的 `registeredServers()` 走 `pi.getMcpServers()`，`pi.registerMcpServer()` 注册） | ❌ |

原因是上游明文：**Shell commands do not load extensions.**（0.99.2
`docs/mcp.md`；同页另有「`pi mcp` shell commands do not load extensions and
only see file-configured servers.」）。`pi mcp list --json` 走的是
`runMcpCommand` → `loadMcpConfig`，只读文件；扩展注册的 server 只活在
session/runtime 里，出现在 `/mcp` 管理器中，**不出现在 shell 输出里**。

所以：GUI 的 CLI 状态源**无法枚举 extension-registered servers**，RPC 也没有
已注册 MCP server 清单 —— 这一类 server 属于 **unknown / 不可枚举**边界
（GUI 不伪造它们）。

> 实现注记：`server/mcp-native.js` 的 `RUNTIME_SCOPES` 仍接受 `"extension"`，
> 那是**防御性前向兼容**（上游若哪天从 CLI 侧也报这个值，我们不会把它折成
> `null`），**不代表当前 CLI source 实际会产生它**。界面上的「扩展注册」标签
> 同理只在真的收到该值时才出现。

## 运行时投影：逐项 allowlist（不猜、不原样透传）

上游新增字段默认**丢弃**，未知枚举值折成中性值：

| 字段 | 规则 |
|---|---|
| `state` | 闭集 `connecting / connected / needs-auth / disconnected / disabled / failed / closed`（`runtime.d.ts` 的 `ServerState` + `list()` 合成的 `disabled`）。**闭集外 → `"unknown"`**，绝不把上游字符串原样放进 DOM |
| `scope` | 只认 `global`（映射为 `user`）/ `project` / `extension`（防御性前向兼容，见上），其余 → `null` |
| `exposure` | 只认 0.99.2 闭集 `codemode / deferred / direct / hidden`；别名 `codemode-deferred` → `codemode`；其余 → `null` |
| `transport` | 只留 `stdio` / `http` 类型面，**原文不进报告** |
| `tools` | **raw MCP tool name**（不是注册后的标识符）—— 见下节；单行化 + 限长 128 + 最多 200 条 |
| `toolExposure` | 键也是 raw tool name（单行化 + 限长），值必须是 exposure 枚举 |
| `resources` / `resourceTemplates` | 只接受非负整数，否则 `null` |
| `error` / `errors` / `note` | 固定提示，保留错误存在性与有界数量；保留 `exitCode` 和各服务状态 |
| `stdioHint`（后端派生） | 仅 `closed` / `stderr` / `module-missing` / `permission` / `file-missing` / `address-in-use`，不透传上游同名字段 |
| `errorDetail`（后端派生） | 仅未连接的行：`error` 原文脱敏后的 `{text, truncated}`（规则见上文），只给详情显示，不写日志 |
| `source` / `command` / `url` / `headers` / `env` / 其它未知键 | **一律不取** |

界面上不认识的 `state` 显示为「无法识别」，而不是打印上游原文。

### `tools`：raw MCP tool name ≠ 注册后的 Pi tool identifier

这是**两层完全不同的命名**，不能共用一条字符规则：

| | A. CLI 状态里的 `tools[]` | B. Tool Timeline 里的工具名 |
|---|---|---|
| 来源 | `connection.tools.map((t) => t.name)`（`mcp/cli.ts`） | `createMcpToolName(server, tool)`（`mcp/tools.ts`） |
| 是什么 | **MCP server 自己报的原始 tool name** | **注册为 Pi tool 后的标识符** |
| 形态 | 任意：`get-user`、`tool name`、`a/b`、`x:y`、`工具搜索`、`emoji-🔎` | `mcp__<server>__<tool>`，其中非 `[A-Za-z0-9_]` 全被换成 `_`（0.99.1 还保留 `-`），重名再挂 8 位 sha256 后缀 |
| GUI 处理 | 安全文本边界（见下） | `public/mcp-activity.js` 的前缀解析（**另一条路径，不共用正则**） |

**绝不能**拿 B 的标识符正则去过滤 A —— 那会把 `get-user`、`工具搜索` 这类完全
合法的 raw name 静默删掉，`toolCount` 也跟着失真。

raw tool name 的**安全文本边界**（`sanitizeMcpRawToolName`）：

1. 只接受 `string`（对象 / 数字 / 数组 / `null` 一律丢，不做 `String()` 转换）
2. 控制字符 → 空格（NUL / CR / LF / C0 / C1 / DEL 都挡掉，防多行与注入）
3. 折叠空白 + trim
4. 空串丢弃（清一色控制字符的名字没有可展示形态）
5. 超长**安全截断**（128 + `…`），不丢弃 —— 保留「server 确实报了这个工具」这个事实

**`toolCount` 的语义**：它是**上游事实** —— `tools` 里合法字符串项的**数量**，
**不因字符集或展示边界缩水**。`tools` 是有界的安全展示列表（≤200 条）。
极端情况下两者可以不等（例如一个纯控制字符的名字没有可展示形态），
这是有意的：**数量说事实，列表说能安全显示的部分**。
`tools` 不是数组时两者都是 `null`（不猜成空数组）。

界面上 `tools` 目前只用来算 `toolCount` 徽标，不逐条渲染。

## 原生状态机（只认证据）

- `active`：包里有 `builtin:mcp`、没被禁用、没被接管
- `replaced`：有扩展在 `get_commands` 里注册了 `/mcp`（`source:"extension"`，
  RPC 可见的唯一接管证据）—— session 内 pi 不再读 `mcp.json`
- `disabled`：settings 的 `extensions` 关了 `builtin:mcp`
- `unsupported`：包里就没有 `builtin:mcp`（0.87.0 就是这档）
- `unknown`：证据不足（包读不到或 pi 未应答），不断言

`packageDir` 证明不了时（launch identity 未知），状态 unknown、动作
unsupported —— 不退回裸 `pi`，那会命中另一份安装。

## 缓存与 workspace 隔离（P20.6-Fix）

`pi mcp list --json` 的结果与 `replaced` 结论都是**「当前 cwd + 当前这份 pi」**
的事实，不是进程级事实。所以两处缓存（runtime 状态、`get_commands` probe）
**都按 `(cwd, launch identity)` 复合键存**，读写前先算 key，key 不符即当没有缓存：

- **换项目** → cwd 变 → 上一个项目的 runtime 状态与 `replaced` 结论立即不可见，
  界面回到「尚未获取运行时状态」；再点刷新会真的重新跑一次 `pi mcp list --json`。
- **换 pi 实例**（改了 `PI_BIN` / 换了包）→ launch identity 变 → 旧结论同样作废，
  不会把「A 那份 pi 里 builtin:mcp 被接管」带到 B 上。
- **同一个 key 内**仍然保留 60s TTL —— 连点刷新不会重复启动用户的 stdio servers。
- **绝不后台轮询**；`reset()`（任何动作成功后）会同时清掉 runtime 与 command probe。

launch identity 用的是 `piLaunch.identityKey()` 返回的不透明哈希（`v1-<hex>`），
只参与内部比较，**永不进 API 响应 / Diagnostics / 日志**。

## 配置 scope（pi 原语，照搬）

- `~/.pi/agent/mcp.json`（用户级）与 `<项目>/.pi/mcp.json`（项目级）
- **项目同名覆盖用户级 —— 但只在项目被信任时**（见下节）
- 未信任项目的条目标 `未生效（项目未信任）`；信任状态拿不到时标
  `未生效（信任状态未知）`（fail closed，与 Skills 的信任闸门同一判定来源）
- `enabled: false` 保留条目不断连；非法条目 pi 跳过，界面列出 invalid 原因

### 覆盖关系受 trust 约束（P20.6-Fix-2 Blocker A）

上游依据（v0.99.2 `src/extensions/mcp/config.ts` 的 `loadMcpConfig`）：

```ts
readConfigFile(join(agentDir, "mcp.json"), "global", state);          // 总是读
if (projectTrusted) readConfigFile(join(cwd, CONFIG_DIR_NAME, "mcp.json"), "project", state);
```

两份都往**同一个 `Map<name, entry>`** 里 `set`，所以「项目同名覆盖用户级」
**只在项目被信任时才发生**。未信任时项目文件被整个忽略，用户级那条**照旧生效**。

| trust | 用户级 `github` | 项目级 `github` |
|---|---|---|
| `true` | `overridden`（不生效） | 生效 |
| `false` | **照常生效**（不被覆盖） | `未生效（项目未信任）` |
| `null`（拿不到） | **照常生效**（不被覆盖） | `未生效（信任状态未知）` |

**「项目文件里有没有这个 key」≠「用户级那条被覆盖了」。** 覆盖也是 effective
truth，和「项目条目能不能生效」受同一个 trust 约束。实现上：

- `readConfigs()` **只产出文件事实**（有哪些 server、scope、配置结构），
  **不产出 `overridden`** —— 那时还不知道 trust；
- `summary()` 拿到 `tr` 之后才用 `projectTrusted(tr)` 算出
  `loadableProjectNames`，用户级条目的 `overridden` 由它决定；
- 未信任 / 未知时这个集合是**空的**，所以不可能出现「用户级被一个不会被加载的
  项目项覆盖掉」这种两个都不生效的状态。

### 只有「Pi 会接受并加载的 entry」才参与覆盖（P20.6-Fix-3）

上游 `readConfigFile` 对 `validateMcpServerConfig` 返回错误的条目 `errors.push` 后
**`continue`** —— 该条目被跳过，**从不进入那个 `Map`**，因此不会 `set`、也就不会
覆盖全局同名项。所以：

> **被 Pi 拒绝的 project entry 不覆盖全局同名项**，全局那条保留并继续生效。

关键点：`parseMcpServers()` **完整复刻了上游 `validateMcpServerConfig()` 的接受/拒绝
判定**（不是「结构看起来像」）。只要 GUI 的 parser 比上游**宽**，一个上游会拒绝、
而 GUI 认为合法的项目条目就会被算进覆盖集合 —— 用户级被标 `overridden`、项目那条
又被上游跳过，**两条都不生效**。这是覆盖 bug 最隐蔽的变体，所以这里逐条对齐：

| 上游规则（`src/core/mcp-servers.ts`） | GUI 是否复刻 |
|---|---|
| 名字 `/^[A-Za-z0-9_-]+$/`（**不限长度**） | ✅ |
| 条目必须是对象 | ✅ |
| `exposure` 必须在闭集（别名先归一） | ✅ |
| `toolExposure` 必须是 record 且**每个值**都在闭集 → 否则**整条拒绝** | ✅ |
| `enabled` 必须是 boolean | ✅ |
| `description` 必须是 string | ✅ |
| `timeout` 必须是正数 | ✅ |
| `type === "sse"` 明确拒绝（legacy SSE 不支持） | ✅ |
| `url` 必须是可解析的 http/https | ✅ |
| `headers` 必须 string→string | ✅ |
| `oauth` 走 `validateOAuth`（`clientId` / `clientSecret` 是 string；`callbackPort` 是 1–65535 整数；`callbackUrl` 必须是 loopback http 且无 query/fragment，端口要与 `callbackPort` 一致；`scope` 是 string；`clientName` 是非空 string） | ✅ |
| `auth` 必须是 `{provider: 非空 string}`，且 URL 为 https（或 loopback http） | ✅ |
| `args` 必须是 string[] | ✅ |
| `env` 必须 string→string | ✅ |
| `cwd` 必须是 string | ✅ |
| 两条分支都不成立 → 拒绝 | ✅ |
| **namespace 冲突**：`mcpNamespace(other) === mcpNamespace(name)` 且 `other !== name` → 后者被拒 | ✅ |
| **`auth` 不允许出现在项目文件**（`scope === "project"` 且 HTTP 且带 `auth`） | ✅ |

两个**与直觉相反**但上游确实如此的细节（已用测试钉住）：

- `{command, url}` **同时存在**时上游按 **HTTP 接受**（HTTP 分支优先），不是「只能二选一」。
- `type` 是未知值时两条分支的 guard 都不成立 → 落到最后的「needs either command or url」拒绝。

**namespace 冲突的判据是累积的**，与上游读取顺序一致：先读 global 并接受，
再读 project，此时 project 里的条目要同时避开 **global 已接受的名字**与
**同文件内已接受的名字**。同名（`github` vs `github`）**不是**冲突 —— 那正是覆盖。

GUI 侧的判定因此不用「原始 JSON key 是否存在」，而用 `parseMcpServers` 认可的
`projectServers`。整个项目文件读不出来（坏 JSON）时同理：一个都不覆盖。

> 唯一的**有意偏严**之处：GUI 的 `add` / `remove` **动作入参**额外限制 64 字符
> （输入侧防御）。配置解析用的是上游规则、**不限长度** —— 配置判定不会因此误拒。

### 项目信任（P20.6-Fix）

上游实测（0.99.2 `dist/extensions/mcp/cli.js`）：`runMcpCommand` 在 `add` / `remove`
两条分支上**直接返回，不查 project trust**；只有 `list` / `login` / `logout`
才读 `ProjectTrustStore`。也就是说 `pi mcp add -l` 会照写未信任项目的
`.pi/mcp.json` —— 这条产品安全边界得由 GUI 自己立。

| 规则 | 行为 |
|---|---|
| project scope 的 `add` / `remove` | 只有 `trusted === true` 才落到 pi CLI |
| `trusted === false` | 不执行，返回 `project-untrusted`，`runCli` 调用 **0 次** |
| 信任状态拿不到（`null`）或 `readTrust` 抛异常 | 同样 fail closed，`project-untrusted` |
| user scope 的 `add` / `remove` | **不受影响** |
| 项目 `.pi/settings.json` 的 `-builtin:mcp` | 只在 `trusted === true` 时参与判定；未信任 / 未知时忽略，不据此下结论 |

信任真值来源仍然只有一处：注入的 `readTrust`（`server/skills.js` 的
`readTrustState`，与 Skills / extension-registry 同一个），本模块不复制第二套。

### 在 MCP 配置页管理信任（BUG-V100-42）

设置 → MCP 配置 → 核对所选项目 → **信任此项目…**。二次确认会列出目录及影响；
只是查看、保存或重启不会授予信任。已有项目条目不必重建。授权后重启该项目的 Pi 会话；
「刷新状态」是独立连接测试，不是当前会话的工具加载证明。项目组头的「撤销信任…」
会给这个目录写入明确的不信任决定（优先于父目录的允许），不删除配置，也不会自动终止进程。
项目选择器旁直接显示未信任或信任未知。缺少安全预览、预览与当前信任状态不一致或状态未知时，
页面不提供授权按钮，只提供重新获取预览。该重试只重新读取信任与项目摘要，不运行连接测试或
启动 stdio server。预览仍不可用时直接说明原因。项目组头在有匹配预览时也提供同一确认入口，
以便当前项目已有 MCP 条目时就地完成授权。核对项目目录和代码后，可在该目录启动交互式 `pi`，
使用 `/trust` 核对并决定是否信任，然后重新打开设置。项目级写入仍需重新确认已信任。

- 依据 [Pi 1.10.0 发布包](https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-1.10.0.tgz)
  的 `docs/security.md#project-trust`、公开 `ProjectTrustStore` 以及 `pi mcp` 命令：
  保存位置是 Pi agent 目录的 `trust.json`，规范路径映射到布尔值，最近的明确决定优先。
  尚无资源或 RPC 的 `defaultProjectTrust: always` 都不能替代 `pi mcp list/login/logout` 要求的已保存决定。
  `.pi/mcp.json` 自身就是受保护的资源。此决定还覆盖项目设置、扩展、技能及缺失依赖等，
  子目录默认继承，不能当成单台 MCP 服务器的执行许可。上游扩展或启动参数可另行影响实际会话。
- GUI 只允许通过已鉴权的当前工作区修改目录自身的决定。预览令牌单次有效、限时五分钟，
  绑定项目目录身份、工作区代次、会话归属、信任库版本及授权前的 MCP 配置文件身份。
  `server/project-trust.js` 不加载项目代码，不调用 CLI；采用受控文件操作而非直接原位覆盖：
  不接管 Pi 已持有的 `trust.json.lock` 目录；拒绝不安全路径、损坏或超限记录，保留其他目录的决定；
  写前重新核验，临时文件同步后在同目录原子替换，并回读确认。
- 首次使用默认 `<home>/.pi/agent` 且目录尚不存在时，预览仍可安全生成。只有用户完成
  风险确认后，才按预览建立默认 `.pi/agent` 路径并保存决定。自定义 agent 路径不会被
  自动创建，缺少该路径时保持 unknown 并要求使用 `/trust` 或修复环境。

## 管理面与配置写入（P20.7）

`server/mcp-config.js` 是唯一配置写入口，直接读写 Pi 原生的两处 `mcp.json`：

- 校验复用 `server/mcp-native.js` 的 `parseMcpServers()` / 上游
  `validateMcpServerConfig` 判定，不另写一套宽松规则；
- **原子写**：同目录临时文件 + fsync + rename；写前备份（最多 5 份），
  失败不覆盖原文件；拒绝符号链接，并拒绝 `.pi` 父目录是目录链接/junction
  （否则项目级保存可能写进链接目标）；
- 每次读/写计算内容哈希作为 `revision`，写请求必须带 `expectedRevision`
  （缺失即拒绝，不再把“没传”当成跳过并发检查），
  项目范围的工作区切换用 `__expectedCwd` 守卫，避免用旧页面覆盖新配置；
  用户全局条目的保存/编辑、启停和删除不依赖打开项目，仍须通过上述 revision 校验。
  连接测试、诊断和项目信任等依赖工作区的动作继续要求工作区守卫；
- 编辑已有条目时保留 GUI 不管理的上游键（`oauth` / `auth` / `toolExposure`
  及未来新增键）与 `cwd`；项目 override 编辑从原有 patch 出发，不会因为
  表单只改 `enabled` 而静默删掉 `exposure` / `toolExposure`；改名会删除旧名字条目，
  不产生两份配置；
- 项目条目遵循 Pi 1.5 的 override 语义：只有 `enabled` / `exposure` /
  `toolExposure` 的条目是覆盖，必须存在同名全局 base；启停优先改已有项目条目，
  没有才创建最小 override，**不复制全局凭据**；
- project scope 的写入在 GUI 侧再过一次 trust 闸门（`trusted === true`，
  `false` / `null` 一律 fail closed）。

项目文件里出现 `auth` 会被 Pi 上游拒绝；GUI 不“修复”它，按上游 parser
给出 invalid 原因。

## 安全：凭据值不进入 renderer / 报告

- `env` / `headers` / `oauth` / `auth` 的**值一个字节都不进摘要**，只记「有没有」；
  详情接口只返回值回填非敏感字面值，敏感值一律 `value: null, secret: true`；
- transport 原文（命令路径 / URL）与配置绝对路径**不进摘要**；详情接口只在
  用户打开单条配置时返回脱敏后的 URL / 命令；
- `mcp-auth.json` 的 token **绝不读**；CLI stdout/stderr 由后端消费，
  操作失败、连接报告及解析异常使用固定提示。Pi 退出非零时，合法结构化列表仍可用于判断各服务连接状态。
  例外是失败行的 `errorDetail` 和诊断启动的输出：脱敏后只交给详情显示，不写日志；
- 新增 / 编辑配置时，**非敏感 env / header 字面值可以直接填写**；
  敏感键名或敏感形态的值必须写成 `${VAR}` 引用（`Authorization` 可写
  `Bearer ${TOKEN}`）。URL 中的用户名、密码、凭据查询参数及片段均拒绝，
  对编码形式使用相同规则；
- 已有明文凭据编辑时只以 `keep: true` 回传，值不回到 renderer；用户不改就原样保留；
- `args` 里的敏感开关值、`--key=value`、Authorization 字面值、带凭据的 URL
  同样按凭据处理：详情只回数量并标记 `argsProtected`，不回填原文；保存时省略
  `args` 表示原样保留，新填写的凭据形态参数会被拒绝；项目 override 继承的
  全局 args / URL 走同一套边界；
- URL 查询串不只看参数名：参数值是 `sk-` / `ghp_` / JWT 等凭据形态、或路径
  含凭据形态值时，详情只回 origin，保存直接拒绝；
- 旧的 CLI `pi mcp add` 动作在启动 CLI 前使用相同的 URL 和 args 判定；
  `bearerTokenEnvVar` 只传变量名，值由 pi 在运行时读取。第三方市场条目在生成预览前校验 argv；
- 外部工具扫描**只读**来源配置，不修改来源文件；含明文凭据 / shell 命令 /
  未解析占位符 / 敏感 argv 的条目直接标为不可导入，扫描结果里不出现凭据值。

## 动作与接口

| 动作 | 实现 | 说明 |
|---|---|---|
| 刷新状态 | `pi mcp list --json` | 显式手势，60s 缓存（按 workspace + launch identity 分键） |
| 新增 / 编辑 | 受控写入 `mcp.json` | 原子写 + 备份 + revision + trust 闸门 |
| 启停 | 受控写入 `enabled` | CLI 没有 shell 接口；不是视觉假开关，Agent 会话需 `/reload` 或重启 |
| 删除 | 受控删除条目 | 显式确认；OAuth 凭据保留，清凭据走 logout |
| 测试连接 | 独立运行 `pi mcp list --json` | `configured` 只来自 `mcp.json`；`connected` 只认本次运行时状态，同名跨 scope 时只取同一 scope 的行；`loaded` 恒为 `null`，不从 CLI 列表推断 Agent 会话加载 |
| 登录 / 退出 | `pi mcp login` / `logout` | OAuth 全程 pi 负责；超时给终端指引 |
| 从其他工具导入 | `server/mcp-import.js` | 只读扫描 → 服务端按 ID 重新扫描并校验 → 原子批量写入 |
| 市场 | `server/mcp-market.js` | 内置离线目录 + 官方 Registry + 受控第三方源；安装只接收 catalogId |

测试时可在服务行或详情选择「停止等待」。这只结束当前页面等待，不保证已经启动的 Pi 检查被停止。页面最多等待 35 秒，超时后显示连接状态未知并可重试；迟到结果不会覆盖已经结束的这次等待。

CLI 动作都经 `server/agents/cli.js` 的 `runCli`（`shell:false` + args 数组，
server 名严格校验），入口从 launch identity 派生（与 bridge 同一份包）。

## 市场与外部导入的额外边界

- 内置目录完全离线；官方 Registry 失败时保留内置目录并给出明确错误码；
- **官方 Registry 完整目录**：按 `metadata.nextCursor` 逐页读取（`version=latest`、
  每页 100 条，101 会被上游 422），按 server name 去重并优先 `isLatest`。
  `metadata.count` 只是当前页数量，总数必须由合并、去重后的完整目录计算。
  2026-11 实测目录已有 **618 页 / 60,793 条**（仍在增长），顺序抓完约
  **4.5 分钟**（单连接 keep-alive；默认的逐请求建连会慢到撞总时限），所以：
  - 完整目录抓取只在这一轮复用一条 keep-alive 连接，抓完立即销毁；每页仍重新
    解析并校验线路 / DNS，其它市场请求仍保持逐请求建连；
  - 成功目录写入应用数据目录的 `mcp-registry-catalog.json.gz`（紧凑 JSON + gzip，
    原子 rename；60k 条约 9 MB），**缓存 1 小时**；进程重启后第一个请求直接读盘
    （实测约 0.4 秒），不再抓 60k 条；
  - 缓存过期时**先返回旧目录**，后台刷新（`stale:true` + `refreshing:true`）；
    前端在 `refreshing:true` 时每 2s 重新请求当前列表（保留搜索词、分类、页码与
    每页数量）；刷新中只探测状态，不重绘结果区；刷新成功后自动换成新总数并移除
    旧缓存提示；刷新失败则停止轮询、保留旧列表，并用一行状态说明「正在显示上次
    成功加载的缓存」（本地接口失败与 Registry 刷新失败分开措辞）。状态行不画
    整条横幅，也不展示代理线路 / 错误码等诊断细节；等服务端 30 秒退避，不会
    清空已有结果；
  - 刷新失败继续返回旧目录并给出 `refreshError`，30 秒退避；
  - 没有旧目录时**边加载边显示**：列表请求带 `partial=1` 拿当前快照，先渲染已
    获取的条目（「已加载 N 条」），前端每 2s 轮询一次；完整目录到手后换成真实
    `total` / 页码。`partial` 响应**不带 `total`**，已加载条数绝不冒充总数；
    失败后轮询停止，用户点重试才带 `retry=1` 重新开始；
  - **桌面版启动后即在后台预取**（主进程给后端设置 `PI_GUI_PREFETCH_REGISTRY=1`）：
    不阻塞启动，失败静默；命中新鲜缓存时只读盘，所以第一次打开市场通常已是
    热缓存。网页版 / 测试不设置这个变量，保持按需加载；
  - 分页 / 搜索 / 分类都切缓存，翻页不重新请求 Registry；并发首次加载共享同一个
    Promise；cursor 是不透明令牌，**原样回传、绝不截断**：类型、控制字符、
    4096 字符上限与 URL 编解码往返都会校验；只有 null / undefined / 空串表示
    分页结束，非空但只含空白的 cursor 明确报错；重复 / 非法游标与中途分页
    失败明确报错，且不缓存半份目录；
  - 磁盘缓存**只服务列表展示**；安装时 `resolveRegistry` 仍按 catalogId 重新请求
    官方 Registry，并用原始 `server` 对象重新校验 / 生成配置，不信任缓存里的
    command / URL 模板；
  - 市场页 Registry 默认每页 24 条，页码导航只在 Registry 出现；精选与第三方源
    保持原有“加载更多”。
- Registry / 第三方源只允许 **HTTPS + 443**，拒绝**本机 / 内网 IP 字面量**（含
  IPv4-mapped IPv6、NAT64、6to4 里嵌的内网地址）、本机 / 内网 DNS、重定向、
  非 JSON content-type、超大响应；公网 IP 字面量允许，但证书仍按 IP SAN 校验；
  单页 8s 超时，完整 Registry 目录总时限 600s（网络真断时第一页就会失败）；
  第三方源条目里的 HTTP 地址也按同一套规则检查；
- **市场网络按线路分流**（`lib/market-network-policy.cjs` 是后端 / Electron
  主进程 / 测试共用的唯一策略）：
  - `direct`：**只有明确解析为 `DIRECT`** 才进入这条。Node 解析一次并把已校验
    IP 交给 `https.request` 的 `lookup` 固定，`hostname` / SNI / 证书仍按原域名
    校验；双栈地址逐个尝试，不会再次解析。`NO_PROXY` 命中目标域名时走这条，
    **地址安全检查一步不少**。
  - `proxied`：桌面版经后端 ↔ Electron 主进程的私有 IPC 调用
    `Session.resolveProxy` 确认线路后，把请求交给 Chromium 网络栈（系统代理 /
    PAC / HTTP / HTTPS / SOCKS5 / TUN）。代理侧负责 DNS 与连接；应用仍校验
    目标 URL、HTTPS、响应格式、超时 / 大小与重定向，但**不声称最终连接地址
    通过了固定 IP 校验**（返回 `network.addressVerified=false`、`dns:'proxy'`）。
  - `unknown`：线路无法确认（空结果、解析超时 / 异常、非法返回值，或 PAC
    返回 `PROXY ...; DIRECT` 这类混合线路）。**直接返回 `proxy-blocked`，不发起
    DNS 或 HTTP，也不回退直连**；`network.addressVerified=false`、`dns:'none'`。
  - **环境变量代理优先于“系统代理是 DIRECT”**：`NO_PROXY` 命中优先直连；否则
    任一 `HTTPS_PROXY` / `https_proxy` / `ALL_PROXY` / `all_proxy` /
    `HTTP_PROXY` / `http_proxy` 存在时，必须由代理桥确认 `proxied`。桥返回
    `direct` / `unknown` 时返回 `proxy-blocked`，不允许静默绕过；没有代理桥
    （网页版 / SEA 独立后端）时返回 `proxy-unsupported`，也不偷偷直连。市场
    只允许 HTTPS，这里保守地把所有代理变量都视为代理意图，避免工具间语义
    差异造成静默直连。
- **fake-IP 按网络路径判断，不按地址段一刀切**：`198.18.0.0/15`（以及
  `2001:2::/48`）是 Clash / Mihomo / Surge 等 TUN 代理常用的 fake-IP 网段。
  只有 `proxied` 线路，或桌面版主进程代理桥存在且明确线路为 `direct`（Clash
  TUN）时才接受；独立后端 / 线路未知时仍返回 `proxy-blocked`。URL 里直接写
  fake-IP 字面量永远拒绝。直连接受时地址仍被固定；代理线路由代理栈连接，
  应用看不到最终地址。两条路径的 TLS 都仍按原域名校验。
- **代理失败有稳定错误码**：`proxy-unsupported` / `proxy-unreachable` /
  `proxy-auth-required` / `tls-failed` / `dns-failed` / `proxy-blocked`。
  代理地址、认证信息与 Chromium 原始错误不回显；代理要求认证时不接收凭据，
  提示用户在操作系统或代理工具中完成认证。代理桥只做固定 `GET`、固定请求头、
  `redirect:'manual'`，请求前会再次判定线路，线路变成 direct / unknown 就拒绝；
  响应仍是 8s 超时、2MB 上限、只接受 JSON、3xx 一律拒绝；
- 官方 Registry schema（2025-12-11）适配：`packages` 的 npm/npx、PyPI/uvx，
  `runtimeArguments` / `packageArguments`（positional / named）、变量模板、
  `environmentVariables`（必填 / secret → `${VAR}` 引用）、远程 `streamable-http`
  URL 模板与 headers；SSE、OCI、版本范围、非官方 registryBaseUrl、重复参数、
  凭据型参数变量，以及 runtimeArguments 中会改写包来源或执行命令的参数
  （`--registry` / `-c` / `--call` / `--node-options` / `--from` 等）都标为
  不可安装并给出原因；
- Registry 收录**不是安全认证**：条目显示为「Registry 收录」（未审核），
  不自动标成「官方」或「已验证」；
- 第三方源条目只接受 `npx` / `uvx` 或 HTTPS URL，命令模板与占位符由服务端校验；
  安装请求只传 `catalogId` + 表单字段，**客户端不能注入 command / url**；
  确认弹窗显示按当前输入生成的完整命令 / 端点预览（含引号与占位符），
  敏感值只显示 `${VAR}` 或 `***`，安装成功后显示服务端实际写入的命令；
- 来源文件扫描读取 Claude Desktop / Cursor / VS Code，只读；真正导入时服务端
  重新扫描并重新校验，renderer 只提交条目 ID 与重命名 / scope。

## OAuth 边界

- pi 负责：注册 client、开浏览器、127.0.0.1 回调、存 `mcp-auth.json`、自动刷新
- SSH 等浏览器不在本机时，按 pi 提示把 redirect URL 粘贴回登录界面
- 会话内的 select / input 经 P19 的 extension_ui 管道自动承接（mcp 扩展只用
  `notify` / `select` / `input`，无需新代码），见 [approvals](approvals.md)
- Pi GUI 不读、不缓存、不复制任何 access token / refresh token / clientSecret

## Tool exposure（只显示，不实现）

0.99.2 的闭集是 `codemode`（默认） / `deferred` / `direct` / `hidden`，
外加 per-tool `toolExposure`（精确名优先于 pattern）。
`codemode-deferred` **只是 `codemode` 的输入别名**，pi 解析时会归一 ——
所以运行时报告里看到的永远是 `codemode`。显示的是**配置值**，
不猜当前 session 实际暴露 —— 实际走 `tool_search` / `codemode` 加载。

0.99.2 起 `codemode` 的工具不再列进 codemode 描述、也不再阻塞首次提示词；
server 改为出现在系统提示词的 `mcp_servers` 段，脚本用 `searchTools()` /
`describeNamespace()` 找工具。GUI 不重新实现这些机制。

关系：`codemode` 脚本可调所有非 hidden 工具；`tool_search` 可加载任何
deferred 工具；`hidden` 不可调。

## MCP Tool Activity

`mcp__<server>__<tool>` 调用继续走 Pi Tool Timeline（实时与历史同一渲染路径），
加一个通用语义适配器（`public/mcp-activity.js`，tool-view 链第 5 个）：
只显示 server、tool、运行状态；**不展示完整 args / result**；
annotations（`readOnlyHint` 等）未经 RPC 暴露，**不猜**；
未知 MCP tool 走安全 generic fallback，server 加 tool 不会让 UI 崩。

**命名规则在 0.99.2 变了**：pi 把名字里除 `[A-Za-z0-9_]` 之外的字符全部换成 `_`
（0.99.1 还保留 `-`），重名再挂 8 位 sha256 后缀。所以 `my-server` 的工具名是
`mcp__my_server__x` —— 名字里的 server 段不再等于配置里的 server 名，界面按
工具名如实显示、不反推。GUI 的解析接受两版并集（`[A-Za-z0-9_-]`），
连哪个版本都不会把行显示成「未知工具」。

资源工具（`list_mcp_resources` / `list_mcp_resource_templates` /
`read_mcp_resource`）同样走 Timeline（server / uri 安全摘要）。
`ui://` 与 MCP Apps pi 本身不渲染，GUI 也不渲染。

运行观察（`public/mcp-capabilities.js`）：当前 bridge run 内真实调用过的
server（按 server 聚合），切项目/重启清零。观察到只说明调用过，
不构成「已配置」的证据。

## Permission（自动生效，不另起一套）

pi 原文：Every MCP call goes through pi's tool pipeline —— 所以 `tool_call` /
`tool_result` 扩展处理器（含 permission gate）对 MCP 工具自动生效，
P19 的审批卡片照常弹出。GUI **不按工具名猜危险程度**，没有真实审批请求
就不画 Allow / Deny。annotations 未经 RPC 暴露，只在这里记录，不显示。

## Extension 注册的 servers（诚实边界）

扩展可用 `pi.registerMcpServer(name, config)` 注册 server：与 session 同寿，
`mcp.json` 里的同名项优先（被覆盖的注册项会在 `/mcp` 里列出来）。

**`pi mcp list --json` 看不到这些 server。** 上游明文：

> Shell commands do not load extensions.（0.99.2 `docs/mcp.md`）
> `pi mcp` shell commands do not load extensions and only see file-configured servers.

`pi mcp list --json` 走 `runMcpCommand` → `loadMcpConfig`，只读
`mcp.json`；而 `scope: "extension"` 是**session 内**的 MCP 扩展在
`registeredServers()` 里赋的（走 `pi.getMcpServers()`），只在 `/mcp` 管理器里出现。

因此扩展来源的 servers 在 GUI 里是 **unknown / 不可枚举**（文档记录，不伪造）：

- CLI 状态源只可能产出 `global` / `project`；
- RPC 也没有已注册 MCP server 清单（33 条命令，0.99.1 / 0.99.2 各确认一次）；
- 唯一的例外是**接管 `/mcp` 的扩展** —— 那条有证据（`get_commands` 里
  `source:"extension"` 的 `/mcp`），对应 native 状态机的 `replaced`。

`server/mcp-native.js` 的 `RUNTIME_SCOPES` 保留 `"extension"` 只是**防御性
前向兼容**，不表示当前 CLI source 会产出它（详见上文「`scope`：类型上有三值，
CLI 实际只产两个」）。

## 相关测试

```bash
npm run test:mcp
# tests/mcp-config.cjs     54 条（配置读写 / 原子写 / 备份 / trust / override / 保留上游键 / args 凭据 / cwd / 父链接 / revision / 保留键 / auth 覆盖 / keepUrl）
# tests/mcp-manager.cjs    29 条（stale 守卫 / 测试连接三态 / configured 来源 / scope 隔离 / 路由装配 / transportType / 超大请求体 / errorDetail 形状 / diagnose 路由只转交范围、名字与 revision）
# tests/mcp-market.cjs     72 条（内置目录 / Registry 完整目录与游标分页 / cursor 特殊字符、4096 上限与空白 cursor 语义 / 去重与 latest / 搜索分类本地筛选 / 内存与磁盘缓存 / 过期后台刷新与退避 / 启动预取 / 边加载边显示（partial 快照与失败重试）/ 加载进度 / 页码与每页大小边界 / 页数 / 条数 / 总时限守卫 / Registry schema 适配 / 第三方源 / 安装 / SSRF / DNS 固定 / 直连与代理线路 / unknown 失败关闭 / 环境变量代理冲突 / fake-IP / NO_PROXY / 重定向 / 非法状态码 / 覆盖安装凭据）
# tests/mcp-market-network.cjs 19 条（代理线路分类 / 地址分类 / 主进程代理桥 / 后端 IPC 客户端 / 凭据脱敏）
# tests/mcp-import.cjs     14 条（只读扫描 / 脱敏 / 冲突结构差异 / 导入）
# tests/mcp-management-ui.cjs 65 条（范围隔离 / 连接测试定位、脱敏与过期回执 / 管理页 / 表单 / exposure / 详情 / keepUrl / 市场分页与筛选重置 / 页码窗口边界（1/2/7/8/9/20 页）/ 完整目录加载进度 / 后台刷新状态行 / 刷新完成自动更新 / 刷新失败保留旧列表 / 本地请求失败不误报 Registry / 缩页后焦点回退 / 翻页与切源竞态 / 销毁清理轮询 / 搜索竞态 / 市场 scope / 已配置状态 / 连续安装 revision / 命令预览 / Escape 焦点 / 导入 / 项目信任 / 连接未知态 / 摘要读取失败时的页尾能力报告 / 详情错误输出 / 诊断启动的确认、单次运行、结果闭集与迟到结果丢弃）
# tests/mcp-native.cjs     210 条（Pi 契约 / 运行时投影 / 状态机 / 缓存 / errorDetail 脱敏与截断）
# tests/mcp-diagnose.cjs   15 条（Pi 配置值模板 / 私有环境键 / !命令 不执行 / 条目解析与覆盖合并 / 启动前拒绝 / 真实启动退出码 / Windows .cmd / 找不到命令 / 进程树结束（含孙进程）/ 单次运行与 dispose / 输出脱敏与截断 / ANSI 代码页）
```

覆盖：**上游 validateMcpServerConfig 逐条对拍**（接受集合 ⊆ Pi 接受集合）、
cache/workspace 隔离、**project trust 覆盖语义**（trusted / untrusted /
unknown 三态 + 非法条目 + 坏文件）、**raw MCP tool name 安全投影**（连字符 /
空格 / Unicode / emoji / 控制字符 / 超长 / 非字符串 / toolCount 语义）、
**两层命名边界**（CLI raw vs Timeline registered）、secret API contract、
0.99.2 fixture/schema、unknown enum fallback，以及安全解析、入口派生、
scope/状态机、list 合并与脱敏、动作 argv 与校验、stale、unsupported、
语义投影与运行观察；管理面另有原子写 / revision / 备份 / 上游键保留、
市场目录与 Registry 分页分类、Registry 参数 / 环境变量 / URL 模板适配、
来源扫描脱敏、安装只传 catalogId、DNS 固定、直连 / 代理线路分流与 fake-IP
路径判断、unknown 失败关闭与环境变量代理冲突、代理桥的固定请求头与错误码
收敛、代理凭据脱敏、重定向拒绝、
关键 UI 交互（exposure 回填、安装 scope 继承、实际命令预览）与项目未信任降级。

`test:ui`（smoke）另有 MCP 配置页的界面行为（原生状态不重复、server 行与
运行时状态、启停 / 删除 / 新增 wiring、trust 提示与信任未知 fail closed、无凭据字段）；
页尾能力报告已移除，管理页不再请求 `/api/mcp`。共享项目选择器的打开 / 键盘 / 选中 /
禁用 / 项目列表变化见 `test:agent-capabilities` 与 `tests/mcp-management-ui.cjs`。
拆分前「Skills 与扩展」里的 MCP 标签
（server 列表 / 刷新 / 移除 / 添加）与配置页重复，已移除（见 [agent-capabilities.md](agent-capabilities.md)）。

**live MCP 测试不进自动化 CI**（不能在测试里依赖真实网络 / 用户 pi 配置）。
受控验证使用临时 `PI_CODING_AGENT_DIR` + 本地 stdio fixture server：
`pi mcp list --json` 应看到 connected + 工具数；再用同一个 agent 目录启动
一次真实 Agent 会话，确认工具可调用。不要用真实远端 server，不要 OAuth 真登录。

本轮已在 **pi 1.5.2** 上完成一次受控验证：GUI 配置层写入的 `fixture`
被 `pi mcp list --json` 识别为 `scope: "global"`、`state: "connected"`、
`tools: ["echo"]`；真实 Agent 会话调用到 `mcp__fixture__echo` 并拿到
`ECHO:hello-from-agent`。上面的契约条目仍以 0.99.2 发布包为逐条核对基线。
