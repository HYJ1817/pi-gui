import fs from 'node:fs';
import path from 'node:path';
import { runGit } from '../../lib/git.js';
import { repository, samePath } from '../../lib/git-worktree.js';
import { syncGitCommonKey } from '../../lib/git-common.js';
import { check, closed, hash, directory, relative, read, validateBytes, materialPath,
  describe, maxFile, maxFiles, manifest, writeFiles, snapshot } from './material.js';

// No checkout, status, external diff, user filters, hooks or network transport.
// A source path is never passed to a Git writer. Private indexes start unborn.
async function git(cwd, args, { input = null, binary = false, okCodes = [0] } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_ATTR_NOSYSTEM: '1' });
  const result = await runGit(cwd, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'submodule.recurse=false', '-c', 'gc.auto=0', '-c', 'core.longpaths=true', ...args],
  { env, timeout: 10000, input, binary: true, maxBytes: binary ? maxFile : 1024 * 1024, okCodes });
  check(result.ok && !result.truncated && !result.timedOut, result.noGit ? 'git_unavailable' : 'git_failed');
  if (binary) return result.stdout;
  const text = result.stdout.toString('utf8');
  check(!text.includes('\ufffd'), 'unsupported_encoding');
  return text;
}

const fields = text => text.split('\0').filter(Boolean);
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
function parseEntries(text, index) {
  const entries = new Map();
  for (const line of fields(text)) {
    const tab = line.indexOf('\t');
    const [mode, kind, value] = line.slice(0, tab).split(' ');
    const name = line.slice(tab + 1);
    check(tab > 0 && !entries.has(name) && (!index || value === '0'), 'index_conflict');
    const id = index ? kind : value;
    check(oid.test(id), 'git_failed');
    entries.set(name, { mode, id });
  }
  return entries;
}

export function selection(files) {
  check(Array.isArray(files) && files.length && files.length <= maxFiles);
  const seen = new Set();
  return files.map(entry => {
    check(closed(entry, ['path', 'layer']) && ['worktree', 'index', 'head', 'absent'].includes(entry.layer));
    const name = relative(entry.path), key = name.toUpperCase();
    check(![...seen].some(other => key === other || key.startsWith(other + '/') || other.startsWith(key + '/')), 'path_conflict');
    seen.add(key);
    return { path: name, layer: entry.layer };
  });
}

