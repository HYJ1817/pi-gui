'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '../..');
if (process.argv.includes('--check-driver')) {
  new (require('node:vm').Script)(fs.readFileSync(__filename, 'utf8'));
  console.log('Model-loading measurement driver: 1/1');
  process.exit(0);
}
async function main() {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div id="toasts"></div>', { url: 'http://127.0.0.1/' });
  global.window = dom.window; global.document = dom.window.document;
  const packageDir = process.env.MODEL_LOADING_PI_PACKAGE || path.join(process.env.APPDATA, 'npm/node_modules/@earendil-works/pi-coding-agent');
  const meta = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  assert.equal(meta.name, '@earendil-works/pi-coding-agent');
  const cli = path.resolve(packageDir, typeof meta.bin === 'string' ? meta.bin : meta.bin.pi);
  const world = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-model-control-measure-')));
  const agent = path.join(world, 'agent'), workspace = path.join(world, 'workspace');
  for (const directory of [agent, workspace, path.join(world, 'tmp/network'), path.join(world, 'home'), path.join(world, 'appdata'), path.join(world, 'localappdata')]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(agent, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'fixture-unused', api: 'openai-completions', models: [{ id: 'fixture-model', name: 'Fixture model', reasoning: true, input: ['text'], contextWindow: 32768, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture-model', defaultThinkingLevel: 'low', enableModelNetwork: false }));
  const env = {};
  for (const name of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT']) if (process.env[name]) env[name] = process.env[name];
  Object.assign(env, { HOME: path.join(world, 'home'), USERPROFILE: path.join(world, 'home'), APPDATA: path.join(world, 'appdata'), LOCALAPPDATA: path.join(world, 'localappdata'), TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'),
    PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_TELEMETRY: '0', Z4_NETWORK_ROLE: 'pi', Z4_NETWORK_TRACE: path.join(world, 'tmp/network/trace.jsonl'), NODE_OPTIONS: '--require="' + path.join(ROOT, 'tests/fixtures/z4-offline-network.cjs').replaceAll('\\', '/') + '"' });
  const child = spawn(process.execPath, [cli, '--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills', '--no-prompt-templates', '--provider', 'fixture', '--model', 'fixture-model', '--thinking', 'low'], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const pending = new Map(), commands = []; let sequence = 0, buffer = '';
  const request = payload => {
    assert.equal(payload.action, 'read');
    assert.ok(['get_state', 'get_available_models', 'get_available_thinking_levels'].includes(payload.command.type));
    commands.push(payload.command.type);
    const id = 'measure-' + (++sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(Error('control_read_timeout')); }, 20000);
      pending.set(id, result => { clearTimeout(timer); resolve({ ok: result.success === true, data: result.data }); });
      child.stdin.write(JSON.stringify({ ...payload.command, id }) + '\n');
    });
  };
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (;;) {
      const end = buffer.indexOf('\n'); if (end < 0) break;
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let event; try { event = JSON.parse(line); } catch { continue; }
      if (event.type === 'response' && pending.has(event.id)) { const resolve = pending.get(event.id); pending.delete(event.id); resolve(event); }
    }
  });
  let baselineController, currentController;
  try {
    const initial = await request({ action: 'read', command: { type: 'get_state' } });
    assert.equal(initial.data?.model?.id, 'fixture-model');
    const { createRuntimeStore } = await import(pathToFileURL(path.join(ROOT, 'public/runtime-store.js')).href);
    const owner = { backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'workspace', workspaceEpoch: 'epoch', conversationId: 'measure', runtimeId: 'runtime', runtimeGeneration: 'one', sessionId: initial.data.sessionId };
    const store = createRuntimeStore(); store.seed({ backendInstance: 'backend', items: [{ conversationId: 'measure', owner, lifecycle: 'ready', activity: 'idle', revision: 1 }] });
    const baseline = execFileSync('git', ['show', '6a02a5e6:public/runtime-models.js'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    const linked = baseline.replace(/from '(\.\/[^']+)'/g, (_match, relative) => 'from ' + JSON.stringify(pathToFileURL(path.join(ROOT, 'public', relative)).href));
    const oldModule = await import('data:text/javascript;base64,' + Buffer.from(linked).toString('base64'));
    const currentModule = await import(pathToFileURL(path.join(ROOT, 'public/runtime-models.js')).href);
    baselineController = oldModule.createRuntimeModels({ store, request, subscribe: () => () => {} });
    currentController = currentModule.createRuntimeModels({ store, request, subscribe: () => () => {} });
    const measure = async (label, controller) => {
      const coldStart = performance.now(), before = commands.length;
      assert.equal(await controller.refresh('measure'), true);
      const coldMs = performance.now() - coldStart, samples = [];
      for (let index = 0; index < 12; index++) {
        const start = performance.now(); assert.equal(await controller.refresh('measure'), true); samples.push(performance.now() - start);
      }
      samples.sort((left, right) => left - right);
      const reads = commands.slice(before);
      return { label, coldMs: Number(coldMs.toFixed(3)), warmReads: 12, medianMs: Number(samples[6].toFixed(3)), maxMs: Number(samples.at(-1).toFixed(3)), rpcCount: reads.length, catalogCount: reads.filter(type => type === 'get_available_models').length };
    };
    const results = [await measure('baseline-6a02a5e6', baselineController), await measure('working-tree', currentController)];
    const sessionFiles = fs.existsSync(path.join(agent, 'sessions')) ? fs.readdirSync(path.join(agent, 'sessions'), { recursive: true }).filter(file => file.endsWith('.jsonl')).length : 0;
    assert.equal(sessionFiles, 0);
    const network = fs.readFileSync(env.Z4_NETWORK_TRACE, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.equal(network.filter(event => event.event === 'block').length, 0);
    console.log(JSON.stringify({ evidence: 'real-Pi-control-plane-only', version: meta.version, transport: 'local-stdio-no-http', promptCount: 0, sessionFiles, results }, null, 2));
  } finally {
    baselineController?.dispose(); currentController?.dispose(); dom.window.close();
    child.stdin.end();
    const exited = child.exitCode !== null || await Promise.race([new Promise(resolve => child.once('exit', () => resolve(true))), new Promise(resolve => setTimeout(() => resolve(false), 3000))]);
    if (!exited && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
    const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(world));
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    fs.rmSync(world, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
