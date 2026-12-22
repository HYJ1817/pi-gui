import { json, readRawBody, parseJsonObject, sendRequestError } from './http-utils.js';
import { isHtmlArtifactId } from '../public/html-artifact-model.js';
import { htmlReferencesInPath, sameHtmlReference } from './html-artifact-projection.js';
import { readHtmlArtifactSession, htmlSessionIdentity } from './html-artifact-sessions.js';

const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
const equal = (a, b) => Boolean(a && b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key) && a[key] === b[key]));
const fail = code => { throw Object.assign(Error('HTML visualization unavailable.'), { code }); };
const identityOf = value => JSON.stringify([value?.sessionId, value?.sessionLocator, value?.sessionIdentity, value?.cwd, value?.locator]);
const cut = (entries, branchEpoch, leafId, sessionId) => ({ entries, branchEpoch, leafId, sessionId, key: JSON.stringify([branchEpoch, leafId]) });

export function sameBranchAdvance(first, last) {
  if (!first || !last) return false;
  if (first.key === last.key) return true;
  /* 同一分支（branchEpoch 未变）上的严格前向追加（例如模型调用 html_render 后
   * 紧接着流式追加总结消息）不改变已发布引用的分支归属；任何 branch 导航、
   * 编辑分叉或会话切换都会改变 branchEpoch 或破坏前缀关系，继续 fail-closed。 */
  if (first.branchEpoch !== last.branchEpoch) return false;
  if (!Array.isArray(first.entries) || !Array.isArray(last.entries)
    || last.entries.length < first.entries.length) return false;
  for (let index = 0; index < first.entries.length; index++) {
    if (first.entries[index]?.id !== last.entries[index]?.id) return false;
  }
  return true;
}

// All paths/owners are resolved on the server. A caller's reference is never
// evidence: only a native typed result on the verified requested branch grants
// a read. Revalidation must prove the same branch cut after storage IO as well.
export function createHtmlArtifactAuthority({ registry, sessions, getClassicOwner, getClassicCwd, readClassicBranch } = {}) {
  function classicReader(owner) {
    return async () => {
      if (!equal(owner, getClassicOwner())) fail('stale_runtime');
      let path = null;
      const branch = await readClassicBranch(owner, entries => { path = entries; });
      if (!equal(owner, getClassicOwner())) fail('stale_runtime');
      if (!branch || !path) fail('reference_pending');
      return cut(path, branch.branchEpoch, branch.leafId, owner.sessionId);
    };
  }
  return async scope => {
    if (!closed(scope, ['conversationId', 'owner', 'sessionId'])) fail('invalid_request');
    if (scope.conversationId !== undefined) {
      if (typeof scope.conversationId !== 'string' || !scope.conversationId || scope.conversationId.length > 160 || scope.sessionId !== undefined) fail('invalid_request');
      const classic = getClassicOwner();
      if (scope.conversationId === classic?.conversationId) {
        if (!equal(scope.owner, classic)) fail('stale_runtime');
        return classicReader(classic);
      }
      const owner = registry.getOwner(scope.conversationId);
      if (owner) {
        if (!equal(scope.owner, owner)) fail('stale_runtime');
        return async () => {
          if (!equal(owner, registry.getOwner(scope.conversationId))) fail('stale_runtime');
          let path = null;
          const branch = await registry.executionBranch(owner, null, entries => { path = entries; });
          if (!equal(owner, registry.getOwner(scope.conversationId))) fail('stale_runtime');
          if (!branch || !path) fail('reference_pending');
          return cut(path, branch.branchEpoch, branch.leafId, owner.sessionId);
        };
      }
      if (scope.owner !== undefined) fail('stale_runtime');
      const target = registry.historyTarget(scope.conversationId);
      if (!target?.sessionLocator || !target.sessionIdentity) fail('reference_pending');
      const identity = identityOf(target);
      return async () => {
        const current = () => !registry.getOwner(scope.conversationId) && identityOf(registry.historyTarget(scope.conversationId)) === identity;
        if (!current()) fail('stale_runtime');
        // A file cannot prove the in-memory leaf of another live child.
        if (registry.ownsNativeSession(target.sessionId) || getClassicOwner()?.sessionId === target.sessionId) fail('reference_pending');
        const native = readHtmlArtifactSession(target.sessionLocator, target);
        if (!current()) fail('stale_runtime');
        if (!native) fail('reference_pending');
        return cut(native.branch, identity, native.leafId, target.sessionId);
      };
    }
    const owner = getClassicOwner();
    if (scope.owner !== undefined && !equal(scope.owner, owner)) fail('stale_runtime');
    if (typeof scope.sessionId !== 'string' || !/^[a-f0-9]{16}$/.test(scope.sessionId)) fail('invalid_request');
    const resolve = sessions.resolveProjectSessionAsync || sessions.resolveProjectSession;
    const cwd = getClassicCwd(), target = await resolve(scope.sessionId, cwd);
    if (getClassicCwd() !== cwd || !equal(owner, getClassicOwner())) fail('stale_runtime');
    if (!target) fail('reference_pending');
    if (target.sessionId === owner?.sessionId) return classicReader(owner);
    const sessionIdentity = htmlSessionIdentity(target.file);
    return async () => {
      const current = await resolve(scope.sessionId, cwd);
      if (getClassicCwd() !== cwd || !equal(owner, getClassicOwner()) || !current || current.file !== target.file || current.sessionId !== target.sessionId) fail('stale_runtime');
      if (registry.ownsNativeSession(target.sessionId)) fail('reference_pending');
      const native = readHtmlArtifactSession(target.file, { cwd: target.cwd, sessionId: target.sessionId, sessionIdentity });
      if (!native) fail('reference_pending');
      return cut(native.branch, JSON.stringify(sessionIdentity), native.leafId, target.sessionId);
    };
  };
}

