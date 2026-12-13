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
