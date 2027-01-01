/* 输入区的「状态」部分：自动增高 + 发送键可用性。
 *
 * 单独成模块是为了打断一个循环依赖：attachments.js 与 messages.js 都需要
 * 在内容变化后刷新发送键，而它们又在 composer 的下游。
 * 这里只依赖 state.js，是叶子节点，谁都可以引。
 * 真正的发送动作（submit / stop）在 rpc.js —— 那是「和 pi 打交道」的事。 */

import { primaryAgentRouting } from './primary-agent-routing.js';
import { el, S } from './state.js';
import { modelCapability } from './model-capabilities.js';
import { thinkingAvailability } from './thinking-availability.js';
import { applyChipState, projectModelTitle } from './ui3-model-picker.js';
import { attachmentSendBlocked } from './attachment-types.js';
import { onUiLanguageChange, uiText } from './ui-language.js';
import { createDeliveryPicker } from './composer-delivery.js';
import { createIcon } from './ui/icons.js';
import { agentGlyph } from './agent-model-menu.js';

let modelControlsHook = null;
let delivery;
export const classicDelivery = () => delivery?.mode ?? 'steer';

function stopControlTitle() {
  if (S.stopping) {
    return uiText('等待 Pi 确认停止；会清空全部排队消息', 'Waiting for Pi to confirm Stop; all queued messages will be cleared');
  }
  if (S.manualCompaction) return uiText('停止上下文压缩', 'Stop context compaction');
  if (S.streaming || S.fallbackActive) {
    return uiText('停止当前运行并清空全部排队消息（Esc）', 'Stop the current run and clear all queued messages (Esc)');
  }
  return uiText('停止', 'Stop');
}

/** 装配层注册：模型/档位的权威状态刷新后，若统一菜单开着就用新状态重绘。 */
export function setModelControlsHook(fn) {
  modelControlsHook = typeof fn === 'function' ? fn : null;
}

export function imageInputBlocked() {
  if (primaryAgentRouting()?.snapshot(undefined, true)?.selection?.permission === 'full') return false;
  return !S.modelSwitchPending && !S.switching && S.bridgeState === 'ready'
    && modelCapability(S.state?.model).capabilities.imageInput === false;
}

export function renderModelControls() {
  const canUse = S.hasProject && !S.switching && (S.bridgeState === 'ready' || S.bridgeState === 'maintenance');
  const availability = thinkingAvailability({ model: S.state?.model, levels: S.thinkingLevels,
    pending: S.modelSwitchPending, readStatus: S.thinkingReadStatus });
  const levels = availability.levels;
  const available = availability.state === 'ready';
  el.btnThink.disabled = !canUse || S.modelSwitchPending || !available;
  applyChipState(el.btnThink, availability.state);
  applyChipState(el.btnModel, availability.state);
  const level = S.state?.thinkingLevel;
  const knownLevel = available && levels.includes(level);
  const label = availability.state === 'pending'
    ? uiText('思考', 'Thinking')
    : !available
      ? uiText('思考不可用', 'Thinking unavailable')
      : knownLevel
        ? uiText('思考 ', 'Thinking ') + level
        : uiText('思考 —', 'Thinking —');
  el.thinkText.textContent = label;
  el.btnThink.title = availability.detail || uiText(`思考强度：${level || '—'}`, `Thinking level: ${level || '—'}`);
  el.btnThink.setAttribute('aria-label', el.btnThink.title);
  el.btnThink.setAttribute('aria-busy', String(availability.state === 'pending'));

  /* 统一入口：模型名 + 思考徽标 + chevron。徽标只在实际有档位且不是 off 时出现
   * （与上游一致）；完整状态仍写在按钮的 title / aria-label 里。 */
  if (el.thinkBadge) {
    const badge = knownLevel && level !== 'off' ? level : '';
    el.thinkBadge.textContent = badge;
    el.thinkBadge.hidden = !badge;
  }
  if (el.btnModel) {
    const thinking = availability.state === 'ready' ? (knownLevel ? level : '—') : availability.label;
    const chipLabel = projectModelTitle(S.state?.model, thinking);
    el.btnModel.title = chipLabel;
    el.btnModel.setAttribute('aria-label', chipLabel);
    el.btnModel.setAttribute('aria-busy', String(availability.state === 'pending'));
  }
  const imageBlocked = imageInputBlocked();
  el.btnAttach.title = el.btnAttach.disabled ? el.input.placeholder : imageBlocked
    ? uiText('添加文件：当前模型不支持图片，普通文件仍可用', 'Add files: this model does not support images, but ordinary files are available')
    : uiText('添加文件：图片 / PDF / Word / 文本', 'Add files: images / PDF / Word / text');
  el.btnAttach.setAttribute('aria-label', el.btnAttach.title);
  el.btnStop.title = stopControlTitle();
  el.btnStop.setAttribute('aria-label', el.btnStop.title);
  const stopLabel = el.btnStop.querySelector('span');
  if (stopLabel) stopLabel.textContent = uiText('停止', 'Stop');
  el.btnSend.title = uiText('发送', 'Send');
  el.btnSend.setAttribute('aria-label', uiText('发送消息', 'Send message'));
  // Keep the shared picker open to every ordinary file type. Image selection,
  // drop and paste are rejected together in handleFiles when explicitly false.
  el.fileInput.accept = '';
  updateSendState();
  modelControlsHook?.();
  const primary = primaryAgentRouting()?.snapshot(undefined, true);
  if (el.btnModel) {
    const icon = primary?.selection ? agentGlyph(primary.selection.agent) : 'pi';
    const previous = el.btnModel.querySelector('.model-chip-agent');
    if (previous && previous.dataset.primaryGlyph !== icon) {
      const glyph = createIcon(icon, { className: 'model-chip-agent' });
      glyph.dataset.primaryGlyph = icon;
      previous.replaceWith(glyph);
    }
    if (!primary?.selection && el.modelText && S.state) el.modelText.textContent = S.state.model?.name || S.state.model?.id ||
      uiText('模型不可用', 'Model unavailable');
  }
  if (primary?.selection && el.btnModel) {
    const { agent, model } = primary.selection;
    const label = model === 'native/default' ? uiText('原生默认', 'Native default') : model;
    const name = agent + ' · ' + label;
    const text = el.modelText;
    if (text) text.textContent = label;
    el.btnModel.title = name;
    el.btnModel.setAttribute('aria-label', name);
    if (el.thinkBadge) el.thinkBadge.hidden = true;
  }
}

