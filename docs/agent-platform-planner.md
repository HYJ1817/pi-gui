# Agent 平台 · Planner 审阅与重试验收

2026-12-30，Windows 10.0.26300，Node v24.22.1，Git 2.53.0.windows.2。工作树 `C:\pi-GUI-agent-platform`，分支 `feat/agent-platform`，HEAD 与本地缓存的 `origin/main` 均为 `e85ae2847520a85f5ca0f5572afe4d30ba1ceccb`。以下结果包含共享工作区的未提交改动。离线未查远端。

**结论**　B2、P1、I2 的二轮反例已通过本地定向复测。另有两个按钮状态问题已复现并修复。按 [REVIEW](../REVIEW.md) 属高风险，涉及本机命令、目录身份、持久化与重启恢复。Hooke 已独立复审通过 I2 的旧详情两种顺序、A → B → A 和双窗冲突。旧列表两种顺序另由本轮 Chrome 定向回归验证。整体独立审查、完整测试和合并资格仍待验证。范围限于路线图 R1、R2、R4 与 P3 的 Planner 部分。下文 P1 是缺陷编号。

后续独立复验覆盖旧列表先回、后回、旧详情和 A → B → A。两种顺序下直接保存、刷新再保存均为 200，真实双窗冲突仍为 409，并保留草稿。见[旧列表后回](ui/agent-platform/planner/i2-list-last.png)及[综合验收](agent-platform.md)。下文保留早期验收范围。

## 用户入口与数据归属

从「任务与审阅 → 计划」打开目标任务，展开某次尝试。可分别查看实际执行者、结果树、冻结命令和目录、本机验证、独立复核与人工验收。

- 调度器记录实际选中的 Agent。任务的 `resultEvidence` 附属记录随计划原子写入，以版本和尝试身份关联。旧结果缺证据显示未知，不能按当前配置补写。历史意见不依赖当前文件系统。旧门控值异常时保留原值并阻止修改和执行。
- 任务说明交给 Agent。点击「运行验证」并确认后，独立验证器会在本机运行冻结的命令，可能写文件。缺目录快照的旧记录明确标注使用当前任务目录。命令通过、结果树匹配、人工接受分别展示。只在验证前后树与该次结果相符且来源、结果版本可核实时确认该结果。
- 调度与验证双向互斥。开始写失败不启动，结束写失败保留待核对状态。重启后先核对进程和工作区，再确认是否重新运行。停止和重试均需匹配当前记录。其他项目占用只显示忙碌。
- 每次结果最多手动录入两份有来源的独立结论。来源由录入者填写，无法证明模型身份或独立性。录入不改验收、不放行后继。出现需修改意见时可生成草稿，核对受影响后继后「保存并准备重试」。原尝试与意见留存，后继按依赖重算。必须再手动开始，新结果重新验收，准备操作不会回滚工作区文件。

相关契约见 [Planner](planner.md)、[工作流](workflows.md)、[人工审阅](reviews.md)。二轮接续前已存在服务端修复，主要位于 `server/planner/{index,model,review,store,scheduler,verifier,evidence}.js`，前端为 `public/planner.js` 与 `public/planner-review.js`。二轮接续直接修改 `public/planner.js`、`tests/planner-review.cjs`、`tests/planner-review-visual.cjs` 和本文、配图。未改 `server/planner/project-tasks.js`、共享样式或其他模块。

## 二轮反例与处置

历史证据目录为 `%TEMP%\pi-planner-r2-check-rfk3Q1`。原始日志保留，二轮复测位于其子目录 `resume-20261230-1445`。旧脚本只带尝试版本，单独重跑旧脚本无法证明目录绑定，因此新测试从实际详情取两项版本并检查刷新后的成功路径。

