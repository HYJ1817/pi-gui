# Legacy settings UI cleanup visual evidence

This directory contains true-Electron before/after evidence for the legacy
settings cleanup. Electron loaded the production `public/` HTML, ES modules,
fonts, and stylesheets through the repository's offline
`tests/visual-harness.cjs`.

No jsdom is used. Pi is not started, no model is called, and the capture does
not read or write real project, conversation, or approval data.

## Result

The baseline run contains **29 screenshots** and the candidate run contains
**32 screenshots**: **61 PNGs total**, all with unique SHA-256 digests and valid
PNG signatures. There are 28 strictly paired scenarios plus one
baseline-only native fallback control and four candidate-only open-picker
states.

Both runs cover:

- Appearance (`外观与主题`), Info (`信息`), and Shortcut (`键盘快捷键`) at
  `1320x820` and `700x600`, in dark and light themes;
- every primary settings page scrolled to the bottom at `700x600` in both
  themes;
- a theme Picker, a real theme-save error, and 125% font scale;
- a shortcut conflict and the Info diagnostics error;
- the Browser settings page at narrow top and bottom positions;
- isolated Project Settings and Runtime Browser Profile controls;
- all available shared Picker open states; and
- Appearance with Electron page zoom at 125%.

The candidate applies the shared `880px` settings-card cap:

| Page | Before, 1320 CSS px | After, 1320 CSS px | Before max-width | After max-width |
| --- | ---: | ---: | --- | --- |
| Appearance | 947px | 880px | `none` | `880px` |
| Info | 760px | 880px | `760px` | `880px` |
| Shortcut | 947px | 880px | `none` | `880px` |

At `700x600`, the three cards grow from 362px to 418px as the shared settings
owner adds inline padding. No page-level horizontal overflow was measured in
either run. Appearance content height falls from 683.5px to 565.5px, and
Shortcut content height falls from 744.13px to 712.13px.

The Project Settings fixture records three native selects before and zero after.
The candidate captures the default-model, thinking, and fallback shared Pickers
open. The baseline captures its native fallback control.

The Runtime Browser Profile fixture uses the production
`createBrowserTabsToolbar`. The baseline contains a native Profile select; the
candidate contains the shared Profile Picker trigger and an open state.

Two independent evidence sets accompany these renderer captures:

- [`native/`](native/README.md) contains the real packaged
  `Pi GUI-win32-x64` original-entry Browser/Terminal run, trusted Windows
  pointer input, DXGI desktop video, and before/after native-view frames.
- [`live-preview/`](live-preview/README.md) contains the 120-second continuous
  frame-stream video and source identity used to close the P3 single-flight
  observability defect.
- [`test-results/`](test-results/README.md) retains the final passing UI and
  Browser command logs, the `ui-final-322c1224/` collab and source-scan
  evidence, machine-readable totals and the zero-byte Thinking protection
  diff.

## Rendering identity

The runtime was Electron **44.4.3** / Chromium **152.0.7977.130** on Windows
x64. Both runs recorded **0 renderer console errors** and **0 harness stderr**
entries.

Normal captures force device scale factor 1. The renderer DPR is 1, and each
PNG is 1 CSS pixel per bitmap pixel. At 125% font scale, `--font-scale` is
`1.25` while DPR remains 1, so the `700x600` PNG remains `700x600`.

At 125% Electron page zoom, the CSS viewport remains exactly `700x600`.
Electron reports zoom factor 1.25, renderer DPR 1.25, and the PNG is
`875x750`. The measured raster-to-CSS scale is 1.25 in both axes. No horizontal
overflow was recorded.

## Source identity

- Baseline commit: `6518da650cf7375fa422b41d53cc07b58aa0166a`
- Baseline `public/` tree SHA-256:
  `66235bc77fe9fd09b3606ac04fac90665b09f8d97ce10b9b0800d9977d057a8e`
- Candidate HEAD: `6518da650cf7375fa422b41d53cc07b58aa0166a` with dirty
  `public/` changes
- Candidate `public/` tree SHA-256:
  `0c29b774e9cd90443e536e00fcebfaa68cb010215f7a78f71e63495ba8692869`
- Candidate working `public/` diff SHA-256:
  `e2bbcddca874c08262db8564375a12bf586a21ae970fc6ca02715ee6727f339a`
- Baseline archive:
  `%TEMP%\pi-gui-legacy-ui-baseline-6518da650cf7375f\baseline-public.tar`
- Baseline archive SHA-256:
  `81828eb992f589f7d9b3ae2e09dec8658a062c7d23a0ca12ec936f14258b9bc6`

