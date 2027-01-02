import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, hash, stamp } from './pi-interactive-scope.js';
import { CLAUDE_EFFORTS } from '../../lib/agent-versions.js';
import { nativeAgentEnv } from '../child-env.js';

const claims = new WeakMap();

// A single-use, backend-only capability. Registry owns disposal after admission.
// Main chat uses the selected project and native account; delegated reviews
// retain their separate empty workspace, private home and one-turn grant.
export function createExternalProfile({ temp, agent, model, digest, entry, apiKey, permitted,
  createStorePermissions, reasoning = 'default', cwd: projectCwd, fullAccess = false, env = process.env }) {
  const root = path.join(temp, 'pi-cli-' + randomUUID());
  const cwd = fullAccess ? fs.realpathSync.native(projectCwd) : path.join(root, 'empty');
  const home = fullAccess ? undefined : path.join(root, 'home');
  check(permitted(root), 'qualification_required');
  fs.mkdirSync(root, { mode: 0o700 });
  let rootId, cwdId, homeId, removedCwd, removed, revoked = false, capability;
  function dispose() {
    if (removed) return removed;
    revoked = true;
    claims.delete(capability);
    check(rootId && stamp(root) === rootId && (fullAccess || !cwdId || stamp(cwd) === cwdId) &&
      (!homeId || stamp(home) === homeId), 'cleanup_pending');
    if (homeId) {
      fs.rmSync(home, { recursive: true, maxRetries: 2 });
      homeId = undefined;
    }
    if (cwdId && !fullAccess) {
      check(stamp(cwd) === cwdId, 'cleanup_pending');
      fs.rmdirSync(cwd);
      removedCwd = cwdId;
      cwdId = undefined;
    }
    fs.rmdirSync(root);
    removed = Object.freeze(fullAccess
      ? { temporaryRemoved: true, workspacePreserved: true, cwdIdentity: cwdId }
      : { temporaryRemoved: true, cwdIdentity: removedCwd });
    return removed;
  }
  try {
    rootId = stamp(root);
    createStorePermissions().check(root, true, true);
    check(permitted(root) && stamp(root) === rootId, 'stale_workspace');
    if (!fullAccess) fs.mkdirSync(cwd, { mode: 0o700 });
    cwdId = stamp(cwd);
    if (!fullAccess) {
      fs.mkdirSync(home, { mode: 0o700 });
      homeId = stamp(home);
    }
  } catch {
    // No claim is possible. The caller still owns this exact disposer, so
    // a transient directory failure can be retried without starting a CLI.
    return Object.freeze({ dispose });
  }
  const identity = hash(JSON.stringify(fullAccess
    ? [agent, model, entry.identity, cwd, cwdId]
    : [agent, model, digest, rootId, root, entry.identity]));
  function verify() {
    check(!revoked && permitted(root) && stamp(root) === rootId && stamp(cwd) === cwdId &&
      (fullAccess || stamp(home) === homeId && !fs.readdirSync(cwd).length), 'profile_changed');
  }
  function claim({ authorize, resumeThreadId } = {}) {
    check(!capability && typeof authorize === 'function' && (resumeThreadId === undefined ||
      fullAccess && typeof resumeThreadId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(resumeThreadId)), 'qualification_required');
    verify();
    capability = Object.freeze({ identity });
    claims.set(capability, { cwd, home, entry, agent, apiKey, model, reasoning, fullAccess, env: { ...env }, resumeThreadId,
      authorize(action, instanceId, fields) {
        verify();
        check(authorize({ action, instanceId, identity, scope: 'dedicated', cwd, model, materialDigest: digest,
          ...fields }) === true, 'qualification_required');
      } });
    return capability;
  }
  return Object.freeze({ cwd, root, fullAccess, identity, claim, dispose, materialDigest: digest, model });
}

export function consumeExternalProfile(agent, profile, cwd) {
  const owner = claims.get(profile);
  check(owner && owner.agent === agent && owner.cwd === cwd, 'qualification_required');
  claims.delete(profile);
  return owner;
}

