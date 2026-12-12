# P7 最终工程复审与交付验收

本阶段以已合并的 PR #145 为起点，完成原整改计划 Task 9、Task 10 和前序必要补验。P7 保持一个阶段，交付 [PR #146](https://github.com/HYJ1817/pi-gui/pull/146)，等待维护者最终验收。本报告不授予合并、tag 或发布许可。

原审计的 8 个 Blocker、8 个 Important 已逐项检查当前实现和有效回归，受测 Windows 边界内未见原 16 项复发。P7 另修复工具观察换代与回放、Git 终止收口、后台子代理重绘取消历史导航三个问题族，并修正实际验收中暴露的测试装配和测量时机问题。所有首次失败保留，未删安全断言、跳过故障场景或单独放宽等待掩盖失败。Git guard 随有真实子树证据的产品终止预算调整，另保留明确耗时上界。

| 验收结论 | 当前结果 |
| --- | --- |
| 代码整改 | 约定的生产整改已实现，生产最终提交为 `363a46c593a7bdb9ec1a9fee5c08a399293d642b`。后续为测试与证据提交。完整最终 CI 终态另见下表。 |
| 安全与数据完整性 | F-01–F-16 和本轮受测故障、身份、隔离边界通过。OS PID 复用非原子窗口、SEA warm 校验后同用户替换及未验证文件系统不能据此宣称已消除。 |
| 正常使用 | Windows 11 x64 本地 NTFS、正常 Electron sandbox 的受测核心路径通过。三后台、Classic Files 格式套件、Runtime 文件窄专项及真实 Pi 配合回环模型分别记账。未运行的外部账户和交互逐项列出。 |
| 合并资格 | 待最终同提交 CI Gate 成功及本报告最终独立复核。合并动作尚未获用户授权。 |
| 平台交付资格 | Windows 11 x64 build 26200、本地 NTFS 的未签名本地候选可供本次验收。正式公开发布仍需批准版本、精确 main push CI 和发布流程。 |
| 缺少资格 | ARM64、其他 Windows、macOS/Linux、签名产物、真实外部 Provider/OAuth/市场、最终完整 installer 同字节安装和多小时 soak 均未完成。 |

## 1. 身份、环境和完整测试

开始时已确认 #145 于 2026-12-12 合并，基准为 `387e4183bff6cb1e4715e8b0300aa4a6721a5322`。基准 main push [48959665677](https://github.com/HYJ1817/pi-gui/actions/runs/48959665677) 随后完整成功。Jev 仅参与任务分类和风险判断，实际代码与工具操作由本任务完成。原生工作树创建因宿主当前目录不在仓库而失败，改用 Git 在独立工作树 `pi-gui-p7-final/pi-GUI` 执行，分支 `fix/p7-final-acceptance`，未修改主工作区用户文件。

环境为 Windows 11 x64 `10.0.26200.9711`，固定本地 NTFS，Node `24.22.1`、Pi `1.10.0`、Electron `44.4.3`、Chromium `152.0.7977.130`，i7-13620H、16 逻辑 CPU、约 15.73 GiB 内存。依赖使用本机缓存，未修改全局 npm、Pi core、session schema 或 Runtime/Classic 身份架构。

已阅读 AGENTS、REVIEW、架构、安全、测试、编码、UI 规范、原始审计、原整改计划与 P0–P6 验收。执行使用独立工作树和 subagent-driven-development，功能、安全、并发、生命周期及测试增量均有独立上下文复核。详细意见见 [代码复审](p7/final-code-review.md) 和 [最终测试增量复审](p7/final-test-increment-review.md)。

