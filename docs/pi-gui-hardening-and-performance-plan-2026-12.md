# pi-GUI 加固、性能与架构整改计划（2026-12）

> 2026-12-10 P0 修订。输入：[原始审计](pi-gui-readonly-engineering-audit-2026-12.md)、[修订前计划](audit-evidence/pi-gui-2026-12/original-remediation-plan.md)。当前事实与动态复现以[证据索引](audit-evidence/pi-gui-2026-12/evidence-index.md)为准；旧审计不是新 HEAD 的动态证明。

**Goal:** 建立可信证据，串行关闭文件系统与数据完整性风险，再处理容错、隐私、资源、性能与架构收敛。

**Architecture:** 保留组合根、Runtime Registry、Classic/Runtime 身份、owner/generation、safe-path 和现有授权。复用生产工厂、依赖注入与 canonical 链；不新增权限、状态或测试体系。

**Tech Stack:** 现有 Node.js HTTP、ESM/CommonJS、TEMP fixture、Windows junction、npm canonical、Electron/SEA。

## 串行顺序与门槛

| 阶段 | 范围 | 退出证明 |
| --- | --- | --- |
| P0 | 基线、故障复现、性能测量、计划与验收机制 | 证据可复查，缺口明确，PR 等待人工验收；不代表漏洞关闭 |
| P1 | 文件系统、会话、回收站、项目配置、Git；F-01/02/03/04/05/14/15 | 下列安全性质与独立回归，不能以增加一次检查宣称消除竞态 |
| P2 | 原子持久化与恢复；F-09/10 | 与 P1 一起核销原审计全部 8 个 Blocker |
| P3 | HTTP、MCP 凭据和隐私；F-06/07/08/16 | 进程存活、秘密不进入 CLI/错误、投影负向回归 |
| P4 | 资源、进程生命周期和剩余条件风险；F-11/12/13 | 有界资源、终止/恢复证明，未验证平台继续登记 |
| P5 | 性能优化 | 正确结果语义、可重复服务与端到端测量，无预设倍数目标 |
| P6 | 代码精简、架构收敛和防回归规范 | 入口/打包/动态引用及行为证据，不按删行比例验收 |
| P7 | 完整测试、跨平台与实际产物 | 精确 SHA canonical、正常沙箱、包内现场、平台资格分别交付 |

不拆 A/B/C 子阶段，不从 P0 自动进入 P1。P1/P2 结束逐项核销 **F-01、F-02、F-03、F-05、F-09、F-10、F-14、F-15**：每项有修复提交、修复前后证据、canonical 回归和独立安全审查；源码检查、待验证或未关闭变体不能计入“8 Blocker 已关闭”。其余安全发现和 Important 仍依 REVIEW 单独处置。

## P0：基线与复现证据

**Files:** 本计划、原审计、`docs/audit-evidence/pi-gui-2026-12/`、`tests/audit-p0/`。

1. fetch origin/main，记录两个 SHA、相关差异与准确 CI；独立 worktree，原目录未跟踪输入保留，保存 digest 和修订前计划。
2. 为 F-01 至 F-16 建立独立 TEMP 探针，记录实际状态、触发点与限制，条件风险不冒充复现。
3. 用正确 Pi v2/v3 活动分支测量 399/400/401/1000；摘要/正文 IO、缓存与事件循环分开计量。
4. 执行 `node scripts/run-test-group.mjs --validate`，核对 leaves/分组/重复/遗漏的准确范围；运行必要定向设施验证。
5. 独立功能和安全/故障审查，确认零产品 diff，再按本任务授权 commit/push/PR；停在人工验收。

命令：`node tests/audit-p0/run.cjs --case F-01`；全部重复：`node tests/audit-p0/run.cjs --all --repeat 2`。P0 已知缺陷探针独立执行，不进入正常 canonical，这是本次任务的明确例外。退出 0 表示指定缺陷已被观察到，2 表示存在待验证/未复现，1 表示设施错误，均不证明产品安全。后续修复对应问题时，改为严格断言安全性质成立，纳入 `package.json` 唯一 canonical 链，保留修复前红、修复后绿；不能长期以漏洞成立作为 gate 成功条件。

