/* Inline credential desktop status and native storage repair controller.
 * Input values belong to the form; this module carries only capabilities and IDs. */
export const CREDENTIAL_REASON = Object.freeze({
  sdk_unqualified: '当前 Pi 的凭据接口不可用，暂时无法保存或使用 API Key。可继续编辑输入；请在环境设置确认 Pi 安装后重试。',
  storage_unqualified: '凭据存储权限需要修复。修复前会显示影响范围，并由你确认。',
  storage_repair_failed: '权限修复未完成，请重试。',
  web: 'API Key 输入仅在桌面版可用；网页版可在高级设置配置环境变量引用。',
  unqualified: '当前桌面环境未通过安全资格检查，API Key 输入已禁用。',
  debug_port: '检测到远程调试端口（--remote-debugging-port），API Key 输入已禁用。',
  debug_pipe: '检测到远程调试管道（--remote-debugging-pipe），API Key 输入已禁用。',
  debug_inspector: '检测到主进程调试器（--inspect / --inspect-brk / NODE_OPTIONS），API Key 输入已禁用。',
  sandbox_disabled: '检测到 ELECTRON_DISABLE_SANDBOX，沙箱不可证明，API Key 输入已禁用。',
  single_process: '检测到 --single-process（失去进程隔离），API Key 输入已禁用。',
  web_security_disabled: '检测到 --disable-web-security，API Key 输入已禁用。',
  backend_unavailable: '后端未以直属子进程连接，API Key 输入已禁用。',
  no_sandbox: '检测到 --no-sandbox（沙箱已关闭），API Key 输入已禁用。',
  key_input_disabled: '后端已禁用密钥输入功能（管理员设置了 PI_GUI_PROVIDER_KEY_INPUT=0）。',
  bridge_unavailable: '后端私有凭据桥不可用；请确认桌面应用已连接后端，然后重试。',
  config_busy: '供应商配置正在被其他操作占用，请稍后重试。',
  oauth_conflict: '目标槽位已有 OAuth 登录，需要再次确认后才能替换。',
  unsupported: '当前环境不支持 API Key 输入。',
});

export function desktopCredentialBridge(scope = globalThis) {
  const bridge = scope?.piGuiDesktop?.providerCredentials;
  return bridge && typeof bridge.status === 'function' ? bridge : null;
}

export function createCredentialController({ bridge = desktopCredentialBridge() } = {}) {
  let state = { bridge: Boolean(bridge), available: Boolean(bridge), phase: 'idle', reason: '', lastError: '',
    keyInput: false, stagingEnabled: false, sdkQualified: false, keyStaging: false, nativePersistence: false, epoch: null,
    reasonCode: null, storageRepairAvailable: false, storageRepairError: '' };
  let disposed = false;
  let probing = null;
  let repairing = false;
  const listeners = new Set();
  const notify = patch => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) {
      try { listener(state); } catch { /* A view cannot break the controller. */ }
    }
    return state;
  };
  const unavailable = reasonCode => notify({ available: false, keyInput: false, stagingEnabled: false, sdkQualified: false,
    keyStaging: false, nativePersistence: false, epoch: null, phase: 'unsupported', reasonCode,
    storageRepairAvailable: false, reason: CREDENTIAL_REASON[reasonCode] || CREDENTIAL_REASON.unsupported });

  function probe() {
    if (disposed) return Promise.resolve(state);
    if (probing) return probing;
    if (!bridge) return Promise.resolve(unavailable('web'));
    probing = (async () => {
      try {
        const status = await bridge.status();
        if (disposed) return state;
        if (status?.ok !== true) return unavailable('bridge_unavailable');
        const stagingEnabled = status.stagingEnabled === true;
        const sdkQualified = status.sdkQualified === true;
        const keyStaging = status.keyStaging === true && stagingEnabled && sdkQualified;
        const keyInput = (status.keyInput ?? status.keyStaging) === true && stagingEnabled;
        const nativePersistence = status.nativePersistence === true;
        const reasonCode = status.reason || (keyStaging ? null : 'unsupported');
        return notify({ available: typeof status.epoch === 'string', phase: 'idle', keyInput, stagingEnabled, sdkQualified,
          keyStaging, nativePersistence, epoch: typeof status.epoch === 'string' ? status.epoch : null,
          reasonCode, storageRepairAvailable: !nativePersistence && status.storageRepairAvailable === true &&
            typeof bridge.repairStorage === 'function',
          ...(nativePersistence ? { storageRepairError: '' } : {}),
          reason: reasonCode === 'desktop_unqualified' ? CREDENTIAL_REASON.unqualified : CREDENTIAL_REASON[reasonCode] || '' });
      } catch { return disposed ? state : unavailable('bridge_unavailable'); }
    })().finally(() => { probing = null; });
    return probing;
  }

  async function repairStorage() {
    if (disposed) return { ok: false, code: 'closed', cancelled: true };
    if (repairing) return { ok: false, code: 'busy' };
    if (!state.storageRepairAvailable || typeof bridge?.repairStorage !== 'function') return { ok: false, code: 'unsupported' };
    repairing = true;
    try {
      const result = await bridge.repairStorage();
      if (disposed) return { ok: false, code: 'closed', cancelled: true };
      if (result?.ok === true) { notify({ lastError: '', storageRepairError: '' }); return { ok: true }; }
      if (result?.code === 'cancelled') return { ok: false, code: 'cancelled', cancelled: true };
      notify({ lastError: 'storage_repair_failed', storageRepairError: CREDENTIAL_REASON.storage_repair_failed });
      return { ok: false, code: 'storage_repair_failed' };
    } catch {
      if (!disposed) notify({ lastError: 'storage_repair_failed', storageRepairError: CREDENTIAL_REASON.storage_repair_failed });
      return { ok: false, code: 'storage_repair_failed' };
    } finally { repairing = false; }
  }

  async function closeDraft(draftId) {
    if (!bridge || typeof bridge.closeDraft !== 'function' || !draftId) return { ok: false, code: 'unsupported' };
    try { return await bridge.closeDraft({ draftId }); }
    catch { return { ok: false, code: 'unavailable' }; }
  }

  return {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    probe,
    repairStorage,
    closeDraft,
    dispose() { if (disposed) return; disposed = true; listeners.clear(); },
  };
}
