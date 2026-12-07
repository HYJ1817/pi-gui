'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const script = bundle(path.join(__dirname, '../public/provider-management/model-panes.js')).code;

function boot({ count = 3, order = ['model-0'], discovery = {}, models = null } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1/' });
  const { window: w } = dom;
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.eval(script);
  let draft = { models: models || Array.from({ length: count }, (_, n) => ({ modelId: `model-${n}`, source: 'remote', name: n === 399 ? 'Needle' : null, reasoning: null, input: null })), order, touchedSelection: false };
  const calls = [];
  const pane = w.renderModelPanes({ draft, discovery: { status: 'unapproved', models: [], test: { status: 'idle' }, ...discovery },
    onRefresh: () => calls.push('refresh'), onAuthorize: () => calls.push('authorize'), onTest: () => calls.push('connection'),
    onTestModel: id => calls.push(['model', id]),
    dispatch(action) {
      calls.push(action);
      if (action.type === 'select-visible') draft = { ...draft, order: action.selected ? [...new Set([...draft.order, ...action.visibleIds])] : draft.order.filter(id => !action.visibleIds.includes(id)) };
      if (action.type === 'model-field') draft = { ...draft, models: draft.models.map(m => m.modelId === action.modelId ? { ...m, [action.field]: action.value } : m) };
      return draft;
    } });
  w.document.body.append(pane.node);
  return { w, pane, calls, get draft() { return draft; }, close() { pane.destroy?.(); dom.window.close(); } };
}

test('initial model controls pull and test directly without a separate authorization action', () => {
  const env = boot();
  try {
    const pull = env.pane.node.querySelector('[data-refresh-models]');
    assert.ok(pull, 'pull control is present before any directory request');
    assert.equal(pull.textContent.trim(), '拉取模型');
    pull.click();
    env.pane.node.querySelector('[data-test-connection]').click();
    assert.deepEqual(env.calls, ['refresh', 'connection']);
    assert.doesNotMatch(env.pane.node.textContent, /授权并发现|尚未授权/);
  } finally { env.close(); }
});

test('directory changes and missing selected models are visible without removing configuration', () => {
  const env = boot({ models: [{ modelId: 'model-0', source: 'configured', remoteMissing: true }],
    discovery: { status: 'ready', models: [{ modelId: 'new' }], changes: { currentCount: 1, addedCount: 1, removedCount: 1 } } });
  try {
    assert.match(env.pane.node.textContent, /1 个模型.*新增 1.*移除 1/);
    assert.match(env.pane.node.querySelector('[data-chosen-model="model-0"]').textContent, /远端未列出/);
    assert.deepEqual(env.draft.order, ['model-0']);
    assert.doesNotMatch(env.pane.node.querySelector('.pm-model-row').textContent, /上下文未知|输出未知/);
  } finally { env.close(); }
});

test('single model test callbacks and inference results stay associated with their model', () => {
  const env = boot({ order: ['model-0', 'model-1'], discovery: { status: 'ready', models: [], test: { status: 'ready', modelId: 'model-1', facts: { inferenceVerified: true, elapsedMs: 21 } } } });
  try {
    env.pane.node.querySelector('[data-test-model="model-0"]').click();
    assert.deepEqual(env.calls, [['model', 'model-0']]);
    assert.match(env.pane.node.querySelector('[data-chosen-model="model-1"]').textContent, /推理成功.*21 ms/);
    assert.doesNotMatch(env.pane.node.querySelector('[data-chosen-model="model-0"]').textContent, /推理成功/);
    assert.doesNotMatch(env.pane.node.querySelector('.pm-discovery-text').textContent, /连接测试：/);
  } finally { env.close(); }
});

test('large model directories render bounded batches while selection and search cover every candidate', () => {
  const env = boot({ count: 500, order: [] });
  try {
    assert.ok(env.pane.node.querySelectorAll('[data-model-row]').length <= 150);
    assert.ok(env.pane.node.querySelector('[data-more-models="candidates"]'));
    const all = env.pane.node.querySelector('[data-select-all-candidates]');
    all.click();
    assert.equal(env.draft.order.length, 500);
    const query = env.pane.node.querySelector('[data-model-search="candidates"]');
    query.value = 'Needle'; query.dispatchEvent(new env.w.Event('input'));
    assert.equal(env.pane.node.querySelectorAll('[data-model-row]').length, 1);
    assert.ok(env.pane.node.querySelector('[data-model-row="model-399"]'));
    assert.equal(env.draft.order.length, 500);
  } finally { env.close(); }
});

