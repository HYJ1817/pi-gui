# Browser P3：T3 Code 固定源码研究

研究日期：2026-12-04。角色：只读研究子代理。未修改产品代码，未创建子代理，未运行任何 npm 测试或真实浏览器自动化。

## 1. 结论与证据范围

**建议：P3 复用 Pi-GUI 现有 Registry owner → Runtime Browser Host → Tab → 同一个 WebContentsView。新增的是浏览活动的明确状态投影、受生命周期约束的帧订阅和浮窗显示；不能为了浮窗再开第二个浏览器页面。** T3 值得借鉴的核心是身份、状态流与像素流分开，旧代次拒绝，帧有界丢旧，以及浮窗和右栏引用同一 Tab。其远端多宿主、WebSocket 鉴权、Playwright 和 Electron guest 重接机制是部署适配层，Pi-GUI 不需要照搬。

本报告用以下标签区分证据：

- **事实**：当前固定 SHA 的具体代码可直接支持。源码事实不等同于运行验收。
- **推论**：由多个事实得出的架构解释，说明适用范围。
- **建议**：给 Pi-GUI P3 的设计候选；不表示主协调者已采纳或已有实现。
- **未确认**：本轮阅读无法建立完整调用链，不据此声称不存在能力或确认缺陷。

固定 T3 revision：`58c7ed114815d56d1ffdb91780d725051cc343e1`。主要缓存为 `C:\Users\21022\AppData\Local\Temp\pi-gui-t3-browser-81fcab2e10bc480bb08e0a026a0c5b31`，实际 `git rev-parse HEAD` 与该 SHA 一致，研究起点 `git status --short` 为空；这是 sparse checkout。缺失的 4 个源码文件从该 SHA 的公开 raw URL 定向读取，保存在本报告目录，Git blob hash 与本地 commit tree 全部匹配。没有使用用户 Chrome，也没有全盘扫描。

Pi-GUI 阅读位置：`C:\Users\21022\.codex\worktrees\browser-runtime-p1\pi-GUI`，实际 HEAD `797d62f0`。先读 AGENTS、REVIEW、`docs/browser-runtime-p1.md`、`docs/browser-runtime-p1-reference.md`，经文档导航核对 UI 规范。P3/P2 协调工作树可能已有后续代码，本文对 Pi-GUI 的源码定位严格限于这个 P1 HEAD；实施前须对照集成工作树复核。固定 SHA 研究不做远端 main 基线推进，也未刷新 Release/CI。

## 2. 浏览活动不是一个混合事件流

### 2.1 Tab 状态和 UI reveal

**事实**：`PreviewSessionSnapshot` 包含 `threadId/tabId`、导航状态、viewport、profile、runtime、headless、automationOwner、reveal/revealRequest 和更新时间。[T01]

**事实**：`PreviewEvent` 只有 `opened/navigated/resized/failed/closed` 五类。它们携带 `threadId/tabId/createdAt/serverEpoch/revision`；`PreviewListResult` 共享进程 epoch 和单调 revision。[T02] Manager 自己拥有内存状态和新进程 UUID；打开 Tab 时先建立 snapshot、执行 `beforePublish`，再发布 opened，避免订阅者看到一个还没有 Tab 所有权关联的事件。[T03][T04]

**推论**：这些事件是“页面资源的状态”，适合投影 Tab、浮窗源和导航提示；不能把一次 `navigated` 当成一次工具执行开始/结束，也不能用 URL 变化推断 Agent 正在操作。

**事实**：preview handler 从可信 MCP thread capability 获取 caller，再经 broker 发请求。部分操作完成后有一次有界 status 查询，用于返回 website `toolIcon`；这个展示字段不是持续活动事件或帧流。[T42]

### 2.2 Agent turn 活跃状态与浏览动作

**事实**：`PreviewAgentActivity` 是按 thread 的独立服务，`begin(threadId)` 给每个 turn 一个 symbol token，返回最多生效一次的结束 effect；同一 thread 的重叠 turns 直到最后一个结束才 active=false。接口注释明确包括模型思考期，不包括跨出 turn 生命周期的后台命令。[T05]

**事实**：ServerBrowser 订阅该服务的 changes 并向 desktop channel 转发 turn 状态。桌面 host 的 focus idle 逻辑若看到 `agentUsed && agentTurns.has(threadId)` 就保持 focus emulation，避免两次工具间思考导致网页失去活跃渲染资格。[T06][T07]

**未确认**：本轮已读的 Orchestrator、ProviderTurnStartService、ProviderTurnControlService，以及本地 sparse 源码未建立生产 `PreviewAgentActivity.begin` 调用点。可以确认该服务和下游消费机制存在，不能声称完整 turn 接线已在生产链路中证明；这也不是全仓不存在调用者的证明。P3 不应依赖这个未闭合的参考链路来保证自己的活动状态。