| 项目 | 提交和结果 |
| --- | --- |
| 最终生产状态 | `363a46c593a7bdb9ec1a9fee5c08a399293d642b`，后续没有生产字节变更 |
| 最终代码和测试 | `156339d11bb67f105fa898af287b30692b471de1`，后续仅本报告及证据 |
| canonical 计划 | `node scripts/run-test-group.mjs --validate`，455 个唯一入口，core 367 / ui 28 / security 28 / native 10 / faults 22 |
| 第一轮 PR CI | [48970026682](https://github.com/HYJ1817/pi-gui/actions/runs/48970026682)，head `1feaaf87`，五组、Electron、计划与 Gate 成功，仅证明该中间提交 |
| 第二轮 PR CI | [48973766880](https://github.com/HYJ1817/pi-gui/actions/runs/48973766880)，head `a88880b0`，core 188 成功、1 失败、178 未执行，其他组和 Electron 成功，Gate 失败。P4D 新生命周期断言错误要求浏览器 smooth 必须异步，已由 `f7fde525` 修正 |
| 最终代码 CI | [48978543256](https://github.com/HYJ1817/pi-gui/actions/runs/48978543256)，head `156339d1`，完整终态待归档，未完成前不认定通过 |
| 文档交付提交 CI | 本报告提交后另核对 PR head、合成提交、Git tree、五组唯一并集和 Gate，最终签核见 PR 正文与 `p7/ci-final.json` |
| 本地完整链 | 实际执行 `npm test`，在 P4D 第 13 项停止，13/14，退出 1。其余本地结果属于定向与累计验证，不称为单次本地整链成功 |

报告无法包含自身提交 SHA。包含本报告的交付提交可由 `git log -1 --format=%H -- docs/audit-evidence/pi-gui-2026-12/p7-final-acceptance.md` 解析，并在 PR 最终签核绑定。正式发布仍须取得发布提交自身成功的 main push CI，PR 合成提交不能替代。

## 2. F-01 至 F-16 闭环矩阵

下表是当前源码复核和本轮定向验证，包含触发条件、最终代码入口、修复提交、再引入风险与证据。完整行号、测试位置、历史红基线及独立复核边界见 [16 项独立矩阵](p7/matrix.md)。行号随 P7 增量移动时以函数名定位。

| 项目与原等级 | 修复提交和最终实现 | 本轮有效回归 | 再引入风险与最终处置 |
| --- | --- | --- | --- |
| F-01 Blocker，Git 未跟踪删除竞态 | `83242d5c`、`6c851e07`；`lib/git.js` 的 `applyRestore`，native helper 按句柄删除 | `p1-git-security` 56/56，最终 writer 前换父目录、目标、worktree/index 指针 | 路径删除绕过见证会重新引入。受测竞态已关闭，外部哨兵身份和字节保留 |
| F-02 Blocker，legacy ID 路径穿越 | `42d32a06`；`server/sessions.js` 的安全 ID 与设备名校验 | `p1-session-security` 40/40、`sessions` 139/139 | 新入口直接拼 header ID 有风险。恶意 ID 拒绝，合法流程通过 |
| F-03 Blocker，scoped 删除 junction 越界 | `42d32a06`、`e277031c`；会话授权、源和目标根句柄 | 同上，最终 writer 前替换 sessions 根及 workspace | 只做 JS 入口校验会复发。当前普通与 scoped 最终写入均拒绝替换 |
| F-04 Important，列表越界读取 | `42d32a06`、`f6022f58`；`sessions`、`session-search` 受控读证据与缓存淘汰 | `p1-session-security` 40/40、争用 11/11、390 断言 | 缓存仅按路径命中或失败降级会复发。混合失败无越界发布，安静后恢复 |
| F-05 Blocker，项目配置 junction | `c4e09812`、`7daff5a3`；`server/project-config.js` 绑定根和目标 | `p1-project-config-security` 29/29 | 新保存/生成/清空入口绕过统一 writer 有风险。Classic 与 Runtime scoped 均有拒绝证据 |
| F-06 Important，畸形 Host 崩溃 | `137d5468`；`server/http-utils.js`、router 统一边界 | `http-boundaries` 259/259 | 新 listener 在边界外解析 URL 有风险。畸形输入拒绝后 health 仍 200 |
| F-07 Important，JSON 非对象崩溃 | `137d5468`；对象校验与异步路由异常收口 | 同上，null/数组/标量 400，超限 413 | 直接解引用解析结果会复发。无进程退出 |
| F-08 Important，MCP 凭据进入 argv | `666bd506`；`mcp-secrets.js` 与 legacy/native 入口共用规则 | native 206/206、config 45/45、import 14/14、market 72/72 | 新参数绕过规则或直接转发 stderr 有风险。敏感请求 runner 调用 0，错误脱敏，安全引用可用 |
| F-09 Blocker，项目清单非原子 | `655261ad`、`9a44ac55`；`projects.js` 快照与受控发布 | `projects-persistence` 27/27 | 直接覆盖、未知提交自动重放有风险。ENOSPC/EIO/EBUSY/ACL/失包/冷恢复验证保留原件 |
| F-10 Blocker，标题备份失败丢原件 | `655261ad`；`session-title-store.js` 先备份后发布 | store 94/94、service 67/67 | 恢复失败仍清理原件会复发。备份失败固定停止，原字节和 DACL 有断言 |
| F-11 Important，失败记录无限增长 | `137d5468`；`managed-processes.js` 撤销预留与有界历史 | `process-budget` 9/9 | 异常分支遗留记录有风险。700 次拒绝后 340 B，700 次完成留 64 条、13,187 B |
| F-12 Important，DOCX 解压预算过晚 | `137d5468`；`lib/extract.js`、ZIP policy 先预算再展开 | `extract-budget` 14/14，0 skip | 新解析器绕过展开中限额有风险。异常比率/伪造长度/XML/文本预算与合法文档保留 |
| F-13 Important，Browser permit 无上限 | `137d5468`；`browser-agent-bridge.cjs` 条数/字节/TTL | `gui-browser-bridge` 4947/4947 断言 | 漏掉消费/取消/失效回收有风险。5000 次仅接受 256，拒绝 4744，另触发字节限额 |
| F-14 Blocker，普通删除跨 await 竞态 | `42d32a06`；等待后重验原授权与 owner | `p1-session-security` 40/40 | 异步后信任旧路径会复发。同名文件和目录替换均拒绝 |
| F-15 Blocker，回收目录 junction | `42d32a06`、`e277031c`；数据根与回收根独立见证 | 同上，含最终替换、冲突、移动后元数据失败 | 信任已存在目录或覆盖目标有风险。保留外部对象与 explainable partial 状态 |
| F-16 Important，状态/SSE 路径泄漏 | `666bd506`；provider DTO、runtime routes、RPC 投影、app basename | auth 154/154、runtime HTTP 18/18、diagnostics 15/15、bridge 最终 101/101 | 新事件直接转内部状态有风险。普通投影不带会话绝对路径，授权动作按契约例外 |

上述数字保持各套件原口径，重复引用不累加。原 P0 对 16 项各两次、32/32 的漏洞复现属于历史红证据，P7 未把“旧漏洞探针成功”当作安全通过。

## 3. P0 至 P6 实际成果

实际阶段标签以验收为准，P3 实施服务稳定性与资源预算，P4 实施凭据隐私，与最初排期分配不同。

| 阶段 | 已落地成果与有效边界 |
| --- | --- |
| P0 | 固定审计身份、32/32 漏洞复现、正确 v2/v3 活动分支 fixture、4689/4689 基准校验与 48 计时样本，建立证据索引。P0 本身没有修复漏洞 |
| P1 | Git、会话、配置与回收目录统一受控读写，授权根、最终对象、目录链和缓存身份核验。纯读短窗允许追加，strict writer 保持最终见证。历史 301 次追加、50/50 压力及本轮 11/11、390 争用断言分别保留 |
| P2 | 项目清单原子发布、损坏标题备份原件保留、commit unknown 不自动重放、冷恢复与 OS 文件占用验证 |
| P3 | HTTP Host/JSON/异步异常边界、进程历史与 ZIP/XML/permit 预算、Browser 连接代次/截图截止、SEA manifest 身份和完整性。历史 A/B SEA 22/22 有独立范围 |
| P4 | MCP 参数凭据拒绝、普通状态/SSE/diagnostics 路径投影、Files 普通 DTO 与原生授权动作契约区分、打包隐私现场 |
| P5 | 授权读取后复用派生解析、字节预算缓存、过期搜索取消、列表 DOM 查找收敛、异步项目准备、历史恢复等待真实 native ready、SEA warm 避免重复 payload 物化。没有减少必须的安全读取，没有实现增量或倒排索引 |
| P6 | 市场线路纯规则与固定连接参数共用、工具观察集和能力投影收敛、复用纯文本 DOM 工厂、清理已证明未用局部函数与变量。生产入口图、动态扩展、Worker 和打包资源保留，未追求固定删行数 |

详细前序记录为本目录 `evidence-index.md`、`p1-filesystem-acceptance.md`、`p2-persistence-acceptance.md`、`p3-service-stability-acceptance.md`、`p4-credential-privacy-acceptance.md`、`p6-code-simplification-acceptance.md`。P5 结果同时见 [PR #144](https://github.com/HYJ1817/pi-gui/pull/144) 与本轮同源性能复核，旧数字不继承为最终状态证明。

## 4. 条件风险与本轮整改

[条件风险独立复核](p7/conditional.md) 保留修前定位和受测平台，下表补充最终状态。

| 项目 | 最终处理与剩余边界 |
| --- | --- |
| C-01 搜索 fail-open | 已修复并验证，根/文件授权失败不降级普通读取；失败缓存淘汰，重新授权后恢复 |
| C-02 Git restore 其他 TOCTOU | 56/56 最终回归覆盖父链、目标、index、linked worktree 指针、失回包与 partial。深层 TEMP 两次 53/56 是夹具 git add 长文件名失败，短 TEMP 全过，不删路径身份断言 |
| C-03 裸 PID 终止 | P7 `4ed5d252` 用原 ChildProcess 句柄探活、已退出不派发、终止期间 root exit 撤销委托。Windows 探活与 taskkill 仍非原子，未制造真实 PID 复用，保持条件性风险 |
| C-04 Terminal/Job | 默认身份 gone/unknown/mismatch 均拒绝 taskkill，source 21/21。当前 Node x64 Job active 2→0，drained/shellExited/ptyDisposed true；默认关闭。其他 Windows、ARM64、签名、Electron/SEA 可选 Job 未取得同级资格 |
| C-05 Git 硬收口 | 修前 kill=false 无 close 挂起，修后首因锁定、单次终止、流与缓冲释放、终止预算 8000 ms、硬收口 8500 ms。真实 tree 红 172/173→179/179、textconv 最终零残留。收口不等于所有 OS 进程已退出，极端终止失败仍有条件 |
| C-06 Browser 迟到命令/截图 | 已有连接代次和 5 秒截图截止，源回归 204 断言、runtime-browser 134/134、真实 Electron 101/101。capturePage 无取消 API，底层未完成时仅允许一项在途 |
| C-07 SEA 缓存 | manifest/prefix digest、marker/集合/长度/hash 校验及安全 staging 发布。当前 SEA 启动/资源通过，历史真实 A/B 22/22仍只证明原探针资源。warm 校验后同用户主动替换无原子读取资格 |
| C-08 Files 隐私 | 普通 metadata 无绝对路径，授权 reveal/open 所需路径按契约例外，25/25 backend。当前 Classic 132/132 与 Runtime 文件窄专项分别通过 |
| P1 争用与持续追加 | 有限并发读成功与持续失效拒绝各自验证。四读原 witness、不重新捕获、零 raw 发布、session_lookup_unconfirmed 和安静恢复均保留；未把 unknown 映为零结果成功 |
| P2 故障恢复 | 本轮清单 27/27、标题 94/94，ENOSPC/EIO 注入与真实占用、名称冲突。未做硬断电、真实磁盘写满、自定义 SACL/既存可写映射资格 |
| P4 多会话与释放 | 三后台完整 owner、切换/Stop/重发、冷热清理通过，四 Browser Runtime 120 秒与收起 30 秒 soak 有界。多小时运行仍未验 |
| P5 同步等待与索引 | 当前项目激活 2406 ms 中位数，最大 loop delay 1425 ms，列表/搜索仍读原安全窗口。已确认非阻断性能限制，1000 行渲染长任务约 489 ms。增量和倒排索引仅记录后续价值，不作为本阶段开发要求 |
| P6 bridgeInstance 复用 run | `a088fc02` 清空六类观察，`da452d2c` 在去重前暂存有界工具回放，经权威 ready 快照确认再恢复，旧实例不复活。101/101 |
| 历史定位被后台重绘取消 | `363a46c5` 修复已确认的历史 Important。每容器显式导航意图保护首帧窗口，目标到达、scrollend、用户滚动、目标移除或清空时释放，正常贴底保持。P4D 14/14、独立生命周期 17/17 |

P7 开发中引入的 Git 1 秒终止预算真实留下 inner Git/sh/两个 Node，共 4 进程，独立审查 Important 已修复。改用现有 Terminal 8 秒预算是修正新产品预算，保持测试原安全性质。synthetic guard 随硬截止调整并增加耗时上界断言，真实零残留检查保留，未以超时放宽来掩盖残留。

## 5. 功能与真实桌面矩阵

本轮写入均为独立 TEMP fixture。正常 sandbox 的观察 bootstrap 仅改 TEMP manifest 入口，main/backend/preload/public 保持原字节。另有未修改 manifest、无 debugger 的 18 秒启动探针，确认保护 renderer 存活，退出由 tracker 终止 8 个身份且零残留，该探针只证明启动和保护状态，不计完整功能或正常自然关闭成功。

| 请求覆盖项 | 实际证据与未验证部分 |
| --- | --- |
| 新建、打开、切换、历史恢复 | 最终三后台冷 49 条、热 8 条，正常 UI 新建、短/长历史、A→B→A、重启恢复同 native session 与新 owner。分页/分块/书签另由 P4D 源与真实 Chromium 14/14 |
| 搜索、命中、滚动 | 原生输入、真实生产 debounce/HTTP、精确 metadata/snippet 和命中定位，两个及三个后台运行时可用，真实 wheel、用户位置保留 |
| 重命名、归档、删除 | 当前安全与业务源码回归，包含 await 后身份再验、冲突及恢复。未在最终包另做完整三项人工交互，不以源码回归冒充桌面全通过 |
| 编辑后重发 | message-edit 服务/HTTP/UI canonical 回归，最终三后台 Stop 后普通重发 quick 成功。可选真实 Pi 编辑和编辑 Electron 驱动本轮未运行，最终包完整“编辑旧消息后重发”人工路径未单独运行 |
| 模型、思考等级与默认模型 | 真实 Pi 1.10.0 配合本机确定性模型 37/37，默认草稿不启动 Runtime、首次发送、切换/读回、失败恢复、快速操作守卫与等级确认。无商业账号 |
| 多会话并行 | 三 conversation/runtime/session 互异、九字段完整 owner 保持，后台不阻塞原生输入，单次输入确认+绘制 32.562 ms，逐个输出无另两条 session 文本，停第三另两条继续运行、第三重发成功 |
| 运行中项目切换与资源 | 真实项目菜单 A→B→A、历史/搜索/Files 可用，冷热各观察 12 个进程身份，自然退出 residual/unknown/terminated 均 0 |
| Files | 最终 Classic 正常沙箱 132/132，746 public 字节一致，15 个进程身份零残留；文本/Markdown/HTML/PDF/Office/媒体/归档、授权、引用/附件、焦点/懒恢复/布局。Runtime 带完整 conversation 与 cwd 读 fixture.txt 单独通过。原生外部 grant 对话框、完整 Runtime 格式套件未验 |
| Git Changes/Diff/Restore | 最终 Files 套件保持真实 diff，源码 Git 179/179、安全 56/56、真实超时子树零残留。最终包 UI Restore 完整授权操作未另跑 |
| Terminal | 打包正常 sandbox 38/38，真实 ConPTY、输入/REPL/Ctrl+C/ANSI/cursor/alt-screen/resize/多 tab/KeepAlive 和退出清理。可选 Job 的打包资格另列 |
| Browser | packaged-host 101/101，真实 Chromium 连续帧、工作台/小窗、遮挡/收起/换代与释放，四 Runtime 页面和工具流 120 秒 soak、收起 30 秒。最终 Files 套件也验 Browser/PTY 连续性 |
| MCP 配置、调用与市场 | native/config/import/market/security/观察 canonical；无真实远端 MCP 服务、外部市场网络或账号验证，不把虚构 CLI/响应当真实服务 |
| Skills、扩展、子代理 | canonical/公开 hook/真实 Pi 本地工具执行与子代理 UI 91/91，P4D 使用真实 store→draw。外部包市场安装和真实多代理商业任务未验 |
| Provider/API Key/OAuth | inline key、持久化和脱敏、发现/认证边界在 canonical。无真实账户/API Key/OAuth 授权流程或付费调用 |
| Planner、上传、文档 | Planner canonical；最终附件打包 38/38，实际 Electron/SEA 上传解析；Classic Files 文档格式真实包。Planner 端到端人工批准未另验 |
| 动效与视觉 | 真实 Pi 37/37含思考/执行步骤/三会话 orbit/减少动态效果，深浅/1320与700宽有图。P4D修复滚动竞争，无CSS/Token/UI改版。Files矩阵含焦点、弹层、最大化/窄窗与滚动；全部设置页字体/玻璃透明度组合未穷举 |
| 更新/安装/重启 | 当前 installer/portable 构建；隔离旧 TEMP 0.36.0→0.36.1 61/61，篡改与重试6/6，七个 updater源码 hash 与当前一致。当前完整 installer 未同字节实际安装，签名与外网下载未验 |

三后台细节、驱动与失败修正见 [三后台报告](p7/triple-final-report.md)，Files 切换就绪诊断见 [Files 诊断](p7/files-diagnosis.md)，更新链证据见 [SEA/更新调查](p7/sea-update-investigation-final.md)。代表截图包括 [Runtime 文件与三后台](p7/screenshots/p7-runtime-files-three-running.png)、[三后台搜索](p7/screenshots/p7-search-three-running.png)、[Files 格式](p7/screenshots/office-docx.png) 和 [窄窗背景动效](p7/screenshots/motion-background-light-narrow.png)。它们是实测截图，不是产品改版。

## 6. 性能和资源

复用 P5 正确 v2/v3 活动分支 fixture，每文件 65,536 B，100/400/1000，每操作 n=5。安全基准 `d7be1094` 与当前各 60/60 语义有效，fixture 3/3、响应和读取 12/12 cell 相同，有效来源 17/17 对照归档、固定提交和当前磁盘一致。详细 CPU、RSS、native 字节、原始 hash 和失败记录见 [性能报告](p7/performance-final.md) 及 [机器可读结果](p7/performance-summary.json)。

| 操作 | 100 基准→当前 ms | 400 基准→当前 ms | 1000 基准→当前 ms |
| --- | --- | --- | --- |
| list cold p50 | 119.042→90.670 | 896.478→1203.075 | 1701.684→1679.025 |
| list warm p50 | 118.187→83.869 | 901.052→970.732 | 1724.579→1902.948 |
| search cold p50 | 297.524→184.452 | 2392.786→2108.630 | 3904.550→3459.890 |
| search warm p50 | 436.568→219.301 | 1792.489→1736.182 | 3807.630→3331.746 |

1000 会话 list 原生窗口读取 65,536,000 B，search 为 115,867,648 B，包含所有摘要与既有 48 MiB 正文上限。缓存减少派生解析，当前安全验证读取仍必须执行，native 窗口字节不是物理磁盘 I/O。

renderer 正常 sandbox 15/15，测前后357/357 hash稳定，100/400/1000 render p50 为13.4/187.1/483.6 ms，click→paint 为41.2/220.7/574.7 ms。1000行长任务中位数489 ms、最大513 ms。Runtime各操作n5共60/60，后端health 797.816 ms、new ready3792.744 ms、model read326.795 ms、resume2383.449 ms、history first/repeat44.928/43.579 ms、open-history3284.686 ms、project2406.267 ms。三后台health/list0.972/42.310 ms，open/project最大loop delay1235.223/1425.015 ms如实保留。

CPU和RSS分后端Node/helper列在性能报告，1000 search当前Node边界RSS最大434.348 MiB，不当峰值或泄漏结论。全机CPU p50基准/当前41.843%/39.664%，可用内存最低0.930/1.595 GiB，负载与缓存顺序不相等，因此不计算提升倍数，不将差值断言为回归或优化收益。n5不足可靠P95/P99。

当前完整包冷/热启动只报告单轮实际时序，非冷磁盘分位数。四Browser Runtime 120秒流与收起后30秒有界，三后台冷热进程清理零残留，不替代多小时稳定性。P5的增量/倒排索引仍有后续价值，本轮不扩展开发。

## 7. 代码规模与架构治理

沿用P6 Git blob分类、LF归一与二进制不计行算法，先复算P6 `6559b1c8`，metrics/byLanguage/byDir逐字段一致，4327个blob。固定P7 `a88880b0` 的生产与后续测试/文档提交生产相同。统计脚本、blob OID与分母见 [规模报告](p7/size-final.md)。

| 类别，文件/物理行/LF字节 | 原审计68cabf39 | 安全基准d7be1094 | P7生产状态 |
| --- | --- | --- | --- |
| 生产，xterm单列 | 708/204155/35148776 | 715/207840/35408322 | 718/207970/35418008 |
| JS/CJS/MJS | 613/181363/8879323 | 619/184004/9050269 | 622/184134/9059955 |
| CSS | 40/17026/665794 | 同左 | 同左 |
| tests，排fixtures | 632/222595/14448155 | 647/229153/14888107 | 651/230619/14982596 |
| fixtures | 153/22905/1837617 | 156/23192/1853788 | 156/23223/1856454 |
| scripts | 33/6158/308708 | 35/6638/347269 | 42/9281/567403 |

vendor 17文件/3130行/579146 B始终保留生产，xterm6/407/356933单列。P6相对其基准净减259行/10917 B，P7因修复与回归增加代码，未以删行作为目标。server/app/main继续是组合和生命周期入口，Registry/Classic权威不变，工具观察是有界派生展示，不参与权限。没有新依赖、全量重构或技术栈迁移。

## 8. 构建、产物和身份

执行过 `npm run build:app -- --rebuild` 和 `npm run build:exe`，最终生产变更后又完整重建Electron及内含SEA。`build:exe`会清理staging，因此最终Files专项前恢复build:app staging，未修改已验证生产字节。最终app 27/27，SEA独立环境57/57；此前同包55/57的启动失败未保留足够原始state，根因未确证，不能用后续成功追认已修复。

| 产物 | 字节 | SHA-256 |
| --- | --- | --- |
| `build/Pi GUI.exe` | 148520960 | `69115b161d764312caa4b8502a92e6cf4e3e0122d483210c8e22dfea49289fb6` |
| `build/server.cjs`，与Electron后端相同 | 4819550 | `bb8a3708de07b5caa8753d76c3a7d35f53cd91cb1a1b93e86e81e381108c8ee2` |
| Electron宿主`Pi GUI.exe` | 246324736 | `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d` |
| `Pi-GUI-Setup-0.36.0.exe` | 138772113 | `0b5f349a32a25c52629421aaa946eee486bd58103874de1136bcfe8cb0e689e3` |
| `Pi-GUI-0.36.0-portable.zip` | 186091332 | `a5c24d56e66f78245b7777fc2e2e8c0f2ce78a37cd52bc52f2e7cb65ebe5783f` |

整包1066文件/393822347 B，746 public逐个对源码相同，56桌面CJS对源码相同。SEA sidecars 23文件/2454778 B。完整路径、逐文件摘要和整目录manifest digest见 [产物清单](p7/artifact-manifest.json)。Electron宿主hash稳定不能单独证明resources新旧，SEA也必须随带`build/node_modules`。版本0.36.0沿用仓库现值，只是本地候选名称，未生成tag或正式Release。

native helper/node-pty、Browser/Terminal/Worker/扩展、PDF字体/CMap/WASM等按现有包检查及Files字节专项验证。Liberation对应源码未决依现行字体文档为非阻断警告，未擅自改成新发布硬门禁，缺失/损坏/身份漂移仍按原校验拒绝。

更新专项复用TEMP历史两包，七个updater生产文件7/7 hash相等，真实NSIS/Session下载/WM_CLOSE/armed/backend退出/新进程/数据持久化61/61，完整篡改和重试6/6。其证明限更新逻辑，当前完整installer只构建成功，未实际安装同字节最终包。默认`installer-check`会写真实用户默认安装和注册表，本轮没有运行该入口，也没有写用户真实安装目录。

## 9. 支持与未验证平台

| 范围 | 本次取得资格 | 不作扩大结论 |
| --- | --- | --- |
| Windows11 x64 build26200、本地NTFS | 源码故障/安全、Electron正常sandbox、SEA、包资源、三后台及本地候选交付 | 其他Windows、ARM64、签名、正式发布 |
| 默认Terminal | 源码身份拒绝与打包真实ConPTY38/38 | taskkill原子身份绑定 |
| 可选Windows Job | 当前Node x64真实2→0，默认关闭，不支持开启时spawn前拒绝 | Electron/SEA可选Job、其他build/签名/ARM64 |
| macOS/Linux/POSIX | 本轮无现场资格 | 不能从源码分支存在推导功能支持 |
| UNC/subst/跨卷/移动盘/非NTFS | 敏感能力按原设计受控拒绝 | fail-closed不等于完整使用资格 |
| 外部账户与服务 | 无真实付费Provider、API Key、OAuth、远程MCP或市场资格 | 不以fixture/CLI accepted代替真实外部服务 |

## 10. 遗留问题、影响与失败样本

| 等级/状态 | 事实、实际影响和处置 |
| --- | --- |
| Pre-existing条件风险，未证实实际误杀 | Git与Terminal identity→taskkill非原子窗口，Job未全平台资格。已缩小窗口并验证拒绝分支，不能写成原子消除 |
| Pre-existing性能限制，非本轮新增Important | 大库列表/搜索仍需安全读取；1000行约489ms长任务、项目切换最大约1.4s loop delay。三后台可继续输入/检索，未可靠复现持续不可用或泄漏。索引后续优化不阻断本阶段 |
| 未验证 | 多小时soak、物理断电/写满、既存可写映射、自定义完整SACL、其他文件系统/平台、真实外部账号、最终完整installer安装。发布范围须据此限定 |
| 原始安全失败均已修 | 旧F01–16及已确认争用/持久化缺陷有对应当前回归。未用PR合并或旧CI单独认定关闭 |
| P7产品问题均已修 | 桥接旧观察/有效回放、Git无close收口及开发中预算残留、历史导航被后台重绘取消，各有红绿与独立复审 |
| 原样SEA55/57 | bridge error/piRunningfalse，原临时数据清理后缺原始state，根因未确证。当前字节独立环境57/57和app27/27分开记录 |
| 标准desktop第二次冷启动不完整 | 中间最终包标准2次中1次22ops，另一次0ops/no observer report，tracker回收6、零残留。无确证产品根因，不追认通过。随后正确三后台窄专项完整冷热一轮通过，不抹除该失败 |
| 测量首轮少读 | baseline400 warm search少128×64KiB而中止，后续一次两端各60/60全语义有效。原因未确证，失败不纳入有效性能比较 |
| 更新旧fixture网络边界 | 旧global fetch拦截漏掉Session路径，原180秒失败缺完整网络记录，不能追认从未尝试官方连接。受控复现官方URL在调用前被guard拒绝；修后只将精确asset映射回环，其他非回环全部拒绝，无真实账户或付费模型 |

其他失败与修正包括传输fixture冷启动超过120/150ms、PTY同步CIM后ECONNRESET、Files过早Classic操作被合法导航退休、P4D动画缓存测量时刻和即时smooth断言、三后台TEMP选择器/BOM/装配错误、首轮更新watcher顺序未完整观察。详细日志与SHA索引在 [本地证据索引](p7/local-evidence-index.json)，失败保留在TEMP且摘要入库。后续成功不作为首失败已确定根因的依据。

## 11. 审查统计与合并门槛

原审计为8 Blocker/8 Important，F矩阵受测原问题全部关闭。按桥接观察与回放、Git生命周期、阅读导航三族合并去重，P7已确认3个产品问题族，分别包含`a088fc02`旧实例观察与`da452d2c`有效回放、历史无close收口与开发中新增过短预算、`363a46c5`历史定位竞争。每族均已修复并独立复核，未解决Blocker0/Important0，Nit0。独立审查单独记录过的Git预算与桥接回放Important属于前两族，不重复累加。测试设施问题、未验证项与条件风险不冒充已确认新增安全缺陷，历史Important按P1后续记录与本轮证据逐项说明，未自动延期。

REVIEW中的人工审批、CI、测试与独立审查各自独立。只有最终提交完整canonical与Gate成功、报告独立复核完成，才可提出合并验收。用户当前只授权P7提交和PR，未授权合并/tag/发布。最终PR签核记录应列head、merge ref、tree、run/attempt、各组数量/skip、Electron与Gate。

## 12. 回滚与恢复

代码按逆序撤销P7测试适配、`363a46c5`阅读位置修复、`4ed5d252`Git生命周期和`da452d2c`/`a088fc02`观察修复，重新构建并复验对应层。测试与证据可独立保留。没有用户schema迁移、新索引或凭据格式迁移，不能为了回滚删除真实会话/配置/缓存。

恢复真实数据前先关闭所有持有该目录的应用进程，在副本保留JSONL、项目清单、标题主件、`.corrupt-*`和ACL并核验最后有效JSON。commit unknown先按已授权端点重读，不自动重放写入。标题备份失败保留唯一原件，项目恢复校验items/active，回收站partial保留实际移动证据。恢复应用时整体恢复已知有效resources及SEA sidecars，不能只替换稳定Electron宿主EXE。回退安全writer可能重新引入原风险，需重新核验。

## 13. 最终发布资格

代码整改已形成可审查提交；安全和数据完整性在受测Windows边界有逐项证据；核心正常使用和并发真实桌面具备本地验收依据。最终完整CI未终态前，整体验收和合并门槛保持待验证。CI完成后应更新本节和PR签核，不把历史成功继承给新提交。

Windows11 x64本地NTFS的未签名候选可交付本次验收。正式公开发布尚未获授权，且最终完整installer同字节安装、签名、精确main push CI及未验服务/平台仍需按实际发布范围处理。其他平台保持未验证，不阻止已完成Windows本地候选交付。所有产物和报告保留在P7独立工作树，PR保持打开等待维护者决定。
