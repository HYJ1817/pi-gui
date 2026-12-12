### 条件性风险与运行时复核

对照原审计第 171–184 行及 P0 evidence-index 第 164–175 行。源码行号基于 `387e4183`，后端换代复测基于 `a088fc02`，Git 修复另列。p1-git-security 短 TEMP 复测在 Git 进程修复工作区进行，未绑定最终提交。Windows 11 x64 build 26200、Node 24.22.1，以下短名均为 `node tests/<短名>.cjs`，数据仅用 TEMP 与回环。历史验收不代替当前产物。

| 项目 | 结论 | 实现、复核证据与边界 |
| --- | --- | --- |
| C-01 搜索路径 | 已修复 | `server/session-search.js:222–242,385–420` 要求文件、根身份，批读失败跳过并淘汰，不降级重读。p1-session-security 40/40，337–390 行覆盖末次替换、无法解析、混合批失败和重新授权。 |
| C-02 Git restore 竞态 | 受测变体已修复 | `lib/git.js:842–860,931–977,1026–1033` 以源、目标、指针、index 见证和锁约束最终原生写入；`tests/p1-git-security.cjs:180,260–274,356–367,506–525,627–659` 注入父目录、工作区、index、关联 worktree 指针替换。p1-git-security 短 TEMP 56/56。深层 TEMP 首轮 53/56，复跑确认 417–422 行 index v2/v3/v4 的长文件名夹具在 git add 报 Filename too long，尚未进入产品恢复路径。未修改断言。 |
| C-03 Git 裸 PID | 历史缺陷，修复结果见 Git 专项 | `lib/git.js:134–145,182–193` 修前注入已 exit、exitCode=0、管道未 close，10 ms 后仍发起一次 taskkill。注入异步 ENOENT 触发未捕获异常。未制造 OS PID 复用，不能据此声称实际误杀。 |
| C-04 Terminal | 身份拒绝已验证，非原子窗口及跨平台资格待验证 | `server/terminal-process.js:179–254,287–295,313–349`、`lib/process-identity.cjs:179–187`。模拟 gone、unknown、创建时间不同、镜像不同均 0 次 taskkill，匹配仅 1 次；默认模式 terminal-source-check 21/21，含真实哨兵。首次捕获前或校验后发生 OS PID 复用仍可能误杀，未证实实际发生，不能按误报或已关闭处理。可选 Job 的独立证据见下。 |
| C-05 Git 硬截止 | 历史缺陷，修复结果见 Git 专项 | `lib/git.js:158–227` 修前模拟 kill=false 且无 close，timeout=10 ms 后观察至 200 ms 仍 pending；stdout 超限又超时会重复请求 taskkill 2 次。风险为请求挂起、资源滞留。 |
| C-06 Browser | 已修复 | `electron/browser-agent.cjs:60–71,209–228,290–303` 绑定连接代次，`electron/browser-runtime-host.cjs:376–394` 截图 5 s 截止并复核生命周期。browser-live-stream 20/20 用例、204/204 断言，runtime-browser 134/134，覆盖旧 stop、deadline、挂起截图、busy 和迟到图片。原生 capturePage 无取消能力，底层未完成时同一 WebContents 仅允许一项在途。 |
| C-07 SEA 缓存 | 身份复用已修复，当前真实产物另验 | `lib/assets.js:89–119,137–200` 目录绑定 manifest 和 prefix 摘要，校验 marker、文件集合及字节。p5-assets-cache VM 10/10。P3 验收第 90–94 行的实际 A/B SEA 22/22 是历史记录。warm 校验后同用户主动替换仍无原子读取保证。 |
| C-08 Files | 普通 DTO 已修复，授权动作例外符合契约 | `server/files.js:434,723–778,844,946`、`docs/security.md:1049–1050,1091`。file-links-backend 25/25，174 行拒绝普通 metadata 绝对路径，317–319 行保留授权原生动作所需路径，445 行起验证跨作用域拒绝、撤销与身份变化。 |

**终端分层**。terminal-job-object 10/10 为模拟与 staging 检查。另在 TEMP 校验并复制仓内 x64 预编译件（SHA-256 `fe61108b40fcf0c1172d6e193f482e6ef2e0d9b1a447468b6a1eb7c67ca80271`）和 node-pty 1.1.0，使用 resolvePtyOptions 与 defaultKillPty 运行 cmd 和本机回环 ping。Job 已绑定，activeProcesses 2→0，drainedVerified、shellExited、ptyDisposed 均 true，lostEvents 0。仅此主机 Node 实测。默认关闭，显式开启而不支持时在创建 shell 前拒绝。`vendor/node-pty-job/src/win/conpty.cc:419,1182,1228,1257` 限定 26200、创建时关联、恢复前核验。未据此核销其他 Windows、ARM64、签名、Electron 或 SEA 的 Job 资格。files-terminal 首次 1098 行遇 Node fetch bad port，原样重跑 115/115。

**SSE 与进程回收**。`server/sse.js:65–89`、runtime-events 14/14，慢客户端断连、超帧、队列、回放顺序、关闭及恢复通过。runtime-registry 77/77，另含刷新回归 15/15。bridge-state-recovery 首轮在换代复用运行号时保留旧工具观察，`a088fc02` 后 91/91。`server/managed-processes.js:83–99,109–133,157–167`、managed-processes 28/28、process-stop 10/10、process-budget 9/9。700 次拒绝后状态 340 B，700 次完成保留 64 条、13,187 B；未确认清理继续计入活动数。未以历史裁剪推断 OS 进程已退出。

**历史 Important**。P1 验收第 1577–1579 行覆盖更早未解决记录。I-01 / I-READ-INTERFERENCE 已按读写并发修复，历史 301 次追加无失败、原压力 50/50。I-PERF-01 按用户调整的合理安全开销口径在 P1 本地关闭，未据此宣称无延迟或 100 倍提速。当前复核未代替性能矩阵，也未批准任何延期。
