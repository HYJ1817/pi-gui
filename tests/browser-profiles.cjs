'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBrowserProfiles } = require('../electron/browser-profiles.cjs');

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-browser-profiles-'));
  const file = path.join(directory, 'profiles.json');
  const cleared = [];
  const open = () => createBrowserProfiles({ file, sessionForPartition: partition => ({
    clearData: async () => cleared.push(partition),
  }) });
  try {
    const profiles = open();
    const initial = profiles.acquire();
    assert.match(initial.partition, /^persist:/);
    initial.release();
    assert.equal(profiles.list().defaultProfileId, 'default');
    const work = profiles.create('Work');
    const temporary = profiles.create('Temporary', { temporary: true });
    const first = profiles.acquire('incognito');
    const second = profiles.acquire('incognito');
    assert.notEqual(first.partition, second.partition);
    assert.doesNotMatch(first.partition, /^persist:/);
    first.release();
    second.release();
    profiles.rename(work.id, 'Work renamed');
    profiles.selectDefault(work.id);
    assert.throws(() => profiles.selectDefault(temporary.id), { code: 'profile_temporary' });
    const lease = profiles.acquire();
    await assert.rejects(profiles.clear(work.id), { code: 'profile_in_use' });
    await assert.rejects(profiles.remove(work.id), { code: 'profile_in_use' });
    lease.release();
    await profiles.clear(work.id);
    assert.deepEqual(cleared, [lease.partition]);
    const reopened = open();
    assert.equal(reopened.list().defaultProfileId, work.id);
    assert.ok(reopened.list().profiles.some(p => p.id === work.id && p.name === 'Work renamed'));
    assert.ok(!reopened.list().profiles.some(p => p.id === temporary.id));
    assert.equal(reopened.acquire().partition, lease.partition);
    await profiles.remove(work.id);
    assert.equal(open().list().defaultProfileId, 'default');
    fs.writeFileSync(file, 'invalid');
    assert.throws(() => open().acquire(), { code: 'profiles_unavailable' });
    console.log('Browser profile metadata and leases: 13/13');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