`summarize.cjs` recomputes the live candidate tree and diff hashes before
writing evidence. `measurements.json` records
`verifiedAgainstLiveTreeAtSummary: true` for this result. These files identify
the exact captured trees; they do not turn an older screenshot set into current
evidence.

## Fixtures and limitations

The theme error uses the production desktop theme bridge exposed by preload.
The capture driver supplies a fixed dark snapshot and rejects writes, then
selects a different theme. This renders the production `.is-error` state with
the message `主题未能保存，请重试。`.

Project Settings uses an injected offline `/api/project-config` response and a
small in-memory model catalog. Runtime Browser Profile mounts the production
toolbar module in an isolated fixture. These are real renderer/module captures,
but they are not packaged-app integration tests.

The offline Electron main process does not register every native Browser,
update, font, editor, project, or Browser Profile IPC handler. Its expected
`No handler registered` messages are therefore visible in process output. The
Browser bottom capture consequently shows the normal unavailable-permission
state; this evidence makes no claim about native handler behavior.

Not verified by the settings renderer capture itself:

- installer behavior;
- a complete native `WebContentsView` Browser composition in the settings
  capture;
- real theme persistence through the production main process;
- real Pi sessions, models, user project configuration, or approvals; and
- the full canonical `npm test` chain.

The separate `native/` run does verify the packaged portable original entry,
including native Browser visibility, hit testing and Terminal/PTY continuity.

## Artifacts

- [measurements.json](measurements.json)
- [before/report.json](before/report.json)
- [after/report.json](after/report.json)
- [capture.cjs](capture.cjs)
- [summarize.cjs](summarize.cjs)

Representative comparisons:

- Appearance: [before dark wide](before/appearance-dark-1320x820-top.png) to
  [after dark wide](after/appearance-dark-1320x820-top.png)
- Theme error: [before](before/appearance-dark-700x600-theme-storage-error.png)
  to [after](after/appearance-dark-700x600-theme-storage-error.png)
- Project native fallback:
  [before](before/project-dark-700x600-fallback-native-control.png)
- Project shared fallback:
  [after](after/project-dark-700x600-fallback-picker-open.png)
- Runtime Profile Picker:
  [after](after/runtimeProfile-dark-700x600-profile-picker-open.png)
- Browser narrow bottom:
  [after](after/browser-dark-700x600-scrolled-bottom-long-content.png)
- 125% font scale:
  [after](after/appearance-dark-700x600-font-scale-125.png)
- 125% page zoom:
  [after](after/appearance-dark-700x600-font-and-page-zoom-125.png)

## Reproduction and checks

```powershell
$repo = (Resolve-Path '.').Path
$evidence = Join-Path $repo 'docs\ui\legacy-ui-browser-cleanup-evidence'
$baselinePublic = Join-Path $env:TEMP 'pi-gui-legacy-ui-baseline-6518da650cf7375f\public'

node (Join-Path $evidence 'capture.cjs') `
  --label=before `
  --source-kind=baseline `
  --source-commit=6518da650cf7375fa422b41d53cc07b58aa0166a `
  "--public-root=$baselinePublic" `
  "--evidence=$(Join-Path $evidence 'before')"

node (Join-Path $evidence 'capture.cjs') `
  --label=after `
  --source-kind=working `
  --source-commit=6518da650cf7375fa422b41d53cc07b58aa0166a `
  "--public-root=$(Join-Path $repo 'public')" `
  "--evidence=$(Join-Path $evidence 'after')"

node (Join-Path $evidence 'summarize.cjs')
```

Observed checks:

- `node tests/settings-picker-cleanup.cjs`: **9 passed, 0 failed, 0 skipped**.
- `node tests/settings-ui-renderer-visual.cjs --require-custom-picker`: exit
  **0** in real Chrome/Chromium, including the seven shared Browser Picker
  assertions.
- Both Electron capture runs: exit **0**, **29/32** screenshots, **0** renderer
  console errors, and **0** harness stderr entries.
- `summarize.cjs`: **28 paired scenarios**, one before-only native fallback,
  four after-only picker states, live candidate hashes matched.
- PNG audit: **61/61** valid signatures and **0** duplicate hashes.
- Final source scan: **0 user-visible product native selects**; two hidden
  diagnostic mirrors remain in `public/runtime-conversation.js`, while vendor
  PDF code and comments are recorded separately.
- Final `322c1224` targeted UI/collab run: **17/17 recorded commands exit 0**;
  `test:motion` **174/174**, Thinking **90/90 + 34/34**, and
  `test:collab` exit 0. The collab Electron fixture was environment-blocked
  before startup and is retained as an unverified limitation.

No confirmed blocker remains for this targeted evidence scope. The full local
`npm test` chain was not run. The separate `native/` run covers packaged-app
acceptance for the Browser path.
