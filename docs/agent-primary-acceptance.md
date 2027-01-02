# 主聊天 Agent 接入验收

## 2027-01-02 Codex TUI 名称和版本

在 `011e8e11153eabb34f900e6945e1d4675045ac5c` 加本轮未提交差异上，按用户最新要求，
将公开 app-server 初始化的 `clientInfo.name` 从 `codex` 改为 `codex-tui`，
`clientInfo.version` 从写死的 `1.0.0` 改用 `SCHEMA_VERSION`。
该常量与安装校验共用 `CODEX_APP_SERVER_VERSION`，当前为 `0.180.0`；
只读运行实际安装程序的 `--version` 也返回 `codex-cli 0.180.0`。
握手继续严格核对名称、CLI 版本、平台和 CODEX_HOME；业务执行器及账本来源仍为 `codex`。

离线 peer 严格断言初始化名称和版本，保留 `pi_gui`、新增旧 `codex` 回执拒绝用例，
均要求 `handshake_mismatch` 且不发 `turn/start`。名称及版本分别先改夹具后运行正常
握手用例，各出现 1 个预期失败，再修改生产实现。版本同步后的最终命令为
`node --test tests/codex-interactive.cjs tests/codex-interactive-profile.cjs tests/codex-native-project.cjs tests/agent-native-host.cjs`，
共 87/87，失败、取消和跳过均为 0，退出码 0；未运行完整本地 `npm test`。

用户已授权星驰专项。2027-01-02T13:58:33Z 用真实 Codex 0.180.0、生产 profile、
Windows Job 启动器和协议模块，将只读取得的 `xingchi.config.toml` 与模型目录复制到
私有 TEMP，HOME、CODEX_HOME 等目录均指向临时目录，另建空项目，凭据仅继承既有
`XINGCHI_API_KEY`。回读确认实际端点为 `https://api.xingchiapi.com/v1`，
握手为 `codex-tui/0.180.0 … (codex-tui; 0.180.0)`，请求及流重试均为 0 后，
只调用一次 `session.turn`，使用 `gpt-6.1-sol`、low 档请求随机标记。
原生结果为 `completed`，回复去除首尾空白后与随机标记精确相等，未观察到错误通知。

脱敏证据位于 TEMP 的 `pi-codex-tui-client-check-149cac5abf4747f5b7027df4201807d2/result.json`；
记录的生产协议 SHA256 为
`d163935738d7e3d3c16fbc706b0c41bff4a9a83b19e5bf30043e02b5b4f149a8`。
Windows Job 清理 confirmed，活动进程 0，临时 CODEX_HOME 已删除；
原默认配置、星驰独立配置、模型目录的摘要以及空项目均未改变。
本次具备完整访问权限，临时目录环境不代表操作系统文件访问沙箱。
一个 turn 和关闭重试的配置回读也不代表逐包统计了 HTTP 请求数。

独立功能及安全/故障复审均为 Blocker 0 / Important 0。安全复审指出驱动最初仍继承
真实 HOME 等环境路径，已在真实执行前改为临时目录；生产原生环境继承规则未改。
新实测同时改变客户端名称、版本和 HOME 环境，不将成功归因为单一字段。
下节的历史失败保留。本次证明临时配置下的原生协议链路通过星驰准入；
GUI 仍不会自动选择 `xingchi.config.toml`，未在打包 GUI 中点击发送，也未重建桌面产物。
当前 PR 既有 CI 不覆盖这次差异，最终完整证明待新的精确 head CI。
回滚可恢复本节基线提交中涉及的三个生产及测试文件。

## 2027-01-02 Codex 客户端名称

按用户要求，在 `52a6fff592eb02bb6026aae88e76c5f97e7a23b7` 上将 app-server
初始化的 `clientInfo.name` 从 `pi_gui` 改为 `codex`，同时核对返回的
`codex/<CLI 版本> ` 前缀。保留原有 CODEX_HOME、平台、版本、账号、线程、
审批和沙箱校验；模型请求继续由原生 Codex 按自身 provider 配置处理。

先将离线 peer 改为只接受 `codex`，原实现的正常握手用例失败；修改生产初始化后通过。
新增同版本旧 `pi_gui` 回执的负向用例，确认返回 `handshake_mismatch` 且不发 `turn/start`。
作者运行 `codex-interactive` 51/51、`codex-native-project` 18/18、
`codex-interactive-profile` 10/10、`agent-native-host` 7/7，共 86/86，失败和跳过均为零。
日志与红绿记录位于下节所列 TEMP，文件名含 `codex-client`。
独立功能及安全/故障复审均为 Blocker 0 / Important 0。

上述 86 项使用临时目录和离线协议 peer。随后用户明确授权测试已配置的「星驰」。
首次误取默认 `config.toml` 中名为 `xingchi` 的提供方和 Magpie 模型目录，以
`gpt-6.3-astra` 请求本机 `127.0.0.1:3425` 后返回准确随机标记。用户指出星驰只有 6.1。
复核确认该次结果只证明本机入口可用，不能作为星驰直连证据；撤回此前“星驰链路可用”的结论。
保留原脱敏记录 `pi-codex-xingchi-4PRxxk/result.json`，不将 provider 名称回读当作远端归属证明。

正确独立配置为 `xingchi.config.toml`，模型 `gpt-6.1-sol`，端点
`https://api.xingchiapi.com/v1`，使用独立 `xingchi-models.json`。将其复制到私有 TEMP
的 CODEX_HOME，另建空项目，凭据仅继承现有环境变量，未复制原生登录文件。
生产 `createCodexProfile` / `createCodexInteractive` 与真实 Codex 0.180.0 的握手、
账号和目录均通过，但 low 档单轮问答失败，记录在 `pi-codex-xingchi-direct-liYWnd/result.json`。
随后用同一生产 profile、Windows Job 启动器和协议模块，加被动 stdio 观察复核：
`config/read` 的实际端点与上述 HTTPS 地址相符，原生错误为 `native_error`；
共观察到 6 次 HTTP 403 客户端类型限制（原生重试 5 次后终止），没有成功回复。
只保留状态码和固定分类，不保存原始错误或请求头，记录在
`pi-codex-xingchi-diagnostic-4iLMKp/result.json`。两次均确认原默认配置、独立配置、
模型目录及空项目不变，Windows Job 清理 confirmed、活动进程 0，临时 CODEX_HOME 已删除。

星驰直连兼容性本次验收失败：名称固定为 `codex` 和原生 app-server 执行不能保证通过
中转站准入。当前 GUI 跟随 Codex 生效的默认配置及 CODEX_HOME，不会自动选择独立
`xingchi.config.toml`；仅选择模型 ID 不会切换提供方或配置文件。本次未新增 profile
选择入口，未更改用户配置，未抓包核对远端完整 HTTP 请求头，未在打包 GUI 中点击发送。
未重建桌面产物，完整离线证明以 PR CI 为准。回滚可单独回退该客户端名称提交。

## 2027-01-02 PR #207 后续目录夹具修复

