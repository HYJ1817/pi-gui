/* R1: linked app renderer with offline project/session fixtures. jsdom proves
 * identity and WAAPI ownership; real geometry is verified separately. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const pub = path.resolve(__dirname, '../public');
const appCode = bundle(path.join(pub, 'app.js')).code;
const A = 'C:\\fixture-current';
const B = 'C:\\项目 甲 & [beta] #1';
const C = 'C:\\项目_甲_&_beta___1';
const D = 'C:\\fixture a%20b';
const E = 'C:\\fixture a b 😀';
const project = projectPath => ({ path: projectPath, name: path.win32.basename(projectPath) });

async function until(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('fixture did not reach its expected state');
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

async function world() {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  const d = w.document;
  const animations = [];
  const picks = [];
  let active = A;
  let paths = [A, B, C];
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.EventSource = class { close() {} };
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const index = this.parentElement ? [...this.parentElement.children].indexOf(this) : 0;
    const top = Number.isFinite(this.visualTop) ? this.visualTop : index * 40;
    return { x: 10, y: top, left: 10, top, right: 250, bottom: top + 32, width: 240, height: 32 };
  };
  w.Element.prototype.animate = function (frames, options) {
    const animation = {
      node: this, frames, options, cancelled: false,
      cancel() { this.cancelled = true; },
      finish() { this.onfinish?.(); },
    };
    animations.push(animation);
    return animation;
  };
  const json = data => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async url => {
    const u = new URL(String(url), 'http://localhost');
    if (u.pathname === '/api/status') return json({ ok: true, cwd: active, hasProject: true });
    if (u.pathname === '/api/projects') return json({ ok: true, active, items: paths.map(project) });
    if (u.pathname === '/api/sessions') {
      const owner = u.searchParams.get('project') || active;
      return json({ ok: true, hasProject: true, sessions: [{
        id: 'session-' + owner, title: owner, archived: false, messageCount: 2, updatedAt: 1,
      }] });
    }
    if (u.pathname === '/api/runtime-sessions') return json({ ok: true, backendInstance: 'fixture', items: [] });
    if (u.pathname === '/api/git/status') return json({ ok: true, isRepo: false, files: [] });
    return json({ ok: true });
  };
  w.eval(appCode);
  await until(() => [...d.querySelectorAll('#projects > .project')].length === 3);
  w.S.hasProject = true;
  w.S.bridgeState = 'ready';
  w.S.restoring = false;
  const rows = () => [...d.querySelectorAll('#projects > .project')];
  const rowOf = owner => rows().find(row => row.dataset.projectPath === owner);
  const boxOf = owner => rowOf(owner)?.nextElementSibling;
  const selectOf = owner => rowOf(owner)?.querySelector('.pj-select');
  const click = node => node.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  const refresh = async (nextPaths = paths, nextActive = active, animate = false) => {
    paths = nextPaths;
    active = nextActive;
    await w.loadProjects(w.S.workspaceGeneration, { animate });
    await until(() => rows().length === paths.length);
  };
  function assertReferences() {
    const ids = [...d.querySelectorAll('[id]')].map(node => node.id);
    assert.equal(new Set(ids).size, ids.length, 'all live DOM IDs must be unique');
    for (const row of rows()) {
      const controls = row.querySelector('.pj-select').getAttribute('aria-controls');
      const targets = [...d.querySelectorAll('[id]')].filter(node => node.id === controls);
      assert.equal(targets.length, 1, 'each disclosure has exactly one control target');
      assert.equal(targets[0], row.nextElementSibling, 'the control target belongs to this project');
      assert.equal(targets[0].classList.contains('pj-sessions'), true);
    }
    assert.equal(d.querySelectorAll('#pjSessionsBox').length, 1, 'the current project keeps its full-list semantics');
  }
  w.setProjectSessionActions({
    renderPreviewRows(box, sessions, owner, pick) {
      box.replaceChildren(...sessions.map(session => {
        const button = d.createElement('button');
        button.className = 'fixture-preview-session';
        button.textContent = owner;
        button.onclick = () => pick(session);
        return button;
      }));
    },
    openBackgroundSession(selected, owner) { picks.push({ selected, owner: owner.path }); return true; },
  });
  return { dom, w, d, animations, picks, rows, rowOf, boxOf, selectOf, click, refresh, assertReferences };
}

test('R1 repeated refreshes keep unique preview IDs and exact ARIA ownership', async t => {
  const f = await world();
  t.after(() => f.dom.window.close());
  f.assertReferences();
  const nodes = new Map(f.rows().map(row => [row.dataset.projectPath, row]));
  const ids = new Map([B, C].map(owner => [owner, f.boxOf(owner).id]));
  for (let i = 0; i < 4; i++) {
    await f.refresh();
    f.assertReferences();
    for (const owner of [A, B, C]) assert.equal(f.rowOf(owner), nodes.get(owner));
    for (const owner of [B, C]) assert.equal(f.boxOf(owner).id, ids.get(owner));
  }
});

test('R1 additions, removal and reorder preserve identities and stable preview IDs', async t => {
  const f = await world();
  t.after(() => f.dom.window.close());
  const nodes = new Map(f.rows().map(row => [row.dataset.projectPath, row]));
  const ids = new Map([B, C].map(owner => [owner, f.boxOf(owner).id]));
  await f.refresh([D, C, A, B, E], A, true);
  f.assertReferences();
  for (const owner of [A, B, C]) assert.equal(f.rowOf(owner), nodes.get(owner));
  for (const owner of [B, C]) assert.equal(f.boxOf(owner).id, ids.get(owner));
  await f.refresh([E, B, A, D], A, true);
  f.assertReferences();
  assert.equal(f.rowOf(C), undefined);
  assert.equal(f.rowOf(B), nodes.get(B));
  assert.equal(f.boxOf(B).id, ids.get(B));
  assert.equal(new Set([B, D, E].map(owner => f.boxOf(owner).id)).size, 3);
});

test('R1 project switches retain pjSessionsBox and returning previews regain their stable IDs', async t => {
  const f = await world();
  t.after(() => f.dom.window.close());
  const nodes = new Map(f.rows().map(row => [row.dataset.projectPath, row]));
  const idB = f.boxOf(B).id;
  const idC = f.boxOf(C).id;
  await f.refresh([C, B, A], B);
  f.assertReferences();
  assert.equal(f.boxOf(B).id, 'pjSessionsBox');
  assert.equal(f.boxOf(C).id, idC);
  assert.notEqual(f.boxOf(A).id, idB);
  await f.refresh([B, A, C], A);
  f.assertReferences();
  assert.equal(f.boxOf(B).id, idB);
  assert.equal(f.boxOf(C).id, idC);
  for (const owner of [A, B, C]) assert.equal(f.rowOf(owner), nodes.get(owner));
});

test('R1 several previews expand independently and retain background session ownership after refresh', async t => {
  const f = await world();
  t.after(() => f.dom.window.close());
  for (const owner of [B, C]) f.click(f.selectOf(owner));
  await until(() => [B, C].every(owner => f.boxOf(owner).querySelector('.fixture-preview-session')));
  for (const owner of [A, B, C]) assert.equal(f.boxOf(owner).hidden, false);
  f.assertReferences();
  await f.refresh([C, A, B]);
  await until(() => [B, C].every(owner => f.boxOf(owner).querySelector('.fixture-preview-session')));
  for (const owner of [B, C]) {
    assert.equal(f.boxOf(owner).hidden, false);
    assert.equal(f.selectOf(owner).getAttribute('aria-expanded'), 'true');
    f.click(f.boxOf(owner).querySelector('.fixture-preview-session'));
  }
  assert.deepEqual(f.picks.map(item => item.owner), [B, C]);
  assert.equal(f.picks[0].selected.id, 'session-' + B);
  assert.equal(f.picks[1].selected.id, 'session-' + C);
  f.click(f.selectOf(B));
  assert.equal(f.boxOf(B).hidden, true);
  assert.equal(f.boxOf(C).hidden, false);
  f.assertReferences();
});

test('R1 punctuation and Unicode paths cannot collide after normalization or escaping', async t => {
  const f = await world();
  t.after(() => f.dom.window.close());
  const owners = [A, B, C, D, E, 'C:\\fixture a_20b', 'C:\\fixture a%2520b', 'C:\\fixture a b'];
  await f.refresh(owners);
  f.assertReferences();
  const ids = new Map(owners.filter(owner => owner !== A).map(owner => [owner, f.boxOf(owner).id]));
  assert.equal(new Set(ids.values()).size, owners.length - 1);
  await f.refresh([...owners].reverse());
  f.assertReferences();
  for (const [owner, id] of ids) assert.equal(f.boxOf(owner).id, id);
});

test('R1 reorder keeps the original project nodes as the FLIP animation owners', async t => {
  const f = await world();
  t.after(() => f.dom.window.close());
  const retainedB = f.rowOf(B);
  const retainedC = f.rowOf(C);
  await f.refresh([A, C, B], A, true);
  assert.equal(f.rowOf(B), retainedB);
  assert.equal(f.rowOf(C), retainedC);
  const movement = f.animations.filter(animation => animation.node === retainedB || animation.node === retainedC);
  assert.equal(movement.length, 2);
  for (const animation of movement) {
    assert.equal(animation.cancelled, false);
    assert.equal(animation.options.duration, 320);
    assert.equal(animation.options.easing, 'cubic-bezier(.22,1,.36,1)');
    assert.match(animation.frames[0].transform, /translate\(0px, -?80px\)/);
    animation.finish();
    assert.equal(animation.cancelled, true);
  }
  f.assertReferences();
});
