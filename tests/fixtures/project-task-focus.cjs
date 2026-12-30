'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { channel } = require('node:diagnostics_channel');
const { setTimeout: delay } = require('node:timers/promises');
const { testTemp } = require('./test-temp.cjs');

// Feed the real focus response back into the renderer separately. A single
// draw can pass while a later SSE repaint implicitly starts inventory reads.
exports.verifyTaskFocus = async ({ w, d, tick, json }) => {
  const { createRuntimeRegistry } = await import('../../server/runtime-registry.js');
  const { createOrdinarySessions } = await import('../../server/ordinary-sessions.js');
  const { createSubagentRoutes } = await import('../../server/subagents/routes.js');
  const { createSubagentDisplaySources } = await import('../../server/subagents/display-source.js');
  const root = testTemp('pi-task-focus-'), cwd = path.join(root, 'project');
  fs.mkdirSync(cwd);
  execFileSync('git', ['init', '--quiet', '--template='], { cwd, windowsHide: true,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))) });
  const sessionId = randomUUID(), file = path.join(root, 'test.jsonl');
  const entries = [{ type: 'message', id: '12345678', parentId: null,
    message: { role: 'user', content: [{ type: 'text', text: 'fixture' }] } }];
  fs.writeFileSync(file, [{ type: 'session', version: 3, cwd, id: sessionId, timestamp: new Date().toISOString() },
    ...entries].map(value => JSON.stringify(value)).join('\n') + '\n');
  const ordinary = createOrdinarySessions({ getProjects: () => [{ path: cwd }] });
  const workspace = await ordinary.workspaceFor(cwd);
  const counters = { queries: 0, branches: 0, git: 0 };
  const processes = channel('child_process');
  const track = ({ process: child }) => child.once('spawn', () => {
    if (child.spawnargs.includes('rev-parse')) counters.git++;
  });
  let forward = false;
  const held = [];
  const registry = createRuntimeRegistry({ dataDir: path.join(root, 'data'), validateWorkspace: ordinary.validate,
    sharedAdmission: async () => () => true,
    publish(frame) {
      if (!forward || frame.type !== 'runtime_state') return;
      if (frame.item.focused) held.push(structuredClone(frame));
      else w.observeRuntimeFrame(structuredClone(frame));
    },
    factory: async (ctx, emit) => ({
      start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
      getState: () => ({ state: 'ready', stop: null }),
      request: async () => ({ sessionId, sessionFile: file }), sessionLocator: async () => file,
      async executionBranch(scope, branchEpoch, target, use) {
        counters.branches++;
        const witness = { branchEpoch, leafId: entries[0].id };
        use(entries, witness);
        return witness;
      },
      send() {}, dispose: async () => {}, cleanupConfirmed: () => true,
    }),
  });
  const snapshot = () => structuredClone(registry.snapshot());
  const current = () => snapshot().items[0];
  const fallback = w.fetch;
  const until = async condition => {
    for (let i = 0; i < 300 && !condition(); i++) await delay(10);
    assert.ok(condition());
  };
  processes.subscribe(track);
  try {
    await registry.openProjectSession({ workspace, sessionId, sessionLocator: file });
    await until(() => current()?.lifecycle === 'ready');
    const routes = createSubagentRoutes({ store: { listRoots: () => [] },
      ...createSubagentDisplaySources({ getRegistry: () => registry }) });
    w.fetch = async (url, opts) => {
      const body = opts?.body && JSON.parse(opts.body);
      if (['focus', 'blur'].includes(body?.action)) return json(await registry[body.action](body.owner));
      if (String(url).includes('subagents/query')) {
        counters.queries++;
        return json(await routes.query(body));
      }
      if (String(url).includes('runtime-sessions') && !body) return json({ ok: true, ...snapshot() });
      return fallback(url, opts);
    };
    w.seedRuntimeSnapshot(snapshot());
    forward = true;
    await w.focusRuntimeById(current().conversationId);
    await until(() => held.length === 1 && counters.branches > 0 && counters.git >= 4);
    w.observeRuntimeFrame(held.shift());
    await delay(100);
    for (const [replace, entry] of [[false, 'navPlanner'], [true, 'navPlanner'], [true, 'projectTasks']]) {
      d.getElementById(entry).click();
      await until(() => !current().focused);
      if (replace) {
        const previous = current().owner;
        forward = false;
        await registry.restart(previous);
        await until(() => current().lifecycle === 'ready' && current().owner.runtimeGeneration !== previous.runtimeGeneration);
        forward = true;
        w.seedRuntimeSnapshot(snapshot());
        await tick();
      }
      await delay(500);
      const before = { ...counters };
      if (entry === 'navPlanner') {
        const search = d.getElementById('settingsSearchInput');
        search.focus();
        search.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      } else d.querySelector('.project-tasks-back').click();
      await until(() => held.length === 1);
      assert.equal(w.workspaceView(), 'runtime');
      assert.deepEqual(counters, before);
      const frame = held.shift();
      assert.equal(frame.owner.runtimeGeneration, current().owner.runtimeGeneration);
      assert.equal(w.observeRuntimeFrame(frame), true);
      w.refreshRuntimeViews();
      await delay(550);
      assert.deepEqual(counters, before, entry + ' feedback, replaced=' + replace);
    }
    const count = counters.queries;
    await w.focusRuntimeById(current().conversationId);
    await until(() => counters.queries > count);
  } finally {
    forward = false;
    processes.unsubscribe(track);
    w.fetch = fallback;
    await registry.dispose();
  }
};
