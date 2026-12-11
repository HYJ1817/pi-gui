# P1 文件系统安全与会话操作边界验收材料

> 状态：**P1 读取架构调整已有本地定向、并发、性能与 Windows 产物证据；e9b86e2 canonical 的 Faults 首个 helper 启动仍超时，正在补足透明观测，尚未通过最终验收**。
> 用户已授权调整技术方案与性能验收口径；当前结论以文末“本轮读取架构调整”节为准，
> 此前各轮的失败、未解决状态及旧包数据保留为历史证据，不继承为新源码的通过证明。本文只记录已经实际验证的
> 事实；canonical 完整证明以当前 PR 精确 HEAD 的 CI 为准。不得把本文件解释为合并、发布
> 或 F-09/F-10 已关闭。

- 目标：关闭 P1 范围内 F-01、F-02、F-03、F-04、F-05、F-14、F-15，并处置 C-01/C-02。
- 明确不交付：P2 原子持久化、F-09/F-10 核销、P3/P4/P5/P6、POSIX/macOS/Linux 资格、合并或发布。
- 基线：`origin/main` = `c14356aefa8f0fa921620144dc28dc708aa0354a`；P0 提交
  `8ca7b5fbc7391f3922d516db0bd1cf22a057b39e` 已确认为其祖先。
- 分支：`fix/p1-filesystem-session-boundaries`。
- 最终 SHA：以本次推送的 PR head 为准；本文件所在提交 SHA 用
  `git log -1 --format=%H -- docs/audit-evidence/pi-gui-2026-12/p1-filesystem-acceptance.md` 解析。
- 当前整改 helper：**76,136 B**（LF），SHA-256
  `df6ecdd22ce8610ea758a9c86bd0c382bbf0c844a47ed31806fbce02ebebb7df`；
  任何后续修改都必须重跑受影响回归、重建产物并更新本文。

## 1. 统一文件操作安全设计

P1 没有建立第二套文件安全体系。`lib/safe-path.js` 继续承担 lexical containment；
实际写、删、移动统一进入 `lib/secure-files.js` / `server/secure-files-native.ps1`：

1. lexical containment 只证明输入路径形态合法，不证明物理位置。
2. physical containment 由固定本地 NTFS 卷锚点加已持有目录句柄的 relative open 建立；
   device、reparse、hardlink 和未知对象类型 fail closed。
3. root、父链、源文件与目的地文件分别持有 witness；任一项 unknown、mismatch、无法访问或
   解析失败都拒绝。
4. 最终 writer 在事务外完成 witness 解析和 leaf pin 流式哈希，进入 TxF 后以事务 old-view
   重新打开并复核对象身份、元数据和内容哈希；删除在事务内置 delete-pending，写入后 flush，
   提交后重新打开结果对象核对。
5. TxF 只提供隔离与 commit/rollback；它不是最终 writer 绑定证明。post-commit verification
   失败说明结果无法证明，不能假装从未提交，也不能阻断已持有 writable mapping 的同权限写者。

适用范围：当前只验证 Windows x64、固定本地 NTFS 卷。POSIX、非 NTFS、UNC/subst、跨卷
move/mutate 未验证或明确 fail-closed。Windows share denial 不能阻止同权限进程对空目录设置
reparse，因此最终写入前重新检查父链是必要检测，而不是预防。

## 2. 调用链

- `server/sessions.js`：列表与搜索采用纯读 witness。普通与项目 scoped 删除先在原 root、
  父链、leaf 身份下严格重读 header/cwd 并提升为 writer witness，await 后再次严格重读，
  不通过重新枚举扩张授权；workspace、DATA root 和 trash parent 分别绑定。删除通过对象绑定 move 到
  `<PI_GUI_DATA>/trash-sessions/<safeSessionId>.jsonl`。native header ID 只是数据，安全
  session ID grammar 才决定回收站 basename；元数据失败在 move 成功后报告为 incomplete deletion。
- `server/session-search.js` / `server/session-history.js`：列表、搜索和历史读取共享同一
  physical containment；read-window 可变状态仅以原 witness 有限补读；transport/root 失败
  不重读，未知项不缓存，历史消费同窗口 header 与正文的已验证字节。
- `server/project-config.js` / `server/rpc-bridge.js` / `server/session-runtime.js`：Classic 与
  Runtime scoped 项目配置分别验证读取、保存、`.pi-gui` 创建、generated instructions 更新与清空。
- `lib/git.js` / `lib/git-index.js`：Git restore 中外部 Git 只做有界 reader；tracked 工作区文件
  与 index 分两个有界 mutation 发布：工作区写入把原始 index 对象作为事务内 pinned check，
  stat 刷新在工作区对象重新捕获并与授权字节比对一致后执行，复核 index witness 与授权对象
  identity（`git_index_stale`）。untracked 删除经异步 `remove`。index 保留
  v2/v3/v4、SHA-1/SHA-256 与 REUC；missing parent 仅在证明 tracked restore 后受控创建。

### 本轮 B-01、Git 预算与两阶段结果

- **初始授权保持不变**：在恢复开始时保存 workspace、原有父链和目标 missing witness；
  `allowMissingParents` 只记录最长现存父链，不接纳后来出现的对象。`prepareRestoreParents()`
  将原有父链及缺失组件交给 native `ensureDir`，逐级 create-only。目录准备返回的父链必须
  与随后捕获的父链逐个 identity/name/type 相等，且目标仍须 missing。最终 writer 继续以
  missing witness 保持 create-only；原有文件保持最初目标对象身份。批次仅复用本批创建并
  返回的目录 witness，不缓存跨请求授权，不重新授权被替换的 workspace。
- **确定性回归**：覆盖父目录准备时出现同名文件、缺失父链被普通文件抢占、准备后父链或
  workspace 被替换、最终 writer 前出现同名文件、批量过程中出现后续目标，以及合法缺失
  父链/文件和共享父链恢复；拒绝时核对 replacement/sentinel 字节与 identity、原 index
  bytes。批量已成功条目不回滚，后续拒绝不得改动首项提交后的 index bytes。
- **红/绿证据**：`.p1-b01-red.log` 为 42/46，其中 missing leaf/普通父链重新授权及批量后续
  目标暴露实际安全红点；workspace replacement 原已安全拒绝，其旧错误码 oracle 过窄不算
  漏洞证据。修复后 `.p1-b01-green-lifecycle.log` 为 52/52；本轮补齐发布状态回归后
  `.p1-git-publication-green.log` 为 56/56、0 failed、exit 0，未删除原有场景。
- **原始文件与协议预算分别计算**：旧 6 MiB blob 编成 8 MiB Base64 后，JSON 开销使普通
  恢复返回 `secure_files_input_too_large`（`.p1-git-budget-red.log`）。当前 raw file/index
  各 8 MiB、单次 mutation 累计 raw 8 MiB、frame/Node transport 16 MiB，metadata 保留独立
  4 MiB 预算；并未移除容量限制。6/7/8 MiB 二进制恢复分别核对实际长度、SHA-256、每个字节、
  staged blob identity 和 clean status；8 MiB+1 返回 `git_blob_budget` 且源与 index 不变。
  EOL 转换后超过 raw 上限同样明确拒绝；index 超过读取预算返回 `git_index_budget`。
- **两阶段状态**：仍由工作区 mutation 和 index stat-refresh mutation 两次发布。拒绝结果
  保留原 API 错误字段，增加 `publication.worktree/index`（`not_started`、`committed`、
  `refused`、`unknown`）；工作区已确认提交但 index 未确认完成时标记 `partial:true`。
  helper 已发送 writer 后超时、异常退出、协议中断或提交后验证失败均保留
  `secure_files_commit_unknown`、`commitState:unknown` 与只读 `verification`，不得据此
  声称未提交、回滚已发布工作区或自动重放。批量 `skipped` 同样保留这些证据。
- **提交响应丢失回归**：真实 native 完成后在 stdio delivery 前断开 worktree/index/remove/
  batch 四场景，断言授权字节已实际提交、只读复核为 `matches_intended_state`、writer 不重放、
  index 仅在确认工作区提交后发布、进程退出后 `index.lock` 释放。新增断言修复前
  `.p1-git-publication-red.log` 为 51/56（5 failed），修复后 56/56；既有阶段间 index 替换
  回归另断言 `publication:{worktree:committed,index:refused}` 和 `partial:true`。

### Git 格式与能力边界复核

当前继续复用统一 secure-files 边界，Git 仅做有界 reader；未再建一套文件 writer。index
编解码是为了在同一原生最终 writer 边界下发布 index，而非扩大 Git 功能。

| 能力 | 已取得的具体证据 | 边界 |
| --- | --- | --- |
| index v2/v3/v4 | SHA-1 仓库逐版本 unstage，对拍真实 Git 并保留无关 staging/flags | 不推断所有扩展均已支持 |
| SHA-256 | 真实 SHA-256 仓库 + index v4，恢复字节与 clean status | 未验证 SHA-256 × v2/v3 全组合 |
| REUC | 真实 merge conflict/resolution，`ls-files --resolve-undo` 和 REUC bytes 保留 | 非缓存的用户状态必须保留 |
| linked worktree | 正常恢复，以及 `.git`/`gitdir`/`commondir` 最终 writer 前替换拒绝 | 需要 reciprocal backlink 与 commondir 证明；伪造 gitfile 不能授权外部 index |
| EOL | 11 项 attributes/core.autocrlf/core.eol 与真实 Git 字节对拍，另验 CRLF stat-refresh/删除恢复 | 不运行 external filter；`working-tree-encoding`、`ident` 受控 `git_checkout_conversion_unsupported` |
| split/sparse/未知扩展 | split index 实测拒绝且源/index 不变 | `git_index_extension_unsupported` / `git_sparse_index_unsupported`，不默默丢失必须扩展 |
| 原生发布资格 | 当前 Windows x64 固定本地 NTFS 的真实 TEMP fixture | TxF 创建/操作不可用时 `secure_files_replace_unsupported`，不回退旧路径 writer；POSIX、非 NTFS、UNC/subst 和跨卷资格未取得 |

此小节只核销本轮 Git/B-01 的实测范围；整体 canonical CI、正常沙箱 Electron、打包产物及
本轮独立功能/安全/性能复审由最终验收另记，不能沿用历史审查结论自动宣告完成。

## 3. F/C 项核销表

| 项 | P1 目标状态 | 当前证据状态 | 说明 |
| --- | --- | --- | --- |
| F-01 | 关闭 | 已复审关闭 | final writer parent/root/index replacement 正式回归全绿；复审确认关闭 |
| F-02 | 关闭 | 已复审关闭 | 恶意 native ID 与 Windows reserved basename 拒绝；合法历史会话兼容 |
| F-03 | 关闭 | 已复审关闭 | 普通/scoped final writer root/workspace replacement fail closed |
| F-04 | 修复 | 已复审关闭 | 外部 bucket junction 不列出、不搜索、不读取 |
| F-05 | 关闭 | 已复审关闭 | Classic 与 Runtime scoped 均验证 `.pi-gui` / instructions destination |
| F-14 | 关闭 | 已复审关闭 | 原授权内严格重读，await 后复核完整 writer witness；parent replacement / same-name replacement fail closed |
| F-15 | 关闭 | 已复审关闭 | DATA root 与 trash destination 独立 witness；不覆盖同名无关回收站文件 |
| C-01 | 处置 | 证实存在并已修复 | realpath/native 失败 fail-closed；失败候选不缓存、不 fallback |
| C-02 | 处置 | 已核验反证+修复 | Git restore tracked/index/pointer/final writer 变体纳入统一 writer；未发现外部 Git writer |
| F-09 | 不核销 | 保留 P2 | 本阶段未处理 |
| F-10 | 不核销 | 保留 P2 | 本阶段未处理 |

## 4. 修复前红 / 修复后绿证据

### 修复前红

- `.p1-sessions-final.log`：修复前普通删除红点，7m `delete_failed`、源保留、trash 为空，
  7q 因无 trash 文件崩溃。
- `.p1-git-baseline-red.log`：旧外部 writer 下 tracked parent junction 使外部 sentinel bytes/ino
  改变；untracked writer 注入未命中。
- `.p1-git-conversion-red.log`：旧 conversion 将真实 Git 应保持 6 bytes 的 mixed blob 错加成
  7 bytes。
- `.p1-trash-preparation-red.log`：DATA replacement 的修复前红。

### 前轮验证记录（不得作为本轮最终 helper 的证明）

| 套件 | 当前结果 | 日志 | 状态 |
| --- | ---: | --- | --- |
| `node tests/secure-files.cjs` | 37/37，0 failed，exit 0 | `.p1-secure-files-lifecycle2.log` | 已验证 |
| `node tests/p1-session-security.cjs` | 28/28，0 failed，exit 0 | `.p1-fix-session-security.log` | 已验证 |
| `node tests/p1-project-config-security.cjs` | 20/20，0 failed，exit 0 | `.p1-fix-project-security.log` | 已验证 |
| `node tests/p1-git-security.cjs` | 56/56，0 failed，exit 0 | `.p1-git-publication-green.log` | 本轮已验证 |
| `node tests/git.cjs` | 164/164，exit 0 | `.p1-git-publication-git.log` | 本轮已验证 |
| `node tests/sessions.cjs` | 105/105，0 failed，exit 0 | `.p1-fix-sessions.log` | 已验证 |
| `node tests/session-search.cjs` | 128/128，skipped=1，exit 0 | `.p1-fix-session-search.log` | 已验证；skip 为环境不能创建 symlink |
| `node tests/project-config.cjs` | 115/115，exit 0 | `.p1-fix-project-config.log` | 已验证 |
| `node tests/project-config-scope.cjs` | 14/14 cases，91 assertions，0 failed | `.p1-fix-project-scope.log` | 已验证 |
| `node tests/modules.cjs` | 129/129，exit 0 | `.p1-fix-modules.log` | 已验证 |
| `node tests/file-links-backend.cjs` | 24 checks passed，exit 0 | `.p1-fix-file-links.log` | 已验证 |
| `node tests/files-terminal.cjs` | 115 checks passed，exit 0 | `.p1-fix-files-terminal.log` | 已验证 |
| `node tests/session-runtime.cjs` | 14/14，exit 0 | `.p1-fix-session-runtime.log` | 已验证 |
| `node tests/runtime-history-search.cjs` | 43/43，exit 0 | `.p1-fix-runtime-history.log` | 已验证 |
| `node tests/session-scoped-mutations.cjs` | 70/70，582 assertions，0 failed，0 skipped，exit 0 | `.p1-fix2-scoped.log` | 已验证 |
| `node tests/ordinary-session-resolver.cjs` | 21/21，exit 0 | `.p1-fix-ordinary-resolver.log` | 已验证 |
| `node tests/ordinary-session-runtime.cjs` | 39/39，exit 0 | `.p1-fix-ordinary-runtime.log` | 已验证 |
| `node tests/session-actions.cjs` | 10/10，0 failed，0 skipped | `.p1-fix-session-actions.log` | 已验证 |
| `node tests/session-runtime-actions.cjs` | 17 tests，100 assertions，0 failed，0 skipped | `.p1-fix-runtime-actions.log` | 已验证 |
| `node scripts/run-test-group.mjs --validate` | 440 leaves；core 354 / ui 28 / security 28 / native 8 / faults 22 | 当前输出 | 已验证 |

### 审查修复轮证据

第一轮独立审查发现四项 Important/问题，全部修复后复审收敛：

1. **功能 F-I-01**：`core.autocrlf=true` 下 restore 后 `git status` 永久幻影脏。根因是 CRLF
   转换改变字节长度而 index stat 缓存未刷新。修复为两阶段发布：工作区写入提交后重新捕获对象、
   sha256 比对授权字节，再以捕获的 mtime/size 刷新 index stat；dev/ino/uid/gid 恒零、unstage
   entry 零 stat，均按真实 Git oracle 实测对齐。回归：`autocrlf true refreshes an LF-staged
   stat cache` 等用例，conversion matrix 11 项字节对拍。
2. **功能 F-I-02**：pi 活跃追加的会话在扫描窗口被静默丢弃。修复为 stale 身份过滤重试：同一
   volume:fileId 允许追加重读，替换对象即使字节相同也拒绝。回归：`active append…stale retry`。
3. **安全 S-I-01**：flags 损坏/不可读/DATA 根失效被当空集合。修复为缺失=合法空、损坏/不可读/
   根无效=unavailable；mutation fail-closed，列表/搜索显式降级并带 `flagsUnavailable` 诊断。
   回归：`corrupt flags are unavailable…`。
4. **安全 S-I-02**：>8MiB 无 contentHash 的 witness 缓存键可复原。修复为 hash-less 大文件不进
   parse cache，永远经授权对象重读。回归：`hash-less large sessions never use the parse cache`。
5. **复审追加发现（第二轮安全审查 I-01）**：两阶段设计中第一阶段 mutation 未真正 pin 原始
   index，index 在 writer 前被替换时工作区写仍提交。修复为第一阶段 checks 加入原始 index
   witness（局部数组，不进 `source.checks` 以免与第二阶段写入目标冲突）。新增
   `index replacement at the stat-refresh writer leaves an explainable partial publication`
   锁定阶段间窗口的可解释部分发布语义：授权的工作区发布成立、stat 刷新拒绝、替换对象不被
   覆盖、`git status` 内容干净。

审查修复轮的修复前红证据：`.p1-fix-git-security-final.log`（39/40，唯一失败为 index 替换
用例）；修复后绿：`.p1-fix2-git-security.log`（41/41）、`.p1-fix2-git.log`（164/164）。
`tests/session-scoped-mutations.cjs` 曾有 16 个失败，根因为 fixture 从未创建数据目录、严格
flags 语义下正确 fail-closed；fixture 按生产启动形状补建目录后 70/70，断言强度未变。

## 5. Windows 真实文件系统与产物验证

以下产物数字来自前轮 `F292BDF0…` helper，保留为历史记录；本轮必须重新 build/app/exe 并
核对最终 helper 字节；历史产物不能作为本轮交付。本轮重建与实际 SEA 提取证明见第 11 节末尾。

- 真实 Windows x64 NTFS fixture：已用于 native writer、junction、父目录替换、root replacement、
  final writer replacement、hardlink、real Git restore、linked worktree、REUC 与 EOL oracle。
- `npm run fixtures`：exit 0；docx/png/PDF fixture 均生成，LibreOffice PDF 453,303 bytes，
  中文段落命中 13/13。
