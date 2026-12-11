'use strict';
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { EventEmitter } = require('node:events');
const { createBrowserAgent } = require('../electron/browser-agent.cjs');
let assertions = 0, attempted = 0;
const check = new Proxy(assert, { get(target, key) { const fn = target[key]; return typeof fn === 'function' ? (...args) => {
  attempted++; const result = fn(...args); assertions++; return result;
} : fn; } });
after(() => console.log(`Browser live stream assertions: ${assertions}/${attempted}`));
const tick = () => new Promise(resolve => setImmediate(resolve));
const scope = id => ({backendInstance:'backend',runtimeId:id,runtimeGeneration:'generation-'+id,projectId:'project',workspaceId:'workspace',workspaceEpoch:'epoch',conversationId:'conversation-'+id});
function fixture() {
  const calls = [], lifecycle = new EventEmitter(), dbg = new EventEmitter();
  let attached = false, destroyed = false, document = 1;
  dbg.isAttached = () => attached;
  dbg.attach = () => { check.equal(attached, false); attached = true; };
  dbg.detach = () => { calls.push(['detach']); attached = false; dbg.emit('detach', {}, 'closed'); };
  dbg.sendCommand = async (method, params) => {
    calls.push([method, params]);
    if (method === 'Page.getFrameTree') return {frameTree:{frame:{id:'main',url:'https://example.test/'}}};
    if (method === 'Accessibility.getFullAXTree') return {nodes:[]};
    return {};
  };
  const wc = new EventEmitter();
  Object.assign(wc, { debugger:dbg, getURL:() => 'https://example.test/', isDestroyed:() => destroyed });
  const browser = {getState:() => ({open:true,url:wc.getURL(),loading:false}),getGeneration:() => 1,
    getDocumentGeneration:() => document,getWebContents:() => wc, setAgentControlled() {},
    subscribeLifecycle(fn) { lifecycle.on('change',fn); return () => lifecycle.off('change',fn); }};
  return {wc,dbg,browser,calls,emit(type) { if (type === 'document') document++; if (type === 'destroyed') destroyed = true; lifecycle.emit('change',{type}); },
    frame(data, sessionId = 1, child) { dbg.emit('message',{},'Page.screencastFrame',{sessionId,data,metadata:{deviceWidth:800,deviceHeight:600,timestamp:123}},child); }};
}
async function agentFixture(t) {
  const f = fixture(), frames = [];
  const agent = createBrowserAgent({browser:f.browser,origin:'http://127.0.0.1:7788',runtime:true});
  t.after(() => agent.dispose());
  check.equal(typeof agent.subscribePreview,'function','Agent offers independent preview subscription');
  const subscribe = () => agent.subscribePreview({scope:scope('A'),tabId:'tab-A',send:frame => frames.push(frame)});
  const run = operation => agent.execute({action:'act',args:{operation}});
  return {...f,agent,frames,subscribe,run};
}
test('preview uses the existing WebContents while Agent is idle, with bounded latest-frame delivery and exact acks', async t => {
  const f = await agentFixture(t);
  const sub = await f.subscribe();
  await tick();
  check.equal(sub.ok,true);
  check.ok(f.calls.findIndex(([name]) => name === 'Page.enable') >= 0,
    'idle preview enables the Page domain before an Agent tool initializes it');
  check.ok(f.calls.findIndex(([name]) => name === 'Page.enable') < f.calls.findIndex(([name]) => name === 'Page.startScreencast'),
    'Page events are enabled before starting the first idle screencast');
  check.equal(f.agent.status().enabled,false,'observing does not grant Agent control');
  const starts = f.calls.filter(([name]) => name === 'Page.startScreencast');
  check.equal(starts.length,1);
  check.deepEqual(starts[0][1],{format:'jpeg',quality:60,maxWidth:640,maxHeight:400,everyNthFrame:3},
    'compact preview caps resolution, quality and frame rate for bounded GPU use');
  check.equal(f.calls.some(([name]) => name === 'Page.setInterceptFileChooserDialog'),false,'preview alone does not intercept user file chooser');
  f.frame('first',10); f.frame('discarded',11); f.frame('latest',12);
  await tick();
  check.equal(f.frames.length,1);
  const frame = f.frames[0];
  check.deepEqual(frame.scope,scope('A'));
  check.equal(frame.tabId,'tab-A'); check.equal(frame.subscriptionId,sub.subscriptionId);
  check.equal(frame.mimeType,'image/jpeg'); check.equal(frame.data,'first');
  check.equal(frame.width,800); check.equal(frame.height,600); check.equal(typeof frame.timestamp,'number');
  check.equal(f.agent.ackPreview(sub.subscriptionId,frame.sequence+1).ok,false);
  check.equal(f.frames.length,1);
  check.equal(f.agent.ackPreview(sub.subscriptionId,frame.sequence).ok,true);
  check.equal(f.frames.length,2); check.equal(f.frames[1].data,'latest');
  check.equal(f.agent.ackPreview(sub.subscriptionId,frame.sequence).ok,false,'duplicate renderer ack is inert');
  check.equal(f.calls.filter(([name]) => name === 'Page.screencastFrameAck').length,3,'one Chromium ack per root frame');
  f.frame('iframe',13,'child');
  check.equal(f.calls.filter(([name]) => name === 'Page.screencastFrameAck').length,3,'iframe casts are never attributed to the main page');
  check.equal(f.agent.unsubscribePreview(sub.subscriptionId).ok,true);
  await tick();
  check.equal(f.calls.filter(([name]) => name === 'Page.stopScreencast').length,1);
  check.equal(f.calls.some(([name]) => name === 'detach'),false,'unsubscribe preserves CDP Agent connection');
});
test('recording and preview share one screencast, regardless of consumer start and stop order', async t => {
  for (const first of ['preview','recording']) {
    const f = await agentFixture(t); f.agent.setEnabled(true);
    let sub;
    if (first === 'preview') sub = await f.subscribe();
    check.equal((await f.run({name:'recording',state:'start'})).ok,true);
    const recordingStart = f.calls.filter(([name]) => name === 'Page.startScreencast').at(-1);
    if (first === 'preview') {
      check.equal(recordingStart[1].maxWidth,640,'preview-first start remains compact when recording joins the shared source');
    } else {
      check.deepEqual(recordingStart[1],{format:'jpeg',quality:65,maxWidth:960,maxHeight:640,everyNthFrame:2},
        'recording-only stream preserves the P1 capture quality');
    }
    if (!sub) sub = await f.subscribe();
    f.frame('jpeg-recorded',20); await tick();
    check.equal(f.calls.filter(([name]) => name === 'Page.startScreencast').length,1);
    if (first === 'preview') {
      f.agent.unsubscribePreview(sub.subscriptionId); await tick();
      check.equal(f.calls.filter(([name]) => name === 'Page.stopScreencast').length,0);
      check.equal((await f.run({name:'recording',state:'stop'})).frames,1);
    } else {
      check.equal((await f.run({name:'recording',state:'stop'})).frames,1);
      check.equal(f.calls.filter(([name]) => name === 'Page.stopScreencast').length,0);
      f.agent.unsubscribePreview(sub.subscriptionId); await tick();
    }
    check.equal(f.calls.filter(([name]) => name === 'Page.stopScreencast').length,1);
    check.equal(f.agent.recordingFrame(0).data,'jpeg-recorded');
    check.equal(f.calls.filter(([name]) => name === 'Page.screencastFrameAck').length,1);
    check.equal((await f.agent.execute({action:'snapshot',args:{}})).ok,true,'Agent remains functional after unsubscribe');
    check.equal(f.dbg.listenerCount('message'),1);
  }
});
test('navigation, destruction and debugger loss fence pending frames and old subscription acks', async t => {
  for (const type of ['document','closed','destroyed','detach']) {
    const f = await agentFixture(t), sub = await f.subscribe();
    f.frame('old',30); f.frame('pending',31);
    if (type === 'detach') { f.dbg.detach(); } else f.emit(type);
    const count = f.frames.length;
    check.equal(f.agent.ackPreview(sub.subscriptionId,1).ok,false);
    f.frame('after-lifecycle',32); await tick();
    check.equal(f.frames.length,count,'no frame escapes after lifetime release');
    check.ok(f.frames.some(frame => frame.code),'consumer receives a safe terminal code');
  }
});
test('previews bypass the serial Agent tool queue and unsubscribe does not cancel a running tool', async t => {
  const f = await agentFixture(t); f.agent.setEnabled(true);
  let release;
  const original = f.dbg.sendCommand;
  f.dbg.sendCommand = async (method, params) => {
    if (method === 'Accessibility.getFullAXTree') await new Promise(resolve => { release = resolve; });
    return original(method,params);
  };
  const tool = f.agent.execute({action:'snapshot',args:{}});
  while (!release) await tick();
  const sub = await f.subscribe();
  f.frame('while-busy',40); await tick();
  check.equal(f.frames[0].data,'while-busy');
  f.agent.unsubscribePreview(sub.subscriptionId); await tick();
  check.equal(f.agent.status().busy,true);
  check.equal(f.calls.some(([name]) => name === 'detach'),false);
  release(); check.equal((await tool).ok,true);
});