**建议**：Pi-GUI 区分 `turnActive`（可选、来自自身真实生命周期）与 `activity`（主进程接受并运行具体浏览器动作），不从普通 tool 文案或网络请求猜测活动。P1 的 per-Tab `activity` 和 Agent `busy` 是可复用的起点，结束状态需要动作身份防串。

## 3. thread、Agent session 与浏览器实例的关联

**事实**：T3 broker 的 assignment key 为 `environmentId + NUL + providerSessionId + NUL + threadId`。注释解释 Codex/OpenCode 可跨 thread 共用 session，因此不能只拿 providerSessionId 作浏览器 owner。[T08]

**事实**：broker 为每次请求保存目标连接、requestId 和 requestSequence；投递给 host 的请求携带 threadId、tabId、tabIdExplicit、组合 agentSessionId、operation 和 timeout。响应必须匹配 pending request 的 clientId 和 connectionId；旧连接的响应不被接受。更新“当前 Tab”还要匹配原 queue/connection，并拒绝比当前 tabSequence 更旧的请求结果；超时不重放可能已生效的动作。[T09][T10][T11]

**事实**：Manager 的 session 由 threadId + Tab ID 索引。server Tab ID 额外含 serverEpoch，避免客户端保存的 surface 在服务器重启后绑定到另一页。[T04] 桌面 renderer 的 runtime Tab ID 又组合 environmentId、threadId、serverEpoch、tabId。[T12]

**事实**：客户端拒绝不同已知 epoch 的事件和落后的 revision。完整 list 是权威重建入口；新 epoch 清掉旧 desktop overlay，并用 suppressedTabIds 防止本客户端刚关闭的 Tab 被旧列表复活。启动时同时订阅 list 和 events，若事件抢在初始 list 前面，重新拉取 list；第一份完整 list 之前不能根据缺失数据清理浮窗。[T13][T14][T15]

**推论**：这里至少有四种不同身份：用户 thread、provider session、浏览器 Tab、流/连接代次；Profile 是站点数据身份，不能替代 Tab 或 Runtime 身份。Pi-GUI Registry scope 已比简单 threadId 更精确，应直接复用。P3 的前台选择只能决定哪个 surface 显示，不能成为浏览器操作 owner。

## 4. 实时帧、CDP ack 与窗口流控

### 4.1 页面 → CDP viewer

**事实**：每个 T3 viewer 通过同一 page 建立 CDP session，启动 JPEG screencast（默认流端 quality=70），不是循环截图冒充视频。viewer 有自己的 output queue，容量 64、dropping 策略；队列拒收或清理的 frame 仍执行其 CDP ack。control 和 viewport 等关键状态拥堵时压缩到最新值，避免只剩过期几何和控制权。[T16][T18]

**事实**：CDP 帧的 ack 带 Chromium `sessionId`，通过 33ms 间隔节流，约束采样速率在约 30fps；这是目标节奏，不是实测保证。screencast 参数串行更新。滚动 300ms 内累计至少 4 帧进入 motion，尺寸减半、quality 上限 50；滚动停止约 200ms 恢复，必要时补一张 still。新 viewer 遇到静态网页也补 still，避免空白等待重绘；still 捕获最多等待 2 秒。[T17]

**事实**：独立 screenshot 通过 capture lock 协调暂停/恢复 viewer screencast 和 recording；暂停/恢复有超时，不让失去回应的 screencast 永久锁住截图。[T48] 这说明实时显示、工具截图、录制虽共用同页，也有不同生命周期。

### 4.2 CDP viewer → 传输 → 客户端

**事实**：服务端不让图片无限排队：慢链路一般一个 frame 在途，额外只保留最新 pending frame；被新 pending 替换的旧 frame 仍 ack Chromium。socket 写队列加本次写入超过 8MiB 即销毁慢 viewer。JPEG 不启用 WebSocket deflate，避免压缩器另藏一条不可见积压队列。[T19][T46]

**事实**：服务端给空闲链路先发零长度 binary probe，再发 frame，同一次 write，依靠客户端对每个 binary 的 FIFO ack 分别估算基础 RTT 与图片传输耗时。快速链路最多 6 张图片在途；约 2 秒未 ack 降回慢模式，连续两次相反测量才切换。快链路发出图片后即可 ack Chromium；慢链路等待对应 viewer ack。这里没有 frame ID 的 ack 匹配，靠 WebSocket 有序消息及每条 binary 都 ack 的契约。[T19][T20]

**事实**：客户端收到 ArrayBuffer 后立即发送 `{type:'ack'}`，然后才将非空帧交给 onFrame；probe 也 ack，但不画。因此 viewer ack 表示消息接收，**不是 decode/paint 完成**。[T21]

