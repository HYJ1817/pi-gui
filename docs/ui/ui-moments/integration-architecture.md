# 接入架构：不引入第二套组件

**决定：A 直接复用 0，B 源码适配 0。** 四个入选项均为 C：把参考实现中可验证的状态行为用在现有组件上，不复制上游代码、样式、资源或运行时。文中的「接入」指这四项，不是接入图库。其余取舍逐项见[组件映射](component-mapping.md)；来源、导出物及授权分层见[上游审计](upstream-analysis.md)。[实施与验收](implementation-plan.md)另列文件冲突与顺序。

## 现有入口就是集成点

Pi 基线 [`0af84faa`](https://github.com/HYJ1817/pi-gui/tree/0af84faaa85648de5981df0dd6b2904c8f603f01) 的 renderer 直接加载本地 ES modules；这不等于整个仓库没有依赖。[主文档的实际 CSS 次序](../../../public/index.html#L5-L39)是 Token → primitives → styles → 消息/技能/外壳/Runtime/Composer/面板/反馈等功能样式。后加载者可能覆盖公共选择器，须在目标页面检查 computed style；例如供应商特定对话框的 [reduced-motion 后代规则](../../../public/provider-management.css#L718-L720) 不等于所有设置开关已经减动。不要再添加 `moments.css`、组件注册器、启动扫描器或 iframe 宿主。

| 状态的所有者 → 呈现者 | 建议的最小改动 | 不能转移的职责 |
| --- | --- | --- |
| 系统/网络/外观/技能设置 → [`createSettingsToggle`](../../../public/ui/primitives.js#L12-L47) → [`.ds-switch` 与 knob](../../../public/ui/primitives.css#L278-L329) | 普通偏好继续用已有 150 ms 过渡；在这两个选择器上为 reduce 关闭 transition，**保留 on 的最终位移**。不改工厂接口；`aria-checked` 与 `onChange` 仍同步，不等动画完成。 | 调用者负责保存偏好以及失败时 `setChecked` 回退。减少动态效果不是关闭功能；不写全局 `* { animation:none }`。 |
| [Classic/历史](../../../public/messages.js#L860-L881)、[Runtime 就地更新/移除](../../../public/runtime-conversation.js#L1075-L1095) → [`messageActions().updateText`](../../../public/ui/message-actions.js#L56-L84) | 就地显示当前消息的复制结果；成功可将原按钮内部 `copy` 图形换为同尺寸 `check`。保留原可访问动作名和独立 `role=status`；失败仍提示手动选择、可重试。不换按钮节点、不使焦点跳到另一个动作。 | 准确复制点击那一刻的原文，不能把渲染 HTML、状态文字或下一次流式值写入剪贴板。编辑/重发的资格和历史只读性不归反馈组件。 |
| [技能页](../../../public/skills/page.js#L566-L572) → [`openSkillExternal`](../../../public/skills/external.js#L111-L125) → [`updateSelection`](../../../public/skills/external.js#L211-L249) | 只用可导入行及本次 `selected` 派生父框 `checked`、`indeterminate`；最后一个是 **DOM 属性**。已有[审查预览的原生三态先例](../../../public/review-task-preview.js#L107-L116)，不要把 feature 间的业务方法互相导入。 | 扫描代次、`importable`、目标、冲突策略、64 项上限、提交/撤销仍由技能模块持有。选择本身不触发扫描或导入。无须新建全局 Checkbox 工厂。 |
| [主进程下载状态](../../../electron/app-update.cjs#L141-L155) → 既有推送/快照 → [`connectAppUpdate`](../../../public/app-update.js#L6-L28) → [`paintAppUpdate`](../../../public/app-update.js#L280-L298) | `downloading` 且总量未知时，原生 `<progress>` **不设置 `value`**，有名称，不显示百分比；有效总量后用真实 received/total，已知且收到 0 才是 0%。保持线性进度位置、已有短状态和取消按钮。 | 投影不发起请求，不改 IPC、速率、校验、重试、忽略、安装授权或下载事务。100% 字节不代表 `ready`；须由[校验及实际状态跃迁](../../../electron/app-update.cjs#L175-L192)确认。环境安装器的多步骤和附件上传并非同一协议。 |

### 复制状态的寿命

点击捕获正文代次、当前按钮身份和一次写入。单条动作栏最多一笔在途写入；流式更新只在**正文确实改变**时递增代次、清旧反馈。比较代次而不只比较字符串：`A → B → A` 仍是新正文。Promise 结算后，仅在仍是该按钮、同代正文、动作栏仍有效时渲染成功或失败；释放请求占用是另一回事，须释放自己的占用但不能解锁另一次请求。正文变空、重画、切会话或卸载不能复活按钮、挪焦点或播报旧结果。

本轮不增加自动复位计时器：下一次复制、正文变化或销毁即为反馈边界，失败可读可重试。也不把系统剪贴板 Promise 包装成可撤销写入。若后续证实反馈常驻妨碍阅读，再单独验证并设计短时成功提示。选中图标是装饰；不能只有颜色或对勾而没有可读结果。原生控件、CSS 状态和业务确认足够，不需要全局动效管理器。

## Token 与无障碍约束

- **文字、颜色、图标不来自演示。** 沿用 [Allo + MiSans 的字体栈与角色](../../../public/tokens.css#L628-L695)、`--font-scale`、本地回退以及[字体各自的许可](../../../public/fonts/README.md)。UI/正文可用 300，控件与小字 400；不改 `wght` / `opsz`、技术等宽内容、隔离凭据窗或原生菜单。状态使用现有文字、`--ds-text-*`、`--ds-accent` / `--ds-error`，只在确有语义时着色。图标从[可信的本地语义表](../../../public/ui/icons.js#L17-L27)取，`currentColor`、`aria-hidden` 与同组线宽；不将外部 SVG/JSX/远程图标插入页面。
- **几何保持稳定。** 复用原有字段高度、图标按钮命中区、开关 38×22 / 滑块 16、按钮 32/28/24、`--radius-*` 和 `--ui-space-*`。更新进度沿用[6px 线条](../../../public/styles.css#L1527-L1531)。不用水墨底、装饰框、额外分割线、常驻说明、发光、渐变或跨层叠阴影去表示状态。
- **不新增 Token。** [公共动效](../../../public/tokens.css#L269-L275)已有 fast 150 / normal 200 / slow 300 ms 和 out/in/standard 曲线；既有 `--ui-duration-snap` 等是另一组已在用的时长，不重置、不假定等值。四项都不需要新曲线/弹簧。减动是单个控件的呈现分支，不覆盖页面其它动画。产品现有思考动画是禁区：不改其视觉、时序、交互、资源或实现，不作为参考移植的对象。
- **焦点与宣布。** 保持原生 Space/Enter、现有 Tab 顺序、字段标签及 `:focus-visible` 单环；不以颜色代替选中/成功/错误。进度数字与阶段状态分离；未知时不用计时补数。减少动态效果下可用静态文本传递状态；若 UA 的原生不定进度仍持续运动，局部以原有状态文字代替动态绘制，不抹掉唯一的名称/状态来源。强制颜色检查使用系统焦点/可辨形状，不用透明边框当唯一线索。

## 性能、许可及边界

| 风险点 | 不采用的实现 | 实施时如何证伪回归 |
| --- | --- | --- |
| 事件延迟、快速连续操作 | 不用 `animationend` 启动写入、选择、关闭或取消；不复制上游按时钟推进的下载环。 | 同一激活事件内触发业务；慢 Promise、拒绝、正文替换、连续开关和取消后重开分别验证。 |
| 高频会话布局、重绘 | 不逐帧测 `getBoundingClientRect`、不动画 `width/height`、不在每行挂 Canvas、滤镜或常驻 loader。`transform/opacity` 不等同于零成本；更不等于已测过目标机。 | 同夹具长会话前后取 trace，比对 Layout/Paint、长任务与按钮/相邻动作位置；验证空闲行没有新增 rAF/timeout，状态变更只更新本控件而不遍历全会话。 |
| 监听、定时器和销毁 | 不从画廊搬入 `matchMedia` 监听、全局 pointer 监听、观察器或复位任务。复用已有 action、modal、picker 的关闭与回焦，不延后卸载。 | 持续开关、关闭弹窗、切换项目/会话后，旧 Promise 不改新面板；重复挂载无重复回调，不留悬挂监听或新增持续帧。 |
| 启动与体积 | 运行时新增包 **0**；不安装 React、Motion、Fluent、Astryx、StyleX、字体包，也不在启动时加载远程示例。新增源代码字节不预设为零。 | 比较构建前后入口请求、锁文件、资源清单及产物字节；如必须新增依赖，暂停并单报实际下载/打包大小、原生替代、许可、安全及升级责任，获准后再做。 |
| 权限与归属 | A/B 若未来出现须按[许可证矩阵](upstream-analysis.md)逐片段、资产与 npm 包复核；站点 MIT、微软资产条款、Meta/StyleX MIT、Geist OFL 不能合并为一项。导出 HTML/JSX 和提示词不授予额外许可。 | 四项 C 独立实现，仅留固定来源链接。没有代码或资产搬运，没有需要随本轮分发的上游运行时或第三方字体。若变成实质复制，重新分类并附对应声明，而非只保留一个链接。 |
