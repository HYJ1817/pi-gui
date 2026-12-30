'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const A = 'history-A', B = 'history-B';
const model = 'demo-small';
const catalog = { available: true, reason: '', evidence: { source: 'codex', transport: 'stdio',
  scope: 'dedicated', production: true, account: 'yes', handshake: 'yes', catalog: 'yes' }, models: [{ id: model, name: 'Offline Small' }] };
const turn = (prompt, text, status = 'completed') => ({ prompt, text, status, turnId: 'turn-1', denied: 0 });
const row = (id, extra = {}) => ({ id, model, title: id, revision: 1, updatedAt: 123,
  cleanupPending: false, status: 'idle', turns: [turn(id, 'answer ' + id)], live: null, ...extra });

async function setup(t, options = {}) {
  const { window } = new JSDOM('<main></main>', { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const globals = ['window', 'document', 'HTMLElement', 'Node', 'getComputedStyle', 'CustomEvent',
    'requestAnimationFrame', 'cancelAnimationFrame', 'Event', 'MutationObserver'];
  const saved = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  globals.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: window[key] }));
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const { mountConversations } = await import('../public/agent-conversations.js');
  const host = document.querySelector('main');
  const calls = [], profiles = [];
  const handlers = { read: ({ id }) => id ? row(id) : { items: [row(A), row(B)] }, probe: () => catalog, ...options.handlers };
  const invoke = async (name, params) => {
    calls.push([name, params]);
    return handlers[name](params);
  };
  const owners = [];
  const mount = args => {
    const owner = mountConversations(host, { invoke, material: options.material,
      onProfile: p => profiles.push(p), ...args });
    owners.push(owner);
    return owner;
  };
  const owner = mount();
  t.after(() => {
    owners.forEach(o => o.dispose());
    window.close();
    globals.forEach((key, i) => {
      if (saved[i]) Object.defineProperty(globalThis, key, saved[i]);
      else delete globalThis[key];
    });
  });
  await owner.ready;
  const get = key => host.querySelector('[data-conversation="' + key + '"]');
  const click = async key => {
    const b = get(key);
    assert(b && !b.disabled && !b.closest('[hidden]'), key);
    b.click();
    await tick();
  };
  const fill = value => {
    get('prompt').value = value;
    get('prompt').dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const pick = async (value, name = 'history') => {
    const trigger = host.querySelector('[data-field=codex-' + name + ']');
    assert(!trigger.disabled, name);
    trigger.getBoundingClientRect = () => ({ top: 100, left: 10, right: 190, bottom: 128, width: 180, height: 28 });
    trigger.click();
    await tick();
    const entry = [...document.querySelectorAll('[role=option]')].find(n => n.dataset.value === value);
    assert(entry, value);
    entry.click();
    await tick();
  };
  const draft = async prompt => {
    await click('new');
    await click('probe');
    await pick(model, 'model');
    fill(prompt);
    await click('review');
  };
  return { owner, mount, host, calls, profiles, handlers, click, get, fill, pick, draft };
}

test('browsing and cancelling never probe or launch, per-chat drafts survive A → new → B → A', async t => {
  const { click, pick, get, fill, calls, host } = await setup(t);
  await pick(A);
  fill('A draft');
  await click('new');
  assert.equal(get('prompt').value, '');
  fill('independent');
  await click('cancel');
  assert.equal(get('prompt').value, 'A draft');
  await pick(B);
  fill('B draft');
  await pick(A);
  assert.equal(get('prompt').value, 'A draft');
  assert.match(host.textContent, /answer history-A/);
  await click('new');
  assert.equal(get('prompt').value, 'independent');
  assert(calls.every(([name]) => name === 'read'));
});

