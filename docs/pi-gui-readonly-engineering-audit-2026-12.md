# pi-GUI 只读工程审计报告（2026-12-09）

## 审计结论

本报告记录对 `C:\pi-GUI` 的只读工程审计。审计目标来自四项要求：性能提升 100 倍、删除一半代码并保持功能、发现边界条件和逻辑漏洞、重新审视整体技术方案。

当前结论是：**存在未解决的安全与数据完整性阻断项，不能进入大规模重构或性能宣传阶段。** 现有代码已经有较好的身份隔离、Runtime Registry、owner/generation、路径校验、事件队列和有界读取抽象；审计发现集中在少数没有复用这些边界的路径，以及若干故障时的持久化语义。

按 `REVIEW.md` 的风险口径，本轮确认 **Blocker 8 / Important 8 / Nit 0 / Pre-existing 0**。F-01、F-02、F-03、F-05、F-09、F-10、F-14、F-15 的已复现影响包括项目外删除/写入或数据丢失，均按最高影响列为 Blocker。F-16 是已确认的隐私契约缺口，尚无跨源文件读取证据。

审计没有修改源代码、测试、分支或远端，也没有对真实项目、真实 Pi、真实模型或凭据执行写操作。

## 代码与 CI 身份

| 项目 | 值 |
| --- | --- |
| 工作区 | `C:\pi-GUI` |
| 分支 | `main` |
| 本地 HEAD | `e4aaa456accf4e6fc77aa5b107511729e4668b92` |
| 本地 `origin/main` 引用 | `ba1fbf0f7f02c9f8bef48ad0bd4e3b8d3b5f79f7` |
| 工作区状态 | 审计开始时干净；当前仅新增本报告和整改计划两份未跟踪文档 |
| PR #138 合并提交 | `ba1fbf0f7f02c9f8bef48ad0bd4e3b8d3b5f79f7` |
| main CI | [run 48208469377](https://github.com/HYJ1817/pi-gui/actions/runs/48208469377) |
| main CI 结果 | 8 个 job 全部成功，包括 canonical plan、core、ui、security、faults、native、Electron build 和 CI gate |

审计结论绑定本地 HEAD `e4aaa456...`。main CI 只证明合并提交 `ba1fbf0f...`，不能替代本地审计 HEAD 的新行为证明。

## 审计方法与范围

审计遵循仓库的 `AGENTS.md`、`REVIEW.md`、`docs/testing.md`、`docs/security.md`、`docs/architecture.md` 和 `docs/coding-style.md`。范围包括：

- 会话列表、搜索、切换、归档、删除、历史读取和项目 scoped API；
- `lib/safe-path.js`、Files、Git Changes、恢复和未跟踪文件处理；
- Runtime Registry、owner/generation、并发、取消、SSE、恢复和 fallback；
- MCP、Provider、凭据、Browser bridge、Browser live stream、扩展和子进程；
- 项目配置、项目清单、标题存储、上传和文档抽取；
- 性能基线、文件规模、动态入口、打包资源和代码删除可行性。

验证分为三类：源码与调用链审查、隔离 TEMP fixture 故障注入、现有定向测试。所有写入 fixture 都位于 `%TEMP%`；没有使用真实用户目录。

## 阻断与重要发现

### F-01：Git 撤销未跟踪文件存在项目外删除窗口（Blocker，已复现）

位置：[lib/git.js:651](/C:/pi-GUI/lib/git.js:651) 的共享 `applyRestore()`，未跟踪文件删除在约第 663 行直接对此前解析的绝对路径调用 `fs.unlinkSync`。

触发条件：用户已经确认删除未跟踪文件；路径校验和 Git 状态读取完成后，另一个写入者把中间父目录替换为指向项目外的 junction；删除动作随后沿替换后的父目录解析。

TEMP 注入在 `unlinkSync` 前完成父目录替换，结果是 `gitRestore` 返回成功，项目外 sentinel 文件被删除。批量恢复也经过同一个 helper，因此共享同一风险。

影响：项目内授权被转换成项目外文件删除。现有 `node tests/git.cjs` 为 **161/161**，但没有父目录替换竞态回归。

状态：未修复，合并前阻断。

### F-02：普通 legacy 会话删除存在回收站路径穿越（Blocker，已复现）

位置：[server/sessions.js:771](/C:/pi-GUI/server/sessions.js:771) 到 [server/sessions.js:774](/C:/pi-GUI/server/sessions.js:774)。普通路径只在 `readId()` 检查 ID 非空和长度，删除目标文件名由 `flagKey(target)` 拼接到回收站路径。此前 TEMP fixture 已用恶意 native `id` 复现目标脱离预期回收目录。

项目 scoped 删除有额外的安全 ID 和身份 witness，因此不能用普通路径的输入直接推断 scoped 路径同样可达；两条路径必须分别修复和回归。

影响：由不可信的 native header ID 组成目标路径，TEMP sentinel 已证明删除/替换操作可脱离预期回收站目录。状态：未修复，合并前阻断。

### F-03：项目 scoped 删除可经 sessions junction 删除项目外普通文件（Blocker，已复现）

审计专项把 sessions 根或其父目录替换为外部 junction，在 scoped 删除的身份检查和动作之间制造路径重定向，已复现外部目标被删除。该路径拥有 workspace、file 和 bucket witness，但 witness 只比较对象身份，没有在最终 writer 之前重新确认 containment。

位置：`server/sessions.js` 的 `projectMutationTarget()`、`mutateProject()` 和 `removeTarget()`，约 [server/sessions.js:662](/C:/pi-GUI/server/sessions.js:662)、[server/sessions.js:683](/C:/pi-GUI/server/sessions.js:683)、[server/sessions.js:771](/C:/pi-GUI/server/sessions.js:771)。

状态：未修复；与 F-01 一起作为文件写入/删除边界阻断项处理。

### F-04：会话列表扫描会跟随外部 junction（Important，已复现）

位置：[server/sessions.js:306](/C:/pi-GUI/server/sessions.js:306) 到 [server/sessions.js:331](/C:/pi-GUI/server/sessions.js:331)。`candidateFiles()` 对候选目录执行 `readdirSync`，列表路径没有与搜索路径等价的 realpath containment 检查。TEMP junction 指向外部目录、外部 JSONL header 伪造当前项目 `cwd` 时，侧栏可以显示外部摘要和标题。

搜索路径在读取正文前有 realpath 检查，但列表先行摘要扫描，因此两条路径的边界不一致。

状态：未修复。

### F-05：项目配置 `.pi-gui` junction 可把读写导向项目外部（Blocker，已复现）

位置：[server/project-config.js:283](/C:/pi-GUI/server/project-config.js:283) 到 [server/project-config.js:302](/C:/pi-GUI/server/project-config.js:302)、读路径约 [server/project-config.js:384](/C:/pi-GUI/server/project-config.js:384)、同步指令约 [server/project-config.js:445](/C:/pi-GUI/server/project-config.js:445) 到 [server/project-config.js:470](/C:/pi-GUI/server/project-config.js:470)。

TEMP fixture 创建 `project/.pi-gui -> outside` junction 后，已复现读取外部配置、修改外部 `config.json`、在外部创建 `instructions.generated.md`，以及清空指令时删除外部生成文件。

现有 project scoped identity 只证明 workspace，不证明 `.pi-gui` 的最终 realpath containment。

影响：项目内配置授权可被 junction 重定向为项目外读写和删除。状态：未修复，合并前阻断。

### F-06：畸形 Host 请求可使后端退出（Important，已复现）

位置：[server/router.js:190](/C:/pi-GUI/server/router.js:190) 直接构造 `new URL(req.url, ...)`；[server.js:2269](/C:/pi-GUI/server.js:2269) 到 [server.js:2278](/C:/pi-GUI/server.js:2278) 的 HTTP listener 没有统一异常边界。`uncaughtExceptionMonitor` 只记录，不改变 Node 退出语义。

TEMP HTTP fixture 发送 `Host: [` 后服务 `exitCode=1`，堆栈落在 `router.js:190`，请求在鉴权前触发。

状态：未修复。

### F-07：JSON `null` 会使会话删除请求触发后端退出（Important，已复现）

位置：[server/sessions.js:897](/C:/pi-GUI/server/sessions.js:897)。合法 JSON `null` 通过解析后直接访问 `body.id`，没有先确认对象类型。对 `/api/sessions/delete` 的 TEMP 请求结果为 `ECONNRESET`，后端 `exitCode=1`。

状态：未修复。应审查所有接收 JSON 的路由，统一拒绝 `null`、数组和非对象原型。

### F-08：MCP legacy add 会把 URL/args 中的凭据送进 Pi CLI（Important，已复现）

位置：[server/mcp-native.js:1237](/C:/pi-GUI/server/mcp-native.js:1237) 的 `scanSecrets()`，以及 [server/mcp-native.js:1347](/C:/pi-GUI/server/mcp-native.js:1347) 到 [server/mcp-native.js:1376](/C:/pi-GUI/server/mcp-native.js:1376) 的 argv 组装。

当前扫描覆盖 headers、env、oauth、auth 和顶层 secret 字段，但没有覆盖 URL userinfo、敏感 query 参数、`--token sentinel`、`--key=value`、敏感 flag 后继参数。注入 runner 实测两类输入均进入 runner，stderr 含 `Authorization: Bearer sentinel`，失败响应只做路径脱敏。

`server/mcp-config.js` 已有更完整的 `argsContainSecret()` 和 URL 规则，可作为唯一实现来源。

状态：未修复。

### F-09：项目清单直接覆盖，ENOSPC 可损坏旧状态（Blocker，已复现）

位置：[server/projects.js:96](/C:/pi-GUI/server/projects.js:96) 到 [server/projects.js:97](/C:/pi-GUI/server/projects.js:97)。TEMP 注入先截断 `projects.json` 再抛 `ENOSPC`，旧 JSON 不再有效，后续 `read()` 将项目列表当成空列表。

影响：短暂磁盘写入失败即可破坏仍有效的项目清单并使后续读取呈现空列表。状态：未修复，合并前阻断。应使用同目录独占临时文件、完整写入后 rename，并在失败时保留旧文件。

### F-10：标题存储备份失败会删除唯一原件（Blocker，已复现）

位置：[server/session-title-store.js:115](/C:/pi-GUI/server/session-title-store.js:115) 到 [server/session-title-store.js:119](/C:/pi-GUI/server/session-title-store.js:119)。损坏文件 rename 为 `.corrupt-*` 失败时调用 `unlinkSync(file)`；后续保存继续运行。TEMP 注入 `EIO` 后，原件被删除，没有备份，新文件替换成功。

影响：备份失败会删除唯一原件并继续覆盖写入。状态：未修复，合并前阻断。备份失败应保留原件并拒绝覆盖。

### F-11：准入拒绝会持续积累托管进程失败记录（Important，已复现）

位置：[server/managed-processes.js:138](/C:/pi-GUI/server/managed-processes.js:138) 到约第 142 行。代码先写记录再调用 `canStart()`；准入拒绝标记失败并抛错，历史清理没有执行。TEMP 重复拒绝 700 次留下 700 条记录，状态 JSON 达到 **149,170 字节**，超过 [extensions/pi-gui-process/index.js:11](/C:/pi-GUI/extensions/pi-gui-process/index.js:11) 的 131,072 字节响应上限。

状态：未修复。

### F-12：DOCX 解压预算晚于展开（Important，已验证资源风险）

位置：[lib/extract.js:61](/C:/pi-GUI/lib/extract.js:61) 到 [lib/extract.js:109](/C:/pi-GUI/lib/extract.js:109)。一个 8,353 字节压缩 DOCX 在上传上限内，解压成 8,388,683 字节文本，之后才由 `clampInline()` 截到 120,000 字符；TEMP 运行 RSS 增加约 17 MiB。

浏览器文件预览已有 ZIP entry、ratio、total budget。上传抽取链路没有复用相同的展开预算。

状态：未修复。

### F-13：Browser runtime permit 无硬容量上限（Important，私有 token 条件，已复现）

位置：[electron/browser-agent-bridge.cjs:62](/C:/pi-GUI/electron/browser-agent-bridge.cjs:62) 到 [electron/browser-agent-bridge.cjs:73](/C:/pi-GUI/electron/browser-agent-bridge.cjs:73)。`/state` nonce permit 放入 `issued`，过期清理只在后续 `/state` 请求触发，没有条数上限。持有私有 loopback token 的 TEMP fixture 在约 1 秒内成功产生 5,000 个 permit，未执行动作。

状态：未修复。不是未认证远程入口，但会话内 token 泄露或异常 renderer 可造成内存和状态积累。

### F-14：普通会话删除在 await 窗口后使用旧路径（Blocker，已复现）

位置：[server/sessions.js:756](/C:/pi-GUI/server/sessions.js:756) 到 [server/sessions.js:793](/C:/pi-GUI/server/sessions.js:793)。删除目标先被解析并完成 `currentSessionId()` 异步等待，等待返回后没有重新确认路径仍指向原文件的 realpath、inode 和受控 sessions root，随后 [server/sessions.js:771](/C:/pi-GUI/server/sessions.js:771) 直接执行移动。

TEMP fixture 在该 await 窗口内把 bucket 改名并将原路径替换为指向项目外的 junction；接口仍返回 `{ok:true}`，实际移动了外部目录中同名的 victim，而原会话留在改名后的目录。回收站记录也把外部文件标成了原会话名。

影响：用户确认的项目内删除可在并发文件系统变更后作用于项目外文件，属于可控的 writer TOCTOU。现有普通删除测试没有覆盖 await 期间的父目录替换。

状态：未修复；与 F-01、F-03 一起作为文件写入边界阻断项处理。

### F-15：回收站目录本身可被 junction 重定向（Blocker，已复现）

位置：[server/sessions.js:771](/C:/pi-GUI/server/sessions.js:771) 到 [server/sessions.js:783](/C:/pi-GUI/server/sessions.js:783)。`removeTarget()` 直接在 `<dataDir>/trash-sessions` 下创建或 rename，没有在最终 writer 前确认该目录是受控 data root 内的普通目录。

TEMP fixture 预先把 `trash-sessions` 建成指向 data root 外部的 junction；普通删除返回成功，会把会话移到外部目录。该问题即使目标文件 identity 校验通过也成立，因为目的地本身没有 containment witness。

状态：未修复。回收站必须由服务端创建并在每次写入前复核 realpath、父目录身份和普通目录类型；无法证明时应拒绝移动并保留源文件。

### F-16：状态与 SSE 投影仍暴露会话绝对路径（Important，已确认暴露）

位置：[server/provider-auth-sdk.js:468](/C:/pi-GUI/server/provider-auth-sdk.js:468) 到 [server/provider-auth-sdk.js:476](/C:/pi-GUI/server/provider-auth-sdk.js:476) 的状态 sanitizer 保留 `sessionFile`；[public/app.js:1166](/C:/pi-GUI/public/app.js:1166) 到 [public/app.js:1170](/C:/pi-GUI/public/app.js:1170) 将其用于 renderer 统计显示。状态桥接和 SSE 事件因此可以把本机 session 文件的绝对路径带到前端。

现有文档和相邻诊断模块把绝对路径列为不应进入 renderer/诊断的隐私数据，但本路径没有复用同一投影规则。当前没有证据表明它可跨源越权读取文件，因此影响定为隐私契约与信息暴露，而不是文件读写越权；仍需在修复前决定 UI 是否只保留 basename、受控占位符或 `null`。

状态：未修复；需补充前端显示、状态接口和 SSE 的负向回归，并检查重启参数/bridge snapshot 的同类字段。

## 条件性风险与未证实项

以下问题有代码依据，但本轮没有可靠复现，不能升级成已证实阻断：

- `server/session-search.js:159` 附近 realpath 失败时 fail-open，可能继续读取越界文件；触发频率未测定。
- Git restore 状态读取到实际操作之间的 TOCTOU，除 F-01 已复现的未跟踪删除路径外，其他变体尚未完成竞态注入。
- [lib/git.js:131](/C:/pi-GUI/lib/git.js:131) 超时/输出超限按裸 PID kill tree，未做与 Terminal 同等级的 PID identity recheck。
- Terminal identity 查询和 taskkill 之间仍有非原子窗口；Job Object 模式尚未跨 Windows/ARM64/签名产物验证。
- Git 子进程杀树失败时 Promise 可能没有硬 settle 截止。
- Browser live stream 迟到 CDP 命令可能影响新订阅；原生截图等待没有显式超时。
- SEA `materializeDir()` 固定 TEMP 目录和 `.ok` 标记未绑定 manifest digest。fake SEA VM fixture 已证明版本 B 可以读到版本 A 的缓存，但尚未实际启动 SEA 二进制验证。
- 文件响应返回 `absolutePath` 与 `docs/security.md` 的隐私描述不一致；目前没有外站跨源越权证据。

这些条件性风险没有被当作“无问题”关闭。后续必须逐项验证或反证：搜索路径风险并入 Task 2；Git 的最终身份复核和进程 settle 风险并入 Task 3；Browser live-stream 风险并入 Task 6；Terminal 身份竞态及跨平台 Job Object 资格并入最终平台验证；SEA 复用风险并入 Task 6；Files `absolutePath` 是否符合隐私契约并入状态/文件响应契约复核。仍缺证据的项目必须保持“待验证”，不能宣称全审通过。

## 现有正确抽象与应保留的边界

不建议为了“重写”而替换以下基础：

- `server.js` 作为组合根和依赖注入入口；
- Runtime Registry 的 owner、generation、workspace identity 和资源生命周期；
- Classic 与 Runtime 的身份隔离；
- `lib/safe-path.js` 的 lexical/realpath 边界；
- SSE backlog、帧大小、客户端队列和慢连接断开预算；
- 文件预览的有界读取、inode 复核和 external grant；
- Git 参数数组、环境变量清理、protected roots 和显式写权限闸门；
- 现有 unknown、loading、error 和取消状态的投影方式。

审计建议的偏离点是把未复用这些抽象的路径收回到统一边界，而不是新增第二套权限或 Runtime 状态。

## 性能与代码规模结论

同 HEAD TEMP 基准（Windows x64、Node v24.22.1、生产 `createSessions`/`createSessionSearch`、约 1,000 个 64 KiB 会话）记录：

- 列表约 **232–255 ms**；
- 搜索约 **577–603 ms**；
- 搜索首次让出事件循环约 **320–328 ms**；
- 每次搜索实际读取约 **116.3 MB**，接口报告约 **50.4 MB**，后者不含前置摘要读取；
- 400 项 FIFO 正文缓存超过容量后，在顺序全扫描中会持续淘汰，401 和 1,000 个候选的重复查询仍分别重读 401 和 1,000 次。

瓶颈是列表摘要扫描、正文扫描和缓存淘汰的重复工作。`async`、yield 或简单扩大缓存都不足以实现 100 倍提升。需要有身份、失效规则和字节预算的派生摘要/倒排索引，并分别测服务耗时、事件循环延迟、HTTP、渲染和点击导航。

当前规模报告为业务代码 **633 文件/185,153 行**，测试 **221,086 行**，fixture **23,026 行**，CSS **17,311 行**；运行时 JS 根目录约 **600 文件/178,995 行**。静态 import 图不能覆盖 Electron、Worker、HTML、动态 import、CLI 扩展、子进程 runner 和打包资源，因此没有证据支持“安全删除一半代码”。

## 当前验证矩阵

已通过的代表性定向验证：

- sessions：101 passed；session-search：127/127，1 项因当前 Windows 无法创建 symlink 而跳过；
- session-concurrency：scheduler 9/9、bridge 52/52、ordinary resolver 21/21、parallel integration 50/50；
- Runtime：62/62、14/14、69/69、77/77、14/14、17/17、51/51、199/199、78/78；
- Git：161/161；files/terminal：115 checks；managed-processes：28/28；process-tools：25/25；process-stop：10/10；
- MCP native：203/203；MCP config：44 assertions；project-config：115/115；project-config-scope：14 cases/91 assertions；
- attachments：75/75；high-risk regressions：28/28；file-preview-office：119/119；file-preview-media-archive：44/44；dev-server：43/43；
- canonical plan validation：436 leaves（core 354、ui 28、security 28、native 4、faults 22）。

未完成：本地完整 `npm test`、真实 Electron 现场、真实 Pi/模型/用户项目、冷磁盘和 P95/P99、竞态压力、PID 复用、Job Object 跨版本、provider-management 当前主机 ACL 资格检查。

## 审计状态

| 结论 | 状态 |
| --- | --- |
| 开发完成 | 不适用；本轮没有实现修复 |
| 代码验收通过 | 否；存在 F-01/F-03 等阻断项 |
| 允许合并 | 不适用；没有本轮代码提交 |
| 允许发布 | 否 |

