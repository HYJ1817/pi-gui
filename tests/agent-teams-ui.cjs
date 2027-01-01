'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { fixture, reply, scope } = require('./fixtures/agent-teams.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function page(t) {
  const dom = new JSDOM('<main></main>', { pretendToBeVisual: true, url: 'http://127.0.0.1/' });
  const { window } = dom;
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const globals = ['window', 'document', 'HTMLElement', 'Node', 'getComputedStyle', 'CustomEvent', 'requestAnimationFrame'];
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  globals.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: window[key] }));
  const { mountAgentTeams } = await import('../public/agent-teams.js');
  const host = document.querySelector('main');
  const get = key => host.querySelector('[data-team="' + key + '"]');
  let current;
  function mount(f) {
    current = mountAgentTeams(host, { read: f.read, material: f.material,
      act: f.service ? command => f.service.act(scope, command) : f.act });
    return current;
  }
  function fill(key, value) {
    const input = get(key);
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  t.after(() => {
    current?.dispose();
    window.close();
    globals.forEach((key, i) => {
      if (previous[i]) Object.defineProperty(globalThis, key, previous[i]);
      else delete globalThis[key];
    });
  });
  return { host, get, fill, mount };
}

test('task detail creates a versioned preset and blocks unqualified execution with a reason', async t => {
  const ui = await page(t);
  const f = await fixture({ delegateReadOnly: null });
  await ui.mount(f).ready;
  assert.match(ui.host.textContent, /未接入受控只读/);
  assert.match(ui.host.textContent, /还没有独立意见/);
  ui.fill('name', '新团队');
  const inputs = ui.host.querySelectorAll('[data-team=name]');
  inputs[1].value = '复核';
  inputs[1].dispatchEvent(new window.Event('input'));
  ui.fill('duty', '检查');
  ui.fill('profile', 'offline');
  ui.fill('model', 'same-model');
  ui.get('save-preset').click();
  await tick();
  assert.equal((await f.read()).presets[0].name, '新团队');
  assert.equal(ui.get('start').disabled, true);
  assert.equal(ui.host.querySelectorAll('select').length, 0);
});

test('12 items expand only gaps, keep raw text inert, show evidence source, record a conclusion without challenge', async t => {
  const ui = await page(t);
  const f = await fixture({ delegateReadOnly: (owner, r) => r.role.name === 'Review 4' ? { status: 'absent' }
    : reply(r, { claim: r.role.name + '<img src=x>' }) });
  await f.save(12);
  await f.start();
  await ui.mount(f).ready;
  assert.equal(ui.host.querySelector('img'), null);
  assert.equal(ui.get('opinions').parentElement.open, false);
  assert.match(ui.get('opinions').textContent, /11$/);
  assert.equal(ui.get('member-3').parentElement.open, true);
  assert.equal(ui.get('member-0').parentElement.open, false);
  assert.match(ui.host.textContent, /缺口 1/);
  assert.match(ui.host.textContent, /evidence-2/);
  assert.equal(ui.get('challenge'), null);
  ui.get('record').click();
  ui.fill('summary', '研究结论');
  ui.fill('dissent', '尚有分歧');
  ui.fill('revisit', '更换快照后');
  ui.get('save-record').click();
  await tick();
  assert.equal((await f.read()).records.length, 1);
  assert.match(ui.host.textContent, /已收录/);
  assert.match(ui.host.textContent, /离线模拟/);
});

test('explicit challenge cannot be fired twice and never replaces first opinions', async t => {
  const ui = await page(t);
  const f = await fixture();
  await f.save();
  await ui.mount(f).ready;
  ui.fill('issue', '有未跟踪文件吗？');
  ui.get('start').click();
  await tick();
  assert.equal(f.calls.length, 3);
  const challenge = ui.get('challenge');
  challenge.click();
  challenge.click();
  await tick();
  assert.equal(f.calls.length, 4);
  assert.equal(ui.get('challenge'), null);
  assert.match(ui.host.textContent, /保留原分歧/);
  assert.match(ui.get('opinions').textContent, /3/);
});

test('A → B → A, late reads and detached controls, failed refresh is not confirmed zero', async t => {
  const ui = await page(t);
  const f = await fixture();
  await f.save();
  const lateA = Promise.withResolvers();
  const a = ui.mount({ read: () => lateA.promise });
  assert.match(ui.host.textContent, /正在读取/);
  let fail = false;
  let writes = 0;
  const b = ui.mount({ act: async () => { writes++; }, read: async () => {
    if (fail) throw Error('private');
    return { ...await f.read(), presets: [] };
  } });
  await b.ready;
  lateA.resolve(await f.read());
  await a.ready;
  assert.equal(ui.get('start'), null);
  fail = true;
  await b.refresh();
  assert.match(ui.host.querySelector('[role=alert]').textContent, /无法确认/);
  assert(!ui.host.textContent.includes('private'));
  const stale = ui.get('save-preset');
  const current = ui.mount(f);
  await current.ready;
  assert(stale);
  stale.click();
  assert.equal(writes, 0);
  assert.equal(ui.get('start').disabled, false);
  current.dispose();
  current.dispose();
  assert.equal(ui.host.childElementCount, 0);
});

