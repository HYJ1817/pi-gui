# Roam 对照：Git 配置程序隔离验收

日期：2026-12-22。工作树 `C:/pi-GUI-git-hardening`，分支 `fix/git-untrusted-config`；基线 `13e9a7a7`，初始实现 `b0f9d5d8`，最终行为提交 `cb3ec4f58701ca27d3e6617445c92c2d1b45bd5c` 补齐树比较修复和默认测试入口。此后仅补文档。最终交付提交可用 `git log -1 --format=%H -- docs/roam-git-isolation-acceptance.md` 定位。风险：高，涉及命令执行与私有能力边界。

## 行为与兼容边界

`lib/git.js` 的查询和证据路径统一关闭仓库配置的 filter、fsmonitor、hooks、textconv 与 external diff；Git 子进程剥离大小写不敏感的 `PI_GUI_*` 和私有代理，并对显式环境重新强制分页、提示、可选锁及 lazy fetch 的安全值。证据仍保留调用方的 TEMP `GIT_INDEX_FILE`。不可安全覆盖的 filter 名称拒绝执行。

子模块工作区不递归检查；HEAD 变化仍以 gitlink 表示。快照把活跃子模块排除在 `add -A` 之外，再只记录 HEAD；`treeDiff` 与 `treeNumstat` 同样复用共享 diff 安全参数。关闭 clean filter 后，状态可能与用户常规 Git 不同，证据使用原始内容。没有新增依赖、远端请求、Pi RPC 或用户数据格式。

## 定向证据与问题处置

环境：Windows，Node v24.22.1，Git 2.53.0.windows.2。写盘 fixture 均位于独立 TEMP，未对用户项目或真实会话做验证写入。

- 初始安全回归夹具在安装 fsmonitor 后还执行自身 `git add`，标记被夹具提前写入；修正观测起点后通过，未删减安全断言。
- 初始 `tests/git.cjs` 仅报告 94/94，HTTP 子段因缺少 `public/vendor/file-preview/fflate.js` 未完成。使用现有依赖离线运行 `npm run sync:preview` 后，HTTP 子段正常完成，原套件 179/179；生成器提示的既有 PDF 字体许可问题不因本次本地资源生成而解除，本次不分发构建产物。
- 首轮独立安全审查未发现新增 Blocker/Important，但复现了既有 `treeDiff` 缺口：父仓库 `diff.submodule=diff` 加子模块 `diff.external` 会执行子模块程序。该发现已在本任务修复，不能只以既有问题为由忽略。
- 新增树比较回归先在修复前运行，确实失败：marker 出现 `submodule-external`。修复后同时验证不执行程序、gitlink patch 与增删统计保留。
- 最终 `npm run test:git`：原套件 179/179，安全回归 6/6，失败 0、skip 0，退出码 0。本地日志 `.git-roam-final.log` 保留完整输出；旧 `.git-roam-verification.log` 保留前次记录。两份日志不进入源码提交。
- `node scripts/run-test-group.mjs --validate`：通过，462 个 canonical leaves、7 个分组；新回归既在 `test:git`，也在默认 `npm test` 链中，不只增加孤立 alias。`git diff --check` 通过。

独立功能审查与独立安全复审均通过，分别报告 Blocker 0 / Important 0 / Nit 0 / 新增 Pre-existing 0，未发现可证实的新阻断问题。

- 功能审查覆盖 `13e9a7a7..cb3ec4f58701ca27d3e6617445c92c2d1b45bd5c` 的完整三文件差异，并核对本报告与功能说明。独立运行安全回归 6/6、`node tests/evidence.cjs` 100 passed / 0 failed；TEMP 功能探针 9/9，覆盖嵌套项目、gitlink 范围、原 index 字节不变、子模块删除与文件替换、unborn 仓库和 filter 拒绝。canonical 校验确认 462 叶、7 组。首次自编探针因输入换行语法错误未执行，修正后通过。
- 安全复审覆盖初始实现及最终三文件增量，独立运行安全回归 6/6，失败、取消、跳过均为零；TEMP 私有代理和 `PI_GUI_*` 环境探针 2/2，覆盖默认及显式 env。旧 treeDiff 发现已修复、已验证，gitlink patch 与统计保留。该审查未覆盖后续文档增量；旧实现 marker 红引用作者记录，没有独立重跑。

两位审查者均只读仓库，验证写入只在 TEMP，未联网或委派。完整 canonical 使用最终 PR CI，当前待验证；没有执行本地完整 `npm test`。

未验证 Linux/macOS、旧 Git、真实远端部分克隆与凭据助手、桌面打包产物。私有能力剥离不构成任意系统命令沙箱，用户显式启动的终端与 Agent 工具不在本次只读 Git 隔离范围。

## 回滚与交付

完整回滚按逆序撤销 `cb3ec4f5`、`b0f9d5d8`；执行 `git log --oneline 13e9a7a7..fix/git-untrusted-config` 定位提交。只回滚本分支，不重置工作区或其他任务。回滚会恢复旧配置程序执行风险，应同时暂停受影响的证据采集路径。源码入口为 `lib/git.js`，用户可见入口为文件变更与任务证据；未重建可执行程序。开发与独立功能/安全审查完成，完整验收等待 PR CI，尚未合并或发版。
