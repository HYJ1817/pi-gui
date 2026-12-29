/* Real project settings module with offline GETs, isolated DOM storage and a
 * clipboard double. No file writes, network, Pi, or model execution. */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.resolve(__dirname, '../public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const { code } = bundle(path.join(pub, 'project-config.js'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const runtimeIds = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const prefix = 'pi-gui.workflow-templates.v1:';
const model = { provider: 'sample', id: 'lab/model:1', name: 'DO-NOT-COPY', apiKey: 'fixture-secret' };
const modelChoice = JSON.stringify([model.provider, model.id]);

function fixture(t) {
  const errors = [], calls = [], copies = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const { window: w } = new JSDOM(html, {
    pretendToBeVisual: true, url: 'http://127.0.0.1/', runScripts: 'outside-only', virtualConsole,
  });
  t.after(() => { w.close(); assert.deepEqual(errors, []); });
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.eval(code);
  w.S.cwd = '/temporary/alpha';
  w.S.workspaceGeneration = 3;
  w.S.hasProject = true;
  w.S.models = [model];
  const config = { version: 2, model: null, thinking: null, instructions: 'private instructions',
    ignore: [], commands: [{ name: 'test', command: 'private command' }], fallback: { enabled: false, chain: [] } };
  const runtime = { cwd: '/temporary/beta', root: '/temporary/beta', workspaceId: 'project-b',
    workspaceEpoch: 'epoch-b', repoId: 'repo-b', projectId: 'b', branch: '' };
  let revision = 0;
  function selectRuntime(index = 0, epoch = 'epoch-b') {
    runtime.workspaceEpoch = epoch;
    revision++;
    w.seedRuntimeSnapshot({ backendInstance: 'fixture', items: runtimeIds.map(conversationId => ({
      conversationId, kind: 'project', title: 'offline', titleRevision: 1, revision,
      workspace: { ...runtime }, lifecycle: 'dormant', activity: 'idle', owner: null,
    })) });
    w.setGitConversationScope(runtimeIds[index]);
  }
  const response = { thinkingLevels: ['off', 'low', 'high'], config, defaults: {}, revision: 'fixture', warnings: [], env: {} };
  w.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body && JSON.parse(options.body) });
    const data = url.endsWith('/model-options')
      ? { ok: true, models: [{ providerId: 'runtime', modelId: 'different' }] }
      : { ok: true, hasProject: true, cwd: url.endsWith('/scoped') ? runtime.cwd : w.S.cwd, ...response };
    return { ok: true, status: 200, json: async () => structuredClone(data) };
  };
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async text => copies.push(text) } });
  const d = w.document;
  const find = selector => d.querySelector('#modalCard ' + selector);
  const action = name => find('[data-workflow="' + name + '"]');
  const preset = name => find('[role=radio][data-value="' + name + '"]');
  const field = name => find('[data-field="workflow-' + name + '"]');
  const keys = () => Object.keys(w.localStorage).filter(key => key.startsWith(prefix));
  const open = async () => {
    await w.openProjectSettings();
    assert.ok(action('open') && !action('open').closest('[hidden]'));
    action('open').click();
    assert.ok(!find('#workflowTemplates').hidden);
  };
  function options(name) {
    const trigger = field(name);
    trigger.getBoundingClientRect = () => ({ left: 20, top: 30, width: 240, height: 34, right: 260, bottom: 64 });
    trigger.click();
    return [...d.getElementById(trigger.getAttribute('aria-controls')).querySelectorAll('[role=option]')];
  }
  async function choose(name, value) {
    const item = options(name).find(item => item.dataset.value === value);
    assert.ok(item && !item.disabled, name + ' ' + value);
    item.click();
    await tick();
    assert.equal(field(name).dataset.value, value);
  }
  return { w, d, response, calls, copies, selectRuntime, find, action, preset, field, open, keys, choose, options };
}

test('visible project entry, four distinct plans, read-only review, explicit copy and no implicit writes', async t => {
  const { w, d, find, open, copies, calls, action, preset, keys } = fixture(t);
  await open();
  assert.equal(action('open').textContent, 'Agent 工作流模板');
  assert.equal(d.activeElement, preset('standard'));
  assert.equal(find('#workflowTemplates select'), null);
  assert.equal(d.querySelectorAll('#workflowTemplates .ds-settings-row-flat-no-divider').length, 9);
  const plans = new Set();
  action('review').click();
  for (const [key, title] of Object.entries({ quick: '快速修复', standard: '标准开发', risk: '高风险修改', explore: '多方案探索' })) {
    preset(key).click();
    const preview = find('.workflow-plan');
    assert.ok(preview.readOnly && !preview.hidden);
    assert.ok(preview.value.includes(title));
    assert.match(preview.value, /不构成授权/);
    assert.doesNotMatch(preview.value, /private|temporary|fixture-secret/);
    plans.add(preview.value);
  }
  assert.equal(plans.size, 4);
  assert.match(find('.workflow-plan').value, /至少两种方案[\s\S]*不写文件/);
  assert.equal(copies.length, 0);
  action('copy').click(); await tick();
  assert.deepEqual(copies, [find('.workflow-plan').value]);
  assert.deepEqual(keys(), []);
  action('back').click();
  assert.equal(d.activeElement, action('open'));
  find('.modal-actions .btn.primary').click(); await tick();
  assert.deepEqual(calls.map(c => c.method), ['GET']);
  assert.ok(w.document.querySelector('#modal').hidden);
});

