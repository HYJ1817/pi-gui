# P0：全局动效与交互连续性审计报告

状态：P0 只读审计、方案设计与实施规划。本文不授权或实施 P1/P2 产品代码变更。

审计基线：`origin/main` / `1a7aefd1ac00a4652e12b04e68485b18e5f13431`（2026-12-05 复核）。

## 1. 结论摘要

pi-GUI 已有若干正确的动效基础：公共锚定菜单拥有独立的定位、视口夹紧、方向翻转、监听清理和回焦流程；项目文件夹展开已有高度/离散显示与 reduced-motion 分支；会话、工作记录和执行时间线已经拥有稳定节点身份、焦点转移和阅读位置保护；纸飞机、Thinking、复制、通知铃铛、技能扫描、更新进度、欢迎页吉祥物等已验收效果有明确保护边界。

当前全局运动仍呈现“局部有动效、组件之间缺少连续契约”的状态。公共 action menu、picker、popover、model picker 和 modal 多数是挂载后立即出现或通过 `hidden` 切换；列表重排主要依靠重新绘制或自然布局，尚未形成通用 FLIP；右侧 pane 的 `transition:none` 是保护原生视图几何的有意选择，不能被普通淡入动画覆盖。两组 Token（`--motion-*` 与 `--ui-*`）存在近义值、消费者交叉及未使用定义，不能在 P0 通过全局改值机械合并。

本轮可以确认的视觉证据来自离线 Chromium fixture：项目/会话展开与收起具有现有高度过渡；项目动作菜单当前仍是即时出现；右侧 work pane 在 1280×800 下为 392px，并保持 `transition:none`。这些是对当前审计 fixture 的观察，不代表所有页面或主题已经通过动效验收。Chrome CDP 未连接，无法操作用户真实 Chrome；共享 `node_modules` 中的 Electron 正常沙箱无法启动，但相同 73 个发行文件的 TEMP 副本可以正常沙箱启动，并在 app-shell fixture 中完成 14/16 项。该对照显示相同二进制在不同路径上的启动结果不同，将阻断范围缩小到路径/执行环境差异，具体原因尚未确认。菜单检查与当前四项菜单内容不符；另有精简宿主缺少 handler 的日志，但第二项 fixture 失败的根因尚未确认。

建议 P1 先收敛公共浮层的动画 contract，P2 再分别处理折叠、稳定身份列表、搜索/标签和工作区几何。Browser 原生视图、Terminal/PTY 和 dock/overlay 单列风险门；在有正常 Electron 沙箱和真实窗口证据前，不把它们标为已验收。

## 2. 基线、工作树与证据身份

| 项目 | 结果 | 解释 |
| --- | --- | --- |
| 远端主线 | `origin/main=1a7aefd1ac00a4652e12b04e68485b18e5f13431` | 作为源码审计目标；与用户给出的参考 SHA 一致。 |
| GitHub 活跃事项 | 开放 PR `HYJ1817/pi-gui#120`（base `main`）；开放 issue 查询为 0 | PR 是 UI Moments 集成审计/计划文档；均为本轮 GitHub connector 查询结果，不代表其代码或 CI 已验收。 |
| 当前主工作区 | `C:\pi-GUI`，`HEAD=e5409a7e`，相对 `origin/main` ahead 2 / behind 12 | 不能把该目录的源码状态直接当作主线审计基线。 |
| P0 审计工作树 | `C:\Users\21022\.codex\worktrees\pi-gui-p0-global-motion`，detached `HEAD=1a7aefd1` | 本报告与证据图应以此目录为准；目前有文档修改和证据图，尚未提交。 |
| 文件写入 | 临时文件写入、读取、删除成功 | “无法写入文件”不是当前持续环境故障。 |
| 代码变更 | 未修改 `public/`、`electron/`、`server/`、测试、依赖或 CI | 本阶段只落地报告和全局规范补充。 |

历史 UI Moments 截图和定向数字只证明其标注的旧提交，不自动证明当前 `origin/main`。本报告将源码事实、当前 fixture 观察、历史证据和未验证项分开记录。

## 3. 源码与生命周期审计

### 3.1 公共浮层与选择器