每项 fs 注入在独立子进程，HTTP 崩溃再隔离于内层子进程。所有写入及项目外 sentinel 都在唯一 TEMP 内，原始日志不进仓库。P0 不运行完整 npm test、不构建产物、不下载依赖、不调用真实 Pi/模型；只读上游源码核对不成为测试运行依赖。

## P1：文件系统、会话和 Git

**边界:** `server/sessions.js`、`server/session-search.js`、`server/project-config.js`、`lib/git.js`、现有 helper 与对应测试。处理 F-01/02/03/04/05/14/15，以及搜索 realpath fail-open、其他 Git 文件竞态（C-01/C-02）。保留授权闸门、软删除、Registry/Classic 身份与错误投影。

P0 **不预选** 原句柄、锁、再检查或其他未经验证的方案。P1 先按平台能力和威胁模型形成可验证设计，再决定实现；需要新依赖/权限时另遵 AGENTS 决策。

必须同时满足：

- 授权绑定用户确认的对象与作用域。lexical containment、physical containment、对象 identity 分别证明，不能互代；hardlink、普通文件类型与相关变体纳入威胁模型。
- 确定性覆盖最后一次检查到实际 writer 的窗口。增加 realpath/lstat/inode 次数不能证明 TOCTOU 消除；必须在最后检查之后注入替换。
- 源与目标独立安全。源会话 identity 正确不推出 trash 目的地正确；分别验证源、目标、父目录、bucket 与 sessions/data/project 根替换。
- Junction、symlink、其他相关重解析点分别验证。类型、权限、身份或平台能力不明时 fail-closed，保留源文件；“未观察到越界”不是证明。
- 普通删除、scoped 删除、恶意 header ID、列表、配置读/写/生成/清空、Git 单项/批量 restore 独立覆盖。scoped await 拒绝不能替代最终 writer 竞态，静态链接测试不能替代竞争窗口。
- 失败与部分成功可解释：接口、源/目标/外部 sentinel 字节与身份、trash metadata、重试/恢复一致；不能失败后回 ok，不能回滚删除未确认归属的文件。
- 合法正常操作仍可用：软删除/归档、项目 scoped 身份、protected roots、授权不足、切换与 unknown 保持既有语义。

定向验证涵盖 sessions、session-scoped-mutations、session-search、project-config、project-config-scope、git 及受影响 security/faults，准确命令由实际 diff 决定。每项探针转正式安全回归并登记 canonical；Windows junction/POSIX symlink、最终 writer、源/目的、父/根资格分别报告。平台缺口不能计作关闭。

## P2：原子持久化与数据恢复

**Files:** `server/projects.js`、`server/session-title-store.js`、既有持久化原语与测试。

- F-09：ENOSPC/EIO、截断/部分写、rename/flush/临时文件故障、并发和中断时保留最后有效清单；损坏不能当空状态自动覆盖。
- F-10：corrupt 备份失败保留唯一原件并拒绝覆盖；备份、恢复、重试及错误投影可解释。
- 断言旧文件字节、源/备份/新目标和接口结果；未知提交状态先重读，不谎报失败一定未写入。
- 复用原子 JSON 边界，不把“临时文件再 rename”当所有故障、目录竞态和断电持久性的完整证明。
- 退出时与 P1 一起确认 8 Blocker 核销表，不把 P0 复现结果计为修复。

## P3：HTTP、MCP 凭据与隐私

**Files:** listener/router/http-utils、sessions handlers、mcp-native/mcp-config、provider-auth-sdk、状态/SSE/bridge/Files 投影及必要消费点。

- F-06/07：畸形 Host/URL、null、数组、非对象、超限 body，在隔离进程固定拒绝后健康请求仍成功；覆盖鉴权前异常与异步 rejection，不回显原始 header/body/URL。
- F-08：复用已有 secret 判定，虚构 sentinel 覆盖 URL userinfo/query、分离 flag、`--key=value`、bearer 和引用。拒绝时 runner=0，CLI/错误/诊断不回显；保留允许的变量名引用。
- F-16/C-08：逐 endpoint 明确字段。状态/SSE/bridge snapshot/重启参数不向普通 renderer 暴露 sessionFile；区分普通 metadata 与授权 external grant locator；grant 缺失/过期/跨 scope/拒绝态不泄露。服务内部字段不得直接外投影。
- 负向回归覆盖正常、重启确认/失败、bridge 重连、迟到 SSE、前端消费；sanitizer 结果不能冒充完整 HTTP/桌面证明。

