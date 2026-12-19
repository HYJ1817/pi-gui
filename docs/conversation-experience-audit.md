# 会话阅读与执行反馈审计

基线为 `origin/main` 的 `f3fdf26148ade0f66ac6244981f54ff70cd60d46`，与 #175 `7f0e20e2` 没有树差异。push [50432872968](https://github.com/HYJ1817/pi-gui/actions/runs/50432872968) attempt 1，计划、七组、Electron 和 gate 通过。Windows 本地基线 102 个 Node 测试项通过。以相同模型协议夹具运行重新构建的正常沙箱桌面，完整动效场景 38 项及稳定性首轮 17 项通过。测试范围和复验另记。

## 固定对照源

[T3 Code main](https://github.com/pingdotgg/t3code/tree/4110f2899bc1b3355b34f721d862d2b72fc2f183) 为开始审计时的远端 HEAD，桌面源码版本 0.1.17。[MIT](https://github.com/pingdotgg/t3code/blob/4110f2899bc1b3355b34f721d862d2b72fc2f183/LICENSE) 允许复用、修改与分发，复制实质部分保留 T3 Tools Inc. 版权和许可声明，见 [随应用分发的声明](../public/ui/T3-MIT-LICENSE.txt)。不引入 React、LegendList、Effect、外部图标或第三方网络行为。下列客户端路径相对 `apps/web/src/components`。

| 环节 | 对照源码与关键取舍 | 基线差距及整改方向 |
| --- | --- | --- |
| 新建与恢复 | `ChatView.tsx` 按 displayedTimelineKey 交接草稿、工作区、历史和运行态，`ThreadTimeline.tsx` 单独订阅可见 turn items | `runtime-conversation.js` 的 launch lease、waiting、选中会话和模型确认分开，多个条件会覆盖状态。统一可见阶段及控制状态。保留 #175 原稿、附件接纳与 pending review。读取空窗不宣称空历史。 |
| 流式和分页 | `../hooks/useIncrementalTimelineEntries.ts` 按 thread、locale、可见条目复用，`chat/MessagesTimeline.logic.ts` 的 `replaceStreamingMessageRows` 核对上下文再替换尾行 | Runtime 工具合帧，文字每次 delta 都测量并重绘。按显示帧合并，首次、类型改变、审批和终态及时呈现，保留顺序与原生 Markdown 解析。维持 240 块和字符预算，分页、定位沿原 reader。 |
| 角色和工作段 | `TimelineUserMessageRow.tsx` 右对齐、80% 气泡、媒体与附件分层。`TimelineAssistantRows.tsx` 正文及动作分离。`MessagesTimeline.logic.ts` 以 run、attempt、steer 为界，用最后真实活动和异常决定 live row。`TimelineWorkGroupRows.tsx` 使用可点击短标题和折叠箭头 | 两套工作视图都算出动作摘要，但 `agent-execution.css` 把它们全部裁成 1px，标题与箭头分处两端。还原就近的时长、动作概览、可展开明细。保留并行和错误行、命令与文件的权限投影、Browser、子代理、引用及附件。保留思考动画和正在执行的浮字。 |
| 停止 | `apps/server/src/orchestration-v2/Orchestrator.ts` 的 `run.interrupt` 请求、provider-turn.interrupt 和未响应处理分离。`ChatView.tsx` 等待中断结果 | Runtime 本地 pending 和服务端 stopping 判据不同，原生轮次投影固定 `stopped: false`。按本次尝试保留已确认停止，无法归因的恢复记录保持中断。不得为旧轮次的 steer、追加或停止解锁。 |
| 错误与备用 | `chat/ThreadErrorBanner.tsx` 按 thread、来源、错误定界，简述、可展开说明与动作分离。时间线过滤已替代空回复 | 本项目已有闭合错误类别及重试资格。保留这层，避免原始错误、未认领回合重试和瞬时失败重复出现。回退 `<details>` 每次重建会丢焦点，启用但没切过模型也常驻，且切换伴随 toast。改为有实际切换才显示并按会话更新。 |
| 上下文 | `chat/compaction.logic.ts` 和 `ChatView.tsx` 区分手动命令可用性和正在压缩。工作条目单独识别 context-compaction。`BackgroundCompaction.ts` 通过原会话和 head 验证工作仍有效 | Pi 自己决定自动压缩。运行内继续走原活动行，独立手动压缩结果目前下一次发送即丢失。以原生边界保留简短时间线标记，不读取摘要正文。继续用现有 stats、请求 ID 和确认屏障。 |
| 阅读与动效 | `chat/useTimelineFollow.ts` 区分一次访问、离开末尾及重新跟随，`MessagesTimeline.logic.ts` 用 40px 在末尾重新武装。`useTimelinePositionRestore.ts` 按历史位置交接 | Runtime 单凭距离小于 160px 判断跟随，小幅上滚被下一帧取消。跳底定时器还可能落到下一会话。显式阅读意图高于近底检测，布局变化和切换保留锚点，照顾嵌套滚动区及减少动态效果。 |

## 不变量

消息发出、Pi 接纳、工作结束、历史落盘分别取证。活动详情仍由既有 owner 提供。保留 `pi --mode rpc`、原生文件格式和审批路径，不修改 Pi、已安装的 T3 或用户数据。协议夹具只在 Windows 临时目录内创建项目，不调用外部模型。另行授权的真实 WorkBuddy DS 轮次使用独立合成项目。
