# 角色、邀请和团队任务本地验收

2027-01-01，Windows x64，Node 24.22.1，Chrome 159.0.8154.113，Electron 44.4.3。工作树 `C:\pi-GUI-chat-agents`，分支 `feat/chat-agents`。本次从 `8f3e07dadd5cb4b0a3edc3512d296c6e83fe24df` 继续。只读核对远端功能分支仍在该提交，main 为 `4bac1b1d6f9dd7cd22cd3cf1269e759f5347a53b`。推送与合并均未执行。

**结论**　已验证项目角色、邀请和用户配置的只读团队任务。P4–P8 仍有未开放能力，不能按全部验收或可发布处理。入口和使用条件见[聊天协作](chat-agents.md)及[团队任务](agent-platform-teams.md)。详细目标见[路线图](plans/chat-agents-roadmap.md)。

## 范围和提交

| 阶段 | 本地可核对的行为 | 边界 |
| --- | --- | --- |
| P4 | 在设置或聊天右栏创建、修改和删除带版本的角色。配置可从当前输入生成草稿。过期版本、重名、引用成环、敏感输入、失效配置受校验 | 角色供已授权的隔离 Pi 和 Codex 只读委派使用。项目权限偏好不授予能力。尚未接入角色主聊。工具、技能、扩展、MCP、可委派对象及硬性预算仅保存配置，无法兑现时禁止执行 |
| P5 | 已有父会话的 Runtime 输入框支持文件、在场成员与角色。右栏核对人员、任务、材料，显式确认后派发。可停止指定成员或整批、追问可续成员、手动带回 | 同一 Codex 租约串行，Pi 可并行。Classic 不能用此入口委派。原生子代理仍用现有入口，尚无成员讨论或统一的侧聊导航 |
| P6 | 团队预设支持任务依赖、相对目录、验收条件和限次。独立意见封存后逐项验收、退回、采纳。返工保留前一尝试和证据 | 共享同一份受控材料，目录作为约束。独立 Git 预览仍走既有服务。未将分区开发、独立竞选或写回接入调度 |
| P7 | 按指定任务图派发，保留唯一负责人、代次和命令回执。可暂停、转交、停止、恢复核对和汇总。重试与续派重新确认 | 任务由用户拆解。没有模型自主规划、持续后台唤醒或无人值守重试。未知结果和未确认清理阻止继续派工，没有承诺费用硬上限 |
| P8 | 在宿主授予资格的离线场景验证显式绑定、解绑、分支隔离、重启与预设冻结。改名、删除、资格失效后旧快照仍可读 | 生产宿主不授予 `canBindTeams`。按前置验收顺序，`@团队`、默认团队新会话和负责人统一回复仍未开放 |

本批沿用[已有 T3 调研](research/t3-code-agent-architecture.md)和[工作台规划](plans/multi-agent-provider-workbench-plan.md)。T3 分开表示实例、模型和每次运行的选择，命令有独立回执。本项目保留 Pi RPC、Runtime Registry、原生会话和私有分支账本。此前 P2 跨来源统一时间线、P3 项目上下文与目标窗口预算尚未完成。项目 Pi 及 Claude Code、Grok Build、Antigravity、OpenCode、Gemini 未取得本批角色委派执行资格。没有新增依赖或修改上游 Pi 和会话格式。

| 提交 | 主要改动 |
| --- | --- |
| `23a635cd72d1edd02e0e2afd8194c73f21cc999c` | [角色服务](../server/agent-platform/profiles.js)、平台路由、委派契约与账本、角色和恢复测试 |
| `4bde4f8d7532c301257149628a5ada8846b0e3e6` | [调度器](../server/agent-teams/coordinator.js)、流程校验、停止控制、[绑定](../server/agent-teams/bindings.js)、存储与故障回归 |
| `d3dfaeea2a49ac6f2f0f7270676feb5b14969a52` | [角色编辑器](../public/agent-profiles.js)、[输入框绑定](../public/ui/agent-mentions.js)、[聊天入口](../public/chat-agents.js)、[团队操作](../public/agent-team-workflow.js)、界面回归和默认测试链 |
| `784e16e92ae279c477838f9e438df6ffcbfe0efa` | 两个 Chrome 专项和打包后渲染文件核对 |

测试基于上述内容提交前的工作树，提交后再核对变更。报告提交以 `git log -1 --format=%H -- docs/agent-collaboration-acceptance.md` 定位。对照起点可用 `git diff --name-status 8f3e07da..784e16e9` 查看全部实现及测试文件。

## 本地验证

所有写入使用临时项目、隔离配置和合成材料。各批范围重叠，分母独立。以下命令退出码均为 0。Node 测试运行器的数量包含部分自带断言汇总的脚本，不把脚本内部断言再计入总数。

