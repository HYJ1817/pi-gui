# Generative UI 代表证据

本目录只保留必要结构化报告和实际绘制截图。总体验收、失败、未执行场景及准确源码范围见[验收记录](../../generative-ui-acceptance.md)。目录中不同层次的通过不能合并成完整生产应用/模型 E2E 或原生安全通过。

下表是 2026-12-23 归档。当前分支复核见验收记录开头：I07 对应默认测试已通过；本轮原生安全套件 54/54；Widget UI 87/87。历史 24/25 与 I07 未解决结论仍保留，不回写成当时已通过。

| 证据 | 结果与范围 |
| --- | --- |
| [真实 Pi/模型](real-pi.json) | 27/27，222539ms；production backend + 合成 host 中 production frame，非整应用 |
| [原 HTML 客户端摘要](legacy-client-summary.json) | 36/36；真实生产应用、离线 Pi/SDK double、两次启动，原报告 SHA 保留 |
| [Widget 最终客户端 UI](widget-ui-report.json) | 86/86、exit 0、19 图；正常生产 Electron，read/state 使用注入夹具；11 个源码散列与最终文件一致；新增边界用 ACK 中继与同任务合成面板动作 |
| [原生失败](native-security-failed.json) | 24/25；UDP 0、TURN TCP 1，exit 1，正常沙箱；未取得网络隔离资格 |
| [独立功能复审](functional-review.json) | I01–I05 复查，原探针 5/5、新回归 6/6；明确排除 native/UI |
| [独立故障探针](fault-probes.json)、[补充控制](fault-supplemental.json)、[源码身份](fault-source-identity.json) | F1–F4 与补充控制；原生安全未在此授予资格 |
| [展示增量复审处置](presentation-review.json) | I06 独立复查通过；I07 未解决，其候选导致尺寸回归后撤回。第三轮未收敛，停止该类自动修补/复审循环 |
| [逐字节来源核对](provenance.json) | 代表图、模型报告、原生失败与旧客户端摘要的 SHA256；原件保留于本地 .shots |

实际查看了以下代表图。原 HTML 截图来自 36/36 完整客户端运行，真实模型截图来自合成 host 中的实际 frame，后者只有小视口，不用它证明应用布局或最终控件视觉。图片未经裁剪、缩放或编辑。

![Widget 深色宽窗右栏，原 iframe 保留输入和状态](widget-panel-dark-wide.png)

![Widget 浅色窄窗内嵌](widget-inline-light-narrow.png)

以上 Widget 图来自最终 86/86 专项。深色图左侧的子任务读取失败来自离线 Classic 夹具，该图只验收 Widget 布局；浅色窄窗展示滚动中的长内容，底部操作继续滚动可达。两图均非完整真实模型/后端同链截图。

![原 HTML 深色图表](legacy-chart-dark.png)

![原 HTML 重启后浅色窄窗筛选交互](legacy-restored-light-narrow.png)

![真实模型同组件 v4 的实际 frame](real-pi-frame-v4.png)

最终采用的 UI 报告时间为 `2026-12-22T20:01:18.587Z`，四个 live-return 均记录 sameFrame=true、输入保留、state={choice:7,saved:12}、scroll=120；边界检查还记录恢复前 busy=true、panel=false，返回后 disabled=false。完整 19 图在 `.shots/generative-ui/final-widget-ui-I06-20261223/`。后续未采纳 I07 候选也跑过 86/86，但其源码有已确认尺寸回归，明确不采用该报告作为最终资格。旧 81/81、37/1/43、driver 开发失败和对应原件均保留，最终通过不抹去失败。

所有运行数据与会话为自有 TEMP 合成夹具，不含用户真实会话、模型配置或凭据。未提交整套 71MB 旧客户端归档；完整原件、本轮失败和驱动快照仍保存在本 worktree `.shots/generative-ui/`。测试入口已随源码提交，可从仓库原路径复验。
