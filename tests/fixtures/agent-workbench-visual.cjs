'use strict';
const assert = require('node:assert/strict');
const { workbenchCatalog } = require('../../server/agent-platform/catalog.js');
const { MAGPIE_MODELS } = require('../../lib/agent-versions.js');

// Render the production Picker/Flat Row in the same production stylesheets,
// viewport, language, contrast and overflow checks as the legacy API cases.
async function mount(probe) {
  window.owner?.dispose();
  const { mountConversations } = await import('/agent-conversations.js');
  let row;
  window.sent = [];
  window.owner = mountConversations(panel, {
    async invoke(method, params) {
      if (method === 'probe') return probe;
      if (method === 'read') return params.id ? row : { items: row ? [row] : [] };
      if (method !== 'submit') throw Error('unexpected call');
      const { prompt, selection, commandId, model } = params;
      sent.push(selection);
      const execution = { ...selection, context: 'fresh' };
      const turn = { turnId: 'turn-' + sent.length, prompt, execution,
        status: 'completed', text: sent.length === 1 ? '第一份摘要已保存。' : '第二份摘要已保存。', denied: 0 };
      row = { id: 'test-chat-1', commandId, model, execution, title: 'Planning', revision: sent.length,
        driverScope: 'dedicated', status: 'idle', turns: [...(row?.turns || []), turn], live: null, cleanupPending: false };
      return row;
    },
  });
  await owner.ready;
  panel.scrollTop = 0;
  return true;
}

module.exports = async function checkWorkbench(driver, shot) {
  const { evaluate, click, fill, wait, key } = driver;
  const codex = { available: true, models: MAGPIE_MODELS.map(id => ({ id, name: id })),
    evidence: { source: 'codex', transport: 'stdio', scope: 'dedicated', handshake: 'yes',
      account: 'local', catalog: 'yes', production: true, version: '0.180.0' } };
  const pi = { available: true, model: 'magpie/grok/grok-4.7', version: '1.12.0' };
  const catalog = workbenchCatalog(codex, pi);
  await evaluate('(' + mount.toString() + ')(' + JSON.stringify({ ...codex, catalog }) + ')');
  const search = '[data-conversation=search]';
  const action = name => '[data-conversation=' + name + ']';
  const pick = value => '.ds-picker-option[data-value="' + value + '"]';
  const provider = '[data-field=agent-provider]';
  const model = '[data-field=codex-model]';
  const menu = 'document.querySelector(".ds-picker-menu:not([inert])")';
  const opened = async () => {
    await wait('!!' + menu, 'workbench picker');
    assert.ok(await evaluate('(()=>{const r=' + menu + '.getBoundingClientRect();' +
      'return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})()'));
  };
  const ready = async () => wait('!document.querySelector("[data-conversation=review]").disabled', 'review active');
  await click(action('new'));
  await click(action('probe'));
  await wait('!!document.querySelector("[data-conversation=search]")', 'catalog');
  await click(provider);
  await opened();
  assert.equal(await evaluate('document.querySelector(\'' + pick('claude') + '\').getAttribute("aria-disabled") === "true" || ' +
    'document.querySelector(\'' + pick('claude') + '\').disabled'), true);
  await shot('picker');
  await key('Escape');
  assert.equal(await evaluate('document.activeElement.dataset.field'), 'agent-provider');
  await click(provider);
  await opened();
  await click(search);
  await wait('!' + menu, 'outside click closes picker');
  await fill(search, 'missing-route');
  await shot('no-match');
  await fill(search, 'grok');
  await key('ArrowDown');
  await opened();
  await click(pick('grok/grok-4.7'));
  await click('.ac-details summary');
  await shot('capabilities');
  await click('.ac-details summary');
  for (const [index, text] of ['整理第一份摘要。', '整理第二份摘要。'].entries()) {
    if (index > 0) {
      await click('[data-field=agent]');
      await opened();
      await click(pick('pi'));
    }
    await fill(action('prompt'), text);
    await ready();
    await click(action('review'));
    await shot('preview-' + index);
    await click(action('confirm'));
    await wait('sent.length === ' + (index + 1) + ' && !document.querySelector(".ac-prompt").readOnly', 'receipt');
  }
  assert.deepEqual(await evaluate('sent.map(s => s.agent)'), ['codex', 'pi']);
  await wait('panel.querySelector(".ac-log").innerText.includes("第二份摘要已保存")', 'two entries');
  const history = await evaluate('panel.querySelector(".ac-log").innerText');
  assert.match(history, /Codex/);
  assert.match(history, /Pi/);
  await shot('history');
};
