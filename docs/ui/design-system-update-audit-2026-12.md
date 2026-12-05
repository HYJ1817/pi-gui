# 全局 UI/UX 规范增量审计记录（2026-12-05）

> 本文仅记录本次审计依据、采纳范围与待处理差异，不是设计规范。唯一全局规范仍是 [design-system.md](design-system.md)；业务契约继续由对应功能文档维护。

审计基线为拉取后的 `origin/main`，HEAD `9ab56582a8e5c90bd006fc2ab209f37121e8d848`。对照 AGENTS.md、REVIEW.md、文档导航、全局规范、功能文档、当前源码与主线提交；通过 GitHub 核实相关 PR 状态。未把未合并设计或规划提升为规范。本任务未改产品源码，因此没有重跑 UI 渲染、测试或产品构建；引用的截图和测试仅表示其各自已验收提交的证据范围。

## 差异判断与采纳依据

| 主题 | 原规范判断 | 本次处理 | 当前实现与已验收依据 |
| --- | --- | --- | --- |
| 设置页布局 | 已有设置原语、间距与标题角色；规则仍认可逐行 tile、6px 行间距及可选细线，未统一页面尺寸与操作列。 | 明确以连续平面、平坦无分隔行、语义分组和左右标签/值为默认；记录共享标题、页面边距、宽度、行高与操作列基线。 | [设置页整改截图记录](settings-remediation-evidence/README.md)来自 `32374a8062a10c42f7cbbfd1cb20e6bc808ea2d7` 与 `948ba97b053bab0aff57252ef81d8c2f10ae7c91`，含系统/浏览器深浅主题、两种视口与 41 张整改后截图。系统缓存明确区分就绪、未知/失败、部分可用和确认零值。 |
| 应用下拉菜单 | 旧规则允许普通短选项使用系统原生 `select`，共享 `createPicker` 只在需要主题匹配时使用，和近期共享菜单实现冲突。 | 要求普通应用下拉复用公共 picker；补充材质、选中、悬停、禁用、键盘焦点、回焦、外部关闭及视口边界要求。 | `32374a80` 的系统/浏览器整改接入共享 picker；`1a4e9212aee1e439bb43f501358e622b3946be76` 统一日志/诊断行与下拉，`123a162ceeb4c1655bba66458eb3fc68f262fc71` 抽出 MCP/Skills 列表选择器。整改截图记录的浏览器设置为 7 个共享 picker、0 个原生 `select`，并实际覆盖 Escape 回焦和 Tab 可见焦点。 |
| 信息密度与状态 | 已有内容克制、错误/空/加载规范；没有明确规定汇总优先、技术明细按需展开，也未区分未知、部分可用与真实零值。 | 补齐渐进展示原则及 Unknown、Partial、Confirmed zero 状态语义；异常、安全风险与确认信息须持续可见。 | 系统缓存汇总与分桶详情由 `system-settings-storage.js` 投影；上列整改证据包含 ready、全部未知/失败、部分可用、确认 `0 B` 的摘要和展开画面。用量弹层见主线提交 `5b4f38b0010bbf37670539cce2bc9b653ed698de`。 |
| 会话与执行过程 | 已有消息正文基线、通用状态和控件规则；未概括消息动作、过程聚合/折叠、耗时与后台会话反馈、阅读位置连续性。 | 增加跨页面摘要与 feature-doc 链接；明确保留思考动画现状。 | PR #98（历史消息编辑与重新生成，`70ffa0be`）、PR #100（统一执行时间线，`4d35ab9b`）、PR #101（历史恢复，`8b31fb46`）均已合并；PR #130（会话草稿与只读历史）于 2026-12-04 合并。源码包括 `conversation-work-log.js`、`execution-timeline-view.js`、`reading-position.js` 和 `runtime-conversation.js`；功能细节见 [会话界面](../conversation-ui.md) 与 [P5-C 验收](../session-ux-p5c-acceptance.md)。 |
| 文件引用与工作面板 | 已有共享 Surface 及通用浮层规则；文件悬停/触屏入口、附件密度和面板切换连续性尚未成为共性摘要。 | 增加紧凑附件、可发现预览入口及复用共享面板的视觉交互原则，不复制文件安全、类型或打开契约。 | 文件引用与附件分别见 PR #109–#111；只读统一预览 PR #112 已合并（主线合并提交 `ac812c6fa49dfd960867a5688ee6f61cb8ec5f67`）。细节见 [文件引用](../file-links.md)、[工作区与生命周期](../work-surfaces.md)和[统一预览契约](../unified-file-viewer-contract.md)。 |
| Browser 与实时小窗 | 已有右侧面板材质和共享布局规则；工作台标签、小窗展示/接管及会话切换的共同视觉边界未写入全局规范。 | 增加只涵盖展示层的摘要，明确展开/收起与接管有别、小窗状态独立于自动展示偏好；授权、Runtime 与帧流留在功能文档。 | PR #127（`797d62f0`）、#128（`5f4a2185`）、#129（`e2351ef4`）均由 GitHub 确认于 2026-12-04 合并。功能文档为 [Browser P1](../browser-runtime-p1.md)、[P2](../browser-settings-p2.md)、[P3](../browser-live-preview-p3.md)。 |
| 近期其他模块 | 材质、侧栏表面、字体角色、按钮、消息通知和局部动效已有专门规则或 feature docs；本次未发现需要新造全局业务规则的证据。 | 保留既有条款；仅补充通用信息密度与动画连续性原则。 | Allo/MiSans 经 PR #119，OpenMono 由 `0baced25a20e06b2c2815a4533cc38a69f049968` 接入；日志/诊断由 `99c27ad4832832742d24d6a0b60ee52c34ad6f48` 整合；PR #116（Visual Replies，`6b2671a9`）、#117（供应商 OAuth，`1d938acf`）、#121（通知与材质，`aded466c`）已合并；共享 MCP/Skills 选择器见 `123a162c`。UI Moments 的局部参数仍见[局部动效文档](ui-moments-effects.md)。功能细节仍由[能力展示](../agent-capabilities.md)、[扩展](../extensions.md)、[MCP](../mcp.md)、[供应商认证](../provider-auth.md)、[更新](../updates.md)和[Visual Replies 验收](../visual-replies-p2-coverage.md)维护。 |