## P4：资源预算、生命周期和条件风险

**Files:** managed-processes、browser-agent-bridge、extract、Git/Terminal 终止原语、browser-live-stream/runtime-host、assets 及故障 fixture。

- F-11：拒绝记录、持久化及响应有界；700 次拒绝不突破既有扩展响应契约，清理失败可见。
- F-12：DOCX/ZIP 展开前 entry/ratio/total/text 预算，复用 ZIP 规则；最终 clamp 不是中间内存预算。
- F-13：私有 token 下 permit 洪峰、过期/消费、总量/字节/关闭释放；保持原 token 认证语义。
- C-03/04/05：Git PID identity、kill 失败、后代持 pipe、Promise 硬 settle；Terminal identity→taskkill 残余窗口。unknown/mismatch 不误杀替代进程。
- C-06：旧 CDP 命令迟到不影响新订阅，截图挂起有界，generation/取消一致。
- C-07：SEA materialization manifest/版本身份和缓存完整性；fake VM 与真实 SEA 分开，真实资格在 P7 完成。

## P5：性能优化

起点为[性能基线](audit-evidence/pi-gui-2026-12/performance-baseline.md)。保持活动分支、排序、截断和结果集语义；先定位热点再决定索引/缓存/IO。派生状态有身份、失效和字节预算，不能成为第二事实源。

必测：399/400/401/1000，列表、摘要/正文实际字节、hit/miss/eviction、事件循环最大阻塞和首次让出。OS 冷磁盘与应用冷缓存不同，warm/cold、样本和测量负担分别报告，不伪造 P95/P99 或倍数。

追加指标：应用冷/热启动、新建会话模型加载、Provider 模型列表、模型切换、历史切换/恢复、多会话交互、前端渲染和端到端。分别定义触发/完成判据、后端/前端/RPC 时间线与真实模型/本地 fixture 环境；P0 未测的保持待测。真实模型调用另授权。

## P6：精简、架构收敛与防回归

先建静态 import、HTML、Worker、preload、动态 import、扩展 CLI、子进程 runner、打包资源入口图。只删除有完整引用/副作用/行为证据的死代码，或合并重复纯规则；不以删行比例验收，不删断言和证据。保留 owner/generation、unknown、取消、错误与状态所有权，将复现转回归和证据更新职责纳入现有规范。

## P7：完整测试、跨平台和实际产物

最终状态须有本地完整 `npm test` 或预先选择的当前 PR 完整 CI，记录准确 SHA/run/event/attempt/jobs/gate；基线不替代新 HEAD。按 AGENTS 重建后验证 Electron/SEA、正常沙箱、安装/启动与实际交互。Windows 版本、x64/ARM64、Job Object、签名产物分别列资格；未运行不能从源码或其他平台继承通过。

条件风险归属统一见索引 C-01 至 C-08；P4 修复与 P7 平台资格分开。尚未可靠复现的保留缺口，最终不得汇总为“整体安全通过”。

## 审查、回滚和完成定义

每阶段依 REVIEW 定向自审、独立功能/安全审查与实际回归，最多三轮按增量收敛。按回滚边界提交；文档与独立设施可回退而不影响产品数据。产品阶段准备保留旧有效数据的恢复步骤；未知/部分成功保持明确错误或恢复状态，不覆盖唯一原件。

只有安全发现关闭或可核验反证、其余 Important 按 REVIEW 处置、最终 canonical 和专项完成、条件缺口明确时，才能讨论代码验收；合并、tag、发布仍需各自明确授权。**本任务只授权 P0 提交与推送，不授权合并、发布或自动进入 P1；是否创建待验收 PR 由用户单独决定（本轮交付按用户指示暂缓 PR）。**
