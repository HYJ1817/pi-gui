import { createHash } from 'node:crypto';
import { passesMaterialScreen } from '../../lib/agent-material-screen.js';

export class DelegationError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function check(condition, code = 'invalid_command') {
  if (!condition) throw new DelegationError(code);
}

export const hash = value => createHash('sha256').update(value).digest('hex');
export const digest = value => hash(JSON.stringify(value));

function fields(value, keys) {
  check(value && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).every(key => keys.includes(key)));
}

function text(value, limit) {
  check(typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= limit
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]/u.test(value));
  // Defense in depth for prompts and generated replies. Material selection
  // and secret exclusion remain the trusted preview producer's responsibility.
  check(passesMaterialScreen(value), 'sensitive_input');
  check(!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY|\b(?:bearer|basic)\s+\S+|\b(?:sk-|rk-|pk-|gh[pousr]_|github_pat_|xox[baprs]-|npm_)[\w-]{8,}/i.test(value)
    && !/(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|password|passwd|secret|token|authorization|cookie|private[_-]?key)["']?\s*[:=]\s*["']?\S+/i.test(value)
    && !/(?:\b(?:AKIA|ASIA)[A-Z0-9]{16}|\beyJ[\w-]{5,}\.[\w-]+\.[\w-]+|:\/\/[^\s/@:]+:[^\s/@]+@)/i.test(value), 'sensitive_input');
  return value;
}

function token(value) {
  check(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:@/+~-]{0,199}$/.test(value));
  return text(value, 200);
}

const identity = ['projectId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'nativeSessionId'];

// The trusted host resolves this tuple, never a renderer-supplied path or owner.
export function parentScope(input) {
  try {
    fields(input, [...identity, 'branchEpoch', 'branchId']);
    const scope = {};
    for (const key of identity) scope[key] = token(input[key]);
    // Legacy callers still use a transient epoch. Never mix it with a
    // persisted native branch or silently fall back to the legacy ledger.
    if (Object.hasOwn(input, 'branchId')) {
      check(!Object.hasOwn(input, 'branchEpoch') && typeof input.branchId === 'string' && /^[0-9a-f]{64}$/.test(input.branchId));
      return Object.freeze({ ...scope, branchId: input.branchId });
    }
    check(Number.isSafeInteger(input.branchEpoch) && input.branchEpoch >= 0);
    return Object.freeze({ ...scope, branchEpoch: input.branchEpoch });
  } catch { throw new DelegationError('invalid_scope'); }
}

// The caller must pass the output of material.verify immediately before act.
// Its digest binds the directory witness and selection, not just the wire text.
function preview(input) {
  fields(input, ['digest', 'text', 'included', 'excluded', 'truncated']);
  const { digest, included, excluded, truncated } = input;
  check(typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest), 'invalid_material');
  check(Array.isArray(included) && included.length > 0 && included.length <= 64
    && Array.isArray(excluded) && !excluded.length && truncated === false, 'material_incomplete');
  const metadata = Array.from(included, entry => {
    if (typeof entry === 'string') return text(entry, 1024);
    const keys = ['kind', 'path', 'version', 'base', 'startLine', 'endLine', 'bytes', 'digest'];
    fields(entry, keys);
    check(entry.kind && typeof entry.kind === 'string', 'invalid_material');
    const result = {};
    for (const key of keys) {
      if (!Object.hasOwn(entry, key)) continue;
      const value = entry[key];
      result[key] = Number.isSafeInteger(value) && value >= 0 ? value : text(value, 1024);
    }
    return result;
  });
  return { digest, text: text(input.text, 256 * 1024), included: metadata, excluded: [], truncated: false };
}

function member(value, resolvedRoles) {
  fields(value, ['target', 'model', 'prompt', ...(resolvedRoles ? ['role'] : [])]);
  const result = { target: token(value.target), model: token(value.model), prompt: text(value.prompt, 16384) };
  if (resolvedRoles) {
    fields(value.role, ['id', 'version', 'name']);
    const { id, version, name } = value.role;
    check(Number.isSafeInteger(version) && version > 0);
    result.role = { id: token(id), version, name: text(name, 256) };
  }
  return result;
}

export function commandOf(input, resolvedRoles = false) {
  const { type, commandId } = input ?? {};
  const base = { type, commandId: token(commandId) };
  const names = ['type', 'commandId'];
  if (type === 'stop' || type === 'deliver' || type === 'cleanup') {
    fields(input, [...names, 'id', 'revision', ...(type === 'deliver' ? ['mode'] : type === 'stop' ? ['memberId'] : [])]);
    const command = { ...base, id: token(input.id) };
    if (input.memberId !== undefined) command.memberId = token(input.memberId);
    if (input.revision !== undefined) {
      check(Number.isSafeInteger(input.revision) && input.revision > 0);
      command.revision = input.revision;
    }
    if (type === 'deliver') {
      command.mode = input.mode === undefined ? 'manual' : input.mode;
      check(['manual', 'tool', 'auto'].includes(command.mode));
    }
    return command;
  }
  check(type === 'delegate' || type === 'followup');
  const common = [...names, 'material', 'autoReturn'];
  const autoReturn = input.autoReturn === undefined ? false : input.autoReturn;
  check(typeof autoReturn === 'boolean');
  const material = preview(input.material);
  if (type === 'followup') {
    fields(input, [...common, 'id', 'prompt']);
    return { ...base, id: token(input.id), prompt: text(input.prompt, 16384), material, autoReturn };
  }
  let members;
  if (Object.hasOwn(input, 'members')) {
    fields(input, [...common, 'members']);
    check(Array.isArray(input.members) && input.members.length > 0 && input.members.length <= 16);
    members = Array.from(input.members, value => member(value, resolvedRoles));
  } else {
    fields(input, [...common, 'target', 'model', 'prompt']);
    members = [member({ target: input.target, model: input.model, prompt: input.prompt })];
  }
  return { ...base, members, material, autoReturn };
}

// Only a completed, attributable turn is a result. Never persist driver errors,
// raw frames or a partial stream. A follow-up cannot silently change threads.
export function completion(output, expectedThread) {
  check(output?.status === 'completed');
  const threadId = token(output.threadId), turnId = token(output.turnId);
  check(!expectedThread || threadId === expectedThread, 'thread_mismatch');
  const body = text(output.text, 32 * 1024);
  const result = { status: 'completed', threadId, turnId, text: body, resultDigest: hash(body) };
  if (output.inputDigest !== undefined || output.profileIdentity !== undefined) {
    for (const field of ['inputDigest', 'profileIdentity']) {
      check(typeof output[field] === 'string' && /^[a-f0-9]{64}$/.test(output[field]));
      result[field] = output[field];
    }
  }
  return result;
}
