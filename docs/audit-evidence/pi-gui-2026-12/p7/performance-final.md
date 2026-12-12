# P7 本轮性能与资源测量

生成：2026-12-12T12:23:03.318Z。所有新测量只写入 TEMP；本任务未修改仓库文件。

本轮 session 基准与当前各完成 60/60 语义有效样本，100/400/1000 每个操作各 n=5；两边 fixture 摘要与 12 个响应摘要全部一致。renderer 完成 15 个有效样本，正常 Electron sandbox。系统负载与耗时波动较大，因此只列同轮中位数及 min–max，不计算加速倍数，不将 n=5 的最大值称为可靠 P95/P99。

## 来源与测量边界

- 安全基准：git archive d7be109486857edc44df970cfebe3b3257db090b，展开到 %TEMP%\pi-gui-p7-final\performance-20261212-200608\baseline；node_modules 为指向现有依赖的 junction，未下载依赖。archive SHA256 15fc9f650cd6679590bc49e15a206b4ad5f4c6476d5f27b5fcef40ee8ea80221。
- 当前 session 固定对照 HEAD：1feaaf87f79e00003ea4ea63f3b4f73b77b99c03。9 个有效文件与该提交及当前磁盘一致；基准 8 个有效文件亦与归档/固定提交一致。后续 HEAD 变化不影响这些有效文件。
- Node v24.22.1 / Windows x64；13th Gen Intel(R) Core(TM) i7-13620H，16 logical CPU，物理内存 15.731 GiB。
- 同一 TEMP fixture-root，两边依次运行；100/400/1000 个会话，每个文件 65536 bytes，版本 v2/v3 各半，正确嵌套 message 与 parentId 分支；包含 ACTIVE 与 DISCARDED 对照。
- cold 指新建 JS factory；原生 helper、模块/JIT 和 OS page cache 可复用。search cold 在同 factory 两次 list 后执行。没有清空磁盘缓存。
- nativeReadBytes 是成功原生返回窗口字节，分 summary/body；不等于物理磁盘 I/O。CPU 分 Node 与 helper，RSS 为操作边界采样，非峰值；helper 退出会明确列覆盖缺口。
- renderer 使用生产 index/CSS/native ES modules、确定性 loopback API 与原生鼠标事件，每次 reload 后一次刷新；sandbox=true、contextIsolation=true、nodeIntegration=false。无会话文件 I/O、无真 Pi/模型/账号。--no-video，视频记录未进入本次测量。

## Session 耗时

| 会话数 | 操作 | 基准 p50 ms（min–max） | 当前 p50 ms（min–max） | 有效样本 基准/当前 |
|---:|---|---:|---:|---:|
| 100 | list-cold | 119.042（95.281–379.110） | 90.670（83.787–276.650） | 5/5 · 5/5 |
| 100 | list-warm | 118.187（95.051–317.962） | 83.869（75.467–257.169） | 5/5 · 5/5 |
| 100 | search-cold | 297.524（187.967–616.939） | 184.452（150.862–568.109） | 5/5 · 5/5 |
| 100 | search-warm | 436.568（199.894–664.384） | 219.301（142.351–654.860） | 5/5 · 5/5 |
| 400 | list-cold | 896.478（777.690–1754.304） | 1203.075（690.412–1694.346） | 5/5 · 5/5 |
| 400 | list-warm | 901.052（699.773–1565.947） | 970.732（724.439–1204.366） | 5/5 · 5/5 |
| 400 | search-cold | 2392.786（1905.434–2709.997） | 2108.630（1695.922–2515.997） | 5/5 · 5/5 |
| 400 | search-warm | 1792.489（1501.096–2201.867） | 1736.182（1549.097–2433.244） | 5/5 · 5/5 |
| 1000 | list-cold | 1701.684（1143.516–2328.950） | 1679.025（1187.333–5821.289） | 5/5 · 5/5 |
| 1000 | list-warm | 1724.579（1188.153–1831.246） | 1902.948（1431.526–3101.620） | 5/5 · 5/5 |
| 1000 | search-cold | 3904.550（2520.307–5924.388） | 3459.890（2923.758–6636.002） | 5/5 · 5/5 |
| 1000 | search-warm | 3807.630（3262.524–3848.025） | 3331.746（2680.673–4458.552） | 5/5 · 5/5 |

## 原生读取与语义一致性

| 会话数 | list summary bytes | search summary bytes | search body bytes | search total native bytes |
|---:|---:|---:|---:|---:|
| 100 | 6553600 | 6553600 | 6553600 | 13107200 |
| 400 | 26214400 | 26214400 | 26214400 | 52428800 |
| 1000 | 65536000 | 65536000 | 50331648 | 115867648 |

