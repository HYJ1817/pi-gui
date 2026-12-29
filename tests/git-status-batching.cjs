'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PassThrough } = require('node:stream');

test('Git status batches only simultaneous authorized reads and never shares session markers', async () => {
  const { createGitRoutes } = await import('../server/git-routes.js');
  let admissions = 0, reads = 0, locked = 0;
  const routes = createGitRoutes({
    runtime: { getCurrentCwd: () => 'classic' },
    async withScopedWorkspace(req, action) {
      admissions++;
      if (!req.target) return action(null);
      const { id, epoch, cwd } = req.target;
      if (id === 'denied') throw Error('unavailable');
      locked++;
      try {
        return await action(cwd, status => {
          if (id === 'A') status.files[0].sessionEdited = true;
        }, { id: 'workspace', epoch });
      } finally { locked--; }
    },
    async readStatus(cwd) {
      reads++;
      if (cwd !== 'classic') assert.ok(locked);
      return { ok: true, isRepo: true, files: [{ path: 'file' }] };
    },
  });
  async function request(id, epoch = 'first', cwd = 'fixture', write = false) {
    const req = new PassThrough();
    req.target = id && { id, epoch, cwd };
    req.method = write ? 'POST' : 'GET';
    if (write) req.end('bad json');
    const res = { writeHead(code) { this.code = code; }, end(body) { this.body = JSON.parse(body); } };
    await routes.handle(req, res, new URL('http://localhost/api/git/' + (write ? 'restore' : 'status')));
    return res;
  }
  const [a, b, denied] = await Promise.all([request('A'), request('B'), request('denied')]);
  assert.equal(reads, 1);
  assert.equal(admissions, 3);
  assert.equal(locked, 0);
  assert.equal(denied.code, 409);
  assert.equal(a.body.files[0].sessionEdited, true);
  assert.equal(b.body.files[0].sessionEdited, undefined);
  await Promise.all([request('A'), request('B', 'other'), request('C', 'first', 'other'), request(null), request(null)]);
  assert.equal(reads, 6);
  const [,invalid] = await Promise.all([request('A'), request('A', 'first', 'fixture', true), request('B')]);
  assert.equal(invalid.code, 400);
  assert.equal(reads, 8);
  await request('B');
  assert.equal(reads, 9);
  assert.equal(locked, 0);
});
