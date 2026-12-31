'use strict';
// Explicit live qualification only. Use a synthetic project for every request.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { createCodexInteractive, createCodexProfile } = require('../server/agents/codex-interactive.js');
const { createMagpieHost } = require('../server/agent-platform/magpie-host.js');
const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
const { reviewModels } = require('../server/agents/pi-review-profile.js');
const draft = process.argv.includes('--draft');
const promote = process.argv.includes('--promote');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');

test('HTTP, project material, real Codex, host restart, replay and disabled history',
  { skip: !process.argv.includes('--live') }, async t => {
    const model = process.env.PI_GUI_CODEX_LIVE;
    const codexConfig = process.env.PI_GUI_CODEX_CONFIG;
    assert.ok(MAGPIE_MODELS.includes(model) && path.isAbsolute(codexConfig));
    const world = fs.realpathSync.native(testTemp('pi-http-native-'));
    assert.ok(!promote || draft, '--promote requires --draft');
    let first, last, launches = 0, promoteOnAcceptance;
    for (const phase of ['first', 'restart', 'disabled']) {
      let registry;
      const f = await fixture({ world, compose({ dataDir, roots, projectDirectory, registry: parent }) {
        registry = createRuntimeRegistry({ dataDir });
        const qualification = draft ? createChatAgentHost({
          dataDir, protectedRoots: () => roots, projectDirectory, codexConfig, disabled: phase === 'disabled',
        }, { pi: { reviewModels }, createStorePermissions, createCodexProfile }) : phase === 'disabled' ? null : createMagpieHost({
          dataDir, protectedRoots: () => roots, projectDirectory, reviewProject: roots[0],
          codexConfig, createStorePermissions, createCodexProfile,
        });
        if (qualification && phase !== 'disabled') {
          const evidence = qualification.chatProfile(projectDirectory(roots[0]));
          assert.ok(evidence.available, evidence.reason);
        }
        return { registry: { ...parent, reserveExternal: registry.reserveExternal }, qualification,
          drivers: { codex: options => {
            launches++;
            let accepted = 0, terminal = 0;
            const driver = createCodexInteractive({ ...options, onEvent(event) {
              options.onEvent?.(event);
              if (event.type === 'accepted') {
                accepted++;
                promoteOnAcceptance?.();
              }
              if (event.type === 'terminal') terminal++;
            } });
            return { ...driver, async turn(input) {
              if (phase === 'first') assert.ok(input.text.endsWith('\nExample 0\n'));
              try { return await driver.turn(input); }
              catch (error) {
                const code = ['native_error', 'protocol_mismatch', 'turn_timeout', 'scope_changed',
                  'qualification_required', 'profile_changed', 'incomplete_answer', 'tool_not_allowed']
                  .find(c => c === error?.code) ?? 'other';
                t.diagnostic(`failure=${code}, accepted=${accepted}, terminal=${terminal}`);
                throw error;
              }
            } };
          } } };
      } });
      const owner = f.a.owner;
      if (draft && (!promote || phase === 'first')) f.a.owner = null;
      const ask = async (method, params, entry = f.a, area = 'conversations') => {
        const response = await f.request(entry, area, method, params);
        assert.ok(response.ok, method + ': ' + response.code);
        return response.result;
      };
      try {
        const cwd = f.a.workspace.cwd;
        assert.deepEqual((await ask('read', {}, f.b)).items, []);
        if (phase === 'first') {
          const probe = await ask('probe');
          assert.ok(probe.available && probe.models.some(m => m.id === model), probe.reason);
          const selection = { files: ['notice.txt'] };
          const { digest } = await ask('preview', { selection }, f.a, 'material');
          first = { commandId: randomUUID(), confirm: true, revision: 0, model, material: { selection, digest },
            prompt: 'For the next turn only, remember the word LIME. Do not print it now.\n' +
              'Output the very last character of the final nonempty line below. The line starts with Example. ' +
              'Your complete response must be one ASCII digit. No explanation or formatting.' };
          if (promote) {
            // Switch immediately after native acceptance, before the model
            // completion and cleanup. Only the Pi transition is simulated.
            promoteOnAcceptance = () => { f.a.owner = owner; promoteOnAcceptance = null; };
            const response = await f.request(f.a, 'conversations', 'submit', first);
            assert.equal(response.code, 'stale_workspace');
            assert.equal(f.a.owner, owner);
            const { items } = await ask('read');
            assert.equal(items.length, 1);
            assert.equal(items[0].commandId, first.commandId);
            assert.equal(items[0].status, 'idle');
            assert.equal(items[0].revision, 1);
            assert.equal(items[0].cleanupPending, false);
            last = await ask('read', { id: items[0].id });
          } else last = await ask('submit', first);
          assert.equal(last.turns[0].status, 'completed');
          const answer = last.turns[0].text.trim();
          t.diagnostic(`exactDigit=${answer === '0'}, containsDigit=${answer.includes('0')}, ` +
            `singleDigit=${/^[0-9]$/.test(answer)}, usedMemoryWord=${answer.includes('LIME')}, length=${Math.min(answer.length, 256)}`);
          assert.ok(last.turns[0].text.trim() === '0', 'material answer did not match');
        } else {
          const count = launches;
          const history = await ask('read', { id: last.id });
          assert.deepEqual(history.turns, last.turns);
          if (phase === 'restart') {
            const replay = await ask('submit', first);
            assert.deepEqual(replay.turns, last.turns);
            assert.equal(launches, count);
            last = await ask('submit', { commandId: randomUUID(), id: last.id, confirm: true,
              revision: 1, model, prompt: 'Reply with only the four uppercase letters of the word I asked you to remember. No punctuation or formatting.' });
            assert.equal(last.turns.length, 2);
            assert.ok(last.turns[1].text.trim() === 'LIME', 'context answer did not match');
          } else assert.equal(launches, count);
        }
        assert.equal(registry.liveCount(), 0);
        assert.deepEqual(fs.readdirSync(cwd), ['notice.txt']);
        assert.equal(fs.readFileSync(path.join(cwd, 'notice.txt'), 'utf8'), 'Example 0');
        t.diagnostic(phase + ' passed, launches=' + launches);
      } finally { await f.close(); await registry.dispose(); }
    }
    assert.equal(launches, 3);
  });