* [`public/ui/anchored-menu.js`](../../public/ui/anchored-menu.js)：通过 portal 挂到 `body`，测量后按视口边界夹紧并在上下空间不足时翻转；由调用方持有 controller。`ResizeObserver`、滚动/resize/workspace-view 监听、reposition rAF、关闭时的 listener/observer/rAF 清理和 `aria-expanded`/`aria-controls` 回收已经集中在一个生命周期内。这是 P1 的最佳动画入口，定位算法不应因动画重写。
* [`public/ui/action-menu.js`](../../public/ui/action-menu.js)：侧栏项目/会话动作菜单为全局单例，打开新菜单先关闭旧菜单；支持 Escape、方向键、Home/End、外部滚动/resize 终止和触发控件回焦。当前挂载后立即量测，没有动画句柄。
* [`public/ui/picker.js`](../../public/ui/picker.js)：复用 anchored menu；选项刷新时保留当前 value 和聚焦项，键盘导航不会因重绘丢失。CSS 主要承担外观和测量态，没有打开/关闭连续动画。
* [`public/ui/popover.js`](../../public/ui/popover.js)：composer/model 使用 persistent DOM；open/close 通过 `hidden`、类和内容重建完成。help 模式优先使用原生 Popover API，兼容路径走 inline 定位。关闭监听 Escape、outside、resize 和 window blur；没有可取消的打开/关闭动画。
* [`public/ui/modal.js`](../../public/ui/modal.js)：普通 modal 复用 card DOM，每次打开清理并重建内容，使用 instance token 防止迟到结果；confirm modal 有独立取消路径。业务状态不依赖动画结束，适合后续按 modal 角色增加差异化几何过渡，但不能让所有弹窗共享一种淡入。
* [`public/ui3-model-picker.js`](../../public/ui3-model-picker.js) 与 [`public/ui3-model.css`](../../public/ui3-model.css)：业务模型/Thinking 状态由外部渲染选项和 RPC 持有；最近项、provider 展开、搜索和聚焦是 UI 状态。Thinking 短锁是状态提交保护，不能改造成等待动画；现有 slider thumb 的短过渡和 reduced-motion 分支须保留。

### 3.2 列表、折叠与消息节点

* [`public/conversation-work-log.js`](../../public/conversation-work-log.js) 采用稳定原节点排序/adoption，折叠前捕获 reading position，必要时转移焦点并恢复选区；它不是新的会话所有者。
* [`public/execution-timeline-view.js`](../../public/execution-timeline-view.js) 对任务/详情折叠使用 `preserveScrollAround`，对分页淘汰的 focused row 先转移焦点；rAF 主要用于 clip/布局测量和取消。任何高度动画必须从这些契约接入，不能以第二套 DOM 或 `scrollIntoView` 取代它。
* [`public/app-shell.css`](../../public/app-shell.css) 已有项目文件夹展开的 `interpolate-size`/离散 display 处理和 reduced-motion 分支。它是当前应优先保留、只在真实录制证明需要时再调整的效果。
* [`public/styles.css`](../../public/styles.css) 还有 Thinking/attachment/timeline-more 的小范围 opacity，以及新消息/tool group/note/working 的约 3px rise。源码存在不等于视觉质量已确认；流式增量和并行会话要单独检查是否重复触发。

### 3.3 工作区与原生视图

* [`public/right-pane.js`](../../public/right-pane.js) 是 pane 几何、native view 遮挡和生命周期的唯一 owner。dock/overlay 按剩余聊天宽度决定；rAF 合帧 viewport geometry，ResizeObserver/MutationObserver 负责遮挡同步；关闭只隐藏 root，实例、DOM、Browser 和 PTY 保留。
* [`public/ui4-pane.css`](../../public/ui4-pane.css) 明确使用 `transition:none`，以保证调宽和原生视图同步。这不是可直接删除的“缺少动画”，任何面板动效都必须先证明 native `WebContentsView` bounds、点击命中、detach/attach 时序和 PTY 生命周期仍正确。
* [`docs/work-surfaces.md`](../work-surfaces.md) 规定“隐藏不等于关闭”，Browser detach 后重新测量再 attach 同一实例，Terminal 保留 controller/PTY，不自动夺焦。P2 的 pane 候选必须以这些 owner 契约为验收前置条件。

### 3.4 动效 API 盘点

