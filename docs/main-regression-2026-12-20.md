# 2026-12-20 main 回归核查

基线为 `7102354fb7466cb9e529e5cc889c31c102b2f674`。以收到的 SUMMARY.md 为范围，未收到 regression-a.md、regression-b.md。表中“未复现”仅指列出的环境与入口。未在报告者的原始项目、桌面包或 AgentRouter 上复测。

## 优先问题

| 报告项 | 核查结论 | 依据和范围 |
| --- | --- | --- |
| 1 子代理 unavailable、query 409、每次加载报错 | 复现两类失败，修复可恢复的读取与错误提示。持续 409 仍可能发生 | 临时目录内外对照中，数据位于受保护项目内时，子任务创建、查询和协作读取均拒绝，目录移到项目外三项成功。现将目录冲突的专用错误码传到面板。小浣熊实测另遇 history_unavailable。仅对首页历史暂不可读在 250、750 ms 后各重读一次，释放父会话即停止。手动重试保留加载提示。持续错误仍可见，不重试创建、不放宽权限。未证明原报告三次 spawn 失败属于同一原因。 |
| 2 BUG-20 中文附件、未发送草稿没有按钮 | Chrome 下未复现，增加原生文件选择回归 | 生产 Runtime 组件和上传处理器，临时身份，草稿加号可用，26 × 26，唯一文件输入。依次选择 control.txt 和 中文附件🌱.txt，各出现一次，后端返回原名、匹配正文和上传 ID。未根据模型猜中口令判断成功。Electron 夹具未跑通，桌面及其他平台待验。 |
| 3 重启后没有审批失效提示 | 已修复，限定同一稳定会话 | 运行被替换时显示失效提示，冷启动依赖同源存储。只保存后端标记，既不还原请求也不自动答复。答复成功后过滤同游标或跨游标迟到的旧列表，也处理列表先于事件到达的情况。覆盖到期点击竞争、主动关闭、快照关闭、身份切换和清理错误优先。详见 [恢复契约](runtime-recovery.md)。 |
| 4 置顶、归档、删除、关闭 | 已补关闭确认。没有新增置顶、撤销关闭或删除权限 | 侧栏和独立会话面板使用同一确认，取消不发送，确认后复核会话及运行身份。已保存的历史保留。归档与删除仅在原生列表命中时显示，当前、运行中或未授权预览行不可用。独立未发送草稿可走丢弃草稿。置顶是功能缺口。 |
| 5 正文和设置搜索 | 正文检索已有，修复四组设置搜索无反馈 | 侧栏会话旁或顶栏放大镜进入会话搜索。正文、分支及命中定位有定向测试。设置总览和详情搜索通知、思考、草稿、附件时给出实际入口说明，含英文关键词，没有新增偏好开关。 |
| 6 BUG-11 协作、42 MCP 信任 | 补充目录冲突处理说明。MCP 一键信任未复现 | 目录重叠时应将应用数据配置在所有项目以外，重启应用。没有移动用户数据。未确认报告里的循环条件。项目 MCP 信任有独立风险确认、禁止 Enter 默认提交、校验工作区和 token，取消无写入，信任后不自动运行。 |

## 部分修复和新现象

