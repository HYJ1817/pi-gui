# Browser live-preview single-flight evidence

This directory records the final 120-second Electron soak for the Browser live
preview decoder. The run passed **101/101** assertions with exit code `0`.

- node stream/preview suites: stream `169/169`, preview `95/95`
- renderer maximum concurrent JPEG decodes: `1`
- deterministic held-decode case: `maxDecodes=1` before and after release
- source identity remained stable for the complete run

The observation fix is confined to
`tests/browser-live-electron.cjs` and
`tests/fixtures/browser-live-shell.html`. In particular, the fixture no longer
counts an already-aborted `Image.decode()` lifetime after its image has fired
`error`; it keys activity by decoder identity and records the peak identity
snapshot. The original single-flight assertion remains in place.

[`live-preview-continuous.webm`](live-preview-continuous.webm) contains 140 real
preview frames, is 147,689 bytes, and has SHA-256
`d9f1ee9d154f87b6ff6ae04e4933414fd4585b264db69322c3d62d6e6d2c4290`.
[`source-identity.json`](source-identity.json) records the source hashes used by
the run.

The production decoder is byte-identical to baseline:
`public/browser-live-preview.js` SHA-256
`e72833a0808b509d1b668636967ab3fb972a05a3cf2ea2cc6bcb14d6c36879b8`.
