/* Only native user ImageContent on this conversation's current branch may
 * authorize bytes. The renderer never submits a pathname or a file offset. */
import { sniffImageBytes } from '../lib/attachment-types.js';
import {
  MESSAGE_IMAGE_LIMIT, MESSAGE_IMAGE_EXTENSIONS,
  validImagePartIndex, validMessageImageDigest,
} from '../public/message-image-model.js';
import { readHtmlArtifactSession } from './html-artifact-sessions.js';
import { runtimeImageDigest, MESSAGE_IMAGE_BASE64_LIMIT } from './message-image-references.js';
const same = (left, right) => Boolean(left && right && Object.keys(left).length === Object.keys(right).length
  && Object.keys(left).every(key => Object.hasOwn(right, key) && left[key] === right[key]));
const targetIdentity = target => target && JSON.stringify([target.sessionId, target.sessionLocator,
  target.sessionIdentity, target.cwd, target.locator]);
const identityPart = value => typeof value === 'string' && /^[\w.:-]{1,160}$/.test(value);

function decodeImage(part) {
  const data = part?.data;
  if (typeof data !== 'string' || !data.length || data.length > MESSAGE_IMAGE_BASE64_LIMIT || data.length % 4
    || !Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, part.mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MESSAGE_IMAGE_LIMIT || sniffImageBytes(bytes) !== part.mimeType) return null;
  return { bytes, mimeType: part.mimeType };
}

function onBranch(entries, selector) {
  /* Native edits replace/remove a prior message. Use its effective content,
   * not the obsolete input. Only trust the branch supplied by the authority. */
  const edits = new Map();
  for (const entry of entries) if (entry.type === 'context_edit') {
    if (entry.replacement !== null && (!entry.replacement || !Object.hasOwn(entry.replacement, 'content'))) return null;
    edits.set(entry.targetId, entry.replacement);
  }
  for (let offset = entries.length - 1; offset >= 0; offset--) {
    const entry = entries[offset];
    if (entry.type !== 'message' || entry.message?.role !== 'user') continue;
    if (selector.messageId && entry.id !== selector.messageId) continue;
    const edit = edits.get(entry.id);
    const content = edit === undefined ? entry.message.content : edit?.content;
    if (!Array.isArray(content)) continue;
    const part = content[selector.index];
    if (selector.digest && runtimeImageDigest(part) !== selector.digest) continue;
    const image = decodeImage(part);
    if (image) return image;
  }
  return null;
}

export function createRuntimeMessageImageReader({ registry, validateWorkspace, getClassicOwner, readPersisted = readHtmlArtifactSession }) {
  let reading = 0;
  return async (scope, selector) => {
    if (!scope || !identityPart(scope.conversationId) || !identityPart(scope.sessionId)
      || !validImagePartIndex(selector?.index) || selector.messageId !== undefined && !identityPart(selector.messageId)
      || selector.digest !== undefined && !validMessageImageDigest(selector.digest)
      || !selector.messageId && !selector.digest) return null;
    if (reading >= 2) return { busy: true };
    reading++;
    try {
      const { conversationId, sessionId } = scope;
      const owner = registry.getOwner(conversationId), target = registry.historyTarget(conversationId);
      if (!target?.locator || target.restricted === true || target.sessionId !== sessionId) return null;
      const identity = targetIdentity(target);
      const current = () => targetIdentity(registry.historyTarget(conversationId)) === identity
        && (owner ? registry.isExecutionBranchCurrent(owner, scope.branchEpoch) : !registry.getOwner(conversationId)
          && !registry.ownsNativeSession(sessionId) && getClassicOwner()?.sessionId !== sessionId);
      if (owner ? !same(owner, scope.owner) || owner.sessionId !== sessionId
        || !Number.isSafeInteger(scope.branchEpoch) || scope.branchEpoch < 0
        : scope.owner !== undefined || scope.branchEpoch !== undefined || !target.sessionIdentity || !target.sessionLocator) return null;
      await validateWorkspace(target.locator);
      if (!current()) return null;
      let image;
      if (owner) {
        const branch = await registry.executionBranch(owner, null, (entries, proof) => {
          if (proof.branchEpoch === scope.branchEpoch) image = onBranch(entries, selector);
        });
        if (!branch || branch.branchEpoch !== scope.branchEpoch) return null;
      } else {
        const native = readPersisted(target.sessionLocator, target);
        if (native?.branch) image = onBranch(native.branch, selector);
      }
      // Reading/decoding above is synchronous once the path is proved. No
      // additional await may intervene between the final identity check and the response.
      return current() ? image ?? null : null;
    } catch { return null; }
    finally { reading--; }
  };
}
