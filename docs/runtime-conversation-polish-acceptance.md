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

## 最终定向整改（基于 `23738d18`）

- 验收基线为 `23738d18d772bc4e5399a105745e5b7db1987102`，本轮行为与回归提交为 `b371ffd6eb4dde03af7cfaf3759cd2bbfeace283`，包含本节记录的文档提交可通过 `git log -1 --format=%H -- docs/runtime-conversation-polish-acceptance.md` 解析。
- 变更风险等级为高（涉及原生会话文件只读与防篡改边界、隔离探针子进程凭据剥离、RPC 响应预算门控、补充输入编辑轮次隔离与共享纯合同依赖守卫）。本轮无新增依赖、无版本号变动，保留 `server/rpc-bridge.js` 全局 96 MiB 协议上限及其他 RPC 故障保护机制，保留既有思考动画、浮字、双星、模型/思考控件、多会话并行与 CI 分组，授权范围仅限推送至现有 `fix/runtime-conversation-polish` 分支。

### 四项最终整改依据与实现

| 问题 | 根因与修复 |
| --- | --- |
| 一、图片读取分支一致性 | 实时恢复会话此前直接依赖磁盘 JSONL 扫描得到的 `parentId` 构造分支拓扑，同 inode 改写父节点可在 Pi 内存活动分支未变的情况下授权废弃分支图片。休眠会话在最终 `await validateWorkspace` 后缺少同步文件戳终检，异步验证窗口内追加新分支仍可能返回旧分支图片。现由 `server/session-runtime.js` 在恢复 Pi 启动前调用 `captureNativeSessionBaseline` 采集仅含拓扑、图片 SHA-256 摘要与字节偏移的冻结基线，并于 `bridge_status: ready` 通过 `verifyFrozenFileStampSync` 同步核验后绑定当前 `bridgeRun`。`server/runtime-message-images.js` 为活会话维护独立于磁盘 `parentId` 的内存 `branchLedger`，尾部行偏移扫描（`indexAppendedLineOffsets`）按 `ledger.indexing` 串行、受 `MAX_NATIVE_ENTRIES` 与 `MAX_LIVE_DELTA_BYTES * 2` 约束、仅索引 `ledger.byId` 含图条目并在尾部 header/stat/截断/realpath 全检后原子提交，单行回读强制校验 `id`/`type`/`parentId` 与 SHA-256 摘要，步骤 2 确认基于串行化 `syncLedger()` 与共享 `ledger.byId` 验证严格前向追加且无针对目标消息的 `context_edit`。休眠会话在最终 `await validateWorkspace` 之后紧接无 `await` 的同步 `verifyFrozenFileStampSync` 与 `current()` 终检，彻底关闭异步竞态窗口。 |
| 二、关闭图片预览引发的 RPC 超预算风险 | `get_entries({ since })` 仅约束起始游标，旧版 Pi 忽略 `since` 或单次增量异常过大仍可能在收到完整响应前触碰全局 96 MiB 上限并终止工作中的 Pi 进程。现由 `server/session-runtime.js` 在隔离 `--mode rpc --no-session --no-extensions --no-mcp` 子进程中先经 `scrubInternalEnv(env)` 剥离 `PI_GUI_TOKEN` 与全部内部凭据，再执行带 1 MiB 截断与 8 秒超时的行为探针，缓存键涵盖 `launch.identityKey()`、`node`、`entry.version`、`baseArgs` 以及入口、`package.json`、`dist/modes/rpc/rpc-mode.js` 的文件 stat 身份并配置 5 分钟 TTL，仅在会话未释放且收到明确协议应答时写入缓存。同时在 `spawnProcess` 与 `bridge_status: ready` 固化当前活进程的启动期文件指纹 `verifiedLaunchKey`，原地升级或降级磁盘 Pi 包时 `probeEntriesSince()` 立即 fail-closed 返回 `false`。`server/runtime-message-images.js` 叠加 RPC 前 `preStat.size - ledger.diskOffset <= 16 MiB` 盘面增量门控（`diskOffset` 仅推进至 RPC 前 `preStat.size` 下界，无基线并发初始化也在等待 `inflightInits` 后重新 `lstat` 核验 `initCap`），`server/rpc-bridge.js` 为单次可选请求增加严格小于 96 MiB 全局上限的 `maxResponseBytes` 选项，超预算时记录白名单事件 `bridge.request_failed`（`code: 'response_over_budget'`）并仅降级该请求，不终止活动 Pi 进程。 |
| 三、编辑补充输入导致的结算污染 | 编辑先前的 supplemental/steer 用户消息时，`subsequentRunInputs` 与过期的 `recoveredExecution` 未在编辑生效时清理，导致新轮次仍归属上一主输入，中间回复提前暴露动作栏且重生成目标错指原主输入。现由 `public/runtime-store.js` 在 `applyUserEditInternal` 确认生效时执行 `subsequentRunInputs.delete(pending.target)` 与 `r.recoveredExecution = null` 并开启独立未结算 attempt，取消或失败回滚（`cancelUserEdit`）保持原状。`public/runtime-conversation.js` 统一将 `actionSupplemental` 传入 `timelineTurnOutcomes` 与 `annotateNativeTurnTiming`，同时保留 P5 恢复态含 `additionalInputs` 轮次的唯一重生成按钮挂载在最终回答并指向主输入 `userIndex`。 |
| 四、模块依赖方向检查失败 | `server/message-image-references.js`、`server/runtime-message-images.js` 与 `server/provider-auth-sdk.js` 直接引用了 `public/message-image-model.js` 与 `public/thinking-availability.js`，触发 `tests/modules.cjs` 127/129 失败。现沿用仓库既有 `lib/attachment-types.js` 与 `lib/model-capabilities.js` 架构模式，新增纯转发入口 `lib/message-image-model.js` 与 `lib/thinking-availability.js`，保持 `tests/modules.cjs` 中 `server/ -> public/` 文件级白名单零扩大，新增 `inspectPureModule` 对转发层本身及目标 `public/` 纯模块强制校验无越权 `import`/`export ... from`/动态 `import()`/`require()` 与零 DOM/I/O，并同步更新 `docs/architecture.md`。 |

