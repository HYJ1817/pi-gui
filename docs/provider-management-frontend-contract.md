# 供应商管理前端合同 v1

服务名称不是主键。同名时列表、操作与删除确认用稳定标识区分，不覆盖、合并或改写导入的服务。表单修正错误时只清除已修正字段的提示，不重建当前输入框。草稿、凭据暂存和提交请求各等待本地端点至多 45 秒；停止等待不代表撤回写入。提交超时保留草稿，提示核对配置，不自动重试；未变更的手动重试沿用请求 ID。迟到回执不能覆盖更新的编辑。发出最终提交前如果又输入了本地密钥，保留该输入并等待用户再次明确保存；最终回执等待期间暂禁密钥编辑。配置已保存、凭据失败或不明时立即展示部分结果，后续配置读取最多 15 秒，可显式重读；在读取到已保存服务前不允许再次提交。

HTTP 入口为 `/api/provider-management`。自 P6 起该入口默认开启；管理员可在启动后端前设置 `PI_GUI_PROVIDER_MANAGEMENT=0` 显式关闭。关闭时该路由返回 `unsupported`，旧路由继续使用同一仓储。请求通过 [public/api.js](../public/api.js)，校验和状态枚举见 [contract.js](../public/provider-management/contract.js)。页面使用应用级鉴权，无须传 Runtime owner，但仍受 token、Host、Origin 访问控制。示例包含供应商、模型、认证、冲突和降级状态。[非秘密 UI fixture](../tests/fixtures/provider-management-scenarios.json)

