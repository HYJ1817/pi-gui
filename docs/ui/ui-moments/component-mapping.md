# Pi-GUI × UI Moments：组件源码映射

**30 个候选里，只有 4 个值得进入实施计划。** P1 修复复制结果过期、外部技能部分选择、设置开关减少动效；P2 修正更新下载总量未知时的反馈。四项都只参考机制，用 Pi 已有 DOM、图标和状态实现：不复制第三方 JS/CSS/SVG，不引入 React、动画库、字体或新的运行时请求。

## 范围与计数

- Pi 基线 [`0af84fa`](https://github.com/HYJ1817/pi-gui/tree/0af84faaa85648de5981df0dd6b2904c8f603f01)，UI Moments 基线 [`a82d469`](https://github.com/guanmo-ai/ui-moments/tree/a82d4693aa965034e676f0abf3bd4fcbdac8243c)。[上游审计](upstream-analysis.md)覆盖全部 **325 个唯一注册 ID**；下表是从中按 Pi 的真实使用场景筛出的子集，不把剩余 295 项算成「已逐项淘汰」。每个名称链接打开图鉴相应 ID 的详情，不是截图或分类首页；行内源码链接则固定到提交和行号。
- **一行＝一个实际示例 ID＝一个决策**。`M01…M30` 是本文行号，不是上游 ID。按来源：原创控件 15、原创加载 1、Fluent 10、Astryx 稳定版 1、Astryx canary 3。上游的 Tap / Drag / Type / Color / Loading / Other 六区均有样本；它们不是 Pi 的产品分类。
- **A 直接复用 0，B 源码适配 0，C 仅参考机制 4，D 保留 Pi 13，E 不接入 13。** P1 三项、P2 一项；D「暂缓」表示没有证据需要换，不是承诺下阶段实施；E 排除该做法用于表中落点。「难 / 险」依次是开发难度和回归风险；C 评估推荐的本地改法，D/E 评估**假如采用所示替代**，不是保持原状的成本。性能判断是源码成本模型，不是帧耗时实测。

**按 Pi 类别查候选**（同一候选可以服务多个类别，不重复计数）。查本地调用者、Token 与现有测试请跳到[Pi 现有控件](#pi-现有控件)。

| 基础与导航 | 反馈与容器 |
| --- | --- |
| 01 普通、图标、操作按钮：M05、M01 | 08 Dialog / Modal / Drawer：M11、M23 |
| 02 开关、复选、单选：M02、M03、M06、M18、M19 | 09 Toast、通知、错误：M12、M16 |
| 03 输入、搜索、文本域：M07、M09、M24 | 10 复制、发送、下载：M01、M24、M25 |
| 04 滑块、数值调整：M08、M20 | 11 局部加载、进度、骨架：M04、M13、M14、M28、M29 |
| 05 下拉、模型选择：M09、M30 | 12 折叠、展开、列表过渡：M15、M21 |
| 06 Tabs、分段控件：M06、M21 | 13 文件拖放、其他手势：M26、M27、M30 |
| 07 Tooltip、Popover、右键菜单：M10、M22 | 14 空状态与状态切换：M16、M13 |

另外检查了差异查看器的评论定位（M17）和深浅主题选择（M30）。现有思考动画不在候选集、改动面或验收替换清单内。

**依赖与许可图例**（每行标出来源和所用能力；这里区分演示能跑需要什么，以及 Pi 是否带入）：

| 记号 | 实际演示依赖和许可边界 |
| --- | --- |
| **原** | UI Moments 原创 HTML、DOM/CSS 和表中注明的浏览器 API；`bindDrag`/`springValue` 是[同仓指针与弹簧工具][u-drag]，不是第三方 Motion 包。原创加载的 HTML/CSS 也不需 React，JSX 是另一种导出。[原创 MIT][u-license]；若复制实质片段须保留版权和完整许可。演示页可能还用 Geist（独立 OFL），这里不分发代码、字体、光效或 SVG。 |
| **F** | UI Moments 写的 React 演示（原创 MIT）调用 `@fluentui/react-components` 9.75.2；每行给出对应组件族。图鉴宿主用 React / React DOM 19.3.1、`@fluentui/react-motion` 9.16.5，Vite 是构建工具；不能由此推断每个动作都使用 motion。[清单][u-fpkg]、[Provider][u-fhost]、[Microsoft MIT 与图标/字体附加条款][u-flic]。标成「示例」的是实际事件/状态或 JSX 组合，不冒称读过该库所有内部实现；M02 另直接核对了 Microsoft 的控件 hook。 |
| **稳** | M16 是 Meta 固定提交的**官方 CLI 模板**，不是站点目录包装。Core / Neutral Theme / CLI 0.7.17、StyleX 0.19.2、React / React DOM 19.3.1；CLI、Babel、esbuild 等用于构建。[清单][u-apkg]、[替换模板占位、编译和拆包][u-build]。Meta 源码和 StyleX 各有 MIT；模板所引图标须沿实际输出另核资产许可，不能因外壳 MIT 就取图。 |
| **实** | Meta 官方 Storybook TSX；指向图鉴固定快照内的原文和具体 named export，不把 story 当 Lab 的内部实现。Lab `0.7.17-canary.g72f2d7c`，Core / Neutral Theme 0.7.17，React / React DOM 19.3.1、StyleX 0.19.2；本表三项都不是 Charts 或 Vega 图表。Storybook 类型导入不是 Pi 运行依赖。[版本与 overrides][u-xpkg]、[实际选择 named export][u-xbuild]、[Meta canary MIT][u-xlic]、[稳定 Meta MIT][u-alic]、[StyleX MIT][u-slic]。各图鉴工程的归属及字体、图标等独立许可另见[上游审计](upstream-analysis.md#许可证与资产归属)。 |

## C：进入实施计划的四项

| 行 · 上游 ID / 名称（演示） | 上游实际机制 | Pi 落点、触发条件与证据 | 决策、收益与回归边界 |
| --- | --- | --- | --- |
| M01 · [Copy Button · `copy-morph`](https://guanmo-ai.github.io/ui-moments/#copy-morph) | **原**。[视觉][u-copy-css]用 SVG 描边和图标切换；[按钮回调][u-copy]吞掉 Clipboard 异常后也报成功，并在 1600 ms 后清场。真正可借鉴的守卫在同站[导出编辑器 `copyWithFeedback`][u-copy-guard]：Promise 结算后重验 `isCurrent`。 | Classic/Runtime 共用 [`messageActions`][p-copy]。文本变化清空反馈，但 `await writeText(旧正文)` 之后可无条件写回成功或失败。[Runtime 用户行][p-copy-user]及[有操作栏的回复行][p-copy-live]会复用节点、更新正文或移除操作栏；不是剪贴板写入本身错了。 | **C · P1 · 难中 / 险低**。只对当前正文和当前按钮/请求报告结果；把同一按钮的禁用保护落实到整条操作栏（最多一次在途），保持失败可见、可重试、`role=status`、[本地 copy/check][p-icons]及键盘名称。不读回系统剪贴板，不加复位计时；下次复制、换文或移除即使旧反馈失效。不要把上游的无条件成功或滚字搬过来。 |
| M02 · [Tri-state Checkbox · `fluent-checkbox`](https://guanmo-ai.github.io/ui-moments/#fluent-checkbox) | **F · Checkbox**。[`CheckboxDemo`][u-check]由两项派生 true / false / mixed；Microsoft 的 [input 只把 true 写为 checked][f-check-state]，且[用 JS 设置 `input.indeterminate`][f-check-mixed]。这不是多画一个横杠。 | Skills 页[打开外部扫描弹窗][p-sk-entry]；[父框只选 importable][p-sk-all]、[子框与 `updateSelection`][p-sk-selection]已有所选 ID 集合，却只算 `every`，部分选和全不选在父框上一样。模型管理已有[原生混合态反例][p-model-all]；[Skills 样式][p-sk-style]只需原生控件和主题 accent。 | **C · P1 · 难低 / 险低**。以可导入集合为分母，同时投影 `checked`、`indeterminate`，不新增选择状态源。阻断项不进分母；无候选、重扫失败不留上次状态；忙态及[完成出口][p-sk-finish]不能被父框覆盖。不改变导入参数、上限、覆盖策略或权限。 |
| M03 · [Ink Switch · `ink-switch`](https://guanmo-ai.github.io/ui-moments/#ink-switch) | **原**。[先写 `aria-checked`/发 change，再判断能否播放][u-ink]；[页面减动规则][u-ink-reduce]关闭过渡。墨滴扩散、520 ms 压缩、clip-path 和偏好监听只是演示外观。 | [`createSettingsToggle`][p-switch]同步 button/`role=switch`/`aria-checked`；[轨道及旋钮][p-switch-css]仍按 [fast=150 ms][p-timing]过渡，on 位置是 `translateX(16px)`。[公共减动规则][p-btn-reduce]只照顾 `.btn/.pm-btn`；[实际加载][p-load]的样式未给普通设置页这两项同等降级。[常规设置保存失败可以拨回][p-switch-owner]，不是开关独自持有持久化状态。 | **C · P1 · 难低 / 险低**。只在 `prefers-reduced-motion: reduce` 下禁用 `.ds-switch` 和 `.ds-switch-knob` 的过渡，让终点立即到位；不是把 on 的 `transform` 清掉。默认节奏、焦点环、禁用、尺寸、所有调用方回滚逻辑不变。无需全局静音 CSS 或 JS 媒体监听。 |
| M04 · [Circular Progress · Indeterminate · `astryx-lab-circular-progress-indeterminate`](https://guanmo-ai.github.io/ui-moments/#astryx-lab-circular-progress-indeterminate) | **实 · Lab/CircularProgress**。[Meta 的 `Indeterminate`][x-progress]只传不定态和 label；同文件[`Empty` 用数值 0][x-progress-zero]。这是两个不同状态，不是让进度条自己估算百分比。 | 应用内更新[主进程先发 `downloading,version:null,total:0`，后发受信资产的大小][p-download-owner]；随后[按实收字节更新、独立校验并进入 ready][p-download-bytes]。更新页[调用绘制][p-update-entry]，[`paintAppUpdate`][p-progress]却把未知画成 `max=1,value=0`，还显示 `0% · 0 KB / 0 KB`。缺 HTTP Content-Length **不等于**缺资产大小。 | **C · P2 · 难低 / 险中**。只改 renderer：未知时原生 `<progress>` 不设 `value`，提供可读状态，不显示虚构总量/百分比；可信总量大于零才显示已知进度，此时实收 0 可以是 0%。保留取消、忽略、重试与阶段切换；100% 不是已校验或已安装。减动仍可从静态文本读状态，不引入转圈或改更新协议。 |

**本地反证检查。** 在上述 Pi 基线上，使用真实模块、内存 jsdom 文档、可控 Clipboard Promise、只返回 fixture 的技能扫描和模拟更新桥；没有写真实剪贴板/技能目录，没有下载或安装：

| 输入 | 基线观察 | 如何判定后续改动有效 |
| --- | --- | --- |
| 复制 `old` → 同一栏 `updateText('new')` → 旧 Promise 成功 / 失败 | 写入目标都是 `old`；新正文分别又出现「已复制」/「复制失败，请手动选择」 | 两个迟到分支都不得为 `new` 报结果；本次成功和失败仍有明确反馈。增加 A→B→A 与移除/重建用例，不能只比较字符串。 |
| 2 个可导入、1 个阻断，只勾 1 个 | 文案「已选 1 个」，父框 `checked=false`、`indeterminate=false`，阻断行 `disabled=true` | 初始 0/2、部分 1/2、全部 2/2 正确；混合态点击后只操作这两个 ID；重扫、空表及已完成状态不残留混合态。 |
| `total=0,received=0`；随后 `total=4096,received=1024` | 前者 `max=1,value=0` 且「0% · 0 KB / 0 KB · 0 KB/s」；后者「25% · 1 KB / 4 KB · 0 KB/s」；两者都有取消入口 | 前者无 `value` 属性、无百分比；后者仍为真实 `1024/4096`，不抹掉合法的 0% 或取消入口。 |

以上是 **5 个 DOM 观察场景**（2＋1＋2），不是视觉或打包验收。M03 另有[实施计划中的独立 Chrome 基线](implementation-plan.md#为什么从这里开始)：普通、减动偏好下轨道和旋钮均为 `0.15s, 0.15s`，开启终点均为 16 px。这是产品现状，不是 Electron 验收；实施后须在目标渲染器分别检查普通与减动偏好下的开/关位置、过渡和焦点。

## D：已有实现不换

| 行 · 上游 ID / 名称（演示） | 上游实际机制 | Pi 对照、影响面与保留收益 | 决策 · 难 / 险 |
| --- | --- | --- | --- |
| M05 · [Action Button · `fluent-button`](https://guanmo-ai.github.io/ui-moments/#fluent-button) | **F · Button**。[示例][u-button]每次点击翻转本地 `saved`，改变主按钮文案；没有一次真实保存。 | 共享[`.btn` 的 pressed、focus、disabled、busy][p-button]已齐备；[更新页动作][p-update-action]由真实 Promise、禁用及就地错误驱动。侧栏[带名称的图标按钮][p-icon-action]保留不同密度。不把普通点击变成「保存成功」，不另造按钮皮肤。 | **D · 暂缓 · 低 / 中** |
| M06 · [Plan Picker · `plan-picker`](https://guanmo-ai.github.io/ui-moments/#plan-picker) | **原**。[fieldset + 同名原生 radio][u-plan-radio]；[选中后移动装饰框][u-plan]，强制读 `offsetWidth` 重启动画。 | 字号预设[实际调用][p-scale]用 [`createSegmentedControl`][p-radio]：radiogroup、一个 Tab 停靠点、方向键/Home/End、跳过禁用项。单选设置不缺持久选中标记，也不需要每次选择测量/移动一层外框。 | **D · 暂缓 · 低 / 中** |
| M07 · [Search Box · `fluent-searchbox`](https://guanmo-ai.github.io/ui-moments/#fluent-searchbox) | **F · SearchBox**。[示例][u-search]受控字符串筛三个本地格式名，用输出区显示匹配或无结果。 | 侧栏 [`createSearchBar`][p-search]已有命名的原生 `type=search`、输入/清除事件和范围；[防抖及请求/工作区身份检查][p-search-request]不可替换为本地过滤。普通搜索与[Composer textarea 的 IME/Enter 契约][p-ime]也不是同一控件。保留输入与异步查询的分工。 | **D · 暂缓 · 中 / 中** |
| M08 · [Notch Slider · `notch-slider`](https://guanmo-ai.github.io/ui-moments/#notch-slider) | **原**。原生 range，`input` 更新五档标签和 `aria-valuetext`；[`bindDrag({native:true})`][u-notch]只标拖动态，[轨道][u-notch-css]另动 left、width、margin。 | 外观页[字号百分比、预览、提交与失败回滚][p-scale]是分别写在 `input`、`change` 的行为。现有精确百分比比 XS–XL 更合适；不对跟手的输入叠加宽度/位置过渡，也不改分隔条。 | **D · 暂缓 · 低 / 中** |
| M09 · [Searchable Combobox · `fluent-combobox`](https://guanmo-ai.github.io/ui-moments/#fluent-combobox) | **F · Combobox/Option**。[示例][u-combo]维护输入和打开状态，选项是颜色字符串，无结果插入禁用项。 | [模型行的 providerId/modelId、已选和可排队切换][p-model-row]与[无模型/无匹配两态][p-model-empty]不能压成字符串；[简单导入目标][p-sk-select]则用原生 select。保留两个不同选择器，不新设 Provider 或重复最近使用状态。 | **D · 暂缓 · 高 / 高** |
| M10 · [Tooltip · `fluent-tooltip`](https://guanmo-ai.github.io/ui-moments/#fluent-tooltip) | **F · Tooltip/Button**。[示例 JSX][u-tip]声明 `relationship="description"` 并置于按钮上方；这不是该库的定位算法源码。 | 消息动作[绑定现有提示][p-copy-btn]；[`bindTooltip`][p-tip]覆盖指针/焦点、Esc 与临时监听清理，[定位][p-tip-place]能避开刚读过的正文。带操作或帮助说明另走 [`openPop`][p-pop]，与右侧原生 Browser 有边界。保留语义区分，不叠第二层 tooltip。 | **D · 暂缓 · 中 / 中** |
| M11 · [Drawer · `fluent-drawer`](https://guanmo-ai.github.io/ui-moments/#fluent-drawer) | **F · OverlayDrawer**。[`DrawerDemo`][u-drawer]用受控打开值、触发/归还焦点的 hooks、关闭按钮和内部 Switch。 | 右侧工作面板[隐藏不等于销毁][p-pane]，要保住原生 Browser/PTY 与当前 tab；真正模态内容由 [`openModal`][p-modal]和独立确认层管理。保留面板与模态两种生命周期，不把日常工作面板改为遮罩抽屉。 | **D · 暂缓 · 高 / 高** |
| M12 · [Toast · `fluent-toast`](https://guanmo-ai.github.io/ui-moments/#fluent-toast) | **F · Toast/Toaster**。[详情 `ToastDemo`][u-toast]每点生成序号，最多两条，2200 ms，关闭 hover 暂停；不是首页卡片的预置通知。 | Pi [`toast`][p-toast]按上下文去重、普通无动作成功不弹；[hover/焦点暂停][p-toast-pause]，[`showNotice`][p-notice]保留持续错误、操作及 `alert/status`。不让多次复制/保存堆出重复提示，也不让错误的下一步定时消失。 | **D · 暂缓 · 中 / 中** |
| M13 · [Skeleton Loading State · `fluent-skeleton`](https://guanmo-ai.github.io/ui-moments/#fluent-skeleton) | **F · Skeleton/SkeletonItem**。[示例][u-skeleton]用按钮翻转 loading，切换两个占位条与完成文本，不处理网络状态。 | MCP 市场[按 loading/partialEmpty 画 4 个占位或显示错误/重试][p-skeleton]，有 [`aria-busy` 与已有减动 CSS][p-skeleton-reduce]；目录树[就地文本+重试][p-file-states]比卡片骨架更有信息。保留面板差异，不给高密列表每行加闪动。 | **D · 暂缓 · 中 / 中** |
| M14 · [Progress Bar · `fluent-progress`](https://guanmo-ai.github.io/ui-moments/#fluent-progress) | **F · ProgressBar**。[`ProgressDemo`][u-progress]总是传 `value`，按钮每次加 0.25、到 1 后可复位；该**示例**没有未知总量分支。 | Pi [下载字节来自真实事件][p-download-bytes]。[当前已知进度][p-progress]就能表达 25%；保留它，仅对 M04 的未知分支动手。不能据此断言 Fluent 组件本身不支持不定态。 | **D · 暂缓 · 低 / 中** |
| M15 · [Accordion · `fluent-accordion`](https://guanmo-ai.github.io/ui-moments/#fluent-accordion) | **F · Accordion**。[示例][u-accordion]在一个 `collapsible` 容器组合两个静态 AccordionItem，没有为每个项目维护加载身份。 | 侧栏[按项目保存独立展开、异步读取及失败重试][p-expand]；同屏展开多个项目是业务能力，不等于选择活动工作区。保留实际行、焦点和过期请求检查，不引入只有一个可开分区或按高度串行动画的约束。 | **D · 暂缓 · 中 / 高** |
| M16 · [Empty State · `astryx-empty-state`](https://guanmo-ai.github.io/ui-moments/#astryx-empty-state) | **稳 · Core EmptyState/Button/Icon/Toast**。[官方模板 `EmptyStateShowcase`][a-empty]用 `template-icons` 的 SearchIcon 和「清除筛选」；点击**只发示例 toast，并不清筛选**。 | MCP 市场[不可用时重试/回退、零匹配时真实清筛选重读][p-empty]；文件树还区分未开项目、空目录、请求中和搜索失败。[文件树渲染][p-file-states]、[搜索响应][p-file-search]。保留真正能恢复现场的按钮，不一律增添大图标或说明。 | **D · 暂缓 · 低 / 中** |
| M17 · [Diff Viewer · Split View · `astryx-lab-diff-split`](https://guanmo-ai.github.io/ui-moments/#astryx-lab-diff-split) | **实 · Lab DiffViewer/parseUnifiedDiff**。[Meta story][x-diff]先解析固定 patch，选第一个文件，`Split` 只改 `viewMode`。这是额外的代码评审对照，不是 Pi 差异渲染器的实现。 | Git [同一 `diffHtml` 渲染后，从 DOM 抽取行号、hunk、指纹与锚点][p-diff]；会话[只读预览也复用它][p-diff-call]。双列有逐行比对价值，但本次无证据要求新模式；窄窗、评论定位和权限边界均不能由 story 证明。 | **D · 暂缓 · 高 / 高** |

## E：不用于这些 Pi 场景

| 行 · 上游 ID / 名称（演示） | 上游实际机制 | Pi 落点、淘汰原因及保住的能力 | 决策 · 难 / 险 |
| --- | --- | --- | --- |
| M18 · [Stroke Checklist · `stroke-checklist`](https://guanmo-ai.github.io/ui-moments/#stroke-checklist) | **原**。[原生 checkbox + CSS/SVG][u-stroke]，`:checked` 画勾并给条目加删除线。 | [Skills 选择行][p-sk-selection]是「准备导入」而非「任务已完成」；画勾不能修复 M02 的父框 mixed，删除线反而弱化所选名称。保留系统复选的视觉/键盘语义。 | **E · 不接入 · 低 / 中** |
| M19 · [Circle Check Indicator · `astryx-lab-circle-check`](https://guanmo-ai.github.io/ui-moments/#astryx-lab-circle-check) | **实 · Lab Indicator + Core CheckboxList/Theme**。[实际 `MappedCheckboxList`][x-check]把装饰圆映射到主题的 checkbox，列表仍持有选择值；不是一个按子项派生父项的示例。 | [Skills 父框][p-sk-all]与[模型候选的原生三态][p-model-all]不缺图标。不给每行再加圆点或主题 Provider；混合态取决于可导入 ID 而非图标变体。 | **E · 不接入 · 中 / 中** |
| M20 · [Odometer Stepper · `odometer-stepper`](https://guanmo-ai.github.io/ui-moments/#odometer-stepper) | **原**。双位 0–99；[每列量高、读取 transform 后做 WAAPI 滚字][u-odo]，[长按按定时器加速][u-odo-repeat]。 | PDF 有[可直接键入的页码][p-pdf-input]，并[按真实页数限界跳转][p-pdf-jump]。0–99 及逐位滚动不适合长文档，不用动画或长按替代精确输入。 | **E · 不接入 · 中 / 中** |
| M21 · [Leaf Tabs · `leaf-tabs`](https://guanmo-ai.github.io/ui-moments/#leaf-tabs) | **原**。[更新 `aria-selected`/Tab 停点并用 `buttons[0].offsetWidth` 算位移][u-tabs]，460 ms 旋转并同时改演示柱高。 | [文件标签][p-file-tabs]宽度随长文件名变化，还要能键盘关闭、重排、打开右键菜单。共享分段则是 radio 而非 tab。拒绝等宽翻页层及内容连带动效，保留切换后的即时阅读和焦点。 | **E · 不接入 · 中 / 中** |
| M22 · [Radial Menu · `radial-menu`](https://guanmo-ai.github.io/ui-moments/#radial-menu) | **原**。[四个按钮依角度平移][u-radial]，展开时去 inert、聚焦首项，收起回主键；该组只额外处理 Escape。 | [文件标签的 Shift+F10/右键][p-file-tabs]或侧栏三点都走线性 [`openActionMenu` 键盘模型][p-menu]。固定半径/四项没有给长中文标签、动态禁用、滚动菜单留出空间；不以位置记忆代替文字动作。 | **E · 不接入 · 中 / 高** |
| M23 · [Hold to Confirm · `hold-confirm`](https://guanmo-ai.github.io/ui-moments/#hold-confirm) | **原**。[1100 ms 长按计时、提前释放撤回、到时标记 Deleted][u-hold]，涉及 WAAPI 与指针/键盘，并非业务操作确认。 | [清理缓存先拿预览与票据，再显式确认][p-danger]；[确认层][p-modal-keys]还防忙态取消与危险 Enter。保留对象、影响、取消和真实结果；按得够久不等于授权，动画到点不等于已删除。 | **E · 不接入 · 中 / 高** |
| M24 · [Paper Plane Send · `paper-plane`](https://guanmo-ai.github.io/ui-moments/#paper-plane) | **原**。[点击即报 Sent，1600 ms 后才解锁][u-send]，WAAPI 负责飞出/飞回。 | [Composer 的输入法与 Enter/Shift+Enter][p-ime]、[发送/停止及附件门控][p-send]根据项目、桥、忙态和真实附件状态决定。拒绝假成功及动画冷却，保持可发送时立即响应，停止不被遮挡。 | **E · 不接入 · 低 / 高** |
| M25 · [Download Ring · `download-ring`](https://guanmo-ai.github.io/ui-moments/#download-ring) | **原**。[随机增量按 rAF 推到完成][u-ring]，[124→46 px 变宽度][u-ring-css]，同一键在形式上也兼任取消。 | 对[更新下载/校验][p-download-bytes]及[附件上传结果、取消与失败][p-upload]都无数据依据；绝不让计时环推进安装或上传状态。保留实际反馈和固定动作区，未知下载按 M04。 | **E · 不接入 · 中 / 高** |
| M26 · [Jelly Cube · `jelly-pad`](https://guanmo-ai.github.io/ui-moments/#jelly-pad) | **原**。[按位移拉伸、按速度弹回原点][u-jelly]；共享[指针捕获、取消与释放][u-drag]，不是外部文件投放。 | Composer [文件选择器与 `DataTransfer.files`][p-drop]和[附件取消/归属][p-upload]要保留；文件标签另有[原生移动和键盘重排][p-file-drag]。不抢系统 drop、不把分隔条或文件拉回原点；没有证据表明现有卡点源于缺少弹簧。 | **E · 不接入 · 中 / 高** |
| M27 · [Magnet Grid · `magnet-grid`](https://guanmo-ai.github.io/ui-moments/#magnet-grid) | **原**。[40 个点、缓存中心、合并 pointermove 到一帧，再逐点写 3 个 CSS 变量][u-magnet]；变尺寸时还要重新量位置。 | [项目标题与行尾动作有独立命中区][p-project-actions]。一行叠一套磁吸没有选中、拖入目标或权限语义；会随可见行增多重复工作。保留静止可靠的点击目标，不把源码成本推算成实测掉帧。 | **E · 不接入 · 中 / 中** |
| M28 · [Tide Progress · `tide-progress`](https://guanmo-ai.github.io/ui-moments/#tide-progress) | **原**。[Canvas 2D 绘水面、裁切并两次绘字，每帧积分弹簧][u-tide]；允许动画时循环，减动/隐藏时可停。按钮调整的 target 是演示分数。 | [Pi 更新进度][p-progress]已有原生数值与文字。已知字节无需每帧绘制，未知时水位也没有依据；不引入 Canvas、DPR/字体绘制或监听生命周期。 | **E · 不接入 · 中 / 中** |
| M29 · [Paper Fold · `paper-fold`](https://guanmo-ai.github.io/ui-moments/#paper-fold) | **原 · 加载定义**。[三片错峰无限 3D CSS 动画][u-fold]；[HTML 导出提供 `role=status` 和减动样式][u-snippet]。没有业务进度或取消事件。 | [项目文件读取][p-file-states]与[MCP 骨架][p-skeleton]已能分清在途、空、失败。在每个占位项上循环折纸不增加恢复能力；不为显示局部 loading 增加层或重复播报。 | **E · 不接入 · 低 / 中** |
| M30 · [Pull Cord Lamp · `pull-cord`](https://guanmo-ai.github.io/ui-moments/#pull-cord) | **原 · Color**。[位移/速度阈值、轻点或键盘激活翻转 `aria-checked`，绳子回弹][u-cord]。示例表达一盏灯的二态。 | 外观[主题选择实际是深/浅/跟随系统，并等待保存、失败还原][p-theme]。拉绳不能表示第三种偏好；对普通二态设置 M03 已足够。不接管主题、背景、透明度或系统配色。 | **E · 不接入 · 中 / 中** |

## 横向取舍

| 用户要完成的事 | 保留什么，为什么不选其他候选 |
| --- | --- |
| 看清是否已选 | 选 M02 的**集合派生与原生属性**。M18 是完成清单的二态；M19 是样式指示器。后两者不解决「父框在部分选择时仍像全不选」。M06 是互斥选择，不能拿来做多选。 |
| 立即识别设置变化 | 选 M03 的**语义先行、按偏好跳过运动**，而非墨滴。M30 不适用于三态主题；M21 的翻页也不是设置确认。状态保存、失败还原归业务调用方。 |
| 确认动作已完成 | M01 只在真实写入且仍属当前内容时反馈。M05 的示例布尔值、M24 的 Sent、M23 的到时 Deleted 都不能当操作结果；M12 的全局提示也不替代就地反馈。 |
| 查看进度或理解为何等待 | 选 M04 区分**零与未知**；M14 是确定量对照，M25 模拟字节，M28 展示水位，M29 只表示繁忙。M13 用在实际列表初载，M16 用在查询已有结论以后。保持用户可取消、可重试、能看见后续校验。 |
| 导航并保持工作现场 | 简单提示、菜单、面板分别留给 M10/M22/M11 对照到的现有 owner；M15 和 M21 不替换项目展开与文件标签。M17 不替换评论锚点，M26/M27 不替换系统拖放。没有验证过的性能或体验缺口，不开迁移任务。 |

## Pi 现有控件

以下按本地的 14 个控件族列出代表调用、样式归属、共用与独立的行为，以及现有回归断言。源码短名相对 `public/`，测试短名相对 `tests/`。这一节是源码审计，不是对每个界面的渲染验收；四项入选建议的实测基线另见[实施计划](implementation-plan.md#为什么从这里开始)。思考动画不在审计、评价或替换范围内。

[主页面样式顺序 `index.html:8–39`](../../../public/index.html#L8-L39) 是 `tokens.css` → `ui/primitives.css` → `styles.css` → 功能样式，不能只看原语。特别要分清 [新原语的 fast/normal/slow = 150/200/300ms](../../../public/tokens.css#L270-L275) 与 [既有 `--ui-duration-snap/base` = 120/200ms](../../../public/tokens.css#L341-L345)；两组 `ease-out` 也不是同一条曲线。下文的时长是源码声明，不是测帧结果。

### 动作与输入（01–04）

| 控件族 | 实际所有者与页面入口 | 样式、Token 与已有反馈 | 保留理由／可核查的差距；已有回归 |
| --- | --- | --- | --- |
| **01 按钮** | [系统网络的「测试连接」`.btn`／「保存网络设置」`.btn.primary`](../../../public/system-settings-network.js#L26-L29)；[工作区顶栏 `.icon-btn`](../../../public/index.html#L122-L130)。 | [`.btn` 与 `.pm-btn` 是同一规则，`primitives.css:22–106`](../../../public/ui/primitives.css#L22-L106)：`--ds-button-*`、150ms 色彩/透明度/transform、按下 `scale(.98)`、键盘焦点；busy 是 750ms 转圈。图标按钮另走 [styles.css:140–152](../../../public/styles.css#L140-L152)。 | 不新增文本按钮体系，不把图标/发送都改成实底主按钮。减动分支[移除过渡和旋转](../../../public/ui/primitives.css#L245-L262)，但其中按下复位选择器比常规 `:active:not(:disabled):not([aria-disabled="true"])` 弱；后续须实测减动下的按住态，不能仅凭媒体查询判定无缩放。[design-system-buttons.cjs:290–312](../../../tests/design-system-buttons.cjs#L290-L312) 检查尺寸、busy、pressed 与焦点。 |
| **02 开关／checkbox／radio** | [`createSettingsToggle`，ui/primitives.js:12–46](../../../public/ui/primitives.js#L12-L46) → [外观·自动标题，失败拨回](../../../public/appearance.js#L200-L223)。MCP 的 [`makeSwitch`](../../../public/mcp-settings.js#L127-L134) 重用了类名但自己构造；[服务行](../../../public/mcp-settings.js#L1565-L1589) 按信任、busy 和后端结果决定能否更改。安装向导[原生 checkbox + label](../../../public/environment-setup.js#L437-L447)；互斥 radio 见 06。 | [`.ds-switch`／knob](../../../public/ui/primitives.css#L278-L329)：38×22、16px 滑块横移 16px，轨道/滑块用 `--ds-switch-*` 和 fast；checkbox 仅设 [`accent-color: var(--ds-accent)`](../../../public/environment-setup.css#L429-L432)，选中标记由浏览器绘制。 | **共享外观 ≠ 共享提交时机**：普通工厂先翻转；MCP 表单[翻转草稿](../../../public/mcp-settings.js#L746-L755)，服务行则等待保存并回读，不能机械互换；安装勾选不等于已安装。[primitives.cjs:15–36](../../../tests/primitives.cjs#L15-L36) 检查 ARIA/禁用；[environment-ui.cjs:312–321](../../../tests/environment-ui.cjs#L312-L321) 将勾选与真正安装分开。 |
| **03 输入／搜索／textarea** | [`createSystemNetworkCard` 的 URL 与多行绕过列表](../../../public/system-settings-network.js#L14-L35)；[扩展 `extensionSearchField`](../../../public/extensions/parts.js#L122-L131) 与 [MCP 工具栏搜索](../../../public/mcp-settings.js#L1392-L1402) 都组合标签、放大镜和原生 search。Classic 的 [`#input` 在 Composer 外壳内](../../../public/index.html#L191-L200)，不是一般表单。 | [`.ds-input`、`.ds-search-control`、`.ds-composer-field`，primitives.css:826–907](../../../public/ui/primitives.css#L826-L907)：字段边色 fast，搜索壳负责焦点，强制颜色用 `Highlight`；[Classic textarea](../../../public/ui3-composer.css#L3-L17) 不再绘第二圈。 | 搜索外壳已共享，DOM 装配有重复；各页保留过滤/重绘与焦点归属。不要在通用 keydown 接管发送：[Classic 拦 IME/229](../../../public/app.js#L1177-L1181)，[Runtime 还持有会话草稿、组合输入状态](../../../public/runtime-conversation.js#L474-L505)。[ui3-integration.cjs:27](../../../tests/ui3-integration.cjs#L27) 与 [ui3-composer.cjs:200–217](../../../tests/ui3-composer.cjs#L200-L217) 分别约束 IME、增高与 Shift+Enter。 |
| **04 滑块／步进器** | [外观 `previewScale`／`commitScale`](../../../public/appearance.js#L143-L186)：原生 range，input 即预览，change 才写偏好，失败回退。PPTX 的 [`mountSlides` 上一页／number／下一页](../../../public/file-preview/office-slides.js#L33-L51) 才是按整数翻页的步进组合。 | [`.ds-slider` 4px 轨道、16px 拇指](../../../public/styles.css#L3748-L3772) 用 `--ds-border-default`／`--ds-text-primary`；数值随拖动更新，不等结束动画。页码沿用 `.ds-input`，边界禁用上/下一页。 | 不把本地连续预览、整数翻页或远端选值写成一个 `onInput` 提交器。模型档位的 [range 手势](../../../public/ui3-model-picker.js#L845-L889) 用同一标记避免 pointerup/change 双提交；这是设置控件，不涉及输出动画。[appearance-electron.cjs:239–247](../../../tests/appearance-electron.cjs#L239-L247)、[file-preview-office.cjs:567–573](../../../tests/file-preview-office.cjs#L567-L573)、[ui3-model.cjs:427–466](../../../tests/ui3-model.cjs#L427-L466) 分别约束缩放联动、页码取整与一次提交。 |

### 选择、浮层与通知（05–09）

| 控件族 | 实际所有者与页面入口 | 样式、Token 与已有反馈 | 保留理由／可核查的差距；已有回归 |
| --- | --- | --- | --- |
| **05 Select／模型** | [技能外部导入 `select.ds-select`](../../../public/skills/external.js#L89-L110)；[MCP `exposureSelect`](../../../public/mcp-settings.js#L107-L124) → [共享 `createPicker`](../../../public/ui/picker.js#L62-L83)（listbox）；[Composer `openModelPicker`](../../../public/app.js#L944-L952) → [`renderModelPicker`](../../../public/ui3-model-picker.js#L392)，来源是 tab，模型是 [`menuitemradio`](../../../public/ui3-model-picker.js#L596-L644)。 | [原生 Select 与 Picker trigger](../../../public/ui/primitives.css#L661-L724) 同为 34px、`--ds-surface-input` 和 fast 边色；前者选项由系统绘，后者自绘。模型弹层用 [`--ds-shadow-model-menu`](../../../public/ui3-model.css#L163-L176)，chip 展开时 [chevron 转 180°](../../../public/ui3-composer.css#L76-L83)，[减动关闭过渡](../../../public/ui3-model.css#L458-L461)。 | 三者不是三套同义下拉。通用 picker [异步拒绝则还原旧值](../../../public/ui/picker.js#L217-L243)；模型区要保留跨供应商搜索、`providerId + modelId`、pending 时的新意图和权威回读，不能以点击认定切换成功。[ui3-model.cjs:203–216](../../../tests/ui3-model.cjs#L203-L216)、[283–311](../../../tests/ui3-model.cjs#L283-L311) 检查搜索/焦点、选择一次和在途行为。 |
| **06 Tabs／Segmented** | [`createSegmentedControl` 的 radiogroup](../../../public/ui/primitives.js#L53-L87) → [MCP 范围筛选](../../../public/mcp-settings.js#L1375-L1389)；[扩展页](../../../public/extensions/page.js#L127-L149) 借 `.ds-segment-item` 外观，实际为 tab；工作面板 [`createRecord`](../../../public/ui/secondary-surface.js#L354-L376) 有独立 tabpanel、关闭和激活路径。 | [`.ds-segment-item`](../../../public/ui/primitives.css#L345-L385) 选中以 `--ds-raised` 和阴影标出，当前是 `transition: all` fast；[工作区标签](../../../public/ui4-pane.css#L514-L522) 以 `aria-selected` 切 `--ds-bg-active`，没有滑动指示条。 | 外观可复用，**改一个设置值**与**换一块页面**不能同用 ARIA 角色或生命周期。共享分段一个 Tab 停靠点，跳过禁用/隐藏；真实标签还有关闭后焦点交接。[primitives.cjs:108–194](../../../tests/primitives.cjs#L108-L194)、[surface-tabs.cjs:127–164](../../../tests/surface-tabs.cjs#L127-L164)。 |
| **07 Tooltip／Popover／右键** | 消息操作 [`actionButton` 调 `bindTooltip`](../../../public/ui/message-actions.js#L14-L26)，[tooltip.js:69–126](../../../public/ui/tooltip.js#L69-L126)；设置说明 [`createHelpIcon`](../../../public/ui/primitives.js#L209-L218) → [`openPop`](../../../public/ui/popover.js#L42-L65)。项目行 [三点与右键汇入同一入口](../../../public/projects.js#L302-L322) → [`openActionMenu`](../../../public/ui/action-menu.js#L156-L176)。 | [`.ui-tooltip`](../../../public/styles.css#L4540-L4556) fixed、`--ds-bg-elevated-opaque`，显隐不占消息布局；[`.action-menu`](../../../public/styles.css#L4149-L4160) fixed、`--ds-shadow-dialog` 与 hover 底色。帮助只开合内容；不靠弹跳说明菜单已开。 | 说明文字跟随 hover/焦点；交互帮助是按钮，Esc 还焦；右键菜单把焦点移到菜单项并支持方向键，不能合成一个 hover 组件。文件链接[右键及键盘入口](../../../public/file-links-ui.js#L822-L846) 遇歧义先选文件。[message-edit-ui.cjs:82–97](../../../tests/message-edit-ui.cjs#L82-L97)、[sidebar-menu.cjs:251–291](../../../tests/sidebar-menu.cjs#L251-L291)。 |
| **08 Modal／Drawer** | 环境向导 [调用 `openModal`](../../../public/environment-setup.js#L145)；移除项目走 [独立 `confirmModal`](../../../public/projects.js#L368-L376)。公共层负责 [初焦与 Tab 循环](../../../public/ui/modal.js#L27-L60)、[确认和等待答复](../../../public/ui/modal.js#L413-L447)。窄窗工作抽屉不是 dialog：[右栏 `applyMode`](../../../public/right-pane.js#L159-L172) 按可用宽度切 dock/overlay。 | [普通遮罩/确认层](../../../public/styles.css#L826-L832) 分层；审批卡才有 [`--ui-duration-snap` 的 2px 淡入及减动覆盖](../../../public/ui4-approval.css#L373-L381)（[应用选择器](../../../public/ui4-approval.css#L18-L29)）。[右栏明确无宽度 transition](../../../public/ui4-pane.css#L394-L400)，overlay 用 [`--ui-shadow-panel`](../../../public/ui4-pane.css#L32-L46)。 | 确认层不能清掉下层内容；Esc 不是允许，提交失败不能靠退场动画抹掉。抽屉[隐藏但保留标签、DOM 与原生资源](../../../public/right-pane.js#L382-L396)，不套模态焦点陷阱。[ui4-approval.cjs:364–390](../../../tests/ui4-approval.cjs#L364-L390)、[426–443](../../../tests/ui4-approval.cjs#L426-L443)、[ui4-pane.cjs:659–660](../../../tests/ui4-pane.cjs#L659-L660)。 |
| **09 Toast／Notice** | [共享 `toast`](../../../public/ui/toast.js#L91-L120) 只收 live，普通无动作的 info/success 默认静默，按上下文去重；[Classic `syncNotice`](../../../public/app.js#L650-L666) → [`showNotice`](../../../public/ui/notice.js#L71-L94)，同身份/签名更新动作而不重建。 | [Toast 入场](../../../public/ui4-feedback.css#L17-L38) 用 `--ui-duration-base`，从下方 6px 淡入；[离场](../../../public/ui4-feedback.css#L142-L152) 4px/160ms，[JS 180ms 后移除](../../../public/ui/toast.js#L206-L216)。Notice 常驻，busy 图标 [800ms 旋转](../../../public/ui4-feedback.css#L244-L253)；两者有[减动样式](../../../public/ui4-feedback.css#L492-L503)。 | Toast 是一次事件，Notice 是仍成立的问题；不要为每次成功加全局提示。错误用 alert，普通反馈用 status，悬停/焦点[暂停 Toast 计时](../../../public/ui/toast.js#L159-L166)；若改时长，须一起核对 JS 移除时机。[ui4-feedback.cjs:113–120](../../../tests/ui4-feedback.cjs#L113-L120)、[168–197](../../../tests/ui4-feedback.cjs#L168-L197)、[229–236](../../../tests/ui4-feedback.cjs#L229-L236)。 |

### 执行反馈、列表与手势（10–14）

| 控件族 | 实际所有者与页面入口 | 样式、Token 与已有反馈 | 保留理由／可核查的差距；已有回归 |
| --- | --- | --- | --- |
| **10 复制／发送／下载：复制** | [Classic 消息](../../../public/messages.js#L776)、[Runtime 消息](../../../public/runtime-conversation.js#L1018) 共用 [`messageActions` 的复制按钮](../../../public/ui/message-actions.js#L38-L75)，等待 clipboard Promise，失败就地显示可手动选择。 | [`.message-actions`，styles.css:440–459](../../../public/styles.css#L440-L459) 预留 24px、120ms 透明度；hover、focus-within、反馈非空均可见；按钮使用 `--ds-focus`。 | 复用同一栏，保留原文、键盘入口和失败重试；不在写剪贴板前报「已复制」。[ui2-classic.cjs:182–204](../../../tests/ui2-classic.cjs#L182-L204)。 |
| ↳ **发送** | [Classic `#btnSend.onclick = submit`](../../../public/app.js#L1192) → [`rpc.submit` 的门控](../../../public/rpc.js#L361-L390) 与[成功后才清相符草稿/附件](../../../public/rpc.js#L397-L422)；[Runtime 自有 send/stop 控件](../../../public/runtime-conversation.js#L501-L513)。 | [Classic `#btnSend`／`#btnStop`](../../../public/ui3-composer.css#L19-L39) 28px、`--ds-accent`／`--ds-send-disabled-*`，hover 轻降透明度；停止是独立可访问动作，不是动画结束态。 | 共用视觉反馈不能合并 Classic 和 Runtime 的发送所有者。保留空输入、附件处理中、模型确认中、停止中以及失败保稿的逻辑；不得在效果回调中再发一次。[ui3-composer.cjs:27–43](../../../tests/ui3-composer.cjs#L27-L43)。 |
| ↳ **下载** | [「更多」导出会话 HTML](../../../public/app.js#L1134) → [`exportHtml`](../../../public/rpc.js#L581-L585) → [`downloadSessionHtml`](../../../public/api.js#L39-L53)：请求成功后建 Blob URL、触发 `a.download`，随后回收。 | 复用 09 的 `toast` 而非下载专用动画；成功 info 默认静默，错误可见。 | 浏览器接受下载请求 ≠ 已经写到用户磁盘，不加「保存完成」勾或伪造百分比。[hotfix-ui.cjs:26–37](../../../tests/hotfix-ui.cjs#L26-L37) 断言安全端点、文件名及 anchor 被点击，不证明本机文件落盘。 |
| **11 Loading／进度／Skeleton** | 通用 [`.btn[aria-busy]`](../../../public/ui/primitives.css#L87-L105) 表示该操作等待；[扩展 `extensionSyncActionButton`](../../../public/extensions/parts.js#L143-L156) 决定真正禁用。安装向导 [`renderInstalling`/`updateProgress`](../../../public/environment-setup.js#L457-L491) 按 [job 的步骤、真实百分比／字节更新](../../../public/environment-setup.js#L500-L529)。 | 按钮旋转、标签仍在。`.env-progress-fill` 用 `--ds-text-primary`，未知的组件进度不报 `aria-valuenow`。**减动层叠差距**：[environment-setup.css:162–165](../../../public/environment-setup.css#L162-L165) 的 `transition:none` 在[同选择器 :462–469](../../../public/environment-setup.css#L462-L469) 的 `width .25s ease` 之前；仅搜索 `prefers-reduced-motion` 会漏判。 | 等待、可量化进度和完成不能互换；静态文案/数字不依赖旋转。隔离 Chrome 同序载入 32 份样式，`reduce=true` 时该填充的计算值仍为 `transition-property: width`、`transition-duration: 0.25s`。这是安装向导自己的样式问题，不是 M04 的应用更新进度；未运行实际安装。[environment-ui.cjs:330–340](../../../tests/environment-ui.cjs#L330-L340) 查阶段与字节；[同文件 :422](../../../tests/environment-ui.cjs#L422) 查 CSS 含媒体查询，并非计算样式证明。 |
| ↳ **骨架** | [MCP 配置 `renderLoading`](../../../public/mcp-settings.js#L1286-L1299) 三行并有 `role=status` 文本；[市场 `renderResults`](../../../public/mcp-market.js#L1117-L1140) 画四卡及 `aria-busy`，区分未取得内容与已取得部分快照。 | 两页复用 [`.mcp-skeleton`，mcp.css:430–451](../../../public/mcp.css#L430-L451)：`--ds-bg-inset`/`--ds-bg-tertiary`、1.4s shimmer，[减动停播](../../../public/mcp.css#L1133-L1135)。 | 行与卡形状对应不同内容，不再建全站骨架层；有部分真实条目就展示，加载数量不能冒充总数。[mcp-management-ui.cjs:1427–1455](../../../tests/mcp-management-ui.cjs#L1427-L1455)。 |
| **12 折叠／列表** | 侧栏 [`renderProjects` 的 `.pj-select`](../../../public/projects.js#L238-L261) 把箭头、图标、名称归一个按钮；[当前会话列表与其他项目预览](../../../public/projects.js#L324-L348) 分别绑定；文件面板另有 [`treeitem` + 展开/选中 + 键盘树导航](../../../public/files-tree.js#L144-L193)。 | [箭头 CSS](../../../public/styles.css#L217-L225) 仅变换 SVG（160ms/90°），[后加载的 app-shell.css:152–156](../../../public/app-shell.css#L152-L156) 保持箭头不接收点击。文件树选中与焦点用 [`--ds-bg-active`／`--ds-focus`](../../../public/ui4-pane.css#L680-L685)。 | 共享箭头图形不等于共享操作：项目标题只折叠该项目，不切工作区；加号、三点是兄弟按钮，文件叶节点才打开预览。保留按路径展开与迟到请求防护，不对列表重排强加高度动画。[sidebar-project-interaction.cjs:173–212](../../../tests/sidebar-project-interaction.cjs#L173-L212)、[255–288](../../../tests/sidebar-project-interaction.cjs#L255-L288)。 |
| **13 拖拽／其他手势** | [右栏 `onDragStart`／双击复位／方向键](../../../public/right-pane.js#L229-L281)；[工作面板标签拖排、中键关闭、Alt+Shift 键盘重排](../../../public/ui/secondary-surface.js#L376-L410)；[Composer 放文件／附件按钮](../../../public/app.js#L1229-L1257) 都进 `handleFiles`，不是标签排序。 | [`.rp-resizer` 仅命中线背景过渡 120ms](../../../public/styles.css#L4234-L4244)，面板不缓动宽度；[`.composer-box.drop` 用 `--ds-focus` 描边](../../../public/ui3-composer.css#L3-L8)。文件内层标签另有 [`.is-dragging`／`.is-drop-target`](../../../public/files-tabs.js#L101-L119)。 | 拖宽必须跟手并报告像素、释放/失焦后收尾；搬动标签不能重挂业务实例；拖入文件不等于发送。不要用一个通用拖拽管理器接管原生视图矩形与文件导入。[ui4-pane.cjs:277–301](../../../tests/ui4-pane.cjs#L277-L301)、[surface-tabs.cjs:143–157](../../../tests/surface-tabs.cjs#L143-L157)。 |
| **14 空态／状态切换** | Classic [`applyProjectState`](../../../public/shell.js#L98-L125) 依 restoring/hasProject 展示恢复、就绪引导或选项目；文件树 [`loadRoot`](../../../public/files-tree.js#L319-L337) 独立区分 loading/no-project/error/success/empty，[`render`](../../../public/files-tree.js#L111-L133) 设置 `aria-busy`，搜索[另有无匹配](../../../public/files-tree.js#L299)。 | 文件树[状态/错误文字](../../../public/ui4-pane.css#L676-L687) 用 `--ds-text-secondary`／`--ds-error`，直接更新；欢迎页[已有吉祥物轻浮动/眨眼](../../../public/ui4-feedback.css#L323-L356)，[减动后静止](../../../public/ui4-feedback.css#L359-L364)。动画只属欢迎页，不承担任何就绪判断。 | 不能把失败伪装为空目录，也不能在请求返回前先显就绪。共享文字层级，保留各模块的状态来源、刷新/创建入口和旧请求失效判据。[files-terminal-ui.cjs:2011–2025](../../../tests/files-terminal-ui.cjs#L2011-L2025) 分别断言失败、成功空目录与恢复；[hotfix-ui.cjs:38–40](../../../tests/hotfix-ui.cjs#L38-L40) 检查移除项目后的锁定和迟到事件。 |

[u-license]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/LICENSE#L1-L21
[u-drag]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/interaction.mjs#L9-L128
[u-fpkg]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/package.json#L9-L17
[u-fhost]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/main.jsx#L164-L193
[u-flic]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/vendor/LICENSE#L1-L15
[u-apkg]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/package.json#L8-L22
[u-build]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/tools/build.mjs#L53-L95
[u-xpkg]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/package.json#L5-L23
[u-xbuild]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/tools/build-experimental.mjs#L44-L61
[u-alic]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/vendor/astryx/LICENSE#L1-L21
[u-slic]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/vendor/stylex/LICENSE#L1-L21
[u-xlic]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/LICENSE#L1-L21
[u-copy-css]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L127-L133
[u-copy]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L333-L344
[u-copy-guard]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/editor.mjs#L122-L135
[u-check]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L28-L42
[f-check-state]: https://github.com/microsoft/fluentui/blob/4846275a92419b2dd0440a432df755dcdcd427c3/packages/react-components/react-checkbox/library/src/components/Checkbox/useCheckbox.tsx#L105-L133
[f-check-mixed]: https://github.com/microsoft/fluentui/blob/4846275a92419b2dd0440a432df755dcdcd427c3/packages/react-components/react-checkbox/library/src/components/Checkbox/useCheckbox.tsx#L152-L169
[u-ink]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L506-L547
[u-ink-reduce]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L358-L363
[x-progress]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/apps/storybook/stories/CircularProgress.stories.tsx#L167-L172
[x-progress-zero]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/apps/storybook/stories/CircularProgress.stories.tsx#L114-L119
[u-button]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/feedback.jsx#L10-L13
[u-plan-radio]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/inputs.html#L316-L325
[u-plan]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/inputs.html#L475-L491
[u-search]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/forms.jsx#L62-L71
[u-notch]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/inputs.html#L379-L394
[u-notch-css]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/inputs.html#L150-L161
[u-combo]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L45-L63
[u-tip]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/feedback.jsx#L133-L139
[u-drawer]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/main.jsx#L13-L34
[u-toast]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/main.jsx#L117-L132
[u-skeleton]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/feedback.jsx#L82-L94
[u-progress]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L193-L202
[u-accordion]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L13-L25
[a-empty]: https://github.com/meta/astryx/blob/0b48882df9c0bf8e49c8f7306737b6972c8dcd15/packages/cli/assets/templates/blocks/components/EmptyState/EmptyStateShowcase.tsx#L5-L29
[x-diff]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/apps/storybook/stories/DiffViewer.stories.tsx#L75-L106
[u-stroke]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/inputs.html#L118-L132
[x-check]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/apps/storybook/stories/CircleCheckIndicator.stories.tsx#L59-L84
[u-odo]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L747-L798
[u-odo-repeat]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L815-L844
[u-tabs]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L884-L917
[u-radial]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/gestures.html#L640-L659
[u-hold]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L656-L720
[u-send]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L392-L418
[u-ring]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L424-L456
[u-ring-css]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L153-L162
[u-jelly]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/visual.html#L346-L392
[u-magnet]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/visual.html#L288-L341
[u-tide]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L954-L1022
[u-fold]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/originals.mjs#L5-L49
[u-snippet]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/snippets.mjs#L7-L32
[u-cord]: https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/color.html#L274-L314
[p-load]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/index.html#L7-L39
[p-copy]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/message-actions.js#L38-L83
[p-copy-btn]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/message-actions.js#L14-L26
[p-copy-user]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/runtime-conversation.js#L1010-L1031
[p-copy-live]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/runtime-conversation.js#L1073-L1095
[p-icons]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/icons.js#L17-L27
[p-sk-entry]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/skills/page.js#L565-L575
[p-sk-all]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/skills/external.js#L111-L125
[p-sk-selection]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/skills/external.js#L211-L250
[p-sk-finish]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/skills/external.js#L253-L274
[p-sk-style]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/skills/skills.css#L518-L519
[p-sk-select]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/skills/external.js#L89-L110
[p-model-all]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/provider-management/model-panes.js#L499-L518
[p-switch]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/primitives.js#L12-L47
[p-switch-css]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/primitives.css#L278-L329
[p-switch-owner]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/appearance.js#L197-L224
[p-timing]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/tokens.css#L269-L275
[p-btn-reduce]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/primitives.css#L245-L262
[p-download-owner]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/electron/app-update.cjs#L141-L155
[p-download-bytes]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/electron/app-update.cjs#L173-L192
[p-update-entry]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/update.js#L405-L422
[p-progress]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/app-update.js#L280-L302
[p-update-action]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/app-update.js#L231-L254
[p-button]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/primitives.css#L50-L103
[p-icon-action]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/projects.js#L160-L173
[p-radio]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/primitives.js#L53-L152
[p-scale]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/appearance.js#L130-L186
[p-search]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/session-search.js#L165-L204
[p-search-request]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/session-search.js#L232-L279
[p-ime]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/app.js#L1170-L1199
[p-model-row]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui3-model-picker.js#L609-L652
[p-model-empty]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui3-model-picker.js#L657-L676
[p-tip]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/tooltip.js#L86-L127
[p-tip-place]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/tooltip.js#L31-L51
[p-pop]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/popover.js#L42-L97
[p-pane]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/right-pane.js#L372-L409
[p-modal]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/modal.js#L99-L145
[p-modal-keys]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/modal.js#L466-L506
[p-toast]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/toast.js#L91-L120
[p-toast-pause]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/toast.js#L153-L166
[p-notice]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/notice.js#L71-L95
[p-skeleton]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/mcp-market.js#L1117-L1148
[p-skeleton-reduce]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/mcp.css#L1131-L1135
[p-file-states]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/files-tree.js#L111-L142
[p-file-search]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/files-tree.js#L279-L306
[p-expand]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/projects.js#L121-L157
[p-empty]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/mcp-market.js#L1142-L1179
[p-diff]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/git.js#L1063-L1088
[p-diff-call]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/session-changes-panel.js#L63-L75
[p-pdf-input]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/file-preview/pdf.js#L36-L58
[p-pdf-jump]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/file-preview/pdf.js#L180-L190
[p-file-tabs]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/files-tabs.js#L54-L102
[p-menu]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/ui/action-menu.js#L56-L99
[p-danger]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/system-settings.js#L113-L145
[p-send]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/composer.js#L132-L151
[p-upload]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/attachments.js#L98-L129
[p-drop]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/app.js#L1229-L1257
[p-file-drag]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/files-tabs.js#L87-L120
[p-project-actions]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/projects.js#L239-L280
[p-theme]: https://github.com/HYJ1817/pi-gui/blob/0af84faaa85648de5981df0dd6b2904c8f603f01/public/appearance.js#L67-L92
