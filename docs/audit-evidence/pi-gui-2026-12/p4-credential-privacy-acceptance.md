# P4 凭据安全与隐私边界验收

基线为 P3 合并后的 main `19da942bd731272f506f59e29e432e7b9c688f5e`。
[基线 CI 48802412184](https://github.com/HYJ1817/pi-gui/actions/runs/48802412184)
是 main push、第 1 次尝试，8 个 job 均成功。P3 PR HEAD `2add6b3e` 与基线树一致，
[P3 PR CI 48797057751](https://github.com/HYJ1817/pi-gui/actions/runs/48797057751)
亦为 8/8。产品修复为 `666bd506670204994f93d33c65f165b8d8f87782`，回归为
`fd5a9b4187c30f0fc3fa834777d4ed402893dff0`。最终完整 canonical 证明以本 PR
当前 HEAD 的 CI gate 为准，本地运行定向套件。

## 修复前后

| 范围 | 基线失败 | 修复后 |
| --- | --- | --- |
| F-08 CLI 参数 | `mcp-native.cjs` 的虚构凭据 URL 被接受，响应没有 `secret-input-unsupported` | 拒绝 URL userinfo、编码敏感查询、OAuth 片段、敏感参数后继值与内联值、明文 Authorization/Bearer。每次拒绝均为零次 runner 调用。正常 URL、普通参数、`${VAR}` 和 `bearerTokenEnvVar` 仍到达预期入口 |
| F-08 诊断投影 | 旧 CLI 失败路径取 stdout/stderr 或异常文本作为错误。list 的错误与提示也使用原文 | 独立注入 stdout、stderr、spawn 失败和抛出异常，结果仅含固定错误结构。Pi 返回非零退出码但附有合法列表时保留 connected、needs-auth 及数值退出码 |
| F-16 会话状态 | `provider-auth.cjs` 的 `get_state` 原样保留 TEST TEMP 路径 | TEMP、Windows 盘符、UNC 和 POSIX 路径的 `get_state` / `get_session_stats` 只公开 basename，保留会话 ID、统计与模型字段 |
| F-16 Bridge | `bridge-state-recovery.cjs` 在启动事件或重连快照中观察到 argv | 快照、状态 HTTP 和启动事件保留启动参数数量。受信重启仍收到真实会话路径。验证 SSE 回放、退休 run 迟到事件、重启确认失败与重试、切换及改名错误 |
| C-08 Files | `file-links-backend.cjs` 的工作区 metadata 断言失败，响应带有 `absolutePath` | 工作区 DTO 使用相对路径和身份。有效 token 搭配失效显式 root 仍拒绝。缺失、串作用域、撤销或文件身份改变的外部 grant 无法用于读取。撤销响应只带结果和授权 ID |

MCP 配置保存、导入和市场预览复用 [共享判定](../../../server/mcp-secrets.js)。
保留历史值的编辑操作由既有配置存储处理。Runtime 的真实 locator 继续用于服务端
身份见证、历史读和重启，公共响应按原 owner/generation 执行鉴权后投影。
Provider API Key 输入、OAuth、模型探索和连接测试继续由原有 Provider 入口处理。

## Files 调用链

| 端点 | 消费方及授权 | 路径契约 |
| --- | --- | --- |
| `GET /api/files` | Files 树，按会话和 workspace identity 定位 | 受控相对目录、相对条目和 opaque workspace id/generation |
| `GET /api/files/metadata` | 链接、文件面板和预览，校验 workspace token 或显式 root | 相对 `file.path`、`fileId`、大小和格式 |
| `GET /api/files/find` | 消息中裸文件名，按消息会话和显式 root 查找 | 相对路径候选 |
| `GET /api/files/search` | 文件预览工作台，验证根和工作区身份 | 相对路径匹配 |
| `GET /api/files/document` | 旧文本预览，检查工作区与文件身份 | 相对路径、文本或二进制状态 |
| `GET /api/files/asset`、`GET /api/files/content` | 图像、文件预览、下载；后端验证范围、类型和文件身份 | 受控字节。HTML 等内容使用各自类型策略 |
| `POST /api/files/open-target` | 显式打开、外部编辑、定位与复制完整路径，主进程继续核验 | 已授权目标的 canonical `absolutePath` 与 `fileId` |
| `GET /api/files/external/metadata`、`GET /api/files/external/document` | 外部标签页，校验 grant、会话、工作区和文件身份 | 授权后的 canonical `file.path` 用于预览，移除重复字段 |
| `GET /api/files/external/asset`、`GET /api/files/external/content` | 外部图片、预览与下载，读取前后复核 grant 和身份 | 受控字节 |
| `POST /api/files/external/open-target` | 显式原生动作，校验 grant 与文件类型 | 已授权目标的 canonical `absolutePath` |
| `GET /api/files/grants`、`POST /api/files/grants/revoke` | 当前会话的授权设置与撤销；长期存储及回滚由主进程私有 IPC 持有 | 列表只显示当前会话授权，撤销成功仅返回授权 ID 及结果 |

授权确认票据沿用现有过期机制。授权后的文件管理器定位、图片与下载和合法工具文件引用
继续走原有授权。运行时文件定位与授予范围未迁移。

## 定向验证与独立复审

- `npm run test:mcp` 8 个套件，共 452 项通过。config 45/45、manager 24/24、
  market 72/72、market-network 19/19、import 14/14、management-ui 41/41、
  native 206/206、生产路由 scoped-runtime 31/31。
- Classic/Runtime 定向通过。Bridge recovery 84/84、Runtime HTTP 18/18、
  Runtime refresh 15/15、Runtime SSE 14/14、sessions 139/139、session-search
  128/128（跳过 1）、diagnostics 15/15、modules 129/129、smoke 1347/1347。
  十个 guardian/RPC 子进程的并行集成 50/50。P1 收尾链通过，其中传输 47/47，
  真实会话继续写入时的读争用 9/9、296 条断言。
- Files terminal 115 项、file-links-backend 25 项、file-links-ui 51 项、
  external-files 20 项。独立 `npm run test:file-links` 9 个套件共 244 项，
  file-preview-backend 32 项、277 条断言。
- Provider auth 154/154、auth-runtime 98/98、OAuth 84/84。Provider management
  合并批次 384 通过、5 失败。五项均在本机凭据目录资格相关用例中，隔离重跑
  1/5 通过，余下 4 项在 P3 基线上同样失败（`config_unsafe`）。
  Auth rebuild 批次 80 通过、1 项超时重试失败。该用例单独在候选和基线各跑一次
  均为 1/1。不存在对供应商凭据存储代码或测试断言的调整。
- Logging 33、泄漏专项 7（跳过 1）、secret-state 9、client 8、UI 30，
  server-security 44/44。Canonical 校验 451 个 leaf，core 363、UI 28、
  security 28、native 10、faults 22。新增断言进入已有 canonical 套件。

MCP、F-16 与 Files 的独立功能及安全复审最终均为 **Blocker 0 / Important 0**。
首轮 MCP 发现的紧凑命名、编码与片段、引用上下文、非零退出列表兼容性及市场预览
已复核。状态复审核出的重命名错误投影已修复，并确认内部会话 locator 仍可用于权限判断。

## Windows 产物与正常沙箱

`npm run sync:preview` 后生成离线 fixtures，`npm run build:app -- --rebuild`
重建 Electron 与 SEA。Electron 可执行文件 SHA-256 为
`af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`，
包内 `server.cjs` SHA-256 为
`d9174c88e950075151c2e0eb108e6fc847982fc7e859ee851d219ded23f5c080`。
SEA 可执行文件 SHA-256 为
`5b6da88563981974cfee704cbcc213ea9f3423a75d2e1dbe08e1961c811aedf9`。

- SEA `npm run test:exe` 57/57；Electron `npm run test:app` 两次 26/27。
  真实 PTY 启动/子树测试返回 `fetch failed`，P3 产物复跑同一项同样失败。
- P4 专项使用生产打包 main/backend/preload/renderer、正常 Electron sandbox、
  隔离 TEMP 及虚构 Pi 响应，前后两个应用进程 **15/15**。实测 Classic 状态和
  SSE、Runtime HTTP、统计弹窗 basename、切换和重启历史。截图为实际 Electron
  渲染。测试退出后确认已拥有的子进程清理完成。
- 原有 `unified-session-runtime-electron --packaged` 首轮 6/7，
  首个会话未等到 owner 就绪。P3 产物 exercise 也是 6/7，卡在七会话建立阶段，
  未把两个失败归为同一根因。原有 preflight 在两份产物均为 6/8，未满足启动时只读
  历史断言。空会话完整专项在候选为 12 项通过，后续的只读历史模型控件断言失败。
  P4 专项证据仅覆盖上述 15 项。

Windows 以外的平台、真实商业供应商和真实用户目录未纳入本地验证。
原审计其余条件性风险见 [证据索引](evidence-index.md)。回退本 PR 的文档、回归和产品
提交后重建产物即可回滚，本次无需数据迁移。
