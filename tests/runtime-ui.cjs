const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
(async () => {
  let checks = 0; const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };
  const dom = new JSDOM('<button id="opener">会话</button><div id="modal" hidden><div id="modalCard"></div></div><div id="confirmLayer" hidden><div id="confirmCard"></div></div><div id="toasts"></div>', { url: 'http://127.0.0.1/' });
  global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
  const { openRuntimeSessions, observeRuntimeEvent, configureRuntimeSessions } = await import('../public/runtime-sessions.js');
  const owner = id => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: id, workspaceEpoch: 'epoch', conversationId: id, runtimeId: id, runtimeGeneration: 'one', sessionId: id });
  const A = owner('A'), B = owner('B'), records = [A, B].map(o => ({ conversationId: o.conversationId, workspace: { branch: o.conversationId, projectId: 'project' }, owner: o, lifecycle: 'ready', activity: 'idle' }));
  const requests = [], processReads = []; let completeStop, processGate, impactGate, probeSignal;
  global.fetch = async (_url, opts = {}) => ({ json: async () => {
    if (!opts.body) return { ok: true, backendInstance: 'backend', items: records };
    const b = JSON.parse(opts.body); requests.push(b);
    if (b.action === 'process') {
      processReads.push(b.args.action);
      if (processGate) return processGate.promise;
      return { ok: true, available: true, enabled: true, generation: 1,
        processes: [{ name: 'fixture-worker', id: 'one', state: 'ready', revision: 1 }] };
    }
    if (b.action === 'restart-impact') {
      probeSignal = opts.signal;
      if (impactGate) return impactGate.promise;
      return { ok: true, version: 'a'.repeat(64), impact: { turn: false, processes: 1, approvals: 0,
        compaction: false, unknown: false, writes: false, children: 0, deliveries: 0 } };
    }
    if (b.command?.type === 'prompt') {
      const record = records.find(record => record.conversationId === b.owner?.conversationId);
      if (record) record.activity = 'running';
    }
    if (b.command?.type === 'abort') return new Promise(resolve => completeStop = resolve);
    if (b.action === 'read') return { ok: true, data: { messages: [] } };
    return { ok: true };
  } });
  const until = async predicate => { for (let n = 0; n < 100; n++) { if (predicate()) return; await new Promise(r => setImmediate(r)); } throw Error('ui_fixture_timeout'); };
  const modal = document.querySelector('#modalCard'), btn = text => [...modal.querySelectorAll('button')].find(b => b.textContent === text);
  document.querySelector('#opener').focus(); openRuntimeSessions({ path: '/fixture' }); await until(() => modal.querySelectorAll('[data-conversation-id]').length === 2);
  ok('列表读取不会spawn', !requests.some(r => r.action === 'start'));
  const delta = (o, seq, text) => observeRuntimeEvent({ type: 'runtime_event', owner: o, eventSequence: seq, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } } });
  delta(A, 1, '<img onerror=evil> A'); delta(B, 1, 'Only B');
  ok('A文本作为文本显示，无HTML解析', modal.querySelector('pre').textContent.includes('<img') && !modal.querySelector('img'));
  const input = modal.querySelector('textarea'); input.value = 'draft A'; input.dispatchEvent(new dom.window.Event('input'));
  modal.querySelector('[data-conversation-id="B"]').click(); await until(() => requests.some(r => r.action === 'focus' && r.owner.conversationId === 'B'));
  ok('切B展示B输出，保存A草稿', modal.querySelector('pre').textContent === 'Only B' && input.value === '');
  delta(A, 2, 'late A'); ok('后台A事件不能落到B DOM', !modal.querySelector('pre').textContent.includes('late A'));
  input.value = 'task B'; input.dispatchEvent(new dom.window.Event('input')); btn('发送').click(); await until(() => requests.some(r => r.command?.message === 'task B'));
  ok('发送captured B完整owner', requests.find(r => r.command?.message === 'task B').owner.workspaceId === 'B');
  await until(() => !btn('停止').disabled); btn('停止').click(); await until(() => completeStop);
  modal.querySelector('[data-conversation-id="A"]').click(); await until(() => input.value === 'draft A');
  records.find(record => record.conversationId === 'A').activity = 'idle';
  completeStop({ ok: true }); await until(() => !btn('发送').disabled);
  ok('迟到B Stop响应不丢A草稿或内容', input.value === 'draft A' && modal.querySelector('pre').textContent.includes('late A'));
  ok('Stop发给B而非当前UI A', requests.find(r => r.command?.type === 'abort').owner.conversationId === 'B');
  const approval = (o, seq) => observeRuntimeEvent({ type: 'runtime_event', owner: o, eventSequence: seq,
    event: { type: 'extension_ui_request', id: 'shared-approval', method: 'confirm', title: 'Approve fixture ' + o.conversationId } });
  approval(A, 3); const capturedAConfirm = btn('允许一次');
  ok('A审批handler可捕获', capturedAConfirm && modal.textContent.includes('Approve fixture A'));
  approval(B, 2); modal.querySelector('[data-conversation-id="B"]').click();
  await until(() => modal.textContent.includes('Approve fixture B'));
  capturedAConfirm.click(); await until(() => requests.some(r => r.command?.type === 'extension_ui_response'));
  const answered = requests.filter(r => r.command?.type === 'extension_ui_response');
  ok('捕获A审批后切B，相同approval id仍只发给A完整owner', answered.length === 1 && answered[0].owner.conversationId === 'A'
    && answered[0].owner.workspaceId === 'A' && answered[0].command.id === 'shared-approval' && answered[0].command.confirmed === true);
  await until(() => !btn('允许一次').disabled);
  ok('迟到A审批不会清除B独立审批', modal.textContent.includes('Approve fixture B') && !!btn('允许一次'));
  const focusables = [...modal.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),[tabindex="0"]')];
  focusables.at(-1).focus(); document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  ok('Tab不逃出dialog', document.activeElement === focusables[0]);
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })); ok('Shift Tab反向循环', document.activeElement === focusables.at(-1));
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  ok('Escape关闭并恢复入口焦点', document.querySelector('#modal').hidden && document.activeElement.id === 'opener');
  delta(B, 3, 'closed dialog'); ok('关闭后事件不恢复DOM', modal.children.length === 0);
  let centralId = null;
  await new Promise(r => setImmediate(r));
  configureRuntimeSessions({ focusView: id => { centralId = id; } });
  const blurs = () => requests.filter(r => r.action === 'blur').length;
  const beforeBlur = blurs();
  openRuntimeSessions({ path: '/fixture' }); await until(() => modal.querySelectorAll('[data-conversation-id]').length === 2);
  modal.querySelector('[data-conversation-id="A"]').click(); await until(() => centralId === 'A');
  await new Promise(r => setImmediate(r));
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await new Promise(r => setImmediate(r));
  ok('中央接管后 Escape 不撤销会话 focus', document.querySelector('#modal').hidden && blurs() === beforeBlur);
  openRuntimeSessions({ path: '/fixture' }); await until(() => modal.querySelectorAll('[data-conversation-id]').length === 2);
  const compactionId = '2647d853-8eec-4af7-a180-0244d04e3272';
  const stateA = props => observeRuntimeEvent({ type: 'runtime_state', owner: A, item: { ...records[0], ...props } });
  stateA({ revision: 1, compacting: true, compactionId, compactionUnconfirmed: true });
  ok('独立会话压缩未确认时保留草稿并允许停止', btn('发送').disabled && !btn('停止').disabled
    && modal.textContent.includes('压缩状态未确认') && modal.querySelector('textarea').value === 'draft A');
  completeStop = null;
  btn('停止').click(); btn('停止').click(); await until(() => completeStop);
  ok('独立会话只停止一次原压缩请求', requests.filter(r => r.command?.compactionId === compactionId).length === 1
    && requests.at(-1).owner.conversationId === 'A' && requests.at(-1).command.type === 'abort');
  stateA({ revision: 2, compacting: false });
  completeStop({ ok: false, error: 'OBSOLETE_ABORT' }); await until(() => !btn('发送').disabled);
  ok('已结束的压缩不会覆盖下次操作', !modal.textContent.includes('OBSOLETE_ABORT') && btn('停止').disabled
    && modal.querySelector('textarea').value === 'draft A');
  btn('关闭').click(); await new Promise(r => setImmediate(r));
  ok('已在中央查看会话时打开关闭弹窗不 blur', blurs() === beforeBlur && centralId === 'A');
  const child = { ...records[0], conversationId: 'child', kind: 'subagent', owner: owner('child'),
    workspace: { ...records[0].workspace, branch: 'reserved-child' } };
  records.unshift(child);
  openRuntimeSessions({ path: '/fixture' });
  await until(() => modal.querySelector('[data-conversation-id="A"]'));
  ok('独立会话选择器跳过子代理，即使它是第一条记录', !modal.querySelector('[data-conversation-id="child"]')
    && modal.querySelector('[data-conversation-id="A"]').getAttribute('aria-pressed') === 'true');
  const { setRuntimeTransport, seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  const layer = document.getElementById('confirmLayer');
  const box = modal.querySelector('.runtime-processes');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  btn('开发进程').click(); await until(() => box.querySelector('.wt-row'));
  const oldStop = [...box.querySelectorAll('button')].find(b => b.textContent === '停止');
  processGate = Promise.withResolvers(); btn('日志').click(); await until(() => processReads.at(-1) === 'logs');
  records[1] = { ...records[1], revision: 20, owner: { ...A, runtimeGeneration: 'new' } };
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items: records });
  processGate.resolve({ ok: true, lines: [{ text: 'stale log' }] }); oldStop.click(); await tick();
  ok('换代立即撤销旧行，迟到日志和旧停止按钮均失效', !box.children.length && processReads.join() === 'status,logs');
  processGate = Promise.withResolvers(); btn('开发进程').click(); await until(() => processReads.length === 3);
  setRuntimeTransport({ online: false }); setRuntimeTransport({ online: true });
  processGate.resolve({ ok: true, available: true, processes: [{ name: 'stale worker' }] }); await tick();
  ok('断线前的进程状态不能在重连后恢复', !box.children.length);
  processGate = null; btn('开发进程').click(); await until(() => box.querySelector('.wt-row'));
  setRuntimeTransport({ online: false }); ok('断线立即撤掉已渲染的进程行', !box.children.length);
  setRuntimeTransport({ online: true });
  const choose = id => modal.querySelector('[data-conversation-id="' + id + '"]').click();
  impactGate = Promise.withResolvers(); btn('重启').click(); await until(() => probeSignal);
  impactGate.resolve({ ok: false, code: 'maintenance' });
  const panelNotice = modal.querySelector('.wt-notice');
  await until(() => !btn('重启').disabled && panelNotice.textContent);
  const priorError = panelNotice.textContent;
  choose('B'); await tick();
  ok('切换独立会话时不显示前一会话的重启错误', !panelNotice.textContent.includes(priorError));
  choose('A'); await tick(); probeSignal = null;
  impactGate = Promise.withResolvers(); btn('重启').click(); await until(() => probeSignal);
  choose('B'); choose('A');
  ok('面板 A → B → A 立即中止旧核对请求', probeSignal.aborted);
  impactGate.resolve({ ok: true }); await until(() => !btn('重启').disabled);
  impactGate = null; btn('重启').click(); await until(() => !layer.hidden);
  const yes = layer.querySelector('.danger');
  choose('B'); choose('A'); await until(() => layer.hidden); yes.click(); await tick();
  ok('面板切换撤销确认且旧确认不能重放', !requests.some(r => r.action === 'restart'));
  btn('重启').click(); await until(() => !layer.hidden);
  btn('关闭').click();
  await tick();
  ok('面板关闭不留下可执行的重启确认', layer.hidden && !requests.some(r => r.action === 'restart'));
  console.log(`Runtime UI: ${checks}/${checks}`);
})().catch(e => { console.error(e); process.exitCode = 1; });