| 范围 | 结果 | 本机日志 |
| --- | --- | --- |
| 委派恢复、角色、界面、模块和测试计划 | 180/180，包含修复后的 v3、v4 账本反例。随后补了界面回归 | [postUI](C:/Users/21022/AppData/Local/Temp/pi-chat-roles-postUI.log) |
| 团队、协调器、平台 HTTP、资格、分支、工作台和原生子会话 | 162/162 | [postBack](C:/Users/21022/AppData/Local/Temp/pi-chat-roles-postBack.log) |
| 最终前端、模块、导航、输入与测试计划 | 146/146，含平台 UI 20/20 | [uiStable](C:/Users/21022/AppData/Local/Temp/pi-chat-roles-uiStable.log) |
| `node tests/native-subagent-worktrees.cjs` | 68/68，真实 Git 临时仓库 | [工作树](C:/Users/21022/AppData/Local/Temp/pi-chat-roles-gitStandalone.log) |
| `node tests/agent-integration.cjs` | 8/8，含同一行冲突、试合、重启及基线变化 | [集成](C:/Users/21022/AppData/Local/Temp/pi-chat-roles-integrationSolo.log) |
| 语法与差异 | 38 个修改或新增的 JavaScript 文件通过 `node --check`，`git diff --check` 通过 | 提交前工作树 |

```powershell
node --test tests/agent-delegations-recovery.cjs tests/agent-delegations.cjs tests/agent-profiles.cjs tests/agent-platform-ui.cjs tests/agent-delegations-ui.cjs tests/agent-teams-ui.cjs tests/agent-profiles-ui.cjs tests/ci-test-plan.cjs tests/modules.cjs tests/ui3-inline-commands.cjs tests/ui-ia.cjs
node --test tests/agent-teams-coordinator.cjs tests/agent-teams.cjs tests/agent-platform-http.cjs tests/agent-platform-qualification.cjs tests/agent-workbench.cjs tests/agent-platform-branch.cjs tests/native-subagent-conversation.cjs tests/native-subagent-conversation-ui.cjs
node --test tests/agent-platform-ui.cjs tests/agent-profiles-ui.cjs tests/agent-teams-ui.cjs tests/agent-delegations-ui.cjs tests/ui3-inline-commands.cjs tests/agent-workbench-ui.cjs tests/modules.cjs tests/ci-test-plan.cjs tests/ui-ia.cjs
```

### 实际渲染

- `node tests/agent-platform-chat-shell.cjs` 使用本地 HTTP 服务、实际前端与离线传输。Classic、Runtime 深浅主题共 46 个布局状态，20 次检测、3 个完成的模拟对话回合。溢出和越界最大值均为 0，无页面异常，无读取超时。[报告](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-enFdlZ/evidence/result.json) · [窄窗角色候选](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-enFdlZ/evidence/A-light-mention.png) · [已保存角色](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-enFdlZ/evidence/A-light-role-saved.png) · [设置页](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-enFdlZ/evidence/A-settings-role.png)
- `node tests/agent-collaboration-browser.cjs` 实际点击角色创建、选择、右栏确认、收到意见、设置页生成草稿、保存团队、发起审阅、定位引文、验收和采纳。6 个布局状态，溢出和越界最大值均为 0。模拟驱动精确收到一次邀请和一次团队审阅。未调用父会话发送。一次读取工作流结果的 CDP 超时在原 90 秒期限内重读成功，未重放点击或派发。[报告](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-3e0GzN/evidence/result.json) · [确认邀请](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-3e0GzN/evidence/confirm-invite.png) · [已回复](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-3e0GzN/evidence/completed-invite.png) · [团队配置](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-3e0GzN/evidence/A-settings-workflow.png) · [待验收](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-3e0GzN/evidence/task-acceptance.png) · [已采纳](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-3e0GzN/evidence/task-adopted.png)
- 产品界面使用已有设置行、Picker、折叠控件、右栏和主题变量。本批没有新增跨页面通用设计规则。证据在本机临时目录，系统清理后需按上述命令重建。

### 桌面版

使用本机 Electron 44.4.3 缓存，执行 `node scripts/build-app.mjs --rebuild --output-root "$d"`，其中 `$d` 为 `$env:TEMP\pi-chat-final-0101-e41692\v10`。将 `EMPTY_SESSION_ELECTRON_DIST` 指向[产物目录](C:/Users/21022/AppData/Local/Temp/pi-chat-final-0101-e41692/v10/dist-app/Pi%20GUI-win32-x64)后运行 `node tests/empty-session-electron.cjs --packaged --workbench`。[Pi GUI.exe](C:/Users/21022/AppData/Local/Temp/pi-chat-final-0101-e41692/v10/dist-app/Pi%20GUI-win32-x64/Pi%20GUI.exe) 版本 1.3.0，234.9 MB，目录共 378.2 MB。

