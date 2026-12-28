/**
 * 会话阅读位置书签与折叠位置补偿（P2-A / P2-B）。
 *
 * 契约与边界：
 * 1. 仅在渲染进程内存中保存书签（Map<sessionId, bookmark>），应用重启或刷新后清空；
 *    不写 localStorage，不写会话文件，不侵入 pi 数据。
 * 2. 键名严格使用 pi 的 sessionId（UUID），不拿标题或文件路径猜测。
 * 3. 严格限制最大书签容量（LRU 淘汰），防止长时间使用造成内存泄漏。
 * 4. 恢复位置时只修改对应滚动容器自身的 scrollTop，绝不调用 scrollIntoView。
 * 5. 锚点不存在时安全降级到 savedScrollTop，绝不白屏、异常滚动或死循环。
 * 6. 折叠位置补偿支持视口内标题原位保持与视口上方高度补偿，用户主动滚动时立即取消。
 */

const MAX_BOOKMARKS = 100;
const bookmarks = new Map();
const scrollNavigations = new WeakMap();
const readingHistory = new WeakSet();

export function releasedFollow(scroller) { return readingHistory.has(scroller); }
export function setFollowReleased(scroller, released) {
  if (!scroller) return;
  if (released) readingHistory.add(scroller);
  else readingHistory.delete(scroller);
}

export const FOLLOW_RESUME_PX = 8;

function scrollStaysInside(scroller, event, deltaY) {
  const view = scroller.ownerDocument.defaultView;
  for (let node = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
    node && node !== scroller; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight + 1) continue;
    const style = view.getComputedStyle(node);
    if (!['auto', 'scroll', 'overlay'].includes(style.overflowY)) continue;
    const remaining = deltaY < 0 ? node.scrollTop : node.scrollHeight - node.clientHeight - node.scrollTop;
    if (remaining > 1 || ['contain', 'none'].includes(style.overscrollBehaviorY)) return true;
  }
  return false;
}

function scrollbarPress(scroller, event) {
  if (event.target !== scroller || event.pointerType === 'touch') return false;
  const x = event.clientX - scroller.getBoundingClientRect().left;
  return x >= scroller.clientLeft + scroller.clientWidth || x < scroller.clientLeft;
}

// Direction is relative to the content. A finger moving down reads earlier rows.
function scrollDirection(scroller, event, deltaY = event.deltaY) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return 0;
  if (event.type === 'keydown') {
    if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return 0;
    if (event.key === ' ' && event.target?.closest?.('button, summary')) return 0;
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) deltaY = -1;
    else if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) deltaY = 1;
  }
  return !deltaY || scrollStaysInside(scroller, event, deltaY) ? 0 : Math.sign(deltaY);
}

export function scrollIntent(scroller, event) {
  return event.type === 'pointerdown' ? scrollbarPress(scroller, event) : !!scrollDirection(scroller, event);
}

