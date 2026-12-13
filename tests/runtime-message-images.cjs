'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const { crc32 } = require('../lib/zip.cjs');
const { test } = require('node:test');
const { TINY_PNG_BASE64 } = require('./fixtures/attachment-files.cjs');

// Valid, deterministic >512 KiB raster. Its uncompressed scanlines and CRCs
// exercise the actual native payload, not a padded/malformed small fixture.
function largePng() {
  const chunk = (name, data) => {
    const prefix = Buffer.alloc(8), suffix = Buffer.alloc(4);
    prefix.writeUInt32BE(data.length); prefix.write(name, 4);
    suffix.writeUInt32BE(crc32(Buffer.concat([Buffer.from(name), data])));
    return Buffer.concat([prefix, data, suffix]);
  };
  const size = 500, header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(size * (size * 3 + 1), 0x53);
  for (let y = 0; y < size; y++) rows[y * (size * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
const bytes = largePng();
const content = [{ type: 'text', text: 'Fixture message' }, { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }];
const digest = createHash('sha256').update(content[1].data).digest('hex');
const owner = { backendInstance: 'backend', projectId: 'p', repoId: 'r', workspaceId: 'ws', workspaceEpoch: 'epoch',
  conversationId: 'conversation-a', runtimeId: 'runtime', runtimeGeneration: 'generation', sessionId: 'native-session' };
const scope = { conversationId: owner.conversationId, sessionId: owner.sessionId, owner, branchEpoch: 3 };
const historyScope = { conversationId: owner.conversationId, sessionId: owner.sessionId };
const entry = (id, parentId, parts = content) => ({ type: 'message', id, parentId, message: { role: 'user', content: parts } });
const future = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

async function setup(t) {
  const { createRuntimeMessageImageReader } = await import('../server/runtime-message-images.js');
  const { createRuntimeRoutes } = await import('../server/runtime-routes.js');
  const { createRouter } = await import('../server/router.js');
  const { createAuth } = await import('../server/auth.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-runtime-image-'));
  const file = path.join(dir, 'native.jsonl');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const history = [entry('m-root', null, [{ type: 'text', text: 'root' }]), entry('m-abandoned', 'm-root'), entry('m-current', 'm-root')];
  const sessionHeader = { type: 'session', version: 3, id: owner.sessionId, cwd: dir };
  const save = lines => fs.writeFile(file, [sessionHeader, ...lines].map(line => JSON.stringify(line)).join('\n') + '\n');
  await save(history);
  const stat = await fs.stat(file);
  const target = { sessionId: owner.sessionId, sessionLocator: await fs.realpath(file), cwd: dir,
    sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs },
    locator: { conversationId: owner.conversationId, workspaceId: owner.workspaceId, workspaceEpoch: owner.workspaceEpoch,
      projectId: owner.projectId, nativeSessionId: owner.sessionId } };
  const state = { owner, epoch: 3, authorityCalls: 0, branch: [history[0], history[2]], classic: null };
  const registry = {
    getOwner: id => id === owner.conversationId ? state.owner : null,
    historyTarget: id => id === owner.conversationId ? target : null,
    ownsNativeSession: id => state.otherOwner && id === owner.sessionId,
    isExecutionBranchCurrent: (expected, epoch) => state.owner === expected && state.epoch === epoch,
    async executionBranch(expected, _, visit) {
      const proof = { branchEpoch: state.epoch };
      const branch = [...state.branch];
      if (state.gate) { state.entered?.resolve(); await state.gate.promise; }
      visit(branch, proof);
      return proof;
    },
  };
  const read = createRuntimeMessageImageReader({ registry, validateWorkspace: async identity => {
    state.authorityCalls++; assert.equal(identity, target.locator);
    if (state.workspaceDenied) throw Error('stale');
  }, getClassicOwner: () => state.classic });
  const app = createRouter({ auth: createAuth({ token: 'fixture-token', port: 7788, appId: 'pi-gui', protocol: 1, version: '1.0.0' }),
    runtimeSessions: createRuntimeRoutes({ registry, readMessageImage: read }) });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const request = (body, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/runtime-sessions/message-image`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pi-gui-token': 'fixture-token', ...headers }, body: JSON.stringify(body),
  });
  return { state, target, read, request, save, history };
}

test('large live PNG reads through the existing token/Origin gate without paths or caching', async t => {
  const { request } = await setup(t);
  const body = { scope, image: { index: 1, digest } };
  assert.equal((await request(body, { 'x-pi-gui-token': '' })).status, 401);
  assert.equal((await request(body, { origin: 'https://foreign.invalid' })).status, 403);
  assert.equal((await request({ ...body, path: 'foreign.jsonl' })).status, 400);
  assert.equal((await request({ ...body, image: { ...body.image, path: 'a'.repeat(4600) } })).status, 413);
  const response = await request(body);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(bytes.length > 512 * 1024);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(bytes));
});

test('same owner/session/branch and exact native message/part are enforced', async t => {
  const { read, state, target } = await setup(t);
  target.restricted = true;
  assert.equal(await read(scope, { index: 1, digest }), null);
  target.restricted = false;
  for (const wrong of [historyScope, { ...scope, conversationId: 'conversation-b' }, { ...scope, sessionId: 'other' },
    { ...scope, branchEpoch: 4 }, { ...scope, owner: { ...owner, runtimeGeneration: 'other' } }]) assert.equal(await read(wrong, { index: 1, digest }), null);
  for (const wrong of [{ index: 0, digest }, { index: 1, messageId: 'm-abandoned' },
    { index: 1, digest: '0'.repeat(64) }, { index: 1 }, { index: 100, digest }, { index: 1, messageId: '../a' }]) {
    assert.equal(await read(scope, wrong), null);
  }
  state.workspaceDenied = true;
  assert.equal(await read(scope, { index: 1, digest }), null);
  state.workspaceDenied = false;
  state.branch.push({ type: 'context_edit', targetId: 'm-current', replacement: null });
  assert.equal(await read(scope, { index: 1, digest }), null);
  state.branch = [entry('svg', null, [{ type: 'image', mimeType: 'image/png', data: Buffer.from('<svg/>').toString('base64') }])];
  assert.equal(await read(scope, { index: 0, messageId: 'svg' }), null);
});

test('dormant images use the proven persisted leaf and cannot borrow another live child', async t => {
  const { read, state, target, save, history } = await setup(t);
  const { readSessionMessages } = await import('../server/session-history.js');
  state.owner = null;
  const result = await read(historyScope, { index: 1, messageId: 'm-current' });
  assert.ok(result.bytes.equals(bytes));
  const projection = readSessionMessages(target.sessionLocator, { expected: target, nativeBranch: true });
  const block = projection.execution.timeline.find(row => row.messageId === 'm-current');
  assert.deepEqual(block.imageRefs, [{ index: 1, mimeType: 'image/png', digest }]);
  assert.equal(JSON.stringify(projection).includes(content[1].data), false);
  assert.equal(await read(historyScope, { index: 1, messageId: 'm-abandoned' }), null);
  await save([...history, { type: 'context_edit', id: 'changed', parentId: 'm-current', targetId: 'm-current',
    replacement: { content: [{ type: 'text', text: 'changed' }, { type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 }] } }]);
  assert.equal(await read(historyScope, { index: 1, messageId: 'm-current', digest }), null, 'historical reference cannot silently show replacement bytes');
  state.otherOwner = true;
  assert.equal(await read(historyScope, { index: 1, messageId: 'm-current' }), null);
  state.otherOwner = false; state.classic = owner;
  assert.equal(await read(historyScope, { index: 1, messageId: 'm-current' }), null);
  state.classic = null;
  await save([...history, { type: 'context_edit', id: 'edit', parentId: 'm-current', targetId: 'm-current', replacement: null }]);
  assert.equal(await read(historyScope, { index: 1, messageId: 'm-current' }), null);
});

test('a branch change while reading discards stale bytes and caps concurrent reads', async t => {
  const { read, state } = await setup(t);
  state.gate = future(); state.entered = future();
  const first = read(scope, { index: 1, digest });
  await state.entered.promise;
  const second = read(scope, { index: 1, digest });
  assert.deepEqual(await read(scope, { index: 1, digest }), { busy: true });
  state.epoch++;
  state.gate.resolve();
  assert.equal(await first, null);
  assert.equal(await second, null);
});

test('live image-only update and recovery retain only references outside the execution buffer', async () => {
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const { messageImageText } = await import('../public/message-image-model.js');
  const store = createRuntimeStore();
  const execution = { branchEpoch: 3, startSequence: 0 };
  store.seed({ backendInstance: owner.backendInstance, items: [{ conversationId: owner.conversationId, owner, workspace: owner,
    lifecycle: 'ready', activity: 'running', execution }] });
  const event = projectRuntimeEvent({ type: 'message_start', message: { role: 'user', content } });
  assert.equal(store.apply({ type: 'runtime_event', owner, execution, eventSequence: 1, event }), true);
  const record = store.get(owner.conversationId);
  assert.deepEqual(record.timeline[0].imageRefs, [{ index: 1, mimeType: 'image/png', digest }]);
  assert.equal(JSON.stringify(record.timeline).includes(content[1].data), false);
  const imageOnly = projectRuntimeEvent({ type: 'message_start', message: { role: 'user', content: [
    { type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 },
  ] } });
  assert.equal(store.apply({ type: 'runtime_event', owner, execution, eventSequence: 2, event: imageOnly }), true);
  assert.equal(record.timeline[1].hasImages, true);
  assert.equal(record.timeline[1].text, '');
  assert.ok(store.history(owner.conversationId, [event.message, imageOnly.message], owner, 2));
  assert.equal(record.timeline.length, 2);
  assert.equal(record.timeline[0].imageRefs[0].digest, digest);
  assert.deepEqual(messageImageText('你好\n\n【附件】以下 2 张图片已作为图像内容提供：一.png、二.webp', 2),
    { text: '你好', names: ['一.png', '二.webp'] });
  const unrelated = '正文中引用\n\n【附件】以下 2 张图片已作为图像内容提供：一.png、二.webp';
  assert.equal(messageImageText(unrelated, 1).text, unrelated);
});
