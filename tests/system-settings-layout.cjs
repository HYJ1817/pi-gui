'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const ROOT = path.resolve(__dirname, '..');
const source = bundle(path.join(ROOT, 'public/system-settings.js')).code;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await tick();
  }
  assert.fail('system settings layout fixture did not settle');
}

function makeSnapshot() {
  return {
    persistence: 'saved',
    effective: { keepAwake: false, preventDisplaySleep: false, closeBehavior: 'quit' },
    capabilities: { power: true, tray: true, cache: true, network: true },
    network: {
      settings: { mode: 'system', proxy: '', bypass: '', relaxed: false },
      effective: { electron: { mode: 'system' }, backendStartup: { mode: 'system' }, pi: { note: 'Pi 实际线路尚未确认。' } },
      persistence: 'saved', restartRequired: true, note: '', error: '',
    },
    storage: { canMigrate: true, source: 'managed' },
    browserDirectory: 'C:\\fixture\\profile',
  };
}

const diagnostics = {
  ok: true,
  diagnostics: {
    system: { os: 'Windows_NT', release: '10.0.26200', arch: 'x64', node: 'v24.22.1' },
    bridge: { piRunning: true, bridgeRun: 7 },
    project: { selected: true },
    checks: [
      { id: 'data-readable', ok: true },
      { id: 'data-writable', ok: false },
      { id: 'project-readable', ok: true },
      { id: 'project-writable', ok: null },
      { id: 'pi-running', ok: true },
    ],
  },
};

function page(t, { measureCache = async () => ({ ok: true, status: 'ready', bytes: 0, ticket: 'fixture' }) } = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), {
    url: 'http://127.0.0.1:7788', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const { window: w } = dom;
  const state = makeSnapshot();
  w.piGuiDesktop = { systemSettings: {
    state: async () => ({ ok: true, snapshot: state }),
    measureCache,
    clearCache: async () => ({ ok: true, status: 'empty', bytes: 0 }),
    set: async (key, value) => { state.effective[key] = value; return { ok: true, snapshot: state }; },
    saveNetwork: async settings => {
      state.network.settings = settings;
      state.network.restartRequired = true;
      return { ok: true, snapshot: state };
    },
    testNetwork: async () => ({ ok: true, code: 'connected', durationMs: 8 }),
    quit: async () => ({ ok: true }),
  } };
  w.eval(source);
  let dispose;
  const card = w.document.createElement('div');
  w.document.body.append(card);
  w.fetch = async () => { throw Error('unexpected network; fixture injects all reads'); };
  w.openSystemSettings({
    fetchStorage: async () => ({ ok: true, storage: { dataDirectory: 'C:\\fixture\\data', source: 'managed', piAgentDirectory: 'C:\\fixture\\agent' } }),
    readDiagnostics: async () => diagnostics,
    present(build, close) { dispose = close; build(card); },
  });
  return { w, d: w.document, card, close: () => { dispose?.(); card.remove(); } };
}

test('runtime shows three compact facts and exposes failed checks outside folded diagnostics', async t => {
  const p = page(t);
  await until(() => p.card.textContent.includes('Pi Bridge'));

  const summary = p.card.querySelector('#system-runtime-summary');
  const details = p.card.querySelector('#system-runtime-diagnostics');
  assert.ok(details instanceof p.w.HTMLDetailsElement);
  assert.equal(details.open, false, 'technical diagnostics stay collapsed by default');
  assert.equal(summary.querySelectorAll('.ds-settings-row').length, 3);
  assert.match(summary.textContent, /Windows_NT.*x64|Windows.*x64/);
  assert.match(summary.textContent, /v24\.22\.1/);
  assert.match(summary.textContent, /Pi.*运行中/);
  for (const row of summary.querySelectorAll('.ds-settings-row')) {
    assert.ok(row.querySelector('.ds-settings-row-tail'), 'runtime values stay in the right-side value slot');
    assert.equal(row.querySelector('.ds-settings-row-desc'), null, 'runtime values do not stack under their labels');
  }
  assert.match(p.card.querySelector('#system-runtime-alert').textContent, /应用数据当前不可写/);
  assert.match(details.textContent, /Pi Bridge/);
  assert.match(details.textContent, /项目可写/);
});

