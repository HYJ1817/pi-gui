# P14-C Floating Composer

Composer 保留原有的 `composerBox`、`input` 和所有控制按钮 ID。它是 `.stage` 底部的单个浮动面板，与对话阅读列共用中央轴；阶段 D 改为消费既有 `--ds-composer-width`（760px），底部留 16px。20px 圆角、表面与阴影使用 A 阶段的 `--ds-*` 变量，发送/停止为 28px 圆形控件。对话仍由 `#stream` 独立滚动，底部渐隐不改变滚动或消息状态。

阶段 F 去除命令菜单的遗留 320px 上限，宽度继续由原 `inline-command-menu.js` 按输入框与原生右栏实测，CSS 只保留视口上限。命令菜单、模型及用量浮层消费既有语义文字与选中色，额度警告保留自己的状态色。Composer 支持行首 `/` 命令菜单和独立标记 `@` 的当前项目文件补全，候选按当前会话工作区读取并在会话切换或工作区变化时失效；文件继续通过 Attach 原流程处理。`/help` 在本地显示输入帮助，`/fork` 和“更多”中的“从消息分叉”沿用现有分支树及会话身份校验。实测及差异见 [阶段 F 验收](ui/pi-desktop-reference/19-phase-f-acceptance.md)。

## 高度与滚动

`composer.js` 对 `.composer` 外层建立一个 `ResizeObserver`，把实际高度写入 `.stage` 的 `--composer-reserved-height`。`.thread` 的底部 padding 使用这个变量加少量间隙，因此附件和多行输入增加高度时，末条消息仍能滚到面板上方。Observer 只读外层矩形、只写 CSS 变量。Classic / Runtime textarea 共用限高自动增高，高度不超过 `min(184px, 24vh)`，超出时在 textarea 内滚动。输入或布局宽度变化时重新测量，两个界面都不绘制 textarea 原生拖拽调高柄。

Runtime 中央会话出现审批时，审批区、附件托盘和多行输入框各自滚动。高度不足时由托盘和输入框让出空间，不压缩停止按钮，也不把动作行挤出窗口。700px 窗宽处的模型选择器按可用空间换行，不独占一整行。

Classic 只在当前对话的可编辑输入框接管附件粘贴。剪贴板同时含文本和图片时，侧栏搜索、设置等其他控件保留各自的原生粘贴行为，不向对话添加附件。显式点击「对话」或触发「切到对话」快捷键（默认 Alt+1）后，焦点交给所选会话的可用输入框。

## 控件与业务映射

| 控件 | 现有动作 |
|---|---|
| Attach | 点击同一个隐藏的 `fileInput`，继续由 `handleFiles` 上传和解析 |
| Context | `renderCtxChip` 显示真实百分比，`openCtxTip` 展示已有的上下文、输入、输出、缓存读取和成本字段 |
| Model | `openModelPicker` 使用现有模型列表与 `setModel` |
| Thinking | `openThinkPicker` 使用现有档位与 `setThinkingLevel` |
| Send | `submit`，运行中仍可通过现有路径发送 steer；**停止未确认期间禁用**（`S.stopping`），那时发出去会变成旧 run 的 steer |
| Stop | `stop`，运行时成为视觉上的主要动作；点击后立即进入「正在停止…」，等 Pi 回了权威 abort 应答才落回可发送状态（见下） |

**「正在停止…」是一个独立状态，不是 `S.streaming` 的别名。** Pi 的 abort 应答
（官方语义：等会话变空闲之后才应答）与 `agent_settled` 谁先到都可能，两种顺序下
`streaming` 都会先变 false，所以拿它当「能不能发」的判据就会把新消息变成旧 run 的
steer。界面用 `S.stopping`：点击那一刻置真（发送键禁用、Enter 不提交、再点 Stop 不
重发），只有后端确认（HTTP 应答或 `stop_state` 事件）才落回假，状态栏先说
「正在停止…」、确认后才是「已停止」。超时未确认时保持禁用并在状态栏说明
「停止尚未得到 Pi 确认，请等待或重启 Pi」——**不解除保护**。停止期间输入框里的
字保留，只是不让提交。后端还有一道同样的闸门（`stop_in_progress`），前端禁用不是唯一一层。