test('explicit catalog, safe preview, quota, changed material, no duplicate send, no inline material', async t => {
  const material = { digest: 'a'.repeat(64), text: '<img src=x>', included: [{}], excluded: [], truncated: false };
  const request = deferred();
  const { draft, get, host, profiles, calls, click } = await setup(t, { material: () => material,
    handlers: { submit: () => request.promise } });
  await draft('hello');
  assert.deepEqual(profiles, [catalog]);
  assert.match(host.textContent, /OpenAI.*额度.*费用/);
  assert.equal(host.querySelector('img'), null);
  assert.equal(host.querySelector('.ac-material').textContent, material.text);
  material.digest = 'b'.repeat(64);
  await click('confirm');
  assert.equal(get('prompt').value, 'hello');
  assert.match(host.textContent, /材料已变化/);
  assert(!calls.some(([name]) => name === 'submit'));
  await click('review');
  await click('confirm');
  get('confirm').click();
  const sends = calls.filter(([name]) => name === 'submit');
  assert.equal(sends.length, 1);
  const { commandId, ...payload } = sends[0][1];
  assert.match(commandId, /^[a-z0-9-]{36}$/);
  assert.deepEqual(payload, { revision: 0, model, prompt: 'hello', confirm: true });
  request.resolve(row(A, { turns: [turn('hello', '<script>text</script>')] }));
  await tick();
  assert.equal(get('prompt').value, '');
  assert.equal(host.querySelector('script'), null);
  assert.match(host.textContent, /<script>text/);
});

const workbuddy = 'workbuddy/deepseek-v4.1-flash';
const raccoon = 'raccoon/sn-deepseek-v4-1-flash-1214';
const routed = { ...catalog, evidence: { source: 'codex', transport: 'stdio', scope: 'dedicated',
  handshake: 'yes', account: 'local', catalog: 'yes', production: true },
  models: [{ id: workbuddy, name: 'Display A' }, { id: raccoon, name: 'Display B' }] };

test('Codex review binds the local Magpie destination and quota to the exact model, including resumed chats', async t => {
  let material = { digest: 'a'.repeat(64), text: 'only selected text', included: [{}], excluded: [], truncated: false };
  const saved = row(A, { model: raccoon, driverScope: 'dedicated' });
  const { click, fill, pick, host, get, calls, profiles, handlers } = await setup(t, { material: () => material, handlers: {
    probe: () => routed, read: ({ id }) => id ? saved : { items: [saved] },
    submit: cmd => row(A, { model: cmd.model, revision: 2, turns: [...saved.turns, turn(cmd.prompt, 'done')] }),
  } });
  await click('new');
  await click('probe');
  assert.deepEqual(profiles, [routed]);
  await pick(workbuddy, 'model');
  fill('review this');
  await click('review');
  const summary = () => host.querySelector('.ac-summary').textContent;
  function verify(id, provider, other) {
    const text = summary();
    assert.ok(text.includes(id));
    assert.ok(text.includes('Codex 经本地 Magpie') && text.includes(provider + ' 额度'));
    assert.ok(!text.includes(other) && !text.includes('OpenAI'));
    assert.match(text, /独立会话.*上下文.*当前问题.*附加材料/);
    assert.match(text, /仅允许所选文本.*不发送项目其他文件.*不能写入.*调用工具/);
  }
  verify(workbuddy, 'WorkBuddy', '小浣熊');
  assert.equal(host.querySelector('.ac-material').textContent, material.text);
  await click('edit');
  handlers.probe = () => catalog;
  await click('probe');
  assert.equal(get('review').disabled, true);
  await pick(model, 'model');
  await click('review');
  assert.match(summary(), /OpenAI.*额度.*费用/);
  assert.doesNotMatch(summary(), /Magpie|WorkBuddy|小浣熊/);
  await click('edit');
  material = null;
  await pick(A);
  fill('follow up');
  assert.equal(get('review').disabled, true);
  handlers.probe = () => routed;
  await click('probe');
  await click('review');
  verify(raccoon, '小浣熊', 'WorkBuddy');
  assert.match(summary(), /不附加材料/);
  assert.equal(calls.some(([method]) => method === 'submit'), false);
  await click('confirm');
  const sends = calls.filter(([method]) => method === 'submit');
  assert.equal(sends.length, 1);
  const { commandId, ...payload } = sends[0][1];
  assert.deepEqual(payload, { id: A, revision: 1, model: raccoon, prompt: 'follow up', confirm: true });
  assert.equal(get('prompt').value, '');
});

