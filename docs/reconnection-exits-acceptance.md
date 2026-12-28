# 战略 P5 重连出口与补充修复验收

2026-12-28，Windows，本地源码与离线夹具。作者自测由 Codex 执行。行为见[运行恢复](runtime-recovery.md)，风险与独立复审按 [REVIEW](../REVIEW.md) 记录。涉及会话归属、停止、未发送输入和认证持久化，按高风险处理。

## 对 `3037ffc2` 的追加验收与修复

验收复现 1 项 Blocker、2 项 Important。按用户要求修复并提交 PR。下列两笔修复经独立功能、故障与安全复核，范围内剩余 Blocker 0、Important 0。完整回归以 PR 对应提交的 CI 为准。未授权合并、打 Tag 或发布，未升版本。追加报告提交仅更新文档，可用 `git log -1 --format=%H -- docs/reconnection-exits-acceptance.md` 定位。

| 验收发现 | 修复与验证 |
| --- | --- |
| Blocker，排队后直接点击追加，回执迟到。原版在 Enter 后 23.721 秒仍自动发出新请求 | `8fa778455ced28f2077af150ce267c4ee61f5009`，`public/runtime-queue.js`。回执与空闲快照共用 15 秒期限，异步恢复时复核截止时间。超期、分段超期、窗口暂停反例先失败再通过，期限内对照通过。真实计时分别延迟约 15.5 + 0.1 秒、14 + 2 秒，均只见原请求和直接追加，排队输入保留暂存 |
| Important，侧栏新建、旧启动或停止压缩回执抢读清单。启动时曾有两次成功的 GET，事件和历史各读 0 次 | `a6e4ccdf3dab87b67a81f9db825259c50c5c8e8c`，`public/runtime-resources.js`、`reconnection.js`、`session-selection.js`。首次核对成功后才登记。隔离连接、后端和压缩目标。核对期间的旧读回、新连接同一或不同 owner、断线与取消均有回归 |
| Important，换代后手动重查的补读触发 `focus` | 同一提交的 `public/app.js` 及会话选择逻辑。重查、补读及重绘保持只读。新导航仍可聚焦核实后的目标。面板反例先失败再通过，生产入口鼠标交互另见下文 |

两位独立审查者针对 `3037ffc2` 之后的行为差异复核。首轮 Mencius 发现 3 项 Important，涉及首开前断线与失败提示、首发等待跨取消、重查期间主动选择丢失焦点。Aristotle 发现 1 项 Important，旧启动列表或登记迟到可引发恢复或失焦写入。均补反例并修复。功能复核通过，覆盖新建、首发、导航及旧启动返回。故障与安全复核通过，旧启动探针 3/3、面板相关检查 7/7，另查混排超时 4/4、旧读回 8/8。复核范围不含原报告列出的两项历史问题或后续文档。

### 追加验证

