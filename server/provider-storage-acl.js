import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function runWindowsStorageScript(script, input, { timeoutMs = 20_000, maxBuffer = 1024 * 1024 } = {}) {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(resolve => {
    const child = execFile(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer,
    }, (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

// Process startup/shutdown itself can touch TEMP. For a busy ancestor,
// bracket a *live* descriptor read with Node's full filesystem witnesses.
// Only a clock-only miss can request another sample. A descriptor mismatch,
// a failed check or a missing response terminates the proof immediately.
const READ_ANCESTORS = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$paths = [Console]::In.ReadLine() | ConvertFrom-Json
$hash = [Security.Cryptography.SHA256]::Create()
$sections = [Security.AccessControl.AccessControlSections]'Owner,Access'
[Console]::WriteLine('ready')
while ([Console]::In.ReadLine() -ceq 'read') {
  $descriptors = foreach ($path in $paths) {
    $dir = [IO.DirectoryInfo]::new($path)
    if (-not $dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
    $dir.GetAccessControl().GetSecurityDescriptorSddlForm($sections)
  }
  [Console]::WriteLine([Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes(($descriptors -join '|')))))
}
`;

export async function confirmWindowsAncestors(paths, digest, witness) {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', READ_ANCESTORS],
    { windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout });
  child.on('error', () => lines.close());
  child.stdin.on('error', () => lines.close());
  try {
    child.stdin.write(JSON.stringify(paths) + '\n');
    let before, samples = 0;
    for await (const line of lines) {
      if (!samples) {
        if (line !== 'ready') return false;
      } else {
        if (line !== digest) return false;
        const after = witness();
        if (after && after === before) return after;
      }
      if (++samples > 16 || !(before = witness())) return false;
      child.stdin.write('read\n');
    }
    return false;
  } finally {
    lines.close();
    child.stdin.end();
  }
}

// Both the ordinary qualifier and the confirmed repair use this conservative
// policy. It deliberately does not attempt to emulate arbitrary AccessCheck:
// only an applicable, explicit, same-SID deny in a canonical DACL can cancel
// an allow. Unknown/object/callback ACEs remain unqualified.
export const WINDOWS_STORAGE_ACL_POLICY = String.raw`
$currentIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $currentIdentity.User
$trusted = @($sid.Value, 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
$currentPrincipals = @($sid.Value) + @($currentIdentity.Groups | ForEach-Object { $_.Value })
function Trusted([string]$value) { return ($value -in $trusted) }
function ExpandedMask([int]$value) {
  $mask = ([long]$value) -band 4294967295
  if ($mask -band 2147483648) { $mask = $mask -bor 1179785 }
  if ($mask -band 1073741824) { $mask = $mask -bor 1179926 }
  if ($mask -band 536870912) { $mask = $mask -bor 1179808 }
  if ($mask -band 268435456) { $mask = $mask -bor 2032127 }
  return ($mask -band 268435455)
}
function DirectoryAnalysis([string]$sddl, [bool]$credentialDirectory, [bool]$repair) {
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($sddl)
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetSecurityDescriptorSddlForm($sddl)
  if (-not $raw.Owner -or -not (Trusted $raw.Owner.Value) -or -not $raw.DiscretionaryAcl -or -not $acl.AreAccessRulesCanonical) { throw 'unsupported-acl' }
  foreach ($ace in $raw.DiscretionaryAcl) {
    if ($ace -isnot [Security.AccessControl.CommonAce] -or $ace.IsCallback -or
        $ace.AceType -notin @([Security.AccessControl.AceType]::AccessAllowed,[Security.AccessControl.AceType]::AccessDenied)) { throw 'unsupported-ace' }
  }
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  $danger = [long][Security.AccessControl.FileSystemRights]'DeleteSubdirectoriesAndFiles, Delete, ChangePermissions, TakeOwnership'
  if ($credentialDirectory) { $danger = $danger -bor [long][Security.AccessControl.FileSystemRights]'Write, AppendData, CreateDirectories' }
  $denied = @{}
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -eq 'Deny' -and -not $rule.IsInherited -and
        -not ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) {
      $key = $rule.IdentityReference.Value
      $denied[$key] = [long]$denied[$key] -bor (ExpandedMask ([int]$rule.FileSystemRights))
    }
  }
  $hazards = @{}
  foreach ($rule in $rules) {
    $key = $rule.IdentityReference.Value
    if ($rule.AccessControlType -ne 'Allow' -or (Trusted $key) -or
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
    $effective = (ExpandedMask ([int]$rule.FileSystemRights)) -band $danger -band (-bnot [long]$denied[$key])
    if ($effective) { $hazards[$key] = [long]$hazards[$key] -bor $effective }
  }
  foreach ($key in @($hazards.Keys | Sort-Object)) {
    # Broad groups, special owner identities and the current token cannot be
    # denied safely. No display-name or stale-account exception grants trust.
    if ($repair -and ($key -in $currentPrincipals -or
        ($key -notmatch '^S-1-5-21-\d+-\d+-\d+-\d+$' -and $key -notmatch '^S-1-15-[23]-(\d+-){6,}\d+$'))) { throw 'unsafe-repair-principal' }
    [ordered]@{ sid = $key; mask = [long]$hazards[$key] }
  }
}
`;

const NATIVE_REPAIR = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$request=[Console]::In.ReadToEnd()|ConvertFrom-Json
${WINDOWS_STORAGE_ACL_POLICY}
$pins=$null
$changed=0
try {
  if($request.mode -eq 'repair' -and ((@($currentPrincipals|Sort-Object) -join '|') -cne (@($request.token) -join '|'))){throw 'token-changed'}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Security.AccessControl;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public sealed class ProviderAclPins:IDisposable {
 [StructLayout(LayoutKind.Sequential,Pack=4)] public struct Info {public uint Attributes;public long Creation,Access,Write;public uint Volume,SizeHigh,SizeLow,Links,High,Low;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string p,uint a,uint s,IntPtr security,uint d,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder b,uint n,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string p);
 [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle h,int type,uint fields,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr sd,uint rev,uint fields,out IntPtr text,out uint size);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool SetKernelObjectSecurity(SafeFileHandle h,uint fields,byte[] descriptor);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
 readonly List<SafeFileHandle> handles=new List<SafeFileHandle>();readonly List<string> paths=new List<string>();
 static void Check(bool ok){if(!ok)throw new IOException("storage_acl_refused");}
 static SafeFileHandle Open(string p,bool write){var h=CreateFileW(p,0x20080u|(write?0x40000u:0),3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);if(h.IsInvalid){h.Dispose();throw new IOException("storage_acl_open_refused");}return h;}
 static Info Stat(SafeFileHandle h){Info i;Check(GetFileInformationByHandle(h,out i));Check((i.Attributes&0x410)==0x10);return i;}
 static string Id(Info i){return i.Volume.ToString("x8")+":"+i.High.ToString("x8")+i.Low.ToString("x8")+":"+i.Creation.ToString();}
 static void Canonical(SafeFileHandle h,string p){var b=new StringBuilder(8192);uint n=GetFinalPathNameByHandleW(h,b,8192,0);Check(n>0&&n<8192&&String.Equals(b.ToString(),"\\\\?\\"+p,StringComparison.OrdinalIgnoreCase));}
 public ProviderAclPins(string[] names,bool[] write){try{Check(names.Length>0&&names.Length<=128&&names.Length==write.Length);for(int n=0;n<names.Length;n++){string p=Path.GetFullPath(names[n]);Check(!p.StartsWith("\\\\")&&GetDriveTypeW(Path.GetPathRoot(p))==3);var h=Open(p,write[n]);handles.Add(h);paths.Add(p);Stat(h);Canonical(h,p);}Validate();}catch{Dispose();throw;}}
 public string Identity(int n){return Id(Stat(handles[n]));}
 public string Descriptor(int n){IntPtr owner,group,dacl,sacl,sd,text;uint size;Check(GetSecurityInfo(handles[n],1,5,out owner,out group,out dacl,out sacl,out sd)==0);try{Check(ConvertSecurityDescriptorToStringSecurityDescriptorW(sd,1,5,out text,out size)&&size<=65536);try{return Marshal.PtrToStringUni(text);}finally{LocalFree(text);}}finally{LocalFree(sd);}}
 public void Validate(){for(int n=0;n<handles.Count;n++){Canonical(handles[n],paths[n]);string before=Identity(n);using(var again=Open(paths[n],false)){Check(Id(Stat(again))==before);Canonical(again,paths[n]);}}}
 public void WriteDacl(int n,string sddl){Validate();var sd=new RawSecurityDescriptor(sddl);byte[] bytes=new byte[sd.BinaryLength];sd.GetBinaryForm(bytes,0);Check(SetKernelObjectSecurity(handles[n],4,bytes));Validate();}
 public void Dispose(){foreach(var h in handles)h.Dispose();handles.Clear();}
}
'@
  $targets=@($request.targets)
  $names=[string[]]@($targets|ForEach-Object{$_.path})
  $write=[bool[]]@($targets|ForEach-Object{$request.mode -eq 'repair' -and @($_.hazards).Count -gt 0})
  $pins=[ProviderAclPins]::new($names,$write)
  $nodes=@()
  for($n=0;$n -lt $targets.Count;$n++) {
    $target=$targets[$n]
    $sddl=$pins.Descriptor($n);$identity=$pins.Identity($n)
    if($request.mode -eq 'repair' -and ($target.sddl -cne $sddl -or $target.identity -cne $identity)){throw 'stale'}
    $hazards=@(DirectoryAnalysis $sddl ([bool]$target.credentialDirectory) ($request.mode -ne 'verify'))
    $nodes+=,[ordered]@{path=$target.path;identity=$identity;sddl=$sddl;ancestor=[bool]$target.ancestor;directory=$true;credentialDirectory=[bool]$target.credentialDirectory;hazards=$hazards}
  }
  $pins.Validate()
  if($request.mode -eq 'repair') {
    for($n=0;$n -lt $nodes.Count;$n++) {
      $node=$nodes[$n]
      if(@($node.hazards).Count -eq 0){continue}
      # Check the complete plan before each write; all directory identities are
      # pinned without FILE_SHARE_DELETE, and writes address handles, not paths.
      for($j=0;$j -lt $nodes.Count;$j++){if($pins.Descriptor($j) -cne $nodes[$j].sddl){throw 'stale'}}
      $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetSecurityDescriptorSddlForm($node.sddl)
      foreach($hazard in $node.hazards){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($hazard.sid),[Security.AccessControl.FileSystemRights][int]$hazard.mask,'None','None','Deny'))}
      # SetKernelObjectSecurity applies only this handle's DACL. Unlike
      # SetSecurityInfo it does not walk children to propagate inherited ACEs.
      $pins.WriteDacl($n,$acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Owner,Access'))
      $node.sddl=$pins.Descriptor($n)
      if(@(DirectoryAnalysis $node.sddl ([bool]$node.credentialDirectory) $false).Count){throw 'verify'}
      $changed++
    }
    for($j=0;$j -lt $nodes.Count;$j++){$finalSddl=$pins.Descriptor($j);if($finalSddl -cne $nodes[$j].sddl -or @(DirectoryAnalysis $finalSddl ([bool]$nodes[$j].credentialDirectory) $false).Count){throw 'verify'}}
    $pins.Validate()
    [ordered]@{ok=$true;changedCount=$changed}|ConvertTo-Json -Compress
  } elseif($request.mode -eq 'verify') {
    [ordered]@{ok=(@($nodes|Where-Object{@($_.hazards).Count -gt 0}).Count -eq 0)}|ConvertTo-Json -Compress
  } else {
    [ordered]@{ok=$true;nodes=$nodes;token=@($currentPrincipals|Sort-Object)}|ConvertTo-Json -Compress -Depth 10
  }
} catch {
  [ordered]@{ok=$false;code=$(if($changed -gt 0){'storage_repair_partial'}else{'storage_repair_unsupported'});changedCount=$changed}|ConvertTo-Json -Compress
} finally { if($pins){$pins.Dispose()} }
`;

const rights = [['DeleteSubdirectoriesAndFiles', 64], ['Delete', 65536], ['ChangePermissions', 262144], ['TakeOwnership', 524288],
  ['WriteData', 2], ['AppendData', 4], ['WriteExtendedAttributes', 16], ['WriteAttributes', 256]];

export function createWindowsStorageAcl({ now = Date.now, ttlMs = 180_000 } = {}) {
  const plans = new Map();
  async function run(mode, targets, token) {
    if (process.platform !== 'win32') return { ok: false, code: 'storage_repair_unsupported' };
    const result = await runWindowsStorageScript(NATIVE_REPAIR, { mode, targets, token });
    try { return result.ok ? JSON.parse(result.stdout) : { ok: false, code: 'storage_repair_unsupported' }; }
    catch { return { ok: false, code: 'storage_repair_unsupported' }; }
  }
  return {
    verify: async targets => (await run('verify', targets)).ok === true,
    async plan(targets, authority) {
      for (const [id, plan] of plans) if (plan.expiresAt <= now()) plans.delete(id);
      if (plans.size >= 4) plans.delete(plans.keys().next().value);
      const safeTargets = targets.map(target => ({ ...target, path: path.resolve(target.path) })).sort((a, b) => a.path.length - b.path.length);
      const result = await run('plan', safeTargets);
      if (!result.ok || !Array.isArray(result.nodes)) return { ok: false, code: 'storage_repair_unsupported' };
      const affected = result.nodes.filter(node => node.hazards.length);
      if (!affected.length) return { ok: false, code: 'storage_repair_not_needed' };
      const planId = randomUUID(), expiresAt = now() + Math.min(Math.max(ttlMs, 1), 300_000);
      plans.set(planId, { authority, expiresAt, nodes: result.nodes, token: result.token });
      return { ok: true, planId, expiresAt, targets: affected.map(node => ({ path: node.path,
        rights: rights.filter(([, mask]) => node.hazards.some(hazard => hazard.mask & mask)).map(([name]) => name),
        principals: node.hazards.map(hazard => hazard.sid) })) };
    },
    async repair(planId, authority) {
      const plan = plans.get(planId);
      plans.delete(planId);
      if (!plan || plan.authority !== authority || plan.expiresAt <= now()) return { ok: false, code: 'storage_repair_stale' };
      return run('repair', plan.nodes, plan.token);
    },
  };
}
