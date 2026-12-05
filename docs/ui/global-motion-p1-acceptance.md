# 全局动效 P1 验收记录

## 收尾验收（2026-12-06）

`codex/global-motion-p1` 的行为验证绑定 `636ed70ee42c246ac6301f54bcb74d1a291af846`。本轮从 `6f687d64` 开始修复 R1–R3，完整测试由当前 PR 的 canonical CI 验证。独立源码复核已确认 Provider 刷新与阶段入场修正，合并仍待 CI 与独立视觉验收。

### 修复与回归

| 项 | 根因与处理 | 回归证据 |
| --- | --- | --- |
| R1 | 模型刷新原先替换整个搜索区。现在保留输入节点及其焦点、选区和组合输入，单独刷新结果。用 composition 事件和 `isComposing` 保护组合输入，阻止 Chromium 搜索框默认 Escape 清空。提交后的相同查询跳过重复刷新。 | Chromium CDP `Input.imeSetComposition` 与 `Input.insertText` 产生受信任的输入。对照包刷新时断开原节点，修复包在两次组词更新和异步刷新间保留原节点与光标。提交中文后可用方向键和 Enter 选模型。两次普通 Escape 分别清搜索和关闭回焦。 |
| R2 | 动画中的 `getBoundingClientRect()` 反映绘制尺寸。Popover 和用量浮层以 `offsetWidth`、`offsetHeight`、当前锚点和可用视口计算布局及 origin。同锚刷新复用动画宿主，不同锚点启动独立的进入帧。 | `test:motion` 模拟布局尺寸与视觉尺寸不一致。正式包在动画内采样模型 `420 → 417.18px`、用量 `340 → 337.58px` 的布局宽度与视觉宽度差异。刷新前后位置分别为 `(668, 312)`、`(752, 552)`，origin 与入口动画句柄保留，结束位置一致。 |
| R3 | 退出副本原先先创建再决定是否播放。现在先判断 `immediate`、减少动态效果、连接和 WAAPI 支持，再决定是否克隆与采样。正常退出仍使用 inert 副本，反向接管当前 transform 和透明度。 | `test:motion` 拦截克隆和样式读取，核对即时关闭、减少动态效果及无 WAAPI 的两类浮层。正式包额外核对即时关闭、减少动态效果均为 **0 次 cloneNode、0 次 getComputedStyle**。正常退出后副本和动画句柄回到零。 |

本轮产品文件为 `public/ui/popover.js`、`public/ui/usage-popover.js`、`public/ui/surface-motion.js`、`public/ui3-model-picker.js`。自动回归位于 `tests/global-motion.cjs`、`tests/global-motion-model.cjs`。`tests/electron-guard.cjs` 的 26b 精确识别 C3 清理退出副本中 WebView 的那条删除表达式，其他命中继续失败。原生节点仍由 Modal 回归验证清除。验收和共用规则更新于本文及 [UI 设计规范](design-system.md)。

### 本地验证

| 验证 | 结果 |
| --- | --- |
| `npm run test:motion` | **67/67**，通用 16/16、Modal 21/21、模型 30/30 |
| 模型、Composer、UI3 集成、Picker、Primitives | **65/65、34/34、23/23、3/3、10/10** |
| Usage、Runtime UI、Runtime Conversation、Thinking、Browser UI、Electron guard | **51/51、16/16、175/175、90/90、30/30、130/130** |
| `npm run build:app -- --rebuild`、`npm run test:app`、`npm run test:exe` | 离线重建成功，**27/27、57/57** |
| `git diff --check origin/main...HEAD` | 通过 |

四组 Chromium 158 矩阵以 DPR 1、默认字体 16px、离线 fixture 执行，另覆盖 40% 和 100% 透明度。`verified-dark-700`、`verified-light-1320`、`verified-light-700` 均为 **53/53**。深色宽窗录屏首测 **52/53**，开始帧记录了 Provider 动画，下一次采样时已结束。保留该次失败，`verified-dark-1320-control` 关闭录屏单独运行得到 **53/53**，观察到同一 Provider 动画的运行、反向接管和退出快照。四组均通过真实 Chromium 的组合输入检查，覆盖 Runtime A→B、120 模型列表、焦点归还、减少动态效果和清理。

### 原始 Electron 入口与连续录屏

