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
/* 由共享 UI Token/样式入口应用；本资源提交不改变现有 UI。 */
/* font-weight: 300; font-optical-sizing: auto;
   font-variation-settings: "ROND" 25; */
```

用户提供的配置链接 <https://allo.joshpuckett.me/configure/15aiOaWEqwZpTZiHxDJXjC0e> 在 2026-11-29 的 Open Graph 文案为 “SemiBold, at roundness 50”，与明确要求的 300/25 不一致。本地携带完整变量字体，按明确要求使用真实轴，不把这个链接当作已固化的 300/25 文件。

### OpenType 功能

二进制 `GSUB`：`calt case ccmp clig cv01 cv02 cv03 cv04 cv05 dnom frac liga numr ss01 ss02 ss03 ss04 subs sups tnum zero`；`GPOS`：`kern mark mkmk`。

`tnum` 确实把十个 ASCII 数字替换为等宽数字字形；数值列使用 `font-variant-numeric: tabular-nums`，不为整个界面强制等宽。上游说明 `clig` 包含输入箭头连字、`calt` 含大写上下文标点；代码和终端不得继承本 UI 字体或其特性。

### 许可与分发

`allo/OFL.txt` 是同一官方 ZIP 内的未修改许可，版权保留 Josh Puckett 和 The Inter Project Authors。字体独立适用 **SIL Open Font License 1.1**，不是本项目的 MIT。允许随软件嵌入、再分发和商业使用；不得单独售卖字体；每份副本应保留版权及许可。该份版权声明后没有指定 Reserved Font Name；如日后修改字体，仍须重新核对 OFL 的修改/名称/宣传与同许可条件。

现有 SEA 与 App 打包路径分别递归收集/复制 `public/`，所以字体与本目录许可能够一起携带；这只是源码路径检查，不代替最终产物的字节及许可验收。新增资源尚未被现有页面引用；共享 Token 接入、真实渲染、完整 canonical 和产物重建由集成任务完成。
