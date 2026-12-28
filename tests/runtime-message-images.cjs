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
        async probeEntriesSince() { return current(); },
        async readInitialEntries() {
          if (!current()) return null;
          if (state.gate) { state.entered?.resolve(); await state.gate.promise; }
          if (!current()) return null;
          return { entries: [...state.entries], leafId: state.leafId };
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
  await save([...history, entry('svg', 'm-current', [{ type: 'image', mimeType: 'image/png', data: Buffer.from('<svg/>').toString('base64') }])]);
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
const noSession = process.argv.includes('--no-session');
const sessionFile = process.env.TEST_SESSION_FILE;
const logFile = process.env.TEST_RPC_LOG;
const sessionId = process.env.TEST_SESSION_ID;
const entries = noSession ? [] : fs.readFileSync(sessionFile, 'utf8').trim().split('\n').slice(1).map(l => JSON.parse(l));
let leafId = entries.length ? entries[entries.length - 1].id : null;
let isStreaming = false;
const send = v => process.stdout.write(JSON.stringify(v) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', raw => {
  const cmd = JSON.parse(raw);
  if (!noSession) fs.appendFileSync(logFile, JSON.stringify({ type: cmd.type, since: cmd.since ?? null }) + '\n');
  if (cmd.type === 'get_state') {
    send({ type: 'response', id: cmd.id, command: 'get_state', success: true,
      data: { sessionId, sessionFile: noSession ? undefined : sessionFile, isStreaming, isCompacting: false, pendingMessageCount: 0 } });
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
      env: { ...process.env, PI_NO_CONTINUE: '1', PI_CODING_AGENT_DIR: path.join(dir, 'agent'),
        TEST_SESSION_FILE: realSessionFile, TEST_RPC_LOG: logFile, TEST_SESSION_ID: sessionId },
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
  // Close and resume via production resumeFile path so startup frozen baseline is bound.
  await registry.close(registry.snapshot().items.find(i => i.conversationId === conversationId).owner);
  await registry.resume(conversationId);
  await until(() => {
    const item = registry.snapshot().items.find(i => i.conversationId === conversationId);
    return item?.lifecycle === 'ready' && item?.owner?.sessionId === sessionId;
  });
  const liveItem = () => registry.snapshot().items.find(i => i.conversationId === conversationId);
  const liveOwner = liveItem().owner;
  const pidBefore = registry.getAdapter(liveOwner).getState().pid;
  const readRpcLog = async () => (await fs.readFile(logFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const beforeHistory = (await readRpcLog()).length;
  assert.deepEqual(await registry.branchHistory(liveOwner), { ok: false, code: 'history_unavailable' });
  assert.ok(!(await readRpcLog()).slice(beforeHistory).some(c => c.type === 'get_entries'),
    'an explicit branch read must decline oversize history before requesting a full tree');

  const read = createRuntimeMessageImageReader({
    registry,
    validateWorkspace: async () => {},
    getClassicOwner: () => null,
  });

  // Start an active running task on the live session before previewing images.
  await registry.command(liveOwner, { type: 'prompt', message: 'long running task' });
  await until(() => liveItem().activity === 'running');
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
          probeEntriesSince: async () => true,
          readInitialEntries: async () => ({ entries: [...history], leafId: 'm-current' }),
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
        probeEntriesSince: async () => true,
        readInitialEntries: async () => ({ entries: [...history], leafId: 'm-current' }),
        readEntriesSince: async since => onSince(since, ++calls),
        resolveLocator: async () => target.sessionLocator,
      } : null,
    },
    validateWorkspace: async () => {},
    getClassicOwner: () => null,
  });

  const benignReader = makeReader(() => ({
    entries: [{ type: 'message', id: 'm-assistant-next', parentId: 'm-current', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }],
    leafId: 'm-assistant-next',
  }));
  const benign = await benignReader(scope, { index: 1, messageId: 'm-current', digest });
  assert.ok(benign?.bytes?.equals(bytes), 'forward-append on same branch succeeds');

  // 3. Mid-read branch jump between delta1 and delta2 fails closed.
  calls = 0;
  const branchedReader = makeReader(() => ({ entries: [], leafId: 'm-root' }));
  assert.equal(await branchedReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'mid-read branch jump fails closed');

  // 4. Mid-read context_edit targeting matched message fails closed.
  calls = 0;
  const editedReader = makeReader(() => ({
    entries: [{ type: 'context_edit', id: 'e-del-mid', parentId: 'm-current', targetId: 'm-current', replacement: null }],
    leafId: 'e-del-mid',
  }));
  assert.equal(await editedReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'mid-read context_edit fails closed');

  // 5. Unknown cursor / ignored since (colliding entry id) degrades cleanly to null.
  calls = 0;
  const unknownCursorReader = makeReader(() => null);
  assert.equal(await unknownCursorReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'unknown cursor degrades cleanly');
  calls = 0;
  const ignoredSinceReader = makeReader(() => ({ entries: history, leafId: 'm-current' }));
  assert.equal(await ignoredSinceReader(scope, { index: 1, messageId: 'm-current', digest }), null, 'ignored since returning overlapping ids fails closed');
});

test('dormant image read rejects branch mutation occurring during async validateWorkspace', async t => {
  const { createRuntimeMessageImageReader } = await import('../server/runtime-message-images.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-runtime-image-dormant-race-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }));
  const file = path.join(dir, 'native.jsonl');
  const sessionHeader = { type: 'session', version: 3, id: owner.sessionId, cwd: dir };
  const initial = [entry('m-root', null, [{ type: 'text', text: 'root' }]), entry('m-current', 'm-root')];
  await fs.writeFile(file, [sessionHeader, ...initial].map(line => JSON.stringify(line)).join('\n') + '\n');
  const real = await fs.realpath(file);
  const stat = await fs.stat(real);
  const target = {
    sessionId: owner.sessionId, sessionLocator: real, cwd: dir,
    sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs },
    locator: { conversationId: owner.conversationId, workspaceId: owner.workspaceId, workspaceEpoch: owner.workspaceEpoch,
      projectId: owner.projectId, nativeSessionId: owner.sessionId },
  };
  let validateCalls = 0;
  const read = createRuntimeMessageImageReader({
    registry: {
      getOwner: () => null,
      historyTarget: id => id === owner.conversationId ? target : null,
      ownsNativeSession: () => false,
      isExecutionBranchCurrent: () => false,
    },
    validateWorkspace: async () => {
      validateCalls++;
      if (validateCalls === 2) {
        // Append a new branch / deletion while post-read workspace validation awaits.
        const deletion = { type: 'context_edit', id: 'e-del-late', parentId: 'm-current', targetId: 'm-current', replacement: null };
        await fs.appendFile(real, JSON.stringify(deletion) + '\n');
      }
    },
    getClassicOwner: () => null,
  });
  const result = await read(historyScope, { index: 1, messageId: 'm-current', digest });
  assert.equal(result === null, true, 'dormant branch change during validateWorkspace must reject stale image');
});

