# P2 持久化与数据完整性验收

基线为 P1 合并后的 `b1dddcdbc9d9f7f3766ac61c47ccb8db4ddfd7a6`。
main push CI 第 1 次运行的 8 个作业均成功，包含 CI gate。
[基线 CI](https://github.com/HYJ1817/pi-gui/actions/runs/48752544572)

本地环境为 Windows x64、固定本地 NTFS、Node 24.22.1。测试数据均在隔离 TEMP
fixture 中。最终完整 canonical 证明以本 PR 当前提交的 CI 为准，本地执行定向套件。

## F-09 项目清单

`server/projects.js` 共享启动、列表、添加、移除和激活的清单校验。在现有工作区
串行化允许修改后，读改写在同一同步段完成。存储提交成功后才切换运行态并重启桥接。
项目接口和依赖登记的会话历史请求能返回固定的存储错误。

Windows 复用 `lib/secure-files.js` 与 `server/secure-files-native.ps1` 的根目录、
对象身份、内容见证和 TxF。文件在同目录独占随机暂存，完整写入并同步，由句柄相对的
原子替换发布，同时保留访问权限。失败撤销事务。提交结果无法确认时返回
`projects_commit_unknown`，重新读取可核对当前状态。POSIX 沿用应用自有数据目录内的
独占暂存、同步、核对快照和同目录改名。

修复前故障套件 **2 通过 / 8 失败**，退出码 1。ENOSPC 把有效清单从 224 字节截断为
0 字节，部分写入后失败只剩 9 字节。损坏清单的 GET 返回 200。修复后正式入口扩展到
**13/13**，退出码 0。

| 故障及竞态 | 结果 |
| --- | --- |
| ENOSPC、部分写入后 ENOSPC、写入 EIO | 三项分别保留原字节、当前列表和冷启动项目及列表 |
| 同步 EIO、替换 EIO、替换 EBUSY | 三项各自返回固定保存错误及原因，保留原文件和列表，冷启动状态相同 |
| 显式回滚不可用 | 故障夹具省略显式回滚，关闭事务后旧清单完整，暂存文件未发布 |
| 真实 Windows 文件占用 | 独立进程拒绝写入和删除共享，保存失败保留旧状态，释放后重试成功 |
| 损坏、读取 EIO、缺失、合法空清单 | 前两项拒绝列表和修改，后两项均能添加首个项目 |
| 重叠添加、移除、激活及两个写进程 | 同一后端保留已完成更新，两个 Windows 进程使用同一旧快照至多一个提交，另一方重读后可更新 |
| Windows DACL | 继承和受保护 DACL 的所有者、组、保护状态和访问规则均保留 |

## F-10 会话标题

`server/session-title-store.js` 在每次实际替换前检查主文件。运行或启动期间遇到损坏
均先发布独立的原字节备份，主文件留在原位。Windows 通过原生句柄复制源文件权限，
再按同目录相对名发布备份，禁止覆盖已存在备份。POSIX 在独占目录中同步并发布备份。
同一实例重试前核对已完成的备份，重启允许为仍存在的原件生成另一份备份。

标题及设置读取或恢复故障返回固定 503。正常会话列表继续使用已有原生标题和首条消息
回退。标题和设置沿用现有数据格式及修订号规则。

修复前扩展存储套件 **64 通过 / 24 失败**，退出码 1。在备份 EIO、权限拒绝及名称
冲突故障后，原实现仍返回空状态或继续保存。修复后存储 **94/94**，服务 **67/67**。

| 故障及边界 | 结果 |
| --- | --- |
| 备份 rename EIO、EACCES、EPERM、EEXIST | 重复读取、重复保存及重启报告恢复失败，保留原件及既有备份 |
| 真实 Windows 同名目标 | 名称冲突保留主文件和同名备份的字节 |
| 备份成功后新文件发布 EIO / ENOSPC | 主文件与完整备份均保留，重复保存和重启仍报告失败 |
| 故障解除 | 原实例可重试，重启读回新标题。运行中损坏保留缓存里最后一次有效的标题与设置 |
| 原生名与发布故障 | 首次受影响读取即报告恢复错误，普通 EIO 下原生改名的修订号连续递增 |
| Windows ACL | 标题备份保留源文件仅所有者可访问的受保护 DACL 及原字节 |

## 验证与复审

| 执行命令或套件 | 实测 |
| --- | --- |
| `node tests/projects-persistence.cjs` / `node tests/session-title-store.cjs` | 13/13、94/94 |
| hotfix / Worktree HTTP / project-config / project-config-scope | 45/45、14/14、116/116、14/14（91 断言） |
| session-title / session-title-context / session-title-service | 11/11、46/46、67/67 |
| ordinary-session-resolver / sessions / session-scoped-mutations / ordinary-session-runtime / modules | 22/22、117/117、70/70（582 断言）、39/39、129/129 |
| secure-files / p1-session-security / p1-project-config-security / p1-git-security / p1-native-module-resolution | 58/58、40/40、29/29、56/56、2/2 |
| p1-session-read-contention / p1-search-cache-refresh / p1-search-prefetch / p1-summary-prefetch | 9/9（296 断言）、11/11（177 断言）、10/10（2064 断言和 10 个响应摘要）、6/6 |
| p1-session-budget | 5 个会话大小、3 个搜索位置、5 个历史读取、8 MiB 批次和缓存恢复通过 |
| `node scripts/run-test-group.mjs --validate` | 448 项，core 360、ui 28、security 28、native 10、faults 22 |
| `npm run fixtures` / `npm run build:app -- --rebuild` | 均成功，重建 Electron 与 SEA |
| `npm run test:app` / `npm run test:exe` | 27/27、57/57 |
| Electron 打包后端和 SEA 现场验证 | 各 5/5。真实共享拒绝、冷重启、解除故障后恢复、相关会话历史错误响应与后端存活 |

Worktree HTTP 在并行本地批次曾遇到 `ECONNRESET`，独立复审者和作者分别重跑均
为 14/14。保留首次失败观察及原断言。

PR #141 的首次 CI 在 core 第 240/360 项停下。项目清单故障套件 12 项通过，
Windows ACL 夹具的 `Get-Acl` 在导入 Security 模块时失败，后续 120 项未执行。
本地禁用模块自动加载复现 12 通过、1 失败。两个 P2 ACL 夹具改用 Windows PowerShell
中的 .NET `FileInfo` 方法，并在禁用自动加载的条件下核对真实文件的所有者、组、
DACL 保护状态和访问规则。修正后本地项目清单 13/13，标题存储 94/94，计划校验
仍为 448 项。该修正只涉及测试和本记录。
[首次 CI 的 core 日志](https://github.com/HYJ1817/pi-gui/actions/runs/48758948355/job/149893842691)

最终打包的原生脚本与源码 SHA-256 均为
`6e9716bf6478d7e04a5f9f33f2c31ff0138a49db00bf7915bed19c36063990ec`。
SEA 可执行文件 SHA-256 为
`39f517e24a9890c607bf8b19efb7c34f6e7fa5fe04aa7af6aa5faa8600df06b1`。
Electron 可执行文件 SHA-256 为
`af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`，
同一应用的打包后端 `server.cjs` 为
`f906f8578c6454e8be1f85976bdf5ad6c82a51e265f1ab3ac3cecc1a89ff5c95`。

独立安全复审核对了原生句柄、清单启动与会话历史错误响应，数据完整性复审核对了
运行中损坏、备份 ACL 和原生标题修订。最终 **Blocker 0 / Important 0**。备份校验
包含已发布对象的暂存 ID 和字节摘要。

| 工程审计 Blocker | 证据 |
| --- | --- |
| F-01、F-02、F-03、F-05、F-14、F-15 | 已合并 [P1 PR #140](https://github.com/HYJ1817/pi-gui/pull/140) 与 [P1 验收](p1-filesystem-acceptance.md) |
| F-09、F-10 | 本次故障注入、定向与打包验证和独立复审通过。最终接受以本 PR 当前提交的 canonical CI 为准 |

## 回滚与恢复

1. 停止应用和使用同一数据目录的后端。复制整个 `PI_GUI_DATA` 到独立位置，
   保留原文件、备份与 ACL。保证各版本在不同时间使用这个目录。
2. 如需回退，按本 PR 的提交历史从新到旧逐条 revert，重新构建后使用回退产物。
   两类主文件沿用现有 JSON 格式。
3. 磁盘或占用原因解除后先重试原操作。保存结果未知时先刷新核对。旧版已损坏的
   清单可从已知有效副本验证 `items` 与 `active` 后，在停机状态恢复。
4. 标题 `.corrupt-*` 保留原字节，Windows 为同目录文件，POSIX 为包含原文件名的
   目录。在副本中检查和提取有效数据，停机后将经验证的 JSON 恢复为主文件。
   `.tmp-*` 是暂存文件，已发布的备份继续保留供核对。

## 平台边界

本次现场资格为 Windows x64 固定本地 NTFS。POSIX/macOS/Linux、UNC/subst、移动盘、
非 NTFS、Windows 自定义 SACL 审计规则、已有可写内存映射、硬件断电和物理磁盘写满
未现场验证。写入错误通过注入验证，Windows 文件占用和名称冲突通过实际 OS 故障验证。
安装升级、签名以及真实 Pi 和模型未运行。
