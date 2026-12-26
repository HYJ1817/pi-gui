import { createOrdinarySessions } from './ordinary-sessions.js';

// Only a filename search needs this projection. The search root is the
// registered cwd, even for a project nested inside a larger Git repository.
// Reuse the ordinary project registration, physical identity and epoch checks
// on every call. Never expose this directory-only resolver to Git or writers.
export function createFileSearchScope({ getProjects, getRegistry, fallback }) {
  const projects = createOrdinarySessions({ getProjects, resolveRoot: cwd => cwd });
  return async req => {
    const conversationId = req.headers?.['x-pi-gui-conversation'];
    if (conversationId === undefined) return fallback(req);
    const identity = typeof conversationId === 'string' && conversationId
      ? getRegistry()?.workspaceIdentityOf(conversationId) : null;
    if (!identity) throw Object.assign(Error('unknown_conversation'), { code: 'unknown_conversation' });
    if (!identity.id?.startsWith('project-')) return fallback(req);
    try {
      return await projects.withWorkspace(identity, workspace => ({
        root: workspace.cwd,
        scopeId: workspace.workspaceId,
        generation: workspace.workspaceEpoch,
        conversationId,
      }));
    } catch (error) {
      // Losing a registration mid-walk invalidates this workspace. Use the
      // existing Files response so the caller knows to refresh the binding.
      if (['unknown_project', 'unknown_workspace'].includes(error.code)) {
        throw Object.assign(Error('workspace_changed'), { code: 'workspace_changed' });
      }
      throw error;
    }
  };
}
