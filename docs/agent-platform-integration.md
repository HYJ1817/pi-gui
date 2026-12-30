# P4 隔离实现与集成预览

2026-12-30，Windows，`C:\pi-GUI-agent-platform`，`feat/agent-platform`，HEAD 与本地 origin/main 均为 `e85ae2847520a85f5ca0f5572afe4d30ba1ceccb`，另含共享未提交改动。离线未核对远端。按主目录路线图第 11 篇 P4 和第 12 篇集成条款核对。

**结论**　手工试合、恢复、Pi 与 Codex 双提议有离线证据。双提议用实际宿主和 P2 账本、模拟模型回合。完整 P4 仍待验证。自动 Agent 写入、执行项目命令、写回、合并均关闭。界面中的人工结论只针对指定候选，不授权后续操作。

## 从项目任务进入

打开「项目任务 → 协作 → 隔离预览」。选择 Git 仓库根下 1–8 个已跟踪普通 UTF-8 文件，每个最多 32 KiB，每行一个相对路径。先核对正文、未纳入的索引文件数及与索引字节不同的路径，再准备两份独立 Git 工作树。读取的是当前工作区字节，可能含未暂存修改。忽略项和未跟踪文件不做目录扫描。未纳入数是准备时的快照。

1. 在 A、B 各自编辑并明确保存。星号表示未保存，比较、取回、归档暂不可用。按方案查看修改片段和共同修改清单。首个差异开始处每侧最多展示 1024 个字符，原文及完整方案在编辑区核对。
2. 同行冲突展示基线、A、B，支持上一行、下一行和跨文件定位选中。每文件显示冲突总数并可定位前 100 处。行数变化等结构冲突只定位文件。存在冲突时不能试合。重开后点「恢复已有副本」可见两侧内容及冲突。
3. 「取回上次修改前的内容」按所选方案最近一次保存定位文件，仅加载为草稿。可保存为新版本，或明确舍弃并恢复。不会回退另一侧或覆盖原记录。历史损坏、归属不符、基线漂移或旧版本请求均不能据此取回。
4. 双方都有实际改动且无冲突时，选择 A → B 或 B → A。候选索引记录第一步，工作文件保存组合结果。重测重新读取两侧与候选，核对私有 Git 元数据、基线、顺序、两步摘要及重组字节。界面重测后可记录通过或要求修改。服务保存结论时再次重组核对，后续修改使旧候选和结论失效。
5. 源基线变化后恢复只返回过期状态，允许明确归档再准备。归档保留本机内容，不能继续编辑。并发更新或回执不明时先复制有星号的草稿，再核对已保存版本。异常锁、残缺记录、归属不明的目录均须留待人工核对。

## 实现与边界

| 路线图要求 | 手工入口及证据范围 |
| --- | --- |
| 基线与归属 | [来源核对](../server/agent-integration/manual-source.js)绑定主机提供的项目、工作区代次、目录身份、Git common 与 admin、HEAD、所选索引对象和正文。拒绝链接、受保护路径、冲突索引和不支持的材料。锁和分支检查覆盖当前引用及索引，未读全库所有无关 refs。 |
| 隔离与可恢复 | [私有索引](../server/agent-integration/manual-git.js)使用独立的无提交、无远端仓库，文件名为数字槽位。与源库不共享对象、索引、分支或工作树登记。只在应用存储中写入。每个工作区作用域一次一个手工写入，最多 100 次版本变化。版本记录带校验和，写入中断不自动重放。校验和不提供防恶意本机篡改保证。 |
| 试合与验收 | [比较](../server/agent-integration/comparison.js)支持单边改动、相同字节及等行数的逐行组合，不能推断语义正确性或保证与 Git 的区块合并结果相同。重测范围为材料，`projectTests=not_run`、`appliedToSource=false`。没有生成提交、推送或发布的动作。 |
| 写者与资源 | [TEMP 适配器](../server/agent-integration/index.js)以受控回调验证双写者、不同材料层和公共 Git 竞争。它只在指定临时根构造，不由产品 HTTP 请求开启。产品未证明 Planner、原生子任务及全部其他写者共用租约、测试输出和端口互斥、进程回收及重启恢复，保持 `p3_r3_unverified`。 |

主机已由 [server.js](../server.js) 注入服务，[平台路由](../server/agent-platform/index.js) 按工作区核对身份，[协作面板](../public/agent-platform.js) 挂载[隔离预览](../public/agent-integration.js)。取回复用 `compare({ id, revision, previous: 'left' | 'right' })`，无需新增路由或主机装配。工作区代次改变后不会自动接管旧副本。沿用现有按钮、字段、主题与 [局部样式](../public/agent-integration.css)，无新增跨页规则。

