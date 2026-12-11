# P3 服务稳定性与资源预算验收

本次基于 P2 合并后的 `d665ecd6ec86d7e878f478d7f93a9ce71ec9333d`，
分支为 `fix/p3-service-stability`。本报告随交付提交保存，最终提交身份由对应 PR 的
HEAD 和 CI 记录解析。基线 main push CI `48768784788`，attempt 1，8 个作业成功。
[基线运行](https://github.com/HYJ1817/pi-gui/actions/runs/48768784788)

产品修复提交为 `137d546887bfb66ad50ca2912de3af7a5cf3aa92`，回归与测试链提交为
`c6202850687eb07dd107ac4adc80b0bfecd9501f`。本地验证覆盖这两个提交的工作区字节，
报告与索引在后续独立文档提交保存，最终完整 CI 覆盖包含报告的 PR HEAD。

按本次任务覆盖 F-06、F-07、F-11、F-12、F-13，以及 Browser C-06、SEA C-07。
原整改计划中的阶段编号保留在历史材料中，本报告采用本次任务定义的 P3 范围。
新增网络行为、依赖和 UI 规则均无。既有 Runtime Registry、Classic/Runtime 身份、
owner/generation、私有 token、nonce 与动作授权继续由原模块持有。

## 实现与预算

| 问题 | 最终实现 | 修复前证据与修复后结果 |
| --- | --- | --- |
| F-06 | `createHttpListener` 处理同步异常、返回 Promise 的拒绝和响应开始后的连接关闭。URL/Host 解析失败固定 400，内部异常固定 500 | 基线 router 的 `Host: [` 抛出 `ERR_INVALID_URL`。HTTP 专项 259/259，实际最终产物异常后继续处理健康请求 |
| F-07 | `parseJsonObject` 统一拒绝 null、数组和基本类型，保留各接口字段契约。超限错误固定 413。正常空对象和二进制上传有独立回归 | 新会话回归在基线读取 `body.id` 时抛出 TypeError。修后 sessions 138/138，JSON 与 body 专项通过 |
| F-11 | 准入失败删除未启动的预留记录。已结束历史最多 64 条、数据 1 MiB、状态 JSON 64 KiB。单进程日志按 JSON 编码后计费，最多 256 行、64 KiB | 700 次拒绝前状态 151,992 B，修后 339 B。700 次正常完成保留 64 条，状态 13,187 B |
| F-12 | 上传复用 `inspectZip`。实际 inflate 分块检查输出、结束状态和 CRC。上传与预览共享 XML 预检，解析前检查文本、节点、属性和深度 | 首轮预算回归 1/10 通过、9 项失败。最终 extract-budget 14/14，附件 77/77 |
| F-13 | Permit 最多 256 条、65,536 B、5 s。消费、取消、过期、owner/目标换代及关闭回收，洪峰返回 busy | 基线保留 5,000 条。修后接受 256、拒绝 4,744。大目标 fixture 在 93 条触达字节预算 |
| C-06 | CDP attachment 使用连接 generation，迟到 enable、stop、setup 错误和旧操作 deadline 只影响所属连接。capture 等待 5 s 超时并绑定 scope/tab lifetime | live-stream 20 个测试、204/204 断言。最终正常沙箱生产链 18/18，4 个 Runtime 清理均确认 |
| C-07 | 目录绑定实际 manifest SHA-256 与 prefix digest。冷物化复用既有原生 writer，完整校验 staging 和 marker 后相对句柄发布。warm 完整核对文件集合、长度和摘要 | 真实 A/B SEA 专项 22/22，包含中断、损坏、并发和目录替换。P2 与最终 P3 产品顺序启动通过 |

进程回收仅选择非活动、`closed=true`、无重启和停止操作的记录。活动和清理未确认记录
继续保留。并发重启 fixture 8 个请求后 active 为 8。新增历史预算只约束可回收记录。
现有进程准入容量继续由既有全局调度持有。

ZIP 硬预算为 4,096 条、单项 16 MiB、总展开 64 MiB、压缩比 200。上传文件上限为
32 MiB。Office 预览保留自身 2,048 条策略并复用同一 ZIP 检查器。
XML 单项 8 MiB、总节点与属性 150,000、深度 100、文本 4,194,304 字符。
DOCX 投影期间再次累计文本长度并拒绝非法嵌套 `w:t`，防止子树文字重复放大。

原生 `capturePage` 缺少取消 API。等待超时后该 WebContents 最多保留一个底层请求，
后续 capture 返回 busy，直到底层完成或 WebContents 关闭。返回的迟到图片经过身份和
取消检查，不会进入替换后的会话。挂起模拟、焦点切换、退出和恢复都有定向回归。

## 定向验证

环境为 Windows x64、Node 24.22.1、Electron 44.4.3、Chromium 152。
写入与故障夹具使用 TEMP。本地执行受影响套件，完整 canonical 证明采用最终 PR CI。

| 命令或现有套件 | 实际结果 |
| --- | --- |
| `node scripts/run-test-group.mjs --validate` | 451 个 leaf，core 363、ui 28、security 28、native 10、faults 22 |
| `npm run test:ci` | 计划、workflow、证据、汇总与发布证明等检查通过，退出 0 |
| http-boundaries / server-security / sessions / body-integrity | 259/259、44/44、138/138、5/5 |
| managed-processes / process-budget / process-tools / process-stop / process-runner | 28/28、9/9、25/25、10/10、24/24 |
| attachments / extract-budget / file-preview-office / file-preview-pptx / file-preview-media-archive | 77/77、14/14、119/119、50/50、44/44 |
| gui-browser-bridge / browser-live-stream / runtime-browser / gui-browser-stop | 4,947/4,947、204/204、134/134、13/13 |
| browser-runtime-tabs / browser-agent-actions | 67/67、25/25 |
| sea-assets / secure-files / secure-files-transport / p1-native-module-resolution / object-assets | 22/22、58/58、47/47、2/2、23/23 |
| projects-persistence / session-title-store / session-scoped-mutations | 13/13、94/94、70/70 |
| p1-session-security / p1-project-config-security / p1-git-security | 40/40、29/29、56/56 |
| project-config / git / modules / planner / skills | 116/116、164/164、129/129、130/130、204/204 |
| runtime-http / worktrees-http / files-terminal / file-links-backend | 17/17、14/14、115/115、24/24 |
| provider-management-http 与 provider-overhaul-backend 合跑 / provider-auth | 71/71、146/146 |
| extension-market / extension-packages / capability-install | 139/139、119/119、83/83 |
| html-artifact-backend / html-artifact-process / message-edit-http / session-change-bridge | 41/41、9/9、12/12、35/35 |
| review-comment-http / candidate-http / logging / review-regressions | 18/18、19/19、33/33、32/32 |

新增 3 个套件已经注册至唯一 npm test 链。已有安全和异常断言保留，超限状态的旧预期
按本次契约更新为 413，并补充状态码与错误码断言。DOCX 旧夹具补上合法文档外壳与
命名空间，原内容断言保留。跳过项不计入上述通过数。

确定性正常文档包含 975,641 B ZIP、1,800,146 B XML、1,800,000 字符。
最终本地运行单文档 208.16 ms，6 个并发上传 486.44 ms。100 次 8,416 B 压缩炸弹
安全拒绝 1.77 ms，RSS 增量 1,101,824 B。整个测量进程 maxRSS 为 250,304 KiB。
正常解析前后 RSS 受 GC 影响，本次差值为负，资源上限结论由预算及故障断言提供。

## 产物与实际运行

`npm run fixtures` 和 `npm run build:app -- --rebuild` 成功，重建 Electron 与 SEA。
`npm run test:app` 为 27/27，`npm run test:exe` 为 57/57。
最终实际产品额外专项 111/111，包含两个最终后端的异常请求、健康恢复、静态资源和 PDF。

| 产物 | SHA-256 |
| --- | --- |
| P2 SEA A | `39f517e24a9890c607bf8b19efb7c34f6e7fa5fe04aa7af6aa5faa8600df06b1` |
| P3 SEA B，148,511,744 B | `a3c43d6e9257a41acea35f972f4f21914b26f1a6659d40d9559370f5136a770c` |
| Electron EXE | `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d` |
| Electron server.cjs | `f270b90a26be781aaf8cad1e80acac2f424c2db86adce671882ba0ead4cf238c` |
| 最终 manifest，948 项 | `622a3cafed947a34e7d32fa4eb82c99d6a4ecf7136439d0121a20fadc82d3381` |
| 原生 helper | `ee0611b4ea6790685f4fd94795b667de606ace146ccc68edba4f403a122dd20e` |

P2 与 P3 实际 SEA 使用同一隔离 TEMP 顺序启动，A 使用旧 prefix 缓存，B 新建上述
manifest digest 目录。B PDF 冷抽取 3,574 ms、缓存复用 117 ms。
实际 A/B 测试专用 SEA 还覆盖不同资源内容、并发 6 路、marker 和文件损坏、超量文件、
目录 junction、中断 staging 与 native 持有父目录后的替换尝试。
18 B 合成资源的冷物化约 1.0–1.4 s，warm 约 4–5 ms。

最终 `node tests/browser-live-electron.cjs --packaged-host --production-app` 为 18/18。
sandbox、contextIsolation 启用，4 个 TEMP Runtime 清理成功，观察 62 个真实画面帧，
A→B→C→D→A 每次恢复各取得 4 个 640×400 帧，源码和包内 Browser 文件摘要匹配。
使用生产 main/backend/renderer、TEMP fake Pi 和本机页面。

长期报告保留摘要，完整本地证据在
`%TEMP%/pi-gui-p3-evidence-ORHb2U/`，其中 `product-proof.json`、
`browser-final/report.json`、`logs/` 可复查。最终 Browser 报告 SHA-256 为
`63b51e1cd2a47292c5496650c1f0e71f580842bc0b3e04091994291a10f491f8`。

## 独立复审与失败处置

HTTP/进程独立复审推动补齐多个接口的 413 映射。附件复审发现嵌套 `w:t` 可重复投影，
stored ZIP 60,000 字符经 75 层变成 4,500,000 字符，已加入拒绝和累计预算回归。
Browser 复审发现旧命令 deadline 可拆掉替换连接，已绑定捕获的连接 generation。
SEA 复审发现 JS 目录检查与写入、递归清理之间的替换窗口，已将冷物化交给既有 native
writer，失败保留未发布 staging。上述问题均修复并经另一 Agent 定向复查。

最后独立集成审查为 Blocker 0、Important 0，实跑 473/473，失败 0、跳过 0。
包含 HTTP、进程、共享 native 和错误映射器自身抛错的 6 项故障注入。

源码 Browser 生产链首跑 D 的 `gui_browser_open` 超时，9 通过、1 失败。
无改动重跑 18/18，最终包 18/18。首次失败和重跑报告均保留，当前证据不能确认其根因。
源码共享 Electron 路径曾退出 `0x80000003`，既有测试按相同摘要复制到 TEMP 后正常沙箱运行。
产物验收曾发现无项目命令丢失添加文件夹提示，已恢复固定安全提示，最终 app 27/27。

PowerShell 测试使用已有固定系统路径与 .NET/native helper，未引入模块自动加载依赖。
本地曾使用不存在的测试文件名而未启动对应检查，随后执行真实入口
`html-artifact-backend`、`review-comment-http`、`candidate-http`，结果见上表。

PR 首轮 CI `48789151910` 的 core 在第 158/363 个 leaf 的 `file-preview-vendor` 失败，
后续 205 项未执行。构建脚本增加 `node:crypto` 后，VM 构建钩子夹具的显式模块白名单
遗漏该内置模块，实际构建顺序断言尚未执行即被拒绝。本地复现相同错误后补齐导入，
完整 vendor 套件 41/41 通过，canonical 计划仍为 451 项。修复保留原有断言，
最终完整证明等待包含此夹具修正的 PR HEAD CI。

## 验收状态、限制与回滚

本地开发、定向和产物验证完成。最终 HEAD 的完整 canonical CI 在独立 PR 上验证，
结果由 PR 与 CI gate 保存。完整 CI 成功前代码验收保持待验证。用户验收后决定合并。

原生 SEA 冷物化资格为 Windows NTFS，缺少该能力时固定拒绝。损坏的完整缓存固定拒绝，
中断留下的 staging 没有可用 marker，后续冷启动可以重新物化。
同用户进程在 warm 校验完成后主动替换资源属于尚未取得原子读取资格的边界。
真实模型、长时间 soak、安装器、签名、ARM64 和其他操作系统未运行。

本次没有持久化 schema 迁移。回滚时回退本 PR 的修复、回归和报告提交并重新构建即可。
P3 缓存以 manifest digest 分目录，旧产物仍能使用自己的资源。清理仅处理经过验证的
应用缓存目录，本次实现没有按路径递归删除失败 staging。
