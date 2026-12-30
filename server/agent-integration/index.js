import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, closed, directory, hash, idPattern, IntegrationError, manifest, sides, snapshot } from './material.js';
import { createTree, selection, source, treeIdentity } from './git.js';
import { bind, withLease, claim, assertRun, openRun, store, load, archiveRun } from './ownership.js';
import { manualService } from './manual.js';
import { compareTrees, trial } from './comparison.js';

const production = Object.freeze({
  qualified: false, reason: 'p3_r3_unverified', canExecute: false, canApply: false, canMerge: false,
  message: '尚未验证 P3 证据、全部写入者的资源互斥及进程清理。自动 Agent 写入、集成写回和合并均已关闭。',
});
const validId = value => typeof value === 'string' && idPattern.test(value);
const confirmed = (req, keys) => check(closed(req, [...keys, 'confirm']) && req.confirm === true);
const tree = (scope, side) => path.join(scope.active, side);
const receipt = (scope, side) => path.join(scope.active, side + '.result.json');
const namesOf = run => new Set(run.files.map(f => f.path));
const evidence = { evidence: 'offline_git_fixture', projectTests: 'not_run', appliedToSource: false };

function verifyTree(scope, run, side) {
  const root = tree(scope, side);
  check(treeIdentity(root) === run.trees[side], 'tree_changed');
  return snapshot(root, namesOf(run));
}

async function verifiedBase(scope, run) {
  assertRun(scope, run);
  const base = await source(scope, run.files);
  assertRun(scope, run);
  check(base.baselineId === run.baselineId, 'baseline_changed');
  return base;
}

function currentTrees(scope, run, base) {
  const trees = {}, observed = new Set();
  for (const side of sides) {
    const files = verifyTree(scope, run, side);
    const file = receipt(scope, side);
    if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      const result = load(file);
      check(result.id === run.id && result.authorId === run.authors[side] && result.tree === run.trees[side] &&
        result.baselineId === run.baselineId && result.digest === hash(manifest(files)), 'result_changed');
      observed.add(side);
    } else check(hash(manifest(files)) === hash(manifest(base.contents)), 'unowned_changes');
    trees[side] = files;
  }
  return compareTrees(run, base.contents, trees, observed);
}

async function prepare(scope, req, retain) {
  confirmed(req, ['files', 'baselineId']);
  const files = selection(req.files);
  const base = await source(scope, files);
  check(base.baselineId === req.baselineId, 'baseline_changed');
  scope.idle('all');
  scope.guard();
  const run = claim(scope, { id: hash(randomUUID()), files, baselineId: base.baselineId });
  const trees = {};
  try {
    for (const side of sides) {
      trees[side] = await createTree(tree(scope, side), base.contents, () => assertRun(scope, run));
    }
    await verifiedBase(scope, run);
    currentTrees(scope, { ...run, trees }, base);
    assertRun(scope, run);
    store(path.join(scope.active, 'ready.json'), { claim: hash(run), trees });
    return { id: run.id, baselineId: run.baselineId, authors: run.authors };
  } catch (error) {
    retain();
    throw error;
  }
}

// Only the trusted temporary fixture supplies this function. No executable,
// command, cwd, patch, evidence, success flag or owner can be supplied over HTTP.
async function implement(scope, req, retain, worker) {
  confirmed(req, ['id', 'side']);
  const { side } = req;
  check(sides.includes(side) && typeof worker === 'function', 'worker_unavailable');
  const run = openRun(scope, req.id);
  const base = await verifiedBase(scope, run);
  check(!fs.lstatSync(receipt(scope, side), { throwIfNoEntry: false }), 'already_implemented');
  check(hash(manifest(verifyTree(scope, run, side))) === hash(manifest(base.contents)), 'unowned_changes');
  const authorId = run.authors[side];
  scope.idle(side);
  assertRun(scope, run);
  try {
    await worker(Object.freeze({ id: run.id, side, authorId, cwd: tree(scope, side), baselineId: run.baselineId }));
    scope.idle(side);
    await verifiedBase(scope, run);
    const files = verifyTree(scope, run, side);
    const digest = hash(manifest(files));
    assertRun(scope, run);
    store(receipt(scope, side), { id: run.id, authorId, tree: run.trees[side], baselineId: run.baselineId, digest });
    return { id: run.id, authorId, side, digest };
  } catch (error) {
    retain();
    throw error;
  }
}

