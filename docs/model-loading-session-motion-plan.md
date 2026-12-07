# 模型加载与会话运行状态优化计划

基线：`origin/main` / `6a02a5e6e1642cf05df8371a4b73d11583e664b5`，PR #137 已合并。
独立工作树：`model-loading-session-motion/pi-GUI`；分支：`feat/model-loading-session-motion`。

- [x] 模型链路：记录基线 RPC / 耗时；按 owner 串行写入、并行权威回读、合并重复读取；完整目录有效缓存与失效刷新；移除重复过程文字但保留错误、禁用与 ARIA。档位滑块运动参数保持原样。
- [x] 草稿模型：使用现有 captured project scope 获取安全目录及默认偏好，不启动 Runtime、不落空会话文件；保留输入与焦点，用户选择优先，首发先完成对应 Pi 的权威确认。
- [x] 浮字：复用 `thinking-float` 参数，装饰真实运行步骤的原文字，保留稳定节点、选择、截断与详情；完成、停止、审批、历史立即静态；移除输出尾部独立状态。
- [x] 侧栏：复用 UI Moments `orbit-pair`，16px 双点圆轨运动，真实运行才播放；等待审批、未读与终态保持原语义；不可见、折叠、卸载与减少动态效果正确收口。
- [x] 定向测试、正常沙箱 Windows 打包 Electron + 真实 Pi（隔离临时项目与确定性回环模型服务）前后比较、真实正常速度录屏与截图。
- [x] 独立功能与 UI 复审、发现修复、重建补验；同步全局 UI、会话及动效文档；提交独立 PR，不合并。

完整 canonical 证明由本 PR CI 提供，不在本地重复运行完整 `npm test`。旧证据与本轮实测分开记录。
保护范围：`thinking-dots.js/css`、回到底部挂载、Notch Slider 动画、消息编辑重发、HTML 可视化及现有多会话架构。

2026-12-07 进度：四项实现、定向回归、功能/故障/UI 独立复审、第三次重建/产物检查及最终正常沙箱打包自动矩阵 37/37 已通过；原速录屏代表帧与连续相位已审看。独立 [PR #139](https://github.com/HYJ1817/pi-gui/pull/139) 已创建并保持未合并。本地不重复完整 npm test，精确 HEAD 完整 CI 以 PR Checks 的实际结果及最终交付消息为准。发现处置、命令与证据范围集中见[本次验收材料](model-loading-session-motion-acceptance.md)，不以此进度替代最终验收结论。
