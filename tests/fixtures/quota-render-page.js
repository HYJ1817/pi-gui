// Installed before the unchanged app.js, in an isolated BrowserWindow.
// The transport is synthetic. No production module, listener or CSS is replaced.
function installQuotaFixture(providers) {
  const params = new URLSearchParams(location.search);
  const runtime = params.get('mode') === 'runtime';
  const id = '22222222-2222-4222-8222-222222222222';
  const cwd = '/fixture/Example';
  localStorage.clear();
  localStorage.setItem('pi-gui.theme.v1', params.get('theme'));
  localStorage.setItem('pi-gui.ui.language', params.get('language'));
  localStorage.setItem('pi-gui.font-scale.v1', params.get('scale'));
  if (runtime) localStorage.setItem('pi-gui.selected-conversation.v1', id);
  const $ = selector => document.querySelector(selector);
  const summary = '#usageDetails summary', refresh = '#uQuotaRefresh';
  const trigger = runtime ? '.rtc-model-trigger' : '#btnModel';
  const text = selector => $(selector)?.textContent.trim();
  const paint = async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  };
  // tests/runtime-scope-ui.cjs, docs/pi-compatibility.md, public/rpc.js
  // and the synthetic reconnect / same-provider cases from strategy 11.
  const workspace = { projectId: 'example', repoId: 'example', workspaceId: 'main', workspaceEpoch: 'one', cwd, root: cwd, branch: '' };
  const owner = { backendInstance: 'offline', projectId: workspace.projectId, repoId: workspace.repoId,
    workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, conversationId: id,
    runtimeId: 'runtime', runtimeGeneration: 'one', sessionId: 'native' };
  const item = { conversationId: id, kind: 'project', title: 'Example', titleRevision: 1, nativeSessionId: owner.sessionId,
    hasHistory: false, revision: 1, eventSequence: 0, lifecycle: 'ready', activity: 'idle', workspace, owner };
  const models = ['Alpha', 'Beta', 'Delta'].map(name => ({ id: name, name, provider: name === 'Delta' ? 'deepseek' : 'openrouter',
    input: ['text'], reasoning: true, contextWindow: 1000 }));
  let model = models[0], source, transport, stage = 'boot', result = 'success', order = 0;
  const gates = new Map(), contexts = new Map(), requests = [], commands = [], inputs = [];
  const active = () => document.activeElement;
  const control = node => node?.closest('#btnCtx') ? 'btnCtx' : node?.closest(refresh) ? 'refresh' : node?.closest(summary) ? 'summary'
    : node?.closest(trigger) ? 'model' : node?.closest('.ui3-model-item') ? 'option' : node?.tagName;
  for (const type of ['keydown', 'click']) document.addEventListener(type, event => {
    if (event.target.closest('#usageDetails,.rtc-model-trigger,#btnModel,.ui3-model-item,.model-rail-item,#btnCtx,.tip-refresh-btn,#btnMore,#btnStats')) {
      inputs.push({ target: control(event.target), type, key: event.key, trusted: event.isTrusted });
    }
  }, true);
  window.EventSource = class {
    constructor(url) {
      if (url !== '/api/events') throw Error('unexpected event source');
      source = this;
    }
    close() { this.readyState = 2; }
  };
  function emit(frame) { source.onmessage({ data: JSON.stringify(frame) }); }
  function hold(kind, label) {
    if (gates.has(label)) throw Error('duplicate gate');
    const { promise, resolve } = Promise.withResolvers();
    gates.set(label, { kind, resolve, promise, pending: false });
  }
  function waitForGate(kind) {
    const gate = [...gates.values()].find(g => g.kind === kind && !g.pending);
    if (gate) { gate.pending = true; return gate.promise; }
  }
  function release(label) {
    const gate = gates.get(label);
    if (!gate?.pending) throw Error('gate not pending ' + label);
    gates.delete(label);
    gate.resolve();
  }
  function payload(command) {
    const sessionId = owner.sessionId;
    switch (command.type) {
      case 'get_state': return { sessionId, model, isStreaming: false, thinkingLevel: 'off', isCompacting: false, pendingMessageCount: 0, messageCount: 0 };
      case 'get_session_stats': return { sessionId, tokens: { input: 100, output: 20, cacheRead: 30, cacheWrite: 0, total: 150 },
        cost: 0.015, contextUsage: { tokens: 150, contextWindow: 1000, percent: 15 } };
      case 'get_available_models': return { models };
      case 'get_available_thinking_levels': return { levels: ['off', 'high'] };
      case 'get_messages': return { messages: [] };
      case 'get_tree': return { tree: [] };
      case 'get_commands': return { commands: [] };
      case 'set_model':
        model = models.find(m => m.provider === command.provider && m.id === command.modelId);
        if (!model || !command.id) throw Error('unexpected selection');
        return model;
      default: throw Error('unexpected RPC');
    }
  }
  async function commandReply(command, isRuntime) {
    const data = payload(command);
    const event = { type: 'response', id: command.id, command: command.type, success: true, data, bridgeRun: 1 };
    const entry = { stage, type: command.type, model: model.id };
    commands.push(entry);
    const gate = waitForGate(command.type);
    if (isRuntime && command.type !== 'set_model') {
      await gate;
      entry.returned = true;
      return Response.json({ ok: true, data });
    }
    // Preserve the distinct HTTP acknowledgement and matching SSE receipt.
    setTimeout(async () => {
      await gate;
      emit(isRuntime ? { type: 'runtime_event', owner, eventSequence: ++item.eventSequence, event } : event);
      entry.returned = true;
    }, 0);
    return Response.json({ ok: true });
  }
  async function quota(url, method, signal) {
    const providerId = url.pathname.split('/').at(-1);
    const context = url.searchParams.get('context');
    const valid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(context)
      && url.searchParams.getAll('context').length === 1;
    if (valid && !contexts.has(context)) contexts.set(context, 'Q' + (contexts.size + 1));
    const record = { stage, method, providerId, model: model.id, context: valid ? contexts.get(context) : context === null ? null : 'invalid',
      force: url.searchParams.get('force') === '1', result };
    requests.push(record);
    const amount = { success: 11, new: 33, same: 11, zero: 0, different: 22 }[result];
    const balance = amount === undefined ? null : { amount, currency: providerId === 'deepseek' ? 'CNY' : 'USD' };
    const status = balance || result === 'empty' ? 'ok' : result;
    const response = Response.json({ ok: true, cached: result === 'same', quota: { status, providerId, balance, balances: null,
      windows: null, rateLimit: null, resetAt: null, updatedAt: '2026-12-25T00:00:00.000Z', source: 'api' } });
    // Deliberately deliver retired packets even after abort. Otherwise only
    // the browser's cancellation, not production writeback guards, is tested.
    await waitForGate('quota');
    record.abortedBeforeReturn = signal?.aborted === true;
    record.returnOrder = ++order;
    return response;
  }
  const fetchAsset = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const url = new URL(input.url || input, location.href);
    const path = url.pathname;
    if (url.origin !== location.origin || !path.startsWith('/api/')) return fetchAsset(input, options);
    const body = options.body && JSON.parse(options.body);
    const json = data => Response.json({ ok: true, ...data });
    if (path.startsWith('/api/quota/')) return quota(url, options.method || 'GET', options.signal);
    if (path === '/api/status') return json({ hasProject: false, cwd: '', bridgeState: 'no-project', bridgeInstance: 'offline', bridgeRun: 0 });
    if (path === '/api/projects') return json({ items: [{ path: cwd, name: 'Example' }] });
    if (path === '/api/provider-management') return json(providers);
    if (path === '/api/providers') return json({ providers: {}, keyStates: {} });
    if (path === '/api/subagents/query') return json({ version: 1, tasks: [], cursor: null });
    if (path === '/api/command') return commandReply(body, false);
    if (path === '/api/runtime-sessions') {
      if (!body) {
        const response = json({ backendInstance: owner.backendInstance, items: runtime ? [item] : [] });
        await waitForGate('snapshot');
        return response;
      }
      if (body.owner && !Object.keys(owner).every(key => body.owner[key] === owner[key])) throw Error('unexpected runtime owner');
      if (body.action === 'events') {
        const response = json({ owner, item, cursor: item.eventSequence, events: [], approvals: [], historyRequired: false });
        await waitForGate('events');
        return response;
      }
      if (body.action === 'read' || body.action === 'command') return commandReply(body.command, true);
      return json({});
    }
    if (path === '/api/session-titles') return json({ settings: { enabled: false }, capability: { supported: false } });
    if (path === '/api/prompt-suggestions/settings') return json({ enabled: false, revision: 1, instance: id });
    return json({ items: [], sessions: [], files: [], models: [], isRepo: false, capabilities: {} });
  };
  function point(selector) {
    const el = $(selector);
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
    return { x, y, width: Math.round(box.width), height: Math.round(box.height), hit: el.contains(document.elementFromPoint(x, y)) };
  }
  function snapshot() {
    const { online, recovering, epoch } = transport?.() || {};
    const button = $(refresh);
    const row = $('#uQuota').parentElement;
    const visible = node => !!node?.getBoundingClientRect().width && node.checkVisibility({ contentVisibilityAuto: true });
    const parts = [...row.children].filter(visible).map(node => node.getBoundingClientRect());
    const fits = parts.every((r, i) => r.x >= 0 && r.right <= $('#projectSidebar').getBoundingClientRect().right &&
      r.y >= 0 && r.bottom <= innerHeight && (!i || parts[i - 1].right <= r.x + 1 || parts[i - 1].bottom <= r.y + 1));
    return { stage, online, recovering, epoch, open: $('#usageDetails').open, model: text(trigger), quota: text('#uQuota'),
      percent: text('#uPct'), cost: text('#uCost'), requests: requests.length, reads: commands.filter(c => c.type === 'get_state').length,
      focus: control(active()), focusVisible: active()?.matches(':focus-visible'), fits, shown: visible($('#uQuota')),
      quotaHeight: Math.round($('#uQuota').getBoundingClientRect().height),
      refresh: button && { label: text(refresh), disabled: button.disabled || button.getAttribute('aria-disabled') === 'true',
        hidden: button.hidden, ...point(refresh) },
      overflow: Math.max(...['#usageDetails', '.quota-detail', '#uQuota'].map(s => $(s).scrollWidth - $(s).clientWidth),
        document.documentElement.scrollWidth - innerWidth, row.scrollWidth - row.clientWidth) };
  }
  function styles(selector) {
    const node = $(selector), css = getComputedStyle(node);
    // Convert actual computed OKLCH through Chromium, composing any hover or
    // pressed tint over the sidebar's solid background before measuring AA.
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const pixel = () => Array.from(ctx.getImageData(0, 0, 1, 1).data);
    const fill = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
    const stack = [];
    for (let p = node; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      stack.unshift(style.backgroundColor);
    }
    const compose = color => {
      ctx.clearRect(0, 0, 1, 1);
      stack.forEach(fill);
      if (color) fill(color);
      const rgba = pixel();
      if (rgba[3] !== 255) throw Error('nonopaque backdrop');
      return rgba.slice(0, 3);
    };
    const lum = rgb => rgb.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const foreground = compose(css.color), background = compose();
    const ratio = rgb => {
      const [low, high] = [lum(rgb), lum(background)].sort((a, b) => a - b);
      return +((high + 0.05) / (low + 0.05)).toFixed(3);
    };
    return { foreground, background, ratio: ratio(foreground), fontSize: css.fontSize, weight: css.fontWeight,
      ring: css.outlineStyle !== 'none' ? ratio(compose(css.outlineColor)) : null,
      outline: css.outline, hover: node.matches(':hover'), pressed: node.matches(':active'), focus: node.matches(':focus-visible') };
  }
  window.probe = {
    connected: () => !!source?.onopen,
    async open() {
      transport = (await import('/runtime-state.js')).getRuntimeTransport;
      source.onopen();
      if (!runtime) emit({ type: 'bridge_snapshot', bridgeInstance: 'offline', bridgeRun: 1, bridgeState: 'ready', cwd, hasProject: true });
    },
    ready: () => transport().online && !transport().recovering && !$(trigger)?.disabled && text(trigger)?.includes(model.name) && text('#uPct') === '15%',
    appearance() {
      const style = getComputedStyle(document.documentElement);
      return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, language: document.documentElement.lang,
        theme: document.documentElement.dataset.theme, scale: style.getPropertyValue('--font-scale'), opacity: style.getPropertyValue('--ds-glass-opacity'),
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, css: [...document.styleSheets].map(s => s.href && new URL(s.href).pathname) };
    },
    lose() { source.onerror(); return snapshot(); },
    stage(name, next) { stage = name; if (next) result = next; },
    pending: label => !!gates.get(label)?.pending,
    focus: selector => $(selector).focus(),
    replaceOwner() {
      owner.runtimeGeneration = 'two';
      item.eventSequence = 0;
      item.revision++;
      emit({ type: 'runtime_state', owner, item });
    },
    menu: () => !$('#composerPopover').hidden,
    tip() {
      const section = $('#composerPopover .tip-quota-section');
      const button = section?.querySelector('.tip-refresh-btn');
      const box = button?.getBoundingClientRect();
      const open = !!section?.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const visible = !!(open && box?.width && box.height && button.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
      return { open, text: section?.textContent || '', focused: active() === button, visible,
        inside: visible && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        stats: [...document.querySelectorAll('.stat-rows [data-quota-snapshot]')].map(n => n.textContent).join('\n') };
    },
    trace: () => ({ commands, requests, inputs, gates: [...gates.keys()] }),
    cancelUnused(label) {
      if (gates.get(label)?.pending !== false) throw Error('expected unused gate');
      gates.delete(label);
    },
    hold, release, paint, snapshot, point, styles,
  };
}
