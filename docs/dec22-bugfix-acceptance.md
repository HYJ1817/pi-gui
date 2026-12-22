# 2026-12-22 问题清单修复验收

## 范围与身份

核对用户提供的 `BUG_LIST_20261222.md` 和 `pi-gui-test-report-2026-12-22.md`，合并重叠项后共五个问题。
两份报告的旧基线、Linux 本地补丁及历史测试数量不作为本次 Windows 通过证据。
“复制暂存输入”在合并基线已有；本次补齐的是显式丢弃入口。原报告列出的真实系统 IME、长上下文压缩和 Git 恶意配置专项未纳入本次修复。

- 基线：`main@3f40997afa322f286d5469b56f2485c37f29a1a1`，即已合并的 PR #185。
- 分支：`fix/dec22-provider-session-bugs`。作者验证对应此基线加本次工作区 diff。
- 行为提交：供应商链路 `9cb30b277c6bb7dda75e2c406efba9bbc53aba51`；暂存输入/补全/导出 `b47e382e494bf3e3e48a09dac2e61f756915a247`。证据提交只追加本报告、UI 专项驱动和档案，不改变上述业务实现。
- 交付身份：包含本报告的交付提交；可用 `git log -1 --format=%H -- docs/dec22-bugfix-acceptance.md` 定位。后续补报告不追认新行为已通过旧验证。
- 风险：高，涉及凭据传输、恢复输入处置和导出身份。授权覆盖修复、真实模型验收、提交、推送和 PR；没有合并或发布授权。

## 修复对账

| 问题 | 实现与回归 | 当前行为 |
| --- | --- | --- |
| 旧目录请求跨源转发认证头 | `lib/models-api.js`、`tests/models-api.cjs` | 全部重定向拒绝；双 origin 测试中目标端零请求，覆盖 Anthropic、Google、OpenAI |
| 供应商 headers 链路缺失 | `public/provider-management/`、`public/providers.js`、`server/provider-*`、`server/providers.js` | 高级设置、导入、新旧保存、重开、目录、单模型测试、Pi 配置接通安全客户端标识头；修改隔离旧授权和缓存 |
| 跨后端暂存卡缺少丢弃 | `public/runtime-draft.js`、`runtime-queue.js`、`sessions.js` | 显式确认，保护当前排队、其他会话、输入框草稿及并发新增输入；错误保持可见 |
| 中文标点后 @ 不触发 | `public/ui/inline-command-menu.js` | 支持中文冒号、逗号、顿号、左括号边界；保留 IME 守卫与纯路径插入 |
| 未发送会话导出误导 | `public/app.js`、`server/session-export.js`、`server/session-runtime.js` | 未发送入口按状态隐藏/提示；空会话、身份变化和未确认读取分开；导出继续使用项目外 TEMP |

