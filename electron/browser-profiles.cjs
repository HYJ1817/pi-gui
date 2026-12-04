'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const DEFAULT = 'default';
const INCOGNITO = 'incognito';
const isId = id => typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id);
const newError = code => Object.assign(new Error(code), { code });
const validName = name => typeof name === 'string' && name.trim().length > 0
  && name.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(name);

function createBrowserProfiles({ file, sessionForPartition }) {
  const builtIn = Object.freeze({ id: DEFAULT, name: 'Default', temporary: false });
  const incognito = Object.freeze({ id: INCOGNITO, name: 'Incognito', temporary: true });
  const profiles = new Map([[DEFAULT, builtIn]]);
  const leases = new Map();
  const clearing = new Set();
  let defaultProfileId = DEFAULT;
  let available = true;

  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = new Map();
    if (saved.version !== 1 || !Array.isArray(saved.profiles)) throw Error();
    for (const { id, name } of saved.profiles) {
      if (!isId(id) || !validName(name) || entries.has(id)) throw Error();
      entries.set(id, { id, name, temporary: false });
    }
    if (saved.defaultProfileId !== DEFAULT && !entries.has(saved.defaultProfileId)) throw Error();
    for (const [id, profile] of entries) profiles.set(id, profile);
    defaultProfileId = saved.defaultProfileId;
  } catch (err) {
    if (err.code !== 'ENOENT') available = false;
  }

  const check = () => { if (!available) throw newError('profiles_unavailable'); };
  const list = () => ({ available, defaultProfileId, profiles: [...profiles.values(), incognito].map(p => ({ ...p })) });
  const partitionFor = profile => `${profile.temporary ? '' : 'persist:'}pi-gui-profile-${profile.id}`;
  function save(next, selected) {
    const custom = [...next.values()].filter(p => !p.temporary && p.id !== DEFAULT).map(({ id, name }) => ({ id, name }));
    const temporaryFile = `${file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temporaryFile, JSON.stringify({ version: 1, defaultProfileId: selected, profiles: custom }), { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(temporaryFile, file);
    } catch {
      throw newError('profiles_save_failed');
    } finally {
      try { fs.unlinkSync(temporaryFile); } catch {}
    }
  }
  function get(id) {
    check();
    if (clearing.has(id)) throw newError('profile_busy');
    const profile = profiles.get(id);
    if (!profile) throw newError('profile_not_found');
    return profile;
  }
  function create(name, { temporary = false } = {}) {
    check();
    if (!validName(name) || typeof temporary !== 'boolean') throw newError('invalid_profile');
    const profile = { id: randomUUID(), name: name.trim(), temporary };
    if (!temporary) save(new Map(profiles).set(profile.id, profile), defaultProfileId);
    profiles.set(profile.id, profile);
    return { ...profile };
  }
  function rename(id, name) {
    const previous = get(id);
    if (!validName(name) || id === DEFAULT) throw newError('invalid_profile');
    const profile = { ...previous, name: name.trim() };
    if (!profile.temporary) save(new Map(profiles).set(id, profile), defaultProfileId);
    profiles.set(id, profile);
    return { ...profile };
  }
  function selectDefault(id) {
    const profile = get(id);
    if (profile.temporary) throw newError('profile_temporary');
    save(profiles, id);
    defaultProfileId = id;
    return list();
  }
  async function clear(id, remove = false) {
    const profile = get(id);
    if (remove && id === DEFAULT) throw newError('invalid_profile');
    if (leases.get(id)) throw newError('profile_in_use');
    clearing.add(id);
    try {
      const scope = sessionForPartition(partitionFor(profile));
      await scope.clearData();
      if (remove) {
        const selected = defaultProfileId === id ? DEFAULT : defaultProfileId;
        if (!profile.temporary) {
          const next = new Map(profiles);
          next.delete(id);
          save(next, selected);
        }
        profiles.delete(id);
        defaultProfileId = selected;
      }
      return list();
    } finally {
      clearing.delete(id);
    }
  }
  function acquire(id = defaultProfileId, { reusePartition } = {}) {
    check();
    if (id === INCOGNITO) {
      const partition = reusePartition || `pi-gui-incognito-${randomUUID()}`;
      return { id, partition, release() {} };
    }
    const profile = get(id);
    leases.set(id, (leases.get(id) || 0) + 1);
    let released = false;
    return { id, partition: partitionFor(profile), release() {
      if (released) return;
      released = true;
      const count = leases.get(id);
      if (count > 1) leases.set(id, count - 1);
      else leases.delete(id);
    } };
  }
  return { list, create, rename, selectDefault, clear: id => clear(id), remove: id => clear(id, true), acquire,
    inUse: id => leases.has(id),
    getPartitions: () => [...profiles.values()].map(partitionFor) };
}

module.exports = { createBrowserProfiles };
