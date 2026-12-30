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
`;
const fail = () => { throw Object.assign(new Error('subagent_storage_private_unavailable'), { code: 'subagent_storage_private_unavailable' }); };
const stamp = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.mode}`;

export function createStorePermissions({ io = fs, privacyCheck } = {}) {
  const knownFiles = new Map();
  let knownDirectory = null;
  function check(file, directory, initialize = false, tree = false) {
    const stat = io.lstatSync(file, { bigint: true });
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) fail();
    if (privacyCheck) {
      if (privacyCheck(file, { directory, initialize }) !== true) fail();
      return;
    }
    if (process.platform !== 'win32') {
      if ((stat.mode & 0o077n) !== 0n || typeof process.getuid === 'function' && stat.uid !== BigInt(process.getuid())) fail();
      return;
    }
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    if (!tree && (directory ? knownDirectory === identity : knownFiles.get(file) === stamp(stat))) return;
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const env = { ...process.env };
    delete env.PSModulePath;
    const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ACL_SCRIPT], {
      input: JSON.stringify({ path: file, directory, initialize, tree }), env, windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'], timeout: 10000,
    });
    if (result.status !== 0) fail();
    if (directory) knownDirectory = identity;
    else knownFiles.set(file, stamp(io.lstatSync(file, { bigint: true })));
  }
  function ownedFile(file) {
    // Exclusively created empty files inherit from the already verified private
    // directory. Pin the final metadata only after writing through our handle.
    if (!privacyCheck && process.platform === 'win32') knownFiles.set(file, stamp(io.lstatSync(file, { bigint: true })));
  }
  // The protected root gates traversal on POSIX. Windows also permits
  // direct child access, so check descendants in one fresh ACL pass.
  const checkTree = root => check(root, true, false, true);
  return { check, checkTree, ownedFile, forgetFile: file => knownFiles.delete(file) };
}
