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
| node tests/agent-primary.cjs | 22/22 |
| node tests/primary-agent-chat.cjs | 21/21 |
| node tests/agent-platform-http.cjs | 18/18 |
| node tests/agent-platform-ui.cjs | 20/20 |
| node tests/agent-project-pi.cjs | 52/52 |
| node tests/ui3-model.cjs | 82/82 |
| node tests/agent-workbench.cjs | 33/33 |
| node tests/runtime-conversation.cjs | 536/536 |
| node tests/ordinary-session-runtime.cjs | 51/51 |
| node tests/stop-barrier.cjs | 28/28 |
| node tests/gui-browser-stop.cjs | 16/16 |
| node tests/agent-platform-chat-shell.cjs | Chrome 159，Classic 与 Runtime，主聊天链路通过，errors=[] |
| node tests/agent-collaboration-browser.cjs | Chrome 159，主聊天协作面板、角色、委派、团队和设置链路通过，errors=[] |
| node scripts/run-test-group.mjs --validate | 519 canonical leaves，7 组 |

Chrome 证据在主聊天模型菜单与设置截图（C:/Users/21022/AppData/Local/Temp/pi-platform-shell-Ls69g3/evidence/result.json）和协作面板截图（C:/Users/21022/AppData/Local/Temp/pi-platform-shell-WVxCyj/evidence/result.json）。前者覆盖 1320×820 深浅主题的 Classic/Runtime、原聊天回显、Pi 回切和 760px 设置页，后者覆盖协作面板及窄布局。截图来自 Windows Chrome 159.0.8154.113，使用离线 HTTP fixture，不调用真实模型。

## 复审与失败记录

Mill 和 Ampere 进行了只读独立复审。先前发现的草稿清理、旧 owner、停止命令、恢复、交接回显和清理失败问题已逐项补回归。后续复核需以本次最终 diff 的返回为准。

开发期间浏览器首跑曾因 fixture 历史不完整、主聊天追底和交接轮次错误失败。修正后重跑通过。一次协作浏览器首跑在切换面板时读到尚未就绪的草稿，已增加输入框就绪等待并重跑通过。旧工作台脚本在主聊天迁移过程中出现过一次 CDP 超时和调用数断言偏差，随后更新为主聊天契约并通过相关主聊天专项。失败没有通过删断言或跳过场景处理。

## 未验证范围

没有使用真实账号或付费模型，没有验证其他操作系统、安装包、Electron 打包产物或桌面可执行文件，也没有重建 EXE。Grok Build、Antigravity 和其他路线图未完成项仍未完成。完整分支 CI 尚未覆盖本次未提交 diff，提交推送后才启动精确 SHA CI。没有合并、发版或创建 PR。