2026-11-28 provider-auth 重构的[源码参考](provider-auth-rebuild-reference.md)与[验收材料](provider-auth-rebuild-acceptance.md)分别记录参考依据和实际证据。2026-12-07 供应商专项的当前源码映射、根因与验证限制见[重构方案的本次实现记录](provider-management-rebuild-plan.md#12-2026-12-07-供应商专项实现对照)。本合同说明 DTO/操作边界，不代表正常 Windows 沙箱、真实账户或完整 canonical 已通过；受控 socket 与 UI fixture 不能替代这些验证。

## 当前可用接口

| 方法 / 相对路径 | API 方法 | 请求 | HTTP 200 结果 |
| --- | --- | --- | --- |
| GET `/`（根路径无尾斜杠） | `fetchProviderManagement()` | 无 | `Snapshot` |
| GET `/services/:serviceId/cache` | `fetchProviderServiceCache(id)` | 无 | `{ok:true,serviceId,sourceKind:'cache'\|'none',cachedModels?,cacheStale?,cachedAt?}`。服务端按当前权威配置与认证来源解析目标；只读内存缓存，不联网、不写草稿。 |
| POST `/drafts` | `saveProviderDraft(body)` | `{requestId,expectedRevision,serviceId?,draftId?,expectedDraftRevision?,draft}` | `{ok:true,draftId,draftRevision,connectionRevision,targetFingerprint,credentialState,consentState,consentId?,consentExpiresAt?,cachedModels,sourceKind}` |
| POST `/credential-stage` | `stageProviderCredential(body)` | `{requestId,draftId,draftRevision,mode,input?,confirmOAuth?}`；`mode:'set'/'clear'/'discard'` | `{ok:true,credentialState:'staged'/'clear-staged'/'none'}`，只返回状态，不返回输入 |
| POST `/commit` | `commitProviderDraft(body)` | `{requestId,expectedRevision,action,serviceId?,draftId?,draftRevision?,credentialAction?}` | `{ok:true,revision,serviceId,saved:true,credentialSaved:null,credentialState:'none',operationId:null,sync}` |

`Snapshot` 为 `{ok:true,schemaVersion:1,revision,readbackFresh,capabilities,catalog,services,auth,sync}`；
`readbackFresh` 是显式 boolean，`auth.readbackFresh` 必须描述同一次管理 GET 的认证读回。
`revision` 和 `targetFingerprint` 为不透明字符串，`draftRevision` 和 `connectionRevision` 为正整数。
`sync` 为 `{state:'idle'|'pending'|'syncing'|'applied'|'error',reason,runtimes?}`，逐目标事实为
`{id,kind,state,reason}`；只有只读协调器回读确认后才出现 `applied`。配置落盘成功只说明配置已保存，
Runtime 是否生效另看 `sync`；认证 freshness 与 Runtime sync 是不同事实。当前只读 Runtime
同步仅明确允许 1.5.0、1.6.0，凭据适配或 modelOverrides 允许 1.8.0 不代表当前 1.8.0
Runtime 自动取得 `applied`；没有相应同步证据时保持 `pending`。

| 快照字段 | 结构和读法 |
| --- | --- |
| `catalog[]` | `{id,name,category,authMode,connection,suggestedEnvReference?,providerId?,enabled?,disabledReason?}`。`category` 为 `api-key/subscription/oauth-account/oauth`。API-key-only provider 不生成 OAuth 项；Runtime 公开了 OAuth method 的 mixed provider 仍保留 API-key 配置 tile，并另有 OAuth tile。方法资格来自当前 Runtime 的公开 OAuth method 与 `canLogin`；`isSubscription:true/false/missing` 只分别分类为 subscription/oauth-account/oauth，不授权登录。自定义端点与 OAuth 卡可以没有连接，表现为 `connection:null`。`enabled` 缺省可选择。按 `category` 分组，搜索使用 `name`、`id` 和 `connection.baseUrl`。 |
| `services[]` | `{serviceId,providerId,catalogId,displayName,enabled,connection,credentialState,authentication,source,envReference,authMode,models,selectedModelIds,modelOrder,readOnly,compatibility}`。稳定身份为 `serviceId=providerId`，配置与 native 按 ID 单行投影；有真实 configuration 时 configuration 优先于 native。`source` 为 `configuration/native-oauth`，是投影来源，不是另一份认证事实源；`authentication` 为 `{credentialStored:boolean\|null,configured:boolean\|null,remoteVerified:null}`。native-only 行的 `connection:null`、`models:[]` 合法，均不等于认证失败。`catalogId/connection` 可为 null；`selectedModelIds:null` 表示继承现有列表，空数组表示没有选择；`modelOrder` 是 GUI 次序。兼容 `credentialState:{state,source}` 的 source 为 `env/literal/command/pi-credential/unknown/none`；`saved` 只说明本地配置或凭据证据，不证明远端有效。未知认证须读三值 `authentication`，不能把旧 `credentialState.state:'none'` 当成确定无凭据。`envReference` 只回传 `$NAME`/`${NAME}` 引用；字面量、`!command` 等恒为 null。编辑引用提交 `{type:'env',reference}`，不把引用名当密钥。 |
| `models[]` | `{modelId,providerId,configSource,effectiveValues,editableOverrides}`。`configSource` 为 `configured/builtin-override/native-oauth`。`effectiveValues` 包含可用字段与只读三值 `toolCalling/streaming`；缺少字段表示未知或继承，不补造模型参数。native 模型来自认证状态与聊天模型的安全投影；没有模型不撤销已保存登录的本地事实。 |
| `auth` | `{sdkAvailable,readbackFresh,piVersion,providers,flow:null}`。`readbackFresh` 为显式 boolean，且须与管理快照顶层 freshness 一致；`piVersion` 为版本字符串或 null。每个供应商含 `{providerId,displayName,status,authType,authenticated,credentialStored,authConfigured,remoteVerified,canLogin,canLogout,methods,models}`。`status` 为 `connected/disconnected/unknown/unsupported`，`authType` 为 `oauth/api-key/environment/null`。`credentialStored` 表示 Pi 本机槽是否有凭据；API Key 常见组合为 `true` + `status:'unknown'`。`authConfigured` 表示 Pi 的本地认证配置证据，不是远端探测结果。两者均保留三值，不能只看 `connected` 或把 null 压成 false；`connected/authenticated:true` 对 OAuth 只说明 Pi 本地 OAuth 检查成立。`remoteVerified` 恒为 null。方法为 `{type,canLogin,isSubscription}`，type 为 `oauth/api-key/environment`；`isSubscription` 缺失保持 null，仅用于分组，不作为 OAuth method 或登录资格。活跃 flow 仍从 `/api/provider-auth` 读取。 |
| `capabilities` | `{rawKeyInput,keyStaging,nativeCredentialPersistence,privateDesktopBridge,oauthLogin,discoveryModes,modelOverrides,syncMode,reasons}`。本地输入取私有 status 的 keyInput，不要求 SDK 资格；内存暂存要求私有桥完成握手及实际 SDK 契约。原生存储 ACL 单独决定 `nativeCredentialPersistence`，不关闭已合格桌面的 `rawKeyInput/keyStaging`。保存仍需 fresh prepare，不能凭暂存能力或缓存批准原生写入。`discoveryModes` 只允许 `none/environment/pi-credential`，由后端真实 transport 接线给出；只有 `authorizeNative/executeNative/nativeCurrent/verifyNative` 四个 hook 都为函数才声明 `pi-credential`，不依赖首次桌面握手或存储资格，前端不自行添加模式。模式声明不替代每次请求的私有授权。`syncMode:'deferred'` 表示 P3-C 已提供只读同步核验。`oauthLogin` 在认证 SDK 可用时为 true，否则为 null；每个 OAuth 入口还须用**同一快照**的精确 provider descriptor，确认它公开了 OAuth method 且 `canLogin:true`。全目录 `readbackFresh:false` 可能来自无关 runtime-only provider 的凭据 unknown，不单独否决一个方法已明确的目标登录入口；但该情形下所有本地凭据事实仍是 unknown，登录/退出成功及账户状态必须遵循 auth/management 的严格 fresh-readback 合同。SDK 能力或目标 method 未知/不可用时，入口继续禁用。`modelOverrides` 按其独立版本资格为 true 或 null，不从 OAuth 可用性推导。以快照能力和 `reasons` 渲染对应禁用说明，不得由前端自行放宽。 |

管理 GET 的合格桌面能力投影不执行存储 ACL 检查，`nativeCredentialPersistence:null` 表示此快照没有存储资格结论；没有可用桌面能力时为 `false`。后台私有 status 等待真实只读资格结果后再叠加 boolean；`null` 不代表持久化失败，也不授权写入。

`credentialState.source` 的完整枚举为 `env/literal/command/pi-credential/unknown/none`。正常无凭据服务投影为 `{state:'none',source:'none'}`。对 literal loopback 无 Key 服务，只有 `localNoAuth:true`、固定非秘密 Pi 占位值和 literal loopback 目标三项同时成立时才投影为 `none`；旧 metadata 标记或前端字段不能单独产生该结果。真实 API Key、OAuth 和订阅登录仍分别由最新凭据检查投影，不能用 `none` 覆盖本地凭据事实。

管理 GET 是认证 freshness boundary：每次快照等待 `refreshAuth`，包括 models/config 与 GUI metadata 都为空的冷启动，不能依赖先打开旧认证页预热。响应顶层和 `auth.readbackFresh` 必须都显式为 boolean，且同为 `true` 才可用于 fresh 事实；读取失败、缺失或 auth 事实与独立 inspector 不一致时降为 unknown/false，而不是伪造 disconnected 或远端失效。服务 ID 集合由 config、metadata 与 Pi 确认 `credentialStored:true/authType:'oauth'` 的 native 身份合并；每个 management GET 对 native 身份再独立调用私有 `inspectCredential`，要求 inspector 的 `present` 与 SDK 事实一致；存在时还须 `type:'oauth'`。外部 CLI 登录/退出后的结果也以这次新读回为准。

### 草稿与提交

- `Draft` 包含 `{providerId,authMode,displayName,connection,modelPatches,selectedModelIds,modelOrder,enabled,serviceId?,catalogId?,environmentReference?,piRegistrationReference?,confirmBuiltinOverride?}`。`authMode` 为 `environment/pi-credential/oauth/none`。普通配置的 `connection` 为 `{baseUrl,api,modelsUrl?,headers?}`（native metadata-only 的 null 例外见下条），API 枚举为 `openai-completions/openai-responses/anthropic-messages/google-generative-ai`。两个 URL 都须为无用户信息、查询或片段的 HTTP(S) 地址；`modelsUrl` 是完整目录地址，只存 GUI metadata，不进入 Pi provider 配置，不改变推理 `baseUrl`。跨 origin 的目录不携带推理 Key。`environmentReference` 仅在 environment 模式允许，值为 `$NAME` 或 `${NAME}`；可保存给 Pi 使用，不授予 GUI 读取任意进程环境变量的能力。GUI 网络只读取审核过且用户明确选中的预设固定变量；同时校验 Base URL、API、引用名与服务身份。旧配置无 catalogId 时只允许原预设 ID；独立 API 服务要求匹配的 catalogId 与该预设 -api / -api-2 至 -api-999 的 ID。catalogId 本身不授权任意环境读取，引用不匹配时不替换成其他变量。`piRegistrationReference` 保留为 `none` 模式回环注册的兼容引用；新的 literal loopback 无 Key 配置可由后端写入固定非秘密 Pi 占位值，并以 metadata 的 `localNoAuth:true` 识别，GUI 网络不发送该占位值。
- native OAuth 元数据编辑是单独的窄合同：`authMode:'oauth'`、`connection:null`、`modelPatches:[]`，外层 `serviceId` 与 `providerId` 相同，提交只允许 `action:'update'` 与 `credentialAction:{type:'keep'}`。不携带 `piRegistrationReference/confirmBuiltinOverride`；后端在配置/metadata 存在性判断之前，必须经私有 fresh inspect 确认目标槽 `present:true/type:'oauth'`，否则拒绝。metadata 的 `source:'native-oauth'` 只是跨重启身份 hint，无授权力，不能单独产生 OAuth method、连接态、凭据真值或写入资格。此路径只改 GUI 名称、启用、选择与排序，不建伪 models/config provider、不更换凭据、不克隆账户、不提供虚构 Endpoint；`null` 连接不能用于 create/clone 或凭据写入。首轮 native-only commit 缺陷已修并有作者回归，不再作为待修项；合同仍不充当整体验收通过证明。
- 每个模型 patch 为 `{modelId,operation:'upsert',set?,unsetFields?}` 或 `{modelId,operation:'remove'}`。允许 `name/contextWindow/maxTokens/reasoning/input`，两个 token 参数为正安全整数，输出上限不得超过上下文，`input` 为由 `text/image` 组成的非空去重数组。`unsetFields` 移除覆盖并恢复继承。未提交的字段原样保留。模型 ID 唯一且最长 300 字符，最多 3000 项。`selectedModelIds` 和 `modelOrder` 包含相同 ID，顺序由后者决定。首次建立内置覆盖需 `confirmBuiltinOverride:true`，且以后端确认的能力为准。
- 创建草稿省略 `draftId/expectedDraftRevision`。编辑草稿同时提交两者。更新与复制传外层 `serviceId` 作为来源，复制的 `draft.providerId` 填新 ID。若草稿内含 `serviceId`，须与外层一致。仅连接身份或认证来源改变时递增 `connectionRevision`。草稿响应中的 `credentialState/consentState/cachedModels/sourceKind` 描述这份草稿，服务的已有凭据状态仍从快照读取。授权完成后，同一草稿的投影会带上与当前草稿、目标和认证代次绑定的 `consentId/consentExpiresAt`；它只是不透明句柄，不含凭据。`close-draft` 或换目标后该句柄失效。没有当前草稿授权时，投影可返回**目标缓存**：`sourceKind:'cache'`、`cachedModels`（候选模型，`configSource:'cache'`，过期条目带 `cacheStale:true`）与 `cachedAt`。缓存严格绑定 providerId、规范化目标（协议/host/port/basePath）、API、认证来源与凭据代次；只用于首屏候选展示，不联网、不改变既有选择/顺序。60 秒内为新鲜，过期后最多保留 15 分钟并明确标记；目标/认证/凭据代次变化即不再命中。显式撤销授权只撤销联网读取（此后该句柄不能再发起发现/测试请求），已缓存的目标级元数据仍可只按 `sourceKind:'cache'` 展示，绝不作为最新结果，也绝不自动选择。迟到的缓存响应必须仍属于发起请求时的服务与目标，否则丢弃。
- 复制不要求修改端点；副本标识须独立，不能覆盖已有配置、内置标识或已占用的 Pi 槽。副本冲突时“换用新标识”只更换草稿目标并定位到可编辑标识，保留名称、连接与手动配置，撤销旧目标的暂存、发现与缓存，不自动提交。无法确认目标空闲时仍拒绝保存。
- GUI 停用只改变候选可见性。Classic、Runtime（含草稿）、项目默认和备用选择器依据服务的完整 `providerId` 与 `enabled` 投影，不以目录登录能力、显示名或同名模型替代。首次管理读取未确认前不开放新候选；失败可重试，后续读取异常沿用已确认状态，明确 `unsupported` 才按兼容模式显示。已选模型、项目偏好、备用顺序、最近使用及 Pi 的真实目录均保留；停用并不注销账户、切换会话或清除凭据。
- `commit.action` 为 `create/update/clone/delete/disable/enable`（P6 增加与 `disable` 对称的无草稿 `enable`，只改 GUI 元数据）。前三种携带 `draftId/draftRevision`，除 create 外均需 `serviceId`。删除和停用省略草稿和凭据操作。`credentialAction` 可省略或为 `{type:'keep'}`、`{type:'env',reference}`、`{type:'none',confirmed:true}`。复制使用 `authMode:'none'`、新 provider ID 和 keep，复制结果只保留允许的模型字段。已有认证或认证不明的服务换端点时走复制。内置服务删除表现为停用。
- 草稿保留 15 分钟。写操作用独立 `requestId`，重传同一请求时保持 ID 和请求内容，内容变化时换 ID。commit 结果收据持久化，草稿收据在内存中。`config_conflict` 先重读快照并比较编辑内容，`draft_conflict` 用新草稿重新提交。P3-A 已实现原生凭据 `{type:'apply-staged'}` 与 `{type:'clear-native'}`：配置先落盘，凭据结果再以 `saved/cleared/saved-credential-error/credential-unconfirmed` 独立返回。
- revision 只在签发它的后端实例中有效。重启后应先刷新快照。若在重试已完成的 commit，仍使用原请求和 ID，保留中的收据会返回原结果。新自定义 ID 必须有 SDK 对内置身份和凭据槽的明确证据。Pi 1.10.0 支持这项只读检查。凭据已占用时返回 409 `credential_conflict`，身份或凭据状态未知时返回 503 `credential_unavailable`，界面保留草稿并提示检查 Pi 版本和认证配置。

`/credential-stage` 是 2026-12-08 经用户授权新增的原文 Key HTTP 收集面，不能把“草稿不含秘密”
解释为“HTTP 从不接秘密”。`set` 必须携带 `input`（1–8192 UTF-8 字节，拒空串、NUL、换行）；
`clear/discard` 禁止 `input`，`confirmOAuth` 若存在须为 true 且不能用于 discard。OAuth 槽冲突
返回 `oauth_conflict` 和 `oauthConflict:true`，经明确确认后用新 requestId 和 `confirmOAuth:true`
重发；该确认不是目录许可或 ACL 修复批准。成功的 set/clear 只在私有 worker 暂存，主保存以
`apply-staged/clear-native` 消费。discard 返回 none 只表示本次暂存已放弃，不表示旧 Key 不存在。
后端核对草稿 revision、连接、凭据 revision、worker epoch、期限与单飞；取消或断连传播 abort，
迟到结果不能用于新草稿。重复 requestId 的同内容请求复用内存回执，变内容返回
`request_id_conflict`；内存回执只留进程私有随机 HMAC 指纹、Promise/固定结果和期限，不保留
原请求体，不写入持久 commit 收据或 journal。

## P3 已接通的接口

P0＋P1 曾对以下有效请求返回 HTTP 422 `{ok:false,code:'unsupported',message,retryable:false}`。P3-A/B/C 已按下列冻结形状接通；能力仍由快照的 `capabilities` 与 `reasons` 逐项门控，不能仅凭接口存在就显示可用。

| 方法 / 相对路径 | API 方法 | 请求 | 后续结果 |
| --- | --- | --- | --- |
| POST `/discovery-authorizations` | `authorizeProviderDiscovery(body)` | `{requestId,draftId,draftRevision,confirm:true,rememberTarget}` | `{ok:true,consentId?,expiresAt?,targetSummary,requiresDesktopConfirmation}` |
| POST `/discovery-authorizations/revoke` | `revokeProviderDiscovery(body)` | `{requestId,consentId}` | `{ok:true,revoked:true}` |
| POST `/discover` | `discoverProviderModels(body)` | `{requestId,draftId,draftRevision,dialogGeneration,requestSeq,force,consentId?,confirm?,allowLocalEndpoint?}`；需有效 `consentId` 或 `confirm:true` | HTTP 202 `{ok:true,operationId,consentId}`，结果由 operation 读取；含 `models/sourceKind/stale/count/change/elapsedMs` 及请求绑定版本，`change` 为与同目标前次目录相比的 `{added,removed}` 或 null |
| POST `/test` | `testProviderConnection(body)` | 同 `/discover` | HTTP 202 `{ok:true,operationId,consentId}`；仅请求目录 GET。结果含 `reachability/modelListAccess/credentialAccepted` 三值、`inferenceVerified:false`、`evidence/elapsedMs/checkedAt`。目录 200 不证明 Key 有效；携认证请求的 401/403 可证明该次认证被拒绝。 |
| POST `/model-test` | `testProviderModel(body)` | `{requestId,draftId,draftRevision,dialogGeneration,requestSeq,force,modelId,confirm:true,allowLocalEndpoint?}` | HTTP 202 `{ok:true,operationId,consentId}`；对该模型发一次当前协议的最小推理 POST，最多 16 输出 token。结果含 `modelId/inferenceVerified/reachability/credentialAccepted/evidence/elapsedMs/checkedAt`，`modelListAccess:null`；不返回模型正文。 |
| GET `/operations/:id` | `fetchProviderOperation(id)` | 无 | `{ok:true,kind,state,revision,result?,error?}`。发现结果含归一化 `models/sourceKind/stale/count` 和请求绑定版本 |
| POST `/operations/:id/cancel` | `cancelProviderOperation(id,body)` | `{requestId}` | `{ok:true,state:'cancelled'}` |
| POST `/sync` | `syncProviderConfiguration(body)` | `{requestId,revision}` | HTTP 202 `{ok:true,operationId,sync}`。同一请求标识可重取受理回执；在 `/operations/:id` 读取 `kind:'sync'` 和 `result.sync`。重试仅核验已运行进程。 |

`capabilities.syncMode:'deferred'` 表示可以读取同步状态和发起只读重试。`sync.runtimes` 只包含活动目标的 `{id,kind,state,reason}`，其中 `kind` 为 `classic` 或 `runtime`。操作完成后 `sync.state` 仍可能是 `pending`，例如进程启动时尚未加载本次变更。旧配置 revision 的新重试返回 409。

管理接口错误为 `{ok:false,code,message,retryable,fieldErrors?}`。400 `invalid_request` 的 `fieldErrors` 只含字段名和 `invalid`。409 包含 `config_conflict/draft_conflict/request_id_conflict/provider_exists/credential_target_conflict/credential_conflict/oauth_conflict/expired`。423 为 `config_busy`。422 还包含 `config_invalid/config_unsupported/config_unsafe/credential_transport_unsupported`。503 覆盖不可读、写入失败和待恢复。管理 API 客户端沿用 `{ok:false,network:true,error}` 的传输错误形状。operation 中的 401/403/404/429 保留专用错误，其余供应商 HTTP 错误以 `http_error` 加数值 `status` 返回；402 显示“供应商拒绝了请求（HTTP 402）”，5xx 显示服务暂不可用及具体 HTTP 状态，不折叠成网络失败，不返回供应商原始 body，也不由通用 402 自动推断账户余额。

点击“拉取模型”“测试连接”或单模型“测试”会先建立/更新内存草稿，若有新 Key 则即时调用 `/credential-stage`，成功后再提交本次操作的 `confirm:true`，无须先保存服务或另开输入/目标授权窗。后端仍重读目标、凭据来源与代次，并签发有界 permit；`confirm:true` 不绕过桌面私有桥、SDK、已存凭据目标绑定或网络策略，也不授予密钥输入/写入资格。旧 `/discovery-authorizations` 与撤销接口保留兼容。单模型测试 permit 另绑定 `purpose:'model-test'` 与 `modelId`，不能拿目录许可发推理请求；测试会产生供应商用量，不因目录可读而自动执行，也不批量遍历模型。四种协议分别使用 chat/completions、responses、messages 和 generateContent 的原生请求形状；正常响应还须符合对应协议结构，HTTP 200 或任意 JSON 不算推理成功。

暂存/保存允许 HTTPS 或 hostname 为 `127.0.0.1/localhost/[::1]` 的本机 HTTP，其他明文 HTTP
返回 `credential_transport_unsupported`，不引导无意义的“复制到新端点”。GUI 网络仍禁止向
回环目标携秘密，且显式本地无认证授权、控制端口和 DNS 检查独立成立；可保存不等于可通过
GUI 目录/测试发送。公网 HTTPS 的解析可接受 `public` 与 `benchmark`（`198.18.0.0/15`、
`2001:2::/48`）组合以兼容 fake-IP TUN，连接固定到核验地址，TLS 校验原域名；私网等混入
仍拒绝，benchmark 不产生 LAN 或 HTTP 凭据例外。[完整网络边界](security.md#供应商目录测试与导入)

OpenAI 兼容目录将 `max_output_tokens` 归一化为 maxTokens；`input_modalities` 只投影 text/image，
`output_modalities` 用于安全输出能力分类，`effort.supported_levels/default_level` 校验后仅可
补充 reasoning=true，不创建 thinking 档位；`api_capabilities` 仅校验有限嵌套形状后丢弃。
未知键和错误形状仍拒绝整项，不把供应商原始条目或协议能力对象放入草稿/快照。

## OAuth 和内联凭据输入

沿用 `/api/provider-auth` 和 [现有 OAuth 合同](provider-auth.md)，不另建认证 owner。GET 返回 `{ok,capability,providers,flow,sync,readbackFresh}`，顶层 freshness 必须显式为 boolean。五个 POST 都为 application scope：`/login` 用 `{providerId,authType:'oauth'}`，`/logout` 用 `{providerId}`，`/respond` 用 `{flowId,promptId,value}`，`/cancel` 用 `{flowId}`，`/sync` 用 `{}`。成功返回同一快照，失败返回 `{ok:false,code,error}`。`value` 仅为当前 `text/manual_code/select` 的授权交互值，不接收 secret/API Key。

`oauth-login.js` 导出 `openProviderOAuthLogin` 和无 modal 的 `startProviderOAuthLogout`，登录/退出共同使用 `oauth-session.js` 的同一个 session/poller，按 provider、operation、flow、prompt、generation、revision 防止迟到响应串线。终态后必须另行执行 auth GET；只接受严格 `readbackFresh === true` 且 `providerId/operation/flowId/generation/revision` 与当前 terminal 完全一致的结果，并核目标槽：login 为 `credentialStored:true`，logout 为 `false`。POST 的旧 success、缺失/false/异常/timeout/foreign/older/contrary/unknown GET 均不足以成功；只有登录真 success 才触发 `onAuthenticated`。账户 logout 还须额外通过独立 management GET，要求顶层与 `auth.readbackFresh` 均严格 true、同一 provider 的管理凭据事实为 false。失败不证明没有落盘；后续读回只更新新事实，不追认旧 failed flow，重试不重放原生 login/logout。关闭/取消须等待同一流程取消与回读，dispose 不是取消凭据。OAuth success 不等于 management sync applied；logout 不删除 config/env/其他凭据，也不自动改当前/默认模型或重启 Pi。API Key 在供应商表单内联输入，OAuth prompt 仍不接受 secret。

普通 preload 的 `providerCredentials` 只公开 `status()`、`closeDraft({draftId})` 与无参数
`repairStorage()`，分别负责桌面资格、撤销和权限修复。入口先校验当前主窗身份及正常沙箱/
无调试资格，再经直属后端 IPC handshake。`status` 包含
`{ok,epoch,keyInput,stagingEnabled,sdkQualified,keyStaging,nativePersistence,reason,storageRepairAvailable}`
状态；`keyInput` 由合格桌面、当前私有握手及功能开关决定，不依赖 Pi 版本或 SDK 可用性。
`keyStaging` 另要求实际 SDK 契约，不取决于 `nativePersistence`。后者单独描述
当前存储见证；为 false 时显示原因与可用修复动作，仍允许合格的内联输入/内存暂存。
SDK 不可用时仍可编辑新 Key，显示保存/使用错误及重试，保留输入；Web、远程/复用后端、
无桥或沙箱资格不足时禁用。独立 CredentialSheet、其页面/
preload、`open/cancel` 以及 flow/prompt/nonce 凭据协议已移除，没有旧粘贴窗兼容入口。

已有管理快照立即用于首屏，后台单飞 status 叠加私有桥、本地输入、暂存与持久化能力，变更时
局部更新凭据区域，不重建整份编辑表单，也不为取得能力额外 GET 管理快照。管理 GET 自身
复用同一在飞请求；窗口重新获焦不自动重读快照或探测状态，显式重试和修复完成后可重新
探测。`discoveryModes` 保留后端快照值，不能由 status 反向推造。

`closeDraft` 只携草稿标识，关闭或换目标时撤销暂存及发现授权。
`status.storageRepairAvailable === true` 时显示修复动作，由原生对话框展示实际目录 scope 并
明确确认；普通页面仅收到 `{ok}` 或固定 `code`，不收到路径、SID、计划 ID 或 DACL。修复完成
重读桌面资格并局部更新凭据区域；取消保留草稿，确认等待期间暂停当前表单提交/网络，作废等待草稿的请求代次，
旧请求不自行恢复。焦点只在未转移到其他控件时恢复。私有帧的公共字段仍为
`{type:'provider-credential',action,requestId,backendEpoch}`，仅保留下表四个 action；
内联 set/clear/discard 使用上述管理 HTTP 合同，不构造 flow/nonce。
[私有帧校验](../public/provider-management/contract.js)

| 私有 action | 附加字段 |
| --- | --- |
| `plan-storage-repair` | 无。后端固定路径生成一次性计划，仅发送到主进程 |
| `repair-storage` | `planId`。主进程原生确认后发送，绑定 epoch、期限、token、身份和 DACL |
| `capability` | 无 |
| `close-draft` | `draftId` |

私有 SDK 适配验证实际公开契约及暂存、保存和清除结果；凭据不设固定版本名单。内置 modelOverrides 保持独立的 1.5.0、1.6.0、1.8.0 版本资格。SDK 契约、存储权限和桌面资格分别判定；SDK 不可用不禁用本地输入。桌面 status 短时缓存及单飞绑定当前直属后端，负资格不永久缓存；乱序响应及已关闭弹窗不接收旧结果。可返回 `sdk_unqualified/storage_unqualified/bridge_unavailable/key_input_disabled` 等原因。`providerKeyInputEnabled` 自 P6 起默认开启；管理员显式设为 `0` 时关闭输入和暂存，存储资格不足则只阻止原生写入。存储仓储的异步只读正向资格按文件/目录见证缓存至多 5 秒，并合并同见证的在飞检查；见证变化、写事务、修复和保存准备使缓存失效，主保存始终 fresh prepare。成功保存区分 `saved` 和 `credentialSaved`，后者允许 `true/false/null`。配置已保存但凭据失败时保持草稿与右栏，显示 `saved-credential-error`。凭据结果不确定时显示 `credential-unconfirmed`：回读只描述 Pi 的当前状态，不能证明本次写入或清除成功，只有提交回执的 `credentialSaved/credentialState` 才是本轮结果的依据；GUI 不自动重发；凭据已保存但待同步时展示 `saved-pending-sync`。[当前安全边界与绑定规则](provider-management-rebuild-plan.md#13-2026-12-08-内联-key-与网络兼容调整)

异步存储准备期间若保存超时、SDK signal 已 abort，SDK 等准备或失败清理结束后报告停止，并在派发前
复查 abort，不能继续调用 worker 原生保存。提交保持原 `credential-unconfirmed` 回执；只有
停止后的 fresh 回读与存储资格核对成立，既有 journal 才可标记停止并解除后续写入隔离。
核对失败继续保持隔离，不自动重放，也不把停止确认展示为原提交成功。

当前表单只在输入 DOM 与对话框局部内存持有本次新 Key；显示/隐藏不能读回旧 Key。
编辑空输入保留旧值，明确“清除”才形成待清除动作。拉取/测试/保存先即时 stage 新值，
拉取与测试成功或失败都保留本次输入，可随时显示、隐藏、编辑，不展示暂存状态。
同一目标重试可复用有效暂存，过期后须重新输入，不能改用旧密钥或匿名重试。
编辑后下次操作先更新凭据，并立即清除旧密钥的连接和单模型测试结果。删空、取消输入、换目标或
关闭表单会撤销对应暂存。保存提交期间暂停编辑，确认已保存配置后清空本次输入。
清除与同槽 OAuth 替换须确认。新建 API 预设默认手工输入并使用独立 `-api` 身份，
避免占用内置 OAuth/环境槽；环境变量仍须显式选择。主页面 XSS 可以读取新输入，不能
沿用旧 CredentialSheet CSP/隔离结论；应用认证的实际作用与 CSP 范围见
[安全说明](security.md#p25-原生认证边界)。新内联的默认用户目录、最终组合产物与真实原生
链路验收状态见 [P0 整改记录](provider-key-p0-remediation.md)；生产 UI 渲染/API doubles
与旧 sheet/DeepSeek 证据均不继承为真实凭据持久化通过。

## P4 界面与 P5 集成状态

用 fixture 的 `live` 作为当前合同示例，用 `fixturesOnly` 试做尚未开放的交互。固定布局包含网格、连接与凭据区、左候选和右已选栏，CSS 使用既有 `--ds-*` tokens。主题由根节点 `data-theme` 控制，两种主题使用同一 DTO。`modelOrder` 只改变 GUI 顺序，模型能力和 Pi 默认值保持原有语义。

采用 [合同状态枚举](../public/provider-management/contract.js) 区分对话框、凭据、发现、操作和同步状态。授权之后的效果绑定 `connectionRevision/targetFingerprint/dialogGeneration/requestSeq`，过期响应不得覆盖草稿。失败保留右栏、已编辑参数和选择，旧缓存标 stale。示例 `fixturesOnly` 中的已保存、自动发现和受限输入只用于练习状态切换，运行页面通过 `capabilities` 判断实际可用性。

P5 的集成继续复用 `/commit` 的 `apply-staged/clear-native`、草稿授权句柄、`/discover` 与
`/test` 的 202＋轮询以及只读 `/sync`；关闭、换服务/认证来源调用 `closeDraft`。
2026-12-08 将收集入口改为当前表单内联新值及 `/credential-stage`，主页面短暂持有新 Key，
配置草稿及回执仍仅含状态/不透明句柄，不直接读写 `auth.json`。迟到或换目标的结果继续丢弃。

候选与已选列表各按 120 行分批呈现，搜索或更换草稿重置批次；“显示更多”只改变呈现数量，全选仍作用于当前筛选集合。成功拉取更新目录数量和增减统计，远端不再列出的已选/已配置模型保留并标“远端未列出”；失败、空结果和取消不删除右栏或已编辑参数。协议与模型推理能力选择复用共享 `createPicker`，表单显式使用 `tabBehavior:'advance'`。

“导入服务配置”只在本地把无密钥 JSON 填入新草稿，不联网、不保存、不覆盖已有服务。顶层白名单为 `displayName/name/providerId/baseUrl/api/modelsUrl/headers/models`，模型为字符串 ID 或仅含 `id/name/contextWindow/maxTokens/reasoning/input` 的对象；未知字段（含 key、token、command）和不在下述白名单内的 headers 整体拒绝，模型参数继续经过同一合同校验。输入上限 1,000,000 字符、3000 模型，同 ID 去重，服务 ID 冲突生成新 ID。导入后仍由用户检查并显式保存；当前不解析 curl/env 原文、带凭据链接或外部 deep link。

## 客户端标识请求头

高级设置与 JSON 导入仅支持 `User-Agent` 和 `Originator`。名称不区分大小写，保存为标准名称，同名重复字段拒绝。值为 1–256 位可见 ASCII 字面量，首尾不得有空格，不得包含 `$` 或以 `!` 开头，避免触发 Pi 环境插值或命令执行。API Key 仍由凭据层管理。

这些请求头随草稿保存到 Pi `models.json`，用于同源目录、连接测试、单模型测试及后续 Pi 聊天。编辑时省略 `headers` 保留原值，空对象移除可编辑的安全字段；已有不透明认证头或非字面量字段原样保留，不读回普通配置界面，也不因此允许修改凭据目标。跨 origin 的 Models URL 同时去掉推理 Key 和客户端标识头。旧 `/api/providers` 保存、配置投影和 models 接口遵循同一白名单。

已知 builtin 仅有 headers/模型覆盖而继承端点时，管理投影从保存守卫使用的同一固定目录预设取得成对的 Base URL/API，便于重开编辑；清空覆盖后已有 builtin 管理记录仍可编辑。此投影不把端点写入配置，也不授予凭据或联网权限；未知自定义、非法显式地址、不同协议和 native OAuth 行不据名称推断连接。

`headers` 属于连接身份：修改后旧授权、目录缓存和推荐上下文失效，原生暂存凭据须重新确认。OpenAI 兼容目录中的 `supported_endpoint_types` 仅在有界字符串数组形状下忽略，不能据此推定聊天、工具或流式能力。未知字段与错误形状仍拒绝。
