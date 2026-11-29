/* Local presentation only. This owner never changes theme, Pi or server settings.
 * theme-init.js mirrors the key/normalizer/apply contract before first paint. */
export const SURFACE_OPACITY_KEY = 'pi-gui.surface-opacity.v1';
export const SURFACE_OPACITY_DEFAULT = 80;
export const SURFACE_OPACITY_MIN = 40;
export const SURFACE_OPACITY_MAX = 100;
export const SURFACE_OPACITY_STEP = 1;

export function normalizeSurfaceOpacity(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value.trim()))) {
    return SURFACE_OPACITY_DEFAULT;
  }
  const number = Number(value);
  return Number.isFinite(number)
    ? Math.max(SURFACE_OPACITY_MIN, Math.min(SURFACE_OPACITY_MAX, Math.round(number)))
    : SURFACE_OPACITY_DEFAULT;
}

function localStore(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage; } catch { return null; }
}

function readPreference(storage) {
  try {
    if (typeof storage?.getItem !== 'function') return { opacity: SURFACE_OPACITY_DEFAULT, persisted: false };
    return { opacity: normalizeSurfaceOpacity(storage.getItem(SURFACE_OPACITY_KEY)), persisted: true };
  } catch {
    return { opacity: SURFACE_OPACITY_DEFAULT, persisted: false };
  }
}

export function readSurfaceOpacity(storage) {
  return readPreference(localStore(storage)).opacity;
}

export function applySurfaceOpacity(value, root = globalThis.document?.documentElement) {
  const opacity = normalizeSurfaceOpacity(value);
  root?.style.setProperty('--ds-glass-opacity', `${opacity}%`);
  if (root) root.dataset.surfaceOpacity = String(opacity);
  return opacity;
}

export function createSurfacePreferences({
  storage,
  root = globalThis.document?.documentElement,
  eventTarget = globalThis.window
} = {}) {
  const store = localStore(storage);
  const listeners = new Set();
  let state = readPreference(store);
  let disposed = false;
  applySurfaceOpacity(state.opacity, root);

  const snapshot = () => ({ ...state });
  function publish() {
    for (const listener of listeners) listener(snapshot());
  }

  function setOpacity(value) {
    if (disposed) return { ok: false, ...snapshot() };
    const opacity = normalizeSurfaceOpacity(value);
    try {
      if (typeof store?.setItem !== 'function') throw new Error('Presentation storage unavailable');
      // Commit before painting. A failed write never leaves an unsaved preview
      // behind, including when the user closes the page during a slider drag.
      store.setItem(SURFACE_OPACITY_KEY, String(opacity));
    } catch {
      state = { ...state, persisted: false };
      publish();
      return { ok: false, ...snapshot() };
    }
    state = { opacity, persisted: true };
    applySurfaceOpacity(opacity, root);
    publish();
    return { ok: true, ...snapshot() };
  }

  function onStorage(event) {
    if (disposed || (event.key !== null && event.key !== SURFACE_OPACITY_KEY)) return;
    if (event.storageArea && event.storageArea !== store) return;
    // Read the latest persisted value, rather than replaying a delayed event.
    state = readPreference(store);
    applySurfaceOpacity(state.opacity, root);
    publish();
  }
  eventTarget?.addEventListener('storage', onStorage);

  return {
    snapshot,
    setOpacity,
    reset: () => setOpacity(SURFACE_OPACITY_DEFAULT),
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      eventTarget?.removeEventListener('storage', onStorage);
      listeners.clear();
    }
  };
}

let preferences = null;

export function initSurfacePreferences() {
  if (!preferences) preferences = createSurfacePreferences();
  return preferences;
}

export function surfacePreferences() {
  return initSurfacePreferences();
}
