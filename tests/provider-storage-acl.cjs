const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');

const storeEntry = pathToFileURL(path.resolve(__dirname, '../server/provider-config-store.js')).href;
const aclEntry = pathToFileURL(path.resolve(__dirname, '../server/provider-storage-acl.js')).href;
const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

test('native ACL work yields to unrelated event-loop work', { skip: process.platform !== 'win32' }, async () => {
  const { createWindowsStorageAcl } = await import(aclEntry);
  const pending = createWindowsStorageAcl().verify([]);
  assert.equal(typeof pending?.then, 'function', 'ACL subprocesses must be asynchronous');
  let ticked = false;
  await new Promise(resolve => setImmediate(() => { ticked = true; resolve(); }));
  assert.equal(ticked, true);
  await pending;
});
function ps(script, fixturePath) {
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + script], {
    env: { ...process.env, PI_GUI_ACL_FIXTURE: fixturePath }, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout.trim()) : null;
}
function descriptor(file) {
  // Use the same .NET ACL surface as add() and the product. A pwsh parent can
  // export Core-only modules that Windows PowerShell cannot autoload.
  return ps("$a=[IO.DirectoryInfo]::new($env:PI_GUI_ACL_FIXTURE).GetAccessControl(); [ordered]@{sddl=$a.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Owner,Group,Access');canonical=$a.AreAccessRulesCanonical;rules=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|%{[ordered]@{sid=$_.IdentityReference.Value;type=[string]$_.AccessControlType;rights=[int]$_.FileSystemRights;inherit=[int]$_.InheritanceFlags;propagation=[int]$_.PropagationFlags}})}|ConvertTo-Json -Compress -Depth 5", file);
}
function add(file, rights, { sid = 'S-1-5-21-111111-222222-333333-4444', type = 'Allow', inherit = 'None', propagation = 'None' } = {}) {
  ps(`$i=[IO.DirectoryInfo]::new($env:PI_GUI_ACL_FIXTURE);$a=$i.GetAccessControl([Security.AccessControl.AccessControlSections]'Owner,Access'); $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('${sid}'),'${rights}','${inherit}','${propagation}','${type}')); $i.SetAccessControl($a)`, file);
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-provider-acl-'));
  ps("$s=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner($s);$a.SetAccessRuleProtection($true,$false);$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($s,'FullControl','ContainerInherit, ObjectInherit','None','Allow'));[IO.DirectoryInfo]::new($env:PI_GUI_ACL_FIXTURE).SetAccessControl($a)", root);
  const directory = path.join(root, 'agent');
  const sibling = path.join(root, 'other-application');
  const child = path.join(directory, 'sessions');
  fs.mkdirSync(directory); fs.mkdirSync(sibling); fs.mkdirSync(child);
  t.after(() => {
    const temp = path.resolve(os.tmpdir()) + path.sep;
    assert.ok(path.resolve(root).startsWith(temp) && path.basename(root).startsWith('pi-provider-acl-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, directory, sibling, child, targets: [
    { path: root, directory: true, ancestor: true },
    { path: directory, directory: true, credentialDirectory: true },
  ] };
}

test('the native credential store exposes a bounded application repair, never arbitrary path mutation', async () => {
  const { createProviderConfigStore } = await import(storeEntry);
  const store = createProviderConfigStore({ modelsJson: path.join(os.tmpdir(), 'unused-models.json'), metadataPath: path.join(os.tmpdir(), 'unused-meta.json') });
  assert.equal(typeof store.planCredentialStorageRepair, 'function');
  assert.equal(typeof store.repairCredentialStorage, 'function');
  assert.deepEqual((await store.planCredentialStorageRepair({ authPath: path.join(os.tmpdir(), 'wrong-auth.json') })), { ok: false, code: 'storage_repair_unsupported' });
});

test('ACL fixture setup and reads survive an inherited Core-only Security module search path', { skip: process.platform !== 'win32' }, t => {
  const moduleFixture = fixture(t);
  const modules = path.join(moduleFixture.root, 'core-modules');
  const security = path.join(modules, 'Microsoft.PowerShell.Security');
  fs.mkdirSync(security, { recursive: true });
  fs.writeFileSync(path.join(security, 'Microsoft.PowerShell.Security.psd1'), "@{ModuleVersion='7.0.0.0';CompatiblePSEditions=@('Core');CmdletsToExport=@('Get-Acl','Set-Acl');NestedModules='unavailable-core-only.dll'}");
  const previous = process.env.PSModulePath;
  let f, observed;
  try {
    process.env.PSModulePath = modules;
    f = fixture(t);
    observed = descriptor(f.directory);
  } finally {
    if (previous === undefined) delete process.env.PSModulePath;
    else process.env.PSModulePath = previous;
  }
  assert.deepEqual(observed, descriptor(f.directory), 'fixture evidence must not depend on parent PowerShell module resolution');
});

test('repair denies only dangerous rights on confirmed nodes and preserves descendant/sibling descriptors', { skip: process.platform !== 'win32' }, async t => {
  const { createWindowsStorageAcl } = await import(aclEntry);
  const f = fixture(t);
  add(f.root, 'Modify, DeleteSubdirectoriesAndFiles', { inherit: 'ContainerInherit, ObjectInherit' });
  const childBefore = descriptor(f.child).sddl, siblingBefore = descriptor(f.sibling).sddl;
  const acl = createWindowsStorageAcl();
  const plan = (await acl.plan(f.targets, 'fixture-authority'));
  assert.equal(plan.ok, true);
  assert.equal(plan.targets.length, 2);
  assert.ok(plan.targets.every(item => item.principals.length === 1));
  assert.ok(!JSON.stringify(plan).includes('sddl'));
  const result = (await acl.repair(plan.planId, 'fixture-authority'));
  assert.equal(result.ok, true);
  assert.equal(result.changedCount, 2);
  assert.equal((await acl.verify(f.targets)), true);
  assert.equal(descriptor(f.child).sddl, childBefore);
  assert.equal(descriptor(f.sibling).sddl, siblingBefore);
  for (const target of [f.root, f.directory]) {
    const current = descriptor(target);
    assert.equal(current.canonical, true);
    const denies = current.rules.filter(rule => rule.type === 'Deny');
    assert.equal(denies.length, 1);
    assert.equal(denies[0].inherit, 0);
    assert.equal(denies[0].propagation, 0);
  }
  assert.equal((await acl.repair(plan.planId, 'fixture-authority')).ok, false, 'plans are single use');
});

test('repair rejects current group and owner special identities rather than locking out the application user', { skip: process.platform !== 'win32' }, async t => {
  const { createWindowsStorageAcl } = await import(aclEntry);
  for (const sid of ['S-1-1-0', 'S-1-5-11', 'S-1-3-4']) {
    const f = fixture(t);
    add(f.directory, 'Write', { sid });
    const before = descriptor(f.directory).sddl;
    assert.equal((await createWindowsStorageAcl().plan(f.targets, 'fixture')).ok, false, sid);
    assert.equal(descriptor(f.directory).sddl, before);
  }
});

test('same SID explicit denies qualify, but inherit-only and other SID denies do not hide dangerous grants', { skip: process.platform !== 'win32' }, async t => {
  const { createWindowsStorageAcl } = await import(aclEntry);
  const f = fixture(t), acl = createWindowsStorageAcl();
  add(f.directory, 'Write');
  add(f.directory, 'Write', { type: 'Deny', inherit: 'ContainerInherit', propagation: 'InheritOnly' });
  assert.equal((await acl.verify(f.targets)), false);
  add(f.directory, 'Write', { type: 'Deny', sid: 'S-1-5-21-111111-222222-333333-5555' });
  assert.equal((await acl.verify(f.targets)), false);
  add(f.directory, 'Write', { type: 'Deny' });
  assert.equal((await acl.verify(f.targets)), true);
});

test('changed ACLs, authority mismatch, expired plans and directory replacement cannot apply an old approval', { skip: process.platform !== 'win32' }, async t => {
  const { createWindowsStorageAcl } = await import(aclEntry);
  let clock = 100;
  const acl = createWindowsStorageAcl({ now: () => clock, ttlMs: 1000 });
  const f = fixture(t);
  add(f.directory, 'Write');
  let plan = (await acl.plan(f.targets, 'fixture'));
  assert.equal(plan.ok, true);
  assert.equal((await acl.repair(plan.planId, 'other-authority')).ok, false);
  plan = (await acl.plan(f.targets, 'fixture'));
  clock += 1001;
  assert.equal((await acl.repair(plan.planId, 'fixture')).ok, false);
  plan = (await acl.plan(f.targets, 'fixture'));
  add(f.directory, 'Read', { sid: 'S-1-5-21-111111-222222-333333-5555' });
  assert.equal((await acl.repair(plan.planId, 'fixture')).ok, false);
  plan = (await acl.plan(f.targets, 'fixture'));
  fs.renameSync(f.directory, f.directory + '-old');
  fs.mkdirSync(f.directory);
  const replacement = descriptor(f.directory).sddl;
  assert.equal((await acl.repair(plan.planId, 'fixture')).ok, false);
  assert.equal(descriptor(f.directory).sddl, replacement);
});

test('Pi auth-file lock refuses existing CLI locks, bounds stale time and never removes a replacement lock', async t => {
  const { withPiAuthFileLock } = await import(storeEntry);
  assert.equal(typeof withPiAuthFileLock, 'function');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-provider-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const authPath = path.join(root, 'auth.json'), lock = authPath + '.lock';
  fs.writeFileSync(authPath, '{}\n');
  fs.mkdirSync(lock);
  await assert.rejects(async () => (await withPiAuthFileLock(authPath, fs, () => assert.fail('CLI lock ignored'))));
  fs.rmdirSync(lock);
  let called = false;
  (await withPiAuthFileLock(authPath, fs, assertHeld => { called = true; assertHeld(); }));
  assert.equal(called, true);
  assert.equal(fs.existsSync(lock), false);
  await assert.rejects(async () => (await withPiAuthFileLock(authPath, fs, assertHeld => {
    fs.renameSync(lock, lock + '-retired');
    fs.mkdirSync(lock);
    assertHeld();
  })));
  assert.equal(fs.existsSync(lock), true, 'a replacement lock belongs to the other writer');
  fs.rmdirSync(lock);
  let clock = 100;
  await assert.rejects(async () => (await withPiAuthFileLock(authPath, fs, assertHeld => { clock += 5001; assertHeld(); }, () => clock)));
  assert.equal(fs.existsSync(lock), false);
});

test('private staging is created exclusively with its DACL, even beneath inherited foreign write grants', { skip: process.platform !== 'win32' }, async t => {
  const { createPrivateWindowsDirectory } = await import(storeEntry);
  assert.equal(typeof createPrivateWindowsDirectory, 'function');
  const f = fixture(t);
  add(f.directory, 'FullControl', { inherit: 'ContainerInherit, ObjectInherit' });
  const staging = path.join(f.directory, 'new-private-staging');
  (await createPrivateWindowsDirectory(staging));
  const rules = descriptor(staging).rules;
  assert.equal(rules.length, 1);
  assert.equal(rules[0].type, 'Allow');
  await assert.rejects(async () => (await createPrivateWindowsDirectory(staging)), 'exclusive creation must reject an existing name');
  assert.deepEqual(descriptor(staging).rules, rules, 'existing objects must not be re-ACLed');
});
