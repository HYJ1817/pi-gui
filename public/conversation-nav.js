/* 会话内提问导航（Conversation Minimap）。
 *
 * 聊天区左边一列低对比度短线，每条对应当前会话里的**一次用户提问**。
 * hover 看摘要、点击平滑跳过去、滚动时当前那条自动高亮。
 *
 * ---------- 它是什么、不是什么 ----------
 *
 * 它是**同一会话内的导航**。不是会话历史列表、不是 Codex Sessions、
 * 不是 Planner 的计划历史 —— 那些各自有别的入口。
 *
 * ---------- 三条设计原则 ----------
 *
 * 1. **导航单位只有用户消息。** assistant / tool call / tool result / thinking
 *    都不画点。否则长会话左边会变成一根密密麻麻的刻度尺，而且那些点对
 *    「我想回到某次提问」这件事毫无帮助。
 *
 * 2. **DOM 是唯一权威，本模块不存消息副本。** 每条 anchor 就是 `.msg.user`
 *    那个元素本身；导航只持有 `{ id, element, marker, preview }`。
 *    历史重建 / fork / retry 之后一律**重新扫 DOM**（rebuildConversationNav），
 *    不自己维护一份会漂移的 messages 列表。
 *
 * 3. **滚动时不碰布局。** 位置缓存在 `topInContent` 里，只在内容或尺寸变化时
 *    重算（debounce）。判断「当前是第几条」用二分查缓存值 ——
 *    滚动路径上一次 getBoundingClientRect 都不做。
 *    IntersectionObserver 只用来在「某条 anchor 越过顶部带」时通知我们重算，
 *    平时完全不工作。
 */
import { el, S } from './state.js';
import { uiText } from './ui-language.js';
import { beginScrollNavigation, cancelScrollNavigation } from './reading-position.js';

/** 顶部判定带的高度占视口比例。IO 的 rootMargin 百分比必须与这里一致。 */
const BAND_RATIO = 0.1;
const BAND_BOTTOM_MARGIN = `-${Math.round((1 - BAND_RATIO) * 100)}%`;

/** 位置重算的 debounce。streaming 每来一个 token 都会改高度，不能每次都算。 */
const LAYOUT_DEBOUNCE_MS = 160;

/** 提示文字最长多少字（§7：不要把完整 prompt 塞进 tooltip）。 */
const PREVIEW_MAX = 40;

/** 紧凑聚簇在容器上下各留的边距：整组不贴到两端。 */
const CLUSTER_PAD = 8;

/** 跳转后目标消息上方留出的余量（px）。
 *  以前靠 .msg.user 的 scroll-margin-top:56px + scrollIntoView 留空间，
 *  现在只写 #stream.scrollTop，余量在这里显式减掉。 */
const JUMP_PAD = 20;

