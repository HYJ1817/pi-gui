'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { selectionFor, selectionOf, validExecution } = require('../server/agent-platform/catalog.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');

test('native chat selection records all tools and full permissions, while review remains isolated', () => {
  for (const agent of ['codex', 'claude', 'gemini', 'opencode']) {
    const model = agent === 'opencode' ? 'native/default' : 'shared';
    const selection = selectionFor(agent, model, 'full');
    assert.equal(selection.permission, 'full');
    assert.deepEqual(selection.tools, ['*']);
    assert.deepEqual(selectionOf({ model, selection }), selection);
    assert(validExecution({ ...selection, context: 'resume' }));
    assert.equal(selectionFor(agent, model).permission, 'isolated');
  }
});

for (const nativeFirst of [false, true]) test('native project lease preserves real cwd and permits ' +
  (nativeFirst ? 'native → ordinary' : 'ordinary → native') + ' concurrency', async () => {
  const root = testTemp('pi-native-lease-');
  const cwd = path.join(root, 'project'), dataDir = path.join(root, 'data');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'fixture project instructions');
  const registry = createRuntimeRegistry({ dataDir, sharedAdmission: async () => () => true,
    resolveWorkspace: async () => ({ projectId: 'project', workspaceId: 'project-project', workspaceEpoch: 'epoch',
      repoId: 'repo', root: cwd, cwd, branch: '' }),
    factory: async () => ({ start() {}, getState: () => ({}), dispose() {} }) });
  const cleanup = ({ instanceId }) => ({ instanceId, cleanup: 'confirmed', exited: true });
  try {
    let a;
    if (nativeFirst) a = await registry.reserveExternal({ id: 'native-a', cwd, shared: true, cleanup });
    await registry.start({ id: 'ordinary' });
    a ??= await registry.reserveExternal({ id: 'native-a', cwd, shared: true, cleanup });
    const b = await registry.reserveExternal({ id: 'native-b', cwd, shared: true, cleanup });
    a.assertCurrent(); b.assertCurrent();
    await assert.rejects(registry.reserveExternal({ id: 'exclusive', cwd, cleanup }), { code: 'workspace_in_use' });
    await a.release(); b.assertCurrent();
    await b.release();
    assert.equal(fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8'), 'fixture project instructions');
  } finally { await registry.dispose(); }
});

test('native profile disposal proves its temporary wrapper was removed while preserving the exact project', async () => {
  const { createExternalProfile } = require('../server/agents/external-profile.js');
  const { createHash } = require('node:crypto');
  const root = testTemp('pi-native-disposal-');
  const cwd = path.join(root, 'project'), dataDir = path.join(root, 'data');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'work.txt'), 'keep');
  const registry = createRuntimeRegistry({ dataDir });
  const profile = createExternalProfile({ temp: root, cwd, fullAccess: true, agent: 'claude', model: 'native/default',
    digest: createHash('sha256').update('fixture').digest('hex'),
    entry: { identity: 'fixture-entry' }, permitted: () => true,
    createStorePermissions: () => ({ check: () => true }) });
  const cleanup = ({ instanceId }) => ({ instanceId, cleanup: 'confirmed', exited: true });
  cleanup.disposeTemporary = () => profile.dispose();
  try {
    const lease = await registry.reserveExternal({ id: 'native-profile', cwd, shared: true, cleanup });
    await lease.release();
    assert.equal(fs.existsSync(profile.root), false);
    assert.equal(fs.readFileSync(path.join(cwd, 'work.txt'), 'utf8'), 'keep');
    assert.equal(registry.inUseOverlapping(cwd), false);
  } finally { await registry.dispose(); }
});
