# Chat Agents 多 Provider 工作台本地验收

2026-12-31，Windows x64，Node 24.22.1。首批切换链路和协作回执已实现，定向验证通过。涉及执行、清理和历史隔离，风险高。用户限定本地提交和报告，未运行全量测试、推送、创建 PR、合并或发布。最后两处修复只有作者回归，未取得最终独立复审通过结论。

## 如何使用

在 Classic 或普通 Runtime 输入区点「Pi → Codex / Pi · 独立对话 → 检测能力」。搜索 Grok，选择 Codex 或 Pi，输入问题并核对外发内容。回执出现后换执行器再发一条，历史保留每条消息的模型、执行器、推理、工具权限和上下文方式。运行中改选只影响下一条。右栏从「委派给 Agent」或「团队审阅」进入。

[T3 Code 调研](research/t3-code-agent-architecture.md)核对了实例、模型选择、线程和 Run、子任务、事件与命令回执。T3 支持有条件的上下文交接，未确认其有任意模型组合或统一团队盲审。本项目按[实施计划](plans/multi-agent-provider-workbench-plan.md)复用 Runtime Registry、Pi RPC 和原有私有账本。服务端按实际探测裁决组合，界面同时列出执行程序与模型服务。Grok 经本机 Magpie 提供，未验证独立 Grok CLI。

| 能力 | 本次边界 |
| --- | --- |
| 独立聊天 | 同一逻辑聊天可切换。连续相同 Codex 配置可续接，换配置后开启新段，切回来也不复用旧段。独立 Pi 每次新建隔离环境。历史不跨段外发。旧版单段记录可读，多段拒绝旧格式续写。 |
| 项目 Pi | 统一选择器展示原模型目录、可确认的推理档位、费率、上下文、工作目录、已加载扩展和分支已用工具。应用后回到原项目输入框再发送，独立草稿不代发。保留原生会话、审批和写权限边界。 |
| 其他执行器 | Claude、Antigravity、Gemini 和 OpenCode 缺少合格交互驱动，显示不可用。WorkBuddy、Raccoon 取决于本机目录。账号、版本、费用和工具没有证据时显示未知。 |
| 委派与团队 | 共用已有派发器和回执投影。独立 Pi 审阅可并行，共用目录的 Codex 顺序运行。支持停止、查账、部分结果、明确未发送角色的重试准备，以及带回忙碌时的重试。未封存不公开首答。停止请求不能证明远端停止计费。 |
| 未开放 | 独立聊天固定隔离、无工具、默认推理。团队按角色限定模型和工具上限。没有自定义任意工具授权、任意执行器与模型组合、跨执行器自动传历史或未证实的费用硬上限。 |

## 基线与改动

