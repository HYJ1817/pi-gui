# pi-GUI 全局 UI/UX 设计规范

本文是仓库唯一的全局视觉与交互规范。任何 Agent 或开发者新增、修改、优化或重构 UI 时均须遵守，范围包括设置、工作区、Classic、Runtime、工作面板和原生窗口中的产品控件。功能文档定义业务行为和状态归属，[AGENTS.md](../../AGENTS.md) 与 [REVIEW.md](../../REVIEW.md) 定义开发、权限和审查流程。

本次增量审计的来源、采纳依据与待处理差异见[审计记录](design-system-update-audit-2026-12.md)；该记录不增加规范条款。

开发前从实际页面入口核对样式加载顺序、按需样式和最终生效规则，再定位组件及 Token 的所有者。文中的数值示例以默认字体缩放为准。当前渲染值用于确认实现和差距，本文定义新增与修改的目标。[主页面入口](../../public/index.html) · [运行时 Token](../../public/tokens.css) · [公共样式](../../public/ui/primitives.css) · [组件工厂](../../public/ui/primitives.js)

发现规范与现有实现冲突时，先定位层叠、继承和组件所有者，再在本次任务范围内通过共享入口处理。确需例外时，在变更说明中记录业务原因、受影响页面和状态、保留的公共规则、验收证据及后续处理方式。跨功能的例外按既有审查流程评估。

[设计系统现状审查](design-system-audit.md) 保存规范建立时的实现证据和历史发现。[全项目 UI/UX 审计](PI-GUI-UI-FULL-AUDIT.md) 保存所审计代码基线的问题、截图、待验证项及整改顺序。本轮按钮语义系统的实现、迁移与实测证据见[按钮设计系统验收](global-button-design-acceptance.md)。

## 排版

默认 UI 字体为本地 **Allo + MiSans**，由唯一 `--font-sans` 栈持有，`--ui-font-sans` 指向它；保留系统西文及 CJK 回退，尊重外观字体和 `--font-scale` 偏好。普通界面与消息正文优先 Light 300，但**不能全局强压 300**：按钮、输入、菜单、11–12px 小字、低对比辅助信息与密集工作区用 Regular 400，标题用 500/600。`--font-weight-normal` 仍是 400；用现有 `--text-*`、`--font-weight-*`、`--leading-*` 和别名表达角色，不在页面另造一套体系。

四种字体角色共用三个偏好入口；拉丁与中文 UI 由同一栈自然选字，不另设中文字体开关：

| 字体角色 | 默认家族 | Token 与兼容别名 | 字重与样式 | CJK 与缺字回退 |
| --- | --- | --- | --- | --- |
| UI 拉丁、数字与消息正文 | Allo | `--font-sans` / `--ui-font-sans` | 正文 300；控件、小字 400；标题 500/600，按既有角色使用 | Allo 不含汉字，由同栈 MiSans 接续，再回退系统 CJK |
| UI 中文与 CJK 标点 | MiSans | 与 UI 共用 `--font-sans` / `--ui-font-sans` | 官方静态 face 映射 CSS 300/400/500/600，跟随文字角色 | MiSans 未覆盖的扩展汉字继续回退系统 CJK，不移除平台字体 |
| 代码、Diff、源码预览、命令与技术标识 | OpenMono | `--font-mono` / `--ui-font-mono`；旧 `--mono` 指向后者 | 默认 400；真实 Bold 700、Italic 400；既有强调保留 | OpenMono 不含汉字；保留 MiSans、系统 CJK、平台等宽与 `monospace` 回退 |
| 终端字符网格与 ANSI 样式 | OpenMono Nerd | `--font-terminal` / `--ui-font-terminal` | 默认 400；ANSI Bold 700、Italic 400；禁用连字 | Nerd 图标优先使用本地 Nerd face；中文与缺字保留完整 CJK/等宽回退，由 xterm 按字格排布 |

所有新增模块必须按角色使用这些 Token，包括 CSS、内联样式、canvas 字体与第三方控件选项；兼容别名继续指向同一所有者，不另写字族名或自建默认栈。终端不得取代码 Token，普通控件不得因包含技术内容就整体改为终端字体。

| 角色（参考，不机械改布局） | 字号 | 字重 | 行高 | 前景 |
| --- | --- | --- | --- | --- |
| 主标题 | `--text-xl`（20px） | `--font-weight-semibold`（600） | `--leading-title`（28px） | `--ds-text-primary` |
| 区域 / 设置卡片标题 | `--text-base`（14px） | `--font-weight-medium`（500） | `--leading-section`（20px） | 主文字 |
| 普通 UI / 设置行标题 | `--text-md`（13px） | `--font-weight-ui`（300） | `--leading-ui`（20px） | 主文字 |
| 消息正文 | `--text-base`（14px） | `--font-weight-message`（300），用户气泡等需更清晰时 400 | `--leading-message`（24px） | 主文字 |
| 按钮、表单、菜单 | 复用组件现有字号（通常 12.5–14px） | `--font-weight-control`（400） | 紧凑动作 `--leading-control`（18px），Composer 24px；保留可达高度 | 主文字或次级文字 |
| 辅助信息 | `--text-sm`（12px） | `--font-weight-caption`（400） | `--leading-caption`（18px） | `--ds-text-secondary` / `--ds-text-muted` |
| 紧凑状态 | `--text-xs` / `--text-sm`（11 / 12px） | 400；必要语义强调 500 | `--leading-status`（16px） | 次级文字，状态搭配既有语义色 |

行高角色随 `--font-scale` 缩放一次；既有比例行高与字号 Token 保留，不全局替换虚拟滚动的行测量值。已有设置页 **30px** 页面标题（600）和欢迎页 **28px** 标题（500）保留其页面层级，不为了套 20px 参考值缩小。密集列表、工作行、弹层和右侧面板的 400 基线由现有样式所有者持有，明确需要 Light 的正文另按角色应用；保留原有业务层级强调，不靠新的 `!important` 堆叠。

Allo 使用官方完整变量 WOFF2：`font-weight` 驱动 `wght`、`font-optical-sizing: auto` 驱动 `opsz`，只在 `font-variation-settings` 设置 `"ROND" 25`，不得固定 `wght` / `opsz`。自然字距为 `normal`，旧负 tracking 别名收敛到它；有意分隔的技术 overline 可保留既有正字距。MiSans 使用官方原字节四个静态 WOFF2，CSS 角色 300/400/500/600；不转换、不 subset、不改字体内部权重。均本地按需加载、`font-display: swap`，不全量预载、不请求字体 CDN。来源/摘要及独立许可见[字体资源说明](../../public/fonts/README.md)；信息页须注明“使用 MiSans 字体”并携带完整协议，字体不适用项目通用 LICENSE，不得另发独立字体包。

