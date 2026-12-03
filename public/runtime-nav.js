/* 候选会话只提交导航意图：选中由组合根校验，后台资源焦点由 createSessionFocus 同步。 */
let focusHandler = null;

export function setRuntimeFocusHandler(fn) { focusHandler = typeof fn === 'function' ? fn : null; }

export async function focusRuntimeById(conversationId, { isCurrent = () => true } = {}) {
  if (isCurrent()) return focusHandler?.(conversationId);
}
