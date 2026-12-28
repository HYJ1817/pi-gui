/* 同配置换代、清除及反向回包。用手动放行的 fetch 区分旧请求和新请求。 */
const { randomUUID } = require('node:crypto');

module.exports = async function quotaCache({ createQuotaManager, check }) {
  const first = randomUUID(), next = randomUUID();
  const key = 'quota-cache-fixture';
  function setup(hold = 0) {
    let time = 0;
    const config = { apiKey: key };
    const calls = [];
    const manager = createQuotaManager({
      readModelsConfig: () => ({ providers: { openrouter: config } }),
      now: () => time,
      fetchFn(url, options) {
        const amount = (calls.length + 1) * 11;
        return new Promise(resolve => {
          const release = () => resolve({ status: 200, ok: true, json: async () => ({
            data: { limit: 100, limit_remaining: amount },
          }) });
          calls.push({ url, options, release });
          if (calls.length > hold) release();
        });
      },
    });
    async function get(context, force = false) {
      const url = new URL('http://fixture/api/quota/openrouter');
      if (context) url.searchParams.set('context', context);
      if (force) url.searchParams.set('force', '1');
      const res = { writeHead(code) { this.code = code; }, end(body) { this.body = body; } };
      await manager.handle({ method: 'GET' }, res, url);
      if (res.code !== 200) throw Error('fixture quota GET failed');
      return JSON.parse(res.body);
    }
    return { config, calls, manager, get, advance(ms) { time += ms; } };
  }

  for (const oldFirst of [true, false]) {
    const { calls, get } = setup(2);
    const old = get(first);
    const current = get(next);
    const order = oldFirst ? '旧先回' : '新先回';
    check(order + '：同配置新 context 不加入旧请求', calls.length === 2);
    if (calls.length !== 2) {
      for (const call of calls) call.release();
      await Promise.all([old, current]);
      continue;
    }
    calls[oldFirst ? 0 : 1].release();
    await (oldFirst ? old : current);
    const reopened = get(next, oldFirst);
    calls[oldFirst ? 1 : 0].release();
    const results = await Promise.all([old, current, reopened]);
    results.push(await get(next));
    check(order + '：旧任务只释放自己的占位，新请求可去重并保留新缓存',
      calls.length === 2 && results.map(r => r.quota.balance.amount).join() === '11,22,22,22'
      && results[2].cached === !oldFirst && results[3].cached === true);
    check(order + '：不外发 context，HTTP 结果无 context 或密钥',
      calls.every(c => c.url === 'https://openrouter.ai/api/v1/key'
        && c.options.headers.Authorization === 'Bearer ' + key)
      && [first, next].every(id => !JSON.stringify([calls, results]).includes(id))
      && !JSON.stringify(results).includes(key));
  }

  for (const provider of ['openrouter', undefined]) {
    const { calls, manager, get } = setup(1);
    const old = get(first);
    manager.clearCache(provider);
    calls[0].release();
    await old;
    const current = await get(first);
    check('清除' + (provider || '全部') + '后迟到请求不能写回',
      !current.cached && current.quota.balance.amount === 22 && calls.length === 2);
  }

  {
    const { calls, manager, get } = setup(2);
    const old = get();
    manager.clearCache('openrouter');
    const replacement = get();
    calls[0].release();
    await old;
    const joined = get(undefined, true);
    calls[1]?.release();
    const results = await Promise.all([replacement, joined]);
    check('无 context 清除后立即重查，旧请求结束不能解除新请求的去重',
      calls.length === 2 && results.every(r => !r.cached && r.quota.balance.amount === 22));
  }

  const { calls, config, get, advance, manager } = setup();
  await get(first);
  manager.clearCache('deepseek');
  advance(59_999);
  check('同 context 在 TTL 内复用，不受其它供应商清除影响', (await get(first)).cached && calls.length === 1);
  advance(1);
  check('同 context 到期重新查询', !(await get(first)).cached && calls.length === 2);
  await get(next);
  const back = await get(first);
  check('每个身份只保留最新 context，换回旧代号也不会命中历史缓存',
    !back.cached && back.quota.balance.amount === 44 && calls.length === 4);
  const beforeChange = calls.length;
  config.apiKey = key + '-changed';
  check('同 context 仍按本次解析的凭据隔离', !(await get(first)).cached
    && calls.length === beforeChange + 1 && calls.at(-1).options.headers.Authorization === 'Bearer ' + config.apiKey);
  const beforePlain = calls.length;
  const plain = await get();
  check('无 context 的请求独立缓存', !plain.cached && (await get()).cached && calls.length === beforePlain + 1);

  const invalid = setup();
  invalid.config.apiKey = '$bad fixture credential';
  const rejected = await invalid.get(next);
  check('畸形配置不回显凭据片段', rejected.quota.status === 'auth_error' && invalid.calls.length === 0
    && !JSON.stringify(rejected).includes('fixture credential'));

  const env = 'P4_QUOTA_CACHE_FIXTURE_KEY';
  const previous = process.env[env];
  try {
    const fixture = setup();
    fixture.config.apiKey = '$' + env;
    const results = [];
    for (const suffix of ['A', 'B', 'A', 'A']) {
      process.env[env] = key + suffix;
      results.push(await fixture.get(first));
    }
    check('同 context 已读凭据 A→B→A：回到 A 重新查询，只复用最后一次 A',
      fixture.calls.length === 3 && results.map(r => r.quota.balance.amount).join() === '11,22,33,33'
      && !results[2].cached && results[3].cached);
  } finally {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
  }
};
