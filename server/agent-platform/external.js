import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { canonicalPath, isInside } from '../../lib/safe-path.js';
import { externalAgents, externalModel, nativeExternalModel } from './catalog.js';

const packages = { claude: '@anthropic-ai/claude-code', gemini: '@google/gemini-cli', opencode: 'opencode-ai' };
const names = { claude: 'Claude Code', gemini: 'Gemini CLI', opencode: 'OpenCode' };
const overlaps = (a, b) => isInside(a, b) || isInside(b, a);

// These are dedicated startup grants. Never consult a user's default login,
// discover a key from a project, or pass these variables on to other children.
export function takeExternalSettings(env) {
  const settings = {};
  for (const id of externalAgents) {
    const prefix = 'PI_GUI_' + id.toUpperCase();
    const key = prefix + '_API_KEY';
    const apiKey = env[key];
    delete env[key];
    const models = env[prefix + '_MODELS']?.split(',').map(model => model.trim()) ?? [];
    const valid = models.length && models.length <= 256 && new Set(models).size === models.length &&
      models.every(model => nativeExternalModel(model));
    settings[id] = { apiKey, models: valid ? models : [], prefix: env[prefix + '_PREFIX'],
      executable: id === 'claude' ? env.PI_GUI_CLAUDE_EXE : undefined,
      search: { APPDATA: env.APPDATA, LOCALAPPDATA: env.LOCALAPPDATA, PREFIX: env.PREFIX,
        HOME: env.HOME, USERPROFILE: env.USERPROFILE, PATH: env.PATH } };
  }
  return settings;
}

function install(id, settings, protectedRoots, resolveEntry) {
  const { prefix, search, executable } = settings;
  if (executable === undefined && prefix === undefined && process.platform === 'win32') {
    const home = search.HOME || search.USERPROFILE;
    const candidates = [
      ...(id === 'claude' && home ? [path.join(home, '.local', 'bin', 'claude.exe')] : []),
      ...(search.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir))
        .map(dir => path.join(dir, id + '.exe')),
    ];
    for (const file of candidates) {
      try {
        if (!fs.statSync(file).isFile()) continue;
        const actual = fs.realpathSync.native(file);
        if (!protectedRoots().some(root => overlaps(canonicalPath(root), actual))) {
          return pin(actual, path.dirname(actual), null, false);
        }
      } catch { /* Continue through the native installation locations. */ }
    }
  }
  // The standalone Windows installation has no npm package metadata.
  // Only an explicit host path is trusted. Verify the version on native init.
  if (executable !== undefined) {
    if (prefix !== undefined || id !== 'claude' || process.platform !== 'win32' || !path.isAbsolute(executable) ||
        path.basename(executable).toLowerCase() !== 'claude.exe') return { reason: 'invalid_configuration' };
    const actual = fs.realpathSync.native(executable);
    const pkg = path.dirname(actual);
    if (path.basename(actual).toLowerCase() !== 'claude.exe' ||
        protectedRoots().some(root => overlaps(canonicalPath(root), pkg))) return { reason: 'invalid_configuration' };
    return pin(actual, pkg, null, false);
  }
  if (prefix !== undefined && !path.isAbsolute(prefix)) return { reason: 'invalid_configuration' };
  const pkgName = packages[id];
  const entry = resolveEntry({ pkgName, binName: id, env: prefix ? { PREFIX: prefix } : search });
  if (!entry.ok) return { reason: entry.reason === 'not-installed' ? 'not_installed' : 'invalid_configuration' };
  const { version, packageDir, entryPath } = entry;
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) return { version, reason: 'invalid_configuration' };
  const actual = fs.realpathSync.native(entryPath);
  const pkg = fs.realpathSync.native(packageDir);
  if (prefix && !isInside(fs.realpathSync.native(prefix), pkg) || !isInside(pkg, actual) ||
      !path.isAbsolute(entryPath) || entry.kind === 'exe' && (entry.cmd !== entryPath || entry.baseArgs.length) ||
      protectedRoots().some(root => overlaps(canonicalPath(root), pkg))) return { reason: 'invalid_configuration' };
  return pin(actual, pkg, version, entry.kind === 'node');
}

function pin(actual, pkg, version, node) {
  const stat = fs.statSync(actual, { bigint: true });
  if (!stat.isFile()) return { reason: 'invalid_configuration' };
  return { version, command: node ? process.execPath : actual,
    args: node ? [actual] : [], packageDir: pkg,
    identity: [actual, stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.size, stat.mtimeNs].join(':') };
}

