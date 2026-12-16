# Planner / 多 Agent 编排

侧栏的**任务**是 Pi GUI 自己的编排层：写一个较大的目标 → 拆成带依赖的任务 →
指定执行 Agent → 按依赖串行跑 → 状态实时进面板。

## 一、先说清楚：这不是 pi 的能力

**pi 没有原生 sub-agent，也没有 plan mode。** `docs/usage.md` 把它和
「没有内置 MCP」并列写明是**有意不做**的东西。

所以这一层是 Pi GUI 在 pi 之上做的编排。界面和文档里都不会写成「pi 的多 Agent」
—— 那是冒领别人的能力。

## 二、Planner 和 Executor 是两个按钮

```
写目标 → [生成计划] → 看到任务列表 → 可以改 → [开始执行]
```

**不存在「一生成就自动开跑」这条路。** 生成之后你可以在运行前改标题、改描述、
换 Agent、调依赖、删任务、加任务。运行中结构会锁定（只允许停止 / 重试 / 跳过），
因为执行中途改依赖图会让调度器复杂度立刻失控。

即使 AI Planner 完全不可用，**手工新建空计划 + 自己加任务**这条路照样能跑 ——
这本身就是「Planner ≠ Executor」的证明。

面板只按已确认的工作区身份记住选中的计划 ID。重新打开时先核对当前项目的计划列表，
再只读获取详情；指定的任务跳转和重新选择优先。缺少身份、列表读取失败或计划已移除时，
不猜测选中项。不恢复未保存的审阅、折叠状态，也不会自动执行。

手工新建、添加的任务可以留空保存为草稿。点击「开始执行」时，若待办只有默认占位标题，
面板会定位到任务描述。写清标题或补充描述即可；已结束的历史任务不需要补填。

代码上这两块也是分开的：`server/planner/index.js`（生成/编辑计划）与
`scheduler.js`（只执行已确认的计划）。

## 三、Agent

每个任务指定一个 Agent，必须来自内置 registry（`server/agents/`）——
**那是唯一认识各 CLI 的地方**，Planner 不直接 spawn 任何东西。

| Agent | 非交互调用方式 | 流式 | 可取消 | 可续会话 | 工具级事件 | 可关联会话 |
|---|---|---|---|---|---|---|
| `pi` | `--print --mode json --approve` + 独立 `--session-dir` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `codex` | `exec --json` | ✅ | ✅ | ✅ | ✅（item 级） | ❌ |
| `gemini` | `-p --approval-mode auto_edit` | ✅ | ✅ | ✅ | ❌ 只有文本 | ❌ 未验证 |
| `claude` | `-p --output-format stream-json` | ✅ | ✅ | ❌ | ✅ | ✅ |
| `opencode` | **未适配调用方式** | — | — | — | — | ❌ |

最后一列是 `capabilities.sessionLinking`（P7）：这次执行能不能关联到一条会话。
**不支持就记 `null`、界面显示「无可关联会话」，绝不伪造一个 id** ——
一个假的关联比没有关联更糟，它会把人引到错误的会话上。
各 Agent 的具体差异（谁能被指定 id、谁只能回读）见 [workflows.md](workflows.md)。

**可用性在运行时探测**，不写死在文档里：本机有没有装、装得完不完整
（「装了但入口文件缺失」和「压根没装」是两种不同的原因），界面上会给出
可核对的原因。所以这里不记录某台机器的状态。

几条实现约束：

- npm 装的是 `.cmd` shim，**不能直接 spawn**。适配器会解析出包里真正的入口 ——
  `.js` 用 `process.execPath` 跑，`.exe` 直接跑。
- **`stdin` 必须关**（`stdio: ['ignore', …]`）。不给 stdin 又让它空着，
  pi 会永久挂起。
- **判定成败不能只看退出码**：实测 pi 在模型报 402 时**仍然 exit 0**，
  失败只体现在事件里（`message_end.message.stopReason === "error"` +
  `errorMessage`）。只看退出码会把每次失败都报成成功。
