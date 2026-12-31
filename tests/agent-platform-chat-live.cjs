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
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');

test('HTTP, project material, real Codex, host restart, replay and disabled history',
  { skip: !process.argv.includes('--live') }, async t => {
    const model = process.env.PI_GUI_CODEX_LIVE;
    const codexConfig = process.env.PI_GUI_CODEX_CONFIG;
    assert.ok(MAGPIE_MODELS.includes(model) && path.isAbsolute(codexConfig));
    const world = fs.realpathSync.native(testTemp('pi-http-native-'));
    let first, last, launches = 0;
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
          drivers: { codex: options => { launches++; return createCodexInteractive(options); } } };
      } });
      if (draft) f.a.owner = null;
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
            prompt: 'Remember the label LIME for a later question. In the attached notice.txt the word Example is followed by a number. Your entire reply now must be that single digit, without formatting or punctuation.' };
          last = await ask('submit', first);
          assert.equal(last.turns[0].status, 'completed');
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
              revision: 1, model, prompt: 'Reply with only the four uppercase letters of the label I asked you to remember. No punctuation or formatting.' });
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
