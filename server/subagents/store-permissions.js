import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// The existing credential store keeps its ACL primitive private to that
// subsystem. Use its same single-user protected-DACL contract here, without
// importing credential business state or changing the caller's data directory.
const ACL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($request in @($request)) {
$info = if ($request.directory) { [IO.DirectoryInfo]::new($request.path) } else { [IO.FileInfo]::new($request.path) }
if (-not $info.Exists -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
if ($request.initialize) {
  $acl = $info.GetAccessControl()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) { $acl.RemoveAccessRuleAll($rule) }
  $inherit = if ($request.directory) { [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' } else { [Security.AccessControl.InheritanceFlags]::None }
  $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
  $info.SetAccessControl($acl)
}
$queue = [Collections.Generic.Queue[IO.FileSystemInfo]]::new()
$queue.Enqueue($info)
$remaining = 16384
while ($queue.Count) {
  $item = $queue.Dequeue()
  if (--$remaining -lt 0 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
  $check = $item.GetAccessControl()
  $rules = @($check.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  $owner = $check.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $sid.Value -and $owner -ne 'S-1-5-32-544') { exit 1 }
  if ($request.directory -and $item -eq $info -and -not $check.AreAccessRulesProtected) { exit 1 }
  if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }
  if (($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl) { exit 1 }
  if ($request.tree -and $item -is [IO.DirectoryInfo]) {
    if ($rules[0].InheritanceFlags -ne [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' -or
        $rules[0].PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None) { exit 1 }
    foreach ($child in $item.EnumerateFileSystemInfos()) {
      if ($queue.Count -ge $remaining) { exit 1 }
      $queue.Enqueue($child)
    }
  }
}
}
`;
const fail = () => { throw Object.assign(new Error('subagent_storage_private_unavailable'), { code: 'subagent_storage_private_unavailable' }); };
const stamp = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.mode}`;

export function createStorePermissions({ io = fs, privacyCheck } = {}) {
  const knownFiles = new Map();
  let knownDirectory = null;
  function verify(request) {
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const env = { ...process.env };
    delete env.PSModulePath;
    const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ACL_SCRIPT], {
      input: JSON.stringify(request), env, windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'], timeout: 10000,
    });
    if (result.status !== 0) fail();
  }
  function statOf(file, directory) {
    const stat = io.lstatSync(file, { bigint: true });
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) fail();
    return stat;
  }
  function cache(file, directory, stat) {
    if (directory) knownDirectory = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    else knownFiles.set(file, stamp(stat));
  }
  function check(file, directory, initialize = false, tree = false, fresh = false) {
    const stat = statOf(file, directory);
    if (privacyCheck) {
      if (privacyCheck(file, { directory, initialize }) !== true) fail();
      return;
    }
    if (process.platform !== 'win32') {
      if ((stat.mode & 0o077n) !== 0n || typeof process.getuid === 'function' && stat.uid !== BigInt(process.getuid())) fail();
      return;
    }
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    if (!fresh && !tree && (directory ? knownDirectory === identity : knownFiles.get(file) === stamp(stat))) return;
    verify({ path: file, directory, initialize, tree });
    cache(file, directory, statOf(file, directory));
  }
  function ownedFile(file) {
    // Exclusively created empty files inherit from the already verified private
    // directory. Pin the final metadata only after writing through our handle.
    if (!privacyCheck && process.platform === 'win32') knownFiles.set(file, stamp(io.lstatSync(file, { bigint: true })));
  }
  // The protected root gates traversal on POSIX. Windows also permits
  // direct child access, so check descendants in one fresh ACL pass.
  const checkTree = root => check(root, true, false, true);
  const checkFresh = (file, directory, initialize = false) => check(file, directory, initialize, false, true);
  function checkTogether(entries) {
    if (privacyCheck || process.platform !== 'win32') {
      for (const [file, directory] of entries) checkFresh(file, directory);
      return;
    }
    const before = entries.map(([file, directory]) => statOf(file, directory));
    verify(entries.map(([file, directory]) => ({ path: file, directory })));
    for (const [i, [file, directory]] of entries.entries()) {
      const after = statOf(file, directory);
      if (stamp(after) !== stamp(before[i])) fail();
      cache(file, directory, after);
    }
  }
  return { check, checkTree, checkFresh, checkTogether, ownedFile, forgetFile: file => knownFiles.delete(file) };
}
