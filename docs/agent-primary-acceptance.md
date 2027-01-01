# 主聊天 Agent 接入验收

日期：2027-01-01。工作树：C:/pi-GUI-chat-agents。当前入口沿用 Classic 和普通 Runtime 的原输入框、项目上下文及消息时间线。本文只记录本批主聊天改动，不把旧独立聊天验收当作当前入口证明。

## 已交付

- 模型菜单直接按 Agent 和模型选择项目 Pi、Codex、隔离 Pi、Claude Code、Gemini CLI 和 OpenCode。选择只改变下一条消息的执行者，保留当前输入草稿，不打开第二个聊天编辑器。
- 外部执行器在发送前展示确认页，使用核实后的文本历史和材料。工具禁用，附件不支持时保留草稿。运行中的请求、迟到回执、未知结果、清理失败和停止均按原命令归属。
- 外部问答投影回原时间线。切回 Pi 时只附加未接收的已完成问答。Pi 原生用户回显仍保留 wire text，页面和复制操作使用精确核实的用户原文。
- 外部选择和问答存放在 agent-primary。项目草稿首发外部 Agent 后不会被空草稿回收。首次 Pi 发送须以实际原生用户记录证明接续。
- 设置里的“智能体提供方”列出项目 Pi、隔离 Pi 和外部 CLI。显示开关只是本机菜单偏好。外部 CLI 启动设置由宿主环境管理，不在页面开放密钥、命令参数或权限编辑。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| node tests/agent-primary.cjs | 27/27 |
| node tests/primary-agent-chat.cjs | 23/23 |
| node tests/agent-platform-http.cjs | 18/18 |
| node tests/agent-platform-ui.cjs | 20/20 |
| node tests/agent-project-pi.cjs | 57/57 |
| node tests/ui3-model.cjs | 82/82 |
| node tests/agent-workbench.cjs | 33/33 |
| node tests/runtime-conversation.cjs | 540/540 |
| node tests/ordinary-session-runtime.cjs | 53/53 |
| node tests/model-fallback.cjs | 100/100 |
| node tests/smoke.cjs | 1385/1385 |
| node tests/modules.cjs | 139/139 |
| node tests/stop-barrier.cjs | 28/28 |
| node tests/gui-browser-stop.cjs | 16/16 |
| node tests/agent-platform-chat-shell.cjs | Chrome 159，Classic 与 Runtime，主聊天链路通过，errors=[] |
| node tests/agent-collaboration-browser.cjs | Chrome 159，主聊天协作面板、角色、委派、团队和设置链路通过，errors=[] |
| node tests/agent-platform-shell.cjs | Chrome 159，旧工作台专项迁移到主聊天的协作面板，四组布局共 28 个检查点，errors=[] |
| node tests/agent-platform-shell.cjs --quote | Chrome 159，包含错误引文保留输入与纠错，30 个检查点，errors=[] |
| node scripts/run-test-group.mjs --validate | 519 canonical leaves，7 组 |

Chrome 证据保存在本机临时目录 `C:/Users/21022/AppData/Local/Temp/`。各目录的 `evidence/result.json` 与截图同放。测试使用 Windows Chrome 159.0.8154.113 和离线 HTTP fixture，不调用真实模型。

- `pi-platform-shell-YG1hvB` 覆盖 1320×820 深浅主题的 Classic 和 Runtime、同一输入框切换、原聊天回显、Pi 回切和 760px 设置页。两次确认后的 CDP 状态查询超时，仅重读状态，没有重发命令。
- `pi-platform-shell-X9zZpm` 覆盖协作面板、角色、邀请、委派、团队和设置。
- `pi-platform-shell-MUO7hg` 覆盖 1320×820 和 700×600、中文和英文、主题切换、授权恢复和撤销。浏览器截图证明这些可见场景，断线、重连和故障恢复另由定向测试证明。
- `pi-platform-shell-dCO1qT` 额外核对团队引文不匹配时保留表单、焦点回到错误字段、服务端成员仍为待提交。

## 复审与失败记录

风险等级为高。Mill 和 Ampere 分别做故障与功能静态审查，测试由开发者运行。复审覆盖首次 Pi 启动或拒绝后的接续、原生工作树发送、草稿预留撤销、停止与重放、清理重试、恢复卡片、选择保存、断线重连、长消息回显和搜索历史归属。保留原生会话身份、分支和命令校验。没有新增通用 UI 规则或依赖。

开发期间浏览器首跑曾因 fixture 历史不完整、主聊天追底和交接轮次错误失败。一次协作浏览器首跑在切换面板时读到尚未就绪的草稿。旧工作台脚本曾因调用数偏差、已移除的聊天页签、焦点变化、重新打开已授权草稿的确认及页面加载超时失败。现按真实委派读取和授权恢复流程断言，检查不存在独立聊天页签，按键前重新明确焦点。对加载超时只重读页面就绪条件。以上三项浏览器专项分别重跑通过。

[90926812 的 CI](https://github.com/HYJ1817/pi-gui/actions/runs/53113538050) 中 runtime 与 ui 失败，其他五组、测试清单和 Electron 构建通过。修正模型菜单回读刷新、无可用模型标签、发送动画时序和旧入口断言。修复期间还出现过 Classic 无分支时附件未发出或来源栏缺失、测试使用未声明的 UUID 函数、遗漏新增交接标记、重复挂载的测试监听器未释放。已分开验证真实关闭事件与丢失事件后的重连快照。没有通过跳过失败用例降低覆盖。

## 未验证范围

没有使用真实账号或付费模型，没有验证其他操作系统、安装包或打包桌面的实际聊天，也没有重建本机 EXE。Grok Build、Antigravity、外部推理档位及可编辑的提供方启动设置未接入。没有执行本机全量 npm test。完整分支 CI 以最终提交对应的 GitHub Actions 记录为准。没有合并、发版或创建 PR。