两边各 cell 的读取字节完全一致，header 额外读取为 0。1000 会话搜索 body 到达既有 48 MiB 限额（768 个完整 body），scanned.sessions=1000、bytes=50331648、skipped=0、truncated=true；没有把读取 1000 个 body 当作通过条件。list/search 各 cell 的原始完整响应 SHA256 与两边冷暖响应完全一致。ACTIVE/DISCARDED 控制均通过。

## Session CPU 与 RSS

| 会话数 | 操作 | Node CPU p50 ms 基准→当前 | helper CPU p50 ms 基准→当前 | Node RSS 边界最大 MiB 基准→当前 | helper RSS 边界最大 MiB 基准→当前 |
|---:|---|---:|---:|---:|---:|
| 100 | list-cold | 31.000 → 31.000 | 93.750 → 78.125 | 185.016 → 208.102 | 153.563 → 138.008 |
| 100 | list-warm | 62.000 → 31.000 | 93.750 → 93.750 | 204.742 → 185.168 | 166.074 → 138.008 |
| 100 | search-cold | 203.000 → 94.000 | 140.625 → 125.000 | 222.137 → 225.617 | 189.320 → 152.375 |
| 100 | search-warm | 187.000 → 125.000 | 328.125 → 109.375 | 222.215 → 219.109 | 141.063 → 138.008 |
| 400 | list-cold | 344.000 → 344.000 | 859.375 → 781.250 | 309.359 → 297.770 | 262.863 → 274.078 |
| 400 | list-warm | 250.000 → 219.000 | 765.625 → 953.125 | 281.242 → 297.531 | 258.137 → 245.246 |
| 400 | search-cold | 735.000 → 812.000 | 1390.625 → 1484.375 | 284.094 → 297.539 | 258.117 → 238.176 |
| 400 | search-warm | 610.000 → 562.000 | 1359.375 → 1406.250 | 309.371 → 313.082 | 260.125 → 250.664 |
| 1000 | list-cold | 657.000 → 578.000 | 2000.000 → 2000.000 | 380.984 → 415.008 | 250.027 → 262.813 |
| 1000 | list-warm | 656.000 → 672.000 | 1890.625 → 1906.250 | 390.621 → 415.602 | 251.473 → 286.785 |
| 1000 | search-cold | 1515.000 → 1532.000 | 2625.000 → 2546.875 | 391.215 → 434.348 | 262.547 → 245.156 |
| 1000 | search-warm | 1516.000 → 1406.000 | 2890.625 → 2656.250 | 380.984 → 434.348 | 289.531 → 262.871 |

原生 helper CPU 覆盖缺口总计：基准 0，当前 0。RSS 边界最大包含 JIT/缓存/GC 累积，不能作为进程峰值或内存泄漏结论。当前 1000 search warm 保留 search 768 条 / 103933440 charged bytes，summary 988 条 / 4193072 charged bytes（cache charge 非 V8 heap）；基准 FIFO 无 byte charge 统计。

## Renderer 本轮结果

| 会话行数 | n | render p50 ms（min–max） | click→paint p50 ms（min–max） | max frame gap p50/max ms | long task max p50/max ms |
|---:|---:|---:|---:|---:|---:|
| 100 | 5 | 13.400（10.200–55.400） | 41.200（35.500–70.600） | 16.700 / 50.000 | 0.000 / 0.000 |
| 400 | 5 | 187.100（175.300–199.500） | 220.700（216.200–244.500） | 200.000 / 216.600 | 189.000 / 201.000 |
| 1000 | 5 | 483.600（431.900–506.300） | 574.700（508.000–588.700） | 550.000 / 566.700 | 489.000 / 513.000 |

15/15 保留行对象身份、唯一键、完整行数、可见 document、正常 motion 和一个运行 orbit；HTTP 请求恰为 30。测前/测后 357 个 public/js/css/html 与 runner 文件哈希完全一致。报告只绑定这份源码 hash，不等同默认用户真实数据/打包 UI 全链。1000 行仍观察到约 489.000ms 长任务中位数。原脚本 JSON 的 P95 字段按 nearest rank 生成，但 n=5 时只是最大样本，本文不作为可靠分位数。

## 当前 Runtime CPU/RSS 既有同轮证据

