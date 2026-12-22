'use strict';
// Surface visibility is not ownership. No real files, Pi, network or geometry
// claims: injected controllers and the real media registry check resource
// ownership, bounded reading state, and object tokens (not native playback).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><body><div id="rightPane"></div><div id="toasts"></div></body>', { url: 'http://fixture.invalid/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'localStorage', 'sessionStorage', 'CustomEvent', 'MutationObserver']) global[key] = key === 'window' ? dom.window : dom.window[key];
global.requestAnimationFrame = fn => setTimeout(fn, 0);
global.cancelAnimationFrame = clearTimeout;
const imports = Promise.all([import('../public/files-panel.js'), import('../public/files-state.js')]);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const until = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await tick(); } throw new Error('surface state timeout'); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const fixtures = [];
let sequence = 0;
async function fixture({ transport = {}, previewMount, width = 1000 } = {}) {
  const [{ mountFilesPanel }] = await imports;
  const id = ++sequence;
  const host = document.createElement('section'); document.getElementById('rightPane').append(host);
  const size = { width };
  host.getBoundingClientRect = () => ({ width: size.width, height: 700 });
  let identity = { cwd: `C:/fixture/surface-${id}`, sessionId: `surface-${id}`, conversationId: null };
  let alive = true, visible = true, valid = true;
  const disposers = [], visibility = new Set();
  const view = {
    isCurrent: () => alive && valid, isVisible: () => alive && visible,
    onDispose(fn) { disposers.push(fn); },
    onVisibility(fn) { visibility.add(fn); return () => visibility.delete(fn); },
    show(next) { visible = next; for (const fn of visibility) fn(next); },
    invalidate(next) { valid = !next; },
    dispose() { if (!alive) return; alive = false; for (const fn of disposers.reverse()) fn(); },
  };
  const calls = { list: [], metadata: [], preview: [] };
  const tokens = new Map();
  const workspace = { id: `workspace-${id}`, generation: '1' };
  const panel = mountFilesPanel(host, view, {
    getIdentity: () => identity, storage: localStorage,
    transport: {
      async metadata(path, conversation, options) { calls.metadata.push({ path, conversation, options }); return { ok: true, file: { name: path, fileId: tokens.get(path) || `id:${path}`, bytes: 32, absolutePath: `${identity.cwd}/${path}` } }; },
      async externalMetadata(path, grantId, conversation, options) { calls.metadata.push({ path, grantId, conversation, options }); return { ok: true, file: { name: 'external.txt', absolutePath: path, fileId: tokens.get(path) || 'external-id', bytes: 32 } }; },
      ...transport,
      async list(path, options) {
        calls.list.push(path);
        return transport.list ? transport.list(path, options)
          : { ok: true, workspace, entries: [{ path: 'a.txt', name: 'a.txt', type: 'file' }] };
      },
    },
    previewMount: previewMount || ((target, request, options) => {
      const entry = { target, request, options, state: { ...options.state }, disposed: false };
      calls.preview.push(entry); target.textContent = request.path || request.name;
      return { ready: Promise.resolve(), getState: () => entry.state, dispose() { entry.disposed = true; target.replaceChildren(); } };
    }),
  });
  const f = {
    host, size, panel, view, calls, tokens,
    identity: () => ({ ...identity }),
    open: (path = 'a.txt', extra = {}) => panel.open({ path, cwd: identity.cwd, conversationId: identity.conversationId, ...extra }),
    change(next, event = 'pi-gui:git-scope') { identity = { ...identity, ...next }; document.dispatchEvent(new CustomEvent(event)); },
    dispose() { view.dispose(); host.remove(); },
  };
  fixtures.push(f); await until(() => calls.list.length); await tick(); return f;
}
after(() => { fixtures.forEach(f => f.dispose()); dom.window.close(); });

test('active deletion retires the rendered file and actions; a missing tab or a read race cannot offer system open', async () => {
  const { mountFilePreview } = await import('../public/file-preview/index.js');
  const tokens = new Map([['a.txt', 'old content'], ['b.txt', 'other content'], ['race.txt', 'gone']]);
  const metadata = [], reads = [];
  const f = await fixture({ previewMount: mountFilePreview, transport: {
    async metadata(path, _, options) {
      metadata.push({ path, options });
      const text = tokens.get(path);
      return text ? { ok: true, file: { name: path, fileId: 'id:' + text, bytes: text.length } } : { ok: false, code: 'file_missing' };
    },
    async content(path) {
      reads.push(path);
      return path === 'race.txt' ? { ok: false, code: 'file_missing' } : { ok: true, bytes: new TextEncoder().encode(tokens.get(path)) };
    },
  } });
  const preview = f.host.querySelector('.files-preview');
  const tab = path => f.host.querySelector(`[data-file-tab="${path}"] [role="tab"]`);
  const missing = () => {
    assert.match(preview.textContent, /文件不存在/);
    assert.doesNotMatch(preview.textContent, /old content|其他打开方式/);
    assert.equal(f.host.querySelector('.files-preview-open,.fp-file-menu,.fp-text-source'), null);
  };
  try {
    f.host.querySelector('.files-entry').click();
    await until(() => preview.textContent.includes('old content'));
    f.host.querySelector('.fp-file-menu').click();
    tokens.delete('a.txt');
    window.dispatchEvent(new window.Event('focus'));
    await tick(); missing();
    assert.equal(document.querySelector('[role="menu"]'), null);
    assert.equal(metadata.at(-1).options.fileId, 'id:old content');
    assert.deepEqual(reads, ['a.txt']);
    await f.open('b.txt'); await until(() => preview.textContent.includes('other content'));
    tab('a.txt').click(); await tick(); missing();
    tokens.set('a.txt', 'new content'); f.host.querySelector('.files-entry').click();
    await until(() => preview.textContent.includes('new content'));
    tokens.delete('b.txt'); tab('b.txt').click(); await tick(); missing();
    assert.deepEqual(reads, ['a.txt', 'b.txt', 'a.txt']);
    await f.open('race.txt'); await until(() => preview.querySelector('.fp-fallback')); missing();
  } finally { f.dispose(); }
});
for (const phase of ['watch', 'resume', 'metadata', 'content']) {
  test(`changed file during ${phase} requires explicit reopen and a fresh identity before reading`, async t => {
    const { mountFilePreview } = await import('../public/file-preview/index.js');
    let version = 'old';
    const reads = [], requests = [];
    const f = await fixture({ previewMount: mountFilePreview, transport: {
      async metadata(path, conversation, options) {
        requests.push(options);
        if (phase === 'metadata' && requests.length === 2) version = 'new';
        return { ok: true, file: { name: path, fileId: version, bytes: 3 } };
      },
      async content(path, conversation, options) {
        reads.push(options.fileId);
        if (phase === 'content' && version === 'old') {
          version = 'new'; return { ok: false, code: 'file_changed' };
        }
        return { ok: true, bytes: new TextEncoder().encode(version) };
      },
    } });
    t.after(() => f.dispose());
    const preview = f.host.querySelector('.files-preview');
    await f.open();
    if (phase === 'watch' || phase === 'resume') {
      await until(() => preview.textContent.includes('old'));
      if (phase === 'resume') f.view.show(false);
      version = 'new';
      if (phase === 'resume') f.view.show(true);
      else window.dispatchEvent(new window.Event('focus'));
    }
    await until(() => preview.textContent.includes('已变化'));
    assert.deepEqual(reads, phase === 'metadata' ? [] : ['old']);
    assert.equal(f.host.querySelector('.fp-file-menu,.fp-file-edit,.files-preview-open'), null);
    const reopen = preview.querySelector('button');
    assert.equal(reopen?.textContent, '重新打开');
    const before = requests.length;
    reopen.click(); reopen.click();
    await until(() => preview.textContent.includes('new'));
    assert.equal(requests[before].fileId, undefined);
    assert.equal(requests[before].root, f.identity().cwd);
    assert.deepEqual(requests[before].workspace, requests[0].workspace);
    assert.equal(requests[before + 1].fileId, 'new');
    assert.equal(reads.filter(id => id === 'new').length, 1);
    assert.equal(f.panel.getState().tabs.length, 1);
    reopen.click(); await tick();
    assert.equal(requests.length, before + 2);
  });
}

