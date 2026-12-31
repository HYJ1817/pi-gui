# 远端额度的 Electron 复验

使用 [Classic 与 Runtime 的额度规则](../../usage-quota.md) 核对收起、换模型、断线、恢复和主动刷新。两次选择相同的模型时，分别验证旧请求先返回和新请求先返回。旧响应不得覆盖新金额、错误或加载状态。

## 方法与范围

- 在两种会话中各跑 1320×820 浅色、1320×820 深色、700×600 浅色、700×600 深色。DPR 1，普通窗字号 100%，窄窗 115%，透明度偏好 80%。窄深色使用英文，其余使用简体中文。部分旧界面仍有中文，英文场景只验证相关额度区域。
- 通过本地自定义协议加载原始 `index.html`、样式、字体和 `app.js`。复用[历史阅读驱动](../../../tests/history-reading-electron.cjs)的隔离方式和[运行时作用域用例](../../../tests/runtime-scope-ui.cjs)的会话结构。用 [离线传输](../../../tests/fixtures/quota-render-page.js) 提供合成项目、模型目录、RPC、EventSource 和额度响应。通过应用自己的事件处理、模型菜单、统计和恢复流程驱动页面。夹具在收到取消信号后仍交付指定的旧响应，检验迟到的写回。
- [交互脚本](../../../tests/fixtures/quota-render-scenarios.cjs)通过 CDP 发送键盘与坐标指针事件，使用 DOM focus 定位起始控件。用实际焦点、命中、布局、请求计数和整窗 PNG 核验。浅色场景让旧额度先完成，深色让新额度先完成。Classic 增量包含[上下文浮层与统计脚本](../../../tests/fixtures/quota-render-tip.cjs)。截图来自 `capturePage()`，没有拼接或重绘。
- 请求表与观察表的列名分别见 `requestColumns`、`observationColumns`。每组从 Q1 开始映射实际 UUID，同一代号在本组内表示相同值。请求按发出顺序排列，`returnOrder` 记录放行顺序。观察表的 `queries` 与 `get_state` 是各自的累计次数。金额相同不能证明查询身份，重开也可能复用同一有效上下文。这里仅计前端 GET，未测后台缓存、真实出站请求或账户扣费。
- 覆盖源码渲染器和模拟传输。双窗口探针使用本机 BrowserWindow 和本地 HTTP/SSE。真实 Pi、供应商、账户、打包应用和真实网络需另行验证。

## 执行与核对

在工作树根目录使用已有 Node.js 和 Electron。每次执行会打印独立的系统临时目录，保留 `report.json` 和 `evidence/`。基线非零退出符合预期，仍须确认 8 组完整运行、沙箱开启、无驱动错误，核对实际失败原因。

```powershell
node tests/fixtures/quota-render.cjs --baseline
node tests/fixtures/quota-render.cjs
```

[导出脚本](../../../tests/fixtures/quota-render-evidence.cjs)接收上述两次输出目录的末级名称。导出前检查两组运行完整性，要求基线未通过、候选通过。以下变量使用各次实际生成的目录名。

```powershell
node tests/fixtures/quota-render-evidence.cjs $baselineFolder $candidateFolder
```

导出只写入另一个临时目录。核对 `sourcesSHA256`、截图与 `images` 摘要、失败和未验证项。工作树验证以 HEAD 加实际加载文件的字节摘要为准。
