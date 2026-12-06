# Final targeted test logs

The per-run `summary.json` files retain the command, exit code and original log size. Successful command logs removed during repository cleanup are available in the [original test results](https://github.com/HYJ1817/pi-gui/tree/c3e85ce4e32c7cdd9044f4df0c4b4b24b0e40e2a/docs/ui/legacy-ui-browser-cleanup-evidence/test-results). The blocked Electron fixture log and the source-select scans remain here.

These logs were copied from the final passing runs. They cover targeted
affected suites and are not evidence that the complete local `npm test` chain
passed. The original handoff pushed the branch without a PR. PR #134 was later
created and merged; that later state does not change these logs' recorded scope
or turn the retained environment-blocked fixture into a pass.

## `ui-final-322c1224/`

- The final targeted UI, collab Picker follow-up, test-plan and source-scan
  commands were run on
  `322c1224c573c938ffa8effe3f91bd697fdcdb60`.
- `summary.json` records 17 commands, all exit `0`, with log byte counts and the
  real-Chromium report bound to that head.
- `test:motion` passed **174/174**; Thinking passed **90/90 + 34/34**.
- `test:collab` passed, including canvas **83/83**, advanced editing
  **89/89**, productivity **63/63**, panel productivity **15/15**, and
  stability **4/4**.
- `16-source-select-scan.log` classifies the remaining source matches:
  **0 user-visible product selects**, two hidden diagnostic mirrors, comments,
  and vendor PDF code remain separately identified.
- `17-collab-productivity-electron.log` is the retained environment-blocked
  result. Electron did not start the fixture and exited `2147483651`; this is
  not counted as a passing suite.
- The full local `npm test` was intentionally not run.

## `ui-current-head-1406d598/`

- The earlier 14 UI/test-plan commands were rerun after the first two
  functional commits on
  `1406d598ff8f3e79d4171663f690c10c628bd8cd` and exited `0`.
- `summary.json` binds the worktree, HEAD, command exits and log sizes to that
  run. `12-settings-renderer-report.json` is the matching real-Chromium report.
- This directory is retained as the intermediate settings-head evidence; use
  `ui-final-322c1224/` for the collab follow-up and final source scan.

## `ui/`

- `01-primitives.log` through `13-settings-picker-cleanup.log`: 13 targeted
  commands, all exit `0`.
- `summary.json`: machine-readable command status and totals.
- `commands.tsv`: compact command/result table.
- `final-thinking-diff.patch`: zero bytes;
  `thinking-paths-status.txt` is also empty.

## `browser/`

- `browser-root.log`: Browser workbench Node suites, including `26/26`,
  `2/2` and `41/41`.
- `browser-runtime-node.log`: Runtime Node suites, `179/179` aggregate.
- `browser-runtime-electron-packaged.log`: packaged-runtime Electron `69/69`
  and restart `8/8`.
- `browser-workbench-electron-packaged-normal.stdout.log`: packaged-runtime
  normal-sandbox workbench `85/85`.
- `browser-adjacent-node.log`: Electron guard `130/130` and source Terminal
  `21/21`.

The Browser live-preview final 120-second run and its continuous-frame video
are under [`../live-preview/`](../live-preview/README.md). The formal
packaged original-entry and trusted OS click run is under
[`../native/`](../native/README.md).
