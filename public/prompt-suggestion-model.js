/* Shared one-line projection for optional model-generated draft text. */
const UNSAFE = /<\/?(?:pi-file|attachment)\b|【附件】|-----BEGIN [^-]+PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|Bearer\s+[A-Za-z0-9_.-]{12,})\b|\b(?:api[_ -]?key|password|passwd|access[_ -]?token)\s*[:=]\s*\S+|[A-Za-z]:[\\/]|(?:^|\s)\/(?:home|users|etc|workspace|tmp)\//iu;
const SECRET_LIKE = /\b(?:npm_|xox[baprs]-)[A-Za-z0-9-]{8,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/u;
export const unsafePredictionText = value => UNSAFE.test(value) || SECRET_LIKE.test(value);

export function normalizePromptSuggestion(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.trim())) return null;
  const plain = value.trim();
  if (!plain || plain.length > 240 || !/[\p{L}\p{N}]/u.test(plain) || /^[\/!#<>`]/.test(plain)
    || unsafePredictionText(plain) || /^\s*(?:undefined|null|none|无建议|没有建议)\s*$/iu.test(plain)) return null;
  return plain;
}
