import fs from 'node:fs';
import path from 'node:path';

export const GROUPS = Object.freeze(['core', 'ui', 'security', 'native', 'faults', 'integration', 'runtime']);

// Rounded Windows medians >= 20s from six successful runs (docs/testing.md).
// These are costs keyed by the first test file, never executable commands.
// Short and unseen leaves use the remaining cohort's mean. A multi-file
// node --test invocation is one process tree with one measured cost.
const SECONDS = new Map(Object.entries({
  'session-revert-object-faults': 606,
  'session-revert-object-writer': 354,
  'session-revert-object-runtime': 321,
  'session-revert-sacl-witness': 284,
  'session-revert-object-service': 234,
  'candidate-apply': 158,
  'candidate-runs': 138,
  'candidate-adoption': 127,
  'provider-management-contract': 121,
  'session-change-store': 116,
  'session-revert-object-confirmation': 99,
  'session-revert-inplace': 99,
  'provider-auth-rebuild-integration': 88,
  'sea-assets': 82,
  'secure-files': 80,
  'native-subagent-worktrees': 78,
  'session-revert-store': 78,
  'session-scoped-mutations': 70,
  'smoke': 69,
  'git': 68,
  'p1-git-security': 58,
  'p1-project-config-security': 57,
  'session-revert-inplace-safety': 56,
  'session-revert-apply': 56,
  'native-subagent-protocol': 55,
  'mcp-management-ui': 41,
  'project-config': 38,
  'execution-view-dom-ordering': 36,
  'session-title-store': 34,
  'session-ux-phase4d': 33,
  'native-subagent-workspace': 29,
  'system-storage-p2': 26,
  'parallel-runtime-integration': 24,
  'sessions': 23,
  'worktrees': 21,
}));

// Only real desktop tests need the preinstalled, checksum-verified runtime.
// The historical store reader uses git show v0.24.0:server/session-change-store.js.
const AFFINITY = new Map([
  ['provider-credential-desktop.cjs', 'core'],
  ['execution-view-dom-ordering.cjs', 'core'],
  ['design-system-buttons.cjs', 'core'],
  ['session-revert-object-store.cjs', 'security'],
  ['html-artifact-security.cjs', 'security'],
  ['html-artifact-process.cjs', 'faults'],
]);

function validateGroupNames(groups) {
  if (!Array.isArray(groups) || groups.length === 0) throw new Error('test groups must be a non-empty array');
  if (new Set(groups).size !== groups.length) throw new Error('test groups contain duplicates');
  for (const group of groups) {
    if (!GROUPS.includes(group)) throw new Error(`unknown test group: ${group}`);
  }
}

function splitCommandChain(script) {
  return String(script)
    .split(/\s+&&\s+/)
    .map((command) => command.trim())
    .filter(Boolean);
}

function expandLeafCommands(packageJson) {
  const scripts = packageJson.scripts;
  if (!scripts || typeof scripts.test !== 'string' || !scripts.test.trim()) {
    throw new Error('package.json is missing scripts.test');
  }

  const leaves = [];
  const seen = new Set();
  const batches = [];

  function expandScript(name, stack) {
    if (stack.includes(name)) throw new Error(`cyclic npm script: ${[...stack, name].join(' -> ')}`);
    const script = scripts[name];
    if (typeof script !== 'string' || !script.trim()) throw new Error(`npm script not found: ${name}`);
    for (const command of splitCommandChain(script)) {
      const alias = command.match(/^npm run ([^\s]+)$/);
      if (alias) {
        expandRun(alias[1], [...stack, name]);
        continue;
      }
      if (seen.has(command)) throw new Error(`duplicate leaf test command: ${command}`);
      seen.add(command);
      leaves.push(command);
    }
  }

  function expandRun(name, stack) {
    if (stack.includes(name)) throw new Error(`cyclic npm script: ${[...stack, name].join(' -> ')}`);
    // Keep nested aliases with lifecycle setup/teardown in one VM. Root
    // hooks are themselves independent suites in this repository.
    const start = leaves.length;
    for (const hook of [`pre${name}`, name, `post${name}`]) {
      if (hook !== name && !(typeof scripts[hook] === 'string' && scripts[hook].trim())) continue;
      expandScript(hook, hook === name ? stack : [...stack, name]);
    }
    if (scripts[`post${name}`] || (name !== 'test' && scripts[`pre${name}`])) {
      batches.push(leaves.slice(start));
    }
  }

  expandRun('test', []);
  return { leaves, batches };
}