## 待独立任务处理的规范/实现差异

- 应用源码仍有四个系统原生菜单选择器：`browser-tabs-toolbar.js:38` 的 Profile、`project-config.js:258` 的模型和 `:298` 的思考等级、`ui/fallback-settings.js:16` 的备用模型。它们会绕开共享材质与焦点样式；本次只记录，未改产品代码。
- 设置行公共原语仍默认绘制独立 tile：`ui/primitives.js:275-277` 默认 `flat=false`，`ui/primitives.css:609-617` 使用行背景；`flat` 行的相邻细线默认开启（`:672-681`）。外观页 `appearance.js:145`、信息页 `about.js:133,216,226` 等调用仍沿用该默认；快捷键行在 `styles.css:3452-3460` 和 `:3634-3642` 明确使用逐行 tile。系统页与浏览器设置页已显式采用 `flat:true, divider:false`（`system-settings.js:76-78`、`browser-settings.js:96`）。这些调用尚未按新规则统一。
- 信息页内容宽度仍为 `760px`（`styles.css:3821`），系统和浏览器设置使用 `880px` 基线（`system-settings.css:2-4`、`styles.css:3796`）。信息页是否保留窄栏应在后续布局任务中基于内容和渲染证据决定，不在本次静态审计中直接判为缺陷。
- `docs/surface-final-acceptance.md` 仍将 PR #112 描述为未合并；GitHub 已确认其 MERGED，且当前主线含合并提交 `ac812c6f`。这属于验收文档状态陈旧，不是本次产品行为回归；完整测试证据仍按该文档的提交范围判断。
