/* TEMP-only dual entry: fake Pi RPC, or an observer around production main. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
if (process.argv.includes('--version')) { console.log('1.7.0'); process.exit(0); }
if (process.argv.includes('--mode')) void fakePi().catch(() => process.exit(31));
else void desktop().catch(error => { console.error(error.message); process.exitCode = 1; });

async function fakePi() {
  const arg = name => { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; };
  const cwd = process.cwd(), resumed = arg('--session'), directory = arg('--session-dir') || path.join(process.env.PI_CODING_AGENT_DIR, 'sessions', '--' + cwd.replace(/[\\/:]/g, '-') + '--'); fs.mkdirSync(directory, { recursive: true });
  const native = resumed ? JSON.parse(fs.readFileSync(resumed, 'utf8').split('\n')[0]).id : crypto.randomUUID();
  const file = resumed || path.join(directory, new Date().toISOString().replace(/[:.]/g, '-') + '_' + native + '.jsonl');
  const entries = resumed ? fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).map(line => JSON.parse(line)) : [];
  let leafId = entries.at(-1)?.id || null, streaming = false, turn = 0;
  const hooks = new Map(), tools = new Map(), ctx = { cwd, sessionManager: { getSessionId: () => native, getLeafId: () => leafId, getBranch: () => entries } };
  const send = value => process.stdout.write(JSON.stringify(value) + '\n');
  const response = (command, data = {}) => send({ type: 'response', id: command.id, command: command.type, success: true, data });
  const api = { on(name, handler) { const list = hooks.get(name) || []; list.push(handler); hooks.set(name, list); }, registerTool(tool) { tools.set(tool.name, tool); }, getAllTools: () => [] };
  const notify = async (name, event = {}) => { for (const fn of hooks.get(name) || []) await fn(event, ctx); };
  for (let index = 0; index < process.argv.length - 1; index++) {
    if (process.argv[index] !== '--extension' || !/pi-gui-tool-guard[\\/]/.test(process.argv[index + 1])) continue;
    const extension = await import(require('node:url').pathToFileURL(process.argv[++index]).href); extension.default(api);
  }
  await notify('session_start');
  const append = message => {
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: native, cwd, timestamp: new Date().toISOString() }) + '\n');
    const entry = { type: 'message', id: crypto.randomUUID(), parentId: leafId, timestamp: new Date().toISOString(), message }; entries.push(entry); leafId = entry.id; fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  };
  let model = { provider: 'fixture', id: 'empty-session-fixture', name: 'Offline fixture', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096 };
  const models = [model, { ...model, id: 'empty-session-alternate', name: 'Offline alternate' }];
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => { void (async () => {
    const command = JSON.parse(line);
    if (['prompt', 'steer', 'follow_up'].includes(command.type)) {
      const current = ++turn; streaming = true;
      const user = { role: 'user', content: [{ type: 'text', text: command.message }], timestamp: Date.now() };
      append(user); response(command, { disposition: 'started' }); send({ type: 'agent_start' }); send({ type: 'message_start', message: user }); send({ type: 'message_end', message: user });
      await new Promise(resolve => setTimeout(resolve, 60)); if (current !== turn) return;
      const assistant = { role: 'assistant', content: [{ type: 'text', text: 'EMPTY_SESSION_REPLY ' + command.message }], timestamp: Date.now(), api: 'openai-completions', provider: model.provider, model: model.id, stopReason: 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      send({ type: 'message_start', message: { ...assistant, content: [] } }); send({ type: 'message_update', message: assistant, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: assistant.content[0].text, partial: assistant } }); append(assistant);
      send({ type: 'message_end', message: assistant }); streaming = false; send({ type: 'agent_end', messages: [assistant] }); await notify('agent_settled'); send({ type: 'agent_settled', generationResult: { outcome: 'success', hasVisibleOutput: true } }); return;
    }
    if (command.type === 'get_state') return response(command, { sessionId: native, sessionFile: file, isStreaming: streaming, isCompacting: false, messageCount: entries.filter(entry => entry.type === 'message').length, pendingMessageCount: 0, model, thinkingLevel: 'off' });
    if (command.type === 'get_entries') return response(command, { entries, leafId });
    if (command.type === 'get_messages') return response(command, { messages: entries.filter(entry => entry.type === 'message').map(entry => entry.message) });
    if (command.type === 'get_available_models') return response(command, { models });
    if (command.type === 'set_model') {
      const next = models.find(row => row.provider === command.provider && row.id === command.modelId);
      if (!next) throw Error('unexpected_model');
      model = next;
      return response(command, model);
    }
    if (command.type === 'get_available_thinking_levels') return response(command, { levels: [] });
    if (command.type === 'get_commands') return response(command, { commands: [] });
    if (command.type === 'abort') { ++turn; streaming = false; send({ type: 'agent_settled', aborted: true }); }
    response(command);
  })().catch(() => process.exit(32)); });
}

async function desktop() {
  const { app, BrowserWindow } = require('electron');
  const world = process.env.EMPTY_SESSION_WORLD, ROOT = process.env.EMPTY_SESSION_ROOT, phase = process.env.EMPTY_SESSION_PHASE;
  if (!world || !path.basename(world).startsWith('pi-empty-session-') || !['prepare', 'restart'].includes(phase)) throw Error('invalid_fixture_world');
  const out = path.join(world, 'evidence'); app.setPath('userData', path.join(world, 'profile')); app.setPath('logs', path.join(world, 'logs'));
  require(path.join(ROOT, 'tests/fixtures/z4-offline-network.cjs')); require('node:module').syncBuiltinESMExports(); require(process.env.EMPTY_SESSION_APP_MAIN);
  const report = { phase, checks: [], shots: [], completed: false, layer: 'production Electron main/backend/preload/renderer plus fake Pi' };
  const save = () => fs.writeFileSync(path.join(out, phase + '.json'), JSON.stringify(report, null, 2));
  const check = (pass, name, details) => { report.checks.push({ name, pass: !!pass, ...(details === undefined ? {} : { details }) }); save(); console.log((pass ? 'PASS ' : 'FAIL ') + name); if (!pass) throw Error('check_failed:' + name); };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms)); let win, stage = 'startup';
  const until = async (fn, label, timeout = 30000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await sleep(75); } throw Error('timeout:' + label); };
  const read = source => win.webContents.executeJavaScript(source, true);
  const api = body => read(`fetch('/api/runtime-sessions',${JSON.stringify(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})}).then(r=>r.json())`);
  const selected = () => read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId||null`);
  const visible = selector => read(`!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`);
  const click = async selector => {
    await until(() => visible(selector), 'target:' + selector);
    const point = await read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`); win.focus(); win.webContents.focus();
    for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  };
  const focus = async id => { await click('.pj-sess[data-conversation-id=' + JSON.stringify(id) + '] .pj-sess-primary'); await until(async () => await selected() === id, 'selected'); };
  const type = async text => { await click('#runtimeView .rtc-composer textarea'); for (const event of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type: event, keyCode: 'A', modifiers: ['control'] }); await win.webContents.debugger.sendCommand('Input.insertText', { text }); };
  const manifest = () => { const file = path.join(world, 'data/conversations.json'); return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).items : []; };
  const workbench = process.env.EMPTY_SESSION_WORKBENCH === '1';
  // Runtime Registry now persists the GUI draft identity separately from
  // native Pi history. Check all three native references and the draft ID.
  const draftOnly = id => {
    const matches = manifest().filter(row => row.conversationId === id);
    return workbench ? matches.length === 1 && !!matches[0].requestId && matches[0].sessionId === null &&
      matches[0].sessionIdentity === null && matches[0].sessionLocator === null : matches.length === 0;
  };
  const emptyUI = async label => {
    let facts;
    const quiet = await until(async () => {
      facts = await read(`(()=>{const root=document.querySelector('#runtimeView');return {subagentPanelVisible:[...root.querySelectorAll('.native-subagent-tasks')].some(e=>e.getClientRects().length),truncatedBannerVisible:[...root.querySelectorAll('.rtc-state')].some(e=>e.getClientRects().length&&/仅显示最近输出/.test(e.textContent))};})()`);
      return !facts.subagentPanelVisible && !facts.truncatedBannerVisible;
    }, 'empty_history_readback', 4000).then(() => true, () => false);
    check(quiet, label, facts);
  };
  const shot = async (name, width, theme) => { win.setContentSize(width, 820); await read(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`); await sleep(200); const file = phase + '-' + name + '.png', image = await win.webContents.capturePage(); fs.writeFileSync(path.join(out, file), image.toPNG()); report.shots.push({ file, width, theme, pixels: image.getSize() }); save(); };
  const newSession = async (existing = null) => {
    const before = new Set((await api()).items.map(item => item.conversationId)); await click('#navNew'); let id;
    await until(async () => {
      id = await selected();
      return existing ? id === existing : id && !before.has(id);
    }, 'new_session_selected');
    await until(async () => {
      const item = (await api()).items.find(row => row.conversationId === id);
      return item?.projectDraft === true && item.provisional === true && item.lifecycle === 'dormant' && !item.owner;
    }, 'local_draft_without_runtime');
    await until(() => visible('#runtimeView .rtc-composer textarea:enabled'), 'ready_composer');
    await sleep(150); return id;
  };
  const deadline = setTimeout(() => { report.failure = { stage, code: 'overall_deadline' }; report.failed = 1; save(); app.exit(1); }, 150000); deadline.unref();
  try {
    await app.whenReady(); await until(() => { win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http://127.0.0.1:')); return !!win; }, 'production_window', 60000);
    if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve)); win.show(); win.focus(); win.webContents.debugger.attach('1.3');
    win.webContents.session.webRequest.onBeforeRequest((details, done) => { let allowed = false; try { const url = new URL(details.url); allowed = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || ['devtools:', 'data:', 'blob:', 'file:'].includes(url.protocol); } catch {} done({ cancel: !allowed }); });
    const preferences = win.webContents.getLastWebPreferences(); check(!app.commandLine.hasSwitch('no-sandbox') && preferences.sandbox && preferences.contextIsolation && !preferences.nodeIntegration, 'normal sandbox and isolated production renderer');
    await until(() => visible('#navNew'), 'sidebar_ready'); await until(() => selected(), 'initial_history_selected', 60000);
    if (phase === 'prepare') {
      stage = 'seeded-history'; await until(() => read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('EMPTY_SESSION_SEEDED_HISTORY')`), 'preserved_native_history', 60000);
      const initial = await selected(); check(!!initial, 'existing native history is selectable');
      stage = 'first-empty'; const first = await newSession(); await sleep(350); await emptyUI('new empty conversation has no subagent loading or truncated output banner'); check(draftOnly(first), 'opening without sending does not persist native history');
      await type('UNSENT_DRAFT_MARKER'); await focus(initial); await focus(first); check(await read(`document.querySelector('#runtimeView .rtc-composer textarea').value==='UNSENT_DRAFT_MARKER'`), 'unsent draft survives A to history to A navigation');
      await shot('empty-wide-dark', 1320, 'dark'); await shot('empty-narrow-light', 760, 'light'); win.setContentSize(1320, 820);
      stage = 'repeated-new';
      const repeated = await newSession(workbench ? null : first);
      await until(() => read(`document.activeElement===document.querySelector('#runtimeView .rtc-composer textarea')`), 'draft_focus');
      if (workbench) {
        const drafts = (await api()).items.filter(row => row.provisional);
        check(repeated !== first && drafts.length === 2 && drafts.every(row => !row.owner && !row.hasHistory)
          && draftOnly(first) && draftOnly(repeated) && await read('document.activeElement.value === ""'),
          'repeated New Chat creates a distinct blank draft without a native owner');
        await focus(first);
        check(await read(`document.querySelector('#runtimeView .rtc-composer textarea').value==='UNSENT_DRAFT_MARKER'`),
          'reopening the first draft retains its independent input');
      } else {
        check((await api()).items.filter(row => row.provisional).length === 1
          && await read(`document.activeElement===document.querySelector('#runtimeView .rtc-composer textarea')&&document.activeElement.value==='UNSENT_DRAFT_MARKER'`),
        'repeated New Chat focuses the same draft with its input and starts no runtime');
      }
      stage = 'first-send';
      await type('EMPTY_SESSION_FIRST_MESSAGE'); await click('#runtimeView .rtc-send:enabled'); await until(() => read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('EMPTY_SESSION_REPLY EMPTY_SESSION_FIRST_MESSAGE')`), 'first_message_reply', 60000);
      await until(() => manifest().some(row => row.conversationId === first && row.sessionLocator), 'first_message_persisted');
      check(manifest().filter(row => row.conversationId === first).length === 1, 'first valid send persists exactly one conversation');
      if (process.env.EMPTY_SESSION_WORKBENCH === '1') {
        stage = 'workbench';
        await click('#runtimeView .rtc-model-trigger');
        const menu = '#composerPopover ';
        await until(() => visible(menu + '[data-section="provider:fixture"]'), 'project_provider');
        if (process.env.EMPTY_SESSION_NATIVE_MENU === '1') {
          await until(() => visible(menu + '[data-section="agent:claude"]'), 'native_claude_menu');
          await click(menu + '[data-section="agent:claude"]');
          await until(() => visible(menu + '.ui3-model-item[data-model-id=opus]'), 'native_opus');
          await sleep(350);
          await click(menu + '.ui3-model-item[data-model-id=opus]');
          const max = menu + '.model-thinking:not([hidden]) .model-thinking-tick[data-level=max]';
          await until(() => visible(max), 'native_slider');
          check(await read(`!document.querySelector('#composerPopover [data-section="agent:pi"], #composerPopover .model-rail svg')
            && document.querySelector('#composerPopover .ui3-model-item[data-model-id=opus][aria-checked=true]')
            && /完整权限|Full access/.test(document.querySelector('#composerPopover .model-native-access')?.innerText)`),
            'native provider has full access, checked Opus model and no isolated Pi');
          await shot('native-menu', 1320, 'dark');
          const layout = require('./model-slider-layout.cjs');
          const initial = await read(layout);
          check(initial.fits && initial.level === 'default', 'original two columns and unobscured bottom slider', initial);
          await click(max);
          await until(() => read(`document.querySelector('#runtimeView .rtc-model-trigger .model-chip-badge:not([hidden])')?.textContent === 'max'`), 'native_selected');
          check(await selected() === first, 'choosing native Max keeps the current conversation');
          await click('#runtimeView .rtc-model-trigger');
          await until(() => read(`document.querySelector('#composerPopover').hidden`), 'native_close');
          await click('#runtimeView .rtc-model-trigger');
          await until(() => visible(max + '[aria-checked=true]'), 'native_effort_readback');
          await sleep(350);
          await shot('native-max', 1320, 'dark');
          const reopened = await read(layout);
          check(reopened.fits && reopened.level === 'max', 'reopened slider retains Max and all six labels fit', reopened);
        }
        await click(menu + '[data-section="provider:fixture"]');
        check(await read(`document.querySelector('#composerPopover').scrollWidth<=document.querySelector('#composerPopover').clientWidth+1`),
          'packaged model menu has no horizontal overflow');
        check(await read(`!document.querySelector('#codexChat, .ac-prompt, #composerPopover .ui3-model-item[data-agent]')`),
          'unavailable providers cannot be selected and no other editor opens');
        await shot('agent-catalog', 1320, 'light');
        await click(menu + '.ui3-model-item[data-model-id="empty-session-alternate"]');
        await until(() => read(`document.querySelector('#runtimeView .rtc-model-trigger').textContent.includes('Offline alternate')`), 'project_model_readback');
        check(await selected() === first, 'packaged Pi model change reads back the selected alternate model');
        // The Pi-only picker stays open for a subsequent thinking-level
        // change. Switching back from a native agent closes it immediately.
        if (await visible('#composerPopover')) await click('#runtimeView .rtc-model-trigger');
        await until(() => read(`document.querySelector('#composerPopover').hidden`), 'project_apply');
        await shot('project-agent', 1320, 'dark');
        await until(() => visible('#runtimeView .rtc-composer textarea:enabled'), 'back_to_runtime');
        check(await selected() === first, 'project model returns to the original runtime conversation');
      }
      stage = 'second-empty';
      const second = await newSession(); await emptyUI('a new draft after the first send remains quiet');
      check(draftOnly(second), 'another unsent draft remains free of native history after the first send');
      await type('UNSENT_DRAFT_RESTART');
      await focus(initial); await until(() => read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('EMPTY_SESSION_SEEDED_HISTORY')`), 'old_history_after_send'); check(true, 'existing history remains readable after first send');
      if (workbench) {
        check((await api()).items.some(row => row.conversationId === initial && !!row.nativeSessionId && row.hasHistory),
          'the original runtime still has its native session identity and history');
      } else check(!await visible('#runtimeView .rtc-model-trigger') && !await visible('#runtimeView .rtc-model-notice'), 'read-only history shows no active model or thinking read');
      await focus(first);
      await shot('sent-wide-light', 1320, 'light'); await shot('sent-narrow-dark', 760, 'dark'); fs.writeFileSync(path.join(world, 'acceptance-state.json'), JSON.stringify({ initial, unsent: second, sent: first }));
    } else {
      stage = 'restart'; const saved = JSON.parse(fs.readFileSync(path.join(world, 'acceptance-state.json'))), snapshot = await api(); check(workbench ? snapshot.items.some(item => item.conversationId === saved.unsent &&
        item.projectDraft && item.provisional && !item.owner && !item.hasHistory) && draftOnly(saved.unsent)
        : !snapshot.items.some(item => item.conversationId === saved.unsent), 'restart keeps unsent draft separate from native history'); check(snapshot.items.some(item => item.conversationId === saved.sent), 'restart restores the sent conversation');
      await focus(saved.sent); await until(() => read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('EMPTY_SESSION_REPLY EMPTY_SESSION_FIRST_MESSAGE')`), 'sent_history_recovered'); check(true, 'sent user and assistant history remains readable after restart');
      await focus(saved.initial); await until(() => read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('EMPTY_SESSION_SEEDED_HISTORY')`), 'original_history_recovered'); check(true, 'original native history survives the full restart'); await shot('restored-history-wide-dark', 1320, 'dark');
      const empty = await newSession(workbench ? saved.unsent : null); await emptyUI('the draft after restart remains quiet');
      check(draftOnly(empty), 'post-restart opening still does not persist native history');
      check(await read(`document.querySelector('#runtimeView .rtc-composer textarea').value==='UNSENT_DRAFT_RESTART'`), 'project draft text restores after restart without a native session');
      await shot('restored-empty-narrow-light', 760, 'light');
      stage = 'draft-model';
      if (workbench) await read(`(() => {
        const button = document.querySelector('#runtimeView .rtc-model-trigger');
        const events = window.draftPickerEvents = [];
        const record = name => { if (events.length < 32) events.push({ name, expanded: button.ariaExpanded === 'true',
          anchor: document.activeElement === button, inside: !!document.activeElement.closest('#composerPopover') }); };
        button.addEventListener('click', () => record('click'), true);
        new MutationObserver(() => record('expanded')).observe(button,{attributes:true,attributeFilter:['aria-expanded']});
        document.addEventListener('pi-gui:popover-close', () => record('close'), true);
        for (const name of ['focusin','resize','scroll','blur']) window.addEventListener(name, () => record(name), true);
        return true;
      })()`);
      await click('#runtimeView .rtc-models button:not([hidden]):enabled');
      if (workbench) {
        try {
          await until(() => visible('#runtimeView .rtc-model-trigger[aria-expanded="true"]'), 'draft_model_picker_open');
        } finally { report.picker = await read('window.draftPickerEvents'); }
        const current = (await api()).items.find(item => item.conversationId === empty);
        check(await selected() === empty && current?.projectDraft && current.provisional &&
          !current.owner && current.lifecycle === 'dormant' && !current.hasHistory && draftOnly(empty),
        'opening the model preview does not launch Pi or create a native session');
      } else {
        await until(async () => (await api()).items.some(item => item.conversationId === empty
          && item.owner?.sessionId && item.lifecycle === 'ready'), 'explicit_model_starts_original_draft');
        await until(() => visible('#runtimeView .rtc-model-trigger[aria-expanded="true"]'), 'explicit_model_picker_open');
        check(await selected() === empty && draftOnly(empty),
          'explicit model selection starts only the same draft and does not persist a conversation');
      }
    }
    report.completed = true;
  } catch (error) { report.failure = { stage, code: error.message, name: error.name }; console.error('Empty-session fixture failed: ' + error.message); if (win) try { await shot('failure', 1320, 'dark'); } catch {} }
  finally {
    clearTimeout(deadline); fs.writeFileSync(path.join(world, phase + '-cleanup-ready'), 'yes'); try { await until(() => fs.existsSync(path.join(world, phase + '-observed')), 'parent_process_observation', 15000); } catch { report.completed = false; }
    try { for (const item of (await api()).items || []) if (item.owner) check((await api({ action: 'close', owner: item.owner })).ok === true, 'owned runtime closes through production API'); } catch { report.completed = false; }
    report.failed = report.checks.filter(row => !row.pass).length || (report.failure ? 1 : 0); save(); console.log('Empty-session phase ' + phase + ': ' + report.checks.filter(row => row.pass).length + ' passed; ' + report.failed + ' failed'); app.quit(); setTimeout(() => app.exit(report.completed ? 0 : 1), 5000).unref();
  }
}
