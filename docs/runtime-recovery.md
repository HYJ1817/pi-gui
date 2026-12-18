# P25.2 状态恢复与稳定元数据

`server/rpc-bridge.js` 在发布生命周期事件前更新唯一 snapshot：
`state / bridgeInstance / bridgeRun / bridgeRevision / cwd / hasProject / error / hint / maintenance`。
`getState()` 将 state 映射为 bridgeState，并提供独立的 piRunning/pid；
子进程对象、PID、shell spawn 都不能证明 ready。启动后的私有 `get_state`
应答确认 RPC 就绪，数字 ID 应答继续留在后端。错误使用安全固定措辞。

`/api/status` 可独立恢复生命周期。新 SSE 连接同步重放至多 800 条历史事件，
再发不入 backlog、不带历史序号的 `bridge_snapshot`，随后加入 live stream。
历史生命周期标记 `_replay`，Renderer 不用它覆盖当前事实；run 和 revision
防止过期快照倒退。所有状态来源进入同一个 reconcile；每个 ready run 只 boot
一次，不重复读取历史或覆盖草稿。SSE transport 单独维护，仅表示浏览器与后端通道。
浏览器报告离线时主动退役旧 SSE，即使浏览器尚未报 SSE 错误，也会冻结实时工作记录和工具计时，保留草稿并让执行状态显示为未知。浏览器网络状态只是线索，不是后端状态；回环后端仍可重新连接。只有重新连接并完成恢复后才解锁会话操作，不自动重发。
后端实例身份为随机非敏感标识；当前快照可以建立新实例，重置实例内序号与 boot
去重，避免后端重启归零被误判为旧 run。上一实例的 live 事件不能建立新实例。

启动/重启等待时，首次 status 读取之外在 10 秒、20 秒各补偿读取一次。
重复事件不延长期限，不做无限轮询，不自动重启。10 秒后提供重新同步、已有的
带确认重启、诊断三个入口。restart accepted 不代表 ready。

已就绪 Runtime 的显式重启先确认工作区、原生 UUID 定位、原路径与文件身份、会话头和 cwd；
预检失败时保留当前实例、焦点和租约，不推断为新对话。尚未落盘的已证明分支沿用原有单独规则。
预检不是启动授权：关闭后的恢复仍重新准入、校验历史；期间文件变化则拒绝启动，不猜测其他文件。

原生额度查询复用 Pi ModelRuntime 的 Provider descriptor 与私有 Auth worker。
worker 内解析凭据并调用已有 DeepSeek / OpenRouter adapter，仅规范化结果跨边界。
缓存身份为 SHA-256，不包含明文 key；额度超时/取消不终止并行 OAuth worker。
自定义 models.json 配置沿用后端解析；NewAPI 必须显式选择 adapter。
OpenRouter 展示的是当前 Key 额度，不是账户 Credits。存储类型不决定额度接口
能力：DeepSeek/OpenRouter 由私有 worker 调用 Pi ModelRuntime.getAuth()，最终
AuthResult 含 apiKey 才请求接口；OAuth 转换仍由 Pi 完成，无 apiKey 才 unsupported。
已存在但没有验证过 adapter 的供应商返回 unsupported。SiliconFlow 保持 unsupported。

普通会话列表按有效 header.createdAt、Pi header.timestamp、严格文件名创建时间
倒序；同时间或未知创建时间按稳定 identity 字典序。mtime/updatedAt/current 不参与。
标准 Pi pending 文件名与最终 header 使用同一时间，落盘前后顺序不变。
任意显式文件名且未落盘的 pending 无创建证据时保持未知；不伪造当前时间。
归档与取消归档恢复创建位置。搜索保留独立的相关性与更新时间排序。

回归入口：`npm test` 内的 bridge-state-recovery、native-provider-quota、
stable-session-order。真实 Chromium 夹具：P25_2_HARNESS=1 启动 visual-harness，
再运行 recovery-shot；它使用生产 SSE bus 验证 >800 事件后的新页面和重连。


### 审批与运行结果核对

会话恢复记录不保存审批内容，也不自动重发。在已经观察到启动的、后端持有
请求身份的一轮任务中，交互审批沿用这一请求身份，即使当前窗口错过了启动帧。
只有同一会话、写入者和请求的明确成功终态能清除这条审批恢复记录；未知、
失败、中断、无归属审批、终态未收到以及旧版本没有请求身份的记录仍需人工核对。
不使用空闲状态、旧回复文本或新后端的状态推断旧审批已执行完毕。

项目会话与工作树会话按项目、工作区、工作区代次、会话及原生会话定位。每份待核对内容再绑定后端实例、Runtime ID、运行代次与请求 ID。中央输入区和独立会话面板共用同一发送状态。用户在等待接纳时修改输入，先为原消息保留只读副本，避免进程在 HTTP 返回前退出而失去原文。核对副本不保存附件、审批内容或可执行指令对象。若已有明确归属的正常结束事件，稍后到达的派发响应不会重建该轮记录。

同一后端内的进程退出、运行换代、异常终态或后端重启均可能出现「核对上轮」。先检查原生历史和工作区，再决定是否手动发送。清除核对记录仅作用于此时展示的版本，不批准旧请求，也不清除其他窗口刚追加的内容。

### 项目草稿索引与备份

`conversations.json` 决定哪些记录存在，`project-drafts.json` 以会话 ID、创建请求 ID 和类别证明草稿身份。两个文件分别以同目录独占临时文件写入、刷新并替换。创建时先发布索引，再发布会话清单，两次替换之间可能中断。孤立索引项不能创建会话。清单完整但索引损坏、丢失或缺少对应证明时，保留历史会话，将无法核验的草稿标记为不可用。相关的启动、首次发送、附件操作和丢弃必须重新核验，禁止猜测草稿类别或覆盖受损索引。

备份前退出使用该数据目录的应用并确认后端停止。将两个文件、原生会话和上传目录作为同一时点的一组保存，另保留浏览器配置目录中的本地草稿。恢复时先保留故障现场，在离线副本上恢复同一组文件，重启核对项目、会话与草稿后再使用。旧版本可能忽略独立草稿类别，降级与再升级都要保留原索引，不以另一时点的索引拼接当前清单。
