# 外部 CLI 接入验收

2027-01-01，Windows x64，Node 24.22.1。工作树 `C:\pi-GUI-chat-agents`，分支 `feat/chat-agents`。开发基线为 `2357bb1c9f134262edf01a9b16da316372c56a06`，远端 main 为 `4bac1b1d6f9dd7cd22cd3cf1269e759f5347a53b`。本报告对应包含本报告的交付提交，行为提交为 `7cd697fb`，夹具修复为 `51e3787d`。提交前测试针对该基线加工作区差异，不称为新 SHA 的 CI。

下文保留旧版验收结果。当前入口已改为原输入框的模型菜单，见[主聊天验收](agent-primary-acceptance.md)。

## 实现与可见入口

Classic 和普通 Runtime 的模型菜单共用独立聊天目录，新增 Claude Code、Gemini CLI、OpenCode 三个生产 CLI 驱动。支持明确确认后发送、文本回复、中止、跨执行器的历史交接、角色邀请和团队只读审阅。配置方法见[连接说明](agent-platform-chat.md#外部-cli-连接)。

每次请求使用独立空工作目录与用户目录，原生成功退出和进程树清理分别结算。清理失败保留答案和原清理句柄，重试不再次派发。密钥只交给选定执行器，不进入目录响应或账本。依赖按宿主注入，跨子系统的执行器枚举放在 `lib/agent-versions.js`，没有新增依赖或放宽模块检查。

模型名单来自宿主配置，显示待首次回复验证。首次成功的独立聊天结算后，同项目、执行器、模型才可委派，资格在重启后清除。三个新增驱动每轮都是新原生上下文，后续轮次使用预览后确认的本地历史交接。未开放它们的原生续接、项目写工具或自动多写入者。Gemini 的 `@` 预处理在问题、材料和交接中均受限制。

本批复用公共模型弹层、设置行、样式与 Token，没有新增跨页面视觉规则，因此未修改全局 UI 规范。

## 定向验证

| 命令或入口 | 本次实测 |
| --- | --- |
| `node tests/agent-interactive-adapter.cjs` | 13/13，包含真实本地 fixture 子进程、生产 Registry 和 HTTP。验证同名跨驱动切换、历史重放、拒绝后归属、首次成功前禁止委派、角色邀请、三种 CLI 同组团队派发与封存、退出及清理故障 |
| `node tests/agent-pi-chat.cjs` | 14/14，原 Pi 一次性聊天、身份、清理和回复保全 |
| `node tests/agent-workbench.cjs` | 33/33，原 Codex/Pi 切换、续接和交接回归 |
| `node tests/agent-platform-qualification.cjs` | 15/15，宿主准入和私有存储 |
| `node tests/agent-workbench-ui.cjs` | 28/28 |
| `node tests/agent-profiles-ui.cjs` | 13/13 |
| `node tests/agent-profiles.cjs` | 7/7 |
| `node tests/agent-conversations.cjs` | 14/14 |
| `node tests/pi-supervisor.cjs` | Windows 真实 RPC 和进程树 30/30 |
| `node tests/modules.cjs` | 139/139，依赖方向与无环检查保留 |
| `node tests/sea-assets.cjs` | 22/22，实际 SEA 资源隔离专项通过，不代表完整应用打包派发已验证 |
| `node tests/agent-conversations-visual.cjs` | Chrome 159.0.8154.113，177 个实际渲染检查点通过，覆盖两主题、中英、宽窄窗、键盘、外发确认、同名搜索、三种新增驱动历史归属，无溢出 |
| `node tests/agent-platform-chat-shell.cjs` | Chrome 同版本，Classic/Runtime 实际壳层 46 个检查点通过，页面错误为空 |

浏览器使用合成数据和离线调用。完整测量与截图保留在本机 TEMP 的 `pi-conversations-browser-9Ivajo/report.json`、其 `evidence/` 目录，以及 `pi-platform-shell-RsVleT/evidence/result.json`。代表图为 `1320-zh-CN-light-workbench-external-history.png`。这些临时证据不是仓库长期资源。

新增默认回归已纳入 `test:agent-platform`，由原 `npm test` 及 CI 分组入口引用。`node scripts/run-test-group.mjs --validate` 通过，清单为 517 个叶子命令、7 组。没有执行本地全量测试或用逐套件穷举替代。

## 本机 CLI 与回环模拟服务

`tests/agent-cli-loopback.cjs` 是显式运行的本机专项，不属于默认套件。运行时使用已有的 Claude Code 2.1.358、Gemini CLI 0.74.1、OpenCode 1.15.11。合成 Key、提示词和 API 响应，仅访问临时回环服务。Claude 使用显式 `PI_GUI_CLAUDE_EXE`，OpenCode 使用显式 `PI_GUI_OPENCODE_PREFIX=C:\OpenCode`。

三种 CLI 均实测一条回环模型请求、空工具列表、合法文本回复、原生成功退出及确认清理。采用生产 profile、Registry 和 Supervisor 装配。测试专用注入只替换临时服务端点，生产配置不开放此注入。

Gemini 实测暴露临时系统配置被安全检查忽略，已改为隔离用户配置。仅信任新建且持续核对身份的空临时工作目录。OpenCode 模拟服务若一次写完全部 SSE 帧，存在原生输出缺少终帧的情况，适配器仍判未知，测试以分帧模拟正常服务；未把缺失结果视为成功。

## 失败与复审处置

首轮功能审查发现配置被当成已验证资格、同名失败尝试覆盖历史来源、Gemini 拒绝被降为未知、legacy Claude 重复展示。首轮故障审查发现成功回复被清理错误覆盖、guardian 退出码误判、Gemini error 帧、启动零发送分类、清理重试和初始化失败清理句柄问题。均已修复并由独立功能及故障审查复核，结论分别为 Blocker 0、Important 0。

首轮新增 HTTP 测试错误读取脱敏的变更响应，已按正式读取接口验证答案及成员状态。浏览器首跑在第三轮交接超时，原因为测试夹具始终声明仅交接一轮，已修复为实际完整轮次，后续 177 点通过。模块检查首跑 138/139，新增跨目录依赖违反约定，已改宿主注入和共享合同，复跑 139/139。没有删除安全断言或跳过失败场景。

独立功能复核为 Mill，故障复核为 Volta。两路均只读源码，测试结果由作者执行，不互相代替。Volta 对依赖注入修复的增量复审通过，Blocker 0、Important 0，核对了生产装配和前端不可伪造注入。

### 完整 CI 首跑与夹具修复

行为提交 `7cd697fb06b4e78dd24339fd64ada3522971a8d0` 的 workflow_dispatch [53095448647](https://github.com/HYJ1817/pi-gui/actions/runs/53095448647) 首次失败：448 个叶子命令通过、4 个失败、65 个未执行、无跳过；打包检查通过，完整 gate 未通过。

四项均已本地复现。`stop-barrier` 和 `gui-browser-stop` 的 VM 装配夹具缺少生产新增的外部驱动依赖及目录读取引用，补齐为空配置和误入即失败的函数。`runtime-finish-ui` 和 `surface-materials` 的成功目录夹具缺少生产控制器已返回的 `catalogValid` 字段，补齐成功状态，保留生产中拒绝未确认目录的保护。后者另增加目录失效后旧选择不得触发回调的断言；没有更改产品代码或删除断言。

修复后的定向结果：`stop-barrier` 28/28、`gui-browser-stop` 16/16、`runtime-finish-ui` 53/53、`surface-materials` 25/25 组及 1732/1732 必需断言通过。材质压力场景仍如实报告 405/1424 低于目标，为已有非阻断测量。最终完整 CI 的提交、run 和结论随交付消息记录，首跑失败不改称通过。

## 交付边界与回退

本批交付源码，入口见连接说明。真实账号登录、付费模型、其他操作系统及打包桌面执行未验证，没有重建桌面可执行产物。Grok Build、Antigravity 等其余驱动和路线图其他未完成项保持未完成。

用户已授权继续修复、提交和推送，未授权合并或发布。回退前停止新派发并核对在途实例，可设置 `PI_GUI_CHAT_AGENTS=0` 重启关闭独立派发，保留已有账本和未决清理记录，再回退本批提交。不得以删除账本解除未知结果。
