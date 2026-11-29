# 全局字体接入：本地阶段检查点

记录日：2026-11-29。**本阶段只交付代码、定向回归、规范和本地提交；不等于全局覆盖完成或 UI 验收通过。** 下方先保留最初检查点，首轮独立审查后的三项最小修复另节记录；修后真实渲染、桌面/DPI、构建、独立增量复核及完整 canonical 仍待接续。规范只维护在[全局 UI/UX 设计规范](design-system.md#排版)，本文仅记录实现与证据。

## 身份与勘察结论

- 分支：`feat/global-typography`，沿既有 worktree 接续，未另建 worktree、stash 或丢弃未提交工作。
- before HEAD：`5b4f38b0010bbf37670539cce2bc9b653ed698de`。
- Allo 资源：`10890daade2d9a258c1e3bb72f1361a08b199a1c`；MiSans 资源：`eb1d5026596643a4edcbd2db51183b0701457638`。
- 产品行为：`3a1219210e4e4df8c29e12a304f1fbc216b2992d`；回归/驱动：`c1e604378caef5963d5b572d41eff16245a7e90b`。
- 最终本阶段 after HEAD 定义为**首次包含本报告的交付提交**：`git log --diff-filter=A --format=%H -- docs/ui/global-typography-acceptance.md`。该提交只有文档；下述实际运行覆盖上述产品/回归文件树，不是该提交的新 CI。
- 安全代码/回归检查点后再次 `git fetch origin --tags`，核验新基线 `origin/main = 82fda2a86403ee58a04a9c0811c83962dde2c08d`。`gh run view 46230127736` 实测为 CI、push、attempt 1、同一 head SHA、completed/success；计划、Electron build、security/faults/core/ui/native 五组及 gate **8/8 jobs success**：[main CI](https://github.com/HYJ1817/pi-gui/actions/runs/46230127736)。这是成功 main 基线，不覆盖本 Typography 提交。本阶段未同步/合并 main；最终 PR 前由接续阶段同步此基线并重新核对有效证明。
- 早先交接的 main CI `46218280511` push attempt 1 faults/gate 失败仅保留为历史，**不再是最终 main CI 结论**；没有为此修 Artifact 或重触发失败运行。仍保留原 before 身份，未混入 Artifact 修复或对方未完 surface/glass 分支。

既有抽象足够：`fonts.js` 持有偏好，`theme-init.js` 阻塞恢复，外观页与搜索/窗口化 picker 已有保存/拒绝流程；`tokens.css`、公共原语和页面样式各有 owner。既有静态路由支持 WOFF2，SEA/App 已递归携带 `public/`，无需新路由、依赖或认证权限。

与机械套角色表的偏离：保留既有设置页 30px 和欢迎页 28px 标题，只收敛字重与自然字距；密集列表/工作行/弹层/侧栏及弱化小字保护为 400。代码/虚拟文本预览保留原等宽栈和行测量，不改终端 JS。未另建平行 `--sans` 别名，修正原消费者直接使用既有 `--font-sans`。

## 修改文件与行为

| 文件 | 用途 |
| --- | --- |
| `public/fonts/allo/{AlloVariable.woff2,OFL.txt}` | 官方完整变量字体与原 OFL |
| `public/fonts/misans/{MiSans-Light,MiSans-Regular,MiSans-Medium,MiSans-Semibold}.woff2`、`MiSans-License.pdf`、`LICENSE.md` | 官方原字节静态字库、完整官方协议、独立版权与使用边界 |
| `public/fonts/{sources.json,README.md}` | 来源、版本、字节数、SHA256、轴与许可说明 |
| `public/tokens.css` | 5 个本地 face、单 sans 栈/兼容别名、角色字重及必要行高 |
| `public/{fonts.js,theme-init.js,appearance.js}`、`public/ui/font-picker.js` | 新默认与明确系统选项分离；v1/v2 兼容、完整栈重置、首屏一致、失败回滚、短预览 |
| `public/{styles,app-shell,runtime-conversation,agent-execution,ui3-composer,ui4-pane,ui4-feedback}.css`、`public/ui/primitives.css`、`public/file-preview/preview.css` | 在原 owner 调整字体/必要行高；普通正文 Light，控件/小字 Regular |
| `public/about.js` | 既有信息页注明“使用 MiSans 字体”，提供本地完整许可 PDF 下载，不新增设置页 |
| `tests/{font-picker,about-info,typography,typography-visual}.cjs`、`package.json` | 偏好/声明/资源回归，显式视觉专项入口，无 GUI 的默认契约加入 canonical 唯一链 |
| `docs/ui/design-system.md`、`docs/README.md`、本文 | 唯一规范更新、导航及精简交接 |

精确清单：`git diff --name-status 5b4f38b0010bbf37670539cce2bc9b653ed698de <after HEAD>`。

- 无记录使用 Allo + MiSans；历史空 v2 仍表示旧系统字体，v2 优先于遗留 v1；非空旧栈不强制替换。恢复默认保存完整栈，单次 v2 写入失败不改变旧键；遗留键清理失败不让 v1 复活。首屏还隔离字号读取失败，并对白名单旧 token 判定，避免 `constructor` / `toString` 原型成员被当成字体。
- 仅字体及必要行高变化；CSSOM 对照 10 个修改样式表得到 104 个排版声明差异、0 个非排版属性差异（新 face 单列），人工 diff 未见颜色/总体几何/动画修改。此项不证明字体排版没有引起实际裁切。
- `.github/`、`server/`、`electron/`、Artifact 存储/身份查询与相关测试、`public/thinking-dots.css/js` 未改。未扩 CSP/preload/认证协议；隔离凭据窗口保留系统字体。品牌 π、图标、KaTeX、原稿及外部网页不替换。
- 不新增依赖、不在运行时请求字体 CDN；测试不下载、不调用真 Pi/模型、不复制 auth。写盘 fixture/截图/profile/userData/upload 均约束在 TEMP，偏好用内存/jsdom。没有对真实项目/会话文件作测试写入。

## 实测（作者定向，不是完整 canonical）

环境：Windows 11 10.0.26200，Node `v24.22.1`，已有本地依赖。以下成功运行均 exit 0；各套件原样报告 checks，不能把“检查组”混加成断言总数。没有以 skip 充当通过。

| 命令 | 实际结果 | 证据层/边界 |
| --- | --- | --- |
| `node tests/font-picker.cjs` | **57/57**（原 49，新增 8，未删除检查） | 偏好、17 行首屏/模块矩阵、历史/重置、拒绝保存、失败/不可用枚举、键盘/IME/生命周期；最终在 `c1e60437` 再跑通过 |
| `node tests/about-info.cjs` | **42/42**（原 41，新增声明/本地许可入口检查） | 真实模块图 + 内存后端，未实际下载 PDF |
| `npm run test:typography` | **13/13** 资源/契约 + **4/4** 驱动自检 | 7 个二进制/许可摘要、face/Token/CSS 解析、TEMP 边界；无浏览器/截图 |
| `node tests/theme.cjs` | **47/47** | 主题恢复与 IPC fixture，不证明布局 |
| `node tests/primitives.cjs` | **9 个成功检查组** | 输出未给底层 assert 总数，不捏造 N/N |
| `node tests/settings-acceptance.cjs` | **19/19** | 设置与原 30px 标题契约 |
| `node tests/esm-bundle-check.cjs` | **7/7**，skip 0 | 测试打包器契约 |
| `node tests/ui3-composer.cjs` | **34/34**，failed 0、skip 0 | 输入/附件/高度行为 fixture |
| `node tests/agent-execution-ui.cjs` | **228/228**，failed 0、skip 0 | 工作行、时间线与既有视觉静态契约 |
| `node tests/runtime-conversation.cjs` | **119/119** | Runtime owner/消息/草稿/历史 fixture |
| `node tests/ui4-feedback.cjs` | **27/27**，failed 0、skip 0 | 通知/状态行为，非像素验收 |
| `node tests/file-preview-panel.cjs` | **70 个检查通过** | 文件工作面板/阅读状态 fixture |
| `node tests/thinking-dots.cjs` | **90/90** | 原动画结构与时序保持 |
| `node tests/home-mascot.cjs` | **23/23** | 原欢迎吉祥物与 reduced-motion 保持 |

另在 `c1e604378caef5963d5b572d41eff16245a7e90b` 对比 before：修改的 **9 个 JS/CJS 全部 `node --check` 通过**，**10 个 CSS 解析通过**。生产 `app.js` 完整 ESM 图经既有 `tests/esm-bundle.cjs` bundle 并由 `new Function` 解析：**3,681,111 B**，SHA256 `850df2ccd2925b12af56d442401e3baf44bcf11e9aab8008f90439fc5989b08f`。这是模块静态检查，不是 TypeScript typecheck 或 exe/App 构建；本项目无 typecheck 脚本。`git diff --check` 无输出。规范、导航与本文 **227/227 个相对文件链接可解析**（未声称检查全部锚点）。

首次失败历史：新增“枚举失败仍能选择系统”用整行 `textContent` 匹配，实际含既有“内置”徽标，首跑在第 36 项后失败；改用 `.settings-font-option-label` 后全 57 项通过，随后首屏白名单补查后在已提交树再次通过。未删检查、未调整产品菜单绕过失败。无取消/中断的本轮测试。

## 资源完整性与许可

原字体总计 **20,384,064 B**（Allo 738,492 B + MiSans 四 face 19,645,572 B）；加官方 OFL/PDF 后 7 个二进制/许可文件共 **20,468,032 B**，不含 JSON/Markdown。**这不是 exe/安装包增量或下载大小**，实际构建尚未运行。逐文件 bytes/SHA256 在 [sources.json](../../public/fonts/sources.json)，上述 13 项资源套件已逐字节摘要验证。

- Allo：官方 1.1.1、内部 Version 1.101，真实 `wght` / `opsz` / `ROND`，UI 配置 300/auto/25，OFL 独立保留。
- MiSans：内部 Version 4.009；四个官方静态 WOFF2 未转换/subset/改名，CSS 角色 300/400/500/600 不是篡改原 OS/2 权重。完整 PDF **79,535 B**，SHA256 `4a93a27cd2bd81b3b5ecfd0a853144a876fa26938a93a68443c67d74172fcb86`，来自官网单独下载，不在原 ZIP 内。
- 使用完整 App/源项目内嵌定位，软件声明、完整协议与版权随资源携带，排除项目通用 LICENSE 再许可；不提供独立字体包。协议 App 例外与 FAQ 支持嵌入，但没有逐项点名公开源代码树/raw/fork，属于适用解释，不作法律担保；该剩余边界不可在后续公开交付中省略。
- MiSans 不是全部汉字覆盖；`𠮷` 等扩展字仍依赖系统 fallback。约 20 MB 原 WOFF2 按需加载，不全量预载；初次加载的延迟/回退闪动、缓存和实际字体命中仍待测。

## before 证据、接续步骤与未验证项

既有 before 原始证据不重跑、不改写：TEMP `C:\Users\21022\AppData\Local\Temp\pi-gui-typography-lEF2cd` 的 `report.json` 绑定上述完整 before SHA，原始统计 **96 checks / 77 PNG、exit 0**；例如 `before-chromium-1320-dark-100-classic.png`、`before-chromium-700-light-100-appearance.png`。**这只是旧驱动原始输出，不是 96 项有效覆盖通过。** 首轮独立审查确认旧驱动的 secondary owner 检查无条件记通过，Web harness 实际无可用 Browser owner，4 个标为 `browser` 的宽/窄深/浅截图并未打开 Browser，均不计 Browser 有效 coverage；原 16 条 secondary owner 检查也不能用作已打开对应 surface 的证明。Classic、外观等已确认同页的 before 截图仍可与相同入口/数据/尺寸的 after 作排版对照；Files/Changes/Terminal 须核实实际截图与 owner 后逐项采用，不能仅凭文件名认定覆盖。这些证据不是桌面、真实系统 DPI 或全局覆盖证明。本小阶段未生成修后截图，不将 before 或 `f95bd99f` 的渲染当作修后通过。

下一阶段从本阶段 after HEAD 接续，保持相同离线数据；视觉专项入口已提交：

```sh
npm run test:typography:visual
npm run test:typography:electron
# Electron 沙箱受环境限制时，仅在记录限制后显式传 -- --no-sandbox；不得声称正常沙箱通过。
```

驱动会记录 HEAD、dirty 状态、tracked diff/驱动摘要、计算样式、字体资源及截图；真实 FontFace `load()` 要求非空 loaded 结果，不再用未知字体也可能返回 true 的 `fonts.check()` 假证明。但它仍是**起步矩阵，不是完整验收计划**：

1. **待验证：**宽/窄（1320×820、700×600）× 深/浅，中文/英文/长标签，原字体菜单、设置各页、Classic、Runtime 与工作面板；需补 Runtime 和各实际 owner/小字/数值等的真实命中、换行、截断、基线、图标/按钮对齐。不能把无法打开的面板记作已覆盖。
2. **待验证：**真实键盘/指针、Default/Hover/Pressed/Focus-visible/Disabled/Loading/Empty/Error/Success、菜单/弹窗/Toast/Tooltip，内置默认/系统/自定义选项切换与重启恢复；独立凭据窗、原生菜单/标题栏按安全例外分别记录。
3. **待验证：**实际应用 Electron 主进程/壳及真实系统 100/125/150% DPI。驱动的 Chromium CSS zoom/Electron webContents zoom、DPR 与字体缩放分别记，不能冒充系统 DPI；不擅改用户系统显示设置。
4. **待验证：**`npm run build:exe`、`npm run build:app -- --rebuild` 及产物字体/许可 bytes、摘要、运行命中。**未重建，现有产物仍可能是旧版；跑源码版才看得到本轮改动。** 所有产物运行/profile/fixture 继续 TEMP 隔离，不用真 Pi/真实用户数据。
5. **待验证：**最终完整 `npm test` / 精确 PR CI canonical 与 gate。本阶段按授权只跑定向；`npm run test:primitives` 整链也未运行（其中真实 Electron 按钮阶段留待接续），不冒充全绿。Typography 提交没有 PR/main CI 证明；已核验的成功 main CI 仅是待同步基线，未重触发旧失败。
6. **待接续集成：**最终 PR 前同步上述已核验 main，保留原 before 与新基线两份身份；不要合并尚未完成的 `feat/sidebar-surface-system`。本轮在共享 tokens/styles/app-shell/primitives/design-system/package 等文件中仅占字体相关区块，侧栏宽度、颜色和 surface/glass 归并行专项，不在此扩任务。
7. **待验证：**独立上下文代码复审及必要许可/安全边界复查。本阶段未派子代理；作者自查不能替代独立复审或用户接受。

## 首轮独立审查三项最小修复（2026-11-29）

本节是短阶段接续，不重启全量审查或构建。独立审查交接结论为 **Blocker 0 / Important 3 / Nit 0 / Pre-existing 0**，三项均有真实 Chromium 证据；下表记录源码修复，不把作者定向测试当作修后浏览器或独立复核通过。

- 接续 before HEAD：`f95bd99fa11a73a21242b89147bfb7458d8b3341`，`feat/global-typography` 原 worktree，开始时干净。它已经合入 `82fda2a86403ee58a04a9c0811c83962dde2c08d`；本次 `git fetch origin` 后远端仍为该 SHA，未再 merge。上方“待同步 main”是最初检查点的历史状态，已由 `f95bd99f` 完成。
- 成功 main 基线再次核验为 run `46230127736`、push、attempt 1、8/8 jobs（含 gate）success；它只证明 main，不证明本轮修复。未触发远端 CI/PR。
- 产品 CSS 修复：`5cca2f166bf7e4c7afe67742cd9d21c393039f73`，只改两个 owner 的两行声明。测试/驱动与本节报告另作一个本地交付提交，完整 SHA 由最终交付消息固定；当前解析命令：`git log -1 --format=%H -- tests/typography-visual.cjs`。
- 精确本小阶段范围：`git diff --name-status f95bd99fa11a73a21242b89147bfb7458d8b3341 <本节交付 SHA>`：`public/file-preview/preview.css`、`public/styles.css`、`tests/typography.cjs`、`tests/typography-visual.cjs`、本文。

| 编号 / 原定位 | 已确认现象与最小修复 | 处置与证据范围 |
| --- | --- | --- |
| I1 · `public/file-preview/preview.css:58` | `.fp-markdown-body` 的 `font:` 简写使继承的 ROND 25 重置为 normal（Allo 自身默认 50）；审查 CDP 已确认实际 Allo/MiSans 命中而非 fallback。拆为 family/size/weight/line-height longhand，继续继承 variation/optical/numeric 语义；`pre` / `code` 等宽声明未改。 | **已修复（源码/定向）**。新增第 14 项 CSSOM 契约修前失败、修后通过；真实字体轴与字库命中待修后浏览器增量。 |
| I2 · `public/styles.css:462–463` | 生产 Classic 将混合 text + toolCall 标为 `data-conversation-work-kind="progress"`，子 `.msg-body` 的显式 300 覆盖父 `.execution-turn` 的 400；审查实测 progress 为 300/14/22.4、final 为 300/14/24。只在既有 Classic work-kind owner 补 `--font-weight-normal`（400），final 仍为 message Light 300；Runtime 已有 Regular，不重复修改。 | **已修复（源码/定向）**。新增第 15 项调用生产 `rebuildFromMessages` 验证真实分类，并检查两个 CSS owner 的字重契约；修前失败、修后通过。颜色、行高、动画与结构未改；computed style 待修后浏览器增量。 |
| I3 · `tests/typography-visual.cjs` 原 `132–133` | `openSecondaryTool()` 的 null 被 `!== false` 当作可用，随后无条件 `passed:true` 且未等 DOM。现在保留原结果类型，结合生产 registry、active tab / ARIA 对应、非零可见 host 和匹配的 owner DOM 等待真正 surface。 | **已修复（驱动/自检）**。原 4 项保留，新增 7 项实际执行生产 secondary registry + jsdom DOM/显式矩形替身，覆盖缺 owner null、不可用/禁用、undefined 成功延迟挂载、错误 surface、隐藏、错误 owner DOM、可用 owner 返回 null/false；不是仅编译检查。真实 renderer 驱动增量仍待执行。 |

驱动统计语义：

- 未注册/当前环境不可用/禁用的 owner → `not-covered`，带原因与 `openResult`（null/false 保留值，undefined 保留类型），只进入 `report.notCovered` 与 `summary.notCovered`；**不进入 `report.checks` 的分子或分母，不允许 capture**。Web harness 的 Browser 不再伪装已覆盖；外部网页字体依然不在本任务替换范围。
- 已知可用 owner 返回 null/false，或等待后没有匹配的 active、可见 owner DOM → **failed**，计入失败并使最终运行非零退出，不降为 N/A；不把其他 surface 截图标作目标 surface。
- undefined 不是失败判据：对应 owner DOM 真正出现后才记 passed 并允许 capture。Surface 对象不原样入报告，仅保留结果类型及 view 结构。
- 自检使用的矩形替身不是布局、像素或字体实际命中证明。旧 before 原始 96/77 保持原样，其误标与可复用范围见上节；没有用新的统计语义追认旧数据。

### 本小阶段实际定向结果

Windows 11 10.0.26200 / Node `v24.22.1`，无新增依赖、下载、Pi/模型或真实用户数据写入；记录来自本阶段命令输出。下列成功运行均 exit 0，覆盖 `5cca2f16` 的产品树与待提交测试 diff；提交后仅报告文字/提交身份变化不改变被测行为。

| 命令 | 实测结果 | 增量 / 边界 |
| --- | --- | --- |
| `npm run test:typography` | 资源/契约 **15/15**；驱动 **11/11** | 原 **13 → 15**、**4 → 11**，旧检查全部保留；新增 2 + 7 个检查，非真实渲染 |
| `node tests/font-picker.cjs` | **57/57** | 历史 v2 空 system、v1、自定义、重置/拒绝保存等保持 |
| `node tests/about-info.cjs` | **42/42** | MiSans 声明与本地完整许可入口保持 |
| `node tests/file-preview-panel.cjs` | **70 个检查通过** | 文件 owner、阅读/生命周期等定向边界 |
| `node tests/conversation-flow.cjs` | **23/23 tests**，failed/cancelled/skipped 0 | 生产 Classic / Runtime 分类、折叠、焦点与选择边界；不是底层 assert 总数 |
| `node tests/agent-execution-ui.cjs` | **228/228**，failed/skipped 0 | 工作记录相邻回归 |
| `node --check tests/typography.cjs`、`node --check tests/typography-visual.cjs`、`git diff --check` | 两文件语法通过，diff check 无输出 | 作者自查；未代替独立增量复核 |

首次失败与重跑：先新增回归再修 CSS。第一次 `node tests/typography.cjs` 在原 13 项之后的第 14 项 exit 1：期望无 `font` 简写，实际仍为 `var(--font-weight-message) var(--text-base)/var(--leading-message) var(--font-sans)`。只修 I1 后再次运行，第 14 项通过、第 15 项 exit 1：work-kind 的 `font-weight` 实际为空，期望 `var(--font-weight-normal)`。补 I2 后全部 15 项通过，连同新驱动 11 项通过。两次是预期修前失败，不是环境假红；没有删旧断言、取消运行或把失败改 skip。新增驱动回归首跑通过，不声称曾在旧驱动上运行这 7 项。

本小阶段结论：三项最小源码/驱动修复与定向自测已交付；**修后真实 Chromium / Electron、产物 rebuild、独立增量复核、完整 `npm test` / 当前 PR CI canonical 仍待验证，代码验收未通过。** 按授权未运行大矩阵或 build，未派子代理；既有产物没有本小阶段更新，**跑源码版才看得到修复**。未改 Artifact 存储、共享进程身份及其测试/CI，也未改配色、sidebar、glass、思考动画、认证权限或字体资源许可。无推送/PR/合并/tag/发布。

本小阶段回滚以新 revert 提交分别回退测试/报告交付提交和 `5cca2f16`；不 reset 原分支、不撤销 `f95bd99f` 中的 main 合并、不修改用户偏好。产物仍需从选定源码另行构建。

## 回滚与状态

风险按 REVIEW 属常规 UI/偏好行为变更（中）；字体资源的独立许可、显著体积和首屏加载风险另列。没有变更执行权限/认证/文件写回/安装更新边界；若接续发现需扩这些边界，应另作明确决策，不能搭便车。

回滚时先处理报告/规范提交，再以新 revert 提交依次回退 `c1e60437`（回归与脚本）、`3a121921`（产品字体）、`eb1d5026`（MiSans）、`10890daa`（Allo）；不 reset/清理其他工作。需只回滚产品时，资源可暂留，但应同步软件声明和规范，避免仍用 MiSans 却移除许可。产物要另从回退源码重建；回滚代码不会更新已有 exe/App，也不清用户字体偏好或会话数据。新完整栈在旧版缺字库时会自然落系统 fallback，可由外观显式选跟随系统，不写真实会话文件来“恢复”。

- 本阶段代码/回归/规范检查点：已交付；整个任务开发完成：**待 after 验证与接续**。
- 代码验收：**待独立审查、完整证明及 UI 实测**。
- 推送/PR/合并/tag/发布：**均未执行、无本阶段授权**。