同一打包产物在隔离副本下使用正常沙箱、离线 Pi 和测试观察入口。启动 18/18，重启 11/11，两阶段进程清理均确认，残留和未知数量均为 0。主入口与所列渲染文件哈希匹配，源码和种子历史未变。该专项禁用真实派发，新增的团队交互由以上 Chrome 专项验证。[桌面报告](C:/Users/21022/AppData/Local/Temp/pi-empty-session-tIiF5X/evidence/summary.json) · [目录截图](C:/Users/21022/AppData/Local/Temp/pi-empty-session-tIiF5X/evidence/prepare-agent-catalog.png)

- EXE SHA-256 为 `3b38684392af43bcd14742a327e98de23dbba6a2846c1657196d1a506ff24a5c`。
- 打包服务 SHA-256 为 `bcdf9ccf4d5d71c8a3124fc036d4679ea401ca5911f9aa5155f6e6ac39b6aabc`。已核对角色、邀请、转交、解绑和单人成员控制代码进入服务包。
- 构建提示 SEA 签名疑似损坏，PDF.js Liberation 字体来源对应关系仍需核对。未验证安装、升级、正式签名或 SEA 单文件运行。该产物仅用于本地验收。

## 故障、复审和未验证项

1. 早期联调遇到模块依赖方向、团队模块尚未就位和检测委派能力时误拦截已有许可。修正导入与判断条件后复跑，未放宽断言。首次合跑有 158/161 通过。旧账本仅改版本号即可伪装为 v3，现由 `server/agent-delegations/ledger.js:43` 同时校验标志和实际结构。两个 Git 套件曾返回 `git_failed`，保持原超时与断言分别重跑通过，未确认第一次失败的唯一原因。
2. 早期 Chrome 启动等待、折叠动画期间点击及 CDP 等待曾超时。用独立本地存储和折叠稳定状态同步，允许在原期限内重读无副作用的 DOM 条件。两套完整场景均已重跑。桌面首次执行在重启阶段因 `process_identity_unknown` 中断，[原始汇总](C:/Users/21022/AppData/Local/Temp/pi-empty-session-SPzxKM/evidence/summary.json) 为 18 通过、1 失败。未改进程校验，同一 EXE 单独重跑通过。
3. 故障审查发现停止已落盘但回执丢失后原任务未取消，以及已保存答案在释放中停止后永久显示待清理。已在 `server/agent-teams/review-controls.js:42` 和 `coordinator.js:275` 按原控制器、代次和命令核验停止与清理。两种停止入口均有故障用例。Goodall 的独立审查中途被平台中断，未取得最终独立故障审查结论。Laplace 实现团队后端并完成原团队 46/46、协调器 30/30 定向复验，属于作者验证。
4. Laplace 独立复查角色、邀请及团队前端。删除再新增角色误用依赖编号、重名文本继承邀请、设置读不到 Runtime 文字、跨窗口返工后无法查回旧命令均已修复。分别见 `public/agent-team-workflow.js:5`、`public/ui/agent-mentions.js:15`、`public/chat-agents.js` 的 `readDraft` 和 `public/agent-teams.js:423`。新邀请沿用旧回执可能清空未发送内容的阻断问题由 `public/agent-delegations.js:436`、`:969` 保护。更换材料、标记和同时更换均有回归。丢回执后摘要或详情指向其他轮次由 `public/chat-agents.js:45` 和错误分支按原操作定位。最终针对上述回执问题独立复验 5/5，另有 7 项内存交互核对。没有将前端复核扩展为整批独立安全验收。
5. 按用户要求未运行全量 `npm test` 或等价逐组穷举。本批没有推送或启动 CI，没有调用付费外部模型。此前合成 Grok 双向交接记录仅见[上一批报告](agent-workbench-acceptance.md)，不能证明这批角色或团队在真实账号下的行为。没有验证 Grok Build、Claude Code 等新 CLI 的安装、认证、费用、取消及清理。完整高风险验收、合并和发布仍未完成。

## 回退

停止新派发，按原分支核对在途命令、迟到结果和清理回执，保留原生会话与私有数据目录备份。必要时设置 `PI_GUI_CHAT_AGENTS=0` 后重启以关闭真实派发。角色使用独立账本，普通委派按需升级至 v3，团队按需升级至 v2。旧程序不得覆盖新结构。按报告、专项、界面、团队、角色的逆序回退提交，旧程序仅接入兼容的独立数据副本。恢复时先核对命令与实例状态，禁止自动重发。
