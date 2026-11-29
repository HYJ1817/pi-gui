# 侧栏调宽与统一材质：设计及验收记录

> **当前轮次：T3 原始配色与透明度。** 字体主线 `0af84faaa85648de5981df0dd6b2904c8f603f01` 已进入侧栏工作树；实际配方与最终验收见下方「T3 同源配色复验」。旧轮次的 76% 保底、422 项渲染结果和旧包字节数仅为历史，不证明当前版本。

## T3 同源配色复验

- 输入：T3 `d1a1ede52b02a7e346c3a6b212f013e20d176c9a` 的 Web 默认主题、局部应用侧栏、浮层与桌面窗口。应用实现、上游行号和保留差异见[源码对照](sidebar-surface-reference.md)。不修改已有会话、Pi、嵌入浏览器权限或全窗口透明属性。
- 当前主线基线：[main push CI](https://github.com/HYJ1817/pi-gui/actions/runs/46242272154) 成功。合入字体后精确解决 `package.json`、`public/styles.css`、`public/runtime-conversation.css`；双方原各 208 个顶层 test 步骤，合并后 209 个，两侧都未丢失。改配方前本地重跑：字体资源 15/15、字体驱动 11/11；侧栏 33 组/495 断言、偏好 21 组/109 断言、原材质 18 组/1499 断言、首屏 58/58、排版解析 5/5、桌面驱动 157/157。
- 复验口径：普通表面/Composer/Dialog 的 40/60/80/100 档实际目标不透明度是 40/60/80/100%；菜单是 50.8/67.2/83.6/100%。对向文档和错误操作文字仍按原对比度阈值检查，不能以贴近上游或在普通画布上可读代替。原生窗口底色／按钮带／CSS 顶栏分开检查。
- 已接 `node tests/t3-surface-consumers.cjs` 进同一条 `test:presentation` 链。该新套件首次因 jsdom 缺少 TextEncoder 为 6/7，仅测试窗口注入标准 codec 后实跑 7/7（无跳过）；`--validate` 从功能 worktree 读取清单为 **378** 个测试命令（core 296、UI 28、security 28、native 4、faults 22），未执行全量。`npm test` 按用户要求不在本机重跑。
- 颜色例外：恢复/凭据等独立安全窗口、供应商行内菜单、终端 ANSI 和嵌入网页不借此改写；应用自身公共 Dialog、confirm 和 picker 才是这次的玻璃入口。Files 内部窄树已有的抽屉也不因工作区配色改为新的模态窗。

### 对比度边界（当前轮次）

- `node tests/surface-materials.cjs`：**17/21 组、2,503/2,910 断言、失败 407、无跳过，exit 1**。默认配方/角色/降级通过。原门槛下，四种玻璃材质的普通文字及焦点 376 条、危险动作 26 条、Composer warning 3 条、浅侧栏控制区的次要文字 2 条未达标。深色 40% Composer 叠白色文档时 muted 约 **1.009:1**；浅侧栏 zinc-100 上的 zinc-500 是 **4.387:1**。带独立遮罩的 Dialog 状态文字 384/384，最低 6.380:1。这些是 CSS 颜色合成计算，不是截图取样；未另加全局保底、移除不利样本或降低 4.5:1／3:1 门槛。
- 离线桌面重建 `npm run build:app -- --rebuild` 已成功。仅更换功能 worktree 的 `dist-app/Pi GUI-win32-x64/`；没有安装或替换主 checkout。该次源码、staging 和 App 的 **694/694** 个前端文件逐字节相同，共 **39,755,344 字节**；按排序路径、NUL、每文件 SHA-256 与 LF 构造的集合摘要 `c3d0b761da471719f868571c0676e69a00be724ee80ed015e712267a0deea690`。包内 `main.cjs`、`theme.cjs` 与源码一致，`server.cjs` 与重建输出一致。这不代表打包窗口／签名验收通过；原有 SEA 注入签名警告及 PDF 字体授权审查提示仍存在。
- 作者增量定向：原生主题 47/47、协同画布 74/74、开发服务器（私有临时环境）42/42、审批 44/44、内联命令 45/45、设置 19/19、公共原语 9 个具名组、思考动画 90/90。导航契约在实现接线过程中首次 54/55，侧栏选中样式落定后复跑 55/55。针对 `0af84faa` 的排版边界审计为 15 CSS、1,357 条既有字体声明无改动。

- 首次新配方真实窗口 `.shots/sidebar-surface-after-GP45Qy`：**265/275 条已记录检查通过，10 条菜单 AA 检查失败，另有 1 次窗口阶段中断**；两次启动均正常沙箱，129 张截图，30,923,212 字节，218,849ms。DPR1 完成全部场景（231/241）；DPR1.5 恢复了上一次保存的 356px / 60%，但在 34 条通过后捕获画面时报告 `UnknownVizError`；Chromium 记录 GPU 进程 `exit_code=2`。根因未知，不能将后续未执行项目算通过或归为正常退出。旧字体组合的 DPR1.5 窄窗帮助项本次未到达。起止产品与驱动一致，夹具后端已退出。
- 实测（DPR1）：宽/窄 × 明/暗的 CSS 背景均符合预期：深色工作区/侧栏/右栏 RGB 0，浅色工作区/右栏 RGB 252、侧栏 RGB 250。Classic 有真实消息在输入框后 110px 的重叠区域，Runtime 64px。四档同一条纹后景菜单采样，暗色灰阶 **117 / 85 / 51 / 17**，浅色 **141 / 179 / 217 / 255**。真实菜单危险 hover 在亮后景仅 **2.479:1**，与合成失败方向一致。CDP 实际字形记录包含 Allo 与 MiSans。代表性原图见[同一会话的透明度对照](ui/sidebar-surface-evidence/README.md#t3-配方从同一个会话观察材质)。

- DPR1.5 单独补测 `.shots/sidebar-surface-after-arDTtm`（新临时 profile、同产品摘要、未关闭 GPU 或沙箱）：**234/244**，未通过的仍是 10 条菜单 AA 检查；124 张 PNG、54,065,978 字节、145,842ms，全部截图 SHA 和尺寸核对一致。没有 GPU/renderer 错误；700×600／深色／100% 的历史帮助问题本次未复现，保持回焦、正确命中且未撑开卡片。Classic 贴底末行距输入框 28.3px；窄窗 Runtime 输入框从 64px 增高到 128px 后末行留白仍为 67.7px；出现审批后按钮可见、可命中、未被输入框遮盖。只证明本次单 DPR，不覆盖首次失败，也不计为完整全绿。
- 打包层独立只读复核：资源／产物 **13/13**，未启动包内 EXE、没有声称获得打包窗口截图。生产入口会显示窗口，且退出路径可能终止自己的后端进程树；在本次隔离、不得抢焦点或按 PID 树清理的环境中，没有用旧驱动强行补资格。真实桌面渲染、包字节和打包窗口是三种不同证据。
- 独立产品复审另外复现 4 个交互／绘制问题：最大化右区覆盖左侧轨道，拖动后动作菜单仍在旧锚点，深色已完成 Markdown 勾选标记不可读，以及拖动期间截获输入法 Escape；另有选中设置行按下态的级联问题。分别修正右栏几何、公共菜单外部按下监听与清理、中性勾选标记、IME 放行及 pressed 优先级。Runtime 仅在无审批且正文延伸时为滚动条留出 12px 命中区。回归先红（侧栏 33/35、菜单 37/38、新消费者 7/8）再绿：**侧栏 35/35、512 断言；菜单 38/38；消费者 8/8；文件预览面板 70 项通过**。双主题 Markdown 勾选新增 10 个断言后，材质套件为 **2,513/2,920、18/22 组**；之前的 407 个低对比度案例仍失败。
- 取证驱动复审提出 4 项验证缺口：异步退出时的 GPU 事件、是否有实际透射、是否测到可见节点、遮罩颜色与双重绘制。修正为窗口清理后再判定、独立检查每个阶段、同一输入框取样点滚动真实正文、确认可见的四档 Composer/模型 picker/Dialog，另检查实际 scrim RGB 与透明宿主。该次 `ukgerD`（产品交互修复前）正常沙箱双 DPR **590/610**、265 张 PNG；20 个失败为两期各 10 项对向文档上的菜单 AA，不把失败写成全绿。深色 DPR1，正文滚动 62px 后输入框固定采样条 1,566 点中，40% 有 698 点变化 ≥2 灰阶，100% 为 0 点；默认 80% 的 Runtime 也观察到真实透射。
- 取证驱动现将完整原图和报告写至本次 `os.tmpdir()` 夹具的 `evidence` 子目录，只在核对摘要后将代表图归档。原 `.shots` 中的历史证据保持不动。开发服务器的三组 test fixture 自行隔离运行目录、日志、用户目录和 agent 数据，仅对直接创建的子进程句柄请求退出，不按 PID 树清理。主题/材质配方并不依赖这两处测试代码。
- 交互修补后的第一次窗口 `g6tKPg` 在 DPR1 通过 298/309（10 项 AA 不足，另有 `ResizeObserver loop completed with undelivered notifications.`），未继续启动 DPR1.5。最大化拖宽、关闭悬空菜单、12px 滚动条命中、审批和末行留白在已执行部分通过。右区观察器改为下一动画帧合并更新，不在布局通知中同步改写观察对象尺寸；增加时序断言后侧栏 **35/35、513 断言**。同期 Surface 生命周期 257/257（56 类）、分屏 31/31、Runtime 119/119，均通过。
- 独立聚焦复核：4 项 Important + 1 项 Nit 均已修复，没有新的产品阻断项（此前已明确记录的 407 个对比度失败不在该零新增结论内）。真实句柄／DOM 与纯几何层分别验证；12px 区已命中滚动容器、贴底末行和审批不被遮挡，但未证明操作系统原生 scrollbar thumb 的实物拖动。
- **最终源码窗口：612/632，未通过整体 AA**。`node tests/sidebar-surface-electron.cjs --after` 在系统 TEMP 的 `pi-visual-replies-zU7uVG/evidence/sidebar-surface-after-x5Id3A/` 完成两阶段，DPR1、1.5 各 **306/316**。20 项失败全部是 40% 菜单在对向纯色文档上的普通、hover、focus、pressed 文字（实测最低 **2.479:1**）。没有先前的 ResizeObserver／GPU 错误，两个渲染进程的 stderr 均收齐、正常沙箱、无超时；进程退出码 1 正确表示有断言未通过。独立进程恢复 356px/60% 已验证。**269 张** PNG 的字节、SHA 与 IHDR 尺寸逐一相符，共 86,326,269 字节、308,562ms，夹具后端已关闭。两个阶段的四档实际可见模型选项命中、Dialog/Card、遮罩颜色与透明宿主均通过；低透明与实底滚动对照、最大化拖宽、旧锚点菜单关闭、窄屏滚动区命中和审批可达均通过。DPR1 的 Runtime 深色输入框滚动 62px 后，40% 有 **756/1,539** 点变化 ≥2，100% 为 **0/1,539**。完整报告 SHA `510e366cfa83dcc748afa9e97721c5f3ebb7ea138d371416229b82f34ca51b58`，起止产品和驱动稳定。驱动无窗口自验 **183/183**，普通 surface 若无真实消费者只算配方验证。
- **最终包**已离线重建，exit 0，仍在同一功能 worktree 的 `dist-app/Pi GUI-win32-x64/`。源码、staging、App 的 **694/694 文件，39,756,570 字节**逐字节相同；公共资源集合 SHA-256 `f21ea963369c42fc1739c6181fa2bf96792bdce737d5da4f42861bf424954809`。`main.cjs`、`preload.cjs`、`theme.cjs`、`desktop-qualification.cjs` 和 `server.cjs` 与对应输入相同。`39,755,344` 字节（独立复核 13/13）与 `39,756,292` 字节（第一次交互修补）是旧构建记录，不冒称最终版本。
- 回滚边界：对比本轮 T3 配方时，以旧配方的截图及本地保全的集成前改动为参照；恢复产品版本后重建工作树产物即可。无需改会话、字体资产、用户偏好或系统透明度。

以下各节保留上一轮的设计依据、失败与安全证据。

## 1. 身份与范围

- 基线：`82fda2a86403ee58a04a9c0811c83962dde2c08d`（`origin/main`）。
- 分支：`feat/sidebar-surface-system`；独立 worktree，不修改原 checkout 的未跟踪文件。
- 最终行为提交：待实现、验证后记录。报告提交按 `git log -1 --format=%H -- docs/sidebar-surface-acceptance.md` 定位。
- 目标：桌面侧栏宽度、工作区语义颜色、公共玻璃材质、Appearance 控件与本地持久化一体化。
- 不改变：字体角色、思考动画、会话/消息/工具流程、Pi 协议、右栏 Surface 的业务与授权所有者；不增加依赖或运行时网络行为。
- 产品风险级别：中（UI 交互与纯展示偏好）。桌面验收涉及进程观察与退出，是另行独立核查的高风险执行边界；发生过夹具越界清理，见失败与安全事件记录，不以UI复审通过代替该安全核查。

## 2. 勘察结论与取舍

- 当前实际侧栏默认 275px，≤900px 为 240px；旧 App Shell 文档的 264/224px 不是本次基线。
- 侧栏折叠与搜索协调继续使用 `app.js` 的既有唯一入口。不因调宽改变“重启后默认展开”的契约。
- 右栏宽度、dock/overlay、最大化与原生 Browser 遮挡继续由 `right-pane.js` 持有；新侧栏模块不复制几何 owner 或 Surface 生命周期。
- 当前 glass 只有预留 Token，没有完整消费者、偏好或验收链。此次需补成公共材质系统，而不是描述为已经完成。
- 不移植 React Provider；用独立原生 JavaScript 控制器表达 Sidebar/Rail 的职责。
- 保留 pi-GUI 的 275px 默认宽度。计划桌面最小 224px、最大 480px，同时为工作区保留约 640px；窄窗继续固定 240px，临时视口约束不覆盖保存的桌面偏好。
- 侧栏、主区、右区使用统一中性色系的实色语义表面；glass 仅用于浮层及 Composer，不做全窗口透明或系统 Acrylic。
- glass 按任务采用默认 80%、40–100%、1% 步长。不额外引入面板动画设置；拖动须兼容已有过渡和 reduced-motion。

## 3. T3 参考源码

研究固定到公开仓库 `pingdotgg/t3code` 的 `d1a1ede52b02a7e346c3a6b212f013e20d176c9a`。[完整源码清单与对照](sidebar-surface-reference.md)包含固定链接、行号、实际产品/原语差异、绘制所有者、许可及未执行上游测试的限制；只借鉴机制，不执行下载的参考代码。

已确认的迁移边界：T3 的线程侧栏实色，默认 256px，最小值与品牌探针相关；glass 默认 80%、范围 40–100%、步长 5%。本任务保留自身侧栏尺寸与 1% 的明确要求，不照抄其 React/store。

## 4. 侧栏实现与持久化

实现入口：[ui/sidebar-layout.js](../public/ui/sidebar-layout.js) 的 `initSidebarLayout({ sidebar, handle, isCollapsed, onPersistenceError })`，返回 `reconcile/getState/resetWidth/dispose`；[sidebar-layout.css](../public/sidebar-layout.css) 在 App Shell 后加载。轨道是紧邻 aside 的 `#sidebarResizeHandle`，外侧 8px 命中、净 flex 宽度为零。

- preferred 只由控制器和本地偏好持有；effective 按视口计算；折叠/搜索继续由 `app.js` 原入口持有，状态改变后通知 `reconcile()`。
- 存储键唯一导出为 `SIDEBAR_WIDTH_STORAGE_KEY`，存 plain decimal 整数字符串。仅 number 或非空 string 经 Number 转为有限数，round 后夹到 224–480，否则 275。恢复和 viewport clamp 都不写盘。
- `<=900px` 有效宽 240；桌面夹到 `224 … max(224, min(480, floor(viewport)-640))`。扩大窗口恢复 preferred，设置模式同宽。
- 超过 2px 才计拖动；rAF 只写 aside 局部 `--ds-sidebar-width`，pointerup 用最终 clientX 冲刷，提交后更新根变量和存储。拖动期间停用 sidebar transition。
- pointercancel/lostcapture、blur、隐藏、pagehide、折叠通知、resize、媒体变化和 dispose 取消 preview；先清 active 再释放 capture，避免同步 lostcapture 重入。不移动不写；只改变宽度，不自动折叠。
- ARIA vertical separator、上下限/当前值/像素说明、Tab、左右方向键 12px、Shift40、Home/End、双击默认275、Escape 取消拖动或关闭提示。拖动会话单独注册 window capture Escape，焦点仍在 Composer 时也先取消几何，不触发输入框的停止快捷键；结束即清理。粗指针和窄窗不启用。
- 写失败保留可用内存宽度，`getState()` 标记 `failed/write-refused`，调用方用既有 toast 明确未保存；只传结构化 code。页面结束仅在 `!pagehide.persisted` 时 dispose，bfcache 不误拆应用 owner。
- `right-pane.js` 的集中遮挡判断识别 `sidebar-resizing`，重新测量后才揭示 Browser，未新增 native controller。

已完成行为回归，实际指针、跨进程恢复、渲染和 native view 仍按第 7 节分别验收。

## 5. 颜色及材质架构

颜色仍唯一由 [tokens.css](../public/tokens.css) 持有；[surface-materials.css](../public/ui/surface-materials.css) 紧随 tokens、先于 primitives 加载，不做末尾高优先级覆盖。

| 语义角色 | Token / 投影 | 当前配方 |
| --- | --- | --- |
| 应用、会话、主工作区 | `--ds-bg-primary` / `--ds-surface-canvas` → `--ui-canvas` / `--main` | 暗 `#181818`，浅 `#ffffff`，对齐原生背景 |
| 标题栏 | `--ds-bg-titlebar` → `--ui-titlebar` / `--titlebar` | 与主画布/原生 Electron 既有 palette 对齐 |
| 项目/设置侧栏 | `--ds-bg-sidebar` / `--ds-settings-rail-bg` → `--ui-nav-surface` / `--shell` | 暗 `#202020`，浅 `#f4f4f4`，实色 |
| 右侧 Dock | `--ds-bg-dock` / `--ds-bg-dock-raised` | 相邻中性层级，终端仍为专有 inset |
| 卡片/输入/Composer | `--ds-bg-secondary` / `--ds-surface-input` / `--ds-bg-composer` | 共同中性色及既有角色 |
| Popup | `--ds-bg-elevated-opaque` → material opaque/background | 材质基色、公共阴影与已有轻边界 |
| 交互/前景 | `--ds-bg-hover/active/selected`、`--ds-text-*`、`--ds-border-*`、`--ds-focus` | 深浅主题统一投影，不新增页面色盘 |
| 状态文字 | `--ds-text-danger/warning/success`；`--ds-button-danger-ink` 指向 danger 前景 | 各自既有 `--ui-*` 状态 hue 32% + `--ds-text-primary`；背景/边框仍用原 hue，不更改思考/终端 |

公共创建入口为 action-menu、Popover、Modal/confirm、anchored-menu、inline-command-menu、Runtime picker，添加显式 `data-material="glass"`，背景读取 `--ds-material-background`；Classic/Runtime Composer 复用 `.ds-composer-field`。model/provider/thinking/主题/字体等 picker 跟随各自既有公共入口，不改其业务数据或选择事实源。侧栏内流搜索保持实色，不伪装为浮动 panel。Dialog 内 help 可显式 solid，由一个 owner 绘制；独立 portal 菜单不做全局嵌套禁用。模态帮助保持卡片内 DOM/ARIA 归属，通过原生 manual Popover 进入顶层，逃离滤镜 fixed 包含块与 overflow 裁切；不支持该 API 的引擎用内流说明降级。清理先退出顶层，再隐藏/移回共享节点；独立确认打开时关闭下层帮助，确认关闭时释放自己的帮助。危险菜单按钮与普通危险按钮统一使用既有 `--ds-button-danger-ink`，其颜色从同一个 danger 与正常文字 Token 合成，不新增局部色盘。

低透明度有公共可读性 coverage：当前 `alpha = 76% + 0.24 × slider`，40/60/80/100 的实际背景 alpha 为 **85.6/90.4/95.2/100%**。这是防止暗色小字系统在亮文档后景上失去对比度的明确取舍；滑块调节材质 tint，不等于整个组件 opacity，不能把有效 alpha 报成 40%。视觉差异与对比度仍须实际验收。文字、图标、焦点不加整体 opacity。

100% 将整个 filter 置 none；不支持 backdrop-filter 时默认实色；减少透明度与强制颜色同样实色。未做窗口透明或 Acrylic，未变更 Electron 主题/隔离边界。

## 6. Appearance 与兼容

[surface-preferences.js](../public/surface-preferences.js) 的 `initSurfacePreferences()` 在应用启动一次，`surfacePreferences()` 让 Appearance 订阅同一 owner；`createSurfacePreferences({ storage, root, eventTarget })` 供隔离宿主/fixture。唯一键导出为 `SURFACE_OPACITY_KEY`，值为整数字符串。仅 number 或符合十进制格式的 trim string，经有限数、round、40–100 clamp，否则 80；读取异常回到80，不在恢复时写盘。

Appearance 在既有外观卡片增加 `.appearance-surface-row`，range 的可访问名称为「毛玻璃不透明度」，min40/max100/step1，显示百分比；恢复默认按钮明确80。input 先保存再投影 `--ds-glass-opacity` 与根 `data-surface-opacity`，失败恢复最近成功值并报未保存，避免关页后留下未保存 preview。storage 事件按同 origin 最新存储同步，关闭 Appearance 只退订页面回调，应用 owner 不销毁；注入 storage 的 fixture 则自行持有与 dispose。

`theme-init.js` 在样式加载前只读恢复有效侧栏宽度和 glass，未改其 font try 或原生主题优先级。`tests/presentation-init.cjs` 已完成 **58/58** 的模块/boot 规则一致性、断点、读异常隔离、无写盘与现有显式字体/主题偏好检查。新偏好不混入服务器自动标题、主题桥或字体事实源。

## 7. 实测证据

### 已完成的基线

| 证据 | 命令 / 身份 | 实际结果 | 范围与限制 |
| --- | --- | --- | --- |
| main 完整 CI | [run 46230127736](https://github.com/HYJ1817/pi-gui/actions/runs/46230127736)，push / attempt 1 / `82fda2a8` | 测试计划、五组 canonical、Electron build 与 CI gate 成功 | 仅证明基线，不证明本次新增代码 |
| 侧栏切换 | `node tests/sidebar-toggle.cjs` | 10/10 | jsdom 行为，不证明布局 |
| App Shell | `node tests/app-shell.cjs` | 10/10 | jsdom 行为 |
| 主题 | `node tests/theme.cjs` | 47/47 | 持久化与 IPC fixture，不证明布局 |
| 设置集成 | `node tests/settings-acceptance.cjs` | 19/19 | 既有设置与首帧行为 |
| 公共原语 | `node tests/primitives.cjs` | 9 个具名检查组成功 | runner 不单列内部断言总数，不换算为断言 N/N |
| 修改前 Electron | `node tests/appearance-electron.cjs` | 49/49，19 PNG，退出码 0 | 生产 renderer/preload + 离线 harness；显式 `--no-sandbox`，不是正常沙箱或进程重启证明；`.shots/appearance/` |

### 开发中的定向结果（不是完整证明）

- 调宽作者自验：`sidebar-layout` **32/32 cases、459 assertions**；`sidebar-toggle` **10/10**、`sidebar-project-interaction` **26/26**、`sidebar-menu` **37/37**、`split-workbench-ui` **31/31**（skip0）、`browser-workbench-ui` **17/17**、`runtime-secondary` **26/26**、当时集成树 `smoke` **1339/1339**，均 exit0。
- 父接线并修复复审的 Escape 问题后，完整 `npm run test:presentation` exit0：sidebar **33/33 cases、495 assertions**（原32/459保留，新增1例36断言）；surface-preferences **21/21组、109断言**；surface-materials **13/13组、633断言**；presentation-init **58/58**；排版审计 parser **5/5**。`sidebar-toggle` **10/10**、`app-shell` **10/10** 同次复验 exit0。
- 材质作者相邻回归：theme **47/47**、primitives **9组**、settings **19/19**、font-picker **49/49**、sidebar-menu **37/37**、ui3-model **65/65**、inline commands **45/45**、ui4-approval **44/44**、interactions **6条**、usage-throughput **51/51**、usage-quota **277/277**、Classic **55/55**、Runtime display **83/83**；Composer **34/34** 使用只将输出重定向 TEMP 的一次性 wrapper，未改原测试。均 exit0，不是完整 canonical。
- 静态合成枚举覆盖深浅、menu/Composer、40/60/80/100、白/黑后景、普通/hover/selected及4种文字角色，最小文字对比度 **4.562:1**、焦点 **9.050:1**。初版没有覆盖危险文字，不能据此宣称全部文字通过；真实渲染随后发现 danger 不足，见失败记录。补充的危险文字枚举使用实际公共 sRGB 配方，覆盖0/10/16/22% tint，最低 **4.620:1**。这些是配方合成值，不是实际复杂后景像素 AA 证明。
- 修复实际 Modal 与 danger 缺陷后，`npm run test:presentation` 再次 exit0：**33/495、21/109、16组/886断言、58/58、5/5**。材质原13组633断言全部保留，增加3组253断言，覆盖API/ARIA/焦点/叠层/清理、无API降级及危险文字配方；jsdom不证明顶层布局。设置 **19/19**、原语 **9组**、审批 **44/44** 同次 exit0。13个CSS的1173条排版声明仍全部保持。
- 字体边界审计 parser **5/5**；相对准确基线运行 `node tests/presentation-boundaries.cjs --base 82fda2a86403ee58a04a9c0811c83962dde2c08d`，修复 Escape 后仍为 **13 个 CSS、1173 条显式排版声明**保持不变。它是声明审计，不代表布局/字体组合实际通过；新 CSS 无字体声明。
- 唯一测试计划 `node scripts/run-test-group.mjs --validate` 初次为374 leaves；将无窗口的桌面driver检查接到`test:presentation`后，最新实际 **375 leaves**，core293/ui28/security28/native4/faults22。最新父单跑driver检查 **72/72**，19个renderer函数及48条inline模板全编译，无Electron import/world/spawn；代理若继续增加driver模板，以最终实跑数字为准。真实窗口专项为显式`npm run test:presentation:electron`（after及production-main），不另抄canonical清单，也不把语法检查当实际窗口通过。

### 正常沙箱 before

`node tests/sidebar-surface-electron.cjs --before`：**14/14检查、60 PNG、41.971秒**，两个独立 Electron 44.4.3 进程 exit0；sandbox=true、noSandbox=false，renderer errors/stderr 均0。证据目录 `.shots/sidebar-surface-before-H6clgG/`，PNG合计 **6,364,890字节**。1320×820/700×600 ×深浅 ×DPR1/1.5，各组横向溢出0；DPR与应用字体scale不是同一个概念。

页面来自准确 `82fda2a8` 的316项 public 资源 TEMP 冻结快照，而不是含未提交变更的工作树；archive SHA-256 `cb92e7bb52ae18ef08b113d52ac13c456d12bf729bdc016e333b2147ef3208b8`。该层是生产 renderer/preload/theme + 测试拥有的 BrowserWindow + 离线 API harness，不证明生产 main/backend、新增行为或跨进程偏好恢复。

代表性 before 原图已按原报告逐项核对 bytes/SHA-256 后归档至[证据目录](ui/sidebar-surface-evidence/README.md)：**8 PNG、691,589字节**，包含宽/窄深浅 shell、Appearance 与 picker。无裁切/缩放/合成；文件名100为DPR1阶段，不是玻璃100%。

### 正常沙箱 after：交互冻结版本

`.shots/sidebar-surface-after-cHMq2L/results.json`：**238/238、失败0、151 PNG、11,127,524字节、185,754ms**，两组独立 Electron 进程均 exit0。`liveSourceStable=true`、`processRestartProof=true`，同 TEMP profile/稳定 origin、不同 PID/bootId；不是仅 reload。准确来源 HEAD82，public集合 SHA-256 `cc835bb50b89f420cdc890894bb67be2c8a26f8ace1b9ebcf2ef8cd933eff89a`，tracked产品diff SHA-256 `afb07a9bf21c5106f30032e7284474313cc3461189c148a33e6ed0cb6bc9b184`。

该冻结版本覆盖：拖动input焦点Escape不Stop、最终flush/min/max/pen/lostcapture/自有窗口blur/键盘、DOM与草稿身份、四档同后景实际像素差异、危险动作菜单普通/hover/键盘focus/pressed的双主题DPR1/1.5像素AA，以及模态帮助宽/窄×深/浅×80/100八组合的actual rect/命中/viewport/卡片scroll-size不增长。父已查看宽窗深浅shell、宽暗/窄浅80%帮助代表原图。它属于renderer/测试窗口层，**不证明production-main、原生Browser或打包窗口**；更不覆盖随后新增的环境/供应商状态前景修复。支持性fallback、可信pointercancel注入等未覆盖项保留在原报告中。

固定pattern后景与固定菜单padding采样点，40/60/80/100四档实际RGB灰阶：暗 **67/58/50/42**，浅 **224/235/245/255**，DPR1与1.5两阶段一致；邻档确有像素差，100% filter none。8位像素alpha取整与CSS配方百分比不同，不能把测得0.854902等当成偏好值。旧冻结树Runtime调宽观测（after-100，含CDP开销）：154个rAF间隔median **6.100ms**、p95 **6.700ms**、max **12.200ms**、超过50ms为0；观察窗无longtask，LayoutCount增51、RecalcStyleCount增237。未设想象的性能预算，不代表任意硬件/长时负载资格。

### 状态前景增量及最终正常沙箱 renderer 验收

第二轮独立复审确认环境/供应商仍有raw error文字，并区分浅色success/warning的历史不足与本次材质的进一步放大。现统一接到公共可读状态前景，仅修改目标组件的`color`，原底色、border、业务与字体不变；没有全局重定向`--err/--warn`而影响思考动画等非目标。

父 `npm run test:presentation` exit0：sidebar **33/33、495断言**，preferences **21组、109断言**，materials **18组、1,497断言**，boot **58/58**，parser **5/5**，driver **72/72**。相邻环境UI **16/16**、供应商/OAuth UI **177/177**（fail/cancel/skip均0，386,291.724ms；auth-rebuild子套件971断言）通过。随后审批因UI-1-only契约拒绝直接`--ds-*`引用而43/44；父在公共Token补`--ui-text-danger`同源桥，两处审批改用该桥，没有放宽原断言。最终重跑materials **18组、1,499断言**、审批 **44/44**、settings **19/19**、primitives **9组**及diffcheck均通过；材质原16组886断言全部保留，增加2组613断言。

真实owner/scrim/tile/opaque菜单状态合成最低 **6.520:1**，普通灰阶最低4.562、危险动作4.620不变。新增消费者契约初跑因正则遗漏生产CSS已有fallback而失败，后按真实`var(--ds-bg-elevated-opaque, var(--ds-bg-secondary))`精确修正测试，未改产品来迎合测试。14个受影响CSS的 **1,185条显式排版声明**相对准确基线完全保持；比旧审计多12条是把OAuth原有CSS纳入检查，不是新增字体声明。第三轮独立聚焦复审已通过本轮增量：**Blocker0 / Important0 / Nit0 / Pre-existing1**；独立materials18/1499、env16/16、provider UI97/97、approval最终44/44、历史祖先opacity探针9/9，diffcheck exit0。未再启动第四轮自动修补。最终状态文字像素结果如下。

保留的历史问题：停用服务整行`.pm-service-row.is-disabled { opacity: .62 }`，其非portal菜单仍有启用操作，文字也会受祖先opacity影响。准确基线的DOM/条件/规则相同，本次改善而未加重（浅hover合成2.935→3.706）。在菜单伸到普通画布时，当前浅普通/hover合成4.111/3.706、暗hover4.241，仍低于4.5；这不是像素测量。新增菜单AA组只覆盖无该祖先opacity的状态，不能据6.520或单个启用行菜单推定所有服务状态通过。此项按REVIEW单列Pre-existing，不作为本轮默认阻断项，不隐瞒为“全局AA全过”。

最终一次真实 `node tests/sidebar-surface-electron.cjs --after`：`.shots/sidebar-surface-after-zFfs4t/results.json`，**422/422、失败0、207 PNG、15,456,206字节、230,596ms**。DPR1/1.5分别211/211，103/104PNG、5,623,349/9,832,857字节；两正常沙箱Electron44.4.3独立进程exit0、signal=null、timedOut=false、renderer errors与native stderr均空，harness正常停止。逐phase+id（含重复计数）与旧cHMq2L比对，原每期119项均存在，新每期92项，共新增184；207张PNG的bytes/SHA逐张匹配。只有这一次实际运行，没有修改产品或driver后偷偷重跑。

新增真实Environment/Provider状态矩阵共 **56PNG、104个像素样本**，两主题×40/100×DPR1/1.5全部通过4.5门槛。最小 **6.557723:1**，位于暗40%编辑错误banner message；计入真实`.pm-status-message`自身opacity .9，实际背景RGB[67,53,53]、ink[243,199,199]、合成ink[225.4,184.4,184.4]，完整scrim→glass→tile/tint及owner链保留。其它最低值：Environment success8.7769/warning8.6887/recommended6.9971/error callout7.6724/install error7.7083；Provider页面错误title10.1480/reason8.4078，正常启用行自身opaque菜单danger normal+hover8.1444。Provider菜单实测独立实色owner、filter none，不借ActionMenu代替；每期36条受保护API调用均拦截且expected，unexpected0，没有安装、commit、删除、认证、发现或真实模型调用。

`liveSourceStable=true`、`processRestartProof=true`：同TEMP profile与稳定origin、不同进程/bootId，首期保存356px/60%，第二期启动即恢复356/60；两期reload恢复另验，未以reload冒充进程重启。起止HEAD82、assets SHA `210aee917a46844b86e32205f8b596247c47a50b69bc2d3a6af8aa8c43c3d5b7`、产品diff SHA `57c5480772fd6111b78bd5402c9f7b71079eb984bc62f2ff4373aeb307dca7ea`、聚合driver SHA `8f4f7d1a6d263f72643fea2f56a541483be7db3ec9c11b398c31ff3cb2ee5f60`均一致。完整报告 **9,537,394字节**、SHA `b20d3ff8ba7257929af8f87078512abd2c912d1ef537ed52cb5ff58e90d6f23d`；不把大报告和完整诊断payload提交到仓库。

永久归档[13张after原图及摘要](ui/sidebar-surface-evidence/README.md)，共 **845,256字节**，与报告逐项核对，无裁切/缩放/合成；父实际查看暗shell、浅Appearance、安装error tile、最低对比度banner及浅DPR1.5菜单hover。证据仅为 **renderer-interaction-only / renderer-normal-sandbox-only**，不推定production main、原生Browser、packaged、真实Pi或模型；停用行opacity、unsupported-backdrop与可信pointercancel边界继续保留。

### 离线构建与产物资源一致性

最终状态前景及UI桥接后，`PI_GUI_ELECTRON_ZIP_DIR=<既有 Electron 缓存目录> npm run build:app -- --rebuild` **exit0**，完全使用既有依赖和Electron44.4.3 zip，未安装或下载。885项资源、SEA **121,978,880字节**（exe SHA-256 `924b39418b2063bfed4b5f6481188de9825f13d651df4bab3897743d4bb6f1b1`）、App入口 **246,324,736字节**（`71b9ed5105a31ad944f82376b0e66ea8b147068aafb16330a556f44bebe5a19f`）、整包350.2MB。实际路径为`build/Pi GUI.exe`与`dist-app/Pi GUI-win32-x64/Pi GUI.exe`，未安装或替换用户程序。

一次性TEMP资源校验器最终 **11/11、exit0、3,589.960ms**：staging/App精确集合及每字节相同；App/SEA真实后端拒绝未认证status、无项目/Pi，逐项HTTP读取 **683项、19,260,608字节** public资源并核对摘要；两自有后端按清理SIGTERM退出、stderr均0、源码起止不变。public集合摘要 `05317743695ee7cec19e7664f62c8dbc7c47665453634c7bd85818a40c757d8a`；报告系统TEMP `pi-visual-replies-ZQCCpS/evidence/presentation-packaged-assets.json`。这是资源/后端证明，**不是桌面窗口或正式安装证明**，不另定义canonical清单。

开发期间较早的11/11（3,369.284ms、19,257,747字节、`eecebf1d…`）及中间UI桥接前的11/11（2,818.188ms、19,260,491字节、`63b969d0…`）均保留为历史，不拿来证明最终字节。运行时zip内exe、既有安装exe与私有副本exe摘要一致为 `bf0fe749904ca9f713ccfb2427c519fa39d0bbd0337ba411ba08785802e8d548`；离线打包跳过远程SHASUMS，不冒称重验官方完整签名。SEA注入保留signature warning，构建exit0不等于签名通过。现有PDF Liberation来源审查警告仍在，不构成发布或再分发批准。

### 打包/native 专项准备（不计实际通过）

系统TEMP观察驱动`pi-sidebar-surface-packaged-driver-hOSxEB/driver.cjs`已准备，未改仓库：driver13/13、renderer/native模板27/27、安全边界38/38、PowerShell身份查询AST2/2；检查入口Electron import/spawn/socket均0。只读确认App资源976项（manifest仅换行差异按完整语义核对，其余975项逐字节）、Electron生产模块52项、平铺lib8项均匹配；冻结生产输入996项摘要`3f73ec3f09b923f086f776ff515fdc24e1edd4c1c278d9a800564df1140e2cb0`，backend摘要`21dd4b74ee8c8b1831d28de58bddd9ac0c999c099c726b6aebcc719ddf1e4b53`。首次manifest94/95bytes末尾换行失败保留，并有空白接受/替代main拒绝的合成回归。

实际运行只准在新的系统TEMP整包改manifest.main并新增观察入口，生产main/backend/preload/public保持原字节；观察原Browser工厂/参数/返回对象，不造替代controller或IPC，不弱化源码observer的nonproduction_main防线。准备阶段没有启动Electron、真实Browser或截图，**当前不证明实际窗口、正常退出或residual=0**，等独占GUI时段后另记结果。

### 打包专项失败与执行安全事件（已暂停，不自动重跑）

真实实验`pi-sidebar-surface-native-run-dL5WKH`的interactive内部 **182/182**、restore内部 **11/11**，代理报告实际观察到commit/Escape/lostcapture后的native几何/连续性及独立进程+reload恢复351px/61%。但外层在`all-owned-identities-gone-restore`超时，最终summary为 **qualification=failed、passed8/failed2**、73,579ms；**整体不通过**，不能用内部193项或finalResidual0替代完整验收。前两轮还有700→701×602的DPI请求假设及强制最大化挡住rail的fixture失败，原记录保留；最大化调宽可操作性仍未验证。

更严重的是，TEMP驱动`processRows()`只按`ParentProcessId`递归构建family，没有验证父子创建时序。它将PID128376（birth `639315381157810430`）归到本轮PID128300（birth `639315402957620130`），前者实际早 **2,179.981秒（36分19.981秒）**，不可能由这个新父实例创建，且marker=false。finally将“记录的精确身份”误当成“本任务拥有”，残留清理尝试了1项；代理报告该非实验旧进程被终止。父只读核查的exe路径哈希与当前Node可执行路径匹配，**无法从保存的命令哈希恢复任务身份或判定数据影响**。exeHash实际上是路径字符串摘要，不是二进制内容摘要。已记录身份不等于已证明授权范围；这是验收夹具的越界执行，不能归因产品泄漏或正常退出，也不能以PID复用是环境因素免除责任。

事故发生后，父已向该delegate发送取消，停止实验及自动清理/修补重跑；当时未启动canonical、后续GUI或未知程序恢复。只读证据：系统TEMP`pi-sidebar-surface-native-run-dL5WKH/evidence/restore-owned-identities.json`（SHA-256 `93a07a669769ba4d271862c817c8608cbd6599ed192fabdb1beb207a0d6930fa`）、`summary.json`（`27b7a8db9adce92470fd1ea2e781881559dcafa2cc8a058eee58489047d01c18`），父离线核查`pi-visual-replies-3TgpL4/cleanup-incident-offline.json`。原始记录的residual=0仅表示那份集合当前不在，不证明没有误杀。未擅自重启未知Node任务。

2026-11-29 用户明确要求「没做完的话继续吧」后，父只授权全新TEMP夹具准备，旧事故目录不覆盖。新方案取消外层自动终止进程，正常退出只能由实验自身走生产quit；失败或残留只报告、不按PID/family清理。仓库source driver的production-main亦已移除对旧`terminateOwned`的调用；超时保留失败及人工核查标记，逐代比较父子创建时间，仅作观察。新增12项无真实进程安全负例后driver **121/121**（原109保留）。这只是自验，不等于新TEMP夹具已独立复核或真实打包实验通过；原安全事件继续保留。

### 安全夹具独立复核与增量修正（仍未启动新打包GUI）

首轮独立安全审查为 **Blocker0 / Important3 / Nit0 / Pre-existing1**，不是UI第三轮的0问题结论。三项均可复现：I1 TEMP PowerShell查询把自己包含world的命令行纳入候选；I2 所有后代要求exe位于world内，与生产桥实际system cmd→固定Node形状冲突；I3 source production-main在首/后次查询或文件异常时跳过阶段报告及引用释放。历史项为上面的旧夹具事故链。此时明确禁止启动新打包实验。

父已作最小修正，待新的独立聚焦复核：

- 系统TEMP新副本`pi-sidebar-surface-safe-v2-nJUgNg`，上一轮`pi-sidebar-surface-safe-driver-XU2b1p`的23个文件、原事故准备17个文件保持原摘要。查询只排除精确`$PID`，不泛化排除PowerShell。原生成查询+合成Get-CimInstance的 **4/4**：正常root、自查询残留为空、另一marked PowerShell仍阻断、无关PowerShell不纳入；实际进程枚举/终止/GUI均0。
- 根App仍须world内、marked且原实例；后代额外只认可固定system cmd和实际fake-Pi shim Node的路径hash，保留可读字段、marker、逐代birth、known instance及orphan门槛。这些hash只是观察条件，不是终止授权。安全 **111/111**，原97保留、增加14项真实cmd→Node形状正反例；语法 **15/15**、renderer模板 **27/27**、AST **2/2**、保留证明 **50/50**。common/observer/renderer/scenarios及build/source pins逐字未改，原193项实际交互代码未删除也未重新执行。
- source production-main的全部post-spawn观察/文件路径归入try/catch/finally，失败保留固定安全code、未确认状态及尽力报告。活child/stdio只unref，不destroy、不kill、不猜PID树。实际函数VM桩 **12场景×3项=36/36**，含首/后查询、handshake、损坏/缺报告、list/copy/save失败、超时及正常正例；旧121全部保留，driver现 **157/157**。此为无OS/无真实写盘定向证明，不是实际production-main或打包层通过。

上述仅tests/TEMP增量，不改变已重建产品字节。v2当前证明文件为`v2-preparation-proof.json`、新syntax/safety/query-self结果；复制的v1报告只作历史，不能冒称v2实测。独立聚焦复核现已完成：**Blocker0 / Important0 / Nit0 / Pre-existing1**，I1/I2/I3均确认修复；复核未运行GUI、`--run`、`--after`、`--production-main`、真实OS进程查询/终止、网络或重建。可以进入后续独占GUI专项的调度与明确授权，但这不是GUI、合并或发版批准。

### 新状态像素驱动的历史冻结及后续实测

最初无窗口检查 **109/109**（原72保留、增加37），23个renderer函数、58条inline模板编译；真实Environment/Provider组件的内存DOM辅助验证9/9，语法及diffcheck通过。当时聚合driver SHA-256 `84b565293b79b9929d4394e83c5cbb3a82ff7f5228724d5ececf46d0140d075e`，尚未执行GUI，计划不能算实测。之后加入12项观察安全负例为121，并以聚合`8f4f7d1a…`完成上节zFfs4t的 **422/422、104真实状态样本、56状态PNG**。最后source异常收尾及36项桩使driver变为157；renderer矩阵未改，旧422仍绑定其原121版runner，不声称已用157版重新渲染。一次辅助DOM探针过早关闭jsdom导致迟到refocus错误，等待组件清理后9/9；产品未改。停用行祖先opacity明确保留为边界。

### 本地完整测试的失败与用户停止要求

2026-11-29 首轮真实`npm test`在`tests/collab-canvas.cjs`的「light theme token differs」失败，exit1、**356,692.365ms**、日志**161,337字节**，源码起止相同。记录系统TEMP`pi-visual-replies-3TgpL4/canonical-1795944479319/`；短路后未运行的链条不计通过。原因是jsdom返回自定义属性的原始字符串：两主题的`--ui-canvas`现在都为同源别名`var(--ds-surface-canvas)`，不能以该声明字符串相同推定最终颜色相同。测试最小增加别名解析，原72项保留，新增深浅canvas解析为实色的2项，**74/74**；没有改协同产品、恢复重复颜色定义或放宽主题差异断言。TEMP只读差分探针 **3/3**：准确82基线原测试72/72、当前74/74、故意把两主题改为同色时原差异断言仍正确拒绝。

第二轮`npm test`记录于`canonical-1795945090179/`。用户随后明确说「npm test不必了」，父已通过受控后台任务停止工具取消该轮，不再运行本地完整测试。原`run.json`保留`completed:false`及中断日志，不补写成功；只读查询记录的launcher PID63960及其直接子项已无结果，不据历史PID递归清理其它进程。**本地完整canonical未完成，不算通过；后续保留必要定向、UI与安全验收，PR仍遵循既有CI门槛，其结果待验证。**

### 新代码验收矩阵

| 场景 | 当前状态 | 需要的证据 |
| --- | --- | --- |
| 调宽默认/min/max/实时/键盘/reset | 本分支renderer层通过；打包层待验 | 33/495及zFfs4t真实输入；非OS硬件HID证明 |
| capture/cancel/blur/误 click/清理 | 行为及可注入实际路径通过 | pointercancel可信注入不可用；jsdom覆盖，真实lostcapture/blur/Escape验证 |
| 折叠/展开/搜索/普通与设置模式 | 本分支renderer层通过 | zFfs4t，保留既有owner与定向回归 |
| 宽屏/窄窗 × 深/浅主题 | renderer层通过；打包层待验 | 1320×820/700×600、DPR1/1.5，横向溢出0 |
| 中英文长标签、100%/150%缩放 | 本分支有覆盖；字体组合整体失败 | 组合150仅窄浅混合语言，font family/加载未测；DPR与应用scale分开，不声称系统DPI |
| 40/60/80/100% 玻璃、实时及 reset | 本分支renderer层通过 | zFfs4t实际range及同后景像素差异 |
| renderer reload 与跨进程恢复 | 本分支renderer fixture层通过；打包层待验 | zFfs4t同TEMP profile/origin、独立进程；组合仅局部恢复通过 |
| 不支持 blur / 减少透明度 | 媒体降级渲染通过；无API仅静态 | Chromium实际支持blur，未伪造不支持引擎证明 |
| 对比度、hover/active/selected/focus | 本分支常规/动作菜单及状态矩阵通过 | zFfs4t104状态像素样本最低6.5577，合成/实像分层；停用服务祖先opacity历史项不qualified |
| 多 Runtime / streaming / 长线程滚动 | 本分支renderer层通过 | zFfs4t真实形状fixture与DOM/草稿身份；早期性能仅观测数据 |
| 原生 Browser 与右栏几何 | 旧实验整体失败；新夹具未运行 | 内部交互不替代清理安全；旧Node事故保留；新夹具I1/I2/I3独立复核通过，实际窗口仍待专项 |
| 字体组合代码状态 | 非GUI分阶段通过；9a实际渲染失败 | VBUcGr在DPR1.5 help超时，315断言通过+1运行失败，未到107项不能算skip |
| 完整 canonical | 本地按用户要求停止；PR CI待验证 | 首轮失败及第二轮中断保留；不再重跑本地全量，不以其它线程CI代替 |
| 独立复审 | UI三轮及安全增量复核已收敛 | UI最终Blocker0/Important0/历史1；夹具复核Blocker0/Important0/Nit0/历史1，I1/I2/I3已修复 |
| 产物重建与资源一致性 | 通过；实际窗口另验 | 最终离线build、683项19,260,608bytes、资源11/11 |

## 8. 字体专项并行检查

双方使用各自 worktree，按声明区块精确合并。字体方维护 family/weight/size/leading/tracking；本任务维护颜色、材质、几何。

- 已知共享边界：`tokens.css`、`app-shell.css`、`styles.css`、`appearance.js`、`theme-init.js`、`package.json`、设计规范。
- 字体方冻结产品候选：`b5eade3bf558751f5017dbcfdd56df6f5b938d50`。它包含 main82、原字体改动和 `5cca2f166bf7e4c7afe67742cd9d21c393039f73` 的两处 CSS 修复；b5 仅再改 driver/tests/report，产品树等价5cca。不再采用旧f95驱动或旧验收数字。
- 字体方报告两轮独立审查三项均 fixed，browser90/90+补充8/8、desktop47/47+App15/15；这些只证明其独立分支，不能代替本分支合成树回归。最终归档 SHA `6436156d6f2c0ddff3861ceba1635ddc9a7edc84` 仅文档与6PNG，相对b5全部非文档树不变，public tree `283d02c836b52659c6cd9204e2acac042b4bba48`；字体独立 [PR #119](https://github.com/HYJ1817/pi-gui/pull/119)，head6436156d、base main82。其CI由字体线程跟进，不替代本分支证明。
- 字体PR后续 head `6b4e31ecb4c39bc98f3856b0d9a98c83784d14d6` 仅再改`tests/ui2-visual.cjs`及报告：修正旧14px/1.6断言与新字体角色的契约，字体方报告visual57/57（原55保留）和UI组28/28；其产品树仍为283d02c8。首轮CI失败保留；字体线程报告最终[run46239808642](https://github.com/HYJ1817/pi-gui/actions/runs/46239808642) attempt1、merge `d27efa7ca6dae1beb3496477da24b458d8885ad7`，8/8jobs成功、canonical371/371命令（core289/ui28/security28/native4/faults22），fail/cancel/interrupt/skip/unexecuted均0。此为字体PR独立证明，不视为本分支证明。组合第二阶段应纳入6b测试增量并独立渲染合成树，不因纯测试/报告变化重复字体产品历史渲染。
- 已冻结本分支34个产品/测试输入为157,139字节patch，SHA-256 `1e6a4a55c7e158dd4b7d1386abb86a4a73aaa5eca34af33b99cd9a61501950df`；隔离树逐文件34/34一致，快照commit `38ea1294d1c6660858f3aa324ef55fad56965ff7`，与固定b5的本地合成merge `2ec700802e4b56362372203e22f2c5f714d1c1b4`（tree `0fa35aa7041f47116536df332bffdb74fa44764a`）。不是交付分支提交，不改变字体或父checkout。
- 冲突3文件5块：package test字段保留原207个顶层步骤并增加展示/字体两个alias；Runtime Composer/picker及styles的modal/pop均逐声明同时保留feature材质与字体字重/行高，未整文件取ours/theirs。Appearance相对字体候选只新增surface控制，theme-init只新增sidebar/surface boot；字体读取语义不变。
- 该组合树非GUI实跑exit0：展示 **33/495、21/109、13/633、58/58、5/5**；typography **15/15**、字体driver **11/11**；font-picker **57/57**（基线49+新增8，无减少）、theme **47/47**、settings **19/19**、primitives **9组**。计划validate为 **376 leaves**，仅列单未执行完整canonical；含Electron的test:primitives整alias未运行。
- 相对b5严格CSS补充审计：**38/38 CSS、1962/1962排版声明**一致；13个feature改动CSS中的1242声明保持，两新增CSS严格0声明。非共享owner **49/49文件**逐字节一致（feature25/font24，含字体资产、license、实现与测试）。证据系统TEMP `pi-sidebar-combination-phase1-cf748af0/phase1-report.md`、`combination-owner-css-audit.json`及冲突delta。实际组合渲染仍待第二阶段，不拿非GUI或字体单分支截图代替。
- 第二阶段字体输入更新：原组合2ec无冲突合入精确6b，固定HEAD `d984dbd5a642c3a2716ebc03ab87a9dc0e8b034a`，parents2ec+6b，tree `c6c6f64aa3bd7e5b0e205d74639df4e250f3c683`；组合public tree `edf85f0b838c585dde640da6ed60b45ce91ac459`与2ec相同。实际只增量9文件（ui2-visual、2MD、6PNG），9/9字节等于6b，public/server/electron/scripts/package*均无变更。资源/契约15/15、字体driver11/11、TEMP输入helper契约13/13；语法/diffcheck通过，计划376仅validate。未跑ui2-visual浏览器57项，45个静态调用点不冒充视觉通过数。一次undefined合成负例触发旧日志`JSON.stringify(...).slice`错误，对拍b5/6b均同，保留失败而未修改候选；不报为本次引入。报告系统TEMP`pi-sidebar-combination-font6b-cf748af0/font6b-update-report.md`。当前仍未包含父最终材质delta，实际组合渲染待验。
- 阶段2父最终材质增量已在d984上精确合入，固定HEAD `858db50b758e4be4d8d5338136b1f60c80fb8ac1`（parent d984），完整tree `0c4e2912c508193e8ad41ca313a5e688038d5265`、public tree `83527a5df8b1825495f85251c4470ef8fa65fcd3`，工作区干净。父patch132,783字节、SHA `84083775cc4a7af9816f31517d7197b043559e7fed83711cdcf0ebbbad70636b`；16/16输入文件/独立TEMP index重建tree精确。首次直接apply检查tracking旧上下文失败后，三方应用全部干净；16/16文件逐行增删与父输入一致，未整文件取舍。组合patch132,812字节、SHA `34aaf5c53ad760660b10e2a7ca8a01de61f57ea66694dce6632c76df32901e6d`。
- 本阶段组合实跑：sidebar33/495、prefs21/109、materials18/1499、boot58、parser5、旧driver无窗口72；字体资源15/driver11、font-picker57、theme47、settings19、approval44、environment16、primitives9组；Provider/OAuth四套97/46/52/32（共227，含nested reporter，非父177口径），全部exit0。准确d984基线materials13/633与approval44先跑成功；材料新增866断言，无删减。严格union **38CSS/1962字体声明**保持6b，**61/61非shared文件**逐字节匹配各自owner；相对字体6b的正式boundary **14CSS/1254声明**（比父1185多69条是保留字体输入，同parser逐文件已核对）。计划 **377 leaves**（295/28/28/4/22）仅validate。报告系统TEMP`pi-sidebar-combination-phase2-cf748af0/phase2-nongui-report.md`。尚未跑组合GUI/canonical/build，旧238-check driver未实际启动，不冒充最新状态像素证明；独立树未构建，只有跑源码版才看得到。
- 阶段3仅合入最终4文件test-only增量，固定HEAD `9a0816f13221cd95fc8951789b88354aa7131569`（唯一parent858），tree `a546ceb79f351cdeba72e7bfe8d7e4f5333f3ad7`；public仍精确为83527a5d。输入 **54,294字节**、SHA `c32a3a17b54bfc88a64d99d7e6d4c18aae677710c359b8b49f6e856f85218fb4`，4/4文件及独立TEMP index重建fa1b942a精确；组合提交完整diff与父补丁逐字节相同，无产品/字体/文档/package增量。定向driver **121/121**（109+12安全）、collab **74/74**、正式boundary **14CSS/1254**、严格union **38CSS/1962**、非shared **62/62**（新增纳入collab测试）均通过。原72条collab与桌面矩阵保持，AA仍4.5；旧858的collab失败实际复现保留，不追认为成功。报告系统TEMP`pi-sidebar-combination-phase3-cf748af0/phase3-nongui-report.md`；没有GUI或新像素结论，实际组合渲染须固定此HEAD。
- 固定9a后唯一一次组合`--after`真实运行 **exit1、completed=false、qualification=unverified**。原始`.shots/sidebar-surface-after-VBUcGr/`；DPR1完成211/211、103PNG/7,019,741字节/108,404ms；DPR1.5在104条断言通过后发生`condition_timeout:modal-help-visible`，75PNG/8,595,124字节/92,349ms。总315条断言通过，另有1个运行失败，不是整体315/315通过；178PNG/15,614,865字节、总208,261ms，178/178原图bytes/SHA/IHDR核对相符。少出的107项是中止未达到，不是删断言或skip。
- 失败场景为DPR1.5/700×600/dark/glass100/应用font-scale1.00；Modal及help按钮存在，Popover未显示。前一glass80通过，但现有证据不足以区分产品、输入时序或fixture根因。DPR1.5最后8项help几何、全部新status及最终reload/persistence/errors检查未到达；不借父422或字体单分支补足。父已查看失败原图和字号150原图，安排只读根因分析，未授权无记录重跑。
- 组合实际raster已到达的opposite-backdrop最低5.365609890644538:1；仅DPR1新status52样本，最低6.557723313698723:1，DPR1.5 status为0未到达。应用字号1.50确由Appearance设置，两DPR各有窄浅混合中英一图（PNG700×600/1050×900）；CSS label13/20→19.5/30px、input14/24→21/36px，document横向700。不代表完整字号×主题×页面矩阵；英文长label均1.00，标题确有ellipsis，不称全文无截断。冻结metrics没有computed fontFamily/document.fonts/实际glyph face，Allo+MiSans标签不等于字体实际加载，这部分未验证。
- 局部独立进程width356/glass60恢复通过，同TEMPprofile/origin、不同boot，但不改变总体失败。起止clean HEAD9a/fulltree a546ceb7/public83527a5d/assets `f9b76a09ad49b281ade32022b10e0da2e7fc521bc442a968c1b9defc6349295b`与三driver聚合`8f4f7d1a…`完全稳定；两个直接child code0/code1、signalnull、外层timedOutfalse，内部条件超时仍是失败。fixture销毁本次窗口，harnessStopped=true，GUI已释放；未做PID/树/命令匹配清理，未知残留未查未杀。完整报告系统TEMP`pi-sidebar-combination-renderer-cf748af0/source-renderer-failure-report.md`（SHA `b0ce012bc593f07831da58ed2036489b60a3a903326767619421cd6405e0e1b4`），results SHA `efa57aae9e12e33ca4d839ce8070c55fa7b01b02ece076d519df28905f66f3cf`。仅renderer层，无canonical/build/production-main/native/packaged结论。
- 不修改字体方工作树、不合其未提交快照。交付分支以刷新后的准确main82为基线；字体PR119尚独立，以上本地组合树不等于字体已合入交付分支，更不构成合并main许可。组合回归须记录最终固定SHA和新增修复，不把无Git冲突等同无行为冲突。

## 9. 失败、限制与回滚

- 修改前 Electron 的 GPU cache / network context 环境诊断未导致 renderer 检查失败；正常沙箱资格仍需独立运行，不能由该 49/49 推定。
- 不依赖真实 Pi、账号或付费模型；真实模型专项未授权，不自动运行。
- 首轮独立只读复审：Blocker0 / Important1 / Nit0 / Pre-existing0，检查28个tracked与14个untracked文件。确认鼠标拖动时焦点仍在输入框，handle-only Escape监听不能取消，并可能进入原有Stop；独立探针4项失败路径+1项对照确认。父已用drag-session全局capture修复并新增真实输入目标回归（33/495），独立增量复核及真实键盘验收仍待完成。
- 正常沙箱 after 将复审风险证实为 Important：`.shots/sidebar-surface-after-Jwg7Hq/` **8/9、exit1、3PNG、8.750秒**，源码起止摘要一致 `412cdbd2e48ed84c91729fba978b6622f29eeb729c25eca2bb2c0617f8dcf0d1`。80%时卡片 `blur(18px) saturate(1.12)` 将其 fixed help 变为包含块并裁切；实际pop位置982/630.672、尺寸48×804（预期left541/top297），不可见且撑出横纵滚动。100%无filter时实际541/297、280×95.562，正常。父已用manual原生Popover顶层绘制、原DOM/ARIA归属和无API内流降级修复，补生命周期/独立确认测试；真实重跑仍待结果。
- 第二项正常沙箱 Important：`.shots/sidebar-surface-after-79WfKb/` **34/35、exit1、7PNG**。40%暗glass叠白色fixture后景的实际ActionMenu危险文字 `#f87171`，无文字padding背景像素 `rgb(73,73,73)`，对比度 **3.255:1**；普通文字 **7.900:1**。这是本次透明材质扩大既有danger色的风险，原静态灰阶枚举未涵盖。父改为所有危险按钮/菜单共用原有danger-ink配方，混合比例85%→32%，补全普通及10/16/22% tint枚举，合成最低4.620:1；实际像素验收仍待结果，未放宽4.5门槛或改fixture遮盖。
- 第二轮独立增量复审最终结论为Blocker0 / Important1 / Nit0 / Pre-existing1（不能只引用补充检查前的0问题报告）：Escape差分探针22/22、帮助生命周期42/42，原修复通过；新增env真实错误DOM6/6、provider菜单/错误owner DOM11/11及颜色合成确认raw error遗漏。暗opaque错误banner基线取整范围4.5627–4.6297，本次4.4302–4.4962；安装错误tile的glass透传也使双主题最通透状态不足4.5。Provider row-menu有独立实色owner，未误描述为直接glass透传。浅色success/warning历史不足另列，当前修复与像素证明见状态前景增量节。
- after驱动另一次`.shots/sidebar-surface-after-ZBt4tf/`在已记录74/74后因Runtime B输入`hidden_target`退出1、32PNG；根因是fixture setup用mount slot控制可见性而switch仍切root.hidden。仅修driver同一可见性owner，未改产品；随后cHMq2L完整238/238使用修后driver。失败不计为通过，证据保留。
- sidebar作者首轮29/30、436断言中的失败是jsdom/cssstyle不保留custom-property !important的fixture假设，改为比较真实初始化前priority；原断言保留，后续32/459、修复Escape后33/495。
- 材质审批套件初次43/44，删除重复背景、复用公共modal-card后44/44；未改契约或删断言。
- before两次驱动失败分别为错误假设侧栏改名是Dialog、错误假设非空搜索一次Escape就关闭；按真实基线改为顶栏菜单改名与两段Escape，保留`.shots/sidebar-surface-before-S0ORQE`和`...-are6fq`，最终H6clgG通过，未为此改产品。
- 共享按钮作者基线曾38/40，深浅keyboard focus两项outline:none；未取得独立根因证据，不能预先称为纯环境问题。完整canonical仍须如实处理。
- 早期测试计划检查在材质测试文件尚未落盘时失败，文件补齐后计划374leaves通过。一次误带`--group ui --list`实际启动了ui组而非仅列出，未形成完整组证明；后续仅`--validate`核对计划，没有将该不完整运行计为canonical。
- 隔离字体组合首次调用可选CSS审计时，helper将「当前已跟踪新增CSS」误认为「基线已存在」而git show失败，不是字体声明不一致。父改为用base ls-tree判定存在；TEMP合成Git fixture **3/3**证明已提交无字体新增CSS通过、新CSS加字体及旧CSS改字体仍拒绝；parser仍5/5、原树13/1173不变。保留组合首次失败，不把它计为通过。
- 思考动画现有套件复验 **90/90**；thinking-dots.js/css、messages.js及动画keyframes/颜色/时间轴未改。本次入口smoke复验仍 **1339/1339**，没有断言减少。
- 独立安全复核已确认本轮三项增量修正：I1精确排除查询自身PID；I2仅对固定system cmd与实际shim Node后代放宽观察身份且保留逐级birth/known/orphan门槛；I3 source production-main所有post-spawn出口保留失败报告并只unref活引用。复核命令与实测数字为仓库driver **157/157**、新TEMP语法15/15、renderer27/27、安全111/111、合成查询历史4/4、保留核验50/50；effect guard禁止调用0。未运行真实GUI/OS查询/终止/网络、npm test或重建，因此不能把安全桩通过写成实际打包通过。旧越界清理事故和Pre-existing1继续保留。
- 最终剩余风险与复跑历史继续补齐；不得删除断言让验收变绿。
- 回滚：按业务/测试/文档提交边界回退本任务提交并重建对应产物；本地新增纯展示偏好应可由旧版本忽略，不迁移或改写真实会话。安全回滚不得恢复旧unsafe驱动的终止路径。

## 10. 交付状态

产品提交为 `616a1c1322becfd4723017454a53921b9050b859`（`feat/sidebar-surface-system`），功能 worktree 的桌面包已重建。本分支不包含独立的 `feat/settings-logs-diagnostics` 整合。**整体验收未通过**：低不透明度在反差后景上的 AA 失败仍在；真实打包窗口/原生 Browser 专项也未获通过证据。按用户要求未运行本地完整 `npm test`。功能分支推送用于留存此快照，不代表 CI 通过、合并或发布。