修复首批 CI 后，`52a6fff592eb02bb6026aae88e76c5f97e7a23b7` 的
[53289217428](https://github.com/HYJ1817/pi-gui/actions/runs/53289217428)
故障组继续运行到 `agent-platform-ui`，在旧目录夹具处失败。旧 `primary.probe`
只返回模型列表，缺少共享 discovery 当前要求的 `catalog`。本地先复现 19/20，
随后复用生产 `workbenchCatalog` 构造夹具，并新增精确 Codex 路由及选择成功断言，
保留原草稿、过期响应、分支、命令和回执隔离检查。

作者与独立审查者分别运行 `node tests/agent-platform-ui.cjs`，均为 20/20、0 skip；
独立复审 Blocker 0 / Important 0。此增量只修改测试和记录，不改生产目录契约，
不减少断言，不需要新增视觉验收。原失败保留，完整证明以最终 PR head 的 CI 为准。

## 2027-01-02 PR #207 CI 回归修复

Windows 主检出 `C:/pi-GUI`，分支 `fix/agent-providers-and-sessions`，修复基线为
`c226ff9904db484ba56955ca4645ff7e6df340af`。原 PR CI
[53285510097，attempt 1](https://github.com/HYJ1817/pi-gui/actions/runs/53285510097)
的 UI、安全、故障和 Runtime 组失败，其他三组、测试计划与 Electron 构建成功，CI gate 失败。
原失败记录保留，不能以本地定向结果代替完整 CI。

五套原始失败均已本地复现。本次仅修改测试和本段记录：

- Composer 与工作台分别仍期待旧名称「项目 Pi」和旧图标 `codex`；按本 PR 已采用的「Pi」和
  `codexBrand` 同步预期，保留模型身份、无障碍名称、键盘和 IME 断言。
- Stop 与浏览器 Stop 的 VM 缺少新增提供方更新装配依赖。补齐闭集 fixture，核对
  installer → updater → Agent platform 的对象身份；探测、安装或执行误入均直接断言失败。
- 协调结构断言要求协调守卫必须排在第一行，与新增的更新期间提前拒绝冲突。
  保留协调守卫断言，新增实际执行生产回调的回归，验证更新、协调、共享 admission、
  同库重叠、诊断缺失和路径/查询失败时仍拒绝执行。

作者复验 `node tests/<名称>.cjs`，10 套共 218 个用例通过，失败和跳过均为零：
`ui3-composer` 35、`agent-workbench-ui` 28、`stop-barrier` 28、`gui-browser-stop` 16、
`native-subagent-coordination` 12（另计 107 次断言）、`runtime-external` 15、
`agent-platform-http` 21、`agent-native-ui` 24、`primary-agent-chat` 32、`agent-native-host` 7。
日志位于本机 TEMP 的 `pi-gui-pr207-a2aab95dd91f42f1b85cf32bb9f377ab`。
两份交叉独立复审覆盖各自未编写的文件，Blocker 0 / Important 0；未减少断言或跳过失败场景。

没有改生产代码、请求头、权限、依赖或测试清单；本轮未调用真实模型、安装或更新 CLI，
未重建桌面程序。没有新增 UI 变化，因此未重复渲染专项。本地未运行完整 `npm test`，
最终完整证明以修复提交对应的 PR CI 为准，提交和运行身份在交付消息中记录。
回滚只需回退包含本段的测试修复提交，不涉及用户配置或会话数据。

## 2027-01-02 外部 Agent 首条问答和会话恢复

Windows 主检出 `C:/pi-GUI`，本地和远端 main 均为 `2ddc29d21843a320c4649b713c55d0844ad24dd4`，工作区另有未提交改动。基线 CI 53228272630 的成功结果不覆盖这些改动。按用户要求使用真实模型和打包版主聊天，项目、GUI 数据和窗口配置位于临时目录，外部 CLI 使用已有原生账号。未运行离线套件或完整 npm test。

final13 实测 Claude 和 Codex 回复后，输入框仍提示首条消息。重载后，未选中的外部会话显示「新会话」「未发送」。Gemini CLI 没有给出有效回执，界面却出现空会话引导和停止按钮。外部聊天的问答记录独立于 Pi 原生历史，侧栏、标题、引导和输入框现在按当前外部回合和回执显示，保留手动标题。重启后后台读取可见且已保留的外部会话，不启动 Pi。只缓存标题和状态。首次读取期间可能暂显默认标题。

| 执行器 | 实际发送与观察 |
| --- | --- |
| Claude Code、Codex | final15 通过各自原生 CLI 选择 `raccoon/sn-deepseek-v4-1-flash-1214`，分别收到「Claude OK」「Codex OK」。final16 重启后从同一条 Codex 会话发出第二条，收到「第二轮通过」。切到 Claude 再返回，保留两轮和原题。 |
| Pi | final15 使用本机网关的 `workbuddy/deepseek-v4.1-flash` 收到「Pi OK」，未复现同类问题。 |
| OpenCode | 将桌面版内置 CLI 2.6.6 临时复制为测试进程 PATH 中的 `opencode.exe`，使用独立数据库。默认模型返回 401，另开临时会话指定其目录中的 `opencode/deepseek-v4.1-flash-free` 收到「OpenCode OK」。未改变系统 PATH。未验证桌面版自动发现。 |
| Gemini CLI | 0.74.1 在主聊天没有可确认的回复，用同一启动参数单独运行也以 1 退出。只验证了「待核对」、禁止重发及恢复，未验证成功回复。 |

final16 在中文、DPR 1.5、默认字号下重开上述真实记录。宽窗 1320×882 深色和 700×600 浅色各核对上述四种成功、一种明确失败和一种待核对，共 12/12。核对顶栏和侧栏同名、空态消失、输入提示更新、发送和停止按钮状态。另确认第二轮等待和完成时，转圈与发送图标不重叠。独立源码复审提出的预览读取失败后重试、待核对被旧实时状态遮挡两项已修复并复审。未做全局视觉矩阵、跨平台或安装包验收。

本地入口 `.provider-settings-build-final16/dist-app/Pi GUI-win32-x64/Pi GUI.exe`，证据在同级 `dist-app/evidence/` 的 `results.json`、`verified-second.json`、`verified-*.png` 和 `codex-*.png`。受影响的 9 个打包前端文件与源码逐项比对一致。构建仍有 SEA 签名和 PDF.js 字体许可提示。需要对照改动前行为时可打开保留的 final13，使用独立数据目录。

## 2027-01-02 提供方重进和 Claude 配置模型

Windows 主检出 `C:/pi-GUI`，`main` 和远端 `2ddc29d21843a320c4649b713c55d0844ad24dd4`，含本轮及前轮未提交改动。基线 CI 53228272630（push、attempt 1、CI gate 成功）未覆盖本地改动。本轮只调整此页的读取和原生 Claude 模型目录，复用已有搜索框、平坦行、开关和反馈区域。[界面行为](agent-platform-chat.md)与[投影边界](security.md#智能体提供方目录)已同步。

原用例只验证默认值和别名，补入 22 项后，旧实现只返回其中与默认模型重合的 1 项。修复后只读核对本机 `.claude/settings.json`，以临时程序模拟版本与账户返回，经原生目录、设置列表及聊天选择映射核对，22/22 个名称与 ID 一致，含 3 个 `[1m]`。加上「跟随 CLI 设置」和三个别名，两处各 26 项。此项未调用真实模型，未读取 CLI 私有选项缓存，未验证 CLI 额外内置选项与本机配置逐行相同。临时核对脚本首轮模拟适配器缺少 id，被资格检查拒绝，补齐后通过。

| 检查 | 结果 |
| --- | --- |
| 目录及交互回归 | 修改前相关用例 7/7。新增测试首次复现模型缺失，两个缓存测试当时未有实现。开发中用 `node --test --test-concurrency=1` 运行 agent-interactive-adapter、agent-native-ui、agent-native-external、agent-native-host、agent-platform-http 共 90/90。修复复审发现后重新验证适配器 23/23、设置 24/24、ui3-model 92/92 和 modules 142/142。最后清除过期检查时间后设置 24/24。 |
| Chrome 159 | `node tests/agent-platform-chat-shell.cjs` 通过。Classic 中文深色、Runtime 英文浅色，1320×820 和 700×600，2 次原生续接，页面异常及读取超时均为 0。此轮开始后仅追加会话失效时清除旧时间的显示修正。 |
| 桌面版 | `node scripts/build-app.mjs --output-root C:/pi-GUI/.provider-settings-build-final11`，设置 `EMPTY_SESSION_ELECTRON_DIST` 指向该目录下的 `dist-app/Pi GUI-win32-x64`，运行 `node tests/empty-session-electron.cjs --packaged --workbench --native-menu`。启动 69/69，重启 11/11，主进程及所查资源匹配，原历史未变，两阶段进程已回收。 |
| 桌面实测 | 离线夹具 22 个选项，中文深浅主题、1320×820 和 700×600，DPR 1.5，字号 100% 和 125%。点击返回后重进，打包版从点击到首个动画帧回调 9.8 ms，该帧已显示 Claude 的 26 项，无加载态，模拟 CLI 发现日志没有增加。此为单次热读取，首次打开或过期后仍需探测。按名称搜到第 22 项，聊天菜单保留原始 ID，隐藏模型不影响别名，Pi 第 17 项仍可滚动并点击。 |

首次源码 Electron 长列表测试在滑杆检查处失败。原断言要求所有行同时位于菜单矩形内。改为逐行滚动并检查原有边界、列表可视范围和滚动位置恢复，保留滑杆命中和标签宽度检查，源码复验 80/80。独立功能和安全审查发现后台刷新抢焦点、失败丢失草稿和疑似凭据格式过滤不全，补充回归后两方复审通过。另清除会话失效后残留的检查时间。

证据目录 `.provider-settings-build-final11/dist-app/evidence`，含 `local-picker-counts.json`、`summary.json`、`result.json`、`prepare-providers-claude-reopen.png` 和 `prepare-providers-claude-search.png`。打包后端 SHA256 为 `212c254f724987ccd893c696ab96b6d2fc4a482b1c86566ec8b89a27fc0826f8`。Electron 外壳 SHA256 为 `3b38684392af43bcd14742a327e98de23dbba6a2846c1657196d1a506ff24a5c`。

未跑完整 npm test、在线模型、真实安装或发布。构建仍提示 SEA 签名及 PDF.js 字体许可待核。可重新打开前一版 final10。源码可从本轮 TEMP 副本 `pi-provider-cache-72e1d8a3586f4f54a89ee06a35fdb7fd` 恢复本轮涉及的文件并移除新增的 `public/agent-provider-discovery.js`。

## 2027-01-02 提供方长列表与全部更新

本地 `C:/pi-GUI`，`main` 与远端均为 `2ddc29d21843a320c4649b713c55d0844ad24dd4`，含本轮及前轮未提交改动。本轮对照同一 T3 检出 `ccc1feb15572c422fbdce26ba6077b91459cfd47` 的 ProviderInstanceCard、ProviderUpdatesAction 和 maintenanceResolver，复用仓库已有的 `update` 圆圈上箭头、按钮和确认框。滚动规则只涉及这一个两栏页面。更新来源和限制见[安全边界](security.md#智能体提供方更新边界)。

原测试只有两个模型。换用 17 个后，在 Electron 1320×820 实际滚轮操作前后，详情区的 clientHeight 和 scrollHeight 均为 798，外框可见高度为 639 且裁切溢出，末项开关纵坐标一直是 849.17，无法命中。改为限制内部滚动容器，窄窗使用设置页滚动。源码桌面重测 73/73。

| 检查 | 结果 |
| --- | --- |
| Windows Electron 44.4.3 打包版 | `node scripts/build-app.mjs --output-root C:/pi-GUI/.provider-settings-build-final10`，指定产物目录为 `EMPTY_SESSION_ELECTRON_DIST` 后运行 `node tests/empty-session-electron.cjs --packaged --workbench --native-menu`。正常沙箱，启动 66/66、重启 11/11，主进程与所检资源匹配，历史未变，进程已回收。 |
| 真实输入与显示 | DPR 1.5。宽窗 1320×820、100% 字号和窄窗 700×600、125% 字号各跑深浅主题。末项按钮分别从 y=849.17 移到 691.83、从 1284.71 移到 544.71。四组均由滚轮到达，命中后实际点击关闭再恢复。离线时不提供升级。替换更新接口返回值后验证两项图标、批量确认、逐项提交和 Pi 最后执行。 |
| Chrome 159 | `node tests/agent-platform-chat-shell.cjs` 通过。Classic 中文深色、Runtime 英文浅色，1320×820 和 700×600。实际点击单项后 Escape 取消、全部更新、执行中禁用、Claude 成功和 Gemini 验证失败。4 轮离线消息、2 次续接，页面异常和读取超时均为 0。首次检查使用窄窗隐藏的版本文字判定结果，超时后核实截图，改查列表 DOM 的版本并同时校验可见结果和剩余图标。 |
| 更新执行边界 | 模拟 registry 和安装器。另用临时目录里的 Node 子进程执行模拟 npm 及 Gemini CLI，固定参数更新后调用 `--version`，版本从 0.74.1 到 0.75.0，再次检查为最新。只读核对本机标准 Claude 独立安装、Gemini 与 Codex 的 npm 安装可识别。未联网升级、未向真实模型发消息。 |
| 定向回归与最后一次装配调整 | 调整前已完成上述 Chrome 验证及 agent-platform-http 21/21、agent-native-ui 21/21、agent-native-external 16/16、agent-native-host 7/7、pi-update 225/225、planner 144/144、codex-native-project 18/18。modules 首轮 141/142，发现跨目录依赖。改由 server.js 注入安装器和版本策略，保持原断言，复测 modules 142/142、HTTP 更新与安装器用例 3/3。装配增量独立复核通过，重建后完成上述打包版 77/77。 |

本地证据在 `.provider-settings-build-final10/dist-app/evidence` 的 `summary.json`、`result.json` 和截图。打包后端 SHA256 为 `2e70b187e4fef1ade56e0d9eff1f9a349195ddea5084201d4343f985b45b63a6`。Electron 外壳 SHA256 为 `3b38684392af43bcd14742a327e98de23dbba6a2846c1657196d1a506ff24a5c`。

高风险增量。独立功能复审发现更新中重开页面无法跟踪结果，修复后复审通过。独立安全和故障复审发现旧票失效、强刷竞态、Planner 反向互斥和安装缓存问题，修复并补充版本回读、错版拒绝及强刷失败用例，第三轮复审通过。未执行全量 npm test、真实安装、签名、发布或远端写入。构建仍提示 SEA 签名和 PDF.js 字体许可待核。回退可重开上版目录，源码可从本轮开始时的 TEMP 副本 `pi-provider-updates-6871262c1581444e934ee6b69401eca4` 恢复对应文件并移除本轮新增的三个更新模块。程序回退不改变已安装的 CLI 版本。

## 2027-01-02 智能体提供方页面与原生启动回归复验

Windows 主检出 `C:/pi-GUI`，基线 `2ddc29d21843a320c4649b713c55d0844ad24dd4`，含本地未提交改动。下面的旧记录描述当时各自的版本。本次对照 T3 Code `ccc1feb15572c422fbdce26ba6077b91459cfd47` 的 ProviderSettingsPanel、ProviderInstanceIcon、Icons 和 Pi、OpenCode 客户端图形。两栏与窄窗布局只用于此页，沿用共享设置行和开关。入口、账户摘要和本机模型偏好见[主聊天说明](agent-platform-chat.md)。

此前 Codex 原生项目用例只通过 3/18。模型目录函数引用了作用域外的 `home`，导致探测和启动失败。由持有已核验程序和目录的启动器在成功后返回这两个值。旧桌面夹具中 Codex 未安装，无法覆盖这个回归。本次同时检查了可用的离线 Codex、未安装分支和原生进程协议。Claude 本机设置只读比对了默认模型、自定义端点类型和 3 个别名，CLI 版本及登录返回均用离线模拟。未读取真实登录凭据，未调用真实模型。

| 实测范围 | 结果与证据 |
| --- | --- |
| 原生及 HTTP | `codex-native-project` 18/18、`agent-native-host` 7/7、`agent-native-external` 16/16、`agent-interactive-adapter` 22/22、`agent-platform-http` 18/18。套餐字段加入后另跑宿主 primary discovery 1/1，套餐只取已知枚举。 |
| 界面和主聊天 | `agent-native-ui` 19/19、`ui3-model` 92/92、`runtime-models` 115/115、`agent-conversations` 14/14、`agent-project-pi` 58/58、`primary-agent-chat` 32/32、`modules` 142/142。以上均由 `node tests/<名称>.cjs` 运行，各套件单独计数。 |
| Chrome 159 | `node tests/agent-platform-chat-shell.cjs` 通过。Classic 中文深色和 Runtime 英文浅色，1320×820、700×600，4 轮离线对话、2 次原会话续接，浏览器异常和读取超时均为 0。TEMP 下 `pi-platform-shell-Gk0vEH/evidence/result.json`。 |
| 桌面包 | `node scripts/build-app.mjs --output-root C:\pi-GUI\.provider-settings-build-final8`，指定其 `dist-app/Pi GUI-win32-x64` 为 `EMPTY_SESSION_ELECTRON_DIST`，执行 `node tests/empty-session-electron.cjs --packaged --workbench --native-menu`。准备 54/54、重启 11/11。主进程和所检渲染资源匹配，原始夹具历史未改变，进程回收已确认。检查了 1320×820 和 700×600、DPR 1.5、明暗与小窗 125% 字号，实际从设置隐藏和恢复模型，核对主菜单与当前会话。TEMP 下 `pi-empty-session-LgUFDk/evidence/summary.json`。两套截图及结果副本在本机产物目录 `dist-app/evidence`。 |

独立功能复审发现仅 Pi 工作树无法恢复隐藏项、跨提供方遗留输入错误、重复添加后仍隐藏、同名配置覆盖后误显移除，修复后复审通过。独立安全与故障复审发现父进程会话变量未清除以及 Claude 的 `[1m]` 后缀无法读取，修复后复审通过。后续套餐白名单增量由作者验证。首次源码桌面检查发生 Claude 探测超时，未确认根因。保留超时提示和 10 秒限制，独立复测 63/63，增加主菜单实际操作后的打包复测 65/65。新增测试曾因模拟初始化缺少版本、复制回调晚于销毁而失败，补全模拟帧和卸载保护后重验通过。

未执行全量 npm test、真实账号调用、安装或发布。本地构建仍有 SEA 注入签名警告与 PDF.js 字体许可待核。未变更启动授权和凭据存储，未提供账号或启动路径编辑。回退本轮可恢复改动前本地副本中的对应文件并另目录重建，旧版忽略新增模型显示偏好，保留用户配置和历史。未提交、推送或合并。

## 2027-01-02 智能体提供方读取真实配置

Windows 主检出 `C:/pi-GUI`，`main` 与远端基线均为 `2ddc29d21843a320c4649b713c55d0844ad24dd4`，以下验证包含本地改动。涉及原生账号通知、工作区归属和历史恢复，按高风险复核。入口和字段含义见[主聊天说明](agent-platform-chat.md)。

pi-GUI 误把 Codex 0.180.0 的同一账号路由就绪通知当成了账号变更，设置页也缺少项目 Pi 配置查询。原生 Codex 子进程现在排除父桌面会话的 IPC 和身份变量，保留原生配置。只对协议明确标记为 `workspaceRoutingReady` 的通知继续读取。其他账号变化仍终止本次探测。主聊天仅向设置页提供账户类型、模型、提供方、推理档位和服务层级等展示信息。

项目 Pi 按实际会话查询。未运行的普通历史仅允许空参数的 `primary.probe` 查看提供方，项目偏好由已有的工作区接口读取。此次改动没有为历史记录增加发送或选择权限。读取设置不会切换模型、发起会话恢复或修改历史。聊天自行恢复时，设置页等相同会话身份确认后重新查询。

| 验证范围 | 实测结果和本机证据 |
| --- | --- |
| 本机原生配置 | 在实际 Classic 页面读取并刷新，项目 Pi 返回 17 个模型、当前强度 high 和 5 个可用档位。Codex 目录返回 12 个模型。先后观察到 ChatGPT 和本机路由两种状态，最后一组原生 `account/read` 连续 5 次返回无需 OpenAI 登录。以当次 CLI 报告为准，不从已有账号文件推断。 |
| 本机 Codex 与桌面包 | 在 TEMP 的桌面副本直接打开既有会话的设置。使用已安装的 Codex 和真实原生配置，项目、Pi 与 GUI 数据使用临时夹具。无需手工刷新，账户类型、模型、提供方、强度、服务层级、可选档位和恢复后的 Pi 均符合预期，返回原会话。专项 7/7，TEMP 下 `pi-empty-session-CAEb3H/evidence/` 的 `summary.json`、`prepare-codex-config.png` 和 `prepare-pi-resumed.png`。 |
| 定向回归 | `node --test --test-reporter=spec` 运行 tests 下 codex-interactive、codex-native-project、agent-interactive-adapter、agent-native-ui、agent-conversations、runtime-models、ui3-model、modules、agent-project-pi、primary-agent-chat 共 10 个 cjs 文件，Node 汇总 206/206，0 跳过。日志为 TEMP 下 `pi-provider-final-6801c3adfd424d45a0207bc32b2c9141.txt`。另跑 `tests/agent-native-host.cjs` 7/7，覆盖 HTTP、原生驱动与离线 CLI 的 ultra 发送和回读。`tests/agent-platform-http.cjs` 仅筛选 `primary HTTP recovers only`，1/1。 |
| 浏览器实际渲染 | `node tests/agent-platform-chat-shell.cjs` 通过。Chrome 159.0.8154.113、DPR 1，Classic 中文深色和 Runtime 英文浅色，1320×820 及 700×600。验证 Codex 字段、Classic 读取失败再刷新、Runtime 配置和两栏底部滑杆。125% 字号下检查八档文字，选中默认和末档时均无裁切。离线对话 4 轮、原生续接 2 次，无浏览器异常和读取超时。TEMP 下 `pi-platform-shell-Unq1Qz/evidence/` 的 `result.json` 和 30 张原始截图。 |
| 打包回归 | `npm run build:app -- --rebuild` 重建 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`。Electron 44.4.3，正常沙箱，1320×820、DPR 1.5。驱动 `--check-safety` 语法 2/2、安全检查 15/15。`node tests/empty-session-electron.cjs --packaged --workbench --native-menu` 在临时副本使用离线夹具，准备 24/24、重启 11/11。主进程与渲染资源匹配，切换 Pi 模型后设置页读到新值，原生历史未改变。TEMP 下 `pi-empty-session-gPJPlY/evidence/` 的 `summary.json` 和 `prepare-project-settings.png`。 |

独立功能复核 `pr206_functional` 指出 Classic 没有重新查询、草稿缓存、项目归属和多档文字裁切问题，均已修复并增加回归。安全及故障复核 `pr206_safety` 核对了账号变更与历史读取边界，复现的空 API Key 和失效模型偏好告警丢失已修复并复验。两人复核末次增量都指出恢复失败会持续显示正在恢复。已复现并修正，定向覆盖恢复早于或晚于目录返回、失败退回未运行状态和监听注销。最后一次提示修正由作者验证。

保留失败记录。早期桌面检查暴露历史未启动时提示未打开项目、恢复时旧查询失效及临时持有者未绑定会话的问题。曾按早先的 ChatGPT 状态断言失败，直接核对原生 CLI 后按实际路由复验。浏览器首轮在菜单打开后切换字号触发正常关闭，改为关闭、调字号后重开并检查每个档位。早期中断运行不计通过，以上列出完成的重跑结果。

放大检查 `pi-platform-shell-FfmTaV/evidence/primary-A-codex-scaled.png` 发现英文 Default 被截断。原有 scrollWidth 断言未发现按钮内边距占用的空间。实测选中文字需要 47.375 CSS px，内容宽度仅 45.75 CSS px。仅取消密集档位的水平内边距，保留双栏、滑杆位置、字号和轨道宽度，内容宽度增至 49.75 CSS px。新增按实际字形宽度检查所有标签的断言。英文 700×600、125% 字号初始和选中末档两张图在 TEMP 下 `pi-platform-shell-Nx2r0M/evidence/`。初次临时截图目标在夹具目录外被驱动拒绝，改用本次临时目录后通过。

最后重建后有一次桌面重启检查超时。与另一个 Electron 专项时间重叠，`pi-empty-session-njt7qC/evidence/restart.json` 中仅有 blur，未记录到目标点击。准备阶段通过 24 项，重启阶段通过 10 项、失败 1 项，驱动另计阶段失败。未改代码或断言，同包单独重跑 35/35，记录到点击和展开。

按用户要求未运行 `npm test` 或等价全量分组。未向真实模型发送消息，未核验计费、其他平台或安装升级。构建仍有 PDF 预览字体许可待核和 SEA 注入签名警告。此次无数据迁移，回退可用基线代码重建桌面目录，保留用户配置、会话和账本。未提交、合并或发布。

## 2027-01-02 主聊天模型菜单与底部推理滑杆

本次在 Windows 的 `C:/pi-GUI` 验证，基线为 `main` 的 `666d37c71ca87762bf3465bed4bbc0c6aed7db16` 加本地未提交改动。下方旧工作树的记录仅对应各自当时的版本。

依据用户圈注的文字截断截图和[输入区合同](composer-ui.md#模型-provider-折叠与思考档位同步)，移除额外档位按钮，恢复来源、模型两栏和下方原有 Notch Slider。`public/ui3-model-picker.js` 让已选外部模型复用同一轨道、刻度、键盘、拖动与焦点机制，`public/chat-agents.js` 在菜单关闭时使本次目录失效。`public/composer.js` 和 `public/runtime-picker.js` 共用档位徽标，跨入口规则已同步到[全局 UI 规范](ui/design-system.md)。模型的「跟随 CLI 设置」与强度的「默认」分别省略模型和强度参数。

| 验证 | 证据 |
| --- | --- |
| 浏览器实测 | `node tests/agent-platform-chat-shell.cjs`，Windows Chrome 159.0.8154.113，DPR 1。Classic 深色中文和 Runtime 浅色英文各测 1320×820、700×600 和窄窗 125% 字号加减少动效，六组滑杆均完整，模型和发送按钮同行。Tab、End 选择 max、Escape 回焦、重开后拖到 low，拖动期间徽标未变，松手后更新。离线发送 4 轮、原生续接 2 次，浏览器异常 0。TEMP 下 `pi-platform-shell-Gfl3lg/evidence/result.json` 与 20 张截图，滑杆图名含 `-claude` |
| 离线定向检查 | `ui3-model` 91/91、`agent-project-pi` 58/58、`ui3-composer` 35/35、`agent-native-ui` 7/7、`agent-native-attachments` 9/9、`agent-platform-ui` 20/20、`primary-agent-chat` 32/32、`runtime-models` 114/114、`modules` 142/142。原始日志在本机 TEMP 的 `pi-model-picker-2aee5d4b36d04d99895ba50c92662f3c`。Electron 驱动语法 2/2、安全检查 15/15 |
| 桌面产物 | 在主检出执行 `npm run build:app -- --rebuild`，入口为 `C:/pi-GUI/dist-app/Pi GUI-win32-x64/Pi GUI.exe`。运行 `node tests/empty-session-electron.cjs --packaged --workbench --native-menu`，在 TEMP 副本加载生产 main、后端与渲染器，使用离线 Pi 和模拟 CLI 目录。主进程与渲染资源匹配，prepare 22/22、restart 11/11，先前历史未改变 |
| 打包菜单实图 | TEMP 下 `pi-empty-session-rA3poV/evidence/` 的 `prepare-native-menu.png` 和 `prepare-native-max.png`，报告为 `summary.json` 与 `prepare.json`。1320×820、DPR 1.5、深色中文，菜单宽 420 CSS px，轨道约 398.7 CSS px。点击 Opus 后六档文字完整，点击 max 后仍在原会话，重新打开保留勾选，可以切回项目 Pi |

独立审查 `slider_review` 首次复现 Codex 已选档位从目录消失时误标默认，另指出混合搜索保护和旧文档问题。已修复并复核。当前档位失效时可以显式重置，检测时不会改写用户选择。Classic 窄窗放大字号时发送键换行也已修复，复审未发现新的阻断或重要问题。

保留失败记录。首次横排按钮的旧版专项虽然通过，却遗漏了真实档位文字裁切。已增加逐项文字宽度、滑轨命中、两栏结构和底部位置检查。误用 `--help` 启动默认源模式时，旧断言把已持久化的 GUI 草稿当成原生历史，失败见 TEMP 的 `pi-empty-session-lO9G3s/evidence`。本次按工作台模式分别核对草稿身份和三项原生会话引用。浏览器首次验证中，驱动强制居中已可见的触发器，Runtime 容器回位 316 CSS px 后按契约关闭弹层。改为按需滚动并断言位置稳定，保留生产滚动关闭行为。Classic 修复换行的首版使短名称按钮移位 31 CSS px，被同一断言捕获后用内容宽度约束修正。

本次未运行 `npm test` 或等价全量分组，未调用真实模型，未验证安装升级或其他平台。构建提示 PDF 预览内置字体许可仍待核对，未做发布。历史全量中断与首次失败记录见下文。

## 原生项目权限修复

2027-01-01，工作树为 C:/pi-GUI-chat-agents。当前入口沿用 Classic 和普通 Runtime 的原输入框、项目上下文及消息时间线。

基线为 `900f14e639d3f798c70270488c1a6c7c6874dea9` 加本地未提交改动，分支 `feat/chat-agents`。原生主聊天的现行行为见[功能说明](agent-platform-chat.md)。Codex、Claude Code、Gemini CLI、OpenCode 使用当前项目 cwd、原生 HOME、登录和配置，开放各 CLI 的最大文件、命令、技能与 MCP 权限；原有只读委派仍保留自己的隔离与确认。切换、原生续接、Stop、送达未知和命令重放继续按原会话归属处理。

新增原生项目、host、外部驱动、选择、附件和并发回归均接入 `test:agent-platform`，canonical 清单为 525 个叶命令、7 组。浏览器和本机已装 CLI 专项单独执行。

独立审查由 `functional_review`、`security_review` 两个上下文完成，`ui_acceptance` 另做实际渲染检查。第一阶段发现 Blocker 1 / Important 4，均已复现、修复并复核；后续真实模型预检又发现并修复 Important 2，本轮去重累计为 Blocker 1 / Important 6。两份审查重复报告的旧 Key 问题只计一次：

- 原生子进程继承宿主浏览器令牌或私有代理：两类 profile 复用 `scrubInternalEnv`，覆盖内部键大小写与私有代理，同时保留原生账号和普通代理。模块边界精确允许该共享叶子原语。
- 旧隔离 Key 覆盖原生账号：完整权限路径不再传入或应用旧专用 Key，只读路径保持原行为。
- 附件问答自动向另一执行器或 Pi 交接：原生与外部轮次统一排除带 `pi-file` 文件正文的完整问答。
- Codex 的 1 MiB 输入与 512 KiB 传输队列不一致：原生收发及 ACK 前通知预算计入最坏六倍 JSON 转义，发送前拒绝为 `not_sent`，实际写入错误仍为 `unknown`；只读限制保留。
- 外部 Agent 先启动会阻止普通 Pi：补齐 shared 租约反向启动路径，双顺序回归通过，旧独占、维护与清理门控保留。
- 原生外部模型 ID 被旧隔离规则拒绝：主聊天目录、选择和前端统一使用有界原生模型 ID 校验；原只读隔离规则保持独立。两条新增反例先失败、修复后通过。
- Codex 配置模型未出现在内置 `model/list` 时无法选择：仅原生完整权限目录通过公开 `config/read` 读取当前 cwd 的生效模型，只投影校验后的模型 ID，保留内置列表。两条新增反例先失败、修复后通过；真实预检从不可选变为可选。

| 本轮证据 | 实测结果 |
| --- | --- |
| `npm run test:agent-platform` | 41 个叶命令全部通过，退出码 0；其中 39 份 Node 汇总共 719/719 用例，0 失败、0 取消、0 跳过；另两套使用自定义断言 |
| 四套缺陷与边界组合：native chat、runtime external、native external、primary | 63/63，0 失败、0 跳过 |
| 最终 Codex 协议、原生 driver、生产 host 组合 | 65/65，0 失败、0 跳过；含 600,000 字节、1 MiB 六倍转义、ACK 前完整回显、历史、下一轮、跨 Agent 续接、Stop 和原命令重放 |
| 附件、Runtime、普通会话、模型菜单、primary UI、模块、smoke、CI 清单组合 | 首次模块边界因新增共享原语失败，其余通过；精确登记原语后 `modules` 139/139。附件 82/82、模型菜单 82/82、smoke 1385/1385；不合并自定义断言与 Node 用例计数 |
| `agent-platform-chat-shell` | Chrome 159.0.8154.113；Classic 深色中文、Runtime 浅色英文，各 1320×820 和 700×600，DPR 1、字号 100%；4 次完成回复、2 次原生续接、14 张截图、20 条证据记录，JS 异常 0 |
| `agent-native-ui`、`agent-native-attachments` | 14/14；附件状态来自 JSDOM，不能作为真实浏览器附件操作证明 |
| 已装 Claude Code 2.1.358.0、Gemini CLI 0.74.1 | 每家 3 次 localhost 合成 API 请求，TEMP 内真实读取、写入、命令、工具回环、原生续接与 guardian 清理通过 |
| 已装 OpenCode 1.15.11 | 未运行。预检发现空配置会自动安装 `@opencode-ai/plugin`，本机没有可直接离线预置的完整资源；未启动、0 请求，未下载或安装依赖。其离线驱动回归已运行 |

整组执行期间仍有源码修复，因此以上采用整组执行加最终受影响增量补验的累计证据口径；不将其表述为冻结源码上的单次完整 `npm test`。最后的 Codex 65/65、缺陷与边界 63/63 和模块 139/139 已覆盖对应最终修复。

第一阶段原始日志保留在本机 TEMP 的 `pi-native-final-f20641947837437cbe9355dfe3c818e0`；同目录 `source-manifest.json` 保存该阶段 43 个变更源码与测试文件的逐文件 SHA-256，摘要 `bb3fe2b486952a4057fb56558ef62eb64a311e476996661729cb7a4b7b33a903` 只对应两项模型修复前的状态。浏览器证据在 `pi-platform-shell-xUWG2F/evidence/result.json` 及同目录截图；一次 `reply A` 的 CDP 读取超时后仅重读观察成功，没有重发请求或点击。CLI 专项日志在 `pi-native-cli-review-095f852285284bb48843762a60c9367e/installed-cli.log`。Codex 大输入红绿记录在 `pi-codex-input-fix-9c4aec01a0844c8c9fc6664c3b6d468f.json`：首批 4 失败、3 通过，修复后 7/7；早回显先失败再通过。环境与附件新增反例先 3/3 失败后 3/3 通过，并发反序先失败后通过。没有删除或跳过失败断言。

### 真实模型专项

用户明确授权使用 WorkBuddy 和小浣熊，验证通过本机既有 Magpie 0.1.8185 网关进行。使用生产 HTTP router、primary、账本、chat-host、真实原生 CLI 和 guardian；Pi 父会话与分支归属使用 fixture，因此这不是完整产品真实 Pi 父会话或桌面端到端证明。项目、写入、CLI 会话和本次覆盖配置均位于唯一 TEMP，未修改用户真实项目或原生账号配置，未下载依赖。

| 执行器 | WorkBuddy `deepseek-v4.1-flash` | 小浣熊 `sn-deepseek-v4-1-flash-1214` |
| --- | --- | --- |
| Codex 0.180.0 | 读写、命令、重放、重启续接通过 | 同左，另通过原文件附件读取和真实 Stop |
| Claude Code 2.1.358.0 | 读写、命令、重放、重启续接、原文件附件读取、真实 Stop 通过 | 读写、命令、重放、重启续接通过 |
| Gemini CLI 0.74.1 | 读写、命令、重放、重启续接通过 | 同左，另通过原文件附件读取和真实 Stop |

六个成功组合均核对随机文件内容、合法 JSON 写入、真实命令和精确 cwd，重放不新增派发；关闭后重建 host，以原生 session 续接并复述只在首轮出现的随机内容。三项附件专项由模型实际读取 `<pi-file>` 指向的原文件，不作为浏览器上传证明；Stop 在长命令实际开始后发出，确认原命令中断、租约归零、完成文件不存在，重放不再派发。所有成功组合 cleanup confirmed，Codex Windows Job 活动进程为零。

完整尝试为 8 次、成功 6 次、失败 2 次。保留的首次失败分别是模型经 shell 引号生成了非法 JSON，以及 TEMP 驱动遗漏外部原生 ID 包装而误计恢复事件；修正验证驱动并重跑后成功，未为此修改生产源码。证据根为 `C:/Users/21022/AppData/Local/Temp/pi-native-model-quality-58d1fa5d01634b7eae9a322e9e3849f7`，每次尝试有独立 `report.json`；目录内另保留模型目录修复的红绿日志和 Codex 公开 schema。

### 完整 canonical 与最终产物

实际执行 `npm test`（含 pretest），canonical 清单 525 个叶命令、7 组。首轮耗时 2287.97 秒、退出码 1：前 285 叶成功，第 286 叶 `agent-platform-http` 失败，后 239 叶未执行；104 份 Node 汇总为 2590 tests、2588 pass、1 fail、1 skip，另有自定义套件的环境资格跳过。失败位于同路径替换用例的 `submitManual` 前置写入，返回 `privacy_unavailable`，尚未执行目录替换，不能据此认定替换失效逻辑有缺陷。日志与 `canonical-result-reviewed.json` 位于 TEMP 的 `pi-native-canonical-4c1be17071c14b5187384fa0fee01a99`。运行期间有 8 文件因两项模型修复漂移；独立比较见 `source-drift-reviewed.json`，原 wrapper 的空漂移字段无效，保留未覆盖。

该失败用例原样聚焦重跑 1/1 通过；随后原叶完整 18/18 通过，未修改源码。ACL helper 将非零退出和超时统一映射为同一错误，首次没有保留内部诊断，故只能记录为未复现的 ACL 检查瞬态，不能认定具体超时原因。前缀受模型目录改动影响的 `ui3-model` 已补验 82/82。后续恢复序列按 canonical 生成并从第 286 叶执行；用户随后明确“npm test别跑”，即停止恢复及等价全量补跑。恢复第 286–290 叶全部通过，第 291 叶刚启动即中断，第 292–525 叶未执行，累计唯一通过叶为 290/525；中断不计为用例失败。恢复证据在 TEMP 的 `pi-native-canonical-recovery-fKkfrk`。首次失败、恢复和中断均保留，完整 canonical 未通过，不再重跑。

两项模型修复由独立上下文 `final_increment_review` 复核，Blocker 0 / Important 0，未发现可证实的阻断问题；公开 Codex schema、完整权限与只读分流、配置投影以及前后端模型 ID 校验已检查。实际执行 `codex-native-project`、`codex-interactive`、`agent-interactive-adapter`、`agent-native-ui` 四套定向测试，85/85 通过，失败、取消、跳过均为零，退出码 0。日志位于 TEMP 的 `pi-native-increment-review-34d7ce4ff0da415eb0a9752bc240b7f7/targeted.log`。该次执行早于用户停止全量测试的指令。

最终源码清单位于 TEMP 的 `pi-native-push-final-3fe7428cd8dc4edeafe900a6f58ea72e/source-manifest.json`，含 43 个变更源码与测试文件，不含文档；按排序后的 `path:sha256` 以 LF 连接计算摘要为 `e3f60c20582cd8f39992f0ff7b45b7c3e03539a40b78704c8eb7baf73f6ea281`。

最终候选已离线执行 `build:app -- --rebuild --output-root <唯一 TEMP>`，退出码 0。使用本机已安装锁定版本的依赖和已核对官方 SHA-256 的 Electron 44.4.3 ZIP，没有安装依赖、改版本、签名或发布。实际 EXE 为 `C:/Users/21022/AppData/Local/Temp/pi-chat-native-desktop-final-16972528033c4b808bd14febc087a15e/dist-app/Pi GUI-win32-x64/Pi GUI.exe`，所在目录可整体运行；同根保留 `build.log`。

首次最终包尝试在唯一 TEMP 观察副本中加载字节未改的生产 main，正常启动 backend；`production-entry.json` 记录 healthApp=`pi-gui`、版本 1.3.0、sandbox=true、contextIsolation=true、nodeIntegration=false、noSandbox=false。包内八个受影响前端文件逐一与源码哈希相符。但 localhost fixture 导航后的首个页面就绪观察超时，预定 16 组菜单矩阵实际完成 0 组，不能称该次包渲染验收通过。驱动退出码 1，Electron 自有进程退出码 0、未强制终止；失败保留在同根 `desktop-evidence-1798811845857/result.json` 和 `desktop-close.json`。未据此修改产品或放宽断言，也不将早期浏览器证据冒充该次最终包矩阵。

精确基线 CI [53118029428](https://github.com/HYJ1817/pi-gui/actions/runs/53118029428) 为 `workflow_dispatch`、基线 HEAD，7 组、Electron build 和 CI gate 均成功；它不证明本次修复。完整 canonical 按用户要求停止，因此总体代码验收仍有未验证项。OpenCode 真实模型、完整桌面真实模型端到端、安装升级及其他平台未验证。开发与独立审查结论不代表允许合并或发布。

### 最终打包菜单补充重验

在补齐离线 Pi 的第二个模型夹具后，按当前工作树重新执行了 `build:app -- --rebuild`，并对新包运行 `node tests/empty-session-electron.cjs --packaged --workbench --native-menu`。这次重验不是首次超时的重复标记，实际加载的是新构建包，源码与包内主进程、前端资源逐一核对通过。

| 项目 | 结果 |
| --- | --- |
| 构建 | `build:app -- --rebuild`，退出码 0 |
| 菜单与会话验收 | prepare 20/20，restart 11/11，合计 31/31 |
| 原生菜单 | 完整权限、Opus、Max 推理档位、无隔离 Pi |
| 项目 Pi | 第二个离线模型可选，原生回读后保持原 Runtime 会话 |
| 安全运行时 | Electron 正常 sandbox、contextIsolation，进程清理 confirmed，残留 0 |
| 最新 EXE | `C:/Users/21022/AppData/Local/Temp/pi-chat-native-desktop-recheck-a3d515ec72fd4f1f88db95725f63f070/dist-app/Pi GUI-win32-x64/Pi GUI.exe` |
| 截图与报告 | `C:/Users/21022/AppData/Local/Temp/pi-empty-session-yYhOjZ/evidence/summary.json` 及同目录 PNG |

本地完整 `npm test` 仍按用户要求未运行。首次 canonical 失败和中断记录保留，不能用本次打包专项替代完整 canonical、其他平台、安装升级和 OpenCode 真实模型验证。

从此工作树执行 `npm start`、`npm run app`，或运行上述本次重建的 EXE，才会使用本次代码；主检出与旧桌面产物不自动更新。回退时先停止派发、核对原命令与进程清理，再设置 `PI_GUI_CHAT_AGENTS=0` 并重启以使用项目 Pi；保留 `agent-primary` 和原生 CLI 会话数据，不以删除记录处理未知送达。用户已授权提交与推送 `feat/chat-agents`，未授权合并、Tag 或发布。交付 SHA 以包含本报告的交付提交为准，可由 `git log -1 --format=%H -- docs/agent-primary-acceptance.md` 定位；实际 SHA 与推送结果在交付消息中记录。

## 早期主聊天验收范围

### 已交付

- 模型菜单直接按 Agent 和模型选择项目 Pi、Codex、隔离 Pi、Claude Code、Gemini CLI 和 OpenCode。选择只改变下一条消息的执行者，保留当前输入草稿，不打开第二个聊天编辑器。
- 外部执行器在发送前展示确认页，使用核实后的文本历史和材料。工具禁用，附件不支持时保留草稿。运行中的请求、迟到回执、未知结果、清理失败和停止均按原命令归属。
- 外部问答投影回原时间线。切回 Pi 时只附加未接收的已完成问答。Pi 原生用户回显仍保留 wire text，页面和复制操作使用精确核实的用户原文。
- 外部选择和问答存放在 agent-primary。项目草稿首发外部 Agent 后不会被空草稿回收。首次 Pi 发送须以实际原生用户记录证明接续。
- 设置里的“智能体提供方”列出项目 Pi、隔离 Pi 和外部 CLI。显示开关只是本机菜单偏好。外部 CLI 启动设置由宿主环境管理，不在页面开放密钥、命令参数或权限编辑。

### 验证结果

| 检查 | 结果 |
| --- | --- |
| node tests/agent-primary.cjs | 27/27 |
| node tests/primary-agent-chat.cjs | 23/23 |
| node tests/agent-platform-http.cjs | 18/18 |
| node tests/agent-platform-ui.cjs | 20/20 |
| node tests/agent-project-pi.cjs | 57/57 |
| node tests/ui3-model.cjs | 82/82 |
| node tests/agent-workbench.cjs | 33/33 |
| node tests/runtime-conversation.cjs | 540/540 |
| node tests/ordinary-session-runtime.cjs | 53/53 |
| node tests/model-fallback.cjs | 100/100 |
| node tests/smoke.cjs | 1385/1385 |
| node tests/modules.cjs | 139/139 |
| node tests/stop-barrier.cjs | 28/28 |
| node tests/gui-browser-stop.cjs | 16/16 |
| node tests/agent-platform-chat-shell.cjs | Chrome 159，Classic 与 Runtime，主聊天链路通过，errors=[] |
| node tests/agent-collaboration-browser.cjs | Chrome 159，主聊天协作面板、角色、委派、团队和设置链路通过，errors=[] |
| node tests/agent-platform-shell.cjs | Chrome 159，旧工作台专项迁移到主聊天的协作面板，四组布局共 28 个检查点，errors=[] |
| node tests/agent-platform-shell.cjs --quote | Chrome 159，包含错误引文保留输入与纠错，30 个检查点，errors=[] |
| node scripts/run-test-group.mjs --validate | 519 canonical leaves，7 组 |

Chrome 证据保存在本机临时目录 `C:/Users/21022/AppData/Local/Temp/`。各目录的 `evidence/result.json` 与截图同放。测试使用 Windows Chrome 159.0.8154.113 和离线 HTTP fixture，不调用真实模型。

- `pi-platform-shell-YG1hvB` 覆盖 1320×820 深浅主题的 Classic 和 Runtime、同一输入框切换、原聊天回显、Pi 回切和 760px 设置页。两次确认后的 CDP 状态查询超时，仅重读状态，没有重发命令。
- `pi-platform-shell-X9zZpm` 覆盖协作面板、角色、邀请、委派、团队和设置。
- `pi-platform-shell-MUO7hg` 覆盖 1320×820 和 700×600、中文和英文、主题切换、授权恢复和撤销。浏览器截图证明这些可见场景，断线、重连和故障恢复另由定向测试证明。
- `pi-platform-shell-dCO1qT` 额外核对团队引文不匹配时保留表单、焦点回到错误字段、服务端成员仍为待提交。

### 复审与失败记录

风险等级为高。Mill 和 Ampere 分别做故障与功能静态审查，测试由开发者运行。复审覆盖首次 Pi 启动或拒绝后的接续、原生工作树发送、草稿预留撤销、停止与重放、清理重试、恢复卡片、选择保存、断线重连、长消息回显和搜索历史归属。保留原生会话身份、分支和命令校验。没有新增通用 UI 规则或依赖。

开发期间浏览器首跑曾因 fixture 历史不完整、主聊天追底和交接轮次错误失败。一次协作浏览器首跑在切换面板时读到尚未就绪的草稿。旧工作台脚本曾因调用数偏差、已移除的聊天页签、焦点变化、重新打开已授权草稿的确认及页面加载超时失败。现按真实委派读取和授权恢复流程断言，检查不存在独立聊天页签，按键前重新明确焦点。对加载超时只重读页面就绪条件。以上三项浏览器专项分别重跑通过。

[90926812 的 CI](https://github.com/HYJ1817/pi-gui/actions/runs/53113538050) 中 runtime 与 ui 失败，其他五组、测试清单和 Electron 构建通过。修正模型菜单回读刷新、无可用模型标签、发送动画时序和旧入口断言。修复期间还出现过 Classic 无分支时附件未发出或来源栏缺失、测试使用未声明的 UUID 函数、遗漏新增交接标记、重复挂载的测试监听器未释放。已分开验证真实关闭事件与丢失事件后的重连快照。没有通过跳过失败用例降低覆盖。

### 未验证范围

没有使用真实账号或付费模型，没有验证其他操作系统、安装包或打包桌面的实际聊天，也没有重建本机 EXE。Grok Build、Antigravity、外部推理档位及可编辑的提供方启动设置未接入。没有执行本机全量 npm test。完整分支 CI 以最终提交对应的 GitHub Actions 记录为准。没有合并、发版或创建 PR。