test('model IDs keep the original grammar except for the two exact Magpie routes', async t => {
  const { click, handlers, get, host, profiles, pick, fill } = await setup(t);
  await click('new');
  fill('draft');
  for (const id of ['workbuddy/other', raccoon + '-extra', workbuddy.toUpperCase(), 'magpie/' + workbuddy,
    'raccoon/../model', 'other/model', workbuddy + ' ', 'a'.repeat(129), '.invalid']) {
    handlers.probe = () => ({ ...routed, models: [...routed.models, { id, name: 'WorkBuddy' }] });
    await click('probe');
    assert.equal(get('review').disabled, true, id);
    assert.equal(profiles.length, 0);
  }
  const plain = 'A0._-' + 'z'.repeat(123);
  handlers.probe = () => ({ ...catalog, models: [{ id: plain, name: 'WorkBuddy' }] });
  await click('probe');
  await pick(plain, 'model');
  await click('review');
  assert.match(host.textContent, /OpenAI.*额度/);
  await click('edit');
  handlers.probe = () => ({ ...routed, evidence: { scope: 'simulation', production: false } });
  await click('probe');
  await pick(raccoon, 'model');
  await click('review');
  assert.match(host.textContent, /仅发送至离线模拟端，不消耗真实额度/);
  assert.equal(get('confirm').textContent, '确认模拟发送');
});

test('first submission polls only matching command, interrupt waits for final status and preserves draft', async t => {
  const pending = deferred(), live = deferred();
  const { draft, handlers, click, get, calls, host } = await setup(t, { handlers: {
    submit: () => pending.promise, interrupt: () => ({ requested: true }) } });
  await draft('hello');
  await click('confirm');
  const { commandId } = calls.at(-1)[1];
  const running = row(A, { revision: 0, status: 'running', commandId, turns: [],
    live: { commandId, text: 'partial', denied: 1 } });
  handlers.read = ({ id }) => {
    if (!id) return { items: [row(B, { status: 'running', commandId: 'someone-else' }), running] };
    assert.equal(id, A);
    live.resolve();
    return running;
  };
  const timeout = setTimeout(() => live.reject(Error('no readback')), 4000);
  try { await live.promise; } finally { clearTimeout(timeout); }
  await tick();
  assert.match(host.textContent, /partial/);
  await click('interrupt');
  assert.deepEqual(calls.find(([n]) => n === 'interrupt')[1], { id: A, commandId });
  assert(get('interrupt').disabled);
  pending.resolve(row(A, { turns: [turn('hello', '', 'interrupted')] }));
  await tick();
  assert.equal(get('prompt').value, 'hello');
  assert.match(host.textContent, /已中断/);
  assert(get('interrupt').hidden);
});

test('rejects stale reads after A → B → A, remount discards late probe and old prompt', async t => {
  const slow = deferred(), check = deferred();
  let count = 0;
  const { pick, fill, get, click, mount, host, profiles } = await setup(t, { handlers: {
    probe: () => check.promise,
    read: ({ id }) => !id ? { items: [row(A), row(B)] } : id === A && !count++ ? slow.promise : row(id),
  } });
  await pick(A);
  await pick(B);
  await pick(A);
  fill('private draft');
  slow.resolve(row(A, { turns: [turn('stale', 'old result')] }));
  await tick();
  assert.doesNotMatch(host.textContent, /old result/);
  await click('probe');
  await mount({ invoke: async () => ({ items: [] }) }).ready;
  check.resolve(catalog);
  await tick();
  assert.equal(get('prompt').value, '');
  assert.deepEqual(profiles, []);
  assert(!document.querySelector('[role=option]'));
});

test('late completion after switching preserves other conversation, no automatic resend on errors', async t => {
  const work = deferred();
  const { click, pick, draft, fill, get, host, calls, handlers } = await setup(t,
    { handlers: { submit: () => work.promise } });
  await draft('A outgoing');
  await click('confirm');
  await pick(B);
  fill('B typed');
  work.resolve(row(A, { turns: [turn('A outgoing', 'private answer')] }));
  await tick();
  assert.equal(get('prompt').value, 'B typed');
  assert.doesNotMatch(host.textContent, /private answer/);
  handlers.submit = () => { throw Error('unknown'); };
  await click('review');
  await click('confirm');
  assert.equal(get('prompt').value, 'B typed');
  assert.match(host.textContent, /结果未知/);
  assert(get('review').hidden);
  await click('refresh');
  await click('acknowledge');
  assert(!get('review').disabled);
  assert.equal(calls.filter(([name]) => name === 'submit').length, 2);
});

