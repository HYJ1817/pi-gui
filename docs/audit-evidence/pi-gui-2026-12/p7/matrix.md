## F-01–F-16 独立安全与数据完整性复核

**原审计 8 个 Blocker、8 个 Important 在下列 Windows 源码定向场景均有修复和通过证据。** 本表未发现原 16 项可证实的复发。表外的传输夹具失败、平台资格及最终完整测试另列，不能据此判定整体代码验收通过。

- 范围为源代码基线 `387e4183bff6cb1e4715e8b0300aa4a6721a5322`，另复核 `a088fc0212b4d8ca99d8bc9728637e134b2b27ec` 的 Bridge 增量。F-01 本次进程载入的是 P7 Git 进程终止调整前的 `lib/git.js`，最终候选的 Git 复测须单独对应。实施顺序按提交，P3 负责服务与资源预算，P4 负责凭据与隐私。
- 历史修复前证据见 `docs/pi-gui-readonly-engineering-audit-2026-12.md:43–170` 及 `docs/audit-evidence/pi-gui-2026-12/reproduction-results.json`。P0 的 `68cabf39` 在隔离夹具上每项复现两次，合计 32/32 次观察到原问题。本轮未重新运行以漏洞成立为成功条件的旧探针。历史逐项核销、独立复审和阶段限制见同目录 `p1-filesystem-acceptance.md`、`p2-persistence-acceptance.md`、`p3-service-stability-acceptance.md`、`p4-credential-privacy-acceptance.md`。
- 当前定向环境为 Windows 11 x64 10.0.26200、固定本地 NTFS、Node 24.22.1。每批使用单独的 TEMP、HOME、USERPROFILE、APPDATA 和 LOCALAPPDATA。仅用本机回环、虚构数据及测试进程。表中命令统一为 `node tests/<套件名>.cjs`，数字按套件自己的用例或断言口径，均退出 0，未报告跳过。同套件重复引用不累加。已核对 `package.json` 的 `test`、`pretest` 和递归入口，定向执行不代表完整 canonical。

