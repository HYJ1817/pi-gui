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
  const transport = () => read("import('/runtime-state.js').then(m=>m.getRuntimeTransport())");
  async function reconnect() {
    const { epoch } = await transport();
    await read("window.dispatchEvent(new Event('offline'))");
    await until(async () => {
      const now = await transport();
      return now.epoch > epoch && now.online && !now.recovering;
    }, 'fresh SSE and registry snapshot', 30000);
  }
  // Drop exactly one request before dispatch or the HTTP reply after observing
  // the matching native response over the independent production event stream.
  async function dropOnce(stage, matches, perform, failureCode) {
    const cdp = win.webContents.debugger;
    let paused;
    const listener = (_event, method, data) => {
      if (method !== 'Fetch.requestPaused') return;
      const body = JSON.parse(data.request.postData || '{}');
      if (!paused && matches(body)) paused = { requestId: data.requestId, commandId: body.command?.id };
      else void cdp.sendCommand('Fetch.continueRequest', { requestId: data.requestId });
    };
    cdp.on('message', listener);
    await cdp.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*/api/runtime-sessions', requestStage: stage }] });
    try {
      await perform();
      await until(() => paused, 'fault intercepted', 15000);
      if (stage === 'Response') await until(async () => {
        await t.collectNative();
        return report.native.some(row => row.id === paused.commandId && row.command === 'prompt' && row.success);
      }, 'native receipt before HTTP loss', 15000);
      if (failureCode) await cdp.sendCommand('Fetch.fulfillRequest', {
        requestId: paused.requestId, responseCode: 409,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify({ok:false,code:failureCode})).toString('base64'),
      });
      else await cdp.sendCommand('Fetch.failRequest', { requestId: paused.requestId, errorReason: 'ConnectionReset' });
      report.injections.push({ stage, failureCode, native: stage === 'Response' });
    } finally {
      await cdp.sendCommand('Fetch.disable');
      cdp.off('message', listener);
    }
  }
  if (process.env.MOTION_PASS === 'restart') {
    const { ids, requestCount, backend } = JSON.parse(fs.readFileSync(first, 'utf8'));
    await until(async () => (await api()).items.some(item => item.conversationId === ids.c), 'restored identity');
    check((await api()).backendInstance !== backend, 'restart creates a distinct backend');
    await focus(ids.c);
    await until(async () => await inputValue() === 'PEER_DRAFT_C', 'restored peer text', 12000);
    await until(async () => await trayCount() === 1, 'restored unsent attachment', 12000);
    check(true, 'restart preserves independent peer text and upload');
    await focus(ids.a);
    await until(() => outputHas('MOTION_DONE NORMAL'), 'persisted history');
    check(!await visible('#runtimeView .rtc-approval button.primary'), 'history restored without live approval');
    await settled(ids.a);
    check(!await visible(review) && !await visible('#runtimeView .rtc-retry-resume'), 'restart silently binds the same session');
    await shot('restart-recovered');
    await focus(ids.b); await settled(ids.b);
    check((await facts()).length === requestCount, 'restart and switching do not replay a model request');
    check(!await visible('#runtimeView .rtc-approval button.primary')
      && !fs.existsSync(path.join(world, 'project/approval.txt')), 'pending approval expires across backend restart');
    await send('MOTION_ARTIFACT');
    await until(() => outputHas('MOTION_DONE ARTIFACT'), 'artifact-reply');
    await settled(ids.b);
    await until(() => visible('#runtimeView .html-artifact[data-state=ready] .html-artifact-frame'), 'rendered artifact', 12000);
    for (const [width, height] of [[1320,820],[700,600]]) for (const theme of ['light','dark']) {
      win.setContentSize(width,height);
      await read(`import('/theme.js').then(module=>module.setThemePreference(${JSON.stringify(theme)}))`);
      await until(() => visible('#runtimeView .html-artifact[data-state=ready] .html-artifact-frame'), 'theme ready');
      await sleep(300);
      const box = await read(`(()=>{
        const rect = selector => document.querySelector('#runtimeView '+selector).getBoundingClientRect();
        const o=rect('.rtc-output'), i=rect('.rtc-composer textarea'), h=rect('.html-artifact-frame');
        const el=document.querySelector('#runtimeView .rtc-output');
        el.scrollTop=0; const top=el.scrollTop; el.scrollTop=el.scrollHeight;
        const last=[...el.querySelectorAll('.rtc-assistant-text')].at(-1).getBoundingClientRect();
        return {last:last.bottom,composer:i.top,frame:h.toJSON(),width:innerWidth,height:innerHeight,dpr:devicePixelRatio,top,bottom:el.scrollTop,
          fits:last.bottom<=i.top+1&&i.bottom<=innerHeight&&i.left>=0&&i.right<=innerWidth&&h.left>=o.left-1&&h.right<=o.right+1,
          hit:document.elementFromPoint(i.x+i.width/2,i.y+i.height/2)?.tagName};
      })()`);
      await shot('report-' + width + '-' + theme, width, height, theme);
      check(box.fits && box.top === 0 && box.bottom > 0 && box.hit==='TEXTAREA', 'layout ' + width + ' ' + theme, box);
    }
    win.setContentSize(1320,820);
    await t.observeNative();
    const prompt = body => body.command?.type === 'prompt' && body.owner.conversationId === ids.b;
    await dropOnce('Request', prompt, () => send('MOTION_BEFORE_ACK'));
    await until(() => visible('#runtimeView .rtc-send:enabled'), 'failed send releases lock');
    await reconnect();
    check(await inputValue() === 'MOTION_BEFORE_ACK' && !(await facts()).some(row => row.tag === 'BEFORE_ACK'),
      'disconnect before dispatch retains the text without replay');
    await dropOnce('Response', prompt, () => send('MOTION_AFTER_ACK'));
    await until(() => outputHas('MOTION_DONE AFTER_ACK'), 'accepted reply');
    await settled(ids.b);
    await reconnect(); await empty();
    check((await facts()).filter(row => row.tag === 'AFTER_ACK').length === 1,
      'lost HTTP after native ACK and SSE reconnect consume the input once');
    await focus(ids.a); await settled(ids.a);
    const previous = await present(ids.b);
    await api({action:'close',owner:previous.owner});
    await until(async () => !(await present(ids.b)).owner, 'dormant session');
    const resumeB = body => body.action === 'resume' && body.conversationId === ids.b;
    await dropOnce('Request', resumeB, () => focus(ids.b));
    await settled(ids.b);
    check(!await visible('#runtimeView .rtc-retry-resume') && (await present(ids.b)).owner.sessionId === previous.owner.sessionId
      && (await facts()).filter(row => row.tag === 'AFTER_ACK').length === 1, 'transient resume loss recovers original history without another prompt');
    await focus(ids.a);
    await api({action:'close',owner:(await present(ids.b)).owner});
    await until(async () => !(await present(ids.b)).owner, 'closed again');
    await dropOnce('Request', resumeB, () => focus(ids.b), 'session_unavailable');
    const retry = '#runtimeView .rtc-retry-resume:enabled';
    await until(() => visible(retry), 'retry offered');
    check(await read("document.querySelector('#runtimeView .rtc-notice').innerText === '会话恢复失败'"),
      'failed resume has a concise retry');
    await shot('resume-failed',700,600,'light');
    await read("import('/ui-language.js').then(m => m.setUiLanguage('en'))");
    await shot('resume-failed-en',700,600,'dark');
    check(await read(`(() => {
      const button = document.querySelector('${retry}');
      const rect = button.getBoundingClientRect();
      return button.innerText === 'Retry' && rect.right <= innerWidth && rect.bottom <= innerHeight
        && document.querySelector('#runtimeView .rtc-notice').innerText === 'Session recovery failed'
        && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button;
    })()`), 'narrow English retry remains visible and clickable');
    await click(retry); await settled(ids.b);
    await until(async () => !await visible(retry) && await visible('#runtimeView .rtc-send:enabled'), 'retry complete');
    check((await present(ids.b)).owner.sessionId === previous.owner.sessionId
      && (await facts()).filter(row => row.tag === 'AFTER_ACK').length === 1, 'retry only restores the original session');
    win.setContentSize(1320,820);
    await focus(ids.c);
    await until(async () => !await visible('#runtimeView .html-artifact-frame'), 'artifact released');
    await read("import('/ui-language.js').then(m => m.setUiLanguage('zh-CN'))");
    const emptyId = await newChat();
    const mascot = '#runtimeView .rtc-output .welcome-mascot';
    await until(() => visible(mascot), 'new chat mascot', 8000);
    await shot('blank-chat', 700,600,'light');
    win.setContentSize(1320,820);
    await focus(ids.c);
    await until(async () => !await visible('.pj-sess[data-conversation-id="' + emptyId + '"]'), 'empty row removed', 6000);
    check(await inputValue() === 'PEER_DRAFT_C' && await trayCount() === 1, 'only empty rows leave the list');
    const add = '[aria-label="在「Offline fixture」中新对话"]';
    await click(add);
    const directory = path.join(world, 'offline-project');
    const offline = async () => (await api()).items.find(item => item.workspace?.cwd === directory);
    await until(async () => (await offline())?.provisional && await visible(mascot), 'alternate project draft', 10000);
    const lost = (await offline()).conversationId;
    await send('MOTION_OFFLINE');
    await until(() => outputHas('MOTION_DONE OFFLINE'), 'saved history before removal');
    await settled(lost); await focus(ids.c);
    await api({action:'close',owner:(await present(lost)).owner});
    await until(async () => !(await present(lost)).owner, 'offline stopped');
    // Only this empty directory was created by the isolated launcher.
    // Windows may still hold the child process working directory after close.
    await until(() => {
      try { fs.rmdirSync(directory); return true; }
      catch (error) { if (error.code !== 'EBUSY') throw error; return false; }
    }, 'release temporary project directory', 10000);
    await focus(lost);
    await until(() => visible(retry), 'missing directory action', 12000);
    check(await outputHas('MOTION_DONE OFFLINE') && await visible('#runtimeView .rtc-send:disabled')
      && await read("document.querySelector('#runtimeView .rtc-notice').innerText === '项目目录不可用'"),
      'missing project is read-only with native history');
    await shot('offline-history');
    await click(retry); await until(() => visible('#actionMenu [role=menuitem]'), 'choose project');
    await key('Escape');
    await click('#navNew');
    await until(() => visible('#actionMenu [role=menuitem]'), 'new chat selects another project', 8000);
    await shot('offline-picker');
    await click('#actionMenu [role=menuitem]');
    await until(() => visible(mascot), 'healthy project editable');
    check(!fs.existsSync(directory) && !await inputValue() && !await trayCount()
      && !await visible('#runtimeView .rtc-retry-resume') && !await visible('.ui4-feedback-toast:not([data-leaving="true"])'),
      'no recreation, stale warning or carried input');
    await send('MOTION_HEALTHY');
    await until(() => outputHas('MOTION_DONE HEALTHY'), 'new chat runs');
    check((await facts()).filter(row => row.tag === 'OFFLINE' || row.tag === 'HEALTHY').length === 2,
      'healthy project sends once without replaying deleted project');
    const titleId = await newChat();
    await send('MOTION_TITLE_CONTEXT');
    await until(() => outputHas('MOTION_DONE TITLE_CONTEXT'), 'long title material');
    await settled(titleId);
    const row = '.pj-sess[data-conversation-id="' + titleId + '"]';
    async function generateTitle() {
      await click(row + ' .pj-sess-menu-trigger');
      await until(() => visible('#actionMenu [role=menuitem]'), 'title actions');
      const index = await read(`[...document.querySelector('#actionMenu').children].findIndex(item=>item.innerText?.trim()==='AI 生成标题')`);
      check(index >= 0, 'manual title action exists');
      await click('#actionMenu > :nth-child(' + (index + 1) + ')');
    }
    await generateTitle();
    await until(() => read(`document.querySelector('${row}').innerText.includes('长会话标题验证')`), 'title applied', 30000);
    check((await facts()).filter(row => row.tag === 'TITLE_GENERATE').length === 1
      && !await read("document.querySelector('#runtimeView .rtc-state').innerText.includes('仅显示最近输出')"),
      'one manual title call updates this long conversation without a composer warning');
    await shot('long-title');
    for (const [name, message, count] of [['empty', '模型未返回标题', 2], ['limit', '标题生成被截断', 3]]) {
      await generateTitle();
      await until(() => read(`document.body.innerText.includes('${message}，已保留原标题')`), 'title ' + name, 30000);
      check((await facts()).filter(item => item.tag === 'TITLE_GENERATE').length === count
        && await read(`document.querySelector('${row}').innerText.split('\\n').includes('长会话标题验证')`),
        'title ' + name + ' preserves clean title without retry');
      check(await read(`document.querySelectorAll('.ui4-feedback-toast:not([data-leaving="true"])').length === 1`),
        'only latest title failure visible ' + name);
      await shot('title-' + name);
    }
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
  const before = await present(ids.a);
  await send('MOTION_CRASH');
  await until(() => journal().some(item => item.event === 'fixture-exit'), 'Pi exited');
  await until(async () => {
    const item = await present(ids.a);
    return item?.lifecycle === 'ready' && item.owner?.sessionId === before.owner.sessionId
      && item.owner.runtimeGeneration !== before.owner.runtimeGeneration;
  }, 'automatic recovery', 30000);
  check(!await visible(review) && !await visible('#runtimeView .rtc-retry-resume')
    && (await facts()).filter(item => item.tag === 'CRASH').length === 1, 'exit restores native identity exactly once with no replay');
  await shot('crash-before-restart');
  await send('MOTION_NORMAL');
  await until(() => outputHas('MOTION_DONE NORMAL'), 'normal reply'); await settled(ids.a);
  fs.renameSync(path.join(world, 'project/approval.txt'), path.join(world, 'project/previous-approval.txt'));
  await focus(ids.b); await send('MOTION_APPROVAL');
  await until(() => visible('#runtimeView .rtc-approval button.primary'), 'pending approval at exit');
  check(!fs.existsSync(path.join(world, 'project/approval.txt')), 'second write still requires its own approval');
  await focus(ids.a);
  report.requestCount = (await facts()).length; save();
};
