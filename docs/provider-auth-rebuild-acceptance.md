# Provider Auth 重构验收材料（阶段证据与历史未通过记录）

2026-12-06 状态核对：[PR #117](https://github.com/HYJ1817/pi-gui/pull/117)已合并。
以下“当前 PR”“待新 CI”“无合并授权”均描述 2026-11-29 收尾时的证据与授权，
保留原失败和未验证项，不把后续合并追认为这些历史运行成功；也不据此宣称已发布。

初始日期：2026-11-28；收尾更新：2026-11-29。本文按证据对应的源码范围分别记账，不把局部通过拼成整树通过。
当前合同见[供应商认证](provider-auth.md)和[管理前端合同](provider-management-frontend-contract.md)，
参考范围与许可见[冻结源码对照](provider-auth-rebuild-reference.md)。

## 1. 身份、范围与授权

- 当前 PR #117 分支 `feat/provider-auth-rebuild`；本轮收尾起点 HEAD：`6e9cde5362e44da1a2051427082745333a58fa7f`；冻结 main 基线：`97d66dc6b91c759748c41db60a37aa6a23b4405c`。
  收尾增量包括四个真实形状 OAuth fixture、TEMP 存储夹具私有目录 ACL、共享 Danger ink/两处辅助文字对比度、OAuth scrollport 焦点留白、废弃认证 renderer/CSS 清理与相关 smoke/CDP 驱动迁移；不修改认证后端校验、原生凭据窗口或隔离边界。
- 原实现、测试与文档差异仍按各 owner 分批管理。2026-11-29 收尾另修订
  `tests/provider-management-p5.cjs` 中已被新 OAuth 账户 modal 取代的旧 `.pm-auth-view` 断言；
  当时不改凭据存储产品代码或 `package.json`，也未运行完整 `npm test`、credential-desktop、`test:exe` 或构建。
- 完整 canonical 由当前 PR CI 提供，本地不运行完整 `npm test`。此前拒绝的调用属于历史；用户随后明确要求真实 Electron 运行 `tests/provider-credential-desktop.cjs`，本轮已按该授权运行并保留失败，详见 §4.8。
  PR CI run `46171569428` 已完成但失败；收尾 head `f1056344…` 的 run `46209346577` 也已结束失败，canonical **未通过**。最新 CI、模型路由 fixture 修正及基线阻断分别见 §4.9，新提交仍待新 CI，不覆盖历史失败。
- 用户此前授权按回滚边界提交、推送并创建 PR 等待人工；没有 merge、tag 或 release 授权。
- 风险为**高**：认证、凭据、worker/HTTP 边界、配置写入与退出。独立功能审查、静态安全审查、GUI、产物和 CI
  是不同证据层，任一不能替代另一项。

## 2. 现有代码事实（合同，不是验收结论）

| 主题 | 当前事实与 owner |
|---|---|
| 凭据与认证协议 | Pi SDK/AuthStorage 是 OAuth 协议和 Pi 原生凭据事实的唯一 owner。GUI 不新增 OAuth secret store、第二账户凭据库或 renderer 原始凭据。Pi 的 callback、PKCE、token refresh 与持久化由 Pi 管理。API Key 的既有受限 Electron 输入链保持独立；普通 renderer 不接收原始 key。 |
| Flow 与观察 | `server/provider-auth.js` 是唯一用户级认证 flow owner。登录、退出共用 `public/provider-management/oauth-session.js` 的单一 session/poller；管理页的 freshness GET 是一次性核验，不是第二 flow/poller。 |
| OAuth 方法资格 | 资格来自当前 Pi Runtime descriptor 实际公开的 OAuth method 和 `canLogin`，不由名称、存储身份或 `isSubscription` 赋予。`isSubscription:true` 分类为 subscription，`false` 为 oauth-account，缺失/未知为 oauth 中性分类。API-key-only provider 不生成 OAuth tile；mixed provider 保留 API-key 独立 tile，并可另呈现 OAuth method。 |
| 管理身份投影 | `serviceId=providerId`；`source` 为 `configuration/native-oauth`，configuration 优先。`authentication` 为 `{credentialStored:boolean|null,configured:boolean|null,remoteVerified:null}`。native-only 的 `connection:null`、`models:[]` 合法，不代表失败。 |
| Metadata marker | `metadata.services[id].source:'native-oauth'` 只保留历史身份/UI hint，无授权力；不能证明 credentials present、不能创建 OAuth method/canLogin/connected，也不能作为 commit 许可。metadata-only commit 必须另经私有 fresh inspect 证明 `present:true/type:'oauth'`。每个管理 GET 都 fresh-read，并对 native identity 独立 inspect；读取失败或 SDK/inspect 不一致时保留可识别身份、将认证事实降为 unknown，管理 freshness=false。 |
| 终态 freshness | auth GET 顶层 `readbackFresh` 必须显式 boolean。后端 login 只有 fresh post-write read 且目标槽 `authenticated:true/authType:'oauth'/credentialStored:true` 才能 success；logout 要 fresh `credentialStored:false`。 |
| Renderer 登录 | 终态后必须另做独立 auth GET；核对 `providerId/operation/flowId/generation/revision` 与同一 terminal，并要求 `readbackFresh === true`、目标槽与操作相符。POST 旧 terminal 不够；missing/false/error/timeout/foreign/older/contrary/unknown 均不能 `onAuthenticated`。 |
| Renderer 登出 | 还需独立 management GET，顶层与 `auth.readbackFresh` 均严格 true，且同一 provider 的账户事实为 `credentialStored:false`。失败不等于落盘回滚；稍后 fresh read 可更新当前事实，但不追认旧 failed flow，重试不重放 login/logout。 |
| Runtime sync | 生产 `provider-config-sync` 只读核验，不 restart、不 `set_model`、不改当前/项目/Pi 默认模型或终止会话。认证 success、配置 saved 与同步 applied/synced 是分立事实。 |

## 3. 冻结基线与历史失败（保留，不冒充本轮结果）

准确 main CI：[run 46123799395](https://github.com/HYJ1817/pi-gui/actions/runs/46123799395)，head 为上述 HEAD，最终
`completed/failure`，`CI gate=failure`。faults 首个 leaf `tests/html-artifact-process.cjs` 为 **9 tests：3 pass / 6 fail / 0 skip**，
`duration_ms=15762.7594`；该组另 **21 leaf 未执行**。首错为 typed ref 发布断言触发 `html_store_unavailable`，后续缺 ref 的访问有级联失败，
不能解释成六个独立根因。本轮不修无关 artifact 产品/测试。

| 历史定向记录 | 数字与限制 |
|---|---|
| `npm run test:auth` | exit 0，**110/110 手写 check**，wrapper 6419ms；这是冻结旧基线，不是本轮 auth 结果。 |
| `node tests/provider-auth-runtime.cjs` | Node v24.22.1，exit 0，**75/75 手写 check**，wrapper 823ms；只记直接 Node 调用。 |
| `npm run test:provider-management` | **187 Node tests：184 pass / 3 fail / 0 skip / 0 cancelled**，Node duration `214756.5121ms`。三处 `provider-config-store` credential storage 正向资格失败，根因未定；不能归因为环境假红，不能删除或 skip。 |
| `npm run test:provider-p2` | policy **40/40**、opening **5/5**、bridge **43 assertions passed**；desktop `key_input_unqualified` 后 timeout。原 runner 摘要 `2/4` 与逐行 `3 PASS` 不一致，原样保留，不统一分母。 |
| 被拒的独立动作 | 08:16:29.624Z 本地完整 `npm test` 被拒且从未启动；独立 desktop 调用也被拒且未启动。但更早已获准的串行命令随后确实运行了 desktop 子步骤并 timeout，不能抹掉。 |
| 不可信 npm exec | 曾有 `npm exec -- node tests/provider-auth-runtime.cjs` 输出 `node@27.0.0-alpha.0.2.0` 将安装的警告；是否真的下载/安装未核实，虽输出 75/75、exit 0，不作为可信证据。后续直接 Node 24 的 75/75 独立记录。 |

## 4. 本轮可复查证据（按运行与源码范围分账）

### 4.1 A-owned 后端 source-ready

原始实物：`C:/Users/21022/AppData/Local/Temp/provider-auth-backend-source-ready-20261128-f74c72/`
中的 `proof.json`、`handoff.md`、`provider-auth.log`。证明范围为 A-owned 13 个文件，Node `v24.22.1` / Windows x64；运行前后
owned manifest/diff 均稳定。proof manifest SHA-256 为
`30bb65b74ecc3384a9cf24654b586cda92f461bf7b9c737933d1d2494d985de8`，限定 owned diff SHA-256 为
`54c690f72172c5d7ca9e640da07dbccf2b89922acf8f8bdf403c59225ebf1e02`。

| 命令 | 实测结果 | 证据边界 |
|---|---|---|
| `node tests/provider-auth.cjs` | **135/135 手写 check**，0 skip，exit 0，`9278.9625ms` | `proof.json` 与完整 `provider-auth.log`；不含可选 packaged 分支。手写 check 内多个 assert 不逐个计数。 |
| `node --test tests/provider-credential-sdk.cjs` | **22/22 tests**，0 fail/skip/cancel/todo，exit 0，`15312.7739ms` | 前轮同会话实际输出；没有单独归档 stdout，不重跑、不伪造日志。 |
| `node --test tests/provider-management-http.cjs` | **31/31 tests**，0 fail/skip/cancel/todo，exit 0，`110714.0137ms` | 前轮同会话实际输出；没有单独归档 stdout。覆盖 cold native-only、fresh inspect、marker 与真实 OAuth method 分类等。 |
| `node tests/provider-auth-runtime.cjs` | **89/89 手写 check**，exit 0 | 自定义 runner 未报告独立耗时；前轮同会话工具输出，无单独 stdout。 |
| `node tests/server-security.cjs` | **44/44 手写 check**，exit 0 | 自定义 runner 未报告独立耗时；前轮同会话工具输出，无单独 stdout。 |

上述 22/31/89/44 是作者定向结果，不等于独立功能/安全审查，也不组成统一 assertion 总数。A-owned 实测覆盖 fresh-read、实际 worker URL、
合法/危险 URL、登录/退出落盘后 list timeout 不准 success、后续 fresh GET 只更新当前事实、旧 failed flow 不追认，以及 Runtime sync 不 restart/set_model。

### 4.2 C-owned 最终四文件及相邻回归

原始实物：`C:/Users/21022/AppData/Local/Temp/pi-gui-c-close-SGHMXw/`。

| 命令 | 结果 |
|---|---|
| `node --test tests/provider-oauth-session.cjs tests/provider-oauth-login.cjs tests/provider-management-contract.cjs tests/provider-management-ui.cjs` | **183/183 Node tests**，0 fail/cancel/skip/todo，exit 0；Node `12519.6856ms`，wall `12661ms`。 |
| `node tests/ux-state.cjs` | **15/15**，wall `8240ms`。 |
| `node tests/session-ux-phase4b.cjs` | **109/109**，wall `13007ms`。 |
| `node tests/settings-acceptance.cjs` | **19/19**，wall `1082ms`。 |
| `node tests/smoke.cjs` | **1339/1339**，wall `73903ms`。 |
| `git diff --check`（该次作者记录） | exit 0。 |

后四项自定义输出没有统一的 Node skip 字段；尤其 settings/smoke 不把未报告的 skip 伪写成 0。C 的旧 **182/183** 失败史保留：修复账户回读按钮中英翻译与旧占位断言；最终结果不抹掉历史，不报告删除旧断言。

### 4.3 QA 跨层首轮、失败分类与独立 UI-only 续跑

首轮原始实物：`C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-final-8BpUZB/cross-layer-QOY0m4/`
中的 `result.json`、`output.log`；失败分类为同根目录 `four-failure-classification.md`。命令为
`node --test tests/provider-auth-rebuild-integration.cjs tests/provider-auth-rebuild-ui.cjs`，exit 1，wall `473373ms`，源码/仓库在该次运行前后稳定，
source digest `9e95ce714f8b5d8f0385462aac8ebca3ca6a0f5761057d99e0f920cc8b98ceb2`。

- 共 **73 tests：69 pass / 4 fail / 0 skip / 0 cancelled / 0 todo**；integration **25/25、456 assertions**；UI **44/48、910 已执行 assertions**。
- 四个红项均保留原始失败并分类：mixed provider 的 API tile 测试按错误字段 `providerId` 而非静态 catalog `id` 查找；DeepSeek 预设端点被测试误当成 custom 输入框；native metadata 保存遗漏真实的 inherited-selection 二次确认；logout 多阶段 fresh GET 用单段 10 秒观察超时，稍后同一流程自然完成。分类指向驱动选择/等待假设，不把这些诊断升级成已证实的产品缺陷，也不声称 Chromium 体验延迟已通过。
- 最小修订仅 QA-owned `tests/provider-auth-rebuild-ui.cjs`：静态 API 按 `id`、预设端点验证真实配置条、执行真实确认、logout 使用身份/阶段约束的有界观察；保留原断言与两次 logout，不重放原生操作。
- `bridge-ui-source.json` 证明 UI-only 续跑相对首轮仅该 QA UI 测试文件变化；source digest 从首轮 `9e95…` 到该次 `6b4b33f2c2b9686969429adbdd54d58092acf3c9823fb4ca6c47e917a4458b70`。因此原 integration 的 25/25、456 assertions 仍只绑定首轮旧运行；不能把两个结果合称新树 73/73。

UI-only 原始实物：`C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-final-8BpUZB/ui-QF1ICa/`
的 `result.json`、`output.log`。独立命令 `node --test tests/provider-auth-rebuild-ui.cjs` exit 0，**48/48 tests、971 assertions、0 skip/cancel/todo**，Node `434680.9031ms`，wall `438228ms`；`sourceStable=true`、`repositoryStable=true`，运行绑定上列 digest `6b4b…`。这是 UI jsdom/生产 ESM 的独立层，不是实际 Chromium GUI。

### 4.4 Chromium GUI 历史累计证据（当时未通过；保留各轮差异）

原始运行、错误历史及截图仍保存在 TEMP；最终汇总目录为
`C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-close-4oWM72/`，机器可读报告为 `close-outcome.json`，
截图核验清单为 `visual-review.json`。TEMP 文件会清理，本文记录哈希、范围与失败状态，不将旧运行拼成一次全矩阵通过。

- 最早 Chromium `wide-dark-zh` 曾有 **59 checks：58 pass / 1 fail**，ID `backend-login-freshness-explicit`；首轮 freshness 失败仍保留为**未分类历史**，不能追认通过，也不能只凭后续运行给原失败归因。更早两次 boot 未就绪尝试各为 **0 checks / 0 PNG**，不算 GUI 失败或通过。
- 后续两轮 `--collect-layout` 选定覆盖的六个常规组各 **317 checks / 27 PNG**，合计 **1,902 checks / 162 PNG**。运行源码并非完全同一版本：前两组 digest `50e1def0…`，后四组 digest `71a2e886…`。这些运行各自有布尔 checks 通过，但保留了当时的布局 finding；不代表最终源码的全量 8 组。
- 最新 CSS/fixture 源码 digest `48cc1a46f164e908adea23d62f55bcc9191d7eea5cab06338a05338954f2dd0b` 下，仅补跑 `narrow-dark-en-large` 与 `narrow-light-en-large` 两个 700×600、150% 字体组：**640/640 behavior checks、54 PNG**，各组 **320 checks / 27 PNG**；没有重跑旧六组。两组截图均由作者实际逐张查看（54/54）。六个旧组与这两组的跨版本选定覆盖为 **2,542 checks / 216 PNG**，不能表述为一轮当前源码 8 组全矩阵通过。
- 两组新增各 3 个账户 success 检查，没有删除旧断言。账户浅色 logout success 从 **2.722:1** 修复为 **5.514:1**，深色实测 **6.787:1**；使用既有 `--ui-success` / `--ui-success-surface`，18px、常规字重、`role=status`，最低门槛仍为 4.5:1，整个成功提示在截图中可见。
- Chromium `--collect-layout --from-case narrow-dark-en-large` 保留 **5 个失败 capture / 9 个 issue**，故命令 exit **1**，UI acceptance **NOT PASSED**。finding 为共享 Danger 深色 **4.423:1**，以及既有 API Key 提示：深色 **3.424/3.578:1**、浅色 **1.977/1.797:1**。这些按当前证据归为既有规则、未解决、未获豁免；没有降低 4.5 门槛或覆盖共享按钮。两组中部分长账户正文/失败提示位于内部滚动区之外，截图报告明确记录裁切，不声称所有内容同时可见。
- 旧两轮矩阵共保留 **18 个 failed layout surfaces / 30 issues**；该累计旧记录继续有效，不能被新组的结果覆盖。旧 150% 深色组 EPERM 中断及初轮未分类异常仍是失败/未分类历史，不追认通过；续采使用全新 TEMP world，没有重放失败 world 的登录或退出。
- EPERM 处理只影响测试 TEMP 原子替换：受控 Windows 读句柄能复现 rename `EPERM`，释放后同一源/目标替换成功（342ms）；原现场占用者未知。新增 fixture 对 Windows `EPERM/EBUSY` 最多重试 6 次、等待合计 385ms，校验源/目标身份及字节不变；非白名单、内容/身份漂移与耗尽均失败并保留错误，不 unlink、不换写入路径、不重放原生认证操作。定向回归覆盖 8 个 atomic fixture 用例与 4 个既有 mutation/readback 用例：**12/12 tests、223 assertions、0 skip/cancel/todo、exit 0**，wall `26087ms`。raw probe 的 checks 元数据不一致（标 7、脚本 6 个 assert），不用于分母。
- 最新 `node tests/provider-auth-rebuild-chromium.cjs --check-driver` 为 **42 checks、exit 0、wall 1505ms**，仅静态检查；不是浏览器运行或 GUI 验收。

本轮累计汇总、源码桥接、完整逐图观察和原始失败文件分别见 `close-outcome.json`、`source-bridge.json`、`visual-review.json`、`continuation-14yQmU/result.json` 与两轮早期 collect 证据；当前作者视觉检查不是独立审查。

### 4.5 收尾前独立审查、canonical 与产物历史

- 先前独立后端及前端静态安全审查各报告 **HIGH 0 / MEDIUM 0**；其中一份明确没有可用 diff/baseline，属于受限初步审查，且没有动态测试或真实 OAuth，不能扩展成当前整树安全 sign-off。
- 完整功能复审由用户指定星驰 6.1 Sol max 执行。首轮完整 diff review 确认 **Important 2 / Blocker 0 / Nit 0**；两项缺陷及其修复证据见 §4.6。修复后的增量复审结论为 **Blocker 0 / Important 0 / Nit 0**，两项修复通过定向回归与双主题窄范围 Chromium 验证。
- 完整静态安全复审由用户指定星驰 6.1 Sol max 执行，使用只读 Git 检查和仓库搜索实际检查当前 worktree 对 HEAD 的改动；覆盖 22 个 tracked 与 5 个 untracked production 文件。结论为 **HIGH 0 / MEDIUM 0（门槛置信度 ≥8/10）**，没有生产区域被跳过。该审查为静态只读，不含测试、真实 Pi/OAuth、网络或动态浏览器验证；不等于绝对安全保证。此前一次接收空 diff 的初步审查不作为完整 sign-off。
- 当前 PR 完整 canonical 由用户预先选择。PR #117 的 run `46171569428` 已结束且 gate 失败（详见 §4.8）；其结果不是通过证明。fixture 修正推送后，需由新 run 的全部 CI 分组与最终 gate 验证。没有真实第三方 OAuth、真实 Pi 授权、远端账号有效性或真实推理结果。
- `package.json` 差异仅为 `scripts`：既有 `npm test` 次序保留，canonical 命令 leaves 从 **367 增至 369**；OAuth 两文件与 rebuild 两文件各注册一次。`test:provider-auth-rebuild:chromium` 是单独 GUI alias，不进入 canonical。注册、`--validate`、`--check-driver`、`--check-safety` 及链接静态检查不算测试执行。
- 正式 SEA 命令 `npm run build:exe` **确已启动**，wall `4677ms`、exit **1**。`sync-preview-vendor` 新增 ignored `public/vendor/file-preview` **363 个文件 / 14,336,763 bytes**，发现 `public/vendor/file-preview/exceljs.js` 造成 source identity 变化后按 guard 停止；这是源码身份漂移停止，**不是观测到的编译器错误**。生成文件被保留且不纳入 Git diff；没有替换或继续构建。taskkill 返回 128，不足以单独证明清理完成；随后只读进程扫描未发现匹配构建进程。最终源码身份从已测试的 `48cc1a46…` 变为含新增 vendor 的本地树 `fa687918…`，既有文件投影 digest 与 tested source 相同，但新 vendor 文件没有 GUI/产物验收。
- 正式目标 `build/Pi GUI.exe` 不存在；exe 字节数、SHA-256、嵌入 public/server/worker 一致性均**未运行、无证明**。构建脚本/现存已跟踪产品文件未被同步过程修改。App 仍受 fresh-checksum 预检阻塞，未使用本地 ZIP、代理或跳校验入口。既有 Liberation 1.07.4 源码对应审查仍需解决；vendor 生成或未来构建成功不等同再分发许可。当前修改**跑源码版才看得到**。

### 4.6 两项 Important 修复与 2026-11-29 回归

首轮完整功能复审发现的两个问题均在本轮最小修复，修复前新增的 4 项 targeted regression **4/4 失败**，修复后 **4/4 通过**。凭据 unknown 没有被降成 false；后端 login/logout strict post-write proof、renderer terminal 独立 auth GET、账户 logout 独立 management GET 均未放宽。

| 首轮发现 | 修复 | 回归证据 |
|---|---|---|
| 无关 runtime-only provider 的 `credentialStored:null` 令全目录 `readbackFresh:false`，从而禁用另一个已公开 OAuth method 的登录入口 | OAuth 方法入口按快照 SDK 能力和目标 provider 的实际 OAuth method/`canLogin` 判断；全目录 freshness 继续严格约束凭据事实与终态成功。SDK/目标方法未知仍禁用。 | `tests/provider-management-ui.cjs` 和 HTTP 集成回归；真实生产 controller→management GET→catalog 判定。 |
| mixed OAuth/API Key native-only 账户首次启用/停用没有保存身份 hint，Pi 登出后管理行丢失 OAuth 账户路由 | 仅在 private inspector fresh 证明目标 credential `present:true/type:'oauth'` 的 native-only 分支，启用/停用时保存 `source:'native-oauth'`；marker 仍无授权力。 | 分别覆盖首次 `enable` 与 `disable`、Pi-owned logout 后的 native 行、`connection:null`、API Key 账户隔离、重开账户 modal 与再次目标登录。 |

实测命令 `node --test --test-reporter=tap tests/provider-management-ui.cjs tests/provider-management-http.cjs`：**131/131 Node tests、0 fail / 0 skip / 0 cancelled / 0 todo，exit 0**，Node `v24.22.1`，Node 总耗时 `107831.5443ms`。它们是受影响的 UI/jsdom 与 HTTP 套件，不是 canonical。修前/修后单独筛选命令为 `node --test --test-reporter=tap --test-name-pattern="review regression:" tests/provider-management-ui.cjs tests/provider-management-http.cjs`；修前 **0/4 pass、4 fail**，修后 **4/4 pass**，全程仅 TEMP fixtures。

另用临时 driver `C:/Users/21022/AppData/Local/Temp/provider-auth-review-gui-20261129-513a.cjs` 对生产前端/CSS、controller/router/worker/store 和 TEMP public SDK double 做两组真实 Chromium 回归（`node "C:/Users/21022/AppData/Local/Temp/provider-auth-review-gui-20261129-513a.cjs"`）：深色首次 disable 与浅色首次 enable 均完成 chooser、实际目标 login、严格 fresh fake-SDK readback、metadata hint、账户登出、登出后重开账户行及重新 login。**44/44 checks、8 PNG、0 measured layout/AA issue、source stable**，Node v24.22.1；深/浅各 22/22，分别约 40.2s / 39.6s，HTTP response 29/29 每组完成结构检查。此为窄范围浏览器行为/外观证据，不是完整 GUI 矩阵、Electron 专窗、真实 Pi/OAuth 或真实第三方认证。

源码清单 digest：`6c2e4662840190860f7bc84b76b86009a113d33a80718c6dc9f9db14babbf449`（运行前后相同；包含当时 `public/server/lib`、package 与 provider QA 文件身份）。代表 PNG 在 TEMP `provider-auth-rebuild-xK92Xo/` 与 `provider-auth-rebuild-zoxQwq/`：深色 chooser `093031951ef755007a4f63bd13aefe78755eb29f41faa62a34c2c892ca9b86fa`、深色账户重开 `4b6c40fa46650e5b3f5ee44d785346ce7fb3b2a1c1653292b26e176b93de9336`、浅色 chooser `7c4cdb1b64c5198c350fb6a368e64567a0338120c2a1cf74b162df09fa95df87`、浅色账户重开 `c1f064d3ffe0ce29674a190c4da153ec6ba6ef95fcc0168c539029066b5e0734`。逐图检查仅支持这些截图对应尺寸/主题，不覆盖旧 150%/小窗问题。

### 4.7 安全复审后的定向回归与 ACL 失败分类

- 旧 `tests/provider-management-p5.cjs` 仍要求 `.pm-auth-view`，与当前订阅账户管理 modal 契约冲突。已将断言更新为：既有 OAuth account 打开 `.pm-account-dialog`，按 `providerId` 绑定，并提供 targeted login/logout 按钮；既不直接开始登录，也不显示 API Key 输入/凭据窗口或创建配置请求。`node --test --test-reporter=tap tests/provider-management-p5.cjs` 实测 **46/46 tests、0 fail / 0 skip / 0 cancelled / 0 todo**，Node `v24.22.1`，`duration_ms=10289.6059`。
- 更新后受影响的管理首段实测 **223 tests：220 pass / 3 fail / 0 skip / 0 cancelled / 0 todo**，Node `v24.22.1`，`duration_ms=111241.3401`，命令 exit **1**。仅余 3 项为 `tests/provider-config-store.cjs` 的 Windows native credential storage 正向资格案例；其产品与测试文件未在本分支修改。临时启用既有 `PI_GUI_ACL_DEBUG` 后，三项都由祖先目录 `ancestor-danger` 拒绝触发，报告 TEMP/profile 路径上存在非可信 SID 的 `Modify` 权限；安全检查在 private credential 目录创建前 fail-closed。未更改或放宽 ACL 策略、未把失败改成 skip。故这是本机 fixture 路径 ACL 不满足该资格合同的已证据失败，不是存储可用性通过；仍待 Windows PR runner 的 canonical 实际结果确认。
- `npm run test:provider-management` 使用 `&&` 串接三组命令，首段非零后会短路；因此本次 wrapper 没有执行后续 OAuth/rebuild alias。此前独立复审分别实测 `npm run test:provider-oauth` **84/84**、`npm run test:provider-auth-rebuild` **81/81**（integration 595 assertions、UI 971 assertions）；这些不代替当前 PR canonical，也不是完整 `npm run test:provider-management` 的成功结果。

### 4.8 2026-11-29 收尾增量（当前结果，不覆盖历史）

- `public/provider-auth.js` 只保留原样 `safeAuthUrl()`；删除无生产调用者的 `mountProviderAuth()`、旧 DOM/轮询及依赖。`public/providers.js` 的 `openProviderAuthPanel()`、原认证 HTTP/API、Runtime 同步接口、安全 URL 校验及原生 API Key 输入链保持。
- 删除 `styles.css` 的 `.auth-*` 与 `provider-management.css` 的 `.pm-auth-*` 废弃样式。真实失败样本是 `.pm-discovery-text`（从 `.pm-discovery-note.is-unsupported` 继承）与 `.pm-pane-hint`，两处改用既有 `--ds-text-secondary`；不是修改 `.pm-credential-note`。Danger 修复在共享 `--ds-button-danger-ink` owner，不做 provider 私有按钮覆盖。
- 四个 OAuth 正向 fixture（两个 bridge Map、两个真实落盘）按 Pi raw credential 形状使用 `type/access/refresh/expires`；未改生产 strict inspector，unknown/无效结构反例保留。
- smoke 将旧 renderer 的安全 URL、最小请求、设备码、browser bridge 成败、prompt 草稿/焦点、旧 revision、稳定 option ID、取消、新鲜独立 GET、模型不乐观赋值、sync、倒序 HTTP、dispose 与兼容入口检查迁移到当前 dialog/shared session。**1339/1339，通过数未减少**。
- `cdp-shot.cjs --auth-only=true` 与其中原认证场景统一调用严格 `provider-auth-rebuild-chromium.cjs --run`，不再维护已删除 DOM 的第二驱动。旧 700/900/1200/1536 单主题宽度组改为规范要求的宽/窄×深/浅×中/英文/150% 八组。旧几何/内部滚动、Composer 稳定、无秘密输入/泄漏、真实 descriptor 资格、browser/device/select/unknown/connected 语义由当前矩阵对应检查承担；折叠全局目录与默认 `/login` 提示不再是产品合同。加入真实 wheel 到内部底部、状态/账户操作/固定 footer 可达性，以及明确标注的 40 条公开模型长标签布局 fixture；不伪造认证或模型可用事实。

| 本轮实际命令 | 结果与范围 |
|---|---|
| `node --test tests/provider-oauth-session.cjs tests/provider-oauth-login.cjs tests/provider-credential-sdk.cjs`（编辑前定向基线） | **106/106 tests**，0 fail/skip/cancel/todo，exit 0，`14837.53ms`。 |
| `node tests/smoke.cjs`（迁移后） | **1339/1339 checks**，exit 0；未减少原套件检查数。 |
| `node --test tests/provider-oauth-session.cjs tests/provider-oauth-login.cjs tests/provider-credential-sdk.cjs tests/provider-management-p5.cjs tests/provider-management-ui.cjs` | **249/249 tests**，0 fail/skip/cancel/todo，exit 0，`17090.3645ms`。 |
| `node tests/settings-acceptance.cjs` / `node tests/ux-state.cjs` | **19/19** / **15/15 checks**，exit 0；未宣称 jsdom 为布局验收。 |
| `node tests/provider-auth.cjs` / `node tests/provider-auth-runtime.cjs` | **135/135** / **89/89 checks**，exit 0；保持终态、同步与秘密边界回归。 |
| `node --test tests/provider-auth-rebuild-integration.cjs tests/provider-auth-rebuild-ui.cjs` | **81/81 tests**，0 fail/skip/cancel/todo，exit 0，`390354.6191ms`；integration **595 assertions**、UI **971 assertions**，断言数未减少。 |
| `node tests/design-system-buttons.cjs` | Node CSS 合同 **6/6**；真实 Electron **40/40**，其中新增深浅 Danger default/hover/pressed 普通文字 AA 各三项；其他原有几何、焦点、disabled/loading、信息页和窄窗检查保留。此既有测试宿主使用 `--no-sandbox`，不是正常生产沙箱证明。 |
| 临时 `TEMP/TMP=C:\Windows\Temp`；`node --test tests/provider-management-contract.cjs tests/provider-config-store.cjs tests/provider-management-http.cjs` | 夹具修正前 **58 tests：55 pass / 3 fail**（`108536.8079ms`）；只将新建 TEMP `agent` 目录设为私有 DACL 后，同一套件 **58/58**，0 fail/skip/cancel/todo，exit 0，`118814.3327ms`。正向原生文件资格、原子迁移、并发文件保存均已通过；原子替换失败、foreign path/hardlink、未保护 journal 等反例继续通过，没有删除失败断言。 |
| `node tests/provider-credential-desktop.cjs` | bridge **43 assertions passed**；正常 Electron sandbox 在本机启动失败，既有 runner 转 `--no-sandbox` 后实际执行，仍返回 `key_input_unqualified` 并 timeout，exit **1**。原摘要 **2/4** 与逐行 3 PASS 的差异原样保留，不重算成成功。后续 OAuth 替换/clear UI 断言未抵达。 |

默认凭据 fixture 失败的只读 ACL 核验确认本机 TEMP 与 profile 祖先存在不受信任主体的 Modify/DeleteChild ACE。之后核验系统 `C:\Windows\Temp` 及其祖先的既有 ACL，使用临时 `TEMP/TMP=C:\Windows\Temp` 运行**同一未删减套件**：bridge **43 assertions**、真实 Electron **50/50 checks**，exit **0**，OAuth 替换/清除、原生落盘/清除、外来 renderer/frame、并发与 restart 均已抵达。所有写入仍在 `os.tmpdir()` 的唯一 fixture；未改真实用户 ACL、未替换生产资格、未删失败断言或 skip。原有 `isDesktopQualified: () => true` 仅是装配 double，正常 sandbox 仍启动失败并使用既有 `--no-sandbox` fallback；**不证明正常生产沙箱或完整 desktop qualification**。输入窗功能回归通过，正常沙箱专项仍未验证。代表图及精简逐项结果已归档到[证据目录](ui/provider-auth-rebuild-evidence/README.md)，不是只留 TEMP。

存储夹具的独立 before/after probe 在系统 TEMP 下复现：新建 `agent` 继承 Users 的 `CreateFiles, AppendData, ExecuteFile, Synchronize`，严格生产检查报 `ancestor-danger` 并返回 false，不创建 auth 文件；只在这个新 fixture 目录去掉继承并设当前 SID 的 FullControl 后，同一生产检查返回 true，生成 Pi-compatible 空文件。**5/5 probe assertions、exit 0**；祖先 ACL 与生产策略均未改变。首次 Bash probe 因 PATH 命中 MSYS `whoami.exe` 中断；改用 Windows System32 绝对工具路径后完成，不把该工具调用失败当成产品缺陷。

真实 Chromium：首次新 Composer 检查在启动布局仍变化时失败（**1/2 checks、0 PNG**），失败留存；基线改为真实几何稳定 300ms 后才采样，保留同一 `<0.5px` 不位移断言。其后单组 `--first-case` **352/352 checks、30 PNG、exit 0、sourceStable=true**；这不是八组证明。追加长模型布局 fixture 后完整严格运行在第三组中断：**3 cases、895 已执行 checks、76 PNG、exit 1、sourceStable=true**；两组 wide 各 385 checks，无 measured layout issue，第三组 narrow-dark-zh 的 wheel 命中嵌套模型列表而非外层正文，等待外层到底超时。驱动改为正文 padding 命中区，并独立滚动模型列表、验证最后标签；没有改生产 CSS、降低门槛或删断言。

修订后的 `node tests/provider-auth-rebuild-chromium.cjs --run` 在完成六组、每组 **387/387 checks / 32 PNG** 后达到宿主 20 分钟后台时限而停止，不能记为完整命令成功。随后使用既有 `--collect-layout --from-case narrow-dark-en-large` 入口完成两组 **774/774 checks / 64 PNG、exit 0、sourceStable=true**。checkpoint 六组与续跑两组的 HEAD 和 source digest `325b836b9d433379dca4fbb65de74cbd73983087085c1bd4c6ce0338f2fc42a3` 完全相同；累计八组 **3,096/3,096 checks / 256 PNG**、0 自动 layout finding，各组所有计划步骤完成、browser cleanup exit 0、无 forced termination。深浅×宽窄×中英/150% 的各组配置、耗时及机器摘要见[Chromium 摘要](ui/provider-auth-rebuild-evidence/chromium-summary.json)。该累计证明不与 §4.4 的旧源码组混用，也不冒充一次严格全矩阵成功。

人工查看主矩阵的 28 张代表图时，又发现 150% 英文 copy-link 的 focus outline 被正文 scrollport 左侧裁掉 **2px**：outline width/offset 各 2px，outlineLeft=111、bodyClipLeft=113。修复前代表图保留为 `narrow-dark-en-large-browser-focus-before.png`。最小修复仅将 `.pm-oauth-body` 的 padding/等量 negative margin 从 2px 改为既有 `--ui-space-1`（4px），不改变公共按钮 focus、颜色、尺寸或认证逻辑。同期 driver 增加真实 Tab/Shift+Tab outline 边界回归与 `--probe-browser-focus` 专项；该专项在最终源码八组 **224/224 checks / 8 PNG、exit 0、sourceStable=true**，每组 5 个适用的 4px outline 样本都完整。最终八张截图也已逐张实际查看并永久归档；八组 modal 的 x/y/width/height 相对主矩阵差值均为 **0px**。主矩阵到最终 digest `f122b5e0c7e49153c927e8bed2c2b0b0e5d6e00743a70527296c10b72333036e` 仅上述 CSS 与 driver 两文件变化，没有其他 public/server/lib 增量；不声称最终 digest 重跑了全部协议矩阵。共 **41 张永久代表 PNG**（Chromium 主矩阵 28、最终 focus 8、按钮 2、凭据窗 3），并非全部捕获都人工审阅。

正式本地重建历史：前次成功为 **16,409ms**、SHA-256 `f88f3933fac6a685442c924720b5d2d293f4c46ba5a92b535d11521c3e9f2244`；焦点修复后已用同一 `node scripts/build-exe.mjs --output-root <fresh TEMP>` 重新构建，最终 **exit 0、16,022ms、sourceStable=true**，881 项资源、server bundle 3.84MB、产物 **121,942,016 bytes**，SHA-256 `1f941fd29619d0b94d87dbba97ff163370f74ec4186c51077121f69dfc82c7e3`。最终构建与 focus 专项使用相同 `f122b5e0…` digest；再次逐项重核 **894 个 public/server/lib + package.json 输入、0 mismatch**。产物位于全新 TEMP，未替换既有安装；未执行 `test:exe` 或正式签名/安装。构建保留 Liberation 源码对应许可警告及 postject signature warning，不将本地构建成功视为签名、再分发或发布许可。[最小构建摘要](ui/provider-auth-rebuild-evidence/build-summary.json)。当前已装版本不会自动更新；直接运行源码版或使用重建产物才会看到本次改动。

本轮收尾独立复审均使用用户指定的星驰 6.1 Sol max：功能 **Blocker 0 / Important 0 / Nit 0**，安全 **HIGH 0 / MEDIUM 0（confidence ≥8/10）**。实际审查 HEAD `6e9cde53…` 对工作树的 11 个 dirty 文件，确认旧 renderer 无生产消费者、安全 URL 函数体不变、17 条 smoke 认证检查仍在、CDP 不吞子进程失败、共享 Token 不改按钮几何、四个真实形状 fixture 不放宽生产 inspector。两份报告仅静态只读；报告结束早于最新嵌套 wheel/私有 TEMP 目录 fixture、最终焦点 CSS/driver 和永久证据文档，这些后续增量由作者自查及对应运行证明，**不伪称最终 CSS 增量已获独立复审**。复审提到的 credential-desktop 阻断属于当时提供的旧结果，之后的作者 50/50 不被追认为独立动态测试。Composer 不位移新增证明只直接覆盖 chooser 打开前后，不扩写为全部 OAuth 相位。

### 4.9 当前 PR CI 失败与模型路由夹具跟进

[run 46209346577](https://github.com/HYJ1817/pi-gui/actions/runs/46209346577)，event `pull_request`、attempt 1、PR head `f10563448cafd9639f8482c3f73bb57f71b57ae8`，实际合并测试 SHA `2235f36271134bfcfe5587db70a126d0c0d64925`，最终 **failure**。完整证据记录 **311 passed / 2 failed / 56 unexecuted，共 369 leaf commands**，不是 tests/assertions 的总数：

| 分组 | 已通过 leaf | 失败 leaf | 未执行 leaf | 计划 |
|---|---:|---:|---:|---:|
| core | 251 | 1 | 35 | 287 |
| ui | 28 | 0 | 0 | 28 |
| security | 28 | 0 | 0 | 28 |
| native | 4 | 0 | 0 | 4 |
| faults | 0 | 1 | 21 | 22 |

- **core：本分支引入的 fixture 不兼容，已作最小测试修正。** `node tests/models-api.cjs` **42/50 checks、exit 1**，首错为保存返回 `credential_conflict`，随后七个字段透传检查因没有配置而失败。准确 main 基线同一套件是 **50/50**，不能将本次 core 失败说成基线已有。该旧 SDK double 的 `create()` 只返回带 `getProviders` 的对象，不满足本次收紧的 prototype 方法证明；凭据 inspector 正确保留 unknown，不能据此写配置。先本地复现相同 **42/50**，再只在该测试补齐公开 `ModelRuntime.create/getProviders/registerProvider/listCredentials/login/logout` 形状和真实 raw helper；create 强制离线选项，注册/登录/退出一律抛错，测试不调用真实 Pi 或网络账户。保留原 **50** 个检查，并新增无效 OAuth 结构拒绝、拒绝后 auth 字节不变、不创建 models.json、环境变量配置保存不改 auth 四项，修后 **54/54、exit 0**。相邻 `node --test tests/provider-credential-sdk.cjs` **22/22 tests、0 fail/skip/cancel/todo、15796.0032ms、exit 0**，缺 raw helper/公开方法、错误 list/provider/raw shape、资格与存储拒绝反例全部保留。
- **faults：仍是范围外的基线同症状阻断。** 首 leaf `tests/html-artifact-process.cjs` 为 **9 tests：3 pass / 6 fail / 0 skip / 0 cancelled**，`13832.8785ms`、exit 1，首错 `:189` 为 `html_store_unavailable`，后续缺 ref TypeError 和父测试失败为级联。已只读核对准确 main SHA `97d66dc6…` 的 push run `46123799395`，首错与计数相同；底层存储根因未证实。本 PR 未改 Artifact、Visual Replies、私有预览、相关存储或 CI workflow/group runner；按用户范围不修改、不删除/skip 断言、不盲目重跑。
- **gate：按合同正确拒绝。** `test-plan=success / build-check=success / test-matrix=failure`，故最终 gate 失败；没有修改 gate 或降低门槛。远端 build-check 成功只绑定该合并测试 SHA，不扩写为新提交的打包后证明。本轮此前未通过的 auth/management 问题没有在 CI 重现：auth **135/135**、runtime **89/89**、管理组合 **223/223 tests**、OAuth **84/84 tests**、rebuild **81/81 tests**、bridge **43**、credential-desktop **50/50**，但它们不能冲抵失败或未执行的 leaf。

[精简 CI 摘要](ui/provider-auth-rebuild-evidence/ci-summary.json)保留 run、计数、测试文件 hash 与修前/修后结果。此次仅测试/文档增量，生产/UI 输入未改变，既有视觉与 SEA 证明按原范围复用，不无故重跑；provider 专属 identity 不包含 `models-api.cjs`，故该测试另记 SHA-256，不能把旧 digest 当作全测试树不变。作者自查和定向运行不是新增独立复审或完整 canonical；本地仍不运行完整 `npm test`。新 PR CI 待验证，已知 faults 阻断没有被本次 fixture 修正解决。

## 5. H5/H6 历史发现状态（已修，不再列为待修）

| 编号 | 原始稳定 probe 发现 | 当前状态 |
|---|---|---|
| H5 native metadata-only | 首次 native account draft 接受，但 commit 因存在性 guard 先行而 404/not_found。 | metadata-only 分支已前置普通 config/metadata 存在性检查；仍需准确 `serviceId` 与私有 fresh inspect `present:true/type:'oauth'`。作者 HTTP/管理回归覆盖成功、marker-only 拒绝及字节不变。**已修，不再待修**；不据此宣称所有 GUI 已通过。 |
| H6 worker URL | `String.raw` worker 正则双重转义，合法 HTTPS OAuth URL 被拒。 | 正则修复；auth worker 回归确认合法 URL 可穿过 worker，危险 URL 在 worker postMessage 前被拒，HTTP DTO 不含拒绝 URL/secret。**已修，不再待修**。 |

旧 probe 的摘要与相关文件身份仍留在临时证据中；不在本报告复制原始 URL、token、设备码或 payload。

## 6. 仍待验证、未授权与回滚

1. Chromium 同源码累计八组 **3,096/3,096 checks / 256 PNG**，主命令时限停止与两组显式续跑分别记录。最终两文件焦点增量另有八组 **224/224 / 8 PNG**，不冒充最终源码一次完整矩阵成功。41 张永久代表 PNG 已实际查看；先前 9 项问题与首轮 freshness 失败保留为历史，不追认旧运行成功。准确源码范围见 §4.8 与永久摘要。
2. 当前 PR run `46209346577` 已完成，**canonical 未通过**；core 模型路由 fixture 已修，仍待新 CI。faults 的 Artifact 基线同症状阻断未解决，35+21 个 leaf 未执行不能记成功。按用户要求**没有运行本地完整 `npm test`**。用户明确要求的 credential-desktop 已执行并单列结果；作者本地 `test:exe` 未运行。失败不能由定向套件或 build-check 成功冲抵。
3. 独立功能/安全复审的范围与后续增量边界见 §4.8。存储三项正向资格已通过私有 TEMP 目录 fixture 修正获得 **58/58**，安全负例保留；默认 profile TEMP 的不合格祖先仍会按生产门控拒绝。真实 Electron 凭据窗 **50/50** 仅证明所述离线功能链；**正常生产沙箱/完整 desktop qualification 未验证**。真实 Pi/OAuth、Pi 1.6.0 的生产账户体验、远端有效性及推理均未验证。
4. 隔离 SEA 已成功重建，摘要/字节/身份见 §4.8；不是签名、安装或打包后运行证明，也未替换用户安装。App fresh-checksum 预检仍未解决，未绕过。Liberation 源码对应许可问题仍不构成再分发批准；忽略的 vendor 生成内容保留，不进入提交或擅自清理。
5. OAuth `remoteVerified` 仍为 null。原生凭据以 Pi 为唯一事实来源；未用真实用户 auth/session/config 作写测试。回滚代码不撤销 Pi 已执行的登录/退出，也不备份或恢复用户 auth 文件。
6. 交付按业务 `9b0267ce`、测试 `f7a29341`、文档/证据三个回滚边界提交；§4.9 的模型路由 fixture 跟进独立为 `f45e1087`。需要回退时，对具体收尾提交使用 `git revert <SHA>`，不整文件 restore/reset 其他工作；业务回退只恢复此前 renderer/CSS/Token，不删除或恢复用户凭据。隔离 SEA 可不使用，原安装从未被替换。完整交付 SHA 定义为包含本报告的收尾文档提交，可用 `git log -1 --format=%H -- docs/provider-auth-rebuild-acceptance.md` 精确解析；最终交付消息另列实际 SHA。

## 7. 分阶段结论

| 阶段 | 当前结论 |
|---|---|
| 本次文档更新 | 更新验收材料、永久代表图及导航，历史失败与最新结果分列；链接/格式检查结果以末节实测为准。 |
| 功能开发完成 | 收尾实现、废弃代码清理与回归迁移已完成；同源码累计 GUI 八组及最终焦点专项分别有结果，41 张代表图已归档。没有最终源码一次完整矩阵或真实 OAuth 通过声明。 |
| 代码验收通过 | **未通过，待新 CI**：run `46209346577` 的 core/faults 失败，gate 正确拒绝；core fixture 已定向修正，faults 基线同症状仍阻断。定向套件、私有 TEMP 存储、真实 Electron 功能链、隔离 SEA 和静态增量审查不能替代 canonical 或正常生产沙箱/真实 OAuth 验证。 |
| 允许合并 | **未授权**；不因开 PR、CI 或审查意见自动授权合并。 |
| 允许发布 | **未授权**；不打 tag、不发布。 |

## 8. 本机证据索引（TEMP 会清理）

- A-owned 后端：`C:/Users/21022/AppData/Local/Temp/provider-auth-backend-source-ready-20261128-f74c72/`
  (`proof.json`、`handoff.md`、`provider-auth.log`)。
- C-owned 回归：`C:/Users/21022/AppData/Local/Temp/pi-gui-c-close-SGHMXw/`
  (`results.json`、`four-final.log`、相邻定向 logs)。
- QA cross-layer：`C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-final-8BpUZB/cross-layer-QOY0m4/`；
  UI-only：同根 `ui-QF1ICa/`；两轮 Chromium collect 和早期失败记录索引见 `collect-phase-final-outcome.json`。
- 最新 QA close：`C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-close-4oWM72/`，含 `close-outcome.json`、
  `source-bridge.json`、`visual-review.json`、`continuation-14yQmU/result.json`、`regression-Tv2GH9/output.log`、
  `driver-Hmz4wL/output.log`、`sea-formal-qLwDkD/output.log` 与 `evidence-index-final.json`。
  正式构建日志为 **762 bytes / SHA-256 `442f41b8ab30ff4187a0d82809bf07c1a50d3dc32bb1cc32e113759b2038a257`**。
- 两个 150% 组的代表 PNG：`C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-Dye9xc/evidence/account-signed-out.png`
  （深色，PNG SHA-256 `27580597dec61650a9669d6accf0b29a561acb5283e4dddda22841d540116ded`）与
  `C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-VdsD0Y/evidence/account-signed-out.png`
  （浅色，PNG SHA-256 `91eea2b1f3bed30a1f037d1cda6861bc8c9bf632fb7ededeabd92d51afc3fd20`）。
- 早期 App 预检：`C:/Users/21022/AppData/Local/Temp/provider-auth-rebuild-final-8BpUZB/build-preflight.json`。
  所有 TEMP evidence 都可能被清理；不归档凭据、授权 URL、设备码或原始 payload。vendor 生成文件位于 ignored worktree 路径，不属于 Git 提交内容。

## 9. 文档自检

针对本报告、源码参考、供应商认证合同、管理前端合同、导航和永久证据 README 共 6 份文档实际检查：**274 个相对 Markdown 链接，0 个目标文件缺失；尾随空白 0 行**（不宣称验证所有 heading anchor）。永久证据 **41 PNG / 2,595,024 bytes**；最终 8 张 after 与 before 图逐项核验 byte count/SHA-256，0 mismatch，全部 JSON 摘要可解析。`safeAuthUrl` 函数体与收尾起点逐字相同，生产目录未发现旧 renderer/CSS 消费者。`git diff --check` 实测 exit 0；原六个修改测试文件的 `node --check` 通过，§4.9 跟进的 `models-api.cjs` 也通过语法检查；最终 `--check-driver` **42/42 静态 checks、sourceStable=true**，不是新增 GUI 运行。

`node scripts/report-file-size.mjs --base HEAD` exit 0，扫描 **1,253 个 tracked 文件**；既有 smoke **9,282 行（+13）**、styles **4,594 行（−15）**，没有新增超阈值业务模块。规模阈值是软警告，不作为测试通过证明。最终源码 digest 与 focus 专项及 SEA 构建一致；提交只改变 Git HEAD 身份，不改变已核验内容，后续 canonical 仍以 PR CI 实际 head 为准。上述检查均不能替代代码、GUI、打包后运行、独立审查或 CI 证明。
