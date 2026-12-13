/* Display-only references to native user message images. No path, URL, or
 * image bytes in a timeline block. Indices are native content positions. */
export const MESSAGE_IMAGE_LIMIT = 8 * 1024 * 1024;
export const MESSAGE_IMAGE_PART_LIMIT = 100;
const DIGEST = /^[a-f0-9]{64}$/;
export const MESSAGE_IMAGE_EXTENSIONS = Object.freeze({
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp',
});
export const validImagePartIndex = value => Number.isInteger(value) && value >= 0 && value < MESSAGE_IMAGE_PART_LIMIT;
export const validMessageImageDigest = value => typeof value === 'string' && DIGEST.test(value);

export function messageImageReferences(value) {
  if (!Array.isArray(value)) return [];
  const refs = new Map();
  for (const ref of value.slice(0, MESSAGE_IMAGE_PART_LIMIT)) {
    if (!validImagePartIndex(ref?.index) || !Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, ref?.mimeType)) continue;
    if (ref.digest !== undefined && !validMessageImageDigest(ref.digest)) continue;
    if (!refs.has(ref.index)) refs.set(ref.index, { index: ref.index, mimeType: ref.mimeType,
      ...(ref.digest ? { digest: ref.digest } : {}) });
  }
  return [...refs.values()].sort((left, right) => left.index - right.index);
}

/** The input serializer appends this standalone line for Pi. Only project it
 * out of the UI when the caller holds the corresponding native image parts. */
export function messageImageText(text, count) {
  const source = String(text ?? '');
  if (!count) return { text: source, names: [] };
  const pattern = /(^|\n\n)【附件】以下 (\d+) 张图片已作为图像内容提供：([^\r\n]*)(?=\n\n<pi-file |$)/g;
  const match = [...source.matchAll(pattern)].at(-1);
  if (!match || Number(match[2]) !== count) return { text: source, names: [] };
  const names = match[3].split('、');
  return { text: source.slice(0, match.index) + source.slice(match.index + match[0].length),
    names: names.length === count ? names : [] };
}
