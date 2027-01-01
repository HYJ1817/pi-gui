'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { testTemp } = require('./fixtures/test-temp.cjs');

const tick = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const material = { text: 'selected text', digest: 'f'.repeat(64), included: [{ kind: 'file', path: 'one.js' }],
  excluded: [], truncated: false };
const profiles = ['pi', 'codex'].map(id => ({ id, name: id, available: true, models: [{ id: id + '-1', name: id + ' model' }] }));
const scope = { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch', conversationId: 'conversation',
  nativeSessionId: 'native', branchEpoch: 0 };

async function setup(t, adapters = {}) {
  const { window } = new JSDOM('<textarea id="parent">parent draft</textarea><main></main>',
    { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const globals = ['window', 'document', 'HTMLElement', 'Node', 'getComputedStyle', 'CustomEvent', 'requestAnimationFrame'];
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  globals.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: window[key] }));
  const { mountDelegations } = await import('../public/agent-delegations.js');
  const { createDelegations } = await import('../server/agent-delegations/index.js');
  const { createStoreDisk } = await import('../server/subagents/store-fs.js');
  const commands = [], sent = [], delivered = [];
  const service = createDelegations({
    dataDir: testTemp('pi-agent-delegations-ui-'), isCurrent: () => true,
    createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }),
    dispatch: async (_, msg) => {
      sent.push(msg);
      return { status: 'completed', text: '<img src=x onerror=bad()> ' + msg.target,
        threadId: msg.threadId || msg.target, turnId: msg.id };
    },
    deliver: async (_, msg) => { delivered.push(msg); return { accepted: true }; }, ...adapters,
  });
  const host = document.querySelector('main'), get = key => host.querySelector('[data-ad="' + key + '"]');
  const fill = (key, value) => {
    const field = get(key);
    field.value = value;
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  async function invoke(method, command) {
    if (method === 'read') { assert.deepEqual(command, {}); return service.read(scope); }
    assert.equal(method, 'act');
    assert.equal(Object.hasOwn(command, 'material'), false);
    commands.push(command);
    const writing = command.type === 'delegate' || command.type === 'followup';
    return service.act(scope, writing ? { ...command, material } : command);
  }
  let control;
  function mount({ invoke: request = invoke, readPermit = () => null, ...options } = {}) {
    control = mountDelegations(host, { profiles, material: () => material, ...options,
      invoke: async (method, params) => {
        if (method !== 'pendingPermit') return request(method, params);
        assert.deepEqual(params, {});
        return { permit: await readPermit() };
      } });
    return control;
  }
  t.after(() => {
    control?.dispose();
    window.close();
    globals.forEach((key, i) => {
      if (previous[i]) Object.defineProperty(globalThis, key, previous[i]);
      else delete globalThis[key];
    });
  });
  return { host, get, fill, mount, sent, delivered, commands, invoke, service };
}

test('qualification, explicit material and a confirmed read are required', async t => {
  const ui = await setup(t);
  for (const choices of [[], profiles.map(p => ({ ...p, available: false, reason: 'private raw reason' })),
    [{ ...profiles[0], models: [] }], [{ ...profiles[0], available: 'true' }]]) {
    await ui.mount({ profiles: choices }).ready;
    assert.equal(ui.get('delegate').disabled, true);
    assert.match(ui.host.textContent, /只能查看/);
    assert.doesNotMatch(ui.host.textContent, /private raw/);
  }
  for (const selected of [null, { ...material, truncated: true }, { ...material, excluded: [{}] }]) {
    await ui.mount({ material: selected ? () => selected : null }).ready;
    ui.fill('pi', 'question');
    assert.equal(ui.get('delegate').disabled, true);
  }
  for (const [reason, label] of [['dedicated_profile_missing', /尚未配置/], ['login_required', /需要登录/],
    ['evidence_expired', /已过期/]]) {
    await ui.mount({ profiles: [{ ...profiles[1], available: false, reason }] }).ready;
    assert.match(ui.host.textContent, label);
    assert.equal(ui.get('delegate').disabled, true);
  }
  await ui.mount({ invoke: async () => { throw Error('do not echo'); } }).ready;
  ui.fill('pi', 'question');
  assert.match(ui.host.textContent, /读取失败/);
  assert.doesNotMatch(ui.host.textContent, /还没有委派|do not echo/);
  assert.equal(ui.get('delegate').disabled, true);
  assert.equal(ui.commands.length, 0);
});

const viaPi = [profiles[0], { ...profiles[1], viaPi: true }];
const confirmed = cmd => ({ ok: true, requestId: cmd.commandId, expiresAt: Date.now() + 300000 });

test('unreadable history exposes only live Stop, preserves the independent owner permit and hides old bodies', async t => {
  const ui = await setup(t);
  const completed = await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const id = crypto.randomUUID();
  let unavailable = false, stopping = true, fail = true;
  const calls = [];
  const readPermit = () => ({ target: 'codex', model: 'codex-1', requestId: permitId, expiresAt: Date.now() + 120000 });
  const permitId = crypto.randomUUID();
  async function invoke(method, params) {
    if (method === 'read') {
      if (unavailable) throw Error('stale_parent');
      return ui.invoke(method, params);
    }
    calls.push({ method, params });
    if (method === 'activeStops') return { items: stopping ? [{ id }] : [] };
    assert.equal(method, 'stopActive');
    if (fail) throw Error('ledger_busy');
    stopping = false;
    return { ok: true, id };
  }
  await ui.mount({ invoke, readPermit }).ready;
  assert.ok(ui.get('deliver'));
  unavailable = true;
  ui.get('refresh').click();
  await tick();
  assert.ok(ui.get('stop'));
  assert.equal(ui.get('delegate'), null);
  assert.equal(ui.get('deliver'), null);
  assert.equal(ui.get('followup'), null);
  assert.doesNotMatch(ui.host.textContent, /onerror=bad/);
  assert.equal(ui.host.querySelector('[data-batch="' + completed.item.id + '"]'), null);
  await ui.mount({ invoke, readPermit }).ready;
  assert.ok(ui.get('revoke'));
  ui.get('stop').click();
  await tick();
  assert.match(ui.host.textContent, /分支记录读取失败/);
  assert.match(ui.host.textContent, /记录正在写入/);
  fail = false;
  ui.get('stop').click();
  await tick();
  assert.match(ui.host.textContent, /分支记录读取失败/);
  assert.match(ui.host.textContent, /已请求停止，尚未确认退出/);
  assert.equal(ui.get('stop'), null);
  const stops = calls.filter(call => call.method === 'stopActive');
  assert.equal(stops.length, 2);
  assert.deepEqual(stops[0], stops[1]);
  assert.deepEqual(stops[0].params, { id, commandId: stops[0].params.commandId });
  unavailable = false;
  ui.get('refresh').click();
  await tick();
  assert.ok(ui.get('deliver'));
  assert.doesNotMatch(ui.host.textContent, /分支记录读取失败/);
});

