/* Blocking head script: resolve presentation before stylesheets/first paint. */
(() => {
  const initial = window.piGuiDesktop?.theme?.snapshot?.() || window.piGuiDesktop?.theme?.initial;
  let preference = initial?.preference;
  if (!['dark', 'light', 'system'].includes(preference)) {
    try { preference = localStorage.getItem('pi-gui.theme.v1'); } catch { /* Storage may be disabled. */ }
  }
  if (!['dark', 'light', 'system'].includes(preference)) preference = 'dark';
  const resolved = initial?.resolved === 'light' || initial?.resolved === 'dark' ? initial.resolved
    : preference === 'system' ? window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' : preference;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePreference = preference;

  /* Presentation boot contract, mirrored by ui/sidebar-layout.js and
   * surface-preferences.js. This blocking script cannot import ES modules;
   * tests/presentation-init.cjs checks normalization parity. Restoration is
   * read-only: viewport clamping must not replace a saved desktop preference. */
  // Keep the first paint in sync until app.js takes over visibility and ARIA.
  try {
    if (localStorage.getItem('pi-gui.sidebar-collapsed.v1') === 'true') {
      document.documentElement.dataset.initialSidebarCollapsed = 'true';
    }
  } catch { /* A missing or unreadable preference starts expanded. */ }
  let savedWidth = null;
  try { savedWidth = localStorage.getItem('pi-gui.sidebar-width.v1'); } catch { /* Use default. */ }
  const widthNumber = typeof savedWidth === 'string' && savedWidth.trim() ? Number(savedWidth) : NaN;
  const preferredWidth = Number.isFinite(widthNumber) ? Math.min(480, Math.max(224, Math.round(widthNumber))) : 275;
  const viewport = Number.isFinite(window.innerWidth) ? Math.max(0, Math.floor(window.innerWidth)) : 1280;
  const effectiveWidth = viewport <= 900 ? 240 : Math.min(Math.max(224, Math.min(480, viewport - 640)), preferredWidth);
  document.documentElement.style.setProperty('--ds-sidebar-width', effectiveWidth + 'px');

  let savedOpacity = null;
  try { savedOpacity = localStorage.getItem('pi-gui.surface-opacity.v1'); } catch { /* Use default. */ }
  const opacityNumber = typeof savedOpacity === 'string' && /^-?\d+(?:\.\d+)?$/.test(savedOpacity.trim()) ? Number(savedOpacity) : NaN;
  const opacity = Number.isFinite(opacityNumber) ? Math.max(40, Math.min(100, Math.round(opacityNumber))) : 80;
  document.documentElement.style.setProperty('--ds-glass-opacity', opacity + '%');
  document.documentElement.dataset.surfaceOpacity = String(opacity);

  try {
    let fontScale = null;
    try { fontScale = localStorage.getItem('pi-gui.font-scale.v1'); } catch { /* Font restoration is independent of scale storage. */ }
    if (fontScale && Number.isFinite(Number(fontScale))) {
      const num = Math.min(150, Math.max(80, Number(fontScale)));
      const scale = Math.round(num / 5) * 5;
      document.documentElement.style.setProperty('--font-scale', (scale / 100).toFixed(2));
    }
    /* Keep these stacks in sync with public/fonts.js. v2 stores the complete
     * family list; v1 is the legacy token form kept for painless migration. */
    const defaultStack = '"Allo", "MiSans", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
    const cjkFallback = '"MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Microsoft YaHei UI", sans-serif';
    const systemStack = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
    const legacy = {
      mono: `ui-monospace, "Cascadia Code", "SF Mono", Menlo, Consolas, "Liberation Mono", "Microsoft YaHei", monospace`,
      sans: `"Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
    };
    let fontFamily = null;
    try { fontFamily = localStorage.getItem('pi-gui.font-family.v2'); } catch { /* Storage may be disabled. */ }
    if (typeof fontFamily === 'string') {
      if (!fontFamily.trim()) fontFamily = systemStack; // Historical explicit “system”.
    } else {
      try {
        const previous = localStorage.getItem('pi-gui.font-family.v1');
        fontFamily = typeof previous === 'string' ? (Object.hasOwn(legacy, previous) ? legacy[previous] : systemStack) : defaultStack;
      } catch { fontFamily = defaultStack; }
    }
    // Blocking counterpart of normalizeFontValue; parity is covered by tests.
    const clean = value => String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 512);
    fontFamily = clean(fontFamily);
    const hasCjk = /misans|pingfang sc|hiragino sans gb|microsoft yahei/i.test(fontFamily);
    const stack = !fontFamily ? defaultStack : hasCjk ? fontFamily
      : clean(`${fontFamily.replace(/,\s*(sans-serif|system-ui|ui-sans-serif)\s*$/i, '')}, ${cjkFallback}`);
    document.documentElement.style.setProperty('--font-sans', stack);
    document.documentElement.style.setProperty('--ui-font-sans', stack);
  } catch { /* Storage may be disabled. */ }

  // Separate roles never inherit a historical UI choice. Keep normalization
  // in sync with fonts.js; each storage read fails independently.
  const monoFallback = '"Cascadia Code", "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", "MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", monospace';
  const monoRoles = [
    ['pi-gui.code-font.v1', '--font-mono', '--ui-font-mono', '"OpenMono", "Cascadia Code", "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", "MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", monospace'],
    ['pi-gui.terminal-font.v1', '--font-terminal', '--ui-font-terminal', '"OpenMono Nerd", "Cascadia Code", "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", "MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", monospace']
  ];
  for (const [key, token, alias, defaultStack] of monoRoles) {
    let saved = null;
    try { saved = localStorage.getItem(key); } catch { /* Use this role's default. */ }
    const clean = typeof saved === 'string' ? saved.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 512) : '';
    const complete = /misans|pingfang sc|hiragino sans gb|microsoft yahei/i.test(clean) && /(?:^|,)\s*monospace\s*$/i.test(clean);
    const base = clean.replace(/,\s*(sans-serif|system-ui|ui-sans-serif|ui-monospace|monospace)\s*$/i, '');
    const stack = !clean ? defaultStack : complete ? clean : `${base.slice(0, 512 - monoFallback.length - 2)}, ${monoFallback}`;
    document.documentElement.style.setProperty(token, stack);
    document.documentElement.style.setProperty(alias, stack);
  }
})();
