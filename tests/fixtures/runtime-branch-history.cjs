'use strict';
// Real Registry, Runtime routes, sidecar and branch verification. Only Pi RPC
// is simulated, following SessionManager.appendMessage and get_entries(since).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { testTemp } = require('./test-temp.cjs');

function messages(prefix, start, end, parentId = null, textPrefix = prefix) {
  const rows = [];
  for (let i = start; i < end; i++) {
    const role = i % 2 ? 'assistant' : 'user';
    rows.push({ type: 'message', id: prefix + i, parentId: rows.at(-1)?.id ?? parentId,
      timestamp: new Date(1700000000000 + i).toISOString(),
      message: { role, content: [{ type: 'text', text: textPrefix + ' ' + i }],
        ...(role === 'assistant' ? { stopReason: 'stop' } : {}) } });
  }
  return rows;
}

const unavailable = { status: 409, body: { ok: false, code: 'history_unavailable' } };
const tick = () => new Promise(resolve => setImmediate(resolve));

module.exports = async function branchHistoryTests(check) {
  const { createRuntimeRegistry } = await import('../../server/runtime-registry.js');
  const { createRuntimeRoutes } = await import('../../server/runtime-routes.js');
  const { readSessionMessages } = await import('../../server/session-history.js');
  const { readExecutionBranch } = await import('../../server/execution-timeline.js');
  const { createExecutionTimelineStore } = await import('../../server/execution-timeline-store.js');
  const { RUNTIME_HISTORY_LIMITS, runtimeExecutionIdentity, readStoredExecutionHistory } = await import('../../server/execution-timeline-history.js');
  const root = testTemp('pi-runtime-branch-history-');
  const dataDir = path.join(root, 'data');
  const executionStore = createExecutionTimelineStore({ dataDir });
  const sessions = new Map();
  function setup(id, entries) {
    const cwd = path.join(root, id);
    fs.mkdirSync(cwd);
    const workspace = { projectId: 'project', repoId: 'repo', workspaceId: id, workspaceEpoch: 'epoch',
      cwd, root: cwd, branch: id.startsWith('project-') ? '' : id };
    const sessionId = entries.length ? 'native-' + id : require('node:crypto').randomUUID();
    const sessionFile = path.join(cwd, 'private-session.jsonl');
    const session = { workspace, entries, leafId: entries.at(-1)?.id ?? null,
      state: { sessionId, sessionFile, messageCount: entries.length, isStreaming: false, isCompacting: false, pendingMessageCount: 0 },
      save() {
        const header = { type: 'session', version: 3, cwd, id: sessionId };
        fs.writeFileSync(sessionFile, [header, ...session.entries].map(JSON.stringify).join('\n') + '\n');
      } };
    if (entries.length) session.save();
    sessions.set(id, session);
    return session;
  }
  const original = messages('A', 0, 320);
  const a = setup('project-main', original);
  const b = setup('worktree', messages('W', 0, 24));
  const sent = [], published = [];
  let factories = 0;
  const registry = createRuntimeRegistry({ dataDir, executionStore, publish: event => published.push(event),
    sharedAdmission: async () => () => true,
    resolveWorkspace: async args => sessions.get(args.id).workspace,
    validateWorkspace: async workspace => { await sessions.get(workspace.workspaceId).validate?.(); },
    factory: async (context, emit) => {
      factories++;
      const s = sessions.get(context.workspace.workspaceId);
      s.emit = emit;
      return { start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
        getState: () => ({ state: 'ready' }),
        sessionLocator: () => s.holdBinding?.promise ?? (fs.existsSync(s.state.sessionFile) ? s.state.sessionFile : null),
        readBranchState: () => ({ ...s.state }),
        request: cmd => {
          sent.push(cmd.type);
          if (cmd.type !== 'get_messages') return { ...s.state };
          const result = { messages: s.entries.map(entry => entry.message) };
          s.afterMessages?.();
          return result;
        }, send: cmd => sent.push(cmd.type),
        executionBranch: (scope, branchEpoch, detailTarget, onVerifiedPath, options) => readExecutionBranch({
          scope, branchEpoch, detailTarget, onVerifiedPath, ...(!s.ignoreOptions && options), isCurrent: context.isCurrent,
          readState: () => ({ ...s.state }),
          readEntries: async ({ since } = {}) => {
            const start = since && !s.repeatTree ? s.entries.findIndex(row => row.id === since) + 1 : 0;
            const result = { entries: s.entries.slice(start), leafId: s.leafId };
            if (!since && s.onRead) await s.onRead();
            return result;
          },
        }),
        dispose: async () => {}, cleanupConfirmed: () => true };
    } });
  let projectSaved = false;
  const routes = createRuntimeRoutes({ registry,
    readHistory: (file, expected) => (projectSaved && readStoredExecutionHistory(file, expected,
      executionStore.list(runtimeExecutionIdentity(expected.locator)))) || readSessionMessages(file, { expected, nativeBranch: true,
      maxMessages: RUNTIME_HISTORY_LIMITS.messages, maxBytes: RUNTIME_HISTORY_LIMITS.bytes }) });
  async function request(owner, action = 'branch-history', fields = {}) {
    const req = Readable.from([Buffer.from(JSON.stringify({ action, owner, ...fields }))]);
    req.url = '/api/runtime-sessions?conversationId=' + owner.conversationId;
    req.method = action ? 'POST' : 'GET';
    const response = {};
    await routes.handle(req, { writeHead: status => { response.status = status; }, end: value => { response.body = JSON.parse(value); } });
    return response;
  }
  async function current(owner) {
    const { status, body } = await request(owner);
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(body.owner, owner);
    assert.deepEqual(body.locator, registry.historyTarget(owner.conversationId).locator);
    assert.equal(body.sessionId, owner.sessionId);
    assert.equal(body.cursor, registry.events(owner).cursor);
    assert.equal(body.branchEpoch, registry.events(owner).item.execution.branchEpoch);
    return body;
  }
  async function invalidateDuringRead(owner, change) {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    a.onRead = () => { a.onRead = null; entered.resolve(); return release.promise; };
    const late = request(owner);
    await Promise.race([entered.promise, late.then(() => assert.fail('read did not reach get_entries'))]);
    try { await change(); } finally { release.resolve(); }
    assert.deepEqual(await late, unavailable);
  }
  try {
    const opening = await registry.openProjectSession({ workspace: a.workspace, sessionId: a.state.sessionId,
      sessionLocator: a.state.sessionFile, readOnly: true });
    const id = opening.conversationId;
    const previous = (await request({ conversationId: id }, null)).body;
    assert.equal(previous.messages.length, 320);
    assert.equal(previous.messagesTruncated, undefined);
    assert.equal(factories, 0);
    await registry.resume(id);
    const other = await registry.start({ id: b.workspace.workspaceId, epoch: 'epoch' });
    await tick();
    const owner = registry.getOwner(id), peer = registry.getOwner(other.conversationId);
    assert.ok(owner.sessionId && peer.sessionId);
    const { createRuntimeStore } = await import('../../public/runtime-store.js');
    const { createRuntimeRecovery } = await import('../../public/runtime-recovery.js');
    function recovery() {
      const store = createRuntimeStore();
      const recover = createRuntimeRecovery({ readSnapshot: async () => registry.snapshot(), seed: store.seed,
        store, observe: frame => store.apply(frame), read: async ({ owner, action, ...fields }) => (await request(owner, action, fields)).body });
      return { store, recover };
    }
    await check('尚未绑定时仅同步事件，绑定后才允许读取正文', async () => {
      const pending = setup('project-binding', messages('own', 0, 2));
      pending.holdBinding = Promise.withResolvers();
      const item = await registry.openProjectSession({ workspace: pending.workspace,
        sessionId: pending.state.sessionId, sessionLocator: pending.state.sessionFile });
      await tick();
      const reserved = registry.getOwner(item.conversationId);
      assert.equal(reserved.sessionId, null);
      const { store, recover } = recovery();
      try {
        await assert.rejects(registry.read(reserved, { type: 'get_messages' }), { code: 'history_unavailable' });
        assert.equal(await recover(1), true);
        assert.equal(store.get(item.conversationId).text, '');
        assert.equal(store.get(item.conversationId).needsNativeHistory, true);
      } finally {
        pending.holdBinding.resolve(pending.state.sessionFile);
        pending.holdBinding = null;
      }
      await tick();
      assert.equal(await recover(2), true);
      assert.match(store.get(item.conversationId).text, /own 1/);
      await registry.close(registry.getOwner(item.conversationId));
    });
    for (const kind of ['project-empty', 'worktree-empty', 'project-fork']) await check(kind + ' 首次落盘前不阻塞其他会话重连，拒绝无证据的空结果', async () => {
      const empty = setup(kind, []);
      let draft;
      if (kind === 'project-fork') {
        draft = await registry.openProjectSession({ workspace: empty.workspace, sessionId: empty.state.sessionId,
          readOnly: true, unflushedBranch: true });
        await registry.resume(draft.conversationId);
      } else if (kind === 'project-empty') {
        draft = await registry.openProjectSession({ workspace: empty.workspace, requestId: require('node:crypto').randomUUID() });
      } else draft = await registry.start({ id: kind, epoch: 'epoch' });
      await tick();
      const bound = registry.getOwner(draft.conversationId);
      assert.equal(bound.sessionId, empty.state.sessionId);
      const { store, recover } = recovery();
      for (let attempt = 0; attempt < 3; attempt++) assert.equal(await recover(1), true);
      assert.match(store.get(id).text, /A 319/);
      assert.equal(store.get(bound.conversationId).timeline.length, 0);
      const read = () => registry.read(bound, { type: 'get_messages' });
      const saved = empty.state;
      assert.deepEqual(await read(), { messages: [] });
      for (const change of [{ sessionFile: b.state.sessionFile }, { sessionId: peer.sessionId }, { messageCount: 1 },
        { messageCount: undefined }, { isStreaming: true }, { pendingMessageCount: 1 }, { isCompacting: true }]) {
        empty.afterMessages = () => { empty.state = { ...saved, ...change }; };
        await assert.rejects(read(), { code: 'history_unavailable' });
        empty.state = saved;
      }
      empty.afterMessages = null;
      empty.entries = messages('unexpected', 0, 2);
      await assert.rejects(read(), { code: 'history_unavailable' });
      empty.entries = [];
      empty.save();
      await assert.rejects(read(), { code: 'history_unavailable' });
      await registry.close(bound);
    });
    await check('普通会话复核与工作树隔离，无执行记录也能读取 320 条且不产生写入', async () => {
      const before = [published.length, sent.length, factories];
      const bytes = fs.readFileSync(a.state.sessionFile);
      assert.deepEqual(await request(owner, 'execution-history'), unavailable);
      const [main, worktree] = await Promise.all([current(owner), current(peer)]);
      assert.deepEqual(main.messages, previous.messages);
      assert.equal(main.truncated, false);
      assert.deepEqual(main.execution, previous.execution);
      assert.equal(main.execution.timeline.length, 240);
      assert.equal(worktree.messages.at(-1).messageId, 'W23');
      assert.deepEqual([published.length, sent.length, factories], before);
      assert.deepEqual(fs.readFileSync(a.state.sessionFile), bytes);
    });
    await check('并发结算重新核对同一原生文件不撤销消息读取，替换文件仍拒绝', async () => {
      const read = () => registry.read(owner, { type: 'get_messages' });
      const file = a.state.sessionFile, moved = path.join(root, 'original-while-reading.jsonl');
      try {
        a.afterMessages = () => a.emit({ type: 'agent_settled', bridgeRun: 1 });
        assert.equal((await read()).messages.length, 320);
        a.afterMessages = () => { fs.renameSync(file, moved); a.save(); };
        await assert.rejects(read(), { code: 'history_unavailable' });
      } finally {
        a.afterMessages = null;
        if (fs.existsSync(moved)) { fs.unlinkSync(file); fs.renameSync(moved, file); }
      }
    });
    await check('普通消息回退前后都核对原生文件和会话归属', async () => {
      const read = () => registry.read(owner, { type: 'get_messages' });
      const saved = a.state;
      try {
        assert.equal((await read()).messages.length, 320);
        for (const change of [{ sessionFile: b.state.sessionFile }, { sessionId: b.state.sessionId }]) {
          a.state = { ...saved, ...change };
          await assert.rejects(read(), { code: 'history_unavailable' });
          a.state = saved;
          a.afterMessages = () => { a.state = { ...saved, ...change }; };
          await assert.rejects(read(), { code: 'history_unavailable' });
          a.state = saved;
        }
      } finally { a.state = saved; a.afterMessages = null; }
    });
    await check('4097 个节点含兄弟分支时仍可读取完整的 320 条活动正文', async () => {
      try {
        a.entries = original.concat(messages('side', 0, 3777, 'A19'));
        a.save();
        assert.deepEqual((await current(owner)).messages, previous.messages);
      } finally { a.entries = original; a.save(); }
    });
    for (const [name, suffix, firstDifference, keepOriginal] of [
      ['原分支正常追加', messages('B', 320, 322, 'A319'), 320],
      ['前 20 条相同，第 21 条分叉', messages('B', 20, 320, 'A19'), 20],
      ['第 20 条分叉', messages('B', 19, 320, 'A18'), 19],
      ['同文不同节点', messages('B', 19, 320, 'A18', 'A'), 19],
      ['磁盘末节点与活动末节点不同', messages('B', 19, 320, 'A18'), -1, true],
    ]) await check(name, async () => {
      a.entries = original.concat(suffix);
      a.leafId = keepOriginal ? 'A319' : suffix.at(-1).id;
      a.save();
      const disk = (await request(owner, null)).body;
      const active = await current(owner);
      assert.equal(active.messages.findIndex((row, i) => row.messageId !== previous.messages[i]?.messageId), firstDifference);
      assert.equal(active.messages.at(-1).messageId, a.leafId);
      assert.equal(disk.messages.at(-1).messageId, suffix.at(-1).id);
      assert.deepEqual(active.messages, keepOriginal ? previous.messages : disk.messages);
      if (name === '同文不同节点') assert.deepEqual(active.messages.map(m => m.text), previous.messages.map(m => m.text));
    });
    await check('仅匹配活动父链的执行记录可以补充 P5，兄弟分支仍显示原生消息', async () => {
      const [user, assistant] = original.slice(-2);
      const turn = { inputId: user.id, beforeLeafId: user.parentId, leafId: assistant.id, finalResponseId: assistant.id,
        entries: [user, assistant].map(row => ({ id: row.id, role: row.message.role })),
        timing: { startedAt: 10, endedAt: 20 }, status: 'completed', tools: [] };
      assert.ok(executionStore.record(runtimeExecutionIdentity(owner), turn));
      const verified = await current(owner);
      assert.equal(verified.execution.p5.leafId, 'A319');
      assert.deepEqual(verified, (await request(owner, 'execution-history')).body);
      const priorEntries = a.entries;
      projectSaved = true;
      try {
        a.entries = original; a.save();
        const disk = (await request(owner, null)).body;
        assert.equal(disk.execution.p5.leafId, 'A319');
        assert.equal(disk.truncated, true, 'only the execution timeline is truncated');
        assert.equal(disk.messagesTruncated, false, 'GET preserves completeness of the separate message projection');
        assert.equal(disk.messagesComplete, true);
        assert.equal(verified.messagesComplete, true);
        assert.deepEqual(disk.messages, verified.messages);
      } finally { projectSaved = false; a.entries = priorEntries; a.save(); }
      const userPart = original[0].message.content[0], userText = userPart.text;
      projectSaved = true;
      try {
        userPart.text = 'x'.repeat(70000);
        a.entries = original; a.save();
        const active = await current(owner);
        const disk = (await request(owner, null)).body;
        for (const history of [active, disk]) {
          assert.equal(history.execution.p5.leafId, 'A319');
          assert.equal(history.messagesTruncated, false);
          assert.equal(history.messagesComplete, false, 'a bounded body is not full message evidence');
          assert.notEqual(history.messages[0].text, userPart.text);
        }
      } finally { userPart.text = userText; projectSaved = false; a.entries = priorEntries; a.save(); }
      const part = original[21].message.content[0], saved = part.text;
      try {
        for (const size of [49152, 49153, 52000]) {
          part.text = 'x'.repeat(size);
          const active = await current(owner);
          assert.equal(active.messages[21].text.length, size);
          assert.equal(active.messages[21].text, part.text);
        }
      } finally { part.text = saved; }
      a.leafId = 'B319';
      const sibling = await current(owner);
      assert.equal(sibling.execution.p5, undefined);
      assert.equal(sibling.messages.at(-1).messageId, 'B319');
      assert.deepEqual(await request(owner, 'execution-history'), unavailable);
    });
    await check('自动恢复与显式复核同样拒绝错误文件、运行中状态和待处理消息', async () => {
      const saved = a.state, file = saved.sessionFile, moved = path.join(root, 'original.jsonl');
      a.leafId = 'A319'; // A real matching P5 turn must be eligible in the control.
      const verify = async () => {
        const active = await current(owner);
        assert.equal(active.execution.p5.leafId, 'A319');
        assert.deepEqual(await request(owner, 'execution-history'), { status: 200, body: active });
      };
      const denied = async () => {
        for (const action of ['branch-history', 'execution-history']) {
          assert.deepEqual(await request(owner, action), unavailable, action);
        }
      };
      await verify();
      for (const change of [{ sessionFile: b.state.sessionFile }, { isStreaming: true },
        { isCompacting: true }, { pendingMessageCount: 1 }, { pendingMessageCount: undefined }]) {
        a.state = { ...saved, ...change };
        await denied();
      }
      a.state = saved;
      fs.renameSync(file, moved);
      a.save();
      await denied();
      fs.unlinkSync(file);
      fs.renameSync(moved, file);
      await verify();
      a.leafId = 'B319';
    });
    await check('无执行记录的工作树保留图片引用、工具及思考，不返回原始内容或内部定位', async () => {
      const [input, invocation, , answer] = messages('T', 0, 4);
      const imageData = Buffer.from('PRIVATE_IMAGE').toString('base64');
      input.message.content = [{ type: 'image', mimeType: 'image/png', data: imageData }];
      invocation.message.content.push({ type: 'thinking', thinking: 'working' },
        { type: 'toolCall', id: 'PRIVATE_CALL', name: 'read', arguments: { token: 'PRIVATE_TOKEN' } });
      const result = { type: 'message', id: 'T2', parentId: 'T1', message: { role: 'toolResult',
        toolCallId: 'PRIVATE_CALL', toolName: 'read', isError: false, details: { path: 'PRIVATE_PATH' },
        content: [{ type: 'text', text: 'PRIVATE_OUTPUT' }] } };
      b.entries = [input, invocation, result, answer];
      b.leafId = answer.id;
      b.save();
      const body = await current(peer);
      const disk = (await request(peer, null)).body;
      assert.deepEqual(body.messages, disk.messages);
      assert.deepEqual(body.execution, disk.execution);
      assert.deepEqual(body.toolSummary, disk.toolSummary);
      assert.equal(body.messages[0].imageRefs[0].digest.length, 64);
      assert.equal(body.toolSummary.items[0].status, 'completed');
      assert.equal(body.toolSummary.items[0].messagePosition, 2);
      assert.ok(body.execution.timeline.some(row => row.kind === 'thinking'));
      assert.ok(body.execution.timeline.some(row => row.kind === 'tools' && row.tools[0].name === 'read'));
      assert.doesNotMatch(JSON.stringify(body), /PRIVATE_|sessionFile|sessionLocator|sessionIdentity|private-session|leafId|parentId/);
      assert.ok(!JSON.stringify(body).includes(imageData));
      assert.ok(!JSON.stringify(body).includes(path.basename(root)));
    });
    await check('旧 owner、混用工作树、活动节点缺失或父链不可信均拒绝，磁盘仍可独立读取', async () => {
      for (const key of Object.keys(owner)) assert.deepEqual(await request({ ...owner, [key]: 'foreign' }), unavailable);
      assert.deepEqual(await request({ ...owner, workspaceId: peer.workspaceId }), unavailable);
      assert.deepEqual(await request({ ...owner, path: a.state.sessionFile }), unavailable);
      const saved = a.entries;
      for (const leafId of [null, undefined, 'missing']) {
        a.leafId = leafId;
        assert.deepEqual(await request(owner), unavailable);
      }
      a.leafId = 'B319';
      for (const entries of [saved.slice(1), [...saved, saved[0]], messages('B', 0, RUNTIME_HISTORY_LIMITS.entries + 1)]) {
        a.entries = entries;
        assert.deepEqual(await request(owner), unavailable);
      }
      a.entries = saved;
      assert.equal((await request(owner, null)).status, 200);
      await current(owner);
    });
    await check('首次状态缺证据和复读时原生状态或末节点改变均不可用', async () => {
      for (const changed of [{ isStreaming: true }, { isCompacting: true }, { pendingMessageCount: 1 },
        { pendingMessageCount: undefined }, { sessionId: peer.sessionId }, { sessionFile: b.state.sessionFile }]) {
        const saved = a.state;
        a.state = { ...saved, ...changed };
        assert.deepEqual(await request(owner), unavailable);
        a.state = saved;
        a.onRead = () => { a.state = { ...saved, ...changed }; };
        assert.deepEqual(await request(owner), unavailable);
        a.state = saved;
        a.onRead = null;
      }
      a.onRead = () => { a.leafId = 'A319'; };
      assert.deepEqual(await request(owner), unavailable);
      a.onRead = () => { throw Error('PRIVATE_RPC_ERROR'); };
      assert.deepEqual(await request(owner), unavailable);
      a.onRead = null;
      assert.equal((await current(owner)).messages.at(-1).messageId, 'A319');
    });
    await check('旧版 Pi 复读全树须保持内容一致，不接受同 ID 被改写的历史', async () => {
      b.repeatTree = true;
      const saved = b.entries;
      await current(peer);
      b.onRead = () => {
        const answer = saved.at(-1);
        b.entries = [...saved.slice(0, -1), { ...answer, message: { ...answer.message, content: [{ type: 'text', text: 'changed' }] } }];
      };
      assert.deepEqual(await request(peer), unavailable);
      b.entries = saved;
      b.repeatTree = false;
      b.onRead = null;
    });
    await check('原生消息字段形状异常不能把原始对象夹带到只读响应', async () => {
      const [user] = b.entries;
      const timestamp = user.timestamp;
      for (const value of [{ payload: 'PRIVATE_OBJECT' }, 'C:/PRIVATE/2024-01-01', '2026-01-01 (PRIVATE_PAYLOAD)']) {
        user.timestamp = value;
        assert.deepEqual(await request(peer), unavailable);
      }
      user.timestamp = timestamp;
    });
    await check('慢读期间游标、修订或分支改变拒绝旧结果，其他会话和新请求不被阻塞', async () => {
      await invalidateDuringRead(owner, async () => {
        a.emit({ type: 'message_update', bridgeRun: 1 });
        const [first, second] = await Promise.all([current(peer), current(owner)]);
        assert.equal(first.messages.at(-1).messageId, 'T3');
        assert.equal(second.messages.at(-1).messageId, 'A319');
      });
      await invalidateDuringRead(owner, () => registry.focus(owner));
      await invalidateDuringRead(owner, () => a.emit({ type: 'execution_branch', bridgeRun: 1 }));
      assert.equal((await current(owner)).branchEpoch, 1);
    });
    await check('工作区复验失败或绑定文件在读取中被替换，拒绝已捕获的父链', async () => {
      let validations = 0;
      a.validate = () => { if (++validations === 2) throw Error('PRIVATE_WORKSPACE_ERROR'); };
      assert.deepEqual(await request(owner), unavailable);
      assert.equal(validations, 2);
      a.validate = null;
      const originalFile = a.state.sessionFile, moved = path.join(root, 'saved.jsonl');
      await invalidateDuringRead(owner, () => {
        fs.renameSync(originalFile, moved);
        a.save();
      });
      fs.unlinkSync(originalFile);
      fs.renameSync(moved, originalFile);
      await current(owner);
    });
    await check('超预算文件在请求原生整树前拒绝，恢复后可显式重试', async () => {
      let reads = 0;
      a.onRead = () => reads++;
      fs.truncateSync(a.state.sessionFile, RUNTIME_HISTORY_LIMITS.bytes + 1);
      assert.deepEqual(await request(owner), unavailable);
      assert.equal(reads, 0);
      a.save();
      a.validate = () => { fs.truncateSync(a.state.sessionFile, RUNTIME_HISTORY_LIMITS.bytes + 1); };
      assert.deepEqual(await request(owner), unavailable);
      assert.equal(reads, 0, 'the budget must still hold after awaiting workspace validation');
      a.validate = null;
      a.save();
      await current(owner);
      assert.equal(reads, 1);
      a.onRead = null;
    });
    await check('适配器未执行原生状态复核时，即使给出父链也拒绝采纳', async () => {
      b.ignoreOptions = true;
      assert.deepEqual(await request(peer), unavailable);
      b.ignoreOptions = false;
      await current(peer);
    });
    await check('运行中或队列仍待处理时保留独立只读快照，结算后可复核', async () => {
      a.emit({ type: 'agent_start', bridgeRun: 1 });
      assert.deepEqual(await request(owner), unavailable);
      assert.equal((await request(owner, null)).status, 200);
      a.emit({ type: 'queue_update', count: 1, bridgeRun: 1 });
      a.emit({ type: 'agent_settled', bridgeRun: 1 });
      await tick();
      assert.deepEqual(await request(owner), unavailable);
      a.emit({ type: 'queue_update', count: 0, bridgeRun: 1 });
      await current(owner);
    });
    await check('关闭、恢复跨代拒绝晚到请求，休眠复核不启动实例', async () => {
      await invalidateDuringRead(owner, async () => {
        await registry.close(owner);
        const count = factories;
        assert.deepEqual(await request(owner), unavailable);
        assert.equal(factories, count);
        await registry.resume(id);
        await tick();
        const next = registry.getOwner(id);
        assert.notEqual(next.runtimeGeneration, owner.runtimeGeneration);
        assert.equal((await current(next)).branchEpoch, 0);
      });
      assert.deepEqual(await request(owner), unavailable);
    });
  } finally { await registry.dispose(); }
};