test('Host restricts previews to the focused trusted main frame, replaces subscriptions and releases on focus, revoke and shell reload', async t => {
  const { createRuntimeBrowserHost } = require('../electron/browser-runtime-host.cjs');
  const http = require('node:http');
  const handlers = new Map(), sent = [], controllers = [];
  const sender = new EventEmitter(); sender.mainFrame = {url:'http://127.0.0.1:7788/'};
  sender.send = (channel,payload) => sent.push({channel,payload});
  const window = {webContents:sender,isDestroyed:() => false};
  const host = createRuntimeBrowserHost({origin:'http://127.0.0.1:7788', getWindow:() => window,
    ipcMain:{handle:(name,fn) => handlers.set(name,fn)},
    createBridge:() => ({start:async () => {},stop:async () => {},invalidate() {},isSessionActive:() => true,connection:() => ({})}),
    createController:() => {
      const f = fixture(); controllers.push(f);
      return Object.assign(f.browser,{open:() => ({ok:true}),setOccluded() {},syncBounds() {},setBounds() {},destroy() { f.emit('destroyed'); }});
    }});
  await host.start(); t.after(() => host.stop());
  const env = host.environment();
  const action = body => new Promise((resolve,reject) => {
    const req = http.request(new URL('/action',env.PI_GUI_RUNTIME_BROWSER_URL),{method:'POST',headers:{'x-pi-runtime-browser-token':env.PI_GUI_RUNTIME_BROWSER_TOKEN}},res => {
      let text = ''; res.on('data',chunk => {text += chunk;}); res.on('end',() => resolve(JSON.parse(text)));
    }); req.on('error',reject); req.end(JSON.stringify(body));
  });
  const event = {sender,senderFrame:sender.mainFrame};
  const invoke = (name,body,from = event) => handlers.get('pi-gui:runtime-browser-'+name)(from,body);
  check.equal(typeof handlers.get('pi-gui:runtime-browser-subscribe-preview'),'function','Host installs the scoped preview channel');
  const A = scope('A'), B = scope('B');
  for (const scope of [A,B]) {
    check.equal((await action({action:'allocate',scope})).ok,true);
    await action({action:'focus',scope});
    await invoke('enable',{scope,enabled:true});
    await invoke('create-tab',{scope});
  }
  const tab = (await invoke('status',{scope:A})).activeTabId;
  check.equal((await invoke('subscribe-preview',{scope:A,tabId:tab})).code,'not_focused');
  await action({action:'focus',scope:A});
  check.equal((await invoke('subscribe-preview',{scope:A,tabId:tab},{sender:{},senderFrame:{}})).code,'desktop_required');
  check.equal((await invoke('subscribe-preview',{scope:A,tabId:tab},{sender,senderFrame:{url:sender.mainFrame.url}})).code,'desktop_required');
  sender.mainFrame.url = 'https://untrusted.example/';
  check.equal((await invoke('subscribe-preview',{scope:A,tabId:tab})).code,'desktop_required','preview origin check applies even to a non-strict legacy host fixture');
  sender.mainFrame.url = 'http://127.0.0.1:7788/';
  check.equal((await invoke('subscribe-preview',{scope:{...A,runtimeGeneration:'stale'},tabId:tab})).code,'stale_runtime');
  check.equal((await invoke('subscribe-preview',{scope:A,tabId:'other-runtime-tab'})).code,'tab_not_found');
  const before = (await invoke('status',{scope:A})).tabs[0].control;
  const first = await invoke('subscribe-preview',{scope:A,tabId:tab}); check.equal(first.ok,true);
  const sub = await invoke('subscribe-preview',{scope:A,tabId:tab}); check.equal(sub.ok,true);
  check.notEqual(sub.subscriptionId,first.subscriptionId);
  check.equal((await invoke('ack-preview',{scope:A,subscriptionId:first.subscriptionId,sequence:1})).ok,false);
  const count = () => sent.filter(({payload}) => payload.mimeType === 'image/jpeg').length;
  controllers[0].frame('focused-frame',70); await tick();
  const frame = sent.filter(({payload}) => payload.mimeType === 'image/jpeg').at(-1).payload;
  check.equal(frame.subscriptionId,sub.subscriptionId);
  check.deepEqual(frame.scope,A);
  check.equal((await invoke('ack-preview',{scope:B,subscriptionId:sub.subscriptionId,sequence:frame.sequence})).ok,false);
  check.equal((await invoke('ack-preview',{scope:A,subscriptionId:'forged',sequence:frame.sequence})).ok,false);
  check.equal((await invoke('ack-preview',{scope:A,subscriptionId:sub.subscriptionId,sequence:frame.sequence})).ok,true);
  check.equal((await invoke('status',{scope:A})).tabs[0].control,before);
  const delivered = count();
  await action({action:'focus',scope:B});
  controllers[0].frame('hidden-frame',71); await tick();
  check.equal(count(),delivered);
  check.equal(controllers[0].calls.some(([name]) => name === 'detach'),false,'focus leaves the Agent connection intact');
  await action({action:'focus',scope:A});
  const revoked = await invoke('subscribe-preview',{scope:A,tabId:tab}); check.equal(revoked.ok,true);
  const disabled = await invoke('enable',{scope:A,enabled:false});
  check.equal(disabled.ok,true,'session revoke succeeds: '+JSON.stringify(disabled));
  check.equal((await invoke('status',{scope:A})).enabled,false,'session revoke disables the Runtime');
  controllers[0].frame('revoked-frame',72); await tick();
  check.equal(count(),delivered);
  check.equal((await invoke('ack-preview',{scope:A,subscriptionId:revoked.subscriptionId,sequence:1})).ok,false);
  await invoke('enable',{scope:A,enabled:true});
  const reloaded = await invoke('subscribe-preview',{scope:A,tabId:tab}); check.equal(reloaded.ok,true);
  sender.emit('did-start-navigation',{},'http://127.0.0.1:7788/',false,true);
  controllers[0].frame('old-shell',73); await tick();
  check.equal(count(),delivered);
  check.equal((await invoke('unsubscribe-preview',{scope:A,subscriptionId:reloaded.subscriptionId})).ok,false);
});

