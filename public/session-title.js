/* 顶部会话标题的投影规则（纯函数，无 DOM / 无状态）。
 *
 * 标题只有一个权威来源：后端 `sessions` 列表里**当前这条**会话的标题。
 * 那一条已经由后端按统一优先级裁决过（pi-GUI 手动标题 / 确认采纳 > Pi 原生
 * 手动名 > 自动标题 > 首条用户消息 > 默认），并带 `titleRevision`。
 *
 * 顶部**不再**用 `get_state.sessionName` 覆盖它：原生名只是后端裁决的输入
 * 之一，用户确认过的 AI 标题可以合法地压过原生名，前端再按「原生名优先」
 * 画一次就会让顶栏与侧栏分叉，刷新后旧标题还会回来。
 *
 * `expectedKey` 是用户刚刚切过去的那条会话的稳定 ID：列表请求可能比
 * switch_session 晚回来、甚至带回旧的 current 标记，这时只能认 expectedKey
 * 那一条；找不到就保持切换应答里的标题，绝不把另一条会话的标题画到顶部。
 */
const BLANK_TITLES = new Set(['（还没有消息）', '新会话（还没有消息）']);
const PRIMARY_TITLE_LIMIT = 80;
const PRIMARY_SENSITIVE = /(?:api[_-]?key|access[_-]?key|password|secret|token|authorization|cookie|credential)\s*[:=]|\b(?:sk|rk|pk)-[a-z0-9_-]{8,}|-----BEGIN .*KEY/i;

// Keep only bounded display metadata outside the conversation. Attachments
// follow the question and can contain arbitrary text, including closing tags.
export function primarySessionPreview(state) {
  const first = state?.turns?.[0] ?? state?.live;
  const unknown = state?.status === 'unknown' || state?.unknown === true;
  const prompt = typeof first?.prompt === 'string' ? first.prompt : '';
  const clean = prompt.split(/(?:^|\n)<pi-file\s/i, 1)[0].replace(/\s+/g, ' ').trim();
  const title = PRIMARY_SENSITIVE.test(clean) ? '' : clean.length > PRIMARY_TITLE_LIMIT
    ? clean.slice(0, PRIMARY_TITLE_LIMIT - 1).trimEnd() + '…' : clean;
  return { title, hasMessages: !!first, unknown };
}

export function primaryDisplayTitle(item, title, state, unnamed = '未命名会话') {
  const current = typeof title === 'string' ? title.trim() : '';
  if (current && item?.titleSource && item.titleSource !== 'default') return current;
  if (current && !BLANK_TITLES.has(current) && current !== '新会话' && current !== unnamed) return current;
  const preview = state?.sessionPreview ?? primarySessionPreview(state);
  return preview.hasMessages || preview.unknown ? preview.title || unnamed : current || unnamed;
}

export function generatedWorktreeBranch(workspace) {
  return Boolean(workspace?.workspaceId && workspace.branch === 'pi-gui/p32/' + workspace.workspaceId);
}

// Only a generated branch used as a fallback is a placeholder. A native
// or manually chosen title always belongs to the user, even when identical.
export function runtimeDisplayTitle(item, title, unnamed) {
  return item?.kind === 'worktree' && (item.titleSource === 'fallback' || !item.title && !item.sessionName)
    && generatedWorktreeBranch(item.workspace) && title === item.workspace.branch ? unnamed : title;
}

/** 列表条目真正要显示的标题。
 *  空会话在磁盘上可能已经被写成 `（还没有消息）`，那不是用户起的名字，
 *  顶部标题仍应显示「新会话」；pending 条目同理。 */
export function sessionDisplayTitle(session, fallback = '新会话') {
  if (!session || typeof session !== 'object') return fallback;
  const title = typeof session.title === 'string' ? session.title.trim() : '';
  if (session.pending || !title || BLANK_TITLES.has(title)) return fallback;
  return title;
}

/** 列表里的 current 是否真的是「刚新建 / 分叉出来的那一条」。
 *  新会话还没有稳定 ID，不能只凭 current 标记认领：旧列表回来时 current
 *  仍可能是切换前那条。判据用「之前没见过的 ID」或 pending，
 *  不拿 messageCount / 时间戳这些会变的字段猜。 */
export function isNewSessionEntry(session, previousKey = null, knownIds = null) {
  if (!session || typeof session.id !== 'string' || !session.id) return false;
  if (previousKey && session.id === previousKey) return false;
  if (session.pending) return true;
  if (knownIds && typeof knownIds.has === 'function') return !knownIds.has(session.id);
  return true;
}

export function projectSessionTitle({
  sessions,
  currentId = null,
  expectedKey = null,
  fallback = '新会话',
} = {}) {
  const list = Array.isArray(sessions) ? sessions : [];
  let key = expectedKey;
  let target = expectedKey ? list.find((s) => s?.id === expectedKey) : null;

  if (!target) {
    if (expectedKey) return null;
    target = list.find((s) => s?.current)
      || (currentId ? list.find((s) => s?.id === currentId) : null);
    key = target?.id || null;
  }

  if (!target) return null;
  return { key, title: sessionDisplayTitle(target, fallback) };
}