for (const mode of ['generation', 'root', 'file-then-generation']) test('reopen only follows the same workspace: ' + mode, async t => {
  const changeRoot = mode === 'root';
  let generation = '1';
  const f = await fixture({ transport: {
    async list() {
      return { ok: true, workspace: { id: changeRoot && generation === '2' ? 'other' : 'same', generation }, entries: [] };
    },
    async metadata(path, _, options) {
      if (generation === 'changed') return { ok: false, code: 'file_changed' };
      if (options.generation !== generation) return { ok: false, code: 'stale_workspace' };
      return { ok: true, file: { name: path, fileId: 'file-' + generation } };
    },
  } });
  t.after(() => f.dispose());
  await f.open();
  generation = mode === 'file-then-generation' ? 'changed' : '2';
  window.dispatchEvent(new window.Event('focus')); await tick();
  const beforeReopen = f.calls.list.length;
  generation = '2';
  f.host.querySelector('.files-preview button').click(); await tick();
  assert.equal(f.calls.list.length, beforeReopen + 1);
  if (changeRoot) {
    assert.equal(f.panel.getState().tabs.length, 0);
    assert.equal(f.calls.preview.length, 1);
  } else {
    assert.equal(f.calls.preview.length, 2);
    assert.equal(f.calls.preview[1].request.fileId, 'file-2');
    assert.equal(f.calls.preview[1].request.generation, '2');
  }
});

test('external reopen retains the grant, requires identity and cannot outlive revocation', async t => {
  const gate = deferred(), grants = [];
  let stage = 'old';
  const f = await fixture({ transport: { async externalMetadata(path, grantId) {
    grants.push(grantId);
    if (stage === 'pending') return gate.promise;
    return { ok: true, file: { name: 'external.txt', fileId: stage } };
  } } });
  t.after(() => f.dispose());
  await f.panel.open({ path: 'C:/outside/external.txt', external: true, grantId: 'grant-A' });
  stage = 'new';
  window.dispatchEvent(new window.Event('focus')); await tick();
  const reopen = f.host.querySelector('.files-preview button');
  assert.equal(reopen?.textContent, '重新打开');
  stage = ''; reopen.click(); await tick();
  assert.equal(f.calls.preview.length, 1);
  stage = 'pending'; reopen.click();
  assert.deepEqual(grants, Array(4).fill('grant-A'));
  document.dispatchEvent(new CustomEvent('pi-gui:external-grants', { detail: { revoked: 'grant-A' } }));
  gate.resolve({ ok: true, file: { name: 'external.txt', fileId: 'new' } }); await tick();
  assert.equal(f.panel.getState().tabs.length, 0);
  assert.equal(f.calls.preview.length, 1);
  assert.equal(f.calls.metadata.length, 0);
});

test('active metadata checks coalesce, ignore transient failures, abort on tab switch and reject replacement', async () => {
  const waiting = deferred();
  let mode = 'stable', checks = 0, signal;
  const f = await fixture({ transport: {
    async metadata(path, _, options) {
      if (options.fileId) {
        checks++; signal = options.signal;
        if (mode === 'offline') return { ok: false, network: true };
        if (mode === 'pending') return waiting.promise;
      }
      return { ok: true, file: { name: path, fileId: mode === 'replaced' ? 'new' : 'id:' + path, bytes: 4 } };
    },
  } });
  const refresh = () => document.dispatchEvent(new CustomEvent('pi-gui:files-refresh'));
  try {
    await f.open(); mode = 'offline'; refresh(); await tick();
    assert.equal(f.calls.preview[0].disposed, false);
    mode = 'pending'; refresh(); refresh(); assert.equal(checks, 2);
    await f.open('b.txt'); assert.equal(signal.aborted, true);
    waiting.resolve({ ok: false, code: 'file_missing' }); await tick();
    assert.equal(f.calls.preview.at(-1).disposed, false);
    mode = 'replaced'; refresh(); await tick();
    assert.equal(f.calls.preview.at(-1).disposed, true);
    assert.match(f.host.querySelector('.files-preview').textContent, /已变化/);
    assert.equal(f.calls.preview.length, 2);
  } finally { f.dispose(); }
  refresh(); assert.equal(checks, 3);
});

test('hiding snapshots bounded reading state, disposes the preview, and retains exact tree/tab DOM', async () => {
  const f = await fixture(); await f.open();
  const tree = f.host.querySelector('.files-tree'), row = f.host.querySelector('.files-entry'), tab = f.host.querySelector('[role="tab"]');
  f.calls.preview[0].state = { scrollTop: 234, zoom: 1.5, search: '中文', content: 'PRIVATE', grantId: 'PRIVATE' };
  f.view.show(false);
  assert.equal(f.panel.isCurrent(), true);
  assert.equal(f.calls.preview[0].disposed, true);
  assert.deepEqual(f.panel.getState().tabs[0].state, { scrollTop: 234, zoom: 1.5, search: '中文' });
  assert.equal(f.host.querySelector('.files-tree'), tree); assert.equal(f.host.querySelector('.files-entry'), row);
  assert.equal(f.host.querySelector('[role="tab"]'), tab);
  assert.equal(f.host.querySelector('.files-preview-content')?.textContent || '', '');
  f.dispose();
});

test('showing revalidates the saved object token, restores position, and never reloads the tree', async () => {
  const f = await fixture(); await f.open(); f.calls.preview[0].state = { page: 4, pageOffset: .2, fitWidth: true };
  f.view.show(false); const lists = f.calls.list.length; f.view.show(true);
  await until(() => f.calls.preview.length === 2);
  assert.equal(f.calls.metadata.at(-1).options.fileId, 'id:a.txt');
  assert.deepEqual(f.calls.preview.at(-1).options.state, { page: 4, pageOffset: .2, fitWidth: true });
  assert.equal(f.calls.list.length, lists);
  assert.equal(f.calls.preview.filter(p => !p.disposed).length, 1);
  f.dispose();
});