test('read adapter alone does not expose write or follow-up actions', async t => {
  const ui = await page(t);
  const f = await fixture();
  await f.save();
  await f.start();
  await ui.mount({ read: f.read }).ready;
  assert.match(ui.host.textContent, /当前入口只能查看/);
  assert.equal(ui.get('save-preset'), null);
  assert.equal(ui.get('record'), null);
  assert.equal(ui.get('challenge'), null);
  assert.equal(ui.get('start').disabled, true);
});

test('save conflict keeps the active editor and its input', async t => {
  const ui = await page(t);
  const f = await fixture();
  await f.save();
  await ui.mount(f).ready;
  ui.fill('name', '草稿');
  const saved = (await f.read()).presets[0];
  await f.act({ type: 'savePreset', presetId: saved.id, roles: saved.roles, name: '另一版' });
  ui.get('save-preset').click();
  await tick();
  assert.equal(ui.get('name').value, '草稿');
  assert.match(ui.host.querySelector('[role=alert]').textContent, /记录已变化/);
  assert.equal((await f.read()).presets[0].name, '另一版');
  ui.get('refresh').click();
  await tick();
  assert.equal(ui.get('name').value, '草稿');
  assert.equal(ui.get('save-preset').textContent, '另存预设');
  ui.get('save-preset').click();
  await tick();
  assert.deepEqual((await f.read()).presets.map(p => p.name), ['另一版', '草稿']);
});

const localAccess = { allowed: true, canEdit: true, canRecord: true, canManual: true };

test('manual-only preset and review work without IDs, budget controls, delegation or unverified credentials', async t => {
  const ui = await page(t);
  const f = await fixture({ authorize: () => localAccess, delegateReadOnly: null });
  await ui.mount(f).ready;
  ui.fill('name', '本地检查');
  const role = ui.host.querySelectorAll('[data-team=name]')[1];
  role.value = '审阅者';
  role.dispatchEvent(new window.Event('input'));
  ui.fill('duty', '核查出处');
  ui.get('save-preset').click();
  await tick();
  assert.equal(ui.get('maxTokens'), null);
  assert.equal(ui.get('start'), null);
  ui.fill('issue', '证据充足吗？');
  ui.fill('excerpt', '摘录 <img src=x>');
  ui.get('start-manual').click();
  await tick();
  assert.match(ui.host.textContent, /用户自填/);
  assert.equal(ui.host.querySelector('img'), null);
  ui.fill('claim', '尚未核验');
  ui.get('submit-manual').click();
  await tick();
  assert.match(ui.host.querySelector('[role=alert]').textContent, /必填项/);
  assert.equal(ui.get('claim').value, '尚未核验');
  ui.fill('evidenceRef', '表 4 <img src=x>');
  ui.get('submit-manual').click();
  await tick();
  assert.equal(ui.get('submit-manual'), null);
  assert.equal(ui.get('challenge'), null);
  assert.equal(ui.get('usage'), null);
  assert.doesNotMatch(ui.host.textContent, /只读委派 ·|离线模拟|tokens|委派 · 尝试/);
  assert.match(ui.host.textContent, /表 4 <img src=x>/);
  assert.equal(ui.host.querySelector('img'), null);
  ui.get('record').click();
  ui.fill('summary', '暂不能确认');
  ui.fill('revisit', '提交完整表格后');
  ui.get('save-record').click();
  await tick();
  const saved = await f.read();
  assert.equal(saved.records[0].mode, 'manual');
  assert.match(ui.get('decision-' + saved.records[0].id).textContent, /用户自填/);
  assert.equal(f.calls.length, 0);
});

test('lost manual receipt and refresh clear the previous role draft, read-only remount cannot continue', async t => {
  const ui = await page(t);
  const f = await fixture({ authorize: () => localAccess, delegateReadOnly: null });
  await f.save(3);
  const owner = ui.mount({ read: f.read, act: async command => {
    const result = await f.service.act(scope, command);
    if (command.type === 'submitManual') throw Error('receipt-lost');
    return result;
  } });
  await owner.ready;
  ui.fill('issue', '核查');
  ui.fill('excerpt', '固定材料');
  ui.get('start-manual').click();
  await tick();
  ui.fill('claim', '未公开的意见');
  ui.fill('evidenceRef', '未公开的来源');
  ui.get('submit-manual').click();
  await tick();
  assert.match(ui.host.querySelector('[role=alert]').textContent, /无法确认/);
  await owner.refresh();
  assert.equal(ui.get('claim').value, '');
  assert.equal(ui.get('evidenceRef').value, '');
  assert.match(ui.host.textContent, /已封存 1\/3/);
  assert.doesNotMatch(ui.host.textContent, /未公开/);
  await ui.mount({ read: f.read }).ready;
  assert.equal(ui.get('start-manual'), null);
  assert.equal(ui.get('submit-manual'), null);
  assert.equal(ui.get('claim'), null);
});

