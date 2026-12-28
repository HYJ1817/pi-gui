/* P25.2 native quota: public SDK and HTTP fixtures only, real private Worker. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const SECRET = 'native-quota-private-key-fixture';
let pass = 0;
function check(name, fn) { fn(); pass++; console.log('  ok ' + name); }

async function checkNativeCache({ manager, providers, adapter, state, gates, wires, changeInstance }) {
  const a = randomUUID(), b = randomUUID();
  const sample = amount => ({ payload: { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: String(amount) }] } });
  async function read(context, force = false) {
    const response = { writeHead(code) { this.code = code; }, end(body) { this.body = body; } };
    await manager.handle({ method: 'GET' }, response, new URL('http://fixture/api/quota/deepseek?context=' + context + (force ? '&force=1' : '')));
    assert.equal(response.code, 200);
    assert.ok(!response.body.includes(context) && !response.body.includes(SECRET));
    return JSON.parse(response.body);
  }
  // Explicit checkpoints avoid racing worker startup, credential reads and HTTP.
  async function hold(context, stage, amount, index = 0, extra = {}) {
    Atomics.store(gates, index, 0);
    state({ ...sample(amount), stage, index, ...extra });
    const request = read(context, extra.force);
    await Atomics.waitAsync(gates, index, 0, 5000).value;
    assert.equal(Atomics.load(gates, index), 1, stage + ' checkpoint');
    return { request, release() { Atomics.store(gates, index, 2); Atomics.notify(gates, index); } };
  }
  const slow = await hold(a, 'auth', 11);
  state(sample(22));
  const fast = await read(b);
  state(sample(11));
  slow.release();
  const late = await slow.request;
  const reopened = await read(b);
  check('native slow authentication keeps its own result without replacing another context', () => {
    assert.equal(fast.quota.balance.amount, 22);
    assert.equal(late.quota.balance?.amount, 11);
    assert.equal(reopened.cached, true);
    assert.equal(reopened.quota.balance.amount, 22);
  });

  for (const oldFirst of [true, false]) {
    const old = await hold(a, 'fetch', 11);
    const current = await hold(b, 'fetch', 33, 1);
    (oldFirst ? old : current).release();
    await (oldFirst ? old : current).request;
    (oldFirst ? current : old).release();
    const results = await Promise.all([old.request, current.request]);
    const latest = await read(b);
    check('native context isolation, ' + (oldFirst ? 'old' : 'new') + ' finishes first', () => {
      assert.deepEqual(results.map(r => r.quota.balance.amount), [11, 33]);
      assert.equal(latest.cached, true);
      assert.equal(latest.quota.balance.amount, 33);
    });
  }

  for (const stage of ['auth', 'fetch']) {
    const old = await hold(a, stage, 11);
    manager.clearCache(stage === 'auth' ? undefined : 'deepseek');
    old.release();
    await old.request;
    state(sample(44));
    const current = await read(a);
    check('native clear during ' + stage + ' revokes late cache writes', () => {
      assert.equal(current.cached, false);
      assert.equal(current.quota.balance.amount, 44);
    });
    manager.clearCache();
  }

  const results = [];
  for (const [key, amount] of [['A', 11], ['B', 22], ['A', 33], ['A', 44]]) {
    state({ key: SECRET + key, ...sample(amount) });
    results.push(await read(a));
  }
  check('native same context rechecks resolved A/B/A credentials before reusing cache', () => {
    assert.deepEqual(results.map(r => r.quota.balance.amount), [11, 22, 33, 33]);
    assert.deepEqual(results.map(r => r.cached), [false, false, false, true]);
  });
  const expired = await adapter.quota('deepseek', { context: a, ttlMs: 0 });
  check('native context does not override TTL', () => assert.equal(expired.quota.balance.amount, 44));
  state({ missing: true });
  const missing = await read(a);
  state({ key: SECRET + 'A', ...sample(55) });
  const restored = await read(a);
  check('native missing credential invalidates the previous successful query', () => {
    assert.equal(missing.quota.status, 'auth_error');
    assert.equal(restored.cached, false);
    assert.equal(restored.quota.balance.amount, 55);
  });

  const earlier = await hold(a, 'auth', 11);
  state({ key: SECRET + 'B', ...sample(22) });
  await read(a);
  state(sample(11));
  earlier.release();
  const earlierResult = await earlier.request;
  state({ key: SECRET + 'B', ...sample(33) });
  const stillB = await read(a);
  check('out-of-order credential resolution cannot evict the newer identity', () => {
    assert.equal(earlierResult.quota.balance.amount, 11);
    assert.equal(stillB.cached, true);
    assert.equal(stillB.quota.balance.amount, 22);
  });
  providers.deepseek = {};
  const custom = await read(a);
  delete providers.deepseek;
  const nativeAgain = await read(a);
  check('native to custom to native invalidates the original native slot', () => {
    assert.equal(custom.quota.status, 'auth_error');
    assert.equal(nativeAgain.cached, false);
    assert.equal(nativeAgain.quota.balance.amount, 33);
  });
  const delayed = await hold(a, 'auth', 11, 0, { force: true });
  state(sample(33));
  await read(a, true);
  state({ status: 503 });
  delayed.release();
  await delayed.request;
  const valid = await read(a);
  check('older force with slow auth cannot cache a late error over newer success', () => {
    assert.equal(valid.cached, true);
    assert.equal(valid.quota.balance?.amount, 33);
  });
  const lost = await hold(a, 'auth', 0, 0, { authError: true });
  const overlapping = await hold(a, 'auth', 55, 1);
  lost.release();
  const rejected = await lost.request;
  state(sample(55));
  overlapping.release();
  const confirmed = await overlapping.request;
  check('overlapping auth failure revokes cached credentials before recovery', () => {
    assert.equal(rejected.quota.status, 'auth_error');
    assert.equal(confirmed.cached, false);
    assert.equal(confirmed.quota.balance?.amount, 55);
  });
  const oldWorker = await hold(b, 'fetch', 11);
  changeInstance();
  oldWorker.release();
  const stale = await oldWorker.request;
  check('SDK identity change without another call still rejects the old result', () =>
    assert.equal(stale.quota.status, 'unavailable'));
  manager.clearCache();
  const pending = await hold(b, 'fetch', 11);
  changeInstance();
  state(sample(55));
  const fresh = await read(b);
  const replaced = await pending.request;
  check('native SDK instance change retires pending work and cache', () => {
    assert.equal(replaced.quota.status, 'unavailable');
    assert.equal(fresh.cached, false);
    assert.equal(fresh.quota.balance.amount, 55);
    assert.ok([a, b].every(id => !JSON.stringify(wires).includes(id)));
  });
}

(async () => {
  const { createQuotaManager } = await import('../server/quota.js');
  const { createAuthSdk, publicNativeQuota } = await import('../server/provider-auth-sdk.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-quota-'));
  const wires = [], streams = [], parentLogs = [];
  const gates = new Int32Array(new SharedArrayBuffer(8));
  let instance = 'fixture';
  let adapter;
  const originalStdout = process.stdout.write, originalStderr = process.stderr.write;
  process.stdout.write = function(chunk, ...args) { parentLogs.push(String(chunk)); return originalStdout.call(this, chunk, ...args); };
  process.stderr.write = function(chunk, ...args) { parentLogs.push(String(chunk)); return originalStderr.call(this, chunk, ...args); };
  const unsupported = ['openai','anthropic','google','moonshotai','moonshotai-cn','minimax','minimax-cn','mistral','groq','xai','siliconflow'];
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.0', type: 'module', exports: { '.': './index.js' } }));
    fs.writeFileSync(path.join(dir, 'index.js'), `
import fs from 'node:fs';
import { workerData } from 'node:worker_threads';
const secret=${JSON.stringify(SECRET)};
const stateFile=${JSON.stringify(path.join(dir, 'state.json'))};
function state(){return JSON.parse(fs.readFileSync(stateFile,'utf8'));}
async function checkpoint({stage,index},target){
 if(stage!==target)return;
 const gates=workerData.gates;
 Atomics.store(gates,index,1); Atomics.notify(gates,index);
 if(await Atomics.waitAsync(gates,index,1,8000).value==='timed-out')throw Error('fixture stalled');
}
globalThis.fetch=async(url,options)=>{
 const s=state(); if(options.headers.Authorization!=='Bearer '+(s.key||secret))throw Error(secret);
 if(!['https://api.deepseek.com/user/balance','https://openrouter.ai/api/v1/key'].includes(url))throw Error('wrong endpoint');
 if(Object.keys(options).some(k=>!['headers','signal'].includes(k))||Object.keys(options.headers).some(k=>!['Authorization','Accept'].includes(k)))throw Error('unexpected request field');
 await checkpoint(s,'fetch');
 fs.appendFileSync(${JSON.stringify(path.join(dir, 'requests'))},url+'\\n');
 console.log(secret); console.error(secret);
 if(s.delay)await new Promise(r=>setTimeout(r,s.delay));
 if(s.error){const e=Error(secret);e.name=s.error;throw e;}
 return {ok:(s.status||200)===200,status:s.status||200,json:async()=>{if(s.invalidJson)throw Error(secret);return s.payload;}};
};
export class ModelRuntime{
 static async create(options){if(options.allowModelNetwork!==false||options.refreshOnCreate!==false)throw Error('network enabled');if(process.env.PI_GUI_TOKEN)throw Error(secret);return new ModelRuntime();}
 getProviders(){return [{id:'deepseek',name:'DeepSeek',baseUrl:'https://api.deepseek.com',auth:{apiKey:{name:'Key'}}},{id:'openrouter',name:'OpenRouter',baseUrl:'https://openrouter.ai/api/v1',auth:{apiKey:{name:'Key'}}},...${JSON.stringify(unsupported)}.map(id=>({id,name:id,auth:{apiKey:{name:'Key'}}}))];}
 async listCredentials(){return [];}
 async checkAuth(id,{signal}={}){const s=state();if(s.checkHang)await new Promise((r,j)=>{signal.addEventListener('abort',()=>j(Error(secret)),{once:true});});if(s.checkError)throw Error(secret);return s.missing?undefined:{type:s.other?'other':s.oauth?'oauth':'api_key'};}
 async getAuth(){const s=state();await checkpoint(s,'auth');if(s.authError)throw Error(secret);return {auth:s.noApiKey?{headers:{Authorization:secret}}:{apiKey:s.key||secret},env:{SECRET:secret},source:secret};}
 async login(id,type,{notify}){notify({type:'progress'});await new Promise(r=>setTimeout(r,150));} async logout(){}
}
`);
    function state(s = {}) { fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ payload: { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '0' }, { currency: 'USD', total_balance: '2' }] }, ...s })); }
    state();
    adapter = createAuthSdk({ resolvePackageDir: () => dir, identityKey: () => instance, env: { ...process.env, PI_GUI_TOKEN: SECRET }, workerFactory(source, entry, env) {
      const instrumented = source.replace('slot.result = result;', `slot.result = result; parentPort.postMessage({type:'fixture-cache',hashed:/^[a-f0-9]{64}$/.test(slot.identity)&&(owner.context===null||/^[a-f0-9]{64}$/.test(owner.context)),containsSecret:JSON.stringify(owner).includes(${JSON.stringify(SECRET)})});`);
      const worker = new Worker(instrumented, { eval: true, workerData: { ...entry, gates }, env, stdout: true, stderr: true });
      worker.on('message', m => wires.push(m)); worker.stdout.on('data', b => streams.push(String(b))); worker.stderr.on('data', b => streams.push(String(b))); return worker;
    } });
    const providers = {};
    const manager = createQuotaManager({ readModelsConfig: () => ({ providers }), nativeAdapter: adapter,
      fetchFn: async () => { throw Error('unexpected custom request'); } });
    const native = await manager.getQuota('deepseek');
    check('native DeepSeek exists without models.json and queries in worker', () => { assert.equal(native.ok, true); assert.equal(native.quota.status, 'ok'); assert.equal(native.providerExists, true); assert.equal(native.quotaSupported, true); assert.equal(native.credentialAvailable, true); assert.equal(native.quotaQuerySucceeded, true); });
    check('native real zero and currencies stay separate', () => { assert.equal(native.quota.balance.amount, 0); assert.equal(native.quota.balances.length, 2); });
    const cached = await manager.getQuota('deepseek'); check('private native cache hit', () => assert.equal(cached.cached, true));
    state({ key: SECRET + '-rotated', payload: { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9' }] } });
    const rotated = await manager.getQuota('deepseek'); check('native resolved credential identity invalidates cache', () => { assert.equal(rotated.cached, false); assert.equal(rotated.quota.balance.amount, 9); });
    state({ key: SECRET + '-parallel', delay: 25 });
    const beforeCount = fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length;
    await Promise.all([manager.getQuota('deepseek', { force: true }), manager.getQuota('deepseek', { force: true })]);
    const afterCount = fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length;
    check('native same credential concurrent requests share private fetch', () => assert.equal(afterCount - beforeCount, 1));
    await checkNativeCache({ manager, providers, adapter, state, gates, wires, changeInstance() { instance += '-replacement'; } });
    const beforeUnsupported = fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length;
    for (const id of unsupported) { const result = await manager.getQuota(id); check(id + ' exists but has no verified adapter', () => { assert.equal(result.ok, true); assert.equal(result.quota.status, 'unsupported'); assert.equal(result.providerExists, true); assert.equal(result.quotaSupported, false); assert.equal(result.quotaQuerySucceeded, false); }); }
    const unknown = await manager.getQuota('not-a-provider'); check('unknown provider is not found', () => { assert.equal(unknown.ok, false); assert.equal(unknown.providerExists, false); });
    check('unsupported and unknown states do not query HTTP', () => assert.equal(fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length, beforeUnsupported));
    for (const [name, s, expected] of [
      ['401', { status: 401 }, 'auth_error'], ['403', { status: 403 }, 'auth_error'],
      ['500', { status: 500 }, 'unavailable'], ['timeout', { error: 'AbortError' }, 'unavailable'],
      ['network', { error: 'TypeError' }, 'unavailable'], ['invalid JSON', { invalidJson: true }, 'error'],
      ['malformed object', { payload: {} }, 'error'], ['missing credential', { missing: true }, 'auth_error'],
      ['OAuth without resolved API Key', { oauth: true, noApiKey: true }, 'unsupported'], ['auth failure', { authError: true }, 'auth_error'],
      ['future credential without resolved API Key', { other: true, noApiKey: true }, 'unsupported'],
    ]) { state(s); const result = await manager.getQuota('deepseek', { force: true }); check(name + ' native state is safe', () => { assert.equal(result.quota.status, expected); assert.equal(result.quotaQuerySucceeded, false); assert.ok(!JSON.stringify(result).includes(SECRET)); }); }
    state({ payload: { data: { limit: null, limit_remaining: null, usage: 0 } } });
    const router = await manager.getQuota('openrouter', { force: true }); check('OpenRouter key usage with no limit is not account balance', () => { assert.equal(router.quota.status, 'ok'); assert.equal(router.quota.balance, null); assert.equal(router.quota.windows.limit, null); assert.equal(router.quota.windows.used, 0); assert.equal(router.quota.kind, 'key-quota'); });
    state({ oauth: true, payload: { data: { limit: 10, limit_remaining: 8, usage: 2 } } });
    const oauthRouter = await manager.getQuota('openrouter', { force: true });
    check('OpenRouter OAuth uses Pi final AuthResult API Key', () => {
      assert.equal(oauthRouter.quota.status, 'ok'); assert.equal(oauthRouter.quota.kind, 'key-quota');
      for (const fact of ['providerExists','quotaSupported','credentialAvailable','quotaQuerySucceeded']) assert.equal(oauthRouter[fact], true);
      assert.equal(oauthRouter.quota.balance.amount, 8); assert.ok(!JSON.stringify(oauthRouter).includes(SECRET));
    });
    const response = { writeHead(code) { this.code = code; }, end(body) { this.body = body; } };
    await manager.handle({ method: 'GET' }, response, new URL('http://fixture/api/quota/openrouter?force=1'));
    check('OAuth HTTP/Renderer projection contains no credential', () => { assert.equal(response.code, 200); assert.equal(JSON.parse(response.body).quota.status, 'ok'); assert.ok(!response.body.includes(SECRET)); });
    check('OAuth worker wire and parent diagnostics/logs contain no credential', () => { assert.ok(!JSON.stringify(wires).includes(SECRET)); assert.ok(!parentLogs.join('').includes(SECRET)); });
    state({ oauth: true, noApiKey: true });
    const noKeyCount = fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length;
    const unsuitableRouter = await manager.getQuota('openrouter', { force: true });
    check('OAuth final AuthResult without API Key is unsupported without HTTP', () => { assert.equal(unsuitableRouter.quota.status, 'unsupported'); assert.equal(unsuitableRouter.providerExists, true); assert.equal(unsuitableRouter.quotaQuerySucceeded, false); assert.equal(fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length, noKeyCount); assert.ok(!JSON.stringify(unsuitableRouter).includes(SECRET)); });
    check('unsuitable OAuth preserves credential existence in worker and public facts', () => {
      const expected = { providerExists: true, quotaSupported: true, credentialAvailable: true, quotaQuerySucceeded: false };
      const workerResult = wires.findLast(m => m.result?.quota?.providerId === 'openrouter' && m.result.quota.status === 'unsupported')?.result;
      assert.ok(workerResult);
      for (const result of [workerResult, unsuitableRouter]) for (const facts of [result, result.quota]) {
        for (const [name, value] of Object.entries(expected)) assert.equal(facts[name], value, name);
      }
    });
    await manager.handle({ method: 'GET' }, response, new URL('http://fixture/api/quota/openrouter?force=1'));
    check('unsuitable OAuth HTTP facts retain credential without querying endpoint', () => {
      assert.equal(response.code, 200);
      const result = JSON.parse(response.body);
      assert.equal(result.quota.status, 'unsupported');
      for (const facts of [result, result.quota]) {
        assert.equal(facts.providerExists, true); assert.equal(facts.quotaSupported, true);
        assert.equal(facts.credentialAvailable, true); assert.equal(facts.quotaQuerySucceeded, false);
      }
      assert.equal(fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length, noKeyCount);
      assert.ok(!response.body.includes(SECRET));
    });
    state({ other: true });
    const future = await manager.getQuota('deepseek', { force: true });
    check('future credential with Pi-resolved API Key is supported', () => { assert.equal(future.quota.status, 'ok'); assert.equal(future.credentialAvailable, true); });
    state({ oauth: true });
    const unsupportedCount = fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length;
    const chatgpt = await manager.getQuota('openai', { force: true });
    check('OpenAI OAuth stays unsupported and does not query quota HTTP', () => { assert.equal(chatgpt.quota.status, 'unsupported'); assert.equal(chatgpt.providerExists, true); assert.equal(fs.readFileSync(path.join(dir, 'requests'), 'utf8').trim().split('\n').length, unsupportedCount); });
    state({ payload: { is_available: true, balance_infos: [{ currency: SECRET, total_balance: '1' }] } });
    const reflected = await manager.getQuota('deepseek', { force: true }); check('provider response cannot reflect native key across boundary', () => assert.ok(!JSON.stringify(reflected).includes(SECRET)));
    state({ key: SECRET + '"\\quoted', payload: { is_available: true, balance_infos: [{ currency: SECRET + '"\\quoted', total_balance: '1' }] } });
    const quoted = await manager.getQuota('deepseek', { force: true }); check('quoted credential is scrubbed before worker serialization', () => assert.ok(!JSON.stringify(quoted).includes(SECRET)));
    let requests = 0;
    const custom = createQuotaManager({ readModelsConfig: () => ({ providers: { custom: { apiKey: '$P25_QUOTA_FIXTURE', baseUrl: 'https://custom.test', quotaAdapter: 'newapi' }, moonshot: {} } }), nativeAdapter: adapter, fetchFn: async url => { requests++; return { ok: true, status: 200, json: async () => url.endsWith('subscription') ? { hard_limit_usd: 10 } : { total_usage: 0 } }; } });
    process.env.P25_QUOTA_FIXTURE = SECRET;
    const cq = await custom.getQuota('custom'); check('custom explicit NewAPI and env key remain supported', () => { assert.equal(cq.quota.status, 'ok'); assert.equal(requests, 2); assert.equal(cq.quota.balance.currency, null); });
    const cm = await custom.getQuota('moonshot'); check('custom legacy moonshot ID is preserved', () => { assert.equal(cm.ok, true); assert.equal(cm.quota.status, 'unsupported'); });
    check('main projects normalized fields and drops worker extras', () => {
      const projected = publicNativeQuota({ ok: true, providerExists: true, quotaSupported: true, credentialAvailable: true, quotaQuerySucceeded: false, secret: SECRET, quota: { status: 'error', message: SECRET, source: SECRET, headers: { Authorization: SECRET }, windows: { used: Infinity, unit: SECRET }, balance: { amount: 0, currency: SECRET }, rateLimit: { requests: 1, interval: SECRET } } }, 'deepseek');
      assert.ok(!JSON.stringify(projected).includes(SECRET)); assert.equal(projected.quota.balance.amount, 0); assert.equal(projected.quota.windows.used, null); assert.equal(projected.quota.balance.currency, null);
    });
    const unavailable = createAuthSdk({ resolvePackageDir: () => null });
    try { const q = await unavailable.quota('deepseek'); check('missing public SDK is unknown capability, not not-found', () => { assert.equal(q.quota.status, 'unavailable'); assert.equal(q.providerExists, null); assert.equal(q.quotaSupported, null); }); } finally { unavailable.dispose(); }
    // Same esbuild CJS bundling as the packaged backend; worker has no source
    // imports and must survive bundler-renamed adapter/helper bindings.
    const compiled=require('esbuild').buildSync({ entryPoints: [path.resolve(__dirname, '../server/provider-auth-sdk.js')], outfile: path.join(dir, 'bundled-sdk.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',write:false });
    // Match the real SEA builder: native esbuild compiles; the Node owner writes
    // its own TEMP fixture without relaxing host ACLs or changing the bytes.
    fs.writeFileSync(path.join(dir,'bundled-sdk.cjs'),compiled.outputFiles[0].contents);
    const bundled = require(path.join(dir, 'bundled-sdk.cjs')).createAuthSdk({ resolvePackageDir: () => dir, identityKey: () => 'bundled' });
    try { state(); const q = await bundled.quota('deepseek'); check('packaged CJS adapters run inside actual native Worker', () => { assert.equal(q.quota.status, 'ok'); assert.equal(q.quota.balance.amount, 0); }); } finally { bundled.dispose(); }
    const bounded = createAuthSdk({ resolvePackageDir: () => dir, identityKey: () => 'bounded', quotaTimeoutMs: 50 });
    try {
      state(); await bounded.list();
      let started; const ready = new Promise(r => { started = r; });
      const login = bounded.login('openai', 'oauth', { notify: started }); await ready;
      state({ checkHang: true });
      const timed = await bounded.quota('deepseek');
      check('real private quota timeout settles unavailable safely', () => { assert.equal(timed.quota.status, 'unavailable'); assert.ok(!JSON.stringify(timed).includes(SECRET)); });
      await login;
      state(); const still = await bounded.list();
      check('quota timeout does not terminate concurrent native OAuth worker', () => assert.equal(still.capability.sdkAvailable, true));
      const controller = new AbortController(); state({ checkHang: true });
      const waiting = bounded.quota('deepseek', { signal: controller.signal }); controller.abort();
      const cancelled = await waiting; check('quota cancellation settles without disposing native auth', () => assert.equal(cancelled.quota.status, 'unavailable'));
      state(); const afterCancel = await bounded.list(); check('same SDK remains usable after quota cancellation', () => assert.equal(afterCancel.capability.sdkAvailable, true));
    } finally { bounded.dispose(); }
    await new Promise(r => setTimeout(r, 30));
    check('real worker messages never contain credential or SDK env', () => assert.ok(!JSON.stringify(wires).includes(SECRET)));
    check('private cache stores hashed identities and normalized secret-free values', () => { const entries = wires.filter(m => m.type === 'fixture-cache'); assert.ok(entries.length > 0); assert.ok(entries.every(e => e.hashed && !e.containsSecret)); });
    check('fixture diagnostics are private streams', () => assert.ok(streams.join('').includes(SECRET)));
    check('parent stdout and stderr never receive native credentials', () => assert.ok(!parentLogs.join('').includes(SECRET)));
    console.log(pass + '/' + pass + ' native-provider-quota assertions passed');
  } finally { process.stdout.write = originalStdout; process.stderr.write = originalStderr; delete process.env.P25_QUOTA_FIXTURE; adapter?.dispose(); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
