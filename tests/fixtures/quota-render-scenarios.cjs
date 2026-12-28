'use strict';
const summary = '#usageDetails summary', refresh = '#uQuotaRefresh';

async function exercise({ report, render, call, capture, send, delay, until, save }) {
  const key = async (key, windowsVirtualKeyCode, modifiers = 0) => {
    const text = key === 'Enter' ? '\r' : '';
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, text, windowsVirtualKeyCode, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode, modifiers });
    await call('paint');
  };
  async function click(selector) {
    await until(async () => (await call('point', selector))?.hit, 'hit ' + selector);
    const { x, y } = await call('point', selector);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await call('paint');
  }
  const enter = () => key('Enter', 13);
  const snapshot = () => call('snapshot');
  const trace = () => call('trace');
  const stage = (name, result) => call('stage', name, result);
  const waitGate = name => until(() => call('pending', name), 'gate ' + name);
  const release = async name => { await call('release', name); await call('paint'); };
  for (const [width, height, theme, language] of [
    [1320, 820, 'light', 'zh-CN'], [700, 600, 'dark', 'en'], [1320, 820, 'dark', 'zh-CN'], [700, 600, 'light', 'zh-CN'],
  ]) for (const mode of ['runtime', 'classic']) {
    const config = { width, height, theme, language, mode, scale: width === 700 ? 115 : 100 };
    const runtime = mode === 'runtime';
    const en = language === 'en';
    const label = (zh, english) => en ? english : zh;
    const expired = label('已失效', 'Expired'), loading = label('查询中…', 'Loading…');
    const offlineText = label('已断开', 'Offline'), retryText = label('重试', 'Retry');
    const trigger = runtime ? '.rtc-model-trigger' : '#btnModel';
    const row = { id: mode + '-' + width + '-' + theme, config, checks: 0, failures: [], observations: [], styles: {} };
    report.cases.push(row);
    console.log(row.id);
    const check = (ok, label) => { row.checks++; if (!ok) row.failures.push(label); };
    const observe = async (name, screenshot = false) => {
      await call('paint');
      const snap = { ...await snapshot(), name };
      if (screenshot) snap.screenshot = await capture(row.id + '-' + name);
      row.observations.push(snap);
      check(!snap.overflow && (!snap.open || snap.fits && snap.shown), 'layout ' + name);
      check(snap.cost === '$0.0150', 'local totals ' + name);
      return snap;
    };
    const toggle = async () => {
      await call('focus', summary);
      await enter();
    };
    const reopen = async (id, result) => {
      await stage(id, result);
      const before = await snapshot();
      await toggle();
      const collapsed = await snapshot();
      check(!collapsed.open && collapsed.requests === before.requests, 'zero on collapse ' + id);
      await toggle();
    };
    const focusRefresh = async () => {
      if ((await snapshot()).focus !== 'summary') await call('focus', summary);
      await key('Tab', 9);
      const snap = await snapshot();
      check(snap.focus === 'refresh' && snap.focusVisible && snap.refresh.hit, 'Tab to refresh ' + snap.stage);
    };
    const resultAt = async (name, value, screenshot = false) => {
      await until(async () => (await snapshot()).quota === value, name);
      const snap = await observe(name, screenshot);
      check(snap.open && snap.quota === value, name);
      return snap;
    };
    const request = async (name, result, value, screenshot = false) => {
      await stage(name, result);
      const before = await snapshot();
      if (before.focus !== 'refresh') await focusRefresh();
      await enter();
      const after = await resultAt(name, value, screenshot);
      check(after.requests === before.requests + 1, 'single request ' + name);
      if (result !== 'unsupported') check(after.focus === 'refresh' && after.focusVisible && after.refresh.hit, 'focus retained ' + name);
      return after;
    };
    const pick = async (name, id) => {
      const provider = name === 'Delta' ? 'deepseek' : 'openrouter';
      await stage(id);
      if (!await call('menu')) await click(trigger);
      await click('.model-rail-item[data-provider="' + provider + '"]');
      await call('hold', 'set_model', 'select');
      await click('.ui3-model-item[data-model-id="' + name + '"]');
      await waitGate('select');
      const pending = await observe(id + '-sent', id === 'beta');
      check(!/\d/.test(pending.quota) && pending.quota !== loading, 'remove by set_model ' + id);
      if (id === 'beta') check(pending.quota === expired, 'expired by first selection');
      await call('hold', 'get_state', 'readback');
      await release('select');
      await waitGate('readback');
      const waiting = await observe(id + '-ack');
      check(!/\d/.test(waiting.quota), 'remove before model readback ' + id);
      await release('readback');
      await until(() => call('ready'), 'switch ' + name);
      if (await call('menu')) await key('Escape', 27);
      const selected = await observe(id + '-confirmed', id === 'beta');
      check(selected.model.includes(name) && !/\d/.test(selected.quota), 'confirmed ' + id);
    };
    async function reconnect(id, releaseAt) {
      await stage(id);
      const before = await snapshot();
      async function lateReturn(at) {
        if (at !== releaseAt) return;
        await release('retired');
        const late = await observe('return-' + at, true);
        check(late.quota === offlineText && late.requests === before.requests, 'old packet rejected ' + at);
      }
      const immediate = await call('lose');
      check(!immediate.online && immediate.quota === offlineText, 'sync removal ' + id);
      await lateReturn('offline');
      const offline = await observe(id + '-offline', before.open);
      check(!offline.online && offline.quota === offlineText, 'offline ' + id);
      if (before.focus === 'refresh') check(offline.focus === 'summary', 'focus after disconnect');
      await call('hold', 'snapshot', 'list');
      if (runtime) await call('hold', 'events', 'events');
      await call('open');
      await waitGate('list');
      const connecting = await observe(id + '-connecting');
      check(connecting.recovering && connecting.quota === offlineText, 'initial snapshot pending ' + id);
      await lateReturn('connecting');
      await release('list');
      if (runtime) {
        await waitGate('events');
        const seed = await observe(id + '-seed');
        check(seed.recovering && seed.quota === offlineText, 'replay pending ' + id);
        await lateReturn('seed');
        await release('events');
      }
      await until(() => call('ready'), 'online ' + id);
      const recovered = await observe(id + '-recovered');
      check(!/\d/.test(recovered.quota) && recovered.quota !== loading && recovered.requests === before.requests,
        'manual only after recovery ' + id);
      if (id === 'disconnect') check(recovered.quota === expired, 'expired on recovery');
    }
    async function race(oldFirst) {
      // Freeze a real response before Alpha -> Beta -> Alpha. The transport
      // ignores abort so the first Alpha can actually finish after the second.
      await call('hold', 'quota', 'old');
      await reopen('old-A', 'success');
      await waitGate('old');
      const old = await observe('old-loading');
      await pick('Beta', 'race-B');
      await pick('Alpha', 'race-A');
      check((await snapshot()).requests === old.requests, 'no automatic query during A-B-A');
      await call('hold', 'quota', 'new');
      await reopen('new-A', 'new');
      const waiting = await observe('reopened', true);
      check(waiting.requests === old.requests + 1 && waiting.quota === loading, 'new request before old release');
      if (!await call('pending', 'new')) {
        // The archive blocks the second request. Keep this as a failure and
        // record the old response, without manufacturing a second response.
        await release('old');
        const stale = await observe('blocked-old-return', true);
        check(stale.quota !== '$11.00', 'old A rejected');
        await call('cancelUnused', 'new');
        return;
      }
      const pair = (await trace()).requests.slice(-2);
      check(pair[0].context !== pair[1].context, 'new A context');
      if (oldFirst) {
        await release('old');
        const mid = await observe('old-first', true);
        check(mid.quota === loading && mid.refresh.disabled, 'old cannot finish new loading');
        await release('new');
      } else {
        await release('new');
        await resultAt('new-first', '$33.00', true);
        await release('old');
      }
      const last = await observe('race-finished', true);
      check(last.quota === '$33.00' && last.requests === old.requests + 1, 'new A survives');
    }
    async function stateRace() {
      const before = await snapshot();
      await call('hold', 'get_state', 'state');
      await reopen('old-read', 'success');
      await waitGate('state');
      const read = await observe('read-pending');
      check(read.requests === before.requests && read.quota === loading, 'hold before GET');
      await reconnect('lost-read');
      await call('hold', 'quota', 'fresh');
      await reopen('new-read', 'new');
      await waitGate('fresh');
      await release('state');
      const late = await observe('old-read-return');
      check(late.requests === before.requests + 1 && late.quota === loading, 'old state cannot start GET or end loading');
      await release('fresh');
      await resultAt('new-read-return', '$33.00');
    }
    async function interruptedQuota() {
      const before = await snapshot();
      await call('hold', 'quota', 'retired');
      await reopen('retired-request', 'success');
      await waitGate('retired');
      await reconnect('lost-query', theme === 'light' ? 'offline' : runtime ? 'seed' : 'connecting');
      await reopen('request-after-loss', 'new');
      const after = await resultAt('request-after-loss', '$33.00');
      const pair = (await trace()).requests.slice(-2);
      check(after.requests === before.requests + 2 && pair[0].context !== pair[1].context, 'new connection context');
    }
    async function ownerChange() {
      await call('hold', 'quota', 'retired-owner');
      await reopen('before-generation', 'success');
      await waitGate('retired-owner');
      const before = await snapshot();
      await stage('replace-generation');
      await call('replaceOwner');
      await until(() => call('ready'), 'replacement owner ready');
      await release('retired-owner');
      const after = await observe('new-generation');
      check(after.requests === before.requests && after.quota === '—', 'owner replacement rejects previous packet');
      await reopen('after-generation', 'new');
      await resultAt('after-generation', '$33.00');
      const pair = (await trace()).requests.slice(-2);
      check(pair[0].context !== pair[1].context, 'new generation context');
    }
    async function timeout() {
      // Let the production clock expire. No timer rewriting or fake status.
      await stage('timeout', 'success');
      await call('hold', 'quota', 'slow');
      await focusRefresh();
      const start = performance.now();
      await enter();
      await waitGate('slow');
      await delay(19500);
      const timedOut = await resultAt('timeout', label('查询超时', 'Timed out'), true);
      row.timeoutMs = Math.round(performance.now() - start);
      check(timedOut.refresh.label === retryText && timedOut.focus === 'refresh', 'timeout keeps retry');
      await request('after-timeout', 'new', '$33.00');
      await release('slow');
      const late = await observe('late-after-timeout');
      check(late.quota === '$33.00', 'timeout packet rejected');
    }
    async function states() {
      await stage('failed', 'error');
      await focusRefresh();
      row.styles.focus = await call('styles', refresh);
      await key('Tab', 9, 8);
      check((await snapshot()).focus === 'summary', 'Shift+Tab to summary');
      await focusRefresh();
      await enter();
      const error = await resultAt('failed', label('查询失败', 'Failed'), true);
      check(error.refresh.label === retryText && error.focus === 'refresh', 'keyboard retry offered');
      await stage('retry', 'zero');
      await call('hold', 'quota', 'retry');
      await enter();
      await waitGate('retry');
      const retry = await observe('retry-loading', true);
      check(retry.quota === loading && retry.refresh.disabled && retry.focus === 'refresh' && retry.focusVisible, 'retry disabled in place');
      await enter();
      check((await snapshot()).requests === retry.requests, 'no duplicate retry');
      await release('retry');
      const zero = await resultAt('zero', '$0.00', true);
      check(zero.focus === 'refresh' && zero.refresh.hit && !zero.refresh.disabled, 'retry focused on success');
      for (const [status, value] of [['empty', label('暂无数据', 'No data')], ['auth_error', label('认证失败', 'Auth failed')],
        ['unavailable', label('不可用', 'Unavailable')]]) {
        const snap = await request(status, status, value, true);
        check(snap.refresh.label === retryText, 'retry offered ' + status);
      }
      const unsupported = await request('unsupported', 'unsupported', label('不支持', 'Unsupported'), true);
      check(unsupported.refresh.hidden, 'no unsupported retry');
      check(unsupported.focus === 'summary' && unsupported.focusVisible, 'focus after unsupported');
      await reopen('supported', 'success');
      await resultAt('supported-again', '$11.00');
      await stage('pointer', 'new');
      const before = await snapshot();
      const { x, y } = before.refresh;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await delay(220);
      row.styles.hover = await call('styles', refresh);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await delay(220);
      row.styles.pressed = await call('styles', refresh);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      const pointer = await resultAt('pointer', '$33.00');
      check(row.styles.hover.hover && row.styles.pressed.pressed && pointer.requests === before.requests + 1, 'pointer refresh');
      check(Object.values(row.styles).every(s => s.ratio >= 4.5) && row.styles.focus.ring >= 3, 'text and focus contrast');
    }
    try {
      row.actual = await render(config);
      const start = await observe('closed');
      check(!start.open && !start.requests, 'closed startup');
      check(start.quota === '—', 'no initial quota');
      await stage('expand', 'success');
      if (!start.requests) await call('hold', 'quota', 'first');
      await toggle();
      if (!start.requests) {
        await waitGate('first');
        await resultAt('loading', loading, true);
        await release('first');
      }
      const first = await resultAt('success', '$11.00', true);
      check(first.open && first.requests === 1, 'one request');
      check(first.focus === 'summary' && first.focusVisible, 'keyboard disclosure');
      row.styles.amount = await call('styles', '#uQuota');
      row.styles.label = await call('styles', '.quota-rows > div:has(> #uQuota) > span');
      await pick('Beta', 'beta');
      await pick('Alpha', 'alpha');
      check((await snapshot()).requests === first.requests, 'no GET on model selection');
      await reopen('reopen', 'same');
      const same = await resultAt('same-amount', '$11.00', true);
      const pair = (await trace()).requests;
      check(same.requests === first.requests + 1 && pair[0].context !== pair[1].context, 'equal amount under new context');
      if (first.refresh) await focusRefresh();
      await reconnect('disconnect');
      if (first.refresh) {
        await states();
        await pick('Delta', 'different-provider');
        await request('CNY', 'different', '¥22.00', true);
        check((await trace()).requests.at(-1).providerId === 'deepseek', 'switched provider');
        await pick('Alpha', 'original-provider');
        await toggle();
        const closed = await snapshot();
        await pick('Beta', 'closed-B');
        await pick('Alpha', 'closed-A');
        await reconnect('closed');
        check((await snapshot()).requests === closed.requests, 'no GET while closed');
        await stage('open-again', 'success');
        await toggle();
        await resultAt('open-again', '$11.00');
        await stateRace();
        await interruptedQuota();
        if (runtime) await ownerChange();
        if (width === 700 && (runtime ? theme === 'light' : theme === 'dark')) await timeout();
      } else check(false, 'sidebar refresh absent');
      if (runtime || first.refresh) await race(theme === 'light');
      if (runtime && first.refresh) {
        const before = await snapshot();
        await click('#btnMore');
        await call('focus', '#btnStats');
        await enter();
        await until(async () => (await call('tip')).stats.includes(before.quota), 'Runtime stats reading');
        const confirmed = await call('tip');
        check(confirmed.stats.includes('openrouter') && before.quota === '$33.00', 'Runtime stats match sidebar');
        row.surfaces = [{ name: 'stats-confirmed', ...confirmed, screenshot: await capture(row.id + '-stats-confirmed') }];
        await call('lose');
        await call('paint');
        const offline = await call('tip');
        row.surfaces.push({ name: 'stats-offline', ...offline, screenshot: await capture(row.id + '-stats-offline') });
        check(!offline.stats && (await snapshot()).requests === before.requests, 'Runtime stats revoke both rows without GET');
        await key('Escape', 27);
      }
      if (!runtime && first.refresh) await require('./quota-render-tip.cjs')({ call, stage, click, key, check, capture, until, row, label, waitGate, release, snapshot });
      const data = await trace();
      check(data.inputs.length && data.inputs.every(e => e.trusted), 'trusted keyboard and pointer events');
      check(data.requests.every(q => q.method === 'GET' && /^Q\d+$/.test(q.context)), 'validated context UUIDs');
      check(data.requests.every(q => q.providerId === (q.model === 'Delta' ? 'deepseek' : 'openrouter')), 'correct provider');
      check(data.requests.every(q => q.returnOrder), 'all packets delivered');
      check(!data.gates.length, 'all response gates released');
    } catch (error) {
      console.error(error.message, await snapshot().catch(() => null));
      await capture(row.id + '-failure').catch(() => {});
      throw error;
    } finally {
      Object.assign(row, await call('trace').catch(() => ({})));
      save();
    }
  }
}

module.exports = { exercise };
