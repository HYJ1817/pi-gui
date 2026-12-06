# 会话内实时浏览预览（P3）

当正在执行的普通会话开始调用内置浏览器工具时，执行过程内显示一个浏览预览。它展示 Agent 实际操作的标签页，不额外打开网页。连续动作复用同一个小窗；切换目标标签页时更新画面来源。

小窗提供当前页面标题、网站、简短活动状态、展开、收起和接管。展开将目标 Tab 交给当前 Runtime 的既有浏览器工作台；接管通过 P1 的控制权接口确认，阻止该 Tab 的后续 Agent 动作。展开与接管分别是显示操作与控制操作。

## 状态和生命周期

- 会话运行事实来自唯一 `runtimeStore`；浏览活动和 Tab 状态来自 Electron 的 `onTabs`、`onAgentState`。
- 主进程的 `snapshot.preview` 提供随机 `activityId`、真实 `tabId`、闭集操作名、执行状态和单调活动 revision。不包含工具参数、输入文本或结果。
- 页面标题、加载和控制权变化独立于单次动作结束，仍更新对应 Tab 的投影。选中的工作台标签和 Agent 指定的标签可不同，帧源以 Agent 指定的页面为准。
- 会话切换、页面隐藏或收起小窗时停止帧订阅；Agent 工具、Tab、Profile 和后台任务继续执行。
- 整体运行结束后停止帧流，可以保留最后一帧。单个工具返回不表示整体浏览结束。
- 会话删除、Runtime 换代或销毁时释放订阅和解码资源。旧请求、旧帧、旧解码结果不能更新新的 owner。
- 历史视图不启动 Runtime、不打开页面，也不通过旧工具记录恢复帧流。
- 子代理不借用父会话画面。普通会话小窗只接受与当前 Registry owner 完整匹配的事件。

## 实时画面和资源边界

实时帧来自同一 WebContents 的 Chromium `Page.startScreencast`。P1 recording 与 P3 preview 共享一个 CDP 帧源；关闭预览不能停止仍在进行的录制或 Agent 浏览。生产预览不轮询 `capturePage()`，也不创建第二个 WebContents 或改写页面 viewport。

主进程给每个订阅最多保留一个在途帧与一个最新等待帧。renderer 只进行一次解码，另保留最新等待帧；被替换、取消或过期的帧释放确认责任和 Blob URL。画面用真实比例缩放，不把页面重新排成小窗尺寸。帧不进入聊天历史、诊断日志或持久化状态。

纯预览流使用 `640×400`、JPEG 质量 60、`everyNthFrame=3`，足以覆盖 340 px 小窗在 DPR 1.5 下的实际尺寸，同时避免按原始页面尺寸持续编码。仅录制时保留原 `960×640`、质量 65、`everyNthFrame=2`。若录制加入已经启动的预览流，当前共享源不重启，重叠录制沿用紧凑规格；若录制先启动，预览消费原录制规格。共享源存活期间固定规格，避免因消费者变化重启 screencast 或中断录制。

Chromium ACK 由唯一帧源负责。renderer ACK 带订阅身份和帧序号，表示该帧已被消费或确定丢弃；重复、过期和跨订阅 ACK 无效。5 秒没有 renderer ACK 时释放该订阅，发结构化错误，不关闭网页。导航造成文档换代时拒绝旧帧，再由仍活跃的小窗订阅新的文档来源。

协议 ACK 和 screencast 启停各有 5 秒期限。旧协议 ACK 失败只处理它发出时仍存在的订阅。renderer 的单帧解码期限为 1.5 秒，超期即释放图像并确认该帧，以便原订阅继续处理后续帧。正常收起保留最后一帧，文档换代则释放旧图像并取消旧解码。Windows 上停放在应用层下方的 Runtime WebContents 在 `dom-ready` 同步已有的后台渲染设置，使页面在慢子资源仍在加载时也能继续合成。此操作使用原页面及既有 viewport。

## 向后兼容的 preload 扩展

入口仍为 `window.piGuiDesktop.runtimeBrowser`。P1 的 `capture`、`recordingFrame`、Tab、Profile、权限及工作台接口保持兼容。

| 方法 | 作用 |
| --- | --- |
| `subscribePreview(scope, tabId)` | 订阅已存在的目标 Tab；成功返回随机 `subscriptionId`、`tabId` 和 scope |
| `onPreviewFrame(callback)` | 接收帧或结构化结束原因；返回监听释放函数 |
| `ackPreview(scope, subscriptionId, sequence)` | 确认准确订阅中的在途帧 |
| `unsubscribePreview(scope, subscriptionId)` | 释放该订阅；不关闭 Tab 或停止工具 |

帧形状：`{scope,tabId,subscriptionId,sequence,mimeType:'image/jpeg',data,width?,height?,timestamp}`。`data` 为 CDP 的 JPEG base64；时间戳用于性能观测，不作为身份。错误形状：`{scope,tabId,subscriptionId,code}`。

scope 使用 P1 的七字段 Registry 身份，`sessionId` 为可选信息。只有可信应用主 frame、准确应用 origin 和当前 focused Runtime 可以订阅；会话焦点变化、主 frame 导航、renderer 退出及 Runtime 回收立即释放旧订阅。原生页面不获得这些 IPC 能力。

## 模块归属和验证

| 所有者 | 文件 |
| --- | --- |
| 单一 screencast、ACK 与有界帧窗口 | `electron/browser-live-stream.cjs` |
| 已有 debugger、P1 recording 与 preview 协作 | `electron/browser-agent.cjs` |
| 可信订阅、focus 与 Runtime 生命周期 | `electron/browser-runtime-host.cjs`、`electron/preload.cjs` |
| 真实动作及目标 Tab 投影 | `electron/browser-runtime-tabs.cjs` |
| 小窗、解码及会话显示生命周期 | `public/browser-live-preview.js`、`public/browser-live-preview.css` |
| 会话挂载与既有工作台定位 | `public/runtime-conversation.js`、`public/runtime-secondary.js`、`public/app.js` |

离线回归入口为 `npm run test:browser-live-preview`，已纳入唯一 canonical 链。真实 Electron 专项为 `npm run test:browser-live-preview:electron`；它使用 TEMP 站点、生产帧链和正常 sandbox，不能代替真实 Pi/模型或安装验收。参考机制与未确认链路见 [T3 源码研究](browser-live-preview-p3-reference.md)，实施与基线见 [P3 计划](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/browser-live-preview-p3-plan.md)。具体实测数字、连续画面和性能证据随验收报告记录。

P2 继续负责设置、Profile/权限管理、标签栏和工作台。P3 不修改思考动画，不增加外部依赖，不改变 Agent 执行权限。回滚本阶段提交后关闭预览功能，Chromium Profile 数据按 P1 原路径保留。
