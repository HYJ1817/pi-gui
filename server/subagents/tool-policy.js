import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import browserContract from '../../lib/browser-runtime-contract.cjs';
import { materializeDir } from '../../lib/assets.js';

const policies = new WeakMap();
const READ = ['read','ls','find','grep'];
const BUILTINS = [...READ,'edit','write','bash'];
const CONTROL = ['gui_subagent_spawn','gui_subagent_status','gui_subagent_wait','gui_subagent_cancel'];
const BROWSER = new Set(browserContract.RUNTIME_ACTIONS.map(action => 'gui_browser_' + action));
const SOURCE_KEYS = ['source','path','scope','origin','baseDir','changelogPath'];
const fail = code => { throw Object.assign(Error('Native task tool policy unavailable.'), {code}); };
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => keys.includes(k));
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
function absolute(value) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/.test(value)) fail('tool_policy_denied');
  if (value.startsWith('file:')) {
    const url = new URL(value);
    if (url.search || url.hash) fail('tool_policy_denied');
    value = fileURLToPath(url);
  }
  if (!path.isAbsolute(value)) fail('tool_policy_denied');
  return key(path.resolve(value));
}
function file(value) {
  const st = fs.lstatSync(value);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 512*1024) fail('tool_policy_unavailable');
  const bytes = fs.readFileSync(value);
  return {text:bytes.toString('utf8'),stamp:JSON.stringify([key(fs.realpathSync.native(value)),st.dev,st.ino,st.birthtimeMs,st.mtimeMs,st.size,createHash('sha256').update(bytes).digest('hex')])};
}

// Private backend capability, never reconstructed from JSON or tool arguments.
// parentBuiltins is the backend's captured parent permission ceiling, not the
// model's requested loadout. P2 children are always leaves, including write ones.
export function createNativeToolPolicy({role = 'child',access = 'read',parentBuiltins = [],assets = materializeDir,browserExtension = null} = {}) {
  if (!['parent','child','session'].includes(role) || !['read','write'].includes(access)
    || !Array.isArray(parentBuiltins) || parentBuiltins.some(name => !BUILTINS.includes(name))) fail('tool_policy_unproven');
  const allowed = role === 'child' ? (access === 'read' ? READ : BUILTINS).filter(name => parentBuiltins.includes(name)) : [];
  if (role === 'child' && !allowed.length) fail('tool_policy_unproven');
  const policy = Object.freeze({});
  policies.set(policy,{role,access,allowed,assets,browserExtension}); return policy;
}

export function createSubagentToolPolicy(profile, browserExtension) {
  if (!closed(profile,['kind','taskId','access','builtinTools','leaf']) || profile.kind !== 'subagent' || profile.leaf !== true
    || typeof profile.taskId !== 'string' || !profile.taskId || profile.taskId.length > 256
    || !['read','write'].includes(profile.access)) fail('tool_policy_unproven');
  return createNativeToolPolicy({role:'child',access:profile.access,parentBuiltins:profile.builtinTools,browserExtension});
}

