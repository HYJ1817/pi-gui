/* Offline contract test for the session delivery projection.
 * All responses are bounded fixtures. There is no Git process, Pi, network,
 * Planner write, clipboard write or real workspace in this test. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

(async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  });
  const { window } = dom;
  Object.assign(global, {
    document: window.document, window, localStorage: window.localStorage,
    sessionStorage: window.sessionStorage, CustomEvent: window.CustomEvent,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
  });
  const calls = [];
  const json = value => ({ ok: true, json: async () => value });
  const owner = {
    backendInstance: 'fixture-backend', projectId: 'fixture-project', repoId: 'fixture-repo',
    workspaceId: 'fixture-workspace', workspaceEpoch: 'fixture-epoch',
    conversationId: 'fixture-conversation', runtimeId: 'fixture-runtime',
    runtimeGeneration: 'fixture-generation', sessionId: 'fixture-native',
  };
  const workspace = { ...owner, cwd: 'C:/fixture' };
  let active = true;
  window.fetch = async (url, init = {}) => {
    calls.push(String(url));
    if (String(url) === '/api/git/status') return json({
      ok: true, isRepo: true, truncated: false, sessionEditCount: 2,
      files: [
        { path: 'src/one.js', status: 'M', staged: false, untracked: false, sessionEdited: true },
        { path: 'README.md', status: 'A', staged: true, untracked: false, sessionEdited: false },
        { path: 'new.txt', status: '??', staged: false, untracked: true, sessionEdited: true },
      ],
    });
    if (String(url).startsWith('/api/plans/relations?')) return json({
      ok: true, hasProject: true, sessionId: 'fixture-native', truncated: false,
      matches: [{ planId: 'plan-fixture', taskId: 'task-fixture', attempt: 2 }],
    });
    if (String(url) === '/api/plans/plan-fixture') return json({
      ok: true, plan: {
        id: 'plan-fixture',
        persistenceIssue: null,
        tasks: [{
          id: 'task-fixture', title: '核对交付状态',
          attempts: [
            { attempt: 1, sessionId: 'old-native', verificationResult: { status: 'passed' }, review: { status: 'accepted' } },
            { attempt: 2, sessionId: 'fixture-native', verificationResult: { status: 'passed' }, review: { status: 'needs_changes' } },
          ],
        }],
      },
    });
    throw new Error('unexpected route ' + String(url) + ' ' + JSON.stringify(init));
  };
  global.fetch = window.fetch;

  const { setGitConversationScope } = await import('../public/api.js');
  setGitConversationScope('fixture-conversation');
  const { showSessionDelivery } = await import('../public/session-delivery.js');
  const host = document.createElement('div');
  const context = {
    conversationId: 'fixture-conversation', nativeSessionId: 'fixture-native',
    owner, workspace, pullRequestUrl: 'https://github.com/HYJ1817/pi-gui/pull/123',
  };
  const query = async body => {
    if (body) {
      assert.equal(body.conversationId, 'fixture-conversation');
      assert.equal(body.owner.sessionId, 'fixture-native');
    }
    return {
      ok: true, owner, target: { conversationId: 'fixture-conversation', workspaceId: 'fixture-workspace', workspaceEpoch: 'fixture-epoch' },
      fileCount: 2, operationCount: 3, evidenceComplete: true, attributionGap: false, expired: false,
      activeWriter: false, capture: { enabled: true },
    };
  };
  await showSessionDelivery(host, context, query, () => active);
  const text = host.textContent;
  assert.match(text, /2 个文件 · 3 项操作/);
  assert.match(text, /已暂存 1 · 未跟踪 1/);
  assert.match(text, /HYJ1817\/pi-gui #123/);
  assert.match(text, /通过/);
  assert.match(text, /需修改/);
  assert.match(text, /未知/);
  assert.ok(calls.some(value => value.startsWith('/api/plans/relations?sessionId=fixture-native')));
  assert.ok(calls.includes('/api/plans/plan-fixture'));
  assert.equal(host.querySelectorAll('[data-tone="error"]').length, 0);

  const staleHost = document.createElement('div');
  active = false;
  await showSessionDelivery(staleHost, context, query, () => active);
  assert.match(staleHost.textContent, /读取中/);
  dom.window.close();
  console.log('Session delivery: 14/14; failed=0; skipped=0');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
