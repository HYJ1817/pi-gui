'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { createProviderCredentialDesktop } = require('../electron/provider-credentials.cjs');
const { desktopQualification, DEBUG_SWITCHES } = require('../electron/desktop-qualification.cjs');

test('desktop qualification rejects native switches and both NODE_OPTIONS inspector variants', () => {
  const qualify = extra => desktopQualification({ backendConnected: true, env: {}, argv: [], execArgv: [], ...extra });
  for (const [name, reason] of DEBUG_SWITCHES) {
    assert.equal(qualify({ hasSwitch: candidate => candidate === name }).reason, reason);
    assert.equal(qualify({ execArgv: [`--${name}`] }).reason, reason);
  }
  for (const flag of ['--inspect=9229', '--inspect-brk=9229']) {
    assert.equal(qualify({ env: { NODE_OPTIONS: flag } }).reason, 'debug_inspector');
  }
});

function fixture(t) {
  const handlers = new Map();
  let destroyed = false, clock = 1_000, verdict = true;
  const main = { isDestroyed: () => destroyed, webContents: { mainFrame: { url: 'https://fixture.invalid/' }, getURL: () => 'https://fixture.invalid/' } };
  function backend() {
    const child = Object.assign(new EventEmitter(), { connected: true });
    const calls = [];
    child.send = ({ id, ...frame }, callback) => {
      calls.push({ frame, reply: result => child.emit('message', { type: 'provider-credential', id, ...result }) });
      callback(null);
    };
    return { child, calls };
  }
  let current = backend();
  const desktop = createProviderCredentialDesktop({ ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) },
    getMainWindow: () => main, getBackend: () => current.child, isDesktopQualified: () => verdict, now: () => clock });
  t.after(() => desktop.dispose());
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  return { desktop, handlers, event, get backend() { return current; },
    invoke: (action, payload, owner = event) => handlers.get(`pi-gui:provider-credential-${action}`)(owner, payload),
    advance: value => { clock += value; }, qualify: value => { verdict = value; }, destroyMain: () => { destroyed = true; },
    restart() { const previous = current; current = backend(); desktop.resetHandshake('fixture_restart'); return previous; } };
}
const capability = (extra = {}) => ({ ok: true, epoch: 'backend-fixture', stagingEnabled: true, sdkQualified: true,
  nativePersistence: true, storageRepairAvailable: false, ...extra });

test('desktop exposes only status, draft cleanup and native repair handlers', t => {
  const f = fixture(t);
  assert.deepEqual([...f.handlers.keys()].sort(), ['pi-gui:provider-credential-close-draft', 'pi-gui:provider-credential-repair-storage', 'pi-gui:provider-credential-status']);
  assert.equal(f.desktop.openForTest, undefined);
  assert.equal(f.desktop.flow, undefined);
});

test('concurrent status requests share one handshake and a bounded cache', async t => {
  const f = fixture(t), first = f.invoke('status'), second = f.invoke('status');
  assert.equal(f.backend.calls.length, 1);
  f.backend.calls[0].reply(capability());
  assert.equal((await first).keyStaging, true);
  assert.equal((await second).nativePersistence, true);
  assert.equal((await f.invoke('status')).epoch, 'backend-fixture');
  assert.equal(f.backend.calls.length, 1);
  f.advance(1_001);
  const expired = f.invoke('status');
  assert.equal(f.backend.calls.length, 2);
  f.backend.calls[1].reply(capability({ nativePersistence: false }));
  const result = await expired;
  assert.equal(result.nativeCredentialPersistence, false);
  assert.equal(result.keyStaging, true, 'ACL qualification does not block memory staging');
  assert.equal(result.reason, 'storage_unqualified');
  assert.equal(f.backend.child.listenerCount('message'), 0);
});

test('negative capability cache expires and recovers on the same backend', async t => {
  const f = fixture(t), first = f.invoke('status');
  f.backend.calls[0].reply(capability({ sdkQualified: false, nativePersistence: false }));
  const status = await first;
  assert.equal(status.reason, 'sdk_unqualified');
  assert.equal(status.keyInput, true, 'SDK availability cannot disable local typing');
  assert.equal((await f.invoke('status')).keyStaging, false);
  assert.equal(f.backend.calls.length, 1);
  f.advance(1_001);
  const retry = f.invoke('status');
  f.backend.calls[1].reply(capability());
  assert.equal((await retry).keyStaging, true);
});

