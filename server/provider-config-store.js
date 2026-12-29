import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isModelId, isOpaqueId, isProviderId } from '../public/provider-management/contract.js';
import { defaultMetadata, safeReceipt, validateMetadata, RECEIPT_LIMIT } from '../lib/provider-management-metadata.mjs';
import { createWindowsStorageAcl, runWindowsStorageScript, WINDOWS_STORAGE_ACL_POLICY, confirmWindowsAncestors } from './provider-storage-acl.js';

const LIMIT = 16 * 1024 * 1024;
const OPERATIONS_LIMIT = 128 * 1024;
const credentialActions = new Set(['apply-staged', 'clear-native']);
const credentialOutcomes = new Set(['saved', 'cleared', 'saved-credential-error', 'credential-unconfirmed', 'credential-unconfirmed-stopped']);
const keys = ['models', 'metadata'];
const fileNames = new Set(['journal.json', 'journal.pending', 'models.install', 'models.before', 'models.after', 'metadata.before', 'metadata.after']);
const hash = value => createHash('sha256').update(value).digest('hex');
const identity = s => `${s.dev}:${s.ino}:${s.birthtimeNs}`;
const stamp = s => `${identity(s)}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.mode}`;
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const bytes = v => Buffer.from(JSON.stringify(v, null, 2) + '\n');
const fail = code => { throw Object.assign(Error(code), { code }); };
const knownCodes = new Set(['config_conflict','request_id_conflict','config_invalid','config_unreadable',
  'config_unsupported','config_unsafe','config_busy','config_recovery_required','config_write_failed']);

