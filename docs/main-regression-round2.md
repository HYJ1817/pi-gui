# main 第二轮回归核查（2026-12-21）

依据用户提供的 SUMMARY.md，承接[第一轮](main-regression-2026-12-20.md)。没有收到 regression-a.md、regression-b.md、原 VM 或模型请求轨迹。以下实测限于离线 fixture。基线为 `ec54bf5bfe5cf255f5d37f42803bb33a9191be74`，行为提交截至 `1e5da4cb6b21184d3ae65ae1498cc867fc57d6dc`。风险为高，涉及会话恢复、工作区身份及子代理持久化。

## 用户可见的变化

| 报告项 | 实测、处理和限制 |
| --- | --- |
| BUG-20 | 选文件期间，同一草稿首次绑定原生会话会改变附件键。修前测试复现选择后无文件。现在核对项目、草稿和后端代次后接受首次绑定，跨身份拒绝。禁用时提供说明，工作区失效或停止中也禁止拖放、粘贴。Chrome 生产上传处理器核对了普通文件和中文表情文件的名称、正文及两个独立请求。未证明编码是原 VM 故障原因。 |
| 输入预测 | 首次读取设置失败后，在下一次实时回合开始时重新核对。弹窗关闭或输入框解除锁定后，在原有 8 秒期限内重新检查资格。保留用户开关、回合身份及一次请求限制。Chrome 模拟端点三轮分别请求一次，Tab 插入成功。 |
| 重启与停止 | 稳定身份下，打开会话或已打开会话后端换代时提示核对上次输入，可在菜单复制暂存文本。过期审批仅提示失效，不恢复授权或自动重发。原生工具调用、错误文本及紧接的 aborted 助手记录共同证明中断，覆盖 bash、PowerShell 和普通错误对照。见[恢复契约](runtime-recovery.md)。 |
| 会话管理和搜索 | 侧栏菜单可本机置顶、取消置顶。隐藏文件别名不会在恢复时重建已取消的置顶，成功删除或丢弃才清除对应组。搜索框明确标注标题和正文。归档、删除需要已核验的原生列表及可写身份，缺少资格时显示原因。平台无法安全读取历史时仍有限制。 |
| 共享实例和 MCP | 工作区变化时提供重新选择项目的入口，原历史保持只读。MCP 重选走项目激活，不受普通 Runtime 浏览路径拦截。项目级信任仍要求有效预览和明确风险确认，不能安全预览时使用原有 `/trust` 流程。没有复现报告中编号 42 的完整信任场景。 |
| 添加项目与清单 | 进入子目录后立即禁用提交，忽略迟到响应，显示将添加的完整路径。曾读取项目或发现清单损坏后，清单缺失时重试仍保留提示，读到有效清单后清除。没有恢复或写入任何真实项目。 |
| 并行子代理 | 请求预算按原始批次校验一次，等待至指定任务全部终态或超时。首屏按最近创建排序，保留失败项并显示归类原因。已由工具返回的结果不再唤醒额外轮次，等待失败仍按常规投递。文件锁使用完整文件编号与纳秒时间。见[子代理设计](subagent-p1-technical-design.md)。 |

报告中其余 Partial 只提供短标签。没有改变永久许可、审批可见字段、Esc 停止范围、逐条队列管理、预览写权限、文件面板还原或编辑门槛。30/35 缺少步骤，未确认。没有从 N1/N2 本轮未出现推断其已解决。

## 验证记录

- Windows、Node 24.22.1。开发前 5 个文件的定向基线为 34/34。新断言先复现选文件期间首次绑定、目录误提交、缺少置顶及受限操作、文件编号精度碰撞。首轮审查后补测，第二轮另复现等待与投递许可交错、删除残留和停止期间上传两次。修改后对应 3 个文件共 84/84。
- 扩大验证时新增的清单重试用例使首遍结果为 257/258，修复后侧栏 42/42，合跑 258/258。最终行为提交的 34 个文件 通过 263/263，失败 0，跳过 0，退出码 0，以下为复测命令。Node 计数含按文件汇总的旧套件，和浏览器断言分开。JS 语法及 `git diff --check` 通过。