test('a file replaced while hidden is not read by the resumed preview', async () => {
  const f = await fixture(); await f.open(); f.view.show(false); f.tokens.set('a.txt', 'replacement'); f.view.show(true);
  await until(() => f.host.textContent.includes('已变化'));
  assert.equal(f.calls.preview.length, 1); assert.equal(f.panel.getState().tabs.length, 1);
  assert.equal(f.calls.preview[0].disposed, true); f.dispose();
});

test('external resume requires matching fileId evidence as well as its original grant', async () => {
  let reads = 0;
  const f = await fixture({ transport: { async externalMetadata(path, grantId, conversation, options) {
    reads++; f.calls.metadata.push({ path, grantId, conversation, options });
    return { ok: true, file: { name: 'external.txt', ...(reads === 1 ? { fileId: 'external-id' } : {}) } };
  } } });
  await f.panel.open({ path: 'C:/outside/external.txt', external: true, grantId: 'grant-A' });
  f.view.show(false); f.view.show(true); await until(() => reads === 2); await tick();
  assert.equal(f.calls.metadata.at(-1).grantId, 'grant-A');
  assert.equal(f.calls.preview.length, 1); assert.match(f.host.textContent, /已变化|不可用/); f.dispose();
});

test('hidden grant revocation closes both the ZIP and owned member before reshow', async () => {
  const f = await fixture(); await f.panel.open({ path: 'C:/outside/archive.zip', external: true, grantId: 'grant-Z' });
  f.calls.preview.at(-1).options.onOpen({ source: 'archive', name: 'child.txt', archiveEntry: 'docs/child.txt', bytes: new Uint8Array([65]) });
  assert.equal(f.panel.getState().tabs.length, 2); f.view.show(false);
  document.dispatchEvent(new CustomEvent('pi-gui:external-grants', { detail: { revoked: 'grant-Z' } }));
  assert.equal(f.panel.getState().tabs.length, 0); const count = f.calls.preview.length;
  f.view.show(true); await tick(); assert.equal(f.calls.preview.length, count); f.dispose();
});

test('a hidden archive member cannot restore after its workspace parent changes', async () => {
  const f = await fixture(); await f.open('archive.zip');
  f.calls.preview.at(-1).options.onOpen({ source: 'archive', name: 'child.txt', bytes: new Uint8Array([65]) });
  f.view.show(false); f.tokens.set('archive.zip', 'replacement'); const count = f.calls.preview.length;
  f.view.show(true); await until(() => f.host.textContent.includes('已变化'));
  assert.equal(f.calls.preview.length, count); assert.equal(f.calls.metadata.at(-1).options.fileId, 'id:archive.zip'); f.dispose();
});

test('hidden attachment revocation releases original File and member tabs immediately', async () => {
  const f = await fixture(); await f.panel.open({ source: 'attachment', attachmentId: 'upload-A', file: new File(['a'], 'a.txt'), name: 'a.txt' });
  f.view.show(false); document.dispatchEvent(new CustomEvent('pi-gui:attachment-revoked', { detail: { attachmentId: 'upload-A' } }));
  assert.equal(f.panel.getState().tabs.length, 0); assert.equal(f.calls.preview[0].disposed, true);
  f.view.show(true); await tick(); assert.equal(f.calls.preview.length, 1); f.dispose();
});

test('scope reset clears hidden ownership even when the surface identity is already invalid', async () => {
  const f = await fixture(); await f.open(); f.view.show(false); f.view.invalidate(true);
  f.change({ conversationId: 'other', sessionId: 'other-session' });
  assert.equal(f.panel.getState().tabs.length, 0);
  assert.equal(f.panel.getState().identity.conversationId, 'other');
  f.view.invalidate(false); f.view.show(true); await tick(); assert.equal(f.calls.preview.length, 1); f.dispose();
});

test('hide aborts pending metadata and rejects its late response', async () => {
  const gate = deferred(); let signal;
  const f = await fixture({ transport: { async metadata(path, owner, options) { signal = options.signal; return gate.promise; } } });
  const opening = f.open(); await until(() => signal); f.view.show(false);
  assert.equal(signal.aborted, true); gate.resolve({ ok: true, file: { name: 'a.txt', fileId: 'id:a.txt' } }); await opening;
  assert.equal(f.panel.getState().tabs.length, 0); assert.equal(f.calls.preview.length, 0); f.dispose();
});

test('late preview-ready and metadata cannot mutate a hidden tab snapshot', async () => {
  const gate = deferred(); let options, disposed = false;
  const f = await fixture({ previewMount(host, request, value) { options = value; return { ready: gate.promise, getState: () => ({ scrollTop: 90 }), dispose() { disposed = true; host.replaceChildren(); } }; } });
  await f.open(); f.view.show(false); options.onMetadata({ fileId: 'late-id', bytes: 999 }); gate.resolve(); await tick();
  assert.equal(disposed, true); assert.deepEqual(f.panel.getState().tabs[0].state, { scrollTop: 90 });
  assert.equal(f.host.querySelector('.files-preview-content')?.textContent || '', ''); f.dispose();
});

test('closing a hidden surface persists the saved reading state without raw payload or grants', async () => {
  const f = await fixture(); await f.open(); f.calls.preview[0].state = { scrollTop: 345, page: 7, content: 'PRIVATE', grantId: 'PRIVATE' };
  f.view.show(false); const identity = f.identity(); f.dispose();
  const [, { readFilesState, FILES_STORAGE_KEY }] = await imports;
  const stored = readFilesState(identity, localStorage);
  assert.deepEqual(stored.tabs[0].state, { scrollTop: 345, page: 7 });
  assert.doesNotMatch(localStorage.getItem(FILES_STORAGE_KEY), /PRIVATE/);
});