test('preload exposes only named scoped preview requests and an event disposer', async () => {
  const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
  const ipc = new EventEmitter(), calls = []; let bridge;
  ipc.invoke = async (channel,body) => {calls.push({channel,body}); return {ok:true};};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../electron/preload.cjs'),'utf8'), {
    require(name) { if (name === 'electron') return {contextBridge:{exposeInMainWorld(_name,value) {bridge = value;}},ipcRenderer:ipc}; throw Error(name); },
    process:{platform:'win32',versions:{electron:'test'},argv:[]},
  });
  const api = bridge.runtimeBrowser;
  check.equal(typeof api.subscribePreview,'function');
  const A = scope('A');
  await api.subscribePreview(A,'tab-A'); await api.ackPreview(A,'subscription',4); await api.unsubscribePreview(A,'subscription');
  check.deepEqual(calls.map(call => call.channel),['pi-gui:runtime-browser-subscribe-preview','pi-gui:runtime-browser-ack-preview','pi-gui:runtime-browser-unsubscribe-preview']);
  check.equal(calls[0].body.scope,A); check.equal(calls[0].body.tabId,'tab-A');
  check.equal(calls[1].body.sequence,4); check.equal(calls[2].body.subscriptionId,'subscription');
  const frames = []; const dispose = api.onPreviewFrame(frame => frames.push(frame));
  ipc.emit('pi-gui:runtime-browser-preview-frame',{sender:'never-exposed'},{data:'jpeg'});
  check.deepEqual(frames,[{data:'jpeg'}]);
  dispose(); check.equal(ipc.listenerCount('pi-gui:runtime-browser-preview-frame'),0);
});



