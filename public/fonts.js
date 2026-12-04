/* Global UI font preference and optional system-font enumeration.
 *
 * A selection is stored as a complete CSS font-family stack in
 * `pi-gui.font-family.v2`. Missing keys mean the bundled Allo + MiSans default;
 * a historical stored empty string means an explicit system-font preference.
 * Every custom stack ends with platform CJK faces so choosing an English-only
 * family cannot turn Chinese text into missing-glyph boxes. Code, terminals
 * and terminal preferences have independent keys and Token owners.
 */

export const FONT_STORAGE_KEY = 'pi-gui.font-family.v2';
export const LEGACY_FONT_STORAGE_KEY = 'pi-gui.font-family.v1';
export const FONT_SCALE_KEY = 'pi-gui.font-scale.v1';
export const CODE_FONT_STORAGE_KEY = 'pi-gui.code-font.v1';
export const TERMINAL_FONT_STORAGE_KEY = 'pi-gui.terminal-font.v1';

export const DEFAULT_FONT_LABEL = 'Allo + MiSans';
export const DEFAULT_FONT_STACK = '"Allo", "MiSans", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
// Preserve the former CSS default exactly for historical explicit “system”.
export const SYSTEM_FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
export const CJK_FALLBACK = '"MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Microsoft YaHei UI", sans-serif';
export const LEGACY_MONO_STACK = 'ui-monospace, "Cascadia Code", "SF Mono", Menlo, Consolas, "Liberation Mono", "Microsoft YaHei", monospace';
export const LEGACY_SANS_STACK = '"Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
export const DEFAULT_CODE_FONT_STACK = '"OpenMono", "Cascadia Code", "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", "MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", monospace';
export const DEFAULT_TERMINAL_FONT_STACK = '"OpenMono Nerd", "Cascadia Code", "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", "MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", monospace';
export const SYSTEM_MONO_STACK = '"Cascadia Code", "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", "MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", monospace';

const MONO_ROLES = {
  code: { key: CODE_FONT_STORAGE_KEY, value: DEFAULT_CODE_FONT_STACK, label: 'OpenMono', token: '--font-mono', alias: '--ui-font-mono' },
  terminal: { key: TERMINAL_FONT_STORAGE_KEY, value: DEFAULT_TERMINAL_FONT_STACK, label: 'OpenMono Nerd', token: '--font-terminal', alias: '--ui-font-terminal' }
};

export const FONT_SCALE_MIN = 80;
export const FONT_SCALE_MAX = 150;
export const FONT_SCALE_STEP = 5;
export const FONT_SCALE_PRESETS = Object.freeze([100, 110, 120, 130]);

const MAX_STACK_LENGTH = 512;
const MAX_FONTS = 4096;

function clampText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

