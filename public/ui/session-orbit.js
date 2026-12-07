const visibilityOwners = new WeakMap();

function visibilityOwner(doc) {
  let shared = visibilityOwners.get(doc);
  if (shared) return shared;
  const view = doc.defaultView;
  const media = view?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const records = new Map();
  let focused = true;
  const intersection = view?.IntersectionObserver ? new view.IntersectionObserver(entries => {
    for (const entry of entries) {
      const record = records.get(entry.target);
      if (!record) continue;
      record.visible = entry.isIntersecting && entry.intersectionRatio > 0;
      sync(record);
    }
  }) : null;

  function sync(record) {
    const { element } = record;
    if (!element.isConnected) {
      element.dataset.playing = 'false';
      if (record.mounted) record.dispose();
      return;
    }
    record.mounted = true;
    const style = view.getComputedStyle(element);
    const playing = record.visible && focused && !doc.hidden && !media?.matches && !element.closest('[hidden],[inert]')
      && element.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    element.dataset.playing = String(Boolean(playing));
  }

  function syncAll() { for (const record of [...records.values()]) sync(record); }
  function blur() { focused = false; syncAll(); }
  function focus() { focused = true; syncAll(); }
  function disposeAll() { for (const record of [...records.values()]) record.dispose(); }
  const mutation = view?.MutationObserver ? new view.MutationObserver(changes => {
    for (const record of [...records.values()]) {
      if (!record.element.isConnected || changes.some(change => change.target.contains(record.element))) sync(record);
    }
  }) : null;
  mutation?.observe(doc.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['hidden', 'inert', 'class', 'style'] });
  doc.addEventListener('visibilitychange', syncAll);
  view?.addEventListener('resize', syncAll);
  view?.addEventListener('blur', blur);
  view?.addEventListener('focus', focus);
  view?.addEventListener('pagehide', disposeAll);
  media?.addEventListener?.('change', syncAll);
  shared = {
    add(element) {
      const record = { element, mounted: false, visible: false, disposed: false, dispose() {
        if (record.disposed) return;
        record.disposed = true;
        element.dataset.playing = 'false';
        intersection?.unobserve(element);
        records.delete(element);
        if (records.size) return;
        intersection?.disconnect();
        mutation?.disconnect();
        doc.removeEventListener('visibilitychange', syncAll);
        view?.removeEventListener('resize', syncAll);
        view?.removeEventListener('blur', blur);
        view?.removeEventListener('focus', focus);
        view?.removeEventListener('pagehide', disposeAll);
        media?.removeEventListener?.('change', syncAll);
        visibilityOwners.delete(doc);
      } };
      records.set(element, record);
      intersection?.observe(element);
      sync(record);
      return record;
    },
  };
  visibilityOwners.set(doc, shared);
  return shared;
}

export function createSessionOrbit(doc = document) {
  const element = doc.createElement('span');
  element.className = 'session-orbit';
  element.dataset.playing = 'false';
  element.setAttribute('aria-hidden', 'true');
  for (const name of ['a', 'b']) {
    const star = doc.createElement('span');
    star.className = 'session-orbit-star session-orbit-star-' + name;
    element.append(star);
  }
  const record = visibilityOwner(doc).add(element);
  return { element, get disposed() { return record.disposed; }, dispose: record.dispose };
}