// Source-only capability proof for the actual launch package; no import, runtime
// monkey patch, version allowlist or setActiveTools-as-a-security-boundary. These
// expressions deliberately accept only the public/source shape we have examined
// (Pi 1.7.0); source drift leaves native policy unavailable, not permissive.
export function bindNativeToolPolicy(policy, launch) {
  const config = policies.get(policy);
  if (!config) fail('tool_policy_unproven');
  const pkg = launch.packageDir?.();
  if (!pkg || !path.isAbsolute(pkg)) fail('tool_policy_unavailable');
  const requirements = [
    ['dist/core/extensions/types.d.ts', /getAllTools\s*\(\s*\)\s*:\s*ToolInfo\[\]/, /getActiveTools\s*\(\s*\)\s*:\s*string\[\]/, /(?:type|interface)\s+ToolInfo\b[\s\S]*?sourceInfo\s*:\s*SourceInfo/],
    ['dist/core/source-info.js', /BUILTIN_PATH_PREFIX\s*=\s*["']builtin:/, /createSyntheticSourceInfo\s*\([\s\S]*?scope:\s*options.scope\s*\?\?\s*["']temporary["']/],
    ['dist/core/agent-session.js', /getAllTools\s*\(\s*\)[\s\S]*?_toolDefinitions.values\(\)[\s\S]*?sourceInfo/, /createSyntheticSourceInfo\s*\(`\$\{BUILTIN_PATH_PREFIX\}\$\{name\}`\s*,\s*\{\s*source:\s*["']builtin["']/, /definitionRegistry.set\(tool.definition.name,[\s\S]*?sourceInfo:\s*tool.sourceInfo/],
    ['dist/core/extensions/loader.js', /registerTool\(tool\)[\s\S]*?sourceInfo:\s*extension.sourceInfo/],
    ['dist/core/resource-loader.js', /for\s*\(const tool of extension.tools.values\(\)\)\s*\{\s*tool.sourceInfo\s*=\s*extension.sourceInfo/],
  ];
  if (config.role === 'parent' || config.browserExtension) requirements.push(
    ['dist/core/source-info.js', /createSourceInfo\(path,\s*metadata\)[\s\S]*?return\s*\{\s*path,\s*source:\s*metadata.source,\s*scope:\s*metadata.scope,\s*origin:\s*metadata.origin/],
    ['dist/core/resource-loader.js',
      /for\s*\(const r of cliExtensionPaths.extensions\)\s*\{\s*if\s*\(!metadataByPath.has\(r.path\)\)\s*\{\s*metadataByPath.set\(r.path,\s*\{\s*source:\s*["']cli["'],\s*scope:\s*["']temporary["'],\s*origin:\s*["']top-level["']\s*\}\)/,
      /this.applyExtensionSourceInfo\(this.extensionsResult.extensions,\s*metadataByPath\)/,
      /extension.sourceInfo\s*=\s*this.findSourceInfoForPath\(extension.path,\s*undefined,\s*metadataByPath\)/,
      /const exact\s*=\s*metadataByPath.get\(normalizedResourcePath\)\s*\?\?\s*metadataByPath.get\(resourcePath\);\s*if\s*\(exact\)\s*\{\s*return createSourceInfo\(resourcePath,\s*exact\)/],
  );
  if (config.role === 'child') requirements.push(
    ['dist/cli/args.js', /arg\s*===\s*["']--no-extensions["'][\s\S]*?result.noExtensions\s*=\s*true/, /arg\s*===\s*["']--no-mcp["'][\s\S]*?result.noMcp\s*=\s*true/, /arg\s*===\s*["']--tools["']/],
    ['dist/core/resource-loader.js', /this.noExtensions\s*\?\s*cliEnabledExtensions\s*:\s*this.mergePaths/, /disabledBuiltinExtensions.has/],
    ['dist/main.js', /noExtensions:\s*parsed.noExtensions/, /disabledBuiltinExtensions:\s*parsed.noMcp\s*\?\s*\[["']mcp["']\]/],
  );
  const stamps = [];
  try {
    for (const [relative,...patterns] of requirements) {
      const target = path.join(pkg,relative), evidence = file(target);
      if (!patterns.every(pattern => pattern.test(evidence.text))) fail('tool_policy_unavailable');
      stamps.push([target,evidence.stamp]);
    }
  } catch { fail('tool_policy_unavailable'); }
  let controlPath = null;
  if (config.role === 'parent') {
    try {
      controlPath = path.join(config.assets('extensions/pi-gui-subagents'),'index.js');
      absolute(controlPath); stamps.push([controlPath,file(controlPath).stamp]);
    } catch { fail('tool_policy_unavailable'); }
  }
  let browserKey = null;
  if (config.browserExtension) {
    try {
      browserKey = absolute(config.browserExtension);
      const schema = path.resolve(path.dirname(config.browserExtension), '../../lib/browser-runtime-contract.cjs');
      stamps.push([config.browserExtension, file(config.browserExtension).stamp], [schema, file(schema).stamp]);
    } catch { fail('tool_policy_unavailable'); }
  }
  const controlKey = controlPath ? absolute(controlPath) : null;
  const current = () => {
    try { return stamps.every(([target,stamp]) => file(target).stamp === stamp); } catch { return false; }
  };
  const builtin = (name,source) => source.source === 'builtin' && source.path === 'builtin:'+name
    && source.scope === 'temporary' && source.origin === 'top-level' && source.baseDir == null && source.changelogPath == null;
  const cliExtension = (expected, source) => {
    try {
      // Explicit --extension files use CLI metadata, not package metadata. The
      // exact backend-installed path and launch-bound source proof are required;
      // a control name or another CLI extension never grants this capability.
      return expected && absolute(source.path) === expected && source.source === 'cli'
        && source.scope === 'temporary' && source.origin === 'top-level'
        && source.baseDir == null && source.changelogPath == null;
    } catch { return false; }
  };
  return Object.freeze({
    current, role:config.role, access:config.access, controlPath,
    args: Object.freeze(config.role === 'child' ? ['--no-extensions','--no-mcp','--tools',config.allowed.join(',')] : controlPath ? ['--extension',controlPath] : []),
    captureBuiltins(registry) {
      if (!current() || !Array.isArray(registry) || registry.length > BUILTINS.length) fail('tool_policy_denied');
      const names = new Set();
      for (const evidence of registry) {
        if (!closed(evidence,['name','source']) || !BUILTINS.includes(evidence.name)
          || names.has(evidence.name) || !closed(evidence.source,SOURCE_KEYS) || !builtin(evidence.name,evidence.source)) fail('tool_policy_denied');
        names.add(evidence.name);
      }
      return Object.freeze([...names]);
    },
    classify(evidence) {
      if (!current()) fail('tool_policy_unavailable');
      if (!closed(evidence,['name','source']) || typeof evidence.name !== 'string' || !evidence.name || evidence.name.length > 256
        || !closed(evidence.source,SOURCE_KEYS) || SOURCE_KEYS.some(k => evidence.source[k] != null && (typeof evidence.source[k] !== 'string' || evidence.source[k].length > 2048))) fail('tool_policy_denied');
      const {name,source} = evidence, native = builtin(name,source);
      if (CONTROL.includes(name)) {
        if (config.role !== 'parent' || !cliExtension(controlKey, source)) fail('tool_policy_denied');
        return {readOnly:true,kind:'control'};
      }
      if (config.role === 'child' && BROWSER.has(name) && cliExtension(browserKey, source)) {
        // Browser page state is isolated from the worktree's mutation scheduler.
        // Only this launch-bound packaged source receives the browser capability.
        return {readOnly:true,kind:'browser'};
      }
      if (config.role === 'child' && (!config.allowed.includes(name) || !native)) fail('tool_policy_denied');
      if (READ.includes(name) && native) return {readOnly:true,kind:'read'};
      if (['edit','write'].includes(name) && native) return {readOnly:false,kind:'native-write'};
      return {readOnly:false,kind:'unknown'};
    },
  });
}
