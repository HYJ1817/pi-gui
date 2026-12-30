'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const html = fs.readFileSync(path.resolve(__dirname, '../public/index.html'), 'utf8');
const code = bundle(path.resolve(__dirname, '../public/project-tasks.js')).code;
function setup(t) {
  const { window: w } = new JSDOM(html, {
    url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => w.close());
  const requests = [];
  w.fetch = (url, options = {}) => new Promise(resolve => {
    requests.push({ url, options, finish: body => resolve({ ok: true, json: async () => body }) });
  });
  w.eval(code);
  const d = w.document;
  const view = (name, epoch) => {
    w.S.hasProject = true;
    w.S.cwd = 'C:/fixture/' + name;
    w.S.workspaceGeneration++;
    w.S.legacyOwner = { workspaceEpoch: epoch };
    const scope = w.captureTaskScope();
    let target;
    const instance = w.openProjectTasks({ scope, navigate: row => { target = row; }, resume: () => w.showChat() });
    return { scope, instance, target: () => target };
  };
  return { w, d, requests, view, $: selector => d.querySelector(selector) };
}

function page(scope, title, extra = {}) {
  return { ok: true, scope: scope.workspace, scopeRevision: 'first', partial: false, hasMore: false,
    items: [{ projectRoot: scope.workspace.cwd, id: 'plan', title, tasks: [{ id: 'entry', title,
      status: 'success', attempt: 2, attempts: [1, 2].map(attempt => ({ attempt,
        outcomeStatus: 'success', review: { status: 'pending' } })) }] }], ...extra };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

for (const order of [[0, 1, 2], [2, 1, 0]]) {
  test('A→B→A ignores late pages in order ' + order, async t => {
    const { w, requests, view, $ } = setup(t);
    const entries = [view('A', '1'), view('B', '2'), view('A', '3')];
    assert.equal(requests.length, 3);
    for (const i of order) {
      const { options, url, finish } = requests[i];
      assert.equal(url, '/api/plans/project-tasks/list');
      assert.equal(options.signal.aborted, i !== 2);
      assert.equal(options.headers['X-Pi-Gui-Planner-Conversation'], undefined);
      assert.equal(JSON.parse(decodeURIComponent(options.headers['X-Pi-Gui-Task-Scope'])).workspaceEpoch, String(i + 1));
      finish(page(entries[i].scope, i === 2 ? '当次计划' : '迟到的旧记录'));
      await tick();
      assert.doesNotMatch($('.project-tasks').textContent, /迟到/);
    }
    assert.match($('.project-task-row').textContent, /当次计划/);
    $('.project-task-row').click();
    $('.project-task-open').click();
    assert.equal(entries[2].target().attempt, 2);
    w.showChat();
    assert.equal(requests.length, 3);
    assert.equal($('.project-tasks'), null);
    assert.equal(w.localStorage.length, 0);
  });
}

test('cold sources, opaque cursor, late refresh, stale revision and wrong scope never claim zero or mix rows', async t => {
  const { requests, view, $ } = setup(t);
  const { scope } = view('A', '1');
  const finish = async body => { requests.at(-1).finish(body); await tick(); };
  assert.match($('.pt-note').textContent, /正在读取/);
  await finish(page(scope, '同名', { hasMore: true, nextCursor: 'a+b&2' }));
  assert.match($('.pt-note').textContent, /部分结果/);
  $('.project-tasks-more').click();
  assert.match(requests.at(-1).url, /cursor=a%2Bb%262/);
  await finish(page(scope, '不能混入', { scopeRevision: 'changed' }));
  assert.equal($('.project-task-row'), null);
  assert.match($('.pt-note').textContent, /刷新/);
  for (const invalid of [{ ok: false }, { scope: { ...scope.workspace, workspaceEpoch: '2' } },
    { items: [{ id: 'bad', projectRoot: 'C:/fixture/B', tasks: [] }] }, { partial: undefined }]) {
    $('.project-tasks-refresh').click();
    await finish(page(scope, '不能出现', invalid));
    assert.equal($('.project-task-row'), null);
    assert.doesNotMatch($('.pt-note').textContent, /暂无任务|共 0/);
  }
  $('.project-tasks-refresh').click();
  await finish(page(scope, '恢复后', { workspaceUnverified: true }));
  assert.match($('.pt-note').textContent, /工作树尚未核实/);
  assert.match($('.project-task-row').textContent, /恢复后/);
});

test('same titles, filtering, selection and return are read-only and bounded', async t => {
  const { requests, view, d, $, w } = setup(t);
  const { scope, target } = view('A', '1');
  const data = page(scope, '<b>同名</b>');
  data.items = Array.from({ length: 501 }, (_, i) => ({ ...data.items[0], id: 'plan-' + i }));
  requests[0].finish(data);
  await tick();
  assert.equal(d.querySelectorAll('.project-task-row').length, 60);
  const input = $('.project-tasks-search input');
  input.value = 'plan-500';
  input.dispatchEvent(new w.Event('input'));
  assert.equal(d.querySelectorAll('.project-task-row').length, 2);
  assert.equal($('.pt-title b'), null);
  $('[data-lane="done"]').click();
  const row = $('.project-task-row');
  row.click();
  assert.match($('.project-task-detail').textContent, /plan-500/);
  $('.project-task-open').click();
  assert.equal(target().attempt, 1);
  assert.equal(target().planId, 'plan-500');
  $('.project-task-detail button').click();
  assert.equal(d.activeElement, row);
  assert.equal(input.value, 'plan-500');
  assert.equal(requests.length, 1);
  w.S.workspaceGeneration++;
  d.dispatchEvent(new w.Event('pi-gui:workspace-generation'));
  assert.equal($('.project-task-row'), null);
  assert.ok($('.pt-manage').disabled);
  assert.equal(requests.length, 1);
});
