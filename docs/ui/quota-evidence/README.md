# 远端额度的 Electron 渲染与交互验收

## 基线

[基线数据](before.json)来自 #194 合并提交 `13e14e9f4178fc313e3c98561403c8032ff3b86d` 的 `public/` 归档。8 组均跑到结尾，按新契约检查 548 次，其中 400 次满足、148 次不满足，退出码 1。148 是重复场景和检查点的合计，不能折算成缺陷数量。没有渲染器异常或外部请求拦截记录。

| 场景 | 观察结果 | 证据 |
| --- | --- | --- |
| 初始收起 | Runtime 4 组各 0 次 GET，Classic 4 组在打开前各 1 次 | `closed`，Classic 的请求阶段是 `boot` |
| 同服务 Alpha → Beta | 两条路径在发出选择、收到回执但尚未回读、已确认 Beta 时都仍显示 $11.00 | [Runtime 选择 Beta，回执暂扣](before-runtime-1320-light-beta-sent.png)，另见 `beta-ack`、`beta-confirmed` |
| 断线与恢复 | 8 组在断线、首份快照挂起和恢复后都显示 $11.00 | [Classic 窄窗断线](before-classic-700-dark-disconnect-offline.png)，另见 `disconnect-*` |
| 同服务 Alpha → Beta → Alpha | Runtime 4 组重开均未发新请求，累计停在第 3 笔。旧请求返回后显示 $11.00 | `old-loading`、`reopened`、`blocked-old-return` |

基线共 16 次模拟额度 GET，均无 `context`。Classic 当时没有通过侧栏重开主动查询的路径。缺少刷新按钮记为失败，依赖该按钮的后续操作无法在此版本执行。Runtime 基线只能观察第二笔请求被挡住，无法在那里构造两笔并发完成的次序。

## 修复后

[最终数据](after.json)来自同一 HEAD 加未提交修改。8 组共 2006 次检查，0 失败，退出码 0。记录了 510 个侧栏观察点、830 个可信输入事件、156 次模拟额度 GET。每组初始收起都是 0 次，收起时切换和恢复也没有新增额度 GET。后续覆盖的操作更多，两版的总请求数不宜直接比较。

| 界面操作 | 实测 | 截图 |
| --- | --- | --- |
| 同服务换模 | 选择 Beta 后立即撤下 $11.00，模型回读前不允许刷新。再回 Alpha，重新展开得到相同金额，代号从 Q1 变为 Q2 | [普通浅色](after-runtime-1320-light-beta-sent.png) |
| 断线及恢复 | 断线显示 Offline，焦点回到上下文标题。恢复时显示已失效，不主动查询 | [窄窗深色](after-classic-700-dark-disconnect-offline.png) |
| 两次 A 都在途 | 普通浅色 Runtime 的旧 A 和新 A 分别是 Q15、Q16。旧先回时继续加载，新先回时之后仍保留 $33.00 | [旧先回](after-runtime-700-light-old-first.png) · [新先回再放旧回包](after-runtime-700-dark-race-finished.png) |
| 暂时失败、认证错误、超时 | 原位重试，焦点可见。窄窗 Classic 深色与 Runtime 浅色分别在 20161 ms 和 20143 ms 采到超时状态 | [失败](after-runtime-1320-dark-failed.png) · [认证失败](after-classic-700-dark-auth_error.png) · [超时](after-runtime-700-light-timeout.png) |
| Classic 浮层与统计 | 从上下文按钮按 Tab 进入刷新，刷新过程中焦点保留。统计中确认 $33.00 后断线，额度和供应商两行消失，成本 $0.0150 保留 | [浮层焦点](after-classic-700-dark-tip-balance.png) · [统计已确认](after-classic-1320-light-stats-confirmed.png) · [断线后统计](after-classic-1320-light-stats-offline.png) |

各组记录的最大水平溢出为 0，展开布局检查无失败。实际加载 `tokens.css`、`ui/primitives.css`、`app-shell.css`、`styles.css`、`ui3-model.css` 等。按脚本采样，金额与标签最低对比度为 4.625∶1，焦点轮廓最低为 4.519∶1。仅代表采样控件和窗口。窄窗英文状态与重试之间间距紧，文字仍完整可读。

