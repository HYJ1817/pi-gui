# Chat Agents 多执行器工作台本地验收

本报告保留 P0–P3 当时的交付状态。后续进度见[角色、邀请和团队验收](agent-collaboration-acceptance.md)。验收日期为 2026-12-31，环境为 Windows x64、Node 24.22.1、Chrome 159.0.8154.113、Electron 44.4.3，应用版本 1.3.0。

## 结论

当前实际工作树是 [C:\pi-GUI-chat-agents](C:/pi-GUI-chat-agents)，分支为 `feat/chat-agents`。主树 [C:\pi-GUI](C:/pi-GUI) 未修改。当前最新本地代码提交是 `13ca7438`，完整 SHA 可用 `git rev-parse HEAD` 核对。该分支相对远端 `origin/feat/chat-agents` 的 `503317d1f18a4475ea43ad34abcb5e5c583563d4` 多 5 个本地提交。

本批完成了 P0 离线原型、P1 委派结果与清理、P2 正式目录入口与草稿隔离、P3 独立聊天内 Codex 与 Pi 交接。路线图中更远的统一时间线与 P4 至 P8 仍未完成，本报告不把它们标记为已验收。

本批没有引入依赖，没有修改上游 Pi，没有修改 Pi 会话 schema。写盘测试使用临时 fixture。没有推送、创建 PR、合并、打 Tag 或发布。按用户要求没有运行全量 `npm test`，也没有用全量分组回归替代它。

## 已处理的关键问题

- Classic 模型与思考等级排队在真正出队前重新核对目录对象、供应商启用状态、owner、分支代次、provider 和 modelId。目录失效、目录替换、供应商停用、分支变化和 owner 变化都不会产生第二次写入。
- Runtime 原生 `sessionId` 冲突会被拒绝，目录失效和身份冲突不会继续写入。
- 交接预览迟到返回时，如果用户已经打开模型菜单并输入搜索词，返回结果不会再把焦点移到编辑器。模型菜单、搜索文本和搜索框焦点都会保留，新增回归确认没有提交副作用。
- Codex 与 Pi 之间的交接区分 fresh、full、delta、empty 和 rebuild。输入上限按 UTF-8 字节核对，交接历史、Magpie relay JSON 和原生历史分别使用各自预算。
- 委派结果与清理状态分离。已完成答案不会因清理失败消失，未确认的结果不会被伪装成可重试成功。

本次新增焦点问题经独立复审确认已收敛，结论为 Blocker 0、Important 0。复审未修改文件。

## 主要入口和隔离

- 独立聊天入口由正式目录提供，模型菜单显示执行器、服务和模型身份。
- 项目 Pi 仍使用原有 Runtime Registry、Classic RPC 和原项目输入框。独立聊天草稿不会代发到项目 Pi。
- 每个聊天、项目分支和执行器选择拥有独立状态。A → B → A 生命周期不会串用草稿、回执或旧目录。
- 草稿和对话材料与生产项目数据分离。真实模型专项使用合成输入，没有写入真实项目或真实会话。

## 定向验证

下列批次都退出 0。批次之间存在重叠，不把它们相加当作全量通过数。

| 范围 | 实测结果 |
| --- | --- |
| 受影响前端 11 文件 | 189/189 通过，命令为 `node --test --test-concurrency=3 tests/agent-project-pi.cjs tests/agent-workbench-ui.cjs tests/agent-platform-ui.cjs tests/agent-conversations.cjs tests/agent-delegations-ui.cjs tests/ui3-composer.cjs tests/ui3-model.cjs tests/agent-teams-ui.cjs tests/runtime-models.cjs tests/runtime-conversation.cjs tests/modules.cjs` |
| 相邻回归 7 文件 | 141/141 通过，其中 smoke 1385/1385、模型能力 39/39、fallback 100/100、Runtime fallback 80/80、思考能力 41/41、UI3 integration 23/23 |
| 新增焦点回归 | `tests/agent-workbench-ui.cjs` 28/28，通过模型菜单保留、搜索值保留、搜索框焦点保留和无发送副作用 |
| `npm run test:agent-platform` | 后端组 46/46，团队组 29/29，0 失败、0 跳过 |
| Chrome 工作台视觉验收 | 159 个状态，溢出 0，裁切 0，最低抽样对比度 4.64677，页面哈希和源码清单已写入临时报告 |
| Chrome 平台壳验收 | 38 个状态、20 个 probe、3 个完整 turn，溢出 0，外部控件命中 0 |
| Electron 空会话验收 | 29/29 通过，启动阶段 18 项，重启阶段 11 项，临时数据和旧历史均保持不变 |
| JavaScript 语法和差异检查 | 受影响文件 `node --check` 通过，`git diff --check` 通过 |