**事实**：画图层一次只 `createImageBitmap` 解一张，忙时仅保留最新 waiting frame；绘制后 `bitmap.close()`，停止后丢弃等待帧，迟到解码结果也关闭而不绘制。[T23]

**推论**：两端均“丢旧保新”，各自控制不同瓶颈：CDP ack 控制 Chromium 产出；传输 ack/窗口限制链路；单解码器限制 renderer 内存与 CPU。不能只复制一个 `setInterval(capture)` 就声称获得相同的实时或流控行为。

### 4.3 连接与资源生命周期

**事实**：流入口区分 read 与 operate scope；`interactive=false` 把 viewer 降为被动观看。凭据失效会结束整个流。[T18][T43] 客户端对旧 socket 事件做引用相等校验；Tab gone(4404)、host setup(4503)、认证拒绝分别终止或刷新资格，普通断线按 500ms 指数退避，上限 10秒。[T22]

**事实**：ServerBrowserSurface 只在 visible、有访问资格、cap 和 canvas 时打开流。环境、thread、Tab、cap 或可见性变化均会清理 painter、timer、client、control 和输入缓存；服务端 scoped finalizer 停 screencast、detach 此 viewer 的 CDP session，release viewer control 和按键。[T16][T30]

**建议**：Pi-GUI 复用它现有 Agent debugger 所有者；新增帧功能不能第二次 attach/detach 同一个 Electron debugger，或在浮窗关闭时把 Agent 使用的 debugger 一并断开。应由公共 Tab/CDP owner 协调采样与工具截图。

## 5. ThreadPreviewMiniPlayer 的完整生命周期

| 场景 | 固定源码事实 | P3 含义 |
| --- | --- | --- |
| 自动出现 | 监听首次完整 list 后的新 server Tab / 新 revealRequest；reveal=true 且偏好允许，或 force=true 才处理。首次 list 是 baseline，刷新不重开用户关掉的浮窗。[T25] | 活动状态变化不应每次都重开用户已关闭的浮窗。 |
| 当前面板已有 Tab | force 才 reveal 已有 panel；无 surface 时打开 float。[T25] | 避免同一来源同时抢占多个 UI 展示位置。 |
| 所有 thread | 应用级 follower 追踪包括后台 thread 的 previews；实际 ChatView 只显示 active scoped thread 对应浮窗。[T45][T37] | 切会话清显示/订阅，不销毁后台 Tab。 |
| source | store 按 scopedThreadKey 存 browser tabId 或 device source、位置、宽度；move/resize 带 sourceKey，来源切换后的旧拖动不再生效。[T24] | 异步帧和拖拽都应防 A→B→A 串源。 |
| 页面来源 | 按既有 snapshot 选择同一 Tab：远端/headless 用 ServerBrowserSurface，桌面原生用 BrowserSurfaceSlot。[T27][T28][T47] | 浮窗应借用既有 Tab，不导航复制 URL。 |
| 原生承载 | webview 在 ElectronBrowserHost 固定顺序长期挂载，显示 slot 只租用几何；避免移动 DOM guest 导致销毁。[T38][T39] | Pi-GUI 继续用它的 WebContentsView/单一 bounds owner。 |
| 展开 | `openInPanel()` 先 close float store，再 `openBrowser(threadRef,tabId)`。[T28] | 展开引用相同 tabId，不重建页面或变换 Profile。 |
| 关闭浮窗 | 只删除浮窗 store，不调用 Tab close。[T29] | 关闭预览与关闭标签页是不同动作。 |
| 关闭侧栏 | 开启自动浮窗时将现有非 Idle Browser source 转为 float；已有 panel 再次显示同一 source 则 dock 并关 float。[T26] | 不需要对页面做额外导航。 |
| Tab 已关闭 | 首份完整 list 后 reconcile；不存在该 Tab 才关闭 float。[T25] | loading/断线不能伪装成 closed。 |
| permission/visibility | ChatView 要可见且具备 preview operate 才显示 browser float。[T36] | Pi-GUI 应用自身可信 renderer 与权限语义，不直接照搬 T3 scope 名称。 |
| 独立 PiP | T3 另有模块级 stream owner，跨 React panel unmount 存活；独立 PiP 采用 passive viewer。[T40][T41] | 独立原生小窗是额外产品范围，不能与普通聊天内 float 混为一个 owner。 |

**建议**：P3 最小范围可只做聊天内浮窗、展开/关闭、状态、同页实时帧；拖拽位置由会话 owner 存在内存即可。独立 OS PiP、设备来源混用、跨环境播放和视频导出不由这个参考自动引入。

## 6. 接管与展开互不替代

**事实**：T3 `SessionControl.take` 立即变更 owner 和 generation，从而阻断排队的旧动作，然后等待当前队列排空；动作入队和执行时都验证 epoch/owner。接管使页面 refs 失效。`release` 立即改回无人控制，再排队等待 handoff 工作和输入清理；disconnect 释放此 viewer 的控制。其他 viewer 已控制时拒绝接管。[T31][T32][T33]

