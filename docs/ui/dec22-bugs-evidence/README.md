# 2026-12-22 问题修复 UI 验收

最终 session UI 已按 Fermat/Hegel 冻结后的实现重跑通过：70/70 检查，0 失败、0 异常，退出码 0。headers 六组矩阵复用已通过的 171/171 检查及对应截图；相关来源摘要全部一致。结论覆盖真实正常沙箱 Electron 中的生产 renderer/CSS 和声明的 API doubles。真实 Pi、模型及供应商请求由父代理另行验收。

## 批次与数量口径

| 证据 | 检查 | 场景 / 捕获 | 本次用途 |
| --- | --- | --- | --- |
| 原始成功全批次 | 233/233 | 8 / 38 | B1 前历史结果；旧 sessions 已被最终重跑取代，不加进最终合计 |
| [headers 复用子集](headers-final/summary.json) | 171/171 | 6 / 24 | 从原始报告提取的 headers 检查及 3 项公共检查，非新跑的独立批次 |
| [冻结后最终 sessions](final/summary.json) | 70/70 | 2 / 14 | 最终 marker、确认文案、中文 @、导出代表场景 |

最终分批合计 241 次检查执行，包含两批均执行的正常沙箱与无外部联网两项公共检查；按检查名称去重为 239 项。它不是单次全量 239 或 241 项运行，也不与历史 233 相加。最终共 8 个场景、38 次捕获（复用 24、本次 14），永久只留 13 张代表 PNG（headers 6、sessions 7）。冻结后新增两条确认层实际隐藏断言，使 sessions 从先前 68 项增至 70 项。最终批次无失败或跳过；未验层另列。

## 源码与运行身份

分支 fix/dec22-provider-session-bugs，HEAD 为 3f40997afa322f286d5469b56f2485c37f29a1a1 加对应批次未提交实现。[source-reuse.json](source-reuse.json) 保存报告 SHA-256、生产 diff SHA-256、跨批变化、复用来源清单及截图哈希。headers 原报告生产 diff 摘要为 f1d3cf0c…f16a805；最终 sessions 为 1ca3b519…139198。

复用时重新计算 production dialog.js 的完整 45 模块依赖闭包，并核对实际服务过的 HTML、CSS、字体等资源，共 89 项 SHA-256 全部未变。原始全批次到最终批次变化的是 runtime-draft.js、sessions.js、runtime-queue.js 与 providers.js；逻辑丢弃修复由最终 sessions 重跑覆盖。providers.js 的 F1 是旧适配器数据映射，且不在 native provider dialog 的依赖闭包中；headers 输入组件、布局及 CSS 未变化。复用范围限定为 headers，不继承旧 sessions 结论。最终 sessions 实际加载的 340 项来源在运行结束及交付核对时均一致。

后续第三轮前只补 `server/provider-management.js` 的 builtin 继承端点投影及后端回归，没有修改 renderer/CSS 或本驱动。上述来源摘要仍适用；该真实后端重开路径由父报告中的离线回归与独立功能探针验证，不从 API doubles 截图推定。

Windows，Electron 44.4.3 / Chromium 152.0.7977.130，sandbox:true、contextIsolation:true、nodeIntegration:false，无关闭沙箱的 fallback。原位置 Electron 在 JS 启动前以 0x80000003 退出，改用现有同版本运行时的离线 TEMP 副本；73 个文件逐一 SHA-256 对照一致，EXE 摘要见 [launch.json](final/launch.json)。仅对任务 TEMP world 设置低完整性标签，userData、sessionData 和合成状态均隔离在独立 TEMP，没有读取用户 Pi/auth。

真实窗口建立焦点，以 Electron 指针、键盘和 insertText 互动，记录 isTrusted 事件。正常沙箱 offscreen 绘制；最终截图等待动画帧和新 paint 事件，已目视复查菜单、确认和稳定完成态。请求窗口 1320×820、700×600，实际 CSS 视口 1320×821、700×601，DPR 1。headers 窄窗另验 fontScale 1.5，输入计算字号从 12px 到 18px。每张图的主题、视口、字号、几何和实际样式表见对应 summary。

## 实测范围

| 场景 | 实测结果 |
| --- | --- |
| headers 六组 | 宽窄 × 深浅，加窄窗深浅 150% 字号；shared input 边界、Tab/focus-visible、非法值、错误焦点、修正、保存 connection.headers、一次 commit、再开回读均通过。长英文服务名与合成头值覆盖窄窗排版。 |
| headers Escape | 第一次从高级设置返回服务配置，第二次关闭；长输入在单行内滚动，150% 字号时纵向滚动且保存操作可达。 |
| 中文 @ | 生产 Classic #input 中，中文冒号、左括号、逗号、顿号后的 @hel 出现 docs/hello.md 候选；Enter/Tab 接受后保留标点、插入纯路径，不发 prompt。 |
| 未发送导出 | Classic 零消息及无 owner Runtime 的 More 菜单没有 #btnShare；live owner 零消息 Runtime 读取匹配 sessionId 的 get_state 后提示先发送，不请求 /api/session-export；有消息导出携带捕获的 X-Pi-Gui-Runtime-Owner。 |
| 恢复暂存 | 完整 locator，旧 backend markPendingRun 后 seed 新 backend，生产 conversation 与 sidebar preview 显示卡片。菜单打开“丢弃暂存输入”，纯文本确认合成内容，文案明确“标记为已丢弃”“原始本地记录可能继续保留”。Escape 取消保留卡片；danger 确认后卡片与菜单入口消失、确认层实际隐藏，composer 草稿保留，不发 prompt。 |
| B1 marker | 丢弃前后共享 `:unsettled` 原文字节一致，存在独立 `:discarded:<id>` 标记；验证逻辑丢弃，不承诺物理擦除。 |
| 布局与互动 | 无水平溢出、弹层位于视口内、真实可信输入事件存在、生产 app 无未捕获错误。sessions 只验深色宽窗和浅色窄窗代表场景，未扩展旧路径全矩阵。 |

