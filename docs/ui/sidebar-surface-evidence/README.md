# 侧栏与公共材质截图

这是仓库内永久保存的代表截图，不是全部原始实验输出。所有页面、项目名、会话、后景与偏好均来自离线临时 fixture；没有使用真实用户项目或模型。

## T3 配方：从同一个会话观察材质

Windows / Electron 44.4.3，正常沙箱，生产 renderer、preload、theme + 离线临时会话。以下是 `sidebar-surface-after-GP45Qy` 的原始截图，不是效果图、合成图片或打包版截图；归档时逐一核对了取证记录中的 SHA-256 和字节数（4 张共 1,583,850 字节）。配方与可见效果、文字可读性分别验收。

| 看哪里 | 实际截图 |
| --- | --- |
| 模型选择器顶部的搜索行和底部的输入框，消息气泡从它们后面经过 | [深色 40%](t3-conversation-dark-40-picker.png) · [同位置的深色 100% 实底对照](t3-conversation-dark-100-picker.png) |
| 输入框的默认呈现（有正文在背后，但比 40% 克制） | [深色 80%](t3-conversation-dark-80-composer.png) |
| 浅色主题下的同一模型选择器 | [浅色 40%](t3-conversation-light-40-picker.png) |

这组深色会话原图的模型菜单框均为 `(709,297)–(1129,686)`，输入框均为 `(412.5,694)–(1172.5,804)`。不放入人工条纹时，在菜单搜索行背后有消息经过的 `(960,338)` 处，40/60/80/100% 实际灰阶分别为 **30/26/22/17**；输入框内 `(478,753)` 为 **38/31/24/17**。同张图输入框空白处 `(1000,751)` 是 **9/11/15/17**。100% 时后两个位置均为 17，40% 时背后的内容造成了清楚的差异。这是同一 DPR1 原图坐标的实测，不是对所有后景的可读性保证。

最终交互修补后的 `x5Id3A`（同一正常沙箱离线环境）另存了[Runtime 40%](t3-runtime-40-composer.png)、[Runtime 100%](t3-runtime-100-composer.png) 和[深色三栏工作区](t3-workspace-dark-panels.png)。这些是最后重建包对应源码的渲染，不是对已打包窗口的截图。三张原图共 1,170,339 字节，归档前逐张对照 driver 记录的 bytes/SHA。

## Before

来源：`.shots/sidebar-surface-before-H6clgG/`，由准确基线 `82fda2a86403ee58a04a9c0811c83962dde2c08d` 的 `git archive public/` 快照渲染。Windows / Electron 44.4.3，正常沙箱，生产 renderer/preload/theme + 测试拥有的 BrowserWindow，**不是生产 main 或打包窗口**。截图原样复制，不裁切、不缩放、不合成。文件名中的 `100` 是 DPR 1 的驱动阶段名称，不代表毛玻璃设置为 100%。

- 宽屏：1320×820 CSS px，DPR 1，默认应用字体 scale。
- 窄窗：700×600 CSS px，DPR 1，默认应用字体 scale。
- 全部 60 张原图及逐图 metrics 在原实验目录；本目录只选取八张。
- `manifest.json` 记录所选文件的 SHA-256、字节数与原始来源。此摘要不取代实际查看截图。

| 场景 | 深色 | 浅色 |
| --- | --- | --- |
| 宽屏主界面 | [before-100-1320-dark-shell.png](before-100-1320-dark-shell.png) | [before-100-1320-light-shell.png](before-100-1320-light-shell.png) |
| 窄窗主界面 | [before-100-700-dark-shell.png](before-100-700-dark-shell.png) | [before-100-700-light-shell.png](before-100-700-light-shell.png) |
| 外观设置 | [before-100-1320-dark-appearance.png](before-100-1320-dark-appearance.png) | [before-100-1320-light-appearance.png](before-100-1320-light-appearance.png) |
| 模型/供应商/思考选择器 | [before-100-1320-dark-model-provider-thinking.png](before-100-1320-dark-model-provider-thinking.png) | [before-100-1320-light-model-provider-thinking.png](before-100-1320-light-model-provider-thinking.png) |

## After：上一轮保底配方的源码 renderer（历史对照）