来源 %TEMP%\pi-gui-p5-runtime-yPsODc\candidate-results.json；SHA256 f612abdc9587502709dd51417f3d8cf07b9ae5917b51131f4705c9c7af396b3d。各 operation n=5，共 60/60 semanticPass。13/13 有效来源与当前磁盘相同。此文件只测 candidate，没有本轮 baseline，不能据此声称 Runtime 加速。

| 操作 | wall p50 ms | Node CPU p50 ms | Node RSS after p50/max MiB | event loop delay max ms |
|---|---:|---:|---:|---:|
| backend-process-to-health | 797.816 | 532.000 | 94.125 / 94.645 | 17.416 |
| runtime-new-through-ready | 3792.744 | 406.000 | 96.859 / 97.652 | 79.561 |
| runtime-model-authoritative-reads | 326.795 | 125.000 | 97.148 / 97.934 | 79.364 |
| runtime-resume-through-ready | 2383.449 | 375.000 | 103.039 / 104.160 | 74.711 |
| history-http-first | 44.928 | 16.000 | 106.680 / 107.914 | 24.281 |
| history-http-repeat | 43.579 | 0.000 | 110.566 / 111.719 | 21.922 |
| runtime-open-history-through-ready | 3284.686 | 531.000 | 86.035 / 103.531 | 1235.223 |
| project-activate-through-ready | 2406.267 | 234.000 | 88.250 / 104.660 | 1425.015 |
| config-http-first-after-activate | 9.026 | 0.000 | 88.613 / 105.160 | 0.000 |
| config-http-repeat | 8.424 | 0.000 | 89.027 / 105.582 | 0.000 |
| health-during-three-background-runs | 0.972 | 0.000 | 91.855 / 92.707 | 0.000 |
| list-during-three-background-runs | 42.310 | 15.000 | 93.484 / 94.242 | 22.348 |

Runtime CPU/RSS 仅后端 Node，未覆盖 guardian/Pi/helper/Chromium CPU；原始 JSON 保留所有扫描字节。open-history/project-activate 的最大 loop delay 超过 1 秒，按观测如实保留，不能用 health 中位数掩盖。

## 系统负载与限制

| 测量段 | 1s CPU busy p50% / min–max | free memory GiB min–max | 采样数 |
|---|---:|---:|---:|
| baseline | 41.843 / 13.665–84.672 | 0.930–3.909 | 103 |
| current | 39.664 / 15.283–79.975 | 1.595–4.098 | 110 |
| renderer | 32.530 / 17.309–61.889 | 2.897–4.116 | 46 |

CPU busy 来自 os.cpus 累计时间每秒差值，是全机负载，包含测量进程与其他运行任务。未操控或停止用户进程，顺序测量仍存在负载差异与 OS cache 顺序影响；不计算倍数，也不将观察差值确认为产品回归/提升。

## 首次失败与测量脚本修正

1. 原脚本未修改的严格基准首轮在 400 会话 sample=2 search-warm 中止：scanned.bytes 实际 17825792，期望 26214400，差 128×65536。已完成 31 个先前有效样本，失败样本未写入原 journal。日志 session-baseline.log、原始 runner 与 load 均保留；该失败不能删除或称成功。可能与繁忙机器上的原生请求/预算窗口有关，当前证据未确证产品根因。
2. 首个 TEMP observed harness 因 responseSha256 放在 try 块内作用域而在第一个样本写入前 ReferenceError 退出；这是测量工具错误，保留 session-baseline-observed.log 和 runner，不记为产品失败。
3. 授权后的 v2 只代理原 assert 方法逐条捕获所有语义失败，检查负载/比较式不变，计时区间不变；若失败将记录完整 semanticFailures 与 resultObserved，排除速度比较。最终两边各 60 样本全部通过，控制检查亦通过；未提高任何产品 timeout/size budget。
4. baseline-observed-v2.identity-load.json 的来源元数据错误指向 current：child 的 --source 参数及原始 report 源码哈希正确，baseline 被实际测量。报告源码身份改用 raw report，并逐个对照归档与 git pinned 内容；CPU/load 数值不受元数据字段错误影响。此纠正详见 performance-summary.json/corrections。

原脚本 SHA256 ce863da1133ff3d537190f3264bef48f89501c17689b3b1f39b9037d014216d7；TEMP v2 runner SHA256 bd710db4ae5cd60789cc5dec53588730db3fd83f1f837427c96ba85f0bbbadd5。未经改动的 workload/original assertion区段与捕获改动可从两个 runner 直接 diff。

## Browser 已有资源专项

final-browser-live-electron.log 显示 Browser P3 101/101、0 failed；4 Runtime streaming soak 120000ms，收起后 30000ms，内存采样有界与帧/源计数停止断言通过。证据目录 见日志。这属于之前构建的专项；最终 P4D 包源码绑定与重建由主任务处理，不在此报告追认最终包验收。