test('real manager hide/resume pauses the actual media plugin, revokes its URL, and never autoplays', async () => {
  const files = await import('../public/files-panel.js');
  const surfaces = await import('../public/ui/secondary-surface.js');
  const { initRightPane } = await import('../public/right-pane.js');
  const root = document.getElementById('rightPane'), app = document.createElement('div'); app.className = 'app';
  root.before(app); app.append(root); root.hidden = true;
  root.innerHTML = '<div id="rightPaneResizer"></div><div id="workPanelTabs"></div><button id="workPanelMaximize"></button><div class="rp-body"></div>';
  const pane = initRightPane(); surfaces.configureSecondaryPane(pane, { getScope: () => 'media-fixture' });
  const proto = window.HTMLMediaElement.prototype, original = { pause: proto.pause, load: proto.load, play: proto.play, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const pauses = [], loads = [], urls = [], revoked = []; let plays = 0;
  proto.pause = function () { pauses.push(this); }; proto.load = function () { loads.push(this); }; proto.play = function () { plays++; return Promise.resolve(); };
  URL.createObjectURL = blob => { const url = original.create(blob); urls.push(url); return url; };
  URL.revokeObjectURL = url => { revoked.push(url); original.revoke(url); };
  try {
    const view = files.openFilesPanel({ getIdentity: () => ({ cwd: 'C:/fixture/managed-media', sessionId: 'managed-media', conversationId: null }),
      transport: { list: async () => ({ ok: true, workspace: { id: 'media-workspace', generation: '1' }, entries: [] }) } });
    const bytes = Buffer.alloc(60); bytes.write('RIFF'); bytes.writeUInt32LE(52, 4); bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(8000, 24);
    bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(16, 40);
    const file = new File([bytes], 'tone.wav', { type: 'audio/wav' });
    const request = { source: 'attachment', attachmentId: 'managed-media', name: file.name, file };
    files.openFileReference(request); await until(() => view.host.querySelector('audio'));
    const first = view.host.querySelector('audio'), tree = view.host.querySelector('.files-tree'), tab = view.host.querySelector('.files-tab');
    Object.defineProperty(first, 'duration', { value: 10 }); first.dispatchEvent(new window.Event('loadedmetadata'));
    first.currentTime = 3; first.volume = .25; first.muted = true;
    assert.equal(first.autoplay, false); assert.equal(first.controls, true);
    const firstUrl = first.getAttribute('src'); assert.ok(urls.includes(firstUrl));
    surfaces.openSecondarySurface('media-other', host => { host.textContent = 'Another tool'; });
    assert.equal(view.isCurrent(), true); assert.equal(view.isVisible(), false);
    assert.ok(pauses.includes(first)); assert.ok(loads.filter(player => player === first).length >= 2);
    assert.equal(first.hasAttribute('src'), false); assert.ok(revoked.includes(firstUrl));
    assert.equal(view.host.querySelector('audio'), null); assert.equal(view.host.querySelector('.files-tab'), tab);
    assert.equal(view.host.querySelector('.files-tree'), tree);
    files.openFileReference(request); await until(() => view.host.querySelector('audio'));
    const resumed = view.host.querySelector('audio'); Object.defineProperty(resumed, 'duration', { value: 10 });
    resumed.dispatchEvent(new window.Event('loadedmetadata'));
    assert.equal(view.isVisible(), true); assert.equal(surfaces.secondaryTabs().find(tab => tab.active).view, 'files');
    assert.notEqual(resumed, first); assert.equal(resumed.currentTime, 3); assert.equal(resumed.volume, .25); assert.equal(resumed.muted, true);
    assert.equal(resumed.autoplay, false); assert.equal(plays, 0); assert.equal(urls.length - revoked.length, 1);
    surfaces.activateSecondarySurface('media-other');
    document.dispatchEvent(new CustomEvent('pi-gui:attachment-revoked', { detail: { attachmentId: 'managed-media' } }));
    surfaces.activateSecondarySurface('files'); await tick();
    assert.equal(view.host.querySelectorAll('.files-tab').length, 0); assert.equal(view.host.querySelector('audio'), null);
    assert.equal(urls.length, revoked.length);
  } finally {
    surfaces.configureSecondaryPane(null); pane.close();
    proto.pause = original.pause; proto.load = original.load; proto.play = original.play;
    URL.createObjectURL = original.create; URL.revokeObjectURL = original.revoke;
    app.replaceWith(root); root.replaceChildren();
  }
});

test('right-side divider keyboard and drag enlarge the tree towards the content', async () => {
  const f = await fixture(); const layout = f.host.querySelector('.files-layout'), main = f.host.querySelector('.files-main');
  const sidebar = f.host.querySelector('.files-sidebar'), divider = f.host.querySelector('.files-tree-resizer');
  assert.ok([...layout.children].indexOf(main) < [...layout.children].indexOf(divider));
  assert.ok([...layout.children].indexOf(divider) < [...layout.children].indexOf(sidebar));
  divider.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal(divider.getAttribute('aria-valuenow'), '236');
  divider.dispatchEvent(new window.MouseEvent('mousedown', { button: 0, clientX: 700, bubbles: true, cancelable: true }));
  document.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 668, bubbles: true }));
  document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
  assert.equal(divider.getAttribute('aria-valuenow'), '268');
  assert.equal(f.host.querySelector('.files-maximize'), null);
  assert.equal(f.host.querySelector('.rp-head-title'), null); f.dispose();
});

test('first opening a narrow Files panel shows the tree and remembers its overlay', async () => {
  const f = await fixture({ width: 500 });
  const sidebar = f.host.querySelector('.files-sidebar');
  try {
    assert.equal(sidebar.hidden, false);
    assert.ok(sidebar.querySelector('[data-file-path="a.txt"]'));
    sidebar.querySelector('[data-file-path="a.txt"]').click();
    await until(() => f.calls.preview.length);
    assert.equal(sidebar.hidden, true, 'selecting a file returns to its preview');
    f.host.querySelector('.files-tree-toggle').click();
    assert.equal(sidebar.hidden, false);
  } finally { f.dispose(); }
  const [, { readFilesState }] = await imports;
  assert.equal(readFilesState(f.identity(), localStorage).layout.overlayOpen, true);
});

test('a late native session adopts the saved overlay unless the user changed it', async () => {
  const [, { writeFilesState }] = await imports;
  for (const touched of [false, true]) {
    const f = await fixture({ width: 500 });
    try {
      const sidebar = f.host.querySelector('.files-sidebar');
      const settled = f.identity();
      f.change({ sessionId: '' }, 'pi-gui:workspace-generation');
      await tick();
      writeFilesState(settled, { layout: { overlayOpen: false } }, localStorage);
      if (touched) {
        const toggle = f.host.querySelector('.files-tree-toggle');
        toggle.click(); toggle.click();
      }
      f.change(settled, 'pi-gui:session-evidence-context');
      await tick();
      assert.equal(sidebar.hidden, !touched);
    } finally { f.dispose(); }
  }
});

test('a known-session switch drops the previous layout gestures and restores each session snapshot', async () => {
  const [, { readFilesState, writeFilesState }] = await imports;
  const f = await fixture({ width: 1000 });
  try {
    const targetA = f.identity();
    const targetB = { ...f.identity(), sessionId: 'surface-B' };
    const sidebar = f.host.querySelector('.files-sidebar');
    const divider = f.host.querySelector('.files-tree-resizer');
    const toggle = f.host.querySelector('.files-tree-toggle');
    writeFilesState(targetB, {
      layout: { treeVisible: true, treeWidth: 360, overlayOpen: true },
    }, localStorage);

    // Session A deliberately touches the tree and width, then ends with its
    // narrow overlay closed. Those gesture markers must die at the scope edge.
    toggle.click();
    divider.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    f.size.width = 500;
    window.dispatchEvent(new window.Event('resize'));
    assert.equal(sidebar.hidden, true);
    assert.equal(divider.getAttribute('aria-valuenow'), '236');

    f.change({ sessionId: targetB.sessionId });
    assert.equal(readFilesState(targetA, localStorage).layout.overlayOpen, false, 'A saved its closed overlay before leaving');
    assert.equal(sidebar.hidden, false, 'B adopts its own saved overlay');
    assert.equal(divider.getAttribute('aria-valuenow'), '360', 'B adopts its own saved width');

    // B now touches every layout field and ends with the opposite values from
    // A. Switching back must restore A's snapshot instead of carrying B forward.
    toggle.click();
    f.size.width = 1000;
    window.dispatchEvent(new window.Event('resize'));
    toggle.click();
    toggle.click();
    divider.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    f.size.width = 500;
    window.dispatchEvent(new window.Event('resize'));
    toggle.click();
    assert.equal(sidebar.hidden, false);
    assert.equal(divider.getAttribute('aria-valuenow'), '376');

    f.change({ sessionId: targetA.sessionId });
    assert.equal(sidebar.hidden, true, 'A restores its saved closed overlay');
    assert.equal(divider.getAttribute('aria-valuenow'), '236', 'A restores its saved width');
    assert.equal(readFilesState({ ...f.identity(), sessionId: 'surface-B' }, localStorage).layout.treeWidth, 376);
  } finally { f.dispose(); }
});

