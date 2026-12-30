'use strict';
// Standalone only. --fixture has no Pi launcher. --live-workbuddy additionally
// requires PI_GUI_REVIEW_LIVE to equal MODEL. One batch, no paid retries.
// P5 receives manual transcriptions from this synthetic test harness. The
// parent receipt is simulated. No team execution grant or cost comparison.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');

const MODEL = 'magpie/workbuddy/deepseek-v4.1-flash';
const hash = text => createHash('sha256').update(text).digest('hex');
const quote = 'Sample B: ORCHID';
const excerpt = ['Sample A: COBALT', quote, 'Sample C: AMBER'].join('\n');
const excluded = 'UNSELECTED-' + randomUUID();
const roles = [
  ['Label reader', 'Locate the color label for sample B.'],
  ['Row checker', 'Check which row belongs to sample B, ignoring adjacent rows.'],
  ['Citation checker', 'Find the exact source line that establishes the color of sample B.'],
].map(([name, duty]) => ({ name, duty, output: 'Copy only the complete Sample B line verbatim.',
  profile: '', model: '', thinking: 'default', toolLimit: 0 }));
const members = roles.map(role => ({ target: 'pi', model: MODEL,
  prompt: role.name + '. ' + role.duty + ' ' + role.output + ' No explanation.' }));

// Diagnostics contain only local stage names and bounded counters. Never print
// an exception, assertion diff, HTTP body, launch options or provider output.
class Failure extends Error {}
function check(ok, layer) { if (!ok) throw new Failure(layer); }
function unique(values, layer) {
  check(values.length === roles.length && values.every(v => typeof v === 'string' && v.length)
    && new Set(values).size === roles.length, layer);
}
function snapshot(cwd) {
  return fs.readdirSync(cwd).sort().map(name => {
    const file = path.join(cwd, name);
    const stat = fs.lstatSync(file, { bigint: true });
    check(stat.isFile(), 'source/type');
    return [name, stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.ctimeNs, hash(fs.readFileSync(file))];
  });
}

// Consume the same one-use review capability with a synthetic provider file.
// No installed Pi, account or model is used by the fixture driver.
function fixtureDriver(opts, trace) {
  const { claimProfile } = require('../server/agents/pi-interactive-profile.js');
  const { execFile } = require('node:child_process');
  const owner = claimProfile(opts.profile, opts.cwd, opts.instanceId);
  const threadId = randomUUID();
  return {
    probe() {
      owner.guard('launch');
      return { available: true, models: [{ id: MODEL }] };
    },
    start({ model }) {
      owner.guard('start', { model });
      return { model, threadId };
    },
    async turn({ text }) {
      const turnId = randomUUID();
      owner.guard('turn', { threadId, model: MODEL, inputDigest: hash(text), turnId });
      const script = "const s = require('node:fs').readFileSync(0,'utf8');" +
        "const line = s.split('\\n').find(v => v.startsWith('Sample B: '));" +
        "if (!line) process.exit(1); process.stdout.write(JSON.stringify([require('node:crypto').randomUUID(),line]));";
      const result = await new Promise((resolve, reject) => {
        let writeError;
        const child = execFile(process.execPath, ['-e', script], { cwd: opts.cwd, env: owner.env,
          windowsHide: true, timeout: 15000, maxBuffer: 1024 }, (error, stdout) => {
          if (error || writeError) reject(error || writeError);
          else resolve(stdout);
        });
        child.stdin.on('error', error => { writeError = error; });
        child.stdin.end(text);
      });
      const [identity, line] = JSON.parse(result);
      trace.processId = identity;
      trace.exited = true;
      opts.onEvent({ type: 'accepted', source: 'pi', instanceId: opts.instanceId, threadId, turnId });
      return { status: 'completed', turnId, text: ['**' + line + '**', line.toLowerCase(), line + '.'][trace.index] };
    },
    async close() {
      await owner.release();
      return { instanceId: opts.instanceId, cleanup: 'confirmed', exited: true };
    },
  };
}

function liveDriver(opts, trace) {
  const { createPiInteractive } = require('../server/agents/pi-interactive.js');
  const { createRpcBridge } = require('../server/rpc-bridge.js');
  const { createPiSupervisor } = require('../server/pi-supervisor.js');
  const { launchOwnedProcess } = require('../server/process-runner.js');
  return createPiInteractive(opts, { createRpcBridge, createPiSupervisor,
    launchOwnedProcess(spec, options) {
      check(!trace.processId && spec.cwd === opts.cwd, 'Pi/guardian');
      trace.processId = options.identity;
      const guardian = launchOwnedProcess(spec, options);
      guardian.once('started', () => { trace.started = true; });
      guardian.once('close', (code, receipt) => {
        trace.exited = trace.started && code === 0 && receipt?.instanceId === trace.processId
          && receipt.cleanup === 'confirmed';
      });
      return guardian;
    } });
}

