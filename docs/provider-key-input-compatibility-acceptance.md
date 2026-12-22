# API Key 输入与 Pi SDK 版本解耦：本地试用记录

日期：2026-12-22。基线：`main@4b358328b5e2ed862692ec3e89e6c1ab3aa7b8e1`
加当时未提交的实现 diff。验收后用户明确授权提交、推送；实现现已固定为
`080f60c437a390f5f4649baa57f0a196c8c22527`，本文件由后续独立文档提交记录。
推送分支为 `fix/provider-key-input-compatibility`；本次没有创建 PR、合并或发布。

用户在上一轮发现入口兼容问题后明确授权继续定向修复、复审和本地构建。
原有兼容问题已修复；第三轮复审曾确认 R2 启动配置文件遗漏，按 REVIEW 第 4.4 节暂停。
用户随后明确要求“继续，权限都给你了，修完即可，别再问了”，覆盖同范围进一步
修复、复审和本地重建，无需再次因轮次询问。现已补配置文件入口拒绝加载保护，
独立增量复审通过，R2 已关闭。**开发完成，约定定向代码验收与本地构建入口验证通过**；
完整 canonical、新 CI、原生默认输入及真实默认存储仍未验证，不外推为正式发布验收。

## 目标与当前行为

用户要求去掉截图中的输入门槛，保持能输入 Key。实际安装的 Pi 为 1.11.0，
旧凭据版本名单没有该版本，TEMP fixture 复现 `qualified:false`。

- 删除凭据 SDK 固定版本名单，按安装包公开入口及隔离 worker 的实际契约检查。
- 本地编辑与暂存/保存分离。SDK 不可用时仍能输入、显隐、取消；拉取、测试或
  保存需要 SDK 时就地报错，保留输入供重试。正常输入不发起请求、不创建草稿。
- 桌面主窗身份、直属后端私有握手、正常沙箱、无调试环境、存储 ACL、目标/
  代次绑定、网络授权和写后读回继续保留。浏览器、只读和操作进行中的限制未移除。
- 内置 `modelOverrides` 仍按独立合同限制于 1.5.0/1.6.0/1.8.0。
- 三份现行认证、安全及前端合同已同步。这是供应商专有行为，没有新增全局 UI 规则。

## 定向验证

环境：Windows、Node 24.22.1、锁定 Electron 44.4.3，离线 fixture。
会写盘的验证均位于 owned TEMP；真实 Pi 包仅加载公开 SDK，未写真实凭据。

| 验证 | 实测结果与范围 |
| --- | --- |
| 输入解耦新回归的初始红基线 | 0 passed / 3 failed；修复后纳入下列核心集 |
| 核心：`node --test tests/provider-credential-sdk.cjs tests/provider-credential-opening.cjs tests/provider-overhaul-ui.cjs` | 最终 161/161，0 fail/skip，退出码 0；此前 121/121、134/134、144/144、156/156 为对应中间代码状态记录 |
| 共享认证：`node tests/provider-auth.cjs` | 最终 158/158 检查，退出码 0 |
| `node --test tests/provider-auth-rebuild-integration.cjs` | 配置文件 guard 增量前 33/33 tests、595 assertions，0 fail/skip，退出码 0；该五行增量后未重跑此整套，正常共享认证以当前 158/158 和独立调用链复核 |
| 安装的 Pi 1.11.0：`PI_GUI_TEST_PI_PACKAGE` + `--test-name-pattern "installed Pi public SDK"` | 最终 3/3，合成 Key 在 TEMP 暂存、持久化、清除；撤销后禁止请求；OpenAI 模板专用槽位 |
| 合同/HTTP/P5/后端/存储修复 IPC 五个相邻套件 | 本任务前段 154/154，0 fail/skip；随后解析器增量另以共享认证及上述核心集补测，没有冒充最终完整验证 |
| 生产 preload 与桌面控制器、IPC 后端 fixture | 24 assertions，正常沙箱；不能证明真实 SDK 或默认凭据存储 |
| 生产 renderer/CSS，声明的 API/status doubles | 65 checks / 8 captures；SDK 不可用时编辑、显隐、Tab、错误后保留、取消和回焦 |
| `node tests/app-check.cjs --output-root <独立构建根>` | 最终 27/27，退出码 0；打包后端、资源、fixture Pi RPC、真实 PTY、附件解析 |
| 最终交付目录原始 EXE 启动 | 18 秒存活；1 renderer、1 sandboxed renderer、0 unsafe switches；2/2 smoke checks；自有进程清理 confirmed，residual 0 / unknown 0 |
| `git diff --check` | 通过 |

公开入口首轮回归先实测 0/5，修复后定向 16/16；第二轮新增的三例
先实测 12 passed/3 failed，修复后 15/15。这些 15 例不能覆盖下节的残留问题。
原有六项“版本本身拒绝”断言改为“版本本身不拒绝且不授予内置覆盖”，仍验证
错误 revision、零未授权写入和字节不变；没有跳过安全失败用例。

