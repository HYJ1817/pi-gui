'use strict';
const assert = require('node:assert/strict');
const { createBrowserNetworkBoundary } = require('../electron/browser-network-boundary.cjs');
const boundary = createBrowserNetworkBoundary('http://127.0.0.1:7788');
const release = boundary.reserve('http://127.0.0.1:31451');
for (const url of ['http://localhost:7788/api', 'http://localhost.:7788/api', 'http://custom.example:7788/api',
  'http://127.1:31451/action', 'ws://[::1]:31451/action', 'https://127.0.0.2:31451/action']) {
  assert.equal(boundary.blocked(url), true, url);
}
for (const url of ['http://localhost:5173/', 'http://192.168.1.2:8080/', 'https://example.com/']) {
  assert.equal(boundary.blocked(url), false, url);
}
let rules = 0;
let inspect;
const profile = { webRequest: { onBeforeRequest(listener) { rules++; inspect = listener; } } };
boundary.install(profile);
boundary.install(profile);
assert.equal(rules, 1);
inspect({url:'https://custom.example:31451/'}, decision => assert.deepEqual(decision, {cancel:true}));
release();
assert.equal(boundary.blocked('http://localhost:31451/'), false);
console.log('Browser profile request boundary: 12/12');
