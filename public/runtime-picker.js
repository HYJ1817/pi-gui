/* Runtime adapter for the shared model-and-thinking view. Model state stays
 * in runtime-models; this adapter owns only its chip and menu lifetime. */
import { renderModelPicker, applyChipState, rememberRecentModel } from './ui3-model-picker.js';
import { pop, currentAnchor, closePop } from './ui/popover.js';
import { createIcon } from './ui/icons.js';
import { thinkingAvailability } from './thinking-availability.js';

export function createRuntimeModelPicker({ getState, scope, onSelect, onSelectThinking, onOpen = () => {}, onOpenSettings = null }) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'chip model-chip rtc-model-trigger';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', pop.id); button.setAttribute('aria-expanded', 'false');
  const dot = document.createElement('span'); dot.className = 'chip-dot';
  const label = document.createElement('span'); label.className = 'model-chip-text';
  const badge = document.createElement('span'); badge.className = 'model-chip-badge'; badge.hidden = true;
  button.append(dot, label, badge, createIcon('chevronDown', { className: 'model-chip-chevron' }));
  let disposed = false, openedScope = null, signature = '';
  const ownsMenu = () => !pop.hidden && currentAnchor() === button;
  const isCurrent = () => !disposed && button.isConnected && openedScope !== null
    && scope() === openedScope && getState().available;
  function close(options = {}) {
    if (ownsMenu()) closePop(options);
    openedScope = null; signature = '';
  }
  function render(preserve = false) {
    if (!isCurrent()) { close(); return; }
    const state = getState(), capturedScope = openedScope;
    const current = () => isCurrent() && openedScope === capturedScope && ownsMenu();
    signature = JSON.stringify(state);
    renderModelPicker({
      ...state, anchor: button, preserve,
      isCurrent: () => isCurrent() && openedScope === capturedScope,
      onSelect: (providerId, modelId) => {
        if (!current() || getState().pending) return;
        const preview = getState().preview === true;
        Promise.resolve(onSelect({ providerId, modelId })).then(ok => {
          if (ok === true && !preview) rememberRecentModel(providerId, modelId);
        }).catch(() => {});
      },
      onSelectThinking: level => {
        if (current() && !getState().pending) onSelectThinking(level);
      },
      onOpenSettings: () => {
        if (isCurrent() && openedScope === capturedScope) onOpenSettings?.();
      },
      onRefresh: () => { if (current()) render(true); },
      onRetryCatalog: () => { if (current()) onOpen(); },
    });
  }
  function open() {
    if (disposed || !getState().available) return;
    openedScope = scope(); render(); onOpen();
  }
  button.onclick = () => {
    if (button.disabled) return;
    if (ownsMenu()) { close(); return; }
    open();
  };
  const focusOutside = event => {
    if (ownsMenu() && !pop.contains(event.target) && !button.contains(event.target)) close();
  };
  document.addEventListener('focusin', focusOutside);
  return {
    button, close, open,
    sync() {
      const state = getState();
      const availability = thinkingAvailability({ model: state.current, levels: state.levels,
        pending: state.pending, readStatus: state.readStatus });
      label.textContent = state.current?.name || state.current?.id || state.current?.modelId || '模型';
      const known = availability.state === 'ready' && availability.levels.includes(state.currentLevel);
      badge.textContent = known && state.currentLevel !== 'off' ? state.currentLevel : '';
      badge.hidden = !badge.textContent;
      button.disabled = !state.available || state.pending;
      const thinking = known ? state.currentLevel : availability.label;
      const selection = label.textContent + (thinking ? ' · ' + thinking : '');
      button.title = state.preview ? `模型与思考偏好：${selection}，发送时由 Pi 确认` : `模型与思考等级：${selection}`;
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-busy', String(availability.state === 'pending' || Boolean(state.preparing)));
      applyChipState(button, availability.state);
      if (ownsMenu()) {
        if (!isCurrent()) close();
        else if (signature !== JSON.stringify(state)) render(true);
      }
    },
    dispose() { disposed = true; close(); document.removeEventListener('focusin', focusOutside); },
  };
}
