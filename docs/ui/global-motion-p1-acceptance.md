# 全局动效 P1 验收记录

状态：P1 实现已提交，**未验收通过**。视觉收尾未完成；本报告只记录已落盘事实，不构成合并或发布许可。

- 分支：`codex/global-motion-p1`
- HEAD：`a9f5cd7da4cff0c6c00447292a420fbde99361ba`
- P0 基线：`1a7aefd1ac00a4652e12b04e68485b18e5f13431`
- 记录日期：2026-12-06

## 提交

| 顺序 | 提交 | 内容 |
| --- | --- | --- |
| P0 | `cb94e6fb810bae3c69034a8a9c85d948f8fca801` | 全局动效 P0 审计、离线证据与规范补充 |
| C1 | `ff558944516d00921b5a58bb08fcca64ba6371c7` | 公共锚定浮层的连续入场、反向退出与资源接管 |
| C3 | `c9b073af43f1ab235809dcf393ecfab6bde413e7` | 普通 Modal、确认框与来源详情的分级动效 |
| C2 | `a9f5cd7da4cff0c6c00447292a420fbde99361ba` | Model/Thinking 菜单方向、来源切换与退出几何 |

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
- 部分 Chromium 定向结果仅对应历史身份 `a9f5cd7d`：41 项检查中 40 项通过、0 个运行器错误；唯一失败为“可信 IME composition 下 `isComposing`”检查。该结果只是部分证据，不能称为 P1 视觉验收。

## 未完成

- **最终四组视觉矩阵未完成**：原定主题与尺寸组合没有全部采集、复查和对照。
- **前后视频连续复核未完成**：现有视频/接触表只覆盖早期状态；没有完成修复前、修复后的连续播放复核。
- **完整交互覆盖未完成**：IME、快速反向、键盘、reduced-motion、四组主题/尺寸、点击命中、ARIA、焦点、监听器和 `getAnimations()` 残留等矩阵未全部收口。
- **完整 `npm test` 未运行**：按用户明确指令跳过，不能以部分构建或历史记录替代完整 canonical 证明。
- `tests/global-motion-visual.cjs` 保持未跟踪，是诊断草稿，不由本报告提交，也不作为验收驱动。
- 已取得的部分结果只对其历史 HEAD 有效；不得据此宣称 P1 验收通过。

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
