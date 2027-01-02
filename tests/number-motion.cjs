/* Exercise the production usage owners with offline statistics. Geometry,
 * glyphs and intermediate frames need a separate Chromium run. */
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('context percentage motion', async t => {
  const { window } = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'),
    { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  t.after(() => window.close());
  global.window = window;
  global.document = window.document;
  let reduced = false, runtimeStats, runtimeRead;
  window.matchMedia = () => ({ matches: reduced, addEventListener() {} });
  global.fetch = window.fetch = async (url, options) => runtimeRead && url === '/api/runtime-sessions'
    ? runtimeRead(JSON.parse(options.body))
    : ({
    ok: true, json: async () => url === '/api/runtime-sessions' ? { ok: true, data: runtimeStats } : { ok: false },
    });
  const { S, el } = await import('../public/state.js');
  const usage = await import('../public/usage.js');
  const model = { provider: 'fixture', id: 'first', contextWindow: 100 };
  S.state = { sessionId: 'fixture-A', model };
  const { requestSessionStats, takeSessionStatsRequest } = await import('../public/session-stats.js');
  const { onResponse } = await import('../public/rpc.js');
  const read = tokens => onResponse({ type: 'response', command: 'get_session_stats', success: true,
    id: requestSessionStats(), data: { sessionId: S.state.sessionId, contextUsage: { tokens, contextWindow: 100 } },
  });
  const labels = [el.ctxPct, el.uPct];
  const layer = node => node.querySelector('.number-motion-roll');
  const plain = (node, expected) => {
    assert.equal(node.textContent, expected);
    assert.equal(node.firstElementChild, null);
  };
  const finish = node => layer(node).dispatchEvent(new window.Event('animationend', { bubbles: true }));

  await t.test('carry and borrow align from units with only the live number exposed', () => {
    read(99);
    for (const node of labels) plain(node, '99%');
    read(100);
    assert.match(el.btnCtx.getAttribute('aria-label'), /100%/);
    for (const node of labels) {
      const roll = layer(node);
      assert.equal(node.textContent, '100%');
      assert.equal(roll.getAttribute('aria-hidden'), 'true');
      assert.equal(roll.nextElementSibling.textContent, '100%');
      assert.deepEqual([...roll.children].map(d => [d.dataset.old, d.dataset.next]),
        [['', '1'], ['9', '0'], ['9', '0']]);
      assert.ok(!node.outerHTML.includes(S.state.sessionId));
      usage.renderUsageState();
      assert.equal(layer(node), roll, 'identical refresh must keep the running transition');
      finish(node);
      plain(node, '100%');
    }
    read(99);
    for (const node of labels) {
      const roll = layer(node);
      assert.ok(roll.classList.contains('number-motion-down'));
      assert.deepEqual([...roll.children].map(d => [d.dataset.old, d.dataset.next]),
        [['1', ''], ['0', '9'], ['0', '9']]);
      finish(node);
      plain(node, '99%');
    }
  });

  await t.test('stable digits, cancellation, fast updates, unknown, zero and overflow', () => {
    read(98);
    const roll = layer(el.ctxPct);
    assert.equal(roll.querySelectorAll('[data-old]').length, 1);
    assert.equal(roll.firstChild.dataset.next, '9');
    roll.dispatchEvent(new window.Event('animationcancel', { bubbles: true }));
    plain(el.ctxPct, '98%');
    read(87);
    const old = layer(el.ctxPct);
    read(85);
    old.dispatchEvent(new window.Event('animationend', { bubbles: true }));
    plain(el.ctxPct, '85%');
    read(null);
    for (const node of labels) plain(node, '—');
    read(0);
    for (const node of labels) plain(node, '0%');
    read(105);
    assert.equal(el.ctxPct.textContent, '100%');
    assert.equal(el.uPct.textContent, '105%');
  });

  await t.test('reduced motion, hidden UI, pending model and changed identity never roll from old data', () => {
    reduced = true;
    read(3);
    for (const node of labels) plain(node, '3%');
    reduced = false;
    read(4);
    for (const node of labels) plain(node, '4%');
    el.btnCtx.hidden = true;
    read(5);
    plain(el.ctxPct, '5%');
    el.btnCtx.hidden = false;
    read(6);
    plain(el.ctxPct, '6%');
    S.modelSwitchPending = true;
    usage.renderUsageState();
    for (const node of labels) plain(node, '—');
    S.modelSwitchPending = false;
    read(7);
    for (const node of labels) plain(node, '7%');
    S.state.model = { ...model, provider: 'second' };
    read(8);
    for (const node of labels) plain(node, '8%');
    S.state.model.contextWindow = 200;
    read(20);
    for (const node of labels) plain(node, '10%');
    S.state.sessionId = 'fixture-B';
    read(24);
    for (const node of labels) plain(node, '12%');
    S.state.sessionId = 'fixture-A';
    read(26);
    for (const node of labels) plain(node, '13%');
  });

  await t.test('Runtime refresh, model switch, owner replacement and exit to Classic', async t => {
    t.after(() => usage.setRuntimeUsageScope(undefined));
    const refresh = async (id, tokens, options) => {
      const owner = { conversationId: id, runtimeGeneration: 1, sessionId: 'native-' + id };
      runtimeStats = { sessionId: owner.sessionId, contextUsage: { tokens, contextWindow: 100 } };
      usage.setRuntimeUsageScope(owner, true, { modelState: { model, readStatus: 'success' }, ...options });
      await new Promise(resolve => setImmediate(resolve));
    };
    await refresh('A', 20);
    plain(el.uPct, '20%');
    await refresh('A', 21);
    assert.ok(layer(el.uPct));
    usage.observeRuntimeQuotaModel('A', { model, pending: true });
    plain(el.uPct, '21%');
    await refresh('A', 22);
    plain(el.uPct, '22%');
    usage.observeRuntimeQuotaModel('A', { model: { ...model, id: 'new' }, readStatus: 'success' });
    await refresh('A', 24, { modelChanged: true });
    plain(el.uPct, '24%');
    usage.observeRuntimeQuotaModel('A', { model: null, readStatus: 'error' });
    await refresh('A', 45);
    await refresh('A', 46);
    plain(el.uPct, '46%');
    usage.observeRuntimeQuotaModel('A', { model, readStatus: 'success' });
    await refresh('A', 48);
    usage.observeRuntimeQuotaModel('A', { model: { ...model, id: 'other' }, readStatus: 'success' });
    const { setUiLanguage } = await import('../public/ui-language.js');
    global.CustomEvent = window.CustomEvent;
    setUiLanguage('en');
    await refresh('A', 52);
    plain(el.uPct, '52%');
    await refresh('A', 53);
    assert.ok(layer(el.uPct));
    setUiLanguage('zh-CN');
    await refresh('B', 25);
    plain(el.uPct, '25%');
    await refresh('A', 26);
    plain(el.uPct, '26%');
    usage.setRuntimeUsageScope(undefined);
    plain(el.uPct, '13%');
  });

  await t.test('Runtime first-turn and reopened readings establish a confirmed baseline before the next change', async t => {
    t.after(() => usage.setRuntimeUsageScope(undefined));
    for (const [id, baseline, next] of [['first', 0, 2], ['reopened', 11, 14]]) {
      const owner = { conversationId: id, runtimeGeneration: 1, sessionId: 'native-' + id };
      const stats = tokens => ({ sessionId: owner.sessionId, contextUsage: { tokens, contextWindow: 100 } });
      runtimeStats = stats(baseline);
      usage.setRuntimeUsageScope(owner, false, { modelState: { pending: true, readStatus: 'unconfirmed' } });
      await new Promise(resolve => setImmediate(resolve));
      plain(el.uPct, baseline + '%');
      usage.observeRuntimeQuotaModel(id, { model, pending: false, readStatus: 'success' });
      await new Promise(resolve => setImmediate(resolve));
      plain(el.uPct, baseline + '%');
      runtimeStats = stats(next);
      usage.setRuntimeUsageScope(owner, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(layer(el.uPct), id + ': the first changed reading must roll from the confirmed baseline');
      finish(el.uPct);
      runtimeStats = stats(next + 3);
      usage.setRuntimeUsageScope(owner, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(layer(el.uPct), id + ': later turns must keep rolling');
      finish(el.uPct);
    }
  });

  await t.test('confirmation retires in-flight unconfirmed stats and respects covered views', async t => {
    const replies = [];
    runtimeRead = body => new Promise(resolve => {
      replies.push({ body, reply: tokens => resolve({ ok: true, json: async () => ({
        ok: true, data: { sessionId: body.owner.sessionId, contextUsage: { tokens, contextWindow: 100 } },
      }) }) });
    });
    t.after(() => { runtimeRead = null; usage.setRuntimeUsageScope(undefined); });
    const owner = { conversationId: 'delayed', runtimeGeneration: 1, sessionId: 'native-delayed' };
    usage.setRuntimeUsageScope(owner, false, { modelState: { pending: true, readStatus: 'unconfirmed' } });
    usage.observeRuntimeQuotaModel(owner.conversationId, { model, readStatus: 'success' });
    assert.equal(replies.length, 2, 'model confirmation re-reads statistics with its own source');
    usage.observeRuntimeQuotaModel(owner.conversationId, { model, readStatus: 'success' });
    assert.equal(replies.length, 2, 'unchanged model observations do not repeat the read');
    replies[1].reply(11);
    await new Promise(resolve => setImmediate(resolve));
    plain(el.uPct, '11%');
    replies[0].reply(0);
    await new Promise(resolve => setImmediate(resolve));
    plain(el.uPct, '11%');
    usage.setRuntimeUsageScope(owner, true);
    replies[2].reply(14);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(layer(el.uPct));
    finish(el.uPct);

    usage.setRuntimeUsageScope({ ...owner, conversationId: 'covered' }, false, {
      deferRead: true, modelState: { pending: true, readStatus: 'unconfirmed' },
    });
    usage.observeRuntimeQuotaModel('covered', { model, readStatus: 'success' });
    assert.equal(replies.length, 3, 'a model callback behind a covering view must not start a stats read');
    plain(el.uPct, '—');
  });

  await t.test('confirmed Runtime baselines keep reduced motion, model and capacity changes isolated', async t => {
    t.after(() => { reduced = false; usage.setRuntimeUsageScope(undefined); });
    const owner = { conversationId: 'guarded', runtimeGeneration: 1, sessionId: 'native-guarded' };
    const readRuntime = async (tokens, contextWindow = 100) => {
      runtimeStats = { sessionId: owner.sessionId, contextUsage: { tokens, contextWindow } };
      usage.setRuntimeUsageScope(owner, true);
      await new Promise(resolve => setImmediate(resolve));
    };
    runtimeStats = { sessionId: owner.sessionId, contextUsage: { tokens: 0, contextWindow: 100 } };
    reduced = true;
    usage.setRuntimeUsageScope(owner, false, { modelState: { pending: true } });
    usage.observeRuntimeQuotaModel(owner.conversationId, { model, readStatus: 'success' });
    await new Promise(resolve => setImmediate(resolve));
    await readRuntime(2);
    plain(el.uPct, '2%');
    reduced = false;
    await readRuntime(3);
    plain(el.uPct, '3%');
    await readRuntime(4);
    assert.ok(layer(el.uPct));
    finish(el.uPct);
    await readRuntime(20, 200);
    plain(el.uPct, '10%');
    await readRuntime(22, 200);
    assert.ok(layer(el.uPct));
    finish(el.uPct);
    usage.observeRuntimeQuotaModel(owner.conversationId, {
      model: { ...model, id: 'replacement' }, readStatus: 'success',
    });
    await readRuntime(24, 200);
    plain(el.uPct, '12%');
    await readRuntime(26, 200);
    assert.ok(layer(el.uPct));
    finish(el.uPct);
  });

  await t.test('a Classic model change cannot reassign cached or late statistics', () => {
    S.hasProject = false;
    usage.applyState({ sessionId: 'fixture-A', model });
    read(21);
    const next = { ...model, id: 'next' };
    usage.applyState({ sessionId: 'fixture-A', model: next });
    read(32);
    for (const node of labels) plain(node, '32%');
    usage.applyStats({ sessionId: 'fixture-A', contextUsage: { tokens: 24, contextWindow: 100 } },
      { workspace: S.workspaceGeneration, identity: { providerId: model.provider, modelId: model.id } });
    for (const node of labels) plain(node, '24%');
    read(33);
    for (const node of labels) plain(node, '33%');
  });

  await t.test('page and surface interruptions retire both projections immediately', () => {
    let value = 60;
    for (const event of ['resize', 'blur', 'pagehide', 'visibilitychange', 'workspace', 'runtime']) {
      read(null);
      read(value++);
      read(value++);
      for (const node of labels) assert.ok(layer(node));
      if (event === 'runtime') {
        usage.setRuntimeUsageScope(null);
        usage.setRuntimeUsageScope(undefined);
      } else if (event === 'visibilitychange') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new window.Event(event));
        delete document.hidden;
      } else if (event === 'workspace') {
        document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-view', { detail: { view: 'planner' } }));
      } else window.dispatchEvent(new window.Event(event));
      for (const node of labels) plain(node, (value - 1) + '%');
    }
  });

  await t.test('an evicted or incomplete request cannot animate statistics as the current model', () => {
    const oldest = requestSessionStats();
    for (let i = 0; i < 32; i++) requestSessionStats();
    const evicted = takeSessionStatsRequest(oldest);
    assert.equal(evicted, null);
    read(null);
    read(40);
    read(41);
    for (const node of labels) assert.ok(layer(node));
    usage.applyStats({ sessionId: S.state.sessionId, contextUsage: { tokens: 42, contextWindow: 100 } }, evicted);
    for (const node of labels) plain(node, '42%');
    read(43);
    for (const node of labels) plain(node, '43%');
    usage.applyStats({ sessionId: S.state.sessionId, contextUsage: { tokens: 44, contextWindow: 100 } },
      { workspace: S.workspaceGeneration, sessionId: S.state.sessionId });
    for (const node of labels) plain(node, '44%');
  });
});
