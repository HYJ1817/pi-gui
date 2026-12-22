# Generative UI：持久交互组件

普通可视化继续使用 `html_render`。需要保存业务数据、提交表单或让 Agent 持续修改的小应用使用 `html_widget`。两者共用原来的 HTML Artifact、消息时间线、主题和 iframe 隔离，不增加另一套会话或聊天系统。

参考源码、固定 SHA 和能力对照见 [源码研究](generative-ui-reference.md)，本次验证与限制见 [验收记录](generative-ui-acceptance.md)。开发与合并边界仍由 [AGENTS](../AGENTS.md)、[REVIEW](../REVIEW.md) 和 [安全规范](security.md) 持有。

## 原实现审计

以下是基线 `3f40997afa322f286d5469b56f2485c37f29a1a1` 的实际分层，以及本次改动的归属。

| 既有所有者 | 已具备的能力 | 本次处理 |
| --- | --- | --- |
| `html-artifact-model` / store / projection | 原生工具结果的闭合引用、不可变 HTML、限额、原子发布、输出脱敏 | 复用，只增加可选 widgetId / widgetVersion / stateSchema；旧引用保持有效 |
| `html-render-bridge` / 扩展 | 私有随机 token、真实 Pi 工具声明与会话归属核验、取消与发布边界 | 注册一个有 action 的 html_widget，复用同一认证桥与原生工具结果 |
| `html-artifact-sessions` / http | Runtime、Classic、休眠历史与原生分支的读取授权 | 复用；Widget HTTP 使用同一个 authority，不根据组件自己提供的 sessionId 选择会话 |
| viewer / frame / interactions / runtime | 延迟挂载、真实隔离文档、尺寸与滚动测量、暂停、重试、主题同步 | 增加受验证的 Widget 消息与状态控制器；普通 HTML 不注入 pi API |
| dialog / layout / controls / theme | 原 iframe 放大、布局保持、公共图标与设计变量 | 保留放大路径；版本与右侧工作区仅增加组件专用薄层 |
| messages / tool-history / runtime timeline/store/conversation | 原生位置的 Artifact 卡片、历史恢复、会话作用域销毁 | Widget 按稳定身份合并更新；普通 HTML 仍是独立快照 |
| Electron `html-artifact-security.cjs` | iframe 资格登记、沙箱、导航/权限/网络约束 | 保留原生实现；发现嵌套文档的基线 TURN 外发，未合格的加固实验已撤回，保留专项失败与阻断项 |

原实现能够运行普通 HTML 内部交互，但没有持久业务状态、结构化发送、连续源码版本和 Agent 调试闭环。`html_preview` 是独立的原生渲染检查能力，不是状态存储或交互会话。没有删除这些已存在的职责，也没有把它们复制成新的 Artifact 引擎。

## Agent 入口

`html_widget` 只增加一个工具名。常驻提示只说明适用场景、先发现帮助和优先修改已有组件；完整 API、示例、限制与故障恢复通过 `{action:"help"}` 本地按需返回。工具说明与指南唯一实现位于 [widget.js](../extensions/pi-gui-html/widget.js)。

| action | 主要参数 / 返回值 |
| --- | --- |
| help / list | 帮助；当前原生分支可见的 id、标题、版本、baseVersion |
| make | title、html、可选 state/stateSchema；生成稳定 id 与第一个源码快照 |
| read | id、可选历史 snapshot ID；返回 HTML、版本、最新 baseVersion 与所选 schema 状态 |
| write / edit | id、当前 baseVersion；完整 HTML 或最多 16 个顺序精确替换 |
| state / change_state | 读取；以 expectedRevision 加 patch 或 value 更新业务对象 |
| errors / frames / run | 读取有界运行错误；查当前实例；在指定 iframe 中运行有界调试代码 |
| open | 定位并重新打开已有卡片，不发布新源码 |
| restore | 复制所选历史 HTML 为新的当前版本，不回滚业务数据 |

