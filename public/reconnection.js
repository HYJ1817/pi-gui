import { uiText } from './ui-language.js';

// A single app-level action remains reachable even with no selected Runtime.
// Reuse the button on failure so keyboard focus survives the state change.
export function createReconnection({ recover, setRuntimeTransport, setTransportOnline, onReady = () => {}, onVerified = () => {} }) {
  const panel = document.createElement('div');
  panel.id = 'runtime-reconnection';
  panel.className = 'toast';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn tiny ghost';
  panel.append(status, button);
  let current = null;
  // Navigation while disconnected may join only the next SSE opening.
  let nextOpen = Promise.withResolvers();
  function show(attempt, waiting, code) {
    panel.classList.toggle('warn', !waiting);
    status.textContent = waiting
      ? uiText('正在核对会话，核对完成后可停止任务。', 'Checking sessions. You can stop tasks after verification.')
      : (code === 'cancelled' ? uiText('已结束等待。', 'Stopped waiting. ')
        : code === 'round_timeout' ? uiText('会话核对超时。', 'Session check timed out. ')
        : code === 'read_timeout' ? uiText('读取会话超时。', 'Session read timed out. ')
        : uiText('会话核对失败。', 'Session check failed. '))
        + uiText('执行状态未知，重新核对后可停止任务。', 'Task status unknown. Check again before stopping.');
    button.textContent = waiting ? uiText('结束等待', 'Stop waiting') : uiText('重新核对', 'Check again');
    button.onclick = () => {
      if (current !== attempt) return;
      if (waiting) recover.cancel();
      else void start(attempt.epoch, true);
    };
    if (!panel.isConnected) {
      const header = document.querySelector('#workspace > .stage-head');
      if (header) header.after(panel);
      else document.body.prepend(panel);
    }
  }
  function start(epoch, retry = false) {
    const attempt = current = { epoch };
    attempt.promise = verify(attempt, retry);
    nextOpen?.resolve(attempt.promise);
    nextOpen = null;
    return attempt.promise;
  }
  async function verify(attempt, retry) {
    const { epoch } = attempt;
    setRuntimeTransport({ online: false, recovering: true });
    if (!retry) setTransportOnline(true, true);
    const promise = recover(epoch);
    // Avoid flashing a banner during an ordinary fast connection.
    const timer = setTimeout(() => { if (current === attempt) show(attempt, true); }, 350);
    if (panel.isConnected) show(attempt, true);
    const ok = await promise;
    clearTimeout(timer);
    if (current !== attempt || !globalThis.document) return false;
    if (!retry) setTransportOnline(true, false);
    if (!ok) {
      setRuntimeTransport({ online: false, recovering: false, failed: true });
      show(attempt, false, recover.failure());
      return false;
    }
    current = null;
    panel.remove();
    setRuntimeTransport({ online: true, recovering: false, readOnly: retry });
    onVerified();
    if (!retry) onReady(epoch);
    return true;
  }
  function disconnect(epoch) {
    nextOpen?.resolve(false);
    nextOpen = Promise.withResolvers();
    current = null;
    panel.remove();
    recover.invalidate(epoch);
    setTransportOnline(false, false);
    setRuntimeTransport({ online: false, recovering: false });
  }
  return { start, disconnect, pending: () => current?.promise ?? nextOpen?.promise };
}
