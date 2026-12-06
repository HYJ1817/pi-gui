# 全局 UI/UX 规范增量审计记录（2026-12-05）

> 本文仅记录本次审计依据、采纳范围与待处理差异，不是设计规范。唯一全局规范仍是 [design-system.md](design-system.md)；业务契约继续由对应功能文档维护。

审计基线为拉取后的 `origin/main`，HEAD `9ab56582a8e5c90bd006fc2ab209f37121e8d848`。对照 AGENTS.md、REVIEW.md、文档导航、全局规范、功能文档、当前源码与主线提交；通过 GitHub 核实相关 PR 状态。未把未合并设计或规划提升为规范。本任务未改产品源码，因此没有重跑 UI 渲染、测试或产品构建；引用的截图和测试仅表示其各自已验收提交的证据范围。

## 差异判断与采纳依据

| 主题 | 原规范判断 | 本次处理 | 当前实现与已验收依据 |
| --- | --- | --- | --- |
| 设置页布局 | 已有设置原语、间距与标题角色；规则仍认可逐行 tile、6px 行间距及可选细线，未统一页面尺寸与操作列。 | 明确以连续平面、平坦无分隔行、语义分组和左右标签/值为默认；记录共享标题、页面边距、宽度、行高与操作列基线。 | [设置页整改截图记录](settings-remediation-evidence/README.md)来自 `32374a8062a10c42f7cbbfd1cb20e6bc808ea2d7` 与 `948ba97b053bab0aff57252ef81d8c2f10ae7c91`，含系统/浏览器深浅主题、两种视口与原运行的 41 张整改后截图；本地合并两张重复图，保留 39 张及原指标，归档入口见该记录。系统缓存明确区分就绪、未知/失败、部分可用和确认零值。 |
| 应用下拉菜单 | 旧规则允许普通短选项使用系统原生 `select`，共享 `createPicker` 只在需要主题匹配时使用，和近期共享菜单实现冲突。 | 要求普通应用下拉复用公共 picker；补充材质、选中、悬停、禁用、键盘焦点、回焦、外部关闭及视口边界要求。 | `32374a80` 的系统/浏览器整改接入共享 picker；`1a4e9212aee1e439bb43f501358e622b3946be76` 统一日志/诊断行与下拉，`123a162ceeb4c1655bba66458eb3fc68f262fc71` 抽出 MCP/Skills 列表选择器。整改截图记录的浏览器设置为 7 个共享 picker、0 个原生 `select`，并实际覆盖 Escape 回焦和 Tab 可见焦点。 |
| 信息密度与状态 | 已有内容克制、错误/空/加载规范；没有明确规定汇总优先、技术明细按需展开，也未区分未知、部分可用与真实零值。 | 补齐渐进展示原则及 Unknown、Partial、Confirmed zero 状态语义；异常、安全风险与确认信息须持续可见。 | 系统缓存汇总与分桶详情由 `system-settings-storage.js` 投影；上列整改证据包含 ready、全部未知/失败、部分可用、确认 `0 B` 的摘要和展开画面。用量弹层见主线提交 `5b4f38b0010bbf37670539cce2bc9b653ed698de`。 |
| 会话与执行过程 | 已有消息正文基线、通用状态和控件规则；未概括消息动作、过程聚合/折叠、耗时与后台会话反馈、阅读位置连续性。 | 增加跨页面摘要与 feature-doc 链接；明确保留思考动画现状。 | PR #98（历史消息编辑与重新生成，`70ffa0be`）、PR #100（统一执行时间线，`4d35ab9b`）、PR #101（历史恢复，`8b31fb46`）均已合并；PR #130（会话草稿与只读历史）于 2026-12-04 合并。源码包括 `conversation-work-log.js`、`execution-timeline-view.js`、`reading-position.js` 和 `runtime-conversation.js`；功能细节见 [会话界面](../conversation-ui.md) 与 [P5-C 验收](../session-ux-p5c-acceptance.md)。 |
| 文件引用与工作面板 | 已有共享 Surface 及通用浮层规则；文件悬停/触屏入口、附件密度和面板切换连续性尚未成为共性摘要。 | 增加紧凑附件、可发现预览入口及复用共享面板的视觉交互原则，不复制文件安全、类型或打开契约。 | 文件引用与附件分别见 PR #109–#111；只读统一预览 PR #112 已合并（主线合并提交 `ac812c6fa49dfd960867a5688ee6f61cb8ec5f67`）。细节见 [文件引用](../file-links.md)、[工作区与生命周期](../work-surfaces.md)和[统一预览契约](../unified-file-viewer-contract.md)。 |
| Browser 与实时小窗 | 已有右侧面板材质和共享布局规则；工作台标签、小窗展示/接管及会话切换的共同视觉边界未写入全局规范。 | 增加只涵盖展示层的摘要，明确展开/收起与接管有别、小窗状态独立于自动展示偏好；授权、Runtime 与帧流留在功能文档。 | PR #127（`797d62f0`）、#128（`5f4a2185`）、#129（`e2351ef4`）均由 GitHub 确认于 2026-12-04 合并。功能文档为 [Browser P1](../browser-runtime-p1.md)、[P2](../browser-settings-p2.md)、[P3](../browser-live-preview-p3-acceptance.md)。 |
| 近期其他模块 | 材质、侧栏表面、字体角色、按钮、消息通知和局部动效已有专门规则或 feature docs；本次未发现需要新造全局业务规则的证据。 | 保留既有条款；仅补充通用信息密度与动画连续性原则。 | Allo/MiSans 经 PR #119，OpenMono 由 `0baced25a20e06b2c2815a4533cc38a69f049968` 接入；日志/诊断由 `99c27ad4832832742d24d6a0b60ee52c34ad6f48` 整合；PR #116（Visual Replies，产品提交 `6fd24998`）、#117（供应商 OAuth，`1d938acf`）、#121（通知与材质，`aded466c`）已合并；共享 MCP/Skills 选择器见 `123a162c`。UI Moments 的局部参数仍见[局部动效文档](ui-moments-effects.md)。功能细节仍由[能力展示](../agent-capabilities.md)、[扩展](../extensions.md)、[MCP](../mcp.md)、[供应商认证](../provider-auth.md)和[更新](../updates.md)维护。 |

