'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '../..');
const PUB = path.join(ROOT, 'public');
const url = rel => pathToFileURL(path.join(PUB, rel)).href;
const text = value => ({ type: 'text', text: value });
async function tick(n = 8) {
  for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve));
}

// 每个入口仍由独立 Node 进程加载产品模块和 Store；只复用建窗与计数逻辑。
async function runSessionSuite(run) {
  let passed = 0, failed = 0;
  function ok(label, value) {
    try {
      // 有的回调只抛断言，有的返回布尔值；不能把 false 当成无返回值。
      const result = typeof value === 'function' ? value() : value;
      if (typeof value !== 'function' || result !== undefined) assert.ok(result, label);
      passed++;
      console.log('  ok  ' + label);
    } catch (error) {
      failed++;
      console.error('  FAIL ' + label + ': ' + error.message);
    }
  }
  const equal = (a, b, label) => ok(label, () => assert.equal(a, b));
  const deep = (a, b, label) => ok(label, () => assert.deepEqual(a, b));
  const stats = () => ({ passed, failed });

  const windows = [];
  const previous = new Map();
  function openPage(origin) {
    const { window } = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
      url: origin, runScripts: 'outside-only', pretendToBeVisual: true,
    });
    windows.push(window);
    window.HTMLElement.prototype.scrollIntoView = () => {};
    return window;
  }
  // 在原有导入点才挂载；另开的独立装配页不替换全局对象。
  function mountPage(json = async () => ({ ok: true })) {
    if (previous.size) throw new Error('套件内只允许一次全局挂载');
    const w = openPage('http://fixture.invalid/');
    w.fetch = async () => ({ ok: true, json });
    const bindings = {
      window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement,
      Event: w.Event, CustomEvent: w.CustomEvent, Node: w.Node, MutationObserver: w.MutationObserver,
      ResizeObserver: w.ResizeObserver, requestAnimationFrame: w.requestAnimationFrame.bind(w),
      cancelAnimationFrame: w.cancelAnimationFrame.bind(w), fetch: w.fetch,
    };
    for (const [key, value] of Object.entries(bindings)) {
      previous.set(key, Object.getOwnPropertyDescriptor(global, key));
      global[key] = value;
    }
    return { w, d: w.document };
  }

  try {
    await run({ ok, equal, deep, stats, mountPage, openPage });
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    for (const w of windows.reverse()) w.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  }
}

module.exports = { ROOT, PUB, url, text, tick, runSessionSuite };
