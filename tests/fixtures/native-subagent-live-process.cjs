/* Identity snapshots, never PID-only liveness. Commands stay in memory only. */
'use strict';
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = value => createHash('sha256').update(value).digest('hex');
const fail = (code, observation) => { throw Object.assign(Error(code), { safeCode: code, observation }); };
const hasBirth = p => /^\d+$/.test(p?.birth);
function known(p) {
  return Boolean(p && Number.isSafeInteger(p.pid) && p.pid > 0 && hasBirth(p)
    && /^[a-f0-9]{64}$/.test(p.commandSha256) && p.commandKnown !== false);
}
const same = (a, b) => known(a) && known(b) && a.pid === b.pid && a.birth === b.birth && a.commandSha256 === b.commandSha256;
const identityKey = p => [p.pid, p.birth, p.commandSha256].join(':');
function windowsSnapshot({ exec = execFileSync } = {}) {
  if (process.platform !== 'win32') fail('windows_required');
  const script = String.raw`
$rows = @(Get-CimInstance Win32_Process -ErrorAction Stop)
$live = @{}
Get-Process -ErrorAction Stop | ForEach-Object { $live[[int]$_.Id] = $_ }
$rows | ForEach-Object {
  [pscustomobject]@{
    pid = $_.ProcessId
    parent = $_.ParentProcessId
    birth = $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks.ToString() } else { "" })
    name = $_.Name
    command = $_.CommandLine
    exited = -not $live.ContainsKey([int]$_.ProcessId)
    drained = ($_.HandleCount -eq 0)
    exitSignaled = $(if ($_.Name -eq 'Pi GUI.exe' -and -not $_.CommandLine -and $_.HandleCount -eq 0) {
      try { $live[[int]$_.ProcessId].HasExited -eq $true } catch { $false }
    } else { $false })
  }
} | ConvertTo-Json -Compress`;
  let value;
  try { value = JSON.parse(exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 })); }
  catch { fail('process_snapshot_unknown'); }
  const rows = Array.isArray(value) ? value : value ? [value] : [];
  if (!rows.length || rows.some(row => !Number.isSafeInteger(row?.pid)) || new Set(rows.map(p => p.pid)).size !== rows.length) fail('process_snapshot_unknown');
  return rows.map(p => ({ pid: p.pid, parent: p.parent, birth: p.birth, exited: p.exited === true,
    drained: p.drained === true, exitSignaled: p.exitSignaled === true,
    kind: /^(?:node|cmd|bash|conhost|OpenConsole|powershell|git|chrome|electron|Pi GUI)\.exe$/i.test(p.name) ? p.name.toLowerCase() : 'other',
    command: typeof p.command === 'string' ? p.command : '', commandKnown: typeof p.command === 'string' && Boolean(p.command.trim()),
    commandSha256: sha(typeof p.command === 'string' ? p.command : '') }));
}
// Exited Electron helpers can linger in both CIM and Get-Process with
// their command line already released. Require the OS exit signal AND
// a drained handle table. Keep the original parent link for descendants.
function desktopSnapshot({ snapshot = windowsSnapshot } = {}) {
  return snapshot().map(p => p.kind === 'pi gui.exe' && hasBirth(p) && p.commandKnown === false
    && p.drained === true && p.exitSignaled === true ? { ...p, exited: true } : p);
}
function descendants(all, root) {
  if (!known(root) || !all.some(p => same(p, root))) fail('process_identity_unknown');
  const found = new Map([[root.pid, root]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const p of all) {
      const parent = found.get(p.parent);
      if (!parent || found.has(p.pid)) continue;
      if (hasBirth(p) && BigInt(p.birth) < BigInt(parent.birth)) continue; // reused parent PID
      // A short-lived process can exit while CIM retrieves its command. Keep
      // its birth and parent link to discover surviving descendants, but never
      // signal a row that the independent process list confirms has exited.
      if (!known(p) && !(p.exited === true && hasBirth(p))) fail('process_identity_unknown',
        { kind:p.kind || 'other', birthKnown:hasBirth(p), commandKnown:p.commandKnown === true });
      found.set(p.pid, p); changed = true;
    }
  }
  return [...found.values()].filter(p => p.exited !== true);
}
function exitVerdict(observed, all) {
  if (!Array.isArray(all) || !Array.isArray(observed) || !observed.length || observed.some(p => !known(p))) return { confirmed: false, residual: 0, unknown: 1 };
  let residual = 0, unknown = 0;
  for (const before of observed) {
    const now = all.find(p => p.pid === before.pid);
    if (!now || now.exited === true) continue;
    // A reused PID is a different process even when its command is unreadable.
    // Identity is PID + creation time + command, never the PID alone.
    if (hasBirth(now) && now.birth !== before.birth) continue;
    if (!known(now)) unknown++;
    else if (same(before, now)) residual++;
  }
  return { confirmed: residual === 0 && unknown === 0, residual, unknown };
}
function createTracker({ pid, marker, snapshot = windowsSnapshot }) {
  const identities = new Map();
  let root = null, unknown = false;
  function capture(all = snapshot()) {
    try {
      const candidate = all.find(p => p.pid === pid);
      if (!candidate || candidate.exited === true) return [];
      if (!root) {
        // A freshly spawned process may not be present in the first snapshot.
        // That is not evidence of reuse or exit; retry before claiming identity.
        if (!known(candidate) || !candidate.command?.includes(marker)) fail('process_identity_unknown');
        root = candidate;
      } else if (candidate && !same(candidate, root)) {
        if (!known(candidate)) fail('process_identity_unknown');
        return []; // old root exited; do not adopt a recycled PID's family
      }
      const family = descendants(all, root);
      for (const p of family) identities.set(identityKey(p), p);
      return family;
    } catch (error) { unknown = true; throw error; }
  }
  function add(family) {
    if (!family.length || family.some(p => !known(p))) { unknown = true; fail('process_identity_unknown'); }
    for (const p of family) identities.set(identityKey(p), p);
  }
  function verify(all = snapshot()) {
    const verdict = exitVerdict([...identities.values()], all);
    return { ...verdict, observed: identities.size, confirmed: !unknown && verdict.confirmed, unknown: verdict.unknown + Number(unknown) };
  }
  return { capture, add, verify, get observed() { return [...identities.values()]; }, get root() { return root; } };
}
async function waitForVerdict(verify, { timeoutMs = 15000, sleep = delay } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const verdict = verify();
    // Residual means a real leak; unknown means identity is not yet readable
    // during teardown. Never mask residual; give a transient unknown time to
    // settle, then return the last honest verdict.
    if (verdict.confirmed || verdict.residual > 0 || Date.now() >= deadline) return verdict;
    await sleep(500);
  }
}
async function waitForExit(observed, { snapshot = windowsSnapshot, timeoutMs = 10000, sleep = delay } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let verdict;
    try { verdict = exitVerdict(observed, snapshot()); }
    catch { return { confirmed: false, residual: 0, unknown: 1 }; }
    if (verdict.confirmed || verdict.unknown || Date.now() >= deadline) return verdict;
    await sleep(100);
  }
}
async function stopObserved(observed, { snapshot = windowsSnapshot, terminate = p => execFileSync('taskkill.exe', ['/PID', String(p.pid), '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 }), sleep = delay, timeoutMs = 10000 } = {}) {
  let unknown = 0, terminated = 0, errors = 0;
  // Descendants first. No /T: every process we terminate must pass its own
  // creation-time + command-digest check immediately before the bounded kill.
  for (const before of [...observed].reverse()) {
    let now;
    try { now = snapshot().find(p => p.pid === before.pid); } catch { unknown++; continue; }
    if (!known(before)) { unknown++; continue; }
    if (!now || now.exited === true) continue;
    if (hasBirth(now) && now.birth !== before.birth) continue;
    if (!known(now)) { unknown++; continue; }
    if (!same(before, now)) continue;
    try { terminate(before); terminated++; } catch { errors++; }
  }
  const verdict = await waitForExit(observed, { snapshot, sleep, timeoutMs });
  return { ...verdict, unknown: verdict.unknown + unknown, terminated, errors, confirmed: unknown === 0 && verdict.confirmed };
}
function workloadIdentity(all, family, marker, label, mode) {
  if (!marker || marker.label !== label || marker.mode !== mode || marker.phase !== 1 || !Number.isSafeInteger(marker.pid)
    || !/^[a-f0-9]{64}$/.test(marker.workloadSha256) || !Number.isFinite(Date.parse(marker.startedAt))) fail('workload_marker_invalid');
  const p = all.find(item => item.pid === marker.pid);
  if (!known(p) || p.exited === true || !family.some(item => same(item, p))) fail('workload_identity_unknown');
  const command = p.command.replace(/"/g, '').trim();
  if (!/\bnode(?:\.exe)?\s/i.test(command) || !command.endsWith('workload.cjs ' + label + ' ' + mode + ' 1')) fail('workload_identity_unknown');
  return p;
}
module.exports = { known, same, identityKey, windowsSnapshot, desktopSnapshot, descendants, exitVerdict, createTracker, waitForVerdict, waitForExit, stopObserved, workloadIdentity };
