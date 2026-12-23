/* The live branch stays inside Pi. Expanded scopes are re-authorized for every
 * call against GUI-selected projects and the owning tool-bridge generation. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const failure = code => ({ ok: false, code, incomplete: true, more: false });
const key = cwd => process.platform === 'win32' ? path.resolve(cwd).toLowerCase() : path.resolve(cwd);

export function createAgentHistory({ sessionSearch, queryHistory, getProjects, readTrust, projectFor = cwd => cwd,
  workspaceIdentity = () => '' }) {
  function directory(cwd, locator) {
    try {
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || path.dirname(cwd) === cwd) return null;
      // Respect an explicit denial even when the project has no .pi resources.
      const saved = readTrust(cwd, { requireSaved: true });
      if ((saved?.reason === 'no-saved-decision' ? readTrust(cwd) : saved)?.trusted !== true) return null;
      const stat = fs.lstatSync(cwd, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || key(fs.realpathSync.native(cwd)) !== key(cwd)) return null;
      const workspace = workspaceIdentity(cwd, locator);
      if (workspace == null) return null;
      const parts = [key(cwd), String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
      if (workspace) parts.push(workspace);
      return digest(parts);
    } catch { return null; }
  }
  function projects() {
    const result = new Map();
    for (const item of getProjects()) {
      const id = directory(item?.path);
      if (id) result.set(id, item.path);
    }
    return result;
  }

  return async function history({ action, input, cwd, verify, signal }) {
    if (!queryHistory.validInput(action, input)) return failure('invalid_request');
    verify();
    const origin = directory(cwd), root = projectFor(cwd), home = directory(root);
    if (!origin || !home) return failure('scope_unavailable');
    const ref = queryHistory.splitRef(input.ref);
    if (action === 'search' && input.scope === 'session' && input.kind !== 'projects' || action === 'read' && ref?.source.startsWith('s.')) {
      return { ok: true, authorized: 'session' }; // The extension reads its own getEntries().
    }
    const choices = projects();
    if (!choices.has(home)) return failure('scope_unavailable');
    const limit = input.limit ?? 8;
    if (action === 'search' && input.kind === 'projects') {
      const rows = [...choices].map(([project, dir]) => ({ project, current: project === home,
        name: path.basename(dir).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 96) }))
        .filter(item => item.name.toLowerCase().includes((input.query || '').trim().toLowerCase()));
      const start = input.cursor ? rows.findIndex(item => item.project === input.cursor) + 1 : 0;
      if (input.cursor && !start) return failure('stale_reference');
      const hits = rows.slice(start, start + limit), more = start + limit < rows.length;
      return { ok: true, kind: 'projects', hits, more, incomplete: more, ...(more ? { nextCursor: hits.at(-1).project } : {}) };
    }
    const scope = action === 'search' ? input.scope : ({ p: 'project', a: 'project_all' })[ref?.source[0]];
    if (!['project', 'project_all'].includes(scope)) return failure('invalid_request');
    const project = ref ? ref.source.split('.')[1] : input.project ?? home;
    const dir = choices.get(project);
    if (!dir) return failure('scope_unavailable');
    const check = () => {
      verify(); signal?.throwIfAborted();
      const selected = getProjects().map(item => item.path);
      if (origin !== directory(cwd) || home !== directory(projectFor(cwd)) || project !== directory(dir)
        || !selected.includes(root) || !selected.includes(dir)) throw Error('stale_scope');
    };
    const permitted = (other, locator) => key(other) === key(dir) || key(projectFor(other)) === key(dir)
      ? directory(other, locator) : null;
    const inventory = await sessionSearch.historyInventory(dir, { signal, verify: check, permitted });
    check();
    if (!inventory) return failure('history_unavailable');
    const all = scope === 'project_all', prefix = (all ? 'a.' : 'p.') + project + '.';
    const sources = inventory.items.map(item => ({ item, source: prefix + digest(item.identity) }));
    // A continuation across files depends on their order. If another file
    // jumps ahead of the cursor, restart instead of silently losing hits.
    // A single source can still grow after the last examined native entry.
    const manifest = digest([input.kind || 'messages', input.query || '', inventory.skipped, inventory.incomplete,
      sources.map(({ item, source }) => [source, item.archived, sources.length > 1 ? item.version : null])]);
    const cursor = queryHistory.splitCursor(input.cursor);
    if (cursor && cursor.manifest !== manifest) return failure('stale_reference');
    const target = ref?.source || cursor?.source;
    const start = target ? sources.findIndex(row => row.source === target) : 0;
    if (start < 0) return failure('stale_reference');
    const coverage = { sessions: 0, bytes: 0, entries: 0, characters: 0, clipped: 0, skipped: inventory.skipped, truncatedSessions: 0 };
    const hits = [], { scan, entries } = queryHistory.limits;
    let nextCursor;
    for (let i = start; i < sources.length; i++) {
      check();
      const { item, source } = sources[i];
      if (hits.length >= limit || coverage.characters >= scan || coverage.entries >= entries || coverage.sessions >= 64
        || coverage.bytes + inventory.maxSessionBytes > inventory.maxTotalBytes && coverage.sessions) {
        nextCursor = source; break;
      }
      coverage.sessions++;
      let read;
      try { read = await item.read(all, Math.min(inventory.maxSessionBytes, inventory.maxTotalBytes)); }
      catch { /* Keep failures local to this candidate unless authorization changed. */ }
      check();
      if (!read || read.truncated) {
        if (ref) return failure(read ? 'session_too_large' : 'entry_unavailable');
        coverage.bytes += inventory.maxSessionBytes;
        if (read) coverage.truncatedSessions++;
        else coverage.skipped++;
        continue;
      }
      coverage.bytes += read.bytes;
      const page = ref ? input : { ...input, limit: limit - hits.length,
        cursor: i === start && cursor?.entryId ? input.cursor : undefined };
      const result = queryHistory(action, page, { source, entries: read.entries,
        scanBudget: scan - coverage.characters, entryBudget: entries - coverage.entries });
      if (!result.ok) return result;
      if (ref) return await inventory.current() ? { ...result, project, archived: item.archived } : failure('stale_reference');
      for (const field of ['entries', 'characters', 'clipped', 'skipped']) coverage[field] += result.coverage[field];
      for (const hit of result.hits) hits.push({ ...hit, archived: item.archived });
      if (result.more) { nextCursor = result.nextCursor; break; }
    }
    if (!await inventory.current()) return failure('stale_reference');
    return { ok: true, kind: input.kind || 'messages', scope, project, hits, coverage, more: Boolean(nextCursor),
      ...(nextCursor ? { nextCursor: nextCursor + '~' + manifest } : {}), incomplete: Boolean(nextCursor || coverage.skipped || coverage.truncatedSessions
        || coverage.clipped || inventory.incomplete) };
  };
}