const READ_ERROR_CODES = new Set([
  'invalid_request', 'stale_runtime', 'reference_pending',
  'html_artifact_storage_busy', 'html_artifact_not_found',
  'html_artifact_storage_corrupt', 'html_artifact_storage_unsafe',
]);

export function createHtmlArtifactHttp({ store, resolveScope, logEvent = null } = {}) {
  const safeLog = (event, details) => {
    try { logEvent?.(event, details); } catch { /* observation only */ }
  };
  return { async handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'invalid_request' });
    let scopeKind = 'unknown';
    try {
      let body;
      body = parseJsonObject(await readRawBody(req, 8192), { allowEmpty: false });
      if (!closed(body, ['id', 'scope']) || !isHtmlArtifactId(body.id)) fail('invalid_request');
      scopeKind = body.scope?.owner ? 'live' : body.scope?.conversationId ? 'dormant' : body.scope?.sessionId ? 'classic_history' : 'unknown';
      const readPath = await resolveScope(body.scope), first = await readPath();
      const reference = htmlReferencesInPath(first.entries).find(ref => ref.id === body.id);
      // Same non-oracular code for absent, foreign and not-yet-native results.
      if (!reference) fail('reference_pending');
      const snapshot = await store.read(body.id);
      if (!sameHtmlReference(reference, snapshot?.artifact)) fail('html_artifact_storage_corrupt');
      const last = await readPath();
      if (!sameBranchAdvance(first, last) || !htmlReferencesInPath(last.entries).some(ref => sameHtmlReference(ref, reference))) fail('reference_pending');
      return json(res, 200, { ok: true, artifact: snapshot.artifact, html: snapshot.html });
    } catch (error) {
      if (sendRequestError(res, error)) return;
      const code = READ_ERROR_CODES.has(error?.code) ? error.code : 'html_store_unavailable';
      safeLog('runtime.html_artifact_read_failed', { kind: scopeKind, code });
      return json(res, code === 'invalid_request' ? 400 : 409, { ok: false, code });
    }
  } };
}
