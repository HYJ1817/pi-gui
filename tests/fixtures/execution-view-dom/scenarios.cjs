'use strict';
const COUNTS = [0, 1, 2, 39, 40, 41, 79, 80, 81, 200, 201, 241];
const ACTIVESTATUS = new Set(['queued', 'running', 'waiting', 'stopping']);
function work(count, split, variant = 0, includeBoundary = false) {
  const all = [{ ref: 'p0', kind: 'progress', sequence: 2, part: 0 }];
  for (let i = 0; i < count; i++) all.push({ activity: i, sequence: 4 + i * 4, part: 0 });
  for (let i = 0; i < split; i++) {
    const sequence = variant === 1 ? 1 : variant === 2 ? count * 4 + 10 : 3 + Math.floor((count + 1) * (i + 1) / (split + 1)) * 4;
    all.push({ ref: 's' + i, kind: 'steer', sequence, part: 1 });
    all.push({ ref: 'p' + (i + 1), kind: 'progress', sequence: sequence + 1, part: 2 });
  }
  if (includeBoundary) all.push({ ref: 'b0', kind: 'boundary', sequence: Math.max(3, count * 2), part: 3 });
  return all.sort((a, b) => a.sequence - b.sequence || a.part - b.part);
}
function step(status, count, split, options = {}) {
  return { status, count, work: work(count, split, options.variant, options.boundary), input: 'i0',
    plan: options.plan ? 'plan0' : null, answer: ACTIVESTATUS.has(status) ? [] : ['a0'],
    outcomes: ACTIVESTATUS.has(status) ? [] : ['o0'], ...options };
}
function lifecycle(count, split, choice, variant, boundary, detailMode = 'empty') {
  const o = { variant, boundary, detailMode, plan: true };
  return { id: `matrix-n${count}-s${split}-c${choice}-v${variant}-b${+boundary}-d${detailMode}`,
    domain: detailMode === 'empty' ? 'host-shaped' : 'details-extension', choice,
    steps: [step('queued', 0, 0, o), step('running', count, 0, o), step('running', count, split, o),
      step('waiting', count + 1, split, o), step('running', count, split, o), step('completed', count, split, o),
      { action: 'toggle-groups' }, { action: 'page-earlier' }, { action: 'page-later' },
      { action: 'toggle-rows' }, { action: 'toggle-groups' }, step('completed', count, split, o)] };
}
function rng(seed) { return () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }; }
function randomCase(seed, details = false) {
  const random = rng(seed);
  const pick = values => values[Math.floor(random() * values.length)];
  const count = pick(COUNTS);
  const steps = [step('queued', 0, 0)];
  const roles = ['progress', 'steer', 'boundary', 'thinking', 'answer', 'outcome', 'input', 'plan', 'absent'];
  for (let j = 0; j < 12; j++) {
    const status = j === 11 ? 'completed' : pick(['running', 'running', 'waiting', 'completed', 'failed', 'interrupted', 'cancelled']);
    const n = Math.max(0, count + pick([-1, 0, 0, 1]));
    const w = [];
    const s = { status, count: n, work: w, input: 'i0', plan: 'plan0', thinking: [], answer: [], outcomes: [],
      detailMode: details ? pick(['empty', 'separate', 'shared-work', 'shared-input', 'shared-outcome', 'shared-detail']) : 'empty',
      orderMode: pick(['valid', 'valid', 'null', 'partial', 'duplicate', 'reverse']),
      hostShaped: false, awaitFrame: seed % 100 === 0 };
    for (let i = 0; i < n; i++) w.push({ activity: i, sequence: 4 + i * 4, part: 0 });
    for (let i = 0; i < 7; i++) {
      const ref = 'p' + i;
      const role = pick(roles);
      if (['progress', 'steer', 'boundary'].includes(role)) w.push({ ref, kind: role, sequence: Math.floor(random() * (n * 4 + 12)), part: i + 1,
        steerKey: seed % 7 === 0 ? pick(['main', 'same', 'key-' + i]) : undefined });
      else if (role === 'input' || role === 'plan') s[role] = ref;
      else if (role === 'outcome') s.outcomes.push(ref);
      else if (role !== 'absent') s[role].push(ref);
    }
    w.sort((a, b) => a.sequence - b.sequence || a.part - b.part);
    if (seed % 3 === 0) s.reuse = pick(['input-work', 'plan-work', 'outcome-work', 'all-slots', null]);
    steps.push(s);
    if (random() < 0.3) steps.push({ action: pick(['toggle-groups', 'toggle-rows', 'page-earlier', 'page-later', 'reveal']) });
  }
  return { id: 'random-' + seed + (details ? '-details' : ''), seed, domain: details ? 'details-and-alias-extension' : 'classification-and-alias-extension',
    choice: pick(['auto', true, false]), expandItems: details && seed % 2 === 0, steps };
}
function makeCases(suite) {
  const cases = [];
  if (suite === 'matrix' || suite === 'details') {
    const details = suite === 'matrix' ? ['empty'] : ['separate', 'shared-work', 'shared-input', 'shared-outcome', 'shared-detail'];
    for (const count of COUNTS) for (const split of [0, 1, 2, 3]) for (const choice of ['auto', true, false])
      for (const variant of [0, 1, 2]) for (const boundary of [false, true]) for (const detailMode of details) {
        const test = lifecycle(count, split, choice, variant, boundary, detailMode);
        if (suite === 'details') test.expandItems = true;
        cases.push(test);
      }
  } else if (suite === 'random' || suite === 'random-details') {
    for (let seed = 1; seed <= 2000; seed++) cases.push(randomCase(seed, suite === 'random-details'));
  } else if (suite === 'minimal') {
    const progress = [{ ref: 'p0', kind: 'progress', sequence: 2, part: 0 }];
    for (const mountView of [false, true]) for (const connectFixture of [false, true]) cases.push({
      id: 'one-update-view' + +mountView + '-native' + +connectFixture,
      domain: 'stable-native-message-empty-details', mountView, connectFixture,
      steps: [{ status: 'running', count: 0, work: progress }] });
    cases.push({ id: 'three-updates-stable-view', domain: 'stable-native-message-empty-details', steps: [
      { status: 'running', count: 0, work: [{ ref: 's0', kind: 'steer', sequence: 1, part: 0 }, ...progress] },
      { status: 'running', count: 0, work: [] },
      { status: 'completed', count: 0, work: progress },
    ] });
    cases.push({ id: 'two-updates-steer-then-main', domain: 'stable-native-message-empty-details', steps: [
      { status: 'running', count: 0, work: [{ ref: 's0', kind: 'steer', sequence: 1, part: 0 }, ...progress] },
      { status: 'completed', count: 0, work: progress },
    ] });
  } else if (suite === 'native') {
    for (const connectedParent of [false, true]) for (const connectedNode of [false, true])
      for (const sameDetachedTree of [false, true]) cases.push({ id: 'native-p' + +connectedParent + '-n' + +connectedNode + '-same' + +sameDetachedTree,
        domain: 'raw-native-api', nativeProbe: { connectedParent, connectedNode, sameDetachedTree } });
  } else if (suite === 'controls') {
    for (const target of ['list', 'group', 'turn', 'flow']) cases.push({ id: 'poisoned-progress-' + target,
      domain: 'invalid-internal-container-input', positiveControl: true,
      steps: [step('running', 1, 0), { ...step('completed', 0, 0), poison: target }] });
  } else if (suite === 'edges') {
    for (const detailMode of ['empty', 'separate', 'shared-work', 'shared-input', 'shared-outcome', 'shared-detail'])
      for (const reuse of [null, 'input-work', 'plan-work', 'outcome-work', 'all-slots'])
        for (const choice of ['auto', true, false]) {
          const test = lifecycle(41, 3, choice, 0, true, detailMode);
          test.id = 'edges-' + detailMode + '-' + reuse + '-' + choice;
          test.domain = 'cross-slot-alias-extension'; test.expandItems = true;
          for (const s of test.steps) if (!s.action) s.reuse = reuse;
          cases.push(test);
        }
  } else throw new Error('Unknown suite: ' + suite);
  return cases;
}
module.exports = { makeCases };
