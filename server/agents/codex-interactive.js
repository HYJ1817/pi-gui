// P1: native App Server with an explicit backend-owned profile. Discovery
// always uses a disposable empty namespace, never the signed-in user account.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { launchCodexJob } from './codex-windows-job.js';
import { claimCodexProfile } from './codex-profile.js';
export { createCodexProfile } from './codex-profile.js';
import { resolveEntry, spawnAgentStdio } from './cli.js';
import { fault } from './codex-stdio.js';
import { createCodexProtocol, SCHEMA_VERSION } from './codex-protocol.js';
import { openMagpie } from './codex-magpie.js';

const args = [
  'app-server', '--stdio',
  '-c', 'analytics.enabled=false', '-c', 'check_for_update_on_startup=false',
  '-c', 'cli_auth_credentials_store="file"', '-c', 'sandbox_mode="read-only"',
  '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  '-c', 'features.shell_tool=false', '-c', 'features.apps=false', '-c', 'features.multi_agent=false',
];
const nativeArgs = [
  'app-server', '--stdio',
  '-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="never"',
];

export function installation() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw fault('unsupported_platform');
  // Do not use PATH, a local package, a .cmd wrapper or an npm JS parent process.
  const { APPDATA } = process.env;
  if (!APPDATA || !path.isAbsolute(APPDATA)) throw fault('not_installed');
  const entry = resolveEntry({ pkgName: '@openai/codex', binName: 'codex', env: { APPDATA } });
  if (!entry.ok) throw fault(entry.reason === 'not-installed' ? 'not_installed' : 'invalid_installation');
  if (entry.version !== SCHEMA_VERSION) throw fault('version_mismatch');
  const root = path.join(APPDATA, 'npm', 'node_modules', '@openai', 'codex');
  if (entry.packageDir !== root || entry.entryPath !== path.join(root, 'bin', 'codex.js')) {
    throw fault('invalid_installation');
  }
  const native = path.join(root, 'node_modules', '@openai', 'codex-win32-x64');
  const file = path.join(native, 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(native, 'package.json'), 'utf8'));
    if (manifest.name === '@openai/codex' && manifest.version === SCHEMA_VERSION + '-win32-x64' &&
        fs.realpathSync.native(file) === file && fs.lstatSync(file).isFile()) return file;
  } catch { /* Unsupported layout or missing binary. */ }
  throw fault('invalid_installation');
}

function temporaryScope() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pi-codex-probe-'));
  const identity = fs.lstatSync(root, { bigint: true });
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'empty');
  return {
    open(executable) {
      fs.mkdirSync(home);
      fs.mkdirSync(cwd);
      return launchCodexJob({
        executable, args, cwd,
        env: {
          SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root, HOME: root, USERPROFILE: root,
          APPDATA: root, LOCALAPPDATA: root, CODEX_HOME: home,
        },
      });
    },
    home, cwd,
    async remove() {
      const stat = fs.lstatSync(root, { bigint: true });
      if (!stat.isDirectory() || stat.dev !== identity.dev || stat.ino !== identity.ino ||
          stat.birthtimeNs !== identity.birthtimeNs || fs.realpathSync(root) !== root) return false;
      await fs.promises.rm(root, { recursive: true, maxRetries: 3 });
      return true;
    },
  };
}

/**
 * No profile: handshake-only detection. With a backend capability: launch
 * lazily at probe/start/history and keep this exact child until close.
 */