## 双 Agent 提议

准备副本后选中一个文件。两侧该文件均等于原始基线且当前无未保存编辑时，可填写「Pi 与 Codex 的修改目标」。检测使用两端可用配置的首个模型。请在「预览外发内容」中检查两个模型 ID、修改目标、相对路径、文件元数据和正文。若任一方不可用，仍可手工编辑。

点击「确认外发并生成两份草稿」才向两方各请求一次独立完整文本。两次调用可能分别计费，费用未知。预览显示应用交给 P2 两个驱动的相同用户输入，不包含模型服务自行附加的系统上下文。P2 保存委派记录，P4 不自动回传给父会话，不给模型命令、写入或保存接口。

收到两份可核验文本后，A 对应 Pi，B 对应 Codex。可查看模型、委派批次、原始建议全文及与基线的差异。差异按行去掉相同前后缀，保留中间整个变化范围，换行按编辑器的 LF 展示。与基线相同的一侧无须保存。请核对两侧的完整内容，模型可能遗漏正文或附加说明。建议只进入内存，有修改的两侧须分别点「保存 方案 A」「保存 方案 B」。后续人工编辑不改变原始建议。离开并销毁后，恢复的是已保存的隔离文本，来源以 P2 记录为准。

### 边界与接线

- [面板](../public/agent-integration.js)接收可选的 `proposals`。[提议逻辑](../public/agent-integration.proposals.js)调用 `profiles()` 取数组，`preview(path)` 取标准单文件材料，`generate({commandId,material,members})` 取原始 P2 账本条目。宿主只发 `delegate` 并按批次读取，材料仅传 `{selection:{files:[path]},digest}`。不使用其他页签的选择、补丁、父会话正文或另一份建议。
- 对照单文件 working 块、字节数、SHA-256 和原始正文，拒绝排除或截断。预览、发送前和收到回复后调用现有 `compare` 核对基线、版本及副本。服务端 P2 在派发前另行核对材料。收到结果复核命令、材料、目标、模型、提示和结果摘要、回合身份及完成状态。实际保存仍由手工服务再次核对版本、源和文本。
- 每组副本每个文件使用固定命令 ID，同一 P2 父分支内再打开也沿用该 ID。已记录的相同请求读回旧结果，参数变化由账本拒绝。编辑后撤销、切换文件再切回、恢复、副本变化或销毁都不能让旧请求覆盖编辑。部分成功仅展示可核实的一侧，不填入草稿。结果不明时当前面板不提供重发，请先到「委派」核对。切换父分支、归档后新建副本均超出原命令的去重范围。
- 回退双提议可停止传入 `proposals`。无需迁移既有副本、删除记录或变更服务端保存协议。新增样式只对本面板的模型标识和空区域生效，沿用共享按钮、输入和焦点规则。

### P4 复核修复

在同一未提交工作树用 TEMP 重现了三处问题。P2 拒绝敏感目标后，账本为空、模拟派发 0 次，修改目标却消失。两份已跟踪的测试文件在共享预览中分别因路径和正文被拒绝，原隔离入口仍能预览、准备并恢复。给 TEMP 存储父目录增加 Users 继承读取后，原基线、两侧副本与状态文件均未通过私有权限核对。

- 明确的派发前校验失败保留目标并撤销外发预览。修改后必须重新预览、确认，沿用相同命令 ID。回执丢失、部分结果与无法核实的结果仍禁止重发。
- 复用共享路径与正文筛查。旧记录也要重新核对，拒绝后保留原目录。只对新建的空暂存根初始化私有权限，子文件及 Git 元数据继承该权限。打开既有副本先检查私有根，权限不明时停止，不改应用数据目录的 ACL。TEMP 适配器另对锁和独立仓库根设限。异步完成后再次核对当前授权，失去授权不追加结果记录。
- 定向入口为 `node tests/agent-integration-manual.cjs`（含双提议）、`node tests/agent-integration.cjs` 和 `node tests/agent-integration-visual.cjs`。浏览器新增 `rejected` 截图，检查错误可达、Tab 回到保留目标、重新预览和确认前无调用。此前的验证统计仅归属对应版本。

### 早期双提议增量验证

2026-12-30，Windows，Node v24.22.1。下表均为本机作者定向，退出码 0。写盘使用 TEMP，采用真实 Git、回环 HTTP 和模拟驱动。没有调用真实模型。

