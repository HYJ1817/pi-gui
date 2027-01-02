'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createExternalProfile, cliLaunch } = require('../server/agents/external-profile.js');
const { createAdapterInteractive, cliEvents } = require('../server/agents/interactive-adapter.js');
const { hash } = require('../server/agents/pi-interactive-scope.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');
const { INTERNAL_ENV_KEYS } = require('../server/child-env.js');

test('native CLI environments exclude private host capabilities and preserve native account settings', () => {
  const privateKeys = [...INTERNAL_ENV_KEYS, 'CODEX_APP_TOOLS_PIPE_PATH', 'CODEX_THREAD_ID', 'BROWSER_USE_ACCESS_PIPE_PATH']
    .flatMap(key => [key, key.toLowerCase()]);
  const proxy = 'http://pi-gui:pi-proxy-token-' + 'a'.repeat(64) + '@127.0.0.1:12345';
  const env = { ...Object.fromEntries(privateKeys.map(key => [key, 'PRIVATE'])),
    HTTP_PROXY: proxy, https_proxy: proxy, ALL_PROXY: proxy,
    HOME: 'native-home', ANTHROPIC_API_KEY: 'native-claude', GEMINI_API_KEY: 'native-gemini',
    OPENAI_API_KEY: 'native-openai', ANTHROPIC_BASE_URL: 'https://native.example.test',
    PI_GUI_CLAUDE_API_KEY: 'dedicated-review', pi_gui_gemini_api_key: 'dedicated-review' };
  for (const agent of ['claude', 'gemini', 'opencode']) {
    const spec = cliLaunch({ agent, fullAccess: true, env, entry: { command: 'fixture', args: [] },
      model: agent === 'opencode' ? 'openai/native' : 'native/default', apiKey: 'dedicated-review' });
    for (const output of [spec.env, spec.child]) {
      for (const key of [...privateKeys, 'HTTP_PROXY', 'https_proxy', 'ALL_PROXY',
        'PI_GUI_CLAUDE_API_KEY', 'pi_gui_gemini_api_key']) assert.equal(output[key], undefined, agent + ': ' + key);
      for (const key of ['HOME', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_BASE_URL']) {
        assert.equal(output[key], env[key], agent + ': ' + key);
      }
    }
    const ordinary = cliLaunch({ agent, fullAccess: true, entry: { command: 'fixture', args: [] },
      model: 'native/default', env: { HTTP_PROXY: 'http://proxy.example.test:8080' } });
    assert.equal(ordinary.child.HTTP_PROXY, 'http://proxy.example.test:8080');
  }
});

function setup(agent, options = {}) {
  const temp = testTemp('pi-native-' + agent + '-');
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(temp, 'project-')));
  const home = path.join(temp, 'native-home');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(cwd, 'instructions.txt'), 'native project');
  fs.writeFileSync(path.join(home, 'native-settings'), 'configured login, skills and MCP');
  const entryPath = path.join(temp, 'cli.cjs');
  fs.writeFileSync(entryPath, `
    const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
    const args = process.argv.slice(2), agent = process.env.FIXTURE_AGENT;
    assert.equal(fs.readFileSync('instructions.txt', 'utf8'), 'native project');
    assert.equal(fs.readFileSync(path.join(process.env.HOME, 'native-settings'), 'utf8'), 'configured login, skills and MCP');
    assert.equal(process.env.PI_GUI_TOKEN, undefined);
    assert.equal(process.env.PI_GUI_GEMINI_API_KEY, undefined);
    const resumed = args.includes('--resume') || args.includes('--session');
    const requested = args[args.indexOf(agent === 'opencode' ? '--session' : '--resume') + 1];
    const session = resumed ? requested : 'native-owned-session';
    const model = args[args.indexOf('--model') + 1];
    if (agent === 'claude') {
      assert(args.includes('--dangerously-skip-permissions'));
      assert(!args.includes('--bare') && !args.includes('--tools') && !args.includes('--no-session-persistence'));
    } else if (agent === 'gemini') {
      assert(args.includes('yolo') && args.includes('--skip-trust') && args.includes('--sandbox=false'));
      assert(!args.includes('--policy'));
    } else {
      assert(args.includes('--dangerously-skip-permissions'));
      assert(!args.includes('--pure'));
      assert.equal(process.env.OPENCODE_DISABLE_PROJECT_CONFIG, undefined);
      assert.equal(process.env.OPENCODE_DISABLE_DEFAULT_PLUGINS, undefined);
    }
    let prompt = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', text => prompt += text);
    process.stdin.once('end', () => {
      const send = frame => console.log(JSON.stringify(frame));
      const actual = prompt === 'wrong-session' ? 'somebody-elses-session' : session;
      if (agent === 'claude') send({type:'system',subtype:'init',session_id:actual,model,tools:['Read','Edit','Bash','mcp__fixture']});
      else if (agent === 'gemini') {
        send({type:'init',session_id:actual,model});
        send({type:'message',role:'user',content:prompt});
      } else send({type:'step_start',sessionID:actual,part:{type:'step-start'}});
      if (prompt === 'cancel') {
        const child = require('node:child_process').spawn(process.execPath, ['-e',
          'setInterval(()=>require("node:fs").appendFileSync(process.argv[1],"x"),20)',
          path.join(process.cwd(),'descendant.txt')], {stdio:'ignore'});
        send({type:'tool_use',session_id:actual,sessionID:actual,tool_name:'run_shell_command',parameters:{pid:child.pid}});
        return void setInterval(()=>{},5000);
      }
      const marker = path.join(process.cwd(), 'changes.txt');
      fs.appendFileSync(marker, (resumed ? 'resume ' : 'fresh ') + prompt + '\\n');
      const answer = resumed ? 'native history retained' : 'native tools completed';
      if (agent === 'claude') {
        send({type:'assistant',session_id:actual,message:{model,content:[{type:'tool_use',id:'tool-1',name:'Edit',input:{secret:'PRIVATE'}}]}});
        send({type:'user',session_id:actual,message:{role:'user',content:[{type:'tool_result',tool_use_id:'tool-1',content:'PRIVATE'}]}});
        send({type:'assistant',session_id:actual,message:{model,content:[{type:'text',text:answer}]}});
        send({type:'result',subtype:'success',session_id:actual,is_error:false,result:answer});
      } else if (agent === 'gemini') {
        send({type:'tool_use',tool_id:'tool-1',tool_name:'write_file',parameters:{content:'PRIVATE'}});
        send({type:'tool_result',tool_id:'tool-1',status:'success',output:'PRIVATE'});
        send({type:'message',role:'assistant',content:answer,delta:true});
        send({type:'result',status:'success'});
      } else {
        send({type:'tool_use',sessionID:actual,part:{type:'tool',tool:'write',state:{status:'completed',input:{content:'PRIVATE'}}}});
        send({type:'step_finish',sessionID:actual,part:{type:'step-finish',reason:'tool-calls'}});
        send({type:'step_start',sessionID:actual,part:{type:'step-start'}});
        send({type:'text',sessionID:actual,part:{type:'text',text:answer}});
        send({type:'step_finish',sessionID:actual,part:{type:'step-finish',reason:'stop'}});
      }
    });
  `);
  const env = { ...process.env, HOME: home, USERPROFILE: home, FIXTURE_AGENT: agent,
    PI_GUI_TOKEN: 'PRIVATE', PI_GUI_GEMINI_API_KEY: 'PRIVATE' };
  const entry = { command: process.execPath, args: [entryPath], version: agent === 'claude' ? '2.1.142' : 'fixture', identity: entryPath };
  const profile = (digest = hash('fixture')) => createExternalProfile({ temp, cwd, fullAccess: true, env, agent,
    model: agent === 'opencode' ? 'custom/model' : 'shared', digest, entry, permitted: () => true,
    createStorePermissions: () => ({ check: () => true }), ...options });
  return { temp, cwd, home, env, profile };
}

