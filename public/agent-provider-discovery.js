import { chatProfile } from './agent-selector.js';

const freshMs = 30 * 1000;
const expiryMs = 5 * 60 * 1000;

// One display snapshot per window. A menu still probes before selection,
// but a visit to settings can use that response or join the same request.
// Pi state, update tickets and local visibility preferences are never cached.
export function createProviderDiscovery(now = Date.now) {
  let active;
  function bind(key, current, request) {
    if (active?.key !== key) active = { key };
    const slot = active;
    const valid = () => slot === active && current();
    function preview() {
      if (!valid() || !slot.result) return null;
      const age = now() - slot.checkedAt;
      if (age < 0 || age >= expiryMs) return null;
      return { result: slot.result, checkedAt: slot.checkedAt, selected: slot.selected,
        stale: age >= freshMs || !!slot.pending };
    }
    async function probe() {
      if (!valid()) throw Error('stale_workspace');
      if (slot.pending) return slot.pending;
      slot.pending = (async () => {
        const result = await request();
        chatProfile(result);
        if (!result.catalog) throw Error('catalog');
        if (valid()) {
          slot.result = result;
          slot.checkedAt = now();
        }
        return result;
      })();
      try { return await slot.pending; }
      catch (error) {
        slot.result = null;
        throw error;
      } finally { slot.pending = null; }
    }
    function remember(id) {
      if (valid()) slot.selected = id;
    }
    return { preview, probe, remember };
  }
  return { bind, clear() { active = null; } };
}
