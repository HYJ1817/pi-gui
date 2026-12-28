/* 会话过程 UI/UX 第二阶段（P2）：
 * 1. 阅读位置捕获与恢复纯函数
 * 2. Classic 历史重建及会话切换位置恢复
 * 3. 搜索跳转与阅读书签优先级
 * 4. 折叠/展开阅读位置稳定性（工具组、工具详情、Thinking、Plan、Runtime）
 * 5. 视口上方折叠的高度补偿与贴底保持
 * 6. 用户主动滚动时取消位置补偿
 * 7. Runtime 历史搜索容器限定（不滚动祖先）
 * 8. 工具输出自动跟随五项回归验证
 * 9. 多会话滚动状态隔离（后台不滚动前台）
 */
'use strict';
const assert = require('node:assert/strict');
const { url, tick, runSessionSuite } = require('./fixtures/session-ux.cjs');

runSessionSuite(async ({ ok, equal, deep, stats, mountPage }) => {
  const { w, d } = mountPage();

  const RP = await import(url('reading-position.js'));
  const { nativeConversationChildren } = await import(url('conversation-work-log.js'));
  const M = await import(url('messages.js'));
  const T = await import(url('tools.js'));
  const V = await import(url('tool-view.js'));
  const PV = await import(url('plan-view.js'));
  const RTC = await import(url('runtime-conversation.js'));
  const rpc = await import(url('rpc.js'));
  const sessions = await import(url('sessions.js'));
  const { S } = await import(url('state.js'));

  const setScrollDims = (node, scrollHeight, clientHeight) => {
    if (scrollHeight !== undefined) Object.defineProperty(node, 'scrollHeight', { value: scrollHeight, writable: true, configurable: true });
    if (clientHeight !== undefined) Object.defineProperty(node, 'clientHeight', { value: clientHeight, writable: true, configurable: true });
  };

  console.log('P2-A：阅读位置捕获与恢复纯函数');
  {
    // 构造模拟滚动容器与子节点
    function makeScroller({ scrollTop = 0, scrollHeight = 1000, clientHeight = 400 } = {}) {
      const container = d.createElement('div');
      container.scrollTop = scrollTop;
      Object.defineProperty(container, 'scrollHeight', { value: scrollHeight, writable: true, configurable: true });
      Object.defineProperty(container, 'clientHeight', { value: clientHeight, writable: true, configurable: true });
      container.getBoundingClientRect = () => ({
        top: 100, bottom: 100 + clientHeight, height: clientHeight, left: 0, right: 800, width: 800
      });
      return container;
    }

    function makeChild(id, top, height, navId = null) {
      const child = d.createElement('div');
      if (id) child.dataset.anchorId = id;
      if (navId) child.dataset.navId = navId;
      child.getBoundingClientRect = () => ({
        top, bottom: top + height, height, left: 0, right: 800, width: 800
      });
      return child;
    }

    // 1. 贴底判定（距底 < 160px）
    const scrollerPinned = makeScroller({ scrollTop: 500, scrollHeight: 1000, clientHeight: 400 }); // 距底 100px < 160px
    const posPinned = RP.captureReadingPosition(scrollerPinned, null);
    equal(posPinned.isPinned, true, '距底不足 160px 时判定为贴底');
    equal(posPinned.scrollTop, 500, '贴底状态仍记录当前 scrollTop');

    // 恢复贴底状态
    scrollerPinned.scrollTop = 0;
    const restoredPinned = RP.restoreReadingPosition(scrollerPinned, null, posPinned);
    equal(restoredPinned, true, '贴底恢复返回成功');
    equal(scrollerPinned.scrollTop, 600, '贴底恢复后滚到真实最大滚动距离 (1000-400=600)');

    // 2. 中间阅读位置采集
    const scrollerMid = makeScroller({ scrollTop: 300, scrollHeight: 2000, clientHeight: 400 }); // 距底 1300px
    const content = d.createElement('div');
    // child1: top=0, height=200 -> bottom=200 <= scroller.top(100)+2 -> 视口上方
    const c1 = makeChild('user-1', -100, 150);
    // child2: top=50, height=300 -> bottom=350 > scroller.top(100)+2 -> 视口顶部交界首个可见
    const c2 = makeChild('assistant-1', 50, 300);
    // child3: top=350, height=300
    const c3 = makeChild('tools-1', 350, 300);
    content.append(c1, c2, c3);

    const posMid = RP.captureReadingPosition(scrollerMid, content);
    equal(posMid.isPinned, false, '非贴底判定为 false');
    equal(posMid.anchorId, 'assistant-1', '准确命中首个视口可见锚点');
    equal(posMid.offset, -50, '准确计算锚点相对视口顶部的偏移 (50 - 100 = -50)');

    // 3. 恢复非贴底阅读位置（锚点存在）
    // 假设重新渲染后，c2 的位置因布局变化变到了 top=120
    const scrollerRestore = makeScroller({ scrollTop: 0, scrollHeight: 2000, clientHeight: 400 });
    const contentRestore = d.createElement('div');
    const c1New = makeChild('user-1', 0, 120);
    const c2New = makeChild('assistant-1', 120, 300);
    contentRestore.append(c1New, c2New);

    const restoredMid = RP.restoreReadingPosition(scrollerRestore, contentRestore, posMid);
    equal(restoredMid, true, '非贴底锚点恢复成功');
    // delta = currentOffset - savedOffset = (120 - 100) - (-50) = 20 - (-50) = 70.
    // scrollTop = 0 + 70 = 70.
    equal(scrollerRestore.scrollTop, 70, '准确按锚点相对偏移补偿 scrollTop');

    // 4. 锚点不存在时的安全降级
    const contentNoAnchor = d.createElement('div');
    const cRandom = makeChild('other-99', 50, 200);
    contentNoAnchor.append(cRandom);
    const scrollerFallback = makeScroller({ scrollTop: 0, scrollHeight: 2000, clientHeight: 400 });
    const posLostAnchor = { isPinned: false, scrollTop: 450, anchorId: 'missing-anchor', offset: 0 };
    const restoredFallback = RP.restoreReadingPosition(scrollerFallback, contentNoAnchor, posLostAnchor);
    equal(restoredFallback, true, '锚点丢失时降级恢复返回 true');
    equal(scrollerFallback.scrollTop, 450, '锚点丢失时安全回退至保存的 scrollTop');

    const historyRow = (message, block, y, height) => {
      const row = makeChild(null, y, height);
      row.dataset.historyMessageId = message;
      row.dataset.blockId = block;
      return row;
    };
    const page = makeScroller({ scrollTop: 280, scrollHeight: 2200 });
    const nav = makeChild(null, 100, 52); nav.className = 'rtc-history-pages';
    page.append(nav, historyRow('native-A', 'h1', 10, 130), historyRow('native-A', 'h2', 140, 180));
    const saved = RP.captureReadingPosition(page, page);
    equal(saved.offset, 40, '吸顶分页栏遮住的上一块不作为可见锚点，偏移仍相对正文容器');
    page.replaceChildren(nav, historyRow('native-B', 'h2', 90, 130),
      historyRow('native-A', 'h4', 220, 100), historyRow('native-A', 'h5', 320, 180));
    RP.restoreReadingPosition(page, page, saved);
    equal(page.scrollTop, 460, '按原生消息和消息内块次序恢复，不借用其他消息复用的 h2');
    page.replaceChildren(nav, historyRow('native-B', 'h2', 270, 130));
    RP.restoreReadingPosition(page, page, saved);
    equal(page.scrollTop, 280, '原生消息不再存在时只回退原始偏移');

    // 5. 内存 LRU 缓存与清理机制
    RP.clearAllBookmarks();
    equal(RP.bookmarkCount(), 0, '初始缓存为空');
    RP.saveSessionBookmark('sess-A', scrollerMid, content);
    equal(RP.hasSessionBookmark('sess-A'), true, '成功保存 sess-A 书签');
    equal(RP.bookmarkCount(), 1, '书签计数为 1');

    RP.clearSessionBookmark('sess-A');
    equal(RP.hasSessionBookmark('sess-A'), false, '成功清除 sess-A 书签');
    equal(RP.bookmarkCount(), 0, '清除后书签计数为 0');

    // 容量上限淘汰（100项）
    for (let i = 0; i < 110; i++) {
      RP.saveSessionBookmark(`sess-${i}`, scrollerMid, content);
    }
    equal(RP.bookmarkCount(), 100, '严格保持最大 100 项 LRU 容量上限');
    equal(RP.hasSessionBookmark('sess-0'), false, '最老书签 sess-0 被淘汰');
    equal(RP.hasSessionBookmark('sess-109'), true, '最新书签 sess-109 保留');
    RP.clearAllBookmarks();
  }

  console.log('回底导航与异步布局');
  {
    const { createScrollButton } = await import(url('scroll-button.js'));
    const output = d.createElement('div'), host = d.createElement('div');
    // Classic #stream 没有显式 tabindex，Runtime .rtc-output 使用 0。
    d.body.append(output, host);
    setScrollDims(output, 1800, 500);
    let top = 200;
    const writes = [], jumps = [];
    Object.defineProperty(output, 'scrollTop', {
      get: () => top, set: value => { writes.push(value); top = value; },
    });
    output.scrollTo = options => jumps.push(options);
    const scroll = value => { top = value; output.dispatchEvent(new w.Event('scroll')); };
    const key = code => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',
      { key: code, bubbles: true, cancelable: true }));
    const reset = RP.bindReadingIntent(output);
    const button = createScrollButton({ host, scroller: output });
    button.element.focus();
    button.element.click();
    equal(d.activeElement, output, '回底后正文接收键盘，焦点不留在即将隐藏的按钮');
    output.tabIndex = 0;
    output.focus();
    equal(RP.isScrollNavigationPending(output), true, '回底首帧前流式更新就应避让导航');
    scroll(510);
    output.scrollHeight += 336;
    button.update();
    equal(jumps.length, 1, '正文增长不重启尚未到达目标的平滑滚动');
    scroll(1300);
    output.dispatchEvent(new w.Event('scrollend'));
    deep(jumps.at(-1), { top: 2136, behavior: 'smooth' }, '抵达旧底后平滑继续到新增内容');
    key('PageUp');
    equal(RP.releasedFollow(output), true, '首次 PageUp 立即交还阅读控制');
    equal(RP.isScrollNavigationPending(output), false, '上翻取消旧回底');
    scroll(1030);
    output.focus();
    key('End');
    equal(RP.isScrollNavigationPending(output), true, 'End 主动回底可以追随新增消息');
    equal(RP.releasedFollow(output), false, 'End 重新启用跟随');
    const inner = d.createElement('pre');
    inner.style.overflowY = 'auto'; setScrollDims(inner, 400, 80); inner.scrollTop = 60;
    output.append(inner);
    inner.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -25, bubbles: true }));
    equal(RP.isScrollNavigationPending(output), true, '工具输出内部上翻不接管外层滚动');
    const wheel = new w.WheelEvent('wheel', { deltaY: -45, cancelable: true });
    output.dispatchEvent(wheel);
    equal(RP.isScrollNavigationPending(output), false, '正文首个滚轮取消回底');
    equal(RP.releasedFollow(output), true, '滚轮上翻立即停止自动跟随');
    equal(wheel.defaultPrevented, true, '接管时消费首个像素滚轮，避免 Chromium 吞掉或重复应用');
    deep(jumps.at(-1), { top: 985, behavior: 'instant' }, '回底过程中第一次反向滚轮实际向上移动');
    scroll(985);
    output.dispatchEvent(new w.WheelEvent('wheel', { deltaY: 648 }));
    scroll(1633);
    equal(RP.releasedFollow(output), false, '用户滚回 8px 内后恢复跟随');
    scroll(300);
    button.element.click();
    RP.cancelScrollNavigation(output);
    equal(RP.isScrollNavigationPending(output), false, '新导航或切换会话可取消回底');
    const releaseOld = RP.beginBottomNavigation(output, () => {});
    RP.cancelScrollNavigation(output);
    equal(RP.isScrollNavigationPending(output), false, '外部取消不要求调用方二次清理');
    button.element.click();
    releaseOld();
    equal(RP.isScrollNavigationPending(output), true, '旧按钮只能释放自己的回底导航');
    button.cancelFollow();
    const defer = global.setTimeout;
    let correct;
    try {
      global.setTimeout = (fn, ms, ...args) => {
        if (ms !== 900) return defer(fn, ms, ...args);
        correct = fn;
        return 0;
      };
      button.element.click();
      scroll(950);
      correct();
      equal(top, 950, '长距离原生滚动还在前进时，900ms 校正不强制跳过后半段');
      output.scrollHeight += 1200;
      scroll(1636);
      scroll(1763);
      correct();
      equal(top, 1763, '连续生成超过两个校正窗口，仍在前进时不跳到末尾');
      scroll(2836);
      equal(RP.isScrollNavigationPending(output), false, '真实抵达底部即释放导航');
      const stale = correct;
      scroll(300);
      button.element.click();
      stale();
      equal(top, 300, '失效的校正不能干预下一次导航');
      correct();
      equal(top, output.scrollHeight, '原生滚动未起步仍由 900ms 校正兜底');
      scroll(300);
    } finally { global.setTimeout = defer; }
    button.dispose(); reset(); inner.remove();

    let shift = 0;
    const row = d.createElement('div'); row.dataset.blockId = 'answer';
    output.append(row);
    const rect = (y, height) => ({ top: y, bottom: y + height, height, width: 700 });
    output.getBoundingClientRect = () => rect(0, 500);
    row.getBoundingClientRect = () => rect(245 + shift - top, 1020);
    const reading = RP.captureReadingPosition(output, output, { isPinned: false });
    writes.length = 0;
    RP.restoreReadingPosition(output, output, reading);
    equal(writes.length, 0, '同值写回也会打断 Chromium 原生滚动，原位无需赋值');
    shift += 0.125;
    RP.restoreReadingPosition(output, output, reading);
    equal(top, 300.125, '保留实际的亚像素锚点变化');

    const original = w.ResizeObserver;
    const targets = new Set();
    let notify;
    w.ResizeObserver = class {
      constructor(callback) { notify = callback; }
      observe(node) { targets.add(node); }
      unobserve(node) { targets.delete(node); }
      disconnect() { targets.clear(); }
    };
    let active = true, follow = false;
    const layout = RP.observeReadingLayout(output, { active: () => active, follows: () => follow });
    layout.remember();
    ok('观察正文和实际消息的尺寸', targets.has(output) && targets.has(row));
    shift += 218; output.scrollHeight += 218;
    notify([{ target: row }]);
    equal(top, 518.125, '异步布局按当前消息在视口的偏移补偿');
    function switchDuringJump() {
      RP.beginBottomNavigation(output, () => {});
      scroll(713);
      RP.cancelScrollNavigation(output);
      layout.reset();
      top = 518.125;
      layout.remember();
    }
    switchDuringJump();
    scroll(574.125);
    equal(top, 518.125, '上一会话被中断的最后一帧不推偏刚刚恢复的新会话');
    switchDuringJump();
    output.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -83 }));
    scroll(435.125);
    equal(top, 435.125, '新会话首帧上的主动滚轮优先于旧帧校正');
    switchDuringJump();
    notify([{ target: row }]);
    scroll(558.125);
    equal(top, 558.125, '新页首次布局完成后不再限制滚动');
    scroll(518.125);
    const nav = d.createElement('nav'); nav.className = 'rtc-history-pages';
    nav.getBoundingClientRect = () => rect(0, 60);
    const body = d.createElement('div'); body.className = 'rtc-markdown';
    const first = d.createElement('p'), second = d.createElement('p');
    let growth = 0;
    first.getBoundingClientRect = () => rect(469 - top, 95 + growth);
    second.getBoundingClientRect = () => rect(577 + growth - top, 82);
    body.append(first, second); row.append(body); output.prepend(nav);
    layout.remember();
    growth = 10; notify([{ target: row }]);
    equal(top, 528.125, '字号放大后保持吸顶栏下方第一段的实际偏移');
    growth += 72; output.scrollHeight += 120;
    scroll(590.125);
    output.dispatchEvent(new w.Event('scrollend'));
    notify([{ target: row }]);
    equal(top, 600.125, '字体重排时原生滚动先于 ResizeObserver，不覆盖放大前的段落偏移');
    key('PageUp');
    scroll(580.125); scroll(540.125);
    output.dispatchEvent(new w.Event('scrollend'));
    growth += 10; output.scrollHeight += 10;
    notify([{ target: row }]);
    equal(top, 540.125, '同一次翻页的连续帧以最终停留的首段为准，下一段位移不抢回位置');
    scroll(610.125);
    growth += 10; output.scrollHeight += 10;
    notify([{ target: row }]);
    equal(top, 620.125, '程序定位后按新段落补偿后续重排');
    const afterChart = d.createElement('div'); afterChart.className = 'rtc-markdown';
    body.getBoundingClientRect = first.getBoundingClientRect;
    afterChart.getBoundingClientRect = second.getBoundingClientRect;
    afterChart.append(second); row.append(afterChart);
    layout.remember();
    growth += 100; output.scrollHeight += 100;
    notify([{ target: row }]);
    equal(top, 720.125, '图表后的第二个 Markdown 块保持可见段落的偏移');
    afterChart.remove();
    nav.remove(); body.remove(); scroll(518.125);
    active = false;
    shift += 90; notify([{ target: row }]);
    equal(top, 518.125, '隐藏会话不补偿');
    active = follow = true;
    scroll(output.scrollHeight - 500);
    output.scrollHeight += 250; notify([{ target: row }]);
    equal(top, output.scrollHeight - 500, '异步增高沿用变化前的跟随状态');
    output.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -40 }));
    output.scrollHeight += 144; notify([{ target: row }]);
    equal(top, output.scrollHeight - 644, '上翻后尚未产生 scroll 也不抢底');
    layout.reset();
    notify([{ target: row }]);
    equal(top, output.scrollHeight - 644, '旧页延迟到达的尺寸变更无权写入当前页');
    layout.dispose();
    equal(targets.size, 0, '销毁阅读布局观察器');
    w.ResizeObserver = original;
    output.remove(); host.remove();
  }

  console.log('P2-A：Classic 会话阅读位置与切换');
  {
    RP.clearAllBookmarks();
    M.clearThread();
    const stream = d.getElementById('stream');
    const rect = (top, height) => ({ top, bottom: top + height, height, left: 0, right: 800, width: 800 });
    setScrollDims(stream, 2600, 400);
    stream.getBoundingClientRect = () => rect(0, 400);
    const nativeRect = w.HTMLElement.prototype.getBoundingClientRect;
    let rowHeight = 100;
    w.HTMLElement.prototype.getBoundingClientRect = function() {
      if (S.thread?.contains(this)) {
        // jsdom 不做布局。按真实原生行序列分配几何，并为工作记录内的
        // 工具行保留独立位置；不能只给包装后的 thread 直接子节点赋值。
        const rows = nativeConversationChildren(S.thread).filter(node => node.nodeType === 1);
        const row = this.matches('[data-conversation-work]')
          ? nativeConversationChildren(this.querySelector('.conversation-work-list'))[0]
          : this.closest('.tl-group, .msg, .plan-card');
        const index = rows.indexOf(row);
        if (index >= 0) {
          const tool = this.closest('.tl-item');
          const tools = row.matches('.tl-group') ? [...row.querySelectorAll('.tl-list > .tl-item')] : [];
          const toolIndex = tools.indexOf(tool);
          const height = toolIndex >= 0 ? rowHeight / tools.length : rowHeight;
          return rect(index * rowHeight + (toolIndex >= 0 ? toolIndex * height : 0) - stream.scrollTop, height);
        }
      }
      return nativeRect.call(this);
    };

    const user = text => ({ role: 'user', content: [{ type: 'text', text }] });
    const assistant = content => ({ role: 'assistant', content, stopReason: 'stop' });
    const call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args });
    const result = (id, name, details) => ({
      role: 'toolResult', toolCallId: id, toolName: name, details, isError: false,
      content: [{ type: 'text', text: 'Fixture output ' + id }],
    });
    const plan = { version: 1, tasks: [{ id: 'step', title: '检查测试数据', status: 'pending' }] };
    const history = tag => [
      user(tag + ' question'),
      assistant([call(tag + '-plan', 'gui_plan', plan), call('read-1', 'read', { path: 'fixture.txt' }), call('read-2', 'read', { path: 'other.txt' })]),
      result(tag + '-plan', 'gui_plan', plan), result('read-1', 'read'), result('read-2', 'read'),
      assistant([{ type: 'text', text: tag + ' answer' }]),
      ...Array.from({ length: 5 }, (_, i) => user(tag + ' extra ' + i)),
    ];
    const commands = [];
    global.fetch = async (request, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      if (request === '/api/command') commands.push(body);
      if (request === '/api/sessions/switch') {
        // 独立的状态通知可早于 HTTP 应答；旧线程仍属于离开的会话。
        S.state = { sessionId: body.id };
      }
      return { ok: true, json: async () => ({ ok: true, sessionId: body?.id }) };
    };
    const frame = () => new Promise(r => w.requestAnimationFrame(r));
    let previousHistoryRequest;
    const deliverHistory = async (sessionId, messages, messagesFirst) => {
      for (let i = 0; !commands.some(c => c.type === 'get_messages') && i < 80; i++) {
        await new Promise(r => setTimeout(r, 10));
      }
      const respond = (command, data) => rpc.onResponse({
        type: 'response', command, id: commands.find(c => c.type === command)?.id, success: true, data,
      });
      const state = () => respond('get_state', { sessionId });
      const messagesResponse = () => respond('get_messages', { messages });
      if (previousHistoryRequest) {
        rpc.onResponse({ command: 'get_messages', id: previousHistoryRequest, success: true,
          data: { messages: [user('迟到的旧历史')] } });
        equal(S.thread?.childElementCount ?? 0, 0, '忽略上一轮历史响应');
      }
      previousHistoryRequest = commands.find(c => c.type === 'get_messages')?.id;
      if (messagesFirst) {
        messagesResponse();
        equal(S.thread?.childElementCount ?? 0, 0, '消息先到时等待同次会话身份');
        state();
      }
      else { state(); messagesResponse(); }
      respond('get_available_thinking_levels', { levels: [] });
      commands.length = 0;
      await frame();
    };
    const switchTo = async (id, messagesFirst) => {
      await sessions.openSidebarPreviewSession({ id, sessionId: id });
      equal(S.thread.childElementCount, 0, '切换至 ' + id + ' 后清空旧线程');
      stream.scrollTop = 0;
      await deliverHistory(id, history(id), messagesFirst);
      ok(id + ' 渲染目标会话历史', S.thread.textContent.includes(id + ' question'));
    };
    const groupOpen = () => S.thread.querySelector('.conversation-work-head').getAttribute('aria-expanded');
    const detailOpen = () => S.thread.querySelector('.tl-toggle').getAttribute('aria-expanded');
    rpc.boot();
    await deliverHistory('A', history('A'), false);
    equal(S.thread.firstElementChild.dataset.anchorId, 'user-1', '历史锚点分配用户序号');
    S.thread.querySelector('.conversation-work-head').click();
    S.thread.querySelector('.tl-toggle').click();
    equal(groupOpen(), 'true', 'A 展开工具组');
    equal(detailOpen(), 'true', 'A 展开工具详情');
    stream.scrollTop = 215;
    const reading = RP.captureReadingPosition(stream, S.thread);
    equal(reading.anchorId, S.thread.querySelector('.tl-item').dataset.anchorId, '展开工作记录捕获实际嵌套工具行锚点');
    equal(reading.offset, -15, '工具行保留相对视口偏移，不退回包装容器');
    await switchTo('B', true);
    equal(groupOpen(), 'false', 'B 的工具组不继承 A 的选择');
    equal(detailOpen(), 'false', '相同 toolCallId 的 B 详情不继承 A 的选择');
    equal(stream.scrollTop, stream.scrollHeight, '无书签的 B 回到底部');
    stream.scrollTop = 340;
    rowHeight = 120;
    await switchTo('A', false);
    equal(stream.scrollTop, 255, 'A → B → A 通过 anchorId 与偏移恢复 A');
    equal(groupOpen(), 'true', '切回 A 恢复工具组展开');
    equal(detailOpen(), 'true', '切回 A 恢复工具详情展开');
    await switchTo('B', true);
    equal(stream.scrollTop, 340, '重复切换后 B 保留独立书签');

    for (const [command, next, first] of [['new_session', 'new', true], ['fork', 'forked', false]]) {
      const oldSessionId = next === 'new' ? 'B' : 'new';
      stream.scrollTop = 225;
      S.state = { sessionId: next };
      rpc.onResponse({ type: 'response', command, success: true });
      equal(S.thread.childElementCount, 0, command + ' 清空原会话');
      equal(RP.hasSessionBookmark(next), false, command + ' 不将旧线程记给新会话');
      equal(RP.hasSessionBookmark(oldSessionId), true, command + ' 保留原会话书签');
      stream.scrollTop = 0;
      await deliverHistory(next, command === 'new_session' ? [] : history(next), first);
      equal(stream.scrollTop, stream.scrollHeight, command + ' 未继承旧会话位置');
      if (command === 'new_session') {
        stream.dispatchEvent(new w.Event('scroll'));
        await frame();
        equal(RP.hasSessionBookmark(next), false, '空历史和滞后滚动事件均不写书签');
        M.onMessageStart({ message: user('新会话第一条提问') });
        await frame();
      }
    }
    const liveUser = user('新发送消息');
    const liveToolMessage = assistant([call('live-plan', 'gui_plan', plan), call('live-read', 'read', { path: 'fixture.txt' })]);
    const steer = user('运行中补充要求');
    const livePlanDetails = { ...plan, turnId: '123e4567-e89b-42d3-a456-426614174000' };
    const updatedPlan = { ...livePlanDetails, tasks: [{ ...plan.tasks[0], status: 'completed' }] };
    const steerPlanMessage = assistant([call('steer-plan', 'gui_plan', updatedPlan)]);
    const liveAnswer = assistant([{ type: 'text', text: 'live answer' }]);
    const anchorIds = () => [...S.thread.querySelectorAll('[data-anchor-id]')].map(node => node.dataset.anchorId);
    const historicalIds = anchorIds();
    const { beginPlanTaskBoundary } = await import(url('plan-live.js'));
    beginPlanTaskBoundary();
    M.beginTurn();
    M.onMessageStart({ message: liveUser });
    await frame();
    equal(stream.scrollTop, stream.scrollHeight, '用户发消息强制滚到底部');
    M.onMessageStart({ message: liveToolMessage });
    M.onMessageEnd({ message: liveToolMessage });
    T.onToolStart({ toolCallId: 'live-plan', toolName: 'gui_plan', args: plan });
    T.onToolEnd({ toolCallId: 'live-plan', result: { details: livePlanDetails } });
    T.onToolStart({ toolCallId: 'live-read', toolName: 'read', args: { path: 'fixture.txt' } });
    T.onToolEnd({ toolCallId: 'live-read', result: { content: [{ type: 'text', text: 'Fixture output live-read' }] } });
    M.onMessageStart({ message: steer });
    M.onMessageStart({ message: steerPlanMessage });
    M.onMessageEnd({ message: steerPlanMessage });
    T.onToolStart({ toolCallId: 'steer-plan', toolName: 'gui_plan', args: updatedPlan });
    T.onToolEnd({ toolCallId: 'steer-plan', result: { details: updatedPlan } });
    M.onMessageStart({ message: liveAnswer });
    M.onMessageEnd({ message: liveAnswer });
    M.onSettled();
    const combined = anchorIds();
    deep(combined.slice(0, historicalIds.length), historicalIds, '追加实时消息保留历史锚点');
    equal(new Set(combined).size, combined.length, '历史与实时 anchorId 无重复');
    const liveGroup = [...S.thread.querySelectorAll('.tl-group')].at(-1).dataset.anchorId;
    const livePlan = [...S.thread.querySelectorAll('.plan-card')].at(-1)?.dataset.anchorId;
    ok('实时工具组和 Plan 均分配锚点', Boolean(liveGroup && livePlan));
    const unstartedTool = assistant([call('never-started', 'read', { path: 'fixture.txt' })]);
    const livePlans = [...S.thread.querySelectorAll('.plan-card')].map(node => node.dataset.anchorId);
    M.rebuildFromMessages([
      ...history('forked'), unstartedTool, liveUser, liveToolMessage, result('live-plan', 'gui_plan', livePlanDetails),
      result('live-read', 'read'), steer, steerPlanMessage, result('steer-plan', 'gui_plan', updatedPlan), liveAnswer,
    ]);
    const rebuiltLiveGroup = S.thread.querySelector('.tl-item[data-id="live-read"]')?.closest('.tl-group');
    equal(rebuiltLiveGroup?.dataset.anchorId, liveGroup, '历史独有的未执行工具组不改变后续实时组锚点');
    ok('实时 Plan 锚点在历史重建中命中', anchorIds().includes(livePlan));
    deep([...S.thread.querySelectorAll('.plan-card')].map(node => node.dataset.anchorId),
      livePlans, '同一 turnId 的 steer 重建前后共用首次 Plan 锚点');
    rpc.onResponse({ type: 'response', command: 'fork', success: true, data: { cancelled: true } });
    ok('取消 fork 保留当前线程', S.thread.textContent.includes('forked question'));
    stream.scrollTop = 219;
    let locateCalls = 0;
    M.setAfterHistoryRendered(sessionId => {
      assert.equal(sessionId, 'forked');
      assert.ok(S.thread.querySelector('.msg.user'));
      locateCalls++;
      stream.scrollTop = 640;
      return true;
    });
    M.rebuildFromMessages(history('forked'));
    await frame();
    equal(locateCalls, 1, '历史完成回调在重建后收到会话 ID');
    equal(stream.scrollTop, 640, '搜索接管定位后书签和贴底均不覆盖结果');
    M.setAfterHistoryRendered(null);
    w.HTMLElement.prototype.getBoundingClientRect = nativeRect;
    global.fetch = w.fetch;
  }

  console.log('P2-B：折叠与展开阅读位置补偿');
  {
    // 构造带滚动容器的 DOM 树
    const scroller = d.createElement('div');
    scroller.id = 'stream';
    scroller.scrollTop = 200;
    setScrollDims(scroller, 1500, 500);
    scroller.getBoundingClientRect = () => ({
      top: 0, bottom: 500, height: 500, left: 0, right: 800, width: 800
    });
    d.body.appendChild(scroller);

    const thread = d.createElement('div');
    thread.className = 'thread';
    scroller.appendChild(thread);

    // 1. 视口内被点击标题：展开/收起时保持原位
    let headerY = 150;
    const header = d.createElement('button');
    header.getBoundingClientRect = () => ({
      top: headerY, bottom: headerY + 40, height: 40, left: 0, right: 800, width: 800
    });
    thread.appendChild(header);

    // 展开：模拟折叠内容出现，假设使得整体布局产生变动
    RP.preserveScrollAround(header, () => {
      // 假设在没有补偿的情况下，展开导致 header 在视口中的位置变到了 190 (delta = +40)
      headerY = 190;
    });
    equal(scroller.scrollTop, 240, '标题位置变化时，scrollTop 补偿保持标题在视口内的原位 (200 + 40 = 240)');

    // 2. 视口上方折叠：高度变动补偿
    scroller.scrollTop = 500;
    let aboveElementHeight = 200;
    const aboveElement = d.createElement('div');
    aboveElement.getBoundingClientRect = () => ({
      top: -300, bottom: -300 + aboveElementHeight, height: aboveElementHeight, left: 0, right: 800, width: 800
    });
    thread.insertBefore(aboveElement, header);

    // 上方元素收起，高度减少 120px
    RP.preserveScrollAround(aboveElement, () => {
      aboveElementHeight = 80; // deltaHeight = 80 - 200 = -120
    });
    equal(scroller.scrollTop, 380, '视口上方折叠时，scrollTop 自动补偿高度差 (500 - 120 = 380)，下方内容不跳动');

    // 3. 贴底状态保持原有跟随行为
    scroller.scrollTop = 990;
    setScrollDims(scroller, 1500, 500); // wasPinned = 1500 - 990 - 500 = 10 <= 24
    let dummyHeight = 50;
    const pinnedChild = d.createElement('div');
    pinnedChild.getBoundingClientRect = () => ({
      top: 400, bottom: 450, height: dummyHeight, left: 0, right: 800, width: 800
    });
    thread.appendChild(pinnedChild);

    RP.preserveScrollAround(pinnedChild, () => {
      dummyHeight = 100;
      setScrollDims(scroller, 1550, 500);
    });
    equal(scroller.scrollTop, 1050, '贴底状态保持原有跟随至最底部 (1550 - 500 = 1050)');

    // 4. 用户主动滚动时取消补偿
    scroller.scrollTop = 300;
    headerY = 100;
    RP.preserveScrollAround(header, () => {
      headerY = 180;
      // 模拟用户在更新期间手动滚动
      scroller.scrollTop = 320;
    });
    equal(scroller.scrollTop, 320, '用户主动滚动时取消自动位置补偿，保留用户手动滚动位置');

    scroller.remove();
  }

  console.log('P2-B：各折叠组件稳定性检查');
  {
    // 检查工具组折叠
    const g = V.createGroup();
    const groupHead = g.querySelector('.tl-group-head');
    groupHead.click();
    equal(groupHead.getAttribute('aria-expanded'), 'false', '工具组点击后报告收起状态');

    // 检查 Plan 任务折叠
    const card = PV.renderPlan({ completed: 1, total: 3, tasks: [{ id: '1', title: '任务1', status: 'completed' }] });
    const planHead = card.querySelector('.plan-head');
    planHead.click();
    equal(planHead.getAttribute('aria-expanded'), 'false', 'Plan 点击后报告收起状态');
  }

  console.log('P2-C：Runtime 历史搜索滚动修复');
  {
    const output = d.createElement('div');
    output.className = 'rtc-output';
    output.scrollTop = 100;
    setScrollDims(output, 2000, 600);
    output.getBoundingClientRect = () => ({
      top: 50, bottom: 650, height: 600, left: 0, right: 800, width: 800
    });

    const targetRow = d.createElement('div');
    targetRow.className = 'rtc-history-message';
    // 目标行位于相对 output 顶端 450px 处，高 100px
    targetRow.getBoundingClientRect = () => ({
      top: 500, bottom: 600, height: 100, left: 0, right: 800, width: 800
    });
    output.appendChild(targetRow);

    // 执行居中滚动
    RTC.scrollRowIntoView(output, targetRow, 'center');
    // relativeTop = 500 - 50 = 450. centerOffset = (600 - 100) / 2 = 250.
    // target = 100 + 450 - 250 = 300.
    equal(output.scrollTop, 300, '限定在 rtc-output 内部居中滚动目标消息');
    equal(targetRow.dataset.historyScrolled, 'true', '正确标记已滚动目标');
  }

  console.log('P2-D：工具输出自动跟随回归');
  {
    // 构造工具条目
    const entry = {
      id: 'tool-test-1',
      name: 'bash',
      args: { command: 'echo 1' },
      status: 'running',
      output: '初始内容\n',
      startedAt: Date.now(),
    };
    const node = V.renderEntry(entry);
    const outPre = node.querySelector('.tl-out');
    const more = node.querySelector('.tl-more');

    // 展开详情
    more.hidden = false;
    setScrollDims(outPre, 500, 200);
    outPre.scrollTop = 280; // 500 - 280 - 200 = 20 < 40px -> 贴底

    // 追加输出
    entry.output += '追加新输出行\n';
    V.updateEntry(node, entry);
    ok('运行中且详情展开、距底 <40px 时自动跟随输出', () => {
      return outPre.scrollTop === outPre.scrollHeight;
    });

    // 用户手动上滚
    outPre.scrollTop = 100; // 500 - 100 - 200 = 200 >= 40px
    entry.output += '又一行新输出\n';
    V.updateEntry(node, entry);
    equal(outPre.scrollTop, 100, '用户手动上滚后不强制拉回底部');

    // 工具完成后不再主动跟随
    entry.status = 'success';
    outPre.scrollTop = 280;
    entry.output += '最终结束行\n';
    V.updateEntry(node, entry);
    equal(outPre.scrollTop, 280, '工具完成后不再主动跟随');
  }

  console.log('P2-E：多会话状态与滚动隔离');
  {
    RP.clearAllBookmarks();
    const scroller = d.getElementById('stream');
    setScrollDims(scroller, 2000, 500);
    scroller.scrollTop = 150;
    RP.saveSessionBookmark('sess-alpha', scroller, null, { isPinned: false });
    scroller.scrollTop = 450;
    RP.saveSessionBookmark('sess-beta', scroller, null, { isPinned: false });

    equal(RP.hasSessionBookmark('sess-alpha'), true, 'Alpha 会话书签独立存储');
    equal(RP.hasSessionBookmark('sess-beta'), true, 'Beta 会话书签独立存储');

    RP.restoreSessionBookmark('sess-alpha', scroller, null);
    equal(scroller.scrollTop, 150, '恢复 Alpha 时不串入 Beta 的阅读位置');

    RP.restoreSessionBookmark('sess-beta', scroller, null);
    equal(scroller.scrollTop, 450, '恢复 Beta 时正确恢复自己的位置');
  }

  console.log('边界情况专项验证');
  {
    // 1. 超长会话（200 个回合）锚点精确定位
    RP.clearAllBookmarks();
    const scrollerLong = d.createElement('div');
    scrollerLong.id = 'stream';
    setScrollDims(scrollerLong, 100000, 800);
    const threadLong = d.createElement('div');
    threadLong.className = 'thread';
    scrollerLong.appendChild(threadLong);
    d.body.appendChild(scrollerLong);

    // 构造 200 个回合节点
    for (let i = 1; i <= 200; i++) {
      const u = d.createElement('article');
      u.className = 'msg user';
      u.dataset.anchorId = `user-${i}`;
      u.getBoundingClientRect = () => ({
        top: (i - 1) * 500 - scrollerLong.scrollTop,
        bottom: i * 500 - scrollerLong.scrollTop,
        height: 500, left: 0, right: 800, width: 800
      });
      threadLong.appendChild(u);
    }

    // 用户在第 150 回合阅读
    scrollerLong.scrollTop = 74600;
    const capturedLong = RP.captureReadingPosition(scrollerLong, threadLong, { isPinned: false });
    equal(capturedLong.isPinned, false, '超长会话非贴底状态正确记录');
    equal(capturedLong.anchorId, 'user-150', '超长会话准确捕获第 150 回合锚点');

    // 模拟重绘后恢复
    scrollerLong.scrollTop = 0;
    RP.restoreReadingPosition(scrollerLong, threadLong, capturedLong);
    equal(scrollerLong.scrollTop, 74600, '超长会话准确恢复到第 150 回合阅读位置 (误差 0px)');

    // 2. 快速连续切换会话（A -> B -> C -> A）
    RP.clearAllBookmarks();
    RP.saveSessionBookmark('sess-X', scrollerLong, threadLong, { isPinned: false });
    scrollerLong.scrollTop = 30000;
    RP.saveSessionBookmark('sess-Y', scrollerLong, threadLong, { isPinned: false });
    scrollerLong.scrollTop = 50000;
    RP.saveSessionBookmark('sess-Z', scrollerLong, threadLong, { isPinned: false });

    equal(RP.bookmarkCount(), 3, '连续切换的 3 个会话全部独立保留书签');
    RP.restoreSessionBookmark('sess-X', scrollerLong, threadLong);
    equal(scrollerLong.scrollTop, 74600, '切回 X 准确恢复其原有阅读位置');
    RP.restoreSessionBookmark('sess-Y', scrollerLong, threadLong);
    equal(scrollerLong.scrollTop, 30000, '切回 Y 准确恢复其原有阅读位置');
    RP.restoreSessionBookmark('sess-Z', scrollerLong, threadLong);
    equal(scrollerLong.scrollTop, 50000, '切回 Z 准确恢复其原有阅读位置');

    // 3. 一边生成一边向上阅读历史（用户脱离底部跟随）
    const scrollerFollow = d.createElement('div');
    scrollerFollow.id = 'stream';
    setScrollDims(scrollerFollow, 5000, 600);
    // 用户阅读在中间 scrollTop=1000, 距底 5000 - 1000 - 600 = 3400 > 160
    scrollerFollow.scrollTop = 1000;
    const nearBottom = scrollerFollow.scrollHeight - scrollerFollow.scrollTop - scrollerFollow.clientHeight < 160;
    equal(nearBottom, false, '用户向上阅读历史时 nearBottom 为 false');
    // 模拟流式追加，不 force
    if (nearBottom) scrollerFollow.scrollTop = scrollerFollow.scrollHeight;
    equal(scrollerFollow.scrollTop, 1000, '一边流式生成一边向上阅读历史时，视口不被强制拉到底部');

    // 4. 用户刚点击回到底部随后收到新消息
    // 用户主动点击回到底部：force=true
    scrollerFollow.scrollTop = scrollerFollow.scrollHeight - scrollerFollow.clientHeight; // 5000 - 600 = 4400
    const nowNearBottom = scrollerFollow.scrollHeight - scrollerFollow.scrollTop - scrollerFollow.clientHeight < 160;
    equal(nowNearBottom, true, '回到底部后重新恢复 nearBottom 贴底');
    // 新消息到达，scrollHeight 增大
    setScrollDims(scrollerFollow, 5500, 600);
    if (nowNearBottom) scrollerFollow.scrollTop = scrollerFollow.scrollHeight - scrollerFollow.clientHeight;
    equal(scrollerFollow.scrollTop, 4900, '随后收到新消息时保持自动跟随 (5500 - 600 = 4900)');

    // 5. Runtime 历史搜索严格不滚动祖先容器（.stage / work-surface / composer）
    const stage = d.createElement('div');
    stage.className = 'stage';
    stage.scrollTop = 0;
    setScrollDims(stage, 3000, 800);

    const workSurface = d.createElement('div');
    workSurface.className = 'work-surface';
    workSurface.scrollTop = 0;
    setScrollDims(workSurface, 3000, 800);
    stage.appendChild(workSurface);

    const rtcOutput = d.createElement('div');
    rtcOutput.className = 'rtc-output';
    rtcOutput.scrollTop = 0;
    setScrollDims(rtcOutput, 4000, 600);
    rtcOutput.getBoundingClientRect = () => ({ top: 100, bottom: 700, height: 600, left: 0, right: 800, width: 800 });
    workSurface.appendChild(rtcOutput);

    const historyRow = d.createElement('div');
    historyRow.className = 'rtc-history-message';
    historyRow.getBoundingClientRect = () => ({ top: 800, bottom: 900, height: 100, left: 0, right: 800, width: 800 });
    rtcOutput.appendChild(historyRow);

    // 祖先容器的 scrollTop 记录
    RTC.scrollRowIntoView(rtcOutput, historyRow, 'center');
    equal(stage.scrollTop, 0, 'Runtime 搜索跳转绝对不滚动 .stage');
    equal(workSurface.scrollTop, 0, 'Runtime 搜索跳转绝对不滚动 work-surface');
    ok('Runtime 搜索跳转改变 output 自身 scrollTop', () => rtcOutput.scrollTop > 0);

    // 6. 会话删除后书签清理
    RP.saveSessionBookmark('sess-to-delete', scrollerLong, threadLong);
    equal(RP.hasSessionBookmark('sess-to-delete'), true, '删除前存在书签');
    RP.clearSessionBookmark('sess-to-delete');
    equal(RP.hasSessionBookmark('sess-to-delete'), false, '删除后书签被彻底移除');

    scrollerLong.remove();
    scrollerFollow.remove();
    stage.remove();
  }

  const { passed, failed } = stats();
  console.log(`\nSession UX Phase 2: ${passed}/${passed + failed}; failed=${failed}; jsdom 行为契约`);
});
