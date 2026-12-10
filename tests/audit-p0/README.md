# tests/audit-p0 — 已知漏洞复现探针（P0）

本目录是 2026-12 只读工程审计（F-01 至 F-16）的**独立、可选执行**的故障复现设施。它观察当前代码中的不安全行为并产出证据，**不进入 canonical 测试链**，`npm test` 与 CI 不会调用它；退出码 0 表示缺陷被成功观察，**不是安全验收通过**。

## 运行

```powershell
node tests/audit-p0/run.cjs --case F-01            # 单项
node tests/audit-p0/run.cjs --all                  # 全部 16 项，每项 1 轮
node tests/audit-p0/run.cjs --all --repeat 2       # 全部，每项 2 轮
node tests/audit-p0/run.cjs --case F-06 --output "$env:TEMP\p0-out.json"
```

退出码：0 = 所选缺陷均被观察到；2 = 存在 pending / not-reproduced；1 = 设施错误（探针本身坏了，不能据此判断产品）。

当前 16 个案例的探针断言方向全部是「缺陷行为成立」：一旦缺陷被修复，断言会抛错并表现为设施错误（退出 1），**不是**「未复现」。因此退出 2 路径在现有探针下实际不可达，它只是为未来可能登记的条件性风险探针预留的语义；转换义务执行前不要把退出 1 误读为缺陷已消失的证据。

`--output` 必须位于 TEMP 内（lexical 与 realpath 物理 containment 双重校验），目标不得是符号链接或已存在文件，写入使用独占创建，原始证据每次运行一次性产出、绝不覆盖；缺省写入一次性 TEMP 目录。原始报告含 TEMP 绝对路径，**不要**直接入库；入库的脱敏摘要见 `docs/audit-evidence/pi-gui-2026-12/reproduction-results.json`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `run.cjs` | 驱动：逐案例 fork 隔离子进程、环境白名单、结果收集、探针文件 SHA-256 登记 |
| `support.cjs` | 唯一 TEMP fixture 构造、字节/散列快照、lexical containment 辅助 |
| `filesystem.cjs` | F-01/02/03/04/05/14/15：Git restore、会话删除、列表、项目配置的 junction/竞态注入 |
| `boundaries.cjs` | F-06/07/08/09/10/11/12/13/16：HTTP 崩溃、MCP 凭据、持久化故障、资源预算、状态投影 |
| `http-child.cjs` | F-06/07 的孙进程目标：真实 router/sessions 装配，崩溃不波及探针父进程 |
| `performance.cjs` | 性能基线（独立于 run.cjs）：`node tests/audit-p0/performance.cjs [--out <json>]`；`--out` 仅允许 TEMP（独占创建）或 `docs/audit-evidence/` 归档入口（仅此可覆盖），其余路径在测量前拒绝 |
| `canonical.mjs` | 只读核对 canonical 链的 leaf/分组/重复登记，输出 `canonical-plan.json` 用 |

## 安全边界

- 每个案例在 fork 子进程运行，`HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`PI_CODING_AGENT_DIR`/`PI_GUI_DATA` 被替换为唯一 TEMP 目录；**所有**写入与「项目外」sentinel 都在该 TEMP 根内。
- 不读、不写真实项目、真实会话、真实凭据、真实 Pi 配置；无网络、DNS 或模型调用。F-08 的凭据是虚构 sentinel 字符串。
- junction 只连接同一 fixture 内的目录；fixture **故意保留不删**，因为递归删除跨越 junction 本身危险。TEMP 由操作系统按常规策略清理。
- 故障注入（`fs`/`zlib` monkeypatch、deferred 闸门）只存在于探针子进程内存，进程结束即消失。

## 后续整改时的转换义务

修复某个 F 项时，必须把对应探针改写为**断言安全性质成立**的正式回归测试（修复前红、修复后绿），登记进 `package.json` 的唯一 canonical 链。禁止把「缺陷仍可复现」长期当作 gate 成功条件，禁止用静默 skip、宽松断言或吞异常制造通过。探针中的确定性注入点（最终 writer 钩子、deferred await 闸门）可以保留复用，但断言方向必须反转。

性能观察（`performance.cjs`）与 canonical 核对（`canonical.mjs`）是测量/核对工具，不属于缺陷复现；它们同样不改产品代码、不进 canonical 链。

## P1 转换状态

F-01/02/03/04/05/14/15 与 C-01/C-02 已在 P1 转为正式 canonical 回归，当前权威套件为
`tests/secure-files.cjs`、`tests/p1-git-security.cjs`、`tests/p1-project-config-security.cjs`
和 `tests/p1-session-security.cjs`。这些套件复用确定性最终 writer / await 窗口注入点，
但断言方向是「外部 sentinel、授权源、index、回收站与元数据不被越界修改」。

因此，在当前已修复代码上重新运行本目录的原始 P0 filesystem 探针，**不再预期**这些
案例继续复现成功；原始探针保留的是 P0 提交身份下的历史复现语义，不能反向解释为
「探针设施损坏」或「缺陷仍存在」。F-06/07/08/09/10/11/12/13/16 尚未进入本阶段
转换，仍按原语义保留给 P2–P4。
