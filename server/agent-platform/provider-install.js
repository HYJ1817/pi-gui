// Local updater selection is restricted to the installation used by chat.
// Never run a shim, a command supplied by the renderer, or a project's npm.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { isInside, canonicalPath } from '../../lib/safe-path.js';
import { agentPackages } from './external.js';
import { check } from './journal.js';

export const packages = Object.freeze({ codex: '@openai/codex', ...agentPackages });
export const stable = v => typeof v === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(v);
const windows = process.platform === 'win32';
const overlaps = (a, b) => isInside(a, b) || isInside(b, a);

function stamp(file) {
  const s = fs.lstatSync(file, { bigint: true });
  check(s.isFile() && !path.relative(fs.realpathSync.native(file), file));
  return [file, s.dev, s.ino, s.birthtimeNs, s.mtimeNs, s.ctimeNs, s.size].join(':');
}

export function createProviderInstaller({ host, protectedRoots, env = process.env,
  findNpmCli, resolveExecutable, resolveEntry, verifiedCodex, run }) {
  const home = env.HOME || env.USERPROFILE;
  function outside(scope, file) {
    check(path.isAbsolute(file) && !file.startsWith('\\\\') &&
      ![scope.cwd, ...protectedRoots()].some(dir => overlaps(canonicalPath(dir), canonicalPath(file))));
  }
  function npm(scope) {
    const node = resolveExecutable('node', { env, cwd: null, windowsProgramsOnly: windows });
    if (!node || !path.isAbsolute(node) || windows && path.basename(node).toLowerCase() !== 'node.exe') return null;
    const cmd = fs.realpathSync.native(node);
    const cli = findNpmCli(cmd, fs, windows);
    if (!cli) return null;
    outside(scope, cmd);
    outside(scope, cli);
    return { cmd, cli, identity: [stamp(cmd), stamp(cli)] };
  }
  function inspect(scope, id, previous) {
    if (!Object.hasOwn(packages, id)) return null;
    let entry;
    if (id === 'codex') {
      if (!windows || process.arch !== 'x64' || !env.APPDATA || !path.isAbsolute(env.APPDATA)) return null;
      const root = path.join(env.APPDATA, 'npm/node_modules/@openai/codex');
      const local = resolveEntry({ pkgName: packages.codex, binName: id, env: { APPDATA: env.APPDATA } });
      if (!local.ok || local.packageDir !== root || local.entryPath !== path.join(root, 'bin/codex.js')) return null;
      entry = { packageDir: root, version: local.version, identity: stamp(local.entryPath) };
    } else {
      entry = host.maintenanceEntry(scope, id, previous?.entry);
      if (!entry) return null;
    }
    const dir = entry.packageDir;
    outside(scope, dir);
    if (entry.version === null) {
      // Standalone Claude is not owned by npm. Only its standard user
      // installation can be replaced by the versioned native installer.
      if (!windows || !home || id !== 'claude' ||
          path.relative(path.join(home, '.local/bin/claude.exe'), entry.command) ||
          path.relative(home, os.homedir())) return null;
      return { kind: 'native', entry, identity: stamp(entry.command) };
    }
    const manifest = path.join(dir, 'package.json');
    const identity = stamp(manifest);
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    check(pkg.name === packages[id] && stable(pkg.version) && pkg.version === entry.version);
    const levels = pkg.name.split('/').length + (windows ? 1 : 2);
    const prefix = path.resolve(dir, ...Array(levels).fill('..'));
    const expected = path.join(prefix, windows ? 'node_modules' : 'lib/node_modules', pkg.name);
    // Never convert a local project package into a new global installation.
    const explicit = env['PI_GUI_' + id.toUpperCase() + '_PREFIX'];
    const prefixes = windows ? [env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map(p => path.join(p, 'npm')) :
      home ? [path.join(home, '.npm-global'), path.join(home, '.local')] : [];
    if (explicit && id !== 'codex') prefixes.push(explicit);
    if (path.relative(expected, dir) || !prefixes.some(p => path.isAbsolute(p) && !path.relative(p, prefix))) return null;
    outside(scope, prefix);
    const runner = npm(scope);
    return { kind: 'npm', entry, prefix, identity, runner };
  }
  const baseEnv = Object.fromEntries(['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].filter(key => env[key]).map(key => [key, env[key]]));
  async function command(scope, target, args, probe) {
    const cmd = probe?.cmd || target.runner?.cmd || target.entry.command;
    const tmp = fs.realpathSync.native(os.tmpdir());
    const cwd = fs.mkdtempSync(path.join(tmp, 'pi-provider-maintenance-'));
    const owner = fs.lstatSync(cwd, { bigint: true });
    try {
      outside(scope, cwd);
      const native = target.kind === 'native';
      const empty = path.join(cwd, 'empty.npmrc');
      const system = windows && env.SystemRoot ? path.join(env.SystemRoot, 'System32') : '/usr/bin';
      const clean = { ...baseEnv, PATH: [path.dirname(cmd), system].join(path.delimiter) };
      if (native || probe) {
        clean.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
        clean.CLAUDE_CONFIG_DIR = path.join(cwd, 'claude');
        if (probe) Object.assign(clean, { HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
          DISABLE_AUTOUPDATER: '1', OPENCODE_DISABLE_AUTOUPDATE: 'true', NO_COLOR: '1' });
      } else {
        fs.writeFileSync(empty, '', { flag: 'wx' });
        clean.npm_config_userconfig = empty;
        clean.npm_config_globalconfig = path.join(cwd, 'global.npmrc');
        clean.npm_config_cache = path.join(cwd, 'cache');
      }
      return await run({ entry: { ok: true, cmd, baseArgs: probe?.baseArgs || (native ? [] : [target.runner.cli]) },
        args, cwd, env: clean, inheritEnv: false, maxStdoutBytes: 4096,
        timeoutMs: args[0] === '--version' ? 10000 : 180000 });
    } finally {
      try {
        const after = fs.lstatSync(cwd, { bigint: true });
        if (after.isDirectory() && after.ino === owner.ino && after.dev === owner.dev &&
            after.birthtimeNs === owner.birthtimeNs && fs.realpathSync.native(cwd) === cwd) {
          fs.rmSync(cwd, { recursive: true, force: true });
        }
      } catch { /* temporary cache still held */ }
    }
  }
  async function version(scope, target, verifyId) {
    if (target.kind === 'npm' && !verifyId) return target.entry.version;
    const { command: file, args } = target.entry;
    const probe = verifyId === 'codex' ? { cmd: verifiedCodex(), baseArgs: [] } :
      args.length ? { cmd: target.runner.cmd, baseArgs: args } : { cmd: file, baseArgs: [] };
    const result = await command(scope, target, ['--version'], probe);
    const value = result.ok && !result.truncated && result.stdout.match(/^\s*(?:codex-cli )?v?(\d+\.\d+\.\d+)(?:\s|\(|$)/)?.[1];
    check(stable(value));
    return value;
  }
  async function install(scope, id, target, latest) {
    check(stable(latest) && same(inspect(scope, id), target));
    const args = target.kind === 'native' ? ['install', latest] :
      ['install', '--global', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier',
        '--strict-ssl=true', '--registry', 'https://registry.npmjs.org/', '--prefix', target.prefix, packages[id] + '@' + latest];
    const result = await command(scope, target, args);
    if (!result.ok) return result.timedOut ? 'timeout' : 'failed';
    const after = inspect(scope, id, target);
    if (!after || after.kind !== target.kind || after.prefix !== target.prefix || !same(after.runner, target.runner) ||
        after.entry.packageDir !== target.entry.packageDir || after.kind === 'npm' && after.entry.version !== latest ||
        await version(scope, after, id) !== latest ||
        !same(after, inspect(scope, id, target))) return 'unverified';
    if (id !== 'codex' && !host.acceptReplacement(scope, id, target.entry, after.entry)) return 'unverified';
    return 'updated';
  }
  return { inspect, version, install };
}
