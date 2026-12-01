/* Bounded disk/replay soak for explicitly authorized real-model acceptance.
 * Copied into a fresh TEMP Git fixture, never run against real user data.
 * Twelve separate model-directed phases exercise common-dir writer fairness. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createHash } = require('node:crypto');
const root = fs.realpathSync(process.cwd());
const temp = fs.realpathSync(process.env.PI_GUI_NATIVE_FIXTURE_PARENT || os.tmpdir());
const relative = path.relative(temp, root);
if (relative.startsWith('..') || path.isAbsolute(relative) || !root.includes('pi-native-live-')) process.exit(3);
const label = process.argv[2], mode = process.argv[3], phase = Number(process.argv[4] || '1');
if (!/^[ABCDE]$/.test(label) || !['soak', 'hold'].includes(mode) || !Number.isSafeInteger(phase) || phase < 1 || phase > 12) process.exit(2);
const resultFile = 'result-' + label + '.json';
const before = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
if ((before?.phase || 0) + 1 !== phase) throw Error('invalid_phase_sequence');
const started = Date.now(), startedAt = before?.startedAt || new Date(started).toISOString();
const workloadSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
if (before && before.workloadSha256 !== workloadSha256) throw Error('workload_source_changed');
const durationMs = mode === 'soak' ? 26000 : 900000;
const file = path.join(root, 'replay-' + label + '.json');
let rounds = before?.rounds || 0, transactions = before?.transactions || 0, previous = before?.digest || 'initial';
const hash = value => createHash('sha256').update(value).digest('hex');
fs.writeFileSync('started-' + label + '.json', JSON.stringify({ version: 1, label, mode, phase, startedAt: new Date(started).toISOString(), pid: process.pid, workloadSha256 }));
function checkpoint() {
  let balance = 0;
  const entries = Array.from({ length: 128 }, (_, i) => ({ id: rounds * 128 + i, delta: ((i + rounds) % 19) - 9 }));
  for (const entry of entries) balance += entry.delta;
  fs.writeFileSync(file + '.tmp', JSON.stringify({ label, round: rounds, previous, entries, balance }));
  fs.renameSync(file + '.tmp', file);
  const read = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (read.previous !== previous || read.label !== label || read.balance !== read.entries.reduce((n, item) => n + item.delta, 0)) throw Error('replay_mismatch');
  previous = hash(JSON.stringify(read)); rounds++; transactions += entries.length;
  if (Date.now() - started < durationMs) return;
  clearInterval(timer);
  const ended = Date.now(), phaseRuntimeMs = ended - started;
  const result = { label, phase, startedAt, phaseStartedAt: new Date(started).toISOString(), endedAt: new Date(ended).toISOString(), elapsedMs: ended - Date.parse(startedAt), activeMs: (before?.activeMs || 0) + phaseRuntimeMs, phaseRuntimeMs, rounds, transactions, digest: previous, workloadSha256, verified: true };
  fs.writeFileSync(resultFile, JSON.stringify(result, null, 2) + '\n');
  console.log('PHASE_' + label + '_' + phase + '_VERIFIED ' + JSON.stringify(result));
}
const timer = setInterval(checkpoint, 200);
checkpoint();
