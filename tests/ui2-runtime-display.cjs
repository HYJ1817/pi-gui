/* UI-2B：Runtime 聊天的**安全展示投影**契约。
 *
 * 只测契约（归属隔离、有界、缺字段就省略、XSS、销毁清理），不测像素 —— 排版是
 * Agent C 的 CSS 与 Electron 截图的事，jsdom 不做布局。
 *
 * 数据全是 fixture：不发真实网络、不启 Pi、不碰用户数据。
 *
 * 覆盖任务里点名的每一条：两个会话不同状态 / A→B→A / 迟到流式事件 / 停止·关闭·恢复 /
 * 有界输出与截断 / 模型能力未知 / 历史数据缺字段 / 审批隔离 / XSS / 销毁后订阅清理。
 */
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };

  const dom = new JSDOM(require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8')
    + '<div id="host"></div>', { url: 'http://127.0.0.1/', runScripts: 'outside-only' });
  global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;

  const { runtimeStore, observeRuntimeFrame } = await import('../public/runtime-state.js');
  const ownedViews = new Set();
  const { stopThinkingDotsCycle } = await import('../public/thinking-dots.js');
  try {
  const { createRuntimeConversation: createView } = await import('../public/runtime-conversation.js');
  const createRuntimeConversation = options => { const view = createView(options); ownedViews.add(view); return view; };
  const { createRuntimeDisplay, usageText, readUsage, thinkingText } = await import('../public/runtime-display.js');
  const { createRuntimeStore } = await import('../public/runtime-store.js');

  const owner = (id, gen = 'one') => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id,
    workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: gen, sessionId: 's-' + id });
  const item = (id, extra = {}) => ({ conversationId: id, createdAt: '2026-01-0' + (id === 'A' ? '1' : '2') + 'T00:00:00.000Z',
    workspace: { branch: 'branch-' + id, projectId: 'project' }, owner: owner(id), lifecycle: 'ready', activity: 'running',
    attention: false, error: null, stop: null, ...extra });

  const requests = [];
  let historyResult = { ok: true, messages: [], truncated: false };
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    if (!opts.body) {
      if (String(url).includes('conversationId=')) return historyResult;
      return { ok: true, backendInstance: 'backend', items: [] };
    }
    const body = JSON.parse(opts.body); requests.push(body); return { ok: true };
  } });

  const host = document.querySelector('#host');
  const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
  const frame = (id, seq, event, gen = 'one') => observeRuntimeFrame({ type: 'runtime_event', owner: owner(id, gen), eventSequence: seq, event });
  const delta = (id, seq, text, gen = 'one') => frame(id, seq, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } }, gen);
  const thinkDelta = (id, seq, text, gen = 'one') => frame(id, seq, { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: text } }, gen);

  /* ================= 1. 纯函数：缺字段就省略，不补 0 ================= */

  ok('usage：没有有效数字就是 null（缺字段 ≠ 0）', readUsage({}) === null && readUsage({ cost: {} }) === null && readUsage(null) === null);
  ok('usage：真实 0 保留，缺的字段不出现', (() => {
    const value = readUsage({ input: 0, output: 12, cacheRead: null, cost: { total: 0 } });
    return value.input === 0 && value.output === 12 && !('cacheRead' in value) && value.costTotal === 0;
  })());
  ok('usage 文案：只列有的字段，且**不带**货币符号（线上没有单位）', (() => {
    const text = usageText({ input: 0, output: 1234, source: 'message_end' });
    return text === '本轮 · 输出 1,234 Token' && !text.includes('$') && !text.includes('缓存');
  })());
  ok('usage 文案：流式中的数字标注「仍在累计」，不当终值', usageText({ output: 5, source: 'message_update' }).includes('Pi 仍在累计'));
  ok('usage 文案：一个数字都没有时是空串（整块隐藏）', usageText({ source: 'message_end' }) === '' && usageText(null) === '');
  ok('thinkingText：没有 thinking 块返回 null（与「空思考」区分开）',
    thinkingText([{ type: 'text', text: 'hi' }]) === null && thinkingText('nope') === null && thinkingText([{ type: 'thinking', thinking: '' }]) === '');
  ok('thinkingText：多个 thinking 块按顺序拼接', thinkingText([{ type: 'thinking', thinking: 'a' }, { type: 'text', text: 'x' }, { type: 'thinking', thinking: 'b' }]) === 'a\n\nb');

  /* ================= 2. 两个会话不同状态 ================= */

  ok('集成：负数/小数Token与负成本不是有效用量', readUsage({ input: -1, output: 1.5, cost: { total: -0.1 } }) === null);
  ok('集成：真实零Token和非负小数成本仍保留', readUsage({ input: 0, cost: { total: 0.0123 } }).costTotal === 0.0123);

  runtimeStore.seed({ backendInstance: 'backend', items: [item('A'), item('B', { activity: 'idle' })] });
  let view = createRuntimeConversation({ host });
  const output = () => host.querySelector('.rtc-output');
  const stateLine = () => host.querySelector('.rtc-state').textContent;
  const thinkingBlock = () => host.querySelector('.ui2-runtime-thinking');
  const usageButton = () => host.querySelector('.rtc-output .message-usage');
  const closeUsage = () => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const usageSnapshot = () => {
    const button = usageButton();
    if (!button) return { text: '', total: null, values: {} };
    button.click();
    const pop = document.querySelector('#messageUsagePopover');
    const snapshot = { text: pop?.textContent || '',
      total: pop?.querySelector('.usage-pop-total')?.textContent ?? null,
      values: Object.fromEntries([...(pop?.querySelectorAll('.usage-pop-value') || [])]
        .map(node => [node.dataset.kind, node.textContent])) };
    closeUsage();
    return snapshot;
  };
  const toolRows = () => [...host.querySelectorAll('.ui2-runtime-tool')];
  /* 正文现在只是执行时间线里的一种 block；整只 output 的 textContent 还包含
   * 思考标题、工具名与状态。断言「是谁的正文」时只取助手正文节点，避免把
   * 别的 block 误算进来，也保持原来「不串会话」的强度。 */
  const assistantText = (root = host) => [...root.querySelectorAll('.rtc-output .rtc-assistant-text')].map(node => node.textContent).join('\n');
  /* 迟到的思考可能在上一个工具 block 之后另起一段；取全部 Thinking 正文，
   * 断言「这些内容属于当前会话」，而不是假定整条消息只有一个 Thinking 节点。 */
  const thinkingTexts = (root = host) => [...root.querySelectorAll('.ui2-runtime-thinking-body')].map(node => node.textContent).join('\n\n');
  const toolText = (node, cls) => node.querySelector(cls)?.textContent || '';
  const btn = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);

  delta('A', 1, 'A-正文'); delta('B', 1, 'B-正文');
  thinkDelta('A', 2, 'A-在思考'); thinkDelta('B', 2, 'B-在思考');
  frame('A', 3, { type: 'tool_execution_start', toolCallId: 't-a', toolName: 'bash' });
  frame('B', 3, { type: 'tool_execution_start', toolCallId: 't-b', toolName: 'read' });
  frame('B', 4, { type: 'tool_execution_end', toolCallId: 't-b', toolName: 'read', isError: false });
  view.show('A'); await tick();
  ok('A 显示自己的正文', assistantText() === 'A-正文');
  ok('A 显示自己的 thinking 文本', thinkingBlock().hidden === false && thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === 'A-在思考');
  ok('A 的思考块默认折叠（用户展开后不被流式收回）', thinkingBlock().open === false);
  ok('A 显示自己的工具与运行状态', toolRows().length === 1 && toolRows()[0].dataset.state === 'running'
    && toolRows()[0].dataset.toolName === 'bash' && toolText(toolRows()[0], '.tl-label') === '执行命令'
    && toolText(toolRows()[0], '.tl-status') === '运行中');
  ok('A 的正文不再渲染旧 thinking-dots，工具运行中也不误显浮字思考态',
    !host.querySelector('.rtc-state .thinking-dots')
    && !host.querySelector('.rtc-output .thinking-float[data-active="true"]')
    && stateLine() === '');
  ok('工具项之间只有空白文本节点（换成 flex+gap 时不会留下分隔符）', (() => {
    const rows = toolRows();
    return rows.length === 1 || rows.every((row, i) => i === 0
      || (row.previousSibling?.nodeType === 3 && row.previousSibling.data.trim() === ''));
  })());
  view.show('B'); await tick();
  ok('B 显示自己的正文、工具与完成状态', assistantText() === 'B-正文'
    && toolRows().length === 1 && toolRows()[0].dataset.state === 'done'
    && toolRows()[0].dataset.toolName === 'read' && toolText(toolRows()[0], '.tl-label') === '读取文件'
    && toolText(toolRows()[0], '.tl-status') === '成功');
  ok('B 的思考是自己的，不与 A 混', thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === 'B-在思考');
  ok('B 的空闲态不继承 A 的思考状态或重复文案',
    !host.querySelector('.rtc-state .thinking-dots')
    && !host.querySelector('.rtc-output .thinking-float[data-active="true"]')
    && host.querySelector('.rtc-state').hidden && stateLine() === '');

  /* ================= 3. A→B→A：迟到流式事件 ================= */

  view.show('A'); await tick();
  const beforeA = assistantText();
  view.show('B'); await tick();
  delta('A', 4, '-迟到-A'); thinkDelta('A', 5, '-迟到思考-A');
  await tick();
  ok('切到 B 后 A 的迟到 delta 不进 B 的 DOM', assistantText() === 'B-正文' && !assistantText().includes('迟到'));
  ok('切到 B 后 A 的迟到 thinking 不进 B 的思考块', thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === 'B-在思考');
  view.show('A'); await tick();
  ok('切回 A 看到自己的迟到正文与迟到思考', assistantText().includes('-迟到-A')
    && thinkingTexts().includes('-迟到思考-A') && assistantText() !== beforeA);

  /* ================= 4. 迟到的帧被 store 挡住时，投影也不该收到 ================= */

  const staleBefore = thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent;
  ok('重放同一 eventSequence 被拒（不重复追加）', observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 5,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '重复' } } }) === false
    && thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === staleBefore);
  ok('旧 runtimeGeneration 的迟到帧被拒', observeRuntimeFrame({ type: 'runtime_event', owner: owner('A', 'old'), eventSequence: 99,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '旧代次' } } }) === false
    && thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === staleBefore);

  /* ================= 5. 单轮 usage：只报 Pi 报过的数字 ================= */

  frame('A', 6, { type: 'message_update', usage: { input: 10, output: 2, cost: { total: 0.001 } },
    assistantMessageEvent: { type: 'text_delta', delta: '!' } });
  await tick();
  ok('流式 usage 不提前创建可见入口或用量弹层', !usageButton() && !document.querySelector('#messageUsagePopover:not([hidden])'));
  frame('A', 7, { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: '权威思考' }, { type: 'text', text: '权威正文' }],
    usage: { input: 100, output: 20, totalTokens: 120, cost: { total: 0.0025 } } } });
  await tick();
  ok('message_end 的 thinking 是权威值（覆盖流式累积）', thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === '权威思考');
  ok('message_end 不提前展示整轮用量', !usageButton());
  frame('A', 8, { type: 'agent_settled' });
  await tick();
  ok('整轮结束后正常展示最终真实 usage，不显示累计提示', (() => {
    const snapshot = usageSnapshot();
    return snapshot.values.input === '100' && snapshot.values.output === '20'
      && snapshot.total === '120' && snapshot.values.cost === '0.0025' && !snapshot.text.includes('流式中');
  })());
  ok('usage 文案不含货币符号与凭据', (() => {
    const text = usageSnapshot().text;
    return !text.includes('$') && !/apiKey|token=/i.test(text);
  })());
  ok('usage 缺的字段不出现（没有缓存/推理这一轮）', (() => {
    const text = usageSnapshot().text;
    return !text.includes('缓存') && !text.includes('推理');
  })());

  /* ================= 6. 有界输出与截断 ================= */

  const boundedHost = document.createElement('div'); host.append(boundedHost);
  const boundedView = createRuntimeConversation({ host: boundedHost, display: createRuntimeDisplay({ maxThinkingBytes: 64 }) });
  runtimeStore.seed({ backendInstance: 'backend', items: [item('C')] });
  boundedView.show('C'); await tick();
  frame('C', 1, { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '中🙂'.repeat(80) } });
  await tick();
  const boundedText = boundedHost.querySelector('.ui2-runtime-thinking-body').textContent;
  ok('thinking 展示有界：字节数不超上限', Buffer.byteLength(boundedText, 'utf8') <= 64);
  ok('thinking 截断后不出现半个字符（无替换符）', !boundedText.includes('�'));
  ok('thinking 截断在标题里说明，不静默少显示', boundedHost.querySelector('.ui2-runtime-thinking-head').textContent.includes('已截断'));
  /* 正文由 store 自己按 1MiB 截断；视图只负责把它说出来。这里推过上限，确认
   * 状态行确实说了「仅显示最近输出」——之前这条标志在中央视图里根本没被显示过。 */
  for (let i = 2; i < 320; i++) delta('C', i, 'x'.repeat(4096));
  await tick();
  ok('正文超过 1MiB 上限后 store 标记截断', runtimeStore.get('C').truncated === true);
  ok('正文截断时沿用既有状态行提示「仅显示最近输出」', boundedHost.querySelector('.rtc-state').textContent.includes('仅显示最近输出'));
  ok('正文展示同样有界（不绕过 store 的 1MiB 上限）', Buffer.byteLength(runtimeStore.get('C').text, 'utf8') <= 1024 * 1024);
  boundedView.dispose(); boundedHost.remove();

  /* ================= 7. 停止 / 关闭 / 恢复 ================= */

  requests.length = 0;
  view.show('A'); await tick();
  btn('停止').click(); await tick();
  ok('停止带 A 的完整 owner', requests.some(r => r.command?.type === 'abort' && r.owner.conversationId === 'A' && r.owner.runtimeGeneration === 'one'));

  const closedItem = { ...item('A'), owner: null, lifecycle: 'dormant', activity: 'idle' };
  observeRuntimeFrame({ type: 'runtime_closed', backendInstance: 'backend', owner: owner('A'), conversationId: 'A', item: closedItem });
  await tick();
  const { createSidebarPreviewRow } = await import('../public/sessions.js');
  const dormantRow = createSidebarPreviewRow({ conversationId: 'A', title: 'A', sessionId: 's-A' }, () => view.show('A'), '/fixture');
  document.body.append(dormantRow); dormantRow.querySelector('.pj-sess-menu-trigger').click();
  const resumeControl = [...document.querySelectorAll('#actionMenu button')].find(b => b.textContent === '恢复会话');
  ok('关闭后侧栏提供显式恢复入口而不重复中央管理栏', Boolean(resumeControl) && !resumeControl.disabled && !host.querySelector('.rtc-head,.rtc-controls'));
  ok('关闭后停止不可用且正文不提供失去 owner 的管理动作', btn('停止').disabled && btn('停止').hidden && !btn('重启') && !btn('关闭会话'));
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); dormantRow.remove();
  /* 关闭后**保留**上一次观察到的展示内容：与 runtime-store 对 timeline/tools 的处理
   * 一致（它关掉时只清 approvals，正文和工具留着）。视图正文取最后一条 assistant
   * block，工具数直接对齐 store —— 两边仍是同一份记录。 */
  const closedRecord = runtimeStore.get('A');
  const lastAssistant = [...closedRecord.timeline].reverse().find(block => block.kind === 'assistant');
  ok('关闭后正文与工具与 store 保持一致（store 保留，视图也保留）',
    assistantText() === lastAssistant.text && toolRows().length === closedRecord.tools.length);
  ok('关闭后 thinking 与 usage 同样保留（与 store 的保留语义一致）',
    thinkingBlock().hidden === false && Boolean(usageButton()) && usageSnapshot().values.input === '100');
  ok('关闭后审批被清掉（store 关掉时清 approvals）', host.querySelectorAll('.rtc-approval').length === 0);

  observeRuntimeFrame({ type: 'runtime_state', owner: owner('A', 'two'), item: { ...item('A'), owner: owner('A', 'two'), revision: 99, activity: 'idle' } });
  await tick();
  ok('换代后不再显示上一个 runtime 的 thinking 与 usage（那是另一条运行）', thinkingBlock() === null && !usageButton());
  delta('A', 1, '-新代次正文', 'two'); thinkDelta('A', 2, '-新代次思考', 'two');
  await tick();
  ok('恢复后显示新 runtime 自己的正文与思考', assistantText().includes('-新代次正文') && thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === '-新代次思考');
  ok('恢复后不残留上一个 runtime 的 usage', !usageButton());
  delta('A', 3, '-旧代次迟到', 'one'); thinkDelta('A', 4, '-旧代次思考', 'one');
  await tick();
  ok('旧代次的迟到正文与思考都不进新 runtime 的视图',
    !assistantText().includes('-旧代次') && !thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent.includes('-旧代次'));

  /* ================= 8. 历史：缺字段就省略，不造假的展开 ================= */

  const historyLocator = { conversationId: 'A', nativeSessionId: 's-A', projectId: 'project', workspaceId: 'ws-A', workspaceEpoch: 'epoch' };
  historyResult = { ok: true, locator: historyLocator, messages: [{ role: 'user', text: '历史问题' }, { role: 'assistant', text: '历史回答' }], truncated: false };
  runtimeStore.seed({ backendInstance: 'backend', items: [item('A', { owner: null, lifecycle: 'dormant', activity: 'idle',
    nativeSessionId: 's-A', workspace: { projectId: 'project', workspaceId: 'ws-A', workspaceEpoch: 'epoch' } })] });
  view.show('A'); await tick(12);
  ok('历史显示正文', output().textContent.includes('历史问题') && output().textContent.includes('历史回答'));
  ok('历史里没有 thinking（接口不提供，就不显示）', thinkingBlock() === null);
  ok('历史里没有 usage（接口不提供，就不显示）', !usageButton());
  ok('历史里没有工具块（接口不提供，就不显示）', toolRows().length === 0);
  ok('历史证据说明「只含正文」，用户知道为什么没有', output().getAttribute('aria-description').includes('只含正文'));
  ok('普通历史不禁用当前会话继续输入，也不恢复旧管理按钮', !btn('发送').disabled && !host.querySelector('textarea').disabled && !btn('恢复会话') && !btn('打开历史'));

  /* 历史缺字段（没有 role / 没有 text）时不伪造、不崩。 */
  historyResult = { ok: true, locator: historyLocator, messages: [{ role: 'user' }, { role: 'assistant', text: '' }, {}], truncated: false };
  view.dispose(); view = createRuntimeConversation({ host });
  view.show('A'); await tick();
  ok('历史消息缺字段时按空正文处理，不崩、不造内容',
    typeof output().textContent === 'string' && !output().textContent.includes('undefined'));

  /* ================= 9. 审批隔离 ================= */

  runtimeStore.seed({ backendInstance: 'backend', items: [item('A'), item('B')] });
  const approval = (id, seq, gen = 'one') => frame(id, seq, { type: 'extension_ui_request', id: 'shared-approval', method: 'confirm', title: 'Approve ' + id }, gen);
  view.show('A'); await tick(); approval('A', 10); await tick();
  const capturedA = btn('允许一次');
  ok('A 的审批出现在 A 的视图里', Boolean(capturedA) && host.textContent.includes('Approve A'));
  view.show('B'); await tick(); approval('B', 10); await tick();
  ok('切到 B 显示 B 自己的审批', host.textContent.includes('Approve B'));
  requests.length = 0;
  capturedA.click(); await tick();
  const answered = requests.filter(r => r.command?.type === 'extension_ui_response');
  ok('捕获 A 的审批后切 B，应答仍只发给 A 的完整 owner',
    answered.length === 1 && answered[0].owner.conversationId === 'A' && answered[0].command.id === 'shared-approval');
  ok('A 的审批应答不清掉 B 自己的审批', host.textContent.includes('Approve B'));
  ok('审批文本走 textContent（不可信标题不成为节点）', host.querySelectorAll('.rtc-approval img, .rtc-approval script').length === 0);

  /* ================= 10. XSS / 不可信输出 ================= */

  runtimeStore.seed({ backendInstance: 'backend', items: [item('X')] });
  view.show('X'); await tick();
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script><svg onload=alert(3)></svg>';
  delta('X', 1, evil); thinkDelta('X', 2, evil);
  frame('X', 3, { type: 'tool_execution_start', toolCallId: 't-x', toolName: evil });
  frame('X', 4, { type: 'extension_ui_request', id: 'a-x', method: 'confirm', title: evil });
  frame('X', 5, { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: evil }, { type: 'text', text: evil }] } });
  await tick();
  const staticIcons = host.querySelectorAll('.rtc-composer-actions > .rtc-send > svg[aria-hidden="true"], .rtc-composer-actions > .rtc-stop > svg[aria-hidden="true"], .scroll-bottom .scroll-arrow > svg[aria-hidden="true"]');
  /* 工具状态图标是 tool-view 里写死的静态 SVG；注入载荷若真被解析，会出现带
   * onload 的 SVG 或 img/script 等节点。因此按「事件属性 + 注入节点类型」判定，
   * 不再要求全局 SVG 数等于 3（那会把合法的工具图标算成失败）。 */
  ok('不可信文本不产生任何注入节点，静态动作图标保留', host.querySelectorAll('img, script, iframe, object, embed').length === 0
    && host.querySelectorAll('[onload], [onerror]').length === 0 && staticIcons.length === 3
    && [...staticIcons].every(node => !node.hasAttribute('onload')));
  ok('SVG 载荷与事件属性仍作为原文显示', assistantText().includes('<svg onload=alert(3)>')
    && thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent.includes('<svg onload=alert(3)>'));
  ok('不可信文本作为**文本**原样显示（不是被静默吞掉）', assistantText().includes('onerror=alert(1)')
    && thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent.includes('onerror=alert(1)'));
  ok('工具名与审批标题同样只作为文本', host.textContent.includes('<script>alert(2)</script>'));

  /* ================= 11. 模型能力未知 ================= */

  const catalogue = [{ providerId: 'fixture', modelId: 'plain', name: 'Plain' }];
  const { thinkingAvailability } = await import('../public/thinking-availability.js');
  // Match Runtime Models' current projection: a successful native empty list
  // still has unknown static capability, plus an explicit availability result.
  const unknownValues = new Map([['X', { model: catalogue[0], models: catalogue, reasoning: null, thinkingLevel: null, levels: [], readStatus: 'success', pending: false, notice: '' }]]);
  const unknownModels = { get: id => { const data = unknownValues.get(id); return { ...data, availability: thinkingAvailability(data) }; }, refresh: async () => true, setModel: async () => true, setThinking: async () => true };
  const unknownHost = document.createElement('div'); host.append(unknownHost);
  const unknownView = createRuntimeConversation({ host: unknownHost, models: unknownModels });
  runtimeStore.seed({ backendInstance: 'backend', items: [item('X')] });
  unknownView.show('X'); await tick();
  ok('推理能力未知时，Thinking 控件禁用且明说「未知」（不猜成 false）',
    unknownHost.querySelector('[aria-label="当前会话推理强度"]').disabled === true
    && unknownHost.querySelector('.rtc-model-notice').textContent.includes('未知'));
  ok('能力未知不影响正文/思考展示（那是两件事）', assistantText(unknownHost).includes('onerror=alert(1)')
    && unknownHost.querySelector('.ui2-runtime-thinking-body').textContent.includes('onerror=alert(1)'));
  unknownView.dispose(); unknownHost.remove();

  /* ================= 12. 组件销毁后的订阅清理 ================= */

  const disposeHost = document.createElement('div'); host.append(disposeHost);
  const disposable = createRuntimeConversation({ host: disposeHost });
  runtimeStore.seed({ backendInstance: 'backend', items: [item('D')] });
  disposable.show('D'); await tick();
  delta('D', 1, '销毁前'); thinkDelta('D', 2, '销毁前思考');
  await tick();
  ok('销毁前正常渲染', assistantText(disposeHost) === '销毁前'
    && disposeHost.querySelector('.ui2-runtime-thinking-body').textContent === '销毁前思考');
  disposable.dispose();
  ok('销毁后 DOM 已摘除', disposeHost.querySelector('.runtime-conversation') === null);
  delta('D', 3, '销毁后'); thinkDelta('D', 4, '销毁后思考');
  await tick();
  ok('销毁后再来帧不抛异常、不重建 DOM', disposeHost.querySelector('.runtime-conversation') === null && disposeHost.textContent === '');

  /* 外部传入的 display 不被视图销毁（所有权在外部）。 */
  const sharedDisplay = createRuntimeDisplay();
  const ownerHost = document.createElement('div'); host.append(ownerHost);
  const ownerView = createRuntimeConversation({ host: ownerHost, display: sharedDisplay });
  runtimeStore.seed({ backendInstance: 'backend', items: [item('E')] });
  ownerView.show('E'); await tick();
  thinkDelta('E', 1, '共享投影');
  await tick();
  ok('外部传入的投影可用', ownerHost.querySelector('.ui2-runtime-thinking-body').textContent === '共享投影');
  ownerView.dispose();
  ok('视图销毁后外部投影仍持有数据（所有权在外部）', sharedDisplay.thinkingOf('E')?.text === '共享投影');
  sharedDisplay.dispose();
  ok('外部投影 dispose 后不再返回数据', sharedDisplay.thinkingOf('E') === null);

  /* ================= 13. 权威快照（不带帧）也要能作废旧 runtime 的展示 ================= */

  const { seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  runtimeStore.seed({ backendInstance: 'backend', items: [item('G')] });
  view.show('G'); await tick();
  delta('G', 1, 'G-正文'); thinkDelta('G', 2, 'G-思考');
  frame('G', 3, { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', usage: { output: 7 },
    content: [{ type: 'thinking', thinking: 'G-思考' }, { type: 'text', text: 'G-正文' }] } });
  frame('G', 4, { type: 'agent_settled' });
  await tick();
  ok('快照之前：G 有自己的已结算 thinking 与 usage', thinkingBlock().hidden === false
    && Boolean(usageButton()) && usageSnapshot().values.output === '7');
  /* seedRuntimeSnapshot **不带帧**（runtime-state.js:25 的 broadcast() 无参）。这条路径
   * 在真机上就是「刷新会话列表」——owner 可能已经换代，投影必须自己核对。 */
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ ...item('G'), owner: owner('G', 'snapshot-two'), revision: 500 }] });
  await tick();
  ok('快照换代（不带帧）后不残留上一个 runtime 的 thinking 与 usage', thinkingBlock() === null && !usageButton());
  thinkDelta('G', 1, 'G-新代次思考', 'snapshot-two');
  await tick();
  ok('快照换代后新 runtime 的 thinking 正常进入', thinkingBlock().querySelector('.ui2-runtime-thinking-body').textContent === 'G-新代次思考');

  /* ================= 14. 滚动：切会话隔离 + 流式不抢视口 ================= */

  /* jsdom 不做布局，scrollTop 可写但 scrollHeight/clientHeight 恒为 0（差值 0 →
   * 判定为贴底）。这里用可写的 scrollTop 验证「切会话恢复」，用对象替身验证
   * 「上滚后不跟随」的判据本身，避免 jsdom 的 0 高度把这条断言变成假绿。 */
  const scrollHost = document.createElement('div'); host.append(scrollHost);
  const scrollView = createRuntimeConversation({ host: scrollHost });
  runtimeStore.seed({ backendInstance: 'backend', items: [item('S1'), item('S2')] });
  delta('S1', 1, 'S1'); delta('S2', 1, 'S2');
  scrollView.show('S1'); await tick();
  const scrollOutput = () => scrollHost.querySelector('.rtc-output');
  scrollOutput().scrollTop = 42;
  scrollView.show('S2'); await tick();
  scrollOutput().scrollTop = 7;
  scrollView.show('S1'); await tick();
  ok('切回 S1 恢复 S1 自己的滚动位置（不串到 S2）', scrollOutput().scrollTop === 42);
  scrollView.show('S2'); await tick();
  ok('切回 S2 恢复 S2 自己的滚动位置', scrollOutput().scrollTop === 7);

  /* 判据本身：用一个能算出差值的替身，把「贴底 / 上滚」两种情形各测一次。 */
  const { shouldFollow } = await import('../public/runtime-display.js');
  ok('近底 160 以内算贴底（跟随新内容）', shouldFollow({ scrollHeight: 1000, scrollTop: 900, clientHeight: 100 }) === true
    && shouldFollow({ scrollHeight: 1000, scrollTop: 750, clientHeight: 100 }) === true);
  ok('上滚超过 160 就不再跟随（视口归用户）', shouldFollow({ scrollHeight: 1000, scrollTop: 700, clientHeight: 100 }) === false
    && shouldFollow({ scrollHeight: 1000, scrollTop: 0, clientHeight: 100 }) === false);
  ok('恰好 160 边界不跟随（与 Classic 的 < 160 严格同一规则）', shouldFollow({ scrollHeight: 1000, scrollTop: 740, clientHeight: 100 }) === false);
  scrollView.dispose(); scrollHost.remove();

  /* ================= 15. 投影自己的记录也有界 ================= */

  const capped = createRuntimeDisplay({ maxConversations: 2 });
  const capStore = runtimeStore;
  capStore.seed({ backendInstance: 'backend', items: [item('F1'), item('F2'), item('F3')] });
  for (const id of ['F1', 'F2', 'F3']) {
    observeRuntimeFrame({ type: 'runtime_event', owner: owner(id), eventSequence: 1,
      event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: id + '-思考' } } });
  }
  ok('投影只保留最近 N 条会话记录（有界内存）',
    capped.thinkingOf('F3')?.text === 'F3-思考' && (capped.thinkingOf('F1') === null || capped.thinkingOf('F2') === null));
  capped.dispose();

  const completed = createRuntimeDisplay();
  runtimeStore.seed({ backendInstance: 'backend', items: [item('U')] });
  frame('U', 1, { type: 'message_start', message: { role: 'assistant' } });
  frame('U', 2, { type: 'message_update', usage: { output: 9 } });
  ok('集成：流式用量明确为临时观察值', completed.usageOf('U')?.source === 'message_update');
  frame('U', 3, { type: 'message_end', message: { role: 'assistant', content: [] } });
  ok('集成：终值usage缺失时省略，不继续声称仍在累计', completed.usageOf('U') === null);
  completed.dispose();

  const isolatedStore = createRuntimeStore();
  let accepted;
  const isolatedDisplay = createRuntimeDisplay({ store: isolatedStore, subscribe: fn => { accepted = fn; return () => {}; } });
  isolatedStore.seed({ backendInstance: 'backend', items: [item('I')] });
  const isolatedFrame = { type: 'runtime_event', owner: owner('I'), eventSequence: 1, event: { type: 'message_update', usage: { output: 3 }, assistantMessageEvent: { type: 'thinking_delta', delta: 'old backend thinking' } } };
  if (isolatedStore.apply(isolatedFrame)) accepted(isolatedFrame);
  ok('集成：展示投影只读已接受的fixture记录', isolatedDisplay.thinkingOf('I')?.text === 'old backend thinking');
  const closedFrame = { type: 'runtime_closed', backendInstance: 'backend', conversationId: 'I', owner: owner('I'), item: item('I', { owner: null, lifecycle: 'closed' }) };
  if (isolatedStore.apply(closedFrame)) accepted(closedFrame);
  ok('集成：原位关闭仍保留本次已观察展示', isolatedDisplay.thinkingOf('I')?.text === 'old backend thinking');
  ok('换代前原位关闭记录确实含旧用量', isolatedDisplay.usageOf('I')?.output === 3);
  const beforeHandoff = isolatedStore.get('I');
  isolatedStore.seed({ backendInstance: 'replacement', items: [item('I', { owner: null, lifecycle: 'closed' })] });
  ok('换代保留同一恢复记录，但广播之前读取也不能看到旧用量',
    isolatedStore.get('I') === beforeHandoff && isolatedDisplay.usageOf('I') === null);
  accepted();
  ok('集成：后端换代同id dormant不继承旧thinking或usage', isolatedDisplay.thinkingOf('I') === null && isolatedDisplay.usageOf('I') === null);
  isolatedStore.seed({ backendInstance: 'backend', items: [item('I')] });
  if (isolatedStore.apply(isolatedFrame)) accepted(isolatedFrame);
  ok('移除记录前确实已重新观察到思考和用量',
    isolatedDisplay.thinkingOf('I')?.text === 'old backend thinking' && isolatedDisplay.usageOf('I')?.output === 3);
  isolatedStore.seed({ backendInstance: 'empty-backend', items: [] });
  ok('集成：当前store记录已移除时读取不能返回残留展示', isolatedDisplay.thinkingOf('I') === null && isolatedDisplay.usageOf('I') === null);
  isolatedDisplay.dispose();

  view.dispose(); dom.window.close();
  console.log(`Runtime display projection: ${checks}/${checks}`);
  } finally {
    for (const view of ownedViews) { view.element.querySelectorAll('.thinking-dots').forEach(stopThinkingDotsCycle); view.dispose(); }
    dom.window.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
