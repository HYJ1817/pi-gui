// Read-only native Claude discovery. Public CLI status/version commands never
// send a prompt. Settings and credentials remain CLI-owned; only display
// metadata is projected, matching T3's custom-endpoint-before-account rule.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nativeAgentEnv } from '../child-env.js';
import { sanitizeLine } from '../../lib/redact.js';
import { CLAUDE_ALIASES, nativeCliModel } from '../../lib/agent-versions.js';
import { runCli } from './cli.js';

const text = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 &&
  !/[\x00-\x1f\x7f]/.test(value);
const secretPrefix = /\b(?:sk-|rk-|pk-|gh[pousr]_|npm_|AKIA|ASIA|AIza|github_pat_|xox[baprs]-|eyJ[\w-]{5,}\.[\w-]+\.)/i;
const secretField = /(?:key|access[_-]?key[_-]?id|token|secret|password|passwd|authorization|cookie|credential|bearer)\s*[:=]|\bbearer\s+|:\/\//i;
const sensitive = value => secretPrefix.test(value) || secretField.test(value);
const modelId = value => nativeCliModel(value, 'claude') && !sensitive(value);
const record = value => value && typeof value === 'object' && !Array.isArray(value);

// Only project the public picker fields. Descriptions, arbitrary keys and
// modelSettings overrides are neither launch IDs nor display labels.
function addPickerOptions(options, rows) {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (!record(row) || !modelId(row.model) || ['default', 'native/default'].includes(row.model)) continue;
    if (options.size >= 512 && !options.has(row.model)) continue;
    const label = typeof row.label === 'string' ? row.label.trim() : '';
    const safe = text(label) && label.length <= 160 && !sensitive(label) &&
      !/[\u0080-\u009f\u2028-\u202e\u2066-\u2069<>\\]|\S@\S/.test(label) && sanitizeLine(label) === label;
    options.set(row.model, safe ? label : row.model);
  }
}
const environmentValue = (env, key) => Object.entries(env).find(([name]) =>
  process.platform === 'win32' ? name.toUpperCase() === key.toUpperCase() : name === key)?.[1];
function mergeEnvironment(...sources) {
  const env = Object.create(null);
  for (const source of sources) for (const [name, value] of Object.entries(source)) {
    env[process.platform === 'win32' ? name.toUpperCase() : name] = value;
  }
  return env;
}

function settings(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) return {};
    const bytes = Buffer.alloc(1024 * 1024 + 1);
    const size = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (size > 1024 * 1024) return {};
    const result = JSON.parse(bytes.subarray(0, size).toString('utf8').replace(/^\uFEFF/, ''));
    return record(result) ? result : {};
  } catch { return {}; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function configuration(cwd, env) {
  const home = environmentValue(env, 'HOME') || environmentValue(env, 'USERPROFILE') || os.homedir();
  const configDirectory = path.resolve(cwd, environmentValue(env, 'CLAUDE_CONFIG_DIR') || path.join(home, '.claude'));
  // Claude's documented settings precedence: user, project, local, managed.
  // Settings env overrides the inherited launch env, as in T3's fallback.
  const files = [path.join(configDirectory, 'settings.json'),
    path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')];
  const managed = process.platform === 'win32'
    ? [environmentValue(env, 'ProgramData'), environmentValue(env, 'ProgramFiles')]
      .filter(Boolean).map(root => path.join(root, 'ClaudeCode', 'managed-settings.json'))
    : [process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode/managed-settings.json'
      : '/etc/claude-code/managed-settings.json'];
  let selected;
  const picker = new Map();
  let effective = mergeEnvironment(env);
  for (const file of [...files, ...managed]) {
    const value = settings(file);
    if (Object.hasOwn(value, 'model')) selected = value.model;
    addPickerOptions(picker, value.modelPicker?.options);
    if (record(value.env)) effective = mergeEnvironment(effective, value.env);
  }
  const model = environmentValue(effective, 'ANTHROPIC_MODEL') || selected;
  const aliases = Object.fromEntries(CLAUDE_ALIASES.flatMap(alias => {
    const value = environmentValue(effective, 'ANTHROPIC_DEFAULT_' + alias.toUpperCase() + '_MODEL');
    return modelId(value) && value !== alias ? [[alias, value]] : [];
  }));
  return { configDirectory, effective, picker, ...(modelId(model) && { model }),
    ...(Object.keys(aliases).length && { aliases }) };
}

function accountType(status, env) {
  const provider = { bedrock: 'bedrock', vertex: 'vertex', foundry: 'foundry' }[status?.apiProvider];
  if (provider) return provider;
  try {
    const url = new URL(environmentValue(env, 'ANTHROPIC_BASE_URL'));
    if (['http:', 'https:'].includes(url.protocol) && url.hostname && url.hostname !== 'api.anthropic.com') {
      return 'customEndpoint';
    }
  } catch { /* No valid custom API endpoint. */ }
  if (status?.apiProvider === 'gateway') return 'gateway';
  if (['api_key', 'apiKey'].includes(status?.authMethod)) return 'apiKey';
  if (['oauth_token', 'oauth', 'claude.ai'].includes(status?.authMethod)) return 'claudeAi';
}

export async function probeClaudeConfiguration({ entry, cwd, env = process.env }) {
  const native = mergeEnvironment(nativeAgentEnv(env));
  const options = { entry: { ok: true, cmd: entry.command, baseArgs: entry.args }, cwd,
    env: { ...native, ...(entry.command === process.execPath && { ELECTRON_RUN_AS_NODE: '1' }),
      DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    inheritEnv: false, timeoutMs: 10000, maxStdoutBytes: 65536 };
  const [versionResult, authResult] = await Promise.all([
    runCli({ ...options, args: ['--version'] }),
    runCli({ ...options, args: ['auth', 'status', '--json'] }),
  ]);
  const version = versionResult.ok && !versionResult.truncated &&
    versionResult.stdout.match(/^\s*(\d+\.\d+\.\d+)(?:\s|\(|$)/)?.[1];
  let status;
  try {
    if (!authResult.truncated && !authResult.timedOut && !authResult.spawnFailed) {
      const parsed = JSON.parse(authResult.stdout);
      if (record(parsed) && (authResult.ok || parsed.loggedIn === false)) status = parsed;
    }
  } catch { /* Raw CLI diagnostics and account identities never leave here. */ }
  const config = configuration(cwd, text(status?.configDirectory) && path.isAbsolute(status.configDirectory)
    ? mergeEnvironment(native, { CLAUDE_CONFIG_DIR: status.configDirectory }) : native);
  const type = accountType(status, config.effective);
  const account = typeof status?.loggedIn === 'boolean' ? status.loggedIn ? 'yes' : 'no' : 'unknown';
  return {
    ...(version && { version }), account, ...(type && { accountType: type }),
    ...(config.picker.size && { modelOptions: [...config.picker].map(([id, name]) => ({ id, name })) }),
    ...(!version && { probeReason: versionResult.timedOut ? 'request_timeout' : 'native_rejected' }),
    ...(version && account === 'no' && type !== 'customEndpoint' && { probeReason: 'login_required' }),
    ...(version && account === 'unknown' && { probeReason: authResult.timedOut ? 'request_timeout' : 'account_unverified' }),
    configuration: { command: entry.args[0] || entry.command, configDirectory: config.configDirectory,
      ...(config.model && { model: config.model }), ...(config.aliases && { aliases: config.aliases }) },
  };
}