export async function source(scope, files) {
  const { cwd, common, guard } = scope;
  guard();
  const repo = await repository(cwd);
  guard();
  check(!repo.prefix && samePath(cwd, repo.root) && samePath(common, repo.common), 'wrong_repository');
  const query = async (...args) => {
    const text = await git(cwd, args);
    guard();
    return text;
  };
  // Read the current branch and all shared refs in one snapshot. A detached
  // or ambiguous HEAD cannot authorize an implementation against a guessed tip.
  const listRefs = () => query('for-each-ref', '--format=%(HEAD) %(objecttype) %(objectname) %(refname)');
  const refText = await listRefs();
  const current = refText.split(/\r?\n/).filter(line => line.startsWith('* '));
  check(current.length === 1, 'unsupported_head');
  const [, type, commit, branch] = current[0].split(' ');
  check(type === 'commit' && oid.test(commit), 'unsupported_head');
  check(branch.startsWith('refs/heads/') && !branch.includes('..') && !/[\\:\x00-\x1f]/.test(branch), 'unsupported_head');
  const unlocked = () => {
    const locks = [path.join(scope.admin, 'index.lock'), path.join(scope.admin, 'HEAD.lock'),
      path.join(common, 'packed-refs.lock'), path.join(common, branch + '.lock')];
    check(!locks.some(file => fs.lstatSync(file, { throwIfNoEntry: false })), 'git_busy');
  };
  unlocked();
  guard('refs_read');
  const refs = hash(refText);
  const indexWitness = () => {
    const file = path.join(scope.admin, 'index');
    return fs.lstatSync(file, { throwIfNoEntry: false }) ? hash(read(file, 4 * 1024 * 1024)) : null;
  };
  const originalIndex = indexWitness();
  const head = parseEntries(await query('ls-tree', '-rz', commit), false);
  const index = parseEntries(await query('ls-files', '-z', '--stage'), true);
  const others = new Set(fields(await query('ls-files', '-z', '--others', '--exclude-standard')));
  const ignored = fields(await query('ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'));
  const blocked = await git(cwd, ['check-ignore', '-z', '--no-index', '--stdin'],
    { input: files.map(f => f.path + '\0').join(''), okCodes: [0, 1] });
  guard();
  check(!blocked, 'ignored_material');
  const blobs = new Map();
  for (const { path: name, layer } of files) {
    if (!['head', 'index'].includes(layer)) continue;
    const entry = layer === 'head' ? head.get(name) : index.get(name);
    check(entry, 'material_unavailable');
    check(entry.mode === '100644', 'unsupported_mode');
    if (!blobs.has(entry.id)) {
      blobs.set(entry.id, await git(cwd, ['cat-file', 'blob', entry.id], { binary: true }));
      guard();
    }
  }
  check(refText === await listRefs() && originalIndex === indexWitness(), 'baseline_changed');
  // Read worktree bytes only after the final await, against the same authority.
  const omitted = new Set([...head.keys(), ...index.keys(), ...others]);
  const contents = new Map(), selected = [];
  for (const { path: name, layer } of files) {
    const h = head.get(name), i = index.get(name);
    check([h, i].every(entry => !entry || entry.mode === '100644'), 'unsupported_mode');
    const target = materialPath(cwd, name);
    const st = fs.lstatSync(target, { throwIfNoEntry: false });
    check(!st || (st.isFile() && !(st.mode & 0o111)), 'unsupported_file');
    let bytes;
    if (layer === 'absent') {
      check(!st && !i && !h && !others.has(name), 'material_present');
    } else if (layer === 'worktree') {
      check(i || others.has(name), 'material_unavailable');
      if (st) bytes = read(target);
    } else {
      const entry = layer === 'head' ? h : i;
      bytes = blobs.get(entry.id);
      check(bytes, 'material_unavailable');
    }
    if (bytes) contents.set(name, validateBytes(bytes));
    selected.push({ path: name, layer, head: h?.id ?? null, index: i?.id ?? null,
      untracked: others.has(name), material: describe(bytes) });
    omitted.delete(name);
  }
  manifest(contents);
  unlocked();
  const excluded = [...omitted].sort();
  const baseline = { commit, branch, refs, selected, ignoredCount: ignored.length,
    excluded: excluded.slice(0, 100), excludedCount: excluded.length };
  return { contents, baseline, baselineId: hash([scope.identity, baseline, excluded]) };
}

// Separate repositories avoid adding any refs, objects or admin registrations to
// the source. Pin all private Git metadata, including HEAD and the real index.
export function treeIdentity(root) {
  const admin = path.join(root, '.git');
  const identities = [directory(root), directory(admin)];
  check(samePath(syncGitCommonKey(root), admin), 'tree_changed');
  let budget = 8 * 1024 * 1024;
  function visit(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const target = path.join(dir, name);
      check(identities.length < 512, 'tree_changed');
      const st = fs.lstatSync(target);
      if (st.isDirectory()) {
        identities.push([name, directory(target)]);
        visit(target);
      } else {
        const bytes = read(target, Math.min(budget, maxFile + 8192));
        budget -= bytes.length;
        identities.push([path.relative(admin, target), hash(bytes)]);
      }
    }
  }
  visit(admin);
  return hash(identities);
}

export async function createTree(root, contents, guard) {
  guard();
  fs.mkdirSync(root, { mode: 0o700 });
  const identity = directory(root);
  const verify = () => {
    guard();
    check(directory(root) === identity, 'directory_changed');
  };
  await git(root, ['init', '--quiet', '--template=', '--initial-branch=implementation']);
  verify();
  const admin = directory(path.join(root, '.git'));
  writeFiles(root, contents);
  if (contents.size) {
    const names = [...contents.keys()];
    const ids = (await git(root, ['hash-object', '-w', '--no-filters', '--', ...names])).trim().split(/\r?\n/);
    verify();
    check(ids.length === names.length && ids.every(id => oid.test(id)), 'git_failed');
    check(directory(path.join(root, '.git')) === admin, 'directory_changed');
    const input = names.map((name, n) => '100644 ' + ids[n] + '\t' + name + '\0').join('');
    await git(root, ['update-index', '-z', '--index-info'], { input });
    verify();
    check(directory(path.join(root, '.git')) === admin, 'directory_changed');
    const index = parseEntries(await git(root, ['ls-files', '-z', '--stage']), true);
    verify();
    check(index.size === names.length && names.every((name, n) => index.get(name)?.id === ids[n]), 'index_mismatch');
  }
  check(hash(manifest(snapshot(root, new Set(contents.keys())))) === hash(manifest(contents)), 'tree_changed');
  return treeIdentity(root);
}
