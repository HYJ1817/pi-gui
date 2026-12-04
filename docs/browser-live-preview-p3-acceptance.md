# Browser P3 验收记录

- 分支 `feat/browser-live-preview-p3`，基线 `cc724629061d84cb043134731dbf6ec8218fc516`。基线 main push CI `47259832059` 成功。交付提交可用 `git log -1 --format=%H -- docs/browser-live-preview-p3-acceptance.md` 定位。
- P3 在会话执行过程中显示 Agent 实际操作的同一 Chromium 页面。画面随会话和窗口可见性切换，保留独立的后台任务与录制生命周期。展开和接管使用既有工作台。身份、权限、P1 兼容接口及变更文件见 [实现说明](browser-live-preview-p3.md)，T3 Code 分析固定于 `58c7ed114815d56d1ffdb91780d725051cc343e1`，见 [源码参考](browser-live-preview-p3-reference.md)。
- 按高风险验证 Runtime、Tab、文档和订阅代次，以及 Chromium/renderer 两层 ACK。源页面由既有 WebContents 托管，页面图片不写入聊天或日志。专项只使用临时 Profile 和离线测试站点。

## 定向回归

| 命令 | 实测结果 |
| --- | --- |
| `npm run test:browser-live-preview` | 帧源 16/16 场景、164/164 断言，小窗 59/59 |
| `node tests/browser-runtime-tabs.cjs` | 54/54 |
| `npm run test:browser-workbench` | 工作台 17/17、视图安全 40/40，视图安全保留原 36 项 |
| `node tests/runtime-browser.cjs` | 96/96 |
| `node tests/runtime-conversation.cjs`、`node tests/runtime-secondary.cjs`、`node tests/runtime-nav.cjs` | 170/170、33/33、36/36 |
| `node tests/electron-guard.cjs`、`node tests/modules.cjs`、`node tests/thinking-dots.cjs` | 130/130、122/122、90/90 |
| `node tests/ci-test-plan.cjs` | 唯一 canonical 链共 410 个叶子，完整映射到五组 |

## 先失败、后定位的验证

1. ACK 故障注入复现协议确认悬挂、旧 ACK 失败清除新订阅及 `stopScreencast` 悬挂阻断下次订阅。现有回归覆盖三个故障。协议期限和订阅身份各自独立。
2. 首轮功能审查复现同一 Tab 换代仍显示旧图，以及无关的事先选中 Tab 失效令实际 Agent 目标停播。两个问题均先加入失败回归，再分别修复。真实 Electron 此后捕捉到导航时旧流终态早于新 invoke 结果。renderer 按确认后的订阅 ID 接收该终态，对换代拒绝有界恢复。
3. Windows 的 parked Runtime 在构造期已经配置了后台渲染，但独立真实 Electron 阶段仍稳定复现三个较早停放的网页没有连续画面。显式在 `dom-ready` 同步既有设置后，无额外注入的 production controller/Agent probe 四页分别收到 366、366、367、368 帧，每页 14 次启停，ACK 与帧数一致，1280×800 无变化。四页在两次 2.2 秒慢资源加载期间也持续出帧。`did-stop-loading` 的替代方案曾让三个页面在加载期间停帧。
4. 早期 120 秒默认解码专项为 86 项通过、1 项失败。平均工作集增长 314,374 KiB，超过当时的 160 MiB 门槛，主要来自 GPU 进程。早期报告和 JPEG/WebM 均保留。后续测试加入 rAF 页面、多帧逐会话检查、相同工具负载的收起对照和进程分项采样。
5. 高频真实出帧阶段曾遇到 renderer 单帧解码未完成，导致主进程等待 ACK 超时。加入 renderer 解码期限与定向故障测试，超期帧释放 Blob 和 ACK，原订阅可接收下一帧。

## 回滚

回退 P3 功能、专项及验收提交，再按仓库既有命令重建 Electron。P1 数据与用户 Profile 由原 Runtime 持有，P3 无数据迁移。发布和合并均需另行授权。
