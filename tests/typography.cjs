/* Offline resource and typography contracts, not layout/real-font-hit proof.
 * Reads repository resources only; no Pi, browser, network or writes. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const FONT_DIR = path.join(PUB, 'fonts');
const manifest = JSON.parse(fs.readFileSync(path.join(FONT_DIR, 'sources.json'), 'utf8'));
const tokens = fs.readFileSync(path.join(PUB, 'tokens.css'), 'utf8');
let checks = 0;
function check(label, run) { run(); checks += 1; console.log(`ok ${checks} - ${label}`); }

const resources = manifest.fonts.flatMap(font => [...(font.files || [font.file]), font.license]);
for (const resource of resources) {
  check(`original bytes and SHA256: ${resource.path}`, () => {
    const file = path.resolve(FONT_DIR, resource.path);
    assert.ok(file.startsWith(FONT_DIR + path.sep), 'resource must remain inside fonts');
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.length, resource.bytes);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), resource.sha256);
    if (file.endsWith('.woff2')) assert.equal(bytes.toString('ascii', 0, 4), 'wOF2');
    if (file.endsWith('.pdf')) assert.equal(bytes.toString('ascii', 0, 5), '%PDF-');
  });
}

const faces = [...tokens.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(match => match[1]);
check('Allo has one real variable face; MiSans has four static role weights', () => {
  assert.equal(faces.length, 5);
  const allo = faces.filter(face => /font-family:\s*"Allo"/.test(face));
  const misans = faces.filter(face => /font-family:\s*"MiSans"/.test(face));
  assert.equal(allo.length, 1);
  assert.match(allo[0], /font-weight:\s*100 900;/);
  assert.equal(misans.length, 4);
  for (const font of manifest.fonts.find(font => font.family === 'MiSans').files) {
    const face = misans.find(face => face.includes(`/fonts/${font.path}`));
    assert.ok(face, font.path);
    assert.match(face, new RegExp(`font-weight:\\s*${font.cssWeight};`));
  }
  for (const face of faces) {
    assert.match(face, /font-display:\s*swap;/);
    assert.match(face, /font-style:\s*normal;/);
    assert.match(face, /src:\s*url\("\/fonts\//);
    assert.doesNotMatch(face, /local\(|https?:|data:/);
  }
});
check('stylesheet declares only shipped font URLs and does not preload the full CJK library', () => {
  const urls = faces.map(face => face.match(/url\("([^"\n]+)"\)/)[1]);
  for (const url of urls) assert.ok(fs.existsSync(path.join(PUB, url.slice(1))), url);
  const index = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  assert.doesNotMatch(index, /<link[^>]+(?:as=["']font["']|MiSans-[\w-]+\.woff2)/i);
});
check('default CSS and renderer font model share one sans stack and compatible alias', () => {
  const dom = new JSDOM('', { url: 'http://fixture/', runScripts: 'outside-only' });
  try {
    dom.window.eval(bundle(path.join(PUB, 'fonts.js')).code);
    assert.equal(tokens.match(/--font-sans:\s*([^;]+);/)[1], dom.window.DEFAULT_FONT_STACK);
    assert.match(tokens, /--ui-font-sans:\s*var\(--font-sans\);/);
    assert.match(tokens, /--font-mono:\s*ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;/);
    assert.match(tokens, /--ui-font-mono:\s*"Cascadia Code",Consolas,ui-monospace,SFMono-Regular,monospace;/);
  } finally { dom.window.close(); }
});
check('Light is opt-in by role, controls and captions stay Regular, axes remain automatic', () => {
  const expected = {
    '--font-weight-light': '300', '--font-weight-normal': '400',
    '--font-weight-ui': 'var(--font-weight-light)', '--font-weight-message': 'var(--font-weight-light)',
    '--font-weight-control': 'var(--font-weight-normal)', '--font-weight-caption': 'var(--font-weight-normal)',
    '--ds-button-weight': 'var(--font-weight-control)', '--ds-button-weight-primary': 'var(--font-weight-control)',
    '--font-variation-ui': '"ROND" 25', '--font-optical-ui': 'auto', '--numeric-ui': 'tabular-nums'
  };
  for (const [token, value] of Object.entries(expected)) {
    assert.equal(tokens.match(new RegExp(`${token}:\\s*([^;]+);`))[1], value, token);
  }
  assert.doesNotMatch(tokens, /font-variation[^;]*["'](?:wght|opsz)["']/);
  assert.match(tokens, /--tracking-normal:\s*normal;/);
});
check('affected owner stylesheets parse as CSS (not layout evidence)', () => {
  const CSSOM = require('rrweb-cssom');
  for (const file of ['tokens.css', 'styles.css', 'app-shell.css', 'agent-execution.css', 'runtime-conversation.css', 'ui3-composer.css', 'ui4-pane.css', 'ui4-feedback.css', 'ui/primitives.css', 'file-preview/preview.css']) {
    assert.ok(CSSOM.parse(fs.readFileSync(path.join(PUB, file), 'utf8')).cssRules.length, file);
  }
});
check('MiSans copyright, separate agreement and source interpretation boundary travel together', () => {
  const misans = manifest.fonts.find(font => font.family === 'MiSans');
  assert.equal(misans.files.reduce((sum, file) => sum + file.bytes, 0), misans.totalFontBytes);
  assert.equal(misans.totalFontBytes, 19645572);
  const notice = fs.readFileSync(path.join(FONT_DIR, misans.license.notice), 'utf8');
  assert.ok(notice.includes(misans.license.copyright));
  assert.match(notice, /不适用本项目通用 LICENSE/);
  assert.match(notice, /不得单独/);
  assert.match(notice, /raw/);
  assert.match(notice, /不在原 ZIP 内/);
  assert.doesNotMatch(JSON.stringify(manifest), /sourcePath|AppData|pending license/);
});
function ownerStyle(file, selector) {
  const sheet = require('rrweb-cssom').parse(fs.readFileSync(path.join(PUB, file), 'utf8'));
  const rule = [...sheet.cssRules].find(rule => rule.selectorText === selector);
  assert.ok(rule, `${file}: ${selector}`);
  return rule.style;
}
check('file Markdown prose preserves inherited axes and numeric semantics without resetting code fonts', () => {
  const prose = ownerStyle('file-preview/preview.css', '.files-surface .fp-markdown-body');
  assert.equal(prose.getPropertyValue('font'), '', 'font shorthand resets inherited ROND and numeric variants');
  for (const [property, value] of Object.entries({
    'font-family': 'var(--font-sans)', 'font-size': 'var(--text-base)',
    'font-weight': 'var(--font-weight-message)', 'line-height': 'var(--leading-message)',
  })) assert.equal(prose.getPropertyValue(property), value, property);
  for (const property of ['font-variation-settings', 'font-optical-sizing', 'font-variant-numeric']) {
    assert.ok(['', 'inherit'].includes(prose.getPropertyValue(property)), `${property} must keep its inherited value`);
  }
  assert.equal(ownerStyle('file-preview/preview.css', '.files-surface .fp-markdown-body code').getPropertyValue('font-family'), 'var(--font-mono)');
  assert.match(ownerStyle('file-preview/preview.css', '.files-surface .fp-markdown-body pre').getPropertyValue('font'), /var\(--font-mono\)/);
});
check('production Classic text plus toolCall uses the Regular work owner while final prose stays Light', () => {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  try {
    w.fetch = async () => ({ ok: true, json: async () => ({ ok: true, files: [], isRepo: false }) });
    w.eval(bundle(path.join(PUB, 'tools.js')).code);
    w.rebuildFromMessages([
      { role: 'user', content: [{ type: 'text', text: 'fixture task' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'progress 正在读取' }, { type: 'toolCall', id: 'font-read', name: 'read', arguments: { path: 'fixture.txt' } }] },
      { role: 'toolResult', toolCallId: 'font-read', toolName: 'read', content: [{ type: 'text', text: 'fixture output' }], isError: false },
      { role: 'assistant', content: [{ type: 'text', text: 'final 最终回答' }], stopReason: 'stop' },
    ], 'typography-fixture');
    const progress = w.document.querySelector('.msg.assistant[data-conversation-work-kind="progress"] .msg-body');
    const final = w.document.querySelector('.msg.assistant:not([data-conversation-work-kind]) .msg-body');
    assert.match(progress?.textContent || '', /progress 正在读取/);
    assert.match(final?.textContent || '', /final 最终回答/);
    // CSSOM contracts, not a computed-style/layout claim from jsdom.
    assert.equal(ownerStyle('styles.css', '.msg.assistant[data-conversation-work-kind] .msg-body').getPropertyValue('font-weight'), 'var(--font-weight-normal)');
    assert.equal(ownerStyle('styles.css', '.msg.assistant .msg-body').getPropertyValue('font-weight'), 'var(--font-weight-message)');
  } finally { w.resetTimeline?.(); w.close(); }
});
console.log(`\nTypography resource/contracts: ${checks}/${checks} checks passed (no visual proof).`);
