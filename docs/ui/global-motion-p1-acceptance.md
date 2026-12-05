# 全局动效 P1 验收记录

状态：P1 实现已提交，**未验收通过**。最终产品源码矩阵 168/176，打包替代入口 52/54，native-review 13/13；仍有 IME 失败。本报告只记录已落盘事实，不构成合并或发布许可。

- 分支：`codex/global-motion-p1`
- 产品源代码基准：`a9f5cd7da4cff0c6c00447292a420fbde99361ba`
- 报告前一提交：`45831cabe788e2f86a4b18f455391f503d4d4828`（仅文档）
- P0 基线：`1a7aefd1ac00a4652e12b04e68485b18e5f13431`
- 记录日期：2026-12-06

## 提交

| 顺序 | 提交 | 内容 |
| --- | --- | --- |
| P0 | `cb94e6fb810bae3c69034a8a9c85d948f8fca801` | 全局动效 P0 审计、离线证据与规范补充 |
| C1 | `ff558944516d00921b5a58bb08fcca64ba6371c7` | 公共锚定浮层的连续入场、反向退出与资源接管 |
| C3 | `c9b073af43f1ab235809dcf393ecfab6bde413e7` | 普通 Modal、确认框与来源详情的分级动效 |
| C2 | `a9f5cd7da4cff0c6c00447292a420fbde99361ba` | Model/Thinking 菜单方向、来源切换与退出几何 |

`a9f5cd7d` 是产品源代码基准，不是当前分支 HEAD；`45831cab` 及本次报告提交只改文档，不改变 `public` 产品代码。

## 原始范围

- **C1**：项目/会话动作菜单、公共 Picker、通知/用量浮层的锚定入场、反向关闭、上下翻转、焦点与 reduced-motion。
- **C3**：普通 Modal、confirm 和真实来源详情按角色区分；业务状态、焦点 trap、迟到异步与清理不依赖动画结束。
- **C2**：Composer 模型选择与 Thinking 等级的方向 origin、内容分层和快速切换；提交状态不等待视觉动画。
- 复用现有模块、CSS/WAAPI 和 primitives，不新增依赖；不触碰会话阅读位置、右侧 Surface、native Browser 或 PTY；P2 不在本轮范围。

## 已完成定向

- `npm run test:motion` 历史运行记录：三组 jsdom 套件 **52/52 通过，exit 0**（anchored 9/9、modal 21/21、model 22/22）。该记录对应历史工作树状态，最终 HEAD 未重跑。
- 最新构建身份为 `a9f5cd7d`，收尾时未重跑构建：
  - `npm run fixtures`：exit 0，3.452s。
  - `npm run build:app -- --rebuild`：exit 0，20.029s。
  - `npm run test:app`：27/27，23.265s。
  - `npm run test:exe`：57/57，20.618s。
  - `public` 与打包副本：736/736 文件一致，44,637,389 bytes，SHA-256 `1e9ba120b1bcde61c5b50b241ac67ee61f04b5cd89babdb8142c452f82c34108`。
  - 完整包：1057 files，393,063,385 bytes，SHA-256 `599fbb0a7cdd707a314711b1ea2e4a5e4ed43615e9bc7da04bd2f2db379cab24`。
  - 实际最新 exe：`dist-app/Pi GUI-win32-x64/Pi GUI.exe`，246,324,736 bytes，SHA-256 `af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`。

## 最终产品源码矩阵

- 四组 `public` 源码矩阵：`dark-1320`、`dark-700`、`light-1320`、`light-700`。
- 每组 **42/44**，合计 **168/176**；四组均无运行器异常，均为 51 samples、15 recordings。
- 报告入口：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-matrix-83c8ac4650b240b9b4427312a93caafc\<group>\chromium\report.json`。
- 四组读取同一工作树 `public`；其中 dark 组报告头为 `a9f5cd7d`，light 组报告头为文档提交 `45831cab`，产品源码未变。
- 每组失败均为相同的两项 IME 检查，不能以 168/176 宣称视觉验收通过。

## 打包与沙箱替代入口

- `full-final`：**52/54**，0 个运行器异常，55 samples、17 recordings。使用打包二进制与打包 `public`/preload/Browser controller 的正常沙箱替代入口 fixture，**不是整包原 main**。
- `native-review`：**13/13**，0 个失败、0 个运行器异常。
- 报告入口：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-package-qo5nj2b5\full-final\electron\report.json` 与 `...\native-review\electron\report.json`。