**事实**：流中 take/release 请求调用上述服务并广播 controller（agent/you/another-viewer/unclaimed）、generation 和 dialog。浮窗的 ServerBrowserSurface 内有明确按钮，another-viewer 时按钮 disabled；普通点击必须先拥有控制。展开调用 panel store，不调用 take。[T34][T35][T28]

**推论**：P3 的“展开”应只改变显示；“接管”必须走 Pi-GUI 已有 `control(scope,tabId,'user')` 的真实 fence，并在主进程确认前呈现处理中。不能用点击浮窗、聚焦 canvas 或更大尺寸暗中获得 Agent 资格。

**建议**：Pi-GUI 保持现有 `user/idle/agent` 语义。用户接管后是否继续本地可视帧，可按可信 UI 设计决定；这不应让 Agent 获得任何额外页面信息。P1 在 user control 下隐藏 Agent 页面信息的约束继续有效。观看能力和自动化操作权限分开核验。

## 7. Pi-GUI P1 可直接复用的源码边界

以下是 P1 HEAD `797d62f0` 的实际定位，不借用 T3 名称替换现有抽象：

| 既有能力 | P1 源码定位 | P3 应接在哪里 |
| --- | --- | --- |
| Registry 全 owner scope | `electron/browser-runtime-host.cjs:9-20`：backendInstance/runtimeId/runtimeGeneration/projectId/workspaceId/workspaceEpoch/conversationId；sessionId 为可选信息 | 所有活动、frame subscription、UI state 都带相同 scope key；不要降为 sessionId 单键。 |
| 主进程 Tab 状态推送 | `electron/browser-runtime-host.cjs:122-141`：发 `{scope,state}` 的 state、tabs、agent-state | 复用 onTabs/onAgentState，不旁路广播。 |
| Tab 真实来源 | `electron/browser-runtime-tabs.cjs:25-42`：随机 Tab、Profile、control、activity、busy、documentGeneration | Float 用 tabId 查现有 Tab，activity 名来自现有受控动作枚举。 |
| 控制与失效 | `electron/browser-runtime-tabs.cjs:70-81`：control 改变、revision++、abort、Agent invalidate | 复用接管/交还，不建第二套前端锁。 |
| 动作活动 token | `electron/browser-runtime-tabs.cjs:288-300`：动作对象与 finally 身份比对 | 保留身份式结束；如 P3 要对外 actionId，由此 owner 生成。 |
| 可信 preload | `electron/preload.cjs:162-195`：订阅、control、capture、recordingFrame | 在同一个受限 runtimeBrowser 门面增补具体方法，不暴露原始 CDP。 |
| 同页静态 capture | `electron/browser-runtime-host.cjs:254-261`：capturePage stayHidden/stayAwake；返回前核对 Tab 与文档代次；4MiB 上限 | 可作首帧/停流占位或受控降级。P1 尚无连续推帧 contract。 |
| 历史 recordingFrame | `electron/browser-runtime-host.cjs:250-252` 与 `electron/browser-agent.cjs:566-568` | 有界录制结果读取，不是 live source；勿轮询冒充实时。 |
| 原生显示归属 | `public/runtime-secondary.js:12-19,40-79`：完整 owner bridge，切焦点 detach/occlude，明确 close 才关页 | Float 展开复用 secondary-surface；单一几何与遮挡 owner 继续生效。 |
| UI 公共规范 | `docs/ui/design-system.md:80-95,163-165,209-220` | 使用既有 Token、按钮、焦点与 resize 约定；原生视图不能靠 CSS z-index 修复遮挡。 |

**事实限制**：P1 `capture` 返回 PNG base64，不含 streamId/frameSeq；onTabs/onAgentState 也不是 T3 那样的权威 epoch/revision 协议。P3 若需要跨请求乱序拒绝、持续推帧和明确终止原因，应把新增字段写入契约并有针对性验证，不能靠文档宣称已具备。

## 8. P3 建议事件与帧契约（设计候选）

### 8.1 状态事件：低频、可恢复、有来源

建议所有对外状态由 Electron 主进程生成，payload 不接受页面自报 owner。保留 P1 scope 的七字段身份，并有主进程分配的 scope revision。字段名可按仓库风格调整：

```ts
type BrowserP3State = {
  scope: RuntimeBrowserScope;       // 复用 Registry 完整 owner
  revision: number;                // 此 scope 单调递增；list/status 共用
  activeTabId: string | null;
  tabs: Array<{
    tabId: string;
    documentGeneration: number;
    controlRevision: number;
    control: 'idle' | 'agent' | 'user';
    loading: boolean;
    activity: null | {
      actionId: string;            // 主进程 token，不含任意参数
      name: BrowserActionName;    // 现有闭集枚举
      phase: 'running' | 'waiting-user';
    };
    availability: 'ready' | 'unavailable' | 'closing';
  }>;
};
```