| 编号及原风险 | 修复提交与当前代码位置 | 本轮定向证据 | 再引入风险 | 原问题处置 |
| --- | --- | --- | --- | --- |
| F-01 Blocker · Git 撤销未跟踪文件时替换父目录可删除项目外文件 | `83242d5c`、`6c851e07`。`lib/git.js` 的 `gitRestore`、`restoreAllGit` 共用 `applyRestore`，`server/secure-files-native.ps1:885` 由句柄删除 | `p1-git-security` 56/56，:193–206 实际命中最终删除前的父目录替换，拒绝且外部文件与原文件身份、字节不变 | 单项或批量恢复重走路径删除，弱化原目标身份验证 | 已修复 |
| F-02 Blocker · 普通旧会话的原生 ID 可穿越回收站 | `42d32a06`。`server/sessions.js:1284–1290` 仅允许安全 ID，排除 Windows 设备名 | `p1-session-security` 40/40，:175–186 覆盖恶意 header 和保留名。`sessions` 139/139 覆盖合法路径 | 新入口直接将 header 拼入目标名 | 已修复 |
| F-03 Blocker · 项目作用域删除在最后一次身份检查后仍可被换根 | `42d32a06`、`e277031c`。`server/sessions.js:1152–1191,1292–1314`，`server/secure-files-native.ps1:891–894` 校验授权、源与目标句柄 | `p1-session-security` 40/40，:195–209 在最终 writer 前替换 sessions 根或工作区，普通及项目作用域均拒绝 | 仅保留 JS 入口检查或排队后重新获取授权 | 已修复 |
| F-04 Important · 伪造 cwd 的外部 junction 摘要进入侧栏 | `42d32a06`、`f6022f58`。`server/sessions.js:556–607,653–703` 与 `server/session-search.js:223–231,260,315–318` 依赖受控目录及有效读取证据 | `p1-session-security` 40/40，:232、:337–389 覆盖外部目录、混合批失败及缓存。`p1-session-read-contention` 11/11，读取未确认可恢复 | 派生缓存仅按路径命中，或读取失败回退普通文件接口 | 已修复 |
| F-05 Blocker · .pi-gui 链接导致外部配置和生成指令被读写或删除 | `c4e09812`、`7daff5a3`。`server/project-config.js:308–382,584,646,698` 绑定根目录与目标 | `p1-project-config-security` 29/29，:187–220 验证 Classic 读写、生成及清空、Runtime scoped PUT，外部对象不变 | 新增同步或异步保存入口绕过受控目录 | 已修复 |
| F-06 Important · 畸形 Host 在鉴权前使后端退出 | `137d5468`。`server.js:2270`、`server/router.js:200`、`server/http-utils.js:43–71` 统一处理 URL 与请求异常 | `http-boundaries` 259/259，:83–90、:119–124 拒绝畸形输入，覆盖同步异常、异步拒绝和已发送响应，健康请求继续返回 200 | 新 listener 在异常边界外解析 URL，或未返回异步处理结果 | 已修复 |
| F-07 Important · JSON null 触发会话删除进程退出 | `137d5468`。`server/http-utils.js:24–40`、`server/sessions.js:1436–1490` 在字段读取前验证对象 | `http-boundaries` 259/259，:91–115 非对象返回 400，超限返回 413，后续健康检查成功。`sessions` 139/139 | 直接 JSON.parse 后访问字段，或混淆二进制与 JSON 路由 | 已修复 |
| F-08 Important · MCP legacy add 传递明文凭据并在错误中回显 | `666bd506`。`server/mcp-secrets.js:28–91`、`server/mcp-native.js:1214–1226,1316–1362` 共用凭据规则 | `mcp-native` 206/206，:548–599 验证敏感 URL、分离及内联参数拒绝且 runner 调用为 0，CLI 异常无原文，安全引用仍可用。`mcp-config` 45/45、`mcp-import` 14/14、`mcp-market` 72/72 | 新参数、导入或市场预览绕过判定，直接转发 stderr | 已修复 |
| F-09 Blocker · 空间不足可截断清单并被读成空列表 | `655261ad`、`9a44ac55`。`server/projects.js:64–83,173–209` 与 `server/secure-files-native.ps1:512–540` 先核对快照再受控发布 | `projects-persistence` 27/27，:50–151、:311–487 覆盖部分写、ENOSPC、EIO、EBUSY、真实占用、并发、损坏、ACL、丢回包及冷启动 | 异步准备越过所有权检查，直接覆盖或自动重放未知提交 | 已修复 |
| F-10 Blocker · 损坏标题备份失败仍删除唯一原件 | `655261ad`。`server/session-title-store.js:115–191`、`server/secure-files-native.ps1:489–505` 先备份再发布，失败停止 | `session-title-store` 94/94，:337–510 覆盖备份 EIO、EACCES、EPERM、EEXIST、发布失败、重启及重试、原字节和受保护 DACL。`session-title-service` 67/67 | 恢复失败仍清理主文件，或直接信任旧备份路径 | 已修复 |
| F-11 Important · 700 次拒绝使状态响应突破 131072 B | `137d5468`。`server/managed-processes.js:11–13,89–93,161–167` 撤销未启动预留并限制历史 | `process-budget` 9/9，700 次拒绝后状态 340 B，700 次完成后留 64 条、13187 B | 拒绝或异常分支遗留记录，只按条数限制历史 | 已修复 |
| F-12 Important · DOCX 在完整展开后才截断文本 | `137d5468`。`lib/extract.js:61–95`、`public/file-preview/zip-policy.js:75` 先检查 ZIP，再校验解压输出与 XML 预算 | `extract-budget` 14/14，0 跳过，覆盖异常压缩比、伪造长度、XML、文本与嵌套限制，保留合法大文档处理 | 新解析器绕过解压中限额或仅在结束时截断 | 已修复 |
| F-13 Important · 持私有令牌时 permit 可无限积累 | `137d5468`。`electron/browser-agent-bridge.cjs:11–41,89–112` 限 256 条、65536 B、5 秒，消费与失效回收 | `gui-browser-bridge` 4947/4947 断言，5000 次请求接受 256、拒绝 4744，大目标 93 条触发字节限制，另验重放、换代、过期及释放 | 仅限制条数，遗漏取消、消费或目标变更释放 | 已修复 |
| F-14 Blocker · 普通删除跨 await 继续移动旧路径的同名外部文件 | `42d32a06`。`server/sessions.js:1193–1221,1292–1314` 等待后按原授权重验，派发前确认 owner | `p1-session-security` 40/40，:188–194、:210–231 在 currentSessionId 等待期间换父目录或同名文件，保留外部对象 | 异步后使用旧路径，或把新对象当作原授权目标 | 已修复 |
| F-15 Blocker · trash-sessions 自身被重定向至数据目录外 | `42d32a06`、`e277031c`。`server/sessions.js:313,1292–1314`、`server/secure-files-native.ps1:891–894` 独立确认数据根和回收目录 | `p1-session-security` 40/40，:261–301 已有 junction、最终替换、同名冲突、数据根替换、移动后元数据失败 | 信任已存在目录、覆盖同名目标，或丢弃部分成功状态 | 已修复 |
| F-16 Important · 状态及 SSE 携带完整 sessionFile | `666bd506`。`server/provider-auth-sdk.js:455–461,502–513`、`server/runtime-routes.js:63`、`server/rpc-bridge.js:444,1450`、`public/app.js:1165–1168` 暴露 basename 或省略，启动参数只给数量 | `provider-auth` 154/154、`runtime-http` 18/18、`diagnostics` 15/15、`bridge-state-recovery` 基线 84/84，修订后 91/91。重连回放无私有目录，可信重启仍收到定位信息 | 新增事件直接转发内部状态、错误文本或启动 argv | 已修复 |

### 独立复核的边界与额外证据

