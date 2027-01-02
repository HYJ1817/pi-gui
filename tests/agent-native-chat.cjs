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

test('Planner runs native tasks with full access, preserving the selected model and literal prompt', () => {
  const { createCodexAdapter } = require('../server/agents/codex.js');
  const { createGeminiAdapter } = require('../server/agents/gemini.js');
  const { createClaudeAdapter } = require('../server/agents/claude.js');
  const input = { prompt: '--example @file with spaces', model: 'demo', cwd: 'project path' };
  const codex = createCodexAdapter()._buildArgs(input);
  const claude = createClaudeAdapter()._buildArgs(input);
  const gemini = createGeminiAdapter()._buildArgs(input);
  assert.ok(codex.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(claude.includes('--dangerously-skip-permissions'));
  assert.equal(gemini[gemini.indexOf('--approval-mode') + 1], 'yolo');
  assert.ok(gemini.includes('--sandbox=false'));
  for (const args of [codex, claude, gemini]) {
    assert.ok(args.includes(input.model) && args.includes(input.prompt));
    assert.ok(!args.some(arg => ['workspace-write', 'read-only', 'auto_edit', 'acceptEdits', '--tools'].includes(arg)));
  }
});

test('Windows Planner detects a standalone Claude executable without running it', { skip: process.platform !== 'win32' }, () => {
  const { createClaudeAdapter } = require('../server/agents/claude.js');
  const home = testTemp('pi-native-claude-home-');
  const exe = path.join(home, '.local', 'bin', 'claude.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, 'fixture');
  for (const env of [{ USERPROFILE: home }, { PI_GUI_CLAUDE_EXE: exe }]) {
    const found = createClaudeAdapter({ env }).detect();
    assert.equal(found.available, true);
    assert.equal(found.entry.cmd, fs.realpathSync.native(exe));
    assert.deepEqual(found.entry.baseArgs, []);
  }
  assert.equal(createClaudeAdapter({ env: { USERPROFILE: home, PI_GUI_CLAUDE_EXE: 'relative.exe' } }).detect().available, false);
});

test('Planner binds an explicit Claude prefix to the installed package before switching task cwd', () => {
  const { createClaudeAdapter } = require('../server/agents/claude.js');
  const root = testTemp('pi-native-claude-prefix-');
  const prefix = path.join(root, 'install');
  const pkg = path.join(prefix, 'node_modules', '@anthropic-ai', 'claude-code');
  const detect = location => createClaudeAdapter({ env: { PI_GUI_CLAUDE_PREFIX: location } }).detect();
  const setBin = claude => fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@anthropic-ai/claude-code', version: '2.1.142', bin: { claude },
  }));
  fs.mkdirSync(pkg, { recursive: true });
  const script = path.join(pkg, 'agent.cjs');
  fs.writeFileSync(script, '// fixture');
  setBin('agent.cjs');
  const found = detect(prefix);
  assert.equal(found.available, true);
  assert.deepEqual(found.entry.baseArgs, [fs.realpathSync.native(script)]);
  const relative = path.relative(process.cwd(), prefix);
  assert.equal(detect(path.isAbsolute(relative) ? 'install' : relative).reason, 'invalid_configuration');
  assert.equal(detect('').available, false);
  fs.writeFileSync(path.join(prefix, 'outside.cjs'), '// outside package');
  setBin('../../../outside.cjs');
  assert.equal(detect(prefix).available, false);
  fs.writeFileSync(path.join(pkg, 'shim.cmd'), 'rem fixture');
  setBin('shim.cmd');
  assert.equal(detect(prefix).available, false);
});
