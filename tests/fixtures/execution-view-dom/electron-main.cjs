'use strict';
/* Electron main for the execution-view DOM ordering regression suite.
 * Launched by tests/execution-view-dom-ordering.cjs with `--no-sandbox`:
 * the suite pins down Chromium's Element.moveBefore semantics, not the app's
 * sandbox posture (that is covered by the packaged acceptance). One hidden
 * window runs every requested suite back to back; each suite's aggregate is
 * emitted as a single `SUITE:<json>` line on stdout for the parent runner. */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { makeCases } = require('./scenarios.cjs');
const root = path.resolve(__dirname, '../../..');
/* Sandboxed renderer processes run at low integrity on Windows: the parent
 * runner prepares the scratch directory AND lowers its integrity level
 * (icacls /setintegritylevel (OI)(CI)L, the repo's established pattern), then
 * passes it in. Without the ACL the cache writes die with EPERM. */
const scratchArg = process.argv.find(value => value.startsWith('--scratch='));
if (!scratchArg) { console.error('missing --scratch='); app.exit(2); }
const scratch = path.resolve(scratchArg.slice('--scratch='.length));
for (const key of ['userData', 'sessionData']) app.setPath(key, path.join(scratch, key));
app.disableHardwareAcceleration();
const sourceFiles = ['public/execution-timeline-view.js', 'public/conversation-work-log.js', 'public/runtime-conversation.js'];
const digests = Object.fromEntries(sourceFiles.map(p => [p, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex')]));
/* suiteSpec: comma list of `name[:offset[:limit]]`. */
const suiteSpec = process.argv.find(value => value.startsWith('--suites='));
if (!suiteSpec) { console.error('missing --suites='); app.exit(2); }
const suites = suiteSpec.slice('--suites='.length).split(',').map(part => {
  const [name, offset = '0', limit = '100000'] = part.split(':');
  return { name, offset: Number(offset), limit: Number(limit) };
});
const deadline = setTimeout(() => { console.error('execution-view-dom harness deadline exceeded'); app.exit(2); }, 570000);
deadline.unref();
async function send(data) {
  if (!process.stdout.write('SUITE:' + JSON.stringify(data) + '\n')) await once(process.stdout, 'drain');
}
app.whenReady().then(async () => {
  const started = Date.now();
  const nativeErrors = [];
  const win = new BrowserWindow({ show: false, width: 900, height: 700,
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'exec-view-dom' } });
  win.webContents.on('render-process-gone', (_, detail) => nativeErrors.push({ type: 'render-process-gone', detail }));
  await win.loadFile(path.join(__dirname, 'shell.html'));
  const moduleUrl = pathToFileURL(path.join(__dirname, 'renderer.mjs')).href;
  const capabilities = await win.webContents.executeJavaScript(`import(${JSON.stringify(moduleUrl)}).then(m => { window.execViewDom = m; return m.capabilities(); })`);
  if (!capabilities.moveBefore) {
    await send({ fatal: 'chromium_without_moveBefore', capabilities });
    win.destroy(); clearTimeout(deadline); app.exit(2); return;
  }
  for (const { name, offset, limit } of suites) {
    const suiteStarted = Date.now();
    const selected = makeCases(name).slice(offset, offset + limit);
    const summaries = [];
    for (let index = 0; index < selected.length; index += 5) {
      const batch = selected.slice(index, index + 5);
      const result = await win.webContents.executeJavaScript(`window.execViewDom.runBatch(${JSON.stringify(batch)})`);
      summaries.push(...result.summaries);
      for (const record of result.records) {
        if (record.error && !record.spec?.poison) {
          fs.writeFileSync(path.join(scratch, 'first-unexpected-failure.json'), JSON.stringify({ suite: name, record }, null, 2));
        }
      }
    }
    const report = { suite: name, cases: summaries.length, updates: summaries.reduce((n, s) => n + s.updates, 0),
      actions: summaries.reduce((n, s) => n + s.actions, 0), moves: summaries.reduce((n, s) => n + s.moves, 0),
      crossParentMoves: summaries.reduce((n, s) => n + s.crossParentMoves, 0),
      invariantChecks: summaries.reduce((n, s) => n + (s.invariantChecks || 0), 0),
      structuralOverlaps: summaries.reduce((n, s) => n + (s.structuralOverlaps?.length || 0), 0),
      releaseErrors: summaries.filter(s => s.releaseError).length,
      errors: summaries.filter(s => s.error).map(s => ({ id: s.id, positiveControl: s.positiveControl,
        name: s.error.name, message: s.error.message, atRemoveRows: /removeRows/.test(s.error.stack || '') })),
      positiveControlsCovered: summaries.filter(s => s.positiveControl).length,
      positiveControlTripwires: summaries.filter(s => s.positiveControl && (s.forensicTripwires || 0) > 0).length,
      unexpectedTripwires: summaries.filter(s => !s.positiveControl && (s.forensicTripwires || 0) > 0)
        .map(s => ({ id: s.id, count: s.forensicTripwires })),
      legality: name === 'native' ? summaries.map(s => ({ id: s.id, sameRoot: s.before?.sameRoot === true, errored: Boolean(s.error) })) : undefined,
      elapsedMs: Date.now() - suiteStarted };
    await send(report);
  }
  await send({ done: true, versions: { electron: process.versions.electron, chrome: process.versions.chrome },
    sourceSha256: digests, nativeErrors, elapsedMs: Date.now() - started });
  win.destroy(); clearTimeout(deadline);
  /* Cleanup belongs to the parent runner: this process can be medium-integrity
   * while the directory is low, and rmSync across integrity levels is EPERM. */
  app.exit(0);
}).catch(error => { console.error(error.stack); clearTimeout(deadline); app.exit(2); });
