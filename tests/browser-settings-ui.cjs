'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const ROOT = path.resolve(__dirname, '..');
const source = bundle(path.join(ROOT, 'public/browser-settings.js')).code;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function until(predicate) {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await tick();
  }
  assert.fail('browser settings fixture did not settle');
}

function fixture(t, { session = null, project = '', extraProjects = [], connected = false } = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), {
    url: 'http://127.0.0.1:7788', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const { window: w } = dom, d = w.document;
  Object.assign(global, {
    window: w, document: d,
    addEventListener: w.addEventListener.bind(w),
    removeEventListener: w.removeEventListener.bind(w),
    innerWidth: 1440, innerHeight: 1000,
    requestAnimationFrame: callback => setTimeout(callback, 0),
    cancelAnimationFrame: clearTimeout,
  });
  w.eval(source);
  const preferences = {
    linkTarget: 'system', autoShowAgent: false, livePreviewAutoShow: true,
    livePreviewDefaultExpanded: true, livePreviewSize: 'medium',
    livePreviewRetainLastFrame: true, livePreviewReopen: 'next-task',
  };
  const profileRequests = [];
  const accessRequests = [];
  const api = {
    preferences: async patch => patch ? { ok: true, ...preferences, [patch.key]: patch.value } : { ok: true, ...preferences },
    onPreferences: () => () => {},
    access: async () => ({ ok: true, available: true, global: false, project: null }),
    setAccess: async (target, level, value, projectId) => {
      accessRequests.push({ target, level, value, projectId });
      return level === 'session'
        ? { ok: true, access: { effective: value, session: value } }
        : { ok: true, available: true, global: false, project: value };
    },
    status: async () => ({ ok: true, available: connected, access: { effective: false, session: null } }),
    onAgentState: () => () => {},
    profile: async request => {
      if (request?.action === 'list') return { ok: true, value: { available: true, defaultProfileId: 'default',
        profiles: [{ id: 'default', name: 'Default' }] } };
      profileRequests.push(request);
      return { ok: true };
    },
    onProfiles: () => () => {},
  };
  const card = d.createElement('section');
  card.className = 'browser-settings-card';
  d.body.append(card);
  let dispose = () => {};
  w.openBrowserSettings({ api, session, project, getProjects: async () => ({ items: [
    { name: 'Project One', path: 'C:\\fixture\\project', worktreeProjectId: 'project-1' },
    ...extraProjects,
  ] }), present(build, cleanup) { build(card); dispose = cleanup; } });
  for (const [index, trigger] of [...card.querySelectorAll('.ds-picker-trigger')].entries()) {
    trigger.getBoundingClientRect = () => ({ left: 900, right: 1040, top: 160 + index * 40, bottom: 194 + index * 40, width: 140, height: 34 });
  }
  t.after(() => { dispose(); card.remove(); });
  return { w, d, card, profileRequests, accessRequests };
}

