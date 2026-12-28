const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
let count = 0;
const check = (name, fn) => { fn(); count++; console.log('PASS ' + name); };
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 5)); };
(async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://127.0.0.1/' });
  Object.assign(global, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent,
    Option: dom.window.Option,
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
    innerWidth: 1440, innerHeight: 1000,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout });
  const { S } = await import('../public/state.js');
  S.workspaceGeneration = 1; S.switching = false;
  global.fetch = async () => ({ json: async () => ({ ok: true, isRepo: true, files: [{ path: 'fixture.js', status: 'M', additions: 1, deletions: 1 }], diff: '+fixture' }) });
  const { initRightPane } = await import('../public/right-pane.js');
  const { configureSecondaryPane } = await import('../public/ui/secondary-surface.js');
  const { attachBrowserPane } = await import('../public/browser-pane.js');
  const { openSplitWorkbench } = await import('../public/ui/split-workbench.js');
  const events = [], listeners = new Set();
  const bridge = { open: async () => { events.push('open'); return { ok: true }; }, close: () => events.push('close'),
    navigate: async () => ({ ok: true }), back() {}, forward() {}, openExternal() {},
    reload: () => events.push('reload'), stop: () => events.push('stop'),
    setBounds: r => events.push(['bounds', r]), setOccluded: v => events.push(['occluded', v]),
    onState: f => { listeners.add(f); return () => listeners.delete(f); }, onNotice: () => () => {}, onAgentOpen: () => () => {} };
  window.piGuiDesktop = { browser: bridge };
  const pane = initRightPane(); configureSecondaryPane(pane);
  const browser = attachBrowserPane(pane, { openWorkbench: openSplitWorkbench });
  browser.open(); await tick();
  const surface = browser.surface();
  check('initial app-owned empty page provides guidance and hides the native blank view', () => {
    assert.equal(surface.ui.empty.hidden, false);
    assert.match(surface.ui.empty.textContent, /输入地址/);
    assert.equal(events.filter(e => e[0] === 'occluded').at(-1)[1], true);
  });
  surface.ui.address.blur();
  for (const f of listeners) f({ url: 'http://localhost:3000/retained' });
  check('navigation reveals the original native page without changing its contents', () => {
    assert.equal(surface.ui.empty.hidden, true);
  });
  // Windows Electron 中心点分别命中停止的 path 和刷新的 svg。
  for (const [loading, action, label, selector] of [
    [true, 'stop', '停止', 'svg[data-icon="close"] path'],
    [false, 'reload', '刷新', 'svg[data-icon="refresh"]'],
  ]) {
    check(`address blur keeps the pressed ${action} icon connected until click`, () => {
      const { address, reload } = surface.ui;
      for (const f of listeners) f({ loading });
      address.focus();
      assert.equal(document.activeElement, address);
      const target = reload.querySelector(selector);
      assert.ok(target);
      assert.equal(reload.title, label);
      assert.equal(reload.getAttribute('aria-label'), label);
      // jsdom 不做鼠标命中测试，显式重现按下图标后、click 前的焦点转移。
      const start = events.length;
      target.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      reload.focus();
      assert.equal(reload.contains(target), true, 'blur detached the pressed icon');
      for (const f of listeners) f({ loading });
      assert.equal(events.length, start, 'mousedown alone must not execute a command');
      target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      assert.deepEqual(events.slice(start), [action]);
    });
  }
  check('single Browser opens with one state subscription', () => assert.equal(listeners.size, 1));
  check('Browser offers controlled split entry', () => assert.ok(surface.ui.split));
  browser.openSplit(); await tick();
  check('Browser and Changes mount together', () => { assert.equal(pane.surface(), 'browser-changes-split'); assert.ok(document.querySelector('.workbench-pane-browser #browserViewport')); assert.ok(document.querySelector('.workbench-pane-changes .chg-head')); });
  check('layout transition keeps same Browser chrome and current URL', () => { assert.equal(browser.surface(), surface); assert.equal(surface.ui.address.value, 'http://localhost:3000/retained'); assert.equal(events.filter(e => e === 'open').length, 1); assert.ok(!events.includes('close')); assert.equal(listeners.size, 1); });
  let split = document.querySelector('.workbench-split');
  split.getBoundingClientRect = () => ({ top: 0, height: 700, width: 420 });
  surface.ui.viewport.getBoundingClientRect = () => ({ left: 600, top: 100, width: 420, height: 280 });
  pane.refresh(); await tick();
  check('a navigated measured viewport releases blank-page occlusion', () => assert.equal(events.filter(e => e[0] === 'occluded').at(-1)[1], false));
  check('right pane delivers Browser viewport rather than whole workbench', () => assert.deepEqual(events.filter(e => e[0] === 'bounds').at(-1)[1], { x: 600, y: 100, width: 420, height: 280 }));
  const occluded = () => events.filter(e => e[0] === 'occluded').at(-1)[1];
  Object.defineProperty(window, 'innerWidth', { value: 720, configurable: true });
  window.dispatchEvent(new window.Event('resize')); await tick();
  document.querySelector('[data-workbench-tab="changes"]').click(); await tick();
  check('fallback Changes truly occludes hidden native Browser', () => assert.equal(occluded(), true));
  document.querySelector('[data-workbench-tab="browser"]').click(); await tick();
  check('fallback Browser restores viewport after measuring', () => assert.equal(occluded(), false));
  const modal = document.querySelector('#modal'); modal.hidden = false; await tick();
  document.body.classList.add('workbench-resizing'); await tick();
  document.body.classList.remove('workbench-resizing'); await tick();
  check('ending drag cannot clear modal occlusion', () => assert.equal(occluded(), true));
  modal.hidden = true; await tick();
  check('closing modal reveals correctly scoped viewport', () => assert.equal(occluded(), false));
  document.querySelector('#rightPaneResizer').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, clientX: 600 }));
  await tick(); window.dispatchEvent(new window.Event('blur')); await tick();
  check('interrupted width drag releases native occlusion without mouseup', () => {
    assert.equal(document.body.classList.contains('rp-resizing'), false); assert.equal(occluded(), false);
  });
  Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
  window.dispatchEvent(new window.Event('resize')); await tick();
  surface.ui.split.click(); await tick();
  check('exit split restores same Browser without native close', () => { assert.equal(pane.surface(), 'browser'); assert.equal(browser.surface(), surface); assert.ok(!events.includes('close')); });
  for (let i = 0; i < 20; i++) { browser.openSplit(); await tick(); surface.ui.split.click(); await tick(); }
  check('twenty layout transitions keep one instance/subscription', () => { assert.equal(browser.surface(), surface); assert.equal(listeners.size, 1); assert.equal(document.querySelectorAll('#browserViewport').length, 1); });
  browser.openSplit(); await tick();
  S.workspaceGeneration++;
  document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
  await tick();
  check('classic project change retires old chrome and split without closing native authority', () => { assert.equal(pane.surface(), 'work-tools'); assert.equal(browser.surface(), null); assert.equal(surface.host.isConnected, false); assert.equal(document.querySelector('.workbench-split'), null); assert.ok(!events.includes('close')); assert.equal(occluded(), true); assert.equal(listeners.size, 0); });
  browser.openSplit(); await tick();
  const retained = browser.surface(); pane.close();
  check('hiding workbench retains Browser; explicit tab close releases its instance and listeners', () => {
    assert.equal(pane.isOpen(), false); assert.equal(browser.surface(), retained); assert.equal(listeners.size, 1); assert.equal(occluded(), true);
    browser.close(); assert.equal(browser.surface(), null); assert.equal(listeners.size, 0); assert.ok(events.includes('close'));
  });
  const { openBrowserSettings } = await import('../public/browser-settings.js');
  const defaults = {linkTarget:'system',autoShowAgent:false,livePreviewAutoShow:true,livePreviewDefaultExpanded:true,
    livePreviewSize:'medium',livePreviewRetainLastFrame:true,livePreviewReopen:'next-task'};
  let stored = {...defaults}, initial, failSave = false, closeSettings;
  const preferenceListeners = new Set(), patches = [];
  const emitPreferences = value => { for (const fn of preferenceListeners) fn(value); };
  const settingsApi = {
    preferences: async patch => {
      if (!patch) return initial ? new Promise(resolve => { initial = resolve; }) : {ok:true,...stored};
      patches.push(patch);
      if (failSave) return {ok:false,code:'settings_save_failed'};
      stored = {...stored,[patch.key]:patch.value};
      const result = {ok:true,...stored};
      emitPreferences(result);
      return result;
    },
    onPreferences: fn => { preferenceListeners.add(fn); return () => preferenceListeners.delete(fn); },
    access: async () => ({ok:true,available:true,global:false,project:null}),
    profile: async () => ({ok:true,value:{available:true,profiles:[]}}),
    onProfiles: () => () => {},
  };
  function showSettings() {
    const card = document.createElement('section');
    card.className = 'browser-settings-card'; document.body.append(card);
    openBrowserSettings({api:settingsApi,getProjects:async()=>({items:[]}),present(build,cleanup) {
      build(card); closeSettings = () => { cleanup(); card.remove(); };
    }});
    for (const [index, trigger] of [...card.querySelectorAll('.ds-picker-trigger')].entries()) {
      trigger.getBoundingClientRect = () => ({ left: 900, right: 1040, top: 160 + index * 40, bottom: 194 + index * 40, width: 140, height: 34 });
    }
    return card;
  }
  const by = suffix => document.getElementById('browserSettingsLivePreview' + suffix);
  const pickerValue = control => control instanceof window.HTMLSelectElement ? control.value : control.dataset.value;
  const change = async (suffix,value) => {
    const control = by(suffix); control.focus();
    if (control instanceof window.HTMLSelectElement) {
      control.value = value;
      control.dispatchEvent(new window.Event('change',{bubbles:true}));
    } else {
      control.dispatchEvent(new window.MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));
      const option = [...document.querySelectorAll('.ds-picker-option')].find(item => item.dataset.value === value);
      assert.ok(option, `picker option ${value} is available`);
      option.click();
    }
    await tick();
  };
  initial = true;
  let settingsCard = showSettings();
  check('preview settings are disabled until a trusted preference snapshot arrives', () => {
    for (const suffix of ['AutoShow','DefaultExpanded','Size','RetainLastFrame','Reopen']) assert.equal(by(suffix)?.disabled,true);
  });
  stored = {...defaults,livePreviewSize:'large',livePreviewAutoShow:false};
  emitPreferences({ok:true,...stored});
  initial({ok:true,...defaults}); initial = null; await tick();
  check('a late preference read cannot overwrite a newer change event', () => {
    assert.equal(pickerValue(by('Size')),'large'); assert.equal(by('AutoShow').getAttribute('aria-checked'),'false');
    assert.equal(pickerValue(by('DefaultExpanded')),'expanded'); assert.equal(pickerValue(by('Reopen')),'next-task');
  });
  check('preview preferences use five existing flat settings rows', () => {
    const section = by('Size').closest('.ds-settings-card');
    assert.equal(section.querySelectorAll('.ds-settings-row-flat').length,5);
    assert.equal(section.querySelectorAll('h3').length,1);
    assert.equal(section.querySelector('h3').textContent,'实时小窗');
  });
  await change('Size','small');
  await change('DefaultExpanded','collapsed');
  await change('Reopen','never');
  by('AutoShow').click(); await tick();
  by('RetainLastFrame').click(); await tick();
  check('all five preview settings save immediately through the original preference API', () => {
    assert.deepEqual(patches,[{key:'livePreviewSize',value:'small'},{key:'livePreviewDefaultExpanded',value:false},
      {key:'livePreviewReopen',value:'never'},{key:'livePreviewAutoShow',value:true},{key:'livePreviewRetainLastFrame',value:false}]);
    assert.equal(stored.autoShowAgent,false);
    assert.equal(by('RetainLastFrame').getAttribute('aria-checked'),'false');
  });
  failSave = true;
  await change('Size','large');
  check('a rejected preview preference restores its committed value and shows an error', () => {
    assert.equal(pickerValue(by('Size')),'small'); assert.equal(by('Size').disabled,false);
    assert.match(settingsCard.querySelector('.browser-settings-feedback.is-error').textContent,/无法保存浏览偏好/);
  });
  failSave = false;
  emitPreferences({ok:false,livePreviewSize:'large'});
  check('failed preference events do not replace a usable snapshot', () => assert.equal(pickerValue(by('Size')),'small'));
  closeSettings();
  check('closing browser settings releases its preference listener', () => assert.equal(preferenceListeners.size,0));
  settingsCard = showSettings(); await tick();
  check('reopening settings reads the persisted preference choices', () => {
    assert.equal(pickerValue(by('Size')),'small'); assert.equal(pickerValue(by('DefaultExpanded')),'collapsed');
    assert.equal(pickerValue(by('Reopen')),'never'); assert.equal(by('RetainLastFrame').getAttribute('aria-checked'),'false');
  });
  stored = {...stored,livePreviewSize:'medium',livePreviewAutoShow:false};
  emitPreferences({ok:true,...stored});
  check('an open settings page adopts externally saved preview choices immediately', () => {
    assert.equal(pickerValue(by('Size')),'medium'); assert.equal(by('AutoShow').getAttribute('aria-checked'),'false');
  });
  closeSettings();
  dom.window.close();
  console.log(`Browser workbench UI: ${count}/${count}`);
})().catch(e => { console.error(e); process.exitCode = 1; });