test('lost POST can recover exact cleanup receipt without losing unknown draft or starting a second process', async t => {
  const { handlers, draft, click, get, host, calls } = await setup(t);
  let current;
  handlers.submit = ({ commandId }) => {
    current = row(A, { commandId, status: 'unknown', revision: 0, turns: [], cleanupPending: true, cleanupRetryable: true });
    handlers.read = ({ id }) => id ? current : { items: [row(B), current] };
    throw Error('cleanup_pending');
  };
  handlers.cleanup = ({ id }) => {
    assert.equal(id, A);
    current = { ...current, cleanupPending: false };
    return { released: true };
  };
  await draft('pending');
  await click('confirm');
  assert.match(host.textContent, /清理尚未确认/);
  assert.equal(get('prompt').value, 'pending');
  await click('cleanup');
  assert(get('cleanup').hidden && get('review').hidden);
  assert.match(host.textContent, /结果未知/);
  await click('new');
  assert.equal(get('prompt').value, '');
  await click('cancel');
  assert.equal(get('prompt').value, 'pending');
  assert.equal(calls.filter(([name]) => name === 'submit').length, 1);
});

test('probe failures close the model gate, simulation label is explicit and failed turns retain input', async t => {
  const { handlers, click, get, fill, pick, host, profiles } = await setup(t, { handlers: {
    probe: () => ({ available: false, models: [], reason: 'login_required' }) } });
  await click('new');
  fill('try again');
  await click('probe');
  assert(get('review').disabled);
  assert.match(host.textContent, /独立登录/);
  handlers.probe = () => ({ ...catalog, evidence: { scope: 'simulation', production: false } });
  await click('probe');
  await pick(model, 'model');
  await click('review');
  assert.match(host.textContent, /离线模拟/);
  assert.equal(profiles.at(-1).evidence.production, false);
  handlers.submit = () => row(A, { turns: [turn('try again', 'partial', 'failed')] });
  await click('confirm');
  assert.match(host.textContent, /失败/);
  assert.equal(get('prompt').value, 'try again');
  handlers.probe = () => { throw Error('SECRET_FIXTURE'); };
  await click('probe');
  assert(get('review').disabled);
  assert.doesNotMatch(host.textContent, /SECRET_FIXTURE/);
});

test('empty, invalid and truncated material never become a sendable confirmation', async t => {
  let value = { digest: 'abc', text: 'x', included: [], excluded: [], truncated: false };
  const { draft, click, get, calls } = await setup(t, { material: () => value });
  await draft('prompt');
  for (const extra of [{ included: 1, truncated: true }, { included: 1, excluded: 2 }, { digest: '' }]) {
    value = { ...value, ...extra };
    await click('review');
    assert(get('confirm').disabled);
  }
  assert(!calls.some(([method]) => method === 'submit'));
});

test('host must explicitly qualify the exact Magpie routes, history and unsent drafts stay readable', async t => {
  const saved = row(A, { model: raccoon, driverScope: 'dedicated' });
  const { click, get, fill, pick, handlers, host, calls } = await setup(t, {
    handlers: { read: ({ id }) => id ? saved : { items: [saved] } },
  });
  await pick(A);
  fill('private follow-up');
  for (const [profile, reason] of [
    [{ available: false, models: [], reason: 'dedicated_profile_missing' }, /Magpie.*历史/],
    [{ available: false, models: [], reason: 'qualification_required' }, /Magpie.*历史/],
    [{ available: false, models: [], reason: 'invalid_configuration' }, /Magpie 配置无效/],
    [{ available: false, models: [], reason: 'storage_unverified' }, /存储目录.*停用发送/],
    [{ available: false, models: [], reason: 'profile_changed' }, /配置已变更.*原配置/],
    [{ available: false, models: [], reason: 'not_installed' }, /未找到/],
    [{ available: false, models: [], reason: 'version_mismatch' }, /版本不兼容/],
    [{ ...routed, evidence: undefined }, /授权/],
    [{ ...routed, evidence: catalog.evidence }, /授权/],
    [{ ...routed, evidence: { ...routed.evidence, production: false } }, /授权/],
    [{ ...routed, models: [...routed.models, ...catalog.models] }, /授权/],
  ]) {
    handlers.probe = () => profile;
    await click('probe');
    assert.match(host.querySelector('.ac-hint[role=status]:not([hidden])').textContent, reason);
    assert(get('review').disabled);
    const setup = host.querySelector('.ac-setup');
    assert.equal(!setup.hidden, ['dedicated_profile_missing', 'invalid_configuration'].includes(profile.reason));
    if (!setup.hidden) assert.match(setup.textContent, /同时.*PI_GUI_REVIEW_PROJECT.*绝对路径.*PI_GUI_CODEX_CONFIG.*绝对路径/);
    assert.equal(get('prompt').value, 'private follow-up');
    assert.match(host.textContent, /answer history-A/);
  }
  assert(!calls.some(([name]) => name === 'submit'));
});

