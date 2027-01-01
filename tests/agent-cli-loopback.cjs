'use strict';
// Opt-in installed CLI qualification. Only synthetic API responses and keys.
// Never inherit an endpoint, project, profile or credential from the host.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createAgentRegistry } = require('../server/agents/index.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
const { takeExternalSettings } = require('../server/agent-platform/external.js');
const { createAdapterInteractive } = require('../server/agents/interactive-adapter.js');
const { cliLaunch, createExternalProfile } = require('../server/agents/external-profile.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');
const { resolveEntry } = require('../server/agents/cli.js');
const { hash } = require('../server/agents/pi-interactive-scope.js');

const answer = 'Local synthetic response';
const prompt = 'Synthetic question';
const models = { claude: 'claude-sonnet-4-6', gemini: 'gemini-2.5-flash', opencode: 'anthropic/claude-sonnet-4-6' };

async function reply(agent, req, res) {
  assert.equal(req.method, 'POST');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    assert(data.length <= 1024 * 1024);
  }
  assert(data.includes(prompt));
  const body = JSON.parse(data);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (agent === 'gemini') {
    assert.equal(req.url.split('?')[0], '/v1beta/models/' + models.gemini + ':streamGenerateContent');
    assert((body.tools ?? []).every(tool => Object.keys(tool).length === 1 && tool.functionDeclarations.length === 0));
    const output = { candidates: [{ content: { role: 'model', parts: [{ text: answer }] }, index: 0, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 2, totalTokenCount: 4 }, modelVersion: models.gemini };
    res.end('data: ' + JSON.stringify(output) + '\n\n');
    return;
  }
  assert.equal(req.url.split('?')[0], '/v1/messages');
  assert.equal(body.model, models.claude);
  assert.equal(body.tools?.length ?? 0, 0);
  const msg = { id: 'msg_fake', role: 'assistant', type: 'message', content: [], model: body.model,
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 2, output_tokens: 0 } };
  for (const frame of [{ type: 'message_start', message: msg },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: 'message_stop' }]) {
    // Native OpenCode can exit before delivering its final JSON event when
    // all server events arrive in one write. Missing terminal stays unknown.
    await delay(150);
    res.write('event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n');
  }
  res.end();
}

async function run(agent, host, scope) {
  const model = models[agent];
  const configured = host.externalCatalog(scope).find(row => row.id === agent);
  assert(configured.available, agent + ' ' + configured.reason);
  const profile = host.externalProfile(scope, { agent, model, permission: 'isolated' }, hash(prompt));
  let count = 0, error, driver;
  const server = http.createServer((req, res) => {
    count++;
    reply(agent, req, res).catch(err => { error = err; res.destroy(); });
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const events = [];
    driver = createAdapterInteractive(agent, { cwd: profile.cwd, instanceId: 'isolated-' + agent,
      profile: profile.claim({ authorize: () => true }), onEvent: event => events.push(event) }, {
      supervisorFactory: createPiSupervisor, launchOwnedProcess,
      prepare(owner) {
        const spec = cliLaunch(owner);
        const env = spec.child;
        Object.assign(env, { NO_PROXY: '127.0.0.1,localhost',
          HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1' });
        if (agent === 'gemini') env.GOOGLE_GEMINI_BASE_URL = base;
        else if (agent === 'opencode') {
          const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
          config.provider = { anthropic: { options: { baseURL: base + '/v1' } } };
          env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
        } else env.ANTHROPIC_BASE_URL = base;
        return spec;
      },
    });
    assert((await driver.probe()).available);
    await driver.start({ model });
    const result = await driver.turn({ text: prompt });
    if (error) throw error;
    assert.equal(count, 1);
    assert.equal(result.status, 'completed');
    assert.equal(result.text, answer);
    assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), answer);
    assert.equal(events[0].type, 'accepted');
    assert.equal(events.at(-1).type, 'terminal');
    assert.deepEqual(fs.readdirSync(profile.cwd), []);
  } finally {
    server.close();
    if (driver) assert.equal((await driver.close()).cleanup, 'confirmed');
    assert(profile.dispose().temporaryRemoved);
    if (error) throw error;
  }
  console.log(agent, 'one loopback request, no tools, response and cleanup confirmed');
}

async function main() {
  const env = { APPDATA: process.env.APPDATA, PI_GUI_CLAUDE_EXE: process.env.PI_GUI_CLAUDE_EXE,
    PI_GUI_GEMINI_PREFIX: process.env.PI_GUI_GEMINI_PREFIX, PI_GUI_OPENCODE_PREFIX: process.env.PI_GUI_OPENCODE_PREFIX };
  for (const [agent, model] of Object.entries(models)) {
    const prefix = 'PI_GUI_' + agent.toUpperCase();
    env[prefix + '_MODELS'] = model;
    env[prefix + '_API_KEY'] = 'offline-loopback-only';
  }
  const cwd = testTemp('pi-cli-loopback-');
  const scope = { cwd, projectId: 'one', workspaceId: 'project-one', workspaceEpoch: 'epoch' };
  const host = createChatAgentHost({ dataDir: path.join(cwd, 'data'), protectedRoots: () => [cwd], projectDirectory: () => scope },
    { registry: createAgentRegistry({ env, externalRuntime: { supervisorFactory: createPiSupervisor, launchOwnedProcess } }),
      externalSettings: takeExternalSettings(env), resolveEntry, createExternalProfile,
      createStorePermissions, pi: { reviewModels: [] } });
  for (const agent of Object.keys(models)) await run(agent, host, scope);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
