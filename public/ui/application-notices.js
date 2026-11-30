/* The inbox projects active application conditions, not a second toast log.
 * Producers can only toggle fixed summaries: no session text, paths, callbacks,
 * timestamps or persisted history cross a workspace boundary. */
const summaries = {
  transport: '与 Pi GUI 后端连接断开',
  environment: '运行环境需要配置',
  guiUpdate: 'Pi GUI 有新版本',
  piUpdate: 'Pi 运行时有新版本',
};
const active = new Set();
const listeners = new Set();

export function setApplicationNotice(key, visible) {
  if (!Object.hasOwn(summaries, key) || active.has(key) === visible) return;
  if (visible) active.add(key);
  else active.delete(key);
  for (const listener of listeners) listener();
}

export function applicationNotices() {
  return Object.entries(summaries).filter(([key]) => active.has(key)).map(([key, text]) => ({ key, text }));
}

export function subscribeApplicationNotices(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
