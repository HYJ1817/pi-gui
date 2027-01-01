// The application supplies the current conversation bridge. RPC, composers
// and renderers share it without importing the application or one another.
let bridge = null;

export function configurePrimaryAgentRouting(value) {
  bridge = value;
}

export function primaryAgentRouting() {
  return typeof bridge === 'function' ? bridge() : bridge;
}

// Keep the original Pi echo out of DOM attributes. Native history and the
// transaction witnesses retain their original bytes, even on a redraw.
const nativeEchoes = new WeakMap();
export function rememberNativeInput(row, text) {
  if (typeof text === 'string' && (text.startsWith('Conversation history for reference only.') ||
      text.includes('End of history. Current user request:\n'))) {
    nativeEchoes.set(row, text);
  } else nativeEchoes.delete(row);
}
export const nativeInput = row => nativeEchoes.get(row);
