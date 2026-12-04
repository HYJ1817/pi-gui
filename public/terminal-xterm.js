/* xterm.js adapter for the right-pane Terminal.
 *
 * xterm's default theme is deliberately not shipped: colors are read from the
 * same design tokens as the rest of the workbench and refreshed when the
 * resolved light/dark theme changes. The wrapper keeps terminal-panel.js free
 * of xterm internals and lets UI tests inject a small fake view.
 */
import { Terminal } from './vendor/xterm/xterm.mjs';
import { FitAddon } from './vendor/xterm/addon-fit.mjs';
import { DEFAULT_TERMINAL_FONT_STACK } from './fonts.js';

const FONT_CHANGE_EVENT = 'pi-gui:terminal-font-change';
const FONT_LOAD_SAMPLE = 'MWim 0123456789 \ue0b0 \uf013';

const FALLBACK_THEME = {
  background: '#0d0d0d',
  foreground: '#ffffff',
  cursor: '#ffffff',
  cursorAccent: '#0d0d0d',
  selectionBackground: '#3a3a3a',
  black: '#1f1f1f',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#fbbf24',
  blue: '#9dbaf8',
  magenta: '#d8b4fe',
  cyan: '#22d3ee',
  white: '#d4d4d4',
  brightBlack: '#6b6b6b',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde68a',
  brightBlue: '#bfdbfe',
  brightMagenta: '#e9d5ff',
  brightCyan: '#67e8f9',
  brightWhite: '#ffffff',
};

function custom(name, fallback) {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

/* Custom properties may contain var() / color-mix(). A one-off probe asks the
 * browser to resolve them to a concrete color that xterm's parser accepts. */
function resolvedColor(name, fallback) {
  if (!document.body) return fallback;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;';
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  let value = '';
  try {
    value = getComputedStyle(probe).color;
  } catch {
    value = '';
  }
  probe.remove();
  return value && value !== 'rgba(0, 0, 0, 0)' ? value : fallback;
}

export function readTerminalTheme() {
  const background = resolvedColor('--ds-bg-inset', FALLBACK_THEME.background);
  const foreground = resolvedColor('--ds-text-primary', FALLBACK_THEME.foreground);
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: custom('--term-selection', FALLBACK_THEME.selectionBackground),
    black: custom('--term-ansi-black', FALLBACK_THEME.black),
    red: custom('--term-ansi-red', FALLBACK_THEME.red),
    green: custom('--term-ansi-green', FALLBACK_THEME.green),
    yellow: custom('--term-ansi-yellow', FALLBACK_THEME.yellow),
    blue: custom('--term-ansi-blue', FALLBACK_THEME.blue),
    magenta: custom('--term-ansi-magenta', FALLBACK_THEME.magenta),
    cyan: custom('--term-ansi-cyan', FALLBACK_THEME.cyan),
    white: custom('--term-ansi-white', FALLBACK_THEME.white),
    brightBlack: custom('--term-ansi-bright-black', FALLBACK_THEME.brightBlack),
    brightRed: custom('--term-ansi-bright-red', FALLBACK_THEME.brightRed),
    brightGreen: custom('--term-ansi-bright-green', FALLBACK_THEME.brightGreen),
    brightYellow: custom('--term-ansi-bright-yellow', FALLBACK_THEME.brightYellow),
    brightBlue: custom('--term-ansi-bright-blue', FALLBACK_THEME.brightBlue),
    brightMagenta: custom('--term-ansi-bright-magenta', FALLBACK_THEME.brightMagenta),
    brightCyan: custom('--term-ansi-bright-cyan', FALLBACK_THEME.brightCyan),
    brightWhite: custom('--term-ansi-bright-white', FALLBACK_THEME.brightWhite),
  };
}

function copySelection(term) {
  let text = '';
  try { text = term.getSelection(); } catch { return false; }
  if (!text) return false;
  try {
    const result = navigator.clipboard?.writeText(text);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    /* Clipboard permission can be denied; the selection remains usable. */
  }
  try { term.clearSelection(); } catch { /* noop */ }
  return true;
}

