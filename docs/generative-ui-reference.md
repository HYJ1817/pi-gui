# Generative UI 源码参考与设计取舍

本文汇总 Pi Roam HTML widgets 与 T3 Code HTML Render 的固定版本研究，说明本次
Generative UI 的参考依据、能力差异及桌面端取舍。它是实现参考，不是验收记录。
上游行为来自源码和文档静态核对；未执行上游测试、浏览器或模型。

完整工具指南只维护在 [widget.js 的 DOCUMENTATION](../extensions/pi-gui-html/widget.js)，
模型通过 `html_widget({action:"help"})` 按需取得。本文不复制完整参数表和教程。

## 1. 来源与固定快照

| 项目 | Pi Roam | T3 Code |
| --- | --- | --- |
| 官方仓库 | https://github.com/earendil-works/pi | https://github.com/pingdotgg/t3code |
| 默认分支 | main | main |
| 完整 SHA | `fae3cd3f980d74370c01f2e8569d2dd4bc48bad7` | `22589b5c3920f0b10d138189f71d10343361aee2` |
| 抓取时间（北京时间） | 完成于 2026-12-22 23:53:53 +08:00 | 开始于 2026-12-22 23:53:36 +08:00 |
| 获取范围 | 独立 TEMP，默认分支 shallow clone | 独立 TEMP，depth 1；稀疏检出 apps/packages/docs 和根文件 |
| 许可证 | [MIT，Earendil Inc.][P-license] | [MIT，T3 Tools Inc.][T-license] |

可复用源码绝对路径如下。TEMP 不是长期归档；长期引用以文末固定 SHA 链接为准。

```text
Pi: C:/Users/21022/AppData/Local/Temp/pi-roam-research-333bb0b47efe4fef9145492e4d3f0011/pi
T3: C:/Users/21022/AppData/Local/Temp/pi-gui-t3-generative-research-033a438165334cd3ba561d7c1b2e2109/t3code
```

完整研究分别位于各 clone 父目录的 `pi-roam-html-widgets-research.zh-CN.md` 与
`t3-generative-ui-source-research-zh.md`，本页从 Pi 的 42 条引用和 T3 的逐项源码定位中精选。
Pi 官方在线文档 https://docs.earendil.com/pi/latest/roam 已读取，抓取页面标注
2026-12-21 更新；latest 会变化，不能代替固定源码证据。

## 2. 能力对照

“本次设计”描述本地契约与实现落点，不表示各层已通过运行验收。

| 能力 | Pi Roam 固定快照 | T3 Code 固定快照 | 本次桌面端设计 |
| --- | --- | --- | --- |
| 模型入口 | widget namespace 下 make/write/edit/read/state/change_state/errors/frames/run 九工具；另由 workspace.open 展示 [P-tools] | html_preview 与 html_render；发布返回 attachment 引用 [T-tools] | 单一 html_widget 分 action；保留普通 html_render 的 local-only 可视化 |
| 身份与 HTML | things 管理稳定 widget；HTML version 递增且不可变；make 与 open 分离 [P-tools] [P-store] | 每次 publish 新 attachmentId，没有 logical artifactId/update 参数 [T-publish] | 稳定 widgetId + 不可变 snapshot id；数字版本用于展示 |
| HTML 并发修改 | write/edit 作用于提交时最新版本；没有 baseVersion CAS [P-store] | 没有 HTML Render 版本更新链 [T-tools] | write/edit/restore 必须当前快照 baseVersion；冲突先 read 再合并 |
| 持久业务状态 | 每 widget 一个跨 HTML 版本的 JSON 对象；Delta ops 原子提交、revision 递增 [P-store] | 普通 HTML Render 没有通用持久 state 桥 [T-bridge] | 独立 state revision CAS；顶层 patch 或整体 value；schema 分区 |
| 历史 HTML | 仍连接同一个当前 state；新版本不是 state checkpoint [P-guide] | 历史附件可看；不是同一 artifact 的 v1/v2 面板 [T-tools] [T-panel] | 历史只读；restore 发布新 HTML，不暗中回滚业务数据 |
| 交互提交 | pi.send 以登录 person 归属，送入所属 session 主会话 [P-send] [P-input] | 普通 HTML 无通用发送桥；MCP Apps 才有确认后 send [T-bridge] [T-app] | 窄 pi.send + 来源/当前文档校验；accepted/queued 仅表示接纳 |
| frame 与 run | frame 是短命身份；run 定向执行 iframe async body，超时结束等待 [P-frames] [P-frame] | 普通 HTML 无同类模型定向 run 工具 [T-tools] [T-bridge] | instanceId 定位活实例；等待可取消，已运行 JS 不承诺中止 |
| 错误反馈 | 最新版本有界 errors；后续模型请求带有界且标为不可信的摘要 [P-errors] | preview 有 console 结果；普通最终 iframe 没有同类模型错误流 [T-tools] [T-bridge] | 显式 errors 查询和固定错误码；页面文本不进诊断事实字段 |
| 沙箱与网络 | opaque origin，但 CSP 允许 HTTPS connect/CDN、eval/wasm [P-frame] | opaque origin；HTTP sandbox 没有封闭 connect-src，远程资源可加载 [T-csp] [T-tools] | 复用桌面隔离边界；页面无宿主对象/网络；资源由宿主受控准备 |
| 查看与放大 | workspace pane 中 widget；不是 CLI 聊天气泡协议 [P-boot] | HTML Render 内嵌 + 独立 Dialog；通用右面板与 MCP Apps 是其他链路 [T-frame] [T-dialog] [T-panel] | 复用本项目查看 owner 和 UI 规范；明确文档是否重建，不按外观推断状态连续性 |
| 发现机制 | 短 namespace 信息与完整 instructions 分层，长说明另查 [P-guide] [P-discovery] | HTML 工具描述直接包含主题/布局规则 [T-tools] | description + promptSnippet 常驻；本地 help 返回完整指南 |

