# Provider Auth 收尾代表证据

日期：2026-11-29。此目录只保留已实际查看的代表 PNG 与精简测量，不复制整套 TEMP 输出、真实凭据或授权 payload。整体状态及首次失败见 [认证重构验收材料](../../provider-auth-rebuild-acceptance.md#48-2026-11-29-收尾增量当前结果不覆盖历史)。

## Chromium 运行与源码边界

入口为生产前端、真实 CSS、controller/router/worker；SDK 与无关 boot/RPC 使用离线 TEMP double。浏览器/剪贴板调用被截获，未打开第三方授权或写系统剪贴板。英文来自现有公开 translator/builder 的排版 fixture，不声称产品已有全局语言切换。

[机器摘要](chromium-summary.json)记录 Chrome 158.0.8127.88、Node v24.22.1、Windows、DPR 1，以及八组 viewport/主题/语言/字体、计数和源码桥接：

- 主矩阵 `--run` 达到宿主 20 分钟后台时限停止，已完整 checkpoint 六组 **2,322 checks / 192 PNG**；该命令不记为成功。
- 使用已有 `--collect-layout --from-case narrow-dark-en-large` 续跑两组 **774/774 checks / 64 PNG、exit 0**。两份结果的 HEAD 与 source digest 完全相同；累计八组 **3,096/3,096 checks / 256 PNG**，自动布局 finding 为 0，不是一次完整严格命令成功。
- 作者逐图仍发现 150% 英文 copy-link 焦点框被正文 scrollport 裁切 **2px**。仅将 `.pm-oauth-body` 留白与等量负 margin 从 2px 改为既有 4px Token，不改共享按钮 focus、尺寸或颜色。
- 主矩阵到最终源码仅 `oauth-login.css` 与 Chromium driver 两文件变化。最终源码的八组 focus 专项 **224/224 checks / 8 PNG、exit 0、sourceStable=true**；每组 5 个适用 outline 样本均完整，八组 modal 的 x/y/width/height 与主矩阵差值均为 **0px**。此为专项增量，不声称最终 digest 重跑了全部协议矩阵。

## Chromium 主矩阵代表图

下列 **28 张**原始 PNG 均已逐张实际查看并归档，共 **1,671,145 bytes**。宽屏为 1320×820，窄窗为 700×600。没有把全部 256 张捕获都称为人工已看；明确标注的 before 图保留缺陷证据，不算修后通过。

| 组 | 实际查看的代表图 |
|---|---|
| 宽屏深色中文，100% | [选择服务](wide-dark-zh-chooser.png) · [浏览器打开未确认](wide-dark-zh-browser.png) · [账户与动作](wide-dark-zh-account-scrolled.png) · [API Key 配置](wide-dark-zh-api-key.png) |
| 宽屏浅色中文，100% | [选择服务](wide-light-zh-chooser.png) · [浏览器打开未确认](wide-light-zh-browser.png) · [账户与动作](wide-light-zh-account-scrolled.png) · [API Key 配置](wide-light-zh-api-key.png) |
| 窄窗深色中文，100% | [选择服务](narrow-dark-zh-chooser.png) · [浏览器打开未确认](narrow-dark-zh-browser.png) · [40 模型列表滚到底](narrow-dark-zh-account-model-list-scrolled.png) · [API Key 配置](narrow-dark-zh-api-key.png) |
| 窄窗浅色中文，100% | [选择服务](narrow-light-zh-chooser.png) · [浏览器打开未确认](narrow-light-zh-browser.png) · [unknown 状态及账户动作](narrow-light-zh-account-unknown-scrolled.png) · [API Key 配置](narrow-light-zh-api-key.png) |
| 窄窗英文，100% | [深色退出失败及重试动作](narrow-dark-en-account-logout-failed-scrolled.png) · [浅色危险确认](narrow-light-en-logout-confirm.png) |
| 窄窗深色英文，150% | [焦点裁切修复前](narrow-dark-en-large-browser-focus-before.png) · [模型列表及动作可达](narrow-dark-en-large-account-model-list-scrolled.png) · [退出失败及重试](narrow-dark-en-large-account-logout-failed-scrolled.png) · [API Key 配置](narrow-dark-en-large-api-key.png) · [危险确认](narrow-dark-en-large-logout-confirm.png) |
| 窄窗浅色英文，150% | [选择服务](narrow-light-en-large-chooser.png) · [设备码阶段](narrow-light-en-large-device.png) · [unknown 及账户动作](narrow-light-en-large-account-unknown-scrolled.png) · [退出后事实](narrow-light-en-large-account-signed-out.png) · [API Key 配置](narrow-light-en-large-api-key.png) |

观察：弹层有界，账户 footer 不被正文滚动带走；长标题自然换行，unknown/失败没有变成成功；模型最后标签和账户操作可通过各自内部滚动到达，不要求滚动前后全部正文同时可见。150% unknown 正文滚动 0→112px，退出失败 113→198px 后状态和工具可达；header/footer 仍可见。40 模型长标签只验证排版，不证明远端模型可用。chooser 与 API Key 配置仍使用自己的内部滚动。API Key 图只显示环境变量引用，普通 renderer 没有秘密输入框。

## 最终焦点修复后

八张均已实际查看并按原始字节归档，共 **472,662 bytes**；SHA-256 在机器摘要中。以下是最终 CSS 的证据，不与上表修复前截图混淆。

| 组 | 最终键盘焦点 |
|---|---|
| 宽屏中文，100% | [深色](wide-dark-zh-browser-focus-after.png) · [浅色](wide-light-zh-browser-focus-after.png) |
| 窄窗中文，100% | [深色](narrow-dark-zh-browser-focus-after.png) · [浅色](narrow-light-zh-browser-focus-after.png) |
| 窄窗英文，100% | [深色](narrow-dark-en-browser-focus-after.png) · [浅色](narrow-light-en-browser-focus-after.png) |
| 窄窗英文，150% | [深色](narrow-dark-en-large-browser-focus-after.png) · [浅色](narrow-light-en-large-browser-focus-after.png) |

观察：150% 英文下 copy-link 换到独立行，左侧焦点框完整；所有组的 Tab/Shift+Tab 焦点在 modal 内，取消动作可见。scrollport 留白没有改变弹层外部几何。专项执行了真实键盘输入和 Escape 取消，没有落盘登录凭据或外部网络。

## 公共按钮

命令：`node tests/design-system-buttons.cjs`。Node CSS 合同 **6/6**；真实 Electron **40/40**。该既有测试宿主使用 `--no-sandbox`，不是正常生产沙箱证明；所有页面/数据为离线 fixture。截图按原始像素保存，实际 CSS 视口与 DPR 见 JSON，不把图片像素宽度当 CSS 宽度。

| 代表图 | 实际观察 |
|---|---|
| [深色 Danger 默认](danger-dark-default.png) | 使用共享淡红底、危险文字色，与 Secondary/Ghost/Primary 区分；没有新增 provider 私有按钮规则。 |
| [浅色 Danger 按下](danger-light-pressed.png) | 按下叠层和文字完整，其他按钮的公共几何不变。 |

[机器可读摘要](button-summary.json)记录各状态的计算色、合成背景、4.5:1 门槛及比值：深色 default/hover/pressed 为 **6.432 / 5.853 / 5.246**，浅色为 **6.557 / 5.931 / 5.305**。

## 原生凭据输入窗

命令：临时设置 `TEMP/TMP=C:\Windows\Temp` 后运行同一 `node tests/provider-credential-desktop.cjs`。仅使用系统临时目录内的唯一 `os.tmpdir()` fixture；既有目录 ACL 只读检查，未修改真实用户权限。bridge **43 项**、真实 Electron **50/50**，包括本机落盘/清除、OAuth 替换/清除二次确认、外来 renderer/frame 拒绝、nonce/restart/concurrent open 等检查。[机器摘要](credential-summary.json)。默认 profile TEMP 的首次失败保留在验收材料，不被后续成功抹掉。

- [深色输入窗](sheet-dark.png)：固定本地协议页，初始输入为空，无旧凭据回显。
- [浅色窄窗](sheet-light-narrow.png)：文案换行、动作纵向排列；底部取消在内部滚动下方，此图不声称两个动作同时完整可见。
- [清除专用模式](sheet-clear-mode.png)：没有密码字段，有明确的清除影响与确认动作。

这些 PNG 已实际查看。正常沙箱在本机启动失败，既有测试回退 `--no-sandbox`；测试宿主还保留原有 desktop qualification 装配 double。因此 **50/50 不证明正常生产沙箱或完整桌面资格**。生产校验与严格凭据结构没有放宽；真实 Pi/OAuth 不在本次执行范围。

## 存储夹具与本地产物

- [存储回归摘要](storage-summary.json)：contract/store/HTTP 同一组从 **55 pass / 3 fail** 到 **58/58**。独立 **5/5** probe 证实系统 TEMP 的新 `agent` 目录继承了不受信任写权限；仅将这个新 fixture 目录改为单用户 DACL 后，原样生产资格检查通过。没有修改祖先/真实用户 ACL、生产资格或安全反例。
- [最终隔离 SEA 构建摘要](build-summary.json)：**exit 0、16,022ms、121,942,016 bytes**，SHA-256 `1f941fd29619d0b94d87dbba97ff163370f74ec4186c51077121f69dfc82c7e3`；与最终焦点专项相同 digest，894 个 `public/server/lib + package.json` 输入逐项重核，**0 mismatch**。产物未替换用户安装，未运行 `test:exe`、签名或正式安装；许可与 postject warning 原样保留。构建不是发布批准；现有安装不会自动更新。

## 当前 CI 与后续测试夹具

[精简 CI 摘要](ci-summary.json)：head `f1056344…` 的 run `46209346577` **failure**；core 的模型路由 fixture 只有旧的 SDK 方法形状，本地复现 **42/50** 后，补齐公开接口并新增四项安全回归，得到 **54/54**；相邻 credential SDK **22/22 tests**。原有检查没有减少，生产校验未改。faults 同 main 基线的 `html_store_unavailable` 仍未解决；gate 因两组失败正常拒绝。ui/security/native 和 build-check 成功不冲抵 canonical 失败。此次只测试/文档改动，视觉/构建输入不变，未重复运行 GUI/构建，不将旧结果追认为新 CI。

## 证据边界

共 **41 张永久代表 PNG**：主矩阵 28、最终焦点 8、公共按钮 2、凭据窗 3。真实 Electron 不等于真实 Pi 或第三方 OAuth；本轮未调用真实账户，也未验证远端有效性、模型可用性或真实推理。完整 canonical 由 PR #117 CI 提供，当前未通过，后续 fixture 提交仍待新 CI。最终焦点 CSS/driver 增量在独立收尾静态复审之后，仅有作者自查与上述专项实测，不伪称已获独立复审。