基于 `origin/main` 的 `public/` 与 `electron/` 静态盘点：没有发现 View Transitions API；产品交互级 Web Animations API 主要是 [`public/composer.js`](../../public/composer.js) 的纸飞机发送动画，具有同 id 取消旧动画和 reduced-motion 分支。其余大量 `requestAnimationFrame` 用于滚动、布局、测量和合帧，不应被算作运动系统。CSS 大致库存为 `styles.css` 54 个 transition、8 个 animation、5 组 keyframes；其余 primitives、app-shell、agent-execution、attachments、ui4-pane 和 extensions 各自有局部声明。具体数字是源码库存，不代表实际每个声明都在可见场景生效。

## 4. Token 审计

`public/tokens.css` 同时存在两族 Token：

| 族 | 定义 | 当前调用特征 | P0 判断 |
| --- | --- | --- | --- |
| `--motion-*` | `fast=150ms`、`normal=200ms`、`slow=300ms`；ease-out `.22,1,.36,1`，ease-in `.4,0,1,1`，standard `.2,0,0,1` | fast 有 17 个有效 CSS 消费者；normal 仅少量使用；slow/ease-in 多为定义未用 | 适合作为语义运动族，但不能未经保护项盘点直接改值。 |
| `--ui-*` | `fast=60ms`、`snap=120ms`、`base=200ms`、`sheet=180ms`；ease-out `.165,.84,.44,1` | snap 在 slider、反馈和若干基础过渡中广用；sheet 主要侧栏 disclosure；base 与 motion-normal 近似 | 视为兼容/历史族，先按消费者迁移，不能机械合并。 |

近义值不代表相同语义：`ui-base=200ms` 与 `motion-normal=200ms` 的组件频率和保护边界不同，`ui-fast=60ms` 也不能直接替换 `motion-fast=150ms`。P1 应先建立“反馈、浮层、重排、折叠、面板”的语义映射和逐组件回归，再决定是否保留兼容桥。

## 5. 参考设计与技术取舍

### 5.1 文章

