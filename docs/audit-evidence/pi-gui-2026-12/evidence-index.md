# pi-GUI 审计证据索引（2026-12）

本文档是 P0 阶段的证据总索引。它把 [原始只读审计](../../pi-gui-readonly-engineering-audit-2026-12.md)（2026-12-09）的历史结论、当前 HEAD 的独立动态复现、canonical 测试链基线和性能基线绑定到准确的代码身份，供后续 P1–P7 各阶段逐项核销。

**重要语义**：本索引中的「复现」表示在当前代码上观察到了原审计描述的不安全行为，**不代表任何安全问题已修复，也不是安全验收**。P0 未修改任何产品代码。

## 1. 代码与基线身份

| 项目 | 值 |
| --- | --- |
| 原始审计 HEAD | `e4aaa456accf4e6fc77aa5b107511729e4668b92`（本地 main 的 merge commit，领先当时 origin/main 5 个本地归档提交） |
| 本次 P0 基线 / origin/main | `ba1fbf0f7f02c9f8bef48ad0bd4e3b8d3b5f79f7`（PR #138 合并提交） |
| 工作分支 | `audit/p0-engineering-baseline-2026-12`，独立 worktree |
| main CI（基线） | [run 48208469377](https://github.com/HYJ1817/pi-gui/actions/runs/48208469377)，push 事件、attempt 1、精确 headSha `ba1fbf0f`，8/8 job 成功；摘要存于 [baseline-ci.json](baseline-ci.json) 与 [baseline-ci-summary.json](baseline-ci-summary.json) |
| canonical 测试链 | `node scripts/run-test-group.mjs --validate` 退出 0；**436 leaves**（core 354 / ui 28 / security 28 / native 4 / faults 22），462 个唯一测试文件，4 个文件以不同 mode 合法重复登记；明细存于 [canonical-plan.json](canonical-plan.json) |
| CI 产物摘要 | planDigest `671b3696a710160addc5f954accb1b19564319b0b399fc91edcb8173d629cb27`；436 passed / 0 failed / 0 skipped / 0 unexecuted（按命令计数，非断言数） |
| 原始输入固化 | [input-digests.json](input-digests.json)：原审计与原整改计划的 SHA-256；修订前计划原文存档于 [original-remediation-plan.md](original-remediation-plan.md) |

原审计中引用的本地测试通过数（如 `tests/git.cjs` 161/161）属于**历史陈述**：原始运行日志未随审计归档，无法回追到逐断言证据。本索引只把以下三类当作当前证据：(a) 当前 HEAD 的源码核对；(b) 本次新建的确定性探针实测；(c) 精确 SHA 的 CI 记录。另外，原审计归档文件内约 40 处 `/C:/pi-GUI/...` 机器绝对路径链接是原文原貌保留，在仓库语境为死链；本索引第 4 节已用相对行号引用重新定位全部发现，P1 起统一使用仓库相对路径。

## 2. 审计 SHA 与当前 main 的差异分析

`git diff e4aaa456 ba1fbf0f` 全量统计为 962 个文件、326,984 行删除。逐项核对后确认：

- **产品、测试与工程基础设施零差异**：`server.js`、`server/`、`lib/`、`public/`、`electron/`、`extensions/`、`scripts/`、`tests/`、`package.json`、`package-lock.json`、`.github/` 在两个提交之间完全没有 diff。F-01 至 F-16 涉及的全部源码文件逐字节一致，原审计的行号定位在当前 HEAD 依然有效。
- 全部 962 个差异文件是本地 main 独有的归档/残留对象（`.t3-ref/`、`spike/`、`conpty.*.obj`、`tmp-*.log` 等），从未推送到远端，不属于产品运行时、测试或 CI 代码，也不在 canonical 链内。
- 因此原审计结论在源码层面仍然适用；但按任务要求，本阶段不据此豁免动态复核——16 项发现全部在当前 HEAD 上重新执行了独立探针（见第 4 节）。

## 3. 复现驱动与方法论

入口：`node tests/audit-p0/run.cjs --case F-01` 或 `--all --repeat 2`。使用说明见 [tests/audit-p0/README.md](../../../tests/audit-p0/README.md)。

关键设计：

- 每个案例在独立 fork 子进程执行；HTTP 崩溃案例再隔一层孙进程，探针父进程自带对照监听器证明崩溃范围限于目标进程。
- 每个子进程的 `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`PI_CODING_AGENT_DIR`/`PI_GUI_DATA` 全部替换为唯一 TEMP 目录；所有写入、所有「项目外」victim/sentinel 都在该唯一 TEMP 根内，绝不接触真实项目、会话、凭据或用户数据。
- TOCTOU 案例用确定性注入控制时机：F-01/F-03 在最终 writer（`fs.unlinkSync`/`fs.renameSync`）调用瞬间交换目录，F-14 用 deferred RPC `get_state` 闸门控制真实 await 窗口；不依赖 sleep 或概率竞态。
- 持久化案例注入确定性 `ENOSPC`（F-09）/`EIO`（F-10）；凭据案例使用虚构 sentinel 字符串；无任何网络、DNS、真实 Pi 或模型调用。
- 探针输出保留 before/after 字节数与 SHA-256、接口返回、注入计数；fixture 目录不递归删除以免跨越 junction。
- 退出码语义：0 = 指定缺陷全部被观察到（**不安全行为存在，并非安全通过**），2 = 存在待验证/未复现项，1 = 设施错误。驱动不进入 canonical 链，后续修复对应漏洞时必须改写为断言安全性质的正式回归并登记进 `package.json` 唯一测试链。

2026-12-10 实测（Node v24.22.1，Windows x64 10.0.26200）：`--all --repeat 2` 共 32 次运行，**32/32 reproduced，0 pending，0 facility error**，退出码 0。脱敏结果存于 [reproduction-results.json](reproduction-results.json)，含每次运行的 checks 数、快照散列与限制声明；原始带 TEMP 路径的证据保留在本机 TEMP，不入库。

## 4. F-01 至 F-16 证据矩阵

| # | 等级 | 一句话根因 | 当前证据 | 修复阶段 |
| --- | --- | --- | --- | --- |
| F-01 | Blocker | Git 撤销未跟踪文件在最终 writer 前不重新确认父目录身份 | **已复现**（9 checks×2） | P1 |
| F-02 | Blocker | 普通删除用未消毒 native header id 拼接回收站路径 | **已复现**（12×2） | P1 |
| F-03 | Blocker | scoped 删除 witness 不含最终 containment，writer 前 sessions 根可替换 | **已复现**（8×2） | P1 |
| F-04 | Important | 会话列表扫描跟随 bucket junction，无 realpath containment | **已复现**（8×2） | P1 |
| F-05 | Blocker | `.pi-gui` junction 把配置读写/生成/删除导向项目外 | **已复现**（13×2） | P1 |
| F-06 | Important | 畸形 Host 在鉴权前使 `new URL` 抛出，进程退出 | **已复现**（10×2） | P3 |
| F-07 | Important | JSON `null` body 直接访问 `.id`，进程退出 | **已复现**（10×2） | P3 |
| F-08 | Important | legacy MCP add 不扫描 URL userinfo/query 与敏感 args，凭据进 runner 与错误响应 | **已复现**（23×2） | P3 |
| F-09 | Blocker | 项目清单直接覆盖写，ENOSPC 损坏旧 JSON 后读取为空 | **已复现**（8×2） | P2 |
| F-10 | Blocker | 标题备份 rename 失败仍 unlink 唯一原件并继续覆盖 | **已复现**（8×2） | P2 |
| F-11 | Important | 准入拒绝先写失败记录，700 条即超扩展响应预算 | **已复现**（707×2） | P4 |
| F-12 | Important | DOCX 完整 inflate 后才 clamp，8,417 字节压缩包展开 8 MiB | **已复现**（10×2） | P4 |
| F-13 | Important | bridge permit 无硬上限，5,000 个未消费 permit 全部保留 | **已复现**（5009×2） | P4 |
| F-14 | Blocker | 普通删除在 `currentSessionId` await 窗口后用旧路径移动外部 victim | **已复现**（8×2） | P1 |
| F-15 | Blocker | 回收站目录本身可为 junction，目的地无 containment witness | **已复现**（6×2） | P1 |
| F-16 | Important | sanitizer 保留 `sessionFile` 绝对路径并经 SSE replay 到达前端 | **已复现**（12×2，范围受限，见下） | P3 |

8 个 Blocker（F-01/02/03/05/09/10/14/15）全部保持**未修复、未关闭**状态；P1+P2 完成前不得宣称任何一项关闭。

### 验收条件索引

逐项验收条件不在本索引重复展开，统一绑定到修订后整改计划的对应章节：F-01/02/03/04/05/14/15 的验收性质见计划 **P1** 节（最终 writer 窗口消除、源/目标独立 containment、父/根替换与重解析点分层、fail-closed、部分失败与错误投影、合法操作保持可用，以及逐项 canonical 回归）；F-09/10 见 **P2** 节（原子持久化、备份失败保留原件、中断可恢复）；F-06/07/08/16 见 **P3** 节（进程存活、秘密不回显、投影负向回归）；F-11/12/13 见 **P4** 节（有界资源、预算先于展开、permit 容量与释放）。核销任一 F 项必须同时满足：修复提交、探针转换后的正式 canonical 回归（修复前红/修复后绿）、独立安全审查，以及对应条件性风险的处置记录。

### 逐项细节

#### F-01 Git 撤销未跟踪文件的项目外删除窗口（Blocker）

- 位置：`lib/git.js` 共享 `applyRestore()`（约 651–663 行），未跟踪删除对先前解析的路径直接 `fs.unlinkSync`。
- 触发：用户确认删除后、最终 unlink 前，中间父目录被替换为指向项目外的 junction。
- 实测：真实 fixture Git 仓库（独立 config/object db）中，先验证无授权调用返回 `needsConfirm` 且源文件保留；授权调用在 `fs.unlinkSync` 入口瞬间把父目录换名为 junction，结果 `gitRestore` 返回 `ok / deleted-untracked`，**项目外 sentinel 被删除，原文件在换名后的 parked 目录中完好**（after.source 与 before.source 字节/散列一致，outside.exists=false）。9 checks×2 轮一致。
- 限制：注入点紧贴最终 writer，证明的是 writer 窗口存在性，不是自然竞态频率；批量恢复共享同一 helper 但本案例未单独执行批量入口。

#### F-02 普通 legacy 会话删除的回收站路径穿越（Blocker）

- 位置：`server/sessions.js` 约 771–774 行，普通路径仅用 `readId()` 检查非空/长度，`flagKey()` 直接拼接回收站目标名。
- 实测：native header `id` 为 `../../outside/p0-victim`（文件名本身无害）。scoped 路由**先行对照**：同一输入返回 400 `invalid_request`，证明 scoped 输入校验存在、两条路径可达性不同。普通删除返回 200/ok，**外部预置 sentinel 被会话字节替换（原 30 字节内容丢失），目标在回收站之外**，删除元数据记录穿越后的文件名。12 checks×2。
- 限制：恶意 id 只存在于合成 fixture header；普通与 scoped 已分别验证，不互相推断。

#### F-03 scoped 删除的最终 writer 竞态（Blocker）

- 位置：`server/sessions.js` `projectMutationTarget()`/`mutateProject()`/`removeTarget()`（约 662/683/771 行）。
- 实测：在 `fs.renameSync` 入口瞬间（即全部 scoped workspace/file/bucket witness 之后）把 sessions 根换名并替换为指向外部的 junction。scoped 删除返回 200/ok，**外部同名普通文件被移入回收站，授权会话在 parked 根中字节不变**。8 checks×2。
- 限制：现有 `tests/session-scoped-mutations.cjs` 回归已证明 scoped mutation 的 await 窗口后存在身份复核——但该回归注入的是换名+普通目录替换（非 junction），复核依据是 realpath+dev+ino+birthtime+size+mtime 完整身份元组。scoped 路径的弱点在**最终 writer 前不再确认 containment**，本案例精确对应这一性质；不声称自然竞态频率，亦不声称身份元组复核能防御最终 writer 之后的替换。

#### F-04 会话列表跟随外部 junction（Important）

- 位置：`server/sessions.js` `candidateFiles()` 约 306–331 行。
- 实测：bucket 为指向外部的 junction，外部 JSONL header 伪造当前项目 cwd；`GET /api/sessions` 返回 200 且列表中包含该外部会话的标题与消息计数，外部文件字节不变（只读越界消费）。8 checks×2。

#### F-05 项目配置 `.pi-gui` junction 重定向（Blocker）

- 位置：`server/project-config.js` 约 283–302（配置路径）、384（读）、445–470（指令同步）。
- 实测：`project/.pi-gui -> outside` junction。GET 读取到外部配置内容；PUT 修改外部 `config.json`（散列变化）并在外部创建 `instructions.generated.md`；清空指令删除外部生成文件。before/written/after 三段快照完整。13 checks×2。
- 限制：本案例走 classic 生产 handler 的读/写/生成/删除；Runtime scoped store 复用同一读写 helper，但其授权包装未在本案例单独执行，列为 P1 回归必测项。

#### F-06 畸形 Host 使后端退出（Important）

- 位置：`server/router.js` 约 190 行 `new URL(req.url, ...)`；listener 无异常边界。
- 实测：独立孙进程装配真实 `createRouter`，先验证 `/api/health` 200，再发送 `Host: [`；目标进程 `exitCode=1`、信号 null、请求 `ECONNRESET`，崩溃帧落在 `router.js`，**探针父进程的对照监听器仍 200** 证明隔离有效。鉴权前触发。10 checks×2。

#### F-07 JSON null 使会话删除崩溃（Important）

- 位置：`server/sessions.js` 约 897 行。
- 实测：真实 `createRouter+createSessions`、合法合成 Bearer token，POST `null` 到 `/api/sessions/delete`；目标 `exitCode=1`，崩溃帧在 `sessions.js`，对照监听器存活。10 checks×2。

#### F-08 MCP legacy add 凭据泄漏（Important）

- 位置：`server/mcp-native.js` `scanSecrets()`（约 1237 行）与 argv 组装（约 1347–1376 行）。
- 实测：4 种凭据形状（URL userinfo、URL query、`--token x`、`--key=x`）全部进入注入 runner 的 argv（`credentialArgvCount=4`），runner 返回含 sentinel 的 stderr 后，4 次错误响应**原文回显 sentinel**；对照组顶层 `token` 字段被正确拒绝（`secret-input-unsupported`）且不再调用 runner。23 checks×2。
- 限制：全部使用虚构 sentinel 与注入 runner，无真实 CLI/网络执行。

#### F-09 项目清单 ENOSPC 数据损坏（Blocker）

- 位置：`server/projects.js` 约 96–97 行直接覆盖写。
- 实测：注入写文件时先写入截断前缀再抛 `ENOSPC`；旧 JSON 散列变化、仅余 10 字节、不再合法，`read()` 返回空项目列表。8 checks×2。
- 限制：以截断写+异常建模部分 ENOSPC，未真实耗尽磁盘。

#### F-10 标题存储备份失败删除唯一原件（Blocker）

- 位置：`server/session-title-store.js` 约 115–119 行。
- 实测：损坏文件备份 rename 注入 `EIO`；原件被 `unlinkSync` 删除一次、`.corrupt-*` 备份数为 0，新文件仍写入成功且内存态可解析新标题。8 checks×2。

#### F-11 准入拒绝记录无限积累（Important）

- 位置：`server/managed-processes.js` 约 138–142 行先写记录后 `canStart()`。
- 实测：700 次拒绝全部产生 failed 记录（launches=0），状态 JSON **154,759 字节**，超过扩展 131,072 字节响应预算。707 checks×2（多数 checks 是逐次拒绝断言）。
- 注：字节数与原审计的 149,170 不同（键名/时序细节差异），同一超限性质在当前 HEAD 确认；原数字保留为历史值。

#### F-12 DOCX 解压预算晚于展开（Important）

- 位置：`lib/extract.js` 约 61–109 行。
- 实测：手工构造的合法 ZIP（自带 CRC）压缩包 8,417 字节（远低于 32 MiB 上传上限），`inflateRawSync` **未提供 `maxOutputLength`**，一次完整展开为 8,388,608 字节 XML，之后才被 clamp 到 120,000 字符；本轮 RSS 增量约 24.4 MiB（观察性采样，非验收阈值）。10 checks×2。
- 注：原审计的压缩包 8,353 字节/文本 8,388,683 字节是历史 fixture 的具体数值；当前 fixture 数值如上，同一性质成立。

#### F-13 bridge permit 无硬上限（Important，私有 token 条件）

- 位置：`electron/browser-agent-bridge.cjs` 约 62–73 行。
- 实测：真实生产 bridge HTTP（loopback、假 host agent）。未认证 `/state` 返回 403；持有效会话 token 连续 5,000 次 `/state` 全部 200，**5,000 个未消费 permit 全部保留在内存**且动作执行数为 0；`stop()` 清空。5009 checks×2。
- 限制：为在繁忙机器上避免过期误判，注入了 60 秒 `bodyTimeoutMs`（生产默认 5 秒）；因此这证明的是「无硬容量上限」性质，不是默认 5 秒窗口内的最大积累速率。非未认证远程入口。

#### F-14 普通删除 await 窗口移动外部文件（Blocker）

- 位置：`server/sessions.js` 约 756–793 行。
- 实测：deferred RPC `get_state` 闸门精确控制真实 await；窗口内把 bucket 换名并以 junction 指向外部。接口 200/ok，**外部 victim 被移入回收站并记录为原会话，原会话在 parked bucket 中字节不变**。8 checks×2，无 sleep、无 writer monkeypatch。

#### F-15 回收站目录 junction 重定向（Blocker）

- 位置：`server/sessions.js` 约 771–783 行。
- 实测：预置 `trash-sessions` 为指向数据根外部的 junction；普通删除 200/ok，会话字节写入数据根之外，删除元数据仍记录成功。无需竞态或恶意 id。6 checks×2。

#### F-16 状态投影暴露会话绝对路径（Important，范围受限）

- 位置：`server/provider-auth-sdk.js` 约 468–476 行 sanitizer；`public/app.js` 约 1166–1170 行消费。
- 实测：native 形状的合成 `get_state` 响应经过**生产 sanitizer 后保留绝对 `sessionFile`**（`apiKey` 被正确移除），再经真实本地 SSE replay 原样到达帧；`/api/status` 与 bridge snapshot 保留 `cwd`。12 checks×2。
- 限制（重要）：当前 `createRpcBridge.getState()` 在未启动状态下本身不产出 `sessionFile` 字段，故「HTTP status 直接泄漏 sessionFile」**未获端到端证明**；本案例证明的是 sanitizer+SSE 通道会原样透传该字段。无跨源文件读取证据，不定级为越权读写。完整 server.js/renderer/Pi 链路未启动。

## 5. 条件性风险（全部保持待验证）

| # | 风险 | 归属阶段 | 当前状态 |
| --- | --- | --- | --- |
| C-01 | `server/session-search.js` 约 159 行 realpath 失败 fail-open，可能继续读越界文件 | P1 | 待验证，触发频率未测定 |
| C-02 | Git restore 除 F-01 外的其他 TOCTOU 变体 | P1 | 待验证，未完成竞态注入 |
| C-03 | `lib/git.js` 约 131 行裸 PID kill tree，无 identity recheck | P4 | 待验证 |
| C-04 | Terminal identity→taskkill 非原子窗口；Job Object 跨平台/签名产物资格 | P4（设计/探针），P7（平台资格） | 待验证 |
| C-05 | Git 杀树失败时 Promise 无硬 settle 截止 | P4 | 待验证 |
| C-06 | Browser live stream 迟到 CDP 命令影响新订阅；原生截图无显式超时 | P4 | 待验证 |
| C-07 | SEA `materializeDir()` 固定 TEMP 与 `.ok` 未绑定 manifest digest | P4（探针），P7（真实 SEA 资格） | fake VM 历史证据存在；真实 SEA 未验证 |
| C-08 | 文件响应 `absolutePath` 与隐私契约不一致 | P3 | 无跨源越权证据；契约复核待做 |

以上均**不得**在后续阶段被默认关闭；核销需要可复核的复现或反证。

## 6. 性能基线

完整方法与数据见 [performance-baseline.md](performance-baseline.md) 与 [performance-results.json](performance-results.json)。要点：

- fixture 语义经已安装 `@earendil-works/pi-coding-agent` 1.8.0 源码只读核对：v2/v3 活动分支沿 parentId 链回溯、丢弃分支不参与扫描；上游文件 SHA-256 已记录。
- 每个会话精确 65,536 字节；摘要/正文读取量按 `fs.readSync` 实际返回字节计数，双层不重复计数。
- 1,000 会话：列表 201.670–241.079 ms（3 次），应用缓存冷搜索 521.146–562.394 ms，配对重复搜索 527.913–552.702 ms；摘要读取 65,536,000 字节，正文预算 48 MiB 只处理前 **768** 个正文（`truncated=true`），cold 总 JSONL 读取 115,867,648 字节。
- 401 会话是缓存边界：重复搜索 401 次正文全部 miss；399/400 重复搜索正文读取为 0。
- 首次回调延迟 1,000 会话时 276.754–289.832 ms；列表整段同步，前置摘要扫描在正文 yield 之前。
- 原审计「1,000 个候选重复重读 1,000 次」与本次实测 768 次存在口径差异；缺旧 runner，**历史数字不可认证为当前事实**，不计算加速比。
- P5 待测矩阵（冷/热启动、新建会话模型加载、供应商模型列表、模型切换、历史切换恢复、多会话交互、前端渲染、端到端 HTTP/SSE）已全部登记为**未测**，不设倍数目标。

## 7. 证据缺口

1. 原审计的本地测试原始日志未归档，历史断言数不可回溯；当前可依赖的是 CI 基线与本次探针。
2. F-16 缺完整 server.js + renderer + Pi 链路的端到端投影证据。
3. F-05 的 Runtime scoped 授权包装路径未单独执行。
4. C-01 至 C-08 全部待验证（见第 5 节）。
5. 竞态案例证明窗口存在性，不测量自然发生频率；POSIX symlink 与 Windows junction 的平台差异需在 P1 分层验证。
6. 性能基线未覆盖物理冷盘、HTTP/SSE transport、前端渲染与打包 E2E；样本量 48，不估计分位数。
7. junction 语义验证仅在 Windows x64 单平台执行。

## 8. 进入 P1 的条件

- 本索引、修订后整改计划与探针设施随 P0 交付并经人工验收。
- P1 设计必须先满足整改计划第 P1 节列出的全部安全性质（最终 writer 窗口、源/目标独立 containment、父/根替换、重解析点类型、fail-closed、部分失败与错误投影），**不得**以「增加一次 realpath/lstat/inode 检查」作为完成依据。
- 每个已复现案例在修复时转换为断言安全性质的 canonical 回归，保留修复前红/修复后绿证据。
- 8 个 Blocker 的核销以 P1+P2 合并后的逐项证明为准，P0 的复现不计入修复。

## 9. 修改范围确认

本阶段新增/修改仅限：`docs/pi-gui-readonly-engineering-audit-2026-12.md`（原文归档）、`docs/pi-gui-hardening-and-performance-plan-2026-12.md`（按任务修订）、`docs/audit-evidence/pi-gui-2026-12/`（证据）、`tests/audit-p0/`（隔离探针与 canonical 核对工具）。**零产品代码、零 canonical 登记、零 CI/package 变更**；`git diff origin/main` 的文件清单可在交付提交后复核。

---

## 10. P1 整改状态（追加，不改动以上 P0 历史内容）

P1「文件系统安全与会话操作边界整改」的完整验收材料见
[p1-filesystem-acceptance.md](p1-filesystem-acceptance.md)。要点：

- P0 的 7 项漏洞复现（F-01/F-02/F-03/F-04/F-05/F-14/F-15）已全部转换为断言安全性质的
  canonical 回归：`tests/p1-session-security.cjs`、`tests/p1-project-config-security.cjs`、
  `tests/p1-git-security.cjs`、`tests/secure-files.cjs` 已登记进 `package.json` 唯一测试链
  与 `scripts/test-group-plan.mjs` 分组；`tests/audit-p0/` 独立探针保留原状作为修复前证据，
  其 README 说明了已修复问题的探针解释口径。
- C-01：realpath/native 验证失败 fail-open **证实存在**（与 F-04 同根因）并已修复：
  验证失败 fail-closed，失败候选不缓存、不 fallback、不重读旧路径；stale 重试按对象身份
  （volume:fileId）过滤，替换对象即使字节相同也拒绝。
- C-02：经重新设计统一 writer 与逐项源码核对，restore 链中**未发现外部 Git writer**；
  tracked/index/pointer/final writer 变体全部纳入统一安全边界并有红/绿回归。
- **F-09/F-10 不在本阶段核销**，继续保留在 P2；原审计 8 个 Blocker 不因 P1 交付而全部关闭。
- POSIX/macOS/Linux、UNC/subst、非 NTFS、跨卷资格未验证或明确 fail-closed，不以 Windows
  结果替代其他平台资格。

## 11. P2 整改状态

[P2 持久化与数据完整性验收](p2-persistence-acceptance.md)记录 F-09、F-10 的前后证据、
故障矩阵、Windows 产物、独立复审和回滚步骤。完整 canonical 证明以本 PR 当前提交
对应的 CI 运行和 CI gate 为准。

## 12. P3 整改状态

[P3 服务稳定性与资源预算验收](p3-service-stability-acceptance.md)记录本次任务定义的
F-06、F-07、F-11、F-12、F-13，以及 Browser C-06、SEA C-07 的修复前后证据、
预算、独立复审和实际 Windows 产物。最终完整证明绑定该独立 PR 的 HEAD 与 CI gate。

## 13. P4 交付后的逐项证据

本节按 2026-12-11 任务定义记阶段。第 4 节保留 P0 当时的复现与初始排期。
P4 的变更、前后证据和 Files 调用链见 [P4 验收](p4-credential-privacy-acceptance.md)。
修复提交列为产品行为提交，验收资料同时记录后续强化与验证的累计范围。

| 发现 | 修复提交 | 验证证据 | 当前状态 |
| --- | --- | --- | --- |
| F-01 | `83242d5c`、`6c851e07` | [P1](p1-filesystem-acceptance.md) 的 Git 撤销、安全 writer 和 index 故障回归 | P1 已合并 |
| F-02 | `42d32a06` | [P1](p1-filesystem-acceptance.md) 的 native ID 校验与普通会话回收站回归 | P1 已合并 |
| F-03 | `42d32a06` | [P1](p1-filesystem-acceptance.md) 的 scoped 最终 writer、根替换回归 | P1 已合并 |
| F-04 | `42d32a06`、`f6022f58` | [P1](p1-filesystem-acceptance.md) 的列表和搜索 junction 边界 | P1 已合并 |
| F-05 | `c4e09812` | [P1](p1-filesystem-acceptance.md) 的 Classic/Runtime 配置目标验证 | P1 已合并 |
| F-06 | `137d5468` | [P3](p3-service-stability-acceptance.md) 的 HTTP 异常隔离与产物故障回归 | P3 已合并 |
| F-07 | `137d5468` | [P3](p3-service-stability-acceptance.md) 的 JSON 形状和会话删除回归 | P3 已合并 |
| F-08 | `666bd506` | [P4](p4-credential-privacy-acceptance.md) 的 CLI 零调用、错误投影与兼容性回归 | 定向和复审通过，最终 CI 与人工验收待定 |
| F-09 | `655261ad` | [P2](p2-persistence-acceptance.md) 的项目清单原子发布和故障恢复 | P2 已合并 |
| F-10 | `655261ad` | [P2](p2-persistence-acceptance.md) 的标题备份、替换和保留唯一原件 | P2 已合并 |
| F-11 | `137d5468` | [P3](p3-service-stability-acceptance.md) 的 700 次准入和历史预算回归 | P3 已合并 |
| F-12 | `137d5468` | [P3](p3-service-stability-acceptance.md) 的 DOCX 展开、解析及附件预算 | P3 已合并 |
| F-13 | `137d5468` | [P3](p3-service-stability-acceptance.md) 的 permit 容量、过期和 owner 回收 | P3 已合并 |
| F-14 | `42d32a06` | [P1](p1-filesystem-acceptance.md) 的 await 后源对象与身份复核 | P1 已合并 |
| F-15 | `42d32a06` | [P1](p1-filesystem-acceptance.md) 的回收站目的地独立 containment | P1 已合并 |
| F-16 | `666bd506` | [P4](p4-credential-privacy-acceptance.md) 的 Classic、Runtime、SSE、启动参数和错误回归 | 定向和复审通过，最终 CI 与人工验收待定 |

P1、P2、P3 分别经 [#140](https://github.com/HYJ1817/pi-gui/pull/140)、
[#141](https://github.com/HYJ1817/pi-gui/pull/141)、[#142](https://github.com/HYJ1817/pi-gui/pull/142)
合并。C-01/C-02 沿用 P1 记录的 Windows 证据和平台边界。C-06/C-07 沿用 P3
的 Browser 和 SEA 证据。C-08 已核对逐端点契约并完成定向回归，见 P4 验收。
C-03/C-04/C-05 中未完成的平台资格、身份窗口和故障证据保持待验证。