Windows 11 26200、Intel i7-13620H、Electron 44.4.3 / Chromium 152。前后对照分别运行 `1a7aefd1` 和本轮修复的 `Pi GUI.exe`，使用原始 `resources/app/main.cjs`、正式 preload 和默认 sandbox 配置，以隔离的临时项目、Pi fixture、深色主题和 `1100 × 760` CSS 视口、DPR 约 1 执行相同操作。正式包入口与 preload 的文件哈希分别与源码一致，`public` **736/736** 文件一致，共 **44,640,195 bytes**。整包入口在 `dist-app/Pi GUI-win32-x64/Pi GUI.exe`。

原始入口对照为基线 **4/9**、修复 **9/9**。修复包追加实际布局、即时关闭及减少动态效果探针为 **14/14**。原生 Browser bridge 返回成功，右栏起点为 `708px`，模型浮层布局右缘为 `428px`。实测范围为生产窗口内的组件和右栏避让，原生 Browser 视图本身的逐帧合成由独立桌面验收补查。

| 范围 | 实际表现 |
| --- | --- |
| C1 | 动作菜单入场 **240ms**、`10px` 位移、`.94 → 1` 缩放，Chromium 完成边缘翻转、Picker 焦点归还、重复开关及用量刷新。 |
| C2 | 模型入场 **280ms**、`10px` 位移、`.96 → 1` 缩放。Provider **280ms**、`6px` 位移并保留分阶段内容入场。一次中断的退出和重新进入同从 `matrix(0.989842, 0, 0, 0.989842, 0, -2.53954)` 接管。退出 **180ms**。 |
| C3 | 普通 Modal **320ms**、Confirm **280ms**、带来源的详情 **380ms**。详情从来源 rect 推导位移和比例，实测起始缩放为 `.416667 × .0472341`。嵌套确认和详情的关闭回焦在 Chromium 验证通过。 |

三类入场的实测缓动为 `cubic-bezier(.22, 1, .36, 1)`。本轮与 `6f687d64` 对比，`public/tokens.css`、`public/ui/primitives.css`、`public/ui/modal.js`、`public/ui/modal-motion.js`、`public/ui/action-menu.js`、`public/ui/anchored-menu.js` 的 Git diff 为空。与 `6f687d64` 和 `1a7aefd1` 分别比较 `public/app.js`、`public/runtime-conversation.js`、`public/styles.css` 及 `:(glob)**/*thinking*`，两次 diff 均为空。会话 Thinking 的定向回归 90/90 通过。

正式包录屏覆盖 C1–C3、快速反向重开与中文组合输入。两段 MP4 按原采集时间戳编码，均通过整段解码。修复包录屏采集 359 帧、4.37 秒，基线 71 帧、1.85 秒。操作顺序一致，每段等待对应组件收稳。修复包记录 **0 个 Long Task**，**494** 个活动 rAF 间隔中 **4** 个超过 25ms，最长 **32.2ms**。Chromium 深色宽窗无录屏对照仍观察到 Modal/Confirm **27/39** 和详情 **10/25** 个活动间隔超过 25ms，最长分别为 **66.7ms**、**50.0ms**。这些间隔反映 renderer 调度，显示器逐帧呈现和原生合成性能仍待复核。

证据存于本机 `%TEMP%/pi-motion-p1-closeout`，Git 中保留文本记录。

- `original-main-before.mp4`、`original-main-after.mp4`、`video-manifest.json` 提供前后录屏、采集统计和 SHA-256。
- `original-main-after/report.json`、`original-main-geometry/report.json` 及对应目录的 `C1-action-menu.png`、`C2-ime-commit.png`、`C3-detail.png` 提供桌面实测记录和截图。
- `verified-*/chromium/report.json` 保留四组矩阵与深色宽窗对照，`production-motion.cjs` 和 `production-motion-with-geometry.cjs` 保留原始入口取证过程，`package-identity.json` 绑定产物。

### 合并门槛与回滚

