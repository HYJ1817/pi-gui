# 版本检查与更新

Pi GUI 能告诉你「有没有新版本」，并把发布说明摆出来，再让你自己点开 GitHub 的
Release 页面或安装包。

**Windows 安装版现在支持用户主动触发的下载、校验和重启更新。**
更新偏好默认是「手动」：自动检查新版本并提醒，下载、校验和安装都由用户发起。
用户可以在「设置 → 信息 → 软件更新」显式改为「自动」；自动模式也只是把
「后台下载」和「正常安全退出时安装」交给主进程调度，下载、SHA256、维护锁、
安装助手与回滚的每一步都不跳过。开发模式仅检查，便携版下载后手动替换。
新流程、偏好持久化与安全边界见 [Windows 应用内更新](windows-in-app-update.md)；
本次验收证据见 [应用更新偏好验收](in-app-update-preferences-acceptance.md)。

这里其实是**两件不同的事**，本文分成两部分写，因为把它们混在一句话里迟早会出事
（「Pi 更新」和「Pi GUI 更新」说的不是同一个对象）：

| | 管什么 | 端点 | 会不会执行命令 | 官方来源 |
|---|---|---|---|---|
| **第一部分：Pi GUI 更新** | 这个界面要不要升级 | `/api/update` | 网页版不会；Windows 安装版经固定助手/NSIS，参数固定 | GitHub Release |
| **第二部分：Pi 运行时更新** | 它驱动的那个 `pi` 要不要升级 | `/api/pi-update` | 只会在用户确认后跑 `pi update --self` | `https://pi.dev/api/latest-version` |

还有**第三件独立的事**：首次启动时安装缺失的 Node / Pi / Git。
它有自己的状态机、计划校验和安装边界，只在用户点击后运行，不重装已有组件，
也不复用上面两条更新路径。见[首次环境检测与一键安装](environment-setup.md)。

两者的**状态、相位、缓存、文案、代码模块**（`server/update-check.js` 对
`server/pi-update.js`、`public/update.js` 对 `public/pi-update.js`）各有一套，
**绝不互相复用**。命名也刻意分开：`update` 只指 Pi GUI 自己，`pi-update` 只指运行时。

# 第一部分：Pi GUI 更新（`/api/update`）

## 一、数据源

优先查询本仓库的公开 Release API。

```
GET https://api.github.com/repos/HYJ1817/pi-gui/releases/latest
```

`/releases/latest` 按 GitHub 的定义**只返回最新的非草稿、非预发布 Release**，
所以「稳定版用户拿到的是稳定版」这件事首先由数据源保证，代码里再判一次
（见下面的稳定版策略）只是双保险。

匿名 API 限流、连接失败或超时时，后端用 `HEAD` 查询同仓库的
`https://github.com/HYJ1817/pi-gui/releases/latest`，只接受跳转到该仓库
`tag/v主版本.次版本.修订号` 的结果。发现新版后并行查询安装版、便携包和
`SHA256SUMS.txt` 的响应头，保留成功取得大小的文件及其固定下载地址。
部分文件不可用时，下次检查会重新查询。此路径只提供版本与文件信息，
更新说明可通过 Release 页面查看。

后端依据 [GitHub REST API 限流规则](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit)
识别 `429` 和带有限流证据的 `403`。证据包括配额用尽、有效 `Retry-After`，
或 8 KiB 以内 JSON 错误消息明确指出主限流或次级限流。普通 `403` 返回 `github-error`。
`Retry-After` 支持秒数与 HTTP 日期。配额用尽时同时核对 `x-ratelimit-reset`，
两个时限取较晚者。缺少有效时限时等待一分钟，连续次级限流按指数退避，
单次等待上限为 24 小时。冷却期内手动检查、下载前和安装前复查都直接查询
官方 Release 响应头。备用查询遇到限流时单独计算等待时间，两个入口都限流时
暂停请求，任一入口到期后即可使用。普通网络故障可立即重试。

桌面系统代理或 PAC 选中上游代理时，`api.github.com`、`github.com`、
`release-assets.githubusercontent.com`、`objects.githubusercontent.com`
和 `pi.dev` 的 HTTPS 443 更新请求可由代理解析域名。直连和 TUN 仍按本机
解析结果连接，已绑定 IP 的请求继续使用原地址。

**renderer 不直接访问 GitHub。** 链路是：

```
Renderer
   ↓  GET /api/update[?force=1]
server/router.js
   ↓
server/update-check.js
   ↓  GET https://api.github.com/…
GitHub
```

这么绕一层的理由有两个，都不是洁癖：

1. **CORS 与令牌**。页面直连 api.github.com 会撞 CORS，而且要把
   GitHub 域名加进后端的 Origin 白名单 —— 那等于为了让一个可选功能可用，
   把主边界放松一点。走自己的后端就没有这个问题。
2. **过滤要在边界上做**。响应里的 `html_url` / `browser_download_url` 是
   **外部数据**，后端先过一遍白名单再交给前端（见「外链安全」）。

### 接口

```
GET /api/update              走缓存（30 分钟内直接复用）
GET /api/update?force=1      绕过缓存（用户主动点「检查更新」时用）
```

有更新：

