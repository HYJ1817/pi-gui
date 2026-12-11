'use strict';
// Opt-in supplemental counters, never a latency benchmark or production helper.
// Reuse the exact source/fixtures/response hashes of a P5 session report:
// node scripts/audit-p5-file-io.cjs --reference-report <TEMP baseline-30.json> --out <TEMP baseline-file-io.json>
// Repeat with the candidate reference report. --source may explicitly name that
// report's source; --scales selects existing cells; --samples defaults to 1.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { pathToFileURL } = require('node:url');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const SITES = ['ContentHash', 'Bytes', 'WindowBytes', 'CopyBytes'];
const FIELDS = ['attempts', 'succeeded', 'completedBytes', 'failed', 'cancelled', 'pendingInitiations', 'nonDiskHandles', 'unresolved'];
const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };

function tempPath(value, mustExist = true) {
  const base = path.resolve(os.tmpdir()), absolute = path.resolve(value), relative = path.relative(base, absolute);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'fixture/evidence must be a child of TEMP');
  let current = base;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (fs.existsSync(current)) assert.equal(fs.lstatSync(current).isSymbolicLink(), false, 'TEMP components must not be links');
    else { assert.equal(current, absolute, 'TEMP parent must exist'); assert.equal(mustExist, false, 'TEMP input must exist'); }
  }
  const real = path.relative(fs.realpathSync(base), fs.realpathSync(mustExist ? absolute : path.dirname(absolute)));
  assert.ok(!real.startsWith('..') && !path.isAbsolute(real), 'resolved path must remain in TEMP');
  return absolute;
}
function isWithin(base, value) {
  const relative = path.relative(base, path.resolve(value));
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}
function replaceOnce(text, before, after) {
  assert.equal(text.split(before).length - 1, 1, 'unsupported native source anchor: ' + before.slice(0, 100));
  return text.replace(before, after);
}

