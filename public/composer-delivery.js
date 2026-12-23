import { uiText } from './ui-language.js';
import { closePop, currentAnchor, openPop, pop, popItem, popVisible } from './ui/popover.js';
import { createIcon } from './ui/icons.js';

// The choice belongs to the current turn. A held row takes a copy when
// enqueued, so a later change cannot alter its delivery contract.
export function createDeliveryPicker() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn ghost composer-delivery';
  button.hidden = true;
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  const label = document.createTextNode('');
  button.append(label, createIcon('chevronDown'));
  let turn = null, mode = 'steer';
  const name = type => type === 'follow_up' ? uiText('本轮结束后', 'After this turn') : uiText('尽快补充', 'Steer now');
  function close() {
    if (currentAnchor() === button) closePop({ immediate: true });
  }
  function refresh(next, disabled = false) {
    if (!next || next !== turn || disabled) close();
    if (!next || next !== turn) mode = 'steer';
    turn = next;
    button.hidden = !turn;
    button.disabled = disabled;
    const title = uiText('发送时机：', 'Delivery: ') + name(mode);
    if (label.data !== name(mode)) label.data = name(mode);
    button.title = title;
    button.setAttribute('aria-label', title);
  }
  button.onclick = () => {
    if (!turn || button.disabled) return;
    if (popVisible() && currentAnchor() === button) return close();
    const owner = turn;
    pop.replaceChildren(...['steer', 'follow_up'].map(type => popItem({
      label: name(type), on: mode === type,
      onClick() {
        if (turn !== owner || button.disabled || currentAnchor() !== button || !popVisible()) return;
        mode = type;
        closePop({ restoreFocus: true });
        refresh(turn);
      },
    })));
    openPop(button);
    pop.setAttribute('aria-label', uiText('发送时机', 'Delivery timing'));
  };
  return { button, refresh, close, get mode() { return mode; } };
}
