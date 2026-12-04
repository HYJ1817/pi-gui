# Browser Runtime P1

P2 的设置入口、工作台、权限恢复及共享 IPC 增量见 [浏览器 P2 设置与工作台](browser-settings-p2.md)。

适用于运行在 Pi-GUI 桌面版中的普通会话。使用已有浏览器入口显示当前标签页，或先在当前会话开启「Agent 控制」，再让 Agent 通过 `gui_browser_status` 查询状态和打开网页。右栏隐藏后，后台 Runtime 和标签页继续工作。独立设置页、标签栏和浮窗 UI 属于 P2/P3。

## 生命周期与权限

| 对象 | 所有者和结束条件 |
| --- | --- |
| 会话 | Registry 的项目、工作区、对话身份。前台焦点只决定原生页面显示位置 |
| Runtime | 独立的服务端分配身份和本次私有 Browser Bridge。关闭、重启、Stop 或撤权按各自范围处理。新的运行代次拒绝旧请求 |
| Profile | Chromium partition 的数据所有者。默认和命名的持久 Profile 保存普通 Chromium 站点数据。临时 Profile 的分区不写持久站点数据 |
| Tab | Runtime 内的随机 ID、WebContentsView、独立操作队列和接管状态。通过真实 owner 的能力验证后才能操作 |
| 文档 | 导航、接管、替换和快照更新会作废相关引用。动作握手带标签身份、文档代次、控制修订号和一次性凭据 |

权限默认关闭。主进程从全局默认、项目覆盖、会话临时覆盖计算权限。可信的 renderer 可以保存或清除覆盖。拒绝权限会同步冻结受影响标签页的 Agent 动作，并取消它们正在等待的操作。手动导航、切入页面焦点或使用工具栏的「接管此标签页」可取得当前标签页控制。带「你正在控制此标签页」的状态下，工具栏原有 Agent 控制按钮可交还控制。普通会话可以选择同一个 Profile 来共用登录状态，每个 Runtime 仍只持有自己的 Tab。原生子代理由普通会话 Registry 独立分配自己的 Runtime 能力，使用独立的 Incognito 分区。只有经正式 Pi CLI loader 来源证明的随包浏览器 Extension 才列入对应子代理工具策略。

Chromium 默认 TLS 验证、Sandbox、Context Isolation、Node Isolation 和 Web Security 继续生效。页面和应用 shell 使用不同 Session。浏览器 Session 拒绝 GUI 服务和浏览器控制面端口上的网页请求，覆盖主导航、重定向、子资源、跨域 iframe 和 WebSocket。关闭的网页权限由 Chromium 管理。应用配置只保存开关、Profile ID 与名称。Profile 存储清除需要相应 Profile 的标签页释放租约。

页面 JavaScript、上传和下载只在活动标签页通过 Electron 原生授权后执行。上传路径来自用户文件选择器，下载目标来自保存对话框。敏感输入如密码、验证码和信用卡 autocomplete 字段交给用户。软件可识别的原生表单提交与确认对话框走当次授权。任意站点的自定义事件可能触发外部动作，工具说明要求 Agent 依据用户任务授权判断。P1 没有跨任意站点推断业务语义的能力。

## Agent 工具

现有 `gui_browser_*` 命名保持兼容。Runtime 的工具接受可选 `tabId`。省略时由预检绑定当前 Tab。新的 Tab 通过 `create_tab` 建立，或者在当前 Runtime 没有标签页时由 `open` 直接创建。对已经打开的 Tab 使用 `open({url,tabId})` 或 `navigate({url,tabId})`。需要不同 Profile 时先创建 Tab。

| 工具后缀 | 输入和结果 |
| --- | --- |
| `status`、`list_tabs` | 当前标签、权限、可用性、加载和忙碌状态，启用时返回可选 Profile。用户接管时隐藏页面信息 |
| `create_tab` | `profileId?`、`activate?`，返回新标签 ID |
| `switch_tab`、`close_tab` | `tabId?` |
| `open`、`navigate`、`back`、`forward`、`reload` | `url` 或历史操作。状态返回标题、清理后的 URL 和加载情况 |
| `snapshot`、`screenshot` | 真正的 Chromium AX 数据、可见文本、文档引用和 iframe 标识，或者 PNG 图片 ToolResult |
| `console`、`network` | `limit?`，有界诊断，网络摘要省略 URL 查询参数 |
| `click`、`fill`、`press` | 兼容工具，输入为 `ref`、`ref/text` 或 `key` |
| `act` | `{tabId?,operation:{name,...}}`。schema 拒绝未知操作和参数 |