for (const outcome of ['listed before acknowledgement', 'listed after acknowledgement', 'unconfirmed']) {
  test('a Stop sent from readable history and then ' + outcome, async t => {
    const ui = await setup(t);
    const id = crypto.randomUUID(), other = crypto.randomUUID();
    const stop = Promise.withResolvers(), inventory = Promise.withResolvers();
    const batch = { id, status: 'dispatching', revision: 1, receipt: { state: 'waiting' },
      members: [{ id: crypto.randomUUID(), target: 'pi', model: 'pi-1', status: 'dispatching' }] };
    const listed = { items: [{ id }, { id: other }] };
    const commands = [];
    let unavailable = false, inventoryReads = 0;
    const control = batchId => ui.host.querySelector('[data-batch="' + batchId + '"] [data-ad="stop"]');
    await ui.mount({ invoke(method, params) {
      if (method === 'read') {
        if (unavailable) throw Error('stale_parent');
        return { items: [batch] };
      }
      if (method === 'activeStops') return ++inventoryReads === 1 ? inventory.promise : listed;
      commands.push({ method, params });
      if (method === 'act') return stop.promise;
      assert.equal(method, 'stopActive');
      assert.equal(params.id, id);
      return { ok: true, id };
    } }).ready;
    control(id).click();
    unavailable = true;
    ui.get('refresh').click();
    await tick();
    assert.equal(inventoryReads, 1);
    assert.equal(ui.get('delegate'), null);
    if (outcome !== 'listed after acknowledgement') {
      inventory.resolve(listed);
      await tick();
      assert.equal(control(id)?.disabled, true);
      assert.equal(control(other)?.disabled, false);
    }
    if (outcome === 'unconfirmed') stop.reject(Error('ledger_busy'));
    else stop.resolve({ ok: true, item: { ...batch, stopRequested: true, status: 'stop_requested' } });
    await tick();
    inventory.resolve(listed);
    await tick();
    assert.equal(control(other)?.disabled, false);
    assert.deepEqual(commands.map(({ method }) => method), ['act']);
    if (outcome === 'unconfirmed') {
      assert.match(ui.host.textContent, /记录正在写入/);
      assert.equal(control(id)?.disabled, false);
      control(id).click();
      await tick();
      assert.deepEqual(commands.map(({ method }) => method), ['act', 'stopActive']);
    }
    assert.equal(control(id), null);
    assert.match(ui.host.textContent, /已请求停止，尚未确认退出/);
  });
}

test('late unreadable-history Stop lookup does not reappear after a view is replaced', async t => {
  const ui = await setup(t);
  const pending = Promise.withResolvers();
  const id = crypto.randomUUID();
  const old = ui.mount({ invoke(method) {
    if (method === 'read') throw Error('stale_parent');
    assert.equal(method, 'activeStops');
    return pending.promise;
  } });
  await tick();
  await ui.mount().ready;
  pending.resolve({ items: [{ id }] });
  await old.ready;
  assert.equal(ui.get('stop'), null);
  assert.doesNotMatch(ui.host.textContent, new RegExp(id));
});

test('live Stop is usable and the owner permit can still recover after a slow lookup', async t => {
  const ui = await setup(t);
  const permit = Promise.withResolvers();
  const saved = { target: 'codex', model: 'codex-1', requestId: crypto.randomUUID(), expiresAt: Date.now() + 120000 };
  const id = crypto.randomUUID(), stops = [];
  let running = true;
  const view = ui.mount({ readPermit: () => permit.promise, invoke(method, params) {
    if (method === 'read') throw Error('stale_parent');
    if (method === 'activeStops') return { items: running ? [{ id }] : [] };
    assert.equal(method, 'stopActive');
    assert.equal(params.id, id);
    stops.push(params);
    running = false;
    return { ok: true, id };
  } });
  await tick();
  assert.equal(ui.get('stop')?.disabled, false);
  ui.get('stop').click();
  await tick();
  assert.equal(stops.length, 1);
  assert.equal(ui.get('stop'), null);
  assert.equal(ui.get('refresh').disabled, false);
  assert.match(ui.host.textContent, /已请求停止，尚未确认退出/);
  permit.resolve(saved);
  await view.ready;
  assert.ok(ui.get('revoke'));
});

test('a late ordinary operation cannot remove independent Stop and revoke controls', async t => {
  const ui = await setup(t);
  await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const id = crypto.randomUUID(), delivery = Promise.withResolvers(), calls = [];
  const saved = { target: 'codex', model: 'codex-1', requestId: crypto.randomUUID(), expiresAt: Date.now() + 120000 };
  let unavailable = false;
  await ui.mount({ readPermit: () => saved, invoke(method, params) {
    if (method === 'read') {
      if (unavailable) throw Error('stale_parent');
      return ui.invoke(method, params);
    }
    if (method === 'activeStops') return { items: [{ id }] };
    calls.push({ method, params });
    if (method === 'act' && params.type === 'deliver') return delivery.promise;
    assert.equal(method, 'stopActive');
    return { ok: true, id };
  } }).ready;
  ui.get('deliver').click();
  unavailable = true;
  ui.get('refresh').click();
  await tick();
  assert.equal(ui.get('stop')?.disabled, false);
  delivery.reject(Error('stale_parent'));
  await tick();
  assert.equal(ui.get('stop')?.disabled, false);
  assert.equal(ui.get('refresh').disabled, false);
  assert.ok(ui.get('revoke'));
  assert.equal(ui.get('deliver'), null);
  assert.doesNotMatch(ui.host.textContent, /onerror=bad/);
  ui.get('stop').click();
  await tick();
  assert.deepEqual(calls.map(({ method }) => method), ['act', 'stopActive']);
});

test('a late stale-parent operation cannot hide newer confirmed history', async t => {
  const ui = await setup(t);
  await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const delivery = Promise.withResolvers();
  let reads = 0, stopLookups = 0;
  await ui.mount({ invoke(method, params) {
    if (method === 'read') { reads++; return ui.invoke(method, params); }
    if (method === 'activeStops') { stopLookups++; return { items: [] }; }
    assert.equal(params.type, 'deliver');
    return delivery.promise;
  } }).ready;
  ui.get('deliver').click();
  ui.get('refresh').click();
  await tick();
  assert.equal(reads, 2);
  delivery.reject(Error('stale_parent'));
  await tick();
  assert.equal(ui.get('deliver')?.disabled, false);
  assert.equal(stopLookups, 0);
  assert.doesNotMatch(ui.host.textContent, /分支记录读取失败/);
});

test('an explicit refresh can restore history after an older operation degrades it', async t => {
  const ui = await setup(t);
  await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const historyResult = ui.service.read(scope);
  const delivery = Promise.withResolvers(), history = Promise.withResolvers(), stops = Promise.withResolvers();
  const activeId = crypto.randomUUID();
  let reads = 0, stopReads = 0;
  await ui.mount({ invoke(method, params) {
    if (method === 'read') return ++reads === 1 ? historyResult : history.promise;
    if (method === 'activeStops') { stopReads++; return stops.promise; }
    assert.equal(params.type, 'deliver');
    return delivery.promise;
  } }).ready;
  ui.get('deliver').click();
  ui.get('refresh').click();
  delivery.reject(Error('stale_parent'));
  await tick();
  assert.equal(ui.get('deliver'), null);
  assert.doesNotMatch(ui.host.textContent, /onerror=bad/);
  assert.match(ui.host.textContent, /分支记录读取失败/);
  assert.equal(stopReads, 1);
  history.resolve(historyResult);
  await tick();
  assert.equal(ui.get('deliver')?.disabled, false);
  assert.doesNotMatch(ui.host.textContent, /分支记录读取失败/);
  stops.resolve({ items: [{ id: activeId }] });
  await tick();
  assert.equal(ui.get('stop'), null);
  assert.equal(ui.get('deliver')?.disabled, false);
});

