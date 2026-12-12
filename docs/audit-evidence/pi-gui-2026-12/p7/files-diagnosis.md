# Files 真实打包失败诊断（进行中）

首次原驱动失败：`file-preview-restaged.log`，证据 `pi-preview-packaged-duKJoK/evidence/desktop.json`。正常 sandbox 主进程/preload/backend 校验通过，tree-text-reference 在 real-tree 超时，后续统一看见 Launcher；未据此自动归因 Files 产品缺陷。

纯 TEMP 观察 bootstrap 诊断：`file-preview-diagnostic-main.cjs` 与 `file-preview-diagnostic-runner.cjs`，产物 public 与生产模块未改字节，未关 sandbox/CDP，保留原故障断言。证据 `pi-preview-packaged-vaxo5q/evidence`：目录 GET 200、entries=23；metadata 200、content 206；树文本、虚拟化、搜索、范围引用、剪贴板断言先通过。性能时序不同使原先 real-tree 失败后移，但仍观察到同一 scope 变化根因。

16972 ms：`pi-gui:git-scope`，Api scope 由 null 变为普通会话 UUID；secondary scope 从 classic/cwd/session 变为普通会话/workspace/session，manager 按身份边界退役 Files 并呈现 Launcher。下一行旧 `.fp-line-input` 为 null，抛 `Cannot set properties of null (setting 'value')`。first-error.json、files-diagnostic.jsonl、renderer-console.jsonl 保留。

生产启动代码：app.js loadStatus → projectsLoaded/recoverRuntimes → openProjectConversation（启动自动选择），驱动只等待 Classic 已连接和 legacyOwner.backendInstance 就开始 Files，因此与合法自动导航争用。manager 的退休与 Files 的 currentIdentity/onContext 保护工作正常。

第二轮 TEMP 等 ordinary backend registry/renderer 匹配：合法新草稿是 dormant、nativeSessionId=null、owner=null，不应强制等活 runtime owner。scope 固定后 tree/read/search 正常；原 open helper 未传 conversationId，生产 Files 正确拒绝 null wanted vs runtime conversationId，range-reference 原断言超时。原场景还将 authored message 放 Classic #stream、使用 Classic S.attachments；证明这套旧场景语义是 Classic，不能仅等 ordinary 后继续声称全套 Runtime。

主代理明确批准的最小测试适配：先读 backend registry 并核对 renderer selected conversation/workspace/session/owner 一致，等待自动选择完成；然后调用生产 showChat 导航回 Classic（正常 workspace-view handler 清 scope），核对 Api scope=null、workspaceView=chat、Classic runtimeId/bridgeInstance、runtimeGeneration/run、owner/state session 一致后，执行原全套 Classic 格式/授权/布局断言。保留 >=3 真实进程家族与退出身份断言。Runtime Files 另由 triple V3 专项证明，不宣称这套通过 Runtime。

适配 TEMP 待跑：`file-preview-classic-main.cjs` / `file-preview-classic-runner.cjs`。第一次被准确 public byte identity conversation-nav.js 前置拒绝（另组生产文件正在变化而构建尚旧），日志 `file-preview-classic.log`、`pi-preview-packaged-OrfeBN/evidence`。未绕过校验，等待最终重建。

最终处置（2026-12-12）：仅修改三个测试文件 `tests/file-preview-packaged.cjs`、`tests/fixtures/file-preview-packaged-main.cjs`、`tests/fixtures/surface-final-scenarios.cjs`。

- ensureClassicScope 集中观察启动普通会话与 backend Registry / renderer conversation、workspace、nativeSessionId、owner 一致（null draft owner/session 是合法同值，不假造 ready）；经生产 showChat 导航返回 Classic，再以状态 API 核对完整 Classic owner、bridge/runtime run、cwd、session 一致。未直接设 scope、注入 owner 或修改生产 state。
- 首次开始与真实 renderer reload 后复用相同 ready 条件，不添加固定 sleep、不延长格式/布局超时、不切掉授权或失败断言。notes/desktop/summary 明确整套 Classic；Runtime Files 仍由独立 triple V3 记账。原进程家族 >=3 与身份清理断言保留。
- TEMP 全套 `file-preview-classic2.log`：132/132，public 746，residual 0，证据 `pi-preview-packaged-NKNd9N/evidence`。
- 最终仓库正式命令 `node tests/file-preview-packaged.cjs`：132/132，失败 0、跳过 0、退出 0，public 746，实际进程家族与清理计数见 `pi-preview-packaged-MJDvfo/evidence/summary.json`，residual 0。日志 `file-preview-ready-green.log`。所有生产 public/module 字节运行前后相同，正常 sandbox、无 CDP。
- 三个文件 `node --check` 均退出 0，`git diff --check` 通过。补丁 `files-ready.patch`。

未改变任何生产文件。此次确认测试适配问题，无新增 Files 产品 Important/Blocker。未将本运行称作 Runtime 同套通过、原始 manifest 零观察器启动、外部授权原生对话框、安装升级、长期内存或其他 OS 资格。
