/* Offline renderer contracts. No real Pi/model/session is read or launched.
 * Pixel/keyboard evidence is collected separately by native-subagent-shots. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };
const tick = () => new Promise(resolve => setImmediate(resolve));
const id = n => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
(async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://127.0.0.1/' });
  Object.assign(global, { window: dom.window, document: dom.window.document, CustomEvent: dom.window.CustomEvent, HTMLElement: dom.window.HTMLElement,
    requestAnimationFrame: cb => setTimeout(cb, 0), cancelAnimationFrame: clearTimeout });
  const { projectTask } = await import('../server/subagents/protocol.js');
  const { projectNativeTask, createSubagentTaskStore, nativeTaskActivity, subagentParent } = await import('../public/subagent-model.js');
  const { createSubagentTasks } = await import('../public/subagent-tasks.js');
  const { renderSubagentHistoryBlock, openSubagentHistory } = await import('../public/subagent-history.js');
  const { renderEntry } = await import('../public/tool-view.js');
  const { makeEntry } = await import('../public/tool-model.js');
  const { closeModal } = await import('../public/ui/modal.js');
  const { setUiLanguage } = await import('../public/ui-language.js');
  const { timelineFromMessages } = await import('../public/runtime-timeline.js');
  const task = (n = 1, patch = {}) => projectTask({ taskId: id(n), rootJobId: id(1000), childConversationId: id(2000 + n), parentTaskId: null,
    name: '核对任务 ' + n, task: '只读检查模块与边界', requestedModel: { provider: 'test', modelId: 'requested' }, actualModel: { provider: 'test', modelId: 'actual' },
    state: 'running', revision: 1, result: null, cleanup: 'not_started', ...patch });
  const parent = { kind: 'classic', nativeSessionId: 'parent-session' }, other = { kind: 'runtime', conversationId: id(90) };
  const frame = (t, p = parent) => ({ type: 'subagent_task', version: 1, origin: 'app_owned', rootJobId: t.rootJobId, taskId: t.taskId, revision: t.revision, task: t, parent: p });
  check('exact backend projection is accepted', () => assert.equal(projectNativeTask(task()).state, 'running'));
  check('external origin is rejected', () => assert.equal(projectNativeTask({ ...task(), origin: 'external' }), null));
  check('missing version is rejected', () => assert.equal(projectNativeTask({ ...task(), version: 2 }), null));
  check('missing task ID is rejected', () => assert.equal(projectNativeTask({ ...task(), taskId: 'raw/path' }), null));
  check('revision zero is rejected', () => assert.equal(projectNativeTask({ ...task(), revision: 0 }), null));
  check('unsafe revision is rejected', () => assert.equal(projectNativeTask({ ...task(), revision: Number.MAX_SAFE_INTEGER + 1 }), null));
  check('unknown state remains unknown', () => assert.equal(projectNativeTask({ ...task(), state: 'magic' }).state, 'unknown'));
  check('unknown never gains cancel', () => assert.equal(projectNativeTask({ ...task(), state: 'magic', canCancel: true }).canCancel, false));
  check('direct backend false overrides nested cancel', () => assert.equal(projectNativeTask({ ...task(), canCancel: false }).canCancel, false));
  check('direct backend false overrides nested details', () => assert.equal(projectNativeTask({ ...task(), canViewDetails: false }).canViewDetails, false));
  for (const state of ['completed', 'failed', 'cancelled', 'interrupted', 'unknown', 'cancelling'])
    check(state + ' is not cancellable', () => assert.equal(projectNativeTask({ ...task(), state, canCancel: true }).canCancel, false));
  const stopFailed = { ...task(3, { revision: 5, state: 'cancelling', cleanup: 'unknown', errorCode: 'child_stop_unconfirmed' }), canCancel: true };
  check('only an explicitly authorized unconfirmed child stop can expose a cleanup action', () => {
    assert.equal(projectNativeTask(stopFailed).canCancel, true);
    for (const patch of [{ canCancel: false }, { canCancel: undefined }, { childConversationId: null }, { cleanup: 'pending' },
      { cleanup: 'confirmed' }, { errorCode: 'workspace_cleanup_unconfirmed' }, { errorCode: null }])
      assert.equal(projectNativeTask({ ...stopFailed, ...patch }).canCancel, false);
  });
  check('terminal unknown cleanup retains only an explicit live backend retry capability', () => {
    assert.equal(projectNativeTask({ ...task(), state: 'failed', cleanup: 'unknown', canCancel: true }).canCancel, true);
    assert.equal(projectNativeTask({ ...task(), state: 'failed', cleanup: 'unknown', canCancel: false }).canCancel, false);
    assert.equal(projectNativeTask({ ...task(), state: 'unknown', cleanup: 'unknown', canCancel: true }).canCancel, false);
  });
  check('private extras never retained', () => assert.doesNotMatch(JSON.stringify(projectNativeTask({ ...task(), env: 'SECRET', owner: 'SECRET', transcript: 'SECRET', token: 'SECRET', args: 'SECRET' })), /SECRET/));
  check('parent contains no executable fields', () => assert.deepEqual(subagentParent({ ...parent, owner: 'SECRET', path: '/secret' }), parent));
  check('runtime parent is stable conversation only', () => assert.deepEqual(subagentParent({ ...other, nativeSessionId: 'native', owner: {} }), other));
  check('invalid parent is rejected', () => assert.equal(subagentParent({ kind: 'runtime', conversationId: '/x' }), null));
  const store = createSubagentTaskStore();
  check('trusted native event accepted', () => assert.equal(store.observe(frame(task())), true));
  check('same revision duplicate ignored', () => assert.equal(store.observe(frame({ ...task(), state: 'completed' })), false));
  check('newer live revision accepted', () => assert.equal(store.observe(frame(task(1, { revision: 4, state: 'completed' }))), true));
  store.merge(parent, [task(1, { revision: 2 })]);
  check('reconnect snapshot cannot roll back live', () => assert.equal(store.get(parent).tasks.get(id(1)).state, 'completed'));
  check('event wrong root rejected', () => assert.equal(store.observe({ ...frame(task(2)), rootJobId: id(5000) }), false));
  check('event wrong revision rejected', () => assert.equal(store.observe({ ...frame(task(2)), revision: 5 }), false));
  check('event external origin rejected', () => assert.equal(store.observe({ ...frame(task(2)), origin: 'external' }), false));
  check('task cannot migrate to another parent', () => assert.equal(store.observe(frame(task(1, { revision: 9 }), other)), false));
  check('task cannot migrate to another root', () => assert.equal(store.observe(frame(task(1, { revision: 9, rootJobId: id(200) }))), false));
  const cleanupProjection = { ...task(3, { state: 'completed', cleanup: 'unknown' }), canCancel: true };
  store.observe(frame(cleanupProjection));
  const beforeRevoked = store.get(parent).eventSequence;
  store.observe(frame({ ...cleanupProjection, canCancel: false }));
  check('an old snapshot cannot restore a revoked action at the same revision', () => {
    assert.equal(store.merge(parent, [cleanupProjection], { snapshotAfter: beforeRevoked }), false);
  });
  check('a fresh snapshot can restore a proved cleanup capability at the same revision', () => {
    assert.equal(store.merge(parent, [cleanupProjection], { snapshotAfter: store.get(parent).eventSequence }), true);
    assert.equal(store.get(parent).tasks.get(id(3)).canCancel, true);
  });
  store.observe(frame({ ...task(4), canCancel: false }));
  check('a fresh reconnect snapshot can report read-only recovery at the same revision', () => {
    const recovered = { ...task(4), state: 'interrupted', recoveryRequired: true, canCancel: false };
    assert.equal(store.merge(parent, [recovered], { snapshotAfter: store.get(parent).eventSequence }), true);
    assert.equal(store.get(parent).tasks.get(id(4)).state, 'interrupted');
  });
  check('only a fresh snapshot restores a cleanup retry after a read-only projection at the same revision', () => {
    const snapshotAfter = store.get(parent).eventSequence;
    store.observe(frame(stopFailed));
    const fresh = { snapshotAfter: store.get(parent).eventSequence };
    store.merge(parent, [{ ...stopFailed, state: 'interrupted', recoveryRequired: true, canCancel: false }], fresh);
    assert.equal(store.get(parent).tasks.get(stopFailed.taskId).canCancel, false);
    assert.equal(store.merge(parent, [stopFailed], { snapshotAfter }), false);
    assert.equal(store.merge(parent, [stopFailed], fresh), true);
    const task = store.get(parent).tasks.get(stopFailed.taskId);
    assert.equal(task.errorCode, 'child_stop_unconfirmed'); assert.equal(task.canCancel, true);
    assert.match(nativeTaskActivity({ nativeTask: task }, 'en').facts, /Cleanup status unknown/);
  });
  check('tool receipt is not an authoritative task', () => assert.equal(nativeTaskActivity({ name: 'gui_subagent_spawn', details: task() }), null));
  check('third-party details cannot masquerade as native', () => assert.equal(renderEntry({ ...makeEntry({ toolName: 'subagent', toolCallId: 'external' }), details: { tasks: [task()] } }).querySelector('.native-subagent-cancel'), null));
  check('requested model not misrepresented as actual', () => assert.match(nativeTaskActivity({ nativeTask: task(2, { actualModel: null }) }).summary, /请求模型 test\/requested/));
  const failedSelection = task(24, { state: 'failed', errorCode: 'model_selection_unconfirmed', actualModel: null });
  check('parallel task failures explain workspace and provider problems after a cold query', () => {
    for (const [errorCode, zh, en] of [
      ['isolation_unavailable', /工作树/, /worktree/i], ['tool_coordination_unproven', /写入/, /write/i],
      ['child_rate_limited', /限流/, /rate limit/i], ['resource_pressure', /资源/, /resource/i],
      ['child_content_blocked', /内容策略/, /content policy/i],
    ]) {
      const failed = task(24, { state: 'failed', errorCode, childConversationId: null, actualModel: null });
      const cold = createSubagentTaskStore();
      cold.merge(parent, [failed]);
      const nativeTask = cold.get(parent).tasks.get(id(24));
      assert.match(nativeTaskActivity({ nativeTask }).summary, zh);
      assert.match(nativeTaskActivity({ nativeTask }, 'en').summary, en);
      assert.doesNotMatch(nativeTaskActivity({ nativeTask }).facts, /查看执行记录/);
    }
  });
  check('model failure survives store and presentation projection', () => {
    const view = nativeTaskActivity({ nativeTask: projectNativeTask(failedSelection) });
    assert.match(view.summary, /^未能确认子代理模型/);
    assert.match(view.facts, /检查.*模型.*重试/);
  });
  check('unrecognized errors never surface as raw details', () => {
    for (const errorCode of ['private_fixture', '__proto__', ['model_selection_unconfirmed']]) {
      const nativeTask = projectNativeTask({ ...failedSelection, errorCode });
      assert.equal(nativeTask.errorCode, null);
      assert.match(nativeTaskActivity({ nativeTask }).summary, /^子任务执行失败/);
    }
    assert.doesNotMatch(nativeTaskActivity({ nativeTask: { ...failedSelection, state: 'running' } }).summary, /未能确认/);
  });
  check('disclosure exposes full name and model for keyboard readers', () => assert.match(nativeTaskActivity({ nativeTask: task() }).facts, /核对任务 1\n\n实际模型 test\/actual/));
  const progressTask = task(1, { progress: { currentTool: 'read', toolCount: 0, turnCount: 2, durationMs: 1200 } });
  check('optional progress uses actual backend projection', () => assert.deepEqual(progressTask.progress, { currentTool: 'read', toolCount: 0, turnCount: 2, durationMs: 1200 }));
  check('tool progress only accepts bounded identifiers', () => assert.deepEqual(projectNativeTask({ ...progressTask, progress: { currentTool: 'read /private/file' } }).progress, {}));
  check('only trusted progress facts render including zero counts', () => assert.match(nativeTaskActivity({ nativeTask: progressTask }).facts, /当前工具 read · 工具 0 · 轮次 2 · 耗时/));
  check('progress rejects token and private payload fields', () => assert.deepEqual(projectNativeTask({ ...progressTask, progress: { ...progressTask.progress, tokens: 160, args: 'SECRET', owner: 'SECRET' } }).progress, progressTask.progress));
  check('unknown progress values are not invented', () => assert.doesNotMatch(nativeTaskActivity({ nativeTask: task() }).facts, /当前工具|工具 0|耗时/));
  for (const target of [parent, other]) {
    const scoped = createSubagentTaskStore();
    let calls = 0, failure = 'history_unavailable';
    const panel = createSubagentTasks({ store: scoped, query: async () => {
      calls++;
      return failure ? { ok: false, code: failure } : { ok: true, version: 1, tasks: [task(1)] };
    } });
    panel.setParent(target, { deferInventory: true });
    const read = panel.refresh();
    await tick(); failure = null;
    assert.equal(await read, true, 'a transient native history gap recovers without a manual refresh');
    assert.equal(calls, 2);
    failure = 'native_history_unavailable';
    assert.equal(await panel.refresh(), false);
    assert.equal(calls, 5, 'persistent history errors stop after two retries');
    assert.match(panel.node.textContent, /读取失败/);
    const pending = panel.refresh();
    panel.setParent(target === other ? parent : other, { deferInventory: true });
    await pending;
    assert.equal(calls, 6, 'no retry on behalf of a released parent');
    panel.dispose();
  }
  for (const target of [parent, other]) {
    const inventory = Array.from({ length: 26 }, (_, i) => task(i + 1));
    const paged = createSubagentTaskStore();
    let lag, stall = false, failSecond = false;
    const panel = createSubagentTasks({ store: paged, query: async ({ parent: scope, cursor = '0', limit }) => {
      assert.deepEqual(scope, target);
      if (stall) return new Promise(resolve => { lag = resolve; });
      if (failSecond && cursor !== '0') return { ok: false };
      const end = Number(cursor) + limit;
      return { version: 1, tasks: inventory.slice(Number(cursor), end), cursor: end < inventory.length ? String(end) : null };
    } });
    panel.setParent(target); await tick();
    panel.node.querySelector('.native-subagent-more').click(); await tick();
    const last = panel.node.querySelectorAll('.tl-native-subagent')[25];
    check(target.kind + ' second page initially active', () => assert.equal(last.querySelector('.tl-status').textContent, '运行中'));
    failSecond = true;
    await panel.refresh();
    check(target.kind + ' failed second refresh retains prior cursor and offers retry', () => {
      assert.match(panel.node.textContent, /读取失败/);
      assert.equal(paged.get(target).cursor, null);
      assert.equal(paged.get(target).pending, false);
    });
    failSecond = false;
    stall = true;
    const beforeDisconnect = panel.refresh();
    stall = false;
    inventory[25] = task(26, { state: 'completed', revision: 2 });
    await panel.refresh({ reconnect: true });
    check(target.kind + ' reconnect reconciles loaded page two and retires the old cancel grant', () => {
      assert.equal(paged.get(target).tasks.get(id(26)).state, 'completed');
      assert.equal(paged.get(target).tasks.get(id(26)).canCancel, false);
      assert.notEqual(last.querySelector('.tl-status').textContent, '运行中');
      assert.equal(panel.node.querySelector('.native-subagent-more').hidden, true);
    });
    lag({ version: 1, tasks: [task(1, { revision: 20 })], cursor: 'obsolete' });
    await beforeDisconnect;
    check(target.kind + ' late pre-disconnect read cannot override the refreshed cursor or facts', () => {
      assert.equal(paged.get(target).cursor, null);
      assert.equal(paged.get(target).tasks.get(id(1)).revision, 1);
    });
    panel.dispose();
  }
  for (const target of [parent, other]) {
    const inventory = Array.from({ length: 80 }, (_, i) => task(i + 1));
    const sparse = createSubagentTaskStore();
    const reads = [], cancels = [];
    let missing = false;
    const panel = createSubagentTasks({ store: sparse, cancel: body => { cancels.push(body); },
      query: async body => {
        reads.push(body); assert.deepEqual(body.parent, target);
        const visible = missing ? inventory.slice(0, 79) : inventory;
        if (body.taskIds) return { version: 1, cursor: null, tasks: visible.filter(task => body.taskIds.includes(task.taskId)) };
        const start = Number(body.cursor || '0'), end = start + body.limit;
        return { version: 1, tasks: visible.slice(start, end), cursor: end < visible.length ? String(end) : null };
      } });
    panel.setParent(target); await tick();
    sparse.observe(frame(task(80), target)); // Live observation jumps over pages 2–4.
    const last = panel.node.querySelectorAll('.tl-native-subagent')[25];
    check(target.kind + ' sparse task initially actionable', () => assert.equal(last.querySelector('.native-subagent-cancel').hidden, false));
    inventory[79] = task(80, { state: 'completed', revision: 2 });
    missing = true;
    const before = reads.length;
    const completed = await panel.refresh({ reconnect: true });
    check(target.kind + ' unproven sparse task does not report a successful refresh or allow a stale cancel', () => {
      assert.equal(completed, false);
      assert.match(panel.node.textContent, /未确认|未核对/);
      assert.equal(sparse.get(target).tasks.get(id(80)).state, 'running');
      const cancel = last.querySelector('.native-subagent-cancel');
      assert.ok(cancel.hidden || cancel.getAttribute('aria-disabled') === 'true');
      cancel.click(); assert.equal(cancels.length, 0);
    });
    missing = false;
    assert.equal(await panel.refresh(), true);
    check(target.kind + ' sparse task settles without forcing more inventory open or moving cursor', () => {
      assert.deepEqual(reads.slice(before), [
        { parent: target, limit: 25, recentFirst: true }, { parent: target, taskIds: [id(80)] },
        { parent: target, limit: 25, recentFirst: true }, { parent: target, taskIds: [id(80)] },
      ]);
      assert.equal(panel.node.querySelectorAll('.tl-native-subagent').length, 26);
      assert.equal(sparse.get(target).cursor, '25');
      assert.equal(sparse.get(target).tasks.get(id(80)).state, 'completed');
      assert.equal(sparse.get(target).tasks.get(id(80)).canCancel, false);
      assert.doesNotMatch(panel.node.textContent, /未确认|未核对/);
    });
    panel.dispose();
  }
  const uiStore = createSubagentTaskStore(), host = document.createElement('div'); document.body.append(host);
  const requests = [], cancels = [], histories = [];
  let resolveQuery, resolveCancel;
  const ui = createSubagentTasks({ store: uiStore, getHost: () => host,
    query: body => { requests.push(body); return new Promise(resolve => { resolveQuery = resolve; }); },
    cancel: body => { cancels.push(body); return new Promise(resolve => { resolveCancel = resolve; }); },
    openHistory: value => histories.push(value),
  });
  ui.setParent(parent);
  check('query is parent-scoped and paginated', () => assert.deepEqual(requests[0], { parent, limit: 25, recentFirst: true }));
  check('initial task inventory loads without adding a panel to an untouched conversation', () => {
    assert.equal(host.contains(ui.node), false);
    assert.equal(ui.node.hidden, true);
  });
  resolveQuery({ version: 1, tasks: Array.from({ length: 25 }, (_, i) => i === 23 ? failedSelection : task(i + 1)), cursor: 'page2' }); await tick();
  check('collapsed task row explains the failed model selection', () => assert.match(host.textContent, /未能确认子代理模型/));
  check('25th task is not dropped at legacy limit', () => assert.equal(host.querySelectorAll('.tl-native-subagent').length, 25));
  check('native state visible in each row', () => assert.equal(host.querySelector('.tl-status').textContent, '运行中'));
  check('native actual model and summary are present', () => assert.match(host.querySelector('.tl-arg').textContent, /test\/actual.*只读检查/));
  const first = host.querySelector('.tl-native-subagent'); first.querySelector('.tl-toggle').click();
  check('native task language changes preserve focus, owner and disclosure without querying again', () => {
    const control = first.querySelector('.native-subagent-cancel'), reads = requests.length;
    control.focus();
    try {
      setUiLanguage('en');
      assert.equal(host.querySelector('.native-subagent-tasks').getAttribute('aria-label'), 'Native subagents');
      assert.equal(first.querySelector('.tl-status').textContent, 'Running');
      assert.match(first.textContent, /Actual model test\/actual/);
      assert.match(host.textContent, /Could not confirm the subagent model/);
      assert.equal(control.getAttribute('aria-label'), 'Cancel task: 核对任务 1');
      assert.equal(first.querySelector('.native-subagent-details').textContent, 'Execution history');
      assert.equal(first.querySelector('.tl-toggle').getAttribute('aria-expanded'), 'true');
      assert.equal(document.activeElement, control);
    } finally { setUiLanguage('zh-CN'); }
    assert.equal(requests.length, reads);
    assert.equal(first.querySelector('.tl-status').textContent, '运行中');
    assert.equal(control.getAttribute('aria-label'), '取消子任务：核对任务 1');
  });
  check('native disclosure uses actual button and ARIA', () => assert.equal(first.querySelector('.tl-toggle').getAttribute('aria-expanded'), 'true'));
  first.querySelector('.native-subagent-details').click();
  check('details gets stable parent and task only', () => assert.deepEqual(histories[0].parent, parent));
  const button = first.querySelector('.native-subagent-cancel'); button.focus(); button.click(); button.click();
  check('cancel is single task only', () => assert.deepEqual(cancels, [{ parent, taskIds: [id(1)] }]));
  check('pending cancel blocks duplicate activation', () => assert.equal(button.getAttribute('aria-busy'), 'true'));
  resolveCancel({ version: 1, tasks: [task(1, { revision: 2, state: 'cancelling' })] }); await tick();
  check('cancel acknowledgment not fabricated as cancelled', () => assert.equal(first.querySelector('.tl-status').textContent, '取消中'));
  check('focused cancel node survives terminal capability update', () => assert.equal(document.activeElement, button));
  resolveQuery({ version: 1, tasks: Array.from({ length: 25 }, (_, i) => i === 23 ? failedSelection : task(i + 1)), cursor: 'page2' }); await tick();
  check('late query cannot overwrite cancellation', () => assert.equal(first.querySelector('.tl-status').textContent, '取消中'));
  check('live updates preserve disclosure', () => assert.equal(first.querySelector('.tl-toggle').getAttribute('aria-expanded'), 'true'));
  check('older same-parent projection is verified separately', () => assert.deepEqual(requests.at(-1), { parent, taskIds: [id(1)] }));
  resolveQuery({ version: 1, tasks: [task(1, { revision: 2, state: 'cancelling' })], cursor: null }); await tick();
  host.querySelector('.native-subagent-more').click();
  check('opaque cursor is forwarded without paths', () => assert.deepEqual(requests.at(-1), { parent, cursor: 'page2', limit: 25, recentFirst: true }));
  resolveQuery({ version: 1, tasks: Array.from({ length: 35 }, (_, i) => task(i + 26)), cursor: null }); await tick();
  check('multiple pages have no total task cap', () => assert.equal(host.querySelectorAll('.tl-native-subagent').length, 60));
  check('exhausted cursor hides load more', () => assert.equal(host.querySelector('.native-subagent-more').hidden, true));
  ui.setParent(parent, { readOnly: true });
  check('history never grants cancel from cached live capabilities', () => assert.ok([...host.querySelectorAll('.native-subagent-cancel')].every(n => n.hidden || n.getAttribute('aria-disabled') === 'true')));
  const beforeDeferred = requests.length;
  ui.setParent(other, { deferInventory: true });
  ui.refresh({ reconnect: true });
  check('new active parent defers native inventory', () => assert.equal(requests.length, beforeDeferred));
  ui.setParent(other); ui.setParent(other);
  check('settlement requests inventory once', () => assert.equal(requests.length, beforeDeferred + 1));
  for (let attempt = 1; attempt <= 3; attempt++) {
    resolveQuery({ ok: false, code: 'history_unavailable' }); await tick();
    if (attempt < 3) await new Promise((resolve, reject) => {
      const poll = setInterval(() => {
        if (requests.length > beforeDeferred + attempt) { clearTimeout(timer); clearInterval(poll); resolve(); }
      }, 10);
      const timer = setTimeout(() => { clearInterval(poll); reject(Error('missing history retry')); }, 3000);
    });
  }
  ui.setParent(other);
  check('unavailable inventory stays retryable without inventing an empty total', () => {
    assert.match(host.textContent, /读取失败/);
    assert.doesNotMatch(host.textContent, /0 项/);
    assert.equal(requests.length, beforeDeferred + 3);
  });
  const retry = ui.refresh();
  assert.match(host.textContent, /读取子任务/, 'manual retry stays visible even before the first row');
  resolveQuery({ version: 1, tasks: [task(80)], cursor: null }); await retry;
  check('switch parent cannot leak old rows', () => assert.equal(host.querySelectorAll('.tl-native-subagent').length, 1));
  check('switch parent only shows own task', () => assert.match(host.textContent, /核对任务 80/));
  ui.setParent(parent); resolveQuery({ ok: false, code: 'unavailable' }); await tick();
  check('fetch failure retains previous tasks', () => assert.equal(host.querySelectorAll('.tl-native-subagent').length, 60));
  check('switching away and back rebuilds rows with their prior disclosure', () => {
    const restored = host.querySelector('.tl-native-subagent');
    assert.notEqual(restored, first);
    assert.equal(restored.querySelector('.tl-toggle').getAttribute('aria-expanded'), 'true');
  });
  check('fetch failure has persistent retry explanation', () => assert.match(host.querySelector('.native-subagent-notice').textContent, /读取失败/));
  const blockedRead = ui.refresh();
  resolveQuery({ ok: false, code: 'subagent_storage_inside_project' }); await blockedRead;
  check('storage overlap explains the blocked read without losing existing rows', () => {
    assert.match(host.querySelector('.native-subagent-notice').textContent, /数据目录.*项目/);
    assert.equal(host.querySelectorAll('.tl-native-subagent').length, 60);
  });
  check('cancel failure notice precedes long task disclosure', () => assert.equal(first.querySelector('.native-subagent-error').nextElementSibling, first.querySelector('.tl-more')));
  uiStore.observe(frame({ ...task(2, { revision: 2 }), name: '<img src=x onerror="evil()">', result: { summary: '<script>evil()</script>', truncated: true } }));
  check('hostile task name remains inert', () => assert.equal(host.querySelector('img,script'), null));
  check('hostile task remains text', () => assert.match(host.textContent, /<img/));
  const cleanup = { ...task(2, { revision: 3, state: 'completed', cleanup: 'unknown',
    result: { summary: '已完成的结果', truncated: false } }), canCancel: true };
  uiStore.observe(frame(cleanup));
  const cleanupRow = host.querySelectorAll('.tl-native-subagent')[1];
  const cleanupAction = cleanupRow.querySelector('.native-subagent-cancel');
  check('terminal task exposes cleanup using the existing button', () => assert.equal(cleanupAction.textContent, '重试清理'));
  cleanupAction.focus(); cleanupAction.click();
  resolveCancel({ version: 1, tasks: [{ ...cleanup, revision: 4, cleanup: 'confirmed', canCancel: false }] }); await tick();
  check('confirmed cleanup preserves terminal status and result', () => {
    assert.equal(cleanupRow.querySelector('.tl-status').textContent, '已完成');
    assert.match(cleanupRow.textContent, /已完成的结果/);
    assert.equal(cleanupAction.getAttribute('aria-disabled'), 'true');
  });
  cleanupAction.blur();
  check('confirmed cleanup action hides after focus leaves', () => assert.equal(cleanupAction.hidden, true));
  uiStore.observe(frame(stopFailed));
  const verified = ui.refresh();
  resolveQuery({ version: 1, tasks: [...uiStore.get(parent).tasks.values()], cursor: null }); await verified;
  const stopRow = host.querySelectorAll('.tl-native-subagent')[2], stopRetry = stopRow.querySelector('.native-subagent-cancel');
  check('failed parent stop offers only the scoped retry cleanup action', () => {
    assert.equal(stopRetry.hidden, false); assert.equal(stopRetry.textContent, '重试清理');
    assert.equal(stopRow.querySelector('.tl-status').textContent, '取消中');
    assert.match(stopRow.textContent, /资源清理状态未知/);
  });
  const beforeRetry = cancels.length;
  stopRetry.focus(); stopRetry.click(); stopRetry.click();
  check('in-flight retry is single and sends no runtime owner', () => {
    assert.equal(cancels.length, beforeRetry + 1); assert.deepEqual(cancels.at(-1), { parent, taskIds: [stopFailed.taskId] });
  });
  resolveCancel({ version: 1, tasks: [stopFailed] }); await tick();
  resolveQuery({ version: 1, tasks: [...uiStore.get(parent).tasks.values()], cursor: null }); await tick();
  check('a failed retry keeps the error and retry control visible', () => {
    assert.match(stopRow.querySelector('.native-subagent-error').textContent, /清理未获确认/);
    assert.equal(stopRetry.getAttribute('aria-disabled'), 'false');
  });
  stopRetry.click();
  resolveCancel({ version: 1, tasks: [{ ...stopFailed, state: 'cancelled', revision: 6, cleanup: 'confirmed', canCancel: false }] }); await tick();
  check('cleanup success confirms cancellation without offering recovery', () => {
    assert.equal(stopRow.querySelector('.tl-status').textContent, '已取消');
    assert.equal(stopRetry.getAttribute('aria-disabled'), 'true'); stopRetry.blur(); assert.equal(stopRetry.hidden, true);
  });
  ui.dispose(); check('dispose detaches native view', () => assert.equal(host.childElementCount, 0));
  const badBlock = renderSubagentHistoryBlock({ id: 'b', kind: 'assistant', text: '<img src=x onerror="evil()"> [bad](javascript:evil())' });
  check('child Markdown uses safe renderer', () => assert.equal(badBlock.querySelector('img,script,[href^="javascript:"]'), null));
  check('unknown child record not guessed', () => assert.equal(renderSubagentHistoryBlock({ kind: 'raw', args: 'SECRET' }), null));
  const safeTool = renderSubagentHistoryBlock({ kind: 'tools', tools: [{ id: 't', name: 'bash', state: 'success', args: 'SECRET', details: 'SECRET', output: 'SECRET' }] });
  check('child tools do not expose raw fields', () => assert.doesNotMatch(safeTool.textContent, /SECRET/));
  check('child tool status is native projection', () => assert.equal(safeTool.querySelector('.tl-item').dataset.status, 'success'));
  const blocks = timelineFromMessages([{ role: 'user', content: 'child task' }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'safe thought' }, { type: 'text', text: 'safe answer' }] }]).blocks;
  check('real timelineFromMessages blocks all render', () => assert.ok(blocks.every(block => renderSubagentHistoryBlock(block))));
  const trigger = document.createElement('button'); trigger.textContent = '执行过程'; document.body.append(trigger); trigger.focus();
  const historyRequests = []; let answerHistory;
  openSubagentHistory({ parent, task: task(), read: body => { historyRequests.push(body); return new Promise(resolve => { answerHistory = resolve; }); } });
  check('child history has return-parent control', () => assert.equal(document.activeElement.classList.contains('native-subagent-return'), true));
  check('history only sends task ID and stable parent', () => assert.deepEqual(historyRequests[0], { parent, taskId: id(1), limit: 50 }));
  answerHistory({ version: 1, entries: blocks.map((b, i) => ({ ...b, id: 'native-entry:' + i })), cursor: 'history2' }); await tick();
  check('history has content beyond parent summary', () => assert.match(document.querySelector('.native-subagent-history-output').textContent, /child task.*safe thought.*safe answer/s));
  document.querySelector('.native-subagent-history-more').click();
  check('history supports next opaque cursor', () => assert.equal(historyRequests.at(-1).cursor, 'history2'));
  answerHistory({ version: 1, entries: [{ id: 'native-entry:3', kind: 'assistant', text: 'page two' }], cursor: null, truncated: true }); await tick();
  check('later process page is appended', () => assert.match(document.querySelector('.native-subagent-history-output').textContent, /page two/));
  check('truncation is explicit', () => assert.match(document.querySelector('.native-subagent-history').textContent, /已截断/));
  document.querySelector('.native-subagent-return').click();
  check('return parent restores trigger focus', () => assert.equal(document.activeElement, trigger));
  openSubagentHistory({ parent, task: task(), read: async () => ({ ok: false, code: 'history_unavailable' }) }); await tick();
  check('history unavailable is not empty/success', () => assert.match(document.querySelector('.native-subagent-history').textContent, /执行记录不可用/));
  check('history failure offers retry', () => assert.equal(document.querySelector('.native-subagent-history-more').textContent, '重试'));
  closeModal();
  setUiLanguage('en');
  try {
    let page = 0;
    openSubagentHistory({ parent, task: task(), read: async () => ++page === 1 ? {
      version: 1, entries: [{ id: 'one', kind: 'user', text: '核对任务' }], cursor: 'next', truncated: true,
    } : { ok: false } });
    await tick();
    const history = document.querySelector('.native-subagent-history');
    check('English history separates localized controls and native content', () => {
      assert.match(history.textContent, /Back to parent conversation.*1 entry · 1 page · More available.*Task核对任务.*Some entries were truncated/s);
      assert.equal(history.querySelector('.native-subagent-history-more').textContent, 'Load more');
    });
    history.querySelector('.native-subagent-history-more').click(); await tick();
    check('English history retains earlier content when a page fails', () => {
      assert.match(history.textContent, /核对任务.*Could not load more entries/s);
      assert.equal(history.querySelector('.native-subagent-history-more').textContent, 'Retry');
    });
  } finally { closeModal(); setUiLanguage('zh-CN'); }
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const runtime = fs.readFileSync(path.join(__dirname, '../public/runtime-conversation.js'), 'utf8');
  check('Classic has reconnect refresh', () => assert.match(app, /classicSubagentTasks\.refresh\(\)/));
  const { runtimeTaskParent } = await import('../public/subagent-scope.js');
  check('Runtime has shared native view for established sessions and skips provisional drafts', () => {
    assert.match(runtime, /subagentTasks\.setParent\(runtimeTaskParent\(r, store\.backendInstance\(\)\)/);
    const item = { conversationId: other.conversationId, kind: 'project', nativeSessionId: 'native' };
    assert.equal(runtimeTaskParent({ item: { ...item, provisional: true } }, 'backend'), null);
    assert.equal(runtimeTaskParent({ item: { ...item, kind: 'subagent' } }, 'backend'), null);
    const target = runtimeTaskParent({ item, branchEpoch: 3 }, 'backend');
    assert.equal(target.kind, 'runtime');
    assert.equal(target.conversationId, other.conversationId);
    assert.equal(target.scope.branchEpoch, 3);
    assert.equal(target.scope.backendInstance, 'backend');
  });
  check('Runtime history disables native control', () => assert.match(runtime, /readOnly: Boolean\(view.history\) \|\| !r\?\.owner/));
  check('app native authority only observes explicit channel', () => assert.match(app, /evt\.type === 'subagent_task'/));
  check('nested runtime payload cannot grant native task authority', () => assert.doesNotMatch(app, /evt\.event\?\.type === 'subagent_task'/));
  check('native styles loaded after shared styles', () => assert.ok(document.querySelector('link[href="/subagent-tasks.css"]')));
  console.log(`Native subagent UI: ${passed}/${passed}; jsdom contracts, not layout evidence`);
})().catch(error => { console.error(error); process.exitCode = 1; });
