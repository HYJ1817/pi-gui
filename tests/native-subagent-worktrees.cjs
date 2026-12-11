const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Readable } = require('node:stream');

let count = 0;
const started = Date.now();
const git = (cwd, ...args) => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(cwd, '.fixture-no-global-config'), GIT_TERMINAL_PROMPT: '0' });
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, env }).trim();
};
const rejected = (fn, code) => assert.rejects(fn, e => e.code === code);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// Git marks .git hidden on Windows; opening an existing hidden file with 'w'
// fails EPERM. r+ models an in-place redirect without changing that file's inode.
function replaceFixtureFile(file, content) {
  const fd = fs.openSync(file, 'r+');
  try { fs.writeFileSync(fd, content); fs.ftruncateSync(fd, Buffer.byteLength(content)); }
  finally { fs.closeSync(fd); }
}
async function check(name, fn) { await fn(); count++; console.log('  ok  ' + name); }

(async () => {
  const { createWorktrees } = await import('../server/worktrees.js');
  const { canonicalPath } = await import('../lib/safe-path.js');
  async function fixture(action) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'native-task-worktrees-'));
    const repo = path.join(canonicalPath(temp), 'repo 中文'), data = path.join(canonicalPath(temp), 'data');
    fs.mkdirSync(repo); fs.mkdirSync(data); fs.mkdirSync(path.join(repo, 'src'));
    git(repo, 'init', '-b', 'main'); git(repo, 'config', 'core.autocrlf', 'false');
    git(repo, 'config', 'user.name', 'Fixture'); git(repo, 'config', 'user.email', 'fixture@example.invalid');
    fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n'); fs.writeFileSync(path.join(repo, 'src/keep.txt'), 'source\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), '*.local\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
    const common = canonicalPath(path.join(repo, '.git')), base = git(repo, 'rev-parse', 'HEAD');
    const state = { cwd: repo, generation: 1, scope: 1, kind: 'classic', activeParent: true, stop: false, maintenance: false,
      cleanup: false, writer: false, lease: false, activated: 0, project: repo,
      parent: { root: repo, cwd: repo, common }, registered: [{ path: repo }, { path: path.join(repo, 'src') }], accepted: new Set(), phases: [], hook: () => {} };
    const grant = () => {
      const acceptedScope = state.scope, generation = state.generation, kind = state.kind;
      return { project: state.project, parent: { ...state.parent }, verify: context => {
        state.phases.push(context.phase); state.hook(context);
        return state.lease && state.scope === acceptedScope && (kind !== 'classic' || state.generation === generation)
          && !state.stop && !state.maintenance && !state.cleanup && !state.writer;
      } };
    };
    const authority = async ({ taskId }, run) => {
      if (!state.accepted.has(taskId) || state.lease) throw Object.assign(Error('task_creation_denied'), { code: 'task_creation_denied' });
      state.lease = true;
      try { return await run(grant()); } finally { state.lease = false; }
    };
    const managers = [];
    const makeManager = overrides => {
      const manager = createWorktrees({ dataDir: data, getProjects: () => state.registered,
        getContext: () => ({ cwd: state.cwd, generation: state.generation }),
        busyReason: () => state.activeParent || state.stop || state.maintenance || state.cleanup || state.writer ? 'workspace_busy' : null,
        activate: async cwd => { state.activated++; state.cwd = cwd; state.generation++; return { ok: true }; },
        withTaskCreation: authority, ...overrides });
      managers.push(manager); return manager;
    };
    const manager = makeManager();
    const entries = () => fs.existsSync(path.join(data, 'worktrees.json')) ? JSON.parse(fs.readFileSync(path.join(data, 'worktrees.json'), 'utf8')).entries : [];
    const request = () => { const taskId = randomUUID(); state.accepted.add(taskId); return { taskId }; };
    const task = (target = manager) => target.createTask(request());
    const publicParent = async () => {
      state.activeParent = false;
      try { return (await manager.create({ nonce: (await manager.prepare({ project: state.project })).nonce })).workspace; }
      finally { state.activeParent = true; }
    };
    const useParent = workspace => {
      state.kind = 'runtime'; state.parent = { root: workspace.path, cwd: workspace.cwd, common, workspaceId: workspace.id, workspaceEpoch: workspace.epoch };
    };
    const noTasks = () => { assert.equal(entries().filter(r => r.taskId).length, 0); assert.equal(git(repo, 'branch', '--list', 'pi-gui/tasks/*'), ''); };
    try { await action({ repo, data, common, base, state, manager, makeManager, entries, request, task, publicParent, useParent, noTasks, grant, authority }); }
    finally { for (const manager of managers) manager.dispose(); fs.rmSync(temp, { recursive: true, force: true }); }
  }

  await check('missing composition-root authority fails closed', () => fixture(async f => {
    const closed = f.makeManager({ withTaskCreation: null });
    await rejected(() => f.task(closed), 'task_creation_unavailable'); f.noTasks();
  }));
  await check('unaccepted task cannot obtain a grant', () => fixture(async f => {
    await rejected(() => f.manager.createTask({ taskId: randomUUID() }), 'task_creation_denied'); f.noTasks();
  }));
  for (const variant of ['no-grant', 'no-verify', 'false', 'async', 'async-reject']) {
    await check(`invalid authority evidence (${variant}) fails closed`, () => fixture(async f => {
      const closed = f.makeManager({ withTaskCreation: async (_, run) => {
        if (variant === 'no-grant') return run(null);
        const grant = f.grant();
        if (variant === 'no-verify') delete grant.verify;
        if (variant === 'false') grant.verify = () => false;
        if (variant === 'async') grant.verify = async () => true;
        if (variant === 'async-reject') grant.verify = async () => { throw Error('fixture validator must be synchronous'); };
        return run(grant);
      } });
      await rejected(() => f.task(closed), 'task_creation_denied'); f.noTasks();
    }));
  }
  await check('task request is closed: no public nonce/path/branch/source/parent', () => fixture(async f => {
    for (const key of ['nonce', 'path', 'branch', 'source', 'parent', 'project']) {
      await rejected(() => f.manager.createTask({ ...f.request(), [key]: 'untrusted' }), 'invalid_request');
    }
    await rejected(() => f.manager.createTask({ taskId: '../escape' }), 'invalid_request'); f.noTasks();
  }));
  await check('task grant is never an HTTP action or request field', () => fixture(async f => {
    for (const body of [{ action: 'createTask', contextGeneration: 1 }, { action: 'create', contextGeneration: 1, taskId: randomUUID() }]) {
      const req = Readable.from([Buffer.from(JSON.stringify(body))]); req.method = 'POST';
      let status, payload;
      await f.manager.handle(req, { writeHead(code) { status = code; }, end(text) { payload = JSON.parse(text); } }, new URL('http://fixture.invalid/api/worktrees'));
      assert.equal(status, 400); assert.equal(payload.code, 'invalid_request');
    }
    f.noTasks();
  }));
  await check('active Classic parent creates internally; public create/open/remove remain busy', () => fixture(async f => {
    const pending = await f.manager.prepare({ project: f.repo });
    const created = await f.task(), workspace = created.workspace;
    assert.equal(created.sourceHash, f.base); assert.match(workspace.branch, /^pi-gui\/tasks\/[0-9a-f-]{36}$/);
    assert.equal(git(workspace.path, 'rev-parse', 'HEAD'), f.base); assert.equal(workspace.health, 'healthy');
    assert.equal(typeof workspace.projectId, 'string'); assert.equal(f.state.activated, 0); assert.equal(f.state.cwd, f.repo);
    await rejected(() => f.manager.create({ nonce: pending.nonce }), 'workspace_busy');
    await rejected(() => f.manager.open({ id: workspace.id, epoch: workspace.epoch }), 'workspace_busy');
    await rejected(() => f.manager.remove({ id: workspace.id, epoch: workspace.epoch }), 'workspace_busy');
    assert.deepEqual(f.state.phases.includes('before-git'), true); assert.deepEqual(f.state.phases.includes('child-health'), true);
    console.log(`    branch=${workspace.branch}, target=managed/repoId/UUID, source=${created.sourceHash.slice(0, 12)}`);
  }));
  await check('dirty/staged/untracked/ignored parent is not copied or modified', () => fixture(async f => {
    fs.writeFileSync(path.join(f.repo, 'file.txt'), 'staged fixture\n'); git(f.repo, 'add', 'file.txt');
    fs.writeFileSync(path.join(f.repo, 'file.txt'), 'dirty fixture\n'); fs.writeFileSync(path.join(f.repo, 'new.txt'), 'untracked fixture');
    fs.writeFileSync(path.join(f.repo, 'secret.local'), 'fixture-only ignored');
    const index = digest(path.join(f.common, 'index')), status = git(f.repo, 'status', '--porcelain=v1', '--ignored');
    const { workspace } = await f.task();
    assert.equal(fs.readFileSync(path.join(workspace.path, 'file.txt'), 'utf8'), 'base\n');
    assert.equal(fs.existsSync(path.join(workspace.path, 'new.txt')), false); assert.equal(fs.existsSync(path.join(workspace.path, 'secret.local')), false);
    assert.equal(digest(path.join(f.common, 'index')), index); assert.equal(git(f.repo, 'status', '--porcelain=v1', '--ignored'), status);
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), f.base); assert.equal(f.state.activated, 0);
    console.log(`    unchanged main index SHA256=${index}`);
  }));
  await check('Runtime parent uses its HEAD, not main HEAD or Classic generation', () => fixture(async f => {
    const parent = await f.publicParent();
    fs.writeFileSync(path.join(parent.path, 'file.txt'), 'runtime parent commit\n'); git(parent.path, 'add', '.'); git(parent.path, 'commit', '-m', 'runtime fixture');
    const parentHead = git(parent.path, 'rev-parse', 'HEAD'); assert.notEqual(parentHead, f.base); f.useParent(parent);
    let changed = false;
    f.state.hook = ({ phase }) => { if (phase === 'parent-owned' && !changed) { changed = true; f.state.generation++; } };
    const result = await f.task();
    assert.equal(result.sourceHash, parentHead); assert.equal(git(result.workspace.path, 'rev-parse', 'HEAD'), parentHead);
    assert.equal(fs.readFileSync(path.join(result.workspace.path, 'file.txt'), 'utf8'), 'runtime parent commit\n');
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), f.base); assert.equal(f.state.activated, 0);
  }));
  await check('registered subproject preserves prefix in task cwd', () => fixture(async f => {
    f.state.project = path.join(f.repo, 'src'); f.state.parent.cwd = f.state.project;
    const result = await f.task(); assert.equal(result.workspace.cwd, path.join(result.workspace.path, 'src'));
    assert.equal(fs.readFileSync(path.join(result.workspace.cwd, 'keep.txt'), 'utf8'), 'source\n'); assert.equal(f.state.activated, 0);
  }));
  for (const blocker of ['stop', 'maintenance', 'cleanup', 'writer']) {
    await check(`${blocker} is not exempted with an active parent`, () => fixture(async f => {
      f.state[blocker] = true; await rejected(() => f.task(), 'task_creation_denied'); f.noTasks();
    }));
  }
  await check('common-dir lease must stay held for every phase', () => fixture(async f => {
    f.state.hook = ({ phase }) => { if (phase === 'task-branch') f.state.lease = false; };
    await rejected(() => f.task(), 'task_creation_denied'); f.noTasks();
  }));
  await check('Classic generation change during await is rejected by its scoped grant', () => fixture(async f => {
    let changed = false; f.state.hook = ({ phase }) => { if (phase === 'task-branch' && !changed) { changed = true; f.state.generation++; } };
    await rejected(() => f.task(), 'task_creation_denied'); f.noTasks();
  }));
  const phases = ['queued', 'project', 'parent-repository', 'source', 'parent-admin', 'parent-inventory', 'parent-branch', 'parent-proved',
    'task-branch', 'before-path', 'before-write', 'before-write-inventory', 'before-write-branch', 'before-journal', 'before-git', 'git-launch', 'git-added', 'child-admin', 'child-health', 'complete'];
  for (const phase of phases) {
    await check(`scope revoked at ${phase} cannot produce an authorized success`, () => fixture(async f => {
      let revoked = false; f.state.hook = current => { if (current.phase === phase && !revoked) { revoked = true; f.state.scope++; } };
      const journaled = ['before-git', 'git-launch', 'git-added', 'child-admin', 'child-health', 'complete'].includes(phase);
      await rejected(() => f.task(), journaled ? 'partial_creation' : 'task_creation_denied'); assert.equal(revoked, true);
      if (!journaled) f.noTasks();
      else {
        const record = f.entries().find(r => r.taskId); assert.equal(record.health, 'unavailable');
        const retained = path.join(f.data, 'worktrees', record.repoId, record.id);
        const afterGit = !['before-git', 'git-launch'].includes(phase);
        assert.equal(fs.existsSync(retained), afterGit);
        if (afterGit) assert.equal(git(retained, 'rev-parse', 'HEAD'), f.base);
      }
      assert.equal(f.state.activated, 0);
    }));
  }
  for (const phase of ['task-branch', 'before-write', 'before-git', 'git-added']) {
    await check(`source HEAD changes at ${phase}: refuse or retain partial, never rebase`, () => fixture(async f => {
      const alternate = git(f.repo, 'commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'alternate fixture');
      let changed = false; f.state.hook = current => { if (current.phase === phase && !changed) { changed = true; git(f.repo, 'update-ref', 'refs/heads/main', alternate); } };
      const journaled = ['before-git', 'git-added'].includes(phase);
      await rejected(() => f.task(), journaled ? 'partial_creation' : 'task_source_changed'); assert.equal(changed, true);
      if (!journaled) f.noTasks();
      else {
        const record = f.entries().find(r => r.taskId); assert.equal(record.sourceHash, f.base); assert.equal(record.health, 'unavailable');
        const retained = path.join(f.data, 'worktrees', record.repoId, record.id);
        assert.equal(fs.existsSync(retained), phase === 'git-added');
        if (phase === 'git-added') assert.equal(git(retained, 'rev-parse', 'HEAD'), f.base);
      }
    }));
  }
  await check('unregistered project is refused without task artifacts', () => fixture(async f => {
    f.state.project = path.dirname(f.repo); await rejected(() => f.task(), 'unknown_project'); f.noTasks();
  }));
  await check('registered non-Git project is not initialized or granted fake isolation', () => fixture(async f => {
    const plain = path.join(path.dirname(f.repo), 'plain'); fs.mkdirSync(plain); f.state.registered.push({ path: plain });
    f.state.project = plain; f.state.parent = { root: plain, cwd: plain, common: plain };
    await rejected(() => f.task(), 'not_git'); assert.equal(fs.existsSync(path.join(plain, '.git')), false); f.noTasks();
  }));
  await check('wrong common directory cannot borrow a registered repo', () => fixture(async f => {
    f.state.parent.common = f.data; await rejected(() => f.task(), 'invalid_project'); f.noTasks();
  }));
  await check('missing parent path is refused', () => fixture(async f => {
    f.state.parent.root = path.join(f.repo, 'missing'); f.state.parent.cwd = f.state.parent.root;
    await rejected(() => f.task(), 'unsafe_path'); f.noTasks();
  }));
  await check('managed Runtime parent requires matching workspace id and epoch', () => fixture(async f => {
    const parent = await f.publicParent(); f.useParent(parent); f.state.parent.workspaceEpoch = randomUUID();
    await rejected(() => f.task(), 'stale_workspace'); f.noTasks();
    delete f.state.parent.workspaceId; await rejected(() => f.task(), 'stale_workspace'); f.noTasks();
  }));
  await check('external worktree is not silently claimed as a managed parent', () => fixture(async f => {
    const external = path.join(path.dirname(f.repo), 'external'); git(f.repo, 'worktree', 'add', '-b', 'external-fixture', external, f.base);
    f.state.parent = { root: external, cwd: external, common: f.common };
    await rejected(() => f.task(), 'unknown_workspace'); f.noTasks();
  }));
  await check('locked managed parent is refused', () => fixture(async f => {
    const parent = await f.publicParent(); f.useParent(parent); git(f.repo, 'worktree', 'lock', parent.path);
    await rejected(() => f.task(), 'worktree_locked'); f.noTasks();
  }));
  await check('parent .git marker redirected in place during await is refused', () => fixture(async f => {
    const parent = await f.publicParent(); f.useParent(parent); const marker = path.join(parent.path, '.git'), original = fs.readFileSync(marker);
    let changed = false; f.state.hook = ({ phase }) => { if (phase === 'task-branch' && !changed) { changed = true; replaceFixtureFile(marker, 'gitdir: missing-administration\n'); } };
    try { await rejected(() => f.task(), 'unsafe_path'); f.noTasks(); } finally { replaceFixtureFile(marker, original); }
  }));
  await check('junction/symlink parent alias cannot replace canonical owner', () => fixture(async f => {
    const alias = path.join(path.dirname(f.repo), 'alias'); fs.symlinkSync(f.repo, alias, process.platform === 'win32' ? 'junction' : 'dir');
    f.state.parent.root = alias; f.state.parent.cwd = alias; await rejected(() => f.task(), 'unsafe_path'); f.noTasks();
  }));
  await check('storage path replacement during await is refused', () => fixture(async f => {
    const foreign = path.join(path.dirname(f.repo), 'foreign'); fs.mkdirSync(foreign);
    let replaced = false; f.state.hook = ({ phase }) => {
      if (phase === 'before-write' && !replaced) {
        replaced = true; const root = path.join(f.data, 'worktrees'); fs.renameSync(root, root + '-kept');
        fs.symlinkSync(foreign, root, process.platform === 'win32' ? 'junction' : 'dir');
      }
    };
    await rejected(() => f.task(), 'unsafe_path'); f.noTasks(); assert.deepEqual(fs.readdirSync(foreign), []);
  }));
  await check('damaged manifest fails closed without overwrite', () => fixture(async f => {
    f.manager.dispose(); const manifest = path.join(f.data, 'worktrees.json'); fs.writeFileSync(manifest, '{broken');
    const closed = f.makeManager(); await rejected(() => f.task(closed), 'metadata_invalid'); assert.equal(fs.readFileSync(manifest, 'utf8'), '{broken');
    assert.equal(git(f.repo, 'branch', '--list', 'pi-gui/tasks/*'), '');
  }));
  await check('branch race after journal preserves branch and partial intent', () => fixture(async f => {
    let inserted = false; f.state.hook = ({ phase }) => {
      if (phase === 'before-git' && !inserted) { inserted = true; const record = f.entries().find(r => r.taskId); git(f.repo, 'branch', record.branch, f.base); }
    };
    await rejected(() => f.task(), 'partial_creation');
    const record = f.entries().find(r => r.taskId); assert.equal(record.health, 'unavailable'); assert.equal(git(f.repo, 'rev-parse', record.branch), f.base);
    assert.equal(fs.existsSync(path.join(f.data, 'worktrees', record.repoId, record.id)), false);
  }));
  await check('occupied target after journal is preserved, never overwritten', () => fixture(async f => {
    f.state.hook = ({ phase }) => {
      if (phase === 'git-launch') {
        const record = f.entries().find(r => r.taskId), dir = path.join(f.data, 'worktrees', record.repoId, record.id);
        fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'keep.txt'), 'foreign fixture');
      }
    };
    await rejected(() => f.task(), 'partial_creation');
    const record = f.entries().find(r => r.taskId); assert.equal(record.health, 'unavailable');
    assert.equal(fs.readFileSync(path.join(f.data, 'worktrees', record.repoId, record.id, 'keep.txt'), 'utf8'), 'foreign fixture');
  }));
  await check('same task cannot allocate a second worktree, including after restart', () => fixture(async f => {
    const request = f.request(), result = await f.manager.createTask(request);
    await rejected(() => f.manager.createTask(request), 'task_workspace_exists');
    f.manager.dispose(); const resumed = f.makeManager(); await rejected(() => resumed.createTask(request), 'task_workspace_exists');
    assert.equal(f.entries().filter(r => r.taskId).length, 1); assert.equal(git(result.workspace.path, 'rev-parse', 'HEAD'), f.base);
  }));
  await check('grant path snapshot cannot be retargeted while queued', () => fixture(async f => {
    const manager = f.makeManager({ withTaskCreation: async (_, run) => {
      f.state.lease = true;
      try { const grant = f.grant(), pending = run(grant); grant.parent.root = f.data; grant.parent.cwd = f.data; return await pending; }
      finally { f.state.lease = false; }
    } });
    const result = await f.task(manager); assert.equal(result.sourceHash, f.base); assert.equal(git(result.workspace.path, 'rev-parse', 'HEAD'), f.base);
  }));
  await check('authority returning early cannot leave an unowned operation running', () => fixture(async f => {
    const manager = f.makeManager({ withTaskCreation: async (_, run) => { f.state.lease = true; void run(f.grant()); } });
    await rejected(() => f.task(manager), 'task_creation_denied'); f.noTasks();
  }));
  await check('registration revoked after await prevents creation', () => fixture(async f => {
    f.state.hook = ({ phase }) => { if (phase === 'task-branch') f.state.registered = []; };
    await rejected(() => f.task(), 'unknown_project'); f.noTasks();
  }));
  await check('task id is snapshotted before authority and queue awaits', () => fixture(async f => {
    const request = f.request(), acceptedId = request.taskId;
    const manager = f.makeManager({ withTaskCreation: async (accepted, run) => {
      assert.equal(accepted.taskId, acceptedId); request.taskId = randomUUID(); return f.authority(accepted, run);
    } });
    await manager.createTask(request); assert.equal(f.entries().find(r => r.taskId).taskId, acceptedId);
    assert.notEqual(request.taskId, acceptedId);
  }));
  await check('post-add child directory replacement cannot become the captured identity', () => fixture(async f => {
    let replaced = false;
    f.state.hook = ({ phase }) => {
      if (phase === 'git-added' && !replaced) {
        replaced = true;
        const r = f.entries().find(r => r.taskId), dir = path.join(f.data, 'worktrees', r.repoId, r.id);
        const marker = fs.readFileSync(path.join(dir, '.git'));
        fs.renameSync(dir, dir + '-kept'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, '.git'), marker);
        fs.writeFileSync(path.join(dir, 'keep.txt'), 'replacement fixture');
      }
    };
    await rejected(() => f.task(), 'partial_creation'); assert.equal(replaced, true);
    const r = f.entries().find(r => r.taskId), dir = path.join(f.data, 'worktrees', r.repoId, r.id);
    assert.equal(r.health, 'unavailable'); assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'replacement fixture');
    assert.equal(fs.existsSync(dir + '-kept'), true); assert.equal(git(f.repo, 'rev-parse', r.branch), f.base);
  }));
  for (const phase of ['before-git', 'child-health']) {
    await check(`Stop during ${phase} is not waived by an already accepted task`, () => fixture(async f => {
      f.state.hook = current => { if (current.phase === phase) f.state.stop = true; };
      await rejected(() => f.task(), 'partial_creation'); const r = f.entries().find(r => r.taskId);
      assert.equal(r.health, 'unavailable'); assert.equal(f.state.activated, 0);
    }));
  }
  await check('Runtime source movement is detected independently of main HEAD', () => fixture(async f => {
    const parent = await f.publicParent(); f.useParent(parent);
    const alternate = git(parent.path, 'commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'runtime alternate fixture');
    let changed = false; f.state.hook = ({ phase }) => {
      if (phase === 'task-branch' && !changed) { changed = true; git(parent.path, 'update-ref', `refs/heads/${parent.branch}`, alternate); }
    };
    await rejected(() => f.task(), 'task_source_changed'); assert.equal(changed, true); f.noTasks();
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), f.base);
  }));
  await check('task admission shares the existing Candidate/workspace lifecycle queue', () => fixture(async f => {
    f.state.activeParent = false;
    const plan = await f.manager.prepareCandidate({ project: f.repo }, f.state.generation);
    let release, entered;
    const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
    const creating = f.manager.createCandidate({ nonce: plan.nonce }, f.state.generation, async () => { entered(); await gate; });
    await started;
    let taskGranted;
    const granted = new Promise(resolve => { taskGranted = resolve; });
    f.state.hook = ({ phase }) => { if (phase === 'authorized') taskGranted(); };
    const refusal = rejected(() => f.task(), 'task_creation_denied'); await granted;
    assert.equal(f.entries().length, 0); f.state.scope++; release();
    const candidate = await creating; await refusal;
    assert.equal(candidate.ok, true); f.noTasks(); assert.equal(f.entries().length, 1);
  }));
  await check('one capability cannot invoke the task operation twice', () => fixture(async f => {
    const manager = f.makeManager({ withTaskCreation: async (_, run) => {
      f.state.lease = true; void run(f.grant()); return run(f.grant());
    } });
    await rejected(() => f.task(manager), 'task_creation_denied'); f.noTasks();
  }));
  await check('persisted malformed/duplicate task associations fail closed without rewrite', () => fixture(async f => {
    await f.task(); f.manager.dispose(); const manifest = path.join(f.data, 'worktrees.json'), original = f.entries();
    for (const entries of [[{ ...original[0], taskId: '../escape' }], [...original, { ...original[0], id: randomUUID(), epoch: randomUUID() }]]) {
      const raw = JSON.stringify({ version: 1, entries }); fs.writeFileSync(manifest, raw);
      const closed = f.makeManager(); await rejected(() => f.task(closed), 'metadata_invalid'); assert.equal(fs.readFileSync(manifest, 'utf8'), raw); closed.dispose();
    }
  }));
  console.log(`Native task worktrees: ${count}/${count} passed (${process.platform}, real Git fixtures, ${Date.now() - started}ms)`);
})().catch(error => { console.error(error); console.error(`Native task worktrees: stopped after ${count} passing checks`); process.exitCode = 1; });
