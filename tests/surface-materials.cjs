'use strict';
/* Owner/DOM and numeric compositing evidence. jsdom is deliberately not used
 * to claim backdrop rendering, layout, platform or screenshot acceptance. */
const strict = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
// Already in jsdom's locked CSS stack. Parse actual OKLCH / nested color-mix,
// including premultiplied alpha, without rounding the colors to 8-bit hex.
const { tokenize } = require('@csstools/css-tokenizer');
const { parseComponentValue } = require('@csstools/css-parser-algorithms');
const { color } = require('@csstools/css-color-parser');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.resolve(__dirname, '../public');
const read = name => fs.readFileSync(path.join(pub, name), 'utf8');
let groups = 0, failedGroups = 0, assertions = 0, failedAssertions = 0;
let stressSamples = 0, belowStressTarget = 0;
const assert = new Proxy(strict, { get(target, key) {
  if (typeof target[key] !== 'function') return target[key];
  return (...args) => {
    assertions++;
    try { return target[key](...args); } catch (error) { failedAssertions++; throw error; }
  };
} });
function check(name, run) {
  groups++;
  try { run(); console.log(`ok ${groups} - ${name}`); }
  catch (error) { failedGroups++; process.exitCode = 1; console.error(`not ok ${groups} - ${name}\n${error.message}`); }
}
function dom(entry, html = '<!doctype html><html><body><button id="anchor">Choose</button></body></html>') {
  const result = new JSDOM(html, { url: 'http://fixture/', runScripts: 'outside-only', pretendToBeVisual: true });
  result.window.eval(bundle(path.join(pub, entry)).code);
  return result;
}
function cssRule(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = css.match(new RegExp(`^\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(found, `Missing owner rule: ${selector}`);
  return found[1];
}
const sheetDocument = new JSDOM('<!doctype html><html><head></head><body></body></html>').window.document;
for (const file of ['tokens.css', 'ui/surface-materials.css']) {
  const style = sheetDocument.createElement('style'); style.textContent = read(file); sheetDocument.head.append(style);
}
const opacities = [40, 60, 80, 100];
const documents = [[255, 255, 255], [0, 0, 0]];
const glassKinds = ['dropdown', 'dialog', 'surface', 'composer'];
const unsupported = { supported: false };
const reduced = { media: '(prefers-reduced-transparency: reduce)' };
const forced = { media: '(forced-colors: active)' };

// The material sheet's owners are zero-specificity :where() rules, applied in
// source order. Match them against actual elements, explicitly selecting the
// support/media branch: jsdom does not paint filters or evaluate those queries.
function declarations(element, { supported = true, media = '' } = {}) {
  const variables = {};
  function visit(rules) {
    for (const rule of rules) {
      if ((rule.type === 12 && supported) || (rule.type === 4 && rule.conditionText === media)) visit(rule.cssRules);
      if (rule.type !== 1 || !element.matches(rule.selectorText)) continue;
      for (const key of Array.from(rule.style)) if (key.startsWith('--')) variables[key] = rule.style.getPropertyValue(key).trim();
    }
  }
  for (const sheet of sheetDocument.styleSheets) visit(sheet.cssRules);
  return variables;
}
function tokenScope(variables, parent) {
  function resolve(name, seen = new Set()) {
    if (!Object.hasOwn(variables, name)) {
      if (parent) return parent.resolve(name); // inherited custom properties are computed on their owner
      throw new Error(`Missing token: ${name}`);
    }
    if (seen.has(name)) throw new Error(`Token cycle: ${name}`);
    return variables[name].replace(/var\((--[\w-]+)\)/g, (_, dependency) => resolve(dependency, new Set([...seen, name])));
  }
  return { resolve };
}
function themeTokens(theme, opacity, mode) {
  const root = sheetDocument.documentElement;
  root.dataset.theme = theme;
  if (opacity === undefined) delete root.dataset.surfaceOpacity;
  else root.dataset.surfaceOpacity = String(opacity);
  const vars = declarations(root, mode);
  if (opacity !== undefined) vars['--ds-glass-opacity'] = `${opacity}%`; // root.style set by the preference owner
  return tokenScope(vars);
}
function materialTokens(theme, kind, opacity, mode, paint = 'glass') {
  const owner = sheetDocument.createElement('section');
  if (kind === 'composer') owner.className = 'ds-composer-field';
  if (kind !== 'composer' || paint === 'solid') owner.dataset.material = paint;
  if (kind === 'dialog' || kind === 'surface') owner.dataset.materialKind = kind;
  if (kind === 'composer-popup') owner.dataset.materialKind = 'composer';
  return tokenScope(declarations(owner, mode), themeTokens(theme, opacity, mode));
}
const colorCache = new Map();
function rgba(css) {
  if (!colorCache.has(css)) {
    const parsed = color(parseComponentValue(tokenize({ css: `color(from ${css} srgb r g b / alpha)` })));
    assert.ok(parsed && parsed.colorNotation === 'srgb' && parsed.channels.every(Number.isFinite) && Number.isFinite(parsed.alpha), `Cannot evaluate CSS color: ${css}`);
    colorCache.set(css, { color: parsed.channels.map(n => Math.min(1, Math.max(0, n)) * 255), alpha: parsed.alpha });
  }
  return colorCache.get(css);
}
function rgb(css) {
  const fill = rgba(css);
  assert.equal(fill.alpha, 1, `Expected opaque ink or surface: ${css}`);
  return fill.color;
}
function materialFill(theme, kind, opacity) { return rgba(materialTokens(theme, kind, opacity).resolve('--ds-material-background')); }
function paint(fill, background) { return composite(fill.color, background, fill.alpha); }
function composite(foreground, background, alpha) { return foreground.map((channel, index) => channel * alpha + background[index] * (1 - alpha)); }
function luminance(color) {
  const linear = color.map(channel => { const s = channel / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; });
  return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
}
function contrast(ink, background) {
  const a = luminance(ink), b = luminance(background);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
// An 8-bit sRGB screenshot can straddle a threshold that the CSS recipe misses.
// This is a diagnostic estimate, not the input to the AA gate or a rasterizer.
function srgb8Contrast(ink, background) {
  return contrast(ink.map(Math.round), background.map(Math.round));
}

// Real control/owner checks block. Recipe cross-products remain measured separately.
function aaMatrix({ stress = false } = {}) {
  const summaries = new Map();
  return {
    test(label, ink, background, threshold, at) {
      const row = summaries.get(label) || { count: 0, failed: 0, min: Infinity };
      const ratio = contrast(ink, background);
      if (!Number.isFinite(ratio)) throw new Error(`Invalid contrast measurement: ${at}`);
      const srgb8 = srgb8Contrast(ink, background);
      if ((ratio >= threshold) !== (srgb8 >= threshold)) {
        console.log(`  ${at}: CSS ${ratio.toFixed(6)}:1 vs 8-bit estimate ${srgb8.toFixed(6)}:1; compared using unrounded CSS (threshold ${threshold}:1)`);
      }
      if (ratio < row.min) { row.min = ratio; row.at = at; }
      row.count++;
      if (stress) {
        stressSamples++;
        if (ratio < threshold) { row.failed++; belowStressTarget++; }
      } else {
        try { assert.ok(ratio >= threshold, `${at}: ${ratio.toFixed(6)} < ${threshold}`); }
        catch (error) { if (!(error instanceof strict.AssertionError)) throw error; row.failed++; }
      }
      summaries.set(label, row);
    },
    finish() {
      let failures = 0;
      for (const [label, row] of summaries) {
        failures += row.failed;
        console.log(`  ${stress ? '[stress] ' : ''}${label}: ${row.count - row.failed}/${row.count}; min ${row.min.toFixed(6)}:1 — ${row.at}`);
      }
      if (!stress && failures) throw new Error(`${failures} contrast assertions below their unchanged threshold (computed colors, not rendered pixels)`);
    },
  };
}

(async () => {
  const material = read('ui/surface-materials.css');
  check('shared material is an early stylesheet, not a late component override', () => {
    const html = read('index.html');
    const tokens = html.indexOf('href="/tokens.css"');
    const surfaces = html.indexOf('href="/ui/surface-materials.css"');
    const primitives = html.indexOf('href="/ui/primitives.css"');
    assert.ok(tokens > 0 && surfaces > tokens && primitives > surfaces);
    assert.doesNotMatch(material, /!important|^\s*opacity\s*:|^\s*(?:font(?:-family|-size|-weight)?|line-height|letter-spacing)\s*:/m);
    assert.doesNotMatch(material, /(?:animation|transition)\s*:/);
  });
  check('unsupported backdrop-filter gets an opaque background before progressive enhancement', () => {
    const beforeSupport = material.slice(0, material.indexOf('@supports'));
    assert.match(beforeSupport, /--ds-material-background:\s*var\(--ds-material-opaque\)/);
    assert.match(beforeSupport, /--ds-material-filter:\s*none/);
    assert.match(beforeSupport, /-webkit-backdrop-filter:\s*var\(--ds-material-filter\)/);
    assert.match(beforeSupport, /(?:^|[;\s])backdrop-filter:\s*var\(--ds-material-filter\)/);
    assert.match(material, /@supports \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/);
    assert.match(material, /and \(background: color-mix\(in srgb, black 80%, transparent\)\)/);
    assert.match(material, /color-mix\(in srgb, var\(--ds-material-opaque\) var\(--ds-glass-dropdown-coverage\), var\(--ds-material-tint\)\)/);
    assert.doesNotMatch(read('tokens.css') + material, /--ds-glass-readable-(?:floor|range)/);
    for (const theme of ['dark', 'light']) for (const kind of glassKinds) {
      const { resolve } = materialTokens(theme, kind, 40, unsupported);
      const fallback = kind === 'surface' ? '--ds-bg-primary' : kind === 'composer' ? '--ds-bg-composer' : '--ds-bg-elevated-opaque';
      assert.equal(resolve('--ds-material-background'), resolve(fallback), `${theme} ${kind} unsupported fallback`);
      assert.equal(rgba(resolve('--ds-material-background')).alpha, 1);
      assert.equal(resolve('--ds-material-filter'), 'none');
    }
  });
  check('100% clears only blur; explicit solid and accessibility fallbacks override glass', () => {
    const full = material.indexOf(':root[data-surface-opacity="100"]');
    const a11y = material.indexOf('@media (prefers-reduced-transparency: reduce)');
    const hc = material.indexOf('@media (forced-colors: active)');
    assert.ok(full >= 0 && a11y > full && hc > a11y);
    assert.match(cssRule(material, ':root[data-surface-opacity="100"]'), /--ds-glass-blur:\s*0px/);
    assert.match(cssRule(material, ':where([data-material="solid"])'), /--ds-material-filter:\s*none/);
    assert.match(material.slice(a11y, hc), /--ds-material-background:\s*var\(--ds-material-opaque\)/);
    assert.match(material.slice(a11y, hc), /--ds-material-filter:\s*none/);
    assert.match(material.slice(hc), /--ds-material-background:\s*Canvas/);
    assert.match(material.slice(hc), /color:\s*CanvasText/);
    assert.match(material.slice(hc), /border-color:\s*CanvasText/);
    assert.match(material.slice(hc), /box-shadow:\s*none/);
    assert.match(material.slice(hc), /--ds-material-filter:\s*none/);
    assert.doesNotMatch(material, /\[data-material="glass"\]\s+\[data-material="glass"\]/);
    for (const theme of ['dark', 'light']) for (const kind of glassKinds) for (const opacity of [40, 100]) {
      for (const [mode, owner] of [[reduced, 'glass'], [forced, 'glass'], [{}, 'solid']]) {
        const { resolve } = materialTokens(theme, kind, opacity, mode, owner);
        assert.equal(resolve('--ds-material-filter'), 'none', `${theme} ${kind} ${opacity} ${owner} ${mode.media || 'normal'}`);
        assert.equal(resolve('--ds-material-background'), mode === forced ? 'Canvas' : resolve('--ds-material-opaque'));
        if (mode.media) assert.equal(resolve('--ds-dialog-backdrop-filter'), 'none');
      }
    }
  });
  check('semantic, UI bridge and actual short aliases resolve to one color owner in both themes', () => {
    const pairs = [['--shell', '--ds-bg-sidebar'], ['--main', '--ds-bg-primary'], ['--titlebar', '--ds-bg-titlebar'], ['--ui-panel-surface', '--ds-surface-card'], ['--ui-input-surface', '--ds-surface-input'], ['--ui-popover-surface', '--ds-bg-elevated-opaque'], ['--t1', '--ds-text-primary'], ['--t2', '--ds-text-secondary'], ['--t3', '--ds-text-muted'], ['--hover', '--ds-bg-hover'], ['--control-active', '--ds-bg-selected'], ['--ui-focus', '--ds-focus'], ['--ui-border-control', '--ds-border-control'], ['--ds-bg-dock', '--ds-bg-primary'], ['--ds-settings-rail-bg', '--ds-bg-sidebar'], ['--ui-shadow-popover', '--ds-shadow-popover'], ['--ds-shadow-model-menu', '--ds-shadow-popover'], ['--ui-backdrop', '--ds-modal-veil'], ['--ui-user-surface', '--ds-message-surface']];
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      for (const [alias, owner] of pairs) assert.equal(resolve(alias), resolve(owner), `${theme}: ${alias}`);
      for (const role of ['--ds-bg-primary', '--ds-bg-sidebar', '--ds-bg-dock', '--ds-bg-secondary', '--ds-bg-elevated-opaque']) rgb(resolve(role));
      assert.equal(resolve('--ds-bg-titlebar'), resolve('--ds-bg-primary'), 'CSS titlebar is the canvas; the native window has a separate palette');
      assert.equal(resolve('--ds-bg-sidebar-image'), resolve('--ds-surface-grain'));
      assert.equal(resolve('--ds-surface-grain-size'), '256px 256px');
      assert.match(resolve('--ds-surface-grain'), /data:image\/svg\+xml,[^\n]+numOctaves='4'[^\n]+opacity='\.035'/);
    }
  });
  check('completed Markdown task mark contrasts with its neutral tile in both themes', () => {
    const css = read('styles.css');
    assert.match(cssRule(css, '.msg-body .md-task.on'), /background:\s*var\(--t2\)/);
    assert.match(cssRule(css, '.msg-body .md-task.on::after'), /border:\s*solid var\(--ds-bg-primary\)/);
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      const ratio = contrast(rgb(resolve('--ds-bg-primary')), rgb(resolve('--t2')));
      assert.ok(ratio >= 3, `${theme}: checkmark ${ratio}:1`);
    }
  });
  check('pinned Web root and actual scoped sidebar keep distinct exact theme roles', () => {
    const zinc25 = 'oklch(99.2% 0 0)', zinc50 = 'oklch(98.5% 0 none)', zinc100 = 'oklch(96.7% 0.001 286.375)';
    const zinc200 = 'oklch(92% 0.004 286.32)', zinc300 = 'oklch(87.1% 0.006 286.286)';
    const zinc500 = 'oklch(55.2% 0.016 285.938)', zinc900 = 'oklch(21% 0.006 285.885)';
    const neutral100 = 'oklch(97% 0 none)', neutral950 = 'oklch(14.5% 0 none)';
    const raised = `color-mix(in srgb, ${neutral950} 97%, white)`;
    const expected = [ // dark, light — no rounded RGB substitutes for the Tailwind colors
      ['--ds-bg-primary', '#000', zinc25], ['--ds-surface-card', raised, 'white'],
      ['--ds-bg-elevated-opaque', raised, 'white'], ['--ds-bg-composer', raised, 'white'],
      ['--ds-raised', raised, 'color-mix(in srgb, white 20%, transparent)'],
      ['--ds-text-primary', neutral100, zinc900], ['--ds-text-secondary', neutral100, 'oklch(27.4% 0.006 286.033)'],
      ['--ds-text-muted', 'oklch(70.8% 0 none)', zinc500], ['--ds-border-default', 'rgb(255 255 255 / 8%)', zinc200],
      ['--ds-border-input', 'rgb(255 255 255 / 11%)', zinc300], ['--ds-bg-hover', 'rgb(255 255 255 / 4%)', zinc100],
      ['--ds-bg-muted', 'rgb(255 255 255 / 3%)', zinc50], ['--ds-accent', 'oklch(0.571 0.21 264)', 'oklch(0.488 0.217 264)'],
      ['--ui-on-primary', 'white', 'white'], ['--ds-message-surface', `color-mix(in srgb, ${neutral950} 92%, white)`, `color-mix(in srgb, ${zinc200} 55%, ${zinc100})`],
      ['--ds-bg-sidebar', '#000', zinc50], ['--ds-text-sidebar', '#f1f3f7', zinc900],
      ['--ds-text-sidebar-muted', '#a3a3a3', zinc500], ['--ds-text-sidebar-metadata', '#8f8f8f', zinc500],
      ['--ds-bg-sidebar-control', '#0a0a0a', zinc100], ['--ds-bg-sidebar-hover', 'color-mix(in srgb, #f1f3f7 8%, transparent)', zinc25],
      ['--ds-bg-sidebar-active', 'color-mix(in srgb, #f1f3f7 11%, transparent)', 'white'],
      ['--ds-bg-sidebar-selected', 'color-mix(in srgb, #f1f3f7 7%, transparent)', 'white'],
      ['--ds-border-sidebar', 'rgb(255 255 255 / 8%)', zinc200], ['--ds-border-sidebar-input', 'rgb(255 255 255 / 18%)', zinc300],
      ['--ds-border-dialog', 'rgb(255 255 255 / 8%)', `color-mix(in srgb, ${zinc900} 10%, transparent)`],
      ['--ds-border-popover', `color-mix(in srgb, ${neutral100} 10%, transparent)`, `color-mix(in srgb, ${zinc900} 10%, transparent)`],
      ['--ds-border-composer', 'rgb(255 255 255 / 5%)', 'rgb(0 0 0 / 8%)'],
      ['--ds-shadow-dialog', 'inset 0 1px rgb(255 255 255 / 4%), 0 24px 72px -20px rgb(0 0 0 / 90%)', '0 24px 64px -24px rgb(0 0 0 / 65%)'],
      ['--ds-shadow-popover', '0 18px 44px -18px rgb(0 0 0 / 80%)', '0 16px 40px -18px rgb(0 0 0 / 55%)'],
      ['--ds-shadow-composer', 'none', '0 1px 2px rgb(0 0 0 / 5%)'],
    ];
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      for (const [token, dark, light] of expected) assert.equal(resolve(token), theme === 'dark' ? dark : light, `${theme}: ${token}`);
      assert.equal(resolve('--ds-focus'), resolve('--ds-accent'));
      assert.equal(resolve('--ds-placeholder-ink'), resolve('--ds-text-muted'));
    }
  });
  check('solid sidebar AA on its own canvas, controls and row states', () => {
    const aa = aaMatrix();
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      const sidebar = rgb(resolve('--ds-bg-sidebar'));
      if (theme === 'dark') {
        for (const role of ['muted', 'metadata']) assert.equal(resolve(`--ds-text-sidebar-control-${role}`), resolve(`--ds-text-sidebar-${role}`));
      }
      for (const state of ['normal', 'control', 'hover', 'active', 'selected']) {
        const bg = state === 'normal' ? sidebar : paint(rgba(resolve(`--ds-bg-sidebar-${state}`)), sidebar);
        // Keep all three text roles on every background. Filled controls have
        // their own secondary inks; ordinary rows still use the sidebar palette.
        const secondary = state === 'control' ? '--ds-text-sidebar-control' : '--ds-text-sidebar';
        for (const role of ['--ds-text-sidebar', `${secondary}-muted`, `${secondary}-metadata`]) {
          aa.test(`${theme} sidebar`, rgb(resolve(role)), bg, 4.5, `${theme} sidebar ${state} ${role}`);
        }
      }
    }
    aa.finish();
  });
  check('each real CSS material recipe has the pinned tint, alpha and saturation including 100%', () => {
    const baseTokens = { dropdown: '--ds-bg-elevated-opaque', dialog: '--ds-bg-primary', surface: '--ds-bg-primary', composer: '--ds-bg-composer' };
    for (const theme of ['dark', 'light']) {
      assert.equal(themeTokens(theme).resolve('--ds-glass-opacity'), '80%');
      for (const kind of glassKinds) {
        let previous = 0;
        for (const p of [40, 41, 60, 80, 99, 100]) {
          const { resolve } = materialTokens(theme, kind, p);
          const fill = rgba(resolve('--ds-material-background'));
          const expected = kind === 'dropdown' ? .18 + .82 * p / 100 : p / 100;
          assert.ok(Math.abs(fill.alpha - expected) < 1e-10, `${theme} ${kind} p=${p}: ${fill.alpha}, wanted ${expected}`);
          assert.ok(fill.alpha > previous, `${theme} ${kind}: slider values must stay distinguishable`);
          previous = fill.alpha;
          const base = rgb(resolve(baseTokens[kind]));
          assert.ok(fill.color.every((n, i) => Math.abs(n - base[i]) < 1e-6), `${theme} ${kind} p=${p}: preserve base color even when translucent`);
          const blur = p === 100 ? 0 : theme === 'dark' ? 16 : 12;
          assert.equal(resolve('--ds-material-filter'), `blur(${blur}px) saturate(${theme === 'dark' ? 1.08 : 1.14})`);
          assert.equal(resolve('--ds-dialog-backdrop-filter'), 'blur(4px)', 'Scrim is independent of the material slider');
          assert.equal(resolve('--ds-modal-veil'), `color-mix(in srgb, ${resolve('--ds-bg-primary')} ${theme === 'dark' ? 64 : 60}%, transparent)`);
        }
      }
    }
  });
  check('composer popovers match the input material, including its solid fallbacks', () => {
    const edge = cssRule(material, '[data-material="glass"][data-material-kind="composer"]');
    assert.match(edge, /border-color:\s*var\(--ds-border-composer\)/);
    assert.match(edge, /box-shadow:\s*var\(--ds-shadow-composer\)/);
    for (const theme of ['dark', 'light']) for (const p of [40, 80, 100]) for (const mode of [{}, unsupported, reduced, forced]) {
      const field = materialTokens(theme, 'composer', p, mode), panel = materialTokens(theme, 'composer-popup', p, mode);
      for (const token of ['--ds-material-background', '--ds-material-filter']) {
        assert.equal(panel.resolve(token), field.resolve(token), `${theme} ${p}% ${mode.media || 'normal'} ${token}`);
      }
    }
  });
  check('sidebar and sticky project headers remain opaque; in-flow search is not a floating material', () => {
    const shell = read('app-shell.css');
    assert.match(cssRule(shell, '.project-sidebar:not(.settings-mode)'), /background(?:-color)?:\s*var\(--ds-bg-sidebar\)/);
    assert.match(shell, /position:\s*sticky;[^}]*background(?:-color)?:\s*var\(--ds-bg-sidebar\)/);
    assert.doesNotMatch(shell, /backdrop-filter\s*:/);
    assert.doesNotMatch(read('sidebar-search.js'), /dataset\.material\s*=\s*['"]glass/);
    assert.doesNotMatch(read('session-search.js'), /dataset\.material\s*=\s*['"]glass/);
    assert.match(read('index.html'), /class="composer-box ds-composer-field"/);
    assert.match(read('runtime-conversation.js'), /rtc-composer ds-composer-field/);
  });
  check('actual owner CSS consumes shared background; provider child does not hide its card', () => {
    const contracts = [
      ['styles.css', '.modal-card'], ['styles.css', '.pop'], ['styles.css', '.action-menu'],
      ['styles.css', '.ui-tooltip'], ['styles.css', '.ui-usage-pop'],
      ['runtime-conversation.css', '.rtc-composer'], ['styles.css', '.pop'],
      ['ui3-composer.css', '#chatComposer .composer-box'], ['ui3-inline-commands.css', '.ui3-inline-menu'],
      ['environment-setup.css', '.modal-card.environment-wizard'],
      ['provider-management.css', '#modal .modal-card.pm-dialog-card'], ['provider-management.css', '#modal .modal-card.pm-account-dialog']
    ];
    for (const [file, selector] of contracts) assert.match(cssRule(read(file), selector), /background:\s*var\(--ds-material-background,/);
    assert.match(cssRule(read('provider-management.css'), '.pm-dialog'), /background:\s*transparent/);
    assert.doesNotMatch(cssRule(read('ui4-approval.css'), '.modal-card[data-surface="approval"]'), /\bbackground(?:-color)?\s*:/);
    // The model/tip popover is the shared .pop itself. Check its real paint
    // owner, and that a later model rule cannot mask that material again.
    const modelCss = read('ui3-model.css');
    for (const selector of ['#composerPopover.model-mode,#composerPopover.tip-mode', '#composerPopover.model-mode']) {
      assert.doesNotMatch(cssRule(modelCss, selector), /(?:^|[;\s])(?:background(?:-color)?|(?:-webkit-)?backdrop-filter|box-shadow)\s*:/);
    }
    // Sample the actual small-text ink over its selected tile on the app canvas.
    for (const [selector, tile] of [['.model-rail-count', '--ds-bg-active'], ['.pop.model-mode .ui3-model-item .pi-sub', '--ds-bg-hover']]) {
      const ink = cssRule(modelCss, selector).match(/\bcolor:\s*var\((--[\w-]+)\)/)[1];
      for (const theme of ['light', 'dark']) {
        const { resolve } = themeTokens(theme, 80);
        const menu = paint(materialFill(theme, 'composer-popup', 80), rgb(resolve('--ds-bg-primary')));
        assert.ok(contrast(rgb(resolve(ink)), paint(rgba(resolve(tile)), menu)) >= 4.5, `${theme} selected ${selector}`);
      }
    }
    const veil = cssRule(read('styles.css'), '.modal::before');
    assert.match(veil, /background:\s*var\(--ds-modal-veil\)/);
    assert.match(veil, /-webkit-backdrop-filter:\s*var\(--ds-dialog-backdrop-filter\)/);
    assert.match(veil, /(?:^|[;\s])backdrop-filter:\s*var\(--ds-dialog-backdrop-filter\)/);
    assert.match(read('ui/primitives.css'), /\.ds-picker-menu[\s\S]*background:\s*var\(--ds-material-background,/);
    assert.match(read('styles.css'), /\.settings-theme-menu-anchored,\s*\.settings-font-menu-anchored\s*\{[^}]*background:\s*var\(--ds-material-background,/);
    assert.match(cssRule(read('styles.css'), '.action-menu-item:focus-visible'), /outline:\s*2px solid var\(--ds-focus\)/);
  });
  check('all independent common floating owners opt into material explicitly', () => {
    for (const file of ['ui/action-menu.js', 'ui/anchored-menu.js', 'ui/popover.js', 'ui/modal.js', 'ui/inline-command-menu.js', 'ui/tooltip.js', 'ui/usage-popover.js']) {
      assert.match(read(file), /dataset\.material\s*=\s*['"]glass['"]/, file);
    }
    assert.match(read('runtime-picker.js'), /import \{ renderModelPicker,.*\} from '.\/ui3-model-picker.js'/, 'Runtime delegates to the shared material owner');
  });
  {
    const f = dom('ui/action-menu.js'); const w = f.window;
    check('action menu retains body portal, keyboard action and cleanup', () => {
      let clicked = 0;
      const anchor = w.document.getElementById('anchor');
      w.openActionMenu(anchor, [{ label: 'Choose', onClick() { clicked++; } }]);
      const menu = w.document.getElementById('actionMenu');
      assert.equal(menu.dataset.material, 'glass');
      assert.equal(menu.dataset.materialKind ?? 'dropdown', 'dropdown');
      assert.equal(menu.parentElement, w.document.body);
      const item = menu.querySelector('[role="menuitem"]'); item.focus();
      item.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      assert.equal(clicked, 1);
      assert.equal(w.document.getElementById('actionMenu'), null);
    });
    f.window.close();
  }
  {
    const f = dom('ui/anchored-menu.js'); const w = f.window;
    check('settings picker is an independent body-portaled owner, even from a glass dialog', () => {
      const anchor = w.document.getElementById('anchor');
      const parent = w.document.createElement('section'); parent.dataset.material = 'glass'; w.document.body.append(parent); parent.append(anchor);
      anchor.getBoundingClientRect = () => ({ top: 100, bottom: 130, left: 100, right: 200 });
      const menu = w.createAnchoredMenu({ anchor, className: 'fixture-picker', build(element) { element.innerHTML = '<button>Option</button>'; } });
      assert.equal(menu.open(), true);
      const panel = w.document.querySelector('.fixture-picker');
      assert.equal(panel.dataset.material, 'glass');
      assert.equal(panel.parentElement, w.document.body);
      menu.destroy();
      assert.equal(panel.isConnected, false);
    });
    f.window.close();
  }
  {
    const f = dom('runtime-picker.js'); const w = f.window;
    check('Runtime reuses the shared composer material without replacing owner-scoped model callbacks', () => {
      const models = [{ providerId: 'fixture', modelId: 'a', name: 'A' }, { providerId: 'fixture', modelId: 'b', name: 'B' }];
      let changes = 0, selected, catalogValid = true;
      const picker = w.createRuntimeModelPicker({
        getState: () => ({ models, current: models[0], levels: [], pending: false, available: true, catalogValid }),
        scope: () => 'owner-a', onSelect: choice => { changes++; selected = choice; }, onSelectThinking: () => {},
      });
      w.document.body.append(picker.button); picker.sync(); picker.button.click();
      const panel = w.document.getElementById('composerPopover');
      assert.equal(panel.dataset.material, 'glass');
      assert.equal(panel.dataset.materialKind, 'composer');
      panel.querySelector('[data-section="provider:fixture"]').click();
      panel.querySelector('[data-model-id="b"]').click();
      assert.equal(selected.modelId, 'b');
      assert.equal(changes, 1);
      assert.equal(panel.hidden, false);
      catalogValid = false;
      panel.querySelector('[data-model-id="b"]').click();
      assert.equal(changes, 1, 'invalidated catalogue rejects the retained model action');
      picker.dispose();
      assert.equal(panel.hidden, true);
      assert.equal(panel.isConnected, true, 'shared shell survives adapter disposal');
    });
    f.window.close();
  }
  {
    const f = dom('ui/modal.js', read('index.html')); const w = f.window;
    check('modal marks actual card, help avoids a second filter, close removes owner state', () => {
      w.openModal(card => { const help = w.document.createElement('button'); help.id = 'fixtureHelp'; help.setAttribute('aria-label', 'Help'); card.append(help); });
      const card = w.document.getElementById('modalCard');
      assert.equal(card.dataset.material, 'glass');
      assert.equal(card.dataset.materialKind, 'dialog');
      assert.equal(card.getAttribute('aria-modal'), 'true');
      w.toggleHelpPop(w.document.getElementById('fixtureHelp'), 'Explanation');
      assert.equal(w.pop.dataset.material, 'solid');
      assert.equal(w.pop.parentElement, card);
      assert.equal(w.pop.classList.contains('help-inline'), true, 'No native Popover API: keep a readable in-flow disclosure');
      assert.equal(w.pop.hasAttribute('popover'), false, 'Unsupported engine must not add an attribute that hides the description');
      assert.equal(w.pop.style.left, '');
      assert.equal(w.pop.style.top, '');
      assert.equal(w.pop.style.maxWidth, 'min(280px, 100%)');
      w.closeModal();
      assert.equal(card.hasAttribute('data-material'), false);
      assert.equal(card.hasAttribute('data-material-kind'), false);
      assert.equal(w.pop.hidden, true);
      const anchor = w.document.createElement('button'); w.document.body.append(anchor);
      w.openPop(anchor, { model: true });
      assert.equal(w.pop.matches('#composerPopover.pop.model-mode'), true, 'The model dropdown is painted by the shared .pop rule');
      assert.equal(w.pop.dataset.material, 'glass');
      assert.equal(w.pop.parentElement, w.document.body);
      assert.equal(w.pop.dataset.materialKind, 'composer');
      w.openPop(anchor, { tip: true });
      assert.ok(w.pop.matches('.tip-mode[data-material-kind="composer"][role="tooltip"]'));
      w.openPop(anchor);
      assert.equal(w.pop.dataset.materialKind, undefined, 'an ordinary menu does not inherit the input material');
      w.openPop(anchor, { model: true });
      w.closePop();
      assert.equal(w.pop.dataset.materialKind, undefined);
    });
    const pending = w.confirmModal({ title: 'Fixture confirmation', message: 'No operation will run.' });
    check('confirm is a separate material card and disposal does not leak its marker', () => {
      const card = w.document.getElementById('confirmCard');
      assert.equal(card.dataset.material, 'glass');
      assert.equal(card.dataset.materialKind, 'dialog');
      w.dismissConfirm();
      assert.equal(card.hasAttribute('data-material'), false);
      assert.equal(card.hasAttribute('data-material-kind'), false);
    });
    if (!w.document.getElementById('confirmLayer').hidden) w.dismissConfirm(); // also settle the fixture after a failed owner assertion
    assert.equal(await pending, false);
    f.window.close();
  }

  {
    const f = dom('ui/modal.js', read('index.html')); const w = f.window;
    let promoted = false; let shows = 0; let hides = 0;
    // API/lifetime contract only; real Electron proves top-layer positioning.
    w.pop.showPopover = () => {
      assert.equal(w.pop.getAttribute('popover'), 'manual');
      assert.equal(w.pop.hidden, false);
      assert.equal(w.pop.parentElement.getAttribute('aria-modal'), 'true');
      promoted = true; shows++;
    };
    w.pop.hidePopover = () => {
      assert.equal(promoted, true);
      assert.equal(w.pop.hidden, false, 'Exit top layer before hiding');
      assert.equal(w.pop.parentElement.getAttribute('aria-modal'), 'true', 'Exit top layer before reparenting');
      promoted = false; hides++;
    };
    let help;
    check('modal help uses manual top layer without changing ARIA ownership, focus or ordinary menus', () => {
      w.openModal(card => {
        help = w.document.createElement('button'); help.setAttribute('aria-label', 'Fixture help');
        const next = w.document.createElement('button'); next.id = 'helpNext'; card.append(help, next);
      });
      const card = w.document.getElementById('modalCard');
      w.toggleHelpPop(help, 'A readable explanation');
      assert.equal(promoted, true);
      assert.equal(w.pop.parentElement, card);
      assert.equal(w.pop.dataset.material, 'solid');
      assert.equal(w.pop.getAttribute('role'), 'region');
      assert.equal(w.pop.classList.contains('help-inline'), false);
      assert.equal(help.getAttribute('aria-describedby'), 'settingsHelpPopoverText');
      assert.equal(w.document.activeElement, help);
      const escape = new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      help.dispatchEvent(escape);
      assert.equal(escape.defaultPrevented, true);
      assert.equal(promoted, false);
      assert.equal(w.pop.hidden, true);
      assert.equal(w.pop.hasAttribute('popover'), false);
      assert.equal(help.hasAttribute('aria-describedby'), false);
      assert.equal(w.document.getElementById('modal').hidden, false, 'Escape closes help, not its dialog');
      assert.equal(w.document.activeElement, help);
      w.toggleHelpPop(help, 'Switch to a regular menu');
      const anchor = w.document.createElement('button'); w.document.body.append(anchor);
      w.openPop(anchor, { model: true });
      assert.equal(promoted, false);
      assert.equal(w.pop.hasAttribute('popover'), false);
      assert.equal(w.pop.parentElement, w.document.body);
      assert.equal(w.pop.dataset.material, 'glass');
      assert.equal(help.hasAttribute('aria-describedby'), false);
      w.closePop();
      w.toggleHelpPop(help, 'Close on focus change');
      w.document.getElementById('helpNext').focus();
      assert.equal(promoted, false);
      assert.equal(w.pop.hidden, true);
      help.focus(); w.toggleHelpPop(help, 'Close with dialog');
      w.closeModal();
      assert.equal(promoted, false);
      assert.equal(w.pop.parentElement, w.document.body);
      assert.equal(w.pop.hidden, true);
      assert.equal(shows, 4);
      assert.equal(hides, shows);
    });
    let pending;
    check('independent confirm supersedes lower help and releases its own top-layer help before clearing the card', () => {
      w.openModal(card => { help = w.document.createElement('button'); help.setAttribute('aria-label', 'Lower help'); card.append(help); });
      w.toggleHelpPop(help, 'Lower dialog explanation');
      pending = w.confirmModal({ title: 'Fixture', message: 'No operation will run.' });
      assert.equal(promoted, false);
      assert.equal(w.pop.hidden, true);
      assert.equal(w.document.getElementById('modal').hidden, false);
      const card = w.document.getElementById('confirmCard');
      const confirmHelp = w.document.createElement('button'); confirmHelp.setAttribute('aria-label', 'Confirm help'); card.append(confirmHelp);
      confirmHelp.focus(); w.toggleHelpPop(confirmHelp, 'Confirmation explanation');
      assert.equal(promoted, true);
      assert.equal(w.pop.parentElement, card);
      w.dismissConfirm();
      assert.equal(promoted, false);
      assert.equal(w.pop.hidden, true);
      assert.equal(w.pop.parentElement, w.document.body);
      assert.equal(w.pop.hasAttribute('popover'), false);
      assert.equal(confirmHelp.hasAttribute('aria-describedby'), false);
      assert.equal(hides, shows);
      w.closeModal();
    });
    if (!w.document.getElementById('confirmLayer').hidden) w.dismissConfirm(); // also settle the fixture after a failed owner assertion
    assert.equal(await pending, false);
    f.window.close();
  }

  check('an 8-bit sRGB observation never overrides a failing CSS recipe', () => {
    assert.equal(contrast([255, 255, 255], [0, 0, 0]), 21);
    // Adjacent sRGB grays straddle 4.5:1; both ratios round to 4.5 at one decimal.
    assert.ok(contrast([118, 118, 118], [255, 255, 255]) >= 4.5);
    assert.ok(contrast([119, 119, 119], [255, 255, 255]) < 4.5);
    const ink = [160.69, 160.69, 160.69], background = [56.36, 56.36, 56.36];
    assert.ok(contrast(ink, background) < 4.5, 'do not round away a recipe failure');
    assert.ok(Math.abs(srgb8Contrast(ink, background) - 4.538439197248308) < 1e-9);
  });
  check('menu and composer consumers meet AA on the application canvas at every opacity', () => {
    const aa = aaMatrix(), css = read('styles.css'), composerCss = read('ui3-composer.css');
    assert.match(cssRule(css, '.action-menu-item'), /color:\s*var\(--t1\)/);
    assert.match(cssRule(css, '.action-menu-note'), /color:\s*var\(--t3\)/);
    assert.match(cssRule(css, '.action-menu-item:hover,.action-menu-item:focus-visible'), /background:\s*var\(--hover\)/);
    assert.match(cssRule(css, '.action-menu-item.danger:hover,.action-menu-item.danger:focus-visible'), /background:\s*var\(--ui-danger-surface\)/);
    assert.match(cssRule(composerCss, '#chatComposer #input::placeholder'), /color:\s*var\(--ds-placeholder-ink\b/);
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme), canvas = rgb(resolve('--ds-bg-primary'));
      for (const p of opacities) {
        const menu = paint(materialFill(theme, 'dropdown', p), canvas);
        const hover = paint(rgba(resolve('--hover')), menu);
        const dangerHover = paint(rgba(resolve('--ui-danger-surface')), menu);
        const field = paint(materialFill(theme, 'composer', p), canvas);
        for (const [role, token, bg, threshold] of [
          ['menu item', '--t1', menu, 4.5], ['menu item hover', '--t1', hover, 4.5],
          ['menu note', '--t3', menu, 4.5], ['menu focus', '--ds-focus', hover, 3],
          ['danger item', '--ds-button-danger-ink', menu, 4.5], ['danger hover', '--ds-button-danger-ink', dangerHover, 4.5],
          ['danger focus', '--ds-focus', dangerHover, 3], ['placeholder', '--ds-placeholder-ink', field, 4.5],
          ['composer warning', '--ds-text-warning', field, 4.5],
        ]) aa.test(role, rgb(resolve(token)), bg, threshold, `${theme} ${p}% ${role} on canvas`);
      }
    }
    aa.finish();
  });
  check('glass recipe stress: all text roles and focus at 40/60/80/100 over white AND black', () => {
    const aa = aaMatrix({ stress: true });
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      const text = ['--ds-text-primary', '--ds-text-secondary', '--ds-text-muted', '--ds-text-faint'].map(role => [role, rgb(resolve(role))]);
      const focus = rgb(resolve('--ds-focus'));
      const scrim = rgba(resolve('--ds-modal-veil'));
      const states = [['hover', '--ds-bg-hover'], ['selected', '--ds-bg-selected'], ['pressed', '--ds-bg-active']].map(([s, token]) => [s, rgba(resolve(token))]);
      // Recipe stress matrix, not a count of distinct failing UI elements. In
      // particular, the generic surface kind need not have a mounted consumer.
      for (const kind of glassKinds) for (const p of opacities) for (const behind of documents) {
        // A uniform black/white document is unchanged by blur or saturation.
        // The dialog alone has a scrim; interactive fills composite over the
        // actual material rather than being incorrectly treated as opaque.
        const painted = paint(materialFill(theme, kind, p), kind === 'dialog' ? paint(scrim, behind) : behind);
        for (const [state, background] of [['normal', painted], ...states.map(([s, fill]) => [s, paint(fill, painted)])]) {
          const at = `${theme} ${kind} ${p}% over ${behind[0] === 255 ? 'white' : 'black'} ${state}`;
          for (const [role, ink] of text) aa.test(`${kind} text`, ink, background, 4.5, `${at} ${role}`);
          aa.test(`${kind} focus`, focus, background, 3, at);
        }
      }
    }
    aa.finish();
  });
  check('destructive ink wiring and glass recipe stress over every danger tint', () => {
    const css = read('styles.css');
    assert.match(cssRule(css, '.action-menu-item.danger'), /color:\s*var\(--ds-button-danger-ink\)/);
    assert.match(cssRule(css, '.action-menu-item.danger:hover,.action-menu-item.danger:focus-visible'), /color:\s*var\(--ds-button-danger-ink\)/);
    assert.match(cssRule(css, '.action-menu-item.danger:hover .action-menu-ic,.action-menu-item.danger:focus-visible .action-menu-ic'), /color:\s*var\(--ds-button-danger-ink\)/);
    const aa = aaMatrix({ stress: true });
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      assert.match(resolve('--ds-button-danger-ink'), /^color-mix\(in srgb,/, 'Use the actual shared sRGB ink');
      const ink = rgb(resolve('--ds-button-danger-ink'));
      const tints = [rgba('transparent'), ...['--ds-button-danger-bg', '--ds-button-danger-bg-hover', '--ds-button-danger-bg-active'].map(token => rgba(resolve(token)))];
      assert.deepEqual(tints.map(fill => fill.alpha), [0, .1, .16, .22], 'Retain the complete danger state matrix');
      for (const kind of ['dropdown', 'composer']) for (const p of opacities) for (const behind of documents) {
        const glass = paint(materialFill(theme, kind, p), behind);
        for (const tint of tints) aa.test(`${kind} danger`, ink, paint(tint, glass), 4.5, `${theme} ${kind} ${p}% over ${behind[0]}, tint=${tint.alpha}`);
      }
    }
    aa.finish();
  });
  check('glass status consumers use readable foreground roles, leaving tint and border hues separate', () => {
    const contracts = [
      ['environment-setup.css', '.env-callout.is-error', '--ds-text-danger'],
      ['environment-setup.css', '.env-install-error', '--ds-text-danger'],
      ['environment-setup.css', '.env-status.is-ok', '--ds-text-success'],
      ['environment-setup.css', '.env-status.is-warn', '--ds-text-warning'],
      ['environment-setup.css', '.env-install-status.is-ok', '--ds-text-success'],
      ['environment-setup.css', '.env-install-status.is-warn', '--ds-text-warning'],
      ['provider-management.css', '.pm-field-error', '--ds-text-danger'],
      ['provider-management.css', '.pm-status-banner.is-error', '--ds-text-danger'],
      ['provider-management.css', '.pm-status-banner.is-success', '--ds-text-success'],
      ['provider-management.css', '.pm-row-menu-item.is-danger', '--ds-text-danger'],
      ['provider-management.css', '.pm-service-connected', '--ds-text-success'],
      ['provider-management.css', '.pm-service-soon', '--ds-text-warning'],
      ['provider-management.css', '.pm-account-status.is-error', '--ds-text-danger'],
      ['provider-management/oauth-login.css', '.pm-oauth-status[data-state="error"]', '--ds-text-danger'],
      ['ui4-approval.css', '.modal-card[data-surface="approval"] .ui4-confirm-status[data-state="error"]', '--ui-text-danger'],
      ['runtime-conversation.css', '.rtc-composer .rtc-draft-notice', '--ds-text-warning'],
      ['styles.css', '.appearance-status.is-error', '--ds-text-danger'],
      ['styles.css', '.appearance-status.is-warning', '--ds-text-warning'],
      ['styles.css', '.tip-warn', '--ds-text-warning'],
    ];
    for (const [file, selector, role] of contracts) assert.ok(cssRule(read(file), selector).includes(`color:var(${role})`) || cssRule(read(file), selector).includes(`color: var(${role})`), `${file} ${selector} must use ${role}`);
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      assert.equal(resolve('--ui-text-danger'), resolve('--ds-text-danger'), `${theme}: approval's UI-1 bridge preserves the same readable foreground owner`);
    }
    for (const file of ['environment-setup.css', 'provider-management.css', 'provider-management/oauth-login.css', 'ui4-approval.css']) {
      assert.doesNotMatch(read(file), /(?:^|[;{\s])color:\s*var\(--(?:err|warn|ui-danger|ui-success|ui-warning|ds-error|ds-success|ds-warning)\)/m, `${file}: raw status hues are not readable text roles`);
    }
    assert.match(cssRule(read('environment-setup.css'), '.env-callout.is-error'), /background:\s*var\(--ui-danger-surface\)/);
    assert.match(cssRule(read('provider-management.css'), '.pm-status-banner.is-error'), /border-color:\s*var\(--ui-danger-border\)/);
    assert.match(cssRule(read('provider-management.css'), '.pm-row-menu'), /background:\s*var\(--ds-bg-elevated-opaque,\s*var\(--ds-bg-secondary\)\)/, 'Provider row menu remains its own opaque owner, not a fictitious glass child');
  });
  check('status AA follows actual modal scrim, transparent tile and separate opaque menu owners', () => {
    const aa = aaMatrix(), stress = aaMatrix({ stress: true });
    for (const theme of ['dark', 'light']) {
      const { resolve } = themeTokens(theme);
      const inkFor = role => {
        assert.match(resolve(role), /^color-mix\(in srgb,/, `Actual readable recipe: ${role}`);
        return rgb(resolve(role));
      };
      const scrim = rgba(resolve('--ds-modal-veil'));
      assert.equal(scrim.alpha, theme === 'dark' ? .64 : .60, 'Use the separate modal scrim');
      const opaque = rgb(resolve('--ds-bg-elevated-opaque'));
      const tile = rgba(resolve('--ds-tile'));
      const statuses = [
        ['--ds-text-danger', '--ui-danger-surface'], ['--ds-text-danger', '--ds-error-surface'],
        ['--ds-text-warning', '--ds-warning-surface'], ['--ds-text-warning', '--ds-badge-warning-bg'],
        ['--ds-text-success', '--ui-success-surface'], ['--ds-text-success', '--ds-success-surface'],
      ].map(([role, background]) => ({ role, background, ink: inkFor(role), fill: rgba(resolve(background)) }));
      for (const p of opacities) for (const behind of documents) {
        const card = paint(materialFill(theme, 'dialog', p), paint(scrim, behind));
        for (const status of statuses) for (const hasTile of [false, true]) for (const hasTint of [false, true]) {
          const base = hasTile ? paint(tile, card) : card;
          aa.test('modal status', status.ink, hasTint ? paint(status.fill, base) : base, 4.5,
            `${theme} modal ${p}% over ${behind[0]} ${status.role}, tile=${hasTile}, tint=${hasTint ? status.background : 'none'}`);
        }
        const composer = paint(materialFill(theme, 'composer', p), behind);
        stress.test('composer warning', inkFor('--ds-text-warning'), composer, 4.5, `${theme} composer ${p}% over ${behind[0]} warning`);
      }
      const menuInk = inkFor('--ds-text-danger'), menuFill = rgba(resolve('--ui-danger-surface'));
      for (const hover of [false, true]) aa.test('opaque provider menu', menuInk, hover ? paint(menuFill, opaque) : opaque, 4.5, `${theme} menu hover=${hover}`);
    }
    stress.finish();
    aa.finish();
  });
  sheetDocument.defaultView.close();
  console.log(`surface-materials: ${groups - failedGroups}/${groups} groups, ${assertions - failedAssertions}/${assertions} required assertions passed (${failedAssertions} failed); glass stress: ${belowStressTarget}/${stressSamples} below target (non-blocking).`);
})().catch(error => { console.error(error); process.exitCode = 1; });