test('root CDP navigation releases the old document subscription before controller navigation notification', async t => {
  const f = await agentFixture(t), sub = await f.subscribe(); await tick();
  f.frame('before-navigation',80); f.frame('retained-old-document',81);
  f.dbg.emit('message',{},'Page.frameNavigated',{frame:{id:'main',url:'https://example.test/new'}});
  check.equal(f.agent.ackPreview(sub.subscriptionId,1).ok,false,'CDP document change invalidates preview immediately');
});

test('ack deadline drops all retained image data and only stops screencast when recording has also released it', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  const calls = [], frames = [];
  const source = createBrowserLiveStream({command:async method => {calls.push(method);},ackTimeoutMs:20});
  try {
    await source.startRecording();
    const sub = await source.subscribe({scope:scope('A'),tabId:'tab-A',send:frame => frames.push(frame)}); await tick();
    source.frame({sessionId:90,data:'unacknowledged'});
    source.frame({sessionId:91,data:'only-latest-retained'});
    await new Promise(resolve => setTimeout(resolve,45));
    check.equal(frames.length,2); check.equal(frames[1].code,'preview_ack_timeout');
    check.equal(source.hasPreview(),false);
    check.equal(source.ack(sub.subscriptionId,frames[0].sequence).ok,false);
    check.equal(calls.filter(name => name === 'Page.stopScreencast').length,0);
    check.equal(calls.filter(name => name === 'Page.screencastFrameAck').length,2);
    await source.stopRecording();
    check.equal(calls.filter(name => name === 'Page.stopScreencast').length,1);
  } finally { source.dispose(); }
});

