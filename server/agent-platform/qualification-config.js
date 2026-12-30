// server.js binds the built-in capability issuer separately from the host.
// The host supplies evidence, never a launcher or an alternate environment.
import { createAgentQualification, exact, invalidHost, unsupportedHost } from './qualification.js';

function privateStorage(verifyStorage, createStorePermissions) {
  if (typeof verifyStorage !== 'function') return null;
  return request => {
    try {
      if (request.action === 'startup') {
        // Read-only. Never initialize, repair or chmod a host-owned namespace.
        const permissions = createStorePermissions();
        for (const dir of [request.base, request.root, request.home, request.cwd]) permissions.check(dir, true);
        permissions.check(request.auth, false);
      }
      // The host must keep checking its live ownership/ACL grant. Startup ACLs
      // alone do not prove later access or the privacy of native state files.
      return verifyStorage(request);
    } catch { return false; }
  };
}

/**
 * Trusted process composition only. Supply a startup snapshot in host.codex.
 * verify and verifyStorage are separate synchronous decisions on every use.
 * verify must independently establish native qualification, dedicated login
 * origin, read-only policy, model/network consent, budget and revocation.
 * Delegation includes manual parent delivery. Only a reviewer follow-up
 * additionally requires verifyResume. See qualification.js for storage layout.
 */
export function createCodexQualification(options = {}, { createCodexProfile, createStorePermissions } = {}) {
  try {
    exact(options, ['dataDir', 'protectedRoots', 'projectDirectory', 'host']);
    const { host, dataDir, protectedRoots, projectDirectory } = options;
    if (host == null) return createAgentQualification();
    exact(host, ['codex', 'verify', 'verifyStorage', 'verifyResume']);
    if (host.codex && (process.platform !== 'win32' || process.arch !== 'x64')) return unsupportedHost();
    return createAgentQualification({
      dataDir, protectedRoots, projectDirectory, createProfile: createCodexProfile,
      proof: host.codex, verify: host.verify, verifyResume: host.verifyResume,
      verifyStorage: privateStorage(host.verifyStorage, createStorePermissions),
    });
  } catch { return invalidHost(); }
}