本轮为 N1/L1 及相邻条件/嵌套数组增加 13 项：28 例修前 23 passed /
5 failed，修后 28/28。每例使用 TEMP 包和新 Node 子进程的公开
`import.meta.resolve` 核对接受/拒绝及所选文件，不执行 fixture SDK、不调用
Node 私有解析实现。非空数组全部未匹配返回 undefined；空数组才返回 null；
数组项选择前分类非法字符串 target，允许继续后项，条件对象中的非法值仍阻断。

随后独立审查发现数字条件范围 R1：增补 5 例后修前 29 passed / 4 failed，
修后 33/33。另有已证实既有的 module-sync 条件与 URL 语义问题 P1/P2，
新增 5 例先 0/5，初次 URL 修复后 37/38（URL 仍未规范化），最终全部
38/38；保留真实路径规范化后的 query/fragment，编码分隔符拒绝，真实文件限定包内。

R2 的原始 5 项回归修前 0 passed / 5 failed，修后 5/5。随后扩展 CLI 分离值、
NODE_OPTIONS 引号及别名等形式，加正常 eval 文本不误判共 12 项；与原 38 项
入口对照合计 50/50，0 fail/skip。使用真实 Node 子进程验证 resolve 返回 null、
凭据与共享认证 SDK 均不可用、零 worker、零 auth 文件写入。
新增 fixture 的第一次运行 10 passed / 3 failed：两项紧连的 `-Creview-deny`
不受本机 Node 支持，另一项以 `-C` 开头的 eval 源码被 CLI 当作缺少 eval 参数。
据公开 CLI 行为更正为分离的 `-C review-deny` 和含 flag 文本的合法源码；
移除一项重复的无效 CLI 场景，保留全部原始 R2 产品断言。此轮失败没有进入产品代码。

用户再次授权后的配置文件增量：初始 6 例实测 1 passed / 5 failed；其中唯一
通过项为不支持的分离式 config-file 参数，Node 未执行探针。给全部 runtime
探针添加固定完成标记后，该项正确失败；没有降低断言。另一项尝试的 default
配置参数下划线拼写也改变了脚本参数解析，已移除这两种无效 fixture，最终保留
显式配置、默认配置、conditions/addons:false 和有效显式下划线拼写共 5 项。
生产 guard 直接拒绝相关启动配置参数，不读取配置内容。5 项与已有 runtime
回归共 17/17 通过，每项确认探针执行、零 worker、零 auth 文件写入；
普通 eval 文本仍不误判。本轮没有更改 renderer、preload 或真实存储实现。

## 独立审查与发现处置

风险等级高：凭据及共享认证加载入口。审查者均独立上下文、只读。

- Parfit 首轮：Blocker 0 / Important 1 / Nit 0 / Pre-existing 1。
  独立核心 106/106、TEMP 故障探针 9/9、输入门控 12/12。
  发现声明 `exports` 却回退非公开 `main`；已删除此回退，保留仅未声明
  `exports` 时的旧包 `main`。旧安全文档冲突也已修正。
- Newton 安全复审：原始非法目标/空数组放行问题已修复。最终仍有下列 N1。
  原 15 场景独立探针 15/15；相邻 4 例中 3/4，失败为 N1。
- Lagrange 功能审查：核心 45/45、桌面与前端 61/61、新入口 15/15、
  恢复探针 3/3、认证 158/158；发现下列 L1。其余输入、显隐、取消、
  错误保留及重试路径未见可证实新缺陷。
- 用户授权继续后的 Ramanujan 功能与 McClintock 安全首轮均独立确认 N1/L1
  已修复，发现相同的 R1：`4294967295` 不是 Node 禁止的数字索引条件，却被
  旧正则拒绝。R1 已修复，覆盖边界两侧及小数数字配置。
  同时实测确认既有 P1：module-sync 未匹配可越过 null 封闭；既有 P2：
  编码字符/fragment/编码分隔符会错选字面文件。两者现已在相同入口内修复。
- 第二轮 Mill 功能复审通过：Blocker 0 / Important 0 / Nit 0 / Pre-existing 0。
  独立 38/38 指定入口、20/20 额外公开解析对照、9/9 共享 OAuth/错误投影、
  4/4 junction/realpath/main 边界；确认 N1/L1/R1/P1/P2 已修复。
- 第二轮 Peirce 安全复审：Blocker 0 / Important 1（R2）/ Nit 0 / Pre-existing 0。
  原 38/38、6/6 契约/存储/脱敏通过；33 个额外解析场景中 31 一致、
  2 不一致，两条实际调用链复现 R2；6/6 秘密注入隔离通过。
  R2 的直接参数分支已修，配置文件分支见下列第三轮结果。
