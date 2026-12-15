'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const ROOT = path.resolve(__dirname, '..');
;(async () => {
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
for (const key of ['document', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'localStorage', 'window']) globalThis[key] = w[key];
w.eval(bundle(path.join(ROOT, 'public/ui-language.js')).code);
const q = selector => w.document.querySelector(selector);
const staticText = q('#navNew .ni-label');
const project = q('.projects');
const message = w.document.createElement('p');
message.textContent = 'Save';
w.document.body.append(message);
const button = w.document.createElement('button');
button.textContent = '发送';
w.document.body.append(button);
const releaseText = w.registerUiText(button, '发送', 'Send');
const releaseAria = w.registerUiAttribute(button, 'aria-label', '发送消息', 'Send message');
const releaseTitle = w.registerUiAttribute(button, 'title', '发送', 'Send');
const check = (label, run) => { run(); console.log('ok - ' + label); };
check('static markers update only known UI leaves', () => {
  assert.equal(staticText.textContent, '新对话');
  assert.equal(message.textContent, 'Save');
  assert.equal(q('#navSearch').getAttribute('aria-label'), '搜索会话');
});
w.setUiLanguage('en');
check('English updates text, title, aria and placeholder', () => {
  assert.equal(staticText.textContent, 'New chat');
  assert.equal(q('#navSearch').getAttribute('aria-label'), 'Search sessions');
  assert.equal(q('#input').placeholder, 'Describe a task, or type / to browse commands…');
  assert.equal(button.textContent, 'Send');
  assert.equal(button.getAttribute('aria-label'), 'Send message');
  assert.equal(button.title, 'Send');
  assert.equal(message.textContent, 'Save');
});
w.setUiLanguage('zh-CN');
check('round trip and same-value set are stable', () => {
  assert.equal(staticText.textContent, '新对话');
  assert.equal(button.textContent, '发送');
  const before = button.textContent;
  assert.equal(w.setUiLanguage('zh-CN'), true);
  assert.equal(button.textContent, before);
});
check('send gesture preference does not translate user content', () => {
  assert.equal(w.setComposerSendKey('ctrl-enter'), true);
  assert.equal(w.getComposerSendKey(), 'ctrl-enter');
  assert.equal(w.shouldSendOnEnter({ key: 'Enter', ctrlKey: true }), true);
  assert.equal(Boolean(w.shouldSendOnEnter({ key: 'Enter' })), false);
  assert.equal(w.shouldSendOnEnter({ key: 'Enter', ctrlKey: true, isComposing: true }), false);
});
const { setUiLanguage } = await import('../public/ui-language.js');
const { createToolApprovalRow } = await import('../public/tool-approval-settings.js');
let approvalEnabled = true;
let failNextApprovalRead = false;
let failNextApprovalSave = false;
let holdNextApprovalSave = false;
let releaseApprovalSave = null;
const approvalStatus = [];
const approvalWrites = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  assert.equal(url, '/api/approvals/settings');
  if (options.method === 'PUT') {
    const body = JSON.parse(options.body);
    approvalWrites.push(body);
    if (failNextApprovalSave) {
      failNextApprovalSave = false;
      return Response.json({
        ok: false, code: 'approval_settings_unavailable', error: '工具审批设置未能保存，请重试。',
      }, { status: 503 });
    }
    if (holdNextApprovalSave) {
      holdNextApprovalSave = false;
      return await new Promise(resolve => {
        releaseApprovalSave = () => {
          approvalEnabled = body.enabled;
          resolve(Response.json({ ok: true, enabled: approvalEnabled }));
        };
      });
    }
    approvalEnabled = body.enabled;
  } else if (failNextApprovalRead) {
    failNextApprovalRead = false;
    return Response.json({
      ok: false, code: 'approval_settings_unavailable', resetAvailable: true,
      error: '工具审批设置不可用。可以重置为关闭后重试。',
    }, { status: 503 });
  }
  return Response.json({ ok: true, enabled: approvalEnabled });
};
const flush = async () => { for (let index = 0; index < 8; index++) await new Promise(resolve => setImmediate(resolve)); };
const approvalRow = createToolApprovalRow({ setStatus: (text, kind) => approvalStatus.push({ text, kind }) });
w.document.body.append(approvalRow.row);
const approvalToggle = approvalRow.row.querySelector('[role="switch"]');
const approvalLabel = approvalRow.row.querySelector('.settings-row-title > span');
const approvalDetail = approvalRow.row.querySelector('.settings-row-detail');
const approvalReset = approvalRow.row.querySelector('button.btn');
for (let index = 0; approvalToggle.disabled && index < 20; index++) await flush();
check('tool approval renders its Chinese label, explanation and accessible name', () => {
  assert.equal(approvalLabel.textContent, '执行工具前确认');
  assert.match(approvalDetail.textContent, /bash、write、edit/);
  assert.equal(approvalToggle.getAttribute('aria-label'), '执行工具前确认');
  assert.equal(approvalToggle.getAttribute('aria-checked'), 'true');
  assert.equal(approvalReset.hidden, true);
});
setUiLanguage('en');
check('tool approval switches label, explanation and accessible name to English', () => {
  assert.equal(approvalLabel.textContent, 'Confirm before running tools');
  assert.match(approvalDetail.textContent, /Ask before running tools/);
  assert.equal(approvalToggle.getAttribute('aria-label'), 'Confirm before running tools');
});
failNextApprovalSave = true;
approvalToggle.click();
for (let index = 0; approvalToggle.disabled && index < 20; index++) await flush();
check('tool approval save errors are localized and expose the recovery button', () => {
  assert.match(approvalDetail.textContent, /Could not save/);
  assert.equal(approvalReset.textContent, 'Reset to off');
  assert.equal(approvalReset.hidden, false);
  assert.equal(approvalToggle.disabled, false);
  assert.equal(approvalToggle.getAttribute('aria-checked'), 'true');
  assert.deepEqual(approvalStatus.at(-1), {
    text: 'Could not save tool approval settings. Try again.', kind: 'error',
  });
});
setUiLanguage('zh-CN');
check('tool approval save error, recovery button and status translate back to Chinese', () => {
  assert.match(approvalDetail.textContent, /设置未能保存/);
  assert.equal(approvalReset.textContent, '重置为关闭');
  assert.equal(approvalToggle.getAttribute('aria-label'), '执行工具前确认');
  assert.deepEqual(approvalStatus.at(-1), { text: '工具审批设置未能保存，请重试。', kind: 'error' });
});
approvalToggle.click();
for (let index = 0; approvalToggle.disabled && index < 20; index++) await flush();
check('known tool approval state can retry a failed toggle and accept the confirmed result', () => {
  assert.deepEqual(approvalWrites.slice(0, 2), [{ enabled: false }, { enabled: false }]);
  assert.equal(approvalEnabled, false);
  assert.equal(approvalToggle.disabled, false);
  assert.equal(approvalToggle.getAttribute('aria-checked'), 'false');
  assert.equal(approvalReset.hidden, true);
  assert.deepEqual(approvalStatus.at(-1), { text: '已关闭执行前工具确认。', kind: '' });
});
approvalReset.click();
for (let index = 0; approvalToggle.disabled && index < 20; index++) await flush();
setUiLanguage('en');
check('successful reset status and detail stay localized after language changes', () => {
  assert.equal(approvalEnabled, false);
  assert.equal(approvalToggle.getAttribute('aria-checked'), 'false');
  assert.equal(approvalReset.hidden, true);
  assert.match(approvalDetail.textContent, /Ask before running tools/);
  assert.deepEqual(approvalStatus.at(-1), { text: 'Tool confirmation is off.', kind: '' });
});
approvalRow.dispose();
setUiLanguage('zh-CN');

failNextApprovalRead = true;
approvalEnabled = true;
approvalWrites.length = 0;
const unreadableApproval = createToolApprovalRow({ setStatus: (text, kind) => approvalStatus.push({ text, kind }) });
w.document.body.append(unreadableApproval.row);
const unreadableToggle = unreadableApproval.row.querySelector('[role="switch"]');
const unreadableDetail = unreadableApproval.row.querySelector('.settings-row-detail');
const unreadableReset = unreadableApproval.row.querySelector('button.btn');
await flush();
setUiLanguage('en');
check('unreadable tool approval state exposes a localized recovery action and error', () => {
  assert.equal(unreadableToggle.disabled, true);
  assert.match(unreadableDetail.textContent, /Status unavailable/);
  assert.equal(unreadableReset.textContent, 'Reset to off');
  assert.equal(unreadableReset.hidden, false);
  assert.equal(unreadableReset.disabled, false);
  assert.deepEqual(approvalStatus.at(-1), { text: 'Tool approval status is unavailable. Try again.', kind: 'error' });
});
failNextApprovalSave = true;
holdNextApprovalSave = false;
unreadableReset.click();
await flush();
check('GET 503 then reset PUT 503 keeps the unknown switch disabled and reset retryable', () => {
  assert.deepEqual(approvalWrites, [{ enabled: false }]);
  assert.equal(unreadableToggle.disabled, true, 'GET 503 → reset PUT 503 must not unlock an unknown switch');
  assert.equal(unreadableReset.hidden, false);
  assert.equal(unreadableReset.disabled, false);
  assert.match(unreadableDetail.textContent, /Status unavailable/);
  assert.equal(approvalStatus.at(-1).kind, 'error');
});
setUiLanguage('zh-CN');
check('dual failure keeps localized unknown explanation, disabled switch and retry state', () => {
  assert.match(unreadableDetail.textContent, /状态不可读/);
  assert.match(approvalStatus.at(-1).text, /重置失败/);
  assert.equal(unreadableToggle.disabled, true);
  assert.equal(unreadableReset.disabled, false);
});
setUiLanguage('en');
holdNextApprovalSave = true;
unreadableReset.click();
check('reset remains locked and visibly pending while its PUT is unresolved', () => {
  assert.deepEqual(approvalWrites.slice(-2), [{ enabled: false }, { enabled: false }]);
  assert.equal(unreadableToggle.disabled, true);
  assert.equal(unreadableReset.disabled, true);
  assert.match(unreadableDetail.textContent, /resetting/i);
  assert.match(approvalStatus.at(-1).text, /resetting/i);
  assert.equal(approvalStatus.at(-1).kind, '');
});
unreadableReset.click();
check('repeated activation during reset does not issue another PUT', () => {
  assert.equal(approvalWrites.length, 2);
});
setUiLanguage('zh-CN');
check('pending reset details and status follow a Chinese language switch', () => {
  assert.match(unreadableDetail.textContent, /正在重置/);
  assert.match(approvalStatus.at(-1).text, /正在重置/);
});
setUiLanguage('en');
releaseApprovalSave();
await flush();
check('successful retry confirms off, unlocks the switch and hides reset', () => {
  assert.equal(approvalEnabled, false);
  assert.equal(unreadableToggle.disabled, false);
  assert.equal(unreadableToggle.getAttribute('aria-checked'), 'false');
  assert.equal(unreadableReset.hidden, true);
  assert.match(unreadableDetail.textContent, /Ask before running tools/);
  assert.deepEqual(approvalStatus.at(-1), { text: 'Tool confirmation is off.', kind: '' });
});
unreadableToggle.click();
await flush();
check('confirmed switch remains operable after reset succeeds', () => {
  assert.equal(approvalEnabled, true);
  assert.equal(unreadableToggle.getAttribute('aria-checked'), 'true');
  assert.deepEqual(approvalStatus.at(-1), { text: 'Tool confirmation is on.', kind: '' });
});
unreadableApproval.dispose();
globalThis.fetch = originalFetch;
setUiLanguage('zh-CN');
/* Load the actual Runtime conversation view with the same DOM realm used by
 * the shell probe. This catches labels that are created during draw() rather
 * than by the static marker registry. The record title, branch and output are
 * fixture-owned user data and must survive a language round trip unchanged. */
for (const key of ['document', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'localStorage', 'window', 'HTMLElement', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  if (w[key] !== undefined) globalThis[key] = w[key];
}
globalThis.CustomEvent = w.CustomEvent;
const { runtimeStore } = await import('../public/runtime-state.js');
const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
const { resourceText } = await import('../public/runtime-resources.js');
const owner = { backendInstance: 'fixture-backend', projectId: 'fixture-project', repoId: 'fixture-repo', workspaceId: 'fixture-workspace', workspaceEpoch: 'fixture-epoch', conversationId: 'runtime-fixture', runtimeId: 'fixture-runtime', runtimeGeneration: 'fixture-generation', sessionId: 'fixture-session' };
runtimeStore.seed({ backendInstance: 'fixture-backend', items: [{
  conversationId: owner.conversationId,
  workspace: { branch: 'Save', projectId: owner.projectId, workspaceId: owner.workspaceId, workspaceEpoch: owner.workspaceEpoch },
  owner, lifecycle: 'ready', activity: 'idle', attention: false, error: null, stop: null,
}] });
const runtimeHost = w.document.createElement('div');
w.document.body.append(runtimeHost);
const runtimeView = createRuntimeConversation({ host: runtimeHost });
runtimeStore.get(owner.conversationId).text = 'Save';
runtimeView.show(owner.conversationId, { automaticHistory: false, autoResume: false });
const runtimeButton = text => [...runtimeHost.querySelectorAll('button')].find(item => item.textContent.trim() === text);
check('Runtime view renders Chinese labels without translating fixture data', () => {
  assert.equal(runtimeButton('发送')?.textContent.trim(), '发送');
  assert.equal(runtimeHost.querySelector('.rtc-output').textContent, 'Save');
  assert.equal(resourceText({ totalCount: 2 }), '2 个会话正在运行');
});
setUiLanguage('en');
check('Runtime view redraws English controls and keeps user content', () => {
  assert.equal(runtimeButton('Send')?.textContent.trim(), 'Send');
  assert.equal(runtimeHost.querySelector('.rtc-send').getAttribute('aria-label'), 'Send message');
  assert.equal(runtimeHost.querySelector('textarea').placeholder, 'Give the current session a task…');
  assert.equal(runtimeHost.querySelector('.rtc-output').textContent, 'Save');
  assert.equal(resourceText({ totalCount: 2 }), '2 sessions running');
});
setUiLanguage('zh-CN');
check('Runtime language round trip restores Chinese controls', () => {
  assert.equal(runtimeButton('发送')?.textContent.trim(), '发送');
  assert.equal(runtimeHost.querySelector('.rtc-send').getAttribute('aria-label'), '发送消息');
  assert.equal(runtimeHost.querySelector('.rtc-output').textContent, 'Save');
});
runtimeView.dispose();
releaseText(); releaseAria(); releaseTitle(); dom.window.close();
console.log('ui-language: passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
