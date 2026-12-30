'use strict';
// Part of planner-review-visual.cjs. Both Chrome windows use the same TEMP
// Planner handler. Hold responses after the handler has read or written them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixtures/planner-review.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');

async function reviewed() {
  const f = await fixture();
  await f.run();
  assert.equal((await f.review()).status, 200);
  return f;
}

async function editor(driver, f, narrow = false) {
  const { cdp, evaluate: js, wait, click, fill } = driver;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: narrow ? 700 : 1320, height: narrow ? 600 : 820, deviceScaleFactor: 1, mobile: false,
  });
  const list = async () => (await f.req('GET', '/api/plans')).body;
  await js(`(async () => {
    const { S } = await import('/state.js');
    const { openPlanner } = await import('/planner.js');
    S.cwd = ${JSON.stringify(f.root)};
    S.hasProject = true;
    S.switching = false;
    document.documentElement.dataset.theme = '${narrow ? 'dark' : 'light'}';
    window.planList = ${JSON.stringify(await list())};
    window.pending = [];
    window.holdNextList = false;
    window.originalFetch ||= window.fetch;
    window.fetch = async (url, init = {}) => {
      const method = init.method || 'GET';
      if (url === '/api/plans' && method === 'GET') {
        if (!window.holdNextList) return Response.json(planList);
        window.holdNextList = false;
      } else if (!url.startsWith('/api/plans/')) return originalFetch(url, init);
      const body = init.body && JSON.parse(init.body);
      return new Promise(resolve => pending.push({ method, url, body, resolve }));
    };
    openPlanner({planId:'demo',taskId:'a',attempt:1});
  })()`);
  async function receive(method, url = f.route) {
    const match = `r => r.method === '${method}' && r.url === '${url}'`;
    await wait(`pending.some(${match})`, method + ' ' + url);
    const body = await js(`pending.find(${match}).body`);
    const result = await f.req(method, url, body);
    const release = async () => {
      // Releasing a held GET delivers its original snapshot only. The next
      // automatic list read must still see the latest write.
      const plans = url === '/api/plans' ? null : await list();
      await js(`(async () => {
        const [r] = pending.splice(pending.findIndex(${match}), 1);
        window.planList = ${JSON.stringify(plans)} ?? window.planList;
        r.resolve(Response.json(${JSON.stringify(result.body)}, {status:${result.status}}));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()`);
    };
    return { body, result, release };
  }
  await (await receive('GET')).release();
  await wait('document.querySelector(".planner-revision-new:enabled")', 'reviewed plan');
  const title = text => fill('.planner-title', text);
  async function draft() {
    await click('.planner-revision-new');
    await fill('.planner-revision-current', 'prepared-desc');
  }
  async function prepare() {
    await click('.planner-revision-prepare');
    const put = await receive('PUT');
    assert.equal(put.result.status, 200);
    assert.equal(put.result.body.plan.tasks[0].status, 'ready');
    assert.equal(put.result.body.plan.tasks[0].description, 'prepared-desc');
    return put;
  }
  async function action(label, method, url) {
    await js(`[...document.querySelectorAll('.planner-detail > .ext-acts button')]
      .find(b => b.textContent === '${label}').dataset.action = '${label}'`);
    await click(`[data-action="${label}"]`);
    const request = await receive(method, url);
    await request.release();
    return request;
  }
  return { receive, title, draft, prepare, save: url => action('保存修改', 'PUT', url),
    refresh: () => action('刷新', 'GET'), form: () => js(`({
      title: document.querySelector('.planner-title').value,
      description: document.querySelector('.planner-task-desc').value,
      gate: document.querySelector('.planner-gate-toggle input').checked,
      drafting: !!document.querySelector('.planner-revision-current'),
      pending: pending.length
    })`) };
}

