# Chat Agents 多 Provider 工作台实施计划

基线为 feat/chat-agents 的 ffa2073d，与远端 main c311ce25 文件树相同。[调研](../research/t3-code-agent-architecture.md) 后采用下列顺序。先交付能实际执行、归属可核验的组合，再增加驱动。原入口仅在独立 Codex 中绑定一个模型，项目 Pi 模型、工具、扩展另有状态源，委派及团队已有派发器、材料与停止屏障。

## 目标架构

```text
Classic / Runtime 的聊天入口 ─── 右栏与项目任务
           ↓                         ↓
当前选择、能力目录、确认预览      委派与团队的角色、预算、材料确认
           ↓                         ↓
  conversations + privateJournal    ledger / teams → dispatch
           ↓                         ↓
宿主资格、临时 profile、Runtime Registry 租约、原生事件和清理
        ↙                ↓                      ↘
Codex app-server      Pi 隔离 RPC           已有项目 Pi RPC
        ↘                ↓                      ↓
     已核实的本机模型路由             项目会话、扩展、工具和审批
```

### 数据与权限

- Provider Registry 是现有 host、driver、项目 Runtime 的只读投影。provider 行含 id、name、enabled、available、account、version、reason、modelCount、capabilities。区分驱动入口与模型服务。Codex 的本机路由与 Pi 的 magpie 路由可指向同一 Grok 服务，不把它展示为已装 Grok CLI。目录要保留禁用和无资格项。
- Agent Registry 的 id、name、runtime、模式、可用性、工具及权限上限由现有适配器提供。独立 codex、pi 与项目 pi-runtime 分别校验，批处理驱动不自动获得交互资格。Claude、Antigravity 等没有交互适配时只展示原因。
- Model Capability Catalog 从 probe 和项目模型列表生成。组合键为 provider、agent、model，模型 ID 保留原生前缀，名称不用来授权。reasoning、tools、contextWindow、费用、预算缺少证据即未知。服务端仅允许证实的参数。Account 状态使用已认证、未认证、本机路由、未知，另列连接与版本。凭据始终留在原宿主。
- 独立聊天 probe 在旧 Codex 返回值上追加 catalog = {providers, agents, models}。model 行含 provider、agent、id、name、reasoning（数组）、tools（数组）、contextWindow、cost、available。submit 保留 model，新增 selection = {provider, agent, model, reasoning, tools, permission}。独立默认值为 default、[]、isolated。任何额外字段、错配、越权都在服务端拒绝。旧客户端仍限原 Codex 契约。
- 项目 Pi 选择由当前 owner/generation 的 Runtime 模型源投影到同一选择器，实际执行保留现有项目输入框、草稿、会话、工具、扩展和审批。独立 Pi 单独签发空目录、无工具、无扩展的一次性 RPC，凭据不复制。禁止从浏览器指定 cwd、配置文件或命令。两种权限域切换须可见。
- 聊天按项目和工作区隔离。逻辑聊天有 revision 和消息序列，每次提交冻结 selection，终态 turn.execution 保存该次经校验的执行配置及上下文模式，历史不随新选择改变。连续相同 Codex 配置复用并两次核对当前原生段。切换或一次性 Pi 使用新段，A→B→A 不隐式找回早期原生段。只发送当前输入和明确确认的材料，历史不跨段传递。项目原生会话 schema 不变。
- 委派和团队由有资格的 Pi 父会话发起，引用明确确认的材料指纹，成员分别校验目标、模型、工具和预算。并行保持独立租约，团队保留角色及成员回执，部分失败不抹掉已完成成员。跨域不继承父进程凭据、目录、工具或写权限。

### 事件、前端与恢复

1. owner、workspaceEpoch 与必要的 branchEpoch 校验通过后，commandId + 规范化请求摘要去重。重复命令返回当时归属，参数变化拒绝。受理、delta、拒绝工具及 terminal 需核对 instance、thread、turn 和序号。前端通过现有 read/live 投影更新，委派及团队共用 dispatch 的执行和停止语义，无新增总线。
2. 终态完成、中断、失败与未知分开。可确认未发送时允许重新确认并创建新命令，超时或丢失回执先读账，未知禁止自动重发。停止请求等待原生终态，清理未确认保留租约和重试入口。预算按原能力执行，未知价格不推算。
3. chat-agents 保留入口及编辑器隔离，agent-platform 装配，agent-conversations 持有本次草稿和下次选择。选择器使用公共 Picker、搜索、Flat Row 和已有 Token。切换作废旧确认，运行中修改仅影响下一次，迟到结果不能覆盖新选择。时间线显示每次执行归属。右栏复用同一委派与团队组件。
4. 迁移采用增量字段。读取旧私有账本时沿用旧模型和 Codex 原生绑定，不猜测旧消息的额外参数。项目 Pi 会话无迁移。回退先停执行并确认清理，保留私有账本备份，禁用 Chat Agents，再按逆序回退本地提交。旧客户端不得继续写多段账本。

## 实施与验收顺序

|阶段|文件与工作|通过条件|
|---|---|---|
|0 调研与基线|研究文档、计划、定向基线|溯源可查，记录工作树与现有失败|
|1 目录与适配|server/agent-platform 的 host、catalog、conversations 和 index|目录真实、缺失与未知分开，Pi/Codex 准入独立，拒绝任意模型、路径和越权选项|
|2 执行与历史|私有账本增量字段和原生段校验|同一 id 切换、重启、重放、停止、拒绝、清理与旧数据定向测试通过|
|3 选择与入口|public 下聊天、选择器、项目 Pi 接线和样式|搜索、详情、不可用、参数、运行中切换、历史和项目能力在真实 UI 可核查|
|4 协作|现有 delegations、teams、右栏和定向测试|角色权限上限、并行、失败、取消与重试可核查，部分结果不丢失|
|5 验收|临时 fixture、已授权 Grok、Electron 包、UI 证据与验收记录|记录实际请求与耗时、截图、失败和未覆盖项，独立功能与安全复审，中文本地提交|

风险包括上游目录漂移、模型同名、工作区重绑、失联后重复计费、清理失败和本机路由缺失。首批不引入新依赖、账号托管、未授权网络、跨驱动自动历史交接、任意工具执行、未核实的收费上限或额外 CLI。后续接入需分别获得驱动、权限和验收证据。无推送、PR、合并和发布授权。
