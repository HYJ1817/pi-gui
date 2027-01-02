import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sameStatIdentity } from '../../lib/file-identity.js';
import { rememberRevision } from '../../lib/agent-revisions.js';
import { passesMaterialScreen } from '../../lib/agent-material-screen.js';
import { sanitizeLine } from '../../lib/redact.js';
import { digest, privateJournal } from './journal.js';
import { reviewTargets } from './catalog.js';

const LIMIT = 2 * 1024 * 1024;
const drivers = [...reviewTargets, 'pi-runtime', 'claude-code', 'grok-build', 'antigravity'];
const references = ['skills', 'extensions', 'mcp', 'tools'];
const stat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const idPattern = /^profile-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export class ProfileError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function check(ok, code = 'invalid') { if (!ok) throw new ProfileError(code); }
function exact(value, keys) {
  check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).every(k => keys.includes(k)));
}
function line(value, limit) {
  check(typeof value === 'string' && value.trim() && value.length <= limit &&
    !/[\x00-\x1f\x7f\ud800-\udfff\u202a-\u202e\u2066-\u2069]/u.test(value));
  const text = value.trim();
  check(passesMaterialScreen(text) && sanitizeLine(text, limit) === text &&
    !/(?:\b(?:bearer|basic)\s+\S+|\b(?:sk-|rk-|pk-|gh[pousr]_|github_pat_|xox[baprs]-|npm_)[\w-]{8,}|-----BEGIN .*KEY|(?:secret|authorization|credential|cookie|token|password|api[_-]?key)["']?\s*[:=])/iu.test(text), 'sensitive_input');
  return text;
}
function ref(value) {
  check(typeof value === 'string' && /^[a-z0-9][a-z0-9._:@/+~-]{0,159}$/i.test(value) && !value.includes('..') && !value.includes('://'));
  return line(value, 160);
}
function refs(list = []) {
  check(Array.isArray(list) && list.length <= 128 && new Set(list).size === list.length);
  return Array.from(list, ref).sort();
}
function integer(value, min, max) {
  check(Number.isSafeInteger(value) && value >= min && value <= max);
  return value;
}

// Only the host's *review* qualification can make a saved role invitable.
// Installation, login and chat availability alone prove no review capability.
export function qualificationMatrix({ available = [], evidence = {} } = {}) {
  const names = { pi: 'Isolated Pi', codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI', opencode: 'OpenCode',
    'pi-runtime': 'Project Pi', 'claude-code': 'Claude Code (legacy)', 'grok-build': 'Grok Build', antigravity: 'Antigravity' };
  return drivers.map(id => {
    const rows = available.filter(item => item.id === id);
    const current = rows.length === 1 && rows[0];
    const observed = reviewTargets.includes(id) && evidence[id] === true;
    const qualified = observed && current?.available === true && Array.isArray(current.models) && current.models.length > 0 &&
      current.models.every(m => m && typeof m.id === 'string' && typeof m.name === 'string') &&
      new Set(current.models.map(m => m.id)).size === current.models.length;
    return {
      id, name: names[id] || id,
      status: qualified ? 'qualified' : current?.status === 'unknown' ? 'unknown' : current?.available === false ? 'unavailable' : 'unknown',
      reason: qualified ? '' : current?.available === false ? 'qualification_required' : 'unknown',
      models: qualified ? current.models.map(({ id, name }) => ({ id, name })) : [], observed,
    };
  });
}

export function validateAgentProfile(input) {
  exact(input, ['id', 'version', 'name', 'icon', 'duty', 'executor', 'reasoning', ...references,
    'delegates', 'environment', 'budget']);
  const { executor, budget = {}, reasoning = 'default' } = input;
  exact(executor, ['agent', 'model']);
  check(drivers.includes(executor.agent), 'driver_unavailable');
  exact(budget, ['maxTokens', 'maxDurationMs']);
  check(['default', 'off', 'minimal', 'low', 'medium', 'high', 'max'].includes(reasoning));
  check((executor.model === undefined || typeof executor.model === 'string') &&
    (input.environment === undefined || typeof input.environment === 'string'));
  const profile = {
    name: line(input.name, 64), icon: line(input.icon ?? 'agent', 32), duty: line(input.duty, 220),
    executor: { agent: executor.agent, model: executor.model ? ref(executor.model) : '' }, reasoning,
    skills: refs(input.skills), extensions: refs(input.extensions), mcp: refs(input.mcp), tools: refs(input.tools),
    delegates: refs(input.delegates), environment: input.environment ? ref(input.environment) : '',
    budget: {
      maxTokens: budget.maxTokens == null ? null : integer(budget.maxTokens, 1, 1_000_000),
      maxDurationMs: budget.maxDurationMs == null ? null : integer(budget.maxDurationMs, 1000, 86_400_000),
    },
  };
  check(typeof input.id === 'string' && idPattern.test(input.id));
  return { id: input.id, version: integer(input.version, 1, Number.MAX_SAFE_INTEGER), ...profile };
}

function validateState(state) {
  exact(state, ['key', 'version', 'revision', 'profiles', 'preference']);
  check(state.version === 1 && ['ask', 'full'].includes(state.preference) && Array.isArray(state.profiles));
  check(state.profiles.length <= 128, 'capacity');
  const roles = new Map(), names = new Set();
  for (const item of state.profiles) {
    const profile = validateAgentProfile(item);
    check(digest(profile) === digest(item), 'storage');
    const key = profile.name.normalize('NFKC').toLowerCase();
    check(!roles.has(item.id) && !names.has(key), 'conflict');
    names.add(key);
    roles.set(item.id, profile);
  }
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    check(roles.has(id), 'reference_unavailable');
    check(!visiting.has(id), 'profile_cycle');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const next of roles.get(id).delegates) visit(next);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of roles.keys()) visit(id);
  return state;
}

// Use the same physical workspace checks as conversations and a separate
// private namespace. No disk lock survives an async boundary.
function profileStore(options) {
  const { createStoreDisk, protectedRoots = () => [] } = options;
  const { verify } = privateJournal(options);
  const revisions = new Map();
  let base, directory;
  function access(scope, change) {
    const parts = [scope.projectId, scope.workspaceId, scope.workspaceEpoch];
    check(parts.every(value => typeof value === 'string' && value.length || Number.isSafeInteger(value)), 'invalid_scope');
    const key = digest(parts);
    const id = [key.slice(0, 8), key.slice(8, 12), '8' + key.slice(13, 16), 'a' + key.slice(17, 20), key.slice(20, 32)].join('-');
    const root = path.join(verify(scope), 'agent-profiles');
    function guard() {
      check(path.join(verify(scope), 'agent-profiles') === root, 'storage');
      const outer = stat(root);
      check(outer ? outer.isDirectory() && (!base || sameStatIdentity(outer, base)) : !base, 'storage');
      base ??= outer;
      const inner = outer && stat(path.join(root, 'subagent-tasks'));
      check(inner ? inner.isDirectory() && (!directory || sameStatIdentity(inner, directory)) : !directory, 'storage');
      directory ??= inner;
      return [...protectedRoots(), scope.cwd];
    }
    function decode(snapshot) {
      if (!snapshot) {
        check(!revisions.has(key), 'storage');
        return { key, version: 1, revision: 0, profiles: [], preference: 'full' };
      }
      try {
        const { state, checksum } = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(snapshot.bytes));
        check(state.key === key && checksum === digest(state) && Number.isSafeInteger(state.revision) && state.revision > 0);
        validateState(state);
        check(rememberRevision(revisions, key, state.revision, checksum));
        return state;
      } catch { throw new ProfileError('storage'); }
    }
    guard();
    if (!base) {
      if (!change) return decode(null);
      try { fs.mkdirSync(root, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      guard();
    }
    const disk = createStoreDisk({ dataDir: root, protectedRoots: guard, maxBytes: LIMIT, recheckPrivacy: true });
    if (!change) return decode(disk.read(id));
    let failure;
    const result = disk.withLock(id, verifyLock => {
      const previous = disk.read(id);
      let state, output, checksum, bytes;
      try {
        state = decode(previous);
        output = change(state);
        validateState(state);
        check(Number.isSafeInteger(++state.revision), 'capacity');
        checksum = digest(state);
        bytes = Buffer.from(JSON.stringify({ state, checksum }));
        check(bytes.length <= LIMIT, 'capacity');
        guard();
      } catch (error) { failure = error; return; }
      disk.write(id, bytes, previous, verifyLock);
      check(rememberRevision(revisions, key, state.revision, checksum), 'storage');
      return { revision: state.revision, ...output };
    }, true);
    if (failure) throw failure;
    guard();
    return result;
  }
  return (scope, change) => {
    try { return access(scope, change); }
    catch (error) {
      if (error instanceof ProfileError || error?.code === 'stale_workspace') throw error;
      if (error?.code === 'subagent_storage_private_unavailable') throw new ProfileError('privacy_unavailable');
      if (['subagent_storage_busy', 'subagent_conflict'].includes(error?.code)) throw new ProfileError('conflict');
      throw new ProfileError('storage');
    }
  };
}

export function createAgentProfileService(options) {
  const access = profileStore(options);
  const catalog = options.matrix ?? (() => qualificationMatrix());
  const resolve = options.resolveReference ?? (() => null);
  function referenceState(scope, profile) {
    const values = references.flatMap(kind => profile[kind].map(id => ({ kind, id })));
    if (profile.environment) values.push({ kind: 'environment', id: profile.environment });
    return values.map(ref => resolve(ref, scope));
  }
  function issue(scope, profile, drivers) {
    if (referenceState(scope, profile).some(ok => ok !== true)) return 'reference_unavailable';
    const row = drivers.find(driver => driver.id === profile.executor.agent);
    if (row?.status !== 'qualified' || !reviewTargets.includes(row.id)) return 'qualification_required';
    if (!row.models.some(item => item.id === profile.executor.model)) return 'model_unavailable';
    // Current review adapters are isolated, tool-free, non-recursive and have
    // no per-turn reasoning or token/time enforcement. Never ignore a limit.
    if (references.some(key => profile[key].length) || profile.delegates.length ||
        profile.environment && profile.environment !== 'isolated' || profile.reasoning !== 'default') return 'permission_denied';
    if (profile.budget.maxTokens || profile.budget.maxDurationMs) return 'budget_unknown';
    return '';
  }
  function issues(scope, state, drivers) {
    return state.profiles.flatMap(profile => {
      const code = issue(scope, profile, drivers);
      return code ? [{ id: profile.id, code }] : [];
    });
  }
  function read(scope) {
    const state = access(scope), drivers = catalog(scope);
    return { revision: state.revision, profiles: state.profiles, preference: state.preference, drivers,
      issues: issues(scope, state, drivers) };
  }
  function save(scope, input) {
    exact(input, ['revision', 'profile']);
    const drivers = catalog(scope);
    return access(scope, state => {
      check(input.revision === state.revision, 'conflict');
      const value = input.profile;
      check(value && Object.getPrototypeOf(value) === Object.prototype);
      const prior = state.profiles.find(p => p.id === value.id);
      if (value.id !== undefined && value.id !== '') check(prior && value.version === prior.version, 'conflict');
      else check(value.version === undefined);
      const profile = validateAgentProfile({ ...value, id: prior?.id ?? 'profile-' + randomUUID(), version: (prior?.version ?? 0) + 1 });
      check(!referenceState(scope, profile).includes(false), 'reference_unavailable');
      if (prior) state.profiles[state.profiles.indexOf(prior)] = profile;
      else state.profiles.push(profile);
      return { profile, issues: issues(scope, state, drivers) };
    });
  }
  function remove(scope, input) {
    exact(input, ['revision', 'id', 'version']);
    return access(scope, state => {
      const prior = state.profiles.find(p => p.id === input.id);
      check(input.revision === state.revision && prior && prior.version === input.version, 'conflict');
      state.profiles.splice(state.profiles.indexOf(prior), 1);
      return { removed: input.id };
    });
  }
  function preference(scope, input) {
    exact(input, ['revision', 'preference']);
    return access(scope, state => {
      check(input.revision === state.revision, 'conflict');
      check(['full', 'ask'].includes(input.preference));
      state.preference = input.preference;
      return { preference: state.preference };
    });
  }
  function members(scope, selected, task) {
    check(Array.isArray(selected) && selected.length && selected.length <= 16 && typeof task === 'string' && task.trim());
    const { profiles, issues } = read(scope), seen = new Set();
    return selected.map(selection => {
      exact(selection, ['id', 'version']);
      const role = profiles.find(p => p.id === selection.id);
      check(role && role.version === selection.version, 'profile_changed');
      check(!seen.has(role.id), 'conflict');
      seen.add(role.id);
      const code = issues.find(row => row.id === role.id)?.code;
      check(!code, code);
      return { target: role.executor.agent, model: role.executor.model,
        role: { id: role.id, version: role.version, name: role.name },
        prompt: JSON.stringify({ duty: role.duty, task: task.trim() }) };
    });
  }
  return Object.freeze({ read, save, remove, preference, members });
}
