import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { normalizeForCompare } from '../../lib/safe-path.js';
import { check, hash, closed, read, directory, manifest, sides, IntegrationError, idPattern } from './material.js';
import { store, load, privateDirectory, verifyPrivateTree } from './ownership.js';
import { bindManual, inspectSource, limit, pathsOf, exists, textOnly } from './manual-source.js';
import { privateIndex, slot } from './manual-git.js';
import { compareTrees, trial } from './comparison.js';

const methods = ['inspect', 'prepare', 'recover', 'compare', 'save', 'preview', 'retest', 'archive'];
const evidence = { evidence: 'manual_local_text', projectTests: 'not_run', appliedToSource: false };
const isId = value => typeof value === 'string' && idPattern.test(value);
const show = contents => [...contents].map(([name, bytes]) => ({ path: name, text: textOnly(bytes) }));
const fail = error => ({ ok: false, code: error instanceof IntegrationError ? error.message : 'integration_unavailable' });
const folder = dir => fs.mkdirSync(dir, { mode: 0o700 });
const decisions = ['accepted', 'changes_requested'];

// The host creates a service per request. Share witnesses for the lifetime of
// this process, keyed by the canonical active slot so replacing a storage
// directory cannot erase its witness. A fresh process can validate the history
// on disk, but cannot distinguish a complete old snapshot from the latest one.
const observedRuns = new Map();
const slotKey = scope => normalizeForCompare(scope.active);

function witnessFor(scope) {
  const known = observedRuns.get(slotKey(scope));
  check(!known || known.identity === scope.identity, 'recovery_required');
  return known;
}

function hasActive(scope) {
  const known = witnessFor(scope);
  const present = exists(scope.active);
  check(!known || present !== known.archived, 'recovery_required');
  return present;
}

function rememberRun(scope, run, archived = false) {
  observedRuns.set(slotKey(scope), { identity: scope.identity, id: run.id, token: run.token,
    revision: run.revision, checksum: hash(run), archived });
}

// Source filenames are only metadata. Private files have service-generated
// numeric names and each revision is immutable, even when editing a conflict.
function put(root, label, contents, base) {
  const dir = path.join(root, label);
  folder(dir);
  const token = directory(dir);
  let n = 0;
  for (const bytes of contents.values()) {
    check(directory(dir) === token, 'directory_changed');
    fs.writeFileSync(path.join(dir, slot(n++)), bytes, { flag: 'wx', mode: 0o600 });
  }
  const ref = { label, token, digest: hash(manifest(contents)) };
  if (base) ref.git = privateIndex(dir, base, true);
  get(root, ref, [...contents.keys()], base);
  return ref;
}

function get(root, ref, names, base) {
  check(/^(base|left|right|candidate)-\d{1,3}$/.test(ref.label), 'invalid_evidence');
  const dir = path.join(root, ref.label);
  check(directory(dir) === ref.token && fs.readdirSync(dir).length === names.length + (base ? 1 : 0), 'tree_changed');
  if (base) check(isId(ref.git) && privateIndex(dir, base) === ref.git, 'tree_changed');
  else check(!ref.git, 'invalid_evidence');
  const contents = new Map();
  names.forEach((name, n) => contents.set(name, read(path.join(dir, slot(n)), limit)));
  check(hash(manifest(contents)) === ref.digest, 'tree_changed');
  return contents;
}

function record(file) {
  try { return load(file); }
  catch (error) {
    if (error instanceof SyntaxError) throw new IntegrationError('invalid_evidence');
    throw error;
  }
}

function decisionOf(root, run) {
  const decision = record(path.join(root, 'review-' + run.revision + '.json'));
  check(hash(decision) === run.review && decision.id === run.id && decision.revision === run.revision &&
    decision.candidateId === run.candidate.id && decisions.includes(decision.decision), 'invalid_evidence');
  return decision.decision;
}

