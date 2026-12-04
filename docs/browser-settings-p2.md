# 浏览器 P2 设置与工作台

## 源码对照

T3 对照固定在 `58c7ed114815d56d1ffdb91780d725051cc343e1`，与 P1 使用同一提交。Pi-GUI 开发基线为 main 的 `cc724629061d84cb043134731dbf6ec8218fc516`。工作台使用 pi-GUI 的设置行、菜单、图标、主题和原生视图布局。 [T3 固定源码](https://github.com/pingdotgg/t3code/tree/58c7ed114815d56d1ffdb91780d725051cc343e1) · [P1 源码对照](browser-runtime-p1-reference.md) · [设计规范](ui/design-system.md)

| 对照范围 | T3 源码行为 | Pi-GUI P2 |
| --- | --- | --- |
| 设置与权限 | Agent 浏览器权限来自服务端设置，按项目覆盖。客户端管理链接默认目标、浮窗自动展示与 Profile。 [设置组件](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/settings/IntegrationsSettings.tsx#L1093) · [契约](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/packages/contracts/src/settings.ts#L465) · [合并项目覆盖](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/packages/shared/src/serverSettings.ts#L274) | 复用 P1 主进程访问配置，增加会话临时授权和即时生效的设置页。 |
| 工具栏与标签 | 工具栏根据实时状态切换刷新与停止，地址草稿在编辑期间独立。右栏关联线程的浏览器资源与活跃标签。 [工具栏](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/PreviewChromeRow.tsx#L56) · [右栏标签](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/RightPanelTabs.tsx#L1590) · [状态归属](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/previewStateStore.ts#L184) | 标签栏投影 P1 的 `onTabs`。原有 Browser 面板承载导航、工作台分屏和显示绑定。 |
| Profile 与会话 | 配置保存 Profile ID、名称与默认 Profile，Electron 以作用域和 Profile 选择 Chromium 分区。删 Profile 前清理数据。 [管理](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/settings/IntegrationsSettings.tsx#L1172) · [分区](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/desktop/src/preview/BrowserSession.ts#L683) | P1 的同一持久分区可跨会话共用。工作台切换 Profile 时以所选 Profile 打开新标签，保留旧标签的浏览历史。 |
| 控制与崩溃 | 接管改变所有权代次并等待前一动作收尾。工作台处理网页进程崩溃与恢复。 [控制](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/SessionControl.ts#L180) · [恢复决策](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/webviewCrashRecovery.ts#L20) | 用 P1 标签级控制和取消机制。刷新崩溃标签时以同一 Profile 替换失效的 WebContents，保留标签 ID 和重试地址。 |
| Agent 展示 | 线程跟随新揭示的标签，浮窗状态单独记录其来源、尺寸和位置。 [展示路由](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/agentOpenedPreviews.ts#L43) · [浮窗状态](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/previewMiniPlayerStore.ts#L51) | Agent 首次成功导航后发布标签事件，当前会话可以按偏好显示工作台。P3 负责小窗显示方式及独立偏好。 |

## 使用

- **设置 → 浏览器**。全局默认、项目覆盖与当前会话覆盖即时生效。项目和会话可设为继承。全局与项目值连同浏览偏好保存在 `browser-access.json`。会话临时开启随 Agent 连接结束到期，明确关闭在同一后端实例内随该会话保留，包括重新运行该会话。恢复继承可重新应用项目或全局值。
- **Profile**。持久 Profile 的登录状态由 Chromium 保存。命名临时 Profile 在应用退出后消失。工具栏的「临时浏览」为新标签创建独立内存分区。关闭所有使用某 Profile 的标签后，可确认清除数据或删除。清除保留 Profile 条目，删除同时移除条目。内置默认 Profile 提供始终可用的回退。
- **浏览行为**。「会话网页链接」选择系统浏览器或工作台。「Agent 打开网页时自动展示」默认关闭。开启时，当前会话中首次导航的 Agent 标签可以展示工作台。隐藏后的活动浏览继续使用原分区、标签和页面。
- **浏览器工作台**。标签可用鼠标或左右方向键切换，支持 Home、End 和 Delete。导航、刷新、停止和系统浏览器操作都针对当前标签。工具栏可以临时授权、接管或交还当前标签。选择其他 Profile 会以该 Profile 打开当前地址的新标签。窄窗横向滚动，保留新建按钮。

## 生命周期与共享契约

旧 Pi 退出或重启时，RPC launch adapter 使旧 Bridge 凭据、已发放预检和进行中的操作失效。新连接在返回凭据前重新计算授权。撤权同时使当前连接的预检失效，后续重新授权需要新的操作。项目与全局设置只在保存成功后同步运行态。

Registry 在同一 Runtime 的 Pi 代次变更时，私有网关将原记录重绑到新 scope。标签、Profile 与人工控制归属沿用该 Runtime。旧 renderer scope 被退休，旧 Agent 凭据独立失效。新 scope 的焦点确认触发原生视图重测和绑定失败后的重试。手动关闭并重新恢复整个 Runtime 会创建新的标签集合。

- P1 的 `onTabs`、`onAgentState`、`capture`、`recordingFrame` 仍是共享入口。Tab 投影新增可空 `favicon`，仅携带有界图片数据。Agent 工具投影省略该字段，访问权限与页面控制保持标签级验证。
- `onOpen({scope,tabId})` 表示普通会话中 Agent 首次成功导航该标签。它是展示意图，调用方用完整 scope 核对归属。 `preferences()` 返回 `linkTarget` 与 `autoShowAgent`。这两项都在 P2 有实际消费者。小窗位置、尺寸、关闭后展示等配置由 P3 随消费者引入。
- `onFocus({scope})` 只确认显示绑定已提交。`onProfiles` 提供 Profile 元数据和使用状态。使用其分区的会话仍保有自己的标签、历史和控制状态。

主要实现见 [设置页](../public/browser-settings.js)、[工作台标签](../public/browser-tabs-toolbar.js)、[主进程 host](../electron/browser-runtime-host.cjs)、[私有启动适配](../server/runtime-browser-launch.js) 和 [验收材料](browser-settings-p2-acceptance.md)。
