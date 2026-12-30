'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');

// No provider configuration, prompts from disk, user code or generated files
// are accepted. Use the existing project-scoped review host and fresh threads.
const cases = [
  ['A label is blue only for even n.\nn = 3', 'The label is blue.', false],
  ['Keep the last entry for each key.\nA red\nB red\nA blue', 'The final entry for A is blue.', true],
  ['Accept only if value < 5 or (value == 5 and confirmed).\nvalue = 5, confirmed = false',
    'The value is accepted.', false],
  ['Begin at 1.\nDouble the value, then subtract 1.\nRepeat that pair of operations four times.',
    'The final value equals 1.', true],
];

async function runPilot(t, { invoke, file, owner, launches, f, model }) {
  const act = cmd => invoke('act', cmd, 'teams');
  let view = await invoke('read', {}, 'teams');
  const threads = new Set();
  const role = (name, profile, duty) => ({ name, profile, duty, output: 'Quote supporting text exactly.',
    model: profile === 'pi' ? 'magpie/workbuddy/deepseek-v4.1-flash' : model, thinking: 'default', toolLimit: 0 });
  const reader = role('Reader', 'pi', 'Check the claim against the rules and values.');
  const second = role('Reviewer', 'codex', 'Look for a counterexample and decide based on the evidence.');
  const single = role('Reviewer', 'pi', 'Work through the full example and check the opposite answer before deciding.');
  const third = role('Checker', 'pi', 'Independently verify the claim, including exceptions.');
  const score = rows => {
    const votes = rows.map(m => m.evidenceRef && m.verdict === 'supports' ? 1 :
      m.evidenceRef && m.verdict === 'disputes' ? -1 : 0);
    return votes.includes(0) ? 0 : Math.sign(votes.reduce((a, b) => a + b, 0));
  };
  for (const [i, [source, issue, expected]] of cases.entries()) {
    fs.writeFileSync(file, source);
    const selection = { files: ['notice.txt'] };
    const { digest } = await invoke('preview', { selection }, 'material');
    const material = { selection, digest };
    async function review(name, roles) {
      view = await act({ type: 'savePreset', name: name + i, roles, revision: view.revision });
      const preset = view.presets.find(p => p.name === name + i);
      const commandId = randomUUID(), start = Date.now();
      view = await act({ type: 'startReview', revision: view.revision, scopeKey: view.scopeKey,
        presetId: preset.id, presetVersion: preset.version, commandId, confirm: true, issue,
        material, materialDigest: digest });
      const run = view.runs.find(r => r.commandId === commandId);
      assert.ok(run.sealed && run.material.digest === digest);
      assert.equal(run.members.length, roles.length);
      for (const m of run.members) {
        if (!m.source) continue;
        assert.ok(m.source.threadRef && !threads.has(m.source.threadRef));
        threads.add(m.source.threadRef);
      }
      assert.equal(owner.liveCount(), 0);
      return { rows: run.members, ms: Date.now() - start };
    }
    const deep = await review('single', [single]);
    const pair = await review('pair', [reader, second]);
    const blind = await review('blind', [third]);
    const triggered = score([pair.rows[0]]) * score([pair.rows[1]]) === -1;
    let challenge = 0, extraMs = 0;
    if (triggered) {
      // Only the anonymous position and one exact source quote are shared.
      // A challenge is not another vote. Keep disagreement without new evidence.
      const first = pair.rows[0];
      const duty = 'Check this anonymous position for counterevidence: ' + first.verdict + ' ' + first.quote;
      if (duty.length <= 220) {
        const response = await review('challenge', [{ ...third, duty }]);
        extraMs = response.ms;
        const answer = response.rows[0];
        if (answer.evidenceRef && !pair.rows.some(m => m.evidenceRef === answer.evidenceRef)) {
          challenge = score(response.rows);
        }
      }
    }
    const independent = score(pair.rows);
    const scores = [score(deep.rows), independent, score([...pair.rows, ...blind.rows]), triggered ? challenge : independent];
    const outcomes = scores.map(s => s === 0 ? 'unresolved' : (s > 0) === expected ? 'correct' : 'wrong');
    const rows = [...deep.rows, ...pair.rows, ...blind.rows];
    t.diagnostic(JSON.stringify({ i, triggered, outcomes, evidence: rows.filter(m => m.evidenceRef).length,
      ms: [deep.ms, pair.ms, pair.ms + blind.ms, pair.ms + extraMs], returned: rows.map(m => m.status) }));
    assert.equal(fs.readFileSync(file, 'utf8'), source);
    assert.deepEqual(f.actions, []);
    assert.ok(launches() <= (i + 1) * 5);
  }
  t.diagnostic(JSON.stringify({ launches: launches(), uniqueThreads: threads.size, charges: null, tokens: null }));
}
module.exports = { runPilot };
