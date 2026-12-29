# 十方向任务工作台验收记录

日期：2026-12-29。检出：`C:\pi-GUI`，分支：`feat/reading-and-number-motion`。本任务按原授权完成同一分支的源码提交与推送，远程控制暂缓；不创建 PR、不合并、不发版。

## 身份与结论

起点为 `98411ab675cb824c16966e953443142d51fa4f8b`，其前两项提交为 `cc2bd033` 与 `98411ab6`。只读核对的远端 main 为 `747d85387090a678f6cd4b687de66862c344834f`，本轮没有合入 main。新增八方向及附带的导航、Diff 解释、Git 读取合并详见[功能合同](task-workbench.md)。

本报告所在交付提交可用 `git log -1 --format=%H -- docs/task-workbench-acceptance.md` 定位；最终 SHA 另见交付消息。验证对象为上述 HEAD 加本次工作区差异，报告和截图整理后不再修改业务行为。

风险：高，涉及分支与身份隔离、只读历史接口及 Planner 写入接线。开发和作者验证已完成；**独立复审未完成，尚不能记为代码验收通过或允许合并**。首轮独立审查曾发现限流绕过、过期提醒、行状态缓存、子任务跨分支、休眠恢复、迟到导航、压缩边界和 Classic 原生历史问题，已逐项补修及回归。第二轮在旧对话和本轮均因服务限制中断；本轮两个独立复审任务均返回 `403 Forbidden`，原因是当前分组不支持子代理派生。主会话完成了复核，不能替代该独立证据。

## 默认测试与失败处置

环境：Windows，Node `v24.22.1`，npm `11.19.1`，使用已安装依赖和 TEMP fixture。没有真实 Pi、外部模型、账号或真实项目写入。

`node scripts/run-test-group.mjs --validate` 确认 canonical 清单共 **484 条唯一命令、7 组**，包含 npm 生命周期。沿上次中断记录按同一清单累计验证：首轮 471 条成功、13 条失败，后续复测均退出 0。**这是累计验证，不是单次 `npm test` 全绿，也不是 PR/main CI。**Node 测试报告合计 8 个已有 skip：两个文件符号链接用例缺少 Windows 权限，6 个凭据存储用例因共享 TEMP 祖先权限不合格而拒绝运行。原生子代理组合套件为 301 个通过、1 个 skip。skip 不计为通过，其余可选专项的未运行保留在原始日志。

首次失败与后续结果都保存在 `%TEMP%\pi-quick-actions-2zD2n2`，清单、首轮分组记录在 `verified-groups/plan.json`、各组 `.jsonl` 和数字编号 `.log`；复测在 `recheck-*.log`、`serial-*.log` 与 `finish-*.log`。`final-canonical.json` 汇总每条命令的首次和最终结果、复测路径及交付文件摘要，不归档整套原始输出到仓库。

| 首轮失败 ID | 处置与结果 |
| --- | --- |
| 292、303 | 菜单、Tabs 和快捷键断言更新为已授权功能的实际结构，保留原动作并验证新增入口；复测成功 |
| 229 | 原 fixture 的 `workspaceEpoch` 为数字，改为生产协议的字符串；完整会话切换套件 61/61 |
| 273 | 共享 Electron 启动退出 `2147483651`；复制到 TEMP 后仍受夹具低完整性标记影响。去除该标记、使用同一份本地引擎后，正常沙箱的原 24 项断言全部通过 |
| 91 | 首轮与一次复测的取消归档未生效；本轮原样单例及完整 70 用例复测成功（582 断言）。原因未确定，不归为已修复的产品缺陷 |
| 80、299 | 分别为 TEMP 工作目录 `EBUSY` 和分组 TEMP 路径过长导致 Git `Filename too long`；使用原默认 TEMP 深度串行复测成功 |
| 300 | 服务端反向导入前端 scope 模块，改为服务端显式白名单投影，模块边界复测成功；本轮最终 138/138 |
| 418 | RPC/Registry 夹具启动超时；保留首错，原断言复测成功 |
| 325、326、356、454 | 子代理生产夹具超时、父作用域兼容及其他历史/启动检查失败；保留首错，串行复测成功。父作用域兼容修补保留完整身份校验 |