test('storage keeps path and cache actions in view and folds directories and bucket details', async t => {
  const p = page(t, { measureCache: async () => ({ ok: true, status: 'ready', bytes: 4096, ticket: 'fixture', buckets: [
    { id: 'default-session-http-cache', status: 'ready', bytes: 1024, cacheBytes: 1024 },
  ] }) });
  await until(() => p.card.querySelector('#system-cache-size')?.textContent.includes('4 KiB'));

  const primary = p.card.querySelector('#system-storage-primary');
  await until(() => p.card.querySelector('#system-storage-feedback') && ![...p.card.querySelectorAll('button')].find(button => button.textContent === '更改路径…')?.disabled);
  const details = p.card.querySelector('#system-storage-details');
  assert.ok(details instanceof p.w.HTMLDetailsElement);
  assert.equal(details.open, false, 'storage details stay collapsed by default');
  assert.equal(primary.querySelectorAll('.ds-settings-row').length, 2);
  assert.match(primary.textContent, /数据保存路径/);
  assert.match(primary.textContent, /可清理缓存/);
  assert.equal(p.card.querySelector('#system-storage-feedback').textContent, '',
    'supported migration does not show a contradictory static unsupported message');
  assert.match(details.textContent, /Electron 浏览器数据目录/);
  assert.match(details.textContent, /Pi Agent 配置目录/);
  assert.match(details.textContent, /主窗口 HTTP 磁盘缓存/);
  assert.equal(p.card.querySelector('#system-cache-actions .danger').disabled, false,
    'a measured nonzero cache total keeps the cleanup action available');
});

test('cache statistics retain distinct loading, failure, partial and confirmed-zero states', async t => {
  let release;
  const pending = page(t, { measureCache: () => new Promise(resolve => { release = resolve; }) });
  await until(() => pending.card.querySelector('#system-cache-size'));
  await until(() => typeof release === 'function');
  assert.match(pending.card.querySelector('#system-cache-size').textContent, /正在统计/);
  release({ ok: false, error: '缓存统计失败，请重试。' });
  await until(() => pending.card.querySelector('#system-cache-feedback').textContent.includes('缓存统计失败'));
  assert.match(pending.card.querySelector('#system-cache-size').textContent, /未知|失败/);
  pending.close();

  const partial = page(t, { measureCache: async () => ({
    ok: false, status: 'unknown', scope: 'system-cache-p2', bytes: null, diskBytes: null, memoryBytes: null,
    buckets: [
      { id: 'default-session-http-cache', status: 'unknown', bytes: null, cacheBytes: null },
      { id: 'default-session-code-cache', status: 'ready', bytes: 4096, cacheBytes: 4096 },
      { id: 'browser-memory-http-cache', status: 'empty', bytes: 0, cacheBytes: 0 },
      { id: 'runtime-memory-http-cache', status: 'unknown', bytes: null, cacheBytes: null },
    ],
  }) });
  await until(() => /大小未知|统计失败|部分不可用/.test(partial.card.querySelector('#system-cache-size')?.textContent || ''));
  assert.match(partial.card.querySelector('#system-cache-size').textContent, /部分不可用/);
  assert.match(partial.card.querySelector('#system-cache-size').textContent, /大小未知/);
  const breakdown = partial.card.querySelector('#system-storage-details .system-cache-breakdown');
  assert.match(breakdown.textContent, /主窗口 HTTP 磁盘缓存：统计失败/);
  assert.match(breakdown.textContent, /主窗口编译代码缓存：4 KiB/);
  assert.match(breakdown.textContent, /内置浏览器 HTTP 内存缓存：0 B/);
  assert.match(breakdown.textContent, /Runtime 浏览器 HTTP 内存缓存：统计失败/);
  partial.close();

  const zero = page(t, { measureCache: async () => ({ ok: true, status: 'empty', bytes: 0, ticket: 'zero' }) });
  await until(() => zero.card.querySelector('#system-cache-size')?.textContent.includes('0 B'));
  assert.equal(zero.card.querySelector('#system-cache-size').textContent.trim(), '0 B');
  zero.close();
});

test('system settings use shared rows and retain usable power, close and network actions', async t => {
  const p = page(t);
  await until(() => p.card.querySelector('#system-network-feedback'));
  assert.ok(p.card.querySelector('#system-network-effective-details') instanceof p.w.HTMLDetailsElement);
  assert.equal(p.card.querySelector('#system-network-effective-details').open, false);
  assert.equal(p.card.querySelector('#system-network-restart').hidden, true,
    'restart messaging is absent until a relevant saved change requires it');
  for (const label of ['保持电脑唤醒', '阻止屏幕休眠']) {
    const toggle = p.card.querySelector(`[role="switch"][aria-label="${label}"]`);
    assert.ok(toggle, `${label} remains available`);
  }
  assert.ok(p.card.querySelector('[aria-label="关闭主窗口时"]'));
  assert.ok([...p.card.querySelectorAll('button')].some(button => button.textContent === '测试连接'));
  assert.ok([...p.card.querySelectorAll('button')].some(button => button.textContent === '保存网络设置'));
  assert.equal(p.card.querySelectorAll('.system-settings-single-value-card').length, 0);
});
