# PR #138：供应商管理简化与性能整改

> 历史状态 · [PR #138](https://github.com/HYJ1817/pi-gui/pull/138) 于 2026-12-09 合入 `ba1fbf0f`。下文分支状态、当期授权和未验项仅对应原记录。

更新：2026-12-09；分支 `feat/provider-management-overhaul`；本轮基线 `fc22ee5783c92a4eeadd945d7c667b44318b4c30`。[PR #138](https://github.com/HYJ1817/pi-gui/pull/138) 保持 draft/open，只提交和推送，不合并、不发布。

## 当前结论

内联 Key 输入、Pi 原生内存暂存和保存前网络试用已与持久化存储资格分开。Windows ACL 改为异步检查，管理 GET 不再等待 ACL；弹窗先显示已有内容，能力后台更新。删除独立凭据窗口及旧协议，保留现有界面、模型管理和 OAuth。源码专项、实际 Electron renderer 和打包检查已有证据，完整 canonical 证明以新 head PR CI 为准。

**默认用户配置下正式 Windows 应用的完整实机验收尚未完成。** Computer Use 最后一次返回 `Native apps: ... failed to connect native pipe ... (os error 2)` 和 `The browser access host is unavailable`。本轮未向默认用户目录写凭据、未修改用户 ACL、未调用商业供应商；TEMP/HTTP doubles 的结果不能将该要求记为通过。

## 根因与简化后的调用链

旧实现让输入或暂存新 Key 也先要求整个持久化目录合格。`provider-config-store.js` 用 `spawnSync` 执行 PowerShell，prepare、bridge、server 接线和页面能力刷新可能重复检查；正向资格缺少合理复用，恢复焦点及能力更新后还会完整 GET。一次配置保存期间共享 Node 线程被同步检查阻塞约 1.8 秒。

本机此前只读诊断还确认默认 Pi 祖先目录继承外部账户修改/删除权限。Pi 创建文件的 Unix `0600` 在 Windows 不等于私有 DACL。该真实问题继续阻止不安全落盘，但不再阻止新输入用于内存试用。未读取或输出现有 `auth.json` 原文。

```text
简化前
打开/焦点 → 私有资格握手 → 同步 PowerShell/prepare → 完整 management GET
新 Key → HTTP stage → bridge 重复 persistentStorage → SDK → Pi 内存槽
另有旧凭据窗口：open → prepare → nonce/flow → stage/cancel/status
保存 → 配置/凭据事务和多次同步 ACL → 原生写入 → 回读/同步

简化后
打开页面/弹窗 → 先渲染已有快照；后台私有 status 单飞/有界缓存
新 Key → HTTP credential-stage → 草稿/目标/worker 校验 → Pi 原生内存槽
拉目录/连接/单模型测试 → 复用草稿和 stage → 本次目标授权 → 网络
保存 → fresh prepare/ACL/身份复核 → Pi AuthStorage 写入
  → 事务回执/fresh 回读 → 按需模型目录及只读 Runtime 证据
```

新输入由表单持有；draft、配置、snapshot、SSE、日志、收据和 journal 不存完整 Key。编辑时空输入保留旧 Key，旧秘密不回填；更换、清除、OAuth 替换保留原有确认。关闭或换目标撤销迟到结果。

## 删除、合并与安全边界

- 删除 `electron/provider-credential-page.cjs`、`provider-credential-preload.cjs` 和旧窗口协议。desktop IPC 只保留 `status / close-draft / repair-storage`。
- 合并 bridge 重复资格检查与旧 flow 状态机；新 Key 内存 stage 不检查持久化 ACL。私有 `capability()` 等待真实资格，management GET 的桌面存储投影先为 `null`，不启动 ACL。
- PowerShell runner 改异步 `execFile`，事务/journal/recovery 及调用方完整 await。只读资格按目标单飞，正向缓存有上限，文件/目录身份及权限 witness 变化失效；SDK 资格按 worker 身份复用。**缓存不授权实际写入；写入前仍 fresh 复核。**
- 去掉 dialog 的 focus 全量探测及 status 后额外 GET，复用在途拉取/测试和草稿。保留公共 API Picker、Base URL/Models URL、双栏/搜索/批量选择、手动模型、JSON 导入、高级设置和 OAuth/订阅登录。
- 保留配置仓储、Pi worker/AuthStorage、OAuth owner、网络目标授权及安全事务。worker 以完整 auth 内容 HMAC 和祖先身份允许安全私有 inode 替换；其他 OAuth/认证内容变化继续冲突。prepared recovery 在 ACL await 后、回执发布前再次检查 models/metadata，拒绝期间的外部修改。
- 实际不安全目录只按固定可恢复计划修复，先原生确认，不递归修改整个用户目录。本轮没有应用任何 ACL 变更。

未扩展 PR #139、模型加载或多会话架构。`rpc-bridge.js` 只将供应商 witness 的 await 放到同步 spawn/监听注册之前，保留 generation/cwd/shutdown 守卫；不重启无关 Runtime、不发 `set_model`、不改其他会话思考等级。Pi 1.8 凭据适配资格不推出 Runtime 自动 applied；只读同步版本门控仍为 1.5.0/1.6.0，1.8 缺证据时保持 pending。

## 实际参考源码

| 固定来源 | 实际阅读及采用边界 |
| --- | --- |
| yetone/magpie `ffc2714e45f54068e6846f6d31301c90c313f4f1` | `internal/gui/assets/app.js` 内联输入/未保存拉取/目录选择，`internal/provider/models.go` 的 ModelsURL，`test.go` 小推理体；采用操作路径，不复制存储或权限 owner。 |
| PI-Desktop `6ff8d4fd05ff203e5caa98fd27a29ca249cf8368` | `ProviderSetupDialog.tsx`、`useVendorAccounts.ts`、provider IPC、OAuth/secret 实现；采用直接表单、缓存优先、序列/debounce，不复制 SQL/AES 秘密库。 |
| 已安装 Pi 1.8.0，只读包源码 | `dist/core/auth-storage.js`、公开 runtime/pi-ai 机制；采用 memory storage、reload 请求复用、锁内重读和目标槽修改。未修改全局包，不由 Unix mode 推定 Windows DACL。 |

详见[已有参考分析](provider-auth-rebuild-reference.md)及[方案参考对照](provider-management-rebuild-plan.md#12-2026-12-07-供应商专项实现对照)。其中旧 CredentialSheet、Key 不进普通 renderer 的表述属于历史实现；当前以[认证文档](provider-auth.md)、[前端合同](provider-management-frontend-contract.md)、[安全文档](security.md)为准。

## 修改前后性能

唯一[性能证据 JSON](ui/evidence/provider-management-overhaul/p0-performance-comparison.json)保留原始样本、进程列表、摘要和方法限制。不同层级时间不可相加。

### Windows 后端模块、真实 ACL、受控本地服务

Windows Node v24.22.1，重复操作各三次，handshake 和 synthetic memory-stage 各一次；TEMP 自建配置，真实文件系统/PowerShell，受控 loopback 供应商定时 35 ms（实际含调度约 39–45 ms），SDK 为确定性替身。TEMP 祖先真实不安全，旧 stage 与两版资格会拒绝；未以合格 fixture 掩盖结果。旧拒绝与当前 SDK 替身成功不是同等真实原生成功操作的提速比较。

| 操作 | 基线中位数 ms | 当前中位数 ms | PowerShell/操作 前→后 |
| --- | ---: | ---: | ---: |
| management GET 快照 | 659.967 | 3.735 | 1→0 |
| Key 内存 stage | 617.438，拒绝 | 0.196，SDK 替身成功 | 1→0 |
| 只读存储资格 | 604.408，不合格 | 592.429，不合格 | 1→1 |
| 无 Key 配置保存 | 1698.131 | 1704.134 | 3→3 |
| 模型目录拉取 | 47.552 | 47.415 | 0→0 |
| 强制刷新模型目录 | 47.337 | 47.789 | 0→0 |
| 无 Runtime 同步回读 | 4.381 | 4.088 | 0→0 |
| 首次私有能力（单次） | 623.505 | 614.260 | 1→1 |

保存期间最大事件循环延迟 **1828.735→46.891 ms**，独立 worker 并发 HTTP 探针最大响应 **1819.093→38.855 ms**。这证明共享 Node 阻塞解除，不是实际多 Pi 会话验收。拉目录本地额外处理 **3.36–13.70→2.67–11.16 ms**；不声称网络变快。

真实 Windows runner 的 durable-store lifecycle 检查次数：dispatch/finish 各 **3→2**，首次凭据流程 **11→9**，已有 ledger **15→13**；普通配置 **3→3**，finished ledger 普通配置 **4→4**。该测量排除 SDK/native worker/网络，期间有其他专项运行，只比较次数；原临时 runner 命令未归档，证据保留原调用列表，不杜撰复查命令。

**无 Key 保存仍约 1.7 秒；凭据 store lifecycle 仍有 9/13 次跨阶段安全检查。** 本轮去掉重复 ledger 检查，保留安装文件、journal、恢复和实时写入复核，没有为了降低计数取消保护。

### 真实 Electron renderer、HTTP/status 替身

Electron 44.4.3 / Chrome 152.0.7977.130，1320×820，生产 providers 模块/CSS、450 模型，正常 sandbox/contextIsolation，关闭 nodeIntegration，无 `--no-sandbox`。每版每组 3 次，共 **12/12 有效样本**，交替顺序，保留冷样本。management 40 ms、legacy 10 ms、status 0/250 ms 为合成响应；从入口调用/点击前到目标尺寸与祖先可见并跨两个 RAF，不是动画完成或应用启动时间。

| status 延迟 | 可见反馈 | 基线中位数 ms | 当前中位数 ms |
| --- | --- | ---: | ---: |
| 0 ms | 管理页服务行 | 95.0 | 96.2 |
| 0 ms | 添加框架 | 31.6 | 31.8 |
| 0 ms | 服务选择器 | 83.4 | 31.8 |
| 250 ms | 管理页服务行 | 110.8 | 90.8 |
| 250 ms | 添加框架 | 31.3 | 37.7 |
| 250 ms | 服务选择器 | 350.2 | 37.8 |

250 ms 组选择器范围基线 347.7–352.0、当前 32.8–38.8 ms，当前三次均先于 status 完成。0 ms 组只记录先后关系，不推断等待因果。管理页样本少且含冷样本，不宣称整体加速。管理页每样本 GET 都 1 次；添加阶段额外 GET **1→0**。每样本 Electron Browser/GPU/Utility/Tab 各一（共 4），另 Node 启动器 1；无后端/worker/ACL helper，外网尝试 0，浏览器错误 0。因此不代表真实 preload、ACL、默认目录持久化或实际多会话结果。

## 专项、审查与 CI

未运行本地完整 `npm test`；新 head 完整 CI 是 canonical。以下套件有重叠，不相加为总通过数。

| 验证 | 实际结果 |
| --- | --- |
| 最终 management-p5 / contract / HTTP / overhaul-backend | **133/133，0 skip，124.84 s** |
| opening + repair IPC（最终补回 native switches、inspect-brk） | **19/19，0 skip，0.19 s** |
| SDK 专项 | **33/33** |
| Runtime 同步 / 原生 auth 集成 | **97/97 / 146/146** |
| 后端组合，与上述有重叠 | **187/187，0 skip** |
| readonly missing-auth / 去重复 | **10/10** |
| 最终 store + ACL | **47 pass / 3 fail / 0 skip，128.56 s** |
| prepared recovery 外部 models/metadata 修改 | red **0/2** → green **2/2**；独立重跑 **2/2** |
| pending 私有 status 下 GET 不等待 ACL | red **0/1** → 最终四文件组通过；独立相关两例 **2/2** |
| smoke / ux-state | **1345/1345 / 15/15** |
| fixtures、最终 build:app -- --rebuild | exit 0 |
| 最终 app-check | **27/27** |
| 真实沙箱 desktop/preload 与 IPC fixture | **24/24，exit 0，1.48 s**；不证明 SDK/持久化 |
| 最终打包 frontend Electron 布局 | **73 checks / 8 captures**，API/native confirmation doubles |

store 三失败为首次创建 auth、安全私有 inode 替换、并发 auth 创建。`fc22ee57` 同一 TEMP 祖先也复现 `ancestor-danger/config_unsafe`；未放宽 ACL、未跳过、未计为通过。6 项故障探针覆盖安全完整 auth copy、其他 OAuth 修改、祖先交换、authorize false/throw、worker 身份交换。独立功能/安全复审及最后 recovery/GET 增量已完成，有证据发现已修复；不代替用户合并审批。

基线 CI run `48071691148` 对应 `fc22ee57`，5 成功、core/ui/gate 失败。已修正 smoke 禁止普通页密码框和 ux-state 寻找旧 `data-credential-trigger` 的过时断言，保留能力不足、禁用、秘密保护和错误覆盖。新 head 完整 CI 推送后另行核对，不继承旧成功项。

### 断言变化

删除独立窗口后 desktop 从 906→103 行。基线模块 43 检查，Electron 分支静态展开合格 53/拒绝 50；当前静态展开 24，并在指定正常沙箱 runtime 上实际完成 **24/24，exit 0**（TEMP `pi-cred-desktop-current-7Ud6zi` 的 execution-result/report）；不证明 SDK 或持久化。删去旧窗口/nonce、sheet preload/CSP/布局/主题/导航和开窗状态机。内联输入/显隐/取消、OAuth 确认、迟到 stage、错误恢复在现有 UI/Electron 专项；后端保存/清除在 SDK worker fixture 集成。当前 desktop 只证明生产 preload/controller 与 IPC fixture；原 Electron→真实 socket HTTP→worker 全链无等价单条替代证明，完整实机要求仍未通过。

opening 用例从 9→11，补回 `hasSwitch:true`、`NODE_OPTIONS --inspect-brk`，并检查全部 native switches/execArgv。窗口销毁标题已改准确，不将 destroyMain fixture 当真实导航验收。测试断言变化与证明边界如实记录。

## 正式产物与实机待验证

EXE：`C:/Users/21022/.codex/worktrees/provider-management-overhaul/pi-GUI/dist-app/Pi GUI-win32-x64/Pi GUI.exe`

目录：`C:/Users/21022/.codex/worktrees/provider-management-overhaul/pi-GUI/dist-app/Pi GUI-win32-x64`

EXE 246,324,736 bytes，SHA256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`，整包约 375.1 MiB。EXE 是 Electron shell，哈希不变不证明产品代码未变；backend/private worker/frontend 的重建对照见[产物身份](ui/evidence/provider-management-overhaul/p0-inline-package-identity.json)。[最终布局报告](ui/evidence/provider-management-overhaul/p0-inline-layout-report.json)和[窄窗浅色截图](ui/evidence/provider-management-overhaul/inline-key-narrow-light-ready.png)保留证据。离线复制 runtime 的 73/73 文件 SHA 与原安装一致，用于规避原路径 pre-JS `0x80000003`；正常沙箱未绕过，这仍不是正式应用默认用户链。

以下最终验收尚未取得结果，不由 fixture 推导：

1. 默认用户正式应用：添加兼容服务，输入无价值受控 Key，保存前拉目录、连接及单模型推理。
2. 保存、新会话真实调用、退出重启后可用，编辑保留/更换/清除 Key。
3. 原有 OAuth/订阅登录、无 Key 本地服务实机回归，实际多 Pi 会话运行中修改供应商。
4. 默认目录如仍不安全，用户在应用中确认固定范围后修复并确认可恢复；本轮未执行修复。

不要求管理员、环境变量、PowerShell 或用户隔离目录。正常表单直接填写；异常短提示、诊断在次级入口。控制通道恢复后继续实机步骤，不用旧商业供应商历史或 mock 替代。

## 复查命令与提交身份

本轮产品行为提交 `91ef2c74`，测试提交 `7d22b959`；报告提交可用 `git log -1 --format=%H -- docs/provider-key-p0-remediation.md` 定位。产物及主要性能验证在这两个提交前的相同产品源码上执行，提交后未改产品文件，构建身份 JSON 按每文件 SHA 绑定源码。报告自身的最终 SHA 在交付消息给出，不伪造自引用 SHA。

```powershell
node --test tests/provider-management-p5.cjs tests/provider-management-contract.cjs tests/provider-management-http.cjs tests/provider-overhaul-backend.cjs
node --test tests/provider-credential-opening.cjs tests/provider-storage-repair-ipc.cjs
node --test tests/provider-config-store.cjs tests/provider-storage-acl.cjs
node tests/smoke.cjs
node tests/ux-state.cjs
npm run fixtures
npm run build:app -- --rebuild
node tests/app-check.cjs
node tests/fixtures/provider-performance.cjs --source <baseline-export> --out <TEMP-report> --iterations 3
```

最后一个是 opt-in 性能驱动，不加入常规测试链，不写默认用户配置。Electron renderer/布局使用已有 `tests/provider-overhaul-electron.cjs`，入口、来源哈希和 doubles 由报告记录；desktop 专项使用相同已核对 runtime 直接启动 `tests/provider-credential-desktop.cjs`，只设置 own TEMP fixture。完整 npm test 仅交 PR CI。

## 文档与回滚

同步既有 architecture、provider-auth、security、frontend-contract 和唯一 UI 规范；只归档一份性能 JSON，更新既有产物和布局证据。业务代码、专项测试、文档证据按回滚边界提交。需要回退时逆序 revert 对应提交并重新 `npm run build:app -- --rebuild`。本轮无用户 ACL、会话、秘密库或全局 Pi 变更；实际权限修复仍需另行确认，不能在代码回滚中猜测恢复用户权限。