| 命令 | 结果 |
| --- | --- |
| `node tests/agent-integration.cjs` | 8/8 原隔离场景通过。 |
| `node tests/agent-integration-manual.cjs` | 原手工脚本通过，并串入[双提议专项](../tests/agent-integration-proposals.cjs)，可单独运行。30 次模拟回合，含拒绝资格、超出预览、双击、丢回执与账本重放、同页编辑与撤销、切文件、销毁、其他窗口改版、部分结果、摘要不匹配、纯文本显示及 CRLF 分侧保存。源目录含 Git 摘要不变。 |
| `node tests/agent-platform-ui.cjs` | 5/5 通过，0 跳过。 |
| `node tests/agent-integration-visual.cjs` | 6/6 组合通过。保留 42 个原手工状态，新增 36 个真实协作页签状态。24 次模拟回合，确认前 0 次。实际驱动输入逐字匹配预览。生成后 revision 仍为 0，仅保存 A 后 B 的持久版本仍等于基线，分别保存后试合得到预期字节。源目录摘要不变，未触发父会话命令，外部拦截记录为 0。 |

首次将 Chrome 提议场景从单独挂载改为真实平台后，等待 inspect 超时。公共控件可保留 `aria-busy="false"`，原等待检查了属性存在。改为检查值为 true 后重跑全部 6 组。原手工场景、文本、布局、对比度断言均保留。新增键盘聚焦预览、Tab 与 Shift+Tab、取消回焦、正在发送时预览保持、禁用、防重复、指针悬停与按下、差异回焦、切页保稿、部分和未知状态。

Chrome 159.0.8154.113，DPR 1。1320×820 中文 100%、700×600 中文 100%、700×600 英文 120% 字号，各跑深浅两色。协作页签实测内部宽度 746 / 306 CSS px。78 次测量无横向溢出或控件横向裁切。新增状态采样文字最低对比度为浅色 6.71:1（白字 / RGB 27,78,216）、深色 4.65:1（白字 / RGB 52,107,241）。无新增菜单或弹窗。

[增量测量摘录与文件摘要](ui/agent-platform/integration/proposals.json) · [外发预览](ui/agent-platform/integration/1320-zh-CN-light-outgoing.png) · [发送中](ui/agent-platform/integration/700-zh-CN-dark-sending.png) · [双草稿](ui/agent-platform/integration/1320-zh-CN-dark-proposals.png) · [窄窗差异](ui/agent-platform/integration/700-en-dark-proposals.png) · [仅保存 A](ui/agent-platform/integration/700-en-light-one-saved.png) · [不可用](ui/agent-platform/integration/700-zh-CN-dark-unavailable.png) · [部分](ui/agent-platform/integration/700-zh-CN-light-partial.png) · [未知](ui/agent-platform/integration/700-en-dark-unknown.png)

## 早期手工阶段验证记录

Node v24.22.1，Git 2.53.0.windows.2。以下均为离线作者定向验证，写盘用 TEMP，最终退出码均为 0。改动前两套 Git 定向基线通过。

| 命令 | 实测 |
| --- | --- |
| `node tests/agent-integration.cjs` | 8/8 场景。临时真实 Git 仓库含已暂存、未暂存、未跟踪、忽略和二进制。指定层、重叠、同一行冲突、重启、替换目录、公共 refs 竞争、分支移动、清理未知拒绝再分配、候选篡改、源库含 .git 摘要不变。 |
| `node tests/agent-integration-manual.cjs` | 脚本通过，未输出断言总数。私有索引可由 Git 读取，无远端。用 `git merge-file -p --diff3` 独立确认同一行冲突并核对恢复后的两侧。104 处冲突、结构冲突、CRLF 取回、历史替换、锁清理失败及并发漂移均有反例。相隔多行的修改与 `git merge-file -p` 输出相同，重建服务后连续重测两次，源库与候选目录摘要均不变。 |
| `node tests/agent-platform-ui.cjs` | 5/5 通过，0 跳过。含切换子面板保稿与销毁。 |
| `node tests/agent-integration-visual.cjs` | Chrome 159.0.8154.113，6/6 组合、42 个状态截图。仅回环 HTTP 夹具，实际平台路由和手工服务，按 index.html 加载样式，单独挂载面板。源目录摘要不变，Agent 调用 0，外部请求拦截记录 0，浏览器正常退出。 |

