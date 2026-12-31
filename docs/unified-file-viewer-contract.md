# 统一文件查看器：实施契约

初始阶段基线 `032b96659faee5d2a1252fbb744b2da4c5f3ef3d`；2026-11-25 最终整改比较基线为 `78ca4dcb9dd3e4293e9dcb0f7507a0a6d51d7d5d`。本文件协调模块边界，不另立授权系统。第一阶段 `file-links.md` 的授权、对象身份、撤销与外部打开策略保持权威。预览默认只读。应用内保存仅限下文约定的工作区文本编辑。当前 Surface 合同见 [work-surfaces.md](work-surfaces.md#当前右栏工作区2026-11-25-最终整改)，证据与未验证边界见 [最终整改验收](surface-final-acceptance.md)。

## 状态与入口

`public/ui/secondary-surface.js` 持有外层工具 tabs、有序描述符与可见性投影；`right-pane.js` 持有公共几何、最大化与聊天 inert/focus，Files 不维护私有全屏状态。`public/files-panel.js` 持有文件层的工作区令牌、会话级 tabs、顺序、右侧树、布局与活动文件；`public/file-preview/index.js` 持有单个当前预览的加载和释放。两层不复制 active-file owner。标签只保存有界请求描述及阅读状态，不长期缓存文档字节或原始内容。切换到其它工具或隐藏右栏时保存阅读状态并释放重预览；返回时重新校验并恢复，不自动播放媒体。工作区/会话切换、关闭、撤销均释放当前预览。恢复必须重新元数据/对象身份校验；不在 localStorage 保存 grant id/附件字节，外部授权标签不跨重启恢复。

入口统一调用 `openFileReference(request)`，请求沿用 `{path,name,cwd,conversationId,fileId,workspace,generation,external,grantId,line,column,endLine,endColumn,bytes}`。附件额外允许 `{source:'attachment',file:File,name,size,attachmentId}`，只读取该 File；禁止将附件绝对 path 当成授权工作区文件。附件业务/视觉不重构。

### 同一窗口刷新文件标签

原生会话按目录、会话和原生会话 ID 恢复。首发前，只有后端已登记、身份完整的项目草稿才可在当前窗口的 sessionStorage 保存导航记录，按后端实例、项目、工作区及代次、目录和会话隔离。身份未确认或草稿不可用时不恢复。草稿记录不含查找文本或归档成员导航。

文件树首次返回前再次刷新，保留待恢复的标签。用户已关闭的标签不再补回，当前选择和顺序优先。活动项仅引用可保存的工作区标签，外部文件、授权、附件、归档成员及常见敏感路径（如 .env、.ssh、auth.json）不随标签恢复。激活时以原 fileId 重新核对元数据，失败时不读取替换文件，也不申请授权。

### 工作区文本编辑

工作区 `text` / `markdown` 文件的元数据含 `editWorkspace` 时，预览工具栏显示「编辑」。外部授权文件、附件和压缩包成员只读。`POST /api/files/edit` 按原会话、工作区、代次、相对路径和 `fileId` 重新校验，返回正文、签名版本 `revision` 和 `maxBytes`。打开失败时保留原预览。平台和路径限制见[文件面板安全边界](security.md#文件面板与工作区文本编辑)。

原文件与保存后字节均限 256 KiB，含 UTF-8 BOM 和换行。严格解码 UTF-8，仅把首个 BOM 视为编码标记，后续 BOM 作为正文保留。编辑框统一用 LF，保存恢复原 BOM 和 LF 或 CRLF，无换行的文件新增换行时用 LF。末尾是否换行由草稿决定。读取拒绝混合换行和孤立 CR，提交拒绝 CR 和未配对的代理字符，读写均拒绝 NUL。

点击「保存」或按 Ctrl/Cmd+S 后，用户确认覆盖目标，编辑器才向 `POST /api/files/save` 提交原身份、`revision`、`content` 和 `confirmed: true`。成功后 `onSaved(file)` 更新原标签的文件身份、大小及预览。失败时保留草稿和错误提示，保存结果未知时先核对磁盘内容。

草稿只在内存中按工作区、代次、会话和相对路径隔离。放弃未保存的更改须确认。发生冲突或重开时 `fileId`、`revision` 任一变化，旧草稿只供查看和复制。用户确认「载入磁盘版本」并成功重读元数据和正文后，才能基于新版本编辑。

可见预览重新核对文件身份时，文件被替换或删除会立即撤下旧预览与文件操作。同一工作区内未保存的编辑仍可复制，不再允许覆盖；已确认并提交的保存等待原回执，成功后改用返回的新文件身份。切换会话、工作区失效或访问被撤销时，编辑器随原预览一起关闭。

## 预览接口（所有实现共同遵守）

`mountFilePreview(host, request, options={})` 从 `public/file-preview/index.js` 导出，**同步**返回 `{ready:Promise, dispose(), getState()}`。options 包括 `{toolbar:HTMLElement, state:Object, transport:Object, onMetadata(file), onOpen(request), onSaved(file)}`。面板切换前通过 getState 保存，再 dispose，过期 ready 不得写回。

注册表按扩展名选择懒加载插件，但实际字节头/格式校验是独立门控，不把扩展名当真。插件 `export async function mount(ctx)` 返回 `{dispose?(),getState?()}`。

ctx：
- `host` 内容容器；`toolbar` 当前格式专用工具区域（不是全局操作堆叠）。
- `request` 不可跨 owner 变更的请求；`meta` `{name,path,bytes,fileId,...}`。
- `state` 上次插件阅读位置，默认 `{}`。
- `access.bytes(maxBytes)` → Promise<Uint8Array>，读取统一受控接口；`access.text(maxBytes)` → Promise<string>（UTF-8/BOM UTF-16/GB18030 安全降级）；`access.url()` → 受控媒体 URL。附件 url 只来自自身 File 的 ObjectURL。
- `resources.signal`；`resources.isCurrent()`；`resources.own(disposer)`；`resources.url(blob)` 创建且托管 ObjectURL。资源不跨预览实例共享。
- `open(request)` 文档相对文件链接委托统一入口；`error(message)` 简短统一降级。

公共 UI 辅助为 `public/file-preview/common.js`：`node(tag,className,text)`、`button(label,handler,{icon,title}={})`、`searchControl(toolbar,onSearch)`（返回 input）、`formatBytes`、`toolbarMenu(ctx,items,options)`。编码、复制、公式等低频阅读动作复用公共 action-menu，过期/已关闭菜单不能执行旧实例动作；不得保留隐藏旧控件作为第二入口。插件可直接使用公共 `.icon-btn` / `.btn.ghost.tiny` / `.ds-input`，只使用现有 Token。格式相关样式在 `public/file-preview/preview.css`；主面板样式在既有文件面板 CSS 所有者。插件负责人可增加自己的按需样式文件，但不得写共同 preview.css。

插件路径与责任：
- `text.js`、`markdown.js`、`html.js`、`pdf.js`：主代理。
- `office.js`、`office-worker.js` 及 office 私有模块：Office 实施代理；导出 mount，根据 ext 分流 DOCX/XLSX/CSV/TSV/PPTX。
- `image.js`、`media.js`、`archive.js`、`zip-policy.js`：媒体/压缩包代理。zip-policy 导出 `inspectZip(bytes,options={})`，返回 `{entries,read(name,maxBytes)}`；entries 包括 `{name,size,compressedSize,directory}`，拒绝路径穿越/设备名/符号链接/加密/异常头/超条目/比例/总解压预算；read 使用有界流解压并校验实际大小。

重模块只在打开对应类型后动态 import。Office/PDF 解析不得在 Electron main 执行。Worker 必须有超时与 terminate；所有库从本地 vendor 加载，无 CDN，无运行时在线服务。

PPTX 已移除 `pptx-preview@1.0.7` 及其独占依赖/预打包代码，改由本仓库 `pptx-model.js` / `pptx-shapes.js` 进行有界 OOXML→模型→SVG/DOM 投影，实际绘制文本、基础形状、嵌入图片和页尺寸；分页、缩放/适配与阅读状态沿用预览接口。渲染位于 opaque `allow-scripts` iframe，无 same-origin/app bridge；不运行文档脚本、宏、外部关系资源。动画、SmartArt、高级图表、母版/主题全保真和嵌入媒体不在此基础投影能力内，不能宣称等同 PowerPoint。依赖与实际产物许可结论由独立审查和 vendor 来源清单证明，不以移除 warning 代替。

## 后端增量（只扩展现有 files owner）

新增 `GET /api/files/content` 与 `/api/files/external/content`，保留第一阶段 document/asset 等接口及行为，避免破坏旧消费者。query 沿用 metadata 的身份字段；workspace content 必须 fileId，external content 在已有 grant 基础上还需文件对象 token（元数据 fileId）以防目录授权下标签内容被替换。metadata 返回可用于内容读取的 fileId、bytes/name。可带 `conversation` query，为原生 media URL 明确 owner；用同一 scopeForRequest 解析，不允许客户端指定真实 root。若 header/query 不一致拒绝。

所有内容读均重新 lexical/realpath/lstat/O_NOFOLLOW/fstat/读后对象及scope/grant复核。响应与已检查的文件头有重叠时，发送前还要比对重叠字节。即使文件大小、时间戳未变，内容不符也会返回 409。此检查只覆盖文件头与本次读取的交集。JSON/错误不回显原始解析 payload。支持单个合法 Range，限制每次响应至8MiB（媒体可以多个Range逐步读取）；Range为206/416有真实Content-Range。不因Range放大可访问路径。非媒体全读取限额由格式策略决定；拒绝可执行 magic伪装为文档/图片/媒体。危险HTML/SVG不可作为可信DOM载入，字节接口带nosniff/no-store/attachment+CSP，不允许任意顶层脚本执行。

文件树和输入框 `@` 补全共用 `/api/files/search?q=...`，只搜索工作区内的文件名和相对路径，不读正文，不扫外部授权目录。最多访问 4000 项，深度上限 8，最多返回 100 个结果。隐藏项显式控制。

每次搜索先解析工作区并验证请求绑定。遍历时检查请求是否已断开、原根目录对象及路径安全性。每处理 32 个目录或 128 个条目（先到者）重新解析作用域，返回前再核实会话、工作区、代次和根目录对象。撤权或身份变化在复核时终止搜索并丢弃本次结果。复核按遍历量触发，不保证实时感知撤权，不跨请求缓存授权。进程内回归可单独运行 `node tests/file-preview-search.cjs`。

兼容字段 `truncated` 表示搜索不完整或结果超出上限；仅当有界扫描确实遇到第 101 个匹配项才置 `moreMatches` 并提示只显示前 100 项。深度、扫描预算或目录不可读导致的部分搜索按已显示的匹配数提示，未找到不等于确认零结果。

文件面板对 list、search、metadata 显式传 `links=metadata`。列表和搜索中的 `type: 'symlink'` 只表示链接本身，没有目标字节、目录展开或目标授权。由同一 metadata 入口校验链接；Files 显示非交互的链接提示，只有链接自身的对象标识可随标签恢复，目标路径不持久化。详见[文件面板与工作区文本编辑](security.md#文件面板与工作区文本编辑)。

后端实施代理拥有 server/files.js、新增 lib/file-preview-*.js 叶子、相关专用tests；不改api.js/package.json/构建脚本（交主代理）。可不修改第一阶段grant账本；需要时报告接口原因。

## 分工与集成约束

- 面板UI代理拥有 files-panel.js、public/work-surfaces.css 中文件面板块（核对实际归属）、新增 files-* UI子模块与相关专用tests；不得实现格式分支，只调 mountFilePreview。
- Office代理拥有 Office插件/worker/私有CSS/tests；不改 package.json/lock或shared common/registry。
- 媒体压缩包代理拥有image/media/archive/zip-policy与私有CSS/tests；不改shared文件。
- 主代理拥有 registry/common/access、轻格式/PDF、api.js、最小入口适配、公共preview.css、依赖与vendor/构建、fixture/桌面验收与最终报告。

需要接口差异先在报告中说明，不能另建授权/复制renderer。各代理直接在本worktree负责路径内实现，不commit/push，不创建子代理。
