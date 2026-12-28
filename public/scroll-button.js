import { iconMarkup } from './ui/icons.js';
import { beginBottomNavigation, cancelScrollNavigation, releasedFollow, scrollIntent, setFollowReleased, FOLLOW_RESUME_PX } from './reading-position.js';
/* 「回到底部」悬浮按钮。
 *
 * 铁律：只滚**传进来的那个**滚动容器。Classic 是 #stream，Runtime 是
 * .rtc-output；这里没有 document.documentElement / window 的任何滚动调用，
 * 所以切会话、开分栏、多个工作区同时更新时都不会滚错地方。
 * 远底 160px 或用户主动向上阅读时出现，近底 8px 消失。
 *
 * 运行中显示复用 thinking-dots 的四点/三点动画；非运行态显示下箭头。
 * 悬停时动画切箭头是纯 CSS（不重建节点，所以按钮尺寸不会跳）。点击后
 * 原生滚动抵达旧底后再追上新增内容，不逐字重启。用户一滚轮 / 触摸 /
 * 按方向键就立刻退出 follow，900ms 校正只兜底尚未完成的导航。
 */

import { startThinkingDotsCycle, stopThinkingDotsCycle, thinkingDots } from './thinking-dots.js';

const AWAY_PX = 160;

const FOLLOW_MS = 900;

export function isAwayFromBottom(node, away = AWAY_PX) {
  if (!node) return false;
  return node.scrollHeight - node.scrollTop - node.clientHeight > away;
}

function reducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/* jsdom（以及极老的浏览器）没有 rAF；退化成 0ms 计时器，行为一致。 */
const raf = typeof requestAnimationFrame === 'function'
  ? requestAnimationFrame
  : cb => setTimeout(cb, 0);
const cancelRaf = typeof cancelAnimationFrame === 'function'
  ? cancelAnimationFrame
  : id => clearTimeout(id);

