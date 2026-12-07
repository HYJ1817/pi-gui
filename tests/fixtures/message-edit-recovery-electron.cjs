'use strict';
// Opt-in Windows acceptance: rebuilt production Electron + installed external Pi.
// Faults use public Pi extension hooks and a non-empty TEMP resource directory.
// No Pi code, RPC responses, production backend or process guardian is replaced.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const ROOT = path.resolve(__dirname, '../..');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function until(fn, name, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('timeout:' + name);
}

// Loaded by the real Pi through its ordinary isolated agent/extensions directory.
// Promise barriers are released by a control-file change, never a timed delay.
const extensionSource = String.raw`
import fs from 'node:fs';
import path from 'node:path';
const world = process.env.EDIT_ACC_WORLD;
const control = path.join(world, 'wire.json');
const cfg = () => { try { return JSON.parse(fs.readFileSync(control, 'utf8')); } catch { return {}; } };
function note(kind, ctx) {
  const i = process.argv.indexOf('--append-system-prompt');
  const file = i >= 0 ? process.argv[i + 1] : null;
  fs.appendFileSync(path.join(world, 'hook-events.jsonl'), JSON.stringify({
    kind, pid: process.pid, sessionId: ctx.sessionManager.getSessionId(),
    promptDir: file && fs.existsSync(file) ? path.dirname(file) : null,
  }) + '\n');
}
async function barrier(mode, ctx, marker) {
  const sessionId = ctx.sessionManager.getSessionId();
  const armed = () => { const c = cfg(); return c.mode === mode && c.sessionId === sessionId && (!marker || c.marker === marker); };
  if (!armed()) return;
  note(mode, ctx);
  await new Promise(resolve => {
    const watcher = fs.watch(world, (_event, file) => {
      if (String(file) === 'wire.json' && !armed()) { watcher.close(); resolve(); }
    });
    if (!armed()) { watcher.close(); resolve(); }
  });
  note(mode + '-released', ctx);
}
export default function acceptanceFaults(pi) {
  pi.on('session_start', (_event, ctx) => { note('session-start', ctx); });
  pi.on('session_before_tree', (_event, ctx) => barrier('hold-nav', ctx));
  pi.on('before_agent_start', (event, ctx) => barrier('delay-prompt', ctx, event.prompt));
}
`;