| 报告项 | 当前行为和未决问题 |
| --- | --- |
| 审批内容、拒绝归因、始终允许 | 审批展示来自请求的标题、消息和选项，不能保证每次都含完整命令。拒绝和过期有独立路径。未复现自动拒绝误归因，未扩展永久授权。 |
| 追加队列、Esc、重启、客户端截断 | 运行中追加用 steer，Esc 停止当前任务。无可独立管理、重启自动恢复的执行队列。已有“复制暂存输入”，每条最多 128 Ki 个 UTF-16 码元，不自动重发。未重现具体截断样本。 |
| 停止后刷新成“1 项失败” | 停止屏障、历史与工作记录测试覆盖中断和错误状态。缺原始工具结果与刷新顺序，无法判定这一项是否误分类。 |
| 逐气泡回执、编辑与重新生成 | 有请求回执和状态提示，缺少逐气泡状态。编辑与重试依赖原生消息身份、分支和运行资格，未放宽。 |
| 30 脱敏、预览只读 | 日志防泄漏回归已纳入。未提供 #30 涉及字段与入口，不能据此判定已修复。文件面板已有受限文本编辑，部分预览仍只读。 |
| N1 新会话 HTTP 400 | 两个授权模型均能从新草稿发送，未见所述 400。未验证 AgentRouter 和其原始模型配置。 |
| N2 追加后仍显示正在处理 | 两家真实模型均复现。小浣熊定位为输入框无障碍播报区残留，可见状态栏与时间线已清空。追加使结算事件失去原请求 ID，修复后仅清理该轮播报，不认定原输入交付成功。 |
| 废弃待审批会话堆积 | 未复现同一路径，未自动清理会话。关闭、丢弃草稿、归档和删除仍按各自资格操作。 |
| 摘要已通过项 | 已覆盖预测与 Tab、独立草稿、文件树外部变更、执行反馈和打开文件恢复的定向回归。未重测原报告的创建 2 秒、改名 4 秒时限，也未确认所有文件恢复场景。 |

## 验证记录

本次行为与测试提交截至 `c0935818183059100992ab1b7b59880860cf8d44`。其后的报告提交仅增加本文和代表截图。以下区分各轮验证实际覆盖的代码。