test('frames arriving inside startScreencast wait for the subscribe reply and pending startup release cannot leak a late frame', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  let source, finish, replied = false;
  const calls = [], frames = [];
  source = createBrowserLiveStream({command:async method => {
    calls.push(method);
    if (method === 'Page.startScreencast') {
      source.frame({sessionId:100,data:'early'});
      source.frame({sessionId:101,data:'newest-early'});
    }
  }});
  const sub = await source.subscribe({scope:scope('A'),tabId:'tab-A',send:frame => {check.equal(replied,true);frames.push(frame);}});
  replied = true; await tick();
  check.equal(sub.ok,true); check.equal(frames.length,1); check.equal(frames[0].data,'newest-early');
  source.unsubscribe(sub.subscriptionId); await tick(); source.dispose();
  const waiting = createBrowserLiveStream({command:async method => {
    calls.push(method);
    if (method === 'Page.startScreencast') await new Promise(resolve => {finish = resolve;});
  }});
  const abort = new AbortController();
  const pending = waiting.subscribe({scope:scope('A'),tabId:'tab-A',signal:abort.signal,send:frame => frames.push(frame)});
  await tick(); abort.abort();
  check.equal(waiting.hasPreview(),false);
  const count = frames.length;
  waiting.frame({sessionId:102,data:'late-before-start-reply'});
  finish(); check.equal((await pending).ok,false); await tick();
  check.equal(frames.length,count);
  check.equal(calls.filter(name => name === 'Page.stopScreencast').length,2);
  waiting.dispose();
});