没有删除失败场景或降低安全断言。桌面夹具变更保留 `sandbox:true`、`contextIsolation:true`、`nodeIntegration:false` 及正常桌面资格断言，不使用 `--no-sandbox`。

本轮最终定向结果：

| 检查 | 结果 |
| --- | --- |
| `npm run test:task-workflows` | 29/29；另有会话交付 14/14 和 100/500/2000 行规模断言 |
| `npm run test:task-reminders` | deadline、重试、预算与 owner 边界检查通过；该入口不输出断言总数 |
| `node tests/runtime-fallback.cjs` | 80/80 |
| `node tests/compaction.cjs` | 24/24，包含两次 Classic 完整读取的正文变化、读空和忙碌状态拒绝 |
| `node tests/runtime-scope-ui.cjs` | 12/12，包含休眠只读导航、分支失效及两种迟到返回顺序 |
| `node --test tests/conversation-flow.cjs` | 61/61 |
| `node tests/session-scoped-mutations.cjs` | 70/70，582 断言，skip 0 |
| `node tests/provider-credential-desktop.cjs` | 正常沙箱 24 项断言 |
| `node tests/smoke.cjs`、`node tests/modules.cjs` | 分别 1380/1380、138/138；ESM bundle 检查、12 个新文档链接和最终 diff 检查通过 |

## 浏览器与规模证据

真实 Chromium 使用生产模块和 CSS，HTTP/SSE、会话和模型目录均为离线 fixture；这不证明真实 Pi 或供应商行为。代表截图与最小摘要见[证据目录](ui/task-workbench-evidence/README.md)。

本轮重新执行 `tests/task-checkpoint-shots.cjs`、`tests/subagent-receipts-shots.cjs`、`tests/workflow-templates-visual.cjs`、`tests/session-scale-chromium.cjs` 和 TEMP 中保留的联合驱动 `finish-joint.cjs`。回顾覆盖宽窄、深浅主题、窄窗英文与大字号；回执 150 项检查、26 张截图；模板 6 组矩阵；看板、交付与预算等联合检查 25/25。包含键盘、回焦、对比度、边界、来源展开及无隐式执行核对。

本轮 Chrome `159.0.8154.113` 的 2,000 会话单次样本：切换 29.3–42.9ms、未变化行刷新 3.6–6.6ms、搜索恢复 132.1ms；未变化行 DOM 写入 0，恢复动画 22 个，视口内 21 行均保留动画。之前恢复样本 685.4ms 及中间变慢的记录仍保留；这些是同机 fixture 样本，不是统计性能承诺。未减少可浏览会话数。

磁盘规模记录 `%TEMP%\pi-scale-disk-Dwih72\report.json` 的源码 SHA-256 与本轮 `server/sessions.js` 一致，复用其 100/500/2000 个真实原生形状文件的结果：2,000 条首次解析 23,243ms；两次暖读取 896/912ms、重新解析均为 0。该记录仅证明本地 NTFS fixture，不证明跨进程持久缓存或真实大正文性能。

## 未验证与回滚

尚缺独立功能与安全复审；未执行真实 Pi/外部付费模型、PR/main CI、安装升级或重新打包。交付为源码，Web 可见入口为仓库 `npm start`；现有 `dist-app` 可执行产物不包含本轮资格证明。

没有数据 schema 迁移。回滚时先撤回功能交付提交，再按需撤回独立的桌面/会话 fixture 提交；若一并撤回先前两项，另撤回 `98411ab6`、`cc2bd033`。模板偏好为版本化本地记录，旧代码忽略；任务提醒和人工意见仅存内存，重载即可释放。不得通过删除用户项目、原生历史或全局配置回滚。
