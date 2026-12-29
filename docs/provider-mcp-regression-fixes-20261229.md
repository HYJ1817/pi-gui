# 供应商目录、全局 MCP 与会话提示修复

开发完成；本地定向验证与 Chromium 验证通过。独立审查因服务限制未完成。用户已明确授权提交 PR 和合并；精确 PR CI 与实际合并状态另行记录，不授予发布许可。

工作区为 `C:\pi-GUI`，交付分支 `fix/provider-mcp-regressions`，基线 main 为
`0e1d3b14f9d7e5c5afbbf5230ce01d177e7aa649`。初始验证 HEAD
`0f0323c82713513705b88aaebae5627e4982b35d` 与该 main 的文件树一致；最终定向检查覆盖本次文件差异。
初始实现提交为 `588c0a69c191b2b9b034bff3de53e34b7afa1f13`；随后修正共享模块入口，最终提交由 [PR #200](https://github.com/HYJ1817/pi-gui/pull/200) 的最终 head 标识，可用 `git log -1 --format=%H -- docs/provider-mcp-regression-fixes-20261229.md` 定位随报告提交的更正。
源码入口为 `npm run app` 或 `npm start`，未交付重建的可执行产物。最终文件摘要见本机证据目录的 `final-scope.json`。
基线 PR CI [52499766609](https://github.com/HYJ1817/pi-gui/actions/runs/52499766609) 的七组测试、构建及 CI gate 均成功；它不证明本次工作区改动。

| 编号 | 修复行为与边界 |
| --- | --- |
| B-1 | `server/provider-network.js` 将扩展目录元数据与固定模型输出区分：有界扩展校验后丢弃，不再因未知键拒绝整条。支持 Magpie 容量别名及显式 `tool_call`；不按目录路由字段推断能力。凭据/请求头键、嵌套凭据、秘密回显、资源超限及已识别协议元数据的错误形状仍拒绝。边界同步写入 `docs/security.md`。 |
| B-2 / C747-1 | `server/mcp-manager.js` 对明确的用户全局 `save / set-enabled / delete` 使用同一规则，不依赖当前项目。revision 并发检查继续由原生产存储执行；项目动作、测试、诊断和信任动作仍需工作区守卫。没有新增命令启动或权限。 |
| C-1 | 原始读取保留 `apiKey:""`，撤掉仅在内存删空的掩盖。供应商总页、问题服务行、编辑页及新草稿模型目录提示 Pi 会拒绝整份配置；缺失 apiKey 与显式空字符串分别提示。原生配置错误和未选模型的发送错误返回固定恢复提示。用户明确保存问题服务时只修正该服务的空字段；本机免认证沿用现有非秘密注册占位值，不改其他供应商。 |
| B-3 | `public/sessions.js` 仅对非负安全整数显示消息数；缺失、null、负数及小数显示“消息数未知”。原生历史合并提供真实计数后显示该值；确定零条仍显示 0。保留草稿和待落盘会话的原提示。 |

没有引入依赖、修改 Pi、改动会话 schema 或新增全局 UI 规则；复用现有警告样式及 Unknown / Confirmed zero 规范。大型既有模块只改对应局部职责。

本机证据目录：`.shots/provider-mcp-fixes-20261229-c9f186/`。所有配置写入均使用 TEMP fixture，不写真实用户配置、会话或项目。

| 验证命令 | 最终结果与记录 |
| --- | --- |
| `node --test tests/provider-network-policy.cjs` | 45/45；`network-final.log`。23 项综合 Magpie 形状分别验证无 API 参数、Chat Completions、Responses；另测混合恶意条目、扩展节点/深度/长度上限及既有传输防护。模型 ID 和数据为合成 fixture，字段名来自本次报告。 |
| `npm run test:provider-management` | 退出 0；三个 Node test 运行分别为 498 通过 / 6 skip、85/85、87/87；`provider-management.log`。六项 skip 是既有 Windows 原生存储测试：TEMP 祖先存在不可信写入/删除授权，不放宽产品 ACL。 |
| `node --test tests/provider-auth.cjs tests/provider-overhaul-backend.cjs tests/provider-overhaul-ui.cjs` | 最终行内提示修正后退出 0；Node test 89/89，内含认证脚本自计 158/158；`empty-key-final.log`。单项空密钥断言先失败，修正 `apiKeyState('')` 后通过。 |
| `npm run test:mcp` | 退出 0；`mcp-final.log`。管理路由 31 项，scoped runtime 40/40；其余该 alias 既有套件均成功。无项目新增、编辑、两次开关及删除经生产存储落盘；旧 revision、无项目的项目动作及切换后的旧项目请求仍拒绝。 |
| `node tests/sidebar-project-interaction.cjs` | 44/44；`sidebar-final.log`。含 Runtime 未知计数、合并原生历史后 9 条、确定零条及畸形计数。 |
| `node tests/runtime-models.cjs` | 114/114；`runtime-models.log`。 |
| `node tests/model-fallback.cjs` | 100/100；`model-fallback-final.log`。新增两类原生 preflight 的固定诊断，不授予自动重发，不泄露 schema 路径或原始错误。 |
| `node tests/draft-model-options.cjs` | 15/15；`draft-model-options.log`。空密钥问题发生时不进入 SDK 目录读取；修正后恢复读取。 |
| `node tests/modules.cjs` | 共享模块入口修正后 139/139；`modules-final.log`。保留原依赖方向断言，新增检查 `lib/model-config-status.js` 仅转发、共享实现不引入 DOM/IO。空密钥后端单项与草稿目录 15/15 同步复验。 |
| 浏览器专项 | 最终 18 项检查、9 张截图；`render-report-1798545328631.json`、`render-final-short-note.log`、`verify-render.cjs`。包含中英文行内提示。Windows 上正常 Chrome 沙箱，退出 0，无强制终止。 |
| `git diff --check` | 通过。 |

浏览器使用生产源码 UI、供应商 API/事务存储及 MCP 配置写入；启动/RPC/凭据 SDK 和 MCP 列表是明确的离线替身。测试代理只将已确认来自自身源的请求翻译到内部 fixture 源，不改产品 Host/Origin 校验。没有真实账号、真实 Pi、外部模型或付费请求。

实际视口：总页及编辑页为 1320×820 浅色中文、700×820 深色中文、700×820 浅色英文；Runtime hover 为 1298×666 深色；MCP 为 700×820 浅色，均 DPR 1。检查相关界面无横向溢出。只读打开界面后，磁盘空值保持不变；使用真实键盘完成保存及既有继承选择确认后，占位值实际落盘且总页警告消失。无项目的 MCP 开关及删除使用真实指针、确认框和落盘核对。

已审阅并随源码提交的代表截图：[窄窗英文总页](ui/provider-mcp-regression-evidence/providers-700-light-en.png)、[窄窗中文编辑提示](ui/provider-mcp-regression-evidence/edit-700-dark-zh.png)、[无项目停用](ui/provider-mcp-regression-evidence/mcp-no-project-toggle.png)。完整原始截图与量测留在上述本机证据目录；Runtime 原生 title 核对的是 hover 后的真实属性和已渲染行，不声称无头截图捕获了操作系统 tooltip 气泡。

首次失败和修复过程保留：新增回归分别证实旧代码的 0 候选、409、错误 0 计数及空值掩盖；扩展目录接纳后曾暴露已知 endpoint 字段缺少显式失败分支，已补回拒绝且保留原断言。新增 Runtime 夹具曾因未从持久 store 移除而影响后续用例，改用真实 UUID 和 discard 事件收尾。MCP 默认启用在 Pi 配置中用省略字段表达，断言按实际 `enabled !== false` 语义核对。没有减少断言或删除失败场景。浏览器驱动的 Windows URL、入口、确认框和代理 Origin 错误均保留在早期日志，最终专项完整通过。

最终行内提示复核暴露英文长文案在 700px 窄窗横向溢出（`render-final.log` / `render-report-1798545279242.json`）；行内使用简短恢复说明，总页保留完整诊断后，18 项完整复验通过。

首次 PR CI [52515761629](https://github.com/HYJ1817/pi-gui/actions/runs/52515761629) 在 `node tests/modules.cjs` 的依赖方向断言失败（137/138）：三处后端直接引用新增 `public/model-config-status.js`。改用既有 `lib/` 纯转发入口后，原断言通过，并新增纯函数边界断言，合计 139/139；没有扩展放行名单或减少断言。首次失败摘录保留在 `security-ci-first-failure.log`。此更正不改变 UI 与配置行为，原浏览器证据继续对应相同行为；最终 PR CI 状态由 PR 检查记录提供。

`npm test` 已在用户要求“npm test别跑”后立即中断，并核对无遗留测试进程；`canonical.log` 保留中断记录。不作为全量成功证据，未续跑，也未用等价分组穷举替代。

真实 Magpie `http://127.0.0.1:34250/v1/models` 本次只读请求为 `ECONNREFUSED`；其真实 23 项目录重试仍待验证。未重建或运行 Electron/SEA 打包产物，未验证真实 Pi Runtime 恢复。独立审查代理因服务拒绝多代理派生而启动失败（403），功能/安全独立审查均未完成；作者自查及上述故障用例不替代它。

作者自查覆盖完整 diff、相邻调用链、固定输出投影、秘密过滤、只修写当前供应商、MCP revision 与项目守卫，以及消息数未知语义；未发现可证实的阻断问题。该结论不冒充独立功能或安全审查。

回滚方式：本任务以 squash 合并为一个回滚单元，合并后通过新的 PR 执行 `git revert <PR #200 的实际合并提交>`；本次没有配置迁移。CI、独立审查与用户授权分别记录；用户“做完pr，合并”授权提交、推送、PR 和合并当前修复范围，未授权 tag 或发布。独立审查受限和真实环境未验证项保持明示，不将其计为通过。
