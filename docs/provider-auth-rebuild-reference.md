# Provider Auth 重构：冻结源码参考

日期：2026-11-28。本文是精简、可长期定位的源码对照，不是实现验收或远端登录证明。
实际运行、失败历史和未验证项单列于[验收材料](provider-auth-rebuild-acceptance.md)。

## 1. 身份、来源与许可

- pi-GUI 调查基线：`97d66dc6b91c759748c41db60a37aa6a23b4405c`，分支 `feat/provider-auth-rebuild`。
- 参考仓库：[vastsa/PI-Desktop](https://github.com/vastsa/PI-Desktop)，最终冻结
  **`6ff8d4fd05ff203e5caa98fd27a29ca249cf8368`**，取得时间
  **2026-11-28T08:21:03.354148Z**。本文“参考源码”一律指此快照，不追踪 main 漂移。
- 首次快照为 `1e63a4fbeaadbd4234083c9b1c24230563bb6bd6`；已有调查核对两次 SHA 间
  下表十个文件以及相关认证 CSS、测试均未变化。i18n/窗口接线按最终快照重核。
- 原调查只读上述源码、CSS、i18n 与测试；没有运行参考程序、脚本、构建、测试或包管理器，
  没有安装依赖、查看真实凭据或执行 OAuth。静态读到 test 声明不算测试通过。
- [LICENSE](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/LICENSE#L1-L17)
  为 LGPL v3。依本项目[参考规则](ui/pi-desktop-reference/README.md)，仅提炼行为、结构与尺寸，
  用本项目原生 JS/公共组件独立实现；不整段复制 React、CSS、测试、文案或资源。
  未来若需代码复用，应另作许可与项目决策，本文不授予许可。

本机原始调查索引（TEMP 可被清理，不作为唯一长期来源）：

- `C:/Users/21022/AppData/Local/Temp/pi-desktop-auth-research-h6k2ahmk/provider-auth-reference-report.md`
- 只读源码：`C:/Users/21022/AppData/Local/Temp/pi-desktop-auth-research-h6k2ahmk/latest-l9vfpca6`
- 后端调查：`C:/Users/21022/AppData/Local/Temp/provider-auth-backend-research-20c0fb-20261128.md`

以下永久链接、公开类型定位和本仓库入口保留主要结论；不把整批临时日志/截图复制入库。

## 2. 十个指定文件：行为与目标落点

| 冻结参考源码 | 提炼的事实 | pi-GUI 落点或差异 |
| --- | --- | --- |
| [ModelConfigPage.tsx:491–669](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/components/settings/ModelConfigPage.tsx#L491-L669) | 统一服务列表；订阅 tile 点击直接退出 setup 并 startLogin | 由点击入口发起一次目标登录，不让 modal 挂载反复 start |
| [ServiceChooser.tsx:62–272](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/components/settings/ServiceChooser.tsx#L62-L272) | 本地搜索、订阅/API 分组；已有账户不禁用订阅；几何方向键 | 复用现有目录与 descriptor，不复制供应商硬编码表 |
| [ProviderSetupDialog.tsx:256–675](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/components/settings/ProviderSetupDialog.tsx#L256-L675) | chooser/form、API 字段、双模型 pane、高级层；saving 不取消 | 复用已有草稿、提交及发现授权，不另造配置仓储 |
| [OAuthLoginDialog.tsx:25–285](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/components/settings/OAuthLoginDialog.tsx#L25-L285) | dialog 观察 caller 已启动的 session；状态、URL、device、prompt；取消/Escape 同路 | 目标化 OAuth modal；保留本项目 secret 拒绝与安全错误，不复制普通 renderer 密码框 |
| [VendorAccountDialog.tsx:47–195](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/components/settings/VendorAccountDialog.tsx#L47-L195) | 名称/模型/headers 编辑，不收 API Key | 只使用 Pi 单 provider 槽与 GUI metadata；不承诺同 vendor 多账号 |
| [useVendorAccounts.ts:72–241](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/components/settings/useVendorAccounts.ts#L72-L241) | providerId 映射账户，click 启动，终态与 refresh 分开 | 成功与回读分开；不复制删除账户后自动改 app default |
| [oauth-login-session.ts:47–125](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/lib/oauth-login-session.ts#L47-L125) | 先订阅后 start；未知 id 缓冲；按 id 回放；respond/cancel 等 start；dispose 仅卸监听 | 本项目是快照轮询，不必复制事件 replay；继续核对 provider/operation/flow/prompt/generation/revision |
| [oauth-login-prompt.ts:1–14](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/lib/oauth-login-prompt.ts#L1-L14) | text 可空，manual/secret 非空，select 用 option | 本项目公开 prompt 仍按现有非空/白名单合同，不能照搬空值或 secret |
| [electron/main/oauth.ts](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/electron/main/oauth.ts#L376-L563) | main 持有 vendor、attempt、独立账户/credential store；同 vendor 替换先 abort/drain | 只借鉴释放顺序；凭据、callback、PKCE、refresh 继续交给 Pi SDK |
| [ipc/provider-ipc.ts:218–336](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/electron/main/ipc/provider-ipc.ts#L218-L336) | vendor/start/respond/cancel/delete 桥；OAuth test 只 resolveAuth | 沿用 `/api/provider-auth`；不把 resolveAuth 当真实推理/远端有效性证明 |

## 3. 生命周期：借鉴与不照搬

1. **一次点击、同一身份。** caller 发起、dialog 观察。callback 先完成而取消 prompt 时，只清同一旧问题，
   不能丢新问题。参考[共享交互类型](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/packages/shared/src/types/providers.ts#L130-L180)
   与[main prompt 桥](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/electron/main/oauth.ts#L1271-L1318)。
2. **浏览器自动打开与手动兜底分开。** 参考 main 按安全 openExternal 的 resolve/reject 报 opened；
   UI 保留复制/重开；device 通知本身不自动开浏览器；没有已实现倒计时可照抄。
   见[通知桥](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/electron/main/oauth.ts#L1322-L1381)。
3. **取消不等于卸载。** 参考 dispose 只卸监听；同 vendor 再次登录先取消并等待旧 attempt finished。
   目标仍须自行验证关闭后的 late start、取消回读、retry 释放、terminal 单次处理，不能仅凭参考有 cancel 宣称无竞态。
4. **保留更强守卫。** 参考 respond 没有处理 `{ok:false}`，也没有本项目 generation/revision；
   不能复制为“发送输入即接受”。参考原生错误/progress、普通 renderer secret 均不符合本项目边界。
5. **账户删除与登出不等价。** 参考 native remove 会删独立 provider 行和 secret，plugin sign-out 只清 secret；
   删除默认账户还可能选下一 ready 服务。pi-GUI logout 只删除 Pi 目标 credential，不删 config/env/其他槽，
   不自动改当前/默认模型，不强制重启 Pi。参考 done 后模型刷新失败也不回滚登录，不能将登录与模型加载混为一个成功。
6. **不移植存储。** 参考使用自己的 SQL provider 表、provider-scoped secret 与 AES 文件存储，见
   [oauth.ts:453–511](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/electron/main/oauth.ts#L453-L511)、
   [secrets.rs:1–78](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/crates/host-core/src/secrets.rs#L1-L78)。
   这不是 Pi AuthStorage 已支持账户 UUID、email、套餐或多账号的证据。

## 4. 布局与 i18n：只是源码规则

目标规范始终是[全局 UI/UX 设计规范](ui/design-system.md)，复用 `.btn`、字段、Token 与
`openModal` 的 Tab trap/回焦。以下是参考 CSS 声明，不是本次浏览器实测值，也不要求复制全部数值。

| 参考规则 | 固定源码 |
| --- | --- |
| CSS 为集中入口，providers → model-config → service-setup → responsive 等层叠顺序有效 | [globals.css:12–42](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/styles/globals.css#L12-L42) |
| setup 宽 min(1040px,100vw−48px)、高 min(720px,100vh−64px)；固定头、body 内滚、留 2px 焦点空间 | [model-config.css:36–95](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/styles/model-config.css#L36-L95) |
| account editor 同 1040×720 约束，有独立 footer | [model-config.css:1374–1418](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/styles/model-config.css#L1374-L1418) |
| OAuth 紧凑壳 width min(100%,520px)、max-height min(86vh,720px)、padding20/gap14，不固定高度 | [providers.css:1198–1330](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/styles/providers.css#L1198-L1330) |
| ≤940px 两列改一列，editor 高度 auto；≤720px setup 头动作换行 | [model-config.css:1867–1911](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/src/styles/model-config.css#L1867-L1911) |

参考 portal 避免 transform 祖先截断，但目标三个 dialog 并无通用 Tab 循环/关闭回焦实现；
`role/aria-modal` 不能代替焦点隔离。目标保留已有公共 modal 行为，不复制此缺口。
简中/英文参考为[zh-CN:1966–1990](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/packages/i18n/src/locales/zh-CN/index.ts#L1966-L1990)
和[en:1988–2015](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/packages/i18n/src/locales/en/index.ts#L1988-L2015)：
借鉴“用订阅登录、复制链接、重新打开、继续”等动作划分，不复制整套文案；SDK 动态文本不等于已完整本地化。

参考[session tests](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/test/oauth-login-session.test.mjs#L72-L220)
有 7 个声明，[prompt tests](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/test/oauth-login-prompt.test.mjs#L13-L26)
有 2 个；[vendor OAuth tests](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/test/vendor-oauth-login.test.mjs#L515-L738)
及[布局守卫](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/test/provider-form-layout.test.mjs#L279-L375)
只作为覆盖思路。上述测试均未运行，字符串/CSS 守卫不证明实际渲染。

## 5. Pi 1.6 公开契约与本项目事实 owner

已有后端调查只读定位已安装 `@earendil-works/pi-coding-agent@1.6.0` 的根公开 export，
未 import/运行真实 SDK、登录或读真实 auth 文件。可在已有安装根只读核对以下文件，无须安装新包：

| 包内相对位置 | 已读事实 |
| --- | --- |
| `dist/index.js`、`dist/core/model-runtime.d.ts` | 根公开 ModelRuntime；create/getProviders/checkAuth/listCredentials/login/logout 等方法；方法存在不替代写入安全资格 |
| `node_modules/@earendil-works/pi-ai/dist/auth/types.d.ts` | CredentialInfo 只有 providerId/type；prompt 为 text/secret/select/manual_code，select options 为 id/label/description；SDK 不给 GUI prompt id |
| `node_modules/@earendil-works/pi-ai/dist/models.js:274–305,365–422` | OAuth checkAuth 只看本地槽与方法，不做远端验证；login 由原生方法取得 credential 后保存，logout 删除目标 provider |
| `dist/core/auth-storage.js:377–431` | read 可能解析 command/env；modify/delete 锁内重读且只改目标；list 不解析秘密；不得用自行读 auth 文件补能力 |

本项目可定位实现与约束：

- [provider-auth-sdk.js](../server/provider-auth-sdk.js)：已证明 launch identity 的同包公开 export、隔离 worker、
  安全 descriptor/URL/prompt/固定错误出口；Pi SDK/AuthStorage 是 OAuth 协议与原生凭据事实的唯一 owner，
  GUI 不另建 secret store、renderer 凭据或第二认证 flow owner。
- [provider-auth.js](../server/provider-auth.js)：唯一用户级 flow、单飞、prompt/abort、代次与终态 fresh read；
  GET 顶层 `readbackFresh` 是显式 boolean，只有 fresh post-write read 才能成为后端 `success`。
- [provider-management.js](../server/provider-management.js) 与 [records](../server/provider-config-records.js)：
  每次管理 GET fresh read；native id 另经 private inspector 比对；配置/metadata/native 身份按 providerId 投影，
  不成为第二认证库。metadata source marker 仅是历史身份 hint；native-only metadata commit 必须 fresh
  `present:true/type:'oauth'`，不构造伪 config/Endpoint。
- [provider-config-sync.js](../server/provider-config-sync.js) 与 [server.js](../server.js)：生产只读同步，
  不 restart、不 `set_model`、不改当前/默认模型；认证 success、配置 saved、同步 applied 分开。
- [前端合同](provider-management-frontend-contract.md)：`serviceId=providerId`、`configuration/native-oauth` 来源、
  三值 authentication、`remoteVerified:null`、native `connection:null/models:[]` 合法。method eligibility 来自
  Runtime 公开 OAuth method 与 `canLogin`，`isSubscription` 只分类；API-key-only 排除，mixed 保留 API tile。
  前端登录/退出共用单一 session poller；终态独立 auth GET 严格匹配 provider/operation/flowId/generation/revision，
  登录需要目标槽 true，账户登出另需 management 双 fresh 与同目标 false。具体验收由验收材料裁定。

参考工程 [package.json](https://github.com/vastsa/PI-Desktop/blob/6ff8d4fd05ff203e5caa98fd27a29ca249cf8368/apps/desktop/package.json#L39)
固定的 `@earendil-works/pi-ai` 是 1.5.2，不是目标机 Pi 1.6 的兼容证明；不得混用版本结论。

历史基线曾证实空 config 不刷新认证、CLI 变化读陈旧状态、native-only 账户缺行及 auth POST 被 legacy owner gate 挡住；
它们是历史缺陷，不是当前行为结论。native-only 首次 commit 的 guard 顺序（H5）与 worker URL 双重转义（H6）
也已从待修列表移出：代码已修，分别有作者端管理回归与实际 worker 合法/危险 URL 检查；不再记录为未解决。
这些作者回归不代表第三方 OAuth、远端账户有效性、所有 SDK/RPC 版本、存储 ACL、正常 sandbox 或最终 GUI 已验收；
已安装 Pi 1.6 的公开源码形状也不放宽各自独立资格。当前实际证据与仍待分类/验证的项见[重构验收材料](provider-auth-rebuild-acceptance.md)。