async function observer() {
  const { app, BrowserWindow } = require('electron');
  const world = process.env.EDIT_ACC_WORLD;
  const out = path.join(world, 'evidence');
  const phase = process.env.EDIT_ACC_PHASE;
  for (const [name, dir] of Object.entries({ home: 'home', appData: 'appdata', userData: 'profile', sessionData: 'profile', temp: 'tmp', logs: 'logs' })) {
    app.setPath(name, path.join(world, dir));
  }
  const report = { phase, checks: [], shots: [], rendererErrors: [], completed: false };
  const save = () => fs.writeFileSync(path.join(out, phase + '.json'), JSON.stringify(report, null, 2));
  function check(name, ok, details) {
    report.checks.push({ name, pass: !!ok, ...(details ? { details } : {}) }); save();
    console.log((ok ? 'PASS ' : 'FAIL ') + name);
    if (!ok) throw Error('check:' + name);
  }
  let win;
  const read = code => win.webContents.executeJavaScript(code, true);
  const poll = (code, name, ms) => until(() => read(code), name, ms);
  const api = body => read(`fetch('/api/runtime-sessions',${JSON.stringify(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})}).then(r=>r.json())`);
  const item = id => api().then(r => r.items.find(x => x.conversationId === id));
  const ready = id => until(async () => {
    const r = await item(id);
    if (r?.lifecycle === 'error') throw Error('runtime-start:' + (r.error || 'unknown'));
    return r?.lifecycle === 'ready' && r.owner?.sessionId ? r.owner : null;
  }, 'ready');
  const idle = id => until(async () => (await item(id))?.activity === 'idle', 'idle');
  const focus = async id => {
    const selector = '.pj-sess[data-conversation-id="' + id + '"] .pj-sess-primary';
    await poll(`document.querySelector(${JSON.stringify(selector)})`, 'row');
    await read(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await poll(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId===${JSON.stringify(id)}`, 'focus');
  };
  const send = async text => {
    await poll(`document.querySelector('#runtimeView .rtc-composer textarea:not(:disabled)')`, 'input');
    await read(`(()=>{const t=document.querySelector('#runtimeView .rtc-composer textarea');t.value=${JSON.stringify(text)};t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await poll(`document.querySelector('#runtimeView .rtc-send:not(:disabled)')`, 'send');
    await read(`document.querySelector('#runtimeView .rtc-send').click()`);
  };
  const answer = text => poll(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes(${JSON.stringify('REPLY:' + text)})`, 'answer');
  const wire = (mode, owner, marker) => fs.writeFileSync(path.join(world, 'wire.json'), JSON.stringify({ mode, sessionId: owner?.sessionId, marker }));
  const hooks = () => {
    try { return fs.readFileSync(path.join(world, 'hook-events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; }
  };
  const open = async text => {
    await poll(`document.querySelector('#runtimeView .rtc-timeline-message[data-role="user"] .message-edit')`, 'edit');
    await read(`document.querySelector('#runtimeView .rtc-timeline-message[data-role="user"] .message-edit').click()`);
    await poll(`import('./ui/message-edit.js').then(m=>Boolean(m.activeMessageEditor()?.expected()))`, 'editor-baseline');
    await poll(`document.querySelector('#runtimeView .message-edit-submit:not(:disabled)')`, 'editor');
    if (text) await read(`(()=>{const t=document.querySelector('#runtimeView .message-edit-input');t.value=${JSON.stringify(text)};t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  };
  const pending = () => read(`import('./ui/message-edit.js').then(m=>m.readPendingMessageEdit({kind:'runtime',conversationId:document.querySelector('#runtimeView .runtime-conversation').dataset.conversationId}))`);
  const submit = () => read(`document.querySelector('#runtimeView .message-edit-submit').click()`);
  const shot = async name => {
    fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG());
    report.shots.push(name + '.png'); save();
  };
  const control = patch => fetch(process.env.EDIT_ACC_MODEL + '/control', { method: 'POST', body: JSON.stringify(patch) }).then(r => r.json());
  const newChat = async text => {
    const before = new Set((await api()).items.map(x => x.conversationId));
    await read(`document.querySelector('#navNew').click()`);
    const created = await until(async () => (await api()).items.find(x => !before.has(x.conversationId)), 'new-conversation');
    const id = created.conversationId;
    await focus(id); await send(text);
    const owner = await ready(id);
    await answer(text); await idle(id);
    return { id, owner };
  };
  require(process.env.EDIT_ACC_APP_MAIN);
  try {
    await app.whenReady();
    await until(() => {
      win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:' + process.env.PORT + '/'));
      return win;
    }, 'window');
    if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    win.setContentSize(1320, 840); win.show();
    win.webContents.on('console-message', details => { if (details.level === 'error') { report.rendererErrors.push(details.message); save(); } });
    await read(`window.addEventListener('unhandledrejection',e=>{window.__editUnhandled=(window.__editUnhandled||[]).concat(String(e.reason?.name||e.reason));});window.addEventListener('error',e=>{window.__editUnhandled=(window.__editUnhandled||[]).concat(e.message);});`);
    const prefs = win.webContents.getLastWebPreferences();
    check('production-sandbox', prefs.sandbox && prefs.contextIsolation && prefs.webSecurity && !prefs.nodeIntegration && !app.commandLine.hasSwitch('no-sandbox'));
    await poll(`document.querySelector('#navNew')&&document.querySelector('#projects .pj-select')`, 'app-ready');
    if (phase === 'faults') {
      const a = await newChat('A_ORIGINAL'), b = await newChat('B_ORIGINAL'), c = await newChat('C_ORIGINAL');
      await control({ hold: ['B_HOLD', 'C_HOLD'] });
      await focus(b.id); await send('B_HOLD'); await focus(c.id); await send('C_HOLD');
      await until(async () => { const r = await control({}); return r.held.includes('B_HOLD') && r.held.includes('C_HOLD'); }, 'parallel-model-barriers');
      await focus(a.id); wire('hold-nav', a.owner); await open('KEEP_DRAFT_AFTER_FAILED_CLEANUP');
      const launch = hooks().findLast(x => x.sessionId === a.owner.sessionId && x.promptDir);
      if (!launch?.promptDir || !path.resolve(launch.promptDir).startsWith(path.join(world, 'tmp') + path.sep)) throw Error('missing-isolated-A-prompt-directory');
      const blocker = path.join(launch.promptDir, 'acceptance-cleanup-blocker'); fs.writeFileSync(blocker, 'fixture');
      await submit();
      await until(() => hooks().some(x => x.kind === 'hold-nav' && x.sessionId === a.owner.sessionId), 'real-navigation-hook');
      await poll(`document.querySelector('#runtimeView .message-edit-recover:not(:disabled)')`, 'unknown-navigation', 65000);
      const p = await pending(); check('held-navigation-has-single-recovery-handle', !!p?.requestId);
      /* 通过编辑器自己的恢复按钮触发首次清理失败，走真实 UI 路径。 */
      await read(`document.querySelector('#runtimeView .message-edit-recover')?.click()`);
      const first = await until(async () => {
        const s = await api({ action: 'edit-status', owner: a.owner, requestId: p.requestId });
        return s.cleanupState === 'failed' ? s : null;
      }, 'cleanup-failure', 65000);
      check('cleanup-first-failure-is-explicit', first.result?.code === 'cleanup_pending', first);
      const blocked = await api({ action: 'resume', conversationId: a.id });
      check('reopen-before-cleanup-is-rejected', blocked.ok === false && ['cleanup_pending', 'workspace_in_use'].includes(blocked.code), blocked);
      const snap = await api();
      check('B-and-C-still-running-with-original-owners', [b, c].every(x => snap.items.find(r => r.conversationId === x.id)?.owner?.runtimeId === x.owner.runtimeId && snap.items.find(r => r.conversationId === x.id)?.activity === 'running'));
      await shot('cleanup-failed-protected');
      /* 旧时间线已卸载；清理重试入口必须仍在，并且复用同一 requestId。 */
      check('cleanup-failure-keeps-retry-entry', await poll(`[...document.querySelectorAll('.ui4-feedback-toast-action')].some(b=>b.textContent==='重试清理'&&!b.disabled)`, 'cleanup-retry-entry'));
      fs.unlinkSync(blocker);
      await read(`(()=>{const f=window.fetch;window.__recoverCalls=[];window.fetch=async(...a)=>{const r=await f(...a);try{const u=String(a[0]);if(u.includes('/api/runtime-sessions')&&String(a[1]?.body||'').includes('edit-recover')){const c=r.clone();window.__recoverCalls.push(await c.json());}}catch{}return r;};})()`);
      await read(`[...document.querySelectorAll('.ui4-feedback-toast-action')].find(b=>b.textContent==='重试清理').click()`);
      /* The retry itself must retain the draft: this is the only UI entry once
       * the old timeline is unmounted. */
      const afterToast = await until(async () => {
        const record = await pending();
        return record?.draft === true ? record : null;
      }, 'toast-retry-retains-draft', 65000).catch(async error => {
        throw Error(error.message + ' ' + JSON.stringify({ calls: await read(`window.__recoverCalls`), record: await pending() }));
      });
      const recovered = await Promise.all([api({ action: 'edit-recover', owner: a.owner, requestId: p.requestId }), api({ action: 'edit-recover', owner: a.owner, requestId: p.requestId })]);
      check('duplicate-recovery-confirms-partial-cleanup-once', recovered.every(r => r.cleanupState === 'completed' && r.result?.isolated === true), { recovered, afterToast });
      wire('normal'); await control({ release: ['B_HOLD', 'C_HOLD'] });
      await focus(b.id); await answer('B_HOLD'); await idle(b.id); await focus(c.id); await answer('C_HOLD'); await idle(c.id);
      check('B-C-complete-after-A-isolation', true);
      await api({ action: 'resume', conversationId: a.id }); a.owner = await ready(a.id); await focus(a.id); await idle(a.id);
      const beforeReopen = await pending();
      await open();
      const draftFacts = { beforeReopen, afterRetry: await pending(), afterReopen: await pending(), value: await read(`document.querySelector('#runtimeView .message-edit-input').value`), expected: await read(`import('./ui/message-edit.js').then(m=>m.activeMessageEditor()?.expected())`), originalVisible: await read(`document.querySelector('#runtimeView .rtc-output').textContent.includes('A_ORIGINAL')`) };
      check('authoritative-history-and-draft-survive-isolation', draftFacts.value === 'KEEP_DRAFT_AFTER_FAILED_CLEANUP' && draftFacts.originalVisible, draftFacts);
      await read(`document.querySelector('#runtimeView .message-edit-cancel').click()`);
      wire('delay-prompt', a.owner, 'ACCEPTED_AFTER_LATE_REPLY'); await open('ACCEPTED_AFTER_LATE_REPLY'); await submit();
      await until(() => hooks().some(x => x.kind === 'delay-prompt' && x.sessionId === a.owner.sessionId), 'real-prompt-hook');
      await poll(`document.querySelector('#runtimeView .message-edit-recover:not(:disabled)')`, 'prompt-timeout-protected', 65000);
      check('late-prompt-has-recovery-handle-before-acceptance', !!(await pending())?.requestId);
      wire('normal'); await answer('ACCEPTED_AFTER_LATE_REPLY');
      // Status is a read-only reconciliation, without any recovery command or resend.
      const late = await pending();
      await until(async () => (await api({ action: 'edit-status', owner: a.owner, requestId: late.requestId })).state === 'accepted', 'late-acceptance');
      await read(`document.querySelector('#runtimeView .message-edit-recover')?.click()`);
      await poll(`document.querySelector('#runtimeView .message-edit-input')===null`, 'late-editor-closed'); await idle(a.id);
      const history = await api({ action: 'read', owner: a.owner, command: { type: 'get_messages' } });
      const users = history.data.messages.filter(e => e.role === 'user' && JSON.stringify(e.content).includes('ACCEPTED_AFTER_LATE_REPLY'));
      const lateRequests = (await control({})).requests.filter(r => r.marker === 'ACCEPTED_AFTER_LATE_REPLY').length;
      check('late-real-prompt-reply-never-resends-or-rolls-back', users.length === 1 && lateRequests === 1, { matchingUserMessages: users.length, modelRequests: lateRequests });
      wire('hold-nav', a.owner); await open('RESTART_PRESERVED_DRAFT'); await submit();
      await poll(`document.querySelector('#runtimeView .message-edit-recover:not(:disabled)')`, 'before-restart', 65000);
      const restartPending = await pending();
      fs.writeFileSync(path.join(world, 'restart-pending.json'), JSON.stringify({ id: a.id, requestId: restartPending.requestId, sessionId: a.owner.sessionId }));
      await shot('unresolved-before-restart');
    } else if (phase === 'restart') {
      wire('normal'); const p = JSON.parse(fs.readFileSync(path.join(world, 'restart-pending.json')));
      await focus(p.id); await api({ action: 'resume', conversationId: p.id }); const owner = await ready(p.id); await idle(p.id); await open();
      check('application-restart-keeps-draft-without-replaying', await read(`document.querySelector('#runtimeView .message-edit-input').value==='RESTART_PRESERVED_DRAFT'`));
      check('restart-reloads-same-native-session', owner.sessionId === p.sessionId);
      await submit(); await answer('RESTART_PRESERVED_DRAFT');
      await poll(`document.querySelector('#runtimeView .message-edit-input')===null`, 'restart-edit'); await idle(p.id);
      const h = await api({ action: 'read', owner, command: { type: 'get_messages' } });
      const restartUsers = h.data.messages.filter(e => e.role === 'user' && JSON.stringify(e.content).includes('RESTART_PRESERVED_DRAFT')).length;
      const restartRequests = (await control({})).requests.filter(r => r.marker === 'RESTART_PRESERVED_DRAFT').length;
      check('edit-after-restart-accepted-exactly-once', restartUsers === 1 && restartRequests === 1, { matchingUserMessages: restartUsers, modelRequests: restartRequests });
      await shot('draft-recovered-after-restart');
    }
    check('zero-unhandled-renderer-errors', report.rendererErrors.length === 0 && await read(`(window.__editUnhandled||[]).length`) === 0, { consoleErrors: report.rendererErrors.length });
    report.completed = true; save(); app.quit();
  } catch (error) {
    report.failure = error.stack;
    try { report.runtimeSnapshot = await api(); } catch { report.snapshotUnavailable = true; }
    save(); console.error(error.stack); app.exit(1);
  }
}

async function launcher() {
  if (process.env.PI_GUI_EDIT_RECOVERY_ELECTRON !== '1') throw Error('Set PI_GUI_EDIT_RECOVERY_ELECTRON=1 for this opt-in real-Pi acceptance');
  if (process.platform !== 'win32') throw Error('Windows acceptance only');
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-edit-recovery-')); console.log('WORLD=' + world);
  for (const dir of ['home', 'appdata', 'localappdata', 'profile', 'tmp', 'agent/extensions', 'data', 'runtime', 'logs', 'evidence', 'project']) fs.mkdirSync(path.join(world, dir), { recursive: true });
  fs.writeFileSync(path.join(world, 'agent/extensions/acceptance-faults.js'), extensionSource);
  const project = path.join(world, 'project'); fs.writeFileSync(path.join(project, 'README.md'), '# Isolated edit recovery acceptance\n');
  fs.mkdirSync(path.join(project, '.pi-gui'));
  fs.writeFileSync(path.join(project, '.pi-gui/config.json'), JSON.stringify({ version: 2, instructions: 'Use the isolated loopback acceptance model.' }));
  fs.writeFileSync(path.join(world, 'data/projects.json'), JSON.stringify({ active: project, items: [{ path: project, name: '编辑事务恢复验收' }] }));
  fs.writeFileSync(path.join(world, 'data/session-title-settings.json'), JSON.stringify({ version: 1, autoEnabled: false, revision: 1, enabledAt: new Date().toISOString() }));
  const held = new Map(), requests = []; let holds = new Set();
  const model = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    if (req.url === '/control') {
      const c = JSON.parse(raw || '{}'); if (c.hold) holds = new Set(c.hold);
      for (const name of c.release || []) held.get(name)?.();
      res.end(JSON.stringify({ held: [...held.keys()], requests: requests.map(r => ({ marker: r.marker, closed: r.closed })) })); return;
    }
    const body = JSON.parse(raw), user = body.messages.findLast(m => m.role === 'user');
    const text = typeof user?.content === 'string' ? user.content : user?.content?.filter(p => p.type === 'text').map(p => p.text).join('\n') || '';
    const fact = { marker: text, closed: false }; requests.push(fact); res.on('close', () => { fact.closed = true; });
    if (holds.has(text)) await new Promise(resolve => {
      held.set(text, () => { held.delete(text); resolve(); }); res.once('close', () => { held.delete(text); resolve(); });
    });
    if (res.destroyed) return;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ id: 'acc-' + requests.length, object: 'chat.completion.chunk', created: 1, model: 'edit-model', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.write(frame({ role: 'assistant', content: 'REPLY:' + text })); res.write(frame({}, 'stop')); res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve)); const modelOrigin = 'http://127.0.0.1:' + model.address().port;
  fs.writeFileSync(path.join(world, 'agent/models.json'), JSON.stringify({ providers: { 'edit-acc': { baseUrl: modelOrigin + '/v1', api: 'openai-completions', apiKey: 'fixture-unused', models: [{ id: 'edit-model', name: 'Edit acceptance', reasoning: true, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096, compat: { supportsDeveloperRole: false, supportsStore: false } }] } } }));
  fs.writeFileSync(path.join(world, 'agent/settings.json'), JSON.stringify({ defaultProvider: 'edit-acc', defaultModel: 'edit-model', defaultThinkingLevel: 'low', retry: { enabled: false, maxRetries: 0 } }));
  const packageRoot = process.env.EDIT_ACC_PI_PACKAGE || path.join(process.env.APPDATA, 'npm/node_modules/@earendil-works/pi-coding-agent');
  const piManifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  const piCli = path.join(packageRoot, typeof piManifest.bin === 'string' ? piManifest.bin : piManifest.bin.pi);
  const piBin = process.env.EDIT_ACC_PI_BIN || path.resolve(packageRoot, '../../../pi.cmd');
  if (!fs.statSync(piBin).isFile()) throw Error('missing-real-pi-command');
  const copy = path.join(world, 'app'); fs.cpSync(path.join(ROOT, 'dist-app/Pi GUI-win32-x64'), copy, { recursive: true });
  const appDir = path.join(copy, 'resources/app'), hashes = {};
  for (const [source, target] of [['public/ui/message-edit.js', 'public/ui/message-edit.js'], ['electron/main.cjs', 'main.cjs']]) {
    if (sha(path.join(ROOT, source)) !== sha(path.join(appDir, target))) throw Error('stale-package:' + source);
    hashes[source] = sha(path.join(appDir, target));
  }
  hashes.backend = sha(path.join(appDir, 'server.cjs')); hashes.guardian = sha(path.join(appDir, 'extensions/pi-gui-process/runtime-child.cjs'));
  fs.writeFileSync(path.join(world, 'evidence/manifest.json'), JSON.stringify({ piVersion: piManifest.version, piEntrySha256: sha(piCli), hashes, faults: ['public session_before_tree Promise barrier', 'public before_agent_start Promise barrier', 'non-empty isolated prompt resource'], scope: 'isolated TEMP only' }, null, 2));
  const manifest = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')), main = path.join(appDir, manifest.main);
  manifest.main = 'edit-acc-observer.cjs'; fs.writeFileSync(path.join(appDir, manifest.main), 'require(' + JSON.stringify(__filename) + ');\n'); fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(manifest));
  const sock = net.createServer(); await new Promise(resolve => sock.listen(0, '127.0.0.1', resolve)); const port = sock.address().port; await new Promise(resolve => sock.close(resolve));
  const env = { ...process.env, HOME: path.join(world, 'home'), USERPROFILE: path.join(world, 'home'), APPDATA: path.join(world, 'appdata'), LOCALAPPDATA: path.join(world, 'localappdata'), TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'), PI_GUI_DATA: path.join(world, 'data'), PI_GUI_RUNTIME_DIR: path.join(world, 'runtime'), PI_CODING_AGENT_DIR: path.join(world, 'agent'), PI_GUI_LOG_DIR: path.join(world, 'logs'), PI_BIN: piBin, PI_CWD: project, PI_OFFLINE: '1', PI_TELEMETRY: '0', EDIT_ACC_WORLD: world, EDIT_ACC_APP_MAIN: main, EDIT_ACC_MODEL: modelOrigin, PORT: String(port) };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'PI_PROVIDER', 'PI_MODEL', 'PI_THINKING', 'PI_THINKING_LEVEL']) delete env[key];
  try {
    for (const phase of ['faults', 'restart']) {
      const child = spawn(path.join(copy, 'Pi GUI.exe'), ['--disable-background-networking', '--user-data-dir=' + path.join(world, 'profile')], { cwd: world, env: { ...env, EDIT_ACC_PHASE: phase }, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
      const code = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(Error('phase deadline')); }, 300000);
        child.once('exit', value => { clearTimeout(timer); resolve(value); }); child.once('error', reject);
      });
      if (code !== 0) throw Error('phase-failed:' + phase + ':' + code);
    }
    fs.writeFileSync(path.join(world, 'evidence/model-summary.json'), JSON.stringify({ requests, total: requests.length }, null, 2));
    console.log('EDIT_RECOVERY_REAL_ACCEPTANCE_PASSED');
  } finally {
    for (const release of held.values()) release(); model.closeAllConnections(); model.close();
  }
}
if (process.versions.electron && process.env.EDIT_ACC_PHASE) observer();
else launcher().catch(error => { console.error(error.stack); process.exitCode = 1; });
