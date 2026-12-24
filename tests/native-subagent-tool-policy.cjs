const baseAssert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const {pathToFileURL} = require('node:url');

// Real-shape excerpts: inspected read-only from launch-proven Pi 1.7.0;
// CLI SourceInfo rechecked on 2026-12-01 with an isolated, no-model probe.
// Tests never load that install, execute Pi, or contact a model.
function writePackage(world) {
  const pkg = path.join(world,'pi-package');
  const types = `export interface ExtensionAPI {
    on(event: "session_start", handler: ExtensionHandler<SessionStartEvent>): () => void;
    on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): () => void;
    on(event: "tool_result", handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult>): () => void;
    on(event: "tool_execution_end", handler: ExtensionHandler<ToolExecutionEndEvent>): () => void;
    on(event: "agent_settled", handler: ExtensionHandler<AgentSettledEvent>): () => void;
    getAllTools(): ToolInfo[];
    getActiveTools(): string[];
  }
  export interface ToolCallEventResult { block?: boolean; reason?: string; }
  export type ExtensionHandler<E,R=undefined> = (event:E,ctx:ExtensionContext) => Promise<R|void>|R|void;
  export type ToolInfo = Pick<ToolDefinition,"name"> & { exposure:ToolExposure; sourceInfo:SourceInfo; };`;
  const files = {
    'dist/core/extensions/types.d.ts':types,
    'dist/core/session-manager.d.ts':'export declare class SessionManager { getSessionId(): string; }',
    'dist/core/source-info.js':`export const BUILTIN_PATH_PREFIX = "builtin:";
      export function createSourceInfo(path,metadata) { return {path,source:metadata.source,scope:metadata.scope,origin:metadata.origin,baseDir:metadata.baseDir,...(metadata.changelogPath ? {changelogPath:metadata.changelogPath} : {})}; }
      export function createSyntheticSourceInfo(path,options) { return {path,source:options.source,scope:options.scope ?? "temporary",origin:options.origin ?? "top-level"}; }`,
    'dist/core/agent-session.js':`getAllTools() { return Array.from(this._toolDefinitions.values()).map(({definition,sourceInfo}) => ({name:definition.name,sourceInfo})); }
      sourceInfo: createSyntheticSourceInfo(\`\${BUILTIN_PATH_PREFIX}\${name}\`, { source: "builtin" }),
      for (const tool of allCustomTools) { definitionRegistry.set(tool.definition.name, { definition:tool.definition, sourceInfo:tool.sourceInfo }); }`,
    'dist/core/extensions/loader.js':`registerTool(tool) { extension.tools.set(tool.name, {definition:tool,sourceInfo:extension.sourceInfo}); }`,
    'dist/core/resource-loader.js':`for (const r of cliExtensionPaths.extensions) {
        if (!metadataByPath.has(r.path)) { metadataByPath.set(r.path, {source:"cli",scope:"temporary",origin:"top-level"}); }
      }
      this.applyExtensionSourceInfo(this.extensionsResult.extensions,metadataByPath);
      extension.sourceInfo = this.findSourceInfoForPath(extension.path,undefined,metadataByPath) ?? this.getDefaultSourceInfoForPath(extension.path);
      for (const tool of extension.tools.values()) { tool.sourceInfo = extension.sourceInfo; }
      const exact = metadataByPath.get(normalizedResourcePath) ?? metadataByPath.get(resourcePath);
      if (exact) { return createSourceInfo(resourcePath,exact); }
      const extensionPaths = (this.noExtensions ? cliEnabledExtensions : this.mergePaths(cliEnabledExtensions,enabledExtensions)).filter(path => !this.disabledBuiltinExtensions.has(path));`,
    'dist/cli/args.js':`if (arg === "--no-extensions") { result.noExtensions = true; }
      else if (arg === "--no-mcp") { result.noMcp = true; }
      else if (arg === "--tools") { result.tools = args[++i].split(','); }`,
    'dist/main.js':`resourceLoaderOptions: { noExtensions:parsed.noExtensions,disabledBuiltinExtensions:parsed.noMcp ? ["mcp"] : undefined }`,
  };
  for (const [name,text] of Object.entries(files)) { const target = path.join(pkg,name); fs.mkdirSync(path.dirname(target),{recursive:true}); fs.writeFileSync(target,text); }
  const control = path.join(world,'bundled-subagents','index.js');
  fs.mkdirSync(path.dirname(control)); fs.writeFileSync(control,'// bundled fixture, not executed\n');
  return {pkg,files,control,launch:{packageDir:()=>pkg,identityKey:()=> 'pi-fixture'},assets:()=>path.dirname(control)};
}
const builtin = name => ({name,source:{source:'builtin',path:'builtin:'+name,scope:'temporary',origin:'top-level'}});
const control = (name,target) => ({name,source:{path:target,source:'cli',scope:'temporary',origin:'top-level'}});
function send(spec, action, body = {}) {
  return new Promise((resolve,reject) => {
    const req = http.request(spec.env.PI_GUI_TOOL_URL+'/'+action,{method:'POST',headers:{'content-type':'application/json','x-pi-gui-tool-token':spec.env.PI_GUI_TOOL_TOKEN}},res=>{
      let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>{try{resolve({status:res.statusCode,...JSON.parse(text)});}catch(e){reject(e);}});
    }); req.on('error',reject);req.end(JSON.stringify(body));
  });
}
module.exports = {writePackage,builtin,control,send};

