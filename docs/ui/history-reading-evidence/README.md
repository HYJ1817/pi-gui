# P3 历史阅读证据

本目录保存原 P3 改动及 `6b52482f` 后续修复的离线证据。所有 UI 证据来自临时 fixture，未读取或写入用户真实项目和真实会话。

## 证据索引

| 文件 | 内容 |
| --- | --- |
| [electron-review-summary.json](electron-review-summary.json) | 修复后 25 组、113 个场景和重启专项 4 个场景全部通过，含新增场景的阶段数据与源码哈希 |
| [electron-proof-timeout-summary.json](electron-proof-timeout-summary.json) | 超时复验 28 组、119 个场景和重启专项 4 个场景，含失败尝试、分支请求顺序和源码哈希 |
| [electron-return-latest-summary.json](electron-return-latest-summary.json) | 返回最新竞态复验 29 组、123 个场景和重启专项 4 个场景，含实际点击、迟到响应和源码哈希 |
| [electron-saved-branch-catchup-summary.json](electron-saved-branch-catchup-summary.json) | 分支重新对齐复验 30 组、125 个场景和重启专项 4 个场景，含实际点击、读取顺序和源码哈希 |
| [electron-alignment-expiry-summary.json](electron-alignment-expiry-summary.json) | 对齐后重连和后端换代复验 31 组、129 个场景和重启专项 4 个场景，含请求顺序、按钮状态、页范围和源码哈希 |
| [electron-recent-alignment-summary.json](electron-recent-alignment-summary.json) | 近期搜索快照与磁盘回退复验 33 组、133 个场景和重启专项 4 个场景，含当前磁盘重读、禁用入口、实际点击和源码哈希 |
| [feedback-review-summary.json](feedback-review-summary.json) | 沙箱 Electron 浅色与深色各验证一次，含[空白回复与终端信号](feedback-light.png)和[快捷键录制提示](shortcut-dark.png) |
| [electron-final-report.json](electron-final-report.json) | 原提交的 Electron 主矩阵，23 个分组、105 个场景全部通过 |
| [electron-restart-report.json](electron-restart-report.json) | Electron 重启与排队输入专项，4 个场景全部通过 |
| [electron-integrated-report.json](electron-integrated-report.json) | 早期集成矩阵 |
| [electron-first-pass-report.json](electron-first-pass-report.json) | 第一轮 Electron 矩阵 |
| [scroll-baseline-report.json](scroll-baseline-report.json) | 修复前滚动实验报告 |
| [scroll-baseline-metrics.json](scroll-baseline-metrics.json) | 修复前滚动采样 |
| [film-baseline-report.json](film-baseline-report.json) | 修复前原速离线录像报告 |
| [film-integrated-report.json](film-integrated-report.json) | 修复后原速离线录像报告 |
| [film-baseline-wc1.webm](film-baseline-wc1.webm) | 修复前原速录像 |
| [film-integrated-wc1.webm](film-integrated-wc1.webm) | 修复后原速录像 |
| [revision-branch-final.json](revision-branch-final.json) | 当前源码复跑的 6 组分支归属实验 |
| [revision-branch-baseline.json](revision-branch-baseline.json) | 基线分支归属实验对照 |
| [scroll-sustain-metrics.json](scroll-sustain-metrics.json) | 连续长消息增长后的滚动校正采样 |
| [scroll-dpr-metrics.json](scroll-dpr-metrics.json) | DPR 1.0/1.5 切会话位置采样 |
| [queue-candidate.json](queue-candidate.json) | SIGTERM 后排队与暂存输入 Electron 证据 |
| [blank-candidate.json](blank-candidate.json) | 纯空白回复 Electron 证据 |

## 代表性截图

复验覆盖[窄窗搜索定位](narrow-light-en-search-match.png)、[返回当前会话](narrow-dark-zh-search-latest.png)、[换代后重新核对的第二页](narrow-dark-zh-handoff-fork-fork.png)和[分叉后的最后一页](wide-light-zh-handoff-fork-tail.png)。

分支核对超时覆盖[只读快照回退](narrow-light-en-proof-timeout-saved.png)、[保留实时分支正文](narrow-dark-zh-fork-proof-timeout-retained.png)和[保留已核对分支的历史页面](narrow-dark-zh-rechecked-fork-timeout-retained.png)。

竞态复验记录迟到响应后仍停留在[实时正文](narrow-light-en-exit-title-reopen-live-late.png)或[已核对的末页快照](narrow-dark-zh-exit-title-reopen-snapshot-late.png)。

分支重新对齐后，流式回复期间的「查看更早的消息」入口在[英文浅色](narrow-light-en-saved-branch-catchup-available.png)和[中文深色](narrow-dark-zh-saved-branch-catchup-available.png)均可点击。点击后呈现[英文只读历史页](narrow-light-en-saved-branch-catchup-opened.png)和[中文只读历史页](narrow-dark-zh-saved-branch-catchup-opened.png)。

若随后发生[断线重连](narrow-light-en-expired-reconnect-waiting.png)或[后端换代](narrow-dark-zh-expired-backend-waiting.png)，入口提示等待空闲。此时磁盘已回到 A。空闲后打开历史并翻页，[英文浅色](narrow-light-en-expired-reconnect-active.png)和[中文深色](narrow-dark-zh-expired-backend-active.png)均显示活动分支 B 的第二页。

近期搜索先读到分支 B、随后磁盘回到 A 时，[英文浅色](narrow-light-en-recent-alignment-available.png)和[中文深色](narrow-dark-zh-recent-alignment-opened.png)记录重新核对后仍可安全阅读的活动分支历史。回退后的流式状态分别见[英文浅色](narrow-light-en-reverted-alignment-waiting.png)和[中文深色](narrow-dark-zh-reverted-alignment-waiting.png)，入口提示空闲后可查看；空闲核对时仍显示[英文浅色活动页](narrow-light-en-reverted-alignment-active.png)和[中文深色活动页](narrow-dark-zh-reverted-alignment-active.png)，翻页继续落在 B020–B039。

截图覆盖稳定翻页、恢复中阅读、公共前缀后分叉、A→B→A、迟到响应、流式增长、长消息、失败重试、重启期间保留排队输入，以及窄窗中英文状态。当前代表性文件包括 `wide-light-zh-stable-next.png`、`wide-light-zh-recovery-reading.png`、`wide-light-zh-shared-prefix-fork.png`、`wide-light-zh-continuous-long.png`、`wide-light-zh-stream-growth.png`、`narrow-light-en-retry-failed.png`、`narrow-light-en-dormant-early-after.png`、`wide-light-zh-hold-pending.png` 和 `wide-light-zh-hold-end.png`。文件名中的 `wide` 或 `narrow` 表示视口，`light` 或 `dark` 表示主题，`zh` 或 `en` 表示语言。

## 运行条件

- Windows 10.0.26300，x64，Electron 44.4.3，Chromium 152.0.7977.130
- 真实 Electron renderer，sandbox 开启，GPU 关闭，background throttling 关闭
- 320 条历史与 6 条短历史。普通会话用 `kind: project`、`workspaceId: main`。4 个 `worktreeFile` 场景用 `kind: worktree`、`workspaceId: feature`
- 使用正常输入事件检查滚轮、键盘、分页按钮、返回最新、失败重试、复制焦点和会话切换

## 阅读方式

完整结论和测试命令见 [P3 历史阅读验收](../../history-reading-acceptance.md)。截图只证明对应场景的实际渲染状态，不能单独替代行为数据和代码审查。
