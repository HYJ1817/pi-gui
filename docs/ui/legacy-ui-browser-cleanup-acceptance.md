# Legacy UI 与 Browser 清理集中验收

状态更新（2026-12-06）：R1–R5 的源码修复、定向测试、真实 Chromium 渲染和正式 packaged
Electron 原生验收已完成。[PR #134](https://github.com/HYJ1817/pi-gui/pull/134)
已合并至 main，合并提交为 `c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a`。
以下测试数字绑定原提交和环境；原阶段“不创建 PR/未合并”是当时授权状态。
该合并提交的 [main CI](https://github.com/HYJ1817/pi-gui/actions/runs/47629248235)（push、attempt 1）共 8 个作业，全部通过。未打 tag、未发布。

## 一、最新 main 基线

- 分支：`fix/legacy-ui-browser-cleanup`
- `origin/main` 基线：`6518da650cf7375fa422b41d53cc07b58aa0166a`
- 该提交是全局动画 P2、PR #133 合并后的 main。
- 原实现阶段本地完整 `npm test` 按用户要求未运行；当时未创建 PR，故原阶段没有
  canonical CI 结果。后续已创建并合并 PR #134；这不把下文定向结果追认为完整链证明。

## 二、五项历史问题在修复前的实际状态

| 项 | 修复前实际状态 | 是否复现 |
| --- | --- | --- |
| R1 | Browser Surface 隐藏、DOM rect 为 `0x0` 后，原生 `WebContentsView` 仍参与合成并接收 OS 点击 | 是。f0220686 与 P2 版本均可复现；原生 hit 从 `[3,0,0,0]` 增为 `[3,1,0,0]` |
| R2 | 审计已知四处产品原生 `select`；范围扫描又确认协同画布有四处：Browser Profile、项目默认模型、思考强度、备用模型、连线目标、对齐动作、布局方向和导出背景，合计八处 | 是 |
| R3 | 外观、信息、快捷键及部分编辑器普通行继续沿用 tile 或逐行装饰边框 | 是 |
| R4 | 信息页内容上限为 `760px`，系统和浏览器设置页为 `880px` | 是 |
| R5 | 搜索型 Font/Theme Picker 缺少 Home/End；异步选择可能用旧 catalog；IME 期间的实时刷新会重绘输入关联的菜单；项目模态关闭时未统一销毁 Picker | 是 |

R1 的修复前视频与命中证据在
[native-desktop-before.mp4](legacy-ui-browser-cleanup-evidence/native/native-desktop-before.mp4)；
同一 hidden Browser 的 before 帧显示它仍覆盖 Terminal。R2–R5 的 29 张 before
截图位于
[`legacy-ui-browser-cleanup-evidence/before/`](legacy-ui-browser-cleanup-evidence/before/)。

## 三、对应根因与源码位置

### R1

根因有两层：

1. Runtime detach 只把 `WebContentsView` 停到应用表面下方，没有调用
   `setVisible(false)`。相交矩阵仍参与窗口合成，最上层原生页继续接收输入。
2. renderer 的 bounds 与 occluded 请求没有顺序围栏。较慢的旧 bounds 可在
   更新的 hidden/occluded 状态之后到达，重新放置或显示旧视口。

修复位置：

- `electron/browser-view.cjs`：attach 恢复可见；detach 将同一 view 停在应用
  表面下并显式隐藏。
- `electron/preload.cjs`：每个 bounds/occluded 请求注入单调
  `presentationRevision`。
- `electron/browser-runtime-host.cjs`：主进程拒绝缺失或非正安全整数
  revision。
- `electron/browser-runtime-tabs.cjs`：每个 Runtime scope 只接受严格递增
  revision；隐藏时清空 geometry；迟到更新返回 `stale_presentation`。

修复没有销毁或重载页面，也没有把 z-index、透明遮挡层、固定延迟或关闭
sandbox 当作修复。

### R2

审计已知的四个产品原生 `select` 分别位于：

- `public/browser-tabs-toolbar.js`
- `public/project-config.js`
- `public/ui/fallback-settings.js`

扩展扫描另确认协同画布仍有四个产品原生 `select`：

- `public/collab-canvas.js`：`edgeTarget`、`alignAction`
- `public/collab-canvas-productivity.js`：`layoutDirection`、`exportTheme`

这些调用直接使用系统菜单，绕过共享 Picker 的锚点定位、材质、选中语义、
P1 展开/退出动画和键盘焦点管理。协同画布与主应用使用不同 `Document`；
整改同时让 Picker 与 Anchored Menu 使用调用方提供的 owner document，
避免跨文档事件与定位失效。

### R3、R4

- `public/appearance.js`、`public/about.js`、`public/editor-settings.js`
  的普通设置行没有显式关闭 tile 与 divider。
- `public/ui/shortcut-help.js` 及 `public/styles.css` 中快捷键行仍带逐行
  tile/细线。
- `public/styles.css` 的信息页有单独的 `760px` 上限，其他页面使用
  `880px` 基线。

### R5

- `public/ui/picker.js` 的异步 `onSelect` 完成后没有 generation guard。
- `public/ui/font-picker.js`、`public/ui/theme-picker.js` 没有完整区分
  composition 与普通 input，也没有 Home/End 边界操作。
- Font/Theme 搜索菜单在异步字体刷新时直接重建列表，可能破坏 IME 关联。
- 项目设置模态关闭路径没有销毁 Picker 和 Fallback editor。

## 四、实际修改文件清单

R1 独立回滚边界：

- `electron/browser-view.cjs`
- `electron/browser-runtime-host.cjs`
- `electron/browser-runtime-tabs.cjs`
- `electron/preload.cjs`
- `tests/browser-runtime-electron.cjs`
- `tests/browser-runtime-tabs.cjs`
- `tests/browser-viewport-safety.cjs`
- `tests/browser-workbench-electron.cjs`
- `tests/runtime-browser.cjs`
- `tests/browser-live-electron.cjs`
- `tests/fixtures/browser-live-shell.html`

UI 独立回滚边界：

- `package.json`
- `public/about.js`
- `public/appearance.js`
- `public/browser-tabs-toolbar.js`
- `public/editor-settings.js`
- `public/project-config.js`
- `public/styles.css`
- `public/system-settings.css`
- `public/ui/fallback-settings.js`
- `public/ui/font-picker.js`
- `public/ui/picker.js`
- `public/ui/shortcut-help.js`
- `public/ui/theme-picker.js`
- `public/ui4-pane.css`
- `tests/fixtures/browser-settings-electron-scenarios.cjs`
- `tests/model-fallback.cjs`
- `tests/settings-picker-cleanup.cjs`
- `tests/settings-ui-renderer-visual.cjs`

协同画布 Picker follow-up 独立回滚边界：

- `public/collab-canvas-productivity.js`
- `public/collab-canvas.js`
- `public/collab-productivity.css`
- `public/collab.css`
- `public/ui/anchored-menu.js`
- `public/ui/picker.js`
- `tests/collab-advanced-editing.cjs`
- `tests/collab-canvas.cjs`
- `tests/collab-productivity.cjs`
- `tests/fixtures/z4-4b-productivity-electron.cjs`

文档与证据回滚边界：

- `docs/ui/design-system-update-audit-2026-12.md`
- `docs/ui/global-motion-p2-acceptance.md`
- `docs/ui/legacy-ui-browser-cleanup-acceptance.md`
- `docs/ui/legacy-ui-browser-cleanup-evidence/`

## 五、Browser 原生视图可见性状态链路

显示条件按以下顺序收敛：

1. 当前 Runtime/workspace/session scope 属于活动 owner。
2. 右侧工作面板已打开且 Browser Surface 已激活。
3. Browser 标签已选中。
4. Browser DOM 容器可见，且不在 `hidden`、遮挡或 modal/menu 的 native
   exclusion 状态。
5. renderer 计算出的 viewport bounds 是有限、正尺寸且位于应用 client area。
6. 当前控制状态允许原生输入。

请求链：

```text
right pane / Surface / Browser tab state
  -> DOM visibility + getBoundingClientRect
  -> preload bounds/occluded + monotonic presentationRevision
  -> pi-gui:runtime-browser-* IPC
  -> runtime host revision validation
  -> runtime tabs strictly-increasing revision fence
  -> geometry=null when occluded
  -> Browser controller attach/setBounds or detach
  -> WebContentsView setVisible(true/false)
```

任一条件不满足时，controller 保留同一 WebContents 和页面状态但隐藏/停放
原生 view。重新满足条件时，使用新的 bounds/revision 恢复同一 view；不重建、
不重载。旧 IPC 只能得到 `stale_presentation`，不能重新显示隐藏 view。

页面隐藏只影响原生合成与输入，不停止后台 WebContents；Agent 仍可执行
允许的 snapshot、fill 等操作。

## 六、Browser 修复前后的真实点击命中证据

正式验收使用 portable `dist-app/Pi GUI-win32-x64/Pi GUI.exe` 原始入口，
不是测试 renderer 的 DOM 断言：

| 证据 | Before | After final |
| --- | ---: | ---: |
| 隐藏 Browser 的 trusted OS click 增量 | `[0,1,0,0]` | `[0,0,0,0]` |
| 隐藏 Browser DOM bounds | `0x0` | `0x0` |
| 活动 Surface | Terminal | Terminal |
| 同 xterm/PTY 三轮往返 | 保持 | 保持 |
| 四 Browser 标签的 document/WebContents | 保持 | 保持 |
| URL、表单、选区、滚动、history、动态 JS | 保持 | 保持 |

- Before 视频 SHA-256：
  `ff6dab76d3744074325a544ef79bbe68141828c985fc7665f4664594d9479efe`
- After 视频 SHA-256：
  `4677ec3caedadb3e7533cb002199cb20ae7f53fd5f44ad65c9f47819a8879369`
- 正式 packaged 原生检查：**28/28，0 failed**。
- After DXGI 视频为 1200×820、约 30fps、8.30 秒；隐藏点击位于 4.57 秒。

完整机器可读材料：

- [native/report.json](legacy-ui-browser-cleanup-evidence/native/report.json)
- [native/hashes.json](legacy-ui-browser-cleanup-evidence/native/hashes.json)
- [native/README.md](legacy-ui-browser-cleanup-evidence/native/README.md)
- [hidden before/after 拼图](legacy-ui-browser-cleanup-evidence/native/native-hidden-before-after.png)
- [after 视频](legacy-ui-browser-cleanup-evidence/native/native-desktop-after.mp4)

当前最终包 exe SHA-256：
`af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`。
包内 `public/` 与当前源码逐字节一致，tree SHA-256：
`ef89e2db6e7800b0a0cdbcc011d23a32d96402b346c9c1138e04867c854dad22`。

## 七、原生下拉选择器整改前后清单

| 控件 | Before | After | 保留行为 |
| --- | --- | --- | --- |
| Runtime Browser Profile | `.runtime-browser-profile` 原生 select | 公共 `createPicker`，`tabBehavior: 'advance'` | profile 值、可用性、创建新标签、URL 继承、禁用/空状态 |
| 项目默认模型 | 原生 select + optgroup | 共享 Picker；原选项顺序与分组进入可见标签 | 下标到 catalog 的原有取值、失效标记、fallback refresh、保存 |
| 项目思考强度 | 原生 select | 共享 Picker | 空值、完整 thinking levels、重置和持久化 |
| 自动备用模型 | 原生 select | 共享 Picker + 原添加按钮 | 模型 identity、动态 catalog、去重、主模型排除、20 项上限 |
| 协同画布连线目标 | `edgeTarget` 原生 select | 共享 Picker；使用协同画布 owner document | 节点选项、当前选择、只读/禁用、动态图更新和提交路径 |
| 协同画布对齐动作 | `alignAction` 原生 select | 共享 Picker；使用协同画布 owner document | 对齐动作值、至少两个节点的启用条件及原提交路径 |
| 协同画布布局方向 | `layoutDirection` 原生 select | 共享 Picker；使用生产力工具栏 owner document | `LR`/`TB` 值、预览、失败保留和布局结果 |
| 协同画布导出背景 | `exportTheme` 原生 select | 共享 Picker；使用生产力工具栏 owner document | light/dark/transparent、SVG/PNG 导出、取消和失败行为 |

最终产品源码扫描为：用户可见的原生 `select` 创建为 **0**。仍有两个匹配是
`public/runtime-conversation.js` 中 hidden、non-focusable 的诊断镜像，不是
用户控件；`public/ui/picker.js` 与 `public/ui3-model-picker.js` 的匹配是注释；
`public/vendor/file-preview/pdf.js` 的控件属于第三方 PDF 运行时，明确排除。
测试 fixture 中为对照保留的原生控件不属于产品界面。

## 八、设置页面视觉对比

真实 Electron 渲染证据包含 29 张 before、32 张 after，共 61 张 PNG；
28 组严格配对、1 个 before-only 原生 fallback 对照和 4 个 after-only
Picker 打开状态。全部 PNG 签名有效、hash 唯一，前后 renderer console
errors 均为 0。

- Appearance：主题、字体、字号、透明度和高级设置使用平坦设置行；保留
  错误提示、焦点和辅助说明。
- Info：重启 Pi、更新、日志、反馈及系统信息普通行不再各自形成 tile；
  系统未知、失败和确认零值语义保持不变。
- Shortcut：新增、编辑、禁用、删除、冲突和恢复默认逻辑未改；每行不再绘制
  tile/无关边框。
- Editor：普通设置行采用同一平坦语义。

代表图：

- [Appearance before](legacy-ui-browser-cleanup-evidence/before/appearance-dark-1320x820-top.png)
  → [after](legacy-ui-browser-cleanup-evidence/after/appearance-dark-1320x820-top.png)
- [Info before](legacy-ui-browser-cleanup-evidence/before/info-dark-1320x820-top.png)
  → [after](legacy-ui-browser-cleanup-evidence/after/info-dark-1320x820-top.png)
- [Shortcut before](legacy-ui-browser-cleanup-evidence/before/shortcut-dark-1320x820-top.png)
  → [after](legacy-ui-browser-cleanup-evidence/after/shortcut-dark-1320x820-top.png)

## 九、页面宽度统一结果及必要例外

公共设置详情 token：

```css
--settings-detail-content-max: 880px;
max-width: var(--settings-detail-content-max, 880px);
```

在 `<=900px` 时使用共享水平 padding，不增加页面级专属宽度补丁。

| 页面 | Before, 1320 CSS px | After, 1320 CSS px | After max-width |
| --- | ---: | ---: | --- |
| Appearance | 947px | 880px | 880px |
| Info | 760px | 880px | 880px |
| Shortcut | 947px | 880px | 880px |

在 700×600 窄窗口，内容卡由 362px 调整为 418px；页面与卡片横向 overflow
均为 0。125% 字体缩放和 125% page zoom 均纳入截图，未出现按钮重叠、长路径
被裁切或异常横向滚动。快捷键表格等确实需要横向空间的既有语义例外继续使用
各自的真实布局需求，没有为普通页面新增例外。

## 十、Picker 键盘交互验证结果

共享 Picker 与搜索型 Picker 已验证：

- Enter/Space 打开；ArrowUp/ArrowDown 移动活动项。
- Enter 提交；Escape 逻辑关闭并恢复 trigger 焦点；Tab 按 `advance` 进入下一
  控件。
- Home/End 移到可用边界。
- 跳过禁用项；打开时定位当前选中项；活动焦点与已提交选中态分离。
- 动画退出期间 trigger 的 `aria-expanded=false`、`aria-controls` 清理，
  退出节点 `inert` 且 `aria-hidden=true`；动画完成后节点移除。
- 选择回调期间发生动态 catalog 更新时，旧异步完成不能覆盖新 generation。
- Font/Theme 搜索框保留同一 input DOM、光标、选区和异步刷新后的焦点。
- composition 期间不处理方向键或提交，不主动重绘输入关联菜单；在
  `compositionend` 后执行一次确定刷新。
- Picker 销毁时移除根节点和菜单监听；项目模态关闭会销毁项目 Picker 和
  fallback editor。
- Picker 与 Anchored Menu 的 owner document 由调用方显式传入；协同画布
  在自身文档中挂载、监听、定位和恢复焦点，不依赖主窗口 `document`。

真实 Chromium 专项输出 `customPickers=7`、`nativeSelects=0`；
`settings-picker-cleanup.cjs` 为 **9/9**，`settings-ui-renderer-visual.cjs
--require-custom-picker` exit 0。协同画布专项分别验证画布两个、生产力工具条
两个共享 Picker，以及禁用、动态选项、预览、导出和销毁路径。

## 十一、原有业务与配置持久化验证结果

- Project config：`115/115`，覆盖默认模型、thinking、fallback chain、重置、
  动态 catalog、身份重排与持久化 payload。
- Model fallback：`77/77`，保留故障分类、主模型排除、顺序和切换逻辑。
- Appearance：主题/字体保存错误和实时预览截图通过；字体方案及默认字体未改。
- Browser Profile：`2/2` 共享 Picker 场景通过；Profile 选择仍通过原 bridge
  创建新标签，登录隔离和多 Profile cookie 测试保持。
- Shortcut：`29/29`，新增、编辑、禁用、删除、冲突检测、恢复默认和录制
  路径保持。
- Info / update：About info `45/45`，App Update UI `29/29`，desktop
  regressions `6/6`；本轮没有执行真实安装、退出重启 Pi 或发布更新。
- Editor：`22 + 8` checks 通过。
- 协同画布：`test:collab` 全链 exit 0；画布 **83/83**、高级编辑
  **89/89**、生产力 **63/63**、面板生产力 **15/15**、稳定性 **4/4**。
  连线目标、对齐动作、布局方向、导出背景的原业务值与提交路径均保留。

## 十二、P1、P2 与 Thinking 动画保护证据

- `git diff --name-only -- public/thinking* public/ui/thinking* tests/thinking*`
  为 0 条。
- `public/ui/anchored-menu.js` 的 follow-up diff 仅处理 owner document、
  document 级监听与相关几何读取；P1 motion owner、动画时长、easing、退出
  副本和清理语义未改。
- `npm run test:motion`：**174/174**。
- Thinking dots：**90/90**；Thinking availability：**34/34**。
- 正式 packaged report 仍测到 4 个 Thinking handle、durations 均为
  `2000ms`、active handles 为 4。
- P1 action menu 仍为 240ms；confirm/dialog 仍为 280ms。
- 没有缩短动画时长、改变幅度/easing、关闭动画或删除动画测试。

毛玻璃材质、透明度偏好 token、英文/中文字体方案、默认字体、会话/工具/
任务清单/输出布局、多会话并行、后台执行和工作区隔离架构均未由本轮重写。
`package.json` 只增加现有测试入口，没有新增依赖。

## 十三、新增测试与实际测试结果

| 证据层 | 命令/场景 | 实际结果 |
| --- | --- | --- |
| Browser UI | `npm run test:browser-workbench` | 26/26；settings 2/2；viewport 41/41，exit 0 |
| Browser workbench Electron | packaged runtime normal sandbox | **85/85**，0 failed，25 shots |
| Browser runtime Node | `npm run test:browser-runtime-p1` | 67/67 + 25/25 + 13/13 + 62/62 + 12/12 |
| Browser runtime Electron | packaged host | **69/69**，restart **8/8** |
| Browser live Node | `npm run test:browser-live-preview` | stream 169/169；preview 95/95 |
| Browser live Electron | 120s soak | **101/101**，exit 0，max decode `1` |
| Native packaged | original entry, trusted OS click | **28/28**，0 failed |
| Electron guard | `node tests/electron-guard.cjs` | **130/130** |
| Terminal source | `node tests/terminal-source-check.cjs` | **21/21** |
| UI primitives | `npm run test:primitives` | 全部 exit 0；picker 3/3，cleanup 9/9，font 57/57，typography 106/106 |
| Motion | `npm run test:motion` | **174/174** |
| Thinking | dots + availability | **90/90 + 34/34** |
| Settings | About/Shortcut/fallback/project/editor/update | 45/45、29/29、77/77、115/115、30 checks、29/29 + 6/6 |
| Visual | Chromium settings capture | exit 0，native selects 0，custom pickers 7 |
| Collab Picker follow-up | `npm run test:collab` | exit 0；canvas 83/83、advanced editing 89/89、productivity 63/63、panel productivity 15/15、stability 4/4 |
| Product source | user-visible native select scan | 0 个用户可见产品控件；两个 hidden diagnostic mirrors、两条注释和 vendor PDF 分开记录 |
| Test plan | `node scripts/run-test-group.mjs --validate` | 429 canonical leaves；core/ui/security/native/faults 五类计划有效 |

最终 UI、Picker follow-up、test-plan 和产品源码扫描已在
`322c1224c573c938ffa8effe3f91bd697fdcdb60` 上重新执行。逐命令 exit code、
日志字节数和真实 Chromium report 见
[final-head summary](legacy-ui-browser-cleanup-evidence/test-results/ui-final-322c1224/summary.json)。
该 summary 中 17 个登记命令全部 exit 0。另一次
`test:collab:productivity-electron` fixture 在测试启动前被 Electron 环境阻断，
exit `2147483651`；失败日志单独保留，不并入通过总数，也没有改写为产品通过。

新增回归覆盖：

- stale bounds/occluded 在最新隐藏状态之后到达；
- 同一 WebContents 隐藏/恢复，后台 Agent snapshot/fill；
- Browser → Terminal/Changes/Files → Browser；
- A/B Runtime 快速切换、四 Browser 标签、双 Terminal PTY；
- 隐藏 Browser 不接收点击/输入，不抢控制；
- Picker Home/End、Tab、IME、异步 generation、逻辑关闭/退出动画和焦点；
- 八个用户可见原生 select 的替换、禁用、空值、动态选项与持久化；
- C5/P1 动画节点保留和 Thinking durations。

首次失败与修正历史：

- Picker P1 退出动画测试曾过早断言节点不存在，已改成“逻辑关闭 + 退场节点
  inert/hidden + 焦点恢复 + 动画后移除”，没有放宽关闭断言。
- Live Preview 120 秒套件曾把已中止但仍未退场的 `Image.decode()` 计为第二
  个活跃解码。确定性红例证明第二个请求启动时第一个 image 已触发 error；
  修复只调整测试身份观测并增加 held-decode 回归，原 `maxDecodes===1` 断言
  保留。
- Browser workbench 曾偶发 DOM 组合时序失败，后续 current packaged normal
  sandbox 连续通过；该偶发未被包装成已证明根因。

## 十四、尚未验证的事项及原因

- 未运行完整本地 `npm test`；原实现阶段用户要求不重复执行耗时完整链且当时不创建 PR。
  后续 PR #134 已合并；当前 main CI 状态见文首，原阶段完整链未验证的记录保持。
- 原报告提交时尚未取得独立 reviewer 的最终通过结论；该历史限制不因后续合并而
  自动补成独立验收证据。
- `test:collab:productivity-electron` 在 Electron fixture 启动前被环境阻断，
  exit `2147483651`。同范围 Node 协同测试和 Chromium 渲染测试通过，但该
  Electron fixture 仍明确列为未验证。
- 未使用真实 Pi、Provider、模型凭据或用户真实项目；全部为离线 fixture。
- 未执行 NSIS 安装器、真实安装升级或发布流程；本专项只验收 portable
  `dist-app` 原始入口。
- 未通过真实 Windows 输入法候选窗完成人工 E2E；Picker 的 composition
  行为来自真实 Chromium 事件测试，可信 OS 候选窗仍属于环境未验证项。
- 正式原生录像覆盖一个 workspace、四个 Browser 标签和一个 PTY；A/B
  Runtime、多标签/双 PTY 与窗口/几何竞态由 packaged normal-sandbox
  workbench fixture 单独覆盖。
- 最终 Gold/Recommended DPI 组合没有穷举所有显示器和 Windows 缩放组合；
  已覆盖 DPR 1、1.25、125% 字体缩放和 125% page zoom。

## 十五、各工作组独立回滚方式

- Browser R1：`git revert 4b29fb1318ff5e6f40222429a0836de5a47d39e9`。
  该提交同时包含 R1 原生可见性/revision 实现和对应 live/workbench 回归。
- UI R2–R5：`git revert 1406d598ff8f3e79d4171663f690c10c628bd8cd`。
  该提交包含共享 Picker、设置行、宽度、视觉与相关定向测试。
- 协同画布 R2 follow-up：`git revert 322c1224c573c938ffa8effe3f91bd697fdcdb60`。
  该提交只包含协同画布 Picker 接入、owner document 支持及对应协同测试。
- 文档/证据：回退包含本报告的最终文档提交即可，不改变产品运行行为。

三笔功能提交按回滚边界拆分；回退 Browser 不会撤销 UI 或协同画布整改，
回退设置页 UI 不会恢复隐藏原生 Browser，回退协同 follow-up 也不会撤销
设置页或 Browser 修复。

## 十六、最终提交 SHA 与合并建议

- Browser：`4b29fb1318ff5e6f40222429a0836de5a47d39e9`
- UI：`1406d598ff8f3e79d4171663f690c10c628bd8cd`
- 协同画布 follow-up：`322c1224c573c938ffa8effe3f91bd697fdcdb60`
- 包含本报告的最终文档提交：用以下命令解析，避免提前写入不存在的自引用 SHA：

```powershell
git log -1 --format=%H -- docs/ui/legacy-ui-browser-cleanup-acceptance.md
```

原阶段交付为推送 `fix/legacy-ui-browser-cleanup` 分支，结论为“开发完成、定向验收通过；
待独立人工验收”。后续 PR #134 已合并，状态见文首；原测试和未验证范围保持，
不由后续合并推定 tag 或发布已执行。
