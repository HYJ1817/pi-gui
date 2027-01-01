// Menu visibility is a device preference, never an execution grant.
const key = id => 'pi-gui.agent-hidden.v1.' + id;
export function agentVisible(id) {
  try { return localStorage.getItem(key(id)) !== '1'; } catch { return true; }
}
export function setAgentVisible(id, visible) {
  if (visible) localStorage.removeItem(key(id));
  else localStorage.setItem(key(id), '1');
}