// The state files are immutable snapshots. Check the bounded sequence of
// transitions too: an older missing decision must not disappear after an edit.
function verifyHistory(root, run, known) {
  let previous = run.revision ? record(path.join(root, 'state-0.json')) : run;
  check(previous.revision === 0 && same(previous.history, []) && !previous.review && !previous.candidate &&
    sides.every(side => previous[side]?.label === side + '-0' && previous[side].digest === previous.base.digest),
    'invalid_evidence');
  let observed = known?.revision === 0 ? previous : null;
  for (let revision = 1; revision <= run.revision; revision++) {
    const next = revision === run.revision ? run : record(path.join(root, 'state-' + revision + '.json'));
    const label = run.history[revision - 1];
    const expected = { ...previous, revision, history: [...previous.history, label] };
    if (label.startsWith('review-')) {
      check(previous.candidate && !previous.review && isId(next.review), 'invalid_evidence');
      expected.review = next.review;
      decisionOf(root, expected);
    } else if (label.startsWith('candidate-')) {
      check(!previous.candidate && next.candidate?.ref?.label === label && isId(next.candidate.id), 'invalid_evidence');
      expected.candidate = next.candidate;
    } else {
      const side = label.split('-')[0];
      check(next[side]?.label === label, 'invalid_evidence');
      expected[side] = next[side];
      expected.candidate = null;
      if (Object.hasOwn(next, 'review')) expected.review = null;
      else delete expected.review; // Pre-review snapshots have no such field.
    }
    check(same(next, expected), 'invalid_evidence');
    if (known?.revision === revision) observed = next;
    previous = next;
  }
  check(!known || hash(observed) === known.checksum, 'recovery_required');
}

function loadRun(scope) {
  privateDirectory(scope, scope.active);
  return readRun(scope, witnessFor(scope));
}

// Call only after checking the private tree. This read has no host callbacks.
function readRun(scope, known) {
  const root = scope.active;
  const token = directory(root);
  const entries = fs.readdirSync(root);
  const records = entries.filter(name => /^state-\d+\.json$/.test(name));
  const revision = records.length - 1;
  check(revision >= 0 && revision <= 100, 'recovery_required');
  const run = record(path.join(root, 'state-' + revision + '.json'));
  check(run.revision === revision && isId(run.id) && isId(run.baselineId) &&
    run.identity === scope.identity && token === run.token, 'owner_mismatch');
  check(!known || (!known.archived && run.id === known.id && token === known.token && revision >= known.revision),
    'recovery_required');
  pathsOf(run.files);
  // A missing tail record must not silently resurrect a superseded result.
  const expected = new Set(['base-0', 'left-0', 'right-0', 'state-0.json']);
  check(Array.isArray(run.history) && run.history.length === revision, 'invalid_evidence');
  run.history.forEach((label, i) => {
    check(['left', 'right', 'candidate'].some(side => label === side + '-' + (i + 1)) ||
      label === 'review-' + (i + 1) + '.json', 'invalid_evidence');
    expected.add(label);
    expected.add('state-' + (i + 1) + '.json');
  });
  check(entries.length === expected.size && entries.every(name => expected.has(name)), 'recovery_required');
  verifyHistory(root, run, known);
  return run;
}

// Build private bytes outside the committed run. On failed authorization or
// drift, keep the unpublished folder separate; never delete or replay it.
function stageRevision(scope) {
  scope.guard();
  const root = scope.active + '-unpublished-' + randomUUID();
  folder(root);
  const token = privateDirectory(scope, root, true);
  check(!fs.readdirSync(root).length, 'recovery_required');
  return { root, token };
}

function publish(scope, run, stage, previous) {
  const state = 'state-' + run.revision + '.json';
  const file = path.join(stage.root, state);
  check(directory(stage.root) === stage.token, 'directory_changed');
  store(file, run);
  fresh(scope, run);
  // Authorization and source revalidation can take time. Check staged
  // payloads, both indexes and the exact candidate after those callbacks.
  const { view } = evaluate(scope, run, stage);
  check(same(record(file), run), 'invalid_evidence');
  // All authorizer callbacks have returned. Neither the staging root nor
  // the previous revision may have become readable by other principals.
  verifyPrivateTree(scope, stage.root);
  if (run.revision) verifyPrivateTree(scope, scope.active);
  check(directory(stage.root) === stage.token, 'directory_changed');
  if (!run.revision) {
    check(!hasActive(scope), 'resource_reserved');
    fs.renameSync(stage.root, scope.active);
  } else {
    // With the writer lock held, publish the immutable payload first and
    // its state last. An interruption between renames blocks recovery.
    check(same(readRun(scope, witnessFor(scope)), previous), 'recovery_required');
    for (const name of [run.history.at(-1), state]) {
      const target = path.join(scope.active, name);
      check(!exists(target), 'recovery_required');
      fs.renameSync(path.join(stage.root, name), target);
    }
  }
  check(same(readRun(scope, previous ? witnessFor(scope) : null), run), 'recovery_required');
  rememberRun(scope, run);
  if (previous) {
    check(directory(stage.root) === stage.token, 'directory_changed');
    fs.rmdirSync(stage.root);
  }
  return view;
}

