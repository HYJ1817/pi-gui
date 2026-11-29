/* Shared authorization URL guard. Pi owns credentials and OAuth; the targeted
 * provider-management dialogs consume only the backend's safe snapshots. */
export function safeAuthUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
    for (const key of url.searchParams.keys()) {
      if (/(?:token|secret|password|api[_-]?key|credential|^code$)/i.test(key)) return null;
    }
    if (/(?:sk-[a-z0-9]{12}|bearer%?20)/i.test(url.href)) return null;
    return url.href;
  } catch { return null; }
}
