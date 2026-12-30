// Server startup only. No environment switch, manifest discovery, provisioning,
// credential reads or renderer-supplied options. A proof is data, never authority.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isInside } from '../../lib/safe-path.js';
import { CODEX_APP_SERVER_VERSION as SCHEMA_VERSION } from '../../lib/agent-versions.js';
import { check, digest } from './journal.js';

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const token = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const overlap = (a, b) => isInside(a, b) || isInside(b, a);
const scopeKeys = ['projectId', 'workspaceId', 'workspaceEpoch'];
const matches = (scope, proof) => scopeKeys.every(key => scope?.[key] === proof[key]);
const discovery = ['launch', 'current', 'handshake', 'account', 'models', 'interactive'];
const disabled = (id, reason = 'qualification_required') => ({ id, name: id === 'pi' ? 'Pi' : 'Codex',
  available: false, models: [], reason });
const closed = reason => Object.freeze({
  enabled: () => false, chat: () => null, delegation: () => false, review: () => null,
  chatProfile: () => disabled('codex', reason),
  profiles: () => [disabled('pi'), disabled('codex', reason)],
});

export const invalidHost = () => closed('invalid_configuration');
export const unsupportedHost = () => closed('unsupported_platform');

export function exact(input, keys) {
  check(input && Object.getPrototypeOf(input) === Object.prototype);
  for (const key of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    check(keys.includes(key) && descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
  }
}

function decision(fn, input) {
  const result = fn(Object.freeze(input));
  if (result?.then) Promise.resolve(result).catch(() => {});
  return result === true;
}

function snapshot(input) {
  exact(input, [...scopeKeys, 'source', 'transport', 'scope', 'production', 'version', 'handshake',
    'account', 'catalog', 'readOnly', 'network', 'budget', 'accountId', 'authStamp', 'identity',
    'issuedAt', 'expiresAt', 'models', 'delegation']);
  check(Object.keys(input).every(k => k === 'models' || ['string', 'number', 'boolean'].includes(typeof input[k])));
  check(Array.isArray(input.models) && input.models.length <= 1000 &&
    Reflect.ownKeys(input.models).length === input.models.length + 1);
  for (let i = 0; i < input.models.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(input.models, i);
    check(descriptor?.enumerable && typeof descriptor.value === 'string');
  }
  const p = structuredClone(input);
  check(p.source === 'codex' && p.transport === 'stdio' &&
    p.scope === 'dedicated' && p.production === true && token(p.accountId) && hash(p.authStamp) &&
    hash(p.identity) && token(p.projectId) && p.workspaceId === 'project-' + p.projectId && token(p.workspaceEpoch) &&
    Number.isSafeInteger(p.issuedAt) && p.issuedAt > 0 && Number.isSafeInteger(p.expiresAt) &&
    typeof p.delegation === 'boolean');
  check(new Set(p.models).size === p.models.length && p.models.every(m =>
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(m)));
  Object.freeze(p.models);
  return Object.freeze(p);
}

function local(dir) {
  check(typeof dir === 'string' && path.isAbsolute(dir) && path.resolve(dir) === dir &&
    dir !== path.parse(dir).root && !dir.startsWith('\\\\'));
  return dir;
}

function location(dataDir, base) {
  local(dataDir);
  for (const home of [os.homedir(), process.env.HOME, process.env.USERPROFILE]) {
    if (!home) continue;
    check(!isInside(dataDir, path.resolve(home)) && !overlap(base, path.join(path.resolve(home), '.codex')) &&
      !overlap(base, path.join(path.resolve(home), '.pi')));
  }
  check(!isInside(dataDir, os.tmpdir()) && !overlap(base, process.cwd()) &&
    [process.env.CODEX_HOME, process.env.PI_CODING_AGENT_DIR].every(dir => !dir || !overlap(base, path.resolve(dir))));
}

function stamp(name, file = false) {
  const s = fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
  if (file && !s) return null;
  check(s);
  check(s.ino !== 0n && (file ? s.isFile() && s.nlink === 1n && s.size > 0n : s.isDirectory()) &&
    fs.realpathSync.native(name) === name);
  const parts = [s.dev, s.ino, s.birthtimeNs];
  if (file) parts.push(s.size, s.mtimeNs, s.ctimeNs);
  return digest(parts.map(String));
}

/**
 * Lower-level policy for qualification-config.js and isolated fixtures.
 * Use createCodexQualification for the native ACL preflight and fixed issuer.
 * verify({ dataDir, proof, action, ...binding }) must independently establish
 * the proof's provenance, dedicated login (no imports),
 * native test evidence, model/network consent, budget and live revocation.
 * It must also approve manual return for delegation. Only synchronous true
 * counts. verifyStorage must confirm the live private namespace and ACL.
 * verifyResume additionally binds a review thread to its exact parent,
 * profile, model and material. The dispatcher checks the live branch and lease.
 *
 * Pre-provisioned path: DATA_DIR/agent-codex/digest([projectId, workspaceId,
 * workspaceEpoch])/{home,empty}. identity is the native profile fingerprint.
 * authStamp is stamp(home/auth.json, true), using metadata only. Rotation
 * requires a fresh startup proof. Nothing here issues or persists evidence.
 */
export function createAgentQualification(options = {}) {
  let failure = 'invalid_configuration';
  try {
    exact(options, ['dataDir', 'protectedRoots', 'projectDirectory', 'createProfile', 'proof', 'verify', 'verifyResume', 'verifyStorage']);
    const { dataDir, protectedRoots, projectDirectory, createProfile, verify, verifyResume, verifyStorage } = options;
    if (!options.proof) return closed('dedicated_profile_missing');
    failure = 'verifier_missing';
    check([protectedRoots, projectDirectory, createProfile, verify, verifyStorage].every(fn => typeof fn === 'function'));
    failure = 'invalid_evidence';
    const proof = snapshot(options.proof);
    if (proof.version !== SCHEMA_VERSION) return closed('version_mismatch');
    if (proof.handshake !== 'yes') return closed('handshake_unverified');
    if (proof.account !== 'yes') return closed(proof.account === 'no' ? 'login_required' : 'account_unverified');
    if (proof.catalog !== 'yes') return closed('catalog_unverified');
    if (!proof.models.length) return closed('no_models');
    if (proof.readOnly !== true) return closed('isolation_unverified');
    if (proof.network !== true) return closed('network_consent_required');
    if (proof.budget !== true) return closed('budget');
    failure = 'storage_unverified';
    const base = path.join(local(dataDir), 'agent-codex');
    const root = path.join(base, digest(scopeKeys.map(k => proof[k])));
    const home = path.join(root, 'home'), cwd = path.join(root, 'empty');
    const { identity, accountId } = proof;
    const profile = { root, home, cwd, accountId, identity };
    const timeReason = () => {
      const now = Date.now();
      if (now < proof.issuedAt) return 'evidence_not_yet_valid';
      return now < proof.expiresAt ? '' : 'evidence_expired';
    };
    const auth = path.join(home, 'auth.json');
    const directories = () => digest([dataDir, base, root, home, cwd].map(dir => stamp(dir)));
    let pinned;
    function storage(action) {
      location(dataDir, base);
      const roots = protectedRoots();
      check(Array.isArray(roots) && roots.length);
      for (const project of roots) {
        check(!overlap(dataDir, local(project)) && !overlap(dataDir, fs.realpathSync.native(project)));
      }
      const witness = directories();
      if (pinned && pinned !== witness) return 'profile_changed';
      if (fs.readdirSync(cwd).length) return 'isolation_unverified';
      const authStamp = stamp(auth, true);
      if (!authStamp) return 'dedicated_auth_missing';
      if (authStamp !== proof.authStamp) return 'profile_changed';
      if (!decision(verifyStorage, { action, dataDir, base, root, home, cwd, auth, witness, proof })) {
        return 'privacy_unavailable';
      }
      // The Windows startup ACL preflight can span several processes. A
      // replacement during verification invalidates the original decision.
      if (directories() !== witness || stamp(auth, true) !== proof.authStamp) return 'profile_changed';
      if (fs.readdirSync(cwd).length) return 'isolation_unverified';
      // Reuse the driver's content policy for capability discovery too.
      // Do not accept its special transition from an empty owner to first login.
      if (['startup', 'enabled', 'delegation', 'profile'].includes(action)) {
        check(createProfile({ ...profile, authorize: () => false }).identity === identity);
      }
      pinned = witness;
      return '';
    }
    const approved = (action, binding) => !timeReason() && decision(verify, { dataDir, proof, action, ...binding });
    const initialTime = timeReason();
    if (initialTime) return closed(initialTime);
    failure = 'evidence_unverified';
    check(approved('startup'));
    failure = 'storage_unverified';
    const startup = storage('startup') || timeReason();
    if (startup) return closed(startup);

    function refusal(scope, action, binding = {}) {
      let reason = 'stale_workspace';
      try {
        check(matches(scope, proof) && !overlap(dataDir, local(scope.cwd)));
        const project = projectDirectory(scope.cwd);
        check(project.cwd === scope.cwd && matches(project, proof) &&
          !overlap(dataDir, fs.realpathSync.native(scope.cwd)));
        const expired = timeReason();
        if (expired) return expired;
        reason = 'evidence_unverified';
        check(approved(action, binding));
        reason = 'storage_unverified';
        return storage(action) || timeReason();
      } catch { return reason; }
    }

    function parent(scope) {
      return proof.delegation && token(scope?.conversationId) &&
        scope.owner?.conversationId === scope.conversationId && matches(scope.owner, proof) &&
        token(scope.owner.sessionId);
    }

    function delegationReason(scope) {
      if (!proof.delegation) return 'delegation_disabled';
      if (!parent(scope)) return 'stale_parent';
      return refusal(scope, 'delegation', {
        conversationId: scope.conversationId, nativeSessionId: scope.owner.sessionId,
      });
    }

    function issue(scope, binding) {
      const { threadId, kind } = binding;
      const permitted = (action, instanceId) => {
        if (kind === 'review' && (!parent(scope) || scope.conversationId !== binding.conversationId ||
          scope.owner.sessionId !== binding.nativeSessionId ||
          !approved('delegation', binding))) return false;
        if (refusal(scope, action, { ...binding, instanceId })) return false;
        return kind !== 'review' || !threadId || (typeof verifyResume === 'function' &&
          decision(verifyResume, { proof, ...binding }));
      };
      if (!permitted('profile')) return null;
      let claimed = false;
      function claim(input) {
        try {
          exact(input, ['authorize', 'resumeThreadId']);
          const { authorize, resumeThreadId } = input;
          check(!claimed && typeof authorize === 'function' && resumeThreadId === threadId && permitted('claim'));
          claimed = true;
          const capability = createProfile({ ...profile, resumeThreadId, authorize(request) {
            const { action, instanceId } = request;
            if (request.scope !== 'dedicated' || request.identity !== identity || request.cwd !== cwd ||
              request.resumeThreadId !== threadId || !token(instanceId)) return false;
            if (!discovery.includes(action) && !(kind !== 'probe' &&
              ['history', threadId ? 'resume' : 'start', 'turn'].includes(action))) return false;
            return decision(authorize, request) && permitted(action, instanceId);
          } });
          check(capability.identity === identity);
          return capability;
        } catch { check(false, 'qualification_required'); }
      }
      return Object.freeze({ cwd, identity, claim, ...(kind === 'review' && {
        threadId, model: binding.model, materialDigest: binding.materialDigest,
      }) });
    }

    function chat(scope, row) {
      try {
        const { id, model, threadId } = row;
        if (id === 'probe-' + digest(scopeKeys.map(k => proof[k])) && model === undefined &&
          threadId === undefined && row.identity === undefined) return issue(scope, { kind: 'probe' });
        check(token(id) && proof.models.includes(model));
        check(threadId === undefined ? row.identity === undefined && row.revision === 0 :
          token(threadId) && row.identity === identity && row.driverScope === 'dedicated');
        return issue(scope, { kind: 'chat', id, model, threadId });
      } catch { return null; }
    }

    function review(scope, target, task) {
      try {
        check(target === 'codex' && task.target === target && proof.models.includes(task.model) &&
          token(task.id) && token(task.commandId) && (task.threadId == null || token(task.threadId)));
        const m = task.material;
        check(hash(m.digest) && m.truncated === false && Array.isArray(m.excluded) && !m.excluded.length &&
          Array.isArray(m.included) && m.included.length && typeof m.text === 'string' && m.text.length);
        check(typeof task.prompt === 'string' && task.prompt.trim() && !/^\s*[/!@]/.test(task.prompt));
        // Bind the host decision to dispatch.js wire text without exposing prompt contents.
        const text = task.prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + m.text;
        check(Buffer.byteLength(text) <= 64000);
        return issue(scope, { kind: 'review', id: task.id, commandId: task.commandId, model: task.model,
          inputDigest: createHash('sha256').update(text).digest('hex'),
          materialDigest: m.digest, threadId: task.threadId ?? undefined, conversationId: scope.conversationId,
          nativeSessionId: scope.owner.sessionId });
      } catch { return null; }
    }

    function describe(reason) {
      return reason ? disabled('codex', reason) : { ...disabled('codex', ''), available: true,
        models: proof.models.map(id => ({ id, name: id })) };
    }
    return Object.freeze({
      enabled: (scope, target) => target === 'codex' && !refusal(scope, 'enabled'),
      chat, review, delegation: scope => !delegationReason(scope),
      chatProfile: scope => describe(refusal(scope, 'enabled')),
      profiles: scope => [disabled('pi'), describe(delegationReason(scope))],
    });
  } catch { return closed(failure); }
}