// Deliberately exact source anchors: changed native code must be reviewed before
// the measurement is adapted. Original ReadFile arguments, cancellation, oplock,
// terminal checks, buffers and exception codes are retained. GetFileType is done
// BEFORE ReadFile; errors are saved immediately after the original native call.
function instrumentNative(bytes, nonce) {
  assert.match(nonce, /^[a-f0-9]{32}$/);
  const original = bytes.toString('utf8'), newline = original.includes('\r\n') ? '\r\n' : '\n';
  let text = original.replace(/\r\n/g, '\n');
  assert.equal((text.match(/\bReadFile\(/g) || []).length, 4, 'one declaration and three synchronous read sites');
  assert.equal((text.match(/\bReadFileOverlapped\(/g) || []).length, 2, 'one declaration and one overlapped read site');
  const audit = String.raw`
  // Measurement-only, counters contain no paths, witness values or file bytes.
  sealed class P5ReadAudit {
    public long[,] Counts=new long[4,8];
    public Dictionary<IntPtr,int> Pending=new Dictionary<IntPtr,int>();
    public Dictionary<string,long> Errors=new Dictionary<string,long>();
  }
  [ThreadStatic] static P5ReadAudit p5Audit;
  static int P5StartRead(SafeFileHandle handle,int site) {
    if(p5Audit==null)throw new InvalidOperationException("p5_audit_missing_request");
    if(GetFileType(handle)!=1){p5Audit.Counts[site,6]++;return -1;}
    p5Audit.Counts[site,0]++;return site;
  }
  static void P5CompleteRead(int site,bool ok,int error,uint bytes) {
    if(site<0)return;
    if(ok){p5Audit.Counts[site,1]++;p5Audit.Counts[site,2]+=bytes;}
    else {
      p5Audit.Counts[site,error==995?4:3]++;
      string key=site.ToString(System.Globalization.CultureInfo.InvariantCulture)+":"+error.ToString(System.Globalization.CultureInfo.InvariantCulture);
      long count;p5Audit.Errors.TryGetValue(key,out count);p5Audit.Errors[key]=count+1;
    }
  }
  static void P5PendingRead(IntPtr ov,int site) {
    if(site<0)return;
    p5Audit.Counts[site,5]++;p5Audit.Pending.Add(ov,site);
  }
  static void P5CompletePending(IntPtr ov,bool ok,int error,uint bytes) {
    int site;if(p5Audit==null||!p5Audit.Pending.TryGetValue(ov,out site))return;
    p5Audit.Pending.Remove(ov);P5CompleteRead(site,ok,error,bytes);
  }
  static void P5EmitReadAudit(string id) {
    var audit=p5Audit;p5Audit=null;if(audit==null)return;
    foreach(int site in audit.Pending.Values)audit.Counts[site,7]++;
    var sites=new List<object>();
    for(int site=0;site<4;site++){var values=new long[8];for(int field=0;field<8;field++)values[field]=audit.Counts[site,field];sites.Add(values);}
    var json=new JavaScriptSerializer();
    Console.Error.WriteLine("P5FILEIO_${nonce}:"+json.Serialize(new Dictionary<string,object>{{"id",id},{"sites",sites},{"errors",audit.Errors}}));
    Console.Error.Flush();
  }
`;
  text = replaceOnce(text, 'public sealed class SecureFilesNative : IDisposable {', 'public sealed class SecureFilesNative : IDisposable {' + audit);
  const syncRead = (expression, site, stage, done) => `int p5Site=P5StartRead(${site === 3 ? 'input' : site === 0 ? 'handle' : 'o.Handle'},${site});bool p5Ok=${expression};int p5Error=p5Ok?0:Marshal.GetLastWin32Error();P5CompleteRead(p5Site,p5Ok,p5Error,${done});if(!p5Ok)Refuse("secure_files_refused","${stage}",unchecked((uint)p5Error));`;
  text = replaceOnce(text,
    'Win(ReadFile(handle,part,(uint)Math.Min(left,part.Length),out done,IntPtr.Zero),"hash_read");',
    syncRead('ReadFile(handle,part,(uint)Math.Min(left,part.Length),out done,IntPtr.Zero)', 0, 'hash_read', 'done'));
  text = replaceOnce(text,
    'Win(ReadFile(o.Handle,tail,(uint)tail.Length,out done,IntPtr.Zero),"read");',
    syncRead('ReadFile(o.Handle,tail,(uint)tail.Length,out done,IntPtr.Zero)', 1, 'read', 'done'));
  text = replaceOnce(text,
    'Win(ReadFile(input,chunk,(uint)Math.Min(left,chunk.Length),out got,IntPtr.Zero),"move_read");',
    syncRead('ReadFile(input,chunk,(uint)Math.Min(left,chunk.Length),out got,IntPtr.Zero)', 3, 'move_read', 'got'));
  text = replaceOnce(text,
    'uint done;int wanted=Math.Min(65536,count-used);bool ok=ReadFileOverlapped(o.Handle,buffer,(uint)wanted,out done,ov);int error=ok?0:Marshal.GetLastWin32Error();',
    'uint done;int wanted=Math.Min(65536,count-used);int p5Site=P5StartRead(o.Handle,2);bool ok=ReadFileOverlapped(o.Handle,buffer,(uint)wanted,out done,ov);int error=ok?0:Marshal.GetLastWin32Error();if(!ok&&error==997)P5PendingRead(ov,p5Site);else P5CompleteRead(p5Site,ok,error,done);');
  text = replaceOnce(text, 'if(IoTerminal(ok,error,ov,ev)){pending=false;break;}', 'if(IoTerminal(ok,error,ov,ev)){P5CompletePending(ov,ok,error,done);pending=false;break;}');
  text = replaceOnce(text, 'if(IoTerminal(ok,error,ov,ev)){pending=false;return;}', 'if(IoTerminal(ok,error,ov,ev)){P5CompletePending(ov,ok,error,done);pending=false;return;}');
  text = replaceOnce(text,
    'var json=new JavaScriptSerializer{MaxJsonLength=JSON_LIMIT,RecursionLimit=64};string id=HeaderId(input);',
    'var json=new JavaScriptSerializer{MaxJsonLength=JSON_LIMIT,RecursionLimit=64};string id=HeaderId(input);p5Audit=new P5ReadAudit();');
  text = replaceOnce(text,
    'catch { return Envelope(json,id,"{\\"ok\\":false,\\"code\\":\\"secure_files_protocol_invalid\\"}"); }\n  }\n  public static string Run(string input)',
    'catch { return Envelope(json,id,"{\\"ok\\":false,\\"code\\":\\"secure_files_protocol_invalid\\"}"); }\n    finally { P5EmitReadAudit(id); }\n  }\n  public static string Run(string input)');
  // The current launcher only calls RunLine. Abort if that surface changes.
  assert.equal((text.match(/\[SecureFilesNative\]::RunLine\(\$line\)/g) || []).length, 1);
  assert.equal((text.match(/\[SecureFilesNative\]::Run\(/g) || []).length, 0);
  if (newline === '\r\n') text = text.replace(/\n/g, '\r\n');
  return Buffer.from(text, 'utf8');
}

function newCounters() { return Object.fromEntries(SITES.map(site => [site, Object.fromEntries(FIELDS.map(field => [field, 0]))])); }
function validateAudit(value) {
  assert.deepEqual(Object.keys(value).sort(), ['errors', 'id', 'sites']);
  assert.ok(value.id === null || (typeof value.id === 'string' && /^[\da-f-]{36}$/i.test(value.id)));
  assert.equal(value.sites.length, 4);
  const result = newCounters();
  value.sites.forEach((values, site) => {
    assert.equal(values.length, FIELDS.length);
    values.forEach((number, field) => { assert.ok(Number.isSafeInteger(number) && number >= 0); result[SITES[site]][FIELDS[field]] = number; });
    const row = result[SITES[site]];
    assert.equal(row.attempts, row.succeeded + row.failed + row.cancelled + row.unresolved, 'one terminal outcome per disk ReadFile call');
    assert.equal(row.unresolved, 0, 'pending read telemetry is incomplete');
    assert.equal(row.nonDiskHandles, 0, 'this measurement must only use ordinary disk-file handles');
    assert.ok(row.pendingInitiations <= row.attempts);
  });
  assert.ok(value.errors && typeof value.errors === 'object' && !Array.isArray(value.errors));
  const failed = [0, 0, 0, 0], cancelled = [0, 0, 0, 0];
  for (const [key, number] of Object.entries(value.errors)) {
    assert.match(key, /^[0-3]:\d+$/); assert.ok(Number.isSafeInteger(number) && number > 0);
    const [site, error] = key.split(':').map(Number); (error === 995 ? cancelled : failed)[site] += number;
  }
  SITES.forEach((site, index) => { assert.equal(result[site].failed, failed[index]); assert.equal(result[site].cancelled, cancelled[index]); });
  return result;
}

function observeNative({ helperPath, originalBytes, instrumented, nonce, fixtureRoot, getActive, settleTimeoutMs = 5000 }) {
  const original = { readFileSync: fs.readFileSync, spawn: cp.spawn, spawnSync: cp.spawnSync };
  const expectedSha = hash(originalBytes), instrumentedSha = hash(instrumented), prefix = 'P5FILEIO_' + nonce + ':', prefixBytes = Buffer.from(prefix);
  const requests = [], pending = new Map();
  let failure = null, helperStarts = 0;
  const guard = fn => { try { return fn(); } catch (error) { failure ||= error; return undefined; } };
  const key = (pid, id) => pid + ':' + (id ?? 'sync');
  function register(pid, frame, kind) {
    const request = frame.request || frame, owner = getActive();
    assert.ok(owner, 'native request must belong to an observation');
    assert.ok(['capture', 'list', 'read', 'readMany'].includes(request.op), 'this runner only authorizes read operations');
    assert.ok(isWithin(fixtureRoot, tempPath(request.root)), 'native root must be within the pinned TEMP fixture');
    assert.ok(!request.destRoot && !request.authorizations, 'unexpected cross-root operation');
    const id = frame.request ? frame.id : null, identity = key(pid, id);
    assert.equal(pending.has(identity), false, 'duplicate in-flight request identity');
    const row = { ordinal: requests.length, observation: owner.id, kind, helperPid: pid, id, operation: request.op,
      readOnly: request.readOnly === true, items: request.items?.length ?? null, rootSha256: hash(path.resolve(request.root).toLowerCase()),
      returnedWindowBytes: 0, returnedWindows: 0, responseOk: null, counters: null, errors: null };
    requests.push(row); owner.requests.push(row); pending.set(identity, row); return row;
  }
  function telemetry(pid, line) {
    assert.ok(line.startsWith(prefix), 'unknown telemetry prefix');
    const value = JSON.parse(line.slice(prefix.length)), row = pending.get(key(pid, value.id));
    assert.ok(row, 'telemetry must match an observed original request UUID and helper');
    assert.equal(row.counters, null, 'duplicate telemetry'); row.counters = validateAudit(value); row.errors = value.errors;
  }
  function response(row, envelope) {
    assert.ok(row); assert.equal(row.responseOk, null, 'duplicate native response');
    row.responseOk = envelope.ok === true;
    const values = Array.isArray(envelope.value) ? envelope.value : [envelope.value];
    for (const value of values) if (Number.isSafeInteger(value?.bytesRead)) { row.returnedWindows++; row.returnedWindowBytes += value.bytesRead; }
    if (!row.responseOk) row.responseCode = /^[a-z_]{1,100}$/.test(envelope.code) ? envelope.code : 'unclassified';
  }
  function isHelper(command, args) {
    if (!/(?:^|[\\/])powershell\.exe$/i.test(String(command))) return false;
    const at = args.indexOf('-EncodedCommand'); assert.ok(at >= 0, 'unexpected PowerShell command');
    const bootstrap = Buffer.from(args[at + 1], 'base64').toString('utf16le');
    assert.ok(bootstrap.includes('FromBase64String($l)') && bootstrap.includes("$h -cne '" + instrumentedSha + "'"), 'launcher must verify exact instrumented helper bytes');
    return true;
  }
  fs.readFileSync = function(file, ...args) {
    const bytes = original.readFileSync.call(this, file, ...args);
    if ((typeof file === 'string' || file instanceof URL) && path.resolve(file instanceof URL ? require('node:url').fileURLToPath(file) : file) === helperPath) {
      assert.equal(hash(bytes), expectedSha, 'original helper must remain exact');
      assert.ok(Buffer.isBuffer(bytes), 'helper source must be read as bytes'); return Buffer.from(instrumented);
    }
    return bytes;
  };
  cp.spawn = function(command, args = [], options) {
    const measured = isHelper(command, args), child = original.spawn.call(this, command, args, options);
    if (!measured) return child;
    helperStarts++; let input = '', scriptSeen = false, output = Buffer.alloc(0), rawLeft = 0, stderr = Buffer.alloc(0), stderrPassthrough = false;
    const write = child.stdin.write;
    child.stdin.write = function(chunk, ...rest) {
      // Protocol writes are UTF-8 and line-delimited; no payload is persisted.
      input += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      let end;
      while ((end = input.indexOf('\n')) >= 0) {
        const line = input.slice(0, end).replace(/\r$/, ''); input = input.slice(end + 1);
        if (!scriptSeen) { assert.equal(line, instrumented.toString('base64')); scriptSeen = true; }
        else if (line) register(child.pid, JSON.parse(line), 'async');
      }
      assert.ok(Buffer.byteLength(input) <= 16 * 1024 * 1024); return write.call(this, chunk, ...rest);
    };
    child.stdout.on('data', chunk => guard(() => {
      output = Buffer.concat([output, chunk]);
      while (output.length) {
        if (rawLeft) { const used = Math.min(rawLeft, output.length); rawLeft -= used; output = output.subarray(used); if (rawLeft) break; }
        const end = output.indexOf(10); if (end < 0) { assert.ok(output.length <= 4 * 1024 * 1024); break; }
        const frame = JSON.parse(output.subarray(0, end).toString('utf8')); output = output.subarray(end + 1);
        assert.ok(Number.isSafeInteger(frame.rawByteCount || 0) && (frame.rawByteCount || 0) <= 8 * 1024 * 1024);
        rawLeft = frame.rawByteCount || 0; response(pending.get(key(child.pid, frame.id)), frame.response);
      }
    }));
    // Separate only nonce-authenticated measurement lines BEFORE the existing
    // stderr consumer/budget. Other stderr bytes are delivered unchanged. No
    // stdout/framing/protocol field or production resource budget is changed.
    const emit = child.stderr.emit;
    child.stderr.emit = function(event, ...args) {
      if (event !== 'data') return emit.call(this, event, ...args);
      stderr = Buffer.concat([stderr, args[0]]);
      while (stderr.length) {
        const end = stderr.indexOf(10);
        if (stderrPassthrough) {
          const used = end < 0 ? stderr.length : end + 1;
          emit.call(this, 'data', stderr.subarray(0, used)); stderr = stderr.subarray(used);
          if (end < 0) break;
          stderrPassthrough = false; continue;
        }
        const partialPrefix = stderr.length <= prefixBytes.length && prefixBytes.subarray(0, stderr.length).equals(stderr);
        const fullPrefix = stderr.subarray(0, prefixBytes.length).equals(prefixBytes);
        if (!partialPrefix && !fullPrefix) { stderrPassthrough = true; continue; }
        if (end < 0) {
          if (stderr.length > 16384) { guard(() => assert.fail('unbounded measurement stderr line')); stderr = Buffer.alloc(0); }
          break;
        }
        const line = stderr.subarray(0, end + 1); stderr = stderr.subarray(end + 1);
        guard(() => telemetry(child.pid, line.toString('utf8').trimEnd()));
      }
      return true;
    };
    child.once('close', () => guard(() => {
      const partialPrefix = stderr.length <= prefixBytes.length && prefixBytes.subarray(0, stderr.length).equals(stderr);
      if (stderr.length && (partialPrefix || stderr.subarray(0, prefixBytes.length).equals(prefixBytes))) assert.fail('incomplete measurement stderr');
      if (stderr.length) emit.call(child.stderr, 'data', stderr);
      assert.equal(output.length + rawLeft, 0, 'incomplete native stdout response');
    }));
    return child;
  };
  cp.spawnSync = function(command, args = [], options = {}) {
    if (!isHelper(command, args)) return original.spawnSync.call(this, command, args, options);
    const lines = String(options.input).trimEnd().split('\n'); assert.equal(lines.length, 2); assert.equal(lines[0], instrumented.toString('base64'));
    const frame = JSON.parse(lines[1]), owner = getActive(); assert.ok(owner);
    const result = original.spawnSync.call(this, command, args, options); helperStarts++;
    const row = register(result.pid, frame, 'sync'), errors = [];
    for (const line of String(result.stderr || '').match(/[^\n]*\n|[^\n]+$/g) || []) {
      if (line.startsWith(prefix)) telemetry(result.pid, line.trimEnd()); else errors.push(line);
    }
    result.stderr = errors.join('');
    if (result.status === 0 && result.stdout) response(row, JSON.parse(String(result.stdout).trim()));
    return result;
  };
  syncBuiltinESMExports();
  return {
    async settle(owner) {
      const deadline = Date.now() + settleTimeoutMs;
      while (owner.requests.some(row => row.counters === null || row.responseOk === null)) {
        if (failure) throw failure;
        assert.ok(Date.now() < deadline, 'missing request telemetry or native response; no incomplete counts may be published');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (failure) throw failure;
      for (const row of owner.requests) pending.delete(key(row.helperPid, row.id));
    },
    restore() { fs.readFileSync = original.readFileSync; cp.spawn = original.spawn; cp.spawnSync = original.spawnSync; syncBuiltinESMExports(); },
    verify() { if (failure) throw failure; assert.equal(pending.size, 0); },
    starts: () => helperStarts,
  };
}

// Pure JS fault injection through the same observer used by native runs. No
// child process is launched and no fixture content or production module loads.
async function checkObserver() {
  const { EventEmitter } = require('node:events');
  const world = tempPath(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p5-file-io-observer-')));
  const originalSpawn = cp.spawn, nonce = '1'.repeat(32), prefix = 'P5FILEIO_' + nonce + ':';
  const originalBytes = Buffer.from('observer-original'), instrumented = Buffer.from('observer-instrumented');
  const encoded = Buffer.from("FromBase64String($l);$h -cne '" + hash(instrumented) + "'", 'utf16le').toString('base64');
  const id = crypto.randomUUID(), values = () => ({ id, sites: SITES.map(() => FIELDS.map(() => 0)), errors: {} });
  const success = values(); success.sites[2] = [1, 1, 3, 0, 0, 1, 0, 0];
  const telemetry = value => Buffer.from(prefix + JSON.stringify(value) + '\n');
  const response = Buffer.from(JSON.stringify({ id, rawByteCount: 3, response: { ok: true, value: { bytesRead: 3 } } }) + '\n');
  const raw = Buffer.from([0xff, 10, 0]);
  let cases = 0;
  async function run(name, action, expectedError) {
    const child = new EventEmitter(); child.pid = 147;
    child.stdin = { write() { return true; } }; child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const delivered = [], owner = { id: 0, requests: [] }; child.stderr.on('data', chunk => delivered.push(Buffer.from(chunk)));
    cp.spawn = () => child;
    const observer = observeNative({ helperPath: path.join(world, 'not-read.ps1'), originalBytes, instrumented,
      nonce, fixtureRoot: world, getActive: () => owner, settleTimeoutMs: 15 });
    try {
      const actual = cp.spawn('powershell.exe', ['-EncodedCommand', encoded]);
      actual.stdin.write(instrumented.toString('base64') + '\n');
      actual.stdin.write(JSON.stringify({ id, request: { op: 'read', root: world, readOnly: true } }) + '\n');
      const emitResponse = () => { for (const byte of Buffer.concat([response, raw])) actual.stdout.emit('data', Buffer.from([byte])); };
      await action({ actual, owner, emitResponse, delivered });
      if (expectedError) await assert.rejects(observer.settle(owner), expectedError, name);
      else { await observer.settle(owner); observer.verify(); }
      cases++;
    } finally { observer.restore(); cp.spawn = originalSpawn; }
  }
  try {
    // The fake nonce text occurs halfway through an ordinary line. Even a chunk
    // boundary immediately before it must not turn that text into telemetry.
    const ordinary = Buffer.concat([Buffer.from([0xff, 0xc0, 0, 13]), telemetry(success), Buffer.from('P5FILEIO_almost\n')]);
    const trailing = Buffer.from([0x80, 0xff, 0x00, 13]);
    const wire = Buffer.concat([ordinary, telemetry(success), trailing]);
    const partitions = [wire.length, 1, 2, 7, 43];
    for (const size of partitions) await run('stderr chunks ' + size, ({ actual, owner, emitResponse, delivered }) => {
      for (let offset = 0; offset < wire.length; offset += size) actual.stderr.emit('data', wire.subarray(offset, offset + size));
      emitResponse(); actual.emit('close', 0);
      assert.deepEqual(Buffer.concat(delivered), Buffer.concat([ordinary, trailing]), 'ordinary stderr bytes survive exactly');
      assert.equal(owner.requests[0].counters.WindowBytes.pendingInitiations, 1);
      assert.equal(owner.requests[0].counters.WindowBytes.succeeded, 1);
      assert.equal(owner.requests[0].returnedWindowBytes, 3);
    });
    // Exhaust every single split point in the nonce telemetry line, together
    // with ordinary binary bytes split immediately before the lookalike nonce.
    const line = telemetry(success);
    for (let cut = 0; cut <= line.length; cut++) await run('telemetry split ' + cut, ({ actual, emitResponse, delivered }) => {
      actual.stderr.emit('data', ordinary.subarray(0, 4)); actual.stderr.emit('data', ordinary.subarray(4));
      actual.stderr.emit('data', line.subarray(0, cut)); actual.stderr.emit('data', line.subarray(cut));
      emitResponse(); actual.emit('close', 0); assert.deepEqual(Buffer.concat(delivered), ordinary);
    });
    await run('cancelled pending terminal', ({ actual, owner, emitResponse }) => {
      const cancelled = values(); cancelled.sites[2] = [1, 0, 0, 0, 1, 1, 0, 0]; cancelled.errors['2:995'] = 1;
      actual.stderr.emit('data', telemetry(cancelled)); emitResponse(); actual.emit('close', 0);
      assert.equal(owner.requests[0].counters.WindowBytes.cancelled, 1);
    });
    await run('missing telemetry', ({ actual, emitResponse }) => { emitResponse(); actual.emit('close', 0); }, /missing request telemetry/);
    await run('duplicate telemetry', ({ actual, emitResponse }) => {
      actual.stderr.emit('data', line); actual.stderr.emit('data', line); emitResponse(); actual.emit('close', 0);
    }, /duplicate telemetry/);
    await run('unterminated telemetry', ({ actual, emitResponse }) => {
      actual.stderr.emit('data', line.subarray(0, -1)); emitResponse(); actual.emit('close', 0);
    }, /incomplete measurement stderr/);
    await run('unknown UUID', ({ actual, emitResponse }) => {
      actual.stderr.emit('data', telemetry({ ...success, id: crypto.randomUUID() })); emitResponse(); actual.emit('close', 0);
    }, /match an observed original request UUID/);
    await run('missing response', ({ actual }) => { actual.stderr.emit('data', line); actual.emit('close', 0); }, /missing request telemetry/);
    await run('duplicate response', ({ actual, emitResponse }) => {
      actual.stderr.emit('data', line); emitResponse(); emitResponse(); actual.emit('close', 0);
    }, /duplicate native response/);
    await run('truncated raw body', ({ actual }) => {
      actual.stderr.emit('data', line); actual.stdout.emit('data', Buffer.concat([response, raw.subarray(0, 2)])); actual.emit('close', 0);
    }, /incomplete native stdout response/);
    console.log(JSON.stringify({ checkObserver: true, nativeExecution: false, cases, stderrSingleSplits: line.length + 1,
      rawResponse: 'one-byte chunks, binary LF inside body', ordinaryStderr: 'exact original bytes under whole/one-byte/fixed chunks and every nonce-line split',
      rejected: ['missing telemetry', 'duplicate telemetry', 'unterminated telemetry', 'unknown UUID', 'missing response', 'duplicate response', 'truncated raw body'] }));
  } finally { cp.spawn = originalSpawn; fs.rmdirSync(world); }
}

async function main() {
  const helperRelative = 'server/secure-files-native.ps1';
  if (process.argv.includes('--check-observer')) { await checkObserver(); return; }
  if (process.argv.includes('--check-driver')) {
    const source = path.resolve(option('--source', path.join(__dirname, '..'))), bytes = fs.readFileSync(path.join(source, helperRelative));
    const injected = instrumentNative(bytes, '0'.repeat(32));
    assert.ok(injected.length > bytes.length); assert.equal(hash(bytes), hash(fs.readFileSync(path.join(source, helperRelative))));
    const audit = () => ({ id: null, sites: SITES.map(() => FIELDS.map(() => 0)), errors: {} });
    validateAudit(audit());
    const completed = audit(); completed.sites[2] = [1, 1, 65536, 0, 0, 1, 0, 0]; validateAudit(completed);
    const cancelled = audit(); cancelled.sites[2] = [1, 0, 0, 0, 1, 1, 0, 0]; cancelled.errors['2:995'] = 1; validateAudit(cancelled);
    for (const invalid of [
      value => { value.sites[2] = [1, 0, 0, 0, 0, 1, 0, 1]; },
      value => { value.sites[0][6] = 1; },
      value => { value.sites[0][2] = -1; },
      value => { value.sites[2] = [1, 2, 65536, 0, 0, 1, 0, 0]; },
      value => { value.sites[0] = [1, 0, 0, 1, 0, 0, 0, 0]; },
    ]) { const value = audit(); invalid(value); assert.throws(() => validateAudit(value)); }
    console.log(JSON.stringify({ checkDriver: true, nativeExecution: false, telemetryCases: 8, originalHelperSha256: hash(bytes), instrumentedHelperSha256: hash(injected) })); return;
  }
  assert.equal(process.platform, 'win32', 'Windows native qualification required');
  assert.ok(option('--reference-report') && option('--out'), '--reference-report and --out are required');
  const referencePath = tempPath(option('--reference-report')), output = tempPath(option('--out'), false);
  assert.equal(fs.existsSync(output), false, 'output must not exist');
  const referenceBytes = fs.readFileSync(referencePath), referenceReportSha256 = hash(referenceBytes);
  const reference = JSON.parse(referenceBytes.toString('utf8'));
  assert.equal(reference.format, 'p5-session-performance-v1');
  const source = path.resolve(option('--source', reference.source)); assert.equal(source, path.resolve(reference.source), 'source must be the exact formal reference');
  const samples = Number(option('--samples', '1')); assert.ok(Number.isSafeInteger(samples) && samples >= 1 && samples <= 30);
  const scales = option('--scales', reference.fixtures.map(row => row.count).join(',')).split(',').map(Number);
  assert.equal(new Set(scales).size, scales.length); assert.ok(scales.every(count => reference.fixtures.some(row => row.count === count)));
  const fileBytes = reference.fileBytes; assert.ok(Number.isSafeInteger(fileBytes) && fileBytes >= 1024 && fileBytes <= 16 * 1024 * 1024);
  const fixtureRoot = tempPath(reference.fixtureRoot), helperPath = path.join(source, helperRelative), originalBytes = fs.readFileSync(helperPath);
  const verifySources = () => { for (const row of reference.sourceFiles) assert.equal(hash(fs.readFileSync(path.join(source, row.file))), row.sha256, 'formal source drift: ' + row.file); };
  verifySources();
  assert.ok(reference.sourceFiles.some(row => row.file === helperRelative && row.sha256 === hash(originalBytes)));
  const fixtures = scales.map(count => {
    const base = path.join(fixtureRoot, 'n-' + count + (fileBytes === 65536 ? '' : '-b-' + fileBytes));
    const project = tempPath(path.join(base, 'project')), agent = tempPath(path.join(base, 'agent')), dataDir = tempPath(path.join(base, 'data'));
    const bucket = tempPath(path.join(agent, 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--'));
    const names = fs.readdirSync(bucket).sort(); assert.deepEqual(names, Array.from({ length: count }, (_, i) => String(i).padStart(6, '0') + '.jsonl'));
    const files = names.map(name => {
      const file = tempPath(path.join(bucket, name)), bytes = fs.readFileSync(file); assert.equal(bytes.length, fileBytes);
      const header = JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString('utf8'));
      assert.equal(header.type, 'session'); assert.ok([2, 3].includes(header.version)); assert.equal(header.cwd, project); assert.match(header.id, /^p5-\d{6}$/);
      return { file, sha256: hash(bytes) };
    });
    const fixtureSha256 = hash(files.map(row => row.sha256).join('\n'));
    assert.equal(fixtureSha256, reference.fixtures.find(row => row.count === count).fixtureSha256);
    return { count, project, agent, dataDir, bucket, files, fixtureSha256 };
  });
  const runnerSha256 = hash(fs.readFileSync(__filename));
  const world = tempPath(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p5-file-io-'))), nonce = crypto.randomBytes(16).toString('hex');
  const instrumented = instrumentNative(originalBytes, nonce), instrumentedPath = path.join(world, 'secure-files-native.instrumented.ps1');
  fs.writeFileSync(instrumentedPath, instrumented, { flag: 'wx' }); fs.copyFileSync(__filename, path.join(world, 'audit-p5-file-io.frozen.cjs'), fs.constants.COPYFILE_EXCL);
  const observations = []; let active = null, secure;
  const observer = observeNative({ helperPath, originalBytes, instrumented, nonce, fixtureRoot, getActive: () => active });
  const load = file => import(pathToFileURL(path.join(source, file)).href);
  try {
    const { createSessions } = await load('server/sessions.js'), { createSessionSearch } = await load('server/session-search.js');
    secure = await load('lib/secure-files.js');
    async function observe(meta, fn, verify) {
      assert.equal(active, null); const row = { id: observations.length, ...meta, requests: [] }; active = row;
      try {
        const result = await fn(); await observer.settle(row); verify(result);
        row.responseSha256 = hash(JSON.stringify(result)); row.counters = newCounters();
        for (const request of row.requests) for (const site of SITES) for (const field of FIELDS) row.counters[site][field] += request.counters[site][field];
        if (meta.formalResponseDigestChecked) assert.ok(row.counters.WindowBytes.completedBytes >= row.requests.reduce((sum, request) => sum + request.returnedWindowBytes, 0), 'explicit file reads must cover every successful native window');
        row.semanticPass = true; observations.push(row); return result;
      } finally { active = null; }
    }
    for (const fixture of fixtures) {
      for (let sample = 0; sample < samples; sample++) {
        const runtime = { getCurrentCwd: () => fixture.project };
        const sessions = createSessions({ runtime, env: { HOME: fixtureRoot, PI_CODING_AGENT_DIR: fixture.agent }, dataDir: fixture.dataDir });
        const search = createSessionSearch({ runtime, sessions });
        for (const operation of ['list-cold', 'list-warm', 'search-cold', 'search-warm']) {
          const expected = new Set(reference.records.filter(row => row.count === fixture.count && row.operation === operation).map(row => row.responseSha256)); assert.equal(expected.size, 1);
          await observe({ count: fixture.count, sample, operation, formalResponseDigestChecked: true },
            () => operation.startsWith('list') ? sessions.list() : search.search('ABSENT_P5_QUERY'), result => {
              assert.equal(result.ok, true); assert.ok(expected.has(hash(JSON.stringify(result))), 'instrumented response must exactly match formal semantics');
            });
        }
      }
      console.log(JSON.stringify({ count: fixture.count, observations: observations.length, timingStatistics: null }));
    }
    // Additional read-only controls expose hashing hidden by returned-window
    // metrics. They never write fixtures and are not formal benchmark samples.
    const readControls = { executed: fileBytes <= 8 * 1024 * 1024, reason: fileBytes <= 8 * 1024 * 1024 ? null : 'writer-grade capture only returns contentHash within the existing 8MiB witness budget; use the ordinary reference for this supplemental control' };
    if (readControls.executed) {
      const first = fixtures[0], name = path.basename(first.files[0].file); let witness;
      await observe({ count: first.count, sample: 0, operation: 'control-writer-grade-capture', formalResponseDigestChecked: false },
        () => secure.captureSync(first.bucket, name), value => { witness = value; assert.equal(value.target.contentHash, first.files[0].sha256); });
      assert.ok(observations.at(-1).counters.ContentHash.completedBytes >= fileBytes, 'capture must expose actual full-content hashing');
      await observe({ count: first.count, sample: 0, operation: 'control-writer-grade-read-1024', formalResponseDigestChecked: false },
        () => secure.readSync(first.bucket, name, { witness, maxBytes: 1024 }), value => {
          assert.equal(value.bytesRead, 1024); assert.equal(value.readState, 'complete');
          assert.ok(Buffer.isBuffer(value.bytes)); assert.equal(value.bytes.length, 1024);
          const original = fs.readFileSync(first.files[0].file); assert.equal(hash(value.bytes), hash(original.subarray(0, 1024)));
        });
      assert.equal(observations.at(-1).counters.Bytes.completedBytes, 1024);
      assert.ok(observations.at(-1).counters.ContentHash.completedBytes >= fileBytes, 'writer-grade read must expose hashing beyond its returned window');
    }
    await secure.closeNativeFiles(); secure = null; observer.verify(); observer.restore();
    verifySources();
    for (const fixture of fixtures) for (const row of fixture.files) assert.equal(hash(fs.readFileSync(row.file)), row.sha256, 'fixture bytes must remain exact');
    assert.equal(hash(fs.readFileSync(instrumentedPath)), hash(instrumented), 'saved instrumented helper must match the actual bytes verified by every launcher');
    assert.equal(hash(fs.readFileSync(__filename)), runnerSha256, 'runner source must remain frozen during observation');
    assert.equal(hash(fs.readFileSync(path.join(world, 'audit-p5-file-io.frozen.cjs'))), runnerSha256);
    assert.equal(hash(fs.readFileSync(referencePath)), referenceReportSha256, 'formal reference report must remain exact');
    const report = { format: 'p5-helper-file-io-supplement-v1', source, referenceReport: referencePath,
      referenceReportSha256, runnerSha256, sourceFiles: reference.sourceFiles,
      fixtureRoot, fixtures: fixtures.map(({ count, fixtureSha256 }) => ({ count, fixtureSha256 })), samplesPerCell: samples,
      timingStatistics: null, formalBenchmarkSamplesAdded: 0, helperStarts: observer.starts(), readControls,
      originalHelperSha256: hash(originalBytes), instrumentedHelperSha256: hash(instrumented), instrumentedHelperPath: instrumentedPath,
      instrumentationTemplateSha256: hash(instrumentNative(originalBytes, '0'.repeat(32))),
      identity: { sourceHashesCheckedBeforeAndAfter: true, fixtureHashesCheckedBeforeAndAfter: true, tempComponentsRejectLinks: true,
        requestRootsRestrictedToFixture: true, originalUuidAndHelperProcessCorrelated: true, allTelemetryAndResponsesComplete: true },
      method: { unit: 'FILE_TYPE_DISK explicit helper ReadFile API calls and successfully completed bytes, including OS-cache hits; not process/device/whole-application disk totals.',
        sites: SITES, fields: FIELDS,
        pending: 'One attempt at ReadFile initiation; successful/failed/cancelled terminal outcome counted once, including DrainOrExit completion. Pending initiation is separate; unknown/missing telemetry aborts rather than becoming zero.',
        instrumentation: 'Exact guarded TEMP native script; in-memory helperBytes substitution. Nonce-prefixed numeric stderr sidechannel consumed separately before the production stderr budget; stdout/framing unchanged. Original source is never written.',
        privacy: 'No request body, response body, witness values, search text or file bytes persisted. Result semantic SHA256 only; per-request UUID/op/counts and hashed root identity.',
        limits: 'No Node/Electron/module-loader/CLR/JIT/memory-mapped/paging/other-process reads. No filesystem metadata/enumeration or physical device IO counts. Four explicit helper file-read call sites only. Failed/cancelled calls have no trusted partial byte total. CopyBytes is instrumented but read-only scenarios do not exercise it. No timing/CPU/RSS claims from instrumented runs.' },
      observations };
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, sha256: hash(fs.readFileSync(output)), observations: observations.length, helperStarts: observer.starts() }));
  } finally { await secure?.closeNativeFiles(); observer.restore(); }
}

if (require.main === module) main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
module.exports = { instrumentNative, validateAudit, tempPath };
