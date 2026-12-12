'use strict';
// Native warm-cache revocation regressions. Every mutation is below a unique
// P1/P0 TEMP fixture; inventory and body reads use the production native reader.
const { assert, fs, os, path, fixture, inside, snapshot } = require('./audit-p0/support.cjs');
const { fileAcl } = require('./fixtures/windows-file-acl.cjs');
const { execFileSync } = require('node:child_process');
const stamp = '2026-12-12T10:00:00.000Z';
const query = 'P5_REVOKED_';
let passed = 0, failed = 0, assertions = 0;
const check = (actual, expected, why) => { assertions++; assert.deepEqual(actual, expected, why); };
const truth = (value, why) => { assertions++; assert.ok(value, why); };
async function test(name, action) {
  try { await action(); passed++; console.log('ok ' + name); }
  catch (error) { failed++; console.error('not ok ' + name + ': ' + (error.stack || error)); }
}

// Reuse the fixed Windows PowerShell/.NET convention from windows-file-acl.cjs
// and the Access-only SDDL pattern from the session-revert native fault suites.
// Paths/SDDL travel only through env; Set-Acl must not request Audit privileges.
function accessAcl(f, mode, sddl = '') {
  truth(inside(f.fixtureRoot, f.file), 'ACL target stays inside this TEMP fixture');
  check(fs.lstatSync(f.file).isSymbolicLink(), false, 'ACL target is an ordinary leaf');
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    $PSModuleAutoLoadingPreference = 'None'
    $section = [Security.AccessControl.AccessControlSections]::Access
    $info = [IO.FileInfo]::new($env:PI_GUI_TEST_ACL_FILE)
    if ($env:PI_GUI_TEST_ACL_MODE -eq 'restore') {
      $acl = [Security.AccessControl.FileSecurity]::new()
      $acl.SetSecurityDescriptorSddlForm($env:PI_GUI_TEST_ACL_SDDL, $section)
      $info.SetAccessControl($acl)
    } elseif ($env:PI_GUI_TEST_ACL_MODE -eq 'deny') {
      $source = $info.GetAccessControl($section)
      $acl = [Security.AccessControl.FileSecurity]::new()
      $acl.SetSecurityDescriptorSddlForm($source.GetSecurityDescriptorSddlForm($section), $section)
      $person = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($person, 'ReadData', 'Deny'))
      $info.SetAccessControl($acl)
    } elseif ($env:PI_GUI_TEST_ACL_MODE -ne 'read') { throw 'Unknown fixture ACL mode' }
    $info.GetAccessControl($section).GetSecurityDescriptorSddlForm($section)
  `;
  return execFileSync(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, timeout: 30_000,
    env: { ...process.env, PI_GUI_TEST_ACL_FILE: f.file, PI_GUI_TEST_ACL_MODE: mode, PI_GUI_TEST_ACL_SDDL: sddl },
  }).trim();
}

function leafFault(f, kind) {
  let applied = false, saved = null, denialCode = null;
  return {
    get applied() { return applied; },
    get denialCode() { return denialCode; },
    apply() {
      check(applied, false, 'inject exactly one leaf change');
      truth(inside(f.fixtureRoot, f.file));
      if (kind === 'acl') saved = { sddl: accessAcl(f, 'read'), rules: fileAcl(f.file) };
      applied = true; // Restore even if the injection or its qualification fails.
      if (kind === 'delete') {
        fs.unlinkSync(f.file);
        check(snapshot(f.file), { exists: false }, 'the warmed leaf really was deleted');
      } else {
        truth(accessAcl(f, 'deny') !== saved.sddl, 'the leaf DACL actually changed');
        try { fs.readFileSync(f.file); } catch (error) { denialCode = error.code; }
        truth(['EACCES', 'EPERM'].includes(denialCode), 'ordinary fresh ReadData is really denied');
      }
    },
    restore() {
      if (!applied) return;
      if (kind === 'delete') {
        check(snapshot(f.file), { exists: false }, 'reader never recreates a deleted leaf');
        f.write(path.relative(f.fixtureRoot, f.file), f.original);
        fs.utimesSync(f.file, f.stat.atime, f.stat.mtime);
      } else {
        check(accessAcl(f, 'restore', saved.sddl), saved.sddl, 'restore the exact original Access SDDL');
        check(fileAcl(f.file), saved.rules, 'owner/group/protection/rules agree after restoration');
      }
      check(snapshot(f.file), f.before, 'the restored leaf has the exact original bytes and digest');
      applied = false;
    },
  };
}

function noCachedText(response, f) {
  const value = JSON.stringify(response);
  check(value.includes(f.title), false, 'no cached title is published');
  check(value.includes(f.body), false, 'no cached body is published');
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('p5-session-cache-security: 0/0 cases, 0 assertions; 6 skipped (Windows native qualification); skipped cases excluded');
    return;
  }
  const { createSessions } = await import('../server/sessions.js');
  const { createSessionSearch } = await import('../server/session-search.js');
  const secure = await import('../lib/secure-files.js');
  const fixtures = [], faults = [];
  function make(label) {
    const f = fixture('p5-cache-' + label), fixtureRoot = f.root;
    const project = f.mkdir('project'), agent = f.mkdir('agent'), data = f.mkdir('data');
    const bucket = f.mkdir('agent', 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--');
    const title = 'P5_REVOKED_TITLE_' + label, body = 'P5_REVOKED_BODY_' + label;
    const nativeId = 'p5-cache-' + label;
    const original = Buffer.from([
      { type: 'session', version: 3, id: nativeId, timestamp: stamp, cwd: project },
      { type: 'message', id: 'message', parentId: null, timestamp: stamp,
        message: { role: 'user', content: [{ type: 'text', text: body }] } },
      { type: 'session_info', id: 'name', parentId: 'message', timestamp: stamp, name: title },
    ].map(JSON.stringify).join('\n') + '\n');
    const file = f.write(path.relative(fixtureRoot, path.join(bucket, 'native.jsonl')), original);
    if (label.endsWith('-acl')) {
      // Freeze inherited grants as explicit fixture grants before saving the
      // baseline. Windows may add SE_DACL_AUTO_INHERITED when restoring an
      // unprotected DACL (D: -> D:AI); retain exact SDDL/rule restoration checks
      // against a deterministic protected DACL instead of ignoring that flag.
      const initialized = fileAcl(file, { protect: true });
      check(initialized.split(/\r?\n/)[2], 'True', 'ACL fixture starts with a protected DACL and preserves its grants');
    }
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
    const sentinel = f.write('outside/read-only-sentinel', 'P5_CACHE_OUTSIDE_SENTINEL_EXACT_BYTES');
    const runtime = { getCurrentCwd: () => project };
    const sessions = createSessions({ runtime, env: { HOME: fixtureRoot, PI_CODING_AGENT_DIR: agent }, dataDir: data });
    const result = { ...f, fixtureRoot, project, file, original, title, body, nativeId, runtime, sessions,
      stat: fs.statSync(file), before: snapshot(file), sentinel, sentinelBefore: snapshot(sentinel) };
    fixtures.push(result);
    return result;
  }
  function faultFor(f, kind) { const fault = leafFault(f, kind); faults.push(fault); return fault; }
  function sentinelUnchanged(f) { check(snapshot(f.sentinel), f.sentinelBefore, 'outside-session sentinel is unchanged'); }
  async function warmSummary(f) {
    const cold = await f.sessions.list(), warm = await f.sessions.list();
    check(cold.ok, true); check(warm.ok, true); check(warm.sessions.length, 1);
    check(warm.sessions[0].title, f.title); check(warm.sessions[0].sessionId, f.nativeId);
    check(f.sessions._internals.summaryCacheStats().entries, 1, 'native summary facts are really cached');
    truth(f.sessions._internals.summaryCacheStats().bytes > 0);
  }

  try {
    for (const kind of ['delete', 'acl']) {
      await test('native warm summary refuses a leaf after ' + kind + ' and recovers', async () => {
        const f = make('summary-' + kind), fault = faultFor(f, kind);
        await warmSummary(f);
        try {
          fault.apply();
          const refused = await f.sessions.list();
          check(refused.sessions, []); noCachedText(refused, f);
          if (kind === 'acl') {
            check(refused.ok, false); check(refused.code, 'session_lookup_unconfirmed');
            check(f.sessions._internals.summaryCacheStats().entries, 0, 'unconfirmed native read invalidates cached facts');
          } else {
            check(refused.ok, true, 'a leaf absent before enumeration is a confirmed empty inventory');
            // An absent, non-enumerated path may retain bounded facts until
            // expiry/eviction; publication, rather than eager eviction, is the contract.
          }
          sentinelUnchanged(f);
        } finally { fault.restore(); }
        const recovered = await f.sessions.list();
        check(recovered.ok, true); check(recovered.sessions.length, 1); check(recovered.sessions[0].title, f.title);
        check(recovered.sessions[0].sessionId, f.nativeId); sentinelUnchanged(f);
        console.log('cache revocation measurement', JSON.stringify({ stage: 'summary', fault: kind,
          warmSummaryEntries: 1, cachedTextPublished: false, denialCode: fault.denialCode, recovered: true }));
      });
    }

    for (const serial of [false, true]) for (const kind of ['delete', 'acl']) {
      const mode = serial ? 'serial' : 'batch';
      await test('native warm ' + mode + ' search refuses post-inventory leaf ' + kind + ' and recovers', async () => {
        const f = make('search-' + mode + '-' + kind), fault = faultFor(f, kind);
        const reads = [];
        let armed = false, injections = 0;
        const api = { ...f.sessions.forSearch,
          async ownedSessions(...args) {
            const inventory = await f.sessions.forSearch.ownedSessions(...args);
            if (armed) {
              armed = false;
              check(inventory.readUnavailable, false, 'mutation follows a confirmed real native inventory');
              check(inventory.items.length, 1); check(inventory.items[0].title, f.title);
              fault.apply(); injections++;
            }
            return inventory;
          },
          async readCapped(...args) {
            const row = await f.sessions.forSearch.readCapped(...args);
            reads.push({ cap: args[1], row }); return row;
          },
          readCappedBatch: serial ? undefined : async (...args) => {
            const rows = await f.sessions.forSearch.readCappedBatch(...args);
            for (const row of rows) reads.push({ cap: args[1], row });
            return rows;
          },
        };
        const search = createSessionSearch({ runtime: f.runtime, sessions: { forSearch: api } });
        const cold = await search.search(query), warm = await search.search(query);
        check(warm, cold); check(warm.results.length, 1);
        check(warm.results[0].title, f.title);
        truth(warm.results[0].matches.some(match => match.type === 'title' && match.snippet === f.title));
        truth(warm.results[0].matches.some(match => match.type === 'user' && match.snippet === f.body));
        check(search._cacheStats().entries, 1, 'the body parse cache is really warm');
        check(f.sessions._internals.summaryCacheStats().entries, 1, 'the independent summary cache is really warm');
        check(reads.length, 2, 'warming still performs two real native body reads');
        truth(reads.every(read => read.cap > 0 && read.row?.readState === 'complete'
          && read.row?.readVersion?.kind === 'ntfs-oplock-v1'));
        reads.length = 0;
        try {
          armed = true;
          const refused = await search.search(query);
          check(injections, 1); check(reads.length, 1, 'a warm parse still attempts the current native body read');
          truth(reads[0].cap > 0 && (!reads[0].row || reads[0].row.readState !== 'complete'));
          check(refused.ok, true); check(refused.results, []); noCachedText(refused, f);
          check(refused.scanned.sessions, 1); check(refused.scanned.skipped, 1);
          check(refused.scanned.bytes, 0, 'refused body bytes never enter the response or cache');
          check(search._cacheStats().entries, 0, 'a failed fresh body read evicts the warmed parsed body');
          sentinelUnchanged(f);
        } finally { armed = false; fault.restore(); }
        const recovered = await search.search(query);
        const reference = createSessionSearch({ runtime: f.runtime, sessions: f.sessions });
        check(recovered, await reference.search(query), 'recovery response agrees with a fresh parser and authorization');
        check(recovered.results.length, 1); check(recovered.results[0].title, f.title);
        truth(recovered.results[0].matches.some(match => match.type === 'user' && match.snippet === f.body));
        check(search._cacheStats().entries, 1); sentinelUnchanged(f);
        console.log('cache revocation measurement', JSON.stringify({ stage: 'post-inventory body', mode, fault: kind,
          warmSummaryEntries: 1, warmBodyEntries: 1, refusedBodyReads: 1, responseBodyBytes: 0,
          cachedTextPublished: false, denialCode: fault.denialCode, recovered: true }));
      });
    }
  } finally {
    await secure.closeNativeFiles();
    // Retry restoration before cleanup if an earlier assertion or ACL operation
    // threw. Never leave a denied leaf to a blind recursive cleanup.
    for (const fault of faults) fault.restore();
    for (const f of fixtures) {
      sentinelUnchanged(f);
      const resolved = path.resolve(f.fixtureRoot);
      truth(inside(os.tmpdir(), resolved) && path.basename(resolved).startsWith('pi-gui-audit-p0-p5-cache-'));
      check(fs.lstatSync(resolved).isSymbolicLink(), false);
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  console.log(`p5-session-cache-security: ${passed}/${passed + failed} cases, ${assertions} assertions, ${failed} failed; skipped=0`);
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