### 红基线复现与实测验证（对应提交 `b371ffd6`）

在未修改基线 `23738d18` 上先确认全部问题可复现（红基线）

- 休眠会话异步工作区验证窗口内发生分支变更后仍返回旧分支图片字节。
- 实时会话同 inode 修改 JSONL `parentId` 在 Pi 内存分支不变时仍返回废弃分支图片字节。
- 忽略 `since` 并返回 >96 MiB 数据的上游子进程在旧实现下触发超时或终止活动 Pi。
- 编辑 supplemental/steer 用户消息后 `isSupplementalRunInput` 仍为 `true`。
- `node tests/modules.cjs` 实测 127/129 失败。

修复并完成三轮独立复审后实测（本机 Windows、Node.js v24.22.1、离线夹具，0 跳过）

| 验证命令 | 实测结果 |
| --- | --- |
| `node tests/modules.cjs` | **131/131** 通过（含 209 个 `server/` 模块递归依赖守卫与 `lib/`/`public/` 共享纯合同静态检查）。 |
| `node --test tests/runtime-message-images.cjs` | **13/13** 通过（连续两轮均耗时约 27 秒，覆盖 >96 MiB 支持游标并发预览、忽略 `since` >96 MiB 零 RPC 降级与 `PI_GUI_TOKEN` 剥离、>16 MiB 超预算增量、盘面增量门控、同 inode 改写拒绝、休眠异步窗口拒绝、并发前向追加、空头基线、RPC 前 `diskOffset` 下界、并发初始化膨胀门控与原地升级 Pi 拒发）。 |
| `node --test tests/session-ux-p5-runtime.cjs tests/session-ux-p5-runtime-recovery.cjs tests/files-surface-lifecycle.cjs` | **21/21** 通过（`session-ux-p5-runtime` 3/3 含补充输入编辑重发与取消回滚、`session-ux-p5-runtime-recovery` 4/4 含 P5 恢复态补充输入唯一重生成归属、`files-surface-lifecycle` 14/14）。 |
| `node --test tests/runtime-finish-ui.cjs tests/message-edit-ui.cjs` | **53/53**、**52/52** 通过。 |
| `node tests/bridge-state-recovery.cjs` / `conversation-flow.cjs` / `runtime-store.cjs` / `runtime-conversation.cjs` / `runtime-registry.cjs` / `session-runtime.cjs` / `runtime-http.cjs` / `runtime-fallback.cjs` | 101/101、23/23、51/51、200/200、77/77（含 15/15 刷新回归）、23/23、18/18、69/69 全部通过。 |
| `node tests/message-edit-service.cjs` / `provider-auth.cjs` / `thinking-availability.cjs` / `runtime-models.cjs` / `draft-model-options.cjs` / `thinking-dots.cjs` / `execution-step-float.cjs` | 60/60、154/154、41/41、101/101、14/14、100/100、57/57 全部通过。 |
| `node scripts/run-test-group.mjs --validate` | **456** canonical leaves 与 5 组清单校验通过。 |