async function holdSettlementList(js, ui, f) {
  // The Refresh button reads only the detail. Replay the fixture's actual
  // settlement event to trigger both GETs, then finish just the detail read.
  const paused = f.events.find(e => e.kind === 'plan_paused');
  assert.ok(paused);
  // A second plan makes an early repaint visible even before the PUT reply.
  const other = f.make('other');
  other.title = '另一份计划';
  f.store.save(other);
  await js(`(async () => {
    const { onExecutionEvent } = await import('/planner.js');
    window.holdNextList = true;
    onExecutionEvent(${JSON.stringify(paused)});
  })()`);
  const list = await ui.receive('GET', '/api/plans');
  assert.equal(list.result.status, 200);
  assert.equal(list.result.body.plans.length, 2);
  assert.equal(list.result.body.plans.find(p => p.id === 'demo').counts.success, 1);
  const detail = await ui.receive('GET');
  await detail.release();
  assert.deepEqual(await js('pending.map(r => [r.method, r.url])'), [['GET', '/api/plans']]);
  return { release: list.release, base: detail.result.body.plan.structureVersion };
}

module.exports = async function checkSelection({ driver, world, baseUrl, source, out }) {
  const { click, evaluate: js, screenshot } = driver;
  async function shot(name) {
    await js(`Promise.allSettled(document.getAnimations().filter(a =>
      a.effect.getComputedTiming().endTime < 1000).map(a => a.finished)).then(() => true)`);
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth + 1'), true);
    await screenshot(path.join(out, name + '.png'));
  }
  const results = [];
  for (const mode of ['get-first', 'get-last', 'list-last', 'list-first']) {
    const first = mode.endsWith('-first');
    const list = mode.startsWith('list-');
    const f = await reviewed();
    const ui = await editor(driver, f, !first);
    await ui.draft();
    let old;
    if (list) old = await holdSettlementList(js, ui, f);
    else {
      await click('.planner-list .ext-item.on');
      old = await ui.receive('GET');
    }
    const put = await ui.prepare();
    assert.equal(list ? old.base : old.result.body.plan.structureVersion, put.body.expectedStructure);
    const prepared = put.result.body.plan.structureVersion;
    assert.notEqual(prepared, put.body.expectedStructure);
    if (first) await old.release();
    if (list && first) assert.equal(await js('document.querySelectorAll(".planner-list .ext-item").length'), 1);
    await put.release();
    if (list && !first) {
      const ready = await ui.form();
      assert.equal(ready.description, 'prepared-desc');
      assert.equal(ready.drafting, false);
      assert.equal(ready.pending, 1);
    }
    if (!first) await old.release();
    if (list) {
      assert.equal(await js('document.querySelectorAll(".planner-list .ext-item").length'), 2);
      assert.match(await js('document.querySelector(".planner-list .on .ext-item-desc").innerText'), /3 个任务 · 成功 0 · 失败 0/);
    }
    await ui.title('new-title');
    const form = await ui.form();
    assert.equal(await js('document.activeElement.matches(".planner-title")'), true);
    await shot(mode);
    const direct = await ui.save();
    const refreshed = await ui.refresh();
    await ui.title('after-refresh');
    const again = await ui.save();
    const latest = f.load();
    if (list) {
      assert.deepEqual([direct.result.status, refreshed.result.status, again.result.status], [200, 200, 200], mode);
      assert.notEqual(direct.result.body.plan.structureVersion, prepared);
      assert.equal(refreshed.result.body.plan.structureVersion, direct.result.body.plan.structureVersion);
      assert.notEqual(again.result.body.plan.structureVersion, refreshed.result.body.plan.structureVersion);
      assert.equal((await f.view()).structureVersion, again.result.body.plan.structureVersion);
      assert.equal(latest.tasks[0].status, 'ready');
      assert.equal(latest.tasks[0].attempts.length, 1);
    }
    results.push({ mode, form, direct: direct.result.status, again: again.result.status,
      preparedBase: direct.body.expectedStructure === prepared, directTitle: direct.result.body.plan?.title,
      refreshedBase: again.body.expectedStructure === refreshed.result.body.plan.structureVersion,
      saved: latest.title, description: latest.tasks[0].description, gate: latest.tasks[0].reviewGate,
      review: latest.tasks[0].attempts[0].review.status, calls: f.calls.length });
  }
  fs.writeFileSync(path.join(out, 'selection.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(results, ['get-first', 'get-last', 'list-last', 'list-first'].map(mode => ({
    mode, form: { title: 'new-title', description: 'prepared-desc', gate: true, drafting: false, pending: 0 },
    direct: 200, again: 200, preparedBase: true, directTitle: 'new-title', refreshedBase: true, saved: 'after-refresh',
    description: 'prepared-desc', gate: true, review: 'needs_changes', calls: 1,
  })));

  // A late A response cannot consume B's edits, even with identical task IDs.
  const f = await reviewed();
  const other = f.make('other');
  other.title = '另一个计划';
  other.tasks[0].description = 'B 原文';
  f.store.save(other);
  const ui = await editor(driver, f);
  await ui.draft();
  await click('.planner-list .ext-item.on');
  const old = await ui.receive('GET');
  const put = await ui.prepare();
  await click('.planner-list .ext-item:not(.on)');
  const route = '/api/plans/other';
  const b = await ui.receive('GET', route);
  await b.release();
  await ui.title('B 修改');
  await put.release();
  await old.release();
  assert.deepEqual(await ui.form(), { title: 'B 修改', description: 'B 原文', gate: true, drafting: false, pending: 0 });
  assert.equal(await js('document.activeElement.matches(".planner-title")'), true);
  const saved = await ui.save(route);
  assert.equal(saved.body.expectedStructure, b.result.body.plan.structureVersion);
  assert.equal(saved.result.status, 200);
  assert.equal(f.load('other').title, 'B 修改');
  await click('.planner-list .ext-item:not(.on)');
  await (await ui.receive('GET')).release();
  assert.equal((await ui.form()).description, 'prepared-desc');
  assert.equal(f.calls.length, 1);

  const peer = await launchChromium({ world, profile: path.join(world, 'peer'), env: process.env, baseUrl });
  try {
    await peer.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
    await peer.cdp.send('Page.navigate', { url: baseUrl + '/' });
    await peer.wait('document.readyState==="complete" && window.readyForReview', 'peer page');
    const shared = await reviewed();
    const left = await editor(driver, shared);
    const right = await editor(peer, shared, true);
    await left.draft();
    const prepare = await left.prepare();
    await prepare.release();
    await left.title('保留此窗口输入');
    await right.refresh();
    await right.title('另一窗口已保存');
    const winner = await right.save();
    assert.equal(winner.result.status, 200);
    assert.equal(winner.body.expectedStructure, prepare.result.body.plan.structureVersion);
    await left.refresh();
    assert.equal((await left.form()).title, '保留此窗口输入');
    const stale = await left.save();
    assert.equal(stale.body.expectedStructure, winner.body.expectedStructure);
    assert.equal(stale.result.status, 409);
    assert.equal(stale.result.body.code, 'plan-conflict');
    assert.equal((await left.form()).title, '保留此窗口输入');
    assert.equal(shared.load().title, '另一窗口已保存');
    assert.equal(shared.load().tasks[0].description, 'prepared-desc');
    assert.equal(shared.calls.length, 1);
    await driver.wait('document.body.innerText.includes("另一窗口已修改计划")', 'real window conflict');
    await shot('window-conflict');
    // Once the write has settled, explicit discard + reselect must still work.
    await click('.planner-list .ext-item.on');
    await driver.wait('!document.querySelector("#confirmLayer").hidden', 'discard local edits');
    await click('#confirmCard .btn.primary');
    await (await left.receive('GET')).release();
    assert.deepEqual(await left.form(), { title: '另一窗口已保存', description: 'prepared-desc',
      gate: true, drafting: false, pending: 0 });
    assert.equal((await right.form()).pending, 0);
    assert.deepEqual(peer.blocked, []);
    assert.equal(peer.consoleStructure.some(e => e.type === 'exception'), false);
    console.log('PASS Planner reselect and stale list in both orders, A-B-A, two Chrome windows');
  } finally {
    await peer.close();
  }
};
