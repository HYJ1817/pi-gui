# 最终测试增量独立复核

结论：Blocker 0 / Important 0 / Nit 0。仅复核 `tests/session-ux-phase4d.cjs` 的 +13/-3 末尾生命周期增量，以及 `tests/app-update-installed.cjs`、`tests/fixtures/app-update-installed-entry.cjs` 的 Session 离线夹具适配。生产代码未改。未发现可证实的阻断问题。

P4D：真实搜索导航、5000 ms 等待、最终第 5 条位置/current、pinned 前后与书签所有原断言均保留。浏览器可同步完成 smooth，原 `N.scrollToUserTurn(299)` 后强求 pending 是测试调度假设；增量在同一实际 stream、connected target 上选择范围内且与当前位置至少差 2 px 的 top，直接 beginScrollNavigation 验证首帧前持有，再 wheel 验证释放，增加明确 geometry 条件。默认 Chrome 与 `--disable-smooth-scrolling` 均 14/14、退出 0；红 13/14 唯一 navigationStarted=false 的时序证据保留。日志为 pi-gui-p7-final/p4d-lifecycle-{green,instant-green,instant-trace}.log。该变更不改生产滚动、不放宽真实功能断言。

更新夹具：生产 `createSessionFetch` 接收 `net.request`，旧 global fetch mock 无法覆盖。新 TEMP entry 在 require 生产 main 前安装 net.request 适配，仅精确匹配唯一 release asset URL 后映射到 127.0.0.1 本机 HTTP server，调用原 native request，并通过 spread 保留真实 Session/method/headers/credentials/useSessionCookies。其余非回环请求明确拒绝，Session webRequest 也封界；新增检查 Session 存在、credentials omit、useSessionCookies false。server 流式读取原 target installer、完整 content-length、backpressure、连接断开销毁与首 chunk 篡改保持真实下载/SHA验证。未替换完整性检查、安装结果或窗口关闭顺序。

更新证据：p7/update-reuse-2.log 完整 61/61；p7/update-checksum-3.log 篡改/重试 6/6（完整长度但 SHA 拒绝、旧版可用、不启动helper、未篡改重试SHA-verified ready）。update-session-summary.json 明确 7 个 updater 生产文件 SHA 与被复用 next-source 一致，原 ready timeout 与首轮 watcher 顺序观察失败均保留。原 size/SHA、tamper、真实 NSIS、WM_CLOSE、preflight/helper/armed/backend/main/new window 顺序、数据持久化与拒绝断言均保留。

验证：三个文件 `node --check` 均退出 0；`git diff --check` 通过。只读复核未运行另一遍 NSIS/整套 P4D，以实施者稳定同差异日志为证据。

边界：更新专项复用历史 TEMP installer，7 updater 文件同源不代表最终应用全包资格、真实外网下载、签名、发布或其他 OS；P4D 两运行模式只覆盖对应 Chromium 主机。此次通过不推导完整 canonical CI、合并或发布许可。实施者按主代理已有授权各自提交其测试文件。
