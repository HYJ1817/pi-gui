# P3 历史阅读证据

本目录保存基于 HEAD `73de90e4dbf6a0d23dd05b36ece3db4f56f22d1b`、并包含未提交 P3 工作区改动的可复核证据。所有 UI 证据来自临时 fixture，未读取或写入用户真实项目和真实会话。

## 证据索引

| 文件 | 内容 |
| --- | --- |
| [electron-final-report.json](electron-final-report.json) | 当前 Electron 主矩阵，21 个分组、105 个场景全部通过 |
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

截图覆盖稳定翻页、恢复中阅读、公共前缀后分叉、A→B→A、迟到响应、流式增长、长消息、失败重试、重启期间保留排队输入，以及窄窗中英文状态。当前代表性文件包括 `wide-light-zh-stable-next.png`、`wide-light-zh-recovery-reading.png`、`wide-light-zh-shared-prefix-fork.png`、`wide-light-zh-continuous-long.png`、`wide-light-zh-stream-growth.png`、`narrow-light-en-retry-failed.png`、`narrow-light-en-dormant-early-after.png`、`wide-light-zh-hold-pending.png` 和 `wide-light-zh-hold-end.png`。文件名中的 `wide` 或 `narrow` 表示视口，`light` 或 `dark` 表示主题，`zh` 或 `en` 表示语言。

## 运行条件

- Windows 10.0.26300，x64，Electron 44.4.3，Chromium 152.0.7977.130
- 真实 Electron renderer，sandbox 开启，GPU 关闭，background throttling 关闭
- 320 条历史与 6 条短历史。Electron fixture 实际渲染的是 `kind: project`、`workspaceId: main` 的普通会话。工作树路径由 HTTP、jsdom 和定向回归覆盖，未计入普通会话 Electron 结论
- 使用正常输入事件检查滚轮、键盘、分页按钮、返回最新、失败重试、复制焦点和会话切换

## 阅读方式

完整结论和测试命令见 [P3 历史阅读验收](../../history-reading-acceptance.md)。截图只证明对应场景的实际渲染状态，不能单独替代行为数据和代码审查。