分支 `feat/chat-agents` 从 `ffa2073d5dbbaaab56d7f7e3ebe2482d1f5dec25` 开始，与核对时远端 main `c311ce25a7518b5cfd800ce9096a3bfce3e713be` 文件树相同。原线程核对过[基线 PR CI](https://github.com/HYJ1817/pi-gui/actions/runs/52920024321)，事件 `pull_request`，attempt 1，CI gate 成功，仅覆盖原分支基线。

| 本地提交 | 回滚范围 |
| --- | --- |
| `5011d714` | T3 Code 调研和计划 |
| `cfff1897` | 工作台、项目 Pi、团队受理与清理、委派及定向测试接线 |
| `8a1f5104` | 临时 Pi 清理的原会话和运行实例校验、HTTP 和故障测试 |
| `fed97c863f063db7535e3a88f6065ca8f923e759` | 聊天摘要与团队受理回执同步，最终产品代码 |
| `ae11beae9bef8485d7b0062c062344fe717e750e` | 真实模型、视觉与 Electron 验收驱动，未改产品代码 |

主要入口为 `server/agent-platform/{catalog,conversations,segments,pi-chat,host,index,dispatch}.js`、`server/agent-teams/{review,review-controls,index}.js`、`public/{chat-agents,agent-selector,agent-project-pi,agent-conversations,agent-task-receipt,agent-delegations,agent-teams}.js` 和 Classic、Runtime、项目任务接线。未新增依赖、修改上游或更改 Pi 会话 schema。完整清单可用 `git diff --name-status ffa2073d HEAD`，本报告首次提交可用 `git log --diff-filter=A --format=%H -- docs/agent-workbench-acceptance.md` 定位。

## 定向实测

下表均退出 0，Node 各批无失败、取消或跳过。批次有重叠，不累计为全量通过数。长套件以 Node 测试运行器汇总为准。

| 执行范围 | 实测 |
| --- | --- |
| 原线程开发前定向基线 | 104 通过。另有早期驱动与安全 74 通过 |
| `cfff1897` 后端，`node --test --test-concurrency=1` | 12 文件，169 通过。包括分支重启、HTTP、私有存储、进程、委派、团队和 Registry |
| 两处修复后的前端、驱动及故障测试，`node --test --test-concurrency=2` | 22 文件，244 通过。含同项目不同会话、运行代次替换、原会话恢复、清理重试和重放 |
| 最终行为 `node --test --test-concurrency=1 tests/agent-platform-conversations.cjs` | 14 通过。包含真实离线 stdio、中断、清理、恢复和记录替换 |
| Electron 驱动 `node tests/empty-session-electron.cjs --check-safety` | 语法 2/2，隔离设置 15/15 |

在仓库根目录可用 PowerShell 重现上述两批。全部使用临时数据。

```powershell
$backend = 'agent-platform-http agent-platform-conversations agent-platform-branch agent-platform-pi agent-pi-chat agent-workbench agent-teams agent-delegations agent-delegations-http agent-delegations-recovery agent-platform-qualification runtime-external'
$drivers = 'agent-pi-chat agent-workbench agent-workbench-ui agent-project-pi agent-conversations agent-platform-ui agent-teams-ui agent-delegations-ui modules server-security runtime-models runtime-conversation ui3-model agent-magpie-host codex-magpie-relay project-task-model project-task-query ci-test-plan pi-interactive pi-interactive-review codex-interactive codex-interactive-profile'
node --test --test-concurrency=1 @($backend.Split(' ') | ForEach-Object { "tests/$_.cjs" })
node --test --test-concurrency=2 @($drivers.Split(' ') | ForEach-Object { "tests/$_.cjs" })
```

## 真实模型

原线程在 `5011d714` 加当时开发中改动上运行 `node tests/agent-workbench-live.cjs --live-grok`，1 项通过。源码 HTTP 服务、临时项目和合成数字问题，真实本机 Codex 与 Pi，未外发真实项目或会话。仅此专项使用已授权 Grok，复用当次记录，最终提交未重复付费调用。计时包括本地校验与清理。

| 请求 | 路由及结果 | 毫秒 |
| --- | --- | ---: |
| 能力检测 | 两个执行器均有合格 Grok 路由 | 9356 |
| Codex 首发 | `grok/grok-4.7`，完成，核对数字 1 | 24085 |
| 独立 Pi RPC | `magpie/grok/grok-4.7`，完成，核对数字 2 | 13542 |
| 切回 Codex | `grok/grok-4.7`，完成，核对数字 3 | 21315 |
| 读取 | 同一 ID，归属顺序 Codex → Pi → Codex，三个新段 | 747 |
| 重放首条命令 | 只返回第一条回执，实际 `turn` 总数仍为 3 | 1522 |

每轮结束 Registry 活跃数为零。无失败原因。未验证其他真实模型、真实多人盲审、真实工具授权、供应商账单或远端实际算力路由。

## 浏览器与 Electron

[实测摘要与产物哈希](ui/agent-platform/workbench/measurements.json)保留尺寸、主题、语言、字体缩放、计数和包内检查项。Chrome 159.0.8154.113，合成数据，DPR 1。独立聊天与团队均覆盖 1320×820 中文和 700×600 中英文，明暗主题，英文窄窗 120% 字号、减少动效。复用公共 Picker、Flat Row 和 Token，没有新增全局设计规则。

| 命令 | 结果与代表图 |
| --- | --- |
| `node tests/agent-conversations-visual.cjs` | 123 个状态，含工作台 36 个。最大横向溢出 0，裁切 0，抽样文字最低对比度 4.65。核对指针、键盘、回焦、禁用、搜索、空结果、外部点击和弹层边界。[选择器](ui/agent-platform/workbench/1320-zh-CN-dark-workbench-picker.png) · [能力](ui/agent-platform/workbench/1320-zh-CN-light-workbench-capabilities.png) · [外发确认](ui/agent-platform/workbench/700-en-dark-workbench-preview-1.png) · [历史](ui/agent-platform/workbench/700-zh-CN-light-workbench-history.png) |
| `node tests/agent-teams-visual.cjs` | `cfff1897` 的团队组件与本机 HTTP，192 个状态，含连续清理 12 个，最大横向溢出 0。[部分结果](ui/agent-platform/workbench/1320-zh-CN-light-review-result.png) · [首个清理后仍保留第二入口](ui/agent-platform/workbench/700-zh-CN-dark-review-cleanup-1.png) |
| `node tests/agent-delegations-visual.cjs` | 36 个状态，错误 0。[双人委派](ui/agent-platform/workbench/dual.png) |
| `node tests/agent-platform-chat-shell.cjs` | 36 个状态，越界控件 0。真实页面和回环 HTTP，模拟驱动。核对 Classic、Runtime、右栏、A→B→A、菜单命中、分支变动、父历史暂不可读及恢复。[明确未受理](ui/agent-platform/workbench/A-light-review-refused.png) |

离线缓存构建 `node scripts/build-app.mjs --rebuild --output-root <独立临时目录>`，使用本机 Electron 44.4.3 ZIP。产物 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`，应用版本 1.3.0。核对 manifest 指定的 `main.cjs` 和 17 个变动的 `public` 文件与源码字节相同。设置 `EMPTY_SESSION_ELECTRON_DIST` 指向打包目录后执行 `node tests/empty-session-electron.cjs --packaged --workbench`。临时副本通过观察器加载生产主入口，正常沙箱，隔离模拟 Pi，关闭独立外发。[包内目录](ui/agent-platform/workbench/prepare-agent-catalog.png)为 1320×820、截图 1980×1230。启动 18 项、重启 11 项通过，旧历史未变化。包含项目 Pi 回到原编辑器、未发送草稿恢复和模型预览不启动 Pi。未验证安装、签名、升级、单文件 SEA 执行或打包版真实模型。构建仍提示 SEA 注入签名及 PDF 字体许可复核，不能据此分发。

## 故障、复核和回退

- 首轮功能 4 项 Important，故障复核 1 项 Important。第二轮功能 4 项 Important，故障复核 1 项 Blocker、3 项 Important。存在交叉发现。第三轮确认前两轮原场景已修复，包括旧请求越段写入、Codex 忙阻塞 Pi、迟到导航、空线程首次有效消息破坏账本、停止时序与封存失败丢失清理入口。
- 第三轮功能 3 项 Important、1 项 Nit，故障复核 2 项 Important、2 项 Nit 和 1 个既有行为。按用户选择做一次定向复核。两位独立审查者针对 `cfff1897` 确认并发受理、Git 和历史拒绝、连续清理及空段文案的修复。团队停止说明也已更新。功能复核无新增阻断，指出外层摘要仍显示未知。故障复核保留 1 个 Important，未取得租约的 Pi 临时清理可由同工作区其他会话触发。
- 作者在 `8a1f5104` 绑定原会话与运行实例。`tests/agent-pi-chat.cjs` 的草稿和运行中身份用例先失败后通过，`tests/agent-workbench.cjs` 通过 HTTP 确认其他身份仅能查看状态、不能重试，恢复原身份后只清理、不重发。`fed97c86` 修正聊天摘要，`tests/agent-platform-ui.cjs` 先复现误报再通过，未知回复仍禁止重发。两处已修复，未追加独立审查轮次。
- 既有风险在 `server/agent-delegations/index.js` 的普通委派。原生答复已完成、随后释放失败时仍可能只返回清理失败。团队已用 `onCleanup` 同时保留已完成成员与清理入口，普通委派仍沿用旧路径。原始身份永久失效或重启后也可能需要人工核对残留，不能自动接管。
- 开发期并行后端两批分别为 162 通过 1 失败、164 通过 2 失败，涉及 `privacy_unavailable`、分支响应缺少 `scopeKey`、`cleanup_pending`。单独重跑 12 项和 2 项、随后串行 169 项均通过，未确认并行失败根因。早期浏览器出现目标不可点击、文案断言失败、CDP 超时及一次退出超时。新增拒绝场景曾在动画中误填相邻栏，改为等待动画并断言焦点和实际值后复跑通过。打包前两次失败分别因旧夹具假定草稿不落盘、重复新建复用同一草稿。工作台专项改为核对不同 GUI 草稿身份、原生引用为空及重开保稿，使用实际夹具 Node 入口，保留原入口断言。

如需回退，先停止派发并核对未知请求、未释放实例及临时目录。保留私有账本和专用配置备份，设 `PI_GUI_CHAT_AGENTS=0` 后重启，按提交逆序回退。旧版不得继续写多段账本。后续进入合并流程前需覆盖最终行为的独立复核和完整 CI，另行取得操作授权。
