'use strict';
// Opt-in SEA resource benchmark. Prepare freezes source and payload in TEMP;
// run baseline before editing assets.js, then run candidate in an idle window.
// node scripts/audit-p5-assets-performance.cjs --prepare
// node scripts/audit-p5-assets-performance.cjs --run <TEMP world> baseline [samples>=30]
// node scripts/audit-p5-assets-performance.cjs --run <TEMP world> candidate [samples>=30]
// Retains the raw samples, frozen inputs and executable fixtures for review.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { promisify } = require('node:util');
const command = promisify(cp.execFile);
const ROOT = path.resolve(__dirname, '..');
const PREFIXES = ['pdfjs/standard_fonts', 'pdfjs/cmaps', 'pdfjs/worker'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const round = number => Math.round(number * 1000) / 1000;
function writeJson(file, value) { fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n'); }
function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    assert.ok(!entry.isSymbolicLink(), 'payload must contain regular files and directories');
    return entry.isDirectory() ? files(file) : [file];
  }).sort();
}
function assertWorld(value) {
  assert.ok(value && path.isAbsolute(value), 'TEMP world must be absolute');
  const world = fs.realpathSync(value), temp = fs.realpathSync(os.tmpdir());
  const relative = path.relative(temp, world);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative)
    && path.basename(world).startsWith('pi-gui-p5-assets-'), 'world must stay in its named TEMP directory');
  return world;
}
function snapshot(world, phase) {
  const source = path.join(world, phase, 'source'); fs.mkdirSync(path.join(source, 'lib'), { recursive: true });
  const digests = {};
  for (const relative of ['lib/assets.js', 'lib/secure-files-transport.js']) {
    const bytes = fs.readFileSync(path.join(ROOT, relative));
    fs.writeFileSync(path.join(source, relative), bytes, { flag: 'wx' }); digests[relative] = hash(bytes);
  }
  return { source, digests };
}
async function prepare() {
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p5-assets-'));
  const payload = path.join(world, 'payload'); fs.mkdirSync(payload);
  const assets = {}, entries = [];
  const add = (key, source) => {
    const target = path.join(payload, key), bytes = fs.readFileSync(source);
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, bytes, { flag: 'wx' });
    assets[key] = target; entries.push({ key, bytes: bytes.length, sha256: hash(bytes) });
  };
  const pdf = path.join(ROOT, 'node_modules/pdfjs-dist');
  for (const sub of ['standard_fonts', 'cmaps']) for (const file of files(path.join(pdf, sub))) {
    add('pdfjs/' + sub + '/' + path.relative(path.join(pdf, sub), file).replace(/\\/g, '/'), file);
  }
  add('pdfjs/worker/pdf.worker.mjs', path.join(pdf, 'legacy/build/pdf.worker.mjs'));
  add('secure-files/native.ps1', path.join(ROOT, 'server/secure-files-native.ps1'));
  const manifest = Buffer.from(JSON.stringify({ version: 1, entries: entries.sort((a, b) => a.key.localeCompare(b.key)) }));
  const manifestPath = path.join(payload, 'asset-manifest.json'); fs.writeFileSync(manifestPath, manifest);
  assets['asset-manifest.json'] = manifestPath;
  const baseline = snapshot(world, 'baseline');
  const metadata = { version: 1, world, createdAt: new Date().toISOString(), sourceHead: cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim(),
    runnerSha256: hash(fs.readFileSync(__filename)), node: { version: process.version, path: process.execPath, sha256: hash(fs.readFileSync(process.execPath)) },
    host: { platform: process.platform, arch: process.arch, release: os.release(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, memoryBytes: os.totalmem() },
    prefixes: PREFIXES, manifestDigest: hash(manifest), entries, assets, baseline,
    conditions: 'Sequential fresh SEA processes; application warm cache reverified each time, cold cache uses a unique empty TEMP directory. OS cache is not cleared. No Pi/model/network or user files.' };
  writeJson(path.join(world, 'state.json'), metadata);
  console.log(JSON.stringify({ world, state: path.join(world, 'state.json'), payloadFiles: entries.length, payloadBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    next: ['node scripts/audit-p5-assets-performance.cjs --run ' + JSON.stringify(world) + ' baseline 30',
      'node scripts/audit-p5-assets-performance.cjs --run ' + JSON.stringify(world) + ' candidate 30'] }, null, 2));
}
const BANNER = `var __SEA_URL__=require('node:url').pathToFileURL(__filename).href;
var __p5Counts={embeddedPayloadReads:0,embeddedPayloadBytes:0,diskVerificationBytes:0,nativeStarts:0};
var __p5Sea=require('node:sea'),__p5Get=__p5Sea.getAsset;
__p5Sea.getAsset=function(key,...args){var value=__p5Get.call(this,key,...args);if(key.startsWith('pdfjs/')){__p5Counts.embeddedPayloadReads++;__p5Counts.embeddedPayloadBytes+=value.byteLength;}return value;};
var __p5Fs=require('node:fs'),__p5Read=__p5Fs.readSync;
__p5Fs.readSync=function(...args){var size=__p5Read.apply(this,args);__p5Counts.diskVerificationBytes+=size;return size;};
var __p5Cp=require('node:child_process'),__p5Spawn=__p5Cp.spawnSync;
__p5Cp.spawnSync=function(...args){__p5Counts.nativeStarts++;return __p5Spawn.apply(this,args);};`;
async function build(world, phase, state, source) {
  const directory = path.join(world, phase), entry = path.join(directory, 'launcher.cjs');
  const esbuild = require('esbuild');
  const result = await esbuild.build({ stdin: { contents: `import { materializeDir, readAsset, isSea } from './lib/assets.js';
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto';
const started=performance.now();
try {
 const directories=${JSON.stringify(PREFIXES)}.map(prefix=>({prefix,directory:materializeDir(prefix)}));
 const materializeMs=performance.now()-started, counts={...__p5Counts};
 const manifest=JSON.parse(readAsset('asset-manifest.json').toString('utf8'));
 let verifiedFiles=0,verifiedBytes=0;
 for(const row of directories)for(const entry of manifest.entries.filter(entry=>entry.key.startsWith(row.prefix+'/'))){
  const bytes=fs.readFileSync(path.join(row.directory,entry.key.slice(row.prefix.length+1)));
  if(bytes.length!==entry.bytes||createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw Error('output_mismatch');
  verifiedFiles++;verifiedBytes+=bytes.length;
 }
 console.log(JSON.stringify({isSea:isSea(),materializeMs,...counts,verifiedFiles,verifiedBytes,maxRssKiB:process.resourceUsage().maxRSS,ok:true}));
}catch(error){console.log(JSON.stringify({ok:false,code:error.code||'fixture_failed'}));process.exitCode=1;}`,
    resolveDir: source, sourcefile: 'p5-sea-fixture.mjs' }, bundle: true, platform: 'node', format: 'cjs', target: 'node22', write: false,
    define: { 'import.meta.url': '__SEA_URL__' }, banner: { js: BANNER }, logLevel: 'silent' });
  fs.writeFileSync(entry, result.outputFiles[0].contents);
  const blob = path.join(directory, 'sea-prep.blob'), config = path.join(directory, 'sea-config.json');
  writeJson(config, { main: entry, output: blob, disableExperimentalSEAWarning: true, assets: state.assets });
  const options = { cwd: ROOT, windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 };
  await command(process.execPath, ['--experimental-sea-config', config], options);
  const exe = path.join(directory, 'P5 Assets Fixture.exe'); fs.copyFileSync(process.execPath, exe);
  await command(process.execPath, [path.join(ROOT, 'node_modules/postject/dist/cli.js'), exe, 'NODE_SEA_BLOB', blob,
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], options);
  return { exe, sha256: hash(fs.readFileSync(exe)), launcherSha256: hash(fs.readFileSync(entry)) };
}
async function launch(exe, temp) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (['TEMP', 'TMP', 'TMPDIR'].includes(key.toUpperCase())) delete env[key];
  const started = performance.now();
  const result = await command(exe, [], { env: { ...env, TEMP: temp, TMP: temp, TMPDIR: temp }, windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 });
  const processWallMs = round(performance.now() - started), sample = JSON.parse(result.stdout.trim());
  assert.equal(sample.ok, true); assert.equal(sample.isSea, true);
  return { ...sample, materializeMs: round(sample.materializeMs), processWallMs };
}
const summarize = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { count: values.length, min: sorted[0], median: round((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2), max: sorted.at(-1), mean: round(values.reduce((a, b) => a + b, 0) / values.length) };
};
async function run(worldValue, phase, countValue) {
  const world = assertWorld(worldValue), count = Number(countValue || 30);
  assert.ok(['baseline', 'candidate'].includes(phase)); assert.ok(Number.isSafeInteger(count) && count >= 30, 'at least 30 independent samples required');
  const state = JSON.parse(fs.readFileSync(path.join(world, 'state.json'), 'utf8'));
  assert.equal(state.version, 1); assert.equal(hash(fs.readFileSync(process.execPath)), state.node.sha256, 'same Node executable required');
  assert.equal(hash(fs.readFileSync(__filename)), state.runnerSha256, 'same frozen benchmark runner required');
  for (const entry of state.entries) assert.equal(hash(fs.readFileSync(state.assets[entry.key])), entry.sha256, 'frozen payload changed');
  let source = state.baseline;
  if (phase === 'candidate') {
    assert.ok(fs.existsSync(path.join(world, 'baseline-results.json')), 'freeze measured baseline before candidate');
    assert.equal(hash(fs.readFileSync(path.join(ROOT, 'server/secure-files-native.ps1'))), state.entries.find(entry => entry.key === 'secure-files/native.ps1').sha256, 'native writer must be unchanged');
    source = snapshot(world, phase);
    assert.equal(source.digests['lib/secure-files-transport.js'], state.baseline.digests['lib/secure-files-transport.js'], 'transport must be unchanged');
  } else for (const [relative, digest] of Object.entries(source.digests)) assert.equal(hash(fs.readFileSync(path.join(source.source, relative))), digest);
  const output = path.join(world, phase + '-results.json'); assert.ok(!fs.existsSync(output), 'do not overwrite existing raw evidence');
  const executable = await build(world, phase, state, source.source);
  const report = { version: 1, phase, startedAt: new Date().toISOString(), conditions: state.conditions, samplesPerState: count,
    sourceDigests: source.digests, executable, manifestDigest: state.manifestDigest, samples: [] };
  writeJson(output, report);
  const phaseCache = path.join(world, phase, 'caches'), warm = path.join(phaseCache, 'warm'); fs.mkdirSync(warm, { recursive: true });
  const prime = await launch(executable.exe, warm); assert.equal(prime.nativeStarts, PREFIXES.length); report.warmPrime = prime; writeJson(output, report);
  for (const cacheState of ['warm', 'cold']) for (let index = 0; index < count; index++) {
    const temp = cacheState === 'warm' ? warm : path.join(phaseCache, 'cold-' + index);
    if (cacheState === 'cold') fs.mkdirSync(temp);
    const sample = await launch(executable.exe, temp);
    assert.equal(sample.nativeStarts, cacheState === 'warm' ? 0 : PREFIXES.length);
    assert.equal(sample.verifiedFiles, state.entries.length - 1);
    assert.equal(sample.verifiedBytes, state.entries.filter(entry => entry.key.startsWith('pdfjs/')).reduce((sum, entry) => sum + entry.bytes, 0));
    report.samples.push({ index, cacheState, ...sample }); writeJson(output, report);
    console.log(phase + ' ' + cacheState + ' ' + (index + 1) + '/' + count + ': ' + sample.materializeMs + ' ms');
  }
  report.completedAt = new Date().toISOString(); report.summary = {};
  for (const cacheState of ['warm', 'cold']) {
    const rows = report.samples.filter(sample => sample.cacheState === cacheState);
    report.summary[cacheState] = Object.fromEntries(['materializeMs', 'processWallMs', 'embeddedPayloadReads', 'embeddedPayloadBytes', 'diskVerificationBytes', 'nativeStarts', 'maxRssKiB']
      .map(metric => [metric, summarize(rows.map(row => row[metric]))]));
  }
  writeJson(output, report); console.log(JSON.stringify({ output, summary: report.summary }, null, 2));
}
async function main() {
  if (process.argv[2] === '--prepare') return prepare();
  if (process.argv[2] === '--run') return run(process.argv[3], process.argv[4], process.argv[5]);
  throw Error('Use --prepare or --run <TEMP world> baseline|candidate [samples>=30]');
}
main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