- 第三轮 Russell 有界增量复审不通过：Blocker 0 / Important 1（沿用 R2）/
  Nit 0 / Pre-existing 0。独立选定回归 50/50 通过；独立调用链 6 场景中
  3 符合预期、3 失败：Node 启动配置文件的 conditions/addons 覆盖没有被 guard
  识别，Node 公开解析器报 ERR_PACKAGE_PATH_NOT_EXPORTED，但两个 SDK 均启动
  worker，且 TEMP 合成凭据成功写入。普通凭据与共享 OAuth fixture 往返通过。
  已核对其结构化结果，当轮暂停。用户再次授权后补了启动配置 guard，
  并完成 Confucius 有界增量复审：通过，Blocker 0 / Important 0 / Nit 0 /
  Pre-existing 0，R2 已修复、已验证。复用原独立调用链从 3/6 转为 6/6，
  独立断言 passed 6 / failed 0，runtime 回归 17/17。五个拒绝场景均为
  零 worker、零模块加载、零 auth 文件；普通启动下凭据暂存/保存和共享 OAuth
  列出/登录/回读/退出通过。源码与测试摘要覆盖最终行为，审查期间只有文档变化。

上一轮暂停时：**Blocker 0 / Important 2 / Nit 0**，均为新解析器兼容回归。

| 编号 | 最小入口形状及影响 | 状态 |
| --- | --- | --- |
| N1 | `{".":{"import":[{"browser":"./absent.mjs"}],"default":"./sdk.mjs"}}`。非空数组全部条件未匹配应返回 undefined，旧实现返回 null，阻断合法的外层 default | 已修复，28 项公共解析器对照通过 |
| L1 | `{".":["../invalid.mjs","./sdk.mjs"]}`。Node 跳过非法字符串 target 并选择后项；旧实现在数组外整体拒绝 | 已修复，含非法点段/node_modules/编码点段及嵌套条件回归 |
| R1 | 数字条件名 `4294967295` 被误认成非法索引 | 已修复；按 Node 数字键分类范围检查，33 例中含对应回归 |
| P1 | 当前 runtime 启用 module-sync 时忽略该条件，可越过其显式 null | 已修复；依据 runtime feature 匹配，含允许及封闭两方向回归 |
| P2 | 把 exports URL 当作字面路径，百分号/fragment/编码分隔符会错选文件 | 已修复；按 URL 解析、真实路径限定与规范化后保留 URL 后缀 |
| R2 | Node 的实际解析条件被 CLI、NODE_OPTIONS 或启动配置文件修改时，默认条件解析可能选择实际已关闭的入口 | 已修复、已独立验证：17项runtime回归、独立6/6通过；本地 Key 编辑仍独立可用 |

N1/L1 已修，影响凭据和共享 OAuth SDK 资格；R2 的配置文件分支已补保护。
当前安装的 Pi 1.11.0 在正常启动条件下真实 SDK 三项通过；
不能据此推定任意安装包兼容。上一轮按 REVIEW 第 4 节停止自动循环，
本轮在用户明确授权后继续定向修复与复验，没有将旧审查结论追认为通过。

## 程序与证据

最终本地试用入口（整个目录配套保留；独立增量复审结果见上节）：

- `C:\Users\21022\AppData\Local\Pi-GUI-Key-Input-Ready\Pi GUI.exe`
- 目录：`C:\Users\21022\AppData\Local\Pi-GUI-Key-Input-Ready`
- EXE SHA256：`5d9149de7b415d93e7325a09d1286cbe860563f1091c53964fbf3c6c9fd5e7ce`
- `resources/app/server.cjs` SHA256：`268b1d5dfbbd5f4d57a3ea1a868fc381ad3e944d7f7aafae6a5768e27b15604f`
- `server/provider-auth-sdk.js` SHA256：`a4226c6c214ca87b7dbd479d0cf45c4905db6efac03a28f343fa0be7230bdb4f`

独立构建根：
`C:\Users\21022\AppData\Local\Temp\pi-key-input-ready-1797949687601`。
构建复用本机官方 ZIP，未下载、引入依赖或改全局 npm。

证据均为本机短期路径：

