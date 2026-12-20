'use strict';

// Trigger real Pi compaction through model usage or the visible manual menu.
// The observer retains only bounded result flags, never prompts or summaries.
module.exports = async function compaction(t) {
  const { report, save, check, shot, until, click, read, visible, newChat, type, send, facts,
    inputValue, selected, settled, outputHas, sleep, api, focus } = t;
  const root = '#runtimeView .runtime-conversation';
  const id = await newChat();
  const item = async () => (await api()).items.find(entry => entry.conversationId===id);
  const verifyUsage = async (name, expectKnown) => {
    const { owner } = await item();
    const result = await api({ action:'read', owner, command:{ type:'get_session_stats' } });
    const ctx = result.data?.contextUsage;
    const available = Number.isFinite(ctx?.tokens) && ctx.tokens>=0 && ctx.contextWindow>0;
    const expected = available ? Math.round(ctx.tokens / ctx.contextWindow * 100) + '%' : '—';
    const current = () => read("document.querySelector('#uPct').textContent");
    await until(async () => await current()===expected, name + ' usage settles', 6000);
    check(result.ok && result.data.sessionId===owner.sessionId && available===expectKnown && await current()===expected,
      name + ' sidebar matches native stats, including unknown usage', {available, expected});
  };
  const stop = root + ' .rtc-stop';
  const mode = choice => fetch(process.env.MOTION_MODEL_ORIGIN + '/summary/' + choice, { method:'POST' });
  const release = () => fetch(process.env.MOTION_MODEL_ORIGIN + '/release');
  await read(`(async()=>{
    const {onRuntimeChange}=await import('/runtime-state.js');
    window.__compactEvents=[];
    window.__offCompact=onRuntimeChange(({type,owner,event}={})=>{
      if(type!=='runtime_event'||owner?.conversationId!==${JSON.stringify(id)}
          ||!['compaction_start','compaction_end'].includes(event?.type))return;
      window.__compactEvents.push({type:event.type,
        reason:['manual','threshold','overflow'].includes(event.reason)?event.reason:'unknown',
        success:event.success===true,aborted:event.aborted===true,failure:!!event.errorMessage||event.success===false});
    });
    return true;
  })()`);
  const observations = report.compaction = [];
  const capture = async name => {
    const item = await read(`(()=>{
      const r=document.querySelector('${root}'),s=r.querySelector('.rtc-stop');
      return {phase:r.dataset.phase,events:window.__compactEvents,
        sendDisabled:r.querySelector('.rtc-send').disabled,editable:!r.querySelector('textarea').disabled,
        stopReady:!s.disabled&&!s.hidden,compactStop:s.title.includes('停止上下文压缩'),
        state:r.querySelector('.rtc-state').textContent,usage:document.querySelector('#uPct')?.textContent,
        foldedSummaries:[...r.querySelectorAll('.execution-activity-group > .execution-head[aria-expanded=false]')]
          .filter(n=>n.innerText.includes('压缩上下文')).length,
        rows:[...r.querySelectorAll('.execution-activity-item')].filter(n=>n.querySelector('.execution-head-title')?.textContent.includes('压缩'))
          .map(n=>n.dataset.status),
        markers:r.querySelectorAll('.rtc-compaction-boundary').length,
        leaked:/SYNTHETIC_PRIVATE_SUMMARY|Isolated summary failure fixture/.test(r.innerText),
        errors:[...document.querySelectorAll('.ui4-feedback-toast,.rtc-state,.rtc-notice')]
          .filter(n=>n.getClientRects().length&&n.innerText.includes('压缩失败')).length};
    })()`);
    observations.push({ name, ...item }); save(); return item;
  };
  async function ordinary(tag, padding = '') {
    await send('MOTION_' + tag + padding);
    await until(() => outputHas('MOTION_DONE ' + tag), tag, 30000);
    await settled(id);
  }
  async function manual() {
    await click('#btnMore');
    const index = await read(`[...document.querySelectorAll('#modal .modal-list button')].findIndex(b=>b.textContent.includes('压缩上下文'))+1`);
    if (!index) throw Error('missing manual compaction command');
    await click('#modal .modal-list button:nth-child(' + index + ')');
  }
  const waitFor = async (n, kind) => {
    try {
      await until(() => read(`window.__compactEvents.filter(e=>e.type==='compaction_${kind}').length>=${n}`),
        kind + '-' + n, 20000);
    } finally { await capture(kind + '-' + n); }
  };
  const waitIdle = async () => {
    await settled(id);
    await until(async () => !await visible(stop) && await visible(root + ' .rtc-send:enabled'), 'editable after compaction', 12000);
    await sleep(200);
  };
  const padding = ' Review this temporary project note.'.repeat(40);
  await ordinary('SEED', padding);
  await ordinary('NEXT', padding);
  await send('MOTION_AUTO');
  await waitFor(1, 'start');
  await until(async () => (await facts()).some(f=>f.tag==='SUMMARY'), 'native summary request');
  await type('MOTION_RETAINED');
  const busy = await capture('automatic-running');
  check(busy.events[0].reason==='threshold' && busy.rows.join()==='running' && busy.editable && busy.sendDisabled && busy.stopReady && busy.compactStop,
    'threshold compaction keeps editing available and only permits Stop', busy);
  await shot('auto-running');
  await release();
  await waitFor(1, 'end'); await waitIdle();
  const done = await capture('automatic-done');
  check(done.events.at(-1).success && done.foldedSummaries===1 && !done.markers && !done.leaked && await inputValue()==='MOTION_RETAINED',
    'automatic compaction preserves the draft and hides the native summary', done);
  await verifyUsage('after threshold compaction', false);
  await shot('auto-done');
  await click(root + ' .rtc-send:enabled');
  await until(() => outputHas('MOTION_DONE RETAINED'), 'post-threshold message', 20000);
  await settled(id);
  check((await facts()).filter(f=>f.tag==='RETAINED').length===1, 'first post-compaction draft is sent once');
  await ordinary('CANCEL_SEED', padding);
  await manual(); await waitFor(2, 'start');
  await until(async () => (await facts()).filter(f=>f.tag==='SUMMARY').length>=2, 'manual summary request');
  await type('MOTION_CANCEL_DRAFT');
  const pending = await capture('manual-running');
  check(pending.events.at(-1).reason==='manual' && pending.stopReady && pending.sendDisabled && pending.editable,
    'manual compaction preserves text editing and routes Stop to the active compaction', pending);
  await shot('manual-running', 700, 600, 'light');
  await click(stop + ':enabled');
  await waitFor(2, 'end'); await waitIdle();
  const cancelled = await capture('manual-cancelled');
  check(cancelled.phase==='compaction-cancelled' && cancelled.events.at(-1).aborted && cancelled.state.includes('已取消') && !cancelled.markers
    && await inputValue()==='MOTION_CANCEL_DRAFT', 'cancel does not create a compacted boundary or consume a draft', cancelled);
  await shot('manual-cancelled');
  await mode('fail'); await manual(); await waitFor(3, 'end'); await waitIdle();
  const failed = await capture('manual-failed');
  check(failed.phase==='compaction-failed' && failed.state.includes('HTTP 503') && failed.events.at(-1).failure && !failed.events.at(-1).aborted && !failed.leaked && failed.errors===1
    && await inputValue()==='MOTION_CANCEL_DRAFT', 'one concise failure after a 503, with no raw error or draft loss', failed);
  await shot('manual-failed', 1320, 820, 'light');
  const ink = await read(`(()=>{
    const label=document.querySelector('${root} .rtc-feedback > .rtc-state');
    const probe=document.createElement('span');
    probe.hidden=true;
    probe.style.color='var(--ds-text-danger)';
    label.append(probe);
    const expected=getComputedStyle(probe).color;
    probe.remove();
    return {theme:document.documentElement.dataset.theme, color:getComputedStyle(label).color,
      expected, contrast:(${t.textContrast})(label), visible:label.getClientRects().length>0};
  })()`);
  check(ink.visible && ink.theme==='light' && ink.color===ink.expected && ink.contrast>=4.5,
    'light compaction error uses readable Composer danger text', ink);
  await mode('pass'); await manual(); await waitFor(4, 'end'); await waitIdle();
  const retried = await capture('manual-retried');
  check(retried.events.at(-1).success && retried.state.includes('压缩完成') && !retried.errors && !retried.leaked,
    'explicit manual retry clears the previous error', retried);
  await click(root + ' .rtc-send:enabled');
  await until(() => outputHas('MOTION_DONE CANCEL_DRAFT'), 'post-cancel draft');
  await settled(id);
  const final = await capture('resumed');
  check(final.markers===1 && !final.leaked && await selected()===id && final.events.length===8
    && (await facts()).filter(f=>f.tag==='CANCEL_DRAFT').length===1, 'exactly one successful manual boundary on resume', final);
  await verifyUsage('after resumed message', true);
  await shot('manual-resumed');
  await read('window.__offCompact()');
  const { owner } = await item();
  const draft = await newChat();
  check(draft!==id && await read("document.querySelector('#uPct').textContent==='—'"),
    'switching to a draft clears the previous usage');
  await click('.pj-sess[data-conversation-id=' + JSON.stringify(id) + '] .pj-sess-menu-trigger');
  const button = await read(`[...document.querySelectorAll('#actionMenu button')]
    .findIndex(b=>b.querySelector('.action-menu-label')?.textContent==='关闭会话'&&!b.disabled)+1`);
  if (!button) throw Error('missing Close action');
  await click('#actionMenu button:nth-of-type(' + button + ')');
  await click('#confirmCard button.danger');
  await until(async () => (await item())?.lifecycle==='dormant', 'native close via menu');
  check(await selected()===draft, 'closing the background runtime via the menu keeps the new draft selected');
  await focus(id);
  await until(() => outputHas('MOTION_DONE CANCEL_DRAFT'), 'native post-compaction history', 20000);
  await until(async () => (await item())?.owner?.sessionId, 'native session restored', 30000);
  const restored = (await item()).owner;
  check(restored.runtimeId!==owner.runtimeId && restored.sessionId===owner.sessionId
    && !await outputHas('SYNTHETIC_PRIVATE_SUMMARY'), 'new Runtime restores the same native conversation without summary text');
  await verifyUsage('after history restore', true);
  await shot('compaction-reopened', 1320, 820, 'light');
};
