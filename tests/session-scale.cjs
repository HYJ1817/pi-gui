/* Bounded session-row regression. The production renderer is bundled into a
 * jsdom page, with no Pi, account, network or real session data. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

function makeSession(index, project = 0, fields = {}) {
  const id = String(index).padStart(16, '0');
  const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(index).padStart(12, '0');
  return { id, sessionId, title: `会话 ${index}`, createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: 1735689600000 - index, messageCount: 12, archived: false, current: false,
    pending: false, project, ...fields };
}

async function world() {
  const pub = path.join(__dirname, '../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://fixture', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.EventSource = class { close() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.fetch = async url => {
    const pathname = new URL(String(url), 'http://fixture').pathname;
    if (pathname === '/api/status') return { ok: true, json: async () => ({ ok: true, hasProject: true }) };
    if (pathname === '/api/projects') return { ok: true, json: async () => ({ ok: true, active: 'C:/scale/A', items: [] }) };
    if (pathname === '/api/runtime-sessions') return { ok: true, json: async () => ({ ok: true, backendInstance: 'fixture', items: [] }) };
    return { ok: true, json: async () => ({ ok: true, sessions: [] }) };
  };
  w.eval(bundle(path.join(pub, 'app.js')).code);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  w.S.hasProject = true; w.S.restoring = false; w.S.bridgeState = 'ready';
  const areas = ['A', 'B', 'C'].map(name => {
    const area = w.document.createElement('div');
    area.className = 'pj-sess-list'; area.dataset.project = name; w.document.body.append(area); return area;
  });
  return { dom, w, areas };
}

async function main() {
  const x = await world();
  try {
    for (const count of [100, 500, 2000]) {
      const lists = [[], [], []];
      for (let i = 0; i < count; i++) lists[i < count / 2 ? 0 : i < count * .75 ? 1 : 2].push(makeSession(i));
      const starts = lists.map((list, index) => {
        const started = performance.now();
        x.w.renderProjectPreviewRows(x.areas[index], list, 'C:/scale/' + index, () => {}, null, null);
        return +(performance.now() - started).toFixed(2);
      });
      assert.deepEqual(lists.map((_, index) => x.areas[index].querySelectorAll('.pj-sess').length),
        [count / 2, count / 4, count / 4]);
      const selected = x.areas[0].querySelector('.pj-sess-primary');
      selected.focus();
      const before = new Map([...x.areas[0].querySelectorAll('.pj-sess')].map(row => [row.dataset.rowKey, row]));
      const observer = new x.w.MutationObserver(() => {});
      observer.observe(x.areas[0], { childList: true, attributes: true, characterData: true, subtree: true });
      const changed = lists[0].map((session, index) => index % 97 === 0
        ? { ...session, activity: 'running', attention: true } : session);
      const changedKeys = new Set(changed.filter((_, index) => index % 97 === 0).map(session => session.id));
      const refreshStart = performance.now();
      x.w.renderProjectPreviewRows(x.areas[0], changed, 'C:/scale/0', () => {}, null, null);
      const refreshMs = +(performance.now() - refreshStart).toFixed(2);
      const mutations = observer.takeRecords(); observer.disconnect();
      const after = [...x.areas[0].querySelectorAll('.pj-sess')];
      assert.equal(after.length, before.size);
      for (const row of after) assert.equal(before.get(row.dataset.rowKey), row);
      assert.equal(x.w.document.activeElement, selected, 'refresh preserves keyboard focus');
      assert.equal(x.areas[0].querySelectorAll('.session-orbit').length, Math.ceil(lists[0].length / 97));
      const unchangedWrites = mutations.filter(record => {
        const row = record.target.closest?.('.pj-sess');
        return row && !changedKeys.has(row.dataset.rowKey);
      });
      assert.equal(unchangedWrites.length, 0, 'unchanged rows receive no DOM writes');
      console.log(JSON.stringify({ count, initialMs: starts, refreshMs, mutations: mutations.length }));
    }
  } finally { x.dom.window.close(); }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
