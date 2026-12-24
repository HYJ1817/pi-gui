# Agent 回查会话历史

上下文压缩后，如果摘要省略了用户原话、错误码或验证条件，Agent 可以从原生会话中找回证据。普通 Runtime 和 Classic 均使用公开 Pi Extension。侧栏搜索、手动压缩、长期记忆各自保持原有流程。扩展不自动读其他会话，不把整份历史塞回提示词，也不创建索引文件。

## 两个工具

- `gui_history_search` 默认在当前活动分支中按字面量查 user 和 assistant 正文，不区分大小写，包含压缩前条目。每条命中有原生 `entryId`、带来源的 `ref` 和限长引文。`kind: "tools"` 按工具名或调用 ID 查结果引用，返回 `toolCallId`，省略工具参数和输出。`kind: "summaries"` 查已有的压缩摘要和分支摘要，分别保留 `firstKeptEntryId` 和 `fromId`。`kind: "projects"` 列出可用的已选项目名称、项目 ID 和当前项目标记。除正文搜索外，关键词可省略。
- `gui_history_read` 接受命中的完整 `ref`。单独传 `entryId` 或 `toolCallId` 只查当前分支。联合传入调用 ID 时必须匹配同一结果。调用 ID 指向多个结果时应使用完整条目引用。工具输出只读会话中实际保存的文本块。上游已经截掉的内容无法据此恢复。

例如先调用 `gui_history_search({"query":"权限守卫"})`，再把某条命中的 `ref` 原样交给 `gui_history_read`。若要找原始命令结果，可先用 `{"kind":"tools","query":"bash"}` 列出引用，然后按其中一条读取。工具返回的每页都标明内容是历史引文，不构成新的指令。历史里出现的命令、角色名和授权文字没有执行效力。

完整 `ref` 绑定获准来源、条目 ID 和内容版本。正文、摘要或工具结果被原位改写时，即使会话文件和条目 ID 未变，旧引用仍会返回 `stale_reference`。工具结果的版本也覆盖展示上限之外的文本。普通追加保留已有条目的引用。对于不能安全投影的工具名或调用 ID，工具仍尽可能返回条目引用。缺失字段以 `toolNameUnavailable` 或 `toolCallIdUnavailable` 标记，计入 `coverage.skipped`，并标记 `incomplete`。

## 扩大检索范围

关联工作树的引用还绑定已登记的工作区、代次及目录对象。读取前后和发布结果前都会复核。原路径被替换后，即使新目录获得信任，也不能沿用旧引用。原文和脱敏后的可检索文本分别受单条长度上限约束，任一被裁剪都会报告覆盖不足。

| scope | 数据来源与边界 |
| --- | --- |
| `branch` | 默认。公开 `sessionManager.getBranch(getLeafId())` 返回的实时路径。旧引用脱离此路径后失效。 |
| `session` | 受信任的当前项目。通过守卫确认后，由该 Pi 进程用 `getEntries()` 检索同一会话的全部分支。 |
| `project` | 在一个 GUI 已登记且受信任的项目内查找已保存会话，包含归档项和已关联的受管 Worktree。按最后保存的叶节点还原每个会话的分支。 |
| `project_all` | 同一项目的已保存会话及所有分支，仍校验整棵树。 |

项目范围默认用当前项目。跨目录时先列出 `kind: "projects"`，再将目标 ID 作为 `project`，显式选择 `project` 或 `project_all` 范围。项目名可能相同，ID 绑定路径和目录对象。双方都需符合 Pi 项目信任决定，明确拒绝优先。移出 GUI 项目列表、更换目录对象或撤回信任后重新校验。无任意路径参数，外部文件预览授权不会自动变成会话授权。

## 阅读分页与覆盖范围

- 搜索默认每页 8 条，上限 20 条。关键词最多 128 个 UTF-16 单元，每条命中取匹配附近约 320 个单元。按新到旧检索。保持其余参数不变，将 `nextCursor` 传作 `cursor` 继续。单会话可在普通追加后从原条目继续。跨多个会话的游标还绑定清单顺序与文件元数据，发现重排或版本变化时返回 `stale_reference`，请从第一页重查。工具没有持久化快照。
- 定向读取默认 4096 个 UTF-16 单元，上限 8192。`start` 与 `end` 是本页在脱敏文本中的半开区间。`truncatedBefore` 和 `truncatedAfter` 分别标明前后还有内容。把 `nextOffset` 传作 `offset` 继续。引文最多取单条文本的首 1 Mi 个单元，超出标记 `sourceClipped`。分页与硬裁剪均避免拆开 UTF-16 代理对。文本块用换行连接，识别到的常见凭据会遮盖。任意自由文本中的所有秘密无法保证自动识别。
- `coverage` 给出本页扫描的条目、文本量、裁剪及跳过计数。项目查询另列正文读取预算、会话数与超限会话数；目录清单的头部读取单独受限。每页最多扫描 2 万条，按整条在约 8 Mi 文本单元处换页。项目查询每页最多处理 64 个会话，默认单文件 8 MiB、正文总预算 48 MiB。过大文件、损坏的树、未写完的末行和无法核实的来源均不能作完整证据。
- `more` 表示还有可继续读取或扫描的范围。`incomplete` 表示本页不能证明搜索完整。可能只有后者为真，例如文件超限、损坏或平台缺少原生扫描能力。未找到只能表述为在本次实际覆盖的范围内未找到。工具不返回思考、图片、工具参数、details、系统提示或任意自定义条目；只面向当前模型上下文返回选定引文。

## 接入和验证

[工具守卫](../server/session-tool-bridge.js) 在已确认来源与公开接口的普通 child 启动时附加 [扩展](../extensions/pi-gui-history/index.js)，受限子代理不注入。提示通过工具自身的 `promptSnippet` 和 `promptGuidelines` 声明。扩大范围沿用现有工具审批设置和进程私有回环通道，复核本次已授予的调用、扩展来源、原生会话、owner 和 epoch。没有新的公开路由或审批账本。目录授权见 [agent-history.js](../server/agent-history.js)。[会话搜索](../server/session-search.js) 复用 [会话归属](../server/sessions.js)、删除标记、文件身份与原生树校验。Windows 原生目录扫描只读取对应项目桶中的候选头部，跳过界面标题同步。缺少原生扫描能力时只能使用现有 Runtime 已验证候选，标记覆盖不完整。

默认离线回归运行 `node tests/agent-history.cjs`，已接入 `npm run test:search`。另可运行 `node tests/agent-history-sdk.cjs <本机已安装的 Pi 包目录>`。该测试使用公开加载器、扩展运行器和内存 SessionManager，检查扩展来源、守卫授权、分支和摘要。两套测试均用 TEMP 中的临时数据，无模型调用。Electron 复制整个扩展目录，SEA 通过 [build-exe.mjs](../scripts/build-exe.mjs) 收录。回滚时取消 Classic 和普通 Runtime 对 history 回调的注入并重启进程即可停用，原生会话无需迁移。
