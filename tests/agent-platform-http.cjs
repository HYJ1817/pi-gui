'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixtures/agent-platform.cjs');
async function open(t) {
  const service = await fixture();
  t.after(service.close);
  return service;
}

test('real local HTTP admission binds Classic and Runtime and fails closed on a switched parent', async t => {
  const { a, b, classic, request, settings, actions, dataDir } = await open(t);
  for (const entry of [a, b, classic]) {
    const view = await request(entry, 'conversations', 'read');
    assert.deepEqual(view, { status: 200, ok: true, result: { items: [] } });
  }
  const read = options => request(a, 'conversations', 'read', {}, options);
  for (const headers of [{ host: 'not-local.test' }, { 'x-pi-gui-token': '' }, { origin: 'https://other.invalid' }])
    assert.equal((await read({ headers })).ok, false);
  assert.equal((await read({ verb: 'GET' })).status, 405);
  for (const body of [{ owner: b.owner }, { workspace: b.workspace }, { owner: { ...a.owner, runtimeGeneration: 'old' } },
    { workspace: { ...a.workspace, cwd: b.workspace.cwd } }, { cwd: a.workspace.cwd }, { env: {} }]) {
    const reply = await read({ body });
    assert.equal(reply.ok, false);
    assert.ok(!JSON.stringify(reply).includes('Project-B'));
  }
  assert.equal((await request(classic, 'conversations', 'read', {}, { headers: { 'x-pi-gui-owner': '{}' } })).code, 'stale_runtime');
  for (const [area, method] of [['integration', 'implement'], ['teams', 'constructor'], ['__proto__', 'read']])
    assert.equal((await request(a, area, method)).code, 'invalid_request');
  a.restricted = true;
  assert.equal((await read()).code, 'stale_workspace');
  a.restricted = false;
  settings.managed = true;
  assert.equal((await read()).code, 'stale_workspace');
  settings.managed = false;
  settings.closed = true;
  assert.equal((await read()).code, 'stale_workspace');
  assert.deepEqual(actions, []);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test('preview proof belongs to this physical project and the actual file at send time', async t => {
  const { a, b, request, actions, dataDir } = await open(t);
  const selection = { files: ['notice.txt'] };
  const { result } = await request(a, 'material', 'preview', { selection });
  assert.match(result.text, /Example 0/);
  const submit = (entry, extra) => request(entry, 'conversations', 'submit', {
    material: { selection, digest: result.digest }, commandId: 'command-1', prompt: 'review',
    confirm: true, model: 'example', revision: 0, ...extra,
  });
  assert.equal((await submit(a)).code, 'qualification_required');
  assert.equal((await submit(b)).code, 'material_changed');
  assert.equal((await submit(a, { material: result })).code, 'invalid_request');
  assert.equal((await submit(a, { prompt: 'password=synthetic-only' })).ok, false);
  fs.writeFileSync(path.join(a.workspace.cwd, 'notice.txt'), 'changed');
  assert.equal((await submit(a)).code, 'material_changed');
  assert.deepEqual(actions, []);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});