function compose(state, { registry, roots, dataDir, projectDirectory }) {
  const { createPlatformHost } = require('../server/agent-platform/host.js');
  const { createRuntimeRegistry } = require('../server/runtime-registry.js');
  const { createStorePermissions } = require('../server/subagents/store-permissions.js');
  const { reviewModel, pinReviewSource, createPiReviewProfile } = require('../server/agents/pi-review-profile.js');
  const { installation } = require('../server/agents/pi-interactive-profile.js');
  check(reviewModel.model === MODEL, 'host/model');
  const modelsFile = path.join(state.live ? path.join(os.homedir(), '.pi', 'agent') : dataDir, 'models.json');
  if (!state.live) fs.writeFileSync(modelsFile, JSON.stringify({ providers: { magpie: {
    baseUrl: 'http://127.0.0.1:3425/v1', api: 'openai-completions', apiKey: 'fixture-only',
    models: [{ id: reviewModel.modelId }] } } }), { flag: 'wx' });
  const pi = { ...reviewModel, pinReviewSource, installation: state.live ? installation : () => ({ identity: 'fixture' }),
    createPiReviewProfile(options) {
      state.roots.push(options.root);
      check(path.dirname(options.root) === fs.realpathSync.native(os.tmpdir())
        && options.materialDigest === state.preview.digest && state.roots.length <= roles.length, 'host/profile');
      return createPiReviewProfile(options);
    } };
  const qualification = createPlatformHost({ dataDir, protectedRoots: () => roots, projectDirectory,
    reviewProject: roots[0], reviewModel: MODEL, modelsFile }, { pi, createStorePermissions });
  state.registry = createRuntimeRegistry({ dataDir });
  registry.reserveExternal = state.registry.reserveExternal;
  registry.command = async (owner, cmd, options) => {
    state.deliveries++;
    check(state.sealed && same(owner, state.parent) && options.confirmPrompt && options.requestConnected()
      && cmd.type === 'prompt' && cmd.id === state.row.receipt.deliveryId, 'P2/parent');
    const body = JSON.parse(cmd.message);
    check(body.batchId === state.row.id && body.materialDigest === state.preview.digest
      && same(body.members, state.row.members.map(({ id, target, model, status, resultDigest, text }) =>
        ({ id, target, model, status, resultDigest, text }))), 'P2/parent-body');
    return { ok: true, disposition: 'started' };
  };
  return { qualification, drivers: {
    codex() { throw new Failure('P2/unexpected-driver'); },
    pi(opts) {
      const trace = { index: state.traces.length, instanceId: opts.instanceId, cwd: opts.cwd,
        profile: opts.profile.identity, phase: 'create', turns: 0 };
      state.traces.push(trace);
      check(trace.index < roles.length && state.roots.includes(path.dirname(opts.cwd)), 'Pi/profile');
      const driver = (state.live ? liveDriver : fixtureDriver)(opts, trace);
      return { ...driver,
        async probe() {
          trace.phase = 'probe';
          const result = await driver.probe();
          check(result.available && same(result.models.map(m => m.id), [MODEL]) &&
            (!state.live || result.evidence.production && result.evidence.handshake === 'yes'), 'Pi/probe');
          return result;
        },
        async start(input) {
          trace.phase = 'start';
          check(input.model === MODEL && input.threadId == null, 'Pi/model');
          const binding = await driver.start(input);
          trace.threadId = binding.threadId;
          return binding;
        },
        async turn(input) {
          trace.phase = 'input';
          const role = members.findIndex(m => input.text === m.prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + state.preview.text);
          check(++trace.turns === 1 && role >= 0 && !state.sent.has(role) && !input.text.includes(excluded)
            && Buffer.byteLength(input.text) <= 64000, 'Pi/input');
          state.sent.add(role);
          trace.role = role;
          trace.phase = 'turn';
          const result = await driver.turn(input);
          trace.turnId = result.turnId;
          trace.digest = hash(result.text);
          trace.phase = 'result';
          return result;
        },
        async close() {
          const receipt = await driver.close();
          trace.closed = receipt.instanceId === opts.instanceId && receipt.exited && receipt.cleanup === 'confirmed';
          return receipt;
        },
      };
    },
  } };
}