async function preview(scope, run, req, current, retain) {
  confirmed(req, ['id', 'comparisonId', 'order']);
  const { order } = req;
  check(Array.isArray(order) && order.length === 2 && sides.every(side => order.includes(side)));
  check(req.comparisonId === current.comparison.comparisonId, 'comparison_changed');
  const plan = trial(current, order);
  const candidateId = hash([run.id, plan]);
  const root = path.join(scope.active, candidateId);
  check(!fs.lstatSync(root, { throwIfNoEntry: false }), 'candidate_exists');
  scope.idle('all');
  assertRun(scope, run);
  fs.mkdirSync(root, { mode: 0o700 });
  const token = directory(root);
  const guard = () => {
    assertRun(scope, run);
    check(directory(root) === token, 'directory_changed');
  };
  try {
    const steps = [];
    for (const contents of [current.trees[order[0]], current.joined]) {
      steps.push(await createTree(path.join(root, String(steps.length)), contents, guard));
    }
    const base = await verifiedBase(scope, run);
    const fresh = currentTrees(scope, run, base);
    check(hash(trial(fresh, order)) === hash(plan), 'comparison_changed');
    guard();
    verifySteps(root, steps, plan, namesOf(run));
    store(path.join(root, 'candidate.json'), { id: run.id, token, steps, plan });
    return { id: run.id, candidateId, ...plan, verification: 'material_only' };
  } catch (error) {
    retain();
    throw error;
  }
}

function verifySteps(root, steps, plan, names) {
  for (const n of [0, 1]) {
    const dir = path.join(root, String(n));
    check(treeIdentity(dir) === steps[n], 'candidate_changed');
    const files = snapshot(dir, names);
    check(hash(manifest(files)) === plan.steps[n].materialId, 'candidate_changed');
  }
}

function retest(scope, run, req, current) {
  check(closed(req, ['id', 'candidateId']) && validId(req.candidateId));
  const root = path.join(scope.active, req.candidateId);
  const token = directory(root);
  const record = load(path.join(root, 'candidate.json'));
  const plan = trial(current, record.plan.order);
  check(record.id === run.id && token === record.token && hash(record.plan) === hash(plan) &&
    hash([run.id, plan]) === req.candidateId, 'candidate_changed');
  verifySteps(root, record.steps, plan, namesOf(run));
  return { id: run.id, candidateId: req.candidateId, verification: 'material_only', ...plan };
}

// Never return a directory name as candidate evidence or archive unknown work.
function candidateInventory(scope, run, current) {
  const expected = new Set(['claim.json', 'ready.json', ...sides, ...sides.map(s => s + '.result.json')]);
  const candidates = fs.readdirSync(scope.active).filter(name => !expected.has(name));
  check(candidates.length <= 2 && candidates.every(validId), 'recovery_required');
  for (const candidateId of candidates) retest(scope, run, { id: run.id, candidateId }, current);
  return candidates;
}

async function dispatch(scope, action, req, retain, worker) {
  if (action === 'inspect') {
    check(closed(req, ['files']));
    const { baselineId, baseline } = await source(scope, selection(req.files));
    return { baselineId, baseline };
  }
  if (action === 'prepare') return prepare(scope, req, retain);
  // Discovery is restricted to the bound owner. It never dispatches or releases.
  check(validId(req.id) || (action === 'recover' && closed(req, [])));
  if (action === 'implement') return implement(scope, req, retain, worker);
  const run = openRun(scope, req.id);
  const base = await verifiedBase(scope, run);
  const current = currentTrees(scope, run, base);
  if (action === 'compare' || action === 'recover') {
    check(closed(req, ['id']) || (action === 'recover' && closed(req, [])));
    const candidates = candidateInventory(scope, run, current);
    return { ...current.comparison, baseline: base.baseline, candidates, state: 'reserved' };
  }
  if (action === 'preview') return preview(scope, run, req, current, retain);
  if (action === 'retest') return retest(scope, run, req, current);
  confirmed(req, ['id', 'comparisonId']);
  check(action === 'archive' && req.comparisonId === current.comparison.comparisonId, 'comparison_changed');
  candidateInventory(scope, run, current);
  archiveRun(scope, run, req.comparisonId);
  return { id: run.id, state: 'archived', filesRetained: true };
}

// Bind once per trusted owner. Never spread request data into factory options.
export function createAgentIntegrationService(options = {}) {
  if (options.fixtureRoot === undefined && options.authorize !== undefined) return manualService(options, production);
  let scopeFor, disabled = production.reason;
  const worker = options.implementFixture;
  if (options.fixtureRoot !== undefined) {
    try { scopeFor = bind(options); }
    catch (error) { disabled = error instanceof IntegrationError ? error.message : 'invalid_root'; }
  }
  const capabilities = () => ({ ...production, fixture: !!scopeFor });
  const api = { capabilities };
  for (const action of ['inspect', 'prepare', 'implement', 'compare', 'preview', 'retest', 'recover', 'archive']) {
    api[action] = async (request = {}) => {
      if (!scopeFor) return { ok: false, code: disabled, ...production };
      try {
        const req = structuredClone(request);
        check(req && Object.getPrototypeOf(req) === Object.prototype);
        if (action === 'implement') check(sides.includes(req.side));
        const scope = scopeFor(action, structuredClone(req));
        const result = await withLease(scope, action === 'implement' ? req.side : null,
          retain => dispatch(scope, action, req, retain, worker));
        return { ok: true, ...evidence, ...result };
      } catch (error) {
        return { ok: false, code: error instanceof IntegrationError ? error.message : 'integration_failed' };
      }
    };
  }
  return Object.freeze(api);
}
