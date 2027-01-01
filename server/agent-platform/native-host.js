import { isDeepStrictEqual as same } from 'node:util';

// Main-chat credentials, provider settings, tools and session storage remain
// owned by the native CLI. Review delegation keeps its existing issuer.
export function withNativeCodex(base, { projectDirectory }, { createCodexProfile }) {
  if (typeof createCodexProfile !== 'function') return base;
  function current(scope) {
    try {
      const workspace = projectDirectory(scope.cwd);
      return !!workspace.projectId && workspace.workspaceId === 'project-' + workspace.projectId &&
        Object.keys(workspace).every(key => same(scope[key], workspace[key]));
    } catch { return false; }
  }
  function nativeChat(scope, chat) {
    if (!current(scope)) return null;
    try {
      const cwd = scope.cwd, resumeThreadId = chat.threadId;
      const expected = createCodexProfile({ cwd, fullAccess: true, authorize: () => false }).identity;
      if (chat.identity && chat.identity !== expected) return null;
      let claimed = false;
      return Object.freeze({ cwd, identity: expected, fullAccess: true,
        claim({ authorize, resumeThreadId: requested }) {
          if (claimed || requested !== resumeThreadId || !current(scope)) throw Error('profile_changed');
          claimed = true;
          return createCodexProfile({ cwd, fullAccess: true, identity: expected, resumeThreadId,
            authorize: request => current(scope) && authorize(request) === true });
        } });
    } catch { return null; }
  }
  return Object.freeze({ ...base, nativeEnabled: current, nativeChat });
}