test('backend restart discards a late capability and cannot replace the next handshake', async t => {
  const f = fixture(t), old = f.invoke('status'), previous = f.restart(), next = f.invoke('status');
  previous.calls[0].reply(capability({ epoch: 'old-backend' }));
  assert.equal((await old).keyStaging, false);
  f.backend.calls[0].reply(capability({ epoch: 'new-backend' }));
  assert.equal((await next).epoch, 'new-backend');
  assert.equal((await f.invoke('status')).epoch, 'new-backend');
  assert.equal(previous.child.listenerCount('message'), 0);
});

test('capability timeout and disconnect remove listeners and permit a later retry', async t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const timedOut = f.invoke('status');
  t.mock.timers.tick(25_000);
  assert.equal((await timedOut).reason, 'bridge_unavailable');
  assert.equal(f.backend.child.listenerCount('message'), 0);
  const retry = f.invoke('status');
  f.backend.child.emit('disconnect');
  assert.equal((await retry).keyStaging, false);
  assert.equal(f.backend.child.listenerCount('message'), 0);
  const recovered = f.invoke('status');
  f.backend.calls.at(-1).reply(capability());
  assert.equal((await recovered).keyStaging, true);
});

test('foreign windows, child frames and window destruction during a probe fail before exposing capabilities', async t => {
  const f = fixture(t);
  assert.equal((await f.invoke('status', undefined, { ...f.event, sender: {} })).code, 'forbidden');
  assert.equal((await f.invoke('status', undefined, { ...f.event, senderFrame: { url: 'https://fixture.invalid/' } })).code, 'forbidden');
  assert.equal(f.backend.calls.length, 0);
  const pending = f.invoke('status');
  f.destroyMain();
  f.backend.calls[0].reply(capability());
  assert.equal((await pending).code, 'forbidden');
});

test('unqualified desktops stay disabled and do not probe the backend', async t => {
  const f = fixture(t);
  for (const reason of ['no_sandbox', 'debug_port', 'debug_pipe', 'debug_inspector', 'backend_unavailable']) {
    f.qualify(reason);
    const status = await f.invoke('status');
    assert.equal(status.reason, reason);
    assert.equal(status.keyStaging, false);
    assert.equal(status.nativePersistence, false);
    assert.equal(status.epoch, null);
  }
  assert.equal(f.backend.calls.length, 0);
});

test('disabled staging is distinct from SDK and persistent storage capability', async t => {
  const f = fixture(t), pending = f.invoke('status');
  f.backend.calls[0].reply(capability({ stagingEnabled: false, nativePersistence: false, sdkQualified: false }));
  const status = await pending;
  assert.equal(status.reason, 'key_input_disabled');
  assert.equal(status.keyStaging, false);
  assert.equal(JSON.stringify(status).includes(process.env.USERPROFILE), false);
});

test('close-draft uses the current backend epoch and rejects arbitrary payloads', async t => {
  const f = fixture(t);
  assert.equal((await f.invoke('close-draft', { draftId: '../real' })).code, 'invalid_request');
  assert.equal((await f.invoke('close-draft', { draftId: 'fixture', input: 'unwanted' })).code, 'invalid_request');
  const pending = f.invoke('close-draft', { draftId: 'fixture-draft' });
  f.backend.calls[0].reply(capability());
  await nextTurn();
  const call = f.backend.calls.at(-1);
  assert.equal(call.frame.action, 'close-draft');
  assert.equal(call.frame.backendEpoch, 'backend-fixture');
  assert.equal(call.frame.draftId, 'fixture-draft');
  call.reply({ ok: true });
  assert.deepEqual(await pending, { ok: true });
});

test('dispose settles pending probes and unregisters every handler', async t => {
  const f = fixture(t), pending = f.invoke('status');
  f.desktop.dispose();
  assert.equal((await pending).code, 'unavailable');
  assert.equal(f.handlers.size, 0);
  assert.equal(f.backend.child.listenerCount('message'), 0);
  f.backend.calls[0].reply(capability());
});
