import { isSubagentRequestId, validateSubagentExecutionProfile } from '../runtime-subagent-reservation.js';

const fail = code => { throw Object.assign(Error(code), { code }); };

// The reservation module owns the closed profile schema. This adapter only
// associates it with a native v8 request and refuses unresolved child records.
export function resolveExecutionProfile(context, explicitProfile = undefined) {
  const requestId = context?.requestId;
  const profile = explicitProfile === undefined ? context?.executionProfile : explicitProfile;
  const nativeRequest = isSubagentRequestId(requestId);
  if (!nativeRequest) {
    if (profile != null) fail('execution_profile_unavailable');
    return null;
  }
  if (profile == null) fail('execution_profile_unavailable');
  return validateSubagentExecutionProfile(profile, requestId);
}

// Tool-policy factories are injected by the composition root to preserve the
// backend dependency direction. The policy object itself is opaque/frozen and
// must not be reconstructed from the validated profile after this point.
export function createRestrictedExecutionPolicy(profile, {
  toolScheduler, createSubagentToolPolicy, bindToolPolicy, browserExtension,
} = {}) {
  if (!profile) return null;
  if (!toolScheduler || typeof toolScheduler.channel !== 'function'
    || typeof createSubagentToolPolicy !== 'function' || typeof bindToolPolicy !== 'function') {
    fail('tool_policy_unavailable');
  }
  const toolPolicy = createSubagentToolPolicy(profile, browserExtension);
  if (!toolPolicy || typeof toolPolicy !== 'object' || !Object.isFrozen(toolPolicy)) fail('tool_policy_unavailable');
  return Object.freeze({ toolPolicy, bindToolPolicy(policy, launch) {
    if (policy !== toolPolicy) fail('tool_policy_unproven');
    const bound = bindToolPolicy(policy, launch), args = bound?.args;
    const tools = typeof args?.[3] === 'string' ? args[3].split(',') : [];
    if (bound?.role !== 'child' || bound.access !== profile.access
      || typeof bound.current !== 'function' || typeof bound.classify !== 'function' || bound.current() !== true
      || !Array.isArray(args) || args.length !== 4 || args[0] !== '--no-extensions' || args[1] !== '--no-mcp' || args[2] !== '--tools'
      || !tools.length || tools.some(tool => !tool || !profile.builtinTools.includes(tool)) || new Set(tools).size !== tools.length) {
      fail('tool_policy_unproven');
    }
    return Object.freeze({ ...bound, args: Object.freeze([...args]) });
  } });
}