test('each preset keeps its own draft and persists only the chosen fields, no project form pollution', async t => {
  const { w, find, calls, action, preset, field, keys, choose, open } = fixture(t);
  await w.openProjectSettings();
  const instructions = find('textarea');
  instructions.value = 'keep this unsaved project edit';
  action('open').click();
  const settings = { model: modelChoice, thinking: 'high', roles: 'audit', permission: 'confirm',
    isolation: 'each', parallel: '4', verify: 'faults', budget: 'large', stop: 'risk' };
  for (const [key, value] of Object.entries(settings)) await choose(key, value);
  preset('quick').click();
  await choose('budget', 'medium');
  preset('standard').click();
  for (const [key, value] of Object.entries(settings)) assert.equal(field(key).dataset.value, value);
  action('review').click();
  for (const word of ['sample', 'lab/model:1', 'high', '安全审查', '每次修改前确认', '每个 Agent', '4 个', '故障注入', '100k', '新风险']) {
    assert.ok(find('.workflow-plan').value.includes(word), word);
  }
  assert.deepEqual(keys(), []);
  action('save').click();
  assert.equal(keys().length, 1);
  const saved = w.localStorage.getItem(keys()[0]);
  assert.doesNotMatch(saved + keys()[0], /temporary|alpha|private|apiKey|fixture-secret|DO-NOT-COPY|instructions|commands/);
  assert.deepEqual(JSON.parse(saved), { v: 1, active: 'standard', templates: {
    standard: { ...settings, model: { providerId: 'sample', modelId: 'lab/model:1' } },
  } });
  assert.equal(calls.length, 1);
  action('back').click();
  assert.equal(instructions.value, 'keep this unsaved project edit');
  find('.modal-actions .btn.primary').click(); await tick();
  const put = calls.find(c => c.method === 'PUT');
  assert.equal(put.body.instructions, instructions.value);
  assert.deepEqual(Object.keys(put.body).sort(), ['__expectedCwd', 'commands', 'expectedRevision', 'fallback', 'ignore', 'instructions', 'model', 'thinking']);
  assert.equal(put.body.model, null);
  assert.equal(put.body.thinking, null);
  await open();
  for (const [key, value] of Object.entries(settings)) assert.equal(field(key).dataset.value, value);
  preset('quick').click();
  assert.equal(field('budget').dataset.value, 'small');
  action('save').click();
  await open();
  assert.equal(preset('quick').getAttribute('aria-checked'), 'true');
  preset('standard').click();
  assert.equal(field('model').dataset.value, modelChoice);
  action('reset').click();
  assert.equal(field('model').dataset.value, '');
  await open(); preset('standard').click();
  assert.equal(field('model').dataset.value, modelChoice, 'reset does not write without save');
});

test('Classic A → B → A isolates drafts, stale and disposed editors cannot write', async t => {
  const { w, find, keys, action, preset, open, calls } = fixture(t);
  await open();
  preset('risk').click(); action('save').click();
  const first = w.localStorage.getItem(keys()[0]);
  preset('quick').click();
  w.S.cwd = '/temporary/ALPHA'; w.S.workspaceGeneration++;
  action('save').click();
  assert.match(find('.workflow-error').textContent, /会话已变化/);
  assert.equal(w.localStorage.getItem(keys()[0]), first);
  const old = action('save');
  await open();
  assert.equal(preset('standard').getAttribute('aria-checked'), 'true');
  preset('explore').click(); action('save').click();
  assert.equal(keys().length, 2);
  w.S.cwd = '/temporary/alpha'; w.S.workspaceGeneration++;
  await open(); old.click();
  assert.equal(preset('risk').getAttribute('aria-checked'), 'true');
  assert.equal(w.localStorage.getItem(keys()[0]), first);
  assert.ok(calls.every(c => c.method === 'GET'));
});

test('Runtime uses its own catalog and workspace epoch, sharing only within one project across conversations', async t => {
  const { w, find, selectRuntime, field, action, keys, open, choose, calls } = fixture(t);
  const selected = JSON.stringify(['runtime', 'different']);
  selectRuntime(); await open();
  await choose('model', selected);
  action('save').click();
  assert.ok(keys()[0].endsWith('runtime:project-b:epoch-b'));
  assert.doesNotMatch(w.localStorage.getItem(keys()[0]), /sample|fixture-secret|alpha/);
  selectRuntime(1); await open();
  assert.equal(field('model').dataset.value, selected);
  selectRuntime(1, 'replacement');
  action('save').click();
  assert.match(find('.workflow-error').textContent, /会话已变化/);
  await open();
  assert.equal(field('model').dataset.value, '');
  assert.ok(calls.every(c => c.method === 'GET' && ['/api/project-config/scoped', '/api/project-config/model-options'].includes(c.url)));
  w.setGitConversationScope(null); await open();
  assert.equal(field('model').dataset.value, '');
});

