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

## PR #139 最终整改

以 `77f09d80` 为本轮起点，继续同一工作树与分支。既有四项视觉与动效冻结，不涉及供应商配置优化。

- [x] 先故障注入复现首次模型设置失败后重复发送绕过确认；复现 enabledModels 与草稿默认不一致，保存 RED。
- [x] 复用现有控制器绑定发送意图与 owner；用 Pi 公开 SDK 对齐 CLI 默认解析，检查缓存与初始化性能。修复 owner replacement 时显式模型/档位被旧草稿偏好覆盖的回归。
- [x] 复现两处 CI 失败；更新过时断言并加强 ARIA、操作限制、未确认发送及隐藏空节点保护。
- [x] 定向回归、独立 A/B/C/D 审查、重建 Windows 产物及真实 Pi/Electron 故障与性能验收。
- [ ] 更新证据、提交并推送现有 PR；绑定最终 HEAD 的完整 CI，不合并、不发布。

2026-12-07 进度：四项实现、两个 P1 修复、定向回归、功能/故障/UI 独立复审、最终重建/产物检查、full-motion 37/37 与 closeout 18/18 已通过；最终 `test:app` 27/27、`test:exe` 57/57，cleanup residual/unknown/errors 为 0。原速录屏代表帧与连续相位已审看。独立 [PR #139](https://github.com/HYJ1817/pi-gui/pull/139) 已创建并保持未合并。本地不重复完整 npm test，精确 HEAD 完整 CI 以 PR Checks 的实际结果及最终交付消息为准。发现处置、命令与证据范围集中见[本次验收材料](model-loading-session-motion-acceptance.md)，不以此进度替代最终验收结论。

最终收口补记：项目模型配置存在但 trust 无法证明时，草稿隐式预览保持 unknown，不猜测项目默认；显式 GUI/CLI 选择仍会以 override 保护发送。发送意图在首次失败、owner 更换和迟到响应后仍绑定当前会话；显式模型与思考档位都会同步覆盖旧草稿偏好。run `47837424616` 的 core 唯一失败已定位为 `session-ux-phase4e` 忽略真实「未读」后缀的旧断言，现按标签 token 精确校验「已完成」并保留「未读」检查，本地 58/58。最终构建与真实 Electron 结果以验收材料为准；最终代码资格等待更新 HEAD 的新 CI。
