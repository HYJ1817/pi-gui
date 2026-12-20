# 子代理 P1：原生编排技术设计

日期：2026-11-30。状态：**P1 设计交付，尚未实现，进入 P2 需另行授权**。事实依据：[参考源码](subagent-p1-reference-analysis.md)与[本项目映射](subagent-p1-architecture-mapping.md)。本文的模块名、协议和状态均为提案，不表示当前产品已经支持。

P2 实施决定（2026-12-01）：新委派省略 `access` 时使用 `write`，默认工作区为 `worktree`。显式 `read` 默认使用 `shared`，也适用于非 Git 目录。已存任务按原工具权限续聊。写任务使用父会话可用的内置工具，沿用工作区协调规则。Pi GUI 未启用独立审批模式，原生子任务无需额外审批。子 Pi 按自身启动策略加载扩展，父会话第三方扩展的审批钩子适用于父进程内的调用。

## 1. 决策与路线比较

推荐 **B：自带 Pi Extension 注入工具，Pi-GUI 后端统一编排，子执行完全复用现有 RPC Registry**。这也使用 C 中的现有 RPC 能力，但不创建独立执行池、不把聊天改成 SDK。

与 T3 的实质一致点是工具注入、应用持有父子关系、普通子会话执行、事件与历史统一。简化点是：Pi-GUI 仅服务 Pi，自带 Extension 直接访问窄的私有 loopback HTTP 桥，不引入完整 T3 MCP server、多 Coding Agent adapter、Effect、跨机器委派或新认证体系。T3 的实际通路含 MCP，不能把这个简化表述成逐字复制 T3。[T01–T06](subagent-p1-reference-analysis.md#t01) [G01–G08](subagent-p1-architecture-mapping.md#g01)

| 维度 | A 官方示例直接接入 | B Extension + 后端 + 现有 Registry | C 独立 SDK／独立 RPC 编排层 |
| --- | --- | --- | --- |
| 当前兼容性 | 可加载，但示例自己 spawn，不进 Registry | 最高，沿现有 factory/owner/Stop | 另起 RPC pool 重复；SDK 聊天与项目外部 Pi 约束冲突 |
| 开发复杂度 | 演示低；补齐恢复、UI、取消后明显升高 | 中，主要新增任务关系／交付与窄接线 | 高，重做 runtime、扩展绑定、持久化与事件归一 |
| 长期维护 | 需追踪示例并维护大幅分叉 | 集中在公开 Extension API 和已有 RPC 适配 | SDK 版本耦合与第二运行体系负担最大 |
| Pi 升级 | 示例 CLI/JSON/details 随上游变化 | 小型 capability probe + bridge hello，失败关闭原生能力 | SDK 类型／资源装载变化范围更大；RPC 仍需 Extension 注册工具 |
| 自主委派 | 工具存在即可由模型选择，产品策略不足 | 工具 + 简短提示，由模型决定，后端校验 | 同样需工具／提示，调度器不会凭空产生模型意图 |
| 多模型／供应商 | agent frontmatter，可继承当前模型 | 默认继承实际 selection；扩展同一模型 RPC | 可做，但不值得复制现有配置与认证 |
| 上下文／目录 | 新进程独立上下文；任意 cwd 无 worktree 管理 | 独立 session + 受控 workspace／worktree | 可做，需重复安全基础设施 |
| 并行 | 示例固定 8 项、4 并发，不符合目标 | 使用既有并行运行，无任务数量准入常数 | 可做，但必须重新设计全套调度 |
| 生命周期／取消 | 共享工具 signal；无产品级单项取消／恢复 | Registry abortAndWait + 单项任务与子树收尾 | 可做，双重 owner／清理竞态风险高 |
| UI／历史 | details 观察；--no-session 不保留子历史 | 稳定 task 与 child conversation，复用时间线 | 需要新的事件／历史适配 |
| 扩展空间 | 继续堆示例会变成另一套产品 | 可加每任务 selection、受控递归、工具策略 | 适合未来改变产品定位后单独论证 |

A 的限制来自[官方实现 P06](subagent-p1-reference-analysis.md#p06)；C 的 SDK 能力来自[P04](subagent-p1-reference-analysis.md#p04)，不代表其符合本仓库当前架构硬约束。不新增依赖。

C 需分开看：复用现有 Registry 的 RPC 执行是正确选择，已纳入推荐方案；但 RPC 本身没有注册 LLM 工具的命令，仍需 B 的 Extension 入口。[P05](subagent-p1-reference-analysis.md#p05) 如果“独立编排层”仅指任务关系／结果服务，它就是本文新增的轻量领域模块；只有另建 session pool 或 SDK 聊天 runtime 才构成重复执行体系。

## 2. 功能边界与不变量

P2 一次交付原生闭环：自主委派、单项／批量并行、独立上下文、模型继承、实时状态、自动回传、完整过程入口、单独取消、父停止／退出收尾、异常隔离、重启后历史展示。单独指定模型沿相同 selection 协议预留并可在同一 P2 内完成，不能为它重建 provider 配置。

必须守住：

1. 一个 child conversation 只有现有 Registry 一个生命周期 owner；任务服务不直接 spawn、不持有第二份 Pi process 池。
2. 工具接受、Pi ready、prompt accepted、任务完成、进程清理确认是不同事实。
3. 所有控制从后端绑定的 ParentScope 和 task lineage 推导，模型／renderer 不能指定任意 owner、路径、session 文件、argv、环境或凭据。
4. 子上下文只有任务、角色说明、受信项目规则与显式输入；不隐式复制父 transcript、凭据或其它子任务结果。
5. 终态单调；未知保留未知；Stop 后旧结果不能自动触发新轮。
6. 普通会话流程和供应商配置保持原职责；无原生任务时新增生命周期钩子直接返回。
7. 思考动画的资源、调用时序、交互和实现全部保留。

## 3. 模块与状态归属

```mermaid
flowchart LR
  M[父 Pi 模型] --> E[自带 orchestration Extension]
  E --> B[私有能力桥]
  B --> O[SubagentService：任务关系与结果交付]
  O --> R[现有 Runtime Registry]
  R --> S[现有 Session Runtime / RPC / Guardian]
  S --> C[子 Pi：独立原生会话]
  R --> O
  O --> T[本地任务及 delivery 存储]
  O --> U[现有 SSE / 前端 store / 时间线]
  O --> E
  E --> M
```

| 拟新增模块 | 唯一职责 | 不持有的状态 |
| --- | --- | --- |
| `server/subagents/service.js` | task/root job 关系、状态收敛、单项及子树取消、结果 outbox、恢复协调 | 不持有独立 Pi 进程／session pool |
| `server/subagents/store.js` | 私有任务记录、revision、幂等键、delivery，原子持久化／重启读取 | 不复制原生完整 transcript／auth |
| `server/subagents/bridge.js` | 每次 Pi 启动的 token、hello、scope 验证、窄工具／结果通道；prepare/invalidate/dispose | 不从 body 接受运行权限或任意路径 |
| `extensions/pi-gui-subagents/index.js` | 注册工具、提示注入、完成消息注入及确认协议、session hooks | 不 spawn／Git，不决定全局执行状态 |
| `public/subagent-model.js` | 共享纯白名单投影、任务状态／动作能力 | 不执行、不存第二份权威任务 |
| `public/subagent-tasks.js` | 任务 reducer、详情／取消接线；复用现有 store 和展示原语 | 不反解析脚本、日志或第三方扩展输出 |

按真实规模可将 bridge 协议投影保留在同目录小文件，禁止扩成通用工作流平台。Registry、Worktree、模型、安全路径与前端状态仍是现有模块；组合根只注入工厂和回调。新增模块是任务领域，不是平行会话架构。[G01–G04](subagent-p1-architecture-mapping.md#g01)

### 3.1 现有 Registry 的最小扩展

新增**后端内部**幂等创建入口，沿原 record/launchRecord/factory/retire 链实现。普通 HTTP `start/open-session/resume` 的校验不放宽。项目 child 可复用现有 `openProjectSession` 的后端 requestId；worktree child 需要同样的内部 requestId 回放能力，不能重复调用当前不幂等的 start。

taskId 在创建前由后端分配，兼作内部 requestId；Registry 当前 record 已允许 requestId，可保留 v1 schema，不向其硬塞 parentTaskId 等未允许字段。父子关系唯一存在任务存储，列表以任务关系投影 child 标记／归组。新增内部查询用于按 requestId 对账，不从 renderer 接收该权限。

采用顺序：持久化 task intent → 受信工作区预检／准备 → Registry 幂等 reserve → 回写 childConversationId → 开始 Pi。崩溃在两文件提交之间时按 taskId/requestId 对账，不能因为 childConversationId 还未写回就再开一个。找不到可证明归属的记录标记 interrupted/recovery_required，保留证据，禁止认领同 cwd 的其它会话。

## 4. 工具与桥接协议

工具使用 `gui_subagent_*` 命名，避开官方示例和第三方的 `subagent/bg_wait`。不安装、不卸载、不屏蔽用户原有父会话扩展；新提示明确原生任务使用原生工具。外部扩展输出继续走原只读观察层，不能获得原生取消权限。

### 4.1 模型可见工具

```typescript
// 提案类型；不是新增到 Pi RPC 的命令。
type SpawnInput = {
  tasks: Array<{
    key: string;             // 单次 batch 内唯一，由模型给的关联名
    name?: string;
    task: string;
    access?: "read" | "write"; // P2 默认 write，后端再与父工具权限相交
    workspace?: "shared" | "worktree";
    target?: { provider: string; modelId: string }; // 缺省继承实际父模型
  }>;
};
type TaskHandle = {
  taskId: string;
  childConversationId: string | null;
  state: TaskState;
  revision: number;
  requestedModel: { provider: string; modelId: string };
  actualModel: { provider: string; modelId: string } | null;
  waitReason?: "resource" | "workspace" | "approval";
  errorCode?: string;
};
```

| 工具 | 输入 | 输出／语义 |
| --- | --- | --- |
| `gui_subagent_spawn` | 上述 tasks；单项就是一个元素 | 每项独立 handle 或明确拒绝；返回 accepted/queued/starting 不表示执行完成；默认异步 |
| `gui_subagent_status` | 本来源允许读取的 taskIds，或本 root 的分页 cursor | 安全状态、进度、结果可用性；不启动、不可枚举其它父任务 |
| `gui_subagent_wait` | taskIds、可选 timeoutMs | 等待指定任务全部进入终态，或超时返回已知结果与仍在运行的 handles。启动与进度变化不提前结束等待，超时不取消。 |
| `gui_subagent_cancel` | taskIds | 每项 cancelling／已确认终态、cleanup 状态；幂等，失败不伪造成功 |

每个返回都有协议 version 与稳定错误 code；text content 是给模型的精简结论，details 只包含投影白名单，不带 token/path/raw payload。单 batch 在完整 schema、key 去重与来源权限校验后才产生副作用；逐项准备失败允许其它独立项继续，返回逐项状态，不声称 batch 事务性回滚。

幂等键由后端构造：`parent native session + source branch + toolCallId + item key`。相同调用的 HTTP 重试返回同一任务；相同 key 改变内容返回 `idempotency_conflict`。模型后来有意重试失败任务必须新的调用，生成新 attempt 并关联 supersedes，不覆盖原失败。

### 4.2 私有通道与准入

参考现有私有工具桥的 per-launch capability，但使用独立 endpoint 和 token，不能复用其 4096-byte begin/end 请求或全局 GUI token。[G08](subagent-p1-architecture-mapping.md#g08)

- 仅绑定 `127.0.0.1`；能力放 header，不进 URL/query、工具结果、renderer 或诊断。Origin 请求拒绝。body 闭集、长度、UTF-8、ID、任务文本和分页都校验。
- token 绑定实际 launch identity、bridge instance/run、native session、session epoch、workspace 身份及父来源。hello 必须与既有 RPC owner witness 一致，不能由 extension 自报 sessionId 就授权。
- 初始 body 上限可按 64 KiB 协议预算实现，超限明确拒绝／让模型拆批；这是内存与输入防护，不是任务数量上限。数值须在 P2 测试记录，不把它解释为已测容量。
- bridge 在 session_start 只启动可取消的异步 hello；不能 await 一个依赖 Pi 读 stdin 才能完成的 RPC 回读，以免复现现有 tool guard 已防过的启动环。
- 创建／取消／投递前和 await 后重新校验 scope。Stop、session replacement、维护、退出即撤销旧能力；旧 token 不重新绑定新的父来源。
- `before_agent_start` 注入简短、可测的自主委派指导：独立研究／验证可委派，简单任务直接完成，明确任务边界，不无限分解，不把用户数据交给其它项目。实际决定仍由模型做，后端不读自然语言猜复杂度。

### 4.3 模型、工具与上下文

spawn 接受时从父实际运行状态捕获 provider/model/thinking，排队期间父切模型不悄悄改变已接受任务。子 Pi ready 后通过相同模型 RPC 设定、回读确认，再 prompt；目标不可用、缺认证、身份未知均显式失败，不静默 fallback、不改全局 settings。当前上游 set_model 调用不带 persist 的 session.setModel，仅显式 persist 才写全局默认；这一行为须纳入实际 launch package 的能力核验和 settings 字节不变测试，不能推定所有旧 Pi 都相同。[P08](subagent-p1-reference-analysis.md#p08)

子会话采用独立 native session，`PI_NO_CONTINUE` 等既有方式防止接到旧历史，不能用 `--continue` 恢复成另一个现有任务。task 不包含父 transcript；项目 AGENTS/受信规则按工作区原机制加载，worktree 只具有基于提交可取得的项目文件，dirty 内容不会被暗中搬运。

P2 默认叶子 child：不提供原生 spawn 工具；CLI 限定已允许的 bundled extensions，不继承父的编排 token，也不自动加载第三方递归编排扩展。当前 Pi 的 `--no-extensions` 仍处理显式 CLI extension paths 是可用接缝，但须 source probe + 真 Pi 验证；不支持则此受限子运行能力失败关闭，不能放开 ambient 工具充当降级。[P07](subagent-p1-reference-analysis.md#p07)

read child 仅授予已证明的 builtin read/ls/find/grep，不授予 shell、edit/write、codemode、任意 MCP 或等价扩展执行器；启动 loadout 之外，自带 tool_call 守卫还按后端绑定的 task policy 校验实际工具及来源，拒绝其它调用，防止 deferred/builtin MCP 或同名覆盖绕过只读。否则“只读任务”只是提示。write child 的工具集与父实际可用及产品策略取交集，不能提升权限。保留审批／Browser／Managed Process 的既有独立授权，不把“能 spawn”解释成自动授予它们。

独立上下文指各自消息状态不自动互相进入模型请求，不等于同一 OS 用户文件的机密隔离；原工具可读的共享文件仍可被读取，不能宣称子代理看不到磁盘上其它 session。需要更强保密范围时必须收紧文件读取边界或另做沙箱资格。

后续如要递归，必须显式开启、继承收紧的深度／能力上限、记录整棵 root lineage 和统一取消；P2 不需要实现递归才能满足目标。深度限制是防止子继续生子的保护，不是固定并发配额。

## 5. 数据、事件与持久化

```typescript
type TaskState = "queued" | "preparing" | "starting" | "running" |
  "waiting" | "cancelling" | "completed" | "failed" | "cancelled" | "interrupted";
type TaskRecord = {
  version: 1; taskId: string; rootJobId: string; parentTaskId: string | null;
  parentAnchor: ParentAnchor;       // 稳定父原生 session / 分支 / 发起回合
  requestKey: string; requestDigest: string;
  childConversationId: string | null;
  workspaceRef: { id: string; epoch: string } | null;
  access: "read" | "write"; isolation: "shared" | "worktree";
  name: string; task: string;
  requestedModel: ModelSelection; actualModel: ModelSelection | null;
  state: TaskState; revision: number;
  result: { summary: string; detailRef: string | null; truncated: boolean } | null;
  cleanup: "not_started" | "pending" | "confirmed" | "unknown";
  errorCode: string | null;
};
```

ParentAnchor 是稳定历史来源，**不能拿它执行**；控制时仍重新解析并核对当前 Classic/Runtime owner、branch epoch 和 source tool call。不会给现有闭集 owner 增加字段。rootJobId 延续本次委派及其结果回合，允许父当前轮正常 idle 后继续接结果；Stop 或来源替换关闭 root，之后只能读历史。

每个 root 使用后端 UUID 文件名的私有原子记录，任务变化与其 terminal delivery outbox 在同一提交中保存，revision 单调递增；未落盘的启动 intent 不执行。无新数据库依赖。文件落在既有 GUI data 根，遵循私有权限、拒绝链接／路径替换、temp+rename 和错误保留；磁盘满、损坏、权限未知时暂停该来源的新写操作并报告，不静默覆盖空文件。

不重复保存完整 transcript。Registry 保有原生 session locator，任务仅存稳定 child conversation 和详情引用。任务／summary 属于私有业务历史，诊断只记闭集状态、计数和结构，导出不含任务正文、工具参数、env、凭据或绝对路径。

### 5.1 UI 事件

沿现有 SSE 加入受信事件，Runtime 外层继续使用已有 owner/eventSequence；Classic 继续 generation/bridge witness，不挤进 Registry owner：

```typescript
type SubagentTaskEvent = {
  type: "subagent_task"; version: 1; origin: "app_owned";
  parentAnchorId: string; rootJobId: string; taskId: string;
  revision: number; task: PublicTaskProjection;
};
```

PublicTaskProjection 含名称、任务摘要、状态、进度事实（当前工具、轮次、用量／耗时若有）、模型、结果摘要、详情／取消能力，不含控制 token、内部路径或原始 args。服务端是状态唯一 owner；前端同 taskId 仅接受更大 revision，错误 scope 丢弃。SSE 缺帧／重连以已有 snapshot/history 路径拉本来源任务快照；同版本重复事件幂等，snapshot 不能回滚较新 live revision。

子完整流仍是 Registry 的原 runtime_event。父 spawn 工具 success 只代表请求受理，子行状态始终由 task revision 决定，不能沿旧工具终态把仍在运行的 child 显示为完成。父只消费聚合任务事件，不把所有子 token 复制进父消息流。实时、历史、恢复使用相同投影，外部 `pi-subagents` 记录保留 external/provider_native 来源，不接受其 details 伪装 app_owned。

## 6. 自动结果交付与恢复

这部分是 B 路线的主要新增难点。Pi 没有 sendCustomMessage RPC，Extension 的 sendMessage 又返回 void，所以不能声称“HTTP 200／调用完成 = 模型已经收到结果”。[P02](subagent-p1-reference-analysis.md#p02) [P05](subagent-p1-reference-analysis.md#p05)

建议流程：

1. 权威 agent_settled、当前原生分支与任务语义结果共同决定 terminal；`agent_end`、prompt response、退出码 0、无输出均不单独代表成功。子失败也生成一条明确失败结果。
2. 同一原子存储提交保存 terminal task 和 pending delivery，deliveryId 由 taskId/attempt/result version 派生；并发完成可合并为一个结果消息，保留每项 ID。
3. 自带 Extension 通过可取消的私有长轮询获取待投递项。若指定任务的 wait 仍在握手或执行，先等它结束再申请投递许可。仅对已通过工具成功返回终态的任务（最近 512 个 ID），使用 `pi.sendMessage` 和 `triggerTurn:false` 记录结果，避免为同一结果再启动确认轮。其他后台结果仍在运行中使用 `deliverAs:"followUp"`，空闲时使用 `triggerTurn:true`。所有投递均核对 permit 与当前 epoch，按原生分支证据确认。
4. backend 观察匹配 message_end，再用当前 session/branch 的原生 entries 证明 custom message 已记录，核对 deliveryId 和内容摘要，才将 delivery 标记 recorded。不能相信 Extension 自报 ACK 或 appendEntry 的单独“已投递”标记。
5. HTTP 断连／ACK 丢失先查询同一 delivery 的记录与 Extension inflight，不能立刻重复 enqueue。无法证明是否仍排队时记 delivery_unknown、保留可见结果，停止自动重投该项；已确认旧进程退出并恢复同一来源后，按原生记录对账再决定补投。

**交付承诺是持久 outbox、可对账的去重和明确 unknown，不宣称跨两个存储系统的严格 exactly-once。** 正常路径自动回传，故障窗口必须由 P2 的“发送后未落盘／已落盘未 ACK／新 owner 重启”注入测试证实，不能只测 happy path。

父会话正常结束当前轮且有子任务时，允许保留绑定并自动 wake；所有结果记录、父结果轮结束且无新子任务后关闭该 root。若同 session 上出现新用户输入，结果仍标注原 task/root 的数据来源，不能覆盖新的指令或自动恢复旧的写操作；来源分支被替换则不注入。用户 Stop／关闭／new/switch/fork 或父进程异常退出时先 dispose 未交付 wake，再停止其子任务。

后端重启不自动重放写任务，也不凭 PID 复活：通过现有 guardian/cleanup 和 Registry 记录核对；无法证明仍活跃的旧任务显示 interrupted，cleanup 可保持 unknown。历史读取不需要启动 Pi。用户显式恢复执行时重新证明 workspace/native session，建立新 owner，任务重试是新的 attempt；若只查看历史则永远不执行。

## 7. 生命周期与异常收敛

| 场景 | 规定行为 |
| --- | --- |
| 接受／排队 | 持久 intent 后返回 handle；排队阶段取消不创建 Pi |
| 创建／模型确认 | preparing → starting；启动故障仅影响该 child，保留其它项；模型确认失败不开任务 |
| 执行 | agent_start 后 running；审批／写租约／资源等待显示 waiting 并附事实理由，不假装 OS 暂停 |
| 语义完成 | current scope 的 settled、错误／abort 及 branch 结果收敛；summary 截断保留详情引用 |
| 单独取消 | 先停止该 task 的新执行／wake，再调用其 Registry Stop；不停止父或兄弟；取消与自然完成竞争用 revision/CAS，一份终态 |
| 父 Stop | 关闭 root spawn/wake；父原有屏障与子树取消都执行，allSettled 收齐；不能因一个 child 不响应而漏收其余 child |
| 停止超时 | 保持 cancelling/cleanup_pending 或 unknown，不显示“已取消且释放”；按原 process owner 的证据终止／保留 |
| 子崩溃／供应商失败 | failed/interrupted + 明确错误结果；不崩整个后端、不自动换模型或重跑写入 |
| 父进程退出／会话替换 | 取消关联 child，保留任务／历史；旧结果不注入新 scope |
| 关闭 UI／切焦点 | 单纯 renderer 断开或查看其它会话不等于停止；后端继续持有来源 |
| 退出应用／维护 | 拒绝新 spawn、撤销能力、停止／清理所有本系统关联 child；保留未确认状态以便下次读取 |
| 存储失败 | 拒绝会产生未登记孤儿的新动作；已有执行尽力安全停止，诊断不打印原始异常 payload |

任务完成后可将 child 从 live 退回 dormant 以释放 Pi 进程，继续使用 Registry close/cleanup 确认，不删除原生记录／task。模型仍运行的父正常收尾不必等待所有 child 进程常驻到应用退出。

## 8. 资源、目录与 Git 冲突策略

### 8.1 不设任务数量常数

不加入“第三个需确认”“最多 N 个子代理”等准入限制；官方示例的 8/4 和当前 UI 的 24 行都不能沿用为产品上限。接受后按实际资源排队：可用内存、现有进程清理／启动状态、event-loop 延迟、spawn 资源错误、provider 限流及 workspace 租约。P2 记录实际负载并据测量确定压力阈值，未知资源不宣称无限容量。

启动 burst 合批让出事件循环，各 root 公平排队，模型流不占全局生命周期锁。用户以后可自设更低并发预算，但缺省不凭猜测写死数量。队列按字节持久化、有背压；磁盘／内存不足明确返回 resource_pressure，不能丢旧任务。每会话事件和 UI 保持有界窗口，完整清单分页。

read/wait/status/cancel 不占父 writer；Stop 和清理优先于新启动。完成后及时 dispose stream、timer、等待 promise、私有 listener、managed resources；执行时间和 idle 监测只触发告警或明确策略，不把长时间安静直接判死。不存在默认自动重试有副作用任务。

### 8.2 工作区策略

| 任务 | 默认 | 文件与 Git 规则 |
| --- | --- | --- |
| 只读研究 | shared + 强工具 allowlist | 不允许 shell/MCP 等写能力侧门；可与其它读取并行 |
| 写代码／测试修复 | 独立受控 worktree | 以已证明父 HEAD 为 base；不复制 dirty 内容；每任务独立分支／路径；原项目无自动采纳 |
| 必须看未提交内容且需要写 | 显式 shared write | 后端任务级 workspace writer lease，和父及兄弟冲突写互斥；不能只靠工具级队列；来源授权及边界在工具回执中明确 |
| 非 Git 项目 | 可 shared read | worktree write 返回 isolation_unavailable；可在允许的策略下显式串行 shared write，不能静默伪装隔离 |

受控 worktree 创建复用现有 preflight、identity、journal 和维护／写冲突检查；增加内部任务授权入口，不从模型拿 nonce 冒充用户确认，不把现有 HTTP confirm:true 改成“agent 已同意”。当前公开 create 的全局 busyReason 会拒绝正在运行的 Classic 父代理，因此不能原封不动调用。内部入口由组合根注入 operation-scoped 准入见证，只豁免已证明的请求父活动与兼容并行执行，继续拒绝 Stop／维护、未确认清理和冲突写；每次 await 后重验父 scope 与源提交。它不调用 activate，不以当前 Classic cwd 替代 Runtime 父身份，也不放松现有 UI 创建／切换／移除闸门。该入口仅限已接受的本来源 task 和收紧的权限策略，不能用于任意目录操作。[G16](subagent-p1-architecture-mapping.md#g16)

Git common-dir 的协调要覆盖**父会话、普通并行会话和原生 child**，不能只串行子代理。新增 common-dir 协调只在该仓库存在原生写任务的作用域内启用，无原生任务时沿原调度路径；启用时先对账已有 writer 和未确认后台资源，再允许新 child。受控 Git 管理操作按 canonical common-dir 串行；对任意 shell 无法可靠解析它是否会运行 Git，保守让 shell／未知写工具在同 common-dir 取得附加租约，native edit/write 则仍可在不同 worktree 并行。固定顺序先 common-dir 再 workspace 租约：shared write 任务在启动前按该顺序取得整组任务级租约，自己的工具按已证明 task identity 重入，不能先占 workspace、随后再等 common-dir；普通／独立 worktree 的 shell 按同一顺序取得工具期租约。租约升级不得原地等待，需退回排队重新准入。排队取消不释放别人的 active writer；读操作旁路只对证明的 builtin 成立。

这些都是协作工具调度，不是 OS 权限隔离。用户外部 Git、恶意 cwd 逃逸、脱离工具生命周期的后台程序无法由 advisory lock 完全阻止；禁止将这种方案称为安全沙箱。子任务不得自动在后台启动 Git 管理作业；所有结果在独立分支保留。若后续需要不信任 shell 的强隔离，应单独设计 OS/container 执行资格，不在 P2 假装实现。

worktree 清理不自动 force、不删分支、不自动 merge/reset/stash。dirty、未合并、Git lock、身份不明或 cleanup 未确认一律保留，现有管理界面可见；task completed 不是删除依据。当前 Worktree 源码已取消按累计记录数／manifest 总大小拒绝准入，P2 不恢复旧阶段的数量限制；以分页、任务存储分片、输入预算及真实资源／磁盘压力控制成本，容量错误明确报告，不承诺无穷多隔离工作区。[G16](subagent-p1-architecture-mapping.md#g16)

## 9. UI 与完整过程

Classic 和 Runtime 面板首次加载优先显示最近创建的 25 项，向后分页读取更早的任务。游标绑定父会话和排序方向。创建工作树失败等没有子会话的任务也保留在列表中。失败摘要使用已知错误码及宿主归类的模型失败原因，不展示原始供应商错误或任意错误码。

父时间线沿现有工具展示增加原生任务轻量行：名称、任务摘要、实际模型、明确状态、可信进度和耗时。多项共享同一组展开收起，完整清单可继续加载；失败／取消分别标识。复用当前 tool-view 组件，不给每个子项叠高亮框，不重复“正在执行任务”等说明。

展开先显示任务与结果摘要；“执行过程”进入现有 child Runtime 会话视图，显示返回父会话入口，保持父后台执行。P2 默认 child 过程只读，取消是明确动作，不提供未经设计的直接给 child 发消息能力。详情复用现有消息、工具折叠、代码／Markdown 安全渲染；历史超过窗口时通过受限 opaque cursor 分页读取原生分支，而不是只展示父 summary。

父任务列表手动刷新及重连只重新读取已经展开的页，并按已显示的离散任务 ID 小批补读实时事件插入的行。补读使用同一父会话、当前分支和 capability 投影，不扩大可见范围，不改变「加载更多」的游标。未确认的行保留供核对，明确提示并暂不可取消；刷新不会重发取消。

原生历史不包含的内容保持“不可用”，原始凭据和被安全策略拒绝的 payload 不因“完整”要求解封。完整过程指完整可用的存储执行记录，必须显示分页／截断／丢失状态。终态任务也可进入历史；不存在的外部扩展 child transcript 不伪造链接。

UI 只保存展开、滚动、当前详情选择；任务执行状态来自服务端。沿全局 Token、字重、行距、圆角和图标；状态配文字，键盘与触摸可访问，不依赖 hover 才能取消。思考动画资源和现有调用段落不更改，包括父正常等待 child 时的视觉／时序。

## 10. P2 前必须验证的技术风险

| 风险 | 进入实现时的处理，不得当已解决 |
| --- | --- |
| sendMessage 无持久 ACK，丢回包可能重复注入 | 先做原生 custom message 落盘／分支对账的 TEMP fixture + 真 Pi 控制面验证，再完成自动 wake |
| 控制工具 writer 租约与 child 等待成环 | 受信来源分类、异步 spawn、wait 非 writer；故障测试同时覆盖同名伪装扩展不能旁路 |
| Registry/worktree/task 两文件崩溃窗口 | task intent + 同 requestId 回放 + 恢复对账；不完整证据禁止重放副作用 |
| common-dir 跨工作区 Git 冲突 | 共享协调覆盖所有协作参与者；外部程序／后台 shell 的剩余边界明示 |
| Pi API／loadout 随升级变化 | 实际 launch package source probe、hello 和实际行为；缺能力时关闭原生编排，普通聊天继续 |
| UI 安全投影吞掉 details／历史不全 | 独立原生任务投影、分支分页与真实 renderer 验收；不透传 raw JSON |
| Windows 进程清理／宿主环境 | 沿现有 guardian + cleanupConfirmed；本次子代理宿主启动失败不追认为原生设计已运行 |

P1 已具备实施所需的模块、协议和保守策略决策。以上是 P2 首批可证伪的实现门槛，不是要求再开一个纯文档阶段；失败时应在同一 P2 缩小／修正对应技术接缝并保留失败证据，不能自动转 SDK 路线。