| 反例与旧结果 | 当前行为与实测 | 最小定位 |
| --- | --- | --- |
| B2 · `persist.log` 记录详情返回后同路径换目录仍执行 1 次且通过 | 详情的验证版本绑定结果、上次验证、解析路径、项目根和执行目录对象。首次、重复、恢复、旧目录回退都需重新核对。真实 TEMP Git 仓库保留原子目录和 Git 数据仅换根，树相同，旧 POST 返回 `ok:false / stale-verification`。重新读详情后提交，在启动前读取树期间仅换子目录，结果为 `interrupted`。两步合计启动 0 次。执行期间或结束取树期间换目录则标为中断并要求核对 | `server/planner/index.js:557–559,1050–1054`、`review.js:22–26`、`verifier.js:53–83,311–322,407–428`、`tests/planner-review.cjs:213–358` |
| P1 · `persist.log` 记录所有任务都有历史时两个无版本 PUT 均为 200，第二个撤掉人工门控，后继再次执行 | 所有含任务的结构写入都要求当前 `expectedStructure`。缺失、null、空串、过期版本均为 409。正确版本保存后重启，门控、命令、说明与依赖仍在。重试 B 再开始返回 `nothing-ready`，B 等待 A，执行序列仍为 a、b、c。改回原内容也不复活旧版本 | `server/planner/index.js:864–879`、`review.js:5–8`、`tests/planner-review.cjs:94–182` |
| I2 · `prep.log` 记录准备期间输入标题，回执后说明回到旧值，直接保存及刷新后再保存均为 409 | 准备成功后接收服务端结构版本、说明和状态，只覆盖请求发出后继续编辑的字段。宽屏直接保存、窄窗刷新再保存均为 200。核对焦点、标题、新任务、后继标题与门控、原意见来源。新 PUT 携带准备回执的结构版本，两种场景各只发生最初 1 次模拟任务调用 | `public/planner.js:1748–1790,2744–2773,2983–3004`、`tests/planner-review-visual.cjs:335–393` |

**兼容边界**　尚无 `editRevision` 的旧计划允许一次仅含 `title` 的无版本改名，原样保留历史并建立持久修订号。带任务、目标、并发值或门控的请求不享受此例外。真实跨窗口结构冲突仍保留输入并提示核对，不自动覆盖他人的结构。

**二轮新增回归**　`red.log` 中 Chrome 实测 `canLaunch` 与 `canPrepare` 均为 true。前者发生在验证目录不可确认时，后者发生在已打开修改稿后又编辑计划时。服务端和点击守卫已阻止执行，但界面仍给出可用动作。现于 `public/planner.js` 的 `renderVerification` 提供检查目录和刷新提示，`markDirty` 与 `renderRevision` 就地更新禁用态，保留输入和焦点。浏览器回归见 `tests/planner-review-visual.cjs:395–491`。目录恢复后刷新并重新确认只调用 1 次模拟命令。Tab 跳过禁用按钮到「放弃修改草稿」。

## 三轮 I2 修复与独立复审

**已修复，Hooke 独立复审通过。** 据本次交接，复审覆盖 `invalidatePlannerReads` 修复后的同计划旧详情先到、后到，A → B → A 及两个窗口争用同一计划。下文新增的旧列表用例只计本轮作者自验。沿用现有 UI 规范与样式。

打开「需修改」的尝试并生成修改草稿，左侧重选同一计划，暂扣旧详情，再点击「保存并准备重试」。旧详情先到会让 `selectPlan` 改变选择身份，准备回执无法接管。旧详情后到则会覆盖已接收的新版本。原记录在 `%TEMP%\pi-planner-review-ui-JPYzcW\evidence\check.json`。修复前新增 Chrome 用例在 `%TEMP%\pi-planner-review-ui-ZD8vL3\evidence\selection.json` 复现，两种顺序均显示「保留原文」，直接保存和刷新再保存共四次 409。

