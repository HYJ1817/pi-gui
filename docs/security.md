# 安全

## Windows 凭据权限的确认修复

`storage_unqualified` 阻止原生凭据持久化，不阻止已合格桌面的内联输入和私有 worker 内存暂存；暂存不写入 Pi 凭据文件，不授予保存资格，也不触发 ACL 修复。不得以关闭沙箱或另一密钥库存储规避持久化门控。对于可证明安全修复的本地目录，Electron 主进程从直属后端取得固定路径计划，在原生确认中展示各节点、主体、危险权限及凭据文件加固影响。普通 renderer 只能无参数请求操作并接收固定结果，不能提供路径、SID、权限掩码或确认标记。没有用户确认不修改现有目录权限，包括默认用户目录。

后端计划一次性使用、有限期限，绑定真实目录身份、DACL 与当前 token。修复用不共享删除的原生句柄固定路径，拒绝 reparse/非固定磁盘/不支持的 ACL，同句柄写入本节点的精确 DENY，不递归、不传播、不删除原 Allow。当前用户及其 token 组、OWNER RIGHTS 等特殊身份不允许自动加 DENY。资格检测仅在 canonical DACL 中抵扣适用于本节点的显式同 SID DENY；继承危险 Allow、InheritOnly 与未知状态不能被当作安全。

Windows 检查凭据存储资格时，祖先目录中无关条目的增删会改变目录时钟。仅在路径和对象身份保持一致、私有目录与文件见证未变、两次完整权限检查的祖先所有者和 DACL 摘要相同的情况下处理这类噪声。若第二次检查期间仍有时钟变化，再用短生命周期的 PowerShell 进程读取同一组描述符，在读取前后及返回时核对完整目录见证。仅时钟噪声可重新取样，最多 16 次。摘要不符、身份变化、取样失败或无法取得稳定见证均拒绝授权。写入仍独立复核，无法排除最后一次核查之后外部主体再改权限。

Pi AuthStorage 仍是持久化 owner，保留原文件格式与槽位。私有暂存目录创建即带单用户 protected DACL；既有 auth.json 加固与 Pi 文件锁协调，发布前再次核对源身份/stamp 与锁归属，拒绝已观察到的并发变化。这不构成任意外部写者的 OS 排斥。Windows DACL 复检与设置也没有原子的 CAS；具备历史 WRITE_DAC 句柄的主体仍可并发修改，权限收紧不撤销历史句柄或逆转既有泄漏。默认环境实测、已知限制和审查状态见 [P0 整改记录](provider-key-p0-remediation.md)；未完成最终默认环境验收前不宣称交付通过。

## UI-5 本地日志边界

本地日志是**观察者**，不是新的业务事实源，也不改变 Pi RPC / Runtime / 审批 / Browser
的判定。

- **不记录原始内容**：不捕获 console / stdout / stderr / 原始 Pi JSONL；日志 API 只接受
  事件目录白名单与字段白名单，未知事件/字段直接丢弃。聊天正文、工具输入输出、配置原文、
  环境变量、凭据、Cookie、Authorization、`PI_GUI_TOKEN`、项目/HOME 路径、Browser 页面
  正文与 URL 查询参数都不在字段表中。
- **错误只记安全线索**：异常 message 不入日志；只保留受控错误名与落在应用自身模块下的
  相对堆栈帧。导出前还会再做一次结构与已知凭据/路径形态复核；无法确认的任意用户文本
  宁可省略，不声称“百分之百脱敏”。
- **进程隔离**：主进程写 `main-*`，后端写 `app-*`，Renderer 不拥有文件系统权限；Renderer
  事件经现有本地令牌认证的 `POST /api/logs/events` 转发。没有并发追加同一文件。
- **不新增任意文件接口**：`/api/logs/*` 不接受路径、文件名或目录；读取、清理和 ZIP 只在
  固定日志目录、固定文件名模式内进行，符号链接与非普通文件被拒绝。
- **认证与导出**：所有 `/api/logs/*` 经过既有 Origin + `PI_GUI_TOKEN` 认证；导出要求
  `confirm:true`，只在浏览器本地生成，不上传、不自动建 Issue、不访问网站、不附带截图
  或聊天历史。ZIP 只含固定五文件，默认最近 30 分钟、最多 5000 条 / 5 MB。
- **失败不扩散**：目录不可写、磁盘满、文件损坏、队列溢出只会让日志状态降级；不会向
  聊天、工具、审批或停止流程抛错。Renderer 日志队列有界，网络失败即停止本轮上报。
- **用户控制**：默认标准级别；详细模式需主动开启并 24 小时后自动回标准。可关闭、
  调整保留期/容量、查看、清理与导出。目录位于用户数据目录，不随项目/会话切换改变。

完整设计与负向测试见 [diagnostic-logging.md](diagnostic-logging.md)。日志测试不是只测
`redact()`：会扫描落盘文件、Renderer 可读数据、状态/条目和 ZIP 每个文件。

## P25 原生认证边界

认证仅加载主聊天 Pi 已证明安装包的根公开 SDK export；HTTP 不能指定模块路径。
worker 不继承 `PI_GUI_TOKEN`，stdout/stderr 丢弃。Pi 返回 token、API Key、
checkAuth 结果原值在 worker 内投影为本地状态与方法摘要，不能进入日志、诊断或 SSE。
原始错误与进度字符串也不传出，失败采用闭合错误码与固定文案。

OAuth GUI/HTTP 仅接受非秘密授权回复和方法选择；该流程需要秘密输入时停止并提供官方
`/login` 降级。普通配置写入 HTTP 不接收新的原文 API Key，仅允许环境变量引用；原有磁盘
密钥保留但不回显。模型 RPC 和供应商配置通过白名单投影，避免扩展凭据字段泄露。
授权 URL 在后端与 renderer 双重检查；系统浏览器入口仍受 Electron 的 URL 校验。
flow/prompt ID 与 revision 防止旧交互覆盖当前阶段，取消与超时传到 Pi 原生流程。
「本机凭据已确认」不等于远端有效性。详见 [provider-auth.md](provider-auth.md)。

2026-12-08 用户明确撤销“完整 Key 不进入普通 renderer”的限制，并要求直接内联输入。
当前新增收集面是供应商主表单及受应用认证保护的
`POST /api/provider-management/credential-stage` 请求体：`set` 携新输入，`clear/discard`
不携输入，响应只返回状态或固定错误。新值存在于本次编辑的输入 DOM、对话框局部内存、HTTP
解析/转发内存和原有私有 worker；草稿 DTO、配置、快照、SSE、日志、持久收据与 journal
不含新 Key。旧 `auth.json` 无原值读回接口；旧 Key 与 OAuth token 不回填页面。
该变更明确扩大了普通 renderer 的 XSS 信任风险，不能把密码遮罩、contextIsolation、
Electron sandbox 当作同页脚本读不到新 Key 的证明。独立 CredentialSheet、其页面/preload
及凭据 `open/cancel`、flow/nonce 协议已移除；原隔离窗口的保证不再适用于当前收集面。

