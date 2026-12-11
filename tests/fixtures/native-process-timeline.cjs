// Opt-in test preload. Observes the production server using bounded structural
// IPC diagnostics. Explicit diagnostic runs can additionally request fixed stage
// markers. Normal integration runs keep the original bootstrap/helper bytes.
// Never record paths, arguments, IDs or payloads.
const cp = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { syncBuiltinESMExports } = require('node:module');

const TYPE = 'fixture-native-timeline';
const MAX_EVENTS = 256;
const MAX_PARSE_BYTES = 64 * 1024;
const MAX_NATIVE_STAGES = 32;
const NATIVE_STAGES = new Set(['bootstrap', 'script-read', 'helper-decode', 'digest-verified',
  'helper-enter', 'module-import-start', 'module-import-end', 'compile-start', 'compile-end',
  'read-start', 'read-end', 'run-end']);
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

function nativeStageArguments(args) {
  // Transform only the complete known bootstrap and helper shape. An unknown
  // revision runs its original command, rather than a partially changed script.
  // The original digest still validates the original bytes received on stdin;
  // fixed PS statements are inserted only after that successful comparison.
  try {
    const index = args.findIndex(value => typeof value === 'string' && value.toLowerCase() === '-encodedcommand');
    const command = Buffer.from(args[index + 1], 'base64').toString('utf16le');
    const digest = /\$h -cne '([a-f0-9]{64})'/.exec(command)?.[1];
    if (!digest) return null;
    const expected = `$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$l=[Console]::In.ReadLine();if($null -eq $l){exit 2};$b=[Convert]::FromBase64String($l);$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','').ToLowerInvariant();if($h -cne '${digest}'){exit 2};& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($b)))`;
    if (command !== expected) return null;
    const helper = fs.readFileSync(path.resolve(__dirname, '../../server/secure-files-native.ps1'));
    if (createHash('sha256').update(helper).digest('hex') !== digest) return null;
    const source = helper.toString('utf8'), eol = source.includes('\r\n') ? '\r\n' : '\n';
    const marker = name => `Write-PiGuiFixtureNativeStage '${name}'`;
    const replacements = [
      ['Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1"',
        `${marker('module-import-start')}${eol}Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1"${eol}${marker('module-import-end')}`],
      ['Add-Type -ReferencedAssemblies System.Web.Extensions -TypeDefinition @\'',
        `${marker('compile-start')}${eol}Add-Type -ReferencedAssemblies System.Web.Extensions -TypeDefinition @'`],
      [`'@${eol}${eol}while ($true) {`, `'@${eol}${marker('compile-end')}${eol}${eol}while ($true) {`],
      ['  try { $line = [SecureFilesNative]::ReadInput() } catch { break }',
        `  ${marker('read-start')}${eol}  try { $line = [SecureFilesNative]::ReadInput(); ${marker('read-end')} } catch { break }`],
      ['  $response = [SecureFilesNative]::RunLine($line)',
        `  $response = [SecureFilesNative]::RunLine($line); ${marker('run-end')}`],
    ];
    for (const [before] of replacements) if (source.split(before).length !== 2) return null;
    const literal = value => `'${value.replaceAll("'", "''")}'`;
    const stageFunction = `$global:PiGuiFixtureNativeStageCount=0;function global:Write-PiGuiFixtureNativeStage { param([string]$Stage) if($global:PiGuiFixtureNativeStageCount -lt ${MAX_NATIVE_STAGES}){$global:PiGuiFixtureNativeStageCount++;try{[Console]::Error.WriteLine('PI_GUI_NATIVE_STAGE '+$Stage)}catch{}}};`;
    let changed = command.replace("$ErrorActionPreference='Stop';", `$ErrorActionPreference='Stop';${stageFunction}${marker('bootstrap')};`)
      .replace('$l=[Console]::In.ReadLine();', `$l=[Console]::In.ReadLine();${marker('script-read')};`)
      .replace('$b=[Convert]::FromBase64String($l);', `$b=[Convert]::FromBase64String($l);${marker('helper-decode')};`);
    const transform = `$PiGuiFixtureNativeSource=[Text.Encoding]::UTF8.GetString($b);${replacements.map(([before, after]) => `$PiGuiFixtureNativeSource=$PiGuiFixtureNativeSource.Replace(${literal(before)},${literal(after)});`).join('')}$PiGuiFixtureNativeSource=${literal(marker('helper-enter') + eol)}+$PiGuiFixtureNativeSource;`;
    changed = changed.replace(';& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($b)))',
      `;${marker('digest-verified')};${transform}& ([ScriptBlock]::Create($PiGuiFixtureNativeSource))`);
    const result = [...args]; result[index + 1] = Buffer.from(changed, 'utf16le').toString('base64');
    return result;
  } catch { return null; }
}

