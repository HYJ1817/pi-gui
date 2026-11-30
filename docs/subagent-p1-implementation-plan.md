# 子代理 P1：后续实施计划与交付验收

日期：2026-11-30。本文是后续实施建议及 P1 取证记录，**没有启动 P2**。依赖：[参考源码分析](subagent-p1-reference-analysis.md)、[架构映射](subagent-p1-architecture-mapping.md)、[技术设计](subagent-p1-technical-design.md)。

## 1. 后续只安排一个 P2 实施阶段

采用 B 路线：自带 Extension + 私有桥 + 任务关系／delivery，执行沿现有 Runtime Registry/RPC。不先接官方示例再整套替换，不加独立 SDK pool，也不追加纯研究／文档循环。P2 内部按以下三个可回滚批次推进；它们是同一实施阶段的依赖次序，不是要求用户逐次批准的额外项目阶段。

| 批次 | 工作与依赖 | 出口 |
| --- | --- | --- |
| P2-1 运行与协议闭环 | 任务 intent/store、Registry 幂等内部入口、父 scope、Extension 工具／提示、受信来源分类、read/write workspace 策略、模型继承；先验证 sendMessage 落盘与对账接缝 | TEMP fixture 证实创建／并行／结果／取消及重启窗口；无第二 session pool |
| P2-2 展示与恢复接线 | 依赖稳定 task/event 协议；接 Classic/Runtime/历史投影、轻量行、详情、单独取消、分页、原生／外部来源区分；保护思考动画 | 生产 renderer 实际交互、主题／窗口矩阵；历史不是只剩 summary |
| P2-3 集成验收与产物 | 完整故障／安全／资源专项、独立功能与安全审查、canonical、重建／打包、显式真 Pi 与模型专项 | 用证据逐项判定，明确未验证；完成不等于已授权合并／发布 |

若 P2-1 的公开 API 接缝不能实现可靠去重或权限收敛，保留具体失败并修正该接缝；不能悄悄换 SDK、安装其它编排包、改全局 Pi 或省略该功能后宣布完整完成。

## 2. 预计文件修改范围

路径均是 P2 计划，P1 不改这些产品文件。落地前以更新后的 main 重新检查，现有代码和边界优先，不机械创建每个预想文件。

| 范围 | 预计路径 | 允许的最小变更 |
| --- | --- | --- |
| 新增任务领域 | `server/subagents/service.js`、`store.js`、`bridge.js` | 父子任务、幂等、outbox、scope capability、状态／恢复；不直接 spawn |
| 新增 Extension | `extensions/pi-gui-subagents/index.js` | registerTool、before_agent_start、session hooks、结果注入／确认；无全局安装 |
| Registry | `server/runtime-registry.js` | 后端内部幂等 requestId 创建／查询、生命周期观察；保留普通 HTTP owner/schema 和慢启动不占全局队列 |
| 运行接线 | `server.js`、`server/session-runtime.js`、`server/rpc-bridge.js` | 注入桥 prepare/invalidate/dispose、任务事件、父 Stop 外层组合；不重写 RPC／普通会话流程 |
| 租约／工作区 | `server/session-tool-scheduler.js`、`server/session-tool-bridge.js`、`extensions/pi-gui-tool-guard/index.js`、`server/worktrees.js` | 受信控制工具不占 writer、shared task writer lease、common-dir 协调、内部受控 worktree 准入；不放宽现有 HTTP 路径 |
| 原生历史／展示投影 | `server/session-history.js`、`server/execution-timeline*.js`、必要的历史投影模块 | 稳定任务引用、分支分页、安全投影；不原样转发 details |
| 前端 | 新增 `public/subagent-model.js`、`public/subagent-tasks.js`；局部接入 `tool-view.js`、`subagent-activity.js`、`runtime-store.js`、`runtime-conversation.js`、`app.js`、现有工具 CSS | 行、详情与取消；复用现有 store／导航／折叠，外部适配不被重新解释成原生任务 |
| 兼容／打包 | `server/pi-probes.js`、`scripts/build-exe.mjs`、现有资源与打包校验入口 | 实际能力契约探测、将自带扩展纳入 SEA；版本号不作为 capability 判据 |
| 回归 | 新任务／桥／恢复测试及现有 runtime、session concurrency、worktrees、subagents、history 测试 | 加真实形状 fixture、拒绝／故障测试；注册到 package.json 的 test 链 |