代码采用官方 **OpenMono v1.001**，终端采用同发行的 **OpenMono Nerd**。只分发 Normal 宽度 Regular 400、Bold 700、Italic 400 六个 WOFF2；现有 500/600 强调按最近 face 匹配，组合粗斜体允许合成。字体、OFL 1.1、Nerd 图标版权与全部附带协议本地分发，摘要记录在 `public/fonts/sources.json`。

外观页在原有卡片内复用公共设置行和字体选择器，提供“界面字体”“编程字体”“终端字体”与各自恢复默认操作。三类存储、Token、保存失败恢复相互独立，字体缩放语义不变。无记录使用各自新默认；历史 UI v2 空字符串仍表示明确选择旧“跟随系统”，不可迁成 Allo，也不可让遗留 v1 复活。UI v1 mono/sans/system 与 v2 非空选项保留；无代码 / 终端记录时采用各自默认，不复制 UI 偏好。恢复默认保存完整栈，失败保持旧选项和样式。`fonts.js` 与阻塞首屏 `theme-init.js` 保持同一语义，在 CSS / 首次绘制前恢复三类 Token；系统字体枚举失败仍能选择各自的内置字体，界面字体保留“跟随系统”。

界面字体沿用完整系统家族列表。编程和终端只提供已知适用的内置字体，以及经 Chromium 字宽检查的系统字体。终端的内置候选仅为 OpenMono Nerd，系统候选的常用单格符号与 ANSI 粗斜体也须符合网格。缺字继续按既有栈和 xterm 字格回退。仍保存的旧字体显示于当前值，筛选未通过时不可重新选取，可用同一行恢复默认。

阻塞初始化位于页面 `<head>`，先于 `tokens.css` 与模块脚本执行；只恢复呈现，不写存储或启动系统字体枚举。选择与恢复默认经各角色的持有者保存成功后再应用；UI 历史选择不外溢到代码或终端，一个角色的存储读取或保存失败也不得覆盖另外两个角色。

终端由 [terminal-xterm.js](../../public/terminal-xterm.js) 读取 `--font-terminal`，打开和终端字体偏好变化时通过 `document.fonts.load` 等待当前栈的 Regular/Bold face，再用 xterm 的公开 `options.fontFamily` setter 触发字符重新测量，随后执行 `fit` 和全可见行 `refresh`。同一字体加载前后的栈相同时，仍须触发这条公开选项变更路径；只调用 `fit` / `refresh` 不足以刷新 xterm 6 已缓存的字宽。过期异步加载及已销毁实例不再应用结果。切换保留终端实例、buffer、已有输出和输入连接，不以 `clear`、`reset` 或重建终端解决字宽问题，也不访问 xterm 私有字段。

终端关闭 `liga` / `calt` 和 CSS 连字，不加载 ligature joiner；普通 OpenMono 的双格符号不能代替 Nerd 版的单格符号进入终端。Nerd face 加载失败时保留完整 fallback，按真实中文字格、Powerline/图标、粗体/斜体与切换前后 buffer 内容验收，不能把字体 API 的完成状态当作布局证明。

**不随 UI 默认替换的边界：**代码、Diff、命令、模型 ID、路径使用 `--font-mono` / `--ui-font-mono`，终端独立使用 `--font-terminal` / `--ui-font-terminal`；品牌 π、图标、KaTeX、Office/PDF/PPTX 原稿及外部网页保留自身字体。隔离凭据窗口暂保安全系统字体栈，不为换字体扩 CSP、preload 或认证协议；原生菜单由系统持有。常规数值列按需用 `font-variant-numeric: tabular-nums`（`--numeric-ui`），不把整个界面改成等宽。

本轮仅改字体、必要行高和字体造成的对齐，不改颜色、总体几何、图标、业务交互或思考动画。空间紧张时复用现有换行/菜单机制；长路径或标识截断后保留键盘可获得的全文或复制入口。改动后的实际生效字重、字库命中、裁切、深浅主题、窄窗及缩放仍须按文末真实渲染要求验收，jsdom 不能代替。Allo + MiSans 阶段证据见[全局字体接入记录](global-typography-acceptance.md)，本轮代码/终端接入、产物重建及未验证项见 [OpenMono 验收记录](openmono-acceptance.md)。

## 色彩与主题

| 用途 | 首选语义 Token |
| --- | --- |
| 画布与面板 | `--ds-bg-primary` / `--ds-bg-secondary`，侧栏、Dock 和 Composer 用现有专用表面 |
| 内流卡片和行 | `--ds-surface-card` / `--ds-tile` |
| 输入与浮层 | `--ds-surface-input` 或现有 `--ds-field-inset-bg`，浮层用 `--ds-bg-elevated-opaque` |
| 正文、次级、弱化 | `--ds-text-primary` / `--ds-text-secondary` / `--ds-text-muted`，`--ds-text-faint` 只用于可弱化且已实测对比度的内容 |
| 边界 | `--ds-border-default`、`--ds-border-input`；确需增强时用 `--ds-border-strong` 并验证 |
| Hover / Pressed / Focus | `--ds-bg-hover` / `--ds-bg-active` / `--ds-focus`，选中用已有选中语义和状态标记 |
| 主动作 | `--ds-accent` / `--ds-accent-hover`，前景使用 `--ui-on-primary`（包括 Classic / Runtime 的发送图标） |
| 成功、警告、失败、信息 | `--ds-success`、`--ds-warning`、`--ds-error`、`--ds-info` 与对应 `-surface`，配文字或可识别图形 |
| 浮层与遮罩 | `--ds-shadow-popover` / `--ds-shadow-dialog`，遮罩用 `--ds-scrim` 或现有 `--ds-modal-veil` |

深浅主题通过根 `data-theme` 和 `color-scheme` 切换。复用 [首屏解析](../../public/theme-init.js)、[Web/renderer 主题接口](../../public/theme.js) 和 [Electron 主题桥](../../electron/theme.cjs)，保留系统模式、原生窗口同步和主题优先级。新样式优先取公共语义 Token。 `--ui-*`、`--focus-ring` 和短名变量仍服务既有消费者。需要补齐语义时在共同所有者定义一次，并核对两个主题及相关调用方。禁止把调色板原始色值或自定义暗色规则散到页面里。终端 ANSI、图表数据系列、外部网页及隔离窗口的安全边界沿用各自所有者，需按场景验收。