test('native profiles keep real project and native home, remain stable across turns, and dispose only their wrapper', () => {
  const f = setup('gemini');
  const first = f.profile(), second = f.profile(hash('other question'));
  try {
    assert.equal(first.cwd, f.cwd);
    assert.equal(first.fullAccess, true);
    assert.equal(first.identity, second.identity);
    assert.notEqual(first.root, second.root);
    const claimed = first.claim({ authorize: () => true });
    const { consumeExternalProfile } = require('../server/agents/external-profile.js');
    const spec = cliLaunch(consumeExternalProfile('gemini', claimed, f.cwd));
    assert.equal(spec.child.HOME, f.home);
    assert.equal(spec.child.PI_GUI_TOKEN, undefined);
    assert.equal(spec.child.PI_GUI_GEMINI_API_KEY, undefined);
    assert(!fs.existsSync(path.join(f.home, '.gemini', 'settings.json')));
  } finally {
    first.dispose();
    second.dispose();
  }
  assert.equal(fs.readFileSync(path.join(f.cwd, 'instructions.txt'), 'utf8'), 'native project');
  assert(fs.existsSync(f.home));
  assert(!fs.existsSync(first.root) && !fs.existsSync(second.root));
});

for (const agent of ['claude', 'gemini', 'opencode']) {
  test(agent + ' native default keeps CLI model configuration and passes native permission flags', () => {
    const f = setup(agent, { model: 'native/default' }), profile = f.profile();
    try {
      const { consumeExternalProfile } = require('../server/agents/external-profile.js');
      const spec = cliLaunch(consumeExternalProfile(agent, profile.claim({ authorize: () => true }), f.cwd));
      assert(!spec.args.includes('--model'));
      assert.equal(spec.child.HOME, f.home);
      if (agent === 'gemini') assert.equal(spec.child.GEMINI_SANDBOX, 'false');
      assert(!spec.args.includes('--pure') && !spec.args.includes('--bare') && !spec.args.includes('--tools'));
    } finally { profile.dispose(); }
  });

  test(agent + ' uses project tools and native settings, supports @/slash input, repeated turns and native resume', async t => {
    const f = setup(agent);
    const profile = f.profile();
    const events = [];
    const driver = createAdapterInteractive(agent, { cwd: profile.cwd, instanceId: agent, onEvent: e => events.push(e),
      profile: profile.claim({ authorize: () => true }) }, { supervisorFactory: createPiSupervisor, launchOwnedProcess });
    t.after(async () => { await driver.close(); profile.dispose(); });
    await driver.start({ model: profile.model });
    const answer = await driver.turn({ text: '/skill @instructions.txt' });
    assert.equal(answer.status, 'completed');
    assert.equal(answer.text, 'native tools completed');
    assert.equal(answer.nativeThreadId, 'native-owned-session');
    assert.equal((await driver.turn({ text: 'continue' })).text, 'native history retained');
    assert(!JSON.stringify(events).includes('PRIVATE'));
    assert.match(fs.readFileSync(path.join(f.cwd, 'changes.txt'), 'utf8'), /^fresh \/skill @instructions.txt\nresume continue\n$/);
    await driver.close();
    const resumed = f.profile();
    const again = createAdapterInteractive(agent, { cwd: resumed.cwd, instanceId: 'resumed',
      profile: resumed.claim({ authorize: () => true, resumeThreadId: answer.nativeThreadId }) },
    { supervisorFactory: createPiSupervisor, launchOwnedProcess });
    try {
      await again.start({ model: resumed.model, threadId: answer.nativeThreadId });
      assert.equal((await again.turn({ text: 'next question' })).text, 'native history retained');
    } finally { await again.close(); resumed.dispose(); }
  });

  test(agent + ' rejects native session substitution', async t => {
    const f = setup(agent), profile = f.profile();
    const driver = createAdapterInteractive(agent, { cwd: profile.cwd, instanceId: 'substitution',
      profile: profile.claim({ authorize: () => true, resumeThreadId: 'native-owned-session' }) },
    { supervisorFactory: createPiSupervisor, launchOwnedProcess });
    t.after(async () => { await driver.close(); profile.dispose(); });
    await driver.start({ model: profile.model, threadId: 'native-owned-session' });
    await assert.rejects(driver.turn({ text: 'wrong-session' }), { acceptance: 'unknown' });
  });
}

