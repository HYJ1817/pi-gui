# 项目任务 · P0 实施与验收

2026-12-30，Windows，基线 `174ede53e65c94d8854a2f16e1ab88ee44b7c122`。交付提交用 `git log -1 --format=%H -- docs/project-tasks.md` 定位。基线 main push [52523305659](https://github.com/HYJ1817/pi-gui/actions/runs/52523305659) 第一次运行的十项检查通过，包括 CI gate。以下本地结果对应基线加本次改动，完整证明由最终 PR 的 CI 提供。

## 使用

在项目侧栏点“项目任务”，或用 Alt+2、命令面板、设置搜索中的“任务与审阅”。这些入口共用一个页面。选择“待我处理”“进行中”“历史”或搜索标题与来源，先看本次记录，再按详情中的动作进入原功能。未选项目时先选择项目。列表按批渲染，尚有计划页时用“继续加载计划”补齐。

审批只表示允许操作。查看执行结果、收录到父会话、验证通过、人工接受和最终交付分别以各自来源为准。点击“管理计划”仍进入原 Planner，编辑、启动、验证、停止和审阅权限沿用原功能。离开未保存的计划时可以取消返回。Esc 依次退出详情、清空搜索或返回会话。返回休眠历史不会自动恢复。统计在后台失效时显示未知，展开用量或下一次有效刷新后再显示。

## 架构与数据范围

- `project-task-query.js` 捕获工作区、会话和代次，退出取消请求。会话看板、原生回执、审批和 Planner 持有原始事实，`project-task-model.js` 只做投影。未建立第二套执行状态，未修改 Pi RPC、原生文件或 Registry 清单。
- `GET /api/plans/project-tasks/list` 只看当前授权工作区，服务端解析身份，按创建时间和计划 ID 稳定翻页，每页最多 500 项。游标绑定项目快照。过期、损坏、冷缓存、读取失败与确认空列表分开处理。受管工作树只用清单和身份快照，未经 Git 实时验证时标明未核实。主动进入原功能后依旧重新准入。
- 旧列表、详情、反向关联和生成草稿检查项目归属。他项占用仅显示忙碌。任务跳转使用准确计划、任务、尝试号和可核实的原生身份。旧记录不推断历史执行者。后台失效时撤下过期详情。旧计划 ID `project-tasks` 的读写仍可用。
- 复用 workspace surface、现有字体、颜色、按钮、图标、过滤动效与聊天节点。原思考动画保持挂载，无新增跨页面设计规则。

## 本地证据

| 命令 | 实测 |
| --- | --- |
| `npm run test:task-workflows` | 65/65，跳过 0，交付 14/14，会话规模 100、500、2000 均完成 |
| `node tests/session-actions.cjs` | 25/25，含真实 Registry、临时 Git 和模拟 Pi 回流 |
| `node tests/runtime-conversation.cjs`、`node tests/runtime-scope-ui.cjs` | 536/536、14/14 |
| `node tests/usage-quota.cjs`、`node tests/runtime-git-ui.cjs`、`node tests/smoke.cjs` | 378/378、20/20、1381/1381 |
| `node tests/project-tasks-shots.cjs` | Chrome 159.0.8154.113，CDP 键盘和指针，280/280，65 张截图，无未处理异常或真实 API 出网 |

HTTP 夹具用同名任务、B 活动验证和 A 待审记录核对响应原文。501 项两页最后一次并行回归耗时 285.5 / 262.4 ms，首次正文 303484 字节。单跑 142.9 / 136.6 ms。进程、写入、模型、Agent、shell、事件发布、准入与解析八项新增计数均为零。浏览器替换传输层，24 次打开到观察到列表耗时 7–64 ms，不能据此推算生产延迟。浏览期间 51 次任务读取，返回阶段 16 次资源聚焦、1 次既有更新检查，无额外业务请求。休眠事件单列侧栏、历史两次 GET。A→B→A 两种回包顺序通过。

实际界面使用 1320×820、700×600，DPR 1，中文深浅主题及窄窗英文 120% 和减少动态效果。逐项验证溢出、对比度、点击命中和返回后的草稿、选区、焦点、滚动、历史与思考状态。原始测量由命令输出至独立临时目录，仓库保留[摘要与源码哈希](ui/project-tasks/summary.json)和代表图。

[宽窗](ui/project-tasks/1320-zh-CN-light-list.png) · [窄窗详情](ui/project-tasks/700-zh-CN-dark-review.png) · [英文](ui/project-tasks/700-en-dark-list.png) · [第 501 项](ui/project-tasks/large-final-attempt.png) · [Planner 定位](ui/project-tasks/A-planner.png) · [普通会话](ui/project-tasks/A-return.png) · [Classic](ui/project-tasks/classic-return.png) · [休眠](ui/project-tasks/sleeping-return.png)

[空](ui/project-tasks/light-empty.png) · [冷缓存](ui/project-tasks/cold-cache.png) · [部分](ui/project-tasks/1320-zh-CN-dark-partial.png) · [加载](ui/project-tasks/700-zh-CN-dark-loading.png) · [错误](ui/project-tasks/700-zh-CN-light-error.png)

## 问题、复核与回滚

PR #201 首轮 CI 52644216859 的 Runtime 组复现设置菜单 Esc 返回 Classic 后输入框抢焦点（35/36）。修正焦点顺序后，本地 `ui-ia` 36/36、`session-actions` 25/25，独立无头 Chrome 对照复核通过。Security 组的 Planner 隔离断言匹配到新增英文注释，改写注释后 `approvals` 98/98。两组原断言均保留。最终源码再次实测 280/280，摘要中的 head 为测试时的父提交，source 为工作区文件哈希。

高风险，涉及项目隔离与会话恢复。首轮独立功能、故障审查两路均为 1 Blocker / 2 Important。修复返回引发 Git、丢稿、路由冲突、损坏误报、跨项目徽标及夹具路径。第二轮发现设置 Escape 恢复休眠会话、关联失败重试、统计过期与设置返回绕开确认。新增四项回归先失败，修复后通过。早期 Chromium 暴露焦点丢失及后续 275/278 的换代刷新，已修复。HTTP 专项曾遇到系统临时端口被 Fetch 拒绝，改用原生 HTTP 后 9/9，两种客户端独立核对均执行 445 次断言与 126 次响应检查。

第三轮功能复审通过，故障复审保留 B1。经用户授权定向修复并独立复核。仅保护首次绘制时，真实焦点广播会额外触发一次子任务查询、一次分支读取和四次 Git。按父作用域保留延迟读取后，两条返回路径和六次连续重绘均为零。主动重选恢复正常查询。退化注入 24/25，修复版 25/25，定向复核 Blocker 0 / Important 0。未使用真实账户或模型，未本地打包、安装或发版。

P0 未开放新执行动作。独立核对 R1 发现生产 Scheduler 缺少反向验证互斥注入，Verifier 起始写失败可能残留占用，结束写失败可能丢失终态。后续增加执行动作前必须验证互斥、保存失败和重启。P1 还需双向工作区冲突、进程树回收、独立外部索引及专用账户实测。无法证明时保留禁用原因。回滚时回退本次代码、测试与文档，恢复设置直达 Planner，无持久数据迁移。