test('protocol ack failure releases renderer subscriptions with a structural error and preserves recording ownership', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  const calls = [], frames = [];
  const source = createBrowserLiveStream({command:async method => {
    calls.push(method);
    if (method === 'Page.screencastFrameAck') throw Error('must-not-appear-in-state');
  }});
  try {
    await source.startRecording();
    const sub = await source.subscribe({scope:scope('A'),tabId:'tab-A',send:frame => frames.push(frame)}); await tick();
    source.frame({sessionId:120,data:'private-pixel-payload'}); await tick();
    check.equal(source.hasPreview(),false);
    check.equal(frames.at(-1).code,'preview_unavailable');
    check.equal('data' in frames.at(-1),false);
    check.equal(JSON.stringify(frames.at(-1)).includes('must-not-appear'),false);
    check.equal(source.ack(sub.subscriptionId,1).ok,false);
    check.equal(calls.filter(name => name === 'Page.stopScreencast').length,0);
    await source.stopRecording();
    check.equal(calls.filter(name => name === 'Page.stopScreencast').length,1);
  } finally {source.dispose();}
});

test('an expired renderer with no recording releases the CDP stream and rejects oversized frames without losing protocol acks', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  const calls = [], frames = [];
  const source = createBrowserLiveStream({command:async method => {calls.push(method);},ackTimeoutMs:20});
  try {
    await source.subscribe({scope:scope('A'),tabId:'tab-A',send:frame => frames.push(frame)}); await tick();
    source.frame({sessionId:130,data:'x'.repeat(4*1024*1024+1)});
    source.frame({sessionId:131,data:'visible'}); await tick();
    check.equal(frames.length,1); check.equal(frames[0].data,'visible');
    await new Promise(resolve => setTimeout(resolve,45));
    check.equal(frames.at(-1).code,'preview_ack_timeout');
    check.equal(calls.filter(name => name === 'Page.screencastFrameAck').length,2);
    check.equal(calls.filter(name => name === 'Page.stopScreencast').length,1);
  } finally {source.dispose();}
});

test('replacing a pending startup subscription settles immediately and coalesces CDP state work', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  let finish;
  const calls = [];
  const source = createBrowserLiveStream({command:async method => {
    calls.push(method);
    if (method === 'Page.startScreencast') await new Promise(resolve => {finish = resolve;});
  }});
  try {
    const abort = new AbortController();
    const pending = source.subscribe({scope:scope('A'),tabId:'tab-A',signal:abort.signal,send() {}});
    await tick(); abort.abort();
    const settled = await Promise.race([pending.then(() => true),tick().then(() => false)]);
    check.equal(settled,true,'release settles subscription independently of an unresponsive start command');
    check.equal(source.hasPreview(),false);
  } finally { finish?.(); source.dispose(); await tick(); }
});

test('preview command rejection while Agent is busy does not detach or poison the running Agent task', async t => {
  const f = await agentFixture(t); f.agent.setEnabled(true);
  let release;
  const original = f.dbg.sendCommand;
  f.dbg.sendCommand = async (method,params) => {
    if (method === 'Accessibility.getFullAXTree') await new Promise(resolve => {release = resolve;});
    if (method === 'Page.startScreencast') throw Error('private failure details');
    return original(method,params);
  };
  const tool = f.agent.execute({action:'snapshot',args:{}});
  while (!release) await tick();
  check.equal((await f.subscribe()).code,'preview_unavailable');
  check.equal(f.agent.status().busy,true);
  check.equal(f.calls.some(([name]) => name === 'detach'),false);
  check.equal(JSON.stringify(f.frames).includes('private failure'),false);
  release(); check.equal((await tool).ok,true);
});

test('a stalled protocol ack expires its own preview even when renderer acks keep succeeding', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  const frames = [], calls = [];
  const source = createBrowserLiveStream({ protocolAckTimeoutMs:20, command:async method => {
    calls.push(method);
    if (method === 'Page.screencastFrameAck') return new Promise(() => {});
  }});
  try {
    const sub = await source.subscribe({scope:scope('A'),tabId:'tab-A',send:frame => frames.push(frame)}); await tick();
    source.frame({sessionId:170,data:'first'}); await tick();
    check.equal(source.ack(sub.subscriptionId,1).ok,true);
    await new Promise(resolve => setTimeout(resolve,45));
    check.equal(source.hasPreview(),false,'protocol timeout is independent from renderer receipt');
    check.equal(frames.at(-1).code,'preview_unavailable');
    check.equal(calls.filter(method => method === 'Page.stopScreencast').length,1);
  } finally { source.dispose(); }
});

