import { isDeepStrictEqual as same } from 'node:util';
import { createPlatformHost, withoutPiChat } from './host.js';
import { withExternalAgents } from './external.js';
import { createCodexQualification } from './qualification-config.js';
import { withNativeCodex } from './native-host.js';

// Resolve lazily from an already registered workspace. Renderer requests
// cannot select a provider config, executable, or a different directory.
export function createChatAgentHost({ disabled, ...options }, adapters) {
  const { reviewProject, reviewModel, projectDirectory, modelsFile } = options;
  const { pi } = adapters;
  const off = withoutPiChat(createCodexQualification());
  if (disabled) return off;
  function create(cwd) {
    const routes = pi.reviewModels;
    let route = routes.find(entry => entry.model === reviewModel);
    if (reviewProject === undefined && reviewModel === undefined) {
      // Prefer Grok where the user has configured it. Never fall back to
      // another route once a request or an explicit startup choice exists.
      route = routes.findLast(entry => {
        try { return pi.pinReviewSource(modelsFile, entry.modelId)() === true; }
        catch { return false; }
      });
    }
    return createPlatformHost({ ...options, reviewProject: cwd, reviewModel: route?.model ?? null },
      { ...adapters, pi: { ...pi, ...(route ?? routes[0]) } });
  }
  // Preserve the explicit single-project grant, including failure on stale
  // or invalid configuration. An empty restriction must not mean "all".
  if (reviewProject !== undefined) return withNativeCodex(
    withExternalAgents(reviewProject ? create(reviewProject) : off, options, adapters), options, adapters);
  const hosts = new Map();
  function resolve(scope) {
    try {
      const workspace = projectDirectory(scope.cwd);
      if (workspace.workspaceId !== 'project-' + workspace.projectId ||
          !Object.keys(workspace).every(key => scope[key] === workspace[key])) return off;
      const saved = hosts.get(workspace.projectId);
      if (saved) return same(workspace, saved.workspace) ? saved.host : off;
      const host = create(workspace.cwd);
      hosts.set(workspace.projectId, { host, workspace });
      return host;
    } catch { return off; }
  }
  const delegate = name => (scope, ...args) => resolve(scope)[name](scope, ...args);
  return withNativeCodex(withExternalAgents({
    enabled: delegate('enabled'), chat: delegate('chat'), chatProfile: delegate('chatProfile'),
    piChat: delegate('piChat'), piProfile: delegate('piProfile'),
    delegation: delegate('delegation'), review: delegate('review'), profiles: delegate('profiles'),
    reviewParent: workspace => resolve(workspace).reviewParent?.(workspace) === true,
  }, options, adapters), options, adapters);
}
