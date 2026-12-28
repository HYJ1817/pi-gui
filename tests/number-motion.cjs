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
  let reduced = false, runtimeStats;
  window.matchMedia = () => ({ matches: reduced, addEventListener() {} });
  global.fetch = window.fetch = async url => ({
    ok: true, json: async () => url === '/api/runtime-sessions' ? { ok: true, data: runtimeStats } : { ok: false },
  });
  const { S, el } = await import('../public/state.js');
  const usage = await import('../public/usage.js');
  const model = { provider: 'fixture', id: 'first', contextWindow: 100 };
  S.state = { sessionId: 'fixture-A', model };
  const { requestSessionStats, takeSessionStatsRequest } = await import('../public/session-stats.js');
  const read = tokens => usage.applyStats(
    { sessionId: S.state.sessionId, contextUsage: { tokens, contextWindow: 100 } },
    takeSessionStatsRequest(requestSessionStats()),
  );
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