export function createCodexInteractive({ cwd, profile, onEvent, instanceId = randomUUID() } = {}) {
  if (typeof instanceId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(instanceId)) {
    throw fault('invalid_instance');
  }
  if (profile !== undefined) return controlled({ profile, cwd, onEvent, instanceId });
  let pending;
  let session;
  let closed = false;
  let receipt = { instanceId, exited: true, cleanup: 'confirmed', launched: false };

  async function detect() {
    let scope;
    const evidence = { source: 'codex', transport: 'stdio', scope: 'empty_home',
      handshake: 'unknown', account: 'unknown', interactive: 'unknown' };
    let reason = 'qualification_required';
    try {
      const executable = installation();
      evidence.version = SCHEMA_VERSION;
      scope = temporaryScope();
      const child = scope.open(executable);
      session = createCodexProtocol({
        child, cwd: scope.cwd, home: scope.home, instanceId, onEvent, handshakeOnly: true,
      });
      const result = await session.probe();
      reason = result.reason;
      if (reason === 'qualification_required') evidence.handshake = 'yes';
    } catch (error) {
      reason = error?.acceptance ? error.code : 'probe_failed';
    } finally {
      if (session) receipt = { ...await session.close(), launched: true };
      if (scope) {
        try { receipt.temporaryRemoved = receipt.cleanup === 'confirmed' && receipt.exited && await scope.remove(); }
        catch { receipt.temporaryRemoved = false; }
        if (!receipt.temporaryRemoved) reason = 'probe_cleanup_unconfirmed';
      }
    }
    return { available: false, reason, models: [], evidence };
  }

  async function probe() {
    if (closed) return { available: false, reason: 'closed', models: [] };
    pending ??= detect();
    return structuredClone(await pending);
  }

  // No implicit discovery or spawn when a caller tries to act on an unprobed entry.
  const command = name => async input => {
    if (closed) throw fault('closed');
    if (!session) throw fault('qualification_required');
    return session[name](input);
  };

  async function close() {
    closed = true;
    await session?.close();
    await pending;
    return { ...receipt };
  }

  return {
    probe, start: command('start'), history: command('history'), turn: command('turn'),
    interrupt: command('interrupt'), close,
  };
}

function controlled({ profile, cwd, onEvent, instanceId }) {
  let session, owner, relay, closing, failure, executable, opening = false;
  async function open() {
    if (closing) throw fault('closed');
    if (failure) throw fault(failure);
    if (session) return session;
    if (opening) throw fault('busy');
    opening = true;
    try {
      owner = claimCodexProfile(profile, cwd, instanceId);
      // A separately injected local stdio peer exercises the very same policy,
      // launch, stream and cleanup code. Never fall back to native on failure.
      owner.guard('launch');
      const entry = owner.offlineLaunch
        ? owner.offlineLaunch() : { executable: installation(), args: [...(owner.fullAccess ? nativeArgs : args)] };
      if (!entry || !path.isAbsolute(entry.executable) || !Array.isArray(entry.args) ||
          !entry.args.every(a => typeof a === 'string' && !a.includes('\0'))) throw fault('invalid_installation');
      if (owner.magpie) {
        relay = await openMagpie(owner.guard);
        entry.args.push(...relay.args);
      }
      const spec = { executable: entry.executable, args: entry.args, cwd, env: { ...owner.env, ...relay?.env } };
      owner.guard('current');
      if (closing) throw fault('closed');
      const child = process.platform === 'win32' ? launchCodexJob(spec) : spawnAgentStdio(spec);
      executable = spec.executable;
      session = createCodexProtocol({ child, cwd, home: owner.home, onEvent, instanceId,
        guard: owner.guard, expectedAccount: owner.accountId, scope: owner.scope,
        resumeThreadId: owner.resumeThreadId, relay, fullAccess: owner.fullAccess });
      return session;
    } catch (error) {
      await relay?.close();
      owner?.release();
      failure = error?.acceptance ? error.code : 'launch_failed';
      throw fault(failure);
    } finally {
      opening = false;
    }
  }

  async function probe() {
    try {
      const result = await (await open()).probe();
      if (!result.available || !owner.fullAccess) return result;
      // Only the launcher knows the validated executable and actual profile.
      return { ...result, configuration: { ...result.configuration,
        command: executable, configDirectory: owner.home } };
    }
    catch (error) { return { available: false, reason: error.code, models: [] }; }
  }

  function close() {
    closing ??= (async () => {
      await relay?.close();
      if (!session) return { instanceId, exited: true, cleanup: 'confirmed', launched: false };
      const receipt = await session.close();
      if (receipt.exited && receipt.cleanup === 'confirmed') owner.release();
      return { ...receipt, launched: true };
    })();
    return closing.then(receipt => ({ ...receipt }));
  }

  return {
    probe, close,
    async start(input) { return (await open()).start(input); },
    async history(input) { return (await open()).history(input); },
    async turn(input) {
      if (closing || !session) throw fault(closing ? 'closed' : 'not_started');
      return session.turn(input);
    },
    async interrupt() {
      if (closing || !session) throw fault(closing ? 'closed' : 'not_started');
      return session.interrupt();
    },
  };
}
