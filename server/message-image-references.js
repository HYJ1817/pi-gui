/* Only the bounded identity of a native ImageContent part crosses the
 * transcript projection. The asset reader rechecks the actual branch bytes. */
import { createHash } from 'node:crypto';
import {
  MESSAGE_IMAGE_LIMIT, MESSAGE_IMAGE_EXTENSIONS, MESSAGE_IMAGE_PART_LIMIT,
} from '../public/message-image-model.js';

export const MESSAGE_IMAGE_BASE64_LIMIT = Math.ceil(MESSAGE_IMAGE_LIMIT / 3) * 4;

export function runtimeImageDigest(part) {
  if (part?.type !== 'image' || !Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, part.mimeType)
    || typeof part.data !== 'string' || !part.data.length || part.data.length > MESSAGE_IMAGE_BASE64_LIMIT) return null;
  return createHash('sha256').update(part.data, 'utf8').digest('hex');
}

export function projectRuntimeMessageImages(content) {
  if (!Array.isArray(content)) return [];
  return content.slice(0, MESSAGE_IMAGE_PART_LIMIT).flatMap((part, index) => {
    const digest = runtimeImageDigest(part);
    return digest ? [{ index, mimeType: part.mimeType, digest }] : [];
  });
}
