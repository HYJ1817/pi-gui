# 供应商与认证

本文描述认证 owner 与公开合同，不是验收通过声明。2026-11-28 重构的冻结源码参考见
[源码对照](provider-auth-rebuild-reference.md)，当前证据和未验证范围见
[重构验收材料](provider-auth-rebuild-acceptance.md)；后者完成前不得沿用历史 P25 通过结论。

Provider 描述模型来源与公开认证方法；Auth 描述 **Pi 确认的本地状态**。
「已连接（本机凭据）」只表示 Pi 确认保存了 OAuth 登录，不证明远端账户仍有效，
也不证明下一次模型请求一定成功。API Key 配置证据同样不等于账户认证成功。
未知字段保持 `null`，界面显示「未知（无法确认）」。Pi SDK/AuthStorage 是 OAuth 协议和
原生凭据事实的唯一 owner；GUI 不另建 OAuth secret store、账户凭据缓存或第二认证 controller。

## 原生入口与身份

公开 `ModelRuntime` 入口包括 `getProviders`、`listCredentials`、`checkAuth`、
`login`、`logout`；2026-11-28 的只读 SDK 调查核对的是已安装 Pi 1.6.0，不再以旧文档的
Pi 1.0.0 作为当前版本事实。聊天 RPC 没有 login/logout 命令；GUI 不模拟它们。
`server/provider-auth-sdk.js` 只从主聊天 Pi 已证明的 launch identity 解析同一安装包
根公开 export，再由隔离 worker 调用 SDK。没有合格公开 API 时降级为官方交互式
`pi` 的 `/login <provider>`、`/logout` 说明；普通 renderer 和 HTTP 不读取 `auth.json` 原文。
方法存在不代表所有版本的凭据写入、存储资格或 Runtime 同步均已合格；这些门控分别核验。

API Key 凭据不再以固定 Pi 版本名单判断可用性：隔离 worker 对实际安装包的公开 SDK 检查
方法、离线内存 Runtime 和返回形状；暂存、保存、回读及清除继续各自核对实际结果。兼容更新
不需逐版登记。管理页内置 modelOverrides 仍单独限制于 Pi 1.5.0、1.6.0、1.8.0，
其他版本的凭据检查标记为 inspection-only，不授予内置模型覆盖资格。隔离 worker 使用 `ModelRuntime.create` 的离线模式，
通过 `getProviders` 确认内置身份，并在凭据文件存在时交叉核对 `listCredentials` 与
`readStoredCredential`。新自定义标识必须确认不属于内置供应商且凭据槽为空才能保存。
OAuth SDK 是否可用、凭据适配是否合格、Windows 存储权限、桌面隔离和 Runtime 同步仍各自门控。
桌面私有桥不永久缓存 SDK/存储失败的资格；后续状态检查可重新探测，并区分
`sdk_unqualified`、`storage_unqualified`、桥不可用与功能关闭。修复资格不要求重启应用，
资格失败本身不会修改目录 ACL。2026-12-08 新增应用内修复：主进程私有 IPC 获取绑定真实路径与 DACL 的一次性计划，原生确认展示影响范围；仅用户确认后限制指定节点上其他账户的危险权限，不递归修改用户目录，不移动 Pi 凭据或会话。计划阶段不打开 auth.json 内容；后续加固和保存中的私有 Pi 读写不向普通 renderer 或诊断输出凭据。机制和待完成的默认环境验收见 [P0 整改记录](provider-key-p0-remediation.md)。

Windows ACL 子进程检查采用异步调用。仓储只将通过见证核对的只读正向存储资格缓存至多
5 秒，同一见证的并发检查复用一份 Promise；文件/目录身份或 stamp、配置/认证材料变化、
写事务、修复或保存准备使旧证据失效。失败不保留为成功缓存。缓存仅减少只读探测，
保存仍调用 fresh `prepareCredentialStorage`，不能凭缓存批准原生写入。

