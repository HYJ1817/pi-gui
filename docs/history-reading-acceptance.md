# P3 历史阅读体验与恢复可靠性验收报告

## 结论

当前工作区为 `C:\pi-GUI`，分支 `fix/history-reading-p3`，基线 HEAD 为 `73de90e4dbf6a0d23dd05b36ece3db4f56f22d1b`。P3 源码、定向回归和真实 Electron fixture 验收已经完成，改动仍处于未提交、未推送、未合并、未发版状态。

本轮没有运行 `npm test`，也没有用等价全量分组替代它。所有写盘测试均使用临时 fixture，没有对真实项目或真实会话做写操作。

## 实际发现

1. 恢复期间历史分页请求被恢复流程拦截，按钮仍可见但分页没有有效结果。历史证据为稳定状态 `4/4`，恢复状态 `0/4`。
2. 只依赖会话 ID、文件、正文、分支计数或公共前缀无法证明页面仍属于当前分支。前 20 条相同而第 21 条分叉，以及同文不同原生节点，都能让旧页面错误保留操作权限。
3. 运行实例换代、A→B→A 和旧响应迟到时，旧请求可能重新写入当前页面。
4. 流式增长、工具展开、字体重排和长消息布局变化会改变真实高度。修复前连续追加出现约 `766–800ms` 停顿，末步约 `925–1396px`，切换会话出现 `+56/+66px` 偏移。
5. 空白最终快照可能覆盖已显示的非空流式正文。Classic 的失败状态和 Runtime 的空白正文也缺少一致的可见反馈。
6. 排队输入、暂存卡、重启确认和成功重发后的精确退役存在相邻回归风险。

## 已完成修复

- 增加 `branch-history` 显式复核路径，服务端核对 owner、工作区身份、运行实例、运行代次、活动分支、cursor、文件身份、文件预算、原生状态和活动末节点。
- 为历史页面绑定生命周期和请求身份。迟到响应、旧运行实例和旧会话选择不能重新取得当前页面权限。
- 恢复期间保留已读到的只读内容，冻结翻页和执行操作，提供返回最新、重试和重新核对入口。分支确认失败会撤销旧页面，分支确认成功后只显示当前分支。
- 翻页使用连续窗口和边界校验，拒绝重复、遗漏、错序、内部缺口和错误公共前缀。正常追加不会误判成分支切换。
- 阅读位置保存消息锚点、正文块序号和像素偏移。恢复、刷新、翻页、会话切换、工具展开、流式增长和字体重排按真实布局校正。用户上翻后不再自动抢回底部，主动回底后恢复正常跟随。
- 切会话时取消旧的平滑滚动和旧布局观察，待新页面首次布局完成后再校正，消除残帧偏移。
- 保留 Runtime Registry、原生历史、消息回退、附件和正常并发能力，没有增加第二套会话状态系统。
- 修复空白最终快照覆盖非空流式正文的问题，并为纯空白回复保留可见的轻量提示。
- 修复 SIGTERM 后排队输入保留、暂存卡确认退役、排队到期重启确认和 P2 相关回归。

## 修复前后实测对照

### 历史分页与分支归属

| 场景 | 修复前历史证据 | 当前 Electron 实测 |
| --- | ---: | ---: |
| 稳定状态分页 | 4/4 | 4/4 |
| 恢复中分页 | 0/4 | 4/4 |
| 修订号保持 | 8/8 | 8/8 |
| 仅推进修订号 | 0/8 | 8/8 |
| 最终 Electron 主矩阵 | 未建立 | 105/105 |
| Electron 重启与排队专项 | 未建立 | 4/4 |

主矩阵覆盖 320 条长历史、短历史、普通会话、恢复中分页、连续分页、失败重试、迟到响应、正常追加、同文不同节点、前 20 条相同第 21 条分叉、运行实例换代、后端换代（同会话、同代次）、A→B→A 两种响应顺序、流式增长、工具记录、字体重排、复制焦点和用户主动上翻。

### 阅读位置

