# 系统设置 P2 测量说明

[核验数据](verification.json)保留公共开关对比度问题的实测值和当时的产物身份。末轮修复仅涉及 PAC gateway 和更新传输，见 `finalFixes`。历史截图摘要只用于识别当时的测量，不能证明后续提交。具体测试范围见[联合验收](../../system-settings-final-acceptance.md)。

沙箱开启、contextIsolation 开启、nodeIntegration 关闭；仅在 TEMP 包副本的 manifest 中安装观察 bootstrap，54 个生产模块/前端资源及图标逐字节核验。不是无观察器原始入口、真实安装/签名、真实模型或全量 CI 证明。

公共开关 off 边框深/浅主题对比度不足沿用 P1 已登记问题，本次未用页面 CSS 另造一套开关；JSON 保留实际观察，不宣称所有状态都符合 AA。
