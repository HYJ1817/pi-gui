// Opt-in test preload. Observes the unchanged production server using bounded,
// structural IPC diagnostics. Never record paths, arguments, IDs or payloads.
const cp = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');

const TYPE = 'fixture-native-timeline';
const MAX_EVENTS = 256;
const MAX_PARSE_BYTES = 64 * 1024;
const OPS = new Set(['capture', 'list', 'read', 'readMany', 'write', 'move', 'remove', 'mutate', 'ensureDir']);
const ROUTES = new Set(['/api/health', '/api/events', '/api/runtime-sessions', '/api/html-artifacts/read', '/hello']);
const begin = performance.now();
let sent = 0, dropped = false, nextChild = 0, nextRequest = 0, lastTick = begin, maxLoopGapMs = 0;

function observe(kind, fields = {}) {
  if (!process.connected || typeof process.send !== 'function' || dropped) return;
  // Leave the final slot for an explicit capacity marker. A diagnostic flood
  // cannot create an unbounded IPC queue, output, or retained event history.
  if (++sent >= MAX_EVENTS) { dropped = true; kind = 'capacity'; fields = { limit: MAX_EVENTS }; }
  const event = { ms: Math.round((performance.now() - begin) * 1000) / 1000, kind,
    ...fields, maxLoopGapMs: Math.round(maxLoopGapMs * 1000) / 1000 };
  try { process.send({ type: TYPE, event }, () => {}); } catch { /* Diagnostics never change the observed operation. */ }
}
function classify(command, args) {
  const name = typeof command === 'string' ? path.basename(command).toLowerCase() : '';
  if (name === 'powershell.exe') {
    const flags = Array.isArray(args) ? args.map(x => typeof x === 'string' ? x.toLowerCase() : '') : [];
    const index = flags.indexOf('-encodedcommand');
    const encoded = index < 0 ? null : args[index + 1];
    if (typeof encoded === 'string' && encoded.length <= MAX_PARSE_BYTES) {
      const bootstrap = Buffer.from(encoded, 'base64').toString('utf16le');
      if (bootstrap.includes('FromBase64String($l)') && bootstrap.includes('$h -cne')) return 'secure-native';
    }
    return 'powershell-other';
  }
  if (name === 'git' || name === 'git.exe') return 'git';
  if (name === 'node' || name === 'node.exe') return 'node';
  return 'other';
}
function inputShape(data) {
  const size = Buffer.isBuffer(data) ? data.length : typeof data === 'string' ? Buffer.byteLength(data) : 0;
  if (!size || size > MAX_PARSE_BYTES) return null;
  try {
    const value = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : data);
    const request = value?.request || value;
    if (!OPS.has(request?.op)) return null;
    return { op: request.op, pathKind: request.path === '.' ? 'root' : 'leaf' };
  } catch { return null; }
}
function byteLength(value) { return typeof value === 'string' ? Buffer.byteLength(value) : Buffer.isBuffer(value) ? value.length : 0; }

const spawn = cp.spawn;
cp.spawn = function(command, args, options) {
  const childNumber = ++nextChild, category = classify(command, args);
  observe('spawn', { child: childNumber, category });
  let child;
  try { child = spawn.apply(this, arguments); }
  catch (error) { observe('spawn-throw', { child: childNumber, category }); throw error; }
  let stdoutBytes = 0, stderrBytes = 0, firstOutput = false;
  if (category === 'secure-native' && child.stdin) {
    const write = child.stdin.write;
    child.stdin.write = function(data) {
      const shape = inputShape(data);
      if (shape) observe('native-request', { child: childNumber, request: ++nextRequest, ...shape });
      return write.apply(this, arguments);
    };
  }
  child.stdout?.on('data', data => {
    const bytes = byteLength(data); stdoutBytes += bytes;
    if (!firstOutput || category === 'secure-native') {
      observe(firstOutput ? 'stdout' : 'first-output', { child: childNumber, bytes }); firstOutput = true;
    }
  });
  child.stderr?.on('data', data => {
    const bytes = byteLength(data); stderrBytes += bytes;
    observe('stderr', { child: childNumber, bytes, stderrBytes });
  });
  child.on('close', (code, signal) => observe('close', { child: childNumber,
    code: Number.isInteger(code) ? code : null, signalled: Boolean(signal), stdoutBytes, stderrBytes }));
  return child;
};

const spawnSync = cp.spawnSync;
cp.spawnSync = function(command, args, options) {
  const childNumber = ++nextChild, category = classify(command, args), started = performance.now();
  observe('spawn-sync', { child: childNumber, category });
  try {
    const result = spawnSync.apply(this, arguments);
    observe('sync-result', { child: childNumber, durationMs: Math.round((performance.now() - started) * 1000) / 1000,
      code: Number.isInteger(result.status) ? result.status : null, error: Boolean(result.error),
      stdoutBytes: byteLength(result.stdout), stderrBytes: byteLength(result.stderr) });
    return result;
  } catch (error) { observe('sync-throw', { child: childNumber }); throw error; }
};
syncBuiltinESMExports();

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function(name, ...args) {
  if (name === 'request') {
    const [req, res] = args, candidate = typeof req.url === 'string' ? req.url.split('?', 1)[0] : '';
    const route = ROUTES.has(candidate) ? candidate : 'other';
    const method = ['GET', 'POST'].includes(req.method) ? req.method : 'other', started = performance.now();
    observe('http', { route, method });
    res.once('finish', () => observe('http-finish', { route, method, status: res.statusCode,
      durationMs: Math.round((performance.now() - started) * 1000) / 1000 }));
  }
  return emit.call(this, name, ...args);
};
const tick = setInterval(() => {
  const now = performance.now(), gap = now - lastTick; lastTick = now;
  maxLoopGapMs = Math.max(maxLoopGapMs, gap);
  if (gap > 250) observe('loop-gap', { gapMs: Math.round(gap * 1000) / 1000 });
}, 100);
tick.unref();
observe('loaded');
