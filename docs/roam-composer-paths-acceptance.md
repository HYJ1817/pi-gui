# Roam 对照：文件补全纯路径验收

日期：2026-12-22。工作树：`C:/pi-GUI-at-paths`，分支：`fix/composer-plain-file-paths`。基线为 `13e9a7a7`，行为提交为 `641ec963ec636dcb7aa5041bc08b6ffa1ed21637`；后续仅补功能说明和本报告。

选择当前工作区文件后移除搜索触发符 `@`，插入纯路径；含空白时包反引号。保留路径自身的字符和候选身份检查，复用公共菜单、现有 CSS 与 Classic/Runtime 文本提交链。不新增附件读取、上传或权限。此次没有形成新的跨页面视觉规则，全局 UI 规范无须修改。风险：中。

## 验证与独立审查

- `node tests/ui3-inline-commands.cjs`：64/64 通过。基线原先插入 `@`，回归断言更新为纯路径和含空格路径的反引号格式。
- 独立上下文只读审查 `13e9a7a7 → 641ec963`：Blocker 0 / Important 0 / Nit 0；审查者额外内存夹具 24/24 通过，覆盖特殊字符、路径自身 `@`、前后正文及消息组装。审查者核对了已安装 Pi 1.11.0 的公开输入说明。
- 实际 Chrome/159.0.8154.113、Windows、Node v24.22.1，加载生产 `index.html/app.js/CSS`，离线 visual-harness 与真实文件模块使用独立 TEMP 项目。未传 `--no-sandbox`。CSS 视口为 1320×820、700×600，各跑深浅主题；宽屏为深色中文/浅色英文，窄窗为深色英文/浅色中文；DPR 与字体缩放均为 1。
- 真实 CDP 键盘和指针：Tab 接受中文路径、点击接受含空格路径、Escape 保留草稿、Enter 仅选择不发送、回焦、菜单边界与生产发送文本，共 27/27 检查通过，0 未捕获 renderer 异常，进程退出码 0。仅最终显式发送产生 1 个离线 prompt。
- 页面驱动首次因正则字面量未转义 `/` 而语法失败，尚未启动 fixture；修正驱动后上述检查通过。此前简化夹具截图仅作开发反馈，不充作本次生产页面验收。

本地证据在 `.shots/roam-composer-20261222/`：`driver.cjs`、`report.json` 与八张未缩放截图，文件名记录宽度、主题、语言及 menu/accepted 状态。该目录是短期取证材料，不进入源码提交。代表图：`1320-dark-zh-CN-menu.png`、`700-light-zh-CN-accepted.png`。

完整 canonical 留给最终 PR CI，结果未出前为待验证。未运行真实 Pi/模型、Runtime 的独立 Chromium 页面或打包 Electron；不据本次 Classic 实测宣称这些层通过。未修改布局、字体、主题或动画，未扩展进行 DPI、字体缩放或动效专项。

## 回滚与交付

回滚行为使用 `git revert 641ec963ec636dcb7aa5041bc08b6ffa1ed21637`，保留其他任务。源码可见入口为 `public/index.html`，未重建桌面可执行产物。开发完成，独立代码审查已完成；完整代码验收待 PR CI。尚未合并、发版，测试与审查不替代合并决定。