/** One rail per transcript. The Classic wrappers below keep their original API. */
export function createConversationNav({ scroller, rail, content, selector = '.msg.user',
  getUserIndex = node => node.dataset.userIndex, reveal = null, observeMutations = false } = {}) {
  let entries = []; // { id, element, marker, preview, topInContent, top }
  let io = null, ro = null, mo = null, layoutTimer = null, scrollIdleTimer = null;
  let currentIndex = -1, seq = 0, observedRoot = null, observedThread = null;
  let rafPending = false, listening = null, wheelRail = null, disposed = false;
  const nativeAliases = new WeakMap();

  /** 运行环境有没有 IntersectionObserver。
   *  jsdom 没有（smoke 测试跑在里面），老环境也可能没有 —— 缺了不能让整个
   *  消息渲染崩掉。没有它时退回「rAF 节流的滚动判定」：仍然是二分查缓存值、
   *  仍然不读布局，只是每次滚动帧多一次 O(log n) 的比较。 */
  function ioSupported() {
    return typeof IntersectionObserver !== 'undefined';
  }

  /* ---------- 工具 ---------- */

  function ensureNav() {
    return rail?.() || null;
  }

  function threadEl() {
    const host = content?.();
    return host?.isConnected ? host : null;
  }

  /** 从消息 DOM 里取一段预览：折掉换行与多余空格，截断。 */
  function previewOf(msgEl) {
    const body = msgEl.querySelector('.rtc-history-user-text, .msg-body');
    const raw = body ? body.textContent || '' : '';
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) {
      // 只有附件的消息没有文字可展示，给个中性说明而不是空白
      return msgEl.querySelector('.msg-att-chip, .msg-file, .rtc-message-image')
        ? uiText('（附件消息）', '(Attachment)') : uiText('（空消息）', '(Empty message)');
    }
    return text.length > PREVIEW_MAX ? text.slice(0, PREVIEW_MAX) + '…' : text;
  }

  /** 扫 DOM 里全部用户消息（DOM 顺序即会话顺序）。 */
  function collectAnchors() {
    const t = threadEl();
    if (!t) return [];
    return [...t.querySelectorAll(selector)];
  }

  function makeMarker(entry) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cn-marker';
    /* 用 button 而不是带 onclick 的 div：键盘 Enter / Space 天然可用，
     * 也有正确的语义（§24）。aria-label 带上预览，读屏能听懂点了会去哪。 */
    b.setAttribute('aria-label', uiText('跳转到：', 'Go to: ') + entry.preview);
    b.title = ''; // 不用原生 tooltip，避免和自定义提示重复

    const tip = document.createElement('span');
    tip.className = 'cn-tip';
    tip.textContent = entry.preview;
    tip.setAttribute('aria-hidden', 'true');
    b.append(tip);
    const placeTip = () => {
      const rect = b.getBoundingClientRect();
      tip.style.left = (rect.right + 8) + 'px';
      tip.style.top = Math.max(20, Math.min(window.innerHeight - 20, rect.top + rect.height / 2)) + 'px';
    };
    b.addEventListener('pointerenter', placeTip);
    b.addEventListener('focus', placeTip);
    b.addEventListener('keydown', event => {
      const index = entries.indexOf(entry);
      const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
        : event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : null;
      if (next === null) return;
      event.preventDefault();
      const target = entries[Math.max(0, Math.min(entries.length - 1, next))];
      revealMarker(target);
      target?.marker.focus({ preventScroll: true });
    });

    b.addEventListener('click', (e) => {
      e.preventDefault();
      setCurrent(entries.indexOf(entry));
      scrollToEntry(entry);
    });
    return b;
  }

  /* ---------- 建立 / 重建 ---------- */

  function buildFrom(elements) {
    const nav = ensureNav();
    if (!nav) return;
    if (elements.length === entries.length && elements.every((node, index) => node === entries[index].element)) {
      for (const entry of entries) {
        const preview = previewOf(entry.element);
        if (preview === entry.preview && entry.language === document.documentElement.lang) continue;
        entry.language = document.documentElement.lang;
        entry.preview = preview;
        entry.marker.firstElementChild.textContent = preview;
        entry.marker.setAttribute('aria-label', uiText('跳转到：', 'Go to: ') + preview);
      }
      scheduleLayout();
      return;
    }
    const old = new Map(entries.map(entry => [entry.element, entry]));
    currentIndex = -1;
    entries = elements.map(element => {
      if (!element.dataset.navId) element.dataset.navId = 'msg-' + ++seq;
      const entry = old.get(element) || { id: element.dataset.navId, element, marker: null, topInContent: 0, top: 0 };
      entry.preview = previewOf(element);
      entry.language = document.documentElement.lang;
      if (!entry.marker) entry.marker = makeMarker(entry);
      else {
        entry.marker.firstElementChild.textContent = entry.preview;
        entry.marker.setAttribute('aria-label', uiText('跳转到：', 'Go to: ') + entry.preview);
        entry.marker.removeAttribute('aria-current');
        entry.marker.classList.remove('on');
      }
      entry.element.removeAttribute('data-current-question');
      return entry;
    });
    const retained = new Set(elements);
    for (const entry of old.values()) if (!retained.has(entry.element)) {
      entry.marker.remove();
      entry.element.removeAttribute('data-current-question');
    }
    let cursor = nav.firstElementChild;
    for (const entry of entries) {
      if (entry.marker === cursor) cursor = cursor.nextElementSibling;
      else nav.insertBefore(entry.marker, cursor);
    }
    layout();
    observeAnchors();
  }

  /** 整表重建。**历史恢复 / fork / retry / 切项目之后都走这里**（§10/§14/§15）。 */
  function rebuildConversationNav() {
    buildFrom(collectAnchors());
  }

  /** 实时新增一条用户消息时调用（§11：不等 assistant 回复完）。 */
  function registerConversationAnchor(element) {
    if (!element) return;
    const nav = ensureNav();
    if (!nav) return;
    if (entries.some((e) => e.element === element)) return;
    // 实时插入的这条未必是 DOM 里的最后一条（比如重放历史），按真实顺序重排一次更稳
    const all = collectAnchors();
    if (!all.includes(element)) return;
    buildFrom(all);
  }

  /** A verified fallback prompt can add a native user entry to the same visible task. */
  function registerConversationAnchorAlias(element, userIndex) {
    let aliases = nativeAliases.get(element);
    if (!aliases) { aliases = new Set(); nativeAliases.set(element, aliases); }
    aliases.add(userIndex);
  }

  function clearConversationAnchorAliases(element) {
    nativeAliases.delete(element);
  }

  function clearConversationNav() {
    cancelScrollNavigation(scroller?.());
    for (const entry of entries) entry.element.removeAttribute('data-current-question');
    entries = [];
    currentIndex = -1;
    const nav = ensureNav();
    if (nav) { nav.replaceChildren(); nav.removeAttribute('data-static'); nav.scrollTop = 0; }
    io?.disconnect();
    clearTimeout(layoutTimer); layoutTimer = null;
  }

  /* ---------- 位置计算 ---------- */

  /** debounce 一版重排。streaming / timeline 折叠 / 窗口 resize 都走这里。 */
  function scheduleLayout() {
    if (layoutTimer || disposed) return;
    layoutTimer = setTimeout(() => {
      layoutTimer = null;
      layout();
    }, LAYOUT_DEBOUNCE_MS);
  }

  function layout() {
    const stream = scroller?.();
    if (!stream) return;
    if (!entries.length) return;

    const scrollHeight = stream.scrollHeight;
    if (!scrollHeight) return;

    /* 第一步：消息在**滚动内容里**的偏移。
     *
     * 这一步与导航容器多高无关，所以放在最前面、无条件算 —— 跳转
     * （scrollToEntry）和「当前是第几条」都只依赖它。窄窗口下导航列被
     * display:none（clientHeight = 0）时也必须是最新的，否则跳转会跳错地方。
     * 读 rect 只在重排时发生（debounce 160ms），滚动路径上一次都不读。 */
    const streamTop = stream.getBoundingClientRect().top;
    const scrollTop = stream.scrollTop;
    entries.forEach((e) => {
      const anchor = observeMutations ? e.element.closest('[hidden]')?.closest('.execution-activity-group, [data-conversation-work]')?.querySelector(':scope > button') || e.element : e.element;
      const r = anchor.getBoundingClientRect();
      e.topInContent = Math.max(0, r.top - streamTop + scrollTop);
    });

    // Fixed 12px hit targets never overlap. Long sessions scroll inside the
    // existing bounded rail rather than compressing targets below usable size.
    const nav = ensureNav();
    const navH = nav ? nav.clientHeight : 0;
    if (!navH) return; // 导航列不可见（窄窗口隐藏）—— 内容偏移已经更新过了

    // Keep the anchors available to search even when the entire conversation
    // fits. A collapsed question is still a useful target: it reveals its work.
    nav.toggleAttribute('data-static', scrollHeight <= stream.clientHeight + 1
      && !entries.some(e => e.element.closest('[hidden]')));

    const n = entries.length;
    const h = 12;
    const avail = Math.max(0, navH - CLUSTER_PAD * 2);
    const step = 14;
    const span = n > 1 ? (n - 1) * step + h : h;
    const start = CLUSTER_PAD + Math.max(0, (avail - span) / 2);

    entries.forEach((e, i) => {
      e.top = start + i * step;
      e.marker.style.top = e.top + 'px';
      e.marker.style.height = h + 'px';
    });

    updateCurrent();
  }

  function revealMarker(entry) {
    const nav = ensureNav();
    if (!nav || !entry) return;
    if (entry.top < nav.scrollTop) nav.scrollTop = entry.top;
    else if (entry.top + 12 > nav.scrollTop + nav.clientHeight) nav.scrollTop = entry.top + 12 - nav.clientHeight;
  }

  /* ---------- 当前高亮 ---------- */

  /** 语义（§9）：**视口上部附近最近的一条 user message**。
   *  所以滚在一段很长的 assistant 回答里时，高亮的仍然是它前面那次提问。 */
  function updateCurrent() {
    const stream = scroller?.();
    if (!stream || !entries.length) return;
    const line = stream.scrollTop + stream.clientHeight * BAND_RATIO;

    let lo = 0;
    let hi = entries.length - 1;
    let idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid].topInContent <= line) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    setCurrent(idx);
  }

  function setCurrent(idx) {
    if (idx === currentIndex) return;
    if (entries[currentIndex]) {
      entries[currentIndex].marker.classList.remove('on');
      entries[currentIndex].marker.removeAttribute('aria-current');
      entries[currentIndex].element.removeAttribute('data-current-question');
    }
    currentIndex = idx;
    const cur = entries[idx];
    if (cur) {
      cur.marker.classList.add('on');
      cur.marker.setAttribute('aria-current', 'true');
      // Let users browse the rail without fighting automatic scroll-follow.
      if (!ensureNav()?.matches(':hover') && !ensureNav()?.contains(document.activeElement)) revealMarker(cur);
      /* §28：给当前提问挂个标记，方便以后做别的视觉。第一版不改正文外观。 */
      cur.element.setAttribute('data-current-question', 'true');
    }
  }

  /* ---------- 观察器 ---------- */

  function observeAnchors() {
    const stream = scroller?.();
    if (!stream || !ioSupported()) return;
    if (!io || observedRoot !== stream) {
      if (io) io.disconnect();
      io = new IntersectionObserver(
        () => {
          /* 只把「有 anchor 越过顶部那条带」当成信号，真正的判定交给二分。
           * 这样滚动路径上完全没有布局读取，也不需要在回调里遍历所有节点。 */
          updateCurrent();
        },
        { root: stream, rootMargin: `0px 0px ${BAND_BOTTOM_MARGIN} 0px`, threshold: 0 }
      );
      observedRoot = stream;
    }
    io.disconnect();
    for (const e of entries) io.observe(e.element);
  }

  function ensureResizeObserver() {
    if (typeof ResizeObserver === 'undefined') return;
    if (!ro) ro = new ResizeObserver(() => scheduleLayout());
    const stream = scroller?.();
    const t = threadEl();
    if (stream && stream !== observedThread) {
      // stream 尺寸变化 → 视口高度变了
      try {
        ro.observe(stream);
      } catch {
        /* noop */
      }
    }
    if (t && t !== observedThread) {
      if (observedThread) {
        try {
          ro.unobserve(observedThread);
        } catch {
          /* noop */
        }
      }
      observedThread = t;
      /* thread 的尺寸变化覆盖了两种「内容高度变了」的情况：
       * streaming 输出持续增长、Tool Timeline 展开/折叠。 */
      ro.observe(t);
    }
  }

  /* ---------- 跳转 ---------- */

  /**
   * 跳到某条用户消息。**只改 #stream 自己的 scrollTop。**
   *
   * 这里刻意**不用 element.scrollIntoView()**：浏览器会连带滚动所有
   * 「可编程滚动」的祖先。`.stage` 是 `overflow:hidden`（hidden 只是不给用户
   * 滚动条，scrollTop 照样能被脚本改），而它会话区里的可滚动子容器又把溢出
   * 传了上来 —— 于是点一下 marker，整个 workspace 往上跳 46px，顶栏被推出
   * 视口（左侧栏不动，右边原生窗口按钮还在，看起来就是「标题栏消失 / 顶部断开」）。
   * styles.css 里 `.stage` 改成 `overflow:clip` 是第二道保险，但真正的修法是
   * 这里不再请求祖先滚动。
   *
   * 目标位置在**跳转这一刻**从目标元素重算，并扣掉入场动效的位移，clamp 到
   * [0, maxScroll]，再减一个 JUMP_PAD —— 目标消息不贴死在滚动区顶部。
   * 不在 layout() 里逐条补偿：分块挂载期间整棵线程的入场动画同时在跑，逐节点
   * 读 transform 会反复触发全量样式重算（实测把 830 条重建从 ~130ms 拖到
   * ~4.8s）；而跳转一次只需要读一个目标。不用 setTimeout / scrollBy 猜测。 */
  function riseInShift(element) {
    if (typeof element.getAnimations !== 'function') return 0;
    for (const animation of element.getAnimations()) {
      if (animation.animationName !== 'ui2-rise-in') continue;
      const progress = animation.effect?.getComputedTiming?.().progress;
      return Number.isFinite(progress) ? 3 * (1 - Math.min(1, Math.max(0, progress))) : 0;
    }
    return 0;
  }

  function scrollToEntry(entry) {
    if (!entry || !entry.element.isConnected) return;
    const stream = scroller?.();
    if (!stream) return;
    reveal?.(entry.element);
    const work = entry.element.closest('.execution-activity-group, [data-conversation-work], .execution-progress');
    work?.querySelector(':scope > button[aria-expanded="false"]')?.click();
    const max = Math.max(0, stream.scrollHeight - stream.clientHeight);
    const rect = entry.element.getBoundingClientRect();
    const contentTop = Math.max(0, rect.top - riseInShift(entry.element)
      - stream.getBoundingClientRect().top + stream.scrollTop);
    /* 缓存也同步成静止口径：navEntries() 与「当前是第几条」随后读到的是
     * 跳转后的真实位置，不用等下一次 debounce。 */
    entry.topInContent = contentTop;
    const top = Math.min(max, Math.max(0, Math.round(contentTop - JUMP_PAD)));
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      cancelScrollNavigation(stream); stream.scrollTop = top; return;
    }
    beginScrollNavigation(stream, entry.element, top);
    /* jsdom（smoke）与很老的环境没有 scrollTo —— 退回直接写 scrollTop，
     * 只影响平滑动画，不影响落点。 */
    if (typeof stream.scrollTo === 'function') stream.scrollTo({ top, behavior: 'smooth' });
    else stream.scrollTop = top;
  }

  /**
   * 跳到本会话的**第 N 次提问**（会话搜索结果的落点）。
   *
   * 复用现有的锚点表，**不另搞一套滚动定位**：`entries` 就是 DOM 里 `.msg.user`
   * 的顺序，与后端扫会话文件时算出的 `userIndex` 是同一个序
   * （见 server/session-search.js）。所以「第 N 次提问」两边指的是同一条消息。
   *
   * 越界就什么都不做、回 false，让调用方决定兜底 —— **定位失败不是错误**，
   * 不该抛，也不该弹提示（用户看到会话已经切过去了就够了）。
   *
   * @returns {boolean} 真的滚动了才回 true
   */
  function scrollToUserTurn(index) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0) return false;
    const at = entries.findIndex(entry => Number(getUserIndex(entry.element)) === i
      || nativeAliases.get(entry.element)?.has(i));
    const position = at >= 0 ? at : entries[i] && getUserIndex(entries[i].element) === undefined ? i : -1;
    const e = entries[position];
    if (!e || !e.element || !e.element.isConnected) return false;
    scrollToEntry(e);
    setCurrent(position);
    return true;
  }

  /* ---------- 一次性装配 ---------- */

  // The rail is a sibling, outside the transcript's reconciled children.
  // A scrollable rail keeps its own native wheel and keyboard navigation.
  // Otherwise pass the gesture to the same reading, jump and follow listeners
  // as a wheel over the transcript. Untrusted wheel events do not scroll by
  // default, so apply the displacement once, only to this transcript.
  function onRailWheel(event) {
    if (!listening || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
        || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)
        || wheelRail.scrollHeight > wheelRail.clientHeight + 1 || listening.scrollHeight <= listening.clientHeight) return;
    const unit = event.deltaMode === 2 ? listening.clientHeight
      : event.deltaMode === 1 ? parseFloat(getComputedStyle(listening).lineHeight) || 16 : 1;
    const deltaY = event.deltaY * unit;
    event.preventDefault();
    listening.dispatchEvent(new window.WheelEvent('wheel', { deltaY }));
    listening.scrollTop += deltaY;
  }

  function initConversationNav() {
    const stream = scroller?.();
    if (!stream || disposed || stream === listening) return;
    listening?.removeEventListener('scroll', onScroll);
    listening?.removeEventListener('load', scheduleLayout, true);
    wheelRail?.removeEventListener('wheel', onRailWheel);
    listening = stream;
    wheelRail = ensureNav();
    wheelRail?.addEventListener('wheel', onRailWheel, { passive: false });
    stream.addEventListener('load', scheduleLayout, true);
    document.addEventListener('pi-gui:language-change', rebuildConversationNav);
    stream.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', scheduleLayout, { passive: true });
    ensureResizeObserver();
    if (observeMutations && typeof window.MutationObserver === 'function') {
      mo?.disconnect();
      mo = new window.MutationObserver(() => { if (!disposed && entries.length) scheduleLayout(); });
      mo.observe(stream, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    }
  }

  function dispose() {
    disposed = true;
    clearConversationNav();
    clearTimeout(scrollIdleTimer);
    mo?.disconnect(); ro?.disconnect();
    listening?.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', scheduleLayout);
    listening?.removeEventListener('load', scheduleLayout, true);
    document.removeEventListener('pi-gui:language-change', rebuildConversationNav);
    wheelRail?.removeEventListener('wheel', onRailWheel);
    wheelRail = listening = null;
  }

  /* 滚动路径。
   *
   * 有 IntersectionObserver 时：滚动本身**什么都不做**，等 IO 报「有 anchor
   * 越过顶部那条带」再算（§26 要的就是这个）。只有容器尺寸变化后缓存的带位置
   * 会偏，所以顺手 debounce 一次重排。
   *
   * 没有 IO 时（jsdom / 老环境）：退回 rAF 节流的判定。依然只读 scrollTop 和
   * 缓存好的 topInContent，不碰 getBoundingClientRect。 */
  function onScroll() {
    if (ioSupported()) {
      if (scrollIdleTimer) clearTimeout(scrollIdleTimer);
      scrollIdleTimer = setTimeout(() => {
        scrollIdleTimer = null;
        ensureResizeObserver();
        updateCurrent();
      }, 120);
      return;
    }
    if (rafPending) return;
    rafPending = true;
    const run = () => {
      rafPending = false;
      if (!disposed) updateCurrent();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  /** 供测试用：当前是第几条。 */
  function currentNavIndex() {
    return currentIndex;
  }

  /** 供测试用：全部 anchor 的 id 与预览。 */
  function navEntries() {
    return entries.map((e) => ({ id: e.id, preview: e.preview, top: e.top, topInContent: e.topInContent }));
  }

  return { rebuildConversationNav, registerConversationAnchor, registerConversationAnchorAlias, clearConversationAnchorAliases,
    clearConversationNav, scheduleLayout, scrollToUserTurn, initConversationNav, currentNavIndex, navEntries, dispose };
}

const classic = createConversationNav({ scroller: () => el.stream, rail: () => document.getElementById('convoNav'),
  content: () => S.thread });
export const rebuildConversationNav = classic.rebuildConversationNav;
export const registerConversationAnchor = classic.registerConversationAnchor;
export const registerConversationAnchorAlias = classic.registerConversationAnchorAlias;
export const clearConversationAnchorAliases = classic.clearConversationAnchorAliases;
export const clearConversationNav = classic.clearConversationNav;
export const scheduleLayout = classic.scheduleLayout;
export const scrollToUserTurn = classic.scrollToUserTurn;
export const initConversationNav = classic.initConversationNav;
export const currentNavIndex = classic.currentNavIndex;
export const navEntries = classic.navEntries;