首轮新增测试遇到旧接口拒绝取回。接通后，[发布前改动反例](../tests/agent-integration-manual.cjs#L228) 复现最后一次授权回调改变候选仍记录成功。[发布顺序](../server/agent-integration/manual.js#L128) 已改为在授权与源核对之后复核待发布材料和决定。多传写回字段原本返回比较变化，现按非法参数拒绝。上述反例均已重跑通过，未删减原有场景。

受测文件 SHA-256 前 12 位，便于对照未提交工作树。服务 `manual.js e4955e88244e`、`comparison.js 3e6fe6c6d69f`，界面 `agent-integration.js 149413587e05`、`agent-integration.css c6a888ee15b4`，测试 `agent-integration.cjs 226652ebcadb`、`agent-integration-manual.cjs d00a6ce5780a`、`agent-integration-visual.cjs 2dcebfb449b5`。

### 实际渲染

DPR 1。1320×820 中文 100%、700×600 中文 100%、700×600 英文 120% 字号，各跑深浅两色。面板宽 780 / 340 CSS px，滚动条占用时内容宽 770 / 330。实测指针 hover、按下、Tab、Shift+Tab、Enter、焦点、加载、空记录、禁用、冲突定位、取回草稿、双向试合、重测、通过与退回、过期、双窗口保稿、归档和销毁后迟到响应。未新增下拉或弹层。42 次测量横向溢出均为 0，未检出控件横向裁切。

抽样文字最低对比度为浅色 6.16:1（白字 / RGB 37,86,217）和深色 4.65:1（白字 / RGB 52,107,241）。错误文字分别为 14.08:1、14.32:1。键盘轮廓均为 2px solid，浅色 OKLCH(0.488 0.217 264) 邻接 OKLCH(0.992 0 0)，深色 OKLCH(0.571 0.21 264) 邻接黑色。

[基线](ui/agent-platform/integration/1320-zh-CN-dark-baseline.png) · [三方冲突](ui/agent-platform/integration/1320-zh-CN-light-conflict.png) · [取回草稿](ui/agent-platform/integration/700-zh-CN-dark-restored.png) · [反向组合与重测](ui/agent-platform/integration/700-en-dark-candidate.png) · [人工记录](ui/agent-platform/integration/700-zh-CN-light-decision.png) · [旧窗口保稿](ui/agent-platform/integration/700-zh-CN-light-stale-draft.png) · [基线漂移](ui/agent-platform/integration/700-zh-CN-dark-baseline-drift.png)

## 真实双提议与增量复核

`node tests/agent-platform-pi.cjs --live-integration` 在显式模型配置下另做真实 HTTP 专项。TEMP 仓库含暂存、未暂存、忽略、未跟踪和二进制样本。Pi 和 Codex 经 WorkBuddy 分别将同一份三行合成文件的第一行和第三行改为大写。两个原生线程、精确答复核对、两次模拟用户保存、组合与重测全部通过。驱动启动 2 次，重放新增 0 次，剩余租约 0，父会话命令 0，源文件及 Git 内容摘要不变。实际调用约 25.5 秒。此专项分别指定修改行，界面仍向双方发送同一目标。未赋予模型写入权限。独立复审与权限漂移反例见[综合验收](agent-platform.md)。

## 早期离线验收边界与回退

高风险，涉及路径、隔离与恢复。本轮未委派，独立功能与安全审查待做。按授权未跑全量、CI、真实模型、候选项目命令、桌面或打包验证，未做完整 P3/R3 联合回归。未证明外部进程在最后一次检查与磁盘发布之间无法改动文件。未获合并或发布授权。

回退时由主机移除隔离预览入口并关闭 integration 方法分派。保留应用存储下的 `integration-*` 版本、归档、未发布目录及忙锁，核对未决操作后再决定处置。不要自动清锁、重试、删除副本或改写源仓库。


## 本机版本回退检查

同一宿主进程在不同请求实例间保存已核验的隔离副本版本和内容摘要。已经观察到更高版本时，即使磁盘上的旧前缀仍完整且校验有效，恢复、比较、重测和继续写入也会拒绝。恢复原有新版本后可以继续。经确认归档可以另开一轮，归档内容保留。此核对不跨进程重启，完整自洽的旧快照仍可能无法识别。不要在服务运行期间用旧备份覆盖当前副本。

## 自动执行的资格缺口

本轮只读核对了原生 Pi 与子任务、Planner 生成和验证、PTY 与 Managed Process、Git 恢复与文件编辑、Worktree 管理及项目配置。Runtime 与 Planner 已复用双向路径和 Git 公共目录判定，原生子任务已有工具租约和实例清理保护。Planner 启动链尚未统一登记占用及退出回执，PTY、Worktree 和其他写入入口也没有共同的租约和跨重启恢复证据。外部编辑器、环境扩展或其他宿主的写入仍可能发生。

产品保持 `p3_r3_unverified`。候选重测只复核选定材料、两个副本和组合字节。项目测试始终标为未运行。自动工作树写入、项目命令、未知占用的自动清理、源仓库写回和合并继续关闭。现有采纳路径维持其原有授权和事务保护。