自 P6 起 `providerKeyInputEnabled` 默认开启，管理员可显式设
`PI_GUI_PROVIDER_KEY_INPUT=0` 关闭。内联入口仍需当前 Electron 主窗的桌面 status、
直属后端私有 IPC handshake、正常沙箱/无调试资格。输入不受 Pi 版本或 SDK 可用性限制；
SDK 实际公开契约在暂存及使用时检查，不再使用凭据版本名单。Web、远程/复用
后端、无私有桥、调试/无沙箱环境不开放输入；后端无直属 IPC 或无成功握手时拒绝 staging。
`keyStaging` 与 `nativeCredentialPersistence` 分开：存储不合格时前者仍可为 true，输入、
暂存及被授权的网络测试可继续，后者为 false。保存前必须 fresh prepare 并复检原生存储，
资格不足不能写入凭据。用户目录 ACL 修复继续
由独立原生对话框展示实际 scope 后明确确认，不由 HTTP `confirmOAuth` 或内联输入授权。
SDK 受信任存储使用 Pi 自己的
本机明文凭据文件，因此仍受该文件权限和同一系统用户的信任边界约束；Windows 需验证文件所有者、
受保护的单用户 DACL 与可信祖先。存储资格不合格时拒绝原生写入，不能通过放宽用户真实目录 ACL、
继承宽权限或只检查 mode 位来获得资格。凭据暂存、带凭据发现及写入按实际公开 SDK 契约与
每次操作的绑定、结果核验，不设固定版本名单。包声明 exports 时必须有匹配的根公开入口，
缺失、显式关闭或条件不匹配不能回退 main。公开目标按文件 URL 解析并保持 query/fragment，
拒绝编码分隔符，规范化后的真实文件须位于同一安装包内，不能加载相似命名的字面路径。
运行时以 `--no-addons` 或自定义 `--conditions`/`-C` 改变解析条件（含 `NODE_OPTIONS`），
或使用 Node 启动配置文件时，当前有界解析器不加载 SDK，不读取该配置文件；
本地 Key 编辑仍独立可用。
SDK 契约探针不等于存储资格。
桌面 status 按当前直属后端身份短时复用并合并并发探测；
存储仓储的异步只读检查仅缓存见证一致的正向结果，最长 5 秒，同一见证复用在飞检查。
失败不成为成功缓存，身份/stamp 变化及写事务、修复、保存准备使旧资格失效；保存不消费
只读缓存，而是 fresh prepare 后才把原生操作交给私有 worker/Pi。若此异步准备期间提交已
超时，准备结束后的 abort 检查阻止迟到写入；既有停止通知、fresh 回读和资格核对可解除
写入隔离，但不把旧 `credential-unconfirmed` 回执改成成功，证明不足时继续阻止后续写入。
[当前供应商管理设计](provider-management-rebuild-plan.md#13-2026-12-08-内联-key-与网络兼容调整)

应用 token 仍由 Electron 主进程注入，管理接口仍受回环监听、Host/Origin 和应用认证
约束；这防止未授权来源直接调用接口，不隔离已取得同源脚本执行权的 XSS。
HTTP staging 检查的是后端实例已有的桌面握手、SDK 资格及草稿/凭据绑定，不携 Electron
`senderFrame` 证明，也不要求持久存储 ACL 资格；不能据此声称每个 HTTP 调用者都经过一次
独立桌面窗口身份验证。已删除凭据窗口的 nonce CSP 不保护当前页面；文件/HTML 预览的 CSP
同样只覆盖各自文档。主应用 `public/index.html` 与静态资源出口未配置可继承这些限制的
主页面 CSP，因此不能宣称旧 CSP 已保护内联 Key。继续沿用安全 DOM 构造、
不可信内容隔离、固定错误与窄接口，但本轮并未提供抵御主页面 XSS 的新隔离保证。
清 DOM/丢引用不能保证 JavaScript 字符串内存清零；同用户进程、调试器、剪贴板及系统
截屏风险仍保留。安全审查需按新的 renderer/HTTP 收集面评估，旧隔离结论不自动有效。

### 供应商目录、测试与导入

- 主页面直接内联输入新 Key，显示/隐藏仅作用于本次新值。拉取、连接/单模型测试后保留输入以便查看和修改，同页脚本可读取新值的时间也随之延长。删空或取消输入会撤销本次新值，不删除已存 Key。清除、同槽 OAuth 替换/清除仍须明确确认。
- 明确点击拉取/测试可携 `confirm:true` 直接请求，无须另开目录授权窗。后端仍核验内存草稿、连接、启动身份、凭据来源/代次和私有桥，再签发限时 permit；该布尔值不允许普通页面指定秘密或把既有 Key 改绑到任意目标。携认证服务跨推理目标修改仍须新 provider ID 的无凭据复制。
- 快照 `discoveryModes` 由真实 transport 接线决定：只有 `authorizeNative/executeNative/nativeCurrent/verifyNative` 四个 hook 都存在才声明 `pi-credential`，不依赖首次桌面握手或存储 ACL。模式声明不是秘密访问授权；每次带凭据请求仍须通过私有桥与精确绑定检查，前端不能自行添加模式。
- `connection.modelsUrl` 是 GUI metadata 的完整目录地址，既不写入 Pi provider 配置，也不改变推理地址。目录地址跨 origin 时使用无认证来源，不能携带推理 Key；同 origin 仍受精确目标/路径、DNS 钉定、拒绝重定向、请求时限/响应上限和取消守卫约束。
- 自定义 `$NAME`/`${NAME}` 可保存为 Pi 配置引用；保存引用不是 GUI 读取 `process.env` 的权限。GUI 目录/测试只允许审核预设的固定变量，且用户必须明确选择该同名引用。授权同时绑定可信预设、Base URL、API 和服务身份：旧配置无 `catalogId` 时只接受原预设 ID；独立 API 服务须携匹配的 `catalogId`，ID 仅接受该预设的 `-api` 或 `-api-2` 至 `-api-999`。`catalogId` 本身不授予环境读取权，变量缺失、不同引用、任意重命名或目标变化均不读取其他变量来替代；跨 origin 目录不读取或转发变量。
- literal loopback 的无 Key 服务可由后端使用固定非秘密 Pi 注册占位值，metadata 以 `localNoAuth:true` 识别；GUI 网络保持无认证，不发占位头。该例外不是对 LAN、公网、解析后才成为回环的任意域名或控制端口的免检许可；变更目标时移除占位资格并重新校验。
- `guardNativeCredentialTarget` 与 `stageInline` 允许 HTTPS，以及 hostname 精确为 `127.0.0.1/localhost/[::1]` 的本机 HTTP 原生 Key 暂存/保存；其他明文 HTTP 返回 `credential_transport_unsupported`。这不放宽 GUI 目录/测试的 `targetPolicy`：回环目标仍需显式授权且 `credentialAttached:false`，不能据“保存成功”向回环发送秘密；DNS、控制端口与已存凭据跨目标复制限制继续适用。
- `provider-network` 将 RFC 2544 `198.18.0.0/15` 与 `2001:2::/48` 单列为 `benchmark`，公网 HTTPS 解析可包含 public/benchmark；其余私网、链路本地、元数据、保留地址或与这些地址混合仍拒绝。TUN 直连固定到已核验的合成 IP，TLS 仍校验原域名；Electron 系统代理及网络测试只有已证实的代理线路加显式 `relaxed` 才将原域名交上游解析，unknown 线路不因 fake-IP 获得放行。不把 benchmark 称作真实公网 IP，不跟随重定向。
- `/discover` 与 `/test` 只发目录 GET；`/model-test` 才在用户显式操作后对单个 model ID 发一次原生协议推理 POST，输出上限 16 token，可能消耗供应商用量。permit 另绑定 `purpose/modelId`，不能互换目录/推理许可；不批量探测、不自动降协议或重试推理。响应只回阶段事实、耗时与固定错误，不返回正文；HTTP 200 还须通过对应协议结构校验。目录 200 不证明 Key 有效。
- JSON 导入只接受无密钥字段白名单并创建本地草稿；客户端标识头仅允许下述安全字段，未知字段整体拒绝，不提取 key/token/command，不解析含凭据 curl/env 或 deep link。导入不联网、不自动保存，ID 冲突创建新身份；用户仍须检查并显式提交。远端目录中的模型元数据继续白名单化，不能因支持更多公开目录字段而透出原始 payload。
- 客户端标识头仅支持 `User-Agent` 和 `Originator` 的有界 ASCII 字面量，禁止环境插值与命令前缀；认证及路由头不能通过此入口覆盖。既有不透明 headers 保留但不回读，也不授予改变凭据目标的资格。headers 变化撤销旧授权并隔离缓存；跨 origin 的 Models URL 不带这些头或推理 Key。字段合同见[客户端标识请求头](provider-management-frontend-contract.md#客户端标识请求头)。旧 `/api/providers/models` 同样拒绝全部重定向，避免 fetch 跨源转发 `x-api-key/x-goog-api-key`。
- OpenAI 兼容目录支持 DeepSeek 的 `max_output_tokens`、`input_modalities/output_modalities`、`effort` 和 `api_capabilities`，以及 Magpie 的容量别名与显式 `tool_call` 布尔值。只投影既有安全模型字段，effort 不产生 GUI 自造的 thinking 档位。与模型字段无关的目录扩展元数据校验后丢弃，不再仅因键名未知就丢弃整个模型：每条扩展最多 512 个节点、嵌套深度 6、数组 128 项、对象 64 键，文本最多 16384 字符、键名最多 200 字符。凭据/请求头字段（包括嵌套）仍使整条拒绝；已识别的协议元数据保留各自形状校验，输出保持固定白名单及秘密回显过滤。此规则仅适用于远端目录，不放宽 JSON 配置导入。供应商 HTTP 402/5xx 保留 `http_error/status`，与 DNS/传输失败分开；402 不证明 Key 无效，也不证明推理通过。
- `models.json` 中显式 `apiKey:""` 不在读取投影时删掉：Pi 的非空约束会拒绝整份配置，供应商页面、问题服务编辑页及草稿目录须展示全局影响。读取不修写用户文件；仅当用户明确保存该供应商时移除它的空字段，或按既有本机免认证规则写入非秘密注册占位值，不顺带修写其他供应商。原生配置错误和未选定模型的 preflight 仅回闭合分类与固定恢复提示，不回显原始 schema 路径、供应商标识或错误正文。

当前实现记录保留本机普通 Windows 沙箱的 `0x80000003` 失败，以及此后使用
`--no-sandbox` 的开发辅助结果，两者都不开放生产秘密输入。重建后的正式 Electron 副本随后在
实测正常沙箱中完成 CredentialSheet 暂存、Pi AuthStorage、重启、替换、清除、取消、模型目录/推理
受控请求及已存 Key 端点变更阻断；日志与普通配置面的测试 Key 哨兵扫描为零命中。证据仍使用隔离
目录和 fixture，不证明真实用户目录、真实账户或商业远端；ACL 不合格时继续拒绝写入且未放宽。
上述完整链属于历史 r4/r5 副本，不能替代含后续修复的最终组合包验收；当前部分证据、用户目录 ACL 诊断及最终组合包状态以[实现记录的证据分层](provider-management-rebuild-plan.md#验证记录与证据层)为准。
详见[本次实现记录](provider-management-rebuild-plan.md#12-2026-12-07-供应商专项实现对照)。
这些是旧独立窗口的历史证据。新内联收集面、默认用户目录与最终组合产物的当前证据和
未验证项以 [P0 整改记录](provider-key-p0-remediation.md) 为准；正常 sandbox 的生产 UI
渲染/API doubles 也不证明真实原生确认、凭据落盘或商业远端，不从旧 DeepSeek、fixture 或
CI 结果推导新流程已通过。

## P23 升级安全与 schema 漂移边界

兼容体系是**只读探测 + 投影**，不新增任何写路径、网络出口或执行面。

- **这套兼容体系自己不升级任何东西**：不升级 / 安装 / 降级 pi 或 Extension、不查
  npm registry 与 GitHub Release、不改用户全局 npm。
  `server/pi-probes.js` 与 `server/pi-compat-matrix.js`
  里没有 `child_process` / `spawn(` / `execFile`，也没有 URL。
  （**Pi 运行时更新是另一条独立路径**，它确实会执行一条命令 —— 见下面
  「Pi 运行时更新边界」一节；那一节与这一节的边界互不替代。）
- **不执行第三方代码做 probe**：源码 probe 只 `readFileSync` pi 包的已知相对路径
  （限长 512KB），**不 import pi 的模块、不 require 扩展**。runtime probe 只读已有观察。
- **不绕 compatibility warning**：`verification: 'unverified'` 会如实显示在
  「日志与诊断」的故障排查详情，详情不会因为「功能看起来能用」就把它标成已核对。CI 绿同样不构成认证 ——
  升级流程的第 5 步（`npm run test:probes-live`）才是。
- **不只凭 semver 决定 tool 可用性**：能力一律走 probe / 真实事件；版本号只用于
  「这个版本我们核过没有」。`relative`（新/旧）明确标注为**不作判据**。
- **漂移记录只记结构**：后端 `category: 'schema'` 记录只有
  `{来源, 我们自己代码里的字段路径, typeof}` —— **对象连键名都不记**；
  前端 `schema-drift.js` 同样三样，且只活在浏览器内存里（随 bridge 重启清空）。
  `privacy.schemaDriftValuesIncluded` 恒为 `false`。
- **禁止因 schema drift 回退成打印原始 JSON**：语义适配器按工具名接管，
  命中之后 raw args/details 不进 DOM。只有**一个适配器都不认识**的工具才走 generic
  fallback（P15 既有行为），而「有个不认识的工具名」这件事只以**类型**入诊断，不带名字。
- **诊断仍然只收集适合贴出去的东西**：probe 证据是 pi 包里的源码行（相对路径 + 限长），
  矩阵只有版本号与日期，Native MCP 只有状态与计数（**没有 server 名字**），
  Extension 只有「读了 package.json 的版本号」的那些（上限 20 条，无路径）。
  绝对路径、会话正文、配置内容、环境变量、凭据一律不进。

详见 [upgrade-playbook.md](upgrade-playbook.md) 与 [pi-compatibility.md](pi-compatibility.md)。

## Pi 运行时更新（Built-in Pi Updater）边界

上面那节说的是**兼容体系**（probe / 矩阵 / 诊断）不升级任何东西。这一节是另一条路径：
Pi GUI 会**执行一次官方 self-update** 去升级本机装着的那份 pi。
此处约束已有 Pi 的自更新。首次环境安装与扩展管理分别遵守下文各自的确认、来源和参数限制。

它为什么存在：pi 是外部程序，升级它会改变 RPC / MCP / Extension 契约 ——
而 P23 那套矩阵的前提正是「我们知道自己核的是哪一版」。没有这个入口时，用户只能自己去
终端敲命令，界面显示的版本与基线会一直漂移。它**不是**「自动升级」：见下面的第一条。

它与 Pi GUI 自己的更新（`/api/update`、GitHub Release）**是两件不同的事**，
端点、相位、缓存、文案各有一套，绝不互相复用（见 [updates.md](updates.md)）：

| | 管什么 | 端点 | 会执行什么命令 |
|---|---|---|---|
| Pi GUI 更新 | 这个界面要不要升级 | `/api/update` | 网页版一条都不执行；Windows 安装版经固定安装助手调用固定参数的 NSIS |
| Pi 运行时更新 | 它驱动的那个 pi 要不要升级 | `/api/pi-update` | 唯一一条：官方 `pi update --self` |

**Windows 应用内更新是独立的受信桌面层。** 它只接受固定仓库/资产名/版本，
HTTPS 与每一跳重定向都要过白名单，包大小有上限并校验 SHA256；下载/安装前重新
读取官方元数据，缓存与安装目录做 identity/链接检查。Renderer 只能调用固定的
检查、偏好、忽略、下载、取消、打开目录和安装 IPC，不能提供 URL、路径、argv
或更新源；偏好文件只写 userData。自动偏好只对确认的 Windows NSIS 安装版生效，
且只决定「后台下载」和「正常安全退出时尝试安装」，退出前仍重新做维护预检，
安装流程内仍重新校验包与官方元数据。完整边界见
[windows-in-app-update.md](windows-in-app-update.md)。

- **Pi 运行时更新：自动检查可以，自动安装禁止。** 启动后延迟 **12 秒**只检查一次，不轮询、不安装；
  真正更新必须用户显式确认（`confirm === true`），且确认框里先说明「更新期间会暂时
  停止当前 Pi 进程」与「不会更新 Extension、模型目录或 Node」。
- **只跑官方 self-update，只跑一份证明过的 pi。** 命令永远是 `['update', '--self']`；
  入口由 `piLaunch.cliEntry()` 从当前安装派生，暂停后复核身份和版本，执行前再核对入口。
  `runPiSelfUpdate()` 使用临时工作目录和独立 Pi 配置，对已验证的 Windows npm 安装
  在子进程中指定对应的 `NPM_CONFIG_PREFIX`。工作区 cwd 只用于检查确认是否过期。
  证明不了就拒绝（`unsupported`：「当前这份 Pi 无法通过官方 self-update 更新」），
  **绝不退回 PATH 上的另一份 `pi`** —— 那正是 P20.5「两份 identity」的老坑。
  不 `npm install -g`、不 pnpm / bun / curl、不下载执行安装包、不更新 Extension /
  Node / `models.json`。
- **renderer 不能传执行参数。** 只认 `action` / `confirm` / `expectedCurrentVersion` /
  `expectedLatestVersion` / `confirmationId`（外加工作区过期守卫 `__expectedCwd`）。
  `confirmationId` 绑定入口身份、当前版本和目标版本，切换到相同版本的另一安装须重新确认。
  `command` / `args` / `packageName` / `version` / `url` / `env` **一律忽略** ⇒
  它在结构上不可能是「任意命令执行器」。
- **目标版本不采信前端口述。** 更新前服务端重新确认一次，当前版本与目标版本各自再校一遍；
  对不上是 `stale-current` / `stale-target`，不更新。
- **闸门在后端，前端的 disabled 按钮不算数。** 服务端自己再查一遍：主会话没有在干活、
  没有跑着的 Planner 任务、没有在跑的独立验证、没有在飞的 Pi CLI 动作（例如 MCP 登录）、
  没有另一次更新、工作区没在切。命中任何一条都拒绝（`busy-*` / `update-running`）。
  「主会话在干活」按 Pi 1.0.0 的真实事件语义判定（`server/pi-activity.js`）：
  **`agent_start` 起、只在 `agent_settled` 落** —— `agent_end` 只结束一次 low-level
  run，后面还可能有自动重试 / 压缩 / steering；拿 `agent_end` 当结束会在重试间隙
  误放行。另外「命令已被 bridge 接受、`agent_start` 还没到」的窗口也算忙
  （否则刚发出去的消息会被更新打断），不看固定延迟。
- **维护态语义**（`rpc.pauseForMaintenance()`）：更新期间 bridge 停掉当前 pi 子进程，
  不接新命令、**不自动重启**、不污染 `crashStreak` / backoff，并如实广播
  `bridge_status{state:'maintenance', phase:'pausing'|'stopped', reason}`。
  它**刻意不复用** `runtime.shuttingDown` —— 那个的意思是「Pi GUI 要退出了」。
  **暂停只有在确认进程（整棵进程树）真的退出之后才算成功**：超时仍存活一律
  `{ok:false, code:'pause-timeout'}` 并回滚维护态，**updater 一次都不执行** ——
  绝不允许「等够时间就当它死了」然后去替换一个仍在运行的程序的运行时。
  杀进程树复用 `agents/cli.js` 里验证过的 `killTree`（Windows `taskkill /T /F`），
  由组合根注入（`rpc-bridge` 不认识业务模块，有架构守卫钉着）。
  `resumeFromMaintenance()` 只启动一次；**已经暂停之后的任何失败路径都会 resume**
  （`finally` 里做），GUI 不会永久停在维护态；旧的那份 pi 还能起来就继续能用。
- **暂停失败也是失败，不能报成功。** `pause-timeout` / `pause-failed` /
  `already-in-maintenance` 三条路径都必须落 `phase:'failed'` + `errorCode`
  （分别是 `pause-timeout` / `pause-failed` / `update-running`），
  **绝不出现 `phase:'latest'`**：那种情况下 updater 一次都没跑，
  报 latest 等于对用户谎称「已是最新版本」。这类失败**不 resume**
  （维护态不是我们建的）、**不动任何缓存**（一个字节都没改）。
  执行结构上只有一个终态出口（`finishUpdate`），并且对「终态却没有结果」
  这种自相矛盾状态 **fail closed**（报失败，不报成功）。
- **更新结果不会被下一次检查悄悄改写。** 检查缓存与更新执行状态是两份状态：
  更新中及同一安装的终态（`latest` / `failed`）由普通 `GET` 返回真实执行状态。
  显式检查（`force=1`）可重新检查。切换安装或后续外部替换会使原终态失效。
  失败原因（`errorCode` + 脱敏 `error`）因此不会被覆盖成「有新版本可用」。
- **退出码 0 不是成功。** 官方 updater 正常结束之后，先清掉所有与 pi 包 identity 绑定的
  缓存（launch → version → builtins → probes → native MCP → compat，顺序即语义），
  再用**同一个 launch identity** 强制重读版本；装上的版本不等于目标版本就是
  `verify-failed`，绝不显示「已更新至 x」。
- **不自动宣布兼容。** 更新之后 `verification` 照旧只回答「这个版本我们核过没有」，
  没核过的如实显示 `unverified`；能力重新探测，拿不到证据就保持未知 ——
  不因为「刚刚更新成功」就标成已核对。**能力判定永远不看版本号大小。**
- **检查请求的隐私边界。** 固定 URL（`https://pi.dev/api/latest-version`）、GET、
  8 秒超时、`redirect: 'error'`；请求里**只有** `User-Agent: pi-gui/<GUI 版本>` 与
  `Accept: application/json` —— 没有 cookie、没有 token、没有 cwd / 项目名 / 会话 /
  模型 / provider。响应只取白名单字段，且 `packageName` 必须严格等于
  `@earendil-works/pi-coding-agent`，否则整条拒绝（`foreign-package`）。
  updater 的 stdout / stderr **原样不出后端**，只留一句摘要（截断 + 脱敏路径与
  token 形态）。
- **离线开关。** `PI_OFFLINE=1`（或 `PI_GUI_OFFLINE=1`）时**完全不发请求**，检查直接回
  `offline`。这个变量是本轮为「公网检查」新加的：仓库里以前没有离线开关，
  旧的 GUI 版本检查只是「失败了也不抛」。检查失败只影响这一块 UI，
  不影响启动 / Bridge / Chat / Planner / MCP / Git / 诊断。
- **OAuth 凭据始终由 pi 自己管。** Pi GUI **不读、不迁移、不复制 `mcp-auth.json`**，
  也从不实现 OAuth。更新 pi 之后凭据键的迁移（legacy「URL 键」→ `mcp__<name>|URL` 键）
  是**在 pi 内部惰性发生**的：第一个 `load()` 的 server 接管 legacy 条目，
  Pi GUI 既不参与也不知道。它只把 server **名字**原样交给官方
  `pi mcp login/logout`（见 [mcp.md](mcp.md)）—— 所以更新本身不让 Pi GUI 经手任何 token。

详见 [updates.md](updates.md) 与 [upgrade-playbook.md](upgrade-playbook.md)。

## 智能体提供方目录

Claude 的 `modelPicker.options` 只读取模型 ID 和显示名，最多 512 个不同 ID。按原生语法验证 ID，过滤疑似凭据，标签过长、含控制字符或疑似敏感内容时退回 ID。不返回条目描述、环境变量和其他配置字段。仅原生聊天目录合并这些条目，隔离审阅的资格和路由不变。

每个窗口只保留最近一次会话的外部目录快照，按工作区、会话、分支、运行时身份和后端代次区分。快照仅用来显示，显式刷新、安装更新和切换身份不使用旧结果，探测失败后不能再复用。临时网络故障允许在原页面保留此前的目录和输入，并提示刷新失败。身份失效时清空。缓存不保存更新票据，不授予模型选择或执行权限。

## 智能体提供方更新边界

「设置 → 智能体提供方」的版本查询和确认更新经既有 `/api/agent-platform`，按工作区和会话校验，关闭聊天智能体功能时不可用。离线模式跳过检查与安装。模型菜单的普通探测不会触发这些请求。

- 打开提供方设置或主动刷新时，Pi 沿用上面的检查器。外部 CLI 仅向 `registry.npmjs.org` 查询识别到的官方包的 `latest` 元数据，最多四个固定包名。检查不带账户、项目、模型、本机版本和 npm 凭据，不调用模型。禁重定向，限制为 8 秒、512 KiB，核对包名与稳定版本，缓存 30 分钟。强制刷新使对应旧确认失效。
- 界面列出当前版本和目标版本，明确确认后按项提交一次性票据。安装目录、执行程序、命令和版本由后端确定。每项绑定工作区、安装身份和本次检查，过期、变更或忙碌时拒绝。更新期间与 Planner 及运行时准入互斥。Pi 排在最后，继续走原有的入口核验、维护暂停和重启流程。
- npm 按已核对的全局包和原前缀安装指定版本，仅使用解析出的 Node 与 npm CLI，禁生命周期脚本，固定官方 registry，临时目录与 npm 配置隔离。标准用户目录下的 Windows 独立 Claude Code 用原生版本安装命令。安装会访问软件分发源并修改本机工具，其他安装器的目标不会被替换成新装的 npm 包。Codex 仅允许当前应用支持的协议版本。
- 完成后检查入口和版本并清除探测缓存，验证失败不报成功。已替换的外部执行器不继承原有审阅资格。原始进程输出不回传。批量更新逐项报告，不自动回滚其他已成功的安装。需要降级时，用原安装器恢复原版本并重新检测。

## 首次环境安装（Environment Setup）边界

首次启动向导会在用户点击后安装 **Node.js / Pi / Git**，这是项目里除 Pi 更新与
Capability 安装之外**又一条会写用户目录的执行路径**。它不复用 Pi Updater 的代码，
也不放宽后者的边界；两者状态机、路由和文案互不相干。完整行为见
[environment-setup.md](environment-setup.md)。

- **renderer 不能指定目标。** `POST /api/environment/install` 只认 `planId`、
  组件 id 数组和 `consent === true`；URL、版本、命令、args、环境变量一律不接受。
  组件 id 必须在当前计划的 `steps` 里，必需项不能漏，过期 `planId` 直接拒绝。
  同一时间只允许一个任务，重复启动返回 `busy` 和现有 job。
- **命令是固定的。** Node / Git 用固定版本的官方 ZIP；Pi 用固定参数调用 npm，
  `shell:false`，不经过 `curl | bash` / `iwr | iex`，也不执行安装包里的脚本
  （npm 侧 `--ignore-scripts`，并清空用户/全局 `.npmrc` 与 `NODE_OPTIONS` 的影响）。
- **下载只走 HTTPS 白名单。** 主机限定 `nodejs.org`、`github.com`、
  `objects.githubusercontent.com`、`release-assets.githubusercontent.com`；
  重定向逐跳复查；非 200、超长、校验不符立即失败。Node 同时核对仓库钉死的
  SHA256 与官方 `SHASUMS256.txt`；Git 核对 GitHub Release asset 的固定摘要。
- **解压与替换。** 固定 PowerShell `-File` 脚本（不是 `-Command` 拼串）拒绝绝对路径、
  `..`、盘符、符号链接和超大条目；先解压到随机临时目录，验证 `--version` 后再
  同卷 rename，失败恢复旧目录。临时目录在任务结束时清理。
- **不碰已有安装。** 不写系统 PATH、不改用户环境变量、不申请管理员权限，
  也不覆盖已经可用的 Pi。`PI_BIN` 优先级最高：它指向坏路径时向导只报告
  `locked` 与 `manual`，绝不擅自另装一份。
- **路径与诊断脱敏。** 报告和错误只带固定 code、版本与脱敏路径
  （`%LOCALAPPDATA%`、`%ProgramFiles%`、主目录、数据目录、安装根替换为占位符），
  不回传原始 stdout/stderr、完整环境变量或任何 token。
- **取消与失败。** 取消会 abort 下载并 kill npm / PowerShell 的整个进程树；
  已完成组件保留，未完成组件不改变系统状态。任务不因应用退出被记成成功，
  下次启动按 `interrupted` 重新检测。

## Known Capability Installer 边界

本节只规定已知能力安装入口对官方 CLI 的调用。
Pi GUI 会用官方 `pi install` 装**四个已明确维护的第三方 Capability**
（Web Access / Subagents / Pi Memory / Browser Use）。它存在，是因为「复制命令 →
自己开终端 → 回 GUI → 重启」这条链路对日用来说太长；但它必须**窄到不像商店**。

- **renderer 只能送 `capabilityId`。** 端点 `POST /api/capabilities/install` 的 body
  只认 `capabilityId` / `confirm` / 工作区过期守卫（`__expectedCwd`，兼容 `expectedCwd`）。
  `source` / `packageName` / `command` / `args` / `url` / `registry` / `npmCommand`
  **一律忽略** —— 包名由服务端固定 allowlist 决定
  （`web` → `npm:pi-web-access`、`subagents` → `npm:pi-subagents`、
  `memory` → `npm:pi-memory`、`browser` → `npm:pi-browser-harness`）。
  未知 / 空 / 非字符串 id **fail closed**（`unknown-capability`），
  所以它在结构上不可能是「任意包安装 / 命令执行」入口。
- **固定 argv：`['install', <allowlisted source>, '--no-approve']`。**
  没有 `-l` / `--local`（不做 project-local 安装 —— 统一装到用户级，跨项目可用）、
  没有 `--approve`、没有 `--all` / `--self` / `--extensions` / `--force`。
  依据 Pi 1.0.0 实测契约（`docs/cli.md` 的 package 命令 + 包里
  `parsePackageCommand()`）：`--no-approve` 只关掉「受信任闸门对项目级资源的自动采信」，
  不改变写哪个 scope；`install` 的成功路径是 `installAndPersist(source, {local:false})`
  写 `~/.pi/agent/settings.json` 并退出 0。
- **执行的永远是「当前那一份 Pi」。** 入口由 launch identity 派生
  （`piLaunch.packageDir()` → `buildPiEntry()`），经 `agents/cli.js` 的 `runCli`
  （`shell:false` + args 数组 + 超时 + 有界输出）。证明不了就拒绝（`unsupported`），
  **绝不** PATH 上另找一份 `pi`、绝不自己 `npm install`。
  与 Pi 更新共用同一个 `resolvePiCliEntry()` / `runPiCliCommand()`，
  所以「闸门检查的那份 pi」与「真正被装的那份 pi」不可能分叉。
- **必须显式确认。** `confirm !== true` → `confirm-required`。界面上先弹确认框，
  里面写清**完整命令**、**该 Extension 以 Pi 进程的权限运行**
  （可读写文件 / 执行命令 / 访问网络）、**安装范围：用户级**、**装完会自动重启 Pi**。
  安全警告不为了「一键」而删。
- **闸门全在后端**（前端 disabled 只是体验），而且与 Pi 更新**共用同一份**
  `piBusyReason()`：主会话在生成（`pi-activity.js` 的真实事件语义）、
  有在飞的 Pi CLI 动作（MCP 登录之类）、Pi 更新正在跑、另一次安装正在跑、
  Planner 任务或独立验证在跑 —— 命中任一条都拒绝。另有单飞锁
  （`inflight`，且 `prepare()` 是同步的：判闸门与上锁在同一个 tick 里完成）。
- **维护期间才动 Pi，规则与自更新完全一致**：`pauseForMaintenance('capability-install')`
  → **暂停超时 = 失败**（旧 Pi 还活着就一次都不装）→ 执行 → 成功后先清与 Pi 包
  identity 绑定的缓存再 `resumeFromMaintenance()`（= 把 Pi 重新拉起来）。
  只 resume **自己拥有**的那次维护态；失败路径也 resume（GUI 不会永久停在维护态）；
  `pause-timeout` 由 rpc-bridge 自己回滚，不由我们 resume。
- **退出码 0 ≠ 已安装 ≠ 已加载。** 后端只回 `commandCompleted: true` 与 `loaded: null`，
  绝不宣布加载状态；是否真的装上由**重新发现的 Extension Registry**回答
  （前端刷新后按 `state.installed === true` 判定）。若 Registry 没有这个 package，
  界面如实说「安装命令已完成，但 Pi GUI 尚未确认到 Extension，请刷新或查看诊断」，
  **绝不伪造绿色 loaded**。`installed` / `configured` / `loaded` / `runtimeObserved`
  四个状态继续独立。
- **原始输出不出后端。** `pi install` 的 stdout / stderr 只做截断 + 脱敏
  （`lib/redact.js`：盘符路径、`/home|/Users|/root` 路径、`Bearer <值>`、
  `token=`/`api_key=` 形态、`npm_` token），响应里只有一句摘要与稳定 `code`，
  没有 stdout / stderr / 绝对路径 / 入口 / 环境变量。
  测试直接断言这几点（`tests/capability-install.cjs` E/F 段）。
- **不碰 Extension Registry 的形状。** Registry 仍是通用、只读发现
  （`actions.install === false`），安装逻辑在独立的 `server/capability-install.js`。
  Registry 不会被改成「接受任意 npm 包 / 搜索 npm / 执行远端 metadata」的商店。
- **不做的事**：npm 搜索、任意包安装、自动发现并安装陌生 Extension、
  uninstall、extension update、project-local install、静默安装、静默信任第三方代码。

## P22 Capability 投影层边界

Capability 投影层是**只读投影**：它把已有的证据重新排版，**不新增任何事实、不新增任何动作**。
独立的能力状态页已在 P36 移除；本轮又移除了扩展页「已安装」顶部的「已知能力设置」折叠区，
`ui/capability-setup.js` 只服务已安装包的详情。Approval 的协议证据改由本文的审批边界承载，
不再在扩展页渲染技术报告。

- **不联网、不安装、不执行**：`capability-model.js` /
  `ui/capability-setup.js` 里没有 `child_process` / `execFile` / `spawn(` / `node:fs`；
  四个 feature 的 `*Setup()` 全部声明 `automaticInstall === false`。
  唯一的写动作是「安装后重启 Pi」—— 它走既有的 `POST /api/restart`，
  并且**先确认、再校验 workspace generation**，切换了项目就不重启。
- **没有任意包安装入口**：界面上没有任意包名输入框；一键安装只接受服务端固定
  allowlist 里的 id，固定官方命令也可以复制到终端由用户自己执行。
- **不伪造能力**：`null` 只显示「未知（无法确认）」。这一条是安全属性而不是文案问题 ——
  把「没探测到」说成「没有」，用户就会去做多余的安装或卸载。
  探测失败时 `installed` / `configured` / `loaded` 全部保持未知。
- **不伪造开关**：MCP 的 enable / disable / reconnect / 改 exposure 没有官方自动化接口，
  界面只写「请用 pi 的 /mcp 管理器」，不画按钮。
- **不新增数据面**：MCP 凭据值依旧不进浏览器也不进 HTTP；Capability 行上的 server
  字段来自后端已脱敏的摘要（`enabled` / `exposure` / `transportType` / `hasSecrets` 布尔），
  不包含 `env` / `headers` / token 原文。
- **不新增持久化**：Capability 层不写 localStorage / sessionStorage / 项目文件，
  也不缓存观察 —— 观察属于「当前 workspaceGeneration + bridgeRun」，缓存它就会在
  切项目后显示上一个项目的结论。
- **内置能力与用户扩展分得清**：pi 包里的 built-in capability 用 `builtin:` 前缀标注，
  不让用户以为它来自 `~/.pi/agent/extensions` 的扫描。

详见 [capability-ux.md](capability-ux.md)。

## P21 Usage / Quota 边界

远端额度是**只读探测**，不是账户管理，也不做任何扣费/充值/预算切断。

- **只走经过核实的官方接口**：OpenRouter `GET https://openrouter.ai/api/v1/key`（当前
  API Key 自己）、DeepSeek `GET https://api.deepseek.com/user/balance`、
  NewAPI 仅在显式 `quotaAdapter="newapi"` 时用 `Authorization: Bearer <API key>`
  调 `/dashboard/billing/subscription` 与 `/dashboard/billing/usage`
  （`quotaUserId` 只是旧部署的可选兼容头，不是查询的必要条件）。
  其它供应商（含 Sub2API）一律 `unsupported`，**一次网络请求都不发**。
- **不做**：浏览器抓网页额度、读 Cookie、模拟登录、OAuth、万能 quota endpoint。
- **凭据只在后端解析**：前端拿到的是额度结果，**不含** API Key 原文、Authorization 头、
  请求头、响应体或本地文件路径。
- **凭据指纹**：缓存身份里用**已解析凭据的 SHA-256 指纹**（`$ENV_VAR` 指向的值变了，
  身份就变，不会命中旧缓存）。指纹只作为内部哈希的输入：不进 Map key 原文、不进日志、
  不进 HTTP 响应、不进 renderer、不进诊断。
- **错误一律白名单**：适配器返回的 `message` 是固定文案；HTTP handler 兜底为
  `{ ok:false, error:"额度查询失败" }` —— 内部 exception message、stack、路径、
  `ECONNREFUSED`、主机端口都不出后端。
- **0 与 null 分离**：缺失显示 `—`，`0` 只表示真实 0；不用 `x || 0` 顶替。
- **单位不猜**：只有供应商**明确给出**单位才显示 `$` / `¥`；单位未知（例如 NewAPI，
  数值单位由站点 `quota_display_type` 决定）时显示**纯数值**，不标 USD/CNY，
  也不做跨单位转换或相加。
- **重置语义**：`resetAt` 只表示额度/限额的重置时间戳；API Key 自身的 `expires_at`
  不映射进来（不猜、不代替）。

详见 [usage-quota.md](usage-quota.md)。

## P19 Approval 边界

普通 Classic 和 Runtime 项目聊天默认用 Pi 的 `--approve` 加载项目级配置、技能、扩展和 MCP。打开项目时这些资源可能直接在本机账号权限下运行，请只打开可信项目。若已在 Pi 保存拒绝或设定 `defaultProjectTrust=never`，沿用该决定。启动前重新读取决定，不向 `trust.json` 写入持久授权。需要持久授权的 MCP 管理操作仍读取 Pi 的持久决定。已明确指定只读的审阅和受限子任务保留原契约。

[主聊天外部执行器](agent-platform-chat.md)和[普通项目任务](planner.md)使用 CLI 提供的完整权限。文件、网络和进程操作受本机账号与第三方策略约束。宿主的本地控制凭据不随启动环境交给 CLI。

Pi 进程内的扩展通过 `pi.on("tool_call", …)` 在工具执行前发起 `ctx.ui.confirm` 或 `ctx.ui.select`，
可返回 `{ block: true }` 阻止调用。普通 Classic 和 Runtime 会话可启用内置守卫的
「执行工具前确认」，默认关闭。开启后默认逐次审批，含只读工具。用户查看完整参数后，
可在本次原生会话中明确允许同一内置文件工具（含写入与编辑）、同一来源和完全相同参数的后续调用。
设置不可读、守卫不可用、拒绝、取消或超时均阻止调用。受限子任务沿用独立策略。
第三方扩展仍可自行发起确认。审批只覆盖工具调用，进程权限由操作系统控制。

- 决定只经 `extension_ui_response` 这一条明确协议命令，**不靠发聊天文本**。
- Pi 应答仍是一次性的。仅内置守卫在当前会话内存中保留至多 64 个精确调用摘要，不写盘。
  更改设置、重启或更换会话使授权失效。申请和取得租约时均复核设置版本。所有命令、第三方工具、
  参数不全或过长的调用始终逐次审批。相同路径所指的文件内容可能改变。
- 不从自然语言猜风险：无结构化风险字段 → `risk` 恒为 `unknown`。
- 对话框内容是不可信输入：只投影协议字段（含长度上限）、一律 `textContent`；
  事件里多出的 `env`/`token`/`apiKey`/`authorization`/`cookie`/`command`/`rawArgs` 等
  **不投影**。仅在用户选择「查看参数」后，内置守卫将筛选后的有界参数作为普通对话框
  文本发给客户端，受同一 RPC 事件缓存和恢复范围约束。路径、搜索词、写入正文与编辑前后文本
  都可能含有隐私。先检查整个输入中的敏感路径和内容，再截断预览。规则无法识别任意字符串中的
  全部秘密，只应在受信任客户端查看。详情超过 190 个 UTF-16 码元只能逐次确认，超过 550 时
  明示截断。未筛选的事件载荷不进页面，审批详情不写入日志与诊断。
- 能力报告只回「文件名:行号 + 原文片段」，不回 pi 包绝对路径。
- 生命周期不留悬挂：桥接重启/退出 → 本地作废且**不给已消失的进程发应答**；
  Stop → fail-closed 取消并收卡；`timeout` 到点只收卡（Pi 已按默认值 resolve）。
- 复用同一套确认层（`confirmModal`），危险操作仍是 `.btn.danger` + Enter 不误确认。

详见 [Approvals](approvals.md)。

## P20 Browser Use 边界

**Browser Use 是这个项目里权限最大的可选能力**：它驱动的是**你自己正在用的那个浏览器**
（真 Profile、真登录、真 Cookie），点击、输入、提交都是真的。
而且它**没有审批协议** —— `pi-browser-harness` 源码里没有 `pi.on("tool_call")` 拦截，
也没有 `ctx.ui.confirm`。所以按上面的规矩：

- GUI **不提供**浏览器动作的允许 / 拒绝按钮，**不画假 modal**，不宣称「已保护」；
- Extensions 页的 Browser 区块**明说**「这些动作会直接发生，Pi GUI 拦不住它们」；
- 高风险动作（提交表单、购买、删除、发布、发送消息）**没有闸门**。

GUI 侧能做的是「少投影」，这一轮做得比前几轮更严：

- **输入内容默认完全不投影**：`browser_fill.value` / `browser_type.text` /
  `browser_fill_form` 的字段值 / `browser_handle_dialog.promptText` 一律不进 DOM；
  连长度都不显示。`press_key` 只有**具名键**才显示（单字符可能是密码的一位）。
  `<select>` 的选项文案要过保守 allowlist（短、无 `@ : ; / \ < > " '`、
  无连续 5 位以上数字、无 `pass|token|otp|cvv|card|auth|cookie|bearer` 之类的词），
  过不了就只显示「Selected option」。
- **原始页面内容不进 DOM**：`execute_js` 的求值结果、`read_page` 的正文与页面标题、
  `network_requests` 的记录、`console` 的消息、`snapshot` 的落盘路径。
- **本机绝对路径不进 DOM**：截图 / PDF / 上传 / 下载的 `path`。
- **请求头不进 DOM**：`browser_http_get` 的 `Authorization` / `Cookie`。
- **不解析 result 正文**（正文里就是页面内容），只认 `details` 里的闭集字段。
- **不从 DOM 文本猜「这是密码」**：只对结构化字段做标记，默认策略仍是不显示。

URL 走两级过滤：`browserHost()` 只认 http/https、拒凭据与控制字符（用于纯文本主机名）；
`safeBrowserUrl()` **再拒掉带 query / fragment 的地址** —— 令牌、一次性链接、OTP 回调
都挂在 query 上，「token 永远不进 DOM」必须落到 URL 层面。
被拒不影响主机名照常以纯文本显示。

截图：0.11.0 把图片存到**本机文件**，result 里只有 `{path, format, attached:false}`，
**没有 image content block**。所以 GUI 只显示「Captured page screenshot」+ 格式，
**不读那个文件、不投影路径、不渲染图片、不写 localStorage、不自动上传**。

详见 [Browser Use](browser.md)。

## P21 Usage & Quota 边界

模型用量与远端额度涉及外部供应商的 API Key 与账户资产，安全防线明确：

- **凭据单向封闭在后端**：`/api/quota/:providerId` 由服务端代发外部请求，API Key、OAuth 令牌、以及外部请求的 `Authorization` 请求头**绝不回传给前端渲染进程**。
- **错误信息严格脱敏 (`scrubSecret`)**：如果外部 Provider 或代理服务在报错详情中回显了 API Key，后端无条件用 `***` 替换后再返回，杜绝凭据反射泄露。
- **命令注入防御**：API Key 解析继承 `lib/models-api.js`，支持 `$ENV_VAR` 与 `$$` 字面量，**严格拒绝对 `!command` 形式进行执行**，不给任何网页界面提供任意命令执行的途径。
- **六不原则与外部攻击面收敛**：
  - 严禁抓取 ChatGPT / Claude 网页端、读浏览器 Cookie、复制开发者工具 Token；
  - 严禁对通用 OpenAI 兼容代理站点伪造或妄猜非标准额度端点；
  - 严禁自动充值、扣费或根据未来预算自动掐断会话。
- **缓存与防重发**：默认 60s TTL 缓存，避免请求洪峰；前端带 epoch 与 Provider 校验，丢弃迟到响应，防止污染新会话状态。
详见 [Usage & Quota](usage-quota.md)。

## P20.6 MCP 边界

MCP server 是**用户自己配置的可执行命令与远端 URL**（stdio 跑命令、HTTP 联网），
`pi mcp list --json` 会真的去连接它们。所以：

- **状态只在用户手势时刷新**（MCP 页「刷新状态」按钮），60s TTL 缓存，
  **绝不后台轮询**；自动返回的永远是轻量摘要（配置结构 + 内置 probe）
- **缓存绑定 workspace 与 launch identity**（P20.6-Fix）：runtime 状态与
  `replaced` 结论按 `(cwd, launch identity)` 分键，换项目 / 换 pi 实例后立即失效。
  上一个项目的 server 状态绝不会出现在新项目上（identity 是不透明哈希，不进响应）
- **凭据值一个字节都不进 Pi GUI**：`env` / `headers` / `oauth` / `auth` 的值
  只记「有没有」；transport 原文（命令路径 / URL）与配置文件绝对路径不进
  renderer；`mcp-auth.json` 的 token **绝不读**。CLI 输出由后端解析，
  对外只给结构化状态、数值退出码和固定错误提示。唯一例外是失败行的 `errorDetail` 与诊断启动的
  stderr / stdout：只交给已鉴权的本地界面详情，先经 `server/mcp-output.js` 遮住条目解析出的凭据值、
  敏感键与请求头、Bearer / token 形态、URL 用户信息与查询串，主目录折成 `~`，并限制行数与长度；
  不写日志、不进诊断包。脱敏不保证穷尽，所以不扩大到别的出口
- **诊断启动只运行用户确认过的那一版配置**（`server/mcp-diagnose.js`）：请求只带 scope / name /
  两份 revision，命令、参数、env、cwd 从磁盘重读，revision 不符即拒绝；项目条目要求
  `trusted === true`；Pi 会拒绝的条目和 HTTP 条目不运行。env 中 `!` 开头的命令取值**不执行**，
  整条拒绝；子进程环境先去掉 Pi GUI 私有键。启动后不发 MCP 消息，最多观察 10 秒，
  用 `killTree` 结束整棵进程树并以管道关闭为判据；同一时间只运行一项，子任务协调中、工作区已切换或
  正在回退时拒绝，退出时结束仍在观察的进程。界面在确认框里列出将运行的命令（含疑似凭据的参数只显示数量）
- **MCP 凭据判定共享。** Legacy add、配置写入、导入和市场预览复用同一规则。
  URL userinfo、明文凭据查询参数及其编码形式、Authorization/Bearer 字面值和
  敏感参数值均拒绝。Legacy add 在调用 `runCli` 前拒绝，返回固定错误码和字段名。
- **支持环境变量引用。** Legacy add 的 `bearerTokenEnvVar` 只传变量名。
  支持引用的参数和配置项保留 `${VAR}`，配置头可用 `Bearer ${VAR}`。
  对历史条目的保留操作继续在服务端完成。供应商管理的 API Key 和 OAuth 使用各自既有入口。
- **项目级 MCP 写操作受 project trust 闸门保护**（P20.6-Fix）：上游
  `pi mcp add/remove -l` **不查 trust**（会照写未信任项目的 `.pi/mcp.json`），
  所以 GUI 自己立这道闸 —— `scope=project` 的 add / remove 只有
  `trusted === true` 才落到 pi CLI；`false` 与「拿不到」一律 fail closed
  （不执行、返回 `project-untrusted`）。user scope 不受影响。
  未信任项目的 `.pi/settings.json` 也不参与 `builtin:mcp` 判定
- **动作只代理官方 CLI**（add / remove / login / logout），`shell:false` + args
  数组，server 名严格校验，workspace stale 守卫（409 作废）；enable / disable /
  reconnect / 改 exposure 没有 shell 接口，不伪造开关
- **跑的必须是 bridge 正在跑的那份 pi**：入口从 launch identity 派生；
  证明不了就不代执行（unknown / unsupported），不退回裸 `pi`
- **运行时状态逐项 allowlist**：闭集外的 `state` 折成 `unknown`（不把任意上游
  字符串投影进 DOM）；`source` / `command` / `url` / `headers` / `env` 与其它
  未知字段一律不取
- **raw MCP tool name 走安全文本边界**（P20.6-Fix-2）：`list --json` 的 `tools[]`
  是 MCP server 自己报的原始名字（可含空格 / Unicode / emoji），GUI **不套用**
  注册期标识符正则，只做「非字符串丢弃 + 控制字符（NUL/CR/LF/C0/C1/DEL）替换为
  空格 + 单行化 + trim + 限长截断」。前端用 `textContent` 渲染，不进 `innerHTML`
- **覆盖关系不越过信任闸门**（P20.6-Fix-2）：未信任 / 信任未知时，项目同名项
  **不覆盖**用户级 —— 否则会出现「两条都不生效」的错状态
- **被 Pi 拒绝的条目也不参与覆盖**（P20.6-Fix-3）：GUI 的配置解析**完整复刻**
  上游 `validateMcpServerConfig()`（含 `toolExposure` 非法整条拒、`args`/`env`/`cwd`
  类型、`timeout` 正数、URL http(s)、`oauth` / `auth` 规则）与 `readConfigFile()`
  的 namespace 冲突规则。只要 GUI 比上游**宽**，就会把上游跳过的条目算进覆盖集合，
  重新制造「两条都不生效」
- **市场网络按线路分流，直连与代理不互相冒充**（P20.7）：桌面版通过后端 ↔
  Electron 主进程的私有 IPC 调 `Session.resolveProxy`。`direct` 由 Node 固定
  已校验 IP 连接，TLS SNI / Host 仍按原域名；`proxied` 交给 Chromium 网络栈
  （系统代理 / PAC / HTTP / HTTPS / SOCKS5 / TUN），代理侧负责 DNS 与连接，
  应用仍校验目标 URL、HTTPS、响应体与重定向，但响应里明确
  `addressVerified:false`、`dns:'proxy'`，**不声称最终连接地址通过了固定 IP
  校验**；`unknown`（空结果、解析超时 / 异常 / 非法值、PAC 混合线路）在发起
  DNS 或 HTTP 之前直接 `proxy-blocked`，**不回退直连**，`addressVerified:false`、
  `dns:'none'`。只有明确 `direct` 才标记 `addressVerified:true`
- **环境变量代理不能被系统 DIRECT 静默绕过**：`NO_PROXY` 命中优先直连，但仍做
  完整 DNS / IP 校验；否则任一 `HTTPS_PROXY` / `https_proxy` / `ALL_PROXY` /
  `all_proxy` / `HTTP_PROXY` / `http_proxy` 存在时，必须由代理桥确认 `proxied`。
  桥返回 `direct` / `unknown` 返回 `proxy-blocked`；没有代理桥返回
  `proxy-unsupported`。两种情况都不发起直连，也不把代理值写进日志 / 错误
- **fake-IP 按路径判断**：`198.18.0.0/15` / `2001:2::/48` 只在 `proxied` 线路，
  或桌面版代理桥存在且明确线路为 `direct`（Clash TUN）时接受；URL 字面量永不
  接受。直连接受时地址仍被固定，代理线路由代理栈连接；TLS 都仍按原域名校验。
  独立后端 / 线路未知继续 `proxy-blocked`
- **代理桥最小权限**：只接受后端直属子进程的帧；只做 HTTPS:443、无凭据、
  非本机主机名的固定 `GET`；不接收调用方请求头 / method / 代理凭据；不跟随
  重定向；请求前重新判定线路；响应 2MB / 15s 上限；代理地址、认证信息与
  Chromium 原始错误不出主进程。`NO_PROXY` 只决定直连，不跳过地址安全检查
- OAuth 全程 pi 负责（开浏览器、存 token、自动刷新）；in-session 的 select /
  input 经 P19 管道承接，不新增凭据经手的代码
- Tool Timeline 的 MCP 语义行**不展示完整 args / result**，不猜 annotations；
  annotations 未经 RPC 暴露，只在文档记录

详见 [MCP](mcp.md)。

## P18 Pi Memory 边界

长期记忆可能保存**用户偏好、项目决策、历史事实与自定义内容**，比普通 Tool 更敏感。
记忆由用户安装的 Pi Extension 提供并落盘（`pi-memory` 默认 `~/.pi/agent/memory/`），
Pi GUI 只做观察层：

- **不上传、不 telemetry、不做云同步**；不建立第二份数据库，不索引、不缓存 Memory
- **不复制 Memory 到 localStorage**，不把它拼进会话历史或导出
- **不读取整个 Memory 目录**，不扫描 `recovery/`，不读 qmd DB 或 index
- **不向 renderer 暴露绝对路径**：`details.path` / `recoveryPath` / `dir` 都不投影
- **不把 raw tool args / details / result 文本铺进 DOM**：识别为 Memory 语义工具后
  `argsText` 置空、`output` 换成白名单 facts，`memory_read` 的整份 MEMORY.md
  与 `memory_search` 的命中正文都不会出现在界面上
- **不猜**：`count` / `removed` / `restored` / `target` 缺失就说「结果不可用」，
  不写成 0；`mode` 只信 result，不因为装了 qmd 就说是语义检索；
  scope 只有 global（源码里没有 project scope），不发明「项目记忆」
- **请求参数不是成功证据**：`memory_read` 的 `args.target`、`scratchpad` 的
  `args.action`、`args.date` 都只用于「在做什么」的 running 文案；
  成功文案必须由 result `details` 证明（`path` / `path`+`date` / `files` /
  `details.action` / `count`|`open` / `removed`）。这也避免为了判断 soft-failure
  去解析 raw result 文本 —— 那条路会重新打开正文与绝对路径的泄露面
- **不做**自动 remember / forget / summarize，不把会话或 Git history 写进 Memory，
  也不提供恢复或删除 recovery 的入口（可恢复这件事只说事实，不动手）

注意一个**只在 0.87.0 上成立**的协议事实：Extension 在 result 里返回的 `isError: true`
**不会**到达 `tool_execution_end`（agent loop 正常 return 一律 `isError: false`）。
所以那个版本上界面里的失败状态只代表「工具抛异常」，Extension 自报的失败会以
「结果不可用」这种中性降级出现，而不是被 GUI 猜成失败。
⚠️ **0.99.1 改了**：`agent-loop.js` 现在写 `isError: result.isError === true`，
Extension 自报的失败**会**如实显示成失败。GUI 的策略（只认结构化证据）在两个版本下
都成立，所以不需要改代码。见 [pi-compatibility.md](pi-compatibility.md) §〇 与
[Pi Memory](memory.md)。

第三方 Extension 与 Pi 进程拥有同等文件、shell 与网络权限，Memory 的内容也由
Extension 决定如何保存；只安装可信代码。

## P16 Web Extension 边界

GUI 自身不联网搜索；搜索与 URL Fetch 来自用户安装的 Pi Extension。
第三方 Extension 与 Pi 进程拥有同等系统权限，可访问网络与本地文件，
不受 GUI sandbox 限制。当前只提供固定官方 CLI 命令复制，安装由用户
在终端明确执行；GUI 不提供自动安装、不接受任意 package、不写 cache/settings。
安装后重启复用现有确认框与 rpc.restart。
GUI 不收集搜索 telemetry、不上传会话、不保存搜索 key、不复制 OAuth，
配置由 Extension 管理。Web Activity 只投影 allowlist 字段，不展示 auth/proxy 原始参数。
来源只取明确结构化 URL，不解析正文链接，不执行 HTML，不自动打开地址。
renderer 与 Electron main 分别校验 http/https、credentials、控制字符及长度；
独立 `openWebUrl` IPC 不放宽 Release 白名单。详见 [Web Access](web-access.md)。

**后端独立核验命令、文件与资源授权。Electron 主进程还须对原生能力校验 IPC 发送者与作用域。** 见[进程与信任边界](architecture.md#一进程与信任边界)。
这份文档逐条说明：威胁是什么、边界划在哪、Pi GUI 做了什么、**哪些事仍然由你负责**。

不是「绝对安全」的清单。每一条都写清了它防得住什么、防不住什么。

## 一、网络边界

### 只监听回环

**威胁**：后端能力等于「在你机器上跑命令」。一旦监听到 `0.0.0.0`，
同一局域网里任何人都能用它。

**做法**：显式 `listen(PORT, '127.0.0.1')`，不依赖 Node 的默认行为，
也不用 `0.0.0.0`。日志里只出现 `http://127.0.0.1:<PORT>`。
测试里有一条断言从本机的**非回环地址**去连，必须连不上。

### 应用级身份握手

**威胁**：端口上「有人在听」不等于「这是我们的后端」。如果把窗口指向一个
恰好占了 7788 的陌生程序，用户会看到一片「界面不对 + 所有接口 404」，
而真正的原因完全看不出来。

**做法**：Electron 启动时探一次 `GET /api/health`（唯一免认证的端点，
它要用来认亲），按返回的 `app` / `protocol` 判成三种状态：

| 状态 | 含义 | 处理 |
|---|---|---|
| `not-running` | 端口空着 | 自己拉起后端 |
| `pi-gui` | 是本应用的后端 | 复用（先验令牌能不能用） |
| `foreign-service` | 端口被别的程序占了 | **直接报错退出，绝不把窗口指过去** |

第三种会明确提示「端口已被其他程序占用，请关闭占用程序或通过 `PORT` 环境变量
修改 Pi GUI 端口」。

### 本地令牌

**威胁**：本机上任何别的程序（或另一个浏览器标签）都能向 `127.0.0.1:7788`
发请求。回环不等于可信。

**做法**：Electron 每次启动现生成一个 32 字节随机令牌，经环境变量
`PI_GUI_TOKEN` 交给后端；后端据此要求所有 `/api/*` 带
`Authorization: Bearer <token>` 或 `X-Pi-Gui-Token`（`/api/health` 除外）。

- 令牌比较是**定长比较**，错误信息不回显收到的值
- 令牌由 Electron 的 `onBeforeSendHeaders` 统一注入，**从不进入渲染进程**
- 不打印、不写进 URL、不落盘
- **令牌还会从 pi 子进程的环境里摘掉** —— pi 自带 bash 工具，环境变量对它
  （以及它跑的任何命令）都是可读的；令牌一旦进工具输出，就会随对话内容
  进模型上下文

### Origin 校验

**威胁**：浏览器里一个恶意页面可以向后端发跨站请求（配合 DNS rebinding 之类）。

**做法**：请求校验 `Origin`，非本机同源一律 403。判定顺序上
**Origin 必须排在令牌判定之前** —— 反过来的话，一个跨站请求会先因为令牌不对
拿到 401，用户看到的是「令牌有问题」而不是「这个来源被拒」，排查方向就跑偏了。

### 开发模式 vs 正式模式

| 模式 | 怎么进 | 令牌 | Origin 校验 |
|---|---|---|---|
| 正式（Electron） | `npm run app` / 安装版 | 有，必须带 | 有 |
| 开发 | `npm start`（不带 `PI_GUI_TOKEN`） | **无校验** | **仍然有** |

开发模式仅供本机开发。它的存在是必要的（浏览器里调试时没法注入令牌），
但它意味着**同一台机器上的任何程序都能调这个后端** —— 这是这个模式的已知代价。

## 二、渲染进程拿不到什么

以下能力不投影给普通应用渲染进程；经用户授权的供应商内联 Key 输入例外与风险见上方
[P25 原生认证边界](#p25-原生认证边界)。旧凭据/token 仍不读回，不能把新值输入能力
扩展为聊天、Markdown、扩展或其他设置页的秘密接口：

- 令牌（在 Electron 主进程里，经请求头注入）
- 会话文件的绝对路径（只有路径的 sha1 前 16 位当 ID）
- Skill 文件的绝对路径（同上，只给哈希 ID）
- 项目的绝对路径（除了用户自己选的那个，那是必要信息）

Electron 与普通应用渲染进程之间的桥为 `electron/preload.cjs`，
只暴露具名的转发动作：`openPath` 打开项目内文件、`openExternal` 打开 Release / 下载链接、
`openWebUrl` 打开 Web Activity 的 HTTP(S) 来源，以及文件链接的打开/定位/复制、
外部编辑器、工作区外授权、设置、升级、环境安装等固定接口。**不暴露整个
`ipcRenderer`**，也不接受任意 IPC 频道名或任意负载形状。
判定在后端（`lib/git.js` 的路径校验、`server/files.js` 的工作区/文件身份）或主进程
（`electron/net-probe.cjs` 的 `isSafeReleaseUrl` / `isSafeWebUrl`，
`electron/external-files.cjs` 的可信来源与原生确认）。`tests/electron-guard.cjs`
钉住了桥的形状；文件链接动作另有后端身份与授权测试。

### HTML Artifact 与 Widget 子框架

主窗口保持 `sandbox:true`、`contextIsolation:true`、`nodeIntegration:false`，
`nodeIntegrationInSubFrames:false`、`nodeIntegrationInWorker:false`。子文档不运行宿主
preload；主框架桥仍由真实主框架身份保护。Widget 的调试能力只在所属 iframe 主世界执行，
没有获得 Node、Electron、令牌、文件或任意宿主 RPC。

初始空白 iframe 没有不可信源码，也不允许脚本。native registration 仍以真实 DOM、
frameTreeNodeId、主框架身份和 webPreferences 判断资格。实际 srcdoc 的可信引导代码
在解析模型字节前安装 CSP 和当前 realm 的网络构造器限制。它们是附加防线，不能单独
证明后代文档无外发。本次复现了基线后代 TURN TCP 外发，修正提前结束的观察时序并
保留失败；最终在原生 UI Session 层增加持续绑定的拒绝代理，仅精确 HTTP backend
origin 直连，移除通用 loopback bypass，并禁用非代理 RTC UDP。该 Session 不参与
用户代理设置；Browser Session 和 Node 网络继续由原所有者管理。

启动前通过公开 Chromium blink-settings 关闭 app 的推测 DNS，meta 无法重新启用；
普通 Browser 导航和 Node DNS 不因此关闭。代理准备失败时不创建窗口；活跃 listener
异常丢失时请求销毁受管 WebContents 并立即以 exit 1 终止应用，不宣称 destroy() 同步
完成。正常清理保持 listener 绑定，直到受管 WebContents 全部销毁。已知代价是全 app
关闭 DNS 预解析，不能保证预解析性能等价。

fresh descendant 或 replacement about:blank 可以执行 JS 并拥有原生 RTC 构造器，
仍必须受 opaque sandbox、真实 frame 身份、宿主 IPC 拒绝和 Session 网络边界约束。
最终正常沙箱测试实际执行这些文档，尝试 STUN、TURN TCP/TLS、主机名/localhost、
HTTP/WebSocket/WebTransport，核对接收端零到达和禁止目标零 DNS 解析，并保留普通
网络及接收端正控。隔离资格仅适用于实测的操作系统及 Electron/Chromium 版本。

组件只能经绑定当前会话/快照/实例的窄状态与提交桥参与任务；不会取得任意 Pi 工具或
其他会话权限。状态与版本、故障和真实原生验证边界见 [Generative UI](generative-ui.md)。
`html_preview` 单独核验交互资格，沿用自身的静态降级路径。内嵌组件测试不能证明它具备交互资格。

### 外链白名单

「交给系统浏览器打开」有以下路径：

| 用途 | 判据 | 为什么 |
|---|---|---|
| 通用导航（对话里的链接、`target=_blank`） | `isSafeExternal`：只放行 `http` / `https` | 这是既有行为，收窄它会让正常链接打不开 |
| 版本检查的 Release / 下载 | `isSafeReleaseUrl`：**必须 `https` + GitHub 官方 host** | URL 来自外部响应，仓库被投毒时会变成「官方安装包」 |
| Web Activity 来源 | `isSafeWebUrl`：HTTP(S)，拒绝 URL 凭据与控制字符 | 用户明确点击，frontend / main 分别校验 |
| Browser Activity 来源 | `safeBrowserUrl`：HTTP(S)，拒绝凭据、控制字符，**并拒掉带 query / fragment 的地址** | 页面地址由被驱动的浏览器给出，令牌通常挂在 query 上 |

第二条在**三个位置**各做一遍，**语义完全相同**：后端过滤 API 响应
（不让站外 URL 进 DOM）；前端在渲染 Release Notes 时按 host 收口
（白名单外的链接退化成纯文本、白名单内的也不渲染成真 `<a>` —— 因为真 `<a>`
的中键与右键菜单不经 JS，只在 click 上拦会漏）；主进程在 `shell.openExternal`
之前再拦一次（即便页面被注入脚本也打不开站外地址）。

**网页版没有主进程可转发，所以前端自己就是最后一道边界** ——
它执行的是同一套白名单，安全语义不因为少了一层而变松。
`tests/update-check.cjs` 对拍后端 ↔ 主进程，`tests/smoke.cjs` 对拍前端 ↔ 主进程，
传递出三份一致。细节见 [updates.md](updates.md)。

## 三、不可信输入

### Markdown（模型输出）

**威胁**：Agent 返回的 Markdown 直接进 DOM 就是 XSS。而且模型可能被诱导
输出恶意内容（提示注入）。

**做法**（`public/markdown.js`）：**先整体转义，再插入自己生成的白名单标签**。
也就是说，进入 HTML 的尖括号**只可能来自渲染器本身**。

这样 XSS 不是「被过滤掉了」，而是**在语法层面就不成立**：
不需要维护黑名单，也就不存在「漏掉某个向量」的问题。

具体约束：

- 不渲染原始 HTML（原文里的 `<div>` 会变成 `&lt;div&gt;`）
- 链接走 **scheme 白名单**（只放行 `http` / `https` / `mailto` 与相对路径），
  `javascript:` / `data:` / `vbscript:` / `file:` 一律退化成纯文本
- **从不生成 `on*` 事件属性**
- **不渲染远程图片** —— 避免把用户的 IP 暴露给模型随手写的一个地址

支持范围：段落、标题、有序 / 无序 / 嵌套 / 任务列表、引用、表格（带对齐）、
分隔线、围栏代码块（带语言标签，`diff` 额外逐行着色）、行内代码 / 粗体 /
斜体 / 删除线 / 链接。

聊天 Markdown 采用先转义再排版的受限渲染。文件预览有独立的解析与净化边界。评估现有或新增库时验证不可信输入、链接策略、脚本隔离、离线分发和许可，保留对应安全回归。

### GitHub Release 说明

**威胁**：版本检查会把 Release 的 `body`（发布说明）显示出来，而它是
**外部 Markdown** —— 仓库被投毒 / 账号被接管时，它可以带任意内容进来。

**做法**：同一个渲染器（`public/markdown.js`），所以「转义优先」的结构性防护
照旧成立；额外再加两条：

- **最大 4000 字**，超出截断（否则一篇长文能塞进几万个链接）
- **说明里的链接按 host 白名单在渲染时收口**：白名单外的退化成纯文本，
  白名单内的也不渲染成真 `<a>`（真 `<a>` 的中键 / 右键菜单不经 JS）——
  否则一条「[点这里领奖](https://evil.example)」就能把用户引到站外

见 [updates.md](updates.md)。

### 工具输出与 Agent stdout

**威胁**：命令来自模型，输出来自被执行的程序 —— 两边都不可信。

**做法**：`public/tool-view.js` **一次 `innerHTML` 都不用**（除自己写死的
SVG 图标常量），所有文本走 `textContent`。于是「记得转义」这件事不需要被记住。
`extensions/`、`skills/`、`mcp-settings.js` / `planner.js` 同样如此（Planner 的 Agent stdout 一律当
不可信文本渲染）。

### 扩展目录只读元信息

**威胁**：扩展文件里可能有密钥。

**做法**：Extension discovery 不 import/require 候选代码，只读目录项与受限大小的
`package.json` 元数据；只输出已知字段，不回显配置中的未知字段或 Pi 原始错误。
目录 manifest、package manifest 和 package filter 都做所属根路径校验。
glob 只在 package 根内展开；每个结果再次校验，包含中间目录的符号链接也拒绝。
该策略比 Pi 0.87.0 允许部分链接的规则更严格；不通过执行 Extension 来补齐未知信息。
Skills 详情会按用户操作读取 `SKILL.md` 正文；2A 的编辑器 / 导入 / 市场写入选址与
恢复边界见下文「技能写入与市场（2A）」。MCP 报告只读目录元信息。
所以扩展源码里写着密钥，也不会因 discovery 出现在接口响应里
（`tests/skills.cjs` 直接断言 `ghp_LEAK_ME` 不出现）。

Extension 是**第三方本地代码**，在 Pi 进程权限下运行，可能读写文件、执行 shell、
访问网络、驱动浏览器或连接外部服务。Pi GUI 不对它提供 sandbox，也不安装或执行
候选代码。renderer 不读取 extension secrets、provider key、OAuth token 或 npm token。
诊断导出继续使用既有脱敏规则；P15 API 仅返回安全的状态与错误阶段。

## 四、文件系统边界

### 路径校验

**威胁**：客户端传 `../../` 或绝对路径，读写项目之外的文件。

**做法**：`lib/safe-path.js` 是项目内路径校验的唯一实现，被 **diff / 打开 /
撤销** 三条链路共用。`../`、绝对路径、符号链接 / junction 逃逸一律拒绝。

### 统一文件 writer 安全边界

**威胁**：路径在文本上属于项目内，但祖先目录、会话根、回收站或 `.git` 在授权之后
被 junction / symlink / 同名文件替换；最终 writer 仍按旧字符串写入或删除，就越过
项目边界。Windows 上尤其要注意：只有固定本地卷锚点允许按路径打开，项目内组件必须
相对已持有目录句柄打开；`realpath()` / `lstat()` 复查只能缩小竞态窗口，不能单独证明
最终 writer 仍绑定授权对象。

**做法**：`lib/secure-files.js` 与 `server/secure-files-native.ps1` 是新增文件
writer 必须复用的统一安全边界。它区分五类事实，不能互相替代：

- **lexical containment**：相对路径没有分隔符穿越、绝对路径、控制字符、Windows
  保留名或设备形态；这只是入口语法约束。
- **physical containment**：根目录与每个父目录都由已持有句柄相对打开，leaf 以
  no-follow reparse 方式打开；device、reparse、hardlink 和未知对象类型拒绝。
- **对象身份**：scope root、父链和目标分别记录卷 / 文件 ID、类型、大小、mtime、
  链接数；小文件 witness 带内容哈希，大文件在最终 writer 前重新流式哈希。
- **源与目的地独立授权**：move、Git restore、会话回收站等双对象操作必须分别验证
  源 root/parent/target 与目的地 root/parent；源对象正确不能推出目的地安全。
- **最终 writer 绑定**：事务外完成 witness 解析和 leaf pin 哈希，事务内重新打开
  old-view 对象并复核身份、元数据和内容哈希后才写入；删除在事务内先置 delete-pending
  再提交。事务提交后重新打开结果对象核对类型、大小、哈希和（既有对象）身份。

TxF 只作为隔离与 commit/rollback 机制；它不能单独证明最终 writer。当前资格限于
**Windows x64 + 固定本地 NTFS 卷**；POSIX、UNC/subst、非 NTFS、跨卷 move/mutate
均 fail-closed 或未验证。TxF 已被平台标记弃用，但在当前 Windows x64 NTFS 环境作为
发布机制使用。Windows share denial 可阻止普通写/删除共享，却不能阻止同权限进程对
空目录设置 reparse，也不能冻结已经持有 writable mapping 的写者；因此最终写入前必须
重新检查整条父链，post-commit verification 失败只能说明结果无法证明，不能假装
从未提交。无法证明安全时必须拒绝实际操作并保留原文件；不得用进程内 mutex 或重复
路径字符串检查代替文件系统级安全性。

大文件 move 可在 writer 前用流式哈希绑定超过 8 MiB 的对象。write 的原始字节、
mutate 全部 write 的原始字节之和、readMany 实际返回原始字节之和分别最多 8 MiB。
8 MiB 编为 Base64 后是 11,184,812 字节，不能按 8 MiB JSON 预算处理。请求和同步
响应另限 4 MiB witness/envelope 元数据、16 MiB UTF-8 frame；响应预留 framing 空间。
异步 read/readMany 显式协商 `raw-v1`：一个最多 4 MiB 的 JSON header 后紧接最多
8 MiB 的原始正文，header、换行和正文合计不超过 16 MiB。成功行的 offset/length
必须是连续、非负安全整数，长度等于 bytesRead，行数绑定原请求，长度之和严格等于
header 的 rawByteCount；失败行不占正文。Node 收齐并校验前不交付任何正文，raw 中
的 LF/CR/NUL 不参与分帧。未协商的 binary、缺失/多余字节或不匹配响应终止租约。
原生端在目录句柄保护下完成身份核验并取得字节及见证快照，释放本次读取持有的句柄后再发送 raw 帧。接收完整响应后，调用方可立即对原目录执行换名操作。响应中的见证仍只描述读取时的对象，后续操作须再次核验。原生端完成全部身份和预算检查后才输出。部分输出失败直接退出，不向 raw 追加 JSON。
  异步 read/readMany/list 可协商 `scopes-v1`，仅在一条消息内合并相同的
  root/rootChain/parents 值，path/target 留在每项 witness。表索引不具授权含义：
  原生展开原 expected 值后仍按原时点逐项 Resolve/Info/Bytes/Hash/Match；响应编码也
  只压缩已经产生的 witness。scope 表与目录 handle 均不跨请求复用。索引必须是范围内
  整数，完整字段与索引冲突、错误表结构和未协商格式均受控拒绝。wire 与逻辑展开后的
  metadata 分别受 4 MiB 上限约束；唯一 scope 的字节数只在本消息内计量，按引用次数
  累计，展开共享本消息表成员，不深复制整条链。writer 和同步兼容协议不使用此表。
writer 继续使用原 JSON 协议及提交状态核验；同步读取仍保留 Base64 合同。
首次反序列化前另限 32,768 个 object/array 容器、262,144 个 JSON token 和 64 层
嵌套；扫描忽略字符串内转义后的结构字符，也计入标量数组元素，避免小字节输入
放大成数百万个托管对象。只接受双引号字符串与严格 JSON scalar，拒绝底层 serializer
额外支持的单引号、无引号键和非 JSON 常量，避免预扫描与反序列化语法不同。
framed 请求只解析一次。协议预算不是进程内存配额：
Base64、UTF-16 字符串、对象图与序列化缓冲均占额外内存，验收应另外报告实测峰值。
原生端在读取和枚举过程中累计预算，Node 在请求入队、stdout 接收与解析之前分别
限制编码字节。超限返回 `secure_files_budget`、`secure_files_batch_budget`、
`secure_files_metadata_budget` 或 transport budget 错误，不能静默删除合法搜索结果。
大于 8 MiB 的 bounded read 保留首/尾读取与明确 truncated 状态；Git restore 超过
原始 blob 预算返回 `git_blob_budget`，不以协议开销拒绝预算内的正常文件。

原生 helper 用短期租约复用 PowerShell/C# 加载，**只复用代码**：每个请求新建
operation、授权集合、事务及句柄，完成后全部 Dispose，不跨请求保存文件 witness。
消息使用 version、随机 request ID、JSON header 与协商后的精确正文长度，错 ID、迟到或无对应请求的
响应导致租约终止。产品热路径使用异步 API；同步接口保留给兼容调用，仍执行同一
native 验证，不允许用普通路径操作降级。
helper 从固定 `$PSHOME\Modules\Microsoft.PowerShell.Utility` manifest 导入系统
`Add-Type`，复用私有 guardian 的做法；不经环境 `PSModulePath` 搜索编译入口，避免
同名导出替代命令或无关模块扫描。仍校验实际执行 helper 字节的 SHA-256，不缓存文件授权。
入队时保存完整序列化 frame，预算与实际发送使用同一字节快照；后续调用方修改
嵌套 witness 不能改变已排队授权。writer 的只读核验也使用同一请求授权快照。

调度最多同时执行 2 个请求，等待队列最多 32 项且编码后总量最多 32 MiB；单请求
执行和排队分别限 30 秒，stderr 累计最多 64 KiB，stdout 单帧最多 16 MiB。
同步兼容调用只在活动请求少于 2 时启动；Node 阻塞期间不会派发其他异步请求。
因此 native 同时执行仍最多 2 个，空闲租约加同步进程的短时存活总数可为 3 个。
租约空闲 30 秒回收，存活最多 120 秒或处理 1024 个请求后回收。空闲定时器取
idle 与剩余 lifetime 的较小值，派发前再次拒绝已到期租约，防止事件循环延迟延长寿命。
到期时已经执行的请求只完成当前一次，仍受原 30 秒硬超时约束，之后立即回收；
取消、崩溃、通信失败和应用关闭仍立即终止，不因代码复用延长事务或文件授权。
空闲租约 unref child、stdin/stdout/stderr 及 timer，让短命调用方可以自然退出；
实际派发和 kill 前恢复 ref，busy 请求、显式关闭和未知提交必须观察真实 child close。
helper 收到 stdin EOF 自然退出；不能在 writer 仍存活时把 timeout 当作清理完成。
连续 3 次通信失败
触发 1 秒熔断，只有新请求可再次启动，不循环自动重启。取消排队请求不发出写入；
已派发 writer 的取消、超时或通信丢失返回 `secure_files_commit_unknown`。
writer 失败后先终止 helper，再按原 root/父链进行只读状态核验；核验结果不等于
该 writer 的提交归属。所有核验共享独立的 5 秒总期限（包含排队），超时项返回
unavailable，不按每个目标重新延长。move 分别观察源、目的与原授权父链，目录
创建报告完整、部分或无法确认；无原内容 hash 的大文件 move 明示 bytes unverified。
核验始终保留 commitState unknown，不得重放未确认 writer。业务 owner/generation
在跨 await 后及 native beforeDispatch 再检查；Classic 配置请求还在读取 body 前
捕获 workspace/会话代际，并在重启前复核，以覆盖 A→B→A 和同 cwd 换会话。
普通读取失败继续 fail-closed。应用关闭停止接收新请求、
清空有界队列并终止 helper；事务锁由 delete-on-close 句柄负责异常退出清理。

摘要读取最多两批预取，每批最多 128 项、8 MiB 原始正文；消费和标题 reconcile 保持
原顺序，提前失败立即保存为受控结果，不能产生无人处理的拒绝。stale 补读仍核对
原 root 与 leaf identity，不接受替代对象。额外 tail、stale、UTF-8 字符串和解析对象
另占内存，不能把两批正文的 16 MiB 写成整个请求的硬内存配额。搜索首批按剩余
结果额度预读，后续批次仍受原条数和字节预算限制；减少预取不得跳过实时 Match。

会话 owner/generation 等易变业务状态须在异步等待后、出队实际派发前再次核对。
该检查与 native 对最终对象的实时验证分别负责业务身份和文件身份，不能互相代替。
缺失目标必须一直保持 create-only；创建缺失父目录只能延伸原 root/现存父链授权，
不能重新捕获并接受后来出现的文件或被替换的 workspace。

**规则**：新增任何文件 writer 必须复用这一边界或提出等效的平台级证明；源和目的地
授权必须独立验证；路径校验不能代替对象身份保护；安全回归必须覆盖最终 writer 竞态，
不能只覆盖静态 junction。

### 项目来源与会话归属

**威胁**：客户端传一个别的目录当「当前项目」，就能读到别的项目的配置。

**做法**：Classic 的项目配置使用后端的 `runtime.getCurrentCwd()`。
普通会话的 `/api/project-config/scoped` 通过 Registry 中的会话、workspace ID、epoch
和 owner 解析工作目录，等待工作区验证后再核对 owner。未启动的历史会话携带空 owner，
仍须匹配登记的工作区和会话记录。两条配置接口均由服务端确定磁盘路径，scoped 校验失败
时拒绝请求。激活项目与关闭当前项目通过 Classic runtime 修改 cwd，移除当前项目时先经过
聊天、Planner、Verifier 与维护动作的后端忙碌闸门，然后 cwd 置空并停止旧 bridge。
移除非当前项目只改变列表。

### 会话 HTML 导出

分享与导出菜单共用 `/api/session-export`。后端先确认当前 Pi 支持 `outputPath`，
再在项目外系统临时目录生成随机目录，直接传明确输出路径，返回 HTML 下载后清理。
客户端不能指定服务器路径；原始 `export_html` 命令入口被拒绝。
返回路径不匹配、项目/bridge 变化、导出失败均拒绝下载并清理，不回显临时路径。
无法确认旧 Pi 支持此能力时拒绝导出，不退回项目 cwd。

### ID 不暴露路径

**威胁**：接口回一个绝对路径，就多了一条「顺着路径去猜别的文件」的路子。

**做法**：会话与 Skill 的 ID 都是**路径的 sha1 前 16 位**；前端只拿得到 ID，
拿不到也传不了会话文件路径。Classic 切换、归档和删除通过后端索引解析当前项目的会话。
普通历史会话的归档和删除匹配已登记项目、列表 ID 和预期原生会话 ID，写入前再次校验
会话文件身份及运行、启动与编辑状态。
列表响应里不回任何绝对路径（不回 `currentFile` / `cwd`）。

### Git 命令

**做法**：所有 Git 命令都指定项目目录、走参数数组、`shell: false`，
路径经 `lib/safe-path.js` 校验，并带超时与输出字节上限。

**批量撤销逐条走同一条动作路径**，不用 `git checkout .` / `git reset --hard` /
`git clean -fd` —— 于是「哪些文件不该被自动撤销」只有一处答案。
这几条禁令有自动化守卫盯着（`tests/git.cjs`）。

P1 起，restore 链中的外部 Git 只允许做有界 reader：`cat-file`、`check-attr`、
`config`、`ls-tree`、`rev-parse` 仓库定位与对象格式查询；它不再直接写工作区文件或 index。最终 tracked
文件与 index 分两个有界 mutation 发布（见下文），untracked 删除使用同一
对象边界。`lib/git-index.js` 手写 index 时校验 SHA-1/SHA-256 checksum、v2/v3/v4
结构、路径 UTF-8 与冲突 stage；可重建 cache extension 会丢弃，用户拥有的
resolve-undo（`REUC`）按结构校验后逐字节保留，未知 extension、lowercase mandatory
extension、split/sparse index 和冲突状态 fail closed。linked worktree 必须验证
`.git` gitfile、admin `gitdir` backlink 与 `commondir` 的相互指向；无法证明的普通
submodule/separate git dir 保守拒绝。恢复字节必须以真实 `git restore` 为 oracle：
支持 `core.eol` / `core.autocrlf` / `text` / `eol` 与 legacy bare `crlf` 的组合，
拒绝 filter、working-tree-encoding、ident 等需要外部转换执行的状态。真实 Git 会按
pathspec 重建缺失父目录；实现只在授权项目内用受控 `ensureDir` 创建父链，父链是
reparse 或创建后被替换时 fail closed，不得写到项目外。

工作区文件与 index 分两个阶段发布，与真实 Git 的非原子形状一致。第一阶段的工作区
写入把原始 index 对象作为事务内 pinned check：index 在写入之前或事务提交验证时已被
替换（即使是字节完全相同的副本）都会回滚，原文件保留。第二阶段在工作区对象重新捕获、
内容哈希与授权字节比对一致之后才重写 index 的 stat 缓存，且复核 index witness 与
授权时捕获的对象仍是同一个 volume:fileId（`git_index_stale`）。每个 mutation 只在自己
的事务内持有 `index.lock`，外部 Git 操作仍可能落在两个阶段之间：此时授权的工作区发布
已经成立，stat 刷新拒绝，仓库留下内容正确但 stat 缓存未刷新的可解释状态，干净重试即可
收敛 —— 这与真实 `git restore` 在 index 写入失败时的非原子行为一致。该窗口不被关闭，
因为关闭它需要跨 helper 进程持有锁并对已发布的工作区对象行使回滚权，而对未经重新验证
归属的文件执行回滚写本身违反本文件的对象授权规则。因此 restore 的一般规则「拒绝实际
操作并保留原文件」在并发干预下收窄为：替换发生在相应 writer 验证之前时保留原文件；
阶段间窗口只产生可解释的授权内容状态，永不产生项目外或未授权内容的写入。

### 会话删除、列表与搜索

**威胁**：会话删除把不可信 native header id 拼进回收站路径，或在 `await`、witness、
最终 writer 之间替换 sessions root / bucket / 目标文件 / 回收站目录。

**做法**：native header id 只作为数据，不作为文件路径组件。回收站文件名由服务端
安全 session ID grammar 派生，拒绝路径分隔符、目录穿越、绝对路径和 Windows 保留
basename；合法历史会话 ID 继续兼容。普通会话与 Runtime scoped 会话分别验证：异步
等待之后重新捕获 workspace、sessions root、bucket、目标文件、PI_GUI_DATA root 和
trash parent witness，最终 move 通过统一文件 writer 边界执行。源、根、workspace 与
DATA/trash 的证明彼此独立；任一项 unknown、mismatch、不可访问或 realpath/native
验证失败都 fail closed，不得继续按旧字符串移动。成功 move 后元数据失败必须报告为
不完整删除，不能伪装成完全成功或完全失败。

列表、搜索和历史读取共享同一 physical containment：bucket junction 不可列出或搜索，
`readMany` 的失败项不得缓存或追加授权，成功项不得重读旧路径；realpath /
native 验证失败后不能继续按旧路径读取。只读 stale 补读始终保留原 root witness，
父链与 leaf identity，不重新捕获授权。纯读只对 `secure_files_read_changed`、
`secure_files_read_unknown` 及精确 `secure_files_refused / relative_open / c0000043`
单次 scalar 初读后最多追加两次读取，不扩大为任意 refusal 重试。`readMany` 单项失败
最多进入一次 scalar fallback，因此 batch 加 fallback 共最多四次；保留原生固定
stage/status，不带上游错误原文。未确认枚举或读取不能证明会话消失：严格定位抛出
`session_lookup_unconfirmed`，列表与搜索 inventory 返回同一受控结果并使缓存失效；
搜索正文的单项 unknown 则保留 best-effort 合同，清除该解析缓存、计入 skipped，不授予
正文或标题资格。确定不安全对象
排除与稳定坏 header 的诊断跳过保留。writer 协议和写入重放政策不改变。

Runtime 刷新必须同时满足最新 refresh token、完整 owner/generation、活动实例归属、
非 branching 与 adapter 当前 ready；同 generation 的迟到结果也不能发布、关闭或降级
当前绑定。当前读取未确认时保留 child、slot 和 lease，以 error 阻止新 prompt；
adapter 工具/配置 admission 跨 await 后，最终 `rpc.send` 前的同步 `beforeSend` 再检查
lifecycle ready 且无 `sessionRefreshBlocked`，不能仅依赖命令入口检查。
已有其他错误不被覆盖，新增错误只发布 `session_state_unconfirmed`。同 owner 且 adapter
仍 ready 的 Stop 不受该保护状态阻挡。后续当前证明仅清除这项身份保护，不清除
`generation_failed` 等独立错误；显式 restart/close 沿原清理边界执行。

纯读显式使用 `readOnly:true`，root 与父目录继续严格共享、no-reparse 相对打开；
普通文件 leaf 只将共享改为 READ/WRITE，仍拒绝 delete。相对异步句柄上的 R-only
oplock 仅接受真正 pending（997）的授予，不请求 HANDLE caching 或 ACK；追加、截断、
重写或 writable mapping 使窗口失效或无法授予，返回 changed/unknown 而不发布字节。
窗口内重新验证类型、identity、hardlink 与大小后，以有界 overlapped IO 读取；最后取消
oplock 并确认终态 995。事件亮起本身不能区分取消与 break；未确认终态时 helper 退出，
不能释放仍供内核使用的 buffer。每项 leaf/lease 在序列化之前关闭。

成功返回的 `readVersion` 绑定实际窗口的 identity、size、offset、bytes 和 SHA-256；
同窗口头部计入 raw 与 metadata 预算。它只证明这一次返回字节，不是跨请求版本令牌或
写入授权。read-tag witness 被 writer 拒绝；会话变更入口按原 root/父链/leaf/version
严格重读、核对 header 归属，RPC await 后复核取得的 writer witness，最终 writer 保持原验证。
缓存每次读取实际有界正文，只复用同 scope 和正文摘要的解析结果，不再以零字节读取或
mtime/size 相同证明旧正文。未确认与不完整分支不进入缓存。并发资格和最终状态见
[P1 验收证据](audit-evidence/pi-gui-2026-12/p1-filesystem-acceptance.md#本轮读取架构调整)。
只读版本合同、mutation checks 和最终 writer pin 必须分别证明；普通 Runtime
`readSessionText` 的既有 same-fd 路径没有因此取得原生 oplock 资格。本轮不扩展其架构，
不做摘要索引，也不修改 Pi。

### 项目配置目录

**威胁**：`.pi-gui` 或其父目录是 junction / symlink / 同名替换对象，把配置读写、
生成指令更新或清空导向项目外。

**做法**：Classic 与 Runtime scoped 入口分别验证，不因共享 helper 就推定两侧都
安全。读取、保存、`.pi-gui` 创建、`instructions.generated.md` 生成 / 更新 / 清空
都把 workspace identity、项目根、`.pi-gui` parent 和配置文件 witness 传给统一文件
writer；读取不完整或 witness 失配时拒绝部分保存。显式私有 instructionsRoot 也必须
是独立受控 root，未显式授权的自定义路径 fail closed。配置格式、默认值和指令同步
语义保持不变，不新增第二份项目状态事实源。

### 两条写权限默认关闭

删未跟踪文件（`deleteUntracked`）与取消暂存（`unstage`）**必须由用户明确授权**。
没有授权时后端一个字都不动，而是把「还需要什么授权」原样返回给界面 ——
所以不存在「静默改了 index」这种状态。

### 文件面板与工作区文本编辑

**威胁**：客户端路径、过期文件身份或外部预览授权若被用于写入，可能覆盖错误的文件。

**做法**：工作区树、metadata、find、search 和 document 只返回工作区相对路径。
asset 和 content 返回受控字节。后端按会话归属和 workspace identity 定位，
经 `lib/safe-path.js`、相对路径与文件身份守卫核验。显式传入失效的根目录时，
有效 workspace token 也不会把请求改绑到当前项目。目录逐级懒加载；文件面板显式请求
`links=metadata` 时，仅把符号链接及 junction 列为不可展开的叶节点。查看时先核对父目录与链接
自身身份，仅读取链接记录；可显示的目标限非受保护的项目内相对路径文字，不访问目标或核实其存在。
链接标识不等于文件读取或原生打开凭据。`document` 用 `O_NOFOLLOW` 打开并复核 inode，受 256 KiB 预算约束。
统一预览的 `content` 按格式限制读取，文本上限 4 MiB。
经过授权的 `POST /api/files/open-target` 才返回原生打开、编辑、定位或显式复制
完整路径所需的 canonical `absolutePath`。逐接口证据见 [P4 验收](audit-evidence/pi-gui-2026-12/p4-credential-privacy-acceptance.md)。

应用内编辑限 Windows x64、NTFS 工作区中已有的单链接普通文本和 Markdown。`server/file-editor.js`
排除上传、应用与 Pi 配置数据目录、`.git`、`.pi`、`.ssh`、`node_modules` 及 `.env`、`auth.json` 等敏感文件名。
外部 grant、附件和归档成员仅供预览。编辑和保存按原会话复核工作区及代次、相对路径和 `fileId`，
受限子任务、候选执行忙碌或工作区撤销占用时拒绝操作。

保存需用户确认。服务端重新读取文件，核对绑定会话、工作区、代次、路径、文件身份和内容摘要的签名版本，
再将根目录和目标文件的校验信息交给 `lib/secure-files.js` 写入，写入前后复核工作区。
冲突禁止覆盖，提交结果未知时须核对磁盘内容。UTF-8、256 KiB 限额及草稿恢复规则见[编辑契约](unified-file-viewer-contract.md#工作区文本编辑)。

### 普通会话已发送图片只读预览

`POST /api/runtime-sessions/message-image` 仍经过本机 Host、Origin 与令牌闸门；请求上限 4 KiB，只收会话/原生身份、内容索引与消息 ID 或摘要。后端从已注册会话取自己的工作区与定位，不接收路径或偏移。Live 必须同一 owner、同一 branch epoch 并通过 Pi 活动分支回读；休眠只读同一已证明的稳定原生文件当前持久分支，若该原生会话仍有运行持有者则拒绝。受限子聊天不复用此入口。旧引用有摘要时必须仍与原生有效内容匹配。

只返回实际属于用户消息的白名单栅格字节（单图 8 MiB、最多两路读取），核对 MIME 与文件签名；`no-store`、`nosniff`、同源资源限制。前端仅按需保留小缩略图，读原图时再次授权，切换/离开取消在途或释放资源。没有任意文件读取、新写权限、会话格式变更、外发或明文日志。读取过大、改写中的文件、无活动分支证据或失效身份时拒绝。

### 会话内文件引用与工作区外授权

**适用范围**：[工作区外文件授权](file-links.md#四工作区外文件访问)只管理桌面端文件引用、
预览和打开等操作使用的授权。收起列表、列表为空或撤销授权均不能证明 Agent 无法读写工作区外文件。
这份授权不控制 Pi 工具、终端或外部编辑器进程的系统权限，也不替代受限子会话自身的工具策略。

**威胁**：Markdown 里的路径由模型输出，不能等于读取权限；工作区外路径尤其不能
因为“页面说想打开”或“模型写了一个绝对路径”就自动读取。路径还可能经 `..`、
符号链接 / junction、UNC / 设备路径、Windows 保留名、ADS、授权后替换文件、
撤销竞态等方式越界。

**做法**：

- **身份由后端签发。** 工作区内文件用 `fileId`（workspace.id + realpath +
  dev/ino/size/mtime 的 SHA-256）；消息里的裸文件名查询显式带 conversationId，
  后端按该会话的 workspace 解析，**没有“默认当前会话”的兜底**。历史消息不会
  借用当前聚焦项目，两个工作区里的同名文件不会互串。
- **工作区外只在可信交互后授权。** 渲染进程只能请求打开一个绝对路径；主进程先用
  后端 `inspect` 规范化，再由 Electron 原生 dialog 让用户选择
  “仅此文件 / 此文件夹（本次运行）/ 记住此文件夹 / 取消”。主进程经父子进程私有
  IPC 创建 grant，**HTTP 侧没有创建入口**；模型输出、Markdown、页面脚本和工具
  调用都不能自动授权。没有原生通道的网页版明确不可用。
- **授权绑定会话与范围。** Runtime 会话按 conversationId、Classic 会话按项目根
  绑定；file grant 只覆盖一个文件并核对创建时的 dev/ino/size/mtime，directory
  grant 只覆盖规范化目录内的真实文件。**只有目录授权可持久化**，且复用主进程既有的
  系统设置持久化设施 `createSystemPreferenceFile`
  （`external-file-grants.json`，schema 校验、原子写入、16 KiB、64 条上限）。
  后端只持运行期账本；启动时主进程经私有 IPC 投喂保存的记录，后端逐条重新
  `realpath`、核对不是符号链接/junction、重跑敏感目录检查，坏记录只丢弃不回写为
  可用授权。渲染进程和 HTTP 都不能读这个文件或创建持久记录。
- **路径与范围收口。** 拒绝相对路径、UNC / 设备命名空间、协议相对地址、控制字符、
  Windows 保留名与 ADS；`realpath` 后再 `lstat`，符号链接 / junction 一律拒绝。
  系统目录、凭据目录、浏览器 profile、磁盘根与用户主目录根不允许授权。图片仍走
  白名单 + 8MB 上限，文档预览仍受 256 KiB 与二进制判断限制。
- **文件接口只读。** 外部接口没有写入、删除、重命名、修改或执行能力。通用
  “用系统默认程序打开”对可执行文件、脚本、快捷方式、安装包等扩展名直接拒绝；
  外部编辑器接收文件路径后的行为由该程序决定，文件管理器定位与复制完整路径不受影响。
  工作区外的 asset/document 使用独立 grant token，**不能伪造工作区相对路径绕过
  工作区守卫**。
- **撤销即时失效。** 撤销推进账本 epoch，关闭已有外部标签页并清 metadata/asset
  缓存、中止在途请求；读取前后都核对 epoch，旧 grant 再访问返回 403。应用重启后
  只恢复仍有效的长期目录授权。HTTP 与 Electron 撤销成功仅返回授权 ID 和结果，
  私有账本保留在持久化及回滚调用链。授权后的外部预览以 canonical `file.path`
  标识文件，外部原生打开接口另返回动作所需的 `absolutePath`。
- 读取路径使用 `O_NOFOLLOW`、`fstat` 身份复核、再次 `realpath`，文件被替换时要求
  重新授权。验收和单元测试覆盖 junction 逃逸、跨会话复用、撤销后的在途请求、
  UNC/ADS/保留名与敏感目录。

### 外部编辑器启动

**威胁**：自定义编辑器若经 shell 字符串拼接，路径里的空格、引号、`&`、中文或模型
输出就可能变成命令注入。

**做法**：编辑器目录与探测都在主进程（`electron/editor-settings.cjs`），偏好写入
既有的用户级原子 JSON；启动前一律先经后端授权（内部 workspace token 或外部
grant），再用 `spawn(executable, argsArray, { shell: false })` 启动。参数按编辑器
能力生成：VS Code 系 `--goto <abs>:line[:col]`、Notepad++ `-n/-c`、Zed 直传、
自定义编辑器只传文件路径。模型输出不参与可执行文件和参数。`windowsHide` 有意
保持 `false`：Windows 会用 `SW_HIDE` 隐藏子进程的第一个顶层窗口，编辑器会因此
“启动成功但看不见”。

### 技能写入与市场（2A）

**威胁**：新建 / 编辑 / 导入 / 市场把「只读的发现」变成「能写用户磁盘」——客户端若能传路径
就是任意文件写；导入若跟随链接或目录穿越就能写到技能目录之外；市场若执行远端内容就是
供应链入口。

**做法**：

- **客户端不传路径。** 前端只传稳定 ID（SKILL.md 路径的 sha1 前 16 位）与写入目标 key；
  四个目标是固定的 `user-pi` / `user-agents` / `project-pi` / `project-agents`，后端从
  `listTargets` 解析目录。绝对路径、未知 key、原型链上的名字一律 400。
- **可管理性逐条核对。** 技能必须真实落在目标目录之下；SKILL.md、技能目录与 `.pi` /
  `.agents` 一路上都不能是符号链接；项目级目标还要过信任判定：现在不信任 → 403，
  写入后会落到明确的「不信任」决定 → 403，只因「还没有任何资源」而放行 → 允许但如实提示
  需要先信任。
- **包校验。** 拒绝 `..`、绝对路径、盘符、反斜杠、控制字符与 Windows 非法名；隐藏文件与
  `node_modules` 跳过；不跟随包内符号链接；上限 200 个文件 / 单文件 2 MB / 合计 12 MB。
- **原子写与恢复。** 目录先写进同目录的点开头临时目录再 rename；文件写临时文件再 rename；
  失败清掉临时目录，覆盖失败把旧的从回收站放回。删除、覆盖、撤销安装都是挪进
  `<PI_GUI_DATA>/skills-trash`，不做真删；编辑前备份旧字节（每文件保留 5 份）。
  撤销令牌 30 分钟、只在内存、单次使用。撤销前重新核对令牌绑定的物理根目录、链接与原项目当前信任。
  编辑撤销核对 `afterHash`；安装撤销以安装包清单检查普通文件、目录、字节和 SHA-256（POSIX 还检查文件权限），
  拒绝后续增删、修改、链接替换及整包移动，将用户内容和覆盖前的备份留在原处。
- **导入两步。** 第一步只上传到服务端内存（15 分钟 / 4 条 / 48 MB），返回完整计划；
  用户确认后才凭暂存令牌落盘。失败保留暂存，用于处理同名冲突。
- **外部扫描只读。** 只扫 `~/.claude/skills`、`<项目>/.claude/skills`、`$CODEX_HOME/skills`
  （默认 `~/.codex/skills`），不写别的工具的目录，也不按猜测路径安装；导入时按候选 ID
  重新扫描后读取，前端不能指定源路径。
- **市场不执行远端内容。** 联网只发生在用户手势上；仅 HTTPS / 443、主机白名单
  （`api.github.com`、`cdn.jsdelivr.net`、`data.jsdelivr.com`、`raw.githubusercontent.com`）、
  无凭据、不跟随重定向；直连时钉住已校验 IP，代理走既有 Electron 桥。安装只认预览令牌、
  不再联网，写的就是预览时核对过哈希的字节；缺文件默认拒绝，用户明确勾选后才允许装不完整
  的版本。市场模块里没有 `child_process` / `spawn` / `exec`（`tests/skills-market.cjs` F8–F10）。
- **残余 TOCTOU。** 链接检查与 `mkdir` 之间仍有极短的竞态窗口（Node 在 Windows 上没有
  `openat` 一类不跟随链接的创建原语）；mkdir 之后会再核对一次，最坏情况只会在链接目标里
  多出一个空目录，不会写入文件。这一点不表述为「已消除竞态」。

### 项目终端

**威胁**：把浏览器输入直接接进 shell，或让渲染层指定任意 cwd / 可执行文件 / 参数。

**做法**：终端只在桌面版（`auth.isDevMode === false`）或显式
`PI_GUI_ENABLE_TERMINAL=1` 时启用；路由仍先过本地令牌与 Origin 检查。
`create` / `list` / `start` / `read` / `input` / `resize` / `stop` / `close` 全部按
聚焦会话的 workspace identity 校验，跨工作区请求返回 409，`stop` 和 `close` 也不例外；
`list` 只返回当前 workspace 未退休的会话。会话 id 是随机 UUID，不使用 PID 作为身份；
未知 id 返回 `terminal_missing`，已知但属于别的工作区的 id 返回 `stale_workspace`。
`close` 对未知 id 幂等成功，避免重复点击弹错，但对已知 id 仍先校验归属，不能结束其他
工作区的会话；已知跨区 id 仍会返回 `stale_workspace`，但 id 是随机 UUID，不能靠响应差异
枚举会话。只有**同一会话**的工作区变化才会顺手结束旧会话，别的会话即便拿到 session id
也不能停止它（旧会话仍按自己的 workspace 身份、空闲超时或服务关闭结束）。
Shell 由服务端按平台选定（Windows
优先绝对路径 PowerShell，缺失时回退绝对路径 CMD；其它平台用 `$SHELL`），cwd 来自
workspace identity；Renderer 只能提交动作、会话 id、原始输入与 `cols` / `rows`，
不能提交命令路径、cwd、参数或环境变量。

PTY 由 node-pty（Windows 上为 ConPTY）创建，以 `TERM=xterm-256color` 启动，
环境在 spawn 前剥离 `PI_GUI_TOKEN` 及浏览器 / 进程桥的内部令牌与 URL。node-pty 只从源码树、应用资源目录或可执行文件
同目录加载，不搜索进程 cwd —— 桌面版后端 cwd 是用户可写的数据目录，搜索它会允许
预置的 `node_modules/node-pty` 执行任意原生代码。输入有字节上限并拒绝 NUL，按原始字节写入，
不追加换行；输出保留 ANSI 与 CR 原文，只在内存中保留上限内的尾部，不写日志；
`resize` 的 `cols` / `rows` 有范围校验。每个工作区可有多个独立终端（默认上限 6 个，
全局 12 个；已退出但未关闭的标签也占额度），达到上限时显式拒绝新会话，不杀用户其它的
终端。关闭面板只销毁 xterm 前端，后端 PTY 继续运行，重新打开时 `list` 恢复标签并按缓冲
重放；显式 `stop` 只结束进程并保留已退出标签，`close` 才删除标签，两者都只结束目标会话的
进程树。切换工作区或焦点不会停止任何终端；只有显式 `stop` / `close`、所属会话确认失效
（前端停止与后端 scope sweep 双保险）、空闲超时或服务关闭才结束进程树。空闲计时由
服务端持有，只有真实用户输入与新 PTY 输出会续期；`read` / `list` / `resize` / `start`
复用和 UI 重挂载都不能让静默 shell 永久存活。P3-A 的 Keep Alive 是每个会话独立的服务端
标志，只能由当前 workspace 身份校验通过的 `keep-alive` 动作修改；`create` / `start`
请求体里的同名字段被忽略。它只豁免空闲计时，不绕过停止、关闭、workspace 失效、应用退出、
dispose 或终端数量上限。前端在
`start` / `create` 时记录该会话的工作区身份（conversation id），`stop` / `close` 时沿用；
切换项目会先清空当前 scope，若停止时现取 scope，后端会拒绝而留下孤儿 PTY。后端 sweep
只在**成功解析**出一个不同的 workspace 时停止；scope 暂时不可用或解析报错都不当作
工作区已变化。P3-B 起，Windows 不再把 PID 当作身份：spawn 后抓取 shell 的
`(pid, FILETIME 创建时间, 映像路径)`，停止前重新查询，三项都匹配才执行
`taskkill /pid <pid> /T /F`；查不到、不匹配、查询失败或没有身份一律**不杀**，并且
不再回退 `pty.kill()`。身份只在内存中比较，不写日志、不写盘、不进诊断报告。每个会话的
kill 有界（最多 3 次）且单飞；无法确认时公开状态仍是 `closing`，不谎报 `exited`、
不释放会话额度。服务退出时停止账本中所有未结束会话，最多等待 3 秒真实 exit；超时后
清空账本，未确认的会话不当作已退出（当前没有 `dispose_unconfirmed` 日志）。桌面外壳
只在 `win32` 抓取后端身份，退出时先同步复查，匹配才在**后端仍存活**时做 `taskkill /T`，
再按 `ChildProcess` 句柄结束后端，避免 ConPTY 子进程因父子链断开而成为孤儿；跳过树杀时
只按句柄终止根进程，原因写入已声明的 `electron.backend_kill_skipped`（只记结果分类）。
身份查询与 `taskkill` 之间仍有 TOCTOU，后代枚举也仍按 PID；完整修复需要 P3-C 的
Job-at-creation，不能把 P3-B 表述为已消除 PID 复用误杀。`/api/terminal/status` 声明 `pty:true` 表示
终端能力已编译进运行时；native 模块实际加载失败会在 `create` / `start` 时返回
`pty_unavailable`，不会被状态接口掩盖。

## 五、子进程边界

### Provider 环境凭据的信任边界

`OPENAI_API_KEY`、`OPENROUTER_API_KEY`、`ANTHROPIC_API_KEY` 等环境变量
会由 Pi 进程继承，也能被 Pi 启动的 bash 与其它命令读取。这是环境变量
Provider 认证所需的能力；Pi GUI 不对 Pi 或它的工具提供凭据隔离 sandbox。
建议使用最小权限、受限额度的 Provider key，只在可信工作区运行工具。
GUI 控制令牌 `PI_GUI_TOKEN` 继续在子进程启动前剥离。
Pi GUI 不从 Provider/Auth 配置、认证状态或 Diagnostics 主动投影 key 原文；
配置摘要只表达是否配置以及来源。工具若主动读取并输出这些变量，Pi 的
`tool_execution_end` / tool result 可将其作为普通工具输出返回，继而可能进入
Pi 会话、模型上下文、SSE 和 GUI 工具结果（DOM）。当前没有承诺对任意工具输出
做通用 secret redaction。

### Agent 一律过适配器

**威胁**：把用户输入拼进 shell 命令 = 命令注入。

**做法**：Planner 的所有 Agent 调用都经过 `server/agents/`，**唯一认识各 CLI
的地方**。全部是 `shell:false` + 参数数组，**一处都没有拼接命令字符串**。
取消走 `taskkill /T` 收整棵进程树（`child.kill()` 在 Windows 上只结束直接子进程，
agent 拉起的 `npm test` 会活下来继续改工作区）。

不提供「客户端传任意可执行文件」或「把 shell 命令当 agent」的入口 ——
Agent 必须来自内置 registry。

### Planner 的边界

- 计划的输出**一律视为不可信输入**：执行前校验 id 唯一、依赖存在、无自依赖、
  无环（报出环路径）、至少一个入口、agent 存在、**工作目录在项目内**
- 任何一条不过就**不许执行**
- `verification` 字段只保存描述，**由 Agent 执行**，Pi GUI 不自己 shell 执行它 ——
  「谁执行」这件事必须只有一个答案

## 六、密钥与用户数据

### 密钥持久化由 Pi 管理

供应商原生 API Key 通过 Pi SDK 保存于 Pi 自己的 `auth.json`；已有
`~/.pi/agent/models.json` 中的字面量/引用配置保留，但不回显。GUI 不另建秘密库。
`provider-management.json` 仅含服务偏好、Models URL、无认证回环标记等非秘密 metadata；
新输入先由当前表单局部内存持有，经唯一的 `/credential-stage` 请求体进入专用 worker
内存，确认配置已保存、换草稿或关闭表单时清空本次输入。主保存才由 Pi SDK 写入原生凭据文件。该文件为明文，权限与
同用户风险仍适用；请求体及内联输入均不得进入草稿持久化、日志、收据或 journal。

- **项目配置不保存任何密钥**：`<项目>/.pi-gui/config.json` 的字段白名单里根本
  没有这些名字，模型只存 `provider` + `id` 两个键
  （`tests/project-config.cjs` 钉住了「配置里不出现 `apiKey`」）
- 密钥**不进日志**：日志语句结构上不引用请求体
- **拉取模型列表时不会执行 `!command` 形式的 key** —— 那等于给一个网页界面
  开了任意命令执行。这种 key 手填模型列表仍然可用

### 用户数据保护：软删除

**威胁**：一次误点删掉真实的对话记录。

**做法**：会话删除是**软删除** —— 文件移进
`<PI_GUI_DATA>/trash-sessions/`，不是 `unlink`，并把「原来是谁、哪个项目、
多少条消息、何时删的」记进 `session-flags.json`，事后查得到。
**正在进行的会话拒绝删除**（pi 正开着那个文件往里追加）。

归档同样是纯组织动作：文件原地不动、pi 完全不知道。

见 [sessions.md](sessions.md)。

### 写盘一律原子

项目配置与 `session-flags.json` 在 Windows 的 P1 写入边界由统一 native writer
执行 TxF 原子发布，并保留授权时的 root、父链与文件对象身份；不另走路径 rename。
原生能力不满足时明确拒绝，已发送 writer 丢失确认时按未知提交结果只读核验。
读失败一律降级到默认值 + 轻提示，**绝不自动覆盖损坏文件** ——
只有用户点「保存」才替换。

项目清单区分缺失、合法空列表、格式损坏和 I/O 失败。Windows 固定本地 NTFS
上的写入绑定已读快照的对象身份及内容，在同目录独占创建随机暂存文件，同步后由
P1 原生句柄在事务内原子替换。已确认的失败保留旧清单，提交确认丢失返回结果未知。
其他 Windows 卷类型上的写入返回存储不支持错误。

会话标题及标题设置恢复先发布独立的原始字节备份，再替换原件。Windows 备份沿用
源文件的所有者、组、DACL 和完整性标签描述符，并禁止覆盖同名备份。恢复失败保留
原件并返回明确的标题存储错误，后续标题操作可重试。
[P2 验收与恢复方式](audit-evidence/pi-gui-2026-12/p2-persistence-acceptance.md)

## 七、仍然由你负责的部分

这一节和上面同等重要：

- **`pi` 本身的安全**。Pi GUI 通过 RPC 驱动你本机装的 pi。pi 能做什么、
  它的工具权限怎么配、它连的模型供应商可不可信 —— 都由 pi 和你的配置决定，
  Pi GUI 不介入也不代管。
- **模型供应商的密钥强度与额度**。填了弱 key 或把 key 贴进别的地方，
  不在这个项目的边界内。
- **开发模式下的本机暴露**。`npm start` 不校验令牌，本机任何程序都能调。
  别在不可信的本机上开着它。
- **你让 Agent 做什么**。后端能驱动任意命令，这是设计目的；它不判断
  「这条命令该不该跑」。撤销与 diff 是给你的后悔药，不是防火墙。
- **项目目录的权限**。Pi GUI 只做「项目内路径」校验，不改变操作系统的权限模型。

## P17 Subagent 边界

Context/session 隔离不是 OS sandbox；第三方 Extension 可读写文件、执行 shell、访问网络，后台 runner 可 detached。GUI 不安装、不扫描 Agent 定义、不控制 child，只投影有限白名单元数据；env/auth/token/messages/transcript 不进入 Subagent DOM。原始 Pi 会话仍由 Pi 管理。详见 [subagents.md](subagents.md)。

subagent_supervisor 的四个已知 action 与所有未知 action 都经过专用白名单投影。
message、filesystem root、channelDir、requestFile、replyFile、raw request body/question、env/auth/token/apiKey/credential/transcript
及未知 details 字段不进入 Activity DOM（包括隐藏详情、title 与历史）。status 只取 active/pending，pending/list 只取有限请求 metadata，reply 只取 replyTo/runId/agent。
不回显原始错误输出，不扫描 channel filesystem，不读取 request files，不自动执行 supervisor action 或建立 GUI 回复/权限系统。

## T3-B 评论存储边界

`/api/review-comments` 先走现有认证与 Origin 校验，再解析完整当前 owner。
经典会话通过后端私有 get_state、会话扫描器和工作区 lifecycle 取证；并行会话必须是当前焦点，
使用可信 Runtime Registry 的持久 conversation、workspace ID/epoch 和原生会话文件身份。
永久 SHA256 键不包含临时 runtime/generation；后端进程内 HMAC token、完整 owner 和 CAS revision
共同阻止陈旧提交。前端不能选择磁盘路径、原生会话或其他作用域。

固定应用目录需通过各级 symlink/junction、规范路径、目录对象身份校验；
拒绝落入源码、当前 Git root/common 或已登记项目的 data。数据文件拒绝链接、hardlink、
非普通文件、超限、非法 UTF-8、未知 schema/字段。应用数据有界读取，错误仅回固定代码和说明，
评论、请求体和文件原文不进入日志、诊断包或远端遥测。

写入持有跨实例排他锁，检查磁盘 revision，独占创建同目录临时文件，flush 后再次校验并 rename。
文件占用/权限/磁盘错误不删除最后的有效数据；失败确认不代表磁盘一定未提交，重载可确认当前 revision。
损坏或未知版本保留原文件并阻止空白覆盖，没有重置接口。T3-C 读取 v1 不迁移，
只有确认保存区间时才在同一锁/CAS/原子替换事务中升级 v2；失败保留有效原件，
未知区间版本/字段、超限证据和重叠区间拒绝写入。升级不改变稳定 scope 身份或目录路径。

异常退出留下的锁保守阻止后续写入；不靠 PID 猜测释放。恢复须先退出相关应用实例、备份整个目录，
人工确认无写入者后处理残留锁/临时文件，损坏 JSON 保留待查。容量管理亦不自动淘汰旧作用域。
这不是抵御同权限恶意本机进程/管理员的 OS 沙箱，也不承诺断电时目录元数据的持久性；
原子替换前的进程中断保留旧提交，丢失确认时必须重载，不强行覆盖。

具体格式、容量和 UI 语义见 [Git Changes](git-changes.md#九行级评论持久化t3-b)，
不改变 Agent 执行、用户文件写入或撤销权限。

T4-A 只在内存组合用户选中的已确认审查意见，不新增存储或执行入口。
任务中的意见、路径与会话是被引用的数据，DOM 使用文本节点；预览过期即阻止复制和填入。
沿用现有 Composer 归属与草稿追加检查，不发消息或模拟发送。提示文本不是强制文件写入隔离，
用户随后发送可能让 Agent 在真实工作区修改文件。当前数据流与检查统一见
[准备修改任务](git-changes.md#十一准备修改任务t4-a)。

## T4-B 候选执行边界

T4-B 是经单次明确确认后的候选执行，区别于 T4-A 的纯文本交付。复用原 Worktree/Runtime、工具审批和 Stop，
不改变上述权限。Worktree 不是 OS 沙箱；同用户 shell/绝对路径访问仍存在风险，提示词不构成写入隔离。
输入内容与 owner 绑定，未知工具/外部变化/身份不明不提供可靠结果结论；不应用到原项目。
私有快照和 Diff 不得进入诊断上传。具体输入限制、锁和恢复规则统一见 [T4-B 设计](T4-B-design.md)。

## T4-C1 只读采纳检查边界

`adoption-check` 仅接受运行 ID，沿原认证/Origin、完整 owner、持久 scope 与 Registry ID/epoch。
额外私有证据最多 1 MiB，缺失/损坏/未来格式不升级旧结果，正常 T4-B 历史仍可查看。
来源与候选的字节、逻辑 index、Git 指针、精确对象 ID、权限位和目录观察均须一致；
未知资格、工具副作用、额外目录、身份漂移、链接或互斥状态拒绝。摘要不是同权限恶意进程不可伪造的签名。

本阶段恒为 `canApply:false`，不创建 nonce 或恢复事务，不执行源文件写入、Git add/commit 或 Agent 调用。
重复读取不是 OS 写者排斥；Node 权限位也不是完整 NTFS 元数据证明。
已有 limited writer 的末次检查窗口和生产原对象 provider 的空 allowlist 保持不变，
不能用提示或用户默认承担风险的确认来提升资格。C2 缺口详见 [T4-C 设计](T4-C-design.md)。

## T4-C2 当前写入边界

上节仅代表 C1 阶段。当前候选专用原句柄 helper、单次 nonce、来源/候选重验、mutation admission、逐步持久日志及单独恢复授权见 [T4-C 当前设计](T4-C-design.md)。P33 生产资格不变。多文件不原子；未知 intent、外部变化、遗留锁、损坏材料及恢复再次失败均保留材料、拒绝继续覆盖。独立功能和安全验收尚待完成，不能由本次实现推导合并或发布许可。
