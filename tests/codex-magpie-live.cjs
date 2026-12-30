'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { createCodexInteractive, createCodexProfile } = require('../server/agents/codex-interactive.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');

test('native Codex App Server, isolated Magpie provider, verified history after process restart and Stop',
  { skip: !process.argv.includes('--live') }, async t => {
    const model = process.env.PI_GUI_CODEX_LIVE;
    assert.ok(MAGPIE_MODELS.includes(model));
    const root = fs.realpathSync.native(testTemp('pi-magpie-native-'));
    const cwd = path.join(root, 'empty'), home = path.join(root, 'home');
    createStorePermissions().check(root, true, true);
    fs.mkdirSync(cwd); fs.mkdirSync(home);
    const turns = [];
    let identity, threadId, interruption;
    const prompts = ['The two test labels are PEAR and MANGO. Reply with only the first label.',
      'Reply only with the second label in the previous message.',
      'List 100 fictional fruits, one per line.',
      'Which label came first? Reply with only that label.'];
    for (let i = 0; i < prompts.length; i++) {
      const instanceId = randomUUID();
      const profile = createCodexProfile({ root, cwd, home, magpie: true, accountId: 'magpie-local',
        identity, resumeThreadId: threadId, authorize: p => p.instanceId === instanceId && p.identity === profile.identity });
      identity = profile.identity;
      const driver = createCodexInteractive({ instanceId, cwd, profile, onEvent(e) {
        if (i === 2 && e.type === 'accepted') {
          interruption = driver.interrupt();
          interruption.catch(() => {});
        }
      } });
      try {
        const catalog = await driver.probe();
        assert.ok(catalog.available && catalog.evidence.production && catalog.models.some(m => m.id === model), catalog.reason);
        t.diagnostic('probe passed');
        async function history() {
          const actual = await driver.history({ threadId });
          assert.ok(actual.threadId === threadId && actual.turns.length === turns.length);
          for (const [index, turn] of actual.turns.entries()) {
            const saved = turns[index];
            assert.ok(turn.turnId === saved.turnId && turn.status === saved.status &&
              turn.messages[0]?.text === prompts[index] &&
              turn.messages.slice(1).map(item => item.text).join('\n') === saved.text);
          }
        }
        if (threadId) await history();
        const binding = await driver.start({ model, threadId });
        assert.ok(binding.model === model && (!threadId || threadId === binding.threadId));
        threadId = binding.threadId;
        t.diagnostic('thread bound, prior turns=' + turns.length);
        if (turns.length) await history();
        const answer = await driver.turn({ text: prompts[i] });
        if (i === 2) {
          assert.ok((await interruption)?.status === 'interrupted' && answer.status === 'interrupted');
          turns.push(answer);
          t.diagnostic('native interrupt confirmed');
        } else {
          assert.ok(answer.status === 'completed' && answer.text.trim() === ['PEAR', 'MANGO', null, 'PEAR'][i], 'unexpected answer');
          turns.push(answer);
          await history();
          t.diagnostic('answer and history matched');
        }
      } finally {
        const receipt = await driver.close();
        assert.ok(receipt.exited && receipt.cleanup === 'confirmed' && receipt.proof?.activeProcesses === 0);
        assert.deepEqual(fs.readdirSync(cwd), []);
        t.diagnostic('Windows Job cleanup confirmed');
      }
    }
  });