**排除**：Pi 本体／全局 npm、provider-auth／模型配置体系重构、MCP 管理重写、Electron 进程架构重构、远端协议升级、自动 merge／发布、跨 Coding Agent 委派、通用工作流脚本运行器、默认递归。`thinking-dots.js/css` 和其现有时序／交互调用段落冻结。新增 import 或详情入口不能顺手更改动画代码。

## 3. 验收矩阵

以下是 P2 必须实测的目标，**本次均未运行**。每项同时记录准确源码 SHA、环境、命令、实际检查／断言数量、首次失败及修复结果；不事先编造通过数。

### 3.1 模型可用性与任务执行

| 编号 | 场景 | 通过条件 |
| --- | --- | --- |
| F01 | 简单任务与独立研究任务 | 工具和提示确实进入模型请求；能直接完成简单任务，也能在无需逐次点名工具时按策略委派；不声称非确定模型每次选择相同 |
| F02 | 单项／多项并行 | 各有稳定 task/child conversation/native session，模型调用区间实际重叠；单项工具信号与结果不串线 |
| F03 | 默认继承与指定 selection | 捕获父实际 provider/model/thinking，子回读一致；父之后切模型不改变已接受子任务；不存在／缺 auth 明确失败，不换模型；模型／供应商配置逐字节不变，凭据仍由 Pi 原认证机制持有，合法刷新单列 |
| F04 | 独立上下文 | 子模型请求无父未显式提供的消息标记，兄弟消息不自动进入另一子请求；项目受信规则按原机制存在；不把共享磁盘的可读性称为机密隔离 |
| F05 | 幂等创建／batch 部分失败 | 同 toolCallId/item key 重试一份 task、一份 conversation；改 payload 冲突拒绝；一项起不来不停止其它项 |
| F06 | 自动结果返回 | parent busy／idle、多个完成相撞均可回传；queued/started/failed 分清；没有轮询噪声或 duplicate wake 风暴 |
| F07 | 送达故障 | 注入发送前、排队未落盘、落盘未 ACK、断连、source epoch 更换；不重复执行任务／注入错误会话；unknown 可见且可对账 |

F01/F02/F03 的真模型证据需要后续明确启用的 opt-in 专项；fixture 只能证明控制协议和调度，不证明模型真实自主选择。不得在默认 npm test 或 CI 自动调用付费模型。

### 3.2 停止、恢复与资源

| 编号 | 场景 | 通过条件 |
| --- | --- | --- |
| L01 | 单项取消／自然结束竞争 | 父和兄弟继续；CAS 后只有一份终态；Stop timeout 不显示已确认 cancelled |
| L02 | 父 Stop／重复 Stop | 先冻结 spawn/wake；父及关联 child 都收尾；无 duplicate clear_queue/abort、无孤儿；无任务的普通 Stop 行为原样 |
| L03 | 父正常本轮完成 | 子继续且结果可唤醒；与父 Stop／进程退出严格区分 |
| L04 | new/switch/fork、cwd／owner 改变 | 旧来源不能继续 spawn 或向新上下文投递；旧任务历史可定位，不自动认领 |
| L05 | 子／父进程崩溃、应用退出、维护 | 故障隔离；cleanup unknown 保留；释放等待、监听、timer、stream 与已确认资源，不凭超时删目录 |
| L06 | 重启后只读历史 | 不启动模型也能显示父卡片、终态与子过程；无自动重跑写任务；用户恢复重新验证 workspace 和 native identity |
| L07 | 实际资源压力 | 多 root 公平、长任务不堵 Registry 全局队列；高水位排队可取消；无“最多 N 项”硬限制或第 25 项丢失 |
| L08 | 存储与两文件 crash | 磁盘满、损坏、链接替换、intent／reserve／回写各阶段强杀；无重复 child、不覆盖坏记录、不读任意路径 |

