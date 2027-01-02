/* Environment variables that grant access to Pi GUI's private local servers.
 *
 * Both pi and the integrated terminal run arbitrary user/project commands, and
 * their output can reach the model or third-party tooling. They must not
 * inherit these capabilities. Keep the list in one place: a key missing here is
 * a silent privilege leak that is easy to overlook in either call site.
 */
import policy from '../lib/system-network-policy.cjs';
const { PRIVATE_PROXY_KEY, isPrivateProxyEnvironment } = policy;

export const INTERNAL_ENV_KEYS = Object.freeze([
  'PI_GUI_TOKEN',
  'PI_GUI_NETWORK_RELAXED',
  'PI_GUI_BROWSER_BRIDGE_URL',
  'PI_GUI_BROWSER_BRIDGE_TOKEN',
  'PI_GUI_BROWSER_EXTENSION',
  'PI_GUI_BROWSER_URL',
  'PI_GUI_BROWSER_RUNTIME',
  'PI_GUI_BROWSER_TOKEN',
  'PI_GUI_PROCESS_URL',
  'PI_GUI_PROCESS_TOKEN',
  'PI_GUI_RUNTIME_BROWSER_URL',
  'PI_GUI_RUNTIME_BROWSER_TOKEN',
  'PI_GUI_EDIT_COMMAND',
  'PI_GUI_EDIT_TOKEN',
  'PI_GUI_HTML_URL',
  'PI_GUI_HTML_TOKEN',
  'PI_GUI_TOOL_URL',
  'PI_GUI_TOOL_TOKEN',
  'PI_GUI_CANDIDATE_AUDIT',
  'PI_GUI_TOOL_REVERT_SOURCE',
  'PI_GUI_TOOL_POLICY_PROOF',
  'PI_GUI_SESSION_CHANGE_URL',
  'PI_GUI_SESSION_CHANGE_TOKEN',
  'PI_GUI_SESSION_CHANGE_API',
  'PI_GUI_SUBAGENT_URL',
  'PI_GUI_SUBAGENT_TOKEN',
  'PI_GUI_SUBAGENT_FENCE',
  PRIVATE_PROXY_KEY,
]);

const internalKeys = new Set(INTERNAL_ENV_KEYS.map(key => key.toUpperCase()));

export function scrubInternalEnv(env) {
  const childEnv = { ...env };
  // Windows treats environment names case-insensitively. Remove every spelling
  // before the current launch contributes its own narrowly scoped capability.
  for (const key of Object.keys(childEnv)) {
    if (internalKeys.has(key.toUpperCase()) || isPrivateProxyEnvironment(key, childEnv[key])) delete childEnv[key];
  }
  return childEnv;
}

// Codex Desktop injects these into its own host process. They describe the
// parent session, private IPC pipes, or the host's permission context. Passing
// them to a newly launched native app-server changes its handshake and can
// bind it to the wrong desktop session. Ordinary user configuration variables
// remain inherited.
const HOST_CODEX_ENV_KEYS = new Set([
  'BROWSER_USE_ACCESS_PIPE_PATH', 'CODEX_APP_RUNTIME_CLI_PATH', 'CODEX_APP_TOOLS_PIPE_PATH',
  'CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'CODEX_MCP_NODE_PATH', 'CODEX_MCP_PARENT_BINDING',
  'CODEX_MCP_PARENT_PID', 'CODEX_PERMISSION_PROFILE', 'CODEX_POWERSHELL_PATH',
  'CODEX_SAGE_BACKFILL_TRACKER_TAB_REUSE', 'CODEX_SESSION_ID', 'CODEX_SHELL',
  'CODEX_TASK_WORKSPACE_VERIFYING_IDENTITY', 'CODEX_TECTONIC_PATH', 'CODEX_THREAD_ID',
  'CODEX_TOOL_CALL_ID', 'CODEX_VERSION', 'CODEX_WINDOWS_REGISTERED_CORE',
  'CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY',
]);

// Keep native CLI login, config, MCP and proxy variables, without leaking
// local GUI capabilities or dedicated reviewer keys into tools they launch.
export function nativeAgentEnv(env) {
  return Object.fromEntries(Object.entries(scrubInternalEnv(env))
    .filter(([key]) => !HOST_CODEX_ENV_KEYS.has(key.toUpperCase()) && !/^PI_GUI_.*_API_KEY$/i.test(key)));
}