for (const stopFirst of [true, false]) {
  test(`verified Stop survives a ${stopFirst ? 'pending' : 'failed'} manual history read`, async t => {
    const ui = await setup(t);
    await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
      members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
    const delivery = Promise.withResolvers(), history = Promise.withResolvers(), stops = Promise.withResolvers();
    const id = crypto.randomUUID(), called = [];
    let reads = 0, active = true;
    await ui.mount({ invoke(method, params) {
      if (method === 'read') {
        if (++reads === 1) return ui.invoke(method, params);
        if (reads === 2) return history.promise;
        throw Error('unavailable');
      }
      if (method === 'activeStops') return active ? stops.promise : { items: [] };
      if (method === 'act') {
        assert.equal(params.type, 'deliver');
        return delivery.promise;
      }
      assert.equal(method, 'stopActive');
      assert.equal(params.id, id);
      called.push(params);
      active = false;
      return { ok: true, id };
    } }).ready;
    ui.get('deliver').click();
    ui.get('refresh').click();
    delivery.reject(Error('stale_parent'));
    await tick();
    if (!stopFirst) {
      history.reject(Error('unavailable'));
      await tick();
    }
    stops.resolve({ items: [{ id }] });
    await tick();
    assert.equal(ui.get('stop')?.disabled, false);
    assert.equal(ui.get('deliver'), null);
    assert.doesNotMatch(ui.host.textContent, /onerror=bad/);
    ui.get('stop').click();
    await tick();
    assert.equal(called.length, 1);
    assert.equal(ui.get('stop'), null);
    assert.match(ui.host.textContent, /已请求停止，尚未确认退出/);
    if (stopFirst) {
      assert.equal(reads, 2);
      history.reject(Error('unavailable'));
      await tick();
      assert.equal(ui.get('stop'), null);
    }
  });
}

test('dispatch polling cannot replace a manual refresh that later restores history', async t => {
  const ui = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const act = Promise.withResolvers(), history = Promise.withResolvers();
  let reads = 0, stopReads = 0;
  await ui.mount({ invoke(method) {
    if (method === 'read') return ++reads === 3 ? history.promise : { items: [] };
    if (method === 'activeStops') { stopReads++; return { items: [] }; }
    return act.promise;
  } }).ready;
  ui.fill('pi', 'submit');
  ui.get('delegate').click();
  await tick();
  assert.equal(reads, 2);
  ui.get('refresh').click();
  t.mock.timers.tick(500);
  await tick();
  act.reject(Error('stale_parent'));
  await tick();
  assert.equal(ui.get('delegate'), null);
  assert.equal(stopReads, 1);
  history.resolve({ items: [] });
  await tick();
  assert.equal(ui.get('delegate')?.disabled, false);
  assert.equal(reads, 3);
  assert.doesNotMatch(ui.host.textContent, /分支记录读取失败/);
});

test('an operation completing during a manual refresh reconciles history after it returns', async t => {
  const delivery = Promise.withResolvers(), history = Promise.withResolvers();
  const ui = await setup(t, { deliver: () => delivery.promise });
  await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const beforeDelivery = ui.service.read(scope);
  let reads = 0;
  await ui.mount({ invoke(method, params) {
    if (method === 'read' && ++reads === 2) return history.promise;
    return ui.invoke(method, params);
  } }).ready;
  ui.get('deliver').click();
  ui.get('refresh').click();
  delivery.resolve({ accepted: true });
  await tick();
  assert.equal(reads, 2);
  assert.equal(ui.get('refresh').getAttribute('aria-busy'), 'true');
  history.resolve(beforeDelivery);
  await tick();
  assert.equal(reads, 3);
  assert.equal(ui.get('deliver'), null);
  assert.match(ui.host.textContent, /父会话已接收，未核实收录/);
  assert.equal(ui.commands.length, 1);
});

for (const code of ['denied', 'stale_workspace']) {
  test(`an obsolete Stop lookup reporting ${code} revokes a recovered view`, async t => {
    const ui = await setup(t);
    const stops = Promise.withResolvers();
    let reads = 0;
    const view = ui.mount({ invoke(method) {
      if (method === 'activeStops') return stops.promise;
      assert.equal(method, 'read');
      if (++reads === 1) throw Error('stale_parent');
      return { items: [] };
    } });
    await tick();
    ui.get('refresh').click();
    await tick();
    assert.ok(ui.get('delegate'));
    stops.reject(Error(code));
    await view.ready;
    assert.equal(ui.get('delegate'), null);
    assert.equal(ui.get('stop'), null);
    assert.equal(ui.get('refresh').disabled, true);
    assert.doesNotMatch(ui.host.textContent, /selected text/);
  });
}

