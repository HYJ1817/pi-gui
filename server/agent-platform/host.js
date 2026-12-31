import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { isInside, canonicalPath } from '../../lib/safe-path.js';
import { sameStatIdentity } from '../../lib/file-identity.js';
import { createCodexQualification } from './qualification-config.js';
import { createMagpieHost } from './magpie-host.js';
import { check } from './journal.js';

// Startup consent covers one physical ordinary project and one qualified
// model. Never accept an executable, provider configuration or path over HTTP.
export function createPlatformHost({ dataDir, protectedRoots, projectDirectory, host,
  reviewProject, reviewModel, modelsFile, codexConfig }, adapters) {
  const { createStorePermissions, pi } = adapters;
  const codex = createMagpieHost({ dataDir, protectedRoots, projectDirectory, reviewProject, codexConfig,
    createStorePermissions, createCodexProfile: adapters.createCodexProfile }) ??
    createCodexQualification({ dataDir, protectedRoots, projectDirectory, host }, adapters);
  if (!reviewProject || reviewModel !== pi.model || !path.isAbsolute(reviewProject)) return codex;
  let grant, installation, sourceCurrent, temp, startupReason;
  const stat = file => fs.lstatSync(file, { bigint: true });
  const overlaps = (a, b) => isInside(a, b) || isInside(b, a);
  function outsideProjects() {
    return [grant.cwd, ...protectedRoots()].every(name => {
      const project = canonicalPath(name);
      return !isInside(project, temp) && !overlaps(project, path.dirname(modelsFile));
    });
  }
  try {
    temp = fs.realpathSync.native(os.tmpdir());
    grant = projectDirectory(reviewProject);
    if (!outsideProjects()) return codex;
  } catch { return codex; }
  function installationReason(error) {
    switch (error?.code) {
      case 'not_installed': case 'unsupported_platform': case 'version_mismatch': return error.code;
      default: return 'pi_installation_unverified';
    }
  }
  try { installation = pi.installation().identity; }
  catch (error) { startupReason = installationReason(error); }
  if (!startupReason) {
    try { sourceCurrent = pi.pinReviewSource(modelsFile, pi.modelId); }
    catch { startupReason = 'pi_gateway_unverified'; }
  }
  function readiness() {
    if (startupReason) return startupReason;
    try {
      if (pi.installation().identity !== installation) return 'pi_installation_unverified';
    } catch (error) { return installationReason(error); }
    try { if (sourceCurrent() === true) return null; } catch { /* closed below */ }
    return 'pi_gateway_unverified';
  }
  function refusal(scope) {
    try {
      if (scope.conversationId && scope.owner?.sessionId &&
          scope.conversationId === scope.owner.conversationId && same(grant, scope.workspace) &&
          same(projectDirectory(grant.cwd), grant) && outsideProjects()) return readiness();
    } catch { /* do not disclose diagnostics outside the grant */ }
    return 'qualification_required';
  }
  const authorized = scope => refusal(scope) === null;
  function review(scope, target, task) {
    if (target !== 'pi') return codex.review(scope, target, task);
    if (!authorized(scope) || task.target !== target || task.model !== pi.model || task.threadId != null ||
        !task.material?.included?.length || task.material.excluded?.length ||
        task.material.truncated !== false || !task.material.text) return null;
    const materialDigest = task.material.digest;
    const root = path.join(temp, 'pi-review-' + randomUUID());
    const permitted = () => authorized(scope) && protectedRoots().every(p => !overlaps(canonicalPath(p), root));
    check(permitted(), 'stale_workspace');
    fs.mkdirSync(root, { mode: 0o700 });
    const witness = stat(root);
    try {
      createStorePermissions().check(root, true, true);
      check(permitted() && sameStatIdentity(witness, stat(root)), 'stale_workspace');
      return pi.createPiReviewProfile({ root, provider: pi.provider, modelId: pi.modelId, modelsFile,
        materialDigest, qualify: proof => permitted() && proof.scope === 'dedicated' &&
          proof.provider === pi.provider && proof.model === pi.model && proof.materialDigest === materialDigest });
    } catch {
      // A failed issuer owns any contents. Remove only an unchanged empty root.
      if (fs.existsSync(root) && sameStatIdentity(witness, stat(root)) && !fs.readdirSync(root).length) fs.rmdirSync(root);
      check(false, 'isolation_unverified');
    }
  }
  return Object.freeze({ ...codex, review,
    reviewParent(workspace) {
      try {
        return same(projectDirectory(grant.cwd), grant) && Object.keys(grant).every(key => grant[key] === workspace[key])
          && outsideProjects() && readiness() === null;
      } catch { return false; }
    },
    delegation: scope => authorized(scope) || codex.delegation(scope),
    profiles: scope => codex.profiles(scope).map(item => {
      if (item.id !== 'pi') return item;
      const reason = refusal(scope);
      return reason ? { ...item, reason }
        : { id: 'pi', name: 'Pi', available: true, models: [{ id: pi.model, name: pi.model }] };
    }) });
}