```json
{
  "ok": true,
  "currentVersion": "0.11.1",
  "latestVersion": "0.12.0",
  "updateAvailable": true,
  "cached": false,
  "release": {
    "name": "Pi GUI v0.12.0",
    "tag": "v0.12.0",
    "publishedAt": "2026-09-30T09:00:00Z",
    "notes": "…",
    "notesTruncated": false,
    "url": "https://github.com/HYJ1817/pi-gui/releases/tag/v0.12.0",
    "assets": [
      { "name": "Pi-GUI-Setup-0.12.0.exe", "size": 105020429, "url": "https://github.com/…", "kind": "installer" }
    ],
    "droppedAssets": 0
  }
}
```

无更新：只有 `ok / currentVersion / latestVersion / updateAvailable / cached`，
**不带 `release`** —— 前端没有可展示的东西，少传一份外部内容就少一份暴露面。

检查失败：

```json
{ "ok": false, "error": "暂时无法连接 GitHub", "code": "network" }
```

`code` 是内部错误类型（`timeout` / `network` / `rate-limit` / `github-error` /
`invalid-response` / `no-release`），**不是**技术细节：没有状态码、没有 header、
没有堆栈、没有 GitHub 的原文。前端用它选文案，用户看不到它。

失败也回 **HTTP 200**：HTTP 层这次调用是成功的，「检查失败」是业务结果。
用 5xx 表示会让前端把它当成后端故障。

## 二、版本比较

自己实现，**不引入 `semver`**。只需要两条规则，而引入一个包要付随包分发与
许可证的成本（本项目零运行时依赖是硬约束）。实现在 `server/update-check.js`：

```js
parseVersion('v0.11.0')   // → { major:0, minor:11, patch:0, prerelease:[] }
compareVersions('0.11.0', '0.12.0')   // → -1
```

规则：

1. **major > minor > patch**
2. **有 prerelease 的小于同版本正式版**（`0.12.0-rc.1 < 0.12.0`）
3. prerelease 逐段比：数字段按数值、**数字段小于字母段**、其余按字典序
   （`0.12.0-beta.1 < 0.12.0-rc.1`）

接受的写法：`0.11.0` / `v0.11.0` / `1.0.0` / `0.12.0-beta.1` / `0.12.0-rc.1`，
也容忍缺段（`1` 等于 `1.0.0`）。

**非法版本不会把流程弄崩**：`parseVersion()` 回 `null`，
`compareVersions()` 对非法输入回 **`null` 而不是 `0`** ——
「不知道」和「一样大」是两件事，混起来会把一个奇怪的 tag 判成「已是最新」。
GitHub 上出现一个解析不了的 tag 时，结果是 `invalid-response`，用户看到的是
「GitHub 返回了无法识别的 Release 信息」，而不是一片空白或一个错误结论。

## 三、稳定版策略

**稳定版用户不会被提示升级到 prerelease。**

```
0.11.0  →  0.12.0          有更新
0.12.0  →  0.12.0          无更新
0.12.0  →  0.12.1          有更新
0.12.0  →  1.0.0           有更新
0.12.0  →  0.13.0-beta.1   不提示
```

最后一条在代码里显式判一次（`latest.prerelease.length && !current.prerelease.length`
→ 不提示）。数据源本身已经排除了 prerelease，所以这是双保险；它挡的是
「有人把预发布发成了正式 Release」以及以后换成 `releases` 列表接口的情况。

自己就在 prerelease 轨道上的人不受这条限制（同轨道内的前进照常提示）。

## 四、缓存

**内存缓存，TTL 30 分钟。** 只缓存**成功**结果。

- 普通 `GET /api/update` 在 TTL 内直接复用，`cached: true`
- `?force=1` 绕过缓存（手动检查用）
- **失败不写缓存** —— GitHub 抽风一次不该让用户接下来 30 分钟都点不动

不落盘：这是可再生的公开信息，写盘只会多一个需要清理的状态。

## 五、single-flight

同一时刻**只允许一个真实请求在飞**。后到的请求（不论带不带 `force`）
复用同一个 Promise。

```
/api/update?force=1  ┐
/api/update?force=1  ├─→ 只真正请求 GitHub 一次
/api/update?force=1  ┘
```

两层各自独立有效：前端在 `status === 'checking'` 时直接忽略重复点击，
后端再用 single-flight 兜住所有来源（多个窗口、脚本直连）。

## 六、自动检查

自动检查**不阻塞启动**，也不需要用户打开信息页。

- **桌面版由 Electron 主进程调度**：启动后约 **15 秒**检查一次，之后每 **6 小时**
  一次；定时器 `unref`，页面关掉也照常运行。用户主动点「检查更新」时走
  `force` 路径绕过 30 分钟缓存。失败在后台静默，不覆盖上一次成功发现。
- **网页版**仍由 `public/update.js` 在启动后延迟 **8 秒**检查一次；失败完全静默。
- **默认手动偏好**：发现新版本只提醒一次（同一个版本不重复），并点亮「信息」
  入口的小点。在支持应用内下载的桌面版，左下角还会出现独立的下载箭头，点击即可下载；进度与校验结果留在原位，对勾只打开更新详情。用户点「忽略此版本」后，只对这个版本停止提醒；发现更高版本时恢复。
- **自动偏好**：只对确认的 Windows NSIS 安装版可用。主进程在后台下载，完成
  SHA256 校验后给一次轻量「已准备好」提示；真正安装发生在正常安全退出时，
  仍要重新通过维护预检。自动模式不弹重复通知、不跳过任何安全步骤。
