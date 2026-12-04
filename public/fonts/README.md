# 本地字体

这些资源供应用界面、代码、Diff 与终端使用。来源、版本、字节数、SHA256 和二进制检查结果见 [sources.json](sources.json)。只携带实际使用格式，不在运行时访问字体 CDN。

## Allo

- 官网：<https://allo.joshpuckett.me/>；源码：<https://github.com/joshpuckett/allo>。
- 官方发行 `v1.1.1`，对应 commit `b37d6d19b638fae82d8bc000571882af2fbf0d62`。字体内部 `name` 表为 `Version 1.101`，不将内部版本串误写成发行标签。
- `allo/AlloVariable.woff2` 是官方 ZIP `fonts/webfonts/AlloVariable.woff2` 的原始字节，未转换、裁剪、固化轴、改名或重建。
- 字体内部家族 `Allo Variable`，PostScript 名称 `AlloVariable-Regular`。完整字体包含 716 个 Unicode 映射、755 个字形。覆盖拉丁字母、越南语、数字和部分符号，不覆盖汉字及 CJK 全角标点；仍需 MiSans/系统 CJK 字体自然回退。

### 实际可变轴与 UI 配置

| 轴 | 最小值 | 默认值 | 最大值 |
| --- | ---: | ---: | ---: |
| `opsz` | 9 | 14 | 32 |
| `wght` | 100 | 400 | 900 |
| `ROND` | 0 | 50 | 100 |

Roundness 25 对应 `font-variation-settings: "ROND" 25`；正文 Light 300 对应 `font-weight: 300`；Optical Size Auto 对应 `font-optical-sizing: auto`。不要通过 `font-variation-settings` 固定 `wght` 或 `opsz`，否则会阻碍语义字重和字号自动变化。Friendly 文件固定圆度 50，不能实现圆度 25，因此没有携带。

```css
@font-face {
  font-family: "Allo";
  src: url("/fonts/allo/AlloVariable.woff2") format("woff2");
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
}
/* 由共享 UI Token/样式入口按角色应用，控件与小字不强制 Light。 */
/* font-weight: var(--font-weight-ui); font-optical-sizing: auto;
   font-variation-settings: "ROND" 25; */
```

用户提供的配置链接 <https://allo.joshpuckett.me/configure/15aiOaWEqwZpTZiHxDJXjC0e> 在 2026-11-29 的 Open Graph 文案为 “SemiBold, at roundness 50”，与明确要求的 300/25 不一致。本地携带完整变量字体，按明确要求使用真实轴，不把这个链接当作已固化的 300/25 文件。

### OpenType 功能

二进制 `GSUB`：`calt case ccmp clig cv01 cv02 cv03 cv04 cv05 dnom frac liga numr ss01 ss02 ss03 ss04 subs sups tnum zero`；`GPOS`：`kern mark mkmk`。

`tnum` 确实把十个 ASCII 数字替换为等宽数字字形；数值列使用 `font-variant-numeric: tabular-nums`，不为整个界面强制等宽。上游说明 `clig` 包含输入箭头连字、`calt` 含大写上下文标点；代码和终端不得继承本 UI 字体或其特性。

### 许可与分发

`allo/OFL.txt` 是同一官方 ZIP 内的未修改许可，版权保留 Josh Puckett 和 The Inter Project Authors。字体独立适用 **SIL Open Font License 1.1**，不是本项目的 MIT。允许随软件嵌入、再分发和商业使用；不得单独售卖字体；每份副本应保留版权及许可。该份版权声明后没有指定 Reserved Font Name；如日后修改字体，仍须重新核对 OFL 的修改/名称/宣传与同许可条件。

## MiSans

- 官网：<https://hyperos.mi.com/font/>；[正式下载页](https://hyperos.mi.com/font/zh/download)、[官方 FAQ](https://hyperos.mi.com/font/zh/faq)。
- 从官方 ZIP 原字节提取四个静态 WOFF2，共 **19,645,572 B**；未自行转换、subset 或修改字体。内部版本 `Version 4.009`，每个 face 有 29,571 个 Unicode 映射、29,758 个字形；这些内部元数据不等于已确认的发布日期。
- CSS Light / Regular / Medium / Semibold 对应角色 `300 / 400 / 500 / 600`；原文件内部 OS/2 weight class 为 `250 / 330 / 380 / 520`，仅做 CSS 角色映射，不改写字库。
- 四个 face 均支持 `tnum`。字体并不覆盖所有汉字，例如 `𠮷`（U+20BB7）、`𠀀`（U+20000）仍需系统 CJK 扩展 fallback。默认栈不会移除系统中文回退。
- 按实际文字和角色按需加载，不把约 20 MB 字库一次预载；Light 单文件 4,810,368 B，首屏缓存前可能先显示系统 fallback，`font-display: swap` 不阻塞文字。

