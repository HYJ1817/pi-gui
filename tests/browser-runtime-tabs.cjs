'use strict';
const assert = require('node:assert/strict');
const { createRuntimeBrowserTabs } = require('../electron/browser-runtime-tabs.cjs');

(async () => {
  const controllers = [];
  const agents = [];
  const leases = new Set();
  const tabs = createRuntimeBrowserTabs({
    visible: () => true,
    async acquireProfile(id = 'default') {
      const lease = { id, partition: `persist:profile-${id}`, release: () => leases.delete(lease) };
      leases.add(lease);
      return lease;
    },
    createController(options) {
      let open = false;
      let destroyed = false;
      const lifecycle = new Set();
      const controller = {
        options,
        getState: () => ({ open }),
        getWebContents: () => open ? {} : null,
        open: () => { open = true; return { ok: true }; },
        destroy: () => { destroyed = true; open = false; },
        destroyed: () => destroyed,
        setOccluded() {}, setBounds() {}, syncBounds() {},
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
        status: () => ({ enabled, available: true, generation: 1 }),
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
  tabs.setControl(first.tabId, 'idle');
  assert.equal((await tabs.execute({ action: 'snapshot', args: { tabId: first.tabId } })).ok, true);
  assert.equal(tabs.snapshot().tabs[0].control, 'agent');
  tabs.setEnabled(false);
  assert.ok(agents.every(agent => !agent.status().enabled));
  assert.equal((await tabs.execute({ action: 'snapshot', args: { tabId: first.tabId } })).code, 'agent_control_disabled');
  tabs.close(first.tabId);
  assert.equal(leases.size, 1);
  await tabs.dispose();
  assert.equal(leases.size, 0);
  assert.ok(controllers.every(controller => controller.destroyed()));
  console.log('Runtime browser tab lifecycle: 17/17');
})().catch(error => { console.error(error); process.exitCode = 1; });
