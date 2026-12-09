# pi-GUI 加固、性能与架构整改计划（2026-12）

> **For agentic workers:** 实施本计划前使用 `superpowers:using-git-worktrees` 创建隔离 worktree；逐任务执行时使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans`，每个任务完成后按 `REVIEW.md` 做定向复审。

**Goal:** 在不改变既有 Runtime/Classic 身份语义的前提下，先关闭已证实的路径、凭据、崩溃和持久化阻断，再建立可证明的性能优化和局部代码精简路径。

**Architecture:** 保留 `server.js` 组合根、Runtime Registry、owner/generation、`lib/safe-path.js`、现有 bounded IO 和 explicit authorization。新增实现必须复用这些边界；索引和缓存只能是有身份、失效规则、容量上限的派生状态，不能成为第二事实源。

**Tech Stack:** Node.js 原生 HTTP、原生 ESM/CommonJS、Windows junction/inode 复核、TEMP fixture、现有 canonical npm test 链、Electron/SEA 现有构建脚本。

---

## 交付顺序与门槛

1. **P0 安全阻断**：F-01、F-03、F-14、F-15、F-02、F-04、F-05、F-08。
2. **P1 可用性、隐私与持久化**：F-06、F-07、F-09、F-10、F-11、F-12、F-13、F-16。
3. **P2 性能索引**：正确分支 fixture、摘要索引、倒排查询、事件循环和 UI 端到端证据。
4. **P3 局部代码整理**：只删除有调用/打包/覆盖率证据的重复或死代码。
5. **P4 产物与跨平台复核**：Electron、SEA、正常沙箱、Windows 版本、ARM64 和签名产物。

任何 P0 项未关闭时，不进行大规模重构，不宣传 100 倍性能，不按行数目标删除代码。

## Task 0：建立基线与证据索引

**Files:**

- Create: `docs/audit-evidence/pi-gui-2026-12/evidence-index.md`
- Test only: `tests/` 中新增故障注入文件必须进入 `package.json` canonical 链

- [ ] 保存本次审计的 HEAD、main CI、定向测试清单和未验证项；原始 TEMP 日志只保留在唯一临时目录，不把凭据、用户正文或大日志复制进仓库。
- [ ] 为每个 P0/P1 问题建立“修复前失败、修复后通过”的最小 fixture，并记录失败输出、修复提交和回归命令。
- [ ] 先运行 `node scripts/run-test-group.mjs --validate`，确认 canonical leaves 仍为当前 package 链；不要在 workflow 中另抄测试清单。

## Task 1：给 HTTP 路由和 JSON 边界加统一 fail-closed 入口

**Files:**

- Modify: `server.js:2269-2278`
- Modify: `server/router.js:189-201`
- Modify: `server/http-utils.js:15-42`
- Modify: `server/sessions.js:888-900`
- Test: `tests/server-security.cjs`、`tests/sessions.cjs`，新增畸形 Host、JSON `null`、数组和非对象请求

- [ ] 先写测试：畸形 Host 不得终止 HTTP 服务；请求返回固定 400/400 类错误或连接级拒绝，但第二个健康请求仍成功。
- [ ] 先写测试：`/api/sessions/delete`、`/api/sessions/archive`、`/api/sessions/switch` 对 `null`、数组、空对象和超限 body 返回 400/413，进程继续存活。
- [ ] 在 listener 层增加固定错误投影；不得把原始 URL、header、body 或 token 放进响应/日志。
- [ ] 将 `new URL` 的异常转换成固定的 bad request；保持静态资源和 `/api/health` 行为不变。
- [ ] 所有 JSON body handler 复用对象校验，禁止只在前端或单一路由判断。
- [ ] 运行 `node tests/server-security.cjs && node tests/sessions.cjs && node tests/body-integrity.cjs`。

## Task 2：收回所有会话和配置 writer 的 realpath containment

**Files:**

- Modify: `server/sessions.js:306-331, 662-813`
- Modify: `server/project-config.js:283-302, 384-470`
- Modify: `server/provider-auth-sdk.js:468-476`、`public/app.js:1166-1170`；按契约复核 `server/files.js:392, 463, 799, 875, 904, 968`
- Reuse: `lib/safe-path.js`
- Test: `tests/sessions.cjs`、`tests/session-search.cjs`、`tests/session-scoped-mutations.cjs`、`tests/project-config.cjs`、`tests/project-config-scope.cjs`、`tests/provider-auth.cjs`、`tests/files-terminal.cjs`、`tests/file-links-backend.cjs`

- [ ] 先写 fixture：sessions 根 junction、父目录 junction、`.pi-gui` junction、删除前父目录替换；断言外部 sentinel 保留。
- [ ] `candidateFiles()` 在列目录前确认根和候选目录 realpath 仍在受控 sessions root 内；无法确认时返回空/unknown 并记录安全诊断，不 fail-open。
- [ ] `projectMutationTarget()` 和最终 `removeTarget()` 在 writer 前重新确认 workspace、bucket、file 的 realpath containment 与对象身份；对象身份相同但 containment 不成立时拒绝。
- [ ] 普通删除在 `currentSessionId()` 等待返回后重新解析并复核目标；父目录、bucket 或 session root 发生替换时拒绝，不能继续使用旧词法路径。
- [ ] 对 legacy 删除 ID 强制使用安全 session ID；回收站文件名只能由服务器产生的安全 ID 组成，拒绝 native header 中不安全的值作为路径组件。
- [ ] 回收站目录本身必须是受控 data root 内的普通目录；每次 rename 前复核目的地 realpath、父目录身份和目录类型，junction/symlink/unknown 一律拒绝。
- [ ] 项目配置读、写、生成指令和清空指令统一通过受控目录解析；`.pi-gui` 必须是项目内普通目录，junction/symlink 或 realpath 越界时 fail-closed。
- [ ] 会话列表、切换、归档和删除共享同一 sessions-root containment predicate；读取候选、等待异步状态和最终 writer 之间不复用未经复核的绝对路径。
- [ ] 状态 sanitizer、SSE、bridge snapshot 和 renderer 统计禁止输出 `sessionFile` 绝对路径；保留受控 basename/占位符时要有明确契约和负向测试。Files 响应中的 `absolutePath` 需要对照 `docs/security.md`、文件授权与 external grant 契约逐 endpoint 处置：工作区普通 metadata/list/find 响应必须断言不回显宿主绝对路径；已明确授权的 external grant 场景必须断言只返回契约允许的 locator，grant 缺失、过期、workspace 不匹配和拒绝状态必须断言不泄漏原路径；若某 endpoint 必须保留绝对路径供本地受控操作使用，需在测试中明确标注“受授权内部字段”，并断言它不会进入 renderer、SSE、诊断或错误文本。
- [ ] 重启流程一并复核：`bridge_status.args`、restart session/path 参数和 bridge snapshot 不得把原始 `sessionFile` 绝对路径投影到 renderer/SSE；需要保留给服务端内部重启的字段必须只在内部调用链存在。新增负向测试覆盖正常状态、重启确认、重启失败、bridge 重连和迟到 SSE 五种顺序，断言外部响应、诊断和错误投影均不含 fixture 根路径。
- [ ] 搜索 `realpath` 失败与检查后路径替换的候选路径必须 fail-closed；用隔离故障注入确认搜索不会将 root 验证错误缓存为“允许”。
- [ ] 运行 `node tests/sessions.cjs && node tests/session-search.cjs && node tests/session-scoped-mutations.cjs && node tests/project-config.cjs && node tests/project-config-scope.cjs && node tests/provider-auth.cjs && node tests/files-terminal.cjs && node tests/file-links-backend.cjs`。

验收必须分别覆盖 F-03、F-14 和 F-15：项目 scoped 删除、普通删除 await 竞态、回收站 junction 都要断言外部 sentinel 保留、源文件状态可解释、接口返回固定拒绝错误；不能用一个静态路径测试替代三类 writer 场景。

## Task 3：修复 Git restore 的最终 writer 竞态

**Files:**

- Modify: `lib/git.js:applyRestore` 及其未跟踪文件 writer
- Reuse: `lib/safe-path.js`、现有 file identity helper
- Test: `tests/git.cjs`、新增 TEMP junction race fixture

- [ ] 先写失败测试：在删除前 hook 替换未跟踪文件父目录为外部 junction；断言 restore 拒绝且外部 sentinel 保留。
- [ ] 删除动作改为在最终 writer 阶段重新打开/复核父目录和目标对象身份；不能只复用较早解析的绝对路径。
- [ ] 对删除和恢复路径统一执行 lexical containment、realpath containment、lstat identity、普通文件检查；未知状态必须拒绝。
- [ ] 批量 restore 逐条使用相同最终 writer 守卫，任何不安全项都在写入前停止，不执行部分外部删除。
- [ ] 对 Git 子进程超时/输出超限后的 Promise 增加硬 settle 上限，并验证子进程后代持有 pipe、杀树失败和 PID identity mismatch 场景；不得把权限查询 unknown 当作已确认身份。
- [ ] 在 Git 超时终止前复核进程身份，优先使用已存在的安全终止能力；TEMP fixture 验证 PID 复用/身份不匹配时不终止替代进程。
- [ ] 运行 `node tests/git.cjs`，确认断言数没有下降；随后运行 security/faults 组中受影响套件。

## Task 4：统一 MCP secret contract

**Files:**

- Modify: `server/mcp-native.js:1237-1376`
- Reuse: `server/mcp-config.js:argsContainSecret`、URL/query 规则
- Test: `tests/mcp-native.cjs`、`tests/mcp-config.cjs`

- [ ] 先写失败测试：拒绝 URL userinfo、`token`/`secret`/`apiKey` query、`Authorization` 字面值、`--token sentinel`、`--token=sentinel`、敏感 flag 后继参数和常见 bearer 形态；确认 `runCli` 调用次数为 0。
- [ ] 把扫描逻辑放到共享纯函数，legacy add 和 config import/edit 共用一套字段/args/URL 判定；允许的 `${VAR}` 引用保持可用。
- [ ] `runMcpAction()` 对外部 stderr/stdout 只返回固定错误码和脱敏结构；不能依赖路径脱敏来处理 secret。
- [ ] 保留 `bearerTokenEnvVar` 只传变量名的现有能力，并补充成功和失败回归。
- [ ] 运行 `node tests/mcp-native.cjs && node tests/mcp-config.cjs`。

## Task 5：原子化项目和标题持久化

**Files:**

- Modify: `server/projects.js:96-97`
- Modify: `server/session-title-store.js:108-128, 220-230`
- Test: `tests/project-config.cjs` 或新增 `tests/persistence-faults.cjs`、`tests/session-title-store.cjs`

- [ ] 先写失败测试：项目清单临时写入后注入 `ENOSPC`，断言旧 JSON 字节不变、旧项目仍可读。
- [ ] 项目清单使用同目录 `wx` 临时文件、完整写入和 rename；清理失败不能覆盖旧文件错误。
- [ ] 先写失败测试：标题 corrupt 备份 rename 注入 `EIO`，断言原文件仍存在、没有覆盖、返回可识别的只读/损坏状态。
- [ ] `backup()` 只有在 rename 成功后才允许清除原件；备份失败时保留原件并让后续保存失败闭合，不静默降级为新空状态。
- [ ] 保留现有 0600、随机临时名和同目录原子替换语义。
- [ ] 运行 `node tests/session-title-store.cjs` 和新增故障套件；检查断言总数没有减少。

## Task 6：资源和容量预算

**Files:**

- Modify: `server/managed-processes.js`
- Modify: `electron/browser-agent-bridge.cjs`
- Review/modify: `electron/browser-live-stream.cjs`、`electron/browser-runtime-host.cjs`
- Modify: `lib/extract.js`、必要时复用 `public/file-preview/zip-policy.js` 的规则原语
- Modify: `lib/assets.js`
- Test: `tests/managed-processes.cjs`、`tests/process-budget.cjs`、`tests/browser-live-stream.cjs`、`tests/gui-browser-bridge.cjs`、`tests/gui-browser-stop.cjs`、attachments/office tests、SEA/packaged tests

- [ ] 准入拒绝不得留下不可回收的失败记录；先判断 `canStart()` 或用有界失败记录，再写持久状态。重复拒绝 700 次时响应必须保持低于 131,072 字节并能继续操作。
- [ ] `/state` permit 增加条数和总字节上限；过期清理与洪峰拒绝均有固定错误码，私有 token 语义不变。
- [ ] DOCX/ZIP 先验证 entry、ratio、总展开字节和文本节点预算，再解压/解析；上传链路和浏览器预览链路使用相同安全上限。
- [ ] SEA materialized 目录绑定 manifest digest 或版本目录；`.ok` 只有在完整 digest 校验成功后写入，旧版本不能复用新版本目录。
- [ ] Browser live-stream 为迟到 CDP stop 命令建立 subscription/generation 隔离，并给原生截图等待设置有界超时；测试旧命令迟到、重新订阅和 capture 永不返回。
- [ ] 运行 `node tests/managed-processes.cjs && node tests/process-budget.cjs && node tests/attachments.cjs && node tests/file-preview-office.cjs && node tests/file-preview-media-archive.cjs`，并完成打包专项后再声称产物通过。

## Task 7：建立正确的会话搜索性能基线

**Files:**

- Modify: `server/sessions.js`、`server/session-search.js`（只在设计通过后实现）
- Test: `tests/session-search.cjs`、新增 `tests/session-search-perf.cjs`
- Evidence: `docs/evidence/` 或唯一 TEMP benchmark 目录，不复制大日志

- [ ] 重写 fixture 为真实 v2/v3 活动分支：每条消息通过 `parentId` 连成链，覆盖首、中、尾命中、无命中、分叉和截断。
- [ ] 分别测摘要扫描、正文解析、服务端 HTTP、SSE/事件循环和前端输入防抖/渲染；不把 `scanned.bytes` 当作总 I/O。
- [ ] 覆盖 399、400、401、1,000 候选；记录冷 OS cache 与 warm cache 的区别，不复制同一轮结果制造样本数。
- [ ] 设计派生摘要索引：索引键绑定 session path identity、header session ID、workspace cwd、mtime/size 或内容 digest；归档、删除、重命名、追加、原地重写、项目切换都必须有失效规则。
- [ ] 先实现不改变结果集的增量摘要，再考虑倒排索引；索引损坏或不确定时回退到有界全扫描并显式标记 degraded。
- [ ] 性能目标使用同一结果语义和同一环境：分别报告 p50/p95/p99、最大事件循环阻塞、读取字节和端到端 UI 时间；没有证据就不写“100 倍”。

## Task 8：局部代码精简和架构复核

**Files:**

- Analyze: `server.js`、`public/runtime-conversation.js`、`server/mcp-market.js`、`public/planner.js`、`public/messages.js`、`public/git.js` 等超过 1,000 行文件
- Analyze: Electron preload、HTML entry、Worker、dynamic import、CLI extension、build scripts
- Test: 现有受影响套件和打包检查

- [ ] 先生成入口图：普通 import、HTML script/module、Worker、Electron preload、动态 import、子进程 runner、SEA/Electron asset manifest 分开登记。
- [ ] 对每个候选删除项给出“生产入口、测试入口、打包资源入口、运行时动态入口、覆盖率证据”；只有全部可证明无引用且无副作用才能删除。
- [ ] 优先合并重复的安全/解析规则和纯函数；不删除注释、测试、证据或仅为降低行数而机械拆文件。
- [ ] 任何职责拆分都保留现有 owner/generation、错误投影、unknown 和取消状态；每次局部重构后运行受影响定向套件。
- [ ] 最终报告代码行数、字节数、生产入口数量和测试断言变化；不能把“删除一半行数”作为单独验收指标。

## Task 9：关闭条件性进程与平台风险

**Files:**

- Review: `server/terminal-process.js`、`lib/git.js`、Windows Job Object 终止实现
- Test: `tests/terminal-job-object.cjs`、`tests/terminal-source-check.cjs`、`tests/git.cjs`、正常沙箱和打包专项

- [ ] 对 Terminal 进程首次身份捕获与 taskkill 之间的 PID reuse 窗口做身份注入复核；unknown/gone/mismatch 不得误杀替代进程。
- [ ] 分别记录 Windows x64、ARM64、Electron/SEA 与签名产物对 Job Object 的资格；未运行的平台保持待验证，不从源码测试推断产物通过。
- [ ] 关闭审计中的每条条件性风险，或保留可定位的证据缺口及其用户决策；缺证据不得标记通过。

## Task 10：完整验证、审查与交付门槛

- [ ] P0/P1 修复后运行对应定向测试和独立安全审查；Blocker 为 0。安全或数据完整性发现必须修复，或给出可复核的误报理由；其余 Important 只能由用户在知情后决定延期，不能据此声称安全验收通过。
- [ ] 运行本地完整 `npm test`，记录实际套件/断言/skip/退出码；若选择当前 PR CI 作为 canonical，记录精确 head、run、job 和 gate。
- [ ] 修改 `server/`、`public/` 或 `electron/` 后按 AGENTS 重建 `npm run build:app -- --rebuild` 或 `npm run build:exe`，并做打包现场检查。
- [ ] 正常沙箱、真实 Electron、真实 Pi/模型、跨 Windows 版本、ARM64 和签名产物分别列证据；不把 fixture 或 `--no-sandbox` 结果扩大解释。
- [ ] 只在用户另行授权后 commit、push、创建/更新 PR、merge 或 release；本计划本身不授予这些权限。

## 回滚与数据恢复

- 代码改动按“HTTP/path/security、MCP secret、persistence、resource budget、performance index”拆成可独立回退的提交。
- 原子写入保留旧文件，恢复时优先保留旧有效 JSON；标题 corrupt 原件不能在备份失败时删除。
- 新索引必须是可删除的派生缓存，删除索引不能删除 Pi session JSONL；索引损坏时回退扫描。
- 任何 writer 或恢复动作失败时保留 `unknown`/`recovery_required`，禁止把部分成功投影成完整成功。

## 完成定义

只有同时满足以下条件，才可称为“代码验收通过”：

1. F-01、F-03 等 Blocker 已关闭并有竞态回归；
2. 所有安全/数据完整性发现均已修复或有可复核误报理由；其余 Important 逐项解决或取得用户知情延期决定；
3. 完整 canonical 证明覆盖最终代码状态；
4. 打包、Electron、正常沙箱和需要的平台专项按影响范围完成；
5. 性能报告使用正确分支 fixture、端到端指标和独立样本；
6. 代码精简有入口图和行为回归证据，而不是按行数目标删减；
7. 条件性风险逐条关闭或明确标记待验证，且不被汇总为整体通过。