Runtime 手动压缩和自动压缩期间，输入区保留草稿与附件，暂停发送及追加指令。停止按钮和输入框的 Escape
按当前会话、运行实例及压缩请求标识发出停止。命令面板与独立会话弹窗共用该请求的等待状态。
停止等待期间可切换会话。原会话的压缩状态尚未确认时，用户可等待读回结果，按提示再次停止或重启该会话。
压缩结束且会话就绪后，草稿由用户确认发送。迟到的旧压缩回执只适用于原请求。

附件托盘位于同一个 Composer 表面内：图片／视频为 64×64 本地预览，普通文件为类型图标、真实文件名、大小组成的行内项；媒体优先，文件自然换行，托盘有高度上限并内部滚动，不增加内层卡片或边框。样式唯一归 `attachments.css`，`ui3-composer.css` 和 `styles.css` 不再各持一份附件几何。普通文件行是静态信息行：hover 的 `title` 已包含类型 · 名称 · 大小，点击不再打开内容重复的 Popover；名称经省略后仍有完整 `title` 和可访问名称，可聚焦操作仍是媒体预览与移除键。音频使用独立图标与「音频」标签，和视频一样按原文件引用发送，不新增播放或转写。移除操作随 hover / focus-within 显示，触屏常显。普通文件出现状态文字时，文件信息与移除键固定在首行，状态独占第二行，不会把移除键挤到第三行。

`attachments.js` 持有 intake 与 `S.attachments`：先登记整个批次，再顺序上传；客户端 ID 与原始 File 名称／大小保持稳定，服务端存储名不覆盖展示名。上传失败用 `uploadFailed` 区分，按钮和直接提交两处阻止空引用发送；文本提取失败但已有 `path` 则保留原文件引用。正常文件没有「已就绪」或泛化的能力结论。文件名、状态和模型名继续经 `textContent`；`<pi-file>` 的名称／元信息在组装时转义并写入 `esc="1"` 标记，只有带标记的属性在共用消息视图中解码，旧消息里的字面 `&amp;` 不会被改写。拖入仍走 `dragDepth` 和既有 `handleFiles`，不新增上传协议。每次上传持有 `AbortController`；`pagehide`、移除、工作区／会话切换会使在途批次失效、中止请求，并把未完成项标为真实失败，避免清理后仍继续上传、留下服务端孤儿或重建 Blob URL；`pageshow(persisted)` 只用草稿保留的原始 File 重建本地预览。

### 派发与草稿清理

普通 prompt 的 HTTP 成功只说明命令已经派发。Classic、Runtime 中央会话和独立会话面板都在派发前登记请求，按会话、运行身份、命令类型和 ID 识别实时 Pi `response`。收到 `started`、`queued` 或 `handled` 才能确认相应的接纳方式。排队可能被停止操作清空，已处理的本地命令也可能没有新一轮生成。原生历史落盘和执行终态仍各自核对。Runtime 追加沿用 Registry 等待 Pi 的结果，本地处理的 `/gui-capture disable` 沿用适配器结果。

