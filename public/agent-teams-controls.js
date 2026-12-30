import { createPicker } from './ui/picker.js';
import { createDisclosureMotion } from './ui/disclosure-motion.js';

export function teamElement(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const el = teamElement;
export const hint = text => el('div', text, 'at-hint');
export const warning = text => el('div', text, 'at-warning');
export const stack = () => el('div', '', 'at-stack');
export function actions(...children) {
  const row = el('div', '', 'at-actions');
  row.append(...children);
  return row;
}

export function button(key, label, click, variant = '', disabled = false) {
  const node = el('button', label, ('btn ' + variant).trim());
  node.type = 'button';
  node.dataset.team = key;
  node.disabled = disabled;
  node.addEventListener('click', () => { if (!node.disabled && node.isConnected) click(node); });
  return node;
}

export function field(target, key, label, limit, numeric = false, readOnly = false) {
  const row = el('label', label, 'at-field');
  const multiline = key === 'excerpt' || key === 'quote';
  const input = el(multiline ? 'textarea' : 'input', '', 'ds-input');
  if (multiline) input.rows = key === 'excerpt' ? 4 : 2;
  else input.type = numeric ? 'number' : 'text';
  if (numeric) { input.min = 1; input.max = limit; }
  else input.maxLength = limit;
  input.dataset.team = key;
  input.autocomplete = 'off';
  input.value = target[key] ?? '';
  input.readOnly = readOnly;
  input.addEventListener('input', () => { target[key] = numeric ? input.value === '' ? null : input.valueAsNumber : input.value; });
  row.append(input);
  return row;
}

export function controls(cleanup) {
  function picker(key, label, options, value, onSelect, disabled = false) {
    const owner = createPicker({ label, field: 'team-' + key, options, value, onSelect, disabled,
      className: 'at-picker', tabBehavior: 'advance' });
    cleanup.push(() => owner.destroy());
    const group = el('div', label, 'at-field');
    group.append(owner.element);
    return group;
  }

  function fold(key, title, open = false) {
    const details = el('details');
    const summary = el('summary', title);
    summary.dataset.team = key;
    const body = stack();
    details.append(summary, body);
    const motion = createDisclosureMotion(body, { anchor: summary, container: details, details });
    function set(next) {
      details.open = next;
      body.hidden = !next;
      summary.setAttribute('aria-expanded', String(next));
    }
    set(open);
    summary.addEventListener('click', event => {
      event.preventDefault();
      motion.run(() => set(!details.open), { animate: globalThis.CSS?.supports?.('selector(details::details-content)') === true });
    });
    cleanup.push(() => motion.cancel());
    return { details, body };
  }
  return { picker, fold };
}
