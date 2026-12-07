# 模型加载与会话动效代表证据

2026-12-07 Windows 正常沙箱 Electron 44.4.3 打包产物，真实 Pi 1.8.0，模型响应由隔离 TEMP 内的回环服务确定性提供。使用生产主进程、后端和 renderer 文件；观察 bootstrap 只负责操作、采样及录屏。没有调用外部付费模型。

## 动态证据

四段均为真实界面按原时间录制的 WebM，没有加速、补帧或叠加动画。请求 20 fps，实际捕获约 16–17 fps；下列时长采用完整 ffmpeg 解码结果。

| 录屏 | 解码时长 | 观察内容 |
| --- | --- | --- |
| [执行步骤浮字](execution-steps.webm) | 19.83 秒 | 实际思考摘要、读取文件、写入文件、修改文件、执行命令；完成后原文静态，动画跟随下一个活动步骤 |
| [两个真实并行工具](parallel-tools.webm) | 8.28 秒 | 两个原生 bash 调用时间重叠，对应两个原文字标签同时浮动 |
| [三个后台会话双星](three-background-orbits.webm) | 7.25 秒 | 三个真实运行会话各自绕行；前台为另一个已完成会话，切换深浅主题和窄窗口 |
| [折叠、减少动态效果及停止](background-lifecycle.webm) | 3.55 秒 | 项目折叠暂停、展开恢复、静态双点、停止其中一个会话而另两个继续，最终全部收口 |

## 代表截图

- [冷草稿自动显示默认模型](cold-draft-dark.png)
- [真实执行命令中的原文字](execution-steps-active.png)：从上方执行步骤录屏第 17 秒提取，保留已完成读、写、改步骤及静止图标、箭头。
- [浅色窄窗口中的三个后台会话](background-light-narrow.png)

截图只辅助核对布局，动效结论以上方录屏、真实执行事件和逐帧状态为依据。

## 身份、复现与原始证据

基线为 `6a02a5e6e1642cf05df8371a4b73d11583e664b5`；最终行为文件由本报告所在分支的生产实现提交固定。源文件与打包 `public` 全树 744 文件逐字节一致；`identity.json` 的排序 manifest 聚合 SHA-256 为 `2b66d4a3f47a2b85a52b7705d423ae7cfe35e5d8c35f9d6ce965ae2553d61e52`。

原始目录：`%TEMP%\pi-model-motion-kv2cO1\evidence`。保留 `report.json`（37/37）、`audit.json`、`identity.json`、`public-manifest.json`、86 条 RPC、模型与工具执行记录、7 段录屏和 9 张截图。其余模型切换、审批静止、长流滚动录屏留在该目录。`media-verification.json` 记录全部 7 段完整解码退出码 0；`cleanup.json` 确认观察 40 个进程身份、残留及未知均为 0。网络 guard 阻断一次非回环 fetch。

复现时在 PowerShell 设置 `$env:PI_GUI_MODEL_MOTION_REAL='1'`，再运行 `node tests/model-session-motion-electron.cjs`。`MODEL_MOTION_ROOT` 可选择另行构建的固定基线产物，`MODEL_MOTION_BASELINE=1` 启用基线比较。该入口需要已构建的 Windows Electron 产物及本机 Pi，不进入 CI 的实际 Pi 依赖链；canonical 仅检查驱动语法。所有测试写入隔离 TEMP，不使用用户项目或认证。

完整结果、性能口径、独立审查及限制见[验收报告](../../model-loading-session-motion-acceptance.md)。