## 3. Pi Roam 中必须保留语义的细节

**状态同步不是 CRDT，也不是原子计数器。** 服务器在一次 commit 的当前值上应用
整个 Delta batch，检查最终容量后增加 revision；无效路径或超限拒绝整批。不同 key
可以共存，同 key 按提交顺序覆盖。两个页面从相同旧值各算一次 x + 1，并不保证加二。
上游提示用稳定 id 的平铺 key，或预先建立共享容器，避免两个页面各自初始化容器后覆盖。
这也是桌面端采用显式 CAS、冲突后重新读取的理由。[P-store] [P-guide]

frame 内 optimistic overlay 在 ack 后仍可保留，直到收到包含该 revision 的 snapshot；
Promise resolve 不等于页面已经绘制新 snapshot。父页面另按 URL 保存 Flight，确保早到的
state push 不越过自己的 change 回执，旧 frame 的回包也不能释放新 frame 的状态。
本项目不复制 Chord，但需要覆盖 ack/push 两种顺序、换版本、换会话和迟到回包。[P-state] [P-flight]

**send 的身份、接纳与用户意图是三个问题。** Roam 校验 person、widget 在当前
session workspace 自身的归属（不是从祖先继承），并持续检查目标 agent 的 Send 权限；
忙时固定 followUp。持久 entry 外层是 harness:"drawn"、author、drawn 数据，
Stop 后保留排队；它不是裸 JSON 的普通聊天消息。[P-send] [P-input]

Durable 按请求身份去重，但重新调用 pi.send 会产生新的请求，不能据此承诺业务
exactly-once。Roam 不强制可信用户手势，其提示还要求将值视为该人的话。桌面端采用
可见来源、用户提交和回执语义；指南要求显式动作，不能把该模型指引宣称为技术上已证明
的手势认证。send/state/run/error 内容始终是非可信用户数据。[P-send] [P-dedupe] [P-guide]

**权限名不能机械映射。** 上游 Source 控制 agent 读 HTML，Read 可 change_state/send，
Write 可 frames/run；这套 ticks 属于 Roam 多人平台。工具与持久服务注册在 Roam 插件内。
它们不是 Pi CLI 已有同名 RPC，也不是需要桌面端移植的 things/Chord/Durable 会话模型。
[P-tools] [P-boot]

**run 与错误都有生命周期。** run 先检查 frame 在册，再建立 ask、timeout 与 abort
listener，回包必须来自目标 frame；取消等待无法撤销已经运行的 JavaScript。错误只保留
最新 HTML 版本，模型下一次请求最多展示每 widget 五条、每条 300 字符，并标为数据；
错误上报本身不会启动一次模型运行。[P-frames] [P-frame] [P-errors]