// Windows' mode argument does not set a DACL. Protect the empty journal
// directory before creating files, and the empty install file before writing.
// Ownership: an elevated process creates objects owned by the local
// Administrators group (S-1-5-32-544), not the user SID — staged files are
// therefore accepted under either owner, while the single full-control DACL
// rule for the current user keeps them private to this account either way.
//
// 凭据文件的机密性由**文件自身**的 protected DACL 保证；但父目录的
// DeleteChild / ChangePermissions / TakeOwnership 能让另一个本地用户删掉
// 并替换整个文件或 agent 目录，因此祖先与目录必须检查实际适用于本节点的
// 危险 Allow ACE（包括继承的 Allow）。正常用户目录只含当前用户/SYSTEM/Administrators；不把
// S-1-15-* 整体当成可信——ALL APPLICATION PACKAGES 不是单包隔离，任何
// 打包应用都可能落入该组。凭据目录还额外拒绝不可信的写/建文件权限，
// 避免他人在暂存与发布之间抢占文件名。不要求目录自身是 protected（那会
// 让普通 profile 目录永远不合格）。
const PRIVATE_ACL = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
${WINDOWS_STORAGE_ACL_POLICY}
function Deny([string]$reason) {
  if ($env:PI_GUI_ACL_DEBUG) { [Console]::Error.WriteLine("acl: $reason") }
  exit 1
}
if (@($request.targets | Where-Object { $_.create }).Count) {
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Security.AccessControl;using System.Security.Principal;using System.Runtime.InteropServices;
public static class ProviderPrivateDirectory {
 [StructLayout(LayoutKind.Sequential)] struct Attributes {public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectoryW(string path,ref Attributes attributes);
 public static void Create(string path,string sid){var acl=new DirectorySecurity();var owner=new SecurityIdentifier(sid);acl.SetOwner(owner);acl.SetAccessRuleProtection(true,false);acl.AddAccessRule(new FileSystemAccessRule(owner,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));byte[] descriptor=acl.GetSecurityDescriptorBinaryForm();var pinned=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try{var attributes=new Attributes{Length=Marshal.SizeOf(typeof(Attributes)),Descriptor=pinned.AddrOfPinnedObject(),Inherit=false};if(!CreateDirectoryW(path,ref attributes))throw new IOException("private_directory_create_refused");}finally{pinned.Free();}}
}
'@
}
$ancestorDescriptors = @{}
foreach ($item in @($request.targets)) {
  if ($item.create) { [ProviderPrivateDirectory]::Create($item.path,$sid.Value) }
  $info = if ($item.directory) { [IO.DirectoryInfo]::new($item.path) } else { [IO.FileInfo]::new($item.path) }
  if (-not $info.Exists -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Deny "missing-or-reparse $($item.path)" }
  if (-not $request.verifyOnly -and $item.prepare) {
    $acl = $info.GetAccessControl()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in @($acl.Access)) { $acl.RemoveAccessRuleAll($rule) }
    $inherit = if ($item.directory) { [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' } else { [Security.AccessControl.InheritanceFlags]::None }
    $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
    $info.SetAccessControl($acl)
  }
  $check = $info.GetAccessControl()
  $rules = @($check.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  $ownerSid = $check.GetOwner([Security.Principal.SecurityIdentifier])
  $owned = $ownerSid.Value -eq $sid.Value -or $ownerSid.Value -eq 'S-1-5-32-544'
  if ($item.ancestor -or $item.credentialDirectory) {
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($item.path)).DriveType -ne 'Fixed') { Deny "not-fixed $($item.path)" }
    if (-not (Trusted $ownerSid.Value)) { Deny "owner $($item.path) $($ownerSid.Value)" }
    try {
      if (@(DirectoryAnalysis ($check.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Owner,Access')) ([bool]$item.credentialDirectory) $false).Count) { Deny "ancestor-danger $($item.path)" }
    } catch { Deny "unsupported-directory-acl $($item.path)" }
    if ($item.ancestor) {
      $ancestorDescriptors[$item.path] = $check.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Owner,Access')
    }
    continue
  }
  if ((($item.directory -or $item.requireProtected) -and -not $check.AreAccessRulesProtected) -or -not $owned -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow') {
    Deny "strict $($item.path) protected=$($check.AreAccessRulesProtected) owned=$owned rules=$($rules.Count)"
  }
  if ($item.nativeStorage) {
    if (($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl -or
        $rules[0].PropagationFlags -ne 'None' -or
        ($item.directory -and -not ($rules[0].InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit))) { Deny "native-storage $($item.path) rights=$($rules[0].FileSystemRights)" }
  }
}
if ($ancestorDescriptors.Count) {
  # A shared ancestor can have continuous directory entry churn. Verify its
  # actual owner and DACL again, returning only a digest for the two probes.
  $descriptors = foreach ($item in @($request.targets)) {
    if (-not $item.ancestor) { continue }
    $dir = [IO.DirectoryInfo]::new($item.path)
    if (-not $dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Deny 'changed-directory' }
    $current = $dir.GetAccessControl().GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Owner,Access')
    if ($ancestorDescriptors[$item.path] -cne $current) { Deny 'changed-descriptor' }
    $current
  }
  $hash = [Security.Cryptography.SHA256]::Create()
  [Console]::Write([Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes(($descriptors -join '|')))))
}
`;
async function windowsAcl(targets, verifyOnly = false) {
  const result = await runWindowsStorageScript(PRIVATE_ACL, { targets, verifyOnly }, { timeoutMs: 10000 });
  if (!result.ok) fail('config_unsafe');
}

export async function createPrivateWindowsDirectory(directory) {
  await windowsAcl([{ path: directory, directory: true, nativeStorage: true, requireProtected: true, create: true }]);
}

// Pi 1.8.0 AuthStorage uses proper-lockfile's default realpath(auth)+'.lock'
// directory (minimum stale interval 10 seconds). Cooperate with that protocol
// for the one-time Windows private-copy migration; never steal stale locks.
// A five-second publication deadline stays below Pi's minimum stale interval.
export async function withPiAuthFileLock(authPath, io, operation, now = Date.now, createDirectory = file => io.mkdirSync(file, { mode: 0o700 })) {
  const lock = io.realpathSync(authPath) + '.lock';
  const started = now();
  await createDirectory(lock);
  // A slow native creation/probe must not claim a lock that Pi could already
  // have retired. Leave unknown ownership untouched, rather than removing it.
  if (now() - started >= 5000) fail('config_conflict');
  const owned = io.lstatSync(lock, { bigint: true });
  const stillOwned = () => {
    try {
      const current = io.lstatSync(lock, { bigint: true });
      return current.isDirectory() && !current.isSymbolicLink() && identity(current) === identity(owned);
    } catch { return false; }
  };
  try {
    if (!owned.isDirectory() || owned.isSymbolicLink()) fail('config_unsafe');
    const assertHeld = () => { if (now() - started >= 5000 || !stillOwned()) fail('config_conflict'); };
    assertHeld();
    return await operation(assertHeld);
  } finally {
    if (stillOwned()) {
      try { io.rmdirSync(lock); } catch { /* Another writer/unknown contents: do not recurse. */ }
    }
  }
}

export function createProviderConfigStore({ modelsJson, metadataPath, fault = () => {}, io = fs,
  runStorageScript = runWindowsStorageScript, now = Date.now, qualificationTtlMs = 5000 }) {
  const files = { models: path.resolve(modelsJson), metadata: path.resolve(metadataPath) };
  const lockPath = files.models + '.pi-gui-lock';
  const txPath = files.models + '.pi-gui-transaction';
  const operationsPath = files.models + '.pi-gui-operations.json';
  const authority = hash(JSON.stringify(files));
  const revisionKey = randomBytes(32);
  const pins = new Map();
  const storageAcl = createWindowsStorageAcl();
  const readAclChecks = new Map();
  let storageQualification = null, qualificationGeneration = 0;

  function invalidateStorageQualification() {
    qualificationGeneration++;
    storageQualification = null;
    readAclChecks.clear();
  }
  async function windowsAcl(targets, verifyOnly = false) {
    const result = await runStorageScript(PRIVATE_ACL, { targets, verifyOnly }, { timeoutMs: 10000 });
    if (!result.ok) fail('config_unsafe');
    return result.stdout;
  }
  function aclWitness(targets) {
    return JSON.stringify(targets.map(target => [target, (() => {
      const current = stat(target.path);
      return current ? stamp(current) : null;
    })()]));
  }
  async function readOnlyWindowsAcl(targets) {
    const witness = aclWitness(targets);
    const prior = readAclChecks.get(witness);
    if (prior && (prior.pending || prior.expiresAt > now())) return prior.promise;
    if (readAclChecks.size >= 4) readAclChecks.delete(readAclChecks.keys().next().value);
    const entry = { pending: true, expiresAt: 0 };
    entry.promise = (async () => {
      await windowsAcl(targets, true);
      if (aclWitness(targets) !== witness) fail('config_conflict');
      entry.pending = false;
      entry.expiresAt = now() + Math.min(Math.max(qualificationTtlMs, 0), 5000);
    })().catch(error => { if (readAclChecks.get(witness) === entry) readAclChecks.delete(witness); throw error; });
    readAclChecks.set(witness, entry);
    return entry.promise;
  }

  function stat(file) {
    try { return io.lstatSync(file, { bigint: true }); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  function parents(directory, create = false) {
    const chain = [];
    for (let p = directory; ; p = path.dirname(p)) { chain.unshift(p); if (p === path.dirname(p)) break; }
    for (const p of chain) {
      let s = stat(p);
      if (!s && create) {
        try { io.mkdirSync(p, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        s = stat(p);
      }
      if (!s) {
        if (pins.has(p)) fail('config_unsafe');
        return null;
      }
      if (!s.isDirectory() || s.isSymbolicLink()) fail('config_unsafe');
      const id = identity(s);
      if (pins.has(p) && pins.get(p) !== id) fail('config_unsafe');
      pins.set(p, id);
    }
    return pins.get(directory);
  }
  function plain(file) {
    const s = stat(file);
    if (s && (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1n)) fail('config_unsafe');
    return s;
  }
  function snapshot(file, limit = LIMIT) {
    if (!parents(path.dirname(file))) return { data: null, digest: null, stamp: null };
    const before = plain(file);
    if (!before) return { data: null, digest: null, stamp: null };
    if (before.size > BigInt(limit)) fail('config_invalid');
    const fd = io.openSync(file, io.constants.O_RDONLY | (io.constants.O_NOFOLLOW || 0));
    try {
      if (stamp(io.fstatSync(fd, { bigint: true })) !== stamp(before)) fail('config_conflict');
      const data = Buffer.alloc(Number(before.size));
      let read = 0;
      while (read < data.length) {
        const n = io.readSync(fd, data, read, data.length - read, read);
        if (!n) fail('config_conflict');
        read += n;
      }
      parents(path.dirname(file));
      const after = plain(file);
      if (!after || stamp(after) !== stamp(before) || stamp(io.fstatSync(fd, { bigint: true })) !== stamp(before)) fail('config_conflict');
      return { data, digest: hash(data), stamp: stamp(before), mode: before.mode, uid: before.uid };
    } finally { io.closeSync(fd); }
  }
  function parse(data) {
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)); }
    catch { return fail('config_invalid'); }
  }
  function readPair() {
    const states = Object.fromEntries(keys.map(key => [key, snapshot(files[key])]));
    const config = states.models.data === null ? {} : parse(states.models.data);
    if (!record(config) || (Object.hasOwn(config, 'providers') && !record(config.providers))) fail('config_invalid');
    const metadata = states.metadata.data === null ? defaultMetadata() : parse(states.metadata.data);
    validateMetadata(metadata);
    // Pi rejects an explicitly empty apiKey (minLength), while local
    // OpenAI-compatible gateways commonly use an empty value for no auth.
    // Treat it as an omitted credential in the in-memory projection so one
    // malformed provider cannot invalidate the entire models.json runtime.
    if (record(config.providers)) {
      for (const provider of Object.values(config.providers)) {
        if (record(provider) && provider.apiKey === '') delete provider.apiKey;
      }
    }
    const revision = revisionFor(states.models.digest, metadata);
    config.providers ??= {};
    return { states, config, metadata, revision, exists: states.models.data !== null };
  }
  function revisionFor(digest, metadata) {
    const { receipts: _receipts, ...logical } = metadata;
    return createHmac('sha256', revisionKey).update(JSON.stringify([digest, logical])).digest('hex');
  }
  function syncDirectory(directory) {
    if (process.platform === 'win32') return; // Node cannot fsync Windows directory handles.
    const fd = io.openSync(directory, 'r');
    try { io.fsyncSync(fd); } finally { io.closeSync(fd); }
  }
  async function writeExclusive(file, data, privateFile = false) {
    if (data.length > LIMIT) fail('config_invalid');
    parents(path.dirname(file));
    const fd = io.openSync(file, 'wx', 0o600);
    const id = identity(io.fstatSync(fd, { bigint: true }));
    let ok = false;
    try {
      if (privateFile && process.platform === 'win32') await windowsAcl([{ path: file, directory: false, prepare: true }]);
      parents(path.dirname(file));
      const s = plain(file);
      if (!s || identity(s) !== id) fail('config_unsafe');
      io.writeFileSync(fd, data);
      io.fsyncSync(fd);
      ok = true;
    } finally {
      io.closeSync(fd);
      if (!ok) {
        parents(path.dirname(file));
        const live = plain(file);
        if (live && identity(live) === id) io.unlinkSync(file);
      }
    }
  }
  async function acquireLock() {
    parents(path.dirname(lockPath), true);
    async function claim(file) {
      try { await writeExclusive(file, bytes({ pid: process.pid, token: randomUUID() })); }
      catch (e) { if (e.code === 'EEXIST') return null; throw e; }
      return snapshot(file, 4096).stamp;
    }
    function remove(file, expected) {
      if (snapshot(file, 4096).stamp !== expected) fail('config_unsafe');
      io.unlinkSync(file);
    }
    function requireDead(prior) {
      let owner;
      try { owner = prior.data && parse(prior.data); } catch { fail('config_busy'); }
      if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0 || !/^[a-f0-9-]{36}$/.test(owner.token)) fail('config_busy');
      try { process.kill(owner.pid, 0); fail('config_busy'); }
      catch (e) { if (e.code !== 'ESRCH') fail('config_busy'); }
    }
    async function reclaim(prior) {
      requireDead(prior);
      // Tickets belong to one exact dead lock. A dead reaper advances the
      // ticket index without deleting any live reaper's authority.
      const prefix = lockPath + '.recovery-' + hash(prior.stamp).slice(0, 24) + '-';
      const tickets = [];
      for (let index = 0; index < 16; index++) {
        const ticket = prefix + index;
        const current = await claim(ticket);
        if (!current) {
          const old = snapshot(ticket, 4096);
          requireDead(old);
          tickets.push([ticket, old.stamp]);
          continue;
        }
        tickets.push([ticket, current]);
        try {
          fault('after-recovery-claim');
          remove(lockPath, prior.stamp);
        } finally {
          for (const [file, expected] of tickets.reverse()) if (snapshot(file, 4096).stamp === expected) remove(file, expected);
        }
        return claim(lockPath);
      }
      fail('config_busy');
    }
    let lock = await claim(lockPath);
    if (!lock) {
      const prior = snapshot(lockPath, 4096);
      lock = prior.data ? await reclaim(prior) : await claim(lockPath);
      if (!lock) fail('config_busy');
    }
    return () => remove(lockPath, lock);
  }
  async function withLock(task) {
    invalidateStorageQualification();
    const release = await acquireLock();
    try { return await task(); } finally { release(); }
  }

  function validateOperations(value, expectedAuthority = authority) {
    if (!record(value) || Object.keys(value).some(key => !['version','authority','operations','authGeneration'].includes(key)) ||
        (Object.hasOwn(value, 'authGeneration') && !isOpaqueId(value.authGeneration)) || value.version !== 1 || value.authority !== expectedAuthority ||
        !Array.isArray(value.operations) || value.operations.length > RECEIPT_LIMIT) fail('config_recovery_required');
    const ids = new Set();
    for (const operation of value.operations) {
      if (!record(operation) || !isOpaqueId(operation.requestId) || ids.has(operation.requestId) ||
          !/^[a-f0-9]{64}$/.test(operation.fingerprint) || !isProviderId(operation.providerId) ||
          !(operation.phase === 'oauth-writing' ? operation.action === 'oauth' :
            credentialActions.has(operation.action) && ['prepared', 'dispatching', 'finished'].includes(operation.phase)) ||
          Object.keys(operation).length !== (operation.phase === 'finished' ? 7 : 5)) fail('config_recovery_required');
      if (operation.phase === 'finished' && (!credentialOutcomes.has(operation.outcome) ||
          !/^[a-f0-9]{64}$/.test(operation.revision))) fail('config_recovery_required');
      ids.add(operation.requestId);
    }
  }
  async function readOperations({ mutable = false, readOnly = false } = {}) {
    let prior = snapshot(operationsPath, OPERATIONS_LIMIT);
    if (!prior.data) return { prior, value: { version: 1, authority, operations: [] } };
    if (process.platform === 'win32') {
      const targets = [{ path: operationsPath, directory: false, requireProtected: true }];
      if (readOnly) await readOnlyWindowsAcl(targets);
      else await windowsAcl(targets, true);
    }
    else if (prior.uid !== BigInt(process.getuid()) || (prior.mode & 0o077n) !== 0n) fail('config_unsafe');
    const value = parse(prior.data);
    const foreign = record(value) && /^[a-f0-9]{64}$/.test(value.authority) && value.authority !== authority;
    // 只有完整、可验证的外来账本可忽略。损坏或本 authority 的账本必须保留
    // 未确认写入屏障；改名保留字节不能证明旧 worker 已停止。
    validateOperations(value, foreign ? value.authority : authority);
    if (snapshot(operationsPath, OPERATIONS_LIMIT).stamp !== prior.stamp) fail('config_conflict');
    if (foreign) {
      if (value.operations.some(unresolved)) fail('config_recovery_required');
      /* 外来账本绑定另一份 models/metadata 身份，不驱动本配置恢复。只在
       * 持配置锁的写入口原子改名；只读轮询不修改文件。 */
      if (mutable) {
        await quarantineInvalidJournal(prior.stamp);
        // 隔离完成后账本已经不存在；按缺失账本继续，写路径据此正常发布新账本。
        prior = { data: null, digest: null, stamp: null };
      }
      return { prior, value: { version: 1, authority, operations: [] } };
    }
    if (snapshot(operationsPath, OPERATIONS_LIMIT).stamp !== prior.stamp) fail('config_conflict');
    return { prior, value };
  }
  async function quarantineInvalidJournal(expectedStamp) {
    const s = stat(operationsPath);
    if (!s) return;
    if (stamp(s) !== expectedStamp) fail('config_conflict');
    const quarantine = `${operationsPath}.pi-gui-invalid-${randomUUID()}`;
    // Windows 上防病毒扫描可能短暂持有句柄；配置锁内短重试，绝不覆盖字节。
    let attempts = 0;
    for (;;) {
      try {
        io.renameSync(operationsPath, quarantine);
        break;
      } catch (error) {
        if (error?.code === 'ENOENT') return; // 外部删除与"账本不存在"等价。
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || ++attempts >= 8) throw error;
        await delay(25);
      }
    }
    syncDirectory(path.dirname(operationsPath));
  }
  async function updateOperations(change, authGeneration, assertCurrent = () => {}) {
    const { prior, value } = await readOperations({ mutable: true });
    await change(value.operations);
    assertCurrent();
    if (authGeneration) value.authGeneration = authGeneration;
    validateOperations(value);
    if (value.operations.length === 0 && !value.authGeneration) {
      if (snapshot(operationsPath, OPERATIONS_LIMIT).stamp !== prior.stamp) fail('config_conflict');
      if (prior.data) {
        io.unlinkSync(operationsPath);
        syncDirectory(path.dirname(operationsPath));
      }
      return;
    }
    const data = bytes(value);
    if (data.length > OPERATIONS_LIMIT) fail('config_busy');
    const temporary = `${operationsPath}.${randomUUID()}.pending`;
    await writeExclusive(temporary, data, true);
    const created = snapshot(temporary, OPERATIONS_LIMIT).stamp;
    try {
      assertCurrent();
      if (snapshot(operationsPath, OPERATIONS_LIMIT).stamp !== prior.stamp ||
          snapshot(temporary, OPERATIONS_LIMIT).stamp !== created) fail('config_conflict');
      io.renameSync(temporary, operationsPath);
      syncDirectory(path.dirname(operationsPath));
    } finally {
      if (snapshot(temporary, OPERATIONS_LIMIT).stamp === created) io.unlinkSync(temporary);
    }
  }
  function unresolved(operation) {
    return operation.phase !== 'finished' || operation.outcome === 'credential-unconfirmed';
  }
  function reserveOperation(operations, operation) {
    if (operations.some(item => item.providerId === operation.providerId && unresolved(item))) fail('config_busy');
    if (operations.length === RECEIPT_LIMIT) {
      const index = operations.findIndex(item => !unresolved(item));
      if (index < 0) fail('config_busy');
      operations.splice(index, 1);
    }
    operations.push(operation);
  }
  // Compare the same file identity used by readSyncEvidence, under the config
  // lock. Never read credentials. Unknown evidence cannot rule out a write.
  function oauthFileStamp() {
    try {
      const directory = path.dirname(files.models);
      if (!parents(directory)) return undefined;
      const file = plain(path.join(directory, 'auth.json'));
      return file ? stamp(file) : null;
    } catch { return undefined; }
  }
  async function acquireOAuthWrite(providerId) {
    if (!isProviderId(providerId)) fail('config_busy');
    const release = await acquireLock();
    invalidateStorageQualification();
    const requestId = randomUUID();
    try {
      await recover();
      await recoverPreparedOperations();
      await updateOperations(operations => reserveOperation(operations, {
        requestId, fingerprint: hash(requestId), providerId, action: 'oauth', phase: 'oauth-writing',
      }));
    } catch (error) {
      release();
      throw error;
    }
    const before = oauthFileStamp();
    let active = true;
    return async (stopped, attempted, { login = false } = {}) => {
      if (!active) return;
      active = false;
      try {
        if (stopped !== true) return; // Keep the unresolved write marker.
        // Cancellation can still arrive during the mandatory readback. Decide
        // from the native write evidence, not a transient dialog state, and
        // settle the marker and any new generation in one locked journal edit.
        const unchanged = login && before !== undefined && before === oauthFileStamp();
        await updateOperations(operations => {
          const index = operations.findIndex(item => item.requestId === requestId && item.phase === 'oauth-writing');
          if (index < 0) fail('config_recovery_required');
          operations.splice(index, 1);
        }, attempted === true && !unchanged ? randomUUID() : null);
      } finally { release(); }
    };
  }
  async function readAuthSyncIntent() {
    const { value } = await readOperations({ readOnly: true });
    return { generation: value.authGeneration ?? null, unconfirmed: value.operations.some(item => item.phase === 'oauth-writing') };
  }
  async function readSyncEvidence() {
    const auth = path.join(path.dirname(files.models), 'auth.json');
    if (stat(lockPath) || stat(txPath)) fail('config_busy');
    const { states, config, metadata, revision } = readPair();
    const { prior, value } = await readOperations({ readOnly: true });
    const authFile = plain(auth);
    const authStamp = authFile ? stamp(authFile) : null;
    const expected = [];
    const fields = (model, provider) => Object.fromEntries([
      'name','contextWindow','maxTokens','reasoning','input','api','baseUrl',
    ].flatMap(key => {
      const value = model[key] ?? (['api','baseUrl'].includes(key) ? provider[key] : undefined);
      return value === undefined ? [] : [[key, value]];
    }));
    for (const [provider, entry] of Object.entries(config.providers)) {
      if (!record(entry)) fail('config_invalid');
      const overrides = record(entry.modelOverrides) ? entry.modelOverrides : {};
      const models = new Map((Array.isArray(entry.models) ? entry.models : []).map(model => [model?.id, model]));
      for (const id of new Set([...models.keys(), ...Object.keys(overrides)])) {
        if (!isModelId(id) || expected.length >= 3000) fail('config_invalid');
        expected.push({ provider, id, fields: fields({ ...models.get(id), ...(Object.hasOwn(overrides, id) ? overrides[id] : null) }, entry) });
      }
    }
    const currentAuth = plain(auth);
    if (keys.some(key => snapshot(files[key]).stamp !== states[key].stamp) ||
        (() => { const s = stat(operationsPath); return s ? stamp(s) : null; })() !== prior.stamp ||
        (currentAuth ? stamp(currentAuth) : null) !== authStamp || stat(lockPath) || stat(txPath)) fail('config_conflict');
    return { revision, required: metadata.syncRequired === true || Boolean(value.authGeneration),
      unconfirmed: value.operations.some(unresolved), expected, removed: metadata.syncRemoved ?? [],
      native: hash(JSON.stringify([states.models.stamp, states.models.digest, authStamp, value.authGeneration])) };
  }
  function storageAncestors(directory) {
    const ancestors = [];
    for (let p = path.dirname(directory); p !== directory; p = path.dirname(p)) {
      ancestors.push(p);
      if (p === path.dirname(p)) break;
    }
    return ancestors;
  }
  async function planCredentialStorageRepair({ authPath } = {}) {
    const directory = path.dirname(files.models);
    if (process.platform !== 'win32' || path.resolve(String(authPath)) !== path.join(directory, 'auth.json')) {
      return { ok: false, code: 'storage_repair_unsupported' };
    }
    try {
      if (!parents(directory)) return { ok: false, code: 'storage_repair_unsupported' };
      plain(authPath); // Metadata only: planning never opens the credential file.
      const plan = await storageAcl.plan([...storageAncestors(directory).map(p => ({ path: p, directory: true, ancestor: true })),
        { path: directory, directory: true, credentialDirectory: true }], path.resolve(authPath));
      return plan.ok ? { ...plan, authPath: path.join(directory, 'auth.json') } : plan;
    } catch { return { ok: false, code: 'storage_repair_unsupported' }; }
  }
  async function repairCredentialStorage({ authPath, planId } = {}) {
    invalidateStorageQualification();
    const expected = path.join(path.dirname(files.models), 'auth.json');
    if (process.platform !== 'win32' || path.resolve(String(authPath)) !== expected) return { ok: false, code: 'storage_repair_unsupported' };
    try { return await storageAcl.repair(planId, expected); }
    catch { return { ok: false, code: 'storage_repair_unsupported' }; }
  }
  async function checkCredentialStorage({ authPath }, allowMissing = false) {
    const directory = path.dirname(files.models);
    if (path.resolve(authPath) !== path.join(directory, 'auth.json')) return false;
    try {
      if (!parents(directory)) return false;
      const parent = stat(directory);
      const auth = plain(authPath);
      // Windows 没有「创建即 0600」：文件缺失时不能假设 Pi 会把它建成私有
      // DACL。prepareCredentialStorage 负责先创建，再按同一见证复核。
      if (process.platform === 'win32' && !auth && !allowMissing) return false;
      if (auth?.size > 8n * 1024n * 1024n) return false;
      const ancestors = storageAncestors(directory);
      const witnesses = ancestors.map(p => [p, stat(p)]);
      let acl, targets;
      if (process.platform === 'win32') {
        targets = [...ancestors.map(p => ({ path: p, directory: true, ancestor: true })),
          { path: directory, directory: true, credentialDirectory: true },
          ...(auth ? [{ path: authPath, directory: false, nativeStorage: true, requireProtected: true }] : [])];
        acl = await windowsAcl(targets, true);
      } else {
        // Linux ACL masks participate in the mode bits. Other platforms need
        // an ACL-specific witness before the Unix-mode check can qualify them.
        if (process.platform !== 'linux') return false;
        const uid = BigInt(process.getuid());
        if (parent.uid !== uid || (parent.mode & 0o777n) !== 0o700n ||
            (auth && (auth.uid !== uid || (auth.mode & 0o777n) !== 0o600n))) return false;
        for (const p of ancestors) {
          const ancestor = stat(p);
          if (!ancestor || (ancestor.uid !== 0n && ancestor.uid !== uid) ||
              ((ancestor.mode & 0o022n) && !(ancestor.uid === 0n && (ancestor.mode & 0o1000n)))) return false;
        }
      }
      const unchanged = () => {
        const after = plain(authPath);
        return Boolean(parents(directory)) && stamp(stat(directory)) === stamp(parent)
          && (after ? stamp(after) : null) === (auth ? stamp(auth) : null);
      };
      if (!unchanged()) return false;
      if (witnesses.every(([p, before]) => stamp(stat(p)) === stamp(before))) return true;
      // NTFS updates both clocks on unrelated child creation. A timestamp
      // alone cannot grant access. Require two independent, identical ACL
      // proofs and keep the pinned ancestry and all private stamps intact.
      if (!targets || !/^[A-Za-z0-9+/]{43}=$/.test(acl)) return false;
      const witness = () => JSON.stringify(witnesses.map(([p, before]) => {
        const now = stat(p);
        if (identity(now) !== identity(before) || now.mode !== before.mode || now.size !== before.size
          || stamp(now) !== stamp(before) && (now.mtimeNs === before.mtimeNs || now.mtimeNs !== now.ctimeNs)) fail('config_conflict');
        return stamp(now);
      }));
      const before = witness();
      if (await windowsAcl(targets, true) !== acl || !unchanged()) return false;
      if (witness() === before) return true;
      // Churn can mask an ACL edit even when both directory clocks agree.
      // Never authorize a changed witness from a completed process's digest.
      const confirmed = await confirmWindowsAncestors(ancestors, acl, witness);
      return Boolean(confirmed && unchanged() && witness() === confirmed);
    } catch { return false; }
  }
  async function authorizeCredentialStorage({ authPath }) {
    return checkCredentialStorage({ authPath });
  }
  function credentialStorageWitness(authPath, { clocks = true } = {}) {
    const directory = path.dirname(files.models);
    if (path.resolve(String(authPath)) !== path.join(directory, 'auth.json') || !parents(directory)) return null;
    const ancestors = storageAncestors(directory);
    return JSON.stringify([qualificationGeneration, ...[...ancestors, directory, authPath,
      files.models, files.metadata].map(file => {
      const current = stat(file);
      if (!clocks && process.platform === 'win32' && ancestors.includes(file)) return [file, identity(current), String(current.mode)];
      return [file, current ? stamp(current) : null];
    })]);
  }
  async function qualifyCredentialStorage({ authPath } = {}) {
    let witness, pinned;
    try {
      witness = credentialStorageWitness(authPath);
      pinned = credentialStorageWitness(authPath, { clocks: false });
    } catch { return false; }
    if (!witness) return false;
    if (storageQualification?.witness === witness && (storageQualification.pending || storageQualification.expiresAt > now())) return storageQualification.promise;
    const entry = { witness, pending: true, expiresAt: 0 };
    entry.promise = (async () => {
      // Read-only capability also describes a safe first-use location. An
      // absent auth file must stay absent throughout this directory probe;
      // actual authorization still requires the file and bypasses this cache.
      const qualified = await checkCredentialStorage({ authPath }, true);
      let current = false;
      // Cache lookup still requires the full clocks. Never transfer a
      // positive verdict to a new clock witness after a busy probe.
      try { current = qualified && credentialStorageWitness(authPath, { clocks: false }) === pinned; } catch { /* Replacement stays unqualified. */ }
      entry.pending = false;
      entry.expiresAt = now() + Math.min(Math.max(qualificationTtlMs, 0), 5000);
      if (!current && storageQualification === entry) storageQualification = null;
      return current;
    })();
    storageQualification = entry;
    return entry.promise;
  }
  /* 正常 Windows 上 Pi 只用 mode 0600 写 auth.json —— 该参数在 Windows 上
   * 不设置 DACL，文件继承用户目录的规则，因此「只校验既有 ACL」会让每一台
   * 普通机器都拒绝原生保存。这里补齐缺失的安全存储步骤：在凭据文件第一次
   * 使用前，由 GUI 以当前用户为所有者建立 **受保护的** 单用户 DACL；不修改
   * 父目录（它可能是用户沙箱工具正常写入的位置，且目录权限不授予文件读取）。
   * 已存在的文件保留字节、复制到新私有 inode；新建文件先在随机私有暂存目录创建，
   * 再用同卷 rename 落到 auth.json，避免出现「文件已存在但 ACL 尚未收紧」的
   * 窗口。任何一步失败都返回 false，调用方继续 fail-closed。 */
  /* 暂存目录必须先收紧 DACL，再写入任何文件。否则另一本地用户可以在
   * 目录仍继承父级权限时打开 staged auth.json 的句柄；之后 Pi 的 login
   * 以原位 writeFileSync 写入同一 inode，旧句柄就能读到新密钥。 */
  async function privateStaging(directory) {
    const staging = path.join(directory, `.pi-gui-credential-${randomUUID()}`);
    // CreateDirectoryW receives the protected DACL in SECURITY_ATTRIBUTES.
    // No inherited-write interval exists, and an occupied name fails rather
    // than re-ACLing a pre-existing directory.
    await createPrivateWindowsDirectory(staging);
    return staging;
  }

  /* 既有 auth.json 若不合格，不能原位改 ACL 后直接放行：另一个本地用户
   * 可能已经持有旧文件的读句柄，DACL 收紧不会撤销它。这里把内容复制到
   * 新 inode（先加固目录/文件），再原子替换路径；旧句柄只能看到旧内容。
   * 复制前后核对源文件身份，写入竞态时 fail-closed。 */
  async function publishPrivateCopy(source, directory) {
    const staging = await privateStaging(directory);
    try {
      const staged = path.join(staging, 'auth.json');
      return await withPiAuthFileLock(source, io, async assertHeld => {
        const before = plain(source);
        if (!before || before.size > 8n * 1024n * 1024n) return false;
        io.copyFileSync(source, staged, fs.constants.COPYFILE_EXCL);
        const after = plain(source);
        if (!after || stamp(after) !== stamp(before)) return false;
        await windowsAcl([{ path: staged, directory: false, nativeStorage: true, requireProtected: true, prepare: true }]);
        // Recheck after the ACL subprocess as well: an external writer must
        // not be overwritten between the initial copy and publication.
        assertHeld();
        if (stamp(plain(source)) !== stamp(before)) return false;
        io.renameSync(staged, source);
        return true;
      }, Date.now, createPrivateWindowsDirectory);
    } finally {
      try { io.rmSync(staging, { recursive: true, force: true }); } catch { /* 已原子移走 */ }
    }
  }

  async function prepareCredentialStorage({ authPath } = {}) {
    invalidateStorageQualification();
    const directory = path.dirname(files.models);
    if (path.resolve(String(authPath)) !== path.join(directory, 'auth.json')) return false;
    // 非 Windows 平台由 Pi 自己的 mkdir(0700)/mode(0600) 保证；只做复核。
    if (process.platform !== 'win32') return authorizeCredentialStorage({ authPath });
    try {
      // The common case needs one fresh combined directory/file check. A
      // successful read-only cache entry never authorizes a native write.
      if (await authorizeCredentialStorage({ authPath })) return true;
      if (!parents(directory)) {
        try { io.mkdirSync(directory, { recursive: true, mode: 0o700 }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        if (!parents(directory)) return false;
      }
      // 先确认祖先/目录本身不会被不可信主体改写安全描述符，再动凭据文件。
      await windowsAcl([...storageAncestors(directory).map(p => ({ path: p, directory: true, ancestor: true })),
        { path: directory, directory: true, credentialDirectory: true }], true);
      const auth = plain(authPath);
      if (auth?.size > 8n * 1024n * 1024n) return false;
      if (!auth) {
        const staging = await privateStaging(directory);
        try {
          const staged = path.join(staging, 'auth.json');
          // 与 Pi 的初始形状一致：合法 JSON、无任何秘密。
          io.writeFileSync(staged, '{}\n', { flag: 'wx', mode: 0o600 });
          await windowsAcl([{ path: staged, directory: false, nativeStorage: true, requireProtected: true, prepare: true }]);
          try {
            /* 不能 rename 覆盖：Pi 可能在这几毫秒里刚创建并写入真实凭据。
             * 硬链接是原子“仅当目标不存在”的发布，且沿用已加固文件的同一
             * DACL；随后的 staged 链接由 finally 删除，nlink 回到 1。 */
            io.linkSync(staged, authPath);
          } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            // 并发创建者赢了：复制到新 inode 后替换，绝不改写其内容。
            if (!await publishPrivateCopy(authPath, directory)) return false;
          }
        } finally {
          try { io.rmSync(staging, { recursive: true, force: true }); } catch { /* 已原子移走 */ }
        }
      } else {
        // 已经合格就不要再 Set-AccessControl：重复写 ACL 会改 ctime，使 worker
        // 在同一保存流程里的 inspect 误判为“文件在读取期间变化”。
        if (!await publishPrivateCopy(authPath, directory)) return false;
      }
      return authorizeCredentialStorage({ authPath });
    } catch (error) {
      if (process.env.PI_GUI_ACL_DEBUG) console.error('prepareCredentialStorage:', error);
      return false;
    }
  }
  async function recoverPreparedOperations() {
    if (!(await readOperations()).value.operations.some(item => item.phase === 'prepared')) return;
    const { states, metadata: { receipts } } = readPair();
    const assertCurrent = () => {
      if (keys.some(key => snapshot(files[key]).stamp !== states[key].stamp)) fail('config_conflict');
    };
    await updateOperations(operations => {
      assertCurrent();
      for (let index = operations.length - 1; index >= 0; index--) {
        const operation = operations[index];
        if (operation.phase !== 'prepared') continue;
        if (!Object.hasOwn(receipts, operation.requestId)) {
          operations.splice(index, 1);
          continue;
        }
        const { fingerprint, result } = receipts[operation.requestId];
        if (fingerprint !== operation.fingerprint || result.serviceId !== operation.providerId) fail('config_recovery_required');
        operations[index] = { ...operation, phase: 'finished', outcome: 'saved-credential-error', revision: result.revision };
      }
    }, undefined, assertCurrent);
  }
  function cleanup() {
    parents(txPath);
    const names = io.readdirSync(txPath);
    if (names.some(name => !fileNames.has(name))) fail('config_unsafe');
    // Remove the publication marker first, after both live files are verified.
    for (const name of ['journal.json', ...names.filter(n => n !== 'journal.json')]) {
      const file = path.join(txPath, name);
      if (plain(file)) io.unlinkSync(file);
    }
    io.rmdirSync(txPath);
    pins.delete(txPath);
    syncDirectory(path.dirname(txPath));
  }
  async function install(key, data, installId, guard) {
    const target = files[key];
    const temp = key === 'models' ? path.join(txPath, 'models.install') : target + `.pi-gui-${installId}.tmp`;
    // The published journal owns this installation path across restarts.
    if (plain(temp)) io.unlinkSync(temp);
    let staged;
    try {
      // The names are private/random. Exclusive creation prevents path reuse.
      await writeExclusive(temp, data, key === 'models');
      staged = snapshot(temp);
      if (staged.digest !== hash(data)) fail('config_unsafe');
      guard();
      if (snapshot(temp).stamp !== staged.stamp) fail('config_unsafe');
      io.renameSync(temp, target);
      staged = null;
      syncDirectory(path.dirname(target));
    } finally { if (staged && snapshot(temp).stamp === staged.stamp) io.unlinkSync(temp); }
  }
  async function recover(checkpoints = false) {
    if (!stat(txPath)) return;
    parents(txPath);
    const names = io.readdirSync(txPath);
    if (names.some(name => !fileNames.has(name))) fail('config_unsafe');
    const targets = [{ path: txPath, directory: true }, ...names.map(name => ({ path: path.join(txPath,name), directory: false }))];
    const witnesses = targets.map(target => {
      const s = target.directory ? stat(target.path) : plain(target.path);
      if (!s || (process.platform !== 'win32' && (s.uid !== BigInt(process.getuid()) || (s.mode & 0o077n) !== 0n))) fail('config_unsafe');
      return stamp(s);
    });
    if (process.platform === 'win32') await windowsAcl(targets, true);
    if (targets.some((target, index) => stamp(stat(target.path)) !== witnesses[index])) fail('config_unsafe');
    const journal = snapshot(path.join(txPath, 'journal.json'));
    if (!journal.data) { cleanup(); return; }
    try {
      const manifest = parse(journal.data);
      if (manifest.version !== 1 || !/^[a-f0-9-]{36}$/.test(manifest.installId) || manifest.files?.models !== hash(files.models) || manifest.files?.metadata !== hash(files.metadata)) fail('config_recovery_required');
      const staged = {};
      for (const key of keys) {
        const expected = manifest.entries?.[key];
        if (!record(expected) || expected.directory !== parents(path.dirname(files[key]))) fail('config_recovery_required');
        const original = snapshot(path.join(txPath, `${key}.before`));
        staged[key] = snapshot(path.join(txPath, `${key}.after`));
        if (original.digest !== expected.before || staged[key].digest !== expected.after) fail('config_recovery_required');
      }
      function current() {
        if (snapshot(path.join(txPath, 'journal.json')).stamp !== journal.stamp) fail('config_recovery_required');
        return Object.fromEntries(keys.map(key => {
          const expected = manifest.entries[key], live = snapshot(files[key]);
          if (live.digest === expected.after) return [key, 'after'];
          if (live.digest !== expected.before || live.stamp !== expected.stamp) fail('config_recovery_required');
          return [key, 'before'];
        }));
      }
      for (const key of keys) {
        if (current()[key] === 'after') continue;
        if (checkpoints) fault(`before-${key}`);
        await install(key, staged[key].data, manifest.installId, () => {
          if (current()[key] !== 'before') fail('config_recovery_required');
        });
        if (checkpoints) fault(`after-${key}`);
      }
      if (keys.some(key => current()[key] !== 'after')) fail('config_recovery_required');
      cleanup();
    } catch { fail('config_recovery_required'); }
  }
  function read() {
    try {
      parents(path.dirname(files.models));
      if (stat(txPath)) fail(stat(lockPath) ? 'config_busy' : 'config_recovery_required');
      const { states, ...result } = readPair();
      for (const key of keys) if (snapshot(files[key]).stamp !== states[key].stamp) fail('config_conflict');
      if (stat(txPath)) fail('config_busy');
      return result;
    } catch (e) { if (knownCodes.has(e.code)) throw e; return fail('config_unreadable'); }
  }
  async function transactUnderLock({ expectedRevision, requestId, fingerprint, apply }, credentialOperation = false) {
    try {
      await recover();
      parents(path.dirname(files.metadata), true);
      const { states, ...current } = readPair();
      const receipts = current.metadata.receipts;
      const { value: { operations } } = await readOperations();
      if (keys.some(key => snapshot(files[key]).stamp !== states[key].stamp)) fail('config_conflict');
      const operation = operations.find(item => item.requestId === requestId);
      if (operation && (!credentialOperation || operation.fingerprint !== fingerprint)) fail('request_id_conflict');
      if (credentialOperation && operation?.phase !== 'prepared') fail('config_recovery_required');
      if (requestId && Object.hasOwn(receipts, requestId)) {
        const receipt = receipts[requestId];
        if (receipt?.fingerprint !== fingerprint) fail('request_id_conflict');
        return safeReceipt(receipt.result);
      }
      if (expectedRevision !== undefined && expectedRevision !== current.revision) fail('config_conflict');
      const configBefore = JSON.stringify(current.config);
      const logicalBefore = revisionFor(states.models.digest, current.metadata);
      const customBefore = new Map(Object.entries(current.metadata.services).filter(([, service]) => service.kind === 'custom').map(([id]) =>
        [id, Object.hasOwn(current.config.providers, id) ? current.config.providers[id]?.models ?? [] : []]));
      const heldProviders = new Map(operations.filter(item => item !== operation && unresolved(item))
        .map(item => [item.providerId, JSON.stringify(current.config.providers[item.providerId])]));
      const fields = apply(current);
      for (const [id, before] of heldProviders) {
        if (JSON.stringify(current.config.providers[id]) !== before) fail('config_busy');
      }
      const models = JSON.stringify(current.config) === configBefore ? states.models.data : bytes(current.config);
      const modelsDigest = models === null ? null : hash(models);
      if (current.metadata.syncRequired && (revisionFor(modelsDigest, current.metadata) !== logicalBefore || !current.metadata.syncGeneration)) {
        current.metadata.syncGeneration = randomUUID();
        const configured = (provider, id) => Object.hasOwn(current.config.providers, provider) &&
          Array.isArray(current.config.providers[provider]?.models) && current.config.providers[provider].models.some(model => model?.id === id);
        const removed = new Map();
        for (const pair of [...(current.metadata.syncRemoved ?? []), ...[...customBefore].flatMap(([provider, list]) =>
          Array.isArray(list) ? list.filter(model => isModelId(model?.id)).map(model => [provider, model.id]) : [])]) {
          if (!configured(...pair)) removed.set(JSON.stringify(pair), pair);
        }
        if (removed.size || current.metadata.syncRemoved) current.metadata.syncRemoved = [...removed.values()].slice(-3000);
      }
      const revision = revisionFor(modelsDigest, current.metadata);
      const result = { ...fields, revision };
      if (requestId) {
        Object.defineProperty(receipts, requestId, { value: { fingerprint, result: safeReceipt(result) }, enumerable: true, configurable: true });
        const protectedReceipts = new Map(operations.filter(item => item.phase === 'prepared' || item.phase === 'dispatching')
          .map(item => [item.requestId, item.fingerprint]));
        const ids = Object.keys(receipts);
        let remaining = ids.length - RECEIPT_LIMIT;
        for (const id of ids) {
          if (remaining <= 0) break;
          if (id === requestId || protectedReceipts.get(id) === receipts[id].fingerprint) continue;
          delete receipts[id];
          remaining--;
        }
        if (remaining > 0) fail('config_busy');
      }
      validateMetadata(current.metadata);
      const next = { models, metadata: bytes(current.metadata) };
      for (const key of keys) {
        if (next[key]?.length > LIMIT) fail('config_invalid');
        if (!states[key].data || states[key].digest === (next[key] === null ? null : hash(next[key]))) continue;
        if ((states[key].mode & 0o200n) === 0n) fail('config_write_failed');
        const fd = io.openSync(files[key], io.constants.O_RDWR | (io.constants.O_NOFOLLOW || 0));
        try { if (stamp(io.fstatSync(fd, { bigint: true })) !== states[key].stamp) fail('config_conflict'); }
        finally { io.closeSync(fd); }
      }
      io.mkdirSync(txPath, { mode: 0o700 });
      parents(txPath);
      if (process.platform === 'win32') await windowsAcl([{ path: txPath, directory: true, prepare: true }]);
      let published = false;
      try {
        const entries = {};
        for (const key of keys) {
          const before = states[key];
          if (before.data) await writeExclusive(path.join(txPath, `${key}.before`), before.data);
          if (next[key]) await writeExclusive(path.join(txPath, `${key}.after`), next[key]);
          entries[key] = { directory: parents(path.dirname(files[key])), before: before.digest, stamp: before.stamp, after: next[key] === null ? null : hash(next[key]) };
        }
        fault('before-publish');
        for (const key of keys) if (snapshot(files[key]).stamp !== states[key].stamp) fail('config_conflict');
        const pending = path.join(txPath, 'journal.pending');
        await writeExclusive(pending, bytes({ version: 1, installId: randomUUID(), files: { models: hash(files.models), metadata: hash(files.metadata) }, entries }));
        parents(txPath);
        io.renameSync(pending, path.join(txPath, 'journal.json'));
        published = true;
        syncDirectory(txPath);
        syncDirectory(path.dirname(txPath));
        await recover(true);
      } catch (e) {
        if (published) fail('config_recovery_required');
        cleanup();
        throw e;
      }
      return result;
    } catch (e) {
      if (knownCodes.has(e.code) || e?.providerMutation === true) throw e;
      if (['EACCES','EPERM'].includes(e.code)) fail('config_unreadable');
      return fail('config_write_failed');
    }
  }
  async function transact(options) {
    try { return await withLock(() => transactUnderLock(options)); }
    catch (e) {
      if (knownCodes.has(e.code) || e?.providerMutation === true) throw e;
      if (['EACCES','EPERM'].includes(e.code)) fail('config_unreadable');
      return fail('config_write_failed');
    }
  }
  async function withCredentialOperation(run) {
    const release = await acquireLock();
    invalidateStorageQualification();
    let active = true;
    function guard() { if (!active) fail('config_busy'); }
    function receiptFor(requestId, fingerprint, operation, metadata) {
      const stored = Object.hasOwn(metadata.receipts, requestId) ? metadata.receipts[requestId] : null;
      if ((operation && operation.fingerprint !== fingerprint) || (stored && stored.fingerprint !== fingerprint)) fail('request_id_conflict');
      if (operation && stored && stored.result.serviceId !== operation.providerId) fail('config_recovery_required');
      return stored && safeReceipt(stored.result);
    }
    async function lookup(requestId, fingerprint) {
      guard();
      const { states, metadata } = readPair();
      const operation = (await readOperations()).value.operations.find(item => item.requestId === requestId);
      guard();
      if (keys.some(key => snapshot(files[key]).stamp !== states[key].stamp)) fail('config_conflict');
      return { operation, receipt: receiptFor(requestId, fingerprint, operation, metadata) };
    }
    async function prepare({ requestId, fingerprint, providerId, action }) {
      const prior = await lookup(requestId, fingerprint);
      if (prior.operation || prior.receipt) fail('request_id_conflict');
      await updateOperations(operations => reserveOperation(operations, { requestId, fingerprint, providerId, action, phase: 'prepared' }));
    }
    async function update(requestId, change) {
      guard();
      let states;
      await updateOperations(operations => {
        guard();
        const index = operations.findIndex(item => item.requestId === requestId);
        if (index < 0) fail('config_recovery_required');
        const operation = operations[index];
        // updateOperations just qualified this exact journal. Reuse its entry,
        // and bind the receipt's config files through replacement publication.
        const current = readPair();
        states = current.states;
        const receipt = receiptFor(requestId, operation.fingerprint, operation, current.metadata);
        const next = change(operation, receipt);
        if (next) operations[index] = next;
        else operations.splice(index, 1);
      }, undefined, () => {
        guard();
        if (keys.some(key => snapshot(files[key]).stamp !== states[key].stamp)) fail('config_conflict');
      });
    }
    try {
      await recover();
      await recoverPreparedOperations();
      return await run({ lookup, prepare,
        transact(options) { guard(); return transactUnderLock(options, true); },
        isCurrent(revision) {
          guard();
          const current = readPair();
          return current.revision === revision && keys.every(key => snapshot(files[key]).stamp === current.states[key].stamp);
        },
        async dispatch(requestId) {
          await update(requestId, (operation, receipt) => {
            if (!receipt || operation.phase !== 'prepared') fail('config_recovery_required');
            fault('before-credential-dispatch');
            return { ...operation, phase: 'dispatching' };
          });
        },
        async finish(requestId, outcome) {
          await update(requestId, (operation, receipt) => {
            if (!receipt || operation.phase === 'finished' || !credentialOutcomes.has(outcome) ||
                (operation.phase === 'prepared' && outcome !== 'saved-credential-error') ||
                (outcome === 'saved' && operation.action !== 'apply-staged') ||
                (outcome === 'cleared' && operation.action !== 'clear-native')) fail('config_recovery_required');
            fault('before-credential-finish');
            return { ...operation, phase: 'finished', outcome, revision: receipt.revision };
          });
        },
        async confirmStopped(requestId) {
          await update(requestId, (operation, receipt) => {
            if (operation.phase !== 'dispatching' && operation.outcome !== 'credential-unconfirmed') fail('config_recovery_required');
            const revision = operation.revision ?? receipt?.revision;
            if (!revision) fail('config_recovery_required');
            return { ...operation, phase: 'finished', outcome: 'credential-unconfirmed-stopped', revision };
          });
        },
        async abandon(requestId) {
          await update(requestId, (operation, receipt) => {
            if (receipt || operation.phase !== 'prepared') fail('config_recovery_required');
            return null;
          });
        },
      });
    } finally {
      active = false;
      release();
    }
  }
  async function recoverPending() {
    if (!stat(txPath)) return;
    return withLock(() => recover());
  }
  return { read, transact, recoverPending, withCredentialOperation, acquireOAuthWrite, readAuthSyncIntent, readSyncEvidence, authorizeCredentialStorage, qualifyCredentialStorage, prepareCredentialStorage,
    planCredentialStorageRepair, repairCredentialStorage };
}