test('message image preview click A then B with out-of-order response keeps B and revokes opened originals on branch/session lifecycle', async () => {
  const [{ createMessageImagePreviews }, { runtimeStore, seedRuntimeSnapshot }] = await Promise.all([
    import('../public/ui/message-image-preview.js'),
    import('../public/runtime-state.js'),
  ]);
  const { TINY_PNG_BASE64 } = require('./fixtures/attachment-files.cjs');
  const pngBytes = Buffer.from(TINY_PNG_BASE64, 'base64');
  const pngBlob = (tag) => {
    const blob = new Blob([pngBytes], { type: 'image/png' });
    blob._tag = tag;
    return blob;
  };
  const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
  const createdUrls = [], revokedUrls = [];
  let urlSeq = 0;
  URL.createObjectURL = () => { const u = `blob:fixture-img-${++urlSeq}`; createdUrls.push(u); return u; };
  URL.revokeObjectURL = u => { revokedUrls.push(u); };

  const owner = { backendInstance: 'b-img', projectId: 'p-img', repoId: 'r-img',
    workspaceId: 'w-img', workspaceEpoch: '1', conversationId: 'conv-img-a',
    runtimeId: 'rt-img', runtimeGeneration: 'g-1', sessionId: 'sess-img-a' };
  const makeItem = (branchEpoch) => ({
    conversationId: owner.conversationId, owner, revision: branchEpoch + 1, lifecycle: 'ready', activity: 'idle',
    nativeSessionId: owner.sessionId, workspace: { cwd: 'C:/fixture/conv-img-a', projectId: 'p-img', workspaceId: 'w-img', workspaceEpoch: '1' },
    execution: { branchEpoch, startSequence: 0, observedAt: 1000 + branchEpoch },
  });
  seedRuntimeSnapshot({ backendInstance: 'b-img', items: [makeItem(0)] });

  const f = await fixture();
  f.change({ cwd: 'C:/fixture/conv-img-a', conversationId: owner.conversationId, sessionId: owner.sessionId }, 'pi-gui:git-scope');
  await until(() => f.calls.list.length >= 2);
  await tick();

  const scroller = document.createElement('div');
  document.body.append(scroller);
  const calls = [];
  const read = (scope, image, { signal } = {}) => {
    const d = deferred();
    calls.push({ scope, image, signal, resolve: d.resolve });
    return d.promise;
  };
  const preview = createMessageImagePreviews({
    scroller,
    read,
    open: request => f.panel.open(request),
    thumbnail: async blob => new Blob([pngBytes], { type: 'image/webp' }),
  });
  try {
    let currentBranchEpoch = 0;
    const scope0 = { conversationId: owner.conversationId, sessionId: owner.sessionId, owner, branchEpoch: 0 };
    const refs = [
      { index: 0, mimeType: 'image/png', digest: 'a'.repeat(64) },
      { index: 1, mimeType: 'image/png', digest: 'b'.repeat(64) },
    ];
    const row = preview.row(refs, {
      scope: scope0, messageId: 'm-1', names: ['first.png', 'second.png'],
      isCurrent: () => currentBranchEpoch === 0,
    });
    scroller.append(row);
    preview.mount(scroller);
    // Resolve initial thumbnail reads so buttons are ready.
    await until(() => calls.length === 2);
    calls[0].resolve({ ok: true, blob: pngBlob('thumb-A') });
    calls[1].resolve({ ok: true, blob: pngBlob('thumb-B') });
    await until(() => createdUrls.length === 2);

    const [btnA, btnB] = [...row.querySelectorAll('button')];
    // Deterministic out-of-order full open: click A, then click B; B resolves first, A resolves late.
    btnA.click();
    await until(() => calls.length === 3);
    const reqA = calls[2];
    btnB.click();
    await until(() => calls.length === 4);
    const reqB = calls[3];
    assert.equal(reqA.signal.aborted, true, 'clicking B aborts in-flight full request for A');

    reqB.resolve({ ok: true, blob: pngBlob('full-B') });
    await until(() => f.panel.getState().tabs.length === 1);
    assert.equal(f.calls.preview.at(-1).request.name, 'second.png', 'B opens first');
    const activeKeyB = f.panel.getState().active;

    // Late A resolves ignoring AbortSignal: must NOT overwrite B or open a stale tab.
    reqA.resolve({ ok: true, blob: pngBlob('full-A') });
    await tick(); await tick();
    assert.equal(f.panel.getState().active, activeKeyB, 'late A does not overwrite active selection B');
    assert.equal(f.panel.getState().tabs.length, 1, 'late A does not create a stale tab');
    assert.equal(f.calls.preview.at(-1).request.name, 'second.png');

    // Click A -> B -> A rapidly: B resolves late, A wins without getting wedged.
    btnA.click();
    await until(() => calls.length === 5);
    const reqA2 = calls[4];
    btnB.click();
    await until(() => calls.length === 6);
    const reqB2 = calls[5];
    btnA.click();
    await until(() => calls.length === 7);
    const reqA3 = calls[6];
    assert.equal(reqA2.signal.aborted, true);
    assert.equal(reqB2.signal.aborted, true);
    reqA3.resolve({ ok: true, blob: pngBlob('full-A3') });
    await until(() => f.calls.preview.at(-1).request.name === 'first.png');
    reqB2.resolve({ ok: true, blob: pngBlob('full-B2-late') });
    await tick(); await tick();
    assert.equal(f.calls.preview.at(-1).request.name, 'first.png', 'late B2 does not overwrite final A3');

    // Closing active preview tab via Ctrl+W disposes its preview controller cleanly.
    const closedPreview = f.calls.preview.at(-1);
    f.host.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'w', ctrlKey: true, bubbles: true, cancelable: true }));
    await tick();
    assert.equal(closedPreview.disposed, true, 'closing preview tab disposes controller');
    assert.equal(f.panel.getState().tabs.length, 1, 'only remaining B tab stays open');

    // Branch switch / edit-resend invalidates original image even if files panel is hidden and re-shown.
    f.view.show(false);
    currentBranchEpoch = 1;
    seedRuntimeSnapshot({ backendInstance: 'b-img', items: [makeItem(1)] });
    row.remove();
    preview.mount(scroller);
    await tick();
    assert.equal(f.panel.getState().tabs.length, 0, 'opened original tab is revoked when branch reference becomes invalid');
    assert.equal(revokedUrls.length, createdUrls.length, 'thumbnail Object URLs revoked when released');
    const previewsBeforeReshow = f.calls.preview.length;
    f.view.show(true);
    await tick();
    assert.equal(f.calls.preview.length, previewsBeforeReshow, 'reshowing files panel does not reuse revoked branch image');
    assert.equal(f.panel.getState().tabs.length, 0);

    // Re-open on new branch (branchEpoch=1), then test session switch (clear()) revokes opened original & aborts in-flight.
    const scope1 = { conversationId: owner.conversationId, sessionId: owner.sessionId, owner, branchEpoch: 1 };
    const row1 = preview.row(refs, {
      scope: scope1, messageId: 'm-2', names: ['newA.png', 'newB.png'],
      isCurrent: () => currentBranchEpoch === 1,
    });
    scroller.append(row1);
    preview.mount(scroller);
    await until(() => calls.length === 9);
    calls[7].resolve({ ok: true, blob: pngBlob('thumb-newA') });
    calls[8].resolve({ ok: true, blob: pngBlob('thumb-newB') });
    await until(() => createdUrls.length === 4);
    const [newBtnA, newBtnB] = [...row1.querySelectorAll('button')];
    newBtnA.click();
    await until(() => calls.length === 10);
    calls[9].resolve({ ok: true, blob: pngBlob('full-newA') });
    await until(() => f.panel.getState().tabs.length === 1);
    // Start an in-flight click on B, then switch sessions (clear).
    newBtnB.click();
    await until(() => calls.length === 11);
    const inflightB = calls[10];
    preview.clear();
    assert.equal(inflightB.signal.aborted, true, 'clear aborts in-flight full preview request');
    assert.equal(f.panel.getState().tabs.length, 0, 'clear revokes opened original image tab');
    assert.equal(revokedUrls.length, createdUrls.length, 'clear revokes all thumbnail Object URLs');
    inflightB.resolve({ ok: true, blob: pngBlob('late-after-clear') });
    await tick();
    assert.equal(f.panel.getState().tabs.length, 0, 'late response after clear does not reopen tab');

    // Returning to the same conversation after leave()/pagehide (clear -> mount on reused DOM)
    // restores placeholders, reloads thumbnails, and keeps full-image clicks working.
    assert.equal(newBtnA.querySelector('img').hidden, true, 'clear hides image without blank src leak');
    assert.equal(newBtnA.querySelector('span').hidden, false, 'clear restores placeholder');
    preview.mount(scroller);
    await until(() => calls.length === 13);
    calls[11].resolve({ ok: true, blob: pngBlob('remount-A') });
    calls[12].resolve({ ok: true, blob: pngBlob('remount-B') });
    await until(() => createdUrls.length === 6);
    newBtnA.click();
    await until(() => calls.length === 14);
    calls[13].resolve({ ok: true, blob: pngBlob('remount-full-A') });
    await until(() => f.panel.getState().tabs.length === 1);
    assert.equal(f.calls.preview.at(-1).request.name, 'newA.png', 're-mounted same-session button opens original');
    preview.releaseRow(row1);
    row1.remove();
    assert.equal(f.panel.getState().tabs.length, 0, 'permanent releaseRow revokes opened original');

    // Real mountFilePreview image Object URL revocation on branchEpoch drift via runtimeStore alone (defense in depth).
    const [{ mountFilePreview }] = await Promise.all([import('../public/file-preview/index.js')]);
    const fReal = await fixture({ previewMount: mountFilePreview });
    try {
      fReal.change({ cwd: 'C:/fixture/conv-img-a', conversationId: owner.conversationId, sessionId: owner.sessionId }, 'pi-gui:git-scope');
      await until(() => fReal.calls.list.length >= 2);
      await tick();
      const urlsBefore = createdUrls.length;
      const revokedBefore = revokedUrls.length;
      await fReal.panel.open({
        source: 'attachment',
        attachmentId: 'rtc-message-image-real-1',
        name: 'original.png',
        file: new File([pngBytes], 'original.png', { type: 'image/png' }),
        conversationId: owner.conversationId,
        messageImageScope: { conversationId: owner.conversationId, sessionId: owner.sessionId, branchEpoch: 1, owner },
      });
      await until(() => fReal.host.querySelector('.fp-image-content'));
      assert.equal(createdUrls.length, urlsBefore + 1, 'real image preview creates one original Object URL');
      assert.equal(revokedUrls.length, revokedBefore);
      // Branch epoch advances (e.g. edit-resend): files-panel independently revokes stale original & Object URL.
      seedRuntimeSnapshot({ backendInstance: 'b-img', items: [makeItem(2)] });
      await tick();
      assert.equal(fReal.panel.getState().tabs.length, 0, 'files-panel independently closes stale branch image tab');
      assert.equal(fReal.host.querySelector('.fp-image-content'), null);
      assert.equal(revokedUrls.length, createdUrls.length, 'original image Object URL is revoked on branch drift');

      // Dormant original image fails closed when its conversation disappears from runtimeStore.
      const dormantItem = {
        conversationId: owner.conversationId, owner: null, revision: 10, lifecycle: 'dormant', activity: 'idle',
        nativeSessionId: owner.sessionId, workspace: { cwd: 'C:/fixture/conv-img-a', projectId: 'p-img', workspaceId: 'w-img', workspaceEpoch: '1' },
      };
      seedRuntimeSnapshot({ backendInstance: 'b-img-dormant', items: [dormantItem] });
      await fReal.panel.open({
        source: 'attachment',
        attachmentId: 'rtc-message-image-dormant-1',
        name: 'dormant.png',
        file: new File([pngBytes], 'dormant.png', { type: 'image/png' }),
        conversationId: owner.conversationId,
        messageImageScope: { conversationId: owner.conversationId, sessionId: owner.sessionId, branchEpoch: null, owner: null },
      });
      await until(() => fReal.host.querySelector('.fp-image-content'));
      assert.equal(fReal.panel.getState().tabs.length, 1);
      // Conversation removed from runtimeStore before any git-scope event arrives -> fail closed.
      seedRuntimeSnapshot({ backendInstance: 'b-img-dormant-gone', items: [] });
      await tick();
      assert.equal(fReal.panel.getState().tabs.length, 0, 'dormant original tab fails closed when record vanishes');
      assert.equal(revokedUrls.length, createdUrls.length, 'dormant original Object URL revoked on store removal');
    } finally {
      fReal.dispose();
    }
  } finally {
    preview.dispose();
    scroller.remove();
    f.dispose();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test('window return rechecks the visible tree and expanded folders under the same workspace without remounting the reader', async () => {
  const calls = [];
  const workspace = { id: 'tree-token', generation: '3' };
  let phase = 0;
  const file = path => ({ path, type: 'file' });
  const f = await fixture({ transport: {
    async list(path, opts) {
      calls.push({ path, ...opts });
      return { ok: true, workspace, entries: path === ''
        ? [{ path: 'dir', type: 'dir' }, file('a.txt'), ...(phase ? [file('new.txt')] : [])]
        : [file(phase ? 'dir/after.txt' : 'dir/before.txt')] };
    },
  } });
  try {
    const row = path => f.host.querySelector('[data-file-path="' + path + '"]');
    await f.open();
    row('dir').click(); await tick(); assert.ok(row('dir/before.txt'));
    row('a.txt').focus(); phase++;
    window.dispatchEvent(new window.Event('focus'));
    document.dispatchEvent(new window.Event('visibilitychange'));
    await tick();
    assert.deepEqual(calls.map(call => call.path), ['', 'dir', '', 'dir']);
    for (const call of calls.slice(2)) {
      assert.deepEqual(call.workspace, workspace); assert.equal(call.generation, '3');
      assert.equal(call.conversationId, null); assert.equal(call.hidden, false);
    }
    assert.ok(row('new.txt')); assert.ok(row('dir/after.txt')); assert.equal(row('dir/before.txt'), null);
    assert.equal(document.activeElement, row('a.txt'));
    assert.equal(f.calls.preview.length, 1); assert.equal(f.calls.preview[0].disposed, false);
    f.view.show(false);
    window.dispatchEvent(new window.Event('focus')); await tick();
    assert.equal(calls.length, 4, 'hidden Files must not do background IO');
    f.view.show(true); await tick();
    assert.equal(calls.length, 6, 'a missed focus is rechecked once when the tree becomes visible');
  } finally { f.dispose(); }
});

test('a burst after the listing started gets one trailing read, even after a transient failure', async () => {
  const workspace = { id: 'burst', generation: '8' }, pending = deferred();
  let calls = 0;
  const f = await fixture({ transport: { async list() {
    if (++calls === 2) return pending.promise;
    return { ok: true, workspace, entries: [{ path: calls > 2 ? 'last.txt' : 'first.txt', type: 'file' }] };
  } } });
  try {
    await f.open();
    const change = () => window.dispatchEvent(new window.Event('focus'));
    change(); await tick();
    assert.equal(calls, 2);
    for (let n = 0; n < 20; n++) change();
    await tick(); assert.equal(calls, 2, 'no parallel reads');
    pending.resolve({ ok: false }); await tick(); await tick();
    assert.equal(calls, 3);
    assert.ok(f.host.querySelector('[data-file-path="last.txt"]'));
    assert.equal(f.calls.preview[0].disposed, false);
  } finally { f.dispose(); }
});

test('an external file change is picked up while Files remains visible', async () => {
  const workspace = { id: 'external-change', generation: '3' };
  let external = false, checks = 0;
  const f = await fixture({ transport: {
    async list() {
      checks++;
      return { ok: true, workspace, entries: [
        { path: 'a.txt', type: 'file' }, ...(external ? [{ path: 'outside.txt', type: 'file' }] : []),
      ] };
    },
  } });
  try {
    await f.open();
    external = true;
    const appeared = () => f.host.querySelector('[data-file-path="outside.txt"]');
    const deadline = Date.now() + 6500;
    while (!appeared() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(appeared(), 'open Files should pick up changes without a focus event');
    assert.ok(checks > 1);
    assert.equal(f.calls.preview[0].disposed, false);
  } finally { f.dispose(); }
});

test('failed or stale automatic listings cannot discard the reader or install an unrelated tree', async () => {
  const workspace = { id: 'bound', generation: '3' }, waiting = deferred();
  const file = path => ({ path, type: 'file' });
  let requests = 0, signal;
  const f = await fixture({ transport: {
    async list(_, options) {
      ++requests;
      if (requests === 2) throw new Error('offline');
      if (requests === 3) return { ok: true, workspace: { ...workspace, generation: '4' }, entries: [file('foreign.txt')] };
      if (requests === 4) { signal = options.signal; return waiting.promise; }
      return { ok: true, workspace, entries: [file('a.txt')] };
    },
  } });
  try {
    await f.open();
    for (let i = 0; i < 3; i++) { window.dispatchEvent(new window.Event('focus')); await tick(); }
    assert.equal(requests, 4); assert.equal(f.calls.preview[0].disposed, false);
    assert.ok(f.host.querySelector('[data-file-path="a.txt"]'));
    assert.equal(f.host.querySelector('[data-file-path="foreign.txt"]'), null);
    f.host.querySelector('.files-refresh').click(); await tick();
    assert.equal(signal.aborted, true);
    waiting.resolve({ ok: true, workspace, entries: [file('late.txt')] }); await tick();
    assert.ok(f.host.querySelector('[data-file-path="a.txt"]'));
    assert.equal(f.host.querySelector('[data-file-path="late.txt"]'), null);
    assert.equal(f.calls.preview[0].disposed, false);
  } finally { f.dispose(); }
});


test('directory truncation does not qualify server search results and collapse all wins over a pending directory read', async () => {
  const workspace = { id: 'tree-copy', generation: '1' }, sub = deferred();
  const f = await fixture({ transport: {
    async list(path) { return path ? sub.promise : { ok: true, workspace, entries: [{ path: 'dir', type: 'dir' }], truncated: true }; },
    async search() { return { ok: true, workspace, matches: ['beyond.txt'] }; },
  } });
  try {
    const banner = f.host.querySelector('.files-message'), search = f.host.querySelector('.files-search-input');
    assert.match(banner.textContent, /目录.*搜索/); assert.match(search.title, /不搜.*内容/);
    search.value = 'beyond'; search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' })); await tick();
    assert.ok(f.host.querySelector('[data-file-path="beyond.txt"]')); assert.equal(banner.hidden, true);
    search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })); assert.equal(banner.hidden, false);
    f.host.querySelector('.files-entry-dir').click();
    f.host.querySelector('.files-collapse-all').click();
    sub.resolve({ ok: true, workspace, entries: [{ path: 'dir/late.txt', type: 'file' }] }); await tick();
    assert.equal(f.host.querySelector('.files-entry-dir').getAttribute('aria-expanded'), 'false');
    assert.equal(f.host.querySelector('[data-file-path="dir/late.txt"]'), null);
  } finally { f.dispose(); }
});

