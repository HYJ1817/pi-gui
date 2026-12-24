/* The non-dialog subset of Pi's RpcExtensionUIRequest. This module also runs
 * at the RPC boundary. No HTML, renderer dependencies or pass-through fields. */
const keyValid = key => typeof key === 'string' && key.length <= 128 && key.trim().length > 0
  && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(key);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_.:/#-]{1,160}$/.test(id);

function plain(value, limit, multiline = false) {
  if (typeof value !== 'string') return null;
  // Bound the work as well as the output. Pi extensions often include ANSI SGR.
  const text = value.slice(0, limit + 1).replace(/\x1b\[[0-9;:]*m/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
  const line = multiline ? text.replace(/\r\n?/g, '\n') : text.replace(/[\r\n\t]/g, ' ');
  return line.length > limit ? line.slice(0, limit - 1).replace(/[\ud800-\udbff]$/, '') + '…' : line;
}

export function projectExtensionUi(event) {
  if (event?.type !== 'extension_ui_request' || !validId(event.id)) return null;
  const out = { type: event.type, id: event.id, method: event.method };
  if (Number.isSafeInteger(event.bridgeRun)) out.bridgeRun = event.bridgeRun;
  switch (event.method) {
    case 'notify': {
      const message = plain(event.message, 4000, true);
      if (!message?.trim()) return null;
      out.message = message;
      if (['info', 'warning', 'error'].includes(event.notifyType)) out.notifyType = event.notifyType;
      return out;
    }
    case 'setStatus': {
      if (!keyValid(event.statusKey)) return null;
      out.statusKey = event.statusKey;
      // JSON.stringify omits the undefined value used by Pi for removal.
      if (event.statusText === undefined) return out;
      out.statusText = plain(event.statusText, 512);
      return out.statusText === null ? null : out;
    }
    case 'setWidget': {
      if (!keyValid(event.widgetKey)) return null;
      out.widgetKey = event.widgetKey;
      const lines = event.widgetLines;
      if (lines === undefined) return out;
      if (!Array.isArray(lines) || lines.length > 16) return null;
      if (event.widgetPlacement !== undefined) {
        if (!['aboveEditor', 'belowEditor'].includes(event.widgetPlacement)) return null;
        out.widgetPlacement = event.widgetPlacement;
      }
      out.widgetLines = [];
      for (const line of lines) {
        if (typeof line !== 'string') return null;
        out.widgetLines.push(plain(line, 512));
      }
      return out;
    }
    case 'setTitle':
      out.title = plain(event.title, 200);
      return out.title === null ? null : out;
    case 'set_editor_text':
      // Never offer a truncated draft for adoption. Preserve whitespace and
      // source text (including literal markup) exactly as in a textarea.
      if (typeof event.text !== 'string' || event.text.length > 32 * 1024 || event.text.includes('\0')) return null;
      out.text = event.text.replace(/\r\n?/g, '\n');
      return out;
    default: return null;
  }
}

export function createExtensionUiState() {
  return { statuses: new Map(), widgets: new Map(), title: '', notice: null, seen: new Set(), revision: 0 };
}

function update(map, key, value, limit) {
  if (!value) { map.delete(key); return; }
  if (!map.has(key) && map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, value);
}

// Call only after the existing owner and sequence checks. One-shot editor
// text belongs to the present editor alone, never a record awaiting selection.
export function consumeExtensionUi(state, event) {
  const item = projectExtensionUi(event);
  if (!item || state.seen.has(item.id)) return null;
  if (state.seen.size >= 256) state.seen.delete(state.seen.values().next().value);
  state.seen.add(item.id);
  switch (item.method) {
    case 'setStatus': update(state.statuses, item.statusKey, item.statusText, 12); break;
    case 'setWidget': update(state.widgets, item.widgetKey, item.widgetLines?.length ? item : null, 6); break;
    case 'setTitle': state.title = item.title; break;
    case 'notify': state.notice = item; break;
  }
  state.revision++;
  return item;
}