当前 `public/planner.js:821–824,1748–1755` 在准备请求发出前调用 `invalidatePlannerReads()`，同时递增 `detailRequest` 和 `listRequest`。同计划重选的 `loadSelection` 检查写入状态和详情代次（863–874 行），`reload` 丢弃旧列表（2936–2945 行）。准备成功后 `acceptSavedDetail` 接收结构版本并保留后续输入，再重新读取列表（1765–1774、2744–2757 行）。跨计划导航和外部结构冲突检查保留。被丢弃的重选不会自动重放，写入结束后可以主动重选。

**历史自验。** 三轮早期在同一 HEAD 下运行以下两项，退出码均为 0。日志和源码摘要在 `%TEMP%\pi-planner-i2-3c3147f9\` 的 `visual.log`、`focused.log`、`verified.sha256`，当时 `public/planner.js` 的 SHA-256 为 `AA47263BE105FA6A4FF2EE50A9D506A21B63B775EC0034BCB11F6A785F8CB55E`。

- `node tests/planner-review-visual.cjs` 保留原断言并在第 171 行调用新用例。Chrome/159.0.8154.113，DPR 1，默认字号，中英文夹具，沿用下文的离线入口。列表、详情和保存均由 TEMP Planner handler 提供数据，浏览器控制响应交付顺序。结果见 `%TEMP%\pi-planner-review-ui-nLN2no\evidence\selection.json` 及同目录截图。
- `node --test tests/planner-review.cjs tests/project-task-planner.cjs` 共 33 项通过，失败、跳过、取消均为 0。

| Chrome 实测 | 结果 |
| --- | --- |
| [旧详情先到，1320×820 浅色](ui/agent-platform/planner/i2-get-first.png) 与 [旧详情后到，700×600 深色](ui/agent-platform/planner/i2-get-last.png) | 准备后任务为 ready，草稿关闭，说明为 `prepared-desc`，输入标题后焦点仍在。首次保存携带准备回执版本，刷新后再改标题携带刷新版本，四次保存均 200。人工门控与需修改意见保留。每组仅最初一次模拟执行。 |
| 两个实际计划 A → B → A，任务 ID 相同 | 写入 A 后暂扣回执，切到 B 修改标题，再释放 A 的准备回执和旧详情。B 的输入、焦点和说明保留，以 B 的版本保存 200。回到 A 读到已准备的说明。 |
| [两个 Chrome 窗口，主窗 1320×820 浅色](ui/agent-platform/planner/i2-window-conflict.png) | 两个隔离配置连接同一 TEMP 计划。副窗 700×600 深色刷新后保存 200，主窗刷新保留输入，用旧版本保存得到预期的 409 `plan-conflict`。副窗标题未被覆盖。主窗明确放弃本地修改再重选，读到副窗标题。连续提示出现时短暂覆盖门控行，未改共享提示样式。 |

## I2 补测 · 准备前发出的旧列表

本轮只改 `tests/planner-review-selection.cjs` 和本文。浏览器入口为 `tests/planner-review-visual.cjs:171`。测试在修改草稿打开后回放 TEMP 调度器发出的 `plan_paused`，经 `public/planner.js:3181–3189` 触发详情和列表两次读取。先交付详情，断言此时仅挂起 `GET /api/plans`，再点击「保存并准备重试」。保留的是准备前由真实 Planner handler 读出的列表快照（成功 1），准备回执触发的新列表正常返回（成功 0）。列表摘要没有结构版本，版本取自详情和写回执。见 `tests/planner-review-selection.cjs:32–60,96–118,128–188`。

| 交付顺序与截图 | Chrome 实测 |
| --- | --- |
| `list-last.png` · 700×600 深色 | 先交付准备回执，确认说明已为 `prepared-desc`、草稿已关闭且旧列表仍挂起。释放旧列表后，选中计划仍为成功 0。 |
| `list-first.png` · 1320×820 浅色 | 准备写入后先交付旧列表。旧快照已有第二份计划，但回执前页面仍只列出一份，回执后新列表才显示两份，选中计划成功 0。 |

两组直接保存和刷新后再保存共 **4 次 PUT 均为 200**。首次 `expectedStructure` 等于准备回执版本，刷新读到首次保存的新版本，第二次按刷新版本保存，再读详情与第二次保存版本一致。任务保持 `ready`，原人工门控和 `needs_changes` 意见保留，每组仍只有 1 次尝试、1 次模拟调用。旧详情两种顺序的 4 次保存也均为 200，A → B → A 和双窗预期 409 断言通过。

**运行记录。** `node --check tests/planner-review-selection.cjs` 和 `node tests/planner-review-visual.cjs` 最终退出码均为 0。Chrome/159.0.8154.113，DPR 1，默认字号，中英文夹具，未捕获异常和拦截请求均为 0。最终证据在 `%TEMP%\pi-planner-review-ui-tdmTt3\evidence\selection.json` 及同目录截图。首跑在写出 `get-first.png` 后报 `cdp_timeout`，退出码 1，未生成结果汇总，原因未确认（`%TEMP%\pi-planner-review-ui-xkhTIj\evidence`）。未改代码重跑通过（`%TEMP%\pi-planner-review-ui-VJgnXr\evidence`），补强第二次保存后的回读断言后再跑得到上述最终结果。

| 本轮实测文件 | SHA-256 |
| --- | --- |
| `public/planner.js` | `55EF868AFC4A6D5CB07C0B9A1E3B39113CD92CBA87057E7DD7CFE640090047A0` |
| `tests/planner-review-visual.cjs` | `F0EF2BD6FD2EB83E63FA59A49EE0559ED8F6649CF3B9A8D0576615ABFDF87399` |
| `tests/planner-review-selection.cjs` | `FFCBDE3D3E30F3638C31659BBB3BA7186C81B16131C61ED69CC00B0267F5FC07` |

仅回退本轮补测时，撤销上述测试中的旧列表拦截、时序与断言及本文对应增量，保留原详情、跨计划及双窗用例和产品修复。

## 二轮离线定向验收

所有写盘夹具均在 TEMP。下列运行退出码均为 0。脚本自报的断言与 Node 测试用例分开计数，不累加重复运行。

| 实际命令 | 结果 | 当前证据 |
| --- | --- | --- |
| `node --test tests/planner-review.cjs tests/planner-persistence.cjs tests/project-task-planner.cjs` | 74 项通过，失败、取消、跳过均为 0 | `focused-3.log` |
| `node tests/planner.cjs` | 144 通过 | `planner.log` |
| `node tests/verification.cjs` | 136 通过，含 TEMP 中的本机 Node 命令、组合命令、非零退出 | `verification.log` |
| `node tests/reviews.cjs` | 133 通过 | `reviews.log` |
| `node tests/review-gate.cjs` | 217 通过 | `review-gate.log` |
| `node tests/attempt-lifecycle.cjs` | 106 通过 | `attempt-lifecycle.log` |
| `node tests/evidence.cjs` | 100 通过 | `evidence.log` |
| `node tests/session-delivery.cjs` | 基线与 15 个验证场景通过 | `session-delivery.log` |
| `node tests/planner-review-visual.cjs` | Chrome/159.0.8154.113 通过，无未捕获异常和被拦截请求 | `visual-4.log`、`pi-planner-review-ui-qjpgTs\evidence` |

源码与测试文件清单在 `verified.sha256`，清单 SHA-256 为 `EF6079FBAD5D1EB277F24A3E8A4A78C21976228A4A652AF63ABD12AFF27C806E`。最后只调整局部提示的字体 Token 和浏览器断言，重跑了表中首尾两项。其余脚本对应未再修改的后端和交付模块。

## 实渲染与代表图

使用隔离 Chrome 配置、回环 visual harness、实际 public 入口与 CSS，打开 `openPlanner`。列表和部分交互使用合成响应。并发保存、准备、验证请求由浏览器截获并交给实际 Planner handler，控制回执顺序。Agent 与验证器执行端使用夹具。中英文混排为测试数据，未验证完整英文翻译。列表夹具已补齐 `counts`，断言初始 3 个任务、成功 1、失败 0。

独立复核与恢复重试各跑 1320×820、700×600 的深浅四组，DPR 1。恢复按钮可见、命中、无文字溢出，文字与背景对比度浅色 16.12∶1、深色 18.16∶1，详见 `measurements.json`。实测点击、Tab、Enter、Escape、取消回焦、冲突留稿及重试。旧样式下两条提示放大时字号不变，见 `visual-3.log`。复用 `--ui-font-caption` 后宽屏浅色 100% 为 11px，窄窗深色 125% 为 13.75px，两处均通过上下边缘命中和横向溢出检查。沿用[全局规范](ui/design-system.md)，未建立跨页面规则。

| 代表图 | 核查点 |
| --- | --- |
| [目录不可用 · 窄窗深色](ui/agent-platform/planner/directory-unavailable-700-dark.png) | 125% 字号，目录提示换行，无运行入口 |
| [先保存计划修改 · 宽屏浅色](ui/agent-platform/planner/dirty-before-prepare-1320-light.png) | 草稿保留、准备禁用、取消按钮键盘焦点 |
| [准备回执 · 宽屏浅色](ui/agent-platform/planner/prepare-wide-light.png) | 新标题仍在编辑，已准备的说明与手动开始入口同时可见 |
| [双来源意见 · 宽屏深色](ui/agent-platform/planner/opinions-1320-dark.png) | 意见按纯文本显示，人工审阅仍为待审阅 |
| [重启恢复 · 窄窗浅色](ui/agent-platform/planner/recovered-700-light.png) | 结果待核对，显示上次命令和核对后重试入口 |

## 剩余边界与回退

- 目录身份在读取、准入、启动前、命令结束和取树后复核。最终检查与系统按路径创建进程之间没有原子目录句柄保证。本次未验证该瞬间的替换，也未覆盖其他平台文件系统。进程已开始后的中断不能证明没有写入。
- 按任务限制未联网、未调用真实模型、未运行本地完整链或等价分组、未验证 CI、Electron 和打包产物。本轮未委派。Hooke 的 I2 独立结论仅覆盖上文所列场景，新增旧列表用例未单独复审，当前共享改动整体的独立功能与安全复审仍待验证。未验证 P1–P5 平台整体。未提交、推送或切换分支。
- 回退前停止新派发，核对活动计划、验证进程和未确认写入。关闭服务后备份数据目录中的 `plans/`，保留附属证据。仅回退本轮 UI 时按上述文件和函数反向应用对应差异，保留共享改动及服务端校验。需要整体验证旧版兼容时在隔离副本中使用匹配的前后端版本，确认可读取历史后再恢复使用。不要让旧客户端重写未核对的记录。

## 综合分支复测与第二驱动

在 `492fe2dcb8f59b152e5d44997dc5b3d06208acba` 加综合分支的合并前增量上，`node --test tests/planner-review.cjs tests/planner-persistence.cjs tests/planner-review-selection.cjs` 通过 61 项，无失败、取消或跳过。覆盖冻结结果的两份独立意见、准备与开始分开、旧门控和意见保留、结构冲突、开始或结束写失败时无重复派发。浏览器交错时序以原 Chrome 专项为证，此命令没有启动 Chrome。

Windows 源码环境检测到 Claude Code CLI 2.1.358。`npm ls --depth=0 @anthropic-ai/claude-agent-sdk` 和相应的全局查询均为空。现有 Planner CLI 适配器使用 `acceptEdits`，没有以此验证只读拒写、普通用户隔离、续接、认证或实例退出清理。第二外部驱动保持关闭。Pi 与 Codex 的审查结论仍由用户手动录入此尝试，单独保留人工验收门控。