来源：`.shots/sidebar-surface-after-zFfs4t/`，Windows / Electron 44.4.3，正常沙箱。完整运行 **422/422、207 PNG、15,456,206字节、230,596ms**；两独立进程的退出、稳定origin/profile恢复和源码/driver起止身份均通过。本目录选取 **13张原图、845,256字节**，逐张与实际报告核对bytes/SHA，不裁切、不缩放、不合成。文件名100/150是DPR阶段，玻璃值另标在文件名或manifest中。

[精简机器证据](after-summary.json)记录完整报告摘要、起止source/driver pins、实际状态像素最小值与未验证边界；完整9,537,394字节报告不提交，SHA与原路径记录于manifest。8张before与8张常规after场景配对：

| 场景 | 深色 after | 浅色 after |
| --- | --- | --- |
| 宽屏主界面 | [after-100-1320-dark-shell.png](after-100-1320-dark-shell.png) | [after-100-1320-light-shell.png](after-100-1320-light-shell.png) |
| 窄窗主界面 | [after-100-700-dark-shell.png](after-100-700-dark-shell.png) | [after-100-700-light-shell.png](after-100-700-light-shell.png) |
| 外观设置 | [after-100-1320-dark-appearance.png](after-100-1320-dark-appearance.png) | [after-100-1320-light-appearance.png](after-100-1320-light-appearance.png) |
| 模型/供应商/思考选择器 | [after-100-1320-dark-model-provider-thinking.png](after-100-1320-dark-model-provider-thinking.png) | [after-100-1320-light-model-provider-thinking.png](after-100-1320-light-model-provider-thinking.png) |

新增代表图：

- [宽暗80%模态帮助](after-100-modal-help-1320-dark-80.png)、[窄浅80%模态帮助](after-100-modal-help-700-light-80.png)：真实顶层Popover，保留卡片内DOM归属。
- [暗40%环境安装错误tile](after-100-status-dark-40-environment-install-error-tile.png)：离线DTO，不是实际安装。
- [暗40%Provider错误banner](after-100-status-dark-40-provider-error-banner.png)：状态矩阵最低对比度 **6.5577:1** 所在，计入message自身opacity .9。
- [浅40%启用行自有opaque菜单hover、DPR1.5](after-150-status-light-40-provider-own-opaque-menu-hover.png)：独立实色paint owner，不是ActionMenu。

状态截图的条纹是有意设置的固定fixture后景，用于在真实scrim/glass/实色owner下取实际像素；未把生产菜单样式替换为测试配色。完整矩阵104样本均高于保留的4.5门槛，但历史停用Provider行的祖先opacity .62未qualified。

## 字体组合的首次失败（独立证据）

隔离组合固定`9a0816f1`（字体输入6b4e31ec、public83527a5d），唯一一次`--after`在DPR1.5/700×600/dark/glass100的帮助可见性等待超时。DPR1完成211项，第二期104条断言通过后运行失败；**315条断言通过+1运行失败，整体未验收**。178张原图、15,614,865字节、208,261ms；未到的107项不算skip。不得拿上面的本分支422结果补足。

本目录新增2张原图、199,758字节，未裁切/缩放/合成，父已查看；独立[失败机器摘要及逐图摘要](combination-failure-summary.json)保留原报告身份，不并入成功after清单：

- [帮助未显示的失败帧](combination-9a-150-failure.png)：Popover终态缺布局盒；现有材料不能确定产品、输入命中或瞬时焦点变化根因。
- [应用字号150%、DPR1.5窄浅混合内容](combination-9a-150-app-font-scale-150-narrow.png)：真实CSS字号变化，不代表完整150%矩阵；可见标题省略，不称全文无截断。字体实际family/加载/glyph face当次未记录，Appearance选择标签不能代替证明。

起止source/driver稳定、局部跨进程恢复通过不改变整体失败；窗口已正常由本次fixture收尾，后续仅准备被动诊断，未以自动重试掩盖原失败。

## 其它层

上述结果严格为`renderer-interaction-only`，不推定production main、打包窗口、字体组合树或native Browser。其它层必须分别标注身份，不拿renderer截图互相代替；打包夹具曾发生越界进程清理，原事故及整轮失败继续保留。新安全夹具的I1/I2/I3已通过独立聚焦复核，但实际`--run`/production-main/native/packaged仍未运行。完整本地`npm test`按用户要求停止，不计通过。

验证结果、失败历史、未验证边界及回滚见[主验收记录](../../sidebar-surface-acceptance.md)。
