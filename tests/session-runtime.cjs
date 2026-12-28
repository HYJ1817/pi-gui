const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let checks = 0; const check = async (name, fn) => { await fn(); checks++; console.log('  ok  ' + name); };
async function until(fn) { const end = Date.now() + 25000; while (!fn()) { if (Date.now() > end) throw Error('fixture_timeout'); await new Promise(r => setTimeout(r, 20)); } }
(async () => {
  let createSessionRuntime; try { ({ createSessionRuntime } = await import('../server/session-runtime.js')); } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
  await check('固定 workspace runtime factory 可用', () => assert.equal(typeof createSessionRuntime, 'function'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p32-session-runtime-'));
  const packageDir = path.join(dir, 'node_modules/@earendil-works/pi-coding-agent'); fs.mkdirSync(packageDir, { recursive: true });
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.4', bin: { pi: 'cli.cjs' } }));
  const cli = path.join(packageDir, 'cli.cjs');
  fs.writeFileSync(cli, String.raw`
const fs=require('node:fs'),path=require('node:path'),rl=require('node:readline').createInterface({input:process.stdin});
const name=path.basename(process.cwd()),file=path.join(process.cwd(),'fixture-session.jsonl');let streaming=false;
const send=v=>console.log(JSON.stringify(v)),append=message=>fs.appendFileSync(file,JSON.stringify({type:'message',id:name+Date.now(),message})+'\n');
fs.writeFileSync(file,JSON.stringify({type:'session',version:3,id:name,cwd:process.cwd()})+'\n');
let heldSetting;
rl.on('line',line=>{const c=JSON.parse(line);
 if(c.type==='set_session_name'&&c.name==='hold-until-read'){heldSetting=c;return;}
 if(c.type==='get_commands'&&heldSetting){
   send({type:'response',id:heldSetting.id,command:heldSetting.type,success:true,data:{}});
   heldSetting=null;
 }
 if(c.type==='compact'){
  send({type:'compaction_start',reason:'manual'});
  if(name==='A'){
   const error='Nothing to compact (session too small)';
   send({type:'compaction_end',reason:'manual',aborted:false,willRetry:false,errorMessage:'Compaction failed: '+error});
   return send({type:'response',id:c.id,command:c.type,success:false,error});
  }
  const result={summary:'private summary',details:{fixture:'private details'},tokensBefore:12000,estimatedTokensAfter:3000};
  send({type:'compaction_end',reason:'manual',aborted:false,willRetry:false,result});
  return send({type:'response',id:c.id,command:c.type,success:true,data:result});
 }
 if(c.type==='prompt'){
  streaming=true;append({role:'user',content:[{type:'text',text:c.message}]});send({type:'agent_start'});
  send({type:'message_start',message:{role:'assistant',content:[]}});
  send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'output-'+name}});
  const message={role:'assistant',content:[{type:'text',text:'output-'+name}],usage:{input:name==='A'?11:22,output:1,totalTokens:name==='A'?12:23}};
  append(message);send({type:'message_end',message});
  if(name==='A'){
    const target=path.join(process.cwd(),'private-folder','changed.txt');
    fs.mkdirSync(path.dirname(target),{recursive:true});
    send({type:'tool_execution_start',toolCallId:'write-1|call',toolName:'write',args:{path:target,content:'private payload'}});
    fs.writeFileSync(target,'real change');
    send({type:'tool_execution_end',toolCallId:'write-1|call',toolName:'write',isError:false});
  }
  send({type:'tool_execution_start',toolCallId:'shared-tool',toolName:'read'});
  send({type:'extension_ui_request',id:'shared-approval',method:'confirm',title:'permission-'+name,
   ...(c.message==='expiring-approval'?{timeout:65}:{})});
 }
 if(c.type==='extension_ui_response'&&c.id==='shared-approval'){
  append({role:'assistant',content:[{type:'text',text:'finished-'+name}]});
  send({type:'tool_execution_end',toolCallId:'shared-tool',toolName:'read',isError:false});streaming=false;send({type:'agent_settled'});
 }
 if(c.type==='abort'){streaming=false;send({type:'agent_settled'});}
 const data=c.type==='get_state'?{sessionId:name,sessionFile:file,isStreaming:streaming}:c.type==='get_messages'?{messages:fs.readFileSync(file,'utf8').trim().split('\n').slice(1).map(v=>JSON.parse(v).message)}:c.type==='prompt'?{disposition:'started'}:{};
 send({type:'response',id:c.id,command:c.type,success:true,data});
});`);
  const aDir = path.join(dir, 'A'), bDir = path.join(dir, 'B'), data = path.join(dir, 'data'); fs.mkdirSync(aDir); fs.mkdirSync(bDir); fs.mkdirSync(data);
  const aEvents = [], bEvents = [], options = { piBin: cli, env: { ...process.env, PI_NO_CONTINUE: '1' }, dataDir: data, browser: null };
  const a = await createSessionRuntime({ ...options, context: { cwd: aDir, owner: { conversationId: 'A' }, isCurrent: () => true }, emit: e => aEvents.push(e) });
  const b = await createSessionRuntime({ ...options, context: { cwd: bDir, owner: { conversationId: 'B' }, isCurrent: () => true }, emit: e => bEvents.push(e) });
  try {
    a.start(); b.start(); await until(() => a.getState().state === 'ready' && b.getState().state === 'ready');
    await check('真实 guardian 两颗 RPC child 独立 ready/sessionId', async () => { assert.equal((await a.request({ type: 'get_state' })).sessionId, 'A'); assert.equal((await b.request({ type: 'get_state' })).sessionId, 'B'); });
    await check('restartWrites 同步区分两条设置写入、读取和另一实例，不改变现有 RPC 状态', async () => {
      assert.deepEqual(a.restartWrites(), []);
      const read = a.request({ type: 'get_state' });
      assert.deepEqual(a.restartWrites(), []);
      const setting = a.request({ type: 'set_thinking_level', level: 'high' });
      const [first] = a.restartWrites();
      assert.ok(first);
      const rename = a.send({ type: 'set_session_name', id: 'name', name: 'fixture' });
      const writes = a.restartWrites();
      assert.equal(writes.length, 2); assert.equal(new WeakSet(writes).has(first), true);
      assert.notEqual(writes[0], writes[1]);
      assert.deepEqual(b.restartWrites(), []);
      assert.equal(Object.hasOwn(a.getState(), 'restartWrites'), false);
      await Promise.all([read, setting, rename]);
      await until(() => aEvents.some(event => event.command === 'set_session_name' && event.id === 'name'));
      assert.deepEqual(a.restartWrites(), []);
    });
    await check('内部写入超时并不代表完成，原回执到达才释放核验依据，其他读操作不受影响', async () => {
      const setting = a.request({ type: 'set_session_name', name: 'hold-until-read' }, { timeoutMs: 30, strict: true });
      const [first] = a.restartWrites();
      assert.ok(first);
      await assert.rejects(setting, { code: 'pi_request_unconfirmed' });
      assert.equal(a.restartWrites()[0], first);
      assert.equal(first.uncertain, true);
      assert.equal((await a.request({ type: 'get_state' })).sessionId, 'A');
      assert.equal(a.restartWrites().length, 1);
      assert.equal(a.updateBusy(), false);
      await a.request({ type: 'get_commands' });
      assert.deepEqual(a.restartWrites(), []);
    });
    await check('restartChildren 只委托当前 parent，缺省返回空集合，写入投影异常保持可见', async () => {
      assert.deepEqual(a.restartChildren(), { tasks: [], deliveries: [], unknown: false });
      const impact = { tasks: [{}], deliveries: [{}], unknown: true }, lease = () => {};
      let failed = false, probes = 0;
      const adapter = await createSessionRuntime({ ...options,
        context: { cwd: bDir, owner: { conversationId: 'impact' }, isCurrent: () => { probes++; return true; } },
        emit: () => {}, createSubagentParent: () => ({ restartImpact: () => impact }),
        createChanges: () => ({ restartWrites() { if (failed) throw Error('unavailable'); return [lease]; },
          async invalidate() {}, async dispose() {}, confirmWritersStopped() {} }),
      });
      try {
        const before = probes;
        assert.equal(adapter.restartChildren(), impact);
        assert.deepEqual(adapter.restartWrites(), [lease]);
        failed = true;
        assert.throws(() => adapter.restartWrites(), /unavailable/);
        assert.equal(probes, before);
      } finally { await adapter.dispose(); }
    });
    await check('手动压缩投影在错误归一化前识别过短会话，丢弃摘要、原始错误与扩展详情', async () => {
      await Promise.all([a.send({ type: 'compact', id: 'compact-a' }), b.send({ type: 'compact', id: 'compact-b' })]);
      await until(() => aEvents.some(e => e.command === 'compact') && bEvents.some(e => e.command === 'compact'));
      assert.equal(aEvents.find(e => e.type === 'compaction_end').compactionCode, 'too_small');
      assert.equal(bEvents.find(e => e.type === 'compaction_end').success, true);
      for (const events of [aEvents, bEvents]) {
        assert.doesNotMatch(JSON.stringify(events), /private summary|private details|Nothing to compact/);
        assert.equal(events.some(e => e.generationResult), false);
      }
    });
    if (process.platform === 'win32') {
      const locatorDir = path.join(dir, 'locator-sessions'); fs.mkdirSync(locatorDir);
      const nativeId = '139d57e3-2399-40b3-9637-1541a702a501';
      const nativeFile = path.join(locatorDir, '2026-12-11T00-00-00-000Z_' + nativeId + '.jsonl');
      fs.writeFileSync(nativeFile, JSON.stringify({ type: 'session', version: 3, id: nativeId, cwd: aDir }) + '\n');
      let mode = 'normal', ownerRevision = 1;
      const locator = await createSessionRuntime({ ...options, sessionDir: locatorDir,
        env: { ...options.env, PI_CODING_AGENT_DIR: path.join(dir, 'locator-agent') },
        context: { cwd: aDir, owner: { conversationId: 'locator' },
          getOwner: () => ({ conversationId: 'locator', runtimeGeneration: ownerRevision }),
          isCurrent: () => mode === 'normal', isBranchCurrent: () => mode === 'branch' }, emit: () => {} });
      const state = { sessionId: nativeId, sessionFile: nativeFile };
      try {
        await check('生产 adapter normal locator 读取真实 TEMP 原生对象', async () => {
          assert.equal(await locator.sessionLocator(state), fs.realpathSync(nativeFile));
        });
        await check('生产 adapter branching locator 使用分支 owner 证明，允许持久化 clone/fork 定位', async () => {
          mode = 'branch';
          assert.equal(await locator.sessionLocator(state), fs.realpathSync(nativeFile));
        });
        await check('生产 adapter retired locator 不重新取得任何普通或分支授权', async () => {
          mode = 'retired'; assert.equal(await locator.sessionLocator(state), null);
        });
        await check('normal locator 等待时进入 branch 不扩大原始模式授权', async () => {
          mode = 'normal'; const pending = locator.sessionLocator(state); mode = 'branch';
          assert.equal(await pending, null);
        });
        await check('branch locator 等待时回到 normal 不扩大原始模式授权', async () => {
          mode = 'branch'; const pending = locator.sessionLocator(state); mode = 'normal';
          assert.equal(await pending, null);
        });
        await check('locator 等待时 owner 退休立即拒绝', async () => {
          mode = 'branch'; const pending = locator.sessionLocator(state); mode = 'retired';
          assert.equal(await pending, null);
        });
        await check('locator 等待时 owner generation 改变立即拒绝', async () => {
          mode = 'branch'; const pending = locator.sessionLocator(state); ownerRevision++;
          assert.equal(await pending, null);
        });
        await check('locator 等待时 dispose 撤销已经开始的异步定位', async () => {
          mode = 'normal'; const pending = locator.sessionLocator(state); const disposal = locator.dispose();
          assert.equal(await pending, null); await disposal;
        });
        await check('locator dispose 后不接受仍声称有效的上下文', async () => {
          mode = 'normal'; await locator.dispose();
          assert.equal(await locator.sessionLocator(state), null);
        });
      } finally { await locator.dispose(); }
    }
    await check('同步发送前持久化失败会阻止 Pi 收到首条消息',async()=>{
      await assert.rejects(()=>a.send({type:'prompt',id:'metadata-blocked',message:'MUST_NOT_SEND'},
        {beforeSend:()=>{throw Object.assign(Error('fixture metadata failure'),{code:'metadata_write_failed'});}}),error=>error.code==='metadata_write_failed');
      assert.deepEqual((await a.request({type:'get_messages'})).messages,[]);
      assert.equal(aEvents.some(event=>event.type==='execution_submission'&&event.id==='metadata-blocked'),false);
    });
    let beforeSendCalls=0;
    await a.send({ type: 'prompt', id: 'same', message: 'A' },{beforeSend:()=>{
      beforeSendCalls++;
      assert.equal(fs.readFileSync(path.join(aDir,'fixture-session.jsonl'),'utf8').includes('"type":"message"'),false);
    }});
    await check('真实 RPC 写入之前恰好执行一次同步持久化钩子',()=>assert.equal(beforeSendCalls,1));
    await b.send({ type: 'prompt', id: 'same', message: 'B' }); await until(() => aEvents.some(e => e.type === 'agent_start') && bEvents.some(e => e.type === 'agent_start'));
    // agent_start precedes the fixture's RPC response on each child.
    await until(() => [aEvents,bEvents].every(events =>
      events.some(event => event.type === 'response' && event.id === 'same')));
    await check('同 id 事件仍在独立发布闭包', () => { assert.equal(aEvents.filter(e => e.type === 'response' && e.id === 'same').length, 1); assert.equal(bEvents.filter(e => e.type === 'response' && e.id === 'same').length, 1); });
    await until(() => aEvents.some(e => e.type === 'extension_ui_request') && bEvents.some(e => e.type === 'extension_ui_request'));
    await check('真实 RPC 两条输出、Token 与相同 tool/request ID 不串线', () => {
      assert.ok(aEvents.some(e => e.assistantMessageEvent?.delta === 'output-A'));
      assert.ok(!aEvents.some(e => e.assistantMessageEvent?.delta === 'output-B'));
      assert.equal(aEvents.find(e => e.type === 'message_end').message.usage.input, 11);
      assert.equal(bEvents.find(e => e.type === 'message_end').message.usage.input, 22);
      assert.equal(aEvents.find(e => e.type === 'extension_ui_request').title, 'permission-A');
      assert.equal(bEvents.find(e => e.type === 'extension_ui_request').title, 'permission-B');
    });
    await check('Runtime 成功 write 只标记本会话 Git 行，不把路径或内容塞进工具事件', () => {
      const status = cwd => ({projectRoot:fs.realpathSync.native(cwd),files:[{path:'private-folder/changed.txt'},{path:'other/changed.txt'}]});
      const first = status(aDir), second = status(bDir);
      a.markSessionEdits(first); b.markSessionEdits(second);
      assert.equal(first.sessionEditCount, 1);
      assert.deepEqual(first.files.map(f => !!f.sessionEdited), [true,false]);
      assert.equal(second.sessionEditCount, 0);
      assert.doesNotMatch(JSON.stringify(aEvents), /private-folder|private payload/);
    });
    const result = await a.abortAndWait({ type: 'abort' });
    await check('A 权威 Stop 后 B仍streaming', async () => { assert.equal(result.ok, true); assert.equal((await a.request({ type: 'get_state' })).isStreaming, false); assert.equal((await b.request({ type: 'get_state' })).isStreaming, true); });
    await check('Stop A 使旧审批失效而 B 的同 ID 审批仍可独立完成', async () => {
      await assert.rejects(() => a.send({ type: 'extension_ui_response', id: 'shared-approval', confirmed: true }), e => e.code === 'stale_approval');
      await a.send({ type: 'prompt', id: 'expiring-prompt', message: 'expiring-approval' });
      await until(() => aEvents.some(e => e.type === 'extension_ui_request' && e.title === 'permission-A' && Number.isSafeInteger(e.approvalDeadline)));
      const timed = aEvents.findLast(e => e.type === 'extension_ui_request' && e.title === 'permission-A' && Number.isSafeInteger(e.approvalDeadline));
      assert.ok(timed.approvalDeadline <= Date.now() + timed.timeout);
      await until(() => aEvents.some(e => e.type === 'extension_ui_expired' && e.approvalDeadline === timed.approvalDeadline));
      await assert.rejects(() => a.send({ type: 'extension_ui_response', id: 'shared-approval', confirmed: true }), e => e.code === 'stale_approval');
      assert.equal((await a.request({ type: 'get_messages' })).messages.some(m => m.content?.some(p => p.text === 'finished-A')), false);
      await b.send({ type: 'extension_ui_response', id: 'shared-approval', confirmed: true });
      await until(() => bEvents.some(e => e.type === 'agent_settled'));
      assert.equal((await b.request({ type: 'get_state' })).isStreaming, false);
      const messages = (await b.request({ type: 'get_messages' })).messages;
      assert.ok(messages.some(m => m.content?.some(p => p.text === 'finished-B')));
      assert.ok(!fs.readFileSync(path.join(aDir, 'fixture-session.jsonl'), 'utf8').includes('finished-B'));
    });
    await check('生产 adapter 在子进程创建失败时把启动失败作为 rejection 返回，而不是假装已启动', async () => {
      const { createPiSupervisor } = await import('../server/pi-supervisor.js');
      const failed = await createSessionRuntime({ ...options,
        supervisorFactory: config => ({ ...createPiSupervisor(config),
          spawnProcess: () => { throw Object.assign(Error('fixture EAGAIN'), { code: 'EAGAIN' }); } }),
        context: { cwd: bDir, owner: { conversationId: 'start-failure' }, isCurrent: () => true }, emit: () => {} });
      try {
        await assert.rejects(() => failed.start(), error => error.code === 'runtime_start_failed');
        assert.equal(failed.getState().state, 'error');
      } finally { await failed.dispose(); }
    });
    await check('独立 Runtime 在 CLI 准备期间安装身份变化时不交给 supervisor spawn', async () => {
      const { createPiLaunch } = await import('../server/pi-launch.js');
      const { createPiSupervisor } = await import('../server/pi-supervisor.js');
      const launch = createPiLaunch({ piBin: cli, env: options.env });
      let identity = launch.identityKey(), spawnCount = 0;
      const piLaunch = { ...launch, identityKey: () => identity };
      const childRuntime = await createSessionRuntime({ ...options, piLaunch,
        captureProviderLaunch: async () => { identity = 'fixture-install-b'; return null; },
        supervisorFactory: config => ({ ...createPiSupervisor(config),
          spawnProcess() { spawnCount++; throw Error('unexpected spawn'); } }),
        context: { cwd: bDir, owner: { conversationId: 'identity-race' }, isCurrent: () => true }, emit() {},
      });
      try {
        await assert.rejects(() => childRuntime.start(), error => error.code === 'runtime_start_failed');
        assert.equal(identity, 'fixture-install-b');
        await assert.rejects(() => childRuntime.start(), error => error.code === 'runtime_start_failed');
        assert.equal(spawnCount, 0);
      } finally { await childRuntime.dispose(); }
    });
    await a.dispose();
    await check('A清理整树后 B继续RPC', async () => { assert.equal(a.cleanupConfirmed(), true); assert.equal((await b.request({ type: 'get_state' })).sessionId, 'B'); });
    await check('清理失败后只重试失败资源；并发 dispose 共用一次尝试且 B 保持可读', async () => {
      const { createPiSupervisor } = await import('../server/pi-supervisor.js');
      let supervisorCalls = 0, browserCalls = 0, changesCalls = 0, writerReleases = 0;
      const entered = Promise.withResolvers(), finish = Promise.withResolvers(), writer = () => {};
      const retry = await createSessionRuntime({ ...options,
        supervisorFactory: config => {
          const actual = createPiSupervisor(config);
          return { ...actual, async dispose() { supervisorCalls++; await actual.dispose(); } };
        },
        browser: { invalidate() {}, async dispose() {
          if (++browserCalls === 1) throw Error('injected_cleanup_failure');
          entered.resolve(); await finish.promise;
        } },
        createChanges: () => ({ async invalidate() {}, async dispose() { changesCalls++; }, confirmWritersStopped() { writerReleases++; },
          restartWrites: () => writerReleases ? [] : [writer] }),
        context: { cwd: bDir, owner: { conversationId: 'retry-cleanup' }, isCurrent: () => true }, emit: () => {},
      });
      try {
        await assert.rejects(retry.dispose(), error => error.code === 'cleanup_pending');
        assert.equal(retry.cleanupState(), 'failed'); assert.equal(retry.cleanupConfirmed(), false);
        assert.equal(writerReleases, 0, 'writers stay leased while any cleanup is unconfirmed');
        assert.deepEqual(retry.restartWrites(), [writer]);
        const second = retry.dispose(); await entered.promise;
        const duplicate = retry.dispose();
        assert.equal(second, duplicate); assert.equal(retry.cleanupState(), 'cleaning');
        assert.deepEqual(retry.restartWrites(), [writer]);
        assert.equal(supervisorCalls, 1); assert.equal(changesCalls, 1); assert.equal(browserCalls, 2);
        assert.equal((await b.request({ type: 'get_state' })).sessionId, 'B');
        finish.resolve(); await second;
        assert.equal(retry.cleanupState(), 'completed'); assert.equal(retry.cleanupConfirmed(), true);
        assert.equal(writerReleases, 1);
        assert.deepEqual(retry.restartWrites(), []);
        await retry.dispose();
        assert.equal(browserCalls, 2); assert.equal(supervisorCalls, 1); assert.equal(changesCalls, 1);
      } finally { finish.resolve(); await retry.dispose(); }
    });
    await check('扩展错误公开投影只含固定文案，不含来源路径或原始错误',async()=>{
      const {projectRuntimeEvent}=await import('../server/session-runtime.js');
      assert.deepEqual(projectRuntimeEvent({type:'extension_error',extensionPath:path.join(dir,'private-extension.js'),event:'tool_call',error:'private fixture payload',bridgeRun:4}),
        {type:'extension_error',error:'扩展执行或加载失败',bridgeRun:4});
      assert.deepEqual(projectRuntimeEvent({ type: 'bridge_stderr', text: 'ParseError: Unexpected token', bridgeRun: 4 }),
        { type: 'bridge_stderr', bridgeRun: 4 });
    });
    await check('Pi 在就绪前报告语法错误并退出，释放进程后仅原会话的扩展页保留安全原因', async () => {
      const fx = await require('./extension-startup-fixture.cjs')(path.join(dir, 'syntax'), { hold: true });
      const { runtimes, workspace, events, logs, read } = fx;
      try {
        const { conversationId } = await fx.draft();
        const { owner } = await runtimes.resume(conversationId);
        await until(() => events.some(e => e.event?.type === 'bridge_status' && e.event.state === 'starting'));
        const run = runtimes.getAdapter(owner).getState().bridgeRun;
        assert.ok(Number.isInteger(run) && typeof owner.runtimeId === 'string');
        assert.deepEqual(await fx.scopeFor(conversationId), { bridgeRun: owner.runtimeId, epoch: workspace.workspaceEpoch });
        assert.equal(owner.workspaceEpoch, workspace.workspaceEpoch);
        fx.release();
        await until(() => !runtimes.getOwner(conversationId));
        assert.ok(events.some(e => e.event?.type === 'bridge_status' && e.event.state === 'exited'
          && e.event.bridgeRun === run && e.event.code === 1));
        assert.deepEqual(await fx.scopeFor(conversationId), { bridgeRun: undefined, epoch: workspace.workspaceEpoch });
        assert.equal(runtimes.snapshot().items.find(item => item.conversationId === conversationId).lifecycle, 'dormant');
        assert.doesNotMatch(JSON.stringify({ events, logs }), /private-fixture-secret|broken-syntax|ParseError|Unexpected token/);
        const report = await read(conversationId);
        assert.equal(report.piReachable, false);
        const broken = report.extensions.find(e => e.scope === 'global');
        assert.equal(broken.name, 'broken-syntax');
        assert.equal(broken.state.error?.message, 'ParseError: Unexpected token (2:8)');
        assert.equal(broken.state.loaded, false);
        assert.equal(report.extensions.find(e => e.scope === 'project').state.error, null);
        assert.doesNotMatch(JSON.stringify(report), /private-fixture-secret|Start without extensions/);
        const peer = await fx.peerDraft();
        for (const id of [undefined, peer.conversationId]) {
          assert.ok((await read(id)).extensions.every(e => !e.state.error));
        }
        fs.writeFileSync(fx.cli, 'process.exit(1)');
        await runtimes.resume(conversationId);
        await until(() => !runtimes.getOwner(conversationId));
        assert.ok((await read(conversationId)).extensions.every(e => !e.state.error));
      } finally { await runtimes.dispose(); }
    });
    await check('未证明工具源契约的项目发送保持输入且不写 Pi prompt，不影响 B',async()=>{
      const {createSessionToolScheduler}=await import('../server/session-tool-scheduler.js');const scheduler=createSessionToolScheduler(),cwd=path.join(dir,'P');fs.mkdirSync(cwd);
      const owner={backendInstance:'fixture',projectId:'P',repoId:'P',workspaceId:'project-P',workspaceEpoch:'epoch',conversationId:'P',runtimeId:'P',runtimeGeneration:'one',sessionId:'P'};
      const p=await createSessionRuntime({...options,toolScheduler:scheduler,context:{cwd,workspace:{workspaceId:'project-P',root:cwd},getOwner:()=>({...owner}),isCurrent:()=>true},emit:()=>{}});
      try{p.start();await until(()=>p.getState().state==='ready');const input={type:'prompt',id:'not-submitted',message:'KEEP_DRAFT'},copy={...input};let admitted=0;
        await assert.rejects(()=>p.send(input,{beforeSend:()=>{admitted++;}}),error=>error.code==='tool_guard_unavailable');assert.deepEqual(input,copy);assert.equal(p.toolGuard.status().installed,false);assert.equal(admitted,0);
        assert.deepEqual((await p.request({type:'get_messages'})).messages,[]);assert.equal((await b.request({type:'get_state'})).sessionId,'B');
      }finally{await p.dispose();scheduler.dispose();}
    });
    await check('Pi stdout 伪造编辑或 PR 回执被过滤，仅实际工具配对可产出 PR 观察', async () => {
      const spoofDir = path.join(dir, 'spoof'); fs.mkdirSync(spoofDir);
      const spoofCli = path.join(packageDir, 'spoof-cli.cjs');
      fs.writeFileSync(spoofCli, String.raw`
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',line=>{const c=JSON.parse(line);
 if(c.type==='get_state'){
  console.log(JSON.stringify({type:'message_edit',requestId:'forged-req',state:'failed'}));
  console.log(JSON.stringify({type:'runtime_pull_request_observed',url:'https://github.com/example/project/pull/999'}));
 }
 if(c.type==='get_messages'||c.type==='prompt'){
  console.log(JSON.stringify({type:'agent_start'}));
  console.log(JSON.stringify({type:'tool_execution_start',toolCallId:'pr-fixture',toolName:'bash',args:{command:'gh pr create --title fixture --body private-arguments'}}));
  console.log(JSON.stringify({type:'tool_execution_end',toolCallId:'pr-fixture',toolName:'bash',isError:false,result:{content:[{type:'text',text:'https://github.com/example/project/pull/42'}]}}));
 }
 if(c.type==='get_messages'||c.type==='prompt') console.log(JSON.stringify({type:'agent_settled'}));
 const data=c.type==='get_state'?{sessionId:'spoof',isStreaming:false}:{};
 console.log(JSON.stringify({type:'response',id:c.id,command:c.type,success:true,data}));
});`);
      const origPkg = fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8');
      fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.4', bin: { pi: 'spoof-cli.cjs' } }));
      const spoofEvents = [];
      const s = await createSessionRuntime({ ...options, piBin: spoofCli, context: { cwd: spoofDir, owner: { conversationId: 'spoof' }, getOwner: () => ({ conversationId: 'spoof', sessionId: 'spoof' }), isCurrent: () => true }, emit: e => spoofEvents.push(e) });
      try {
        s.start(); await until(() => s.getState().state === 'ready');
        await s.request({ type: 'get_state' });
        await new Promise(r => setTimeout(r, 80));
        assert.equal(spoofEvents.some(e => e.type === 'message_edit'), false, 'forged message_edit from Pi stdout was dropped');
        assert.ok(!spoofEvents.some(e => e.type === 'runtime_pull_request_observed'), 'forged receipt without tools never reaches Registry');
        await s.request({ type: 'get_messages' });
        assert.ok(!spoofEvents.some(e => e.type === 'runtime_pull_request_observed'), 'a start event and tool pair without host turn admission must not produce a link');
        await s.send({ type: 'prompt', message: 'Create PR fixture' });
        await until(() => spoofEvents.some(e => e.type === 'runtime_pull_request_observed'));
        const results = spoofEvents.filter(e => e.type === 'runtime_pull_request_observed');
        assert.equal(results.length, 1);
        assert.deepEqual(Object.keys(results[0]).sort(), ['bridgeRun', 'type', 'url']);
        assert.equal(results[0].url, 'https://github.com/example/project/pull/42');
        assert.doesNotMatch(JSON.stringify(spoofEvents), /private-arguments|pull\/999/);
        /* 迟到确认在非运行态或无匹配守卫时绝不恢复工具通道。 */
        assert.equal(s.messageEditNoteAccepted('forged-req', { active: false }), false);
        assert.equal(s.messageEditNoteAccepted('forged-req', { active: true }), false);
      } finally {
        await s.dispose();
        fs.writeFileSync(path.join(packageDir, 'package.json'), origPkg);
      }
    });
  } finally { await Promise.allSettled([a.dispose(), b.dispose()]); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`Session runtime: ${checks}/${checks}`);
})().catch(e => { console.error(e); process.exitCode = 1; });
