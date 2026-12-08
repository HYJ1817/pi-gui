# PR #138：默认 Windows 凭据输入 P0 整改

目标是普通用户在正式 Electron 沙箱中直接录入 Key、在保存前拉取模型并测试，保存和重启后继续使用。保持 Pi 原生 AuthStorage、现有双栏和私有 CredentialSheet；不修改 PR #139 的模型加载、会话初始化及动画。

## 已查明的根因

2026-12-08 只读 ACL 检查确认本机默认 Pi 路径继承了非当前账户的修改和删除权限。其中一个主体为 CodexSandboxUsers（另外两个账户的组），另一个为无法解析的账户 SID；均非当前 token 成员。`authorizeCredentialStorage()` 返回 false，首个拒绝来自 `.pi` 祖先。不是 AppContainer 分类或继承误判。

Pi 1.8.0 仅在新建文件时请求 0600/目录 0700，Windows 不据此建立私有 DACL；其保留既有 ACL。GUI 已有内存草稿、Pi login/logout、受控目录请求、单模型测试和受限输入窗。输入阻塞来自存储资格未满足，不能取消这层检查。

Magpie 固定参考 `ffc2714e45f54068e6846f6d31301c90c313f4f1` 的输入/显隐、空输入保留旧值、未保存参数拉取可供交互参考；其普通页面 HTTP 接收完整 Key 的方式不适用于本项目。

## 实施状态

- [x] 新增继承权限回归，保留真实风险拒绝；仅正确识别适用的显式同 SID DENY，不扩大可信主体。
- [x] 私有 IPC 生成固定路径修复计划；原生确认展示节点、主体及权限变化。普通 renderer 不提供路径、不接收计划详情或凭据。
- [x] 计划绑定身份、DACL、token、期限和一次性 ID；整链原生句柄固定对象。仅添加本节点精确 DENY，不递归、不移除原 Allow、不继承；无法证明安全的主体拒绝自动处理。
- [x] auth.json 保持原位置和 Pi 格式；迁移使用 Pi 的 realpath(auth)+`.lock` 锁，发布前复核锁及源文件身份、stamp；私有暂存目录创建时即带 protected DACL。文件锁不构成任意外部写者的 OS 排斥保证。
- [x] API Key 紧凑入口、短错误、修复动作及折叠详情；保留双栏模型区。修复开始同步取消当前 discovery owner，阻止等草稿的旧请求继续联网；取消及成功后恢复实际 Chromium 焦点。
- [x] 受影响专项、独立功能与安全审查、当前源码正式 Windows 重建和包内容核对。
- [x] 最新正式包、实际默认 Pi 目录、正常沙箱下：进入自定义服务，显示权限错误，打开真实原生范围确认，再取消；草稿及按钮恢复。未确认应用权限变更。
- [ ] 用户确认真实权限变更并完成默认环境输入、保存、重启和对话全链。
- [ ] 最终提交的完整 PR CI。按用户要求不重复本地完整 `npm test`。

## 本轮证据及源码身份