export function bindComposerPointerFocus(input) {
  // Chromium matches :focus-visible on text editors even after a pointer click.
  input.addEventListener('pointerdown', () => { input.dataset.pointerFocus = ''; });
  input.addEventListener('blur', () => { delete input.dataset.pointerFocus; });
}

export function autoGrowTextarea(input) {
  input.style.height = '0px';
  input.style.height = Math.min(input.scrollHeight, 184, window.innerHeight * 0.24) + 'px';
}

export function autoGrow() { autoGrowTextarea(el.input); }

/* 浮动输入区占据的可视高度由浏览器实测。附件、换行和窗口尺寸变化
 * 都会改变它；对话底部用同一高度留白，末条消息才不会被覆盖。 */
export function initComposerLayout() {
  const composer = el.composerBox.closest('.composer');
  const stage = composer?.closest('.stage');
  if (!composer || !stage) return;
  bindComposerPointerFocus(el.input);
  composer.classList.add('ui3-composer');
  let previousWidth = -1;
  const reserve = () => {
    const height = Math.ceil(composer.getBoundingClientRect().height);
    if (stage.style.getPropertyValue('--composer-reserved-height') !== `${height}px`) {
      const stream = el.stream;
      const atBottom = stream?.clientHeight > 0 && stream.scrollHeight - stream.clientHeight - stream.scrollTop <= 2;
      stage.style.setProperty('--composer-reserved-height', `${height}px`);
      // Growing the absolute Composer increases the thread's existing padding.
      // Follow only readers already at the end; leave history readers in place.
      if (atBottom) stream.scrollTop = stream.scrollHeight;
    }
  };
  const sync = () => {
    // Match the existing reading axis, excluding its real scrollbar gutter.
    const gutter = el.stream ? el.stream.offsetWidth - el.stream.clientWidth : 0;
    composer.style.setProperty('--ui3-composer-scrollbar-width', `${gutter}px`);
    // A pane/sidebar resize can reflow text without a window resize event.
    const width = composer.getBoundingClientRect().width;
    if (Math.abs(width - previousWidth) > 0.5) {
      previousWidth = width;
      autoGrow();
    }
    reserve();
  };
  sync();
  let frame = 0;
  const scheduleSync = () => {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; sync(); });
  };
  // Measure/write on the next frame: changing textarea height inside the
  // observer's delivery would trigger an undelivered-notifications loop.
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      reserve();
      scheduleSync();
    });
    observer.observe(composer);
  }
  // A newly appearing history scrollbar does not resize the absolute Composer.
  el.stream?.addEventListener('scroll', scheduleSync, { passive: true });
  el.input.addEventListener('input', scheduleSync);
  window.addEventListener('resize', () => {
    autoGrow();
    sync();
  });
}

