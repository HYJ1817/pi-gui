// Backend-only capability. HTTP/IPC arguments cannot mint or serialize the
// WeakMap entry. The owner stores identity alongside the external profile,
// never a credential. Review profiles own an isolated root; fullAccess
// profiles bind the native user's home and the selected physical project.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fault } from './codex-stdio.js';
import { scrubInternalEnv } from '../child-env.js';

const profiles = new WeakMap();
const occupied = new Map();
const key = p => process.platform === 'win32' ? p.toLowerCase() : p;
function requireSafe(value, code = 'invalid_profile') {
  if (!value) throw fault(code);
}

function directory(dir) {
  requireSafe(typeof dir === 'string' && path.isAbsolute(dir) && dir !== path.parse(dir).root &&
    !dir.startsWith('\\\\') && path.resolve(dir) === dir && fs.realpathSync.native(dir) === dir);
  const stat = fs.lstatSync(dir, { bigint: true });
  requireSafe(stat.isDirectory() && stat.ino !== 0n);
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function checkLocation(root, cwd, home) {
  requireSafe(path.dirname(cwd) === root && path.dirname(home) === root && key(cwd) !== key(home));
  for (const dir of [os.homedir(), process.env.HOME, process.env.USERPROFILE, process.env.CODEX_HOME,
    path.join(os.homedir(), '.codex'), process.cwd(), os.tmpdir()]) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const real = path.resolve(dir);
    requireSafe(key(root) !== key(real) && !key(real).startsWith(key(root + path.sep)));
    if (dir === process.env.CODEX_HOME || dir === path.join(os.homedir(), '.codex') || dir === process.cwd()) {
      requireSafe(!key(root).startsWith(key(real + path.sep)));
    }
  }
  // The server reserves the root outside projects. Never inspect directories
  // above that boundary (e.g. the user's real home above Windows TEMP).
}

function checkContents(profile) {
  try { inspectContents(profile); }
  catch (error) {
    // A running Magpie session can retire a temporary home file between
    // readdir and lstat. Never skip an entry or retry a model request.
    // Revalidate the pinned directories and require one complete new scan.
    if (!profile.magpie || error?.code !== 'ENOENT' ||
        !error.path?.startsWith(profile.home + path.sep)) throw error;
    requireSafe(fingerprint(profile) === profile.identity, 'scope_changed');
    inspectContents(profile);
    requireSafe(fingerprint(profile) === profile.identity, 'scope_changed');
  }
}

function inspectContents({ root, home, cwd, accountId }) {
  // The controlled work area is material-only. Reject project configuration,
  // hooks, links to other trees, multi-linked files and unknown root siblings.
  requireSafe(fs.readdirSync(root).every(name => [home, cwd].includes(path.join(root, name))));
  let count = 0;
  function walk(dir, depth, work) {
    requireSafe(depth < 20);
    for (const name of fs.readdirSync(dir)) {
      requireSafe(++count <= 10000);
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      requireSafe(!stat.isSymbolicLink() && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)));
      if (work) requireSafe(!/^(\.codex|\.git|\.agents|AGENTS(\.override)?\.md)$/i.test(name));
      if (dir === home && /^auth\.json$/i.test(name)) requireSafe(accountId && accountId !== 'magpie-local' && stat.isFile(), 'login_unbound');
      if (dir === home) requireSafe(!/^(\.codex|\.agents|config\.toml|hooks\.json|AGENTS(\.override)?\.md|rules|plugins)$/i.test(name));
      if (stat.isDirectory()) walk(file, depth + 1, work);
    }
  }
  walk(cwd, 0, true);
  walk(home, 0, false);
}

function fingerprint(profile) {
  if (profile.fullAccess) {
    return createHash('sha256').update(JSON.stringify([
      'native', profile.cwd, directory(profile.cwd), profile.home, directory(profile.home),
      profile.sourceIdentity ?? null, profile.offlineLaunch ? 'simulation' : 'native',
    ])).digest('hex');
  }
  const { root, cwd, home, accountId, offlineLaunch } = profile;
  return createHash('sha256').update(JSON.stringify([
    root, cwd, home, directory(root), directory(cwd), directory(home),
    accountId ?? null, offlineLaunch ? 'simulation' : 'native',
  ])).digest('hex');
}

function current(profile, inspect = false) {
  try {
    requireSafe(fingerprint(profile) === profile.identity, 'scope_changed');
    if (inspect && !profile.fullAccess) checkContents(profile);
  } catch (error) {
    throw fault(error?.acceptance ? error.code : 'scope_changed');
  }
}

/**
 * Call only from trusted server composition. fullAccess uses the real project
 * cwd and native CODEX_HOME without reading or rewriting their configuration.
 * Its identity pins directory identities and the optional installation source.
 * Otherwise supply a pre-created, private root with two distinct children: material cwd and
 * dedicated CODEX_HOME. First use accepts empty home or just an independent
 * auth.json, never imports a regular user profile. After first use supply
 * the persisted identity from this capability and the bound accountId.
 * authorize must synchronously recheck the lease, owner, expiry, artifact
 * scope and requested capability. Unknown, thrown or async decisions deny.
 */