test('a rejected old protocol ack never releases a replacement subscription', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  const frames = []; let rejectOld;
  const source = createBrowserLiveStream({ command:async (method, params) => {
    if (method === 'Page.screencastFrameAck' && params.sessionId === 180) return new Promise((_, reject) => { rejectOld = reject; });
  }});
  try {
    const first = await source.subscribe({scope:scope('A'),tabId:'tab-A',send() {}}); await tick();
    source.frame({sessionId:180,data:'old'}); await tick();
    source.unsubscribe(first.subscriptionId);
    const next = await source.subscribe({scope:scope('A'),tabId:'tab-A',send:frame => frames.push(frame)}); await tick();
    source.frame({sessionId:181,data:'new'}); await tick();
    rejectOld(Error('old command failure')); await tick();
    check.equal(source.hasPreview(),true,'late failure only owns its original lease');
    check.equal(source.ack(next.subscriptionId,1).ok,true);
    check.equal(frames.some(frame => frame.code),false);
  } finally { source.dispose(); }
});

test('a stalled stop has a bounded transition and a fresh subscription can recover without a late stop response changing source state', async () => {
  const { createBrowserLiveStream } = require('../electron/browser-live-stream.cjs');
  const calls = []; let finishStop, stops = 0;
  const source = createBrowserLiveStream({ commandTimeoutMs:20, command:async method => {
    calls.push(method);
    if (method === 'Page.stopScreencast' && ++stops === 1) await new Promise(resolve => { finishStop = resolve; });
  }});
  try {
    const first = await source.subscribe({scope:scope('A'),tabId:'tab-A',send() {}}); await tick();
    source.unsubscribe(first.subscriptionId); await tick();
    const blocked = source.subscribe({scope:scope('A'),tabId:'tab-A',send() {}});
    const result = await Promise.race([blocked,new Promise(resolve => setTimeout(() => resolve({code:'test_deadline'}),75))]);
    check.equal(result.code,'preview_unavailable','stop transition expires independently from the subscribe deadline');
    const frames = [];
    const next = await source.subscribe({scope:scope('A'),tabId:'tab-A',send:frame => frames.push(frame)}); await tick();
    check.equal(next.ok,true,'a fresh request is not trapped behind the expired transition');
    const stoppedBeforeLateResponse = calls.filter(name => name === 'Page.stopScreencast').length;
    finishStop(); await tick();
    check.equal(calls.filter(name => name === 'Page.stopScreencast').length,stoppedBeforeLateResponse,
      'late response does not enqueue another transition');
    source.frame({sessionId:190,data:'recovered'}); await tick();
    check.equal(frames[0].data,'recovered');
    source.unsubscribe(next.subscriptionId); await tick();
    check.equal(calls.filter(name => name === 'Page.startScreencast').length,2);
    check.equal(calls.filter(name => name === 'Page.stopScreencast').length,stoppedBeforeLateResponse+1,
      'late old stop completion does not mark the replacement source stopped');
  } finally { finishStop?.(); source.dispose(); }
});

test('an expired preview connection fences a delayed Page enable before a replacement can start', async t => {
  const f = fixture(), calls = [];
  let releaseEnable, enables = 0;
  f.dbg.sendCommand = async method => {
    calls.push(method);
    if (method === 'Page.enable' && ++enables === 1) await new Promise(resolve => { releaseEnable = resolve; });
    return {};
  };
  const agent = createBrowserAgent({browser:f.browser,origin:'http://127.0.0.1:7788',runtime:true,commandTimeoutMs:20});
  t.after(() => agent.dispose());
  const subscribe = () => agent.subscribePreview({scope:scope('A'),tabId:'tab-A',send() {}});
  const first = await Promise.race([subscribe(),new Promise(resolve => setTimeout(() => resolve({code:'test_deadline'}),100))]);
  check.equal(first.code,'stale_preview');
  const next = await subscribe();
  check.equal(next.ok,true);
  const starts = calls.filter(method => method === 'Page.startScreencast').length;
  releaseEnable(); await tick(); await tick();
  check.equal(calls.filter(method => method === 'Page.startScreencast').length,starts,'old Page enable cannot enqueue a start on the replacement attachment');
  check.equal(agent.ackPreview(next.subscriptionId,1).code,'stale_preview_frame');
});

