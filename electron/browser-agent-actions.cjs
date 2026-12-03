'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const FILL_SELECT = `function(value) {
  if (!(this instanceof HTMLSelectElement) || this.disabled || !this.isConnected) return false;
  if (![...this.options].some(option => option.value === value && !option.disabled)) return false;
  this.value = value;
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}`;
const CONTEXT_TARGET = `function() {
  if (!this.isConnected) return 'gone';
  let element = this.nodeType === 1 ? this : this.parentElement;
  if (element?.matches('iframe,frame')) return 'sensitive';
  const target = element?.closest('input,button,select,textarea,a[href],[contenteditable]');
  if (!target) return 'normal';
  const type = (target.type || '').toLowerCase();
  const hints = (target.autocomplete || '').toLowerCase().split(/ +/);
  if (['password','file','hidden'].includes(type)
    || hints.some(hint => hint.includes('password') || hint === 'one-time-code' || hint.startsWith('cc-'))) return 'sensitive';
  if ((type === 'submit' || type === 'image') && target.form) return 'submit';
  return 'normal';
}`;

const NAMED_KEYS = {
  Enter: ['Enter',13], Tab: ['Tab',9], Escape: ['Escape',27], Backspace: ['Backspace',8], Delete: ['Delete',46],
  ArrowUp: ['ArrowUp',38], ArrowDown: ['ArrowDown',40], ArrowLeft: ['ArrowLeft',37], ArrowRight: ['ArrowRight',39],
  Home: ['Home',36], End: ['End',35], PageUp: ['PageUp',33], PageDown: ['PageDown',34], Space: ['Space',32],
};
const MODIFIERS = { Alt:1, Control:2, Meta:4, Shift:8 };

function createRuntimeBrowserActions({ cdp, frameCdp, getNode, getPoint, withObject, authorize, check, fault, signal, browser, frameId, allowedUrl, recording }) {
  function invalid() { throw fault('invalid_arguments'); }
  async function approve(action, url = browser.getWebContents().getURL()) {
    const granted = await authorize?.(action, { origin: new URL(url).origin }, signal);
    check();
    if (!granted) throw fault('user_confirmation_required');
    return granted;
  }
  async function targetRisk(node) {
    const response = await withObject(node, objectId => frameCdp(node.sessionId, 'Runtime.callFunctionOn', {
      objectId, functionDeclaration: CONTEXT_TARGET, returnByValue: true,
    }));
    const risk = response.result?.value;
    if (risk === 'sensitive') throw fault('element_not_allowed');
    if (!risk || risk === 'gone') throw fault('element_not_interactable');
    if (risk === 'submit') await approve('submit');
  }
  async function atPoint(x, y) {
    const hit = await cdp('DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y) });
    if (!hit.backendNodeId) throw fault('element_not_interactable');
    await targetRisk({ backendNodeId: hit.backendNodeId });
  }
  async function key(operation) {
    const { key, modifiers = [] } = operation;
    const letter = /^[a-z]$/i.test(key);
    const digit = /^[0-9]$/.test(key);
    const named = NAMED_KEYS[key] || (letter ? ['Key' + key.toUpperCase(), key.toUpperCase().charCodeAt(0)]
      : digit ? ['Digit' + key, key.charCodeAt(0)] : null);
    if (!named) throw fault('invalid_key');
    const flags = modifiers.reduce((mask, item) => mask | MODIFIERS[item], 0);
    const cursor = await cdp('Runtime.evaluate', {
      expression: `(() => {
        let e = document.activeElement;
        while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
        if (!e) return 'normal';
        if (e.matches('iframe,frame')) return 'frame';
        if (['password','file','hidden'].includes(e.type) || (e.autocomplete || '').split(' ').some(h => h.includes('password') || h === 'one-time-code' || h.startsWith('cc-'))) return 'sensitive';
        return e.form ? 'form' : 'normal';
      })()`, returnByValue: true,
    });
    if (['sensitive','frame'].includes(cursor.result?.value)) throw fault('element_not_allowed');
    if (key === 'Enter' && cursor.result?.value === 'form') await approve('submit');
    const [code, windowsVirtualKeyCode] = named;
    const value = key === 'Space' ? ' ' : key;
    const text = flags & 7 ? undefined : letter || digit || key === 'Space' ? value : key === 'Enter' ? '\r' : undefined;
    const params = { key: value, code, windowsVirtualKeyCode, modifiers: flags };
    await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...params, ...(text ? { text } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  }

  return async operation => {
    switch (operation.name) {
      case 'mouse':
      case 'hover':
      case 'scroll': {
        if (operation.ref && (operation.x !== undefined || operation.y !== undefined)) invalid();
        if ((operation.x === undefined) !== (operation.y === undefined)) invalid();
        if (operation.name !== 'scroll' && !operation.ref && operation.x === undefined) invalid();
        const node = operation.ref ? getNode(operation.ref) : null;
        const point = node ? await getPoint(node) : operation.x === undefined
          ? { x: 10, y: 10 } : { x: operation.x, y: operation.y };
        if (operation.name === 'scroll') {
          await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: operation.dx ?? 0, deltaY: operation.dy ?? 600 });
        } else {
          const isClick = operation.name === 'mouse';
          if (isClick) {
            if (node) await targetRisk(node);
            else await atPoint(point.x, point.y);
          }
          await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
          if (isClick) {
            const button = operation.button ?? 'left';
            for (let clickCount = 1; clickCount <= (operation.count ?? 1); clickCount++) {
              await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button, clickCount });
              await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button, clickCount });
            }
          }
        }
        return { ok: true };
      }
      case 'drag': {
        const { x, y, toX, toY } = operation;
        await atPoint(x, y);
        await atPoint(toX, toY);
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        for (let i = 1; i <= 8; i++) {
          await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + (toX - x) * i / 8, y: y + (toY - y) * i / 8, button: 'left', buttons: 1 });
        }
        await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: toY, button: 'left', clickCount: 1 });
        return { ok: true };
      }
      case 'key':
        await key(operation);
        return { ok: true };
      case 'select': {
        const node = getNode(operation.ref);
        const response = await withObject(node, objectId => frameCdp(node.sessionId, 'Runtime.callFunctionOn', {
          objectId, functionDeclaration: FILL_SELECT, arguments: [{ value: operation.value }], returnByValue: true,
        }));
        if (!response.result?.value) throw fault('element_not_interactable');
        return { ok: true };
      }
      case 'wait': {
        const until = Date.now() + (operation.timeoutMs ?? 4000);
        const { condition, selector, text } = operation;
        if ((condition === 'visible' && !selector) || (['text','url'].includes(condition) && !text)) invalid();
        while (Date.now() < until) {
          check();
          if (condition === 'idle' && !browser.getState().loading) return { ok: true };
          if (condition === 'url' && browser.getWebContents().getURL().includes(text)) return { ok: true };
          if (condition === 'text' || condition === 'visible') {
            const expression = condition === 'text' ? `(document.body?.innerText || '').includes(${JSON.stringify(text)})`
              : `Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility({visibilityProperty:true}))`;
            const response = await cdp('Runtime.evaluate', { expression, returnByValue: true, timeout: 300 });
            if (response.exceptionDetails) invalid();
            if (response.result.value) return { ok: true };
          }
          await delay(50, undefined, { signal }).catch(() => {});
        }
        throw fault('timeout');
      }
      case 'dialog':
        throw fault('dialog_not_pending');
      case 'evaluate': {
        await approve('evaluate');
        const { executionContextId } = await cdp('Page.createIsolatedWorld', { frameId, worldName: 'Pi GUI browser operation' });
        const response = await cdp('Runtime.evaluate', { contextId: executionContextId, expression:
          `(async () => { const value = await (0, eval)(${JSON.stringify(operation.expression)}); return JSON.stringify({value}).slice(0, 48000); })()`,
          awaitPromise: true, returnByValue: true, timeout: 1500 });
        if (response.exceptionDetails) throw fault('page_script_error');
        try { return { ok: true, ...JSON.parse(response.result.value) }; }
        catch { throw fault('result_too_large'); }
      }
      case 'viewport':
        await cdp('Emulation.setDeviceMetricsOverride', { width: operation.width, height: operation.height, deviceScaleFactor: 0, mobile: false });
        return { ok: true, width: operation.width, height: operation.height };
      case 'zoom':
        check();
        browser.getWebContents().setZoomFactor(operation.level);
        return { ok: true, zoom: operation.level };
      case 'appearance':
        await cdp('Emulation.setEmulatedMedia', { features: operation.theme === 'default' ? []
          : [{ name: 'prefers-color-scheme', value: operation.theme }] });
        return { ok: true, theme: operation.theme };
      case 'upload': {
        const node = getNode(operation.ref);
        const { node: description } = await frameCdp(node.sessionId, 'DOM.describeNode', { backendNodeId: node.backendNodeId });
        const attributes = description.attributes || [];
        const type = attributes.findIndex((item, index) => !(index % 2) && item === 'type');
        if (description.nodeName !== 'INPUT' || attributes[type + 1]?.toLowerCase() !== 'file') throw fault('element_not_allowed');
        const approved = await approve('upload');
        getNode(operation.ref);
        if (!approved.files?.length) throw fault('user_confirmation_required');
        await frameCdp(node.sessionId, 'DOM.setFileInputFiles', { backendNodeId: node.backendNodeId, files: approved.files });
        return { ok: true, count: approved.files.length };
      }
      case 'download': {
        if (!allowedUrl(operation.url)) throw fault('remote_origin_not_allowed');
        if (new URL(operation.url).origin !== new URL(browser.getWebContents().getURL()).origin) throw fault('invalid_arguments');
        const approved = await approve('download', operation.url);
        if (!approved.file) throw fault('user_confirmation_required');
        return browser.download(operation.url, approved.file, signal);
      }
      case 'recording':
        return recording(operation.state);
      default:
        return invalid();
    }
  };
}

module.exports = { createRuntimeBrowserActions };