test('branch rebind keeps private answers in the original task and clears them on actual denial', async t => {
  const ui = await page(t);
  const f = await fixture({ authorize: () => localAccess, delegateReadOnly: null });
  const preset = (await f.save(2)).presets[0];
  await f.act({ type: 'startManual', presetId: preset.id, issue: 'Approval', excerpt: 'Line A\nLine B' });
  let read = f.read;
  const owner = ui.mount({ read: () => read(), act: () => assert.fail('no submission') });
  await owner.ready;
  ui.fill('claim', 'Private answer A');
  ui.fill('quote', 'Line B');
  read = () => f.service.read({ ...scope, taskId: 'branch-b' });
  await owner.rebind();
  assert.equal(owner.hasDraft(), true);
  assert.equal(ui.get('claim'), null);
  assert.doesNotMatch(ui.host.textContent, /Private answer A|Line B|Approval/);
  ui.fill('name', 'edited preset');
  read = () => { throw Object.assign(Error(), { code: 'stale_parent' }); };
  await owner.rebind();
  assert.equal(ui.get('name'), null);
  assert.equal(owner.hasDraft(), true);
  read = f.read;
  await owner.refresh();
  assert.equal(ui.get('name').value, 'edited preset');
  assert.equal(ui.get('claim').value, 'Private answer A');
  assert.equal(ui.get('quote').value, 'Line B');
  read = () => { throw Object.assign(Error(), { code: 'permission_denied' }); };
  await owner.refresh();
  assert.equal(owner.hasDraft(), false);
  read = f.read;
  await owner.refresh();
  assert.equal(ui.get('claim').value, '');
  assert.equal(ui.get('name').value, preset.name);
});

test('manual write failure hides the answer until refresh, restores it only to the same pending role and task', async t => {
  const ui = await page(t);
  const f = await fixture({ authorize: () => localAccess, delegateReadOnly: null });
  const preset = (await f.save(2)).presets[0];
  await f.act({ type: 'startManual', presetId: preset.id, issue: 'Approval', excerpt: 'Line A\nLine B' });
  let read = f.read;
  const owner = ui.mount({ read: () => read(), act: async command => {
    assert.equal(command.scopeKey, (await f.read()).scopeKey);
    throw Object.assign(Error(), { code: 'storage' });
  } });
  await owner.ready;
  ui.fill('claim', 'Private answer');
  ui.fill('quote', 'Line B');
  ui.fill('evidenceRef', 'Private source');
  ui.get('submit-manual').click();
  await tick();
  assert.equal(ui.get('claim'), null);
  assert.match(ui.host.textContent, /封存结果待核对/);
  await owner.refresh();
  assert.equal(ui.get('claim').value, 'Private answer');
  assert.equal(ui.get('quote').value, 'Line B');
  read = () => f.service.read({ ...scope, taskId: 'another' });
  await owner.refresh();
  assert.equal(ui.get('claim'), null);
  assert.doesNotMatch(ui.host.textContent, /Line B|Approval/);
  await owner.refresh();
  assert.equal(ui.get('issue').value, '');
});

test('manual challenge and decision have separate drafts, quote mismatch is recoverable and disable retains evidence', async t => {
  const ui = await page(t);
  const f = await fixture({ authorize: () => localAccess, delegateReadOnly: null, manualChallengeEnabled: true });
  const preset = (await f.save(2)).presets[0];
  const start = { type: 'startManual', presetId: preset.id, issue: 'Approval', excerpt: 'Line A\nLine B' };
  const run = (await f.act(start)).runs[0];
  for (const [index, verdict] of ['supports', 'disputes'].entries()) {
    await f.act({ type: 'submitManual', runId: run.id, index, verdict, claim: 'Opinion ' + index, evidenceRef: 'L' + index });
  }
  const owner = ui.mount(f);
  await owner.ready;
  ui.get('manual-challenge').click();
  ui.get('record').click();
  ui.fill('summary', 'Not ready');
  ui.fill('revisit', 'When complete');
  ui.fill('dissent', 'Review B');
  ui.fill('claim', 'Counterexample');
  ui.fill('evidenceRef', 'B');
  ui.fill('quote', 'Wrong line');
  ui.get('submit-challenge').click();
  await tick();
  assert.match(ui.host.textContent, /引文与材料不符/);
  assert.equal(ui.get('summary').value, 'Not ready');
  ui.fill('quote', 'Line B');
  ui.get('submit-challenge').click();
  await tick();
  assert.equal(ui.get('submit-challenge'), null);
  assert.equal(ui.get('dissent').value, 'Review B');
  ui.get('save-record').click();
  await tick();
  const saved = (await f.read()).records[0];
  assert.equal(saved.summary, 'Not ready');
  await f.act(start);
  await owner.refresh();
  ui.get('source-' + saved.id).click();
  assert.equal(ui.get('run-' + run.id).parentElement.open, true);
  await ui.mount({ read: f.read }).ready;
  assert.equal(ui.get('submit-manual'), null);
  assert.equal(ui.get('submit-challenge'), null);
  assert.equal(ui.get('save-record'), null);
  assert.match(ui.host.textContent, /Not ready/);
  assert.equal(f.calls.length, 0);
});

