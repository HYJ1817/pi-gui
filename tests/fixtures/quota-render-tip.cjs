'use strict';

// Classic's composer and the statistics dialog present the same reading.
module.exports = async function exerciseTip({ call, stage, click, key, check, capture, until, row, waitGate, release, snapshot }) {
  const tip = () => call('tip');
  const enter = () => key('Enter', 13);
  const record = async name => {
    const observation = { name, ...await tip(), screenshot: await capture(row.id + '-' + name) };
    (row.surfaces ||= []).push(observation);
    return observation;
  };
  await call('focus', '#usageDetails summary');
  await enter();
  const before = await snapshot();
  check(!before.open, 'tip starts with sidebar collapsed');
  await stage('tip-open', 'success');
  await call('focus', '#btnCtx');
  await enter();
  await until(async () => (await tip()).text.includes('$11.0000'), 'tip first result');
  check((await snapshot()).requests === before.requests + 1, 'tip opens on demand');
  await key('Tab', 9);
  const shown = await record('tip-balance');
  check(shown.open && shown.visible && shown.inside && shown.focused, 'tip button is reachable and visible');
  if (shown.focused) {
    await stage('tip-refresh', 'new');
    await call('hold', 'quota', 'tip');
    await enter();
    await waitGate('tip');
    const pending = await record('tip-loading');
    check(pending.focused && !pending.text.includes('11.00'), 'tip removes balance during refresh');
    await enter();
    check((await snapshot()).requests === before.requests + 2, 'single tip refresh');
    await release('tip');
    await until(async () => (await tip()).text.includes('$33.0000'), 'tip refreshed result');
    check((await tip()).focused, 'focus survives tip redraw');
  }
  await key('Escape', 27);
  check(!(await tip()).open && (await snapshot()).focus === 'btnCtx', 'Escape returns focus to context chip');
  const amount = (await snapshot()).quota;
  await click('#btnMore');
  await call('focus', '#btnStats');
  await enter();
  await until(async () => (await tip()).stats.includes(amount), 'stats reading');
  await record('stats-confirmed');
  const count = (await snapshot()).requests;
  await call('lose');
  await call('paint');
  const offline = await record('stats-offline');
  check(!offline.stats.includes(amount) && (await snapshot()).requests === count, 'stats withdraws on disconnect without GET');
  await key('Escape', 27);
};