// A gesture may cancel a queued jump without releasing bottom follow. Only a
// move towards older messages releases it. A scrollbar press alone has no direction.
export function bindReadingIntent(scroller, cancelQueued = () => {}) {
  let touchY = null, dragTop = null, readingFrom = null, autoscroll = null;
  const listen = (name, fn) => scroller.addEventListener(name, fn, { passive: true });
  // Chromium can begin middle-button scrolling after pointerup and after a
  // previous paint's scrollend. Only movement of this transcript releases follow.
  const endAutoscroll = () => {
    autoscroll?.controller.abort();
    autoscroll = null;
  };
  const move = (event, deltaY) => {
    const direction = scrollDirection(scroller, event, deltaY);
    if (!direction) return;
    cancelQueued();
    readingFrom = direction < 0 && scroller.scrollTop > 0 ? scroller.scrollTop : null;
    if (readingFrom !== null) setFollowReleased(scroller, true);
    else if (direction > 0 && atBottom()) setFollowReleased(scroller, false);
  };
  for (const name of ['keydown', 'wheel']) listen(name, event => move(event));
  listen('touchstart', event => { touchY = event.touches?.length === 1 ? event.touches[0].clientY : null; });
  listen('touchmove', event => {
    const next = event.touches?.length === 1 ? event.touches[0].clientY : null;
    if (touchY !== null && next !== null) move(event, touchY - next);
    touchY = next;
  });
  listen('pointerdown', event => {
    if (event.button === 1 && event.pointerType === 'mouse') {
      if (event.defaultPrevented || event.target.closest?.('a[href]')) return;
      const view = scroller.ownerDocument.defaultView;
      const controller = new view.AbortController();
      autoscroll = { controller, top: scroller.scrollTop };
      for (const name of ['pointerdown', 'pointercancel', 'wheel', 'keydown', 'blur']) {
        view.addEventListener(name, endAutoscroll, { capture: name !== 'blur', passive: true, signal: controller.signal });
      }
      return;
    }
    dragTop = scrollbarPress(scroller, event) ? scroller.scrollTop : null;
    if (dragTop !== null) cancelQueued();
  });
  const reset = () => { endAutoscroll(); dragTop = touchY = readingFrom = null; };
  const atBottom = () => scroller.clientHeight > 0
    && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= FOLLOW_RESUME_PX;
  for (const name of ['pointerup', 'pointercancel']) listen(name, () => { dragTop = null; });
  listen('pi-gui:thread-reset', reset);
  listen('scrollend', () => {
    // A native scrollbar drag may finish outside the element without a local pointerup.
    dragTop = null;
    if (readingFrom !== null && scroller.scrollTop < readingFrom && atBottom()) {
      readingFrom = null;
      setFollowReleased(scroller, false);
    }
  });
  listen('scroll', () => {
    if (!scroller.clientHeight) return;
    if (!releasedFollow(scroller)) readingFrom = null;
    if (autoscroll) {
      const up = scroller.scrollTop < autoscroll.top;
      autoscroll.top = scroller.scrollTop;
      if (up && !atBottom()) {
        endAutoscroll();
        cancelQueued();
        setFollowReleased(scroller, true);
      }
    }
    // A queued scroll from the last streamed paint can arrive between wheel
    // and movement. Wait for displacement before accepting a near-bottom event.
    if (atBottom()) {
      if (readingFrom === null) setFollowReleased(scroller, false);
    } else {
      if (readingFrom !== null || dragTop !== null && scroller.scrollTop < dragTop) setFollowReleased(scroller, true);
      readingFrom = null;
    }
  });
  return reset;
}

/** A requested smooth jump owns its scroller before the first animation frame.
 * Geometry can still look pinned at that instant; background redraws must not
 * restore the old bottom and cancel the user's navigation. */
export function beginScrollNavigation(scroller, target, top) {
  cancelScrollNavigation(scroller);
  if (!scroller || !target?.isConnected || !scroller.contains(target)
      || !Number.isFinite(top) || Math.abs(scroller.scrollTop - top) <= 2) return;
  const start = scroller.scrollTop;
  const events = ['scroll', 'scrollend', 'wheel', 'touchstart', 'touchmove', 'keydown'];
  const finish = () => {
    if (scrollNavigations.get(scroller) !== navigation) return;
    scrollNavigations.delete(scroller);
    for (const name of events) scroller.removeEventListener(name, onEvent);
  };
  const valid = () => target.isConnected && scroller.contains(target)
    && Math.abs(scroller.scrollTop - top) > 2;
  const onEvent = event => {
    if (event.type === 'keydown') {
      if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')
          || !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
    }
    if (!valid() || !['scroll', 'scrollend'].includes(event.type)
        || event.type === 'scrollend' && Math.abs(scroller.scrollTop - start) > 1) finish();
  };
  const navigation = { finish, valid };
  scrollNavigations.set(scroller, navigation);
  for (const name of events) scroller.addEventListener(name, onEvent, { passive: true });
}