- 先订阅再获取完整 status；按 scope 身份和 revision 拒绝旧状态。初始 loading、读取失败、空 tabs 分开，完整快照前不能关闭资源。
- 运行开始、完成、失败、取消、接管/撤权/销毁都由同一动作 token 收束。迟到 finally 仅能清自己的 activity，不能清新动作。
- 只有需要历史活动列表时再增 `activityStarted/activityFinished`。P3 若只需一个状态条，单份 current state 加 revision 已足够，避免新建历史日志系统。
- 可选 `turnActive` 要从 Pi-GUI 真实 turn 生命周期接线并保持 overlap 安全，不能从 busy=false 推断 turn 已结束。
- 日志与诊断只记结构和闭集 code；不记录原始网页 payload、输入文本、URL 查询、截图 bytes 或私有 capability。UI 若显示标题/URL，沿现有安全清理规则并保留 Agent 与用户的可见性边界。

### 8.2 帧订阅：同 Tab、同代次、有界

建议最小门面为 `subscribeFrames(scope,tabId,options)`、`onFrame`、`ackFrame`、`unsubscribeFrames`，主进程返回随机 subscriptionId；实际 IPC 命名由主协调者按既有实现确定。订阅默认只观看，不分配接管权限。

```ts
type BrowserP3Frame = {
  scope: RuntimeBrowserScope;
  tabId: string;
  subscriptionId: string;         // 重新订阅产生新值
  streamEpoch: string;            // 捕获源重启时变更
  frameSeq: number;               // 每 streamEpoch 单调递增
  documentGeneration: number;
  controlRevision: number;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  capturedAt: number;             // 用于延迟观测，不作身份
  bytes: ArrayBuffer;             // 优先二进制；实现受 IPC 能力约束
};

type BrowserP3FrameAck = {
  subscriptionId: string;
  streamEpoch: string;
  frameSeq: number;
};
```

- scope/Tab 与主进程捕获对象绑定；发送前和绘制前都核对。A→B→A 的新订阅不能接收旧 A 源返回的 capture/decode 结果。
- 起步采用 **1 个在途 + 1 个最新等待帧**；同时限制尺寸、编码字节和 renderer decode 数，不照搬远程 6-frame 自适应窗口。丢弃、替换、取消的 CDP 帧也必须释放 Chromium ack。
- 必须在 contract 明确 ack 含义。建议本地 IPC 的 viewer ack 表示“该帧已绘制或确定丢弃，接收端不再占有它”；和 T3 receipt ack 不同，选择目的是更直接限制 renderer。CDP `sessionId` 留在主进程，不能当公开 frameSeq。
- 迟到或重复 ack 不得放行错误 stream；断订阅后立即释放本 subscription 的等待帧、ack 责任、timer 和监听。帧不持久化，不进 chat history。
- 有界无 ack 超时可暂停/终止该订阅并发结构化状态；不能允许无期限在途，也不能把超时当 Tab closed。2秒可作为待实测的起始值，非既有产品承诺。
- 若采用 CDP screencast，采样由 Tab 的现有 debugger owner 管理。若先做 capturePage loop，必须单飞、防积压、严格界定 fps 和耗时，并称为抓帧预览；不能以旧 recordingFrame 或静态截图声称已验收实时帧。
- 第一帧和静态页需 fallback still；隐藏/折叠、切线程、展开到原生页面、Tab close、Runtime stop/restart、owner 改变、窗口销毁都要有明确清理。导航应清旧帧并更新文档代次；是否暂停重订阅取决于实现，但旧 decode 不可污染新文档。
- 状态与 frame 通道分开，帧拥堵不能挡接管和取消。不要把大 base64 字符串塞进 onAgentState。

### 8.3 浮窗 UI 状态：按 owner 保存，资源独立

建议 `byOwnerKey` 保存 `{tabId,sourceIdentity,visible,width,position,dismissedRevealId?}`。明确关闭 float 只结束该显示与帧订阅；展开 float 关闭流并把同一个 Tab 交给右栏；只有现有 close-tab 动作关闭页面。

对可见性、取控制权、权限撤销与 runtime stop 分别建状态，不把 unknown 当 idle。用户接管与交还用现有真实 control API；未确认成功前保留 pending 或错误，不先乐观显示“你正在控制”。

## 9. 应复用与不应照搬

