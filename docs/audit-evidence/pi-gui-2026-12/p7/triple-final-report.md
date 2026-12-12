# 三后台真实桌面扩展交互最终证据

结论：最终 TEMP harness 一轮成功，normal-sandbox，attempted 1 / succeeded 1 / failed 0。生产仓库未修改，未新增测试入链。冷/热标准检查分别 49 / 8 条通过，另有 p7.jsonl 中四组完整断言成功。所有写入为 TEMP fixture，Pi 为本地公开 RPC 协议夹具，无真实模型/账号/项目。

最终世界：%TEMP%\pi-gui-p5-desktop-9Cxu7F

驱动：TEMP/pi-gui-p7-final/triple-final-driver.cjs（prepare 复制并冻结 driver SHA）；扩展段 extra-triple-final.cjs；构建器 prepare-triple-final.cjs；路径 triple-final.path。实际命令为 `node triple-final-driver.cjs --prepare --root <当前 dist-app/Pi GUI-win32-x64> --harness-root <工作树>`，随后 `node triple-final-driver.cjs --run <world> --samples 1`，退出 0。执行日志 triple-final.log，原始 results.json、state.json、sample-000/cold-report.json、hot-report.json、p7.jsonl 完整保留。

## 每项实测事实

| 项目 | 结果与确认方式 |
| --- | --- |
| 三后台 | 三个不同 conversation/runtimeId/native session，均为 running，九字段完整 owner 在各步前后保持；身份见 p7.jsonl three-identities。公开 RPC 夹具每 80ms 继续发 chunk，直到独立 stop 或释放控制文件。 |
| 输入 | 第三个活动会话原生输入 P7_input_canary，值确认与两帧绘制完成 32.562 ms；随后清空，三 owner 仍 running。单样本响应时间，不作性能倍数或分位数结论。 |
| 历史与滚动 | 通过真实侧栏展开控件显示 fixture long history，按 nativeSessionId 和正文 marker 确认选择；真实 wheel 12 次，输出 scrollTop>400，overflow 与三后台仍 running 均有断言。 |
| 搜索 | 原生搜索输入、实际 HTTP 响应、精确匹配 metadata/snippet、可操作结果与选择不变均通过；三后台前后同完整 owner/running。截图 p7-search-three-running.png。 |
| Runtime Files | 使用当前 Api.gitConversationScope 与 Registry workspace cwd 打开 fixture.txt，真实 Files metadata/content 渲染 `P5 temporary project A`；三后台仍 running；截图 p7-runtime-files-three-running.png。该步骤是 Runtime 独立专项，不把 Classic 132/132 整套声称为 Runtime 格式资格。 |
| 项目切换 | 生产项目菜单 A→B→A，确认选中项目与实际 Runtime workspace，三后台九字段 owner 不变、均继续 running。截图 p7-project-B-three-running.png。 |
| 输出隔离 | 逐个选择三条后台，在实际 rtc-output 确认各自 P5_BACKGROUND_REPLY_<native session>，另两条 session 字符串均不存在；每条 selected-isolated 记录到 p7.jsonl。 |
| 取消与重发 | 只停止第三条，Registry 第三 idle、其原完整 owner 保持，另外两条 running 且完整 owner 未变。第三条输入重发得到 P5_QUICK_REPLY 并再 idle，另外两条继续 running。截图 p7-cancel-resend-isolated.png。 |
| 热重启 | 标准驱动释放其余后台，保持长历史选中，正常退出后同 profile/origin 重启，恢复同 conversation/native history，backend/runtime owner 换代；原生模型与thinking读回通过。 |

四组扩展操作计时（含断言、API确认和部分截图，不能当纯产品延迟）：overlap 4262.265 ms、Files 4368.577 ms、项目 3477.527 ms、cancel-resend 6643.736 ms。

## 身份、字节与清理

- Electron 44.4.3，正常 sandbox=true、contextIsolation=true、nodeIntegration=false、无 no-sandbox，生产 main/backend 与 TEMP manifest observation bootstrap，使用 debugger 仅发送原生输入/读取观测，未改生产入口或行为。
- 最终 public 746 文件逐个与当前源码 SHA 相同，desktop 56 CJS 与源码相同（triple-final-byte-check.json）。publicDigest `0891da91b7bbc738404c5035c726ca5883a3fce844b625c9b4cf7d93dcb6f4e2`，productionDigest `1f49c271cf575015186baa11a9a810738324d1a79ad9e1e1109e81fb2ea1271c`；driver prepare/run 原有状态校验保留。
- cold-cleanup.json：observed 12、confirmed true、residual 0、unknown 0、terminated 0、errors 0、trackingError null。
- hot-cleanup.json：observed 12、confirmed true、residual 0、unknown 0、terminated 0、errors 0、trackingError null。
- 现有 tracker 在最终观测后用 PID+创建时间+命令摘要确认退出；若需信号，逐个身份复核且不按裸 PID kill tree。最终均自然退出，无额外 kill。

## 此前失败与修正

先前 triple / fixed-fixture / expanded / v3 / v4 / v5 的日志与世界保留，不把失败重记通过。v5 世界 pi-gui-p5-desktop-36N279 的 p7.jsonl 为 input 28.899 ms 后 overlap timeout_click_target，原始结果 failed-samples；cold cleanup observed8/residual0/unknown0。没有继续等其错误路径或把截图解释成产品缺陷。

驱动因果问题：项目会话列表在 `.project` 行的相邻兄弟 `.pj-sessions`，旧 `.project .pj-sess-more` 不存在；getClientRects.length 也不能独立证明祖先未 hidden/inert。最终先展开实际 project disclosure，再操作 `#pjSessionsBox .pj-sess-more` 实际“展开显示”，随后确认目标历史可见；如首个点击再次超时，会写 first-click-timeout.json，含 selector/匹配元素/rect/项目展开与列表DOM，未改变产品。最终未触发该超时文件。

另外 Runtime Files 请求明确携带当前 conversationId 与 Registry workspace cwd，遵守生产 Files 对跨会话引用拒绝；未绕过授权或将 null Classic 请求用于 Runtime。

边界：一轮窄交互资格，无外部模型、真实 Pi 分发包、完整无观察器 manifest 启动、录制视频、安装签名、其他 OS、长期稳定性或性能 P95/P99 资格。标准冷/热主窗真实运行与三 Runtime 公开 RPC 夹具事实分别记账，不扩大。
