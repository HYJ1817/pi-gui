/* In-memory editor lifecycle regression. No real files, network or Pi. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
  url: 'http://fixture.invalid/', pretendToBeVisual: true,
});
for (const key of ['window', 'document', 'localStorage', 'sessionStorage', 'CustomEvent', 'MutationObserver']) {
  global[key] = key === 'window' ? dom.window : dom.window[key];
}
global.requestAnimationFrame = fn => setTimeout(fn, 0);
global.cancelAnimationFrame = clearTimeout;
global.getComputedStyle = dom.window.getComputedStyle;
global.ResizeObserver = class { observe() {} disconnect() {} };
global.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
global.window.matchMedia = global.matchMedia;

const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const button = (root, text) => [...root.querySelectorAll('button')].find(node => node.textContent === text);

(async () => {
  const calls = { open: [], metadata: [], save: [] };
  let disk = { content: 'disk-a', revision: 'rev-a', fileId: 'file-a' };
  let saveResult = { ok: true, file: { path: 'note.md', fileId: 'file-a', bytes: 6 } };
  let metadataFailure = false;
  let openFailure = false;
  global.fetch = async (url, options = {}) => {
    const route = String(url);
    if (route === '/api/files/edit') {
      const body = JSON.parse(options.body); calls.open.push(body);
      if (openFailure) return response({ ok: false, code: 'edit_unavailable', error: 'read failed' }, 503);
      return response({ ok: true, content: disk.content, revision: disk.revision, maxBytes: 1024,
        file: { path: 'note.md', fileId: disk.fileId, bytes: Buffer.byteLength(disk.content) } });
    }
    if (route.startsWith('/api/files/metadata?')) {
      calls.metadata.push({ url: route, options });
      if (metadataFailure) return response({ ok: false, code: 'workspace_unavailable', error: 'metadata failed' }, 503);
      return response({ ok: true, file: { path: 'note.md', name: 'note.md', fileId: disk.fileId,
        bytes: Buffer.byteLength(disk.content), editWorkspace: { id: 'workspace-a', generation: '1' } } });
    }
    if (route === '/api/files/save') {
      const body = JSON.parse(options.body); calls.save.push(body);
      return response(saveResult);
    }
    throw new Error('unexpected fetch ' + route);
  };

  const { S } = await import('../public/state.js');
  S.legacyOwner = null;
  const { openFileEditor } = await import('../public/file-preview/editor.js');
  let current = true;
  const owned = [];
  const ctx = {
    request: { path: 'note.md', cwd: 'C:/fixture', conversationId: null },
    resources: { isCurrent: () => current, own: fn => owned.push(fn) },
    error: error => { throw new Error(String(error)); },
  };
  const metadata = { fileId: 'file-a', editWorkspace: { id: 'workspace-a', generation: '1' } };

  await openFileEditor(ctx, metadata);
  await tick();
  assert.equal(calls.open[0].workspace, 'workspace-a');
  assert.equal(calls.open[0].generation, '1');
  assert.equal(calls.open[0].fileId, 'file-a');
  const firstEditor = document.getElementById('fileEditorContent');
  assert.equal(firstEditor.value, 'disk-a');
  firstEditor.value = 'discarded draft';
  firstEditor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button(document.getElementById('modalCard'), '关闭').click();
  await tick();
  button(document.getElementById('confirmCard'), '放弃更改').click();
  await tick();
  assert.equal(document.getElementById('modal').hidden, true);

  await openFileEditor(ctx, metadata);
  await tick();
  assert.equal(document.getElementById('fileEditorContent').value, 'disk-a', 'discarded draft must not reappear');
  document.getElementById('fileEditorContent').value = 'draft before conflict';
  document.getElementById('fileEditorContent').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  saveResult = { ok: false, code: 'edit_conflict', error: 'conflict' };
  button(document.getElementById('modalCard'), '保存').click();
  await tick();
  button(document.getElementById('confirmCard'), '保存文件').click();
  await tick();
  const saveEditor = document.getElementById('fileEditorContent');
  const reload = document.querySelector('.fp-editor-reload');
  assert.equal(reload.hidden, false, 'conflict exposes a reload action');
  assert.equal(document.querySelector('.fp-file-editor button.primary').disabled, true, 'conflict locks overwrite');
  assert.equal(saveEditor.value, 'draft before conflict', 'conflict keeps the draft visible');
  assert.equal(saveEditor.readOnly, true, 'a save conflict immediately locks editing');
  assert.equal(saveEditor.disabled, false, 'the locked draft can be selected for copying');
  saveEditor.select();
  assert.equal(saveEditor.value.slice(saveEditor.selectionStart, saveEditor.selectionEnd), 'draft before conflict');
  saveEditor.value = 'disk-a';
  saveEditor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(saveEditor.value, 'draft before conflict', 'input after a failed save cannot clear the draft');

  disk = { content: 'disk-after-conflict', revision: 'rev-after-conflict', fileId: 'file-after-conflict' };
  reload.click();
  await tick();
  button(document.getElementById('confirmCard'), '载入磁盘版本').click();
  await tick(); await tick();
  assert.equal(saveEditor.value, 'disk-after-conflict');
  assert.equal(saveEditor.readOnly, false, 'successful reload after a save conflict enables editing');
  assert.equal(reload.hidden, true);
  assert.equal(document.querySelector('.fp-file-editor button.primary').disabled, false);
  assert.equal(calls.metadata.length, 1, 'reload re-reads current metadata');
  assert.equal(calls.open.at(-1).fileId, 'file-after-conflict', 'reload reopens with the current file identity');

  saveResult = { ok: true, file: { path: 'note.md', fileId: 'file-after-conflict', bytes: 3 } };
  saveEditor.value = 'new'; saveEditor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button(document.getElementById('modalCard'), '保存').click();
  await tick(); button(document.getElementById('confirmCard'), '保存文件').click();
  await tick();
  assert.equal(calls.save.at(-1).workspace, 'workspace-a');
  assert.equal(calls.save.at(-1).generation, '1');
  assert.equal(calls.save.at(-1).fileId, 'file-after-conflict');
  assert.equal(document.getElementById('modal').hidden, true);

  const scopedContext = conversationId => {
    let active = true;
    const resources = [];
    return {
      request: { ...ctx.request, conversationId },
      resources: { isCurrent: () => active, own: fn => resources.push(fn) },
      error: error => { throw new Error(String(error)); },
      dispose() { active = false; for (const dispose of resources) dispose(); },
    };
  };
  disk = { content: 'before external change', revision: 'rev-before-external', fileId: 'file-before-external' };
  const ownerA = scopedContext('session-a');
  await openFileEditor(ownerA, { ...metadata, fileId: disk.fileId }); await tick();
  const draftA = document.getElementById('fileEditorContent');
  draftA.value = 'A draft that must remain copyable'; draftA.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  ownerA.dispose();
  assert.equal(document.getElementById('modal').hidden, true, 'disposing the editor closes its owned modal');

  disk = { content: 'changed on disk', revision: 'rev-after-external', fileId: 'file-after-external' };
  const ownerAAgain = scopedContext('session-a');
  await openFileEditor(ownerAAgain, { ...metadata, fileId: disk.fileId }); await tick();
  const recoveredDraft = document.getElementById('fileEditorContent');
  assert.equal(recoveredDraft.value, 'A draft that must remain copyable', 'file identity changes do not orphan the old draft');
  assert.equal(recoveredDraft.readOnly, true, 'a recovered draft is read-only after the underlying file identity changes');
  assert.equal(document.querySelector('.fp-editor-reload').hidden, false, 'changed identity requires explicit reload');
  assert.equal(button(document.getElementById('modalCard'), '保存').disabled, true, 'old file identity cannot overwrite the replacement');

  recoveredDraft.value = 'before external change';
  recoveredDraft.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(recoveredDraft.value, 'A draft that must remain copyable', 'input events cannot mutate a locked conflict draft');
  assert.equal(button(document.getElementById('modalCard'), '保存').disabled, true, 'a synthetic input event cannot unlock a conflict draft');
  ownerAAgain.dispose();

  const ownerAThird = scopedContext('session-a');
  await openFileEditor(ownerAThird, { ...metadata, fileId: disk.fileId }); await tick();
  const thirdRecovery = document.getElementById('fileEditorContent');
  assert.equal(thirdRecovery.value, 'A draft that must remain copyable', 'the original draft survives repeated A→B→A returns');
  assert.equal(thirdRecovery.readOnly, true, 'repeated returns retain the conflict lock');
  assert.equal(button(document.getElementById('modalCard'), '保存').disabled, true, 'repeated returns cannot write through the stale identity');
  button(document.getElementById('modalCard'), '载入磁盘版本').click(); await tick();
  button(document.getElementById('confirmCard'), '载入磁盘版本').click(); await tick(); await tick();
  assert.equal(thirdRecovery.value, 'changed on disk');
  assert.equal(thirdRecovery.readOnly, false, 'a successful confirmed disk reload unlocks editing');
  button(document.getElementById('modalCard'), '关闭').click(); await tick();

  const previousDisk = disk;
  disk = { content: 'same bytes before replacement', revision: 'revision-before', fileId: 'identity-before' };
  const identityA = scopedContext('identity-a');
  await openFileEditor(identityA, { ...metadata, fileId: disk.fileId }); await tick();
  const originalIdentityDraft = 'A draft must survive an identical-byte replacement';
  const identityEditor = document.getElementById('fileEditorContent');
  identityEditor.value = originalIdentityDraft;
  identityEditor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  identityA.dispose();

  /* B becomes current while A is suspended. Replacing A with an identical
   * byte sequence must still change its identity and keep A's saved draft
   * locked on each return. */
  async function switchThroughB() {
    const identityB = scopedContext('identity-b');
    const pending = openFileEditor(identityB, { ...metadata, editWorkspace: { id: 'workspace-b', generation: '1' } });
    await tick();
    assert.equal(document.getElementById('fileEditorContent'), null, 'B cannot view the suspended A editor');
    button(document.getElementById('confirmCard'), '返回').click();
    await pending;
    identityB.dispose();
  }
  await switchThroughB();
  disk = { ...disk, revision: 'revision-after', fileId: 'identity-after' };
  const identityAFirstReturn = scopedContext('identity-a');
  await openFileEditor(identityAFirstReturn, { ...metadata, fileId: disk.fileId }); await tick();
  const firstLockedDraft = document.getElementById('fileEditorContent');
  const firstReload = document.querySelector('.fp-editor-reload');
  const firstSave = button(document.getElementById('modalCard'), '保存');
  assert.equal(firstLockedDraft.value, originalIdentityDraft, 'identical bytes with a new file identity retain A draft');
  assert.equal(firstLockedDraft.readOnly, true, 'the first return is read-only after identity replacement');
  assert.equal(firstReload.hidden, false, 'the first return offers an explicit disk reload');
  assert.equal(firstSave.disabled, true, 'the first return cannot save against the new identity');
  firstLockedDraft.value = 'same bytes before replacement';
  firstLockedDraft.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(firstLockedDraft.value, originalIdentityDraft, 'input cannot replace or clear the locked draft');
  assert.equal(firstSave.disabled, true, 'input cannot unlock a conflict draft');
  const savesBeforeLockedAttempt = calls.save.length;
  firstSave.click(); await tick();
  assert.equal(calls.save.length, savesBeforeLockedAttempt, 'a locked draft cannot reach the save endpoint');
  identityAFirstReturn.dispose();

  await switchThroughB();
  const identityASecondReturn = scopedContext('identity-a');
  await openFileEditor(identityASecondReturn, { ...metadata, fileId: disk.fileId }); await tick();
  const secondLockedDraft = document.getElementById('fileEditorContent');
  const secondReload = document.querySelector('.fp-editor-reload');
  const secondSave = button(document.getElementById('modalCard'), '保存');
  assert.equal(secondLockedDraft.value, originalIdentityDraft, 'a second A→B→A return restores the original draft');
  assert.equal(secondLockedDraft.readOnly, true, 'conflict lock survives a second A→B→A return');
  assert.equal(secondReload.hidden, false, 'conflict reload remains available on the second return');
  assert.equal(secondSave.disabled, true, 'stale identity remains unsavable on the second return');

  for (const failure of ['metadata', 'disk read']) {
    metadataFailure = failure === 'metadata';
    openFailure = failure === 'disk read';
    secondReload.click(); await tick();
    button(document.getElementById('confirmCard'), '载入磁盘版本').click(); await tick(); await tick();
    assert.equal(document.querySelector('.fp-editor-status').dataset.tone, 'error');
    assert.equal(secondLockedDraft.value, originalIdentityDraft, `${failure} failure preserves the original draft`);
    assert.equal(secondLockedDraft.readOnly, true, `${failure} failure keeps the editor locked`);
    assert.equal(secondLockedDraft.disabled, false, `${failure} failure leaves the draft selectable`);
    secondLockedDraft.select();
    assert.equal(secondLockedDraft.value.slice(secondLockedDraft.selectionStart, secondLockedDraft.selectionEnd), originalIdentityDraft);
    assert.equal(secondReload.hidden, false, `${failure} failure retains the reload retry`);
    assert.equal(secondSave.disabled, true, `${failure} failure cannot enable stale save`);
  }
  openFailure = false;
  disk = { content: 'successfully reloaded disk bytes', revision: 'reload-revision', fileId: 'reload-file-id' };
  secondReload.click(); await tick();
  button(document.getElementById('confirmCard'), '载入磁盘版本').click(); await tick(); await tick();
  assert.equal(secondLockedDraft.value, disk.content, 'successful re-read replaces the stale draft with disk content');
  assert.equal(secondLockedDraft.readOnly, false, 'successful re-read makes the editor editable');
  assert.equal(secondReload.hidden, true, 'successful re-read clears the conflict action');
  assert.equal(secondSave.disabled, false, 'successful re-read enables save for the new identity');
  identityASecondReturn.dispose();
  disk = previousDisk;

  // Wire up the real panel + editor: a metadata probe can observe a completed
  // disk replacement before the initiating save's response reaches the UI.
  const { mountFilesPanel } = await import('../public/files-panel.js');
  const host = document.createElement('section');
  document.getElementById('rightPane').append(host);
  host.getBoundingClientRect = () => ({ width: 1000, height: 700 });
  const disposers = [];
  const workspace = metadata.editWorkspace;
  const file = () => ({ path: 'watched.txt', name: 'watched.txt', editWorkspace: workspace,
    bytes: Buffer.byteLength(disk.content), fileId: disk.fileId });
  let failureCode = null;
  const probes = [];
  const until = async predicate => {
    for (let i = 0; i < 100; i++) { if (predicate()) return; await tick(); }
    assert.fail('timed out waiting for the watched editor');
  };
  const panel = mountFilesPanel(host, {
    isCurrent: () => true, isVisible: () => true,
    onDispose: fn => disposers.push(fn), onVisibility: () => () => {},
  }, {
    getIdentity: () => ({ cwd: 'C:/fixture', sessionId: 'watch', conversationId: null }),
    transport: {
      async list() { return { ok: true, workspace, entries: [{ path: 'watched.txt', name: 'watched.txt', type: 'file' }] }; },
      async metadata(path, conversation, options) {
        if (options?.fileId) probes.push(options.fileId);
        return failureCode ? { ok: false, code: failureCode } : { ok: true, file: file() };
      },
      async content() { return { ok: true, bytes: new TextEncoder().encode(disk.content) }; },
    },
  });
  const edit = async value => {
    await until(() => host.querySelector('.fp-file-edit'));
    host.querySelector('.fp-file-edit').click();
    await until(() => document.getElementById('fileEditorContent'));
    const input = document.getElementById('fileEditorContent');
    assert.equal(input.value, disk.content);
    assert.equal(input.readOnly, false);
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    return input;
  };
  const probe = async () => {
    window.dispatchEvent(new window.Event('focus'));
    await until(() => host.querySelector('.files-preview [role="alert"]'));
    assert.equal(host.querySelector('.fp-file-menu,.fp-file-edit,.files-preview-open,.fp-text-source'), null);
    assert.equal(document.getElementById('modal').hidden, false, 'a file probe does not discard a live editor');
  };
  const modalButton = text => button(document.getElementById('modalCard'), text);
  const confirmButton = text => button(document.getElementById('confirmCard'), text);
  try {
    await until(() => host.querySelector('.files-entry'));
    await panel.open({ path: 'watched.txt', cwd: 'C:/fixture', conversationId: null });
    await edit('saved before acknowledgement');
    let acknowledge;
    saveResult = new Promise(resolve => { acknowledge = resolve; });
    const priorSaves = calls.save.length;
    modalButton('保存').click(); await tick(); confirmButton('保存文件').click();
    await until(() => calls.save.length === priorSaves + 1);
    disk = { content: calls.save.at(-1).content, revision: 'saved', fileId: 'new-object' };
    await probe();
    assert.equal(button(host.querySelector('.files-preview'), '重新打开').disabled, true, 'reopen waits for a pending save');
    acknowledge({ ok: true, file: file() });
    await until(() => host.querySelector('.files-preview').textContent.includes(disk.content));
    assert.equal(document.getElementById('modal').hidden, true);
    window.dispatchEvent(new window.Event('focus')); await tick();
    assert.equal(probes.at(-1), disk.fileId, 'the replacement preview watches the acknowledged object');

    const dirty = await edit('keep this draft');
    disk = { content: 'edited outside', revision: 'outside', fileId: 'outside-object' };
    await probe();
    const reopen = button(host.querySelector('.files-preview'), '重新打开');
    assert.equal(reopen.disabled, true);
    reopen.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick();
    assert.equal(document.getElementById('fileEditorContent'), dirty);
    assert.equal(dirty.value, 'keep this draft');
    assert.equal(dirty.readOnly, true);
    modalButton('关闭').click(); await tick(); confirmButton('继续编辑').click(); await tick();
    assert.equal(reopen.disabled, true);
    modalButton('关闭').click(); await tick(); confirmButton('放弃更改').click(); await tick();
    assert.equal(reopen.disabled, false);
    reopen.click();
    await until(() => host.querySelector('.files-preview').textContent.includes(disk.content));
    assert.equal(calls.save.length, priorSaves + 1);

    const pending = await edit('copy this unsaved text');
    modalButton('保存').click(); await tick();
    failureCode = 'file_missing';
    await probe();
    assert.equal(document.getElementById('confirmLayer').hidden, true);
    assert.equal(document.getElementById('fileEditorContent'), pending);
    assert.equal(pending.readOnly, true);
    assert.equal(pending.disabled, false);
    pending.select();
    assert.equal(pending.value.slice(pending.selectionStart, pending.selectionEnd), 'copy this unsaved text');
    assert.equal(modalButton('保存').disabled, true);
    assert.equal(calls.save.length, priorSaves + 1);
    modalButton('关闭').click(); await tick(); confirmButton('放弃更改').click(); await tick();
    assert.equal(document.getElementById('modal').hidden, true);

    failureCode = null;
    host.querySelector('.files-entry').click();
    await edit('draft belongs to this workspace');
    failureCode = 'stale_workspace';
    window.dispatchEvent(new window.Event('focus'));
    await until(() => document.getElementById('modal').hidden);
    assert.equal(document.getElementById('fileEditorContent'), null, 'workspace loss also retires the editor');
    assert.equal(host.querySelector('.fp-file-menu,.fp-file-edit,.files-preview-open'), null);
    // Return with the original binding to explicitly discard its in-memory draft.
    failureCode = null;
    host.querySelector('.files-entry').click();
    await until(() => host.querySelector('.fp-file-edit'));
    host.querySelector('.fp-file-edit').click();
    await until(() => document.getElementById('fileEditorContent'));
    assert.equal(document.getElementById('fileEditorContent').value, 'draft belongs to this workspace');
    modalButton('关闭').click(); await tick(); confirmButton('放弃更改').click(); await tick();
  } finally {
    for (const dispose of disposers.reverse()) dispose();
    host.remove();
    disk = previousDisk;
  }

  const ownerB = scopedContext('session-b');
  await openFileEditor(ownerB, { ...metadata, editWorkspace: { id: 'workspace-b', generation: '1' }, fileId: disk.fileId }); await tick();
  assert.equal(document.getElementById('fileEditorContent').value, 'changed on disk', 'same path in another session never inherits A content');
  document.getElementById('fileEditorContent').value = 'pending confirmation must be dismissed';
  document.getElementById('fileEditorContent').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  button(document.getElementById('modalCard'), '保存').click(); await tick();
  assert.equal(document.getElementById('confirmLayer').hidden, false);
  ownerB.dispose(); await tick();
  assert.equal(document.getElementById('confirmLayer').hidden, true, 'workspace disposal dismisses the editor confirmation');
  assert.equal(document.getElementById('modal').hidden, true);
  assert.equal(document.getElementById('fileEditorContent'), null);

  current = false;
  for (const dispose of owned) dispose();
  dom.window.close();
  console.log('file-preview-editor: passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
  dom.window.close();
});
