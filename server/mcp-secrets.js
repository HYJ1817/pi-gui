const REFERENCE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const SCHEMED_REFERENCE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+[ \t]+\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const SECRET_NAME = /(?:^|[-_.])(?:token|secret|password|passwd|credentials?|authorization|auth|oauth|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|(?:access|refresh|bearer|id)token)(?:[-_.]|$)/i;
const SECRET_VALUE = /^(?:sk-|pk-|gh[pousr]_|github_pat_|AKIA|ASIA|xox[baprs]-|eyJ[A-Za-z0-9_-]{10,}\.)/;
const AUTH_VALUE = /^(?:bearer|basic|token|digest|negotiate)\s+/i;
const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'api-key', 'x-auth-token', 'x-access-token']);

export const isMcpReference = value => typeof value === 'string' && REFERENCE.test(value);
export const isMcpHeaderReference = value => isMcpReference(value) || (typeof value === 'string' && SCHEMED_REFERENCE.test(value));

function decode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function sensitiveName(key) {
  const name = key.replace(/([a-z0-9])([A-Z])/g, '$1-$2');
  return /^key$/i.test(name) || SECRET_NAME.test(name) || SENSITIVE_HEADERS.has(name.toLowerCase());
}

function secretValue(value) {
  return SECRET_VALUE.test(value.trim());
}

export function settingNeedsReference(key, value, { headers = false } = {}) {
  return sensitiveName(key) || secretValue(value) || (headers && AUTH_VALUE.test(value.trim()));
}

export function unsupportedMcpCredential(input) {
  for (const [key, value] of Object.entries(input)) {
    if (key === 'bearerTokenEnvVar' || key === 'endpointAuthorization') continue;
    if (/^(?:auth|oauth)$/i.test(key) && value !== undefined) {
      return key === 'oauth' && value?.clientSecret !== undefined ? 'oauth.clientSecret' : key.toLowerCase();
    }
    if (value !== undefined && value !== null && value !== '' && sensitiveName(key)) {
      return /^(?:authorization|token|accessToken|refreshToken|bearerToken|apiKey|apikey|secret|password)$/i.test(key) ? key : 'credential';
    }
  }
  return null;
}

// URLSearchParams decodes form keys and values. Decode an additional escaped
// layer and path segments before classifying them.
export function queryLooksSensitive(url) {
  const fragment = decode(url.hash.slice(1));
  for (const [rawKey, rawValue] of [...url.searchParams, ...new URLSearchParams(fragment)]) {
    const key = decode(rawKey);
    const value = decode(rawValue);
    if (sensitiveName(key) || /(?:^|[-_.])signature$/i.test(key) || secretValue(value)) return true;
    if (/(?:^|[-_.])(?:key|code|session|sid|sig)$/i.test(key) && value.length >= 8) return true;
  }
  return secretValue(fragment) || url.pathname.split('/').some(part => secretValue(decode(part)));
}

export function urlLooksSensitive(url) {
  return Boolean(url.username || url.password) || queryLooksSensitive(url);
}

function argumentValueLooksSensitive(raw) {
  const value = raw.trim();
  if (!value || isMcpHeaderReference(value)) return false;
  if (secretValue(value) || /^bearer\s+\S+$/i.test(value)) return true;
  const header = /^(?:-H)?([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.+)$/s.exec(value);
  if (header && SENSITIVE_HEADERS.has(header[1].toLowerCase()) && !isMcpHeaderReference(header[2])) return true;
  if (/^https?:/i.test(value)) {
    try { return urlLooksSensitive(new URL(value)); } catch { return false; }
  }
  return false;
}

export function argsContainSecret(args) {
  let sensitiveFlag = null;
  for (const raw of Array.isArray(args) ? args : []) {
    if (typeof raw !== 'string') continue;
    const arg = raw.trim();
    if (sensitiveFlag && arg && !safeArgumentReference(sensitiveFlag, arg)) return true;
    const option = /^[-–—]{1,2}([A-Za-z][A-Za-z0-9_.-]*)(?:[=\s]+(.*))?$/s.exec(arg);
    const assignment = option ? null : /^([A-Za-z_][A-Za-z0-9_.-]*)=(.*)$/s.exec(arg);
    const pair = option || assignment;
    const value = pair?.[2];
    if (value && sensitiveName(pair[1]) && !safeArgumentReference(pair[1], value)) return true;
    if (argumentValueLooksSensitive(value ?? arg)) return true;
    sensitiveFlag = option && value === undefined && sensitiveName(option[1]) ? option[1] : null;
  }
  return false;
}

function safeArgumentReference(key, value) {
  return SENSITIVE_HEADERS.has(key.toLowerCase()) ? isMcpHeaderReference(value) : isMcpReference(value);
}


/** Presence only: empty config objects do not imply credentials. */
export function hasMcpCredentialFields(config) {
  return ['env', 'headers', 'oauth', 'auth'].some(key => {
    const value = config?.[key];
    return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
  });
}
