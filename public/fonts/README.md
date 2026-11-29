# 本地界面字体

这些资源供应用界面使用；代码、Diff 与终端继续使用既有等宽字体。来源、版本、字节数、SHA256 和二进制检查结果见 [sources.json](sources.json)。只携带实际使用格式，不在运行时访问字体 CDN。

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

## 集成与验收边界

默认 Allo + MiSans 由 `tokens.css`、`fonts.js` 及首屏 `theme-init.js` 共用语义接入；用户明确选择「跟随系统」与新默认是不同选项。等宽内容、品牌 π、KaTeX、Office/PDF/PPTX 原稿、外部网页及隔离凭据窗口不纳入 UI 字体替换。

现有 SEA 与 App 打包路径分别递归收集/复制 `public/`，无需新增路由或依赖；这只是源码路径检查，不代替最终产物的字体字节、许可携带与实际渲染验收。本阶段未执行 after 全矩阵、产物重建或完整 canonical；完成情况以本轮验收记录为准。
