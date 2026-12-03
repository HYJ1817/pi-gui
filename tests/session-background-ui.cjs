const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom'); const { bundle } = require('./esm-bundle.cjs');
const root = path.resolve(__dirname, '..'); let passed = 0;
const dom = new JSDOM(fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), { url: 'http://fixture.invalid', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window, d = w.document;
w.TextEncoder = TextEncoder;
Object.defineProperty(w.crypto, 'subtle', { value: require('node:crypto').webcrypto.subtle });
w.matchMedia = () => ({ matches: false, addEventListener() {} });
w.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) });
w.ResizeObserver = class { observe() {} disconnect() {} };
w.HTMLElement.prototype.scrollIntoView = () => {};
w.eval(bundle(path.join(root, 'public/session-navigation.js')).code);
const wait = () => new Promise(r => setTimeout(r, 0));
const find = text => [...d.querySelectorAll('#workSurface button')].find(e => e.textContent === text);
async function check(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
(async () => {
  Object.assign(w.S, { cwd: 'C:/fixture/A', streaming: true, state: { sessionId: 'A' } });
  const body = d.createElement('div'); body.textContent = 'A streaming tool'; d.getElementById('stream').append(body);
  const reads = [], handoffs = [], parallel = [];
  const nav = w.createSessionNavigation({ background: () => true,
    readHistory: (id, project) => new Promise(resolve => reads.push({ id, project, resolve })),
    readSessions: async () => ({ ok: true, sessions: [] }),
    continueSession: async (...args) => handoffs.push(args), newSession: async (...args) => handoffs.push(args),
    createParallel: project => parallel.push(project) });
  const project = { path: w.S.cwd, name: 'A project' }, b = { id: 'B', sessionId: 'native-B', title: 'B' };
  await check('A running -> B view does not clear messages, stop or switch the original session', async () => {
    assert.equal(nav.open(b, project), true); assert.equal(w.S.streaming, true);
    assert.equal(w.S.state.sessionId, 'A'); assert.equal(body.isConnected, true);
    reads[0].resolve({ ok: true, messages: [{ role: 'assistant', text: 'B history', userIndex: 0 }] }); await wait();
    assert.ok(d.getElementById('workSurface').textContent.includes('B history'));
  });
  await check('fallback without a Runtime launcher cannot submit B into A', async () => {
    find('继续此会话').click(); await wait(); assert.equal(handoffs.length, 0);
    assert.ok(d.getElementById('workSurface').textContent.includes('同一工作目录'));
  });
  await check('B draft is isolated and persistent in the existing draft store', async () => {
    const input = d.querySelector('#workSurface textarea'); input.value = 'B draft'; input.dispatchEvent(new w.Event('input'));
    assert.equal(w.readDraftText(w.draftKey(w.hashKey(project.path), w.hashKey('native-B'))), 'B draft');
    nav.open({ current: true }, project); assert.equal(w.workspaceView(), 'chat'); assert.equal(body.isConnected, true);
    nav.open(b, project); assert.equal(d.querySelector('#workSurface textarea').value, 'B draft');
  });
  await check('rapid B/C switch rejects the late B response', async () => {
    nav.open({ id: 'C', title: 'C' }, project);
    reads[2].resolve({ ok: true, messages: [{ role: 'assistant', text: 'current C' }] });
    reads[1].resolve({ ok: true, messages: [{ role: 'assistant', text: 'stale B' }] }); await wait();
    assert.ok(d.getElementById('workSurface').textContent.includes('current C'));
    assert.ok(!d.getElementById('workSurface').textContent.includes('stale B'));
  });
  await check('browsing another project preserves A cwd and the original stream', async () => {
    assert.equal(nav.openProject({ path: 'C:/fixture/other', name: 'Other' }), true); await wait();
    assert.equal(w.S.cwd, project.path); assert.equal(w.S.streaming, true); assert.equal(body.isConnected, true);
  });
  await check('fallback without a Runtime launcher preserves draft and explicit isolated launch', async () => {
    assert.equal(nav.newDraft(project), true); assert.equal(handoffs.length, 0);
    find('在独立工作区新建并行会话').click(); assert.equal(parallel.length, 1); assert.equal(parallel[0].path, project.path);
    find('创建此会话').click(); await wait(); assert.equal(handoffs.length, 0);
  });
  await check('search results without native IDs use distinct persistent draft keys', async () => {
    nav.open({ id: 'search-B' }, project);
    const input = d.querySelector('#workSurface textarea'); input.value = 'search B draft'; input.dispatchEvent(new w.Event('input'));
    nav.open({ id: 'search-C' }, project); assert.equal(d.querySelector('#workSurface textarea').value, '');
    assert.equal(w.readDraftText(w.draftKey(w.hashKey(project.path), 'history-' + w.hashKey('search-B'))), 'search B draft');
  });
  await check('new draft transfer requires its acknowledgement and a new native session in the same workspace generation', async () => {
    w.S.streaming = false; w.S.workspaceGeneration = 2;
    const restored = [], requests = [];
    const transfer = w.createSessionNavigation({ background: () => true,
      newSession: async (p, text, id) => { requests.push(id); return true; }, restoreNewDraft: text => restored.push(text) });
    transfer.newDraft(project); const input = d.querySelector('#workSurface textarea');
    input.value = 'scoped new draft'; input.dispatchEvent(new w.Event('input')); find('创建此会话').click(); await wait();
    w.S.state.sessionId = 'new-native';
    transfer.observeResponse({ command: 'get_state', success: true }); assert.equal(restored.length, 0);
    transfer.observeResponse({ command: 'new_session', id: requests[0], success: true, _replay: true });
    transfer.observeResponse({ command: 'get_state', success: true }); assert.equal(restored.length, 0);
    transfer.observeResponse({ command: 'new_session', id: requests[0], success: true });
    w.S.workspaceGeneration = 3; transfer.observeResponse({ command: 'get_state', success: true }); assert.equal(restored.length, 0);
    w.S.workspaceGeneration = 2; transfer.observeResponse({ command: 'get_state', success: true });
    assert.deepEqual(restored, ['scoped new draft']);
    assert.equal(w.readDraftText(w.draftKey(w.hashKey(project.path), w.hashKey('new-native'))), 'scoped new draft');
  });
  await check('ordinary B auto-opens its own Runtime while A runs; late launch cannot steal C', async () => {
    w.S.streaming=true;const launches=[];
    const concurrent=w.createSessionNavigation({background:()=>true,readHistory:async()=>({ok:true,messages:[]}),
      openRuntime:(session,project,text,intent)=>new Promise(resolve=>launches.push({session,project,text,intent,resolve}))});
    concurrent.open(b,project);await wait();assert.equal(launches.length,1);assert.equal(w.S.state.sessionId,'new-native');assert.equal(w.S.streaming,true);
    const input=d.querySelector('#workSurface textarea');input.value='typed while opening B';input.dispatchEvent(new w.Event('input'));
    assert.equal(launches[0].intent.getDraft(),'typed while opening B');
    concurrent.open({id:'C',sessionId:'native-C'},project);await wait();assert.equal(launches.length,2);
    assert.equal(launches[0].intent.isCurrent(),false);assert.equal(launches[1].intent.isCurrent(),true);
    launches[0].resolve({ok:true});launches[1].resolve({ok:true});await wait();
  });
  await check('New Chat reuses a local project draft and calls the launcher only with a first message', async () => {
    const sends = [];
    const other = { path: 'C:/fixture/other', name: 'Other' };
    const composer = w.createSessionNavigation({ background: () => false,
      sendNewDraft: (project, message, intent) => new Promise(resolve => sends.push({ project, message, intent, resolve })) });
    const input = () => d.querySelector('#workSurface textarea');
    const edit = text => { input().value = text; input().dispatchEvent(new w.Event('input')); };
    assert.equal(composer.newDraft(project), true);
    while (input().readOnly) await wait();
    edit('   '); find('发送').click();
    edit('first task');
    for (let i = 0; i < 10; i++) composer.newDraft(project);
    assert.equal(input().value, 'first task');
    assert.equal(d.activeElement, input());
    assert.equal(sends.length, 0);
    find('发送').click(); find('发送').click();
    assert.deepEqual(sends.map(({ project, message }) => [project.path, message]), [[project.path, 'first task']]);
    composer.newDraft(other);
    while (input().readOnly) await wait();
    assert.equal(input().value, '');
    assert.equal(sends[0].intent.isCurrent(), false);
    sends[0].resolve({ ok: false, error: 'fixture startup failed' }); await wait();
    composer.newDraft(project);
    assert.equal(input().value, 'first task');
    assert.match(d.getElementById('workSurface').textContent, /fixture startup failed/);
    find('发送').click();
    assert.equal(sends[1].intent, sends[0].intent, 'retry reuses the same launch request');
    sends[1].resolve({ ok: true }); await wait();
    assert.equal(input().value, '');
    const hash = require('node:crypto').createHash('sha256').update(project.path).digest('hex');
    assert.equal(w.readDraftText(w.draftKey(hash, 'new-project')), '');
  });
  await check('successful first send can leave the draft before its receipt without poisoning the next draft', async () => {
    const sent = [];
    const next = w.createSessionNavigation({ sendNewDraft: async (_project, text) => {
      sent.push(text);
      w.showChat();
      return { ok: true };
    } });
    const input = () => d.querySelector('#workSurface textarea');
    next.newDraft(project);
    while (input().readOnly) await wait();
    input().value = 'successful first send'; input().dispatchEvent(new w.Event('input'));
    find('发送').click(); await wait();
    assert.equal(w.workspaceView(), 'chat');
    next.newDraft(project);
    while (input().readOnly) await wait();
    assert.deepEqual(sent, ['successful first send']);
    assert.equal(input().value, '');
    assert.equal(d.querySelector('.new-session-status').textContent, '');
  });
  await check('reload during a pending receipt requires review with the original request', async () => {
    const project = { path: 'C:/fixture/in-flight-reload' };
    let sends = 0, originalRequest, recoveredRequest;
    const options = {
      sendNewDraft: (_project, _text, intent) => {
        sends++; originalRequest = intent.requestId;
        return new Promise(() => {});
      },
      configureNewDraft: async (_project, text, intent) => {
        recoveredRequest = intent.requestId;
        assert.equal(text, 'possibly accepted');
        w.showChat(); return { ok: true };
      },
      reviewNewDraft: async () => { throw Error('no conversation receipt yet'); },
    };
    const input = () => d.querySelector('#workSurface textarea');
    const first = w.createSessionNavigation(options);
    first.newDraft(project); while (input().readOnly) await wait();
    input().value = 'possibly accepted'; input().dispatchEvent(new w.Event('input'));
    find('发送').click(); await wait();
    const restored = w.createSessionNavigation(options);
    restored.newDraft(project);
    for (let i = 0; i < 100 && find('查看会话').hidden; i++) await wait();
    assert.equal(find('查看会话').hidden, false);
    assert.equal(input().readOnly, true);
    find('发送').click(); assert.equal(sends, 1);
    find('查看会话').click(); await wait();
    assert.ok(originalRequest);
    assert.equal(recoveredRequest, originalRequest);
    restored.newDraft(project); while (input().readOnly) await wait();
    assert.equal(input().value, '');
  });
  await check('first send fails closed when its reload marker cannot be persisted', async () => {
    let sends = 0;
    const nav = w.createSessionNavigation({ sendNewDraft: async () => { sends++; return { ok: true }; } });
    nav.newDraft({ path: 'C:/fixture/storage-refused' });
    const input = d.querySelector('#workSurface textarea');
    while (input.readOnly) await wait();
    input.value = 'keep this draft'; input.dispatchEvent(new w.Event('input'));
    const prototype = Object.getPrototypeOf(w.localStorage), setItem = prototype.setItem;
    prototype.setItem = () => { throw Error('fixture quota'); };
    try {
      find('发送').click(); await wait();
      assert.equal(sends, 0);
      assert.equal(input.value, 'keep this draft');
      assert.match(d.querySelector('.new-session-status').textContent, /无法保存发送状态/);
    } finally { prototype.setItem = setItem; }
  });
  await check('colliding legacy paths remain isolated and an ambiguous receipt cannot resend on reload', async () => {
    const a = { path: 'C:/fixture/project-1kt5w1c' }, b = { path: 'C:/fixture/project-1e2q0cr' };
    assert.equal(w.hashKey(a.path), w.hashKey(b.path));
    let sends = 0, reviewed;
    const options = { sendNewDraft: async () => (++sends, { ok: false, unconfirmed: true, conversationId: 'fixture-conversation' }),
      reviewNewDraft: async (project, id, text) => { reviewed = [project.path, id, text]; return { ok: true }; } };
    const nav = w.createSessionNavigation(options);
    const input = () => d.querySelector('#workSurface textarea');
    nav.newDraft(a); while (input().readOnly) await wait();
    input().value = 'only A'; input().dispatchEvent(new w.Event('input'));
    nav.newDraft(b); while (input().readOnly) await wait();
    assert.equal(input().value, '');
    nav.newDraft(a); find('发送').click(); await wait();
    assert.equal(sends, 1);
    const rebuilt = w.createSessionNavigation(options);
    rebuilt.newDraft(a);
    for (let i = 0; i < 100 && find('查看会话').hidden; i++) await wait();
    assert.equal(find('查看会话').hidden, false);
    find('发送').click(); assert.equal(sends, 1);
    assert.equal(input().value, 'only A');
    find('查看会话').click(); await wait();
    assert.deepEqual(reviewed, [a.path, 'fixture-conversation', 'only A']);
  });
  console.log(`Session background UI: ${passed}/${passed}; failed=0`);
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => dom.window.close());