test('live image read rejects abandoned branch image when same-inode JSONL parentId is tampered on disk', async t => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createRuntimeMessageImageReader } = await import('../server/runtime-message-images.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-runtime-image-tamper-'));
  let registry = null;
  t.after(async () => {
    if (registry) await registry.dispose().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  const projectDir = path.join(dir, 'project');
  const dataDir = path.join(dir, 'data');
  const sessionDir = path.join(dir, 'sessions');
  const pkgDir = path.join(dir, 'node_modules/@earendil-works/pi-coding-agent');
  await Promise.all([projectDir, dataDir, sessionDir, pkgDir].map(d => fs.mkdir(d, { recursive: true })));

  const sessionId = '22222222-3333-4444-8555-666666666666';
  const sessionFile = path.join(sessionDir, `2026-12-13T00-00-00-000Z_${sessionId}.jsonl`);
  const header = { type: 'session', version: 3, id: sessionId, cwd: projectDir };
  const abandonedPng = largePng(200, 'abandoned');
  const currentPng = largePng(200, 'current');
  const abandonedB64 = abandonedPng.toString('base64');
  const currentB64 = currentPng.toString('base64');
  const abandonedDigest = createHash('sha256').update(abandonedB64, 'utf8').digest('hex');
  const currentDigest = createHash('sha256').update(currentB64, 'utf8').digest('hex');
  const lines = [
    entry('m-root', null, [{ type: 'text', text: 'root' }]),
    entry('m-abandoned', 'm-root', [{ type: 'text', text: 'old' }, { type: 'image', mimeType: 'image/png', data: abandonedB64 }]),
    entry('m-current', 'm-root', [{ type: 'text', text: 'now' }, { type: 'image', mimeType: 'image/png', data: currentB64 }]),
  ];
  await fs.writeFile(sessionFile, [header, ...lines].map(l => JSON.stringify(l)).join('\n') + '\n');
  const realSessionFile = await fs.realpath(sessionFile);

  await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.10.0', bin: { pi: 'cli.cjs' } }));
  const cli = path.join(pkgDir, 'cli.cjs');
  await fs.writeFile(cli, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const noSession = process.argv.includes('--no-session');
const sessionFile = process.env.TEST_SESSION_FILE;
const sessionId = process.env.TEST_SESSION_ID;
const entries = noSession ? [] : fs.readFileSync(sessionFile, 'utf8').trim().split('\n').slice(1).map(l => JSON.parse(l));
let leafId = entries.length ? entries[entries.length - 1].id : null;
const send = v => process.stdout.write(JSON.stringify(v) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', raw => {
  const cmd = JSON.parse(raw);
  if (cmd.type === 'get_state') {
    send({ type: 'response', id: cmd.id, command: 'get_state', success: true,
      data: { sessionId, sessionFile: noSession ? undefined : sessionFile, isStreaming: false, isCompacting: false, pendingMessageCount: 0 } });
    return;
  }
  if (cmd.type === 'get_entries') {
    let out = entries;
    if (cmd.since !== undefined) {
      const idx = entries.findIndex(e => e.id === cmd.since);
      if (idx === -1) { send({ type: 'response', id: cmd.id, command: 'get_entries', success: false, error: 'Entry not found: ' + cmd.since }); return; }
      out = entries.slice(idx + 1);
    }
    send({ type: 'response', id: cmd.id, command: 'get_entries', success: true, data: { entries: out, leafId } });
    return;
  }
  if (cmd.type === 'abort') { send({ type: 'response', id: cmd.id, command: 'abort', success: true, data: {} }); send({ type: 'agent_settled', aborted: true }); return; }
  send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data: {} });
});
`);
  const workspace = { projectId: 'p-t', repoId: 'r-t', workspaceId: 'ws-t', workspaceEpoch: 'e-1', cwd: projectDir, root: projectDir };
  registry = createRuntimeRegistry({
    dataDir,
    resolveWorkspace: async () => ({ ...workspace }),
    validateWorkspace: async () => {},
    factory: (context, emit) => createSessionRuntime({
      piBin: cli,
      env: { ...process.env, PI_NO_CONTINUE: '1', PI_CODING_AGENT_DIR: path.join(dir, 'agent'),
        TEST_SESSION_FILE: realSessionFile, TEST_SESSION_ID: sessionId },
      dataDir, sessionDir, browser: null, context, emit,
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
  // Close and resume via real resumeFile path so startup baseline binding is exercised.
  const firstOwner = registry.snapshot().items.find(i => i.conversationId === conversationId).owner;
  await registry.close(firstOwner);
  await registry.resume(conversationId);
  await until(() => {
    const item = registry.snapshot().items.find(i => i.conversationId === conversationId);
    return item?.lifecycle === 'ready' && item?.owner?.sessionId === sessionId;
  });
  const liveItem = () => registry.snapshot().items.find(i => i.conversationId === conversationId);
  const liveOwner = liveItem().owner;
  const liveScope = { conversationId, sessionId, owner: liveOwner, branchEpoch: liveItem().execution.branchEpoch };
  const read = createRuntimeMessageImageReader({ registry, validateWorkspace: async () => {}, getClassicOwner: () => null });

  // Baseline: m-current readable, m-abandoned rejected.
  assert.ok((await read(liveScope, { index: 1, messageId: 'm-current', digest: currentDigest }))?.bytes?.equals(currentPng));
  assert.equal(await read(liveScope, { index: 1, messageId: 'm-abandoned', digest: abandonedDigest }), null);

  // Tamper the SAME-INODE JSONL file in-place: rewire m-current.parentId -> m-abandoned while Pi memory stays unchanged!
  const beforeIno = (await fs.stat(realSessionFile)).ino;
  const tampered = [lines[0], lines[1], { ...lines[2], parentId: 'm-abandoned' }];
  await fs.writeFile(realSessionFile, [header, ...tampered].map(l => JSON.stringify(l)).join('\n') + '\n');
  assert.equal((await fs.stat(realSessionFile)).ino, beforeIno, 'in-place rewrite preserves same inode');

  const forged = await read(liveScope, { index: 1, messageId: 'm-abandoned', digest: abandonedDigest });
  assert.equal(forged === null, true, 'same-inode disk parentId tamper must NEVER authorize abandoned branch image');
  const history = await registry.branchHistory(liveOwner);
  assert.equal(history.ok, true);
  assert.deepEqual(history.messages.map(message => message.messageId), ['m-root', 'm-current']);
  assert.deepEqual(history.messages.at(-1).imageRefs, [{ index: 1, mimeType: 'image/png', digest: currentDigest }]);
  assert.ok(!JSON.stringify(history).includes(currentB64));
  assert.ok(!JSON.stringify(history).includes(abandonedDigest));
});

test('upstream ignoring since with >96 MiB payload and over-budget delta degrade without terminating active Pi task', async t => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createRuntimeMessageImageReader } = await import('../server/runtime-message-images.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-runtime-image-budget-'));
  const registries = [];
  t.after(async () => {
    for (const r of registries) await r.dispose().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  // Build one shared >96 MiB native JSONL file (17 x ~6.25 MiB base64 PNGs -> ~104 MiB).
  const projectDir = path.join(dir, 'project');
  const sessionDir = path.join(dir, 'sessions');
  await Promise.all([fs.mkdir(projectDir, { recursive: true }), fs.mkdir(sessionDir, { recursive: true })]);
  const sessionId = '33333333-4444-4555-8666-777777777777';
  const sessionFile = path.join(sessionDir, `2026-12-13T00-00-00-000Z_${sessionId}.jsonl`);
  const basePng = largePng(1250);
  const handle = await fs.open(sessionFile, 'w');
  let sampleDigest = null;
  let prevId = null;
  try {
    await handle.write(JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: projectDir }) + '\n');
    for (let i = 0; i < 17; i++) {
      const label = Buffer.from(`fixture\0b-${i}`);
      const chunk = Buffer.alloc(12 + label.length);
      chunk.writeUInt32BE(label.length, 0); chunk.write('tEXt', 4); label.copy(chunk, 8);
      chunk.writeUInt32BE(crc32(Buffer.concat([Buffer.from('tEXt'), label])), 8 + label.length);
      const pngBytes = Buffer.concat([basePng.subarray(0, basePng.length - 12), chunk, basePng.subarray(basePng.length - 12)]);
      const b64 = pngBytes.toString('base64');
      const id = `m-b-${i}`;
      if (i === 0) sampleDigest = createHash('sha256').update(b64, 'utf8').digest('hex');
      await handle.write(JSON.stringify({
        type: 'message', id, parentId: prevId,
        message: { role: 'user', content: [{ type: 'text', text: `b ${i}` }, { type: 'image', mimeType: 'image/png', data: b64 }] },
      }) + '\n');
      prevId = id;
    }
  } finally { await handle.close(); }
  const realSessionFile = await fs.realpath(sessionFile);
  assert.ok((await fs.stat(realSessionFile)).size > 96 * 1024 * 1024);

  const until = async (fn, ms = 15000) => {
    const end = Date.now() + ms;
    while (!fn()) { if (Date.now() > end) throw Error('timeout'); await new Promise(r => setTimeout(r, 25)); }
  };

  // Part A: Upstream that IGNORES `since` and would dump >96 MiB on any get_entries call.
  const pkgIgnore = path.join(dir, 'ignore-pkg/node_modules/@earendil-works/pi-coding-agent');
  const dataIgnore = path.join(dir, 'data-ignore');
  const logIgnore = path.join(dir, 'rpc-ignore.jsonl');
  const probeEnvLog = path.join(dir, 'probe-env.jsonl');
  await Promise.all([fs.mkdir(pkgIgnore, { recursive: true }), fs.mkdir(dataIgnore, { recursive: true })]);
  await fs.writeFile(path.join(pkgIgnore, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.0', bin: { pi: 'cli.cjs' } }));
  const cliIgnore = path.join(pkgIgnore, 'cli.cjs');
  await fs.writeFile(cliIgnore, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const noSession = process.argv.includes('--no-session');
const sessionFile = process.env.TEST_SESSION_FILE;
const logFile = process.env.TEST_RPC_LOG;
const sessionId = process.env.TEST_SESSION_ID;
if (noSession && process.env.TEST_PROBE_ENV_LOG) {
  fs.appendFileSync(process.env.TEST_PROBE_ENV_LOG, JSON.stringify({
    hasToken: Object.hasOwn(process.env, 'PI_GUI_TOKEN'),
    hasProof: Object.hasOwn(process.env, 'PI_GUI_TOOL_POLICY_PROOF'),
  }) + '\n');
}
const rawEntries = noSession ? [] : fs.readFileSync(sessionFile, 'utf8').trim().split('\n').slice(1);
let leafId = rawEntries.length ? JSON.parse(rawEntries[rawEntries.length - 1]).id : null;
let isStreaming = false;
const send = v => process.stdout.write(JSON.stringify(v) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', raw => {
  const cmd = JSON.parse(raw);
  if (!noSession) fs.appendFileSync(logFile, JSON.stringify({ type: cmd.type, since: cmd.since ?? null }) + '\n');
  if (cmd.type === 'get_state') {
    send({ type: 'response', id: cmd.id, command: 'get_state', success: true,
      data: { sessionId, sessionFile: noSession ? undefined : sessionFile, isStreaming, isCompacting: false, pendingMessageCount: 0 } });
    return;
  }
  if (cmd.type === 'get_entries') {
    // Old Pi behavior: completely ignores cmd.since and writes ALL entries (>96 MiB for live session!).
    process.stdout.write('{"type":"response","id":' + JSON.stringify(cmd.id) + ',"command":"get_entries","success":true,"data":{"entries":[' + rawEntries.join(',') + '],"leafId":' + JSON.stringify(leafId) + '}}\n');
    return;
  }
  if (cmd.type === 'prompt') {
    isStreaming = true;
    send({ type: 'response', id: cmd.id, command: 'prompt', success: true, data: { disposition: 'started' } });
    send({ type: 'agent_start' });
    return;
  }
  if (cmd.type === 'steer' && cmd.message === 'FINISH_RUN') {
    isStreaming = false;
    send({ type: 'response', id: cmd.id, command: 'steer', success: true, data: {} });
    send({ type: 'agent_settled', aborted: false });
    return;
  }
  if (cmd.type === 'abort') { isStreaming = false; send({ type: 'response', id: cmd.id, command: 'abort', success: true, data: {} }); send({ type: 'agent_settled', aborted: true }); return; }
  send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data: {} });
});
`);
  const wsIgnore = { projectId: 'p-ig', repoId: 'r-ig', workspaceId: 'ws-ig', workspaceEpoch: 'e-1', cwd: projectDir, root: projectDir };
  const regIgnore = createRuntimeRegistry({
    dataDir: dataIgnore,
    resolveWorkspace: async () => ({ ...wsIgnore }),
    validateWorkspace: async () => {},
    factory: (context, emit) => createSessionRuntime({
      piBin: cliIgnore,
      env: { ...process.env, PI_NO_CONTINUE: '1', PI_CODING_AGENT_DIR: path.join(dir, 'agent-ignore'),
        PI_GUI_TOKEN: 'fixture-probe-token-sentinel', PI_GUI_TOOL_POLICY_PROOF: 'fixture-probe-proof-sentinel',
        TEST_SESSION_FILE: realSessionFile, TEST_RPC_LOG: logIgnore, TEST_PROBE_ENV_LOG: probeEnvLog, TEST_SESSION_ID: sessionId },
      dataDir: dataIgnore, sessionDir, browser: null, context, emit,
    }),
  });
  registries.push(regIgnore);
  const sIgnore = await regIgnore.start({ id: wsIgnore.workspaceId });
  const cidIgnore = sIgnore.item.conversationId;
  await until(() => {
    const it = regIgnore.snapshot().items.find(i => i.conversationId === cidIgnore);
    return it?.lifecycle === 'ready' && it?.owner?.sessionId === sessionId;
  });
  // Close and resume so resumeFile snapshot path is used cleanly.
  await regIgnore.close(regIgnore.snapshot().items.find(i => i.conversationId === cidIgnore).owner);
  await regIgnore.resume(cidIgnore);
  await until(() => {
    const it = regIgnore.snapshot().items.find(i => i.conversationId === cidIgnore);
    return it?.lifecycle === 'ready' && it?.owner?.sessionId === sessionId;
  });
  const ignoreItem = () => regIgnore.snapshot().items.find(i => i.conversationId === cidIgnore);
  const ignoreOwner = ignoreItem().owner;
  const ignorePid = regIgnore.getAdapter(ignoreOwner).getState().pid;
  await regIgnore.command(ignoreOwner, { type: 'prompt', message: 'important work' });
  await until(() => ignoreItem().activity === 'running');

  const readIgnore = createRuntimeMessageImageReader({ registry: regIgnore, validateWorkspace: async () => {}, getClassicOwner: () => null });
  const ignoreScope = { conversationId: cidIgnore, sessionId, owner: ignoreOwner, branchEpoch: ignoreItem().execution.branchEpoch };
  const [igA, igB] = await Promise.all([
    readIgnore(ignoreScope, { index: 1, messageId: 'm-b-0', digest: sampleDigest }),
    readIgnore(ignoreScope, { index: 1, messageId: 'm-b-0', digest: sampleDigest }),
  ]);
  assert.equal(igA, null, 'ignored-since >96 MiB upstream degrades cleanly');
  assert.equal(igB, null, 'parallel preview on ignored-since upstream degrades cleanly');
  assert.equal(regIgnore.getAdapter(ignoreOwner).getState().state, 'ready', 'live Pi stays ready (not killed by 96 MiB dump)');
  assert.equal(regIgnore.getAdapter(ignoreOwner).getState().pid, ignorePid, 'live Pi PID unchanged');
  const ignoreLog = (await fs.readFile(logIgnore, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.equal(ignoreLog.some(c => c.type === 'get_entries'), false, 'zero get_entries sent to live Pi when since is unproven/unsupported');
  const probeEnvRecords = (await fs.readFile(probeEnvLog, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.ok(probeEnvRecords.length >= 1, 'isolated since capability probe executed');
  assert.equal(probeEnvRecords.every(r => r.hasToken === false && r.hasProof === false), true,
    'isolated since probe strips PI_GUI_TOKEN and internal bridge credentials before spawn');
  // Running task finishes normally after image preview degrades.
  await regIgnore.command(ignoreOwner, { type: 'steer', message: 'FINISH_RUN' });
  await until(() => ignoreItem().activity === 'idle');
  assert.equal(regIgnore.getAdapter(ignoreOwner).getState().pid, ignorePid);
  await regIgnore.dispose();

  // Part B: Upstream supporting `since` that returns an OVER-BUDGET delta (>16 MiB, <96 MiB) during an active task.
  const pkgDelta = path.join(dir, 'delta-pkg/node_modules/@earendil-works/pi-coding-agent');
  const dataDelta = path.join(dir, 'data-delta');
  const logDelta = path.join(dir, 'rpc-delta.jsonl');
  await Promise.all([fs.mkdir(pkgDelta, { recursive: true }), fs.mkdir(dataDelta, { recursive: true })]);
  await fs.writeFile(path.join(pkgDelta, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.10.0', bin: { pi: 'cli.cjs' } }));
  const cliDelta = path.join(pkgDelta, 'cli.cjs');
  await fs.writeFile(cliDelta, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const noSession = process.argv.includes('--no-session');
const sessionFile = process.env.TEST_SESSION_FILE;
const logFile = process.env.TEST_RPC_LOG;
const sessionId = process.env.TEST_SESSION_ID;
const entries = noSession ? [] : fs.readFileSync(sessionFile, 'utf8').trim().split('\n').slice(1).map(l => ({ id: JSON.parse(l).id }));
let leafId = entries.length ? entries[entries.length - 1].id : null;
let isStreaming = false;
const send = v => process.stdout.write(JSON.stringify(v) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', raw => {
  const cmd = JSON.parse(raw);
  if (!noSession) fs.appendFileSync(logFile, JSON.stringify({ type: cmd.type, since: cmd.since ?? null }) + '\n');
  if (cmd.type === 'get_state') {
    send({ type: 'response', id: cmd.id, command: 'get_state', success: true,
      data: { sessionId, sessionFile: noSession ? undefined : sessionFile, isStreaming, isCompacting: false, pendingMessageCount: 0 } });
    return;
  }
  if (cmd.type === 'get_entries') {
    if (cmd.since !== undefined) {
      const idx = entries.findIndex(e => e.id === cmd.since);
      if (idx === -1) { send({ type: 'response', id: cmd.id, command: 'get_entries', success: false, error: 'Entry not found: ' + cmd.since }); return; }
      // Emit an over-budget delta (~20 MiB JSON line, >16 MiB delta budget, <96 MiB global cap).
      const hugeEntry = { type: 'message', id: 'm-huge-delta', parentId: leafId, message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(20 * 1024 * 1024) }] } };
      send({ type: 'response', id: cmd.id, command: 'get_entries', success: true, data: { entries: [hugeEntry], leafId: 'm-huge-delta' } });
      return;
    }
    send({ type: 'response', id: cmd.id, command: 'get_entries', success: true, data: { entries: [], leafId } });
    return;
  }
  if (cmd.type === 'prompt') { isStreaming = true; send({ type: 'response', id: cmd.id, command: 'prompt', success: true, data: { disposition: 'started' } }); send({ type: 'agent_start' }); return; }
  if (cmd.type === 'steer' && cmd.message === 'FINISH_RUN') { isStreaming = false; send({ type: 'response', id: cmd.id, command: 'steer', success: true, data: {} }); send({ type: 'agent_settled', aborted: false }); return; }
  if (cmd.type === 'abort') { isStreaming = false; send({ type: 'response', id: cmd.id, command: 'abort', success: true, data: {} }); send({ type: 'agent_settled', aborted: true }); return; }
  send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data: {} });
});
`);
  const wsDelta = { projectId: 'p-dl', repoId: 'r-dl', workspaceId: 'ws-dl', workspaceEpoch: 'e-1', cwd: projectDir, root: projectDir };
  const regDelta = createRuntimeRegistry({
    dataDir: dataDelta,
    resolveWorkspace: async () => ({ ...wsDelta }),
    validateWorkspace: async () => {},
    factory: (context, emit) => createSessionRuntime({
      piBin: cliDelta,
      env: { ...process.env, PI_NO_CONTINUE: '1', PI_CODING_AGENT_DIR: path.join(dir, 'agent-delta'),
        TEST_SESSION_FILE: realSessionFile, TEST_RPC_LOG: logDelta, TEST_SESSION_ID: sessionId },
      dataDir: dataDelta, sessionDir, browser: null, context, emit,
    }),
  });
  registries.push(regDelta);
  const sDelta = await regDelta.start({ id: wsDelta.workspaceId });
  const cidDelta = sDelta.item.conversationId;
  await until(() => {
    const it = regDelta.snapshot().items.find(i => i.conversationId === cidDelta);
    return it?.lifecycle === 'ready' && it?.owner?.sessionId === sessionId;
  });
  await regDelta.close(regDelta.snapshot().items.find(i => i.conversationId === cidDelta).owner);
  await regDelta.resume(cidDelta);
  await until(() => {
    const it = regDelta.snapshot().items.find(i => i.conversationId === cidDelta);
    return it?.lifecycle === 'ready' && it?.owner?.sessionId === sessionId;
  });
  const deltaItem = () => regDelta.snapshot().items.find(i => i.conversationId === cidDelta);
  const deltaOwner = deltaItem().owner;
  const deltaPid = regDelta.getAdapter(deltaOwner).getState().pid;
  await regDelta.command(deltaOwner, { type: 'prompt', message: 'running task under huge delta' });
  await until(() => deltaItem().activity === 'running');

  const readDelta = createRuntimeMessageImageReader({ registry: regDelta, validateWorkspace: async () => {}, getClassicOwner: () => null });
  const deltaScope = { conversationId: cidDelta, sessionId, owner: deltaOwner, branchEpoch: deltaItem().execution.branchEpoch };
  const deltaResult = await readDelta(deltaScope, { index: 1, messageId: 'm-b-0', digest: sampleDigest });
  assert.equal(deltaResult, null, 'over-budget delta response degrades cleanly without authorizing bytes');
  assert.equal(regDelta.getAdapter(deltaOwner).getState().state, 'ready', 'Pi survives over-budget delta');
  assert.equal(regDelta.getAdapter(deltaOwner).getState().pid, deltaPid);

  // Part C: Pre-request disk-growth gate (>16 MiB appended after ledger offset) degrades BEFORE sending any get_entries RPC.
  const beforeGrowthCalls = (await fs.readFile(logDelta, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
    .map(l => JSON.parse(l)).filter(c => c.type === 'get_entries').length;
  const bigAppend = JSON.stringify({ type: 'message', id: 'm-big-append', parentId: 'm-b-16',
    message: { role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(18 * 1024 * 1024) }] } }) + '\n';
  await fs.appendFile(realSessionFile, bigAppend);
  assert.equal(await readDelta(deltaScope, { index: 1, messageId: 'm-b-0', digest: sampleDigest }), null,
    'pre-request disk-growth gate degrades over-budget tail cleanly');
  const afterGrowthCalls = (await fs.readFile(logDelta, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
    .map(l => JSON.parse(l)).filter(c => c.type === 'get_entries').length;
  assert.equal(afterGrowthCalls, beforeGrowthCalls, 'pre-request disk-growth gate sends zero get_entries RPCs');

  await regDelta.command(deltaOwner, { type: 'steer', message: 'FINISH_RUN' });
  await until(() => deltaItem().activity === 'idle');
  assert.equal(regDelta.getAdapter(deltaOwner).getState().pid, deltaPid);
});

test('live preview handles concurrent forward-append, header-only baseline, and pre-RPC diskOffset lower bound', async t => {
  const { createRuntimeMessageImageReader, captureNativeSessionBaseline } = await import('../server/runtime-message-images.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-runtime-image-conc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // Part 1: Concurrent preview calls A and B during a benign forward append.
  const file1 = path.join(dir, 'conc.jsonl');
  const sessionHeader1 = { type: 'session', version: 3, id: owner.sessionId, cwd: dir };
  const m0 = entry('m-0', null);
  await fs.writeFile(file1, [sessionHeader1, m0].map(l => JSON.stringify(l)).join('\n') + '\n');
  const real1 = await fs.realpath(file1);
  const st1 = await fs.stat(real1);
  const target1 = {
    sessionId: owner.sessionId, sessionLocator: real1, cwd: dir,
    sessionIdentity: { dev: st1.dev, ino: st1.ino, birthtimeMs: st1.birthtimeMs },
    locator: { conversationId: owner.conversationId, workspaceId: owner.workspaceId, workspaceEpoch: owner.workspaceEpoch,
      projectId: owner.projectId, nativeSessionId: owner.sessionId },
  };
  const baseline1 = await captureNativeSessionBaseline(real1, { sessionId: owner.sessionId, cwd: dir, sessionIdentity: target1.sessionIdentity });
  assert.ok(baseline1?.lastEntryId === 'm-0');
  const entries1 = [m0];
  let leaf1 = 'm-0';
  let validateCount = 0;
  const callAPaused = future();
  const releaseCallA = future();
  const reg1 = {
    getOwner: id => id === owner.conversationId ? owner : null,
    historyTarget: id => id === owner.conversationId ? target1 : null,
    ownsNativeSession: () => false,
    isExecutionBranchCurrent: (expected, epoch) => expected === owner && epoch === 3,
    liveBranchWitness: () => ({
      isCurrent: () => true,
      readState: async () => ({ sessionId: owner.sessionId, sessionFile: real1 }),
      probeEntriesSince: async () => true,
      getBranchBaseline: () => baseline1,
      readEntriesSince: async since => {
        const idx = entries1.findIndex(e => e.id === since);
        return idx === -1 ? null : { entries: entries1.slice(idx + 1), leafId: leaf1 };
      },
      resolveLocator: async () => real1,
    }),
  };
  const read1 = createRuntimeMessageImageReader({
    registry: reg1,
    validateWorkspace: async () => {
      validateCount++;
      // Pause Call A at its second validateWorkspace (right before step-2 branch confirmation).
      if (validateCount === 2) {
        callAPaused.resolve();
        await releaseCallA.promise;
      }
    },
    getClassicOwner: () => null,
  });
  const callAPromise = read1(scope, { index: 1, messageId: 'm-0', digest });
  await callAPaused.promise;
  // While Call A is paused, Pi performs a benign forward append and Call B syncs the shared ledger.
  const mNext = { type: 'message', id: 'm-next', parentId: 'm-0', message: { role: 'assistant', content: [{ type: 'text', text: 'streaming' }] } };
  entries1.push(mNext);
  leaf1 = 'm-next';
  await fs.appendFile(real1, JSON.stringify(mNext) + '\n');
  const resB = await read1(scope, { index: 1, messageId: 'm-0', digest });
  releaseCallA.resolve();
  const resA = await callAPromise;
  assert.equal(Buffer.compare(resB.bytes, bytes), 0, 'Call B succeeds after benign forward append');
  assert.equal(Buffer.compare(resA.bytes, bytes), 0, 'Call A succeeds despite Call B advancing shared ledger');

  // Part 2: Header-only baseline (0 entries) must not permanently wedge future live reads.
  const file2 = path.join(dir, 'empty-header.jsonl');
  const owner2 = { ...owner, conversationId: 'conv-empty', runtimeGeneration: 'gen-empty', sessionId: 'sess-empty' };
  const scope2 = { conversationId: owner2.conversationId, sessionId: owner2.sessionId, owner: owner2, branchEpoch: 1 };
  const header2 = { type: 'session', version: 3, id: owner2.sessionId, cwd: dir };
  await fs.writeFile(file2, JSON.stringify(header2) + '\n');
  const real2 = await fs.realpath(file2);
  const st2 = await fs.stat(real2);
  const target2 = {
    sessionId: owner2.sessionId, sessionLocator: real2, cwd: dir,
    sessionIdentity: { dev: st2.dev, ino: st2.ino, birthtimeMs: st2.birthtimeMs },
    locator: { conversationId: owner2.conversationId, workspaceId: owner2.workspaceId, workspaceEpoch: owner2.workspaceEpoch,
      projectId: owner2.projectId, nativeSessionId: owner2.sessionId },
  };
  const baseline2 = await captureNativeSessionBaseline(real2, { sessionId: owner2.sessionId, cwd: dir, sessionIdentity: target2.sessionIdentity });
  assert.equal(baseline2?.lastEntryId, null, 'header-only file has null baseline lastEntryId');
  const entries2 = [];
  let leaf2 = null;
  const reg2 = {
    getOwner: id => id === owner2.conversationId ? owner2 : null,
    historyTarget: id => id === owner2.conversationId ? target2 : null,
    ownsNativeSession: () => false,
    isExecutionBranchCurrent: (expected, epoch) => expected === owner2 && epoch === 1,
    liveBranchWitness: () => ({
      isCurrent: () => true,
      readState: async () => ({ sessionId: owner2.sessionId, sessionFile: real2 }),
      probeEntriesSince: async () => true,
      getBranchBaseline: () => baseline2,
      readInitialEntries: async () => ({ entries: [...entries2], leafId: leaf2 }),
      readEntriesSince: async since => {
        const idx = entries2.findIndex(e => e.id === since);
        return idx === -1 ? null : { entries: entries2.slice(idx + 1), leafId: leaf2 };
      },
      resolveLocator: async () => real2,
    }),
  };
  const read2 = createRuntimeMessageImageReader({ registry: reg2, validateWorkspace: async () => {}, getClassicOwner: () => null });
  // First read while session is still empty returns null without caching a wedged null ledger.
  assert.equal(await read2(scope2, { index: 1, messageId: 'm-first', digest }), null);
  const mFirst = entry('m-first', null);
  entries2.push(mFirst);
  leaf2 = 'm-first';
  await fs.appendFile(real2, JSON.stringify(mFirst) + '\n');
  const res2 = await read2(scope2, { index: 1, messageId: 'm-first', digest });
  assert.equal(Buffer.compare(res2.bytes, bytes), 0, 'header-only resumed session reads subsequent image cleanly');

  // Part 3: diskOffset advances only to pre-RPC preStat.size, so post-RPC burst >16 MiB is still gated.
  const file3 = path.join(dir, 'disk-offset.jsonl');
  const owner3 = { ...owner, conversationId: 'conv-offset', runtimeGeneration: 'gen-offset', sessionId: 'sess-offset' };
  const scope3 = { conversationId: owner3.conversationId, sessionId: owner3.sessionId, owner: owner3, branchEpoch: 1 };
  const header3 = { type: 'session', version: 3, id: owner3.sessionId, cwd: dir };
  const mBase = entry('m-base', null);
  await fs.writeFile(file3, [header3, mBase].map(l => JSON.stringify(l)).join('\n') + '\n');
  const real3 = await fs.realpath(file3);
  const st3 = await fs.stat(real3);
  const target3 = {
    sessionId: owner3.sessionId, sessionLocator: real3, cwd: dir,
    sessionIdentity: { dev: st3.dev, ino: st3.ino, birthtimeMs: st3.birthtimeMs },
    locator: { conversationId: owner3.conversationId, workspaceId: owner3.workspaceId, workspaceEpoch: owner3.workspaceEpoch,
      projectId: owner3.projectId, nativeSessionId: owner3.sessionId },
  };
  const baseline3 = await captureNativeSessionBaseline(real3, { sessionId: owner3.sessionId, cwd: dir, sessionIdentity: target3.sessionIdentity });
  let sinceCalls3 = 0;
  const reg3 = {
    getOwner: id => id === owner3.conversationId ? owner3 : null,
    historyTarget: id => id === owner3.conversationId ? target3 : null,
    ownsNativeSession: () => false,
    isExecutionBranchCurrent: (expected, epoch) => expected === owner3 && epoch === 1,
    liveBranchWitness: () => ({
      isCurrent: () => true,
      readState: async () => ({ sessionId: owner3.sessionId, sessionFile: real3 }),
      probeEntriesSince: async () => true,
      getBranchBaseline: () => baseline3,
      readEntriesSince: async () => {
        sinceCalls3++;
        // Simulate Pi flushing a >16 MiB burst to disk right as the first RPC returns (not yet in delta).
        if (sinceCalls3 === 1) {
          await fs.appendFile(real3, JSON.stringify({
            type: 'message', id: 'm-burst', parentId: 'm-base',
            message: { role: 'assistant', content: [{ type: 'text', text: 'z'.repeat(17 * 1024 * 1024) }] },
          }) + '\n');
        }
        return { entries: [], leafId: 'm-base' };
      },
      resolveLocator: async () => real3,
    }),
  };
  const read3 = createRuntimeMessageImageReader({ registry: reg3, validateWorkspace: async () => {}, getClassicOwner: () => null });
  assert.equal(await read3(scope3, { index: 1, messageId: 'm-base', digest }), null,
    'post-RPC >16 MiB burst is caught by pre-RPC diskOffset gate on step-2 confirmation');
  assert.equal(sinceCalls3, 1, 'step-2 confirmation degrades before calling readEntriesSince again');

  // Part 4 (SEC2-01): Concurrent init re-stats file AFTER awaiting prior inflight init;
  // if file grew past initCap during Call A, Call B must degrade before calling readInitialEntries.
  const file4 = path.join(dir, 'conc-init.jsonl');
  const owner4 = { ...owner, conversationId: 'conv-init', runtimeGeneration: 'gen-init', sessionId: 'sess-init' };
  const scope4 = { conversationId: owner4.conversationId, sessionId: owner4.sessionId, owner: owner4, branchEpoch: 1 };
  const header4 = { type: 'session', version: 3, id: owner4.sessionId, cwd: dir };
  await fs.writeFile(file4, JSON.stringify(header4) + '\n');
  const real4 = await fs.realpath(file4);
  const st4 = await fs.stat(real4);
  const target4 = {
    sessionId: owner4.sessionId, sessionLocator: real4, cwd: dir,
    sessionIdentity: { dev: st4.dev, ino: st4.ino, birthtimeMs: st4.birthtimeMs },
    locator: { conversationId: owner4.conversationId, workspaceId: owner4.workspaceId, workspaceEpoch: owner4.workspaceEpoch,
      projectId: owner4.projectId, nativeSessionId: owner4.sessionId },
  };
  let initCalls4 = 0;
  const initEntered = future();
  const releaseInit = future();
  const reg4 = {
    getOwner: id => id === owner4.conversationId ? owner4 : null,
    historyTarget: id => id === owner4.conversationId ? target4 : null,
    ownsNativeSession: () => false,
    isExecutionBranchCurrent: (expected, epoch) => expected === owner4 && epoch === 1,
    liveBranchWitness: () => ({
      isCurrent: () => true,
      readState: async () => ({ sessionId: owner4.sessionId, sessionFile: real4 }),
      probeEntriesSince: async () => true,
      getBranchBaseline: () => ({ empty: true }),
      readInitialEntries: async () => {
        initCalls4++;
        initEntered.resolve();
        await releaseInit.promise;
        // Grow file past MAX_LIVE_DELTA_BYTES (16 MiB) before returning empty (uncached).
        await fs.appendFile(real4, JSON.stringify({
          type: 'message', id: 'm-huge-init', parentId: null,
          message: { role: 'assistant', content: [{ type: 'text', text: 'w'.repeat(17 * 1024 * 1024) }] },
        }) + '\n');
        return { entries: [], leafId: null };
      },
      resolveLocator: async () => real4,
    }),
  };
  const read4 = createRuntimeMessageImageReader({ registry: reg4, validateWorkspace: async () => {}, getClassicOwner: () => null });
  const initA = read4(scope4, { index: 1, messageId: 'm-0', digest });
  await initEntered.promise;
  const initB = read4(scope4, { index: 1, messageId: 'm-0', digest });
  // Yield briefly so Call B enters while (inflightInits.has(ledgerKey)) with the old small fileStat.
  await new Promise(r => setTimeout(r, 40));
  releaseInit.resolve();
  const [resInitA, resInitB] = await Promise.all([initA, initB]);
  assert.equal(resInitA, null);
  assert.equal(resInitB, null, 'second concurrent init degrades after re-statting grown file');
  assert.equal(initCalls4, 1, 'second concurrent init must not invoke readInitialEntries on >16 MiB file');
});

test('in-place Pi binary upgrade while old live Pi is running fails closed without sending get_entries(since)', async t => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createRuntimeMessageImageReader } = await import('../server/runtime-message-images.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-runtime-image-upgrade-'));
  let registry = null;
  t.after(async () => {
    if (registry) await registry.dispose().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  });
  const projectDir = path.join(dir, 'project');
  const dataDir = path.join(dir, 'data');
  const sessionDir = path.join(dir, 'sessions');
  const pkgDir = path.join(dir, 'pkg/node_modules/@earendil-works/pi-coding-agent');
  await Promise.all([projectDir, dataDir, sessionDir, pkgDir].map(d => fs.mkdir(d, { recursive: true })));
  const sessionId = '44444444-5555-4666-8777-888888888888';
  const sessionFile = path.join(sessionDir, `2026-12-13T00-00-00-000Z_${sessionId}.jsonl`);
  const logFile = path.join(dir, 'rpc-upgrade.jsonl');
  const header = { type: 'session', version: 3, id: sessionId, cwd: projectDir };
  const m0 = entry('m-0', null);
  await fs.writeFile(sessionFile, [header, m0].map(l => JSON.stringify(l)).join('\n') + '\n');
  const realSessionFile = await fs.realpath(sessionFile);
  await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.0', bin: { pi: 'cli.cjs' } }));
  const cli = path.join(pkgDir, 'cli.cjs');
  // Start with OLD Pi that ignores `since`.
  await fs.writeFile(cli, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const noSession = process.argv.includes('--no-session');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', raw => {
  const cmd = JSON.parse(raw);
  if (!noSession) fs.appendFileSync(process.env.TEST_RPC_LOG, JSON.stringify({ type: cmd.type, since: cmd.since ?? null }) + '\n');
  if (cmd.type === 'get_state') {
    process.stdout.write(JSON.stringify({ type: 'response', id: cmd.id, command: 'get_state', success: true,
      data: { sessionId: process.env.TEST_SESSION_ID, sessionFile: noSession ? undefined : process.env.TEST_SESSION_FILE, isStreaming: false, isCompacting: false, pendingMessageCount: 0 } }) + '\n');
    return;
  }
  if (cmd.type === 'get_entries') {
    process.stdout.write(JSON.stringify({ type: 'response', id: cmd.id, command: 'get_entries', success: true, data: { entries: [], leafId: 'm-0' } }) + '\n');
    return;
  }
  process.stdout.write(JSON.stringify({ type: 'response', id: cmd.id, command: cmd.type, success: true, data: {} }) + '\n');
});
`);
  const ws = { projectId: 'p-up', repoId: 'r-up', workspaceId: 'ws-up', workspaceEpoch: 'e-1', cwd: projectDir, root: projectDir };
  registry = createRuntimeRegistry({
    dataDir,
    resolveWorkspace: async () => ({ ...ws }),
    validateWorkspace: async () => {},
    factory: (context, emit) => createSessionRuntime({
      piBin: cli,
      env: { ...process.env, PI_NO_CONTINUE: '1', PI_CODING_AGENT_DIR: path.join(dir, 'agent'),
        TEST_SESSION_FILE: realSessionFile, TEST_RPC_LOG: logFile, TEST_SESSION_ID: sessionId },
      dataDir, sessionDir, browser: null, context, emit,
    }),
  });
  const until = async (fn, ms = 15000) => {
    const end = Date.now() + ms;
    while (!fn()) { if (Date.now() > end) throw Error('timeout'); await new Promise(r => setTimeout(r, 25)); }
  };
  const started = await registry.start({ id: ws.workspaceId });
  const cid = started.item.conversationId;
  await until(() => {
    const it = registry.snapshot().items.find(i => i.conversationId === cid);
    return it?.lifecycle === 'ready' && it?.owner?.sessionId === sessionId;
  });
  await registry.close(registry.snapshot().items.find(i => i.conversationId === cid).owner);
  await registry.resume(cid);
  await until(() => {
    const it = registry.snapshot().items.find(i => i.conversationId === cid);
    return it?.lifecycle === 'ready' && it?.owner?.sessionId === sessionId;
  });
  const liveItem = registry.snapshot().items.find(i => i.conversationId === cid);
  // Now upgrade cli.cjs IN-PLACE on disk to a NEW Pi that DOES support `since` while the OLD Pi stays running!
  await fs.writeFile(cli, String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', raw => {
  const cmd = JSON.parse(raw);
  if (cmd.type === 'get_entries' && cmd.since !== undefined) {
    process.stdout.write(JSON.stringify({ type: 'response', id: cmd.id, command: 'get_entries', success: false, error: 'Entry not found' }) + '\n');
    return;
  }
  process.stdout.write(JSON.stringify({ type: 'response', id: cmd.id, command: cmd.type, success: true, data: { entries: [], leafId: null } }) + '\n');
});
// upgraded-marker-padding-to-change-size
`);
  const read = createRuntimeMessageImageReader({ registry, validateWorkspace: async () => {}, getClassicOwner: () => null });
  const res = await read({ conversationId: cid, sessionId, owner: liveItem.owner, branchEpoch: liveItem.execution.branchEpoch },
    { index: 1, messageId: 'm-0', digest });
  assert.equal(res, null, 'live preview fails closed when Pi binary on disk drifted after process launch');
  const calls = (await fs.readFile(logFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.equal(calls.some(c => c.type === 'get_entries'), false, 'zero get_entries sent to running old Pi after in-place disk upgrade');
});
