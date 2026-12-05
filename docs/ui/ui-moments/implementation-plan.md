# P1/P2 实施与验收计划

**P1 做三件事：共享消息复制结果、技能全选三态、设置开关减动。P2 只做更新下载进度的未知态。** 两阶段全部选 C（仅借鉴行为）；新增依赖、动效 Token 均为 0。菜单、弹层、导航、全站骨架屏没有足以支持本轮替换的证据，不为凑齐「P2」安排重做。完整候选和淘汰理由在[组件映射](component-mapping.md)，实现职责在[接入架构](integration-architecture.md)。本文是方案，不是下一阶段的开发、合并或发布许可。

## 为什么从这里开始

2026-11-29 在 Pi-GUI [`0af84faaa85648de5981df0dd6b2904c8f603f01`](https://github.com/HYJ1817/pi-gui/tree/0af84faaa85648de5981df0dd6b2904c8f603f01) 审计；该 SHA 的 [main push CI（run 46242272154）](https://github.com/HYJ1817/pi-gui/actions/runs/46242272154) 已成功，仅证明审计基线。UI Moments 固定 [`a82d4693aa965034e676f0abf3bd4fcbdac8243c`](https://github.com/guanmo-ai/ui-moments/tree/a82d4693aa965034e676f0abf3bd4fcbdac8243c)；[在线记录](upstream-analysis.md#在线交互核验不是看缩略图)与产品基线分开。以下是**现状证据，不是修复通过**：

| 工作包 | 可重复的基线观察 | 后续验收判据 |
| --- | --- | --- |
| P1 · 复制 | 用仓库 [ESM 测试链接器](../../../tests/esm-bundle.cjs#L20-L24) 在 jsdom 挂真实 `messageActions('A')`；替身的 `writeText` 保持 pending，点击，`bar.updateText('B')`，再令 A resolve。当前 B 的 `role=status` 实测为「已复制」。现有[原文/失败/可重试断言](../../../tests/ui2-classic.cjs#L182-L205)不能排除此时序。 | 只给当前正文的确认结果；任意旧成功/失败均不显示。不会把 A 的成功报给 B，也不删除当前创建的按钮。 |
| P1 · 全选 | 在真实 `openSkillExternal` 注入内存扫描响应：2 个可导入 + 1 个不可导入，点击一个可导入行。实测「已选 1 个」，父框 `checked=false, indeterminate=false`。这个页面[只计算 all](../../../public/skills/external.js#L244-L251)，不是所有 Pi 复选框都坏了。 | 0/部分/全部分别为空/横杠/勾选；不可导入项不进分母。点击父框与 Space 改同一集合，不发导入请求。 |
| P1 · 开关 | [公共 reduce 只匹配文本按钮](../../../public/ui/primitives.css#L245-L262)；同文件的 [轨道与滑块](../../../public/ui/primitives.css#L278-L330)有过渡。隔离 Chrome 158.0.8127.88 载入 `index.html` 同序的 32 份样式及工厂产生的控件，分别模拟 `no-preference` / `reduce`：轨道和滑块的 computed `transition-duration` 两组均为 `0.15s, 0.15s`，开启态最终位移均为 16px。这是浏览器基线，不是 Electron 或修复后的截图。 | `reduce` 下轨道和滑块不再补间，状态和最终位置仍清楚；正常偏好不变。不可用全局减时规则误伤其他组件。 |
| P2 · 进度 | 使用真实 `connectAppUpdate`/`paintAppUpdate` 与只读模拟快照。`downloading, version:null, total:0, received:0` 得到 `max=1,value=0,position=0` 和「0% · 0 KB / 0 KB · 0 KB/s」；随后 `received:50,total:100` 为 `position=0.5`。真实[主进程先发未知快照，元数据解析后才设置 total](../../../electron/app-update.cjs#L141-L154)。 | 第一个快照无数值百分比，原生 `progress.position === -1`（无 `value`）；收到已知总量才显示 0%/50%/100%。未通过 SHA256 不显示「可安装」。 |

## P1：一个阶段，按职责并行

| 修改单元 / 推荐参考 | 预计修改，谁调用谁 | 测试与失败边界 |
| --- | --- | --- |
| **消息复制**：[Copy Button 的呈现](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L127-L133)，更重要的是[实际导出工具的迟到结果守卫](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/assets/gallery.mjs#L1069-L1082)。 | 改 [`public/ui/message-actions.js`](../../../public/ui/message-actions.js#L30-L84) 的栏内状态；Classic/Runtime/历史沿已有工厂，不改业务调用、不新绑全局监听。优先复用本地 copy/check 和既有 feedback 样式。 | 扩展 [`tests/ui2-classic.cjs`](../../../tests/ui2-classic.cjs#L182-L205) 或 [`tests/conversation-flow.cjs`](../../../tests/conversation-flow.cjs#L666-L684) 的现有夹具。抢占序列：A→B、A→B→A、清空→恢复、移除/切会话；分别 resolve/reject，校验单飞与重试、原文、同一焦点节点、只读历史没有重发按钮。定向 `node tests/ui2-classic.cjs`、`npm run test:conversation-flow`。 |
| **技能全选**：[Fluent 父值由子值计算](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L28-L42)。本地已有[选中与混合分别赋值的例子](../../../public/review-task-preview.js#L109-L116)。 | 改 [`public/skills/external.js`](../../../public/skills/external.js#L111-L152) 的同一父框：行变化、父框切换、重扫、空集、失败/收尾都刷新投影。保留 [`.skills-checkbox`](../../../public/skills/skills.css#L518-L519)，无全局工厂、无新文案。 | 扩展 [`tests/skills-ui.cjs`](../../../tests/skills-ui.cjs#L641-L665)：排除被阻项；扫描失效/失败后不保留旧 mixed；busy/无合格行/导入完成时父框不能再改结果；65 个可选时仍遵守 64 上限，不能悄悄截断。取消和重开不继承选择；选中并不执行写入。`node tests/skills-ui.cjs`，相邻 `npm run test:skills`（临时 fixture）。 |
| **设置开关**：[Ink Switch 在减动时跳过装饰](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/index.html#L514-L532)，不移植墨滴。 | 涉及 [`public/ui/primitives.css`](../../../public/ui/primitives.css#L278-L330) 的开关选择器；函数与调用方不改。覆盖[外观](../../../public/appearance.js#L199-L219)与[系统设置](../../../public/system-settings.js#L190-L200)，不动全局 `tokens.css`。 | 用 [`tests/primitives.cjs`](../../../tests/primitives.cjs) 保住语义，与真实渲染配套。对同一开关切偏好、连续激活、Space/Enter、禁用和保存失败回退；比较 knob 终点、时长与 `aria-checked`，不是简单断言 CSS 含某字符串。`npm run test:primitives`；回归 `.btn` 既有减动与强制颜色行为。 |

P1 不包括代码块/日志/文件路径的所有复制入口，不改变系统剪贴板权限；不统一所有多选页，不改技能扫描/导入 API；不改普通按钮的 `.98` 按压、不增开关阴影或高亮框。[本地控件盘点](component-mapping.md#pi-现有控件)另记了普通按钮按下选择器的优先级，以及安装向导进度条在减动下仍保留 `width 0.25s` 的计算样式。前者未取得可靠的 `:active` 实测；后者不属于应用更新。这两项不计入四个候选。不为这三项建新的前端包。回滚按三个 owner 分开：回退相应逻辑/局部 CSS 和配套回归断言，其他单元可保留。涉及既有用户偏好时只恢复 UI 投影，不迁移/重置数据。

## P2：只区分未知总量与已知数值

参考 [Astryx 的 `Indeterminate` story](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/astryx/experimental/vendor/astryx/apps/storybook/stories/CircularProgress.stories.tsx#L167-L172)；[Fluent 用按钮增加 0.25](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/fluent-ui/controls.jsx#L193-L202) 和[原创用 rAF 假下载](https://github.com/guanmo-ai/ui-moments/blob/a82d4693aa965034e676f0abf3bd4fcbdac8243c/gallery/originals/actions.html#L424-L457)都不是业务数据源。

- **修改范围**：[`public/update.js`](../../../public/update.js#L413-L453) 仍是设置「信息」页调用者，仅改 [`public/app-update.js` 的 downloading 渲染](../../../public/app-update.js#L280-L298) 与 [`tests/app-update-ui.cjs`](../../../tests/app-update-ui.cjs#L25-L54)。未知时优先用已有「正在获取…的下载信息」；不再展示假的 0 KB 分母。不新增全局 ProgressBar，不读取网络、不在 renderer 推定版本。若减少动效必须补静态回退，限于此处的原生未知进度，按下面共享文件门槛处理。
- **回归步骤**：用现有 `desktopFixture` 注入同一事务 `unknown → known(0) → known(50%) → known(100%) → verifying → ready`，另跑 cancel/fail/retry、旧版本被替代、portable 与无桌面桥。断言取消按钮在原阶段可操作、错误可见；获取信息和验证期间没有安装操作。状态变化不应抢键盘焦点；记录现状中由整段重画造成的限制，若要改生命周期须另行评估，而非随进度样式改变。
- **命令和门槛**：`node --test tests/app-update-ui.cjs`、`npm run test:app-update`；在离线桌面夹具中核对弹层/进度、可取消、缩放及减动。P2 不改 Electron、preload、下载、校验、安装/自动更新偏好和协议，不能据此声称真实升级已验收。若实现越过 renderer 投影，**停下**，按高风险变更另做功能/独立安全验证并取得用户决策。回滚这个 renderer 提交即可；无安装物、协议或数据迁移要撤销。

## 并行任务与等待条件

下表是 2026-11-29 的只读快照。核对 `git fetch origin`、`git worktree list`、`git -C <侧栏工作树> status --short`、`git diff --name-status origin/main...t3/sidebar-font-combination-regression` 与当时的打开 PR 列表（本 PR 创建前为 0）。**空 PR 列表不代表没有本地开发**；未提交文件也不等于 main 已具备该功能。

| 所有者 / 当时状态 | 实际重叠 | 排序决策、合入后复核 |
| --- | --- | --- |
| `feat/sidebar-surface-system`，当时 HEAD `82fda2a8`，含未提交的毛玻璃/透明度、左右配色与侧栏调宽。同一侧栏工作的字体组合验证本地分支 `t3/sidebar-font-combination-regression` 在 `d984dbd5`，不在当时 `origin/main`。 | 涉及 `public/tokens.css`、`styles.css`、`ui/primitives.css`、`appearance.js`、`index.html`、`right-pane.js`、`ui/{action-menu,anchored-menu,popover,modal,tooltip,usage-popover}.js`；另增 `sidebar-layout.css`、`ui/sidebar-layout.js`、`surface-preferences.js`、`ui/surface-materials.css` 等。不是把右栏当成新增 Drawer 即可解决的任务。 | P1 复制 JS、技能页 JS、P2 更新 renderer/夹具可在各自文件并行；**P1 开关的公共 CSS 落地和最终视觉验收等待侧栏/材质合入或该 owner 明确释放同一文件**。若 P2 要动 `styles.css` 同样等待。合入后重读加载顺序、实际轨道/knob 背景、根颜色别名、透明/实色与强制颜色，测最窄宽度、收起/拖动后菜单和焦点。不要从 P0 拿走未提交文件。 |
| 全局字体已由 [PR #119](https://github.com/HYJ1817/pi-gui/pull/119) 进入本审计 main；用量浮层、文本按钮语义也已有各自所有者。 | `tokens.css`、文字/行高角色、dense 菜单、usage、焦点和遮挡；消息动作栏还保留独立尾部 usage 槽。 | 不等待已合并的字体，也不回退旧基线。复制使用同一栏原按钮，验证 usage 后到、键盘回焦与字号缩放。公共 CSS 由单一集成人最终复核；菜单皮肤、Shadow/Backdrop、布局宽度、颜色统一均归原任务。 |

实施开始和每个 PR 前重新取 `origin/main` 并按**文件与代码区域**确认分支是否已合入，不能只按分支名判断。P2 与 P1 没有代码依赖，可并行准备夹具；分阶段是因为更新状态的业务影响更大，需要独立回滚与桌面验收，不是要求全队串行。若新基线已解决其中一项，先用相同反例验证然后删除该实施项，不重复改。

## 交付前的实测门槛

1. 在同一目标基线先跑相应定向套件并保留反例，再跑修改后的回归；文件、实际通过数/失败数/跳过数分列，不预报断言总数。行为阶段按[测试执行政策](../../testing.md#测试执行政策)提供 canonical 证明；[当前文档分类器](../../../scripts/classify-doc-pr.mjs#L5-L19)不豁免完整 CI；这份文档 PR 即使通过，也不是未来功能的证明。
2. 按[设计系统视觉验收](../design-system.md#视觉验收)：每个受影响入口用宽 1320×820、窄 700×600 各跑深/浅四组，窄窗覆盖中英长标签及 150% 字号；记录实际视口/DPR、入口、源码/产物身份。普通与 reduce 下真实键盘/指针分别验焦点、关闭/回焦、禁用、忙、错误、成功与相关选中态。保存有状态差异的截图/短录屏，不用 jsdom 代替布局。
3. 使用临时数据集：长会话建议 500 行、同一操作快速触发 20 次，另做关闭/重开 20 次。记录前后相邻控件边框坐标、在途写入数、卸载后的回调、Layout/Paint 及持续帧。**硬判据**：不因动效多执行一次业务；与未操作的行数无关，无新增逐行常驻监听/定时器/帧循环，无新首屏请求。记录实测耗时/产物字节而非把 demo 毫秒数写成性能保证。文字对比 ≥4.5:1、关键形状/焦点 ≥3:1；透明底需先合成再测。
4. 从已验收基线按回滚边界提交，做独立复审。若改动 `public/`，执行 `npm run build:exe` 或 `npm run build:app -- --rebuild` 并核对产物；无法重建须标注仅源码可见。P0 本身只交付四份文档，不改 UI，不运行全量 `npm test`、重建或安装测试；不授权改产品、自动合并或发布。
