// E projection contracts; pixels and physical keys are checked by Electron.
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
(async () => {
  const dom = new JSDOM('<h1 id="title">经典标题</h1><div id="workspace" data-workspace-view="chat"><div id="host"></div></div><div id="modal" hidden><div id="modalCard"></div></div><div id="confirmLayer" hidden><div id="confirmCard"></div></div><div id="toasts"></div>', { url: 'http://127.0.0.1/' });
  global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
  const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame } = await import('../public/runtime-state.js');
  const ownedViews = new Set();
  try {
  const { createRuntimeConversation: createView } = await import('../public/runtime-conversation.js');
  const createRuntimeConversation = options => { const view = createView(options); ownedViews.add(view); return view; };
  const { thinkingAvailability } = await import('../public/thinking-availability.js');
  const { setTitleText, setRuntimeTitle } = await import('../public/shell.js');
  let checks = 0;
  const ok = (name, value) => { assert.ok(value, name); checks++; console.log('  ok ' + name); };
  const tick = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
  const owner = id => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: 'gen', sessionId: 'native-' + id });
  const item = id => ({ conversationId: id, nativeSessionId: 'native-' + id, sessionName: id === 'A' ? '原生标题 A' : null, workspace: { projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', branch: 'branch-' + id }, owner: owner(id), lifecycle: 'ready', activity: 'idle', revision: 1 });
  seedRuntimeSnapshot({ backendInstance: 'backend', items: ['A', 'B'].map(item) });
  const catalogue = [{ providerId: 'fixture', modelId: 'reasoning', name: 'Reasoning' }, { providerId: 'fixture', modelId: 'plain', name: 'Plain' }];
  const values = new Map([
    ['A', { model: catalogue[0], models: catalogue, reasoning: true, thinkingLevel: 'low', levels: ['off', 'low', 'high'], pending: false, notice: '' }],
    ['B', { model: catalogue[1], models: catalogue, reasoning: false, thinkingLevel: 'off', levels: null, pending: false, notice: '' }],
  ]);
  const modelCalls = [], requests = [];
  const models = { get: id => { const data = values.get(id); if (!data) return null; return { catalogValid: true, ...data, availability: thinkingAvailability({ ...data,
    model: data.model && { ...data.model, reasoning: data.reasoning }, levels: data.levels || [] }) }; }, refresh: async id => { modelCalls.push({ refresh: id }); return true; },
    setModel: async (id, selected) => { modelCalls.push({ id, selected }); values.get(id).pending = true; return true; },
    setThinking: async (id, level) => { modelCalls.push({ id, level }); values.get(id).pending = true; return true; } };
  let resolveHistory;
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    if (opts.body) { requests.push(JSON.parse(opts.body)); return { ok: true }; }
    if (String(url).includes('conversationId=')) return new Promise(resolve => { resolveHistory = resolve; });
    return { ok: true, backendInstance: 'backend', items: [] };
  } });
  const host = document.querySelector('#host'), view = createRuntimeConversation({ host, models, onTitle: setRuntimeTitle });
  const select = () => host.querySelector('[aria-label="当前会话模型"]');
  const thinking = () => host.querySelector('[aria-label="当前会话推理强度"]');
  const input = () => host.querySelector('textarea');
  const button = name => [...host.querySelectorAll('button')].find(node => node.textContent === name);
  view.show('A');
  document.querySelector('#workspace').dataset.workspaceView = 'runtime';
  document.dispatchEvent(new dom.window.CustomEvent('pi-gui:workspace-view', { detail: { view: 'runtime' } }));
  ok('native session title precedes branch without a duplicate central heading', document.querySelector('#title').textContent === '原生标题 A' && !host.querySelector('.rtc-title,.rtc-head'));
  ok('shell heading matches focused native conversation', document.querySelector('#title').textContent === '原生标题 A');
  setTitleText('经典后台标题');
  ok('classic background title cannot overwrite runtime heading', document.querySelector('#title').textContent === '原生标题 A');
  ok('A displays its own selected model', JSON.parse(select().value).modelId === 'reasoning');
  ok('reasoning uses only provided native levels', [...thinking().options].slice(1).map(o => o.value).join(',') === 'off,low,high');
  ok('A thinking readback selected', thinking().value === 'low' && !thinking().disabled);
  const modelTrigger = () => host.querySelector('.rtc-model-trigger');
  const thinkingTrigger = () => host.querySelector('.model-chip-badge');
  const picker = () => document.querySelector('#composerPopover.model-menu:not([hidden])');
  ok('ordinary Runtime restores the shared single model-and-thinking chip instead of split controls',
    modelTrigger().matches('.chip.model-chip') && !host.querySelector('.rtc-thinking-trigger') && !button('刷新模型'));
  ok('Runtime composer groups the stable textarea, model controls and send action',
    input().closest('.rtc-composer') && host.querySelector('.rtc-composer .rtc-models') && button('发送').closest('.rtc-composer'));
  ok('native implementation controls are hidden and excluded from keyboard navigation',
    select().hidden && thinking().hidden && select().tabIndex === -1 && thinking().tabIndex === -1);
  ok('Runtime chips show confirmed native model and thinking values',
    modelTrigger().textContent.includes('Reasoning') && thinkingTrigger().textContent.includes('low'));
  modelTrigger().click();
  ok('Runtime model picker reuses the accessible shared dialog', picker()?.getAttribute('role') === 'dialog' && modelTrigger().getAttribute('aria-expanded') === 'true');
  ok('one composer-glass menu contains providers, models and native thinking slider', picker().matches('[data-material="glass"][data-material-kind="composer"]') && picker().querySelector('.model-rail') && picker().querySelector('.model-thinking-range'));
  const search = picker().querySelector('input[type="search"]');
  search.value = 'plain'; search.dispatchEvent(new dom.window.Event('input'));
  ok('Runtime picker filters its actual owner model catalogue without losing its anchor', picker().querySelectorAll('.ui3-model-item').length === 1 && picker().textContent.includes('Plain') && modelTrigger().getAttribute('aria-expanded') === 'true');
  picker().querySelector('input[type="search"]').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  ok('Runtime picker arrow key reaches the filtered native candidate', document.activeElement.dataset.modelId === 'plain');
  picker().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  ok('first Escape clears the original shared-menu search', picker() && picker().querySelector('input[type="search"]').value === '');
  picker().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  ok('Escape closes Runtime picker and restores chip focus', !picker() && document.activeElement === modelTrigger());
  modelTrigger().click();
  ok('Runtime thinking slider exposes exactly the Pi levels with current value marked',
    [...picker().querySelectorAll('[data-level]')].map(node => node.dataset.level).join(',') === 'off,low,high' && picker().querySelector('[data-level][aria-checked="true"]').dataset.level === 'low');
  picker().querySelector('[data-section="provider:fixture"]').click();
  const retainedLevel = picker().querySelector('[data-level="high"]');
  const retainedModel = picker().querySelector('[data-model-id="plain"]');
  const retainedSearch = picker().querySelector('input[type="search"]');
  const modelCallsBeforeSwitch = modelCalls.length;
  view.show('B'); retainedLevel.click(); retainedModel.click();
  retainedSearch.dispatchEvent(new dom.window.Event('input'));
  ok('switching conversations invalidates retained model, thinking and search actions', !picker() && modelCalls.length === modelCallsBeforeSwitch + 1 && !modelCalls.some(call => call.level === 'high'));
  view.show('A');

  modelTrigger().click();
  picker().querySelector('[data-section="provider:fixture"]').click();
  picker().querySelector('[data-model-id="plain"]').click(); view.draw();
  ok('Runtime model chip submits its captured owner choice but displays native readback until confirmation',
    modelCalls.some(call => call.id === 'A' && call.selected?.modelId === 'plain') && modelTrigger().disabled && modelTrigger().textContent.includes('Reasoning'));
  values.get('A').pending = false; view.draw();
  picker().querySelector('[data-level="high"]').click(); view.draw();
  ok('Runtime thinking slider submits only a native level while chip retains confirmed value',
    modelCalls.some(call => call.id === 'A' && call.level === 'high') && modelTrigger().disabled && thinking().value === 'low' && thinkingTrigger().hidden);
  values.get('A').pending = false; view.draw();
  const range = picker().querySelector('input[type="range"]');
  range.focus();
  const beforeKeyboardChoice = modelCalls.length;
  range.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  range.value = '0'; range.dispatchEvent(new dom.window.Event('change'));
  ok('Runtime native slider commits a keyboard change once without closing the unified menu', modelCalls.length === beforeKeyboardChoice + 1 && modelCalls.at(-1).level === 'off' && picker());
  values.get('A').pending = false; view.draw();
  const oldOwnerChoice = picker().querySelector('[data-level="off"]');
  const oldOwnerModel = picker().querySelector('[data-model-id="plain"]');
  const priorOwner = runtimeStore.get('A').owner, beforeOwnerChange = modelCalls.length;
  runtimeStore.get('A').owner = { ...priorOwner, runtimeGeneration: 'replacement' };
  oldOwnerChoice.click(); oldOwnerModel.click();
  ok('an owner replacement invalidates model and thinking choices even before a redraw', modelCalls.length === beforeOwnerChange);
  view.draw();
  ok('redrawing a replaced owner closes its stale shared menu', !picker());
  runtimeStore.get('A').owner = priorOwner; view.draw();
  select().value = JSON.stringify({ providerId: 'fixture', modelId: 'plain' }); select().dispatchEvent(new dom.window.Event('change')); view.draw();
  ok('selection dispatch captures A identity', modelCalls.some(call => call.id === 'A' && call.selected.modelId === 'plain'));
  ok('pending setter retains old confirmed selection', JSON.parse(select().value).modelId === 'reasoning' && select().disabled);
  view.show('B');
  ok('A pending never disables B model', !select().disabled && JSON.parse(select().value).modelId === 'plain');
  ok('explicit unsupported reasoning disabled', thinking().disabled && thinking().title.includes('不支持'));
  values.get('B').reasoning = null; view.draw();
  ok('unknown reasoning is not guessed', thinking().disabled && thinking().options.length === 1 && thinking().title.includes('未知'));
  for (const reasoning of [false, null]) {
    Object.assign(values.get('B'), { reasoning, levels: ['off', 'low', 'high'] }); view.draw();
    ok('native levels enable Runtime UI despite static ' + reasoning, !thinking().disabled && [...thinking().options].slice(1).map(o => o.value).join(',') === 'off,low,high' && !thinking().title);
  }
  values.get('B').levels = ['off']; view.draw();
  ok('off-only UI is disabled with specific native reason', thinking().disabled && thinking().title.includes('仅提供 off'));
  Object.assign(values.get('B'), { levels: ['off', 'low'], readStatus: 'error' }); view.draw();
  ok('failed read cannot enable stale options and explains retry', thinking().disabled && thinking().options.length === 1 && thinking().title.includes('未能读取'));
  ok('failed read selects its reason instead of an absent old value', thinking().selectedIndex === 0 && thinking().selectedOptions[0].textContent.includes('读取失败'));
  Object.assign(values.get('B'), { readStatus: 'success', pending: true }); view.draw();
  ok('native read pending retains busy semantics and operation guards without process text',
    thinking().disabled && select().disabled && modelTrigger().disabled && modelTrigger().getAttribute('aria-busy') === 'true'
    && button('发送').disabled && !/正在切换模型|同步中|正在读取当前模型支持的思考等级|正在读取/.test(host.textContent + thinking().title));
  const pendingModelCalls = modelCalls.length, pendingRequests = requests.length;
  button('发送').click();
  thinking().value = 'low'; thinking().dispatchEvent(new dom.window.Event('change'));
  await tick();
  ok('unconfirmed native read rejects send and thinking mutations', requests.length === pendingRequests && modelCalls.length === pendingModelCalls);
  Object.assign(values.get('B'), { pending: false, model: null }); view.draw();
  ok('no-model UI discards even valid levels', thinking().disabled && thinking().options.length === 1 && thinking().title.includes('当前模型'));
  Object.assign(values.get('B'), { model: catalogue[1], levels: null });
  values.get('A').pending = false; values.get('A').model = catalogue[1];
  view.draw(); ok('A confirmation cannot change visible B selector', JSON.parse(select().value).modelId === 'plain');
  view.show('A'); ok('return A shows readback model', JSON.parse(select().value).modelId === 'plain');
  const reads = modelCalls.filter(call => call.refresh).length;
  for (let n = 1; n <= 30; n++) observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: n, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '.' } } });
  ok('activity does not repeatedly fetch models', modelCalls.filter(call => call.refresh).length === reads);
  input().value = 'keyboard prompt'; input().dispatchEvent(new dom.window.Event('input'));
  input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true })); await tick();
  ok('Shift Enter does not submit', !requests.length);
  input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true })); await tick();
  ok('IME Enter does not submit', !requests.length);
  input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true })); await tick();
  ok('Enter submits captured A owner', requests.length === 1 && requests[0].command.message === 'keyboard prompt' && requests[0].owner.conversationId === 'A');
  const locator = id => ({ projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', conversationId: id, nativeSessionId: 'native-' + id });
  const history = view.openHistory(locator('A'), { userIndex: 1 }); await tick();
  resolveHistory({ ok: true, locator: locator('A'), messages: [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'reply' }, { role: 'user', text: 'matched second' }], truncated: false }); await history;
  ok('search opens matching explicit native history', host.querySelector('.rtc-output').textContent.includes('matched second'));
  ok('history match identifies target user turn', host.querySelector('[data-history-user-index="1"]').textContent.includes('matched second'));
  ok('live readonly history adds no launch request', requests.length === 1 && host.querySelector('.rtc-output').getAttribute('aria-description').includes('查看记录不会启动新运行') && !host.textContent.includes('名额'));
  ok('search history freezes model mutation while keeping ordinary task input available', select().disabled && !input().disabled);
  ok('ordinary history has no duplicate manual history or resume controls', !button('返回实时会话') && !button('打开历史') && !button('恢复会话'));
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 31, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'live-after-search' } } });
  ok('a native live frame returns to runtime output without a manual button', !input().disabled && host.querySelector('.rtc-output').textContent.includes('...live-after-search'));
  const late = view.openHistory(locator('A')); await tick(); view.show('B');
  resolveHistory({ ok: true, locator: locator('A'), messages: [{ role: 'user', text: 'late-history-A' }] });
  ok('late A search navigation does not show A in B', await late === false && !host.textContent.includes('late-history-A'));
  const invalid = await view.openHistory({ ...locator('B'), workspaceEpoch: 'wrong' });
  ok('wrong workspace identity rejected before fetch', invalid === false);
  const replaced = view.openHistory(locator('B')); await tick();
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ ...item('B'), nativeSessionId: 'changed', revision: 2 }] });
  resolveHistory({ ok: true, locator: locator('B'), messages: [{ role: 'user', text: 'wrong-native-body' }] });
  ok('native identity changed during read rejects body', await replaced === false && !host.textContent.includes('wrong-native-body') && host.querySelector('.rtc-notice').textContent.includes('身份'));
  values.delete('B');
  assert.doesNotThrow(() => view.draw(), 'retired Runtime may have no model readback');
  ok('retired Runtime clears unavailable model controls without retaining stale choices', select().disabled && thinking().disabled && !host.querySelector('.rtc-model-trigger').textContent.includes('Plain'));
  view.leave(); document.querySelector('#workspace').dataset.workspaceView = 'chat';
  document.dispatchEvent(new dom.window.CustomEvent('pi-gui:workspace-view', { detail: { view: 'chat' } }));
  ok('return classic restores its own latest title', document.querySelector('#title').textContent === '经典后台标题');
  view.dispose(); dom.window.close();
  console.log(`Runtime finishing UI: ${checks}/${checks}`);
  } finally { for (const view of ownedViews) view.dispose(); dom.window.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