export function cancelScrollNavigation(scroller) {
  scrollNavigations.get(scroller)?.finish();
}

// 回底的目标随流式内容变化，不能用一次性导航的固定终点判定完成。
// 与提问导航互斥，旧按钮只能释放自己持有的导航。
export function beginBottomNavigation(scroller, cancel) {
  cancelScrollNavigation(scroller);
  const navigation = { valid: () => true, finish() { release(); cancel(); } };
  scrollNavigations.set(scroller, navigation);
  function release() {
    if (scrollNavigations.get(scroller) === navigation) scrollNavigations.delete(scroller);
  }
  return release;
}

export function isScrollNavigationPending(scroller) {
  const navigation = scrollNavigations.get(scroller);
  if (!navigation) return false;
  if (navigation.valid()) return true;
  navigation.finish();
  return false;
}

const ANCHORS = '[data-anchor-id], [data-block-id], [data-history-message-id], [data-artifact-id]';
const readingId = node => node.dataset.anchorId || node.dataset.blockId || node.dataset.historyMessageId
  || (node.dataset.artifactId ? 'artifact-' + node.dataset.artifactId : '') || node.dataset.navId || node.id;

function* readingAnchors(content) {
  for (const child of content?.children || []) {
    if (child.hasAttribute('data-execution-turn') || child.hasAttribute('data-conversation-work')) {
      const descendants = [...child.querySelectorAll(ANCHORS)];
      if (!descendants.some(node => !node.closest('[hidden]'))) yield child;
      for (const node of descendants) {
        // An open work log is a container, not the row being read. A closed
        // log's stable header is a valid fallback when its native rows are hidden.
        if (node.matches('.execution-activity-group, [data-conversation-work], .tl-group')
            && node.querySelector('.execution-body:not([hidden]), .conversation-work-list:not([hidden]), .tl-list:not([hidden])')
            && node.querySelector(ANCHORS)) continue;
        yield node;
      }
    } else if ((child.matches('.thread, [data-reading-content]') || !readingId(child))
        && child.querySelector(ANCHORS)) {
      // A viewer may pass the scroller itself rather than .thread. Transparent
      // layout/dialog wrappers are not a reading row; keep the stable artifact
      // or message below them as anchor, without ever entering iframe content.
      yield* readingAnchors(child);
    } else yield child;
  }
}

function readingTop(node, rect) {
  // Classic 入场动效带有 3px 的位移。书签记录静止布局，动效仍按原样播放。
  if (!node.getAnimations?.().some(animation => animation.animationName === 'ui2-rise-in')) return rect.top;
  const view = node.ownerDocument.defaultView;
  const transform = view.getComputedStyle(node).transform;
  return transform === 'none' ? rect.top : rect.top - new view.DOMMatrixReadOnly(transform).m42;
}

function visibleReadingAnchor(scroller, content) {
  if (!content?.children?.length) return null;
  const top = scroller.getBoundingClientRect?.().top ?? 0;
  // 分页栏吸顶后会遮住若干行。用下沿判定可见性，偏移仍相对输出区。
  const nav = scroller.firstElementChild;
  const start = nav?.classList.contains('rtc-history-pages')
    ? Math.max(top, nav.getBoundingClientRect().bottom) + 1 : top + 2;
  let parts;
  for (const node of readingAnchors(content)) {
    // 同一条原生消息可以投影为多个块。隐藏工作记录不改变块的次序。
    const messageId = node.dataset.historyMessageId;
    const part = parts?.get(messageId) || 0;
    if (messageId) (parts ??= new Map()).set(messageId, part + 1);
    if (node.closest('[hidden]') || node.matches('.working, .thinking-float')) continue;
    const rect = node.getBoundingClientRect();
    if ((!rect.height && !rect.width) || rect.bottom <= start || !readingId(node)) continue;
    const offset = readingTop(node, rect) - top;
    if (top + offset + rect.height > start) return { node, offset, top, start, messageId, part };
  }
  return null;
}