`baseVersion` 和参数 `version` 是快照的 64 位十六进制 ID；界面上的 v1、v2 是显示序号。冲突后重新读取再修改，不盲目覆盖。相同内容、标题、高度和 schema 的修改不创建新版本。

## 源码、状态和运行实例

三个事实分别由其最小所有者持有：

1. **源码版本**：既有 Artifact 存储保存不可变 HTML；真实 Pi 分支中的成功 typed toolResult 决定可见版本。Widget 稳定 id 来源于创建时的原生 session/message/tool-call 身份。未进入原生历史的孤立文件不能自行取得访问权。
2. **持久业务状态**：`html-widget-store.js` 保存 `session + widget + stateSchema` 对应的 JSON 对象与 revision。独立于 HTML，状态变更不调用模型、不重新生成源码、不重载 iframe、不重建消息列表。
3. **临时实例**：controller 持有 iframe 实例、视图可见性、待确认请求和订阅；服务端只保留有界 heartbeat、错误和调试请求。这些不是会话数据库。

业务数据例子包括填写内容、任务完成状态、参数和小型应用数据。临时焦点、悬停、未需跨重载保留的选择等放在 iframe 变量里。源码升级会执行新代码，模型应从持久状态重建界面；不能声称任意旧 JavaScript 闭包跨源码更新存活。

在 Widget 内：

```js
await pi.ready;
const draw = state => { /* 根据业务数据更新已有 DOM 或图表 */ };
draw(pi.state.get());
const unsubscribe = pi.state.subscribe(draw);
await pi.state.update({ completed: true }); // 顶层合并
await pi.state.set({ completed: true, title: '任务' }); // 替换对象
const receipt = await pi.send({ choice: 'mobile' }, { summary: '已选择移动端方案' });
```

get 返回脱离原对象的同步副本；set/update 等待宿主 CAS 回执。每个实例串行写入；同文档内同 scope/schema 的视图即时广播，其他视图可见期间每 3 秒同步。冲突会读取权威状态并拒绝原操作，由组件展示和处理，不自动重放有副作用操作。历史版本禁止写状态与提交。

更换 stateSchema 表示改变业务数据格式。新 schema 使用独立对象；旧 schema 保留，恢复旧 HTML 时仍能读取原 schema。没有隐式迁移和把旧格式强塞进新组件的行为。分叉会话可继承源 HTML 引用，但在新会话拥有独立业务状态。

## 保存与故障语义

新状态 writer 只走 `lib/secure-files.js`：固定根 witness、目录/文件身份、CAS 预期对象、事务写入与结果验证。配额与状态在同一有界 ledger 原子发布，跨进程并发不能各自消耗同一剩余额度。进程内队列用于排序，不代替文件系统 CAS。

作用域在请求开始、排队读取完成后、writer 派发前再次核对。过期分支不得借已排队的工作写入。存储冲突、损坏、未知提交结果、权限或平台能力不足均返回失败，不重置为空对象、不回退普通 fs writer、不默默覆盖。

当前限额：单业务对象 64 KiB / 深度 32，单会话 64 个 schema/内部 receipt 记录与 1 MiB，全局 1024 个记录与 4 MiB；源码仍受既有 2 MiB/快照、会话和全局 Artifact 配额约束，单组件最多 128 个源码版本。**没有自动驱逐用户源码或状态。**达到配额明确失败；当前不提供自动 GC、无限版本或通用状态迁移工具。

安全 writer 的当前平台资格沿用项目既有 **Windows x64、固定本地 NTFS** 限制。其他平台没有通过这次写入资格验证；失败必须保留原状态。

## 提交给所属 Agent

宿主绑定组件、快照、版本、requestId 与摘要，再把结构化数据封装成原生普通 user prompt；模型收到来源说明与完整数据。Runtime 走既有 registry.command，Classic 走既有命令 admission/工作区/停止闸门。两者使用已核实的公开 `prompt + streamingBehavior:'followUp'`：空闲时开始执行，忙时进原生后续队列，不新建一个聊天系统。