**发现必须真的拿到长说明。** worker 的长 INSTRUCTIONS 包含 state/send/并发/隔离
要求，但 codemode 的 api header 遇到长说明会转而提示 describeNamespace。不能把
“已调用 api”当作“已读完整指南”。docs 另有 plugin id pi.html-widgets 与分节读取；
本次改为单工具本地 help，避免发现第二跳含糊或每轮常驻整篇 API。[P-guide] [P-discovery] [P-docs]

## 4. T3 中可复用、但不能拼接成同一能力的实现

HTML Render 的发布链是准备 source、写新附件、可选量高、登记引用、返回结果。
timeline 仅把 completed 动态工具的有效引用投影为独立 html-render 行，避免再重复
展示工具摘要。应借鉴稳定身份和成功后投影；发布成功、资产加载、文档运行仍须分开。
T3 的清理是 best effort，不是崩溃后绝无孤儿附件的证明。[T-publish] [T-timeline]

HtmlRenderFrame 固定第一次加载的 URL，防止续签导致页面重载；放大时另建
HtmlRenderDocument。Dialog 的 CSS zoom 会改变布局宽度并 reflow；不能写成
“同一 realm 状态无损放大”。保持 iframe parent、通过 top-layer 放大的实现实际位于
MCP Apps。若本项目选择保留活文档，参考后者的所有权方式，并单独验证焦点、关闭和卸载。
[T-frame] [T-dialog] [T-fullscreen]

通用 rightPanel kind 没有 html-render/artifact；普通文件 revision 预览与 PR 的
artifacts tab 也不是 HTML Render 版本链。右侧 widget/版本面板是本项目的产品组合，
不能写成复刻 T3 已有能力。[T-panel] [T-tools]

普通 HTML 的消息处理只有量高、阅读链接、图片、受限快捷键等；event.source 检查与
focus/activity gate 不构成发送授权。MCP Apps 的 send 会展示来源和完整文字，确认后
再检查 current document。借鉴这种动作范围与文档绑定，但不因此引入整套 MCP Apps
或把高度通知升级为会话控制。[T-bridge] [T-app]

此外，T3 最新快照仅 full-access 可以让服务器代读 path/本地图片；工具的 Readonly
标记不等于不写附件，也不授予任意本地读取权限。其最终 iframe 与 headless preview
是不同网络边界，不能把预览保护套用于最终页面。[T-permission] [T-tools] [T-csp]

## 5. 具体采纳与不采纳

| 决策 | 原因与保留条件 |
| --- | --- |
| 采纳稳定 widget + 不可变 snapshot + 独立 state | 区分代码、业务数据与活文档；避免按相同标题猜版本。HTML CAS token 使用 snapshot id，不能用数字展示版本替代 |
| 采纳 revision CAS、schema 隔离和历史只读 | 单人仍有多视图与 agent 并发；拒绝静默覆盖。schema 变化显式分区，不承诺自动迁移或历史数据回滚 |
| 采纳窄 bridge、有界结果及来源元数据 | 复用现有 session/hello/ownerMessage/post；普通工具 details 只存安全投影，发布类才返回 artifact 引用；避免第二套会话身份 |
| 采纳按需完整指南、错误码恢复建议 | 帮助模型先 list/read 复用已有 widget；冲突、无 frame、等待超时各有不同恢复动作，避免盲重试和重复卡 |
| 采纳受控 send 和接纳回执 | 表单与选择需要回到当前会话，但页面数据不能获得系统指令地位；accepted/queued 不等于模型已经回复 |
| 采纳成功引用投影、稳定活文档身份 | 参考 T3 completed-only 与固定 src；异步失效跟随 session/version/instance；加载与运行状态不能由工具自述代替 |
| 不搬完整多人协作平台、presence、Radius/sign-in | 当前目标是个人桌面；复用既有 Runtime/会话/存储 owner，避免为一项 UI 能力引入另一套账户与分布式状态系统 |
| 不照搬任意 HTTPS/CDN/eval 权限 | opaque origin 保护宿主同源对象，并不阻止数据外发；本项目按离线优先和受控资源契约实现 |
| 不把 Roam Read/Write 或脚本 send 等同桌面用户授权 | 展示、业务写入、发消息和执行代码具有不同后果；不能靠权限名、页面声称点击或提示词证明用户意图 |
| 不把 run timeout 当执行隔离，不扩成宿主自动化 | iframe async body 的等待可结束，JS 可能继续；不暴露 Electron preload、文件、终端或任意 Pi RPC |
| 不复制 T3 双 iframe 放大来承诺状态连续，也不复制其尺寸常量 | form/JS heap 连续性需要同一文档策略；外壳遵循本项目 [UI 规范](ui/design-system.md)，不引入第二套视觉语言 |
| 不改 Pi 会话 schema、fork 或 patch 上游 | Roam drawn entry 与 T3 attachment 是各自宿主契约；本地映射通过公开扩展和现有聊天 RPC 边界完成 |

