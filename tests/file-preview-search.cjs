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
  const request = async route => {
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
        onRead?.(req, res);
        return entry;
      };
      dir.close = async () => { await close(); closed++; onClose?.(); };
      return dir;
    };
    try {
      await files.handle(req, res, new URL(route, 'http://files.local'));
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
