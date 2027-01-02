# 主聊天 Agent 接入验收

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
