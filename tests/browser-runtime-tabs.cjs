'use strict';
const assert = require('node:assert/strict');
const { createRuntimeBrowserTabs } = require('../electron/browser-runtime-tabs.cjs');

(async () => {
  const controllers = [];
  const agents = [];
  const leases = new Set();
  const events = [];
  const tabs = createRuntimeBrowserTabs({
    visible: () => true,
    onState: (_state, snapshot) => { if (snapshot) events.push(snapshot); },
    async acquireProfile(id = 'default') {
      const lease = { id, partition: `persist:profile-${id}`, release: () => leases.delete(lease) };
      leases.add(lease);
      return lease;
    },
    createController(options) {
      let open = false;
      let destroyed = false;
      let agentControlled = false;
      let occluded = true;
      let bounds = null;
      const lifecycle = new Set();
      const controller = {
        options,
        getState: () => ({ open, url: 'https://private.fixture/path', title: 'protected title', loading: true }),
        getWebContents: () => open ? {} : null,
        open: () => { open = true; return { ok: true }; },
        destroy: () => { destroyed = true; open = false; },
        destroyed: () => destroyed,
        setAgentControlled: value => { agentControlled = value; },
        agentControlled: () => agentControlled,
        setOccluded(value) { occluded = value; if (value) bounds = null; }, setBounds(value) { bounds = { ...value }; }, syncBounds() {},
        visibleState: () => ({ occluded, bounds }),
        subscribeLifecycle: handler => { lifecycle.add(handler); return () => lifecycle.delete(handler); },
        emit: type => { for (const handler of lifecycle) handler({ type }); },
      };
      controllers.push(controller);
      return controller;
    },
    createAgent({ browser }) {
      let enabled = false;
      let invalidations = 0;
      const agent = {
        status: () => ({ enabled, available: true, generation: 1, urlOrigin: 'https://private.fixture', dialog: { message: 'protected dialog' } }),
        setEnabled: value => { enabled = value; },
        invalidate: () => ++invalidations,
        invalidations: () => invalidations,
        execute: async () => ({ ok: true, partition: browser.options.partition }),
        dispose() {},
      };
      agents.push(agent);
      return agent;
    },
  });
  assert.equal(tabs.snapshot().tabs.length, 0);
  assert.equal((await tabs.execute({ action: 'open', args: { url: 'https://example.com' } })).code, 'agent_control_disabled');
  tabs.setEnabled(true);
  tabs.setOccluded(false);
  const first = await tabs.execute({ action: 'open', args: { url: 'https://example.com' } });
  assert.ok(first.tabId);
  assert.equal(controllers[0].agentControlled(), true);
  const second = await tabs.execute({ action: 'create_tab', args: { profileId: 'work', activate: true } });
  assert.notEqual(first.tabId, second.tabId);
  assert.equal(controllers[0].options.isVisible(), false);
  assert.equal(controllers[1].options.isVisible(), true);
  assert.equal((await tabs.execute({ action: 'snapshot', args: { tabId: first.tabId } })).partition, 'persist:profile-default');
  assert.equal(tabs.snapshot().tabs[1].profileId, 'work');
  assert.equal((await tabs.execute({ action: 'snapshot', args: { tabId: 'different-scope' } })).code, 'tab_not_found');
  controllers[0].emit('manual');
  assert.equal((await tabs.execute({ action: 'click', args: { tabId: first.tabId, ref: 'e1' } })).code, 'user_control');
  assert.equal(tabs.snapshot().tabs[0].control, 'user');
  assert.equal(controllers[0].agentControlled(), false);
  tabs.select(first.tabId);
  const hidden = await tabs.execute({ action: 'status', args: { tabId: first.tabId } });
  assert.equal(hidden.dialog, undefined);
  assert.equal(hidden.urlOrigin, undefined);
  assert.equal(hidden.page.title, undefined);
  assert.equal(hidden.page.loading, undefined);
  assert.equal((await tabs.execute({ action: 'snapshot', args: { tabId: second.tabId } })).ok, true);
  tabs.setControl(first.tabId, 'idle');
  assert.equal((await tabs.execute({ action: 'snapshot', args: { tabId: first.tabId } })).ok, true);
  assert.equal(tabs.snapshot().tabs[0].control, 'agent');
  assert.equal(controllers[0].agentControlled(), true);
  const rect = { x: 20, y: 30, width: 640, height: 480 };
  assert.equal(tabs.setOccluded(false, 1).ok, true);
  assert.equal(tabs.setBounds(rect, 2).ok, true);
  assert.deepEqual(controllers[0].visibleState(), { occluded: false, bounds: rect });
  assert.equal(tabs.setOccluded(true, 3).ok, true);
  assert.deepEqual(controllers[0].visibleState(), { occluded: true, bounds: null });
  assert.equal(tabs.setBounds(rect, 2).code, 'stale_presentation');
  assert.deepEqual(controllers[0].visibleState(), { occluded: true, bounds: null }, 'late bounds cannot re-show a hidden native view');
  assert.equal(tabs.setOccluded(false, 4).ok, true);
  assert.deepEqual(controllers[0].visibleState(), { occluded: false, bounds: null }, 'reveal waits for fresh geometry');
  assert.equal(tabs.setBounds(rect, 5).ok, true);
  assert.deepEqual(controllers[0].visibleState(), { occluded: false, bounds: rect }, 'fresh geometry restores the same tab');
  const pending = [];
  agents[0].execute = request => new Promise(resolve => pending.push({ request, resolve }));
  tabs.select(second.tabId);
  const older = tabs.execute({ action: 'act', args: { tabId: first.tabId, operation: { name: 'wait', text: 'PRIVATE ARGUMENT' } } });
  const started = tabs.snapshot().preview;
  assert.equal(started?.tabId, first.tabId, 'preview identifies the explicit tool target rather than selected tab');
  assert.equal(started.state, 'running');
  assert.equal(started.operation, 'act');
  assert.equal(started.name, 'wait');
  assert.ok(started.activityId);
  assert.ok(Number.isSafeInteger(started.revision));
  assert.ok(!JSON.stringify(started).includes('PRIVATE ARGUMENT'));
  assert.equal(events.at(-1).preview.activityId, started.activityId, 'start emits before agent work completes');
  assert.ok(Number.isSafeInteger(events.at(-1).revision), 'snapshot revisions independently fence page metadata');
  const newer = tabs.execute({ action: 'snapshot', args: { tabId: first.tabId } });
  const latest = tabs.snapshot().preview;
  assert.notEqual(latest.activityId, started.activityId);
  assert.ok(latest.revision > started.revision);
  assert.ok(events.at(-1).revision > events.at(-2).revision, 'every emitted page snapshot advances its revision');
  pending[1].resolve({ ok: false, code: 'fixture_failure' });
  assert.equal((await newer).ok, false);
  assert.equal(tabs.snapshot().preview.state, 'failed');
  pending[0].resolve({ ok: true });
  await older;
  assert.equal(tabs.snapshot().preview.activityId, latest.activityId, 'old completion does not overwrite newer activity');
  assert.equal(tabs.snapshot().preview.state, 'failed');
  const switched = await tabs.execute({ action: 'switch_tab', args: { tabId: second.tabId } });
  assert.equal(switched.ok, true);
  assert.equal(tabs.snapshot().preview.operation, 'switch_tab');
  assert.equal(tabs.snapshot().preview.state, 'completed');
  const created = await tabs.execute({ action: 'create_tab', args: { activate: false } });
  assert.equal(tabs.snapshot().preview.tabId, created.tabId);
  assert.equal(tabs.snapshot().preview.operation, 'create_tab');
  assert.equal(tabs.snapshot().preview.state, 'completed');
  await tabs.close(created.tabId);
  tabs.setEnabled(false);
  assert.ok(agents.every(agent => !agent.status().enabled));
  assert.equal((await tabs.execute({ action: 'snapshot', args: { tabId: first.tabId } })).code, 'agent_control_disabled');
  const disabled = await tabs.execute({ action: 'list_tabs', args: {} });
  assert.ok(!JSON.stringify(disabled).includes('protected'));
  const state = controllers[0].getState;
  const cleanup = controllers[0].destroy;
  const failedUrl = 'https://fixture.example/crashed';
  controllers[0].getState = () => ({ open:true, url:failedUrl, error:{kind:'crashed'} });
  controllers[0].destroy = async () => {
    controllers[0].getState = () => ({ open:false, url:'', error:null });
    throw Error('close acknowledgement lost');
  };
  assert.equal((await tabs.navigate(tabs.getTab(first.tabId), failedUrl)).code, 'browser_close_unconfirmed');
  tabs.select(first.tabId);
  assert.equal(tabs.viewState().url, failedUrl);
  assert.equal(tabs.viewState().error.kind, 'crashed');
  controllers[0].destroy = cleanup;
  controllers[0].navigate = url => ({ok:true,url});
  assert.equal((await tabs.navigate(tabs.getTab(first.tabId), failedUrl)).url, failedUrl);
  assert.equal(tabs.getTab(first.tabId).needsRecovery, false);
  controllers[0].getState = state;
  let finish;
  const destruction = new Promise(resolve => { finish = resolve; });
  controllers[0].destroy = () => destruction;
  const closing = tabs.close(first.tabId);
  const duplicate = tabs.close(first.tabId);
  assert.equal(closing, duplicate);
  assert.equal(leases.size, 2);
  assert.equal(tabs.getTab(first.tabId), undefined);
  finish();
  assert.equal((await closing).ok, true);
  assert.equal(leases.size, 1);
  controllers[1].destroy = () => Promise.reject(Error('webContents did not close'));
  assert.equal((await tabs.close(second.tabId)).code, 'browser_close_unconfirmed');
  assert.equal(leases.size, 1);
  controllers[1].emit('destroyed');
  await tabs.dispose();
  assert.equal(leases.size, 0);
  console.log('Runtime browser tab lifecycle: 67/67');
})().catch(error => { console.error(error); process.exitCode = 1; });