| 复用机制 | 适合 Pi-GUI 的原因 |
| --- | --- |
| 一页多展示、Tab source 引用 | 保持页面进程、登录、滚动、DOM 和 Agent refs 的真实连续性。 |
| 完整 owner + 新代次 + 当前源 key | 防会话切换、重启和异步完成串线。 |
| list/event 共同 revision 与首次 baseline | 防旧快照复活和用户关闭后重开。 |
| 丢旧保新、释放被丢帧、单解码器 | 可验证地限制内存、延迟和后台成本。 |
| 显式控制权 + generation fence | 接管可取消旧动作，不靠 UI 禁用假装安全。 |
| float close、panel expand、Tab close 分别处理 | 不让显示变化破坏后台页面。 |

| 不应直接照搬 | 原因 |
| --- | --- |
| environment/provider session 的 NUL assignment key | Pi-GUI 已有 Registry 全 owner，替换反而丢 runtimeGeneration/workspaceEpoch 等资格。 |
| Playwright 多宿主 broker 与私有 relay | Pi-GUI 已有本地 Electron Runtime host，不需要新增远程服务层。 |
| WebSocket ticket 和自适应 6 帧 RTT probe | 本地 IPC 起点用固定小窗口即可；只有测量显示必要再扩。 |
| Electron `<webview>` DOM 重接和其 z-index 数值 | Pi-GUI 是 WebContentsView，几何/遮挡由 native owner 管理。 |
| T3 独立 PiP、移动设备混合 source、视频编码/导出 | 独立产品能力，不是聊天内浮窗的前提。 |
| T3 “下一次 session 生效”的权限设置 | Pi-GUI P1 具有热撤权；P3 必须延续其即时取消边界。 |
| T3 允许 agent 无控制读取部分页面的语义 | Pi-GUI P1 user control 时隐藏 Agent 页面信息，应坚持自身更严格边界。 |

## 10. 主协调者建议验收清单（本研究未执行）

1. A→B→A 且请求/帧两种完成顺序；旧订阅 frame、decode、ack 和 finally 都不能改变新 owner。
2. open/reveal 首次 baseline、主动关闭 float、旧 status/list 迟到、重连、新 Runtime generation；关闭后不得因普通 busy 或首份快照重开。
3. 同一 WebContents 的 URL、页面计数器、Profile、滚动、Tab ID 在 float→expand→float 连续；证据包括实际 Electron 路径，不能只测 DOM 文本。
4. 用户 take/release 与运行中 Agent 动作、导航、授权弹窗并发；旧控制 revision 被 fence；read-only float 不暗中获得输入资格。
5. 页面静止仍有首帧；连续滚动帧更新；刻意慢 decode、停止 ack、窗口隐藏时内存和队列有上界；控制事件不被图片堵塞。
6. float close 不关 Tab；close-tab、Runtime stop/restart、撤权、窗口销毁释放相应帧订阅；其他 Runtime/Tab 继续工作。
7. 工具 screenshot、P1 recording 和 P3 live stream 并发时不互相 detach debugger；故障后 Agent 不被留在不可用且无提示状态。
8. 深浅主题、100/125/150% 缩放、窄窗、拖拽中切源、pointercancel/lost capture、键盘焦点、原生遮挡与展开路径真实渲染取证。

以上是研究产生的验证建议，不是新测试实现、测试结果或验收通过声明。T3 的 flow-control tests 可作场景参考 [T44]，本轮没有执行它们。用户指定不跑全量 npm test，本文也未跑定向 npm 测试、真实网页、模型调用、打包或 CI。

## 11. 证据索引

以下链接全部固定到同一个 T3 commit；行号来自实际读取的固定文件。附带范围用于定位相关逻辑，不能视为运行结果。