## 6. 本地实现定位与研究边界

本地 receipt 与业务 state、HTML history 分开。按当前
[提交端点](../server/html-widget-http.js) 的契约，匹配 requestId、widgetId 与内容摘要的
native user-message echo 成为接纳依据：展示时过滤已确认项，后续提交时从 ledger 剪枝。
pending 或来自旧 host incarnation 且没有 echo 的记录显示为 unknown，保留数据，
重启后不自动重放，也不把它们误报为发送失败。此处是源码契约核对，不是重启专项验收。

- [index.js](../extensions/pi-gui-html/index.js)：复用扩展生命周期和私有 transport；
  html_render/html_preview 与 html_widget 共用身份及取消信号。
- [widget.js](../extensions/pi-gui-html/widget.js)：唯一 html_widget 注册、参数与结果投影、
  help 完整指南及固定错误码恢复建议；指南是 API 的维护入口。
- [html-widget-service.js](../server/html-widget-service.js)、
  [html-widget-store.js](../server/html-widget-store.js)：宿主动作与持久 state 的实现落点。
- [html-widget-controller.js](../public/html-widget-controller.js)、
  [html-widget-runtime.js](../public/html-widget-runtime.js)：当前文档、实例与 frame API 的实现落点。

本研究只证明对应 SHA 的源码描述与设计依据。真实渲染、正常 Electron 沙箱、交互发送、
多视图并发、重启恢复及独立审查结果由本次专门验收记录给出；本页不替代它们。
上游测试源码可用于设计回归场景，未执行的测试不计作通过。若移植上游实质源码，
须保留相应 MIT 版权与许可声明。

## 固定源码引用

[P-boot]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/server.ts#L58-L125
[P-tools]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/worker.ts#L156-L335
[P-store]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/store.ts#L154-L223
[P-state]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/state-bridge.ts#L80-L158
[P-flight]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/widget-frame.tsx#L145-L210
[P-send]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/sends.ts#L45-L133
[P-input]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/harness/contract.ts#L249-L309
[P-dedupe]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/packages/durable/src/harness/submissions.ts#L221-L237
[P-frames]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/frames.ts#L223-L281
[P-frame]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/frame.ts#L29-L183
[P-errors]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/worker.ts#L337-L401
[P-guide]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/html-widgets/worker.ts#L101-L151
[P-discovery]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/packages/codemode/src/discovery.ts#L518-L531
[P-docs]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/apps/roam/plugins/docs/docs-tools.ts#L13-L89
[P-license]: https://github.com/earendil-works/pi/blob/fae3cd3f980d74370c01f2e8569d2dd4bc48bad7/LICENSE#L1-L12
[T-tools]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/server/src/mcp/toolkits/html/tools.ts#L19-L112
[T-permission]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/server/src/mcp/toolkits/html/handlers.ts#L31-L55
[T-publish]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/server/src/htmlRender/HtmlRender.ts#L707-L765
[T-timeline]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/packages/client-runtime/src/work-log/threadFeed.ts#L3548-L3566
[T-frame]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/web/src/components/chat/HtmlRenderFrame.tsx#L59-L124
[T-dialog]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/web/src/components/chat/HtmlRenderDialog.tsx#L18-L114
[T-bridge]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/web/src/components/files/BrowserDocumentFrame.tsx#L464-L541
[T-csp]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/server/src/http.ts#L96-L100
[T-panel]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/web/src/rightPanelStore.ts#L22-L43
[T-app]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/web/src/components/chat/McpAppFrame.tsx#L353-L374
[T-fullscreen]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/apps/web/src/components/chat/McpAppFrame.tsx#L500-L526
[T-license]: https://github.com/pingdotgg/t3code/blob/22589b5c3920f0b10d138189f71d10343361aee2/LICENSE#L1-L21