MiSans 的版权、使用边界见 [独立许可说明](misans/LICENSE.md)，完整 [官方 PDF](misans/MiSans-License.pdf) 随应用保留。PDF 从官网单独取得，不是 ZIP 内置文件。MiSans 不适用项目通用 LICENSE，不得单独分发或再许可字体；软件「信息」页同时注明使用 MiSans，并提供本地完整许可入口。公开源码树/raw/fork 并未在协议中逐项列明，完整 App 源项目内嵌的定位及解释边界见上述说明；本项目不作法律担保。

## OpenMono 与 OpenMono Nerd

- 官网：<https://openmono.com/>；官方源码与发行：[anomalyco/openmono](https://github.com/anomalyco/openmono)、[v1.001](https://github.com/anomalyco/openmono/releases/tag/v1.001)。2026-12-04 从官网指向的官方发行中取得，发行日期为 2026-11-28，字体内部版本为 `Version 1.001; build 2026-11-27`。
- 标签 `v1.001` 的 tag object 为 `0dc828c9f1cde2bd10b76c9ae6783934820d5c0a`，解析后的 commit 为 `3eeaab3859c4bc7e4bb1a3502900fcdb6c6cffff`。两个下载 ZIP 的实测字节数和 SHA256 均与 GitHub 官方 release API 的 asset digest 一致。
- 使用 Normal 宽度的 `OpenMono` 作为代码家族，`OpenMono Nerd` 作为终端家族。默认 Regular 400；Bold 700 供现有语法/Diff 强调及 ANSI 粗体，Italic 400 供语法及 ANSI 斜体。没有额外携带 Bold Italic；同时要求粗斜体时允许浏览器合成。
- 以下六个 WOFF2 直接从官方 ZIP 提取，未转换、裁剪、重建、固化轴或重命名字库。没有从 OpenCode 的构建脚本重新生成字体，也没有携带 Kinky、其他宽度、其他字重或 TTF。

| 本地文件 | 字节数 | Unicode 映射 | 字形数 |
| --- | ---: | ---: | ---: |
| `openmono/OpenMono-Regular.woff2` | 213,268 | 3,527 | 5,378 |
| `openmono/OpenMono-Bold.woff2` | 212,632 | 3,527 | 5,378 |
| `openmono/OpenMono-Italic.woff2` | 238,552 | 3,527 | 5,383 |
| `openmono/nerd/OpenMonoNerd-Regular.woff2` | 1,265,688 | 14,429 | 16,317 |
| `openmono/nerd/OpenMonoNerd-Bold.woff2` | 1,264,320 | 14,429 | 16,317 |
| `openmono/nerd/OpenMonoNerd-Italic.woff2` | 1,295,204 | 14,429 | 16,322 |

字体总计 **4,489,664 B**：普通版 664,452 B，Nerd 版 3,825,212 B。本地完整 face 按实际字符、字重、样式加载，使用 `font-display: swap`，不全量预载。上游网站和 OpenCode app 的分片方案更小，但本轮保留当前正式发行的原始文件。

### 实测字宽与特性

直接在内存中检查 WOFF2，并与同 ZIP 的官方 TTF 交叉核对 `cmap`、横向度量、版本与字形数，六个 face 均一致；检查过程未输出转换后的字体。二者均为静态字体，`unitsPerEm = 1000`、Normal width class 5，Regular/Italic 内部 weight class 400，Bold 为 700。

普通 OpenMono 的每个 face 有 134 个零宽组合映射、3,052 个 600 单位单格映射和 341 个 1200 单位双格映射；例如 `→`、`…` 的 advance 为 1200。Nerd 版保留 134 个零宽组合映射，其余 14,295 个映射的 advance 全部为 600，没有双格映射。`A`、`λ`、`→`、`…`、`✓`、`⚠`、Powerline U+E0B0、目录图标 U+F07B 和 OpenCode 标记 U+10C0DE 在 Nerd 版均为 600。

官方普通版覆盖拉丁文（含越南文和 IPA）、希腊文、西里尔文、亚美尼亚文及部分符号；它不含 `✓`、`⚠` 和 Nerd Fonts 私用区图标。Nerd 版另含终端符号与 10,876 个 Nerd Fonts 图标。两者均不覆盖汉字 `中`（U+4E2D），保留系统 CJK 回退。

正式发行保留 `calt` 连字与 `cv01`–`cv04`、`zero`、`frac` 等特性。禁用连字可在代码/终端的样式所有者使用 `font-feature-settings: "calt" 0`，不修改字体文件；不能把 UI 的 Allo 可变轴设置强加到静态 OpenMono。

六个 face 的 typographic metrics 均为 ascender 965、descender -285、gap 0；`hhea` 则为 965、-220、65。OpenCode PR 为避免 macOS 从 `hhea` 得到不同背景/行高，设置 `ascent-override: 96.5%`、`descent-override: 28.5%`、`line-gap-override: 0%`。本地仍需按自己的真实终端行测量验收，不能把这些上游测量结果当成本项目实测。

### 许可与来源保留

