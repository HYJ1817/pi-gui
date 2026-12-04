# 浏览器 P2 验收

- 基线 `cc724629061d84cb043134731dbf6ec8218fc516`。main push CI [47259832059](https://github.com/HYJ1817/pi-gui/actions/runs/47259832059) 第 1 次运行成功，含完整测试计划、五组测试、Electron 构建及 CI gate。
- 分支 `feat/browser-settings-p2`。行为提交为 `34696ec1812f74e69f84aad8ad983b02a9fd69a8` 与 `8247a693de6cf65d35996b279f477794cddf338c`。验收材料另作一次提交，可用 `git log -1 --format=%H -- docs/browser-settings-p2-acceptance.md` 定位。
- 交付范围为设置、原生浏览工作台、Profile、授权恢复和共享 IPC 增量。源码映射、实际交互和 P3 边界见 [浏览器 P2](browser-settings-p2.md)。高风险检查集中在旧代次隔离、明确撤权、Profile 数据和原生视图。

## 实测

| 命令 | 结果 | 证据范围 |
| --- | --- | --- |
| `node tests/runtime-browser.cjs` | 126/126 | 全局和项目覆盖、临时授权到期、显式拒绝、旧请求预检作废、并发更换作用域、销毁与权限隔离 |
| `npm run test:browser-runtime-p1` | 104/104 | 标签 37、操作 25、Profile 13、配置 17、网络边界 12 |
| `npm run test:agent-browser` | 160/160 | Agent 策略、浏览器控制器、Bridge、工具、UI、宿主和停止确认 |
| `npm run test:browser-workbench` | 53/53 | 工作台 DOM 17、原生视图边界 36 |
| Runtime 关联套件 | 59、26、12、19 项通过 | `runtime-registry`、`runtime-secondary`、`session-runtime`、`stop-barrier` |
| 设置与边界套件 | 32、20、29、130、122 项通过 | `ui-ia`、`settings-acceptance`、`shortcut-settings`、`electron-guard`、`modules` |
| `node tests/browser-workbench-electron.cjs --p2` | 34/34 | 真正的 Electron + WebContentsView、生产 preload 与渲染模块、实际 RPC adapter 子进程重启、临时项目与 loopback 网页 |
| `node tests/browser-workbench-electron.cjs` | 66/66 | Classic、分屏、遮挡、缩放、二十次原生打开关闭及 Runtime A→B→A |
| `npm run fixtures`，`npm run build:app -- --rebuild` | 成功 | 使用 Electron 44.4.3 本机 ZIP 离线重建，变更的包内 renderer 与 Electron 模块逐文件摘要一致 |
| `node tests/browser-runtime-electron.cjs --packaged-host` | 69/69，进程重启 8/8，受保护端点命中 0 | 包内 Runtime 与扩展，正常 Sandbox，三路并行，Cookie 与 localStorage 跨应用重启 |

Electron 实测使用临时数据目录和离线 RPC 夹具。夹具子进程运行原始浏览器扩展并通过生产 Bridge 处理命令，进程 PID 在重启后变化。故障注入暂停真实重绑请求，让渲染先看到新代次和暂不可用状态。放行后，原七个标签回到工作台，旧 scope 失效，活动 WebContents 身份相同。实际页面崩溃后恢复同一标签并保留 Profile 登录。系统浏览器交付路径核对了发给系统打开 API 的已提交 URL。

## 界面证据

Windows x64，Electron 44.4.3，正常 Sandbox，DPR 1.5。设置和工作台分别覆盖 1320×820、700×600 的深浅主题。八组文档宽度与视口一致。长英文网页标题及 Profile 名称与中文控件一起实测。七个标签在窄窗的滚动区为 214 CSS px，内容宽 959 CSS px。新建按钮仍在可视区，实际方向键能切换标签。

| 界面 | 代表截图 |
| --- | --- |
| 浏览器设置 | [宽窗浅色](evidence/browser-settings-p2/settings-1320-light.png) · [窄窗深色](evidence/browser-settings-p2/settings-700-dark.png) |
| 多标签工作台 | [宽窗浅色](evidence/browser-settings-p2/workbench-1320-light.png) · [窄窗深色](evidence/browser-settings-p2/workbench-700-dark.png) |
| 已附着的原生网页 | [WebContents 实际页面](evidence/browser-settings-p2/workbench-native-page.png) |

应用窗口和 WebContents 分别采集。主进程另外验证活动网页在应用内容视图上方，原生边界由浏览器视口提供。

## 失败处置、复审与待验项

- 新增回归在旧实现观察到连接结束后仍保留临时开启。用户复现的全局恢复问题定位到新连接只上报可用性。独立复审进一步发现 Runtime 代次重绑、权限撤销后的旧预检、显示焦点竞态和失败后的崩溃重试入口。上述路径补了回归。最终复审重跑重绑并发夹具与 126 项 Runtime 断言，未发现可复现的阻断问题。
- 旧的真实工作台夹具在 P1 同样把应用内容视图计作浏览器而失败。按 Native 视图层级核对前台显示，仍核对实例身份、后台隔离和关闭后销毁。Specs 场景核对保留的 Browser 与实际失去前台显示。全部 66 项最终通过。
- 共享目录 Electron 入口在夹具启动前退出。用摘要一致的临时本地副本完成测试。截图首轮还发现夹具直接写入 store 时缺少生产订阅广播，最终用生产快照入口复现早到的代次更新。
- Windows 安装升级、其他平台、真实供应商模型、外网登录、操作系统实际调起默认浏览器、原生文件选择对话框及两种主题的完整 WCAG 数值采样均未在本轮验证。小窗专属显示设置随 P3 的实际消费者交付。
- 本地完整 `npm test` 未运行。当前 PR 的完整 canonical 以 PR CI 为准，在完成前保持待验证。开发交付、CI、人工合并与发布各有状态。

## 回滚

按提交逆序撤回验收材料、工作台 UI 和 Runtime 恢复。用户可在浏览器设置关闭对应级别的访问。浏览数据由 Chromium Profile 持有，清理需要从独立 Profile 菜单确认。最后一次 Windows x64 入口为 246324736 字节，SHA-256 为 `AF72F1525F37DC1D09A76834C7645A5684F6AE5937FB95991176B39D5C3ADE6D`，包内后端 SHA-256 为 `B343EB6A7911C0357EBD5743B2F0F97D4C00A2F47C03029F0893B522BCF9670E`。
