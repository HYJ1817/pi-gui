import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runtimeWitnessCurrent } from './provider-config-sync.js';
import { projectBranchMessages, readSessionText } from './session-history.js';
import { createExecutionDetailIndex } from './execution-timeline.js';
import { createExecutionTimelineCapture } from './execution-timeline-capture.js';
import { projectExecutionHistory, runtimeExecutionIdentity, RUNTIME_HISTORY_LIMITS } from './execution-timeline-history.js';
import { currentLinuxHistory } from './runtime-history-source.js';
import { localPullRequestRepository } from './runtime-pull-request.js';
import { createRestartImpactReader } from './runtime-restart-impact.js';
import { githubPullRequest } from '../lib/session-pull-request.js';
import { compactCommand } from '../lib/compaction-command.js';
import { isDialogRequest, FIRE_AND_FORGET_METHODS } from '../lib/extension-ui-model.js';
import { rootsOverlap } from './ordinary-sessions.js';
import { syncGitCommonKey, gitCoordinationUnknown } from '../lib/git-common.js';
import { externalSlot, workspaceClaim, sameClaim } from './runtime-external.js';
import { reservationId, reservationInput, reservedLaunchInput, sameReservationWorkspace,
  isSubagentRequestId, validateSubagentExecutionProfile } from './runtime-subagent-reservation.js';

const OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
/* status / recover 允许 bridge 换代后的旧 owner 继续查询：runtimeId /
 * runtimeGeneration / sessionId 是瞬时字段，事务的稳定归属是项目、工作区
 * 与 conversation。native session 是否仍一致由 message-edit 服务回读
 * get_state 后判定，不一致会走 recovery_required(stale_session)。 */
const RECOVERY_OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId'];
const COMMANDS = new Set(['prompt', 'steer', 'follow_up', 'abort', 'get_state', 'get_messages', 'get_entries', 'get_tree', 'get_session_stats', 'get_available_models', 'get_available_thinking_levels', 'get_commands', 'set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level', 'set_session_name', 'extension_ui_response', 'compact']);
const TURNS = new Set(['prompt', 'steer', 'follow_up']);
/* 编辑事务期间允许的只读命令与用户级控制：读状态、看历史、Stop、审批应答。
 * 其余命令都会改变历史、owner 或运行代次，一律 edit_in_progress。 */
const EDIT_READ_ONLY = new Set(['get_state', 'get_messages', 'get_entries', 'get_tree', 'get_session_stats', 'get_available_models', 'get_available_thinking_levels', 'get_commands']);
const EDIT_ALLOWED = new Set(['abort', 'extension_ui_response']);
const isLocalCommand = cmd => cmd?.type === 'prompt' && typeof cmd.message === 'string' && cmd.message.trim() === '/gui-capture disable';
const MAX_PENDING_TURNS = 32;
const fail = code => Object.assign(Error(code), { code });
const closed = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k));
const rootKey = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const projectWorkspace = w => typeof w?.workspaceId === 'string' && w.workspaceId.startsWith('project-');

function conflictReason({ root, gitCommon: key }, live) {
  if (root && live.root && rootsOverlap(root, live.root)) return 'path';
  if (gitCoordinationUnknown(key) || gitCoordinationUnknown(live.gitCommon)) return 'unknown';
  return key && key === live.gitCommon ? 'repository' : null;
}

// Use the same predicate for active Planner roots in the composition root.
export function workspaceConflict(a, b) {
  return Boolean(conflictReason(workspaceClaim(a), workspaceClaim(b)));
}