正常派发等待期间，用户仍可编辑。迟到的确认只清除本次提交的未修改内容和对应附件。同文重输也算新编辑。拒绝、断线和回执超时都保留草稿，结果未知时先核对会话，不自动重发。Classic 首次改稿或收到另一窗口的草稿替换通知时即保留被替代的原文。短文本在当前窗口的 `sessionStorage` 保存，回执前刷新仍可只读核对，存储失败时仅在内存保留。接纳后只撤掉本次新增的核对副本，保留先前记录，已手动清除的记录不会复活。已提交且尚未清理的附件可在同一页面切回原工作区代次、原 bridge 实例与运行、原会话后取回。Runtime 的核对副本见[运行恢复](runtime-recovery.md#审批与运行结果核对)。

### 首发前的附件

新建项目会话首次发送前，Runtime 只保存已上传附件的收据和展示元数据，不写入正文、字节、路径或预览地址。可复用项目草稿在当前窗口的 `sessionStorage` 中绑定后端实例。服务端索引证明的独立草稿在 `localStorage` 中按项目、工作区、工作区代次及会话 ID 单独保存，允许重启后重新核验。身份无法证明时禁止借用同项目其他会话的附件。两类收据都要通过服务端逐项核验，最多 128 项、序列化后 128 Ki 个 UTF-16 码元，超过 24 小时未更新则在读取时过期。绑定原生会话后先保存原生草稿，再移除临时副本。发送确认只清理与提交列表一致的收据。

上传中断、收据失效或草稿损坏时，托盘提示移除并重新添加，不会悄悄只发正文。存储不可用或超限时会提示保留原文件。Classic 没有可在刷新后重新验证的会话上传收据，在附件显示期间提示刷新后需重新添加；临时草稿也不保证跨窗口、重启后端恢复。

`attachment-types.js` 区分展示类型与原生 ImageContent；明确 MIME 优先，缺失或通用 MIME 时才按扩展名补全。仅已有 PNG／JPEG／GIF／WebP／BMP 格式送入 `images`，且实际字节必须匹配文件头；扩展名改成 `.png` 的文本不会作为图像发送。字节不符或图片读取失败时保留已上传路径，按普通文件引用发送，不要求模型具备图片能力。视频、MP3／WAV／M4A／AAC／FLAC／OGG／OPUS 等音频以及 SVG／HEIC 等没有新增模型输入声明。PDF／DOCX／文本继续沿后端现有提取链；PPT／Excel／ZIP／音视频可附加原文件路径，未提取不等于上传失败，也不代表模型已读内容。

`attachment-preview.js` 仅持有本地 Blob URL、缩略图解码器和打开的公共 Modal：视频跳到短首帧，等待浏览器呈现新帧（`requestVideoFrameCallback`，250ms 兜底）后画入有界 canvas，失败／超时回退视频图标，不阻塞发送。图片／视频点击进入本地预览，Escape 关闭回焦；移除、成功发送、工作区／会话切换和页面退出释放资源。切换使在途批次失效，旧结果不追加到新会话；不写真实会话、不改变 Pi schema。无项目时仍由 `applyProjectState` 锁定输入区。

## 弹层、键盘和窄屏

Model、Thinking 和 Context 共用 `ui/popover.js`，优先放在 Composer 上方。选项是可聚焦的 button；触发按钮维护 `aria-expanded` 和 `aria-controls`，当前项有 `aria-current`。Escape 关闭选择器并把焦点还给触发按钮。输入框原有的 Enter 发送、Shift+Enter 换行、IME 合成时不发送、Escape 停止行为不变。普通会话输入区底部不渲染常驻快捷键提示（`Enter 发送 · Shift+Enter 换行`），也不在输入区重复渲染「正在读取当前模型支持的思考等级」等同步说明，对应空/隐藏节点不占布局高度与间距；模型选择弹层保留忙碌语义和请求保护，真正的模型错误与子代理会话的执行权限/恢复状态提示按需显示。700px 下各控件仍在同一行，通过缩小间距和模型名截断保持可用；700×600 下 textarea 高度受视口约束。

阶段 D 修复了 Context 焦点仍在触发按钮时 Escape 无法关闭的问题，继续使用同一个 Popover。Runtime 保留自己的 owner、原生选择器及草稿通道，只统一表面、字体和动作尺寸；只读历史中的发送保护不变。详细源码与实测证据见 [阶段 D 记录](ui/pi-desktop-reference/14-phase-d-implementation.md)。

## 验证与边界

附件紧凑化的官方 T3 源码对照、当前证据和限制见 [附件验收](attachments-acceptance.md)。`npm run test:attachments` 已纳入 canonical；`npm run test:attachments:electron` 为正常沙箱的独立真实布局／交互专项，`node tests/attachments-packaged.cjs <构建根>` 检查 App 与 SEA 的上传、解析及前端摘要。完整 canonical 仍按测试政策单独提供，不以这些专项代替。

以下 P14 历史验证只描述原阶段，不代表后续附件改动也已被其当时证据覆盖。

`npm run test:ui` 检查控件、键盘和高度同步；`npm run shots:harness` 的 86–104 场景用真实 Chrome 检查面板同轴、控件边界、弹层位置、textarea 内滚动、附件、运行/锁定状态、四档宽度和长文本。P14-A/B 的 57–85 场景保持原样。此轮没有改发送协议、上传格式、附件解析器、Agent 生命周期或 Conversation 消息业务语义，也没有新增无真实 handler 的入口。

P14-E 统一了灰阶控件：Send 用较亮的中性背景表达主操作，Stop 用深灰背景与文字标识，Model / Thinking / Context 和 Popover 选中项不使用黄色。焦点环仍保持高对比度；正常 Context 用量为灰色，超过阈值才显示语义色。hover 只轻微改变背景，不缩放发送按钮。

## 模型 Provider 折叠与思考档位同步

模型列表仍来自 `S.models`，按 Provider 分组。每组头是整行可点击的 button，显示方向箭头、Provider 名和模型数量，并用 `aria-expanded` / `aria-controls` 关联安全的序号 ID。模型项继续复用 `popItem`；当前项优先以 Provider + id 判断，只有 state 缺 Provider 时才退回 id / name。Provider 名只经 `textContent` 写入。

展开状态只存在 `app.js` 的运行期集合中：初次打开仅当前 Provider 展开，其余收起；后续保留用户操作，但每次打开都确保当前模型所在组展开。已消失的 Provider 在下次构造 picker 时清理。`model-mode` 单独约束高度至 Composer 上方的可用视口，模型浮层内部滚动、无横向溢出；关闭及切换模式会清除专用 class 和高度。

模型操作保留真实 pending、请求保护和 ARIA，移除「正在切换」「同步中」「正在读取思考等级」等重复过程文字及其占位。Pi 原生设置响应后并行读取 `get_state` 与 `get_available_thinking_levels`，确认对应会话当前模型及档位，不能以 HTTP ack 或缓存判成功。同一 owner 的重复读取合并，普通模型/思考切换复用有效目录，配置、认证、重载与 owner 变化时失效。具体档位完全来自 Pi，不按 `reasoning` 推断；不支持推理、读取失败和配置错误仍可见。档位滑块（`Notch Slider`，`public/ui3-model-picker.js` 与 `public/ui3-model.css`）的既有视觉、曲线、周期、拖动和键盘行为保持：动态等分标签/刻度、进度、圆囊、拖动零 RPC、松手一次提交与失败回弹，刷新复用 DOM。

新草稿通过 captured 项目作用域自动读取本地目录和默认偏好，立即显示可用默认模型；不提前创建 Runtime 或空会话文件。统一本地目录使用 Pi 的公开 SDK 列出该模型的预览档位，在原弹层位置可直接选择，用户选择优先于迟到初始化。预览不是当前 Pi 回读：首次发送前由真正创建的 Runtime 重新确认同一模型和显式档位；已不支持时保留草稿并提示重选，不静默发送。SDK 不提供候选时不从模型名称或 `reasoning` 推算。

命令沿用 Pi 原生请求 `id`；前端以 generation 和 workspace generation 关联响应，丢弃旧切换与旧回读（含思考设置的 state 回读）。连续选择时等待在途 `set_model` 确认，再发送最后一次选择，避免异步模型设置反序完成。读取失败不会恢复旧候选；再次点击 Thinking 可重试。未收到 Pi 响应时保持等待，不以定时器伪造完成。

`tests/smoke.cjs` 覆盖折叠记忆、当前项身份、100 模型、反序回读、失败恢复和连续切换。真实 Chrome 场景 `UX-MODEL-01…05` 在 700×600、900×700、1200×800、1536×900 检查内部滚动、视口边界、Composer 不位移、长模型 ID 截断及模型切换后四档 Thinking 候选。
