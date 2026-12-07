# 模型加载与会话动效代表证据

2026-12-07 Windows 正常沙箱 Electron 44.4.3 打包产物，真实 Pi 1.8.0，模型响应由隔离 TEMP 内的回环服务确定性提供。使用生产主进程、后端和 renderer 文件；观察 bootstrap 只负责操作、采样及录屏。没有调用外部付费模型。

## 最终 full-motion 运行

- 原始 TEMP：`%TEMP%\pi-model-motion-rp2pY7\evidence`
- 驱动：`PI_GUI_MODEL_MOTION_REAL=1 node tests/model-session-motion-electron.cjs`（`MODEL_MOTION_CLOSEOUT` 未设置）
- 结果：exit 0，completed true，37/37 checks，errors 0。
- 清理：`full-motion-cleanup-2026-12-07.json` 记录 confirmed true、observed 45，residual/unknown/terminated/errors 均为 0。
- 身份：`full-motion-identity-2026-12-07.json` 记录 normal sandbox、真实 Pi 1.8.0、744 个 `public` 文件源/包字节一致，聚合 SHA-256 为 `baa38fbc7fefc458e7c9d34fea39d8833c946c3bd4078ce0f04765d007a8ea16`。
- 紧凑结果、耗时和逐段录屏解码状态：[full-motion-summary-2026-12-07.json](full-motion-summary-2026-12-07.json)。

## 动态证据

七段均为真实界面按原时间录制的 WebM，没有加速、补帧或叠加动画。请求 20 fps；实际约 16.4–16.9 fps，不据此宣称 60 fps 性能资格。全部经 ffmpeg 完整 decode，exit 0。

| 录屏 | 帧 / 时长 | 观察内容 |
| --- | --- | --- |
| [模型与思考等级切换](model-level-switches.webm) | 84 / 5.11 秒 | 快速连续切换模型与档位、切换期间关闭/重开弹层；无「正在切换模型」「同步中」「正在读取」等过程文字，Notch Slider 保持原曲线与节奏 |
| [执行步骤浮字](execution-steps.webm) | 328 / 19.21 秒 | 实际思考摘要、读取文件、写入文件、修改文件、执行命令依次成为当前步骤；只有原文字浮动，完成后恢复静态 |
| [两个真实并行工具](parallel-tools.webm) | 133 / 7.78 秒 | 两个原生 bash 调用时间重叠，对应两个原文字标签同时浮动 |
| [审批等待静态](approval-static.webm) | 125 / 7.46 秒 | 等待审批时步骤文字与侧栏动画停止，保留「待审批」标识；确认后恢复执行 |
| [长流式与滚动锚点](long-stream-scroll.webm) | 201 / 12.00 秒 | 长回复流式更新时保持用户主动滚动位置，正文为普通可选文本 |
| [三个后台会话双星](three-background-orbits.webm) | 126 / 7.36 秒 | 三个真实运行会话各自在右侧播放双星绕行；切换前后台、深浅主题、窄窗口不影响其他会话 |
| [折叠、reduced-motion 与停止](background-lifecycle.webm) | 52 / 3.59 秒 | 项目折叠暂停隐藏会话、展开恢复；reduced-motion 使用静态双点；停止仅移除对应会话，完成后全部清理 |

## 代表截图

- [冷启动新会话自动显示默认模型](cold-draft-dark.png)
- [模型弹层与思考等级滑块](models-light.png)
- [执行命令步骤原文字浮动帧](execution-steps-active.png)：从上方录屏约 15.2 秒提取；图标、箭头和行盒保持固定。
- [两个并行工具的活动文字](parallel-tools-active.png)
- [三个后台会话双星静态帧](three-background-orbits.png)
- [审批等待与侧栏标识](approval-light.png)
- [深色主题后台双星](background-dark.png)
- [浅色窄窗口后台双星](background-light-narrow.png)
- [项目折叠后的静态收口](project-collapsed-light.png)
- [reduced-motion 静态双点](reduced-motion-light.png)
- [步骤完成后的静态摘要](steps-completed-light.png)
- [后台停止与完成后的侧栏](background-completed-light.png)

截图只辅助核对布局；动效结论以上方 WebM、真实执行事件和逐帧状态为依据。

## Closeout 运行（首发确认与草稿一致性）

- 原始 TEMP：`%TEMP%\pi-model-motion-C0m18G\evidence`
- 驱动：`MODEL_MOTION_CLOSEOUT=1 PI_GUI_MODEL_MOTION_REAL=1 node tests/model-session-motion-electron.cjs`
- 结果：exit 0，completed true，18/18 checks，errors 0；`closeout-cleanup-2026-12-07.json` 记录 confirmed true、observed 47，residual/unknown/terminated/errors 均为 0。
- 首次设置失败：[原生拒绝后保留草稿与附件](closeout-native-rejected.png)；报告记录 0 prompt、native 仍为默认 A。
- 重试恢复：[重试仅发送一次且使用所选 B](closeout-native-reject-recovered.png)；报告记录 1 次 prompt、`set_model=small` 与原生回读一致。
- 超时与迟到：[超时阻断](closeout-native-timeout.png)；报告记录 10 秒超时后 prompt 仍为 0，迟到的原生成功只回读，不自动发送旧意图。
- 未信任项目：[未知预览不冒充默认](closeout-project-scope.png)；报告记录未额外写入 `set_model`，首发使用真实 native 默认。
- 完整逐项记录与 RPC：[closeout-report-2026-12-07.json](closeout-report-2026-12-07.json)；身份：[closeout-identity-2026-12-07.json](closeout-identity-2026-12-07.json)。

## 复现与环境边界

复现需先构建 Windows Electron 产物并安装本机 Pi。PowerShell：

```powershell
$env:PI_GUI_MODEL_MOTION_REAL='1'
node tests/model-session-motion-electron.cjs
```

Closeout 另设 `$env:MODEL_MOTION_CLOSEOUT='1'`。`MODEL_MOTION_ROOT` 可选择另一份构建；所有写入均隔离在唯一 TEMP 目录。canonical 只检查驱动语法，不依赖本机 Pi 或 Electron 交互。

历史运行仍保留在 TEMP：`kv2cO1` 为上一轮 37/37；`Y6UiwE` 为 closeout fixture 的 15/1 TDZ 失败（原始失败记录，不计为产品通过）；`C0m18G` 为修复后的最终 closeout 18/18。仓库只保留本报告、代表图/视频及紧凑 JSON；TEMP 是本机短期证据，不作为永久归档。

完整结果、性能口径、独立审查和限制见[验收报告](../../model-loading-session-motion-acceptance.md)。
