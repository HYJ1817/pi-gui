/* The label always contains just the current percentage. Only the temporary,
 * aria-hidden layer paints old digits. Never put session keys on the DOM. */
const readings = new WeakMap();

function rollDigits(element, from, to, text) {
  const doc = element.ownerDocument;
  const label = doc.createElement('span');
  label.textContent = text;
  const roll = doc.createElement('span');
  roll.className = 'number-motion-roll';
  roll.setAttribute('aria-hidden', 'true');
  if (to < from) roll.classList.add('number-motion-down');

  const before = String(from), after = String(to);
  for (let place = Math.max(before.length, after.length); place > 0; place--) {
    const digit = doc.createElement('span');
    digit.dataset.next = after.at(-place) ?? '';
    const old = before.at(-place) ?? '';
    if (old !== digit.dataset.next) digit.dataset.old = old;
    roll.appendChild(digit);
  }

  // A cancelled or replaced layer must never write over a newer result.
  const finish = () => {
    if (roll.parentNode === element) element.replaceChildren(label.firstChild);
  };
  roll.addEventListener('animationend', finish, { once: true });
  roll.addEventListener('animationcancel', finish, { once: true });
  element.replaceChildren(roll, label);
}

export function resetNumberMotion(element) {
  if (!element) return;
  readings.delete(element);
  if (element.firstElementChild) element.textContent = element.textContent;
}

/** A missing source or changed window starts a new series. The caller owns
 * rounding and whether over-capacity readings should be clamped. */
export function renderPercent(element, value, source, limit) {
  if (!element) return;
  const previous = readings.get(element);
  const text = value == null ? '—' : value + '%';
  const doc = element.ownerDocument;
  const eligible = source != null && Number.isSafeInteger(value) && value >= 0
    && element.isConnected && !doc.hidden && !element.closest('[hidden]')
    && !doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    && (!element.checkVisibility || element.checkVisibility({ visibilityProperty: true }));

  if (!eligible) {
    resetNumberMotion(element);
  } else if (previous && source === previous.source && limit === previous.limit) {
    if (previous.value === value) return;
    // Coalesce a burst to its latest reading instead of replaying a half-seen digit.
    if (!element.firstElementChild) {
      rollDigits(element, previous.value, value, text);
      previous.value = value;
      return;
    }
  }
  if (eligible) readings.set(element, { value, source, limit });
  if (element.firstElementChild || element.textContent !== text) element.textContent = text;
}
