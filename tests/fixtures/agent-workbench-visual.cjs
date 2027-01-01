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
  let preview;
  window.owner = mountConversations(panel, {
    async invoke(method, params) {
      if (method === 'probe') return probe;
      if (method === 'read') return params.id ? row : { items: row ? [row] : [] };
      if (method === 'prepareHandoff') {
        const empty = params.policy === 'empty';
        const text = empty ? '' : row.turns.map((turn, index) => JSON.stringify({
          turn: index + 1, user: turn.prompt, assistant: turn.text })).join('\n');
        preview = { version: 1, mode: empty ? 'empty' : 'full', through: row.revision, from: empty ? row.revision : 0,
          included: empty ? 0 : row.revision, withheld: 0, omitted: 0, answers: empty ? 0 : row.revision, bytes: new TextEncoder().encode(text).length };
        return { ...preview, text, proof: { version: 1, policy: params.policy, digest: 'a'.repeat(64) } };
      }
      if (method !== 'submit') throw Error('unexpected call');
      if (row && (params.handoff?.policy !== 'auto' || params.handoff.digest !== 'a'.repeat(64) ||
          JSON.stringify(params).includes(row.turns[0].text))) throw Error('conflict');
      const { prompt, selection, commandId, model } = params;
      sent.push(selection);
      const execution = { ...selection, context: 'fresh' };
      const turn = { turnId: 'turn-' + sent.length, prompt, execution, ...(preview && { handoff: preview }),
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
  await evaluate('(' + mount.toString() + ')(' + JSON.stringify({ ...codex, catalog, handoffVersion: 1 }) + ')');
  const search = '[data-conversation=search]';
  const action = name => '[data-conversation=' + name + ']';
  const pick = value => '#composerPopover .ac-model-option[data-value="' + value + '"]';
  const model = '.ac-model-trigger';
  const menu = 'document.querySelector("#composerPopover:not([hidden]) .ac-model-menu")';
  const opened = async () => {
    await wait('!!' + menu + ' && document.querySelector("#composerPopover").getAnimations({subtree:true}).every(a=>a.playState!=="running")', 'workbench picker');
    assert.ok(await evaluate('(()=>{const r=' + menu + '.getBoundingClientRect();' +
      'return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})()'));
  };
  const ready = async () => wait('!document.querySelector("[data-conversation=review]").disabled', 'review active');
  await click(action('new'));
  await click(action('probe'));
  await wait('!!document.querySelector(".ac-model-trigger:enabled")', 'catalog');
  await click(model);
  await opened();
  assert.ok(await evaluate('document.querySelector(".ac-facts").textContent.includes("Claude")'));
  await shot('picker');
  await key('Escape');
  assert.equal(await evaluate('document.activeElement.dataset.field'), 'codex-model');
  await click(model);
  await opened();
  // On narrow screens the menu covers the textarea. Hit the exposed
  // background with a real pointer, checking the target before dispatch.
  const point = { x: 8, y: 8 };
  assert.equal(await evaluate('!!document.elementFromPoint(8,8)?.closest("#composerPopover")'), false);
  await driver.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await driver.release(point);
  await wait('!' + menu, 'outside click closes picker');
  await click(model);
  await opened();
  await fill(search, 'missing-route');
  assert.equal(await evaluate('document.querySelectorAll("#composerPopover .ac-model-option").length'), 0);
  await shot('no-match');
  await fill(search, 'grok');
  await key('ArrowDown');
  await opened();
  assert.equal(await evaluate('document.activeElement.dataset.value'), 'grok/grok-4.7');
  assert.equal(await evaluate('document.querySelectorAll("#composerPopover .ac-model-option").length'), 2);
  await shot('search');
  await click('#composerPopover .ac-model-row:has([data-agent=codex]) .ac-favorite');
  await click('.model-rail-item[data-agent="favorites"]');
  assert.equal(await evaluate('document.querySelectorAll("#composerPopover .ac-model-option").length'), 1);
  await shot('favorites');
  await click('#composerPopover .ac-favorite');
  await click('.model-rail-item[data-agent="codex"]');
  await click(pick('grok/grok-4.7'));
  await wait('!' + menu, 'model selected');
  await click('.ac-details summary');
  await shot('capabilities');
  await click('.ac-details summary');
  for (const [index, text] of ['整理第一份摘要。', '整理第二份摘要。'].entries()) {
    if (index > 0) {
      await click(model);
      await opened();
      await click('.model-rail-item[data-agent="pi"]');
      await click(pick(pi.model));
    }
    await fill(action('prompt'), text);
    await ready();
    await click(action('review'));
    await shot('preview-' + index);
    if (index) {
      assert.match(await evaluate('panel.querySelector(".ac-summary").innerText'), /交接|handoff/);
      await click('.ac-handoff summary');
      assert.match(await evaluate('panel.querySelector(".ac-transfer-turn").innerText'), /整理第一份摘要.*第一份摘要已保存/s);
      await evaluate('panel.querySelector(".ac-handoff").scrollIntoView({block:"center"})');
      await shot('handoff');
      await click('.ac-transfer-source summary');
      assert.match(await evaluate('panel.querySelector(".ac-handoff pre").innerText'), /第一份摘要已保存/);
      await shot('handoff-source');
      await click(action('without-history'));
      assert.equal(await evaluate('panel.querySelector(".ac-handoff pre")'), null);
      await click('.ac-handoff summary');
      await shot('reset');
      await click(action('restore-history'));
      assert.equal(await evaluate('sent.length'), 1);
    }
    await click(action('confirm'));
    await wait('sent.length === ' + (index + 1) + ' && !document.querySelector(".ac-prompt").readOnly', 'receipt');
  }
  assert.deepEqual(await evaluate('sent.map(s => s.agent)'), ['codex', 'pi']);
  await wait('panel.querySelector(".ac-log").innerText.includes("第二份摘要已保存")', 'two entries');
  const history = await evaluate('panel.querySelector(".ac-log").innerText');
  assert.match(history, /Codex/);
  assert.match(history, /Pi/);
  await shot('history');
  await click('.ac-execution summary');
  assert.match(await evaluate('panel.querySelector(".ac-execution-info").innerText'), /grok\/grok-4.7/);
  await shot('execution');

  // Drive the same picker with no Codex or Pi login. The two equal IDs
  // must remain separately selectable and attributable in saved history.
  const external = ['claude', 'gemini', 'opencode'].map(id => {
    const model = id === 'opencode' ? 'anthropic/shared' : 'shared';
    return { id, enabled: true, available: true, models: [{ id: model, name: model }] };
  });
  const probe = { available: false, models: [], reason: 'qualification_required', handoffVersion: 1,
    catalog: workbenchCatalog({}, null, true, external) };
  await evaluate('(' + mount.toString() + ')(' + JSON.stringify(probe) + ')');
  await click(action('new'));
  await click(action('probe'));
  await wait('!!document.querySelector(".ac-model-trigger:enabled")', 'external catalog');
  const names = { claude: 'Claude Code', gemini: 'Gemini CLI', opencode: 'OpenCode' };
  for (const [index, { id }] of external.entries()) {
    await click(model);
    await opened();
    await fill(search, 'shared');
    assert.equal(await evaluate('document.querySelectorAll("#composerPopover .ac-model-option").length'), 3);
    if (!index) await shot('providers');
    await click('#composerPopover .ac-model-option[data-agent="' + id + '"]');
    await wait('!' + menu, 'external model selected');
    if (id === 'gemini') {
      await fill(action('prompt'), 'check @file');
      await ready();
      await click(action('review'));
      assert.equal(await evaluate('sent.length'), index);
      assert.match(await evaluate('panel.innerText'), /Gemini.*@/);
    }
    await fill(action('prompt'), 'Review ' + (index + 1));
    await ready();
    await click(action('review'));
    await wait('!!panel.querySelector(".ac-summary").innerText', 'external confirmation');
    const summary = await evaluate('panel.querySelector(".ac-summary").innerText');
    assert(summary.includes(names[id]));
    assert.match(summary, /待验证|unverified/);
    assert.equal(await evaluate('sent.length'), index);
    if (id === 'gemini') await shot('external-review');
    await click(action('confirm'));
    await wait('sent.length === ' + (index + 1) + ' && !document.querySelector(".ac-prompt").readOnly', 'external receipt');
  }
  assert.deepEqual(await evaluate('sent.map(s => s.agent)'), external.map(row => row.id));
  const transcript = await evaluate('panel.querySelector(".ac-log").innerText');
  for (const name of Object.values(names)) assert(transcript.includes(name));
  await shot('external-history');
};
