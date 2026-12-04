# OpenMono 全局字体接入与验收

本记录对应 `feat/openmono-typography`，基于远端 main `b7b58b8a3a1228e17c0a99ed5d8298da92826e6c`。该基线 CI [47313257724](https://github.com/HYJ1817/pi-gui/actions/runs/47313257724) 为 push、attempt 1，完整成功。当前功能的定向验证与完整 CI 分开记录。

## 源码映射与实施边界

| 责任 | 既有入口与本次处理 |
| --- | --- |
| 字体资源与默认 Token | `public/fonts/`、`sources.json`、`tokens.css`；保留 Allo / MiSans 字节与配置，新增六份官方 WOFF2 |
| 偏好及首屏 | `fonts.js`、阻塞 `theme-init.js`；保留 UI v1/v2，代码与终端各加独立 key，在样式表前恢复 |
| 外观 | `appearance.js`、`ui/font-picker.js`；复用原卡片、行和搜索字体选择器，新增编程 / 终端两行及各自重置 |
| Markdown | `markdown.js`、`styles.css` 的 `.msg-body code` / `pre.code`；沿用 `--mono` 到 `--ui-font-mono` 的别名 |
| 源码预览 | `file-preview/text.js`、`file-preview/preview.css`；沿用 `--font-mono`，不改预览内容或定位 |
| Diff / Changes | `diff.js`、`changes.js`、`session-changes-panel.js`、`styles.css`、`ui4-pane.css`；既有等宽 Token 统一指向代码默认 |
| 命令与日志 | `logs.js`、`ui5-logs.css`、`process.css`、执行视图样式；复用等宽 Token，补齐 Planner 两处硬编码 |
| 终端 | `terminal-xterm.js`、`ui4-pane.css`；独立终端 Token，等待字体加载后触发 xterm 公开测量流程 |
| 许可 | `about.js` 增加本地 OFL 入口；完整许可与 Nerd 来源随资源分发 |

现有两套等宽 Token 的默认值不同，本次在共享所有者统一；终端使用独立字体偏好，未复制 UI 设置。没有新增依赖或字体转换，也没有改终端进程、多会话、思考动画、颜色或整体几何。外部网页、PDF、Office、KaTeX、品牌和隔离凭据窗口保持原字体所有权。

## 资源与上游对照

资源来自 [OpenMono 官网](https://openmono.com/) 指向的 [anomalyco/openmono v1.001 正式发行](https://github.com/anomalyco/openmono/releases/tag/v1.001)。固定源码 commit 为 `3eeaab3859c4bc7e4bb1a3502900fcdb6c6cffff`。仅带普通版 / Nerd 版各自 Regular、Bold、Italic 六份原始 WOFF2，总计 **4,489,664 B（约 4.28 MiB）**；含 OFL、Nerd 说明及 16 份图标许可，24 个新增文件共 **4,580,659 B（约 4.37 MiB）**。

官方 ZIP release digest、每个 face 的固定 raw URL、版本、版权、字节与 SHA256 均见 `public/fonts/sources.json`。准备阶段 89/89 字节与 ZIP 对照、6/6 WOFF2 与官方 TTF 元数据对照、6/6 固定 commit raw 字节对照通过；应用回归另校验实际携带的字体和许可摘要。

[OpenCode PR #64797](https://github.com/anomalyco/opencode/pull/64797) 的历史 app build 为 Nerd 1.000、无连字、全单格并分片；本项目采用新正式发行原字节，保留普通版与 Nerd 两种职责。沿用其保留已有偏好、等待真实字体加载再重绘的原则，具体字体字节与 xterm 更新机制按本仓库实现，详见资源 README。

## 验证结果

| 验证 | 结果 |
| --- | --- |
| `npm run test:typography` | 资源与 Token 41/41、独立偏好 8/8、外观交互 10/10、终端生命周期 16/16、两个视觉驱动自检 11/11 和 17/17 |
| `node tests/font-picker.cjs`、`node tests/about-info.cjs` | 57/57、45/45 |
| `node tests/openmono-visual.cjs --electron` | 读取源码资源，342/342、32 张 PNG |
| 同上，加 `--public-root "dist-app/Pi GUI-win32-x64/resources/app/public"` | 读取实际打包资源，342/342、32 张 PNG |
| `node tests/openmono-visual.cjs --chromium --font-failure-probe` | 阻断两套 OpenMono 资源后 5/5。代码及终端英文实际回退到 Cascadia Code，`iiii` 与 `WWWW` 等宽，终端光标误差约 0.05 CSS px |
| `npm run fixtures`、`npm run build:app -- --rebuild` | 构建成功，Electron 应用目录约 374.8 MB。包内 24/24 个新增字体与许可证、10/10 个变更的前端文件及清单与源码 SHA256 一致 |
| `node tests/app-check.cjs` | 打包后端 27/27，包含在隔离目录启动真正的 Windows PTY 及清理子进程 |

渲染使用 Windows 上正常沙箱的 Electron 44.4.3。矩阵覆盖 1320 / 700 CSS px、深色 / 浅色及 100% / 150% 渲染缩放。两种比例各启动独立进程，用 `--force-device-scale-factor` 验证实测 DPR，系统显示设置未作调整。每种比例对 72 项字形采样执行 Chromium 的 `CSS.getPlatformFontsForNode`，英文正文命中 Allo Variable，中文命中 MiSans，行内代码、代码块、源码预览、Diff/Changes 内容和技术日志命中 OpenMono，终端文本与抽样 Nerd/Powerline 图标命中 OpenMono Nerd。终端真粗体和斜体、中文占两列、光标、可见与隐藏实例、切换后的输出和选区均有断言。打包资源矩阵的混排光标最大误差小于 0.03 CSS px。两个比例均在关闭 Electron 后用同一隔离 profile 启动新进程，确认三类字体偏好恢复。

隐藏终端在有实际几何尺寸时才执行 fit。可见终端在 xterm 同步滚动容器后恢复滚动位置。动态换行若使原坐标对应的文本发生变化，旧选区会清除，避免高亮错误文本。资源阻断回归和滚动位置回归都在原实现上观察到了失败，再用相同判据验证修复。

本地完整 `npm test` 的早先运行在第 184 个叶命令 `tests/session-ux-phase4d.cjs` 停止。前 183 个成功，余下 230 个未到达。第 13 项会话搜索未在 5 秒内定位，单文件复测同样为 13/14，归因尚未确认。另有 `tests/files-terminal-ui.cjs` 在字体改动前后都出现 Files 首次预览超时，两次此前的 75 项终端检查均通过。按用户要求停止后续全量测试，仅推送功能分支。当前分支未取得完整 CI 证明。

独立的 `node tests/terminal-electron-check.cjs` 成功启动了打包应用及真实 PowerShell ConPTY，但未完成界面验收，退出码为 1。工具仍等待 `#btnTerminal` 并点击 `[data-tool="btnTerminal"]`。基线应用已经改用 `#btnWorkPanel` 和工具 ID `terminal`，因此这次未挂载 xterm，也无法用该工具后续的屏幕断言作为验收结果。

## 代表截图

截图来自打包资源渲染矩阵的生产组件和合成内容。完整矩阵和结构化检查由上述命令生成。

| 外观 · 深色 100% | 代码与源码 · 浅色 100% |
| --- | --- |
| [![外观字体设置](openmono-evidence/settings.png)](openmono-evidence/settings.png) | [![混排、行内代码、代码块与源码预览](openmono-evidence/code.png)](openmono-evidence/code.png) |
| **Diff 与 Changes · 浅色 150%** | **终端 · 深色 150%** |
| [![Diff 与 Changes](openmono-evidence/diff.png)](openmono-evidence/diff.png) | [![终端混排和 Nerd 图标](openmono-evidence/terminal.png)](openmono-evidence/terminal.png) |

## 修改文件与验证边界

- 前端：`public/about.js`、`appearance.js`、`fonts.js`、`styles.css`、`terminal-xterm.js`、`theme-init.js`、`tokens.css`、`ui/font-picker.js`、`ui4-pane.css`。
- 字体：`.gitattributes`、`public/fonts/README.md`、`sources.json`、`openmono/` 下 6 份字体和 18 份许可及声明文件。Git 保留官方原始字节，逐件文件见 [sources.json](../../public/fonts/sources.json)。
- 测试：`package.json`、`tests/font-picker.cjs`、`typography.cjs`、`openmono.cjs`、`openmono-appearance.cjs`、`terminal-fonts.cjs`、`openmono-visual.cjs`。
- 文档与证据：`docs/ui/design-system.md`、本记录及 `openmono-evidence/` 四张截图。

实际字形验收使用独立窗口、合成输入和生产前端模块。Changes 的部分样例复用生产样式与 Diff 渲染器。安装后使用真实用户主题和项目的测试、Windows 系统显示设置及多屏切换、macOS 和 Linux 的实际渲染均尚未验证。打包时显示的 PDF.js Liberation 字体来源告警有独立的既有记录，见 [PDF 字体许可核查](../pdf-font-license-verification.md)。