test('a preview without edit authority explains read-only mode; a bound workspace retains the existing edit action', async () => {
  const { mountFilePreview } = await import('../public/file-preview/index.js');
  const f = await fixture({ previewMount: mountFilePreview, transport: {
    async metadata(path) { return { ok: true, file: { path, name: path, fileId: 'id:' + path, bytes: 2,
      ...(path === 'edit.txt' ? { editWorkspace: { id: 'bound', generation: '2' } } : {}) } }; },
    async content() { return { ok: true, bytes: new TextEncoder().encode('ok') }; },
  } });
  try {
    await f.open('read.txt'); await until(() => f.host.querySelector('.fp-text'));
    const hint = f.host.querySelector('.fp-readonly');
    assert.match(hint?.textContent || '', /只读/); assert.match(hint.title, /工作区|项目/);
    assert.equal(f.host.querySelector('.fp-file-edit'), null);
    await f.open('edit.txt'); await until(() => f.host.querySelector('.fp-text'));
    assert.equal(f.host.querySelector('.fp-readonly'), null); assert.ok(f.host.querySelector('.fp-file-edit'));
  } finally { f.dispose(); }
});

test('a focus check while the responsive drawer is hidden runs once when width makes the tree visible', async () => {
  const scope = { id: 'responsive-surface', generation: '1' };
  let file = 'before.txt';
  const f = await fixture({ width: 480, transport: {
    async list(path, options) {
      if (options.workspace) assert.deepEqual(options.workspace, scope);
      return { ok: true, workspace: scope, entries: [{ path: file, type: 'file' }] };
    },
  } });
  try {
    f.host.querySelector('.files-tree-toggle').click();
    assert.equal(f.host.querySelector('.files-sidebar').hidden, true);
    file = 'after.txt';
    window.dispatchEvent(new window.Event('focus'));
    window.dispatchEvent(new window.Event('focus'));
    await tick(); assert.deepEqual(f.calls.list, ['']);
    f.size.width = 840;
    window.dispatchEvent(new window.Event('resize'));
    await tick(); await tick();
    assert.equal(f.host.querySelector('.files-sidebar').hidden, false);
    assert.ok(f.host.querySelector('[data-file-path="after.txt"]'));
    assert.deepEqual(f.calls.list, ['', '']);
  } finally { f.dispose(); }
});

