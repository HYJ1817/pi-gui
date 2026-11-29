# UI Moments 源码与授权审计

审计对象为 `guanmo-ai/ui-moments@a82d4693aa965034e676f0abf3bd4fcbdac8243c`。将精选与按需载入的 Other 注册表合并，并与实际源码入口核对，得到 **325 个唯一示例 ID**。54 个原创示例可直接读到 DOM、CSS 或脚本，271 个是基于第三方 React 库的展示或适配。同一组件族可以有多个示例，以下数字均按示例计。面向 Pi-GUI 的逐项取舍见[组件映射](component-mapping.md)。[审计快照](https://github.com/guanmo-ai/ui-moments/tree/a82d4693aa965034e676f0abf3bd4fcbdac8243c) · [中文版说明](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/README.zh-CN.md#L5-L32)

## 完整目录与源码位置

| 图鉴分类 | 原创控件 | 原创加载 | Fluent | Astryx | 合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tap 点按 | 20 | 0 | 28 | 43 | 91 |
| Drag 拖动 | 10 | 0 | 1 | 1 | 12 |
| Type 键入 | 3 | 0 | 3 | 9 | 15 |
| Color 色彩 | 3 | 0 | 2 | 0 | 5 |
| Loading 加载 | 0 | 18 | 2 | 1 | 21 |
| Other 其他 | 0 | 0 | 15 | 166 | 181 |
| 总计 | **36** | **18** | **51** | **220** | **325** |

首页 All 包含前五类 144 项。剩余 181 项在选择 Other、搜索或打开相应深链时按需载入。入口的 24 张预生成卡片、用途标签（如 navigation）、加载动效的形状筛选都不能充当全量索引。18 个原创加载示例实际分属 Geometry 6、Lines 4、Rings 3、Dots 2、Text 1、Icons 1、States 1。[分类与分组规则](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/catalog.mjs#L7-L77) · [精选合并和排序](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/catalog.mjs#L164-L204) · [Other 入口](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/other-catalog.mjs#L1-L5) · [动态注册与重试](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L75-L101)

| 源码组 | 条目及入口 |
| --- | --- |
| 原创基础控件，6 | `ink-switch`、`detent-dial`、`hold-confirm`、`odometer-stepper`、`leaf-tabs`、`tide-progress`。[基础页注册](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/works.js#L2-L73) |
| 原创表单与操作，各 6 | `stroke-checklist`、`pebble-rating`、`notch-slider`、`strength-meter`、`chip-input`、`plan-picker` 位于 inputs.html。actions.html 注册 `copy-morph`、`like-burst`、`paper-plane`、`download-ring`、`code-shake`、`bell-toggle`。[两组入口](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/works.js#L75-L92) |
| 原创图形 5、色彩 3 | visual.html 的 `magnet-grid`、`jelly-pad`、`merge-drops`、`ripple-pad`、`bloom-toggle` 与 color.html 的 `hue-orbit`、`pull-cord`、`flip-coin` 共用注册数组，page 决定源码位置。[页面分派](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/works.js#L94-L107) |
| 原创手势与物理，10 | `swipe-confirm`、`pull-refresh`、`elastic-string`、`domino-row`、`rocker-switch`、`scrub-wave`、`snap-grid`、`radial-menu`、`step-track`、`breath-orb`。此页含单击和键盘交互，故源码分组与上表 Drag 数量不同。[手势注册与 URL 生成](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/works.js#L109-L137) |
| 原创加载，18 | 两个基础定义与 16 个 motif 合并。每项由 key、形状、defaults、parts 与 CSS 描述。`originalMarkup` 生成样式与内部节点。[加载定义](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/originals.mjs#L3-L51) · [motif 示例](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/motifs.mjs#L1-L31) · [归一化与渲染](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/originals.mjs#L108-L129) |
| Fluent，51 | 控件 17、表单 10、导航 10、反馈 14，合计精选 36、其他 15。`catalogEntries` 给出 `fluent-<sample>`、`sourcePath`、`sourceEntry` 及 Microsoft 的具体包。前三个特例在 main.jsx，其余分布于 controls/forms/navigation/feedback.jsx。[精选索引](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/catalog.mjs#L7-L82) · [其他索引](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/other.mjs#L3-L31) · [入口分派](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/main.jsx#L135-L153) |
| Astryx 稳定版，165 | 3 个本站用 Core 写的日期范围、底部抽屉、命令面板，加 162 个 CLI 官方展示。前者源码在本站 demo.jsx，后者安装后才出现在 node_modules，应顺 `officialWork.sourceHref` 打开 Meta 固定提交的 TSX。合计精选 33、其他 132。[适配与模板寻址](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/catalog.mjs#L49-L115) · [精选模板](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/showcases.mjs#L1-L33) · [其他模板](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/other.mjs#L3-L136) |
| Astryx canary，55 | 26 个图表（精选 9、其他 17），29 个实验组件（精选 12、其他 17）。同一 Storybook 源文件可以注册多个 named export，须核对 story 与 sourceEntry 两项。原始 TSX 在 experimental/vendor/astryx，实验入口和构建适配另行存放。[精选 stories](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/stories.mjs#L1-L27) · [其他 stories](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/other.mjs#L138-L178) · [story 寻址](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/catalog.mjs#L118-L149) |

**从全目录缩到候选。** 用实际用例对照每组的 ID、type/family、分组页/命名导出，再按 Pi 的状态所有者筛选。纳入逐项矩阵的是原创控件 15/36、原创加载 1/18、Fluent 10/51、Astryx 稳定版 1/165、canary 3/55，共 30/325。其余 295 项不逐项下“不合格”结论：包括同机制不同皮肤/大小的展示（18 种 loader 已核对来源和组别）、没有对应业务的日期/日历与图表场景，以及已有 picker/list/表单等所有者的变体。进入矩阵需能指出具体使用面、可检查的行为差异或有意义的淘汰比较；例如进度与空态在 Other 里找到，不是按首页排序选 30 项。在线核验还包含若干用于辨别宿主与导出机制的例子，不另计为入选组件。

**源码入口复核。** 36/36 个原创控件的页面含对应 `section.sample` ID，51/51 个 Fluent、3/3 个 Astryx 适配及 55/55 个 canary 注册入口能在本地源码找到。另将 162 个稳定模板的 `sourceHref` 路径逐条与 [Meta 固定 git tree](https://github.com/meta/astryx/tree/0b48882df9c0bf8e49c8f7306737b6972c8dcd15/packages/cli/assets/templates/blocks/components) 比对，162/162 存在。路径存在不表示运行过 162 个展示。

从自己的目录运行以下只读检查，`UPSTREAM` 指向上述 SHA 的检出目录。它只解析注册数组，不执行下载的 JavaScript、不安装 npm 包；四组顺序与上表一致。

```sh
python -I - "$UPSTREAM" <<'PY'
import re, sys
from pathlib import Path
g = Path(sys.argv[1]) / 'gallery'
def text(*paths): return '\n'.join((g / p).read_text(encoding='utf-8') for p in paths)
def rows(s): return re.findall(r'''^\s*\[['"]([a-z0-9-]+)['"],\s*['"]''', s, re.M)
work = text('works.js')
groups = [
    re.findall(r"\bid: '([^']+)'", work) + rows(work),
    re.findall(r"\bkey: '([^']+)',\s*name:", text('loaders/originals.mjs', 'loaders/motifs.mjs')),
    ['fluent-' + k for k in rows(text('fluent-ui/catalog.mjs', 'fluent-ui/other.mjs'))],
    ['astryx-' + k for k in rows(text('astryx/catalog.mjs', 'astryx/showcases.mjs', 'astryx/experimental/stories.mjs', 'astryx/other.mjs'))],
]
print([len(group) for group in groups], len({k for group in groups for k in group}))
# [36, 18, 51, 220] 325
PY
```

## 卡片、详情与运行时

1. 原创详情从六张 HTML 页的 `section.sample#id`、页面样式和脚本初始化。卡片构建器按控件拆分 HTML、样式和事件代码，原生勾选清单无需事件块。首页使用 `ui-original-card`、Shadow DOM、共享样式和分批加载。卡片的脚本与整页脚本有适配差异。[构建拆分](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/tools/build-original-cards.mjs#L111-L168) · [卡片挂载](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/original-cards.mjs#L18-L66)
2. 第三方组件由各自 bundle 在 iframe 运行。Fluent 以 React state 驱动，通过 `FluentProvider` 选择主题、`MotionBehaviourProvider` 在暂停时传入 skip。Astryx 稳定版按 key 异步加载官方展示，以 Neutral Theme 和 i18n Provider 包裹。部分卡片采用专用紧凑预览，判断弹层焦点、选择和关闭行为须打开详情。[Fluent 宿主](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/main.jsx#L135-L193) · [Astryx 宿主](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/src/demo.jsx#L100-L160)
3. 首页详情路由为 `/#<id>`（基址含 `/ui-moments/`）。`fromHash` 将 ID 还原为注册对象。详情可直接打开原始 demo，原创使用 HTML 的 fragment，Fluent 用 `?sample=`，Astryx 的独立页面用 hash。嵌入协议检查消息来源、父窗口与同源，更新主题及播放状态。关闭详情会将 iframe 清空并尝试归还焦点。[路由](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L1123-L1165) · [详情清理](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L1045-L1067) · [嵌入协议](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/embed.js#L1-L31)
4. 主站为原生 ES modules，esbuild 负责产物，Playwright 用于发布与交互测试。Fluent 工程额外使用 React/React DOM 19.3.1、Fluent React 9.75.2、`@fluentui/react-motion` 9.16.5 和 Vite。Astryx 稳定版用同一 React 版本、Core/Theme/CLI 0.7.17、StyleX 0.19.2、Babel 和 esbuild。实验路径的 Charts/Lab/Vega 固定为 0.7.17-canary.g72f2d7c，同时保留正式 Core/Theme。四份 lockfile 中没有独立的 `motion` 或 `framer-motion` 包，原创动效使用浏览器 API。[主项目清单](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/package.json#L20-L38) · [Fluent 清单](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/package.json#L5-L17) · [Astryx 清单](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/package.json#L5-L22) · [实验依赖及 overrides](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/package.json#L5-L23)

## Copy Prompt、复制代码与下载

| 对象 | 实际输出 | 集成时需要保留的信息 |
| --- | --- | --- |
| 全部组件详情 | Copy Prompt 生成文本，包含演示、源文件或目录、入口、资源、上游署名及本地构建方式。优先使用 sourceHref，站内 blob 采用页面 meta 指定的 ref，缺省 main。 | 将来源固定到本次 SHA。提示词本身不能充当依赖或授权清单。[链接选择](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/prompt.mjs#L8-L27) · [组装文本](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/prompt.mjs#L56-L111) |
| 3 个 standalone 控件 | Ink Switch、Detent Dial、Jelly Cube 可以复制或下载专属离线 HTML。构建器抽取标记段和许可，按需内联共享脚本。另生成的 Magnet Grid preview 属于首页预览产物。 | 自带样式、布局及演示行为。选取机制时应回到原始片段。[专属构建名单](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/tools/build-standalone.mjs#L4-L17) · [抽取与内联](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/tools/build-standalone.mjs#L39-L61) · [预览产物](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/tools/build-standalone.mjs#L145-L151) |
| 其余 33 个原创控件 | Copy HTML 读取整张分组页，再以 hash 聚焦到例子。处理共享 interaction.css/mjs，存在 Geist 引用时会内联字体和相应 OFL。 | 复制整页会携带同页其他控件、全局样式和额外资源。应按 section、相应 CSS 与绑定块核查实际内容。[导出和署名](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L1069-L1119) |
| 18 个原创加载 | 编辑器按预览参数生成 HTML 或 JSX，可复制及下载。HTML 包含声明式 Shadow DOM、可访问状态及 CSS，JSX 是需要 React 项目的函数组件，二者都带原创许可。 | 读取 item.css 和 parts 即可定位动效，保留本地品牌颜色、尺寸和业务状态。[编辑器](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/editor.mjs#L23-L65) · [两种导出](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/snippets.mjs#L7-L65) |
| 271 个第三方示例 | 详情给出源码、依赖和归属，`/dist/` 或 multiFile 会隐藏 Copy HTML，专属下载仅在 standalone 标记存在时出现。 | Fluent 的 JSX 是 npm 组件的调用示例。Astryx 的官方模板还经过 StyleX、图标及资源处理，TSX 不能单独在 Pi-GUI 运行。[详情操作](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L924-L947) · [Astryx 编译](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/tools/build.mjs#L65-L95) |

## 在线交互核验：不是看缩略图

2026-11-29 核对了两层在线证据。**路由：**矩阵的 30/30 个深链均打开了名称相符的详情；29 个常规详情的「打开示例」指向预期 sample/hash，另 1 个进入 Paper Fold 编辑器。**行为：**在 1280×800 视口实际操作下列 7 个示例（含矩阵外的 Command Palette），不是在首页缩略卡上看效果。入口显示 `All 144 / Other 181`；部署页 meta 标记 `main`，未证明与固定提交逐字节相同。详情能打开不等于操作已测，更不等于 Pi-GUI 功能通过。

| 在线详情 | 操作与观测 | 取舍依据 |
| --- | --- | --- |
| [Ink Switch](https://guanmo-ai.github.io/ui-moments/#ink-switch) | 连续激活同一 `role=switch` 两次，`aria-checked` 当场 `false → true → false`；fill、splash、knob 是三个装饰子节点。 | [先改状态、取消旧动画，再检查是否允许播放](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L514-L538)。参考顺序，不引入水墨、弹簧或 WAAPI。 |
| [Copy Button](https://guanmo-ai.github.io/ui-moments/#copy-morph) | 在详情 iframe 内临时注入总是拒绝的 `writeText`，激活一次。没有写系统剪贴板，却观察到 `data-done` 和 `Link copied`，约 1.6 s 后复位。 | [回调吞错](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L334-L344)。只参考就地反馈；图库自己的 [Copy HTML 用 visit 身份过滤过期结果](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L1069-L1082)，比复制示例按钮本身更有借鉴价值。 |
| [Tri-state Checkbox](https://guanmo-ai.github.io/ui-moments/#fluent-checkbox) | 初始仅 Layout 选中，父框 `checked=false / indeterminate=true`。勾 Typography → 全选；点父框 → 全不选；再点 Layout → 回到半选。 | [JSX 派生 mixed](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L28-L42)，[微软 hook 设置 DOM 属性](https://github.com/microsoft/fluentui/blob/4846275a92419b2dd0440a432df755dcdcd427c3/packages/react-components/react-checkbox/library/src/components/Checkbox/useCheckbox.tsx#L152-L169)。Pi 的原生 input 已能表达，不需要 SVG 或新库。 |
| [Progress Bar](https://guanmo-ai.github.io/ui-moments/#fluent-progress) / [Circular Progress · Indeterminate](https://guanmo-ai.github.io/ui-moments/#astryx-lab-circular-progress-indeterminate) | 前者激活 Advance：`aria-valuenow` 从 `0` 到 `0.25`，文字到 25%；后者在 Other，详情显示 `Loading...`，`svg[role=progressbar]` 无 `aria-valuenow`。 | 一边是[手动演示步进](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L193-L201)，一边是 [isIndeterminate](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/apps/storybook/stories/CircularProgress.stories.tsx#L167-L172)。参考「未知不报数值」，不移植环形进度。 |
| [Command Palette](https://guanmo-ai.github.io/ui-moments/#astryx-command-palette) | 点击 Open，焦点进有名称的 combobox；listbox 有 3 个 option。选择 Find a component 后输出 `Selected: Find a component`，列表关闭。 | [详情是有状态组件，卡片是 inert 预览](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/src/demo.jsx#L44-L79)。三个静态命令不等价于业务 picker 的能力过滤、异步刷新与授权。 |
| [Paper Fold](https://guanmo-ai.github.io/ui-moments/#paper-fold) | 动效编辑器初始显示 86 px / 2.4 s；从 HTML + CSS 切到 React，下载动作从 `Download HTML` 变为 `Download JSX`。只切换格式，未下载或执行生成物。 | [两套生成器](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/snippets.mjs#L7-L65)不是同一交付物：HTML 在 shadow 内追加减动样式，JSX 只写 `item.css`，不能假定两者的隔离或降级一致。 |

## 交互成本与业务边界

| 路径 | 可观察的机制 | 对桌面端的约束 |
| --- | --- | --- |
| 原创表单、操作反馈 | Stroke Checklist 用原生 input 与 label，CSS 驱动勾选线。Copy Button 用 SVG stroke-dashoffset 和约 350 ms 变换，按钮点击脚本吞掉剪贴板异常后仍显示成功。网站自己的导出编辑器则区分复制成功和失败。[表单](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/inputs.html#L119-L134) · [复制视觉](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L127-L133) · [按钮回调](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L334-L348) · [编辑器复制](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/editor.mjs#L122-L136) | 可研究即时的图标状态切换。Pi-GUI 必须等真实写入成功才能显示对勾。切换会话、快速重复调用或组件销毁后，前一次结果和复位定时器须失效。 |
| 下载环与潮汐进度 | 下载按钮在 124 px 和 46 px 间变宽，rAF 按演示时间推进。潮汐进度用 Canvas 2D 每帧重画水面与标签，根据可见性、动效偏好启停。[宽度过渡](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L153-L162) · [模拟下载](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L424-L457) · [Canvas 与停启](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L963-L1020) | 变宽会影响相邻布局，每帧绘图占用主线程。文件操作只从实际进度事件和安装结果派生 UI，未知进度保持不定态，与动画完成解耦。 |
| 指针手势与弹簧 | `bindDrag` 在水平触屏拖动大于 7 px 后获取指针，按 pointerId 过滤，以 AbortController 清理一次手势的全局监听，处理 cancel、失焦及页面隐藏。弹簧最多 480 ms，以 rAF 和衰减项逐帧采样，重入时取消旧帧。永久 pointerdown 随节点存在，函数未返回组件级 dispose。[弹簧](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/interaction.mjs#L9-L43) · [指针生命周期](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/interaction.mjs#L50-L129) | 长会话中的动态节点应由本地 owner 回收监听、帧与指针捕获。拖放、侧栏宽度和键盘输入各有既有语义，独立页面可销毁 iframe 的假设无法照搬。 |
| 多实例播放 | 画廊通过 IntersectionObserver 区分接近视口与实际可见，暂停隐藏页、滚动中及被模态框遮挡的预览。调度器限制同时加载的 iframe 数为 5，空闲帧保留上限为 6。loader 在 shadowRoot 内读取动画统一 pause/play。[额度](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L49-L54) · [同步](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L274-L305) · [调度](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L466-L488) · [观察器](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L561-L577) · [loader 播放](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/loaders/preview.mjs#L3-L12) | 每行会话都挂载持续动画将绕开上游的预算。局部交互优先短时 transform/opacity，绘制、布局、监听回收和减少动效的实际成本在目标 Electron 中复测。 |

上游测试已经覆盖发布脚本预算、首页预渲染及手势恢复。4 个初始模块、102 KiB gzip 是上游站点的测试阈值，不能用来估算移植后的包体积或帧耗时。P0 无需构建上游或运行这些套件。[预算与断言](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/tools/performance.test.mjs#L7-L46) · [手势恢复用例](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/tools/gesture-recovery.test.mjs#L209-L249)

## 许可证与资产归属

| 来源 | 核对结果与再分发条件 |
| --- | --- |
| UI Moments 的原创源码、站点、集成示例 | copyright 2026 guanmo-ai，MIT。若复制全部或实质部分，随交付保留版权声明及完整许可。UI Moments 的 JSX 包装层与其导入的组件库分别记账。[项目许可](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/LICENSE#L1-L21) · [来源表](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/CREDITS.md#L3-L16) |
| Fluent UI React | Microsoft MIT，仓库同时保留发行包许可与上游许可。两份文件均另指明所引用字体、图标的使用条件。若复用实际资产，需要逐件核对条款。图鉴示例使用系统字体。[发行包条款](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/vendor/LICENSE#L1-L15) · [上游条款](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/vendor/UPSTREAM-LICENSE#L1-L22) · [微软资产条款入口](https://aka.ms/fluentui-assets-license) |
| Meta Astryx、StyleX | 稳定与 canary 分别有保留版权的 MIT 文件，StyleX 有单独的 Meta MIT。官方模板和 Storybook 原文须保留其来源，官方名称仅用于归属。[稳定版许可](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/vendor/astryx/LICENSE#L1-L21) · [canary 许可](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/LICENSE#L1-L21) · [StyleX 许可](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/vendor/stylex/LICENSE#L1-L21) |
| 图标、数据和图表依赖 | 稳定工程锁文件列 Heroicons MIT、Lucide ISC，实验工程的 d3-scale 为 ISC，Vega 为 BSD-3-Clause。是否随某个示例分发取决于构建实际纳入的模块。[Heroicons](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/package-lock.json#L1430-L1438) · [Lucide](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/package-lock.json#L2866-L2875) · [d3-scale](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/package-lock.json#L397-L409) · [Vega](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/package-lock.json#L694-L704) |
| 字体及站点文字 | Geist 与 Geist Mono 拉丁字体来自 Vercel，均有独立 OFL 1.1。行为准则文本列 CC BY 4.0。两者都不构成第四个组件库。Pi-GUI 沿用 Allo + MiSans 和本地图标资产。[字体注册](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/site.css#L3-L4) · [Geist](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/fonts/OFL-Geist.txt#L1-L13) · [Geist Mono](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/fonts/OFL-GeistMono.txt#L1-L13) · [文字归属](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/CREDITS.md#L5-L10) |

Fluent 的 Vite 配置输出 `THIRD_PARTY_LICENSES.md`。Astryx 两个构建各自按 esbuild metafile 中实际贡献字节的包读取 license/notice/copying，缺许可且无回退时构建报错，最终各输出 `THIRD_PARTY_LICENSES.txt`。未来如确有摘录，应按实际带入的代码和资产保存相应许可。仅独立实现状态语义的方案可保留出处作设计依据。[Fluent 构建配置](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/vite.config.mjs#L1-L10) · [Astryx 归集与写入](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/tools/write-bundle.mjs#L4-L40)