test('a timed out native stop is retired before a replacement CDP attachment starts', async t => {
  const f = fixture(), calls = [];
  let attachment = 0, releaseStop, stops = 0, activeAttachment = null;
  const attach = f.dbg.attach;
  f.dbg.attach = () => { attach(); attachment++; };
  f.dbg.sendCommand = async method => {
    const own = attachment;
    calls.push([method, own]);
    if (method === 'Page.stopScreencast' && ++stops === 1) {
      await new Promise(resolve => { releaseStop = resolve; });
      if (attachment === own) activeAttachment = null;
    }
    if (method === 'Page.startScreencast') activeAttachment = own;
    return {};
  };
  const agent = createBrowserAgent({browser:f.browser,origin:'http://127.0.0.1:7788',runtime:true,commandTimeoutMs:20});
  t.after(() => agent.dispose());
  const subscribe = () => agent.subscribePreview({scope:scope('A'),tabId:'tab-A',send() {}});
  const first = await subscribe();
  agent.unsubscribePreview(first.subscriptionId); await tick();
  await new Promise(resolve => setTimeout(resolve,45));
  check.ok(f.calls.some(([method]) => method === 'detach'),'deadline retires the uncertain native connection');
  const next = await subscribe();
  check.equal(next.ok,true);
  check.equal(attachment,2);
  releaseStop(); await tick();
  check.equal(activeAttachment,2,'old stop owns only its retired CDP connection');
  check.equal(calls.filter(([method]) => method === 'Page.startScreencast').length,2);
});

test('an old Agent command deadline cannot detach the replacement preview connection', async t => {
  for (const stalledMethod of ['Accessibility.getFullAXTree','Runtime.enable']) {
    const f = fixture();
    let entered, stallStart = true;
    const original = f.dbg.sendCommand;
    f.dbg.sendCommand = async (method,params) => {
      if (method === stalledMethod) { entered = true; return new Promise(() => {}); }
      if (method === 'Page.startScreencast' && stallStart) return new Promise(() => {});
      return original(method,params);
    };
    const agent = createBrowserAgent({browser:f.browser,origin:'http://127.0.0.1:7788',runtime:true,commandTimeoutMs:20,cdpTimeoutMs:90});
    t.after(() => agent.dispose());
    agent.setEnabled(true);
    const old = agent.execute({action:'snapshot',args:{}});
    while (!entered) await tick();
    const subscribe = () => agent.subscribePreview({scope:scope('A'),tabId:'tab-A',send() {}});
    check.equal((await subscribe()).ok,false);
    stallStart = false;
    const replacement = await subscribe();
    check.equal(replacement.ok,true);
    const detached = f.calls.filter(([method]) => method === 'detach').length;
    check.equal((await old).code,'timeout');
    check.equal(f.calls.filter(([method]) => method === 'detach').length,detached,'old command cleanup owns only its captured connection');
    check.equal(agent.status().available,true);
    check.equal(agent.unsubscribePreview(replacement.subscriptionId).ok,true);
  }
});

test('a waiting initial Browser readiness deadline cannot retire a later preview attachment', async t => {
  const f = fixture();
  let entered = false;
  f.browser.ready = () => { entered = true; return new Promise(() => {}); };
  const agent = createBrowserAgent({browser:f.browser,origin:'http://127.0.0.1:7788',runtime:true,cdpTimeoutMs:40});
  t.after(() => agent.dispose());
  agent.setEnabled(true);
  const old = agent.execute({action:'snapshot',args:{}});
  while (!entered) await tick();
  const preview = await agent.subscribePreview({scope:scope('A'),tabId:'tab-A',send() {}});
  check.equal(preview.ok,true);
  check.equal((await old).code,'timeout');
  check.equal(f.calls.some(([method]) => method === 'detach'),false);
  check.equal(agent.status().available,true);
  check.equal(agent.unsubscribePreview(preview.subscriptionId).ok,true);
});
