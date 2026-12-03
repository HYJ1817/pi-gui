# 空会话与状态提示修复计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 未发送普通会话保留为临时草稿；空会话不显示无关子任务加载栏；权威历史恢复后清除过期的输出截断提示。

**Architecture:** 复用统一选择器、Runtime Registry、现有发送准入与历史回读。仅内存标记本次新建普通草稿，不改变 Pi schema 或现有 manifest 记录格式；在通过最终发送检查后、原生发送前保存。子任务事实与错误仍由原有 store 持有。

**Tech Stack:** 原生 ES modules、Node.js、现有 jsdom 与正常沙箱 Electron 验收驱动，无新增依赖。

用户已在上一轮三项建议后要求“优化一下，做完真实验收”，本计划直接执行。现有未提交的模型选择器/输入区改动保留，修改前副本和差异另存本机 TEMP 验收目录。

- [x] Registry：在 `tests/ordinary-session-runtime.cjs`、`tests/session-runtime.cjs` 增加红测试，覆盖未发送不持久化、最终准入拒绝、断线和落盘失败阻断发送、有效发送保留、重启与子代理隔离。最小修改 `server/runtime-registry.js`、`server/session-runtime.js` 后复验。
- [x] 子任务：`tests/native-subagent-ui.cjs` 证明首次 inventory 请求不会插入任务面板；修改 `public/subagent-tasks.js`，已有任务刷新与读取失败仍有反馈。
- [x] 截断：有效空历史清除事件缺口。焦点更新抢先改变修订号时只重试一次，旧 owner、旧 cursor 和正在执行的会话无法替换历史。真正的有界截断仍保留。
- [x] 侧栏：普通临时草稿沿用现有会话行，在辅助技术与悬停说明中标明“未发送”，切换保留各自输入，发送后原行变为正式历史。
- [x] 验证：并发会话、Runtime 和原生子代理专项通过。发送前持久化与空历史回读完成独立复审和回归。本轮全量 `npm test` 按用户指示停止，以专项与实机结果验收。
- [x] 真实渲染：正常沙箱下的源码和打包 Electron 专项各 20/20，覆盖深浅主题、宽窄窗口、创建、切换、发送和重启。每次通过均保留 6 张截图。
- [x] 产物：用缓存 Electron 离线重建，核对前端和后端产物。旧窗口正常退出后保留旧目录并更换桌面包，沿用原 exe 路径。
- [x] 实际使用：在 `C:\新建文件夹 (2)` 通过实际 Windows 鼠标和键盘验证新建、切回、首次发送和重启。Computer Use 插件的 Windows 控制管道重试后仍未接通。WorkBuddy 真实模型返回 `空会话验收-6392：391`，重启后可再次打开。

不删除用户已有空记录，不扩展 provider 功能，不修改凭据、Pi 本体或全局 npm；未获授权不推送、合并、打 tag 或发布。