- `npm run build:app -- --rebuild`：exit 0；`dist-app\Pi GUI-win32-x64` 整包 375.2 MB，
  入口 `Pi GUI.exe` 234.9 MB；`build\Pi GUI.exe` 141.2 MB（`.p1-fix2-build-app.log`）。
- helper 产物一致性：源码、`dist-app\Pi GUI-win32-x64\resources\app\secure-files\native.ps1` 与
  `build\electron-app\secure-files\native.ps1` 三处 SHA-256 均为
  `F292BDF0E5F4C433DC3513DEF010E3D4287554066E495C758FCDA52CA9E47A01`；`build/sea-config.json`
  asset_count=949，含 `secure-files/native.ps1`。
- bundle 新鲜度：`dist-app\...\resources\app\server.cjs` 与 `build\electron-app\server.cjs` 均含
  审查修复后的第一阶段 index pin（`checks.push` 位于首次 mutation 之前）与 `git_index_stale`
  复核逻辑，已用结构化探针逐字节核对打包产物中的实现片段。
- `npm run test:app`：27/27，exit 0（`.p1-fix2-test-app.log`）。
- `npm run test:exe`：57/57，exit 0（`.p1-fix2-test-exe.log`）。
- POSIX / macOS / Linux：未验证；CI 当前不提供这些平台资格。

## 6. 兼容性、限制与剩余风险

- 合法历史会话删除、归档/取消归档、列表、搜索、Runtime/Classic 身份语义、项目配置和 Git restore
  正常路径必须保持可用；最终以受影响套件实际计数为准。
- 大文件 move 支持流式哈希；mutate/write 的 raw 文件/累计 mutation 预算 8 MiB，Base64 与
  JSON 另受 16 MiB frame/Node transport 和 4 MiB metadata 预算约束。超过对应预算时
  `secure_files_budget` / `secure_files_input_too_large` fail closed；Git blob/index 分别返回
  `git_blob_budget` / `git_index_budget`，不能误当普通文件不存在。
- post-commit verification 不能阻断并发写者；它只检查结果是否仍符合已证明的对象。
- 同权限进程持有 writable mapping 的并发内容修改不在本机制已证明范围内。
- F-09/F-10 继续保留在 P2；不得宣称原审计 8 个 Blocker 已全部关闭。

## 7. 修改文件清单

**新增**：`lib/secure-files.js`、`server/secure-files-native.ps1`、`lib/git-index.js`、
`tests/secure-files.cjs`、`tests/p1-session-security.cjs`、`tests/p1-project-config-security.cjs`、
`tests/p1-git-security.cjs`、本文档。

**修改**：

- 产品：`server/sessions.js`、`server/session-search.js`、`server/session-history.js`、
  `server/project-config.js`、`server/rpc-bridge.js`、`server/session-runtime.js`、
  `lib/git.js`、`lib/safe-path.js`。
- 测试基建：`tests/sessions.cjs`、`tests/session-search.cjs`、`tests/session-scoped-mutations.cjs`、
  `tests/project-config.cjs`、`tests/project-config-scope.cjs`、`tests/git.cjs`、`tests/modules.cjs`、
  `tests/ordinary-session-resolver.cjs`、`tests/audit-p0/README.md`。
- 工程：`package.json`（canonical 链登记）、`scripts/test-group-plan.mjs`（native 分组）、
  `scripts/build-app.mjs`、`scripts/build-exe.mjs`（helper 资产打包）。
- 文档：`docs/security.md`、`docs/architecture.md`、`docs/testing.md`、
  `docs/audit-evidence/pi-gui-2026-12/evidence-index.md`。

`.p1-*.log` 过程日志与 `docs/superpowers/plans/` 工作计划不提交。

## 8. 独立审查

下列两轮属于前轮实现复审。本次 B-01/I-01/I-02/I-03 的增量复审另见后文，不能沿用通过结论。

按 REVIEW.md 由两个独立上下文代理完成两轮审查，参与实现的代理未计入：

- **功能复审**：第一轮有条件通过（F-I-01/F-I-02 修复方向正确，R-01 测试搭景失效须处置）；
  第二轮**通过**——pin 修复恢复原回归价值，无新增功能回归，F-I-01/F-I-02/S-I-01/S-I-02/R-01
  全部收敛。复审者独立重跑 `p1-git-security` 41/41、`secure-files` 37/37 并用真实 Git 在
  `os.tmpdir()` fixture 验证 autocrlf 四场景与 append/rename-swap 身份判据。
- **安全复审**：第一轮不通过（I-01 第一阶段未 pin index，dirty 文件丢失）→ 修复后第二轮
  **有条件通过**，Blocker 0 / Important 0 / Nit 1 / Pre-existing 1。复审者独立验证第一阶段
  pin 的事务内完整 witness 复核与 share-mode 共享冲突拒绝（`c0000043`），独立重跑
  `p1-git-security` 41/41、`git.cjs` 164/164、`p1-session-security` 28/28、
  `session-scoped-mutations` 70/70。唯一 Nit（security.md 单事务表述与两阶段段落矛盾）已在
  合并前修正并补齐 `rev-parse` reader 列表；Pre-existing P-01 平台资格限制维持记录。
- 阶段间窗口语义经两轮复审确认：可解释的部分发布，与真实 `git restore` 非原子失败形状一致，
  结果限于授权内容状态，不产生项目外或未授权内容写入；该语义需用户验收时知情确认。

## 9. 回滚方法

按提交回滚边界回退本 PR。产品数据无迁移；回收站中已存在文件不自动恢复，合法恢复仍按现有人工
语义处理。若需只回退 Git restore，可回退 `lib/git.js`、`lib/git-index.js` 与对应测试，但不得让
其他 writer 脱离统一边界。

本轮增量拆为 `6c851e07`（native/transport/Git 授权与预算）、`7daff5a3`（异步业务身份/
搜索/摘要及回归），后续含测试/诊断、固定系统模块导入及本次共享争用/刷新修复。
以 `git log --oneline 9481bb65..HEAD` 核对实际提交，完整撤销时从最新向最早逐项 revert
整个增量范围；只撤销本次时回退本次产品/回归提交及随后的登记/证据提交。
本次产品/回归为 `bbc17949b636c97f66eb2b259e05c332884fcb6e`；若只回退该批，先
`git revert <随后登记/证据提交>`，再 `git revert bbc17949b636c97f66eb2b259e05c332884fcb6e`，
以 `git log -2 --oneline` 确定精确提交。回到 `2f78c433` 会恢复已确认的刷新状态缺陷，
也仍含本文未关闭的读取干扰与性能 Important；它不是安全问题已解决的替代产物。
不得只回退 native 而保留依赖新异步 API 的业务提交。回到 `9481bb65` 会同时恢复本文已证明
的缺陷和性能回归，只能作为已知风险回滚，不能称为安全修复。既有 P1 前提交并未因此获准
重新用于产品 writer。回滚后重新 build 并核对随包 helper，数据无 schema 迁移，不自动
重放 unknown writer 或撤回已确认发布的工作区文件。

## 10. CI 状态

待 PR 精确 HEAD 推送后填写 run URL/ID、event、attempt、head SHA、job 结论与 gate。

## 11. 本轮增量问题与证据

### I-01：热路径及 CI 首因

