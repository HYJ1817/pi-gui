# 浏览器与系统设置整改截图

截图由 Chrome 158.0.8127.108 实际渲染生产 `public/` 页面模块、HTML 外壳、Token 与 CSS 获得；应用 API 使用离线 fixture。视口为 1320×820 和 700×600 CSS px，DPR 1。整改前的 `public/` 来自 `origin/main`，SHA `af1780274803d417820e9504ce5bc98a8749ff05`。原运行采集整改前 18 张、整改后 41 张 PNG，整改后另含 `after/report.json` 指标报告。2026-12-06 合并两张与同主题 `system-*-700x600-top.png` 字节相同的 `detail-2` 图，本地保留 18 张 before、39 张 after；原始 41 项指标不变。[精简前原图目录](https://github.com/HYJ1817/pi-gui/tree/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/ui/settings-remediation-evidence/after)固定到完整 SHA。

## 页面矩阵

`before/` 和 `after/` 各包含浏览器、系统页面在深浅主题与两种窗口尺寸下的首屏和滚动底部截图。文件名中的 `dark` / `light` 表示主题，`1320x820` / `700x600` 表示 CSS 视口。

系统页运行环境卡片在宽窗由 757.39px 降到 238px，减少 **68.58%**；窄窗由 774.78px 降到 238px，减少 **69.28%**。整改后两个页面标题实测 30px，内容无横向溢出；系统诊断和存储详情默认折叠。浏览器页面共有 7 个共享 picker、0 个原生 `select`。实际交互截图覆盖 picker 展开、Escape 关闭与回焦、新建 Profile 和重命名 Profile。

快速对照：

- 系统页整改前：[浅色宽窗](before/system-light-1320x820-top.png)，[深色窄窗](before/system-dark-700x600-top.png)
- 系统页整改后：[浅色宽窗](after/system-light-1320x820-top.png)，[深色窄窗](after/system-dark-700x600-top.png)
- 浏览器页整改前：[浅色宽窗](before/browser-light-1320x820-top.png)
- 浏览器页整改后：[浅色宽窗](after/browser-light-1320x820-top.png)，[展开的共享菜单](after/browser-light-700x600-picker-open.png)，[Tab 前进后的可见焦点](after/browser-light-700x600-tab-next.png)，[新建 Profile](after/browser-light-1320x820-profile-create-dialog.png)，[重命名 Profile](after/browser-light-1320x820-profile-edit-dialog.png)

## 缓存状态

浏览器渲染 fixture 实际截图验证了加载完成后的 `ready`、所有纳管桶统计失败、部分桶可用和确认零值四种投影。每种状态均有汇总与展开桶详情两张图：

- [已统计 3 KiB](after/system-cache-ready-summary.png) · [桶详情](after/system-cache-ready-buckets.png)
- [统计失败](after/system-cache-all-unknown-failed-summary.png) · [桶详情](after/system-cache-all-unknown-failed-buckets.png)
- [部分不可用](after/system-cache-partial-known-summary.png) · [桶详情](after/system-cache-partial-known-buckets.png)
- [确认零值 0 B](after/system-cache-confirmed-zero-summary.png) · [桶详情](after/system-cache-confirmed-zero-buckets.png)

缓存底层保持 fail-closed：纳管桶中任一桶无法测量时，后端不给清理票据，且清理操作禁用。聚合容量会在同一磁盘或内存类别里因未知桶变为未知，因此旧 UI 可能把汇总显示为大小未知，即使其他桶已经得到结果。此前截图没有记录具体失败桶，不能据此归因到某一个底层目录。本次 UI 按桶状态投影已知结果、部分不可用、统计失败、排除项和真实 0 B；统计与清理安全边界未改。

截图用于验证 Chromium 中的生产渲染代码和 DOM 交互；应用 API、缓存数值及 Profile 均为 fixture，不代表 Electron 沙箱、真实用户缓存容量或真实 Profile 数据。
