/* Pi 1.12: main.js prints the loader error to stderr and exits before runRpcMode.
 * Jiti 2.7 prints the location on its own line, with forward slashes on Windows. */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

module.exports = async function extensionStartupFixture(root, { hold = false, publish = () => {} } = {}) {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { assertSharedSessionTools, createOrdinarySessions } = await import('../server/ordinary-sessions.js');
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createCapabilityScope } = await import('../server/capability-scope.js');
  const { createExtensionRegistry } = await import('../server/extension-registry.js');
  const cwd = path.join(root, 'project'), agent = path.join(root, 'agent'), dataDir = path.join(root, 'data');
  const pkg = path.join(root, 'node_modules/@earendil-works/pi-coding-agent');
  const file = path.join(agent, 'extensions/broken-syntax.ts');
  const peer = path.join(cwd, '.pi/extensions/broken-syntax.ts');
  for (const dir of [pkg, dataDir, path.dirname(file), path.dirname(peer)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, 'export default () => {\n  const = 1\n}');
  fs.writeFileSync(peer, 'export default () => {}');
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', version: '1.12.0', bin: { pi: 'cli.cjs' },
  }));
  const cli = path.join(pkg, 'cli.cjs');
  const gate = path.join(cwd, 'hold-startup');
  if (hold) fs.writeFileSync(gate, '');
  fs.writeFileSync(cli, String.raw`
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(process.env.PI_CODING_AGENT_DIR, 'extensions/broken-syntax.ts');
const prefix = process.platform === 'win32' ? path.parse(file).root + ': ' : '';
process.stderr.write('private-fixture-secret\n\x1b[31mError: Failed to load ext');
function finish() {
  if (fs.existsSync('hold-startup')) return setTimeout(finish, 20);
  process.stderr.write('ension "' + file + '": Failed to load extension: ParseError: ' + prefix + 'Unexpected token  \r\n ' +
    file.replaceAll('\\', '/') + ':2:8\x1b[39m\r\nHint: Start without extensions using "pi -ne".\n',
    () => process.exit(1));
}
setTimeout(finish, 20);`);
  const ordinary = createOrdinarySessions({ getProjects: () => [{ path: cwd }], sessions: {},
    getRegistry: () => runtimes, resolveRoot: async dir => dir });
  const workspace = await ordinary.workspaceFor(cwd);
  const env = { ...process.env, PI_CODING_AGENT_DIR: agent, HOME: root, PI_NO_CONTINUE: '1' };
  const events = [], logs = [];
  const logEvent = (...args) => logs.push(args);
  const runtimes = createRuntimeRegistry({
    dataDir, resolveWorkspace: async () => workspace, validateWorkspace: ordinary.validate,
    admission: (_args, action, target) => ordinary.withResume(target, action),
    sharedAdmission: assertSharedSessionTools,
    publish(e) { events.push(e); publish(e); }, logEvent,
    factory: (context, emit) => createSessionRuntime({ context, emit, piBin: cli, env, dataDir, logEvent }),
  });
  const scope = createCapabilityScope({
    runtime: { getCurrentCwd: () => cwd }, rpc: { request: async () => null, getState: () => ({ bridgeRun: 1 }) },
    registry: () => runtimes, withWorkspace: ordinary.withWorkspace,
  });
  const extensions = createExtensionRegistry({ runtime: scope.runtime, rpc: scope.rpc, env });
  const handle = (req, res) => scope.run(req, () => extensions.handle(req, res));
  async function read(id) {
    const res = { writeHead(code) { this.status = code; }, end(text) { this.body = JSON.parse(text); } };
    await handle({ method: 'GET', headers: id ? { 'x-pi-gui-conversation': id } : {} }, res);
    if (res.status !== 200 || !res.body?.ok) throw Error('extension_read_failed');
    return res.body;
  }
  const draft = () => ordinary.open({ project: cwd, readOnly: true, reuseDraft: true, requestId: randomUUID() });
  const peerDraft = () => ordinary.open({ project: cwd, readOnly: true, freshDraft: true, requestId: randomUUID() });
  const scopeFor = id => scope.run({ headers: { 'x-pi-gui-conversation': id } }, () => ({
    bridgeRun: scope.rpc.getState().bridgeRun, epoch: scope.runtime.getWorkspaceGeneration(),
  }));
  return { runtimes, workspace, events, logs, handle, read, cli, draft, peerDraft, scopeFor,
    release: () => fs.unlinkSync(gate) };
};