```powershell
node --test --test-concurrency=3 --test-timeout=180000 tests/agent-execution-ui.cjs tests/mcp-management-ui.cjs tests/native-subagent-extension.cjs tests/native-subagent-production.cjs `
  tests/native-subagent-routes.cjs tests/native-subagent-service.cjs tests/native-subagent-ui.cjs tests/native-subagent-store.cjs `
  tests/runtime-conversation.cjs tests/runtime-draft.cjs tests/runtime-prompt-suggestion.cjs tests/runtime-store.cjs `
  tests/session-runtime-actions.cjs tests/session-ux-p5-recovery.cjs tests/session-ux-p5-runtime-recovery.cjs tests/sidebar-project-interaction.cjs `
  tests/attachments.cjs tests/model-capabilities.cjs tests/runtime-attachment-draft.cjs tests/mcp-manager.cjs `
  tests/stop-barrier.cjs tests/runtime-history-search.cjs tests/approvals.cjs tests/ui4-approval.cjs `
  tests/execution-timeline-history.cjs tests/sidebar-menu.cjs tests/runtime-nav.cjs tests/session-title-ui.cjs `
  tests/session-search.cjs tests/smoke.cjs tests/native-subagent-delivery-integration.cjs tests/native-subagent-protocol.cjs `
  tests/ui-language.cjs tests/native-subagent-conversation-ui.cjs
```

- `node tests/native-subagent-shots.cjs` 使用 Chrome 实际点击与键盘操作。早期驱动在展开后点击偏移，又依赖已移除的历史按钮和仍在退场的视图。改为检查真实命中位置、关闭后的只读历史及退场完成状态。最后通过 895/895，118 张截图，页面错误 0。
- Chrome 使用生产组件和实际 CSS，附件及目录专项使用临时项目，DPR 1，附件按钮 26 × 26。代表图为 [1320 × 820 中文附件、置顶和搜索](ui/evidence/main-regression-round2/pinned.png)、[中断记录](ui/evidence/main-regression-round2/stop.png)、[700 × 600 中文目录](ui/evidence/main-regression-round2/folder-light-700.png)、[英文目录](ui/evidence/main-regression-round2/folder-dark-700.png)、[恢复提示](ui/evidence/main-regression-round2/recovery.png)、[失效工作区](ui/evidence/main-regression-round2/resume-700.png)、[MCP 重选](ui/evidence/main-regression-round2/mcp-700.png)、[子代理限流](ui/evidence/main-regression-round2/runtime-700-light-100.png)和 [900 × 650 输入预测](ui/evidence/main-regression-round2/prediction.png)。沿用现有组件，没有新增跨页面设计规则。
- `node tests/attachments-electron.cjs` 两次退出 -2147483645，未取得 Electron 通过证据。另两个更新菜单断言的 Electron 驱动仅做语法检查。未构建安装包，未运行真实模型、原 VM 或本地全量 `npm test`。完整验证以 PR 对应提交的 CI 为准。
- [基线 main CI](https://github.com/HYJ1817/pi-gui/actions/runs/50645031974) 首次运行失败。锁文件路径已补精度回归。独立的撤销对象写入测试在该运行报 `evidence_storage_failed`，本机平台检查 2/2，Windows 专项跳过 1 项，不能据此确认远端结果。

## 审查与回滚

首轮独立功能和安全审查共 5 个不同 Important。已处理后台换代提示、PowerShell 中断、失效工作区上传、取消置顶别名和握手回执。第二轮发现投递许可在途时新开始的等待仍可能漏检，以及删除后置顶未清理。现已在发送前复核并重新申请许可，确认删除后清除整组，同时修复原有停止期间仍可上传的问题。第三轮独立功能复审和安全故障复审覆盖 `d63747ee..1e5da4cb` 及关联路径，均为 Blocker 0、Important 0。安全复审另以内存模拟检查 Stop、shutdown、代次变化、许可拒绝和会话变化，5/5 均未投递或确认。

如需回退，在修复分支上按合并方式撤销本 PR 的合并提交，或按逆序撤销对应功能及复审提交。保留本机草稿、原生历史和项目目录。旧版会忽略新增的本地置顶偏好。