- 第四轮审查修复前，在 7102354f 工作树用 Node 测试运行器执行 49 个文件，并发 3，超时 180 秒。汇总 302/302，失败、取消、跳过均为 0。另有 3 个套件内部的符号链接场景因 Windows 权限未测，分别在协作存储、日志与会话搜索。变更脚本语法和 git diff --check 均通过。基线 [main push CI 50632924158](https://github.com/HYJ1817/pi-gui/actions/runs/50632924158) 第 1 次运行核对时 2 项成功、7 项在跑，尚无最终 gate。该运行不包含本地改动。

- 早期基线缺少离线预览资源，补齐后附件套件 82/82。修前断言确认目录错误被泛化、审批无失效提示、关闭不确认、设置搜索无引导。后续复审补测点击与超时竞争、关闭标记、迟到列表、空面板重试、追加后播报残留，均先失败再通过。
- 真实模型使用隔离的临时项目、配置与数据，生产后端及 Pi RPC，组件侧使用 jsdom。WorkBuddy 的 deepseek-v4.1-flash 和小浣熊的 sn-deepseek-v4-1-flash-1214 各完成一轮单子任务测试，分别 6/6，面板查到一条并完成。两次均首次查询成功，短暂错误恢复由离线用例证明。这两轮在前一基线 c55a4365 上执行，之后 main 合入 #178 Provider 改动。
- 前期另有四轮探索未完成，两次追加遭 stale_history，一次等待子任务超时，一次历史暂不可读。三轮按受控进程身份强制清理，均无残留。新基线真实追加专项修前两轮均 7/8，修后两轮均 9/9，均收到追加答复，状态回到空闲。上述十轮来源配置核对和隐私扫描均通过。
- Chrome 使用实际 CSS 和生产组件，覆盖 700 × 600 和 1320 × 820、明暗主题确认框、未发送草稿附件、重启提示和设置搜索，页面异常 0。Windows Electron 附件驱动两次退出 -2147483645。其他更新的 Electron 脚本仅做语法检查，旧 runtime-electron 驱动还有依赖旧版中央管理栏的历史和恢复入口，未作完整迁移。
- Windows Chrome 无头渲染使用临时项目，DPR 1。代表图包括 [英文关闭确认与取消焦点](ui/evidence/main-regression-1220/close-dark-700.png)、[中文附件搜索](ui/evidence/main-regression-1220/search-700.png) 和 [审批失效提示与目录冲突](ui/evidence/main-regression-1220/cold.png)。前两张为 700 × 600，后一张为 1320 × 820。重载后的附件需重新添加，冷启动图不证明附件跨重启恢复。
- 本次按会话恢复高风险处理。前三轮独立审查复核了关闭确认、设置引导与子任务重试，第三轮发现同游标迟到列表误报，已修复。第四轮独立功能及故障路径审查覆盖含 N2 的工作区差异，Blocker 0、Important 2、Nit 0、Pre-existing 1。两项 Important 均已修复，增量由作者核查，没有再做独立复审。
  - public/runtime-store.js 的事件回放清掉答复记录，旧列表将已答复 A 加回新审批 C。修前 tests/runtime-draft.cjs 得到 C 和 A，tests/runtime-store.cjs 另复现先读列表再收旧事件时残留 1 项。修后按运行身份保留有界答复记录，核对期限和事件顺序。回归覆盖定时器、存储标记、重启提示和无期限 ID 复用。
  - tests/runtime-electron.cjs 新增的关闭步骤错误地在旧容器中寻找菜单。已改用侧栏会话行及菜单按钮，与 tests/session-runtime-actions.cjs 的实际入口一致。既有旧版管理栏依赖单列为 Pre-existing，本次未迁移或验证完整驱动。
- 第四轮修复后，Windows、Node v24.22.1 上执行 `node --test --test-concurrency=3 --test-timeout=180000 tests/runtime-draft.cjs tests/runtime-store.cjs tests/session-runtime-actions.cjs tests/session-ux-p5-runtime-recovery.cjs`，退出码 0，66/66 通过，失败、取消、跳过均为 0。与前述 302 项有重叠。改动的 JS 和 CJS 文件通过 node --check。按用户要求未在本地执行完整 npm test，完整回归以 PR 对应提交的 CI 为准。未打包，未获合并或发布授权。
- 回滚时按功能撤销对应前端、后端及测试改动。审批提示只增加本地标记，旧版忽略；无需迁移原生会话，不删除会话或真实项目文件。

### 定向回归复跑

需已有依赖和离线预览资源。以下在仓库根目录执行。

```powershell
$cases = @(
  'tests/attachments.cjs'
  'tests/native-subagent-routes.cjs'
  'tests/native-subagent-store.cjs'
  'tests/native-subagent-ui.cjs'
  'tests/collab-store.cjs'
  'tests/collab-service.cjs'
  'tests/collab-panel.cjs'
  'tests/collab-stability.cjs'
  'tests/runtime-conversation.cjs'
  'tests/runtime-resources.cjs'
  'tests/runtime-ui.cjs'
  'tests/review-regressions.cjs'
  'tests/session-search.cjs'
  'tests/runtime-history-search.cjs'
  'tests/runtime-attachment-draft.cjs'
  'tests/session-selection.cjs'
  'tests/runtime-store.cjs'
  'tests/runtime-draft.cjs'
  'tests/session-runtime-actions.cjs'
  'tests/session-ux-p5-runtime-recovery.cjs'
  'tests/settings-acceptance.cjs'
  'tests/approvals.cjs'
  'tests/ui4-approval.cjs'
  'tests/message-edit-ui.cjs'
  'tests/modules.cjs'
  'tests/stop-barrier.cjs'
  'tests/ordinary-session-runtime.cjs'
  'tests/runtime-prompt-suggestion.cjs'
  'tests/conversation-flow.cjs'
  'tests/mcp-management-ui.cjs'
  'tests/mcp-manager.cjs'
  'tests/mcp-config.cjs'
  'tests/files-restore-race.cjs'
  'tests/files-surface-lifecycle.cjs'
  'tests/file-preview-editor.cjs'
  'tests/file-preview-panel.cjs'
  'tests/logging-leaks.cjs'
  'tests/logging-client.cjs'
  'tests/session-background.cjs'
  'tests/session-background-ui.cjs'
  'tests/session-background-recovery.cjs'
  'tests/model-fallback.cjs'
  'tests/ui4-feedback.cjs'
  'tests/bridge-state-recovery.cjs'
  'tests/session-ux-phase4e.cjs'
  'tests/runtime-registry.cjs'
  'tests/session-runtime.cjs'
  'tests/files-terminal.cjs'
  'tests/files-terminal-ui.cjs'
)
node --test --test-concurrency=3 --test-timeout=180000 @cases
```