test('sealed automatic citations display literal locations and preserve the older reference fallback', async t => {
  const ui = await page(t);
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const sealed = await f.act(f.command);
  const [file, legacy, commit] = sealed.runs[0].members;
  file.evidenceLocation.path = 'specs/<b>.md';
  delete legacy.evidenceLocation;
  const version = 'a'.repeat(40);
  commit.evidenceLocation = { kind: 'commit', version, line: 1 };
  await ui.mount({ read: async () => sealed }).ready;
  const detail = i => ui.get('member-' + i).parentElement;
  assert.equal(detail(0).querySelector('code').textContent, 'specs/<b>.md:1 · M1:L1');
  assert.equal(detail(0).querySelector('b, a'), null);
  assert.equal(detail(1).querySelector('code').textContent, 'M1:L2');
  assert.match(detail(1).textContent, /旧记录未保存文件定位/);
  assert.match(detail(2).textContent, /提交说明 · 第 1 行/);
  assert.equal(detail(2).querySelector('.at-hint > code').textContent, version);
});

test('review previews the saved roles and complete attachment, invalidates consent and sends no text from the renderer', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  const calls = [];
  let attached, submitted;
  const owner = ui.mount({ read: f.read, material: () => attached, act: command => {
    calls.push(command);
    return submitted = f.act({ ...command, material: f.command.material });
  } });
  await owner.ready;
  assert.equal(ui.get('profile'), null);
  assert(ui.host.querySelector('[data-field=team-reviewer-0]'));
  assert.equal(ui.get('send-review'), null);
  ui.get('automatic').click();
  ui.fill('review-issue', '确认内容');
  assert(owner.hasDraft());
  ui.get('preview-review').click();
  assert.equal(ui.get('send-review'), null);
  attached = { ...f.snapshot, truncated: true };
  ui.get('preview-review').click();
  assert.equal(ui.get('send-review'), null);
  attached = f.snapshot;
  ui.get('preview-review').click();
  assert(ui.get('send-review').disabled);
  assert.match(ui.host.textContent, /Pi \/ example\/review/);
  assert.match(ui.host.textContent, /Codex \/ test-model/);
  assert.match(ui.host.textContent, /selected-only/);
  ui.get('approve-review').click();
  ui.fill('review-issue', '修改主张');
  assert.equal(ui.get('send-review'), null);
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  attached = null;
  ui.get('send-review').click();
  assert.equal(calls.length, 0);
  assert.equal(ui.get('send-review'), null);
  attached = f.snapshot;
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  const send = ui.get('send-review');
  send.click();
  send.click();
  await submitted;
  await tick();
  assert.equal(calls.length, 1);
  const [command] = calls;
  assert.equal(command.type, 'startReview');
  assert.equal(command.issue, '修改主张');
  assert.equal(command.materialDigest, f.snapshot.digest);
  assert.equal(command.confirm, true);
  assert.doesNotMatch(JSON.stringify(command), /selected-only|checks.txt|test-model/);
  assert.match(ui.host.textContent, /已返回 3\/3/);
  assert.match(ui.host.textContent, /Token 用量未知/);
  assert.doesNotMatch(ui.host.textContent, /undefined|selected-only/);
  assert.equal(ui.get('challenge'), null);
  assert.equal(ui.get('extra'), null);
  assert(!owner.hasDraft());
});

test('no qualifying model or lost authority leaves manual available, stale confirmation cannot fire', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  const owner = ui.mount({ read: f.read, material: () => f.snapshot, act: () => assert.fail('unexpected dispatch') });
  await owner.ready;
  ui.fill('review-issue', 'question');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  const button = ui.get('send-review');
  f.review.profiles = () => [];
  await owner.refresh();
  button.click();
  assert.equal(ui.get('automatic'), null);
  assert(ui.get('start-manual'));
  assert.match(ui.host.textContent, /暂无已获授权/);
});

test('unsaved recipient instructions prevent sending an earlier confirmed preview', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  await ui.mount({ read: f.read, material: () => f.snapshot, act: () => assert.fail('stale draft sent') }).ready;
  ui.fill('review-issue', 'question');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.fill('duty', 'New duty');
  ui.get('send-review').click();
  assert.equal(ui.get('send-review'), null);
  assert.match(ui.host.textContent, /未保存的改动/);
  ui.get('preview-review').click();
  assert.equal(ui.get('approve-review'), null);
});

test('Pi and Codex starter uses verified models, never overwrites edits or submits', async t => {
  const ui = await page(t);
  const profiles = [{ id: 'pi', model: 'magpie/grok/grok-4.7' }, { id: 'codex', model: 'another' },
    { id: 'codex', model: 'grok/grok-4.7' }];
  let calls = 0;
  const view = { revision: 0, canEdit: true, canManual: true, presets: [], runs: [], records: [], review: { profiles } };
  const panel = ui.mount({ read: () => view, act: () => { calls++; } });
  await panel.ready;
  ui.fill('name', 'custom');
  assert.equal(ui.get('pair').disabled, true);
  ui.fill('name', '');
  ui.get('pair').click();
  assert.deepEqual([...ui.host.querySelectorAll('[data-team=name]')].map(n => n.value), ['Pi + Codex', 'Pi', 'Codex']);
  assert.equal(panel.hasDraft(), true);
  assert.equal(calls, 0);
});

