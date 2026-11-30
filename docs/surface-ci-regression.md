# 材质与会话视觉 CI 回归

分支 `fix/surface-ci-regression` 从 `origin/main` 的 `78bf30021dabc581338c7fc78365bcdc04703845` 创建。**当前仅实施后来获准的两项产品修复。玻璃配方及其 405 个未通过的压力断言保留；整体验收未通过。**

## 后续授权：Classic 工具行和浅色侧栏控件

本轮基线为前次 PR head `2e3762c5765af567da6af3bab5e85eb9bf7cd062`。[该次 Actions](https://github.com/HYJ1817/pi-gui/actions/runs/46358479073) 在合成提交 `56717cda16e8bcb557951264a9d9b231cdfe3a20` 得到 235 条通过、2 条失败、141 条未执行。它不证明下面的新代码状态。

- 产品提交 `96f14f19de1f10bcecc9808e0fbcc2bb06a6820a`：只改 `public/styles.css`、`public/tokens.css`。Classic 的 `#stream` 内，两种原生工具组角色分别用已有 `--font-weight-control` / `--font-weight-caption`（400）；不改字号、可见性、折叠逻辑、正文或 Runtime。嵌入工作记录时，产品仍按原逻辑隐藏内层组头，不把隐藏节点的计算样式说成可见的版式变化。
- 侧栏保留原来普通行的 muted/metadata。仅实色控件底（会话搜索、设置搜索、计数、项目操作和项目内结果提示）的次要文字取专用角色，浅色用原次要前景的 97% 和侧栏主前景的 3% 作 sRGB 混合。深色两个角色分别仍是 `#a3a3a3` / `#8f8f8f`；范围按钮、搜索图标、实际输入文字不改。没有改背景、模糊、透明度、持久化、动画、字库或窗口布局。
- 测试提交 `4d37b25cbe736a2476f416ac1be871b0295dbb0c`：`tests/surface-materials.cjs` 的同一双主题 × 5 个状态 × 3 个文字角色继续全测，只有 control 状态取控件实际颜色；新增深色颜色不变检查。`tests/t3-surface-consumers.cjs` 验证实际消费者和不受影响的元素。`ui2-visual.cjs` 及玻璃的所有断言未为本轮修改。

| 定向检查 | 修复前 | 修订后 |
| --- | --- | --- |
| `node tests/ui2-visual.cjs` | 65/67，exit 1 | **67/67，exit 0**；Chrome 中深浅主题都为摘要 12px/400、状态 11px/400。 |
| `node tests/surface-materials.cjs` | 2587/2994，20/24 组，407 失败，exit 1 | **2592/2997，21/24 组，405 失败，exit 1**。浅侧栏 13/15 → **15/15**；精确配方最低 **4.387439 → 4.562208:1**。暗侧栏仍为 15/15，最低 **5.341976:1**。总断言数 +3 是两项深色角色检查及解析新颜色的一次有效性检查。三组玻璃失败仍为 376/26/3；没有删减样本或四舍五入阈值。 |
| `node tests/t3-surface-consumers.cjs` | 8/8 | **9/9，exit 0**，新增角色接线及不受影响的图标/文字检查。 |

还通过：字体 15/15、偏好 21 组/109 断言、主题 47/47、Classic 55/55、Runtime 83/83、思考动画 90/90、侧栏布局 35 组/513 断言、侧栏项目交互 27/27、设置验收 20/20、原语 9 组、按钮设计 Node 6/6 与 Electron 44/44，均 exit 0。恢复旧浅色墨色的内存负控会在 **4.387439:1** 被拒绝；只把实际搜索 placeholder 接回旧色，消费者套件也会从 9/9 变为 8/9、exit 1。修前后 13 个玻璃子矩阵的通过数、最低值和触发条件逐行一致。`--validate` 仍为 378 条；完整 canonical 取本次新提交的 PR Actions，不在本机跑全量。

独立增量复审对照 `2e3762c5` 检查了这四个改动文件：未发现新增 Blocker、Important 或 Nit。复审者独立复现侧栏深浅各 15/15、消费者 9/9，并用 8 项选择器检查核对 Classic 范围、Runtime 排除和原有显示条件；未以此代替 GUI 验收。另定向执行此前 CI 因 UI2 红灯而未到达的前端 `smoke.cjs`，**1340/1340，exit 0**，不是其余未执行命令的证明。

独立工作树从已有缓存离线执行 `node scripts/build-app.mjs --rebuild`，21.520 秒、exit 0，产出本工作树的 SEA 和桌面包。源码、staging 和桌面包的 **698/698** 个前端文件逐字节相同，共 39,772,082 字节，路径/NUL/文件摘要/LF 集合 SHA-256 为 `5fdca783fededc0b1c4c0ce2c01b0cb809abd08291ae41728940b9b449da3a60`。保留既有的 SEA 签名提示和 PDF 字体许可审查提示；未替换用户安装，不冒称签名或已安装窗口验收。回滚此授权增量时，配对还原上述产品/测试提交并重建；不涉及用户数据。

---

**以下是 `2e3762c5` 的历史证据。** 当时只改 `tests/surface-materials.cjs`（配方/栅格分歧诊断）、`tests/ui2-visual.cjs` 与专用 `tests/ui2-semantic-text.cjs`（双主题语义、真实 DOM 字重）、`tests/design-system-buttons.cjs`（按钮测试的文档焦点前提）以及报告和原图；历史的“未授权”“失败”均指该版本，不覆盖上方后续授权和结果。

## 先区分引入、接线与观察点

| 事件 | 证据 |
| --- | --- |
| 最后一个成功的字体基线 | [`0af84faa` main push](https://github.com/HYJ1817/pi-gui/actions/runs/46242272154)：371/371 条命令、UI2 57/57。此时材质套件不存在，不能推论旧代码通过了当前的材质矩阵。 |
| 产品配色变化 | [`616a1c13`](https://github.com/HYJ1817/pi-gui/commit/616a1c1322becfd4723017454a53921b9050b859) 的直接父提交就是上述字体基线。引入真实透射的菜单/Composer、独立 Dialog 遮罩、浅侧栏 zinc 色阶及 DS → UI 桥。`tests/ui2-visual.cjs` 当时没有改；从字体基线一直到本次 main 都是 blob `3fe52acbf0dd04ed9dbbb7605184782d5536110a`。 |
| 材质测试接入 | [`096328f7`](https://github.com/HYJ1817/pi-gui/commit/096328f7c4d23b771f499271934d849c68f10a10) 新增材质矩阵，并将七条展示命令接入 canonical：371 → 378。这是观察到四组失败的测试接线，不是改色提交。 |
| 首次与后来运行 | [首次 main 失败 `a966e4a8`](https://github.com/HYJ1817/pi-gui/actions/runs/46275522329)、[`99c27ad4`](https://github.com/HYJ1817/pi-gui/actions/runs/46280314244)、[`f1f5b4e7`](https://github.com/HYJ1817/pi-gui/actions/runs/46294964074)：材质 2513/2920，UI2 54/57。[PR 取消运行](https://github.com/HYJ1817/pi-gui/actions/runs/46346707530) 的 UI2 已失败，Core 第 88 条被 SIGINT 取消，**没有运行到材质套件**。 |
| 模型/用量弹层接线以后 | [`57a33157`](https://github.com/HYJ1817/pi-gui/commit/57a33157c760398f7423133ff706813ab6bfbe70) 改材质归属；[`0679b7ec`](https://github.com/HYJ1817/pi-gui/commit/0679b7ecbca7790fadd80d52dd011c3cedb090e4) 增加 69 条断言，全部通过，原 407 条失败不变。[PR 合并前完成的失败运行](https://github.com/HYJ1817/pi-gui/actions/runs/46347437696) 与 [合并后的 main](https://github.com/HYJ1817/pi-gui/actions/runs/46350337366) 都是 2582/2989（19/23 组），UI2 54/57。 |

在上述最新 main、attempt 1 上，[Core](https://github.com/HYJ1817/pi-gui/actions/runs/46350337366/job/141622282059) 第 167/296 条、[UI](https://github.com/HYJ1817/pi-gui/actions/runs/46350337366/job/141622282056) 第 16/28 条退出 1。[gate](https://github.com/HYJ1817/pi-gui/actions/runs/46350337366/job/141628509214) 如实报告 235 passed / 2 failed / 141 unexecuted（Core 129、UI 12）。Security、Native、Faults、Electron build、Test plan 通过。后续未知命令不计通过。

对 `616a1c13^` 的三个实际绘制者做了只读对照：浅侧栏搜索 placeholder 是 `#606060` / `#f5f5f5`，**5.768071:1**；暗色普通危险菜单行是 `#f87171` / 实色 `#282828`，**5.329893:1**；暗色 Runtime 草稿警告是 `#fbbf24` / `#212121` 的 96% 背景，同样叠在白色上约 **8.598:1**。这是对旧声明的计算，不是旧截图。新配方使这些特定组合不足；407 个失败断言也不能全都各自算作一个可见的历史产品缺陷。

## 材质：解释两个临界差异，不改变 AA 判定

`node tests/surface-materials.cjs` 在精确基线复现 **2582/2989，19/23 组，exit 1**。测试读取 `tokens.css` 和公共材质表，按 owner 解析继承的自定义属性、OKLCH、premultiplied `color-mix` 与透明度，不是用字符串比较 RGB。滑块给根设置百分比。菜单 alpha 为 `0.18 + 0.82p`；输入框和同材质弹层 alpha 为 `p`；Dialog 先在后景上画 64%（暗）/60%（浅）的独立遮罩，再画卡片。光靠重复加层、把菜单当实色或读早期 76% 保底方案，都会改变被测产品。

**交叉核对方式。** 本地 Chrome 158.0.8127.88，加载当前入口的 34 张样式表。把 1842 个对比度场景的 owner 计算色交给 Chromium 2D sRGB 画布顺序绘制，读取 8 位通道，与原 Node 矩阵逐项对照。这是均匀后景的**配方**对照，不是 1842 个产品截图。只有深色 dropdown、80%、白底、normal 的 muted/faint 两项跨过门槛；这两个角色是同一颜色。进一步在真实 `openActionMenu` 中采样了需要可读的 `.action-menu-note`（禁用原因的独立说明，不是禁用按钮）。前景计算色转 8 位得到 `(161,161,161)`，截图中说明文字右侧的无字形背景为 `(56,56,56)`，**4.538439:1**；用未量化的浮点通道直接算是 **4.497018:1**。

独立复审否决了以 8 位量化结果作为门槛的第一版（2588/2993，405 失败）：实拍证明这台设备的 sRGB 输出，不证明其他栅格化/色彩管理路径必定相同。最终保留**精确配方的原始门槛**；将 8 位估算独立列为诊断，只在两者跨越门槛时并列打印，绝不取两者中更有利的值。全矩阵有 1840/1842 个 CSS/Canvas 判定相同，两条不同；8 位端点估算在本机与 Canvas 的门槛判定 1842/1842 一致，但实际通道最多仍有 2 个码值差异，不把估算冒充任意设备的 Skia 实现。复杂后景或图形的相邻色另做渲染验收。

| 场景（矩阵断言，并非不同控件数） | 失败数：旧 → 新 | 结论 |
| --- | ---: | --- |
| 实色侧栏 | 2 → 2 | 浅色 zinc-500 文字叠 zinc-100 控件底：精确配方 4.387439:1，8 位估算 4.391841:1。不是玻璃或模糊计算造成。实际消费者可见侧栏搜索 placeholder、设置侧栏计数的前景/背景规则。 |
| 四配方小字和焦点 | 376 → 376 | 327 条文字 <4.5、49 条焦点 <3；两条在本机 8 位实像过线的配方断言仍失败。保留深浅、黑白、四档、各状态。`surface` 是有配方但未定位到当前显式使用者的压力样本，不把每种角色/状态组合都冒充实际界面。 |
| 危险操作 | 26 → 26 | 菜单配方 12、Composer 配方 14。四种 tint 是完整压力矩阵；真实 ActionMenu 的危险行普通态透明，hover/focus 使用 10% danger tint，并不使用所有按钮 tint。深色 40% 真实菜单危险行普通态 **2.483256:1**，已远低于 4.5。 |
| 状态文字 | 3 → 3 | 均是无模态遮罩的 Composer warning（13/16，精确配方最低 2.075260:1）；不能给输入框虚构一层 Dialog 遮罩。Dialog 状态 **384/384**，独立实色 Provider 菜单 **4/4**；后两者不是根因。它们不是对任意子节点 opacity 的保证。 |

最终 **2587/2994，20/24 组，407 失败，exit 1**。新增五个计算断言覆盖 21:1、门槛两侧的相邻灰、精确 CSS 失败/同一色块 8 位过线的成对样本。内存中分别把 gate 输入改为 8 位、把比值取到一位小数、把诊断读数伪装成未量化值，三种错误都被拒绝（`ERR_ASSERTION`）。原 2989 条无删减；无不利后景被换成主题自身画布。

### 相同条件的两次真实渲染

使用离线 `tests/visual-harness.cjs`、两个独立临时 Chrome profile、同一 `public` tree `dda9d07a254c83ab37ee7e22fec50682abcb2304`，920×680 CSS px、DPR 1、默认字体缩放。真实页面上打开公共动作菜单；黑/白后景是明确的对向压力夹具。以左上角为原点，说明文字采样点 `(225,200)`，危险行采样点 `(225,138)`，均在元素内无字形的右侧区域；不使用抗锯齿边缘估算前景。另用 Node/zlib 独立解码归档 PNG，核对深色 80%、深色 40%、浅色 40% 对应的灰阶分别为 56、134、130。复测可用离线 harness 的 `#navHome` 作锚点，把普通、危险、带 `disabledReason` 的禁用项交给 `openActionMenu`，在 menu 的下一层放均匀对向背景，用 `surfacePreferences().setOpacity(p)` 切四档；不改菜单本身的 CSS、不点击危险操作。每个主题四档取证两遍，共 **8 对原图逐字节相同**；以下三个代表场景保留两次独立捕获的原始 PNG。

| 场景 | 测试变更前 | 测试变更后 | 对比与成对 SHA-256 |
| --- | --- | --- | --- |
| 深色 40% / 白底 | [原图](ui/surface-ci-regression-evidence/before-menu-dark-40.png) | [原图](ui/surface-ci-regression-evidence/after-menu-dark-40.png) | 说明 **1.409166**，危险文字 **2.483256**；`5b775ac1f71ad7c641b1a9e271fa863118356ef4a493818c0881247eb17200c2` |
| 深色 80% / 白底 | [原图](ui/surface-ci-regression-evidence/before-menu-dark-80.png) | [原图](ui/surface-ci-regression-evidence/after-menu-dark-80.png) | 说明 **4.538439**；`19ee0f51dd6e4a4e569d5683b79fc96339b9636735f95c2b6aff9150dc5d5877` |
| 浅色 40% / 黑底 | [原图](ui/surface-ci-regression-evidence/before-menu-light-40.png) | [原图](ui/surface-ci-regression-evidence/after-menu-light-40.png) | 说明 **1.256161**，危险文字 **3.758165**；`24a17a4c8ce5117135d349f1e8173011c1184e4d285cf69297fa833648f6875d` |

四档 40/60/80/100 说明文字实测分别为：暗 **1.4092 / 2.4715 / 4.5384 / 7.3086**；浅 **1.2562 / 2.1022 / 3.2890 / 4.8274**。反差低不是未加载样式，也不只发生在最小档。

### 正常沙箱 Electron 的可见控件

另在 Electron 44.4.3、DPR 1、1320×820 用离线应用 renderer 实测（该矩阵未跑窄窗）。确认 `sandbox:true`、`contextIsolation:true`、`nodeIntegration:false`，实际字形包含 Allo Variable 与 MiSans。深浅 × 40/60/80/100 × 应用字体 100%/150%，分别取普通、hover、按下、选中、键盘焦点的适用场景。首轮 40/41 项驱动检查、640 PNG、236.866 秒；补充 38/39、160 PNG、83.376 秒。两次 Electron 均 **exit 1**；首轮外层 wrapper 未传播失败而返回 0，不算通过。

800/800 张 PNG 的大小、SHA-256 和尺寸核对相符（共 170,938,125 字节）。1408 个候选观察剔除 240 个被补测替代的行和 80 个同一模型项的重复别名后，**804/1000 达标，196 个失败，另 88 个未验证**。8 次失败是正常可达的浅侧栏 placeholder，188 次是明确标注的相反亮暗压力后景；不是 196 个独立产品缺陷。1000 个有效点在同条件第二次截图中的背景 RGB 都相同。未验证的 88 项是离屏/隐藏文字或缺少无字形采样背景。焦点环的完整光栅化边缘/面积验收未完成，不从配方的 49 条失败反推 49 个实物缺陷。

- [浅色侧栏搜索](ui/surface-ci-regression-evidence/electron-light-sidebar.png)：真实常规背景，不需要极端夹具。placeholder 前景 zinc-500、背景实像 `[244,244,245]`，**4.393:1**。同色搜索图标的门槛是 3:1，不据此重复报为第二个文字缺陷。
- [深色 40% Classic 输入框](ui/surface-ci-regression-evidence/electron-dark-composer-40.png)：白色压力后景，placeholder **1.008:1**。真实菜单的危险行在同类压力后景 hover **2.473:1**。
- [深色 40% 模型列表 / 字体 150%](ui/surface-ci-regression-evidence/electron-dark-model-40-font150.png)：真实模型选择器采用 Composer 材质，选中条目的该类样本最低 **2.285:1**。对向纯色是有意的边界输入，不冒称普通会话总是这样。
- [上下文弹层警告](ui/surface-ci-regression-evidence/electron-dark-context-warning-40.png) 和[超长草稿自然触发的 Runtime 警告](ui/surface-ci-regression-evidence/electron-dark-runtime-warning-40.png)：暗色 40% / 白色压力后景下均为 **2.074219:1**，正常主题后景的警告样本达标。补充矩阵保持输入框实际宽度与后景层的邻接，16/16 布局保护通过，替换了首轮已关闭的上下文弹层与 Runtime 模糊边缘采样。
- 重命名 Dialog 不能套用 Composer 结果：其独立遮罩在场，128/128 个有资格的测点都通过，最低 **4.647:1**。完整 Environment/Provider 状态矩阵、正常生产 main、打包窗口均未在本轮实测。

## 会话 UI2：保留层级与语义，不锁旧调色板

`node tests/ui2-visual.cjs` 基线 **54/57，exit 1**。第一项并不是固定 RGB：`9fd3746c` 加入的断言要求 12px 摘要与正文异色及约 120ms 的过渡。暗色 DS 明确让 secondary 与 primary 同色（材质测试也固定了此配方）；实际 14px 正文、12px 可展开摘要和 11px 弱状态不是同一层级。另两条角色断言出现于 `d5ba8aa3`，固定灰 `rgb(176,176,176)`（旧 t3）与 `rgb(189,189,189)`（旧 t2）始自 `58e7f8cb`；11px 契约见 `e7781e00`。它们先于新产品配色存在，UI2 早在 `5f8a7671` 已进入 canonical。

改后的断言检查相应组件的语义角色，而不把换色本身当作失败。双主题另查正文 > 摘要 > 组状态的字号、主/次/弱的可见层级、中性色回退和按实际背景计算的文字 AA；未知状态还必须中性且不同于运行、成功、失败、警告。保留字号、过渡、已知状态、折叠与焦点等原检查，没有用简单的“读取同一变量两次”作为通过依据。`tests/ui2-semantic-text.cjs` 只由此测试使用。暗色中 245 灰的摘要和 161 灰的弱文字，在该会话测试画布分别为 19.262、8.128:1；浅色主/次/弱分别为 17.269、14.518、4.705:1。这些数值不是对任意透明弹层的证明。

兼容探针裁图：[修改前](ui/surface-ci-regression-evidence/before-ui2-roles.png)、[修改后](ui/surface-ci-regression-evidence/after-ui2-roles.png) 的深色作图字节相同；[浅色实测](ui/surface-ci-regression-evidence/light-ui2-roles.png)。这些是测试构造的 A/B 形状，不用它们证明真实 Classic 工作记录的字重。

**另行发现的产品缺陷。** 页面实际生成的 `.conversation-work-log > .conversation-work-list` 后代中，12px 工具组摘要按钮和 11px 组状态均继承 300，不是设计规范的 Regular 400（这也不是“暗色主次同色”）。`3a1219210e4e4df8c29e12a304f1fbc216b2992d` 给 body 接入 Light 300；原按钮 `font:inherit`、状态继承祖先，此工作记录不在 `.execution-turn` 的 400 作用域内。该问题在侧栏配色之前即存在；旧 UI2 没检查它，所以字体 CI 曾全绿。保留基于真实节点的检查。若授权，候选仅为这两个局部角色接已有 `--font-weight-control` / `--font-weight-caption`，不改字号、字库、所有正文或思考动画；本次未实施。

最终在测试提交 `c0f11e6e1d9342c403597dc687ff606a697c2b0e` 独立 TEMP 重跑：**65/67，exit 1**。57 条原检查仍在：三条旧颜色检查已修正并通过；新增 10 条（每主题 5 条），仅两个真实工作记录字重守卫失败。首轮尚未加入该守卫时的 65/65 不代表最终状态。临时负控覆盖字号拉平、弱色层级拉平、secondary 指向错误色、浅色低对比、未知状态染运行色，以及仅让浅色 primary/secondary 同色；各自失败。暗色同色的例外不放行浅色层级丢失。最终核对基线 54 个原通过项全部仍通过。另在 1440×900、700×600、深浅主题、DPR 1 下比较两种探针，共 16 张同条件前后原图：336 项计算样式属性没有变化。该 UI2 专项以无头 Chrome 158 的离线夹具运行，不作为正常沙箱证明。

## 相邻定向与范围

Win32、Node 24.22.1；`node tests/theme.cjs` **47/47**、`node tests/surface-preferences.cjs` **21/21 组、109 断言**、`node tests/t3-surface-consumers.cjs` **8/8**、`node tests/typography.cjs` **15/15**、`node tests/primitives.cjs` **9 个具名组**、`node tests/ui2-classic.cjs` **55/55**、`node tests/ui2-runtime-display.cjs` **83/83**，均 exit 0。`node scripts/run-test-group.mjs --validate` exit 0：Core 296、UI 28、Security 28、Native 4、Faults 22，共 378，只核对清单，不代替执行。

对 `tests/design-system-buttons.cjs` 的相邻检查首轮是 Node **6/6**、Electron **39/40，exit 1**：浅色按钮虽是 `activeElement`，却没有实焦点轮廓。初次日志没有记录窗口是否激活，不能倒推出当时操作系统的焦点状态，也不是上述 main CI 的首个红项。用不激活桌面的窗口复查，真实键盘事件确实把活动节点从锚点移到按钮，但 document 无焦点时 `:focus` / `:focus-visible` 均不成立。原测试从 `9e565bcd` 起没有验证这个前提；这与 T3 配色提交无关。测试现在只在临时 Electron renderer 中建立文档已聚焦的前提；Chromium 仍从真实 pointer/Tab 选择 modality，未强制 CSS 伪类。鼠标负控、Tab 事件来源、实际轮廓线宽/偏移/语义色均需通过。它证明的是 renderer 按钮样式，不是系统窗口激活行为。最终 Node **6/6**、Electron **44/44**，exit 0；两主题原 2px 断言都保留。临时取消真实 Tab 是 40/44，移除轮廓是 42/44，各自非零退出，不能模拟出假绿。诊断中在页面导航前建立 CDP 焦点曾触发 watchdog，这次没有被计成通过；最终顺序是导航后建立上下文。

## 独立复审

增量复审复核了未舍入的 AA gate、五个边界断言与三种错误变体、双主题语义和真实工具行守卫，以及按钮夹具的焦点条件。**本轮新增 Blocker 0 / Important 0**；第一轮的 8 位替代 gate 问题已修复。保留一项既有测试基础设施风险：按钮 harness 在进入 `try/finally` 前等待启动 URL，若此处超时，直接子进程可能未被回收；没有证据把当前 CI 红灯归因此项。本轮不扩展到子进程生命周期重构。无 Tab 负控来自清理收尾前的驱动，移除轮廓的负控与最终驱动摘要相符；未将早期负控说成最终版本的完整复跑。测试改动复审不代替产品验收。

## 决策边界

不能通过改测试修好这些实际不足。优先候选是**只调整在对应表面绘制的文字/状态/焦点**：例如把浅侧栏控件上的小字映射到实测过线的局部 ink，而不是把所有 sidebar 文字或全局 muted 加深。半透明表面的后景跨亮暗，单一固定前景不能普遍保证 4.5:1；须先验证现有文字所在行或控件**局部**的可读底色，对焦点测其真实相邻颜色，不预设一定只改一个 Token 即可解决。这样的改动可能只让文字附近稍实、焦点在反差后景上更清楚；必须先看窄范围样张并获产品授权。本次不实现、不改滑块，不改整个材质或窗口。

在没有新产品授权的前提下，当前不能同时做到“所有 AA 和真实字重断言有效”与“完整 CI 全绿”。颜色测试通过不抵消真实字重守卫，其余作业通过也不抵消首个失败；合并验收仍为未通过。完整证明走本 PR Actions，不在本机反复运行 `npm test`。回滚只需还原本 PR 的测试/验收文档提交，无产品、安装或用户数据迁移。未授权合并或发布。
