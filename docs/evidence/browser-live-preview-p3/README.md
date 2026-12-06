# Browser P3 实时画面证据

这些文件来自最终预览帧规格下的真实 Electron 源码专项。运行使用正常 sandbox、context isolation、生产 preload、Runtime Host/Tab、官方浏览器扩展动作和真实 Chromium screencast/JPEG 解码；外壳和 Pi 注册为 TEMP 合成夹具。

## 连续画面

- [live-preview-continuous.webm](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/live-preview-continuous.webm) 由 A 会话 140 张真实、连续且内容不同的预览帧编码，不是截图轮播或模拟动画。
- 文件 142,614 bytes，SHA-256 `23e64bd9bfdecd0d5552bbdc449a9a3ddad6e8a9b591051d9d3d6ef58ea3e74d`。
- [live-preview-packaged.webm](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/live-preview-packaged.webm) 是同一次 packaged-host 验收产生的连续画面，文件 141,683 bytes，SHA-256 `7dcedf31e54b6ec69b7cce975fd067a944134b67fdf58409281a942738ef9041`。

## 实际布局

- [深色 1320×820](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/preview-dark-1320.png)
- [浅色 1320×820](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/preview-light-1320.png)
- [深色 700×600](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/preview-dark-700.png)
- [浅色 700×600](https://github.com/HYJ1817/pi-gui/blob/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/evidence/browser-live-preview-p3/preview-light-700.png)

四张截图均为真实 Electron 窗口捕获，DPR 1.5。小窗为 340×303 CSS px，页面帧保持比例，操作入口位于视口内。最终人工检查确认四张图的网页主体文字、表单按钮和动画时间文本均已绘出。

## 资源曲线

[resource-curves.png](resource-curves.png) 使用报告中的逐秒进程采样绘制。上图为 120 秒预览流，下图为收起预览后的 30 秒。总工作集和 GPU 工作集在收起后均明显回落。

## 可校验摘要

- [acceptance-summary.json](acceptance-summary.json) 保存测试身份、94 项结果、资源/时延、每 Runtime 连续帧和 ACK、媒体摘要；原完整报告 SHA-256 为 `f67935de8ed9531f5dc7c4503b67f45c5334768e729c82fd99569aa7b659be93`。
- [packaged-acceptance-summary.json](packaged-acceptance-summary.json) 绑定 `dist-app/Pi GUI-win32-x64` 的 packaged-host 94/94 结果；完整报告 SHA-256 为 `65f050c3a8b4da6a75b76da15575a7c0e619b8eb4ff750e8f5c325dd3e27aa4c`。
- [historical-failure-summary.json](historical-failure-summary.json) 保留优化前真实红证据：同一验收为 93/94，唯一失败是工作集超过原 160 MiB 门槛。该摘要只记录失败指标与报告摘要，不把 GPU 回落误写成已证明的无限泄漏。
- [packaged-fixture-failure-summary.json](packaged-fixture-failure-summary.json) 保留 packaged-host 首次 12/13 的路径夹具失败；夹具曾从平铺产物中错误寻找 `resources/app/electron/preload.cjs`，修正映射后 94/94 转绿。
- JPEG 文件、完整逐秒采样和四份 Profile 的原始报告保留在 TEMP 运行目录；仓库提交连续视频、布局截图、资源曲线和可复查摘要。

测试边界和完整结论见 [P3 验收记录](../../browser-live-preview-p3-acceptance.md)。