### 独立功能与安全复审记录

所有独立复审均在无父历史只读线程中针对 `git diff 23738d18` 与完整目标文件执行，共经三轮收敛至零发现

- **第 1 轮独立功能复审**（结论为不通过，`Blocker 0 / Important 4 / Nit 3`）
  - `F-1 [Important]`（`public/runtime-conversation.js:2788`、`public/runtime-store.js:1025`）移除误删已恢复 P5 补充输入 `actionSupplemental` 的逻辑并加固 `tests/session-ux-p5-runtime-recovery.cjs` 唯一重生成按钮与主输入 `userIndex` 断言。**已修复并验证**。
  - `F-2 [Important]`（`server/runtime-message-images.js:757`）抽出由 `ledger.syncing` 串行化的 `syncLedger()`，步骤 2 确认改为基于共享 `ledger.byId` 校验前向追加一致性，并补充并发前向追加回归。**已修复并验证**。
  - `F-3 [Important]`（`server/session-runtime.js:44,69,154`）缓存键补齐 `launch.packageDir()`、`entry.entryPath`、`entry.version` 与入口/`package.json`/`rpc-mode.js` 文件 stat 并设 5 分钟 TTL，仅在 `!isDisposed()` 明确应答时写入缓存。**已修复并验证**。
  - `F-4 [Important]`（`server/runtime-message-images.js:711`）`ledger.diskOffset` 改为仅推进至 RPC 前 `preStat.size` 下界并补充 post-RPC >16 MiB 突发写入回归。**已修复并验证**。
  - `N-1`、`N-2`、`N-3 [Nit]` 分别关闭空头基线卡死、尾部偏移串行与原子合并、以及 `runtime-registry.js` 注释同步。**全部已修复并验证**。
- **第 1 轮独立安全复审**（结论为不通过，`Blocker 1 / Important 4 / Nit 3`）
  - `SEC-01 [Blocker]`（`server/session-runtime.js:69`）探针子进程启动前补齐 `scrubInternalEnv(env)` 剥离 `PI_GUI_TOKEN` 及全部内部桥接凭据，并补充真实子进程回归断言。**已修复并验证**。
  - `SEC-02`–`SEC-05 [Important]` 与 `NIT-01`–`NIT-03 [Nit]` 分别收口探针缓存键与瞬态失败隔离、盘面下界、空账本与尾部偏移上限/串行化、`tests/modules.cjs` 对 `lib/` 转发层与 `public/` 纯模块的全面静态守卫、白名单日志事件 `bridge.request_failed` 与 `closeTimer.unref()`。**全部已修复并验证**。
- **第 2 轮独立功能复审**（结论为**通过**，`Blocker 0 / Important 0 / Nit 0 / Pre-existing 0`，复审只读实测 `modules.cjs` 131/131 与定向 4 套件 33/33）确认第 1 轮 7 项功能发现全部闭环且保护范围无损。
- **第 2 轮独立安全复审**（结论为不通过，`Blocker 0 / Important 3 / Nit 1`）确认第 1 轮主体修复到位，并新暴露 3 项重要问题与 1 项 Nit
  - `SEC2-01 [Important]`（`server/runtime-message-images.js:618,666`）将无基线并发初始化的 `lstat(real)`、文件身份/链接复核与 `initCap` 门控移入 `initPromise` 内部并以最新 `preStat.size` 初始化 `diskOffset`，新增并发膨胀回归。**已修复并验证**。
  - `SEC2-02 [Important]`（`server/session-runtime.js:71,844`）在 `spawnProcess` 与 `bridge_status: ready` 绑定当前活进程启动期文件指纹 `verifiedLaunchKey`，`probeEntriesSince()` 前后双向核对，原地升级或降级立即 fail-closed，新增原地升级回归。**已修复并验证**。
  - `SEC2-03 [Important]`（`tests/runtime-message-images.cjs:399,757`）查明两项 >96 MiB 真实子进程用例在 Windows 下耗时 21–26 秒超时的根因是夹具未设置独立 `PI_CODING_AGENT_DIR` 导致 `resolveByUuidAsync` 反复扫描用户真实 `~/.pi/agent/sessions`。为全部 4 个子进程用例隔离临时 `PI_CODING_AGENT_DIR`（未放宽 15 秒超时），耗时由 24–106 秒降至 5.2–15.4 秒并稳定全绿，同步闭环 `SEC-01` 真实子进程实测。**已修复并验证**。
  - `NIT2-01 [Nit]`（`server/runtime-message-images.js:388`）`indexAppendedLineOffsets` 尾部复核补齐 `afterStat.size < stat.size` 同 inode 截断拒收。**已修复并验证**。
