/* R2 capability owners: use the real pages, controls and API clients. All
 * writes are intercepted offline; the page stays connected during disposal. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const pub = path.resolve(__dirname, '../public');
const rowSelector = '.skill-row[data-skill-id], [data-extension-id]';
const skill = (id, description = 'Initial description') => ({
  id, name: id, description, scope: 'user', rootLabel: '~/.pi/agent/skills',
  path: `C:\\fixture\\skills\\${id}\\SKILL.md`, baseDir: 'C:\\fixture',
  state: 'enabled', loaded: true, toggleable: false, errors: [],
  manage: { editable: true, deletable: true, target: 'fixture-user' },
});
const extension = (id, description = 'Initial description') => ({
  id, name: id, displayName: id, description, version: '1.0', scope: 'global',
  source: { type: 'local', location: `C:/fixture/${id}.js` }, capabilities: [],
  state: { installed: true, enabled: true, loaded: true, restartRequired: false },
});

async function until(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('fixture did not reach expected state');
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

async function world(kind) {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document;
  const animations = [];
  let skills = [skill('alpha'), skill('beta')];
  let extensions = [extension('alpha'), extension('beta')];
  let holdSkills = false, releaseSkills = null;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const animationFor = node => animations.findLast(item => item.node === node && !item.cancelled);
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const list = this.closest('.skills-content, .extensions-list');
    const index = list ? [...list.querySelectorAll(rowSelector)].indexOf(this) : 0;
    const active = animationFor(this);
    const entryOffset = active?.frames[0].transform?.startsWith('translateY(4px)')
      ? 4 * (1 - active.currentTime / active.options.duration) : 0;
    const top = Math.max(0, index) * 40 + entryOffset;
    return { x: 10, y: top, left: 10, top, right: 310, bottom: top + 32, width: 300, height: 32 };
  };
  w.Element.prototype.animate = function (frames, options) {
    const animation = {
      node: this, frames, options, currentTime: 0, cancelled: false,
      cancel() { this.cancelled = true; }, finish() { this.onfinish?.(); },
    };
    animations.push(animation);
    return animation;
  };
  const nativeStyle = w.getComputedStyle.bind(w);
  w.getComputedStyle = node => {
    const style = nativeStyle(node);
    return new Proxy(style, { get(target, key) {
      const active = animationFor(node);
      if (key === 'opacity' && active?.frames[0].opacity === 0 && active.frames[1]?.opacity === 1) {
        return String(active.currentTime / active.options.duration);
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  };
  const skillsData = () => ({
    ok: true, hasProject: false, piReachable: true, context: { project: 'none' },
    skills, roots: [], projects: [], diagnostics: [], counts: { total: skills.length, enabled: skills.length },
    targets: [{ key: 'fixture-user', scope: 'user', writable: true, label: 'Fixture user', dir: 'C:/fixture/skills' }],
  });
  const json = data => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async (url, options = {}) => {
    const u = new URL(String(url), 'http://localhost');
    if (u.pathname === '/api/skills') {
      if (holdSkills) return new Promise(resolve => { releaseSkills = () => resolve(json(skillsData())); });
      return json(skillsData());
    }
    if (u.pathname === '/api/skills/check') return json({ ok: true, errors: [], warnings: [], content: 'fixture' });
    if (u.pathname === '/api/skills/create') {
      const data = JSON.parse(options.body);
      skills = [...skills, skill(data.name, data.description)];
      return json({ ok: true, name: data.name });
    }
    if (u.pathname === '/api/skills/market') return json({ ok: true, entries: [], categories: [], sources: [] });
    if (u.pathname.startsWith('/api/skills/')) {
      const id = decodeURIComponent(u.pathname.split('/').at(-1));
      if (options.method === 'DELETE') skills = skills.filter(item => item.id !== id);
      return json({ ok: true, name: id, content: 'Fixture skill body', files: [] });
    }
    if (u.pathname === '/api/extensions') return json({ ok: true, piReachable: true, extensions, diagnostics: [] });
    if (u.pathname === '/api/extensions/packages') return json({ ok: true, packages: [], diagnostics: [] });
    return json({ ok: false, error: 'unrouted fixture request' });
  };
  w.eval(bundle(path.join(pub, kind === 'skills' ? 'skills/page.js' : 'extensions/installed.js')).code);
  const card = d.createElement('section');
  d.body.append(card);
  let dispose, panel;
  if (kind === 'skills') {
    w.openSkillsSettings({ present(build, close) { build(card); dispose = close; } });
  } else {
    panel = w.renderInstalledExtensions(card, { isLive: () => true });
    card.prepend(panel.toolbar, panel.actions);
    dispose = () => panel.dispose();
  }
  await until(() => card.querySelectorAll(rowSelector).length === 2);
  const rowOf = id => [...card.querySelectorAll(rowSelector)]
    .find(row => (row.dataset.skillId || row.dataset.extensionId) === id);
  const refresh = async () => {
    if (kind === 'skills') {
      card.querySelector('[aria-label="刷新技能列表"]').click();
      await until(() => !card.querySelector('[aria-label="刷新技能列表"]').disabled);
    } else await panel.reload();
  };
  async function insert() {
    if (kind === 'skills') {
      [...card.querySelectorAll('.skills-head button')].find(button => button.textContent === '新建').click();
      const input = d.querySelector('[aria-label="技能名称"]');
      input.value = 'gamma';
      d.querySelector('[aria-label="描述"]').value = 'Gamma description';
      d.querySelector('[aria-label="正文"]').value = 'Fixture skill body';
      d.querySelector('.skills-dialog-foot .primary').click();
      await until(() => !!rowOf('gamma'));
    } else {
      extensions = [...extensions, extension('gamma')];
      await panel.reload({ animate: true });
    }
    const animation = animationFor(rowOf('gamma'));
    assert.ok(animation, 'an actual capability mutation starts its new row animation');
    assert.equal(animation.options.duration, 280);
    animation.currentTime = 112;
    return animation;
  }
  async function removeAlpha() {
    if (kind === 'skills') {
      rowOf('alpha').querySelector('.skill-row-main').click();
      rowOf('alpha').querySelector('.skill-detail-actions .danger').click();
      [...d.querySelectorAll('#confirmCard button')].find(button => button.textContent === '删除').click();
      await until(() => !rowOf('alpha'));
    } else {
      extensions = extensions.filter(item => item.id !== 'alpha');
      await panel.reload({ animate: true });
    }
    const clone = d.querySelector('.pi-layout-motion-exit');
    assert.ok(clone, 'the real delete transaction has an active inert exit');
    return clone;
  }
  function changeDescriptions() {
    skills = skills.map(item => ({ ...item, description: 'Updated description', loaded: false }));
    extensions = extensions.map(item => ({ ...item, description: 'Updated description',
      state: { ...item.state, restartRequired: true } }));
  }
  async function staleSkills() {
    holdSkills = true;
    card.querySelector('[aria-label="刷新技能列表"]').click();
    await until(() => typeof releaseSkills === 'function');
    w.S.workspaceGeneration += 1;
    releaseSkills();
    await until(() => /项目已切换/.test(card.querySelector('.skills-content').textContent));
  }
  return { dom, w, d, card, panel, animations, rowOf, refresh, insert, removeAlpha, changeDescriptions, staleSkills, dispose };
}

for (const kind of ['skills', 'extensions']) {
  test(`R2 ${kind}: description and state refresh keep the row and its in-flight WAAPI`, async t => {
    const f = await world(kind);
    t.after(() => { f.dispose(); f.dom.window.close(); });
    const entry = await f.insert();
    const gamma = f.rowOf('gamma');
    const count = f.animations.filter(item => item.node === gamma).length;
    f.changeDescriptions();
    await f.refresh();
    assert.equal(f.rowOf('gamma'), gamma);
    assert.match(gamma.textContent, /Updated description/);
    assert.equal(entry.cancelled, false, 'ordinary capability data does not cut the animation short');
    assert.equal(entry.currentTime, 112);
    assert.equal(f.w.getComputedStyle(gamma).opacity, '0.4', 'entry opacity remains at the ongoing frame');
    assert.equal(f.animations.filter(item => item.node === gamma).length, count, 'entry does not restart');
    entry.finish();
    assert.equal(entry.cancelled, true, 'the original completion callback still owns cleanup');
  });

  test(`R2 ${kind}: dispose cancels entries and exits before the host is detached`, async t => {
    const f = await world(kind);
    t.after(() => { f.dispose(); f.dom.window.close(); });
    await f.insert();
    const clone = await f.removeAlpha();
    const owned = f.animations.filter(item => !item.cancelled
      && (item.node.matches?.(rowSelector) || item.node.classList.contains('pi-layout-motion-exit')));
    assert.ok(owned.length >= 2);
    f.dispose();
    assert.equal(f.card.isConnected, true);
    assert.equal(clone.isConnected, false, 'owner disposal releases exit immediately');
    assert.ok(owned.every(item => item.cancelled), 'owner disposal releases live WAAPI synchronously');
  });
}

test('R2 skills: opening the market cancels the list entry and its detached exit immediately', async t => {
  const f = await world('skills');
  t.after(() => { f.dispose(); f.dom.window.close(); });
  await f.insert();
  const clone = await f.removeAlpha();
  [...f.card.querySelectorAll('.skills-head button')].find(button => button.textContent === '市场').click();
  assert.ok(f.card.querySelector('.skills-market-host'));
  assert.equal(clone.isConnected, false, 'changing the list view is an explicit cancellation boundary');
  assert.ok(f.animations.filter(item => item.node.matches?.(rowSelector)).every(item => item.cancelled));
});

test('R2 skills: workspace invalidation cancels the entry and inert exit synchronously', async t => {
  const f = await world('skills');
  t.after(() => { f.dispose(); f.dom.window.close(); });
  await f.insert();
  const clone = await f.removeAlpha();
  await f.staleSkills();
  assert.match(f.card.querySelector('.skills-content').textContent, /项目已切换/);
  assert.equal(clone.isConnected, false);
  assert.ok(f.animations.filter(item => item.node.matches?.(rowSelector)).every(item => item.cancelled));
});

test('R2 extensions: invalidate cancels the list entry and its inert exit synchronously', async t => {
  const f = await world('extensions');
  t.after(() => { f.dispose(); f.dom.window.close(); });
  await f.insert();
  const clone = await f.removeAlpha();
  f.panel.invalidate();
  assert.match(f.card.querySelector('.extensions-list').textContent, /项目已切换/);
  assert.equal(clone.isConnected, false);
  assert.ok(f.animations.filter(item => item.node.matches?.(rowSelector)).every(item => item.cancelled));
});