// 对跨越整个视口的单个长段落，只取首个可见行内的字符。不逐帧扫描
// 前面所有段落和文本节点。光标命中其他内容时仍使用原来的块级锚点。
function visibleTextAnchor(body, rect, start) {
  const doc = body.ownerDocument;
  const x = rect.left + Math.min(rect.width / 2, 22), y = start + 4;
  const caret = doc.caretPositionFromPoint?.(x, y);
  const point = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? point?.startContainer;
  const index = caret?.offset ?? point?.startOffset;
  if (node?.nodeType !== 3 || !node.length || !body.contains(node)) return null;
  const range = doc.createRange();
  const at = Math.min(index, node.length - 1);
  range.setStart(node, at);
  range.setEnd(node, at + 1);
  const line = range.getBoundingClientRect();
  return line.height && line.bottom > start ? { range, rect: line } : null;
}

/**
 * 采集指定容器的阅读位置。
 * @param {HTMLElement} scroller 滚动容器（如 #stream 或 .rtc-output）
 * @param {HTMLElement} [content] 容器内的内容区（如 .thread）
 * @param {object} [options]
 * @param {boolean} [options.isPinned] 显式指定是否贴底；未指定时按距底阈值判断
 * @param {number} [options.pinnedThreshold=160] 贴底判定阈值（像素）
 * @returns {object|null}
 */
export function captureReadingPosition(scroller, content, options = {}) {
  if (!scroller || typeof scroller.scrollTop !== 'number') return null;

  const scrollHeight = scroller.scrollHeight || 0;
  const clientHeight = scroller.clientHeight || 0;
  const scrollTop = scroller.scrollTop || 0;
  const threshold = options.pinnedThreshold ?? 160;
  const isPinned = typeof options.isPinned === 'boolean'
    ? options.isPinned
    : !releasedFollow(scroller) && scrollHeight - scrollTop - clientHeight < threshold;

  if (isPinned) {
    return {
      isPinned: true,
      scrollTop,
      scrollHeight,
      clientHeight,
      anchorId: null,
      offset: 0,
      timestamp: Date.now(),
    };
  }

  const anchor = visibleReadingAnchor(scroller, content);

  return {
    isPinned: false,
    scrollTop,
    scrollHeight,
    clientHeight,
    anchorId: anchor ? readingId(anchor.node) : null,
    ...(anchor?.messageId ? { messageId: anchor.messageId, messagePart: anchor.part } : {}),
    offset: anchor?.offset ?? 0,
    timestamp: Date.now(),
  };
}

/**
 * 恢复阅读位置。
 * @param {HTMLElement} scroller 滚动容器
 * @param {HTMLElement} [content] 内容区
 * @param {object} bookmark 阅读书签
 * @returns {boolean} 是否成功恢复
 */
export function restoreReadingPosition(scroller, content, bookmark) {
  if (!scroller || !bookmark) return false;

  const scrollHeight = scroller.scrollHeight || 0;
  const clientHeight = scroller.clientHeight || 0;
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  // Chromium 中即使写回同一位置也会打断正在进行的键盘或平滑滚动。
  const restore = top => {
    const target = Math.max(0, Math.min(maxScroll, top));
    if (scroller.scrollTop !== target) scroller.scrollTop = target;
    return true;
  };

  // 1. 贴底状态直接回到底部
  if (bookmark.isPinned) return restore(maxScroll);

  // 2. 尝试通过锚点恢复
  let anchor = null;
  if (bookmark.anchorId && content) {
    let part = 0;
    for (const child of readingAnchors(content)) {
      if (bookmark.messageId) {
        // h1 等投影序号会被其他原生消息复用，不能作为跨投影身份。
        if (child.dataset.historyMessageId !== bookmark.messageId || part++ !== bookmark.messagePart) continue;
      } else if (readingId(child) !== bookmark.anchorId) continue;
      if (!child.closest('[hidden]')) {
        anchor = child;
        break;
      }
    }
  }

  if (anchor && anchor.getBoundingClientRect && scroller.getBoundingClientRect) {
    const scrollerRect = scroller.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const currentOffset = readingTop(anchor, anchorRect) - scrollerRect.top;
    const delta = currentOffset - (bookmark.offset || 0);
    return restore((scroller.scrollTop || 0) + delta);
  }

  // 3. 锚点不存在时的安全降级：回退至保存的 scrollTop（按当前滚动上下界截断）
  if (typeof bookmark.scrollTop === 'number' && Number.isFinite(bookmark.scrollTop)) {
    return restore(bookmark.scrollTop);
  }

  return false;
}

