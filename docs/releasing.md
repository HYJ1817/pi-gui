# 发版

Agent 按完整发布范围自主选择候选版本并说明依据。具体数字无需维护者逐次指定。

本文是唯一正式发版步骤清单。开发与操作授权以 [AGENTS.md](../AGENTS.md) 为准，
代码验收与合并门槛见 [REVIEW.md](../REVIEW.md)，测试执行政策见
[testing.md](testing.md#测试执行政策)。版本准备、推送、合并、打 tag / 推送发布 tag
和正式发布必须分别处于用户明确授权范围内；下列示例不构成授权。
`READY TO RELEASE` 只表示所执行预检范围通过，不代表已获发布许可或全部生产安全资格。

### 候选版本决策

1. 从最近一次正式发布（排除草稿和预发布）对应的 Tag 到候选 SHA，确认提交关系，检查完整提交列表、最终文件树差异、回退和迁移影响。分叉维护线另核所属基线与已发布版本。仅凭最后一个 PR 或提交数量不能定级。
2. 记录基准 Tag、候选 SHA、实际用户影响、最高级别和候选值。混合变更取最高实际影响。普通提交和 PR 合并不自动升号。纯仓库治理、测试或开发文档默认不单独发版。
3. 已正式发布的版本号只向前递增，禁止复用、覆盖或回退。已发布问题用后续新版本修正。准备写盘前和创建 Tag 前复核远端，基线或范围变化时重新判断。
4. 数值判断本身不授权写入或发布。一次用户指令可覆盖多项操作，已明确覆盖的范围无需重复请示。只授权评估时仅报告候选值。

| 级别 | 判断标准 |
| --- | --- |
| Patch | 向后兼容的缺陷、安全、兼容性修复与性能优化，递增第三段 |
| Minor | 向后兼容的新功能或显著产品能力扩展，递增第二段并清零第三段 |
| Major | 稳定期破坏已承诺的公开接口、既有配置、数据格式、关键工作流或支持环境，递增第一段并清零其余段。说明迁移与恢复途径 |
| 开发期 0.y.z | 项目约定兼容修复升 z，新增能力或有迁移说明的不兼容变更升 y 并清零 z |
| 进入 1.0.0 | 核心工作流成熟，稳定性、升级和恢复有证据，明确支持范围及兼容承诺。进入稳定期后按上表前三项判定 |

### 版本准备（独立分支）

从最新 main 建版本准备分支，确认工作区改动与发布范围，再执行已授权的版本准备。
下面的 PowerShell 示例使用占位符，执行时填入按上表确定的版本。

```powershell
git status -sb
git fetch origin main --tags
$releaseVersion = '<候选三段版本号>'
npm run version:set -- $releaseVersion

# 2. 更新本版摘要（首行版本标记也要同步）
#    编辑 .github/release-summary.md，写 3–6 条用户能看懂的变化
npm run version:check

# 3. 按 AGENTS 约定将中文提交信息写入 Git 元数据目录，再本地提交
git add package.json package-lock.json .github/release-summary.md
$commitMessagePath = (git rev-parse --git-path COMMIT_MSG_TMP.txt).Trim()
Set-Content -LiteralPath $commitMessagePath -Encoding utf8 -Value "发布准备：v$releaseVersion"
git commit -F $commitMessagePath
```

经授权推送版本准备分支，按 REVIEW 完成 PR 验收并在取得合并许可后进入 main。
不要把功能验收通过当作自行推送或合并的许可。

### 精确提交证明与发布 tag

在已更新到版本准备合并提交的干净 main 检出中继续；版本必须已进入这个提交。

```powershell
# 4. 查询并等待这个精确提交的 main push 完整 CI 和最终 CI gate
$releaseSha = (git rev-parse HEAD).Trim()
gh run list --workflow=ci.yml --branch main --event push --commit $releaseSha --limit 1
$ciRunId = '<上一条返回的 RUN_ID>'
gh run watch $ciRunId --exit-status
gh run view $ciRunId --json headSha,event,headBranch,status,conclusion,jobs

# 5. 确认上述身份、完整成功和 CI gate，再按明确的 tag/发布授权执行
$releaseVersion = (Get-Content -Raw package.json | ConvertFrom-Json).version
git tag "v$releaseVersion" $releaseSha
git push origin "v$releaseVersion"
```

**推送 `v*` tag 会自动触发正式发布工作流，不是仅上传一个标记。**
CI 未完成、失败或查不到同一 SHA 时不得继续；PR head / PR merge ref 的成功不能替代此处 main push 证明。

Release 脚本随后验证 tag / checkout / 事件 SHA 与 CI 身份，复用该 SHA 的成功完整测试，
继续构建、安装、产物和上传验证；draft 前及正式发布前重验 CI 证明。
耗时以实际运行记录为准，不能用旧运行或人工宣布通过绕过脚本。

```powershell
# 7. 核对 Release 的正式状态、三个附件与摘要，另按后文检查旧版更新发现
gh release view "v$releaseVersion" --json isDraft,assets
```

后文历史示例使用 `0.13.0`，并非当前或下一版的指定版本。
正式发布无需再重复手动运行 `release-check.yml`；该入口仍用于独立的完整验证。

## 一、版本号必须在 tag **之前**进仓库

这是整条流程里最容易被忽略、也最要紧的一条：

> tag 只是证明「**这个 commit 就是 0.13.0**」，它不负责把代码改成 0.13.0。

所以 workflow **不会**根据 tag 去改 `package.json`。如果 tag 是 `v0.13.0`
而 `package.json` 还是 `0.12.0`，预检会直接失败：

```
✗ tag 与 package.json 的版本不匹配：tag="v0.13.0"，期望 "v0.12.0"
```

**不要「猜一个版本然后继续」。** 那样 release 的 source code 与 tag 声称的
内容就不一致了 —— 用户下到的源码包里写着别的版本号，而这件事没有任何地方会报错。

## 二、版本号只有一个来源

`package.json` 是版本源。用 `version:set` 同步根包与锁文件，另更新发布摘要，再执行 `version:check`。

| 地方 | 怎么来的 |
|---|---|
| `package-lock.json` 的两处 | `version:set` 同步（顶层 `version` + `packages[""].version`） |
| Electron 应用的 `package.json` | `scripts/build-app.mjs` 构建时从 `package.json` 写 |
| `/api/health`、Diagnostics、更新检查 | `server.js` 的 `VERSION`（打包期 esbuild `--define:__PI_GUI_VERSION__` 写死，开发期读 `package.json`） |
| 安装程序的版本 | `/DVERSION=` 传给 NSIS（`installer/pi-gui.nsi` 有 `!ifndef → !error` 守卫） |
| 产物文件名 | 构建脚本拼（`Pi-GUI-Setup-<v>.exe` / `Pi-GUI-<v>-portable.zip`） |

`scripts/check-version.mjs` 会反过来扫一遍**构建 / 发布链路**
（`installer/*.nsi`、`.github/workflows/*.yml`、`scripts/*.mjs`、`electron/*.cjs`），
发现谁把版本号写死了就失败 —— 写死一份就等于多了一个版本源，而它不会跟着走。

刻意**不**扫 `tests/` 与 `docs/`：测试里的版本号是桩值（`tests/smoke.cjs` 明确
写了「故意不跟 package.json 联动」），文档里的历史版本是叙述。

`.github/release-summary.md` 也不是版本源，它只是“本次准备发布什么”的短文案。
首行必须写 `<!-- pi-gui-release-summary: <版本> -->`，版本一致性校验会要求这里的
版本与 `package.json` 完全相同。这样 bump 版本后忘记改摘要会直接报错，不会把
上一版的说明带进下一版。

### 只支持稳定版

```bash
npm run version:set -- 0.13.0-beta.1     # 允许（本地迭代）
npm run version:check -- --tag=v0.13.0-beta.1   # 拒绝（发布时）
```

正式链仅接受数字三段 `x.y.z`。本地解析器能接受部分后缀，带 Tag 的版本检查会拒绝 alpha、beta、rc 等预发布。
更新发现读取 `/releases/latest` 并保护稳定用户，Windows 更新策略要求数字三段，NSIS 的 PE 版本补 `.0` 成四段纯数字。
正式版本也不附加 `+build`。保持现有稳定通道。

## 三、正式资产与命名契约

Release 上**只有三个附件**：

| 文件 | 类型（P5 的 `classifyAsset`） |
|---|---|
| `Pi-GUI-Setup-<版本>.exe` | `installer` → 应用内显示「安装版」 |
| `Pi-GUI-<版本>-portable.zip` | `portable` → 应用内显示「便携版」 |
| `SHA256SUMS.txt` | `checksums` → 应用内显示「校验和」 |

⚠️ **便携版必须是真正的 zip。** 打包走 bsdtar（Windows 10+ 自带的
`C:\Windows\System32\tar.exe`）并显式传 `--format=zip` ——
**不能用 PATH 上的 `tar -a`**：Git for Windows 的 GNU tar 不支持 zip，
`-a` 对 `.zip` 既不报错也不压缩，会**静默产出一个普通 tar**，
Windows 用户双击打不开。发布守卫除了查开头 `PK\x03\x04`，
还会查末尾的**中央目录结尾记录（EOCD）**，就是为了拦这个形态。

⚠️ **改文件名必须同步 `server/update-check.js` 的 `classifyAsset()`。**
不同步的后果是：Release 发得很成功，而用户那边的更新面板只有「查看 Release」、
没有「安装版 / 便携版」按钮 —— 这个失败**在用户那边**才暴露。

所以 `scripts/check-release-artifacts.mjs` 直接**复用** `classifyAsset()` 来验
正式资产：命名契约与 P5 的分类规则漂了，发布预检就会红。

`build/Pi GUI.exe`（Node SEA 单文件）**不是** Release 资产，不进 `dist-release/`。
它仍然是构建链路的一环（`build:app` 内部会跑 `build:exe`），只是不作为附件发布 ——
多一个含义模糊的附件只会让人不知道该下哪个。

## 四、发布目录 `dist-release/`

```
dist-app/           构建中间产物（Electron 应用目录）
dist-installer/     构建中间产物（Setup.exe / portable.zip / 本地用的校验和）
dist-release/       ← 只放要上传的那三个文件
```

`npm run release:collect` 会**清空重建** `dist-release/`，从 `dist-installer/`
按期望文件名精确取两个二进制，然后在**目标目录**重新算一遍 `SHA256SUMS.txt` ——
覆盖的就是「真正要上传的那几个字节」，而不是源目录那份。

`release.yml` 只上传 `dist-release/*`，不对整个项目 glob。
`dist-release/` 与 `dist-installer/` 都在 `.gitignore` 里。

## 五、`release:check` 做了什么

一条命令，顺序钉在代码里（`scripts/release-check.mjs`）：

1. **版本一致性** —— package / lock /（可选）tag，外加「构建链路里有没有写死版本号」
2. **正式 Release 的精确 SHA CI 证明** —— 传入 `--ci-sha` 时，解析 tag 的真实提交，
   找到该提交在 main 上最新的 push CI，要求已完成、结论成功，并单独确认最终
   `CI gate` 成功；任何未完成、失败、无运行、身份不一致或 API 错误都阻断
3. **`npm test`** —— 手动完整检查仍会执行；正式 Release 只在第 2 步证明通过后跳过
4. **`build:app --rebuild`** → `fixtures` → `test:app` → `test:exe`
5. **`build:installer --zip`** → `test:portable` →（`--with-installer` 时）`test:installer`
6. **`release:collect`** —— 集中到 `dist-release/` 并重算校验和
7. **产物守卫与字体材料完整性** —— 见下
8. **独立复算 SHA256** —— 模拟「用户拿到文件之后会做的事」

通过时最后一行是 `READY TO RELEASE`。若 Liberation 字体对应源码仍未核实，预检会在该结果中保留醒目的非阻断警告；这表示完整性守卫通过，不代表该对应关系或许可已获核验。

正式 tag 工作流使用：

```bash
npm run release:check -- --tag=<tag> --ci-sha=<checkout HEAD> --with-installer
```

它不会把“查不到 CI”当成“可以跳过测试”。`--skip-tests` 仍保留给本机迭代，
但不构成正式 Release 证明；`release.yml` 禁止直接使用这个参数。

### `--with-installer` 为什么是显式开关

`test:installer` 会**真的安装** Pi GUI（写注册表、建快捷方式），测完再卸掉。
在一次性 runner 上没问题，但开发机上可能装着一份**你自己在用的** Pi GUI ——
跑一遍就把它卸了。所以本机默认不跑，CI 显式传。

代价是：不带这个开关时，安装程序**没有被真正执行过**。半截的 `Setup.exe`
（名字、大小、校验和全都正常）只有真去装才会暴露。脚本会把这件事明确打出来。

## 六、产物守卫查什么

`npm run release:verify`（`scripts/check-release-artifacts.mjs`）：

- **白名单**：`dist-release/` 里只允许那三个文件，多一个都不行
- **存在 + 非空 + 魔数**：`.exe` 必须是 `MZ`、`.zip` 必须是 `PK\x03\x04` ——
  挡「下载失败把 HTML 错误页存成 .exe」和「被中断的构建留下的半截文件」
- **版本一致**：文件名里的版本必须等于 `package.json`（上次的产物没清会在这里红）
- **语义唯一**：不允许两个文件都被 `classifyAsset` 认成 `installer`
- **P5 兼容**：三个资产必须分别被识别成 `installer` / `portable` / `checksums`
- **校验和**：格式合法、无绝对路径、与文件逐一对得上、且**反向覆盖完整**
  （目录里的正式文件必须都在清单里 —— 防止「传了但没登记」）
- **构建 metadata**：`dist-app/.../resources/app/package.json` 的版本必须一致
  （产物是旧版本打的会在这里红）
- **PDF.js Liberation 字体材料**：版本 / npm integrity、四字体完整 SHA256 与许可仍严格锁定。
  `release-check` 还必须在实际 App vendor 中找到两个原始归档和完整法务文件，并核对归档大小、SHA256、清单身份及许可字节；缺失、损坏、漂移或伪造的成功状态仍失败，不能由 `--skip-tests` / `--skip-build` 绕过。
  若材料完整，检查结果仍明确是 `sourceDistributionVerified=false`、`correspondence=unresolved`。
  对应关系未决本身只输出非阻断警告；这不构成法律意见、许可核验或合规批准。

明确不许出现的形态（会给出看得懂的原因）：`fake-pi.*`、`test-fixtures*`、
`*.log` / `*.dmp` / `*.tmp`、`.env`、`*.pdb` / `*.map`、源码文件。

## 七、Release workflow（tag 触发）

```yaml
on:
  push:
    tags: ['v*']
permissions:
  contents: read       # workflow 默认只读
```

正式发布由授权的发布 Tag 触发。普通 main 合并不触发发布。

顺序（查询 GitHub CI 证明在前；全部发布预检通过之后才创建/复用 Release draft）：

```
checkout → setup-node → npm ci → 获取并校验固定版本 NSIS
  → 解析 tag 提交，并证明它 == checkout HEAD
  → 查询该 SHA 在 main 的最新 push CI
  → 要求 CI 已完成、成功、最终 CI gate 成功
  → npm run release:check -- --tag=<tag> --ci-sha=<sha> --with-installer
      （已通过 CI 证明，因此跳过重复 npm test；构建/安装/产物/校验和照常执行）
      ← 任何一步失败：还没有 Release
  → 上传已验证的 dist-release artifact
  → 独立 publish job：下载 artifact → 再跑 release:verify
  → 创建/复用 draft 前：重验 tag == HEAD == github.sha == CI SHA，并重验 gate
  → node scripts/publish-release.mjs --tag=<tag> --expected-sha=<sha>
                                                              ← 下面这些全在这个脚本里
      · 判断 tag 上 Release 的状态（没有→create draft / 只剩 draft→复用 / 已发布→**失败**）
      · 上传 dist-release/*
      · 核对 GitHub 报告的 sha256 / 大小 / 附件数与本地是否一致
      · 追加「交付物 / 前置条件」说明
      · draft=false 前再重验一次完整 CI 证明
      · 最后才 --draft=false，然后再确认一次已发布且附件数正确
```

**业务逻辑在 `scripts/` 里，YAML 只做编排** —— 因为 YAML **没法单元测试**，
而「已发布必须拒绝 / 只剩 draft 才复用 / 核对不过绝不 publish / publish 排最后」
这几条正是最容易错的分支。挪进脚本之后，注入一个假 gh 就能把分支表全测一遍
（见 `tests/release-artifacts.cjs` 的「发布编排」一节）。
受版本控制的 `tests/ci-workflow.cjs`、`tests/release-ci-proof.cjs` 与发布相关测试
校验编排和证明边界；本机 `.probe/` 探针不构成仓库长期测试入口。

### 为什么用 draft 兜上传

上传可能中途失败，而 GitHub 没有事务。draft 对用户不可见，
上传 + 核对全过了才 publish —— 所以**不会出现「正式 Release 页面已经发布、
但便携版没传成功」**。

### 重复执行

| tag 上的状态 | 行为 |
|---|---|
| 没有 Release | 创建 draft，正常走 |
| 只有 draft（上次失败留下的） | **复用**它继续上传（`--clobber`） |
| 已经有**已发布**的 Release | **直接失败**，提示人工处理 —— 绝不覆盖已发布的二进制 |

### 上传之后的核对

`gh release upload` 的退出码是 0 只说明「这条命令跑完了」，
不说明「Release 上现在有三个正确的文件」。所以上传后比对 GitHub 报告的
附件名 / 大小 / `sha256` 摘要与本地是否逐项一致（逻辑在
`scripts/verify-uploaded-release.mjs`）。GitHub 的摘要值是**它自己**对收到的
字节算的 —— 一致才说明「用户下载到的就是本地验证过的那份」。

发布之后再确认一次 `isDraft === false` 且附件数为 3。
**不把「publish 命令退出 0」当成完整成功判据。**

经用户明确授权，想只彩排到「核对通过」而不发布，可以在具备与 Release job 相同的
`GITHUB_TOKEN`、`GITHUB_REPOSITORY`、`EXPECTED_SHA` 环境中运行：

```bash
node scripts/publish-release.mjs --tag=<tag> --expected-sha=<commit> --dry-run
```

⚠️ 它不是零副作用。为了提高安全性，`--dry-run` 也要求 tag 已存在于远端并通过
精确 SHA 的 CI 证明；它仍会留下一个 **draft**（draft 对用户不可见，后续真发布会复用它）。

## 八、Release Notes

Release 页面现在分三层，顺序固定：

1. `.github/release-summary.md` 的“本版摘要” —— 只写 3–6 条用户最关心的变化。
2. GitHub 自动生成的 notes（`gh release create --generate-notes`）—— 保留完整提交范围与 Full Changelog。
3. 脚本追加的固定交付说明 —— 三个附件分别是什么、怎么核对 SHA-256、前置条件是什么。

摘要文件只维护**当前准备发布的版本**，历史版本不在仓库里重复保存；一旦发布，
那一版文字已经永久保存在 GitHub Release 页面。下一次发版直接覆写这一个文件即可，
所以它不是第二套 CHANGELOG。

摘要首行的版本标记会被 `version:check` 校验。正文由人写，版本由机器核对：
既避免自动 notes 只有一个 Full Changelog 链接，也避免把上一版摘要误发到下一版。

发布脚本给“本版摘要”和“交付物”各加了内部 HTML marker。复用 draft、先 dry-run
再正式发布时会先剥掉旧的 managed block 再重写，所以不会越跑越多、重复叠加。

固定交付文案继续使用 `<版本>` 占位，不把具体版本号写死在发布脚本里。

## 九、权限与供应链

- workflow 默认只有 `contents: read`。
- `verify` job 只有 `contents: read` + `actions: read`；它执行 `npm ci`、构建、
  安装/卸载和产物验证，拿不到写仓库的 token。
- 单独的 `publish` job 只有 `contents: write` + `actions: read`；它不执行
  `npm ci` 或 npm 构建生命周期，只下载同一次运行已 `release:verify` 的 artifact、
  再验一次，然后创建/上传/发布 Release。它会在 draft 前和正式发布前重新验证
  精确 SHA 的 CI 证明，避免已重跑或已变化的 CI 状态被旧结果掩盖。
- `GITHUB_TOKEN` 在需要 CI 证明的步骤注入，包括发布脚本重验；`GH_TOKEN` 只在发布步骤注入。
  checkout 设置 `persist-credentials: false`，不会把写权限凭据留在仓库的
  Git 配置里供后续脚本读取。
  不要 issues / pull-requests / packages。
- 用内置的 **`GITHUB_TOKEN`**，**不用个人 PAT**（PAT 会绕过分支保护、
  无法随仓库转移、也容易过期）。
- 当前 Release 使用 `actions/checkout@v5`、`actions/setup-node@v5`、
  `actions/upload-artifact@v7` 与 `actions/download-artifact@v8`；具体版本以 workflow 为准。
- zip 与 SHA-256 都用 Node 自带能力（`tar` / `node:crypto`）解决，
  **不引入陌生的第三方 Action**。
- workflow 里不 `curl | bash` 任何东西。唯一的 CI 专用依赖是 NSIS，
  通过 `scripts/install-ci-nsis.mjs` 获取官方 SourceForge 的固定版本安装程序；
  SHA256 按微软 WinGet 清单钉定，核验后才执行。下载最多尝试三次，安装后必须
  通过编译器版本探测，失败立即阻止构建。脚本仅允许在 Windows GitHub Actions runner 执行。

## 十、发完之后

1. `gh release view <tag> --json assets` —— 三个附件都在
2. 用**旧版本**的 Pi GUI 手动点「检查更新」，确认能发现新版本、
   并且有「安装版 / 便携版」按钮（不是只有「查看 Release」）
3. 应用内更新检查有 **30 分钟缓存** —— 刚发完自己测要点 `[检查更新]`
   （它带 `?force=1`），自动检查走的是缓存

## 十一、本机手工验证（不打 tag）

不触发正式发布的验证入口如下；构建会写盘和收集产物，安装验证会真装真卸。
按授权在隔离测试环境使用，不能把用户正在使用的安装作为测试目标。

```bash
npm run version:check                     # 版本一致
npm run release:check                     # 完整测试 + 构建 + portable/产物验证，默认不执行安装程序
npm run release:prepare                   # 构建 + 产物验证 + 守卫（不跑 npm test）
npm run release:verify                    # 只看产物守卫
node scripts/make-checksums.mjs --dir=dist-release    # 重新生成校验和
```

需要实际安装验证时，只在隔离环境执行 `npm run release:check -- --with-installer`。
各行是按目的选择的入口，不要求顺序全部执行；`release:prepare` / `--skip-tests` 的成功
不能替代完整 canonical 或精确 SHA 的正式发布证明。

`release-check.yml` 仍是手动完整检查入口，始终运行 `npm test`；它不创建 Release。
其中 installer job 受手动输入 `installer` 控制，默认 true。
正式 tag 流程不再重复这一步，而是依赖 tag 精确 SHA 已经通过的完整 main CI。

tag 应保持不变；ruleset 是否已配置须实际核实，文档不能证明已启用保护。发布时的重验缩小竞态窗口，
但 GitHub 没有提供“验证 tag 与 publish 原子完成”的单一事务。

手工核一个文件的 SHA-256 与 `SHA256SUMS.txt` 是否一致：

```powershell
certutil -hashfile dist-release\Pi-GUI-Setup-0.13.0.exe SHA256
```

## 十二、已知问题：v0.11.1 及更早的便携版不是 zip

**发到 v0.11.1 为止的 `Pi-GUI-<版本>-portable.zip` 实际上是 tar 归档**，
只是扩展名写成了 `.zip`。成因见 [development.md](development.md) 的「坑」一节
（`build-installer` 用了 GNU tar 的 `-a`，而 GNU tar 不支持 zip 且不报错）。

影响：**Windows 资源管理器双击打不开**，系统自带的解压会报
「找不到中央目录结尾记录」。文件本身没坏 —— 内容完整，只是格式与扩展名不符
（`SHA256SUMS.txt` 与它是对的上的：算的就是这份字节）。

**v0.11.1 的 Release 页面已经加了一段同样的说明**（含临时办法）——
只改了页面文字，**没有动任何二进制**：三个附件的 `size` 与 sha256 都还是发布时的值，
（`download_count` 是 0，没有用户受影响）。要不要换成正确的 zip 由维护者决定；
不换的理由是「不覆盖已发布的二进制」这条原则（见第七节）。

临时办法（任选其一）：

1. 用系统自带的 `tar` 解 —— 它能读 tar：`tar -xf Pi-GUI-0.11.1-portable.zip`
2. 用 7-Zip / WinRAR 解 —— 它们按内容识别，不看扩展名

**v0.12.0 起已修复**，而且顺带把体积从 342 MB 降到 141 MB ——
旧产物是**零压缩的 tar**，新产物是正常 deflate 压缩的 zip。

发布守卫现在会验「开头是 `PK\x03\x04` 且末尾有中央目录结尾记录（EOCD）」，
这个形态不会再发出去。`test:portable` 也补了同样的断言 ——
它以前解压用的是同一个 GNU tar，所以看不出来（**造和验用同一把错误的尺子**）。

## 十三、相关文档

- [development.md](development.md) — 三种构建形态、离线 / 代理构建
- [testing.md](testing.md) — 测试分层（哪一层在哪个 workflow 里跑）
- [updates.md](updates.md) — 应用内怎么发现新版本（资产命名为什么不能乱改）
