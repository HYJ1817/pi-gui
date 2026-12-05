# P14-A App Shell

## 侧栏几何与材质历史记录（2026-11-29）

该记录描述当时核对的侧栏尺寸和材质。当前默认宽度、窄窗边界、持久化、调宽交互和 Browser 几何规则已迁入[全局设计规范](ui/design-system.md#桌面侧栏调宽)；侧栏折叠与搜索仍由 `app.js` 持有。

桌面工作区按 T3 默认配色：深色主区与侧栏都是黑底，浅色分别为 zinc-25、zinc-50；右栏内容延续主画布。CSS 顶栏、原生窗口底色和原生按钮覆盖层分开绘制（详见下方源码对照）。只有浮层及 Composer 使用玻璃，不做全窗口透明或 Acrylic。右栏 dock/overlay、Surface 实例及 Browser 原生遮挡的 owner 不变；侧栏拖动通过原有集中入口临时遮挡原生视图。

[T3 固定源码对照](sidebar-surface-reference.md)、[实现与当次验收状态](sidebar-surface-acceptance.md)及[全局设计规范](ui/design-system.md#应用表面与公共材质)记录各自范围的来源与证据；当前侧栏样式和材质不从历史截图推定。

## Refined 基础实施（2026-11-01，历史验收范围）

`codex/ui-refined-implementation` 工作区已从 main `eac79ca` 接入 Refined。历史设计记录的 264/224px 不再代表当前实现（本任务之前代码已为 275/240px）。
展开时只有一列项目/会话侧栏；原 Global Rail 只在侧栏折叠时承载展开按钮。
任务与审阅移入设置的工作区分组；技能在设置 › Agent 能力，MCP 配置在设置 › 扩展与 MCP，扩展是侧栏主导航的独立入口（见 [agent-capabilities.md](agent-capabilities.md)），打开时它画出选中态、当前会话行让出高亮，侧栏同一时间只有一处选中；设置目录替换会话列表，Chat DOM 保持挂载。
设置返回 Runtime 必须通过原 `focusRuntimeById` captured-owner 路径恢复后端焦点、模型活跃态、右栏 owner 和 Git scope；失败保留设置并允许重试，迟到恢复不得覆盖新导航。
模型供应商、认证、更新、诊断、日志、外观和快捷键叶子在中央设置页复用原表单 build/close/dispose；危险确认与需要模态遮挡的操作继续使用确认层。离开详情会按实例 dispose，迟到响应不能重写新页面。

会话标题右侧保留工作面板总开关与 More。Changes、Browser、Specs、协同与分支树在右面板导航内，仍调用原 handler。
面板默认 392px、最小 320px、最大 560px 且不超过窗口一半；dock/overlay 继续按真实剩余聊天宽度计算。
模型浮层增加本地过滤，只使用 Pi 已返回的名称、ID 与 Provider，不发送查询或改变模型事实源。
多项工具活动默认折叠，汇总保留真实运行/失败/未知计数，用户手动展开状态不会被后续事件重置。

实际截图、定向测试、完整测试状态和打包证据见
[生产实施验收记录](../designs/ui-ux-2026-10-31/reports/17-production-acceptance.md)。
以下为旧阶段记录，不覆盖上述新入口。

以下 IA 段落是 P30 阶段记录，不描述当前入口；当前 DOM 与行为见本节后的“当前侧栏与会话入口”。
P30 IA 和验收链接仅说明当时的项目状态，不作为当前菜单映射： [P30 IA 审计](p30-ui-ia.md) · [P30 验收报告](p30-acceptance.md)。

## 当前侧栏与会话入口（2026-12-05 源码核对）

当前外壳由项目与会话侧栏、主工作区和按需右侧工作面板组成。侧栏展开时，主导航和底部设置/通知入口都在 `projectSidebar` 中；侧栏折叠后，顶栏 `globalRail` 只显示“展开侧边栏”按钮，不承载独立主导航。当前 DOM 与入口以 [public/index.html](../public/index.html)、`public/app.js` 和 [侧栏几何实现](../public/ui/sidebar-layout.js) 为准，旧阶段 IA 不再用于推导当前导航。

视口宽度小于等于 900px 时，有效项目侧栏宽度为 240px，拖拽轨道隐藏；700px 客户区仍采用该 240px 值，不是 190px。侧栏展开/折叠只影响本次页面视图，启动默认展开；用户仅持久化首选侧栏宽度，窄窗 clamp 不覆盖该首选值。完整边界、拖动中断、键盘调宽及原生 Browser 几何约束见[全局设计规范的侧栏条款](ui/design-system.md#桌面侧栏调宽)。

项目标题区域只展开/折叠该项目自己的会话块。项目展开状态按路径索引，多个项目可同时展开，列表重画期间保留，但只存在于当前页面内存，不跨重启持久化。展开/折叠、搜索 toggle、搜索清理、项目加号草稿复用和图标样式见[全局设计规范](ui/design-system.md#侧栏项目行与会话搜索)。

每个项目行都有独立的加号和三点菜单。加号调用项目会话 owner，在该项目作用域内创建或复用未发送草稿；重复点击返回同一草稿，不创建并行草稿。草稿提交与模型选择由会话 owner 按 Classic/Runtime 路径处理。三点菜单只显示当前作用域可用的项目动作；Runtime 项目浏览/设置按所选 Runtime 会话的 workspace scope 解析，Classic 项目切换走显式菜单动作。不能把“普通标题点击”“切换项目”“项目设置”描述成跨模式固定地重启或清空 Pi。跨项目会话预览、Runtime 只读打开和 Classic 当前工作区 `switch_session` 的区别见[会话文档](sessions.md)。

旧阶段所称的 Global Rail 主导航与当前 DOM 不同。除折叠侧栏后的展开按钮外，主导航入口均位于展开的 `projectSidebar`；不要根据旧阶段截图或功能列表判断当前导航。

P14 阶段关于搜索 toggle、项目 disclosure、行尾动作与读取状态的详细记录已由[全局设计规范](ui/design-system.md#侧栏项目行与会话搜索)恢复并结合当前实现校正。项目用量摘要与明细仍按会话自身状态展示；相关数据路径由会话模块维护。

P14-A 期间捕获的标题栏、原生按钮和材质结论仍作为当期记录；当前渲染约束见[侧栏与材质验收](sidebar-surface-acceptance.md)和[全局设计规范](ui/design-system.md)。

本 P14 阶段没有修改 Planner DAG、Attempt、审阅、Git Changes、会话存储与分支、provider / diagnostics API 或 pi RPC。工作区仅调整外层尺寸和背景，消息流、工具时间线与输入框内部保持原样。

P14-D 将任务、文件变更、扩展改为 Global Rail 的 Stage 一级视图；Chat 与 Composer 切出时仅隐藏，原 DOM 和流式处理继续保留。二级弹窗仍由独立的 Modal 管理。实现与生命周期见 [work-surfaces.md](work-surfaces.md)。

验证入口：`npm test` 覆盖导航 DOM、handler、项目与会话切换、搜索等；`npm run harness` 加 `npm run shots:harness` 用真实 Chrome 验证 57–66 场景，以及 900、1200、1536px 三个宽度场景，包括展开、折叠、项目与会话、Rail 激活、More、用量和 700px 宽度。每张场景都带结构或视口数值判据。

P14-E 将 Shell 的可点击选中态、悬停态与焦点环统一到中性灰阶。More 与项目菜单在 Escape 后把焦点还给触发按钮；一级工作区替换时若焦点位于被卸载的 Surface，焦点移到新一级导航，回 Chat 时移到可用输入框；无项目导致输入框禁用时回到 Home 导航。用量的正常进度采用灰色，超过阈值才显示警告或错误色。

普通 Modal 每次打开前恢复基础布局类，避免先打开宽 Planner 弹层后，供应商等小弹窗继承其宽度或高度。确认框继续使用独立层与原来的取消语义。

Electron 的最小客户区调整为 700×600，并与保存窗口状态的下限共用同一常量；700px 样式因此也能在真实桌面窗口使用。

Windows 150% 缩放下，请求 700×600 可能得到约 701×602 的实际客户区。窄屏 CSS 阈值留到 720px，确保 DPI 取整后的真实窗口仍采用上下分栏和较窄侧栏。
