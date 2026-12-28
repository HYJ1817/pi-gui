// Offline end-to-end regression: production registry -> guardian/RPC children ->
// bundled guard -> shared scheduler -> native-shaped persistence. Not a model test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
let passed = 0;
const check = async (name, run) => { await run(); passed++; console.log('PASS ' + name); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) {
  const deadline = Date.now() + 30000;
  while (!await fn()) { if (Date.now() >= deadline) throw Error('parallel_fixture_timeout'); await sleep(20); }
}
(async () => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createSessionToolScheduler } = await import('../server/session-tool-scheduler.js');
  const { assertSharedSessionTools } = await import('../server/ordinary-sessions.js');
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-parallel-integration-'));
  const pkg = path.join(world, 'node_modules/@earendil-works/pi-coding-agent');
  fs.mkdirSync(path.join(pkg, 'dist/core/extensions'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.6.0', bin: { pi: 'cli.cjs' } }));
  // Excerpts from the actual 1.6.0 .d.ts files, not invented top-level message shapes.
  fs.writeFileSync(path.join(pkg, 'dist/core/extensions/types.d.ts'), `
export interface ExtensionAPI {
  on(event: "session_start", handler: ExtensionHandler<SessionStartEvent>): () => void;
  on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): () => void;
  on(event: "tool_result", handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult>): () => void;
  on(event: "tool_execution_end", handler: ExtensionHandler<ToolExecutionEndEvent>): () => void;
  on(event: "agent_settled", handler: ExtensionHandler<AgentSettledEvent>): () => void;
  getAllTools(): ToolInfo[];
}
export interface ToolCallEventResult { block?: boolean; reason?: string; }
export type ExtensionHandler<E, R = undefined> = (event: E, ctx: ExtensionContext) => Promise<R | void> | R | void;
`);
  fs.writeFileSync(path.join(pkg, 'dist/core/session-manager.d.ts'), 'export declare class SessionManager { getSessionId(): string; }');
  const cli = path.join(pkg, 'cli.cjs');
  const guardUrl = pathToFileURL(path.join(__dirname, '../extensions/pi-gui-tool-guard/index.js')).href;
  fs.writeFileSync(cli, `const guardUrl=${JSON.stringify(guardUrl)};\n` + String.raw`
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const rl=require('node:readline').createInterface({input:process.stdin});
if(process.argv.includes('--fixture-fail-startup'))process.exit(24);
const arg=name=>{const index=process.argv.indexOf(name);return index<0?null:process.argv[index+1];};
const cwd=process.cwd(),resumed=arg('--session'),native=resumed?JSON.parse(fs.readFileSync(resumed,'utf8').split('\n')[0]).id:randomUUID();
const sessionDir=arg('--session-dir')||cwd;fs.mkdirSync(sessionDir,{recursive:true});
const file=resumed||path.join(sessionDir,new Date().toISOString().replace(/[:.]/g,'-')+'_'+native+'.jsonl'),hooks=new Map();
const ctx={cwd,sessionManager:{getSessionId:()=>native}},send=value=>console.log(JSON.stringify(value));
const models=['primary','backup'].map(id=>({provider:'fixture',id,name:id,input:['text','image']}));
let model=models[0],streaming=false,current=null,helloAttempts=0,prompts=0,delayedStartup=null,firstState=true,helloBeforeStartup=false;
let compacting=false;
const failFirst=process.argv.includes('--fixture-first-hello-fails'),failAll=process.argv.includes('--fixture-hello-always-fails'),delayStartup=process.argv.includes('--fixture-delay-startup-state');
const append=message=>fs.appendFileSync(file,JSON.stringify({type:'message',id:randomUUID(),message})+'\n');
if(!resumed)fs.writeFileSync(file,JSON.stringify({type:'session',version:3,id:native,cwd,timestamp:new Date().toISOString()})+'\n');
const ready=import(guardUrl).then(({installToolGuard,toolTransport})=>{
  const connection={url:process.env.PI_GUI_TOOL_URL,token:process.env.PI_GUI_TOOL_TOKEN};
  installToolGuard({on:(type,fn)=>hooks.set(type,fn),getAllTools:()=>[{name:'write',sourceInfo:{source:'builtin',path:'builtin:write',scope:'temporary',origin:'top-level'}}]},
    {...connection,post:async(action,body,options)=>{
      if(action==='hello'){helloAttempts++;if(failAll||failFirst&&helloAttempts===1)throw Error('temporary fixture hello failure');}
      const result=await toolTransport(connection,action,body,options);
      if(action==='hello'&&delayStartup&&delayedStartup){helloBeforeStartup=true;delayedStartup();delayedStartup=null;}
      return result;
    }});
  hooks.get('session_start')({},ctx);
});
const response=(c,data={})=>send({type:'response',id:c.id,command:c.type,success:true,data});
async function settle(run,aborted=false){
  if(current!==run)return;
  if(run.lease){await hooks.get('tool_execution_end')({toolCallId:'same-tool'},ctx);send({type:'tool_execution_end',toolCallId:'same-tool',toolName:'write',isError:false});}
  if(current!==run)return;
  streaming=false;current=null;await hooks.get('agent_settled')({},ctx);send({type:'agent_settled',aborted});
}
async function run(c){
  const own=current={lease:false,cancelled:false,label:c.message};streaming=true;
  append({role:'user',content:[{type:'text',text:c.message}]});send({type:'agent_start'});
  send({type:'message_update',assistantMessageEvent:{type:'text_delta',contentIndex:0,delta:'output-'+c.message}});
  response(c,{disposition:'started'});
  try{
    await hooks.get('tool_call')({toolName:'write',toolCallId:'same-tool',input:{path:c.message+'.txt',content:c.message}},ctx);
    own.lease=true;if(own.cancelled){await settle(own,true);return;}
    fs.writeFileSync(path.join(cwd,c.message+'.txt'),c.message);
    send({type:'tool_execution_start',toolCallId:'same-tool',toolName:'write'});
    send({type:'extension_ui_request',id:'same-approval',method:'confirm',title:'permission-'+c.message});
  }catch{
    try{await hooks.get('tool_execution_end')({toolCallId:'same-tool'},ctx);}catch{send({type:'extension_error',extensionPath:require('node:url').fileURLToPath(guardUrl),event:'tool_execution_end',error:'fixture end failed'});}
    send({type:'tool_execution_end',toolCallId:'same-tool',toolName:'write',isError:true});await settle(own,true);
  }
}
rl.on('line',async line=>{
  await ready;const c=JSON.parse(line);
  if(c.type==='prompt'&&c.message==='CRASH_FIXTURE_A'){send({type:'agent_start'});response(c,{disposition:'started'});setImmediate(()=>process.exit(23));return;}
  if(c.type==='prompt'&&c.message==='FALLBACK_FIXTURE'){
    prompts++;streaming=true;send({type:'agent_start'});response(c,{disposition:'started'});
    const message=model.id==='primary'
      ? {role:'assistant',content:[],stopReason:'error',errorMessage:'429 rate limit exceeded'}
      : {role:'assistant',content:[{type:'text',text:'fixture backup'}],stopReason:'stop'};
    send({type:'message_end',message});streaming=false;
    await hooks.get('agent_settled')({},ctx);send({type:'agent_settled',aborted:false});return;
  }
  if(c.type==='prompt'){prompts++;void run(c);return;}
  if(c.type==='get_available_models'){response(c,{models});return;}
  if(c.type==='get_available_thinking_levels'){response(c,{levels:['off']});return;}
  if(c.type==='set_model'){
    const next=models.find(m=>m.provider===c.provider&&m.id===c.modelId);
    if(!next){send({type:'response',id:c.id,command:c.type,success:false,error:'fixture model unavailable'});return;}
    model=next;response(c,model);return;
  }
  if(c.type==='fixture_error'){
    const extensionPath=c.kind==='unrelated'?path.join(__dirname,'foreign-index.js'):c.kind==='guard'?require('node:url').fileURLToPath(guardUrl):undefined;
    send({type:'extension_error',extensionPath,event:'agent_start',error:'fixture-private-error-never-published'});response(c);return;
  }
  if(c.type==='extension_ui_response'){
    const run=current;append({role:'assistant',content:[{type:'text',text:'finished-'+run?.label}]});
    if(run)await settle(run);response(c);return;
  }
  if(c.type==='compact'){
    send({type:'compaction_start',reason:'manual'});
    compacting=c.customInstructions==='hold';
    if(!compacting)send({type:'compaction_end',reason:'manual',aborted:false,willRetry:false,result:{summary:'fixture'}});
    return; // Drop the RPC response even though the native operation ended.
  }
  if(c.type==='abort'&&compacting){
    compacting=false;send({type:'compaction_end',reason:'manual',aborted:true,willRetry:false});
    return; // Drop the abort response too. No surrounding agent_settled.
  }
  if(c.type==='abort'){if(current){current.cancelled=true;await settle(current,true);}response(c);return;}
  if(c.type==='fixture_metrics'){response(c,{fixturePid:process.pid,fixtureHelloAttempts:helloAttempts,fixturePrompts:prompts,fixtureHelloBeforeStartup:helloBeforeStartup});return;}
  // This fixture has one native session; reject a mutation rather than claiming
  // success while silently keeping the old native/extension session unchanged.
  if(c.type==='new_session'){send({type:'response',id:c.id,command:c.type,success:false,error:'fixture mutation rejected'});return;}
  if(c.type==='get_state'){
    const reply=()=>response(c,{sessionId:native,sessionFile:file,model,thinkingLevel:'off',isStreaming:streaming,isCompacting:compacting,pendingMessageCount:0});
    if(delayStartup&&firstState){firstState=false;delayedStartup=reply;}else reply();return;
  }
  if(c.type==='get_messages'){response(c,{messages:fs.readFileSync(file,'utf8').trim().split('\n').slice(1).map(line=>JSON.parse(line).message)});return;}
  response(c);
});
`);
  fs.writeFileSync(path.join(pkg,'foreign-index.js'),'// unrelated extension fixture');
  const same = path.join(world, 'same-project'), other = path.join(world, 'other-project');
  fs.mkdirSync(same); fs.mkdirSync(other);
  const workspace = (cwd, id) => ({ projectId: id, repoId: id, workspaceId: 'project-' + id, workspaceEpoch: 'epoch', cwd, root: cwd, branch: '' });
  const scheduler = createSessionToolScheduler(), frames = [], children = [];
  let failNextStartup = false, enteredSharedStartup = false, releaseFirstPrepare;
  const firstPrepare = new Promise(resolve => { releaseFirstPrepare = resolve; });
  const options = {
    dataDir: path.join(world, 'data'), publish: event => frames.push(event), validateWorkspace: async () => {},
    sharedAdmission: (target, others) => {
      if (others.length && children.length === 1) enteredSharedStartup = true;
      return assertSharedSessionTools(target, others);
    },
    factory: async (context, emit) => {
      const extraArgs = failNextStartup ? ['--fixture-fail-startup'] : []; failNextStartup = false;
      const child = await createSessionRuntime({ context, emit, piBin: cli, dataDir: path.join(world, 'data'),
        sessionDir: path.join(world, 'sessions'), extraArgs,
        toolScheduler: scheduler, env: { ...process.env, PI_CODING_AGENT_DIR: path.join(world, 'agent') } });
      if (children.length === 0) {
        // Hold the actual production prepare boundary, not a timeout/sleep or a
        // fake-ready adapter. B must enter admission before token installation.
        const prepare = child.toolGuard.prepare.bind(child.toolGuard);
        child.toolGuard.prepare = async (...args) => { await firstPrepare; return prepare(...args); };
      }
      children.push(child); return child;
    },
  };
  let registry = createRuntimeRegistry(options);
  const open = (cwd, id) => registry.openProjectSession({ workspace: workspace(cwd, id) });
  const owner = id => registry.getOwner(id);
  const events = (id, type) => frames.filter(frame => frame.owner?.conversationId === id && frame.event?.type === type);
  async function expectRetiredProject(id, retired, exitCode, child) {
    await until(() => frames.some(frame => frame.type === 'runtime_closed' && frame.conversationId === id));
    const closed = frames.find(frame => frame.type === 'runtime_closed' && frame.conversationId === id);
    const exactInstance = frame => frame.owner?.conversationId === id && frame.owner.runtimeId === retired.runtimeId
      && frame.owner.runtimeGeneration === retired.runtimeGeneration;
    assert.ok(exactInstance(closed), 'only the exact exited generation is retired');
    const exit = events(id, 'bridge_status').find(frame => exactInstance(frame) && frame.event.code === exitCode);
    const error = frames.find(frame => exactInstance(frame) && frame.type === 'runtime_state'
      && frame.item.lifecycle === 'error' && frame.item.error === 'runtime_unavailable');
    assert.ok(exit && error && frames.indexOf(exit) < frames.indexOf(error) && frames.indexOf(error) < frames.indexOf(closed),
      'publish actual exit and classified failure before auto-retirement');
    assert.equal(child.cleanupConfirmed(), true);
    assert.equal(owner(id), null);
    await assert.rejects(() => registry.command(retired, { type: 'prompt', message: 'after-crash' }), { code:'stale_runtime' });
    const retained = registry.snapshot().items.find(item => item.conversationId === id);
    assert.equal(retained.owner, null); assert.equal(retained.lifecycle, 'dormant'); assert.equal(retained.activity, 'idle');
    assert.equal(retained.error, 'runtime_unavailable');
    assert.deepEqual(closed.item, retained);
    return retained;
  }
  try {
    const a = await open(same, 'same');
    let b;
    await check('immediate same-project B admission waits for A startup and native hello, not a retry', async () => {
      assert.equal(children[0].getState().state, 'starting');
      assert.equal(children[0].toolGuard.status().installed, false);
      assert.equal(children[0].toolGuard.ready(), false);
      // Deliberately do not await A's RPC ready, prepare or hello here.
      const openingB = open(same, 'same');
      await until(() => enteredSharedStartup);
      assert.equal(children.length, 1); assert.equal(children[0].toolGuard.status().installed, false);
      releaseFirstPrepare(); b = await openingB;
      assert.equal(children[0].toolGuard.ready(), true);
    });
    await until(() => registry.snapshot().items.find(item => item.conversationId === b.conversationId)?.lifecycle === 'ready');
    // Ten is the regression's minimum load, never a product limit. A/B share a
    // root; C..J each have a different root so real tool execution can overlap.
    const labels = 'ABCDEFGHIJ'.split(''), roots = [same, same, other];
    const records = [a, b, await open(other, 'other')];
    for (const label of labels.slice(3)) {
      const cwd = path.join(world, 'project-' + label); fs.mkdirSync(cwd); roots.push(cwd);
      records.push(await open(cwd, 'project-' + label));
    }
    await until(() => registry.snapshot().items.every(item => item.lifecycle === 'ready'));
    // RPC ready can precede native identity binding. Use the adapter's full
    // admission wait before capturing owners for the identity assertions below.
    await Promise.all(children.map(child => child.assertToolGuardReady()));
    const ids = records.map(item => item.conversationId), owners = ids.map(owner);
    const nativeFiles = await Promise.all(owners.map(value => registry.read(value, { type: 'get_state' }).then(state => state.sessionFile)));
    await check('ten actual guardian/RPC children have independent native and runtime identities including same-cwd A/B', async () => {
      assert.ok(owners.every(value => typeof value.sessionId === 'string' && value.sessionId.length > 0));
      for (const key of ['sessionId', 'runtimeId', 'runtimeGeneration']) assert.equal(new Set(owners.map(value => value[key])).size, labels.length);
      const metrics = await Promise.all(children.map(child => child.request({ type: 'fixture_metrics' })));
      assert.equal(new Set(metrics.map(value => value.fixturePid)).size, labels.length);
      assert.ok(metrics.every(value => Number.isInteger(value.fixturePid) && value.fixturePid !== process.pid));
    });
    await check('D4-1: all ten Runtime records have a bound native history before any restart', async () => {
      await until(() => ids.every(id => registry.historyTarget(id)?.sessionIdentity));
      for (const [i, id] of ids.entries()) {
        const target = registry.historyTarget(id);
        assert.equal(target.sessionLocator, fs.realpathSync(nativeFiles[i]));
        assert.equal(target.sessionId, owners[i].sessionId);
        assert.equal(target.cwd, roots[i]);
        assert.equal(target.sessionIdentity.ino, fs.statSync(nativeFiles[i]).ino);
      }
    });
    await check('third through tenth children start without confirmation or a replacement owner', () => {
      assert.equal(registry.snapshot().liveCount, labels.length); assert.equal(children.length, labels.length);
      assert.deepEqual(ids.map(owner), owners);
    });
    await registry.focus(owners[1]);
    await check('lost manual compact response retires only the matching guardian command after native idle', async () => {
      const item = index => registry.snapshot().items.find(value => value.conversationId === ids[index]);
      await registry.command(owners[0], { type: 'compact', branchEpoch: item(0).execution.branchEpoch });
      await until(() => events(ids[0], 'compaction_end').length === 1 && !item(0).compacting);
      assert.equal(children[0].updateBusy(), false);
      assert.equal(events(ids[0], 'response').some(frame => frame.event.command === 'compact'), false);
      await registry.command(owners[0], { type: 'compact', branchEpoch: item(0).execution.branchEpoch, customInstructions: 'hold' });
      await until(() => events(ids[0], 'compaction_start').length === 2);
      const compactionId = item(0).compactionId;
      assert.equal(children[0].updateBusy(), true);
      assert.equal(item(1).compacting, false);
      await assert.rejects(registry.command(owners[1], { type: 'abort', compactionId }), { code: 'stale_runtime' });
      const stopped = await registry.command(owners[0], { type: 'abort', compactionId });
      assert.equal(stopped.ok, true); assert.equal(stopped.evidence, 'compaction-idle');
      assert.equal(item(0).compacting, false); assert.equal(item(0).stop, null);
      assert.equal(children[0].updateBusy(), false);
      assert.equal(events(ids[1], 'stop_state').length, 0);
    });
    await registry.command(owners[0], { type: 'prompt', id: 'same-request', message: 'A' });
    await until(() => events(ids[0], 'extension_ui_request').length > 0);
    await Promise.all(owners.slice(1).map((value, index) => registry.command(value, { type: 'prompt', id: 'same-request', message: labels[index + 1] })));
    await until(() => ids.every(id => events(id, 'agent_start').length > 0) && ids.slice(2).every(id => events(id, 'extension_ui_request').length > 0)
      && events(ids[1], 'tool_wait_state').some(frame => frame.event.waiting));
    await check('all ten real child turns overlap; shared-root B waits while nine tool holders execute', async () => {
      const states = await Promise.all(owners.map(value => registry.read(value, { type: 'get_state' })));
      assert.ok(states.every((state, index) => state.isStreaming && state.sessionId === owners[index].sessionId));
      assert.ok(fs.existsSync(path.join(same, 'A.txt'))); assert.ok(!fs.existsSync(path.join(same, 'B.txt')));
      for (let i = 2; i < labels.length; i++) assert.equal(fs.readFileSync(path.join(roots[i], labels[i] + '.txt'), 'utf8'), labels[i]);
      assert.equal(ids.filter(id => events(id, 'tool_execution_start').length === 1).length, labels.length - 1);
      assert.equal(ids.filter(id => events(id, 'agent_settled').length > 0).length, 0);
    });
    await check('selected conversation is not the owner of background text, tools or equal approval IDs', () => {
      for (let i = 0; i < ids.length; i++) {
        const deltas = events(ids[i], 'message_update').map(frame => frame.event.assistantMessageEvent.delta);
        assert.deepEqual(deltas, ['output-' + labels[i]]);
        const ownFrames = frames.filter(frame => frame.type === 'runtime_event' && frame.owner?.conversationId === ids[i]);
        assert.ok(ownFrames.every(frame => frame.owner.runtimeId === owners[i].runtimeId));
        assert.ok(ownFrames.every((frame, n) => !n || frame.eventSequence > ownFrames[n - 1].eventSequence));
      }
      for (const i of [0, ...labels.slice(2).map((_, index) => index + 2)]) {
        assert.equal(events(ids[i], 'extension_ui_request')[0].event.title, 'permission-' + labels[i]);
        assert.equal(events(ids[i], 'tool_execution_start')[0].event.toolCallId, 'same-tool');
      }
    });
    await check('sixty focus changes and same-ID parallel RPC reads do not pause or reassign background children', async () => {
      for (let round = 0; round < 6; round++) for (const value of owners) await registry.focus(value);
      const states = await Promise.all(owners.map(value => registry.read(value, { type: 'get_state', id: 'equal-read' })));
      assert.ok(states.every((state, index) => state.isStreaming && state.sessionId === owners[index].sessionId));
      assert.deepEqual(ids.map(owner), owners); assert.equal(children.length, labels.length);
    });
    await check('actual child startup failure is isolated while ten existing tasks keep their native owners', async () => {
      // This failed startup is retained history. A never-sent fresh draft is
      // transient and intentionally would not be among cold-recovery records.
      const sessionId=require('node:crypto').randomUUID(),sessionLocator=path.join(world,'sessions',new Date().toISOString().replace(/[:.]/g,'-')+'_'+sessionId+'.jsonl');
      fs.writeFileSync(sessionLocator,JSON.stringify({type:'session',version:3,id:sessionId,cwd:other,timestamp:new Date().toISOString()})+'\n');
      const stat=fs.statSync(sessionLocator);
      failNextStartup = true;
      const failed = await registry.openProjectSession({workspace:workspace(other,'other'),sessionId,sessionLocator,
        sessionIdentity:{dev:stat.dev,ino:stat.ino,birthtimeMs:stat.birthtimeMs}});
      const retained = await expectRetiredProject(failed.conversationId, failed.owner, 24, children.at(-1));
      assert.equal(retained.hasHistory, true);
      assert.equal(retained.nativeSessionId, sessionId);
      assert.equal(retained.outcome, null, 'startup without a turn is not an interrupted run');
      const states = await Promise.all(owners.map(value => registry.read(value, { type: 'get_state' })));
      assert.ok(states.every((state, index) => state.isStreaming && state.sessionId === owners[index].sessionId));
      assert.deepEqual(ids.map(owner), owners);
      assert.equal(registry.liveCount(), labels.length);
    });
    await check('actual unrelated extension_error on A does not revoke its guard or disturb B/C runs', async () => {
      await children[0].request({type:'fixture_error',kind:'unrelated'});assert.equal(children[0].toolGuard.ready(),true);
      assert.ok((await Promise.all(owners.map(value=>registry.read(value,{type:'get_state'})))).every(state=>state.isStreaming));
      const error=events(ids[0],'extension_error').at(-1).event;assert.deepEqual(Object.keys(error).sort(),['bridgeRun','error','type']);
      assert.equal(JSON.stringify(error).includes('fixture-private-error'),false);assert.equal(JSON.stringify(error).includes(pkg),false);
    });
    await check('same-session prompt is rejected while another session remains independently controllable', async () => {
      await assert.rejects(() => registry.command(owners[1], { type: 'prompt', message: 'duplicate' }), error => error.code === 'runtime_busy');
    });
    const stopped = await registry.command(owners[0], { type: 'abort' });
    await until(() => events(ids[1], 'extension_ui_request').length > 0);
    await check('Stop A releases only its confirmed lease; B advances and C keeps running', async () => {
      assert.equal(stopped.ok, true);
      assert.equal((await registry.read(owners[0], { type: 'get_state' })).isStreaming, false);
      assert.equal((await registry.read(owners[1], { type: 'get_state' })).isStreaming, true);
      assert.ok((await Promise.all(owners.slice(2).map(value => registry.read(value, { type: 'get_state' })))).every(state => state.isStreaming));
      assert.equal(fs.readFileSync(path.join(same, 'B.txt'), 'utf8'), 'B');
    });
    await check('stopped A cannot reuse C approval; B approval completes only B', async () => {
      await assert.rejects(() => registry.command(owners[0], { type: 'extension_ui_response', id: 'same-approval', confirmed: true }), error => error.code === 'stale_approval');
      await registry.command(owners[1], { type: 'extension_ui_response', id: 'same-approval', confirmed: true });
      await until(() => events(ids[1], 'agent_settled').length > 0);
      assert.equal((await registry.read(owners[2], { type: 'get_state' })).isStreaming, true);
    });
    await check('abnormal A Pi child exit does not end C or corrupt the ready B runtime', async () => {
      await registry.command(owners[0], { type: 'prompt', message: 'CRASH_FIXTURE_A' });
      const retained = await expectRetiredProject(ids[0], owners[0], 23, children[0]);
      assert.equal((await registry.read(owners[2], { type: 'get_state' })).isStreaming, true);
      assert.equal((await registry.read(owners[1], { type: 'get_state' })).sessionId, owners[1].sessionId);
      assert.equal(children[0].toolGuard.ready(), false);
      assert.equal(retained.hasHistory, true);
      assert.equal(retained.nativeSessionId, owners[0].sessionId);
      assert.equal(retained.outcome?.kind, 'interrupted');
      assert.equal(retained.outcome?.reason, 'runtime_unavailable');
      assert.equal(children.length, labels.length + 1, 'crash does not spawn or replay into a replacement');
    });
    await Promise.all(owners.slice(2).map(value => registry.command(value, { type: 'extension_ui_response', id: 'same-approval', confirmed: true })));
    await until(() => ids.slice(2).every(id => events(id, 'agent_settled').length > 0));
    await check('equal tool and approval IDs settle only their own native histories across all ten children', () => {
      for (let i = 1; i < ids.length; i++) {
        assert.equal(events(ids[i], 'tool_execution_end').length, 1);
        assert.equal(events(ids[i], 'agent_settled').length, 1);
        const lines = fs.readFileSync(nativeFiles[i], 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.equal(lines.at(-1).message.content[0].text, 'finished-' + labels[i]);
      }
    });
    await check('persistence is native-session scoped, not a shared selected-session buffer', async () => {
      for (let i = 0; i < owners.length; i++) {
        const lines = fs.readFileSync(nativeFiles[i], 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.equal(lines[0].id, owners[i].sessionId);
        assert.equal(lines[1].message.content[0].text, labels[i]);
      }
    });
    await check('three repeated nine-child pressure rounds reuse RPC/tool/approval IDs without losing event or task ownership', async () => {
      const survivors = owners.slice(1), baselinePrompts = await Promise.all(children.slice(1, labels.length).map(child => child.request({ type: 'fixture_metrics' })));
      for (let round = 0; round < 3; round++) {
        const messages = labels.slice(1).map(label => 'STRESS_' + round + '_' + label);
        await Promise.all(survivors.map((value, index) => registry.command(value, { type: 'prompt', id: 'same-request', message: messages[index] })));
        await until(() => messages.every((message, index) => fs.existsSync(path.join(roots[index + 1], message + '.txt'))));
        const active = await Promise.all(survivors.map(value => registry.read(value, { type: 'get_state', id: 'same-read' })));
        assert.ok(active.every((state, index) => state.isStreaming && state.sessionId === survivors[index].sessionId));
        await Promise.all(survivors.map(value => registry.command(value, { type: 'extension_ui_response', id: 'same-approval', confirmed: true })));
        await until(() => survivors.every(value => registry.snapshot().items.find(item => item.conversationId === value.conversationId)?.activity === 'idle'));
        const metrics = await Promise.all(children.slice(1, labels.length).map(child => child.request({ type: 'fixture_metrics' })));
        assert.ok(metrics.every((value, index) => value.fixturePrompts === baselinePrompts[index].fixturePrompts + round + 1));
        for (let index = 0; index < survivors.length; index++) {
          const history = await registry.read(survivors[index], { type: 'get_messages' });
          assert.equal(history.messages.at(-1).content[0].text, 'finished-' + messages[index]);
          const ownFrames = frames.filter(frame => frame.type === 'runtime_event' && frame.owner?.conversationId === survivors[index].conversationId);
          assert.ok(ownFrames.every((frame, n) => frame.owner.runtimeId === survivors[index].runtimeId && (!n || frame.eventSequence > ownFrames[n - 1].eventSequence)));
        }
      }
    });
    await check('simultaneously closing three busy children confirms cleanup while the other children keep running', async () => {
      await Promise.all([1, 2, 3].map(index => registry.command(owners[index], { type: 'prompt', message: 'CLOSE_' + labels[index] })));
      await until(() => [1, 2, 3].every(index => fs.existsSync(path.join(roots[index], 'CLOSE_' + labels[index] + '.txt'))));
      await registry.command(owners[4], { type: 'prompt', message: 'SURVIVOR_E' });
      await until(() => fs.existsSync(path.join(roots[4], 'SURVIVOR_E.txt')));
      await Promise.all([1, 2, 3].map(index => registry.close(owners[index])));
      assert.ok([1, 2, 3].every(index => children[index].cleanupConfirmed()));
      assert.equal((await registry.read(owners[4], { type: 'get_state' })).isStreaming, true);
      for (const index of [5, 6, 7, 8, 9]) assert.equal((await registry.read(owners[index], { type: 'get_state' })).sessionId, owners[index].sessionId);
    });
    const resumedOwners = [];
    await check('D4-4: explicit recovery of A clears its failure without replaying or replacing other owners', async () => {
      const crash = registry.snapshot().items.find(item => item.conversationId === ids[0]);
      assert.equal(crash.error, 'runtime_unavailable');
      const { createRuntimeRoutes } = await import('../server/runtime-routes.js');
      const routes = createRuntimeRoutes({ registry });
      const server = require('node:http').createServer((req, res) => routes.handle(req, res));
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const post = args => fetch('http://127.0.0.1:' + server.address().port, {method:'POST',
        headers:{'content-type':'application/json'}, body:JSON.stringify({action:'resume',conversationId:ids[0],...(args ? {args} : {})})});
      const count = children.length;
      try {
        const restored = await post({ automatic:true });
        assert.equal(restored.status, 200); assert.equal((await restored.json()).ok, true);
        const invalid = await post({ automatic:false });
        assert.equal(invalid.status, 400); assert.equal((await invalid.json()).code, 'invalid_request');
        const explicit = await post();
        assert.equal(children.length, count + 1);
        assert.equal(explicit.status, 200); assert.equal((await explicit.json()).ok, true);
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
      await until(() => owner(ids[0])?.sessionId === owners[0].sessionId
        && registry.snapshot().items.find(item => item.conversationId === ids[0])?.lifecycle === 'ready');
      const recovered = owner(ids[0]), recoveredItem = registry.snapshot().items.find(item => item.conversationId === ids[0]);
      assert.notEqual(recovered.runtimeGeneration, owners[0].runtimeGeneration);
      assert.equal(recoveredItem.error, null); assert.equal(recoveredItem.outcome, null);
      assert.equal((await children.at(-1).request({type:'fixture_metrics'})).fixturePrompts, 0);
      assert.equal((await registry.read(recovered, {type:'get_messages'})).messages[0].content[0].text, 'A');
      assert.ok((await registry.read(owners[4], {type:'get_state'})).isStreaming);
      await registry.close(recovered);
      assert.equal(registry.snapshot().items.find(item => item.conversationId === ids[0]).error, null, 'normal close does not create or revive a failure marker');
    });
    await check('D4-4: a draft whose Pi exits before native binding can be explicitly restored without sending', async () => {
      const draftRoot = path.join(world,'fresh-draft'); fs.mkdirSync(draftRoot);
      failNextStartup = true;
      const failed = await open(draftRoot,'fresh-draft');
      const draft = await expectRetiredProject(failed.conversationId, failed.owner, 24, children.at(-1));
      assert.equal(draft.provisional, true);
      assert.equal(draft.nativeSessionId, null);
      assert.equal(draft.hasHistory, false);
      await registry.resume(draft.conversationId);
      await registry.resume(draft.conversationId);
      await until(() => owner(draft.conversationId)?.sessionId);
      const recovered = owner(draft.conversationId);
      assert.notEqual(recovered.runtimeGeneration, failed.owner.runtimeGeneration);
      assert.equal((await children.at(-1).request({type:'fixture_metrics'})).fixturePrompts, 0);
      await registry.close(recovered);
    });
    await check('resume and restart a persisted real native child while many other owners already exist', async () => {
      await registry.resume(ids[1], {automatic:true});
      await until(() => registry.snapshot().items.find(item => item.conversationId === ids[1])?.lifecycle === 'ready'
        && registry.getOwner(ids[1])?.sessionId === owners[1].sessionId);
      const resumed = owner(ids[1]); resumedOwners.push(resumed);
      assert.equal(resumed.sessionId, owners[1].sessionId); assert.notEqual(resumed.runtimeId, owners[1].runtimeId);
      const history = await registry.read(resumed, { type: 'get_messages' });
      assert.equal(history.messages[0].content[0].text, 'B');
      await registry.restart(resumed);
      await until(() => registry.snapshot().items.find(item => item.conversationId === ids[1])?.lifecycle === 'ready'
        && registry.getOwner(ids[1])?.sessionId === resumed.sessionId);
      const restarted = owner(ids[1]); resumedOwners.push(restarted);
      assert.equal(restarted.sessionId, resumed.sessionId); assert.notEqual(restarted.runtimeGeneration, resumed.runtimeGeneration);
      for (const stale of [owners[1], resumed]) await assert.rejects(() => registry.read(stale, { type: 'get_state' }), error => error.code === 'stale_runtime');
      assert.equal((await registry.read(owners[4], { type: 'get_state' })).isStreaming, true);
      assert.equal(registry.liveCount(), labels.length - 3);
    });
    const createdBeforeRestart = children.length, recordCount = registry.snapshot().items.length;
    await registry.dispose();
    await check('closing the app confirms every created guardian tree cleaned before dropping live owners', () => {
      assert.ok(children.every(child => child.cleanupConfirmed())); assert.equal(scheduler.busy(), false);
    });
    registry = createRuntimeRegistry(options);
    await check('backend restart restores all ten history identities as dormant; every old owner is rejected without respawn', async () => {
      const snapshot = registry.snapshot(); assert.equal(snapshot.liveCount, 0); assert.equal(snapshot.items.length, recordCount);
      assert.ok(ids.every(id => snapshot.items.some(item => item.conversationId === id)));
      assert.ok(snapshot.items.every(item => item.lifecycle === 'dormant' && item.owner === null));
      if (process.platform === 'linux') {
        const { createSessions } = await import('../server/sessions.js');
        const listing = createSessions({ runtime: { getCurrentCwd: () => null }, dataDir: options.dataDir,
          env: { PI_CODING_AGENT_DIR: world }, getProjects: () => [{ path: same }],
          runtimeHistoryTargets: cwd => registry.projectHistoryTargets(cwd) });
        const result = await listing.list(same);
        assert.deepEqual(result.runtimeHistory.map(row => row.conversationId).sort(), ids.slice(0, 2).sort());
        assert.deepEqual(result.sessions, [], 'no synthetic Classic rows');
      }
      for (const previous of [...owners, ...resumedOwners]) await assert.rejects(() => registry.command(previous, { type: 'prompt', message: 'late' }), error => error.code === 'stale_runtime');
      assert.equal(children.length, createdBeforeRestart);
    });
    await check('explicit backend recovery starts five persisted sessions without auto-replaying a task', async () => {
      const recoveredIndices = [1, 2, 3, 5, 6];
      for (const index of recoveredIndices) await registry.resume(ids[index]);
      await until(() => recoveredIndices.every(index => registry.snapshot().items.find(item => item.conversationId === ids[index])?.lifecycle === 'ready'
        && registry.getOwner(ids[index])?.sessionId === owners[index].sessionId));
      const recovered = recoveredIndices.map(index => owner(ids[index]));
      assert.equal(registry.liveCount(), recovered.length);
      for (let i = 0; i < recovered.length; i++) {
        const value = recovered[i], previous = owners[recoveredIndices[i]];
        assert.equal(value.sessionId, previous.sessionId); assert.notEqual(value.backendInstance, previous.backendInstance);
        assert.equal((await registry.read(value, { type: 'get_state' })).isStreaming, false);
        assert.equal((await children[createdBeforeRestart + i].request({ type: 'fixture_metrics' })).fixturePrompts, 0);
      }
      await registry.dispose(); assert.ok(children.every(child => child.cleanupConfirmed()));
    });
    const readFixture=async child=>({...await child.request({type:'get_state'}),...await child.request({type:'fixture_metrics'})});
    async function controlled(name, run, extraArgs = [], additions = {}) {
      const cwd = path.join(world, name); fs.mkdirSync(cwd);
      const identity = { backendInstance: 'backend', projectId: name, repoId: name, workspaceId: 'project-' + name,
        workspaceEpoch: 'epoch', conversationId: name, runtimeId: name, runtimeGeneration: 'initial', sessionId: null };
      let child, active = true;
      const context = { cwd, workspace: workspace(cwd, name), getOwner: () => ({ ...identity }), isCurrent: () => active };
      child = await createSessionRuntime({ context, piBin: cli, dataDir: path.join(world, 'data'), toolScheduler: scheduler, extraArgs, ...additions,
        env: { ...process.env, PI_CODING_AGENT_DIR: path.join(world, 'agent') }, emit: event => {
          if (event.type === 'bridge_status' && event.state === 'ready') void child.request({ type: 'get_state' }).then(state => { identity.sessionId = state.sessionId; }).catch(() => {});
        } });
      try { child.start(); await run(child, identity, context); }
      finally { active = false; await child.dispose(); }
    }
    await check('startup wait rejects generation supersession instead of admitting from a late hello', () => controlled('generation', async (child, identity) => {
      const pending = child.assertToolGuardReady(); identity.runtimeGeneration = 'replacement';
      await assert.rejects(() => pending, error => error.code === 'stale_runtime');
    }));
    await check('shared admission stays fail-closed when Pi RPC is ready but its source contract is missing', async () => {
      const typesFile = path.join(pkg, 'dist/core/extensions/types.d.ts'), contract = fs.readFileSync(typesFile, 'utf8');
      fs.writeFileSync(typesFile, 'export interface ExtensionAPI {}');
      try { await controlled('unsupported', async (child, identity, context) => {
        await until(() => child.getState().state === 'ready' && identity.sessionId);
        await assert.rejects(() => assertSharedSessionTools(context.workspace, [{ workspace: context.workspace, adapter: child }]), error => error.code === 'tool_guard_unavailable');
        assert.equal(child.toolGuard.status().installed, false);
      }); } finally { fs.writeFileSync(typesFile, contract); }
    });
    await check('native hello invalidation cannot be replaced by source capability or RPC ready', () => controlled('invalidated', async child => {
      await child.assertToolGuardReady(); child.toolGuard.invalidate();
      await assert.rejects(() => child.assertToolGuardReady(), error => error.code === 'tool_guard_unavailable');
    }));
    await check('owner is rechecked after the awaited native guard readback', () => controlled('post-await', async (child, identity) => {
      await child.assertToolGuardReady();
      const prove = child.toolGuard.assertReady.bind(child.toolGuard);
      child.toolGuard.assertReady = async () => { await prove(); identity.runtimeGeneration = 'replacement'; };
      await assert.rejects(() => child.assertToolGuardReady(), error => error.code === 'stale_runtime');
    }));
    for (const code of ['stale_workspace', 'maintenance']) await check('admission rechecks ' + code + ' after startup wait before creating a child', async () => {
      let changed = false, created = 0;
      const isolated = createRuntimeRegistry({ dataDir: path.join(world, 'recheck-' + code),
        validateWorkspace: async () => { if (changed && code === 'stale_workspace') throw Object.assign(Error(code), { code }); },
        beforeStart: () => changed && code === 'maintenance' ? code : null,
        sharedAdmission: async () => { changed = true; return () => true; }, factory: async () => { created++; throw Error('must_not_spawn'); } });
      try {
        await assert.rejects(() => isolated.openProjectSession({ workspace: workspace(other, 'other') }), error => error.code === code);
        assert.equal(created, 0); assert.equal(isolated.snapshot().liveCount, 0);
      } finally { await isolated.dispose(); }
    });
    await check('earlier Runtime proof revoked while awaiting a later child cannot authorize sharing', async () => {
      let firstReady = true;
      const adapter = (prove, after = () => {}) => ({ toolGuard: { ready: prove },
        assertToolGuardReady: async () => { after(); return prove; } });
      await assert.rejects(() => assertSharedSessionTools(workspace(same, 'same'), [
        { workspace: workspace(same, 'same'), adapter: adapter(() => firstReady) },
        { workspace: workspace(same, 'same'), adapter: adapter(() => true, () => { firstReady = false; }) },
      ]), error => error.code === 'tool_guard_unavailable');
    });
    for (const mode of ['switch-root', 'revoke-guard', 'replace-owner', 'private-switch-sent', 'private-switch-completed', 'private-switch-already-pending', 'completed-stop']) await check('final synchronous admission witness rejects Classic ' + mode + ' during workspace validation', async () => {
      let cwd = mode === 'switch-root' ? same : other, guardReady = true, proved = false, created = 0, sessionEpoch = 0, guardRevision = 0;
      const classicOwner = { backendInstance: 'backend', projectId: 'classic', repoId: null, workspaceId: 'classic', workspaceEpoch: 'epoch',
        conversationId: 'classic-chat', runtimeId: 'classic-runtime', runtimeGeneration: 'one', sessionId: 'classic-native' };
      const primary = { getCwd: () => cwd, getRoot: async value => value, getOwner: () => ({ ...classicOwner }), isShuttingDown: () => false,
        getState: () => ({ state: 'ready' }), getSessionEpoch: () => sessionEpoch,
        isSessionChanging: () => mode === 'private-switch-already-pending',
        assertReady: async () => { const revision = guardRevision; return () => revision === guardRevision; }, readState: async () => ({ sessionId: classicOwner.sessionId }),
        ready: (_cwd, native) => guardReady && native === 'classic-native' };
      const isolated = createRuntimeRegistry({ dataDir: path.join(world, 'classic-witness-' + mode),
        validateWorkspace: async () => { if (proved) {
          if (mode === 'switch-root') cwd = other;
          if (mode === 'revoke-guard') guardReady = false;
          if (mode === 'replace-owner') classicOwner.runtimeGeneration = 'replacement';
          if (mode === 'private-switch-sent') sessionEpoch++;
          if (mode === 'completed-stop') guardRevision++; // ready/owner are unchanged after Stop completes
          if (mode === 'private-switch-completed') sessionEpoch += 2; // owner/hello remain the old cached native
        } },
        sharedAdmission: async (target, others) => { const proof = await assertSharedSessionTools(target, others, primary); proved = true; return proof; },
        factory: async () => { created++; throw Error('must_not_spawn'); } });
      try {
        await assert.rejects(() => isolated.openProjectSession({ workspace: workspace(other, 'other') }), error => error.code === 'tool_guard_unavailable');
        assert.equal(created, 0); assert.equal(isolated.liveCount(), 0);
      } finally { await isolated.dispose(); }
    });
    await check('missing shared admission witness remains fail-closed before creating a child', async () => {
      let created = 0;
      const isolated = createRuntimeRegistry({ dataDir: path.join(world, 'missing-witness'), sharedAdmission: async () => {},
        factory: async () => { created++; throw Error('must_not_spawn'); } });
      try {
        await assert.rejects(() => isolated.openProjectSession({ workspace: workspace(other, 'other') }), error => error.code === 'tool_guard_unavailable');
        assert.equal(created, 0);
      } finally { await isolated.dispose(); }
    });
    await check('real guardian startup hello precedes startup get_state reply without forcing ready',()=>controlled('hello-before-startup',async(child,identity)=>{
      await child.assertToolGuardReady();const state=await readFixture(child);assert.equal(state.fixtureHelloBeforeStartup,true);
      assert.equal(state.sessionId,identity.sessionId);assert.equal(child.getState().state,'ready');assert.equal(state.fixturePrompts,0);
    },['--fixture-delay-startup-state']));
    await check('real child first hello failure recovers before ordinary send with exactly one prompt',()=>controlled('hello-retry',async(child,identity)=>{
      const input={type:'prompt',id:'one-input',message:'RETAINED_ONCE'},copy=JSON.stringify(input);
      await child.assertToolGuardReady();await child.send(input);await until(()=>fs.existsSync(path.join(world,'hello-retry','RETAINED_ONCE.txt')));
      const state=await readFixture(child);assert.equal(state.fixturePrompts,1);assert.equal(state.fixtureHelloAttempts,3);assert.equal(state.sessionId,identity.sessionId);assert.equal(JSON.stringify(input),copy);
      const messages=(await child.request({type:'get_messages'})).messages;assert.equal(messages.filter(message=>message.role==='user').length,1);
      assert.equal((await child.abortAndWait({type:'abort'})).ok,true);
    },['--fixture-first-hello-fails']));
    await check('permanent initial hello failure terminates at three attempts and retains unsent input',()=>controlled('hello-exhausted',async child=>{
      await assert.rejects(()=>child.assertToolGuardReady(),error=>error.code==='tool_guard_unavailable');
      const input={type:'prompt',id:'unsent',message:'KEEP_INPUT'},copy=JSON.stringify(input);
      await assert.rejects(()=>child.send(input),error=>error.code==='tool_guard_unavailable');assert.equal(JSON.stringify(input),copy);
      const state=await readFixture(child);assert.equal(state.fixtureHelloAttempts,3);assert.equal(state.fixturePrompts,0);assert.equal(child.toolGuard.ready(),false);
      assert.deepEqual((await child.request({type:'get_messages'})).messages,[]);
    },['--fixture-hello-always-fails']));
    for(const kind of ['guard','unknown'])await check('real '+kind+' extension fault cannot be healed by readState or resume',()=>controlled('fault-'+kind,async child=>{
      await child.assertToolGuardReady();await child.request({type:'fixture_error',kind});assert.equal(child.toolGuard.ready(),false);assert.equal(child.toolGuard.resume(),false);
      const input={type:'prompt',message:'KEEP_'+kind},copy=JSON.stringify(input);await assert.rejects(()=>child.send(input),error=>error.code==='tool_guard_unavailable');assert.equal(JSON.stringify(input),copy);
      assert.equal((await readFixture(child)).fixturePrompts,0);
    }));
    await check('ordinary send rechecks generation after guard await and preserves rejected input',()=>controlled('send-generation',async(child,identity)=>{
      await child.assertToolGuardReady();const prove=child.toolGuard.assertReady.bind(child.toolGuard);
      child.toolGuard.assertReady=async()=>{await prove();identity.runtimeGeneration='replacement';};
      const input={type:'prompt',message:'UNCHANGED'},copy=JSON.stringify(input);await assert.rejects(()=>child.send(input),error=>error.code==='stale_runtime');
      assert.equal(JSON.stringify(input),copy);assert.equal((await readFixture(child)).fixturePrompts,0);
    }));
    await check('rejected mutation keeps old Runtime proof invalid but permits a new strict same-native admission',()=>controlled('mutation-proof',async child=>{
      const proof=await child.assertToolGuardReady();await assert.rejects(()=>child.request({type:'new_session'}),error=>error.code==='pi_request_failed');assert.equal(proof(),false);assert.equal(child.toolGuard.ready(),false);
      assert.equal((await readFixture(child)).fixturePrompts,0,'settling a mutation must never replay input');
      const fresh=await child.assertToolGuardReady();assert.equal(fresh(),true);assert.equal(proof(),false,'new proof must not revive the old one');
      await child.send({type:'prompt',message:'EXPLICIT_ONCE'});await until(()=>fs.existsSync(path.join(world,'mutation-proof','EXPLICIT_ONCE.txt')));
      assert.equal((await readFixture(child)).fixturePrompts,1);assert.equal((await child.abortAndWait({type:'abort'})).ok,true);
    }));
    await check('Runtime wrapper retains its own proof when another strict revalidation completes before await returns',()=>controlled('proof-renewal-race',async child=>{
      await child.assertToolGuardReady();const prove=child.toolGuard.assertReady.bind(child.toolGuard);
      child.toolGuard.assertReady=async()=>{const old=await prove();await assert.rejects(()=>child.request({type:'new_session'}),error=>error.code==='pi_request_failed');
        const fresh=await prove();assert.equal(fresh(),true);assert.equal(old(),false);return old;};
      await assert.rejects(()=>child.assertToolGuardReady(),error=>error.code==='stale_runtime');assert.equal((await readFixture(child)).fixturePrompts,0);
      child.toolGuard.assertReady=prove;assert.equal((await child.assertToolGuardReady())(),true);
    }));
    for (const channel of ['send', 'messageEditRequest']) await check('completed Stop across Runtime ' + channel + ' change-capture wait never replays the old input', async () => {
      let hold = true, entered = false, release; const gate = new Promise(resolve => { release = resolve; });
      const changes = { available: () => false, invalidate: async () => {}, observe() {}, dispose: async () => {}, confirmWritersStopped() {},
        assertReady: async () => { if (hold) { entered = true; await gate; } } };
      await controlled('stop-capture-' + channel, async child => {
        await child.assertToolGuardReady(); const input = { type: 'prompt', message: 'KEEP_ONCE' }, copy = JSON.stringify(input);
        const waiting = child[channel](input); await until(() => entered);
        assert.equal((await child.abortAndWait({ type: 'abort' })).ok, true);
        hold = false; release();
        if (channel === 'send') await assert.rejects(() => waiting, error => error.code === 'stale_runtime');
        else { const result = await waiting; assert.equal(result.ok, false); assert.equal(result.code, 'stale_runtime'); }
        assert.equal(JSON.stringify(input), copy); assert.equal((await readFixture(child)).fixturePrompts, 0);
        await child[channel](input); await until(() => fs.existsSync(path.join(world, 'stop-capture-' + channel, 'KEEP_ONCE.txt')));
        assert.equal((await readFixture(child)).fixturePrompts, 1);
        assert.equal((await child.abortAndWait({ type: 'abort' })).ok, true);
      }, [], { createChanges: () => changes });
    });
    async function group(label,run,{createChanges}={}){
      const root=path.join(world,label),independent=path.join(world,label+'-other');fs.mkdirSync(root);fs.mkdirSync(independent);
      const adapters=[],groupFrames=[],listeners=new Set();
      const local=createRuntimeRegistry({...options,dataDir:path.join(world,label+'-data'),publish:frame=>{
        groupFrames.push(frame);for(const listener of listeners)listener(frame);
      },
        factory:async(context,emit)=>{const child=await createSessionRuntime({context,emit,piBin:cli,dataDir:path.join(world,label+'-data'),toolScheduler:scheduler,createChanges,env:{...process.env,PI_CODING_AGENT_DIR:path.join(world,'agent')}});adapters.push(child);return child;}});
      try{const records=[await local.openProjectSession({workspace:workspace(root,label)}),await local.openProjectSession({workspace:workspace(root,label)}),await local.openProjectSession({workspace:workspace(independent,label+'-other')})];
        await until(()=>local.snapshot().items.every(item=>item.lifecycle==='ready'));await Promise.all(adapters.map(child=>child.assertToolGuardReady()));
        const owners=records.map(record=>local.getOwner(record.conversationId));await run({local,adapters,owners,groupFrames,root,independent,listeners});
      }finally{await local.dispose();}
    }
    for(const kind of ['guard','unknown'])await check('A '+kind+' fault retains its writer while B/C remain independently controllable',()=>group('isolated-'+kind,async({local,adapters,owners,root,independent})=>{
      await local.command(owners[0],{type:'prompt',message:'FAULT_A'});await until(()=>fs.existsSync(path.join(root,'FAULT_A.txt')));
      await local.command(owners[1],{type:'prompt',message:'WAIT_B'});await local.command(owners[2],{type:'prompt',message:'LIVE_C'});await until(()=>fs.existsSync(path.join(independent,'LIVE_C.txt')));
      await adapters[0].request({type:'fixture_error',kind});assert.equal(adapters[0].toolGuard.ready(),false);assert.equal(adapters[1].toolGuard.ready(),true);assert.equal(adapters[2].toolGuard.ready(),true);
      assert.equal(fs.existsSync(path.join(root,'WAIT_B.txt')),false);assert.equal((await adapters[2].request({type:'get_state'})).isStreaming,true);
      assert.equal((await local.command(owners[0],{type:'abort'})).ok,true);await until(()=>fs.existsSync(path.join(root,'WAIT_B.txt')));
      const states=await Promise.all(adapters.map(readFixture));assert.deepEqual(states.map(state=>state.fixturePrompts),[1,1,1]);assert.equal(states[2].isStreaming,true);assert.equal(states[1].sessionId,owners[1].sessionId);
    }));
    await check('Stop queued B permits real blocked execution_end/settled and one later explicit prompt',()=>group('queued-stop',async({local,adapters,owners,groupFrames,root,independent})=>{
      await local.command(owners[0],{type:'prompt',message:'HOLDER_A'});await until(()=>fs.existsSync(path.join(root,'HOLDER_A.txt')));
      await local.command(owners[1],{type:'prompt',message:'CANCEL_B'});await local.command(owners[2],{type:'prompt',message:'CONTINUE_C'});
      await until(()=>groupFrames.some(frame=>frame.owner?.conversationId===owners[1].conversationId&&frame.event?.type==='tool_wait_state'&&frame.event.waiting));
      assert.equal((await local.command(owners[1],{type:'abort'})).ok,true);
      await until(()=>groupFrames.some(frame=>frame.owner?.conversationId===owners[1].conversationId&&frame.event?.type==='tool_execution_end'));
      assert.equal(adapters[1].toolGuard.ready(),true);assert.equal(groupFrames.filter(frame=>frame.owner?.conversationId===owners[1].conversationId&&frame.event?.type==='extension_error').length,0);
      const input={type:'prompt',id:'explicit-after-stop',message:'EXPLICIT_B'},copy=JSON.stringify(input);await local.command(owners[1],input);assert.equal(JSON.stringify(input),copy);
      assert.equal((await local.command(owners[0],{type:'abort'})).ok,true);await until(()=>fs.existsSync(path.join(root,'EXPLICIT_B.txt'))&&fs.existsSync(path.join(independent,'CONTINUE_C.txt')));
      assert.equal(fs.existsSync(path.join(root,'CANCEL_B.txt')),false);const state=await readFixture(adapters[1]);assert.equal(state.fixturePrompts,2);assert.equal(state.sessionId,owners[1].sessionId);assert.equal((await adapters[2].request({type:'get_state'})).isStreaming,true);
    }));
    await check('concurrent native fallback: Stop invalidates the queued A switch while B replays exactly once', () =>
      group('fallback-parallel', async ({ local, adapters, owners, listeners, groupFrames }) => {
        const { JSDOM } = require('jsdom');
        const dom = new JSDOM('<div id="toasts"></div>', { url: 'http://127.0.0.1/' });
        global.document = dom.window.document;
        global.window = dom.window;
        const { createRuntimeStore } = await import('../public/runtime-store.js');
        const { createRuntimeModels } = await import('../public/runtime-models.js');
        const { createRuntimeFallback } = await import('../public/runtime-fallback.js');
        const [a,b] = owners;
        const store = createRuntimeStore();
        store.seed(local.snapshot());
        const observed = new Set();
        const subscribe = fn => { observed.add(fn); return () => observed.delete(fn); };
        listeners.add(frame => { if (store.apply(frame)) for (const listener of observed) listener(frame); });
        const send = adapters[0].send.bind(adapters[0]);
        let enteredSwitch, releaseSwitch, settledSwitch;
        adapters[0].send = async (cmd, options) => {
          if (cmd.type !== 'set_model' || !cmd.__fallbackOwner) return send(cmd, options);
          await new Promise(resolve => { enteredSwitch = true; releaseSwitch = resolve; });
          try { return await send(cmd, options); }
          catch (error) { settledSwitch = error.code; throw error; }
        };
        let fallback;
        const action = async payload => {
          fallback?.observeOperation(payload);
          if (payload.action === 'read') return { ok: true, data: await local.read(payload.owner, payload.command) };
          // This fixture deliberately allows a cancelled HTTP write to proceed to
          // adapter admission. The independent server replay proof must reject it.
          return local.command(payload.owner, payload.command);
        };
        const models = createRuntimeModels({ store, subscribe, request: action });
        fallback = createRuntimeFallback({ store, subscribe, action, models,
          config: async () => ({ ok:true, config:{ fallback:{ enabled:true, chain:[{provider:'fixture',id:'backup'}] } } }),
        });
        try {
          assert.deepEqual(await Promise.all([models.refresh(a.conversationId), models.refresh(b.conversationId)]), [true,true]);
          await Promise.all([a,b].map(async owner => {
            const command = await fallback.arm(owner.conversationId, { type:'prompt', message:'FALLBACK_FIXTURE' });
            assert.ok(command?.id);
            const ack = await action({ action:'command', owner, command });
            fallback.submissionResult(owner.conversationId, command.id, ack.ok);
          }));
          await until(() => enteredSwitch);
          const cancelled = await action({ action:'command', owner:a, stopTarget:store.get(a.conversationId).item.stopTarget, command:{ type:'abort' } });
          assert.equal(cancelled.ok,true);
          assert.equal(fallback.active(a.conversationId),false);
          releaseSwitch();
          await until(() => settledSwitch && fallback.snapshot(b.conversationId)?.phase === 'completed');
          assert.equal(settledSwitch,'stale_runtime');
          assert.deepEqual((await Promise.all(adapters.slice(0,2).map(readFixture))).map(state =>
            [state.model.id,state.fixturePrompts]), [['primary',1],['backup',2]]);
          const bTerminals = groupFrames.filter(f=>f.owner?.conversationId===b.conversationId && f.event?.generationResult);
          assert.deepEqual(bTerminals.map(f=>f.event.generationResult.outcome),['failed','success']);
          assert.notEqual(bTerminals[0].event.generationResult.requestId,bTerminals[1].event.generationResult.requestId);
        } finally {
          releaseSwitch?.(); fallback.dispose(); models.dispose(); dom.window.close();
          delete global.window;
          delete global.document;
        }
      }));
    await check('disconnect during the first prompt preflight never writes that prompt to Pi', async () => {
      const { createServer } = require('node:http');
      const { once } = require('node:events');
      const { createRuntimeRoutes } = await import('../server/runtime-routes.js');
      let release, held = false;
      const gate = new Promise(resolve => { release = resolve; });
      const changes = { available: () => false, invalidate: async () => {}, observe() {},
        dispose: async () => {}, confirmWritersStopped() {},
        assertReady: async () => {
          if (held) return;
          held = true;
          await gate;
        },
      };
      await group('disconnected-first-prompt', async ({ local, adapters, owners, groupFrames }) => {
        const routes = createRuntimeRoutes({ registry: local });
        let clientClosed = false, handlerFinished = false, rejectedCode;
        const server = createServer((req, res) => {
          res.once('close', () => { clientClosed = true; });
          void routes.handle(req, res).finally(() => { handlerFinished = true; });
        });
        const send = adapters[0].send.bind(adapters[0]);
        adapters[0].send = async (...args) => {
          try { return await send(...args); }
          catch (error) { rejectedCode = error.code; throw error; }
        };
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const owner = owners[0];
        const ctrl = new AbortController();
        const post = (id, signal) => fetch(`http://127.0.0.1:${server.address().port}/api/runtime-sessions`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
          body: JSON.stringify({ action: 'command', owner, command: { type: 'prompt', id, message: 'FALLBACK_FIXTURE' } }),
        });
        try {
          const cancelled = post('first-prompt', ctrl.signal).catch(err => err.name);
          await until(() => held);
          ctrl.abort();
          assert.equal(await cancelled, 'AbortError');
          await until(() => clientClosed);
          release();
          await until(() => handlerFinished);
          assert.equal(rejectedCode, 'cancelled');
          assert.equal(local.snapshot().items.find(item => item.conversationId === owner.conversationId).activity, 'idle');
          assert.equal((await readFixture(adapters[0])).fixturePrompts, 0);

          const next = await post('explicit-next-prompt').then(res => res.json());
          assert.equal(next.ok, true);
          await until(() => groupFrames.some(frame =>
            frame.owner?.conversationId === owner.conversationId && frame.event?.generationResult?.requestId === 'explicit-next-prompt'));
          assert.equal((await readFixture(adapters[0])).fixturePrompts, 1);
        } finally {
          ctrl.abort();
          release();
          server.closeAllConnections();
          await new Promise(resolve => server.close(resolve));
        }
      }, { createChanges: () => changes });
    });
    console.log(`Parallel runtime integration: ${passed}/${passed}`);
  } finally {
    releaseFirstPrepare();
    await registry.dispose(); scheduler.dispose(); fs.rmSync(world, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
