# P7 最终验收文档独立复核

结论：文档事实与边界复核通过，Blocker 0 / Important 0 / Nit 0。该结论不替代最终精确提交 canonical CI、合并或发布授权。当前报告为工作区新增文档，生产最终 363a46c5、代码测试最终 156339d1，其后仅证据；已以 Git diff 确认后续提交未改变生产目录字节。

范围：p7-final-acceptance.md 全 13 节、p7 支持证据、关键运行原始日志、代表驱动源码。报告未声称单次本地 npm test 成功，保留本地 P4D13/14/exit1、中间CI成功与后续失败、SEA55/57不确定原始失败、标准桌面第二次不完整、性能少读、更新旧fixture网络不确定及测试装配失败。三个P7问题族按桥接观察/回放、Git生命周期、阅读导航合并去重，不再把各审查发现重复累加；原F01–16与剩余条件风险分开。

检查：16个本地Markdown链接存在；本地证据索引30项SHA与TEMP原文件相同；10张截图SHA相同；6项产物文件bytes/SHA与当前磁盘相同。run-test-group --validate再次确认455唯一入口，core367/ui28/security28/native10/faults22。截图与数值已与本分工真实Files132/132、三后台冷49/热8、两phase observed12零残留、Git179/179与textconv最终零残留记录核对。

CI读取：48978543256，head156339d11bb67f105fa898af287b30692b471de1，pull_request，attempt1，读取时in_progress；core仍running，计划、security、faults、native、Electron、ui成功，Gate未终态。报告保持待验证，不能用48970026682的中间提交成功代替。包含文档的后续PR head也必须独立签核，不把该读取当最终通过。

功能覆盖核对：

- 最终三后台TEMP driver实际覆盖新建/打开/切换/历史/搜索/命中/wheel、模型官方读回与切换、A-B-A、三owner与输出隔离、停一另二继续/重发、Runtime Files窄读与冷热恢复；模型动效37项单列为真Pi配本机确定性模型。Classic Files132项只证明该整套Classic格式/授权/布局，Runtime单文件另列，边界正确。
- sessions.cjs 包含归档/取消归档、真实TEMP文件删除/回收、运行与edit_in_progress拒绝、授权及重命名等服务/HTTP回归；session-title-ui.cjs有jsdom重命名/归档入口。它们不能升级为最终包真实桌面三项全链。
- message-edit-real-pi.cjs需显式PI_GUI_MESSAGE_EDIT_FIXTURE=1，默认skip；message-edit-electron.cjs需opt-in且现有启动器带--no-sandbox；本轮无相应最新运行记录。报告已改为服务/HTTP/UI canonical，并明确最终包编辑旧消息重发未验，普通Stop后quick重发不冒充edit。
- 可复用parallel-runtime-electron.cjs确有背景B菜单重命名、title事件及owner身份验证；app-shell-electron.cjs仅检查右键菜单rename/archive/delete权限，未执行三动作；不能因驱动存在填本轮成功。重命名/归档/删除的最终包人工流程、Git UI Restore、完整Runtime格式、Planner人工批准均明确未验。
- Provider/OAuth/API Key、远程MCP/市场、商业模型、多小时soak、其他OS/文件系统与可选Job包资格明确缺口。本次限定Windows11x64本地NTFS候选可审查交付，并不因外部账号与其他平台未验自动阻断；不能称完整UI或正式公开发布通过。

更新与产物：旧TEMP installer 61/61+篡改重试6/6只绑定7个hash相同updater源码，未宣称当前完整installer同字节安装。当前unsigned本地app/SEA/installer/portable构建，与正式版本批准、main精确SHA CI、签名、tag/release分开，准确。未修改真实用户安装或注册表的约束保留。

非阻断文字建议：开头“未增加测试时限”可写成“未单独放宽等待掩盖失败；Git guard随有实证的产品预算调整”，与正文8000/8500预算及guard变化保持同一口径。

本分工只读未修改仓库、未启动大型spec。文档提交后仍需最终PR head/merge ref/tree/run/jobs/gate签核。

