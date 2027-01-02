# B0E1 / C199 修复验收

## 范围与身份

基线为 `aff450e3f9c7ac0a4d70159c819c1833f102d62e`。工作区为
`C:\Users\21022\.codex\worktrees\pi-gui-b0e1-c199`，分支为
`fix/planner-empty-project-and-first-motion`；未切换或修改 `C:\pi-GUI` 的其他任务检出。
行为及本报告随同交付，最终报告提交可用
`git log -1 --format=%H -- docs/bugfix-b0e1-c199-acceptance.md` 定位；
精确 PR head、CI 和合并身份以 PR 为准。

用户已授权修复、提交、推送、创建 PR，最终 CI 全绿后合并；没有发版授权。
按最高影响采用高风险审查：新增跨项目的应用级只读文件诊断，保留项目接口隔离。

## 行为与相邻核查

### B0E1-1

当前 main 已由 `e85ae2847`（PR #201）修复，本次未重复修改项目过滤行为。
空 cwd 的 `GET /api/plans` 返回 `plans:[]`、`broken:[]`、`hasProject:false`；
有计划的项目正常列出并可操作，其他项目不串显。

| 入口 | 源码定位 | 结论 |
| --- | --- | --- |
| 计划 | `server/planner/index.js:742`、`server/planner/store.js:317` | 空项目两层返回空列表；详情在 `index.js:805` 拒绝无项目访问。 |
| 看板 | `public/session-board.js:124`、`:386`、`:395`；`public/session-board-model.js:36` | 无项目不进入；归属失效清空数据；过滤要求两边项目根非空且相同。 |
| 交付 | `public/session-delivery.js:175`、`:243`；`server/planner/index.js:699`；`server/git-routes.js:91` | 核对会话和工作区；空项目关联结果为空，Git 状态返回 noProject。 |
| 任务回顾 | `public/app.js:1663`、`:1681`、`:2422`；`public/task-checkpoint.js:24`、`:129` | Classic 需要有效项目和 owner；Runtime 绑定当前 record、owner、backend、branch、locator，无空 cwd 扫描列表。 |
| 项目任务 | `server/planner/project-tasks.js:28`、`:121`；`server/planner/index.js:605`；`server/planner/store.js:273` | 空项目无 scope 并返回 409；存储扫描也拒绝空根。 |

相邻入口未发现同类空 cwd 不过滤问题。前期定向验证
`project-tasks-server`、`session-board`、`task-checkpoint` 共 22/22；
`session-delivery` 原有测试及新增核查 15 cases 通过。

### B0E1-2

基线已有项目列表的通用读取不全提示。用户选择增加明确标注
「本机全部计划存储」的按需诊断，以定位无法证明项目归属的坏 JSON。

- 系统 → 存储 → 存储详情；Planner 提示旁的入口只导航、展开并聚焦，不自动检查。
- 点击检查后调用 `GET /api/system/storage?inspect=plans`，复用现有应用认证和本机路由校验；
  无额外权限开关、确认弹窗或任意条数上限。普通 GET 不扫描。
- 完整检查所有计划文件，显示数量、全部 basename 和闭合原因；不返回原始内容、
  解析错误原文、计划标题或项目根。项目列表仍只返回泛化提示。
- 复用项目列表的 `parseFile` 与 `revive`，默认 `recover:false`；不写盘或改变运行态。
- 重检替换旧结果；修好或删除后提示清除。不可读、目录替换、检查期间变化均不冒充零问题。

### C199-1

Runtime 模型首次确认时，如果之前统计读取没有可信来源，补一次已有的只读 stats 刷新，
登记确认后的基线；保留覆盖页的 `deferRead` 以及 owner、revision、session 校验。
首轮 `— → 0% → 2%` 与页面重开 `11% → 14%` 均可在同源变化时滚动。
未修改 `number-motion.js` 的 source、limit、reduced-motion 保护。
Classic 使用真实请求登记及响应分发回归，保留原断言。

## 验证与发现处置

- 最新定向命令：
  `node --test tests/system-settings.cjs tests/system-settings-ui.cjs tests/project-task-planner.cjs tests/number-motion.cjs`，
  84/84，0 fail、0 skip、exit 0。
- 前期受影响套件：`usage-quota` 378/378、`runtime-models` 115/115、
  `modules` 142/142、Planner 原套件 144/144；动效独立故障注入 6/6。
- `node scripts/run-test-group.mjs --validate`：525 canonical leaves，7 groups，exit 0。
- 首次本地 `npm test` 因新 worktree 缺少 ignored 预览资源而在 html-artifact-process
  出现 `fixture_timeout:server_listen`。干净基线可复现；运行既有离线
  `node scripts/sync-preview-vendor.mjs` 后该套件 9/9，准备后的完整 `npm test` exit 0。
  此完整运行早于后续诊断增量，不作为最终代码的完整证明；最终证明采用精确 PR head CI。
  原始日志分别保留在 TEMP 的
  `pi-gui-b0e1-c199-canonical-b0401a722b29425492467b0abfdb9e0c/npm-test.log`
  和 `npm-test-prepared.log`，未删除失败记录或减少断言。
- 独立功能审查发现诊断仅 parse、不 revive，可将语义损坏文件误报为零；补反例确认修前红，
  再复用完整读取校验修绿。独立增量复审 2/2，Blocker 0 / Important 0。
- 独立安全/故障审查发现枚举时目录替换后可能读取目标；补身份复核和回归后，
  枚举期间替换在打开文件前停止，scanned 为 0。最终诊断定向 6/6；独立 TEMP fixture
  确认运行态、文件字节、mtime、ctime 不变。最终复审未发现可证实的阻断项。
- `git diff --check` 无错误。无新依赖、模型请求或用户真实数据写入。

## 实际渲染证据与边界

Chrome `159.0.8154.113`，生产 renderer/CSS、TEMP 数据和回环 HTTP：
诊断覆盖 1320×820 / 700×600、深浅主题、窄窗 120% 字号、键盘触发、两个坏文件、
完整长中英文文件名、修复/删除后重检、不可读后重试、好计划可操作。
9 项检查通过，无页面异常、外网请求或横向溢出。

![窄窗 120% 字号下的全机计划诊断](ui/planner-storage-context-evidence/inspection-700-dark-scaled.png)

动效使用生产 index/CSS/usage owner，暂缓 bootstrap 并由回环 stats fixture 提供读数。
首轮四组宽窄深浅及重开场景观察到 12–13 个连续滚动帧，CSS 时长 200ms；
位置、焦点和滚动稳定，reduced-motion 无滚动层，浏览器退出码 0。
[原速动效记录](ui/planner-storage-context-evidence/context-normal-speed.webp)。

完整诊断 PNG/report 保留于 TEMP 的 `pi-plan-storage-render-RUKf9X/evidence`；
动效 report/summary、15 张首中末截图和连续帧保留于
`pi-c199-motion-347d8d73063241978c41579e105e5551/evidence`。
仅归档上述代表图与原速记录，未提交整套日志。

未验证：真实 Pi/外部模型、Electron 打包产物和安装升级；本次交付源码。
文件系统身份检查不是对抗并发文件系统写者的原子绑定保证。
回滚时分别 revert 诊断提交或动效提交即可，不迁移或改写计划数据。
