import fs from 'node:fs';
import path from 'node:path';
import { runGit } from '../../lib/git.js';
import { normalizeForCompare } from '../../lib/safe-path.js';
import { decode, directory, FILE_LIMIT, hash, MaterialError, requireFact, stamp } from './files.js';

const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const samePath = (a, b) => normalizeForCompare(a) === normalizeForCompare(b);

function metadata(file, maxBytes) {
  const s = stat(file);
  requireFact(s?.isFile() && s.nlink === 1 && s.size <= maxBytes, 'git_scope');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const current = fs.fstatSync(fd);
    requireFact(current.dev === s.dev && current.ino === s.ino && current.size === s.size, 'git_scope');
    const raw = Buffer.alloc(s.size);
    requireFact(fs.readSync(fd, raw) === s.size && fs.fstatSync(fd).ctimeMs === s.ctimeMs, 'git_scope');
    return raw;
  } finally { fs.closeSync(fd); }
}

function markerText(file) {
  const raw = metadata(file, 4096);
  const text = raw.toString('utf8').trim();
  requireFact(Buffer.from(raw.toString('utf8')).equals(raw) && text && !/[\0\r\n]/.test(text), 'git_scope');
  return text;
}

// Do not discover a parent repo. Linked worktrees need both reciprocal pointers;
// an arbitrary gitfile cannot authorize reads in a second repository.
function gitLocation(root) {
  const marker = path.join(root, '.git');
  const s = stat(marker);
  if (!s) return null;
  let admin = marker, common = marker;
  if (!s.isDirectory()) {
    const match = /^gitdir: (.+)$/.exec(markerText(marker));
    requireFact(match && !/^[\\/]{2}/.test(match[1]), 'git_scope');
    admin = path.resolve(root, match[1]);
    requireFact(path.basename(path.dirname(admin)) === 'worktrees', 'git_scope');
    directory(admin);
    requireFact(samePath(path.resolve(admin, markerText(path.join(admin, 'gitdir'))), marker), 'git_scope');
    const commonText = markerText(path.join(admin, 'commondir'));
    requireFact(!/^[\\/]{2}/.test(commonText), 'git_scope');
    common = path.resolve(admin, commonText);
    requireFact(/^worktrees\/[^/]+$/.test(path.relative(common, admin).split(path.sep).join('/')), 'git_scope');
  }
  if (admin === marker) requireFact(!stat(path.join(admin, 'commondir')), 'git_scope');
  const roots = [directory(admin), directory(common), directory(path.join(common, 'objects'))];
  const configs = [];
  for (const file of [path.join(common, 'config'), path.join(admin, 'config.worktree')]) {
    if (!stat(file)) continue;
    const bytes = metadata(file, FILE_LIMIT);
    const text = bytes.toString('utf8');
    // External includes are read while Git parses config, before command-line
    // overrides take effect. Refuse them rather than loading their targets.
    requireFact(Buffer.from(text).equals(bytes) && !/\[\s*include(?:if)?(?:[.\s\]])|\0|\\\r?\n/i.test(text), 'git_scope');
    configs.push(hash(bytes));
  }
  for (const name of ['info', 'refs', 'objects/info', 'objects/pack']) {
    const target = path.join(common, name);
    if (stat(target)) directory(target);
  }
  const witness = stamp([roots, configs]);
  for (const file of [path.join(admin, 'index'), path.join(admin, 'HEAD'), path.join(common, 'config'),
    path.join(admin, 'config.worktree'), path.join(common, 'packed-refs')]) {
    const item = stat(file);
    requireFact(!item || item.isFile() && item.nlink === 1, 'git_scope');
  }
  requireFact(!stat(path.join(common, 'objects', 'info', 'alternates'))
    && !stat(path.join(common, 'objects', 'info', 'http-alternates')), 'git_scope');
  return { admin, common, witness };
}

function gitEnvironment(root, location) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(?:path|pathext|systemroot|windir|temp|tmp|tmpdir|lang|lc_all)$/i.test(name)) env[name] = value;
  }
  return Object.assign(env, {
    GIT_DIR: location.admin, GIT_COMMON_DIR: location.common, GIT_WORK_TREE: root,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
  });
}

