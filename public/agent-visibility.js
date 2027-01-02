// Menu visibility is a device preference, never an execution grant.
const key = id => 'pi-gui.agent-hidden.v1.' + id;
export function agentVisible(id) {
  try { return localStorage.getItem(key(id)) !== '1'; } catch { return true; }
}
export function setAgentVisible(id, visible) {
  if (visible) localStorage.removeItem(key(id));
  else localStorage.setItem(key(id), '1');
}

// Model IDs alone are ambiguous across Pi services and CLI drivers. Use one
// write for a whole batch so a storage failure cannot apply half the list.
const hiddenKey = 'pi-gui.hidden-agent-models.v1';
const modelKey = ({ agent, provider, id }) => JSON.stringify([agent, provider, id]);
function readHidden() {
  const saved = JSON.parse(localStorage.getItem(hiddenKey) || '[]');
  return new Set(Array.isArray(saved) ? saved.filter(key => typeof key === 'string') : []);
}

export function modelVisibility() {
  let hidden;
  try { hidden = readHidden(); } catch { return () => true; }
  return model => !hidden.has(modelKey(model));
}

export function setModelsVisible(models, visible) {
  const hidden = readHidden();
  for (const model of models) {
    if (visible) hidden.delete(modelKey(model));
    else hidden.add(modelKey(model));
  }
  if (hidden.size) localStorage.setItem(hiddenKey, JSON.stringify([...hidden]));
  else localStorage.removeItem(hiddenKey);
}