OAuth 登录资格来自当前 Runtime descriptor 实际公开的 `auth.oauth` 方法及其 `canLogin`，
不是由供应商名称、存储槽、metadata marker 或 `isSubscription` 推断。`isSubscription`
仅作分类：`true` 为 subscription，`false` 为 oauth-account，缺失/未知保持 oauth 中性分类；
API-key-only provider 不生成 OAuth tile。mixed provider 保留原 API-key 配置 tile，同时独立呈现
Runtime OAuth tile。API-key 与 OAuth 是两个方法入口，不合并成一种认证事实。
入口资格看当前管理快照的 SDK 能力以及**目标 provider**实际公开的 OAuth method 和 `canLogin`；目录顶层 `readbackFresh:false` 若仅因其他 runtime-only provider 的凭据状态未知，不得遮蔽已明确的目标登录方法。此分离只允许开始目标登录，不产生任何凭据/成功事实：本地凭据仍须严格 fresh read，登录/退出终态仍须经目标槽位的独立回读确认。

GUI 不复制 OAuth 协议常量，callback、PKCE、凭据保存和 token refresh 均归 Pi 管理。
Pi 原生凭据是每个 provider 的单槽，不是 GUI 自建的多账户数据库；账户身份只用 `providerId`，
不从凭据推测 email、账户名、套餐或远端有效期。`checkAuth` 的 OAuth 本地结果及
`status:'connected'` 不证明远端验证成功，GUI 不主动声明 `remoteVerified:true`。

## 用户级认证流程

`server/provider-auth.js` 是唯一用户级 flow owner，独立于项目与 Composer 模型代次。
快照为 `{ok, capability, providers, flow, sync, readbackFresh}`；`readbackFresh` 是显式 boolean。
descriptor 只包含白名单元数据、本地凭据三值、方法与模型摘要。flow 带 `id`、`generation`、
`revision`，交互另带 prompt ID，旧回复不能应答新步骤。

`GET /api/provider-auth` 刷新快照。该路由及其五个 POST 都是 application scope，
不依赖 Classic/Runtime owner；`public/api.js` 的认证 POST 使用 `applicationScoped:true`。
这不豁免应用 token、Host、Origin 与本地访问控制。POST 子路由为：

| 路由 | 请求字段 | 行为 |
|---|---|---|
| `/login` | `providerId`, `authType: "oauth"` | 开始 Pi 原生 OAuth |
| `/logout` | `providerId` | 移除 Pi 保存的认证 |
| `/respond` | `flowId`, `promptId`, `value` | 应答当前授权回复或方法选择 |
| `/cancel` | `flowId` | 取消当前流程 |
| `/sync` | 无 | 重试聊天 Pi 与模型状态同步 |

状态闭集为 `starting`、`waiting-browser`、`waiting-device-code`、`waiting-input`、
`verifying`、`success`、`cancelled`、`failed`。URL、设备码、授权回复、方法选择、
取消与超时都有明确阶段；错误和进度采用固定文案，不回显 SDK 原始消息。

新的目标化入口 `openProviderOAuthLogin` 只观察/操作指定 provider 的用户级 flow；
发起新登录前读取现有快照，同 provider 的在飞流程可续接，不以重渲染再起登录。
登录与退出共用 `oauth-session.js` 的单一前端 session/poller；账户 logout 不另建 modal 或第二套
poller。独立 management GET 是退出终态的一次性核验，不是另一个 flow owner。
关闭按钮、Escape、遮罩与显式取消共用取消和回读路径；不能把取消未确认写成成功关闭。
`oauth-session.dispose()` 只卸载观察，不表示底层认证已经取消。旧通用认证面板的卸载语义
不能套用到新 OAuth 对话框。SDK prompt 自行取消时，GUI 清除相应旧输入并等待 Pi 回调。

前端核对 `providerId/operation/flowId/generation/revision/promptId`，拒绝旧流程、旧问题及
倒序快照；OAuth 页面不持有原生 token，只支持 `text/manual_code/select` 三种
Pi OAuth 交互，不接受 `secret`。API Key 的内联输入走下述独立管理合同，不经过 OAuth
`/respond`；prompt 回答不是凭据存储，也不改变 Pi/AuthStorage owner。

### 必须满足的 fresh-readback 成功资格

1. `GET /api/provider-auth` 每次回传顶层 `readbackFresh`，且值必须是 boolean；只有 `=== true`
   表示该次 SDK 认证状态读回可信。缺字段、`false`、HTTP/网络异常、超时或 unknown 都不新鲜。