test('automatic dispatch can be cancelled before sending and attachment changes retire prior approval', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  let attached = f.snapshot;
  const owner = ui.mount({ read: f.read, material: () => attached, act: () => assert.fail('unexpected command') });
  await owner.ready;
  ui.get('automatic').click();
  ui.fill('review-issue', 'check again');
  ui.get('preview-review').click();
  assert.match(ui.host.textContent, /无工具.*不可写入/);
  ui.get('approve-review').click();
  const first = ui.get('send-review');
  ui.get('cancel-review').click();
  assert.equal(ui.get('approve-review'), null);
  assert.equal(ui.get('review-issue').value, 'check again');
  assert.equal(document.activeElement, ui.get('preview-review'));
  first.click();
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  const second = ui.get('send-review');
  attached = null;
  owner.materialChanged();
  attached = f.snapshot;
  owner.materialChanged();
  second.click();
  assert.equal(ui.get('send-review'), null);
  assert.equal(ui.get('review-issue').value, 'check again');
  assert.equal(f.tasks.length, 0);
});

test('a lost team receipt requires a read, resolves only the matching sealed command and does not run again', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  const reached = Promise.withResolvers(), wait = Promise.withResolvers();
  let response = f.view, writes = 0;
  const owner = ui.mount({ read: () => response, material: () => f.snapshot, act: async command => {
    writes++;
    const result = await f.act({ ...command, material: f.command.material });
    reached.resolve(result);
    await wait.promise;
    throw Error('private transport error');
  } });
  await owner.ready;
  ui.fill('review-issue', 'check approval');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.get('send-review').click();
  const saved = await reached.promise;
  assert.match(ui.host.textContent, /关闭.*不会.*停止/);
  wait.resolve();
  await tick();
  assert.match(ui.host.textContent, /回执.*核对/);
  assert.doesNotMatch(ui.host.textContent, /private transport error/);
  assert.equal(ui.get('preview-review'), null);
  await owner.refresh();
  assert.equal(ui.get('preview-review'), null);
  response = structuredClone(saved);
  response.runs[0].commandId = crypto.randomUUID();
  await owner.refresh();
  assert.equal(owner.hasDraft(), true);
  assert.equal(ui.get('preview-review'), null);
  response = saved;
  await owner.refresh();
  assert.match(ui.host.textContent, /已返回 3\/3/);
  assert.equal(ui.get('review-issue').value, '');
  assert.equal(owner.hasDraft(), false);
  assert.equal(f.tasks.length, 3);
  assert.equal(writes, 1);
});

test('sealed partial review prepares only unsent roles and requires a saved roster and a fresh confirmation', async t => {
  const { reviewFixture, receipt, roster } = require('./fixtures/agent-teams.cjs');
  const targets = [];
  const f = await reviewFixture({ dispatch(task) {
    targets.push(task.target);
    if (task.target === 'codex' && targets.length <= 3) throw Object.assign(Error(), { code: 'workspace_in_use' });
    return receipt(task);
  } });
  const { runs: [first] } = await f.act(f.command);
  assert.deepEqual(first.members.map(m => m.status), ['returned', 'not_sent', 'returned']);
  const ui = await page(t);
  const writes = [];
  let submitted;
  const owner = ui.mount({ read: f.read, material: () => f.snapshot, act: command => {
    writes.push(command);
    return submitted = f.act(command.type === 'startReview' ? { ...command, material: f.command.material } : command);
  } });
  await owner.ready;
  assert.equal(ui.host.querySelector('[data-run-id]').dataset.taskState, 'partial');
  assert.match(ui.host.textContent, /已返回 2\/3.*缺口 1/);
  assert.ok(ui.get('record'));
  ui.get('retry-unsent').click();
  assert.equal(writes.length, 0);
  assert.equal(ui.get('send-review'), null);
  assert.deepEqual([...ui.host.querySelectorAll('[data-team=name]')].slice(1).map(n => n.value), [roster[1].name]);
  ui.get('save-preset').click();
  await submitted;
  await tick();
  assert.equal(ui.get('review-issue').value, first.issue);
  assert.equal(ui.get('approve-review'), null);
  ui.get('preview-review').click();
  assert.equal(ui.get('send-review').disabled, true);
  ui.get('approve-review').click();
  ui.get('send-review').click();
  await submitted;
  await tick();
  assert.deepEqual(writes.map(c => c.type), ['savePreset', 'startReview']);
  assert.notEqual(writes[1].commandId, f.command.commandId);
  assert.notEqual(writes[1].presetId, first.preset.id);
  assert.deepEqual(targets, ['pi', 'codex', 'pi', 'codex']);
  const { runs } = await f.read();
  assert.deepEqual(runs[0], first);
  assert.deepEqual(runs[1].preset.roles, [roster[1]]);
  assert.equal(runs[1].usage.returned, 1);
  assert.equal(runs[1].usage.tokens, null);
  assert.ok(ui.get('run-' + first.id));
});

