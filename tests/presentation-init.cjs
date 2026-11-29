/* The blocking head script deliberately cannot import modules. Verify its
 * read-only restoration contract against both local presentation owners. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');
const pub = path.resolve(__dirname, '../public');
const init = fs.readFileSync(path.join(pub, 'theme-init.js'), 'utf8');
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(' ok ' + name); }
  catch (error) { failed++; console.error(' FAIL ' + name + ': ' + error.message); }
}
function boot(values = {}, { width = 1320, refused = [] } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://presentation.fixture', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  let writes = 0;
  const store = {
    getItem(key) {
      if (refused.includes(key) || refused.includes('*')) throw new Error('fixture read refused');
      return Object.hasOwn(values, key) ? values[key] : null;
    },
    setItem() { writes++; throw new Error('boot must not write'); },
    removeItem() { writes++; throw new Error('boot must not remove'); },
  };
  Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: store });
  dom.window.innerWidth = width;
  dom.window.matchMedia = () => ({ matches: false });
  dom.window.eval(init);
  return { dom, root: dom.window.document.documentElement, writes: () => writes };
}
(async () => {
  const sidebar = await import(pathToFileURL(path.join(pub, 'ui/sidebar-layout.js')));
  const surface = await import(pathToFileURL(path.join(pub, 'surface-preferences.js')));
  const widthKey = sidebar.SIDEBAR_WIDTH_STORAGE_KEY;
  const opacityKey = surface.SURFACE_OPACITY_KEY;
  const values = [null, '', ' ', '275', '224', '480', '101', '999', '311.5', '0', '-10', '1e3', '0xff', 'NaN', 'Infinity', 'false', '[]', '37px'];
  for (const value of values) {
    check(`sidebar boot/module normalization parity: ${JSON.stringify(value)}`, () => {
      const fixture = boot({ [widthKey]: value });
      try {
        assert.equal(fixture.root.style.getPropertyValue('--ds-sidebar-width'), sidebar.sidebarWidthForViewport(sidebar.normalizeSidebarWidth(value), 1320) + 'px');
        assert.equal(fixture.writes(), 0);
      } finally { fixture.dom.window.close(); }
    });
  }
  for (const width of [700, 899, 900, 901, 1024, 1120, 1320]) {
    check(`viewport ${width} clamps effective width without changing stored preference`, () => {
      const fixture = boot({ [widthKey]: '470' }, { width });
      try {
        assert.equal(fixture.root.style.getPropertyValue('--ds-sidebar-width'), sidebar.sidebarWidthForViewport(470, width) + 'px');
        assert.equal(fixture.dom.window.localStorage.getItem(widthKey), '470');
        assert.equal(fixture.writes(), 0);
      } finally { fixture.dom.window.close(); }
    });
  }
  for (const value of [...values, '40', '60', '80', '100', '79.5', ' 61 ', '.5', '5.', '+60', '1e2']) {
    check(`glass boot/module normalization parity: ${JSON.stringify(value)}`, () => {
      const fixture = boot({ [opacityKey]: value });
      try {
        const normalized = surface.normalizeSurfaceOpacity(value);
        assert.equal(fixture.root.style.getPropertyValue('--ds-glass-opacity'), normalized + '%');
        assert.equal(fixture.root.dataset.surfaceOpacity, String(normalized));
        assert.equal(fixture.writes(), 0);
      } finally { fixture.dom.window.close(); }
    });
  }
  for (const key of [widthKey, opacityKey, '*']) {
    check(`storage read refusal stays isolated: ${key === '*' ? 'all keys' : key === widthKey ? 'sidebar' : 'glass'}`, () => {
      const fixture = boot({ [widthKey]: '350', [opacityKey]: '60' }, { refused: [key] });
      try {
        assert.equal(fixture.root.style.getPropertyValue('--ds-sidebar-width'), (key === opacityKey ? 350 : 275) + 'px');
        assert.equal(fixture.root.dataset.surfaceOpacity, key === widthKey ? '60' : '80');
        assert.equal(fixture.root.dataset.theme, 'dark');
        assert.equal(fixture.writes(), 0);
      } finally { fixture.dom.window.close(); }
    });
  }
  check('presentation restoration preserves explicit theme/font preferences', () => {
    const fixture = boot({
      'pi-gui.theme.v1': 'light', 'pi-gui.font-scale.v1': '125',
      'pi-gui.font-family.v2': '"Segoe UI", "Microsoft YaHei", sans-serif',
      [widthKey]: '320', [opacityKey]: '41',
    });
    try {
      assert.equal(fixture.root.dataset.theme, 'light');
      assert.equal(fixture.root.style.getPropertyValue('--font-scale'), '1.25');
      assert.ok(fixture.root.style.getPropertyValue('--font-sans').includes('Segoe UI'));
      assert.ok(fixture.root.style.getPropertyValue('--ui-font-sans').includes('Microsoft YaHei'));
      assert.equal(fixture.writes(), 0);
    } finally { fixture.dom.window.close(); }
  });
  check('index loads material and geometry styles at their public owner boundaries', () => {
    const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'));
    try {
      const doc = dom.window.document;
      const styles = [...doc.querySelectorAll('link[rel="stylesheet"]')].map(node => node.getAttribute('href'));
      assert.equal(styles[styles.indexOf('/tokens.css') + 1], '/ui/surface-materials.css');
      assert.ok(styles.indexOf('/ui/surface-materials.css') < styles.indexOf('/ui/primitives.css'));
      assert.equal(styles[styles.indexOf('/app-shell.css') + 1], '/sidebar-layout.css');
      assert.ok(doc.querySelector('script[src="/theme-init.js"]'));
      const handle = doc.getElementById('sidebarResizeHandle');
      assert.equal(doc.getElementById('projectSidebar').nextElementSibling, handle);
      assert.equal(handle.getAttribute('role'), 'separator');
      assert.equal(handle.getAttribute('aria-controls'), 'projectSidebar');
      assert.equal(handle.hidden, true, 'controller reveals only where resizing is enabled');
      assert.equal(doc.getElementById('globalRail').parentElement.className, 'stage-head');
    } finally { dom.window.close(); }
  });
  console.log(`\nPresentation init: ${passed}/${passed + failed}; failed ${failed}`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
