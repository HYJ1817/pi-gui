/* Pi 1.10.0: docs/security.md#project-trust, ProjectTrustStore.get/set.
 * pi mcp list/login 只看持久决定，和 RPC 在没有决定时的默认规则不同。
 * 共享一份解析；写入仅限已确认的当前目录，不提供任意路径或父目录授权。 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createTokenStore } from './skills-files.js';

const MAX_BYTES = 1024 * 1024;
const key = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
function covers(dir, target) {
  const relative = path.relative(key(dir), key(target));
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}
const identity = stat => [stat.dev, stat.ino, stat.birthtimeMs].join(':');
const requireSafe = ok => { if (!ok) throw Error('trust-unavailable'); };
const lstat = p => fs.lstatSync(p, { throwIfNoEntry: false });

function directory(dir) {
  const stat = fs.lstatSync(dir);
  requireSafe(path.isAbsolute(dir) && stat.isDirectory() && !stat.isSymbolicLink()
    && key(fs.realpathSync(dir)) === key(dir));
  return identity(stat);
}

function readStore(file) {
  const stat = lstat(file);
  if (!stat) return { data: {}, revision: 'missing' };
  requireSafe(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= MAX_BYTES);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  let raw;
  try {
    const opened = fs.fstatSync(fd);
    requireSafe(identity(stat) === identity(opened) && stat.size === opened.size && opened.isFile());
    raw = Buffer.alloc(stat.size + 1);
    requireSafe(fs.readSync(fd, raw, 0, raw.length, 0) === stat.size);
    raw = raw.subarray(0, stat.size);
  } finally { fs.closeSync(fd); }
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  requireSafe(data && typeof data === 'object' && !Array.isArray(data));
  for (const [dir, value] of Object.entries(data)) {
    requireSafe(path.isAbsolute(dir) && (typeof value === 'boolean' || value === null));
  }
  return { data, revision: identity(stat) + ':' + createHash('sha256').update(raw).digest('hex') };
}

function nearest(data, cwd) {
  const entries = new Map();
  for (const [name, value] of Object.entries(data)) {
    if (value !== null && !entries.has(key(name))) entries.set(key(name), { path: name, decision: value });
  }
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const found = entries.get(key(dir));
    if (found) return found;
    if (dir === path.dirname(dir)) return null;
  }
}

export function nearestTrustDecision(file, cwd) {
  if (!lstat(path.dirname(file))) return null;
  directory(path.dirname(file));
  return nearest(readStore(file).data, fs.realpathSync(cwd));
}

export function scopedProjectTrustIdentity({ epoch, conversationId }, registry) {
  // RPC stays pinned to the request's owner; trust must read the current
  // one each time, since the dialog and confirmation body are asynchronous.
  const owner = conversationId ? registry.getOwner(conversationId) : null;
  if (owner) {
    // getOwner() can still report an owner while it is retiring. Use the
    // Registry's strict check to reject unusable/retired incarnations.
    try { if (!registry.getAdapter(owner)) return null; } catch { return null; }
  }
  return ['scoped', epoch, conversationId,
    owner && [owner.backendInstance, owner.runtimeId, owner.runtimeGeneration, owner.sessionId]];
}

/* Passive reads never create files or launch Pi. The short-lived, one-use
 * handle describes a particular choice on a particular owner and snapshot.
 * No ledger paths, other projects or file contents leave the server. */
