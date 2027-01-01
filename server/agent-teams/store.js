import { rememberRevision } from '../../lib/agent-revisions.js';
import fs from 'node:fs';
import path from 'node:path';
import { sameStatIdentity } from '../../lib/file-identity.js';
import { TeamError, check, digest, presetContent } from './contract.js';
import { validateBindings } from './bindings.js';
import { validateWorkflows } from './workflow.js';

const LIMIT = 4 * 1024 * 1024;
const stat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const legacyName = projectId => 'agent-teams-' + digest(projectId) + '.json';

function rootId(projectId) {
  const key = digest(projectId);
  return [key.slice(0, 8), key.slice(8, 12), '8' + key.slice(13, 16),
    'a' + key.slice(17, 20), key.slice(20, 32)].join('-');
}

function pendingCheck(state) {
  const queues = state.manualPending ?? [];
  check(Array.isArray(queues), 'storage');
  const active = state.runs.filter(run => run.mode === 'manual' && !run.sealed);
  check(active.length === queues.length, 'storage');
  for (const run of active) {
    const answers = queues.find(item => item.runId === run.id)?.answers;
    check(Array.isArray(answers) && answers.length < run.members.length
      && run.members.length === run.preset.roles.length
      && run.members.every((m, i) => Object.keys(m).length === 1
        && m.status === (i < answers.length ? 'submitted' : 'pending'))
      && answers.every(m => m.source?.kind === 'manual' && ['returned', 'absent'].includes(m.status)), 'storage');
  }
}

const empty = projectId => ({ version: 1, projectId, revision: 0, presets: [], runs: [], records: [] });

// v1 readers ignore unknown fields on save. Once a project contains any
// coordinated state, keep it at v2 even after deleting the last preset.
const needsV2 = state => state.bindings !== undefined || state.presets.some(p => p.workflow != null) ||
  state.runs.some(r => r.coordination != null || r.preset?.workflow != null);

function decode(snapshot, projectId) {
  if (!snapshot) return empty(projectId);
  try {
    const { state, checksum } = JSON.parse(snapshot.bytes.toString('utf8'));
    check([1, 2].includes(state?.version) && state.projectId === projectId && checksum === digest(state)
      && Number.isSafeInteger(state.revision) && state.revision > 0
      && Array.isArray(state.presets) && Array.isArray(state.runs) && Array.isArray(state.records), 'storage');
    check(state.version === 2 || !needsV2(state), 'storage');
    for (const preset of state.presets) presetContent(preset);
    pendingCheck(state);
    validateWorkflows(state);
    validateBindings(state);
    return state;
  } catch (error) {
    if (error instanceof TeamError) throw error;
    throw new TeamError('storage');
  }
}

function mapDiskError(error) {
  if (error instanceof TeamError) throw error;
  if (error?.code === 'subagent_storage_private_unavailable') throw new TeamError('privacy_unavailable');
  if (['subagent_storage_busy', 'subagent_conflict'].includes(error?.code)) throw new TeamError('conflict');
  if (error?.code === 'subagent_storage_limit') throw new TeamError('capacity');
  throw new TeamError('storage');
}

// Keep the private disk separate from native subagent records. Reopen its ACL
// checker for each operation, especially across the await between claim and seal.
export function projectStore(dataDir, { current, createStoreDisk }, pins = { revisions: new Map() }) {
  const { revisions } = pins;
  function access(projectId, update) {
    try {
      check(typeof dataDir === 'string' && path.isAbsolute(dataDir)
        && typeof current === 'function' && typeof createStoreDisk === 'function', 'storage');
      const legacy = path.join(dataDir, legacyName(projectId));
      const parent = path.join(dataDir, 'agent-teams');
      const dir = path.join(parent, 'subagent-tasks');
      const id = rootId(projectId);
      // Called by the disk's guard before lock, temp, publish and cleanup.
      // The host verifies the live owner and both directions of root overlap.
      function guard() {
        check(current() === true, 'storage');
        const now = stat(dataDir);
        check(now?.isDirectory() && (!pins.root || sameStatIdentity(now, pins.root)), 'storage');
        pins.root ??= now;
        check(!stat(legacy) && !stat(legacy + '.lock'), 'storage');
        const outer = stat(parent);
        check(outer ? outer.isDirectory() && (!pins.base || sameStatIdentity(outer, pins.base)) : !pins.base, 'storage');
        pins.base ??= outer;
        const inner = outer && stat(dir);
        check(inner ? inner.isDirectory() && (!pins.directory || sameStatIdentity(inner, pins.directory)) : !pins.directory, 'storage');
        pins.directory ??= inner;
        return [];
      }
      guard();
      if (!pins.base) {
        if (!update) return empty(projectId);
        fs.mkdirSync(parent, { mode: 0o700 });
        guard();
      }
      const disk = createStoreDisk({ dataDir: parent, maxBytes: LIMIT, protectedRoots: guard, recheckPrivacy: true });
      function snapshot() {
        const previous = disk.read(id);
        guard();
        const state = decode(previous, projectId);
        check(rememberRevision(revisions, id, state.revision, digest(state)), 'storage');
        return { previous, state };
      }
      if (!update) return snapshot().state;
      // The shared writer maps foreign exceptions. Preserve only our own
      // command errors, including revision conflicts and permission failures.
      let failure;
      const result = disk.withLock(id, verify => {
        const { previous, state } = snapshot();
        let bytes, value, checksum;
        try {
          const previousVersion = state.version;
          value = update(state);
          if (previousVersion === 2 || needsV2(state)) state.version = 2;
          check(!value?.then && Number.isSafeInteger(++state.revision), 'capacity');
          validateWorkflows(state);
          validateBindings(state);
          checksum = digest(state);
          bytes = Buffer.from(JSON.stringify({ state, checksum }));
          // Leave room for bounded receipts even if a concurrent editor saves
          // another preset while a native call is in flight.
          const reserved = state.runs.reduce((size, run) => {
            const c = run.coordination;
            if (!c?.batchOpen) return size;
            const outstanding = c.tasks.filter(t => t.status === 'running' ||
              t.attempts.at(-1)?.generation !== c.generation && t.acceptance !== 'accepted');
            return size + 8192 * (1 + outstanding.length);
          }, 0);
          check(bytes.length + reserved <= LIMIT, 'capacity');
          guard();
        } catch (error) { failure = error; return; }
        disk.write(id, bytes, previous, verify);
        check(rememberRevision(revisions, id, state.revision, checksum), 'storage');
        return value;
      }, true);
      if (failure) throw failure;
      guard();
      return result;
    } catch (error) { mapDiskError(error); }
  }
  return { read: projectId => access(projectId), change: access };
}