// A registry owns lifetimes, not Pi's session schema. All executable adapters and
// workspace admission/health are injected by the composition root.
export function createRuntimeRegistry({ dataDir, factory, resolveWorkspace, validateWorkspace = async () => {},
  publish = () => {}, externalCount = () => 0, beforeStart = () => null, beforeCommand = () => null,
  admission = (_args, action) => action(), onFocus = async () => {}, maxEvents = 200, maxBytes = 1024 * 1024,
  logEvent = null, providerLifecycle = () => {}, sharedAdmission = async () => { throw fail('tool_guard_unavailable'); },
  sessionTitle = null, executionValidation = false, executionStore = null, resolveExecutionProfile = null,
  compactionCheckMs = 30000 } = {}) {
  const diagLog = typeof logEvent === 'function' ? logEvent : () => {};
  const safeLog = (event, details = {}) => { try { diagLog(event, details); } catch { /* observation only */ } };
  const backendInstance = randomUUID(), records = new Map(), lives = new Map(), leases = new Map(), revisions = new Map();
  // Pi and external owners share leases. Only the Pi index owns v1 records.
  const external = new Map();
  const probes = new Map();
  const liveCount = () => lives.size + external.size + probes.size;
  // Empty-home detection owns a process, but no project workspace or Pi
  // record. Register before starting it and retain failed close receipts.
  function reserveProbe(id, close) {
    guardStore();
    if (draining) throw fail('stale_runtime');
    if (probes.has(id)) throw fail('session_in_use');
    let pending;
    const slot = { release() {
      pending ??= Promise.resolve().then(close).then(() => {
        if (probes.get(id) === slot) probes.delete(id);
      }, error => {
        pending = null;
        throw error;
      });
      return pending;
    } };
    probes.set(id, slot);
    return slot;
  }
  function acquireSlot(slot) {
    if (!leases.has(slot.key)) leases.set(slot.key, new Set());
    leases.get(slot.key).add(slot);
    if (slot.external) external.set(slot.id, slot);
    else lives.set(slot.record.conversationId, slot);
  }
  function releaseSlot(slot) {
    leases.get(slot.key)?.delete(slot);
    if (!leases.get(slot.key)?.size) leases.delete(slot.key);
    const index = slot.external ? external : lives;
    const id = slot.external ? slot.id : slot.record.conversationId;
    if (index.get(id) === slot) index.delete(id);
  }
  function checkStart(workspace) {
    if (draining) throw fail('stale_runtime');
    const blocked = beforeStart(workspace);
    if (blocked) throw fail(blocked);
    if (external.size && visitOverlapping(workspace.root, slot => !slot.shared, external.values())) throw fail('workspace_in_use');
  }
  async function reserveExternal(args) {
    guardStore();
    if (!closed(args, ['id', 'cwd', 'cleanup', 'shared']) ||
        args.shared !== undefined && typeof args.shared !== 'boolean') throw fail('invalid_request');
    function admit(slot) {
      guardStore();
      if (draining) throw fail('stale_runtime');
      const root = slot.claim.root;
      const blocked = beforeStart({ root, cwd: root });
      if (blocked) throw fail(blocked);
      if (visitOverlapping(root, other => other !== slot && (!slot.shared || other.external && !other.shared))) {
        throw fail('workspace_in_use');
      }
    }
    const slot = externalSlot(args, { admit, current: value => external.get(value.id) === value, remove: releaseSlot });
    slot.key = rootKey(slot.claim.root);
    admit(slot);
    if (records.has(slot.id) || external.has(slot.id)) throw fail('session_in_use');
    acquireSlot(slot);
    return slot.lease;
  }
  // Project text is scoped to a conversation. Keep that GUI identity
  // across restarts without creating a native Pi session.
  const provisional = new Set();
  const discardedDrafts = new Set();
  // A project draft may have a real transcript before its first Pi launch.
  // Keep this bit out of Pi metadata and the versioned conversations manifest.
  const primaryDrafts = new WeakSet();
  const primaryReservations = new WeakMap();
  const primaryMarker = id => path.join(dataRoot, 'primary-' + id + '.json');
  const reusableDrafts = new WeakSet();
  const storedDraftKinds = new WeakMap();
  // View-only receipt for a proven lost ordinary runner. The original record
  // owns its lifetime, not a PID, replacement generation or persisted grant.
  const runnerExits = new WeakMap();
  // Display-only, scoped to the observed record and stable native session.
  // No history heuristics, manifest schema change, or new persistent authority.
  const pullRequests = new WeakMap();
  // In-flight request coalescing only; lives/leases remain the lifetime owners.
  const reservedLaunches = new Map();
  // These records have a verified binding newer than the v1 manifest. A
  // successful replacement writes every reserved child in the same snapshot.
  const pendingChildBindings = new Set();
  const pendingResumes = new Map();
  const pendingNativeAdmissions = new Map();
  // Completed edit isolation receipts survive removal of the old live. They
  // authorize only status/recover for that exact transaction, never execution.
  const editRecoveryResults = new Map();
  // Keyed by conversation AND requestId: two sessions may legitimately reuse a
  // client-supplied id, and one receipt must never answer the other's query.
  const recoveryKey = (expected, requestId) => `${expected?.conversationId}\u0000${requestId}`;
  const sameClosedOwner = (receipt, expected) => Boolean(receipt) && OWNER_KEYS.every(key => receipt[key] === expected[key]);
  function recoveredEdit(expected, requestId) {
    if (!closed(expected, OWNER_KEYS) || OWNER_KEYS.some(key => !Object.hasOwn(expected, key))) throw fail('stale_runtime');
    const receipt = editRecoveryResults.get(recoveryKey(expected, requestId));
    if (!receipt) return null;
    // A receipt belongs to the exact retired owner. A different generation or
    // native session cannot reuse it to read or release that transaction.
    if (!sameClosedOwner(receipt.owner, expected)) throw fail('stale_runtime');
    return receipt.result;
  }
  let revision = 0, contextRevision = 0;
  const details = executionValidation === true ? createExecutionDetailIndex({
    isCurrent: async (scope, branchEpoch) => {
      try {
        const live = resolve(scope.owner);
        await validateWorkspace(live.record.workspace);
        return live === resolve(scope.owner) && live.executionBranchEpoch === branchEpoch;
      } catch { return false; }
    },
    readBranch: scope => executionBranch(scope.owner),
  }) : null;
  fs.mkdirSync(dataDir, { recursive: true });
  const dataRoot = fs.realpathSync(dataDir), manifest = path.join(dataRoot, 'conversations.json');
  const rootIdentity = fs.statSync(dataRoot);
  /* 待落盘分支标记（首节点分叉：后端已经选定新 native UUID，但 Pi 还没把
   * 第一条消息写盘）放在 side-car 文件里，**不进 conversations.json** ——
   * 否则一旦回退到不认识该键的旧版本，整份 manifest 会被判为非法，
   * 全部普通会话不可见。旧版本天然忽略 side-car；降级后该记录退化为
   * 普通的「文件尚未存在」会话，resume 以 session_unavailable 失败关闭，
   * 不产生写操作，也不覆盖任何原生数据。 */
  const branchPendingDir = path.join(dataRoot, 'branch-pending');
  const draftIndexFile = path.join(dataRoot, 'project-drafts.json');
  const branchPendingFile = conversationId => path.join(branchPendingDir, conversationId);
  const readJson = file => JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file)));
  function loadDraftIndex() {
    const stat = fs.lstatSync(draftIndexFile, { throwIfNoEntry: false });
    if (!stat) return new Map();
    if (!stat.isFile() || stat.nlink !== 1) throw Error();
    const value = readJson(draftIndexFile);
    if (value.version !== 1 || !Array.isArray(value.drafts)) throw Error();
    const index = new Map();
    for (const row of value.drafts) {
      if (!Array.isArray(row) || row.length !== 3 || index.has(row[0])
        || !row.slice(0, 2).every(id => typeof id === 'string' && /^[\da-f-]{36}$/.test(id))
        || !['reusable', 'independent'].includes(row[2])) throw Error();
      index.set(row[0], { requestId: row[1], kind: row[2] });
    }
    return index;
  }
  // An orphan in the sidecar cannot create a conversation. Conversely a
  // manifest row without a native identity is never proof of a draft kind.
  const unavailableDrafts = new WeakSet();
  let draftIndex, incompleteIndex = false;
  try { draftIndex = loadDraftIndex(); }
  catch { incompleteIndex = true; }
  function guardDraftIndex() {
    try {
      if (incompleteIndex) throw Error();
      const disk = loadDraftIndex();
      if (disk.size !== draftIndex.size) throw Error();
      for (const [id, proof] of draftIndex) {
        const actual = disk.get(id);
        if (actual?.requestId !== proof.requestId || actual.kind !== proof.kind) throw Error();
      }
    } catch { throw fail('draft_unavailable'); }
  }
  function guardDraft(record) {
    if (unavailableDrafts.has(record)) throw fail('draft_unavailable');
    if (!storedDraftKinds.has(record) || !provisional.has(record.conversationId)) return;
    const proof = draftIndex?.get(record.conversationId);
    if (records.get(record.conversationId) !== record || proof?.requestId !== record.requestId
      || proof?.kind !== storedDraftKinds.get(record)) throw fail('draft_unavailable');
    guardDraftIndex();
  }
  function guardLaunch(live) {
    try { guardDraft(live.record); }
    catch (error) {
      // Invalidate synchronously, including during ready callbacks. Retirement
      // waits for a pending factory and keeps the lease until cleanup is proven.
      void retire(live).catch(() => {});
      throw error;
    }
    if (!belongs(live)) throw fail('stale_runtime');
  }
  async function startAdapter(live) {
    guardLaunch(live);
    checkStart(live.record.workspace);
    await live.adapter.start();
    guardLaunch(live);
  }
  function loadBranchPending(record) {
    const stat = fs.lstatSync(branchPendingFile(record.conversationId), { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile()) throw Error();
    if (record.sessionLocator || record.sessionIdentity
      || typeof record.sessionId !== 'string' || !/^[a-f\d-]{36}$/i.test(record.sessionId) || !projectWorkspace(record.workspace)) throw Error();
    return true;
  }
  function saveBranchPending(conversationId) {
    fs.mkdirSync(branchPendingDir, { recursive: true });
    const target = branchPendingFile(conversationId);
    try { fs.unlinkSync(target); } catch { /* absent is fine; stale content is replaced below */ }
    fs.writeFileSync(target, 'pending\n', { flag: 'wx', mode: 0o600 });
  }
  function dropBranchPending(conversationId) {
    try {
      if (!fs.lstatSync(branchPendingFile(conversationId)).isSymbolicLink()) fs.unlinkSync(branchPendingFile(conversationId));
    } catch { /* 缺失或不可删都不构成写权限；内存态已收口，重启后形状校验兜底 */ }
  }
  let queue = Promise.resolve(), draining = false, disposed = false, invalid = false, focused = null;
  const readRestartImpact = createRestartImpactReader();
  try {
    const manifestStat = fs.lstatSync(manifest, { throwIfNoEntry: false });
    if (manifestStat) {
      // This is accumulated local metadata, not a single-request payload. Its
      // size/count must not turn retained conversations into an admission cap.
      if (!manifestStat.isFile()) throw Error();
      const value = readJson(manifest);
      if (value.version !== 1 || !Array.isArray(value.items)) throw Error();
      for (const r of value.items) {
        if (!closed(r, ['conversationId', 'workspace', 'sessionId', 'sessionLocator', 'sessionIdentity', 'sessionName', 'nameSource', 'createdAt', 'requestId']) || typeof r.conversationId !== 'string'
          || !/^[\da-f-]{36}$/.test(r.conversationId) || records.has(r.conversationId)
          || !closed(r.workspace, ['projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'cwd', 'root', 'branch'])
          || (r.sessionName !== undefined && (typeof r.sessionName !== 'string' || r.sessionName.length > 200))
          || (r.nameSource !== undefined && !['native', 'seed'].includes(r.nameSource))
          || (r.requestId !== undefined && (typeof r.requestId !== 'string' || !/^[\da-f-]{36}$/.test(r.requestId)))
          || (r.sessionIdentity != null && (!closed(r.sessionIdentity, ['dev', 'ino', 'birthtimeMs'])
            || !['dev', 'ino', 'birthtimeMs'].every(k => typeof r.sessionIdentity[k] === 'number' && Number.isFinite(r.sessionIdentity[k]))))
          || !['projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'cwd', 'root'].every(k => typeof r.workspace[k] === 'string')) throw Error();
        /* 旧记录没有 nameSource：`openProjectSession` 曾把显示标题写进
         * sessionName，无法证明它是 Pi 原生名。按 seed 保守处理，等一次
         * get_state 明确读到原生名后再升级为 native。 */
        r.nameSource = r.nameSource === 'native' ? 'native' : 'seed';
        if (loadBranchPending(r)) r.unflushedBranch = true;
        const draft = draftIndex?.get(r.conversationId);
        const ordinary = projectWorkspace(r.workspace) && !isSubagentRequestId(r.requestId);
        const unsent = !r.sessionId && !r.sessionLocator && !r.sessionIdentity && !r.unflushedBranch;
        if (draft && draft.requestId === r.requestId && ordinary) {
          if (fs.lstatSync(primaryMarker(r.conversationId), { throwIfNoEntry: false })) primaryDrafts.add(r);
          if (draft.kind === 'reusable' && unsent) reusableDrafts.add(r);
          storedDraftKinds.set(r, draft.kind);
          if (unsent) provisional.add(r.conversationId);
        } else if (ordinary && unsent && r.requestId) {
          unavailableDrafts.add(r);
          incompleteIndex = true;
        }
        records.set(r.conversationId, r);
      }
    }
  } catch { invalid = true; records.clear(); provisional.clear(); }
  function guardStore() {
    try {
      const now = fs.statSync(dataRoot);
      if (disposed || invalid || fs.realpathSync(dataRoot) !== dataRoot || now.dev !== rootIdentity.dev || now.ino !== rootIdentity.ino
        || fs.lstatSync(manifest, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error();
    } catch {
      safeLog('runtime.owner_rejected', { operation: 'guard', reason: 'registry_unavailable' });
      throw fail('registry_unavailable');
    }
  }
  function save({ writeDraftIndex = false } = {}) {
    guardStore();
    /* 待落盘分支标记只存在于内存与 side-car。manifest 序列化时剥掉
     * unflushedBranch，保持与旧版本完全相同的白名单形状 —— 回退不再需要
     * 清理或迁移。side-car 先写：中途崩溃只会丢标记（resume 失败关闭），
     * 不会把错误授权带进磁盘。 */
    const flagged = new Set([...records.values()].filter(r => r.unflushedBranch === true).map(r => r.conversationId));
    if (flagged.size) fs.mkdirSync(branchPendingDir, { recursive: true });
    for (const id of flagged) saveBranchPending(id);
    try {
      for (const name of fs.readdirSync(branchPendingDir)) if (!flagged.has(name)) dropBranchPending(name);
    } catch { /* 目录不存在即没有可清理项 */ }
    const items = [], drafts = [];
    for (const record of records.values()) {
      const unsent = provisional.has(record.conversationId), kind = storedDraftKinds.get(record);
      if (unsent && !kind) continue;
      if (writeDraftIndex && kind) drafts.push([record.conversationId, record.requestId, kind]);
      const { unflushedBranch: _pending, ...stored } = record;
      // A transient native process is not a resumable Pi session.
      if (unsent) stored.sessionId = stored.sessionLocator = stored.sessionIdentity = null;
      items.push(stored);
    }
    // The sidecar marks records before they become durable. An orphaned mark
    // from an interrupted save cannot create a record or grant authority.
    if (writeDraftIndex) {
      guardDraftIndex();
      replaceMetadata(draftIndexFile, { version: 1, drafts });
      draftIndex = new Map(drafts.map(([id, requestId, kind]) => [id, { requestId, kind }]));
    }
    replaceMetadata(manifest, { version: 1, items });
    pendingChildBindings.clear();
  }
  function replaceMetadata(target, value) {
    const tmp = path.join(dataRoot, `.conversations-${randomUUID()}.tmp`);
    try { fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true }); fs.renameSync(tmp, target); }
    catch { throw fail('metadata_write_failed'); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  function serialize(action) { const task = queue.catch(() => {}).then(action); queue = task.catch(() => {}); return task; }
  function withNativeAdmission(sessionId, action) {
    if (!sessionId) return action();
    pendingNativeAdmissions.set(sessionId, (pendingNativeAdmissions.get(sessionId) || 0) + 1);
    return action().finally(() => {
      const remaining = pendingNativeAdmissions.get(sessionId) - 1;
      if (remaining) pendingNativeAdmissions.set(sessionId, remaining);
      else pendingNativeAdmissions.delete(sessionId);
    });
  }
  function conflictingNativeSession(sessionId, conversationId = null) {
    return Boolean(sessionId) && [...lives.values()].some(live => live.record.conversationId !== conversationId
      && (live.sessionId === sessionId || live.record.sessionId === sessionId || live.branchSessionId === sessionId));
  }
  function owner(live) { return { backendInstance, ...Object.fromEntries(['projectId', 'repoId', 'workspaceId', 'workspaceEpoch'].map(k => [k, live.record.workspace[k]])),
    conversationId: live.record.conversationId, runtimeId: live.id, runtimeGeneration: live.generation, sessionId: live.sessionId }; }
  function belongs(live) { return !disposed && lives.get(live.record.conversationId) === live && !live.retired; }
  function resolve(expected, allowRetired = false) {
    if (!closed(expected, OWNER_KEYS) || OWNER_KEYS.some(k => !Object.hasOwn(expected, k))) {
      safeLog('runtime.owner_rejected', { operation: 'resolve', reason: 'owner_shape' });
      throw fail('stale_runtime');
    }
    const live = lives.get(expected.conversationId);
    if (!live || (!allowRetired && !belongs(live)) || OWNER_KEYS.some(k => owner(live)[k] !== expected[k])) {
      safeLog('runtime.owner_rejected', { operation: 'resolve', reason: 'owner_stale' });
      throw fail('stale_runtime');
    }
    if (live.branching) throw fail('runtime_busy');
    return live;
  }
  function resolveRecovery(expected, requestId = null) {
    if (!closed(expected, OWNER_KEYS) || OWNER_KEYS.some(k => !Object.hasOwn(expected, k))) {
      safeLog('runtime.owner_rejected', { operation: 'resolve_recovery', reason: 'owner_shape' });
      throw fail('stale_runtime');
    }
    const live = lives.get(expected.conversationId);
    if (!live || (live.retired && (!requestId || live.editCleanupRequest !== requestId
      || !sameClosedOwner(live.closedOwner, expected)))
      || RECOVERY_OWNER_KEYS.some(k => owner(live)[k] !== expected[k])) {
      safeLog('runtime.owner_rejected', { operation: 'resolve_recovery', reason: 'owner_stale' });
      throw fail('stale_runtime');
    }
    return live;
  }
  function disposeResource(live, resource) {
    resource.invalid = true;
    if (resource.disposal) return resource.disposal;
    resource.disposal = Promise.resolve().then(() => resource.dispose()).then(() => {
      live.resources.delete(resource);
    }).catch(() => { resource.disposal = null; throw fail('cleanup_pending'); });
    return resource.disposal;
  }
  function invalidateResources(live) {
    const resources = [...live.resources];
    for (const resource of resources) resource.invalid = true;
    return Promise.allSettled(resources.map(resource => disposeResource(live, resource))).then(results => {
      if (results.some(result => result.status === 'rejected')) throw fail('cleanup_pending');
    });
  }
  function settleResources(live) {
    // Focus may happen inside a resource's preparing operation. Waiting here
    // would make focus -> dispose -> prepare -> focus a lifecycle deadlock.
    // Revocation is synchronous; retire still awaits every retained disposal.
    void invalidateResources(live).catch(() => {
      if (belongs(live)) { live.error = 'cleanup_pending'; changed(live); }
    });
  }
  function bindResource(expected, resource) {
    const live = resolve(expected);
    if (!closed(resource, ['dispose']) || typeof resource.dispose !== 'function') throw fail('invalid_request');
    if (live.resources.size >= 32) throw fail('runtime_resource_limit');
    const binding = { expected: { ...expected }, dispose: resource.dispose, invalid: false, disposal: null };
    live.resources.add(binding);
    return Object.freeze({ isCurrent() {
      if (binding.invalid) return false;
      try { return resolve(binding.expected) === live; } catch { return false; }
    }, dispose: () => disposeResource(live, binding) });
  }
  const COMPLETED_STOPS = new Set(['stop', 'length']);
  /* P4-E：把一次真实运行结束归一成四种可展示终态。这里只消费 registry 已收到
   * 的生命周期证据，不读错误文本、不把连接状态或历史 replay 当成任务结果。
   * `generationResult` 是 model-generation.js 对同一 owner 的结构化总结；
   * 没有它时，才退回该次运行最后一条 assistant 消息的真实 stopReason。 */
  function terminalOutcome(live, event) {
    /* Pi 的 agent_settled 自带 aborted；它比 stopReason / 摘要更能说明这次
     * 运行是被中断的，必须先于 generationResult 判定。 */
    if (event?.aborted === true) return ['interrupted', 'user_cancelled'];
    const result = event?.generationResult;
    if (result && typeof result === 'object') {
      if (result.outcome === 'success') return ['completed', 'generation_completed'];
      if (result.outcome === 'failed') {
        const cancelled = result.failure?.class === 'user_cancelled'
          || live.abortRequested || live.lastAssistantStop === 'aborted';
        return cancelled ? ['interrupted', 'user_cancelled'] : ['failed', 'generation_failed'];
      }
      if (result.outcome === 'unknown') {
        return live.abortRequested || live.lastAssistantStop === 'aborted'
          ? ['interrupted', 'user_cancelled'] : ['unknown', 'unconfirmed'];
      }
    }
    if (live.abortRequested || live.lastAssistantStop === 'aborted') return ['interrupted', 'user_cancelled'];
    if (live.lastAssistantStop === 'error') return ['failed', 'generation_failed'];
    if (COMPLETED_STOPS.has(live.lastAssistantStop)) return ['completed', 'generation_completed'];
    return ['unknown', 'unconfirmed'];
  }
  function recordOutcome(live, kind, reason) {
    /* 一轮运行只收口一次。abort / preflight / bridge 崩溃可能先于同一轮的
     * settled 到达；之后即使再带 generationResult，也不能把已读掉或被用户
     * Stop 的终态重新变成一条后台提示。新一轮由 prompt / agent_start /
     * bridge 换代重新清空 claimed。 */
    if (live.outcomeClaimed) return;
    live.outcomeClaimed = true;
    /* 失败状态属于这一轮，和会话是否在后台无关；与终态一样只收口一次，
     * 否则重复/迟到的失败帧会在成功之后把 error 重新点亮。 */
    if (kind === 'failed') live.error = 'generation_failed';
    /* 正在看的会话不需要「后台完成」提示，但这一轮已经处理过。 */
    if (focused === live.record.conversationId) { live.outcome = null; return; }
    live.outcome = { kind, reason, sequence: ++live.outcomeRevision };
    live.attention = true;
  }
  function titleFor(record) {
    const live = lives.get(record.conversationId);
    try {
      /* dormant 记录的 sessionName 可能只是打开经典会话时写入的显示标题，
       * 不是 Pi 的原生名；只有 get_state 明确读到过原生名（nameSource=native）
       * 且 child 已 ready 时，才把它当作「已确认的原生名」。否则标题存储会
       * 保守地保留已有 manual 覆盖，而不是把显示种子误判成改名。 */
      const value = sessionTitle?.resolve?.(record, {
        nativeConfirmed: live?.everReady === true && record.nameSource === 'native',
      });
      if (value && typeof value.title === 'string' && value.title) return value;
    } catch { /* 标题解析失败退回原始字段，不影响 registry */ }
    return {
      title: record.sessionName || record.workspace.branch || (projectWorkspace(record.workspace) ? '新会话' : '并行会话'),
      source: record.nameSource === 'native' && record.sessionName ? 'manual' : record.sessionName || record.workspace.branch ? 'fallback' : 'default',
      revision: 0,
    };
  }
  function executionMetadata(live) {
    return { startSequence: live.executionStartSequence, observedAt: Date.now(), branchEpoch: live.executionBranchEpoch,
      ...(live.executionBoundAt === null ? {} : { sessionBound: true, previousSessionId: null, sessionBoundAtSequence: live.executionBoundAt }) };
  }
  function summary(record) {
    const live = lives.get(record.conversationId);
    const exit = !live && runnerExits.get(record);
    const outcome = live?.outcome || exit?.outcome;
    const title = titleFor(record);
    const pr = pullRequests.get(record);
    const project = projectWorkspace(record.workspace);
    const independentDraft = storedDraftKinds.get(record) === 'independent';
    // Keep the legacy record durable. The sidebar can still show it if a
    // native listing or a saved draft supplies evidence missing from this row.
    const unstartedProjectSession = project && !live && !unavailableDrafts.has(record) && !provisional.has(record.conversationId)
      && record.requestId && !isSubagentRequestId(record.requestId) && !record.unflushedBranch
      && !record.sessionLocator && !record.sessionIdentity && record.nameSource === 'seed'
      && (!record.sessionName || record.sessionName === '新会话') && title.revision === 0;
    // A reserved child keeps its workspace and SSE timeline for the parent
    // task surface. Its durable request namespace also survives cold startup.
    const kind = isSubagentRequestId(record.requestId) ? 'subagent' : project ? 'project' : 'worktree';
    return { conversationId: record.conversationId, workspace: { ...record.workspace }, kind,
      ...(unstartedProjectSession ? { unstartedProjectSession: true } : {}),
      /* P32.4：侧栏要按**创建时间**排会话，且点击不得让行换位。排序键必须来自
       * 后端持久记录（record.createdAt），不能由前端按「最近活动」猜 ——
       * 那正是「点一下行就跳位置」的来源。 */
      createdAt: typeof record.createdAt === 'string' ? record.createdAt : null,
      nativeSessionId: record.sessionId || null, hasHistory: Boolean(record.sessionLocator), provisional: provisional.has(record.conversationId),
      ...(unavailableDrafts.has(record) ? { draftUnavailable: true } : {}),
      ...(independentDraft ? { independentDraft: true } : {}),
      ...(primaryDrafts.has(record) && provisional.has(record.conversationId) ? { primaryHistory: true } : {}),
      ...(storedDraftKinds.get(record) === 'reusable' ? { reusableDraft: true } : {}),
      ...(provisional.has(record.conversationId) && (reusableDrafts.has(record) || independentDraft) ? { projectDraft: true } : {}),
      sessionName: record.sessionName || null, title: title.title,
      titleSource: title.source,
      /* titleRevision 是**标题**的修订号（持久化，跨重启），与下面的
       * `revision`（runtime 事件序号，仅进程内）不是一个东西。 */
      titleRevision: Number.isSafeInteger(title.revision) ? title.revision : 0,
      ...(pr && pr.sessionId === record.sessionId && pr.workspace === record.workspace ? { pullRequestUrl: pr.url } : {}),
      revision: revisions.get(record.conversationId) || 0,
      owner: live ? owner(live) : null, lifecycle: live?.lifecycle || 'dormant', activity: live?.activity || 'idle',
      eventSequence: live?.sequence ?? 0, compacting: Boolean(live?.compactRequest),
      ...(live?.compactRequest ? { compactionId: live.compactRequest.id,
        compactionUnconfirmed: live.compactRequest.unconfirmed } : {}),
      attention: live?.attention === true, focused: focused === record.conversationId, historyRequired: live?.historyRequired === true,
      outcome: outcome ? { kind: outcome.kind, reason: outcome.reason, sequence: outcome.sequence } : null,
      error: live?.error || (pendingChildBindings.has(record) ? 'metadata_write_failed' : exit ? 'runtime_unavailable' : null),
      stop: live?.adapter?.getState().stop || null,
      ...(live?.stopTarget ? { stopTarget: live.stopTarget } : {}),
      ...(live?.cleanupState ? { cleanupState: live.cleanupState } : {}),
      ...(live ? { execution: executionMetadata(live) } : {}) };
  }
  function snapshot() { return { ok: !invalid, ...(invalid ? { code: 'registry_unavailable' } : {}),
    backendInstance, focusedConversationId: focused, liveCount: liveCount(),
    totalCount: liveCount() + externalCount(), items: [...records.values()].map(summary),
    ...(discardedDrafts.size ? { discardedDrafts: [...discardedDrafts] } : {}) }; }
  function touch(live) { revisions.set(live.record.conversationId, ++revision); }
  function changed(live) { if (belongs(live)) { touch(live); publish({ type: 'runtime_state', owner: owner(live), item: summary(live.record) }); } }
  function endSteering(live) {
    live.steerStart = null;
    for (const finish of live.steerReceipts.values()) finish('acceptance_unknown');
    live.steerReceipts.clear();
  }
  function clearCompaction(live) {
    const request = live.compactRequest;
    if (!request) return;
    clearTimeout(request.timer);
    live.compactRequest = null;
    if (request.manual) live.adapter?.retireCompaction?.(request.id);
  }
  function scheduleCompactionCheck(live, request) {
    clearTimeout(request.timer);
    request.timer = setTimeout(() => void checkCompaction(live, request), compactionCheckMs);
    request.timer.unref?.();
  }
  function beginCompaction(live, reason, manual = false) {
    const request = { id: randomUUID(), reason, manual, started: !manual, unconfirmed: false };
    live.compactRequest = request;
    live.compactionRevision++;
    scheduleCompactionCheck(live, request);
    return request;
  }
  function recoverFailedStop(live, request) {
    // A parent wrapper can reject before the bridge creates a Stop, or
    // after the compact response has already arrived. Retire only the local
    // stopping state. An active reservation still blocks every turn.
    if (live.activity === 'stopping' && !live.adapter.getState().stop?.pending) {
      live.activity = live.agentActive || live.pendingTurns.size ? 'running' : 'idle';
    }
    if (request && live.compactRequest === request) {
      request.unconfirmed = true;
      void checkCompaction(live, request);
    }
  }
  // Pi emits unnumbered start/end events. A timeout only asks for a new
  // observation. In particular, idle before compact() finishes its initial
  // await abort() does not prove the command has even started.
  async function checkCompaction(live, request) {
    if (!belongs(live) || live.compactRequest !== request || request.checking) return;
    clearTimeout(request.timer);
    const sessionId = live.sessionId, stop = live.adapter.getState().stop;
    const observation = request.observation;
    request.checking = true;
    let state;
    try { state = await live.adapter.request({ type: 'get_state' }, { strict: true, timeoutMs: 3000 }); }
    catch { /* A failed read is not an idle receipt. */ }
    request.checking = false;
    if (!belongs(live) || live.compactRequest !== request) return;
    if (observation !== request.observation) return checkCompaction(live, request);
    const sameSession = sessionId && sessionId === live.sessionId && state?.sessionId === sessionId
      && live.adapter.getState().state === 'ready';
    if (sameSession && state.isCompacting === true) request.started = true;
    const idle = sameSession && state.isCompacting === false && state.isStreaming === false && state.pendingMessageCount === 0;
    const pendingStop = live.adapter.getState().stop;
    const manualStop = request.manual && stop?.abortWritten && pendingStop?.generation === stop.generation;
    if (idle && request.started && (!pendingStop || manualStop)) {
      if (pendingStop) live.adapter.confirmCompactionStop?.(stop.generation);
      if (live.compactRequest === request && !live.adapter.getState().stop?.pending) clearCompaction(live);
    }
    if (live.compactRequest === request) {
      scheduleCompactionCheck(live, request);
      const unconfirmed = !sameSession || state.isCompacting !== true;
      if (request.unconfirmed === unconfirmed) return;
      request.unconfirmed = unconfirmed;
    }
    changed(live);
  }
  function observeCompaction(live, event) {
    let request = live.compactRequest;
    if (event.type === 'response' && event.command === 'compact') {
      if (!request?.manual || event.id !== request.id || typeof event.success !== 'boolean') return null;
      if (live.adapter.getState().stop?.pending) {
        request.started = true;
        request.observation = 'response';
        void checkCompaction(live, request);
      } else clearCompaction(live);
      return event;
    }
    if (event.type === 'compaction_start') {
      if (live.lifecycle !== 'ready') return null;
      if (!request) request = beginCompaction(live, event.reason);
      if (request.reason !== event.reason || request.observedStart) return null;
      request.started = request.observedStart = true;
      request.observation = 'started';
      request.unconfirmed = false;
      return { ...event, compactionId: request.id };
    }
    if (event.type === 'compaction_end') {
      if (!request || request.reason !== event.reason || request.observation === 'ended') return null;
      request.observation = 'ended';
      // Automatic compaction may continue the same turn (willRetry). Only
      // retire that phase; agent_settled still owns the enclosing turn.
      if (!request.manual && !live.adapter.getState().stop?.pending) clearCompaction(live);
      else void checkCompaction(live, request);
      return { ...event, compactionId: request.id };
    }
    if (request && event.type === 'stop_state' && event.state === 'stopped' && event.pending === false) clearCompaction(live);
    if (request && !request.manual && event.type === 'agent_settled' && !live.adapter.getState().stop?.pending) clearCompaction(live);
    return event;
  }
  function emit(live, event) {
    if (!belongs(live) || live.branching || !event || typeof event.type !== 'string') return;
    const extensionUi = event.type === 'extension_ui_request' && FIRE_AND_FORGET_METHODS.includes(event.method);
    if (event.type === 'extension_ui_request' && !isDialogRequest(event) && !extensionUi) return;
    // Only bridge lifecycle evidence can establish a new process for UI effects.
    if (extensionUi && (live.bridgeRun < 1 || event.bridgeRun !== live.bridgeRun)) return;
    if (event.type === 'bridge_status' && event.state === 'ready') {
      try { guardLaunch(live); } catch { return; }
    }
    if (event.type === 'runtime_pull_request_observed') {
      const pr = githubPullRequest(event.url);
      const scope = owner(live), workspace = live.record.workspace, gitCommon = live.claim.gitCommon;
      if (!pr || isSubagentRequestId(live.record.requestId) || !scope.sessionId || scope.sessionId !== live.record.sessionId
        || !gitCommon || gitCoordinationUnknown(gitCommon) || gitCommon !== syncGitCommonKey(workspace.cwd)
        || event.bridgeRun !== live.bridgeRun || live.lifecycle !== 'ready' || (live.prReads?.size || 0) >= 3) return;
      // Recheck every owner axis after this local-only read.
      const epoch = live.executionBranchEpoch;
      const order = live.prOrder = (live.prOrder ?? 0) + 1;
      const proof = localPullRequestRepository(workspace.cwd, pr.repository);
      (live.prReads ??= new Set()).add(proof);
      void proof.then(matches => {
        const current = owner(live);
        if (!matches || !belongs(live) || live.branching || !live.prReads.has(proof)
          || live.executionBranchEpoch !== epoch || live.record.workspace !== workspace
          || scope.sessionId !== live.record.sessionId || gitCommon !== syncGitCommonKey(workspace.cwd)
          || OWNER_KEYS.some(key => current[key] !== scope[key])) return;
        if (order <= (live.prAccepted ?? 0)) return;
        live.prAccepted = order;
        if (pullRequests.get(live.record)?.url === pr.url) return;
        pullRequests.set(live.record, { url: pr.url, workspace, sessionId: scope.sessionId });
        changed(live);
      }).catch(() => {}).finally(() => live.prReads.delete(proof));
      return;
    }
    let executionBoundary = false;
    if (Number.isInteger(event.bridgeRun)) {
      if (event.bridgeRun < live.bridgeRun) return;
      if (event.bridgeRun > live.bridgeRun) { live.bridgeRun = event.bridgeRun; if (live.everReady) {
        details?.invalidate({ kind: 'runtime', owner: owner(live) });
        live.generation = randomUUID();
        live.executionStartSequence = live.sequence;
        live.executionBoundAt = null;
        executionBoundary = true;
        live.outcome = null; live.outcomeClaimed = false; live.runObserved = false;
        live.lastAssistantStop = null; live.abortRequested = false;
        settleResources(live);
      } }
    }
    if (event.type === 'execution_branch') {
      live.executionBranchEpoch += 1;
      live.executionStartSequence = live.sequence;
      details?.invalidate({ kind: 'runtime', owner: owner(live) });
      executionBoundary = true;
    }
    if (executionBoundary) delete live.pendingTitleObservation;
    if (executionBoundary || event.type === 'bridge_status' && event.state !== 'ready') {
      clearCompaction(live);
      live.stopAttempt = live.stopTarget = null;
      live.queuedInputs = 0;
    }
    event = observeCompaction(live, event);
    if (!event) return;
    if (executionBoundary || event.type === 'bridge_status' && event.state !== 'ready'
      || ['agent_settled', 'execution_stop', 'stop_state'].includes(event.type)) endSteering(live);
    if (executionBoundary || event.type === 'bridge_status' && event.state !== 'ready') live.executionCapture?.reset();
    if (event.type === 'bridge_status') {
      /* 只有 bridge 在**一次已观察/已提交的运行**中退出，才是「中断」；
       * 空闲时连接断开沿用原有 error/attention，不伪造任务终态。 */
      const runActive = live.agentActive || live.pendingTurns.size > 0;
      live.lifecycle = event.state === 'ready' ? (live.sessionRefreshBlocked ? 'error' : 'ready')
        : ['error', 'exited'].includes(event.state) ? 'error' : 'starting';
      if (event.state === 'ready') {
        live.everReady = true;
        void refreshSession(live).catch(() => {});
      }
      else { live.sessionRefresh = null; delete live.sessionRefreshBlocked;
        live.activity = 'idle'; live.agentActive = false; live.pendingTurns.clear(); live.editTurn = false; live.editUnresolved = false; live.editing = null; if (!live.everReady) live.sessionId = null; }
      if (['error', 'exited'].includes(event.state)) {
        live.error = 'runtime_unavailable'; live.attention = true;
        if (runActive) recordOutcome(live, 'interrupted', 'runtime_unavailable');
      }
    }
    if (event.type === 'message_edit' && typeof event.requestId === 'string' && typeof event.state === 'string') {
      applyEditStatus(live, event.requestId, { state: event.state });
    }
    // Pi may finish a turn while an added message still belongs to its
    // queue. A terminal event alone is not a queue clearance receipt.
    if (event.type === 'queue_update') {
      const count = Number.isSafeInteger(event.count) && event.count >= 0 ? event.count : null;
      // New submissions have already advanced the revision at admission.
      // Also cover messages queued by Pi itself, without keeping any text.
      if (count > live.queuedInputs && !live.pendingTurns.size) live.turnRevision++;
      live.queuedInputs = count;
    }
    if (event.type === 'stop_state' && !event.pending && event.queue === 'cleared') live.queuedInputs = 0;
    if (event.type === 'agent_start') {
      // A continuation without prompt admission must also own a fresh Stop.
      if (!live.stopTarget || live.activity === 'idle') {
        live.stopTarget = randomUUID();
        live.stopAttempt = null;
      }
      if (!live.agentActive && !live.pendingTurns.size) live.turnRevision++;
      live.steerStart = live.sequence + 1;
      live.agentActive = true; live.runObserved = true;
      live.editTurn = false;
      /* 若仍有未确认编辑事务（live.editing），不能单方面抹掉 editUnresolved
       * 而留下孤儿 live.editing 永久占锁；等 agent_settled 或显式 status/recover
       * 用权威证据统一收口。 */
      if (!live.editing) live.editUnresolved = false;
      live.outcome = null; live.outcomeClaimed = false;
      /* 自动重试/续跑会产生新的 agent_start，但不经过新的 prompt command；
       * 上一轮的失败错误必须在这里清掉，否则重试成功后详情仍显示上次失败。 */
      if (live.error === 'generation_failed') live.error = null;
      /* 自动重试/继续会产生新的 agent_start：上一轮的中断/停止证据不能
       * 带进这一轮，否则一次新的空 settled 会被误判成上一轮的取消。 */
      live.lastAssistantStop = null; live.abortRequested = false;
      if (live.activity !== 'stopping') live.activity = 'running';
    }
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      live.lastAssistantStop = typeof event.message.stopReason === 'string' ? event.message.stopReason : null;
    }
    if (event.type === 'agent_settled') {
      const runEnded = live.runObserved || live.agentActive || live.pendingTurns.size > 0
        || Boolean(event.generationResult) || event.aborted === true;
      live.editTurn = false;
      if (!live.editing) live.editUnresolved = false;
      live.agentActive = false; live.pendingTurns.clear(); live.approvals.clear(); if (live.activity !== 'stopping') live.activity = 'idle';
      /* 未确认编辑事务若在后台实际跑完一轮并 settled，主动做一次只读状态核对：
       * 若确实已被 Pi 接受或已回到原路径，自动释放锁，不让会话悬空在 edit_in_progress。 */
      if (live.editUnresolved && live.editing && typeof live.adapter?.messageEdit?.status === 'function') {
        const pendingId = live.editing;
        const snapshotOwner = owner(live);
        void live.adapter.messageEdit.status(recoveryEditIo(live, snapshotOwner, pendingId), pendingId)
          .then(result => applyEditStatus(live, pendingId, result))
          .catch(() => {});
      }
      /* 有终态时由 recordOutcome 决定是否点亮 attention；重复 settled 和
       * 已读掉的终态不能把通用 attention 点重新点亮。没有任何终态证据时，
       * 沿用原有的通用 attention。 */
      if (runEnded) {
        const [kind, reason] = terminalOutcome(live, event);
        recordOutcome(live, kind, reason);
      } else if (focused !== live.record.conversationId && !live.outcomeClaimed) {
        live.attention = true;
      }
      live.runObserved = false;
    }
    /* refreshSession 负责把「原生会话文件已经落盘」这件事确认下来：新建的
     * Runtime 会话在第一条消息之前 sessionLocator 还是 null。标题观察必须等
     * 这次核对完成，否则首轮成功时拿不到 locator，自动标题永远不会生成。 */
    /* 自动标题只观察**已确认成功且有可见输出**的终态。传的是后端持有的
     * locator/身份，不是 Renderer 能伪造的字段；service 会再读一次文件核对。 */
    if (event.type === 'agent_settled' && !isSubagentRequestId(live.record.requestId) && event.generationResult?.outcome === 'success'
      && event.generationResult.hasVisibleOutput === true && event.aborted !== true) {
      // One bounded eligibility record survives an obsolete refresh. A later
      // current proof may fulfill it; no unverified locator is retained here.
      live.pendingTitleObservation ??= { owner: owner(live), result: event.generationResult };
    }
    if (event.type === 'agent_settled') {
      const refresh = refreshSession(live).catch(() => false);
      // The first file may have appeared since ready. Keep this owner's proof
      // available to normal child completion without delaying Stop or shutdown.
      if (isSubagentRequestId(live.record.requestId)) live.childHistoryRefresh = refresh;
    }
    // A response settles only its captured request. Other requests may still be
    // awaiting acknowledgement, even before the first agent_start arrives.
    if (event.type === 'response' && typeof event.success === 'boolean' && TURNS.has(event.command) && live.pendingTurns.get(event.id) === event.command) {
      live.pendingTurns.delete(event.id);
      {
        // A successful RPC can also mean an extension consumed the input.
        const disposition = event.data?.disposition;
        const acknowledged = disposition === 'queued' || disposition === 'handled' ||
          event.command === 'prompt' && disposition === 'started';
        live.steerReceipts.get(event.id)?.(!event.success ? 'prompt_rejected'
          : acknowledged ? disposition : 'acceptance_unknown');
      }
      if (event.success === true && event.data?.disposition !== 'handled') live.agentActive = true;
      if (!live.agentActive && !live.pendingTurns.size && live.activity !== 'stopping') live.activity = 'idle';
    }
    if (event.type === 'stop_state') { live.activity = event.pending ? 'stopping' : 'idle'; if (!event.pending) { live.agentActive = false; live.pendingTurns.clear(); live.approvals.clear(); } }
    if (isDialogRequest(event)) {
      live.attention = true;
      if (!live.approvals.has(event.id) && live.approvals.size >= 32) live.approvals.delete(live.approvals.keys().next().value);
      live.approvals.set(event.id, event);
    }
    if (event.type === 'extension_ui_expired') {
      const approval = live.approvals.get(event.id);
      if (approval && (event.approvalDeadline == null || approval.approvalDeadline === event.approvalDeadline)) live.approvals.delete(event.id);
    }
    if (event.type === 'bridge_status' && event.state !== 'ready') live.approvals.clear();
    if (event.type === 'extension_error') live.attention = true;
    /* prompt preflight 失败没有 agent_start/agent_settled，但同一条 response
     * 已带有结构化 generationResult；它是该次提交的真实终态。 */
    if (event.type === 'response' && event.generationResult) {
      const [kind, reason] = terminalOutcome(live, event);
      recordOutcome(live, kind, reason);
    }
    // Diagnostic raw lines are never retained in parallel conversation buffers.
    if (event.type === 'bridge_stderr' || event.type === 'bridge_parse_error') { changed(live); return; }
    const frame = { type: 'runtime_event', owner: owner(live), eventSequence: ++live.sequence, event, execution: executionMetadata(live) };
    try {
      live.executionCapture?.observe(event, { sequence: frame.eventSequence, observedAt: frame.execution.observedAt });
    } catch { /* history evidence can never gate event publication */ }
    const historyRequired = live.historyRequired;
    // The HTTP recovery path consumes the same cursor as live SSE. Preserve
    // continuity without replaying a draft or a notification into a new view.
    const retained = extensionUi && (event.method === 'set_editor_text' || event.method === 'notify')
      ? { ...frame, event: { type: event.type, bridgeRun: event.bridgeRun } } : frame;
    const bytes = Buffer.byteLength(JSON.stringify(retained));
    if (bytes <= maxBytes) { live.events.push({ frame: retained, bytes }); live.bytes += bytes; }
    else live.historyRequired = true;
    while (live.events.length > maxEvents || live.bytes > maxBytes) { live.bytes -= live.events.shift().bytes; live.historyRequired = true; }
    // Seed authoritative scope before the first frame of a new generation or
    // branch, so receivers need not infer a predecessor from a sequence gap.
    if (executionBoundary) changed(live);
    publish(frame);
    // Content and tool frames carry their own cursor and change no session summary.
    // Crossing the backlog limit still requires a fresh historyRequired flag.
    const contentOnly = extensionUi || event.type === 'message_update' || event.type.startsWith('tool_execution_')
      || (event.type === 'message_start' || event.type === 'message_end') && event.message?.role === 'toolResult';
    if (!executionBoundary && (!contentOnly || historyRequired !== live.historyRequired)) changed(live);
    // An ordinary runtime has no automatic bridge restart. Publish its terminal
    // event first, then retire only this proven-dead generation. The task engine
    // owns restricted children; a failed readback or a live error is not an exit.
    if (event.type === 'bridge_status' && ['exited','error'].includes(event.state)
      && belongs(live) && projectWorkspace(live.record.workspace) && !isSubagentRequestId(live.record.requestId)
      && event.bridgeRun === live.bridgeRun && live.adapter?.lostRunner?.(event.bridgeRun) === true) {
      const outcome = live.outcome?.reason === 'runtime_unavailable' ? live.outcome : null;
      runnerExits.set(live.record, { outcome });
      void retire(live).catch(() => {}); // A failed disposal keeps the lease and cleanup_pending.
    }
  }
  async function refreshSession(live) {
    const token = Symbol('session-refresh'), expected = owner(live);
    live.sessionRefresh = token;
    const current = () => belongs(live) && !live.branching && live.sessionRefresh === token
      && Object.entries(expected).every(([key, value]) => owner(live)[key] === value)
      && live.adapter?.getState()?.state === 'ready';
    try { return await refreshSessionProof(live, current); }
    catch (error) {
      if (!current()) return false;
      // An incomplete read proves neither disappearance nor replacement.
      // Keep child/slot/lease; block new commands until a current proof or an
      // explicit restart/close. Older refreshes cannot downgrade this owner.
      live.sessionRefreshBlocked ??= { lifecycle: live.lifecycle };
      live.lifecycle = 'error';
      if (!live.error) live.error = 'session_state_unconfirmed';
      live.attention = true;
      changed(live);
      throw error;
    }
  }
  async function refreshSessionProof(live, current) {
    const state = await live.adapter?.request({ type: 'get_state' });
    if (!current() || typeof state?.sessionId !== 'string' || !state.sessionId || state.sessionId.length > 128) return false;
    if (live.record.sessionId && live.record.sessionId !== state.sessionId) {
      // Resume must select the proven disk session. Do not silently attach --continue.
      live.error = 'session_mismatch';
      safeLog('runtime.session_switch_failed', { phase: 'binding', code: 'session_mismatch' });
      void close(owner(live)).catch(() => {}); return;
    }
    if (conflictingNativeSession(state.sessionId, live.record.conversationId)) {
      live.error = 'session_in_use';
      safeLog('runtime.session_switch_failed', { phase: 'binding', code: 'session_in_use' });
      void close(owner(live)).catch(() => {}); return;
    }
    // Publish a bound owner only after the adapter has proved the native file.
    let verifiedIdentity;
    const locator = live.adapter.sessionLocator ? await live.adapter.sessionLocator(state, {
      onIdentity: value => { verifiedIdentity = value; },
    }) : null;
    if (!current()) return false;
    const record = live.record;
    let identity = null;
    if (locator) try {
      const stat = fs.statSync(locator);
      if (stat.isFile()) identity = { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs };
    } catch { /* The persisted identity below fails closed if the file vanished. */ }
    if (verifiedIdentity && (!identity || !currentLinuxHistory(locator, verifiedIdentity) || ['dev', 'ino', 'birthtimeMs'].some(k => identity[k] !== verifiedIdentity[k]))) {
      throw fail('session_unavailable');
    }
    if (record.unflushedBranch && locator && !identity) throw fail('session_unavailable');
    if (record.sessionIdentity && (!identity || !locator || !record.sessionLocator || rootKey(locator) !== rootKey(record.sessionLocator)
      || Object.keys(record.sessionIdentity).some(key => record.sessionIdentity[key] !== identity[key]))) {
      live.error = 'session_unavailable';
      changed(live);
      void close(owner(live)).catch(() => {});
      return;
    }
    record.sessionId = state.sessionId;
    record.sessionLocator = locator;
    // Reads pin this object across RPCs. A concurrent settlement that just
    // revalidated the same file must not invalidate those reads.
    record.sessionIdentity ??= identity;
    if (identity) provisional.delete(record.conversationId);
    if (identity) delete record.unflushedBranch;
    live.providerSessionIdentity ??= identity;
    if (live.sessionId === null) live.executionBoundAt = live.sequence;
    live.sessionId = state.sessionId;
    runnerExits.delete(record);
    if (live.activity === 'idle') void live.executionCapture?.checkpoint();
    if (typeof state.sessionName === 'string' && (state.sessionName.trim() || !projectWorkspace(live.record.workspace))) {
      /* 这条名字来自 get_state，是 Pi 的原生名；与打开会话时写入的显示种子
       * 区分开，标题裁决才知道它可以用来判定「用户是否改过名」。 */
      live.record.sessionName = state.sessionName.trim().replace(/\s+/g, ' ').slice(0, 200);
      live.record.nameSource = 'native';
    }
    if (projectWorkspace(record.workspace) && !isSubagentRequestId(record.requestId) && record.sessionIdentity && !record.sessionName) {
      try {
        const title = sessionTitle?.readHistoryTitle?.(historyTarget(record));
        // Use the existing v1 display seed, not a new durable field or a name
        // attributed to Pi. Older builds can still open the entire registry.
        if (typeof title === 'string' && title.trim()) {
          record.sessionName = title.replace(/\s+/g, ' ').trim().slice(0, 200);
          record.nameSource = 'seed';
        }
      } catch { /* Title history is optional. Keep the native session bound. */ }
    }
    if (live.sessionRefreshBlocked) {
      if (live.lifecycle === 'error') live.lifecycle = live.sessionRefreshBlocked.lifecycle;
      if (live.error === 'session_state_unconfirmed') live.error = null;
      delete live.sessionRefreshBlocked;
    }
    try { save(); } catch {
      if (isSubagentRequestId(record.requestId)) pendingChildBindings.add(record);
      else live.error = 'metadata_write_failed';
    }
    changed(live);
    providerLifecycle();
    const observation = live.pendingTitleObservation;
    delete live.pendingTitleObservation;
    if (observation && Object.entries(observation.owner).every(([key, value]) =>
      key === 'sessionId' && value === null || owner(live)[key] === value)) {
      try {
        sessionTitle?.observe?.({
          conversationId: record.conversationId, sessionId: live.sessionId || record.sessionId,
          sessionLocator: record.sessionLocator, sessionIdentity: record.sessionIdentity,
          cwd: record.workspace.cwd, sessionName: record.sessionName, createdAt: record.createdAt,
          aborted: false, generationResult: observation.result,
        });
      } catch { /* observation only */ }
    }
    return true;
  }
  function verifyStoredSession(record, file) {
    if (typeof file !== 'string' || !file || (record.sessionIdentity && !record.sessionLocator)
      || (record.sessionLocator && rootKey(file) !== rootKey(record.sessionLocator))
      || !readSessionText(file, { maxBytes: 0, expected: {
        sessionId: record.sessionId, cwd: record.workspace.cwd, sessionIdentity: record.sessionIdentity,
      } }).ok) throw fail('session_unavailable');
  }
  async function launchRecord(record, options = {}) {
    guardDraft(record);
    guardStore(); checkStart(record.workspace);
    if (!options.workspaceChecked) await validateWorkspace(record.workspace, record.sessionId);
    guardStore();
    guardDraft(record);
    checkStart(record.workspace);
    if (conflictingNativeSession(record.sessionId, record.conversationId)) throw fail('session_in_use');
    const key = rootKey(fs.realpathSync(record.workspace.root));
    const occupants = leases.get(key);
    const sharedPeers = projectWorkspace(record.workspace) ? [...lives.values()] : null;
    let sharedProof = null;
    const proveShared = async (current = () => true) => {
      const sharedCurrent = await sharedAdmission(record.workspace, sharedPeers.map(peer => {
        const isRetiredClean = () => peer.retired && peer.cleanupState === 'completed' && !lives.has(peer.record.conversationId)
          && !leases.get(peer.key)?.has(peer);
        return {
          workspace: peer.record.workspace,
          adapter: peer.adapter,
          isRetiredClean,
          ...(peer.started ? {
            waitForStart: () => peer.started.then(async adapter => {
              // A runner may already be draining resources at the next open.
              // Only a completed retirement authorizes dropping its proof.
              if (peer.retired && peer.retirePromise) await peer.retirePromise;
              if (isRetiredClean()) return null;
              if (peer.retired) throw fail('cleanup_pending');
              return adapter;
            }, async error => {
              if (peer.retirePromise) await peer.retirePromise.catch(() => {});
              else if (peer.retired && lives.get(peer.record.conversationId) === peer) await retire(peer).catch(() => {});
              if (isRetiredClean()) return null;
              throw error;
            }),
          } : {}),
        };
      }));
      if (!current()) throw fail('stale_runtime');
      guardDraft(record);
      // Startup/hello waits may outlive workspace, native-session or maintenance authority.
      await validateWorkspace(record.workspace, record.sessionId);
      guardStore();
      guardDraft(record);
      checkStart(record.workspace);
      if (typeof sharedCurrent !== 'function' || !sharedCurrent()) throw fail('tool_guard_unavailable');
      sharedProof = sharedCurrent;
    };
    if (!sharedPeers) { if (occupants?.size) throw fail('workspace_in_use'); }
    else {
      if (occupants && [...occupants].some(l => l.external ? !l.shared : !projectWorkspace(l.record.workspace))) throw fail('workspace_in_use');
      if (!options.deferFactory) await proveShared();
    }
    // External reservations can arrive during the async tool-guard proof.
    checkStart(record.workspace);
    const live = { record, id: randomUUID(), generation: randomUUID(), sessionId: null, lifecycle: 'starting', activity: 'idle', agentActive: false, pendingTurns: new Map(),
      turnRevision: 0, queuedInputs: 0, retirementRevision: 0,
      steerStart: null, steerReceipts: new Map(), compactRequest: null, compactionRevision: 0, stopAttempt: null, stopTarget: null,
      providerSessionIdentity: record.sessionIdentity,
      /* 启动时捕获的协调键：与闸门（Planner 互斥）使用同一份同步算法。
       * 同一仓库的所有工作树得到同一个键，路径包含之外的同库并发因此
       * 仍然被挡住；unknown（读取失败/形状异常）按保守重叠处理。 */
      claim: workspaceClaim(record.workspace.root),
      executionStartSequence: 0, executionBoundAt: null, executionBranchEpoch: 0,
      sequence: 0, events: [], bytes: 0, bridgeRun: 0, everReady: false, attention: false, historyRequired: false, error: null, retired: false, key, resources: new Set(), approvals: new Map(),
      /* P4-E：每轮运行至多一条后台终态；revision 单调递增，作为前端去重/排序的
       * 证据序号。runObserved 标记本轮确实观察到 agent_start 或提交成功。 */
      outcome: null, outcomeRevision: 0, outcomeClaimed: false, runObserved: false,
      lastAssistantStop: null, abortRequested: false,
      /* 历史消息编辑事务：`editing` 是当前 requestId（事务期间阻止普通 prompt），
       * `editTurn` 从 prompt 被接受保留到 agent_start/settled，堵住
       * 「response 已到、agent_start 还没到」那段窗口。`editUnresolved` 表示
       * 结果未知：锁必须保留到状态查询 / recover 给出可核对结论。 */
      editing: null, editTurn: false, editUnresolved: false };
    live.launchCurrent = () => !sharedPeers || typeof sharedProof === 'function' && sharedProof();
    if (executionStore) live.executionCapture = createExecutionTimelineCapture({
      store: executionStore, identity: scope => runtimeExecutionIdentity(scope.owner),
      readBranch: () => executionBranch(owner(live)),
    });
    acquireSlot(live);
    live.adapterReady = Promise.resolve().then(async () => {
      if (!belongs(live)) throw fail('stale_runtime');
      // A peer's tool-guard hello can wait for its startup. Internal launches
      // hold their own lease but must not hold the global lifecycle queue here.
      if (options.deferFactory && sharedPeers) {
        // Only cancel this peer's read-only proof wait. Once a factory has
        // begun acquiring resources, retirement must still await its cleanup.
        const cancelled = Promise.withResolvers();
        live.cancelSharedProof = () => cancelled.reject(fail('stale_runtime'));
        try { await Promise.race([proveShared(() => belongs(live)), cancelled.promise]); }
        finally { delete live.cancelSharedProof; }
      }
      guardLaunch(live);
      // The task store, not this v1 record, owns child policy. Consult it on
      // every launch (including ordinary resume), never just the initial call.
      let executionProfile = resolveExecutionProfile ? await resolveExecutionProfile({
        requestId: record.requestId || null, conversationId: record.conversationId,
        workspace: { ...record.workspace }, sessionId: record.sessionId,
      }) : null;
      if (isSubagentRequestId(record.requestId)) executionProfile = validateSubagentExecutionProfile(executionProfile, record.requestId);
      if (draining || !belongs(live)) throw fail('stale_runtime');
      guardLaunch(live);
      if (record.sessionIdentity) verifyStoredSession(record, record.sessionLocator);
      checkStart(record.workspace);
      live.adapter = await factory({ cwd: record.workspace.cwd, workspace: { ...record.workspace }, owner: owner(live),
        sessionId: record.sessionId, sessionLocator: record.sessionLocator, sessionIdentity: record.sessionIdentity,
        unflushedBranch: record.unflushedBranch === true,
        requestId: record.requestId || null,
        executionProfile: executionProfile || null, isCurrent: () => belongs(live) && !live.branching,
        isBranchCurrent: () => belongs(live) && Boolean(live.branching), getOwner: () => owner(live),
        getBranchEpoch: () => live.executionBranchEpoch }, event => emit(live, event));
      if (draining) throw fail('stale_runtime');
      guardLaunch(live);
    });
    changed(live);
    try {
      // Internal reserve/launch must not hold the global queue while factory
      // prepares bridges either. Its caller observes and retires failed work.
      if (options.deferFactory) return { live };
      await live.adapterReady;
      if (!belongs(live)) throw fail('stale_runtime');
      /* HTTP start 的启动等待不能在全局生命周期队列里进行：登记、租约和 factory
       * 预留已在队列内完成，adapter.start() 交给调用方在队列外等待。否则一个
       * 慢启动（例如工具守卫准备）会把无关工作区的 start/focus/close 全排在后。
       * launchRecord 的直接调用方（open/resume）保持原有的就绪即返回语义。 */
      if (options.deferStart) return { ok: true, deferStart: true, live, conversationId: record.conversationId, owner: owner(live), item: summary(record) };
      /* 新建会话（HTTP start）必须等到适配器确实开始启动，才能把「起不来」
       * 作为可见的失败返回；历史恢复/项目会话则在适配器就绪后立即返回，
       * 启动过程通过事件推进 —— 否则同项目 B 的共享启动准入只能排在 A
       * 完整启动之后，多个会话的启动被无谓地串行化。 */
      if (options.awaitStart) {
        await startAdapter(live);
      } else {
        /* 异步 start 的拒绝仍然必须有人观察：它只属于这个 live，退掉它自己，
         * 不能变成未处理的 rejection 把整个后端带走。 */
        void Promise.resolve().then(() => startAdapter(live)).catch(e => {
          if (!belongs(live)) return;
          live.lifecycle = 'error'; live.error = 'runtime_start_failed';
          safeLog('runtime.start_failed', { phase: 'start', code: e && e.code ? e.code : 'runtime_start_failed' });
          changed(live);
          void retire(live).catch(() => {});
        });
      }
      return { ok: true, conversationId: record.conversationId, owner: owner(live), item: summary(record) };
    } catch (e) {
      live.lifecycle = 'error'; live.error = 'runtime_start_failed';
      safeLog('runtime.start_failed', { phase: 'factory', code: e && e.code ? e.code : 'runtime_start_failed' });
      if (live.adapter || live.retirePromise) await retire(live).catch(() => {});
      else releaseSlot(live);
      throw fail(e.code || 'runtime_start_failed');
    }
  }
  function start(args) {
    if (!closed(args, ['id', 'epoch', 'project'])) return Promise.reject(fail('invalid_request'));
    const reserved = serialize(() => admission(args, async admitted => {
      guardStore();
      const workspace = admitted || await resolveWorkspace(args);
      const record = { conversationId: randomUUID(), workspace, sessionId: null, sessionLocator: null, nameSource: 'seed', createdAt: new Date().toISOString() };
      records.set(record.conversationId, record); save();
      try { return await launchRecord(record, { workspaceChecked: Boolean(admitted), deferStart: true }); }
      catch (e) { if (!lives.has(record.conversationId)) records.delete(record.conversationId); save(); throw e; }
    }));
    /* 只在本次 HTTP 请求自己的 Promise 上等待启动结果；全局队列在登记/租约/
     * factory 预留完成后就已释放，无关 Runtime 不必排在慢启动后面。失败只
     * 回收这一个 live，并回滚它新建的持久记录。 */
    return reserved.then(async ({ live, conversationId, owner: reservedOwner, item }) => {
      try {
        await startAdapter(live);
        return { ok: true, conversationId, owner: reservedOwner, item };
      } catch (e) {
        live.lifecycle = 'error'; live.error = 'runtime_start_failed';
        safeLog('runtime.start_failed', { phase: 'start', code: e && e.code ? e.code : 'runtime_start_failed' });
        if (live.adapter || live.retirePromise) await retire(live).catch(() => {});
        else releaseSlot(live);
        if (!lives.has(live.record.conversationId)) {
          records.delete(live.record.conversationId);
          try { save(); } catch { /* Later operations surface storage failure as before. */ }
        }
        throw fail(e.code || 'runtime_start_failed');
      }
    });
  }
  function recordByRequestId(requestId) {
    let found = null;
    for (const record of records.values()) if (record.requestId === requestId) {
      // Old ordinary callers scoped their keys to workspace. Ambiguous local
      // metadata is evidence to preserve, not authority to pick one child.
      if (found) throw fail('idempotency_conflict');
      found = record;
    }
    return found;
  }
  function reservationHandle(record) {
    return { ok: true, requestId: record.requestId, conversationId: record.conversationId,
      owner: lives.has(record.conversationId) ? owner(lives.get(record.conversationId)) : null, item: summary(record) };
  }
  function findByRequestId(requestId) {
    guardStore();
    if (!reservationId(requestId)) throw fail('invalid_request');
    const record = recordByRequestId(requestId);
    return record ? reservationHandle(record) : null;
  }
  function withReservationWorkspace(workspace, sessionId, action) {
    return admission({ id: workspace.workspaceId, epoch: workspace.workspaceEpoch }, async admitted => {
      guardStore();
      const blocked = beforeStart(workspace); if (blocked) throw fail(blocked);
      if (admitted && !sameReservationWorkspace(workspace, admitted)) throw fail('stale_workspace');
      // Production admission proves the workspace (and project resume/session)
      // while holding its lifecycle lock. Re-entering validateWorkspace here
      // would wait on the very Worktrees queue that is awaiting this callback.
      // The default/no-witness admission still needs the independent validation.
      if (!admitted) await validateWorkspace(workspace, sessionId);
      guardStore();
      const currentBlock = beforeStart(workspace); if (currentBlock) throw fail(currentBlock);
      return action();
    }, { workspace: { ...workspace }, sessionId });
  }
  // Backend-only: persist taskId/requestId BEFORE task->conversation writeback.
  // No adapter, model, root lease or parent lifetime is acquired by reserve.
  async function reserveInternal(args) {
    const { requestId, workspace } = reservationInput(args);
    return serialize(() => {
      guardStore();
      const existing = recordByRequestId(requestId);
      if (existing && !sameReservationWorkspace(existing.workspace, workspace)) throw fail('idempotency_conflict');
      return withReservationWorkspace(workspace, existing?.sessionId || null, () => {
        if (existing) return reservationHandle(existing);
        const record = { conversationId: randomUUID(), workspace, requestId, sessionId: null,
          sessionLocator: null, nameSource: 'seed', createdAt: new Date().toISOString() };
        records.set(record.conversationId, record);
        try { save(); }
        catch (error) { records.delete(record.conversationId); throw error; }
        return reservationHandle(record);
      });
    });
  }
  // Explicit execution/resume only. A failed launch preserves the reservation;
  // replaying reserve or reading history never retries execution. The caller
  // must separately authorize any subsequent launch after confirmed cleanup.
  function launchReserved(args, onCleanupPending) {
    let input;
    try { input = reservedLaunchInput(args); }
    catch (error) { return Promise.reject(error); }
    const { requestId, conversationId } = input;
    const pending = reservedLaunches.get(conversationId);
    if (pending) return pending.requestId === requestId ? pending.promise : Promise.reject(fail('idempotency_conflict'));
    const reserved = serialize(async () => {
      guardStore();
      const record = records.get(conversationId);
      if (!record) throw fail('unknown_conversation');
      if (record.requestId !== requestId || recordByRequestId(requestId) !== record) throw fail('idempotency_conflict');
      const live = lives.get(conversationId);
      if (live?.retired) throw fail('cleanup_pending');
      if (live) return { live, existing: true };
      const result = await withReservationWorkspace(record.workspace, record.sessionId, () =>
        launchRecord(record, { workspaceChecked: true, deferFactory: true }));
      // Publish this launch's adapter promise before the next reservation snapshots
      // its peers. Never hold the lifecycle queue for the factory, hello or turn.
      result.live.started = startReserved(result.live);
      void result.live.started.catch(() => {});
      return result;
    });
    async function startReserved(live) {
      try {
        await live.adapterReady;
        if (!belongs(live)) throw fail('stale_runtime');
        await validateWorkspace(live.record.workspace, live.record.sessionId);
        guardStore();
        if (!belongs(live)) throw fail('stale_runtime');
        const blocked = beforeStart(live.record.workspace); if (blocked) throw fail(blocked);
        if (!live.launchCurrent()) throw fail('tool_guard_unavailable');
        await startAdapter(live);
        return live.adapter;
      } catch (error) {
        safeLog('runtime.start_failed', { phase: 'reserved_launch', code: error?.code || 'runtime_start_failed' });
        // close() revokes ownership before queueing retirement. A late
        // validation/start failure must never retry that Stop's disposal.
        if (!belongs(live)) throw fail(error?.code || 'runtime_start_failed');
        try { await retire(live); }
        catch {
          // Only the initiating backend caller sees both sides of this exact
          // retirement. Do not recover a cleanup owner by conversation ID.
          if (live.cleanupState === 'failed' && lives.get(conversationId) === live) {
            onCleanupPending?.({ ...live.closedOwner }, owner(live));
          }
        }
        throw fail(error?.code || 'runtime_start_failed');
      }
    }
    const promise = reserved.then(async ({ live, existing }) => {
      if (!existing) await live.started;
      guardLaunch(live);
      return reservationHandle(live.record);
    }).finally(() => { if (reservedLaunches.get(conversationId)?.promise === promise) reservedLaunches.delete(conversationId); });
    reservedLaunches.set(conversationId, { requestId, promise });
    return promise;
  }
  function projectResult(record) {
    const item = summary(record);
    return { ok: true, conversationId: record.conversationId, owner: item.owner, item };
  }
  async function reserveProjectLaunch(record, { workspaceChecked = false, fresh = false } = {}) {
    const { live } = await launchRecord(record, { workspaceChecked, deferFactory: true });
    const prepared = live.adapterReady.then(() => {
      guardLaunch(live);
      if (!live.launchCurrent()) throw fail('tool_guard_unavailable');
      const blocked = beforeStart(record.workspace); if (blocked) throw fail(blocked);
    });
    // Overlapping peers need the adapter to have begun startup before they can
    // ask for its native tool proof. Unrelated peers never wait on this.
    live.started = prepared.then(async () => {
      await startAdapter(live);
      return live.adapter;
    }).catch(async error => {
      if (belongs(live)) {
        live.lifecycle = 'error'; live.error = 'runtime_start_failed';
        safeLog('runtime.start_failed', { phase: 'start', code: error?.code || 'runtime_start_failed' });
        changed(live);
      }
      await retire(live).catch(() => {});
      throw error;
    });
    void live.started.catch(() => {});
    return { live, prepared, fresh };
  }
  async function completeProjectLaunch(result) {
    if (!result.prepared) return result;
    const { live, fresh } = result;
    try {
      // Only indexed drafts depend on a revocable sidecar throughout start.
      // This wait is outside serialization, so other projects can progress.
      if (storedDraftKinds.has(live.record) && provisional.has(live.record.conversationId)) await live.started;
      else await result.prepared;
      guardLaunch(live);
      return projectResult(live.record);
    } catch (error) {
      safeLog('runtime.start_failed', { phase: 'factory', code: error?.code || 'runtime_start_failed' });
      await retire(live).catch(() => {});
      if (fresh) await serialize(() => {
        const id = live.record.conversationId;
        if (records.get(id) === live.record && !lives.has(id)) {
          records.delete(id);
          provisional.delete(id);
          try { save(); } catch { /* Later operations surface storage failure. */ }
        }
      });
      throw fail(error?.code || 'runtime_start_failed');
    }
  }
  // Backend-only input: HTTP callers cannot provide workspace paths or native
  // locators. The ordinary-session resolver must prove them before this method.
  function openProjectSession({ workspace, sessionId = null, sessionLocator = null, sessionIdentity = null, sessionName = '', createdAt, requestId, readOnly = false, unflushedBranch = false, reuseDraft = false, freshDraft = false }) {
    const reserve = () => serialize(async () => {
      guardStore();
      if (!projectWorkspace(workspace) || isSubagentRequestId(requestId) || readOnly && !sessionId && !requestId
        || freshDraft && (typeof requestId !== 'string' || !/^[\da-f-]{36}$/.test(requestId))
        || reuseDraft && freshDraft || (reuseDraft || freshDraft) && (!readOnly || sessionId || sessionLocator || unflushedBranch)) throw fail('invalid_request');
      await validateWorkspace(workspace);
      guardStore();
      if (sessionId && [...records.values()].some(record => record.sessionId === sessionId && isSubagentRequestId(record.requestId))) {
        throw fail('session_unavailable');
      }
      if (sessionId && [...lives.values()].some(live => live.branchSessionId === sessionId)) throw fail('session_in_use');
      const peers = [...records.values()].filter(r => r.workspace.workspaceId === workspace.workspaceId
        && r.workspace.workspaceEpoch === workspace.workspaceEpoch);
      const reusable = () => peers.find(r => reusableDrafts.has(r) && !primaryDrafts.has(r) && provisional.has(r.conversationId));
      let record = peers.find(r => sessionId ? r.sessionId === sessionId : requestId && r.requestId === requestId);
      if (!record && reuseDraft) record = reusable();
      const existing = record && lives.get(record.conversationId);
      if (existing && !existing.retired) guardLaunch(existing);
      if (freshDraft || reuseDraft) guardDraftIndex();
      if (record && !sessionId) {
        guardDraft(record);
        if (freshDraft && storedDraftKinds.get(record) !== 'independent'
          || reuseDraft && !reusableDrafts.has(record)) throw fail('draft_unavailable');
      }
      if (record && sessionLocator && record.sessionLocator && rootKey(sessionLocator) !== rootKey(record.sessionLocator)) {
        throw fail('session_unavailable');
      }
      const fresh = !record;
      if (fresh) {
        record = { conversationId: randomUUID(), workspace, sessionId, sessionLocator, sessionIdentity,
          sessionName: String(sessionName).slice(0, 200), nameSource: 'seed', createdAt: createdAt || new Date().toISOString(),
          ...(requestId ? { requestId } : {}), ...(unflushedBranch ? { unflushedBranch: true } : {}) };
        records.set(record.conversationId, record);
        if (!sessionId && !sessionLocator && !unflushedBranch) provisional.add(record.conversationId);
        if (reuseDraft) reusableDrafts.add(record);
        if (reuseDraft || freshDraft) storedDraftKinds.set(record, freshDraft ? 'independent' : 'reusable');
        try { save({ writeDraftIndex: Boolean(reuseDraft || freshDraft) }); } catch (error) {
          records.delete(record.conversationId);
          provisional.delete(record.conversationId);
          throw error;
        }
      }
      if (readOnly) return { ...projectResult(record), backendInstance };
      const live = lives.get(record.conversationId);
      if (live?.retired) throw fail('cleanup_pending');
      if (live) return projectResult(record);
      try { return await reserveProjectLaunch(record, { fresh }); }
      catch (error) {
        if (fresh && !lives.has(record.conversationId)) { records.delete(record.conversationId); provisional.delete(record.conversationId); save(); }
        throw error;
      }
    });
    return readOnly ? reserve() : withNativeAdmission(sessionId, () => reserve().then(completeProjectLaunch));
  }
  function preservePrimaryDraft(id) {
    guardStore();
    const record = records.get(id);
    if (!record || !storedDraftKinds.has(record) || !provisional.has(id) || lives.has(id) ||
        pendingResumes.has(id)) throw fail('draft_unavailable');
    guardDraft(record);
    if (primaryDrafts.has(record)) {
      primaryReservations.delete(record);
      return;
    }
    const reservation = randomUUID();
    replaceMetadata(primaryMarker(id), { version: 1, reservation });
    primaryDrafts.add(record);
    primaryReservations.set(record, reservation);
    // Only the creator of an unused reservation may release it. A second
    // admission, a replacement record or a Pi launch revokes that authority.
    return () => {
      guardStore();
      if (records.get(id) !== record || primaryReservations.get(record) !== reservation ||
          !provisional.has(id) || lives.has(id) || pendingResumes.has(id)) return false;
      guardDraft(record);
      const file = primaryMarker(id);
      if (!fs.lstatSync(file).isFile() || readJson(file)?.reservation !== reservation) return false;
      fs.unlinkSync(file);
      primaryReservations.delete(record);
      primaryDrafts.delete(record);
      return true;
    };
  }
  function discardDraft(id, requestConnected = () => true) {
    return serialize(async () => {
      const record = records.get(id);
      const available = () => record && !primaryDrafts.has(record) && records.get(id) === record && storedDraftKinds.get(record) === 'independent'
        && provisional.has(id) && !lives.has(id) && !pendingResumes.has(id);
      guardStore();
      if (!available()) throw fail('draft_unavailable');
      await validateWorkspace(record.workspace);
      if (!available()) throw fail('draft_unavailable');
      if (!requestConnected()) throw fail('cancelled');
      guardDraft(record);
      records.delete(id);
      provisional.delete(id);
      try { save(); }
      catch (error) { records.set(id, record); provisional.add(id); throw error; }
      discardedDrafts.add(id);
      const event = { type: 'runtime_draft_discarded', backendInstance, conversationId: id };
      try { publish(event); } catch { /* The HTTP receipt can still confirm the durable discard. */ }
      return { ok: true, event };
    });
  }
  function resume(id) {
    try { guardStore(); } catch (error) { return Promise.reject(error); }
    // Keep close → resume ordered for this conversation without holding the
    // registry queue while a parent waits for its children to close.
    const closing = lives.get(id)?.closing;
    if (closing) return closing.then(() => resume(id));
    const existingRecord = records.get(id);
    const canCoalesce = Boolean(existingRecord && projectWorkspace(existingRecord.workspace)
      && !isSubagentRequestId(existingRecord.requestId) && !lives.get(id)?.retired);
    if (canCoalesce && pendingResumes.has(id)) return pendingResumes.get(id);
    const promise = withNativeAdmission(existingRecord?.sessionId, () => serialize(async () => {
      guardStore();
      const record = records.get(id); if (!record) throw fail('unknown_conversation');
      const project = projectWorkspace(record.workspace);
      const live = lives.get(id);
      if (live) {
        if (live.branching) throw fail('runtime_busy');
        if (!project || isSubagentRequestId(record.requestId) || live.retired || !['starting', 'ready'].includes(live.lifecycle)) throw fail('workspace_in_use');
        await validateWorkspace(record.workspace);
        guardLaunch(live);
        return projectResult(record);
      }
      return admission({ id: record.workspace.workspaceId, epoch: record.workspace.workspaceEpoch }, admitted => {
        if (admitted && ['projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'cwd', 'root', 'branch'].some(k =>
          ['cwd', 'root'].includes(k) ? rootKey(admitted[k]) !== rootKey(record.workspace[k]) : admitted[k] !== record.workspace[k])) throw fail('stale_workspace');
        const workspaceChecked = Boolean(admitted);
        return project && !isSubagentRequestId(record.requestId) ? reserveProjectLaunch(record, { workspaceChecked })
          : launchRecord(record, { workspaceChecked });
      }, { workspace: { ...record.workspace }, sessionId: record.sessionId });
    }).then(completeProjectLaunch)).catch(error => {
      safeLog('runtime.resume_failed', { phase: 'resume', code: error?.code || 'runtime_unavailable' });
      throw error;
    }).finally(() => {
      if (pendingResumes.get(id) === promise) pendingResumes.delete(id);
    });
    if (canCoalesce) pendingResumes.set(id, promise);
    return promise;
  }
  async function branch(expected, command) {
    const fork = command?.type === 'fork';
    if (!closed(command, fork ? ['type', 'entryId'] : ['type']) || !['clone', 'fork'].includes(command.type)
      || fork && (typeof command.entryId !== 'string' || !/^[\w-]{1,128}$/.test(command.entryId))) throw fail('invalid_command');
    const live = resolve(expected), source = live.record;
    if (!projectWorkspace(source.workspace) || isSubagentRequestId(source.requestId) || !live.adapter?.branchNative) throw fail('branch_unavailable');
    await validateWorkspace(source.workspace);
    resolve(expected);
    if (live.lifecycle !== 'ready' || !source.sessionIdentity || !source.sessionLocator) throw fail('session_unavailable');
    if (live.activity !== 'idle' || live.agentActive || live.pendingTurns.size || live.compactRequest || live.approvals.size
      || live.editing || live.editTurn || live.editUnresolved || live.adapter.updateBusy?.()) throw fail('runtime_busy');
    if (!readSessionText(source.sessionLocator, { maxBytes: 0, expected: historyTarget(source) }).ok) throw fail('session_unavailable');
    live.branching = true;
    let native, failure;
    try {
      const result = await live.adapter.branchNative(command, source);
      if (result?.unchanged) {
        live.branching = false;
        throw fail(result.code);
      }
      const state = result?.state;
      if (!belongs(live) || !state?.sessionId || state.sessionId === source.sessionId) throw fail('branch_unconfirmed');
      live.branchSessionId = state.sessionId;
      let verifiedIdentity;
      const sessionLocator = await live.adapter.sessionLocator(state, { onIdentity: value => { verifiedIdentity = value; } });
      if (!belongs(live) || [...records.values()].some(record => record.sessionId === state.sessionId)
        || conflictingNativeSession(state.sessionId, source.conversationId)) throw fail('branch_unconfirmed');
      let sessionIdentity = null;
      if (sessionLocator) {
        if (rootKey(sessionLocator) === rootKey(source.sessionLocator)) throw fail('branch_unconfirmed');
        if (verifiedIdentity && !currentLinuxHistory(sessionLocator, verifiedIdentity)) throw fail('branch_unconfirmed');
        const stat = verifiedIdentity || fs.statSync(sessionLocator);
        sessionIdentity = { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs };
        if (!readSessionText(sessionLocator, { maxBytes: 0, expected: {
          sessionId: state.sessionId, cwd: source.workspace.cwd, sessionIdentity,
        } }).ok) throw fail('branch_unconfirmed');
      } else if (!fork || fs.existsSync(state.sessionFile)) throw fail('branch_unconfirmed');
      native = { workspace: source.workspace, sessionId: state.sessionId, sessionLocator, sessionIdentity,
        sessionName: state.sessionName || '', readOnly: true, unflushedBranch: !sessionLocator };
    } catch (error) {
      if (!live.branching) throw error;
      failure = error;
    }
    // The RPC replaces its own native file. Retire that process before either
    // conversation can attach a writer; the original record was never rebound.
    // A failed retire must release the branch marker: the same live is still
    // the only cleanup authority, and close/restart need resolve() to pass so
    // the cleanup can be retried instead of wedging the workspace lease.
    try {
      await retire(live);
    } catch (error) {
      live.branching = false;
      if (failure) throw fail(failure.code || 'branch_unconfirmed');
      throw error;
    }
    void resume(source.conversationId).catch(() => {});
    if (failure) throw fail(failure.code || 'branch_unconfirmed');
    return openProjectSession(native);
  }
  async function command(expected, cmd, { requestConnected = () => true, steerCursor, stopTarget, queueIfBusy = false,
    confirmPrompt = false } = {}) {
    let live = resolve(expected);
    if (!cmd || !COMMANDS.has(cmd.type) || typeof cmd.id === 'number' || Object.hasOwn(cmd, 'sessionPath') || Object.hasOwn(cmd, '__owner')) throw fail('invalid_command');
    const compactEpoch = cmd.branchEpoch;
    function requireCompactBranch() {
      if (cmd.type === 'compact' && live.executionBranchEpoch !== compactEpoch) throw fail('stale_history');
    }
    if (cmd.type === 'compact') {
      cmd = compactCommand(cmd);
      if (!cmd || isSubagentRequestId(live.record.requestId)) throw fail('invalid_command');
      requireCompactBranch();
    }
    if (!live.adapter) throw fail('runtime_not_ready');
    if (cmd.type === 'abort' && Object.hasOwn(cmd, 'compactionId')) {
      if (!live.compactRequest || cmd.compactionId !== live.compactRequest.id) throw fail('stale_runtime');
      cmd = { type: 'abort' };
    } else if (cmd.type === 'abort' && stopTarget !== undefined) {
      // HTTP callers must name the observed run before revoking fallback or
      // changing any state. In-process callers already hold a registry lease.
      if (typeof stopTarget !== 'string' || stopTarget !== live.stopTarget || live.compactRequest) throw fail('stale_runtime');
      if (live.stopAttempt || live.activity === 'stopping') throw fail('stop_in_progress');
    }
    const compactionRevision = live.compactionRevision;
    const enteringTurn = TURNS.has(cmd.type) || cmd.type === 'compact';
    const confirmedSteer = (cmd.type === 'steer' || cmd.type === 'follow_up') && steerCursor !== undefined;
    // Backend-only delivery waits for Pi preflight. Keep ordinary prompt sends
    // asynchronous and never let a client-supplied request ID claim a receipt.
    const confirmedPrompt = confirmPrompt === true && cmd.type === 'prompt' && !isLocalCommand(cmd);
    // Only Registry's own admission checks can prove a rejected delivery
    // never reached the adapter. A later exception with this code is ambiguous.
    function busyBeforeSend() {
      if (confirmedPrompt) return { ok: false, notSent: true, reason: 'runtime_busy' };
      throw fail('runtime_busy');
    }
    if (enteringTurn && live.compactRequest) return busyBeforeSend();
    const awaitReceipt = confirmedSteer || confirmedPrompt;
    function requireActiveTurn() {
      if (confirmedSteer && (!Number.isSafeInteger(steerCursor) || live.steerStart === null
        || steerCursor < live.steerStart || steerCursor > live.sequence || !live.agentActive || live.activity !== 'running')) {
        throw fail('stale_history');
      }
    }
    requireActiveTurn();
    let approvalResponse = null;
    function requirePendingApproval(expected = null) {
      const approval = live.approvals.get(cmd.id);
      if (!approval || expected && approval !== expected
        || (approval.approvalDeadline ?? null) !== (cmd.approvalDeadline ?? null)) throw fail('stale_approval');
      if (Number.isSafeInteger(approval.approvalDeadline) && Date.now() >= approval.approvalDeadline) {
        emit(live, { type: 'extension_ui_expired', id: cmd.id, approvalDeadline: approval.approvalDeadline,
          bridgeRun: live.bridgeRun });
        throw fail('stale_approval');
      }
      return approval;
    }
    if (cmd.type === 'extension_ui_response') approvalResponse = requirePendingApproval();
    // An abandoned turn or automatic switch must not become a delayed native
    // write. Stop is still honored when its caller loses the HTTP connection.
    const admittedConnection = TURNS.has(cmd.type) || cmd.__fallbackOwner ? requestConnected : () => true;
    if (!admittedConnection()) throw fail('cancelled');
    // An override can finish while an old request is awaiting workspace or
    // tool admission. Revoke its replay proof before the first await.
    if (!cmd.__fallbackOwner && ['prompt', 'steer', 'follow_up', 'abort', 'set_model', 'cycle_model'].includes(cmd.type)) {
      live.adapter.revokeFallback?.();
    }
    const admissionBranch = live.executionBranchEpoch;
    const admissionGuard = live.adapter.captureCommandGuard?.(cmd);
    function stopRefusal(error) {
      const stopOnly = admissionGuard.isStopRefusal?.(error) ?? (error?.code === 'stop_in_progress');
      return stopOnly === true && live.lifecycle === 'ready' && !live.sessionRefreshBlocked &&
        live.executionBranchEpoch === admissionBranch && admittedConnection();
    }
    if (cmd.type !== 'abort') { await validateWorkspace(live.record.workspace); live = resolve(expected); }
    try { admissionGuard?.(); }
    catch (error) {
      // Only this pre-send guard can prove a Stop-only refusal. The parent
      // branch and its delivery authorization must still be current.
      if (!confirmedPrompt) throw error;
      if (stopRefusal(error)) {
        return { ok: false, notSent: true, reason: 'stop_in_progress' };
      }
      throw error;
    }
    requireCompactBranch();
    if (cmd.type === 'extension_ui_response') requirePendingApproval(approvalResponse);
    if (!admittedConnection()) throw fail('cancelled');
    const blocked = beforeCommand(cmd, live); if (blocked && cmd.type !== 'abort') {
      safeLog('runtime.owner_rejected', { operation: 'command', reason: 'before_command' });
      if (confirmedPrompt && ['runtime_busy', 'stop_in_progress'].includes(blocked)) {
        return { ok: false, notSent: true, reason: blocked };
      }
      throw fail(blocked);
    }
    const unconfirmedStop = cmd.type === 'abort' && live.sessionRefreshBlocked
      && live.lifecycle === 'error' && live.adapter.getState()?.state === 'ready';
    if (live.lifecycle !== 'ready' && !unconfirmedStop) {
      safeLog('runtime.owner_rejected', { operation: 'command', reason: 'runtime_not_ready' });
      throw fail('runtime_not_ready');
    }
    if (cmd.type === 'abort') {
      const request = live.compactRequest;
      const attempt = live.stopAttempt = {};
      const runActive = live.agentActive || live.pendingTurns.size > 0;
      const seenOutcome = live.outcome, priorOutcomeRevision = live.outcomeRevision;
      if (runActive) live.abortRequested = true;
      live.activity = 'stopping'; changed(live);
      let result;
      try { result = await live.adapter.abortAndWait(cmd); }
      catch (error) {
        /* adapter 自身异常同样表示 Stop 未被确认，不能留下取消证据。 */
        if (belongs(live) && live.stopAttempt === attempt) {
          live.stopAttempt = null;
          live.abortRequested = false;
          recoverFailedStop(live, request);
          changed(live);
        }
        throw error;
      }
      live = resolve(expected);
      if (live.stopAttempt !== attempt) return result;
      live.stopAttempt = null;
      if (result.ok) {
        live.stopTarget = null;
        if (request && live.compactRequest === request) clearCompaction(live);
        live.activity = 'idle'; live.agentActive = false; live.pendingTurns.clear(); live.approvals.clear();
        /* 有些 adapter 的 abort 不保证补发 agent_settled；成功停下且此前确有
         * 运行，就由命令结果收口。若期间已收到真实终态，不覆盖它。 */
        const noTerminal = live.outcomeRevision === priorOutcomeRevision && !live.outcomeClaimed;
        if (runActive && live.outcome === seenOutcome) recordOutcome(live, 'interrupted', 'user_cancelled');
        // Focused conversations have no persisted sidebar outcome. Publish
        // confirmed Stop evidence for the shadow reducer, not another state change.
        if (runActive && noTerminal) {
          emit(live, { type: 'execution_stop', bridgeRun: live.bridgeRun });
        }
      } else recoverFailedStop(live, request);
      /* Stop 无论是否确认成功，都不再把这次请求留成后续终态的取消证据：
       * 失败时运行可能仍在继续，成功时终态已由上面的命令结果收口。
       * 后续正常完成不能被误报成「已中断」。 */
      live.abortRequested = false;
      changed(live); return result;
    }
    if ((live.editing || live.editTurn || live.editUnresolved) && !EDIT_READ_ONLY.has(cmd.type) && !EDIT_ALLOWED.has(cmd.type)) throw fail('edit_in_progress');
    if (TURNS.has(cmd.type) && live.activity === 'stopping') {
      if (confirmedPrompt) return busyBeforeSend();
      throw fail('stop_in_progress');
    }
    if (enteringTurn && (live.compactRequest || compactionRevision !== live.compactionRevision)) return busyBeforeSend();
    // Pi's manual compact aborts the active turn before it starts. Reserve the
    // idle session through preflight and until native completion is proven.
    let compact;
    if (cmd.type === 'compact') {
      if (live.activity !== 'idle' || live.agentActive || live.pendingTurns.size || live.approvals.size) throw fail('runtime_busy');
      live.stopAttempt = null;
      compact = beginCompaction(live, 'manual', true);
      cmd = { ...cmd, id: compact.id };
      changed(live);
    }
    if (cmd.type === 'prompt' && (live.agentActive || live.pendingTurns.size) && !queueIfBusy) return busyBeforeSend();
    // Public Pi prompt streamingBehavior atomically starts when idle and uses
    // the native follow-up queue when busy, including the end-of-turn race.
    if (queueIfBusy && cmd.type === 'prompt') cmd = { ...cmd, streamingBehavior: 'followUp' };
    requireActiveTurn();
    if (TURNS.has(cmd.type) && !isLocalCommand(cmd)) {
      live.stopAttempt = null;
      cmd = { ...cmd, id: !awaitReceipt && typeof cmd.id === 'string' ? cmd.id : randomUUID() };
      if (live.pendingTurns.has(cmd.id)) throw fail('invalid_command');
      if (live.pendingTurns.size >= MAX_PENDING_TURNS) throw fail('runtime_request_limit');
      // Additional input joins the same stoppable run. An idle fallback
      // keeps its previous target until a successor is admitted.
      if (!live.stopTarget || live.activity === 'idle') live.stopTarget = randomUUID();
      live.pendingTurns.set(cmd.id, cmd.type);
      live.turnRevision++;
      /* 新的一轮提交意味着上一轮结果已被用户处理；清掉旧终态与属于上一轮的
       * 停止证据，agent_start 还会再清一次以覆盖自动续跑/重试。 */
      if (!confirmedSteer) {
        live.outcome = null; live.outcomeClaimed = false; live.runObserved = false;
        live.lastAssistantStop = null; live.abortRequested = false;
      }
      live.error = null; live.activity = 'running'; changed(live);
    }
    let receipt, receiptTimer, disposition, enteredWrite = false;
    const beforeSend = () => {
      enteredWrite = true;
      live = resolve(expected);
      requireCompactBranch();
      requireActiveTurn();
      if (compact && (live.compactRequest !== compact || live.activity !== 'idle' || live.agentActive)) throw fail('runtime_busy');
      if (TURNS.has(cmd.type) && (live.compactRequest || live.compactionRevision !== compactionRevision)) throw fail('runtime_busy');
      if (awaitReceipt) {
        if (live.pendingTurns.get(cmd.id) !== cmd.type) throw fail('stale_history');
        receipt = new Promise(finish => {
          live.steerReceipts.set(cmd.id, finish);
          receiptTimer = setTimeout(finish, 10000, 'acceptance_unknown');
        });
      }
      if (!admittedConnection()) throw fail('cancelled');
      if (cmd.type === 'extension_ui_response') requirePendingApproval(approvalResponse);
      // Adapter admission awaits tool/config proofs. A session refresh may
      // fail during that wait; recheck immediately before the actual send.
      if (live.lifecycle !== 'ready' || live.sessionRefreshBlocked) throw fail('runtime_not_ready');
      if (!provisional.has(live.record.conversationId) || !TURNS.has(cmd.type) || isLocalCommand(cmd)) return;
      if (!(typeof cmd.message === 'string' && cmd.message.trim()) && !(Array.isArray(cmd.images) && cmd.images.length)) throw fail('empty_message');
      guardDraft(live.record);
      provisional.delete(live.record.conversationId);
      try { save(); }
      catch (error) { provisional.add(live.record.conversationId); throw error; }
      changed(live);
    };
    try {
      await live.adapter.send(cmd, { requestConnected: admittedConnection, beforeSend });
      if (awaitReceipt) {
        disposition = receipt ? await receipt : 'acceptance_unknown';
        if (disposition !== 'queued' && disposition !== 'handled' &&
          !(confirmedPrompt && disposition === 'started')) throw fail(disposition);
      }
      resolve(expected);
      if (cmd.type === 'extension_ui_response' && live.approvals.get(cmd.id) === approvalResponse) live.approvals.delete(cmd.id);
    }
    catch (error) {
      if (belongs(live) && compact && live.compactRequest === compact) {
        clearCompaction(live);
        changed(live);
      }
      // A lost preflight after writing a prompt must not unlock another send.
      if (belongs(live) && TURNS.has(cmd.type) && !isLocalCommand(cmd) &&
          !(confirmedPrompt && disposition === 'acceptance_unknown')) {
        live.pendingTurns.delete(cmd.id);
        if (!live.agentActive && !live.pendingTurns.size && live.activity !== 'stopping') live.activity = 'idle';
        changed(live);
      }
      // SessionRuntime checks asynchronous tool proofs before beforeSend,
      // which is mandatory and synchronous at the RPC write boundary.
      // A Stop may invalidate a proof first. Ask the original guard again,
      // never infer a zero-write receipt from an adapter error code alone.
      if (confirmedPrompt && !enteredWrite && admissionGuard?.isStopRefusal &&
          ['stale_runtime', 'stop_in_progress'].includes(error?.code) && resolve(expected) === live) {
        try { admissionGuard(); }
        catch (refusal) {
          if (stopRefusal(refusal)) return { ok: false, notSent: true, reason: 'stop_in_progress' };
        }
      }
      throw error;
    } finally {
      if (receipt) {
        clearTimeout(receiptTimer);
        live.steerReceipts.delete(cmd.id);
      }
    }
    changed(live); return disposition ? { ok: true, disposition } : { ok: true };
  }
  async function read(expected, cmd) {
    if (!['get_state', 'get_messages', 'get_entries', 'get_tree', 'get_session_stats', 'get_available_models', 'get_available_thinking_levels', 'get_commands'].includes(cmd?.type)) throw fail('invalid_command');
    const live = resolve(expected); await validateWorkspace(live.record.workspace); resolve(expected);
    if (!live.adapter) throw fail('runtime_not_ready');
    if (cmd.type === 'get_messages' && !live.sessionId) throw fail('history_unavailable');
    if (cmd.type === 'get_messages' && live.adapter.readBranchState) {
      // Legacy messages have no entry IDs or session ID. Check the native
      // binding on both sides of the RPC before releasing the projected body.
      const target = historyTarget(live.record, true), epoch = live.executionBranchEpoch;
      const verify = async (file = target.sessionLocator) => {
        const state = await live.adapter.readBranchState();
        if (!state || Object.hasOwn(state, '__error') || state.sessionId !== target.sessionId
          || typeof state.sessionFile !== 'string' || !path.isAbsolute(state.sessionFile)
          || file && rootKey(state.sessionFile) !== rootKey(file)) throw fail('history_unavailable');
        // Pi allocates a path before flushing the first turn. This exception
        // proves only an empty draft, never authority to expose message data.
        if (!target.sessionLocator && (target.sessionIdentity
          || state.messageCount !== 0 || state.pendingMessageCount !== 0
          || state.isStreaming !== false || state.isCompacting !== false
          || await live.adapter.sessionLocator?.(state) !== null)) throw fail('history_unavailable');
        if (resolve(expected) !== live || live.executionBranchEpoch !== epoch
          || live.sessionId !== target.sessionId || live.record.sessionId !== target.sessionId
          || live.record.sessionLocator !== target.sessionLocator || live.record.sessionIdentity !== target.sessionIdentity
          || target.sessionIdentity && !readSessionText(target.sessionLocator, { expected: target, maxBytes: 0, stable: true }).ok) {
          throw fail('history_unavailable');
        }
        return state.sessionFile;
      };
      const file = await verify();
      const result = await live.adapter.request(cmd);
      await validateWorkspace(live.record.workspace);
      await verify(file);
      if (!target.sessionLocator) {
        if (!Array.isArray(result?.messages) || result.messages.length || Object.hasOwn(result, '__error')) throw fail('history_unavailable');
        return { messages: [] };
      }
      return result;
    }
    const result = await live.adapter.request(cmd); resolve(expected);
    if (cmd.type === 'get_state' && result?.sessionId === live.sessionId && typeof result.sessionName === 'string' && (result.sessionName.trim() || !projectWorkspace(live.record.workspace))) {
      const name = result.sessionName.trim().replace(/\s+/g, ' ').slice(0, 200);
      if (live.record.sessionName !== name) { live.record.sessionName = name; save(); changed(live); }
      /* 即便名字与显示种子相同，这条也是 get_state 读到的原生名。 */
      if (live.record.nameSource !== 'native') { live.record.nameSource = 'native'; save(); changed(live); }
    }
    return result;
  }
  /** Backend-owned verification call. No Runtime action exposes this witness
   * or the validation-only detail reader. Never use the public get_entries. */
  async function executionBranch(expected, detailTarget = null, onVerifiedPath = null, options) {
    try {
      const live = resolve(expected), branchEpoch = live.executionBranchEpoch;
      if (!live.sessionId || live.lifecycle !== 'ready' || typeof live.adapter.executionBranch !== 'function') return null;
      await validateWorkspace(live.record.workspace);
      resolve(expected);
      const branch = await live.adapter.executionBranch({ kind: 'runtime', owner: owner(live) }, branchEpoch,
        detailTarget, onVerifiedPath, options);
      if (options?.settleChild && live.childHistoryRefresh) await live.childHistoryRefresh;
      await validateWorkspace(live.record.workspace);
      return resolve(expected) === live && live.executionBranchEpoch === branchEpoch ? branch : null;
    } catch { return null; }
  }
  /** Lightweight live branch witness for read-only media checks.
   * Uses cursor-gated incremental reads (get_entries since) for normal/large
   * histories and response-byte-bounded initial sync only for fresh/small sessions. */
  function liveBranchWitness(expected, branchEpoch) {
    try {
      const live = resolve(expected);
      if (!live.sessionId || live.lifecycle !== 'ready' || !Number.isSafeInteger(branchEpoch)
        || live.executionBranchEpoch !== branchEpoch
        || typeof live.adapter?.readBranchState !== 'function'
        || typeof live.adapter?.readEntriesSince !== 'function') return null;
      const current = () => {
        try {
          const now = resolve(expected);
          return now === live && now.lifecycle === 'ready' && now.sessionId === live.sessionId
            && now.executionBranchEpoch === branchEpoch;
        } catch { return false; }
      };
      return {
        isCurrent: current,
        async readState() {
          if (!current()) return null;
          const state = await live.adapter.readBranchState();
          return current() && state && !state.__error ? state : null;
        },
        async probeEntriesSince() {
          if (!current() || typeof live.adapter?.probeEntriesSince !== 'function') return false;
          const supported = await live.adapter.probeEntriesSince();
          return current() && supported === true;
        },
        getBranchBaseline() {
          if (!current() || typeof live.adapter?.getBranchBaseline !== 'function') return null;
          return live.adapter.getBranchBaseline();
        },
        async readInitialEntries(options) {
          if (!current() || typeof live.adapter?.readInitialEntries !== 'function') return null;
          const result = await live.adapter.readInitialEntries(options);
          return current() && result && !result.__error ? result : null;
        },
        async readEntriesSince(since, options) {
          if (!current() || typeof since !== 'string' || !since) return null;
          const result = await live.adapter.readEntriesSince(since, options);
          return current() && result && !result.__error ? result : null;
        },
        async resolveLocator(state) {
          if (!current() || typeof live.adapter?.sessionLocator !== 'function') return null;
          const locator = await live.adapter.sessionLocator(state);
          return current() ? locator : null;
        },
      };
    } catch { return null; }
  }
  async function executionHistory(expected) {
    // Preserve owner errors and avoid a full branch read when there is no P5 record.
    const live = resolve(expected);
    const idle = () => live.lifecycle === 'ready' && live.activity === 'idle' && !live.agentActive
      && !live.pendingTurns.size && !live.compactRequest && !live.approvals.size && !live.editing && !live.editTurn && !live.editUnresolved;
    if (!executionStore || !idle() || !live.sessionId
      || !executionStore.list(runtimeExecutionIdentity(expected)).length) {
      return { ok: false, code: 'history_unavailable' };
    }
    const result = await branchHistory(expected);
    // Automatic recovery requires an execution record on the proven active path.
    return result?.ok === true && result.execution?.p5 ? result : { ok: false, code: 'history_unavailable' };
  }
  /** 自动恢复与显式核对共用。文件证明身份和读取预算，活动末节点只认当前 Pi 的两次读取。 */
  async function branchHistory(expected) {
    const unavailable = { ok: false, code: 'history_unavailable' };
    try {
      guardStore();
      const live = resolve(expected), { record, sessionId, sequence: cursor, executionBranchEpoch: branchEpoch } = live;
      const target = historyTarget(record, true);
      if (!sessionId || target.restricted || target.sessionId !== sessionId || !target.sessionLocator || !target.sessionIdentity) return unavailable;
      const version = revisions.get(record.conversationId);
      const current = () => {
        if (draining || resolve(expected) !== live || records.get(record.conversationId) !== record) return false;
        const state = live.adapter?.getState();
        return live.sequence === cursor && live.executionBranchEpoch === branchEpoch && revisions.get(record.conversationId) === version
          && live.lifecycle === 'ready' && live.activity === 'idle' && !live.agentActive && !live.pendingTurns.size && live.queuedInputs === 0
          && !live.compactRequest && !live.approvals.size && !live.editing && !live.editTurn && !live.editUnresolved
          && !live.stopAttempt && state?.state === 'ready' && !state.stop?.pending
          && record.sessionId === sessionId && record.sessionLocator === target.sessionLocator
          && record.sessionIdentity === target.sessionIdentity;
      };
      const fileReady = () => {
        const proof = readSessionText(target.sessionLocator, { expected: target, maxBytes: 0, stable: true });
        return proof.ok && proof.size <= RUNTIME_HISTORY_LIMITS.bytes;
      };
      if (!current()) return unavailable;
      let pathEntries, witness, verifiedStates = 0;
      const branch = await executionBranch(expected, null, (entries, cut) => { pathEntries = entries; witness = cut; }, {
        maxResponseBytes: RUNTIME_HISTORY_LIMITS.bytes,
        verifyHistoryState(state) {
          if (!current() || state.isStreaming !== false || state.isCompacting !== false || state.pendingMessageCount !== 0
            || typeof state.sessionFile !== 'string' || !path.isAbsolute(state.sessionFile)
            || rootKey(state.sessionFile) !== rootKey(target.sessionLocator)) return false;
          // Check the file budget immediately before the full-tree RPC, after
          // awaiting both workspace validation and the first native state.
          if (!verifiedStates && !fileReady()) return false;
          verifiedStates++;
          return true;
        },
      });
      guardStore();
      if (!branch || branch !== witness || verifiedStates !== 2 || branch.branchEpoch !== branchEpoch
        || !pathEntries?.length || pathEntries.at(-1).id !== branch.leafId
        || !current() || !fileReady()) return unavailable;
      // Both projections copy this field. Date.parse alone also accepts
      // free-form prefixes and parenthesized text around a valid date.
      if (pathEntries.some(({ type, timestamp }) => type === 'message' && timestamp != null && !Number.isFinite(timestamp)
        && (typeof timestamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)
          || !Number.isFinite(Date.parse(timestamp))))) return unavailable;
      const turns = executionStore?.list(runtimeExecutionIdentity(expected));
      const history = projectExecutionHistory(pathEntries, turns, { sessionId, leafId: branch.leafId, editable: true })
        || projectBranchMessages(pathEntries, RUNTIME_HISTORY_LIMITS.messages);
      return { ok: true, sessionId, locator: target.locator, owner: owner(live), cursor, branchEpoch,
        messages: history.messages, truncated: history.truncated, execution: history.execution,
        ...(history.execution.p5 && { messagesTruncated: history.messagesTruncated, messagesComplete: history.messagesComplete }),
        ...(history.toolSummary ? { toolSummary: history.toolSummary } : {}) };
    } catch { return unavailable; }
  }
  async function captureExecutionDetail(expected, evidence) {
    if (!details) return null;
    const { responseEntryId, resultEntryId, callId } = evidence || {};
    const target = { responseEntryId, resultEntryId, callId };
    const branch = await executionBranch(expected, target);
    if (!branch) return null;
    try {
      if (resolve(expected).executionBranchEpoch !== branch.branchEpoch) return null;
      return details.capture({ ...target, branch, scope: { kind: 'runtime', owner: expected } });
    } catch { return null; }
  }
  function readExecutionDetail(expected, ref, callId) {
    return details?.read({ scope: { kind: 'runtime', owner: expected }, ref, callId })
      || Promise.resolve({ ok: false, code: 'execution_detail_unavailable' });
  }
  function events(expected, cursor = 0) {
    const live = resolve(expected);
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      safeLog('runtime.owner_rejected', { operation: 'events', reason: 'invalid_cursor' });
      throw fail('invalid_cursor');
    }
    return { ok: true, owner: owner(live), cursor: live.sequence, bytes: live.bytes,
      historyRequired: live.historyRequired || (live.events.length > 0 && cursor < live.events[0].frame.eventSequence - 1),
      events: live.events.filter(e => e.frame.eventSequence > cursor).map(e => e.frame),
      approvals: [...live.approvals.values()].filter(approval => !Number.isSafeInteger(approval.approvalDeadline)
        || approval.approvalDeadline > Date.now()), item: summary(live.record) };
  }
  /* ---------- 历史用户消息编辑 ----------
   *
   * 事务本体在 adapter 自己的 `messageEdit` 服务里（同一个 Pi、同一个 session）。
   * registry 只负责三件事：owner 逐字段核验、workspace 校验、以及一把按 live
   * 实例的锁 —— 事务期间普通 prompt / steer / follow_up 一律 `edit_in_progress`。
   *
   * `editTurn` 在**发 prompt 之前**置位，由 agent_start / agent_settled /
   * bridge 非 ready 清除。不能等 response 回来再置位：极快的失败 run 可能在
   * 异步回调之前就 settled，迟到的置位会留下永久的忙锁。
   */
  function editIo(live, expected, requestId, targetEntryId = null) {
    return {
      scope: 'runtime',
      sessionId: live.sessionId,
      conversationId: live.record.conversationId,
      recoveryKey: JSON.stringify(RECOVERY_OWNER_KEYS.map(key => expected[key])),
      commandName: () => live.adapter?.messageEditCommand?.() || null,
      editToken: () => live.adapter?.messageEditToken?.() || null,
      getBridgeRun: () => live.bridgeRun,
      captureCommandGuard: cmd => live.adapter?.captureCommandGuard?.(cmd),
      prepareSend: () => live.adapter?.messageEditPrepareSend?.() || null,
      onLateAccepted: (reqId, opts) => live.adapter?.messageEditNoteAccepted?.(reqId, opts),
      request: cmd => live.adapter.messageEditRequest(cmd, { requestId, targetEntryId }),
      validate: () => {
        const current = resolve(expected);
        if (current !== live || live.lifecycle !== 'ready' || live.sessionId !== expected.sessionId) throw fail('stale_runtime');
      },
      busyReason: () => {
        if (live.editTurn && live.editing !== requestId) return 'edit_in_progress';
        if (live.editing && live.editing !== requestId) return 'edit_in_progress';
        if (live.activity !== 'idle' || live.agentActive || live.pendingTurns.size || live.compactRequest || live.approvals.size
          || live.adapter?.getState?.().stop?.pending) return 'runtime_busy';
        return null;
      },
    };
  }

  /* status / recover 不要求当前生命周期为 ready，也不要求 sessionId 与请求头
   * 完全一致：bridge 异常重启后仍要用原 requestId 查询；是否 stale 由服务回读
   * 到的 native sessionId 判断。 */
  function recoveryEditIo(live, expected, requestId) {
    return {
      ...editIo(live, expected, requestId),
      validate: () => {
        const current = resolveRecovery(expected, requestId);
        if (current !== live || live.retired || ['error', 'exited', 'disposing'].includes(live.lifecycle)) throw fail('stale_runtime');
      },
      async isolateForRecovery(transaction) {
        if (transaction.requestId !== requestId || live.editing !== requestId || resolveRecovery(expected, requestId) !== live) return false;
        await validateWorkspace(live.record.workspace);
        if (live.editing !== requestId || resolveRecovery(expected, requestId) !== live) return false;
        // Revoke once; only this request may subsequently retry cleanup of this live.
        live.editCleanupRequest = requestId;
        await retire(live);
        const confirmed = !lives.has(live.record.conversationId) && !leases.get(live.key)?.has(live)
          && live.adapter?.cleanupConfirmed?.() === true;
        if (confirmed) {
          editRecoveryResults.set(recoveryKey(live.closedOwner, requestId), { owner: live.closedOwner, result: { ok: true, state: 'recovery_required', cleanupState: 'completed',
            result: { ok: false, code: 'recovery_required', isolated: true, recoveryRequired: true } } });
          if (editRecoveryResults.size > 32) editRecoveryResults.delete(editRecoveryResults.keys().next().value);
        }
        return confirmed;
      },
    };
  }

  function applyEditStatus(live, requestId, status) {
    if (!belongs(live)) return;
    /* 状态查询可能来自任意旧 requestId。只有**当前事务**的结论才能释放
     * editing / editTurn / editUnresolved；否则一次迟到的旧查询会把正在进行的
     * 事务锁清掉，在 prompt 应答与 agent_start 之间重新打开窗口。 */
    const current = live.editing === requestId;
    if (status?.state === 'accepted') {
      /* prompt 已被接受：释放 requestId 锁，但保留 editTurn 直到 agent_start /
       * settled，堵住「应答已到、run 还没开始」的窗口。 */
      if (current) {
        live.editing = null;
        live.editUnresolved = false;
      }
      return;
    }
    if (status?.state === 'failed' || status?.state === 'recovery_required') {
      if (current) {
        live.editing = null;
        live.editUnresolved = false;
        live.editTurn = false;
      }
      return;
    }
    if (status?.state === 'unknown') {
      /* 后端事务服务已无该 requestId 且无会话锁：同步释放残留的 Registry 标志，
       * 防止出现「服务端已无锁但 live.editing 永不释放」的分裂死锁。 */
      if (current && live.adapter?.messageEdit?.busyForSession?.(live.sessionId) === false) {
        live.editing = null;
        live.editUnresolved = false;
        if (!live.agentActive) live.editTurn = false;
      }
      return;
    }
    if (status?.state === 'acceptance_unknown' || status?.state === 'recovery_pending') {
      if (!live.editing || current) {
        live.editing = requestId;
        live.editUnresolved = true;
      }
    }
  }

  async function editPreflight(expected, input) {
    let live = resolve(expected);
    await validateWorkspace(live.record.workspace);
    live = resolve(expected);
    if (live.lifecycle !== 'ready') throw fail('runtime_not_ready');
    if (!live.sessionId) throw fail('stale_runtime');
    if (typeof live.adapter?.messageEdit?.preflight !== 'function') throw fail('edit_unavailable');
    return live.adapter.messageEdit.preflight(editIo(live, expected, null), input);
  }

  async function editResend(expected, input) {
    let live = resolve(expected);
    await validateWorkspace(live.record.workspace);
    live = resolve(expected);
    if (live.lifecycle !== 'ready') throw fail('runtime_not_ready');
    if (!live.sessionId) throw fail('stale_runtime');
    if (live.editing || live.editUnresolved) throw fail('edit_in_progress');
    if (live.editTurn || live.activity !== 'idle' || live.agentActive || live.pendingTurns.size || live.compactRequest || live.approvals.size
      || live.adapter?.getState?.().stop?.pending) throw fail('runtime_busy');
    if (typeof live.adapter?.messageEdit?.resend !== 'function') throw fail('edit_unavailable');
    const requestId = typeof input?.requestId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(input.requestId)
      ? input.requestId : randomUUID();
    live.editing = requestId;
    live.editTurn = true;
    let accepted = false;
    let result = null;
    try {
      result = await live.adapter.messageEdit.resend(editIo(live, expected, requestId, input?.expectedEntryId), { ...input, requestId });
      accepted = result?.ok === true;
      return result;
    } finally {
      if (belongs(live)) {
        if (!accepted && result?.unresolved) {
          /* 结果未知：保留 requestId 锁，禁止新的 prompt / 切换 / 重启，
           * 直到状态查询或 recover 给出可核对结论。 */
          live.editing = requestId;
          live.editUnresolved = true;
        } else {
          /* 重复提交**已完成**事务时，服务端直接返回缓存的成功结果
           * （duplicate: true），不会再发 prompt，也就不会有 agent_start /
           * settled 来释放 editTurn。这里必须当场清掉，否则一次网络重试就把
           * Runtime 永久锁在 runtime_busy（prompt / close / restart 全被拒）。 */
          if ((!accepted || result?.duplicate === true) && !live.agentActive) live.editTurn = false;
          if (live.editing === requestId) live.editing = null;
        }
      }
    }
  }

  async function editStatus(expected, requestId) {
    const completed = recoveredEdit(expected, requestId);
    if (completed) return completed;
    let live = resolveRecovery(expected, requestId);
    await validateWorkspace(live.record.workspace);
    live = resolveRecovery(expected, requestId);
    if (typeof requestId !== 'string') throw fail('invalid_request');
    if (typeof live.adapter?.messageEdit?.status !== 'function') throw fail('edit_unavailable');
    const result = await live.adapter.messageEdit.status(recoveryEditIo(live, expected, requestId), requestId);
    applyEditStatus(live, requestId, result);
    return result;
  }

  async function editRecover(expected, requestId) {
    const completed = recoveredEdit(expected, requestId);
    if (completed) return completed;
    let live = resolveRecovery(expected, requestId);
    await validateWorkspace(live.record.workspace);
    live = resolveRecovery(expected, requestId);
    if (live.lifecycle === 'starting') throw fail('runtime_not_ready');
    if (typeof requestId !== 'string') throw fail('invalid_request');
    if (typeof live.adapter?.messageEdit?.recover !== 'function') throw fail('edit_unavailable');
    const result = await live.adapter.messageEdit.recover(recoveryEditIo(live, expected, requestId), requestId);
    const receipt = editRecoveryResults.get(recoveryKey(expected, requestId));
    if (receipt && sameClosedOwner(receipt.owner, expected)) receipt.result = result;
    applyEditStatus(live, requestId, result);
    return result;
  }
  function focus(expected) { return serialize(async () => { const live = resolve(expected), previous = focused;
    const prior = previous && previous !== live.record.conversationId ? lives.get(previous) : null;
    if (previous !== live.record.conversationId) contextRevision++;
    if (prior) for (const resource of prior.resources) resource.invalid = true;
    /* 只清除用户在进入会话前已经看得到的那条终态。onFocus 期间新到的一条
     * 不能被这次聚焦顺手吞掉（它尚未被呈现过）。 */
    const seenOutcome = live.outcome;
    try { await onFocus(owner(live)); resolve(expected); }
    catch (error) { if (prior) settleResources(prior); throw error; }
    focused = live.record.conversationId; live.attention = false;
    if (live.outcome === seenOutcome) live.outcome = null;
    if (prior) settleResources(prior);
    /* 焦点是**单值**：换了焦点必须把旧的那条也广播出去。只广播新的，旧会话的
     * item.focused 会一直留在前端 —— P32.4 的侧栏正是按这个字段画高亮的，
     * 于是会同时出现两行「当前」。 */
    if (previous && previous !== focused) { const prior = lives.get(previous); if (prior) changed(prior); }
    changed(live); return { ok: true, item: summary(live.record) }; }); }
  function blur(expected) { return serialize(async () => {
    const live = resolve(expected); if (focused !== live.record.conversationId) return { ok: true };
    contextRevision++; for (const resource of live.resources) resource.invalid = true;
    try { await onFocus(null); resolve(expected); }
    catch (error) { settleResources(live); throw error; }
    focused = null;
    settleResources(live); changed(live); return { ok: true };
  }); }
  function retire(live) {
    clearCompaction(live);
    endSteering(live);
    pendingResumes.delete(live.record.conversationId);
    if (live.retirePromise) return live.retirePromise;
    live.executionCapture?.reset();
    live.closedOwner ||= owner(live);
    if (!live.retired) {
      details?.invalidate({ kind: 'runtime', owner: owner(live) });
      live.retired = true; live.generation = randomUUID();
    }
    live.cancelSharedProof?.();
    live.retirementRevision++;
    live.lifecycle = 'disposing'; live.cleanupState = 'cleaning'; live.error = null;
    live.retirePromise = (async () => {
      // Invalidation can arrive while the factory is still acquiring resources.
      const disposeAdapter = async () => {
        await live.adapterReady.catch(() => {});
        if (!live.adapterDisposed) {
          await live.adapter?.dispose();
          if (live.adapter?.cleanupConfirmed && !live.adapter.cleanupConfirmed()) throw fail('cleanup_pending');
          live.adapterDisposed = true;
        }
      };
      const cleanup = await Promise.allSettled([invalidateResources(live), disposeAdapter()]);
      if (cleanup.some(result => result.status === 'rejected')) throw fail('cleanup_pending');
      // A failed final write must not discard the only verified locator.
      // Retry after process cleanup. Further attempts reuse adapterDisposed.
      if (pendingChildBindings.has(live.record)) save();
      live.cleanupState = 'completed';
      releaseSlot(live);
      if (focused === live.record.conversationId && !lives.has(live.record.conversationId)) { focused = null; contextRevision++; }
      touch(live);
      publish({ type: 'runtime_closed', backendInstance, owner: live.closedOwner, conversationId: live.record.conversationId, item: summary(live.record) });
      providerLifecycle();
    })().catch(e => { live.retirePromise = null; live.cleanupState = 'failed';
      live.error = e?.code === 'metadata_write_failed' ? 'metadata_write_failed' : 'cleanup_pending';
      safeLog('runtime.cleanup_failed', { phase: 'retire', reason: 'cleanup_pending' });
      touch(live);
      publish({ type: 'runtime_state', owner: owner(live), item: summary(live.record) }); throw fail('cleanup_pending'); });
    return live.retirePromise;
  }
  function assertClosable(live) {
    /* 关闭/重启**仍然可用**的 Runtime 会销毁事务的 RPC 通道与恢复能力；
     * 结果未知期间必须先经 recover 收口，不能靠关闭来“释放”锁。
     * 生命周期已经不是 ready（bridge 已退出，或身份回读失败）时，通道无法
     * 继续核对事务，允许用户显式关闭/重启；事务保持未确认，不会伪造成功。 */
    if (live.lifecycle === 'ready' && (live.editing || live.editTurn || live.editUnresolved)) throw fail('edit_in_progress');
  }
  function close(expected) {
    const live = resolve(expected, true);
    assertClosable(live);
    if (live.closing) return live.closing;
    pendingResumes.delete(live.record.conversationId);
    live.retired = true;
    // A parent may await close(child) during disposal. Serialize entry only,
    // leaving leases and the per-instance retirement promise in force until
    // cleanup is confirmed. The caller still awaits the entire operation.
    live.closing = serialize(() => ({ cleanup: retire(live) })).then(({ cleanup }) => cleanup)
      .finally(() => { live.closing = null; });
    return live.closing;
  }
  function restartTarget(expected) {
    const live = resolve(expected, true);
    if (draining || disposed || live.closing || (live.retired && live.cleanupState !== 'failed')) throw fail('stale_runtime');
    assertClosable(live);
    guardStore();
    const blocked = beforeStart(live.record.workspace); if (blocked) throw fail(blocked);
    return live;
  }
  function restartImpact(expected) {
    const live = restartTarget(expected);
    return readRestartImpact(live, owner(live));
  }
  async function restart(expected, decision, connected = () => true) {
    if (decision !== undefined && (!closed(decision, ['version', 'confirmed'])
      || typeof decision.version !== 'string' || !/^[a-f0-9]{64}$/.test(decision.version)
      || typeof decision.confirmed !== 'boolean')) throw fail('invalid_request');
    const live = restartTarget(expected), record = live.record;
    const captured = { ...expected };
    const initial = readRestartImpact(live, owner(live));
    if (decision && decision.version !== initial.version) throw fail('restart_impact_changed');
    if (!decision?.confirmed && Object.values(initial.impact).some(Boolean)) throw fail('restart_confirmation_required');
    // Prove a bound session is recoverable *before* closing its only working
    // channel. Never reserve a replacement or block close while awaiting I/O.
    // A start still in flight must remain synchronously revocable.
    if (!live.retired && live.everReady && record.sessionId) {
      await validateWorkspace(record.workspace, record.sessionId);
      resolve(captured);
      let file = record.sessionLocator;
      if (live.adapter?.sessionLocator) {
        try {
          file = await live.adapter.sessionLocator({ sessionId: record.sessionId, sessionFile: record.sessionLocator },
            { requireExisting: !record.unflushedBranch });
        } catch {
          resolve(captured);
          throw fail('session_unavailable');
        }
      }
      resolve(captured);
      if (conflictingNativeSession(record.sessionId, record.conversationId)) throw fail('session_in_use');
      if (file || record.sessionLocator || record.sessionIdentity) verifyStoredSession(record, file);
    }
    // No await between the final comparison and synchronous revocation. Even
    // legacy idle requests must not interrupt work that arrived during I/O.
    if (!connected()) throw fail('cancelled');
    if (restartImpact(captured).version !== initial.version) throw fail('restart_impact_changed');
    await close(captured);
    return resume(record.conversationId);
  }
  async function invalidateWorkspace(id) {
    const targets = [...lives.values()].filter(l => l.record.workspace.workspaceId === id);
    if (targets.some(l => l.editing || l.editTurn || l.editUnresolved)) throw fail('edit_in_progress');
    for (const target of targets) pendingResumes.delete(target.record.conversationId);
    const results = await Promise.allSettled(targets.map(l => retire(l)));
    if (results.some(r => r.status === 'rejected')) throw fail('cleanup_pending');
  }
  async function healthCheck() {
    for (const live of [...lives.values()]) {
      /* 健康检查是后台路径，不能顺手退掉一个仍有编辑事务的 Runtime。 */
      if (live.editing || live.editTurn || live.editUnresolved) continue;
      try { await validateWorkspace(live.record.workspace); } catch { await retire(live).catch(() => {}); }
    }
  }
  // Backend shutdown only. Cancel all current Pi turns in parallel before
  // tearing down the transport. Normal disposal still owns cleanup and leases.
  async function prepareShutdown() {
    draining = true;
    const stops = [...lives.values()].map(async live => {
      if (!belongs(live)) return true;
      if (!live.adapter) { live.cancelSharedProof?.(); return true; }
      const active = live.activity !== 'idle' || Boolean(live.compactRequest || live.approvals.size || live.pendingTurns.size);
      return live.adapter.prepareShutdown?.(active) ?? false;
    });
    for (const slot of [...external.values(), ...probes.values()]) stops.push(slot.release().then(() => true));
    const receipts = await Promise.allSettled(stops);
    return receipts.every(result => result.status === 'fulfilled' && result.value === true);
  }
  async function dispose() {
    // Last chance before guardStore rejects writes. Never skip process cleanup
    // on a storage fault; retirement below still reports unconfirmed cleanup.
    if (pendingChildBindings.size) try { save(); } catch { /* retained for retirement */ }
    disposed = true; pendingResumes.clear(); await queue.catch(() => {});
    await closeAll();
  }
  async function closeAll() {
    const results = await Promise.allSettled([
      ...[...lives.values()].map(retire),
      ...[...external.values(), ...probes.values()].map(slot => slot.release()),
    ]);
    if (results.some(r => r.status === 'rejected')) throw fail('cleanup_pending');
  }
  function providerSyncTargets() {
    return [...lives.values()].filter(belongs).map(live => {
      const adapter = live.adapter;
      const expected = owner(live);
      const key = JSON.stringify(expected);
      const launch = adapter?.providerLaunch?.();
      const witness = state => state.sessionId === expected.sessionId && live.providerSessionIdentity
        ? adapter.providerSession(state, live.providerSessionIdentity) : null;
      return { id: expected.conversationId, kind: 'runtime', key, launch,
        ready: Boolean(expected.sessionId && live.lifecycle === 'ready' && launch),
        current: () => belongs(live) && key === JSON.stringify(owner(live)) && live.lifecycle === 'ready' &&
          adapter.providerLaunch() === launch && adapter.providerLaunchCurrent(launch),
        busy: () => live.activity !== 'idle' || Boolean(live.compactRequest) || live.approvals.size > 0 || adapter.updateBusy() || Boolean(adapter.getState().stop?.pending) ||
          Boolean(adapter.managed?.manager.snapshot().processes.some(process => !process.cleanupConfirmed)),
        request: type => adapter.providerRead(type),
        async session(state) { await validateWorkspace(live.record.workspace); return witness(state); },
        witnessCurrent: runtimeWitnessCurrent,
      };
    });
  }
  // Planner runs outside the tool scheduler. Include retired owners until
  // cleanup, all linked worktrees, and uncertain Git coordination keys.
  function* activeSlots() {
    for (const occupants of leases.values()) yield* occupants;
  }
  function visitOverlapping(root, visit, slots = activeSlots()) {
    const target = workspaceClaim(root);
    for (const live of slots) {
      let reason = conflictReason(target, live.claim);
      // A replaced directory must not make the original lease disappear.
      if (!reason && !sameClaim(live.claim, workspaceClaim(live.external ? live.claim.root : live.record.workspace.root))) reason = 'unknown';
      if (reason && visit(live, reason === 'unknown')) return true;
    }
    return false;
  }
  function overlapSummary(root) {
    // Keep cross-project labels, paths, owner tokens and conversation IDs out
    // of the Planner response. Counts are hints only, never an admission proof.
    const counts = { kind: 'sessions', ordinary: 0, isolated: 0, child: 0, cleaning: 0, unknown: 0 };
    visitOverlapping(root, (live, uncertain) => {
      if (uncertain) counts.unknown++;
      else if (live.retired) counts.cleaning++;
      else if (live.external) counts.isolated++;
      else if (isSubagentRequestId(live.record.requestId)) counts.child++;
      else if (projectWorkspace(live.record.workspace)) counts.ordinary++;
      else counts.isolated++;
    });
    return counts;
  }
  return { start, openProjectSession, reserveInternal, reserveExternal, reserveProbe, findByRequestId, launchReserved,
    resume, close, restartImpact, restart, command, read, branch, focus, blur, events, executionBranch, liveBranchWitness, executionHistory, branchHistory,
    async promptSuggestionRoute(expected) {
      const live = resolve(expected);
      if (!live.sessionId || isSubagentRequestId(live.record.requestId) || live.lifecycle !== 'ready'
        || live.activity !== 'idle' || live.approvals.size || live.editing || live.editTurn || live.editUnresolved
        || live.pendingTurns.size || !live.adapter?.promptSuggestionRoute) return null;
      const route = await live.adapter.promptSuggestionRoute(live.sessionId);
      return resolve(expected) === live && live.activity === 'idle' ? route : null;
    },
    promptSuggestionSnapshot(expected, cursor) {
      const live = resolve(expected);
      if (!live.sessionId || isSubagentRequestId(live.record.requestId) || live.approvals.size
        || live.editing || live.editTurn || live.editUnresolved || live.pendingTurns.size) return null;
      return events(expected, cursor);
    },
    isExecutionBranchCurrent(expected, branchEpoch) {
      try {
        const live = resolve(expected);
        return live.lifecycle === 'ready' && Boolean(live.sessionId) && live.executionBranchEpoch === branchEpoch;
      } catch { return false; }
    },
    ownsPrimaryDraft(expected) {
      try { return primaryDrafts.has(resolve(expected).record); }
      catch { return false; }
    },
    captureExecutionDetail, readExecutionDetail, snapshot, preservePrimaryDraft, discardDraft, prepareShutdown, dispose, healthCheck, invalidateWorkspace, bindResource,
    editPreflight, editResend, editStatus, editRecover,
    providerSyncTargets,
    ownsNativeSession: id => pendingNativeAdmissions.has(id) || conflictingNativeSession(id),
    contextRevision: () => contextRevision,
    // 注册记录可处于启动/清理中；空闲也不代表 Pi 进程停止。
    piRunning() {
      let unknown = false;
      for (const live of lives.values()) {
        let running;
        try { running = live.adapter?.getState()?.piRunning; }
        catch { unknown = true; continue; }
        if (running === true) return true;
        if (running !== false) unknown = true;
      }
      return unknown ? null : false;
    },
    inUse: root => leases.has(rootKey(root)) || (external.size > 0 && visitOverlapping(root, () => true, external.values())),
    // A reservation proves occupancy, not an active model turn.
    liveCount, runningCount: () => [...lives.values()].filter(l => l.activity !== 'idle').length,
    // Include retired owners until disposal and resource cleanup are confirmed.
    // cwd identifies the registered project; repository roots can be shared.
    usesWorkspace: owns => [...activeSlots()].some(live => owns(live.external ? live.claim.root : live.record.workspace.cwd)),
    inUseOverlapping: root => visitOverlapping(root, () => true),
    overlapSummary,
    busy: () => probes.size > 0 || external.size > 0 || [...lives.values()].some(l => l.activity !== 'idle' || l.lifecycle !== 'ready' || l.compactRequest || l.editing || l.editTurn || l.editUnresolved),
    updateBusy: () => probes.size > 0 || external.size > 0 || [...lives.values()].some(l => l.compactRequest || l.approvals.size || l.editing || l.editTurn || l.editUnresolved || l.adapter?.updateBusy?.()),
    closeAll,
    getAdapter: expected => resolve(expected).adapter, getOwner: id => lives.has(id) ? owner(lives.get(id)) : null,
    /* P32.4：只给**后端**用的历史定位 —— **不进 snapshot**，也不出现在任何 SSE 帧里。
     * locator 是绑定时已证明过的绝对路径；读历史只读它，不需要、也不接受
     * Renderer 传路径。这样 dormant 会话也能看历史而不必 spawn 一个 child。 */
    historyTarget: id => { guardStore(); const record = records.get(id); return record ? historyTarget(record) : null; },
    subagentSessionIds(cwd) {
      // Exclusions only, from in-memory reservations. A broken manifest leaves
      // records empty and cannot revoke the native scanner's own authority.
      const ids = new Set(), project = rootKey(cwd);
      for (const record of records.values()) {
        if (record.sessionId && isSubagentRequestId(record.requestId) && rootKey(record.workspace.cwd) === project) ids.add(record.sessionId);
      }
      return ids;
    },
    async projectHistoryTargets(cwd) {
      guardStore();
      const targets = [], checked = new Map();
      for (const record of [...records.values()]) {
        const w = record.workspace;
        if (!projectWorkspace(w) || w.cwd !== cwd || !record.sessionLocator || !record.sessionIdentity
          || !record.sessionId || isSubagentRequestId(record.requestId)) continue;
        const key = JSON.stringify(w);
        if (!checked.has(key)) {
          try { await validateWorkspace(w); checked.set(key, true); }
          catch { checked.set(key, false); }
        }
        if (checked.get(key) && records.get(record.conversationId) === record) targets.push({
          cwd, conversationId: record.conversationId, sessionId: record.sessionId,
          sessionLocator: record.sessionLocator, sessionIdentity: record.sessionIdentity,
        });
      }
      guardStore();
      return targets;
    },
    searchTargets: (projectId, { forAgent = false } = {}) => {
      guardStore();
      return [...records.values()].filter(r => r.workspace.projectId === projectId && r.sessionLocator && r.sessionId)
        .map(record => historyTarget(record, forAgent));
    },
    /* 持久记录只提供身份，不能授权 Git 访问。实际 cwd/root 及 lifecycle lock
     * 由 P32.2 withWorkspace 验证和持有，dormant 会话也走同一 authority。 */
    workspaceIdentityOf: id => {
      guardStore();
      const record = records.get(id);
      if (!record) return null;
      // Draft uploads and other workspace operations may run without a live
      // Pi process. They must observe the same proof as launch and discard.
      guardDraft(record);
      return { id: record.workspace.workspaceId, epoch: record.workspace.workspaceEpoch };
    } };

  function historyTarget(record, forAgent = false) {
    const w = record.workspace;
    const title = forAgent === true ? {} : titleFor(record);
    return { sessionId: record.sessionId || null, sessionLocator: record.sessionLocator || null,
      ...(isSubagentRequestId(record.requestId) ? { restricted: true } : {}),
      sessionIdentity: record.sessionIdentity || null, cwd: w.cwd,
      title: title.title, titleSource: title.source,
      titleRevision: Number.isSafeInteger(title.revision) ? title.revision : 0,
      createdAt: record.createdAt,
      locator: { projectId: w.projectId, workspaceId: w.workspaceId, workspaceEpoch: w.workspaceEpoch,
        conversationId: record.conversationId, nativeSessionId: record.sessionId || null } };
  }
}