## 失败与复现

所有失败指向同一个普通模型搜索中文 IME 组合输入问题：旧 input 被重绘，随后 Escape 丢失 `isComposing`。

- `IME composition preserves its original focused input`：`originalConnected=false`、`sameActive=false`、`searchActive=true`（矩阵 4 组 + 打包 `full-final` 共 5 次）。
- `IME uses trusted browser composition and composing Escape`：`compositionstart`/`compositionupdate` 为 trusted，但 `composing=false`；Escape 的 `composing` 也为 false（同一组 5 次）。
- 视觉 owner 已在原始 `1a7aefd1` 的 `public` 镜像上再次复现：3/5 通过、2/5 失败、0 个运行器异常。证据入口：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-baseline-ime-3d26cdebf6b74baaa26630c682033563\chromium\report.json`。
- 因此矩阵 8 项失败、打包 2 项失败均为同一 IME 问题；保留失败，不确认 P1 验收通过。

## 性能与录屏（已落盘，非最终索引）

- 录屏证据：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-video-evidence`，现有 8 个 after、6 个 before、2 个 packaged native 视频及接触表。
- `asset-identities.json` 记录 before 371 files、0 mismatch；after 373 files、1 mismatch：`public/ui3-model-picker.js`。因此 after 视频不是最终源码完全同态的证明。
- 连续播放复核与最终录屏索引仍由视觉 owner 归档，未完成前不标通过。
- 性能证据：`C:\Users\21022\AppData\Local\Temp\pi-motion-final-performance-cae3802978fc4a40be348fb409b1210e\chromium\report.json`，15 个 rAF control、dark/1320/DPR1/opacity 80、42/44 检查（同两项 IME 失败）、0 long tasks、结束时 0 active animations / 0 exits。
- 该性能录制为 rAF 控制，不是连续画面录屏；部分区间超过 25ms（picker 6/23、modal-confirm 21/48、source-package-detail 9/27，最大 50ms）。最终性能索引和阈值未归档，未知项不标通过。

## 未完成

- **视觉验收未通过**：四组矩阵和打包替代入口均保留相同 IME 失败；168/176 与 52/54 不是通过结论。
- **连续播放复核与最终索引未完成**：现有 before/after 视频只作覆盖证据，且 after 资产对照存在 `public/ui3-model-picker.js` 不一致。
- **完整交互覆盖未完成**：IME、快速反向、键盘、reduced-motion、四组主题/尺寸、点击命中、ARIA、焦点、监听器和 `getAnimations()` 残留等矩阵未全部收口。
- **完整 `npm test` 未完成**：早先运行在 `html-artifact-branches` 等后续套件失败/超时（`Timed out: production renderer scoped artifact reads`），后按用户指令停止续跑；canonical 未完成，不能写成从未运行，也不能用定向结果替代。
- `tests/global-motion-visual.cjs` 保持未跟踪，是诊断草稿，不由本报告提交，也不作为验收驱动。
- 以上结果只对应其报告头和落盘资产；未知项不得标通过。

## 回滚顺序

按提交逆序回滚，保持每个公共组件的独立边界：

1. `a9f5cd7d`（C2，Model/Thinking）
2. `c9b073af`（C3，Modal/详情）
3. `ff558944`（C1，锚定浮层）
4. `cb94e6fb`（P0 文档，仅在需要撤销基础记录时）

若只回滚产品行为，保留 P0 文档；未跟踪的 visual driver 不受提交回滚影响。

## 交付状态

- 未 push；没有 PR；未合并；未打 tag；未发布。
- `docs/ui/design-system.md` 中尚未验证的动效规则保持未验证，本报告不将其升级为已验。