test('unconfirmed cleanup blocks queued-role retry and an unsealed review never shows a partial answer', async t => {
  const { reviewFixture, roster, receipt } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture({ dispatch(task) {
    if (task.target === 'codex') throw Object.assign(Error(), { code: 'cleanup_pending' });
    return receipt(task);
  } });
  const preset = (await f.act({ type: 'savePreset', name: '串行审阅',
    roles: [roster[0], roster[1], { ...roster[1], name: '第二位 Codex' }] })).presets.at(-1);
  const sealed = await f.act({ ...f.command, revision: (await f.read()).revision, presetId: preset.id });
  const ui = await page(t);
  await ui.mount({ read: f.read, material: () => f.snapshot, act: () => assert.fail('unexpected dispatch') }).ready;
  assert.match(ui.host.textContent, /清理未确认/);
  assert.match(ui.host.textContent, /未派发/);
  assert.match(ui.host.textContent, /已返回 1\/3/);
  assert.ok(ui.get('record'));
  assert.equal(ui.get('retry-unsent'), null);
  // The reservation has no first answers, usage or sources before seal.
  const run = sealed.runs[0];
  run.sealed = false;
  run.usage = null;
  run.members = run.members.map(({ commandId }) => ({ commandId, status: 'unknown' }));
  await ui.mount({ read: () => sealed, act: () => assert.fail('unexpected dispatch') }).ready;
  assert.equal(ui.host.querySelector('[data-run-id]').dataset.taskState, 'unsealed');
  assert.equal(ui.get('retry-unsent'), null);
  assert.equal(ui.get('record'), null);
  assert.doesNotMatch(ui.host.textContent, /A 已通过|已返回 0|缺口 3/);
});

test('only an eligible roster and the same material can seed an unsent retry, with no draft replacement', async t => {
  const { reviewFixture, receipt } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture({ dispatch(task) {
    if (task.target === 'codex') throw Object.assign(Error(), { code: 'workspace_in_use' });
    return receipt(task);
  } });
  const result = await f.act(f.command);
  const ui = await page(t);
  let view = result;
  let snapshot = null;
  const owner = ui.mount({ read: () => view, material: () => snapshot, act: () => assert.fail('unexpected write') });
  await owner.ready;
  for (const disabled of [{ canEdit: false }, { review: { ...result.review, profiles: result.review.profiles.slice(0, 1) } }]) {
    view = { ...result, ...disabled };
    await owner.refresh();
    assert.equal(ui.get('retry-unsent'), null);
    assert.match(ui.host.textContent, /A 已通过/);
  }
  view = result;
  await owner.refresh();
  ui.get('retry-unsent').click();
  assert.match(ui.host.textContent, /附加原轮次/);
  assert.equal(ui.get('name').value, result.presets[0].name);
  snapshot = f.snapshot;
  ui.fill('review-issue', 'a separate draft');
  ui.get('retry-unsent').click();
  assert.equal(ui.get('review-issue').value, 'a separate draft');
  assert.match(ui.host.textContent, /未保存/);
});

test('an exact lost receipt is recovered by read alone and cannot cross a task rebind', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  const started = Promise.withResolvers(), hold = Promise.withResolvers();
  let scopeNow = scope, reads = 0;
  const owner = ui.mount({ read() { reads++; return f.service.read(scopeNow); }, material: () => f.snapshot,
    async act(command) {
      const view = await f.act({ ...command, material: f.command.material });
      started.resolve(view);
      await hold.promise;
      throw Error('lost');
    } });
  await owner.ready;
  ui.fill('review-issue', 'private topic A');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.get('send-review').click();
  await started.promise;
  scopeNow = { ...scope, taskId: 'branch-B' };
  await owner.rebind();
  assert.equal(ui.get('review-issue').value, '');
  ui.fill('review-issue', 'private topic B');
  hold.resolve();
  await tick();
  assert.equal(reads, 2);
  assert.equal(ui.get('review-issue').value, 'private topic B');
  assert.doesNotMatch(ui.host.textContent, /private topic A|A 已通过/);
  scopeNow = scope;
  await owner.rebind();
  assert.equal(ui.get('review-issue').value, '');
  assert.match(ui.host.textContent, /已返回 3\/3/);
  assert.equal(f.tasks.length, 3);
  scopeNow = { ...scope, taskId: 'branch-B' };
  await owner.rebind();
  assert.equal(ui.get('review-issue').value, 'private topic B');
});

test('an explicit preflight refusal releases pending confirmation and requires a new review', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  let calls = 0;
  const owner = ui.mount({ read: () => f.view, material: () => f.snapshot, act: async () => {
    calls++;
    throw Object.assign(Error(), { code: 'unavailable', accepted: false });
  } });
  await owner.ready;
  ui.fill('review-issue', 'preflight');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.get('send-review').click();
  await tick();
  assert.match(ui.host.textContent, /模型不可用/);
  assert.equal(ui.get('review-issue').value, 'preflight');
  assert.ok(ui.get('preview-review'));
  assert.equal(ui.get('send-review'), null);
  assert.equal(calls, 1);
});

