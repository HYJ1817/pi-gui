/* Project settings UI with offline GET responses from the Classic and scoped contracts. */
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const publicDir = path.resolve(__dirname, '../public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const { code } = bundle(path.join(publicDir, 'project-config.js'));
const conversationId = '22222222-2222-4222-8222-222222222222';
const workspace = { projectId: 'fixture', repoId: 'repo', workspaceId: 'project-fixture',
  workspaceEpoch: 'epoch', cwd: '/fixture/ordinary', root: '/fixture/ordinary', branch: '' };

async function fixture(t, scoped = false) {
  const { defaultConfig, THINKING_LEVELS, LIMITS } = await import('../server/project-config.js');
  const { window: w } = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => w.close());
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.eval(code);
  w.S.hasProject = true;
  w.S.cwd = '/fixture/classic';
  const scope = { conversationId, workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, owner: null };
  if (scoped) {
    w.seedRuntimeSnapshot({ backendInstance: 'fixture', items: [{ conversationId, workspace, kind: 'project',
      title: 'ordinary', titleRevision: 1, revision: 1, lifecycle: 'dormant', activity: 'idle', owner: null }] });
    w.setGitConversationScope(conversationId);
  }
  const cwd = scoped ? workspace.cwd : w.S.cwd;
  const data = { ok: true, hasProject: true, cwd, path: cwd + '/.pi-gui/config.json', exists: false,
    config: defaultConfig(), defaults: defaultConfig(), revision: null, configReadIssue: 'secure_files_unsupported',
    warnings: ['当前平台不支持安全读取项目配置，已使用默认值。请在 Windows 端管理项目设置。'],
    env: { provider: false, model: false, thinking: false }, thinkingLevels: THINKING_LEVELS,
    limits: { instructions: LIMITS.instructions }, ...(scoped ? { scope } : {}) };
  const calls = [];
  w.fetch = async (url, options = {}) => {
    calls.push((options.method || 'GET') + ' ' + url);
    return { ok: true, status: 200, json: async () => structuredClone(data) };
  };
  const card = w.document.getElementById('modalCard');
  const button = label => [...card.querySelectorAll('button')].find(b => b.textContent === label);
  return { w, card, button, data, calls };
}

for (const scoped of [false, true]) {
  test((scoped ? 'Scoped' : 'Classic') + ' unsupported storage shows defaults without creating a draft', async t => {
    const { w, card, button, calls } = await fixture(t, scoped);
    if (scoped) w.setUiLanguage('en');
    await w.openProjectSettings();
    const edits = [...card.querySelectorAll('textarea:enabled:not([readonly]), input:enabled, select:enabled, '
      + '[contenteditable=true], button[aria-haspopup]:enabled, .cfg-cmd-del:enabled, [data-fallback-add]:enabled')];
    assert.equal(edits.length, 0, 'editable project controls');
    assert.match(card.textContent, scoped ? /read.only/i : /只读/);
    assert.match(card.querySelector('[role=status]').textContent, scoped ? /platform.*project configuration.*Windows/i : /当前平台.*项目配置.*Windows/);
    assert.match(card.textContent, scoped ? /defaults/i : /默认值/);
    assert.doesNotMatch(card.textContent, /正在编辑|Editing|secure_files_|config.json/);
    assert.ok(card.querySelector('textarea[readonly]')?.value.includes(scoped ? 'Instructions' : '项目指令'));
    assert.deepEqual([...card.querySelectorAll('button:enabled')].map(b => b.textContent),
      scoped ? ['Copy text', 'Close'] : ['复制内容', '关闭']);
    button(scoped ? 'Close' : '关闭').click();
    assert.ok(w.document.getElementById('modal').hidden);
    assert.deepEqual(calls, ['GET /api/project-config' + (scoped ? '/scoped' : '')]);
  });
}

test('Reopening with a verified revision restores editing, reset and save', async t => {
  const { w, card, button, data } = await fixture(t);
  await w.openProjectSettings();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  delete data.configReadIssue;
  Object.assign(data, { revision: 'verified', warnings: [] });
  await w.openProjectSettings();
  const instructions = card.querySelector('textarea');
  assert.ok(!instructions.readOnly && !instructions.disabled);
  instructions.value = 'edited';
  button('恢复默认').click();
  assert.equal(instructions.value, '');
  assert.equal(button('保存').disabled, false);
});
