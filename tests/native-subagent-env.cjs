const assert = require('node:assert/strict');
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name); };

(async () => {
  const { INTERNAL_ENV_KEYS, scrubInternalEnv } = await import('../server/child-env.js');
  const alternating = value => [...value].map((c, i) => i % 2 ? c.toLowerCase() : c.toUpperCase()).join('');
  for (const key of INTERNAL_ENV_KEYS) {
    check('private capability is removed in all case spellings: ' + key, () => {
      const variants = [...new Set([key, key.toLowerCase(), alternating(key)])];
      const env = Object.fromEntries(variants.map(name => [name, 'fixture-private-value']));
      const original = { ...env };
      assert.deepEqual(scrubInternalEnv(env), {});
      assert.deepEqual(env, original, 'scrubbing must not mutate the launch source');
    });
  }
  check('new orchestration URL and token belong to the central scrub list', () => {
    assert.ok(INTERNAL_ENV_KEYS.includes('PI_GUI_SUBAGENT_URL'));
    assert.ok(INTERNAL_ENV_KEYS.includes('PI_GUI_SUBAGENT_TOKEN'));
    assert.ok(INTERNAL_ENV_KEYS.includes('PI_GUI_SUBAGENT_FENCE'));
    assert.ok(Object.isFrozen(INTERNAL_ENV_KEYS));
  });
  check('provider credentials remain the existing Pi trust boundary, not a false sandbox claim', () => {
    const env = { OPENAI_API_KEY: 'fixture-provider-value', PATH: 'fixture-path', PI_GUI_SUBAGENT_TOKEN: 'fixture-old-launch' };
    assert.deepEqual(scrubInternalEnv(env), { OPENAI_API_KEY: 'fixture-provider-value', PATH: 'fixture-path' });
  });
  check('empty environment is supported without consulting the real process environment', () => {
    assert.deepEqual(scrubInternalEnv({}), {});
    assert.deepEqual(scrubInternalEnv(null), {});
  });
  console.log(`Native subagent env: ${checks}/${checks}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