function nativeStageReader(childNumber) {
  let line = '', oversized = false, count = 0;
  return data => {
    if (count >= MAX_NATIVE_STAGES) return;
    // Do not accumulate arbitrary stderr or parse its XML/body. A fixed marker
    // is shorter than 96 ASCII bytes and can be split across pipe chunks.
    for (const byte of Buffer.isBuffer(data) ? data : Buffer.from(data)) {
      if (byte === 10) {
        const candidate = line.endsWith('\r') ? line.slice(0, -1) : line;
        if (!oversized && candidate.startsWith('PI_GUI_NATIVE_STAGE ')) {
          const stage = candidate.slice(20);
          if (NATIVE_STAGES.has(stage) && count++ < MAX_NATIVE_STAGES) observe('native-stage', { child: childNumber, stage });
        }
        line = ''; oversized = false;
        if (count >= MAX_NATIVE_STAGES) return;
      } else if (!oversized) {
        if (line.length >= 96 || byte > 127) { line = ''; oversized = true; }
        else line += String.fromCharCode(byte);
      }
    }
  };
}

const spawn = cp.spawn;
cp.spawn = function(command, args, options) {
  const childNumber = ++nextChild, category = classify(command, args);
  observe('spawn', { child: childNumber, category });
  const call = Array.from(arguments);
  if (category === 'secure-native') {
    const stages = process.env.PI_GUI_NATIVE_TIMELINE_STAGES === '1';
    const instrumented = stages ? nativeStageArguments(args) : null;
    if (instrumented) {
      call[1] = instrumented;
      observe('native-diagnostic-ready', { child: childNumber, stages: true });
    }
    else if (stages) observe('native-diagnostic-unavailable', { child: childNumber });
    else observe('native-diagnostic-ready', { child: childNumber, stages: false });
  }
  let child;
  try { child = spawn.apply(this, call); }
  catch (error) { observe('spawn-throw', { child: childNumber, category }); throw error; }
  child.once('spawn', () => observe('spawned', { child: childNumber, category }));
  child.once('error', () => observe('spawn-error', { child: childNumber, category }));
  let stdoutBytes = 0, stderrBytes = 0, firstOutput = false;
  if (category === 'secure-native' && child.stdin) {
    const write = child.stdin.write;
    let writes = 0;
    child.stdin.write = function(data) {
      const shape = inputShape(data);
      if (shape) observe('native-request', { child: childNumber, request: ++nextRequest, ...shape });
      const input = shape ? 'request' : writes === 0 ? 'helper' : 'other', ordinal = ++writes;
      const writeArgs = Array.from(arguments), slot = typeof writeArgs[1] === 'function' ? 1 : 2;
      const callback = typeof writeArgs[slot] === 'function' ? writeArgs[slot] : null;
      writeArgs[slot] = function(error) {
        'use strict';
        observe('native-input-complete', { child: childNumber, input, ordinal, error: Boolean(error) });
        if (callback) return callback.apply(this, arguments);
      };
      try {
        const accepted = write.apply(this, writeArgs);
        observe('native-input-write', { child: childNumber, input, ordinal, bytes: byteLength(data), accepted });
        return accepted;
      } catch (error) {
        observe('native-input-throw', { child: childNumber, input, ordinal });
        throw error;
      }
    };
    child.stdin.on('drain', () => observe('native-input-drain', { child: childNumber }));
  }
  child.stdout?.on('data', data => {
    const bytes = byteLength(data); stdoutBytes += bytes;
    if (!firstOutput || category === 'secure-native') {
      observe(firstOutput ? 'stdout' : 'first-output', { child: childNumber, bytes }); firstOutput = true;
    }
  });
  const stages = category === 'secure-native' ? nativeStageReader(childNumber) : null;
  child.stderr?.on('data', data => {
    const bytes = byteLength(data); stderrBytes += bytes;
    stages?.(data);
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