test('browser settings and Profile editor use shared themed pickers instead of native selects', async t => {
  const { w, d, card, profileRequests, accessRequests } = fixture(t);
  await until(() => card.querySelectorAll('.ds-settings-row').length >= 12);

  const native = card.querySelectorAll('select');
  assert.equal(native.length, 0, `browser settings still contain ${native.length} native select controls`);
  const pickers = [...card.querySelectorAll('.ds-picker-trigger')];
  assert.equal(pickers.length, 7, 'project, permissions, browsing and live-preview choices use shared picker triggers');
  for (const picker of pickers) {
    assert.equal(picker.tagName, 'BUTTON');
    assert.equal(picker.type, 'button');
    assert.equal(picker.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(picker.getAttribute('aria-expanded'), 'false');
    assert.ok(picker.getAttribute('aria-label')?.includes('当前：'));
    assert.ok(picker.querySelector('.ds-picker-chevron'));
  }
  const defaultAction = card.querySelector('[data-profile-action="default"]');
  const defaultRow = defaultAction?.closest('.ds-settings-row');
  assert.equal(defaultRow?.querySelector('.ds-settings-row-label')?.textContent, '默认');
  assert.equal(defaultRow?.querySelector('.ds-settings-row-desc')?.textContent || '', '',
    'the built-in Profile name is not repeated as a default-Profile description');

  const project = card.querySelector('[data-field="browserSettingsProject"]');
  project.focus();
  project.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  const option = d.querySelector('.ds-picker-option[aria-selected="true"]');
  assert.ok(option);
  assert.equal(d.querySelector('[role="listbox"]')?.dataset.material, 'glass');
  assert.equal(option.disabled, false);
  option.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(d.querySelector('[role="listbox"]'), null, 'Escape closes the menu');
  assert.equal(d.activeElement, project, 'Escape returns keyboard focus to its trigger');

  project.focus();
  project.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  assert.equal(d.querySelector('[role="listbox"]'), null, 'Tab closes the browser settings menu');
  assert.equal(d.activeElement, card.querySelector('[data-field="browserSettingsProjectAccess"]'),
    'Tab advances to the next logical setting after the portaled picker');

  const projectAccess = card.querySelector('[data-field="browserSettingsProjectAccess"]');
  projectAccess.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  d.querySelector('.ds-picker-option[data-value="on"]').click();
  await until(() => accessRequests.length === 1);
  assert.deepEqual(JSON.parse(JSON.stringify(accessRequests)), [
    { target: null, level: 'project', value: true, projectId: 'project-1' },
  ], 'project override still saves through the browser permission API for the selected project');

  card.querySelector('#browserSettingsCreateProfile').click();
  const dialog = d.querySelector('#modalCard');
  assert.ok(dialog, 'new Profile dialog is opened through the existing modal flow');
  assert.equal(dialog.querySelectorAll('select').length, 0, 'Profile dialog has no native select');
  assert.ok(dialog.querySelector('[role="switch"][aria-label="临时 Profile"]'));
  dialog.querySelector('[aria-label="Profile 名称"]').value = 'Fixture Temporary';
  dialog.querySelector('[role="switch"][aria-label="临时 Profile"]').click();
  dialog.querySelector('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => d.querySelector('#modal').hidden);
  assert.deepEqual(JSON.parse(JSON.stringify(profileRequests)), [{ action: 'create', name: 'Fixture Temporary', temporary: true }]);
});

test('a disconnected session keeps non-grant choices usable and disables only temporary enable', async t => {
  const { w, d, card } = fixture(t, { session: { sessionId: 'fixture-session' } });
  await until(() => card.querySelector('[data-field="browserSettingsSessionAccess"]')?.disabled === false);
  const trigger = card.querySelector('[data-field="browserSettingsSessionAccess"]');
  trigger.click();
  const enable = d.querySelector('.ds-picker-option[data-value="on"]');
  const inherit = d.querySelector('.ds-picker-option[data-value="inherit"]');
  const disable = d.querySelector('.ds-picker-option[data-value="off"]');
  assert.equal(enable?.disabled, true, 'temporary enable remains unavailable until the Agent connects');
  assert.equal(inherit?.disabled, false);
  assert.equal(disable?.disabled, false);
});

test('selecting another project changes the default scope, not the identity of temporary session access', async t => {
  const session = { projectId: 'project-1', sessionId: 'fixture-session' };
  const { d, card, accessRequests } = fixture(t, {
    session, project: session.projectId, connected: true,
    extraProjects: [{ name: 'Project Two', worktreeProjectId: 'project-2' }],
  });
  const field = name => card.querySelector('[data-field="browserSettings' + name + '"]');
  const detail = name => field(name).closest('.ds-settings-row').querySelector('.ds-settings-row-desc')?.textContent || '';
  const select = (name, value) => {
    field(name).click();
    d.querySelector('.ds-picker-option[data-value="' + value + '"]').click();
  };
  await until(() => !field('SessionAccess').disabled && !field('ProjectAccess').disabled);
  select('Project', 'project-2');
  await until(() => !field('ProjectAccess').disabled);
  assert.match(detail('ProjectAccess'), /Project Two/);
  assert.match(detail('SessionAccess'), /Project One/);
  assert.match(detail('SessionAccess'), /继承/);
  assert.equal(accessRequests.length, 0);
  select('SessionAccess', 'off');
  await until(() => !field('SessionAccess').disabled);
  assert.equal(accessRequests.length, 1);
  assert.equal(accessRequests[0].level, 'session');
  assert.equal(accessRequests[0].target, session);
  assert.match(detail('SessionAccess'), /Project One.*关闭/);
  select('Project', 'project-1');
  await until(() => !field('ProjectAccess').disabled);
  assert.match(detail('ProjectAccess'), /Project One/);
  assert.equal(accessRequests.length, 1);
});