test('a delayed permit lookup cannot redisplay a consumed grant after history degrades', async t => {
  const ui = await setup(t);
  const saved = { target: 'codex', model: 'codex-1', requestId: crypto.randomUUID(), expiresAt: Date.now() + 120000 };
  await ui.service.act(scope, { type: 'delegate', commandId: saved.requestId, material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const lookup = Promise.withResolvers(), history = Promise.withResolvers(), calls = [];
  let reads = 0, lookups = 0;
  const other = { ...saved, requestId: crypto.randomUUID() };
  const view = ui.mount({
    readPermit: () => ++lookups === 1 ? lookup.promise : lookups === 2 ? other : saved,
    invoke(method, params) {
      if (method === 'read') {
        if (++reads === 1) return history.promise;
        throw Error('stale_parent');
      }
      if (method === 'activeStops') return { items: [] };
      calls.push(params.type);
      throw Error('stale_parent');
    },
  });
  history.resolve(ui.service.read(scope));
  await tick();
  assert.equal(ui.get('deliver')?.disabled, false);
  ui.get('deliver').click();
  await tick();
  assert.equal(ui.get('deliver'), null);
  lookup.resolve(saved);
  await view.ready;
  assert.equal(ui.get('instruction'), null);
  assert.equal(ui.get('revoke'), null);
  ui.get('refresh').click();
  await tick();
  assert.ok(ui.get('instruction')?.textContent.endsWith(other.requestId));
  ui.get('refresh').click();
  await tick();
  assert.ok(ui.get('instruction')?.textContent.endsWith(other.requestId));
  assert.deepEqual(calls, ['deliver']);
});

test('late denied and stale-workspace responses still revoke newer history and owner controls', async t => {
  const ui = await setup(t);
  await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const saved = { target: 'codex', model: 'codex-1', requestId: crypto.randomUUID(), expiresAt: Date.now() + 120000 };
  for (const code of ['denied', 'stale_workspace']) {
    const read = Promise.withResolvers(), permission = Promise.withResolvers(), delivery = Promise.withResolvers();
    let reads = 0, lookups = 0;
    const view = ui.mount({ readPermit: () => ++lookups === 1 ? permission.promise : saved, invoke(method, params) {
      if (method === 'read') return ++reads === 2 ? read.promise : ui.invoke(method, params);
      assert.equal(params.type, 'deliver');
      return delivery.promise;
    } });
    await tick();
    ui.get('deliver').click();
    ui.get('refresh').click();
    await tick();
    assert.ok(ui.get('instruction'));
    delivery.reject(Error('stale_parent'));
    await tick();
    // The first denial supersedes any later confirmation, regardless of which
    // request provided it. Held responses after that must remain inert.
    permission.reject(Error(code));
    await view.ready;
    read.resolve(await ui.invoke('read', {}));
    await tick();
    assert.equal(ui.get('refresh').disabled, true);
    for (const key of ['instruction', 'deliver', 'delegate', 'revoke', 'stop']) assert.equal(ui.get(key), null);
    assert.doesNotMatch(ui.host.textContent, /onerror=bad|selected text/);
  }
});

test('an unresolved permit lookup gates only new grants', async t => {
  const ui = await setup(t);
  const pending = Promise.withResolvers(), calls = [];
  const saved = { target: 'codex', model: 'codex-1', requestId: crypto.randomUUID(), expiresAt: Date.now() + 120000 };
  const view = ui.mount({ profiles: [viaPi[1]], readPermit: () => pending.promise, invoke(method, params) {
    if (method === 'read') return { items: [] };
    calls.push(params.type);
    return { ok: false, code: 'conflict' };
  } });
  ui.fill('codex', 'new question');
  await tick();
  assert.equal(ui.get('refresh').disabled, false);
  assert.equal(ui.get('delegate').disabled, false);
  assert.equal(ui.get('permit').disabled, true);
  ui.get('permit').click();
  assert.deepEqual(calls, []);
  pending.resolve(saved);
  await view.ready;
  assert.ok(ui.get('revoke'));
});

test('a rejected grant cannot remove a verified Stop or re-expose a failed instruction', async t => {
  const ui = await setup(t);
  const grant = Promise.withResolvers(), id = crypto.randomUUID();
  let unavailable = false;
  await ui.mount({ profiles: [viaPi[1]], invoke(method, params) {
    if (method === 'read') {
      if (unavailable) throw Error('stale_parent');
      return { items: [] };
    }
    if (method === 'activeStops') return { items: [{ id }] };
    assert.equal(params.type, 'permit');
    return grant.promise;
  } }).ready;
  ui.fill('codex', 'review');
  ui.get('permit').click();
  unavailable = true;
  ui.get('refresh').click();
  await tick();
  assert.equal(ui.get('stop')?.disabled, false);
  grant.reject(Error('stale_parent'));
  await tick();
  assert.equal(ui.get('refresh').disabled, false);
  assert.equal(ui.get('stop')?.disabled, false);
  assert.equal(ui.get('instruction'), null);
});

test('refresh keeps focus when branch history degrades and recovers', async t => {
  const ui = await setup(t);
  let unavailable = false, hold;
  await ui.mount({ invoke(method) {
    if (method === 'activeStops') return { items: [] };
    if (hold) return hold.promise;
    if (unavailable) throw Error('stale_parent');
    return { items: [] };
  } }).ready;
  ui.get('refresh').focus();
  for (const state of [true, false]) {
    unavailable = state;
    ui.get('refresh').click();
    await tick();
    assert.equal(document.activeElement, ui.get('refresh'));
  }
  hold = Promise.withResolvers();
  ui.get('refresh').click();
  const parent = document.querySelector('#parent');
  parent.focus();
  hold.reject(Error('stale_parent'));
  await tick();
  assert.equal(document.activeElement, parent);
});

test('a temporary permit read failure hides the instruction without losing revoke focus', async t => {
  const ui = await setup(t);
  const saved = { target: 'codex', model: 'codex-1', requestId: crypto.randomUUID(), expiresAt: Date.now() + 120000 };
  const lookup = Promise.withResolvers();
  let reads = 0;
  await ui.mount({ readPermit: () => ++reads === 1 ? saved : lookup.promise,
    invoke: () => ({ items: [] }) }).ready;
  ui.get('refresh').click();
  ui.get('revoke').focus();
  lookup.reject(Error('unavailable'));
  await tick();
  assert.equal(ui.get('instruction'), null);
  assert.equal(document.activeElement, ui.get('revoke'));
});

test('reopen recovers the owner grant without profiles, revocation survives slow or unreadable history', async t => {
  const ui = await setup(t);
  const saved = { target: 'codex', model: 'demo-small', requestId: crypto.randomUUID(), expiresAt: Date.now() + 120000 };
  const history = Promise.withResolvers(), calls = [];
  const view = ui.mount({ profiles: [], material: null, readPermit: () => saved, invoke(method, params) {
    if (method === 'read') return history.promise;
    if (method === 'activeStops') return { items: [] };
    calls.push({ method, params });
    return { ok: true };
  } });
  await tick();
  assert.ok(ui.get('instruction').textContent.endsWith(saved.requestId));
  assert.equal(ui.get('refresh').getAttribute('aria-disabled'), 'true');
  ui.get('revoke').click();
  await tick();
  history.reject(Error('stale_parent'));
  await view.ready;
  assert.equal(ui.get('instruction'), null);
  assert.equal(ui.get('delegate'), null);
  assert.match(ui.host.textContent, /已撤销/);
  assert.deepEqual(calls, [{ method: 'act', params: { type: 'revoke', commandId: saved.requestId } }]);
  await ui.mount({ readPermit: () => ({ ...saved, branchChanged: true }) }).ready;
  assert.equal(ui.get('instruction'), null);
  assert.match(ui.host.textContent, /原分支已变化/);
  assert.ok(ui.get('revoke'));
  assert.deepEqual(ui.sent, []);
});

test('stale permit reads cannot resurrect a revoked instruction or cross mounts', async t => {
  const ui = await setup(t);
  const saved = { target: 'pi', model: 'fixture/reader', requestId: crypto.randomUUID(), expiresAt: Date.now() + 90000 };
  const late = Promise.withResolvers(), stale = Promise.withResolvers();
  let read = 0;
  await ui.mount({ readPermit: () => ++read === 1 ? saved : late.promise,
    invoke: method => method === 'read' ? { items: [] } : { ok: true } }).ready;
  ui.get('refresh').click();
  ui.get('revoke').click();
  await tick();
  late.resolve(saved);
  await tick();
  assert.equal(ui.get('instruction'), null);
  assert.match(ui.host.textContent, /已撤销/);
  const old = ui.mount({ readPermit: () => stale.promise });
  await ui.mount().ready;
  stale.resolve(saved);
  await old.ready;
  assert.equal(ui.get('instruction'), null);
  assert.equal(ui.get('revoke'), null);
});

test('Pi permission requires one eligible target and verified material, revoke uses only the original UUID', async t => {
  const ui = await setup(t);
  for (const profile of [profiles[1], { ...profiles[1], viaPi: 'true' }, { ...viaPi[1], available: false }]) {
    await ui.mount({ profiles: [profile] }).ready;
    assert.equal(ui.get('permit'), null);
  }
  const selection = structuredClone(material);
  const calls = [], grant = Promise.withResolvers(), cancel = Promise.withResolvers();
  let reads = 0;
  await ui.mount({ profiles: viaPi, material: () => selection,
    readPermit: async () => calls.length ? { ...await grant.promise, target: 'codex', model: 'codex-1' } : null,
    invoke: async (method, command) => {
      if (method === 'read') { reads++; return { items: [] }; }
      assert.equal(method, 'act');
      calls.push(command);
      return command.type === 'permit' ? grant.promise : cancel.promise;
    } }).ready;
  assert.equal(ui.get('permit'), null);
  ui.get('target-codex').click();
  assert.equal(ui.get('permit'), null);
  ui.get('target-pi').click();
  assert.equal(ui.get('permit').disabled, true);
  assert.match(ui.host.textContent, /5 分钟/);
  assert.match(ui.host.textContent, /授权本身不调用模型/);
  ui.fill('codex', '  inspect only  ');
  selection.truncated = true;
  ui.get('permit').click();
  assert.equal(calls.length, 0);
  assert.equal(ui.get('permit').disabled, true);
  selection.truncated = false;
  ui.get('refresh').click();
  await tick();
  const permit = ui.get('permit');
  permit.click();
  permit.click();
  ui.get('delegate').click();
  assert.equal(calls.length, 1);
  const { commandId } = calls[0];
  assert.match(commandId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(calls[0], { type: 'permit', commandId, members: [{ target: 'codex', model: 'codex-1', prompt: 'inspect only' }] });
  ui.fill('codex', 'changed draft');
  grant.resolve(confirmed(calls[0]));
  await tick();
  assert.equal(reads, 2);
  const instruction = '调用 gui_request_readonly_review 工具，requestId 为 ' + commandId;
  assert.equal(ui.get('instruction').textContent, instruction);
  assert.equal(ui.get('codex').value, 'changed draft');
  assert.equal(document.querySelector('#parent').value, 'parent draft');
  ui.get('target-pi').click();
  ui.get('refresh').click();
  await tick();
  assert.equal(ui.get('instruction').textContent, instruction);
  const revoke = ui.get('revoke');
  revoke.click();
  revoke.click();
  cancel.resolve({ ok: true });
  await tick();
  assert.deepEqual(calls.slice(1), [{ type: 'revoke', commandId }]);
  assert.doesNotMatch(ui.host.textContent, /gui_request_readonly_review/);
  assert.match(ui.host.textContent, /已执行.*不受影响/);
  assert.equal(ui.get('permit'), null);
  assert.equal(reads, 3);
});

test('Pi permission hides unverified instructions and preserves revocation after lost responses', async t => {
  const ui = await setup(t);
  for (const reply of [cmd => ({ ...confirmed(cmd), requestId: 'other' }), cmd => ({ ...confirmed(cmd), expiresAt: 'later' }),
    () => { throw Error('private reason'); }]) {
    const calls = [];
    await ui.mount({ profiles: viaPi.slice(1), invoke: async (method, command) => {
      if (method === 'read') return { items: [] };
      calls.push(command);
      if (command.type === 'permit') return reply(command);
      if (calls.length === 2) throw Error('private reason');
      return { ok: true };
    } }).ready;
    ui.fill('codex', 'review');
    ui.get('permit').click();
    await tick();
    assert.match(ui.host.textContent, /授权.*未确认/);
    assert.doesNotMatch(ui.host.textContent, /gui_request_readonly_review|private reason/);
    ui.get('revoke').click();
    await tick();
    assert.match(ui.host.textContent, /撤销.*未确认/);
    assert.ok(!ui.get('permit') || ui.get('permit').disabled);
    ui.get('revoke').click();
    await tick();
    assert.deepEqual(calls.slice(1), Array(2).fill({ type: 'revoke', commandId: calls[0].commandId }));
    assert.equal(ui.get('permit').disabled, false);
  }
});

test('Pi permission conflicts, expired replies and revoked parent never offer a stale instruction', async t => {
  const ui = await setup(t);
  const replies = [() => { throw Error('conflict'); }, cmd => ({ ...confirmed(cmd), expiresAt: Date.now() - 1 }),
    confirmed, () => { throw Error('not_found'); }, () => { throw Error('stale_parent'); }];
  await ui.mount({ profiles: viaPi.slice(1), invoke: async (method, cmd) => {
    if (method === 'read') return { items: [] };
    return replies.shift()(cmd);
  } }).ready;
  ui.fill('codex', 'review');
  for (const text of [/已有请求/, /已过期/]) {
    ui.get('permit').click();
    await tick();
    assert.match(ui.host.textContent, text);
    assert.equal(ui.get('instruction'), null);
    assert.equal(ui.get('revoke'), null);
  }
  ui.get('permit').click();
  await tick();
  assert.ok(ui.get('instruction'));
  ui.get('revoke').click();
  await tick();
  assert.match(ui.host.textContent, /未找到可撤销/);
  assert.doesNotMatch(ui.host.textContent, /已撤销|gui_request_readonly_review/);
  ui.get('permit').click();
  await tick();
  assert.match(ui.host.textContent, /重新打开/);
  assert.equal(ui.get('permit'), null);
  assert.doesNotMatch(ui.host.textContent, /selected text/);
  assert.equal(replies.length, 0);
});

test('Pi permission expires locally, refresh detects consumption, stale callbacks cannot restore instructions', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const ui = await setup(t);
  const calls = [], late = Promise.withResolvers();
  const owner = ui.mount({ profiles: viaPi.slice(1), invoke: async (method, cmd) => {
    if (method === 'read') return ui.invoke(method, cmd);
    calls.push(cmd);
    return calls.length === 3 ? late.promise : confirmed(cmd);
  } });
  await owner.ready;
  ui.fill('codex', 'review');
  ui.get('permit').click();
  await tick();
  assert.ok(ui.get('instruction'));
  t.mock.timers.tick(300000);
  assert.equal(ui.get('instruction'), null);
  assert.equal(ui.get('revoke'), null);
  assert.match(ui.host.textContent, /已过期/);
  ui.get('permit').click();
  await tick();
  assert.notEqual(calls[0].commandId, calls[1].commandId);
  await ui.invoke('act', { ...calls[1], type: 'delegate' });
  ui.get('refresh').click();
  await tick();
  assert.equal(ui.get('instruction'), null);
  assert.equal(ui.get('revoke'), null);
  assert.ok(ui.get('deliver'));
  assert.equal(ui.delivered.length, 0);
  ui.fill('codex', 'next question');
  ui.get('permit').click();
  await ui.mount().ready;
  late.resolve(confirmed(calls[2]));
  await tick();
  assert.equal(ui.get('instruction'), null);
  assert.equal(ui.get('revoke'), null);
  assert.equal(calls.length, 3);
});

test('two targets, separate follow-up and manual return through real ledger, no parent text or automatic delivery', async t => {
  const ui = await setup(t);
  await ui.mount().ready;
  assert.match(ui.host.textContent, /本分支还没有委派/);
  assert.match(ui.host.textContent, /one\.js/);
  assert.match(ui.host.textContent, /外发.*费用/);
  ui.fill('pi', 'check A');
  ui.get('target-codex').click();
  assert.equal(ui.get('delegate').disabled, true);
  ui.fill('codex', 'check B');
  ui.get('delegate').click();
  ui.get('delegate').click();
  ui.fill('pi', 'new draft');
  await tick();
  assert.equal(ui.get('pi').value, 'new draft');
  assert.equal(ui.get('codex').value, '');
  assert.equal(ui.host.querySelector('img'), null);
  assert.deepEqual(ui.sent.map(m => m.prompt), ['check A', 'check B']);
  assert.equal(ui.commands.length, 1);
  const [batch] = ui.service.read(scope).items;
  const id = batch.members[1].id;
  ui.get('fold-' + id).click();
  ui.fill(id, 'only B');
  ui.get(id).parentElement.querySelector('button').click();
  await tick();
  assert.equal(ui.sent[2].target, 'codex');
  assert.equal(ui.sent[2].threadId, 'codex');
  assert.equal(ui.sent[2].prompt, 'only B');
  assert.match(ui.host.textContent, /已有后续追问，请查看最新回复/);
  assert.equal(ui.delivered.length, 0);
  ui.get('refresh').click();
  await tick();
  assert.equal(ui.delivered.length, 0);
  ui.get('deliver').click();
  ui.get('deliver').click();
  await tick();
  assert.equal(ui.commands.at(-1).mode, 'manual');
  assert.equal(ui.delivered.length, 1);
  assert.match(ui.host.textContent, /已接收，未核实收录/);
  assert.equal(document.querySelector('#parent').value, 'parent draft');
  assert.doesNotMatch(JSON.stringify(ui.commands), /parent draft|selected text|autoReturn/);
});

test('busy return requires another click with a new key, lost retry acknowledgement closes the action', async t => {
  const calls = [];
  const ui = await setup(t, { deliver: (_, body) => {
    calls.push(body);
    if (calls.length === 1) return { accepted: false, notSent: true, reason: 'runtime_busy' };
    throw Error('lost');
  } });
  await ui.mount().ready;
  ui.fill('pi', 'review');
  ui.get('delegate').click();
  await tick();
  const send = ui.get('deliver');
  send.click();
  send.click();
  await tick();
  assert.match(ui.host.querySelector('[role=status]').textContent, /父会话正忙.*未发送/);
  ui.get('refresh').click();
  await tick();
  assert.match(ui.host.querySelector('article').textContent, /父会话正忙.*未发送/);
  const retry = ui.get('deliver');
  assert.equal(retry.textContent, '重试带回');
  assert.equal(retry.disabled, false);
  assert.equal(calls.length, 1);
  send.click();
  retry.click();
  retry.click();
  await tick();
  const commands = ui.commands.filter(c => c.type === 'deliver');
  assert.equal(commands.length, 2);
  assert.notEqual(commands[0].commandId, commands[1].commandId);
  assert.ok(commands[1].revision > commands[0].revision);
  assert.equal(commands[1].mode, 'manual');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
  assert.match(ui.host.textContent, /带回状态未知，请勿重发/);
  assert.doesNotMatch(ui.host.textContent, /父会话正忙/);
  assert.equal(ui.get('deliver'), null);
});

test('material changes and command conflicts retain edits, uncertain retries reuse the original command key', async t => {
  const ui = await setup(t);
  const selection = structuredClone(material);
  const calls = [];
  await ui.mount({ material: () => selection, invoke: async (method, cmd) => {
    if (method === 'read') return { items: [] };
    calls.push(cmd);
    throw Error('command_conflict');
  } }).ready;
  ui.fill('pi', 'keep this question');
  selection.text = 'new preview';
  ui.get('delegate').click();
  await tick();
  assert.equal(calls.length, 0);
  assert.match(ui.host.textContent, /材料已变更/);
  for (let n = 0; n < 2; n++) {
    ui.get('delegate').click();
    await tick();
    assert.match(ui.host.textContent, /记录已变化/);
    assert.equal(ui.get('pi').value, 'keep this question');
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0].commandId, calls[1].commandId);
});

test('stop is reachable before dispatch resolves and late completion cannot offer return', async t => {
  const flight = Promise.withResolvers();
  let signal;
  const ui = await setup(t, { dispatch: async (_, msg, options) => {
    signal = options.signal;
    await flight.promise;
    return { status: 'completed', threadId: 'thread', turnId: msg.id, text: 'late reply' };
  } });
  await ui.mount().ready;
  ui.fill('pi', 'run');
  ui.get('delegate').click();
  await tick();
  assert.equal(ui.get('delegate').disabled, true);
  ui.get('stop').click();
  await tick();
  assert.equal(signal.aborted, true);
  flight.resolve();
  await tick();
  assert.equal(ui.get('deliver'), null);
  assert.match(ui.host.textContent, /已请求停止/);
  assert.equal(ui.delivered.length, 0);
});

test('stale read cannot revive replaced view, stale parent revokes controls and data', async t => {
  const ui = await setup(t);
  const first = Promise.withResolvers();
  const old = ui.mount({ invoke: () => first.promise });
  const owner = ui.mount();
  await owner.ready;
  first.resolve({ items: [{ id: 'stale' }] });
  await old.ready;
  old.dispose();
  assert.equal(ui.host.children.length, 1);
  assert.match(ui.host.textContent, /本分支还没有委派/);
  await ui.mount({ invoke: async () => { throw Error('stale_parent'); } }).ready;
  assert.doesNotMatch(ui.host.textContent, /selected text/);
  assert.match(ui.host.textContent, /重新打开/);
  assert.equal(ui.get('delegate'), null);
});

test('single Pi accepts a provider/model path and never offers native resume', async t => {
  const ui = await setup(t);
  const id = 'magpie/workbuddy/deepseek-v4.1-flash';
  await ui.mount({ profiles: [{ id: 'pi', name: 'Pi', available: true, models: [{ id, name: id }] }] }).ready;
  ui.fill('pi', 'only Pi');
  ui.get('delegate').click();
  await tick();
  assert.deepEqual(ui.sent.map(item => item.model), [id]);
  assert.match(ui.host.textContent, /一次性审阅/);
  assert.equal(ui.get('followup'), null);
  assert.ok(ui.get('deliver'));
});

test('revocation invalidates a racing read, even before the view is replaced', async t => {
  const ui = await setup(t);
  let reads = 0;
  const late = Promise.withResolvers();
  await ui.mount({ invoke: async method => {
    if (method === 'read') return ++reads === 1 ? { items: [] } : late.promise;
    throw Error('stale_parent');
  } }).ready;
  ui.fill('pi', 'submit');
  ui.get('delegate').click();
  await tick();
  late.resolve({ items: [{ id: 'batch', revision: 1, receipt: { state: 'pending' }, status: 'completed',
    members: [{ id: 'child', model: 'fixture', target: 'pi', status: 'completed', text: 'old result' }] }] });
  await tick();
  assert.doesNotMatch(ui.host.textContent, /old result|selected text/);
  assert.equal(ui.get('deliver'), null);
  assert.match(ui.host.textContent, /重新打开/);
});

test('dispatch polling cannot confirm a branch after the dispatch reports stale parent', async t => {
  const ui = await setup(t);
  const act = Promise.withResolvers();
  let reads = 0;
  await ui.mount({ invoke: method => {
    if (method === 'read') { reads++; return { items: [] }; }
    if (method === 'activeStops') return { items: [] };
    return act.promise;
  } }).ready;
  ui.fill('pi', 'submit');
  ui.get('delegate').click();
  await tick();
  assert.equal(reads, 2);
  act.reject(Error('stale_parent'));
  await tick();
  assert.equal(ui.get('delegate'), null);
  assert.match(ui.host.textContent, /分支记录读取失败/);
});

test('partial delegation keeps original replies, labels the frozen subset and never retries an unknown child', async t => {
  const attempts = [];
  const ui = await setup(t, { dispatch: async (_, task) => {
    attempts.push(task.target);
    if (task.target === 'codex') throw Object.assign(Error('private failure'), { code: 'cleanup_pending' });
    return { status: 'completed', threadId: 'pi-child', turnId: 'pi-answer', text: 'kept reply' };
  } });
  await ui.mount().ready;
  ui.fill('pi', 'check A');
  ui.get('target-codex').click();
  ui.fill('codex', 'check B');
  assert.match(ui.host.textContent, /并行.*无工具.*不可写入/);
  ui.get('delegate').click();
  await tick();
  const batch = ui.host.querySelector('[data-batch]');
  assert.equal(batch.dataset.taskState, 'partial');
  assert.match(batch.textContent, /已返回 1\/2.*缺口 1/);
  assert.match(batch.textContent, /kept reply/);
  assert.match(batch.textContent, /清理.*未确认|尚未确认.*清理/);
  assert.doesNotMatch(batch.textContent, /private failure/);
  assert.equal(ui.get('stop'), null);
  assert.equal(ui.get('followup'), null);
  assert.equal(ui.get('delegate').disabled, true);
  assert.equal(ui.get('deliver').textContent, '带回部分结果');
  assert.match(batch.textContent, /只带回.*1.*其余.*状态/);
  ui.get('deliver').click();
  await tick();
  const [delivered] = ui.delivered;
  assert.deepEqual(JSON.parse(delivered.text).members.map(m => [m.status, m.text]),
    [['completed', 'kept reply'], ['unknown', undefined]]);
  assert.equal(ui.get('deliver'), null);
  assert.deepEqual(attempts, ['pi', 'codex']);
});

test('a known running batch can stop during a slow refresh, retry a lost stop and retain a completed sibling', async t => {
  const release = Promise.withResolvers(), history = Promise.withResolvers();
  let hold = false, signal;
  const ui = await setup(t, { dispatch: async (_, task, options) => {
    if (task.target === 'codex') return { status: 'completed', text: 'keep this result', threadId: 'child', turnId: 'ok' };
    signal = options.signal;
    await release.promise;
    throw Object.assign(Error(), { code: 'stopped' });
  } });
  const attempts = [];
  const owner = ui.mount({ invoke(method, cmd) {
    if (method === 'read' && hold) return history.promise;
    if (cmd.type === 'stop') {
      attempts.push(cmd);
      if (attempts.length === 1) throw Error('lost');
    }
    return ui.invoke(method, cmd);
  } });
  await owner.ready;
  ui.fill('pi', 'wait');
  ui.get('target-codex').click();
  ui.fill('codex', 'answer');
  ui.get('delegate').click();
  await tick();
  await owner.refresh();
  const stale = ui.service.read(scope);
  assert.match(ui.host.textContent, /keep this result/);
  hold = true;
  const slow = owner.refresh();
  try {
    assert.equal(ui.get('stop').disabled, false);
    ui.get('stop').click();
    await tick();
    assert.equal(ui.get('stop').textContent, '重试停止');
    ui.get('stop').click();
    await tick();
    assert.equal(signal.aborted, true);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(ui.get('stop'), null);
    assert.equal(ui.get('followup'), null);
    assert.match(ui.host.querySelector('article').textContent, /已请求停止/);
    assert.doesNotMatch(ui.host.textContent, /本机已停止/);
  } finally {
    hold = false;
    history.resolve(stale);
    await slow;
    release.resolve();
    await tick();
  }
  assert.equal(ui.get('stop'), null);
  assert.equal(ui.get('deliver'), null);
  assert.equal(ui.get('followup'), null);
  assert.match(ui.host.textContent, /本机已停止/);
  assert.match(ui.host.textContent, /keep this result/);
  assert.equal(ui.delivered.length, 0);
});

test('an explicit refresh retries the owner-only Stop inventory after two different history failures', async t => {
  const ui = await setup(t);
  const id = crypto.randomUUID();
  let reads = 0, lookups = 0;
  const owner = ui.mount({ invoke(method) {
    if (method === 'read') throw Error(++reads === 1 ? 'stale_parent' : 'ledger_busy');
    assert.equal(method, 'activeStops');
    if (++lookups === 1) throw Error('unavailable');
    return { items: [{ id }] };
  } });
  await owner.ready;
  assert.equal(ui.get('stop'), null);
  await owner.refresh();
  assert.equal(lookups, 2);
  assert.equal(ui.get('stop').disabled, false);
  assert.equal(ui.get('delegate'), null);
  assert.equal(ui.get('deliver'), null);
});

test('an open parallel batch reveals the first reply before its sibling settles, with no hidden reads or early return', async t => {
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  const ui = await setup(t, { dispatch: async (_, task) => {
    await (task.target === 'codex' ? a : b).promise;
    return { status: 'completed', threadId: task.target, turnId: task.id, text: 'reply: ' + task.target };
  } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const owner = ui.mount({ invoke(method, params) {
    if (method === 'read') reads++;
    return ui.invoke(method, params);
  } });
  await owner.ready;
  ui.fill('pi', 'wait');
  ui.get('target-codex').click();
  ui.fill('codex', 'respond');
  ui.get('delegate').click();
  await tick();
  try {
    assert.ok(ui.get('stop'));
    const before = reads;
    ui.host.hidden = true;
    a.resolve();
    await tick();
    t.mock.timers.tick(4000);
    await tick();
    assert.equal(reads, before);
    ui.host.hidden = false;
    t.mock.timers.tick(4000);
    await tick();
    const batch = ui.host.querySelector('article');
    assert.equal(batch.dataset.taskState, 'dispatching');
    assert.match(batch.textContent, /已返回 1\/2.*执行中 1/);
    assert.match(batch.textContent, /reply: codex/);
    assert.equal(ui.get('deliver'), null);
    assert.equal(ui.get('stop').disabled, false);
    assert.equal(ui.commands.length, 1);
    const stop = ui.get('stop');
    stop.focus();
    t.mock.timers.tick(4000);
    await tick();
    assert.equal(document.activeElement, stop);
    assert.equal(ui.get('stop'), stop);
  } finally {
    b.resolve();
    await tick();
  }
  const last = reads;
  t.mock.timers.tick(8000);
  await tick();
  assert.equal(reads, last);
  assert.equal(ui.get('stop'), null);
  assert.equal(ui.get('deliver').disabled, false);
  assert.equal(ui.delivered.length, 0);
});

test('a confirmed local release after cancellation preserves the unknown remote outcome', async t => {
  let releases = 0;
  const ui = await setup(t, { dispatch: async (_, msg, { onCleanup }) => {
    onCleanup(() => { releases++; });
    throw Object.assign(Error(), { code: 'cancel_unconfirmed' });
  } });
  const { item } = await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  await ui.service.act(scope, { type: 'stop', commandId: 'stop', id: item.id });
  const control = ui.mount();
  await control.ready;
  assert.match(ui.host.textContent, /尚未确认退出/);
  ui.get('cleanup-' + item.members[0].id).click();
  await tick();
  await control.refresh();
  assert.equal(releases, 1);
  assert.equal(ui.host.querySelector('[data-batch]').dataset.taskState, 'stopped');
  assert.match(ui.host.textContent, /本机已停止/);
  assert.match(ui.host.textContent, /远端结果未确认/);
  assert.doesNotMatch(ui.host.textContent, /尚未确认退出|已请求停止，等待核对/);
  assert.equal(ui.service.read(scope).items[0].members[0].reason, 'cancel_unconfirmed');
  assert.equal(ui.get('deliver'), null);
});

test('an answer survives failed release, cleanup targets only the member and does not send again', async t => {
  let releases = 0, turns = 0;
  const ui = await setup(t, { dispatch: async (_, msg, { onCleanup }) => {
    turns++;
    onCleanup(async () => { if (++releases === 1) throw Error('private cleanup error'); });
    return { status: 'completed', text: 'verified answer', threadId: 'child', turnId: msg.id };
  } });
  const command = { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] };
  const { item } = await ui.service.act(scope, command);
  await ui.mount().ready;
  const cleanup = () => ui.get('cleanup-' + item.members[0].id);
  assert.match(ui.host.textContent, /verified answer/);
  assert.equal(ui.get('followup'), null);
  assert.ok(ui.get('deliver'));
  assert.ok(cleanup());
  cleanup().click();
  assert.equal(cleanup().disabled, true);
  await tick();
  assert.doesNotMatch(ui.host.textContent, /private cleanup error/);
  assert.ok(cleanup());
  cleanup().click();
  await tick();
  assert.equal(releases, 2);
  assert.equal(turns, 1);
  assert.equal(ui.delivered.length, 0);
  assert.equal(cleanup(), null);
  assert.ok(ui.get('followup'));
  assert.match(ui.host.textContent, /verified answer/);
  assert.equal(ui.commands[0].commandId, ui.commands[1].commandId);
  assert.deepEqual(ui.commands[0], { type: 'cleanup', id: item.members[0].id, revision: item.revision,
    commandId: ui.commands[0].commandId });
});

test('a second window and a reopened panel use the original cleanup claim after a sibling advances', async t => {
  let turns = 0, releases = 0;
  const ui = await setup(t, { dispatch: (_, msg, { onCleanup }) => {
    turns++;
    onCleanup(() => { if (msg.target === 'codex' && ++releases < 3) throw Error('offline'); });
    return { status: 'completed', text: 'answered', threadId: msg.target, turnId: msg.id };
  } });
  const { item } = await ui.service.act(scope, { type: 'delegate', commandId: 'batch', material,
    members: profiles.map(p => ({ target: p.id, model: p.models[0].id, prompt: 'one' })) });
  const [pi, codex] = item.members;
  const key = 'cleanup-' + codex.id;
  const control = ui.mount();
  await control.ready;
  const first = { type: 'cleanup', commandId: 'original', id: codex.id, revision: item.revision };
  await assert.rejects(ui.service.act(scope, first), { code: 'cleanup_pending' });
  ui.get(key).click();
  await tick();
  assert.notEqual(ui.commands[0].commandId, first.commandId);
  assert.equal(releases, 1);
  ui.get(key).click();
  await tick();
  assert.deepEqual(ui.commands[1], first);
  assert.equal(releases, 2);
  control.dispose();
  await ui.service.act(scope, { ...first, commandId: 'pi', id: pi.id });
  assert.ok(ui.service.read(scope).items[0].revision > first.revision);
  await ui.mount().ready;
  ui.get(key).click();
  await tick();
  assert.deepEqual(ui.commands[2], first);
  assert.equal(ui.get(key), null);
  assert.equal(releases, 3);
  assert.equal(turns, 2);
});

test('an unwritten answer offers save only when cleanup cannot be retried', async t => {
  const ui = await setup(t);
  await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const read = ui.service.read(scope);
  const item = read.items[0], member = item.members[0];
  delete member.cleanupConfirmed;
  Object.assign(member, { cleanupPending: true, cleanupRetryable: false, cleanupReason: 'cleanup_unconfirmed',
    settlementPending: true, canFollowUp: false });
  item.receipt.state = 'withheld';
  let saves = 0;
  await ui.mount({ invoke: async (method, command) => {
    if (method === 'read') return structuredClone(read);
    assert.equal(command.type, 'cleanup');
    assert.equal(command.id, member.id);
    saves++;
    delete member.settlementPending;
    item.revision++;
    item.receipt.state = 'pending';
    return { ok: true, item };
  } }).ready;
  const key = 'cleanup-' + member.id;
  assert.equal(ui.get(key)?.textContent, '保存结果');
  assert.equal(ui.get('deliver'), null);
  ui.get(key).click();
  await tick();
  assert.equal(saves, 1);
  assert.equal(ui.get(key), null);
  assert.match(ui.host.textContent, /结果已保存/);
  assert.doesNotMatch(ui.host.textContent, /已确认清理/);
  assert.ok(ui.get('deliver'));
  assert.equal(ui.get('followup'), null);
});

test('a screened answer does not claim the already dispatched prompt was blocked', async t => {
  let turns = 0;
  const ui = await setup(t, { dispatch: () => {
    turns++;
    return { threadId: 'review', turnId: 'turn', status: 'completed', text: 'password=hidden' };
  } });
  await ui.service.act(scope, { type: 'delegate', commandId: 'sent', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'review' }] });
  await ui.mount().ready;
  assert.equal(turns, 1);
  assert.equal(ui.service.read(scope).items[0].members[0].reason, 'sensitive_input');
  assert.match(ui.host.textContent, /回复可能含敏感内容/);
  assert.doesNotMatch(ui.host.textContent, /已阻止发送|password=hidden/);
  assert.doesNotMatch(JSON.stringify(ui.service.read(scope)), /password=hidden/);
});