修复前离线滚动实验记录了连续追加约 `766–800ms` 停顿和末步约 `925–1396px`。修复后 48 批、每批 5 行的长消息压力实验中，最大校正约 `158px`，末步约 `1px`，停顿约 `47ms`，最终距底为 `0`。DPR 1.0 和 1.5 的 A→B 切换复测为 `6/6` 零偏差，首次上翻为 `4/4` 有效。

## 定向测试结果

| 测试 | 结果 |
| --- | ---: |
| `ui2-classic.cjs` | 69/69 |
| `session-ux-phase2.cjs` | 137/137 |
| `session-ux-p5-runtime-recovery.cjs` | 86/86 |
| `runtime-store.cjs` | 145/145 |
| `session-ux-p5-recovery.cjs` | 14/14 |
| `runtime-conversation.cjs` | 513/513 |
| `runtime-http.cjs` | 40/40 |
| `runtime-message-images.cjs` | 13/13 |
| `runtime-draft.cjs` | 82/82 |
| `runtime-feedback.cjs` | 55/55 |
| `model-fallback.cjs` | 99/99 |
| `bridge-state-recovery.cjs` | 223/223 |
| `runtime-restart-impact.cjs` | 13/13 |

## 真实渲染验收

主报告为 [electron-final-report.json](ui/history-reading-evidence/electron-final-report.json)，生成于 `2026-12-27T13:04:28.154Z`，当前 HEAD 为 `73de90e4dbf6a0d23dd05b36ece3db4f56f22d1b`。报告中的 21 个分组、105 个场景全部通过，`errors` 为空，`blocked` 为 `0`，sandbox 为 `true`，窗口保持隐藏且渲染器已释放。

重启专项为 [electron-restart-report.json](ui/history-reading-evidence/electron-restart-report.json)，4 个场景全部通过，同样没有错误或被拦截请求。

代表性截图、修复前后滚动数据和原速录像位于 [history-reading-evidence](ui/history-reading-evidence/README.md)。

## 独立审查与异常恢复

第一轮独立审查发现 1 个 Blocker、3 个 Important、1 个 Nit 和 1 个 Pre-existing。已修复项包括 P5 恢复适配器字段透传、分支确认失败后的旧页撤销、返回最新意图保留、图表拆分后的正文块选区恢复、A→B→A 旧搜索响应隔离，以及普通会话和工作树 Electron 覆盖边界。

第二轮复审发现的 7 个 Important 和附件展开问题均已修复，并以 P3 定向回归和 Electron 场景复核。随后 Codex GPT-6.3 Astra 只读复审提取的 P3 用例为 28/28，未发现新的 Blocker、Important 或 Nit。最新后端换代小修完成后，艾派独立只读复审结论为通过，Blocker 0、Important 0、Nit 0、Pre-existing 0。复审确认历史分页、A→B→A、分支读取、资源权限、后端换代和阅读位置保护没有新的可证实问题。

异常恢复回归覆盖读取失败、超预算、超时、断线、运行实例换代、公共祖先后分叉、同文不同节点、磁盘末节点不同、工作树历史、附件图片、工具摘要、排队输入、暂存输入、停止、审批和重启确认。全部列出的定向测试通过。

## 仍有限制或未验证项

- 未运行完整 `npm test`，也未运行等价全量分组。
- 未连接真实 Pi、真实账号或真实 SSE。Electron 使用离线临时 fixture 和拦截的本地协议响应。
- Electron 渲染矩阵覆盖普通会话 `kind: project`、`workspaceId: main`。工作树历史由 HTTP、jsdom 和定向回归覆盖，没有把工作树写成 Electron 真实渲染结论。
- 未运行远端 CI。当前改动仍未提交、未推送、未合并、未发版。

## 复核入口

- [历史阅读实现](../public/runtime-history-reading.js)
- [Runtime 会话界面](../public/runtime-conversation.js)
- [阅读位置模块](../public/reading-position.js)
- [P3 Electron 证据索引](ui/history-reading-evidence/README.md)