headers 仅允许 `User-Agent` 和 `Originator` 的有界 ASCII 字面量。认证/路由头、命令前缀、环境插值、CRLF 和大小写重复均拒绝。
既有不透明 headers 留在原目标，不读回普通配置面。跨 origin 的 Models URL 不带推理 Key 或客户端标识头。
真实验收还发现 `supported_endpoint_types:["openai","anthropic"]` 导致目录条目整体拒绝；新增有界形状校验后忽略该字段，不据此推定模型能力。
字段与安全合同见[前端合同](provider-management-frontend-contract.md#客户端标识请求头)、[安全边界](security.md#供应商目录测试与导入)。

## 首次失败与定向回归

环境为 Windows、Node `24.22.1`。默认回归使用离线 fixture；写盘均为独立 TEMP。没有下载依赖或修改全局 Pi。

- 重定向新增断言：修前 54/60，六条预期失败；修后通过，随请求头路由回归扩为 64/64。
- 请求头合同/UI/落盘/网络四项新增用例初次 0/4；修后通过。后续补环境插值、缓存身份及不透明字段保留。
- 中文补全：修前 51 passed / 1 failed / 14 未执行；session-actions 为 14 passed / 4 failed；hotfix 为 45 passed / 6 failed。
- 目录真实形状补充回归初次 0/1，修后通过；builtin 最后一个 header 清空回归初次 0/1，修后通过。
- 旧适配器 headers 回归曾因 jsdom 跨 realm 对象形成不真实 fixture 而失败；改为页面 realm 的 JSON 数据后验证完整创建、修改、清空、重开及禁止字段不转发。
- 第二轮功能审查复现既有 builtin 继承端点投影缺口，纳入本次 headers 链路：header-only 覆盖重开初次 0/1；补投影后再验证清空重开仍为 0/1，补齐已有 builtin metadata 身份后通过。仅复用保存守卫同源的固定目录预设；自定义、非法显式地址、协议不匹配及 native OAuth 不推断连接。
- B1 并发故障注入：空/非空列表分支各注入新增行和同 writer 改文，修前四项均丢失并发输入且写共享列表一次；修后四项均保留且共享列表零写。marker 不可读时首次重建卡片用例也先失败、修后通过。原物理删除断言改为新合同的原始记录保留和读取过滤断言，没有删除既有用例。
- I2 的真实 Runtime adapter 合成子进程链路修前 58/61，三种已知空会话错误误返 502；F3 修前 61/67，六种后续状态读取失败误报身份变化。修后保留未知错误、真实身份变化、正常下载和 TEMP 清理回归。

| 验证 | 实测结果 |
| --- | --- |
| `node tests/models-api.cjs` | 64/64 |
| provider-management-contract、provider-overhaul-ui/backend、provider-network-policy、provider-management-ui | 265/265；旧 UI 适配器禁止字段增补后再定向 1/1 |
| provider-management-ui、provider-management-p5、provider-model-panes-overhaul | 208/208；与上一行有重叠，不累加 |
| provider-management-http、provider-config-store | 84 passed、0 failed、6 skipped，共 90；六项为已有 Windows ACL 环境资格跳过 |
| builtin 继承投影增量：provider-overhaul-backend、provider-management-http、provider-management-contract | 中间投影修复批次 84/84；最后补入清空重开及 OAuth 排除后定向 1/1。最终 PR CI 覆盖完整最终状态 |
| runtime-draft / runtime-conversation | 72/72、369/369，覆盖 B1 最终实现 |
| session-ux-p5-runtime-recovery / session-ux-p5-recovery / session-background-recovery / sidebar-menu | 54/54、11/11、6/6、39/39 |
| ui3-inline-commands / session-actions | 66/66、18/18 |
| hotfix / session-runtime / runtime-http | 67/67、26/26、19/19，覆盖 I2/F3 最终实现 |
| hotfix-ui / daily-use | 11/11、31/31 |
| canonical 分组入口校验 | 463 leaves，7 组；未在本地运行完整 `npm test`，完整证明交 PR CI |

ACL 跳过原因是共享 Windows TEMP 祖先含非可信写入/删除授权；未放宽资格，也不将 skip 计为通过。
没有构建或验收 Windows 发行包、安装、升级或 Linux 产物。

## 真实供应商与 Pi RPC

用户明确授权真实 Key 和模型调用。Key 通过私密输入交付，仅由验证进程读取；未进入仓库、argv、报告或原始日志。
供应商为用户报告的 `https://ps.air-outer.com/v1`，`openai-completions`，模型 `deepseek-v4.1-flash`。

| 层次 | 结果 |
| --- | --- |
| 同一 Key，不带客户端标识头的生产受限 transport | 目录和单模型测试均 HTTP 401，保留为负向对照 |
| 带头目录第一次调用 | HTTP 200，但解析器拒绝 `supported_endpoint_types`；补真实形状回归后修复 |
| 修复后生产受限 transport | 目录 HTTP 200，1 个模型且包含目标；单模型测试 HTTP 200、`inferenceVerified:true` |
| 生产配置仓储 | headers 正确落盘；文件只含环境变量引用，没有 Key 原文 |
| 已安装 Pi `1.11.0 --mode rpc` | 独立 agent-dir、session-dir、HOME、项目 TEMP；关闭工具、扩展、MCP、技能、上下文文件与启动联网；确认所选 provider/model |
| 真实聊天 | 返回预期 `OK`，`stopReason:stop`，117 input / 24 output tokens，stderr 0 字节；会话文件在 fixture 内 |
| 生产 Classic 导出 handler 接真实 RPC | 发送前 409 且提示先发送；发送后 HTTP 200，288182 字节 HTML，项目外 TEMP 清理完成 |

生产代码冻结后再次复验上述正向链路，七项检查全部通过：聊天为 115 input / 2 output tokens、stderr 0，非空导出 289946 字节。最终脱敏结果及受验源码摘要见 [真实调用证据](dec22-live-evidence.json)；上表保留前次成功批次数据，两批不混算。

真实 Pi 测试使用公开 RPC 协议与薄的应答关联器；不能据此声称完整 Electron→Registry→原生 Key 持久化链路已实测。
首轮配置检查曾错误地比较 JSON 键顺序；改为逐字段比较后通过，没有修改产品以适配该检查。
本次只验证指定供应商、协议、模型及 Pi 版本；不推定其他模型、原生系统 IME 或长上下文行为。

## 实际渲染、独立审查及交付状态

实际渲染脚本为 `node tests/dec22-bugs-electron.cjs --all`，是显式选择的专项入口，不加入默认离线 canonical。
使用真实 Electron、正常 Chromium 沙箱、生产 ESM/CSS 和可信键盘/指针；API doubles 只用于合成状态，未使用真实凭据。
截图与最小摘要见 [UI 证据](ui/dec22-bugs-evidence/README.md)。最终 sessions 70/70、未变的 headers 来源复用 171/171；分批共 241 次检查执行，去重 239 项、8 场景，永久保留 13 张代表图。历史 233 项不叠加。后续 builtin 投影改动只在服务端，不改变实际加载的 renderer/CSS；对应 UI 证据继续适用，后端真实重开另由回归和独立探针证明。

首轮独立功能/安全审查合计确认 B1（两审查重合）、I1、I2、F1、F3；没有把作者测试或真实模型结果冒充独立验收。

| 编号 | 确认问题 | 修正与复审状态 |
| --- | --- | --- |
| B1 / F2 | 丢弃的末次 localStorage 比较后可覆盖并发新增输入 | 已修复；独立不可变标记替代共享列表写入，第二轮安全复审 8 种交错均保留新输入、journal 零写 |
| I1 | 内置 header-only 配置清空最后一个头未持久化 | 已修复；空 override 明确删除，真实仓储清空/重开和不透明字段保留通过，第二轮功能/安全复审通过 |
| I2 | Runtime adapter 将空会话导出错误统一吞为失败 | 已修复；私有边界闭合错误码分类，生产 adapter/guardian/RPC 合成子进程回归及第二轮复审通过 |
| F1 | 旧兼容 UI 适配器遗漏 headers | 已修复；安全投影与显式修改意图接通，创建/修改/清空/重开及禁止字段回归与第二轮复审通过 |
| F3 | Classic 后续读取失败被误报会话变化 | 已修复；未确认状态与已证实切换分开，六种故障及真实身份变化回归与第二轮复审通过 |

第二轮独立安全/故障审查：新增 Blocker 0 / Important 0 / Nit 0 / Pre-existing 0，七个定向进程全绿，独立 TEMP 探针 37/37。独立功能审查：新增 Blocker 0 / Important 0 / Nit 0 / Pre-existing 1，实测 35 passed / 1 failed；失败即上述 builtin 继承配置重开，保留原失败并纳入修复。第二轮审查身份及最后两文件增量见 [审查身份](dec22-review-identity.json)。

第三轮仅针对 builtin 继承投影增量，两名新独立审查者均通过，新增 Blocker / Important / Nit / Pre-existing 各 0。功能实测：最终新增回归 1/1、原复现探针 1/1、独立 HTTP→生产 dialog→draft/commit→重启仓储→重开及边界探针 25/25，覆盖编辑、清空、重新添加和 14 种不推断连接的负例。安全实测：独立 TEMP 生命周期/负向探针 20/20、最终回归 1/1；未授权快照/缓存探针中的网络、环境值读取和原生凭据操作计数均为零。两次第三轮复审确认除该生产文件和对应测试外，其余 30 个受验源码/测试未变；生产 renderer 未变。没有未解决的 Blocker/Important，完整最终状态的 PR CI 仍待执行。

开发及本地分层验收已完成，独立审查已收敛。新建 PR 保持打开；完整 PR CI 和交付 SHA 在交付消息或 PR 中补充，CI 完成前不声称完整代码验收通过。未取得合并或发布许可。

## 回滚与数据边界

分别执行 `git revert 9cb30b277c6bb7dda75e2c406efba9bbc53aba51`（供应商）或 `git revert b47e382e494bf3e3e48a09dac2e61f756915a247`（会话行为）；若同时回滚，先会话后供应商。随后运行上述受影响测试并重新走 CI，不重置共享工作区。
无上游会话 schema 变更；不改用户项目、auth.json 或全局 npm。
暂存输入处置采用逻辑丢弃，标记保留完整原文本且没有自动回收机制，不能据此声称本地介质安全擦除。降级或回滚旧版可能重新显示原列表内的已丢弃输入，不能自动重发；具体生命周期见[运行恢复](runtime-recovery.md#显式丢弃暂存输入)。
