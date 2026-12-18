'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

(async () => {
  if (process.platform !== 'win32') { console.log('secure-files: windows required; not qualified on this platform'); return; }
  const secure = await import('../lib/secure-files.js');
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'pi-secure-files-'));
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    const root = path.join(temp, String(passed + failed));
    await fsp.mkdir(root);
    try { await fn(root); passed++; console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`not ok ${name}: ${error.stack || error}`); }
  };
  const refused = (fn, code) => assert.throws(fn, error => error && error.code && (!code || error.code === code));
  const copiedHelper = async (root, injected, request, marker = '/* SECURE_FILES_TX_BEFORE_COMMIT */') => {
    const source = await fsp.readFile(path.resolve(__dirname, '../server/secure-files-native.ps1'), 'utf8');
    assert.equal(source.split(marker).length, 2, 'one native final writer marker');
    const helper = path.join(root, 'fixture-helper.ps1');
    await fsp.writeFile(helper, source.replace(marker, injected));
    const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.end((typeof request === 'string' ? request : JSON.stringify(request)) + '\n');
    const completion = new Promise((resolve, reject) => {
      child.on('error', reject); child.on('close', code => { try { assert.equal(code, 0, stderr); resolve(JSON.parse(stdout.trim())); } catch (error) { reject(error); } });
    });
    return { completion, child };
  };
  const nativeRequest = async (root, request) => (await copiedHelper(root, '', request)).completion;
  const detachedGate = (gate, release) => {
    const literal = value => '@"' + value.replace(/"/g, '""') + '"';
    return `var ambientTx=RtlGetCurrentTransaction();if(!RtlSetCurrentTransaction(IntPtr.Zero))Refuse("secure_files_refused","gate_detach");try{System.IO.File.WriteAllText(${literal(gate)},"ready");var stop=DateTime.UtcNow.AddSeconds(20);while(!System.IO.File.Exists(${literal(release)})){if(DateTime.UtcNow>stop)Refuse("secure_files_refused","gate_timeout");System.Threading.Thread.Sleep(5);}}finally{if(!RtlSetCurrentTransaction(ambientTx))Refuse("secure_files_refused","gate_restore");}`;
  };
  const installJunction = async (fixture, directory, destination, access = '0x40000000') => {
    const helper = path.join(fixture, 'junction-attack.ps1');
    await fsp.writeFile(helper, `param([string]$Directory,[string]$Destination)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public static class JunctionAttack {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFileW(string p,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool DeviceIoControl(SafeFileHandle h,uint code,byte[] input,uint size,IntPtr output,uint outputSize,out uint returned,IntPtr overlapped);
 public static string Run(string p,string target){using(var h=CreateFileW(p,${access},7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)){if(h.IsInvalid)return "{\\\"opened\\\":false,\\\"set\\\":false,\\\"error\\\":"+Marshal.GetLastWin32Error()+"}";byte[] substitute=Encoding.Unicode.GetBytes(@"\\??\\"+target),print=Encoding.Unicode.GetBytes(target);var b=new byte[16+substitute.Length+2+print.Length+2];Buffer.BlockCopy(BitConverter.GetBytes(0xa0000003u),0,b,0,4);Buffer.BlockCopy(BitConverter.GetBytes((ushort)(b.Length-8)),0,b,4,2);Buffer.BlockCopy(BitConverter.GetBytes((ushort)substitute.Length),0,b,10,2);Buffer.BlockCopy(BitConverter.GetBytes((ushort)(substitute.Length+2)),0,b,12,2);Buffer.BlockCopy(BitConverter.GetBytes((ushort)print.Length),0,b,14,2);Buffer.BlockCopy(substitute,0,b,16,substitute.Length);Buffer.BlockCopy(print,0,b,18+substitute.Length,print.Length);uint done;bool ok=DeviceIoControl(h,0x900a4,b,(uint)b.Length,IntPtr.Zero,0,out done,IntPtr.Zero);return "{\\\"opened\\\":true,\\\"set\\\":"+(ok?"true":"false")+",\\\"error\\\":"+Marshal.GetLastWin32Error()+"}";}}
}
'@
[JunctionAttack]::Run($Directory,$Destination)
`);
    const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, directory, destination], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim());
  };
  const mutateFixture = async root => {
    await fsp.writeFile(path.join(root, 'write.txt'), 'original');
    await fsp.writeFile(path.join(root, 'remove.txt'), 'retain-until-commit');
    const rootWitness = secure.captureSync(root);
    return {
      op: 'mutate',
      items: [
        { op: 'write', root, path: 'write.txt', expected: secure.captureSync(root, 'write.txt'), bytes: Buffer.from('replacement').toString('base64') },
        { op: 'remove', root, path: 'remove.txt', expected: secure.captureSync(root, 'remove.txt') },
      ],
      lock: { root, path: 'index.lock', rootWitness },
      authorizations: [{ root, witness: rootWitness }],
    };
  };
  const assertOriginalMutation = async root => {
    assert.equal(await fsp.readFile(path.join(root, 'write.txt'), 'utf8'), 'original');
    assert.equal(await fsp.readFile(path.join(root, 'remove.txt'), 'utf8'), 'retain-until-commit');
  };
  try {
    await test('capture binds root and every parent', async root => {
      await fsp.mkdir(path.join(root, 'bucket'));
      await fsp.writeFile(path.join(root, 'bucket', 'a.txt'), 'alpha');
      const witness = secure.captureSync(root, 'bucket/a.txt');
      assert.equal(witness.version, 1);
      assert.equal(witness.root.type, 'dir');
      assert.ok(witness.root.identity);
      assert.ok(Array.isArray(witness.rootChain) && witness.rootChain.length > 1);
      assert.equal(witness.parents.length, 1);
      assert.equal(witness.parents[0].name, 'bucket');
      assert.equal(witness.target.type, 'file');
      assert.deepEqual(secure.readSync(root, 'bucket/a.txt', { witness }).bytes, Buffer.from('alpha'));
    });
    await test('async operations do not block the event loop while native work runs', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'alpha');
      let ticks = 0;
      const timer = setInterval(() => { ticks++; }, 10);
      try {
        const witness = await secure.capture(root, 'a.txt');
        assert.equal(witness.target.type, 'file');
      } finally { clearInterval(timer); }
      assert.ok(ticks > 5, `event-loop timer advanced only ${ticks} times during native capture`);
    });
    await test('completed raw reads release root handles before the caller can replace the directory', async root => {
      const sessions = path.join(root, 'sessions'), parked = path.join(root, 'parked');
      await fsp.mkdir(sessions);
      await fsp.writeFile(path.join(sessions, 'empty'), '');
      // The empty body makes the header the entire raw frame. Keep the
      // helper alive after delivery, without adding any delay to the reader.
      const ready = path.join(root, 'sent'), release = path.join(root, 'release');
      const literal = value => '@"' + value.replace(/"/g, '""') + '"';
      const marker = 'stream.Flush();';
      const hold = marker + `System.IO.File.WriteAllText(${literal(ready)},"sent");var stop=DateTime.UtcNow.AddSeconds(20);while(!System.IO.File.Exists(${literal(release)})){if(DateTime.UtcNow>stop)Environment.Exit(2);System.Threading.Thread.Sleep(5);}`;
      const pending = await copiedHelper(root, hold, {
        version: 1, id: 'raw-release', responseFormat: 'raw-v1',
        request: { version: 1, op: 'readMany', root: sessions, readOnly: true, items: [{ path: 'empty' }], maxBytes: 8 },
      }, marker);
      let frame;
      try {
        const deadline = Date.now() + 15000;
        while (!fs.existsSync(ready) && pending.child.exitCode === null && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.ok(fs.existsSync(ready), 'native raw response has been flushed');
        fs.renameSync(sessions, parked);
      } finally {
        fs.writeFileSync(release, 'release');
        frame = await pending.completion;
      }
      assert.equal(frame.format, 'raw-v1');
      assert.equal(frame.rawByteCount, 0);
      assert.equal(frame.response.value[0].bytesRead, 0);
      assert.equal(fs.statSync(path.join(parked, 'empty')).size, 0);
    });
    await test('pure reads allow a real Pi append while the authorized leaf is open', async root => {
      const file = path.join(root, 'live.jsonl'), ready = path.join(root, 'read-ready'), release = path.join(root, 'read-release');
      const original = Buffer.alloc(1024 * 1024, 0x61);
      await fsp.writeFile(file, original);
      const witness = secure.captureSync(root, 'live.jsonl', { readOnly: true });
      const literal = value => '@"' + value.replace(/"/g, '""') + '"';
      const gate = `System.IO.File.WriteAllText(${literal(ready)},"ready");var readGateEnd=DateTime.UtcNow.AddSeconds(20);while(!System.IO.File.Exists(${literal(release)})){if(DateTime.UtcNow>readGateEnd)Refuse("secure_files_refused","read_gate_timeout");System.Threading.Thread.Sleep(5);}`;
      const request = { op: 'read', root, path: 'live.jsonl', witness, readOnly: true, maxBytes: original.length, offset: 0 };
      const pending = await copiedHelper(root, gate, request, '/* SECURE_FILES_READ_BEFORE_BYTES */');
      try {
        const deadline = Date.now() + 15000;
        while (!fs.existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(fs.existsSync(ready), true, 'the native helper holds the authorized read leaf at the deterministic gate');
        const append = Buffer.from(JSON.stringify({ type: 'session_info', name: 'concurrent append' }) + '\n');
        assert.doesNotThrow(() => fs.appendFileSync(file, append), 'Pi-style append proceeds while a pure read owns its bounded leaf handle');
      } finally {
        await fsp.writeFile(release, 'release');
      }
      const result = await pending.completion;
      assert.equal(result.ok, false, 'a break during the read window is controlled, never stale success');
      assert.ok(['secure_files_read_changed', 'secure_files_read_unknown'].includes(result.code), result.code);
      assert.equal(result.value, undefined, 'invalidated windows publish no bytes');
      assert.equal(await fsp.readFile(file, 'utf8').then(text => text.includes('concurrent append')), true);
      const expected = await fsp.readFile(file);
      const recovered = await secure.read(root, 'live.jsonl', { witness, readOnly: true, maxBytes: expected.length });
      assert.deepEqual(recovered.bytes, expected);
      assert.equal(recovered.readState, 'complete');
      assert.equal(recovered.witness.authorization, 'read');
      assert.equal(recovered.witness.target.contentHash, undefined, 'pure authorization is hashless');
      assert.equal(recovered.readVersion.identity, witness.target.identity);
      assert.equal(recovered.readVersion.size, expected.length);
      assert.equal(recovered.readVersion.bytes, expected.length);
      assert.equal(recovered.readVersion.sha256, createHash('sha256').update(expected).digest('hex'));
    });
    await test('pure windows reject truncate and restored-mtime rewrite then recover the same identity', async root => {
      const file = path.join(root, 'a.jsonl');
      const original = Buffer.alloc(128 * 1024, 0x61);
      for (const change of ['truncate', 'rewrite']) {
        await fsp.writeFile(file, original);
        const oldTime = (await fsp.stat(file)).mtime;
        const witness = secure.captureSync(root, 'a.jsonl', { readOnly: true });
        const ready = path.join(root, `${change}-ready`), release = path.join(root, `${change}-release`);
        const literal = value => '@"' + value.replace(/"/g, '""') + '"';
        const gate = `System.IO.File.WriteAllText(${literal(ready)},"ready");var end=DateTime.UtcNow.AddSeconds(20);while(!System.IO.File.Exists(${literal(release)})){if(DateTime.UtcNow>end)Refuse("secure_files_read_unknown","gate_timeout");System.Threading.Thread.Sleep(5);}`;
        const pending = await copiedHelper(root, gate, { op: 'read', root, path: 'a.jsonl', witness, readOnly: true, maxBytes: original.length }, '/* SECURE_FILES_READ_BEFORE_BYTES */');
        try {
          const deadline = Date.now() + 15000;
          while (!fs.existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
          assert.equal(fs.existsSync(ready), true);
          assert.doesNotThrow(() => {
            if (change === 'truncate') fs.truncateSync(file, 19);
            else { const fd = fs.openSync(file, 'r+'); try { fs.writeSync(fd, Buffer.alloc(original.length, 0x62)); } finally { fs.closeSync(fd); } fs.utimesSync(file, oldTime, oldTime); }
          });
        } finally { await fsp.writeFile(release, 'release'); }
        const result = await pending.completion;
        assert.equal(result.ok, false); assert.ok(['secure_files_read_changed', 'secure_files_read_unknown'].includes(result.code), result.code);
        assert.equal(result.value, undefined);
        const expected = await fsp.readFile(file), read = await secure.read(root, 'a.jsonl', { witness, readOnly: true, maxBytes: original.length });
        assert.deepEqual(read.bytes, expected); assert.equal(read.readVersion.identity, witness.target.identity);
        assert.equal(read.readVersion.sha256, createHash('sha256').update(expected).digest('hex'));
      }
    });
    await test('pure head tail and zero reads share one window and exact bounded byte proofs', async root => {
      const bytes = Buffer.alloc(7 * 1024 * 1024 + 31);
      for (let n = 0; n < bytes.length; n++) bytes[n] = n % 251;
      await fsp.writeFile(path.join(root, 'large.jsonl'), bytes);
      const witness = await secure.capture(root, 'large.jsonl', { readOnly: true });
      for (const [maxBytes, offset] of [[65536, 0], [65536, 'tail'], [0, 0], [8 * 1024 * 1024, 0]]) {
        const read = await secure.read(root, 'large.jsonl', { witness, readOnly: true, maxBytes, offset });
        const start = offset === 'tail' ? bytes.length - maxBytes : 0, expected = bytes.subarray(start, start + maxBytes);
        assert.deepEqual(read.bytes, expected); assert.equal(read.offset, start); assert.equal(read.truncated, bytes.length > maxBytes);
        assert.equal(read.readVersion.size, bytes.length); assert.equal(read.readVersion.bytes, expected.length);
        assert.equal(read.readVersion.sha256, createHash('sha256').update(expected).digest('hex'));
      }
      const read = await secure.read(root, 'large.jsonl', { witness, readOnly: true, maxBytes: 4 * 1024 * 1024, offset: 'tail', includeHeaderBytes: 65536 });
      assert.deepEqual(read.header, bytes.subarray(0, 65536)); assert.deepEqual(read.bytes, bytes.subarray(bytes.length - 4 * 1024 * 1024));
      assert.deepEqual(read.readVersion.header, { offset: 0, bytes: 65536, sha256: createHash('sha256').update(bytes.subarray(0, 65536)).digest('hex') });
      await fsp.appendFile(path.join(root, 'large.jsonl'), Buffer.alloc(1024 * 1024));
      const truncated = await secure.read(root, 'large.jsonl', { witness, readOnly: true, maxBytes: 8 * 1024 * 1024 });
      assert.equal(truncated.bytesRead, 8 * 1024 * 1024); assert.equal(truncated.truncated, true);
      assert.equal(truncated.readVersion.sha256, createHash('sha256').update((await fsp.readFile(path.join(root, 'large.jsonl'))).subarray(0, 8 * 1024 * 1024)).digest('hex'));
      await assert.rejects(secure.read(root, 'large.jsonl', { witness, readOnly: true, maxBytes: 8 * 1024 * 1024, includeHeaderBytes: 1 }), { code: 'secure_files_batch_budget' });
      await assert.rejects(secure.read(root, 'large.jsonl', { witness, readOnly: true, includeHeaderBytes: 65537 }), { code: 'secure_files_budget' });
    });
    await test('pure batched scope codecs retain read authorization and charge duplicate body and header bytes', async root => {
      const body = Buffer.alloc(4 * 1024 * 1024, 0x61);
      await fsp.writeFile(path.join(root, 'a'), body);
      const witness = await secure.capture(root, 'a', { readOnly: true });
      const names = [{ path: 'a', witness }, { path: 'a', witness }];
      const rows = await secure.readMany(root, names, { readOnly: true, maxBytes: body.length });
      assert.equal(rows.length, 2);
      for (const row of rows) { assert.deepEqual(row.bytes, body); assert.equal(row.witness.authorization, 'read'); assert.equal(row.readVersion.sha256, createHash('sha256').update(body).digest('hex')); }
      await assert.rejects(secure.readMany(root, names, { readOnly: true, maxBytes: body.length, includeHeaderBytes: 1 }), { code: 'secure_files_batch_budget' });
      const recovered = await secure.readMany(root, names, { readOnly: true, maxBytes: body.length - 1, includeHeaderBytes: 1 });
      assert.equal(recovered.reduce((n, row) => n + row.bytesRead + row.header.length, 0), 8 * 1024 * 1024);
      assert.deepEqual(recovered[0].header, body.subarray(0, 1));
    });
    await test('read authorization cannot mutate and default reads promote only the original metadata version', async root => {
      const file = path.join(root, 'a'); await fsp.writeFile(file, 'original');
      const readWitness = await secure.capture(root, 'a', { readOnly: true });
      refused(() => secure.writeSync(root, 'a', Buffer.from('changed'), { expected: readWitness }), 'secure_files_witness_invalid');
      refused(() => secure.removeSync(root, 'a', { witness: readWitness }), 'secure_files_witness_invalid');
      assert.equal(await fsp.readFile(file, 'utf8'), 'original');
      const writer = await secure.read(root, 'a', { witness: readWitness });
      assert.equal(writer.witness.authorization, undefined); assert.equal(writer.witness.target.contentHash, createHash('sha256').update('original').digest('hex'));
      assert.equal(secure.captureSync(root, 'a', { witness: readWitness }).authorization, undefined);
      await fsp.appendFile(file, ' append');
      refused(() => secure.captureSync(root, 'a', { witness: readWitness }), 'secure_files_stale');
      await assert.rejects(secure.read(root, 'a', { witness: readWitness }), { code: 'secure_files_stale' });
      assert.equal((await secure.read(root, 'a', { witness: readWitness, readOnly: true })).bytes.toString(), 'original append');
    });
    await test('pure reads refuse replaced leaf parent and workspace identities', async root => {
      for (const change of ['leaf', 'parent', 'root']) {
        const workspace = path.join(root, change); await fsp.mkdir(path.join(workspace, 'nested'), { recursive: true });
        const file = path.join(workspace, 'nested', 'a'); await fsp.writeFile(file, 'sentinel');
        const witness = await secure.capture(workspace, 'nested/a', { readOnly: true });
        if (change === 'leaf') { await fsp.rename(file, file + '.old'); await fsp.writeFile(file, 'sentinel'); }
        else if (change === 'parent') { await fsp.rename(path.dirname(file), path.dirname(file) + '.old'); await fsp.mkdir(path.dirname(file)); await fsp.rename(path.join(workspace, 'nested.old', 'a'), file); }
        else { await fsp.rename(workspace, workspace + '.old'); await fsp.mkdir(path.join(workspace, 'nested'), { recursive: true }); await fsp.rename(path.join(workspace + '.old', 'nested', 'a'), file); }
        await assert.rejects(secure.read(workspace, 'nested/a', { witness, readOnly: true }), { code: 'secure_files_stale' });
        assert.equal(await fsp.readFile(file, 'utf8'), 'sentinel');
      }
    });
    await test('list closes ordinary leaves promptly while retaining strict directory handles', async root => {
      await fsp.mkdir(path.join(root, 'nested')); await fsp.writeFile(path.join(root, 'a'), 'original');
      const ready = path.join(root, 'list-ready'), release = path.join(root, 'list-release');
      const literal = value => '@"' + value.replace(/"/g, '""') + '"';
      const gate = `if(Str(target.Target,"type")=="file"&&name=="a"){System.IO.File.WriteAllText(${literal(ready)},"ready");var end=DateTime.UtcNow.AddSeconds(20);while(!System.IO.File.Exists(${literal(release)})){if(DateTime.UtcNow>end)Refuse("secure_files_read_unknown","gate_timeout");System.Threading.Thread.Sleep(5);}}`;
      const pending = await copiedHelper(root, gate, { op: 'list', root, path: '.', maxEntries: 100 }, '/* SECURE_FILES_LIST_LEAF_OPEN */');
      try {
        const deadline = Date.now() + 15000;
        while (!fs.existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(fs.existsSync(ready), true); assert.doesNotThrow(() => fs.appendFileSync(path.join(root, 'a'), ' append'));
        assert.throws(() => fs.renameSync(root, root + '.other'), 'the enumerated directory remains pinned');
      } finally { await fsp.writeFile(release, 'release'); }
      const result = await pending.completion; assert.equal(result.ok, true); assert.equal(result.value.complete, true);
      assert.equal(await fsp.readFile(path.join(root, 'a'), 'utf8'), 'original append');
    });
    await test('an existing writable mapping yields unknown without bytes and recovers after disposal', async root => {
      const file = path.join(root, 'mapped.jsonl'); await fsp.writeFile(file, Buffer.alloc(65536, 0x61));
      const witness = await secure.capture(root, 'mapped.jsonl', { readOnly: true });
      const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const script = `param([string]$Target)\n$ErrorActionPreference='Stop';$f=[IO.File]::Open($Target,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite);$m=[IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile($f,[guid]::NewGuid().ToString('N'),0,[IO.MemoryMappedFiles.MemoryMappedFileAccess]::ReadWrite,[IO.HandleInheritability]::None,$true);$v=$m.CreateViewAccessor();try{[Console]::Out.WriteLine('ready');[Console]::Out.Flush();[Console]::In.ReadLine()|Out-Null}finally{$v.Dispose();$m.Dispose();$f.Dispose()}`;
      const scriptFile = path.join(root, 'writable-mapping.ps1'); await fsp.writeFile(scriptFile, script);
      const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, file], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = ''; child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
      const completion = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
      const timer = setTimeout(() => child.kill(), 15000);
      try {
        const deadline = Date.now() + 10000;
        while (!stdout.includes('ready') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(stdout.includes('ready'), true, stderr);
        await assert.rejects(secure.read(root, 'mapped.jsonl', { witness, readOnly: true }), { code: 'secure_files_read_unknown' });
      } finally { child.stdin.end('\n'); assert.equal(await completion, 0, stderr); clearTimeout(timer); }
      const read = await secure.read(root, 'mapped.jsonl', { witness, readOnly: true });
      assert.deepEqual(read.bytes, await fsp.readFile(file)); assert.equal(read.readVersion.sha256, createHash('sha256').update(read.bytes).digest('hex'));
    });
    await test('ensureDir creates final directory and returns a witness', async root => {
      const made = secure.ensureDirSync(root, 'new/deep');
      assert.equal(made.witness.target.type, 'dir');
      assert.equal(secure.captureSync(root, 'new/deep').target.type, 'dir');
    });
    await test('new write uses no-overwrite publication and same-handle read', async root => {
      const written = secure.writeSync(root, 'a.txt', Buffer.from('alpha'));
      assert.equal(written.witness.target.type, 'file');
      assert.deepEqual(secure.readSync(root, 'a.txt', { witness: written.witness }).bytes, Buffer.from('alpha'));
      refused(() => secure.writeSync(root, 'a.txt', Buffer.from('other')));
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'alpha');
    });
    await test('existing-target TxF commit preserves identity and publishes all bytes', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'alpha');
      const witness = secure.captureSync(root, 'a.txt');
      const written = secure.writeSync(root, 'a.txt', Buffer.from('beta'), { expected: witness });
      assert.equal(written.witness.target.identity, witness.target.identity);
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'beta');
      assert.equal(secure.readSync(root, 'a.txt', { witness: written.witness }).bytes.toString(), 'beta');
    });
    await test('TxF failure before commit rolls back original bytes and identity', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'alpha');
      const expected = secure.captureSync(root, 'a.txt');
      const { completion } = await copiedHelper(root, 'Refuse("secure_files_replace_unsupported","injected_before_commit");', { op: 'write', root, path: 'a.txt', expected, bytes: Buffer.from('beta').toString('base64') });
      const result = await completion; assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_replace_unsupported');
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'alpha');
      assert.equal(secure.captureSync(root, 'a.txt').target.identity, expected.target.identity);
    });
    await test('TxF commit failure after rollback preserves original bytes', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'alpha');
      const expected = secure.captureSync(root, 'a.txt');
      const { completion } = await copiedHelper(root, 'if(!RollbackTransaction(tx))Refuse("secure_files_refused","injected_rollback");', { op: 'write', root, path: 'a.txt', expected, bytes: Buffer.from('beta').toString('base64') });
      const result = await completion; assert.equal(result.ok, false); assert.equal(result.stage, 'transaction_commit');
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'alpha');
    });
    await test('TxF final writer gate isolates old view and rejects same-name replacement', async root => {
      const source = path.join(root, 'a.txt'), outside = path.join(root, 'outside.txt');
      await fsp.writeFile(source, 'alpha'); await fsp.writeFile(outside, 'sentinel');
      const expected = secure.captureSync(root, 'a.txt');
      const gate = path.join(root, 'ready'), release = path.join(root, 'release');
      const literal = value => '@"' + value.replace(/"/g, '""') + '"';
      const injected = `System.IO.File.WriteAllText(${literal(gate)},"ready"); var stop=DateTime.UtcNow.AddSeconds(15);while(!System.IO.File.Exists(${literal(release)})){if(DateTime.UtcNow>stop)Refuse("secure_files_refused","gate_timeout");System.Threading.Thread.Sleep(5);}`;
      const { completion, child } = await copiedHelper(root, injected, { op: 'write', root, path: 'a.txt', expected, bytes: Buffer.from('beta').toString('base64') });
      try {
        const deadline = Date.now() + 20000;
        while (!fs.existsSync(gate)) { if (Date.now() > deadline) throw new Error('native gate not reached'); await new Promise(resolve => setTimeout(resolve, 10)); }
        assert.equal(await fsp.readFile(source, 'utf8'), 'alpha');
        await assert.rejects(fsp.rename(source, path.join(root, 'stolen.txt')));
        await assert.rejects(fsp.rename(outside, source));
        await assert.rejects(fsp.writeFile(source, 'evil'));
        assert.equal(await fsp.readFile(outside, 'utf8'), 'sentinel');
        await fsp.writeFile(release, 'release');
        const result = await completion; assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(await fsp.readFile(source, 'utf8'), 'beta');
        assert.equal(secure.captureSync(root, 'a.txt').target.identity, expected.target.identity);
      } finally { if (child.exitCode === null) { await fsp.writeFile(release, 'release'); await completion; } }
    });
    await test('mutate commits write and remove together and releases its lock', async root => {
      const request = await mutateFixture(root);
      const result = await nativeRequest(root, request);
      assert.deepEqual(result, { ok: true, value: { committed: true } });
      assert.equal(await fsp.readFile(path.join(root, 'write.txt'), 'utf8'), 'replacement');
      assert.equal(fs.existsSync(path.join(root, 'remove.txt')), false);
      assert.equal(secure.captureSync(root, 'write.txt').target.identity, request.items[0].expected.target.identity);
      await fsp.writeFile(path.join(root, 'index.lock'), 'new-lock', { flag: 'wx' });
    });
    await test('mutate pre-commit failure rolls every item back and releases its lock', async root => {
      const request = await mutateFixture(root);
      const { completion } = await copiedHelper(root, 'Refuse("secure_files_refused","injected_mutate_commit");', request, '/* SECURE_FILES_MUTATE_BEFORE_COMMIT */');
      const result = await completion;
      assert.equal(result.ok, false); assert.equal(result.stage, 'injected_mutate_commit');
      await assertOriginalMutation(root);
      assert.equal(secure.captureSync(root, 'write.txt').target.identity, request.items[0].expected.target.identity);
      assert.equal(secure.captureSync(root, 'remove.txt').target.identity, request.items[1].expected.target.identity);
      await fsp.writeFile(path.join(root, 'index.lock'), 'new-lock', { flag: 'wx' });
    });
    await test('committed mutation with lost response is rechecked without replay and its lock is cleaned on process exit', async root => {
      const request = await mutateFixture(root);
      const pending = await copiedHelper(root, 'Environment.Exit(17);', request, '/* SECURE_FILES_MUTATE_AFTER_COMMIT */');
      await assert.rejects(pending.completion);
      assert.equal(pending.child.exitCode, 17);
      assert.equal(await fsp.readFile(path.join(root, 'write.txt'), 'utf8'), 'replacement');
      assert.equal(fs.existsSync(path.join(root, 'remove.txt')), false);
      assert.equal(fs.existsSync(path.join(root, 'index.lock')), false, 'original lock handle must delete only its own file when helper exits');
      assert.equal(secure.captureSync(root, 'write.txt').target.identity, request.items[0].expected.target.identity);
      await fsp.writeFile(path.join(root, 'index.lock'), 'subsequent request', { flag: 'wx' });
    });
    await test('mutate transaction creation failure removes only its own lock', async root => {
      const request = await mutateFixture(root);
      const marker = 'IntPtr tx=CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,15000,"pi-gui secure mutate");';
      const { completion } = await copiedHelper(root, 'Refuse("secure_files_replace_unsupported","injected_transaction_create");' + marker, request, marker);
      const result = await completion;
      assert.equal(result.ok, false); assert.equal(result.stage, 'injected_transaction_create');
      await assertOriginalMutation(root);
      await fsp.writeFile(path.join(root, 'index.lock'), 'new-lock', { flag: 'wx' });
    });
    await test('mutate existing index lock is preserved and prevents all mutation', async root => {
      const request = await mutateFixture(root);
      await fsp.writeFile(path.join(root, 'index.lock'), 'unrelated-lock');
      const identity = (await fsp.stat(path.join(root, 'index.lock'), { bigint: true })).ino;
      const result = await nativeRequest(root, request);
      assert.equal(result.ok, false);
      await assertOriginalMutation(root);
      assert.equal(await fsp.readFile(path.join(root, 'index.lock'), 'utf8'), 'unrelated-lock');
      assert.equal((await fsp.stat(path.join(root, 'index.lock'), { bigint: true })).ino, identity);
    });
    await test('mutate requires every root to have an independent scope authorization', async root => {
      const request = await mutateFixture(root);
      delete request.authorizations;
      const result = await nativeRequest(root, request);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'secure_files_authorization_required');
      await assertOriginalMutation(root);
      assert.equal(fs.existsSync(path.join(root, 'index.lock')), false);
    });
    await test('mutate rejects stale authorization even when target identity survives', async root => {
      const request = await mutateFixture(root);
      await fsp.rename(root, root + '-old'); await fsp.mkdir(root);
      await fsp.rename(path.join(root + '-old', 'write.txt'), path.join(root, 'write.txt'));
      await fsp.rename(path.join(root + '-old', 'remove.txt'), path.join(root, 'remove.txt'));
      const result = await nativeRequest(root, request);
      assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_stale');
      await assertOriginalMutation(root);
      assert.equal(fs.existsSync(path.join(root, 'index.lock')), false);
    });
    await test('mutate independently authorizes worktree and index roots', async root => {
      const request = await mutateFixture(root), indexRoot = path.join(root, 'git-dir');
      await fsp.mkdir(indexRoot); await fsp.writeFile(path.join(indexRoot, 'index'), 'index-original');
      const indexWitness = secure.captureSync(indexRoot);
      request.items.push({ op: 'write', root: indexRoot, path: 'index', expected: secure.captureSync(indexRoot, 'index'), bytes: Buffer.from('index-updated').toString('base64') });
      request.lock = { root: indexRoot, path: 'index.lock', rootWitness: indexWitness };
      let result = await nativeRequest(root, request);
      assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_authorization_required');
      await assertOriginalMutation(root);
      assert.equal(await fsp.readFile(path.join(indexRoot, 'index'), 'utf8'), 'index-original');
      request.authorizations.push({ root: indexRoot, witness: indexWitness });
      result = await nativeRequest(root, request);
      assert.deepEqual(result, { ok: true, value: { committed: true } });
      assert.equal(await fsp.readFile(path.join(indexRoot, 'index'), 'utf8'), 'index-updated');
      assert.equal(await fsp.readFile(path.join(root, 'write.txt'), 'utf8'), 'replacement');
      assert.equal(fs.existsSync(path.join(root, 'remove.txt')), false);
      await fsp.writeFile(path.join(indexRoot, 'index.lock'), 'new-lock', { flag: 'wx' });
    });
    await test('mutate rejects changed bytes size and mtime without publishing another item', async root => {
      const request = await mutateFixture(root);
      const file = path.join(root, 'write.txt'), previous = await fsp.stat(file);
      await fsp.writeFile(file, 'changed!');
      await fsp.utimes(file, previous.atime, previous.mtime);
      const result = await nativeRequest(root, request);
      assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_stale');
      assert.equal(await fsp.readFile(file, 'utf8'), 'changed!');
      assert.equal(await fsp.readFile(path.join(root, 'remove.txt'), 'utf8'), 'retain-until-commit');
      await fsp.writeFile(path.join(root, 'index.lock'), 'new-lock', { flag: 'wx' });
    });
    await test('mutate creates an authorized missing target and refuses a same-name conflict', async root => {
      const request = await mutateFixture(root);
      request.items[0] = { op: 'write', root, path: 'new.txt', expected: secure.captureSync(root, 'new.txt'), bytes: Buffer.from('new-content').toString('base64') };
      await fsp.writeFile(path.join(root, 'new.txt'), 'unrelated-file');
      let result = await nativeRequest(root, request);
      assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_stale');
      assert.equal(await fsp.readFile(path.join(root, 'new.txt'), 'utf8'), 'unrelated-file');
      assert.equal(await fsp.readFile(path.join(root, 'remove.txt'), 'utf8'), 'retain-until-commit');
      await fsp.unlink(path.join(root, 'new.txt'));
      result = await nativeRequest(root, request);
      assert.deepEqual(result, { ok: true, value: { committed: true } });
      assert.equal(await fsp.readFile(path.join(root, 'new.txt'), 'utf8'), 'new-content');
      assert.equal(fs.existsSync(path.join(root, 'remove.txt')), false);
    });
    await test('list supplies complete witnesses for subsequent reads', async root => {
      await fsp.mkdir(path.join(root, 'bucket'));
      await fsp.writeFile(path.join(root, 'bucket', 'a.txt'), 'alpha');
      const dir = secure.captureSync(root, 'bucket');
      const listing = secure.listSync(root, 'bucket', { witness: dir });
      assert.deepEqual(listing.entries.map(e => e.name), ['a.txt']);
      assert.equal(listing.entries[0].witness.parents[0].name, 'bucket');
      assert.deepEqual(secure.readSync(root, 'bucket/a.txt', { witness: listing.entries[0].witness }).bytes, Buffer.from('alpha'));
    });
    await test('large files stay within list and bounded-read budgets', async root => {
      await fsp.mkdir(path.join(root, 'bucket'));
      const large = Buffer.alloc(8 * 1024 * 1024 + 1, 0x5a);
      await fsp.writeFile(path.join(root, 'bucket', 'large.bin'), large);
      const captured = secure.captureSync(root, 'bucket/large.bin');
      assert.equal(captured.target.type, 'file');
      assert.equal(captured.target.size, large.length);
      assert.equal(Object.prototype.hasOwnProperty.call(captured.target, 'contentHash'), false);
      const listing = secure.listSync(root, 'bucket');
      assert.equal(listing.entries.length, 1);
      assert.equal(Object.prototype.hasOwnProperty.call(listing.entries[0].witness.target, 'contentHash'), false);
      const head = secure.readSync(root, 'bucket/large.bin', { witness: captured, maxBytes: 16 });
      assert.equal(head.bytes.length, 16);
      assert.equal(head.bytes.every(byte => byte === 0x5a), true);
    });
    await test('move binds a larger than eight MiB source with streamed content proof', async root => {
      const large = Buffer.alloc(8 * 1024 * 1024 + 17, 0x42);
      await fsp.mkdir(path.join(root, 'dst'));
      await fsp.writeFile(path.join(root, 'large.bin'), large);
      const sourceWitness = secure.captureSync(root, 'large.bin');
      const destWitness = secure.captureSync(root, 'dst');
      assert.equal(Object.prototype.hasOwnProperty.call(sourceWitness.target, 'contentHash'), false, 'large witnesses stay bounded; move hashes the pinned object explicitly');
      const moved = secure.moveSync(root, 'large.bin', 'dst/large.bin', { sourceWitness, destParentWitness: destWitness });
      assert.equal(moved.witness.target.size, large.length);
      assert.equal(fs.existsSync(path.join(root, 'large.bin')), false);
      assert.equal((await fsp.stat(path.join(root, 'dst', 'large.bin'))).size, large.length);
      assert.equal((await fsp.readFile(path.join(root, 'dst', 'large.bin'))).equals(large), true);
    });
    await test('mutate write input above the bounded request budget fails closed without touching the target', async root => {
      const original = Buffer.from('original');
      await fsp.writeFile(path.join(root, 'large-target.txt'), original);
      const rootWitness = secure.captureSync(root);
      const expected = secure.captureSync(root, 'large-target.txt');
      const replacement = Buffer.alloc(8 * 1024 * 1024 + 23, 0x24);
      refused(() => secure.mutateSync([
        { op: 'write', root, path: 'large-target.txt', expected, bytes: replacement },
      ], {
        authorizations: [{ root, witness: rootWitness }],
        lock: { root, path: 'index.lock', rootWitness },
      }), 'secure_files_batch_budget');
      assert.equal((await fsp.readFile(path.join(root, 'large-target.txt'))).equals(original), true);
      assert.equal(fs.existsSync(path.join(root, 'index.lock')), false);
    });
    await test('mutate rejects nested lock paths until their parent chain is independently witnessed', async root => {
      await fsp.mkdir(path.join(root, 'git-dir'));
      await fsp.writeFile(path.join(root, 'write.txt'), 'original');
      const rootWitness = secure.captureSync(root);
      const expected = secure.captureSync(root, 'write.txt');
      refused(() => secure.mutateSync([
        { op: 'write', root, path: 'write.txt', expected, bytes: Buffer.from('replacement') },
      ], {
        authorizations: [{ root, witness: rootWitness }],
        lock: { root, path: 'git-dir/index.lock', rootWitness },
      }), 'secure_files_lock_invalid');
      assert.equal(await fsp.readFile(path.join(root, 'write.txt'), 'utf8'), 'original');
      assert.equal(fs.existsSync(path.join(root, 'git-dir', 'index.lock')), false);
    });
    await test('transactional move binds source and independent destination and preserves bytes', async root => {
      await fsp.mkdir(path.join(root, 'src')); await fsp.mkdir(path.join(root, 'dst'));
      await fsp.writeFile(path.join(root, 'src', 'a.txt'), 'alpha');
      const source = secure.captureSync(root, 'src/a.txt');
      const dest = secure.captureSync(root, 'dst');
      const moved = secure.moveSync(root, 'src/a.txt', 'dst/a.txt', { sourceWitness: source, destParentWitness: dest });
      assert.equal(moved.witness.target.contentHash, source.target.contentHash);
      assert.notEqual(moved.witness.target.identity, source.target.identity, 'copy/delete publishes a new object');
      assert.equal(fs.existsSync(path.join(root, 'src', 'a.txt')), false);
      assert.equal(await fsp.readFile(path.join(root, 'dst', 'a.txt'), 'utf8'), 'alpha');
      secure.removeSync(root, 'dst/a.txt', { witness: moved.witness });
      assert.equal(fs.existsSync(path.join(root, 'dst', 'a.txt')), false);
    });
    await test('move collision preserves source and unrelated target', async root => {
      await fsp.mkdir(path.join(root, 'dst'));
      await fsp.writeFile(path.join(root, 'a.txt'), 'source');
      await fsp.writeFile(path.join(root, 'dst', 'a.txt'), 'target');
      const source = secure.captureSync(root, 'a.txt'), dest = secure.captureSync(root, 'dst');
      refused(() => secure.moveSync(root, 'a.txt', 'dst/a.txt', { sourceWitness: source, destParentWitness: dest }));
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'source');
      assert.equal(await fsp.readFile(path.join(root, 'dst', 'a.txt'), 'utf8'), 'target');
    });
    await test('move with an empty destination parent fails closed after pre-create reparse mutation', async root => {
      const destination = path.join(root, 'dst'), outside = root + '-outside';
      await fsp.mkdir(destination); await fsp.mkdir(outside);
      await fsp.writeFile(path.join(root, 'a.txt'), 'source');
      await fsp.writeFile(path.join(outside, 'a.txt'), 'sentinel');
      const sourceWitness = secure.captureSync(root, 'a.txt'), destParentWitness = secure.captureSync(root, 'dst');
      const sentinel = await fsp.stat(path.join(outside, 'a.txt'), { bigint: true });
      const gate = path.join(root, 'ready'), release = path.join(root, 'release');
      const { completion, child } = await copiedHelper(root, detachedGate(gate, release), { op: 'move', root, path: 'a.txt', destRoot: root, destPath: 'dst/a.txt', sourceWitness, destParentWitness }, '/* SECURE_FILES_MOVE_BEFORE_COPY */');
      try {
        const deadline = Date.now() + 20000;
        while (!fs.existsSync(gate)) { if (Date.now() > deadline) throw new Error('native move gate not reached'); await new Promise(resolve => setTimeout(resolve, 10)); }
        await assert.rejects(fsp.rename(root, root + '-stolen'));
        await assert.rejects(fsp.rename(destination, destination + '-stolen'));
        assert.equal(fs.existsSync(path.join(destination, 'a.txt')), false, 'fixture must reach the pre-create move gate');
        const attack = await installJunction(root, destination, outside);
        assert.equal(attack.opened, false, `destination allowed a reparse-capable write handle: ${JSON.stringify(attack)}`);
        assert.equal(attack.set, false);
        const attributeOnly = await installJunction(root, destination, outside, '0x100');
        assert.equal(attributeOnly.set, true, `this Windows/NTFS fixture must prove the empty-parent reparse case: ${JSON.stringify(attributeOnly)}`);
        await fsp.writeFile(release, 'release');
        const result = await completion;
        assert.equal(result.ok, false, `reparse-mutated destination must fail closed: ${JSON.stringify(result)}`);
        assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'source');
        assert.equal(await fsp.readFile(path.join(outside, 'a.txt'), 'utf8'), 'sentinel');
        assert.equal((await fsp.stat(path.join(outside, 'a.txt'), { bigint: true })).ino, sentinel.ino);
      } finally { if (child.exitCode === null) { await fsp.writeFile(release, 'release'); await completion; } }
      await fsp.rmdir(destination).catch(() => {});
      assert.equal(await fsp.readFile(path.join(outside, 'a.txt'), 'utf8'), 'sentinel');
    });
    await test('move publishes authorized bytes when a non-empty destination parent refuses reparse mutation', async root => {
      const destination = path.join(root, 'dst'), outside = root + '-outside';
      await fsp.mkdir(destination); await fsp.mkdir(outside);
      await fsp.writeFile(path.join(destination, 'occupant.txt'), 'occupied');
      await fsp.writeFile(path.join(root, 'a.txt'), 'source');
      await fsp.writeFile(path.join(outside, 'a.txt'), 'sentinel');
      const sourceWitness = secure.captureSync(root, 'a.txt'), destParentWitness = secure.captureSync(root, 'dst');
      const sentinel = await fsp.stat(path.join(outside, 'a.txt'), { bigint: true });
      const gate = path.join(root, 'ready'), release = path.join(root, 'release');
      const { completion, child } = await copiedHelper(root, detachedGate(gate, release), { op: 'move', root, path: 'a.txt', destRoot: root, destPath: 'dst/a.txt', sourceWitness, destParentWitness }, '/* SECURE_FILES_MOVE_BEFORE_COPY */');
      try {
        const deadline = Date.now() + 20000;
        while (!fs.existsSync(gate)) { if (Date.now() > deadline) throw new Error('native move gate not reached'); await new Promise(resolve => setTimeout(resolve, 10)); }
        const attack = await installJunction(root, destination, outside, '0x100');
        assert.equal(attack.set, false, `non-empty destination accepted reparse mutation: ${JSON.stringify(attack)}`);
        await fsp.writeFile(release, 'release');
        const result = await completion;
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(await fsp.readFile(path.join(destination, 'a.txt'), 'utf8'), 'source');
        assert.equal(result.value.witness.target.contentHash, sourceWitness.target.contentHash);
        assert.equal(fs.existsSync(path.join(root, 'a.txt')), false);
        assert.equal(await fsp.readFile(path.join(outside, 'a.txt'), 'utf8'), 'sentinel');
        assert.equal((await fsp.stat(path.join(outside, 'a.txt'), { bigint: true })).ino, sentinel.ino);
      } finally { if (child.exitCode === null) { await fsp.writeFile(release, 'release'); await completion; } }
    });
    await test('move reparse replacement before target creation is refused and never crosses the junction', async root => {
      const destination = path.join(root, 'dst'), outside = root + '-outside';
      await fsp.mkdir(destination); await fsp.mkdir(outside);
      await fsp.writeFile(path.join(destination, 'occupant.txt'), 'occupied');
      await fsp.writeFile(path.join(root, 'a.txt'), 'source');
      await fsp.writeFile(path.join(outside, 'a.txt'), 'sentinel');
      const sourceWitness = secure.captureSync(root, 'a.txt'), destParentWitness = secure.captureSync(root, 'dst');
      const sentinel = await fsp.stat(path.join(outside, 'a.txt'), { bigint: true });
      const gate = path.join(root, 'ready'), release = path.join(root, 'release');
      const { completion, child } = await copiedHelper(root, detachedGate(gate, release), { op: 'move', root, path: 'a.txt', destRoot: root, destPath: 'dst/a.txt', sourceWitness, destParentWitness }, '/* SECURE_FILES_MOVE_BEFORE_COMMIT */');
      try {
        const deadline = Date.now() + 20000;
        while (!fs.existsSync(gate)) { if (Date.now() > deadline) throw new Error('native post-create move gate not reached'); await new Promise(resolve => setTimeout(resolve, 10)); }
        const attack = await installJunction(root, destination, outside);
        assert.equal(attack.opened, false, `created move target already exists under the pinned parent: ${JSON.stringify(attack)}`);
        assert.equal(attack.set, false);
        const attributeOnly = await installJunction(root, destination, outside, '0x100');
        assert.equal(attributeOnly.set, false, `non-empty destination accepted post-create reparse mutation: ${JSON.stringify(attributeOnly)}`);
        const fileHandleAttack = await installJunction(root, path.join(destination, 'a.txt'), outside);
        assert.equal(fileHandleAttack.set, false, `transaction-held file accepted reparse mutation: ${JSON.stringify(fileHandleAttack)}`);
        await fsp.writeFile(release, 'release');
        const result = await completion;
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(await fsp.readFile(path.join(outside, 'a.txt'), 'utf8'), 'sentinel');
        assert.equal((await fsp.stat(path.join(outside, 'a.txt'), { bigint: true })).ino, sentinel.ino);
        assert.equal(await fsp.readFile(path.join(destination, 'a.txt'), 'utf8'), 'source');
        assert.equal(fs.existsSync(path.join(root, 'a.txt')), false);
      } finally { if (child.exitCode === null) { await fsp.writeFile(release, 'release'); await completion; } }
    });
    await test('write final publication rejects reparse mutation and preserves both independent objects', async root => {
      const parent = path.join(root, 'dst'), outside = root + '-outside';
      await fsp.mkdir(parent); await fsp.mkdir(outside);
      await fsp.writeFile(path.join(parent, 'a.txt'), 'original');
      await fsp.writeFile(path.join(outside, 'a.txt'), 'sentinel');
      const expected = secure.captureSync(root, 'dst/a.txt');
      const before = await fsp.stat(path.join(outside, 'a.txt'), { bigint: true });
      const gate = path.join(root, 'ready'), release = path.join(root, 'release');
      const literal = value => '@"' + value.replace(/"/g, '""') + '"';
      const injected = `System.IO.File.WriteAllText(${literal(gate)},"ready");var stop=DateTime.UtcNow.AddSeconds(20);while(!System.IO.File.Exists(${literal(release)})){if(DateTime.UtcNow>stop)Refuse("secure_files_refused","gate_timeout");System.Threading.Thread.Sleep(5);}`;
      const { completion, child } = await copiedHelper(root, injected, { op: 'write', root, path: 'dst/a.txt', expected, bytes: Buffer.from('replacement').toString('base64') });
      try {
        const deadline = Date.now() + 20000;
        while (!fs.existsSync(gate)) { if (Date.now() > deadline) throw new Error('native write gate not reached'); await new Promise(resolve => setTimeout(resolve, 10)); }
        for (const location of [parent, path.join(parent, 'a.txt')]) {
          for (const access of ['0x40000000', '0x100', '0x40000', '0']) {
            const attack = await installJunction(root, location, outside, access);
            assert.equal(attack.set, false, `write publication accepted reparse mutation on ${path.basename(location)} access ${access}: ${JSON.stringify(attack)}`);
          }
        }
        await fsp.writeFile(release, 'release');
        const result = await completion;
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(await fsp.readFile(path.join(parent, 'a.txt'), 'utf8'), 'replacement');
        assert.equal(await fsp.readFile(path.join(outside, 'a.txt'), 'utf8'), 'sentinel');
        assert.equal((await fsp.stat(path.join(outside, 'a.txt'), { bigint: true })).ino, before.ino);
      } finally { if (child.exitCode === null) { await fsp.writeFile(release, 'release'); await completion; } }
    });
    await test('same-name replacement rejects stale file identity', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'old');
      const witness = secure.captureSync(root, 'a.txt');
      await fsp.rename(path.join(root, 'a.txt'), path.join(root, 'old.txt'));
      await fsp.writeFile(path.join(root, 'a.txt'), 'new');
      refused(() => secure.removeSync(root, 'a.txt', { witness }));
      refused(() => secure.readSync(root, 'a.txt', { witness }));
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'new');
    });
    await test('same original file moved out with its parent rejects old scope', async root => {
      await fsp.mkdir(path.join(root, 'bucket'));
      await fsp.writeFile(path.join(root, 'bucket', 'a.txt'), 'old');
      const witness = secure.captureSync(root, 'bucket/a.txt');
      await fsp.rename(path.join(root, 'bucket'), path.join(root, 'old-bucket'));
      await fsp.mkdir(path.join(root, 'bucket'));
      await fsp.rename(path.join(root, 'old-bucket', 'a.txt'), path.join(root, 'bucket', 'a.txt'));
      refused(() => secure.removeSync(root, 'bucket/a.txt', { witness }));
      assert.equal(await fsp.readFile(path.join(root, 'bucket', 'a.txt'), 'utf8'), 'old');
    });
    await test('whole-root replacement rejects old root witness', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'old');
      const witness = secure.captureSync(root, 'a.txt');
      await fsp.rename(root, root + '-old'); await fsp.mkdir(root);
      await fsp.rename(path.join(root + '-old', 'a.txt'), path.join(root, 'a.txt'));
      refused(() => secure.removeSync(root, 'a.txt', { witness }));
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'old');
    });
    await test('static external junction refuses reads writes removes and enumeration', async root => {
      const outside = root + '-outside'; await fsp.mkdir(outside);
      await fsp.writeFile(path.join(outside, 'sentinel.txt'), 'sentinel');
      await fsp.symlink(outside, path.join(root, 'link'), 'junction');
      const before = await fsp.stat(path.join(outside, 'sentinel.txt'), { bigint: true });
      refused(() => secure.captureSync(root, 'link/sentinel.txt'));
      refused(() => secure.readSync(root, 'link/sentinel.txt'));
      refused(() => secure.writeSync(root, 'link/new.txt', Buffer.from('bad')));
      refused(() => secure.listSync(root, 'link'));
      assert.equal(await fsp.readFile(path.join(outside, 'sentinel.txt'), 'utf8'), 'sentinel');
      assert.equal((await fsp.stat(path.join(outside, 'sentinel.txt'), { bigint: true })).ino, before.ino);
      assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false);
    });
    await test('destination replacement refuses and retains source', async root => {
      await fsp.mkdir(path.join(root, 'dst')); await fsp.writeFile(path.join(root, 'a.txt'), 'source');
      const source = secure.captureSync(root, 'a.txt'), dest = secure.captureSync(root, 'dst');
      await fsp.rename(path.join(root, 'dst'), path.join(root, 'old-dst')); await fsp.mkdir(path.join(root, 'dst'));
      refused(() => secure.moveSync(root, 'a.txt', 'dst/a.txt', { sourceWitness: source, destParentWitness: dest }));
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'source');
      assert.equal(fs.existsSync(path.join(root, 'dst', 'a.txt')), false);
    });
    await test('hardlink refuses file authorization', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'source'); await fsp.link(path.join(root, 'a.txt'), path.join(root, 'b.txt'));
      refused(() => secure.captureSync(root, 'a.txt'));
      refused(() => secure.readSync(root, 'a.txt'));
    });
    await test('unknown witness refuses remove and leaves source', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), 'source');
      refused(() => secure.removeSync(root, 'a.txt'));
      refused(() => secure.removeSync(root, 'a.txt', { witness: { target: { identity: 'unknown' } } }));
      assert.equal(await fsp.readFile(path.join(root, 'a.txt'), 'utf8'), 'source');
    });
    await test('missing leaf capture is distinct from inaccessible parent', async root => {
      const missing = secure.captureSync(root, 'missing.txt');
      assert.equal(missing.target.type, 'missing');
      assert.equal(missing.target.identity, null);
      refused(() => secure.readSync(root, 'missing.txt'), 'secure_files_not_found');
      refused(() => secure.captureSync(root, 'missing-parent/file.txt'), 'secure_files_not_found');
    });
    await test('bounded head tail and batched reads preserve authorization', async root => {
      await fsp.writeFile(path.join(root, 'a.txt'), '0123456789');
      const witness = secure.captureSync(root, 'a.txt');
      assert.equal(secure.readSync(root, 'a.txt', { witness, maxBytes: 3 }).bytes.toString(), '012');
      assert.equal(secure.readSync(root, 'a.txt', { witness, maxBytes: 3, offset: 'tail' }).bytes.toString(), '789');
      const rows = secure.readManySync(root, [{ path: 'a.txt', witness }], { maxBytes: 3 });
      assert.equal(rows[0].bytes.toString(), '012');
      assert.equal(rows[0].witness.target.identity, witness.target.identity);
    });
    await test('read serialization preserves Unicode metadata, every byte, mixed failures and full-object proofs', async root => {
      const name = "中😀'&[]{}.bin", bytes = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 256));
      await fsp.writeFile(path.join(root, name), bytes);
      const witness = await secure.capture(root, name), hash = createHash('sha256').update(bytes).digest('hex');
      for (const [maxBytes, offset] of [[bytes.length, 0], [13, 0], [13, 'tail'], [0, 0]]) {
        const value = await secure.read(root, name, { witness, maxBytes, offset });
        const start = offset === 'tail' ? bytes.length - maxBytes : offset;
        assert.deepEqual(value.bytes, bytes.subarray(start, start + maxBytes));
        assert.equal(value.bytesRead, value.bytes.length);assert.equal(value.witness.target.contentHash, hash);
        const stale = structuredClone(witness);stale.target.contentHash = '0'.repeat(64);
        await assert.rejects(secure.read(root, name, { witness: stale, maxBytes, offset }), { code: 'secure_files_stale' });
      }
      const id = '1caf620d-eb3c-44a4-a284-862dc04d407b';
      const response = await nativeRequest(root, { version: 1, id, request: { op: 'readMany', root,
        items: [{ path: name, witness }, { path: 'missing.bin' }, { path: name, witness }], maxBytes: bytes.length } });
      assert.equal(response.id, id);assert.equal(response.response.ok, true);
      const rows = response.response.value;assert.equal(rows.length, 3);
      assert.equal(rows[1].failed, true);assert.equal(rows[1].code, 'secure_files_not_found');
      for (const row of [rows[0], rows[2]]) {
        assert.equal(row.path, name);assert.equal(row.bytes, bytes.toString('base64'));
        assert.equal(row.bytesRead, bytes.length);assert.equal(row.truncated, false);
        assert.equal(row.witness.target.contentHash, hash);assert.equal(row.witness.target.identity, witness.target.identity);
      }
    });
    for (const size of [4 * 1024 * 1024, 6 * 1024 * 1024, 7 * 1024 * 1024, 8 * 1024 * 1024, 8 * 1024 * 1024 + 1]) {
      await test(`raw ${size} bytes preserve hashes and report actual truncation`, async root => {
        const original = Buffer.alloc(size, 0x68);original[0]=0x61;original[original.length-1]=0x7a;
        await fsp.writeFile(path.join(root, 'large.bin'), original);
        const rootWitness = await secure.capture(root);
        const value = await secure.read(root, 'large.bin', { rootWitness, maxBytes: 8 * 1024 * 1024 });
        const expected = original.subarray(0, 8 * 1024 * 1024);
        assert.equal(value.bytesRead, expected.length);assert.equal(value.bytes.length, expected.length);
        assert.equal(createHash('sha256').update(value.bytes).digest('hex'), createHash('sha256').update(expected).digest('hex'));
        assert.equal(value.truncated, size > expected.length);assert.equal(value.offset, 0);
        if (size <= 8 * 1024 * 1024) {
          const target = await secure.capture(root, 'copy.bin', { rootWitness });
          const copied = await secure.write(root, 'copy.bin', original, { expected: target, rootWitness });
          assert.equal(copied.witness.target.contentHash, createHash('sha256').update(original).digest('hex'));
        }
      });
    }
    await test('partial directory creation reports uncertain publication and retains observable created parents', async root => {
      const rootWitness = await secure.capture(root);
      const marker = '/* SECURE_FILES_DIRECTORY_AFTER_CREATE */';
      const injected = 'Refuse("secure_files_refused","injected_directory_result");';
      const pending = await copiedHelper(root, injected, { op: 'ensureDir', root, path: 'new/nested', rootWitness }, marker);
      const result = await pending.completion;
      assert.equal(result.ok, false);assert.equal(result.code, 'secure_files_commit_unknown');
      assert.equal(result.commitState, 'unknown');assert.equal(result.stage, 'injected_directory_result');
      assert.equal((await fsp.stat(path.join(root, 'new'))).isDirectory(), true);
      assert.equal(fs.existsSync(path.join(root, 'new/nested')), false);
      assert.equal((await secure.capture(root)).target.identity, rootWitness.target.identity);
    });
    await test('native metadata structure is bounded before deserialization and quoted delimiters are ordinary data', async root => {
      const request = { op: 'capture', root, path: '.', padding: Array.from({ length: 40000 }, () => ({})) };
      const refused = await nativeRequest(root, request);
      assert.equal(refused.ok, false);assert.equal(refused.code, 'secure_files_metadata_budget');
      const id = 'e4902b3f-9fa4-4886-bab2-b01f6ee81814';
      const framed = await nativeRequest(root, { version: 1, id, request });
      assert.equal(framed.id, id);assert.equal(framed.response.code, 'secure_files_metadata_budget');
      const scalars = await nativeRequest(root, { op: 'capture', root, path: '.', padding: Array(270000).fill(0) });
      assert.equal(scalars.code, 'secure_files_metadata_budget');
      let nested = [];for (let depth = 0; depth < 65; depth++) nested = [nested];
      const deep = await nativeRequest(root, { op: 'capture', root, path: '.', padding: nested });
      assert.equal(deep.code, 'secure_files_metadata_budget');
      const accepted = await nativeRequest(root, { op: 'capture', root, path: '.', padding: '{["\\]}'.repeat(40000) });
      assert.equal(accepted.ok, true);assert.equal(accepted.value.target.type, 'dir');
    });
    await test('native structure scanner refuses alternate serializer syntax before graph allocation', async root => {
      const id = 'e4902b3f-9fa4-4886-bab2-b01f6ee81814';
      const prefix = '{"version":1,"id":"' + id + '","request":';
      const attack = prefix + "{'pad':',\"','x':[" + Array(32770).fill('{}').join(',') + "],'tail':'\"'}}";
      const refused = await nativeRequest(root, attack);
      assert.equal(refused.id, id);assert.equal(refused.response.ok, false);
      assert.equal(refused.response.code, 'secure_files_protocol_invalid');assert.equal(refused.response.stage, 'request_syntax');
      for (const raw of ['{op:"capture"}', '{true:0}', '{"padding":undefined}', '{"padding":NaN}']) {
        const result = await nativeRequest(root, prefix + raw + '}');
        assert.equal(result.id, id);assert.equal(result.response.code, 'secure_files_protocol_invalid');
      }
      const result = await nativeRequest(root, { op: 'capture', root, path: '.', padding: [null, true, false, -1.25e-30, "'\"\\{}[]"] });
      assert.equal(result.ok, true);assert.equal(result.value.target.type, 'dir');
    });
    await test('maximum read batch retains ordinary complete witnesses within the structure budget', async root => {
      await fsp.writeFile(path.join(root, 'small.txt'), 'x');
      const witness = await secure.capture(root, 'small.txt');
      const rows = await secure.readMany(root, Array.from({ length: 1024 }, () => ({ path: 'small.txt', witness })), { maxBytes: 1 });
      assert.equal(rows.length, 1024);assert.equal(rows.reduce((total, row) => total + row.bytesRead, 0), 1024);
      for (const row of rows) { assert.deepEqual(row.bytes, Buffer.from('x'));assert.equal(row.witness.target.identity, witness.target.identity); }
    });
    await test('message-local witness scopes retain independent authorization, logical budgets and sync framing', async root => {
      const original=Buffer.from('scoped\0\n正文');await fsp.writeFile(path.join(root,'scoped.txt'),original);
      const witness=await secure.capture(root,'scoped.txt'),{root:info,rootChain,parents}=witness;
      const scope={root:info,rootChain,parents},compact={version:1,path:witness.path,scopeIndex:0,target:witness.target};
      const id='17075026-5b7c-4d83-b18d-3fb72f45b2b1';
      const request={op:'readMany',root,maxBytes:original.length,items:[{path:witness.path,witness:compact},{path:witness.path,witness:{...compact,target:{...compact.target,identity:'replacement'}}}]};
      const frame={version:1,id,witnessFormat:'scopes-v1',witnessScopes:[scope],request};
      const result=await nativeRequest(root,frame);assert.equal(result.response.ok,true);
      const rows=result.response.value;assert.equal(result.response.witnessFormat,'scopes-v1');
      const returnedScope=result.response.witnessScopes[rows[0].witness.scopeIndex];
      const directoryIdentity=value=>({name:value.name,type:value.type,identity:value.identity});
      assert.deepEqual(directoryIdentity(returnedScope.root),directoryIdentity(scope.root));
      assert.deepEqual(returnedScope.rootChain.map(directoryIdentity),scope.rootChain.map(directoryIdentity));
      assert.deepEqual(returnedScope.parents.map(directoryIdentity),scope.parents.map(directoryIdentity));
      assert.equal(rows[0].bytesRead,original.length);assert.deepEqual(Buffer.from(rows[0].bytes,'base64'),original);
      assert.equal(rows[0].witness.target.contentHash,createHash('sha256').update(original).digest('hex'));
      assert.equal(rows[1].failed,true);assert.equal(rows[1].code,'secure_files_stale');
      for(const bad of [-1,0.5,1,'0']){
        const refusal=await nativeRequest(root,{...frame,request:{...request,items:[{path:witness.path,witness:{...compact,scopeIndex:bad}}]}});
        assert.equal(refusal.response.ok,false);assert.equal(refusal.response.code,'secure_files_protocol_invalid');
      }
      const inflated={...scope,root:{...info,padding:'x'.repeat(5000)}};
      const refused=await nativeRequest(root,{...frame,witnessScopes:[inflated],request:{...request,items:Array.from({length:1024},()=>request.items[0])}});
      assert.equal(refused.response.ok,false);assert.equal(refused.response.code,'secure_files_metadata_budget');assert.equal(refused.response.stage,'expanded_request');
      const recovered=await secure.read(root,witness.path,{witness,maxBytes:original.length});assert.deepEqual(recovered.bytes,original);
    });
    await test('batch raw total has a provable bound and an over-budget response does not poison subsequent requests', async root => {
      const bytes = Buffer.alloc(4 * 1024 * 1024, 0x73);
      await fsp.writeFile(path.join(root, 'one.bin'), bytes);await fsp.writeFile(path.join(root, 'two.bin'), bytes);
      const rootWitness = await secure.capture(root);
      const rows = await secure.readMany(root, ['one.bin', 'two.bin'], { rootWitness, maxBytes: bytes.length });
      assert.equal(rows.reduce((total, row) => total + row.bytesRead, 0), 8 * 1024 * 1024);
      for (const row of rows) assert.equal(createHash('sha256').update(row.bytes).digest('hex'), createHash('sha256').update(bytes).digest('hex'));
      await assert.rejects(secure.readMany(root, ['one.bin', 'two.bin', 'one.bin'], { rootWitness, maxBytes: bytes.length }), error => error.code === 'secure_files_batch_budget');
      const recovered = await secure.read(root, 'one.bin', { rootWitness, maxBytes: bytes.length });
      assert.equal(recovered.bytes.length, bytes.length);assert.deepEqual(recovered.bytes, bytes);
    });
  } finally {
    // This path is created directly under os.tmpdir() and never supplied by an external source.
    await fsp.rm(temp, { recursive: true, force: true });
  }
  console.log(`secure-files: ${passed}/${passed + failed} cases passed; ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