双窗口的追加探针在两个真实 Electron BrowserWindow 中分别建立独立 SSE 分区。B 切换到 `deepseek / Delta` 后，A 的额度专用 `get_state` 得到 ¥22.00，页面模型按钮仍保留 Alpha，因此额度旁显示 `deepseek / Delta`。A 断线立即显示已断开并撤下来源，B 继续显示 ¥33.00。A 自动重连只补播事件，不自动查询，明确刷新后才得到 ¥44.00。A→B→A 最后两窗都重新查询，虽然同为 $11.00，代号仍为 Q6、Q7。详见 [双窗口压缩数据](after-sse-cross-window.json)、[来源截图](after-sse-cross-window-source.png) 和 [断线截图](after-sse-disconnected.png)。长模型名、来源行布局和浮层标题也在窄窗深色探针中通过。

原始结果在系统临时目录 `pi-quota-render-1Mp094` 和 `pi-quota-render-khIcGd`，双窗口结果在 `pi-quota-sse-7eCic5`。导出后复核了两份渲染报告、12 张渲染归档图、2 张双窗口截图、双窗口报告及候选实际加载文件的 SHA-256。系统可能清理上述临时目录，仓库保留精选证据。

## 方法与范围

- Windows 10.0.26300 x64，Electron 44.4.3，Chromium 152.0.7977.130。每次在系统临时目录复制已有 Electron 引擎，使用独立 profile 和内存分区。真实离屏 BrowserWindow 开启沙箱、上下文隔离和 Web 安全，关闭 Node 集成、GPU 加速和后台节流。逐页核验渲染进程沙箱状态。
- 在两种会话中各跑 1320×820 浅色、1320×820 深色、700×600 浅色、700×600 深色。DPR 1，普通窗字号 100%，窄窗 115%，透明度偏好 80%。窄深色使用英文，其余使用简体中文。部分旧界面仍有中文，英文场景只验证相关额度区域。
- 通过本地自定义协议加载原始 `index.html`、样式、字体和 `app.js`。复用[历史阅读驱动](../../../tests/history-reading-electron.cjs)的隔离方式和[运行时作用域用例](../../../tests/runtime-scope-ui.cjs)的会话结构。用 [离线传输](../../../tests/fixtures/quota-render-page.js) 提供合成项目、模型目录、RPC、EventSource 和额度响应。通过应用自己的事件处理、模型菜单、统计和恢复流程驱动页面。夹具在收到取消信号后仍交付指定的旧响应，检验迟到的写回。
- [交互脚本](../../../tests/fixtures/quota-render-scenarios.cjs)通过 CDP 发送键盘与坐标指针事件，使用 DOM focus 定位起始控件。用实际焦点、命中、布局、请求计数和整窗 PNG 核验。浅色场景让旧额度先完成，深色让新额度先完成。Classic 增量包含[上下文浮层与统计脚本](../../../tests/fixtures/quota-render-tip.cjs)。截图来自 `capturePage()`，没有拼接或重绘。
- 请求表与观察表的列名分别见 `requestColumns`、`observationColumns`。每组从 Q1 开始映射实际 UUID，同一代号在本组内表示相同值。请求按发出顺序排列，`returnOrder` 记录放行顺序。观察表的 `queries` 与 `get_state` 是各自的累计次数。金额相同不能证明查询身份，重开也可能复用同一有效上下文。这里仅计前端 GET，未测后台缓存、真实出站请求或账户扣费。
- 仅覆盖源码渲染器和模拟传输。未连接真实 Pi、供应商、账户和项目，未验证打包应用、真实网络断线、辅助技术朗读或其他平台。按任务范围未执行完整回归、CI 或发布操作。
- 双窗口探针使用两个本机 BrowserWindow 和本地 HTTP/SSE，RPC、供应商额度响应仍是模拟数据。它验证了窗口级连接和迟到响应归属，没有替代真实多窗口 Pi 连接、真实账户或真实网络验证。

## 复验与归档

在工作树根目录使用已有 Node.js 和 Electron。每次执行会打印独立的系统临时目录，保留 `report.json` 和 `evidence/`。基线非零退出符合预期，仍须确认 8 组完整运行、沙箱开启、无驱动错误，核对实际失败原因。

```powershell
node tests/fixtures/quota-render.cjs --baseline
node tests/fixtures/quota-render.cjs
```

[导出脚本](../../../tests/fixtures/quota-render-evidence.cjs)接收上述两次输出目录的末级名称。导出前检查两组运行完整性，要求基线未通过、候选通过。以下变量使用各次实际生成的目录名。

```powershell
node tests/fixtures/quota-render-evidence.cjs $baselineFolder $candidateFolder
```

导出只写入另一个临时目录。归档前逐项核对 `sourcesSHA256`、截图与 `images` 摘要、失败和未验证项。工作树验证以 HEAD 加实际加载文件的字节摘要为准。完整报告留在临时目录，仅保留选定图片与脱敏数据。