- **P1 读取与写入。** `secure-files` 58/58。`p1-session-read-contention` 11/11 用例、390 条断言。未改生产代码的并发子进程实测 3 轮请求间发生 3 次追加，0 次失败，最终 944 B，SHA-256 为 `64d4281e0d20779152dc8b5607b0824c291f0766063be77538b712d49ccef490`。原生插桩分支验证连续追加耗尽一次批读和三次重试时，列表、搜索及严格 UUID 查询明确返回 `session_lookup_unconfirmed`，没有伪造空状态或扩大授权，停止追加后恢复。旧阶段 301 次追加是历史记录。P1 早期拒绝合法追加的缺陷修于 `f6022f58`，有限重试与持续争用测试由 `6559b1c8` 分开。C-01/C-02 在该 Windows 范围有回归，Git 工作区已发布而 index 未确认仍可能部分成功，须核对后处理，不能自动重放。
- **P2 故障。** 清单 `projects-persistence` 用例数由历史 13 增至 27，涵盖 P5 异步准备、所有权变更和丢回包。注入的 ENOSPC、EIO、部分写、替换及清理失败与真实 Windows 共享拒绝、同名冲突、受保护 DACL 分开验证。未实际写满磁盘或断电。可写内存映射下的读取未确认与恢复已有证据，写入隔离、完整自定义 SACL、内核 I/O 永不结束、跨卷、UNC、subst、非 NTFS、ARM64 与其他操作系统无本轮资格。
- **隐私和 C-08。** `file-links-backend` 25/25、`external-files` 20/20、`file-links-ui` 51/51。`server/files.js:434,778,844,946,975–1000` 将普通工作区元数据与明确授权的外部文件和原生打开区分开。前者使用相对路径，后者仍可按授权获得必要定位信息。拒绝、撤销、跨作用域、文件对象改变均有负向验证。F-16 约束会话文件路径和启动参数，不推断所有业务响应都不含路径。测试使用虚构凭据和 Pi 响应，未调用真实供应商。
- **Bridge 增量。** 基线 `bridge-state-recovery` 为 84/84。开发中间状态出现旧 Classic owner 事件重新填入观察集，退出 1，未执行完该轮。`a088fc02` 后复测 91/91。`public/tool-observation.js:12–44` 与 `public/gui-browser-capabilities.js:5–16` 在 `public/app.js:849–900` 已校验快照后切换观察实例。相同 run 的新实例清空六类观察，同实例重复 ready 保留，旧实例迟到帧不再补回。`acceptToolEvent`、SSE、审批及消息路由未变，本次隔离结论只涉及观察集。额外内存检查 A→B→A、旧 start/update/end、换代及非工具事件 47/47；`browser` 215/215、`capability` 75/75、`web-access` 66/66、`memory` 235/235、`gui-browser-ui` 30/30、`subagents` 141/141、`mcp-native` 206/206。该层未运行真实桌面。

### 表外发现与处置

**新增 Blocker 0、Important 0、Nit 0，历史测试设施问题 1 项。** 高风险专项有条件通过，完整验收待定。

- **Pre-existing · 已验证，原样复测仍失败。** `tests/secure-files-transport.cjs:46,79–81,265–269` 的 Node 子进程测试在 `6c851e07` 已存在。预期挂起按时拒绝，退出、输出超限及错误帧各自报告约定错误，随后新请求可恢复。原样 `node tests/secure-files-transport.cjs` 首次退出 1，保留尾部仅能确认至少 hang、exit、stderr 三项失败，首次总数未知。另三次原样运行分别 44/47、42/47、44/47，均跳过 0、退出 1。另一次内存计时观测 42/47，单列不计入原样结果。曾有一次 EOF 文件内容未及时满足断言，未单独证明其成因。
- **证据与影响。** `lib/secure-files-transport.js:292–298` 在请求发送前启动计时。夹具把冷启动计入 120 或 150 ms 时限，可在首帧前报 `secure_files_timeout`，掩盖应验证的故障分类。使用同一夹具独立串行启动 20 次，分别发送合法 ok 请求，管道写入至首次响应 96–181 ms，10/20 超 120 ms，5/20 超 150 ms。另一轮计时观测中正常 a、c 请求分别为 174、172 ms。生产 `lib/secure-files.js:106` 为 30000 ms，未据此确认生产超时回归。建议将夹具就绪与有界故障计时分离，并等待完整 EOF 后再判断。保留原故障分类、未知提交及后续恢复断言。上列失败与后续修复复测应共同保留。
- **回退与决策。** 本次独立复核只读取仓库。涉及持久化回退时应停用共享数据目录的进程、完整保留文件和 ACL，核对最后有效 JSON 及 `.corrupt-*` 副本。未知提交先重读。回退 Git 或会话安全修复可能重新引入越界风险，需要重新验证。未在该分工执行完整 npm test、构建、安装、签名或真实模型，C-03 至 C-07 与平台资格由各专项另行核验。合并及发布仍需用户分别授权。