失败 CI 为 [run 48536058905](https://github.com/HYJ1817/pi-gui/actions/runs/48536058905)，
head `9481bb65a83c6eee5be2c76e7d5801d7769d6a84`。已取得 Faults、Core、Native、Security、
gate 完整日志及 job 状态，保存在 `.p1-review-ci-*.log` 与 `.p1-review-ci-status.json`。
Faults 从第一个 Runtime guardian/RPC 启动超时追踪：Runtime locator 在共享 Node 中同步
解析 UUID，单次 GET 阻塞约 5748 ms，加上重复项目配置/helper 编译，使 bundled tool
启动超过 10 秒；后续 undefined 状态是前置失败的连带。Core 的 Classic 列表 ID 历史
HTML 继承，三次同步定位使 renderer scoped artifact 读取约 13.7 秒超时。

整改复用既有 session resolver、项目配置和 Runtime Registry，引入异步对等 API；同一
请求复用已经读取的配置 detail 和指令准备结果。原生 helper 仅短期复用编译基础设施，
每次请求重新建立 scope、授权、句柄和事务。未提高测试 timeout、删除断言、关闭测试组、
降低 gate，未 fallback 到未经验证的文件路径。

最终 helper 下真实产品链回归：`html-artifact-process` **9/9、0 skip、12.274 秒**，
首 Runtime guardian 场景 **3936 ms**；`html-artifact-branches` **17/17、385 assertions、
0 skip、38.514 秒**，原失败 Classic 列表 ID 场景 **308.7973 ms**。日志为
`.p1-html-artifact-process-final.log` 与 `.p1-html-artifact-branches-final.log`。

同环境三态 HTTP/RPC 实测记录在 `.p1-performance-http-three-states-final.json`（Runtime
samples）及 `.p1-performance-business-three-states-final.json`（全部 27 个业务 samples
语义断言通过）。每 cell 仅一次样本；cold 指 helper 退出、业务缓存空，未清 OS 文件缓存。
原 P1 与前 P1 都从指定提交导出到 TEMP；Runtime 使用真实 HTTP→Registry→fixture RPC
through-ready，Classic 使用列表 ID→生产 renderer→认证 HTML 读取并核对字节/hash。

| 操作（ms） | P1 前 c14356ae | 原 P1 9481bb65 | 整改中间态 |
| --- | ---: | ---: | ---: |
| Runtime 新建 through-ready | 1343 | 22881 | 2455 |
| Runtime 恢复 through-ready | 1206 | 27524 | 2245 |
| Classic A→B→A 三次切换 | 见原始 JSON | 5234 / 5591 / 5251 | 158 / 129 / 65 |
| 配置读取 cold / warm | 见原始 JSON | 约 2500–2700 | 904 / 3.9 |
| 指令同步 changed / unchanged | 见原始 JSON | 约 7600 / 4900 | 22.5 / 6.2 |
| Classic 历史读取 cold / warm | 见原始 JSON | 约 5800 | 856 / 16.4 |

Runtime 新建/恢复/list-ID 的 secure helper 启动数分别从 **21/26/30** 降为 **1/1/0**；
事件循环最大间隔分别从 **16079/21135/21261 ms** 降为 **39.4/35.3/39.4 ms**。
这些数据先于最后的读取序列化优化，不冒充最终源码性能。与 P1 前仍有 native 冷启动约
0.9 秒的额外成本；1000 会话的列表/搜索尚需最终复测与独立性能结论，不能仅凭较原 P1
变快就核销 I-01。

### I-02：读取、协议与内存预算

raw 单文件/单批 **8 MiB**，metadata **4 MiB**，含 Base64、JSON、witness 的完整 frame
及 Node 子进程响应上限 **16 MiB**。8 MiB raw 的 Base64 是 **11,184,812 bytes**，
仍另计 JSON envelope 和 metadata；不把两者视为同一预算。native 按实际已读取 bytes
累计 raw，最终按实际输出 UTF-8 字节扣除成功输出的 Base64 后核算 metadata。逐项失败
不扣除不存在的正文，不把传输失败当合法空文件，不污染后续缓存。

`secure-files` 读取优化阶段 **48/48**，覆盖 4/6/7/8 MiB 与 8 MiB+1 的实际返回 bytes、SHA-256、
offset、truncated、8 MiB 成功 batch、超量拒绝后恢复，以及 Unicode metadata、全字节值、
混合成功/失败行、partial/tail/零正文的完整对象 hash。日志
`.p1-secure-read-optimization-green.log`。`p1-session-budget` 另覆盖正文首中尾搜索、历史
展示与传输失败后的缓存一致性；Git 预算与最终 writer 见第 2 节。

性能 profile 确认 64×64 KiB readMany 的通用 Base64 序列化占 native RunLine 约 54%。
当前仅将 `Convert.ToBase64String` 自产字母表直接写入 JSON 字符串，路径、witness、失败
行仍用标准 serializer；没有用可与 metadata 碰撞的全局占位符替换。完整文件读取的 hash
复用同一 pinned handle 返回的 bytes，partial/tail/零正文仍计算完整文件 hash，全部在
Match 成功后才返回；不缓存或跨请求复用 witness。

### I-03：容量、故障与提交未知

transport 同时最多 **2** 个原生执行、等待 **32** 请求且 frame 总量 **32 MiB**；每请求
执行及排队各 **30 秒**，stdout **16 MiB**、stderr **64 KiB**。最终租约 idle **30 秒**、
life **120 秒**或 **1024** 请求后回收；连续 **3** 个基础设施故障触发 **1 秒**熔断，
没有无限自动重启。请求在入队时固化完整 version/id/frame，拒绝跨请求错 ID、迟到或重复
响应。sync 兼容调用也计活动执行上限；两个 idle 租约加一个 sync 最多三个存活进程，
执行上限仍为二，不限制业务会话/Runtime 并行数量。

读取超时安全失败；已发送 writer 超时/取消/EPIPE/退出/失联返回
`secure_files_commit_unknown`，待子进程退出后只读核验原授权端点，共用独立 **5 秒**
总期限，永不自动 replay。move 的 TxF copy+delete 目标对象不能误当源 file ID；无源
内容 hash 的大 move 仍保留 `bytes:unverified`。观察到 intended bytes 也不能证明提交
归属，`commitState` 维持 unknown。ensureDir 中途已创建目录同样不能谎报未发布。

JSON 生命周期阶段 transport **18/18**（`.p1-recovery-transport-green.log`）；排队对象预算 TOCTOU
回归红 **15/16**→绿 **16/16**；真实 move 丢 ack 红 **34/35**→绿 **35/35**；目录
部分创建红 **44/45**→绿 **45/45**。native 单 parse 加 pre-deserialize 结构限制：
container **32768**、token **262144**、depth **64**，包含标量数组，忽略字符串内转义
结构符；结构上限前返回 controlled code 并保留合法 correlation ID。结构回归红
**45/46**→绿 **47/47**，最后读取优化后 **48/48**。

独立容量实验发现旧 JSON 双 parse 使一个合法字节预算内的 125 万空对象请求达到
**652,689,408 bytes** 单 helper OS 峰值。结构限制后同攻击单 helper **144,494,592**、
双 helper 同时聚合观测 **441,626,624 bytes**（含 Node），全部拒绝、零写入、后续请求
恢复。合法 8 MiB raw+3.75 MB 字符串 metadata 双 helper 聚合观测 **672,002,048 bytes**；
near-container 合法双 helper 聚合 **713,052,160 bytes**。这是 `96D4D007…` 中间版本
的实测，采样间隔 5 ms，聚合峰为同一采样时刻而非各进程峰相加；最后读取优化版本待补。
没有把理论资源预算冒充 OS 硬内存配额。

### 本轮独立功能增量发现

首轮发现两个 Important：异步 `switchTo` 可把 A 的旧请求派发给 B RPC；Classic PUT
仅比 cwd，A→B→A 后会写入并重启新会话。原真实 TEMP 复现均红。修复复用已有 cwd、
workspace generation、provider session epoch、bridge run；配置在 body-await 前捕获，
跨 await、实际派发和 restart 前复核。

新独立上下文复审 **Blocker 0 / Important 0 / Nit 0 / Pre-existing 0**：两个原复现
exit 0，`sessions` **117/117**，配置安全 **29/29**；4 类 switch 拒绝且零 RPC，5 类
PUT 返回 409、零 restart、原 bytes/identity 不变。日志为
`.p1-independent-functional-{switch,config,sessions,project-security}-green.log`。本结论
仅覆盖业务身份修复，不代替最终 native 安全、性能、桌面和 CI 证明。

### raw-v1 读取与独立协议复审

64×64 KiB 的 TEMP 原型测量：文本 batch median **91.888→29.498 ms**，随机 batch
**83.968→28.375 ms**，16/16 逐字节/SHA 对拍；gzip 原型虽然减少文本 wire，却使文本
median **87.64→111.47 ms**、随机 **96.54→272.52 ms**，因此未采用 gzip。原型收益
仅用于选择方案，不代替生产全链资格。

产品协议显式协商 `responseFormat:raw-v1`，只支持非 writer read/readMany。JSON header
最多 4 MiB、raw 正文最多 8 MiB、两者加换行最多 16 MiB；成功行 offset/length 为连续
非负安全整数，bytesRead 相等，行数绑定原请求，长度总和严格等于 rawByteCount。
正文中 LF/CR/NUL 不参与分帧；完整校验之前不交付字节，同 chunk 多余字节先拒绝。
原生所有 Execute/Match/预算验证先于首字节输出，部分 stream 输出失败直接退出，
不向正文追加 JSON。同步 Run/普通 JSON 保留懒 Base64 编码，writer 协议及未知提交语义不变。

作者传输回归红 **19/34**（15 failed）→绿 **34/34**；其中原协议已有的 wrong-ID 拒绝
本来通过，不作为新增漏洞红点。`secure-files` **49/49**，包含真实 raw 4/6/7/8 MiB、
8 MiB+1 截断、8 MiB batch、1024 witnesses、hash、Unicode、partial/tail/零正文和后续恢复。

独立协议安全复审 **Blocker 0 / Important 0 / Nit 0 / Pre-existing 0**；独立 transport
**34/34**，另建 TEMP 恶意响应及中断探针 **25/25**，覆盖 rowcount、类型/数值/offset、
失败行占正文、writer 误协商、JSON 降级、非法 UTF-8、截断/多余字节、取消后迟到正文。
合法碎片化结果为 11 bytes，SHA-256
`cff07ddc6044d03cc785343cb3375a9819678b9a2ae08dcb3c8b2225cf072107`。
审查绑定 helper `F2A856FA…`、transport `A7606707…`、wrapper `ED32CBC5…`。

严格 JSON scanner 独立审查也已核销：旧 serializer 接受的单引号语法可绕过预扫描，
98,422-byte/32,770-container 非规范 frame 穿过解析，规范 JSON 则被结构预算拒绝。
修复后独立 native **49/49**，拒绝 alternate syntax，不声称生产 HTTP 可构造该 frame。

同 fixture 重新对照 pre-P1 与生产 raw-v1，**40/40 cells 语义通过**；1000×64 KiB：

| ms | pre-P1（本次同 fixture） | 原 P1（先前同环境） | raw-v1 当前 |
| --- | ---: | ---: | ---: |
| list cold | 317.749 | 19931.242 | 1597.521 |
| list warm | 302.191 | 19427.628 | 819.627 |
| full search cold | 688.714 | 30898.875 | 2120.375 |
| full search warm | 917.697 | 31173.699 | 1323.790 |
| hit search warm | 449.294 | 20455.374 | 996.158 |

原 P1 列来自先前三态测量，与本次 paired fixture 路径不同；未把两批数据混成严格同批
三态。当前 20 cells 的同步 helper 启动均为 0。**性能 Important 仍未关闭**，继续定位
剩余成本；不能因为比原 P1 快就核销 I-01。

raw-v1 容量复测 **6/6**：合法 8 MiB exact SHA 保留，非法结构受控拒绝并恢复。
合法单 helper OS peak **263,905,280 B**，双合法同采样 aggregate **680,300,544 B**，
near-container 双 helper 同采样 aggregate **722,468,864 B**（均含该采样中的 Node）。
这些是 5 ms 采样与 OS peak 的不同观测，不能解释为硬内存配额。

### scopes-v1：同消息 witness 元数据去重

1000 会话 list 的实测 JSON 中，重复 root/rootChain/parents 占 1,457,000 bytes。
当前仅在异步 read/readMany/list 协商 `witnessFormat:scopes-v1`；scope table 只属于当前
消息，按完整 metadata 值去重。native 展开原 expected witness 后继续执行原有
RootMatch/Resolve/Info/Bytes/Hash/Match，各行仍独立验证。writer、capture 与同步兼容路径
不协商，不缓存授权、不跨请求复用 scope、句柄或 witness。

wire 与逻辑展开后的 metadata 分别限制为 4 MiB；scope table 不重复计入逻辑预算。
request/frame、raw、结构容器/token/depth 限制保持原值。缺表、越界/负数/小数/string
index、完整 witness 与引用混用、冲突字段、writer 误协商均受控拒绝。单请求分批运输
预算改为既有 `LIMITS.batchRawBytes` 的 8 MiB，保留摘要单文件 4 MiB、搜索单文件 8 MiB、
48 MiB 总扫描量及原有命中/截断语义。

作者 transport 回归红 **34/41**（7 failed）→绿 **41/41**；native 最终 **50/50**。
native 第一次 49/50 是测试错误比较目录 lastWrite，已按原 MatchInfo 的 name/type/identity
判据纠正，不计入产品漏洞的修复前红证据。真实 native 新增回归核对 11 bytes/hash、独立
第二行 stale、非法索引、1024 引用展开超限及合法后续恢复。
日志 `.p1-scopes-transport-{red,green3}.log`、`.p1-scopes-native-green2.log`。

独立安全增量复审 **Blocker 0 / Important 0 / Nit 0**：仓库 transport **41/41**、TEMP
恶意协议探针 **32/32**、真实单 helper 探针 **26/26**。验证同 lease 第一 frame 合法、
第二 frame 无表拒绝、下一 lease 恢复；root 替换、独立行 stale、writer 误协商时目标与
sentinel bytes 不变。合法结果 11 bytes，SHA-256
`cff07ddc6044d03cc785343cb3375a9819678b9a2ae08dcb3c8b2225cf072107`。
另验证 2,200,000-byte 单 scope 不双计、1024 引用超限，以及 Node 1598-byte 合法 header
在 2048-byte 预算下成功、1768-byte wire 因逻辑展开超限拒绝。

独立证据目录为 `%TEMP%/pi-p1-scopes-independent-eee7b9d8ef354a09b4e2dc00ace622de/`；
`results.json` SHA-256 `354E4B946D42B4A68733DFE529F7EFC35FC7A5D3DF152DFA80FD095C103F1C03`，
`native-results.json` SHA-256 `7A39755D70F02FF2F818B274B55C797BEE96181513C20DC1399EB1E25A3E47DD`。
审查绑定 helper `15FC0621…`、transport `039934E2…`、wrapper `ED32CBC5…`。
该结论只覆盖协议增量，不替代最终性能、桌面、打包与 canonical 证明。

### 正常沙箱桌面暴露的同步会话扫描

source Electron 的隔离 TEMP 实际操作时间线发现：`/api/subagents/query` 中 Classic
display-source 在读取 live RPC 前先同步定位磁盘会话，`isCurrent` 又重复扫描。调用链为
`display-source classicSource/isCurrent → server.js classic.resolveSession → resolveByUuid
→ resolveManyByUuid → filesInRoot → captureSync/listSync → PowerShell`。该旁路查询阻塞
共享 Node 后端，使并发项目配置 GET 观察到 16,236 ms（事件循环间隔 16,218 ms）；不能
将其归为已经异步的项目配置 reader 自身同步。subagent 查询观察到 42,901 ms，分别含
16/24 次同步 PowerShell；fixture SDK worker 仅 51.7 ms，Runtime 实际派发后约 756 ms。

整改复用私有 RPC 的 live branch 证明；dormant 展示改用既有 async locator，跨 await
重新核对 workspace、owner、branch 与 native epoch。同步控制断言仍绑定原 owner，不把
展示定位结果提升为控制授权。相关 persisted parent/provider/comment/collab/edit/planner
已有异步边界同步迁移，保留 Runtime Registry、编辑事务及恢复身份核验。新增 subagent
红 **2/2 failed(sync_scan)** →绿 **23/23、484 assertions**；最终增量复审与完整正常沙箱
操作仍在进行，不能用此条定向回归冒充桌面验收。

### 异步业务身份最终增量复审

独立复审发现并关闭三项 Important，最终本范围 **Blocker 0 / Important 0 / Nit 0**：

- 编辑恢复的内部 `valid()` 已通过，但外层 await 恢复还有一个 microtask，旧请求可能
  暂停新会话。新增 9 项确定性时序回归红 **23/32**→绿 **32/32**；每个 await 返回和每项
  resource 清理前同步重验 scope/Runtime 占用。独立原 probe 只观察到切 B，没有暂停 B；
  独立套件 **32/32、0 skip、442.5802 ms**。
- Planner 的异步 locator 只比 cwd/generation，不能拒绝同项目 Classic 换代。新增原 4 项
  红 **125 pass / 4 fail**，修后另加最终 callback 变更，完整 **130/130**。sidebar 与 Planner
  复用 sessions 的 `captureSwitchScope()`，在实际 RPC 前同步检查原 epoch/bridgeRun/项目；
  独立 5 类变化 **5/5** 及两种完成顺序 **2/2**，旧请求零 RPC。最终 sessions **117/117**。
- Runtime Registry branch 期间 `isCurrent()` 按设计恒 false，production adapter locator
  因此使 clone/fork 返回未确认。固定入口 normal/branch 模式与原 owner，await 后验证相同
  模式/owner/disposed。真实 TEMP production adapter 红阶段 normal 成功、branch 返回 null；
  修后新增 9 项生命周期验证，完整 **23/23**。独立复审检查源码及作者红绿日志，未冒充独立运行。

### 编译租约回收边界与性能证据

旧 2 秒 idle / 128 请求导致正常短暂停顿和连续列表扫描反复付冷启动成本。最终仅复用
已加载代码：idle 30 秒、life 120 秒、1024 请求；idle timer 取剩余 life 的较小值，dispatch
再次拒绝到期 lease。busy 只完成当前一次，仍受 30 秒硬超时约束，之后退役。文件句柄、
operation、事务和 witness 仍按每请求创建并清理，取消/异常/关闭不等待 lease 到期。

canonical mock-clock 新增 5 项红 **1 pass / 4 fail**→完整 transport **46/46、0 skip、
3817.3216 ms**；覆盖普通暂停、1024 独立 witnesses、到期 timer、timer 延迟派发及 busy
跨 life。独立 TEMP 生命周期 **9/9**，另独立运行产品 transport **46/46**。

同 helper、同 1000×64 KiB fixture 的真实 A/B：2.1 秒暂停后，旧 lease **1374.383 ms /
新启动 1**，最终 lease **701.179 ms / 新启动 0**；连续第 10 次 list 跨旧 128 边界，旧
**1356.575 ms / 新启动 1**，最终 **581.225 ms / 新启动 0**。连续 **20/20** 语义 cells
均返回 1000 项且 capture 4/list 1/readMany 8，10 次总 helper starts 为 **2→1**（含首个
cold）。TEMP 夹具曾误将永久 close 当 reset，随后 cell 失败已保留且未计成功；修正为
独立副本后取得上述有效结果。证据 `%TEMP%/pi-gui-p1-independent-capacity-20261211/
scopes-15fc0621/lease-real-ab/lease-real-results.json`。

独立 profile 未支持删除 leaf Stat：list 1000 的 2040 次 Stat 合计仅 **10.805 ms**，
1012 次 NtCreateFile **123.207 ms**；read 128 的 Stat 约 **1.783–2.254 ms**。TEMP 去重
A/B 收益不稳定，未带入产品，不删除实时父链/叶对象安全验证来换取分数。

### 最终源码正常沙箱操作

最终 source Electron TEMP world `pi-visual-replies-cpdHoQ` **18/18、completed=true**，
8 张真实截图；新建、历史自动恢复、项目 A→B→A、HTML、配置读写、两个后台 Runtime、
existing 与 missing-parent Git restore、删除均通过。13 次真实 HTML 读取每次 **2560 B**
且 SHA-256 一致；配置 **218 B**、生成指令 **47 B**；删除 **4949 B** 与回收站 hash 一致。
15 个观察进程最终 **0 残留**，同步 PowerShell **0**、异步启动 **6**。最大事件循环间隔
**1189.4 ms** 来自环境 Node 探测，不能写成全部后端迟延已清零。完整记录在 TEMP
`pi-visual-replies-cpdHoQ/evidence/desktop-summary.json`；此结果不替代最终 packaged 操作。

Git security 最终 raw-v1 frame 观察器按 header 的 rawByteCount 跳过任意二进制正文后，
真实 before/after/disconnect 注入完整 **56/56**，日志 `.p1-closeout-git-security-final2.log`。
原 49/56 的七个失败来自观察器把二进制 LF 当 JSON 边界，已保留失败记录；未删断言或绕过 writer。
缓存刷新回归登记后的最终 group validate **445** canonical leaves：core **358** /
UI **28** / security **28** / native **9** / faults **22**；日志
`.p1-search-cache-refresh-group-validate.log`。
此为计划校验，不能当完整测试已执行。

### 摘要双批、空闲租约及搜索预取增量

摘要最多并发预读两批各 128 项、8 MiB 原始正文，按原候选顺序消费并解析，保留
相同 native UUID 的标题 reconcile 顺序。第二批提前失败转 settled record；stale
补读仍绑定原 root/leaf identity。正文两批外仍有 tail、stale 和字符串/解析对象，
未把 16 MiB 当作总内存上限。

`p1-summary-prefetch` 使用 257 个真实形状会话，旧实现仅派发一批的红阶段 `1 !== 2`，
修后 **4/4**；bootstrap 未匹配的早期 fixture 失败不计产品红。独立 TEMP 另 **3/3**，
验证首批、两批通信失败及 stale 后替代 identity 的精确保留行数、标题顺序与后续恢复。
本次完整 `sessions` 补验 **117/117、0 failed**，`.p1-sessions-prefetch-final.log`。

空闲 child、stdin/stdout/stderr 及 timer 仅在 idle 时 unref，dispatch、kill 前恢复 ref。
真实父子 Node 生命周期用例验证父自然退出、helper stdin EOF、busy timeout、writer
延迟真实 close 后才 unknown，以及显式 close 等清理完成。transport **47/47、0 skip、
5083.5755 ms**，`.p1-transport-final2.log`；独立实跑 **47/47、5108.0957 ms**。摘要与
生命周期的独立窄复审 **Blocker 0 / Important 0 / Nit 0**，不替代性能门槛。

搜索每请求首批按剩余结果额度（默认 30，扣除 Runtime 命中）预读，后续仍最多 128 项；
每项原 witness、最终 Match、8 MiB 批次和 48 MiB 请求预算不变。真实 native 红阶段
**7/10、892 assertions、3 failed**→绿 **10/10、464 assertions、10 个完整响应 SHA**。
断言数减少是少预读对象后，逐实际返回对象的 byte/hash 断言减少，未删除断言。
六个 leaf/parent/root 替换均拒绝，替代对象和外部 sentinel hash 不变。

搜索增量独立复审 **Blocker 0 / Important 0 / Nit 0**；独立实跑相同 **10/10、464**，
TEMP 另 **4/4、77 assertions**：六个文件 `[3,3,2,1,1 MiB,1024 B]` 按两批返回
`[8,388,608,2,098,176]` bytes，总扫描 **10,486,784 B**；冷/热响应 SHA 同为
`5b8b8e2f05420d0b066b4db334986b1bb5ab46aeb67600a3ab7168bc162b01dc`。
热批次逐对象验证且正文 0 B，`maxResults=2` 仅预取 6,291,456 B；热缓存替换仍拒绝。
该结论不核销下述既有性能 Important，也不涵盖后续新增差异。

### 最后性能对照与未核销项

双批与 lease/ref 版本的独立同 fixture 对照 **40/40 semantic measurement cells**，
各暖态三次交替观测，36 个暖态 cell 的 helper starts 均为 0：

| 会话数 | 操作 | P1 前 median ms | 当时整改 median ms |
| ---: | --- | ---: | ---: |
| 400 | list | 111.639 | 198.460 |
| 400 | full absent | 185.377 | 390.113 |
| 400 | hit | 151.101 | 264.986 |
| 1000 | list | 274.271 | 510.530 |
| 1000 | full absent | 640.754 | 926.812 |
| 1000 | hit | 407.590 | 644.429 |

1000 规模 list/full/hit 的事件循环 gap median 为 **276.955/352.419/407.629 →
34.364/108.456/153.406 ms**；完成延迟仍显著增加。400 cold list 为 **139.890→
1670.902 ms**，包含双 helper 首次启动编译，不以暖态 starts=0 掩盖冷成本。
证据 `%TEMP%/pi-gui-p1-independent-capacity-20261211/scopes-15fc0621/
paired-final-preparation/paired-final-results.json`。此表早于搜索首批调整。

搜索首批调整的另一同 fixture TEMP A/B：1000 hit 的 control **549.514→457.991 ms**，
对应 P1 前 **328.389 ms**；full **824.033→797.598 ms**。两批路径和观测不同，不能
跨表相减。当前 **I-PERF-01 Important 仍未解决**，不能因相比原 P1 改善就宣称通过。

同请求 summary query-consumer 原型未采用：虽然可减少搜索重复正文传输，旧 snapshot
不能等价于搜索阶段二次 native open/Match 的拒绝时序，且其 4/6/7/8 MiB 与 fault
资格未取得。没有将该原型、Stat 删除或跨请求授权缓存带入产品。

后续只读设计复核与 TEMP RA-only list A/B 没有带来可核销方案：30/30 语义 cells 中，
1000 项实际列表 median **451.738→403.092 ms**，收益不足关闭 Important；READ_DATA
deny 而 READ_ATTRIBUTES allow 的 ACL 下，RA 返回旧 list 会拒绝的 metadata，改变初次
授权语义，因此不采纳。保留 leaf handle 证明的 list+read 合并需要新的有界分页/多帧
契约；未实施。重复 serializer profile 仅约 5 ms，不能据此承诺消除数百 ms 差距。
完整记录在 TEMP `pi-gui-p1-independent-capacity-20261211/scopes-15fc0621/ra-list-proof/`。
依 REVIEW.md 第 4 节停止第三轮之后的自动协议试错，保留本项未通过，不表示用户批准延期。

### 搜索 proof 刷新后的缓存一致性

原 P1 HEAD 已存在 summary 后同一 leaf append/rewrite 但旧 parse cache 被返回的问题。
native 零正文 proof 的同 identity stale 重试会返回新 witness；缓存复用必须核对其完整
版本。版本变化时删除旧 cache，保留原 root 授权，以 proof witness 补读正文，cache key
绑定实际 read 返回的 witness。leaf/root/parent replacement 继续拒绝；保留 pre-P1 的
单文件 8 MiB 和总扫描 48 MiB 语义。

新增 canonical `p1-search-cache-refresh`：原 P1 **0/6、19 assertions、6 failed**，
pre-P1 对照 **2/2、18 assertions**，修后 **6/6、80 assertions、0 failed**。覆盖 append、
同尺寸恢复 mtime 的 rewrite、serial proof、leaf/root 替换、1024-byte 截断及后续请求
恢复，断言实际 bytes/hash 与完整响应 SHA。独立窄复审 **Blocker 0 / Important 0 / Nit 0**，
独立同套件 **6/6、80**；TEMP parent-before-fallback 与 proof 后再次 append 合计
**8/8、109 assertions**。7 个热缓存对象各增至 exact 8 MiB 的预算探针补读 **6 次、
50,331,648 bytes**，6 results、truncated=true、skipped=0，与同 inventory 的 serial
reader 完整响应 SHA 同为 `b7d71ba6075cd6bbb031795a9bb33bf9076eff50ff480f9aa2b22eeb9a381bea`。

冻结后的全搜索 **128/128，另有 1 skip**、P1 会话安全 **35/35**、Runtime history search
**43/43**；`npm run test:p1-closeout` 全部通过（transport **47/47**、摘要 **4/4**、搜索
预取 **10/10、464 assertions、10 response SHA**、缓存 **6/6、80**、大文件预算全通过）。
搜索源码 SHA-256 为 `DD2A458A041ED8F0D52B6FAC1F589116958A52A858479D5A7120CA0CB00B4E86`。
上述性能表早于本次缓存修复，没有将旧测量改标为最终 exact-source 性能矩阵。

### 最终 Windows 产物与正常沙箱

`npm run fixtures` 与 `npm run build:app -- --rebuild` 均 exit 0；Electron 整包 **375.2 MB**，
入口 **234.9 MB**，SEA **141.3 MB**。本轮未新增依赖。构建仍打印既有 preview 字体许可
review 提示，不构成发布许可。

独立只读产物核对 **8/8、exit 0**：source、`build/electron-app`、最终 Electron resources
及最终 `build/Pi GUI.exe` 实际 SEA asset 的 helper 均 **63,270 bytes**，逐字节相同，
SHA-256 `15fc0621862cc6267468f9846f8c3899f2257d224604882bf6f9b21a2002631c`。
核验从 PE32+ 资源表实际读取 `[10, NODE_SEA_BLOB, 0]`（EXE offset **94,040,162**、
**54,130,495 bytes**），解析 **949 assets** 到资源精确末尾；helper 正文 EXE offset
**147,111,830**，不是从 manifest 推断。backend 四处均 **4,590,281 bytes**，SHA-256
`648a40106293d090fdbf5d2e85a6131e47a40fee2db64e5df6e5715a5323e6e3`。
可复跑 Python 标准库解析器与 JSON 在 TEMP `pi-gui-p1-artifact-bytes-20261211/`。

最终正常沙箱 packaged Electron **19/19、completed=true、0 failed、0 skip**，TEMP world
`pi-visual-replies-BMTSq0`，8 张真实截图；新建、历史打开/恢复、A→B→A 与项目切换、历史
HTML、配置读写、两个后台 Runtime、删除、existing/missing-parent restore 均经真实控件、
HTTP/RPC/native writer。15 个观察进程最终 **0 残留**。使用完整实际包的 TEMP 副本，
**1045 个产品资源文件、57,511,971 bytes** 逐文件 SHA 一致；只修改 TEMP package 的 main
指向观察入口，wrapper 再 require 原 production main，不能称为无包装原始安装路径验收。
实际 app.isPackaged=true、sandbox/contextIsolation=true、nodeIntegration=false，未使用
no-sandbox。外部 Pi/SDK 为隔离离线 fixture，不代表真实模型或其他平台资格。

首个 packaged driver 把 TEMP package main 写成绝对路径，Electron 未加载观察器而超时，
0/1，不计产品失败或成功；改为 relative main 后在全新 TEMP world 完成上述 19/19。
原失败和清理记录保留，未改产品或 UI。

最终 app/exe 启动检查首轮分别 **26/27、56/57**：唯一失败是首个 HTTP status 的
piRunning=false，紧随原有等待窗口的私有 RPC ready 均通过。该同步判据的三态启动时间线
证实既有测试把 HTTP 可用误作 spawn 完成：

| child 时钟 ms | listen | 首次 status | spawn | 私有 ready |
| --- | ---: | ---: | ---: | ---: |
| P1 前 | 1411.041 | 1585.293，ready/true | 1395.853 | 首次已 ready |
| 原 P1 | 8175.097 | 14344.532，ready/true | 8156.858 | 首次已 ready |
| 当前 source | 369.307 | 556.449，starting/false | 1378.461 | 1544.161 |
| 当前 packaged | 146.854 | 505.878，starting/false | 1516.908 | 1682.712 |

原 P1 14 次同步 native，listen 后继续阻塞约 6.17 秒；当前两组 0 同步、2 异步。三版
server 本就并行 validate/start 与 listen，runtime-recovery.md 明确 starting 与 piRunning
独立，异步准备恢复了 HTTP 可响应性。仅移动“子进程已拉起”的实际状态断言到已有
40×50 ms ready polling 后，保留 27/57 条断言、原 timeout 与真实产品调用链。未改变
产品、伪造状态或把上述首轮写成通过。完整可复核 trace 在 TEMP
`pi-gui-startup-contract-6a58fa1661fb4a5bbf741ac3062bb320/accepted-trace.json`，
早期 fixture 转义错误与原版不足 5 秒采样的记录不计有效比较。
三个版本的真实 bridge/router/auth 在既有 browserLaunch.prepare promise 被持有时均
返回 200/starting/false，release 后私有 RPC ready/true，确定性契约 **18/18**。调整
检查时点后，最终 `npm run test:app` **27/27、exit 0**，`npm run test:exe` **57/57、
exit 0**；日志 `.p1-test-app-final2.log`、`.p1-test-exe-final2.log`。源码产品冻结后只变更
测试判据时点和文档，无需将同一产品字节重复打包。
该测试时点与 cold 等待脚本增量的独立窄复审 **Blocker 0 / Important 0 / Nit 0**；
核对上述实际日志与三版契约探针，没有扩大等待期限、减少断言或重标历史性能。

### 增量核销与未完成门槛

| 项 | 最终证据状态 |
| --- | --- |
| B-01 | 已修复、独立复审与 Windows 确定性红/绿取得；最终安全 56/56 |
| I-01 / I-PERF-01 | 同步业务阻塞/重复启动首因已修；性能 Important 仍未解决，未获延期批准 |
| I-READ-INTERFERENCE | 已确认未修复；native read/readMany/list 拒绝合法追加，握手 3/3 EBUSY，最终并行压力仍失败 |
| I-02 | 受控 raw/wire/metadata/批次预算与大历史/搜索/恢复字节回归通过 |
| I-03 | timeout/队列/背压/取消/崩溃/unknown writer 清理及独立故障回归通过 |
| 原 7 项 F、C-01/C-02 | 维持第 3 节已有逐项关闭证据，未新增安全退化结论 |
| 完整 canonical | 最终精确 head PR CI 待验证，本地未重复完整 npm test，遵从用户约定 |
| 平台与人工验收 | 仅本机 Windows x64 固定 NTFS；其他平台资格未取得，未授权合并/发布 |

此前批次必要定向实际结果（不同套件计数口径分别保留，不跨套件相加）：secure-files **50/50**、
Git security **56/56**、会话安全 **35/35**、配置安全 **29/29**、Git **164/164**、sessions
**117/117**、search **128/128 + 1 skip**、scoped mutations **70/70**、project-config
**116/116**、scope **14/14、91 assertions**、HTML process **9/9**、HTML branches
**17/17、385 assertions**、group validate **445 leaves**。Runtime **23/23**、编辑竞态
**32/32**、Planner **130/130**、subagent **23/23、484 assertions** 等受影响套件已补验。
skip 不计入通过分母；没有通过上述数字宣称 canonical 完整执行。

## 12. 结论

### 精确提交 CI 的新增失败证据

PR head `e7c26adf610ac3f46319f22af331d08da502e2c4` 的 run
[`48641735646`](https://github.com/HYJ1817/pi-gui/actions/runs/48641735646) 中，
Faults 在首个 `open-session` HTTP 请求 **10006.6615 ms** 超时；共 **3/9 passed、
6 failed、0 skip**，其后 owner/artifact/fixture 缺失均为连带错误。该运行的 UI、计划校验
和 Electron build/check 已成功。后续完整日志确认 Security 成功、Core 失败；Native 在新
提交替换该运行时取消，CI gate 失败，整个 run 为 cancelled。不能把先前本地 **9/9**
解释为 CI 根因已关闭，第 11 节的同步阻塞证据仅解释已复现的原 P1 调用链。

保持生产代码与测试不变的本地两次附加 trace 均 **9/9**（**12.416/13.276 s**）。
第二次首个 open-session HTTP **1679.054 ms**：四次异步 Git 约 **498 ms**，helper
启动/编译/首个 capture **1163.309 ms**，随后 read/capture **10.190/1.680 ms**；
未观察到 spawnSync/execSync/execFileSync 或超过 25 ms 的同步文件操作。HTTP 返回后才
启动 guardian，不能将本次 CI 超时归于 guardian 连接，也没有证据归为环境抖动。
完整 TEMP trace 在 `pi-gui-p1-ci-helper-trace-5f2dbe85b1bf408888d4eccc6d7bcfe3/`。

新增仅用于此进程测试的透明 preload，以最多 **256** 条 IPC 事件记录白名单原生 op、
root/leaf、helper/Git 启动、首个输出、close 后字节计数、HTTP 时序和事件循环 gap；
不记录路径、请求/原生身份、参数、正文或 stderr 内容。首个请求异常时输出一次有界诊断，
仍重新抛出原错误。保留原 **10000 ms** 请求 timeout、全部断言、环境白名单和真实
server→registry→guardian/RPC 链。fixture TEMP smoke **8/8** 验证转发、容量及去敏。
最终接入后原套件 **9/9、0 failed、0 skip、12.188 s**，日志
`.p1-ci-timeline-html-process-final.log`；计划校验仍 **445 leaves**。限定增量独立只读
复审 **Blocker 0 / Important 0 / Nit 0**。preload 增加有限计时/解析/IPC 开销，达到容量后
截断，不能据未记录操作推断其不存在。该增量只补充下一次 CI 的判因证据，不是产品修复，
不核销 CI 或性能门槛。没有产品字节变化，沿用已验证产物，不重建同一资源。

### 首次 helper 阻塞的进一步定位与 Core fixture 修正

head `9b652a0b293b9af27f36bc9605b141f919fddefc` 的 run
[`48644956023`](https://github.com/HYJ1817/pi-gui/actions/runs/48644956023) 再次在首个
open-session **10011.936 ms** 超时，Faults **3/9 passed、6 failed、0 skip**。实际
诊断显示 POST 在后端时钟 **377.340 ms** 进入，四次 Git 至 **578.633 ms** 完成；
secure-native 在 **588.294 ms** 启动，**597.100 ms** 发出 root capture。至请求超时
未有该 helper stdout/stderr，期间最大事件循环 gap **305.343 ms**，其他 Git 查询仍
可执行。阻塞现已收敛到首次 helper 启动至 capture 响应之间；还不能区分 PowerShell
初始化、源码读取、C# 编译、请求读取或 native 执行，不能直接认定为编译慢或 CI 抖动。

两个独立 TEMP 探针分别 **3/3、5/5** 完成，使用相同 Node **v24.22.1**、Windows
PowerShell 5.1、原 helper 的阶段插桩内容。覆盖继承环境、生产测试环境白名单、缺失/
预建假 AppData、LF/CRLF、合并/分次 stdin 写入和延迟 300 ms 的请求；首次结果约
**850–1092 ms**，未复现 runner 卡住。fixture 中新增固定阶段诊断以供下一次 CI 判因，
保留原 helper 字节 SHA-256 校验、原 native 实现、请求与安全检查；只有精确匹配的
bootstrap/helper 结构才插入标记，否则原命令继续执行并标记诊断不可用。该观察版本
不是未插桩 helper 的耗时证明，不改变失败判据或核销产品根因。

阶段诊断本地 HTML process **9/9、0 failed、0 skip、12.414 s**；透明性 smoke
**8/8**、真实阶段 smoke **31/31**、UTF-8/CRLF/结构及摘要不匹配矩阵 **18/18**。
20 次实际 capture 与一次 read 后精确封顶 **32 marker**；正文 **1044 B**、SHA-256
`cafbaa25c34c4647127891a2ec19b1542fd6a1870feffc1da2bebb0700c891c7` 与无 preload
一致。固定受控拒绝 stdout **163 B**、SHA-256
`59f689b05380f99f676c1f3dd993e6c8c0417c822f5aec29fcb6246e54445f22` 逐字节相同。
错误 stdin helper bytes 保持 **exit 2、零 stdout**，不会进入 digest-verified/编译；
未知 bootstrap、helper 结构或本地摘要不匹配均运行原命令，不做部分替换。
stderr 解析只接受 **96 ASCII bytes** 内的固定标记行，超长/非 ASCII 行丢弃后可恢复；
父级 IPC 仍最多 **256** 条。独立只读增量复审 **B0/I0/N0**，实际探针 **13/13**，
覆盖分片/CRLF、未知 stage、200 KB stderr、32/256 上限及真实 PowerShell 摘要拒绝。
专项结果保留在 TEMP `pi-native-stage-smoke-bc36908fe4554fedb636736bd0f3d572` 与
`pi-native-stage-matrix-00b7be56c202421ab5e19e12db7355b7`。上述独立结论仅限两项
测试增量，不扩大为整体 P1 通过。

本次提交前核对 run `48644956023`：**Native、UI、Electron build/check、计划校验
成功；Core、Faults 失败；Security 仍在运行，CI gate 尚无最终结果**。其中 Native
已完成，不再把前一 run 的取消状态沿用到该 run；尚未完成的检查不计作成功。

上一 run 的 Core 首个实际失败位于 `tests/stable-session-order.cjs`，并非先前的
HTML branches：原 fixture 只创建 session bucket，没有创建 runtime 声明的项目目录，
归档在约 **27 ms** 返回 `{ok:false,code:'stale_workspace'}`；之后两个归档列表断言
为连带失败。P1 前 **41/41**，当前原 fixture **38/41、3 failed**，TEMP 诊断确认
`cwdExists:false`。仅补建真实 TEMP 项目目录，原 **41 条 check**、真实受控 writer
与 timeout 全部保留，修后 **41/41**。未放宽缺失 workspace 的 fail-closed 拒绝；
相邻 scoped mutations **70/70、582 assertions、0 failed、0 skip**，含 workspace
removed/replaced 的拒绝。canonical validate 仍 **445 leaves**。日志
`.p1-core-stable-order-prep1.log`、`.p1-core-stable-order-red.log`、
`.p1-core-stable-order-diagnostic.log`、`.p1-core-stable-order-green.log`、
`.p1-core-stable-scoped-neighbor.log` 保留上述比较。此项只修正测试前置条件，产品字节不变。

### Add-Type 环境模块发现的确定性修复

head `929f5b5a3223aa30aefa06ed204b54ae05e7be77` 的 run
[`48648052462`](https://github.com/HYJ1817/pi-gui/actions/runs/48648052462) 仍在首个
Runtime POST **10005.5151 ms** 超时，Faults **3/9 passed、6 failed、0 skip**。
完整 Faults job 日志经 Actions job logs API 取得，保存在
`.p1-module-import-ci-faults-complete.log`。实际 helper 阶段为：启动 **597.599 ms**、
请求发送 **607.182 ms**、bootstrap **2696.932 ms**、script-read **2706.661 ms**、
digest-verified **2726.081 ms**、helper-enter **2736.858 ms**、compile-start
**2752.750 ms**；直到约 **30.5 s** 清理前没有 compile-end 或 stdout。最大 Node
event-loop gap **299.33 ms**，其他 Git timer 继续执行，guardian 尚未启动。
因此该次停滞位于第一条 `Add-Type` 调用内，涵盖命令发现、模块加载、程序集解析及
CodeDOM/csc，不能把全部区间直接称为实际 C# CPU 编译时间。

独立 TEMP 对照使用同一真实 helper C#、Windows PowerShell 5.1 与隔离 HOME：普通环境
unqualified Add-Type 总 **947.808 ms**、该阶段 **426.629 ms**；前置 4000 个无关
manifest（每个导出 256 名称，fixture 共 **8000 文件 / 23,721,620 B**）后为
**3756.637 / 3221.130 ms**。相同污染目录下，复用仓库 guardian 的固定 `$PSHOME`
Utility manifest 导入为总 **708.404 ms**、import **52.806 ms**、compile
**173.095 ms**。这是单轮受控对照，未据此认定 runner 的具体模块或全部 CI 超时根因。
另一个独立探针实际观察到 csc 启动和临时编译文件清理，stdin 开放/关闭分别正常完成，
没有采纳“lease stdin 必须关闭”的无证据改动。TEMP 对照证据位于
`pi-native-module-stress-a8d78d0ab64d46269012b726a81f4d8d/results.json`，SHA-256
`11f66ba6ebbb8f1984e181f5bd319dd7a44de25d34f41312fd262ae565204224`。

最小产品修复仅在 helper 编译前固定导入系统
`$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1`，
与 `extensions/pi-gui-process/runner-win.ps1` 已有模式一致；不增加新原生实现。
从 Add-Type 到 EOF 的 C# 与请求循环按换行归一逐字不变，SHA-256
`19de3749018289c66091e8511f7bce199be14324b7ebeab314ea72aa489ccd28`。
原生身份、目录句柄、TxF、最终 writer 和协议预算不变，导入失败仍受控停止。

新 `tests/p1-native-module-resolution.cjs` 对 async/sync 各启动隔离 Node 子进程，
在 TEMP PSModulePath 放入导出 Add-Type 的任意名称模块及同名 Utility 模块。修前
**0/2、2 failed、exit 1**，两条真实入口均产生环境模块导入标记；修后
**2/2、0 failed、exit 0**，标记均不存在。每种模式真实读取 **34 B**、
`truncated=false`，逐字节和 SHA-256
`5808ed4e784c71bfcd257389d6f0234144fa6e7ba683875de2adf1235c40d75e` 一致；
stale identity 和 missing→同名文件 create-only 写入均 `secure_files_stale`，
原始/sentinel 字节与 hash 不变，拒绝后下一次读取恢复。无耗时阈值或 parent env 修改；
worker 输出限 **64 KiB**、总执行限 **45 s**，finally 关闭真实 helper。
红/绿日志为 `.p1-native-module-resolution-{red,green}.log`。独立审查另在 TEMP
内存读取时撤掉该 import，原样 **0/2**，当前代码 **2/2**，没有改动仓库隐藏红证据。

新导入的固定 `module-import-start/end` 继续使用原有诊断白名单与容量。
真实 stage smoke **33/33**、CRLF/UTF-8/结构与 digest 不匹配矩阵 **18/18**；
原始摘要校验在插桩之前，未知结构原样执行，**32 marker / 256 IPC events** 上限保留。
实际正文 **1044 B** 与原 SHA 相同，固定拒绝 stdout **163 B** 逐字节相同；
错误 helper bytes 保持 exit 2/零 stdout。证据在 TEMP
`pi-native-module-stage-27e1b6aa5334424facd1b7eaf52c0cb7` 与
`pi-native-module-stage-matrix-1a5373fe96de4b32a6d1013551d8d739`。

本增量定向：secure-files **50/50**、Git security **56/56**、HTML process
**9/9、12.382 s**、HTML branches **17/17、385 assertions、9.169 s**，均 exit 0、
0 failed、0 skip；ci-test-plan 与 validate **446 canonical leaves**，分组为
Core **358** / UI **28** / Security **28** / Native **10** / Faults **22**。
新增一项 Native leaf，既有断言、timeout 与 CI gate 保留。
独立功能复审、独立安全/故障复审各为 **B0/I0/N0**，仅限该导入/回归/诊断/登记增量，
不扩张为整体 P1 或 runner 根因已关闭。

helper 字节变化后重新执行 fixtures、`build:app -- --rebuild`、`test:app`、`test:exe`，
实际 **exit 0、27/27、57/57**；真实 PE/SEA 字节核对 **8/8**。
source/stage/dist/实际 EXE 的 helper 均 **63,523 B**、SHA-256
`0e4b7442d44970a8ac4a0ebed9c0d8b7415c4198aa51629dd0dddaecf83bd4de`；
解析 **949 assets** 到 **54,130,748 B** SEA 资源精确末尾，helper EXE offset
**147,111,830**。证据在 TEMP
`pi-gui-p1-module-import-artifact-bytes-a18d84fb371a4d87a0af4be8896e97b5/`。
历史 63,270 B helper 的验收保持历史含义，不用旧 hash 证明本次产品。

新产物正常沙箱 Electron 操作 **19/19、0 failed、0 skip、exit 0**，使用全新 TEMP
`pi-visual-replies-Y95ggL`，`evidence/desktop-results.json` 和 **8 张新截图**记录
新建、打开历史 HTML、A→B→A/项目切换、配置保存重读、两个后台 Runtime owner 隔离、
删除与 Git 已有/缺父目录恢复。当前 dist 的 **1045 文件 / 57,512,224 B** 与 TEMP
复制树逐文件 SHA 相同；观察 **15** 个真实进程，退出后 **0** 残留。原样复用既有
harness，只在 TEMP package 中由观察 wrapper require 生产 main；离线 Pi/SDK fixture，
不是原始安装入口或真实模型资格。未把旧包副本的桌面结果转记为本轮通过。

旧 run `48648052462` 的最终完整日志已取得，保存为
`.p1-ci-48648052462-complete.log`（**4,569,752 B**）。计划校验、Electron、UI、
Native、Security **成功**，Faults **失败**；Core 在新提交推送后 **取消**，CI gate
**失败**，run 总结为 **cancelled**。Native 实际完成 **9 leaves**、Security
**28 leaves**；Core 为 **267 passed、0 failed、1 cancelled、90 unexecuted**，
不能把尚未运行的命令计入通过。gate 汇总为 **332 passed、1 failed、1 cancelled、
111 unexecuted**。

该 run 的 Core 第 **213/358** 项 `tests/stable-session-order.cjs` 实际 **41 passed、
0 failed**，归档/取消归档及顺序断言均通过（完整日志 **12092–12135** 行），确认
上述 TEMP 前置条件修正已在 CI 生效；不据此宣称整个 Core 通过。固定系统模块导入
及新增回归已推送至 `2f78c4337d51c4a06abde9ce482eed6069c250be`，其 CI 结果见下节。
最终源码容量与业务矩阵见下文，I-PERF-01 仍不核销。

### 固定系统模块入口后的完整 CI 记录

[run 48652891256](https://github.com/HYJ1817/pi-gui/actions/runs/48652891256) 对应
PR head `2f78c4337d51c4a06abde9ce482eed6069c250be`，完整日志中的合并测试 SHA 为
`5cc7403d28c99d3459bee3c9b255e71d7537f5ac`。完整日志保存为
`.p1-ci-48652891256-complete.log`，SHA-256
`032b0dda91ce4c989aa3f86ab31fe692d67040c76cdd700868833bc92ce18136`。
所有 job 已结束，run 为 **failure**，不再沿用此前尚未取得日志的状态。
GitHub Git commit API 已核对该测试提交的两个 parent 分别为 P1 前基线
`c14356aefa8f0fa921620144dc28dc708aa0354a` 和本次 head `2f78c433`，tree 为
`8bb49e40605ebd13f30a341403999336f6d1e14c`；未把 merge SHA 误写成 PR head。

| Job | 实际结果 |
| --- | --- |
| Validate complete test plan | success |
| Electron build check | success |
| Tests (ui) | success，28/28 leaves |
| Tests (native) | success，10/10 leaves |
| Tests (faults) | success，22/22 leaves |
| Tests (security) | success，28/28 leaves |
| Tests (core) | failure，79 passed / 1 failed / 278 unexecuted |
| CI gate | failure |

gate 的实际总量为 **167 passed / 1 failed / 278 unexecuted**，没有取消或跳过的 leaf。

原首个超时入口 `node tests/html-artifact-process.cjs` 本次 **9/9、0 failed、0 skipped**，
整条命令 **12.160 s**，两条实际 Runtime guardian/RPC 启动场景 **5817.0463 ms**；
历史 HTML 继承、私有发布与 owner 隔离等原断言均执行。Core 的
`node --test tests/html-artifact-branches.cjs` 本次 **8.946 s**完成。固定系统模块入口后，
同一真实 HTTP/RPC 调用链已越过原 Add-Type 停滞并通过；runner 内原停滞的具体
模块发现内容没有被日志采集，不能扩大为已经证明某一第三方模块或纯 C# 编译故障。

本次 Core 首个失败变为第 **80/358** 项 `tests/parallel-runtime-integration.cjs:194`。
日志唯一的对象差异是第十个会话在较早 `owners` 快照中的 `sessionId:null`，随后为
已经绑定的 native UUID；`runtimeId` 和 `runtimeGeneration` 没有报告变化。
Registry 的 `bridge_status:ready` 与后续异步 `refreshSession()` 的文件身份绑定本来
就是两个时刻，产品 renderer 明确处理 ready 且尚未绑定的状态。原 fixture 只等待
`lifecycle==='ready'` 就保存 owner，未等待 sessionId；P1 异步 locator 扩大了这一
采样窗口。后续使用 production adapter 的 `assertToolGuardReady()` 等待文件身份绑定，
保留所有身份断言并新增非空 sessionId 断言，没有修改产品 ready 契约或增加 timeout。
这项采样修正之后实际压力测试又暴露共享争用的产品问题，修复与红绿证据见末节；
不能只凭修正采样就将整个并行调用链写为已通过。

### 最终源码性能测量的证据口径

`2f78c433` 的容量与业务基准按现有脚本顺序复测，测量之间不并发启动其他
helper。独立只读方法审查 **B0/I0/N0**；该结论不核销既有性能 Important，也不代表
尚未完成的测量通过。容量为三态各 20 个 cell、共 **60 个单样本观测**，业务基准
实际为三态各 **9 个业务 + 4 个 Runtime sample**，共 **39 个单样本观测**。原 P1
有意保存语义失败而不提前停止，不能凭进程 exit 0 或三份 results 宣称全部语义通过。

容量三态共用同一 TEMP fixture；API `scanned.bytes` 是逻辑扫描预算，
`scanned.sessions` 是候选数，均不是操作系统或 native 的实际读取量。1000 个
64 KiB 文件的 absent 查询受 **48 MiB** 限制，只容纳 **768** 个完整正文，仍报告
1000 个候选及 `truncated=true`。warm 是连续重复调用，受 **400 项**解析缓存限制，
不等同于全部缓存命中。cold 为新 worker 或超过 **31 秒**闲置后的 helper 退休；
OS 文件缓存没有清除。

hotpath 的外层 world/business-world 路径在三态间复用，但 Classic branches fixture
另建随机 TEMP 及 native UUID，只能称同构 fixture；fixture 代码和 node_modules 均
复用当前仓库。列表 ID 的 Runtime history 样本包含 through-ready 后的 close，
不能标为纯打开耗时；ready 有 **25 ms**轮询粒度，backend listen 和预先初始化不在
该操作计时内。Classic 使用生产 Router/renderer/认证 HTTP/store，renderer 为
jsdom、native 切换为 fixture；Runtime 为真实 backend/Registry 和离线 RPC fixture，
均不替代 Electron 或真实 Pi/模型性能资格。

helper starts/op 只统计测量窗口，另行 profile 和清理不计入；事件循环指标是 **10 ms**
timer 的最大相邻间隔，容量与业务还含结束后的 **15 ms**观察尾窗，不能改称 UI
输入延迟或精确 CPU 阻塞时长。native profile 的 `compileMs` 包含编译前 PowerShell
语句及固定模块导入，不等于纯 C# CPU 编译时间。固定顺序、每 cell 单样本的数据只能
陈述本次观测，不能标为 median、p95 或稳定分布。

### 最终源码三态容量矩阵（2f78c433）

`node scripts/audit-p1-performance.cjs --out .p1-performance-final-source-2f78c433.json`
实际 exit 0。原始 JSON **32,358 B**、SHA-256
`3d33940f90bb025ad513e43ef0d6a9bf1fe200970cc089951a8ecb9b9ba76e07`，runner SHA-256
`ce03416dc3b0ef9aba8e069155329867eca219d67e48113dcb0a50a6f79c01b8`。
三态均 Node **v24.22.1 / win32**，同一 TEMP 根内各 **1/100/400/1000** 个真实形状
JSONL，每文件 **65,536 B**。三态共 **60/60 cells** 的列表数量、命中结果及扫描预算
逐项核对通过；**本批原 P1 也没有遗漏**，不沿用历史批次的语义失败结论。

历史来源摘要逐一对照指定 git blob，当前 6 个来源摘要逐一对照磁盘文件；共 **14/14**
匹配。当次另有 **11/11** 相关产品文件按 LF 归一后与 `2f78c433` 相同，记录在
`.p1-final-source-binding-2f78c433.json`。当次 helper 为 **63,523 B / 0e4b7442…bd4de**，
JSON 的 `working-tree` 因而绑定本次已推送行为提交；测量期间只改验收文档。

下表单位 **ms**；cold/warm 与预算定义依上一节，每格一次观测：

| 会话数 | 操作 | P1 前 c14356ae | 原 P1 9481bb65 | 整改 2f78c433 |
| ---: | --- | ---: | ---: | ---: |
| 1 | list cold | 5.313 | 4817.986 | 738.016 |
| 1 | list warm | 2.449 | 4893.926 | 16.360 |
| 1 | full absent cold | 7.992 | 5616.698 | 769.416 |
| 1 | full absent warm | 3.285 | 5730.621 | 22.731 |
| 1 | hit warm | 4.398 | 5620.763 | 23.698 |
| 100 | list cold | 33.867 | 6171.385 | 871.004 |
| 100 | list warm | 32.339 | 6294.713 | 61.630 |
| 100 | full absent cold | 109.098 | 8015.815 | 883.274 |
| 100 | full absent warm | 50.930 | 7737.583 | 120.910 |
| 100 | hit warm | 49.457 | 6890.317 | 94.695 |
| 400 | list cold | 150.032 | 10933.291 | 1630.612 |
| 400 | list warm | 169.572 | 10647.289 | 205.635 |
| 400 | full absent cold | 317.793 | 17528.811 | 1884.158 |
| 400 | full absent warm | 210.238 | 16668.482 | 385.434 |
| 400 | hit warm | 142.250 | 11692.454 | 233.415 |
| 1000 | list cold | 255.314 | 19660.692 | 1846.155 |
| 1000 | list warm | 238.244 | 19374.425 | 403.499 |
| 1000 | full absent cold | 616.535 | 31210.519 | 2334.227 |
| 1000 | full absent warm | 617.200 | 30986.982 | 853.689 |
| 1000 | hit warm | 372.504 | 20782.949 | 493.540 |

各态 absent 的 API 逻辑 bytes 均为 **65,536 / 6,553,600 / 26,214,400 / 50,331,648**，
`skipped=0`，仅 1000 档 `truncated=true`；hit 返回 **1/30/30/30** 项，逻辑 bytes
分别 **65,536 / 1,966,080 / 1,966,080 / 1,966,080**，均 `truncated=false`。

20 个测量窗口的 helper 同步/异步启动总数依次为 **0/0、0/278、0/12**。原 P1 的
旧 stdin 格式未被本脚本 JSON observer 识别，`nativeOperations={}` 表示未计得，
不能解释为零 native 操作。当前所有暖态 starts=0；cold list/search 在 1/100 档各
1 次、400/1000 档各 2 次。当前 1000 档 list、full、hit 分别观察 capture **4/4/4**、
list **1/1/1**、readMany **8/15/9**，操作仍按每请求实时执行，未缓存授权。

| 1000 暖态最大 timer 间隔（ms） | P1 前 | 原 P1 | 整改 |
| --- | ---: | ---: | ---: |
| list | 238.337 | 72.133 | 26.133 |
| full absent | 346.122 | 116.326 | 107.472 |
| hit | 372.542 | 108.254 | 108.762 |

原 P1 在本容量路径本就使用异步 helper，不能把上表描述为该路径同步阻塞被消除。
当前保持响应性的同时，1000 档暖态完成延迟相对 P1 前仍增加约 **69% / 38% / 32%**；
冷启动成本也保留，因此 **I-PERF-01 Important 未解决**。

独立 native profile：原 P1/整改总进程墙时 **780.444/817.880 ms**，前缀及编译阶段
**322.638/338.058 ms**，三次 capture 为 **61.688/1.055/0.870** 与
**71.540/1.428/1.101 ms**。首次 capture 含 JIT/初始化；总进程墙时还含启动、编译、
三次操作、输出及退出，不能相减后称为单独 helper 启动或纯 C# CPU 时间。

### 最终源码三态业务与 Runtime 矩阵（2f78c433）

`node scripts/audit-p1-hotpath-performance.cjs --out .p1-performance-hotpath-final-source-2f78c433.json`
实际 exit 0；原始 JSON **27,573 B**、SHA-256 为
`e3f3b669ba75e6721fc85d02756a5d01392d2666923a7a906aa2c8ae2c412129`，runner 为
`cc13a52589d4e377679aacd2cdb3f823959180678f14f85d4bd960b884f35b7a`。
全部 **39/39** 实际 `semanticPass=true`，没有因原 P1 运行较慢而提前结束或跳过。
配置、指令字节、历史正文、Classic A→B→A、Runtime ready/恢复及列表 ID 均按
现有 runner 的真实返回值判定，不能只凭调用成功判为语义通过。
独立只读复核 **B0/I0/N0**，历史 Git blob/当前磁盘 **26/26** source hash 相同，
当次 **10/10** 产品文件 LF 归一后与 `2f78c433` 相同。三态 Runtime fixture 正文
均 **131,095 B** 且 SHA 相同；**6** 个历史 envelope 均 **1,367 B**，各态 cold/warm
SHA 相同；**12** 次认证 artifact 读取均 status 200，正文 **51/47 B** 且对应 SHA
正确；三态指令 SHA 相同。Classic 随机身份导致 envelope 跨态 hash 不同，不宣称
三态完整响应逐字节相同。root 另核表中 **39/39** 耗时数字与原始 JSON 完全相同。

下表单位 **ms**，每格一次观测；列表 ID 行包含 through-ready 后的 close：

| 操作 | P1 前 c14356ae | 原 P1 9481bb65 | 整改 2f78c433 |
| --- | ---: | ---: | ---: |
| config read cold | 1.544 | 2405.467 | 767.243 |
| config read warm | 0.668 | 2400.828 | 4.377 |
| instruction sync changed | 5.942 | 7349.231 | 28.630 |
| instruction sync unchanged | 0.660 | 4957.272 | 8.301 |
| Classic history HTTP cold | 43.578 | 5850.926 | 748.247 |
| Classic history HTTP warm | 13.362 | 5983.849 | 24.491 |
| Classic switch A→B→A / 0 | 113.166 | 5086.286 | 133.139 |
| Classic switch A→B→A / 1 | 112.517 | 5299.712 | 114.361 |
| Classic switch A→B→A / 2 | 62.337 | 4855.572 | 79.893 |
| Runtime create through ready | 1397.954 | 22095.517 | 2200.937 |
| Runtime close | 110.343 | 115.623 | 112.957 |
| Runtime resume through ready | 1179.690 | 27401.296 | 2131.571 |
| Runtime history list ID through ready + close | 1433.284 | 31251.605 | 1582.147 |

各窗口 secure helper **同步/异步**启动次数如下。三态 Runtime 的另一个 PowerShell
启动来自既有 guardian，每个 create/resume/list-ID 各 1 次，未归入 secure helper。

| 操作 | P1 前 sync/async | 原 P1 sync/async | 整改 sync/async |
| --- | ---: | ---: | ---: |
| config cold / warm | 0/0，0/0 | 3/0，3/0 | 0/1，0/0 |
| instruction changed / unchanged | 0/0，0/0 | 9/0，6/0 | 0/0，0/0 |
| Classic history cold / warm | 0/0，0/0 | 0/7，0/7 | 0/1，0/0 |
| Classic switch 0 / 1 / 2 | 0/0，0/0，0/0 | 6/0，6/0，6/0 | 0/0，0/0，0/0 |
| Runtime create / close | 0/0，0/0 | 21/0，0/0 | 0/1，0/0 |
| Runtime resume / list ID | 0/0，0/0 | 26/0，30/0 | 0/1，0/0 |
| 13 窗口总计 | 0/0 | 116/14 | 0/4 |

| 最大 timer 间隔（ms） | P1 前 | 原 P1 | 整改 |
| --- | ---: | ---: | ---: |
| config cold | 14.977 | 2405.574 | 25.032 |
| instruction changed | 16.007 | 7349.378 | 18.950 |
| Classic history cold / warm | 30.708 / 18.960 | 49.076 / 43.963 | 25.486 / 12.010 |
| Classic switch 0 / 1 / 2 | 74.367 / 51.376 / 32.237 | 4927.197 / 5173.979 / 4755.078 | 75.154 / 35.383 / 22.193 |
| Runtime create | 36.008 | 15794.854 | 40.215 |
| Runtime resume | 40.462 | 21109.208 | 40.534 |
| Runtime list ID | 26.304 | 20760.997 | 37.806 |

整改消除了本批业务窗口内的同步 secure helper 启动，未取消每次 capture/read/list
或最终 writer 验证。当前 create/resume 观察 capture **4/5**、read **2/2**、write
**1/1**、list **2/4**、readMany **1/2**；list-ID 为 capture **7**、list **5**、
read **3**、readMany **2**、write **1**，也仍有进一步减少重复授权域 I/O 的空间。
响应性改善不等于完成延迟没有回归：当前 Runtime create/resume 相对 P1 前仍增加
**802.983/951.881 ms**，Classic cold history 和 cold config 也仍有新 helper 的
启动成本。继续保留 **I-PERF-01 Important 未解决**，没有以本次数据批准延期。

上述两张性能矩阵仅绑定 `2f78c433`；后续共享争用与刷新修复改变了 server/helper，
不将旧矩阵改标为新提交的最终性能数据。

### 并行 Runtime 文件共享争用与严格刷新

修正 owner 采样后，同一真实并行产品测试在 case 15 暴露第二条根因链：
`readMany stale` → 同对象补捕遇 Windows `relative_open/c0000043` → 原错误被吞为 null
→ UUID locator 未找到 → 已绑定 Registry 把 null 当成会话不可用并关闭仍在运行的 child。
最初观察日志在 TEMP `p1-parallel-bound-1dcd86c8a6a64835b5baaa3540777d73/`。
第一处修复保住 child 后，`pressure-observer-strict-first.log` 进一步证明 batch 单项只带
code、丢失 stage/status，下一轮仍被 `runtime_not_ready` 拒绝；9 个 survivor 均还 ready、
piRunning=true，RPC request_failed/timeout/stderr 均为 0。该日志 SHA-256 为
`8ab1678f884305522aa5ab5ce8331b6378e7e38d1cb7db5df577f196650a9a4d`。

本次只在既有读取/Registry 边界修正：

- Runtime 以自身固定 `workspace.cwd` 做 `requireComplete:true` UUID 定位；根枚举、读取
  或传输未完成抛固定 `session_lookup_unconfirmed`，列表/搜索仍 best-effort。
- 仅 `secure_files_refused + relative_open + c0000043` 共享冲突可在原授权内有限只读
  重试，每个读取/补捕循环最多追加两次。保留原 root witness，补捕必须仍为同 leaf
  identity；替换对象和非 sharing refusal 不接受，不改 native share flags、不重放 writer。
- `readMany` 单项带出固定 stage 与十六进制 status；批次 summary 先在组内累积再发布，
  避免部分结果消费后异常造成候选数组错位。
- Registry 每次刷新持有 token 和完整 owner/generation，异步返回后要求仍为当前实例、
  非 branching、adapter ready。旧成功/null/reject 不发布、不关闭或降级当前绑定。
  当前读取未确认保留 child/slot/lease，以 error 阻止 prompt；Stop 独立可用。
  后续当前证明只解除自身身份保护，不复活旧生成错误。标题仅暂存一条 owner/result
  资格，无未核验 locator，后续当前证明可兑现首个成功轮的资格。
- 安全复审另确认异步工具准入期间可失去执行资格的窗口，已在同步 `beforeSend`、实际
  RPC 派发前复检 lifecycle/blocked；Stop 提前独立返回。没有扩大 Runtime 数量限制。

确定性真实 Windows 回归 `tests/p1-session-read-contention.cjs`：初版 **2/4 cases、
48 assertions、2 failed**；冻结的 batch 增量在修复前 **5/6、101 assertions、1 failed**，
唯一失败精确命中真实 batch 响应缺失 stage/status。该冻结测试 SHA-256 为
`fe72df5e97f2c52fc0cf698d1d8da9207f6c53b2bf5390322245b7da06f613a1`；RED 日志 SHA 为
`7dd63e1ec65414a0bce944b602dea7fb566748cc2d601e5b2d1c671f51e6cb7e`。
修复后 **6/6 cases、122 assertions、0 failed**，见
`.p1-session-contention-batch-green.log`。实际 Windows 写句柄触发 sharing violation，
测试不改请求/响应字节；核对正文 bytes/hash、summary、truncation、root/leaf replacement
零 raw bytes、sentinel 不变、非 sharing `c0000103` 不补捕，以及后续独立请求恢复。

纯 fake Registry 保留原 **62/62、507 次断言调用**。新增初轮 10 项修前 **5 passed /
5 failed**，四项独立复审修前 **10/14 passed、4 failed**；最终发送窗口修前
**14/15 passed、1 failed（Missing expected rejection）**。最终 Registry **77/77**、
其中刷新 **15/15**，独立复核实际 **677 次断言调用**，比原版净增 170。日志
`.p1-refresh-send-admission-{red,green}.log`。独立旧标题资格的 bridge 换代、close/resume
与 execution_branch 探针另 **3/3**。

独立功能复审最终新增 **B0/I0/N0**；安全复审唯一确认的 `I-async-admission` 已修复，
限定安全复核 **B0/I0** 并独立重跑 **77/77、刷新 15/15**；其最终同步检查与 Stop
独立边界也经独立功能复验。此处不核销整体 I-PERF-01。
较早增量的并行产品集成 `.p1-refresh-parallel-batch-green.log` **50/50**，包含十个实际
guardian/RPC child、九个 survivor 三轮压力、owner/generation、Stop、历史恢复、
异常退出及 cleanup。原测试未减断言或提高 timeout；owner 采样修正额外增加一条断言。
该记录不能替代最终源码：后续完整重跑在压力 case 15 失败，见下节。

新 contention suite 经 `test:p1-closeout` 进入 canonical；最新 validate **447 leaves**：
core 359 / ui 28 / security 28 / native 10 / faults 22，仅表示计划覆盖。

开发状态：已实施的增量有定向与独立复审证据；新增产物/测试与仍失败的集成见下节。
**I-01 / I-PERF-01 及 I-READ-INTERFERENCE Important 未解决，整体代码验收不通过**；精确 HEAD canonical
完整 CI 未通过。不得将本次推送解释为用户批准性能延期、全部 P1 目标完成或门槛通过。
合并许可：未授予。发布许可：未授予。

### 最终重跑暴露 native reader 拒绝合法追加（I-READ-INTERFERENCE）

最终源码的 `node tests/parallel-runtime-integration.cjs` 实际 **14 cases passed，case 15
失败，exit 1**，`.p1-refresh-parallel-final-first-red.log` 首个错误为 `fixture_metrics`
返回 `pi_request_unconfirmed`，不是之前 owner 采样断言。该日志 **4,632 B**、SHA-256
`b8b39bf8323219531ebb336aac2f46959d6871c53b074523a03458b5a3a70fab`。
没有删断言、改 timeout 或重试到一次通过后覆盖失败。

TEMP 结构观察器保持产品源码、await 数量与请求/响应不变。其
`.p1-refresh-parallel-final-observer.log` 中 n178–183 先有 native
`relative_open/c0000043`，再有两个实际 RPC child 的 `EBUSY/open`；n211/215 的
child exit 1 后才出现 `fixture_metrics not_running → pi_request_unconfirmed`。
因此继续修补末端 unconfirmed 状态不能消除前面的合法追加被拒绝。

根因位于 `server/secure-files-native.ps1` 的普通文件 leaf：统一 `Child` 使用
`FILE_SHARE_READ`（share=1），leaf 在 `held` 中存活到整次请求序列化结束；raw 模式
还包括 stdout 写入与 flush。`read`、`readMany` 和 `list` 都会持有这种 leaf。
本次 Registry 保护避免把未完成读取误判为消失，但不能解决 reader 对 writer 的影响。

确定性 TEMP 握手复现：
`C:\Users\21022\AppData\Local\Temp\p1-native-read-writer-conflict-Ncumi1\repro.cjs`。
仅在已知读取/枚举边界加握手，不修改 share flags、请求或响应；对同一 TEMP 文件用
真实 `fs.appendFileSync` 追加：

| 操作 | reader 持有 leaf 时追加 | reader 结束后追加 | 已返回正文 |
| --- | --- | --- | --- |
| read | EBUSY | 成功 | 34 B，SHA-256 正确 |
| readMany | EBUSY | 成功 | 34 B，SHA-256 正确 |
| list | EBUSY | 成功 | 不请求正文 |

预期被拒追加 **0**，实际 **3/3**，复现 exit 1；锁定期间原文件 bytes 不变，读取
34 B 的 SHA-256 均为
`04bd48778a4b2c001e477d94f2b25458e4c79349a8c054868233cd698bb56703`。
reader 结束后各文件可追加到 **53 B**。复现 helper SHA 与本文当前
**ce0065e6…9eb9** 完全相同。`result.json` 和 `red.log` 保留在同一 TEMP 目录；所有
写入均为 fixture。

只读核对已安装上游 `@earendil-works/pi-coding-agent 1.9.0` 的真实实现：
`dist/core/session-manager.js:823-859` 对已 flushed 会话直接 `appendFileSync`，失败时
回退刚加入的内存 entry 并重新抛错；`:868-876` 的消息 entry 下嵌套 `message`。
因此追加方式与本 fixture 相符。该只读源码证据不是一次真实 Pi/model 操作验收：
**已证明合法追加会被拒绝，未证明真实 Pi 必定像本 fixture 一样退出或已有用户数据丢失**。

独立只读设计复核：本缺陷 **Blocker 0 / Important 1 / Nit 0，未解决**。与
I-PERF-01 合计仍有 **2 项已确认 Important**，不能通过本轮零 Important 门槛。
以下方案没有被当成修复：

- 纯读取提前释放 leaf 只能缩短争用窗口；与正文读取/hash 重叠的追加仍会 EBUSY。
- 通用 READ 分支放宽 WRITE sharing 会影响 mutation checks 和 writer pin；禁止直接改。
- 纯读取单独允许 WRITE sharing 仍需证明 metadata、返回正文与完整 hash 的版本契约，
  包括完整/head/tail/zero-body、并发同尺寸 rewrite/恢复 mtime、truncate/ABA 与 8 MiB
  边界。两次 stat 或 hash 相同本身不是任意并发 rewrite 下的不可变快照证明。
- RA-only list、旧 witness/cache、修改 Pi、吞 EBUSY 或提高 timeout 均不满足既有边界。

原 root/parent/leaf 身份、目录句柄、READ_DATA ACL、deny-delete、mutation check 和
最终 writer/TxF 证明继续保留。下一项有目标的设计范围应仅为纯
`capture/read/readMany/list` 的普通 leaf，先证明读取版本语义及合法追加兼容机制，
再讨论实现；不扩大到 P2/P5。依 `REVIEW.md` §4.4，三轮仍未收敛后停止自动
“审查→修补→再审查”，把方案调整交给用户决定；本记录不构成风险延期批准。

供决策的限域资格清单（尚未实施该读取设计，不是新整改阶段）：

1. 在 native snapshot 或协调机制下证明三种已复现操作持有读取状态时，真实追加在
   open/write 阶段均能成功；仅提前释放或缩短碰撞概率不合格。
2. 明确每项读取及 readMany 的版本合同；核对同尺寸 rewrite/恢复 mtime、truncate/ABA、
   完整/head/tail/zero-body、8 MiB±1、混合失败与重复 leaf 的 bytes/hash/截断状态。
3. 原 root/parent/leaf replacement、junction/hardlink、READ_DATA deny ACL、mutation
   check pins 和最终 writer 故障场景仍独立通过，不以缓存或路径 fallback 绕过。
4. 原十 child、九 survivor、三轮压力完整执行，不减少断言或增加 timeout；随后重建、
   源码/包字节核对与正常沙箱操作重新取得。并行数量不因 native 容量限制而收窄。
5. 性能问题继续按 P1 前/原 P1/最终源码同环境对照处置，不引入摘要或倒排索引等 P5
   架构；找不到安全且兼容的机制时保持未通过并明确能力边界，不批准带病通过。

### 当前刷新增量的其余定向结果与 fixture 合同

`session-runtime` 的首次重跑因新增 `context.workspace.cwd` 假设出现 TypeError；
Registry 实际同时传入固定 `record.workspace.cwd` 的顶层 `context.cwd`，且已有
adapter 调用只提供顶层 cwd。最小修复使用既有 `context.cwd`，保留
`requireComplete:true` 和解析前后 owner/normal/branch 守卫。修前实际 **2 cases passed
后异常退出**，修后 **23/23**；没有给 fixture 增补新的必填 workspace 属性隐藏兼容问题。

严格刷新新增 adapter-ready 检查后，8 处原需成功绑定的 Registry fixture 补齐真实
`getState().state='ready'` 合同，SEA fixture 保留 `bridgeState` 别名。没有修改无需绑定
的空状态 fixture。`runtime-history-search`、`history-tool-summary-http` 在改 fixture 前
分别出现标题/locator 失败，修改后 **43/43**、**14/14 / 49 assertions**；
`high-risk-regressions` 原 **28/28** 虽未失败但已失去绑定覆盖，补 ready 后仍 **28/28**，
保留原 prompt/Stop/乱序断言。这个精简增量和 cwd 合同修复经独立只读复核 **B0/I0/N0**。

以下为当前源状态的实际定向结果，日志 `.p1-refresh-suite-<suite>.log`；完整本地
`npm test` 按用户选择未运行，不能由这些定向检查推导完整 canonical 成功：

| 命令（node，branches/edit 使用 --test） | 实际结果 |
| --- | --- |
| tests/secure-files.cjs | 50/50 |
| tests/p1-git-security.cjs | 56/56 |
| tests/p1-session-security.cjs | 35/35 |
| tests/p1-project-config-security.cjs | 29/29 |
| tests/git.cjs | 164/164 |
| tests/sessions.cjs | 117/117 |
| tests/session-search.cjs | 128/128，另 1 环境 skip |
| tests/session-scoped-mutations.cjs | 70/70，582 assertions |
| tests/project-config.cjs | 116/116 |
| tests/project-config-scope.cjs | 14/14，91 assertions |
| tests/html-artifact-process.cjs | 9/9 |
| tests/html-artifact-branches.cjs | 17/17，385 assertions |
| tests/session-runtime.cjs | 23/23 |
| tests/runtime-history-search.cjs | 43/43 |
| tests/history-tool-summary-http.cjs | 14/14，49 assertions |
| tests/high-risk-regressions.cjs | 28/28 |
| tests/ordinary-session-runtime.cjs | 39/39 |
| tests/runtime-http.cjs | 17/17 |
| tests/runtime-fallback.cjs | 69/69 |
| tests/message-edit-races.cjs | 32/32 |
| tests/p1-session-read-contention.cjs | 6/6，122 assertions |
| tests/parallel-runtime-integration.cjs | 14 passed，case 15 failed；未运行后续 cases |
| scripts/run-test-group.mjs --validate | 447 leaves，非执行通过数 |

`secure-files-transport` 首次 **46/47**，wrong-ID 场景在既有 **150 ms** deadline
内实际返回 `secure_files_timeout`，没有取得预期 protocol-invalid。源码、断言和 deadline
完全不变的单次重跑 **47/47，5151.5155 ms**。两份日志均保留为
`.p1-refresh-suite-secure-files-transport-{first,repeat}.log`；不将首次失败归因于未经证明
的 CI 抖动，也没有提高 timeout。其他一次通过的套件不无故重复。
首次日志 **11,322 B**，SHA-256
`a744c1be247c85e2b208f746bba76093a0a37a1ec759d0ca2b3d9bc1dfdc781e`；
原样重跑日志 **8,878 B**，SHA-256
`fe539ea89248698d8e215f352bb6eae4984b2a87ee2c3e2a23d9843dcba50a4f`。

### 当前源状态的重建与正常沙箱验证

`npm run fixtures`、`npm run build:app -- --rebuild` 均 exit 0；
`npm run test:app` **27/27**、`npm run test:exe` **57/57**。日志分别为
`.p1-refresh-{fixtures,build-app,test-app,test-exe}.log`。

真实 PE/SEA resource 与完整 asset table 解析 **8/8**，共 **949 assets**；不是只读取
manifest。source、Electron staging、dist 与最终 EXE 内 helper 均为 **63,576 B**、
SHA-256 `ce0065e6c104b7ca232c0114630ac4624ff39243f4093e596e5ce1cc80a59eb9`。
backend main 在 build/stage/dist/实际 SEA 中均 **4,593,089 B**、SHA-256
`bbb661e81f838d0b5e31921f8cf5085a3809da90bf0d0bf1f7e693f72404f0d3`。
报告位于 TEMP
`pi-gui-p1-refresh-artifact-79a5db3dd16a46b8a332ad4afc44a290/artifact-byte-report.md`。

正常沙箱 packaged Electron 实际 **19/19、0 failed、0 skipped**，**8 screenshots**；
证据位于 TEMP `pi-visual-replies-14odpg/evidence/desktop-results.json`。
sandbox/contextIsolation/webSecurity=true，nodeIntegration=false，无 `--no-sandbox`。
覆盖新建、历史、A→B→A、切换项目、历史 HTML、项目配置读存、两会话后台执行、删除和
现有/缺失父链 Git restore，实际核对正文与 index 字节。观察 **15 processes、0 residual**，
quitObserved=true、exit 0。产品资源 **1045 files / 57,515,085 B** 逐文件 SHA 相同。

资格限定：TEMP 中复制实际包，入口 observer/wrapper 载入未修改的 production main，
使用离线外部 Pi/SDK fixture；没有测试原始安装入口或真实模型。此普通两会话验收不能
反证前述十 child 压力冲突，包可重现本次已知缺陷，不是已通过 P1 的发布产物。
实际可执行文件为 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`，需保留同目录资源；
`build/Pi GUI.exe` 的 SEA 验证不表示其 sidecars 可以省略。

### 刷新增量最终源码的三态性能复测（bbc17949）

两条既有 runner 串行执行并均 exit 0：
`node scripts/audit-p1-performance.cjs --out .p1-performance-refresh-final.json`，
`node scripts/audit-p1-hotpath-performance.cjs --out .p1-performance-hotpath-refresh-final.json`。
容量 JSON 32,370 B / SHA-256 `cf427db51295a564130f606bfa690a5d005d623e56150039b45ed78c4b924593`；业务 JSON 27,565 B / SHA-256 `e4ceac68d19c5f5f11b9af8d17b94aa431e32967b34bb4dc66c94be4a1d05e24`。
runner SHA 分别为 `ce03416dc3b0ef9aba8e069155329867eca219d67e48113dcb0a50a6f79c01b8`、`cc13a52589d4e377679aacd2cdb3f823959180678f14f85d4bd960b884f35b7a`。
本次历史 Git blob 与当前磁盘来源摘要共 **40/40** 匹配；
容量 **60/60 cells**、业务/Runtime **39/39 cells** 的现有语义断言均成立。
当前 helper 与本节上方的新包 SHA 相同；当前产品提交为
`bbc17949b636c97f66eb2b259e05c332884fcb6e`。不复用旧 2f78c433 矩阵冒充当前结果。

环境、固定顺序、单 cell 单样本、31 s idle、OS cache 未清除、fixture 及预算定义沿用
前述矩阵；没有并行运行其他 native/构建/测试负载。以下均为 **ms**，不是 median/p95。

| 容量操作 | P1 前 c14356ae | 原 P1 9481bb65 | 当前刷新增量 |
| --- | ---: | ---: | ---: |
| 1:list-cold | 3.295 | 5104.211 | 755.608 |
| 1:list-warm | 3.146 | 5129.977 | 15.720 |
| 1:search-full-cold | 9.320 | 5672.689 | 775.890 |
| 1:search-full-warm | 3.446 | 5742.668 | 25.755 |
| 1:search-hit-warm | 5.441 | 5640.089 | 13.121 |
| 100:list-cold | 65.631 | 6107.651 | 825.348 |
| 100:list-warm | 57.268 | 6187.189 | 70.390 |
| 100:search-full-cold | 102.920 | 7692.125 | 1005.330 |
| 100:search-full-warm | 60.199 | 7637.839 | 131.955 |
| 100:search-hit-warm | 61.253 | 7095.109 | 94.496 |
| 400:list-cold | 178.406 | 11125.432 | 1744.401 |
| 400:list-warm | 111.272 | 10691.096 | 225.172 |
| 400:search-full-cold | 317.536 | 17696.679 | 1855.680 |
| 400:search-full-warm | 190.372 | 16913.686 | 441.782 |
| 400:search-hit-warm | 151.742 | 11468.913 | 228.938 |
| 1000:list-cold | 290.913 | 20026.105 | 1853.687 |
| 1000:list-warm | 256.889 | 19422.734 | 453.764 |
| 1000:search-full-cold | 738.973 | 31311.931 | 2391.619 |
| 1000:search-full-warm | 788.657 | 32434.259 | 1034.636 |
| 1000:search-hit-warm | 427.355 | 21162.800 | 640.045 |

| 业务操作 | P1 前 c14356ae | 原 P1 9481bb65 | 当前刷新增量 |
| --- | ---: | ---: | ---: |
| config-module-read-cold | 1.227 | 2372.110 | 722.056 |
| config-module-read-warm | 0.563 | 2389.671 | 9.288 |
| instruction-sync-changed | 9.405 | 7373.183 | 25.592 |
| instruction-sync-unchanged | 0.700 | 4770.871 | 9.163 |
| classic-history-http-cold | 59.609 | 5624.441 | 802.746 |
| classic-history-http-warm | 8.650 | 5597.671 | 31.038 |
| classic-switch-hydrate-http-0 | 120.362 | 4955.781 | 120.527 |
| classic-switch-hydrate-http-1 | 130.118 | 4961.466 | 115.200 |
| classic-switch-hydrate-http-2 | 64.260 | 5017.879 | 80.786 |
| runtime-create-through-ready | 1459.246 | 22384.231 | 2110.041 |
| runtime-close | 116.438 | 101.215 | 127.560 |
| runtime-resume-through-ready | 1173.748 | 27230.321 | 1946.652 |
| runtime-open-history-list-id-through-ready | 1657.992 | 31217.551 | 1494.212 |

容量 20 个测量窗口 secure helper **sync/async** 启动总数（三态顺序）为
**0/0、0/278、0/12**；业务/Runtime 13 窗口为 **0/0、116/14、0/4**。
另行 profile 与清理不计入；Runtime guardian 也不计入 secure helper。

| 最大相邻 10 ms timer 间隔（ms） | P1 前 | 原 P1 | 当前刷新增量 |
| --- | ---: | ---: | ---: |
| 1000:list-warm | 257.067 | 44.890 | 30.736 |
| 1000:search-full-warm | 421.679 | 164.617 | 115.769 |
| 1000:search-hit-warm | 427.414 | 102.085 | 76.376 |
| config-module-read-cold | 15.802 | 2372.211 | 27.994 |
| runtime-create-through-ready | 65.674 | 16106.893 | 40.489 |
| runtime-resume-through-ready | 47.107 | 21129.942 | 31.871 |

| native profile | 总进程墙时 ms | 前缀及编译 ms | 三次实际 capture ms |
| --- | ---: | ---: | --- |
| p1-original | 844.890 | 367.598 | 63.997 / 1.189 / 0.890 |
| p1-fixed | 785.675 | 327.051 | 68.152 / 1.043 / 0.827 |

profile 总墙时包含启动、编译、三次操作、传输和退出；compile 包含固定导入与前缀，
不等于纯 C# CPU 编译时间。timer 相邻间隔包含调度及15 ms尾窗，不是 UI 输入延迟。
这些结果仍不能证明相对 P1 前无明显完成延迟回归，**I-PERF-01 保持未解决**。
本性能 fixture 不产生并发 Pi 追加，不能反证 I-READ-INTERFERENCE。

独立只读性能证据复核逐项核对两份原始 JSON 与上表，共 **127 个表格数值**：容量
60 cells、业务与 Runtime 39 cells、timer 18 值、native profile 10 值，全部按三位小数
匹配；40 个来源摘要、两个 runner SHA、JSON 字节数与摘要均匹配，11 个当前来源文件
换行归一后与 `bbc17949` 提交内容一致。复核未发现数字或来源绑定差异；它没有重跑
测试或 benchmark。该独立核对同样确认 1000 会话 warm list / full-miss / hit 为
**453.764 / 1034.636 / 640.045 ms**，高于 P1 前 **256.889 / 788.657 / 427.355 ms**，
因此 I-PERF-01 仍未关闭。

## 本轮读取架构调整

本节是用户授权重新设计后的当前记录；此前各轮的 Important、CI 失败、旧包与性能表均为
历史证据。当前行为提交为 `f6022f582a95f1301cc68c0a17e8178cf09094b0`，
七个产品文件均与本轮冻结验证字节逐一核对。**当前本地定向、并发、性能及 Windows 产物验证
已完成；精确 HEAD canonical CI 待验证，尚未宣布 P1 验收通过。** 没有新增依赖、修改 Pi、
本轮无 UI 变更或后续阶段实施。

### 根因与最小设计验证

原普通 leaf 使用严格 deny-write 句柄贯穿 hash、读取、序列化和 stdout flush；真实 Pi
使用的同步追加会在此窗口返回 EBUSY。Runtime 的 unconfirmed 保护能保留身份，不能解决
追加被 reader 拒绝的上游根因。新方案显式区分纯读与变更，共享原 containment 与对象授权。

先于生产实现完成 TEMP Windows 设计验证：相对 `NtCreateFile` 的 R-only oplock 允许
追加在 reader 释放前完成（一次测得 0.6189 ms），break 不要求 ACK；追加、原地重写、
截断和新 writable mapping 均使窗口失效，预存 writable mapping 拒绝授予（error 300）。
同名 rename/unlink 仍受 deny-delete 保护。LockFileEx/USN 方案已排除：预存 writable mapping
可在 identity/EOF/mtime/USN 不变时改字节，不能作为稳定版本证明。验证目录为
`%TEMP%/pi-relative-read-qual-4ed1975294e54bc5a58ccbfeccc8f041` 与
`%TEMP%/pi-gui-r-oplock-017ec645d541423481ec154a7b5c47d1`。

### 纯读和严格变更合同

- 纯 `capture/read/readMany` 显式 `readOnly:true`；root/父目录保留严格句柄，普通文件叶
  允许 READ/WRITE share、仍拒绝 DELETE。纯读 capture/list 不做整文件内容 hash。
- 相对异步 leaf 的 R-only oplock 只接受 pending 997；不申请 HANDLE caching、不发送
  ACK。授予后重新校验类型、identity、links 和大小，再用 64 KiB 有界 overlapped IO 读取。
  每窗口 5 s 截止，结束取消并确认 terminal 995；break/不明确终态不发布字节。
  pending I/O 先排空再释放内存；1 s 无法确认 terminal 时 helper exit 3，由进程退出清理。
- `readVersion` 绑定实际窗口 identity/size/offset/bytes/SHA-256；Node 核对实际 Buffer，
  search 复用该证明，不再第三次 hash。每项 leaf/lease 在序列化与 stdout 之前关闭。
  header 与 tail 在同窗口内读取，全部计入 raw/metadata 预算。
- 补读保留最初 root/父链/leaf witness；scalar 初读加两次重试，batch 失败项 fallback
  加 scalar 共最多四次。不捕获新授权。inventory 未确认返回 `session_lookup_unconfirmed`，
  正文单项 unknown 清除解析缓存、计 skipped，不授予正文或标题资格；不把 unknown 当消失。
- `lib/session-jsonl.js` 区分窗口首部半行、非法完整行和未完成尾行；合法无 LF JSON 兼容。
  稳定 header 可用于定位；不完整 v2/v3 尾部不能确认持久分支叶。每次实际读 bounded body，
  缓存只复用原 scope、逻辑 owner 与实际正文版本相同的解析结果，不缓存读取授权。
- read-tag witness 不能进入 writer。删除/移动等先在原授权内严格重读同次 header owner，
  提升为 writer witness；RPC await 后复核完整 writer witness，再交给原最终 writer。
  默认严格读取、mutation checks、TxF、create-only、对象身份与目录句柄保证保持。

### 真实 Windows 并发与红绿证据

`tests/p1-session-read-contention.cjs` 最终 **9/9 cases、296 assertions、0 failed**，
日志 `.p1-read-window-suite-p1-session-read-contention.log`。同步 handshake 只观察真实
native 窗口，不改 flags、请求或响应；包括实际追加 break、四次耗尽 unknown、原 witness
安静恢复、root/leaf 替换零正文与 sentinel 不变、预存 writable mapping grant 拒绝及恢复、
非共享 parent 拒绝、等长恢复 mtime 的重写/截断、未完成 JSONL 分支与恢复。

另有未修改生产调用的三 reader/list/search/strict UUID 和独立 Pi 形状追加 child，
**3 rounds、301 次 requests pending 期间成功追加、0 append failure**；最终实际
**54,418 B**，SHA-256 `ac11cb78e63544f1cbf7a501fbeedf90d18dfe4a74bfd68916516fb3489c650b`。
摘要是本次 TEMP fixture，不混用早次 green 的 `067836…`。
原完整 parallel 套件 **50/50**（`.p1-read-window-parallel-final.log`）：十 child、九 survivor、
三轮压力，原 owner/tool/approval/history 场景、断言与 timeout 保留；没有用增加超时解决争用。

本轮独立功能复审又发现两项实际 Blocker，均有红/绿后关闭：

| 发现 | 修复 | 实际红 → 绿 |
| --- | --- | --- |
| B-F01 同 inode 改写 header owner 后正文归入旧候选 | 本次 header id/cwd 在正文和标题资格前核对，缓存键包含候选 owner | cache 7/11、4 failed → 11/11、177 assertions；四种实际 native 改写，字节/SHA/恢复响应均核对 |
| B-F02 已授权根/枚举 bucket 错误被当成空列表 | 仅未授权 guess 可排除 missing/type-refused，授权根与已枚举对象传播 unknown | 三变体 37/40、3 failed → 40/40；root junction/root missing/bucket missing 与 sentinel 核对 |

日志分别为 `.p1-read-window-search-header-{red,green}.log`、
`.p1-read-window-root-chain-red.log` 和最终 session-security 日志。B-F02 的 `not_found`
部分在本轮前已存在，本轮关闭；根 type-refused 误抑制为修补中引入并已修复，未隐藏首次失败。
最初 reader 资格回归 `.p1-read-architecture-red.log` 为 50/51、1 failed，
最终 secure 58/58；之前真实 read/readMany/list 3/3 阻止追加的红证据仍保留在历史节。

### 冻结源码定向验证

20 条命令串行执行均 exit 0，runner 结果 `.p1-read-window-targeted-results.json`；日志
`.p1-read-window-suite-<name>.log`。另外 secure/transport、完整 parallel 与 scoped 的冻结日志
独立保留。不把不同套件的 cases、Node tests、assertions 混算为总通过数。

| 实际命令/套件 | 结果 |
| --- | --- |
| `node tests/secure-files.cjs` | 58/58、0 failed（`secure-frozen.log`） |
| `node --test tests/secure-files-transport.cjs` | 47/47、0 skipped（`transport-frozen.log`） |
| `node tests/p1-git-security.cjs` | 56/56 |
| `node tests/p1-session-security.cjs` | 40/40 |
| `node tests/p1-project-config-security.cjs` | 29/29 |
| `node tests/git.cjs` | 164/164 |
| `node tests/sessions.cjs` | 117 passed、0 failed |
| `node tests/session-search.cjs` | 128/128；另 1 环境 symlink skip（5i），不计通过 |
| `node tests/session-scoped-mutations.cjs` | 70/70、582 assertions、0 skipped（`scoped-final.log`） |
| `node tests/project-config.cjs` | 116/116 |
| `node tests/project-config-scope.cjs` | 14 cases、91 assertions、0 skipped |
| `node tests/p1-session-read-contention.cjs` | 9 cases、296 assertions |
| `node tests/p1-search-cache-refresh.cjs` | 11 cases、177 assertions |
| `node tests/p1-search-prefetch.cjs` | 10 cases、2064 assertions、10 response SHA checks |
| `node tests/p1-session-budget.cjs` | 5 sizes、3 search positions、5 histories、8 MiB batch 与 cache recovery |
| `node tests/html-artifact-process.cjs` | 9/9、0 skipped |
| `node --test tests/html-artifact-branches.cjs` | 17/17、385 assertions、0 skipped |
| `node tests/session-runtime.cjs` | 23/23 |
| `node --test tests/runtime-registry.cjs` | 77/77，refresh 15/15 |
| `node tests/runtime-history-search.cjs` | 48/48 |
| `node --test tests/history-tool-summary-http.cjs` | 14 cases、49 assertions、0 skipped |
| `node tests/message-edit-races.cjs` | 32/32、0 skipped |
| `node tests/parallel-runtime-integration.cjs` | 50/50（`parallel-final.log`） |
| `node scripts/run-test-group.mjs --validate` | 447 leaves：core 359 / UI 28 / security 28 / native 10 / faults 22 |

没有本地重复完整 `npm test`；完整 canonical 由新精确 HEAD PR CI 给出。scoped/parallel
运行后仅收紧 B-F02 错误传播，最终 canonical 仍须在提交后覆盖全树。symlink 缺权限不代表
junction 未测，也不能用 junction 通过冒充 symlink 资格。

### 独立复审与当前能力边界

- 独立功能：累计 B2，均修复，最终未解决 **B0/I0/N0**；独立 TEMP 实测 **53/53 assertions**，
  覆盖 owner 改写、授权根消失、JSONL framing 与静态 junction 排除。未运行重型或打包测试。
- 独立安全：**B0/I0/N0**；只读核查 native pending/cancel/drain-before-free、目录链、read-tag
  writer 拒绝、预算、同窗口 owner 与 strict promotion；不把静态结论写成动态压力证明。
- 独立性能合同：**B0/I0/N1**；实际正文 native/Node 两层 hash 分别证明窗口与收到字节，
  无第三次正文 hash。摘要与搜索二读是独立时序边界。唯一有界 Nit：小文件 tail 从 0 开始时
  重传/重 hash 最多 64 KiB header，原生复用正文内存，无额外磁盘读取；本轮记录保留。

七项 F 与 C-01/C-02 保持已关闭，本轮 Git security 56/56、session security 40/40、
config security 29/29 与 scoped 70/70 未显示原有边界退化；F-04/C-01 的 unknown 与
替换场景已新增验证。F-09/F-10 仍属于 P2，不核销。

当前仍只取得 Windows x64 固定本地 NTFS 资格；UNC/subst/非 NTFS/跨卷及 POSIX/macOS/Linux
未资格化或受控拒绝。纯读预存 writable mapping 已实测 unknown、零字节和释放后恢复；
writer 对同权限既存 mapping 的预防能力未因此取得。真实内核 I/O 永不 terminal 导致
helper exit 3 的分支尚无动态证明。普通 Runtime 既有 same-fd 读取未获得本轮 native
oplock 快照资格。实际 Pi 形状追加 child 与 offline sandbox 不等同真实模型或原始安装入口。

行为提交的七个产品来源（实际 LF 字节 SHA-256）如下；测试在该冻结 diff 上执行，
提交后 `git show` 与磁盘 bytes 逐项相等，**7/7**：

| 产品文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `server/secure-files-native.ps1` | 76136 | `df6ecdd22ce8610ea758a9c86bd0c382bbf0c844a47ed31806fbce02ebebb7df` |
| `lib/secure-files.js` | 26140 | `5382489c1368352ac1511071f20dcaca0db612932d9f47c9ea73c51320fbaf00` |
| `lib/secure-files-transport.js` | 18633 | `4137902b670697c796930da3194a756bd385696179d2199a81ea1d8eb0cbcba6` |
| `lib/session-jsonl.js` | 1169 | `212f4d82f9bd865e81ec48d916149f438e6b809b9d8f1b1dbb125f3470b02319` |
| `server/sessions.js` | 78833 | `52b09fa8bfabb24dbce72717d6c61455e194431d04e45ac886101e4638af9e72` |
| `server/session-search.js` | 25274 | `3e7af75bfa1f6c4ef07fd83cd5c62bf5b9135128b8648d81e21818fe48f6aa19` |
| `server/session-history.js` | 14041 | `375c242618f85aa0ca5ee7afa1a44abf420c4f85876b08ad9784e7172d4620cc` |

最近已完成的历史 CI 是 `4a3bd8f3` 的
[48677264455](https://github.com/HYJ1817/pi-gui/actions/runs/48677264455)：Core 80 passed /
1 failed / 278 unexecuted，首个 parallel case 15 `runtime_not_ready`；其余 Plan/UI/Security/
Native/Faults/Electron 成功，gate 失败。本文当前 50/50 是根因修复后的本地证明，不能把
旧 CI 改称通过。原 Faults 首次 helper 启动链已由固定 `$PSHOME` Utility import 修复，后续
Faults/HTML 实际通过；本轮仍以新 HEAD canonical 结果为最终门槛。


### 本轮本地收口结果（f6022f58）

独立只读性能复核确认：容量 runner 来源 15/15、60/60 cells；hotpath runner 来源 27/27、
当前 11/11 文件绑定、业务与 Runtime 39/39 cells，所有 `semanticPass` 均为 true。
实际 JSON 字节数、SHA、三态全部数值和 helper 启动次数见下一节。
当前冷配置约 754 ms、冷历史约 759 ms；Runtime 新建/恢复/按历史 ID 打开约
2149/2043/1665 ms；Runtime 对应事件循环最大间隔约 38/65/24 ms。
按用户调整后的验收口径，本地性能结论为 **B0/I0/N1**：同步 helper 阻塞和重复启动
回归已消除。N1 限制为每 cell 单次采样、OS cache 未清、64 KiB fixture 不外推
4–8 MiB、1000 会话属于压力规模、Pi/HTML 使用隔离 fixture；不是相对 P1 前零开销。

Windows 产物已重新验证：`npm run fixtures`、`npm run build:app -- --rebuild`、
`npm run test:app` **27/27**、`npm run test:exe` **57/57** 均 exit 0。日志为
`.p1-read-window-{fixtures,build-app,test-app,test-exe}.log`。
PE/SEA 资源解析 **8/8、949 assets**；源码、staging、dist 和实际 SEA helper 均为
**76,136 B**，SHA-256 `df6ecdd22ce8610ea758a9c86bd0c382bbf0c844a47ed31806fbce02ebebb7df`。
backend main 均为 **4,601,717 B**，SHA-256
`6d1f13d87445f96b5b5f0aeb67881fe55a19f296fc7d23b1e1cf5e0708917b03`。
实际资源报告为 TEMP `pi-gui-p1-read-window-artifact-0016d40013ef45a7baf4c0c771b7ba61/artifact-byte-report.md`。

正常沙箱 Electron 实测 **19/19、0 failed、0 skipped**，8 screenshots，15 processes、
0 residual，quitObserved=true、exit 0。覆盖新建、历史、A→B→A、HTML 历史、项目配置
读存、双后台 Runtime、Git restore 和删除；证据目录为 TEMP
`pi-visual-replies-ZcrcgR/evidence`。sandbox/contextIsolation/webSecurity=true、
nodeIntegration=false、无 `--no-sandbox`。1045 个产品资源文件、**57,536,273 B**
逐文件 SHA 相同。已实际查看历史 HTML 与后台多会话截图。
可执行文件为 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`，需与同目录资源一起使用；
`build/Pi GUI.exe` 的 SEA 检查不表示可省略 sidecars。该验证使用 TEMP 包复制、离线
Pi/SDK fixture 和入口 observer，production main 未修改，不能替代真实模型或原始安装入口。
另观察到两条 `visual-replies-release-frame` 无 handler 的 stderr，全部操作、退出和
资源清理断言均通过；保留诊断，不把 `19/19` 写成零 stderr。

本轮问题的本地核销状态如下；完整 canonical 仍待新精确 HEAD 证明，人工验收尚未授予。

| 项目 | 本地结论与证据 |
| --- | --- |
| B-01 | 已关闭；原授权/create-only 与最终 writer 56/56 Git security 回归保留，修前红/修后绿见第 3 节 |
| I-01 / I-READ-INTERFERENCE | 已修复根因；纯读短窗口、301 次并发追加零失败、原压力 50/50、沙箱 19/19 |
| I-PERF-01 | 按用户调整后的合理安全开销口径本地关闭；独立实测复核 B0/I0/N1，完整三态矩阵见下节 |
| I-02 | raw/metadata/frame 分层预算保持；大历史 bytes/hash、首中尾搜索与截断、batch/cache 恢复通过 |
| I-03 | 既有并发/队列/超时/取消/输出/未知提交处理保留，transport 47/47；新增 pending IO drain-before-free 已核查，内核永不 terminal 分支仅静态资格 |
| 七项 F、C-01/C-02 | 保持关闭；本轮严格变更及对象身份回归未显示退化；F-09/F-10 继续留在 P2 |
| 完整 canonical | **待验证**；最新历史失败 run 不作为本轮通过证据 |

本地完整 `npm test` 按用户选择未重复。本轮行为提交为
`f6022f582a95f1301cc68c0a17e8178cf09094b0`，文档/runner 提交 `07c9f23c` 已推送；
本次补齐矩阵的文档提交可用本文顶部命令解析，后续须记录最终精确 HEAD 的
Core/Faults/Native/Security/UI/Plan、Electron build/app/exe 与 CI gate 结果。
回滚时先反向回退本轮文档提交，再回退 `f6022f58`；此前 `4a3bd8f3` 保留已确认读取
争用缺陷，不能作为 P1 通过或发布依据。回滚后须重建并核对 helper/包字节，不能将
新包配旧源码。当前不合并、不发布、不进入 P2。

### 读取架构调整最终源码的三态性能复测（f6022f58）

两条既有 runner 串行执行并均 exit 0：
`node scripts/audit-p1-performance.cjs --out .p1-read-window-performance-final.json`，
`node scripts/audit-p1-hotpath-performance.cjs --out .p1-read-window-hotpath-final.json`。
容量 JSON 32,516 B / SHA-256 `8294d31aa3249a4ceb9052814adcafca8bd2759cda6abfb3401b7f1dd70d6afc`；业务 JSON 27,717 B / SHA-256 `977868d7cadec01201cc6785dc3aa2c11add25b4643e8b36b78cba09a1e5984f`。
runner SHA 分别为 `d9372c4f207a42c41132d86e83afc1302fa065068bfafc1db4ee5e8393b38d00`、`4d17bd8e1857c1ac1929e21867bf938f957ae6cc18f417793a57d94345061715`。
本次历史 Git blob 与当前磁盘来源摘要共 **42/42** 匹配；
容量 **60/60 cells**、业务/Runtime **39/39 cells** 的现有语义断言均成立。
当前 helper 与本节的来源 SHA 相同；当前产品提交为
`f6022f582a95f1301cc68c0a17e8178cf09094b0`。不复用旧 2f78c433 矩阵冒充当前结果。

环境、固定顺序、单 cell 单样本、31 s idle、OS cache 未清除、fixture 及预算定义沿用
前述矩阵；没有并行运行其他 native/构建/测试负载。以下均为 **ms**，不是 median/p95。

| 容量操作 | P1 前 c14356ae | 原 P1 9481bb65 | 当前读取架构 |
| --- | ---: | ---: | ---: |
| 1:list-cold | 4.117 | 5164.536 | 751.187 |
| 1:list-warm | 1.123 | 5152.205 | 12.273 |
| 1:search-full-cold | 3.581 | 5706.229 | 733.804 |
| 1:search-full-warm | 1.681 | 5446.339 | 14.280 |
| 1:search-hit-warm | 4.988 | 5532.028 | 23.916 |
| 100:list-cold | 36.352 | 5731.607 | 822.835 |
| 100:list-warm | 44.996 | 5680.904 | 96.269 |
| 100:search-full-cold | 107.727 | 7598.318 | 889.567 |
| 100:search-full-warm | 69.667 | 7457.202 | 169.467 |
| 100:search-hit-warm | 50.158 | 6781.182 | 113.154 |
| 400:list-cold | 159.782 | 10729.267 | 1599.824 |
| 400:list-warm | 148.625 | 10669.430 | 233.382 |
| 400:search-full-cold | 474.696 | 16960.321 | 2056.113 |
| 400:search-full-warm | 304.595 | 16516.536 | 529.459 |
| 400:search-hit-warm | 178.611 | 11178.764 | 282.174 |
| 1000:list-cold | 278.503 | 18989.043 | 2002.951 |
| 1000:list-warm | 267.713 | 19634.181 | 496.087 |
| 1000:search-full-cold | 756.688 | 31126.278 | 2842.385 |
| 1000:search-full-warm | 799.845 | 30409.567 | 1086.838 |
| 1000:search-hit-warm | 399.474 | 20360.912 | 580.157 |

| 业务操作 | P1 前 c14356ae | 原 P1 9481bb65 | 当前读取架构 |
| --- | ---: | ---: | ---: |
| config-module-read-cold | 1.015 | 2411.697 | 754.107 |
| config-module-read-warm | 0.548 | 3070.239 | 3.446 |
| instruction-sync-changed | 4.352 | 7694.270 | 31.700 |
| instruction-sync-unchanged | 0.667 | 4722.068 | 5.094 |
| classic-history-http-cold | 41.054 | 7005.880 | 758.518 |
| classic-history-http-warm | 5.733 | 5467.891 | 16.018 |
| classic-switch-hydrate-http-0 | 107.656 | 4765.105 | 111.992 |
| classic-switch-hydrate-http-1 | 128.812 | 5144.091 | 112.959 |
| classic-switch-hydrate-http-2 | 62.481 | 4811.089 | 79.219 |
| runtime-create-through-ready | 1399.475 | 22217.533 | 2148.971 |
| runtime-close | 91.205 | 101.383 | 117.563 |
| runtime-resume-through-ready | 1338.847 | 26902.068 | 2042.989 |
| runtime-open-history-list-id-through-ready | 1653.868 | 30464.195 | 1664.542 |

容量 20 个测量窗口 secure helper **sync/async** 启动总数（三态顺序）为
**0/0、0/278、0/12**；业务/Runtime 13 窗口为 **0/0、116/14、0/4**。
另行 profile 与清理不计入；Runtime guardian 也不计入 secure helper。

| 最大相邻 10 ms timer 间隔（ms） | P1 前 | 原 P1 | 当前读取架构 |
| --- | ---: | ---: | ---: |
| 1000:list-warm | 267.776 | 53.138 | 28.136 |
| 1000:search-full-warm | 477.978 | 112.335 | 98.850 |
| 1000:search-hit-warm | 399.515 | 117.865 | 97.049 |
| config-module-read-cold | 15.888 | 2411.806 | 30.434 |
| runtime-create-through-ready | 34.406 | 15982.015 | 37.818 |
| runtime-resume-through-ready | 31.862 | 20786.128 | 65.301 |

| native profile | 总进程墙时 ms | 前缀及编译 ms | 三次实际 capture ms |
| --- | ---: | ---: | --- |
| p1-original | 823.833 | 303.882 | 66.796 / 1.531 / 0.905 |
| p1-fixed | 770.645 | 276.289 | 75.849 / 1.123 / 1.101 |

profile 总墙时包含启动、编译、三次操作、传输和退出；compile 包含固定导入与前缀，
不等于纯 C# CPU 编译时间。timer 相邻间隔包含调度及15 ms尾窗，不是 UI 输入延迟。
本性能 fixture 不产生并发 Pi 追加；并发兼容资格由独立实际追加与完整压力专项给出。
按用户调整后的口径，是否属于合理且不影响使用的安全开销，结合实际调用时间、
共享后端响应与并发结果评估；不声称相对 P1 前零开销。
64 KiB fixture 容量结果不能推出 4–8 MiB 大文件延迟。scanned.bytes 只是正文计费量，
不包括前置摘要、tail/header；warm 是连续调用，1000 会话不意味着全部命中 400 项缓存。

本轮最终文档经独立只读复核：上方三态表 **127/127 数值**、**42/42 来源摘要**、
当前产品 **11/11 提交绑定**、两份 JSON bytes/SHA 与产物、沙箱数字均相符。
最终文档复核 **B0/I0**；唯一 stderr 阶段措辞 Nit 已改为“另观察到”，不声称无时间戳
诊断的发生阶段。文档复核没有重跑测试或联网核验 CI，不能代替后续完整 canonical。

### 1e8fd372 canonical 的首个 Core 失败与调度 fixture 修正

PR head `1e8fd3723cc5fa16f6f16c83359fab8c7065df7c` 的
[run 48731943110](https://github.com/HYJ1817/pi-gui/actions/runs/48731943110)
在 Core 第 **13/359** 条 `node tests/p1-summary-prefetch.cjs` 首先失败：
第 112 行预期 257 个摘要，实际为空；Core **12 passed / 1 failed / 346 unexecuted**。
叶证据里的 `GITHUB_SHA` 为合成 merge SHA
`4b0543df3f6fc8e61e9b5240a9cb43509d6a0f98`，与 Actions API 的 PR head 分开记录。
本地在未修改 fixture 时同样 exit 1，不能认定为 CI 抖动或超时。

调用链确认：调度测试仍模拟旧 helper 成功响应，缺少 `readState:'complete'`、
`readVersion` 与 `authorization:'read'`；`lib/secure-files.js` 的 `decodedReads()`
按新纯读合同正确拒绝，`summarizeCandidatesAsync()` 将整批保留为未确认，故返回空摘要。
该 fixture 的 list 响应还遗漏 `complete:true`，可重试窗口变化仍使用旧
`secure_files_stale`。真实 native 已返回新合同，生产校验及会话处理均无需放宽。

本次仅同步 `tests/p1-summary-prefetch.cjs` 的模拟响应及规范说明：版本摘要按实际
fixture Buffer 计算；严格 root/目录 capture 保持原授权，list leaf 与纯读响应带 read-tag；
窗口变化使用 `secure_files_read_changed`，断言重读仍携带原 leaf witness。
原有 success / transport-failure / stale / recovery 四场景的有序标题、双批并发、
批大小、跳过数量与标量调用断言均保留。新增 missing-proof / bad-proof 两个负例：
第二批的有效行也不得部分发布，整批 128 项未确认、零该批标题副作用、零标量绕过，
第三批与后续请求继续恢复；明确断言 `readUnavailable`。

本次实测（均 exit 0，未运行本地完整 `npm test`）：

- 摘要调度：**6/6 cases**；完整成功/变化/恢复各 257 项，三类拒绝各保留 129 项、跳过 128 项。
- transport：**47/47、0 skipped**。
- 真实 native 搜索预取：**10/10 cases、2064 assertions、10 response SHA checks**，含 root/parent/leaf 替换拒绝。
- canonical 注册仍为 **447 leaves**：Core 359 / UI 28 / Security 28 / Native 10 / Faults 22。
- `node --check tests/p1-summary-prefetch.cjs`、`git diff --check` 通过。

增量独立功能/安全合同复审 **B0/I0/N0**，独立重跑摘要 **6/6**：核对真实 native
返回结构、read-tag 与严格 capture 分离、scopeIndex 展开、原四阶段断言保留，以及
负例仍经过生产 transport/decoder。该复审未执行 native、构建、benchmark 或远端 CI，
不替代前述真实并发及后续 canonical。

原 Core job 完整日志 `.p1-ci-48731943110-core.log` 为 **104,026 B**，SHA-256
`6bba6ea6080b528d3deb3985364cc6027ac7214aca313bea1fe02128ba017825`。
红/绿原始输出分别保存在 `.p1-core-summary-prefetch-red.log` / `-green.log`。
首次读取 run 时 Plan、Electron、Faults、UI 成功，Core 失败，Native/Security 尚在执行；
未完成结果不作通过证明。后续精确修复 HEAD 仍须完整 canonical，通过之前 P1 不标为最终验收通过。
本次没有产品文件变更，前述 `f6022f58` 源码、helper、已核对包及性能测量仍对应相同产品字节，
不为测试 fixture 修正重复构建。回滚本次 fixture/规范提交即可恢复本次差异，不触及产品数据。

### e9b86e20 Faults 首个启动失败与观测边界

[run 48737219694](https://github.com/HYJ1817/pi-gui/actions/runs/48737219694) 对应
head `e9b86e20ed6b9683c2293ffc0b08d41a80373c50`，叶记录的合成 merge SHA 为
`8f32c22161afc4b319ed56679e7fe0d8d3adf3db`。Faults 第 **1/22** 条
`node tests/html-artifact-process.cjs` 首先失败：双 Runtime 启动请求 **10004.8121 ms**
超时，套件 **3 passed / 6 failed / 0 skipped**；其余 undefined.id 与 ENOENT 为前置状态
缺失的连带错误，未逐个修改。Faults 组 **0 passed / 1 failed / 21 unexecuted**。

首个实际调用链：HTTP POST **384.864 ms**；非 Git TEMP 项目的四个 Git 进程均以预期
128 退出，末个完成 **905.332 ms**；secure helper spawn 调用 **915.731 ms**，首个
root capture write 调用 **924.893 ms**。截止前 helper 零 stdout/stderr/stage，guardian
未启动；Node 仍处理定时 Git，观察到最大事件循环间隔 **310.503 ms**。不能据此归因
Add-Type、native capture、stdin 丢失或 CI 抖动。

独立只读匹配证明：当前 helper **76,136 B**、原 digest 与所有阶段 replacement 完整
匹配，非观察器陈旧失配；外层 encoded command 因阶段插桩从 **1,348** 字符变为
**6,344** 字符。首 marker 位于 Console 编码、stdin 读取、模块导入和编译之前，然而
PowerShell 可能在首语句前处理整个外层 script block。现有证据不能排除诊断扰动，也不能
证明其为根因。另一独立最小 PowerShell 探针 **4/4**：继承/HTML allowlist 环境、
stdin 打开/结束均完整读取 **101,516 B 首行 + request**；首 marker **339.604–407.773 ms**，
未复现 EOF、假 HOME 或同 stream 双 write 必然阻塞。

本次只修改诊断入口与测试规范：canonical 默认透传原生产 command/helper/request 字节；
内部阶段插桩由 `PI_GUI_HTML_PROCESS_NATIVE_STAGES=1` 显式启用。补记实际 `spawned/error`、
helper 首行及请求 write 返回/完成、drain，并在失败清理末尾补同一有界 timeline。
write 回调参数、严格 `this`、错误与背压语义保留。仍限 **256 IPC / 32 stages**，不记录
路径、PID、payload、错误正文。所有 deadline、断言与产品安全调用链保持原样。
此为获取可区分证据的增量，**不声明 CI 超时已修复**。

本次最终源实测：

- 原版本本地 HTML process **9/9**，双 Runtime 场景 **4089.4502 ms**。
- 默认透明模式 HTML process **9/9、0 skipped、12707.6785 ms**；显式阶段模式
  **9/9、0 skipped、12099.5990 ms**。两种模式都不代表 CI 已通过。
- TEMP 真实 helper 透明性/阶段/摘要拒绝 **43/43**：20 次 capture 后精确读取
  **1044 B**，SHA-256 `cafbaa25c34c4647127891a2ec19b1542fd6a1870feffc1da2bebb0700c891c7`；
  失败协议 stdout 两模式逐字节相等 **163 B**，SHA-256
  `59f689b05380f99f676c1f3dd993e6c8c0417c822f5aec29fcb6246e54445f22`；阶段上限32、
  默认零阶段、未知 bootstrap 原样、错误 helper digest 仍 exit2。
- 独立诊断增量复审 **B0/I0/N0**，真实 Writable/隔离 VM 合同 **19/19**，
  syntax **2/2**、diff-check 通过；复审未跑 native/HTML/build/远端 CI。
- canonical 注册仍 **447 leaves**，未运行本地完整 `npm test`。

完整 Faults job 日志 `.p1-ci-48737219694-faults.log` 的本地保存为 **96,152 B**，SHA-256
`77badd301dd816f8714b51b723c7d3c706fce26c30ce820228330741b9afca4a`。
首次状态快照 Plan/Electron/UI 成功，Faults 失败，Core/Native/Security 尚运行；不据此推断
后三组或 CI gate 结果。普通 `gh run view --log` 因整体未结束拒绝，使用完成 job 的日志 API
保存字节；未轮询 CI。TEMP 专项位于 `pi-native-startup-observation-c6ce211832974380b55102e483d3b2b3`，
独立合同证据位于 `p1-startup-observer-review-b674a01ab56b43a7a74aa2e13b2c0868`。
本次无产品字节变更，不重复构建；此前包与性能资格仅继续绑定 `f6022f58` 产品字节。
回滚本次诊断/规范提交即可恢复本次差异；没有用户数据修改。