/** Quote a bare family name for use inside a CSS font-family stack. */
export function cssFamilyForName(name) {
  return `'${clampText(name, 120).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** Extract the first readable family name from a CSS stack. */
export function readableFontFamily(stack) {
  const first = clampText(stack, MAX_STACK_LENGTH).split(',')[0]?.trim() ?? '';
  return first.replace(/^['"]|['"]$/g, '').replace(/\\'/g, "'");
}

export function systemStackForFamily(family, kind = 'ui') {
  return normalizeFontValue(cssFamilyForName(family), kind);
}

const CJK_MARKERS = ['misans', 'pingfang sc', 'hiragino sans gb', 'microsoft yahei', 'microsoft yahei ui'];

/** Keep a reliable CJK tier at the end of every custom UI stack. */
export function withCjkFallback(stack) {
  const value = clampText(stack, MAX_STACK_LENGTH);
  if (!value) return '';
  const lower = value.toLocaleLowerCase();
  if (CJK_MARKERS.some((marker) => lower.includes(marker))) return value;
  const trimmed = value.replace(/,\s*(sans-serif|system-ui|ui-sans-serif)\s*$/i, '');
  return clampText(`${trimmed}, ${CJK_FALLBACK}`, MAX_STACK_LENGTH);
}

/** Empty API/picker values select the built-in default, never legacy system. */
export function normalizeFontValue(value, kind = 'ui') {
  const role = MONO_ROLES[kind];
  if (role) {
    const clean = typeof value === 'string' ? clampText(value, MAX_STACK_LENGTH) : '';
    if (!clean) return role.value;
    if (CJK_MARKERS.some(marker => clean.toLocaleLowerCase().includes(marker)) && /(?:^|,)\s*monospace\s*$/i.test(clean)) return clean;
    const base = clean.replace(/,\s*(sans-serif|system-ui|ui-sans-serif|ui-monospace|monospace)\s*$/i, '');
    const fallback = SYSTEM_MONO_STACK;
    // Leave room for the complete fallback even for an oversized stored name.
    return `${base.slice(0, MAX_STACK_LENGTH - fallback.length - 2)}, ${fallback}`;
  }
  return (typeof value === 'string' && withCjkFallback(value)) || DEFAULT_FONT_STACK;
}

export function legacyFontValue(token) {
  if (token === 'mono') return LEGACY_MONO_STACK;
  if (token === 'sans') return LEGACY_SANS_STACK;
  return SYSTEM_FONT_STACK;
}

function resolveStorage(storage) {
  if (storage) return storage;
  try { return globalThis.localStorage || null; } catch { return null; }
}

/** Read v2, then migrate the v1 tokens in memory. Never writes during read. */
export function readFontPreference(storage = null) {
  const store = resolveStorage(storage);
  let current = null;
  try { current = store?.getItem(FONT_STORAGE_KEY) ?? null; } catch { /* Storage may be disabled. */ }
  if (typeof current === 'string') return {
    value: current.trim() ? normalizeFontValue(current) : SYSTEM_FONT_STACK,
    migrated: !current.trim(), source: 'v2'
  };
  let previous = null;
  try { previous = store?.getItem(LEGACY_FONT_STORAGE_KEY) ?? null; } catch { /* Storage may be disabled. */ }
  if (typeof previous === 'string') {
    return { value: legacyFontValue(previous) || SYSTEM_FONT_STACK, migrated: true, source: 'v1', legacyToken: previous };
  }
  return { value: DEFAULT_FONT_STACK, migrated: false, source: 'default' };
}

/** Persist v2 and retire the legacy key. Throws when the write is refused. */
export function writeFontPreference(value, storage = null) {
  const normalized = normalizeFontValue(value);
  const store = resolveStorage(storage);
  if (!store) throw new Error('font storage unavailable');
  // One authoritative write, including reset. A refused set leaves both old
  // keys intact; best-effort legacy cleanup cannot undo an accepted v2 choice.
  store.setItem(FONT_STORAGE_KEY, normalized);
  try { store.removeItem(LEGACY_FONT_STORAGE_KEY); } catch { /* The v2 value is authoritative. */ }
  return normalized;
}

/** Apply only the sans/UI variables; mono lookups stay untouched. */
export function applyFontPreference(value, root = globalThis.document?.documentElement) {
  if (!root?.style) return;
  const normalized = normalizeFontValue(value);
  root.style.setProperty('--font-sans', normalized);
  root.style.setProperty('--ui-font-sans', normalized);
}

function readMonoPreference(kind, storage) {
  let value = null;
  try { value = resolveStorage(storage)?.getItem(MONO_ROLES[kind].key); } catch { /* Use this role's default. */ }
  return { value: normalizeFontValue(value, kind), source: value?.trim() ? 'v1' : 'default', migrated: false };
}

function writeMonoPreference(kind, value, storage) {
  const normalized = normalizeFontValue(value, kind);
  const store = resolveStorage(storage);
  if (!store) throw new Error('font storage unavailable');
  store.setItem(MONO_ROLES[kind].key, normalized);
  return normalized;
}

function applyMonoPreference(kind, value, root = globalThis.document?.documentElement) {
  if (!root?.style) return;
  const normalized = normalizeFontValue(value, kind);
  const role = MONO_ROLES[kind];
  root.style.setProperty(role.token, normalized);
  root.style.setProperty(role.alias, normalized);
  if (kind === 'terminal') {
    const doc = root.ownerDocument;
    const Event = doc?.defaultView?.CustomEvent;
    if (Event) doc.dispatchEvent(new Event('pi-gui:terminal-font-change', { detail: { value: normalized } }));
  }
}

export const readCodeFontPreference = (storage = null) => readMonoPreference('code', storage);
export const writeCodeFontPreference = (value, storage = null) => writeMonoPreference('code', value, storage);
export const applyCodeFontPreference = (value, root) => applyMonoPreference('code', value, root);
export const readTerminalFontPreference = (storage = null) => readMonoPreference('terminal', storage);
export const writeTerminalFontPreference = (value, storage = null) => writeMonoPreference('terminal', value, storage);
export const applyTerminalFontPreference = (value, root) => applyMonoPreference('terminal', value, root);

export function resolveFontScale(value) {
  if (value === null || value === undefined || value === '') return 100;
  const number = Number(value);
  if (!Number.isFinite(number)) return 100;
  const clamped = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, number));
  return Math.round(clamped / FONT_SCALE_STEP) * FONT_SCALE_STEP;
}

export function applyFontScale(value, root = globalThis.document?.documentElement) {
  const scale = resolveFontScale(value);
  root?.style?.setProperty('--font-scale', (scale / 100).toFixed(2));
  return scale;
}

export function readFontScale(storage = null) {
  try {
    const raw = resolveStorage(storage)?.getItem(FONT_SCALE_KEY);
    if (raw === null || raw === undefined || raw === '') return 100;
    const value = Number(raw);
    if (!Number.isFinite(value)) return 100;
    return resolveFontScale(value);
  } catch { return 100; }
}

export function writeFontScale(value, storage = null) {
  const scale = resolveFontScale(value);
  const store = resolveStorage(storage);
  if (!store) throw new Error('font storage unavailable');
  store.setItem(FONT_SCALE_KEY, String(scale));
  return scale;
}

function cleanFamily(value) {
  if (typeof value !== 'string') return '';
  const family = clampText(value, 120);
  if (!family || family.startsWith('.') || family.startsWith('@')) return '';
  return /[\p{L}\p{N}]/u.test(family) ? family : '';
}

export function normalizeFontList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const fonts = [];
  for (const item of value) {
    const family = cleanFamily(item);
    const key = family.toLocaleLowerCase();
    if (!family || seen.has(key)) continue;
    seen.add(key);
    fonts.push(family);
    if (fonts.length >= MAX_FONTS) break;
  }
  return fonts.sort((a, b) => a.localeCompare(b, 'zh-CN', { sensitivity: 'base' }) || a.localeCompare(b));
}

const BUNDLED_FAMILIES = new Set(['allo', 'misans', 'openmono', 'openmono nerd']);
const glyphRange = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => String.fromCodePoint(first + index));
const ASCII_GLYPHS = glyphRange(0x20, 0x7e);
// Representative single-cell xterm glyphs, including symbols that can have
// double advances in otherwise fixed-width fonts. Han/fullwidth forms are
// deliberately left on the existing two-cell CJK path.
const COMMON_TERMINAL_SYMBOLS = [...'…—←↑→↓─│┌├┼█✓'];
const TERMINAL_SYMBOLS = [...COMMON_TERMINAL_SYMBOLS, ...'↔↕↚↛↮⇒∤≉┐└┘┤┬┴═║╔╬▀▄░▒▓\ue0b0\uf013\uf07b\uf120'];
const sameAdvance = (left, right) => Math.abs(left - right) <= 0.02;
const fontProfiles = new Map();
const terminalProfiles = new Map();
const asciiFallbackWidths = new Map();
const symbolFallbackWidths = new Map();
let widthContext;

function measureAdvances(font, glyphs, fixed = false) {
  widthContext.font = font;
  if (fixed) {
    const space = widthContext.measureText(' ').width;
    if (!(space > 0) || ![...'Wi0'].every(glyph => sameAdvance(space, widthContext.measureText(glyph).width))) return null;
  }
  return glyphs.map(glyph => widthContext.measureText(glyph).width);
}

function fallbackAdvances(style, glyphs, cache) {
  if (!cache.has(style)) {
    cache.set(style, [measureAdvances(`${style} 64px serif`, glyphs), measureAdvances(`${style} 64px monospace`, glyphs)]);
  }
  return cache.get(style);
}

function asciiCellWidth(family, style) {
  const key = `${style}:${family}`;
  if (fontProfiles.has(key)) return fontProfiles.get(key);
  let cell = null;
  try {
    widthContext ??= globalThis.document?.createElement('canvas').getContext('2d');
    if (!widthContext) return null;
    const font = `${style} 64px ${cssFamilyForName(family)}`;
    const a = measureAdvances(`${font}, serif`, ASCII_GLYPHS, true);
    const b = a && measureAdvances(`${font}, monospace`, ASCII_GLYPHS, true);
    if (b) {
      const [serif, mono] = fallbackAdvances(style, ASCII_GLYPHS, asciiFallbackWidths);
      // A missing face measured with monospace alone would look fixed. Both
      // stacks must agree and differ from the standalone fallbacks somewhere.
      if (a.every((width, index) => sameAdvance(width, a[0]) && sameAdvance(width, b[index]))
        && a.some((width, index) => !sameAdvance(width, serif[index]) || !sameAdvance(width, mono[index]))) cell = a[0];
    }
  } catch { /* Without usable metrics, keep this system font out of mono menus. */ }
  fontProfiles.set(key, cell);
  return cell;
}

function fitsTerminalSymbols(family, style, cell) {
  const key = `${style}:${family}`;
  if (terminalProfiles.has(key)) return terminalProfiles.get(key);
  let fits = false;
  try {
    const font = `${style} 64px ${cssFamilyForName(family)}`;
    const [serif, mono] = fallbackAdvances(style, TERMINAL_SYMBOLS, symbolFallbackWidths);
    const a = measureAdvances(`${font}, serif`, TERMINAL_SYMBOLS);
    const b = measureAdvances(`${font}, monospace`, TERMINAL_SYMBOLS);
    widthContext.font = `${style} 64px ${systemStackForFamily(family, 'terminal')}`;
    fits = a.every((width, i) => {
      const usesFallback = !sameAdvance(width, b[i])
        || (sameAdvance(width, serif[i]) && sameAdvance(b[i], mono[i]));
      if (!usesFallback) return sameAdvance(width, cell);
      // Common text glyphs must also fit with the actual terminal fallback.
      // Leave a little room for fallback spacing; xterm still places the
      // next character at the fixed cell boundary. PUA icons are optional
      // for system fonts, whose fallback may not include the icon at all.
      if (i >= COMMON_TERMINAL_SYMBOLS.length) return true;
      const advance = widthContext.measureText(TERMINAL_SYMBOLS[i]).width;
      return advance > 0 && advance <= cell * 1.1;
    });
  } catch { /* Keep unmeasurable candidates out of the terminal menu. */ }
  terminalProfiles.set(key, fits);
  return fits;
}

function fitsFontRole(family, kind) {
  // The shipped families are handled explicitly by their measured roles.
  if (BUNDLED_FAMILIES.has(family.toLocaleLowerCase())) return false;
  const regular = asciiCellWidth(family, '400');
  if (!regular || kind === 'code') return !!regular;
  return ['400', '700', 'italic 400', 'italic 700'].every(style => {
    const cell = asciiCellWidth(family, style);
    return cell !== null && sameAdvance(cell, regular) && fitsTerminalSymbols(family, style, cell);
  });
}

/** Share cached probes across both mono pickers without blocking the renderer
 * while Windows reports hundreds of installed families. */
export async function compatibleSystemFonts(families, kind, isActive) {
  if (!MONO_ROLES[kind]) return families;
  const compatible = [];
  let batchStart = performance.now();
  for (const family of normalizeFontList(families)) {
    if (!isActive()) break;
    if (fitsFontRole(family, kind)) compatible.push(family);
    if (performance.now() - batchStart >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      batchStart = performance.now();
    }
  }
  return compatible;
}

/**
 * Build the picker model. An older UI selection remains visible as a custom
 * option. For mono roles an incompatible saved choice stays in the trigger
 * with its reset action, but is not offered again as a choice.
 */
export function buildFontOptions(systemFonts, selectedValue, kind = 'ui') {
  const role = MONO_ROLES[kind];
  const selected = normalizeFontValue(selectedValue, kind);
  const options = [
    { value: role?.value || DEFAULT_FONT_STACK, label: role?.label || DEFAULT_FONT_LABEL, family: role?.value || DEFAULT_FONT_STACK, group: 'default' }
  ];
  const builtins = !role ? [
    [SYSTEM_FONT_STACK, '跟随系统'], [DEFAULT_CODE_FONT_STACK, 'OpenMono'],
    [DEFAULT_TERMINAL_FONT_STACK, 'OpenMono Nerd'], [`"MiSans", ${SYSTEM_FONT_STACK}`, 'MiSans']
  ] : kind === 'code' ? [[DEFAULT_TERMINAL_FONT_STACK, 'OpenMono Nerd']] : [];
  for (const [value, label] of builtins) {
    const normalized = normalizeFontValue(value, kind);
    if (!options.some(option => option.value === normalized)) options.push({ value: normalized, label, family: normalized, group: 'builtin' });
  }
  const known = new Set(options.map(option => option.value));
  for (const family of normalizeFontList(systemFonts)) {
    if (role && !fitsFontRole(family, kind)) continue;
    const value = systemStackForFamily(family, kind);
    if (known.has(value)) continue;
    known.add(value);
    options.push({ value, label: family, family, group: 'system' });
  }
  if (!role) {
    options.push(
      { value: LEGACY_SANS_STACK, label: '系统无衬线（旧设置）', family: '"Segoe UI"', group: 'builtin' },
      { value: LEGACY_MONO_STACK, label: '等宽优先（旧设置）', family: 'ui-monospace', group: 'builtin' }
    );
    if (selected && !options.some(option => option.value === selected)) {
      const label = readableFontFamily(selected) || '当前字体';
      options.splice(1, 0, { value: selected, label, family: label, group: 'custom' });
    }
  }
  return options;
}

export function filterFontOptions(options, query) {
  const needle = String(query ?? '').trim().toLocaleLowerCase();
  if (!needle) return options;
  return options.filter((option) => {
    const haystack = `${option.label} ${option.group === 'default' ? '默认' : ''}`.toLocaleLowerCase();
    return haystack.includes(needle);
  });
}

let cachedFonts = null;
let pendingFonts = null;

/**
 * Read installed families once per renderer process. The web build has no
 * bridge, so it reports `unavailable` instead of pretending enumeration ran.
 */
export async function loadSystemFonts({ bridge = globalThis.window?.piGuiDesktop?.fonts } = {}) {
  if (!bridge || typeof bridge.list !== 'function') return { status: 'unavailable', fonts: [] };
  if (cachedFonts) return cachedFonts;
  if (!pendingFonts) {
    pendingFonts = Promise.resolve(bridge.list())
      .then((result) => {
        if (!result || result.ok !== true) return { status: 'failed', fonts: [] };
        return { status: 'ok', fonts: normalizeFontList(result.fonts) };
      })
      .catch(() => ({ status: 'failed', fonts: [] }))
      .finally(() => { pendingFonts = null; });
  }
  const result = await pendingFonts;
  if (result.status === 'ok') cachedFonts = result;
  return result;
}

export function resetSystemFontsCache() {
  cachedFonts = null;
  pendingFonts = null;
}