test('in-flight team stop, cleanup retry and member results stay separate', async t => {
  const { reviewFixture, receipt } = require('./fixtures/agent-teams.cjs');
  const ready = Promise.withResolvers(), ui = await page(t);
  let started = 0, releases = 0;
  const f = await reviewFixture({ async dispatch(task, { signal, onCleanup }) {
    if (task.target === 'pi') return receipt(task);
    started++;
    await new Promise(resolve => {
      signal.addEventListener('abort', resolve, { once: true });
      ready.resolve();
    });
    onCleanup(async () => { releases++; });
    throw Object.assign(Error(), { code: 'cleanup_pending' });
  } });
  const owner = ui.mount({ read: f.read, material: () => f.snapshot,
    act: command => f.act(command.type === 'startReview' ? { ...command, material: f.command.material } : command) });
  await owner.ready;
  ui.fill('review-issue', 'stop review');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.get('send-review').click();
  await ready.promise;
  assert.equal(ui.get('stop-review').closest('[inert]'), null);
  ui.get('stop-review').click();
  await tick();
  assert.equal(ui.get('stop-review'), null);
  assert.match(ui.host.textContent, /已返回 2\/3/);
  ui.get('retry-cleanup').click();
  await tick();
  assert.equal(ui.get('retry-cleanup'), null);
  assert.equal(started, 1);
  assert.equal(releases, 1);
});

for (const code of ['conflict', 'capacity']) test('post-dispatch ' + code + ' keeps the command pending until its seal', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  let calls = 0, reads = 0;
  const owner = ui.mount({ read() { reads++; return f.view; }, material: () => f.snapshot, act: async () => {
    calls++;
    throw Object.assign(Error(), { code });
  } });
  await owner.ready;
  ui.fill('review-issue', 'seal failure');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.get('send-review').click();
  await tick();
  assert.equal(reads, 2);
  await owner.refresh();
  assert.equal(ui.get('preview-review'), null);
  assert.match(ui.host.textContent, /审阅回执待核对/);
  assert.equal(calls, 1);
});

test('two independent cleanup receipts remain usable without history or access to the prior answers', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture(), ui = await page(t);
  const view = await f.act(f.command);
  const [run] = view.runs;
  const cleanup = run.members.slice(0, 2).map(m => m.commandId);
  run.cleanup = [...cleanup];
  let reads = 0;
  const actions = [];
  const owner = ui.mount({ read() {
    if (reads++) throw Object.assign(Error(), { code: 'stale_parent' });
    return view;
  }, act(command) {
    actions.push(command);
    return { scopeKey: view.scopeKey, commandId: run.commandId, cleaned: command.memberId };
  } });
  await owner.ready;
  assert.equal(ui.host.querySelectorAll('[data-team=retry-cleanup]').length, 2);
  ui.get('retry-cleanup').click();
  await tick();
  assert.doesNotMatch(ui.host.textContent, /A 已通过|B 尚未通过|所有检查/);
  assert.equal(reads, 1);
  await owner.refresh();
  assert.equal(ui.host.querySelectorAll('[data-team=retry-cleanup]').length, 1);
  ui.get('retry-cleanup').click();
  await tick();
  assert.equal(ui.get('retry-cleanup'), null);
  assert.deepEqual(actions.map(c => c.memberId), cleanup);
  assert.ok(actions.every(c => c.type === 'cleanupReview' && c.scopeKey === view.scopeKey && c.commandId === run.commandId));
});

for (const code of ['git_unavailable', 'stale_parent']) test('proven preflight ' + code + ' allows fresh confirmation after recovery', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture(), ui = await page(t);
  let writes = 0;
  const owner = ui.mount({ read: f.read, material: () => f.snapshot, act() {
    writes++;
    throw Object.assign(Error(), { code, accepted: false });
  } });
  await owner.ready;
  ui.fill('review-issue', 'temporary refusal');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.get('send-review').click();
  await tick();
  await owner.refresh();
  assert.equal(ui.get('review-issue').value, 'temporary refusal');
  assert.ok(ui.get('preview-review'));
  assert.equal(ui.get('send-review'), null);
  assert.equal(writes, 1);
});

test('workflow editor persists numbered dependencies, sealed acceptance requires predecessors and explicit adoption', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture();
  const ui = await page(t);
  const owner = ui.mount({ read: f.read, act: f.act, material: () => f.snapshot });
  await owner.ready;
  ui.get('enable-workflow').click();
  ui.fill('maxConcurrency', '2');
  ui.fill('maxAttempts', '2');
  for (const [index, node] of [...ui.host.querySelectorAll('[data-team=acceptance]')].entries()) {
    node.value = '核对引文 ' + index;
    node.dispatchEvent(new window.Event('input'));
  }
  const dep = ui.host.querySelectorAll('[data-team=dependsOn]')[2];
  dep.value = 'task-1, task-2';
  dep.dispatchEvent(new window.Event('input'));
  ui.get('save-preset').click();
  await tick();
  const view = await f.read();
  const [preset] = view.presets;
  assert.equal(preset.version, 2);
  assert.equal(preset.workflow.maxConcurrency, 2);
  assert.deepEqual(preset.workflow.tasks[2].dependsOn, ['task-1', 'task-2']);
  await f.act({ ...f.command, revision: view.revision, presetVersion: 2 });
  await owner.refresh();
  const actions = () => [...ui.host.querySelectorAll('[data-team=decideTask]')];
  assert.equal(actions().length, 6);
  assert.equal(actions()[4].disabled, true);
  actions()[0].click();
  await tick();
  assert.equal((await f.read()).runs[0].coordination.tasks[0].acceptance, 'accepted');
  actions()[0].click();
  await tick();
  assert.equal((await f.read()).runs[0].coordination.tasks[0].adopted, true);
  assert.equal(ui.get('save-record'), null);
  assert.equal(f.tasks.length, 3);
});

