'use strict';
// In-process checks shared by the Files backend suite. Count authority lookups,
// not wall time: production lookups may run Git or wait for the worktree lock.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function checkSearch({ createFiles, world, check, eq, ok }) {
  const root = path.join(world, 'project');
  const owner = '11111111-2222-4333-8444-555555555555';
  const scope = { root, scopeId: 'project-fixture', generation: 'epoch-a', conversationId: owner };
  for (let i = 0; i < 100; i++) {
    const dir = path.join(root, i < 50 ? 'src' : 'docs', 'area-' + i);
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['index.js', 'example.md', 'spec.test.js', i === 99 ? 'Needle.ts' : 'notes.txt']) {
      fs.writeFileSync(path.join(dir, name), 'fixture');
    }
  }

  let resolves = 0, opened = 0, reads = 0, closed = 0;
  let current = scope, onRead, onClose, onResolve;
  const protectedRoot = path.join(world, 'private', 'uploads');
  const files = createFiles({ protectedRoots: [protectedRoot], scopeForRequest: async req => {
    resolves++;
    onResolve?.();
    return req.headers['x-pi-gui-conversation'] === owner ? current : null;
  } });
  const request = async (route, handler = files) => {
    const req = { method: 'GET', url: route, headers: { 'x-pi-gui-conversation': owner } };
    const result = {};
    const res = { setHeader() {}, writeHead(status) { result.status = status; }, end(text) { result.body = JSON.parse(text); } };
    const open = fs.promises.opendir;
    resolves = opened = reads = closed = 0;
    fs.promises.opendir = async (...args) => {
      const dir = await open(...args);
      opened++;
      const read = dir.read.bind(dir), close = dir.close.bind(dir);
      dir.read = async () => {
        const entry = await read();
        reads++;
        onRead?.(req, res, args[0], entry);
        return entry;
      };
      dir.close = async () => { await close(); closed++; onClose?.(); };
      return dir;
    };
    try {
      await handler.handle(req, res, new URL(route, 'http://files.local'));
      eq(closed, opened, 'release every directory even when access is lost');
      return result;
    } finally {
      fs.promises.opendir = open;
      current = scope;
      onRead = onClose = onResolve = null;
    }
  };
  const listed = await request('/api/files?links=metadata');
  const { id, generation } = listed.body.workspace;
  const search = () => request('/api/files/search?' + new URLSearchParams({
    q: 'needle', links: 'metadata', workspace: id, generation, hidden: '0',
  }));
  const small = path.join(root, 'docs', 'area-99');
  const searchSmall = () => {
    current = { ...scope, root: small };
    return request('/api/files/search?' + new URLSearchParams({ q: 'needle', root: small }));
  };
  await check('Files and @ search 400 files in 102 subdirectories with bounded scope resolution', async () => {
    const { status, body } = await search();
    eq(status, 200); eq(opened, 103); eq(body.visited, 502);
    eq(body.matches, [{ name: 'Needle.ts', path: 'docs/area-99/Needle.ts', type: 'file', bytes: 7 }]);
    eq(body.workspace, listed.body.workspace); eq(body.truncated, false); eq(body.moreMatches, false);
    ok(resolves >= 3 && resolves <= 8, 'expected initial, bounded in-walk and final checks, got ' + resolves);
  });
  await check('ordinary filename search stays in the registered subdirectory and rechecks identity at publication', async () => {
    const { createFileSearchScope } = await import('../server/file-search-scope.js');
    const { createOrdinarySessions } = await import('../server/ordinary-sessions.js');
    let registered = true, identity, fullResolutions = 0;
    const getProjects = () => registered ? [{ path: small }] : [];
    const ordinary = createOrdinarySessions({ getProjects, resolveRoot: () => root });
    const workspace = await ordinary.workspaceFor(small);
    identity = { id: workspace.workspaceId, epoch: workspace.workspaceEpoch };
    const fallback = req => {
      fullResolutions++;
      return { root: small, scopeId: workspace.workspaceId, generation: workspace.workspaceEpoch,
        conversationId: req.headers['x-pi-gui-conversation'] };
    };
    const scopeForSearch = createFileSearchScope({ getProjects, fallback, getRegistry: () => ({
      workspaceIdentityOf: id => id === owner ? identity : null,
    }) });
    const handler = createFiles({ scopeForRequest: fallback, scopeForSearch });
    const { body } = await request('/api/files?links=metadata', handler);
    const route = '/api/files/search?' + new URLSearchParams({ q: 'index', workspace: body.workspace.id,
      generation: body.workspace.generation });
    const hit = await request(route, handler);
    eq(hit.status, 200); eq(hit.body.matches.map(m => m.path), ['index.js']);
    eq(hit.body.workspace, body.workspace); eq(fullResolutions, 1);
    onClose = () => { registered = false; };
    const removed = await request(route, handler);
    eq(removed.status, 409); eq(removed.body.code, 'workspace_changed'); eq(removed.body.matches, undefined);
    registered = true;
    onClose = () => { identity = { ...identity, epoch: 'replaced' }; };
    const replaced = await request(route, handler);
    eq(replaced.status, 409); eq(replaced.body.code, 'stale_workspace'); eq(replaced.body.matches, undefined);
    identity = null;
    const lost = await request(route, handler);
    eq(lost.status, 409); eq(lost.body.code, 'unknown_conversation'); eq(opened, 0);
    eq(fullResolutions, 1);
  });
  await check('Classic and worktree searches retain their original authority including lock failures', async () => {
    const { createFileSearchScope } = await import('../server/file-search-scope.js');
    const requested = [];
    const resolve = createFileSearchScope({
      getProjects: () => { throw Error('ordinary lookup not expected'); },
      getRegistry: () => ({ workspaceIdentityOf: () => ({ id: 'worktree', epoch: 'one' }) }),
      fallback(req) { requested.push(req); if (req.headers['x-pi-gui-conversation']) throw Error('lock lost'); return scope; },
    });
    const classic = { headers: {} }, worktree = { headers: { 'x-pi-gui-conversation': owner } };
    eq(await resolve(classic), scope);
    await require('node:assert/strict').rejects(resolve(worktree), /lock lost/);
    eq(requested, [classic, worktree]);
  });
  await check('canonicalization scales with directories and matches, not each rejected filename', async () => {
    const native = fs.realpathSync.native;
    let calls = 0;
    fs.realpathSync.native = (...args) => { calls++; return native(...args); };
    try {
      const { status, body } = await search();
      eq(status, 200); eq(body.matches.length, 1); eq(body.visited, 502);
      ok(calls <= 5 * opened + 2 * resolves + 4, 'excessive realpath calls: ' + calls);
    } finally { fs.realpathSync.native = native; }
  });
  await check('search uses its own fresh scope for admission, batches and publication only', async () => {
    let ordinary = 0, lookups = 0;
    const handler = createFiles({
      scopeForRequest: () => { ordinary++; return scope; },
      scopeForSearch: req => {
        eq(req.headers['x-pi-gui-conversation'], owner);
        lookups++;
        return current;
      },
    });
    const list = await request('/api/files?links=metadata', handler);
    eq(list.body.workspace, listed.body.workspace); eq(ordinary, 1); eq(lookups, 0);
    const route = '/api/files/search?' + new URLSearchParams({ q: 'needle', workspace: id, generation });
    const result = await request(route, handler);
    eq(result.status, 200); eq(result.body.matches.length, 1); eq(ordinary, 1); ok(lookups >= 5 && lookups <= 8);
    onRead = () => { if (reads === 1) current = null; };
    const revoked = await request(route, handler);
    eq(revoked.status, 409); eq(revoked.body.matches, undefined); ok(reads <= 160);
    onClose = () => { if (closed === 103) current = { ...scope, generation: 'changed' }; };
    const stale = await request(route, handler);
    eq(stale.status, 409); eq(stale.body.code, 'workspace_changed'); eq(stale.body.matches, undefined);
  });
  await check('repeat queries observe create, rename, size changes and removal without a cached listing', async () => {
    const extra = path.join(small, 'needle-copy.txt'), renamed = path.join(small, 'needle-new.txt');
    fs.writeFileSync(extra, 'a');
    eq((await searchSmall()).body.matches.length, 2);
    fs.renameSync(extra, renamed); fs.appendFileSync(renamed, 'bc');
    const matches = (await searchSmall()).body.matches;
    eq(matches.length, 2); eq(matches.find(m => m.name === 'needle-new.txt')?.bytes, 3);
    fs.unlinkSync(renamed);
    eq((await searchSmall()).body.matches.map(m => m.name), ['Needle.ts']);
  });
  await check('a matched file removed during final scope resolution is not published as current', async () => {
    const extra = path.join(small, 'needle-removed.txt');
    fs.writeFileSync(extra, 'fixture');
    onResolve = () => { if (closed) fs.unlinkSync(extra); };
    const { status, body } = await searchSmall();
    eq(status, 200); eq(body.matches.map(m => m.name), ['Needle.ts']); eq(body.truncated, true);
  });
  await check('a junction replacing an ancestor during read is rejected even when the open directory is unchanged', async () => {
    const project = path.join(world, 'replace-parent'), parent = path.join(project, 'parent');
    const child = path.join(parent, 'child'), moved = path.join(world, 'moved');
    fs.mkdirSync(child, { recursive: true }); fs.writeFileSync(path.join(child, 'needle.txt'), 'fixture');
    current = { ...scope, root: project };
    let swapped = false;
    onRead = (req, res, dir, entry) => {
      if (!swapped && dir === child && entry) {
        // Windows permits moving the open child but locks its parent until then.
        const parked = path.join(world, 'parked');
        fs.renameSync(child, parked); fs.renameSync(parent, moved);
        fs.renameSync(parked, path.join(moved, 'child'));
        fs.symlinkSync(moved, parent, 'junction'); swapped = true;
      }
    };
    const { status, body } = await request('/api/files/search?' + new URLSearchParams({ q: 'needle', root: project }));
    ok(swapped); eq(status, 403); eq(body.code, 'unsafe_path'); eq(body.matches, undefined);
  });
  await check('an unreadable entry is reported as an incomplete search, even with no visible matches', async () => {
    for (const blocked of [small, path.join(small, 'Needle.ts')]) {
      const lstat = fs.lstatSync;
      let failed = false;
      fs.lstatSync = (name, ...args) => {
        if (name !== blocked) return lstat(name, ...args);
        failed = true;
        throw Object.assign(Error('unreadable fixture entry'), { code: 'EACCES' });
      };
      try {
        const { status, body } = await search();
        ok(failed); eq(status, 200); eq(body.matches, []); eq(body.truncated, true); eq(body.moreMatches, false);
      } finally { fs.lstatSync = lstat; }
    }
  });
  await check('revocation during traversal stops the walk and never returns partial matches', async () => {
    onRead = () => { if (reads === 3) current = null; };
    const { status, body } = await search();
    eq(status, 409); eq(body.code, 'unknown_conversation'); eq(body.matches, undefined);
    ok(opened > 0 && opened < 103);
  });
  await check('an empty directory fan-out still checks scope before the next batch', async () => {
    const empty = path.join(world, 'empty');
    for (let i = 0; i < 40; i++) fs.mkdirSync(path.join(empty, String(i)), { recursive: true });
    current = { ...scope, root: empty };
    onClose = () => { if (closed === 1) current = { ...current, generation: 'epoch-b' }; };
    const { status, body } = await request('/api/files/search?' + new URLSearchParams({ q: 'needle', root: empty }));
    eq(status, 409); eq(body.code, 'workspace_changed'); eq(body.matches, undefined);
    ok(opened > 0 && opened <= 32);
  });
  await check('scope failure inside one wide directory cannot be downgraded to a truncated success', async () => {
    const wide = path.join(world, 'wide');
    fs.mkdirSync(wide);
    for (let i = 0; i < 160; i++) fs.writeFileSync(path.join(wide, 'file-' + i), '');
    current = { ...scope, root: wide };
    onResolve = () => {
      if (opened && !closed) throw Object.assign(Error(), { code: 'stale_workspace' });
    };
    const { status, body } = await request('/api/files/search?' + new URLSearchParams({ q: 'file-1', root: wide }));
    eq(status, 409); eq(body.code, 'stale_workspace'); eq(body.matches, undefined);
    ok(reads > 0 && reads <= 128, 'must revalidate before reading beyond the entry budget');
  });
  await check('final lookup rejects an owner, scope, generation or project change after the last close', async () => {
    for (const change of [{ conversationId: 'other' }, { scopeId: 'other' }, { generation: 'epoch-b' }, { root: world }]) {
      onClose = () => { current = { ...current, ...change }; };
      const { status, body } = await searchSmall();
      eq(status, 409); eq(body.code, 'workspace_changed'); eq(body.matches, undefined);
    }
  });
  await check('disconnect stops even inside a directory, including while resolving the last scope', async () => {
    onRead = req => { req.aborted = true; };
    const aborted = await searchSmall();
    eq(reads, 1); eq(aborted, {});
    onRead = (req, res) => { res.destroyed = true; };
    eq(await searchSmall(), {}); eq(reads, 1);
    let active;
    onRead = req => { active = req; };
    onResolve = () => { if (closed) active.aborted = true; };
    eq(await searchSmall(), {});
  });
  await check('a queued directory replaced by a junction cannot expose protected upload names', async () => {
    const project = path.dirname(protectedRoot), queued = path.join(project, 'queued');
    fs.mkdirSync(protectedRoot, { recursive: true });
    fs.mkdirSync(queued);
    fs.writeFileSync(path.join(protectedRoot, 'needle.txt'), 'fixture');
    const route = '/api/files/search?' + new URLSearchParams({ q: 'needle', root: project, links: 'metadata' });
    current = { ...scope, root: project };
    const initial = await request(route);
    eq(initial.status, 200); eq(initial.body.matches, []); eq(opened, 2);
    current = { ...scope, root: project };
    onClose = () => {
      if (closed !== 1) return;
      fs.renameSync(queued, queued + '-old');
      fs.symlinkSync(protectedRoot, queued, 'junction');
    };
    const { status, body } = await request(route);
    eq(status, 403); eq(body.code, 'unsafe_path'); eq(body.matches, undefined); eq(opened, 1);
  });
  await check('same-path root replacement is detected before opening any queued directory', async () => {
    onClose = () => {
      if (closed !== 1) return;
      fs.renameSync(root, root + '-old');
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.mkdirSync(path.join(root, 'docs'));
    };
    const { status, body } = await search();
    eq(status, 409); eq(body.code, 'workspace_changed'); eq(body.matches, undefined); eq(opened, 1);
  });
};

// Run just this in-process subset without an HTTP listener or any real project.
if (require.main === module) {
  const assert = require('node:assert/strict');
  const { testTemp } = require('./fixtures/test-temp.cjs');
  require('node:test')('workspace filename search', async t => {
    const { createFiles } = await import('../server/files.js');
    await module.exports({ createFiles, world: testTemp('pi-preview-search-'),
      check: (name, run) => t.test(name, run), eq: assert.deepEqual, ok: assert.ok });
  });
}