// 同一条超长消息换行后，仅还原消息顶边仍会读到另一段。只在当前 DOM
// 中暂存跨过视口上沿的正文块，不把节点、正文或段落序号写入会话书签。
function layoutAnchor(scroller) {
  const row = visibleReadingAnchor(scroller, scroller);
  if (!row || row.top + row.offset >= row.start) return row;
  // A chart can split one response into several Markdown containers.
  const bodies = row.node.querySelectorAll('.rtc-markdown, .rtc-history-user-text');
  const body = bodies.length === 1 ? bodies[0] : [...bodies].find(node =>
    node.getBoundingClientRect().bottom > row.start);
  if (!body) return row;
  const blocks = body.children;
  let low = 0, high = blocks.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (blocks[mid].getBoundingClientRect().bottom > row.start) high = mid;
    else low = mid + 1;
  }
  const node = blocks[low] || body, rect = node.getBoundingClientRect();
  if (rect.top < row.start && rect.height > scroller.clientHeight) {
    const text = visibleTextAnchor(node, rect, row.start);
    if (text) return { node, offset: text.rect.top - row.top, range: text.range };
  }
  return rect.height ? { node, offset: rect.top - row.top } : row;
}

/** 只跟踪当前挂载页。同步绘制及切页由调用方在完成定位后 remember，
 * 这里负责之后才发生的换行、图片和工具尺寸变化，不另存跨会话书签。 */
export function observeReadingLayout(scroller, { active, follows }) {
  const view = scroller.ownerDocument.defaultView;
  if (!view.ResizeObserver) return { remember() {}, reset() {}, dispose() {} };
  let saved = null, observing = false, disposed = false, settling = false;
  const resize = new view.ResizeObserver(preserve);
  function preserve() {
    settling = false;
    if (!saved || !active() || !scroller.clientHeight || isScrollNavigationPending(scroller)) return;
    const { pinned, anchor, released } = saved;
    if (pinned) {
      if (releasedFollow(scroller)) return;
      restoreReadingPosition(scroller, scroller, { isPinned: true });
    } else if (anchor && scroller.contains(anchor.node) && !anchor.node.closest('[hidden]')) {
      const rect = anchor.range?.getBoundingClientRect?.() || anchor.node.getBoundingClientRect();
      const delta = readingTop(anchor.node, rect) - scroller.getBoundingClientRect().top - anchor.offset;
      if (delta && rect.height) scroller.scrollTop += delta;
      if (released && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > FOLLOW_RESUME_PX) {
        setFollowReleased(scroller, true);
      }
    }
    remember();
  }
  // 只观察直接布局项，不为长消息的每个字或每一行注册观察器。
  const children = new view.MutationObserver(records => {
    for (const record of records) {
      for (const node of record.removedNodes) if (node.nodeType === 1) resize.unobserve(node);
      for (const node of record.addedNodes) if (node.nodeType === 1) resize.observe(node);
    }
  });
  function remember() {
    if (disposed || !active() || !scroller.clientHeight) return;
    if (!observing) {
      observing = true;
      resize.observe(scroller);
      for (const node of scroller.children) resize.observe(node);
      children.observe(scroller, { childList: true });
    }
    if (isScrollNavigationPending(scroller)) { saved = null; return; }
    const pinned = follows();
    saved = { pinned, released: releasedFollow(scroller), width: scroller.clientWidth,
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      anchor: pinned ? null : layoutAnchor(scroller) };
  }
  function onScroll() {
    if (!observing) return;
    // 旧会话原生滚动的最后一个合成帧可能迟于新页恢复。只在新页首次
    // 布局前核对一次，以免把旧位移记入新书签。新的操作始终优先。
    if (settling) {
      if (saved && scroller.scrollTop !== saved.scrollTop) scroller.scrollTop = saved.scrollTop;
      return;
    }
    // Chromium may scroll before ResizeObserver reports the reflow. Preserve
    // the previous line in that case. Otherwise follow every scroll frame,
    // including keyboard, assistive technology and programmatic navigation.
    if (saved && !isScrollNavigationPending(scroller) && !follows()
      && (saved.scrollHeight !== scroller.scrollHeight || saved.width !== scroller.clientWidth)) {
      preserve();
      return;
    }
    remember();
  }
  function reset() {
    if (observing) settling = true;
    saved = null;
    observing = false;
    children.disconnect();
    resize.disconnect();
  }
  const takeOver = () => { settling = false; };
  const gestures = ['wheel', 'pointerdown', 'touchstart', 'keydown'];
  for (const name of gestures) scroller.addEventListener(name, takeOver, { passive: true });
  scroller.addEventListener('scroll', onScroll, { passive: true });
  scroller.addEventListener('scrollend', onScroll, { passive: true });
  return { remember, reset, dispose() {
    disposed = true;
    reset();
    for (const name of gestures) scroller.removeEventListener(name, takeOver);
    scroller.removeEventListener('scroll', onScroll);
    scroller.removeEventListener('scrollend', onScroll);
  } };
}