// Inspect the two canonical Node forms without expanding or executing shell
// text. A normal script's later arguments are data, not additional test files.
const TEST_FILE = /^(?:tests|prototype)\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[cm]?js$/;
export function testFilesForCommand(command) {
  const [runner, entry, ...args] = String(command).split(/\s+/);
  if (runner !== 'node') return [];
  if (entry !== '--test' && args.some(arg => !/^[\w./:=@-]+$/.test(arg))) return [];
  const files = entry === '--test' ? args : [entry];
  // Never silently discard an unrecognized target in a multi-file invocation.
  return files.every(file => TEST_FILE.test(file)) ? files : [];
}

function affinity(file) {
  if (!file.startsWith('tests/')) return null;
  const name = file.slice('tests/'.length);
  if (AFFINITY.has(name)) return AFFINITY.get(name);
  if (/^html-artifact-(?:ui|viewer|frame|layout|reading|theme|activity|lifecycle)[.-]/.test(name)) return 'ui';
  if (name.startsWith('html-artifact-')) return 'core';
  return null;
}

export function classifyTestCommand(command, groups = GROUPS) {
  validateGroupNames(groups);
  const pinned = new Set(testFilesForCommand(command).map(affinity).filter(Boolean));
  if (pinned.size > 1 && testFilesForCommand(command).includes('tests/session-revert-object-store.cjs')) {
    throw new Error('conflicting checkout requirements in multi-file command');
  }
  if (pinned.size > 1) return 'core';
  return pinned.values().next().value ?? null;
}

export function createTestGroupPlan({ root = process.cwd(), packageJson, groups = GROUPS } = {}) {
  validateGroupNames(groups);
  if (!packageJson) throw new Error('packageJson is required');
  const { leaves, batches } = expandLeafCommands(packageJson);
  const batchByCommand = new Map();
  for (const batch of batches) {
    for (const command of batch) batchByCommand.set(command, batch);
  }
  const byGroup = new Map(groups.map(group => [group, []]));
  const groupByCommand = new Map();
  const load = new Map(groups.map(group => [group, 0]));
  const pending = [];
  function assign(batch, group, cost) {
    if (!load.has(group)) throw new Error(`required runner missing: ${group}`);
    for (const command of batch) groupByCommand.set(command, group);
    load.set(group, load.get(group) + cost);
  }
  for (const command of leaves) {
    const batch = batchByCommand.get(command) ?? [command];
    if (command !== batch[0]) continue;
    const pins = new Set(batch.map(item => classifyTestCommand(item)).filter(Boolean));
    if (pins.size > 1) throw new Error(`conflicting lifecycle requirements: ${command}`);
    const cost = batch.reduce((sum, item) => {
      const file = testFilesForCommand(item)[0];
      const key = file?.startsWith('tests/') ? file.slice('tests/'.length).replace(/\.cjs$/, '') : null;
      return sum + (SECONDS.get(key) ?? 2.4);
    }, 0);
    if (pins.size) assign(batch, pins.values().next().value, cost);
    else pending.push({ batch, cost });
  }
  // Stable longest-processing-time first. Break ties by canonical order and
  // fixed runner order, then restore original relative order inside each VM.
  for (const { batch, cost } of pending.sort((a, b) => b.cost - a.cost)) {
    const group = groups.reduce((a, b) => load.get(a) <= load.get(b) ? a : b);
    assign(batch, group, cost);
  }
  for (const command of leaves) byGroup.get(groupByCommand.get(command)).push(command);
  return { root, groups, leaves, byGroup, groupByCommand };
}

export function validateTestGroupPlan(plan) {
  validateGroupNames(plan.groups);
  if (!Array.isArray(plan.leaves) || plan.leaves.length === 0) throw new Error('canonical test chain is empty');
  if (plan.leaves.length !== new Set(plan.leaves).size) throw new Error('canonical test chain contains duplicate leaves');

  const grouped = [];
  for (const group of plan.groups) {
    const commands = plan.byGroup.get(group);
    if (!commands || commands.length === 0) throw new Error(`test group is empty: ${group}`);
    const canonicalOrder = plan.leaves.filter((command) => plan.groupByCommand.get(command) === group);
    if (commands.length !== canonicalOrder.length || commands.some((command, index) => command !== canonicalOrder[index])) {
      throw new Error(`test group order differs from canonical test chain: ${group}`);
    }
    grouped.push(...commands);
  }
  if (grouped.length !== plan.leaves.length) throw new Error('group union length differs from canonical test chain');
  if (new Set(grouped).size !== new Set(plan.leaves).size) throw new Error('group union differs from canonical test chain');

  for (const command of plan.leaves) {
    const files = testFilesForCommand(command);
    if (!files.length) throw new Error(`unsupported canonical test command: ${command}`);
    for (const file of files) {
      if (!fs.statSync(path.join(plan.root, file), { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`canonical test file does not exist or is not a file: ${file}`);
      }
    }
  }
  return true;
}