按 WCAG 2.2 AA，启用控件的 placeholder、辅助说明、正文和状态文字都必须可读。普通文字至少 4.5:1，大字按 WCAG 定义至少 3:1。识别控件、选中态和焦点所需的非文本线索与相邻颜色至少 3:1。分别用深、浅主题实际生效的前景和背景计算，对透明色与状态叠层先做合成。验收记录前景、相邻背景、状态及比值。错误、成功、警告与选中使用文字、可识别图形或形状标记辅助区分，并同步相应的可访问名称或 ARIA 状态。 [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

### 应用表面与公共材质

默认工作区颜色跟随[固定版本的 T3 Code Web 主题](../sidebar-surface-reference.md)，不取 T3 Chat 品牌主题或移动端的近似色。`tokens.css` 统一持有画布、正文、侧栏局部行状态和浮层色值，既有 `--ui-*`、`--shell`、`--main` 等别名继续映射到它。深色会话和项目侧栏同为实黑底；浅色画布为 zinc-25，侧栏为 zinc-50。侧栏不是玻璃，普通与设置导航共用其表面。深色行用侧栏前景的 8% / 11% / 7% 区分 hover / pressed / selected，不能把主区 hover 当成侧栏选中态。材质纹理在实际表面绘制，不使用整窗 fixed 蒙层。

| 区域 | 表面入口 |
| --- | --- |
| 应用、会话、主工作区 | `--ds-bg-primary` / `--ds-surface-canvas` |
| 标题栏 | Web 的 `--ds-bg-titlebar` 与画布同色；原生窗口底色为白／黑，按钮带独立，不能与 CSS 颜色做相等断言 |
| 项目/设置侧栏 | `--ds-bg-sidebar` / `--ds-settings-rail-bg` |
| 右侧工作区 | `--ds-bg-dock` / `--ds-bg-dock-raised`；终端 ANSI、外部网页仍由原 owner 持有 |
| 浮层与输入区 | `--ds-bg-elevated-opaque` / `--ds-bg-composer` 提供材质基色 |
| 交互状态 | `--ds-bg-hover` / `--ds-bg-active` / `--ds-bg-selected`，配合原有选中标记与 ARIA |

公共材质入口为 [surface-materials.css](../../public/ui/surface-materials.css)，在 Token 后、组件样式前加载。菜单、Popover、picker 等由公共入口设置 `data-material="glass"`，默认取下拉菜单配方；实际 Dialog 或普通表面另标 `data-material-kind="dialog"` 或 `"surface"`，不要把这两个类别画成下拉菜单。组件背景使用 `--ds-material-background`，滤镜只由该表面的绘制者持有。Composer 复用 `.ds-composer-field`；内流侧栏搜索不额外包一层玻璃。已在材质 Dialog 内绘制的普通内容可显式选择 `data-material="solid"`，不要用泛化的后代覆盖规则破坏独立 portal 菜单。

模态 Dialog 内的帮助保留原 DOM/ARIA 归属，用原生 manual Popover 顶层绘制逃离材质滤镜产生的 fixed 包含块与卡片裁切；定位仍由公共 Popover 入口负责。无 Popover API 的引擎降级为卡片内流说明，不能把帮助隐藏或为此偷偷修改玻璃偏好。关闭、切换和独立确认叠层须先释放顶层绘制，再清空/移动节点。

状态文字与状态底色分离：材质浮层、设置及 Composer 内的错误、警告、成功前景使用公共 `--ds-text-danger` / `--ds-text-warning` / `--ds-text-success`，从既有主题状态色与正常文字色导出；原始状态 hue 继续服务叠层及边框，不直接用作小字前景。危险动作菜单与按钮复用 `--ds-button-danger-ink`（指向公共 danger 前景）。对透明内容必须按真实 owner 合成后景、模态遮罩、材质、tile 和状态 tint；独立实色菜单按自己的背景验收，不假设它直接透出 glass。枚举普通、hover、focus 与 pressed 的对比度，不能只检查常规灰阶文字，也不能只用动作菜单通过推定环境/供应商状态通过。终端 ANSI、思考动画和隔离网页颜色仍由原 owner 持有。

Appearance 默认 80%、范围 40–100%、步长 1%，input 即时保存并应用，恢复默认回到 80%。设 `p` 为滑块百分比：普通表面和 Dialog 取画布色、Composer 取自己的卡片色，三者背景不透明度均为 `p`；默认菜单与 picker 取浮层色，不透明度为 `18% + 0.82 × p`。不额外设置全局保底，不给容器整体加 opacity。Dialog 后的独立遮罩为浅色画布 60%／深色画布 64% 与 4px 模糊，不随滑块变化。实际可读性须在真实后景上按 AA 门槛取证，配方对齐不等于对比度通过。

玻璃滤镜浅色为 `blur(12px) saturate(1.14)`、深色为 `blur(16px) saturate(1.08)`。100% 时卡片背景不透明、blur 为 0px，保留 saturation；无滤镜支持、减少透明度或强制颜色的实色降级另行检查。避免同一区域多层 blur、重复边框与厚重阴影，不改变 Surface 挂载、会话状态或原生 Browser 授权。偏好由 [surface-preferences.js](../../public/surface-preferences.js) 的应用级 owner 持有，Appearance 只订阅；首帧恢复与模块规范化通过回归核对。设计取舍及当次证据见[侧栏与材质验收](../sidebar-surface-acceptance.md)。

通知面板、普通与并行会话的模型列表、输入区的上下文占用弹层使用 `data-material-kind="composer"`：底色、不透明度 `p`、滤镜、1px 细边和阴影均跟随聊天输入框，不叠纹理、渐变或内亮边。它们保留各自的圆角、尺寸和焦点规则。普通菜单、Dialog 内帮助和独立的推理强度菜单不使用这个外观。

## 间距、形状与布局

- 优先复用 `--ui-space-1` 至 `--ui-space-6`（4/8/12/16/24/32 CSS px）。默认动作间隔 8、组内边距 12 或 16、相邻区块间距 24。局部图标光学校正、原生尺寸和特定布局尺寸由现有公共样式持有。
- 工具栏紧凑控件按 `--ds-control-size`（28px）。默认独立动作复用 `.btn` 的 32px 基线（紧凑 `.tiny` 为 28px，`.micro` 为 24px），输入/选择器在同一排使用同一字段族的高度，通用设置 Select 实际为 34px。正文较大的字段复用 `--ds-field-height`，长文案、放大字体和窄窗允许高度增长。混排需对齐中心，并按组件角色选择密度。
- 基础控件及图标按钮默认 `--radius-xs`（8px），填充字段可沿用公共字段 8–10px 变体。语义明确的卡片或菜单用 `--radius-md`（12px）；不得仅为逐字段造卡片而套用设置行圆角。Composer 复用 `--ds-composer-radius`（20px），开关和已有圆形发送动作使用 `--radius-full`。同一角色选定公共变体后保持一致。
- 控件边界默认 1px，悬浮结构按层级使用公共阴影。卡片、边框和阴影须有明确的分组、边界或层级作用；设置行之间不加装饰性边框或分割线。分割线、滚动或裁切由容器控制，给焦点轮廓、菜单和按钮留出空间。
- 外壳、工作面板和阅读列复用现有布局 Token 和所有者。弹层在视口内约束宽高，长内容内部滚动，保留关闭与提交路径。窄窗先收次要动作、换行或采用原有 overlay；避免挤窄编辑区、遮住焦点或改变业务入口。

### 设置页面

设置页默认使用连续、平坦的页面背景和紧凑行布局。沿用 `.settings-detail` 页面承载与留白、`.settings-page-title` 标题层级、`.settings-detail-card` 居中内容区及 `createSettingsRow` 的左右列结构；标准内容宽度以已验收的 880px 为基线，外层边距使用共享设置页样式（当前桌面基线：上 20px、右 48px、下 56px、左 40px）。行最小高度为 56px，标题与值优先左右排列，控件和操作靠右对齐；长文案、缩放和窄窗下行高可增长并允许换行。页面标题、内容宽度、边距、行高和操作列由共享样式及公共行组件持有，不在单页复制几何规则。

常规设置项统一用公共 `createSettingsRow`。需要平坦行时，调用方必须显式传 `flat: true` 和 `divider: false`；不得依赖当前默认参数，因为默认仍可能生成独立 tile，平坦行默认也可能带相邻细线。用留白、对齐、分组标题和文字层级建立结构，不使用贯穿内容区的装饰性细线，不把简单标签、状态和值各自包进大型卡片。`createSettingsCard` 仅用于确实需要独立视觉容器的语义组或内容。禁止为消除原生控件突兀样式而移除键盘焦点提示。当前普通、快捷键、信息、系统和浏览器设置页的证据与具体差异见[本次审计记录](design-system-update-audit-2026-12.md)。

## 组件规范

相同操作角色跨模块采用同一组样式或已有公共变体，按钮、搜索框、字段和菜单优先复用统一原语。对齐高度、圆角、字体、间距、颜色及交互反馈。先按语义和密度选变体，例如工具栏图标动作与表单主提交各用相应基线。已有多种实现时，核对其业务、权限、平台或密度差异，记录保留理由及适用范围。

公共组件的所有者负责外观、内部结构和交互状态，页面负责外部布局、组合及业务数据、权限、路由和生命周期。功能样式通过已有类、选项或 Token 选择变体，禁止越过组件边界改写内部选择器或用更高优先级压过公共规则。先复用语义 Token，避免硬编码颜色、通用尺寸或为页面维护独立样式体系。缺少公共实现时，先组合原生控件和已有类；需要跨页复用的变体由公共所有者定义一次。

### 按钮语义系统

所有文本按钮只有一个共享实现：[public/ui/primitives.css](../../public/ui/primitives.css) 中的 `.btn`。`.pm-btn` 是同源别名（供应商管理层仍使用这个类名，样式与 `.btn` 完全一致）。**基类 `.btn` 本身就是 Secondary**：普通独立操作直接写 `.btn`，不需要也不允许再引入第二个“次级按钮”类。页面只选择语义变体与尺寸；背景、文字色、圆角、内边距、Hover/Pressed/Focus/Disabled/Loading 由公共文件和 [tokens.css](../../public/tokens.css) 的 `--ds-button-*` Token 持有。

| 变体 | 类名 | 何时使用 | 典型动作 | 不要用于 |
| --- | --- | --- | --- | --- |
| 主操作 | `.btn.primary` | 当前区域唯一推荐动作；用户完成这件事就算完成当前任务 | 保存、确认、提交、安装、应用、更新到 X、创建会话 | 关闭、取消、刷新、打开面板；同一区域出现第二个 primary |
| 次操作（默认） | `.btn` | 普通独立文本按钮；需要被看见、但不抢主操作的动作 | 检查更新、打开日志、导出报告、重试、恢复默认、启动此工作区 | 工具栏图标按钮、行内弱动作（用 Ghost）；危险动作（用 Danger） |
| 弱操作 | `.btn.ghost` | 工具栏、卡片/行内辅助动作、行内取消与“稍后/忽略”等低优先级路径 | 刷新、退出分屏、复制、行内取消、稍后、忽略此版本、面板关闭 | 确认框取消（用 Secondary）；表单主提交；页面上唯一的主要出口（此时用 Secondary） |
| 危险操作 | `.btn.danger` | 删除、清空、移除、撤销等会造成数据损失的动作 | 删除服务、清理日志、全部撤销 | 普通取消；把大面积饱和红当背景 |
| 危险弱操作 | `.btn.danger.ghost` | 行内或卡片内的删除/移除，需要保持低视觉重量 | 移除扩展、删除评论、移除模型 | 最终确认按钮（确认框用 `.danger`） |
| 描边 | `.btn.outline` | **仅限**按钮所在表面与 Secondary 填充无法区分（如透明浮层、同色卡片）且有明确业务理由 | 例外记录在验收报告中 | 作为默认次级样式；与 Secondary 混用成两套体系；按页面批量启用 |

几何与状态基线（数值来自 `tokens.css`，随 `--font-scale` 缩放）：

| 项 | 基线 `.btn` | 紧凑 `.btn.tiny` | 更紧凑 `.btn.micro` |
| --- | --- | --- | --- |
| 高度 / 最小高度 | 32px | 28px | 24px |
| 横向内边距 | 12px | 10px | 8px |
| 圆角 | `--radius-sm`（10px） | `--radius-xs`（8px） | `--radius-xs`（8px） |
| 字号 / 字重 | 13px / 400（含 primary） | 11.5px / 400 | 11px / 400 |
| 图标与文字间距 | 6px | 6px | 6px |
| 图标尺寸 | 14–16px，沿用各页面现有 SVG | 同左 | 同左 |

- 同组按钮使用同一尺寸与高度，沿交叉轴居中，间距 8px；动作组靠右对齐（`modal-actions`、`about-row-actions` 等既有容器负责布局）。按钮不因文字长短改变高度。
- 图标按钮继续使用 `.icon-btn` / `.pm-icon-btn`（28×28），不套用文本按钮的填充。Composer 的发送/停止、会话列表行内动作、侧栏图标按钮、紧凑工具栏图标按钮、Tabs、分段控件、开关、选择器、菜单项、帮助图标和原生窗口按钮保留各自已建立的设计；本轮只检查它们没有被 `.btn` 规则误伤。
- 链接式控件与紧凑返回导航保留各自外观：环境向导的 `.env-link-button`（打开诊断、稍后设置）、MCP 市场的 `.mcp-back-btn`（我的服务）不套用文本按钮填充；图表卡片的「打开可视化」使用 Secondary，「JSON」和图表形态切换使用 Ghost，形态切换仅在选中时使用 accent。它们不是新的页面级按钮体系，也不得扩散到普通动作。
- Default：Secondary 使用 `--ds-button-secondary-bg`（`--ds-tile-hover`）中性填充，1px 透明边框，主文字色。Ghost 透明、无可见边框，文字为次级色。Primary 使用 `--ds-accent` 与 `--ui-on-primary`。Danger 使用淡红表面与危险文字色；确认框内 `.modal-actions .btn.danger` 保持中性底 + 危险文字/边框，避免整块饱和红（P14-E）。
- Hover：Secondary 到 `--ds-button-secondary-bg-hover`；Ghost 出现 `--ds-button-ghost-bg-hover` 并把文字提升到主文字色；Primary 到 `--ds-accent-hover`；Danger 到 16% 危险色叠层。所有 Hover 不改变尺寸。
- Pressed：使用各自的 active Token，并 `transform: scale(.98)`；`prefers-reduced-motion` 下取消位移。
- Focus-visible：统一 `2px solid var(--ds-focus)`、外偏移 2px。鼠标点击不额外加环。
- Disabled：原生 `disabled` 或 `aria-disabled="true"`，透明度 `--ds-button-disabled-opacity`（.45），`cursor: not-allowed`，不响应指针；需要保留键盘序列时用 `aria-disabled` 并在事件入口阻止激活。
- Loading：`aria-busy="true"`，透明度 .6，`cursor: progress`，`::before` 显示旋转指示；按钮尺寸、文字和可访问名称不变。业务代码仍负责防重复提交和恢复状态。
- 深/浅主题只通过 Token 切换；不得在页面里为某一主题另写按钮配色。强制颜色模式下保留 `ButtonText` 边框和 `Highlight` 焦点。
- 窄窗与字体缩放：优先保留按钮文字并允许换行/增高（`.modal.confirm`、对象恢复等已有 `height:auto; min-height` 规则），不要用固定高度裁掉文字；空间不足时把次要动作收入既有菜单或改为 Ghost，而不是缩成不可读的图标。
- 旧类映射：`.ds-btn-secondary` 已删除，改用 `.btn`；`.pm-btn` → `.btn` 同源别名；`.pm-btn-ghost` → `.btn.ghost`；`.pm-btn-danger-ghost` → `.btn.danger.ghost`；`.btn.alt` 保留为 Ghost 的旧别名；`.prov-btn-main` 只保留测试/装配选择器，不再拥有独立几何或配色。禁止新增页面级按钮体系或为单个页面重写上述状态。

尺寸单位为 CSS px。以下各族统一使用后文状态规则。

| 组件 | 复用与实现标准 |
| --- | --- |
| Button / IconButton | 文本按钮复用上节 `.btn` 语义系统：默认 `.btn`（Secondary）、`.primary`、`.ghost`、`.danger`、`.danger.ghost`，只有确有必要时才用 `.outline`；图标按钮复用 `.icon-btn`。同组高度一致（默认 32px，紧凑 28px），提交、取消、危险操作区分角色，危险意图在可见文案中明确。 |
| Input / SearchInput / Textarea | 复用 `.ds-input`、已有表单字段与原生 `input`/`textarea`。字段有可访问标签，placeholder 仅提示；错误与字段关联。搜索组合用同一个外壳承载放大镜、输入及清除按钮，输入和图标基线对齐。多行字段可增高或内部滚动，保留 Composer 自有的输入与发送契约。 |
| Select / Checkbox / Radio / Switch | 应用内业务选择项统一采用 `createPicker` 或符合本规范的共享选择器，不直接使用 HTML 原生 `select` 弹出系统菜单。Picker 当前默认 `tabBehavior` 为 `'restore'`；常规设置表单须显式传 `tabBehavior: 'advance'`，使 Tab / Shift+Tab 按表单顺序前进或后退。特殊交互确需保留原触发项回焦时，才按上下文显式使用 `'restore'`。多选/单选优先原生 checkbox/radio 和可点标签，使用主题语义色。即时开关复用 `createSettingsToggle`（38×22 轨道，16px 滑块）；互斥设置可复用 `createSegmentedControl`（26px 项，公共容器）。分段控件按 radiogroup 键盘模型工作：整组一个 Tab 停靠点（落在当前选中项），方向键 / Home / End 在可用项之间移动并选中，禁用项被跳过；调用方用 `setValue` / `setOptionDisabled` / `setOptionHidden` 后停靠点自动回退到可用项。切换需同步 checked、aria 状态和可见标记。 |
| Dropdown / Menu / MenuItem | 选择菜单复用 `createPicker` / 公共选择器，动作菜单复用 `openActionMenu`，内容浮层复用 Popover。菜单背景、圆角、选中标记、悬停、焦点与禁用态均使用公共材质和主题 Token；不得出现系统蓝色选中底色、突兀或叠加的焦点边框。Picker 支持方向键、Home/End、Enter/Space、Escape、Tab、外部点击关闭和视口边缘翻转/限位；Escape/提交后回到有效触发项，外部点击不抢走用户正前往的焦点，Tab 按 `tabBehavior` 和逻辑顺序移动；选项更新时尽量保留当前键盘焦点。禁止为移除突兀焦点样式而牺牲键盘可访问性，也禁止页面自建独立选择器。动作菜单项沿用 32px 最小高度和 8px 间隔，前导图标与末尾快捷键/选中标记对齐；分隔线只用于真实分组。OS 所有的原生窗口与文件选择器可按平台要求例外；普通应用表单不属于此例外。 |
| Card / Panel / List | 设置页默认用连续表面、语义分组标题和无分隔线的平坦行；`createSettingsRow` 构建平坦行时显式传 `flat: true, divider: false`，`createSettingsCard` 仅用于确需独立视觉容器的内容。工作面板复用现有 Surface 所有者。列表复用同行密度与动作位置，主项、状态和次要动作有独立语义；静态卡片没有 hover/pressed 假反馈。行操作悬停出现时须随键盘焦点显示。 |
| Tabs / Badge | Tabs 使用既有 tablist 模式，选中态用可见标记和 `aria-selected`，关联 tabpanel 并支持方向键。设置切换值用 Radio/Segmented。Badge 复用 `createBadge`（20px、11px、6px 圆角），用可读文本表达状态。 |
| Tooltip / Popover | Tooltip 用于简短文本，hover 和键盘焦点可见且可关闭。`title` 只补充非必要信息。交互帮助使用有名称的按钮，支持鼠标点击与 Enter/Space。Popover 由所属浮层入口管理定位、展开状态和关闭，打开时按内容角色保留触发点焦点或将焦点移入。Escape 关闭并回到有效触发点；触发点消失时，焦点移到合理后继。点击外部或 Tab 离开时按角色处理，保留用户正在前往的目标。复用相容的 `openPop` 等入口、公共阴影和有界宽度。 |
| Dialog / Modal | 复用 `openModal` / `confirmModal`，包括独立确认层。对话框有标题、初始焦点、模态 Tab 循环、可用取消路径和关闭后的合理回焦。长正文内部滚动，动作区保持可达，危险确认遵守原确认契约。 |
| Toast / Notification | 复用 `toast` / `showNotice` 和反馈样式。短暂可处理的反馈用 Toast，需要持续关注的阻断、错误及重试放在对应页面或控件旁。按紧急程度选 `status` / `alert`，重复反馈去重，普通成功优先就地反馈。 |
| EmptyState / Loading / ErrorState | 优先复用 [现有反馈样式](../../public/ui4-feedback.css) 和表面内状态区域。按下文状态语义决定显示条件，复用就地文本、可访问状态和恢复入口。 |

常用行为入口位于 [public/ui](../../public/ui/)。 [动作菜单](../../public/ui/action-menu.js) · [浮层](../../public/ui/popover.js) · [弹窗](../../public/ui/modal.js) · [Toast](../../public/ui/toast.js) · [Notice](../../public/ui/notice.js) · [工作区](../../public/ui/workspace-surface.js)

### 侧栏项目行与会话搜索

项目行是导航层级，不是工作区切换按钮。箭头、文件夹图标、名称及名称后的空白属于同一个 `.pj-select` 按钮；按钮持有 `aria-expanded`、`aria-controls` 和当前项目标记，箭头是不可单独命中的装饰。指针点击、Enter 与 Space 只展开或折叠该项目自己的会话块，不切换工作区、不打开或关闭对话、不清空聊天、不新建会话、不重启 Pi、不打断后台任务。当前项目标记与展开状态相互独立。多个项目可同时展开；展开状态按项目路径索引，仅在当前页面运行期间保留，不写入磁盘或跨重启恢复。列表重画不得丢失仍存在项目的展开状态。

每个项目行尾的加号与三点菜单是标题按钮的兄弟控件，各自有独立命中区并阻止事件冒泡，因此不触发展开/折叠。重复点击同一项目的加号时，复用并聚焦该项目尚未发送的草稿，不重复创建草稿。Runtime 下打开草稿会选中并展示目标项目草稿；它不激活 Classic/Pi 工作区或重启 Pi。首次发送消息或显式选择模型时才启动该草稿对应的会话。具体草稿、Runtime 与 Classic 生命周期由[会话文档](../sessions.md)维护。三点只打开项目动作菜单；项目切换、设置或移除等行为不得绑定到普通标题点击，菜单行为按当前会话模式与项目作用域处理。

项目行与会话行保持同高和紧凑密度；项目绝对路径不占第二行，名称在标题按钮内省略截断，完整名称/路径通过可访问标签或悬停提示可得。行尾按钮固定占位并对齐，沿用 `.icon-btn` / `.pj-header-action` 紧凑图标按钮，不改成 Secondary 实底按钮；项目行 hover 覆盖标题与操作区，行操作在 hover、键盘焦点或其菜单展开时可见，焦点使用 `--ds-focus`。

项目会话块的读取状态须可恢复：读取中保留块与入口，成功但为空时显示空态，读取失败就地显示错误和重试；迟到的会话列表响应不得覆盖已重画或属于其他项目的行。不可读历史会话默认收起，可按现有入口展开查看，不把它们混入普通会话列表。更多业务操作见[应用外壳](../app-shell.md)与[会话文档](../sessions.md)。

会话搜索图标是 toggle，侧栏与顶栏入口共享状态，`aria-expanded` 与 `.is-active` 同步。打开时先展开侧栏、项目分组和当前项目会话块，再显示搜索框和范围选项并聚焦输入框。明确要求“打开搜索”的命令/菜单入口是幂等打开：搜索已打开时只将焦点送回输入框，不切换成关闭。关闭、Escape、折叠当前项目会话块、项目分组或整个侧栏都走同一关闭与清理入口：隐藏搜索、清空实际输入、范围复位到“活跃”、取消 debounce、作废在途请求、恢复普通列表并更新两个图标状态；范围按钮的选中类与 `aria-pressed` 也要同步复位。焦点返回仍可见的触发入口或合理的可见后继，不能落到已隐藏控件。关闭搜索不关闭当前会话、不切换项目、不改变聊天阅读/滚动位置。

### 桌面侧栏调宽

宽度与轨道由 [sidebar-layout.js](../../public/ui/sidebar-layout.js) 管理，侧栏折叠/搜索状态由应用外壳管理，原生 Browser 和右侧面板的遮挡与几何由 [right-pane.js](../../public/right-pane.js) 管理。默认首选宽度 275px，桌面最小 224px、最大 `max(224, min(480, floor(viewport)-640))`；视口宽度小于等于 900px 时有效宽度固定为 240px，隐藏且禁用调宽轨道。普通与设置模式共用宽度。只持久化首选宽度；窄窗约束不覆盖首选值，恢复宽窗后回到首选值。侧栏折叠状态不持久化，启动默认为展开；宽度持久化失败时明确说明仅在内存生效。

轨道是侧栏 `aside` 的外侧兄弟元素，不覆盖侧栏滚动条。右侧面板最大化时为轨道保留真实命中宽度；不能靠更高 z-index 压住原生 Browser，原生视图遮挡和重新测量继续复用 `right-pane.js`。

桌面细指针的主鼠标/笔指针才启用拖拽；开始时取得 pointer capture，并关闭已有锚定动作菜单但不夺走原焦点；移动超过 2px 才算拖拽。拖动位置按 `requestAnimationFrame` 合批，`pointerup` 前冲刷最终位置；拖动帧只改侧栏局部宽度，成功提交后才更新根宽度 Token 和持久化。拖动期间禁用宽度过渡，并通过既有 owner 协调原生右侧视图，避免拖后误触底层控件。普通 Escape 取消本次拖动（输入法合成期间的 Escape 交给输入框）；取消不保存。`pointercancel`、失去 pointer capture、窗口失焦、页面隐藏/离开、侧栏折叠、视口/指针条件变化或组件销毁都必须释放 capture、事件监听、动画帧和临时样式；拖动产生的合成点击不能触发底层操作，下一次真实点击仍应有效。窄窗和 coarse/touch 指针不启用桌面拖拽。

可调宽轨道提供键盘可达的 `role="separator"`、`aria-orientation="vertical"`、`aria-controls`、当前值与有效上下限。左右方向键每次调整 12px，Shift 加速为 40px；Home/End 到达当前上下限；双击恢复并保存 275px 默认值。轨道 hover、拖动与键盘焦点使用公共焦点色反馈；Escape 可取消拖动或关闭提示。几何变化与持久化失败都必须如实反映，不能把临时 clamp 或失败保存说成已保存。

### 对话与执行过程

不同角色的消息维持清楚的层级：用户内容、助手正文为主要阅读内容，状态和 metadata 次之，消息动作靠边且不重复常驻。消息操作复用既有操作栏；指针悬停、键盘焦点与触屏都能发现操作，键盘焦点仍使用公共焦点标记。相关工具调用和子代理活动按一次工作过程聚合；活动细节可折叠，执行中的当前状态、失败/中断和重要安全提示保持可见。执行耗时、用量等优先用简短摘要，技术明细按需展开。

后台会话的进度反馈绑定其会话行或会话内容，不抢占当前会话、不转移用户焦点。追加消息、展开/折叠过程、异步刷新和会话切换保持当前阅读锚点；用户已在底部时才跟随新内容。消息编辑、重新发送、执行时间线与后台会话的具体行为见[会话界面](../conversation-ui.md)、[会话 UX P5 验收](../session-ux-p5c-acceptance.md)和[会话文档](../sessions.md)。思考动画的现有视觉、交互、时序和实现保持原样；这些通用规则不授权修改它。

### 文件引用与工作面板

文件引用优先以紧凑行内信息呈现；预览和次要操作在悬停时出现，并在键盘焦点或触屏场景可发现。附件托盘保持紧凑、避免每个附件形成大卡片，必要的上传/读取状态和移除入口就地显示。文件、Diff、Specs、Browser 等工作面板沿用共享 Surface 的标签、布局和切换状态；切换面板不得重置会话或造成无关滚动跳动。文件类型、安全授权、读取/打开路径及预览生命周期由[文件引用](../file-links.md)、[工作区与生命周期](../work-surfaces.md)和[统一预览契约](../unified-file-viewer-contract.md)维护。

### 浏览器工作台与实时小窗

工作台使用共享工作面板布局；标签清楚区分当前页面，导航与页面状态保持层级分明。会话内实时小窗显示当前任务实际使用的页面，提供可识别的展开、收起和接管入口；展开/收起只改变展示，接管必须由用户明确操作。小窗的展开状态与工作台自动展示偏好彼此独立；会话切换不能把旧会话的预览或焦点投到新会话。Profile、权限、Runtime 所有权、恢复和帧流机制由[浏览器 P1](../browser-runtime-p1.md)、[浏览器工作台 P2](../browser-settings-p2.md)与[实时预览 P3](../browser-live-preview-p3-acceptance.md)维护。

### Visual Replies

可视化回复融入普通会话阅读流：适合快速浏览的内容默认内联，用户通过清楚、可聚焦的入口进入完整预览。Artifact 内联内容不再包一层重复背景/边框；结构化图表可以保留一个有明确标题、元信息和操作的消息级入口卡片，但不再嵌套重复卡片、工具栏或无意义装饰。进入完整预览时复用已有 Dialog 或工作面板，不另造第二套外壳或重复工具栏。

可视化内容受所属预览区域和视口边界约束，不得撑破父容器或把无关的会话页变成滚动区；长内容由已有的预览区域滚动或查看方式承载。浅色和深色主题沿用应用语义 Token。加载、错误和已实现的重试反馈就地展示；只有来源确认内容为空时才表达 Empty，不把加载、未知或失败伪装成空结果。若当前路径降级为静态呈现，须明确区分静态预览与交互预览，不把截图表述成已执行的页面交互。

展开/收起、焦点、阅读位置、缩放和 resize 的具体行为遵循全局焦点与交互连续性原则，其查看器契约由 [Visual Replies P2 覆盖索引](../visual-replies-p2-coverage.md)和 [P3 收尾验收](../visual-replies-p3-final-acceptance.md)维护。P2 索引中的相关交互项仍待验收，P3 记录的交互预览资格未通过且仅观察到静态呈现；这些具体行为不作为已验收的全局交互合同，也不由本节推定已通过。

## 交互状态与焦点

| 状态 | 视觉与行为 |
| --- | --- |
| Default | 控件可识别，使用对应的文字、表面及边界 Token。 |
| Hover | 仅可操作项用 `--ds-bg-hover` 或原语对应状态，保持尺寸。 |
| Active / Pressed | 按下用 `--ds-bg-active` 或主动作原语，松开复位。选中、切换、展开另有持续标记与语义。 |
| Focus | 鼠标点击后按钮和菜单保持克制，文本字段可用光标和同一字段边框或背景表达编辑态。 |
| Focus-visible | 键盘聚焦用可见、持久且不被裁切的 `--ds-focus` 指示。按钮、菜单及可点击项默认 2px outline，外偏移 1–2px，滚动容器必要时用内偏移。字段和搜索组合使用一处指示。 |
| Disabled | 真正阻止点击、快捷键和重复提交，原生可用 `disabled`；需留在键盘序列时用 `aria-disabled` 并在事件入口阻止激活。保留可读标签，禁用原因确有行动价值时就近说明。 |
| Loading | 只限制受影响操作，阻止重复触发，保留按钮尺寸与可访问名称，显示进度或短状态。等结果到达后更新语义并按原逻辑恢复焦点或输入。 |
| Error | 用 `--ds-error`、文字或图标显示，字段用 `aria-invalid` 及关联说明。错误保持可见，键盘焦点仍可定位。 |

- 所有交互组件用统一的 `--ds-focus`。每个可聚焦目标只保留一道焦点指示。独立字段可替换原边框，或保留中性底边框并使用一个清晰轮廓。复合搜索框或 Composer 应明确由输入本身还是外壳绘制。外壳负责时，仅在内层输入获得键盘可见焦点时显示输入提示；清除、附件、发送等独立按钮各自显示焦点。键盘聚焦的 textarea 需要持久可见的指示，插入光标只表示编辑位置。
- 在实际样式层叠中检查边框、outline 与阴影。禁止浏览器默认蓝色焦点、旧焦点色叠加、不协调的外发光和全局清空 `outline`。仅在同一目标已有清晰替代指示时收起默认轮廓。用错误文字或标记配合 `aria-describedby` 保留错误信息，避免错误边框与焦点描边叠成双圈。原生控件继续保有原生操作语义；强制颜色模式保留可见指示，必要时用系统色 `Highlight` 回退。
- 用真实 Tab/Shift+Tab、方向键和 Esc 检查正反路径、选中与焦点的区别。菜单或对话框关闭时把焦点还给仍存在的触发项，触发项被移除时移至合理的后继项。原生嵌入视图、粘滞区域和滚动裁切也必须给焦点留出可见空间。[W3C Focus Visible](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html) · [W3C Non-text Contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)

### 状态语义与反馈

| 状态 | 显示条件与反馈 |
| --- | --- |
| Loading | 当前请求仍在进行。保留布局和可用的已有数据，按需标记 `aria-busy`。 |
| Empty | 读取成功且确实为空，或过滤后没有匹配。区分这两种情况，按需要给出创建或清除过滤的入口。 |
| Unknown | 数据尚未读取、没有来源或无法确认。明确显示未知/不可用，不得用 0、空结果或正常状态代替。 |
| Partial | 部分来源或字段可用。保留已知值并标注范围或缺失部分，不把部分结果呈现为完整结果。 |
| Error | 读取或操作失败时就地显示可理解的问题和可用的下一步，例如重试。保留可安全恢复的输入和上下文，重要错误持续可见。禁止把失败投影成空列表或成功。 |
| Confirmed zero | 只有来源已成功确认数量为 0 时才显示真实零值；它与 Unknown、Empty、Error 分开表达。 |
| Success | 由业务契约确认操作成功后显示结果，例如更新后的列表或短状态。待同步、未确认与部分完成使用实际状态文字。 |

界面状态取自持有该业务状态的模块。以文件面板为例，确认未选择项目时显示「还没有打开项目」，项目读取失败时显示错误和刷新入口，成功返回空目录时显示空目录。缺少数据或结果未知时，保留其真实语义。

## 内容密度与渐进式展示

默认展示高频操作、核心状态和汇总信息。保留当前操作必需的输入、数值与单位；合并语义重复的文案和字段。无操作价值的解释不得占用独立卡片或与字段平级的内容区。技术明细、内部字段、详细诊断和缓存/用量分项按需展开，采用就近的帮助图标、折叠详情或相关操作弹窗。

重要异常、安全风险、确认信息和可恢复入口必须保持可见，不能藏进帮助、折叠内容或渐隐动画。未知、部分可用、失败与真实零值遵循上方状态语义，不合并成空值或通用错误。加载、刷新和切换状态优先保留可用内容与布局。

复杂教程、背景和限制集中到帮助页或功能文档；局部补充信息通过有名称的帮助图标查看，鼠标和键盘都能打开。必填条件、修复步骤、风险和无障碍名称随控件保留。标题下默认无副标题；表单、卡片和列表避免固定灰字、无关前提与占位文案。同一作用域的同一操作保留一个主要入口；多入口须有明确作用范围且动作语义一致。技术栈、文件存储位置、内部字段、原始错误和实现细节留给诊断界面或开发文档。审查每条常驻辅助文字时，说明它帮助用户完成哪一步、读懂什么状态或避免什么错误。

### 动画与交互连续性

状态变化保持视觉连续：避免无意义的页面闪烁、元素跳动和重复入场；列表刷新、异步内容更新和面板切换尽量复用现有元素与位置。用户操作应立即得到可理解的反馈。动画不得阻塞操作、遮断键盘焦点、改变阅读/滚动位置或替代业务状态与错误文字。

过渡使用现有 `--motion-duration-*` 与 `--motion-ease-*` Token，并尊重 `prefers-reduced-motion`。第三方组件的局部动画参数不机械推广到全应用；UI Moments 的单项时长、轨迹与触发边界留在[局部动效文档](ui-moments-effects.md)。思考动画的现有视觉、交互、时序和实现保持原样，不因本节通用原则而改动。

## 图标与 PI-Desktop 参考

新增或替换图标，先核对已有同义图标和使用位置，例如 [菜单图标](../../public/ui/action-menu.js)、工具栏及应用内 SVG。已有图标满足要求时直接复用；需要新图形时优先查 IconMCP，并优先选与同组一致的系列和简洁 outline。普通动作以 24×24 viewBox、16px 显示尺寸及相邻组的统一线宽为基准，例如菜单组用 1.6 的源 stroke。绘制时采用 `stroke="currentColor"` 或填充型的 `fill="currentColor"`，对齐线端、视觉比例及中心。图标作为装饰时从无障碍树隐藏，动作名由触发控件提供。品牌、原生窗口按钮等允许沿用各自已建立的样式并记录理由。

选定图标后核查具体图标的来源、系列、名称及实际许可，按许可保留声明。记录来源链接及版本或取得日期，把静态 SVG 纳入本地资源或现有受控图标映射，并在深浅主题核对继承色和对比度。禁止运行时依赖外部图标服务、加载远端 SVG 或把未经核查的 SVG 作为可执行标记插入页面。IconMCP MCP 是开发期可选查找方式，接入按官网说明与开发环境已有授权进行。已有合规图标按需复用，新增依赖遵循仓库规则。 [IconMCP 图标库](https://iconmcp.com/?set=arrows) · [Agent 接入](https://iconmcp.com/agents) · [许可](https://iconmcp.com/licence)

PI-Desktop 用于对照组件一致性、排版密度、按钮和输入体验、信息克制、状态反馈和模块连续性。比较对应任务与信息层级，保留 pi-GUI 自身业务流程、原生窗口与工作面板行为。截图对比须注明来源和尺度，外部视觉资料与源码许可边界按[既有参考档案](pi-desktop-reference/README.md)处理。

## 视觉验收

凡改变用户看到或操作的 UI，包括文案、布局、样式、图标、主题与交互状态，须实际渲染。可用现有离线 `npm run harness` 和真实浏览器；涉及 Electron 标题栏、原生 Browser、系统弹层、隔离凭据窗口、DPI 或打包行为时，使用相应桌面路径取证。使用临时 fixture 并遵循[测试政策](../testing.md#测试执行政策)。纯规范文档按文档验证执行。

每次 UI 验收至少核对与改动相关的全局约束：设置页行间无装饰细线/边框且不逐字段铺卡片；应用下拉使用共享选择器，并检查选中、禁用、Hover、键盘焦点、Escape/Tab、外部点击关闭、回焦和视口边界；默认层级先呈现高频操作与状态，诊断/技术明细按需展开；所有常驻解释文字均有清楚用途。数据状态覆盖 Unknown、Partial、Confirmed zero 与 Error 时须逐一验证其可区分性。涉及动画时检查连续性、操作响应、焦点/滚动稳定及减少动态效果偏好。未受影响的项标明不适用及原因。

| 维度 | 最低覆盖 |
| --- | --- |
| 宽度 × 主题 | 每个受影响界面跑宽屏和窄窗口各自的深、浅主题，共四组。桌面建议使用约 1320×820 与产品最小窗口 700×600，记录实际 CSS 视口与 DPR。子窗口使用自身支持范围，涉及布局断点时加测边界。 |
| 中文与英文 | 在受影响界面验证中、英文代表文本和长标签，至少在窄窗覆盖两者。已有语言切换走产品入口，缺少切换时使用离线夹具呈现中英文数据或文案，明确属于排版检查。 |
| 状态 | 检查 Default、Hover、Pressed、指针 Focus、键盘 Focus-visible、Disabled、Loading、Empty、Unknown、Partial、Confirmed zero、Error、Success 及对应选中/展开态。按实际组件语义标明不适用项及理由，在深浅主题各验证关键状态。 |
| 可操作性 | 用真实键盘和指针检查焦点、对比度、弹层边界、开关和回焦。对受影响的公共组件，在当前页面与其他有代表性的调用面比较实际尺寸、字体、圆角、间距与状态。检查长内容及字体缩放下的换行、截断、局部遮挡、操作和必要说明。 |

每组记录源码或产物身份、入口、平台/浏览器、视口与缩放、主题、语言或夹具、操作步骤、实测结果和截图位置。瞬时状态可用录屏或实测数据补充代表截图。标明没有运行的检查及原因，按 REVIEW 处置。jsdom、CSS 阅读及旧截图仅能补充当次渲染证据。证据位置及报告按 [开发验收材料](../acceptance.md)。
