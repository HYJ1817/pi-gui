# 第三轮回归核查与修复（2026-12-21）

在 Windows 本地检出 `fix/regression-round2` 工作区验证，HEAD 为 `f22afe59696a6f66f0aaf602016acf71eb3c2d22`，另有本轮未提交差异。核查时远端 main 为 `ec290ba26f83f398b6a0f4cdb957c56a2a0a7be7`，两者 Git 文件树相同。交付分支 `fix/regression-round3` 从该 main 建立，行为提交截至 `aa532b366fccb94ea6e239e9acdca4a456452968`，其后仅补本报告和截图。涉及会话恢复、工具守卫和审批，按高风险记录。

## 十项核查

| 编号 | 已核实的行为与修复 | 限制与对照 |
| --- | --- | --- |
| 1 | HTTP 400 中结构化的内容拦截码被通用规则吞掉。主会话和子代理现在分别保留 `content_blocked` 和 `child_content_blocked`，提示调整内容。 | 不自动切换模型，不从自由文本推断。普通参数错误仍提示不兼容。 |
| 2 | 预测 SDK 原先 5 秒截断。现在与服务端共用默认 12 秒时限，失败返回固定原因码并在空输入框旁提示。 | 每轮最多一次模型采样，避免额外计费。主动取消、过期或不合格的建议不显示错误。 |
| 3 | Classic 读取历史时将带错误标记的已中断命令算为失败。现复用 Runtime 对工具调用、结果及相邻终止记录的联合判断。恢复时允许已取消的空回复没有可见正文。 | 缺少证据不推断用户停止，不虚构耗时，真实失败仍保留。 |
| 4 | Runtime 显示排队总数，说明 Esc 会停止并清队。停止后以 Pi 实际清空条数为准，未确认时提示核对。 | Pi 1.10 公开 RPC 只提供整队清空。未实现逐条取消或待发正文气泡，不清队重放，也不向界面转发队列正文。 |
| 5 | 已验证的工具守卫再次握手时遇到停止，可能将一次取消记成整场故障。现在仅中断该次调用。同一父会话恢复后连续两次明确派发均通过守卫。 | 仅验证了停止和握手交错的路径。身份被替换时仍拒绝。真实守卫故障继续使用原有重启提示，未新增面板重启操作。 |
| 6 | 项目草稿首发等待同一实例的原生绑定和初次模型读取。重复 Enter 不再误报，也不重复投递。 | 身份变化时取消旧提交，接纳结果未知时不重放。 |
| 7 | 搜索结果将点击目标改为「查看历史」。点击禁用的归档或删除项会收起菜单、回焦并解释原因。 | 实际可执行项在请求前已关菜单。复现的是禁用项点击，不推断所有服务端报错都有相同原因。 |
| 8 | 内置审批补充操作类别、可判断的路径范围和写入或命令字节数，未知扩展标明范围未知。 | 路径范围未解析链接。依据[审批边界](security.md#p19-approval-边界)，不投影原始参数，不持久授权。 |
| 9 | MCP 将信任状态和可用的「信任此项目」入口放到项目选择器旁。预览缺失或状态不一致时解释原因并给出交互式 Pi 的 `/trust` 路径。 | 沿用风险确认，未绕过预览直接授信。未对真实项目写入信任。 |
| 10 | 已登记项目草稿在同一窗口刷新后恢复工作区标签，首发绑定先于文件树返回时也保留。实时用户回声标注已发送。忙碌时禁用重新发送并在提交前复查。 | 外部授权、附件和敏感路径不恢复。历史不补发回执。仍可在运行中打开编辑器写草稿。 |

## 离线验证

Windows，Node v24.22.1。首批 8 个文件的基线 73/73。早期新增断言曾复现 400 分类、预测错误丢失、停止历史误判、审批信息不足等问题。首次扩大至 38 个文件通过 378/378。审查补测期间一次合跑 288/290，后续定位到已绑定会话 fixture 的查找词污染下一例，以及助手历史 fixture 未使用原生文本块。隔离存储并修正消息结构后，保留原有泄漏检查和原回复保留断言。长消息重新生成新增测试在两种回包顺序均先出现用户索引 `[0,1]`，改用完整预检文本后均为 `[0]`。

最终合跑 39 个文件，Node 报告 **387/387**，失败、取消和跳过均为 0，耗时 183.54 秒。计数包含按文件汇总的旧套件。40 个修改过的 JS/CJS 文件通过 `node --check`，`git diff --check` 通过。

```powershell
node --test --test-concurrency=3 --test-timeout=360000 tests/runtime-conversation.cjs tests/runtime-store.cjs tests/stop-barrier.cjs tests/session-runtime.cjs `
  tests/session-ux-p5-runtime-recovery.cjs tests/session-ux-p5-recovery.cjs tests/message-edit-ui.cjs tests/approvals.cjs `
  tests/agent-execution-ui.cjs tests/session-ux-p5-persistence.cjs tests/session-ux-p5-classic-history.cjs tests/session-tool-bridge.cjs `
  tests/session-tool-scheduler.cjs tests/native-subagent-coordination.cjs tests/native-subagent-tool-policy.cjs tests/native-subagent-leases.cjs `
  tests/native-subagent-production.cjs tests/native-subagent-service.cjs tests/native-subagent-ui.cjs tests/model-fallback.cjs `
  tests/runtime-prompt-suggestion.cjs tests/runtime-models.cjs tests/conversation-flow.cjs tests/session-runtime-actions.cjs `
  tests/mcp-management-ui.cjs tests/mcp-scoped-runtime.cjs tests/motion-search-ownership.cjs tests/session-search.cjs `
  tests/runtime-history-search.cjs tests/sidebar-menu.cjs tests/session-scoped-mutations.cjs tests/files-restore-race.cjs `
  tests/file-preview-panel.cjs tests/file-preview-editor.cjs tests/runtime-draft.cjs tests/ui4-approval.cjs `
  tests/smoke.cjs tests/modules.cjs tests/session-ux-p5-runtime.cjs
```

## 实际渲染

Windows Chrome 159.0.8154.108，DPR 1，默认缩放，加载工作区生产模块和样式，以本地模拟端点、临时浏览器配置和合成事件验证。代表截图保留在本报告相邻的 UI 证据目录中。

| 入口与操作 | 组合和观察 |
| --- | --- |
| Runtime 输入区及工具确认 | 浅色和深色各测 700×600 中英文及 1320×820 中文。绑定前重复 Enter 发出 0 次，绑定后共 1 次。收到用户回声及 2 条排队事件后显示[队列和审批摘要](ui/evidence/main-regression-round3/light-700-zh-CN-approval.png)，停止确认清空 1 条时[显示真实返回数](ui/evidence/main-regression-round3/dark-700-zh-CN-cleared.png)。 |
| 编辑和历史工具行 | 700×600、1320×820，深浅色中文。打开运行中消息的编辑器，读取[重新发送按钮](ui/evidence/main-regression-round3/light-700-zh-CN-edit.png)的 disabled 为 true。用原生历史形状渲染 [Classic 已中断行](ui/evidence/main-regression-round3/dark-700-history.png)。 |
| 生成错误和预测 | 700×600，深浅色中英文。注入[内容拦截和超时](ui/evidence/main-regression-round3/dark-zh.png)，输入焦点保留。 |
| 侧栏搜索和 MCP | 700×600、1320×820，中文。核对[安全预览可用](ui/evidence/main-regression-round3/allow-700.png)和[预览不可用](ui/evidence/main-regression-round3/blocked-700.png)的入口差异，点击受限会话菜单项后菜单关闭并回焦触发器。 |
| 文件面板 | 中文浅色 1000×680、深色 700×600。打开两个文件并刷新，保留[两项标签和活动文件](ui/evidence/main-regression-round3/after-light.png)，活动项重新核验 fileId。 |

## 审查与回滚

首轮独立审查指出草稿绑定丢标签、子代理丢失拦截分类、编辑预检后会话重新忙碌及无关回声覆盖原文。修复后两位复审者确认原路径已修复，另发现长消息重新生成重复。第三轮独立功能与故障复审均通过，未发现新的 Blocker 或 Important。故障复审一度因登录失效中断，重新执行后完成，覆盖多字节截断、相同尾部的无关回声及两种回包顺序。复审结论限于该增量。

本地未执行完整 npm test、安装包或真实 Pi、模型和原 QA 环境验证。远端 CI 以 PR 对应提交的检查结果为准。没有修改原生会话格式、增加依赖或更改用户授权。

以 `git diff --binary` 核对 public、server、extensions 和 tests 四个目录，验证时和提交后相对上述基线的补丁 SHA-256 均为 `8E63AB27AEF3AEC5F2D8AB64857AB1353346A9F861B47468C8509389EF4F2DA2`。已验证 `git apply --reverse --check`，未实际回滚。需要回滚时可按影响范围用 `git revert` 撤销对应提交。若以合并提交整体落入 main，可核实主线父提交后使用 `git revert -m 1 <合并提交>`，无需迁移原生会话。
