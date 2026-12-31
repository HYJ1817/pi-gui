import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isSea } from '../../lib/assets.js';
import { version, hash, fault, check, stamp } from './pi-interactive-scope.js';
import { consumeReviewProfile } from './pi-review-profile.js';
import { resolveEntry } from './cli.js';
import { isInside } from '../../lib/safe-path.js';

export { version, hash, fault, check };
const capabilities = new WeakMap(), occupied = new Set();
const pkgName = '@earendil-works/pi-coding-agent';

export function installation() {
  // Both the supervisor and Pi run JS through this host's executable.
  // A standalone SEA starts its embedded application instead of a JS file.
  check(!isSea() && process.platform === 'win32' && process.arch === 'x64', 'unsupported_platform');
  const { APPDATA } = process.env;
  check(APPDATA && path.isAbsolute(APPDATA), 'not_installed');
  const entry = resolveEntry({ pkgName, binName: 'pi', env: { APPDATA } });
  check(entry.ok, 'not_installed');
  const root = path.join(APPDATA, 'npm', 'node_modules', pkgName);
  check(entry.packageDir === root && entry.entryPath === path.join(root, 'dist', 'bundle', 'cli.js')
    && entry.kind === 'node' && JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name === pkgName,
  'invalid_installation');
  check(entry.version === version, 'version_mismatch');
  return { executable: process.execPath, args: [entry.entryPath], identity: stamp(entry.entryPath, false), version };
}

function snapshot({ root, cwd, home, accountId, provider, materialDigest, offlineLaunch }) {
  check([root, cwd, home].every(d => typeof d === 'string' && path.isAbsolute(d) && path.resolve(d) === d
    && !d.startsWith('\\\\') && path.parse(d).root !== d), 'invalid_profile');
  check(path.dirname(cwd) === root && path.dirname(home) === root && cwd !== home
    && !isInside(process.cwd(), root) && !isInside(root, process.cwd()) && !isInside(root, os.homedir())
    && !isInside(root, os.tmpdir()), 'invalid_profile');
  const ids = [stamp(root), stamp(cwd), stamp(home)];
  check(new Set(ids).size === 3 && fs.readdirSync(root).length === 2
    && fs.readdirSync(cwd).length === 0, 'scope_changed');
  // A separately provisioned account is a server responsibility. Never read,
  // copy or synthesize credentials here. Bind its file identity across turns.
  if (accountId) ids.push(stamp(path.join(home, 'auth.json'), false));
  return hash(JSON.stringify([ids, root, cwd, home, materialDigest, accountId, provider, !!offlineLaunch]));
}

// Only the trusted backend may issue a one-use capability. The dispatcher's
// synchronous authorize proof covers lease, parent, material and exact text.
// Native qualification additionally covers a dedicated account, no commands
// in its credential source, model/network consent and the pinned Pi version.
export function createPiProfile({ root, cwd, home, materialDigest, authorize, accountId, provider,
  qualify, offlineLaunch } = {}) {
  try {
    check(typeof authorize === 'function' && typeof materialDigest === 'string' && /^[a-f0-9]{64}$/.test(materialDigest)
      && (offlineLaunch === undefined || typeof offlineLaunch === 'function'), 'invalid_profile');
    check(accountId == null && provider == null || (!offlineLaunch && typeof qualify === 'function'
      && typeof accountId === 'string' && /^[\w-]{1,128}$/.test(accountId)
      && typeof provider === 'string' && /^[a-z0-9-]{1,64}$/.test(provider)), 'invalid_profile');
    const profile = { root, cwd, home, materialDigest, authorize, accountId, provider, qualify, offlineLaunch };
    const identity = snapshot(profile);
    check(fs.readdirSync(home).every(name => accountId && name === 'auth.json'), 'invalid_profile');
    const capability = Object.freeze({ identity });
    capabilities.set(capability, { ...profile, identity });
    return capability;
  } catch { throw fault('invalid_profile'); }
}

export function claimProfile(capability, cwd, instanceId) {
  let temporary = false, rootId;
  if (capability === undefined) {
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'pi-review-probe-'));
    rootId = stamp(root);
    cwd = path.join(root, 'empty');
    const home = path.join(root, 'home');
    fs.mkdirSync(cwd); fs.mkdirSync(home);
    capability = createPiProfile({ root, cwd, home, materialDigest: hash(''), authorize: () => true });
    temporary = true;
  }
  const p = capabilities.get(capability) ?? consumeReviewProfile(capability, cwd);
  check(p && p.cwd === cwd, 'invalid_profile');
  const { root, home, authorize, accountId, provider, qualify, offlineLaunch, materialDigest, identity, review } = p;
  const scope = temporary ? 'empty_home' : offlineLaunch ? 'simulation' : 'dedicated';
  const owner = stamp(root);
  check(!occupied.has(owner), 'profile_busy');
  review?.acquire();
  capabilities.delete(capability);
  occupied.add(owner);
  let entry;
  function guard(action, extra = {}) {
    const proof = Object.freeze({ action, scope, instanceId, identity, accountId, provider, materialDigest, version,
      ...(review && { model: review.model }), ...extra });
    const allowed = fn => {
      try {
        const result = fn(proof);
        if (result?.then) Promise.resolve(result).catch(() => {});
        return result === true;
      } catch { return false; }
    };
    try {
      check(!review || proof.model === review.model, 'model_unavailable');
      check(allowed(authorize) && (!(accountId || review) || allowed(qualify)), 'qualification_required');
      if (review) review.verify(action);
      else {
        check(snapshot(p) === identity, 'scope_changed');
        if (action === 'launch') check(fs.readdirSync(home).every(name => accountId && name === 'auth.json'), 'scope_changed');
      }
      if (entry && !offlineLaunch) check(installation().identity === entry.identity, 'scope_changed');
    } catch (error) { throw fault(error?.acceptance ? error.code : 'qualification_required'); }
  }
  const env = { HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home, APPDATA: home,
    LOCALAPPDATA: home, PI_CODING_AGENT_DIR: home, PI_OFFLINE: '1', NODE_DISABLE_COMPILE_CACHE: '1',
    ELECTRON_RUN_AS_NODE: '1',
    ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }) };
  return {
    cwd, home, env, scope, guard, provider, canAct: !!(offlineLaunch || accountId || review),
    model: review?.model, reviewSource: review && { file: review.modelsFile, confirm: review.confirm },
    entry() {
      guard('launch');
      entry = offlineLaunch ? offlineLaunch() : installation();
      check(entry?.executable === process.execPath && Array.isArray(entry.args) && entry.args.length
        && entry.args.every(arg => typeof arg === 'string' && !arg.includes('\0')), 'invalid_installation');
      return { executable: entry.executable, args: [...entry.args] };
    },
    async release() {
      if (temporary) {
        check(stamp(root) === rootId, 'scope_changed');
        await fs.promises.rm(root, { recursive: true, maxRetries: 3 });
      }
      review?.release();
      occupied.delete(owner);
    },
  };
}
