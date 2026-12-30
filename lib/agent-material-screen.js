// A conservative text filter, independent of storage, permissions and routing.
const secretPatterns = [
  /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|OPENSSH KEY|PGP PRIVATE KEY BLOCK)-----/i,
  /\b(?:bearer|basic)\s+[a-z0-9+_./=-]{6,}/i,
  /(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|password|passwd|secret|token|authorization|cookie|private[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"']+/i,
  /(?:\b(?:sk|rk|pk)-(?:[a-z0-9_-]{8,})|\bgh[pousr]_[a-z0-9_]{8,}|\bgithub_pat_|\bxox[baprs]-|\bnpm_[a-z0-9]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\bAIza[\w-]{30,})/i,
  /(?:[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/@:]+:[^\s/@]+@|\beyJ[\w-]{5,}\.[\w-]+\.[\w-]+)/i,
];

export function passesMaterialScreen(text) {
  return typeof text === 'string' && !secretPatterns.some(pattern => pattern.test(text));
}
