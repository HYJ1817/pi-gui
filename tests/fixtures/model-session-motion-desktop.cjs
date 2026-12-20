'use strict';
const fs = require('node:fs'), path = require('node:path');
const { app, BrowserWindow } = require('electron');
const clickSessionRow = require('./session-row-click.cjs');
const world = process.env.MOTION_WORLD, ROOT = process.env.MOTION_ROOT, baseline = process.env.MOTION_BASELINE === '1', closeout = process.env.MOTION_CLOSEOUT === '1';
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
const report = { baseline, closeout, checks: [], rpc: [], http: [], injections: [], native: [], samples: [], shots: [], videos: [], timings: {}, errors: [] };
const save = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
const sleep = delay => new Promise(resolve => setTimeout(resolve, delay));
let win, recorder, agentSettingsFile, stage = 'boot', phase = 'boot';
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
  const fresh = (await api()).items.some(item => item.conversationId === previous && item.projectDraft);
  await click('#navNew');
  await until(async () => {
    const id = await selected(), item = (await api()).items.find(item => item.conversationId === id);
    return (!fresh || id !== previous) && item?.provisional === true && item.lifecycle === 'dormant' && !item.owner;
  }, 'selected-draft');
  await until(() => visible('#runtimeView .rtc-composer textarea:enabled'), 'composer');
  const id = await selected();
  (report.drafts ||= []).push({ previous, selected: id, time: Date.now() }); save();
  return id;
}
async function type(text) { await click('#runtimeView .rtc-composer textarea'); await key('A', ['control']); await win.webContents.debugger.sendCommand('Input.insertText', { text }); }
async function send(text) { await type(text); await click('#runtimeView .rtc-send:enabled'); }
async function focus(id) {
  const selector = '.pj-sess[data-conversation-id=' + JSON.stringify(id) + '] .pj-sess-primary';
  const misses = await clickSessionRow({ read, until, win }, selector);
  if (misses) report.unstableRowSamples = (report.unstableRowSamples || 0) + misses;
  await until(async () => await selected() === id, 'focused');
}
async function settled(id) { await until(async () => { const item = (await api()).items.find(item => item.conversationId === id); return item?.owner?.sessionId && item.activity === 'idle'; }, 'settled', 90000); }
async function shot(name, width = 1320, height = 820, theme = 'dark') {
  win.setContentSize(width, height); await read(`import('/theme.js').then(module=>module.setThemePreference(${JSON.stringify(theme)}))`); await sleep(220);
  fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); report.shots.push(name + '.png'); save();
}
// Executed in the renderer. Composite computed CSS fills over the theme canvas,
// including a translucent composer. This measures the text tokens, not blur or antialiasing.
function textContrast(node) {
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const fill = color => { pixel.fillStyle = color; pixel.fillRect(0, 0, 1, 1); };
  const luminance = () => {
    const [r, g, b] = [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  };
  fill(getComputedStyle(node).getPropertyValue('--ds-bg-primary').trim());
  const layers = [];
  for (let p = node; p; p = p.parentElement) layers.push(getComputedStyle(p).backgroundColor);
  layers.reverse().forEach(fill);
  const bg = luminance();
  fill(getComputedStyle(node).color);
  const ink = luminance();
  return (Math.max(bg, ink) + .05) / (Math.min(bg, ink) + .05);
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
function interceptRead(command, mode, perform) {
  return interceptRuntime(body => body.action === 'read' && body.command?.type === command, mode, perform);
}
async function interceptRuntime(matches, mode, perform) {
  let intercepted = false, resolveSeen, resolveRelease;
  const seen = new Promise(resolve => { resolveSeen = resolve; }), released = new Promise(resolve => { resolveRelease = resolve; });
  const pending = new Set();
  const handler = (_event, method, data) => {
    if (method !== 'Fetch.requestPaused') return;
    let body; try { body = JSON.parse(data.request.postData || '{}'); } catch { body = {}; }
    const match = !intercepted && matches(body);
    if (!match) { void win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId: data.requestId }).catch(() => {}); return; }
    intercepted = true; pending.add(data.requestId); resolveSeen();
    void (async () => {
      if (mode === 'fail' || mode === 'guard') {
        const failure = mode === 'guard'
          ? { ok: false, code: 'tool_guard_unavailable', error: '会话操作未完成，请刷新状态后重试。' }
          : { ok: false, error: 'isolated_read_failure' };
        await win.webContents.debugger.sendCommand('Fetch.fulfillRequest', { requestId: data.requestId,
          responseCode: mode === 'guard' ? 409 : 503, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify(failure)).toString('base64') });
      } else { await released; await win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId: data.requestId }); }
      pending.delete(data.requestId);
    })().catch(() => {});
  };
  win.webContents.debugger.on('message', handler);
  await win.webContents.debugger.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*/api/runtime-sessions', requestStage: 'Request' }] });
  try { await perform({ seen, release: resolveRelease }); check(intercepted, 'loopback runtime transport interception ' + mode); }
  finally {
    resolveRelease(); for (const requestId of pending) await win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {});
    win.webContents.debugger.removeListener('message', handler); await win.webContents.debugger.sendCommand('Fetch.disable');
  }
}
async function choose(modelId) {
  if (!await visible('#composerPopover .ui3-model-item')) { await until(() => visible('#runtimeView .rtc-model-trigger:enabled'), 'model-trigger-enabled'); await click('#runtimeView .rtc-model-trigger:enabled'); }
  report.picker = await read(`({hidden:document.getElementById('composerPopover')?.hidden,html:document.getElementById('composerPopover')?.innerText,button:document.querySelector('#runtimeView .rtc-model-trigger')?.outerHTML})`); save();
  if (!await visible('#composerPopover .ui3-model-item[data-model-id=' + JSON.stringify(modelId) + ']')) {
    const provider = '#composerPopover .model-rail-item[data-provider="motion-local"]';
    await until(() => read(`(()=>{const e=document.querySelector(${JSON.stringify(provider)}),r=e?.getBoundingClientRect();
      return r?.height>0 && !e.closest('[inert]') && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`), 'provider-ready');
    await click(provider);
  }
  await until(() => visible('#composerPopover .ui3-model-item[data-model-id=' + JSON.stringify(modelId) + ']'), 'model-row');
  await click('#composerPopover .ui3-model-item[data-model-id=' + JSON.stringify(modelId) + ']');
  await until(() => read(`(()=>{const button=document.querySelector('#runtimeView .rtc-model-trigger');return button&&!button.disabled&&button.getAttribute('aria-busy')!=='true'})()`), 'model-confirmation');
}
const facts = () => fetch(process.env.MOTION_MODEL_ORIGIN + '/facts').then(response => response.json());
const inputValue = () => read(`document.querySelector('#runtimeView .rtc-composer textarea')?.value||''`);
const trayCount = () => read(`document.querySelector('#runtimeView .rtc-attachment-tray')?.querySelectorAll('[role="listitem"]').length||0`);
async function nativeState(conversationId) {
  const item = (await api()).items.find(item => item.conversationId === conversationId);
  if (!item?.owner?.sessionId) return null;
  const result = await api({ action: 'read', owner: item.owner, command: { type: 'get_state' } });
  const data = result?.data;
  return result?.ok ? { conversationId, lifecycle: item.lifecycle, activity: item.activity, model: data?.model && { provider: data.model.provider, id: data.model.id }, thinkingLevel: data?.thinkingLevel, sessionId: data?.sessionId } : null;
}
async function observeNative() {
  await read(`(async()=>{window.__motionNativeUnsubscribe?.();window.__motionNative=[];const {onRuntimeChange}=await import('/runtime-state.js');window.__motionNativeUnsubscribe=onRuntimeChange(frame=>{if(frame?.type==='runtime_event'&&frame.event?.type==='response')window.__motionNative.push({time:Date.now(),conversationId:frame.owner?.conversationId,id:frame.event.id,command:frame.event.command,success:frame.event.success===true});});return true})()`);
}
async function collectNative() {
  const events = await read(`window.__motionNative?.splice(0)||[]`);
  report.native.push(...events); save(); return events;
}
async function attachFixture() {
  const file = path.join(world, 'closeout-attachment.txt'); fs.writeFileSync(file, 'Isolated closeout attachment retained across model confirmation failures.\n');
  await win.webContents.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
  try {
    await click('#runtimeView .rtc-attach:enabled');
    const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#runtimeView input[type="file"]' });
    await win.webContents.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] });
    await until(() => read(`(()=>{const tray=document.querySelector('#runtimeView .rtc-attachment-tray');return tray&&!tray.hidden&&tray.textContent.includes('closeout-attachment.txt')&&!tray.querySelector('[aria-busy="true"]')})()`), 'fixture-upload');
    await until(() => visible('#runtimeView .rtc-send:enabled'), 'attachment-send-ready');
  } finally { await win.webContents.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false }); }
}
async function interceptModel(mode, perform) {
  let captured = null, resolveSeen, resolveRelease;
  const seen = new Promise(resolve => { resolveSeen = resolve; }), released = new Promise(resolve => { resolveRelease = resolve; });
  const pending = new Set(), tasks = new Set();
  const handler = (_event, method, data) => {
    if (method !== 'Fetch.requestPaused') return;
    let body; try { body = JSON.parse(data.request.postData || '{}'); } catch { body = {}; }
    if (captured || body.action !== 'command' || body.command?.type !== 'set_model') {
      void win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId: data.requestId }).catch(() => {}); return;
    }
    captured = { mode, time: Date.now(), commandId: body.command.id, conversationId: body.owner?.conversationId, requestedModel: body.command.modelId };
    report.injections.push(captured); pending.add(data.requestId); save(); resolveSeen(captured);
    const task = (async () => {
      if (mode === 'native-reject') {
        body.command.modelId = 'motion-fixture-model-does-not-exist'; captured.deliveredModel = body.command.modelId;
        await win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId: data.requestId, postData: Buffer.from(JSON.stringify(body)).toString('base64') });
      } else {
        await released; captured.releaseTime = Date.now(); captured.heldMs = captured.releaseTime - captured.time;
        await win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId: data.requestId });
      }
      pending.delete(data.requestId); save();
    })();
    tasks.add(task); void task.finally(() => tasks.delete(task)).catch(error => { captured.transportError = error.message; save(); });
  };
  win.webContents.debugger.on('message', handler);
  await win.webContents.debugger.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*/api/runtime-sessions', requestStage: 'Request' }] });
  try { await perform({ seen, release: resolveRelease }); check(Boolean(captured), 'real Pi command interception ' + mode, captured); }
  finally {
    resolveRelease(); await Promise.allSettled([...tasks]);
    for (const requestId of pending) await win.webContents.debugger.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {});
    win.webContents.debugger.removeListener('message', handler); await win.webContents.debugger.sendCommand('Fetch.disable');
  }
}
async function measuredDraft(label, { requireModel = true } = {}) {
  phase = stage = label;
  const start = Date.now(), before = report.http.filter(item => item.route === '/api/project-config/model-options').length;
  const id = await newChat();
  await until(async () => (requireModel ? /Motion/.test(await modelText()) : Boolean(await modelText()))
    && await read(`document.querySelector('#runtimeView .rtc-model-trigger')?.getAttribute('aria-busy')!=='true'`), label + '-model-visible');
  const result = { label, conversationId: id, modelVisibleMs: Date.now() - start, modelOptionsGets: report.http.filter(item => item.route === '/api/project-config/model-options').length - before, displayedModel: await modelText() };
  (report.timings.drafts ||= []).push(result); save(); return id;
}
async function measuredSend(conversationId, tag, expectedModel, expectedThinking = null) {
  await type('MOTION_' + tag);
  const start = Date.now(); await click('#runtimeView .rtc-send:enabled');
  let readyAt = null;
  await until(async () => { const item = (await api()).items.find(item => item.conversationId === conversationId); if (item?.owner?.sessionId && item.lifecycle === 'ready') readyAt ||= Date.now(); return (await facts()).some(item => item.tag === tag); }, tag + '-request', 90000);
  await settled(conversationId);
  await until(() => outputHas('MOTION_DONE ' + tag), tag + '-reply');
  const completedAt = Date.now(), requests = (await facts()).filter(item => item.tag === tag), state = await nativeState(conversationId);
  const result = { tag, conversationId, clickToReadyMs: readyAt === null ? null : readyAt - start, clickToRequestMs: requests[0].start - start,
    clickToFirstDeltaMs: requests[0].firstDelta ? requests[0].firstDelta - start : null, clickToCompleteMs: completedAt - start, requests, state };
  (report.timings.sends ||= []).push(result); save();
  check(requests.length === 1 && requests[0].model === expectedModel && state?.model?.id === expectedModel
    && (!expectedThinking || requests[0].thinking === expectedThinking && state.thinkingLevel === expectedThinking), 'real first send confirms exact model and thinking ' + tag, result);
  return result;
}
async function runCloseout() {
  await observeNative();
  const first = await measuredDraft('closeout-cold-app');
  await type('UNSENT_CLOSEOUT_DRAFT');
  const second = await newChat(); await type('SECOND_CLOSEOUT_DRAFT'); const third = await newChat();
  check(new Set([first, second, third]).size === 3 && await inputValue() === '', 'repeated New opens independent drafts');
  await focus(second); check(await inputValue() === 'SECOND_CLOSEOUT_DRAFT', 'second draft keeps its own text');
  await focus(first); check(await inputValue() === 'UNSENT_CLOSEOUT_DRAFT', 'first draft keeps its own text');
  await measuredSend(first, 'CLOSEOUT_COLD', 'reasoner', 'medium');
  const warm = await measuredDraft('closeout-warm-backend');
  await measuredSend(warm, 'CLOSEOUT_WARM', 'reasoner', 'medium');
  phase = stage = 'closeout-renderer-reload'; await collectNative();
  const reloadStart = Date.now(), reloadedPage = new Promise(resolve => win.webContents.once('did-finish-load', resolve)); win.webContents.reload();
  await reloadedPage; await until(() => visible('#navNew'), 'reload-new-button'); await observeNative();
  report.timings.rendererReloadMs = Date.now() - reloadStart;
  report.timings.reloadKind = 'same Electron process and backend; renderer reload; profile reopen not exercised';
  const reloaded = await measuredDraft('closeout-after-renderer-reload');
  await measuredSend(reloaded, 'CLOSEOUT_RELOAD', 'reasoner', 'medium');
  const rejected = await measuredDraft('closeout-reject-draft'); await choose('small'); await closePicker(); await type('MOTION_CLOSEOUT_REJECT'); await attachFixture();
  phase = stage = 'closeout-native-reject';
  const attachments = await trayCount(), rejectRequestCount = (await facts()).length; check(attachments > 0, 'real upload fixture is ready before rejected model write');
  await interceptModel('native-reject', async ({ seen }) => {
    await click('#runtimeView .rtc-send:enabled'); const injection = await Promise.race([seen, sleep(20000).then(() => { throw Error('native-reject-command-not-observed'); })]);
    await until(async () => { await collectNative(); return report.native.some(event => event.id === injection.commandId && event.command === 'set_model' && event.success === false); }, 'native-model-rejection');
    await until(() => visible('#runtimeView .rtc-send:enabled'), 'rejected-send-settled');
    const state = await nativeState(rejected);
    check((await facts()).length === rejectRequestCount && state?.lifecycle === 'ready' && state.model.id === 'reasoner'
      && await inputValue() === 'MOTION_CLOSEOUT_REJECT' && await trayCount() === attachments, 'native rejection retains draft and attachment with zero prompts and native default', state);
    await shot('closeout-native-rejected');
  });
  await click('#runtimeView .rtc-send:enabled'); await settled(rejected);
  await until(() => outputHas('MOTION_DONE CLOSEOUT_REJECT'), 'rejected-retry-reply');
  const retried = (await facts()).filter(item => item.tag === 'CLOSEOUT_REJECT');
  check(retried.length === 1 && (await facts()).length === rejectRequestCount + 1 && retried[0].model === 'small' && (await nativeState(rejected))?.model.id === 'small', 'retry of rejected first send confirms selected model and sends exactly once', retried);
  await shot('closeout-native-reject-recovered');
  agentSettingsFile = path.join(world, 'agent/settings.json');
  const agentSettings = JSON.parse(fs.readFileSync(agentSettingsFile, 'utf8'));
  fs.writeFileSync(agentSettingsFile, JSON.stringify({ ...agentSettings, defaultProvider: 'motion-local', defaultModel: 'reasoner', defaultThinkingLevel: 'medium' }));
  const late = await measuredDraft('closeout-late-draft'); await choose('small'); await closePicker(); await type('MOTION_CLOSEOUT_LATE');
  phase = stage = 'closeout-late-response';
  const lateRequestCount = (await facts()).length;
  await interceptModel('hold-native-command', async ({ seen, release }) => {
    await click('#runtimeView .rtc-send:enabled'); const injection = await Promise.race([seen, sleep(20000).then(() => { throw Error('late-command-not-observed'); })]);
    await sleep(11000);
    await until(() => read(`!!document.querySelector('#runtimeView .rtc-notice')?.textContent.trim()`), 'native-command-timeout');
    const before = (await facts()).filter(item => item.tag === 'CLOSEOUT_LATE').length;
    await read(`document.querySelector('#runtimeView .rtc-send')?.click()`); await key('Enter');
    await collectNative();
    check(before === 0 && (await facts()).length === lateRequestCount && await inputValue() === 'MOTION_CLOSEOUT_LATE'
      && !report.native.some(event => event.id === injection.commandId), 'real ten-second timeout blocks prompt and preserves current text');
    await shot('closeout-native-timeout');
    release();
    await until(async () => { await collectNative(); return report.native.some(event => event.id === injection.commandId && event.success === true); }, 'late-native-success');
    await until(() => visible('#runtimeView .rtc-model-trigger:enabled'), 'late-readback-ready');
    check((await nativeState(late))?.model.id === 'small' && (await facts()).length === lateRequestCount, 'late native success is read back without automatically sending old intent');
  });
  await choose('plain'); await closePicker(); await click('#runtimeView .rtc-send:enabled'); await settled(late);
  await until(() => outputHas('MOTION_DONE CLOSEOUT_LATE'), 'replacement-intent-reply');
  const replacement = (await facts()).filter(item => item.tag === 'CLOSEOUT_LATE');
  check(replacement.length === 1 && (await facts()).length === lateRequestCount + 1 && replacement[0].model === 'plain', 'new selection replaces timed-out model intent before explicit retry', replacement);
  await closeoutConcurrentAndScope();
}
async function closeoutConcurrentAndScope() {
  phase = stage = 'closeout-two-conversations';
  const concurrent = [];
  for (const [tag, model] of [['HOLDCLOSEA', 'small'], ['HOLDCLOSEB', 'plain']]) {
    const id = await measuredDraft('closeout-parallel-' + tag); await choose(model); await closePicker(); await send('MOTION_' + tag);
    await until(async () => (await facts()).some(item => item.tag === tag), 'parallel-native-request-' + tag);
    concurrent.push({ id, tag, model });
  }
  for (const item of concurrent) {
    await focus(item.id);
    const state = await nativeState(item.id), requests = (await facts()).filter(request => request.tag === item.tag);
    check(state?.activity === 'running' && state.model.id === item.model && requests.length === 1 && requests[0].model === item.model,
      'concurrent conversation retains its native model after focus ' + item.tag, { state, requests });
  }
  await fetch(process.env.MOTION_MODEL_ORIGIN + '/release'); await Promise.all(concurrent.map(item => settled(item.id)));
  phase = stage = 'closeout-project-scope';
  const settings = { defaultProvider: 'motion-local', defaultModel: 'reasoner', enabledModels: ['motion-local/small:low'], defaultThinkingLevel: 'high', modelThinkingLevels: { 'motion-local/small': 'low' } };
  fs.mkdirSync(path.join(world, 'project/.pi'), { recursive: true }); fs.writeFileSync(path.join(world, 'project/.pi/settings.json'), JSON.stringify(settings));
  const currentSettings = JSON.parse(fs.readFileSync(agentSettingsFile, 'utf8'));
  fs.writeFileSync(agentSettingsFile, JSON.stringify({ ...currentSettings, defaultProjectTrust: 'never' }));
  report.projectScopeFixture = { settings, scope: 'single temporary project changed before a fresh Runtime; forced untrusted and no GUI model/thinking override', evidence: 'unknown preview default plus native global model and actual loopback request' };
  const scoped = await measuredDraft('closeout-scoped-native-default', { requireModel: false });
  const scopedPreview = await modelText();
  check(!/Motion/.test(scopedPreview), 'unresolved project model settings do not claim a preview default', { displayedModel: scopedPreview });
  const before = report.rpc.filter(item => item.command === 'set_model').length;
  await measuredSend(scoped, 'CLOSEOUT_SCOPED', 'reasoner', 'medium');
  check(report.rpc.filter(item => item.command === 'set_model').length === before, 'unknown preview never writes over the native untrusted project default');
  report.hiddenMetadata = await read(`(()=>{const nodes=[...document.querySelectorAll('.tl-subagent-model[hidden],.tl-subagent-task[hidden]')];return{count:nodes.length,qualified:nodes.length>0,items:nodes.map(node=>({text:node.textContent,display:getComputedStyle(node).display,rects:node.getClientRects().length,animations:node.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length}))}})()`);
  if (report.hiddenMetadata.qualified) check(report.hiddenMetadata.items.every(item => !item.text && item.display === 'none' && item.rects === 0 && item.animations === 0), 'actual hidden child metadata occupies no layout and plays no animation');
  report.hiddenMetadata.limit = report.hiddenMetadata.qualified ? null : 'No native subagent metadata rows in closeout fixture; physical hidden-row qualification not claimed';
  await collectNative(); await shot('closeout-project-scope'); report.completed = true; save();
}
async function run() {
  const deadline = setTimeout(() => { report.failure = { stage, reason: 'deadline' }; save(); app.exit(1); }, 390000); deadline.unref();
  try {
    await app.whenReady(); await until(() => { win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http://127.0.0.1:')); return win; }, 'production-window');
    win.show(); win.focus(); win.setContentSize(1320, 820); win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Network.enable');
    const requests = new Map(), httpRequests = new Map();
    win.webContents.debugger.on('message', (_event, method, data) => {
      if (method === 'Network.requestWillBeSent') {
        const route = new URL(data.request.url).pathname;
        if (route === '/api/project-config/model-options') {
          const item = { phase, route, method: data.request.method, start: Date.now() }; report.http.push(item); httpRequests.set(data.requestId, item);
        }
        if (data.request.postData) try { const body = JSON.parse(data.request.postData), command = body.command?.type || (body.type && body.type.startsWith('get_') ? body.type : null);
          if (command) requests.set(data.requestId, { phase, command, conversationId: body.owner?.conversationId, commandId: body.command?.id, start: Date.now() }); } catch {}
      }
      if (method === 'Network.responseReceived' && httpRequests.has(data.requestId)) httpRequests.get(data.requestId).status = data.response.status;
      if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') { const item = requests.get(data.requestId); if (item) { report.rpc.push({ ...item, elapsedMs: Date.now() - item.start, failed: method.endsWith('Failed') }); requests.delete(data.requestId); } }
      if ((method === 'Network.loadingFinished' || method === 'Network.loadingFailed') && httpRequests.has(data.requestId)) { Object.assign(httpRequests.get(data.requestId), { elapsedMs: Date.now() - httpRequests.get(data.requestId).start, failed: method.endsWith('Failed') }); httpRequests.delete(data.requestId); save(); }
    });
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3) report.errors.push(String(message).slice(0, 200)); });
    const preferences = win.webContents.getLastWebPreferences(); check(preferences.sandbox && preferences.contextIsolation && !preferences.nodeIntegration && !app.commandLine.hasSwitch('no-sandbox'), 'production normal sandbox');
    await until(() => visible('#navNew'), 'new-button');
    if (process.env.MOTION_CREDENTIAL === '1') {
      stage = phase = 'credential';
      await require('./stability-credential.cjs')({ win, world, report, save, check, shot, until, click, key, read, visible });
      report.completed = true;
      return;
    }
    if (process.env.MOTION_STABILITY === '1') {
      stage = phase = 'stability-' + process.env.MOTION_PASS;
      await require('./stability-desktop.cjs')({ win, world, out, report, save, check, shot, until, click, key, read, visible,
        newChat, type, focus, send, choose, closePicker, api, facts, inputValue, trayCount, attachFixture, settled, outputHas, sleep, journal, observeNative, collectNative });
      report.completed = true;
      return;
    }
    if (closeout) { await runCloseout(); return; }
    if (process.env.MOTION_CONTEXT === '1') {
      stage = phase = 'compaction';
      await require('./conversation-compaction.cjs')({ textContrast, win, report, save, check, shot, until, click, key,
        read, visible, newChat, type, send, api, facts, inputValue, selected, settled, outputHas, sleep, focus });
      report.completed = true;
      return;
    }
    if (process.env.MOTION_CONVERSATION === '1') {
      stage = phase = 'conversation';
      await require('./conversation-comparison.cjs')({ textContrast, win, world, report, save, check, shot, until, click, key,
        read, visible, newChat, type, send, api, facts, inputValue, selected, settled, outputHas, sleep, journal, interceptRuntime });
      report.completed = true;
      return;
    }
    stage = phase = 'cold-draft'; const started = Date.now(), first = await newChat();
    const shown = await until(async () => /Motion/.test(await modelText()), 'default-model', baseline ? 2500 : 45000).then(() => true, () => false);
    report.timings.firstModelMs = shown ? Date.now() - started : null; report.timings.firstModelObservationMs = Date.now() - started;
    if (!baseline) check(shown, 'new draft automatically displays default model');
    const draft = (await api()).items.find(item => item.conversationId === first);
    check(!draft.owner && draft.lifecycle === 'dormant' && draft.provisional, 'default display starts no runtime');
    await type('UNSENT_MODEL_DRAFT'); const independent = await newChat();
    check(independent !== first && await inputValue() === '', 'repeated New opens a separate blank draft');
    await type('SECOND_MODEL_DRAFT'); await focus(first);
    check(await inputValue() === 'UNSENT_MODEL_DRAFT', 'returning to original draft restores unsent text');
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
    const groupHead = '#runtimeView .execution-turn:last-of-type .execution-activity-group > .execution-head';
    const actionGroup = await read(`(()=>{const heads=[...document.querySelectorAll('#runtimeView .execution-activity-group > .execution-head')];const head=heads.at(-1);if(!head)return null;const summary=head.querySelector('.execution-activity-summary'),arrow=head.querySelector('.execution-chevron');const box=n=>n.getBoundingClientRect();return {label:summary.textContent,width:box(summary).width,gap:box(arrow).left-box(summary).right,open:head.getAttribute('aria-expanded')}})()`);
    check(actionGroup?.width > 10 && actionGroup.gap >= 0 && actionGroup.gap < 16 && /读取|命令/.test(actionGroup.label), 'collapsed group shows adjacent action summary and chevron', actionGroup);
    await shot('steps-narrow-dark', 700, 600);
    check(await read(`(()=>{const o=document.querySelector('#runtimeView .rtc-output');return o.scrollWidth<=o.clientWidth+1})()`), 'narrow group does not overflow');
    await click(groupHead);
    await until(() => read(`document.querySelector('${groupHead}').getAttribute('aria-expanded')==='true'`), 'expanded actions');
    await shot('steps-expanded-light', 1320, 820, 'light');
    await click(groupHead);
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
      await shot('approval-light', 1320, 820, 'light');
    });
    const approvalLayout = () => read(`(()=>{
      const o=document.querySelector('#runtimeView .rtc-output'),rect=o.getBoundingClientRect();
      const a=document.querySelector('#runtimeView .rtc-approvals').getBoundingClientRect();
      const b=document.querySelector('#runtimeView .scroll-bottom'),r=b.getBoundingClientRect();
      return {gap:o.scrollHeight-o.clientHeight-o.scrollTop,top:o.scrollTop,
        button:b.classList.contains('is-visible'),clearance:a.top-r.bottom,inside:r.top>=rect.top,
        x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
    })()`);
    const wide = await approvalLayout();
    await shot('approval-narrow', 700, 600);
    const narrow = await approvalLayout();
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
      {type:'mouseWheel', x:narrow.x, y:narrow.y, deltaY:-180, deltaX:0});
    await sleep(320); await shot('approval-reading', 700, 600);
    const reading = await approvalLayout();
    win.setContentSize(700, 660); await sleep(320);
    const taller = await approvalLayout();
    report.approvalLayouts = { wide, narrow, reading, taller }; save();
    check(wide.gap <= 8 && narrow.gap <= 8 && !wide.button && !narrow.button,
      'approval and window resize keep a following transcript pinned', { wide, narrow });
    check(reading.gap >= 100 && reading.button && reading.inside && reading.clearance >= 6
      && taller.button && taller.clearance >= 6 && Math.abs(taller.top - reading.top) <= 1,
    'while reading, the jump button stays above approval and resize preserves position', { reading, taller });
    await click('#runtimeView .scroll-bottom.is-visible');
    await until(async () => (await approvalLayout()).gap <= 8, 'jump to approval');
    win.setContentSize(1320, 820); await sleep(500);
    await click('#runtimeView .rtc-approval button.primary');
    await until(() => outputHas('MOTION_DONE APPROVAL'), 'approval-done'); await settled(first); await sleep(500);
    check(fs.existsSync(path.join(world, 'project/approval.txt')) && journal().some(item => item.event === 'approval' && item.confirmed), 'real confirm allows blocked write');
    stage = phase = 'failure-recovery'; await send('MOTION_ERROR');
    await until(async () => (await (await fetch(process.env.MOTION_MODEL_ORIGIN + '/facts')).json()).some(item => item.tag === 'ERROR'), 'real-provider-error-request');
    await settled(first); await until(async () => (await snapshot()).active.length === 0 && !(await snapshot()).orbit.length, 'error-ui-settled');
    check((await snapshot()).active.length === 0 && !(await snapshot()).orbit.length, 'failed response leaves static terminal state');
    const retry = '#runtimeView .rtc-retry-generation';
    await until(() => visible(retry), 'retry-action');
    await shot('failure-retry-dark');
    const failedRequests = (await facts()).filter(item => item.tag === 'ERROR').length;
    await fetch(process.env.MOTION_MODEL_ORIGIN + '/resolve-error', { method: 'POST' });
    await click(retry);
    await until(() => outputHas('MOTION_DONE ERROR'), 'explicit-retry'); await settled(first);
    check((await facts()).filter(item => item.tag === 'ERROR').length === failedRequests + 1
      && await selected() === first && !await visible(retry) && await inputValue() === '',
      'explicit retry resends the failed prompt once and retires the action');
    await shot('retry-completed-light', 1320, 820, 'light');
    await send('MOTION_RECOVER'); await until(() => outputHas('MOTION_DONE RECOVER'), 'failure-recovery'); await settled(first);
    check(true, 'a subsequent message succeeds in the same conversation');
    stage = phase = 'long-stream';
    await record('long-stream-scroll', async () => {
      await send('MOTION_LONG'); await until(() => outputHas('Fixture paragraph 12:'), 'long-stream-start');
      await read("document.querySelector('#runtimeView .rtc-output').focus({preventScroll:true})");
      const beforeEnd = await snapshot();
      await key('End'); await key('Down');
      await until(() => outputHas('Fixture paragraph 16:'), 'stream-after-end');
      const pinned = await read(`(()=>{const o=document.querySelector('#runtimeView .rtc-output');
        return {focused:o===document.activeElement,height:o.scrollHeight,gap:o.scrollHeight-o.clientHeight-o.scrollTop}})()`);
      check(pinned.focused && pinned.height > beforeEnd.scrollHeight && pinned.gap <= 8,
        'End and ArrowDown at bottom keep following new paragraphs', pinned);
      const wheel = await read(`(()=>{const o=document.querySelector('#runtimeView .rtc-output'),r=o.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.bottom-140)}})()`);
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseWheel',...wheel,deltaY:-56,deltaX:0});
      await sleep(200);
      const released = await snapshot();
      const gap = await read(`(()=>{const o=document.querySelector('#runtimeView .rtc-output');
        return o.scrollHeight-o.clientHeight-o.scrollTop})()`);
      // Measure movement across actual added paragraphs. A slow producer can
      // pause longer than 390 ms, during which a stable scroll proves nothing.
      await sleep(390);
      let still;
      await until(async () => {
        still = await snapshot();
        return still.scrollHeight > released.scrollHeight;
      }, 'growth after upward wheel', 5000);
      const drift = Math.max(...report.samples.filter(s => s.time >= released.time)
        .map(s => Math.abs(s.scroll - released.scroll)));
      check(gap >= 40 && still.scrollHeight > released.scrollHeight && drift <= 1,
        'one small upward wheel step releases follow before the next streamed paragraphs',
        {before:released.scroll,after:still.scroll,growth:still.scrollHeight-released.scrollHeight,gap,drift});
      await shot('stream-reading-dark');
      await click('#runtimeView .scroll-bottom.is-visible');
      await focus(independent); await sleep(960);
      check(await inputValue()==='SECOND_MODEL_DRAFT' && await selected()===independent, 'jump then switch preserves the other draft');
      await focus(first);
      await read(`(()=>{const output=document.querySelector('#runtimeView .rtc-output');output.scrollTop=0;output.dispatchEvent(new Event('scroll'));return true})()`); await sleep(350); const before = await snapshot();
      await sleep(1800); const after = await snapshot();
      check(Math.abs(before.scroll - after.scroll) <= 1, 'long streaming reply preserves deliberate scroll position');
      check(await read(`[...document.querySelectorAll('#runtimeView .rtc-markdown')].some(node=>node.textContent.includes('Fixture paragraph 12:'))&&!document.querySelector('#runtimeView .rtc-markdown .thinking-float-text')`), 'streamed answer is normal text');
      await until(() => outputHas('MOTION_DONE LONG'), 'long-stream-done'); await settled(first);
    });
    stage = phase = 'manual-compact';
    await click('#runtimeView .scroll-bottom.is-visible'); await sleep(1050);
    await click('#btnMore');
    const compactIndex = await read(`[...document.querySelectorAll('#modal .modal-list button')].findIndex(button=>button.textContent.includes('压缩上下文'))+1`);
    check(compactIndex > 0, 'manual compaction is available on the selected live session');
    await click('#modal .modal-list button:nth-child(' + compactIndex + ')');
    await until(() => read(`document.querySelector('#runtimeView .rtc-state').textContent.includes('上下文压缩完成')`), 'manual compaction result', 30000);
    await shot('manual-compact');
    await send('MOTION_AFTER_COMPACT'); await until(() => outputHas('MOTION_DONE AFTER_COMPACT'), 'first post-compaction response');
    await settled(first);
    check(await visible('#runtimeView .rtc-compaction-boundary'), 'confirmed compaction boundary survives the next accepted message');
    await shot('compact-boundary-light', 1320, 820, 'light');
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
    await until(() => read(`document.querySelector('#runtimeView .turn-outcome-label')?.textContent==='已停止'`), 'consistent stop outcome', 8000);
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