基线为 `779f2760ca94b70b9d9c823ab693818ccad2c379`，业务/定向回归提交 `fc7f4aca`，渲染驱动提交 `dc4ea6101ac67ef08cefa0a60f42e3bf70aa022e`；报告与精选证据交付提交由 `git log -1 --format=%H -- docs/provider-key-p0-remediation.md` 定位。旧基线的 run [47881620107](https://github.com/HYJ1817/pi-gui/actions/runs/47881620107) 8 个 CI jobs 成功、另有 1 个跳过实际审查的 Devin 状态成功，不覆盖本轮源码。

| 证据层 | 实际结果与范围 |
| --- | --- |
| ACL + 原生修复 IPC | `node --test tests/provider-storage-acl.cjs tests/provider-storage-repair-ipc.cjs`：12/12、0 fail、0 skip，29.6 秒；修改仅 TEMP fixture，涵盖继承 Allow、显式/继承/其他 SID DENY、错误 authority、过期/变更计划、目录替换、Pi 锁和私有暂存 |
| 供应商 UI | `node --test tests/provider-overhaul-ui.cjs`：33/33、0 fail、0 skip；6 个待草稿请求回归先 0/6，修复后全部通过；原有断言保留 |
| 相邻 UI/开窗/模型兼容 | `node --test tests/provider-management-ui.cjs tests/provider-management-p5.cjs tests/provider-credential-opening.cjs`：165/165、0 fail、0 skip |
| 早先本轮专项 | 已读取原输出：core 292/292，OAuth/network/closeout 130/130，UI/IPC 188/188。入口有重叠，不与上列累加；165/33 为随后 UI 修复的定向结果 |
| 真实 Chromium 布局 | `node tests/provider-overhaul-electron.cjs --credential-repair`：32 checks、8 captures，宽/窄 × 深/浅、修复/就绪、取消和成功回焦。生产 renderer/CSS，API 和原生确认使用 doubles；不证明真实凭据链。详见 [本轮布局记录](ui/evidence/provider-management-overhaul/p0-layout-report.json) |
| 渲染失败历史 | 共享 Electron 路径在启动前退出 `0x80000003`；离线复制同版本、同 SHA-256 的运行时后仍保持正常 sandbox。首次真实 Chromium 捕获取消回焦失败，修复后 32 checks 通过。没有 `--no-sandbox` 回退 |
| 正式构建 | `npm run build:app -- --rebuild` exit 0；焦点修复后再次重建。9/9 源码/包内摘要一致，包含前端、preload/main/私桥及 backend bundle，见 [包身份](ui/evidence/provider-management-overhaul/p0-package-identity.json) |
| 打包后端 | `node tests/app-check.cjs`：27/27；之后只改 renderer 焦点并重新打包，后端摘要仍一致 |
| 凭据桌面旧专项 | module phase 43 assertions；真实 Electron phase 未完成，不能写成通过。已移除无沙箱失败回退 |
| 默认路径只读 | 当前资格 false、可生成 3 节点计划。没有通过工具读取真实 auth 内容、没有复制真实凭据、没有修改用户 ACL |
| 默认路径正式包操作 | 真实自定义服务表单显示短权限错误与修复按钮，真实原生弹窗列出与只读计划相同范围；点击取消后恢复表单。实际 renderer 带 `--enable-sandbox`，主/renderer 均无 no-sandbox、远程调试或 Web Security 降级开关。旧安装实例及其运行会话保留 |
| 独立审查 | 功能审查发现 1 项 Important（等草稿的旧发现/测试继续请求），已修复并增量复核；安全审查无确认 Blocker/Important。最终未解决 Blocker 0 / Important 0，但交付验收仍不通过 |

正式产物位于工作树 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`，exe 为 246324736 bytes，整包 393309493 bytes（约 375.1 MiB）。后端 SHA-256 `dd272170454b5af2ea832febea3c0de329ece538eb59f4f4de3381369293eced`。仅 exe 的摘要不能证明前端相同，必须同时核对包身份记录。后续在 `20271aed` 只读增量复核中，9/9 源文件、包文件和记录摘要一致；该复核没有启动应用，不增加实操验收结论。

本轮没有输入新真实 Key，不能声称已完成默认目录 Key 泄漏扫描。变更源码、文档与结构记录 28 文件做有限的已知秘密前缀扫描，0 命中，未读取用户凭据文件；它不证明任意格式密钥不存在。已知测试哨兵、HTTP/DOM/固定错误隔离依旧由专项覆盖；历史 r9 扫描属于旧组合包的隔离证据。未扫描或输出用户真实凭据。

## 14 项兼容性验收

“定向回归”不等同当前正式包、普通用户默认目录和真实模型的完整验收。

| 用户场景 | 当前证据及尚缺内容 |
| --- | --- |
| 1 新增自定义 OpenAI 兼容供应商 | 正式包默认路径实际进入配置，尚未保存 |
| 2 直接输入 API Key | 私有入口/UI/IPC 回归；默认目录仍因风险阻止输入，待确认修复后实测 |
| 3 保存前拉取模型，无额外授权窗 | 既有直接 confirm 请求回归；默认路径有效 Key 真实请求未运行 |
| 4 连接及单模型推理 | 受控协议/状态回归；当前默认路径真实供应商未运行 |
| 5 选择模型并保存服务 | UI/提交回归；当前默认路径正式包未运行 |
| 6 新会话使用所选模型 | 历史 r9 受控证明；本轮默认路径未运行 |
| 7 完整退出/重启保留 | 原生存储/锁专项、历史 r9；本轮默认路径未运行 |
| 8 更换、清除、取消输入 | 状态/私桥回归；真实目录本轮仅取消权限修复已操作，新 Key 链未运行 |
| 9 编辑保持已有凭据 | 原源/槽位保持回归；未操作用户已有 Key |
| 10 无 Key 本地服务 | 取消恢复 none、占位注册及本地授权回归；当前正式包真实本地模型未运行 |
| 11 OAuth/订阅 | 本轮离线兼容 130/130 覆盖对应子集；真实第三方登录未运行 |
| 12 多会话中修改供应商 | 现有 owner/sync 回归，代码未改多会话 owner；真实忙碌会话未修改 |
| 13 默认 Windows 目录/继承 | 真实默认目录只读调查 + 正式包原生范围确认/取消 + TEMP 继承回归；实际修复待确认 |
| 14 安全、错误和泄漏 | 12/12 ACL/IPC、独立安全审查及相邻回归；真实 Key/默认目录最终泄漏扫描未运行 |

## 待确认的实际范围

当前计划涉及 profile 根、`.pi`、`.pi/agent` 三个目录节点。前两者仅限制已发现外部主体的删除节点/删除直接子项权限，agent 另限制写入/创建相关权限。两个主体为 CodexSandboxUsers 与一个无法解析的 SID，实际完整 SID 只在本机原生确认中展示，不进入普通 renderer。只加本节点的明确 DENY，不递归、不传播、不移除原 Allow、不迁移会话或引入另一凭据库；auth.json 后续经 Pi 锁保留字节并加固私有文件身份。用户尚未确认，因此本轮没有实施这些更改。

## 回滚与交付状态

代码以 P0 业务/回归提交和文档/证据提交拆分；`git revert <P0业务提交>` 可撤销新增入口、计划与修复实现，再 `npm run build:app -- --rebuild` 恢复对应产物。回滚源码不自动放宽 ACL、不恢复清除或更换过的 Key。当前真实 ACL 未改，无权限回滚操作；以后若已确认修复，需按当次计划精确复核新增的 node-local DENY 后另行授权移除，不能整树重置或恢复旧宽权限。数据保持 Pi 原生格式，旧会话不搬动。

状态：P0 修复实现和定向审查已具备证据；默认目录最终目标**尚未达成，验收不通过**。完整 CI 待最终 head；不合并、不发版。下一步只在明确确认实际目录权限影响后应用修复，再由用户在私有输入窗录入可用测试 Key（不发送到聊天），完成真实链路及泄漏扫描。

## 必须保留的风险边界

Windows ACL 更改约束后续访问，不撤销别的进程已持有的历史句柄。已有泄漏不能靠 ACL 收紧逆转。调查不读取真实 auth 内容；产品正常保存/迁移中的私有原生读取与工具输出凭据是不同边界，验收报告须准确说明。

本文件是整改计划和根因记录，当前不构成功能、默认环境或最终交付通过的声明。

## CI 首次失败与后续复核

`20271aed1bd27e05c2163ff912bd65b4b7927527` 的 [run 47975611857](https://github.com/HYJ1817/pi-gui/actions/runs/47975611857) 首次运行实际检出合成 merge `c22e3290bbe9663759665ac08fe1bfc61baeae67`。计划校验、UI、security、native 和 Electron build 已成功，但 core、faults 失败，不能作为完整 canonical 证明。

- faults 的首个 Runtime 在测试的 25 秒截止时间内未完成 ready 和原生会话身份绑定，fixture 启动标记尚未落盘；后续 `stale_runtime`、`capture_unavailable` 和 undefined 为连锁结果。测试未保留可定位启动阶段的日志，具体原因未确定，不能称为已证实的基础设施波动。本地同 Node v24.22.1 复核 `node tests/html-artifact-process.cjs` 为 9/9、0 fail、0 skip，10831.55 ms。本轮相关 Runtime、guardian、fixture 及扩展没有 diff；已发起一次相同 SHA 的 faults 重跑，结果待记录。
- core 已完成 216 个叶命令，新增 ACL 套件在准备 fixture 时失败：Windows PowerShell 无法加载 `Set-Acl` 所属模块，尚未进入该用例的 ACL 断言。失败命令为 `node --test tests/provider-credential-opening.cjs tests/provider-storage-repair-ipc.cjs tests/provider-storage-acl.cjs`，其后的 137 个叶命令未执行。

core 根因已在本机复现：继承的 `PSModulePath` 优先匹配 PowerShell Core 的 `Microsoft.PowerShell.Security`，Windows PowerShell 无法加载该版本。夹具的 `Get-Acl` 非终止错误还可能产生空结构，不能作为可靠的 ACL 读取证据。测试基建修复提交 `a75df419f7f69cc7a9549ce6d7eeb2707b55daf0` 将夹具准备/读取改为与产品及既有 `add()` 相同的 .NET 接口，并令 PowerShell 脚本错误立即终止；没有修改产品策略。原有 7 项 ACL 用例保留，新增第 8 项 Core-only 模块路径回归。新增回归配旧 helper 为 0/1、exit 1，修复后为 1/1、exit 0。主控对最终稿复跑上列完整组合：**22/22、0 fail、0 skip、exit 0，29425.3051 ms**。未运行本地完整 `npm test`；新提交的完整 canonical 仍待 PR CI，不将本地组合结果写成完整通过。

此次只改测试和验收记录，产品源码及构建输入未变，继续复用上述已核对的正式包；没有因测试基建修复重复构建。当前包仍在真实默认环境显示修复提示。只读进程核对发现该包 5 个进程、1 个 renderer，renderer 带 `--enable-sandbox`，全部 5 个进程的安全降级/远程调试开关计数为 0。只读计划复核仍为 profile 根、`.pi`、`.pi/agent` 三节点，各有 2 个外部主体；探针禁止凭据文件打开/读取及写入，仅检查文件元数据和目录 ACL，`applied:false`。实际权限变更、Key 输入和默认环境全链仍待用户范围确认。

独立只读保护范围复核：`779f2760 → 20271aed` 的变更与 PR #139 文件集合交叉仅 `docs/architecture.md`、`docs/ui/design-system.md`、`package.json`、`server.js`，分别为凭据文档、测试链追加及两个修复回调；16 个显式核对的模型、思考及 Runtime 核心文件无 diff。此项仅证明变更范围，不代替当前 CI 或真实模型兼容验收。