test('disabled provider, missing and reordered models and levels never silently replace a saved choice', async t => {
  const { w, find, response, field, action, open, choose, options } = fixture(t);
  await open(); await choose('model', modelChoice); await choose('thinking', 'high'); action('save').click();
  w.replacePickerProviders([{ providerId: 'sample', enabled: false }]);
  assert.match(find('.workflow-notice').textContent, /核对/);
  assert.ok(options('model').find(n => n.dataset.value === modelChoice).disabled);
  w.closeModal();
  assert.equal(w.document.querySelector('.pi-anchored-menu'), null);
  w.S.models = [{ provider: 'other', id: model.id }];
  response.thinkingLevels = ['off'];
  await open();
  assert.equal(field('model').dataset.value, modelChoice);
  assert.match(field('thinking').textContent, /待核对/);
  action('review').click();
  assert.match(find('.workflow-plan').value, /待核对 · sample · lab\/model:1/);
  assert.match(find('.workflow-plan').value, /待核对 · high/);
  w.replacePickerProviders([]);
  w.S.models = [...w.S.models, model];
  await open();
  assert.equal(field('model').dataset.value, modelChoice);
  assert.doesNotMatch(field('model').textContent, /待核对/);
});

test('quota failures retain the draft for retry, conflicts preserve the other writer', async t => {
  const { w, keys, find, open, preset, action, field, choose } = fixture(t);
  await open(); action('save').click();
  const key = keys()[0], original = w.localStorage.getItem(key);
  const set = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = () => { throw Error('private failure'); };
  await choose('parallel', '4'); action('save').click();
  assert.match(find('.workflow-error').textContent, /本地保存失败/);
  assert.equal(w.localStorage.getItem(key), original);
  assert.equal(field('parallel').dataset.value, '4');
  w.Storage.prototype.setItem = set;
  action('save').click();
  assert.equal(find('.workflow-error').textContent, '');
  assert.equal(JSON.parse(w.localStorage.getItem(key)).templates.standard.parallel, '4');
  w.localStorage.setItem(key, original);
  preset('quick').click(); action('save').click();
  assert.match(find('.workflow-error').textContent, /别处更改/);
  assert.equal(w.localStorage.getItem(key), original);
  action('review').click();
  assert.match(find('.workflow-plan').value, /快速修复/);
});

test('bad data, unavailable storage, unknown fields and invalid enums stay closed without overwriting', async t => {
  const { w, open, keys, find, action } = fixture(t);
  await open(); action('save').click();
  const key = keys()[0], record = JSON.parse(w.localStorage.getItem(key));
  for (const raw of ['{', 'x'.repeat(8193), '{"v":1,"active":"__proto__","templates":{}}',
    JSON.stringify({ ...record, v: 42 }), JSON.stringify({ ...record, apiKey: 'private failure' }),
    JSON.stringify(record).replace('"scoped"', '"allow-all"'), JSON.stringify(record).replace('"2"', '"5000"'),
    JSON.stringify(record).replace('"model":null', '"model":{"providerId":"p","modelId":"<script>"}')]) {
    w.localStorage.setItem(key, raw);
    await open();
    assert.ok(action('save').disabled);
    assert.equal(w.localStorage.getItem(key), raw);
    assert.match(find('.workflow-error').textContent, /格式异常/);
    assert.doesNotMatch(find('#workflowTemplates').textContent, /private failure|allow-all|<script>/);
  }
  Object.defineProperty(w, 'localStorage', { get() { throw Error('denied'); } });
  await open();
  assert.ok(action('save').disabled);
  assert.match(find('.workflow-error').textContent, /无法读取/);
});

test('manual copy fallback and stale clipboard completion never mark another plan copied', async t => {
  const { w, d, action, preset, find, open } = fixture(t);
  w.navigator.clipboard.writeText = async () => { throw Error('denied'); };
  await open(); action('review').click();
  action('copy').focus(); action('copy').click(); await tick();
  const plan = find('.workflow-plan');
  assert.match(find('.workflow-copy-status').textContent, /手动复制/);
  assert.equal(d.activeElement, plan);
  assert.equal(plan.selectionEnd, plan.value.length);
  let resolve;
  w.navigator.clipboard.writeText = () => new Promise(done => { resolve = done; });
  action('copy').click();
  preset('risk').click();
  resolve(); await tick();
  assert.equal(find('.workflow-copy-status').textContent, '');
  assert.ok(!action('copy').hasAttribute('aria-busy'));
  assert.match(plan.value, /高风险修改/);
});
