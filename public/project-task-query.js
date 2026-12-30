import { fetchProjectTasks, gitConversationScope } from './api.js';
import { runtimeStore } from './runtime-state.js';
import { S } from './state.js';
import { matchesBoardRoot } from './session-board-model.js';

const fields = ['projectId', 'workspaceId', 'workspaceEpoch'];
const present = value => typeof value === 'string' && value.length > 0;

// The renderer generation is a navigation guard. Only the backend can name
// the workspace epoch. In particular, Classic's two counters need not agree.
export function captureTaskScope() {
  const conversationId = gitConversationScope();
  const record = conversationId && runtimeStore.get(conversationId);
  const item = record?.item;
  const generation = S.workspaceGeneration;
  const backend = runtimeStore.backendEpoch();
  const workspace = conversationId ? { cwd: item?.workspace?.cwd } : { cwd: S.cwd };
  if (conversationId) {
    for (const key of fields) workspace[key] = item?.workspace?.[key];
  } else if (S.legacyOwner?.workspaceEpoch) {
    workspace.workspaceEpoch = S.legacyOwner.workspaceEpoch;
  }
  const ready = present(workspace.cwd) && (conversationId
    ? ['project', 'worktree'].includes(item?.kind) && !item.deleted && !item.archived
      && fields.every(key => present(workspace[key]))
    : S.hasProject && !S.switching);
  const native = item?.nativeSessionId;
  const current = () => {
    if (generation !== S.workspaceGeneration || conversationId !== gitConversationScope()) return false;
    if (!conversationId) return S.cwd === workspace.cwd && !S.switching && S.hasProject
      && (!workspace.workspaceEpoch || workspace.workspaceEpoch === S.legacyOwner?.workspaceEpoch);
    const next = runtimeStore.get(conversationId)?.item;
    return backend === runtimeStore.backendEpoch() && next?.kind === item?.kind && !next?.archived && !next?.deleted
      && next?.nativeSessionId === native && next?.workspace?.cwd === workspace.cwd
      && fields.every(key => next?.workspace?.[key] === workspace[key]);
  };
  return { workspace, conversationId, ready, current };
}

function validPage(page, workspace) {
  return page?.ok === true && page.scope?.cwd === workspace.cwd
    && fields.every(key => !workspace[key] || workspace[key] === page.scope[key])
    && present(page.scope.workspaceEpoch) && present(page.scopeRevision)
    && typeof page.partial === 'boolean' && typeof page.hasMore === 'boolean'
    && (!page.hasMore || present(page.nextCursor))
    && Array.isArray(page.items) && page.items.every(plan => present(plan?.id)
      && matchesBoardRoot(plan, workspace.cwd) && Array.isArray(plan.tasks));
}

// Single owner for refresh, pagination and cancellation. No merging snapshots
// across revisions, and no retries against a different workspace.
export function createTaskQuery(scope, publish, read = fetchProjectTasks) {
  let request, snapshot, closed = false;
  const cursors = new Set();
  function invalidate() {
    closed = true;
    request?.abort();
    snapshot = null;
    cursors.clear();
  }
  async function load(more = false) {
    if (closed || !scope.ready || !scope.current() || more && !snapshot?.hasMore) return;
    request?.abort();
    const own = request = new AbortController();
    const cursor = more ? snapshot.nextCursor : null;
    if (!more) cursors.clear();
    publish({ ...snapshot, loading: true });
    let page;
    try { page = await read(scope, cursor, own.signal); } catch { page = null; }
    if (closed || own !== request) return;
    if (!scope.current() || page?.code === 'stale_workspace') {
      invalidate();
      return publish({ stale: true });
    }
    if (!validPage(page, scope.workspace)
        || more && (page.scopeRevision !== snapshot.scopeRevision || page.scope.workspaceEpoch !== snapshot.scope.workspaceEpoch)
        || page.hasMore && cursors.has(page.nextCursor)) {
      snapshot = null;
      return publish({ error: true, conflict: Boolean(page?.ok || page?.code === 'stale_cursor') });
    }
    if (page.hasMore) cursors.add(page.nextCursor);
    snapshot = more ? { ...page, items: snapshot.items.concat(page.items), partial: snapshot.partial || page.partial } : page;
    publish(snapshot);
  }
  return { load, dispose: invalidate };
}