## 本轮增量修订（基于 `f324c0f6`）

本节记录上一轮提交遗漏条款的恢复及新增说明。证据按当前 `origin/main` 源码和已合并/已验收材料核对；本次只改文档，不重跑 UI 渲染或产品测试。AGENTS.md 已包含“建立或验收跨页面通用规则时，同任务更新唯一全局规范；未形成新通用规则时不强制改规范”的同步要求，因此本轮不重复修改。

| 主题 | 审计发现 | 本次修订与采纳依据 |
| --- | --- | --- |
| 侧栏项目行与会话搜索 | 上一轮移除了两个详细章节，但只留下 `app-shell.md` 链接；该专项文档中的部分历史文字已与当前状态/Runtime 行为冲突。 | 在全局规范恢复 `.pj-select` 的命中区和 disclosure 语义、展开与当前项目标记独立、路径索引的页面内展开状态、行尾独立按钮、未发送草稿复用、项目名称截断/操作布局、读取状态及搜索 toggle/焦点/异步清理。依据：`b093c4d0`（独立项目展开）、`ef082fde` / `c93b4ab9` / `5933812f`（项目行与搜索收敛）、`71fb1436`（草稿与只读历史）、当前 `public/projects.js`、`public/sessions.js`、`public/sidebar-search.js` 与 `public/sidebar-expansion.js`。展开状态是当前页面内存态，不写配置或磁盘。 |
| 桌面侧栏调宽 | 上一轮删除了具体几何和中断清理条款；`app-shell.md` 仍保留 700px 下 190px 侧栏等旧描述。 | 在全局规范恢复 275px 默认、224px 桌面最小、视口计算最大值、≤900px 固定 240px、首选宽度持久化与窄窗 clamp、轨道/键盘/双击、拖拽取消及失焦/隐藏/异常清理、原生 Browser 几何 owner 约束。依据：`616a1c13` 及 `public/ui/sidebar-layout.js`、`public/app-shell.css`、`public/right-pane.js`；并修订 `app-shell.md` 中与当前 DOM 和 Runtime 路径冲突的历史陈述。 |
| 设置行组件调用 | 规范已规定扁平行，但没说明如何避免公共原语当前的 tile/分隔线默认。 | 规定常规项统一使用 `createSettingsRow`；平坦行显式传 `flat: true, divider: false`，禁止依赖默认参数。卡片仅用于需要独立视觉容器的语义内容。依据：`public/ui/primitives.js` 默认参数及 `public/ui/primitives.css` 的样式；系统/浏览器整改调用 `system-settings.js`、`browser-settings.js` 与提交 `32374a80`。本次未改组件默认或调用方。 |
| Picker 键盘顺序 | `createPicker` 默认 `tabBehavior: 'restore'`，与设置表单按控件顺序 Tab/Shift+Tab 的推荐不同；只写“Tab 按逻辑顺序”容易被误读为组件默认行为。 | 明确组件当前默认是 `'restore'`；普通设置表单显式用 `'advance'`，确需原焦点恢复的特殊场景显式用 `'restore'`。补充主题材质、选中/hover/focus/disabled 一致性，同时保留键盘可见焦点。依据：`public/ui/picker.js`、`public/ui/anchored-menu.js`、`public/ui/primitives.css` 和浏览器设置的 `tabBehavior: 'advance'` 调用。既有 Picker 调用不在本次批量修改。 |
| Visual Replies | 上一轮仅链接 P2 覆盖索引，没有全局展示约束；P3 收尾明确本轮未修改 P1/P2 UI，且交互预览资格未通过，实际观察仅覆盖静态预览。当前 Artifact 代码没有独立的用户可见 Empty 视图。 | 全局规范只加入已观察到的内联展示、单层有意图表卡片、避免重复容器/工具栏、内容边界、主题 Token、已有加载/错误反馈和静态降级标记等视觉原则。预览入口、容器选择、展开/收起的焦点与阅读位置、缩放和 resize 等具体行为仍待专项验收，不提升为全局合同。真实空值遵循既有 Empty 语义，不据此增加 Artifact 专有空态。依据：当前 `html-artifact-*`、`viz-*`、`markdown.js` 及 Visual Replies P2/P3 文档；P3 最终验收 `6b2671a9` 只作为边界与视口证据，不宣称动态 DOM/Canvas/SVG 交互验收通过。 |

