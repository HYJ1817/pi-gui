'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url'), { createHash } = require('node:crypto');
const { createTracker, stopObserved, desktopSnapshot } = require('./fixtures/native-subagent-live-process.cjs');
const ROOT = process.env.MODEL_MOTION_ROOT || path.resolve(__dirname, '..');
const OBSERVER = path.join(__dirname, 'fixtures/model-session-motion-desktop.cjs');
const COMPARISON = path.join(__dirname, 'fixtures/conversation-comparison.cjs');
const CONTEXT = path.join(__dirname, 'fixtures/conversation-compaction.cjs');
const ROW_CLICK = path.join(__dirname, 'fixtures/session-row-click.cjs');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (process.argv.includes('--check-driver')) {
  const files = [__filename, OBSERVER, COMPARISON, CONTEXT, ROW_CLICK];
  for (const file of files) new (require('node:vm').Script)(fs.readFileSync(file, 'utf8'));
  console.log(`Model/session motion driver: ${files.length}/${files.length}`); process.exit(0);
}
if (process.env.PI_GUI_MODEL_MOTION_REAL !== '1') { console.log('SKIP: set PI_GUI_MODEL_MOTION_REAL=1 for isolated real Pi / packaged Electron acceptance'); process.exit(0); }
async function main() {
  if (process.platform !== 'win32' || process.argv.includes('--no-sandbox')) throw Error('normal_windows_sandbox_required');
  const world = require('./fixtures/test-temp.cjs').testTemp('pi-model-motion-', { evidence: true });
  for (const name of ['home', 'appdata', 'localappdata', 'tmp', 'agent', 'data', 'runtime', 'logs', 'profile', 'evidence', 'project']) fs.mkdirSync(path.join(world, name));
  if (process.env.MODEL_MOTION_CREDENTIAL === '1') {
    const sid = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).match(/S-1-[\d-]+/)?.[0];
    if (!sid) throw Error('fixture_identity_unavailable');
    execFileSync('icacls.exe', [path.join(world, 'agent'), '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'], { windowsHide: true });
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|ProgramFiles(?:\(x86\))?)$/i.test(key)));
  Object.assign(env, { HOME: path.join(world, 'home'), USERPROFILE: path.join(world, 'home'), APPDATA: path.join(world, 'appdata'), LOCALAPPDATA: path.join(world, 'localappdata'),
    TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'), PI_CODING_AGENT_DIR: path.join(world, 'agent'), PI_GUI_DATA: path.join(world, 'data'),
    PI_GUI_RUNTIME_DIR: path.join(world, 'runtime'), PI_GUI_LOG_DIR: path.join(world, 'logs'), PI_OFFLINE: '1', PI_GUI_OFFLINE: '1', PI_TELEMETRY: '0', PI_GUI_OPEN: '0',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(world, 'no-global'), GIT_TERMINAL_PROMPT: '0', MOTION_WORLD: world, MOTION_ROOT: ROOT,
    MOTION_CREDENTIAL: process.env.MODEL_MOTION_CREDENTIAL === '1' ? '1' : '0',
    MOTION_STABILITY: process.env.MODEL_MOTION_STABILITY === '1' ? '1' : '0',
    MOTION_CONTEXT: process.env.MODEL_MOTION_CONTEXT === '1' ? '1' : '0',
    MOTION_CONVERSATION: process.env.MODEL_MOTION_CONVERSATION === '1' ? '1' : '0',
    MOTION_BASELINE: process.env.MODEL_MOTION_BASELINE === '1' ? '1' : '0',
    MOTION_CLOSEOUT: process.env.MODEL_MOTION_CLOSEOUT === '1' ? '1' : '0' });
  const project = path.join(world, 'project'); fs.writeFileSync(path.join(project, 'sample.txt'), 'Original fixture input\n');
  if (env.MOTION_CONVERSATION === '1') fs.writeFileSync(path.join(project, 'fixture.txt'), 'Review the draft.');
  execFileSync('git', ['init', '-b', 'main'], { cwd: project, env, windowsHide: true, stdio: 'ignore' });
  const projectName = env.MOTION_CONVERSATION === '1' ? 'Sketch' : '模型与运行状态验收';
  fs.writeFileSync(path.join(world, 'data/projects.json'), JSON.stringify({ active: project, items: [{ path: project, name: projectName }] }));
  fs.writeFileSync(path.join(world, 'data/session-title-settings.json'), JSON.stringify({ version: 1, autoEnabled: false, revision: 1, enabledAt: new Date().toISOString() }));
  const requests = [], holds = new Map();
  let failureResolved = false, summaryMode = 'hold';
  const textOf = value => typeof value === 'string' ? value : (value || []).filter(part => part.type === 'text').map(part => part.text).join('');
  const modelServer = http.createServer(async (req, res) => {
    if (req.url === '/facts') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(requests.map(({ tag, model, thinking, toolResults, start, firstDelta, end }) => ({ tag, model, thinking, toolResults, start, firstDelta, end })))); return; }
    if (req.method === 'POST' && req.url === '/resolve-error') { failureResolved = true; res.end('ok'); return; }
    if (env.MOTION_CONTEXT === '1' && req.method === 'POST' && ['/summary/hold', '/summary/fail', '/summary/pass'].includes(req.url)) {
      summaryMode = req.url.split('/').at(-1); res.end('ok'); return;
    }
    if (req.url === '/releaseA') { holds.get('HOLDA')?.(); holds.delete('HOLDA'); res.end('ok'); return; }
    if (req.url === '/release-fallback') { holds.get('HOLD_FALLBACK')?.(); res.end('ok'); return; }
    if (req.url === '/release') { for (const release of holds.values()) release(); holds.clear(); res.end('ok'); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    let body; try { body = JSON.parse(Buffer.concat(chunks)); } catch { res.writeHead(400); res.end(); return; }
    const prompt = textOf((body.messages || []).filter(message => message.role === 'user').at(-1)?.content);
    const tag = env.MOTION_STABILITY === '1' && prompt.includes('<助手回复>') && prompt.includes('MOTION_DONE TITLE_CONTEXT') ? 'TITLE_GENERATE'
      : env.MOTION_CONTEXT === '1' && prompt.startsWith('<conversation>') ? 'SUMMARY'
      : env.MOTION_CONVERSATION === '1' && prompt === 'Read fixture.txt and summarize the task.' ? 'REFERENCE'
      : /MOTION_([A-Z0-9_]+)/.exec(prompt)?.[1] || 'QUICK';
    const lastUserIndex = (body.messages || []).findLastIndex(message => message.role === 'user');
    const toolResults = (body.messages || []).slice(lastUserIndex + 1).filter(message => message.role === 'tool').length;
    const fact = { tag, model: body.model, thinking: body.reasoning_effort || null, toolResults, start: Date.now(), tools: (body.tools || []).map(tool => tool.function.name) }; requests.push(fact);
    if (tag === 'SUMMARY' && summaryMode === 'fail') {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Isolated summary failure fixture', code: 'service_unavailable' } })); return;
    }
    if ((tag === 'FALLBACK' || tag === 'HOLD_FALLBACK') && body.model === 'small') {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Synthetic rate limit', code: 'rate_limit_exceeded' } }));
      return;
    }
    if (tag === 'ERROR' && !failureResolved) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Synthetic isolated failure' } })); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const delta = (value, finish = null) => { if (!res.destroyed) { if (!fact.firstDelta && (value.content || value.reasoning_content)) fact.firstDelta = Date.now(); res.write('data: ' + JSON.stringify({ id: 'motion-' + requests.length, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model,
      ...(env.MOTION_CONTEXT === '1' && finish === 'stop' && tag !== 'SUMMARY'
        ? { usage: tag === 'AUTO'
          ? { prompt_tokens: 116000, completion_tokens: 128, total_tokens: 116128 }
          : { prompt_tokens: 8000, completion_tokens: 128, total_tokens: 8128 } } : {}),
      choices: [{ index: 0, delta: value, finish_reason: finish }] }) + '\n\n'); } };
    const finish = (text = 'MOTION_DONE ' + tag) => { if (res.destroyed) return; delta({ content: text }); delta({}, 'stop'); fact.end = Date.now(); res.end('data: [DONE]\n\n'); };
    delta({ role: 'assistant' });
    if (tag === 'TITLE_GENERATE') {
      const attempt = requests.filter(row => row.tag === tag).length;
      if (attempt === 1) finish('好的，以下是标题：\n\n**「长会话标题验证」**。');
      else if (attempt === 2) finish('');
      else {
        delta({ reasoning_content: 'fixture reasoning only' });
        delta({}, 'length');
        fact.end = Date.now();
        res.end('data: [DONE]\n\n');
      }
      return;
    }
    if (tag === 'TITLE_CONTEXT' && env.MOTION_STABILITY === '1') {
      delta({ reasoning_content: 'fixture '.repeat(72000) });
      finish(); return;
    }
    const calls = values => {
      delta({ tool_calls: values.map(([name, args], index) => ({ index, id: 'motion-' + tag + '-' + toolResults + '-' + index, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
      delta({}, 'tool_calls'); fact.end = Date.now(); res.end('data: [DONE]\n\n');
    };
    if (tag === 'SUMMARY') {
      const complete = () => finish('SYNTHETIC_PRIVATE_SUMMARY');
      if (summaryMode === 'pass') { setTimeout(complete, 250); return; }
      holds.set(tag, complete);
      const timer = setTimeout(complete, 60000); timer.unref();
      res.on('close', () => { clearTimeout(timer); if (holds.get(tag) === complete) holds.delete(tag); });
      return;
    }
    if (tag === 'REFERENCE') {
      delta({ reasoning_content: 'Looking at the project notes.' });
      if (!toolResults) setTimeout(() => calls([['read', { path: 'fixture.txt' }]]), 1650);
      else if (body.messages.slice(lastUserIndex + 1).some(message => message.role === 'tool'
        && textOf(message.content).includes('Review the draft.'))) {
        setTimeout(() => { delta({ content: 'The project notes contain ' });
          setTimeout(() => finish('**one** task.\n\n- Review the draft.'), 1200); }, 800);
      } else finish('Unexpected fixture result');
      return;
    }
    if (tag === 'PARALLEL' && !toolResults) {
      delta({ reasoning_content: 'Run two independent commands concurrently.' });
      setTimeout(() => calls([['bash', { command: 'node -e "setTimeout(()=>console.log(\'PARALLEL_A\'),3200)"' }], ['bash', { command: 'node -e "setTimeout(()=>console.log(\'PARALLEL_B\'),3200)"' }]]), 700); return;
    }
    if (tag === 'ARTIFACT' && !toolResults) {
      calls([['html_render', { title: '恢复测试', html: '<article style="padding:16px"><h2>会话报告</h2><p>本地预览 · Sample</p><progress value="75" max="100"></progress></article>' }]]);
      return;
    }
    if (tag === 'CRASH' && !toolResults && env.MOTION_STABILITY === '1') {
      setTimeout(() => calls([['read', { path: 'crash-fixture.txt' }]]), 600); return;
    }
    if (tag === 'APPROVAL' && !toolResults) {
      delta({ reasoning_content: 'Ask for approval before writing the isolated fixture.' });
      setTimeout(() => calls([['write', { path: 'approval.txt', content: 'Approved temporary fixture\n' }]]), 700); return;
    }
    if (tag === 'LONG') {
      let index = 0; const timer = setInterval(() => {
        delta({ content: `Fixture paragraph ${++index}: This live response preserves normal document text, selection and scrolling while the current execution summary animates.\n\n` });
        if (index === 70) { clearInterval(timer); finish(); }
      }, 65); res.on('close', () => clearInterval(timer)); return;
    }
    if (tag.startsWith('HOLD') || tag === 'STOP') {
      delta({ reasoning_content: '核对真实会话的当前执行步骤和状态归属，保持原有文字与操作。' });
      let index = 0; const interval = setInterval(() => delta({ reasoning_content: ` 流式补充${++index}。` }), 650);
      const release = () => { clearInterval(interval); finish(); }; holds.set(tag, release);
      const timer = setTimeout(release, 90000); timer.unref(); res.on('close', () => { clearInterval(interval); clearTimeout(timer); holds.delete(tag); }); return;
    }
    if (tag === 'STEPS' && toolResults < 4) {
      delta({ reasoning_content: ['先读取样本文件并核对内容。', '根据样本写入新的输出文件。', '修改刚写入的输出文件内容。', '执行命令验证文件和运行时。'][toolResults] });
      const sequence = [['read', { path: 'sample.txt' }], ['write', { path: 'output.txt', content: 'Fixture output\n' }],
        ['edit', { path: 'output.txt', oldText: 'Fixture output', newText: 'Verified fixture output' }], ['bash', { command: 'node -e "setTimeout(()=>console.log(\'MOTION_COMMAND_OK\'),2400)"' }]];
      const [name, args] = sequence[toolResults], tool = (body.tools || []).find(item => item.function.name === name);
      setTimeout(() => {
        if (!tool) { finish('MOTION_TOOL_MISSING ' + name); return; }
        delta({ tool_calls: [{ index: 0, id: 'motion-call-' + toolResults, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
        delta({}, 'tool_calls'); fact.end = Date.now(); res.end('data: [DONE]\n\n');
      }, 1800); return;
    }
    delta({ reasoning_content: '确认默认模型已由当前 Pi 会话读取。' }); setTimeout(() => finish(), 250);
  });
  let proxy;
  try {
  await new Promise((resolve, reject) => { modelServer.once('error', reject); modelServer.listen(0, '127.0.0.1', resolve); });
  const modelOrigin = 'http://127.0.0.1:' + modelServer.address().port; env.MOTION_MODEL_ORIGIN = modelOrigin;
  const provider = 'motion-local';
  if (env.MOTION_STABILITY === '1') {
    fs.mkdirSync(path.join(project, '.pi-gui'), { recursive: true });
    fs.writeFileSync(path.join(project, '.pi-gui/config.json'), JSON.stringify({
      version: 2, fallback: { enabled: true, chain: [{ providerId: provider, modelId: 'plain' }] },
    }));
  }
  fs.writeFileSync(path.join(world, 'agent/models.json'), JSON.stringify({ providers: { [provider]: { baseUrl: modelOrigin + '/v1', api: 'openai-completions', apiKey: 'synthetic-local-only',
    compat: { supportsDeveloperRole: false, supportsStore: false }, models: [
      { id: 'reasoner', name: 'Motion Reasoner', reasoning: true, input: ['text'], contextWindow: 128000, maxTokens: 4096 },
      { id: 'small', name: 'Motion Small', reasoning: true, input: ['text'], contextWindow: 64000, maxTokens: 4096, thinkingLevelMap: { off: 'off', low: 'low', high: 'high', minimal: null, medium: null, xhigh: null, max: null } },
      { id: 'plain', name: 'Motion Plain', reasoning: false, input: ['text'], contextWindow: 64000, maxTokens: 4096 },
    ].map(model => ({ ...model, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })) } } }));
  fs.writeFileSync(path.join(world, 'agent/settings.json'), JSON.stringify({ defaultProvider: provider, defaultModel: 'reasoner', defaultThinkingLevel: 'medium',
    packages: [], extensions: [], skills: [], promptTemplates: [], themes: [], retry: { enabled: false }, compaction: { keepRecentTokens: 256 }, quietStartup: true }));
  const extension = path.join(world, 'motion-extension.mjs');
  fs.writeFileSync(extension, `import fs from 'node:fs';\nimport {createRequire} from 'node:module';\nprocess.env.Z4_NETWORK_ROLE='pi';createRequire(import.meta.url)(${JSON.stringify(path.join(__dirname, 'fixtures/z4-offline-network.cjs'))});\nexport default function(pi){\nconst journal=entry=>fs.appendFileSync(${JSON.stringify(path.join(world, 'evidence/tool-events.jsonl'))},JSON.stringify({...entry,time:Date.now()})+'\\n');\njournal({event:'public-extension-loaded'});\npi.on('tool_execution_start',event=>journal({event:'start',id:event.toolCallId,name:event.toolName}));\npi.on('tool_execution_end',event=>journal({event:'end',id:event.toolCallId,name:event.toolName,error:event.isError===true}));\npi.on('tool_call',async(event,ctx)=>{if(process.env.MOTION_STABILITY==='1'&&event.toolName==='read'&&event.input.path==='crash-fixture.txt'){journal({event:'fixture-exit'});process.exit(27);}if(event.toolName==='write'&&event.input.path==='approval.txt'){const confirmed=await ctx.ui.confirm('Isolated fixture approval','Allow writing approval.txt inside the temporary fixture?');journal({event:'approval',confirmed});if(!confirmed)return{block:true,reason:'Fixture denied'};}if(['read','write','edit'].includes(event.toolName))await new Promise(resolve=>setTimeout(resolve,1800));});\n}\n`);
  const isolatedSettings = JSON.parse(fs.readFileSync(path.join(world, 'agent/settings.json'))); isolatedSettings.extensions = [extension];
  fs.writeFileSync(path.join(world, 'agent/settings.json'), JSON.stringify(isolatedSettings));
  const { createPiLaunch } = await import(pathToFileURL(path.join(ROOT, 'server/pi-launch.js')).href);
  const launch = createPiLaunch({ getCwd: () => ROOT }), entry = launch.cliEntry(); if (!entry.ok) throw Error('pi_entry_unavailable');
  env.PI_BIN = launch.identity().bin; env.PI_CWD = project;
  const guard = path.join(__dirname, 'fixtures/z4-offline-network.cjs');
  const preload = path.join(world, 'offline-preload.cjs');
  fs.writeFileSync(preload, `process.env.Z4_NETWORK_ROLE=process.argv.some(value=>value===${JSON.stringify(entry.entryPath)})?'pi':'backend';require(${JSON.stringify(guard)});\n`);
  fs.mkdirSync(path.join(world, 'tmp/network'));
  Object.assign(env, { Z4_NETWORK_ROLE: 'backend', Z4_NETWORK_TRACE: path.join(world, 'tmp/network/trace.jsonl'), NODE_OPTIONS: '--require=' + JSON.stringify(preload), MOTION_PRELOAD: preload });
  const dist = path.join(process.env.MODEL_MOTION_OUTPUT_ROOT || ROOT, 'dist-app/Pi GUI-win32-x64');
  const copy = path.join(world, 'application'); fs.cpSync(dist, copy, { recursive: true });
  const appDir = path.join(copy, 'resources/app'), manifestPath = path.join(appDir, 'package.json'), manifest = JSON.parse(fs.readFileSync(manifestPath));
  env.MOTION_MAIN = path.join(appDir, manifest.main);
  if (env.MOTION_STABILITY === '1' && env.MOTION_BASELINE !== '1') {
    const backend = fs.readFileSync(path.join(appDir, 'server.cjs'), 'utf8');
    if (backend.includes('runtime_recovery_required') || !backend.includes('workspace_unavailable')
      || !backend.includes('reusableDraft: true')) throw Error('stale_package:runtime_registry');
  }
  const hashes = {};
  for (const name of ['runtime-models.js', 'runtime-conversation.js', 'runtime-picker.js', 'ui3-model-picker.js', 'thinking-float.js', 'thinking-float.css', 'thinking-dots.js', 'thinking-dots.css', 'sessions.js', 'tool-view.js', 'execution-timeline-view.js', 'app-shell.css', 'ui/session-orbit.js']) {
    if (env.MOTION_BASELINE === '1' && !fs.existsSync(path.join(appDir, 'public', name))) continue;
    hashes[name] = sha(path.join(appDir, 'public', name)); if (env.MOTION_BASELINE !== '1' && hashes[name] !== sha(path.join(ROOT, 'public', name))) throw Error('stale_package:' + name);
  }
  const publicFiles = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => item.isDirectory()
    ? publicFiles(path.join(directory, item.name)).map(name => item.name + '/' + name) : [item.name]).sort();
  const sourcePublic = publicFiles(path.join(ROOT, 'public')).map(name => ({ name, sha256: sha(path.join(ROOT, 'public', name)) }));
  const packagedPublic = publicFiles(path.join(appDir, 'public')).map(name => ({ name, sha256: sha(path.join(appDir, 'public', name)) }));
  const digest = entries => createHash('sha256').update(entries.map(item => item.name + '\t' + item.sha256 + '\n').join('')).digest('hex');
  const publicDigest = { files: packagedPublic.length, source: digest(sourcePublic), packaged: digest(packagedPublic) };
  publicDigest.match = publicDigest.source === publicDigest.packaged;
  fs.writeFileSync(path.join(world, 'evidence/public-manifest.json'), JSON.stringify({ source: sourcePublic, packaged: packagedPublic }, null, 2));
  if (env.MOTION_BASELINE !== '1' && !publicDigest.match) throw Error('stale_package:public_tree');
  manifest.main = 'motion-observer.cjs'; fs.writeFileSync(path.join(appDir, manifest.main), 'require(' + JSON.stringify(OBSERVER) + ');\n'); fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const reserve = http.createServer(); await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve)); env.PORT = String(reserve.address().port); await new Promise(resolve => reserve.close(resolve));
  console.log('MODEL_MOTION_EVIDENCE=' + path.join(world, 'evidence'));
  fs.writeFileSync(path.join(world, 'evidence/identity.json'), JSON.stringify({ root: ROOT, piVersion: entry.version, hashes, backendSha256: sha(path.join(appDir, 'server.cjs')), publicDigest, mode: env.MOTION_STABILITY === '1' ? 'stability' : env.MOTION_CREDENTIAL === '1' ? 'credential' : env.MOTION_CONVERSATION === '1' ? 'conversation' : env.MOTION_CONTEXT === '1' ? 'context' : env.MOTION_CLOSEOUT === '1' ? 'closeout' : env.MOTION_BASELINE === '1' ? 'baseline' : 'full-motion',
    drivers: { launcher: sha(__filename), observer: sha(OBSERVER), rowClick: sha(ROW_CLICK), conversation: sha(COMPARISON), context: sha(CONTEXT),
      stability: sha(path.join(__dirname, 'fixtures/stability-desktop.cjs')), credential: sha(path.join(__dirname, 'fixtures/stability-credential.cjs')) }, sandbox: 'normal', layer: 'packaged production bytes with observation bootstrap; real Pi; loopback deterministic model' }, null, 2));
  proxy = http.createServer((_req, res) => { res.writeHead(502); res.end(); });
  proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Offline fixture\r\n\r\n'));
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  for (const pass of (env.MOTION_STABILITY === '1' ? ['exercise', 'restart'] : ['single'])) {
  env.MOTION_PASS = pass;
  if (pass === 'restart') {
    const folder = path.join(world, 'offline-project');
    fs.mkdirSync(folder);
    const file = path.join(world, 'data/projects.json');
    const projects = JSON.parse(fs.readFileSync(file, 'utf8'));
    projects.items.push({ path: folder, name: 'Offline fixture' });
    fs.writeFileSync(file, JSON.stringify(projects));
  }
  const child = spawn(path.join(copy, 'Pi GUI.exe'), ['--disable-background-networking', '--proxy-server=http://127.0.0.1:' + proxy.address().port, '--proxy-bypass-list=127.0.0.1;localhost;[::1]', '--user-data-dir=' + path.join(world, 'profile')], { cwd: world, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const tracker = createTracker({ pid: child.pid, marker: copy, snapshot: desktopSnapshot });
  let trackingError = null;
  const capture = () => {
    try { tracker.capture(); }
    catch (error) {
      trackingError = error.safeCode || error.code || 'process_identity_unknown';
      console.error('Process evidence unavailable', trackingError, error.observation || { rootObserved: !!tracker.root });
    }
  };
  capture(); const tracking = setInterval(capture, 4000);
  child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
  try {
    const code = await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('acceptance_deadline')), 420000); child.once('exit', code => { clearTimeout(timer); resolve(code); }); child.once('error', error => { clearTimeout(timer); reject(error); }); });
    fs.writeFileSync(path.join(world, 'evidence/model-requests.json'), JSON.stringify(requests, null, 2));
    if (code !== 0) throw Error('desktop_failed:' + code);
    const report = JSON.parse(fs.readFileSync(path.join(world, 'evidence/report.json'), 'utf8'));
    if (report.completed !== true || report.failed !== 0) throw Error('desktop_report_failed');
    if (pass === 'exercise') fs.renameSync(path.join(world, 'evidence/report.json'), path.join(world, 'evidence/exercise.json'));
  } finally {
    clearInterval(tracking); capture();
    const cleanup = await stopObserved(tracker.observed);
    fs.writeFileSync(path.join(world, 'evidence/cleanup.json'), JSON.stringify({ ...cleanup, trackingError, observed: tracker.observed.length }, null, 2));
    fs.writeFileSync(path.join(world, 'evidence/model-requests.json'), JSON.stringify(requests, null, 2));
    const network = fs.existsSync(env.Z4_NETWORK_TRACE) ? fs.readFileSync(env.Z4_NETWORK_TRACE, 'utf8') : '';
    fs.writeFileSync(path.join(world, 'evidence/network.jsonl'), network);
    if (!cleanup.confirmed || trackingError) throw Error('process_cleanup_unconfirmed');
    if (pass === 'exercise') fs.renameSync(path.join(world, 'evidence/cleanup.json'), path.join(world, 'evidence/exercise-cleanup.json'));
  }
  }
  } finally {
    for (const release of holds.values()) release(); modelServer.closeAllConnections(); proxy?.closeAllConnections();
    await Promise.all([new Promise(resolve => modelServer.close(resolve)), proxy ? new Promise(resolve => proxy.close(resolve)) : Promise.resolve()]);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