参考文章：[Optimizing Animation in Desktop, Web and iOS Apps: A Tutorial](https://zacharyzhang.com/blog/app-animation)。本轮取得了文章正文和图注，但没有成功播放 iframe demo，因而以下是公开正文的设计启发，不是演示实况结论：

* 以源控件/卡片和目标面板的真实几何关系建立连续性；
* 用 First/Last rect 测量和 FLIP，Invert/Play 主要使用 transform，保持稳定 DOM 身份；
* 让内容晚进/早出，避免新旧文本长时间重叠；
* 新操作可以接管当前帧，返回或关闭沿当前视觉状态反向；
* Reduce Motion、焦点回归、极端尺寸和中途返回应是验收项，而不是补丁。

文中 `cubic-bezier(.32,.72,0,1)` 只能作为候选曲线，不是 pi-GUI 全局默认。文章演示是否适合桌面应用，要以当前定位、材质和状态 owner 实测决定。

### 5.2 T3 Code

本地 T3 Code 快照 `ccc1feb15572c422fbdce26ba6077b91459cfd47`（本机源码根 `C:\pi-gui-reference\t3code`）中的 `apps/web/src/components/Sidebar.motion.ts` 展示了稳定 HTMLElement identity、首末位置快照、150ms ease-out 位移、离开项 inert clone、快速 layout update 的 remainingOffset 接管、reduced-motion 跳过和 dispose/cancel 清理。该源码是静态参考，尚无本轮 live playback 证明；150ms 也不直接成为 pi-GUI 参数。

其 dialog/popover/collapsible 源码按组件区分 origin、scale/opacity、方向和高度过渡，说明动画应放在实际 popup/面板上并保留定位 owner，而不是用一套全局淡入覆盖所有角色。

### 5.3 PI-Desktop

仓库历史研究报告记录了固定 PI-Desktop commit 和静态源码/截图审读；本机没有可运行的 PI-Desktop 安装目录。本轮不把历史截图或报告中的“效果良好”升级为当前动态证据。它可用于查找菜单、Panel、Collapsible 和 reduced-motion 的设计方向，实施前需重新核对固定源码和当前 pi-GUI 的 owner 差异。

## 6. 当前运行勘察证据

### 6.1 离线 Chromium fixture

路径：[`tests/visual-harness.cjs`](../../tests/visual-harness.cjs)、[`tests/app-shell-electron.cjs`](../../tests/app-shell-electron.cjs)；证据图：[`global-motion-p0-evidence`](global-motion-p0-evidence/)。

| 场景 | 观察 | 证据身份与限制 |
| --- | --- | --- |
| 项目/会话展开 | 现有高度过渡约 180ms | 当前离线 Chromium fixture 的采样观察；不是逐帧精确测量。 |
| 收起后快速重开 | 约 60ms 关闭、约 110ms 重开时可从当前几何继续 | 说明现有实现有中途接管迹象；需在后续录制中记录 `getAnimations()` 和真实帧轨迹。 |
| 项目动作菜单 | 点击后即时出现；约 112ms 采样内未观察到 opacity/transform 插值 | 不是“源码没有 transition”的推断，而是本次 fixture 操作观察。 |
| Escape | 动作菜单关闭后焦点回到触发控件 | 当前 fixture 观察。 |
| 右侧 work pane | 1280×800 下显示 392px，CSS `transition:none` | 与 native view 几何保护一致；不能直接添加整 pane 淡入。 |

补充的逐页 DOM 采样来自本轮打开的 T3 preview renderer：UA 为 Windows x64、Chrome 152 / Electron 44.10.1，视口 1280×800 CSS px、DPR 1.5、dark、`prefers-reduced-motion=false`。这是真实渲染的离线 fixture 页面，但不是用户本机 Chrome 或目标 Electron 44.4.3。会话动作菜单 Escape 后确认焦点回到原触发按钮；项目动作菜单打开后的 20 次 `requestAnimationFrame` 采样均为 `transition-duration: 0s`、opacity 1、transform none、`getAnimations().length=0`，因此当前浮层是即时出现，没有发现插值。

同一 renderer 对项目折叠区做了显式交互：折叠时 `aria-expanded=false` 与 `hidden=true` 即时写入，元素几何/透明度随后从约 115px/1 经过 97、82、70、60、8px 及 opacity 0.97、0.90、0.81、0.70、0.02 到零；过渡中有最多 5 个活动动画，稳定后为 0。CSS 计算时长为 180ms。展开约 70ms 时第二次触发反向关闭，采到中途高度约 97px、opacity 0.87，随后到 0，动画句柄清为 0。远程采样存在帧间调度停顿，故这组值证明状态、尺寸/opacity 协同及中途反向路径可运行，不作为逐帧匀速、精确实际时长或掉帧结论。

### 6.2 Electron 重试结果

第一次使用共享路径 `C:\pi-GUI\node_modules\electron\dist\electron.exe` 时，Electron 44.4.3 在正常沙箱下连 `--version` 都以 `-2147483645` / `0x80000003` 退出，`--disable-gpu` 不能改变结果；因此 app-shell 没有 renderer 输出。

随后将 `dist` 下 73 个文件复制到 `C:\Users\21022\AppData\Local\Temp\pi-motion-env-e9a5acdb71b04a88a6feb98f207ff204\runtime`，逐文件 SHA-256 对比为 0 个不一致。该 TEMP 副本在正常沙箱下返回 `v44.4.3`，并运行 app-shell fixture：

* `normal sandbox and DPR 1.5` 通过；
* 共 14/16 检查通过，生成 6 张截图和 1 张 native caption 截图；
* `render-process-gone` 为空；
* 会话菜单检查失败，因为当前菜单实际有“AI 生成标题、重命名、归档、删除”4 项，而 fixture 仍断言 3 项且把“重命名”当第一项；
* 第二个失败检查名为 `Electron scenarios completed`，details 是通用 `executeJavaScript` 执行失败；results 未保留具体脚本原因，故根因未确认；
* 运行时另有 `runtime-browser-preferences` 和 `app-update-state` 的“无 handler”日志，符合精简 app-shell 宿主未注册生产 handler 的情况，但它们不是 results 中记录的第二个失败检查，二者因果关系未确认。

只读 `icacls` 对比还发现：源路径 `C:\pi-GUI\node_modules\electron\dist\electron.exe` 继承了 `Mandatory Label\Low Mandatory Level:(I)(NW)`，而内容和 SHA-256 相同的 TEMP 副本没有该低完整性标签，并带有当前用户的临时目录权限。源路径还继承了 `Everyone Deny DeleteSubdirectoriesAndFiles`，但没有发现 traverse/execute deny。最近 3–14 天的 Application、WER、Code Integrity、AppLocker 和 Defender 事件中没有与 Electron 或 `0x80000003` 对应的记录。这些是与路径差异相符的环境线索，但尚未证明哪一项导致启动结果不同。

这次对比把原阻断缩小为共享 Electron 安装路径/Windows 执行环境问题，尚未确认具体是低完整性策略、ACL、进程缓解、安全软件还是路径状态的哪一项导致沙箱初始化失败。不能用 `--no-sandbox` 代替正常验收；TEMP 副本只是诊断和可重复验证的环境 workaround。

### 6.3 未完成的真实勘察

Chrome CDP 检查仍报告 `chrome: not connected`，CUA preview host 上轮报告 `host unavailable`。因此真实用户 Chrome、iframe demo 播放、完整主题/窗口矩阵、Browser `WebContentsView`、PTY 和 packaged Electron 仍为未验证。不能把这些空白写成视觉缺陷或已通过。

## 7. 优先改造候选（最多 10 项）

候选按交互频率、感知收益、公共复用、状态风险、可逆性和独立验收性筛选。以下 7 项进入 P1/P2 规划；其余场景标为保留或暂缓。

### C1：公共锚定菜单连续入场与反向关闭

1. **界面/触发**：项目/会话动作菜单、公共 Picker、通知/用量浮层等由按钮或输入控件触发的 anchored surface。
2. **现有表现/复现**：在离线 Chromium 中点击项目三点菜单，面板即时挂载；Escape 关闭并回焦。使用任意 action-menu trigger 或 picker trigger 可复现。
3. **源码/状态 owner**：`public/ui/anchored-menu.js` 的定位/清理 controller；`public/ui/action-menu.js` 的单例；`public/ui/picker.js` 的选项 owner；调用方保存触发元素。
4. **参考**：文章的 source-to-target continuity、origin 和可接管当前帧；T3 popover 的 collision direction origin。
5. **建议路径**：从触发控件相邻角落以约 0.98–1 的 scale 和 8–14px 反向位移展开，面板先稳定，再让内部内容在 20–50ms 内显现；上翻时 origin 和位移方向一起翻转；关闭回到触发源或按角色快速收回。
6. **参数探索**：180–300ms；候选 `.32,.72,0,1` 或 motion ease-out；位移幅度按面板到触发源距离取 6–14px，不固定全局值。
7. **打断/清理**：新菜单先 cancel 旧动画并从当前 computed transform 接管；Escape、outside、blur、resize、滚动、DOM 销毁清 listener/observer/rAF/WAAPI，透明期间不保留命中层。
8. **价值/复杂度/风险**：高频、高复用、中等复杂度；风险集中在焦点、边界翻转、毛玻璃 owner 和键盘导航。
9. **预计文件**：`anchored-menu.js`、`action-menu.js`、`picker.js`、`primitives.css`、相关 tokens；不改业务状态。
10. **验收**：上下翻转、视口边缘、长短内容、快速重开、50–100ms 反向、键盘、四主题/尺寸、reduced-motion、无残留 `getAnimations()`；与 C2/C3 可并行，但共享公共 contract。

### C2：Model/Thinking picker 的方向与内容协作

1. **界面/触发**：Composer 模型选择、Thinking 等级选择、provider/最近模型展开。
2. **现有表现/复现**：`popover` persistent DOM 打开后重建内容；选中、搜索和键盘焦点已有保护，缺少来源连续展开。
3. **源码/owner**：`public/ui/popover.js` 为浮层生命周期；`public/ui3-model-picker.js` 为视图 UI 状态；模型/Thinking 真相由外部 state/RPC 持有。
4. **参考**：文章的方向 origin、内容分层；T3 popover 的 side/align/collisionAvoidance。
5. **建议路径**：以 composer trigger 的 pill/按钮边缘为 origin，面板按实际上/下方向展开；搜索框和当前项先出现，列表只做轻量显现，不重建第二份可交互列表。
6. **参数**：200–300ms；位移 6–10px，避免把 slider thumb 的状态提交锁做成等待动画。
7. **打断/清理**：快速切换模型/Thinking 只取消视觉句柄，提交立即完成；Popover 关闭、outside、Escape、窗口失焦恢复现有焦点规则。
8. **价值/复杂度/风险**：高频、中高收益、中等复杂度；搜索 caret、provider 展开和 RPC 迟到结果是主要风险。
9. **文件**：`popover.js`、`ui3-model-picker.js`、`ui3-model.css`、tokens；保留现有 thinking slider 与 reduced-motion。
10. **验收/并行**：模型搜索、键盘上下、IME、短锁、连续打开、方向翻转和 reduced-motion；可与 C1 并行但最终共用浮层验收矩阵。

### C3：Modal/详情面板按来源分级

1. **界面/触发**：设置详情、confirm modal、资源/权限详情等有明确来源的面板。
2. **现有表现/复现**：`openModal`/`confirmModal` 复用 card 并立即显示；所有通用 modal 没有来源差异化转场。
3. **源码/owner**：`public/ui/modal.js` 的 instance token、focus trap 和回焦；调用方持有业务状态。
4. **参考**：文章 shared element/形态变化；T3 dialog-styles 的 backdrop+popup 分层和 nested origin。
5. **建议路径**：有来源时仅让来源标题/卡片边界向目标 card 延续；通用 confirm 使用中心局部 scale/opacity+8px 位移；不要猜来源坐标。
6. **参数**：250–400ms；中心 modal 以 ease-out，来源连续场景可试 `.32,.72,0,1`。
7. **打断/清理**：业务状态在 open/close 调用时立即改变；Escape、confirm 取消、迟到异步和窗口失焦都走现有 token/cleanup，不依赖 animationend。
8. **价值/复杂度/风险**：中高收益、中高复杂度；玻璃 veil、焦点 trap、native view 遮挡是风险。
9. **文件**：`modal.js`、`styles.css`、调用方传入的来源 metadata；不迁移 material owner。
10. **验收/并行**：普通/confirm/nested、键盘、读屏、长文本、中途关闭、reduced-motion；可与 C1 并行但先不做跨 DOM 全局 View Transitions。

### C4：执行过程与工具详情折叠保持阅读锚点

1. **界面/触发**：Thinking、工具调用、任务清单、技术明细和用量明细展开/收起。
2. **现有表现/复现**：部分区域已有 opacity 或内容折叠；关闭可能立即 `hidden`。使用流式消息、滚动中折叠和后台会话切换复现边界。
3. **源码/owner**：`conversation-work-log.js`、`execution-timeline-view.js`、`conversation-ui.md` 的 reading position/焦点 owner。
4. **参考**：文章 height/layout collaboration；T3 collapsible 的 height token 过渡。
5. **建议路径**：箭头、内容 clip/height、相邻行补位协同；保留原节点身份和 `preserveScrollAround`；流式追加不重播整段入场。
6. **参数**：200–350ms；高度确需布局动画时记录帧耗时，避免大范围 blur。
7. **打断/清理**：流式更新、换会话、窗口失焦、快速反向取消 WAAPI/rAF；`aria-expanded`、`hidden`/`inert`、焦点和业务状态即时一致。
8. **价值/复杂度/风险**：高收益、高复杂度；阅读锚点、流式输出和 Runtime/Classic 差异是关键风险。
9. **文件**：`conversation-work-log.js`、`execution-timeline-view.js`、`agent-execution.css`、`styles.css`；Thinking 实现冻结。
10. **验收/并行**：700px/低高度、历史滚动、底部跟随、A→B→A、焦点/选区、reduced-motion；与 C5 并行但 owner 分提交。

### C5：项目/会话/附件/技能列表稳定身份 FLIP

1. **界面/触发**：项目和会话排序、附件增删、技能/扩展列表更新、工作面板标签列表。
2. **现有表现/复现**：列表更新主要是稳定行复用或自然布局，尚无统一首末 rect 过渡；用新增、删除、归档、筛选和后台刷新触发。
3. **源码/owner**：项目/会话由 `projects.js`/`sessions.js` 和 shell owner；附件、技能、扩展各自列表 owner；不能由动画层接管数据。
4. **参考**：文章 FLIP；T3 `Sidebar.motion.ts` 的 HTMLElement identity、remainingOffset 接管和拖拽停用。
5. **建议路径**：First/Last 记录 CSS px rect，仅对稳定 ID 且真实布局变化的节点 Invert/Play transform；离开项用 inert clone，限制数量；stream-only payload 更新不动效。
6. **参数**：200–350ms；位移按实际差值，ease-out 或小幅弹簧仅在标签/排序试验。
7. **打断/清理**：新布局重算 remainingOffset 后 cancel/接管；筛选/视口变化/节点销毁清临时 style、clone、observer。
8. **价值/复杂度/风险**：高感知收益、中高复杂度；滚动位置、稳定身份和后台刷新误触发是风险。
9. **文件**：各列表 owner、公共 FLIP helper（若确有复用价值）、对应 CSS；不新增依赖。
10. **验收/并行**：增删排序、空/满、滚动首末项、快速更新、reduced-motion；可与 C4/C6/C7 并行，按 owner 分开回滚。

### C6：工作面板标签选中背景移动

1. **界面/触发**：Changes、Browser、Terminal 等 surface tabs 或设置分段控件。
2. **现有表现/复现**：选中态主要由 `aria-selected` 和背景 CSS 即时切换；控件语义和尺寸不同。
3. **源码/owner**：`public/ui4-pane.css` 及各 surface owner；`right-pane.js` 持有几何和实例。
4. **参考**：文章 tab pill stretch；需保留 pi-GUI 现有非胶囊视觉规范。
5. **建议路径**：同组 tab 共享一层选中背景或指示器，先测量旧/新 rect，适度伸展后 settle；内容面板按需即时切换。
6. **参数**：200–350ms；位移随 tab 距离，伸展不超过实际宽度约 10–20%。
7. **打断/清理**：连续点击从当前 rect 接管；surface 实例不销毁，焦点和 `aria-selected` 立即更新。
8. **价值/复杂度/风险**：中收益、低中复杂度；dock/overlay 和 native Browser 不能被标签动画带偏。
9. **文件**：`ui4-pane.css`、surface tab owner；不改 `right-pane.js` 的 native 生命周期。
10. **验收/并行**：键盘左右、快速切换、宽窄窗口、Browser/Terminal 各状态；可与 C5/C7 并行，原生几何需独立门。

### C7：会话搜索展开与结果稳定

1. **界面/触发**：会话搜索按钮、输入框展开/收起和过滤结果更新。
2. **现有表现/复现**：搜索输入框需保持一次创建以保留 caret/focus；结果重画不应逐字符播放全列表。
3. **源码/owner**：`session-search.js`、`sessions.js`，列表和输入框 owner 分离。
4. **参考**：文章源/目标空间关系和即时响应；FLIP 仅用于真实结果布局变化。
5. **建议路径**：搜索按钮到输入框做局部宽度/opacity 过渡，列表区域只对增删/补位稳定节点做 FLIP；输入法期间即时过滤。
6. **参数**：输入区 150–220ms；结果补位 200–300ms，禁止每键全表动画。
7. **打断/清理**：新 query 取消旧过滤动画但不取消输入响应；Escape 回焦搜索触发按钮，切会话清理临时句柄。
8. **价值/复杂度/风险**：高频、中高收益、中等风险；IME、焦点和滚动位置是验收重点。
9. **文件**：`session-search.js`、`sessions.js`、相关 CSS；不改会话状态 owner。
10. **验收/并行**：快速输入、中文 IME、空/满结果、滚动中、A→B→A、reduced-motion；可与 C5 并行。

### 暂缓：右侧 dock/overlay 与 Browser 原生几何

它确实具有高感知收益，但目前风险最高。`right-pane.js`、`ui4-pane.css`、`work-surfaces.md` 和 Browser Runtime 文档都要求保持 native view、PTY、Surface 实例和焦点隔离。P2 只允许先做几何观测与独立风险门：若 native view 保持附着，必须逐帧同步 bounds；否则沿既有 detach → 更新 bounds → attach 同一实例契约。未获得正常 Electron、Browser fixture 和遮挡/点击命中证据前，不实施整 pane transform/opacity。

## 8. 保留项与禁止添加动画的场景

以下已验收项在 P0/P1/P2 中保留：Thinking 全部视觉/实现/时序；纸飞机发送；复制反馈；通知铃铛；项目/会话展开；技能扫描；软件更新进度；欢迎页吉祥物；毛玻璃材质；字体、颜色、圆角和静止布局；多会话并行、后台状态、阅读位置、文件预览、Browser 和 Terminal 生命周期。

不为窗口拖拽、窗口 resize、侧栏调宽、流式文本增量、后台刷新、历史恢复、Runtime/Classic 快速切换、普通滚动和搜索每字符添加装饰动效。发现既有动画技术问题时只记录证据和建议，不通过 Token 或公共 CSS 间接修改保护项。

## 9. P1/P2 实施边界

### P1：公共组件与高频浮层

范围：C1、C2、C3。每个公共组件保留独立 commit/回滚边界，先以 CSS/WAAPI 和现有 primitives 实现，不新增依赖；建立上下翻转、快速反向、焦点/键盘、reduced-motion 和材质 owner 的定向视觉证据。P1 不触碰会话阅读位置、右侧 Surface、native Browser 或 PTY。

### P2：复杂连续性与工作区

范围：C4、C5、C6、C7，以及经独立风险门批准的 work surface 几何。折叠、列表、标签、搜索按 owner 分提交；Browser/native panel 单列提交和验收，失败可回滚而不影响普通会话。没有现有 feature flag 时，至少保证文件/commit 级回滚，不改变业务状态归属。

## 10. 验收标准与未验证风险

每个实施候选必须记录准确 HEAD、产物/fixture、平台、主题、视口 CSS px、DPR、字体缩放、透明度偏好和 reduced-motion。正常速度录制首帧、中点、稳定末帧，记录 source/target rect、实际持续时间、轨迹、点击命中、activeElement、ARIA、滚动位置和 `getAnimations()` 清理状态。对浮层覆盖上下翻转、视口边缘、短长内容；对列表/折叠覆盖空满、滚动、增删、筛选、流式增量；对所有高频操作覆盖 50–100ms 快速重复和 30–60% 进度中途关闭/反向。

性能验收使用真实 Chromium/Electron 采样持续掉帧、长任务、布局和滤镜成本；CSS 文本、jsdom、历史截图和“存在 transition”都不能单独作为视觉质量证据。`prefers-reduced-motion: reduce` 必须即时完成业务状态、保留必要信息和焦点，不留下透明点击层、隐藏焦点、listener、observer、rAF 或 WAAPI。

当前未验证风险：Chrome CDP 连接和文章 iframe 播放；正常 Electron 共享路径为何受沙箱阻断；Electron TEMP 副本的 app-shell fixture 仍有 14/16 而非完整通过；Browser `WebContentsView` 遮挡与 PTY 生命周期；浅色/深色、透明度、低高度和不同 DPR 的逐帧动效矩阵。它们不阻止 P0 文档交付，但阻止对 P1/P2 实施结果作视觉或原生生命周期的完整保证。

## 11. 本阶段验证记录

已执行：源码与文档静态审计；`git status`、远端基线和工作树核对；Node/Electron 最小启动探针；共享 Electron 与 TEMP 完整副本的 73 文件 SHA-256 对比；TEMP 副本正常沙箱 app-shell fixture；离线 Chromium fixture 截图和几何观察；文档 diff 及链接目标检查。

未执行：完整 `npm test`、产品重建、打包 Electron 全链路、用户 Chrome CDP、真实 Browser/PTY/native WebContentsView 动效录制。原因是本阶段只允许文档变更，且完整产品测试和重建不能替代尚未可用的 Chrome/Electron 运行环境；后续代码阶段必须按测试政策补齐受影响套件和真实渲染证据。

## 11. P0 交付前隐私与完整性复核（2026-12-05）

两张 PNG 已逐张人工查看；可见会话标题、项目名、工具路径和发酵罐正文均与 `tests/visual-harness.cjs` 的固定离线 fixture 对照，未使用真实用户会话或凭据。报告通过常见 API key、Bearer、GitHub token、私钥标记扫描；扫描只记录通过/失败，不输出潜在值。相对链接目标全部存在。

交付前 `git diff --name-only` 仅包含全局规范；另有本报告和两张 PNG 未跟踪。`public/`、`electron/`、`server/`、`tests/`、依赖清单/锁文件与 CI 均无改动。P0 为纯文档与离线图像证据，依测试政策不重跑完整 `npm test`；P0 的 14/16 Electron 历史结果仍保留为部分失败，不能继承为 P1 通过。