test('Stop is offered only for a live sibling outside release', async () => {
  const { taskReceipt } = await import('../public/agent-task-receipt.js');
  const task = { status: 'dispatching', receipt: { state: 'waiting' }, members: [
    { target: 'codex', status: 'dispatching', cleanupPending: true, cleanupReason: 'cleanup_in_progress' },
  ] };
  const receipt = taskReceipt('delegation', task);
  assert.equal(receipt.running, 0);
  assert.equal(receipt.canStop, false);
  task.members.push({ target: 'pi', status: 'dispatching' });
  const mixed = taskReceipt('delegation', task);
  assert.equal(mixed.running, 1);
  assert.equal(mixed.canStop, true);
});

test('a stopped sibling cannot confirm a batch with another pending release', async () => {
  const { taskReceipt } = await import('../public/agent-task-receipt.js');
  const task = { stopRequested: true, receipt: { state: 'withheld' }, members: [
    { target: 'codex', status: 'completed', cleanupPending: true },
    { target: 'pi', status: 'unknown', reason: 'stopped' },
  ] };
  const receipt = taskReceipt('delegation', task);
  assert.equal(receipt.returned, 1);
  assert.equal(receipt.state, 'stop_requested');
  delete task.members[0].cleanupPending;
  assert.equal(taskReceipt('delegation', task).state, 'stopped');
});

test('unowned pending release keeps the result readable and cannot be retried in another host', async t => {
  const ui = await setup(t);
  await ui.service.act(scope, { type: 'delegate', commandId: 'old', material,
    members: [{ target: 'codex', model: 'codex-1', prompt: 'old' }] });
  const read = ui.service.read(scope);
  const member = read.items[0].members[0];
  Object.assign(member, { cleanupPending: true, cleanupRetryable: false, cleanupReason: 'cleanup_unconfirmed', canFollowUp: false });
  await ui.mount({ invoke: async () => read }).ready;
  assert.ok(ui.host.querySelector('.ad-text'));
  assert.match(ui.host.textContent, /原执行实例/);
  assert.equal(ui.get('cleanup-' + member.id), null);
  assert.equal(ui.get('followup'), null);
});