async function delegate(state, api) {
  state.layer = 'P2/qualification';
  const { profiles } = await api('delegations', 'profiles');
  check(profiles.some(p => p.id === 'pi' && p.available && same(p.models.map(m => m.id), [MODEL])), state.layer);
  state.layer = 'P2/preview';
  const selection = { files: ['notice.txt'] };
  const preview = state.preview = await api('material', 'preview', { selection });
  const meta = { kind: 'file', path: 'notice.txt', version: 'working', bytes: Buffer.byteLength(excerpt), digest: hash(excerpt) };
  check(same(preview.included, [meta]) && !preview.excluded.length && preview.truncated === false &&
    preview.text === JSON.stringify(meta) + '\n' + excerpt + '\n', state.layer);
  state.layer = 'P2/batch';
  const commandId = randomUUID();
  const { item } = await api('delegations', 'act', { type: 'delegate', commandId, members, autoReturn: false,
    material: { selection, digest: preview.digest } });
  check(item.commandId === commandId && item.materialDigest === preview.digest && item.members.length === roles.length
    && item.members.every(m => !Object.hasOwn(m, 'text')), 'P2/references');
  check(state.registry.liveCount() === 0 && state.roots.every(root => !fs.existsSync(root))
    && state.traces.every(t => t.closed), 'Pi/cleanup');
  if (item.status !== 'completed') {
    const failed = state.traces.find(t => t.phase !== 'result');
    throw new Failure(failed ? 'Pi/' + failed.phase : state.traces.length < roles.length ? 'P2/admission' : 'P2/completion');
  }
  check(state.traces.every(t => t.exited && t.turns === 1) && state.sent.size === roles.length, 'Pi/process');
  unique(state.roots, 'Pi/roots');
  for (const key of ['instanceId', 'profile', 'cwd', 'processId', 'threadId', 'turnId'])
    unique(state.traces.map(t => t[key]), 'Pi/' + key);
  state.layer = 'P2/readback';
  const { items } = await api('delegations', 'read');
  const row = state.row = items[0];
  check(items.length === 1 && row.id === item.id && row.status === 'completed' && row.receipt.state === 'pending'
    && !state.deliveries && row.materialDigest === preview.digest, state.layer);
  for (const key of ['id', 'commandId', 'threadId', 'turnId']) unique(row.members.map(m => m[key]), 'P2/' + key);
  return row.members.map((member, index) => {
    const trace = state.traces.find(t => t.role === index);
    check(member.id === item.members[index].id && member.model === MODEL && member.target === 'pi'
      && member.status === 'completed' && member.promptDigest === hash(members[index].prompt)
      && member.threadId === trace.threadId && member.turnId === trace.turnId && member.resultDigest === trace.digest
      && hash(member.text) === trace.digest, 'P2/member-binding');
    // Only the selected fact is transcribed. Reject ambiguous or contradictory
    // text instead of inventing a verdict or passing raw model output to P5.
    const normalized = member.text.normalize('NFKC').replace(/[*_~“”"'\x60]/g, '').trim();
    check(/^>?\s*sample\s+B\s*(?::|[-–—]|is)\s*orchid[.。]?$/i.test(normalized), 'fact/quote-' + (index + 1));
    return { index, verdict: 'supports', quote, evidenceRef: 'notice.txt#L2',
      claim: roles[index].name + ' confirmed ' + quote + ' (manual transcription of ' + member.id + ')' };
  });
}

async function manualReview(state, api) {
  state.layer = 'P5/manual-setup';
  const read = () => api('teams', 'read');
  let view = await read();
  const act = async (command, denied) => {
    const result = await api('teams', 'act', { ...command, revision: view.revision, scopeKey: view.scopeKey }, denied);
    if (!denied) view = result;
  };
  function manualOnly(v) {
    check(v.canManual && v.canRecord && v.capability === null && v.reason === 'no_delegate'
      && v.manualReport === null && v.runs.every(r => r.mode === 'manual' && !r.comparison
        && r.maxTokens === undefined && r.deadline === undefined), 'P5/manual-only');
  }
  manualOnly(view);
  await act({ type: 'savePreset', name: 'Synthetic manual review', roles });
  await act({ type: 'startManual', presetId: view.presets[0].id, issue: 'Which label belongs to sample B?', excerpt });
  const runId = view.runs[0].id;
  const record = { type: 'record', runId, summary: 'Synthetic manual transcription of three reviews.',
    dissent: 'One shared source.', revisit: 'Recheck if the sample changes.' };
  const answers = await delegate(state, api);
  for (const answer of answers) {
    const count = answer.index;
    state.layer = 'P5/blinding-' + count;
    const statuses = roles.map((_, i) => ({ status: i < count ? 'submitted' : 'pending' }));
    for (const v of [view, await read()]) {
      manualOnly(v);
      const run = v.runs[0], serialized = JSON.stringify(v);
      check(v.runs.length === 1 && run.id === runId && !run.sealed && !run.recordId && !v.records.length
        && run.usage === null && !run.pairs.length && same(run.members, statuses)
        && !/manualPending|"verdict"|"quote"|"claim"|"evidenceRef"/.test(serialized)
        && answers.every(a => !serialized.includes(a.claim) && !serialized.includes(a.evidenceRef)), state.layer);
    }
    state.layer = 'P5/early-publication-' + count;
    await act(record, 'conflict');
    check(same(await read(), view), state.layer);
    state.layer = 'P5/manual-submit-' + count;
    await act({ type: 'submitManual', runId, ...answer });
  }
  state.layer = 'P5/seal';
  const sealed = await read();
  manualOnly(sealed);
  const run = sealed.runs[0];
  check(same(view, sealed) && run.id === runId && run.sealed === true && run.excerpt === excerpt
    && run.material.digest === hash(JSON.stringify(excerpt)) && same(run.preset.roles, roles)
    && same(run.usage, { returned: 3, evidence: 1, gaps: 0, tokens: null, costUsd: null, models: null })
    && same(run.members, answers.map(({ index, ...answer }) => ({
      status: 'returned', source: { kind: 'manual' }, ...answer, quoteLine: 2,
    }))), state.layer);
  state.sealed = true;
  state.layer = 'P5/manual-record';
  await act(record);
  manualOnly(view);
  check(view.records.length === 1 && view.records[0].mode === 'manual' && view.records[0].runId === runId
    && view.records[0].id === view.runs[0].recordId && same(view.records[0].material, run.material), state.layer);
  state.layer = 'P2/simulated-return';
  const { row } = state;
  const result = await api('delegations', 'act', { type: 'deliver', id: row.id, revision: row.revision,
    commandId: randomUUID(), mode: 'manual' });
  check(result.item.receipt.state === 'accepted' && state.deliveries === 1, state.layer);
}

async function main(live) {
  const state = { live, layer: 'host/setup', roots: [], traces: [], sent: new Set(), deliveries: 0 };
  const failures = [];
  let f, cwd, before;
  try {
    const { fixture } = require('./fixtures/agent-platform.cjs');
    f = await fixture({ compose: config => compose(state, config) });
    state.parent = f.a.owner;
    cwd = f.a.workspace.cwd;
    fs.writeFileSync(path.join(cwd, 'notice.txt'), excerpt);
    fs.writeFileSync(path.join(cwd, 'unselected.txt'), excluded, { flag: 'wx' });
    before = snapshot(cwd);
    await manualReview(state, async (area, method, params, denied) => {
      const response = await f.request(f.a, area, method, params);
      check(denied ? response.status === 409 && !response.ok && response.code === denied
        : response.status === 200 && response.ok === true, state.layer + '/HTTP');
      return response.result;
    });
  } catch (error) {
    failures.push(error instanceof Failure ? error.message : state.layer);
  } finally {
    try { await f?.close(); } catch { failures.push('HTTP/close'); }
    try {
      await state.registry?.dispose();
      if (state.registry?.liveCount() || state.roots.some(root => fs.existsSync(root))) failures.push('Pi/residual');
    } catch { failures.push('Pi/dispose'); }
    try {
      if (before && !same(snapshot(cwd), before)) failures.push('source/changed');
    } catch { failures.push('source/recheck'); }
  }
  if (failures.length) {
    console.error('FAIL ' + failures.join(', ') + ' | drivers=' + state.traces.length + ' turnsAttempted=' + state.sent.size);
    process.exitCode = 1;
    return;
  }
  console.log('PASS ' + (live ? 'live Pi' : 'offline Node fixtures') +
    ' | P2 batch=1 isolated=3 turns=3 verified=3 simulatedParent=1 cleanup=3 sourceUnchanged=true' +
    ' | P5 manual=3 blinded=true earlyPublicationBlocked=3 sealed=true sharedEvidence=1 teamGrant=false comparison=none');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--fixture') {
    main(false).catch(failed);
  } else if (args.length === 1 && args[0] === '--live-workbuddy' && process.env.PI_GUI_REVIEW_LIVE === MODEL) {
    main(true).catch(failed);
  } else if (!args.length) {
    console.log('SKIP explicit --fixture or double live opt-in required');
  } else {
    console.error('REFUSED use --fixture or --live-workbuddy with matching PI_GUI_REVIEW_LIVE');
    process.exitCode = 2;
  }
}

function failed() {
  console.error('FAIL harness');
  process.exitCode = 1;
}