export function createScrollButton({ host, scroller, running = () => false, label = '回到最新消息' } = {}) {
  if (!host || !scroller) return { update() {}, setRunning() {}, dispose() {}, element: null };

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'scroll-bottom';
  button.dataset.running = 'false';
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  button.setAttribute('aria-hidden', 'true');
  button.tabIndex = -1;

  const dots = thinkingDots('scroll-bottom-dots', 'triangle');
  const arrow = document.createElement('span');
  arrow.className = 'scroll-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.innerHTML = iconMarkup('arrowDown');
  button.append(dots, arrow);
  host.appendChild(button);

  let alive = true;
  let isRunning = false;
  let releaseNavigation = null;
  let followTarget = 0;
  let followTimer = null;
  let pendingFrame = 0;
  let observer = null;

  function finishFollow() {
    if (!releaseNavigation) return;
    releaseNavigation();
    releaseNavigation = null;
    scroller.removeEventListener('wheel', onUserIntent);
    if (followTimer !== null) { clearTimeout(followTimer); followTimer = null; }
  }

  function cancelFollow() {
    if (!releaseNavigation) return;
    finishFollow();
    // 主动中断时必须写回当前位置，停止浏览器已经排入的平滑滚动。
    scroller.scrollTo?.({ top: scroller.scrollTop, behavior: 'instant' });
  }

  function sync() {
    if (!alive) return;
    const metricsAway = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    /* 两段阈值：已在显示时允许更贴近底部才消失，避免边界抖动。 */
    const show = releasedFollow(scroller) || button.classList.contains('is-visible') ? metricsAway > FOLLOW_RESUME_PX : metricsAway > AWAY_PX;
    button.classList.toggle('is-visible', show);
    button.setAttribute('aria-hidden', String(!show));
    button.tabIndex = show ? 0 : -1;
    const nextRunning = running() === true;
    if (nextRunning !== isRunning) setRunning(nextRunning);
  }

  function schedule() {
    if (pendingFrame || !alive) return;
    pendingFrame = raf(() => {
      pendingFrame = 0;
      sync();
    });
  }

  function setRunning(value, { restart = false } = {}) {
    const next = value === true;
    if (next === isRunning) {
      if (next && restart) startThinkingDotsCycle(dots, { immediate: true, restart: true });
      return;
    }
    isRunning = next;
    button.dataset.running = String(next);
    if (next) startThinkingDotsCycle(dots, { immediate: true, restart: true });
    else stopThinkingDotsCycle(dots);
  }

  function scrollToLatest() {
    const bottom = scroller.scrollHeight;
    followTarget = bottom - scroller.clientHeight;
    try { scroller.scrollTo({ top: bottom, behavior: 'smooth' }); }
    catch { scroller.scrollTop = bottom; }
  }

  function onClick() {
    setFollowReleased(scroller, false);
    // 按钮即将隐藏。将焦点留在当前正文，后续 PageUp 能直接接管。
    if (document.activeElement === button) {
      if (!scroller.hasAttribute('tabindex')) scroller.tabIndex = -1;
      scroller.focus({ preventScroll: true });
    }
    if (reducedMotion()) {
      cancelScrollNavigation(scroller);
      scroller.scrollTop = scroller.scrollHeight;
      schedule();
      return;
    }
    const owner = beginBottomNavigation(scroller, cancelFollow);
    releaseNavigation = owner;
    // 仅在原生平滑滚动期间同步接收滚轮。Chromium 的被动事件可能在
    // 合成器吞掉首个反向滚轮后才到达。
    scroller.addEventListener('wheel', onUserIntent, { passive: false });
    let previousTop = scroller.scrollTop;
    scrollToLatest();
    const correct = () => {
      if (releaseNavigation !== owner) return;
      // 跨越很长的消息或连续新增多行时，原生滚动可能超过 900ms。
      // 只在不再前进时兜底，不在固定时点跳过剩余行程。
      if (scroller.scrollTop > previousTop && isAwayFromBottom(scroller, 1)) {
        previousTop = scroller.scrollTop;
        followTimer = setTimeout(correct, FOLLOW_MS);
        return;
      }
      finishFollow();
      if (alive && !releasedFollow(scroller)) scroller.scrollTop = scroller.scrollHeight;
      schedule();
    };
    followTimer = setTimeout(correct, FOLLOW_MS);
  }

  function onScroll() {
    if (releaseNavigation) {
      const bottom = scroller.scrollHeight - scroller.clientHeight;
      if (releasedFollow(scroller)) cancelFollow();
      else if (bottom - scroller.scrollTop <= 1) finishFollow();
      else if (bottom > followTarget && followTarget - scroller.scrollTop <= FOLLOW_RESUME_PX) scrollToLatest();
    }
    schedule();
  }

  function onUserIntent(event) {
    if (event.type !== 'touchstart' && !scrollIntent(scroller, event)) return;
    if (event.type === 'keydown' && event.key === 'End' && isAwayFromBottom(scroller, FOLLOW_RESUME_PX)) {
      event.preventDefault();
      if (!releaseNavigation) onClick();
      return;
    }
    // 正在回底时，Chromium 偶尔只停止原生动画而吃掉第一步。只代为
    // 应用可取消的纵向反向像素位移，行/页、混合轴和嵌套滚动仍走原生。
    if (event.type === 'wheel' && event.cancelable && !event.deltaMode && !event.deltaX && event.deltaY < 0) {
      event.preventDefault();
      finishFollow();
      const top = scroller.scrollTop + event.deltaY;
      if (scroller.scrollTo) scroller.scrollTo({ top, behavior: 'instant' });
      else scroller.scrollTop = top;
    } else cancelFollow();
    schedule();
  }

  button.addEventListener('click', onClick);
  scroller.addEventListener('scroll', onScroll, { passive: true });
  scroller.addEventListener('pi-gui:thread-reset', cancelFollow);
  scroller.addEventListener('pointerdown', onUserIntent, { passive: true });
  scroller.addEventListener('touchstart', onUserIntent, { passive: true });
  scroller.addEventListener('keydown', onUserIntent);
  window.addEventListener('resize', schedule);
  if (typeof MutationObserver === 'function') {
    observer = new MutationObserver(schedule);
    observer.observe(scroller, { childList: true, subtree: true, characterData: true });
  }
  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(scroller);
    resizeObserver.observe(host);
  }

  setRunning(running() === true);
  schedule();

  return {
    element: button,
    update: schedule,
    cancelFollow,
    setRunning,
    dispose() {
      alive = false;
      cancelFollow();
      if (pendingFrame) cancelRaf(pendingFrame);
      pendingFrame = 0;
      observer?.disconnect();
      resizeObserver?.disconnect();
      button.removeEventListener('click', onClick);
      scroller.removeEventListener('scroll', onScroll);
      scroller.removeEventListener('pi-gui:thread-reset', cancelFollow);
      scroller.removeEventListener('pointerdown', onUserIntent);
      scroller.removeEventListener('touchstart', onUserIntent);
      scroller.removeEventListener('keydown', onUserIntent);
      window.removeEventListener('resize', schedule);
      stopThinkingDotsCycle(dots);
      button.remove();
    },
  };
}