- [T01] Tab snapshot — [`packages/contracts/src/preview.ts:174-192`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/packages/contracts/src/preview.ts#L174-L192)
- [T02] List and event revision contract — [`packages/contracts/src/preview.ts:263-326`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/packages/contracts/src/preview.ts#L263-L326)
- [T03] Process epoch and state owner — [`apps/server/src/preview/Manager.ts:129-142`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/Manager.ts#L129-L142)
- [T04] Tab open and beforePublish ordering — [`apps/server/src/preview/Manager.ts:191-237`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/Manager.ts#L191-L237)
- [T05] Thread active-turn service — [`apps/server/src/preview/PreviewAgentActivity.ts:8-60`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/PreviewAgentActivity.ts#L8-L60)
- [T06] Forward turn changes to desktop — [`apps/server/src/preview/ServerBrowser.ts:3949-3953`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowser.ts#L3949-L3953)
- [T07] Hold focus through model thinking — [`apps/desktop/src/preview/DesktopBrowserHost.ts:325-344`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/desktop/src/preview/DesktopBrowserHost.ts#L325-L344)
- [T08] Environment/session/thread ownership key — [`apps/server/src/mcp/PreviewAutomationBroker.ts:166-168`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/mcp/PreviewAutomationBroker.ts#L166-L168)
- [T09] Response identity validation — [`apps/server/src/mcp/PreviewAutomationBroker.ts:498-525`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/mcp/PreviewAutomationBroker.ts#L498-L525)
- [T10] Request delivery and no replay — [`apps/server/src/mcp/PreviewAutomationBroker.ts:630-684`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/mcp/PreviewAutomationBroker.ts#L630-L684)
- [T11] Late response cannot replace newer current tab — [`apps/server/src/mcp/PreviewAutomationBroker.ts:688-708`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/mcp/PreviewAutomationBroker.ts#L688-L708)
- [T12] Client runtime Tab identity — [`apps/web/src/browser/previewRuntimeTabId.ts:3-10`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/previewRuntimeTabId.ts#L3-L10)
- [T13] Event projection and revision rejection — [`apps/web/src/previewStateStore.ts:184-249`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/previewStateStore.ts#L184-L249)
- [T14] Authoritative list reconciliation — [`apps/web/src/previewStateStore.ts:307-371`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/previewStateStore.ts#L307-L371)
- [T15] Event/list startup race and epoch refresh — [`apps/web/src/components/preview/usePreviewSession.ts:29-92`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/usePreviewSession.ts#L29-L92)
- [T16] Viewer acquisition, bounded queue, cleanup — [`apps/server/src/preview/ServerBrowser.ts:3649-3769`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowser.ts#L3649-L3769)
- [T17] Screencast, paced CDP ack, first/settled still — [`apps/server/src/preview/ServerBrowser.ts:3772-3843`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowser.ts#L3772-L3843)
- [T18] Read/operate capability and target selection — [`apps/server/src/preview/ServerBrowserStream.ts:77-98`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowserStream.ts#L77-L98)
- [T19] Pending frame, viewer ack and socket bound — [`apps/server/src/preview/ServerBrowserStream.ts:132-225`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowserStream.ts#L132-L225)
- [T20] Adaptive in-flight window — [`apps/server/src/preview/PreviewFrameWindow.ts:1-59`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/PreviewFrameWindow.ts#L1-L59)
- [T21] Receipt ack before paint callback — [`packages/client-runtime/src/preview/serverBrowserStream.ts:280-299`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/packages/client-runtime/src/preview/serverBrowserStream.ts#L280-L299)
- [T22] Socket identity, retries, terminal close states — [`packages/client-runtime/src/preview/serverBrowserStream.ts:418-466`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/packages/client-runtime/src/preview/serverBrowserStream.ts#L418-L466)
- [T23] Single decoder and latest waiting image — [`packages/client-runtime/src/preview/serverBrowserStream.ts:475-518`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/packages/client-runtime/src/preview/serverBrowserStream.ts#L475-L518)
- [T24] Thread float source, stale gesture guard — [`apps/web/src/previewMiniPlayerStore.ts:15-150`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/previewMiniPlayerStore.ts#L15-L150)
- [T25] Fresh reveal and initial baseline — [`apps/web/src/components/preview/agentOpenedPreviews.ts:43-124`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/agentOpenedPreviews.ts#L43-L124)
- [T26] Dock and float panel source — [`apps/web/src/components/preview/agentOpenedPreviews.ts:222-273`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/agentOpenedPreviews.ts#L222-L273)
- [T27] Resolve existing Tab source — [`apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx:132-165`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx#L132-L165)
- [T28] Expand, PiP, stream/native source — [`apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx:223-370`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx#L223-L370)
- [T29] Close floating presentation only — [`apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx:474-483`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx#L474-L483)
- [T30] Stream lifetime follows visibility and target — [`apps/web/src/browser/ServerBrowserSurface.tsx:389-514`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/ServerBrowserSurface.tsx#L389-L514)
- [T31] Generation fence and agent ownership — [`apps/server/src/preview/SessionControl.ts:84-139`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/SessionControl.ts#L84-L139)
- [T32] Take, drain, release and disconnect — [`apps/server/src/preview/SessionControl.ts:180-213`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/SessionControl.ts#L180-L213)
- [T33] Handoff invalidates page refs — [`apps/server/src/preview/ServerBrowser.ts:1373-1385`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowser.ts#L1373-L1385)
- [T34] Take/release broadcast path — [`apps/server/src/preview/ServerBrowser.ts:3851-3864`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowser.ts#L3851-L3864)
- [T35] Take/release UI — [`apps/web/src/browser/ServerBrowserSurface.tsx:800-814`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/ServerBrowserSurface.tsx#L800-L814)
- [T36] Float permission and visibility gate — [`apps/web/src/components/ChatView.tsx:2240-2251`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/ChatView.tsx#L2240-L2251)
- [T37] Active scoped thread and source component key — [`apps/web/src/components/ChatView.tsx:4305-4313`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/ChatView.tsx#L4305-L4313)
- [T38] Stable hosting independent of display order — [`apps/web/src/browser/ElectronBrowserHost.tsx:36-63`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/ElectronBrowserHost.tsx#L36-L63)
- [T39] Same guest presentation lease — [`apps/web/src/browser/BrowserSurfaceSlot.tsx:39-97`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/BrowserSurfaceSlot.tsx#L39-L97)
- [T40] Separate PiP lifetime owner — [`apps/web/src/browser/serverPictureInPicture.ts:26-40`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/serverPictureInPicture.ts#L26-L40)
- [T41] Passive PiP viewer — [`apps/web/src/browser/serverPictureInPicture.ts:109-135`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/serverPictureInPicture.ts#L109-L135)
- [T42] Trusted caller and presentation website icon — [`apps/server/src/mcp/toolkits/preview/handlers.ts:53-97`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/mcp/toolkits/preview/handlers.ts#L53-L97)
- [T43] Credential invalidation tears stream down — [`apps/server/src/preview/ServerBrowserStream.ts:230-251`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowserStream.ts#L230-L251)
- [T44] Flow-control test scenarios, not executed — [`apps/server/src/preview/PreviewFrameWindow.test.ts:81-162`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/PreviewFrameWindow.test.ts#L81-L162)
- [T45] App lifetime followers include background threads — [`apps/web/src/components/preview/agentOpenedPreviews.ts:294-308`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/components/preview/agentOpenedPreviews.ts#L294-L308)
- [T46] Disable deflate to bound actual socket buffer — [`apps/server/src/preview/ServerBrowserStream.ts:110-113`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowserStream.ts#L110-L113)
- [T47] Native desktop vs streamed server source — [`apps/web/src/browser/previewRuntime.ts:72-83`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/web/src/browser/previewRuntime.ts#L72-L83)
- [T48] Capture/screencast coordination — [`apps/server/src/preview/ServerBrowser.ts:2611-2640`](https://github.com/pingdotgg/t3code/blob/58c7ed114815d56d1ffdb91780d725051cc343e1/apps/server/src/preview/ServerBrowser.ts#L2611-L2640)

## 12. 公共补取文件的内容身份

- `packages/client-runtime/src/preview/serverBrowserStream.ts`：17,728 bytes，Git blob `44eb520cfe7df03e15da304f34536946a6a2213a`，与固定 tree 匹配。
- `apps/server/src/orchestration-v2/Orchestrator.ts`：725,192 bytes，Git blob `4ea37d7c8614aaba6ae209db3b54cf554e347391`，与固定 tree 匹配。
- `apps/server/src/orchestration-v2/ProviderTurnStartService.ts`：127,661 bytes，Git blob `1abaaf9ed06854350da5e91f94895334ac7a82db`，与固定 tree 匹配。
- `apps/server/src/orchestration-v2/ProviderTurnControlService.ts`：21,641 bytes，Git blob `088b4d386d1772a91dad54a55ca9a32ad47d57e5`，与固定 tree 匹配。

## 13. 最终修复采用的源码对照

本轮仍固定 `58c7ed114815d56d1ffdb91780d725051cc343e1`，不将 T3 的远程服务或状态库引入 Pi-GUI。

| 位置 | 本轮适配 |
| --- | --- |
| `apps/web/src/components/preview/agentOpenedPreviews.ts:43-62、87-124` | 使用确切 `session.tabId` 定位；首次快照只建立基线，不能重开已关闭展示。Pi-GUI 消费 P2 已有 `onOpen({scope,tabId})`。 |
| `apps/web/src/rightPanelStore.ts:536-542、561-608、839-875、1225-1231` | 区分自动展示和用户动作的代次，拒绝用户动作之前的迟到 reveal。Pi-GUI 在既有 Runtime Secondary 内保存展示意图代次；不复制浏览器状态。 |
| `apps/web/src/previewStateStore.ts:184-249、307-371` | revision 与权威快照协调；Pi-GUI 继续使用 P3 已有 Tab/preview revision 和 Registry owner。 |
| `apps/web/src/previewMiniPlayerStore.ts:15-150` | source 含准确 Tab，按 thread 隔离；关闭只删除展示，尺寸保留且旧 source 操作不能改新 source。Pi-GUI 沿用会话级投影，三档显示尺寸不改变网页 viewport。 |
| `apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx:132-165、241-244、474-483` | 复用现有源、展开准确 Tab、关闭只释放展示；Pi-GUI 仍由原工作台持有原生页面。 |

五项 `livePreview*` 偏好是结合 Pi-GUI 既有设置页、原子存储与小窗交互所做的本地适配，不声称固定 T3 版本具有五个同名设置。持久偏好与当前 source/收起意图区分；工作台 `autoShowAgent` 保持独立。现有 T3 Mini Player 的 source、宽度及关闭状态机制是设计参考，运行证明来自 Pi-GUI 自身测试。