// Only fixed local readers. No checkout, status, attribute conversion,
// revision expressions from the caller, global config, pager or lazy fetch.
export function localGit(root) {
  const location = gitLocation(root);
  if (!location) return null;
  const env = gitEnvironment(root, location);
  async function read(args, maxBytes = FILE_LIMIT) {
    verify();
    const result = await runGit(root, [
      '--no-lazy-fetch', '--no-replace-objects', '--literal-pathspecs', '--no-optional-locks',
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'submodule.recurse=false',
      '-c', 'core.excludesFile=/dev/null', '-c', 'core.attributesFile=/dev/null',
      '-c', 'protocol.allow=never', ...args,
    ], { env, binary: true, timeout: 5000, maxBytes });
    if (result.truncated) throw new MaterialError('limit');
    requireFact(result.ok && !result.timedOut && !result.stderr, 'git_unavailable');
    return result.stdout;
  }
  async function list(args) {
    const bytes = await read(args);
    const raw = bytes.toString('utf8');
    requireFact(Buffer.from(raw).equals(bytes) && (!raw || raw.endsWith('\0')), 'git_unavailable');
    return raw ? raw.slice(0, -1).split('\0') : [];
  }
  async function resolve(commit) {
    const raw = await read(['rev-parse', '--verify', '--end-of-options', commit + '^{commit}'], 128);
    const oid = raw.toString().trim();
    requireFact(objectId.test(oid) && (commit === 'HEAD' || oid === commit), 'invalid_commit');
    return oid;
  }
  async function entries(args, names, index = false) {
    const contents = new Map();
    if (!names.length) return contents;
    const rows = await list([...args, '--', ...names]);
    for (const row of rows) {
      const [meta, name, extra] = row.split('\t');
      requireFact(!extra && names.includes(name), 'git_scope');
      const parts = meta.split(' ');
      const [mode, oid] = [parts[0], parts[index ? 1 : 2]];
      const valid = /^100(?:644|755)$/.test(mode) && parts.length === 3 && objectId.test(oid)
        && (index ? parts[2] === '0' : parts[1] === 'blob') && !contents.has(name);
      contents.set(name, valid ? { mode, oid } : { refused: mode === '120000' ? 'link' : 'git_unsupported' });
    }
    return contents;
  }
  async function snapshot(selection, names, files) {
    const { commit, patch } = selection;
    const head = patch || commit === 'HEAD' ? await resolve('HEAD') : null;
    const oid = !commit ? null : commit === 'HEAD' ? head : await resolve(commit);
    const tree = oid ? await entries(['ls-tree', '-z', oid], names) : new Map();
    const base = patch && head !== oid ? await entries(['ls-tree', '-z', head], files) : tree;
    const index = patch ? await entries(['ls-files', '--stage', '-z'], files, true) : new Map();
    const local = commit ? patch ? files : [] : names;
    const ignored = local.length ? await list(['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...local]) : [];
    requireFact(ignored.every(name => local.includes(name)), 'git_scope');
    const witness = stamp([location.witness, oid, head, ...tree, ...base, ...index, ignored]);
    return { oid, head, tree, base, index, ignored, witness };
  }
  const contents = new Map();
  async function blob(entry) {
    if (!entry) return null;
    requireFact(!entry.refused, entry.refused);
    if (!contents.has(entry.oid)) {
      const bytes = await read(['cat-file', 'blob', entry.oid]);
      contents.set(entry.oid, { text: decode(bytes), digest: hash(bytes) });
    }
    return { ...contents.get(entry.oid), mode: entry.mode };
  }
  async function message(oid) {
    const bytes = await read(['cat-file', 'commit', oid]);
    const offset = bytes.indexOf('\n\n');
    requireFact(offset > 0, 'git_unsupported');
    return decode(bytes.subarray(offset + 2));
  }
  function verify() {
    requireFact(gitLocation(root)?.witness === location.witness, 'material_changed');
  }
  return { snapshot, blob, message, verify };
}