// A locally valid Send gesture, not a receipt. Keep the glyph legible over the
// composer after it leaves the button; never wait for the flight or lock input.
export function playSendFlight(button = el.btnSend) {
  if (!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) return;
  const plane = button?.querySelector('[data-icon="paperPlane"]');
  if (!plane?.animate) return;
  plane.getAnimations().find(animation => animation.id === 'composer-send-flight')?.cancel();
  plane.animate([
    { transform: 'none', opacity: 1 },
    { offset: .13, transform: 'translate(-4px, 4px) scale(.88)', opacity: 1, easing: 'ease-in' },
    { offset: .36, transform: 'translate(10px, -22px) scale(1.2)', color: 'var(--ds-text-primary)', opacity: 1 },
    { offset: .73, transform: 'translate(21px, -38px) rotate(-12deg) scale(1.16)', color: 'var(--ds-text-primary)', opacity: 1 },
    { offset: .84, transform: 'translate(25px, -46px)', color: 'var(--ds-text-primary)', opacity: 0 },
    { offset: .85, transform: 'translate(-5px, 5px) scale(.85)', opacity: 0, easing: 'ease-out' },
    { transform: 'none', opacity: 1 },
  ], { id: 'composer-send-flight', duration: 740 });
}

export function updateSendState() {
  const primary = primaryAgentRouting()?.snapshot(undefined, true);
  if (primary?.selection || primary?.busy || primary?.running || primary?.cleanupPending) {
    const fullAccess = primary.selection?.permission === 'full';
    const attachmentsBlocked = fullAccess && S.attachments.some(a => a.loading || attachmentSendBlocked(a) || !a.path);
    const blocked = S.transportOnline === false || S.transportRecovering || S.openingRuntimeChat ||
      !S.hasProject || S.switching || S.submitting || S.stopping || S.streaming ||
      primary.busy || primary.running || primary.cleanupPending;
    el.btnSend.disabled = Boolean(blocked || attachmentsBlocked || !el.input.value.trim() && !(fullAccess && S.attachments.length));
    el.btnStop.hidden = !primary.running && !S.streaming && !S.manualCompaction && !S.fallbackActive;
    el.btnStop.disabled = Boolean(primary.stopping || S.transportOnline === false || S.transportRecovering);
    el.composerBox.dataset.sendDisabled = String(el.btnSend.disabled);
    return;
  }
  el.btnStop.hidden = !S.streaming && !S.manualCompaction && !S.fallbackActive;
  el.btnStop.title = stopControlTitle();
  el.btnStop.setAttribute('aria-label', el.btnStop.title);
  const stopLabel = el.btnStop.querySelector('span');
  if (stopLabel) stopLabel.textContent = uiText('停止', 'Stop');
  el.btnSend.title = uiText('发送', 'Send');
  el.btnSend.setAttribute('aria-label', uiText('发送消息', 'Send message'));
  const transportBlocked = S.transportOnline === false || S.transportRecovering === true;
  el.btnStop.disabled = Boolean(S.stopping) || transportBlocked;
  // Presentation mirrors the authoritative button state, never a second gate.
  const reflect = () => {
    if (!delivery && S.streaming && el.btnStop.parentElement) {
      delivery = createDeliveryPicker();
      el.btnStop.before(delivery.button);
    }
    delivery?.refresh(S.streaming && !S.switching && !S.stopping && !transportBlocked
      ? JSON.stringify([S.workspaceGeneration, S.bridgeInstance, S.bridgeRun, S.state?.sessionId, S.legacyOwner?.sessionId, S.classicTurnId]) : null,
    S.submitting || S.fallbackActive || S.bridgeState !== 'ready');
    el.composerBox.dataset.sendDisabled = String(el.btnSend.disabled);
    el.composerBox.classList.toggle('ui3-composer-stopping', Boolean(S.stopping));
  };
  // 没有项目时 pi 没起来，发出去只会 503 —— 直接按住发送键
  /* `S.stopping`：停止期间**不许发**。这一条是 Stop 语义的一部分 ——
   * 界面上「正在停止」时还能点发送的话，新消息会变成旧 run 的 steer。 */
  if (transportBlocked || S.openingRuntimeChat || !S.hasProject || S.switching || S.bridgeState !== 'ready' || S.submitting || S.modelSwitchPending || S.fallbackActive || S.stopping
    || S.manualCompaction || S.attachments.some(a => a.loading || attachmentSendBlocked(a))
    || (imageInputBlocked() && S.attachments.some(a => a.kind === 'image'))) {
    el.btnSend.disabled = true;
    reflect();
    return;
  }
  const hasText = Boolean(el.input.value.trim());
  const hasAtt = S.attachments.length > 0;
  el.btnSend.disabled = !hasText && !hasAtt;
  reflect();
}

onUiLanguageChange(() => {
  renderModelControls();
  updateSendState();
});