`act` 目前提供以下操作。

- `mouse`、`hover`、`scroll` 接受 AX `ref` 或完整 `x/y`。鼠标支持左、中、右键，以及单击、双击。滚动可指定 `dx/dy`。
- `drag` 接受起止坐标。跨域 iframe 优先从快照拿元素引用。无法安全确认坐标处目标时，改用引用或人工接管。
- `key` 接受具名按键或字母数字，可组合 `Alt`、`Control`、`Meta`、`Shift`。`select` 使用原生下拉框的 `ref` 和 `value`。
- `wait` 支持 `idle`、`visible`、`text` 和 `url` 条件。`dialog` 根据挂起的 JavaScript 对话框状态接受或关闭。
- `evaluate` 只在页面隔离 JS world 内执行。它返回有界 JSON 结果。`viewport`、`zoom`、`appearance` 调整目标页。
- `upload` 接受文件控件的 `ref`。 `download` 接受当前站点的 URL。路径均由 Electron 对话框提供。
- `recording` 支持 `start` 和 `stop`，采用有界的带时间戳 JPEG 帧，返回录制 ID、帧数及截断标记。P1 提供帧接口，视频导出和 UI 播放不在本阶段。

随包扩展通过 Pi 的 `before_agent_start` 钩子提示按状态、已有标签页、主动打开的次序使用内置工具。外部 `pi-browser-harness` 保持自己的 `browser_*` 命名。Classic 的兼容浏览器入口继续使用原有 localhost 资格，P1 的通用运行时适用于普通桌面会话与经过资格绑定的 Runtime 客户端。

## P2/P3 IPC 接口

P3 在这些 P1 接口之上追加连续帧订阅与会话小窗，见 [会话内实时浏览预览](browser-live-preview-p3.md)。下方记录 P1 阶段提供的接口，单次 `capture` 不作为 P3 连续画面传输方式。

入口为可信 preload 的 `window.piGuiDesktop.runtimeBrowser`，会话级接口携带 Registry 的 scope。IPC 由主窗口精确主 frame 和应用 origin 双重校验。

- P2 配置接口为 `access(scope)` 和 `setAccess(scope, level, enabled)`，其中 `level` 为 `global / project / session`，覆盖项可用 `null` 继承。全局和项目开关保存到 `browser-access.json`。
- `profile({action,id?,name?,temporary?})` 支持 `list / create / rename / selectDefault / clear / remove`。Profile 元数据在 `browser-profiles.json`，Chromium 管理实际网页数据。
- 标签栏使用 `status`、`onTabs`、`createTab`、`selectTab`、`closeTab` 和 `control(scope, tabId, 'user'|'idle')`。已有 `bounds` 与 `occluded` 继续负责单一显示绑定。
- P3 使用 `onTabs` 和 `onAgentState` 订阅，再用 `capture(scope,tabId)` 捕获同一 Tab 的 PNG。无需创建第二个页面。 `recordingFrame(scope,tabId,index)` 提供停止录制后的时间戳帧。P1 提供逐帧捕获接口，没有新增持续推送视频通道。

## 文件定位与回滚

| 职责 | 实现 |
| --- | --- |
| Runtime、Tab、右栏绑定 | [runtime browser host](../electron/browser-runtime-host.cjs)、[tab owner](../electron/browser-runtime-tabs.cjs)、[WebContentsView](../electron/browser-view.cjs)、[renderer bridge](../public/runtime-secondary.js) |
| 配置、网络边界、Profile | [访问配置](../electron/browser-access-store.cjs)、[Profile](../electron/browser-profiles.cjs)、[网络边界](../electron/browser-network-boundary.cjs) |
| Agent CDP、契约、私有 HTTP | [CDP](../electron/browser-agent.cjs)、[结构化动作](../electron/browser-agent-actions.cjs)、[契约](../lib/browser-runtime-contract.cjs)、[桥](../electron/browser-agent-bridge.cjs) |
| Pi 与子代理 | [启动路径](../server/runtime-browser-launch.js)、[子代理来源证明](../server/subagents/tool-policy.js)、[Pi 扩展](../extensions/pi-gui-browser/index.js) |
| 测试与参考 | [T3 源码映射](browser-runtime-p1-reference.md)、[验收记录](browser-runtime-p1-acceptance.md) |

暂停使用时关闭对应层级的 Agent 浏览器访问。回滚代码后，Chromium Profile 数据留在原路径。Profile 清理从可信设置入口单独发起。
