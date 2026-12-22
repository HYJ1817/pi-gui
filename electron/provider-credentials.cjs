'use strict';

/* Desktop qualification and private backend control for inline credentials.
 * New Key input stays in the provider renderer and uses credential-stage HTTP.
 * This module owns only capability, draft cleanup and native storage repair. */
const BACKEND_TIMEOUT_MS = 25_000;
const STATUS_CACHE_MS = 1_000;

function opaqueId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value) && value !== '.' && value !== '..';
}

function createProviderCredentialDesktop({ ipcMain, dialog, getMainWindow, getBackend,
  isDesktopQualified, logEvent = () => {}, now = Date.now }) {
  let handshake = null;
  let handshakePending = null;
  let generation = 0;
  let sequence = 0;
  let disposed = false;
  let repairing = false;
  const handlers = new Map();
  const pendingCalls = new Set();

  function qualification() {
    try { return isDesktopQualified(); } catch { return false; }
  }

  function mainWindowAllowed(event) {
    const parent = getMainWindow();
    if (!parent || parent.isDestroyed() || event?.sender !== parent.webContents ||
        event.senderFrame !== parent.webContents.mainFrame) return false;
    try { return new URL(event.senderFrame.url).origin === new URL(parent.webContents.getURL()).origin; }
    catch { return false; }
  }

  function backendCall(frame, child = getBackend()) {
    if (disposed || !child || child.connected !== true) return Promise.resolve({ ok: false, code: 'backend_unavailable' });
    const id = ++sequence;
    return new Promise(resolve => {
      let done = false;
      const finish = value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        child.removeListener('message', onMessage);
        child.removeListener('exit', onExit);
        child.removeListener('disconnect', onExit);
        pendingCalls.delete(cancel);
        resolve(value);
      };
      const onMessage = message => {
        if (message?.type === 'provider-credential' && message.id === id) {
          const { type, id: _ignored, ...result } = message;
          finish(result);
        }
      };
      const onExit = () => finish({ ok: false, code: 'backend_unavailable' });
      const cancel = () => finish({ ok: false, code: 'backend_unavailable' });
      const timer = setTimeout(() => finish({ ok: false, code: 'backend_timeout' }), BACKEND_TIMEOUT_MS);
      child.on('message', onMessage);
      child.once('exit', onExit);
      child.once('disconnect', onExit);
      pendingCalls.add(cancel);
      try { child.send({ type: 'provider-credential', id, ...frame }, error => { if (error) onExit(); }); }
      catch { onExit(); }
    });
  }

  function ensureHandshake({ fresh = false } = {}) {
    const child = getBackend();
    if (disposed || !child?.connected) return Promise.resolve(null);
    if (handshakePending?.child === child) return handshakePending.promise;
    if (!fresh && handshake?.child === child && handshake.expiresAt > now()) return Promise.resolve(handshake);
    const ownerGeneration = generation;
    const operation = { child, promise: null };
    operation.promise = (async () => {
      const reply = await backendCall({ action: 'capability', requestId: `cap-${++sequence}`, backendEpoch: 'handshake' }, child);
      if (disposed || generation !== ownerGeneration || child !== getBackend() || !child.connected ||
          reply?.ok !== true || !opaqueId(reply.epoch)) return null;
      handshake = { epoch: reply.epoch, stagingEnabled: reply.stagingEnabled === true,
        sdkQualified: reply.sdkQualified === true, nativePersistence: reply.nativePersistence === true,
        storageRepairAvailable: reply.storageRepairAvailable === true, child, expiresAt: now() + STATUS_CACHE_MS };
      return handshake;
    })().finally(() => { if (handshakePending === operation) handshakePending = null; });
    handshakePending = operation;
    return operation.promise;
  }

  function resetHandshake(reason) {
    generation += 1;
    handshake = null;
    handshakePending = null;
    for (const cancel of [...pendingCalls]) cancel();
    if (reason) logEvent('electron.provider_credential_reset', { reason });
  }

  async function statusHandler(event) {
    if (!mainWindowAllowed(event)) return { ok: false, code: 'forbidden' };
    if (disposed) return { ok: false, code: 'unavailable' };
    const current = qualification() === true ? await ensureHandshake() : null;
    if (!mainWindowAllowed(event)) return { ok: false, code: 'forbidden' };
    if (disposed) return { ok: false, code: 'unavailable' };
    const verdict = qualification();
    const ready = verdict === true && current?.child === getBackend() && current?.child?.connected === true;
    const stagingEnabled = ready && current.stagingEnabled === true;
    const sdkQualified = ready && current.sdkQualified === true;
    const nativePersistence = ready && current.nativePersistence === true;
    return { ok: true, keyInput: stagingEnabled, stagingEnabled, sdkQualified, keyStaging: stagingEnabled && sdkQualified,
      nativePersistence, nativeCredentialPersistence: nativePersistence, epoch: ready ? current.epoch : null,
      storageRepairAvailable: ready && current.storageRepairAvailable === true && typeof dialog?.showMessageBox === 'function',
      reason: verdict !== true ? typeof verdict === 'string' && verdict ? verdict : 'desktop_unqualified'
        : !ready ? 'bridge_unavailable' : !stagingEnabled ? 'key_input_disabled' : !sdkQualified ? 'sdk_unqualified'
          : !nativePersistence ? 'storage_unqualified' : null };
  }

  async function repairStorageHandler(event, payload) {
    if (!mainWindowAllowed(event)) return { ok: false, code: 'forbidden' };
    if (payload !== undefined && payload !== null) return { ok: false, code: 'invalid_request' };
    if (qualification() !== true || typeof dialog?.showMessageBox !== 'function' || disposed) return { ok: false, code: 'unsupported' };
    if (repairing) return { ok: false, code: 'config_busy' };
    repairing = true;
    try {
      const parent = getMainWindow();
      const current = await ensureHandshake({ fresh: true });
      if (!current?.storageRepairAvailable || !current.sdkQualified || !current.stagingEnabled) return { ok: false, code: 'unsupported' };
      const ownerGeneration = generation;
      const plan = await backendCall({ action: 'plan-storage-repair', requestId: `repair-plan-${++sequence}`, backendEpoch: current.epoch }, current.child);
      if (plan?.ok !== true || !opaqueId(plan.planId) || !Number.isFinite(plan.expiresAt) || plan.expiresAt <= now() ||
          !Array.isArray(plan.targets) || plan.targets.length > 64 || !mainWindowAllowed(event) || qualification() !== true ||
          disposed || generation !== ownerGeneration || current.child !== getBackend() || !current.child.connected) return { ok: false, code: 'storage_unqualified' };
      const details = plan.targets.map(target => `${String(target.path)}\n  ${target.principals?.join('、') || ''}\n  限制：${target.rights?.join('、') || ''}`).join('\n\n');
      const answer = await dialog.showMessageBox(parent, { type: 'warning', title: '修复凭据存储权限',
        message: '仅限制下列目录节点的其他账户危险权限。是否继续？',
        detail: `${details}\n\n凭据文件：${String(plan.authPath || '')}\n将保留 Pi 格式与原有凭据，通过原生文件锁加固该文件的私有权限；必要时更换文件身份。\n不递归修改用户目录、不改变子项继承规则、不移动 Pi 会话。目录节点上的删除/权限更改能力会对列出的账户受限，可能影响这些账户管理该节点。\n权限修复不撤销历史已打开的句柄；若怀疑旧 Key 已暴露，请更换。`,
        buttons: ['取消', '修复权限'], defaultId: 0, cancelId: 0, noLink: true });
      if (answer.response !== 1) return { ok: false, code: 'cancelled' };
      if (!mainWindowAllowed(event) || getMainWindow() !== parent || qualification() !== true || disposed || generation !== ownerGeneration ||
          current.child !== getBackend() || !current.child.connected || plan.expiresAt <= now()) return { ok: false, code: 'unavailable' };
      const result = await backendCall({ action: 'repair-storage', requestId: `repair-${++sequence}`, backendEpoch: current.epoch, planId: plan.planId }, current.child);
      handshake = null;
      return result?.ok === true ? { ok: true } : { ok: false, code: 'storage_unqualified' };
    } catch { return { ok: false, code: 'unavailable' }; }
    finally { repairing = false; }
  }

  async function closeDraftHandler(event, payload) {
    if (!mainWindowAllowed(event)) return { ok: false, code: 'forbidden' };
    if (disposed) return { ok: false, code: 'unavailable' };
    if (!opaqueId(payload?.draftId) || Object.keys(payload).some(key => key !== 'draftId')) return { ok: false, code: 'invalid_request' };
    if (qualification() !== true) return { ok: false, code: 'unsupported', reason: 'desktop_unqualified' };
    const current = await ensureHandshake();
    if (!mainWindowAllowed(event)) return { ok: false, code: 'forbidden' };
    if (disposed || qualification() !== true || !current || current.child !== getBackend() || !current.child.connected) {
      return { ok: false, code: 'unsupported', reason: 'bridge_unavailable' };
    }
    const reply = await backendCall({ action: 'close-draft', requestId: `close-${++sequence}`,
      backendEpoch: current.epoch, draftId: payload.draftId }, current.child);
    return reply?.ok === true ? { ok: true } : { ok: false, code: reply?.code ?? 'unavailable' };
  }

  for (const [channel, handler] of [['status', statusHandler], ['repair-storage', repairStorageHandler], ['close-draft', closeDraftHandler]]) {
    const name = `pi-gui:provider-credential-${channel}`;
    ipcMain.handle(name, handler);
    handlers.set(name, handler);
  }
  return {
    resetHandshake,
    dispose() {
      if (disposed) return;
      disposed = true;
      resetHandshake();
      for (const channel of handlers.keys()) ipcMain.removeHandler(channel);
      handlers.clear();
    },
  };
}

module.exports = { createProviderCredentialDesktop };