待独立验收复看正常速度录屏的连贯性、实际 Windows 输入法候选窗和原生 Browser 合成。已完成 Chromium 输入法协议测试，候选窗行为仍待实际输入法复核。当前规范要求的完整 canonical 由 PR CI 提供。本轮未重复执行本地完整 `npm test`，`main` 基线的 UI 分组已在 `node tests/smoke.cjs` 失败。当前 PR 结果以对应提交的 CI 为准。 [基线 CI 47488557631](https://github.com/HYJ1817/pi-gui/actions/runs/47488557631)

建议在当前 PR 的 CI gate 和独立验收通过后评估合并。若需回滚本轮，可按逆序撤回 `636ed70e`、`118e684e`、`400e3625`、`c911c21d`、`62322b18`。下方保留 P1 初次验收事实和其回滚记录。

## 首次验收存档（6f687d64）

状态：P1 实现已提交，**未验收通过**。最终产品源码矩阵 168/176，打包替代入口 52/54，native-review 13/13；仍有 IME 失败。本报告只记录已落盘事实，不构成合并或发布许可。

- 分支：`codex/global-motion-p1`
- 产品源代码基准：`a9f5cd7da4cff0c6c00447292a420fbde99361ba`
- 报告前一提交：`45831cabe788e2f86a4b18f455391f503d4d4828`（仅文档）
- P0 基线：`1a7aefd1ac00a4652e12b04e68485b18e5f13431`
- 记录日期：2026-12-06

### 提交

| 顺序 | 提交 | 内容 |
| --- | --- | --- |
| P0 | `cb94e6fb810bae3c69034a8a9c85d948f8fca801` | 全局动效 P0 审计、离线证据与规范补充 |
| C1 | `ff558944516d00921b5a58bb08fcca64ba6371c7` | 公共锚定浮层的连续入场、反向退出与资源接管 |
| C3 | `c9b073af43f1ab235809dcf393ecfab6bde413e7` | 普通 Modal、确认框与来源详情的分级动效 |
| C2 | `a9f5cd7da4cff0c6c00447292a420fbde99361ba` | Model/Thinking 菜单方向、来源切换与退出几何 |

`a9f5cd7d` 是产品源代码基准，不是当前分支 HEAD；`45831cab` 及本次报告提交只改文档，不改变 `public` 产品代码。

### 原始范围

- **C1**：项目/会话动作菜单、公共 Picker、通知/用量浮层的锚定入场、反向关闭、上下翻转、焦点与 reduced-motion。
- **C3**：普通 Modal、confirm 和真实来源详情按角色区分；业务状态、焦点 trap、迟到异步与清理不依赖动画结束。
- **C2**：Composer 模型选择与 Thinking 等级的方向 origin、内容分层和快速切换；提交状态不等待视觉动画。
- 复用现有模块、CSS/WAAPI 和 primitives，不新增依赖；不触碰会话阅读位置、右侧 Surface、native Browser 或 PTY；P2 不在本轮范围。

### 已完成定向

- `npm run test:motion` 历史运行记录：三组 jsdom 套件 **52/52 通过，exit 0**（anchored 9/9、modal 21/21、model 22/22）。该记录对应历史工作树状态，最终 HEAD 未重跑。
- 最新构建身份为 `a9f5cd7d`，收尾时未重跑构建：
  - `npm run fixtures`：exit 0，3.452s。
  - `npm run build:app -- --rebuild`：exit 0，20.029s。
  - `npm run test:app`：27/27，23.265s。
  - `npm run test:exe`：57/57，20.618s。
  - `public` 与打包副本：736/736 文件一致，44,637,389 bytes，SHA-256 `1e9ba120b1bcde61c5b50b241ac67ee61f04b5cd89babdb8142c452f82c34108`。
  - 完整包：1057 files，393,063,385 bytes，SHA-256 `599fbb0a7cdd707a314711b1ea2e4a5e4ed43615e9bc7da04bd2f2db379cab24`。
  - 实际最新 exe：`dist-app/Pi GUI-win32-x64/Pi GUI.exe`，246,324,736 bytes，SHA-256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`。

### 当时的产品源码矩阵

- 四组 `public` 源码矩阵：`dark-1320`、`dark-700`、`light-1320`、`light-700`。
- 每组 **42/44**，合计 **168/176**；四组均无运行器异常，均为 51 samples、15 recordings。
- 报告入口：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-matrix-83c8ac4650b240b9b4427312a93caafc\<group>\chromium\report.json`。
- 四组读取同一工作树 `public`；其中 dark 组报告头为 `a9f5cd7d`，light 组报告头为文档提交 `45831cab`，产品源码未变。
- 每组失败均为相同的两项 IME 检查，不能以 168/176 宣称视觉验收通过。

### 打包与沙箱替代入口

- `full-final`：**52/54**，0 个运行器异常，55 samples、17 recordings。使用打包二进制与打包 `public`/preload/Browser controller 的正常沙箱替代入口 fixture，**不是整包原 main**。
- `native-review`：**13/13**，0 个失败、0 个运行器异常。
- 报告入口：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-package-qo5nj2b5\full-final\electron\report.json` 与 `...\native-review\electron\report.json`。

### 失败与复现

所有失败指向同一个普通模型搜索中文 IME 组合输入问题：旧 input 被重绘，随后 Escape 丢失 `isComposing`。

- `IME composition preserves its original focused input`：`originalConnected=false`、`sameActive=false`、`searchActive=true`（矩阵 4 组 + 打包 `full-final` 共 5 次）。
- `IME uses trusted browser composition and composing Escape`：`compositionstart`/`compositionupdate` 为 trusted，但 `composing=false`；Escape 的 `composing` 也为 false（同一组 5 次）。
- 视觉 owner 已在原始 `1a7aefd1` 的 `public` 镜像上再次复现：3/5 通过、2/5 失败、0 个运行器异常。证据入口：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-baseline-ime-3d26cdebf6b74baaa26630c682033563\chromium\report.json`。
- 因此矩阵 8 项失败、打包 2 项失败均为同一 IME 问题；保留失败，不确认 P1 验收通过。

### 性能与录屏（本地已归档）

- 本地索引：`docs/ui/global-motion-p1-evidence/visual/README.md` 与同目录 `manifest.json`。
- 六类 before/after 录屏（动作菜单、模型选择器、Thinking slider、公共 Picker、Modal/Confirm、快速反向）及两段 packaged native Browser 录屏可查；编码 MP4 已按时间戳抽帧查看，未连续播放。
- 旧片段视口不同，比较仅用于观察交互，不作像素或耗时对照。
- 打包正常沙箱无录屏对照：**61/63**，其中扩展 reduced-motion **9/9** 全通；两轮均记录 **0 Long Task**。
- 该对照中 Modal/Confirm 为 **1/121** 个活动帧间隔超过 25ms，最长 **84.9ms**；来源详情为 **2/66**，最长 **60.5ms**。源码 headless 另有 Modal/Confirm 21/48（最长 50.0ms）、Picker 6/23（最长 33.4ms）；两轮调度条件不同。
- rAF/CDP 值属于进程观察，未证明逐帧呈现、持续不卡或单次滤镜开销；原生 OS 录制帧率不足以作为逐帧性能证据，性能验收不标通过。

### 当时未完成

- **视觉验收未通过**：四组矩阵和打包替代入口均保留相同 IME 失败；168/176 与 52/54 不是通过结论。
- **连续播放复核未进行**：编码视频只按抽帧查看，未连续播放；旧片段视口不同，也不能作像素/耗时对照。
- **整包原主入口与逐帧性能未验**：打包件的正常沙箱替代入口 fixture 不等同整包原 main；逐帧呈现性能仍未证明。
- **完整交互覆盖未完成**：虽已覆盖六类录屏、native 13 项和扩展 reduced-motion 9 项，整包原主入口、逐帧性能及剩余矩阵仍未全部收口。
- **完整 `npm test` 未完成**：早先运行在 `html-artifact-branches` 等后续套件失败/超时（`Timed out: production renderer scoped artifact reads`），后按用户指令停止续跑；canonical 未完成，不能写成从未运行，也不能用定向结果替代。
- `tests/global-motion-visual.cjs` 保持未跟踪，是诊断草稿，不由本报告提交，也不作为验收驱动。
- 以上结果只对应其报告头和落盘资产；未知项不得标通过。

### 回滚顺序

按提交逆序回滚，保持每个公共组件的独立边界：

1. `a9f5cd7d`（C2，Model/Thinking）
2. `c9b073af`（C3，Modal/详情）
3. `ff558944`（C1，锚定浮层）
4. `cb94e6fb`（P0 文档，仅在需要撤销基础记录时）

若只回滚产品行为，保留 P0 文档；未跟踪的 visual driver 不受提交回滚影响。

### 当时的交付状态

- 未 push；没有 PR；未合并；未打 tag；未发布。
- `docs/ui/design-system.md` 中尚未验证的动效规则保持未验证，本报告不将其升级为已验。