Chrome 视觉报告位于 [C:\Users\21022\AppData\Local\Temp\pi-conversations-browser-vdkg9l\report.json](C:/Users/21022/AppData/Local/Temp/pi-conversations-browser-vdkg9l/report.json)。平台壳报告位于 [C:\Users\21022\AppData\Local\Temp\pi-platform-shell-w6v2ab\evidence\result.json](C:/Users/21022/AppData/Local/Temp/pi-platform-shell-w6v2ab/evidence/result.json)。

## 真实模型专项

本批使用本机 Grok 进行合成输入专项，覆盖 Codex → Pi → Codex 和 Pi → Codex → Pi 两个方向。两次成功流程都完成三轮，full 和 delta 交接长度均通过预算校验，重放后实际调用仍为每条 3 次，租约归零。首次 Pi → Codex → Pi 流程出现 `both_missing`，按原样重跑后通过。该专项没有发送真实项目内容。

该专项在本批服务端开发期间完成，最终提交没有再次发起付费真实模型调用。它证明的是当次合成输入和当时服务状态，不能替代最终提交上的真实外部模型复验。

## 桌面产物

最终桌面包目录是 [C:\Users\21022\AppData\Local\Temp\pi-chat-final-0101-e41692\v9\dist-app\Pi GUI-win32-x64](C:/Users/21022/AppData/Local/Temp/pi-chat-final-0101-e41692/v9/dist-app/Pi%20GUI-win32-x64)。

可执行文件是 [Pi GUI.exe](C:/Users/21022/AppData/Local/Temp/pi-chat-final-0101-e41692/v9/dist-app/Pi%20GUI-win32-x64/Pi%20GUI.exe)。

v9 包内 22 个变动 public 文件已与本地源码逐字节核对，Electron 空会话验收使用的就是该包。包体约 378.1 MB，程序约 234.9 MB。

构建仍报告 SEA 签名似乎损坏，PDF.js Liberation 字体来源与字节对应关系也未确认。没有验证安装、升级、签名、单文件 SEA 独立运行或打包版真实模型。因此该 EXE 是本地验收产物，不能宣称正式分发包。

## 代表性截图

以下截图已复制到仓库并随本地报告提交。

![Runtime independent](ui/agent-platform/workbench/runtime-independent.png)

![Agent model picker](ui/agent-platform/workbench/agent-model-picker.png)

![Handoff review](ui/agent-platform/workbench/handoff-review.png)

![Delegation cleanup](ui/agent-platform/workbench/delegation-cleanup.png)

![Desktop project model](ui/agent-platform/workbench/desktop-project-model.png)

完整截图仍保留在上述 TEMP 报告目录。它们没有进入 Git，以免把大量运行证据和临时环境文件带入仓库。

## 独立复审与既有风险

本批前置复审已经覆盖 P0、P1、P2、P3、共享 wire 库以及最终 Classic 排队修复。最后一次聚焦复审针对迟到预览焦点修复，结论为 Blocker 0、Important 0。

仍有两个已确认的既有问题，当前没有扩大范围修复。

- Runtime 断线或恢复期间，模型行仍可能发出一次 `set_model`。当前版本与 `41371705` 基线均可复现，属于 Runtime 旧流程问题。
- Classic 收到冲突 session 的回读时会安全丢弃冲突身份，当前等待状态可能继续保持 pending，直到后续权威回读或重新刷新。它没有产生跨身份写入，属于既有状态清理问题。

这两个问题在本批报告中保留为风险，不能用本批通过数掩盖。

## 回退

如需回退，先停止新的派发，核对未知请求、未释放实例、私有账本和原生历史。保留 `agent-conversations`、`agent-delegations`、专用临时目录和原生历史备份。重启前设置 `PI_GUI_CHAT_AGENTS=0`，再按提交逆序回退本批。旧版不能继续写入 v2 账本。

本批业务和验证代码提交为 `13ca7438`。本报告所在提交可用以下命令定位。

```powershell
git log -1 --format=%H -- docs/agent-workbench-acceptance.md
```

完整历史报告仍保留在 Git 提交 `8e5d8b9d7d9c0d65a9b334512fdc16245dada316`，其中的早期失败记录不被本报告覆盖。
