/* 服务启停是 GUI 元数据，不是 Pi 的模型目录。只投影明确停用的标识，
 * 不改变会话选中值、最近使用记录或任何 Runtime/Classic 的原始模型。
 * 独立视图未接入管理页时直接使用调用方目录。正式应用启动时，loadProviders
 * 在发出首次请求前同步设为 loading，不能把未读取误当成“全部启用”。 */
let disabled = new Set();
let phase = 'standalone';
let retry = null;

function publish(next, nextPhase) {
  if (nextPhase === phase && next.size === disabled.size && [...next].every(id => disabled.has(id))) return;
  disabled = next;
  phase = nextPhase;
  if (globalThis.document) document.dispatchEvent(new window.CustomEvent('pi-gui:provider-visibility-change'));
}

export function beginPickerProvidersRead(reload) {
  if (phase === 'ready') return;
  retry = reload;
  publish(disabled, 'loading');
}

export function failPickerProvidersRead() {
  if (phase !== 'ready') publish(disabled, 'error');
}

export function pickerProvidersNotice() {
  if (phase === 'loading') return { message: '正在读取供应商状态…', retryable: false };
  if (phase === 'error') return { message: '暂时无法读取供应商状态。', retryable: true };
  return null;
}

export function retryPickerProviders() {
  if (phase === 'error') retry?.();
}

export function pickerProviderEnabled(providerId) {
  return (phase === 'ready' || phase === 'standalone') && !disabled.has(providerId);
}

// 只接受管理页已核对请求代次的完整服务列表，不读目录卡片的登录可用性。
// 失败或结构不完整的响应不能使刚刚停用的服务重新出现。
export function replacePickerProviders(services) {
  if (!Array.isArray(services) || services.some(s => typeof s?.providerId !== 'string'
      || !s.providerId || typeof s.enabled !== 'boolean')) return failPickerProvidersRead();
  retry = null;
  publish(new Set(services.filter(s => !s.enabled).map(s => s.providerId)), 'ready');
}

// 只应用与提交目标一致的落盘回执。紧随其后的列表读取可能延迟或失败。
export function applyPickerServiceReceipt(result, { providerId, enabled }) {
  if (result?.saved !== true || result.legacy || result.serviceId !== providerId
      || !providerId || typeof enabled !== 'boolean') return;
  const next = new Set(disabled);
  if (enabled) next.delete(providerId); else next.add(providerId);
  publish(next, phase);
}
