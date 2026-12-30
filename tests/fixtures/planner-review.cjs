'use strict';
const path = require('node:path');
const { testTemp } = require('./test-temp.cjs');
const { hit } = require('./planner-http.cjs');

async function fixture({ wired = true, restart } = {}) {
  const { createScheduler } = await import('../../server/planner/scheduler.js');
  const { createVerifier } = await import('../../server/planner/verifier.js');
  const { createPlanner } = await import('../../server/planner/index.js');
  const { createPlanStore } = await import('../../server/planner/store.js');
  const { normalizePlan } = await import('../../server/planner/model.js');
  const root = restart?.root || testTemp('pi-planner-review-');
  const dataDir = path.join(root, 'data');
  const runtime = { getCurrentCwd: () => state.cwd, getWorkspaceGeneration: () => 1 };
  const store = createPlanStore({ dataDir });
  const calls = restart?.calls || [], events = [];
  const state = { cwd: restart?.state.cwd || root, tree: 'a'.repeat(40), agent: 'pi', shell: async () => ({ ok: true, exitCode: 0, stdout: 'pass' }) };
  const detect = () => ({ available: true, capabilities: {} });
  const registry = { ids: () => ['pi', 'fake'], detect, list: () => [], resolveAuto: () => state.agent,
    get: id => ({ detect, async start({ prompt, task }) {
      calls.push({ id, prompt, task: task.id });
      await state.wait;
      return { success: true, exitCode: 0, summary: 'done' };
    } }) };
  const publish = event => events.push(event);
  let verifier;
  const scheduler = createScheduler({ store, runtime, registry, publish,
    ...(wired ? { hasActiveVerification: () => verifier.hasRunning() } : {}),
    gitEvidence: { worktreeTree: async () => ({ ok: true, tree: state.tree }),
      treeDiff: async () => ({ ok: true, text: '' }), treeNumstat: async () => ({ ok: true, stats: new Map() }) } });
  verifier = createVerifier({ store, scheduler, runtime, publish, runShell(args) {
    calls.push({ shell: args.command, cwd: args.cwd });
    return state.shell(args);
  } });
  const planner = createPlanner({ store, runtime, registry, scheduler, verifier });
  const route = '/api/plans/demo', base = route + '/tasks/a/attempts/1';
  const req = (method, url, body) => hit(planner, method, url, body);
  const post = (path, headers) => hit(planner, 'POST', path, undefined, headers);
  const start = version => post(route + '/start', { 'x-pi-gui-plan-version': version });
  const verify = headers => post(base + '/verify', headers);
  const view = async () => (await req('GET', route)).body.plan;
  const load = (id = 'demo') => store.load(id).plan;
  function make(id = 'demo') {
    const { plan, errors } = normalizePlan({ id, title: '修正通知', tasks: [
      { id: 'a', title: '检查通知', description: '保留原文', verification: { command: 'fixture --check' }, reviewGate: true },
      { id: 'b', title: '回归检查', dependsOn: ['a'] }, { id: 'c', title: '整理记录', dependsOn: ['b'] },
    ] }, { projectRoot: root });
    if (!plan) throw Error(errors.join(','));
    store.save(plan);
    return plan;
  }
  if (restart) store.recoverAll();
  else make();
  async function run() {
    const result = await scheduler.start(load());
    if (!result.ok) throw Error(result.error);
    await scheduler.waitIdle(2000);
    if (scheduler.activePlanId()) throw Error('scheduler not idle');
  }
  async function review(status = 'needs_changes', expectedRevision = 0, note = '补充空值检查') {
    const a = (await view()).tasks[0].attempts[0];
    return req('PUT', base + '/review', { status, note, expectedRevision, expectedVersion: a.resultVersion });
  }
  function prepare(p, description = '修复空值并增加测试') {
    const a = p.tasks[0].attempts[0];
    return { expectedStructure: p.structureVersion, expectedExecution: p.executionVersion,
      prepareRevision: { taskId: 'a', attempt: 1, description, expectedVersion: a.resultVersion, expectedRevision: a.review.revision } };
  }
  async function idle() {
    for (let i = 0; i < 100 && verifier.hasRunning(); i++) await new Promise(resolve => setImmediate(resolve));
    if (verifier.hasRunning()) throw Error('verification not idle');
  }
  return { make, run, idle, req, start, verify, view, review, prepare, load, root, store, scheduler, verifier, state, calls, events, route, base,
    target: { planId: 'demo', taskId: 'a', attempt: 1 } };
}

module.exports = { fixture };