test('native tool loops preserve multi-step Claude text and accept OpenCode nonfinal steps', () => {
  const gemini = cliEvents('gemini', 'shared', () => {}, 'fixture', { fullAccess: true });
  for (const frame of [{ type: 'init', session_id: 'native', model: 'shared' },
    { type: 'message', role: 'user' }, { type: 'tool_use', tool_name: 'write_file' },
    { type: 'tool_result', tool_id: 'call', status: 'success' },
    { type: 'message', role: 'assistant', delta: true, content: 'done' }, { type: 'result', status: 'success' }]) {
    gemini.line(JSON.stringify(frame));
  }
  assert.equal(gemini.finish(0, false).nativeThreadId, 'native');
  const claude = cliEvents('claude', 'shared', () => {}, '2.1.142', { fullAccess: true });
  for (const frame of [
    { type: 'system', subtype: 'init', session_id: 'native', model: 'shared', tools: ['Bash'] },
    { type: 'assistant', session_id: 'native', message: { model: 'shared', content: [
      { type: 'text', text: 'checking ' }, { type: 'tool_use', name: 'Bash', input: {} }] } },
    { type: 'user', session_id: 'native', message: { content: [{ type: 'tool_result', content: 'PRIVATE' }] } },
    { type: 'assistant', session_id: 'native', message: { model: 'shared', content: [{ type: 'text', text: 'done' }] } },
    { type: 'result', session_id: 'native', subtype: 'success', is_error: false, result: 'done' },
  ]) claude.line(JSON.stringify(frame));
  claude.line(JSON.stringify({ type: 'prompt_suggestion', session_id: 'native', suggestion: 'PRIVATE' }));
  claude.line(JSON.stringify({ type: 'system', session_id: 'native', subtype: 'task_notification', text: 'PRIVATE' }));
  assert.equal(claude.finish(0, false).text, 'checking done');
});