## 原始文件

全部新原始数据位于 %TEMP%\pi-gui-p7-final\performance-20261212-200608：

- session-baseline-observed-v2.json / session-current-observed-v2.json 与各 .samples.jsonl、runner 副本。
- renderer-current.json 与 renderer-current.identity-load.json（全部 357 个测量文件 hash）。
- 各 identity-load.json 保存开始/结束、执行命令、每秒 CPU/free-memory；runner-instrumentation.json 保存脚本来源与改动范围。
- performance-summary.json 包含 12 cell 全统计、源码核对、fixture、Runtime 来源及所有字段纠正。

## Session 有效来源 SHA256

| 文件 | 基准 | 当前 |
|---|---|---|
| server/sessions.js | c550b68963c3ff0a022fa766cc5d267cd39afc3f584b5a721446c9335d184b1b | 760e64478fc760396dc24fe545eed058456343af774a0401d56dd3d317cfe425 |
| server/session-search.js | 3e7af75bfa1f6c4ef07fd83cd5c62bf5b9135128b8648d81e21818fe48f6aa19 | 148dc3ca73590e9c4aa0975192a1e3627f164898d2950f8079110da182f45c5c |
| server/session-history.js | 375c242618f85aa0ca5ee7afa1a44abf420c4f85876b08ad9784e7172d4620cc | 375c242618f85aa0ca5ee7afa1a44abf420c4f85876b08ad9784e7172d4620cc |
| lib/session-jsonl.js | 212f4d82f9bd865e81ec48d916149f438e6b809b9d8f1b1dbb125f3470b02319 | 212f4d82f9bd865e81ec48d916149f438e6b809b9d8f1b1dbb125f3470b02319 |
| lib/secure-files.js | f6000d0a8bca1cc613a728b8f8f52c1055f16bc7c216b2f87ce6abf1572c1393 | f6000d0a8bca1cc613a728b8f8f52c1055f16bc7c216b2f87ce6abf1572c1393 |
| lib/secure-files-transport.js | 22461f25425996e32bd19ed20094b6f5d0342dcc6525915289462a3366e6e9a9 | 22461f25425996e32bd19ed20094b6f5d0342dcc6525915289462a3366e6e9a9 |
| server/secure-files-native.ps1 | ee0611b4ea6790685f4fd94795b667de606ace146ccc68edba4f403a122dd20e | ee0611b4ea6790685f4fd94795b667de606ace146ccc68edba4f403a122dd20e |
| lib/assets.js | 07dae10c51cb4e33f8da9f7a78ededd96cebfcb6e3c5b553620bb6e50ed19eb0 | 757ba309153c9a3ec6b61d0b0d7620ae30f0814c24b63c6e15cb38a245eebee1 |
| lib/session-derived-cache.js | 不存在 | 32cb41ade70bf355360a7ed1a7122d37e7cc7e953e1fd7281b6a68a983ce65d4 |

## Renderer 主要来源 SHA256

| 文件 | 测量源码 SHA256 |
|---|---|
| public/api.js | f9234335b17eb9629233441f5089a8d8119a7cbfb0b648890dfbb78fab274741 |
| public/conversation-nav.js | 84d68bf478093633349d9d86d1b176766c5ee9fa15426c96d665e63fc440e8e3 |
| public/index.html | 859a044cb425bbd93a300fda0a5af75af249f7bfa1e111e4eebb61480a49dc9f |
| public/reading-position.js | 31b99097f9ea2d9006ef76b86d6bae0c63d58216c149a7e89e165e67642968f4 |
| public/session-search.js | 782b96a44aba1ef2c12a14021ae1fd487b68ba3d9921c56a6bedf544113bd4d0 |
| public/sessions.js | 1839d4974e6d2ca7067bbacffdeebdf8b38252300372e16634976fd98b76b593 |
| public/subagent-tasks.js | 2f2a8d1a8e9fef3603e8000ab03e83a9f5bc6b78dd91f5b485b0e5a686b27c44 |
| public/tokens.css | 73780e20d75d2a4a484a0510019469559fe68412cc3c13179d6cebc6ca303856 |
| public/ui/layout-motion.js | d90c0fd7987ed38f6ee0619179046bedb050b99a3f05d3371134607978712744 |
| scripts/audit-p5-renderer-performance.cjs | d34650db65cd3c17ab88f790ce97f6292040972e94e0e4976cc3f980a3797011 |