/**
 * 保存会话书签（内存 LRU）。
 * @param {string} sessionId pi 会话 id
 * @param {HTMLElement} scroller
 * @param {HTMLElement} content
 * @param {object} [options]
 * @returns {boolean} 是否保存成功
 */
export function saveSessionBookmark(sessionId, scroller, content, options = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || !scroller) return false;
  const cleanId = sessionId.trim();
  const bookmark = captureReadingPosition(scroller, content, options);
  if (!bookmark) return false;

  // LRU 更新
  if (bookmarks.has(cleanId)) bookmarks.delete(cleanId);
  bookmarks.set(cleanId, bookmark);

  while (bookmarks.size > MAX_BOOKMARKS) {
    const oldest = bookmarks.keys().next().value;
    bookmarks.delete(oldest);
  }
  return true;
}

/**
 * 恢复会话书签。
 * @param {string} sessionId
 * @param {HTMLElement} scroller
 * @param {HTMLElement} content
 * @returns {boolean} 是否成功恢复
 */
export function restoreSessionBookmark(sessionId, scroller, content) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || !scroller) return false;
  const cleanId = sessionId.trim();
  const bookmark = bookmarks.get(cleanId);
  if (!bookmark) return false;

  // LRU 触碰
  bookmarks.delete(cleanId);
  bookmarks.set(cleanId, bookmark);

  return restoreReadingPosition(scroller, content, bookmark);
}

/** 检查是否存在指定会话的书签。 */
export function hasSessionBookmark(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
  return bookmarks.has(sessionId.trim());
}

/** 清理指定会话的书签（如会话删除时）。 */
export function clearSessionBookmark(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
  return bookmarks.delete(sessionId.trim());
}

/** 清空全部书签。 */
export function clearAllBookmarks() {
  bookmarks.clear();
}

/** 获取当前内存书签条数。 */
export function bookmarkCount() {
  return bookmarks.size;
}

/* ---------- 共享折叠滚动补偿工具（P2-B） ---------- */

/**
 * 查找元素所属的会话主滚动容器（#stream 或 .rtc-output）。
 * @param {HTMLElement} el
 * @returns {HTMLElement|null}
 */
