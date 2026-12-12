# SEA 与自动安装更新窄调查

当前 SEA 最终 `build/Pi GUI.exe` 在独立 TEMP、HOME/APPDATA/agentDir 及既有合成 fixtures 下，原检查和等待保持，**57/57、退出 0**。只在 TEMP 观察副本保存 startup state/stdout/stderr，状态为 bridge ready、piRunning true。原 acceptance-exe 55/57 未保存失败时完整 bridgeError/stdout，且 DATA 被原测试 finally 删除，根因未确证；新成功不能追认旧失败为环境抖动。

自动更新原 180 秒等 ready 失败为测试装配漂移：生产 main 已显式注入专用 Electron Session 的 `createSessionFetch`，旧 fixture 仅覆盖 `globalThis.fetch`。离线元数据依然能发现 0.36.1，但安装包请求由 net.request 去官方地址。受控 TEMP 复现先拦住全部非回环请求，捕获 phase failed、received 0、total 184181561、automaticTrusted true；没有执行到 SHA 检查，不是下载速度问题。

测试修正只改两个测试文件：将指定官方 asset URL 映射到本机 HTTP server，实际流通过原 createSessionFetch 和专用 Session/options；其余非回环请求拒绝，Session webRequest 也阻断外部流量。原 size/SHA/tamper/install/WM_CLOSE/持久化断言保留，加 Session/cookie 边界断言，生产不变。

复用已存在的 TEMP 0.36.0/0.36.1 安装器，真实 NSIS 安装后仅替换 TEMP fixture-entry，自动成功、manual、ignored、busy-browser、helper-failure 共 **61/61、退出 0**。另全长篡改首字节的实际流导致 SHA256 拒绝，旧程序保留、无 helper；解除后原重新下载动作达到 ready，共 **6/6、退出 0**。7 个更新产品源码与该旧 next-source 的 SHA **7/7 相等**；该旧全包不包含最终 P7 UI 字节，因此只给更新子系统与测试设施证明，不宣称最终整包正式安装资格。

首次适配后顺序观察 oldExit<=newWindow 断言失败，仍保留 update-reuse.log；该轮真实 result=installed 与新版本窗口存在。未取得首轮 marks，不能确证具体漏记根因。第二轮保持原断言成功，observed-order 文件记录 oldExit 1797079822251 < newWindow 1797079858717。TEMP 探索还保留脚本构造/编码错误及手动下载未开始的 timeout，不计通过。未扩大任何超时，未修改用户真实安装或注册表。结束时 fixture EXE 查询无残留。

证据：

- `TEMP/p7/sea-final-isolated.log`、`sea-startup-state.json`、`sea-output.json`。
- `TEMP/p7/update-original-state.json`、`update-original-state.jsonl`。
- 原 world `auto-auto-success/blocked-network.jsonl`、`updater-state-diagnostic.jsonl`。
- `TEMP/p7/update-reuse.log`（首次观察失败）、`update-reuse-2.log`（61/61）。
- `TEMP/p7/update-checksum-3.log`（6/6），旧试验 `update-checksum*.log` 保留。
- `TEMP/pi-gui-p7-final/update-session-summary.json`（61 checks、产物与 7 个源码身份）。
- 原 world `evidence-session-transport/observed-order-session2-auto-auto-success.json`、`session-checksum-state.json`、`installed-auto-ready.png`、`installed-auto-completed.png`。

真实账号、真实付费供应商、外部市场/OAuth 与正式发布不在本次验证范围。当前任务授权只交付 P7 PR，未授权合并或发布。
