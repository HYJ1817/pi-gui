// Cache identity only. The server still resolves every action from the
// stable parent and the current native path. Never include paths or grants.
export function taskDisplayScope(owner, nativeSessionId, branchEpoch, workspace = null, backend = null) {
  return {
    nativeSessionId, branchEpoch, backendInstance: owner?.backendInstance ?? backend,
    projectId: owner?.projectId ?? workspace?.projectId,
    workspaceId: owner?.workspaceId ?? workspace?.workspaceId,
    workspaceEpoch: owner?.workspaceEpoch ?? workspace?.workspaceEpoch,
    runtimeId: owner?.runtimeId, runtimeGeneration: owner?.runtimeGeneration,
  };
}

export function runtimeTaskParent(record, backend) {
  const { item, owner, branchEpoch } = record || {};
  if (!item || item.provisional || item.kind === 'subagent') return null;
  if (owner && (owner.conversationId !== item.conversationId
    || owner.sessionId && item.nativeSessionId && owner.sessionId !== item.nativeSessionId
    || ['projectId', 'workspaceId', 'workspaceEpoch'].some(key => item.workspace?.[key] && item.workspace[key] !== owner[key]))) return null;
  return { kind: 'runtime', conversationId: item.conversationId,
    scope: taskDisplayScope(owner, owner?.sessionId || item.nativeSessionId, branchEpoch, item.workspace, backend) };
}