async function run() {
  let assertions = 0, passed = 0;
  const assert = new Proxy(baseAssert,{get:(target,name)=>typeof target[name] === 'function' ? (...args)=>{assertions++;return target[name](...args);} : target[name]});
  const check = async (name,fn)=>{await fn();passed++;console.log('PASS '+name);};
  const {createNativeToolPolicy,createSubagentToolPolicy,bindNativeToolPolicy} = await import('../server/subagents/tool-policy.js');
  const {createSessionToolScheduler} = await import('../server/session-tool-scheduler.js');
  const {createSessionToolBridge} = await import('../server/session-tool-bridge.js');
  const {installToolGuard,toolTransport} = await import('../extensions/pi-gui-tool-guard/index.js');
  const world = fs.mkdtempSync(path.join(os.tmpdir(),'pi-native-policy-')), f = writePackage(world);
  const profile = {kind:'subagent',taskId:'fixture-task',access:'read',builtinTools:['read','ls','find','grep','edit','write','bash'],leaf:true};
  const child = ()=>createSubagentToolPolicy(profile);
  const parent = ()=>createNativeToolPolicy({role:'parent',assets:f.assets});
  const error = code => e=>e.code === code;
  try {
    await check('opaque policy cannot be reconstructed from HTTP/JSON or a profile with extra authority',()=>{
      const p = child();assert.equal(Object.isFrozen(p),true);assert.deepEqual(p,{});
      assert.throws(()=>bindNativeToolPolicy({},f.launch),error('tool_policy_unproven'));
      for (const changed of [{leaf:false},{access:'shell'},{builtinTools:['codemode']},{extra:true},{kind:'runtime'},{taskId:''},{builtinTools:[]}]) {
        assert.throws(()=>createSubagentToolPolicy({...profile,...changed}),error('tool_policy_unproven'));
      }
    });
    await check('read child uses builtin provenance and backend parent ceiling, not annotations',()=>{
      const bound = bindNativeToolPolicy(child(),f.launch);
      assert.deepEqual(bound.args,['--no-extensions','--no-mcp','--tools','read,ls,find,grep']);
      for (const name of ['read','ls','find','grep']) assert.deepEqual(bound.classify(builtin(name)),{readOnly:true,kind:'read'});
      const narrow = bindNativeToolPolicy(createSubagentToolPolicy({...profile,builtinTools:['read','edit']}),f.launch);
      assert.equal(narrow.args.at(-1),'read');assert.throws(()=>narrow.classify(builtin('ls')),error('tool_policy_denied'));
      profile.builtinTools.push('codemode');assert.deepEqual(bound.classify(builtin('read')),{readOnly:true,kind:'read'});profile.builtinTools.pop();
      for (const source of [null,{}, {source:'builtin'}, {...builtin('read').source,path:'builtin:write'},
        {...builtin('read').source,source:'extension'}, {...builtin('read').source,scope:'project'}, {...builtin('read').source,baseDir:world},
        {...builtin('read').source,path:f.control}, {...builtin('read').source,annotations:{readOnlyHint:true}}]) {
        assert.throws(()=>bound.classify({name:'read',source}),error('tool_policy_denied'));
      }
    });
    await check('default child is a leaf and denies shell/edit/write/codemode/MCP/deferred/unknown tools',()=>{
      const bound = bindNativeToolPolicy(child(),f.launch);
      for (const name of ['bash','shell','edit','write','codemode','mcp__fixture__read','tool_search','gui_subagent_spawn','gui_subagent_wait','unknown']) {
        assert.throws(()=>bound.classify(builtin(name)),error('tool_policy_denied'));
      }
      assert.throws(()=>bound.classify(control('read',f.control)),error('tool_policy_denied'));
    });
    await check('browser authority requires the exact attested CLI source and bundled contract', () => {
      const entry = path.join(world, 'extensions', 'pi-gui-browser', 'index.js');
      const schema = path.join(world, 'lib', 'browser-runtime-contract.cjs');
      fs.mkdirSync(path.dirname(entry), { recursive: true });
      fs.mkdirSync(path.dirname(schema));
      fs.writeFileSync(entry, '// browser fixture');
      fs.writeFileSync(schema, '// browser contract fixture');
      const browserPolicy = createSubagentToolPolicy(profile, entry);
      const bound = bindNativeToolPolicy(browserPolicy, f.launch);
      assert.deepEqual(bound.classify(control('gui_browser_snapshot', entry)), {readOnly:true,kind:'browser'});
      assert.throws(() => bound.classify(control('gui_browser_snapshot', f.control)), error('tool_policy_denied'));
      assert.throws(() => bound.classify(control('gui_browser_arbitrary', entry)), error('tool_policy_denied'));
      assert.throws(() => bound.classify(builtin('gui_browser_snapshot')), error('tool_policy_denied'));
      assert.throws(() => bound.classify({...control('gui_browser_snapshot', entry), source:{...control('test',entry).source,origin:'project'}}), error('tool_policy_denied'));
      fs.writeFileSync(schema, 'changed browser contract');
      assert.equal(bound.current(), false);
      assert.throws(() => bound.classify(control('gui_browser_snapshot', entry)), error('tool_policy_unavailable'));
    });
    await check('write child remains a leaf and cannot exceed the captured parent builtin permissions',()=>{
      const bound = bindNativeToolPolicy(createSubagentToolPolicy({...profile,access:'write',builtinTools:['read','edit','bash']}),f.launch);
      assert.equal(bound.args.at(-1),'read,edit,bash');assert.deepEqual(bound.classify(builtin('edit')),{readOnly:false,kind:'native-write'});
      assert.deepEqual(bound.classify(builtin('bash')),{readOnly:false,kind:'unknown'});
      for (const name of ['write','codemode','gui_subagent_spawn']) assert.throws(()=>bound.classify(builtin(name)),error('tool_policy_denied'));
      assert.throws(()=>bound.classify(control('edit',f.control)),error('tool_policy_denied'));
    });
    await check('only current bundled absolute CLI source proves all four non-writer control tools',()=>{
      const bound = bindNativeToolPolicy(parent(),f.launch);
      assert.deepEqual(bound.args,['--extension',f.control]);
      for (const name of ['gui_subagent_spawn','gui_subagent_status','gui_subagent_wait','gui_subagent_cancel']) {
        assert.deepEqual(bound.classify(control(name,f.control)),{readOnly:true,kind:'control'});
      }
      const url = control('gui_subagent_wait',f.control);url.source.path=pathToFileURL(f.control).href;
      assert.equal(bound.classify(url).kind,'control');
      for (const source of [null,{}, {...url.source,path:'index.js'}, {...url.source,path:path.join(world,'other','index.js')},
        {...url.source,source:'extension'}, {...url.source,source:f.control}, {...url.source,source:'local'},
        {...url.source,origin:'package'}, {...url.source,scope:'project'}, {...url.source,scope:'user'},
        {...url.source,baseDir:world}, {...url.source,baseDir:path.dirname(f.control)}, {...url.source,changelogPath:f.control},
        {...url.source,source:f.control,origin:'package',baseDir:path.dirname(f.control)},
        {...url.source,path:'command:fixture'}, {...url.source,path:pathToFileURL(f.control).href+'?x'}]) {
        assert.throws(()=>bound.classify({name:'gui_subagent_wait',source}),error('tool_policy_denied'));
      }
      assert.deepEqual(bound.classify(control('ordinary',f.control)),{readOnly:false,kind:'unknown'});
      assert.throws(()=>bound.classify({...control('gui_subagent_wait',f.control),readOnly:true}),error('tool_policy_denied'));
    });
    await check('parent capability also proves CLI metadata creation and propagation, not a package-shaped fixture',()=>{
      const target = path.join(f.pkg,'dist/core/resource-loader.js'), before = fs.readFileSync(target,'utf8');
      for (const [from,to] of [
        ['source:"cli"','source:"local"'], ['origin:"top-level"','origin:"package"'],
        ['this.applyExtensionSourceInfo(this.extensionsResult.extensions,metadataByPath)','this.applyExtensionSourceInfo(this.extensionsResult.extensions,new Map())'],
        ['this.findSourceInfoForPath(extension.path,undefined,metadataByPath)','this.findSourceInfoForPath(extension.path,undefined,new Map())'],
        ['createSourceInfo(resourcePath,exact)','createSourceInfo(resourcePath,{})'],
      ]) {
        assert.notEqual(before.replace(from,to),before);
        fs.writeFileSync(target,before.replace(from,to));
        assert.throws(()=>bindNativeToolPolicy(parent(),f.launch),error('tool_policy_unavailable'));
        assert.equal(bindNativeToolPolicy(child(),f.launch).classify(builtin('read')).kind,'read');
      }
      fs.writeFileSync(target,before);
      assert.deepEqual(bindNativeToolPolicy(parent(),f.launch).classify(control('gui_subagent_spawn',f.control)),{readOnly:true,kind:'control'});
    });
    await check('session policy is source-aware but cannot be promoted to parent by a control name',()=>{
      const bound = bindNativeToolPolicy(createNativeToolPolicy({role:'session'}),f.launch);
      assert.deepEqual(bound.args,[]);assert.equal(bound.classify(builtin('read')).readOnly,true);
      assert.deepEqual(bound.classify({name:'read',source:{}}),{readOnly:false,kind:'unknown'});
      assert.throws(()=>bound.classify(control('gui_subagent_wait',f.control)),error('tool_policy_denied'));
    });
    await check('source/bundled byte drift permanently invalidates a launch-bound classification',()=>{
      const target = path.join(f.pkg,'dist/core/extensions/loader.js'), before = fs.readFileSync(target,'utf8');
      const bound = bindNativeToolPolicy(parent(),f.launch);fs.appendFileSync(target,'\n// drift');
      assert.equal(bound.current(),false);assert.throws(()=>bound.classify(builtin('read')),error('tool_policy_unavailable'));
      fs.writeFileSync(target,before);const next=bindNativeToolPolicy(parent(),f.launch);
      fs.appendFileSync(f.control,'// changed bundled source\n');assert.equal(next.current(),false);
    });
    await check('every source/loadout proof is mandatory; ordinary supported:true cannot authorize a missing contract',()=>{
      for (const name of Object.keys(f.files).filter(name=>!name.endsWith('session-manager.d.ts'))) {
        const target=path.join(f.pkg,name),before=fs.readFileSync(target,'utf8');fs.writeFileSync(target,'// unknown public contract');
        assert.throws(()=>bindNativeToolPolicy(child(),f.launch),error('tool_policy_unavailable'));fs.writeFileSync(target,before);
      }
      assert.throws(()=>bindNativeToolPolicy(child(),{}),error('tool_policy_unavailable'));
      const p=parent(),target=f.control;fs.renameSync(target,target+'.old');
      assert.throws(()=>bindNativeToolPolicy(p,f.launch),error('tool_policy_unavailable'));fs.renameSync(target+'.old',target);
    });
    const scheduler=createSessionToolScheduler();
    const make=(native,options={})=>createSessionToolBridge({scheduler,launch:f.launch,getCwd:()=>world,readState:async()=>({sessionId:native}),toolPolicy:child(),bindToolPolicy:bindNativeToolPolicy,...options});
    async function fixture(native,options,fn) {const bridge=make(native,options);try{const spec=await bridge.prepare();await send(spec,'hello',{sessionId:native});await fn(bridge,spec);}finally{await bridge.dispose();bridge.confirmCleanup();}}
    const begin=(spec,native,id,evidence,extra={})=>send(spec,'begin',{sessionId:native,callId:id,toolCallId:id,readOnly:true,evidence,launchProof:spec.env.PI_GUI_TOOL_POLICY_PROOF,...extra});
    try {
      await check('bridge binds default policy every launch and rejects self-reported readOnly/source/policy',()=>fixture('child-A',{},async(bridge,spec)=>{
        assert.equal(spec.args.includes('--no-mcp'),true);assert.equal(spec.args.includes('--no-extensions'),true);
        assert.throws(()=>bridge.prepare({toolPolicy:null}),error('tool_policy_unproven'));
        assert.throws(()=>bridge.prepare({toolPolicy:parent()}),error('tool_policy_unproven'));
        assert.equal((await begin(spec,'child-A','read',builtin('read'))).ok,true);await send(spec,'end',{sessionId:'child-A',callId:'read'});
        for (const extra of [{launchProof:'foreign'},{launchProof:undefined},{source:'builtin'},{policy:{access:'write'}},{taskLease:{}},{root:world}]) {
          assert.equal((await begin(spec,'child-A','denied',builtin('read'),extra)).ok,false);
        }
        assert.equal((await begin(spec,'child-A','write',builtin('write'))).code,'tool_policy_denied');
        const next=await bridge.prepare();assert.equal(next.args.includes('--no-extensions'),true);
        assert.notEqual(next.env.PI_GUI_TOOL_POLICY_PROOF,spec.env.PI_GUI_TOOL_POLICY_PROOF);
        await send(next,'hello',{sessionId:'child-A'});
        assert.equal((await begin(next,'child-A','new',builtin('read'),{launchProof:spec.env.PI_GUI_TOOL_POLICY_PROOF})).ok,false);
        assert.equal((await begin(next,'child-A','read-new',builtin('read'))).ok,true);await send(next,'end',{sessionId:'child-A',callId:'read-new'});
        assert.equal(JSON.stringify(bridge.status()).includes(next.env.PI_GUI_TOOL_POLICY_PROOF),false);
      }));
      await check('trusted parent wait does not hold writer while child writes; forged control cannot bypass',()=>fixture('parent',{toolPolicy:parent()},async(parentBridge,parentSpec)=>fixture('writer',{toolPolicy:createSubagentToolPolicy({...profile,access:'write'})},async(childBridge,childSpec)=>{
        assert.equal((await begin(parentSpec,'parent','wait',control('gui_subagent_wait',f.control))).ok,true);
        assert.equal((await begin(childSpec,'writer','write',builtin('write'),{readOnly:true})).ok,true);
        assert.equal((await begin(parentSpec,'parent','fake',builtin('gui_subagent_wait'))).ok,false);
        await send(childSpec,'end',{sessionId:'writer',callId:'write'});await send(parentSpec,'end',{sessionId:'parent',callId:'wait'});
        assert.equal(scheduler.busy(),false);
      })));
      await check('concurrent shell blocks only the spawn and explains how to retry it alone',()=>fixture('parallel',{toolPolicy:parent()},async(bridge,spec)=>{
        const hooks=new Map(), spawn=control('gui_subagent_spawn',f.control);
        const installed=installToolGuard({on:(name,fn)=>hooks.set(name,fn),getActiveTools:()=>['read',spawn.name],
          getAllTools:()=>[spawn,builtin('read')].map(({name,source})=>({name,sourceInfo:source}))},
          {policyProof:spec.env.PI_GUI_TOOL_POLICY_PROOF,url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN});
        const call=toolCallId=>hooks.get('tool_call')({toolName:spawn.name,toolCallId,input:{}},
          {cwd:world,sessionManager:{getSessionId:()=> 'parallel'}});
        try {
          assert.equal((await begin(spec,'parallel','shell',builtin('bash'))).ok,true);
          const blocked=await call('blocked');
          assert.equal(blocked.block,true);assert.match(blocked.reason,/retry.*separately/i);
          assert.throws(()=>bridge.captureParentBuiltins('blocked'),error('tool_policy_unproven'));
          await hooks.get('tool_execution_end')({toolCallId:'blocked'});
          await send(spec,'end',{sessionId:'parallel',callId:'shell'});
          assert.equal(await call('alone'),undefined);
          assert.deepEqual(bridge.captureParentBuiltins('alone'),['read']);
          await hooks.get('tool_execution_end')({toolCallId:'alone'});
        } finally {installed.dispose();}
      }));
      await check('parent control and shell cannot overlap in either registration order, including queued shell',async()=>{
        const waiting=Promise.withResolvers();
        await fixture('order',{toolPolicy:parent(),onEvent:e=>{if(e.waiting)waiting.resolve();}},async(bridge,spec)=>{
          const wait=id=>begin(spec,'order',id,control('gui_subagent_wait',f.control));
          const shell=id=>begin(spec,'order',id,builtin('bash'));
          const end=callId=>send(spec,'end',{sessionId:'order',callId});
          assert.equal((await wait('control')).ok,true);
          assert.equal((await shell('second')).code,'tool_writer_busy');
          assert.equal((await begin(spec,'order','reader',builtin('read'))).ok,true);
          await end('reader');await end('control');
          const holder=scheduler.channel(world);
          await holder.acquire('hold');
          const queued=shell('queued');
          try {
            await waiting.promise;
            assert.equal((await wait('second-control')).code,'tool_writer_busy');
          } finally { holder.close(true); }
          assert.equal((await queued).ok,true);
          await end('queued');
          assert.equal(bridge.ready(),true);
        });
      });
      await check('control nested under a parent writer is refused instead of creating a child wait cycle',()=>fixture('parent-nested',{toolPolicy:parent()},async(bridge,spec)=>{
        assert.equal((await begin(spec,'parent-nested','codemode',builtin('codemode'),{readOnly:true})).ok,true);
        assert.equal((await begin(spec,'parent-nested','nested-wait',control('gui_subagent_wait',f.control))).code,'tool_writer_busy');
        assert.equal((await begin(spec,'parent-nested','nested-spawn',control('gui_subagent_spawn',f.control),{registry:[builtin('read')]})).code,'tool_writer_busy');
        await send(spec,'end',{sessionId:'parent-nested',callId:'codemode'});
        assert.equal((await begin(spec,'parent-nested','direct-wait',control('gui_subagent_wait',f.control))).ok,true);
        await send(spec,'end',{sessionId:'parent-nested',callId:'direct-wait'});
      }));
      await check('guard sends registry proof, rejects missing/duplicate sources, and rechecks after awaited grant',()=>fixture('guard',{},async(bridge,spec)=>{
        const hooks=new Map();let tool={name:'read',sourceInfo:{...builtin('read').source}},mode='good',drift=false;
        const installed=installToolGuard({on:(type,fn)=>hooks.set(type,fn),getAllTools:()=>mode==='duplicate'?[tool,tool]:mode==='missing'?[]:[tool]},
          {url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN,policyProof:spec.env.PI_GUI_TOOL_POLICY_PROOF,
            post:async(action,body,options)=>{const value=await toolTransport({url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN},action,body,options);if(drift&&action==='begin')tool.sourceInfo.path=f.control;return value;}});
        const ctx={cwd:world,sessionManager:{getSessionId:()=> 'guard'}};
        try {
          await hooks.get('tool_call')({toolName:'read',toolCallId:'good'},ctx);await hooks.get('tool_execution_end')({toolCallId:'good'});
          for (const value of ['duplicate','missing']) {mode=value;await assert.rejects(()=>hooks.get('tool_call')({toolName:'read',toolCallId:value},ctx),error('tool_policy_denied'));}
          mode='good';tool.sourceInfo=control('read',f.control).source;
          await assert.rejects(()=>hooks.get('tool_call')({toolName:'read',toolCallId:'override'},ctx),error('tool_policy_denied'));await hooks.get('tool_execution_end')({toolCallId:'override'});
          tool.sourceInfo={...builtin('read').source};drift=true;
          await assert.rejects(()=>hooks.get('tool_call')({toolName:'read',toolCallId:'drift'},ctx),error('stale_runtime'));
          assert.equal(installed.status().leases,1);await hooks.get('tool_execution_end')({toolCallId:'drift'});assert.equal(installed.status().leases,0);
        } finally {installed.dispose();}
      }));
      await check('parent builtin snapshot is closed, call-bound and revoked by end/Stop/settled/relaunch',()=>fixture('snapshot',{toolPolicy:parent()},async(bridge,spec)=>{
        const spawn = control('gui_subagent_spawn',f.control), registry = [builtin('read'),builtin('bash')];
        assert.throws(()=>bridge.captureParentBuiltins('spawn'),error('tool_policy_unproven'));
        for (const extra of [{},{registry:null},{registry:[builtin('read'),builtin('read')]},
          {registry:[control('read',f.control)]},{registry:[builtin('codemode')]},{registry:[{...builtin('read'),extra:true}]}]) {
          assert.equal((await begin(spec,'snapshot','invalid',spawn,extra)).code,'tool_policy_denied');
        }
        assert.equal((await begin(spec,'snapshot','read',builtin('read'),{registry})).code,'tool_policy_denied');
        assert.equal((await begin(spec,'snapshot','spawn',spawn,{registry})).ok,true);
        const ceiling=bridge.captureParentBuiltins('spawn');assert.deepEqual(ceiling,['read','bash']);assert.equal(Object.isFrozen(ceiling),true);
        assert.throws(()=>bridge.captureParentBuiltins('different'),error('tool_policy_unproven'));
        await send(spec,'end',{sessionId:'snapshot',callId:'spawn'});
        assert.throws(()=>bridge.captureParentBuiltins('spawn'),error('tool_policy_unproven'));
        assert.equal((await begin(spec,'snapshot','paused',spawn,{registry})).ok,true);bridge.pause();
        assert.throws(()=>bridge.captureParentBuiltins('paused'),error('tool_policy_unproven'));
        bridge.observe({type:'agent_settled'});bridge.resume();
        assert.throws(()=>bridge.captureParentBuiltins('paused'),error('tool_policy_unproven'));
        assert.equal((await begin(spec,'snapshot','old',spawn,{registry})).ok,true);
        const next=await bridge.prepare();await send(next,'hello',{sessionId:'snapshot'});
        assert.throws(()=>bridge.captureParentBuiltins('old'),error('tool_policy_unproven'));
        assert.equal((await begin(next,'snapshot','old-token',spawn,{registry,launchProof:spec.env.PI_GUI_TOOL_POLICY_PROOF})).ok,false);
      }));
      await check('spawn approval applies once per parent call, not once per child, and never carries over',async()=>{
        let enabled=true,approved=true,confirms=0;
        await fixture('spawn-approval',{toolPolicy:parent(),requireToolApproval:()=>enabled},async(bridge,spec)=>{
          const hooks=new Map(),spawn=control('gui_subagent_spawn',f.control);
          const installed=installToolGuard({on:(type,fn)=>hooks.set(type,fn),getActiveTools:()=>['read',spawn.name],
            getAllTools:()=>[spawn,builtin('read')].map(({name,source})=>({name,sourceInfo:source}))},
            {policyProof:spec.env.PI_GUI_TOOL_POLICY_PROOF,url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN});
          const ctx={cwd:world,sessionManager:{getSessionId:()=> 'spawn-approval'},ui:{confirm:async()=>{confirms++;return approved;}}};
          const call=toolCallId=>hooks.get('tool_call')({toolName:spawn.name,toolCallId,
            input:{tasks:['a','b','c'].map(key=>({key,task:key}))}},ctx);
          try {
            assert.equal(await call('batch'),undefined);
            assert.deepEqual(bridge.captureParentBuiltins('batch'),['read']);
            assert.equal(confirms,1);await hooks.get('tool_execution_end')({toolCallId:'batch'});
            approved=false;assert.equal((await call('denied')).block,true);
            assert.throws(()=>bridge.captureParentBuiltins('denied'),error('tool_policy_unproven'));
            assert.equal(confirms,2);
            enabled=false;assert.equal(await call('optional'),undefined);
            assert.equal(confirms,2);await hooks.get('tool_execution_end')({toolCallId:'optional'});
          } finally {installed.dispose();}
        });
      });
      await check('guard captures only active builtins and refuses registry drift after grant',()=>fixture('registry-guard',{toolPolicy:parent()},async(bridge,spec)=>{
        const hooks=new Map(), spawn=control('gui_subagent_spawn',f.control);
        let active=['read','gui_subagent_spawn'], drift=false;
        const installed=installToolGuard({on:(type,fn)=>hooks.set(type,fn),getActiveTools:()=>active,
          getAllTools:()=>[spawn,builtin('read'),builtin('write')].map(({name,source})=>({name,sourceInfo:source}))},
          {policyProof:spec.env.PI_GUI_TOOL_POLICY_PROOF,post:async(action,body,options)=>{
            const value=await toolTransport({url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN},action,body,options);
            if(drift&&action==='begin')active=['write','gui_subagent_spawn'];return value;
          }});
        const ctx={cwd:world,sessionManager:{getSessionId:()=> 'registry-guard'}};
        try {
          await hooks.get('tool_call')({toolName:'gui_subagent_spawn',toolCallId:'capture'},ctx);
          assert.deepEqual(bridge.captureParentBuiltins('capture'),['read']);
          await hooks.get('tool_execution_end')({toolCallId:'capture'});
          drift=true;await assert.rejects(()=>hooks.get('tool_call')({toolName:'gui_subagent_spawn',toolCallId:'drift'},ctx),error('stale_runtime'));
          await hooks.get('tool_execution_end')({toolCallId:'drift'});
          assert.throws(()=>bridge.captureParentBuiltins('drift'),error('tool_policy_unproven'));
        } finally {installed.dispose();}
      }));
      await check('binding fake policy, missing composition binder or unproved native source is fail-closed before prompt',async()=>{
        const bridge=make('no-policy',{toolPolicy:{}});try{await assert.rejects(()=>bridge.prepare(),error('tool_policy_unproven'));}finally{await bridge.dispose();bridge.confirmCleanup();}
        const noBinder=createSessionToolBridge({scheduler,launch:f.launch,getCwd:()=>world,readState:async()=>({sessionId:'no-binder'}),toolPolicy:child(),supported:true});
        try{await assert.rejects(()=>noBinder.prepare(),error('tool_policy_unproven'));assert.equal(noBinder.ready(),false);}finally{await noBinder.dispose();noBinder.confirmCleanup();}
        const target=path.join(f.pkg,'dist/main.js'),before=fs.readFileSync(target,'utf8');fs.writeFileSync(target,'// unknown');
        const unproven=make('bad-source',{supported:true});try{await assert.rejects(()=>unproven.prepare(),error('tool_policy_unavailable'));assert.equal(unproven.ready(),false);}finally{fs.writeFileSync(target,before);await unproven.dispose();unproven.confirmCleanup();}
      });
    } finally {scheduler.dispose();}
    console.log(`Native subagent tool policy: ${passed}/${passed} scenarios, ${assertions} assertions, 0 skipped`);
  } finally {fs.rmSync(world,{recursive:true,force:true});}
}
if (require.main === module) run().catch(e=>{console.error(e);process.exitCode=1;});
