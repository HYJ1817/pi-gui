# 全局字体：永久代表图索引

记录日：2026-11-29。仅保留 **6 张原字节 PNG**：两对同条件浏览器 before / after，以及两张独立正式包窗口图。详细命令、失败、覆盖与未验证项见[验收报告](../global-typography-acceptance.md)；本索引不代表全局状态、所有平台或完整 canonical 已验收。

## 源码与产物身份

| 标识 | 完整源码 SHA | 证据范围 |
| --- | --- | --- |
| B · 原 before | `5b4f38b0010bbf37670539cce2bc9b653ed698de` | 既有离线 fixture 的 Classic / Appearance；原证据只读保留，未重跑或覆盖 |
| A · 最终 after | `b5eade3bf558751f5017dbcfdd56df6f5b938d50` | 独立 Chromium 修后矩阵中的对应同页截图 |
| P · 正式构建 | `5cca2f166bf7e4c7afe67742cd9d21c393039f73` | 独立 worktree 离线 `npm run build:app -- --rebuild` 生成 App / SEA；终端与 About 来自真实 App 窗口 |

B 到合入的 main `82fda2a86403ee58a04a9c0811c83962dde2c08d` 的差异由独立报告核对为 Artifact 模块、相关测试和验收文档，无 Typography。P 与 A 的 `public server electron scripts package.json package-lock.json` diff 为 0；A 的 public tree 为 `283d02c836b52659c6cd9204e2acac042b4bba48`。P 不改写成 A 构建，已重建产物不表示替换用户安装。

## 两对合法 before / after

两对各自使用相同离线业务 fixture、入口、视口、主题、**DPR 1** 与 **100% 应用 font-scale / 无额外 CSS zoom**；TEMP 根名随独立运行变化，不是用户真实项目。最终 after 浏览器为 Chrome `158.0.8127.88`。这两页的旧图可作局部排版对照，不追认旧报告的 secondary owner 证明。

| 场景 | before（B） | after（A） | CSS 视口 / PNG 像素 | 主题 / DPR |
| --- | --- | --- | --- | --- |
| Classic，中英文正文、表格、等宽代码、Composer 同屏 | [before](before-chromium-1320-dark-100-classic.png) | [after](after-chromium-1320-dark-100-classic.png) | **1320×820 / 1320×820** | dark / **1** |
| Appearance，默认字体与字号选项的窄窗布局 | [before](before-chromium-700-light-100-appearance.png) | [after](after-chromium-700-light-100-appearance.png) | **700×600 / 700×600** | light / **1** |

原始根分别为本机 TEMP `pi-gui-typography-lEF2cd`、`pi-gui-typography-eVwbJ0`。新增正常供应商 / Markdown 专项没有同 fixture 的旧 before，不与本表或旧供应商错误态伪配对；完整矩阵、日志及新增图留 TEMP。

## 两张正式包窗口补充图

来源 P；Electron **44.4.3**，**1320×820 CSS px / DPR 1.5 / 1980×1230 PNG / dark**，真实 Windows 系统 150%，不是浏览器 CSS zoom。使用生产原字节 main / preload / backend / public，加 TEMP manifest 观察 bootstrap / loopback guard；正常 sandbox，无 `--no-sandbox` 或外部调试端口，不是零观察原 manifest 资格。

- [真实终端等宽输出](packaged-terminal-monospace.png)：可见 `.term-host .xterm-rows` 实测 CascadiaCodeRoman 49 glyph、12.5px；图中路径只属于 TEMP 合成 fixture，不含真实项目内容或 auth。
- [About 许可入口](packaged-about-MiSans-license.png)：滚动后实际可见“使用 MiSans 字体”与完整本地 PDF 链接；不据此声称已下载或审阅 PDF 原稿。

两张独立补充图不与不同 fixture、DPR 的浏览器 before 作前后对照。原始根为本机 TEMP `pi-gui-typography-desktop-BsyPP7/packaged-VWoRsw`。

## 原字节清单（SHA256）

所有 PNG 均经实际查看、复制后与 TEMP 原文件逐字节对照，无裁剪、重绘或压缩替换；合计 **544,701 B**。

| 文件 | 身份 | 字节数 | SHA256 |
| --- | --- | ---: | --- |
| `before-chromium-1320-dark-100-classic.png` | B | 68,832 | `c6932010bd87a96e3e8ac31d8b952e7e54e52c5aaa34a329a4e78046b69ef252` |
| `after-chromium-1320-dark-100-classic.png` | A | 89,357 | `aaf42afa9e75ce99fcfc886bd5ff1507e3d3b88e0c0771dd8071ad0f3a189785` |
| `before-chromium-700-light-100-appearance.png` | B | 43,418 | `e56d9ff5c7484aba4ab2b318416fa7e15acb7346cdf55cadc77ccf468e927191` |
| `after-chromium-700-light-100-appearance.png` | A | 50,083 | `4ce156e90638c739b3a43fc41cb6e157e00b912fa0aaa43e56aa4da7032234df` |
| `packaged-terminal-monospace.png` | P | 99,156 | `9662c47e6d696312b8bf846e91d878cf59664109935ecd7830f1bb5573b806cc` |
| `packaged-about-MiSans-license.png` | P | 193,855 | `7f93679c65f34ecdcb3c64c3a3ae6c7d8451d98af9d3b45c213015913dd81ccb` |

未验证的 Windows 系统 100% / 125%、零观察原 manifest、installer / update、完整 canonical / 当前 PR CI 与用户验收，均以验收报告为准；图片存在不提供合并或发布授权。
