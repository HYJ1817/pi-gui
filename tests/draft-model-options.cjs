'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { randomUUID } = require('node:crypto');
let passed = 0;
const check = async (name, run) => { await run(); passed++; console.log('PASS ' + name); };
(async () => {
  const { createDraftModelOptions } = await import('../server/draft-model-options.js');
  const { createProjectConfig, createProjectConfigScope } = await import('../server/project-config.js');
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-draft-model-options-'));
  const settingsPath = path.join(world, 'settings.json');
  const modelsPath = path.join(world, 'models.json');
  const authPath = path.join(world, 'auth.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'reasoner', defaultThinkingLevel: 'high' }));
  fs.writeFileSync(modelsPath, '{}'); fs.writeFileSync(authPath, '{}');
  let calls = 0, release;
  const model = { provider: 'fixture', id: 'reasoner', name: 'Reasoner', reasoning: true, headers: { Authorization: 'NEVER-LEAK' }, apiKey: 'NEVER-LEAK' };
  const options = createDraftModelOptions({ settingsPath, modelsPath, authPath, identityKey: () => 'launch-1', env: {},
    catalog: async () => { calls++; if (release) await release.promise; return { ok: true, models: [model, { provider: 'fixture', id: 'plain', reasoning: false }] }; } });
  try {
    await check('default preview uses local available catalog and never exposes credentials or paths', async () => {
      const result = await options.read({ config: {} });
      assert.equal(result.ok, true); assert.deepEqual(result.defaultModel, { provider: 'fixture', id: 'reasoner' }); assert.equal(result.thinkingLevel, 'high');
      assert.equal(result.models.length, 2); assert.ok(!JSON.stringify(result).includes('NEVER-LEAK')); assert.ok(!JSON.stringify(result).includes(world));
      assert.equal(result.levels, undefined); assert.equal(result.confirmed, undefined);
    });
    await check('valid catalog reused while project preferences are resolved independently', async () => {
      const result = await options.read({ config: { model: { provider: 'fixture', id: 'plain' }, thinking: 'off' } });
      assert.equal(calls, 1); assert.equal(result.defaultModel.id, 'plain'); assert.equal(result.thinkingLevel, 'off');
    });
    await check('configuration and authentication file changes invalidate the catalog', async () => {
      fs.writeFileSync(modelsPath, '{"changed":true}'); await options.read({ config: {} }); assert.equal(calls, 2);
      fs.writeFileSync(authPath, '{"changed":true}'); await options.read({ config: {} }); assert.equal(calls, 3);
    });
    await check('same catalog scope joins concurrent reads', async () => {
      let resolve; release = { promise: new Promise(done => { resolve = done; }) };
      fs.writeFileSync(modelsPath, '{"changed":2}');
      const reads = [options.read({ config: {} }), options.read({ config: {} })];
      await new Promise(done => setImmediate(done)); assert.equal(calls, 4); resolve(); await Promise.all(reads); release = null;
    });
    await check('missing native default is unknown instead of the first catalog model', async () => {
      fs.writeFileSync(settingsPath, '{}');
      const result = await options.read();
      assert.equal(result.defaultModel, null); assert.equal(result.modelOverride, false); assert.equal(result.thinkingOverride, null);
    });
    await check('implicit native SDK selection can preview a later catalog model without becoming an override', async () => {
      const nativeOptions = createDraftModelOptions({ settingsPath, modelsPath, authPath, identityKey: () => 'launch-native', env: {},
        catalog: async () => ({ ok: true, models: [model, { provider: 'fixture', id: 'plain' }], implicitDefaultModel: { provider: 'fixture', id: 'plain' } }) });
      const result = await nativeOptions.read();
      assert.equal(result.defaultModel.id, 'plain'); assert.equal(result.modelOverride, false);
    });
    await check('native per-model thinking wins over its global default without becoming a write override', async () => {
      fs.writeFileSync(settingsPath, JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'reasoner', defaultThinkingLevel: 'low', modelThinkingLevels: { 'fixture/reasoner': 'high' } }));
      const result = await options.read();
      assert.equal(result.thinkingLevel, 'high'); assert.equal(result.modelOverride, false); assert.equal(result.thinkingOverride, null);
    });
    await check('captured project native settings override agent settings while explicit GUI thinking remains separate', async () => {
      fs.mkdirSync(path.join(world, '.pi')); fs.writeFileSync(path.join(world, '.pi/settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'plain', defaultThinkingLevel: 'off' }));
      const result = await options.read({ cwd: world });
      assert.equal(result.defaultModel.id, 'plain'); assert.equal(result.thinkingLevel, 'off'); assert.equal(result.modelOverride, false);
      const pinned = await options.read({ cwd: world, config: { model: { provider: 'fixture', id: 'reasoner' }, thinking: 'low' } });
      assert.equal(pinned.defaultModel.id, 'reasoner'); assert.equal(pinned.modelOverride, true); assert.equal(pinned.thinkingOverride, 'low');
    });
    const conversationId = randomUUID(), scope = { conversationId, workspaceId: 'workspace', workspaceEpoch: 'epoch', owner: null };
    let liveOwner = null, load, capturedCwd;
    const authority = createProjectConfigScope({ getRegistry: () => ({ workspaceIdentityOf: () => ({ id: 'workspace', epoch: 'epoch' }), getOwner: () => liveOwner, historyTarget: () => ({ cwd: world }) }),
      withWorkspace: async (_identity, run) => run({ workspaceId: 'workspace', workspaceEpoch: 'epoch', cwd: world }) });
    const config = createProjectConfig({ runtime: { getCurrentCwd: () => world }, env: {}, withScopedProject: authority,
      readModelOptions: async ({ cwd }) => { capturedCwd = cwd; if (load) await load.promise; return options.read({ config: {}, cwd }); } });
    const request = async (customScope = scope, method = 'GET') => {
      let status, body; const req = Object.assign(Readable.from([]), { method, url: '/api/project-config/model-options', headers: { 'x-pi-gui-project-scope': JSON.stringify(customScope) } });
      await config.handleModelOptions(req, { writeHead(code) { status = code; }, end(text) { body = JSON.parse(text); } }); return { status, body };
    };
    await check('draft scope reads options without starting or persisting a runtime', async () => {
      const result = await request(); assert.equal(result.status, 200); assert.equal(result.body.ok, true); assert.deepEqual(result.body.scope, scope);
      assert.equal(capturedCwd, world); assert.equal(result.body.defaultModel.id, 'plain');
      assert.equal(fs.existsSync(path.join(world, '.pi-gui')), false); assert.equal(fs.existsSync(path.join(world, 'sessions')), false);
    });
    await check('unknown epoch, missing scope, and writes fail closed', async () => {
      assert.equal((await request({ ...scope, workspaceEpoch: 'foreign' })).status, 409);
      assert.equal((await request(null)).status, 409); assert.equal((await request(scope, 'PUT')).status, 405);
    });
    await check('owner changes during catalog read reject the late response', async () => {
      let resolve; load = { promise: new Promise(done => { resolve = done; }) };
      const pending = request(); await new Promise(done => setImmediate(done)); liveOwner = { runtimeId: 'new' }; resolve();
      assert.equal((await pending).status, 409);
    });
  } finally { fs.rmSync(world, { recursive: true, force: true }); }
  console.log(`Draft model options: ${passed}/${passed}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