export function createProjectTrust({ runtime, agentDir, homeDir, scope, assertAllowed }) {
  const tokens = createTokenStore({ ttlMs: 5 * 60_000, maxEntries: 64 });
  const file = path.join(agentDir, 'trust.json');
  const lock = file + '.lock';
  // Only bootstrap Pi's default location. A missing custom path may be a
  // disconnected volume or a typo. Never create it as part of a trust grant.
  const piHome = path.join(homeDir, '.pi');
  const defaultAgent = agentDir === path.join(piHome, 'agent');
  const chain = defaultAgent ? [homeDir, piHome, agentDir] : [agentDir];

  function agentIdentity() {
    return chain.map((dir, index) => index > 0 && !lstat(dir) ? null : directory(dir));
  }

  function snapshot() {
    const cwd = runtime.getCurrentCwd();
    requireSafe(cwd && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(cwd));
    const project = directory(cwd);
    const dir = fs.realpathSync(cwd);
    const agent = agentIdentity();
    const { data, revision } = readStore(file);
    const trusted = nearest(data, dir)?.decision === true;
    let mcp = null;
    if (!trusted) {
      // Decisions inherit down the directory tree. Do not grant a drive,
      // home or Pi's agent directory, directly or by trusting an ancestor.
      requireSafe(path.dirname(dir) !== dir && !covers(dir, fs.realpathSync(homeDir)) && !covers(dir, agentDir));
      const pi = path.join(dir, '.pi');
      if (lstat(pi)) {
        const parent = directory(pi);
        const stat = lstat(path.join(pi, 'mcp.json'));
        if (stat) requireSafe(stat.isFile() && !stat.isSymbolicLink());
        mcp = [parent, stat && identity(stat), stat?.size, stat?.ctimeMs];
      }
    }
    const context = scope();
    if (context === null) throw Error('trust-stale');
    const stamp = JSON.stringify([context, cwd, dir, project, revision, mcp]);
    return { stamp, agent, data, dir, trusted };
  }

  function preview() {
    try {
      const { stamp, agent, trusted } = snapshot();
      return { trusted, token: tokens.put({ stamp, agent, trusted }) };
    } catch { return null; }
  }

  function apply(body) {
    if (body.scope !== 'project' || body.confirm !== true || typeof body.trusted !== 'boolean'
      || Object.keys(body).some(k => !['action', 'scope', 'confirm', 'trusted', 'token', '__expectedCwd'].includes(k))) {
      return { ok: false, code: 'trust-confirmation', error: '请明确确认当前项目的信任决定。' };
    }
    const plan = tokens.take(body.token);
    const stale = { ok: false, code: 'trust-stale', error: '项目或信任记录已变化，请重新核对后再确认。' };
    if (!plan || plan.trusted === body.trusted) return stale;
    let held, temporary;
    try {
      const agent = [...plan.agent];
      const matches = current => current.stamp === plan.stamp && current.agent.every((id, i) => id === agent[i]);
      const initial = snapshot();
      if (!matches(initial)) return stale;
      const { dir, data } = initial;
      assertAllowed(dir);
      // Missing components are part of the preview. Create them one at a
      // time after consent, never adopting a directory created by a racer.
      for (const [i, component] of chain.entries()) {
        if (agent[i] !== null) continue;
        if (!matches(snapshot())) return stale;
        fs.mkdirSync(component, { mode: 0o700 });
        agent[i] = directory(component);
        if (!matches(snapshot())) return stale;
      }
      // Interoperate with Pi's proper-lockfile directory. Never steal a lock,
      // even an apparently stale one; release only our own directory.
      fs.mkdirSync(lock, { mode: 0o700 });
      held = directory(lock);
      if (!matches(snapshot())) return stale;
      for (const name of Object.keys(data)) if (key(name) === key(dir)) delete data[name];
      data[dir] = body.trusted;
      const bytes = Buffer.from(JSON.stringify(data, null, 2) + '\n');
      requireSafe(bytes.length <= MAX_BYTES);
      const tmp = path.join(agentDir, '.trust-' + randomUUID() + '.tmp');
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try {
        temporary = { path: tmp, id: identity(fs.fstatSync(fd)) };
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      if (directory(lock) !== held || identity(fs.lstatSync(tmp)) !== temporary.id || !matches(snapshot())) return stale;
      fs.renameSync(tmp, file);
      temporary = null;
      requireSafe(nearestTrustDecision(file, dir)?.decision === body.trusted);
      return { ok: true, trusted: body.trusted };
    } catch (error) {
      if (error?.message === 'trust-stale') return stale;
      return { ok: false, code: 'trust-unavailable', error: '无法确认信任记录已保存。请检查 Pi 目录和 trust.json，或在项目中运行 pi 后使用 /trust。' };
    } finally {
      try { if (temporary && identity(fs.lstatSync(temporary.path)) === temporary.id) fs.unlinkSync(temporary.path); } catch {}
      try { if (held && directory(lock) === held) fs.rmdirSync(lock); } catch {}
    }
  }
  return { preview, apply };
}
