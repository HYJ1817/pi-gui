import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { CODEX_APP_SERVER_VERSION } from '../../lib/agent-versions.js';
import { check, digest } from './journal.js';
import { packages, stable } from './provider-install.js';

const ttl = 30 * 60 * 1000;
const pi = 'pi-runtime';

async function registryVersion(name, request) {
  const response = await request('https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest',
    { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
  check(response.ok && response.body);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    bytes += chunk.length;
    check(bytes <= 512 * 1024);
    chunks.push(chunk);
  }
  const pkg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  check(pkg.name === name && stable(pkg.version));
  return pkg.version;
}

// Checks are passive. One-use tickets bind the server's choice of target,
// executable, versions and workspace to the user's subsequent confirmation.
export function createProviderUpdates({ installer, piUpdate, currentCwd, busy, withCli,
  env = process.env, isOffline, compareVersions, lookupPiVersion,
  request = globalThis.fetch, now = Date.now }) {
  const newer = (a, b) => compareVersions(a, b) === 1;
  const cache = new Map(), inflight = new Map(), tickets = new Map();
  let running = '';
  function latest(name, force) {
    const saved = cache.get(name);
    if (!force && saved && now() < saved.until) return saved;
    if (!inflight.has(name)) {
      if (force) cache.delete(name);
      inflight.set(name, registryVersion(name, request).then(version => {
        const source = { version, until: now() + ttl };
        cache.set(name, source);
        return source;
      }).finally(() => inflight.delete(name)));
    }
    return inflight.get(name);
  }
  function offer(scope, row, target, source) {
    const ticket = randomUUID();
    for (const [key, value] of tickets) if (value.until <= now()) tickets.delete(key);
    while (tickets.size >= 100) tickets.delete(tickets.keys().next().value);
    tickets.set(ticket, { binding: digest(scope), row, target, source, until: source?.until ?? now() + ttl });
    return { ...row, ticket };
  }
  async function inspect(scope, id, force) {
    if (id === running) return { id, state: 'running' };
    let current;
    try {
      if (id === pi) {
        const cwd = currentCwd();
        const s = await piUpdate.readStatus({ force });
        if (s.running) return { id, state: 'running' };
        if (!s.ok) return { id, state: 'error' };
        current = s.currentVersion;
        if (!s.updateAvailable) return { id, current, state: 'latest' };
        const row = { id, current, latest: s.latestVersion, unverified: lookupPiVersion(s.latestVersion).status !== 'verified' };
        if (!s.canUpdate || !s.confirmationId || cwd !== currentCwd()) return { ...row, state: 'manual' };
        return offer(scope, { ...row, state: 'available' }, { cwd, confirmationId: s.confirmationId });
      }
      const target = installer.inspect(scope, id);
      if (!target) return null;
      current = await installer.version(scope, target);
      const source = await latest(packages[id], force);
      const remote = source.version;
      check(cache.get(packages[id]) === source && stable(current) && same(target, installer.inspect(scope, id)));
      if (!newer(remote, current)) return { id, current, state: 'latest' };
      // This build speaks one exact app-server protocol. Never break a
      // working Codex by upgrading it past the revision the driver accepts.
      const version = id === 'codex' ? CODEX_APP_SERVER_VERSION : remote;
      if (!newer(version, current) || newer(version, remote)) return { id, current, latest: remote, state: 'incompatible' };
      const row = { id, current, latest: version, kind: target.kind };
      if (target.kind === 'npm' && !target.runner) return { ...row, state: 'manual' };
      return offer(scope, { ...row, state: 'available' }, target, source);
    } catch { return { id, current, state: 'error' }; }
  }
  async function discover(scope, force) {
    if (isOffline(env)) return { offline: true, rows: [] };
    const rows = await Promise.all([...Object.keys(packages), pi].map(id => inspect(scope, id, force)));
    return { rows: rows.filter(Boolean) };
  }
  async function apply(scope, params, current) {
    const { ticket, confirm } = params;
    check(confirm === true && typeof ticket === 'string');
    const item = tickets.get(ticket);
    if (!item || item.binding !== digest(scope) || item.until <= now() || !current()) return { state: 'stale' };
    if (isOffline(env)) return { state: 'offline' };
    if (running || busy()) return { state: 'busy' };
    tickets.delete(ticket);
    const { row: { id, latest, current: before }, target } = item;
    running = id;
    try {
      if (id === pi) {
        const result = await piUpdate.runUpdate({ action: 'update', confirm: true,
          expectedCurrentVersion: before, expectedLatestVersion: latest,
          confirmationId: target.confirmationId, __expectedCwd: target.cwd });
        return { state: result.ok && result.installedVersion === latest ? 'updated' :
          result.code?.startsWith('busy') ? 'busy' : 'failed', piUpdated: result.ok === true };
      }
      const valid = () => !!item.source && !inflight.has(packages[id]) && cache.get(packages[id]) === item.source &&
        item.until > now() && current() && same(target, installer.inspect(scope, id));
      if (!valid() || await installer.version(scope, target) !== before || !valid()) return { state: 'stale' };
      if (busy()) return { state: 'busy' };
      const state = await withCli(() => installer.install(scope, id, target, latest), id);
      return { state };
    } catch { return { state: 'failed' }; }
    finally { running = ''; }
  }
  return { discover, apply };
}
