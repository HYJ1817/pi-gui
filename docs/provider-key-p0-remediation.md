# PR #138：API Key 输入与默认 Windows 凭据权限 P0 整改记录

更新日期：2026-12-08
当前分支：`feat/provider-management-overhaul`
当前工作树：`C:\Users\21022\.codex\worktrees\provider-management-overhaul\pi-GUI`
目标 PR：https://github.com/HYJ1817/pi-gui/pull/138

## 当前结论

P0 代码修复、专项回归、独立功能复审、独立安全复审和正式 Windows 构建已经完成。默认 Windows 目录的最终真实 Key 输入、保存、重启和对话链仍交给用户在最新产物上手工确认；在该确认完成前，本记录不宣称最终验收通过。

最新产物：

`C:\Users\21022\.codex\worktrees\provider-management-overhaul\pi-GUI\dist-app\Pi GUI-win32-x64\Pi GUI.exe`

本次重建产物：EXE 246,324,736 bytes，SHA-256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`；整包约 375.1 MiB。`node tests/app-check.cjs` 为 **27/27**。构建没有使用 `--no-sandbox`，也没有写入用户 Pi 目录。

## 根因

本机普通用户的默认 Pi 路径存在继承的外部账户修改/删除权限，首个危险节点在 `.pi` 祖先目录。Pi 1.8.0 新建文件时请求的 Unix 风格权限不会在 Windows 上自动产生等价的私有 DACL；Pi 会保留既有 Windows ACL。因此资格检查拒绝把完整 Key 送入原生暂存，而不是输入控件本身失效，也不是把 AppContainer 误判成外部账户。

应用内修复只允许精确的已确认节点和主体，计划绑定身份、DACL、token、期限和一次性 ID；不递归修改用户目录、不删除原 Allow、不迁移会话、不建第二套密钥库。此前本机只读探测生成过三节点计划（profile 根、`.pi`、`.pi\agent`），本轮没有应用任何 ACL 变更。

## 实现

- 供应商表单现在直接包含 API Key 输入框、显隐、取消输入、清除和放弃暂存动作；环境变量仍在高级设置。
- 拉取模型、测试连接、单模型测试和保存会先即时暂存非空输入，之后复用 Pi 原生凭据槽和现有提交链。
- 编辑已有服务时输入为空表示保留原凭据；不会把旧 Key 回填到表单。
- 暂存期间锁住输入、显隐和取消按钮，避免在途新值被用户取消后仍被后续 `apply-staged` 保存；关闭和目标切换仍通过 epoch 撤销迟到结果。
- HTTP `/credential-stage` 只在应用认证、桌面握手、正常沙箱、Pi SDK 和原生存储资格均成立时工作；请求 ID 使用进程内 HMAC 指纹和内存回执，Key 不写入 draft、snapshot、SSE、日志、收据或 journal。
- 同 authority 或无法验证的损坏/超限 operations journal 保留 `config_invalid`/`config_recovery_required` 屏障；只有完整、可验证、无 unresolved 操作的 foreign authority journal 才能在持锁写路径中按 stamp 原子隔离。
- 保留 Pi 原生 OAuth、订阅登录、多会话、思考等级、思考动画、模型加载与 PR #139 的新会话初始化行为。

用户已明确允许普通表单 renderer 持有当前新输入，因此文档不再声称“完整 Key 不进入普通 renderer”。同源 XSS 风险、HTTP staging 边界和原生资格限制仍记录在 [security.md](security.md) 与 [provider-auth.md](provider-auth.md)。

## 验证证据

| 层级 | 实测结果 |
|---|---:|
| 内联管理 UI、合同、HTTP、P5、overhaul UI | **259/259**，0 fail，0 skip |
| 网络策略、系统代理、ACL/修复 IPC | **70/70**，0 fail，0 skip |
| OAuth、同步和相关兼容专项 | **165/165**，0 fail，0 skip |
| operations journal 修复专项 | **7/7**，0 fail，0 skip |
| 正式打包检查 | **27/27** |
| Electron 内联渲染布局 | **72 checks / 8 captures**，正常 sandbox；API/native confirmation 使用 doubles |

代表截图和报告：

- [内联布局报告](ui/evidence/provider-management-overhaul/p0-inline-layout-report.json)
- [最新包身份](ui/evidence/provider-management-overhaul/p0-inline-package-identity.json)
- [窄窗口浅色截图](ui/evidence/provider-management-overhaul/inline-key-narrow-light-ready.png)

Electron 布局证据证明生产 renderer/CSS、双栏模型布局、内联输入几何、显隐/取消和响应式状态；它不证明默认用户目录、真实 DeepSeek 请求或手工键盘输入。

本机 `provider-config-store.cjs` 全文件为 **24 pass / 3 fail / 0 skip（94.25 秒）**，其中 3 个环境相关失败；把工作树临时目录套件切换回 `git show HEAD:server/provider-config-store.js` 后仍得到相同 `ancestor-danger/config_unsafe`，所以没有为通过本机 ACL 而放宽生产资格。新增 operations journal 回归 7/7 已独立通过。

## 用户手工验收

请直接运行上面的 `Pi GUI.exe`，保持正常生产沙箱，不添加启动参数。建议按以下顺序：

1. 添加自定义 OpenAI 兼容供应商，填写 Base URL 和模型 API 类型。
2. 在同一表单的 API Key 输入框直接输入 Key；用眼睛按钮确认显隐，再取消输入确认不会保存。
3. 在保存前点“拉取模型”和“测试连接”；确认没有额外凭据粘贴窗。
4. 选择一个模型，保存服务；新建会话并发送一次短请求。
5. 完整退出并重新打开，确认供应商、模型和凭据仍可用。
6. 编辑服务，空输入保存应保留已有凭据；输入新 Key 后保存应更换；清除需要明确确认。
7. 测试无 Key 的本地回环服务、已有 OAuth/订阅登录和多会话运行中修改供应商。
8. 若页面显示“凭据存储权限需要修复”，只点击应用内修复入口；先查看影响范围。确认前不要让应用修改 ACL。该修复只针对页面列出的节点，不递归整个用户目录。

如果你确认修复范围后完成了真实 DeepSeek 链路，请把以下结果回传：输入、保存前拉取、连接测试、单模型推理、保存、重启、新会话、更换、清除、取消各自是否通过，以及权限修复前后页面提示。不要把完整 Key 粘贴到聊天或日志。

## 历史证据与本次限制

此前旧独立输入窗阶段的交接报告记录过真实 DeepSeek 模型目录、连接、单模型推理和重启后对话；这些记录对应旧交互，不能当作最新内联版本通过。新观察实例曾返回 `sandbox=true`、`contextIsolation=true`、`nodeIntegration=false`、`unsafeFlags=[]`，但随后自动化控制超时且未取得表单操作结果；实例已经退出，本次没有由观察入口输入真实 Key。用户随后选择在重建产物上亲自验收。

基线 `41e298ece781ade920a44c56827c79fca1e49aa6` 的 CI run `47983029991` 已核实八项检查成功；它不覆盖本次修改。历史 run `47975611857` 的 faults 首个 Runtime 未 ready 及 core PowerShell 模块冲突失败不追认成通过；后一问题已由既有测试基建提交处理。本次不改这些 Runtime 路径。

## 未完成项

- 尚未由本机 Computer Use 完成手工窗口操作：native pipe 当前返回 `os error 2`。
- 尚未在默认 `.pi\agent` 上写入真实 Key，也未读取或输出现有 `auth.json` 内容。
- 尚未应用用户确认的 ACL 修复；因此默认目录最终资格仍可能显示阻塞。
- 未运行本地完整 `npm test`，按本轮要求交由当前 PR 的完整 CI；PR #138 仍保持 open，不合并、不发版。

## 回滚

业务、测试和文档按提交边界拆分后可分别回退；回退源码后需重新运行 `npm run build:app -- --rebuild`。未应用 ACL，因此没有用户权限回滚动作。Pi 原生 `auth.json`、会话和已有服务未被本轮脚本迁移或覆盖。
