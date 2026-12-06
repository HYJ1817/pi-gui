# Packaged native Browser/Terminal evidence

This directory is copied byte-for-byte from the final packaged native run for
R1. The tested entry was the portable original executable:

`dist-app/Pi GUI-win32-x64/Pi GUI.exe`

The executable was 246,324,736 bytes with SHA-256
`af72f1525f37dc1d09a76834c7645a5684f6ae5937fb95991176b39d5c3ade6d`.
The packaged `public/` tree contained 740 files, 44,713,318 bytes and had
SHA-256 `ef89e2db6e7800b0a0cdbcc011d23a32d96402b346c9c1138e04867c854dad22`;
the tracked source and packaged Browser runtime files matched.

The final run passed **28/28** checks:

- the hidden Browser rejected the real trusted Windows click:
  before `[0,1,0,0]`, after `[0,0,0,0]`;
- the hidden Browser DOM rectangle was `0x0`, while Terminal remained the
  active Surface;
- three Browser → Terminal → Browser rounds retained the same xterm and PTY;
- four Browser tabs retained the same WebContents/document, URL, form values,
  selection, scroll position, history and advancing JavaScript counters;
- the PTY marker stream remained continuous; and
- all owned processes exited.

The comparison video is
[`native-desktop-before.mp4`](native-desktop-before.mp4)
(611,315 bytes, SHA-256
`ff6dab76d3744074325a544ef79bbe68141828c985fc7665f4664594d9479efe`).
The final DXGI capture is
[`native-desktop-after.mp4`](native-desktop-after.mp4)
(573,805 bytes, SHA-256
`4677ec3caedadb3e7533cb002199cb20ae7f53fd5f44ad65c9f47819a8879369`);
the hidden click occurs at 4.57 seconds.

Key still images:

- [hidden Browser before/after](native-hidden-before-after.png)
- [desktop frame before hidden click](desktop-hidden-click-before-6s.png)
- [desktop frame after hidden click](desktop-hidden-click-after-4.57s.png)
- [first Terminal marker](native-terminal-first-marker.png)
- [Terminal after Browser round trips](native-terminal-after-switches.png)
- [final native Browser](native-browser-final.png)

Machine-readable evidence:

- [`report.json`](report.json), SHA-256
  `f04213f9cc19b0978a9c1c14bffcdd9cedafd6ae6b988bce02f2cc7279835230`
- [`before-report.json`](before-report.json)
- [`native-evidence-summary.json`](native-evidence-summary.json)
- [`hashes.json`](hashes.json)
- [`workbench-packaged-normal-results.json`](workbench-packaged-normal-results.json):
  normal-sandbox packaged-runtime fixture, `85/85`, including two independent
  Terminal PTYs
- [`runtime-packaged-electron.log`](runtime-packaged-electron.log):
  packaged-runtime Browser scenarios `69/69` and restart persistence `8/8`

The committed [`native-driver.cjs`](native-driver.cjs) and
[`native-input.ps1`](native-input.ps1) document the local Windows capture and
trusted pointer path. They are evidence utilities and are not part of the
product test chain.

The formal run covers one workspace session, four Browser tabs and one PTY.
The separate normal-sandbox packaged workbench fixture covers two Runtime
Browser owners and two simultaneous Terminal PTYs, including native
hide/restore and identity retention. A/B switching, modal/menu occlusion,
window resizing, zoom and multi-tab races are in the Electron workbench test.

Limitations: this is the portable `dist-app` original entry, not an NSIS
installation. DXGI is cropped to the owned packaged window; desktop pixels
immediately outside the client area can remain visible. The final run's CDP
`Browser.close` teardown returned `1` after all 28 product assertions and the
owned application process had exited successfully.
