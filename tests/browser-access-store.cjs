'use strict';
const assertions = require('node:assert/strict');
let checks = 0;
const assert = Object.fromEntries(['equal', 'deepEqual', 'ok'].map(method => [method, (...args) => {
  assertions[method](...args);
  checks++;
}]));
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBrowserAccessStore } = require('../electron/browser-access-store.cjs');
const { createRuntimeBrowserHost } = require('../electron/browser-runtime-host.cjs');
const defaults = {linkTarget:'system', autoShowAgent:false, livePreviewAutoShow:true,
  livePreviewDefaultExpanded:true, livePreviewSize:'medium', livePreviewRetainLastFrame:true, livePreviewReopen:'next-task'};
const directory = fs.mkdtempSync(path.join(os.tmpdir(),'pi-browser-access-'));
try {
  const file = path.join(directory,'browser.json');
  let store = createBrowserAccessStore(file);
  assert.equal(store.enabled('project'),false);
  assert.ok(store.save('global',null,true).ok);
  assert.ok(store.save('project','private-project',false).ok);
  store = createBrowserAccessStore(file);
  assert.deepEqual(store.read('private-project'),{available:true,global:true,project:false});
  assert.equal(store.enabled('private-project'),false);
  assert.equal(store.enabled('second-project'),true);
  assert.ok(store.save('project','private-project',null).ok);
  assert.equal(store.enabled('private-project'),true);
  assert.equal(store.save('project','private-project','on').code,'invalid_request');
  assert.deepEqual(store.preferences(), defaults);
  assert.ok(store.savePreference('linkTarget','workbench').ok);
  assert.ok(store.savePreference('autoShowAgent',true).ok);
  assert.equal(store.savePreference('linkTarget','unknown').code,'invalid_request');
  store = createBrowserAccessStore(file);
  assert.deepEqual(store.preferences(), {...defaults, linkTarget:'workbench', autoShowAgent:true});
  assert.equal(store.enabled('private-project'),true);
  const choices = {livePreviewAutoShow:false, livePreviewDefaultExpanded:false, livePreviewSize:'large',
    livePreviewRetainLastFrame:false, livePreviewReopen:'never'};
  for (const [key, value] of Object.entries(choices)) assert.ok(store.savePreference(key,value).ok);
  store = createBrowserAccessStore(file);
  assert.deepEqual(store.preferences(), {...defaults,linkTarget:'workbench',autoShowAgent:true,...choices});
  for (const size of ['small','medium','large']) assert.ok(store.savePreference('livePreviewSize',size).ok);
  for (const reopen of ['next-task','never']) assert.ok(store.savePreference('livePreviewReopen',reopen).ok);
  const saved = fs.readFileSync(file,'utf8');
  for (const [key,value] of [['livePreviewAutoShow','false'],['livePreviewDefaultExpanded',1],['livePreviewSize','wide'],
    ['livePreviewRetainLastFrame',null],['livePreviewReopen','always'],['unknown',true],['__proto__',true]]) {
    assert.equal(store.savePreference(key,value).code,'invalid_request');
    assert.equal(fs.readFileSync(file,'utf8'),saved);
  }
  const copy = store.preferences(); copy.livePreviewSize = 'small';
  assert.equal(store.preferences().livePreviewSize,'large');

  // A P2 file acquires P3 defaults without replacing permissions or writing on read.
  const legacy = JSON.stringify({version:1,global:true,projects:{private:false},preferences:{linkTarget:'workbench',autoShowAgent:true}});
  fs.writeFileSync(file,legacy);
  store = createBrowserAccessStore(file);
  assert.deepEqual(store.preferences(),{...defaults,linkTarget:'workbench',autoShowAgent:true});
  assert.equal(store.enabled('private'),false);
  assert.equal(fs.readFileSync(file,'utf8'),legacy);
  fs.writeFileSync(file,JSON.stringify({version:1,global:true,projects:{},preferences:{livePreviewSize:'wide',livePreviewReopen:'always',livePreviewAutoShow:'yes'}}));
  assert.deepEqual(createBrowserAccessStore(file).preferences(),defaults);

  // A failed atomic rename changes neither the last committed file nor memory.
  store = createBrowserAccessStore(file);
  const originalRename = fs.renameSync;
  const before = fs.readFileSync(file,'utf8');
  try {
    fs.renameSync = () => { throw Error('fixture disk failure'); };
    assert.equal(store.savePreference('livePreviewSize','small').code,'settings_save_failed');
  } finally { fs.renameSync = originalRename; }
  assert.deepEqual(store.preferences(),defaults);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.deepEqual(fs.readdirSync(directory),['browser.json']);

  // IPC publishes full preferences only after a trusted, successful commit.
  const handlers = new Map(), sent = [];
  const sender = {mainFrame:{url:'http://127.0.0.1:7788/'},send:(channel,payload)=>sent.push({channel,payload})};
  const window = {webContents:sender,isDestroyed:()=>false};
  createRuntimeBrowserHost({origin:'http://127.0.0.1:7788',getWindow:()=>window,access:store,strictSender:true,
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler)}});
  const preferences = handlers.get('pi-gui:runtime-browser-preferences');
  const event = {sender,senderFrame:sender.mainFrame};
  assert.deepEqual(preferences(event),{ok:true,...defaults});
  assert.equal(sent.length,0);
  const result = preferences(event,{key:'livePreviewSize',value:'small'});
  assert.deepEqual(result,{ok:true,...defaults,livePreviewSize:'small'});
  assert.deepEqual(sent,[{channel:'pi-gui:runtime-browser-preferences',payload:result}]);
  assert.equal(createBrowserAccessStore(file).preferences().livePreviewSize,'small');
  assert.equal(preferences({...event,senderFrame:{url:sender.mainFrame.url}},{key:'livePreviewSize',value:'large'}).code,'desktop_required');
  assert.equal(preferences(event,{key:'livePreviewSize',value:'wide'}).code,'invalid_request');
  try {
    fs.renameSync = () => { throw Error('fixture disk failure'); };
    assert.equal(preferences(event,{key:'livePreviewSize',value:'large'}).code,'settings_save_failed');
  } finally { fs.renameSync = originalRename; }
  assert.equal(sent.length,1);
  assert.equal(preferences(event).livePreviewSize,'small');
  fs.writeFileSync(file,'corrupt');
  store=createBrowserAccessStore(file);
  assert.equal(store.enabled('project'),false);
  assert.equal(store.save('global',null,true).code,'settings_unavailable');
  assert.equal(store.savePreference('livePreviewSize','small').code,'settings_unavailable');
  console.log(`Runtime browser access persistence: ${checks}/${checks}`);
} finally { fs.rmSync(directory,{recursive:true,force:true}); }
