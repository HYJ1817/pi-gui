'use strict';
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function fileAcl(file, { protect = false, ownerOnly = false } = {}) {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  // The CI parent runs pwsh. Its module path can resolve a Security module
  // that Windows PowerShell cannot load. The FileInfo methods only need .NET.
  const script = `
    $ErrorActionPreference = 'Stop'
    $PSModuleAutoLoadingPreference = 'None'
    $info = [IO.FileInfo]::new($env:PI_GUI_TEST_ACL_FILE)
    ${protect || ownerOnly ? `
      $acl = $info.GetAccessControl()
      $acl.SetAccessRuleProtection($true, ${ownerOnly ? '$false' : '$true'})
      ${ownerOnly ? `
        $person = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($person, 'FullControl', 'Allow')
        $acl.SetAccessRule($rule)
      ` : ''}
      $info.SetAccessControl($acl)
    ` : ''}
    $acl = $info.GetAccessControl()
    ${protect || ownerOnly ? "if (!$acl.AreAccessRulesProtected) { throw 'Expected a protected fixture DACL' }" : ''}
    $sid = [Security.Principal.SecurityIdentifier]
    $acl.GetOwner($sid).Value
    $acl.GetGroup($sid).Value
    $acl.AreAccessRulesProtected
    foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
      $rule.IdentityReference.Value, $rule.AccessControlType, [int]$rule.FileSystemRights,
        $rule.IsInherited, $rule.InheritanceFlags, $rule.PropagationFlags -join '|'
    }
  `;
  return execFileSync(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, PI_GUI_TEST_ACL_FILE: file },
  }).trim();
}

module.exports = { fileAcl };