供应商界面使用生产 native ESM；app 场景用现有 tests/esm-bundle.cjs 链接 public/app.js（293 模块），加载生产 index.html/CSS。provider snapshot/cache/draft/commit 以及 app fetch/EventSource/下载是离线 doubles。保存回读验证 renderer 合同，不证明后端真实持久化。未建立新通用 UI 规则，因此未修改全局设计规范。

## 永久代表图

| 内容 | 路径 |
| --- | --- |
| 宽窗深色错误焦点 | [headers-wide-dark-invalid.png](headers-final/headers-wide-dark-invalid.png) |
| 宽窗浅色保存回读 | [headers-wide-light-reopened.png](headers-final/headers-wide-light-reopened.png) |
| 窄窗深色保存回读 | [headers-narrow-dark-reopened.png](headers-final/headers-narrow-dark-reopened.png) |
| 窄窗浅色错误 | [headers-narrow-light-invalid.png](headers-final/headers-narrow-light-invalid.png) |
| 窄窗深色 150% 字号 | [headers-narrow-dark-font150-reopened.png](headers-final/headers-narrow-dark-font150-reopened.png) |
| 窄窗浅色 150% 字号 | [headers-narrow-light-font150-reopened.png](headers-final/headers-narrow-light-font150-reopened.png) |
| 中文候选 | [sessions-dark-chinese-mention.png](final/sessions-dark-chinese-mention.png) |
| Classic 未发送 More | [sessions-dark-classic-unsent-more.png](final/sessions-dark-classic-unsent-more.png) |
| Runtime 未发送 More | [sessions-light-runtime-unsent-more.png](final/sessions-light-runtime-unsent-more.png) |
| Runtime 零消息提示 | [sessions-dark-runtime-zero-message.png](final/sessions-dark-runtime-zero-message.png) |
| 恢复卡片和丢弃菜单 | [sessions-dark-recovery-menu.png](final/sessions-dark-recovery-menu.png) |
| 最终逻辑丢弃确认 | [sessions-light-recovery-confirm.png](final/sessions-light-recovery-confirm.png) |
| 丢弃完成，输入草稿保留 | [sessions-light-recovery-discarded.png](final/sessions-light-recovery-discarded.png) |

summary 中 retained:false 的图仅在 temporaryPath 指向的 TEMP，不是永久证据链接。docs 中没有失败整批、过程日志或旧 sessions 批次。

## 中间失败及恢复

早期环境与驱动失败未算作最终通过：原 Electron 启动前退出后，用逐文件核验的同版本 TEMP 运行时恢复；驱动曾错误预期两条 header 错误、一次 Escape 关闭，核对后按生产的单条合并错误及两层返回合同验收。隐藏 offscreen 未建立焦点、Classic fixture 未置 ready，分别通过真实窗口焦点和正确项目初始化恢复。B1 后复用同一旧请求身份的 fixture 被既有丢弃标记正确抑制，改用各主题独立请求身份，未删除 tombstone。功能断言完成后曾抓到旧确认等待帧，最终改等新 paint 并目视确认稳定完成图。失败和中间批次只留 TEMP，未长期归档到 docs。

## 复跑与未验层

入口：[tests/dec22-bugs-electron.cjs](../../../tests/dec22-bugs-electron.cjs)。显式选择 --headers、--sessions 或 --all；例如 node tests/dec22-bugs-electron.cjs --sessions。需要同版本 TEMP 运行时时，将 DEC22_ELECTRON 设置为 launch.json 的 binary 路径。默认输出全部进入新的 TEMP，只有显式 --retain-success 才将成功摘要和选定图写到 docs/ui/dec22-bugs-evidence/final；该目录已存在时拒绝覆盖。headers-final 是本次明确保留的复用子集，不是脚本默认输出。脚本是 opt-in，未修改 package.json、其他测试或默认测试链。

未验：真实 Pi/账号/模型、供应商头实际网络传输、后端真实持久化、原生凭据桥与存储、安装/打包产物、其他 OS/DPI、完整 npm test/CI、恢复并发与故障注入的完整矩阵。父代理负责这些分层证据的汇总和独立审查。本专项仅修改授权测试与证据目录，没有 commit/push，也未启动子 agent。
