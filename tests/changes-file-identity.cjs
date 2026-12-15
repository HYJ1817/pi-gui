'use strict';
/* F7: the Changes "查看文件" action must bind the workspace identity that
 * rendered the row. A click whose dynamic import resolves after the workspace,
 * worktree, generation or runtime owner moved on must not open a same-named
 * file in the replacement scope. In-memory Git status; Files uses TEMP below. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));
const until = async (fn, label = 'state') => { for (let i = 0; i < 200; i++) { if (await fn()) return; await tick(10); } throw new Error(label + ' timeout'); };
let checks = 0;
const ok = (name, value) => { assert.ok(typeof value === 'function' ? value() : value, name); checks++; console.log('  ok   ' + name); };

async function main() {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'http://127.0.0.1/' });
  Object.assign(global, {
    window: dom.window, document: dom.window.document,
    localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage,
    MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
  });
  const { S } = await import('../public/state.js');
  const { initRightPane } = await import('../public/right-pane.js');
  const { configureSecondaryPane } = await import('../public/ui/secondary-surface.js');
  const { setGitConversationScope } = await import('../public/api.js');
  const { openChangesPanel, refreshGitNow } = await import('../public/git.js');

  const pane = initRightPane();
  configureSecondaryPane(pane);
  setGitConversationScope(null);

  const diffBody = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,3 @@\n+alpha\n+beta\n context\n';
  let changedPath = 'a.txt';
  const statusFiles = () => [{ path: changedPath, status: 'M', staged: false, untracked: false, additions: 2, deletions: 0 }];
  // Count any file metadata read: a view-file open that passes the identity
  // binding reaches the Files transport, which is exactly what we are guarding.
  let fileMetadataReads = 0;
  global.fetch = async url => {
    const u = String(url);
    if (u.endsWith('/api/git/status')) return { json: async () => ({ ok: true, isRepo: true, projectRoot: S.cwd, files: statusFiles() }) };
    if (u.endsWith('/api/git/diff')) return { json: async () => ({ ok: true, isRepo: true, path: 'a.txt', untracked: false, isDir: false, binary: false, staged: '', working: diffBody, truncated: false, limit: 524288, notice: '', context: null }) };
    if (u.includes('/api/files/metadata') || u.includes('/api/files/document') || u.includes('/api/files/content')) { fileMetadataReads++; return { json: async () => ({ ok: false }) }; }
    if (u.includes('/api/files')) return { json: async () => ({ ok: true, entries: [], workspace: null }) };
    return { json: async () => ({ ok: true }) };
  };
  const resetWorkspace = (cwd, generation, session = 'classic-a') => {
    S.cwd = cwd; S.workspaceGeneration = generation; S.state = { sessionId: session };
    S.switching = false; S.bridgeState = 'ready'; S.hasProject = true; S.submitting = false; S.stopping = false;
  };

  try {
    /* Scenario 1: generation advances between click and import resolution. */
    resetWorkspace('C:\\fixture-ws-a', 1);
    await openChangesPanel();
    await refreshGitNow();
    await until(() => pane.root.querySelector('.chg-view-file'), 'view-file button');
    const before = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    // Advance the generation synchronously in the same turn the async import runs.
    resetWorkspace('C:\\fixture-ws-a', 2);
    document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
    await tick(40);
    ok('generation change during import resolution does not read the file', () => fileMetadataReads === before);

    /* Scenario 2: worktree (cwd) replacement during import resolution. */
    resetWorkspace('C:\\fixture-ws-b', 3);
    document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
    await openChangesPanel();
    await refreshGitNow();
    await until(() => pane.root.querySelector('.chg-view-file'), 'view-file button remount');
    const before2 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    resetWorkspace('C:\\fixture-ws-c', 3); // same generation, different worktree
    await tick(40);
    ok('worktree replacement during import resolution does not read the file', () => fileMetadataReads === before2);

    /* Scenario 3: conversation scope change during import resolution. */
    resetWorkspace('C:\\fixture-ws-c', 4);
    document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
    await openChangesPanel();
    await refreshGitNow();
    await until(() => pane.root.querySelector('.chg-view-file'), 'view-file button scope');
    const before3 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    setGitConversationScope('other-conversation');
    await tick(40);
    ok('conversation scope change during import resolution does not read the file', () => fileMetadataReads === before3);
    setGitConversationScope(null);

    /* Scenario 4: a click in a stable workspace is allowed to proceed. */
    resetWorkspace('C:\\fixture-ws-d', 5);
    document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
    await openChangesPanel();
    await refreshGitNow();
    await until(() => pane.root.querySelector('.chg-view-file'), 'view-file button stable');
    const before4 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    await tick(60);
    // The identity binding must not block a legitimate click. Whether the file
    // opens depends on metadata, but the click must reach the Files transport
    // (a metadata or document read), proving it was not incorrectly refused.
    ok('stable workspace click reaches the file transport', () => fileMetadataReads > before4);

    /* Runtime-scope scenarios: the conversation belongs to a runtime whose
     * owner fields (runtime generation, workspace epoch, session) and whose
     * worktree cwd are the identity being bound. Seeds follow the real store
     * contract: owner fields on both item.owner and the item's workspace. */
    const { runtimeStore } = await import('../public/runtime-state.js');
    const runtimeOwner = (id, gen = 'rt-gen-1', epoch = 'epoch-1', session = 'rt-session-1') => ({
      backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id,
      workspaceEpoch: epoch, conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: gen, sessionId: session,
    });
    const runtimeItem = (id, over = {}) => ({
      conversationId: id, createdAt: '2026-01-01T00:00:00.000Z',
      workspace: { branch: 'branch', projectId: 'project', cwd: 'C:\\fixture-runtime-ws' },
      owner: runtimeOwner(id), lifecycle: 'ready', activity: 'idle', attention: false,
      error: null, stop: null, revision: 1, ...over,
    });
    const reseedRuntime = (id, over = {}) => {
      runtimeStore.seed({ backendInstance: 'backend', items: [runtimeItem(id, over)] });
    };
    const openRuntimeRow = async (id, label) => {
      setGitConversationScope(id);
      document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
      await openChangesPanel();
      await refreshGitNow();
      await until(() => pane.root.querySelector('.chg-view-file'), 'view-file ' + label);
    };

    /* Scenario 5: runtime owner replacement (same runtimeId, new generation)
     * during import resolution must not read the file — the row belongs to the
     * retired generation. */
    resetWorkspace('C:\\fixture-runtime-ws', 6);
    reseedRuntime('conv-r');
    await openRuntimeRow('conv-r', 'runtime owner replacement');
    const before5 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    reseedRuntime('conv-r', { owner: runtimeOwner('conv-r', 'rt-gen-2') });
    await tick(40);
    ok('runtime owner generation replacement does not read the file', () => fileMetadataReads === before5);

    /* Scenario 6: runtime workspace epoch replacement — the workspace identity
     * moved under the same conversation. */
    reseedRuntime('conv-r');
    await openRuntimeRow('conv-r', 'runtime epoch replacement');
    const before6 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    reseedRuntime('conv-r', { owner: runtimeOwner('conv-r', 'rt-gen-1', 'epoch-2') });
    await tick(40);
    ok('runtime workspace epoch replacement does not read the file', () => fileMetadataReads === before6);

    /* Scenario 7: runtime session replacement — a new pi session under the
     * same conversation must not inherit the row's file reference. */
    reseedRuntime('conv-r');
    await openRuntimeRow('conv-r', 'runtime session replacement');
    const before7 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    reseedRuntime('conv-r', { owner: runtimeOwner('conv-r', 'rt-gen-1', 'epoch-1', 'rt-session-2') });
    await tick(40);
    ok('runtime session replacement does not read the file', () => fileMetadataReads === before7);

    /* Scenario 8: runtime worktree cwd replacement — the file belongs to the
     * worktree that rendered it; a same-named file in the replacement cwd
     * must never be opened. */
    reseedRuntime('conv-r');
    await openRuntimeRow('conv-r', 'runtime cwd replacement');
    const before8 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    reseedRuntime('conv-r', { workspace: { branch: 'branch', projectId: 'project', cwd: 'C:\\fixture-runtime-ws-other' } });
    await tick(40);
    ok('runtime worktree cwd replacement does not read the file', () => fileMetadataReads === before8);

    /* Scenario 9: a stable runtime click reaches the file transport — the
     * binding must not refuse legitimate opens in the runtime scope either. */
    reseedRuntime('conv-r');
    await openRuntimeRow('conv-r', 'runtime stable');
    const before9 = fileMetadataReads;
    pane.root.querySelector('.chg-view-file').click();
    await tick(60);
    ok('stable runtime click reaches the file transport', () => fileMetadataReads > before9);
    setGitConversationScope(null);

    // Drive Changes -> Files -> Search using the real Files handler. A local
    // junction runs without Windows symlink privileges; POSIX also covers a
    // relative link to a regular file. No target data is needed for either.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-link-display-'));
    const fetchFixture = global.fetch;
    try {
      const root = fs.realpathSync.native(temp);
      fs.mkdirSync(path.join(root, 'docs'));
      fs.writeFileSync(path.join(root, 'docs', 'note.txt'), 'fixture content');
      fs.symlinkSync(path.join(root, 'docs'), path.join(root, 'alias'), 'junction');
      fs.symlinkSync(path.join(root, 'docs'), path.join(root, '.hidden-alias'), 'junction');
      if (process.platform !== 'win32') fs.symlinkSync('docs/note.txt', path.join(root, 'alias.txt'));
      const { createFiles } = await import('../server/files.js');
      const files = createFiles({ scopeForRequest: async () => ({ root, scopeId: 'files', generation: '7' }) });
      const calls = [];
      global.fetch = async (input, init) => {
        const url = new URL(input, 'http://fixture.local');
        if (!url.pathname.startsWith('/api/files')) return fetchFixture(input, init);
        const call = { route: url.pathname };
        calls.push(call);
        const req = { method: 'GET', headers: {}, url: url.pathname + url.search };
        await files.handle(req, {
          writeHead(status) { call.status = status; },
          end(text) { call.body = JSON.parse(text); },
        }, url);
        return { status: call.status, ok: call.status === 200, json: async () => call.body };
      };
      changedPath = 'alias';
      resetWorkspace(root, 7, 'files');
      document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
      await openChangesPanel();
      await refreshGitNow();
      const find = selector => pane.root.querySelector(selector);
      await until(() => find('.chg-path')?.textContent === changedPath, 'link change');
      find('.chg-view-file').click();
      const note = () => find('.files-preview-note[role="status"]');
      const row = name => find(`.files-entry[data-file-path="${name}"]`);
      await until(() => note() && row('alias'), 'link preview via Changes');
      ok('查看文件 describes the link, not a file error, a target read, or an open command', () =>
        note().textContent.includes('符号链接') && note().textContent.includes('docs')
        && !note().textContent.includes(root) && !find('.fp-file-menu,.files-preview-open'));
      ok('the tree labels the link as a non-expandable leaf and respects hidden items', () =>
        row('alias').textContent.includes('符号链接') && !row('alias').hasAttribute('aria-expanded') && !row('.hidden-alias'));
      const input = find('.files-search-input');
      const search = async query => {
        input.value = query;
        input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await until(() => find('.files-tree').getAttribute('aria-busy') === 'false', 'file search');
      };
      await search('alias');
      ok('search includes link names as leaves without walking the linked directory', () =>
        row('alias')?.textContent.includes('符号链接') && !row('alias/note.txt') && !row('.hidden-alias'));
      const selected = process.platform === 'win32' ? 'alias' : 'alias.txt';
      const prior = note();
      row(selected).click();
      await until(() => note() && note() !== prior, 'link preview via search');
      ok('search selection displays only project-relative link metadata',
        () => note().textContent.includes(selected === 'alias' ? 'docs' : 'docs/note.txt')
          && calls.every(call => !JSON.stringify(call.body).includes(root)));
      await search('note.txt');
      ok('the original path is the only regular hit; link selection never reads target bytes',
        () => row('docs/note.txt') && pane.root.querySelectorAll('.files-entry').length === 1
          && calls.every(call => ['/api/files', '/api/files/metadata', '/api/files/search'].includes(call.route)));
      await search('');
      const priorSearch = note();
      row('alias').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await until(() => note() && note() !== priorSearch, 'link preview by keyboard');
      ok('tree Enter uses the same notice without creating a target tab', () =>
        !find('.files-tab[data-file-tab="docs"]') && !find('.files-tab[data-file-tab="docs/note.txt"]'));
    } finally {
      global.fetch = fetchFixture;
      fs.rmSync(temp, { recursive: true, force: true });
    }

    console.log(`\nChanges file identity: ${checks}/${checks}`);
  } finally {
    pane.close();
    dom.window.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