export function createCodexProfile({ root, cwd, home, accountId, identity, resumeThreadId, magpie = false,
  authorize, offlineLaunch, fullAccess = false, sourceIdentity } = {}) {
  try {
    requireSafe(typeof authorize === 'function' && (offlineLaunch === undefined || typeof offlineLaunch === 'function'));
    requireSafe(typeof fullAccess === 'boolean');
    if (fullAccess) {
      home ??= process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
      requireSafe(typeof home === 'string' && path.isAbsolute(home) && path.resolve(home) === home &&
        home !== path.parse(home).root && !home.startsWith('\\\\'));
      requireSafe(!magpie && accountId == null && (sourceIdentity === undefined ||
        typeof sourceIdentity === 'string' && sourceIdentity.length > 0 && sourceIdentity.length <= 1024));
      requireSafe(resumeThreadId == null || identity && typeof resumeThreadId === 'string' &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(resumeThreadId));
      // A newly installed native CLI may have only environment credentials.
      // Initialize its normal namespace, leaving auth/config/session creation
      // to Codex itself. Review profiles never enter this path.
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      home = fs.realpathSync.native(home);
      const profile = { cwd, home, authorize, resumeThreadId, offlineLaunch, fullAccess, sourceIdentity };
      profile.identity = fingerprint(profile);
      requireSafe(identity == null || identity === profile.identity, 'scope_changed');
      const capability = Object.freeze({ identity: profile.identity });
      profiles.set(capability, Object.freeze(profile));
      return capability;
    }
    requireSafe(accountId == null || (typeof accountId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(accountId)));
    requireSafe(resumeThreadId == null || (identity && accountId && typeof resumeThreadId === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(resumeThreadId)));
    checkLocation(root, cwd, home);
    requireSafe(magpie === false ? accountId !== 'magpie-local'
      : magpie === true && accountId === 'magpie-local' && !offlineLaunch);
    const profile = { root, cwd, home, accountId, authorize, resumeThreadId, offlineLaunch, magpie };
    profile.identity = fingerprint(profile);
    requireSafe(directory(home) !== directory(cwd));
    if (identity != null && identity !== profile.identity) {
      // Only an empty profile may transition to its first independently
      // authenticated owner. This rotates its identity and never carries
      // a resume grant across the transition.
      requireSafe(!resumeThreadId && accountId && !offlineLaunch &&
        identity === fingerprint({ ...profile, accountId: null }) &&
        fs.existsSync(path.join(home, 'auth.json')), 'scope_changed');
    } else if (identity == null) {
      requireSafe(fs.readdirSync(home).every(name => name === 'auth.json' && accountId));
    }
    checkContents(profile);
    const capability = Object.freeze({ identity: profile.identity });
    profiles.set(capability, Object.freeze(profile));
    return capability;
  } catch (error) {
    throw fault(error?.acceptance ? error.code : 'invalid_profile');
  }
}

export function claimCodexProfile(capability, cwd, instanceId) {
  const profile = profiles.get(capability);
  requireSafe(profile && profile.cwd === cwd);
  const { root, home, authorize, offlineLaunch, resumeThreadId, accountId } = profile;
  const scope = offlineLaunch ? 'simulation' : profile.fullAccess ? 'native' : 'dedicated';
  const guard = action => {
    current(profile, action !== 'current');
    let allowed = false;
    try {
      const decision = authorize({ action, instanceId, scope, identity: profile.identity, cwd, resumeThreadId });
      if (decision?.then) Promise.resolve(decision).catch(() => { /* async decisions already denied */ });
      allowed = decision === true;
    } catch { /* Missing lease or stale policy. */ }
    requireSafe(allowed, 'qualification_required');
  };
  // Native Codex supports concurrent children sharing its normal user home.
  // The platform owns conversation/thread leases; only duplicate native
  // instance identities are excluded here.
  const owner = profile.fullAccess ? 'native:' + profile.identity + ':' + instanceId : key(root);
  requireSafe(!occupied.has(owner), 'profile_busy');
  const token = Symbol();
  occupied.set(owner, token);
  return {
    scope, guard, home, accountId, resumeThreadId, offlineLaunch, magpie: profile.magpie, fullAccess: profile.fullAccess,
    env: profile.fullAccess ? nativeEnvironment(home) : {
      ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }),
      TEMP: home, TMP: home, TMPDIR: home, HOME: home, USERPROFILE: home,
      APPDATA: home, LOCALAPPDATA: home, CODEX_HOME: home,
    },
    release() { if (occupied.get(owner) === token) occupied.delete(owner); },
  };
}

function nativeEnvironment(home) {
  const env = { ...scrubInternalEnv(process.env), CODEX_HOME: home };
  for (const name of Object.keys(env)) {
    // Preserve native account/provider/MCP/skill settings and ordinary command
    // lookup. Application IPC credentials and process injection are not CLI
    // configuration and must not enter tools or MCP subprocesses.
    if (/^(PI_GUI_|PI_CODEX_JOB$|ELECTRON_|NODE_OPTIONS$)/i.test(name)) delete env[name];
  }
  return env;
}