[openmono/OFL.txt](openmono/OFL.txt) 是两个官方 ZIP 内完全相同的 4,464 B 原始文件，完整保留以下版权及 SIL Open Font License 1.1：

```text
Copyright (c) 2015-2026, Renzhi Li (aka. Belleve Invis, belleve@typeof.net)
Copyright (c) 2025, Ahmed Hatem (https://github.com/ahatem).
Copyright (c) 2026, Anomaly.
```

字体不适用项目通用 LICENSE。Nerd 图标还各自保留其许可；完整原始 [NERD-FONTS.md](openmono/nerd/NERD-FONTS.md) 和 [licenses/](openmono/nerd/licenses/) 中 16 份图标来源、版权、许可文本均从同一个官方 Nerd ZIP 提取，未改写。包括 MIT、CC BY 4.0、Apache 2.0、OFL 1.1、Bitstream Vera 和 Unlicense，具体以每个图标集的原始记录为准，不能将整份图标集合概括为仅 OFL。每份本地声明的字节数、SHA256 与 ZIP 路径均写入 `sources.json`。

### 与指定 OpenCode PR 的关系

[anomalyco/opencode PR #64797](https://github.com/anomalyco/opencode/pull/64797) 已合并；核对的 head 为 `6b1848d492b91d3c1d3f82af648b9dc9f2d7c4f6`，merge commit 为 `b15f4e9301676df78944d2db581bc7e454a62b9f`。[该 head 的 CSS](https://github.com/anomalyco/opencode/blob/6b1848d492b91d3c1d3f82af648b9dc9f2d7c4f6/packages/app/src/index.css) 将 OpenMono Nerd **1.000 app build** 统一以 `OpenMono` CSS 家族用于代码与终端。那个专门构建没有连字，所有非零字宽为单格；它不是本轮正式发行的普通 OpenMono 文件。

上游 Regular 承担 CSS 100–599，Bold 承担 600–900，另有 Italic；文本按 Latin/Cyrillic/rest 分片，三个样式共九片，Nerd 图标共享一片，总计十个 WOFF2，按 `unicode-range` 加载。规则顺序处理重音与图标范围重叠；打包器生成内容 hash URL，service worker 离线预缓存所有十片。这些分片来自其 app build 和上游自己的脚本，本轮没有复制脚本、分片或转换正式发行文件。

其设置默认只影响空值；已有用户字体名字仍排在 OpenMono 回退之前。终端 canvas 会监听 `document.fonts` 的 `loadingdone`，仅在自身字体家族完成加载时重绘所有行，以修正首次画面留下的 fallback 字形。这个生命周期约束同样值得本项目验收，但上游的 macOS mock server 证据不等于本项目 Windows/打包验收。

## 集成与验收边界

四种字体角色按[全局排版规范](../../docs/ui/design-system.md#排版)接入：UI 拉丁 Allo 与中文 MiSans 共用 `--font-sans` / `--ui-font-sans`；代码与技术内容使用 `--font-mono` / `--ui-font-mono`，默认 OpenMono Regular 400；终端独立使用 `--font-terminal` / `--ui-font-terminal`，默认 OpenMono Nerd Regular 400。两种等宽家族保留 Bold 700、Italic 400 和完整 CJK/平台 fallback。新增模块使用角色 Token，不另写字族栈。

界面、编程、终端三个外观选择和恢复默认操作由 `fonts.js` 分别持有存储与应用；历史 UI v1/v2 选择保留，旧 v2 空字符串仍是用户明确选择的“跟随系统”，不迁为 Allo，也不复制到代码或终端。阻塞首屏 `theme-init.js` 在 CSS 与首次绘制前按相同语义恢复三个 Token；读取失败按角色降级，保存失败保留原选项和样式，系统字体枚举失败不影响内置选项。

`terminal-xterm.js` 在打开或终端字体变化时等待 `document.fonts.load` 的 Regular/Bold 请求，再经公开 `options.fontFamily` 变更触发 xterm 字符重新测量，随后 `fit` / 全可见行 `refresh`；同栈重新加载也必须走测量路径。它保留终端实例、buffer 与输入/输出连接，拒绝过期加载结果，不以清空、reset 或重建终端刷新字体。终端关闭 `liga` / `calt` 与 CSS 连字，不加载 ligature joiner。

品牌 π、图标、KaTeX、Office/PDF/PPTX 原稿、外部网页及隔离凭据窗口保留各自字体边界；普通 UI 的 Allo 轴设置不应传入静态代码或终端字体。字库加载、fallback、ANSI 粗斜体、中文字格与切换后 buffer 保留须用真实渲染验证。

现有 SEA 与 App 打包路径分别递归收集/复制 `public/`，无需新增路由或依赖；源码路径检查不代替最终产物中的字体摘要、完整许可与实际渲染验收。本轮验证命令、实测结果、截图、产物重建和仍待验证的层级统一见 [OpenMono 验收记录](../../docs/ui/openmono-acceptance.md)，不从旧阶段记录继承完成结论。