- 自动检查与手动检查**共用同一套状态与缓存**：自动走普通请求（吃缓存、避开限流），
  手动走 `force=1`。检查与自动下载在主进程内都是单飞。

## 七、手动检查

侧栏「诊断」→ 顶部「版本」小节 → `[检查更新]`。

信息页的「软件更新」卡片同时提供「更新偏好」单选（自动/手动）、文字状态、
下载进度与取消、忽略此版本。状态只从主进程的一份快照来；关闭页面不会停止
后台下载，重新打开会恢复真实阶段。自动选项只在主进程确认 Windows NSIS
安装版时可选，其它形态保持可见但禁用并给出原因。

状态是**单一字段**，五种取值：

| 状态 | 显示 |
|---|---|
| `idle` | `Pi GUI v<当前版本>` + `[检查更新]` |
| `checking` | `正在检查更新…`（按钮禁用） |
| `latest` | `当前已是最新版本` + `v<当前版本>` |
| `available` | `发现新版本 v0.12.0` + 当前版本 + 发布时间 + 发布说明 + `[查看 Release]` `[安装版]` `[便携版]` `[校验和]` |
| `error` | `暂时无法检查更新` + 具体原因 + `[重试]` |

（本节里的版本号是**示例**，不代表当前版本；当前版本以「诊断」面板显示的为准。）

刻意**不用几个互相冲突的 boolean 拼状态** —— `loading && hasUpdate && !error`
有 8 种取值，其中一半没有意义，而「网络失败显示成已是最新版」正是从这种
状态拼装里长出来的。所以：

> **「暂时无法检查更新」和「当前已是最新版本」是两句话，永远不会互相顶替。**

### Release 说明

GitHub 的 `body` 是**不可信外部 Markdown**，所以：

- 复用项目已有的安全渲染器 `public/markdown.js`（**先整体转义，再插入自己
  生成的白名单标签** ⇒ XSS 在语法层面不成立），**绝不** `innerHTML = release.body`