## 本轮发现的文档与实现差异

- `docs/app-shell.md` 旧段落称 700px 窗口下侧栏 190px、折叠不持久化以外无“仅宽度保存/启动展开”限定，并把 Global Rail 当作展开态主导航。当前 aside 在视口 ≤900px 时为 240px；展开态主要导航位于侧栏内，Global Rail 只在折叠态提供展开按钮。现已改写相关说明并将旧阶段内容标为历史记录。
- `docs/app-shell.md` / `docs/sessions.md` 原称跨项目会话或新建会话必须先激活 Pi 工作区并调用 `switch_session`。当前项目预览优先通过 Runtime 打开后台只读会话，项目加号优先请求复用后台草稿；显式菜单的项目浏览/激活也按会话模式处理。相关文档现已区分 Runtime 项目预览和 Classic 当前工作区切换。
- Runtime 下从项目行打开未发送草稿会选中并展示目标草稿，不等于改变 Classic/Pi 工作区；全局条款已用这两个作用域分别表述。
- `public/projects.js:335-340` 的菜单旁注仍用旧的 Classic-only 解释描述项目设置范围及切换项目会重启 Pi；当前行为按会话模式和 Runtime workspace scope 处理。它是源码注释陈旧，不是本次 UI 行为改动；本次范围禁止修改产品源码，留待独立清理任务。
- **已关闭（2026-12-06）**：原审计记录的业务 `select` 有四处；专项全量重扫后又定位到协同画布的连线目标、对齐动作、布局方向和导出背景四处，合计八处用户可见控件。八处已全部接入共享 Picker。最终扫描的用户可见原生 `select` 为 0；`runtime-conversation.js` 仍有两个 hidden、non-focusable 诊断镜像，vendor PDF 与注释分别排除。见 [集中验收](legacy-ui-browser-cleanup-acceptance.md#七原生下拉选择器整改前后清单)。
- **已关闭（2026-12-06）**：原审计记录外观页、信息页和快捷键行继续沿用 tile 或行间细线。专项已让相关普通设置行显式使用 `flat: true, divider: false`，快捷键与编辑器行使用对应的无 tile、无装饰类；公共原语默认值未改。见[设置页视觉对比](legacy-ui-browser-cleanup-acceptance.md#八设置页面视觉对比)。
- **已关闭（2026-12-06）**：原审计记录信息页内容宽度为 760px。专项统一到公共 `--settings-detail-content-max: 880px`，并补充窄窗水平 padding；渲染实测信息页由 760px 变为 880px，窄窗无横向溢出。见[页面宽度统一结果](legacy-ui-browser-cleanup-acceptance.md#九页面宽度统一结果及必要例外)。
- Visual Replies P3 源码及打包应用的交互预览资格均未通过，记录为静态预览；动态 HTML/DOM/Canvas/运行时 SVG 的交互能力和完整安全资格仍未验证，不能从 P3 覆盖视口或深浅主题推定通过。

## 后续状态与本轮关闭记录

- 八处用户可见业务原生选择器（审计已知四处加协同画布四处）、旧式设置 tile 和信息页 760px 宽度均已由 [`fix/legacy-ui-browser-cleanup` 集中验收](legacy-ui-browser-cleanup-acceptance.md)关闭。原发现与提交范围保留在上文，作为审计 provenance；后续 UI 审计不应继续把它们列为未处理遗留。
- 公共 `createSettingsRow` 的默认参数仍保持 `flat=false`，这是为兼容需要独立视觉容器的语义内容；普通设置调用方现已显式写明平坦、无装饰边界。该公共默认值不是本轮遗留缺陷。
- 信息页、外观页和快捷键页普通内容现统一使用 880px 内容上限；快捷键表格、日志、长路径等若真实需要横向空间，按页面容器已有规则保留为语义例外。
- `docs/surface-final-acceptance.md` 仍将 PR #112 描述为未合并；GitHub 已确认其 MERGED，且当前主线含合并提交 `ac812c6f`。这属于验收文档状态陈旧，不是本次产品行为回归；完整测试证据仍按该文档的提交范围判断。