- **第 3 轮独立安全复审（兼终验第 2 轮功能复审后的增量改动）**（结论为**通过**，`Blocker 0 / Important 0 / Nit 0 / Pre-existing 0`，复审只读实测 `modules.cjs` 131/131 与定向 4 套件 34/34）确认 `SEC2-01`–`SEC2-03`、`SEC-01` 端到端实测与 `NIT2-01` 全部闭环且无功能或安全回归。

### 隔离候选产物与桌面实测（对应提交 `b371ffd6`）

- 隔离构建命令使用锁定官方 ZIP 缓存 `PI_GUI_ELECTRON_ZIP_DIR`，执行 `npm run build:app -- --rebuild --output-root C:\Users\21022\AppData\Local\Temp\pi-conversation-final-r3-eafffec8`，未覆盖任何现有安装或仓库 `build/`、`dist-app/` 目录。
- 产物位置与 SHA-256
  - Electron 应用位于 `%TEMP%/pi-conversation-final-r3-eafffec8/dist-app/Pi GUI-win32-x64/Pi GUI.exe`（须保留完整目录），SHA-256 为 `d50ab7888dc632b2d1f42e311133bbfc46ac1e4014b9a0240c749c28685d02a5`。
  - 后端打包单文件位于 `%TEMP%/pi-conversation-final-r3-eafffec8/build/server.cjs`，SHA-256 为 `501e0422922c1880be68f5ef907c5d4bc6b7bb6082174a30d30b9c591355b0a1`。
  - SEA 可执行文件位于 `%TEMP%/pi-conversation-final-r3-eafffec8/build/Pi GUI.exe`（连同同级 `node_modules/`），SHA-256 为 `708f1472cad1e700734616875f5aa5e728de5c2b22e052a99c85a14d02168c18`。
- 打包验证结果
  - `node tests/attachments-packaged.cjs C:\Users\21022\AppData\Local\Temp\pi-conversation-final-r3-eafffec8` 实测 **38/38** 通过（证据 `%TEMP%/pi-attachments-packaged-kMW0kE`）。
  - `node tests/unified-session-runtime-electron.cjs --packaged --conversation-polish` 实测 **33/33** 通过（正常沙箱 Electron 44.4.3 + 真实 Pi 1.10.0 + 本地回环模型夹具，含首轮新会话双大图缩略、原图打开、文件链接、导航、思考动画、切会话清理与休眠历史恢复，无残留子进程，证据位于 `%TEMP%/pi-unified-runtime-3r0zjg/evidence/`）。

### 未验证项、剩余风险、结论与回滚

- 未验证项包括本机整包全量 `npm test`（本分支已有前置 canonical 跑批与已知环境/ACL 差异记录，按测试执行政策不重复执行无意义的本地全量穷举，待 PR CI 给出精确 head 全量证明）、非 Windows 平台（macOS/Linux）文件系统及 `O_NOFOLLOW` 实测、真实远端付费模型、以及本机 `1.10.0` 之外其他真实上游 Pi 发行版的实机行为。
- 剩余边界包括两点。单次实时会话若持续新追加超过 32 MiB（`MAX_LIVE_DELTA_BYTES * 2`）且此前从未触发尾部偏移索引，后续回看该窗口之前的实时旧图会按有界扫描预算 fail-closed 降级返回 `null`（休眠或重开会话后恢复完整流式索引）。若 Pi 在内存中尚未刷盘即构造单条超过 96 MiB 的极端响应，请求前盘面门控无法预见，仍由 `rpc-bridge` 既定 96 MiB 全局故障保护兜底。
- 交付状态为四项最终整改开发完成，模块依赖守卫（131/131）、受影响与相邻定向回归、三轮独立功能与安全复审（最终结论均为通过且零发现）及最新隔离 Electron/SEA 候选包桌面实测全部通过。按要求仅推送至现有 `fix/runtime-conversation-polish` 分支等待人工验收，不创建新 PR、不合并 `main`、不修改版本号、不打 Tag、不发布。
- 回滚方式无任何数据迁移或持久化 schema 变动，如需回退本轮最终整改，直接对行为提交 `b371ffd6eb4dde03af7cfaf3759cd2bbfeace283` 及本验收文档提交执行 `git revert` 并重建产物即可回到基线 `23738d18`。
