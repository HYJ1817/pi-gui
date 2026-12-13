# Privacy Policy

**Pi GUI** runs locally. The project operates no account service or telemetry backend. This policy explains what the app stores and when it contacts outside services.

Last updated 2026-12-13.

---

## Summary

- **No telemetry. No analytics. No upload of crash reports. No advertising. No user accounts.**
- Pi GUI does not collect, store or transmit any usage data, and it does not have a
  backend that could receive it. Diagnostic logs and crash clues are written **locally**
  (see [Local diagnostic logs](#local-diagnostic-logs)), never uploaded automatically.
- The app checks versions at startup. Automatic titles are on by default for new sessions. Automatic update downloads and installation on safe exit require a separate opt-in on supported installations.
- Provider features can use credentials and send requests to configured services. Sections 3–6 explain the data involved and how new keys are saved.

## What Pi GUI itself sends

### 1. Update check for Pi GUI (automatic once per launch, and on demand)

Pi GUI asks GitHub for the latest public release metadata of this project:

- Endpoint: `https://api.github.com/repos/HYJ1817/pi-gui/releases/latest`
- When: once, about 8 seconds after launch, and whenever you press "Check for updates".
- Sent: only the HTTP headers GitHub's API requires (`User-Agent`, `Accept`). **No
  identifier, no machine information, no usage data.**
- Failure is silent and does not affect the application.

This request reveals your IP address to GitHub, as any web request does. GitHub's handling
of it is governed by GitHub's own privacy statement. The web interface provides links. On supported Windows installations you can choose automatic updates in Settings → App & Updates. This permits background downloads from approved GitHub release hosts and installation on a safe exit after maintenance and package checks. Manual mode disables that automation. Downloads expose your IP address to the download host.

### 2. Update check for the `pi` runtime (automatic once per launch, and on demand)

Pi GUI asks the pi project's public endpoint whether the `pi` installed on your machine
is current:

- Endpoint: `https://pi.dev/api/latest-version`
- When: once, about 12 seconds after launch, and on demand. **Check only — it never
  installs anything by itself.** Updating `pi` requires your explicit confirmation and is
  then performed by pi's own official updater.
- Sent: the same minimal headers as above. No identifier, no machine information.

### 3. Chat and session titles

Chat runs through your local Pi process. Your configuration determines which provider receives prompts, selected files and tool results. Manual or enabled automatic AI titles use the Pi SDK to send a limited excerpt of the first user message and a qualifying reply to the associated model. This may consume model usage. Automatic titles are enabled by default for new sessions. Disable them in General settings to stop automatic title requests.

### 4. Provider quota display — only for providers you configure

For a small set of supported providers, the "Usage / Quota" view can show your remaining
quota. To do this, Pi GUI asks `pi`'s own authentication SDK to **resolve the provider
credential in memory**, inside a separate worker process, and then calls that provider's
own quota endpoint directly:

- OpenRouter: `https://openrouter.ai/api/v1/key`
- DeepSeek: `https://api.deepseek.com/user/balance`

Pi GUI holds a usable credential only for the duration of this single request. What happens
to it:

- The credential is **resolved in memory only**, inside that worker. It is never written to
  disk, never displayed in the interface, and never logged — not in error messages, not in
  the diagnostic report, and not over the local stdout pipe.
- It is sent **only to the provider it belongs to**, over HTTPS. It is never sent to the
  pi-GUI project, and never to any other third party.
- A **one-way SHA-256 hash** of it is used as the local cache key, so that changing the
  credential invalidates the cached quota for that provider. The hash is a cache identity
  only: it is not transmitted anywhere, and it cannot be reversed back into the credential.
- Provider response text is scrubbed of the credential before it is displayed or cached.

### 5. Provider forms, model lists and tests

On a qualified desktop, the provider form accepts a new API key. You can reveal only the new input. While editing, the page and its scripts can access that value. An authenticated local staging request carries it to a private worker. The input and request can exist transiently in memory. Closing the form discards pending changes. Clearing fields does not guarantee memory erasure.

Fetching models or testing a connection requests a directory. A single-model test sends a limited inference request and may use paid quota. The backend checks the destination, credential source and purpose for each operation. A separate directory origin receives no inference key. Environment references are optional and subject to the supported endpoint and variable policy.

Saving can write the key through Pi's native credential store. Its local file can contain plaintext and relies on operating-system permissions. Storage eligibility is checked separately from staging. Permission repair needs explicit confirmation. Existing secrets are never returned to the form. Ordinary configuration drafts, logs, diagnostic reports and server events exclude new key values.

### 6. Sign-in (OAuth) — performed by `pi`, not by Pi GUI

Logging in to a provider (for example a ChatGPT subscription) is handled by `pi`'s own
public SDK: the browser callback, credential storage and token refresh are all done by
`pi`. Pi GUI only displays the resulting state.

## Things Pi GUI does **not** do

- It does not collect telemetry, analytics, or crash reports.
- It does not upload conversations, files, credentials or diagnostics to the Pi GUI project automatically.
- It does not require a Pi GUI account.
- Provider requests and local credential storage follow the controls described above.
- It does not modify your system configuration without warning.

## Extensions you install

Pi GUI can drive pi **Extensions** that you chose to install (for example a web-search
extension, the browser-harness extension, or a long-term memory extension). Those
extensions run inside `pi` and may make their own network requests, subject to their own
policies. Pi GUI displays the activity it can observe but does not control what an
extension sends. What is installed, and whether it runs, is your choice.

## Local diagnostic logs

Pi GUI keeps a small, local, structured diagnostic log so that an intermittent bug can
still be investigated after it happens. **These logs are never uploaded automatically**
and there is no server that receives them.

- Location: a private `logs` folder under the app's user-data directory
  (`%APPDATA%\Pi GUI\logs` for the installed app; `%APPDATA%\pi-gui\logs` when running
  from source). It is not written into your projects or Git repositories, and changing
  projects or sessions does not change it.
- Default: enabled in **standard** mode (INFO and above), retained for **7 days**, with a
  **20 MB** total cap and a **4 MB** per-file cap. Settings → 诊断 → 日志与故障报告 lets
  you disable it, switch to a temporary **verbose** mode (which returns to standard after
  24 hours), change retention/capacity, inspect logs, and clear them.
- What is recorded: stable event codes, timestamps, source, severity, correlation IDs,
  durations, and a small allow-listed set of technical metadata. Crash files are stored
  separately so the next launch can show evidence of an abnormal exit.
- What is **not** recorded: chat messages, model replies, tool inputs/outputs, file or
  image contents, configuration contents, environment variables, API keys, OAuth tokens,
  cookies, authorization headers, `PI_GUI_TOKEN`, project/home absolute paths, browser
  page contents, Git diffs, or raw command lines. The app deliberately does not capture
  raw console output or Pi stdout as a log source.
- Export: “导出故障报告” creates a ZIP **on your machine** with a fixed manifest
  (`README.txt`, `report.md`, `diagnostics.json`, `events.jsonl`, `errors.jsonl`). It
  includes the existing redacted diagnostics snapshot and a bounded time window of
  structured events. It is not uploaded, does not create a GitHub issue, does not attach
  screenshots, and does not include chat history or project files. You must choose to
  save/ share it yourself. The report form warns you to review any text you type.

See [docs/diagnostic-logging.md](docs/diagnostic-logging.md) for the full event/field
allow-list, export bounds, and security tests. Local logs contain no telemetry and are
not “crash reporting” to us; they remain on your computer unless you choose to share the
ZIP.

## What is stored on your machine

All state is local:

- `%APPDATA%\Pi GUI` — window layout, your project list, interface preferences, and the
  private local diagnostic logs described above. (When running from source instead of
  the installed build, this is `%APPDATA%\pi-gui`.)
- Pi configuration, sessions and credentials live in Pi's own directories. Pi GUI can edit configuration, use Pi's credential store and move a session to its local trash on an authorized deletion.

Uninstalling the application removes the
program files but leaves `%APPDATA%\Pi GUI` alone (see
[CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md#uninstallation)); delete that folder
manually to remove the remaining settings and logs.

## Network controls and optional services

The startup version checks are separate from the Windows automatic update preference. Manual updates and disabling AI titles control those optional actions. Requests can also follow user actions such as environment setup, browsing, installing extensions or testing a provider. Setup downloads selected components from the approved distribution services, including the npm registry for Pi. Browser pages and external services see the requests you send to them. The checks and these features require access to their respective endpoints.

## Third parties

| Service | Why | Governed by |
| --- | --- | --- |
| GitHub and its release hosts | Update metadata and packages | GitHub Privacy Statement |
| pi.dev | `pi` runtime version metadata | The pi project |
| Component distributors and npm | Confirmed environment setup and package installation | Each distributor’s policy |
| Your model provider(s) | Chat, session titles, quotas, directories and tests | That provider's policy |
| Providers you sign into via `pi` OAuth | Authentication | That provider's policy |

## Changes and contact

If this policy changes, the change will appear in this file in the repository's history.
Questions: <https://github.com/HYJ1817/pi-gui/issues>.

---

## 中文摘要

Pi GUI 在本地运行，无项目账号、遥测、广告或自动故障上报。启动会检查应用和 Pi 版本。合格的 Windows 安装版启用自动更新后，可从 GitHub 发布服务后台下载，在安全退出并通过维护与包校验后尝试安装。切回手动可关闭该行为。首次环境安装按确认范围访问组件分发服务和 npm，浏览网页、安装扩展也可能访问对应服务。接收方可看到请求来源 IP。

聊天按 Pi 配置向模型服务发送提示、选定文件和工具结果。手动或已启用的自动标题可通过 Pi SDK 发送首条用户消息与有效回复的有限摘录，可能消耗额度。自动标题默认开启，仅适用于开关开启后新建的会话，可在「常规」设置中关闭。查询配额时在私有 worker 解析凭据，使用本地摘要作为缓存标识。

合格桌面的供应商表单允许直接输入和显隐本次新 Key。同页脚本可接触新值，受认证的本机请求将其送入私有 worker 暂存。关闭表单丢弃未保存的暂存，清除输入不能保证内存清零。拉取模型和连接测试请求目录，单模型测试发出可能计费的推理请求。后端核对用途、目标和凭据来源，跨来源目录不携带推理 Key。允许的环境变量引用可选。

用户保存时独立复核存储资格，经 Pi 原生凭据库落盘。原生文件可能含明文，依赖系统权限保护，修复权限须另行确认。旧密钥不回填，新值不进入普通配置草稿、事件、日志和诊断。详见[安全边界](docs/security.md#p25-原生认证边界)。

Pi GUI 还会在本机写一份**结构化诊断日志**（默认开启，标准级别，保留 7 天、总上限
20 MB、单文件 4 MB），用来查偶发故障。它只记录稳定事件代码、时间、来源、关联标识、
耗时和白名单技术元信息；**不记录聊天正文、工具输入输出、文件内容、配置原文、环境变量、
凭据、Cookie、Authorization、`PI_GUI_TOKEN`、项目/HOME 绝对路径或浏览器页面内容**，
也**不会自动上传**。设置 → 诊断 → 日志与故障报告可以关闭、切换临时详细模式（24 小时后
自动回标准）、查看、清理，或在**本机**生成固定清单的故障报告 ZIP（不自动建 Issue、
不附截图、不含聊天历史与项目文件）；是否发送由你自己决定。完整边界见
[docs/diagnostic-logging.md](docs/diagnostic-logging.md)。

应用设置与诊断日志等位于 `%APPDATA%\Pi GUI`。Pi 配置、会话与凭据另存于 Pi 目录，授权软删除会移动会话至本机回收区。
卸载程序**只删程序文件、保留这份数据**。完整说明见 [PRIVACY.md](PRIVACY.md) 英文部分。