聊天显示人类可读摘要，详细数据折叠展示。大数据在有界时间线中保留摘要，完整原生内容仍供 Agent 和可恢复的执行消息详情读取。协议文本、源码、帮助文档、工具状态对象不会作为普通工具详情铺满聊天。

发送前持久保存 pending receipt；相同 requestId 与载荷只派发一次，不同载荷报冲突。原生 user echo 成为已接受的权威事实，后续提交会清理已 echo 的冗余 receipt。模型可以在 HTTP 回执返回前更新组件，不能因此错误否认已发送事实。

accepted / queued 仅证明接收或入队，不代表模型已完成。停止、不可发送、断连等已知派发前拒绝允许明确重试。派发结果不明或应用重启后未发现原生 echo 的请求显示“待确认”，保留数据但不自动重放，避免产生第二个模型任务。运行时内存队列不会被误称为重启后仍会执行的持久任务队列。

## 展示、版本与主题

同一 Widget 在 Runtime 与 Classic 时间线保留卡片的稳定身份，后续源码更新替换引用。原卡片仍在有界时间线中时保留位置；长会话裁剪已移除旧位置时，在当前原生结果位置保留唯一的新卡片。正在查看最新版本时跟随更新；主动选择历史版本后保持固定，提供“返回最新”。Agent restore 产生新版本，状态是否兼容由 schema 选择决定。

内嵌、放大和右栏借用同一个已挂载节点与 iframe。右栏由 `secondary-surface.js` 和 `right-pane.js` 持有，不维护另一份宽度/标签/会话体系。面板关闭后内容回原位，所属会话销毁时释放。切换主题、业务状态、面板位置和放大方式不应重建 iframe。切会话、刷新、重启和源码版本变化允许重新挂载，再从持久状态恢复；不承诺临时闭包或未保存输入跨这些边界存活。

已有主题桥只下发已解析设计变量，生成页面不能读取宿主样式树。Widget 默认字体、颜色、滚动条与基础控件使用共享变量，源码可以用低优先级默认样式扩展；普通 HTML 的既有外观和能力保留。版本和面板操作复用公共图标按钮/动作菜单，低频操作在 hover 和键盘 focus 时出现，不另铺常驻诊断栏。

## 错误与受控调试

捕捉 JavaScript error、unhandledrejection、资源失败和初始化异常。有界错误按内容去重，每版本最多 20 项，包含次数；frames 用 15 秒 heartbeat 识别活跃实例。Agent 按需 errors/frames/run 排查并更新原组件，不把大量技术信息推给用户或永久注入上下文。

run 只在精确 session/artifact/instance/request 绑定的 iframe 中执行最多 8192 UTF-8 字节的 async 函数体，返回最多 16 KiB JSON。普通 HTML 不具备此桥。页面没有宿主 token、Node、Electron、文件或任意 Pi 工具；既有 CSP、opaque origin、导航/RTC/权限约束保留。网络隔离存在本次复现的基线后代文档缺口，不能声称所有 realm 均无外发，见[验收记录](generative-ui-acceptance.md)。

**超时只停止等待，不能抢占同步 JavaScript 或回滚副作用。**run 不是 CPU 隔离器；模型必须避免无限循环，超时后查状态而非自动重试。运行观察和活跃实例在重启后不保留；源码版本和已确认业务状态保留。

## 扩展与回滚

新实现没有引入 npm 依赖。公共接口是 html_widget 与 iframe 的 pi API；没有把 Pi Roam 多人服务、角色系统或 T3 MCP Apps 权限桥移植进桌面宿主。

新离线套件通过 `test:html-widgets` 加入现有 `test:html-artifacts`，从唯一 npm test 链进入分组。真实模型和 Electron 专项独立显式启用，结果分层记录。回退本次功能提交可恢复原有 HTML；新增状态文件和带可选 widget 字段的不可变快照不主动删除。旧版本程序不具备持续 Widget 的语义，应保留原数据再升级恢复，不能把回滚说成数据格式降级转换。
