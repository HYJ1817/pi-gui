'use strict';
const fs = require('node:fs'), path = require('node:path');
const { app, BrowserWindow } = require('electron');
const world = process.env.MOTION_WORLD, ROOT = process.env.MOTION_ROOT, baseline = process.env.MOTION_BASELINE === '1';
if (!world || !path.basename(world).startsWith('pi-model-motion-')) throw Error('invalid_world');
const out = path.join(world, 'evidence');
app.setPath('userData', path.join(world, 'profile')); app.setPath('logs', path.join(world, 'logs'));
require(process.env.MOTION_PRELOAD);
const childProcess = require('node:child_process'), originalSpawn = childProcess.spawn;
childProcess.spawn = function(command, args, options) {
  if (command === process.execPath && args?.[0] === path.join(path.dirname(process.env.MOTION_MAIN), 'server.cjs')) args = ['--require', process.env.MOTION_PRELOAD, ...args];
  return originalSpawn.call(this, command, args, options);
};
require(process.env.MOTION_MAIN);
const report = { baseline, checks: [], rpc: [], samples: [], shots: [], videos: [], timings: {}, errors: [] };
const save = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
const sleep = delay => new Promise(resolve => setTimeout(resolve, delay));
let win, recorder, stage = 'boot', phase = 'boot';
const read = source => win.webContents.executeJavaScript(source, true);
const check = (pass, name, detail) => { report.checks.push({ pass: !!pass, name, detail }); save(); console.log((pass ? 'PASS ' : 'FAIL ') + name); if (!pass) throw Error(name); };
const until = async (predicate, name, timeout = 60000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await predicate()) return true; await sleep(65); } throw Error('timeout:' + name); };
const visible = selector => read(`!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`);
async function click(selector) {
  await until(() => visible(selector), selector, 15000);
  const point = await read(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.scrollIntoView({block:'nearest'});const rect=node.getBoundingClientRect();return{x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
}
async function key(keyCode, modifiers = []) { for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(70); }
const api = body => read(`fetch('/api/runtime-sessions',${JSON.stringify(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})}).then(response=>response.json())`);
const selected = () => read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId`);
const modelText = () => read(`document.querySelector('#runtimeView .rtc-model-trigger:not([hidden]) .model-chip-text')?.textContent||''`);
const journal = () => fs.existsSync(path.join(out, 'tool-events.jsonl')) ? fs.readFileSync(path.join(out, 'tool-events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const outputHas = text => read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes(${JSON.stringify(text)})`);
async function newChat() {
  const previous = await selected();
  await click('#navNew');
  await until(async () => {
    const id = await selected(), item = (await api()).items.find(item => item.conversationId === id);
    return item?.provisional === true && item.lifecycle === 'dormant' && !item.owner;
  }, 'selected-draft');
  await until(() => visible('#runtimeView .rtc-composer textarea:enabled'), 'composer');
  const id = await selected();
  (report.drafts ||= []).push({ previous, selected: id, time: Date.now() }); save();
  return id;
}
async function type(text) { await click('#runtimeView .rtc-composer textarea'); await key('A', ['control']); await win.webContents.debugger.sendCommand('Input.insertText', { text }); }
async function send(text) { await type(text); await click('#runtimeView .rtc-send:enabled'); }
async function focus(id) { await click('.pj-sess[data-conversation-id=' + JSON.stringify(id) + '] .pj-sess-primary'); await until(async () => await selected() === id, 'focused'); }
async function settled(id) { await until(async () => { const item = (await api()).items.find(item => item.conversationId === id); return item?.owner?.sessionId && item.activity === 'idle'; }, 'settled', 90000); }
async function shot(name, width = 1320, height = 820, theme = 'dark') {
  win.setContentSize(width, height); await read(`import('/theme.js').then(module=>module.setThemePreference(${JSON.stringify(theme)}))`); await sleep(220);
  fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); report.shots.push(name + '.png'); save();
}
async function snapshot() {
  const value = await read(`(()=>{const output=document.querySelector('#runtimeView .rtc-output');return {time:Date.now(),active:[...document.querySelectorAll('.thinking-float-text[data-tf-active="true"]')].filter(node=>node.getClientRects().length&&!node.closest('[data-tf-paused="true"]')).map(node=>({text:node.textContent,activityAnchor:node.closest('[data-anchor-id]')?.dataset.anchorId,top:node.getBoundingClientRect().top,height:node.getBoundingClientRect().height,animations:node.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length})),orbit:[...document.querySelectorAll('.pj-sess .session-orbit')].map(node=>({conversationId:node.closest('.pj-sess').dataset.conversationId,playing:node.dataset.playing,animations:node.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length})),scroll:output?.scrollTop,scrollHeight:output?.scrollHeight,tail:!!document.querySelector('#runtimeView .thinking-float:not([hidden])'),focus:document.activeElement?.tagName};})()`);
  value.stage = stage; value.phase = phase;
  const viewport = win.getContentSize();
  value.active = value.active.filter(item => item.top + item.height > 0 && item.top < viewport[1]);
  report.samples.push(value); return value;
}
async function record(name, perform) {
  if (!recorder) {
    const file = path.join(world, 'recorder.html');
    fs.writeFileSync(file, '<!doctype html><canvas id="canvas"></canvas><script>let recorder,chunks,context;window.begin=(width,height)=>{canvas.width=width;canvas.height=height;context=canvas.getContext("2d");chunks=[];recorder=new MediaRecorder(canvas.captureStream(20),{mimeType:"video/webm;codecs=vp9",videoBitsPerSecond:2500000});recorder.ondataavailable=event=>chunks.push(event.data);recorder.start(100)};window.frame=async data=>{const image=new Image;image.src=data;await image.decode();context.drawImage(image,0,0)};window.end=()=>new Promise(resolve=>{recorder.onstop=async()=>{const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());let value="";for(let index=0;index<bytes.length;index+=8192)value+=String.fromCharCode(...bytes.subarray(index,index+8192));resolve(btoa(value))};recorder.stop()})</script>');
    recorder = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, partition: 'motion-recorder' } }); await recorder.loadFile(file);
  }
  const size = (await win.webContents.capturePage()).getSize(); await recorder.webContents.executeJavaScript(`begin(${size.width},${size.height})`);
  let running = true, frames = 0; const started = Date.now();
  const loop = (async () => { while (running) { const tick = Date.now(); const image = await win.webContents.capturePage(); const encoded = 'data:image/jpeg;base64,' + image.toJPEG(78).toString('base64'); await recorder.webContents.executeJavaScript(`frame(${JSON.stringify(encoded)})`); frames++; await snapshot(); await sleep(Math.max(1, 50 - (Date.now() - tick))); } })();
  let failure;
  try { await perform(); } catch (error) { failure = error; } finally { running = false; await loop; }
  const bytes = Buffer.from(await recorder.webContents.executeJavaScript('end()'), 'base64'); fs.writeFileSync(path.join(out, name + '.webm'), bytes);
  report.videos.push({ file: name + '.webm', bytes: bytes.length, frames, started, elapsedMs: Date.now() - started, viewport: size,
    visibleFrames: report.samples.filter(sample => sample.time >= started).map(sample => ({ timeMs: sample.time - started, phase: sample.phase, active: sample.active.map(item => item.text), orbits: sample.orbit.filter(item => item.playing === 'true').length })) }); save();
  if (failure) throw failure;
}
async function openPicker() {
  if (!await visible('#composerPopover .ui3-model-item')) await click('#runtimeView .rtc-model-trigger:enabled');
  await until(() => visible('#composerPopover .ui3-model-item'), 'picker-open');
}
async function closePicker() {
  await key('Escape'); await until(async () => !await visible('#composerPopover .ui3-model-item'), 'picker-closed', 5000);
}
async function level(value) {
  await openPicker(); await click('#composerPopover .model-thinking-tick[data-level=' + JSON.stringify(value) + ']:enabled');
  await until(() => read(`document.querySelector('#composerPopover .model-thinking-tick[data-level=${JSON.stringify(value)}]')?.getAttribute('aria-checked')==='true'&&!!document.querySelector('#composerPopover .model-thinking-range:enabled')`), 'thinking-level-' + value);
}
async function interceptRead(command, mode, perform) {
  let intercepted = false, resolveSeen, resolveRelease;
  const seen = new Promise(resolve => { resolveSeen = resolve; }), released = new Promise(resolve => { resolveRelease = resolve; });
  const pending = new Set();
  const handler = (_event, method, data) => {
    if (method !== 'Fetch.requestPaused') return;
    let body; try { body = JSON.parse(data.request.postData || '{}'); } catch { body = {}; }
    const match = !intercepted && body.action === 'read' && body.command?.type === command;
    if (!match) { void win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId: data.requestId }).catch(() => {}); return; }
    intercepted = true; pending.add(data.requestId); resolveSeen();
    void (async () => {
      if (mode === 'fail') await win.webContents.debugger.sendCommand('Fetch.fulfillRequest', { requestId: data.requestId, responseCode: 503,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify({ ok: false, error: 'isolated_read_failure' })).toString('base64') });
      else { await released; await win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId: data.requestId }); }
      pending.delete(data.requestId);
    })().catch(() => {});
  };
  win.webContents.debugger.on('message', handler);
  await win.webContents.debugger.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*/api/runtime-sessions', requestStage: 'Request' }] });
  try { await perform({ seen, release: resolveRelease }); check(intercepted, 'loopback read transport interception ' + mode); }
  finally {
    resolveRelease(); for (const requestId of pending) await win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {});
    win.webContents.debugger.removeListener('message', handler); await win.webContents.debugger.sendCommand('Fetch.disable');
  }
}
async function choose(modelId) {
  if (!await visible('#composerPopover .ui3-model-item')) { await until(() => visible('#runtimeView .rtc-model-trigger:enabled'), 'model-trigger-enabled'); await click('#runtimeView .rtc-model-trigger:enabled'); }
  report.picker = await read(`({hidden:document.getElementById('composerPopover')?.hidden,html:document.getElementById('composerPopover')?.innerText,button:document.querySelector('#runtimeView .rtc-model-trigger')?.outerHTML})`); save();
  if (!await visible('#composerPopover .ui3-model-item[data-model-id=' + JSON.stringify(modelId) + ']')) await click('#composerPopover .model-rail-item[data-provider="motion-local"]');
  await until(() => visible('#composerPopover .ui3-model-item[data-model-id=' + JSON.stringify(modelId) + ']'), 'model-row');
  await click('#composerPopover .ui3-model-item[data-model-id=' + JSON.stringify(modelId) + ']');
  await until(() => read(`(()=>{const button=document.querySelector('#runtimeView .rtc-model-trigger');return button&&!button.disabled&&button.getAttribute('aria-busy')!=='true'})()`), 'model-confirmation');
}
async function run() {
  const deadline = setTimeout(() => { report.failure = { stage, reason: 'deadline' }; save(); app.exit(1); }, 390000); deadline.unref();
  try {
    await app.whenReady(); await until(() => { win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http://127.0.0.1:')); return win; }, 'production-window');
    win.show(); win.focus(); win.setContentSize(1320, 820); win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Network.enable');
    const requests = new Map();
    win.webContents.debugger.on('message', (_event, method, data) => {
      if (method === 'Network.requestWillBeSent' && data.request.postData) {
        try { const body = JSON.parse(data.request.postData), command = body.command?.type || (body.type && body.type.startsWith('get_') ? body.type : null);
          if (command) requests.set(data.requestId, { phase, command, start: Date.now() }); } catch {}
      }
      if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') { const item = requests.get(data.requestId); if (item) { report.rpc.push({ ...item, elapsedMs: Date.now() - item.start, failed: method.endsWith('Failed') }); requests.delete(data.requestId); } }
    });
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3) report.errors.push(String(message).slice(0, 200)); });
    const preferences = win.webContents.getLastWebPreferences(); check(preferences.sandbox && preferences.contextIsolation && !preferences.nodeIntegration && !app.commandLine.hasSwitch('no-sandbox'), 'production normal sandbox');
    await until(() => visible('#navNew'), 'new-button');
    stage = phase = 'cold-draft'; const started = Date.now(), first = await newChat();
    const shown = await until(async () => /Motion/.test(await modelText()), 'default-model', baseline ? 2500 : 45000).then(() => true, () => false);
    report.timings.firstModelMs = shown ? Date.now() - started : null; report.timings.firstModelObservationMs = Date.now() - started;
    if (!baseline) check(shown, 'new draft automatically displays default model');
    const draft = (await api()).items.find(item => item.conversationId === first);
    check(!draft.owner && draft.lifecycle === 'dormant' && draft.provisional, 'default display starts no runtime');
    await type('UNSENT_MODEL_DRAFT'); await newChat(); check(await read(`document.querySelector('#runtimeView .rtc-composer textarea').value==='UNSENT_MODEL_DRAFT'`), 'repeated New preserves unsent draft and focus');
    await shot('cold-draft-dark');
    stage = phase = 'first-send'; const sendStart = Date.now(); await send('MOTION_QUICK'); await settled(first);
    await until(() => read(`document.querySelector('#runtimeView .rtc-output').textContent.includes('MOTION_DONE QUICK')`), 'first-real-reply', 90000);
    report.timings.firstSendMs = Date.now() - sendStart; check(true, 'first message sends without opening model picker');
    if (baseline && !await modelText()) await click('#runtimeView .rtc-models button:not([hidden]):enabled');
    await until(async () => /Motion/.test(await modelText()), 'live-model');
    stage = 'switches';
    for (const model of ['plain', 'small', 'reasoner']) { phase = 'switch-' + model; const start = Date.now(); await choose(model); report.timings[phase] = Date.now() - start; }
    await key('Escape'); await shot('models-light', 700, 600, 'light'); win.setContentSize(1320, 820);
    if (baseline) { report.completed = true; return; }
    stage = phase = 'model-read-failure';
    await interceptRead('get_state', 'fail', async () => {
      await choose('small'); await until(() => read(`!!document.querySelector('#runtimeView .rtc-model-notice')?.textContent.trim()`), 'model-read-failure-notice');
      check(await read(`document.querySelector('#runtimeView .rtc-model-trigger')?.getAttribute('aria-busy')!=='true'`), 'failed model read exits loading with actionable notice');
      await key('Escape');
    });
    await openPicker(); await until(() => read(`!document.querySelector('#runtimeView .rtc-model-notice')?.textContent.trim()&&!!document.querySelector('#composerPopover .model-thinking-range:enabled')`), 'model-read-recovered'); await key('Escape');
    check((await modelText()).includes('Small'), 'model read failure recovers through picker reopen and real Pi readback');
    stage = phase = 'inflight-model-guard';
    await openPicker(); await until(() => read(`!document.querySelector('#runtimeView .rtc-model-trigger')?.disabled`), 'picker-confirmed-before-gate');
    await interceptRead('get_state', 'hold', async ({ seen, release }) => {
      await click('#composerPopover .ui3-model-item[data-model-id="plain"]'); await Promise.race([seen, sleep(5000).then(() => { throw Error('read-gate-not-reached'); })]);
      const before = report.rpc.filter(item => item.command === 'set_model' && item.phase === phase).length;
      for (let index = 0; index < 4; index++) await click('#composerPopover .ui3-model-item[data-model-id="reasoner"]');
      check(await read(`document.querySelector('#runtimeView .rtc-model-trigger')?.disabled`) && report.rpc.filter(item => item.command === 'set_model' && item.phase === phase).length === before, 'in-flight readback guards high-frequency model writes');
      await key('Escape'); for (let index = 0; index < 3; index++) await click('#runtimeView .rtc-model-trigger');
      check(!await visible('#composerPopover .ui3-model-item'), 'picker close/reopen is guarded while confirmation is in flight');
      release(); await until(() => read(`!document.querySelector('#runtimeView .rtc-model-trigger')?.disabled`), 'inflight-confirmed');
      check((await modelText()).includes('Plain') && report.rpc.filter(item => item.command === 'set_model' && item.phase === phase).length === before, 'rapid guarded clicks preserve final native-confirmed model');
    });
    stage = phase = 'picker-reopen';
    await record('model-level-switches', async () => {
      await openPicker(); await closePicker(); await openPicker();
      for (const model of ['small', 'plain', 'reasoner']) { await choose(model); await closePicker(); await openPicker(); }
      await level('low'); await level('high'); await key('Escape');
      await sleep(1200);
    });
    check((await modelText()).includes('Reasoner'), 'rapid model switches and picker close/reopen retain confirmed model');
    check(report.rpc.some(item => item.phase === 'picker-reopen' && item.command === 'set_thinking_level'), 'thinking levels use real Pi writes and confirmation');
    stage = phase = 'execution-steps';
    await record('execution-steps', async () => { await send('MOTION_STEPS'); await until(() => read(`document.querySelector('#runtimeView .rtc-output').textContent.includes('MOTION_DONE STEPS')`), 'real-tools-finished', 90000); await settled(first); await sleep(500); });
    check(fs.readFileSync(path.join(world, 'project/output.txt'), 'utf8').includes('Verified fixture output'), 'real Pi read/write/edit/bash fixture executes');
    const steps = journal().filter(item => item.event === 'start');
    for (const name of ['read', 'write', 'edit', 'bash']) {
      const event = steps.find(item => item.name === name), ended = journal().find(item => item.event === 'end' && item.id === event?.id);
      const label = { read: '读取文件', write: '写入文件', edit: '修改文件', bash: '执行命令' }[name];
      check(event && ended && report.samples.some(sample => sample.stage === 'execution-steps' && sample.time >= event.time && sample.time <= ended.time && sample.active.some(item => item.text === label && item.activityAnchor?.startsWith('activity-') && item.animations > 0)), 'real ' + name + ' step text animates during execution');
    }
    check((await snapshot()).active.length === 0, 'completed steps return to static text');
    await shot('steps-completed-light', 1320, 820, 'light');
    stage = phase = 'parallel-tools';
    await record('parallel-tools', async () => { await send('MOTION_PARALLEL'); await until(() => outputHas('MOTION_DONE PARALLEL'), 'parallel-done'); await settled(first); await sleep(700); });
    const parallel = journal().filter(item => item.event === 'start' && item.id.includes('PARALLEL'));
    const endTimes = parallel.map(item => journal().find(ended => ended.event === 'end' && ended.id === item.id)?.time || 0);
    check(parallel.length === 2 && Math.max(...parallel.map(item => item.time)) < Math.min(...endTimes), 'two real Pi bash calls overlap');
    check(report.samples.some(sample => sample.stage === 'parallel-tools' && new Set(sample.active.filter(item => item.text === '执行命令' && item.animations > 0 && item.activityAnchor?.startsWith('activity-')).map(item => item.activityAnchor)).size === 2), 'parallel tools animate both original labels');
    stage = phase = 'approval';
    await record('approval-static', async () => {
      await send('MOTION_APPROVAL'); await until(() => visible('#runtimeView .rtc-approval button.primary'), 'approval'); await sleep(600);
      const pending = await snapshot(); check(pending.active.length === 0 && pending.orbit.every(item => item.playing !== 'true'), 'real approval pauses step text and orbit');
      check(!fs.existsSync(path.join(world, 'project/approval.txt')), 'real approval blocks temporary write');
      await shot('approval-light', 1320, 820, 'light'); await click('#runtimeView .rtc-approval button.primary'); await until(() => outputHas('MOTION_DONE APPROVAL'), 'approval-done'); await settled(first); await sleep(500);
    });
    check(fs.existsSync(path.join(world, 'project/approval.txt')) && journal().some(item => item.event === 'approval' && item.confirmed), 'real confirm allows blocked write');
    stage = phase = 'failure-recovery'; await send('MOTION_ERROR');
    await until(async () => (await (await fetch(process.env.MOTION_MODEL_ORIGIN + '/facts')).json()).some(item => item.tag === 'ERROR'), 'real-provider-error-request');
    await settled(first); await until(async () => (await snapshot()).active.length === 0 && !(await snapshot()).orbit.length, 'error-ui-settled');
    check((await snapshot()).active.length === 0 && !(await snapshot()).orbit.length, 'failed response leaves static terminal state');
    await send('MOTION_RECOVER'); await until(() => outputHas('MOTION_DONE RECOVER'), 'failure-recovery'); await settled(first);
    check(true, 'real model failure recovers on next message');
    stage = phase = 'long-stream';
    await record('long-stream-scroll', async () => {
      await send('MOTION_LONG'); await until(() => outputHas('Fixture paragraph 12:'), 'long-stream-start');
      await read(`(()=>{const output=document.querySelector('#runtimeView .rtc-output');output.scrollTop=0;output.dispatchEvent(new Event('scroll'));return true})()`); await sleep(350); const before = await snapshot();
      await sleep(1800); const after = await snapshot();
      check(Math.abs(before.scroll - after.scroll) <= 1, 'long streaming reply preserves deliberate scroll position');
      check(await read(`[...document.querySelectorAll('#runtimeView .rtc-markdown')].some(node=>node.textContent.includes('Fixture paragraph 12:'))&&!document.querySelector('#runtimeView .rtc-markdown .thinking-float-text')`), 'streamed answer is normal text');
      await until(() => outputHas('MOTION_DONE LONG'), 'long-stream-done'); await settled(first);
    });
    const ids = [];
    stage = phase = 'three-background';
    const chosenModels = ['small', 'plain', 'reasoner'];
    report.background = [];
    for (const [index, tag] of ['HOLDA', 'HOLDB', 'HOLDC'].entries()) {
      const id = await newChat(); await choose(chosenModels[index]); await key('Escape');
      report.background.push({ conversationId: id, tag, model: chosenModels[index], displayedModel: await modelText() }); save();
      await send('MOTION_' + tag);
      await until(async () => (await api()).items.find(item => item.conversationId === id)?.activity === 'running', 'running-' + tag);
      await until(async () => (await (await fetch(process.env.MOTION_MODEL_ORIGIN + '/facts')).json()).some(item => item.tag === tag && item.model === chosenModels[index]), 'real-model-' + tag);
      report.background.at(-1).state = (await api()).items.find(item => item.conversationId === id);
      report.background.at(-1).request = (await (await fetch(process.env.MOTION_MODEL_ORIGIN + '/facts')).json()).find(item => item.tag === tag); save();
      ids.push(id);
    }
    await focus(first); await sleep(300);
    await record('three-background-orbits', async () => { await sleep(3200); await focus(ids[0]); await sleep(2200); await focus(first); await sleep(1800); });
    const orbits = (await snapshot()).orbit;
    check(ids.every(id => orbits.some(orbit => orbit.conversationId === id && orbit.playing === 'true')), 'three real background conversations animate independently');
    check((await modelText()).includes('Reasoner'), 'parallel conversations retain different model selection');
    await shot('background-dark'); await shot('background-light-narrow', 700, 600, 'light'); win.setContentSize(1320, 820);
    await record('background-lifecycle', async () => {
    stage = phase = 'project-collapse'; await click('.pj-select[aria-expanded="true"]'); await sleep(700);
    check((await snapshot()).orbit.every(orbit => orbit.playing === 'false'), 'project collapse pauses all hidden orbits');
    await shot('project-collapsed-light', 1320, 820, 'light'); await click('.pj-select[aria-expanded="false"]'); await sleep(400);
    check((await snapshot()).orbit.filter(orbit => orbit.playing === 'true').length >= 3, 'project expand resumes three running orbits');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); await sleep(200);
    check((await snapshot()).orbit.every(orbit => orbit.playing === 'false' && orbit.animations === 0), 'reduced motion keeps static double dots'); await shot('reduced-motion-light', 1320, 820, 'light');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    await focus(ids[2]); await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); await sleep(350);
    check((await snapshot()).active.every(item => item.animations === 0), 'reduced motion keeps real thinking text static');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    stage = phase = 'stop'; await focus(ids[0]); await click('#runtimeView .rtc-stop:enabled'); await settled(ids[0]); check(!(await snapshot()).orbit.some(orbit => orbit.conversationId === ids[0]), 'Stop removes only the stopped orbit');
    await fetch(process.env.MOTION_MODEL_ORIGIN + '/release'); await Promise.all(ids.slice(1).map(settled));
    check((await snapshot()).orbit.length === 0, 'completion removes background orbit nodes');
    await shot('background-completed-light', 1320, 820, 'light');
    });
    report.toolEvents = journal();
    report.completed = true;
  } catch (error) {
    report.failure = { stage, reason: error.message }; console.error('ACCEPTANCE FAILED ' + stage + ': ' + error.message);
    if (win) try { report.failure.observation = { selected: await selected(), model: await modelText(), state: await api(), snapshot: await snapshot() }; await shot('failure'); } catch {}
  }
  finally {
    clearTimeout(deadline); if (recorder && !recorder.isDestroyed()) recorder.destroy();
    if (win && !win.isDestroyed()) try { for (const item of (await api()).items || []) if (item.owner) await api({ action: 'close', owner: item.owner }); } catch {}
    report.passed = report.checks.filter(check => check.pass).length; report.failed = report.checks.filter(check => !check.pass).length + Number(Boolean(report.failure && !report.checks.some(check => !check.pass && check.name === report.failure.reason))); save();
    console.log(`Model/session Electron: ${report.passed} passed, ${report.failed} failed; ${out}`); app.quit(); setTimeout(() => app.exit(report.completed ? 0 : 1), 5000).unref();
  }
}
run();