test('a focus check during an expanded folder read runs after it settles and keeps the latest expansion intent', async () => {
  const scope = { id: 'busy-surface', generation: '1' }, gate = deferred();
  const dir = { path: 'src', type: 'dir' };
  let file = 'before.txt', dirCalls = 0;
  const f = await fixture({ transport: {
    async list(path, options) {
      if (options.workspace) assert.deepEqual(options.workspace, scope);
      if (path) {
        if (++dirCalls === 1) return gate.promise;
        return { ok: true, workspace: scope, entries: [{ path: 'src/after.txt', type: 'file' }] };
      }
      return { ok: true, workspace: scope, entries: [dir, { path: file, type: 'file' }] };
    },
  } });
  try {
    f.host.querySelector('[data-file-path="src"]').click();
    await until(() => dirCalls === 1);
    file = 'after.txt';
    window.dispatchEvent(new window.Event('focus'));
    window.dispatchEvent(new window.Event('focus'));
    await tick(); assert.deepEqual(f.calls.list, ['', 'src']);
    gate.resolve({ ok: true, workspace: scope, entries: [{ path: 'src/before.txt', type: 'file' }] });
    await tick(); await tick();
    assert.ok(f.host.querySelector('[data-file-path="after.txt"]'));
    assert.ok(f.host.querySelector('[data-file-path="src/after.txt"]'));
    assert.equal(f.host.querySelector('[data-file-path="src"]').getAttribute('aria-expanded'), 'true');
    assert.deepEqual(f.calls.list, ['', 'src', '', 'src']);
  } finally { f.dispose(); }
});

