# 全局连续性动画 P2：实施与验收

状态：C4–C7 以及最终 R1–R3 修复已完成定向、真实 Chromium 与正式 Electron 验证，当前提交独立验收。最终交付分支的 canonical CI 仍需绑定到本段末尾记录的 PR head；历史 Browser 原生缺陷已由后续 `fix/legacy-ui-browser-cleanup` 专项闭环，严格 IME environmental gate 仍单独保留。不自动合并，不发布。

## 身份与范围

- 分支：`codex/global-motion-p2`。
- 基线：`f02206868d79929718f5a570d1c0f8cfeb8cc82c`，P1 合并后的 `origin/main`。
- 基线完整证明：[main push CI 47551294718](https://github.com/HYJ1817/pi-gui/actions/runs/47551294718)，attempt 1；test-plan、Electron build、core、ui、security、native、faults 和 gate 均成功。
- 基线本地 `npm run test:motion`：67/67，日志 `%TEMP%/pi-motion-p2-20261206/baseline-motion.log`。
- 原 `C:/pi-GUI` 的本地归档提交及未提交设计规范保持原样；本轮使用 T3 独立工作区。
- 完整 canonical 按任务约定交由 CI；未执行本地完整 `npm test`。本报告的定向数字不能替代最终提交的 canonical 证明。

本轮只实施 C4–C7。右栏整体展开、dock/overlay 转场、Browser 原生几何和 Surface 生命周期不属于改造范围。所有交互先同步提交业务状态、可访问状态和焦点，再由局部视觉 owner 处理动画；未增加第三方依赖。

## 最终收尾：R1–R3

最终产品源码提交为 `208b9584e648589e353fc9ce122f6168c1001f8a`，取证驱动提交为 `17c2b1defd1fff4743e859848e40e0d3d7afd8e1`。本节记录该产品提交上的修复；含本节文档的最终交付 head 以 PR metadata 与 `git rev-parse HEAD` 为准，不把文档提交伪称为新的产品行为提交。

| 问题 | 实际根因 | 最小修复 |
| --- | --- | --- |
| R1 重复预览 ID | 项目节点复用后，预览 index 仍取自当前 DOM 中的整个项目数量，多个后台项目得到同一 `pjPreview-N` | 用完整项目路径的逐 Unicode code-point 十六进制编码生成可逆、无截断碰撞的 `pjPreview`；按钮的 `aria-controls` 与预览区 `id` 共用该值，当前项目继续使用 `pjSessionsBox` |
| R2 普通刷新终止列表动画 | `update()` 无条件取消非退出动画；ResizeObserver 首次 content-box 与 border-box 混比；兄弟聊天流自动滚动触发全局 scroll 清理；会话状态更新替换外层行，技能/扩展 owner 销毁或失效时未释放句柄 | 布局稳定更新保留原 WAAPI 与回调；真实矩形变化先采样当前矩形和 opacity，再以同一帧收到新布局。尺寸观测统一 border-box；scroll 只清理 document、列表祖先/自身/后代。会话复用外层及焦点控件，owner 的销毁/失效主动释放动画 |
| R3 过期搜索结果可激活 | loading 状态保留旧结果 DOM，但只保存了查询文本，按钮闭包未校验 scope、project、workspace 与请求代次 | 保存完成结果完整 ownership；过期结果保留视觉节点，同时设置 `aria-disabled`、移出 Tab 顺序，并在 keydown、实际点击及 `pickResult` 分层复核。同 query/scope/project 后台刷新继续可交互，迟到响应不能恢复过期结果 |

修改文件：产品为 `public/projects.js`、`public/ui/layout-motion.js`、`public/session-search.js`、`public/sessions.js`、`public/skills/page.js`、`public/extensions/installed.js`；测试入口为 `package.json` 和 `tests/global-motion-layout.cjs`；新增回归为 `tests/motion-{project-preview-identity,refresh-continuity,session-refresh,capability-refresh,search-ownership}.cjs`；真实入口驱动为 `tests/global-motion-p2-visual.cjs` 的 `--repairs` 分支与 `tests/fixtures/global-motion-p2-repairs.cjs`。

修复前后保留以下 TDD 红绿证据：

| 套件 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 项目预览身份 | 0/6，六例均抓到重复 ID | 6/6 |
| 公共列表连续性 | 4/16；后续真实边界补充为 17/18，ResizeObserver/兄弟 scroll 两类逐项先红 | 18/18 |
| 会话刷新身份 | 0/3；独立审查焦点边界补充后 3/6 | 6/6 |
| 技能/扩展连续性 | 2/7 | 7/7 |
| 搜索结果归属 | 2/14 | 14/14 |

`npm run test:motion` 最终为 **174/174，0 failed，0 skipped**：P1 原 67 项、P2 原 56 项全部保留，再加本轮新增 51 项；命令报告和聊天后续不再出现早期失败套件。受影响回归中，附件 **75/75**、`sidebar-project-interaction` **32/32**、会话搜索 **127/127 + skipped 1（原有符号链接权限环境限制，不计入分母）**、会话选择 **6/6**、会话动作 **10/10**、Thinking dots **90/90**、技能 **204 passed**、扩展 **52/52**、能力页面 **55/55**、模块图 **122/122**。

参数未改：新增/删除 280ms、重排 320ms、搜索 260ms、普通/长详情 270/330ms、搜索展开/收起 280/250ms，easing 仍为 `cubic-bezier(.22,1,.36,1)`。真实 Electron 附件进度采样约 33ms 时 opacity 与同一 WAAPI handle 连续；解析完成使高度 `43.390625px→28px`，旧 280ms 动画结束于 opacity `0.62653` 后，新 320ms 动画首帧仍为 `0.62653`，视觉 top `594.10327→594.10327px`，没有透明度或位置跳变。R1 仍以原项目节点执行 320ms/easing；R3 仍保留输入框、匹配结果节点和 FLIP，未增加遮罩、灰化或提示框。

真实 Chromium 入口在 `%TEMP%/pi-motion-p2-final-repairs/chromium-r7/report.json` 为 **18/18，exit 0，cleanup confirmed**；正式 Electron 在 `%TEMP%/pi-motion-p2-final-repairs/electron-r2/report.json` 为 **18/18，exit 0，cleanup confirmed**。两轮均绑定产品 head `208b9584`，起止 HEAD 相同。Chromium `r1`–`r6` 与 Electron `r1` 的失败记录保留；失败促成了 ResizeObserver、兄弟 scroll、完整 CDP Enter 判据和真实尺寸接管断言，均未通过禁用动画、伪造事件或降低原 `--core`/full/IME 判据解决。R3 最终可信 Enter 产生原生 click 与实际 `pick`，目标 native session ID 一致。

Thinking/P1/静态视觉与原生边界保护：相对 `38a2c5af`，Thinking 与 P1 公共动画文件、`tokens.css`、静态样式、Browser/right-pane、Electron main/preload、Terminal/PTY 和 Surface 生命周期受保护路径 diff 为 **0 bytes**。Thinking 专项 **90/90**；实际验证前后 Thinking 节点与 4 个 phase 动画保持原 owner。本轮没有新的动画场景或 P3 改动。

官方 `npm run fixtures`、`npm run build:app -- --rebuild` 成功；同产品提交 `test:app` **27/27**、`test:exe` **57/57**。正式包 public 副本 740 files / 44,710,485 bytes，377 个 tracked public 与生成 vendor mismatch 均为 0，main/preload 哈希与源码一致。可执行文件仍为 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`。

独立复审首轮发现会话复用后 legacy `createdAt:null` 行真实重排会使焦点落回 BODY；已用主线/基线探针确认，补 primary 与 menu 两类红例后修复，复审最终为 **Blocker 0 / Important 0 / Nit 0**。历史 Browser 原生遮挡与严格 IME trusted-end 结果不属于 R1–R3：前者在 main 基线同样存在，后已由 [legacy UI/Browser cleanup 验收](legacy-ui-browser-cleanup-acceptance.md#六browser-修复前后的真实点击命中证据)关闭；后者仍是 CDP 环境限制，未为满足断言修改产品。

最终完整 canonical 测试按任务要求仍交由当前 PR CI；在准确 head/run 成功前本报告不预称通过。合并建议：等待该 head 的完整 CI 与用户独立验收；Agent 不合并 main、不发布、不打 tag。

## 源码映射与方案采纳

| 子项 | 现有所有者与复用 | 本轮局部实现 |
| --- | --- | --- |
| C4 | `conversation-work-log.js`、`execution-timeline-view.js`、`tool-view.js`、`plan-view.js`；`reading-position.js` 的阅读补偿规则 | `ui/disclosure-motion.js` 持有可取消高度与箭头插值；`messages.js` 仅显式绑定 `.msg-retry-details`，不注册任意 `details` 或 Thinking |
| C5 | 项目、会话、附件、技能及扩展的原列表 owner 和稳定业务 ID | `ui/layout-motion.js` 提供显式 First/Last 事务，不持有列表数据、排序或会话选择 |
| C6 | `ui/secondary-surface.js`、`files-tabs.js`、`browser-tabs-toolbar.js`、`terminal-tabs.js` 和 `createSegmentedControl` | `ui/selection-motion.js` 只持有同组标签的选中绘制层；内容切换仍由原 Surface/PTY/Browser owner 完成 |
| C7 | `sidebar-search.js` 统一开关；`session-search.js` 持有查询/范围/请求；`sessions.js` 持有列表宿主 | `ui/search-motion.js` 处理搜索区域的真实高度与局部裁切，搜索结果复用 C5 的 FLIP 与稳定节点 |

采纳现有抽象而非增加全局框架。P0 曾将 Thinking 列入 C4 候选，但本任务明确冻结它，因此只接入非 Thinking 折叠。现有项目/会话块展开动画继续由原 `sidebar-expansion` 持有。本轮不修改 `right-pane.js`，也不增加原生 bounds 订阅或新的工作区状态。

实际修改文件按 owner 分组如下（均相对基线，路径以 `public/` 为根）：

| 归属 | 源码与样式 |
| --- | --- |
| C4 | `ui/disclosure-motion.js`、`conversation-work-log.js`、`execution-timeline-view.js`、`tool-view.js`、`plan-view.js`、`messages.js`、`agent-execution.css` |
| C5 | `ui/layout-motion.js`、`app.js`、`projects.js`、`sessions.js`、`attachments.js`、`attachment-view.js`、`skills/page.js`、`mcp-settings.js`、`extensions/installed.js`、`extensions/operations.js`、`extensions/page.js` |
| C6 与工作标签排序 | `ui/selection-motion.js`、`ui/secondary-surface.js`、`files-tabs.js`、`browser-tabs-toolbar.js`、`terminal-tabs.js`、`terminal-panel.js`、`ui/primitives.js`、`ui/primitives.css`、`file-links.css`、`ui4-pane.css` |
| C7 | `ui/search-motion.js`、`session-search.js`、`sidebar-search.js`，共享 `sessions.js` 和 C5 helper |
| 公共入口 | `tokens.css` 只增加 P2 tokens；`package.json` 只将四个新增套件串入原动效测试入口 |

新增 `tests/global-motion-{layout,selection,search,disclosure}.cjs`；受影响原套件 `tests/{agent-capability-pages,attachments,sidebar-project-interaction}.cjs` 增补 identity/真实注册断言。另有独立取证工具提交 `2522840e66b28f59e60f57112eb3aaaa51058b5e`，包含上文两份 opt-in driver 与 TEMP Pi fixture；文档提交只修改本报告和 `design-system.md`。产品提交完整 SHA 已在产物身份中固定，最终含文档的交付 head 以本分支 `git rev-parse HEAD` 和交付回复为准，避免在文档中嵌入自身尚未生成的提交 hash。

### C4：详情与阅读位置

工具输出、工作记录、计划、执行活动、任务全文、计划余项及错误技术详情使用原节点。`hidden`、`aria-expanded`、关闭时的 `inert`/`aria-hidden` 与焦点同步更新；关闭期间只有已退出交互树的原内容继续在局部裁切区绘制，不创建第二份会话内容。

First/Last 测量只在显式操作时执行。反向前采样当前高度、insets 和箭头矩阵，再取消旧句柄；旧 generation 的结束回调不能修改新动画。局部 rAF 只用于当前 scroller 的阅读补偿：贴底时随最新底部，历史阅读时保持标题偏移，位于视口上方的折叠按高度差补偿。明确的滚轮、触摸移动、滚动键或指针输入立即停止补偿。会话身份变化（包括同一任务中的 A→B→A）、节点移除、工作区离开、隐藏、失焦、resize 和 reduced-motion 释放当前动画资源。

真实 Chromium 发现并修复了长计划增长时误退出追底：通用 `scroll` 事件也来自浏览器自动锚定和 Runtime 写入，不能用偏移或事件的 `isTrusted` 推断用户意图。`5c7cd5bf` 移除该取消分支，保留明确输入和生命周期取消；未改 Runtime 的滚动实现。红例点击时 gap=0，无后续输入，自动锚定使 top 7692→7974，旧代码取消补偿，最终 gap=375 后增至 536；修复后同场景中段、结束及后续增长 gap 均为 0。单元红例 `650 !== 700`、源码断点、红绿录屏均保留。

支持 `calc-size(auto, size)` 的 Chromium 使用局部固有高度目的值，流式文本增长无需重播展开，也不设置会继承到 Thinking 的 `interpolate-size`。关闭时的流式更新继续原有高度收回过程，不提前跳到零。旧引擎的像素高度回退在内容变化时结束当前视觉动画，保留业务和阅读状态。原生错误详情仅在支持 `::details-content` 时动画其内容，原生三角标记保持原有即时状态。

保留原结构的混合工作记录可能收纳 Thinking，因此除“不直接注册 Thinking”外，`5ce9e6c3` 又增加父级保护：区域包含 `.think`、`.ui2-runtime-thinking`、`.thinking-dots` 或 thinking 展示节点时，整次父级折叠继续原来的即时表现；动画中收纳该节点也在 MutationObserver 的绘制前清理阶段取消。纯工具、任务、计划和技术详情继续动画。这是冻结边界的必要范围收缩，不把 Thinking 单独迁移、重建或改样式。新增两项回归先失败后通过。

### C7：搜索与输入法

打开搜索时输入立即可用，真实高度使下方列表逐步腾出空间，搜索行按触发位置的水平投影裁切展开；关闭同步恢复焦点和普通列表，已 inert 的搜索沿原方向收回。重复“打开”命令不重播，重复关闭不重新显示隐藏搜索。动画不参与查询防抖或请求完成判定。

现有 220ms 磁盘搜索 debounce 和匹配规则保留。新输入立即作废旧请求；组合输入期间保持同一输入节点、文本、光标和焦点，不发起半成品查询。组合中的 Escape/229 被留给输入法；提交后只查询一次。普通 Escape 继续先清空查询，再由第二次 Escape 交给统一关闭入口。

与旧加载视图的有意差异：再次搜索时保留上次完成的结果节点，并以原加载提示及 `aria-busy` 标识刷新；最终结果返回后，仅移除/插入真实变化项并移动保留项。这样每输入一个字符都不会先清空、再重播整个列表。结果、标题按钮及以原生 `messageId` 标识的命中按钮均按身份复用，事件读取当前结果，不引用过期对象。片段与高亮继续只使用文本节点。

普通列表行只在临时搜索期间保存在列表宿主的 WeakMap；清空搜索后归还原行、释放缓存及搜索视图，并解除 `aria-busy`。列表的业务数据、当前会话和请求归属仍由原 owner 持有。

### C5：稳定身份与布局事务

项目使用项目路径，会话使用 conversation ID / 原会话 ID，附件使用附件 ID，技能使用技能 ID，扩展使用扩展 ID，工作区标签使用原 tab ID。保留项复用真实节点；只有显式新增、删除、归档、筛选或重排调用局部 FLIP。初始化、历史恢复、普通刷新、描述/计数更新和尺寸调整不授权重排动画。真实坐标未变不播放 movement。

新增项采用 `translateY(4px) → 0` 与透明度；删除视觉副本采用 `translateY(0) → -4px` 与透明度。副本移除 ID、ARIA 引用、事件属性、资源与交互能力，设置 inert、`aria-hidden`、`pointer-events:none`，不复制原生 Surface。reduced-motion 或无实际动画时不创建副本。测量 First 后再取消过期动画，完成 DOM 事务后批量测量 Last；普通滚动、resize、调宽、隐藏、失焦和 detach 清理临时资源。

工作面板只动画 `.work-surface-tab[data-tab-id]` 的真实排序。拖拽开始暂停 FLIP，drop 在最终排列前恢复，dragend 清除暂停。标签的 mount/dispose、Browser bounds 和 PTY owner 不受控制器管理。新增/关闭工作面板标签沿用原布局行为，不把 Surface 宿主纳入 FLIP。

显式新会话的 visual intent 按项目隔离，独立于业务注册状态；Promise 完成或拒绝后释放。Runtime 注册 readback、`present` 和选中重绘保持同一入场行；同一项目 Classic→ordinary 只切查询归属并复位原有 bookkeeping，不销毁列表宿主。仅 current 改变时就地更新 `.on`、`aria-current` 和原处理器读取的当前值；节点及次序完全相同的刷新不重新进入布局事务。两次真实加号注册与 B 创建等待期间 A 后台刷新均有真实 app 模块图回归。

### C6：标签选中层

同组标签的原选中 CSS 继续作为静态权威。切换前测量原选中 rect，切换时立即提交业务值、ARIA 与键盘状态；瞬态视觉层从旧 rect 运动到新 rect，结束后原子归还静态背景。其 `transform-origin:0 0`，前缘关键帧为剩余位移的 68%、宽比的 116%、高比的 108%，62% 关键帧剩余位移 16%、缩放 1.03×1.01，结束恢复 1×1；不修改邻近标签位置或内容 Surface。

反向与快速点击从当前视觉 rect 接管。移动期间才安装 resize/mutation/media 等观测，完成、取消、换主题、隐藏、detach 或 reduced-motion 后清理。控件空闲时没有常驻观测器。为避免归还分段选中背景时触发原有 `transition:all` 的第二次淡入，只取消该标签临时产生的 background、border-color、box-shadow CSS transitions；不改现有前景色或 P1 动画。

## 参数与保护边界

| 类型 | 本轮参数 |
| --- | --- |
| 列表新增 / 删除 | 280ms，限于 240–300ms；新增纵向 4px，退出纵向 -4px |
| 真实位置重排 | 320ms，限于 280–360ms；位移来自实际 First/Last 差值 |
| 标签选中层 | `260 + round(distance / 7)` ms，上限 360ms；瞬态宽高拉伸后落位 |
| 普通 / 长详情 | 270ms / 330ms；分别限于 240–300ms / 300–360ms；同步高度、边距、padding、border insets 与普通箭头 |
| 搜索展开 / 收起 | 280ms / 250ms；分别限于 240–300ms / 220–280ms；真实高度、下边距与局部 clip |
| 搜索结果 | 260ms 的真实位置 FLIP |
| 缓动 | 复用 P1 的 `cubic-bezier(.22,1,.36,1)` 及语义别名 |

新增 Token 只服务 P2：layout、disclosure（短/长）、search（开/关/结果）及 disclosure easing 别名。原 `--motion-duration-*`、P1 参数、Thinking 变量、字体、配色、圆角、材质透明度和静态布局值不变。

保护证明将以相对基线的准确 Git diff、P1/Thinking 定向结果、实际 Surface 身份和最终静态渲染共同确认。仅“文件未变”不能替代原生生命周期或视觉验收。

## 定向验证与失败处置

本地证据根：`%TEMP%/pi-motion-p2-20261206`。写盘测试均使用 TEMP fixture，不写用户项目、真实会话、认证或模型配置。测试输入和录屏均为离线数据。

- C7 首轮 3/10，已复现组合输入 Escape、debounce 窗口旧响应和结果节点重建；增量覆盖同查询组合提交、开关即时语义与幂等操作后为 13/13。
- C4 首批 14/14；集成额外复现“流式更新使半收起内容提前归零”，并发现 P5 即时路径遗留借用节点。保留原断言、补充先失败后通过的回归，再覆盖 Thinking 父级隔离和长计划追底，最终 C4 20/20。
- `npm run test:motion`：123/123，原 P1 67/67 加 P2 56/56（C5 14、C6 9、C7 13、C4 20），`motion-follow-green.log`。新增四套件已通过 `test:motion:p2` 接入原 `npm test` 链；未删除原测试、减少原断言或跳过受影响套件。
- 最新真实 app 侧栏专项 32/32；会话选择 6/6；模块图 122/122。注册回归原始 29/32，修复后 32/32；两条审查发现未用 fixture 列表直改替代真实注册调用链。
- 阅读位置 Phase 2 98/98；Thinking 90/90；Runtime Conversation 175/175；Runtime UI 16/16；Electron guard 130/130。
- 最后追底修复后重跑阅读 Phase 2 98/98、Thinking 90/90、conversation-flow 23/23、P5 view 7/7、Classic 17/17、Runtime 1/1，全部 exit 0；对应 `*-follow-final.log`。其余数字来自前序产品提交，后续仅改 disclosure 的输入意图判断，未将它们伪称为全部重跑。
- `test:session-concurrency` 在最终产品提交再次完整执行、exit 0，包括真实离线 guardian/RPC 并行进程、作用域拒绝、切换和驱动安全检查；各子套件实测数字保留在 `session-concurrency-final.log`，不将测试案例与断言混合相加。末段 parallel integration 50/50、renderer syntax 50/50、driver safety 39/39、unified syntax 4/4、安全 6/6、empty-session syntax 2/2、安全 15/15。
- P5 view 7/7、Classic 17/17、Runtime 1/1；执行 UI 263/263；Runtime secondary 53/53；Terminal source 21/21。
- C5 owner 回归：附件 75/75、技能 44/44、会话 101 项、会话动作 10/10、扩展 52/52、包 119/119、市场 139/139、能力页面 55/55。
- C6 owner 回归：标签 174/174、Surface 257/257；Files 生命周期 13/13、竞态 37/37；Browser workbench 26/26、settings 2/2、viewport 40/40；Files/Terminal 115 checks。工作标签最终排序追加回归也验证 mounts=2、disposals=0。
- `session-search`：127 项通过，1 项因当前 Windows 不能创建符号链接跳过，不计入通过分母。
- canonical 计划验证：423 个 leaves；core 341、ui 28、security 28、native 4、faults 22；没有另建 workflow 测试清单。一次误用 `--plan` 已改为正确的 `--validate`，不归类为产品故障。
- 首次最终 PR CI（`e3516c42`，Tests (ui)，run 47597709309 / job 145918618812）发现两条仍描述旧实现的测试判据，产品代码无回归：`ui2-visual` 仍在检查已被 P2 明确关闭的 CSS 回退动画，`smoke` 仍用同一项目普通刷新模拟“切项目后整表销毁”。修复只修改测试：C5 工具详情改为核验注册节点、`animation:none` 回退，以及实际 running WAAPI 的 270ms、`cubic-bezier(0.22, 1, 0.36, 1)` 和从 `0px` 增长的高度关键帧；同一项目刷新改为核验输入框、列表宿主和结果节点身份保持、结果可交互且非 busy，真正的切项目/工作区失效仍由 R3 ownership 专项覆盖。
- PR CI 判据修复后，真实 Chromium `ui2-visual` 67/67、`smoke` 1342/1342；完整本地 UI 组 28/28（全部 exit 0）。这些更正没有降低动画参数或断言强度，没有修改 Thinking、P1、静态 UI、原生 Browser/Terminal/PTY/Surface 生命周期。

保留的历史/环境证据：现存 `browser-pane.cjs` 仍要求已移除的 `#btnBrowser`，本轮包与 P1 对照均为 3/5，基线源已无该入口，未为此扩展 UI。`browser-workbench-electron.cjs --p2` 的 dev-Electron fixture 在本轮与基线均以 -2147483645 退出且无诊断输出，根因尚未确立；不能据此声称原生 Browser 验收通过。正式包原入口另行取证。完整本地 `npm test` 未运行，遵循任务要求由最终分支 CI 提供 canonical 证明。

## 产物身份

最终产品源码提交：`5c7cd5bfb9ad51ecd4a52ceb9c6e4f349462ac4b`。使用官方 `npm run build:app -- --rebuild` 重建，未改入口、preload 或 sandbox。该产品提交的 `test:app` 27/27、`test:exe` 57/57；日志 `app-follow-final.log`、`exe-follow-final.log`，构建 `build-follow-final.log`。后续交付提交只增加取证工具与文档；产品身份以下述摘要及逐文件比对为准。

- 可执行文件：本工作区 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`，246,324,736 bytes，SHA-256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`。
- 整包目录：`dist-app/Pi GUI-win32-x64`，构建显示 374.9 MB。exe 是 Electron 通用外壳，单独 hash 不证明网页代码身份。
- 产品 `public` 与包内副本：740/740 files、44,703,589 bytes、mismatches=0；组合 SHA-256 `26ee0d29891cf9f33e526c4b9e0cd9bd1348a4df383c5dfd932ad4ceaca24c7b`。正式启动报告 `electron-final-owner-r2/report.json` 逐文件核对 377 个 tracked public 和 363 个生成 vendor，均匹配。
- `main.cjs` SHA-256 `c533a526bab3bc933d87187ff485d20ba61e690aef38133298405710d8b20924`；`preload.cjs` `0b94a4a0a0c4650c3396458620ac1608a6ca63043832a7a97d877d38e2f2cb14`，均逐字节匹配源码。最终明细在上述启动报告的 `packageIdentity`。
- 为正常速度前后对照，另从精确 `f0220686` archive 在 TEMP 重建官方基线包。曾发现旧 P1 包的 model-picker 源码并不匹配本轮基线，失败记录保留，不能当作有效 before。archive 提取有一个非运行时中文设计 `.cmd` 警告，运行时 public/main/preload 由取证驱动另行逐文件核对，不据此宣称整仓解包无警告。

最终 `5ce9e6c3` 正式入口 Terminal 专项 38/38：实际多 Terminal、Keep Alive、两个独立 PTY 子进程、正常退出和 PTY 树释放，日志 `terminal-electron-final.log`。该专项与后续整套录屏分别记录。

## 冻结边界与源码证据

相对 `f0220686..5c7cd5bf`，`**/*thinking*`、`scroll-button.js`、`styles.css`、`runtime-conversation.js`、P1 model-picker、surface-motion、modal-motion/modal、action-menu、anchored-menu、popover/usage-popover、`right-pane.js`、Electron main/preload 的 Git diff 为空。最终 `protected-diff-final.txt` 为零 bytes；Thinking 原专项 90/90。公共 token 只新增 P2 名称，既有参数未改。public 的新增改动不涉及纸飞机、复制、铃铛、扫描、更新或吉祥物实现。

`ui/primitives.css/js` 只接入分段选中视觉层；不更改原静态字体、间距、颜色、圆角和材质 token。C4 的 CSS 使用明确的 disclosure 选择器，不通过广义 `details`、全局 height/transition 或继承变量触及 Thinking。Surface 相关改动只在标签 owner；Browser 原生 controller、bounds 同步、挂载与分离、Terminal/PTY 后端均无 diff。

## 独立审查

按功能/阅读隔离、列表/原生边界和会话注册增量分工复审。功能审查在 `4f2ad7fe` 有条件通过：P5 lease Important 已修复并验证，无其余确认的 Blocker/Important。布局/原生边界审查除同一跨项目许可问题外无其他确认的 Blocker/Important；实际 Browser 原生画面当时未验证，另由正式包取证。

会话注册增量审查发现 Important 2（首帧前取消与跨项目许可）；根因、红绿记录和修复位于 `6e573f0a`。最终增量复审 `9bd7af7f..6e573f0a` 有条件通过，Blocker 0 / Important 0 / Nit 0；复跑实际调用链 32/32，并分别以 33/33 探针验证重叠 A/B scope 释放、同项目模式切换后的旧搜索响应丢弃/焦点和输入保留、选中行归档/删除权限。rename 输入仅源码追踪，未将其表述为浏览器实测。随后 `5ce9e6c3` 仅修改 C4 Thinking 父级冻结 guard 与专项，不改变已复审的注册文件。审查通过不替代最终视觉、canonical CI 或用户独立验收。

## 独立回滚

保留各子项的 source rollback 边界；若单独撤销 C5，C7 会依赖其 helper，需一并撤销对应接入或保留 helper。

| 子项 | 逆序撤回的提交 | 影响 |
| --- | --- | --- |
| C4 | `5c7cd5bf`、`5ce9e6c3`、`4f2ad7fe` | 非 Thinking 详情、父级冻结 guard、滚动意图及专项，不涉及其他布局 owner |
| C7 | `9bd7af7f`、`aff9a951` | 搜索开关/结果/IME 与普通行归还 |
| C6 | `c3044094`、`1f6cd913` | 选中视觉层及原子背景归还 |
| C5 与会话新增接入 | `6e573f0a`、`4eb574d6`、`b732851f` | 稳定列表、标签重排及注册 visual intent；保留原业务注册路径 |

采用 `git revert <sha>` 在新分支回滚；不 reset 共享 main，不接受/改写其他人的提交。公共测试入口与 token 按所属子项随提交撤回。验收 driver/fixture 与文档在独立交付提交，不与产品行为绑在一起。

## 真实 Chromium 与正式 Electron

所有证据以下均相对 `%TEMP%/pi-motion-p2-20261206`，保存在本地，不提交二进制视频。`tests/global-motion-p2-visual.cjs`、`tests/global-motion-p2-ime.cjs` 是可选真实环境工具；规范化回归四套件通过原 `test:motion` 进入 canonical。夹具 `tests/fixtures/global-motion-p2-pi.cjs` 遵守真实 NDJSON message/tree、原生 history 和已有 tool-guard 握手，不调用真实模型。每次使用新 TEMP 项目、数据、用户和 profile。

| 实际运行 | 结果与边界 | 报告 |
| --- | --- | --- |
| 源码 Chrome 158.0.8127.108，正常 sandbox，headless | 核心 19 通过 / 1 失败；严格 IME trusted-end 失败保留，exit 1 | `chromium-final-owner-r1/report.json` |
| 最终正式 EXE，原 main/preload，Electron 44.4.3 / Chromium 152.0.7977.130，正常 sandbox/GPU | 核心 19 通过 / 1 失败；同一 IME gate 失败，exit 1；cleanup confirmed | `electron-final-owner-r2/report.json` |
| 精确 f0220686 官方基线 EXE，同驱动、正常 sandbox/GPU | 8 公共检查通过 / 0 失败 / 12 P2 对照观察；对照不计入通过分母，exit 0 | `electron-baseline-owner-r1/report.json` |
| 最终源码阅读/并行/显示矩阵 | 19/19，exit 0，含 8 组显示配置、21 张截图、无残留进程 | `reading-full-green-r2/report.json`、`verification-summary.json` |
| 正式 5ce9e6c3 原生 C6 / Browser / Terminal 专项 | 26 通过 / 1 失败；旧包与最终产品间仅 disclosure helper 有变化，C6/native 路径无变化；不能替代最终所有维度验收 | `native-focused-final-r12/report.json` |
| f0220686 原生专项对照 | 11 公共检查通过 / 1 失败 / 15 P2 对照；同一隐藏 Browser 命中失败 | `native-focused-baseline-r1/report.json` |

核心取证视口为 1100×760 CSS px、dark、16px；独立 Chrome DPR=1，Electron 原窗口 DPR=1.5、初始 content 1320×882，核心使用 CDP 视口覆盖后约 DPR=1。它不证明原生物理窗口几何；该维度由原生专项实际 Win32 resize、无 Emulation 验证：outer 1380 / 1650 / 1950 physical px，DPR=1.5，native 与 GUI bounds 在 1px 内，可信 OS 点击命中通过。

源码阅读矩阵逐组验证 dark/light、1320×820 / 700×600 / 980×600、DPR 1 / 1.25 / 2、font 100 / 120 / 130 / 150%、glass 40 / 80 / 100%、reduced-motion。每组实际检查主题、尺寸、DPR、溢出、标题可见性、锚点、句柄和清理；21 张原图及视频抽帧已检查，无额外确认的排版问题。初始基线/最终 `p2-before.png` 均为 SHA-256 `df94614a11ccfbb8ab6ee6531795e1357f3d223eb440bda40fa399a3538bff0c`，该相同输入状态像素一致；它不代替全部静态页面的人工巡检。

### 实测中间位置与语义

最终包核心报告保存每次 start/mid/end、scrollTop/scrollHeight、hidden、ARIA、activeElement、原节点和句柄；原生报告另存选中层矩形及 Surface 身份。

- C5 项目删除后保留邻项节点，实际 top 195→166px；会话搜索 2→3 条时保留旧结果节点并在真实目标位置移动；附件 media-first 新增和删除均保留未删除卡片。
- C4 计划 270ms：高度 start 0→mid 87.2px，反向当前 87.7→mid 2.9→end 0px。此夹具没有可测的下一邻居，`neighborFlowVerified=null`，不算计划邻接证明。工具 mid 17.4px、邻接偏移 55.2→30px；工作记录 mid 23.4px、邻接偏移 55.4→32px，真实 flow 判据均参与 pass。长历史计划 685.125px、330ms、原 12 行全部保留；历史锚点漂移 0px。
- C7 搜索 open 280ms：高度 4.45→43.77→46.3px；close 250ms：36.53→2.43→0px。open 时 input 已聚焦且可用；close 起点 `aria-expanded=false`、input inert、焦点归还 `navSearch`。查询和动画分别持有状态。
- C6 记录的远距切换 310ms：选中层 start `(869.84,53,194.35,32.06)`，mid `(1068.38,53,139.70,30.05)`，目标 `(1080.14,53,107.98,30)`；结束层移除，目标原 CSS 接管。相邻、跨项、快速中途接管、ArrowRight/Home、不同宽度及 immediate ARIA/focus 通过；整个 panel transform 为 none。
- Thinking 在正常 C4、搜索和附件交互前后保持原节点、4 个运行中原生 phase 动画；原生时长仍 2000ms。phase 自然切换会更换 Animation 对象，不能拿旧句柄的对象身份当作节点重建。reduced-motion 后资源汇总的旧句柄 retained=0 符合其停止规则，不是“保留 4 个动画”的时点；正常交互时点另有断言。

### 阅读位置、背景隔离与清理

`reading-full-green-r2`：实际可信 wheel `deltaY=-230` 后退出跟随，后续漂移 0；流式增量保留历史 body/head、只启动一个展开句柄。A→B→A 的 A offset 130→130px、top 4024→4024；后台 A 增长时 B DOM 和 top 4154 保持；动画中途切换释放旧 markers/handles。长计划追底修复后 gap 始终为 0。结束监听器 before/after 完全一致：scroll 2、wheel 2、touchstart 1、keydown 1；临时样式空、markers=0、active=0、hiddenFocus=false。`owned-process-verification.json` 确认 Chrome 正常退出 0，TEMP 服务与 owned 进程均已释放。

曾有一次最终监听器断言失败：TEMP `longPlan()` 插桩两次各注册 5 个匿名监听器；CDP exactTarget/backendNodeId/handler/scriptId 定位为测试脚本自身，保留 `reading-full-green-r1` 红例。只为 TEMP 插桩补 AbortController 生命周期，原清理断言未改，随后完整 19/19。`reading-listener-diag-r1/listener-attribution-summary.json` 记录归因；未因此修改产品。

正式包预检曾发生 `fixture_prompt_not_started`，旧失败仍在 `electron-final-owner-r1`。最终驱动捕获目标 native ID，用 `.runtime-conversation[data-conversation-id]` 与 current row 核对；成功 r2 的可信点击、selected/Runtime/native/record 一致，owner 存在、lifecycle ready、activity running、输入已清空，真实 guard resumed 和 prompt_started 都出现。尚未确认旧偶发启动失败的产品根因；成功 r2 不把该失败追认为通过，也不代表已证明所有启动竞态。

### 性能观察

最终正式包核心 whole-run：3950 个 rAF 样本、3885 个有活动动画样本，6 个间隔 >25ms，最大 97.6ms；1 个 long task，最大 93ms。C4 trace 完成，Layout 336 次 / total 81ms / max 1.3ms，UpdateLayoutTree 398 / 102ms / max 1.8ms，Paint 1953 / 123.6ms / max 0.7ms，Layerize 322 / 120.4ms / max 1ms。这些计数覆盖连续操作、流式数据、工具和录屏取样，不等于单次折叠重排数量，也不能推导独立滤镜耗时。

实测没有足够证据确认持续掉帧；没有通过缩短时长、减小幅度或淡入替代布局来规避。局部 height 必须产生布局，测量只发生在操作边界；rAF 的 geometry 限于当前阅读补偿。Trace 未单独提供 backdrop-filter 的 GPU 成本，独立滤镜归因仍未验证，不能写成 0。正常 GPU 原生录屏与 headless Chrome 证据分层保留，不设绝对 FPS 门槛。

## 正常速度录屏与复查

以下 MP4 都全片解码成功、帧数一致、PTS 递增。帧与原始 timestamp 配对后稳定排序，保留全部正间隔和空闲，不剪辑、不加速；VFR、`-bf 0`，末帧重复哨兵明确尾部停留。多尺寸阅读视频只居中补边，原像素尺寸不拉伸。

| 录屏（证据根相对路径） | 字节 / 时长 / 解码帧数 | SHA-256 |
| --- | --- | --- |
| `electron-baseline-owner-r1/normal-speed-v3.mp4`：正式入口 before | 1,358,710 / 30.025243s / 2794 | `3b27c0d2fd95b9dd5eadf21abc37a03aa40926b5337e537d98e8eb7e56a4eda7` |
| `electron-final-owner-r2/normal-speed-v3.mp4`：最终产品 after，严格 IME gate 失败仍在报告 | 1,606,729 / 22.821999s / 2120 | `d3809af1fa0bb3fc55cdb8fdefdf8f4fa085395be42aaec86dc23274b50156dc` |
| `reading-full-green-r2/normal-speed-v3.mp4`：19/19 最终阅读/显示矩阵 | 5,279,492 / 23.205747s / 874 | `8675675eb0967ab849668d04a7632305944a9e1e13146c43ad8f638bdbeb2d6e` |
| `native-focused-baseline-r1/native-desktop-before.mp4`：实际窗口 before | 611,315 / 10.933333s / 326 | `ff6dab76d3744074325a544ef79bbe68141828c985fc7665f4664594d9479efe` |
| `native-focused-final-r12/native-desktop-after.mp4`：原生 26/27 after，包含遮挡失败 | 469,772 / 7.8s / 233 | `d96f16156c02e478e414d4cae9bd048f45e7bca54413868279667ff677215cef` |

核心 before/after 总时长不同来自驱动等待基线缺少 P2 动画的条件超时，不是剪片加速；两者都完整保留真实时间。最终 reading 原 873 帧中 CDP 到达有 5 处倒序，稳定排序移动 10 帧，输出 PTS 与真实时间戳最大误差 0 微秒；基线核心 1 处倒序移动 2 帧；最终核心无倒序，PTS 最大舍入误差 0.5 微秒。每段目录内 `encoded-video-manifest-v3.json`、`encoding-timing-map-v3.json` 与全片 `video-verification.json` 保存命令、原始摘要、帧哈希和抽帧；原生 pair 汇总 `offline-video-validation-checklist.json`。红例 `reading-growing-r11/reading-growing-r11.mp4` 与所有早期失败保留，不能当作修复后 green。

复验命令（每次指定新的 TEMP 输出目录）：

```powershell
npm run test:motion
node tests/global-motion-p2-visual.cjs --engine chromium --exe "C:\Program Files\Google\Chrome\Application\chrome.exe" --out "$env:TEMP\pi-motion-p2-20261206\new-source-core" --core
node tests/global-motion-p2-visual.cjs --engine electron --exe "$PWD\dist-app\Pi GUI-win32-x64\Pi GUI.exe" --out "$env:TEMP\pi-motion-p2-20261206\new-final-core" --core
node tests/global-motion-p2-visual.cjs --engine electron --exe "$env:TEMP\pi-motion-p2-20261206\baseline-source-f0220686\dist-app\Pi GUI-win32-x64\Pi GUI.exe" --out "$env:TEMP\pi-motion-p2-20261206\new-base-core" --baseline --core
node tests/global-motion-p2-ime.cjs "C:\Program Files\Google\Chrome\Application\chrome.exe"
node scripts/run-test-group.mjs --validate
git diff --check
```

## 明确未通过、未验证与合并建议

1. **历史缺陷已关闭：隐藏 Browser 原生遮挡/命中。** P2 当时记录 Terminal active、Browser DOM hidden 且 rect 为 0 时，可信 OS 点击最后原生视口使隐藏 fixture2 的 hits `[3,0,0,0]→[3,1,0,0]`；GDI 与独立 DXGI 都显示 Browser 覆盖 Terminal，精确 f0220686 baseline 复现同一失败。后续专项在 detach 生命周期显式隐藏原生物理视图，并为 bounds/occluded IPC 增加单调 revision。最终正式 packaged original entry 的隐藏点击增量为 `[0,0,0,0]`，28/28 检查通过；同一 xterm/PTY、四个 Browser document、URL、表单、滚动、history、后台 counter 和变量连续性均保持。完整证据见 [legacy UI/Browser cleanup 验收](legacy-ui-browser-cleanup-acceptance.md#六browser-修复前后的真实点击命中证据)。
2. **严格 trusted-end gate 失败 / Windows IME 未验证。** 两种 Chromium 的 CDP `imeSetComposition`→`insertText` 产生 trusted compositionupdate/beforeinput/input，`compositionend` 存在但 isTrusted=false。刷新时不查半成品、提交恰好 1 查询、显式 refresh 再 1 次、同一 input/text/caret/focus/results 均通过；严格 gate 仍失败、核心 exit 1。独立可选工具也复现该行为，最终报告 `%TEMP%/pi-global-motion-ime-TvMpPE/ime-report.json`，exit 0 只代表其行为断言通过；没有把该退出码当作严格 trusted-end 通过。负面 debounce 证据观察两个原 debounce 周期，正面就绪仍等待真实请求和结果，不使用 sleep 掩盖时序。协议声称的 commit 方法实际返回 wasn't found；不能伪造 DOM 事件或降低断言。Microsoft Pinyin 已安装，但真实 OS 候选窗验证在任何按键前被 Computer Use 的 “could not verify whether the current browser URL is allowed” 阻止，未绕路输入，native capture 为 0 events。它是实测缺项，不代表产品 IME 已失败或已通过。
3. **待验证：最终分支 canonical CI 与用户独立验收。** 本地完整 npm test 按任务要求未运行；最终分支的完整证明要绑定准确 head/run，未得成功前不能继承基线成功。人工自然速度观感、真实 Windows IME 候选窗，以及所有技能/扩展长列表和拖拽组合的逐项原生巡检尚未全部覆盖；离线专项通过不能替代这些实测。

最终增量复审覆盖 `5ce9e6c3..5c7cd5bf` 和驱动 owner/邻接/cleanup 断言，Blocker 0 / Important 0 / Nit 0；disclosure 20/20、输入所有权及释放探针 130/130、驱动判据探针 15/15。之前的两项驱动 Nit（未把邻接位移纳入 pass、cleanup=false 未使退出失败）均已修复；无可测邻居明确为 null。录屏按 timestamp 稳定配对的后续工具修改经语法与实际编码验证，未改变产品。

源码映射、方案与参数、保护规则、独立回滚及证据如上集中记录。设计规范采纳 P2 局部布局/选中/搜索与明确滚动意图规则，依据为新增回归及真实 source/package 记录。右栏整体转场继续留待独立任务。本分支供独立验收，保留上述历史缺陷与验证缺项；不自行合并 main、发版或打 tag。
