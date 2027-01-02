const labels = new Map([['codex', 'Codex'], ['pi', 'Pi'], ['claude', 'Claude Code'], ['gemini', 'Gemini CLI'], ['opencode', 'OpenCode']]);
export const reviewerIds = Object.freeze([...labels.keys()]);
export const reviewerName = id => labels.get(id) ?? id;
export const externalAgent = id => labels.has(id) && !['codex', 'pi'].includes(id);

// The primary chat exposes the project Pi runtime and full-access native
// drivers. The legacy isolated Pi reviewer remains an internal compatibility
// path, so it must not leak into the main model picker or provider settings.
export const mainChatAgent = id => id === 'codex' || externalAgent(id);
export const mainChatEntry = entry => mainChatAgent(entry?.driver?.id) && entry?.row?.permission === 'full';

const serviceId = ({ entry }) => entry.row.provider;
const serviceName = item => item.entry.provider?.name || serviceId(item);

// A compact name is a display fallback only. Never shorten a project
// provider's own title or parse a display string to reconstruct a route.
const names = new Map([
  ['grok/grok-4.7', 'Grok 4.7'],
  ['workbuddy/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
  ['raccoon/sn-deepseek-v4-1-flash-1214', 'DeepSeek V4.1 Flash 1214'],
]);
export function modelName({ id, name, agent }) {
  const label = name?.trim();
  if (label && label !== id) return label;
  if (agent === 'pi-runtime') return id;
  return names.get(agent === 'pi' ? id?.replace(/^magpie\//, '') : id) || id;
}

function distinguish(rows) {
  // A service display name may itself be shared by different providers.
  let services = Map.groupBy(rows, serviceName);
  if (services.size < new Set(rows.map(serviceId)).size) services = Map.groupBy(rows, serviceId);
  for (const [service, routes] of services) {
    const drivers = Map.groupBy(routes, item => item.entry.driver.id);
    const names = new Set(routes.map(({ entry }) => entry.driver.name || entry.driver.id));
    for (const item of routes) {
      const { driver, row } = item.entry;
      const parts = [];
      if (services.size > 1 || drivers.size === 1) parts.push(service);
      if (drivers.size > 1 || !service) parts.push(driver.name || driver.id);
      if (names.size < drivers.size) parts.push(driver.id);
      if (drivers.get(driver.id).length > 1) parts.push(row.id);
      item.source = parts.filter(Boolean).join(' · ');
    }
  }
}

// agentDirectory owns eligibility and identity. Check key collisions across
// the whole directory so a filter can never make an ambiguous key selectable.
export function modelList(entries, { agent = '', query = '', favorites = [], searchText } = {}) {
  const counts = new Map();
  for (const { key } of entries) counts.set(key, (counts.get(key) || 0) + 1);
  const saved = new Set(favorites);
  const terms = query.toLowerCase().match(/\S+/g);
  const rows = [];
  for (const entry of entries) {
    const { key, row, driver, provider } = entry;
    if (entry.available !== true || typeof key !== 'string' || !key.trim() || counts.get(key) !== 1) continue;
    const favorite = saved.has(key);
    const label = modelName(row);
    if (terms) {
      const text = [label, row.name, row.id, driver.name, driver.id, provider?.name, row.provider,
        searchText?.(entry)].join(' ').toLowerCase();
      if (!terms.every(term => text.includes(term))) continue;
    } else if (agent === 'favorites' ? !favorite : agent && agent !== driver.id) continue;
    rows.push({ entry, label, source: '', favorite });
  }
  for (const matches of Map.groupBy(rows, item => item.label).values()) {
    if (matches.length > 1) distinguish(matches);
  }
  return rows;
}