2. 后端 `login/logout` 只有在原生操作之后完成 fresh read 才能生成 `success`：login 要求目标 provider
   同时满足 `authenticated === true`、`authType === 'oauth'`、`credentialStored === true`；logout 要求目标槽
   `credentialStored === false`。SDK Promise resolve、POST 旧 terminal 或 operation 已结束都不够。
3. `GET /api/provider-management` 也必须每次 fresh read；顶层 `readbackFresh` 与 `auth.readbackFresh`
   必须同为严格 `true`。若 native 私有 inspector 失败，或 `present/type` 与 SDK 事实不一致，目标认证事实降为
   unknown，且管理快照 freshness 变为 false。
4. renderer 在终态之后必须另发独立 `/api/provider-auth` GET；只接受与本次
   `providerId/operation/flowId/generation/revision` 精确匹配、仍是同一终态、`readbackFresh === true`
   的结果，并核对目标槽：login 为 `true`，logout 为 `false`。缺失、false、异常、timeout、foreign、older、
   contrary 或 unknown 结果一律不能触发 `onAuthenticated`。成功 POST 或历史 terminal success 不能替代这次 GET。
5. 账户登出在上述终态核验之外，还必须再做一次独立 management GET，要求该快照顶层与 `auth.readbackFresh`
   都严格为 `true`，且同一 `providerId` 的管理/auth 投影均确认 `credentialStored === false`；任一读回缺失、失败、
   unknown 或仍显示已存均不报告登出成功。

失败不代表 Pi 没有落盘：原生写入可能已提交而强制回读失败。后续新 GET 可以更新当前本地事实，
但不得追认或改写已经 `failed/unconfirmed` 的旧 flow；重试仅可重读，不得因读回不确定而重放 login/logout。
`onAuthenticated` 只用于经上述独立 auth GET 确认的 login success。`startProviderOAuthLogout` 复用同一个
session 核心但没有登录 modal，也永不调用 `onAuthenticated`。实现与自动化结果不等于真实 GUI 或第三方 OAuth 验收。

## 凭据边界与聊天同步

环境变量凭据会进入 Pi 进程及它启动的 bash/其它命令，包括
`OPENAI_API_KEY`、`OPENROUTER_API_KEY`、`ANTHROPIC_API_KEY`。
这支持环境变量 Provider 认证，不意味着 API Key 对工具不可见。
建议使用最小权限、受限额度的 key，并信任执行工具的工作区。
`PI_GUI_TOKEN` 继续必须从 Pi 子进程环境剥离。Pi GUI 不从 Provider/Auth 配置、
认证状态或 Diagnostics 主动投影 key 原文。工具若主动读取并输出这些变量，
Pi 的 `tool_execution_end` / tool result 可将其作为普通工具输出返回，继而可能
进入 Pi 会话、模型上下文、SSE 和 GUI 工具结果（DOM）。当前没有承诺对任意工具
输出做通用 secret redaction。
SDK worker 的秘密隔离不改变 Pi 工具对继承环境的访问权限。

OAuth token、SDK 返回的 Credential 与旧 Key 原值只在私有 worker 内处理，worker
stdout/stderr 丢弃，不向 HTTP 响应、SSE、DOM、诊断、日志或草稿投影。授权链接必须通过
安全 URL 检查。2026-12-08 用户明确撤销“完整 Key 不进入普通 renderer”的限制：合格桌面的
供应商表单直接接收本次新 Key，经应用认证的 `POST /api/provider-management/credential-stage`
送入原有私有 worker 暂存；不再打开独立粘贴窗。该 HTTP 请求体是明确授权的新收集面，
不能继续宣称普通 renderer/HTTP 与完整 Key 隔离。OAuth `/respond` 和普通配置写入仍不接收
原文 Key。自定义模型配置的非秘密编辑仍可使用环境变量引用；既有磁盘密钥保留但没有读回接口。

