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
function largePng(size = 500, label = '') {
  const chunk = (name, data) => {
    const prefix = Buffer.alloc(8), suffix = Buffer.alloc(4);
    prefix.writeUInt32BE(data.length); prefix.write(name, 4);
    suffix.writeUInt32BE(crc32(Buffer.concat([Buffer.from(name), data])));
    return Buffer.concat([prefix, data, suffix]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(size * (size * 3 + 1), 0x53);
  for (let y = 0; y < size; y++) rows[y * (size * 3 + 1)] = 0;
  const parts = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 0 }))];
  if (label) parts.push(chunk('tEXt', Buffer.from(`fixture\0${label}`)));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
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
  const state = { owner, epoch: 3, authorityCalls: 0, entries: [...history], leafId: 'm-current', classic: null };
  const save = async lines => {
    state.entries = [...lines];
    state.leafId = lines.at(-1)?.id ?? null;
    await fs.writeFile(file, [sessionHeader, ...lines].map(line => JSON.stringify(line)).join('\n') + '\n');
  };
  await save(history);
  const stat = await fs.stat(file);
  const sessionFilePath = await fs.realpath(file);
  const target = { sessionId: owner.sessionId, sessionLocator: sessionFilePath, cwd: dir,
    sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs },
    locator: { conversationId: owner.conversationId, workspaceId: owner.workspaceId, workspaceEpoch: owner.workspaceEpoch,
      projectId: owner.projectId, nativeSessionId: owner.sessionId } };
  const registry = {
    getOwner: id => id === owner.conversationId ? state.owner : null,
    historyTarget: id => id === owner.conversationId ? target : null,
    ownsNativeSession: id => state.otherOwner && id === owner.sessionId,
    isExecutionBranchCurrent: (expected, epoch) => state.owner === expected && state.epoch === epoch,
    liveBranchWitness(expected, branchEpoch) {
      if (state.owner !== expected || state.epoch !== branchEpoch) return null;
      const current = () => state.owner === expected && state.epoch === branchEpoch;
      return {
        isCurrent: current,
        async readState() {
          if (!current()) return null;
          return { sessionId: owner.sessionId, sessionFile: sessionFilePath };
        },
        async readEntriesSince(since) {
          if (!current()) return null;
          if (state.gate) { state.entered?.resolve(); await state.gate.promise; }
          if (!current()) return null;
          const idx = state.entries.findIndex(item => item.id === since);
          if (idx === -1) return null;
          return { entries: state.entries.slice(idx + 1), leafId: state.leafId };
        },
        async resolveLocator() { return sessionFilePath; },
      };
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
  const { read, state, target, save, history } = await setup(t);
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
  await save([...history, { type: 'context_edit', id: 'edit-del', parentId: 'm-current', targetId: 'm-current', replacement: null }]);
  assert.equal(await read(scope, { index: 1, digest }), null);
  await save([entry('svg', null, [{ type: 'image', mimeType: 'image/png', data: Buffer.from('<svg/>').toString('base64') }])]);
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

test('non-image parts carrying valid image bytes are rejected across all selector modes', async t => {
  const { read, state, save } = await setup(t);
  const forgedDigest = createHash('sha256').update(TINY_PNG_BASE64, 'utf8').digest('hex');
  const forgedParts = [
    { type: 'text', text: 'fake', mimeType: 'image/png', data: TINY_PNG_BASE64 },
    { type: 'file', mimeType: 'image/png', data: TINY_PNG_BASE64 },
    { mimeType: 'image/png', data: TINY_PNG_BASE64 },
  ];
  const forgedEntry = entry('m-forged', 'm-root', forgedParts);
  const editedTarget = entry('m-edit-forged', 'm-forged', [{ type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 }]);
  const forgedEdit = {
    type: 'context_edit', id: 'e-forged', parentId: 'm-edit-forged', targetId: 'm-edit-forged',
    replacement: { content: [{ type: 'text', text: 'replaced', mimeType: 'image/png', data: TINY_PNG_BASE64 }] },
  };
  const lines = [entry('m-root', null, [{ type: 'text', text: 'root' }]), forgedEntry, editedTarget, forgedEdit];
  await save(lines);

  // Live checks across messageId, digest, and messageId+digest
  for (const index of [0, 1, 2]) {
    assert.equal(await read(scope, { index, messageId: 'm-forged' }), null, `live messageId rejects non-image part[${index}]`);
    assert.equal(await read(scope, { index, digest: forgedDigest }), null, `live digest rejects non-image part[${index}]`);
    assert.equal(await read(scope, { index, messageId: 'm-forged', digest: forgedDigest }), null, `live messageId+digest rejects non-image part[${index}]`);
  }
  assert.equal(await read(scope, { index: 0, messageId: 'm-edit-forged' }), null, 'live context_edit replacement non-image rejected');
  assert.equal(await read(scope, { index: 0, messageId: 'm-edit-forged', digest: forgedDigest }), null);

  // Dormant checks across messageId, digest, and messageId+digest
  state.owner = null;
  for (const index of [0, 1, 2]) {
    assert.equal(await read(historyScope, { index, messageId: 'm-forged' }), null, `dormant messageId rejects non-image part[${index}]`);
    assert.equal(await read(historyScope, { index, digest: forgedDigest }), null, `dormant digest rejects non-image part[${index}]`);
    assert.equal(await read(historyScope, { index, messageId: 'm-forged', digest: forgedDigest }), null, `dormant messageId+digest rejects non-image part[${index}]`);
  }
  assert.equal(await read(historyScope, { index: 0, messageId: 'm-edit-forged' }), null, 'dormant context_edit replacement non-image rejected');
});

test('large >96 MiB live image history previews in parallel during an active run without full get_entries or killing Pi', async t => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createRuntimeMessageImageReader } = await import('../server/runtime-message-images.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-runtime-image-large-'));
  let registry = null;
  t.after(async () => {
    if (registry) await registry.dispose().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  const projectDir = path.join(dir, 'project');
  const dataDir = path.join(dir, 'data');
  const sessionDir = path.join(dir, 'sessions');
  const pkgDir = path.join(dir, 'node_modules/@earendil-works/pi-coding-agent');
  await Promise.all([
    fs.mkdir(projectDir, { recursive: true }),
    fs.mkdir(dataDir, { recursive: true }),
    fs.mkdir(sessionDir, { recursive: true }),
    fs.mkdir(pkgDir, { recursive: true }),
  ]);
  const sessionId = '11111111-2222-4333-8444-555555555555';
  const sessionFile = path.join(sessionDir, `2026-12-13T00-00-00-000Z_${sessionId}.jsonl`);
  const logFile = path.join(dir, 'rpc-log.jsonl');

  // Build a real >96 MiB native v3 session JSONL (17 distinct valid PNGs, ~6.15 MiB base64 each -> ~104 MiB total).
  const basePng = largePng(1250); // ~4.69 MiB raw PNG (~6.25 MiB base64)
  const headerLine = JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: projectDir }) + '\n';
  const handle = await fs.open(sessionFile, 'w');
  const samples = [];
  let prevId = null;
  try {
    await handle.write(headerLine);
    for (let i = 0; i < 17; i++) {
      // Append a tiny valid tEXt chunk before IEND to make every PNG byte-unique with minimal CPU cost.
      const label = Buffer.from(`fixture\0img-${i}`);
      const chunk = Buffer.alloc(12 + label.length);
      chunk.writeUInt32BE(label.length, 0);
      chunk.write('tEXt', 4);
      label.copy(chunk, 8);
      chunk.writeUInt32BE(crc32(Buffer.concat([Buffer.from('tEXt'), label])), 8 + label.length);
      const pngBytes = Buffer.concat([basePng.subarray(0, basePng.length - 12), chunk, basePng.subarray(basePng.length - 12)]);
      const b64 = pngBytes.toString('base64');
      const id = `m-img-${i}`;
      const row = {
        type: 'message', id, parentId: prevId,
        message: { role: 'user', content: [{ type: 'text', text: `img ${i}` }, { type: 'image', mimeType: 'image/png', data: b64 }] },
      };
      await handle.write(JSON.stringify(row) + '\n');
      if (i === 0 || i === 8 || i === 15 || i === 16) {
        samples.push({ id, pngBytes, digest: createHash('sha256').update(b64, 'utf8').digest('hex') });
      }
      prevId = id;
    }
  } finally { await handle.close(); }
  const fileStat = await fs.stat(sessionFile);
  assert.ok(fileStat.size > 96 * 1024 * 1024, `fixture session exceeds 96 MiB (${fileStat.size})`);

  await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.10.0', bin: { pi: 'cli.cjs' } }));
  const cli = path.join(pkgDir, 'cli.cjs');
  await fs.writeFile(cli, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const sessionFile = process.env.TEST_SESSION_FILE;
const logFile = process.env.TEST_RPC_LOG;
const sessionId = process.env.TEST_SESSION_ID;
const lines = fs.readFileSync(sessionFile, 'utf8').trim().split('\n');
const entries = lines.slice(1).map(l => JSON.parse(l));
let leafId = entries.length ? entries[entries.length - 1].id : null;
let isStreaming = false;
const send = v => process.stdout.write(JSON.stringify(v) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', raw => {
  const cmd = JSON.parse(raw);
  fs.appendFileSync(logFile, JSON.stringify({ type: cmd.type, since: cmd.since ?? null }) + '\n');
  if (cmd.type === 'get_state') {
    send({ type: 'response', id: cmd.id, command: 'get_state', success: true,
      data: { sessionId, sessionFile, isStreaming, isCompacting: false, pendingMessageCount: 0 } });
    return;
  }
  if (cmd.type === 'get_entries') {
    let out = entries;
    if (cmd.since !== undefined) {
      const idx = entries.findIndex(e => e.id === cmd.since);
      if (idx === -1) {
        send({ type: 'response', id: cmd.id, command: 'get_entries', success: false, error: 'Entry not found: ' + cmd.since });
        return;
      }
      out = entries.slice(idx + 1);
    }
    send({ type: 'response', id: cmd.id, command: 'get_entries', success: true, data: { entries: out, leafId } });
    return;
  }
  if (cmd.type === 'prompt') {
    isStreaming = true;
    const userEntry = { type: 'message', id: 'm-live-run', parentId: leafId, message: { role: 'user', content: [{ type: 'text', text: String(cmd.message || '') }] } };
    entries.push(userEntry);
    leafId = userEntry.id;
    fs.appendFileSync(sessionFile, JSON.stringify(userEntry) + '\n');
    send({ type: 'response', id: cmd.id, command: 'prompt', success: true, data: { disposition: 'started' } });
    send({ type: 'agent_start' });
    return;
  }
  if (cmd.type === 'steer' && cmd.message === 'BRANCH_BACK') {
    // Simulate in-memory Pi SessionManager.branch() moving leafId back to m-img-8 without touching disk.
    leafId = 'm-img-8';
    send({ type: 'response', id: cmd.id, command: 'steer', success: true, data: {} });
    return;
  }
  if (cmd.type === 'steer' && cmd.message === 'FINISH_RUN') {
    const reply = { type: 'message', id: 'm-live-done', parentId: leafId, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'stop' } };
    entries.push(reply);
    leafId = reply.id;
    fs.appendFileSync(sessionFile, JSON.stringify(reply) + '\n');
    isStreaming = false;
    send({ type: 'response', id: cmd.id, command: 'steer', success: true, data: {} });
    send({ type: 'agent_settled', aborted: false });
    return;
  }
  if (cmd.type === 'abort') {
    isStreaming = false;
    send({ type: 'response', id: cmd.id, command: 'abort', success: true, data: {} });
    send({ type: 'agent_settled', aborted: true });
    return;
  }
  send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data: {} });
});
`);

  const workspace = { projectId: 'p-large', repoId: 'r-large', workspaceId: 'ws-large', workspaceEpoch: 'e-1', cwd: projectDir, root: projectDir };
  const realSessionFile = await fs.realpath(sessionFile);
  const events = [];
  registry = createRuntimeRegistry({
    dataDir,
    resolveWorkspace: async () => ({ ...workspace }),
    validateWorkspace: async () => {},
    publish: frame => events.push(frame),
    factory: (context, emit) => createSessionRuntime({
      piBin: cli,
      env: { ...process.env, PI_NO_CONTINUE: '1', TEST_SESSION_FILE: realSessionFile, TEST_RPC_LOG: logFile, TEST_SESSION_ID: sessionId },
      dataDir,
      sessionDir,
      browser: null,
      context,
      emit,
    }),
  });

  const started = await registry.start({ id: workspace.workspaceId });
  const conversationId = started.item.conversationId;
  const until = async (fn, ms = 15000) => {
    const end = Date.now() + ms;
    while (!fn()) { if (Date.now() > end) throw Error('timeout'); await new Promise(r => setTimeout(r, 25)); }
  };
  await until(() => {
    const item = registry.snapshot().items.find(i => i.conversationId === conversationId);
    return item?.lifecycle === 'ready' && item?.owner?.sessionId === sessionId;
  });
  const liveItem = () => registry.snapshot().items.find(i => i.conversationId === conversationId);
  const liveOwner = liveItem().owner;
  const pidBefore = registry.getAdapter(liveOwner).getState().pid;

  const read = createRuntimeMessageImageReader({
    registry,
    validateWorkspace: async () => {},
    getClassicOwner: () => null,
  });

  // Start an active running task on the live session before previewing images.
  await registry.command(liveOwner, { type: 'prompt', message: 'long running task' });
  await until(() => liveItem().activity === 'running');
  const readRpcLog = async () => (await fs.readFile(logFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const rpcOffsetBeforePreview = (await readRpcLog()).length;

  const liveScope = { conversationId, sessionId, owner: liveOwner, branchEpoch: liveItem().execution.branchEpoch };
  // Parallel multi-image preview (first two run concurrently, third hits busy cap cleanly).
  const [r0, r1, r2] = await Promise.all([
    read(liveScope, { index: 1, messageId: samples[0].id, digest: samples[0].digest }),
    read(liveScope, { index: 1, messageId: samples[2].id, digest: samples[2].digest }),
    read(liveScope, { index: 1, messageId: samples[3].id, digest: samples[3].digest }),
  ]);
  assert.ok(r0?.bytes?.equals(samples[0].pngBytes), 'first large image decoded accurately');
  assert.ok(r1?.bytes?.equals(samples[2].pngBytes), 'second parallel large image decoded accurately');
  assert.deepEqual(r2, { busy: true }, 'concurrency cap still enforced');
  const r3 = await read(liveScope, { index: 1, messageId: samples[3].id, digest: samples[3].digest });
  assert.ok(r3?.bytes?.equals(samples[3].pngBytes), 'third large image decoded accurately after cap clears');

  // Verify Pi process was NEVER killed and NO unbounded get_entries (without since) was sent during previews.
  const adapterState = registry.getAdapter(liveOwner).getState();
  assert.equal(adapterState.state, 'ready', 'Pi stays ready after >96 MiB image previews');
  assert.equal(adapterState.piRunning, true, 'Pi process stays alive');
  assert.equal(adapterState.pid, pidBefore, 'Pi process was not restarted/killed');
  const previewRpcCalls = (await readRpcLog()).slice(rpcOffsetBeforePreview);
  assert.equal(previewRpcCalls.some(c => c.type === 'get_entries' && !c.since), false, 'image previews never send full get_entries without since');

  // In-memory branch change moves leafId back to m-img-8 without modifying disk: m-img-16 must now be rejected, m-img-0 stays allowed.
  await registry.command(liveOwner, { type: 'steer', message: 'BRANCH_BACK' });
  assert.equal(await read(liveScope, { index: 1, messageId: samples[3].id, digest: samples[3].digest }), null, 'abandoned branch image rejected after in-memory branch()');
  const stillOnBranch = await read(liveScope, { index: 1, messageId: samples[0].id, digest: samples[0].digest });
  assert.ok(stillOnBranch?.bytes?.equals(samples[0].pngBytes), 'ancestor image on active branch remains readable');

  // Running session can still complete normally after previews.
  await registry.command(liveOwner, { type: 'steer', message: 'FINISH_RUN' });
  await until(() => liveItem().activity === 'idle');
  assert.equal(registry.getAdapter(liveOwner).getState().pid, pidBefore);
});

test('live image read allows benign forward-append, rejects mid-read branch/edit drift, and degrades safely on unflushed or unknown cursor', async t => {
  const { read, state, target, history } = await setup(t);
  // 1. Brand-new session before refreshSession binds sessionLocator/sessionIdentity: resolves via witness.resolveLocator.
  const savedLocator = target.sessionLocator;
  const savedIdentity = target.sessionIdentity;
  target.sessionLocator = null;
  target.sessionIdentity = null;
  const firstTurnResult = await read(scope, { index: 1, digest });
  assert.ok(firstTurnResult?.bytes?.equals(bytes), 'brand-new live session reads freshly flushed image before sessionLocator binds');

  // 1b. Concurrent refreshSession binding to the exact same file during first-turn read must succeed;
  // binding to a different file identity must fail closed.
  const { createRuntimeMessageImageReader: makeBindReader } = await import('../server/runtime-message-images.js');
  const runConcurrentBind = async (bindIdentity) => {
    target.sessionLocator = null;
    target.sessionIdentity = null;
    const reader = makeBindReader({
      registry: {
        getOwner: id => id === owner.conversationId ? owner : null,
        historyTarget: id => id === owner.conversationId ? target : null,
        ownsNativeSession: () => false,
        isExecutionBranchCurrent: (expected, epoch) => expected === owner && epoch === 3,
        liveBranchWitness: (expected, epoch) => expected === owner && epoch === 3 ? {
          isCurrent: () => true,
          readState: async () => ({ sessionId: owner.sessionId, sessionFile: savedLocator }),
          readEntriesSince: async () => ({ entries: [], leafId: 'm-current' }),
          resolveLocator: async () => savedLocator,
        } : null,
      },
      validateWorkspace: async () => {
        // Simulate refreshSession completing concurrently during initial validateWorkspace.
        target.sessionLocator = savedLocator;
        target.sessionIdentity = bindIdentity;
      },
      getClassicOwner: () => null,
    });
    return reader(scope, { index: 1, digest });
  };
  const boundSame = await runConcurrentBind(savedIdentity);
  assert.ok(boundSame?.bytes?.equals(bytes), 'concurrent first-turn binding to same file succeeds');
  const boundMismatch = await runConcurrentBind({ ...savedIdentity, ino: savedIdentity.ino === 1 ? 2 : 1 });
  assert.equal(boundMismatch === null, true, 'concurrent first-turn binding to different inode fails closed');
  target.sessionLocator = savedLocator;
  target.sessionIdentity = savedIdentity;

  // 2. Benign forward-append between delta1 and delta2 succeeds.
  let calls = 0;
  const origWitness = state.owner;
  assert.ok(origWitness);
  const { createRuntimeMessageImageReader } = await import('../server/runtime-message-images.js');
  const makeReader = onSince => createRuntimeMessageImageReader({
    registry: {
      getOwner: id => id === owner.conversationId ? owner : null,
      historyTarget: id => id === owner.conversationId ? target : null,
      ownsNativeSession: () => false,
      isExecutionBranchCurrent: (expected, epoch) => expected === owner && epoch === 3,
      liveBranchWitness: (expected, epoch) => expected === owner && epoch === 3 ? {
        isCurrent: () => true,
        readState: async () => ({ sessionId: owner.sessionId, sessionFile: target.sessionLocator }),
        readEntriesSince: async since => onSince(since, ++calls),
        resolveLocator: async () => target.sessionLocator,
      } : null,
    },
    validateWorkspace: async () => {},
    getClassicOwner: () => null,
  });

  const benignReader = makeReader((since, count) => count === 1
    ? { entries: [], leafId: 'm-current' }
    : { entries: [{ type: 'message', id: 'm-assistant-next', parentId: 'm-current', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }], leafId: 'm-assistant-next' });
  const benign = await benignReader(scope, { index: 1, messageId: 'm-current', digest });
  assert.ok(benign?.bytes?.equals(bytes), 'forward-append on same branch succeeds');

  // 3. Mid-read branch jump between delta1 and delta2 fails closed.
  calls = 0;
  const branchedReader = makeReader((since, count) => count === 1
    ? { entries: [], leafId: 'm-current' }
    : { entries: [], leafId: 'm-root' });
  assert.equal(await branchedReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'mid-read branch jump fails closed');

  // 4. Mid-read context_edit targeting matched message fails closed.
  calls = 0;
  const editedReader = makeReader((since, count) => count === 1
    ? { entries: [], leafId: 'm-current' }
    : { entries: [{ type: 'context_edit', id: 'e-del-mid', parentId: 'm-current', targetId: 'm-current', replacement: null }], leafId: 'e-del-mid' });
  assert.equal(await editedReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'mid-read context_edit fails closed');

  // 5. Unknown cursor / ignored since (colliding entry id) degrades cleanly to null.
  calls = 0;
  const unknownCursorReader = makeReader(() => null);
  assert.equal(await unknownCursorReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'unknown cursor degrades cleanly');
  calls = 0;
  const ignoredSinceReader = makeReader(() => ({ entries: history, leafId: 'm-current' }));
  assert.equal(await ignoredSinceReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'ignored since returning overlapping ids fails closed');
});
