// 本次运行中的项目展开状态；不写配置或磁盘。
const expanded = new Map();
export function projectExpanded(path, current = false) {
  if (!expanded.has(path)) expanded.set(path, current);
  return expanded.get(path);
}
export function setProjectExpanded(path, value) {
  expanded.set(path, Boolean(value));
}
// The real list stays mounted. During a visual exit it must already be out of the tab order.
export function paintProjectDisclosure(box, trigger, open, animate = false) {
  if (!open && box.contains(box.ownerDocument.activeElement)) trigger?.focus({ preventScroll: true });
  box.classList.toggle('pj-disclosure-motion', animate);
  box.toggleAttribute('inert', !open);
  box.hidden = !open;
  trigger?.setAttribute('aria-expanded', String(open));
}
export function pruneProjectExpansion(paths) {
  for (const key of expanded.keys()) if (!paths.includes(key)) expanded.delete(key);
}