test('native rejection is a known refusal and allows a corrected prompt only after fresh review', async t => {
  const { draft, get, fill, host, click, calls, handlers } = await setup(t, {
    handlers: { submit() { throw Error('native_rejected'); } },
  });
  await draft('initial');
  await click('confirm');
  assert.match(host.textContent, /拒绝.*未接收/);
  assert.doesNotMatch(host.textContent, /结果未知/);
  assert.equal(get('prompt').value, 'initial');
  assert(!get('prompt').readOnly && get('acknowledge').hidden);
  fill('corrected');
  get('confirm').click();
  assert.equal(calls.filter(([m]) => m === 'submit').length, 1);
  handlers.submit = p => row(A, { commandId: p.commandId, turns: [turn(p.prompt, 'success')] });
  await click('review');
  await click('confirm');
  assert.equal(get('prompt').value, '');
  assert.deepEqual(calls.filter(([m]) => m === 'submit').map(([, p]) => p.prompt), ['initial', 'corrected']);
});

test('delivery refusal remains visible through cleanup and the unsent draft survives placeholder removal', async t => {
  const { handlers, draft, click, get, host, calls, fill } = await setup(t);
  let current;
  for (const unbound of [true, false]) {
    handlers.submit = ({ commandId }) => {
      current = row(A, { commandId, revision: 0, turns: [], cleanupPending: true, cleanupRetryable: true,
        unbound, sendError: unbound ? 'login_required' : 'native_rejected' });
      handlers.read = ({ id }) => id ? current : { items: current ? [current] : [] };
      throw Error('cleanup_pending');
    };
    handlers.cleanup = () => {
      current = unbound ? null : { ...current, cleanupPending: false, cleanupRetryable: false };
      return { released: true };
    };
    if (unbound) await draft('new question');
    else await click('review');
    await click('confirm');
    assert.match(host.textContent, /清理尚未确认/);
    assert.match(host.textContent, unbound ? /登录 Codex/ : /拒绝.*未接收/);
    assert.doesNotMatch(host.textContent, /结果未知/);
    await click('cleanup');
    assert.equal(get('prompt').value, 'new question');
    assert(get('cleanup').hidden && !get('prompt').readOnly);
    if (!unbound) {
      assert.match(host.textContent, /拒绝.*未接收/);
      fill('edited');
      assert.doesNotMatch(host.textContent, /拒绝.*未接收/);
    }
  }
  assert.equal(calls.filter(([name]) => name === 'submit').length, 2);
});

test('lost cleanup receipt leaves history readable and uneditable, only explicit retry permission enables cleanup', async t => {
  let retryable = false;
  const saved = () => row(A, { cleanupPending: true, cleanupRetryable: retryable });
  const { pick, get, calls, host, click } = await setup(t, { handlers: {
    read: ({ id }) => id ? saved() : { items: [saved()] },
  } });
  await pick(A);
  for (const value of [false, undefined]) {
    retryable = value;
    await click('refresh');
    assert.match(host.textContent, /无法核实.*人工确认.*原进程已退出.*另开对话/);
    assert.match(host.textContent, /answer history-A/);
    assert(get('cleanup').disabled && get('prompt').readOnly && get('review').hidden);
    get('cleanup').click();
    assert(!calls.some(([m]) => m === 'cleanup'));
  }
  await click('new');
  assert(!get('prompt').readOnly);
  retryable = true;
  await pick(A);
  assert(!get('cleanup').disabled && !get('cleanup').hidden);
});
