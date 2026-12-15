/* Small, persistent UI-language and composer-gesture preferences.
 * Caller-owned message, session title, command, and file contents are excluded
 * from automatic label translation. Product surfaces with dynamic copy can use
 * uiText() when they render. */

const LANGUAGE_KEY = 'pi-gui.ui.language';
const SEND_KEY = 'pi-gui.composer.send-key';
const listeners = new Set();
/* Translation is opt-in. A generic text dictionary cannot distinguish a UI
 * label such as "Edit" from a project or file named "Edit". Components that
 * own a label can register the exact node and its two localized values. */
/* A node can own more than one localized surface, for example a button has
 * visible text plus both a title and an aria-label. Keep those entries
 * separate so registering one attribute never silently disables another. */
const registered = new Map();
let registrationId = 0;

function stored(key, fallback) {
  try { return globalThis.localStorage?.getItem(key) ?? fallback; } catch { return fallback; }
}

let language = stored(LANGUAGE_KEY, 'zh-CN') === 'en' ? 'en' : 'zh-CN';
let sendKey = stored(SEND_KEY, 'enter') === 'ctrl-enter' ? 'ctrl-enter' : 'enter';

export function getUiLanguage() { return language; }
export function uiText(chinese, english) { return language === 'en' ? english : chinese; }

export function onUiLanguageChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setUiLanguage(value) {
  const next = value === 'en' ? 'en' : value === 'zh-CN' ? 'zh-CN' : null;
  if (!next) return false;
  try { globalThis.localStorage?.setItem(LANGUAGE_KEY, next); } catch { return false; }
  if (language === next) return true;
  language = next;
  for (const [node, entries] of registered) {
    if (node.isConnected === false) {
      registered.delete(node);
      continue;
    }
    for (const entry of entries.values()) refreshUiText(node, entry);
  }
  for (const listener of listeners) listener(language);
  if (globalThis.document?.documentElement) document.documentElement.lang = language;
  if (globalThis.document) document.dispatchEvent(new CustomEvent('pi-gui:language-change', { detail: { language } }));
  return true;
}

export function registerUiText(node, chinese, english) {
  if (!node || typeof node !== 'object') return () => {};
  const entry = { chinese: String(chinese ?? ''), english: String(english ?? '') };
  let entries = registered.get(node);
  if (!entries) registered.set(node, entries = new Map());
  const key = `text:${++registrationId}`;
  entries.set(key, entry);
  refreshUiText(node, entry);
  return () => {
    const current = registered.get(node);
    if (!current) return;
    current.delete(key);
    if (!current.size) registered.delete(node);
  };
}

export function registerUiAttribute(node, attribute, chinese, english) {
  if (!node || typeof node.setAttribute !== 'function') return () => {};
  const entry = { chinese: String(chinese ?? ''), english: String(english ?? ''), attribute };
  let entries = registered.get(node);
  if (!entries) registered.set(node, entries = new Map());
  const key = `attribute:${attribute}:${++registrationId}`;
  entries.set(key, entry);
  refreshUiText(node, entry);
  return () => {
    const current = registered.get(node);
    if (!current) return;
    current.delete(key);
    if (!current.size) registered.delete(node);
  };
}

/* Static shell copy is opt-in as well.  The document uses data attributes on
 * the small text leaves it owns.  Scanning those explicit markers once when
 * this module is imported keeps the shell language-aware without observing
 * arbitrary DOM mutations or touching project/session/message content. */
function registerStaticUiText() {
  if (typeof document === 'undefined') return;
  for (const node of document.querySelectorAll('[data-ui-zh][data-ui-en]')) {
    registerUiText(node, node.getAttribute('data-ui-zh'), node.getAttribute('data-ui-en'));
  }
  for (const node of document.querySelectorAll('[data-ui-aria-zh][data-ui-aria-en]')) {
    registerUiAttribute(node, 'aria-label', node.getAttribute('data-ui-aria-zh'), node.getAttribute('data-ui-aria-en'));
  }
  for (const node of document.querySelectorAll('[data-ui-title-zh][data-ui-title-en]')) {
    registerUiAttribute(node, 'title', node.getAttribute('data-ui-title-zh'), node.getAttribute('data-ui-title-en'));
  }
  for (const node of document.querySelectorAll('[data-ui-placeholder-zh][data-ui-placeholder-en]')) {
    registerUiAttribute(node, 'placeholder', node.getAttribute('data-ui-placeholder-zh'), node.getAttribute('data-ui-placeholder-en'));
  }
}

function refreshUiText(node, entry = registered.get(node)) {
  if (!entry) return;
  const value = language === 'en' ? entry.english : entry.chinese;
  if (entry.attribute) {
    if (node.getAttribute(entry.attribute) !== value) node.setAttribute(entry.attribute, value);
  } else if (node.textContent !== value) {
    node.textContent = value;
  }
}

export function getComposerSendKey() { return sendKey; }

export function setComposerSendKey(value) {
  const next = value === 'ctrl-enter' ? 'ctrl-enter' : value === 'enter' ? 'enter' : null;
  if (!next) return false;
  try { globalThis.localStorage?.setItem(SEND_KEY, next); } catch { return false; }
  sendKey = next;
  return true;
}

export function shouldSendOnEnter(event) {
  if (event?.key !== 'Enter' || event.shiftKey || event.altKey) return false;
  if (event.isComposing || event.keyCode === 229) return false;
  if (sendKey === 'ctrl-enter') return (event.ctrlKey || event.metaKey) && !event.shiftKey;
  return !event.ctrlKey && !event.metaKey;
}

if (typeof document !== 'undefined') {
  document.documentElement.lang = language;
  registerStaticUiText();
}