- 最终源码测试与构建日志：`C:\Users\21022\AppData\Local\Temp\pi-key-input-closeout-1797949687601`，含 core/auth/installed-pi/build/app-check/smoke.log 和本轮 driver
- 最终交付 EXE smoke：`C:\Users\21022\AppData\Local\Temp\pi-key-input-ready-smoke-1797949802911\evidence\report.json`
- 最终目录与源码身份：同一 evidence 目录的 `delivery-identity.json`；1086 文件与构建源逐字节摘要一致，记录 backend 及受影响源码 SHA256
- 配置文件 guard 前 Final 候选 smoke：`C:\Users\21022\AppData\Local\Temp\pi-key-input-final-smoke-1797948886858\evidence\report.json`，该旧目录不作为本轮交付入口
- R2 修复前 Fixed 候选 smoke：`C:\Users\21022\AppData\Local\Temp\pi-key-input-fixed-smoke-1797948075035\evidence\report.json`
- 中间 v2 交付 EXE smoke（R1/P1/P2 修复前）：`C:\Users\21022\AppData\Local\Temp\pi-key-input-reviewed-smoke-1797947472775\evidence\report.json`
- 上一轮交付 EXE smoke（修复前）：`C:\Users\21022\AppData\Local\Temp\pi-key-input-final-smoke-1797945280286\evidence\report.json`
- 上一轮 TEMP 原始构建 EXE smoke（修复前）：`C:\Users\21022\AppData\Local\Temp\pi-key-input-final-smoke-1797945197825\evidence\report.json`
- 生产 preload：`C:\Users\21022\AppData\Local\Temp\pi-key-input-desktop-16dd272cc8c748a78c99e838a06f5e94\report.json`
- 渲染报告及八张图：`C:\Users\21022\AppData\Local\Temp\pi-key-input-render-b59090591c554725a553214dd2ae4cfb\after`
- 配置文件增量前共享认证集成：`C:\Users\21022\AppData\Local\Temp\provider-auth-rebuild-integration-results-pqiC8o`
- 第三轮独立结构化调用链事实：`C:\Users\21022\AppData\Local\Temp\pi-r2-review-99840531e9ce43b8ad38ed17f36f2735\verified-effective\independent-results.json`
- 第三轮独立断言：同一审查目录的 `independent-assertions.json`，passed 3 / failed 3。
  审查者的 review-report.md 中文写盘有问号损坏；本记录依其最终消息及上述结构化事实
  摘录结论，没有用损坏文本作为通过证据。
- 最终独立复核：`C:\Users\21022\AppData\Local\Temp\pi-r2-final-independent-25aaf4fadb55453d9351f506c321dc7c`，含 UTF-8 review-report.md、review-summary.json 和原始探针/日志；已核对结构化6/6及17/17。
  审查汇总器曾因 TAP/spec 摘要格式和文档并发变化退出 1，三个产品验证命令均为 0；
  重读原日志及确认源码/测试摘要后汇总完成，没有重跑或删除产品断言。
  审查者开头误做一次只读 ls-remote，偏离本轮子任务不联网要求，之后验证均离线；
  返回同一基线，无远端写入。该执行偏差保留记录，不冒充产品缺陷。

渲染设置外窗 1320×820 与 700×600，报告实际捕获尺寸为 1320×821、700×601，
各含深浅主题。作者已实际查看宽屏暗色编辑与窄屏浅色错误保留截图，未见溢出。

## 环境失败、未验层及回滚

- 仓库默认 Electron 启动两项桌面 runner 曾以 2147483651 退出，未到产品断言；
  已有官方 ZIP 解压的独立 TEMP runtime 运行相同验证成功，无沙箱绕过。
- 仓库内 `dist-app/key-input-fixed` 的两次候选启动同样退出 2147483651；
  与独立源目录 1086 个文件逐字节一致，原因未查明，不能认定为代码回归或环境已修复。
  上一轮相同包在其 TEMP 源目录和 LOCALAPPDATA 交付目录均通过正常沙箱启动；
  本轮最终 Ready 目录已通过正常沙箱启动，测试进程清理 confirmed / residual 0 / unknown 0。
  仓库内这份本任务候选不作为交付入口，用户原 `dist-app/Pi GUI-win32-x64` 未覆盖。
- 首次交互 smoke runner 的 stdin 已关闭，曾额外保留自有程序；已用命令身份与
  birth/hash 绑定清理，confirmed、residual 0、unknown 0，没有按旧 PID 杀用户程序。
- 原生 Computer Use 连续两次报 native pipe unavailable / os error 2。
  因此最终默认桌面内真实键盘输入、真实默认凭据存储、用户账户/模型调用未验。
  渲染 doubles 和 IPC fixture 不替代这些层。最终 smoke `completed:false`，
  只证明两项启动检查，未冒充完整 15 checkpoint 端到端验收。
- 未运行完整 `npm test`、新 CI、其他平台、安装/升级或正式发布。
  构建仍输出已有 Liberation 字体许可未决与 SEA signature injection warning；
  构建成功不代表正式再分发审批。

回滚：关闭本地试用程序，继续使用原
`C:\pi-GUI\dist-app\Pi GUI-win32-x64\Pi GUI.exe`。源码仅定向撤回本任务 diff，
可回退实现提交 `080f60c437a390f5f4649baa57f0a196c8c22527`，并保留本验收记录；
不执行全工作区 reset、不影响其他任务。本记录没有执行源码回滚。
