# T3 侧栏与材质源码对照

## 固定身份和研究边界

- 参考仓库：[pingdotgg/t3code](https://github.com/pingdotgg/t3code)。
- 固定提交：[`d1a1ede52b02a7e346c3a6b212f013e20d176c9a`](https://github.com/pingdotgg/t3code/tree/d1a1ede52b02a7e346c3a6b212f013e20d176c9a)，提交时间 `2026-11-29T06:11:31Z`。
- 阅读源码和上游浏览器测试，不执行下载的参考代码，不安装参考项目依赖。下表是实现证据，不是本机运行 T3 的性能结论。pi-GUI 的实测单列在[验收记录](sidebar-surface-acceptance.md)。
- 上游为 MIT，Copyright © 2026 T3 Tools Inc.。默认颜色、玻璃配方及表面纹理保留上游来源，随产物附 [T3 MIT 声明](../public/ui/T3-MIT-LICENSE.txt)；侧栏、偏好存储与浮层生命周期沿用 pi-GUI 的实现，不引入 React/store、Tailwind 依赖或上游运行时代码。

以下源码链接全部固定到上述 SHA，不随主分支漂移。

## 1. 侧栏的实际产品值与原语默认值

| 源码 | 确认的行为 | pi-GUI 的处理 |
| --- | --- | --- |
| [threadSidebarWidth.ts:1–29](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/threadSidebarWidth.ts#L1-L29) | 产品默认 256px，最小 `max(208, ceil(品牌探针宽度))`，最大 `max(min, floor(viewport)-640)`；偏好与临时 clamp 分离 | 保留现有 275px 默认，最小 224px、上限 480px，同时保留约 640px 主区；≤900px 保留既有 240px |
| [AppSidebarLayout.tsx:438–498](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/AppSidebarLayout.tsx#L438-L498) | 监听视口，双击清除宽度偏好；放大需满足 wrapper 剩余 640px，缩小不受该拒绝条件限制；产品显式开启拖拽折叠 | 调宽只控制几何，不接管折叠，不引入未要求的拖拽折叠/边缘拉出 |
| [SidebarChrome.tsx:101–125](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/sidebar/SidebarChrome.tsx#L101-L125) | 隐藏的品牌宽度探针参与最小宽度，兼顾 Electron 原生控件位置 | pi-GUI 品牌/折叠按钮在 224px 验收，不移植另一套标题栏探针 |
| [ui/sidebar.tsx:279–300](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/ui/sidebar.tsx#L279-L300) | 通用 resizable 原语的 min 默认 256、max Infinity；mobile 或 collapsible none 时禁用 | 不把原语默认值误报成 T3 产品最小值；使用本产品既有 900px 断点 |

### 拖拽会话与清理

[useResizeDrag.ts:35–125](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/hooks/useResizeDrag.ts#L35-L125) 将一次拖拽封装为独立 session：主指针、capture、pointerId、rAF、最后位置、moved、清理与提交都属于同一会话。

关键边界：

- 主按钮，拒绝第二个并发拖拽；capture 失败立即清理，不留下半启动状态。
- 移动超过 2px 才计为拖拽；pointermove 通过 rAF 合批。
- pointerup 用最后的 clientX 冲刷，不漏掉尚未处理的最后一帧。
- 先清 active，再 releasePointerCapture，避免 lostpointercapture 同步重入。
- blur、取消、卸载释放监听、帧、光标和临时样式。
- T3 通用宽度 hook 的部分中断会提交，左侧拖拽折叠使用 cancelOnInterrupt。pi-GUI 明确选择取消回滚，避免窗口失焦、隐藏或外部折叠暗中保存宽度。

[ui/sidebar.tsx:623–685](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/ui/sidebar.tsx#L623-L685) 解释了性能选择：**每帧修改可继承的根 `--sidebar-width` 会重算整个应用**。T3 拖动时只修改固定容器和占位 gap 的局部 width，提交时再更新公共变量与存储。pi-GUI 沿用 flex，不复制 fixed+gap；拖动只在 aside 局部覆盖 `--ds-sidebar-width`，结束再交还根变量。

[ui/sidebar.tsx:689–766](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/ui/sidebar.tsx#L689-L766) 包含外部折叠取消、拖后 click 抑制、交互 no-drag 和 Windows/Linux 滚动条重叠说明。其 rail 为 `tabIndex=-1`；pi-GUI 不照搬这一可访问性限制，而提供可聚焦的 vertical separator、方向键、Shift 大步进、Home/End。

T3 的拖拽折叠阈值、折叠预览与左缘拉出是额外交互，不在本任务移植范围。

### 持久化与可见性

- [ui/sidebar.tsx:133–205](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/ui/sidebar.tsx#L133-L205)：桌面 open 可持久化，mobile open 是独立内存状态；折叠前移出焦点，并通知拖拽取消。
- [useLocalStorage.ts:35–79](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/hooks/useLocalStorage.ts#L35-L79)：已有受验证的 localStorage owner。
- [useResizableWidth.ts:73–104](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/hooks/useResizableWidth.ts#L73-L104)：不移动不保存，并处理边界变化。

pi-GUI 只增加宽度偏好，维持现有“重启默认展开”测试契约。搜索、折叠、右栏 dock/overlay 和原生 Browser 遮挡仍走原有唯一 owner。

## 2. 表面、颜色和主题

[themePalettes.ts:30–92](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/packages/shared/src/themePalettes.ts#L30-L92) 将 canvas、chrome、toolbar、surface、raised、overlay 及 sidebar 的 foreground/control/hover/active/selected/border 分成明确语义角色。

[web index.css:1146–1310](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/index.css#L1146-L1310) 是 Web 真实默认绘制值，不能只读 shared/mobile 调色板推断页面。T3 默认暗色 canvas/sidebar 含接近或等于黑色的值，主侧栏本身使用实色 sidebar 与 grain，**不是整块毛玻璃**。

取未选品牌主题、默认对比度 100% 的 Web 配方。根画布：浅 `oklch(99.2% 0 0)`、深 `#000`；普通卡片／菜单：浅白、深 neutral-950 与白色按 97:3 在 sRGB 中混合。实际应用侧栏读取 `[data-app-sidebar]` 的局部角色：浅 zinc-50（hover zinc-25，active/selected 白），深黑底、`#f1f3f7` 前景的 8% hover / 11% pressed / 7% selected。侧栏与主区按原表面绘制 256px、0.035 的细纹理，而不是盖一层窗口特效。zinc-25 是 T3 自定义色，其他 zinc/neutral 来自其锁定的 Tailwind 4.3.3 `theme.css`；pi-GUI 无须引入 Tailwind。

[PreviewPanelShell:163–170](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/preview/PreviewPanelShell.tsx#L163-L170) 与 [PreviewChromeRow:95–100](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/preview/PreviewChromeRow.tsx#L95-L100) 的内容和浏览器工具栏都是 `bg-background`，dock/sheet 内层不是毛玻璃。上游 sheet 的外壳与背后遮罩是另外两层；本产品无须为配色把侧面板变成模态窗。嵌入网页、终端 ANSI 保留自己的颜色。

[DesktopWindow.ts:96–98](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/desktop/src/window/DesktopWindow.ts#L96-L98)、[174–176](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/desktop/src/window/DesktopWindow.ts#L174-L176)、[336–375](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/desktop/src/window/DesktopWindow.ts#L336-L375) 区分不透明窗口底色（浅白／深黑）、按钮带（`#01000000`）与原生符号（浅 `#1f2937`／深 `#f8fafc`）。CSS 顶栏随画布；不能把原生按钮带颜色填到 CSS 或启用透明窗口。保留本产品现有标题栏高度 46px 和受信主题枚举桥，不复制上游 40px 的几何。

## 3. 玻璃的设置、投影和实际绘制

| 源码 | 结论 | pi-GUI 的处理 |
| --- | --- | --- |
| [contracts/settings.ts:147–174](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/packages/contracts/src/settings.ts#L147-L174) | 默认 80，整数范围 40–100 | 同默认和范围；纯本地展示偏好，不纳入 Pi/server/theme authority |
| [AppearanceSettingsPanel.tsx:226–269](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/settings/AppearanceSettingsPanel.tsx#L226-L269) | range、百分比 output、reset，界面步长 **5**；说明作用于菜单、对话框和 Composer | 按用户要求改为 **1%** 步长、input 即时应用、显式 reset80；保存失败不能伪装已保存 |
| [appInit.tsx:72–107](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/appInit.tsx#L72-L107) | app owner 向根变量投影；100 时 blur 变 0px | 100% 背景不透明、blur 为 0px，保留主题 saturation；仅在无障碍／不支持滤镜等降级情况下全部关闭 |
| [index.css:119–152](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/index.css#L119-L152) | 深浅主题分别提供 blur/saturation | 用公共 Token，不给每个 picker 单独定义配方 |
| [index.css:391–494](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/index.css#L391-L494) | surface/dialog/dropdown 共用透明度；同时支持标准与 WebKit backdrop-filter；不支持时实色 | 保留公共 owner 和实色降级；额外覆盖减少透明度、强制颜色 |

若 `p = 滑块值 / 100`，普通 surface / Dialog / Composer 背景 alpha 为 `p`，只有 dropdown 为 `0.18 + 0.82 × p`。所以滑块 40/60/80/100% 时，菜单背景分别为 50.8/67.2/83.6/100%。Dialog scrim 则固定为浅 60%／深 64% 画布色与 4px blur。普通玻璃浅色 12px/1.14，深色 16px/1.08；100% 时只有表面 blur 归零。这是背景透射率，不是前景文字 opacity，也不是保证任意后景有足够文字对比度。

玻璃只改变背景；整体组件 opacity 会一并淡化文字、图标和焦点，不能作为实现。低透明度叠在明亮文档上还要验证真实合成后的对比度，不能拿 Token 的不透明色直接算 AA。

### 嵌套与 Composer 的绘制权

- [Popover:93–108](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/ui/popover.tsx#L93-L108)：普通 popup 使用 dropdown glass；panel variant 透明、无 filter/shadow，由内部业务 surface 绘制，不双包。
- [ComposerSurface.tsx:15–62](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/chat/ComposerSurface.tsx#L15-L62)：默认 shell 伪元素持有背景；有 context/banner 时把玻璃绘制权交给 host/main，避免同一区域重复 blur。
- [ComposerBanner.tsx:53–84](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/components/chat/ComposerBanner.tsx#L53-L84)：连接处处理边界，不反复叠阴影。

这不是“任何嵌套后代一律禁用玻璃”的全局法则。pi-GUI 按实际 owner 分配材质，只让同一块表面的一层负责背景和 filter；不为侧栏内流搜索新增浮动玻璃壳，不卸载工具 Surface 来换外观。

## 4. 面板动画只参考边界，不扩展需求

[panelAnimations.ts:11–68](https://github.com/pingdotgg/t3code/blob/d1a1ede52b02a7e346c3a6b212f013e20d176c9a/apps/web/src/panelAnimations.ts#L11-L68) 具有 reduced-motion、导航后两帧抑制、关闭阶段保留挂载与 scope 防串内容。设置默认 0ms，范围 0–400、步长25；避免逐帧宽高布局有明确性能动机。

本任务不新增面板动画设置，不更改现有思考动画。不把 T3 的关窗动画、延迟卸载或 mobile Sheet 行为套到 pi-GUI 的会话/工具生命周期；调宽时停用 sidebar transition，其他地方遵循现有 motion owner。

## 5. 验证和限制

上游 `useResizeDrag.browser.test.tsx`、`useResizableWidth.browser.test.tsx`、`sidebar.browser.test.tsx`、`AppSidebarLayout.browser.test.tsx` 用来核对作者意图。它们没有在本机执行，不计入 pi-GUI 通过数。pi-GUI 的实现 API、Token 映射、首帧/存储测试、实际 Windows 截图、正常沙箱资格、进程重启与字体组合回归分别在[验收记录](sidebar-surface-acceptance.md)绑定实际代码状态。
