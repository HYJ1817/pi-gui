'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBrowserAccessStore } = require('../electron/browser-access-store.cjs');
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
  fs.writeFileSync(file,'corrupt');
  store=createBrowserAccessStore(file);
  assert.equal(store.enabled('project'),false);
  assert.equal(store.save('global',null,true).code,'settings_unavailable');
  console.log('Runtime browser access persistence: 11/11');
} finally { fs.rmSync(directory,{recursive:true,force:true}); }