并行回归至少保留现有十个重叠进程负载，并增加超过旧展示窗口的任务清单分页场景；这些只是测试点，不是产品并发上限。资源阈值由实际测量调整，报告内存、事件延迟、清理耗时和输入预算，不使用“无限并发”作为容量承诺。

### 3.3 文件、Git 与安全

| 编号 | 场景 | 通过条件 |
| --- | --- | --- |
| S01 | 外部／旧 token、错误 Origin／scope、伪造 owner／路径 | 闭集拒绝，不泄露 GUI token／secret，不可跨父任务控制 |
| S02 | 同名扩展工具假冒控制工具 | 源路径／启动证明不符不能绕 writer；readOnly 不能仅靠名字／提示 |
| S03 | 父 wait + 子写、锁顺序与取消 | 无父 writer 等子 writer 的环；共享写 task 整组租约与普通 shell 都先 common-dir 再 workspace，重入／升级无反向等待；旧 owner 不能释放新租约 |
| S04 | 多 writer worktree／shared | 独立 worktree native edits 可并行；共享目录 task writer 互斥，父普通写也参与；stale read 不被当安全覆盖 |
| S05 | Git shared common-dir | 父、普通会话、child 的协作 shell／Git 管理冲突有序；外部进程边界明确，不假称沙箱 |
| S06 | 不完整清理 | dirty/未合并/锁/身份改变／未确认退出保留 worktree 与分支；不 force/reset/stash/自动 merge |
| S07 | 工具／递归上限 | read child 无 shell/edit/write/codemode/MCP 写入侧门；P2 child 不再 spawn；权限不高于父 |
| S08 | 记录隐私与安全渲染 | 诊断只含结构；业务历史不进公开日志；恶意 Markdown/HTML/工具文本不能执行脚本；details 不原样穿透 |
| S09 | 活跃父任务创建 Worktree | 后端内部按父 scope 创建成功且不 activate；Stop／维护／未知清理／冲突写仍拒绝；公开 UI 的全局忙碌闸门不变 |

真实项目仅做只读核验。所有写文件、Git、强杀与恢复用例全部在 `os.tmpdir()` fixture，不能拿当前项目或用户真实 session 演练。

### 3.4 UI 与产物

- Classic／Runtime 两种父会话、实时／历史／重启、单项／多项、running/completed/failed/cancelling/cancelled/interrupted/unknown、详情／取消／返回父会话均验。
- 约 1320×820 与产品支持的窄窗，深／浅主题；中／英文长任务与模型名、字体缩放、键盘展开／取消／返回、焦点及滚动稳定。状态文字与控件按全局 AA 标准取真实生效颜色验证，不只检查 DOM 文本。
- 对比思考动画文件与调用段落，覆盖原有三点／四点、工具出现、结果回传、Stop、详情开关，不改变视觉、时序、交互或实现。需要真实窗口证据，jsdom 不能代替。
- 完整过程按页读取所有可用记录，页面明确分页／截断／缺失，不能将父 summary 当全文。外部扩展无子会话记录时不显示虚假详情／取消按钮。
- 改动 server/public/自带扩展后重建 `npm run build:exe` 和 `npm run build:app -- --rebuild`，运行现有打包校验；源码、SEA、正常沙箱桌面和真实模型资格分开报告。

## 4. 测试、审查与风险控制