- 最大展示 4000 字，超出截断并提示「完整内容见 Release 页面」
- 说明里的**链接按 host 白名单在渲染时就收口**（见第八节的
  「Release Notes 里的链接为什么不是 `<a>`」）—— 否则一条
  「[点这里领奖](https://evil.example)」就能把用户引到站外

### 资产识别

按**真实命名**识别，不写死 `installer.exe` / `portable.zip`：

| 规则 | 标签 |
|---|---|
| `/setup\|installer/i` 且 `.exe` | 安装版 |
| `/portable/i` 且 `.zip` | 便携版 |
| `/sha256sums/i` | 校验和 |

**识别不出来的资产不给下载按钮**，只在下面写一行「另有 N 个文件未自动识别，
请在 Release 页面查看」。宁可只留「查看 Release」，也不猜一个可能错的下载文件。

## 八、外链安全

Release / 下载链接必须 **`https:` + GitHub 官方 host**：

```
github.com
api.github.com
githubusercontent.com        （含 objects. / raw. 等 *.githubusercontent.com）
```

`http:` / `file:` / `javascript:` / `data:` / `ftp:` 与任意第三方 host 一律拒绝，
**连响应里都不会出现**（后端先过滤）。

判定在**三个位置**各做一遍，而且**语义完全相同**：

| 位置 | 作用 |
|---|---|
| `server/update-check.js` | 过滤 API 响应，不让站外 URL 进 DOM |
| `public/update.js`（渲染时） | Release Notes 里的链接按 host 收口：白名单外的**退化成纯文本**，白名单内的也不渲染成真 `<a>` |
| `electron/net-probe.cjs` | 主进程在 `shell.openExternal` 之前再拦一次 |

三处都做，因为它们是**三个不同的边界**：后端保护的是「不进 DOM」，
前端保护的是「网页版没有主进程时的最后一道」+「真 `<a>` 的所有触发方式」，
主进程保护的是「即便页面被注入脚本，也打不开站外地址」。

三份实现必须一致，且**两两对拍**（`tests/update-check.cjs` 对后端 ↔ 主进程，
`tests/smoke.cjs` 对前端 ↔ 主进程，传递出三份一致）。
为什么不共享一份：浏览器只能加载 `public/` 下的模块，另外两份分别在
`server/` 与 `electron/` 里、且后者是 CJS —— 跨这三种运行时共享一个模块的代价
比这十行大。

> ⚠️ 这份名单与通用导航用的 `isSafeExternal`（只卡 scheme）**是两回事**，
> 不要合并：收窄通用导航会改变既有行为（对话里的链接会打不开）。

### 谁来决定「能不能打开」

**桌面版是主进程；网页版是前端自己。** 两种形态下都是同一套白名单。

```js
// public/update.js
isSafeReleaseUrl(url)      // ① 先过白名单（两种形态都执行）
  ├─ 有 piGuiDesktop  → bridge.openExternal(url)   // 经 preload 的 contextBridge
  │                     // → ipcMain.handle('pi-gui:open-external')
  │                     // → isSafeReleaseUrl(url) 通过才 shell.openExternal
  └─ 没有（npm start） → 新标签页
```

页面里没有 `shell`、没有 `ipcRenderer`、也不用 `window.open` ——
`tests/electron-guard.cjs` 有几条结构性断言盯着这件事。

**网页版不是「浏览器自己是边界」。** 它没有主进程可转发，所以它**自己**就是
最后一道边界，执行的是同一套 `https + GitHub 官方 host` 白名单 ——
安全语义不因为少了一层而变松。`tests/smoke.cjs` 有专门一组断言在**没有**
`piGuiDesktop` 的条件下验证：站外 host 被拒且**没有真的去打开**、
`javascript:` / `file:` / `data:` / `http:` 全拒、GitHub 官方链接正常放行。

### Release Notes 里的链接为什么不是 `<a>`

`md()` 会把任意 `http(s)` 链接渲染成 `<a href target="_blank">`，而真 `<a>` 的
导航**不止左键一种**：中键走 `auxclick`、右键菜单「在新标签页打开」根本不经 JS。
只在 `click` 上拦，其余路径会落到 Electron 的 `will-navigate`
（那里的判据是宽松的 `isSafeExternal`）或浏览器的默认行为上 —— 语义就漏了。

所以渲染完立刻做一次收口（`sanitizeNoteLinks`）：

- **白名单外** → 退化成纯文本 `文案（URL）`，用户看得见原文但点不动
  （与 `markdown.js` 处理危险 scheme 的做法一致）
- **白名单内** → 换成 `<span data-release-href>`，于是所有触发方式都得走
  `openExternal`

结果：Release Notes 里**一个真 `<a>` 都没有**，绕不过校验。

## 九、无网时会发生什么

**主功能完全不受影响。** 更新检查是纯附加功能：

- `server.js` 启动、Electron 启动、pi bridge、会话、Git、Planner、Diagnostics、
  附件、供应商 —— 一条链路都不依赖它
- API 和后备查询各有 8 秒超时，含读取响应正文，桌面主进程最多等待 18 秒
- DNS 失败 / timeout / 403 / rate-limit / 404 / 5xx / 非 JSON / 缺 `tag_name` /
  没有 Release / assets 为空 —— 每一种都被收成一个结构化结果，
  在模块内部处理掉，**绝不向上抛**
- 手动检查明确说「暂时无法检查更新」，并提示「其它功能不受影响」
- 自动检查完全静默
- 网络恢复后点「重试」即可，不需要重启

## 十、隐私

**更新检查只读取公开的 GitHub Release 元数据，不上传 Pi GUI 使用数据。**

后端为 GitHub API 设置以下请求头，后备 HEAD 只显式设置 User-Agent。

```
User-Agent: pi-gui/<当前版本>
Accept: application/vnd.github+json
```

没有、也不会有：

- `Authorization` / GitHub token（**不需要认证**，读的是公开仓库）
- Cookie、`X-Pi-Gui-Token` 或任何本地凭据
- cwd、项目名、会话、prompt、模型、供应商
- Agent 信息、Diagnostics 内容
- 用户名、安装 ID、设备 ID
- 任何 telemetry

`tests/update-check.cjs` 用一组哨兵值（假 cwd、假令牌、假 session id、假模型名…）
扫整个请求对象，其中任何一项出现就红。

## 十一、P5 检测层的历史范围（下载安装现由独立桌面层提供）

**P5 这一轮只做发现，不做自动下载、静默升级、自动覆盖 exe、自动重启安装、
delta update、自定义更新服务器、telemetry、强制更新。** 网页版至今仍保持
这个范围：下载按钮只是把用户带到 GitHub 官方 asset URL，由系统浏览器下载。

后来新增的 Windows 桌面层在**不改变检测层职责**的前提下，增加了受信任的
下载、校验、维护锁、安装助手和回滚；默认仍是手动，只有用户显式选择自动、
且运行在确认的 Windows NSIS 安装版时才启用后台下载与安全退出时安装。
安全边界与状态机见 [Windows 应用内更新](windows-in-app-update.md)。

理由按重要性排：

1. **安全边界最简单。** 「下载」按钮只是把用户带到 GitHub 官方 asset URL，
   由系统浏览器下载。后端不代下载、Electron 不写 Downloads 目录、
   不自动运行安装程序 —— 于是这条链路上**没有任何一处**是「程序按外部数据
   决定要执行什么」。一旦做自动安装，就必须回答签名校验、回滚、部分写入、
   升级到一半断电、安装包被替换……每一个都是真正的高危面。
2. **用户自己的决定。** 这是本地开发工具，用户可能正开着会话、正在跑计划。
   「重启完成升级」在什么时候发生，该由用户挑时间。
3. **本轮的价值在「发现」，不在「安装」。** 知道有新版本、能读到发布说明、
   一键打开下载页，已经覆盖了绝大多数需求；自动安装的边际收益远小于它引入的
   复杂度与风险。
4. **它不需要联网之外的任何新能力**，所以以后想加也有清晰的位置：
   下载与安装会是独立的一层，不会把现在的「发现」逻辑改乱。

## 十二、测试

```bash
npm run test:update          # 版本检查
npm run test:app-update      # 桌面更新：偏好、调度、下载/取消、退出安装、回滚
npm run test:info            # 信息页（含更新偏好与状态展示）
```

桌面更新组当前为 **109 项**（`app-update-policy` 10、`manager` 24、`quit` 13、
原有更新器 16、维护 2、活动 6、后端 1、桌面偏好 4、桌面回归 6、UI 20、回滚 7）。
真实 Electron 更新界面 **23/23**，信息页 **47/47**；隔离开的 Windows 安装专项
**13/13**，两种部分写入故障回滚各 **13/13**。具体命令、环境与未运行项见
[应用更新偏好验收](in-app-update-preferences-acceptance.md)。

覆盖：SemVer 边界（含非法版本与 prerelease 优先级）、13 种 GitHub 响应形态、
缓存与 TTL、并发 single-flight、请求隐私、路由与鉴权、外链白名单
（含与主进程实现的一致性对拍）；新增覆盖偏好原子持久化与损坏降级、
15 秒/6 小时调度、自动下载单飞、取消与暂停、忽略/取消忽略、退出自动安装闸门、
预检后重新校验、安装开始后的资格撤销（切回手动/忽略/暂停）、窗口关闭与系统
关机闸门、维护恢复和本地包复验。

**默认测试绝不访问真实 GitHub** —— 所有请求都走注入的假 fetch，
而且有一条断言盯着「假 fetch 真的被用上了」。

前端部分在 `tests/smoke.cjs` 的「版本检查与更新体验」一节（61 项）：
状态机五种取值、连点、关闭再开、恶意 Release Notes（含「一个真 `<a>` 都没有」）、
**网页版 fallback 的白名单**（站外 host 被拒且没有真的去打开）、
前端白名单与主进程实现的对拍、自动检查的静默与轻提示。
主进程外链判定在 `tests/electron-guard.cjs`。

# 第二部分：Pi 运行时更新（`/api/pi-update`）

**这一部分管的是「本机装着的那个 pi」** —— Pi GUI 驱动的外部 runtime ——
不是 Pi GUI 自己。上面那部分的 GitHub Release、`/api/update`、`public/update.js`
与它**不共用任何状态、任何缓存、任何一条文案**：它的模块是
`server/pi-update.js` + `public/pi-update.js`，端点是 `/api/pi-update`。

**为什么原则恰好相反。** 上游 pi 是外部程序，升级它会改变 RPC / MCP / Extension
契约（P23 那套 probe 矩阵的前提）。所以这里：**检查可以自动，安装必须由人点** ——
`自动检查 yes / 自动安装 never`。

## 十三、检查（`GET /api/pi-update`）

```
GET /api/pi-update              远端版本可复用 30 分钟，每次重新核对本机版本
GET /api/pi-update?force=1      绕过缓存（用户点「检查 Pi 更新」时用）
```

固定的一个公开接口：

```
GET https://pi.dev/api/latest-version
```

- **超时 8 秒**，**TTL 30 分钟**，**single-flight**（并发调用只打一次公网），
  **只缓存成功结果**（失败不写缓存，点「重试」立刻可以重来）。
- 每次检查都重新核对本机安装。优先复用同一次入口验证读到的 `package.json`，
  需要 `--version` 时按安装身份合并并发异步探测，限时 8 秒、输出上限 16 KiB。
  安装变化时撤销旧结果。信息页诊断与检查共享探测，读取失败显示未知。
- 请求里**只有** `User-Agent: pi-gui/<GUI 版本>` 与 `Accept: application/json`；
  `redirect: 'error'`（`packageName` 这类判据不能被一次跳转绕过去）。
  没有 cookie / token / cwd / 项目名 / 会话 / 模型 / provider。
- 响应只取白名单字段。其中 **`packageName` 必须严格等于
  `@earendil-works/pi-coding-agent`**，否则整条判失败（`foreign-package`）——
  版本接口换个包名就等于「这批信息不是给这份 pi 的」，绝不能据此去执行更新。
- **永不抛**：失败一律收成结构化结果，HTTP 层仍然回 200（业务失败不用 5xx）。
  `errorCode` 是内部类型：`offline` / `no-fetch` / `timeout` / `network` /
  `http-error` / `invalid-response` / `foreign-package`。
- `reason` 说明「为什么现在不能更新」，给人看的一句话由前端按码选文案：
  `latest`（已是最新）、`version-unknown`（读不到本机版本号）、
  `no-proven-entry`（证明不到官方安装入口）。**「读不到」不等于「不支持」**。
- `canUpdate` 只有同时满足「真的有新版」**且**「官方入口证明得出来」才为 true。

### 相位（只有这几个字符串）

```
idle → checking → available → updating → verifying → restarting → latest
                     └──────────── failed ────────────┘
```

前端**只认这几个值**，不自己拼 `loading && hasUpdate && !error` 那种状态 ——
拼装的取值空间里必然长出「按钮说可以更新、其实正在更新」这类自相矛盾的界面。

### ⚠️ 「检查缓存」不兼任「更新运行状态」（GET 的读数语义）

这一点值得单独说，因为它出过一个真实缺陷：更新**运行期间**的 `GET /api/pi-update`
如果命中了更新前那次检查的 TTL 缓存，就会回一个 `phase:'available'` /
`running:false` —— 前端据此认为「更新已经结束」，**停掉轮询**、并把按钮重新
点亮成「更新到 1.0.0」，而后台其实还在替换文件。更新失败时更糟：失败结果会被
下一次检查直接覆盖成 available。

所以现在内部是**两份状态，互不兼任**：

| | 内容 | 谁写 | 谁读 |
|---|---|---|---|
| 检查状态 | 公网版本及 TTL，另存最近一次本机比较和确认 ID | `readStatus()` | 空闲检查和用户显式刷新 |
| 更新执行状态 | 相位（`updating`/`verifying`/`restarting`）+ 终态（`latest`/`failed`）+ `installedVersion` / `errorCode` / 脱敏 `error` | `POST` 起的那次执行 | 只要存在，`GET` 一律回它 |

规则：

1. **更新中**：不返回旧缓存、**不访问 pi.dev**，回真实相位 + `running:true`
   + `canUpdate:false`，版本沿用本次 update 的 context → 轮询能一直跟到结束。
2. **成功后**：`phase:'latest'`、`running:false`、`installedVersion` 与实际版本、
   `currentVersion` 等于新版本、`updateAvailable:false`。
3. **失败后**：`phase:'failed'`、`running:false`、`errorCode` + 脱敏 `error`
   （有证据时带上 current/latest）。**轮询里的普通 GET 不会**用一次新的公网检查
   把它覆盖掉。即使 updater 在超时或非零退出前已经原位写入目标版本，后端也会
   复核同一包目录下的新身份和实际版本，保留原失败码。信息页显示「Pi 更新没有成功」。
4. 同一安装保留终态，显式刷新（`?force=1`）可重新检查。安装身份变化时清除旧终态、诊断结果和确认 ID，继续使用有效的公网版本缓存。
5. **「一个字节都没改」的失败也是失败**：暂停失败（`pause-timeout` /
   `pause-failed` / `already-in-maintenance` → `update-running`）同样必须落
   `phase:'failed'` + `errorCode` + 脱敏 error，`updateAvailable:false`，
   版本上下文（当前 0.99.2 → 目标 1.0.0）保留。
   ⚠️ 这条是**假成功**的入口：`execute()` 里曾经在暂停失败时**提前 return**，
   绕过了终态写入，留下 `updateState != null && updateInflight == null &&
   result == null` —— 读不出失败就报 `latest`，于是「updater 一次都没跑，
   界面却说已是最新版本」。现在 `execute()` 只有**一个出口** `finishUpdate()`，
   所有分支只给 `result` 赋值；并且 `updateStatusPayload()` 对「终态没有 result」
   这个自相矛盾状态 **fail closed**（报 `state-inconsistent` 失败），
   而不是当成成功。
   这类失败**不 resume**（`pause-timeout` 自己回滚了维护态、
   `already-in-maintenance` 是别人的维护态）、**不 invalidateCaches**。

前端侧还有一条对应的坑：`pollOnce` **只认 `ok === true`** 是不够的 ——
失败终态按契约就是 `ok:false`，丢掉它就会继续轮询、下一轮拿到默认值又变回
available。所以 `ok:false` 且 `running === false` 时同样要吸收并停轮询。

### 自动检查

启动后**延迟 12 秒只检查一次**（比 Pi GUI 自己的 8 秒再晚一点：pi 的版本探测要走一次
pi 包的读盘）。它**不阻塞启动、不轮询、绝不安装**，吃 TTL 缓存；自动那一次失败
**完全静默**（连状态都不留），同一个 `latestVersion` 在整个应用生命周期里**只轻提示一次**
（`Pi <版本> 可用 —— 在「设置 → 信息」里可以更新`），并点亮「信息」入口上的小点。

### 离线

`PI_OFFLINE=1`（或 `PI_GUI_OFFLINE=1`）时**完全不发请求**，直接回
`{ok:false, code:'offline'}`。这个变量是本轮为「公网检查」新加的 ——
仓库里以前没有离线开关，旧的 GUI 版本检查只是「失败了也不抛」。

## 十四、执行更新（`POST /api/pi-update`）

```json
{
  "action": "update",
  "confirm": true,
  "expectedCurrentVersion": "0.99.2",
  "expectedLatestVersion": "1.0.0",
  "confirmationId": "<GET 返回的确认 ID>",
  "__expectedCwd": "C:\\项目"
}
```

点击更新按钮后，页面先用普通 GET 复核当前安装，仍有可用更新才弹出确认框。
确认期间安装或目标发生变化时，页面收回过期的更新按钮并显示复核结果。

**`confirm: true` 是硬要求**，缺了就是 `confirm-required`，一个字都不执行。
`__expectedCwd` 是既有的工作区过期守卫（切换项目会让 pi 以新 cwd 重启，
在那次重启里替换 runtime 文件正是要避免的）：对不上是 `workspace-stale`。

`confirmationId` 绑定本机入口、当前版本和目标版本。同版本切换安装也需要重新确认。
**renderer 不能传执行参数。** 只认上面这六个字段。`command` / `args` /
`packageName` / `version` / `url` / `env` **一律忽略** ——
所以这个端点不可能是「任意命令执行器」。

**目标版本不采信前端口述。** 服务端重新确认一次最新版本，并把前端带上来的
`expectedCurrentVersion` / `expectedLatestVersion` 各自再校一遍：对不上就是 `stale-current` /
`stale-target`（不更新，请刷新再来）。

**闸门在后端，前端的 disabled 按钮不算数。** 服务端自己再查一遍，命中任何一条都拒绝：

| 闸门 | code | 判据来自 |
|---|---|---|
| 主会话在干活（见下） | `busy-turn` | `server/pi-activity.js`（真实事件语义） |
| 在飞的 Pi CLI 动作（例如 MCP 登录） | `busy-cli` | CLI 动作计数 |
| 跑着的 Planner 任务 / 独立验证 | `busy-plan` | planner 的 `projectSwitchBlockReason()`（规则只有一份） |
| 另一条更新正在跑 | `update-running` | 模块自己的单飞锁 |
| 工作区正在切 | `workspace-stale` | `__expectedCwd` |
| 判不出忙不忙 | `busy-unknown` | 上面那条查询抛错 → **fail closed** |

#### 「主会话在干活」按 Pi 1.0.0 的真实语义判定

规则集中在 `server/pi-activity.js`（纯函数式，可单测；`server.js` 只转发事件）。
官方 `core/agent-session.ts` 的定义是：

- `agent_start` —— **一次 low-level run** 开始
- `agent_end` —— 只结束这一次 run，**之后还可能继续**：automatic retry
  （`willRetry`）、overflow recovery、compaction retry、steering、follow-up
- `agent_settled` —— session 级的自动工作**彻底结束**（在所有重试与压缩之后才发）

所以：**active 从 `agent_start` 起，只在 `agent_settled` 落；`agent_end` 不清**。
早先的实现拿 `agent_end` 当结束 —— 那会在「失败自动重试」的间隙里把闸门打开，
而那正是最不该替换 runtime 的时刻。

还处理了一个竞态：用户刚点发送、Pi 还没来得及发 `agent_start` 时点更新。
只看 `agent_start` 会误判成空闲，所以**命令被 bridge 接受**（RPC `prompt` 已写出）
就置 pending；`prompt` 应答 `disposition === 'handled'`（明确不会有 run）才撤回，
`'queued'` / `'started'` 继续等 `agent_settled`。都是确定性信号，**没有一处靠固定延迟**。

不允许 busy 永久挂住：`bridge_status` 的 starting / restarting / exited / error /
no-project / maintenance 六种状态，以及 `new_session`（换时间线），都会清账。

**只跑官方 self-update，而且只跑证明过的那一份 pi。** 唯一会被执行的命令是：

```
<当前 launch identity 的官方入口> update --self
```

入口由 `piLaunch.cliEntry()` 从同一份验证记录派生。暂停 bridge 后再次核对安装和版本，
启动前比对确认过的入口身份与真实路径。更新后允许同一包目录内的 npm 原位替换。
GUI 使用临时工作目录和独立 Pi 配置运行官方更新器，跳过自定义更新命令及 `npmCommand`。
已验证的 Windows npm 安装只在子进程中设置对应的 `NPM_CONFIG_PREFIX`，保留代理设置。
证明不了入口时返回 `unsupported`。
「当前这份 Pi 无法通过官方 self-update 更新」—— **绝不退回 PATH 上的另一份 `pi`**
（P20.5「两份 identity」的老坑），不 `npm install -g`、不 pnpm / bun / curl、
不下载执行安装包、不更新 Extension / Node / `models.json`。

**异步执行。** 确认与闸门都过了之后立刻回 **202 accepted + `phase: 'updating'`**，
前端按 2 秒一次轮询相位（上限 150 次 ≈ 5 分钟，与后端 `updateTimeoutMs` 同量级）。
非 GET / POST 是 **405**；请求体不是合法 JSON 是 **400 `bad-body`**。

更新这条路上的失败码分两层，**两层都不是「已更新」**：

- **闸门层**（还没有暂停 bridge，一个字节都没改）：`confirm-required` / `bad-action` /
  `update-running` / `workspace-stale` / `offline` / `stale-current` / `stale-target` /
  `no-update` / `check-failed` / `busy-*`（`busy-turn`、`busy-cli`、`busy-plan`、
  `busy-unknown`）/ `unsupported` / `identity-changed` / `version-unknown`。
- **执行层**（bridge 已经被暂停）：`pause-failed`（**没停成，所以不 resume** ——
  那不是我们停的 bridge，掀掉别人的维护态只会更糟）/ `update-timeout` /
  `update-spawn-failed` / `update-failed` / `verify-failed`（这几个都在 `finally` 里
  恢复 bridge）。

失败时界面说的是「Pi 更新没有成功」并给出原因，**不会把状态清成「已是最新」**
（那正是「失败与无更新必须说成两句话」这条既有原则）。

## 十五、维护暂停（bridge maintenance）

更新期间 pi 子进程必须先停下来（正在被替换的文件不能同时是「正在跑的那个程序」），
所以 `server/rpc-bridge.js` 提供了两个动作：

```
rpc.pauseForMaintenance(reason)     // 停掉当前 child，等它真的退出
rpc.resumeFromMaintenance()         // 恢复正常启动 —— 只启动一次
```

暂停期间的语义（这几条是更新流程的地基，改动前先读 `rpc-bridge.js` 的文件头）：

- `send()` 抛、`request()` 回 `null`（挂起请求立刻安全 settle，没人干等到超时）
- `restart()` 是 no-op；child 退出**不触发自动重启**
- **`crashStreak` / backoff 一个都不动** —— 维护不是崩溃
- 广播 `bridge_status {state:'maintenance', phase:'pausing'|'stopped', reason}`
- 已经在维护中再调一次 → `{ok:false, code:'already-in-maintenance'}`（不嵌套）
- `getState().maintenance` 暴露 `{reason, at}`，所以**刷新页面之后仍能渲染维护态**

### ⚠️ 暂停的契约是「确认它真的退出」，超时算失败

`pauseForMaintenance()` **只有在确认旧 child（整棵进程树）已经退出之后**才回
`{ok:true}`。这里的判据只能是**进程真的没了**，不能是「等够时间了就当它死了」——
文件替换的前提是「那个程序不再运行」，用超时替代这个前提等于在旧进程还活着时
替换它的运行时。

- 检查进程退出用 `exit` **与** `close`（spawn 失败只有 `close`）。
- 杀的是**整棵进程树**：Windows 上经 npm `.cmd` 启动时 `child.kill()` 只收得掉
  外层包装，所以复用 `agents/cli.js` 里验证过的 `killTree`（`taskkill /T /F`）。
  该原语是**注入**的 —— `rpc-bridge` 自己只依赖 node 内建与 `pi-launch`
  （有架构守卫测试钉着），生产由组合根 `server.js` 注入，测试传替身。
- 到 `pauseTimeoutMs`（默认 10 秒）进程仍在 → **`{ok:false, code:'pause-timeout'}`**，
  并**回滚维护态**：撤销 `maintenance`、如实广播一个 `ready`（它确实还在跑），
  bridge 继续可用、**不产生第二个 child**、`crashStreak` 不受影响。
- updater 收到 `pause-timeout` **一次都不跑**（`runArgs.length === 0`）、不 resume、
  不碰缓存 —— 于是绝不会出现「旧进程还在、新版本已经换上去」。
- 这个超时定时器**故意不 `unref`**：它承担的是「给出确定结论」，unref 之后事件循环
  一空进程就退出、pause 永远不 resolve，调用方会以为还在等。
- 顺带一条防线：暂停会先把 child 的 `stdin` `end()` 掉，所以「还能不能写」不能
  只看 `!pi`，要看 stdin 是否可写 —— 否则维护超时后再 `send()` 会在已结束的流上
  写，Node 会抛出无人接管的 stream error，**整个后端一起崩**。

它**刻意不复用** `runtime.shuttingDown`：那个的意思是「Pi GUI 要退出了」，
两种状态的原因、持续时间和恢复路径都不一样，混用会让界面说出错误的原因。

**已经暂停之后的任何失败路径都会 `resumeFromMaintenance()`**（`finally` 里做）：
更新失败、超时、updater 起不来、复验不通过 —— 一律恢复，GUI 不会永久停在维护态；
旧的那份 pi 还能起来就继续能用。`resume` 自己抛错也不会盖掉真正的失败原因。

## 十六、成功判定：退出码 0 ≠ 更新完成

官方 updater 正常结束**不构成成功证据**。顺序是固定的：

1. 清掉**所有与 pi 包 identity 绑定的缓存**（顺序即语义：`piLaunch` → `piVersion` →
   `piBuiltins` → `probes` → `mcpNative` → `piCompat`）—— 不清就会拿着旧 pi 的结论
   继续显示；
2. 用**同一个 launch identity** `force: true` 重新读一次版本；
3. 读到的版本**等于**目标版本才报「Pi 已更新至 x」；否则 `verify-failed`
   （`installedVersion` 如实带出来，不写成功）。

这样「UI 说更新成功、实际还是旧版本」在结构上不成立。

## 十七、诊断里的它

诊断快照里的 `piUpdate` 块与 `bridge.maintenance` 都是**只读投影**，
**一个网络请求都不发**（只看缓存与最近一次结果）。字段与含义见
[diagnostics.md](diagnostics.md)。

## 十八、测试

```bash
npm run test:pi-update        # 126 项（已纳入 npm test）
```

覆盖：检查的 TTL / single-flight / `force` / 超时 / 网络失败 / 离线 / 响应形状 /
包名不符 / 请求隐私；更新动作的确认、过期、no-op、**固定参数
`['update','--self']`**、任意参数被忽略、闸门与并发；**更新中/终态的 GET 语义**
（不回旧缓存、不打公网、失败不被覆盖、只有 `force` 才覆盖）；**暂停超时
（`pause-timeout` → updater 一次都不跑）**；**活动生命周期**（`agent_end` 之后仍忙、
只有 `agent_settled` 放行、`handled`/`queued`/`started` 三种 disposition、
六种 bridge 终止态收口）；维护态不自动重启、只 resume 一次、
`crashStreak` 不动；identity 的解析次数有界、**执行用的是闸门解析出的那个入口对象**、
没有 PATH fallback；缓存失效与版本复验；静态边界扫描（这个模块里不可能出现第二种
安装方式）；HTTP 层的 405 / bad-body / 202 / 离线。前端侧另有一条**真实轮询**用例
（`updating → verifying → restarting → latest`，忙态全程禁用按钮、终态停止轮询）。
细节见 [testing.md](testing.md)。

**默认测试绝不访问 `pi.dev`，也绝不跑真 pi 的 updater** —— 检查用的 `fetch` 与
执行用的 runner 全部是注入的替身，请求没走到替身上 A 段直接就红。

## 相关文档

- [architecture.md](architecture.md) — 模块地图
- [security.md](security.md) — 安全边界（含外链、渲染进程权限与「Pi 运行时更新边界」）
- [diagnostics.md](diagnostics.md) — 信息页的版本 / 更新区块与 `piUpdate` 快照（「日志与诊断」只显示排查详情，不另建更新容器）
- [testing.md](testing.md) — 测试分层（`test:update` 与 `test:pi-update`）
- [upgrade-playbook.md](upgrade-playbook.md) — 升级 pi 的完整流程（内置更新器只是它的便利层）
- [pi-compatibility.md](pi-compatibility.md) — 更新之后「这个版本我们核过没有」
- [releasing.md](releasing.md) — 发版流程（发完版更新检查就能看到）