test('long-term selection is host gated and branch scoped, survives restart and cannot silently follow a renamed or deleted preset', async t => {
  const { reviewFixture, roster } = require('./fixtures/agent-teams.cjs');
  let enabled = false;
  const f = await reviewFixture({}, { authorize: () => ({ allowed: true, canEdit: true, canBindTeams: enabled }) });
  const workflow = { leader: 'lead', maxConcurrency: 1, maxAttempts: 1, tasks: [
    { key: 'lead', dependsOn: [], directories: [], acceptance: 'check references' },
  ] };
  const save = { type: 'savePreset', presetId: f.view.presets[0].id, roles: roster.slice(0, 1), name: 'Review', workflow };
  const initial = await f.act(save);
  const bind = { type: 'bindTeam', scopeKey: initial.scopeKey, presetId: save.presetId, presetVersion: 2 };
  assert.equal(initial.teamSelection, undefined);
  await assert.rejects(f.act(bind), { code: 'denied' });
  enabled = true;
  await assert.rejects(f.act({ ...bind, scopeKey: 'other' }), { code: 'stale_parent' });
  await assert.rejects(f.act({ ...bind, nested: true }), { code: 'invalid' });
  const ui = await page(t);
  const owner = ui.mount({ read: f.read, act: f.act, material: () => f.snapshot });
  await owner.ready;
  ui.get('bindTeam').click();
  await tick();
  const reopened = await fixture(f.config);
  const frozen = (await reopened.read()).teamSelection.bound;
  assert.equal(frozen.available, true);
  assert.equal(frozen.preset.name, 'Review');
  const sibling = await reopened.service.read({ ...scope, taskId: 'other-branch' });
  assert.equal(sibling.teamSelection.bound, null);
  await reopened.act({ ...save, name: 'Updated' });
  const changed = (await reopened.read()).teamSelection.bound;
  assert.equal(changed.preset.version, 2);
  assert.equal(changed.available, false);
  await owner.refresh();
  ui.get('removePreset').click();
  await tick();
  const removed = await reopened.read();
  assert.equal(removed.presets.length, 0);
  assert.deepEqual(removed.teamSelection.bound, changed);
  enabled = false;
  await owner.refresh();
  ui.get('unbindTeam').click();
  await tick();
  assert.equal((await reopened.read()).teamSelection, undefined);
  assert.equal(f.tasks.length, 0);
});

test('removing a role does not redirect an existing dependency to its replacement', async t => {
  const { reviewFixture } = require('./fixtures/agent-teams.cjs');
  const f = await reviewFixture(), ui = await page(t);
  await ui.mount({ read: f.read, act: f.act, material: () => f.snapshot }).ready;
  ui.get('enable-workflow').click();
  const dependent = ui.host.querySelectorAll('[data-team=dependsOn]')[1];
  dependent.value = 'task-1';
  dependent.dispatchEvent(new window.Event('input'));
  ui.get('remove').click();
  ui.get('add').click();
  assert.equal(ui.get('dependsOn').value, 'task-1');
  assert.match(ui.get('task-2').textContent, /^task-4 /);
  assert.equal(f.tasks.length, 0);
});

test('a lost first receipt can be matched after rework in a separate window without repeating the submission', async t => {
  const { reviewFixture, receipt, roster } = require('./fixtures/agent-teams.cjs');
  let attempts = 0;
  const f = await reviewFixture({ dispatch(task) {
    return receipt(task, ++attempts === 1 ? { text: '{}' } : {});
  } });
  const workflow = { leader: 'lead', maxConcurrency: 1, maxAttempts: 2, tasks: [
    { key: 'lead', dependsOn: [], directories: [], acceptance: '核对引文' },
  ] };
  const initial = await f.act({ type: 'savePreset', name: '复核', presetId: f.view.presets[0].id, roles: roster.slice(0, 1), workflow });
  const ui = await page(t), started = Promise.withResolvers();
  let response = initial, submissions = 0;
  const owner = ui.mount({ read: () => response, material: () => f.snapshot, act: async command => {
    submissions++;
    started.resolve({ command, first: await f.act({ ...command, material: f.command.material }) });
    throw Error('lost');
  } });
  await owner.ready;
  ui.fill('review-issue', '检查出处');
  ui.get('preview-review').click();
  ui.get('approve-review').click();
  ui.get('send-review').click();
  const { first, command } = await started.promise;
  await tick();
  assert.equal(ui.get('preview-review'), null);
  const [run] = first.runs;
  response = await f.act({ ...command, revision: first.revision, commandId: crypto.randomUUID(), material: f.command.material,
    continuation: { runId: run.id, generation: run.coordination.generation, operation: 'rework' } });
  assert.notEqual(response.runs[0].commandId, command.commandId);
  await owner.refresh();
  assert.equal(ui.get('review-issue').value, '');
  assert.equal(owner.hasDraft(), false);
  assert.equal(attempts, 2);
  assert.equal(submissions, 1);
});
