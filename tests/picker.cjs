'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
dom.window.eval(bundle(path.join(__dirname, '../public/ui/picker.js')).code);
const { createPicker } = dom.window;

test('picker preserves disabled choices and skips them during keyboard selection', async () => {
  const selected = [];
  const picker = createPicker({
    value: 'off',
    label: '临时授权',
    options: [
      { value: 'off', label: '关闭' },
      { value: 'on', label: '开启', disabled: true },
      { value: 'inherit', label: '继承' },
    ],
    onSelect: value => selected.push(value),
  });
  dom.window.document.body.append(picker.element);
  picker.trigger.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 34, width: 100, height: 34 });

  assert.deepEqual([...picker._state().options].map(({ value, disabled }) => [value, disabled]), [
    ['off', false], ['on', true], ['inherit', false],
  ]);

  picker.trigger.click();
  const menu = dom.window.document.getElementById(picker.trigger.getAttribute('aria-controls'));
  const choice = value => menu.querySelector(`[data-value="${value}"]`);
  assert.equal(choice('on').disabled, true);
  assert.equal(choice('on').getAttribute('aria-disabled'), 'true');
  assert.equal(dom.window.document.activeElement, choice('off'));

  dom.window.document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key: 'ArrowDown', bubbles: true, cancelable: true,
  }));
  assert.equal(dom.window.document.activeElement, choice('inherit'), 'ArrowDown skips the disabled choice');
  dom.window.document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true,
  }));
  assert.deepEqual(selected, ['inherit']);
  assert.equal(picker._state().value, 'inherit');

  await new Promise(resolve => setImmediate(resolve));
  picker.setValue('on');
  picker.trigger.click();
  const reopened = dom.window.document.getElementById(picker.trigger.getAttribute('aria-controls'));
  const disabledSelected = reopened.querySelector('[data-value="on"]');
  assert.equal(disabledSelected.getAttribute('aria-selected'), 'true');
  assert.notEqual(dom.window.document.activeElement, disabledSelected, 'a disabled current value is visible but not focusable');
  picker.destroy();
});

test('Tab closes the picker and advances from its trigger in either direction', () => {
  const before = dom.window.document.createElement('button');
  before.textContent = 'Previous setting';
  const after = dom.window.document.createElement('button');
  after.textContent = 'Next setting';
  const picker = createPicker({
    value: 'off',
    label: '临时授权',
    options: [{ value: 'off', label: '关闭' }, { value: 'on', label: '开启' }],
    tabBehavior: 'advance',
  });
  dom.window.document.body.replaceChildren(before, picker.element, after);
  picker.trigger.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 34, width: 100, height: 34 });

  const pressTab = shiftKey => {
    picker.trigger.click();
    const menu = dom.window.document.getElementById(picker.trigger.getAttribute('aria-controls'));
    const event = new dom.window.KeyboardEvent('keydown', {
      key: 'Tab', shiftKey, bubbles: true, cancelable: true,
    });
    dom.window.document.activeElement.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, 'the picker handles Tab before a portaled menu changes document order');
    assert.equal(menu.isConnected, false, 'Tab closes the floating menu');
  };

  pressTab(false);
  assert.equal(dom.window.document.activeElement, after, 'Tab advances to the next control after the trigger');
  pressTab(true);
  assert.equal(dom.window.document.activeElement, before, 'Shift+Tab moves to the previous control before the trigger');
  picker.destroy();
});

test('advance Tab wraps at both ends of a dialog focus scope', () => {
  const last = dom.window.document.createElement('button');
  const firstPicker = createPicker({ value: 'a', label: 'First picker', options: [{ value: 'a', label: 'A' }], tabBehavior: 'advance' });
  const firstDialog = dom.window.document.createElement('div');
  firstDialog.setAttribute('role', 'dialog');
  firstDialog.append(firstPicker.element, last);
  dom.window.document.body.replaceChildren(firstDialog);
  firstPicker.trigger.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 34, width: 100, height: 34 });
  firstPicker.trigger.click();
  dom.window.document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key: 'Tab', shiftKey: true, bubbles: true, cancelable: true,
  }));
  assert.equal(dom.window.document.activeElement, last, 'Shift+Tab from the first dialog control wraps to the last');
  firstPicker.destroy();

  const before = dom.window.document.createElement('button');
  const lastPicker = createPicker({ value: 'a', label: 'Last picker', options: [{ value: 'a', label: 'A' }], tabBehavior: 'advance' });
  const lastDialog = dom.window.document.createElement('div');
  lastDialog.setAttribute('role', 'dialog');
  lastDialog.append(before, lastPicker.element);
  dom.window.document.body.replaceChildren(lastDialog);
  lastPicker.trigger.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 34, width: 100, height: 34 });
  lastPicker.trigger.click();
  dom.window.document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key: 'Tab', bubbles: true, cancelable: true,
  }));
  assert.equal(dom.window.document.activeElement, before, 'Tab from the last dialog control wraps to the first');
  lastPicker.destroy();
});