test('reasoning uses the shared picker and destroy removes its portaled menu', () => {
  const env = boot();
  try {
    env.pane.node.querySelector('[data-model-advanced-toggle="model-0"]').click();
    assert.equal(env.pane.node.querySelectorAll('select').length, 0);
    const picker = env.pane.node.querySelector('[data-model-field="model-0:reasoning"]');
    assert.ok(picker);
    picker.getBoundingClientRect = () => ({ left: 0, right: 160, top: 0, bottom: 34, width: 160, height: 34 });
    picker.click();
    assert.ok(env.w.document.querySelector('[role="listbox"]'));
    env.pane.destroy();
    assert.equal(env.w.document.querySelector('[role="listbox"]'), null);
  } finally { env.close(); }
});

test('IME searches commit on composition end and a directory update preserves search and scroll', async () => {
  const env = boot({ count: 500 });
  try {
    const query = env.pane.node.querySelector('[data-model-search="candidates"]');
    query.focus(); query.value = 'Needle';
    query.dispatchEvent(new env.w.CompositionEvent('compositionstart'));
    query.dispatchEvent(new env.w.InputEvent('input', { isComposing: true }));
    assert.ok(env.pane.node.querySelectorAll('[data-model-row]').length > 1);
    query.dispatchEvent(new env.w.CompositionEvent('compositionend'));
    await Promise.resolve();
    assert.equal(env.pane.node.querySelectorAll('[data-model-row]').length, 1);
    const list = env.pane.node.querySelector('[data-model-list="candidates"]');
    list.scrollTop = 37;
    env.pane.update(env.draft);
    assert.equal(env.w.document.activeElement, query);
    assert.equal(query.value, 'Needle');
    assert.equal(list.scrollTop, 37);
  } finally { env.close(); }
});

test('a cancelled single model test leaves no orphan running result when a different model starts', () => {
  const env = boot({ order: ['model-0', 'model-1'], discovery: { status: 'ready', test: { status: 'running', modelId: 'model-0' } } });
  try {
    env.pane.setDiscovery({ status: 'ready', test: { status: 'running', modelId: 'model-1' } });
    assert.equal(env.pane.node.querySelector('[data-test-model="model-0"]').textContent, '测试');
    assert.equal(env.pane.node.querySelector('[data-test-model="model-1"]').textContent, '测试中…');
    env.pane.setDiscovery({ status: 'ready', test: { status: 'ready', modelId: 'model-1', facts: { inferenceVerified: true } } });
    assert.equal(env.pane.node.querySelector('[data-test-model="model-0"]').disabled, false);
  } finally { env.close(); }
});

test('name composition survives a concurrent directory state update and commits its final value', async () => {
  const env = boot();
  try {
    env.pane.node.querySelector('[data-model-advanced-toggle="model-0"]').click();
    const name = env.pane.node.querySelector('[data-model-field="model-0:name"]');
    name.focus(); name.dispatchEvent(new env.w.CompositionEvent('compositionstart', { bubbles: true }));
    name.value = '测试名称'; name.dispatchEvent(new env.w.InputEvent('input', { bubbles: true, isComposing: true }));
    env.pane.setDiscovery({ status: 'ready', models: [], test: { status: 'idle' } });
    assert.equal(name.isConnected, true);
    assert.equal(env.w.document.activeElement, name);
    name.dispatchEvent(new env.w.CompositionEvent('compositionend', { bubbles: true }));
    await Promise.resolve();
    assert.equal(env.pane.node.querySelector('[data-model-field="model-0:name"]').value, '测试名称');
  } finally { env.close(); }
});

test('model inference evidence survives metadata edits but cannot move to another credential or endpoint', () => {
  const env = boot({ discovery: { status: 'ready', test: { status: 'ready', modelId: 'model-0', facts: { inferenceVerified: true, elapsedMs: 11 } } } });
  try {
    const current = { ...env.draft, providerId: 'fixture', connection: { baseUrl: 'https://one.invalid/v1', api: 'openai-completions' }, envReference: '$ONE_KEY' };
    env.pane.update(current, { discovery: { status: 'ready', test: { status: 'ready', modelId: 'model-0', facts: { inferenceVerified: true, elapsedMs: 11 } } } });
    env.pane.update({ ...current, displayName: 'Changed name' });
    assert.match(env.pane.node.querySelector('[data-chosen-model="model-0"]').textContent, /推理成功/);
    env.pane.update({ ...current, envReference: '$TWO_KEY' });
    assert.doesNotMatch(env.pane.node.querySelector('[data-chosen-model="model-0"]').textContent, /推理成功/);
    env.pane.setDiscovery({ status: 'ready', test: { status: 'ready', modelId: 'model-0', facts: { inferenceVerified: true, elapsedMs: 19 } } });
    assert.match(env.pane.node.querySelector('[data-chosen-model="model-0"]').textContent, /19 ms/);
    env.pane.update({ ...current, connection: { ...current.connection, baseUrl: 'https://two.invalid/v1' } });
    assert.doesNotMatch(env.pane.node.querySelector('[data-chosen-model="model-0"]').textContent, /推理成功/);
  } finally { env.close(); }
});