export function findScrollContainer(element) {
  if (!element || typeof element.closest !== 'function') return null;
  return element.closest('#stream, .stream, .rtc-output, [data-scroll-container]');
}

/**
 * 在折叠/展开动作前后执行滚动补偿，保持阅读位置或被点击标题在视口内的位置稳定。
 *
 * 保证：
 * 1. 贴底状态保持原有跟随行为。
 * 2. 标题在视口中点击时，折叠后标题在视口内的相对 top 保持不变。
 * 3. 折叠发生在视口上方时，下方正在阅读的内容不发生跳动。
 * 4. 操作期间用户主动滚动时立即取消补偿。
 * 5. 仅调整当前所属滚动容器自身的 scrollTop，不滚动祖先容器或 Composer。
 *
 * @param {HTMLElement} anchorEl 发生折叠的标题或行元素
 * @param {Function} actionFn 执行展开/收起的具体 DOM 修改函数
 * @returns {*} actionFn 的返回值
 */
export function preserveScrollAround(anchorEl, actionFn) {
  if (typeof actionFn !== 'function') return undefined;
  if (!anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') return actionFn();

  const scroller = findScrollContainer(anchorEl);
  if (!scroller || typeof scroller.scrollTop !== 'number') return actionFn();

  const clientHeight = scroller.clientHeight || 0;
  const scrollHeight = scroller.scrollHeight || 0;
  const initialScrollTop = scroller.scrollTop;
  const wasPinned = !releasedFollow(scroller) && scrollHeight - initialScrollTop - clientHeight <= 24;

  const scrollerRect = scroller.getBoundingClientRect();
  const anchorRect = anchorEl.getBoundingClientRect();
  const container = anchorEl.closest?.('.tl-group, .plan-card, .think, details, .tool-entry, .tl-item, [data-collapsible]') || anchorEl;
  const initialContainerRect = container.getBoundingClientRect ? container.getBoundingClientRect() : anchorRect;
  const isAboveViewport = initialContainerRect.bottom <= scrollerRect.top + 1;
  const initialOffset = anchorRect.top - scrollerRect.top;

  let userInteracted = false;
  const onUserInteraction = () => { userInteracted = true; };
  scroller.addEventListener('wheel', onUserInteraction, { passive: true, once: true });
  scroller.addEventListener('touchmove', onUserInteraction, { passive: true, once: true });

  const result = actionFn();

  const applyCompensation = () => {
    scroller.removeEventListener('wheel', onUserInteraction);
    scroller.removeEventListener('touchmove', onUserInteraction);
    if (userInteracted) return;

    const currentScrollHeight = scroller.scrollHeight || 0;
    const currentClientHeight = scroller.clientHeight || 0;
    const maxScroll = Math.max(0, currentScrollHeight - currentClientHeight);

    // 贴底保持
    if (wasPinned) {
      scroller.scrollTop = maxScroll;
      return;
    }

    const newAnchorRect = anchorEl.getBoundingClientRect();

    // 视口上方折叠：按容器高度变化补偿 scrollTop，防止下方正在读的内容跳动
    if (isAboveViewport) {
      const newContainerRect = container.getBoundingClientRect ? container.getBoundingClientRect() : newAnchorRect;
      const heightDelta = newContainerRect.height - initialContainerRect.height;
      if (Math.abs(heightDelta) > 0.5) {
        scroller.scrollTop = Math.max(0, Math.min(maxScroll, initialScrollTop + heightDelta));
      }
      return;
    }

    // 视口内被点击标题：按偏移差补偿，保持标题在视口内的原位
    const newOffset = newAnchorRect.top - scrollerRect.top;
    const delta = newOffset - initialOffset;
    if (Math.abs(delta) > 0.5 && scroller.scrollTop === initialScrollTop) {
      scroller.scrollTop = Math.max(0, Math.min(maxScroll, initialScrollTop + delta));
    }
  };

  applyCompensation();

  return result;
}