function confirmRead(scope, run, result) {
  scope.guard();
  check(!exists(scope.active + '.busy'), 'resource_busy');
  const current = loadRun(scope);
  check(!exists(scope.active + '.busy'), 'resource_busy');
  check(same(current, run), 'stale_run');
  rememberRun(scope, current);
  return result;
}

function evaluate(scope, run, stage) {
  // Publication already checked authority and the lease in fresh(). Do
  // not insert another host callback between source and private reads.
  if (!stage) scope.guard();
  if (stage) check(directory(stage.root) === stage.token, 'directory_changed');
  const root = stage && !run.revision ? stage.root : scope.active;
  const source = ref => stage && ref.label === run.history.at(-1) ? stage.root : root;
  check(directory(root) === run.token, 'directory_changed');
  check(run.base.label === 'base-0', 'invalid_evidence');
  const base = get(root, run.base, run.files);
  const indexBase = run.privateGit ? base : undefined;
  const trees = {}, observed = new Set();
  for (const side of sides) {
    check(run[side].label.startsWith(side + '-'), 'invalid_evidence');
    trees[side] = get(source(run[side]), run[side], run.files, indexBase);
    if (!run[side].label.endsWith('-0')) observed.add(side);
  }
  const current = compareTrees({ ...run, files: run.files.map(name => ({ path: name })),
    trees: { left: run.left, right: run.right }, authors: { left: 'manual-left', right: 'manual-right' } }, base, trees, observed);
  const { comparison, joined } = current;
  let candidate = null;
  if (run.candidate) {
    const plan = trial(current, run.candidate.order ?? sides);
    const candidateId = hash([run.id, plan, run.candidate.ref]);
    const material = get(source(run.candidate.ref), run.candidate.ref, run.files, indexBase && trees[plan.order[0]]);
    check(candidateId === run.candidate.id && hash(manifest(material)) === hash(manifest(joined)), 'candidate_changed');
    candidate = { candidateId, files: show(material), verification: 'material_only', order: plan.order, steps: plan.steps };
    if (run.review) candidate.decision = decisionOf(stage?.root ?? root, run);
  }
  const view = { ...comparison, revision: run.revision, baseline: show(base), left: show(trees.left),
    right: show(trees.right), candidate, privateGit: !!run.privateGit, coverage: run.coverage };
  return { view, trees, current, indexBase };
}

function fresh(scope, run) {
  const source = inspectSource(scope, run.files);
  check(source.baselineId === run.baselineId, 'baseline_changed');
  check(hash(source.baseline) === run.base.digest, 'invalid_evidence');
}

// Only the preceding edit on this side is accessible. Recover it into a
// draft without rewinding the run, its decisions or the other side.
function previousEdit(scope, run, side, { trees, indexBase }) {
  check(sides.includes(side));
  const position = run.history.lastIndexOf(run[side].label);
  check(position >= 0, 'missing_implementation');
  const prior = record(path.join(scope.active, 'state-' + position + '.json'));
  check(prior.id === run.id && prior.revision === position && prior[side].label.startsWith(side + '-'), 'invalid_evidence');
  const files = get(scope.active, prior[side], run.files, indexBase);
  const changed = run.files.filter(name => !trees[side].get(name).equals(files.get(name)));
  check(changed.length === 1, 'invalid_evidence');
  const index = run.files.indexOf(changed[0]);
  return { id: run.id, revision: run.revision, edit: { side, index, text: textOnly(files.get(changed[0])) } };
}

