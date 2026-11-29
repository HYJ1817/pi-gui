# 全局字体接入：本地阶段检查点

记录日：2026-11-29。**本阶段不等于全局覆盖完成或 UI 验收通过。** 下方保留最初检查点与首轮三项最小修复的时点记录，并新增修后独立增量复核：**I1 / I2 / I3 均已修复，本轮未发现可证实的阻断问题**。局部复核不代表全任务验收；Windows / 产物专项正式结果已另节归档，**独立 worktree 的 App / SEA 已重建并验证，未替换用户安装**。独立 Chromium 最终专项与两对同条件前后图也已归档；**完整 canonical / 当前 PR CI、未覆盖的平台与状态及用户验收仍待验证或决定**，不以本地专项追认整体通过。规范只维护在[全局 UI/UX 设计规范](design-system.md#排版)，本文仅记录实现与证据。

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

原字体总计 **20,384,064 B**（Allo 738,492 B + MiSans 四 face 19,645,572 B）；加官方 OFL/PDF 后 7 个二进制/许可文件共 **20,468,032 B**，不含 JSON/Markdown。**这不是 exe/安装包增量或下载大小**；后续实际构建与 App / SEA 身份已在 Windows / 产物专项另节记录。逐文件 bytes/SHA256 在 [sources.json](../../public/fonts/sources.json)，上述 13 项资源套件已逐字节摘要验证。

- Allo：官方 1.1.1、内部 Version 1.101，真实 `wght` / `opsz` / `ROND`，UI 配置 300/auto/25，OFL 独立保留。
- MiSans：内部 Version 4.009；四个官方静态 WOFF2 未转换/subset/改名，CSS 角色 300/400/500/600 不是篡改原 OS/2 权重。完整 PDF **79,535 B**，SHA256 `4a93a27cd2bd81b3b5ecfd0a853144a876fa26938a93a68443c67d74172fcb86`，来自官网单独下载，不在原 ZIP 内。
- 使用完整 App/源项目内嵌定位，软件声明、完整协议与版权随资源携带，排除项目通用 LICENSE 再许可；不提供独立字体包。协议 App 例外与 FAQ 支持嵌入，但没有逐项点名公开源代码树/raw/fork，属于适用解释，不作法律担保；该剩余边界不可在后续公开交付中省略。
- MiSans 不是全部汉字覆盖；`𠮷` 等扩展字仍依赖系统 fallback。约 20 MB 原 WOFF2 按需加载，不全量预载；初次加载延迟/回退闪动与缓存的完整资格仍待测；已完成的实际字体命中见后续独立 Chromium 与正式包窗口证据。

## before 证据、接续步骤与未验证项

既有 before 原始证据不重跑、不改写：TEMP `C:\Users\21022\AppData\Local\Temp\pi-gui-typography-lEF2cd` 的 `report.json` 绑定上述完整 before SHA，原始统计 **96 checks / 77 PNG、exit 0**；例如 `before-chromium-1320-dark-100-classic.png`、`before-chromium-700-light-100-appearance.png`。**这只是旧驱动原始输出，不是 96 项有效覆盖通过。** 首轮独立审查确认旧驱动的 secondary owner 检查无条件记通过，Web harness 实际无可用 Browser owner，4 个标为 `browser` 的宽/窄深/浅截图并未打开 Browser，均不计 Browser 有效 coverage；原 16 条 secondary owner 检查也不能用作已打开对应 surface 的证明。Classic、外观等已确认同页的 before 截图仍可与相同入口/数据/尺寸的 after 作排版对照；Files/Changes/Terminal 须核实实际截图与 owner 后逐项采用，不能仅凭文件名认定覆盖。这些证据不是桌面、真实系统 DPI 或全局覆盖证明。最初检查点未生成修后截图，不将 before 或 `f95bd99f` 的渲染当作修后通过；后续最终 b5 截图与永久配对另见下节。

下一阶段从本阶段 after HEAD 接续，保持相同离线数据；视觉专项入口已提交：

```sh
npm run test:typography:visual
npm run test:typography:electron
# Electron 沙箱受环境限制时，仅在记录限制后显式传 -- --no-sandbox；不得声称正常沙箱通过。
```

驱动会记录 HEAD、dirty 状态、tracked diff/驱动摘要、计算样式、字体资源及截图；真实 FontFace `load()` 要求非空 loaded 结果，不再用未知字体也可能返回 true 的 `fonts.check()` 假证明。但它仍是**起步矩阵，不是完整验收计划**：

1. **起步矩阵与定向覆盖已完成：**宽/窄（1320×820、700×600）× 深/浅、中文/英文/长标签、字体菜单、设置各页、Classic、Runtime 和真实可用工作面板的结果见最终 Chromium 专项。真实 glyph、小字/数值、换行/滚动和合法前后图已记录；不能把 Browser N/A 或未覆盖入口记作已完成。
2. **部分交互已验证，其余待验：**真实菜单键盘/指针、弹窗/Toast/Tooltip、默认/系统/自定义切换与重启恢复有定向证据；未穷举全局每组件 Default/Hover/Pressed/Focus-visible/Disabled/Loading/Empty/Error/Success。独立凭据安全窗保留系统栈，原生菜单/标题栏及原稿内容按例外或未覆盖分别记录。
3. **部分已验证：**Windows / Electron 正常 sandbox 观察入口与当前真实系统 **150%** 已有下节专项证据；**系统 100/125%、零观察原 manifest 启动仍未验证**。Chromium CSS zoom、Electron webContents zoom、DPR 与应用 font-scale 不能冒充系统 DPI；未擅改用户显示设置。
4. **已重建并完成局部产物检查：**独立 worktree 在 `5cca2f16` 正式执行 `npm run build:app -- --rebuild`，同时重建 SEA，产品/构建输入与候选 `b5eade3b` 等价。字体/许可 bytes、摘要和实际窗口命中见后节；**未替换用户安装**，也不是安装/更新或零观察入口资格。所有运行/profile/fixture TEMP 隔离，不用真 Pi/真实用户数据。
5. **待验证：**最终完整 `npm test` / 精确 PR CI canonical 与 gate。按授权只跑定向；`npm run test:primitives` 整链也未运行，不冒充全绿。Typography 提交没有 PR/main CI 完整证明；已核验的成功 main CI 只证明 main，未重触发旧失败。
6. **已同步基线：**`f95bd99f` 已合入上述已核验 main，保留原 before 与新基线两份身份；未合并尚未完成的 `feat/sidebar-surface-system`。本轮在共享 tokens/styles/app-shell/primitives/design-system/package 等文件中仅占字体相关区块，侧栏宽度、颜色和 surface/glass 归并行专项，不在此扩任务。
7. **独立复核已收敛：**首轮三项问题及 `f95bd99f..b5eade3b` 的独立增量复核分别见下节；无新增待处置意见，不开第三轮。许可解释剩余边界仍保留；独立意见不能代替完整证明或用户接受。

## 首轮独立审查三项最小修复（2026-11-29）

本节保留首轮修复交付时的记录，不作为当前未决清单；修后独立增量复核结果见下一节。该短阶段未重启全量审查或构建。首轮独立审查交接结论为 **Blocker 0 / Important 3 / Nit 0 / Pre-existing 0**，三项均有真实 Chromium 证据；下表记录当时的源码修复，不把作者定向测试当作修后浏览器或独立复核通过。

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

修复交付当时的结论：三项最小源码/驱动修复与定向自测已交付；**当时修后真实 Chromium / Electron、产物 rebuild、独立增量复核、完整 `npm test` / 当前 PR CI canonical 均待验证，代码验收未通过。** 该短阶段按授权未运行大矩阵或 build，未派子代理；当时既有产物没有更新；后续已由 Windows / 产物专项在独立 worktree 完成重建，未替换用户安装。这是该次交付的历史状态，不覆盖下节独立复核或其他专项后续结果。未改 Artifact 存储、共享进程身份及其测试/CI，也未改配色、sidebar、glass、思考动画、认证权限或字体资源许可。无推送/PR/合并/tag/发布。

本小阶段回滚以新 revert 提交分别回退测试/报告交付提交和 `5cca2f16`；不 reset 原分支、不撤销 `f95bd99f` 中的 main 合并、不修改用户偏好。产物仍需从选定源码另行构建。

## 修后独立增量复核归档（2026-11-29）

**结论：本轮增量复核通过，未发现可证实的阻断问题；Blocker 0 / Important 0 / Nit 0 / Pre-existing 0。首轮 I1 / I2 / I3 均已修复，无新增待处置意见，无需开第三轮。** 这不是整个 Typography 任务的代码验收通过，也不代表允许合并或发布。

### 身份、范围与证据来源

- 独立上下文终稿：[三项字体修复独立增量复核](t3-thread://v2/54c2be41-16aa-490a-8cc2-bfd447f6c2a5/thread:delegated-task:command%3Amcp%3A08ecd25f-321b-45e2-a188-06532465b680%3Adelegate-task%3A934f3f1f-9382-4d04-9f34-10618df01a08)。复核在独立只读 worktree 完成，最终 clean、detached 于 `b5eade3bf558751f5017dbcfdd56df6f5b938d50`；没有修改产品、测试或报告，没有提交、推送、操作 PR 或触发 CI。
- 精确复核范围：`f95bd99fa11a73a21242b89147bfb7458d8b3341..b5eade3bf558751f5017dbcfdd56df6f5b938d50`，仅 `public/file-preview/preview.css`、`public/styles.css`、`tests/typography.cjs`、`tests/typography-visual.cjs`、本文 **5 文件**。产品 CSS 为 `5cca2f166bf7e4c7afe67742cd9d21c393039f73`；`b5eade3b` 只有测试/报告，不重开全 33 文件审计。风险为中（两处 UI 字体层叠与视觉驱动）；下述归档本身为低风险纯文档。
- 本次归档 before HEAD：`b5eade3bf558751f5017dbcfdd56df6f5b938d50`，原 `feat/global-typography` worktree 开始时干净；`git fetch origin --tags` 后 `origin/main` 仍为 `82fda2a86403ee58a04a9c0811c83962dde2c08d`。只补本文与经审阅的永久代表图，无产品行为、字体资源、测试链、构建/发布输入或权限变化。归档 after HEAD 为**直接包含本节的文档交付提交**，完整 SHA 在交付消息固定；以下运行均属于上述独立复核，不是归档者重跑，也不是文档新 SHA 的 CI。

### 发现逐项处置与真实 Chromium 增量

Chrome **158.0.8127.88**，**1320×820 CSS px、DPR 1、深色**，离线源码 fixture；仅为三项修复的小探针，不冒充全局矩阵、Electron、系统 DPI 或产物证明。

| 编号 / 修后定位 | 处置 | 独立实测与反证 |
| --- | --- | --- |
| I1 · `public/file-preview/preview.css:58` | **已修复** | Markdown **300 / 14px / 24px**、`"ROND" 25`、optical auto；CDP 实际命中 Allo Variable Light 与 MiSans-Light。inline / block code 仍为等宽，实测 Consolas，原代码声明未改。仅在 renderer 内存恢复精确 before CSS 后，Markdown variation 回到 **normal**，证实命中原根因。 |
| I2 · `public/styles.css:462–463` | **已修复** | 生产 `rebuildFromMessages` 将 text + toolCall 分类为 progress，通过生产折叠头展开后为 **400 / 14px / 22.4px**，非零 rect **589 × 22.390625**；final 仍 **300 / 14px / 24px**。CDP 分别命中 MiSans-Regular / MiSans-Light 与对应 Allo 字体。内存恢复 before CSS 后 progress 回到 **300**，final 不变。 |
| I3 · `tests/typography-visual.cjs:46–84、238、255` | **已修复** | 生产 registry / 实例、active tab、ARIA、可见非零矩形、owner marker 联合判定，返回结果实际约束 capture。真实 Web renderer 的 **Files / Changes / Terminal passed**；Browser 返回 **null + reason + not-covered**，不进入 checks 分子分母、不 capture。undefined 成功仍须等实际实例/DOM 出现，不能要求 truthy，也不把已知可用 owner 的失败降为 N/A。 |

另有 **5/5 个独立拒绝边界检查组**：零宽矩形、ARIA controls 指错 host、实际 active 为其他 owner、透明祖先均为 **failed 且不允许 capture**；函数型 disabled 为 **not-covered**、不进 checks 分子分母。新增七项驱动自检确实执行生产 secondary-surface 模块图 + jsdom + 明示 rect double，不是编译检查或手写 registry；rect double 不用作布局证明。生产 `secondaryTools()` 过滤 unavailable、`openSecondaryTool()` 对 unavailable / disabled 返回 null，驱动与真实契约相符。

### 独立复跑命令与实数

Windows 11 / Node **v24.22.1**，复用既有 `C:\pi-GUI\node_modules`，无依赖下载、真 Pi、模型调用或真实用户数据写入；下列定向命令均成功 exit 0。归档者只核对终稿与证据位置，未再次执行这些命令。

| 命令 | 独立实测结果 |
| --- | --- |
| `npm run test:typography` | 资源/契约 **15/15**；驱动 **11/11** |
| `node tests/font-picker.cjs` | **57/57** |
| `node tests/about-info.cjs` | **42/42** |
| `node tests/file-preview-panel.cjs` | **70 个检查通过**，不是底层 assert 总数 |
| `node tests/conversation-flow.cjs` | **23/23 tests**，failed / cancelled / skipped 0 |
| `node tests/agent-execution-ui.cjs` | **228/228**，failed / skipped 0 |
| `git diff --check f95bd99f..HEAD` | 无输出 |
| 独立 owner 拒绝边界探针 | **5/5 检查组**，不混加为套件断言总数 |

原 **13 → 15、4 → 11** 的旧检查全部保留；没有断言减少或把失败改为 skip。旧 before 原始 **96 checks / 77 PNG** 的误标说明与撤销范围保持不变：4 张 Browser 误标、16 条旧 secondary owner 检查不能用作有效全覆盖证明，不追认旧数据。

### 临时证据、失败历史与未验证边界

- [最终 Chromium 小探针截图](C:/Users/21022/AppData/Local/Temp/typography-review-increment-I8eICo/after-chromium-increment-dark.png)；[可复查 TEMP 探针](C:/Users/21022/AppData/Local/Temp/typography-review-51a9f0b3-probe.cjs)。仅登记原始临时位置，不复制整套日志、profile 或 PNG 进仓库；不是永久归档或全局代表图交付。
- 首次完整 Markdown plugin 导入探针因独立 worktree 未生成被忽略的 `public/vendor/file-preview/*` 而失败，未计通过。最终 I1 使用**生产 Files owner、生产 Markdown parser、同形 Markdown DOM 与原生产 CSS**验证字体，不声称验证完整文件读取 / plugin 生命周期。首次 progress 折叠时的零矩形数据未采用为可见证据；最终经生产折叠头展开并断言非零 rect 后重新取得字体命中。浏览器正常退出，未强杀。
- 本节只证明已完成的局部独立复核；后续宽窄 / 深浅视觉与 Runtime 正式终稿、Windows / Electron / 产物结果已分别在下节归档，未验证的系统 DPI 等边界仍单列；不得用本节小探针代替对应专项。独立复核未重新联网核验 CI；已记录成功 main 基线只证明 main，Typography 当前提交的完整 canonical / 当前 PR CI 仍待验证。
- 归档阶段未派子代理、未重跑定向 / 全量测试或 build；依纯文档测试政策，仅自查 diff、链接、事实及文件树。首次链接校验因 PowerShell 5.1 传递 Node 内联引号失败而 exit 1，未执行文件校验；改用 Bash heredoc 后校验通过，没有为此改产品。无产品改动，因此本次不重新实际渲染或重建产物；已完成或进行中的其他专项不由本节追认结果。未动 Artifact、sidebar、glass、思考动画及任何产品 / 测试 / CI 文件。
- 本次文档可用新 revert 提交单独回退；产品 / 驱动回滚仍按上节的 `5cca2f16`、`b5eade3b` 分界，不撤销 main 合并、不改真实用户偏好或数据。没有推送 / PR / 合并 / tag / 发布授权或操作；独立意见不能代替用户验收。

## Windows / 正式产物专项归档（2026-11-29）

**本地 Windows / 产物专项已完成，未发现新的确认产品阻断问题；不是整个候选验收通过。独立 worktree 的 App / SEA 已重建并验证，未替换用户安装。** 终稿来源：[Windows桌面与字体打包离线验收](t3-thread://v2/54c2be41-16aa-490a-8cc2-bfd447f6c2a5/thread:delegated-task:command%3Amcp%3A92ffb764-b22f-46c0-b5f5-7892651902dc%3Adelegate-task%3A863e078e-5149-47af-85a4-963bc4fd896d)。本节只归档终稿和两张已审阅的合成 fixture 代表图，不重跑构建/矩阵、不改变产品或测试。

### 源码身份、命令与实际结果

- 最终候选 `b5eade3bf558751f5017dbcfdd56df6f5b938d50`；**实际构建 SHA 为 `5cca2f166bf7e4c7afe67742cd9d21c393039f73`**，不改写成 b5 构建。`git diff --quiet 5cca2f166bf7e4c7afe67742cd9d21c393039f73 b5eade3bf558751f5017dbcfdd56df6f5b938d50 -- public server electron scripts package.json package-lock.json` → **0**，归档者亦核对相同结果；候选 public tree 为 `283d02c836b52659c6cd9204e2acac042b4bba48`。
- 产物所在独立 worktree：`C:\Users\21022\.t3\worktrees\pi-GUI\t3-60f4c955-e4e6dfbf74e316a4`。本机路径仅用于复查，不作为用户身份资料；运行 profile / 项目 / 进程均使用 TEMP fixture，没有真实 Pi / 模型 / auth 数据写入。
- 原始证据根目录：`C:\Users\21022\AppData\Local\Temp\pi-gui-typography-desktop-BsyPP7`；其中 `build-run.json`、`source-runs.json` 与 `packaged-VWoRsw/{summary.json,desktop.json,app-tree.json,app.log}` 保留命令参数、计时、失败及逐文件摘要，整套日志/机器信息不复制入 Git。

| 命令 / 入口 | 实际结果与边界 |
| --- | --- |
| `npm run build:app -- --rebuild` | 正式离线构建 **exit 0 / 30.976s**，同时重建 SEA |
| `node <上述 TEMP 根目录>/packaged-driver.cjs` | 外层 **47/47**；实际 App UI **15/15**，failed / skipped 0，命令 exit 0；不是完整 canonical |
| 真实正式 App 进程 | **exit 0 / 8.873s**，rendererGone **0** |
| TEMP `runtime/electron.exe` + `desktop-driver.cjs source prepare / restart / reset-restart`（完整参数见 `source-runs.json`） | 三次独立进程 **3/3、5/5、3/3**，exit 均 0，分别 **4.775 / 4.106 / 3.522s**；Georgia + 125% 跨进程恢复，选择新默认后再次重启保持 |
| b5 `npm run test:typography`、`node tests/font-picker.cjs` | **15/15 + 11/11**；**57/57**，均 exit 0；没有把该重复定向结果混加为新断言 |

### 正常沙箱观察入口、字体与随包资源

Electron **44.4.3**；真实 Windows **150%**（screen scaleFactor / DPR **1.5**）。窗口采用**生产原字节 main / preload / backend / public + TEMP manifest 观察 bootstrap / loopback guard**，后置 **7/7** 项模块字节比对一致；`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true`，无 `--no-sandbox` 或外部调试端口，仅进程内 CDP glyph 检查。**这不是零插桩原 manifest 启动资格**。

- 消息实际 glyph：Allo **32**、MiSans **6**、SimSun-ExtB **1**，`ROND 25`、optical auto；**300 / 400 / 500 / 600** 四字重均实际命中 Allo 与 MiSans。代码仍为 Cascadia Code **23** + NSimSun **4** glyph，无 Allo。
- 可见真实终端 `.term-host .xterm-rows` 实际为 **CascadiaCodeRoman 49 glyph、12.5px、359 × 20.65625**，无 Allo；不以隐藏 `.xterm-screen` 或祖先 family 推断终端字体。About 的 MiSans 声明和完整本地 PDF 链接实际可见，不冒称已下载/审阅 PDF 原稿。
- **5 字体 + 2 原始许可共 20,468,032 B**，source / staging / App / SEA HTTP 响应逐字节及 SHA256 全同；另 7 项修复后随包资源亦同源码。WOFF2 MIME 为 `font/woff2`；TXT / PDF 保持既有 `application/octet-stream` 下载行为，没有为测试改路由。无转换、subset 或字体 CDN。

下表路径相对于上述产物 worktree；摘要来自该次正式构建，不是当前文档提交重新构建：

| 产物 | 字节数 | SHA256 |
| --- | ---: | --- |
| `build/Pi GUI.exe`（SEA） | **142,433,280 B** | `4c7b176cfde0ac711230ed823cb3c115bec072815e9e08965e99a64f6fa4af22` |
| `dist-app/Pi GUI-win32-x64/Pi GUI.exe` | **246,324,736 B** | `71b9ed5105a31ad944f82376b0e66ea8b147068aafb16330a556f44bebe5a19f` |
| `dist-app/Pi GUI-win32-x64/resources/app/server.cjs` | **4,027,213 B** | `638bc7626ec5759248338cad7900431c30d729e31bee15c75db519a65287d9a3` |

整个 App **1,001 文件 / 387,653,696 B**，sorted tree digest `13f7b15b87786c6d43dbba2736985292658069577cfd7ad5918f3fb39f96624c`；不是安装包下载增量。代表图为 **1320×820 CSS px / DPR 1.5 / 深色**，原 PNG **1980×1230**；仅永久归档以下两张包窗口图，不与不同 fixture 的 before 伪配对：

- [真实终端与等宽输出](global-typography-evidence/packaged-terminal-monospace.png)：**99,156 B**，SHA256 `9662c47e6d696312b8bf846e91d878cf59664109935ecd7830f1bb5573b806cc`。可见路径是 TEMP fixture，不含真实会话/auth。
- [About 的 MiSans 声明与本地完整许可入口](global-typography-evidence/packaged-about-MiSans-license.png)：**193,855 B**，SHA256 `7f93679c65f34ecdcb3c64c3a3ae6c7d8451d98af9d3b45c213015913dd81ccb`。两图均经实际查看并与 TEMP 原图逐字节核对一致。

### 保留失败与剩余资格

1. 默认 junction Electron 首次 **0x80000003** 失败；同版本、同 EXE SHA 的 TEMP 私有 runtime 正常 sandbox 快速专项 **22/22、17 PNG、24.848s**，仅属于 **f95 原候选**，不是 b5 全量证明。
2. `5cca2f16` 源码专项 **50 项通过后因 visual-harness 无 Terminal API 退出 1**，不能称整命令通过；终端仅由上述真实包窗口后续补证。
3. 包 TEMP fixture 曾因 MIME 预期过严、未编码换行导致 SyntaxError、误选隐藏 `.xterm-screen` 失败。只修 TEMP 观测/fixture；改为等待可见 terminal rows 并查实际 glyph 后通过，原失败记录保留，未删断言/改 skip/修产品。
4. **未验证：Windows 系统 100% / 125%、零观察原 manifest 启动、installer / update、完整 canonical / PR CI。** 应用 font-scale 100 / 125 / 150、宽窄、深浅与 11–14px 的已有采样不冒充真实系统 DPI。构建既有 Liberation 许可审阅与签名 warning 保留，成功构建不代表签名/再分发审批或发布授权。
5. 专项最后拥有进程匹配数 **0**，无后台遗留、未提交/推送/PR/合并/发布。最终浏览器专项与合法 before / after 配对见下节；不将本节包图和不同条件的 before 伪配对。

## 独立 Chromium 最终专项归档（2026-11-29）

**最终原驱动 exit 0：90/90、failed 0、73 PNG，Browser 四组 not-covered 不计分母、不截图。最终正常供应商 / I1 / I2 / code / glyph / 外部请求专项 exit 0：8/8、failed / skipped 0、10 PNG。** 范围内专项和 I1 / I2 / I3 已收敛，没有其他可证实的本次新增阻断问题；不等于全局所有状态、平台或整个任务代码验收通过。

### 身份、命令与有效覆盖

- 终稿：本机 TEMP `C:\Users\21022\AppData\Local\Temp\pi-gui-typography-eVwbJ0\independent-browser-acceptance.md`，归档者已读全文及两对代表图。独立执行 worktree 为 `C:\Users\21022\.t3\worktrees\pi-GUI\t3-aa5c3497-417f7d26ada964e8`，最终 clean、detached 于 **`b5eade3bf558751f5017dbcfdd56df6f5b938d50`**；Windows 11 26200 / Node 24.22.1 / Chrome **158.0.8127.88**、正常 Chromium 沙箱，不是 Electron。tracked diff SHA256 为 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`，最终原驱动 SHA256 为 `300e739dcdf82cde7bce2291fcaa563e796ede03ad1b99c5617226fb6f6a4411`。
- b5 `npm run test:typography:visual` 的原始 `report.json` 在上述 `pi-gui-typography-eVwbJ0`；最后 `node <TEMP>/provider-auth-rebuild-typography-complete-D9pZf3/complete.cjs <worktree>` 的 `report.json / run.log` 在同名 TEMP 目录。原始矩阵、补验、日志均留 TEMP，不复制数百图或原始 payload；没有下载/安装、真 Pi / 模型调用、真实 auth 复制或真实项目写入，未改产品 / 测试 / CI，未构建 / 推送。
- **98 → 90**：撤销旧 f95 原驱动四条 Browser 假 owner 通过及四条伪 surface 溢出检查；**77 → 73**：撤销没有 Browser owner 的四张图，不是删除安全断言。旧 before 原始 **96/77** 另保留不覆盖，其中 **16 条 secondary owner 证明已撤销**。最终新驱动真实证明 Files / Changes / Terminal 四组共 **12 项 owner**（active / ARIA / 非零可见 rect / 对应 DOM）；Browser **4 项 N/A** 不进 checks 分子分母，不能冒充原生 Browser 覆盖。
- 最终 73 PNG = **16 个真实可用 surface × 宽窄深浅四组（64）+ 窄窗 Classic / Appearance 的 CSS zoom 125/150%（8）+ 字体菜单（1）**。入口包含 welcome、Classic、设置各页、Files / Changes / Terminal chrome、feedback；原基础 providers 图只证明错误态，最终另补真实生产 router / controller / store + 既有 TEMP public SDK double 的**正常非空列表四组**及 chooser。Tasks / MCP / Skills 等主要初始态，不代表业务交互全矩阵。
- 独立有效增量：**Runtime 12/12**（精准正文选择器，四组 × 应用 font-scale 100/125/150）、可见 I2 progress **400** / final **300** 四组 **4/4**、11–14px × 300/400/500/600 小字实际 glyph **16/16**。这些内容级证据分别来自下表有保留退出失败的补验，不追认整命令成功；最终专项再确认 I1 轴与 I2 实际 Regular。
- Classic 应用 font-scale 100/125/150 的正文为 **14 / 17.5 / 21px**；外观页经 TEMP 保存生产偏好后 picker 为 **12.5 / 15.625 / 18.75px**、根 scale **1 / 1.25 / 1.5**。仅临时 apply 后被 appearance owner 恢复 100% 的初图不算放大证明。**CSS zoom ≠ 应用 font-scale ≠ OS DPI**；本 Chromium DPR **1**，不能替代真实 Windows 100/125% 系统设置。
- 偏好缺省、旧 v2 空且遗留 v1 mono、v1 mono / sans / system、自定义 Arial 栈真实页面重载 **6 组**，恢复默认 **1 组**，mono token 保持；原生产 picker 的点击 / 即时应用 / 重载 / 恢复另由最终驱动证明，不冒充系统字体枚举。四组 action menu 点击、方向键 / Escape 回焦 **4/4**，以及 tooltip、modal、成功 / 错误 toast 有图；未穷举每个组件全部状态或计算全站对比度。

### 字体、加载与内容例外

- CDP 实际命中 Allo Variable / Allo-Variable-Light、MiSans-Light；局部 strong 为 MiSans-Regular。11px Allo-Variable-Small-Light 显示 optical auto 的实例差异；四 face 与正文 **`"ROND" 25` / optical auto / tracking normal** 已实测。稀有字 `𠮷𠀀` 实际落 **SimSun-ExtB 2 glyph、非自定义字体**，不宣称内置字库覆盖全部汉字。
- I1 实际 Markdown 四组为 **300 / 14 / 24px、ROND25 / auto / normal**，glyph 为 Allo-Light / MiSans-Light；I2 可见工作正文为 **400 / MiSans-Regular + Allo regular**，final 仍 300。Classic code 为 **Cascadia Code + NSimSun**，文件 Markdown code 为 **Consolas + NSimSun**，均由各自原 mono owner 持有、不命中 Allo / MiSans。正常供应商 `.prov-meta` 为 Allo regular + MiSans-Regular，glyph **26 / 8**；设置标题仍 **30px / 600**。
- 五个本地 WOFF2 均 HTTP **200 / font/woff2**，原字节合计 **20,384,064 B**；非空 FontFace load **8** 个 family / weight 组合 loaded，最后页面外部请求 attempt **0**（本机 loopback / data / blob 限制下，不代表整个操作系统网络）。缺少忽略生成 preview vendor 的独立 worktree 由本机既有 DOMPurify 原字节 TEMP loopback 代理满足，非手写 sanitizer，SHA256 `5e8c53cd086a012531fc754ee6a7ad7a02e8a06fc4dadd805b912e128c3f6c58`；未改 public 或构建 vendor。实际延迟加载的 preview / KaTeX / tooltip / toast / modal / provider 样式已生效，不只是 family 字符串检查。
- 性能仅是 **f95 本机源码样本**：首个 Classic fonts loading **238ms**、loaded **788.8ms**、ready **788.9ms**；59 张捕获快照的 ready **577–953.6ms，中位 755.2ms**，不是 59 次独立冷启动。首页 7 次非 recentInput 布局位移值合计约 **0.005029**，混合 fixture 重建、异步 UI 和字体，不能全归因字体或宣称 CLS=0 / 无 FOIT、FOUT；真实首次安装、低端设备与 Electron 缓存仍无性能保证。
- Files 的真实 owner / 预览容器使用 TEMP 内存 File，但未完成真实项目文件导航 / 授权闭环；Chromium Terminal 仅 chrome，不证明真实 PTY，真实终端由 Windows 包专项补证。usage 数字实测 tabular-nums，fixture 的 88.8 TPS 不是实际吞吐。**隔离凭据安全窗保留系统字体栈，不扩 CSP / preload / auth 协议；代码、虚拟文本、终端、Office / PDF / PPT 原稿、外部网页、KaTeX、品牌 π 等保留原内容字体边界**，不因 UI 默认强制替换。

### 首次失败、退出码与补验证据（原记录保留）

下表脚本均在独立 worktree 执行，`<TEMP>` 为系统 TEMP；正文成功项不能覆盖实际 exit 1。

| 阶段 / TEMP 入口 | 实际结果 | 原因与后续边界 |
| --- | --- | --- |
| f95 `npm run test:typography:visual` | exit **0**，原始 **98/98、77 PNG** | 旧 driver owner 伪通过已撤销；不是有效全覆盖 |
| f95 `pi-gui-typography-supplement-m2qJNh/supplement.cjs`；`pi-gui-typography-followup-jWwhVG/followup.cjs` | 均 exit **1**；分别 **39 passed / 25 failed / 20 errors、59 PNG** 与 **36 passed / 13 failed / 8 errors、42 PNG**，skip 0 | 旧 Runtime host / 隐藏 notice 选择器、Allo familyName、Files / Changes 选择器、已保存 scale / 缺 vendor，以及真实 I2 progress300；只修 TEMP 观测，产品缺陷由前述正式 CSS 修复 |
| 5cca `pi-gui-typography-incremental-QF3EhY/incremental.cjs` | exit **1**，**20 passed / 0 failed / 4 errors、20 PNG** | Runtime **12/12**、I2 **4/4** 有效；四次预览缺 vendor，不称整命令通过 |
| b5 `pi-gui-typography-final-RJZCQE/final.cjs` | 内容 **12/12、0 errors、12 PNG**，实际 exit **1** | Files owner / I1 / I2 各四组；TEMP 代理退出清理 `ERR_HTTP_HEADERS_SENT`，不追认成功 |
| 供应商 `provider-auth-rebuild-typography-qQ2BWp`；`provider-auth-rebuild-typography-final-LFatVs` | 均 exit **1**；首个无有效图；第二个空态 **4/4、8 PNG** 后失败 | 首次误等 chooser `.pm-service-tile`；随后预览 TEMP 字符串转义 SyntaxError，空态不冒充非空服务列表 |
| b5 `provider-auth-rebuild-typography-boundary-PXoFJ7/boundary.cjs` | exit **1**，**3 passed / 1 failed、2 PNG** | TEMP 硬认代码必须 Cascadia；实际原 mono owner 为 Consolas + NSimSun，无 Allo 污染；改按原栈验证，不改产品 |
| b5 最终原驱动；`provider-auth-rebuild-typography-complete-D9pZf3/complete.cjs` | 均 exit **0**；**90/90、73 PNG、Browser N/A 4**；**8/8、skip 0、10 PNG** | 正常非空列表四组 4、I1 实际 glyph / 轴 1、代码 mono 1、I2 Regular 1、外部请求 0 验证 1；浏览器正常退出，forcedTermination=false |

未归因观察原样保留：非空供应商 fixture 未设置 `FIXTURE_KEY`，700px 窄窗 `.prov-warn` 的长警告右侧被裁切，见 TEMP `provider-auth-rebuild-typography-complete-D9pZf3/normal-providers-700-light.png`。尚无同配置 before 归因，**不标为本字体改动新引入、不宣称已解决、不为隐藏警告改 fixture 或扩业务修复**。

### 永久代表证据与最终边界

[永久证据索引及逐图摘要](global-typography-evidence/README.md)保存完整 before / after / build SHA、场景、视口、DPR、字节数与 SHA256：严格同 fixture 的 **Classic 1320×820 dark100 / DPR1** 和 **Appearance 700×600 light100 / DPR1** 两对共 4 PNG，加上述终端 / About 包图 2 PNG，共 **6 PNG / 544,701 B**。原 before `5b4f38b0010bbf37670539cce2bc9b653ed698de` 至合入 main 的差异不涉及 Typography；after 固定 b5。归档者已实际查看并逐字节对照 TEMP 原图，不重跑原始 before 或矩阵。新增正常供应商 / Markdown 没有同 fixture before，不能伪配对；整矩阵和日志继续留 TEMP。

归档自查：报告与索引的相对文件链接 **12/12** 可解析（不冒称检查全部锚点）；**6/6 PNG** 的原始字节、像素尺寸、字节数与 README SHA256 一致，总计 **544,701 B**；产物摘要 **4/4** 与原始 `summary.json` 一致。`git diff --check` 无输出，产品 / 测试 / CI / 构建输入与 b5 的 diff 为 0；未重跑矩阵、定向测试或 build。

**本地浏览器 / 桌面 / 产物对应专项与独立增量审查已完成；全局未覆盖状态、系统 100/125% DPI、零观察原 manifest、安装/更新、完整 canonical / 当前 PR CI、用户验收仍待验证或决定。** 本次仅 docs / PNG 归档与轻量校验，无新产品、测试、CI 或构建输入变化；没有 push / PR / merge / release 授权或操作。

## 回滚与状态

风险按 REVIEW 属常规 UI/偏好行为变更（中）；字体资源的独立许可、显著体积和首屏加载风险另列。没有变更执行权限/认证/文件写回/安装更新边界；若接续发现需扩这些边界，应另作明确决策，不能搭便车。

回滚时先处理报告/规范提交，再以新 revert 提交依次回退 `c1e60437`（回归与脚本）、`3a121921`（产品字体）、`eb1d5026`（MiSans）、`10890daa`（Allo）；不 reset/清理其他工作。需只回滚产品时，资源可暂留，但应同步软件声明和规范，避免仍用 MiSans 却移除许可。产物要另从回退源码重建；回滚代码不会更新已有 exe/App，也不清用户字体偏好或会话数据。新完整栈在旧版缺字库时会自然落系统 fallback，可由外观显式选跟随系统，不写真实会话文件来“恢复”。

- 代码/回归/规范检查点、三项修复独立增量审查、Chromium / Windows / 产物本地专项与六张永久代表图：**已完成对应范围**，I1 / I2 / I3 已收敛。
- 代码验收：**尚未通过**。完整 canonical / 当前 PR CI、明确未验证的平台/状态及系统/启动/安装资格、用户验收仍待验证或决定；本地专项完成、独立审查通过不能代替整体验收。
- 推送/PR/合并/tag/发布：**均未执行、无本阶段授权**。

## PR 119 首轮 CI：正文旧契约定向修复（2026-11-29）

本节为上述归档之后的接续记录；前文“未操作 PR”仅描述各自历史阶段。本阶段**只本地提交测试与本文，不推送、不编辑 PR、不重跑或取消旧 CI**；完整 canonical / 当前 PR gate 仍未通过，不以本地 UI 组追认远端成功。

### 身份、首失败与根因

- 起点：`6436156d6f2c0ddff3861ceba1635ddc9a7edc84`，原 `feat/global-typography` worktree，开始时 clean；本次 `git fetch origin` 后 `origin/main` 仍为 `82fda2a86403ee58a04a9c0811c83962dde2c08d`，且已是 HEAD 祖先。成功 main 基线仍仅为前述 run `46230127736`，不冒充 Typography 的完整证明。
- 主线程交接的准确远端证据：[PR 119](https://github.com/HYJ1817/pi-gui/pull/119)、run `46237699554` / attempt 1、UI job `141267385801`，PR head 为上述 `6436156d`；日志合成 merge SHA 为 `d139ee08dfd1a15fd35aa3a2301b6172208f7002`，**不是 head SHA**。UI 第 **16/28** 条 `node tests/ui2-visual.cjs` exit **1**，**55/57、skip 0**，只失败 C1 / C3 的旧“14px / 1.6”契约；该组 **15 passed / 1 failed / 12 未执行**，不能把尾段记为通过。主线程随后补充完整 run 状态：plan / Electron build、core **289/289**、security **28/28**、native **4/4**、faults **22/22** 六 jobs success；UI 与 gate 两 jobs failed。gate 统计 canonical 命令而非断言：Passed **358** / Failed **1** / Cancelled **0** / Interrupted **0** / Skipped **0** / Unexecuted **12**（371 条计划）；UI 执行 **16/28** 条，15 条命令通过、1 条失败、后 12 条未执行。唯一 root failure 仍是上述 ui2-visual 两个旧行高契约；没有 Artifact 或 gate 独立根因。该后续状态来自主线程补充，不表示本地修复后的新 CI；未重复拉取日志、重跑或取消旧 run。
- 原样本地复现同样 **55/57、exit 1**。随后仅在 TEMP 派生探针插入计算样式采集、保留旧断言，再次 **55/57、exit 1**。实际已加载 `tokens.css → styles.css → runtime-conversation.css` 等生产样式：Classic 最终正文与 Runtime `.rtc-output` 均为 **14px / 24px / 300**；生产重建的 Classic `progress` 为 **14px / 22.4px / 400**；三者均为 **`"ROND" 25` / optical auto**。
- **根因是本次 Typography 已核准角色变更后，两条旧测试契约遗漏同步，不是产品回归。** [当前规范](design-system.md#排版)明确消息正文 14px / 24px / Light；`styles.css` 的 final owner 与 `runtime-conversation.css` 的 output owner 使用 `--leading-message`，Classic work owner 仍保持 `--leading-prose` / Regular。未为 CI 回退产品，也未改工作行、颜色、几何或动画。

### 最小修改与本地实数

测试提交：**`18b7e50b0f0d101a193eb56e0de561e8485b1228`**，只改 [tests/ui2-visual.cjs](../../tests/ui2-visual.cjs)。C1 精确选择 final 与真实 `progress`，分别断言 300/14/24 与 400/14/22.4；C3 保留原 Runtime CSS probe，精确断言 300/14/24。两处同时检查 ROND / optical，期望为独立字面契约，**不从被测 Token / computed style 生成 expected，不接受两种正文行高，不放宽容差、不删或 skip 检查**。报告保留实际与期望字段，缺目标返回 null 并失败。

以下实际运行均为 **6436156d + 唯一测试 diff**，不是新提交 SHA 的 CI；其测试文件 SHA256 为 `d097279a7d4b3918ba8e1b5284ca95994c42a9ab8df0b7bfe85dc02a3b03d605`，与上述测试提交一致。Node **v24.22.1** / Windows 11，复用既有离线依赖；未运行依赖安装、真 Pi / 模型入口或真实用户数据写入。

| 实际命令 | 结果 / exit code |
| --- | --- |
| 修前 `node tests/ui2-visual.cjs` | **55/57、failed 2、skip 0；exit 1；11.885s** |
| 修后同命令 | **57/57、failed 0、skip 0；exit 0；10.763s**；总数仍 57，其余 55 条报告逐项相同 |
| `node scripts/run-test-group.mjs --group ui --results <TEMP>/canonical-ui/ui-results.json` | 当前 package 递归 canonical 计划 **371 leaves** 中 UI **28/28 命令全部完成、exit 全 0；126.790s**；没有复抄清单、改 CI 或只跑到第 16 条 |
| UI 组关键相邻与原未执行尾段 | Classic **55/55**、Runtime display **83/83**、组内 visual **57/57**；Theme **47/47**、smoke **1339/1339**；其余命令与独立退出码详见结构化结果，不混加不同统计口径 |
| `node tests/typography.cjs` | **15/15；exit 0** |
| `node tests/typography-visual.cjs --check-driver` | **11/11；exit 0**，不是真实渲染矩阵 |
| `node tests/font-picker.cjs` | **57/57；exit 0** |
| `node --check tests/ui2-visual.cjs`、`git diff --check` | **exit 均 0**；未变化的 55 条 claim、28 条 passed 记录与测试摘要已另作交叉校验 |

### 证据、等价与未运行

- 本次 TEMP 证据根：`C:\Users\21022\AppData\Local\Temp\pi-gui-typography-ci119-WlfhUO`。`before/`、`measured-before/`、`after/` 各留 `run.log` / `report.json` / `command.json`；计算值与实际样式加载表另在 `measured-before/measured-{classic,runtime}.json`。`canonical-ui/ui-results.json`、`canonical-ui/run.log`、`canonical-ui/command.json` 保存 28 条有序命令、状态、耗时和测试摘要；`validation-summary.json` 保存 57 项不减量 / 55 项未变 / 28 项完成的交叉校验。字体三项各有同名目录日志及退出记录，不复制长日志进仓库。
- 修后原驱动生成 **12 PNG**，保留 `after/c1-thread-layout.png`、`after/c3-reserved-probes.png` 等；已实际查看这两张。C3 仍为原测试侧 CSS probe，浮层覆盖下的截图不冒充可见真实 Runtime owner / glyph 或新全局验收；本次不重开此前已归档的矩阵。
- **产品树仍为 `283d02c836b52659c6cd9204e2acac042b4bba48`**；对实际构建提交 `5cca2f16` 核对 `public server electron scripts package.json package-lock.json` 的 `git diff --quiet` 为 **0**。本阶段只有 tests / docs，复用既有 App / SEA 构建输入等价，**无需重建、没有重新构建或替换安装**。
- **未运行：完整 `npm test`、其他四组 canonical、字体大矩阵 / 桌面 / 打包重验、新远端 CI。** 完整证明仍交给授权范围内的后续精确 PR CI；既有 run 失败不追认成功。Artifact 存储 / 共享进程身份及其测试 / CI 完全未改；`tests/html-artifact-process.cjs` 不在 UI 组，本阶段未运行、未修、未重跑它。未派子代理、未新建 worktree、未改 sidebar / glass / 认证 / 思考动画 / 版本。
- 本节交付 SHA 由最终消息固定；可用 `git log -1 --format=%H -- docs/ui/global-typography-acceptance.md` 解析。测试与报告分开提交；回滚使用新的 revert 提交分别回退本节报告提交与 `18b7e50b`，不撤销原产品或 main 合并。主线程仍须核对本地 diff 后另行决定推送，**本阶段无 push / PR 编辑 / merge / tag / release**。
