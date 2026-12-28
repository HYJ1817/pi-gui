'use strict';
// Optional compact export from two local runs. Never writes to the checkout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const hash = data => createHash('sha256').update(data).digest('hex');
const temp = fs.realpathSync(os.tmpdir());
const output = path.join(require('./test-temp.cjs').testTemp('pi-quota-selection-', { evidence: true }), 'evidence');
fs.mkdirSync(output);

const pairs = ['runtime-1320-light-beta-sent', 'classic-700-dark-disconnect-offline'];
const selected = [...pairs, 'runtime-700-light-old-first', 'runtime-700-dark-race-finished', 'runtime-1320-dark-failed',
  'classic-700-dark-auth_error', 'classic-700-dark-tip-balance', 'classic-1320-light-stats-confirmed',
  'classic-1320-light-stats-offline', 'runtime-700-light-timeout'];
function summarize(folder, archive) {
  assert.match(folder, /^pi-quota-render-[a-zA-Z0-9]{6}$/);
  const read = name => {
    const file = path.join(temp, folder, name);
    assert.equal(fs.realpathSync(file), file);
    return fs.readFileSync(file);
  };
  const raw = read('report.json');
  const report = JSON.parse(raw);
  const { created, head, platform, electron, chrome, sandboxed, disposed, blocked, errors, passed, cases, sources } = report;
  assert.ok(sandboxed && disposed && !blocked && !errors.length && !report.failure);
  assert.equal(report.archive, archive);
  assert.equal(passed, !archive);
  assert.equal(cases.length, 8);
  const prefix = archive ? 'before' : 'after';
  const images = {};
  for (const name of archive ? pairs : selected) {
    const screenshot = name + '.png';
    assert.ok(cases.some(c => [...c.observations, ...c.surfaces || []].some(s => s.screenshot === screenshot)));
    const png = read(path.join('evidence', screenshot));
    const target = prefix + '-' + screenshot;
    fs.writeFileSync(path.join(output, target), png, { flag: 'wx' });
    images[target] = hash(png);
  }
  const picked = Object.entries(sources).filter(([name]) => !name.startsWith('public/') ||
    /^public\/(index\.html|app-shell\.css|styles\.css|(api|app|usage|rpc|runtime-models|runtime-state|runtime-recovery)\.js)$/.test(name));
  const sum = get => cases.reduce((n, c) => n + get(c), 0);
  const summary = { created, head, archive, platform, electron, chrome, sandboxed, disposed, blocked, errors, passed,
    checks: sum(c => c.checks), failed: sum(c => c.failures.length), queries: sum(c => c.requests.length),
    rawSHA256: hash(raw), loadedFiles: Object.keys(sources).length, sourcesSHA256: Object.fromEntries(picked), images,
    requestColumns: ['stage', 'method', 'provider', 'model', 'context', 'force', 'fixture', 'returnOrder', 'abortedBeforeReturn'],
    observationColumns: ['name', 'quota', 'queries', 'get_state', 'model', 'epoch', 'transport', 'open', 'focus', 'focusVisible', 'button'],
    cases: cases.map(c => {
      const { css, ...actual } = c.actual;
      const observations = c.observations;
      return { id: c.id, actual, checks: c.checks, failures: c.failures, timeoutMs: c.timeoutMs,
        trustedInputs: c.inputs.filter(e => e.trusted).length, untrustedInputs: c.inputs.filter(e => !e.trusted).length,
        maxOverflow: Math.max(...observations.map(o => o.overflow)),
        layoutFailures: observations.filter(o => o.open && (!o.shown || !o.fits)).map(o => o.name),
        costs: [...new Set(observations.map(o => o.cost))],
        styles: c.styles,
        requests: c.requests.map(q => [q.stage, q.method, q.providerId, q.model, q.context, q.force, q.result, q.returnOrder, q.abortedBeforeReturn]),
        observations: observations.map(o => [o.name, o.quota, o.requests, o.reads, o.model, o.epoch,
          o.recovering ? 'recovering' : o.online ? 'online' : 'offline', o.open, o.focus, o.focusVisible,
          !o.refresh || !o.open || o.refresh.hidden ? null : o.refresh.disabled ? 'disabled' : o.refresh.label]),
        surfaces: c.surfaces?.map(({ name, open, text, focused, visible, inside, stats }) => ({ name, open, text, focused, visible, inside, stats })),
      };
    }) };
  // Keep small tabular arrays on one line per recorded point.
  const json = JSON.stringify(summary, null, 2).replace(/\[\n( +(?:true|false|null|\d+|"[^"\n]*"),?\n)+ +\]/g, a => JSON.stringify(JSON.parse(a)));
  assert.deepEqual(JSON.parse(json), JSON.parse(JSON.stringify(summary)));
  fs.writeFileSync(path.join(output, prefix + '.json'), json + '\n', { flag: 'wx' });
  console.log(prefix, summary.checks, summary.failed, summary.queries);
}
summarize(process.argv[2], true);
summarize(process.argv[3], false);
console.log(output);