// Wrap the lazy host as well as the single-project host. Missing Pi/Codex
// credentials must neither disable a configured CLI nor authorize another one.
export function withExternalAgents(base, { reviewProject, projectDirectory, protectedRoots, dataDir },
  { registry, createStorePermissions, externalSettings, resolveEntry, createExternalProfile }) {
  if (!registry || !externalSettings) return Object.freeze(base);
  const externalDrivers = {};
  const pinned = new Map();
  const projects = new Map();
  const verified = new Set();
  const routeKey = (scope, agent, model) => JSON.stringify([scope.projectId, agent, model]);
  for (const id of externalAgents) {
    const adapter = registry.get(id);
    if (adapter?.id === id && typeof adapter.createInteractive === 'function') {
      externalDrivers[id] = adapter.createInteractive.bind(adapter);
    }
  }
  let grant, invalidGrant = false;
  if (reviewProject !== undefined) {
    try { grant = projectDirectory(reviewProject); } catch { invalidGrant = true; }
  }
  function allowed(scope, review, fullAccess = false) {
    try {
      const workspace = projectDirectory(scope.cwd);
      if (!workspace.projectId || workspace.workspaceId !== 'project-' + workspace.projectId ||
          !Object.keys(workspace).every(key => scope[key] === workspace[key]) ||
          !fullAccess && (invalidGrant || grant && !same(grant, workspace))) return false;
      const prior = projects.get(workspace.projectId);
      if (prior && !same(prior, workspace)) return false;
      if (!prior) projects.set(workspace.projectId, { ...workspace });
      return !review || !!scope.conversationId && !!scope.owner?.sessionId &&
        scope.conversationId === scope.owner.conversationId && same(scope.workspace, workspace);
    } catch { return false; }
  }
  function describe(scope, id, fullAccess = true) {
    const item = { id, name: names[id], available: false, enabled: false, models: [], account: 'unknown' };
    if (!allowed(scope, false, fullAccess) || !externalDrivers[id]) return { ...item, reason: 'qualification_required' };
    try {
      const settings = externalSettings[id];
      const entry = install(id, settings, protectedRoots, resolveEntry);
      item.version = entry.version;
      if (entry.reason) return { ...item, reason: entry.reason };
      if (overlaps(entry.packageDir, canonicalPath(scope.cwd))) return { ...item, reason: 'invalid_configuration' };
      const configured = fullAccess ? settings.models : settings.models.filter(externalModel);
      if (!fullAccess && !configured.length) return { ...item, reason: 'qualification_required' };
      if (!fullAccess && (typeof settings.apiKey !== 'string' || !/^[\x21-\x7e]{8,4096}$/.test(settings.apiKey))) {
        return { ...item, reason: 'login_required' };
      }
      if (!pinned.has(id)) pinned.set(id, entry);
      if (!same(pinned.get(id), entry)) return { ...item, reason: 'profile_changed' };
      const models = fullAccess ? [...new Set(['native/default', ...configured])] : configured;
      return { ...item, enabled: true, available: true, reason: '', fullAccess,
        models: models.map(model => ({ id: model, name: model === 'native/default' ? 'CLI default' : model,
          verified: verified.has(routeKey(scope, id, model)) })) };
    } catch { return { ...item, reason: 'invalid_configuration' }; }
  }
  const catalog = (scope, fullAccess = true) => externalAgents.map(id => describe(scope, id, fullAccess));
  function enabled(scope, id, model, fullAccess = false) {
    if (!externalAgents.includes(id)) return false;
    const driver = describe(scope, id, fullAccess);
    if (!driver.available || !driver.models.length) return false;
    // Native CLIs accept explicit --model IDs even when they don't expose
    // a catalog. The dedicated reviewer still requires a configured route.
    if (model === undefined) return true;
    return fullAccess ? nativeExternalModel(model) : driver.models.some(row => row.id === model);
  }
  function issue(scope, { agent, model, permission, reasoning }, digest, review = false) {
    const fullAccess = !review && permission === 'full';
    const current = () => allowed(scope, review, fullAccess) && enabled(scope, agent, model, fullAccess) &&
      (!review || verified.has(routeKey(scope, agent, model)));
    if (!current() || !/^[a-f0-9]{64}$/.test(digest)) return null;
    const temp = fs.realpathSync.native(os.tmpdir());
    const outside = root => [scope.cwd, dataDir, ...protectedRoots()].every(dir => !overlaps(canonicalPath(dir), root));
    return createExternalProfile({ temp, agent, model, digest, entry: pinned.get(agent),
      apiKey: fullAccess ? undefined : externalSettings[agent].apiKey, createStorePermissions,
      ...(fullAccess && { cwd: scope.cwd, fullAccess: true, reasoning }),
      permitted: root => outside(root) && current() });
  }
  // Credentials and model names permit a user-confirmed first chat only.
  // Reviews require a successful, settled exchange on this project and route.
  function confirmExternal(scope, { agent, model, permission }) {
    if (permission === 'isolated' && enabled(scope, agent, model)) verified.add(routeKey(scope, agent, model));
  }
  const profiles = scope => allowed(scope, true) ? catalog(scope, false)
    .map(row => ({ ...row, models: row.models.filter(model => model.verified) }))
    .filter(row => row.models.length) : [];
  return Object.freeze({ ...base, externalDrivers: Object.freeze(externalDrivers), externalCatalog: catalog,
    externalEnabled: enabled, externalProfile: issue, confirmExternal,
    delegation: scope => base.delegation(scope) || profiles(scope).length > 0,
    profiles: scope => [...base.profiles(scope), ...profiles(scope)],
    review(scope, target, task) {
      if (!externalAgents.includes(target)) return base.review(scope, target, task);
      if (target !== task.target || task.threadId != null || !task.material?.included?.length ||
          task.material.excluded?.length || task.material.truncated !== false || !task.material.text) return null;
      return issue(scope, { agent: target, model: task.model }, task.material.digest, true);
    } });
}