新建 API 预设默认使用手工密钥入口及独立 `-api` 身份，避免占用内置 OAuth/环境认证槽。
表单的新 Key 只放当前对话框的输入 DOM 与局部内存状态，不放配置草稿、快照或持久缓存。
显示/隐藏只作用于这个新值；编辑时输入为空表示保留旧 Key。点击“拉取模型”“测试连接”、
单模型“测试”或“保存服务”时先建立草稿并即时暂存非空新值。拉取和测试后保留本次输入，
可在原字段显示、隐藏或编辑。修改后下次操作使用新值，删空或取消输入会撤销本次新值。只在
“保存服务”时经 Pi 原生登录接口落盘。`set/clear/discard` 分别表示暂存新值、暂存清除、
丢弃本次暂存；清除须明确确认，遇同槽 OAuth 替换/清除还须确认该影响。取消输入不删除
已存 Key，关闭/换草稿撤销内存暂存与发现授权。

本地输入要求 Electron 主窗资格、直属后端私有 IPC handshake、正常沙箱、无调试入口及
启用输入功能，不依赖 Pi 版本或 SDK 可用性。SDK 不可用时仍可编辑新 Key，操作时报错并保留输入；
内存暂存另检查公开 SDK 契约，原生存储 ACL 资格独立判断。`storage_unqualified` 时可输入、暂存并按网络许可
测试本次新 Key，但 `nativeCredentialPersistence:false` 仍表示当前不能证明可保存；暂存不写
`auth.json`，也不触发目录权限修复。只有主保存才 fresh prepare 存储并由私有 worker 调用
Pi 原生 login/logout；存储不合格时拒绝凭据写入。Web、远程/复用后端、无私有桥或调试/无沙箱
环境仍禁用输入；OAuth 可用不推出密钥输入资格。新流程扩大了普通 renderer
脚本/XSS 的信任范围，原输入窗的隔离与 CSP 不能当作内联表单的保证。认证与 CSP 的实际
边界见[安全说明](security.md#p25-原生认证边界)，当前实测状态见[本轮变更记录](provider-management-rebuild-plan.md#13-2026-12-08-内联-key-与网络兼容调整)。

当前桌面凭据桥只公开 `status`、`repairStorage` 与 `closeDraft`，独立 CredentialSheet、
其 preload/页面及凭据 `open/cancel`、flow/nonce 协议已移除。管理表单先使用已有快照呈现，
后台单飞 status 只更新凭据区域；不因窗口重新获焦重读整份快照，显式重试及修复完成后再探测。
`discoveryModes` 由后端真实 transport 接线给出，不能从存储资格或前端输入状态推导；
`pi-credential` 的存在也不替代每次请求的草稿、目标、凭据代次与私有桥授权。

若保存超时发生在异步存储准备阶段，SDK 在准备结束后复查 abort，禁止迟到的原生写入，并
通知既有停止/回读收敛路径。只有 fresh 回读及存储资格核对成立才解除该请求的写入隔离；
否则保持 `credential-unconfirmed`。收敛不追认原提交成功，也不自动重放 login/logout。

自定义环境变量引用可以保存给 Pi 使用，但不授予 GUI 任意读取环境秘密的能力。GUI 自己的目录和
测试请求只读取审核过且用户明确选中的固定预设变量，并校验预设身份、Base URL、API 与引用名。旧服务兼容原预设 ID；新服务要求匹配的 `catalogId` 与该预设的 `-api` / `-api-2` 至 `-api-999` 独立 ID。输入或已保存的
自定义变量名不能扩大范围。`modelsUrl` 只存 GUI metadata，不改变推理地址；跨 origin 的目录请求
不携带推理 Key。literal loopback 无 Key 服务使用非秘密 Pi 注册占位值与 `localNoAuth` 标记，
GUI 网络不发送这个占位值。具体 DTO 及限制见[前端合同](provider-management-frontend-contract.md)。

原生 Key 的暂存/保存目标限 HTTPS 或 `http://127.0.0.1`、`http://localhost`、
`http://[::1]`；其余明文 HTTP 返回 `credential_transport_unsupported`，不是端点改绑冲突。
保存资格不等于 GUI 网络发送许可：目录/单模型测试仍要求回环目标显式授权且不携秘密，
因此本机 HTTP Key 可保存不代表能通过 GUI 目录或测试请求发送。已有认证服务跨目标仍须无凭据复制。

登录、退出、取消或失败后都重新读 Pi 状态，不能凭 Promise 成功推断凭据已保存；
freshness false/unknown 不代表未落盘，也不回滚 Pi 的原生写入。生产 `server.js` 注入的是
`providerConfigSync.oauthSnapshot/retry/observe`，不是 `provider-auth-runtime.js` 中带重启的
历史辅助实现。**认证后不强制重启 Pi、不终止会话，不自动 `set_model` 或修改当前模型、项目偏好、
Pi 全局默认。**模型、当前选择与思考档位继续由聊天 RPC 回读，认证 adapter 不替 Composer
选择模型。相同 launch identity 的项目切换或重启不重启认证；安装包身份变化使旧 flow 失效。

生产配置同步是独立的只读 Runtime 核验：不会 restart、不会 `set_model`，也不会修复或改写当前模型。
它核验已运行目标的 owner/epoch、launch 凭据指纹、sessionFile/文件身份、空闲状态及模型/思考档位
前后稳定性。旧进程、忙碌或无合格 session 见证时保持 pending，稍后重试不等于热重载承诺。
同步合同为 `idle/pending/syncing/applied/error`；认证快照将 `applied` 投影为 `synced`。
同步 `error` 与认证 flow 的 `failed` 不同，认证 `success` 也不推出同步 `applied`。
版本资格以同步实现的独立门控为准，不能由 SDK 方法存在放宽。当前只读 Runtime 同步的
明确版本集合仍为 1.5.0、1.6.0；凭据适配允许 Pi 1.8.0 不代表现有 1.8.0 Runtime 已可
自动核验为 `applied`，未取得同步证据时继续保持 `pending`。

Pi 更新、扩展安装或受控 CLI 已在进行时不启动新认证；认证在飞时也不允许开始更新或安装。
聊天任务本身不阻止登录，只读同步核验需等待目标空闲。登录与只读同步不会主动验证
API Key 或 OAuth 的远端有效性。管理页的“测试连接”只读目录，目录 200 不能证明 Key 有效；
用户显式点击单模型“测试”才发一次最多 16 输出 token 的原生协议推理请求，可能产生用量，
其成功仅证明该次目标模型请求得到合格响应，不升级 OAuth、本地凭据或其他模型的全局状态。
拉取与测试会先更新内存草稿并直接携 `confirm:true`，无须另开目录授权窗；
后端的精确目标、凭据代次、私有桥和有界 permit 检查仍须成立。
如果自动推导的目录返回 HTML 首页，拉取与连接测试会继续尝试本次授权内的下一条候选路径
（例如从 `/models` 到 `/v1/models`）。不跟随网页链接或重定向，401、403、429 立即停止。
显式填写的 Models URL 只请求该地址。目录探测不会修改推理用的 Base URL。

退出只由 Pi 删除目标 provider 的原生凭据槽，不删除 models/config、GUI metadata、环境变量
或其他 provider 的凭据，也不强制改变当前/默认模型；环境变量或自定义配置仍可能提供认证。
GUI 内单飞不构成外部 CLI 并发 CAS：同 provider 外部凭据变化仍是需明示的残余竞争边界，
不能通过 GUI 手写 auth 文件补锁。测试与离线视觉入口见 [testing.md](testing.md)。

P25.2 的原生额度查询使用同一个私有 Auth worker。ModelRuntime 确认 Provider
存在，worker 内获取凭据并调用已有 DeepSeek/OpenRouter adapter，仅规范化额度
与存在/支持/认证/查询成功四个事实返回主线程。额度超时与取消不结束正在进行的
OAuth。OpenRouter 显示 Key 限额；没有可靠 adapter 或凭据类型不适用时返回
unsupported。详见 [状态恢复与稳定元数据](runtime-recovery.md)。

### 会话标题的独立文本生成

`server/session-title-sdk.js` 复用同一套 Pi 包解析（`resolveAuthSdk`）与
`ModelRuntime.create({authPath, modelsPath})`，在独立 worker 里读取**同一份**
auth / models，用让首条回复成功的那组 provider/model 调一次 `completeSimple`。
它不登录、不改凭据、不要求额外 API Key；认证方式（API Key / OAuth / 订阅 /
自定义 provider）与远端有效性仍由 Pi 决定，GUI 不复制供应商客户端。

worker 只回传标题文本（≤512 字符，主进程再按标题规则校验）、`stopReason`
与三个数字 usage；SDK 错误原文、stdout/stderr、凭据、完整回复都不跨线程。
worker 环境会剥掉 `PI_GUI_TOKEN`。worker 身份包含 auth / models 文件的
`mtimeMs:size` 指纹：用户登录、登出、切换订阅或修改 provider 配置后，
下一次标题调用会重建 worker，不继续持有过期的凭据或旧模型表。
标题生成失败只影响标题，不改变供应商连接状态，也不阻断聊天。
每次生成会消耗少量模型用量，设置页有说明；
当前 Pi 不提供该能力时按三值降级（未知 ≠ 不支持）。

## 实现文件

| 范围 | 文件 |
|---|---|
| 原生认证与回读 | `server/provider-auth-sdk.js`、`server/provider-auth.js`；生产只读同步为 `server/provider-config-sync.js`，`server/provider-auth-runtime.js` 为历史/测试辅助 |
| API Key 内联收集与原生链路 | `public/provider-management/connection-fields.js`、`dialog.js`、`public/api.js` → `server/provider-management.js` 的 `/credential-stage` → `server/provider-credential-bridge.js`、`provider-credential-sdk.js`、`provider-credentials.js`。`electron/provider-credentials.cjs` 仅负责桌面资格/状态、草稿撤销与原生 ACL 修复确认；独立 CredentialSheet 及其协议已移除 |
| 目录与显式单模型测试 | `server/provider-management-discovery.js`、`server/provider-discovery-consent.js`、`server/provider-network.js`；安全事实与页面/打包验收分开 |
| 后端接线与安全出口 | `server.js`、`server/router.js`、`server/providers.js`、`server/rpc-bridge.js` |
| 前端 | 目标化流程：`public/provider-management/oauth-session.js`、`oauth-login.js`、`oauth-login.css`；调用：`public/api.js`；兼容入口：`public/providers.js` 的 `openProviderAuthPanel()`；安全 URL helper：`public/provider-auth.js`（旧通用 renderer 已移除）；任务文案：`public/provider-auth-copy.js` |
| 离线认证测试 | `tests/provider-auth.cjs`、`tests/provider-auth-runtime.cjs`、`tests/provider-oauth-session.cjs`、`tests/provider-oauth-login.cjs`；实测范围见本次验收，不由文件存在推定通过 |
| 已有回归与视觉 | `tests/smoke.cjs`、`tests/models-api.cjs`、`tests/capability-install.cjs`、`tests/visual-harness.cjs`、`tests/cdp-shot.cjs` |
| 测试入口 | `package.json` |
| 文档 | `README.md`、`docs/architecture.md`、`docs/security.md`、`docs/testing.md`、`docs/provider-auth.md` |
| 实施记录 | `docs/superpowers/specs/2026-10-03-provider-auth-design.md`（历史设计，现行入口见本表） |

本次供应商专项的源码对照和验证限制见[重构方案](provider-management-rebuild-plan.md#12-2026-12-07-供应商专项实现对照)。
受控 socket 与 UI fixture 只证明对应受控路径；本机曾出现普通 Windows 沙箱
`0x80000003` 与 `--no-sandbox` 开发回退，均保留。后续正式 Electron 副本已在正常沙箱完成
CredentialSheet 暂存、Pi AuthStorage 保存、重启、替换、清除、取消及端点变更阻断验收，且密钥
哨兵未出现在固定日志/配置扫描面。该证据使用隔离目录与无价值测试 Key，不升级为真实用户目录、
真实账户或商业远端通过。
上述完整链属于历史 r4/r5 副本，须与含后续修复的最终组合包分别核对；当前部分验收及最终组合包状态以[实现记录的证据分层](provider-management-rebuild-plan.md#验证记录与证据层)为准。
这些历史 CredentialSheet 结果不证明新内联流程通过。旧窗口真实 DeepSeek 目录及推理应答的
历史证据另见 [P0 记录](provider-key-p0-remediation.md)；新内联、默认用户目录与最终组合
产物的当前实测和未验证项也以该记录为准。生产 UI 渲染/API doubles 不证明真实原生确认、
凭据落盘或商业远端，不能据此宣称最终默认环境验收通过。
