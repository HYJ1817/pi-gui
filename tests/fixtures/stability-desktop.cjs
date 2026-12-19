'use strict';
const fs = require('node:fs'), path = require('node:path');

// The application and Pi both use the private directories created by the
// model/session launcher. Never send fixture inputs to an external supplier.
module.exports = async function stability(t) {
  const { win, world, out, report, save, check, shot, until, click, key, read, visible, newChat, type, focus, send,
    choose, closePicker, api, facts, inputValue, trayCount, attachFixture, settled, outputHas, sleep, journal } = t;
  const present = async id => (await api()).items.find(item => item.conversationId === id);
  const empty = () => until(async () => await inputValue() === '' && !await trayCount(), 'accepted');
  const review = '#runtimeView .rtc-run-review:not([hidden])';
  const first = path.join(out, 'exercise.json');
  if (process.env.MOTION_PASS === 'restart') {
    const { ids, requestCount, backend } = JSON.parse(fs.readFileSync(first, 'utf8'));
    await until(async () => (await api()).items.some(item => item.conversationId === ids.c), 'restored identity');
    check((await api()).backendInstance !== backend, 'restart creates a distinct backend');
    await focus(ids.c);
    await until(async () => await inputValue() === 'PEER_DRAFT_C', 'restored peer text', 12000);
    await until(async () => await trayCount() === 1, 'restored unsent attachment', 12000);
    check(true, 'restart preserves independent peer text and upload');
    await focus(ids.a);
    await until(() => outputHas('MOTION_DONE APPROVAL'), 'persisted history');
    check(!await visible('#runtimeView .rtc-approval button.primary'), 'history restored without live approval');
    await until(() => visible(review), 'restarted review');
    await click(review);
    const copy = 'textarea.ds-input[readonly]';
    await until(() => visible(copy), 'review dialog');
    const original = await read("document.querySelector('textarea.ds-input[readonly]').value");
    check(original.includes('MOTION_CRASH') && !original.includes('PEER_DRAFT_C'), 'read-only copy is bound to the crashed session');
    await shot('restart-review');
    check((await facts()).length === requestCount, 'restart and review do not replay a model request');
    return;
  }
  const ids = report.ids = {};
  report.backend = (await api()).backendInstance;
  ids.a = await newChat(); await type('DRAFT_A');
  ids.b = await newChat(); await type('DRAFT_B');
  ids.c = await newChat(); await type('PEER_DRAFT_C'); await attachFixture();
  check(new Set(Object.values(ids)).size === 3, 'three distinct draft identities');
  for (const [id, tag, model] of [[ids.a, 'A', 'small'], [ids.b, 'B', 'reasoner']]) {
    await focus(id); check(await inputValue() === 'DRAFT_' + tag, 'isolated input ' + tag);
    await choose(model); await closePicker(); await type('MOTION_HOLD' + tag); await attachFixture();
    await click('#runtimeView .rtc-send:enabled');
    await until(async () => (await facts()).some(fact => fact.tag === 'HOLD' + tag && fact.model === model), 'parallel-' + tag);
    await empty();
    check((await present(id)).activity === 'running', 'attachment and text consumed after native acceptance ' + tag);
  }
  check((await present(ids.a)).activity === 'running', 'two different model requests overlap');
  await send('MOTION_QUEUED');
  await until(async () => report.rpc.some(row => row.command === 'steer' && row.conversationId === ids.b), 'steer RPC');
  await empty(); check(true, 'running request queues a follow-up');
  check(await read(`document.querySelector('#runtimeView .rtc-state').textContent.includes('已排队')`), 'only the owning composer announces a queued instruction');
  await shot('parallel-narrow', 700, 600, 'light'); win.setContentSize(1320, 820);
  await focus(ids.a);
  await fetch(process.env.MOTION_MODEL_ORIGIN + '/releaseA');
  await settled(ids.a);
  await type('MOTION_FALLBACK'); await attachFixture();
  await click('#runtimeView .rtc-send:enabled');
  await until(() => outputHas('MOTION_DONE FALLBACK'), 'automatic fallback'); await settled(ids.a);
  const retries = (await facts()).filter(item => item.tag === 'FALLBACK');
  check(retries.map(item => item.model).join(',') === 'small,plain', 'one limited request and one automatic retry');
  check(await inputValue() === '' && !await trayCount(), 'fallback consumes only the submitted input and attachment');
  await shot('fallback-complete');
  check(!await read(`document.body.innerText.includes('追加指令已排队')`), 'no queue feedback from another session');
  await click('#runtimeView .rtc-fallback summary');
  await shot('fallback-detail-light', 700, 600, 'light');
  win.setContentSize(1320, 820);
  check(!await visible(review) && !await read("document.querySelector('#runtimeView .rtc-notice').textContent.includes('发送未获确认')"),
    'successful retry leaves no false interruption or unconfirmed notice');
  const toast = '.ui4-feedback-toast:not([data-leaving="true"])';
  const notices = () => read(`[...document.querySelectorAll('${toast}')]
    .filter(node => node.getClientRects().length && /备用模型|后台会话/.test(node.innerText))
    .map(node => node.innerText.replace(/\\s+/g, ''))`);
  check((await notices()).length === 0, 'a visible fallback result has no duplicate toast');
  await choose('small'); await closePicker();
  await send('MOTION_HOLD_FALLBACK');
  await until(async () => (await facts()).some(item => item.tag === 'HOLD_FALLBACK' && item.model === 'plain'), 'background fallback started');
  await click('#navGlobalMore'); await click('#navAppearance');
  await until(() => read("document.querySelector('#runtimeView').hidden && !!document.querySelector('.appearance-body')"), 'settings cover chat');
  await fetch(process.env.MOTION_MODEL_ORIGIN + '/release-fallback');
  await settled(ids.a);
  await until(async () => (await notices()).some(text => text.includes('已由备用模型完成')), 'covered fallback completion', 7000);
  check(await read("document.querySelector('#runtimeView').hidden")
    && (await notices()).join('') === '后台会话已由备用模型完成查看',
    'settings retain focus and show one actionable result without the session title');
  await shot('fallback-background');
  await click(toast + ' .ui4-feedback-toast-action:enabled');
  await until(async () => !await read("document.querySelector('#runtimeView').hidden")
    && await outputHas('MOTION_DONE HOLD_FALLBACK'), 'return to fallback result');
  // Navigation is synchronous, but resource focus and clearing attention
  // require the Registry round trip and a subsequent state frame.
  await until(async () => (await present(ids.a)).focused && (await notices()).length === 0, 'acknowledged notification', 8000);
  check(await read(`document.querySelector('#runtimeView .runtime-conversation').dataset.conversationId === ${JSON.stringify(ids.a)}`)
    && !(await present(ids.a)).attention, 'view opens its owner and clears the notification');
  check((await facts()).filter(item => item.tag === 'HOLD_FALLBACK').map(item => item.model).join(',') === 'small,plain',
    'returning to the covered chat does not resend the prompt');
  await send('MOTION_APPROVAL');
  await until(() => visible('#runtimeView .rtc-approval button.primary'), 'real approval');
  check(!fs.existsSync(path.join(world, 'project/approval.txt')), 'write is gated by the live approval');
  await click('#runtimeView .rtc-approval button.primary');
  await until(() => outputHas('MOTION_DONE APPROVAL'), 'approved response'); await settled(ids.a);
  check(journal().some(item => item.event === 'approval' && item.confirmed), 'real Pi extension observed confirmation');
  await focus(ids.b); await click('#runtimeView .rtc-stop:enabled'); await settled(ids.b);
  check(!(await facts()).some(item => item.tag === 'QUEUED'), 'stop clears the queued message without dispatch');
  await focus(ids.c);
  check(await inputValue() === 'PEER_DRAFT_C' && await trayCount() === 1, 'parallel work did not overwrite the third draft');
  await focus(ids.a);
  await key('P', ['control']); await until(() => visible('.files-entry[data-file-path="sample.txt"]'), 'file tree');
  await click('#workPanelMaximize');
  await click('.files-entry[data-file-path="sample.txt"]');
  await until(() => visible('.fp-text-line'), 'preview');
  if (await read("document.querySelector('.files-sidebar').hidden")) await click('.files-tree-toggle');
  await until(() => visible('.files-entry[data-file-path="sample.txt"]'), 'visible tree');
  for (const name of ['peer-a.txt', 'peer-b.txt']) fs.writeFileSync(path.join(world, 'project', name), name);
  await until(() => read("['peer-a.txt','peer-b.txt'].every(name=>[...document.querySelectorAll('.files-entry')].some(row=>row.dataset.filePath===name))"), 'automatic tree refresh', 16000);
  check(await visible('.fp-text-line'), 'automatic file refresh preserves the preview');
  await shot('files-refreshed'); await click('#workPanelMaximize'); await click('#workPanelClose');
  await send('MOTION_CRASH');
  await until(() => journal().some(item => item.event === 'fixture-exit'), 'Pi exited');
  await until(() => visible(review), 'same backend review');
  const crashed = await present(ids.a);
  check((await api()).backendInstance === report.backend && !crashed.owner && crashed.lifecycle === 'dormant'
    && crashed.error === 'runtime_unavailable' && crashed.hasHistory, 'one Pi exits and exposes review before backend restart');
  await shot('crash-before-restart');
  report.requestCount = (await facts()).length; save();
};