优先复用当前 canonical aliases：`test:session-concurrency`、`test:runtime`、`test:subagents`、`test:worktrees`、`test:models`、`test:probes`、`test:modules`；具体新增套件按真实接缝归入 `package.json`，不在 CI 另抄测试清单。开发中先跑受影响定向项，稳定后按[测试执行政策](testing.md#测试执行政策)完成约定完整 canonical。

P2 属于高风险变更（文件写入、执行权限、会话恢复、进程隔离），需独立功能审查及安全／故障审查；结论依 [REVIEW.md](../REVIEW.md)。允许预先由用户选择当前 PR 完整 CI，结果出来前标待验证；不能把基线 CI 继承给新行为。发布、合并仍单独授权。

回滚按边界拆提交：任务／后端、展示接线、验收证据。关闭原生工具注入先停止／确认其关联 children，保留 tasks/conversations/native history/worktrees；不能直接删除数据目录“回滚”。回退产品提交后仍可通过保留的普通会话历史查看结果，未知版本任务 metadata 保留只读，不覆盖为旧 schema。

主要剩余风险：Pi sendMessage 的非原子 delivery 窗口、两文件恢复／幂等、共享 Git common-dir 与任意 shell 的有限协作保护、Windows 退出确认、上游 Extension API 漂移、安全投影与完整历史并存。方案均给出默认处理和可证伪测试；没有用“后续优化”掩盖目标功能缺口。

## 5. P1 本次验证与限制

### 5.1 准确基线证据

- 基线 `f7fbe339e9503206c6ca6761f6a9774a196b5f11`，当前 `main`。已 fetch，核查时 `HEAD...origin/main = 0/0`。
- [CI run 46395106430](https://github.com/HYJ1817/pi-gui/actions/runs/46395106430)，event `push`、attempt `1`、headSha 与上述基线完全相同。
- 已核实 **8/8 jobs success**：完整测试计划、Electron build、core/security/native/faults/ui 五组及 CI gate；gate 的 `Summarize complete test evidence` 与 `Require every upstream job to succeed` 均成功。这里是 job 数，不编造未重新汇总的断言总数。
- release 列表最新为 v0.36.0，2026-11-30 发布；本次不作发版动作。分支／worktree 检查见[架构映射 §6](subagent-p1-architecture-mapping.md#6-分支工作树与并行开发状态)。

P1 是四份 Markdown 文档，无行为、测试链或发布输入变化，依据测试政策跳过完整 `npm test`、产品重建与 UI 渲染；P2 尚不存在，不能运行并声称通过其测试。参考源码 git 对象与研究目录差异核对，链接、行范围、文档关系和改动范围由作者自查；最终实测数量及提交／推送身份见本次交付消息，不把未来的结果预写成已通过。

另对两个关键远端原始文件与对应 `git show <SHA>:<path>` 作逐字节核对：Pi 官方示例 `index.ts` 与 T3 `mcpExtensionSource.ts` 均相同。此核验只证明获取的源码身份，不证明运行行为。

### 5.2 并行研究启动失败记录

已获用户许可后尝试一个只读 workflow，run `19655fbd-f9d3-4748-8955-d8e65d564849`；三个 child 在启动前均失败，成功 **0/3**，没有 child session/output，不能算独立审查或研究成果。

- T3 后端 child：`3e08f0d9-9018-4a74-96ce-395068963bb6`。
- Pi／Desktop child：`42e929bc-d11a-497b-be2d-23cd02ca18b1`。
- Pi-GUI 映射 child：`bdf63899-8ee6-42ad-baef-b4b4d8d173d0`。

共同错误：宿主 `@earendil-works/pi-coding-agent` 缺少 `@earendil-works/chord` 和 `@earendil-works/chord/context`，后台 child 无法启动。workflow 外壳最后显示 complete，但逐项 ok=false，不追认为成功。核对时活动 child 为零、当前主工作树已跟踪文件未变化；副本分别固定在参考报告 SHA。未修全局 npm、未切外部 CLI／前台代理；后续研究与文档由主代理直接完成。

因此本次只有作者自查，**独立 Agent 复审未完成**。对 P1 纯文档按 REVIEW 低风险流程报告该限制；不以此阻塞已授权的研究交付，也不把它豁免为 P2 的独立功能／安全审查。

## 6. 是否具备进入 P2 的条件

**具备开始 P2 实施的设计条件，尚不具备声称功能验收通过的证据。** 推荐路线、复用边界、工具／事件／数据协议、默认目录／递归策略、delivery unknown 处理、停止／恢复不变量及逐项验收标准已明确，无需先新增一个 P1.5 文档阶段。

P2 第一批必须以 TEMP fixture 和实际 Pi 公共接口验证结果注入／确认、控制工具免 writer 但不免权限、Registry 幂等 reserve 和 worktree 准入；这些是具体实施工作，不是 P1 已完成的产品能力。启用真模型、处理并行分支、进入 P2、合并和发布均不从本次“提交并推送 P1 文档”自动获得授权。**本阶段到此结束。**
