# 普通会话交互修复 · 本地验收

- 分支：`fix/runtime-conversation-polish`；基线 `b8f567a0196f944cb7c7a2526c11a739a4aee932`。基线的 [main push CI 49062847910](https://github.com/HYJ1817/pi-gui/actions/runs/49062847910) attempt 1，五组、Electron 构建与 CI gate 成功。本轮验证对象对应行为及回归提交 `0d25af893f846dd2924e8cf62e2632a6b87ee65f`、桌面专项驱动提交 `5b5951751fdeda44f925199f2e509573a68e9461`；取证先于本地提交，不继承基线对新行为的通过结论。
- 风险：高（新增只读媒体投影和原生会话／工作区隔离边界）。无新依赖、无外部模型调用、无真实会话或配置写入，也不改 Pi 上游或原生 schema。没有安装或覆盖现有应用。用户仅授权将这批修复推送到同名功能分支，不包含创建 PR、合并、打 Tag 或发布。

## 行为与取舍

| 范围 | 实现与预期 |
| --- | --- |
| 草稿思考 | 复用原模型弹层与原 Notch Slider。Pi SDK 提供当前模型的候选，切模型不沿用旧的显式档位；真正发送前确认模型和档位，预览不同意的情况下保留草稿，不静默换档。普通模型列表留白不改。 |
| 文件引用 | 明确的 Markdown 文件链接兼容 `/C:/…`，区分语义文件色；继续由已有侧栏查看器、悬浮路径提示及右键菜单负责，原工作区内外授权规则不改。 |
| 输入框 | Runtime 补接共享附件托盘，图片可横排换行；去掉浏览器原生调高柄，沿用限高自动增高。 |
| 发送后图片 | Runtime 只保留图片引用；后端在同一会话当前分支上按需返回栅格字节，验证声明 MIME 与文件签名；图片原有分辨率和动画限制继续适用。实时、只读历史与重新打开均复用缩略图／右侧查看。单图预览上限 8 MiB，不改变发送上限。权限和保留条件见[安全说明](security.md#普通会话已发送图片只读预览)。 |
| 消息动作 | Runtime 只在真实轮次结算后给末条助手回答挂复制、重新生成和用量。流式、单段完成或本轮追加消息不触发；仍保留可用的已结算历史动作。 |
| 工作记录与动画 | 长工作记录保留运行中的工具和最新窗口；向前补录而非翻页，取消混合内容范围数字。主动折叠时当前真实工具仍可在记录头浮字；思考摘要不粘连相邻标题。底部点阵、浮字的源码与动画参数未改。 |
| 快速跳转 | Classic 和普通 Runtime 共用 Minimap 控制器，各自只操作自己的转录容器。只索引用户消息、保留较窄窗口有意隐藏的规则。 |

参考公开 T3 Code 的 [`MarkdownFileLink`](https://github.com/pingdotgg/t3code/blob/a7a6126a7d9b364c0fbef3f7fe1a087c4b004393/apps/web/src/components/chat/MarkdownFileLink.tsx) 及固定 `d63b9c4c76384c447ded5ff791ebb9dde25ec5f3` 的 [路径规范化](https://github.com/pingdotgg/t3code/blob/d63b9c4c76384c447ded5ff791ebb9dde25ec5f3/packages/shared/src/path.ts)、[附件托盘](https://github.com/pingdotgg/t3code/blob/d63b9c4c76384c447ded5ff791ebb9dde25ec5f3/apps/web/src/components/chat/ComposerAttachmentStrip.tsx)、[消息图片](https://github.com/pingdotgg/t3code/blob/d63b9c4c76384c447ded5ff791ebb9dde25ec5f3/apps/web/src/components/chat/TimelineUserMessageRow.tsx)、[Minimap](https://github.com/pingdotgg/t3code/blob/d63b9c4c76384c447ded5ff791ebb9dde25ec5f3/apps/web/src/components/chat/TimelineMinimap.tsx)与[工作记录](https://github.com/pingdotgg/t3code/blob/d63b9c4c76384c447ded5ff791ebb9dde25ec5f3/apps/web/src/components/chat/TimelineWorkGroupRows.tsx)。采纳语义而非照搬 React、素材存储或虚拟列表依赖。

## 实测与证据

本机 Windows、Node 24.22.1。Electron 44.4.3 正常沙箱，真实 Pi 1.10.0 仅对隔离 TEMP 项目／Pi 配置及本地 loopback 模型夹具运行；无外部推理、真实账号或会话。镜像产品包的 main、后端和 748 个 renderer 文件与产物核对一致；仅私有副本的启动入口套观察驱动。本候选未替换任何旧 App；如需隔离人工试用，应为应用资料、项目、Pi 凭据/会话目录选择独立测试配置。

| 验证 | 结果 |
| --- | --- |
| `npm run test:file-links` | 9 个套件，分别 73/25/26/20/22/8/51/8/12 项通过；覆盖兼容链接、既有权限、悬浮与右键。 |
| `node tests/draft-model-options.cjs` / `node tests/runtime-models.cjs` / `node tests/runtime-conversation.cjs` | 14/14、101/101、200/200；显式档位不再可用时拒绝首发，添加和重读不会覆盖用户选择。 |
| `node tests/thinking-dots.cjs` / `node tests/execution-step-float.cjs` / `node tests/session-ux-phase4d.cjs` | 100/100、57/57、14/14。 |
| `node tests/session-ux-p5-view.cjs` / `node tests/session-ux-p5-runtime.cjs` / `node tests/conversation-flow.cjs` | 7、1、23 项均通过。更新“流式时可用量／复制”和“翻页换掉当前工作窗”的旧预期；保留终态用量、焦点与原生详情释放检查。 |
| `node tests/runtime-http.cjs` / `node --test tests/runtime-message-images.cjs` / `node tests/runtime-history-search.cjs` | 18/18、5 个用例通过、48/48。图片覆盖关闭、当前分支/会话/owner、撤回或替换内容、过期读取、权限、容量与本地来源；不是独立审查。 |
| `node tests/session-ux-p5-shots.cjs` | 23 个 Chromium 布局；证据 `%TEMP%/pi-conversation-p5-final-HDdqzZ/measurements.json` 与同目录实际图。 |
| `node tests/attachments-packaged.cjs <构建根>` | Electron 后端与 SEA 38/38；含实际入口、资源摘要和附件上传/解析。 |
| `node tests/unified-session-runtime-electron.cjs --packaged --conversation-polish` | 最终包 33/33、12 张截图、无残留或未知子进程；证据 `%TEMP%/pi-unified-runtime-YkqElk/evidence/`。`--check-driver` 5/5，`--check-safety` 6/6。 |

桌面四组弹层证据：`draft-thinking-{dark,light}-{1320,700}.png`；实际 CSS 视口 1320×820 与 701×602，DPR 1.5。图片、路径和导航证据：`draft-attachments.png`、`sent-images-and-file-link.png`、`sent-image-original.png`、`history-image-restored.png`、`file-link-context-menu.png`、`file-link-preview.png`、`runtime-navigation.png`。两张测试图片原生输入为 1,131,813 和 792,623 bytes；分别解码 128px 缩略，点击读回 650px 宽原图。`thinking-dots-while-reading.png` 及 `conversation-polish.json` 五个连续采样显示 CSS 位移发生变化（浮字约 -4.87 至 +0.84px），减少动效停止，思考结束恢复箭头；不是完整帧率基准。

早期探针记录保留：`pi-unified-runtime-p9l0m1`、`DR00dd`、`qACtk9` 的桌面启动成功但探针点击被启动通知遮挡；测试采用真实关闭及等待通知退出，没有改产品通知。`TU7kce` 首次两图解码已通过，但 `textContent` 把隐藏的不可用提示计入可见文本；更正为 `innerText` 后重跑 `DUXMf1` 33/33。之后加固历史摘要和受限子会话边界，重建并以 `FNJh56` 复验 33/33。完整回归又发现 Runtime 导航的位置阻断原审批相邻选择器；把导航移到输出槽前，`t3-surface-consumers` 9/9，重建后 `YkqElk` 再通过 33/33。

### 产物与未决验收

- 使用本机缓存、锁定官方 ZIP 的 `PI_GUI_ELECTRON_ZIP_DIR`，执行 `npm run build:app -- --rebuild --output-root <独立 TEMP 目录>`。候选：`%TEMP%/pi-conversation-final-ArUUzn/dist-app/Pi GUI-win32-x64/Pi GUI.exe`（必须保留整目录）；SEA 在同一根的 `build/`。
- Electron exe SHA-256 `d50ab7888dc632b2d1f42e311133bbfc46ac1e4014b9a0240c749c28685d02a5`；`server.cjs` `6f0e4953b15f20a3731742e3d6249c897970251550451f36c45cd9d0d8194a1a`；SEA exe `7fe148cce160c5cc0e0deee15dd4b7af6cf308787ae2151fd4ae5b824ef22ffc`。常规构建报告保留已有 PDF 字体待许可复核与 SEA 未正式签名提示，不作为发行授权。
- 完整 `npm test` 首次日志 `%TEMP%/pi-conversation-canonical-EUP5wZ/run.log`，停在旧流式用量合同（P3 185/212；修订后 213/213）。按 canonical 清单从失败项续跑，先更新 `ui2-runtime-display` 同类断言（84/84），再修复原审批槽相邻关系。第 241 条未改动的 SACL 探针首次报 `witness_unavailable`；确认本地 PowerShell 策略拒绝仓库测试脚本，仅对隔离 fixture 子进程用仓库既有的执行策略覆盖复跑，确认权限未授予（错误 1300，8 项环境未验），没改系统／用户执行策略。第 257 条供应商套件的第一遍在 fixture 身份检查失败：按当前 PATH 调用 `whoami.exe` 返回 1，同机绝对 System32 路径返回 0；仅为续跑测试进程将 System32 放到 PATH 前。第二遍变为 385/389，剩余 4 项均为本机原生凭据 fixture 的 Windows TEMP 祖先 ACL，使用同一环境和 `git archive` 导出的未改基线复现同 4 项失败。这些不是本次修复的回归；未改用户 PATH、真实凭据或安全守卫。测试记录保留失败项，继续测后续套件。续跑日志和逐套状态在 `%TEMP%/pi-conversation-canonical-cont-rcJI2N/`。第 262 条未改动的凭据桌面测试在 Electron 退出（`2147483651`）时停下，此后 194 条未验证；本轮未查明该退出的原因，不与已通过的普通会话桌面专项混同。命令清单 **456** 个 leaves、五组；完整本地证明未通过，不声明一次 `npm test` 成功。
- 独立功能／安全审查均**未执行成功**。流程 `fef971fb-b30d-41f7-b400-ea7952685fde` 在 `C:/pi-GUI` 当前分支启动，功能 `d2f3c5fa-474a-4796-8240-5d483cc784ed` 和安全 `ad95323e-2662-4e9b-90df-4f24e6e8e6a8` 均未启动子进程：全局 Pi 宿主包缺少 `@earendil-works/chord` 与 `@earendil-works/chord/context`。无任一审查输出，不换执行模式、不改全局 npm。故障注入及本地作者核查不替代独立审查。
- 未做：外部模型、已安装版本原位更新、端点之外的系统资源管理器实际启动（验证菜单存在及独立文件动作回归）。仅在描述的系统上实测；超过媒体/历史上限与无法证明分支的图片仍明确降级。
- 开发完成，定向与本地候选包验证通过；完整证明和独立审查未闭合，不能称整体代码验收通过。没有合并或发布授权。
- 回滚：没有数据迁移。保留旧安装和产物；仅试用新候选时可直接回到旧入口。源码变更限本分支，需回退时按本轮提交边界反向回退并重建，不重置用户分支或会话。

## 定向复审整改（基于 `11f8ac82`）

- 验收基线：`11f8ac82afd37e8e70c4315aebc0634770d81c42`；整改行为与回归提交：`4184d4a29f76213f2d29e0d45843984a8c49e032`；包含本节记录的文档提交可由 `git log -1 --format=%H -- docs/runtime-conversation-polish-acceptance.md` 解析。
- 范围与风险：高（原生会话只读媒体读取与文件系统边界、活动分支隔离、轮次结算状态机及前端原图资源撤销）。仅修复独立审查指出的四项问题，无新依赖、无版本号变更、未修改 `server/rpc-bridge.js` 的 96 MiB 协议预算、未改动 Pi 上游及既有动画/视觉/多会话/CI 分组。授权范围仍限推送至现有 `fix/runtime-conversation-polish` 分支，不包含创建 PR、合并 `main`、打 Tag 或发布。

### 四项整改依据与实现

| 问题 | 根因与修复 |
| --- | --- |
| 一、图片读取运行时风险 | 原 `server/runtime-message-images.js` 每次缩略图/原图读取都经 `registry.executionBranch` 触发两次无游标全树 `get_entries` RPC，大图历史超 96 MiB 时会被 `server/rpc-bridge.js:122` 判定超预算并 `stop()` 杀掉正在工作的 Pi 进程。现改为 `server/session-runtime.js` 暴露受限只读 `readBranchState` 与强制带 `since` 的 `readEntriesSince`，`server/runtime-registry.js` 暴露 `liveBranchWitness`（结构上拒绝无 `since` 全树读取），`server/execution-timeline.js` 的二次核验同步改用 `{ since: tailId }`；`server/runtime-message-images.js` 改用同 fd（`O_RDONLY \| O_NOFOLLOW`）256 KiB 分块流式扫描、有界元数据索引（8 文件 / 50,000 条上限，仅保留拓扑、摘要与字节偏移，不缓存原图字节或 base64）、单行定位读取，活会话前后核验 `get_state`、`get_entries(since)`（允许同分支严格前向追加，内存 `branch()`/`resetLeaf()`、中途分支跳转、中途 `context_edit`、未知或被忽略 `since` 全部 fail-closed 明确降级）与 `validateWorkspace`，单文件 256 MiB / 单行 64 MiB / 100,000 条 / 增量 256 条 / 并发 2 路预算全部生效。 |
| 二、重新生成结算状态污染 | 原 `public/runtime-conversation.js` 用 `settledActionInputs`（`WeakSet`）按用户消息对象缓存结算态，编辑重发、重新生成与模型回退复用同一用户 block 对象导致新轮次继承旧结算并在中间回复提前显示动作栏；且 `message_start(user)` 先于 `agent_start` 到达时运行中追加消息可能漏标。现删除视图层 `settledActionInputs`，将权威结算态收口至 `public/runtime-store.js` 每会话独立的 `turnStates`（绑定单调 `attemptId` 与 `branchEpoch`），编辑重发/重新生成/模型回退立即开启新未结算 attempt，编辑失败回滚（`cancelUserEdit`）保留原结算态且不污染下一轮边界；`runtime-conversation.js` 将补充输入映射回所属主输入并按 `${block.id}:${attemptId}` 隔离终态节点，确保仅真实 `agent_settled` / `execution_stop` 后挂出复制、重新生成和用量，历史已结算轮次在后续任务运行时保持操作栏。 |
| 三、图片预览竞态与资源生命周期 | 原 `public/ui/message-image-preview.js` 连续点击不同图片时不取消前序原图请求且缺少全局最新意图校验，迟到响应会覆盖最新选择；释放节点时未撤销 `files-panel.js` 中已打开的原图标签。现拆离缩略图与原图控制器，使用单调 `fullOpenSequence` + `activeFull` + `AbortController` 与 `mountToken`（区分 `clear`/`prune` 临时卸载与 `releaseRow` 永久销毁），点击 B 立即中止 A 并凭最新意图门控丢弃迟到响应；释放节点时复用既有 `pi-gui:attachment-revoked` 撤销文件面板原图标签；`public/files-panel.js` 同步校验 `messageImageScope`（会话、原生 sessionId、owner、branchEpoch 变动及休眠会话消失均 fail-closed 关闭标签并经 `mountFilePreview` 撤销原图 Object URL，隐藏重显不再复用过期原图）。 |
| 四、图片类型校验补齐 | 原 `decodeImage` 漏判 `part.type === 'image'`，仅凭 `messageId` 定位时会接受伪造非图片内容携带合法图片字节。现 `decodeImage`、`decodeFromRawEntry` 与 `runtimeImageDigest` 统一强校验 `part?.type === 'image'`、白名单 MIME、base64 规范、8 MiB 容量、`sniffImageBytes` 魔数签名与索引摘要一致性，覆盖 `messageId`、`digest`、组合查询、live/dormant、`context_edit` 与增量条目全路径。 |

### 红基线与实测验证（对应提交 `4184d4a2`）

先在未修改基线 `11f8ac82` 上复现全部四项失败（红基线）：
- 图片类型伪造：`tests/runtime-message-images.cjs` 仅凭 `messageId` 读取 `type: 'text'` 携带合法 PNG 字节时返回 `Buffer(68)` 而非 `null`。
- 大体积 >96 MiB 实时预览：`tests/runtime-message-images.cjs` 真实 `createRpcBridge` + `createSessionRuntime` + `createRuntimeRegistry` 触发无 `since` 全树 `get_entries` 超 96 MiB 失败并终止子进程（48.3s 失败）。
- 重新生成结算污染：`tests/session-ux-p5-runtime.cjs` 重新生成后中间 `message_end` 提前出现 3 个动作按钮（预期 0）。
- 预览竞态与撤销：`tests/files-surface-lifecycle.cjs` 点击 B 时未中止 A 请求（`false !== true`），且分支变更未撤销已打开原图标签。

修复并闭环独立复审后实测（本机 Windows、Node 24.22.1、离线 fixture，0 skip）：

| 验证命令 | 结果 |
| --- | --- |
| `node --test tests/runtime-message-images.cjs tests/session-ux-p5-runtime.cjs tests/files-surface-lifecycle.cjs` | **24/24**（`runtime-message-images` 8/8 含 104 MiB 真实 RPC 并行预览/运行中会话/内存分支回退/并发首绑/非图片拒绝；`session-ux-p5-runtime` 2/2 含重新生成/编辑重发/回滚/中间回复/工具/steer/回退/并行隔离；`files-surface-lifecycle` 14/14 含 A→B 乱序/A→B→A/Ctrl+W/切会话/切分支/重挂载/休眠消失 fail-closed 与真实 `mountFilePreview` Object URL 释放）。 |
| `node tests/runtime-http.cjs` / `node tests/bridge-state-recovery.cjs` / `node tests/session-ux-p5-model.cjs` / `node tests/runtime-registry.cjs` / `node tests/session-runtime.cjs` | 18/18、101/101、adapter 25 / model 61 / backend 7、77/77（含 15/15 刷新回归）、23/23。 |
| `npm run test:session-ux-p5-ui` / `npm run test:session-ux-p5-recovery` | 7/7 + 17/17 + 2/2；9/9 + 8/8 + 1/1 + 4/4。 |
| `node tests/conversation-flow.cjs` / `node tests/runtime-store.cjs` / `node tests/runtime-conversation.cjs` / `node tests/runtime-fallback.cjs` | 23/23、51/51、200/200、69/69。 |
| `node tests/message-edit-target.cjs` / `service` / `races` / `http` / `ui` | 20/20、60/60、32/32、12/12、52/52。 |
| `node tests/thinking-dots.cjs` / `execution-step-float.cjs` / `ui2-runtime-display.cjs` / `runtime-models.cjs` / `draft-model-options.cjs` | 100/100、57/57、84/84、101/101、14/14。 |
| `npm run test:work-surfaces` / `npm run test:file-links` / `npm run test:file-preview` / `npm run test:html-artifacts` | 全套通过（含 `files-restore-race` 37/37、`file-preview-panel` 70/70、`file-preview-entry` 35/35、`html-artifact-backend` 41/41、`html-artifact-branches` 17/17、`html-preview` 249/249）。 |
| `node scripts/run-test-group.mjs --validate` | 456 canonical leaves 校验通过（未改 CI 分组或清单）。 |
| `node tests/modules.cjs` | 127/129；**保留 2 项既有失败（Pre-existing，源自前置提交 `0d25af89` 引入的 `server/* -> ../public/message-image-model.js`、`server/provider-auth-sdk.js -> ../public/thinking-availability.js` 与 `public/runtime-timeline.js -> ./message-image-model.js`）**；本轮未新增违规，也未削弱断言。 |

### 独立功能与安全复审记录

所有独立审查均在无父历史只读线程中对 `git diff 11f8ac82` 与完整目标文件独立执行：
- **第 1 轮独立功能复审**（结论：不通过；`Blocker 0 / Important 2 / Nit 1`）：
  - `F1 [Important]`（`public/runtime-store.js:663,545`）：编辑导航发出 `execution_branch` 后若 `prompt` 失败回滚，`cancelUserEdit` 未恢复原结算态并污染下一轮边界。**已修复**并补充回滚回归测试。
  - `F2 [Important]`（`server/runtime-message-images.js:423-452`）：未绑定新会话首轮预览与 `refreshSession` 并发绑定同一文件时前置 `current()` 误拒。**已修复**并补充同文件放行/异 inode 拒绝回归测试。
  - `F3 [Nit]`（`public/runtime-conversation.js:1940`）：`messageImageBinding` 统一优先读取 `record.branchEpoch`。**已修复**。
- **第 1 轮独立安全复审**（结论：不通过；`Blocker 0 / Important 2 / Nit 1`）：
  - `S1 [Important]`（`public/ui/message-image-preview.js:198,211,222`）：`clear()`/`prune()` 永久置 `released=true` 导致离开再返回同一会话时已复用 DOM 按钮永久失效。**已修复**（改用 `mountToken` 隔离过期回调并恢复占位符，仅 `releaseRow()` 永久置 `disposed`）并补充重挂载回归测试。
  - `S2 [Important]`（`public/files-panel.js:134,145`）：休眠原图 `messageImageScopeValid` 在 `!record` 时 fail-open。**已修复**（缺记录或 `conversationId`/`sessionId` 失配一律 fail-closed）并补充回归测试。
  - `S3 [Nit]`（`server/runtime-message-images.js:250,377`）：`fs.promises.open` 补齐 `O_RDONLY | (O_NOFOLLOW || 0)`。**已修复**。
- **第 2 轮独立功能与安全复审**（结论：**通过**；`Blocker 0 / Important 0 / Nit 1`；复审本地实测 24/24）：
  - 确认 `S1–S3` 与 `F1–F3` 全部**已修复**，图片只读安全边界、96 MiB 限制、结算生命周期与 `type === 'image'` 一致性未发现可证实的 Blocker 或 Important。
  - 保留 1 项非阻断 `N1 [Nit]`（`public/ui/message-image-preview.js:76,218,243`）：无缩略图图片正在加载原图时立即 `clear()`/`release()` 会先触发一次瞬时 `loadThumbnail` 并在同 tick 内被随后 `abort`，不影响正确性、安全边界或资源释放；按 `REVIEW.md §4.5` 保留已复审并通过打包实测的代码状态并如实记录。

### 隔离候选产物与桌面实测（对应提交 `4184d4a2`）

- 隔离构建命令：使用锁定官方 ZIP 缓存 `PI_GUI_ELECTRON_ZIP_DIR`，执行 `npm run build:app -- --rebuild --output-root C:\Users\21022\AppData\Local\Temp\pi-conversation-polish-final-9156bd7f`（未覆盖任何现有安装或仓库 `build/`、`dist-app/`）。
- 产物路径与 SHA-256：
  - Electron：`%TEMP%/pi-conversation-polish-final-9156bd7f/dist-app/Pi GUI-win32-x64/Pi GUI.exe`（须保留整目录），SHA-256 `d50ab7888dc632b2d1f42e311133bbfc46ac1e4014b9a0240c749c28685d02a5`。
  - 后端单文件 `server.cjs`：`%TEMP%/pi-conversation-polish-final-9156bd7f/build/server.cjs`，SHA-256 `25854e932dde6f4346e6093a2f852c16b6543869274981519e1f72ba9980be41`。
  - SEA：`%TEMP%/pi-conversation-polish-final-9156bd7f/build/Pi GUI.exe`（连同同级 `node_modules/`），SHA-256 `5620854b01126660fb1572b35c6b5771041af9fcff221bfacbf7269bf0532406`。
- 打包验证结果：
  - `node tests/attachments-packaged.cjs C:\Users\21022\AppData\Local\Temp\pi-conversation-polish-final-9156bd7f`：**38/38** 通过（Electron 后端与 SEA 实入口、资源摘要与附件解析；证据 `%TEMP%/pi-attachments-packaged-KTDtX5`）。
  - `node tests/unified-session-runtime-electron.cjs --packaged --conversation-polish`：**33/33** 通过（正常沙箱 Electron 44.4.3 + 真实 Pi 1.10.0 + 本地回环模型夹具，含首轮新会话双大图缩略、原图打开、文件链接、导航、思考动画、切会话清理与休眠历史恢复，无残留子进程；证据 `%TEMP%/pi-unified-runtime-oTTpNw/evidence/`；`--check-driver` 5/5、`--check-safety` 6/6）。

### 未验证项、结论与回滚

- 未验证项：全量本地 `npm test`（本分支基线已知 456 leaves 中含既有环境/ACL 差异及 `tests/modules.cjs` 来自 `0d25af89` 的 2 项既有依赖方向失败，未执行整包穷举，待 PR CI 给出精确 head 完整证明）、真实远端付费模型、POSIX 平台 `O_NOFOLLOW` 实测、原位安装升级与真实 Pi 进程物理超过 96 MiB 的桌面端到端压测（>96 MiB 已由离线真实 `createRpcBridge` + `createSessionRuntime` + `createRuntimeRegistry` 子进程集成测试覆盖）。单条 JSONL 行硬上限 64 MiB，超出或旧版不支持 `get_entries(since)` 的 Pi 均按安全策略明确降级不可预览而不终止进程。
- 交付状态：四项整改开发完成，受影响定向与相邻回归、两轮独立功能/安全复审（第 2 轮通过）及隔离 Electron/SEA 候选包桌面实测全部通过；完整 canonical CI 仍待人工审查后按需建 PR 触发。无合并、改版本号、打 Tag 或发布授权。
- 回滚：无数据迁移或 schema 变更；如需回退本轮整改，直接 `git revert 4184d4a29f76213f2d29e0d45843984a8c49e032`（及对应文档提交）并重建产物即可回到 `11f8ac82`。