- **进程树 kill**：Windows 上 `child.kill()` 只结束直接子进程，agent 拉起的
  `npm test` 会活下来继续改工作区。用 `taskkill /pid <pid> /T /F`。
- **pi 的 `--session-dir` 真的能隔离**：会话文件落在指定目录，
  `~/.pi/agent/sessions/` 无新增。这点很重要 —— 主聊天用 `--continue` 取该 cwd
  下最近的会话，混进去会让用户下次聊天接上某个任务的上下文。
  ⚠️ 代价是这些会话**不在主会话目录里**，所以「从任务打开会话」需要知道它们在哪：
  那个目录同时作为 `extraSessionRoots` 注入给 sessions 模块（见
  [sessions.md](sessions.md#十四任务会话的额外根目录)）。两处用的是
  `server.js` 里同一个常量 —— 各写一遍迟早会漂，而症状是「会话明明存在却打不开」。

### `auto` 的规则

**优先 pi，否则按注册顺序取第一个可用的。**
不做评分、不做黑箱排序 —— 你要能自己算出来它会选谁。

### 不可用的 Agent 在开始之前就被拦下

并列出是哪个任务、为什么不可用，然后你可以换成别的。
不会启动到一半才报 command not found。

## 四、依赖是真正的 DAG

```json
[
  { "id": "inspect",  "agent": "pi",    "dependsOn": [] },
  { "id": "backend",  "agent": "codex", "dependsOn": ["inspect"] },
  { "id": "frontend", "agent": "claude","dependsOn": ["inspect"] },
  { "id": "verify",   "agent": "pi",    "dependsOn": ["backend", "frontend"] }
]
```

执行前会校验：id 唯一、依赖存在、没有自依赖、**没有环**（报出环路径）、
至少有一个入口任务、agent 存在、工作目录在项目内。
**任何一条不过就不许执行** —— Planner 的输出一律视为不可信输入。

## 五、默认串行

`dependsOn` 全 success → 就绪；任一依赖 failed / cancelled / skipped → **阻塞**。
默认并发是 **1**（可配到 2，不能再高）。

为什么第一版串行：多个 coding agent 同时改同一个工作区会互相覆盖文件、
把 git diff 混成一团、跑测试互相干扰、抢 `index.lock`，出了问题还说不清是谁改的。
DAG 结构上支持并行，但默认不用。

**同一时间只允许一个计划在跑**，而且**计划运行期间不能切换项目** ——
否则「某个任务的输出属于哪个项目」就得靠猜。要切就先停计划。
（这条闸门在 `server/projects.js` 的 `beforeActivate` 里。）

## 六、失败 / 停止 / 重试

- **失败就暂停整个计划**，不自动跳过、不自动重试、不把失败当成功往下跑。
  界面给你三个选择：重试 / 跳过 / 停止。
- **跳过不会自动放行依赖者** —— 依赖它的任务仍然「被阻塞」，要跑就得先改依赖。
- **重试是 `attempt++`，历史 attempt 全部保留**，失败证据不会被覆盖。

**暂停不等于失败。** 等待人工验收时，面板会补读执行记录，显示实际尝试和验收入口。
刷新或重试保留尚未保存的编辑，任务状态与执行记录仍以服务端为准。确认「保存并执行」后，
若切换计划或继续编辑，不会自动启动另一份计划或更新的草稿。

停止整个计划时，界面随请求发送本轮执行标识（`X-Pi-Gui-Planner-Run`）。这个标识只用于确认
执行轮次，不是权限凭据，也不写入计划文件。计划或轮次不同会返回 409 / stale_plan，
不会自动重试。没有该请求头的旧客户端仍能停止指定的当前计划，但无法区分同一计划的不同轮次。

取消单个任务前确认目标；取消不回滚已经产生的文件改动。已取消或跳过的任务可在计划和独立验证
停止后点「重试」，再手动开始执行。等待确认期间切换计划、任务状态或尝试轮次变化，不发送旧取消请求。
取消请求携带确认时的轮次和状态，Scheduler 在选择控制器前再次核对。若任务已变化，返回
409 / stale_task，面板重读当前计划（保留未保存草稿），不自动重放取消。

生成、执行及验证仍与同工作区、同仓库的 Runtime 互斥，空闲会话也计入。占用提示按普通会话、
独立会话、子代理及清理中分类计数，不输出路径、会话标题或身份令牌。仅切换会话并不等同于关闭。

### 重试的准确语义（P8-B 起）

> **Retry = 新的 Attempt，不是重写历史。**

它**不是**「删掉旧结果」：旧 Attempt 的 `outcomeStatus` / `verificationSnapshot` /
`sessionId` / `filesChanged` / 人工审阅**一个字节都不动**。重试只重置任务的**当前态**
（`status` / `result` / `error` / 起止时间），新的 Attempt 要等它**真的开始执行**时才产生。

**允许重试的状态**：`success` / `failed` / `cancelled` / `interrupted` / `skipped`。

- `success` 也在内 —— 「跑通了但我想再跑一次」是正当操作（不满意结果、换个思路），
  而且它正是「人工审阅」最自然的后续动作。
- `running` 拒绝（先停止）；`pending` / `ready` / `blocked` 拒绝 ——
  那些**还没有可重试的结果**。

**前置条件：这个计划必须已经不在执行中。** 计划仍由 Scheduler active 执行时，
Retry 一律拒绝（`code: 'plan-active'`，「计划仍在执行，请等待当前执行结束或先停止
计划，再重试任务」）—— **无论目标任务自己是 `success` 还是别的**。要重试就等计划
结束，或先停止整个计划。理由见 [workflows.md](workflows.md)：让 Retry 在运行期生效
要么被 Scheduler 收尾的整份写盘覆盖、要么被 pump 自动执行，两条都不是「重试」。

**三件容易被忽略的事**：

1. **下游要重新评估。** `A → B` 都成功、计划 completed，你重试 A：B 的**历史**保留，
   但 B 的**当前状态**不能再宣称「基于旧 A 的成功结果」（新的 A 结果可能完全不同）。
   所以下游的终态任务回到 `pending`，等 A 跑完再按依赖推进。
   `retryTask()` 会把被重置的 id 放在返回值里（`invalidated`），界面据此刷新。
2. **Plan 状态要回到可执行。** 否则会出现「Plan completed + Task pending」这种自相矛盾
   的状态，而且 `start()` 会直接拒绝。
3. **下游正在跑就不能重试上游** —— 那等于在飞行中把它的输入抽掉。

**重试不会**：自动执行（还要你点开始）、清 Git 工作区（第二次执行面对的是当前真实工作区）、
删除旧会话、删除旧审阅说明。

**旧 `accepted` 的含义不变**：它始终只表示「你曾接受那次尝试的结果」，
**不表示它仍是当前最新结果** —— 当前/最新由 Attempt 顺序表达。
（所以 P8 刻意没有 `superseded` / `stale` 这类状态。）
- **取消不是失败**：`cancelled` 用灰色，`failed` 才用红色。你自己按的停止，
  标红会让你以为出错了，然后去重试一个刚放弃的任务。
- ⚠️ **失败暂停前要再 `refreshStatuses` 一次**，否则下游任务停在 `pending`
  而不是 `blocked` —— UI 上「等待」和「被阻塞」是两件不同的事。

## 七、每个任务都能看到

Agent、状态、耗时、退出码、结果摘要、attempt 历史、
**执行期间观察到的工作区变化**，以及每次尝试**关联的会话**。

最后一条的措辞是刻意的：**不写「Agent 修改了这些文件」**。
用户自己、编辑器、其它工具都可能在同一时间段改文件，
把 git diff 全记在 Agent 头上是在编造因果。

**每条 attempt 各自带 `sessionId` 与 `filesChanged`**，追加不覆盖 —— 于是重试之后
两次尝试的会话与文件都还在（详见 [workflows.md](workflows.md)）。

从 P8-A 起，每条 attempt 还带三样东西（数据契约见
[workflows.md](workflows.md)）：

- `verificationSnapshot` —— **这次执行开始时**任务要求的 verification 是什么。
  在 attempt 开始时冻结，所以之后改 `task.verification` 不会篡改历史。
- `outcomeStatus` —— 稳定的执行结论（`success` / `failed` / `cancelled` /
  `interrupted`）。有它之后，「这是失败还是被取消」不再需要从 `error` 文案里猜。
- `review` —— 人工审阅（`pending` / `accepted` / `needs_changes` + 说明 + `revision`）。
  **审阅不改执行状态**：`success` + `needs_changes` 是合法组合，`failed` + `accepted` 会被拒。

从 P10 起还多一样：

- `changeEvidence` —— 这次执行 **执行前 → 执行后**观察到的工作区变化的**冻结证据**
  （每个文件的 bounded patch）。和 `filesChanged`（只有文件名）不是一回事，
  也不等于「当前 Diff」—— 见下一节。

## 七之二、任务 ↔ 会话 / 任务 ↔ 文件

从 P7 起，每次 Agent 执行都能关联到它产生的会话，并记录执行期间变化的文件；
会话那一侧也能反查到「这个会话属于哪个计划的哪个任务」。整条链路（数据形状、
打开会话、项目隔离、元数据里不存什么）见 **[workflows.md](workflows.md)**。

一句话版：关系挂在 `attempts[]` 上，`sessionId` 是稳定 id 而不是路径，
`filesChanged` 只有项目相对路径，**没有第二份索引**（反查是运行时扫 plan 文件）。

## 七之三、人工验收（P8）

每次执行结果都可以人工验收，入口就在**那条 attempt 卡片里**（不新开页面、
不加 Tab）。完整语义见 **[reviews.md](reviews.md)**，这里只记与 Planner 有关的三点。

**一句话版语义：**

```
执行成功  ≠  人工验收      人工验收  ≠  自动验证
历史验收  ≠  当前工作区仍然保持原样
```

- **三个状态**：`待审阅` / `已接受` / `需修改`。只有**执行成功**的 attempt
  能被「接受」；失败 / 取消 / 被中断的只能标「需修改」（后端也会独立拒绝）。
- **每条 attempt 各自带**：验证要求（`verificationSnapshot`，执行开始时冻结的）、
  验证结果、关联会话、执行期间涉及的文件，以及**两个分开的 Diff 入口**
  （当前 / 本次，见七之四）。
- **验证结果是 Pi GUI 自己跑出来的**（P9）：点「运行验证」执行那条 attempt
  冻结的命令、在它冻结的工作目录里跑，把退出码 / 耗时 / 输出摘要记回来。
  **没跑过**才显示「尚未独立确认」；跑过之后显示的是机器实际跑出来的东西。
  详见 [reviews.md](reviews.md) 第四之二节。
- **同一个 workspace 同时只有一个「实际执行者」**（P9 收口）：有计划在跑时任何
  验证都起不来；验证在跑时起不了计划、不能 Retry、不能改/删计划、不能切项目。
  拒绝码分得开（`plan-active` / `verification-active` / `already-running`）。
  **Review 保存不受影响** —— 它和验证之间已有字段所有权与并发写盘保护。
- **审阅说明**纯文本、上限 1000 字，支持清除回 `pending`。

**Review 不驱动执行。** 保存审阅只写审阅：不重试、不暂停、不动 DAG、
不改 `task.status`、不调 Agent、不碰 Git。标了「需修改」**不会**自动重试；
标了「已接受」**不会**自动 commit，也不锁定任务。

**Plan 顶部的审阅汇总只是信息展示**，而且**只看每个任务的最新一次 attempt**：
`Attempt 1 成功且被接受、Attempt 2 失败` 的任务算**失败**。失败 / 取消 / 被中断的
最新结果不进「待审阅」的分母；没有 attempt 的任务算「尚无结果」。
`needs_changes` 再多也不会暂停计划。

**执行结果那一行把 `interrupted` 单列成「中断」，不并进「失败」。**
汇总与明细必须说同一件事 —— attempt 卡片上那一条写的是「被中断」，
计划顶部就不该把它说成失败（那是「应用被关掉」，不是「跑失败了」）。
所以那一行长这样：`成功 8 · 失败 1 · 取消 1 · 中断 1 · 尚无结果 1`
（取消 / 中断 / 尚无结果 为 0 时不显示，不给常态加噪声）。

## 七之四、两种 Diff：当前 vs 本次（P10）

attempt 卡片上有**两个**「看变更」的入口，措辞刻意分开，因为它们回答的是两个问题：

| 入口 | 回答的问题 | 会不会变 |
|---|---|---|
| 查看**当前** Diff | 工作区**此刻**相对 Git 基线是什么样（每个文件一个） | 随工作区漂移 |
| 查看**本次** Diff | 这次执行**执行前 → 执行后**观察到的工作区变化（一条） | 一旦写下不再变 |

「本次 Diff」就是 `attempt.changeEvidence`：执行前后各把工作区写成一棵 git tree
（**临时 index，不碰用户真实的 `.git/index`**）再比。所以它**不依赖现在的文件内容** ——
之后工作区怎么改、Retry 多少次、甚至变回 clean，它一个字节都不动。

基线是**执行前那一刻的工作区**，不是 `HEAD`。两者在 dirty workspace 下不同：
用户在执行开始前已经改过的东西，不该算进这次尝试。

界面上的几条如实说明：面板顶部写明「之后的修改不会改变这里的内容」；文件默认**收起**
（几十个文件全展开会把几 MB 塞进 DOM）；`unavailable` / 更早版本的 attempt
**不给入口也不假装有 Diff**；采不到证据**不影响任务结论**（它是附加物，不是前提）。

完整的数据契约（上限、binary / untracked / rename 怎么处理、中断与硬崩为什么不伪造、
字段所有权）见 **[workflows.md](workflows.md) §二之二**。

## 七之五、人工验收门控（P11）

任务卡片上有一个默认**不勾**的开关：「需要人工验收后再继续下游」。勾上之后，
这个任务就从「一步」变成「一道闸门」：

```
执行成功 → 依赖它的任务**不会**开始
         → 等你把**最新一次成功尝试**标成「已接受」
         → 下游变「可执行」（仍要你自己点「开始执行」）
```

**它不是执行状态。** `task.status` 里**没有**「等待验收」这一档 —— 执行成功就是
`success`；下游仍然是既有的 `blocked`，只是会说明**为什么**：

```
等待人工验收：backend        ← 上游跑完了，在等人
上游任务失败                  ← 上游真的失败了（**两者不会混**）
```

卡片上的门控那一行也分得清三种情形：`等待人工验收` / `门控已通过` /
`需要修改 · 门控未通过`。Plan 顶部会写「已暂停：等待人工验收」并给出
`人工门控 1/4 已通过 · 待验收 3` 的短汇总。

`paused` 因此有两种意思（有任务失败 / 等人工验收），界面靠后端的 `workflowReason`
分开说 —— 前端不自己重算这条规则。完整语义（为什么 `accepted` 不跨 Attempt 继承、
为什么 Verification 不参与、为什么已跑完的下游不被倒推）见
[workflows.md](workflows.md) §5.9 与 [reviews.md](reviews.md) §七之二。

## 七之六、下一步与尝试折叠（P13）

详情页要能一眼回答五个问题：**当前状态 / 为什么 / 下一步 / 证据在哪 / 历史按需展开**。
这一节全部是**展示层** —— 不改 Scheduler、不改 DAG、不改门控与验证的语义，
也没有任何新的持久化字段：状态要么从后端已有的 truth 字段推导，要么只活在前端内存里。

### 下一步（`derivePlanAttention`）

纯函数、只读、不发请求，拿到 plan 就返回**一句话** + 一个可选动作：

| 优先级 | kind | 文案 | 给不给按钮 |
|---|---|---|---|
| 1 | `verification-active` | `正在独立验证 <taskId> · 第 N 次尝试` | 「查看任务」 |
| 2 | `running` | `正在执行 N 个任务` / `计划执行中` | **不给**（running 时「开始执行」是误导） |
| 3 | `failed` | `处理失败任务 <taskId>` / `计划执行失败` | 「查看任务」/ 不给 |
| 4 | `blocked` | `处理被阻塞的任务 <taskId>` | 「查看任务」 |
| 5 | `waiting-review` | `验收 <taskId> 的最新成功结果` | 「查看任务」 |
| 6 | `completed` / `cancelled` | `计划已完成` / `计划已取消` | 不给 |
| 7 | `ready` | `有 N 个任务可以执行` | 「开始执行」 |
| 7b | `ready`（数不出可执行的） | `计划待执行` | 「开始执行」 |
| 8 | `paused` / `idle` | `计划已暂停` / `没有待执行的任务` | 不给 |

- **`有 N 个任务可以执行` 里的 N 只数 `status === 'ready'`**（P13 收尾）。
  pending 是「依赖还没完成、当前不能启动」，后端已经把它和 ready 分开了；
  把它也算进「可以执行」就是展示层自己重新解释 DAG —— 界面说有 2 个能跑、
  一点「开始执行」只跑起来 1 个，用户没法解释这个差。ready 计划却数不出一条
  ready 任务（上游没跑完 / 数据异常）时按事实写 `计划待执行`，**不拿 pending 凑数**：
  这个数字必须是数出来的。

- **一次只给一个主焦点**，次级信息放第二行（`另有 N 个任务等待验收`）——
  不排成一队按钮。
- 优先级不是随手排的：**失败排在等验收前面**（把失败说成「等待验收」会把人引去点
  一个根本动不了的按钮）；「被阻塞」排在「等验收」前面同理（验收救不了被依赖
  失败挡住的任务）。
- 面板顶部的进度行与 stale 提示不在这里：`stale` 走 `renderStalePlanner()`，
  不进这个函数。

### Attempt 折叠

- **默认每条任务只展开最新一次**；历史收起但**内容仍留在 DOM 里**（收起 ≠ 删掉，
  十次尝试的历史一条不少）。
- 折叠头是**真 `<button type="button">`** + `aria-expanded` + `aria-controls`：
  Enter / Space 原生可用，展开态不只靠颜色或图标。头一行分格说**执行结论 / 时长 /
  独立验证 / 人工验收 / 证据**，**不合并成一个「状态」** —— 收起之后更要能一眼分清。
- **「人工验收」那一格只在有可验收产物时出现**（`compactReviewState()`，只给折叠头用）：

  | 执行状态 | 审阅状态 | 折叠头显示 |
  |---|---|---|
  | success | pending | `待审阅` |
  | success | accepted | `已接受` |
  | success | needs_changes | `需修改` |
  | failed / cancelled / interrupted | pending | **不渲染这一格** |
  | failed / cancelled / interrupted | accepted / needs_changes | 照实显示标记 |

  规则与 `reviewSummary` 的审阅分母**同源**：`已接受` / `需修改` 是**人为做过的标记**，
  无论执行成败都要显示（失败那次标「需修改」是合法操作，抹掉它等于丢掉用户刚做的决定）；
  `待审阅` 只对**成功的产出**成立 —— 失败 / 取消 / 被中断没有可验收的产物，
  写「待审阅」会凭空造出一个待办，还和展开区里「这次执行没有成功、只能标需修改」
  自相矛盾。**展开后的完整审阅区（状态 / 说明 / 时间 / 重试轮次）一条不动。**
  这个函数是纯展示：`renderReview`、`reviewSummary`、审阅资格一律不碰它。
- 展开/收起的优先级是 **用户显式选择 > 交互必需 > 默认**：
  `attemptOpen` 只记用户点过的那些（key = `planId:taskId:attempt`），重绘、切计划、
  SSE 事件都不许改它；审阅草稿正在写 / 正在清除 / 独立验证在跑的那条**强制展开**；
  用户显式收起一条正在验证的尝试，**也认**。
- `attemptOpen` 只活在 `openPlanner()` 的闭包里，和 `reviewDrafts` 一起在
  `dropPlannerState()` 里清掉 —— **不写 localStorage、不写 plan 文件**（§四十五）。
- `openPlanner({ planId, taskId, attempt })` 能直接定位某一次老尝试：打开面板就
  展开它并滚到视口内（会话里的「关联任务」入口用得上）。

### 语义未变

这一节**没有引入任何新状态**：`nextAction` / `attentionState` / `uiStatus` /
`displayStatus` / `attemptCollapsed` 这类字段**一律不进持久化**。判断只用后端已有的
`workflowReason` / `gateState` / `blockedReason` / `verificationActive` /
`reviewGateSummary`。门控文案只按 §二十九 细分了一步 —— 还没跑过的任务写
「尚未产生新结果 · 门控未开始」，不再说「执行未成功」——
**判定条件、放行规则、API 契约一个字没动**，由 `review-gate`(217) /
`verification`(136) / `attempt-lifecycle`(98) / `workflow-relations`(71)
这几个**本轮没有改动**的套件继续背书。

## 八、崩溃恢复

计划存在 **`<PI_GUI_DATA>/plans/`**：

- **不在项目仓库里** —— 执行历史属于本地运行状态，写进仓库会弄脏你的 working tree
- **也不放进 `.pi-gui/config.json`** —— 那是「项目偏好」，计划是「执行实例」，
  两者生命周期完全不同

只在状态真的变了的时候写盘（任务状态变化 / attempt 起止 / 计划状态变化），
不按 token 写；写盘是临时文件 + rename 的原子写。

App 重开时如果看到某个任务还是 `running`，**不会假装它还在跑** ——
原进程已经不存在了，它会恢复成 `interrupted` 并允许重试。

**两条收尾路径不一样，别混**：

| 路径 | 谁做 | 历史里会留下什么 |
|---|---|---|
| **优雅退出**（SIGINT → `scheduler.shutdown()`） | 同步收尾 | 补一条 `outcomeStatus=interrupted` 的 attempt，**带**已冻结的 `verificationSnapshot` 与 `sessionId`（它们还在内存里） |
| **硬崩**（进程被杀，没来得及收尾） | 下次启动 `store.recoverAll()` | 也补一条 `interrupted` 的 attempt，但**只写真的知道的**：attempt 号与 `startedAt`（开始时已落盘）。`verificationSnapshot` / `sessionId` 只在内存里，崩了就没了 ⇒ 一律 `null`，`filesChanged=[]` + `changeCaptureIncomplete=true` + `changeEvidence` 标 `unavailable`（**没有机会采集结束状态，绝不拿「现在的工作区」补一份**）。**不猜。** |

> ⚠️ **为什么硬崩也要补这条**：不补的话会出现「任务显示被中断，但历史里
> **完全找不到这次执行**」—— 界面的 attempt 列表是空的，用户会以为记录丢了。
> 补一条「结论明确、细节留空」的记录，比留一个说不通的空档诚实。
> 去重靠 attempt 号：同一个号不会记两次（优雅退出已经记过的那种，任务状态不是
> `running`，本来就走不到这条路径）。

> ⚠️ **崩溃恢复只在进程启动时做**（`store.recoverAll()`）。曾经写成「每次 load
> 都恢复」，结果前端一轮询详情就把**正在跑**的任务翻成 interrupted ——
> 光看文件分不出「上个进程死了」和「本进程正在跑」。

## 九、边界

- **不自动创建 git commit / push / reset / clean**。Agent 可以改工作区，
  但提交由你决定。
- `verification` 是**任务侧**的验证要求：Agent 执行时按它自检；Planner 的编排**不会**
  偷偷替你跑它。Pi GUI 自己那条「独立验证」（P9）是**你点了才跑**的，而且用的是
  执行开始时冻结的命令与工作目录。
- 所有 Agent 都经过适配器调用：**`shell:false` + 参数数组**，没有一处拼接
  命令字符串。Agent 的 stdout 是不可信文本，前端渲染路径一次 `innerHTML`
  都不用（见 [security.md](security.md)）。
- 不提供「客户端传任意可执行文件」或「把 shell 命令当 agent」的入口。

## 十、当前限制

- 只在**一个工作区串行**跑，没有并行、没有跨机器、没有云端队列。
- Agent 之间不会互相通信，也不会递归创建任务。
- `claude` 的调用方式按**官方 CLI 文档**实现，**尚未在真实 CLI 上端到端验证过**；
  首次真跑时可能需要微调一两个 flag。
- `opencode` **只做探测、没有写调用参数** —— 缺可核对的 CLI 样本，
  照印象写参数比报「不可用」更危险（错参数会以「跑起来但结果不对」的形式出现）。
- `gemini` 没有 JSON 事件流，Timeline 只能显示 stdout 文本摘要
  （**不伪造工具事件**）。

## 十一、相关测试

`npm run test:planner`（115 条）：Plan / Task 模型、DAG 校验（id 唯一 / 依赖存在 /
无自依赖 / 无环 / 有入口 / 未知 agent / cwd 逃逸）、Scheduler 状态机（依赖解锁 /
失败暂停 / 取消≠失败 / 重试 attempt++ / 单活跃 / 崩溃恢复）、Agent registry 探测、
进程层（真子进程打 ENOENT / 超时 / 取消 / 进程树 kill / stdout 截断 /
args 不被 shell 解释）、持久化与隔离、SSE 事件字段，外加 fake-agent 的完整
Scheduler E2E。全程 `os.tmpdir()`，不联网、不消耗模型额度。

`npm run test:workflow`（71 条，P7）：任务 ↔ 会话与任务 ↔ 文件的全部关系语义 ——
sessionId 的确定性与合法性、不支持的 Agent 记 null、retry 保留旧会话且产生新会话、
cancelled / failed 保留关系、filesChanged 的新增 / 修改 / 删除 / rename、
相对路径与 `..` 逃逸、并行不串、串行不重叠、项目归属（403 / 跨项目拒绝）、
持久化与重启、老计划与坏关系的兼容、元数据隐私（不夹带 prompt / 绝对路径）、
从任务打开会话（含「任务运行中拒绝」「会话已删除」「无关联会话」三种降级）、
反向查询、以及中断恢复（不猜最终变化）。见 [workflows.md](workflows.md)。

> Agent 探测那几条是**用 fixture 驱动**的（造一个假的全局 npm 目录，
> 把 `env.APPDATA` 指过去），不依赖「跑测试这台机器装了什么」。

`npm run test:reviews`（132 条，P8-A）：审阅的数据契约与并发写者 —— 归一化与
旧数据兼容、`verificationSnapshot` 的冻结时机、审阅资格（成功可接受 / 失败与取消
与中断不可接受 / 运行中不可审阅）、按 attempt 精确定位、`revision` 冲突
（含**真的并发**两个请求只允许一个成功）、持久化与清除、重试不覆盖历史、
计划编辑不擦审阅、跨项目 403、隐私、写盘失败如实报错。

`npm run test:lifecycle`（98 条，P8-B）：retry / cancel / stop / shutdown /
restart 对**历史**的影响，以及运行期的状态所有权（active Plan 下 retry 被拒、
cancel / skip 作用于 `active.plan` 且不被收尾写盘冲掉）。见
[workflows.md](workflows.md) 第六节。

`npm run test:ui` 里的 **P8-C 段**（63 条）：人工审阅的前端行为 —— 三态文案、
哪些执行结论不能「接受」、编辑态与字数上限、保存 / 清除走的接口与
`expectedRevision`、失败显示后端原话且输入不丢、冲突保留输入且不自动重试、
验证快照三种情形、当前 diff 的两个分支（有差异给按钮 / 已 clean 给说明）、
20 个文件收起、说明的 XSS（注入节点为零）、Plan 汇总的最新 attempt 规则
与分母、以及切项目之后回来的响应不写界面（stale 守卫）。
视觉场景见 [testing.md](testing.md)。

P14-D 后 Planner 的唯一 renderer 挂在 Stage Work Surface。`plannerAlive()` 同时校验项目代号和 Surface 实例；切走会丢弃未保存的审阅草稿与 Attempt 临时展开状态。历史 Diff 仍为二级 Modal。DAG、审阅门控与验证判定未改，见 [work-surfaces.md](work-surfaces.md)。