function prepare(scope, req) {
  check(closed(req, ['baselineId', 'files', 'confirm']) && req.confirm === true && isId(req.baselineId));
  hasActive(scope);
  const { contents, baselineId, coverage } = inspectSource(scope, req.files);
  check(baselineId === req.baselineId, 'baseline_changed');
  check(!hasActive(scope), 'resource_reserved');
  const stage = stageRevision(scope);
  const run = { id: hash(randomUUID()), identity: scope.identity, token: stage.token, revision: 0, history: [],
    files: req.files, baselineId, coverage, privateGit: true };
  run.base = put(stage.root, 'base-0', contents);
  for (const side of sides) run[side] = put(stage.root, side + '-0', contents, contents);
  return publish(scope, run, stage);
}

function operate(scope, method, req) {
  if (method === 'inspect') {
    check(closed(req, ['files']));
    const source = inspectSource(scope, req.files);
    return { baselineId: source.baselineId, baseline: source.baseline, coverage: source.coverage, files: show(source.contents) };
  }
  if (method === 'prepare') return prepare(scope, req);
  if (method === 'recover') check(closed(req, []));
  if (!hasActive(scope)) {
    check(method === 'recover', 'run_missing');
    return { state: 'empty' };
  }
  const run = loadRun(scope);
  if (method !== 'recover') check(req.id === run.id && req.revision === run.revision, 'stale_run');
  const identity = ['id', 'revision'];
  const evaluation = evaluate(scope, run);
  const { view } = evaluation;
  if (['save', 'preview', 'archive'].includes(method)) rememberRun(scope, run);
  if (method === 'archive') {
    check(closed(req, [...identity, 'confirm']) && req.confirm === true);
    const target = scope.active + '-archived-' + run.id;
    check(!exists(target), 'resource_reserved');
    scope.guard();
    verifyPrivateTree(scope, scope.active);
    check(same(readRun(scope, witnessFor(scope)), run), 'recovery_required');
    fs.renameSync(scope.active, target);
    check(directory(target) === run.token && !exists(scope.active), 'recovery_required');
    rememberRun(scope, run, true);
    return { state: 'archived', id: run.id, filesRetained: true };
  }
  if (method === 'recover') {
    let result = view;
    try { fresh(scope, run); }
    catch (error) {
      // Permit explicit archival of a stale copy without disclosing its text.
      scope.guard();
      if (!(error instanceof IntegrationError) ||
        ['permission_denied', 'git_busy', 'material_changed', 'invalid_evidence'].includes(error.message)) throw error;
      result = { id: run.id, revision: run.revision, state: 'stale', reason: error.message };
    }
    return confirmRead(scope, run, result);
  }
  fresh(scope, run);
  if (method === 'compare') {
    if (closed(req, [...identity, 'previous'])) return confirmRead(scope, run, previousEdit(scope, run, req.previous, evaluation));
    check(closed(req, identity));
    return confirmRead(scope, run, view);
  }
  if (method === 'retest') {
    check(closed(req, [...identity, 'candidateId']));
    check(isId(req.candidateId) && view.candidate?.candidateId === req.candidateId, 'candidate_changed');
    return confirmRead(scope, run, { ...view, retested: true });
  }
  return change(scope, run, method, req, evaluation);
}