test('native project replacement revokes admission without deleting either project directory', () => {
  const f = setup('gemini'), profile = f.profile();
  const original = path.join(f.temp, 'original-project');
  fs.renameSync(f.cwd, original);
  fs.mkdirSync(f.cwd);
  fs.writeFileSync(path.join(f.cwd, 'replacement.txt'), 'keep');
  assert.throws(() => profile.claim({ authorize: () => true }), { code: 'profile_changed' });
  const receipt = profile.dispose();
  assert.equal(receipt.workspacePreserved, true);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'replacement.txt'), 'utf8'), 'keep');
  assert.equal(fs.readFileSync(path.join(original, 'instructions.txt'), 'utf8'), 'native project');
});

test('native default model is established by init and cannot drift during the same session', () => {
  const events = cliEvents('claude', 'native/default', () => {}, null, { fullAccess: true });
  events.line(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'native',
    model: 'native-configured-model', claude_code_version: '3.0.0', tools: ['Bash'] }));
  assert.throws(() => events.line(JSON.stringify({ type: 'assistant', session_id: 'native',
    message: { model: 'changed-model', content: [{ type: 'text', text: 'wrong' }] } })), { code: 'binding_mismatch' });
});

test('native tool-only success is complete without invented assistant text', () => {
  for (const agent of ['claude', 'gemini', 'opencode']) {
    const events = cliEvents(agent, 'shared', () => {}, 'fixture', { fullAccess: true });
    const frames = agent === 'claude' ? [
      { type: 'system', subtype: 'init', session_id: 'native', model: 'shared', tools: ['Bash'] },
      { type: 'assistant', session_id: 'native', message: { model: 'shared',
        content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: {} }] } },
      { type: 'user', session_id: 'native', message: { content: [{ type: 'tool_result', content: 'PRIVATE' }] } },
      { type: 'result', session_id: 'native', subtype: 'success', is_error: false, result: '' },
    ] : agent === 'gemini' ? [
      { type: 'init', session_id: 'native', model: 'shared' },
      { type: 'message', role: 'user' }, { type: 'tool_use', tool_name: 'write_file' },
      { type: 'tool_result', tool_id: 'call', status: 'success' }, { type: 'result', status: 'success' },
    ] : [
      { type: 'step_start', sessionID: 'native', part: { type: 'step-start' } },
      { type: 'tool_use', sessionID: 'native', part: { type: 'tool', state: { status: 'completed' } } },
      { type: 'step_finish', sessionID: 'native', part: { type: 'step-finish', reason: 'stop' } },
    ];
    frames.forEach(frame => events.line(JSON.stringify(frame)));
    assert.deepEqual(events.finish(0, false), { status: 'completed', text: '', nativeThreadId: 'native' });
  }
});

test('native interrupt closes the CLI tool descendant tree before confirmed disposal', async t => {
  const f = setup('gemini'), profile = f.profile();
  let accepted;
  const ready = new Promise(resolve => { accepted = resolve; });
  const driver = createAdapterInteractive('gemini', { cwd: profile.cwd, instanceId: 'interrupt',
    onEvent: e => { if (e.type === 'accepted') accepted(); },
    profile: profile.claim({ authorize: () => true }) }, { supervisorFactory: createPiSupervisor, launchOwnedProcess });
  t.after(async () => { await driver.close(); profile.dispose(); });
  await driver.start({ model: profile.model });
  const pending = driver.turn({ text: 'cancel' });
  await ready;
  const marker = path.join(f.cwd, 'descendant.txt');
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert(fs.existsSync(marker));
  const receipt = await driver.interrupt();
  assert.equal(receipt.status, 'interrupted');
  assert.equal((await pending).status, 'interrupted');
  assert.equal((await driver.close()).cleanup, 'confirmed');
  const after = fs.readFileSync(marker, 'utf8');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(fs.readFileSync(marker, 'utf8'), after);
});
