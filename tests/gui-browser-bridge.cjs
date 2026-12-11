let assertions = 0;
const assert = new Proxy(require('node:assert/strict'), {get(target,key) {
  const method = target[key];
  return typeof method === 'function' ? (...args) => { const result = method(...args); assertions++; return result; } : method;
}});
const {randomUUID}=require('node:crypto');
const http=require('node:http');
const {createBrowserAgentBridge}=require('../electron/browser-agent-bridge.cjs');
async function runtimePermitBudget() {
  let target = { tabId:'tab', generation:1, documentGeneration:1, revision:1 };
  const agent = { status:() => ({available:true}), target:() => ({...target}), invalidate() {}, setEnabled() {}, execute:async () => ({ok:true}) };
  let clock = Date.now();
  const bridge = createBrowserAgentBridge({agent,runtime:true,bodyTimeoutMs:60000,now:() => clock});
  await bridge.start();
  const master = bridge.connection();
  async function call(endpoint, body, token) {
    const response = await fetch(master.url + endpoint,{method:'POST',headers:{'X-Pi-Browser-Token':token || master.token},body:JSON.stringify(body)});
    return {status:response.status,...await response.json()};
  }
  try {
    const session = await call('/session',{requestId:'session'});
    let accepted = 0, denied = 0, first;
    const started = performance.now();
    for (let i = 0; i < 5000; i++) {
      const state = await call('/state',{requestId:'burst-' + i},session.token);
      if (state.ok) { accepted++; first ||= state; } else { assert.equal(state.code,'busy'); denied++; }
    }
    assert.ok(accepted <= 256, `retained permits ${accepted}`);
    assert.equal(accepted + denied,5000);
    assert.equal((await call('/state',{requestId:'burst-0'},session.token)).code,'busy');
    assert.equal((await call('/action',{...first,requestId:'burst-0',action:'status',args:{}},session.token)).ok,true);
    assert.equal((await call('/action',{...first,requestId:'burst-0',action:'status',args:{}},session.token)).ok,false);
    assert.equal((await call('/state',{requestId:'after-consume'},session.token)).ok,true);
    target = {...target,documentGeneration:2};
    assert.equal((await call('/state',{requestId:'new-document'},session.token)).ok,true);
    target = {tabId:'t'.repeat(128),generation:'g'.repeat(128),documentGeneration:'d'.repeat(128),revision:'r'.repeat(128)};
    let byteLimited = 0;
    for (let i = 0; i < 256; i++) {
      const state = await call('/state',{requestId:'bytes-' + i},session.token);
      if (state.ok) byteLimited++;
      else assert.equal(state.code,'busy');
    }
    assert.ok(byteLimited > 0 && byteLimited < 256, `byte-bound permits ${byteLimited}`);
    await call('/invalidate',{requestId:'clear'});
    assert.equal((await call('/state',{requestId:'after-invalidate'},session.token)).ok,true);
    clock += 5001;
    assert.equal((await call('/state',{requestId:'after-max-ttl'},session.token)).ok,true);
    console.log(`Runtime Browser permits: accepted ${accepted}, denied ${denied}, requests 5000, elapsed ${Math.round(performance.now()-started)}ms`);
    console.log(`Runtime Browser permit byte budget: ${byteLimited} large-target permits below 65536 bytes`);
  } finally { await bridge.stop(); }
  const expiring = createBrowserAgentBridge({agent,runtime:true,bodyTimeoutMs:30});
  await expiring.start();
  const connection = expiring.connection();
  const request = async (endpoint,body,token=connection.token) => {
    const response = await fetch(connection.url+endpoint,{method:'POST',headers:{'X-Pi-Browser-Token':token},body:JSON.stringify(body)});
    return response.json();
  };
  try {
    const session = await request('/session',{requestId:'session'});
    const state = await request('/state',{requestId:'expiring'},session.token);
    assert.equal(state.ok,true);
    await new Promise(resolve => setTimeout(resolve,65));
    assert.equal((await request('/action',{...state,requestId:'expiring',action:'status',args:{}},session.token)).code,'cancelled');
    assert.equal((await request('/state',{requestId:'after-expiry'},session.token)).ok,true);
    const next = await request('/session',{requestId:'new-owner'});
    assert.equal((await request('/state',{requestId:'old-owner'},session.token)).ok,false);
    assert.equal((await request('/state',{requestId:'new-owner-state'},next.token)).ok,true);
  } finally { await expiring.stop(); }
}
(async()=>{
  let calls=0, invalidations=0, enabled=false;
  const agent={status:()=>({generation:1}),invalidate:()=>invalidations++,setEnabled:value=>{enabled=value;},execute:async(req,{signal})=>{calls++;if(req.args.url==='http://localhost/wait')await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error(),{code:'cancelled'})),{once:true}));return {ok:true};}};
  const bridge=createBrowserAgentBridge({agent,timeoutMs:40,bodyTimeoutMs:120,maxPayloadBytes:256});await bridge.start();
  const master=bridge.connection();
  async function call(endpoint,body={},token=master.token,headers={}) { const response=await fetch(master.url+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Pi-Browser-Token':token,...headers},body:JSON.stringify({requestId:randomUUID(),...body})});return {status:response.status,...await response.json()}; }
  function slow(endpoint,token,body){let req;const result=new Promise((resolve,reject)=>{req=http.request(master.url+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Pi-Browser-Token':token}},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>{try{resolve({status:res.statusCode,...JSON.parse(text)});}catch(err){reject(err);}});});req.on('error',reject);req.write(body.slice(0,10));});return {result,finish:()=>req.end(body.slice(10))};}
  try{
    assert.equal((await call('/session',{},'wrong')).status,403);
    assert.equal((await call('/session',{},master.token,{Origin:'http://localhost'})).status,403);
    const first=await call('/session');assert.notEqual(first.token,master.token);assert.equal(first.token.length,64);assert.equal(enabled,false);
    const token=first.token;
    assert.equal((await call('/session',{},token)).status,403);
    const state=await call('/state',{},token);assert.equal(state.generation,1);
    const action={action:'status',args:{},generation:1,epoch:state.epoch};
    assert.equal((await call('/action',action,token)).ok,true);assert.equal(calls,1);
    assert.equal((await call('/action',{...action,action:'eval'},token)).code,'unknown_action');
    assert.equal((await call('/action',{...action,args:{script:'secret'}},token)).code,'invalid_request');
    assert.equal((await call('/action',{...action,generation:0},token)).code,'stale_browser_generation');
    const id=randomUUID();assert.equal((await call('/action',{...action,requestId:id},token)).ok,true);assert.equal((await call('/action',{...action,requestId:id},token)).code,'busy');
    assert.equal((await call('/action',{...action,action:'open',args:{url:'http://localhost/wait'}},token)).code,'timeout');
    assert.equal((await call('/action',{...action,args:{extra:'a'.repeat(400)}},token)).status,413);
    const cancelledId=randomUUID();await call('/cancel',{requestId:cancelledId},token);
    assert.equal((await call('/action',{...action,requestId:cancelledId},token)).code,'cancelled');
    const waiting=call('/action',{...action,action:'open',args:{url:'http://localhost/wait'}},token);
    await new Promise(resolve=>setTimeout(resolve,5));
    const queued=call('/action',action,token);
    await call('/invalidate');
    assert.equal((await waiting).code,'cancelled');assert.equal((await queued).code,'cancelled');
    await call('/invalidate');assert.equal((await call('/action',action,token)).code,'cancelled');
    const oldSlow=slow('/state',token,JSON.stringify({requestId:randomUUID()}));await new Promise(resolve=>setTimeout(resolve,5));
    const next=await call('/session');oldSlow.finish();assert.equal((await oldSlow.result).status,403);
    assert.notEqual(next.token,token);assert.equal((await call('/state',{},token)).status,403);assert.ok(invalidations>=3);
    const deadline=slow('/state',next.token,JSON.stringify({requestId:randomUUID()}));assert.equal((await deadline.result).code,'timeout');
    await runtimePermitBudget();
    console.log(`gui-browser-bridge: ${assertions}/${assertions} assertions passed`);
  }finally{await bridge.stop();}
})().catch(error=>{console.error(error);process.exitCode=1;});
