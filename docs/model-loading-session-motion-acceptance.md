# 模型加载与会话运行状态验收材料

四项功能已实现；最终正常沙箱 Windows 打包产物的 full-motion 矩阵 37/37、closeout 矩阵 18/18，定向回归和独立功能/故障/UI 复审通过。完整 canonical 由 [PR #139 的精确 HEAD 检查](https://github.com/HYJ1817/pi-gui/pull/139/checks)判定；最终交付消息固定实际 head SHA、run ID 和各 job 结论，不以本地定向通过替代它。

- 目标与范围：优化模型读取和切换；新草稿预先展示模型偏好；真实执行步骤原位浮字；侧栏真实运行会话双星。计划见 [model-loading-session-motion-plan.md](model-loading-session-motion-plan.md)。
- 身份：before HEAD `6a02a5e6e1642cf05df8371a4b73d11583e664b5`（PR #137 已合并）；本轮整改起点 `77f09d80deb4913ca43538f26de1a77a64ea7629`；分支 `feat/model-loading-session-motion`；工作树 `C:\Users\21022\.codex\worktrees\model-loading-session-motion\pi-GUI`。
- after HEAD：生产实现起于 `5b061f9f0f68980db4c6b4a1b6e9ed1a03f1c4a4`，本轮又修复了首发重试、owner replacement、trust 未知预览与模型/档位竞态；最终行为提交以本文件所在分支的 HEAD 为准。包含本报告的交付提交用 `git log -1 --format=%H -- docs/model-loading-session-motion-acceptance.md` 解析；最终 PR HEAD 与 CI 在交付消息固定。
- 风险：按 [REVIEW.md](../REVIEW.md) 取高风险，涉及模型命令确认、首发前置校验与会话 owner 隔离；UI 动画只消费现有状态，不新增执行通道。
- 未交付：其他模型/Provider 功能、Pi 本体改造、真实安装升级、外部供应商性能资格、合并和发布。

## 根因、修改与边界

基线 `public/runtime-models.js` 的 `readback()` 先等待 `get_state`，再并行读取目录与思考等级；每次普通切换都重读完整目录，重复 refresh 还会使旧读取失效。草稿没有原生 owner 时没有可用模型元数据，模型弹层的 `onOpen` 才触发补读，默认显示依赖用户打开选择器。改动沿用既有 Runtime Registry、模型控制器和统一弹层，没有新增第二套会话事实源。

实际根因分开记录：**新会话不读取模型**不是 Pi 没有默认模型，而是草稿阶段没有 owner，前端模型控制器只能读取 owner entry，首次显示要等模型弹层 `onOpen` 才补读目录；现在新对话挂载即通过 server 的 captured project scope 读取投影，但不启动 Runtime、不落空会话文件。**模型读取慢**来自 `get_state` 之后的串行目录/档位读取、每次普通切换重读完整 `get_available_models`，以及 refresh 互相失效；现在同一 owner/scope 的在途读取合并，写入收到匹配原生 response 后并行回读 state/levels，普通切换复用有效目录，只有配置/认证/目录失效时才刷新。当前模型与档位始终以对应 Pi 会话的原生回读为准，缓存不视为设置成功。

| 交付 | 主要文件 | 最终行为与保护 |
| --- | --- | --- |
| 模型读取与写入 | `public/runtime-models.js`、`public/rpc.js`、`public/thinking-availability.js` | 同 owner 的 refresh 合并；模型/档位写入串行，等待匹配原生 response 后并行回读 state/levels。有效完整目录跨普通切换复用，配置/认证/重载使其失效；catalog epoch 防止在途旧目录重新变为有效。 |
| 草稿模型预览与首发 | `server/draft-model-options.js`、`server/project-config.js`、`server/provider-auth-sdk.js`、`server/router.js`、`server.js`、`public/api.js`、`public/runtime-conversation.js` | 使用 captured conversation/workspace/epoch/owner，异步读取后重验作用域；草稿挂载即准备目录。缓存绑定 launch identity 与 models/auth/settings 文件指纹，有效期 60 秒。只返回现有 worker 白名单投影，用户选择优先，保留草稿、焦点和输入。项目模型相关设置存在但 trust 未知时，隐式预览保持 unknown；显式 GUI/CLI 选择继续显示并作为必须确认的 override。 |
| 模型交互反馈 | `public/composer.js`、`public/runtime-picker.js`、`public/ui3-model-picker.js`、`public/ui3-model.css` | 移除重复读取过程文字，保留错误、禁用及 unknown/error 区分。原生 read pending 时 chip/pop/list/think 四处暴露 busy；候选仍以 Pi 回读为准，Notch Slider 曲线、时长及拖动参数保持原样。 |
| 当前执行步骤浮字 | `public/thinking-float.js/css`、`public/messages.js`、`public/tool-view.js`、`public/execution-timeline-view.js`、`public/approval.js` | 装饰真实思考摘要、工具动作/摘要、P5 活动与原生当前子任务的原文字；字素增量复用节点，保留选择、截断、展开、链接、详情与滚动锚点。只动文字；串行跟随当前步骤，真实并行工具可分别播放。完成、失败、取消、暂停、审批、历史及离开视图立即静态，删除输出尾部独立「思考中」。 |
| 侧栏双星 | `public/ui/session-orbit.js`、`public/sessions.js`、`public/app-shell.css` | 原 activity owner 驱动右侧 16px 双点，删除重复旧左点和可见「运行中」，保留 ARIA、审批、未读、失败和中断语义。多个前后台运行会话分别播放；空闲选择不触发。离屏、折叠、隐藏、失焦及卸载暂停/释放，减少动态效果为静态双点。 |
| 回归与规范 | `package.json`、本次新增/受影响的 `tests/`、[架构](architecture.md)、[Composer](composer-ui.md)、[会话界面](conversation-ui.md)、[全局 UI](ui/design-system.md)、[动效](ui/ui-moments-effects.md)、[测试](testing.md) | 新增离线链通过 `test:model-session-motion` 接入既有 `test:motion` 和 canonical；真实 Pi/Electron 驱动在 canonical 中仅检查 driver，不依赖本机安装。准确文件范围以交付 diff 为准。 |

模型与思考等级事实仍归当前 Pi 会话所有。完整 owner、generation、token、请求 ID 与最新用户意图共同拒绝跨会话/迟到覆盖；HTTP ACK 只代表传输。网络 ACK 丢失视为 unknown，保留原生 waiter；超时后仍保留未确认写屏障，匹配的迟到原生结果才触发权威回读。Runtime 在失败 HTTP ACK 后收到原生成功仍回读，但操作返回值保守为 false。失败读取不伪造成功，不以静态 reasoning 元数据代替原生等级。

草稿默认偏好与写入 override 分开：隐式默认由安装 Pi 的公开 `createAgentSession`、同一 `ModelRuntime` 快照、内存 settings/session、空资源加载器和空工具解析并 dispose；没有公开能力或解析失败则保持 unknown，不复制私有默认表。仅用户主动选择或显式环境/项目偏好可要求写模型/档位。首发先启动对应原生会话，再权威回读并完成必要设置确认后发送；失败保留草稿。预览不启动 Pi 进程、不创建原生会话文件、不执行 prompt 或扩展。新增内存解析与 dispose 的零写/零进程/零网络 guard **仅覆盖该新增阶段**；既有 SDK 认证读取仍可能使用临时文件锁，不能宣称整条 SDK 链零文件系统写入。

## 本轮 P1 修复记录

1. **首次发送失败后的绕过风险（已复现并修复）。** 故障注入为：草稿选 B，首发生成 Runtime 的 native 默认 A，`set_model(B)` 原生失败；首次 prompt 被拦截，但 Runtime 已 ready。旧代码下一次发送只对 dormant 草稿执 `applyDraft`，ready owner 重试可能绕过模型确认。现在每次发送都捕获 `sessionId`、workspace/epoch、Runtime generation、模型/思考选择与意图序号（`public/runtime-models.js:225` 的 `captureSendIntent`、`public/runtime-conversation.js:1165`）；在附件读取和历史同步后再次校验同一意图（`public/runtime-models.js:254`、`public/runtime-conversation.js:1210,1232`）。HTTP ACK 不构成成功，必须等待匹配原生响应并权威回读 state/levels（`public/runtime-models.js:134,154`）。失败、超时、迟到响应和 owner 更换都保留写屏障或要求新的显式意图；不会重复发送 prompt，不会把 A 静默当作 B。
2. **owner replacement 丢弃/回放草稿偏好（已复现并修复）。** 首次 model 设置失败后更换 owner，未消费的草稿 B/high 会重新确认；显式 Runtime 选择 C 或 low 后更换 owner，旧草稿 B/high 不得覆盖最新选择。`setModel`/`setThinking` 现在同步最新显式偏好并清除旧确认（`public/runtime-models.js:280,296`），新增 model 与 thinking 两条 RED→GREEN 回归（`tests/runtime-models.cjs:195,234`）。
3. **trust 未知的项目默认预览（已按审查建议收紧）。** Pi 1.8.0 的项目 `.pi/settings.json` 属于需要 trust 的资源；预览固定以 `projectTrusted:false` 读取，避免把未信任项目值伪装成当前默认。项目模型键存在但 trust 无法证明时，隐式模型/档位保持 unknown；显式 GUI/CLI 模型继续作为 override，若模型不可用则发送前阻断，不回退到 native A。只有显式模型、没有显式 thinking 时，预览保留模型但档位保持 unknown；CLI 的 `:high` 后缀或显式 thinking 才回显档位。项目没有模型相关设置时，仍可使用公开 SDK 解析全局默认。

两项动效来源固定为 [UI Moments `a82d4693aa965034e676f0abf3bd4fcbdac8243c`](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/motifs.mjs)：`rising-words` 保留 1.8s、`.07` 错峰、`cubic-bezier(.3,.7,.3,1)`；`orbit-pair` 保留 1.4s、反向圆轨与半周期缩放，去除样例轨道边框并使用现有 Token。MIT 声明随包保留在 `public/ui/UI-MOMENTS-MIT-LICENSE.txt`。`thinking-dots.js/css`、`scroll-button.js` 本次无 diff，原底部挂载保持；消息编辑重发、HTML 可视化与多会话架构仍由原 owner 持有。

## 已有验证

以下针对本次工作树与最终构建对应的冻结生产 diff；日志默认在 `%TEMP%`。表内已运行的本地命令均已确认 exit 0；不合计不同层次的测试、case 与断言。未运行的 canonical、main CI 与安装升级单列。

| 证据层 | 实际命令/场景 | 已记录结果 | 必要索引 |
| --- | --- | --- | --- |
| 新增离线链 | `npm run test:model-session-motion` | 草稿 14/14；浮字 57/57；双星 28/28；Chromium driver 1/1；measurement driver 1/1；Electron driver 2/2 | `%TEMP%/model-motion-alias-final.log`；driver 检查不代表实际浏览器/桌面已通过 |
| 模型与 SDK | `node tests/runtime-models.cjs`；`node tests/thinking-availability.cjs`；`node tests/provider-auth.cjs` | 95/95；41/41；146/146 | `C:\Users\21022\.codex\tmp\model-loading-session-motion\20261207-model-final-fixes-evidence.json`；thinking 最终重跑另见 `%TEMP%/model-motion-thinking-final.log` |
| 最终 UI/会话/装配 | `node tests/ui3-model.cjs`；`node tests/runtime-conversation.cjs`；`node tests/smoke.cjs` | 70/70；199/199；1343/1343 | `%TEMP%/model-motion-busy-green.log`、`model-motion-conversation-final.log`、`model-motion-smoke-final.log` |
| CI 暴露的旧集成断言 | `node tests/ui3-integration.cjs` | 先 22/23，再 23/23，skip 0；退出码 1→0 | `%TEMP%/model-motion-ci-integration-{red,green}.log`；保留禁用/发送防护，并增加实际请求数不变与 ARIA 断言 |
| CI 暴露的未读后缀断言 | `node tests/session-ux-phase4e.cjs` | CI 在旧 `endsWith` 断言处 1 fail；改为标签 token 精确匹配后 58/58，exit 0 | `%TEMP%/model-motion-session-ux-phase4e-green.log`；保留「已完成」与「未读」两项可访问名称断言 |
| 相邻回归 | `node tests/model-fallback.cjs`；`node tests/runtime-fallback.cjs`；`node tests/global-motion-model.cjs`；`node tests/motion-session-refresh.cjs` | 77/77；69/69；30/30；6/6，后者 skip 0 | `%TEMP%/model-motion-final-{model-fallback,runtime-fallback,global-motion-model,motion-session-refresh}.log` |
| 会话隔离与清理 | `npm run test:session-concurrency`；`node tests/runtime-resource-cleanup.cjs`；`node tests/runtime-draft.cjs` | parallel integration 50/50、project-config scope 14 cases/91 assertions、session-scoped mutations 70 cases/582 assertions；cleanup 18/18；draft 42/42，未合成总数 | `%TEMP%/model-motion-session-concurrency.log`、`model-motion-runtime-resource-cleanup.log`、`model-motion-runtime-draft.log` |
| 真实 Chromium DOM 顺序 | `node tests/execution-view-dom-ordering.cjs` | 7/7 suites；4397 updates；10394 保持状态移动；185265 invariant checks；58.3s；Chrome 152.0.7977.130 | `%TEMP%/model-motion-execution-view-dom-ordering.log`；不替代最终视觉矩阵 |
| 公开 SDK 探针 | 隔离 TEMP agent/project，Pi 1.8.0 公共 API | 首个可用目录条目与 SDK 隐式默认不同，正确取 SDK 默认；独立 guard 的新增工厂/dispose 阶段 fs mutation/child/network 均 0，临时文件列表不变 | `C:\Users\21022\.codex\tmp\model-loading-session-motion\verify-public-sdk-default-preview.cjs` 及同目录 JSON；既有 auth 锁不在零写结论范围 |
| 最终构建 | `npm run fixtures`；`npm run build:app -- --rebuild` | 构建成功；源码/包内 `public/` 的 744 个文件字节一致 | `%TEMP%/model-motion-closeout-build-final.log`；最终 `identity.json` 的 `publicDigest` 两端均为 `baa38fbc7fefc458e7c9d34fea39d8833c946c3bd4078ce0f04765d007a8ea16` |
| 打包后端/资源 | `npm run test:app`；`npm run test:exe`，最终构建 | 27/27；57/57，exit 0 | `%TEMP%/model-motion-final-app-exe-check.log`；不替代 GUI 交互资格 |
| 完整 canonical | 本地完整 `npm test` 未运行，用户预先选择当前 PR CI | 计划解析为 436 leaf；实际通过数量以本 PR 精确 HEAD 的完整五组及 gate 结果为准 | [PR #139 Checks](https://github.com/HYJ1817/pi-gui/pull/139/checks)；最终交付消息记录 head、run、event/attempt 和各组/gate 结论 |
| main CI / 安装升级 | 本轮尚无 main push；未运行安装/升级 | 未验证；本次未交付该资格 | 不适用的授权/交付范围 |

当前可执行文件：`dist-app/Pi GUI-win32-x64/Pi GUI.exe`，包含目录：`dist-app/Pi GUI-win32-x64/`；最终 exe SHA-256 为 `AF72F1525F37DC1D09A76834C7645A5684F6AE5937FB95991176B39D5C3ADE6D`。最终桌面验证使用最终构建的生产 main/backend/renderer 字节，加观察 bootstrap，在唯一 TEMP 副本运行。

## 前后测量与桌面证据

最终控制面测量来自 `node tests/fixtures/model-loading-measure.cjs`，日志 `%TEMP%/model-motion-measure-final.log`。Pi 1.8.0、本地 stdio、无 HTTP；13 次 refresh（1 cold + 12 warm），prompt 0、session files 0。结果只说明读取链与目录复用，不代表 Electron 首屏、用户感知耗时或外部供应商性能。

| 控制面指标 | 基线 `6a02a5e6` | 当前工作树 |
| --- | --- | --- |
| cold | 2.199 ms | 0.973 ms |
| 12 warm 中位数 / 最大值 | 0.601 / 1.425 ms | 0.371 / 0.995 ms |
| RPC / 完整目录读取 | 39 / 13 | 27 / 1 |

基线真实打包桌面证据：`%TEMP%/pi-model-motion-eT52pv/evidence/report.json`，正常生产 sandbox、默认展示不启动 Runtime、重复新建保留草稿与焦点、不打开选择器直接首发，共 4/4；只证明基线。上一轮最终包 `kv2cO1` 为 37/37。本轮最终命令：`PI_GUI_MODEL_MOTION_REAL=1 node tests/model-session-motion-electron.cjs`；最终 full-motion 证据：`%TEMP%/pi-model-motion-rp2pY7/evidence/{identity,report,cleanup}.json`，正常 sandbox、Windows、真实 Pi 1.8.0、隔离 TEMP agent/project/data、确定性 loopback 模型服务，exit 0、completed true、37/37、errors 空；9 PNG、7 WebM，cleanup confirmed true、observed 45、residual/unknown/errors 0。最终 closeout 证据：`%TEMP%/pi-model-motion-C0m18G/evidence/{identity,report,cleanup}.json`，18/18、cleanup observed 47、residual/unknown/errors 0。Pi 和工具是真实执行，模型内容来自本地服务，没有外部付费模型调用。

主桌面环境为 Windows / PowerShell、Node 24.22.1、Electron 44.4.3、Chromium 158。CSS 视口 1320×820 与 700×600，device scale 1.5，对应截图 1980×1230 与 1050×900。DOM 顺序专项使用 Chrome 152.0.7977.130，作为独立验证层记录，不与主桌面 Chromium 版本混用。

| 桌面样本指标 | 基线 / 早期包 | 本轮最终包 | 解释 |
| --- | --- | --- | --- |
| 草稿首次模型显示 | 基线未可靠捕获；4.378s 观察点仍未显示，`firstModelMs:null`；早期包 3.524s | full-motion 2.462s；closeout 冷 4.908s / 热 1.682s / renderer reload 1.609s / 重复新建 0.998–1.177s | 不同轮次含本机另一路 provider acceptance 负载，不能作同条件提速结论 |
| 首条消息整体发送 | 基线 5.100s；早期包 5.313s | closeout 热 5.244s；full-motion 6.741s | 无同条件提速；closeout 冷 21.040s 明确受并发负载影响，不据此宣称回归或改善 |
| plain / small / reasoner 切换完成 | 基线 665 / 627 / 618ms；早期包 512 / 473 / 471ms | full-motion 667 / 476 / 467ms | 三次样本中位数约 627→476ms，不代表任意机器或供应商 |
| 三次切换模型相关 RPC / 完整目录读取 | 基线 12 / 3；早期包 9 / 0 | full-motion 9 / 0 | 每个切换固定 `set_model + get_state + get_available_thinking_levels`，无 `get_available_models` |

HTTP observer 样本与上述 UI 完成、本地 stdio 分开解释：plain 切换基线 set/state/catalog/levels 分别 205/195/175/186ms，state 后才开始 catalog/levels；最终 set/state/levels 为 202/180/186ms，state/levels 同起点、无 catalog。首发两版都是三项读取，基线 state 220ms 后再 catalog 255ms / levels 265ms，最终 state/levels/catalog 同起点为 268/285/299ms；读取关键路径约 485→299ms。它们包含 HTTP、observer 与本机负载，不能由此声称首发整体提速。

最终自动场景含三个不同 conversationId 的真实后台会话：small/high、plain/无 thinking、reasoner/medium；覆盖运行与未读并存、审批、完成/停止、深浅主题、窄窗口、项目折叠和 reduced-motion。`rp2pY7/cleanup.json` 记录 confirmed true、observed 45、residual/unknown/errors 均为 0；guard 41 条记录含 40 条防外网 guard 装载确认及 1 条被阻止的非 loopback fetch。全部 7 个 WebM 经 ffmpeg 完整 decode，exit 0；原速观察采样约 16–17fps，不据此宣称 60fps 性能资格。最终 UI 复审实际查看全部视频代表帧与连续相位帧，确认原文字浮动、固定图标/箭头/行盒、三个后台双星、并行工具、审批静态和状态收口；本轮 UI 未解决 Blocker/Important 均为 0。

最小长期证据集中见[代表证据索引](ui/model-loading-session-motion-evidence/README.md)：[草稿模型首显](ui/model-loading-session-motion-evidence/cold-draft-dark.png)、[模型弹层与 Notch Slider](ui/model-loading-session-motion-evidence/models-light.png)、[运行命令原文字帧](ui/model-loading-session-motion-evidence/execution-steps-active.png)、[并行工具活动帧](ui/model-loading-session-motion-evidence/parallel-tools-active.png)、[三个后台会话双星静态帧](ui/model-loading-session-motion-evidence/three-background-orbits.png)、[审批等待](ui/model-loading-session-motion-evidence/approval-light.png)、[reduced-motion 静态双点](ui/model-loading-session-motion-evidence/reduced-motion-light.png)、[真实执行步骤浮字](ui/model-loading-session-motion-evidence/execution-steps.webm)、[模型与思考等级切换](ui/model-loading-session-motion-evidence/model-level-switches.webm)、[并行工具](ui/model-loading-session-motion-evidence/parallel-tools.webm)、[审批静态](ui/model-loading-session-motion-evidence/approval-static.webm)、[长流式滚动](ui/model-loading-session-motion-evidence/long-stream-scroll.webm)、[三个后台会话双星](ui/model-loading-session-motion-evidence/three-background-orbits.webm)、[后台停止与结算](ui/model-loading-session-motion-evidence/background-lifecycle.webm)。首发失败/超时/项目 scope 截图与 closeout JSON 同目录；其余原始输出保留 TEMP。

原始 driver 的中途失败均保留在 `%TEMP%/pi-model-motion-<run>/evidence/report.json`，下列数量不计为通过，不归因产品；修正 driver/fixture 后最终 `rp2pY7` 37/37、`C0m18G` closeout 18/18 覆盖对应路径。

| 中途 run | 原始 pass / fail | driver/fixture 原因 |
| --- | --- | --- |
| `KtZ6ul` | 12 / 1 | Escape 关闭后的驱动状态等待 |
| `XUmnBJ` | 15 / 1 | 执行步骤文字的锚点定位 |
| `FINhmc` | 20 / 1 | all-history fixture 干扰当前并行工具定位 |
| `wGnpzx` | 25 / 1 | 使用旧 idle 观察结论判断新轮次终态 |
| `KXknb8` | 29 / 1 | New/newChat 异步竞态，驱动提前取会话 ID |
| `Y6UiwE` | 15 / 1 | closeout fixture 内 `agentSettingsFile` TDZ；提升为共享作用域后 `C0m18G` 18/18 |

## 独立审查与失败处置

独立结论来源为本轮协作 mailbox，不来自早期 fixes JSON；该 JSON 当时仅记录已移交审查。按最多三轮收敛，不反复增加风格项。

| 审查者/发现 | 证据、处置与当前结论 |
| --- | --- |
| `functional_review`，第三轮 | Blocker 0；Important 3 均关闭，未解决 0。F01 在途旧目录跨失效 epoch 重置有效状态，已加 epoch 门控；F02 unknown HTTP ACK 过早丢弃原生确认，已保留 waiter/写屏障并处理迟到成功；F03 默认预览误覆盖原生默认，已分离 preview 与 override。独立复跑 draft 11/11、runtime-models 72/72、thinking 40/40、provider-auth 137/137。 |
| `fault_review`，独立故障/安全 | Blocker 0、Important 0 未解决；`%TEMP%/pi-model-fault-final.cjs` 的 8 个 probe 全过，覆盖两种 ACK 顺序、缺失 response 写屏障、其他会话、generation/迟到结果及缓存失效。新增公共工厂/dispose 独立 guard 未观察到 fs mutation、child 或 network 调用。 |
| `final_visual_review`，增量功能/UI 复查 | UI-I1 运行与未读 attention 并存时标记被遮蔽，已修；UI-I2 原生 read pending 的 ARIA busy 缺失，已修，真实 adapter 验证 chip/pop/list/think 四处均为 true，UI3 70/70。最终 7 段视频代表帧/连续相位帧及深浅宽窄、reduced、完成截图已实际审看；本轮需求范围通过，未解决 Blocker 0 / Important 0。 |
| `ui_ci_closeout_review`，最终 owner replacement 复查 | 两个 Important 场景均关闭：草稿 B 确认后显式 C、草稿 high 确认后显式 low，owner replacement 分别保留 C/low；新 owner 上重新确认 `set_model=c` / `set_thinking_level=low`，旧偏好不覆盖。独立复跑 runtime-models 95/95；Blocker 0 / Important 0。 |
| `ui_ci_closeout_review`，最终 UI/CI 矩阵复查 | 源码与 `rp2pY7` 绑定：13 个前端文件哈希、744 文件 publicDigest、打包 server.cjs 均匹配；37/37、cleanup 45、7 WebM decode 0。分阶段样本确认 read/write/edit/bash 原标签动画、并行双锚点、审批零动画、三后台 orbits=3、Stop 3→2→0；14 个冻结路径 diff 为 0，整个 diff 无 CSS 文件；runtime-finish-ui 53/53 且新增禁用/ARIA/请求数断言。Blocker 0 / Important 0。 |
| `native_defaults_closeout`，最终默认解析复查 | trust 未知项目配置时隐式模型 unknown、显式模型保留、未显式 thinking 保持 unknown；CLI `:high` 与显式 thinking 保留。独立复跑 provider-auth 146/146、draft-model-options 14/14；Blocker 0 / Important 0。 |
| `send_intent_review`，最终首发重试复查 | 每次发送捕获并确认完整意图，ready owner 重试不绕过；失败、超时、迟到响应和 owner replacement 边界由定向测试补证。独立复跑 runtime-models 95/95、runtime-conversation 199/199；Blocker 0 / Important 0。 |

红/绿历史：UI 状态精简最初为 67/69，修复后 69/69；新增 UI-I2 回归先为 69/70，再到 70/70，日志 `%TEMP%/model-motion-{status,busy}-{red,green}.log`。`motion-session-refresh` 最初仍要求可见「运行中」而失败，更新为新双星行为并保留行/控制/WAAPI 身份断言后 6/6；首次失败见 `%TEMP%/model-motion-target-motion.log`，重跑见 `model-motion-final-motion-session-refresh.log`。`session-ux-phase4e` 的 CI 失败保留在 run `47837424616` 的 core 日志，修正后本地 58/58；新断言从分割后的标签 token 中精确检查「已完成」，并额外要求「未读」，没有放宽原状态或可访问名称契约。F02、F03 和公开 SDK 默认解析的失败保留在 fixes JSON 的 `redEvidence`；未通过降低断言、删除失败场景或缩小真实矩阵取得通过。

首次 PR CI [47796249349](https://github.com/HYJ1817/pi-gui/actions/runs/47796249349) 绑定 `544257d43a215ccc17f71aeaf0b47be8075f55b5`：UI 组 `ui3-integration` 退出 1（22/23），原因是旧测试直接访问已按产品要求删除的 `.ui3-think-state.dataset`；更新后本地 23/23。后续 CI [47798006184](https://github.com/HYJ1817/pi-gui/actions/runs/47798006184) 绑定本轮起点 `77f09d80deb4913ca43538f26de1a77a64ea7629`，core 在 `tests/session-ux-phase4a.cjs` 退出 1，ui 在 `tests/runtime-finish-ui.cjs:131` 的旧断言 `native read pending is explicit...` 退出 1，CI gate 因上游失败未通过；本轮已按新产品行为更新两个测试，本地 `runtime-finish-ui` 53/53、`session-ux-phase4a` 114/114。最新失败 run [47837424616](https://github.com/HYJ1817/pi-gui/actions/runs/47837424616) 绑定 `e818ef10593e4716d8dade1e5ce5b829a9373bcf`：plan、Electron build、ui、security、faults、native 均成功；core 在 `tests/session-ux-phase4e.cjs:340` 断言「完成终态有独立文案和可访问名称」退出 1，CI gate 仅因 core 失败。根因是实际 aria-label 为 `切换会话：会话 A，已完成，未读`，旧 `.endsWith('，已完成')` 错误忽略未读后缀；现改为按 `，` 分割后精确包含「已完成」，并额外断言「未读」，未删除失败场景或放宽状态契约。以上测试更新不要求「正在切换模型」「同步中」「正在读取当前模型支持的思考等级」等过程文案，保留 `aria-busy`、chip/pop/list/think 禁用、发送保护和真实故障提示；最终资格必须使用更新 HEAD 的新 CI，不能沿用上述失败运行。

## 限制、回滚与结论

- `enabledModels`、CLI scope 与原生启动规则可能使草稿隐式默认预览与 native startup 不同，不能宣称任意配置完全一致。无 override 时首发接受真实 scoped Pi 模型的权威确认，默认预览不能写回覆盖它。该边界只有独立源码审查与 probe 证据；最终桌面矩阵未取得覆盖全部 CLI scope 组合的资格。
- 动效矩阵的窄窗口证据是 700×600 CSS 视口静态截图与对应录屏，没有窄窗专属自动断言；`background-lifecycle.webm` 在展开/reduced 段沿用了 `project-collapse` 的阶段标签，应以同段轨道计数和 `check` 结果解释，不能把标签本身当作状态证据。原速 WebM 约 16.4–16.9 fps，不构成 60 fps 性能资格。
- 原始日志、逐尺寸截图、视频与阶段 JSON 保留唯一 TEMP；仓库只保留本报告、必要代表图/视频及最小失败摘要。TEMP 是本机短期证据，不视为永久归档；最终交付须固定必要摘要与提交身份。
- 原始 `background-completed-light.png` 可见「子任务读取失败」通知；原因及是否基线存在尚未确定，完整子代理链不在本次资格范围。保留原图，不将自动报告 `errors:[]` 解释为整页没有错误，也不将此通知无证据归因于本轮改动。
- 完整 canonical 资格仅随 PR 精确 HEAD 的实际 CI 结论成立，不从上述本地结果推定。其他平台/DPI/安装升级与外部供应商未验证；离线回归、包后端检查或 loopback 模型不构成这些资格。
- 回滚：交付后仅 revert 本任务行为/测试/规范提交，重跑 `npm run fixtures` 和 `npm run build:app -- --rebuild` 并检查产物；不改 Pi session schema，无新增迁移，不回写或删除用户会话/项目配置。不使用整树 reset/clean，按任务提交恢复并保留其他工作。
- 当前结论：四项功能、两个 P1 修复、本地定向回归、最终 Windows 打包 full-motion 37/37 与 closeout 18/18、独立复审均已完成；独立 [PR #139](https://github.com/HYJ1817/pi-gui/pull/139) 保持 OPEN，最终代码资格以本轮新 HEAD 的 exact-head canonical CI 为准。用户已授权独立分支提交和 PR，未授权合并或发布。