export function createXtermTerminal(container) {
  let disposed = false;
  let fontGeneration = 0;
  let viewportFrame = null;
  const browser = container.ownerDocument.defaultView;
  const term = new Terminal({
    convertEol: false,
    cursorBlink: true,
    cursorStyle: 'block',
    fontFamily: custom('--font-terminal', DEFAULT_TERMINAL_FONT_STACK),
    fontSize: 12.5,
    fontWeight: 400,
    fontWeightBold: 700,
    lineHeight: 1.35,
    scrollback: 5000,
    tabStopWidth: 4,
    rightClickSelectsWord: true,
    macOptionIsMeta: true,
    theme: readTerminalTheme(),
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(container);

  // Ctrl/Cmd+C copies a selection; without a selection it stays the shell's
  // interrupt character. Paste is handled by xterm's own textarea handler so
  // bracketed paste and multi-line input keep working.
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown' || event.altKey) return true;
    if (event.key.toLowerCase() !== 'c' || !(event.ctrlKey || event.metaKey)) return true;
    return !copySelection(term);
  });

  const fit = () => {
    if (disposed) return;
    // Hidden tabs can still expose numeric CSS widths to FitAddon. Fitting
    // those values would resize/reflow their live buffer into a tiny grid.
    const rect = container.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    try {
      if (viewportFrame !== null) browser.cancelAnimationFrame(viewportFrame);
      viewportFrame = null;
      const { viewportY, baseY } = term.buffer.active;
      const range = term.getSelectionPosition();
      const selected = range ? term.getSelection() : '';
      fitAddon.fit();
      // xterm clears selection on resize. Reuse public buffer coordinates only
      // when they still identify exactly the selected text after any reflow.
      if (range && selected && term.getSelection() !== selected) {
        const length = (range.end.y - range.start.y) * term.cols + range.end.x - range.start.x;
        if (range.start.x < term.cols && length > 0) term.select(range.start.x, range.start.y, length);
        if (term.getSelection() !== selected) term.clearSelection();
      }
      const restoreViewport = () => {
        if (viewportY >= baseY) term.scrollToBottom();
        else term.scrollToLine(viewportY);
      };
      restoreViewport();
      // Buffer.resize changes ydisp synchronously, but xterm's Viewport syncs
      // its old scrollTop after the queued render. scrollToLine is relative to
      // both, so repeat only after that sync has made them agree again.
      viewportFrame = browser.requestAnimationFrame(() => {
        viewportFrame = null;
        if (!disposed) restoreViewport();
      });
    } catch { /* container may be hidden during a switch */ }
  };
  fit();

  const refreshFont = async () => {
    const generation = ++fontGeneration;
    const family = custom('--font-terminal', DEFAULT_TERMINAL_FONT_STACK);
    try {
      if (typeof document.fonts?.load === 'function') {
        await Promise.allSettled([400, 700].map((weight) => (
          document.fonts.load(`${weight} ${term.options.fontSize}px ${family}`, FONT_LOAD_SAMPLE)
        )));
      }
    } catch {
      // A missing/failed face still has the stack's local monospace fallback.
    }
    if (disposed || generation !== fontGeneration) return;

    // xterm 6 measures on an actual option change, not on fit()/refresh(). The
    // initial open may have measured before the webfont was ready. Equivalent
    // CSS whitespace forces that public pipeline even when the stack is equal.
    if (term.options.fontFamily === family) term.options.fontFamily = `${family} `;
    term.options.fontFamily = family;
    fit();
    term.refresh(0, term.rows - 1);
  };
  const onFontChange = () => { void refreshFont(); };
  document.addEventListener(FONT_CHANGE_EVENT, onFontChange);
  void refreshFont();

  return {
    fit,
    write: (text, callback) => term.write(text, callback),
    focus: () => term.focus(),
    clear: () => term.clear(),
    reset: () => term.reset(),
    scrollToBottom: () => term.scrollToBottom(),
    isAtBottom: () => {
      try { return term.buffer.active.viewportY >= term.buffer.active.baseY; } catch { return true; }
    },
    getSize: () => ({ cols: term.cols, rows: term.rows }),
    setStdinEnabled: (enabled) => { term.options.disableStdin = !enabled; },
    refreshTheme: () => { term.options.theme = readTerminalTheme(); },
    onData: (fn) => term.onData(fn),
    onResize: (fn) => term.onResize(fn),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      fontGeneration++;
      if (viewportFrame !== null) browser.cancelAnimationFrame(viewportFrame);
      document.removeEventListener(FONT_CHANGE_EVENT, onFontChange);
      term.dispose();
    },
  };
}
