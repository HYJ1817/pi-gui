'use strict';
/* Production DOM + CSS owner contracts. No renderer, geometry simulation, Pi,
 * network, or filesystem writes; pixels and real scroll extents need Electron. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('rrweb-cssom');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.join(__dirname, '../public');
const read = file => fs.readFileSync(path.join(pub, file), 'utf8');
const sheets = new Map();
function rules(file) {
  if (!sheets.has(file)) sheets.set(file, [...parse(read(file)).cssRules]);
  return sheets.get(file);
}
function style(file, selector) {
  const matches = rules(file).filter(r => r.selectorText?.split(/,\s*/).includes(selector));
  assert.ok(matches.length, `${file}: missing ${selector}`);
  // The last declaration in this owner wins; later layout-only rules must not
  // mask an earlier background, shadow or scroll reservation.
  return property => matches.reduce((value, rule) => rule.style.getPropertyValue(property) || value, '');
}
function fixture(t, entry) {
  const dom = new JSDOM(read('index.html'), { url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  // jsdom does not expose the browser text codecs used by the real timeline.
  Object.assign(dom.window, { TextEncoder, TextDecoder });
  dom.window.eval(bundle(path.join(pub, entry)).code);
  return dom.window;
}

const base = 'styles.css', shell = 'app-shell.css', rtc = 'runtime-conversation.css', classic = 'ui3-composer.css';
test('settings and conversation rows distinguish hover, pressed and selected within the sidebar', () => {
  for (const [file, selector, role] of [
    [shell, '.project-sidebar .pj-sess:hover', 'hover'],
    [shell, '.project-sidebar .project:has(> .pj-select:active)', 'active'],
    [shell, '.project-sidebar .pj-sess.on', 'selected'],
    [shell, '.project-sidebar:not(.settings-mode) .rail-nav > .nav-item[aria-current="page"]', 'selected'],
    [base, '.settings-menu button:hover', 'hover'], [base, '.settings-menu button:active', 'active'],
    [base, '.settings-menu button[aria-current="page"]', 'selected'],
  ]) assert.equal(style(file, selector)('background'), `var(--ds-bg-sidebar-${role})`, selector);
  assert.equal(style(shell, '.project-sidebar:has(.rail-nav > .nav-item[aria-current="page"]) .pj-sess.on')('background'), 'transparent');
  assert.equal(style(base, '.pj-search-row')('border'), '1px solid var(--ds-border-sidebar-input)');
  assert.equal(style(base, '.settings-search-bar')('--ds-field-inset-bg'), 'var(--ds-bg-sidebar-control)');
  assert.equal(style(base, '.settings-menu h3')('color'), 'var(--ds-text-sidebar-metadata)');
});

test('sidebar control text uses its own ink without recoloring navigation, icons or typed text', () => {
  const metadata = 'var(--ds-text-sidebar-control-metadata)';
  for (const selector of ['.group-add', '.pj-search-input::placeholder', '.settings-menu .rail-badge', '.settings-menu .rp-count']) {
    assert.equal(style(base, selector)('color'), metadata, selector);
  }
  // Settings search supplies the local secondary ink to the shared placeholder rule.
  assert.equal(style(base, '.settings-search-bar')('--ds-text-secondary'), 'var(--ds-text-sidebar-control-muted)');
  assert.equal(style('ui/primitives.css', '.ds-search-control > input::placeholder')('color'), 'var(--ds-text-secondary)');
  assert.equal(style(base, '.pj-search-input')('color'), 'var(--t1)');
  for (const selector of ['.pj-search-ic', '.pj-search-scope']) assert.equal(style(base, selector)('color'), 'var(--t3)', selector);
  assert.equal(style(base, '.group-add:hover')('color'), 'var(--t1)');
});

test('opaque shell paints its grain locally; the Browser toolbar and dock share the canvas', () => {
  for (const selector of ['.stage', '.rail']) {
    const owner = style(base, selector);
    assert.equal(owner('background-image'), 'var(--ds-surface-grain)');
    assert.equal(owner('background-size'), 'var(--ds-surface-grain-size)');
    assert.equal(owner('background'), '', 'a later background shorthand would erase the grain');
  }
  for (const selector of ['.right-pane', '.rp-toolbar', '.secondary-surface', '.browser-agent-bar']) {
    assert.equal(style('ui4-pane.css', selector)('background'), 'var(--ds-bg-dock)', selector);
  }
});

test('Classic keeps its measured end clearance without masking the scroll pixels behind the field', () => {
  const stream = style(classic, '#stream');
  assert.equal(stream('scroll-padding-bottom'), 'var(--composer-reserved-height,112px)');
  for (const key of ['mask', 'mask-image', '-webkit-mask', '-webkit-mask-image']) assert.equal(stream(key), '');
  assert.match(style(base, '.thread')('padding'), /calc\(var\(--composer-reserved-height,/);
  assert.equal(style(base, '.composer')('position'), 'absolute');
  assert.equal(style(base, '.composer')('pointer-events'), 'none');
  assert.equal(style(base, '.composer-box')('pointer-events'), 'auto');
});

test('Runtime extends only its own scrollport and reserves the same distance at both widths', () => {
  const output = style(rtc, '.runtime-conversation .rtc-output');
  const end = 'var(--rtc-underlay,0px)';
  assert.equal(output('margin-bottom'), `calc(0px - ${end})`);
  assert.ok(output('padding').endsWith(`calc(20px + ${end})`));
  assert.equal(output('scroll-padding-bottom'), end);
  assert.equal(style(rtc, '.rtc-output + .rtc-approvals:empty + .rtc-composer')('margin-inline-end'), 'var(--ui-space-3)');
  assert.equal(style(base, '.runtime-conversation .rtc-output')('overflow'), 'auto');
  assert.equal(style(rtc, '.rtc-composer')('flex-shrink'), '0');
  assert.equal(style(rtc, '.runtime-conversation[data-phase="compaction-failed"] .rtc-feedback>.rtc-state')('color'), 'var(--ds-text-danger)');
  const narrow = rules(rtc).find(r => r.media?.mediaText.replace(/\s/g, '') === '(max-width:700px)');
  const mobileOutput = [...narrow.cssRules].find(r => r.selectorText === '.runtime-conversation .rtc-output').style;
  assert.ok(mobileOutput.getPropertyValue('padding-inline'));
  for (const key of ['padding', 'padding-bottom', 'margin-bottom']) assert.equal(mobileOutput.getPropertyValue(key), '');
});

test('pending Runtime approval shares height with scrollable draft fields but never compresses the action row', () => {
  const field = '.runtime-conversation-view .rtc-approvals:not(:empty) + .rtc-composer';
  assert.equal(style(rtc, field)('display'), 'flex');
  assert.equal(style(rtc, field)('flex-direction'), 'column');
  assert.equal(style(rtc, field)('flex-shrink'), '1');
  assert.equal(style(rtc, field)('min-height'), '0', 'the automatic intrinsic minimum would push Stop outside the viewport');
  assert.equal(style(rtc, field + ' > textarea')('overflow'), 'auto');
  assert.equal(style(rtc, field + ' > textarea')('flex-shrink'), '1');
  assert.equal(style(rtc, '.rtc-composer-bar')('flex-shrink'), '0');
  assert.equal(style('attachments.css', '.attach-tray')('overflow'), 'auto');
  assert.equal(style(rtc, '.runtime-conversation>.rtc-approvals')('overflow'), 'auto');
  assert.ok(style(rtc, '.runtime-conversation-view .rtc-output:has(+ .rtc-approvals:not(:empty))')('min-height'));
  const narrow = rules(rtc).find(r => r.media?.mediaText.replace(/\s/g, '') === '(max-width:700px)');
  const models = [...narrow.cssRules].find(r => r.selectorText === '.rtc-composer .rtc-models');
  assert.notEqual(models?.style.getPropertyValue('flex-basis'), '100%', 'do not force three toolbar lines at 700px');
});

test('the underlay selector follows the live approval slot without remounting output, input or scroll button', t => {
  const w = fixture(t, 'runtime-conversation.js');
  const a = { backendInstance: 'fixture', projectId: 'project', repoId: 'repo', workspaceId: 'ws', workspaceEpoch: 'one', conversationId: 'A', runtimeId: 'a', runtimeGeneration: 'one', sessionId: 'sa' };
  const b = { ...a, conversationId: 'B', runtimeId: 'b', sessionId: 'sb' };
  w.seedRuntimeSnapshot({ backendInstance: 'fixture', items: [a, b].map(owner => ({ conversationId: owner.conversationId, owner,
    workspace: { branch: 'fixture', projectId: owner.projectId }, lifecycle: 'ready', activity: 'idle' })) });
  const host = w.document.querySelector('#runtimeView');
  host.hidden = false; // The workspace activates the surface before view.show().
  const view = w.createRuntimeConversation({ host });
  try {
    view.show('A');
    const output = view.element.querySelector('[role="log"]');
    const field = view.element.querySelector('.ds-composer-field');
    const input = field.querySelector('textarea'), back = field.querySelector('.scroll-bottom');
    const active = rules(rtc).find(r => r.style?.getPropertyValue('--rtc-underlay'));
    assert.ok(active);
    assert.ok(output.matches(active.selectorText), 'without pending approvals history can paint beneath the field');
    assert.equal(w.observeRuntimeFrame({ type: 'runtime_event', owner: a, eventSequence: 1,
      event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Last reply' } } }), true);
    assert.match(output.textContent, /Last reply/);
    assert.equal(w.observeRuntimeFrame({ type: 'runtime_event', owner: a, eventSequence: 2,
      event: { type: 'extension_ui_request', id: 'approve', method: 'confirm', title: 'Fixture approval' } }), true);
    const approvals = output.nextElementSibling;
    assert.equal(approvals.nextElementSibling, field);
    const jump = '.rtc-approvals:not(:empty) + .rtc-composer > .scroll-bottom';
    assert.ok(back.matches(jump));
    assert.match(style(rtc, jump)('bottom'), /var\(--rtc-approval-height/);
    assert.ok(approvals.querySelector('.rtc-approval button:not(:disabled)'));
    assert.equal(output.matches(active.selectorText), false, 'a visible approval cancels the overlap');
    view.show('B');
    assert.equal(approvals.childElementCount, 0);
    assert.ok(output.matches(active.selectorText));
    assert.equal(output, view.element.querySelector('[role="log"]'));
    assert.equal(input, field.querySelector('textarea'));
    assert.ok(back && back === field.querySelector('.scroll-bottom'));
  } finally { view.dispose(); }
});

test('completed Markdown tasks use inverse neutral ink; selected settings rows still show their pressed state', () => {
  assert.equal(style(base, '.msg-body .md-task.on')('background'), 'var(--t2)');
  assert.equal(style(base, '.msg-body .md-task.on::after')('border'), 'solid var(--ds-bg-primary)');
  const rows = rules(base);
  const index = selector => rows.findIndex(r => r.selectorText?.split(/,\s*/).includes(selector));
  assert.ok(index('.settings-menu button:active') > index('.settings-menu button[aria-current="page"]'));
});

test('Composer stroke cannot intercept input; both sends use on-primary and both user bubbles use the message surface', () => {
  const edge = style('ui/primitives.css', '.ds-composer-field::after');
  assert.equal(edge('pointer-events'), 'none');
  assert.equal(edge('border'), '1px solid var(--ds-border-composer)');
  for (const [file, name] of [[classic, '#chatComposer #btnSend'], [rtc, '.rtc-composer-actions>.rtc-send']]) {
    assert.equal(style(file, name)('color'), 'var(--ui-on-primary)');
  }
  for (const [file, name] of [[base, '.msg.user .msg-body'], [rtc, '.rtc-history-user-text']]) {
    assert.equal(style(file, name)('background'), 'var(--ui-user-surface)');
  }
});

test('discarding one confirmation clears only its own dialog kind and returns focus to the lower card', async t => {
  const w = fixture(t, 'ui/modal.js');
  const doc = w.document, card = doc.querySelector('#modalCard'), confirm = doc.querySelector('#confirmCard');
  const trigger = doc.createElement('button');
  doc.querySelector('#navNew').focus();
  w.openModal(container => container.append(trigger));
  const pending = w.confirmModal({ title: 'Fixture', message: 'No action is executed.' });
  assert.equal(card.dataset.materialKind, 'dialog');
  assert.equal(confirm.dataset.materialKind, 'dialog');
  w.dismissConfirm();
  assert.equal(await pending, false);
  assert.equal(confirm.hasAttribute('data-material-kind'), false);
  assert.equal(card.dataset.materialKind, 'dialog');
  assert.equal(doc.activeElement, trigger);
  doc.querySelector('#modal').click();
  assert.equal(card.hasAttribute('data-material-kind'), false);
  assert.equal(doc.activeElement.id, 'navNew');
  const veil = style(base, '.modal::before');
  assert.equal(veil('pointer-events'), 'none');
  assert.equal(style(base, '.modal')('backdrop-filter'), '', 'the card must not have a filtered ancestor');
  for (const [selector, kind] of [['.modal-card', 'dialog'], ['.pop', 'popover'], ['.action-menu', 'popover']]) {
    const owner = style(base, selector);
    assert.equal(owner('border'), `1px solid var(--ds-border-${kind})`);
    assert.equal(owner('box-shadow'), `var(--ds-shadow-${kind})`);
  }
});
