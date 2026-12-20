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

仅为当前选中的普通会话恢复运行实例。重新连接时先从 Registry 更新运行身份、事件与实时审批，原生历史用于恢复消息。恢复不发送任务、追加指令或审批答复。旧运行失效时移除审批和定时器。不能根据会话空闲或文本相同推断旧任务执行成功，也不能据此判定外部命令已停止。

同一会话的并发恢复共用一次准入。进程意外退出时，已绑定的当前会话可自动重建一次。若新进程没有完成绑定，或未接收新任务就再次退出，停止自动拉起，显示「会话恢复失败」和「重试」。网络失败或短时维护后最多再尝试一次恢复，仍须验证工作区、后端代次和原生定位。主动关闭及只读搜索不触发这条退出恢复路径。后端通过已有的 `runtime.resume_failed` 与 `runtime.start_failed` 记录失败阶段与错误码。

普通输入只按同一运行身份和请求的实时 Pi 回执确认接纳。旧请求的终态不能清除新输入。已接纳但未结算的原文、回执前被新编辑替代的原文按项目、工作区及代次、会话和原生会话隔离，再按写入实例和请求区分，每个请求至多保存 128 Ki 个 UTF-16 码元。成功终态清理相应副本。无法确认的副本只保留文本，可从会话菜单「复制暂存输入」，没有审批参数或可执行载荷，不填回发送框，不限制新操作。存储配额耗尽时提示原文未保存。

项目首发正文与发送标记按会话 ID 独立保存。旧共享槽有首发标记时只交回指定会话，无标记时只交给原项目可复用草稿。迁移先保存目标并回读，再移除来源。原生草稿冲突时保留两份文本，附件沿用独立上传身份。

### 项目草稿索引与备份

`conversations.json` 决定哪些记录存在，`project-drafts.json` 以会话 ID、创建请求 ID 和类别证明草稿身份。两个文件分别以同目录独占临时文件写入、刷新并替换。创建时先发布索引，再发布会话清单，两次替换之间可能中断。孤立索引项不能创建会话。清单完整但索引损坏、丢失或缺少对应证明时，保留历史会话，将无法核验的草稿标记为不可用。相关的启动、首次发送、附件操作和丢弃必须重新核验，禁止猜测草稿类别或覆盖受损索引。

已登记草稿在异步准入、执行配置解析、适配器创建、启动与已有实例复用时都要复核索引。索引失效后撤销该实例，等待已获得的资源完成清理才释放租约。启动等待在全局生命周期队列以外完成。

备份前退出使用该数据目录的应用并确认后端停止。将两个文件、原生会话和上传目录作为同一时点的一组保存，另保留浏览器配置目录中的本地草稿。恢复时先保留故障现场，在离线副本上恢复同一组文件，重启核对项目、会话与草稿后再使用。旧版本可能忽略独立草稿类别，降级与再升级都要保留原索引，不以另一时点的索引拼接当前清单。