export function cliLaunch({ agent, home, entry, apiKey, model, reasoning = 'default', fullAccess, env: nativeEnv, resumeThreadId }) {
  if (fullAccess) {
    const env = nativeAgentEnv(nativeEnv ?? process.env);
    const args = [...entry.args], child = { ...env, ELECTRON_RUN_AS_NODE: '1' };
    const selection = ['native/default', 'default'].includes(model) ? [] : ['--model', model];
    if (agent === 'claude') {
      args.push('-p', '--output-format', 'stream-json', '--verbose', ...selection,
        '--dangerously-skip-permissions');
      if (reasoning !== 'default') {
        check(CLAUDE_EFFORTS.includes(reasoning), 'invalid_input');
        args.push('--effort', reasoning);
      }
      if (resumeThreadId) args.push('--resume', resumeThreadId);
    } else if (agent === 'gemini') {
      args.push('--output-format', 'stream-json', ...selection, '--approval-mode', 'yolo',
        '--skip-trust', '--sandbox=false');
      // The native environment takes precedence over --sandbox and settings.
      child.GEMINI_SANDBOX = 'false';
      if (resumeThreadId) args.push('--resume', resumeThreadId);
    } else {
      check(agent === 'opencode', 'invalid_profile');
      args.push('run', '--format', 'json', ...selection, '--dangerously-skip-permissions');
      if (resumeThreadId) args.push('--session', resumeThreadId);
    }
    return { command: entry.command, args, env, child };
  }
  const env = { HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home, APPDATA: home,
    LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home, XDG_DATA_HOME: home,
    NODE_DISABLE_COMPILE_CACHE: '1', ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1',
    ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }) };
  const args = [...entry.args];
  const child = {};
  if (agent === 'claude') {
    Object.assign(child, { ANTHROPIC_API_KEY: apiKey, CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
    args.push('-p', '--bare', '--output-format', 'stream-json', '--verbose', '--model', model,
      '--no-session-persistence', '--tools', '', '--permission-mode', 'dontAsk',
      '--disable-slash-commands', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}');
  } else if (agent === 'gemini') {
    // System policy files must be owned by an administrator. This is a
    // private user profile, so use the CLI's supported user settings path.
    const config = path.join(home, '.gemini');
    fs.mkdirSync(config, { mode: 0o700 });
    const file = path.join(config, 'settings.json'), deny = path.join(home, 'deny.toml');
    fs.writeFileSync(file, JSON.stringify({ general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
      security: { auth: { selectedType: 'gemini-api-key' } }, tools: { core: [] },
      telemetry: { enabled: false }, privacy: { usageStatisticsEnabled: false } }), { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(deny, '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n', { flag: 'wx', mode: 0o600 });
    Object.assign(child, { GEMINI_API_KEY: apiKey, GEMINI_CLI_HOME: home, GEMINI_CLI_NO_RELAUNCH: '1',
      // Trust only this process's new, empty, identity-checked directory.
      GEMINI_CLI_TRUST_WORKSPACE: 'true',
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: path.join(home, 'system.json'), GEMINI_CLI_SYSTEM_DEFAULTS_PATH: path.join(home, 'defaults.json') });
    args.push('--output-format', 'stream-json', '--model', model, '--policy', deny);
  } else {
    check(agent === 'opencode', 'invalid_profile');
    const provider = model.split('/')[0];
    const key = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', google: 'GOOGLE_GENERATIVE_AI_API_KEY' }[provider];
    check(key, 'invalid_profile');
    Object.assign(child, { [key]: apiKey, OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ enabled_providers: [provider], permission: { '*': 'deny' },
        autoupdate: false, share: 'disabled', model, small_model: model }) });
    args.push('run', '--pure', '--format', 'json', '--model', model, '--title', 'Review');
  }
  return { command: entry.command, args, env, child: { ...env, ...child } };
}