Windows、Node 24.22.1，离线临时夹具。命令为 `node tests/<套件>.cjs`。以下按实际输出列各套件结果，最终定向运行均退出 0。提交前运行覆盖对应工作区修改，提交后核对文件树。日志在本机 `%TEMP%\p5-fix-7vsPOw\`，原验收反例在 `%TEMP%\p5-review-bwLpdL\`。

- 队列和恢复通过 `runtime-conversation` 536/536、`panel-restore-ui` 69/69、`runtime-resources` 75/75、`session-selection` 12/12、`bridge-state-recovery` 228/228。
- 相邻入口通过 `smoke` 1380/1380、`sidebar-project-interaction` 42/42、`ux-state` 15/15、`session-tree-scope` 37/37、`session-actions` 19/19、`worktrees-ui` 93/93、`runtime-scope-ui` 9/9、`ui-ia` 36/36。前三项初跑分别停在 smoke 第 6806 行、40/42、13/15。夹具没有发出 SSE 打开事件，补上异步 `onopen` 后通过，保留原断言。
- 最后一次导航调整前通过 `conversation-flow` 61/61、`session-ux-p5-runtime-recovery` 140/140、`runtime-store` 145/145、`project-config-scope` 40/40（274 项断言）。原验收扩展 UI 初跑 9/10，RPC 超时，单跑 10/10，原因未定。临时计时探针初次抽取时相对引用错误，修正路径后完成上述两次实测。

在 `a6e4ccdf` 上用 Windows Electron 44.4.3 和 Chromium 152.0.7977.130 正常沙箱渲染。两份报告均 `errors=[]`、`blocked=0`，运行结束已销毁，文件 SHA-256 全部匹配。沿用既有提示和焦点规则，未新增通用 UI 规范。

- `node tests/reconnection-exits-electron.cjs` 通过 12/12，68 张 PNG。生产页面与 Runtime 模块，替换启动装配。覆盖宽窄窗口、明暗主题及中英文的取消、单读和整轮超时。报告在 `%TEMP%\pi-reconnection-exits-bNNiEY\report.json`，核对文件 200 份。标准错误有 Chromium Mojo 的 `WidgetHost` 拒收信息，原因未定，场景未失败。
- 临时驱动 `%TEMP%\p5-fix-7vsPOw\prod-render.cjs` 加载生产 `app.js`，替换 HTTP 和 EventSource，真实鼠标交互通过 3/3，10 张 PNG。1320×820 浅色中文侧栏新建仅发一次。700×600 深色英文、浅色中文结束等待后显示提示，重查只读。报告在 `%TEMP%\pi-reconnection-exits-9sSUhh\report.json`，核对文件 365 份。截图见同目录 `evidence/retry-zh-unavailable.png` 等。临时文件可能被清理。

本轮未在本地运行全量或等价分组、真实 Pi、账号、模型、打包安装或长时间压力测试。回退本轮时先撤回追加文档，再依次回退 `a6e4ccdf`、`8fa77845`。回退会重新暴露超时误发风险，须先结束发送、保留暂存并核对未决输入。整体回退继续按原记录执行。

## 原交付范围（历史记录）

以下各节保留原报告 `3037ffc25a5a0df2935ff68429c794934619ddce` 的提交范围、复审结论、当时授权和验证边界。

分支 `codex/p5-reconnection`，检出位于 `%USERPROFILE%\.codex\worktrees\pi-gui-p5-reconnection`。基线为已合并 P4 的 `0ef80578aaf720e86396c4b8d574f3b6ba622b07`。保留交接的全部修改和新文件。共享检出只读。以下提交按先后排列。

| 提交 | 可见行为或证据 |
| --- | --- |
| `e40b308bb63e7e1fbdd90359691c135f0486cfca` | OAuth 对话框取消、持久同步与重新打开 |
| `79e5fd78e9721ddd7f91eb50a9e39485df2cd19f` | 内置浏览器地址栏失焦后的首次刷新和停止点击 |
| `1d31495ffa6319ead4b6dc056da3e79022ad1c62` | 已安装扩展页的启动错误投影、实例隔离及脱敏 |
| `f56a9d93de31d3405e19f2132b3609cc78f35b14` | 最后一次产品改动。标题下方重连操作、恢复读、停止目标、队列与暂存、统计面板和额度 |
| `777e830f2495f0715522b8e6e4b09b60e1c4e2f4` | 离线渲染驱动。两份 Electron 报告均在此 HEAD 运行 |
| `b704ade73e2714f65e44fcb39c3e33c3ef564fb5` | 仅补充排队双延迟夹具。未改变产品和渲染驱动 |

包含本报告的交付提交用 `git log -1 --diff-filter=A --format=%H -- docs/reconnection-exits-acceptance.md` 定位。报告提交只涉及文档。提交和推送已获授权，未授权建 PR、合并、打 Tag 或发布。

## 复审与回归

首轮发现的恢复事件被 Store 拒收、未接纳追加被同轮结算误清、普通诊断输出破坏排队归属均已修复。恢复读取更新 Store，副作用订阅者收到回放标记。未确认条目使用独立写入身份。诊断仅保留已允许的运行代次信息。

第二轮独立复审**未通过**。功能发现 5 项 Important，故障与安全发现 1 项 Blocker 和 1 项 Important。下表保留失败触发条件与本次结果。

| 编号 | 失败与修正 | 自测结果 |
| --- | --- | --- |
| B1 | 面板夹具从不触发 SSE 打开，启动选择、读取和 Changes 恢复三项失败。补真实顺序的异步打开事件，保留旧断言。 | `panel-restore-ui` 50/50，包括首次打开前零普通清单读取、保存的会话与滚动位置 |
| I1、I4 | 启动状态和生命周期读取抢先写入登记表，导致两次 GET 成功仍显示「重新核对」。恢复拥有首读，启动、就绪、关闭合并补读。跨连接旧 GET 吞掉补读的新增反例也先失败，按连接隔离读取后通过。 | `runtime-resources` 74/74，包括旧快照拒收和新连接独立补读。保留后端换代、owner 与读取序号校验 |
| I2 | 混排第三条到期时前驱仍在发送，原先绕过 15 秒期限。改为共用一次等待计时。原有回执延迟用例保留，新增前驱已消费、父轮成功、HTTP 回执与空闲快照都迟到的对照。 | `runtime-conversation` 532/532。只在对照进程内撤去前驱等待计时，两例均实发 4 条而预期 3 条。正常实现到期转暂存，迟到、重开、失败、停止或断线均不自动重发 |
| I3 | 释放锁或强制回读期间取消，未写凭据却新增同步代次。曾试过分段结算，真实保存对照误报 idle，已撤销。现在在原锁内比较原生登录前后的文件身份与变更信息，一次更新写入标记和代次。 | 登录未改凭据时不新增代次，既有待同步不被清除。已写和证据不明保守处理，未确认停止保留标记。集成 39/39，含两种取消时序、已写及重开对照 |
| I5 | Runtime 单独失败使已就绪 Classic 的额度失效。Classic 依据自身连接与来源判定。修复后旧夹具模拟断网仍只修改 Runtime，改为触发真实 Classic 断线，保留断言。 | `usage-quota` 378/378，含手动刷新、Runtime 重查期间在途读、真实断线和旧结果撤销 |
| I6 | 同会话同原生 session 的旧实例错误迟到覆盖新实例。已安装页按后端、实例、代次、生命周期和请求序号作废旧结果。市场与包操作仍按工作区归属。 | `agent-capability-pages` 58/58，错误先到及后到均覆盖，旧错误卡和启动失败提示均不复现。另验作用域 A→B→A |

### 第三轮只读独立复审

两个独立上下文审查了基线至当时未提交工作区，含未跟踪文件和跨连接补读修复。未审本报告。审查结论与作者修复后自测分开保留。

- **故障与安全 Carver 通过**。Blocker、Important 均为 0。检查 I3、B1、迟到回放、代次隔离、停止目标与扩展诊断隐私。OAuth 定向 13/13、配置保护 4/4、P5 Runtime 恢复 22/22。重复的长套件已停止，未计通过。
- **功能 Mill 未通过**。Blocker 0，Important 1。确认 B1、I1/I4、I5、I6 的修复，核查 I2 计时逻辑。独立复现 I7，启动 GET 等待时打开「独立会话」，面板抢先写入快照，事件与历史读取均为 0。手动重查能核对会话，但不重放首次项目选择。
- **I7 已修复，作者定向验证通过**。补入真实 `app.js` 启动回归，在修改前失败。恢复期间弹窗复用共享 Store，旧连接返回不再写入，成功后按原用户意图预选。实测只有 1 次清单 GET、2 次事件读、2 次历史读，主窗口恢复 Changes，弹窗保持独立预选。手动重新核对继续只读，不自动启动或切换项目。补验面板 50/50、资源 74/74、恢复及弹窗筛选 44/44。
- 按 [REVIEW 第 4 节](../REVIEW.md#4-审查轮次与收敛) 停止自动循环。I7 修复和随后补充的测试没有第四轮独立背书。开发和本地定向验证已完成，未宣称独立功能通过或达到合并门槛。

## 本地定向验证

Windows、Node 24.22.1，PowerShell 设置 `$env:NODE_PATH='C:\pi-GUI\node_modules'` 和 `$env:LIVE_PROVIDER_TEST='0'`。保留既有依赖目录联接，未安装依赖。写盘场景使用系统 TEMP 中的隔离夹具。基线加工作区差异运行，按修复重跑受影响项，提交后核对文件树。表中简称对应 `node tests/<简称>.cjs`，列出各套件报告的统计单位，不把子集重复相加。最终所列命令退出码均为 0。

| 定向范围 | 最后结果 |
| --- | --- |
| 恢复与停止 | `session-ux-p5-recovery` 14/14，`session-ux-p5-runtime-recovery` 140/140，`session-ux-p5-classic-history` 1/1，`bridge-state-recovery` 228/228，`stop-barrier` 28/28 |
| 后端与原生排队 | `runtime-registry` 105/105，`runtime-http` 48/48，`session-runtime` 30/30，`model-generation` 32 项，`runtime-conversation` 532/532 |
| 启动与导航 | `runtime-resources` 74/74，`panel-restore-ui` 50/50，`runtime-scope-ui` 9/9，`worktrees-ui` 93/93，`session-actions` 19/19，`ui-ia` 36/36 |
| 作用域及附属入口 | `session-tree-scope` 37/37（317 条断言），`sidebar-project-interaction` 42/42，`project-config-scope` 40/40（274 条断言），`ux-state` 15/15 |
| 扩展、浏览器与统计 | `extensions` 59/59，`extension-ui` 10/10，`agent-capability-pages` 58/58，`browser-workbench-ui` 28/28，`usage-quota` 378/378 |
| 认证 | `provider-auth` 158/158，`provider-auth-runtime` 111/111，`provider-auth-rebuild-integration` 39/39（680 条断言），`provider-auth-rebuild-ui` 48/48（979 条断言） |
| 配置与并发 | `provider-config-store` 40 项通过，另 6 项因 Windows TEMP 上级目录 ACL 不满足条件跳过。`parallel-runtime-integration` 单独复跑 54/54。交接所述 83 项并发专项只作为历史信息 |

I7 修改后另跑 `node --test --test-name-pattern='P5 |modal|Modal|transport|reconnect' tests/session-ux-p5-runtime-recovery.cjs` 通过 44/44。上述 140 项完整文件结果来自 I7 修改前。没有移除原有断言或放宽超时、故障、身份校验。

### 首次失败与重跑

- 交接阶段曾因缺本地依赖加载失败，后来复用已有依赖。一次 Electron 验收遇到并发改动，源码哈希保护中止。此前窄窗遮挡问题改为在标题下布局，最终截图另列。
- 沿 B1 检查相邻启动入口，初跑 `runtime-scope-ui` 7/9、`session-tree-scope` 35/37、`session-actions` 18/19、`ui-ia` 33/36，`worktrees-ui` 等不到初始会话。给相应夹具补 SSE 打开和所需的 owner、事件或空清单回读后通过。`extension-ui` 初跑 7/10，两处界面断言失败，另有一次脚本子进程就绪超时。修正页面夹具后单独复跑 10/10，未修改子进程超时阈值。
- 并发专项初跑完成 27 项后，`tests/parallel-runtime-integration.cjs:528` 首次守卫就绪检查报 `stale_runtime`。停止重复的大套件后单独复跑通过。该失败和前述子进程超时均未确定根因。保留首次日志，不据复跑推断已排除间歇性故障。
- 本机日志在 `%TEMP%` 下。初跑目录为 `pi-p5-ui-1497723`、`pi-p5-server-74cda09`、`pi-p5-panels-d221972`、`pi-p5-startup-views-b5ee6a4` 和 `pi-p5-views-4a45d1c`。后续证据包括 `pi-p5-modal-final-9317cb1`、`p5-exit-modal-recovery.log`、`p5-exit-ext-repeat.log`、`p5-exit-parallel-repeat.log`、`p5-exit-queue-negative.log`、`p5-exit-queue-final.log`、`provider-auth-rebuild-integration-results-ayaXpt`、`provider-auth-rebuild-ui-results-VFhmWS`。临时文件可能被系统回收。

## 实际渲染

两项均为 Windows Electron 44.4.3、Chromium 152.0.7977.130，使用正常沙箱和独立临时配置。运行结束已销毁，均无脚本错误和被拦截的外部请求。检查了两个 JSON 的 HEAD、逐项结果、截图文件和源码 SHA-256。重连的 200 个文件和额度的 365 个文件与交付树对应。日志在 `%TEMP%\pi-p5-electron-2ec4d36\`。

| 命令与实测 | JSON 和 PNG（本机 TEMP） |
| --- | --- |
| `node tests/reconnection-exits-electron.cjs`，12/12，68 张。1320×820 和 700×600，明暗及中英文组合分别覆盖结束等待、单次超时、整轮超时。提示出现耗时 351–364 ms。检查键盘焦点、禁用审批、草稿、迟到响应、A/B 隔离、重查请求数与单次停止。未记录覆盖目标的现象。 | `%TEMP%\pi-reconnection-exits-KlJDO9\report.json` 与同目录 `evidence/`，例如 `narrow-dark-zh-read_timeout-failed.png` 和 `wide-light-zh-cancelled-waiting.png` |
| `node tests/fixtures/quota-render.cjs`，8/8，2,014 项检查，186 张。相同宽窄窗口及明暗组合，分别观察 Classic 与 Runtime。核实统计与侧栏一致，断线后撤去来源和金额。 | `%TEMP%\pi-quota-render-TDqjHI\report.json` 与同目录 `evidence/`，例如 `runtime-700-dark-stats-confirmed.png` 和 `runtime-700-dark-stats-offline.png` |

重连驱动使用生产页面、样式与 Runtime 模块，替换 `app.js` 启动、Registry 和 SSE。超时场景用 2.6 秒测试期限触发相应分支。生产默认值仍为单次 8 秒、整轮 20 秒。真实启动装配另由 jsdom 验证。Electron 标准错误有 3 条 Chromium Mojo `WidgetHost` 拒收消息，未导致场景失败，原因未单独定位。提示沿用现有按钮、反馈样式和主题变量，未新增跨页面通用规则。

### 交接阶段的补充证据

已核对以下文件，保留原运行范围，不作为本轮 HEAD 的重跑结果。

- `%TEMP%\pi-gui-p5-browser-QecN6R\evidence\comparison.json` 与同目录 48 张截图。Classic、Runtime 地址栏聚焦后首次点停止或刷新，修复前 0/8，修复后 8/8。
- `%TEMP%\pi-p5-exits-CRQcFs\restart\` 下 `*-recover.json` 与同名 PNG。正常退出与强制结束对照由恢复 4 张卡变为只保留 1 张未发送卡，未消费对照仍为 4 张。Windows SIGTERM 计入强制结束。
- `%TEMP%\pi-p5-exits-CRQcFs\extension\evidence-dLKzHs\` 下 `backend.json`、`electron.json` 和 4 张 PNG。扩展启动错误以安全摘要显示，其他会话和 Classic 不显示该错误。同会话新代旧响应的新增回归见 I6。

## 边界与回滚

两项历史问题保留记录。换代前被新编辑替代的未确认追加仍可能丢失，涉及 `public/runtime-conversation.js` 的输入交接、换代和中断处理。统计迟到响应仍可能回填旧本地成本，涉及 `public/app.js` 的统计回调。本轮只处理已确认的队列归属、等待期限与远端额度，不将这两项计为已修。

按授权未运行 `npm test` 或等价全量分组、真实 Pi、真实账号或模型、真实项目写入、打包与安装、长时间压力测试。未用 CI 证明本次提交。没有穷举所有 HTTP 与 SSE 交错。

如需整体回滚，从报告提交开始，按上表逆序逐个 `git revert`，同时撤回前后端的停止协议、重连装配及相应夹具。浏览器、扩展诊断和 OAuth 可按各自提交回退。保留用户凭据、已有同步代次、会话、草稿和暂存记录。回退前应先结束正在处理的登录和发送，回退后重新核对未决输入，避免重复手动提交。
