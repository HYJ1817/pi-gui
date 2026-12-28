/* tests/runtime-draft.cjs
 * Z5-1: Runtime 草稿适配器单元测试
 */

const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toasts"></div></body></html>', { url: 'http://127.0.0.1/' });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;

  const {
    RUNTIME_DRAFT_PREFIX,
    DRAFT_MAX_CHARS,
    DRAFT_SAVE_DEBOUNCE_MS,
    extractStableLocator,
    runtimeDraftKey,
    sameStableLocator,
    saveRuntimeDraft,
    restoreRuntimeDraft,
    clearRuntimeDraft,
    createRuntimeDraftCoordinator,
  } = await import('../public/runtime-draft.js');

  /* ---- 1. extractStableLocator 身份提取 ---- */
  const validOwner = {
    backendInstance: 'backend-1',
    projectId: 'proj-1',
    repoId: 'repo-1',
    workspaceId: 'ws-1',
    workspaceEpoch: 'epoch-1',
    conversationId: 'conv-1',
    runtimeId: 'rt-1',
    runtimeGeneration: 'g-1',
    sessionId: 'native-1',
  };
  const validItem = {
    conversationId: 'conv-1',
    nativeSessionId: 'native-1',
    workspace: { projectId: 'proj-1', workspaceId: 'ws-1', workspaceEpoch: 'epoch-1' },
    owner: validOwner,
  };

  {
    const { syncApprovalNotice } = await import('../public/runtime-draft.js');
    const record = { item: { ...validItem, kind: 'project' }, owner: validOwner,
      approvals: [{ id: 'private-id', title: 'private-approval' }] };
    syncApprovalNotice(record, validOwner.backendInstance);
    assert.equal(localStorage.length, 1);
    assert.ok(!localStorage.getItem(localStorage.key(0)).includes('private'));
    const reopened = { item: { ...record.item, owner: null }, owner: null, approvals: [] };
    syncApprovalNotice(reopened, validOwner.backendInstance, { snapshot: true });
    assert.ok(!reopened.approvalInvalidated);
    syncApprovalNotice({ ...reopened, item: { ...reopened.item, nativeSessionId: 'another' } }, 'next', { snapshot: true });
    assert.equal(localStorage.length, 1);
    syncApprovalNotice(reopened, 'next', { snapshot: true });
    ok('冷重启只提示同一会话之前的审批已失效，不还原审批', reopened.approvalInvalidated && !reopened.approvals.length);
    assert.equal(localStorage.length, 0);
    syncApprovalNotice(record, validOwner.backendInstance);
    record.approvals = [];
    syncApprovalNotice(record, validOwner.backendInstance);
    assert.equal(localStorage.length, 0, 'resolved approvals do not leave a restart marker');
  }
  {
    const { syncApprovalNotice } = await import('../public/runtime-draft.js');
    const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame, respondToRuntimeApproval,
      setRuntimeApprovalObserver } = await import('../public/runtime-state.js');
    setRuntimeApprovalObserver(syncApprovalNotice);
    const stale = [];
    for (const action of ['deadline', 'close', 'snapshot', 'answered']) {
      const owner = { ...validOwner, conversationId: action, backendInstance: 'backend-' + action };
      const row = { ...validItem, conversationId: action, owner, kind: 'project', lifecycle: 'ready', revision: 1 };
      const dormant = { ...row, owner: null, lifecycle: 'dormant', revision: 2 };
      const seed = (backendInstance, item) => seedRuntimeSnapshot({ backendInstance, items: [item] });
      seed(owner.backendInstance, row);
      const deadline = Date.now() + 60000;
      assert.ok(observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: 1,
        event: { type: 'extension_ui_request', method: 'confirm', id: 'pending', approvalDeadline: deadline } }));
      assert.equal(localStorage.length, 1);
      if (action === 'deadline') {
        const now = Date.now;
        try {
          Date.now = () => deadline;
          assert.equal(await respondToRuntimeApproval(owner, runtimeStore.get(action).approvals[0],
            () => assert.fail('expired approval must not be sent')), null);
        } finally { Date.now = now; }
        assert.equal(runtimeStore.get(action).approvalInvalidated, true, 'deadline at click time leaves a notice');
      } else if (action === 'answered') {
        const record = runtimeStore.get(action);
        const old = { ...record.approvals[0] };
        await respondToRuntimeApproval(owner, record.approvals[0], async () => ({ ok: true }));
        assert.equal(localStorage.length, 0);
        runtimeStore.reconcileApprovals(owner, [old], record.cursor);
        assert.equal(record.approvals.length, 0, 'a delayed events read cannot revive an answered approval');
        assert.equal(localStorage.length, 0);
        assert.ok(observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: 2,
          event: { ...old, type: 'extension_ui_request', approvalDeadline: deadline + 1 } }));
        assert.equal(record.approvals.length, 1, 'a later request may reuse the same ID');
        await respondToRuntimeApproval(owner, record.approvals[0], async () => ({ ok: true }));
      } else if (action === 'close') {
        assert.ok(observeRuntimeFrame({ type: 'runtime_closed', backendInstance: owner.backendInstance,
          conversationId: action, owner, item: dormant }));
      } else seed(owner.backendInstance, dormant);
      assert.equal(runtimeStore.get(action).approvals.length, 0);
      if (localStorage.length) stale.push(action);
      localStorage.clear();
    }
    assert.deepEqual(stale, [], 'expiration and confirmed closure clear the restart marker');
  }
  {
    const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame,
      respondToRuntimeApproval } = await import('../public/runtime-state.js');
    const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
    const id = 'delayed-recovery';
    const owner = { ...validOwner, conversationId: id, backendInstance: 'before-restart' };
    const row = { ...validItem, conversationId: id, owner, kind: 'project', lifecycle: 'ready', revision: 1 };
    seedRuntimeSnapshot({ backendInstance: owner.backendInstance, items: [row] });
    const record = runtimeStore.get(id);
    const frame = (eventSequence, event) => ({ type: 'runtime_event', owner, eventSequence, event });
    const a = { type: 'extension_ui_request', method: 'confirm', id: 'A', approvalDeadline: Date.now() + 60000 };
    const c = { ...a, id: 'C' };
    const reply = Promise.withResolvers();
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    const recover = createRuntimeRecovery({ store: runtimeStore, observe: observeRuntimeFrame,
      read(request) { started.resolve(request); return response.promise; } });
    try {
      assert.ok(observeRuntimeFrame(frame(1, a)));
      const answering = respondToRuntimeApproval(owner, record.approvals[0], () => reply.promise);
      const recovering = recover.one(id, owner);
      assert.deepEqual(await started.promise, { action: 'events', owner, cursor: 1 });
      const delayed = { ok: true, owner, cursor: 2, events: [frame(2, c)], approvals: [a, c] };
      reply.resolve({ ok: true });
      await answering;
      assert.equal(localStorage.length, 0);
      response.resolve(delayed);
      assert.equal(await recovering, true);
      assert.deepEqual(record.approvals.map(item => item.id), ['C'], 'replay must not revive answered A');
      assert.deepEqual([...record.approvalTimers.keys()], ['C']);
      assert.equal(localStorage.length, 1);
      await respondToRuntimeApproval(owner, record.approvals[0], async () => ({ ok: true }));
      assert.equal(record.approvals.length, 0);
      assert.equal(record.approvalTimers.size, 0);
      assert.equal(localStorage.length, 0);
      seedRuntimeSnapshot({ backendInstance: 'after-restart', items: [{ ...row, owner: null, lifecycle: 'dormant' }] });
      ok('跨游标恢复只保留未答复审批，重启无误报', !runtimeStore.get(id).approvalInvalidated);
    } finally {
      for (const { timer } of record.approvalTimers.values()) clearTimeout(timer);
    }
  }
  const loc = extractStableLocator(validItem, validOwner);
  ok('提取完整稳定 locator', loc && loc.projectId === 'proj-1' && loc.workspaceId === 'ws-1'
    && loc.workspaceEpoch === 'epoch-1' && loc.conversationId === 'conv-1' && loc.nativeSessionId === 'native-1');

  // 身份冲突：item.nativeSessionId !== owner.sessionId
  const conflictItem = { ...validItem, nativeSessionId: 'native-conflict' };
  ok('nativeSessionId 冲突时返回 null', extractStableLocator(conflictItem, validOwner) === null);
  ok('workspace 字段与 owner 冲突时返回 null', extractStableLocator({ ...validItem, workspace: { ...validItem.workspace, projectId: 'proj-diff' } }, validOwner) === null);

  // 缺少字段
  ok('缺少 projectId 返回 null', extractStableLocator({ ...validItem, workspace: { ...validItem.workspace, projectId: '' } }, { ...validOwner, projectId: '' }) === null);
  ok('缺少 workspaceId 返回 null', extractStableLocator({ ...validItem, workspace: { ...validItem.workspace, workspaceId: null } }, { ...validOwner, workspaceId: null }) === null);
  ok('缺少 workspaceEpoch 返回 null', extractStableLocator({ ...validItem, workspace: { ...validItem.workspace, workspaceEpoch: '   ' } }, { ...validOwner, workspaceEpoch: '' }) === null);
  ok('缺少 conversationId 返回 null', extractStableLocator({ ...validItem, conversationId: '' }, { ...validOwner, conversationId: '' }) === null);
  ok('缺少 nativeSessionId 返回 null', extractStableLocator({ ...validItem, nativeSessionId: null }, { ...validOwner, sessionId: null }) === null);

  // 只有 item.nativeSessionId（如 dormant 会话）
  const dormantItem = { ...validItem, owner: null };
  const dormantLoc = extractStableLocator(dormantItem, null);
  ok('dormant 会话提取 nativeSessionId', dormantLoc && dormantLoc.nativeSessionId === 'native-1');

  // 超长非法字段（防注入）
  const hugeField = 'x'.repeat(513);
  ok('超过 512 字符的非法身份返回 null', extractStableLocator({ ...validItem, conversationId: hugeField }, null) === null);

  /* ---- 2. runtimeDraftKey 生成 ---- */
  const key1 = runtimeDraftKey(loc);
  ok('生成合规 key 前缀与结构', key1 === 'pi-gui.draft.v1:runtime:proj-1:ws-1:epoch-1:conv-1:native-1');
  ok('无效 locator 返回 null', runtimeDraftKey(null) === null);
  ok('部分空字段 locator 返回 null', runtimeDraftKey({ ...loc, nativeSessionId: '' }) === null);

  // 编码特殊字符
  const specialLoc = {
    projectId: 'p/1:special',
    workspaceId: 'w 1',
    workspaceEpoch: 'e#1',
    conversationId: 'c?1',
    nativeSessionId: 's&1',
  };
  const keySpecial = runtimeDraftKey(specialLoc);
  ok('特殊字符安全 encodeURIComponent 编码', keySpecial === 'pi-gui.draft.v1:runtime:p%2F1%3Aspecial:w%201:e%231:c%3F1:s%261');

  /* ---- 3. sameStableLocator 比较 ---- */
  ok('相同 locator 判定一致', sameStableLocator(loc, { ...loc }));
  ok('nativeSessionId 不同判定不一致', !sameStableLocator(loc, { ...loc, nativeSessionId: 'native-2' }));
  ok('workspaceEpoch 不同判定不一致', !sameStableLocator(loc, { ...loc, workspaceEpoch: 'epoch-2' }));
  ok('conversationId 不同判定不一致', !sameStableLocator(loc, { ...loc, conversationId: 'conv-2' }));

  /* ---- 4. 保存与恢复 ---- */
  localStorage.clear();
  const testKey = runtimeDraftKey(loc);

  // 4.1 正常纯文本
  const res1 = saveRuntimeDraft(testKey, 'hello runtime draft');
  ok('正常保存返回 saved', res1.status === 'saved' && res1.text === 'hello runtime draft');
  const restored1 = restoreRuntimeDraft(testKey);
  ok('正常恢复纯文本', restored1 === 'hello runtime draft');

  // 4.2 空文本清除持久副本
  const resEmpty = saveRuntimeDraft(testKey, '   ');
  ok('空文本返回 empty', resEmpty.status === 'empty');
  ok('空文本后持久副本已清除', restoreRuntimeDraft(testKey) === '');

  // 4.3 边界测试：恰好上限
  const textAtLimit = 'A'.repeat(DRAFT_MAX_CHARS);
  const resAtLimit = saveRuntimeDraft(testKey, textAtLimit);
  ok('达到上限仍可正常保存', resAtLimit.status === 'saved');
  ok('达到上限仍可完整恢复', restoreRuntimeDraft(testKey) === textAtLimit);

  // 4.4 超出上限一个 UTF-16 码元
  const text20001 = 'B'.repeat(DRAFT_MAX_CHARS + 1);
  const res20001 = saveRuntimeDraft(testKey, text20001);
  ok('超限返回 exceeded', res20001.status === 'exceeded' && res20001.notice.includes('超过本地恢复上限'));
  ok('超限保留内存完整文本', res20001.text === text20001);
  ok('超限清除了持久副本防止旧稿残留', restoreRuntimeDraft(testKey) === '');

  // 4.5 缩短文本后重新保存
  const resShortened = saveRuntimeDraft(testKey, 'recovered short text');
  ok('超限后缩短可重新保存', resShortened.status === 'saved');
  ok('缩短后恢复正常', restoreRuntimeDraft(testKey) === 'recovered short text');

  // 4.6 无 key 保存（unbound）
  const resUnbound = saveRuntimeDraft(null, 'unbound draft');
  ok('无 key 保存返回 unbound', resUnbound.status === 'unbound' && resUnbound.text === 'unbound draft');

  /* ---- 5. clearRuntimeDraft 条件清理 ---- */
  const resCond = clearRuntimeDraft(testKey, 'mismatch text');
  ok('文本不匹配时拒绝清除', resCond === false);
  ok('拒绝清除后草稿仍在', restoreRuntimeDraft(testKey) === 'recovered short text');

  const resCondOk = clearRuntimeDraft(testKey, 'recovered short text');
  ok('文本匹配时成功清除', resCondOk === true);
  ok('清除后草稿为空', restoreRuntimeDraft(testKey) === '');

  /* ---- 6. 异常与降级 ---- */
  // 6.1 损坏的 JSON 格式
  localStorage.setItem(testKey, '{ invalid json');
  ok('损坏 JSON 恢复为空字符串且不抛错', restoreRuntimeDraft(testKey) === '');

  // 6.2 异常的超大文本存储在 localStorage（外部篡改）
  localStorage.setItem(testKey, JSON.stringify({ v: 1, text: 'X'.repeat(DRAFT_MAX_CHARS + 1), at: Date.now() }));
  ok('恢复时若发现超长文本拒绝恢复并清除', restoreRuntimeDraft(testKey) === '');

  /* ---- 7. createRuntimeDraftCoordinator 防抖与生命周期 ---- */
  const statusEvents = [];
  const coord = createRuntimeDraftCoordinator({
    onStatus: (k, s) => { statusEvents.push({ k, s }); },
  });

  coord.schedule(testKey, 'scheduled text');
  ok('调度后尚未触发 flush', statusEvents.length === 0);
  await new Promise(r => setTimeout(r, DRAFT_SAVE_DEBOUNCE_MS + 50));
  ok('防抖时间到达后触发保存', statusEvents.length === 1 && statusEvents[0].s.status === 'saved');
  ok('恢复防抖保存文本', restoreRuntimeDraft(testKey) === 'scheduled text');

  statusEvents.length = 0;
  coord.schedule(testKey, 'flush text');
  const flushed = coord.flush();
  ok('flush 立即同步保存', flushed && flushed.status === 'saved');
  ok('恢复 flush 文本', restoreRuntimeDraft(testKey) === 'flush text');
  ok('flush 后 pending 已清空', coord.flush() === null);

  coord.dispose();

  const { runtimePromptId, markPendingRun, settlePendingRun, interruptedRuns } = await import('../public/runtime-draft.js');
  const beforeReview = restoreRuntimeDraft(runtimeDraftKey(loc));
  const old = { item: { ...validItem, kind: 'project' }, owner: validOwner };
  const peer = { ...old, item: { ...old.item, workspace: { ...old.item.workspace, workspaceEpoch: 'other' } }, owner: null };
  const dormant = { item: old.item, owner: null };
  const next = { ...old, owner: { ...validOwner, backendInstance: 'backend-2' } };
  {
    const { createRuntimeStore } = await import('../public/runtime-store.js');
    const { syncApprovalNotice, showRecoveryNotice, savedRuntimeInputs } = await import('../public/runtime-draft.js');
    const row = { ...old.item, owner: null, lifecycle: 'dormant', activity: 'idle', focused: false };
    const reopen = (item = row) => {
      const store = createRuntimeStore({ onApprovalsReconciled: (r, options) =>
        syncApprovalNotice(r, store.backendInstance(), options) });
      store.seed({ backendInstance: 'backend-2', items: [item] });
      return store.get(row.conversationId);
    };
    const toasts = document.querySelector('#toasts');
    const id = runtimePromptId();
    assert.ok(markPendingRun(old, 'secret question', id));
    assert.ok(markPendingRun(old, 'secret follow-up', id));
    syncApprovalNotice({ ...old, approvals: [{ id: 'private' }] }, 'backend-1');
    assert.equal(reopen().approvalInvalidated, true);
    const other = reopen({ ...row, nativeSessionId: 'other' });
    showRecoveryNotice(other);
    assert.equal(toasts.textContent, '');
    assert.ok(!other.approvalInvalidated);
    const reopened = reopen();
    showRecoveryNotice(reopened);
    showRecoveryNotice(reopen());
    assert.equal(toasts.querySelectorAll('.ui4-feedback-toast').length, 1, 'replacement record cannot duplicate the recovery notice');
    ok('后台会话连续冷启动后首次打开仍提示审批失效', reopened.approvalInvalidated && !reopened.approvals.length);
    ok('仅在打开相应会话时提示复制暂存输入，不泄露正文', /复制暂存输入/.test(toasts.textContent)
      && !/secret|private/.test(toasts.textContent));
    assert.equal(savedRuntimeInputs(reopened, 'backend-2'), 'secret question\n\nsecret follow-up');
    assert.equal(reopened.draft, '');
    assert.ok(!reopen().approvalInvalidated, 'opening consumes only the previous approval marker');
    settlePendingRun(old, id);
    toasts.replaceChildren();
    const mounted = { ...old, item: { ...old.item, focused: true }, approvals: [] };
    syncApprovalNotice(mounted, 'backend-1', { snapshot: true });
    showRecoveryNotice(mounted);
    assert.ok(markPendingRun(mounted, 'warm follow-up', id));
    mounted.owner = null;
    mounted.item = { ...row, focused: true };
    syncApprovalNotice(mounted, 'backend-2', { snapshot: true });
    showRecoveryNotice(mounted);
    ok('已打开的会话在后端换代后无需重新打开即可看到提示', /复制暂存输入/.test(toasts.textContent));
    toasts.replaceChildren();
    showRecoveryNotice(mounted);
    assert.equal(toasts.textContent, '');
    settlePendingRun(old, id);
    toasts.replaceChildren();
  }
  {
    const { writeRuntimeText, watchSubmittedPrompt } = await import('../public/runtime-draft.js');
    const lease = { current: () => true, promptId: runtimePromptId() };
    const prior = runtimePromptId(), original = 'a'.repeat(70000);
    assert.ok(markPendingRun(old, 'b'.repeat(70000), prior));
    const record = { ...old, draft: original, draftRevision: 0 };
    let warnings = 0;
    const finish = watchSubmittedPrompt(record, original, lease, () => warnings++);
    writeRuntimeText(record, 'newer');
    assert.equal(warnings, 0, 'an older request cannot exhaust the next backup');
    writeRuntimeText(record, 'newer still');
    assert.equal(warnings, 0);
    assert.deepEqual(interruptedRuns(dormant, 'backend-2').texts.map(t => t.length), [70000,70000]);
    settlePendingRun(old, prior);
    assert.equal(finish('rejected'), true);
    assert.deepEqual(interruptedRuns(dormant, 'backend-2').texts, [original]);
    settlePendingRun(old, lease.promptId);
    for (const fault of ['getItem', 'setItem']) {
      assert.ok(markPendingRun(old, 'retained copy', prior));
      const method = dom.window.Storage.prototype[fault];
      const copy = watchSubmittedPrompt(record, record.draft, lease, () => warnings++);
      warnings = 0;
      let result;
      try {
        dom.window.Storage.prototype[fault] = function(key, ...args) {
          if (key.endsWith(':unsettled')) throw new dom.window.DOMException('storage unavailable', 'SecurityError');
          return method.call(this, key, ...args);
        };
        writeRuntimeText(record, 'later ' + fault);
        result = copy('rejected');
      } finally { dom.window.Storage.prototype[fault] = method; }
      assert.deepEqual(interruptedRuns(dormant, 'backend-2').texts, ['retained copy'], fault);
      assert.equal(warnings, 1);
      assert.equal(result, false);
      settlePendingRun(old, prior);
    }
  }
  ok('D4-1: save an unflushed prompt and queued text separately from the active draft',
    markPendingRun(old, 'first input') && markPendingRun(old, 'queued one') && markPendingRun(old, 'queued two'));
  ok('D4-1: same backend and different workspaces never see a recovery card',
    !interruptedRuns(old, 'backend-1') && !interruptedRuns(peer, 'backend-2'));
  for (const stopped of [dormant, { ...old, item: { ...old.item, lifecycle: 'error' } },
    { ...old, owner: { ...old.owner, runtimeGeneration: 'next' } },
    { ...old, owner: { ...old.owner, runtimeId: 'replacement' } }]) {
    assert.deepEqual(interruptedRuns(stopped, 'backend-1')?.texts, ['first input', 'queued one', 'queued two']);
  }
  const recovered = interruptedRuns(dormant, 'backend-2');
  assert.deepEqual(recovered.texts, ['first input', 'queued one', 'queued two']);
  ok('D4-1: an expired backend only offers text; no new composer draft or executable receipt',
    restoreRuntimeDraft(runtimeDraftKey(loc)) === beforeReview && !JSON.stringify(recovered).includes('extension_ui_response'));
  markPendingRun(next, 'other run');
  settlePendingRun(next);
  assert.deepEqual(interruptedRuns(dormant, 'backend-3')?.texts, recovered.texts);
  const added = runtimePromptId();
  assert.ok(markPendingRun(next, 'new-after-review', added));
  const get = dom.window.Storage.prototype.getItem;
  try {
    dom.window.Storage.prototype.getItem = function(key) {
      if (key === recovered.key) throw new dom.window.DOMException('unavailable', 'SecurityError');
      return get.call(this, key);
    };
    assert.equal(interruptedRuns(dormant, 'backend-2'), null);
  } finally { dom.window.Storage.prototype.getItem = get; }
  assert.deepEqual(interruptedRuns(dormant, 'backend-2').texts, [...recovered.texts, 'new-after-review']);
  settlePendingRun(old);
  assert.deepEqual(interruptedRuns(dormant, 'backend-2').texts, ['new-after-review']);
  settlePendingRun(next, added);
  ok('D4-1: a matching settlement clears only the exact pending run', !interruptedRuns(dormant, 'backend-2'));
  markPendingRun(old);
  ok('D4-1: a pending approval leaves a notice but no approval payload', interruptedRuns(dormant, 'backend-2')?.texts.length === 0);
  settlePendingRun(old);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true,
      value: { getRandomValues: dom.window.crypto.getRandomValues.bind(dom.window.crypto) } });
    const a = runtimePromptId(), b = runtimePromptId();
    const { executionSubmission } = await import('../server/execution-timeline.js');
    ok('D4-1: LAN HTTP produces two distinct IDs accepted by executionSubmission without randomUUID',
      a !== b && [a, b].every(id => executionSubmission({ type: 'prompt', id })?.id === id));
    assert.ok(markPendingRun(old, 'earlier', a) && markPendingRun(old, 'next', b) && markPendingRun(old, 'follow-up', b));
    settlePendingRun(old, a);
    settlePendingRun(old); // Untagged legacy settlements cannot consume tagged rows.
    assert.deepEqual(interruptedRuns(dormant, 'backend-2').texts, ['next', 'follow-up']);
    settlePendingRun(old, b);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
    else delete globalThis.crypto;
  }
  ok('D4-1: settlement retires a temporary marker without waiting for a restart', !interruptedRuns(dormant, 'backend-2'));
  ok('D4-1: an interrupted unbound or oversize send is not truncated into recovery', !markPendingRun(old, 'z'.repeat(DRAFT_MAX_CHARS + 1)) && !markPendingRun(dormant, 'other'));


  {
    const { projectRuntimeDraftKey, pendingProjectDraftSend, reconcileFirstSend, savedRuntimeInputs } = await import('../public/runtime-draft.js');
    const a = { ...validItem, kind:'project', conversationId:'a'.repeat(36), provisional:true, projectDraft:true };
    const b = { ...a, conversationId:'b'.repeat(36) };
    const shared = RUNTIME_DRAFT_PREFIX + 'new-project:ws-1:epoch-1';
    const native = runtimeDraftKey(extractStableLocator(a,null));
    const record = {item:a,owner:null};
    saveRuntimeDraft(shared, 'old first');
    saveRuntimeDraft(shared + ':first-send',a.conversationId);
    reconcileFirstSend(record);
    assert.equal(restoreRuntimeDraft(projectRuntimeDraftKey(a)), 'old first');
    assert.equal(pendingProjectDraftSend(a), a.conversationId);
    reconcileFirstSend(record);
    assert.equal(pendingProjectDraftSend(a),a.conversationId);
    saveRuntimeDraft(projectRuntimeDraftKey(b),'B only');
    Object.assign(a,{projectDraft:false,provisional:false});
    saveRuntimeDraft(native,'A new');
    reconcileFirstSend(record);
    assert.equal(savedRuntimeInputs(record,'backend-2'),'old first');
    assert.equal(restoreRuntimeDraft(native),'A new');
    ok('legacy promotion with two distinct drafts keeps both and isolates B',restoreRuntimeDraft(projectRuntimeDraftKey(b))==='B only');
  }
  // Keep the v1 multi-row fixture explicit. New appends get separate slots
  // and must coexist with (and never rewrite) these old arrays.
  const inputSlots = key => Object.keys(localStorage).filter(name => name.startsWith(key + ':input:')).sort();
  function legacyRow({ owner }, id, ...texts) {
    const { backendInstance: backend, runtimeId, runtimeGeneration } = owner;
    return { backend, writer: JSON.stringify([backend, runtimeId, runtimeGeneration, id]), texts, interrupted: false };
  }
  {
    const { captureRecoveredInputs, discardRecoveredInputs, recoveredInputTexts } = await import('../public/runtime-draft.js');
    const failures = [];
    for (const branch of ['remove', 'set']) for (const race of ['append-row', 'same-writer']) {
      const id = 'b1-' + branch + '-' + race;
      const origin = { item: { ...validItem, kind: 'project', conversationId: id }, owner: { ...validOwner, conversationId: id } };
      const record = { ...origin, owner: { ...origin.owner, backendInstance: 'b1-new' } };
      const scope = runtimeDraftKey(extractStableLocator(origin.item, origin.owner)) + ':unsettled';
      const rows = [legacyRow(origin, 'old', 'B1_OLD_INPUT')];
      if (branch === 'set') rows.push(legacyRow(record, 'live', 'LIVE_PENDING_KEEP'));
      localStorage.setItem(scope, JSON.stringify(rows));
      const snapshot = captureRecoveredInputs(record, 'b1-new');
      const methods = Object.fromEntries(['setItem', 'removeItem'].map(method => [method, dom.window.Storage.prototype[method]]));
      let injected = false, journalWrites = 0, result;
      const append = () => {
        if (injected) return;
        injected = true;
        const rows = JSON.parse(localStorage.getItem(scope));
        if (race === 'same-writer') rows[0].texts.push('CONCURRENT_INPUT_KEEP');
        else rows.push({ backend: origin.owner.backendInstance, writer: 'concurrent-writer', texts: ['CONCURRENT_INPUT_KEEP'], interrupted: false });
        methods.setItem.call(localStorage, scope, JSON.stringify(rows));
      };
      try {
        dom.window.Storage.prototype.setItem = function(k, value) {
          if (k === scope || k.startsWith(scope + ':discarded:')) append();
          if (k === scope) journalWrites++;
          return methods.setItem.call(this, k, value);
        };
        dom.window.Storage.prototype.removeItem = function(k) {
          if (k === scope) { append(); journalWrites++; }
          return methods.removeItem.call(this, k);
        };
        result = discardRecoveredInputs(record, 'b1-new', snapshot);
      } finally { Object.assign(dom.window.Storage.prototype, methods); }
      const stored = JSON.parse(localStorage.getItem(scope) || '[]').flatMap(row => row.texts);
      const visible = recoveredInputTexts(record, 'b1-new');
      const retained = injected && stored.includes('CONCURRENT_INPUT_KEEP') && visible.includes('CONCURRENT_INPUT_KEEP');
      if (!retained || journalWrites || result !== 'discarded') failures.push(branch + '/' + race);
      if (retained) assert.deepEqual(visible, race === 'same-writer' ? ['B1_OLD_INPUT', 'CONCURRENT_INPUT_KEEP'] : ['CONCURRENT_INPUT_KEEP']);
      if (branch === 'set') assert.ok(stored.includes('LIVE_PENDING_KEEP'), 'new pending must survive discard');
    }
    assert.deepEqual(failures, [], 'B1: discard must never overwrite a concurrent input at either former journal mutation');
    ok('B1 最后检查→写入的 remove/set 两分支与同 writer 追加均不覆盖输入', true);
  }
  {
    const { captureRecoveredInputs, discardRecoveredInputs, recoveredInputTexts, interruptPendingRun } = await import('../public/runtime-draft.js');
    ok('暂存输入提供独立的快照丢弃入口', typeof captureRecoveredInputs === 'function' && typeof discardRecoveredInputs === 'function');
    const origin = { item: { ...validItem, kind: 'project', conversationId: 'discard', nativeSessionId: 'discard-native' },
      owner: { ...validOwner, conversationId: 'discard', sessionId: 'discard-native' } };
    const record = { ...origin, owner: { ...origin.owner, backendInstance: 'backend-new' } };
    const other = { item: { ...origin.item, conversationId: 'discard-other' },
      owner: { ...origin.owner, conversationId: 'discard-other' } };
    const key = runtimeDraftKey(extractStableLocator(record.item, record.owner));
    const scope = key + ':unsettled';
    saveRuntimeDraft(key, 'composer draft');
    assert.ok(markPendingRun(other, 'other session', 'other'));
    for (const race of ['none', 'append', 'same-text-writer', 'same-writer', 'backend', 'scope', 'get', 'set', 'remove', 'interleaved']) {
      for (const name of inputSlots(scope)) localStorage.removeItem(name);
      const oldId = 'old-' + race;
      localStorage.setItem(scope, JSON.stringify([legacyRow(origin, oldId, '<saved input>'),
        legacyRow(record, 'live-' + race, 'current pending')]));
      let snapshot = captureRecoveredInputs(record, 'backend-new');
      assert.deepEqual(snapshot.texts, ['<saved input>']);
      const baseline = localStorage.getItem(scope);
      if (race === 'append') assert.ok(markPendingRun(origin, 'new row', 'added'));
      if (race === 'same-text-writer') {
        assert.ok(settlePendingRun(origin, oldId));
        assert.ok(markPendingRun(origin, '<saved input>', 'replacement'));
      }
      if (race === 'same-writer') assert.ok(markPendingRun(origin, 'new text', oldId));
      const expected = localStorage.getItem(scope);
      const methods = Object.fromEntries(['getItem', 'setItem', 'removeItem'].map(method => [method, dom.window.Storage.prototype[method]]));
      let result, reads = 0;
      try {
        if (race === 'get') dom.window.Storage.prototype.getItem = function(k) {
          if (k === scope) throw new Error('unavailable');
          return methods.getItem.call(this, k);
        };
        if (race === 'set' || race === 'remove') {
          // Both old mutation branches now create a unique marker. Failure of
          // that write (and its best-effort rollback) must preserve the journal.
          if (race === 'remove') {
            assert.ok(settlePendingRun(record, 'live-' + race));
            snapshot = captureRecoveredInputs(record, 'backend-new');
          }
          dom.window.Storage.prototype.setItem = function(k, v) {
            if (k === scope || k.startsWith(scope + ':discarded:')) throw new Error('quota');
            return methods.setItem.call(this, k, v);
          };
          dom.window.Storage.prototype.removeItem = function(k) {
            if (k === scope || k.startsWith(scope + ':discarded:')) throw new Error('blocked');
            return methods.removeItem.call(this, k);
          };
        }
        if (race === 'interleaved') dom.window.Storage.prototype.getItem = function(k) {
          const value = methods.getItem.call(this, k);
          if (k === scope && ++reads === 1) {
            const rows = JSON.parse(value);
            rows.push({ backend: 'backend-new', writer: 'concurrent-writer', texts: ['concurrent input'] });
            methods.setItem.call(this, k, JSON.stringify(rows));
          }
          return value;
        };
        const target = race === 'scope' ? other : record;
        result = discardRecoveredInputs(target, race === 'backend' ? 'backend-newer' : 'backend-new', snapshot);
      } finally { Object.assign(dom.window.Storage.prototype, methods); }
      if (race === 'none') {
        assert.equal(result, 'discarded');
        assert.deepEqual(recoveredInputTexts(record, 'backend-new'), []);
        assert.equal(localStorage.getItem(scope), baseline, 'logical discard never rewrites the raw journal');
        assert.deepEqual(JSON.parse(localStorage.getItem(scope)).flatMap(row => row.texts), ['<saved input>', 'current pending']);
        assert.equal(interruptedRuns(record, 'backend-new'), null);
        assert.equal((await import('../public/runtime-draft.js')).savedRuntimeInputs(record, 'backend-new'), '');
      } else {
        assert.notEqual(result, 'discarded', race);
        if (race === 'interleaved') assert.deepEqual(JSON.parse(localStorage.getItem(scope)).flatMap(row => row.texts),
          ['<saved input>', 'current pending', 'concurrent input']);
        else if (race === 'remove') assert.deepEqual(recoveredInputTexts(record, 'backend-new'), ['<saved input>']);
        else assert.equal(localStorage.getItem(scope), expected, race);
      }
      assert.equal(restoreRuntimeDraft(key), 'composer draft');
      assert.deepEqual(recoveredInputTexts(other, 'backend-new'), ['other session']);
      ok('快照丢弃保护会话、草稿和并发输入: ' + race, Boolean(baseline));
    }
    for (const name of inputSlots(scope)) localStorage.removeItem(name);
    const interrupted = legacyRow(record, 'interrupted', 'interrupted same backend');
    localStorage.setItem(scope, JSON.stringify([{ ...interrupted, interrupted: true }]));
    const stopped = captureRecoveredInputs(record, 'backend-new');
    assert.equal(discardRecoveredInputs(record, 'backend-new', stopped), 'discarded');
    assert.ok(localStorage.getItem(scope), 'legacy data remains untouched');
    assert.equal(captureRecoveredInputs(record, 'backend-new'), null);
    ok('丢弃中断输入后重开不再恢复，未发送草稿仍在', restoreRuntimeDraft(key) === 'composer draft');

    const markerKeys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
      .filter(name => name.startsWith(scope + ':discarded:'));
    const original = localStorage.getItem(scope), names = markerKeys();
    assert.equal(names.length, 4, 'two user discards and two legacy settlements get separate immutable keys');
    const markerName = names.find(name => JSON.parse(localStorage.getItem(name)).rows.some(row => row.includes('interrupted same backend')));
    const markerValue = localStorage.getItem(markerName), marker = JSON.parse(markerValue);
    assert.deepEqual(Object.keys(marker), ['v', 'key', 'id', 'rows']);
    assert.equal(markerName, scope + ':discarded:' + marker.id);
    assert.equal(marker.key, scope);
    assert.deepEqual(marker.rows, JSON.parse(original).map(row => JSON.stringify(row)));
    for (const field of ['backend', 'writer', 'texts', 'interrupted', 'hasSteer', 'extra']) {
      const row = JSON.parse(original)[0];
      if (field === 'texts') row.texts = ['changed text'];
      else if (field === 'interrupted') row.interrupted = false;
      else if (field === 'hasSteer') row.hasSteer = true;
      else row[field] = 'changed';
      localStorage.setItem(scope, JSON.stringify([row]));
      assert.deepEqual(recoveredInputTexts(record, 'future-backend'), row.texts, field);
      assert.deepEqual(interruptedRuns(record, 'future-backend').texts, row.texts, field);
      assert.equal((await import('../public/runtime-draft.js')).savedRuntimeInputs(record, 'future-backend'), row.texts.join('\n\n'), field);
      assert.deepEqual(captureRecoveredInputs(record, 'future-backend').texts, row.texts, field);
    }
    localStorage.setItem(scope, original);
    ok('丢弃标记仅匹配完整 row 序列化值，任何字段变化均保留', true);
    for (const fault of ['scope', 'id', 'version', 'row-shape', 'get', 'enumerate']) {
      const changed = { ...marker };
      if (fault === 'scope') changed.key += '-other';
      if (fault === 'id') changed.id += '-other';
      if (fault === 'version') changed.v = 2;
      if (fault === 'row-shape') changed.rows = ['{}'];
      localStorage.setItem(markerName, JSON.stringify(changed));
      const get = dom.window.Storage.prototype.getItem, keyAt = dom.window.Storage.prototype.key;
      try {
        if (fault === 'get') dom.window.Storage.prototype.getItem = function(name) {
          if (name === markerName) throw new Error('marker unreadable');
          return get.call(this, name);
        };
        if (fault === 'enumerate') dom.window.Storage.prototype.key = function() { throw new Error('enumeration unavailable'); };
        assert.equal(captureRecoveredInputs(record, 'future-backend'), undefined, fault);
        assert.deepEqual(recoveredInputTexts(record, 'future-backend'), ['interrupted same backend'], fault);
        assert.deepEqual(interruptedRuns(record, 'future-backend').texts, ['interrupted same backend'], fault);
        assert.equal((await import('../public/runtime-draft.js')).savedRuntimeInputs(record, 'future-backend'), 'interrupted same backend', fault);
      } finally {
        dom.window.Storage.prototype.getItem = get; dom.window.Storage.prototype.key = keyAt;
        localStorage.setItem(markerName, markerValue);
      }
    }
    ok('损坏、不可读或无法枚举丢弃标记时所有读取路径保留输入', true);
    assert.ok(markPendingRun(record, 'next live input', 'next-after-discard'));
    assert.equal(localStorage.getItem(scope), original);
    assert.deepEqual(inputSlots(scope).flatMap(name => JSON.parse(localStorage.getItem(name))[0].texts), ['next live input']);
    assert.deepEqual(markerKeys(), names, 'normal writes leave all existing markers untouched');
    localStorage.setItem(scope, original); // A stale writer can restore the old raw row.
    assert.deepEqual(recoveredInputTexts(record, 'future-backend'), ['next live input'], 'a paused writer cannot overwrite a new input or restore a discarded one');
    ok('普通写者的独立记录不受旧写者覆盖，持久标记继续防止旧写者恢复同一行', true);
  }
  {
    const { captureRecoveredInputs, discardRecoveredInputs, recoveredInputTexts, sameRecoveredInputs,
      beginRecoveredDelivery, beginQueuedDelivery, savedRuntimeInputs } = await import('../public/runtime-draft.js');
    const record = { item: { ...validItem, kind: 'worktree', conversationId: 'single' },
      owner: { ...validOwner, conversationId: 'single' } };
    const key = runtimeDraftKey(extractStableLocator(record.item, record.owner)) + ':unsettled';
    const capture = () => captureRecoveredInputs(record, 'new');
    const original = 'identical';
    localStorage.setItem(key, JSON.stringify([{ ...legacyRow(record, 'one', original, original), hasSteer: true }]));
    const snapshot = capture();
    const raw = localStorage.getItem(key);
    assert.equal(discardRecoveredInputs(record, 'new', snapshot, snapshot.entries[1]), 'discarded');
    assert.equal(localStorage.getItem(key), raw);
    const remaining = capture();
    assert.deepEqual(remaining.entries.map(entry => entry.index), [0]);
    assert.equal(sameRecoveredInputs(snapshot, remaining), false);
    assert.equal(discardRecoveredInputs(record, 'new', snapshot, snapshot.entries[0]), 'changed');
    assert.equal(savedRuntimeInputs(record, 'new'), original);
    assert.deepEqual(interruptedRuns(record, 'new').texts, [original]);
    assert.deepEqual(recoveredInputTexts(record, 'new'), [original]);
    ok('同文追加按原行和下标处置，过期确认失效，菜单和卡片仅读剩余项', true);
    const name = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
      .find(value => value.startsWith(key + ':discarded:'));
    const marker = JSON.parse(localStorage.getItem(name));
    assert.equal(marker.v, 2); assert.equal(marker.index, 1);
    for (const index of [null, -1, 2, 0.5, '0']) {
      localStorage.setItem(name, JSON.stringify({ ...marker, index }));
      assert.equal(capture(), undefined);
      assert.deepEqual(recoveredInputTexts(record, 'new'), [original, original]);
      assert.equal(discardRecoveredInputs(record, 'new', remaining), 'unavailable');
    }
    localStorage.setItem(name, JSON.stringify(marker));
    assert.ok(markPendingRun(record, 'sibling', 'another'));
    assert.deepEqual(capture().texts, [original, 'sibling']);
    assert.deepEqual(JSON.parse(localStorage.getItem(key))[0].texts, [original, original]);
    ok('单条标记下标损坏时保留可读原稿，其他写者不重排已过滤行', true);

    assert.ok(markPendingRun(record, 'queued', 'local', { held: true }));
    const slot = inputSlots(key).at(-1);
    const pending = capture(), stored = localStorage.getItem(slot), held = pending.entries.at(-1);
    assert.equal(held.held, true);
    for (const change of [{ delivery: 'unknown' }, { hasSteer: true }, { writer: 'legacy' },
      { backend: 'changed' }, { extra: true }, { interrupted: 1 }, { texts: ['queued', 'second'] }]) {
      const rows = JSON.parse(stored);
      Object.assign(rows.at(-1), change);
      localStorage.setItem(slot, JSON.stringify(rows));
      assert.equal(capture().entries.at(-1).held, false);
      assert.equal(beginRecoveredDelivery(record, 'new', held), false);
    }
    localStorage.setItem(slot, stored);
    assert.equal(beginQueuedDelivery(record, 'local', 'other'), false);
    assert.equal(beginQueuedDelivery(record, 'local', 'queued', 'one'), false);
    assert.equal(beginQueuedDelivery(record, 'local', 'queued', 'fallback-id'), true);
    assert.equal(beginQueuedDelivery(record, 'local', 'queued', 'fallback-id'), false);
    assert.equal(capture().entries.at(-1).held, false);
    assert.ok(settlePendingRun(record, 'fallback-id'));
    assert.deepEqual(capture().texts, [original, 'sibling']);
    ok('仅完整本地等待记录可标未见提交记录，切换到真正请求 ID 后只交付一次', true);

    assert.ok(markPendingRun(record, 'manual', 'manual', { held: true }));
    const before = capture(), source = before.entries.at(-1);
    const proto = dom.window.Storage.prototype, set = proto.setItem;
    try {
      proto.setItem = function(k, v) {
        if (k.startsWith(key + ':attempted:')) throw new Error('quota');
        return set.call(this, k, v);
      };
      assert.equal(beginRecoveredDelivery(record, 'new', source), false);
      assert.equal(capture().entries.at(-1).held, true);
    } finally { proto.setItem = set; }
    assert.ok(beginRecoveredDelivery(record, 'new', source));
    assert.equal(beginRecoveredDelivery(record, 'new', source), false);
    assert.equal(capture().entries.at(-1).held, false);
    assert.equal(localStorage.getItem(key), before.value);
    assert.equal(capture().version, before.version, 'an attempt never rewrites the original input');
    assert.equal(sameRecoveredInputs(before, capture()), false);
    assert.equal(discardRecoveredInputs(record, 'new', before, source), 'changed');
    ok('手动发送前记录尝试，写入失败不放行，不改写原始记录', true);
  }
  {
    const { captureRecoveredInputs, recoveredInputTexts, discardRecoveredInputs, interruptPendingRun,
      beginQueuedDelivery, textDraftKey } = await import('../public/runtime-draft.js');
    const record = { item: { ...validItem, kind: 'project', conversationId: 'isolated-rows' },
      owner: { ...validOwner, conversationId: 'isolated-rows' } };
    const key = textDraftKey(record) + ':unsettled', backend = record.owner.backendInstance;
    const capture = () => captureRecoveredInputs(record, backend);
    assert.ok(markPendingRun(record, 'same', 'shared'));
    assert.ok(markPendingRun(record, 'same', 'shared', { steer: true }));
    assert.equal(inputSlots(key).length, 2);
    assert.equal(settlePendingRun(record, 'shared', { promptOnly: true }), false);
    interruptPendingRun(record, 'shared');
    const snapshot = capture();
    assert.deepEqual(snapshot.texts, ['same', 'same']);
    assert.notEqual(snapshot.entries[0].source, snapshot.entries[1].source);
    assert.equal(discardRecoveredInputs(record, backend, snapshot, snapshot.entries[1]), 'discarded');
    assert.deepEqual(capture().texts, ['same']);
    assert.equal(capture().entries[0].source, snapshot.entries[0].source);
    assert.ok(settlePendingRun(record, 'shared'));
    assert.equal(capture(), null);
    ok('同一请求下的追加按独立副本退役，部分停止与单条丢弃不会误删另一份同文', true);

    const { retireRecoveredInput } = await import('../public/runtime-draft.js');
    localStorage.clear();
    const peer = { ...record, owner: { ...record.owner, backendInstance: 'previous' } };
    const legacy = legacyRow(peer, 'shared', 'same', 'same');
    localStorage.setItem(key, JSON.stringify([legacy]));
    const [one, two] = capture().entries;
    assert.equal(retireRecoveredInput(record, backend, two), true);
    assert.deepEqual(capture().entries, [one]);
    assert.equal(retireRecoveredInput(record, backend, two), false);
    assert.equal(localStorage.getItem(key), JSON.stringify([legacy]));
    localStorage.setItem(key, JSON.stringify([legacy, legacy]));
    assert.equal(retireRecoveredInput(record, backend, one), false, 'ambiguous legacy row ownership');
    assert.deepEqual(capture().entries, [one, one]);
    ok('确认重发旧版同文追加只退役原下标，重复的旧行无法区分时保留', true);

    localStorage.clear();
    assert.ok(markPendingRun(peer, 'same', 'shared'));
    const selected = capture().entries[0], slot = inputSlots(key)[0];
    const raw = localStorage.getItem(slot);
    assert.equal(retireRecoveredInput(record, backend, { ...selected, index: 1 }), false);
    assert.equal(retireRecoveredInput(record, backend, { ...selected, key: key + '-other' }), false);
    assert.equal(retireRecoveredInput(record, backend, { ...selected, text: 'changed' }), false);
    assert.equal(retireRecoveredInput(peer, peer.owner.backendInstance, selected), false, 'a live slot cannot retire');
    localStorage.setItem(slot, raw.replace('same', 'peer'));
    assert.equal(retireRecoveredInput(record, backend, selected), false);
    assert.deepEqual(capture().texts, ['peer']);
    localStorage.setItem(slot, raw);
    const proto = dom.window.Storage.prototype, remove = proto.removeItem, set = proto.setItem;
    try {
      proto.removeItem = function(name) {
        if (name === slot) throw Error('denied');
        return remove.call(this, name);
      };
      proto.setItem = function(name, value) {
        if (name.startsWith(key + ':discarded:')) throw Error('full');
        return set.call(this, name, value);
      };
      assert.equal(retireRecoveredInput(record, backend, selected), false);
      assert.deepEqual(capture().entries, [selected]);
      proto.setItem = set;
      assert.equal(retireRecoveredInput(record, backend, selected), true);
      assert.equal(capture(), null);
      assert.equal(localStorage.getItem(slot), raw, 'immutable fallback marker leaves the slot untouched');
    } finally { proto.removeItem = remove; proto.setItem = set; }
    ok('重发退役拒绝错误身份与已变化或仍在执行的输入，存储拒绝移除时回退到精确标记', true);

    localStorage.clear();
    assert.ok(markPendingRun(record, 'not delivered', 'hold', { held: true }));
    interruptPendingRun(record, 'hold');
    const saved = capture(), get = dom.window.Storage.prototype.getItem;
    try {
      dom.window.Storage.prototype.getItem = function(name) {
        if (name.startsWith(key + ':interrupted:')) throw new Error('temporarily unavailable');
        return get.call(this, name);
      };
      assert.equal(capture(), undefined);
      assert.deepEqual(recoveredInputTexts(record, backend), ['not delivered']);
      assert.deepEqual(interruptedRuns(record, backend).texts, ['not delivered']);
      assert.equal(discardRecoveredInputs(record, backend, saved), 'unavailable');
      assert.equal(beginQueuedDelivery(record, 'hold', 'not delivered'), false);
    } finally { dom.window.Storage.prototype.getItem = get; }
    assert.deepEqual(capture().texts, ['not delivered']);
    ok('中断标记不可读时仍可复制原文，无法丢弃或交付', true);
  }
  {
    const { captureRecoveredInputs, discardRecoveredInputs, markPendingRun, settlePendingRun,
      beginQueuedDelivery } = await import('../public/runtime-draft.js');
    const record = { item: { ...validItem, kind: 'worktree', conversationId: 'desktop' },
      owner: { ...validOwner, conversationId: 'desktop' } };
    const key = runtimeDraftKey(extractStableLocator(record.item, record.owner));
    const calls = [];
    global.piGuiDesktop = { runtimeStorage: { flush: async (...args) => { calls.push(args); } } };
    try {
      saveRuntimeDraft(key, 'unrelated ordinary draft');
      assert.ok(markPendingRun(record, 'test', 'a', { held: true }));
      clearRuntimeDraft(key, 'unrelated ordinary draft');
      await Promise.resolve();
      assert.deepEqual(calls, [[]]);
      assert.ok(beginQueuedDelivery(record, 'a', 'test'));
      await Promise.resolve();
      assert.ok(settlePendingRun(record, 'a'));
      await Promise.resolve();
      assert.deepEqual(calls, [[], [], []]);
      assert.ok(markPendingRun(record, 'saved', 'b'));
      await Promise.resolve();
      const prior = captureRecoveredInputs(record, 'another-backend');
      assert.equal(discardRecoveredInputs(record, 'another-backend', prior), 'discarded');
      await Promise.resolve();
      assert.deepEqual(calls, [[], [], [], [], []]);
      global.piGuiDesktop.runtimeStorage.flush = async () => { throw new Error('bridge unavailable'); };
      assert.ok(markPendingRun(record, 'survives', 'c'));
      await Promise.resolve();
      assert.deepEqual(captureRecoveredInputs(record, 'another-backend').texts, ['survives']);
      ok('排队、派发、退役和丢弃后请求桌面刷盘，不发送正文或作用域，旧桥失败不丢原稿', true);
    } finally { delete global.piGuiDesktop; }
  }
  {
    const { captureRecoveredInputs, beginRecoveredDelivery, discardRecoveredInputs, interruptPendingRun } =
      await import('../public/runtime-draft.js');
    for (const fault of ['attempt', 'interrupt']) {
      localStorage.clear();
      const old = { item: { ...validItem, kind: 'project', conversationId: 'bad-marker-' + fault },
        owner: { ...validOwner, conversationId: 'bad-marker-' + fault, backendInstance: 'old-backend' } };
      const current = { item: old.item, owner: { ...old.owner, backendInstance: 'current-backend' } };
      assert.ok(markPendingRun(old, 'do not guess', 'request-' + fault, { held: true }));
      const key = runtimeDraftKey(extractStableLocator(old.item, old.owner)) + ':unsettled';
      const slot = inputSlots(key)[0], row = JSON.parse(localStorage.getItem(slot))[0];
      if (fault === 'attempt') {
        localStorage.setItem(key + ':attempted:' + encodeURIComponent(row.writer), 'queued:!');
      } else {
        interruptPendingRun(old, 'request-' + fault);
        const marker = Object.keys(localStorage).find(name => name.startsWith(key + ':interrupted:'));
        assert.ok(marker);
        localStorage.setItem(marker, 'garbled');
      }
      assert.equal(captureRecoveredInputs(current, 'current-backend'), undefined, fault);
      assert.equal(beginRecoveredDelivery(current, 'current-backend', { key, source: JSON.stringify(row),
        index: 0, text: 'do not guess', held: true }), false, fault);
      assert.equal(discardRecoveredInputs(current, 'current-backend', null), 'changed', fault);
    }
    ok('损坏的尝试或中断标记只显示原文，不允许发送、恢复或丢弃', true);
  }
  console.log(`Runtime draft tests: ${checks}/${checks}`);
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