test('background re-search keeps focused results while awaiting a fresh exact query and after failure', async () => {
  const scope = { id: 'searching-surface', generation: '1' }, success = deferred(), failure = deferred();
  let requests = 0;
  const f = await fixture({ transport: {
    async list() { return { ok: true, workspace: scope, entries: [{ path: 'a.txt', type: 'file' }] }; },
    async search(query, _owner, options) {
      assert.equal(query, 'txt'); assert.deepEqual(options.workspace, scope);
      const read = requests++;
      if (read === 1) return success.promise;
      if (read === 2) return failure.promise;
      if (read === 3) return { ok: true, workspace: scope, matches: ['partial.txt'], truncated: true };
      if (read === 4) return { ok: true, workspace: { ...scope, generation: 'superseded' }, matches: ['stale.txt'] };
      return { ok: true, workspace: scope, matches: ['a.txt', 'b.txt'] };
    },
  } });
  try {
    const search = f.host.querySelector('.files-search-input');
    const row = path => f.host.querySelector(`[data-file-path="${path}"]`);
    const tree = f.host.querySelector('.files-tree');
    search.value = 'txt';
    search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }));
    await until(() => row('b.txt'));
    const focused = row('b.txt'); focused.focus(); tree.scrollTop = 44;
    window.dispatchEvent(new window.Event('focus'));
    await until(() => requests === 2);
    assert.equal(document.activeElement, focused);
    assert.equal(tree.scrollTop, 44);
    success.resolve({ ok: true, workspace: scope, matches: ['b.txt', 'c.txt'] });
    await until(() => row('c.txt'));
    assert.equal(document.activeElement, row('b.txt'));
    assert.equal(tree.scrollTop, 44);
    window.dispatchEvent(new window.Event('focus'));
    await until(() => requests === 3);
    failure.resolve({ ok: false }); await tick(); await tick();
    assert.ok(row('b.txt')); assert.ok(row('c.txt'));
    assert.equal(document.activeElement, row('b.txt'));
    assert.equal(tree.scrollTop, 44);
    assert.match(tree.textContent, /上次结果/);
    window.dispatchEvent(new window.Event('focus'));
    await until(() => requests === 4); await tick();
    assert.match(tree.textContent, /只搜索了部分路径.*上次结果/);
    assert.equal(row('partial.txt'), null);
    window.dispatchEvent(new window.Event('focus'));
    await until(() => requests === 5); await tick();
    assert.equal(row('stale.txt'), null);
    assert.equal(document.activeElement, row('b.txt'));
    assert.equal(tree.scrollTop, 44);
  } finally { f.dispose(); }
});

test('replacing a hidden tree owner drops the parked check and rejects the late prior workspace reply', async () => {
  const old = { id: 'parked-old', generation: 'old-generation' }, next = { id: 'parked-new', generation: 'new-generation' };
  const gate = deferred();
  let signal, newOwner = false;
  const f = await fixture({ transport: {
    async list(path, options) {
      if (options.workspace) { assert.deepEqual(options.workspace, old); signal = options.signal; return gate.promise; }
      return { ok: true, workspace: newOwner ? next : old, entries: [{ path: newOwner ? 'current.txt' : 'previous.txt', type: 'file' }] };
    },
  } });
  try {
    window.dispatchEvent(new window.Event('focus'));
    await until(() => signal);
    f.size.width = 480; window.dispatchEvent(new window.Event('resize'));
    assert.equal(signal.aborted, true);
    newOwner = true;
    f.change({ cwd: 'C:/fixture/new-owner', sessionId: 'different-owner', conversationId: 'different' });
    await until(() => f.host.querySelector('[data-file-path="current.txt"]'));
    f.size.width = 840; window.dispatchEvent(new window.Event('resize'));
    gate.resolve({ ok: true, workspace: old, entries: [{ path: 'must-not-return.txt', type: 'file' }] });
    await tick(); await tick();
    assert.ok(f.host.querySelector('[data-file-path="current.txt"]'));
    assert.equal(f.host.querySelector('[data-file-path="must-not-return.txt"]'), null);
    assert.deepEqual(f.calls.list, ['', '', '']);
  } finally { f.dispose(); }
});

test('a backgrounded document retains one soft refresh until its visibility event', async () => {
  const scope = { id: 'background-surface', generation: '1' };
  let file = 'before.txt';
  const f = await fixture({ transport: {
    async list() { return { ok: true, workspace: scope, entries: [{ path: file, type: 'file' }] }; },
  } });
  const before = Object.getOwnPropertyDescriptor(document, 'hidden');
  try {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    file = 'after.txt';
    window.dispatchEvent(new window.Event('focus'));
    await tick();
    assert.deepEqual(f.calls.list, ['']);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new window.Event('visibilitychange'));
    await tick(); await tick();
    assert.ok(f.host.querySelector('[data-file-path="after.txt"]'));
    assert.deepEqual(f.calls.list, ['', '']);
  } finally {
    if (before) Object.defineProperty(document, 'hidden', before);
    else delete document.hidden;
    f.dispose();
  }
});