function change(scope, run, method, req, { view, trees, current, indexBase }) {
  const identity = ['id', 'revision'];
  check(req.confirm === true && run.revision < 100, 'confirmation_or_revision_required');
  const previous = run;
  run = { ...run, revision: run.revision + 1, history: [...run.history] };
  let stage;
  if (method === 'save' && Object.hasOwn(req, 'decision')) {
    check(closed(req, [...identity, 'candidateId', 'decision', 'confirm']) && decisions.includes(req.decision));
    check(view.candidate && !run.review && req.candidateId === view.candidate.candidateId, 'candidate_changed');
    // evaluate() independently recomposed the candidate and verified both
    // indexes. This records only a person's judgment on those exact bytes.
    const decision = { id: run.id, revision: run.revision, candidateId: req.candidateId, decision: req.decision };
    const label = 'review-' + run.revision + '.json';
    stage = stageRevision(scope);
    store(path.join(stage.root, label), decision);
    run.history.push(label);
    run.review = hash(decision);
  } else if (method === 'save') {
    check(closed(req, [...identity, 'side', 'index', 'text', 'confirm']) && sides.includes(req.side) &&
      Number.isInteger(req.index) && req.index >= 0 && req.index < run.files.length &&
      typeof req.text === 'string' && req.text.length <= limit);
    const name = run.files[req.index], files = trees[req.side], priorBytes = files.get(name);
    const normalized = req.text.replace(/\r\n/g, '\n');
    // A temporary single-line edit has no EOL witness. Fall back to the
    // baseline so a recovered CRLF draft can round-trip through textarea.
    const prior = textOnly(priorBytes);
    const style = prior.includes('\n') ? prior : view.baseline[req.index].text;
    const text = style.includes('\r\n') ? normalized.replace(/\n/g, '\r\n') : normalized;
    const bytes = Buffer.from(text);
    check(textOnly(bytes) === text, 'unsupported_text');
    check(!priorBytes.equals(bytes), 'unchanged');
    files.set(name, bytes);
    stage = stageRevision(scope);
    run[req.side] = put(stage.root, req.side + '-' + run.revision, files, indexBase);
    run.history.push(run[req.side].label);
    run.candidate = null;
    run.review = null;
  } else {
    const fields = [...identity, 'comparisonId', 'confirm'];
    check(method === 'preview' && (closed(req, fields) || closed(req, [...fields, 'order'])));
    check(req.comparisonId === view.comparisonId && !run.candidate, 'comparison_changed');
    const plan = trial(current, Object.hasOwn(req, 'order') ? req.order : sides);
    // Two valid edits may exceed the limit or form sensitive material together.
    for (const bytes of current.joined.values()) textOnly(bytes);
    stage = stageRevision(scope);
    const ref = put(stage.root, 'candidate-' + run.revision, current.joined, indexBase && trees[plan.order[0]]);
    run.history.push(ref.label);
    run.candidate = { id: hash([run.id, plan, ref]), ref, order: plan.order };
  }
  return publish(scope, run, stage, previous);
}

// All manual operations are bounded, synchronous filesystem steps. mkdir
// excludes other app instances. A crash retains the lock for explicit review.
export function manualService(options, disabled) {
  let scopeFor, unavailable;
  try { scopeFor = bindManual(options); }
  catch (error) { unavailable = fail(error); }
  const capabilities = () => {
    try {
      if (!scopeFor) return { ...disabled, manual: false, manualReason: unavailable.code };
      scopeFor('capabilities');
      return { ...disabled, manual: true, privateGit: true, maxFiles: 8, maxBytes: limit, fixture: false };
    } catch (error) { return { ...disabled, manual: false, manualReason: fail(error).code }; }
  };
  const api = { capabilities, implement: async () => ({ ok: false, code: disabled.reason, ...disabled }) };
  for (const method of methods) {
    api[method] = async (req = {}) => {
      if (!scopeFor) return unavailable;
      try {
        const scope = scopeFor(method);
        req = structuredClone(req);
        const lock = scope.active + '.busy';
        check(!exists(lock), 'resource_busy');
        if (['inspect', 'recover', 'compare', 'retest'].includes(method)) {
          const result = operate(scope, method, req);
          if (!result.id) {
            scope.guard();
            check(!exists(lock), 'resource_busy');
            if (method === 'recover') check(!hasActive(scope), 'stale_run');
          }
          return { ok: true, ...evidence, ...result };
        }
        try { folder(lock); }
        catch (error) { check(error.code !== 'EEXIST', 'resource_busy'); throw error; }
        const token = directory(lock);
        const verifyLock = () => check(directory(lock) === token, 'recovery_required');
        const leased = { ...scope, guard() { scope.guard(); verifyLock(); } };
        try { return { ok: true, ...evidence, ...operate(leased, method, req) }; }
        finally {
          verifyLock();
          try { fs.rmdirSync(lock); }
          catch { throw new IntegrationError('recovery_required'); }
        }
      } catch (error) { return fail(error); }
    };
  }
  return Object.freeze(api);
}
