# P1 文件系统安全与会话操作边界验收材料

> 状态：**开发与本地验收已完成，待 PR 精确 HEAD CI 与人工验收**。本文只记录已经实际验证的
> 事实；canonical 完整证明以当前 PR 精确 HEAD 的 CI 为准。不得把本文件解释为合并、发布
> 或 F-09/F-10 已关闭。

- 目标：关闭 P1 范围内 F-01、F-02、F-03、F-04、F-05、F-14、F-15，并处置 C-01/C-02。
- 明确不交付：P2 原子持久化、F-09/F-10 核销、P3/P4/P5/P6、POSIX/macOS/Linux 资格、合并或发布。
- 基线：`origin/main` = `c14356aefa8f0fa921620144dc28dc708aa0354a`；P0 提交
  `8ca7b5fbc7391f3922d516db0bd1cf22a057b39e` 已确认为其祖先。
- 分支：`fix/p1-filesystem-session-boundaries`。
- 最终 SHA：待提交后填写；本文件所在提交 SHA 用
  `git log -1 --format=%H -- docs/audit-evidence/pi-gui-2026-12/p1-filesystem-acceptance.md` 解析。
- 当前 helper SHA-256：`F292BDF0E5F4C433DC3513DEF010E3D4287554066E495C758FCDA52CA9E47A01`；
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

- `server/sessions.js`：普通与 Runtime scoped 删除分别在 await 后重新捕获 workspace、
  sessions root、bucket、目标、DATA root 和 trash parent witness；删除通过对象绑定 move 到
  `<PI_GUI_DATA>/trash-sessions/<safeSessionId>.jsonl`。native header ID 只是数据，安全
  session ID grammar 才决定回收站 basename；元数据失败在 move 成功后报告为 incomplete deletion。
- `server/session-search.js` / `server/session-history.js`：列表、搜索和历史读取共享同一
  physical containment；`readMany` 失败项不 fallback、不缓存、不重读旧路径；历史消费已授权字节。
- `server/project-config.js` / `server/rpc-bridge.js` / `server/session-runtime.js`：Classic 与
  Runtime scoped 项目配置分别验证读取、保存、`.pi-gui` 创建、generated instructions 更新与清空。
- `lib/git.js` / `lib/git-index.js`：Git restore 中外部 Git 只做有界 reader；tracked 工作区文件
  与 index 分两个有界 mutation 发布：工作区写入把原始 index 对象作为事务内 pinned check，
  stat 刷新在工作区对象重新捕获并与授权字节比对一致后执行，复核 index witness 与授权对象
  identity（`git_index_stale`）。untracked 删除经 `removeSync`。index 保留
  v2/v3/v4、SHA-1/SHA-256 与 REUC；missing parent 仅在证明 tracked restore 后受控创建。

## 3. F/C 项核销表（草稿）

| 项 | P1 目标状态 | 当前证据状态 | 说明 |
| --- | --- | --- | --- |
| F-01 | 关闭 | 已复审关闭 | final writer parent/root/index replacement 正式回归全绿；复审确认关闭 |
| F-02 | 关闭 | 已复审关闭 | 恶意 native ID 与 Windows reserved basename 拒绝；合法历史会话兼容 |
| F-03 | 关闭 | 已复审关闭 | 普通/scoped final writer root/workspace replacement fail closed |
| F-04 | 修复 | 已复审关闭 | 外部 bucket junction 不列出、不搜索、不读取 |
| F-05 | 关闭 | 已复审关闭 | Classic 与 Runtime scoped 均验证 `.pi-gui` / instructions destination |
| F-14 | 关闭 | 已复审关闭 | await 后重新捕获 witness；parent replacement / same-name replacement fail closed |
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

### 当前修复后绿（最终 helper 字节下）

| 套件 | 当前结果 | 日志 | 状态 |
| --- | ---: | --- | --- |
| `node tests/secure-files.cjs` | 37/37，0 failed，exit 0 | `.p1-secure-files-lifecycle2.log` | 已验证 |
| `node tests/p1-session-security.cjs` | 28/28，0 failed，exit 0 | `.p1-fix-session-security.log` | 已验证 |
| `node tests/p1-project-config-security.cjs` | 20/20，0 failed，exit 0 | `.p1-fix-project-security.log` | 已验证 |
| `node tests/p1-git-security.cjs` | 41/41，0 failed，exit 0 | `.p1-fix2-git-security.log` | 已验证 |
| `node tests/git.cjs` | 164/164，exit 0 | `.p1-fix2-git.log` | 已验证 |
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
- 大文件 move 支持流式哈希；mutate/write 的 JSON/base64 输入仍受 8 MiB 请求预算约束，超过必须
  `secure_files_input_too_large` fail closed。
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

## 10. CI 状态

待 PR 精确 HEAD 推送后填写 run URL/ID、event、attempt、head SHA、job 结论与 gate。

## 11. 结论

开发完成：已完成。代码验收：本地与独立复审验收完成，canonical 完整证明待 PR 精确 HEAD CI。
合并许可：未授予。发布许可：未授予。
