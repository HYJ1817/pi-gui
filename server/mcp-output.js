/* MCP 连接错误与诊断输出的展示投影（叶子模块，无 I/O）。
 *
 * 文本来源只有两类，都是用户自己配置的服务产生的：
 *   - `pi mcp list --json` 失败行的 `error`（Pi 1.11.0：错误消息 + 换行 + stderr 尾部）；
 *   - 「诊断启动」捕获的 stderr 尾部。
 * 它们只交给已鉴权的本地界面，用 textContent 渲染，**不写日志、不进诊断包**。
 * 进响应前统一走 `redactMcpOutput`：
 *   1. 去掉 ANSI 与控制字符，统一换行；
 *   2. 遮住已知凭据值（配置 env / headers 解析出的值、敏感键的字面值）；
 *   3. 遮住常见凭据形态：敏感请求头、敏感键赋值、Bearer / Basic、
 *      常见 token 前缀、JWT、URL 中的用户信息与查询串；
 *   4. 主目录折成 `~`；
 *   5. 只保留最后若干行，并有字符上限。
 * 这是降低泄露面，不保证穷尽；所以它的输出仍然只给界面。
 */
import { stripVTControlCharacters } from 'node:util';

export const MCP_OUTPUT_MAX_CHARS = 4000;
export const MCP_OUTPUT_MAX_LINES = 60;
export const MCP_OUTPUT_MASK = '[已隐藏]';
/* Pi 的 STDERR_TAIL_CHARS。尾部达到这个长度说明头部被截过，首行可能不完整。 */
export const PI_STDERR_TAIL_CHARS = 2000;

const MASK = MCP_OUTPUT_MASK;
const SENSITIVE_KEY = /(?:^|[-_.])(?:token|secret|password|passwd|pwd|credentials?|authorization|auth|oauth|cookie|session|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|(?:access|refresh|bearer|id)[-_]?token)(?:[-_.]|$)/i;
const SENSITIVE_HEADER = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token)$/i;
const SECRET_SHAPES = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}/g,
  /\bglpat-[A-Za-z0-9_-]{8,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{12,}/g,
  /\bnpm_[A-Za-z0-9]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g,
];

/** 键名是否像凭据（camelCase 先拆成 kebab，再按词边界判断）。 */
export function looksSensitiveKey(key) {
  const name = String(key).replace(/([a-z0-9])([A-Z])/g, '$1-$2');
  return /^key$/i.test(name) || SENSITIVE_KEY.test(name) || SENSITIVE_HEADER.test(name);
}

/** 值本身是否是常见凭据形态。 */
export function looksSecretValue(value) {
  const v = String(value).trim();
  return SECRET_SHAPES.some((re) => { re.lastIndex = 0; return re.test(v); }) || /^(?:bearer|basic)\s+\S{6,}$/i.test(v);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalize(text) {
  return stripVTControlCharacters(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
}

function maskKnown(text, secrets) {
  const values = [...new Set((secrets || []).filter((s) => typeof s === 'string' && s.trim().length >= 4))]
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const value of values) out = out.split(value).join(MASK);
  return out;
}

function maskUrl(raw) {
  return raw
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s]*@/i, `$1${MASK}@`)
    .replace(/\?[^#\s]*/, `?${MASK}`)
    .replace(/#.*$/, '');
}

function maskLine(line) {
  const header = /^(\s*["']?)([A-Za-z][A-Za-z0-9-]*)(["']?\s*[:=]\s*).+$/.exec(line);
  if (header && SENSITIVE_HEADER.test(header[2])) return `${header[1]}${header[2]}${header[3]}${MASK}`;
  /* 先遮敏感键赋值（`TOKEN=…`、`"apiKey": "…"`、`--password=…`），再遮其余形态：
   * 反过来会让键值规则把形态规则留下的占位符再切一刀。 */
  let out = line.replace(/(["']?)([A-Za-z_][A-Za-z0-9_.-]{0,63})\1(\s*[:=]\s*)(\[已隐藏\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;&}\]]+)/g,
    (match, quote, key, sep) => (looksSensitiveKey(key) ? `${quote}${key}${quote}${sep}${MASK}` : match));
  // 已知值可能已在 URL 中间换成占位符；URL 要跨过它，用户名和查询串才能一并遮住。
  out = out.replace(/\b[a-z][a-z0-9+.-]{1,15}:\/\/(?:\[已隐藏\]|[^\s"'<>()[\]{}])+/gi, maskUrl);
  out = out.replace(/\b(Bearer|Basic)(\s+)(?!\[已隐藏\])[A-Za-z0-9._~+/-]{6,}=*/gi, `$1$2${MASK}`);
  for (const re of SECRET_SHAPES) out = out.replace(re, MASK);
  return out;
}

function foldHome(text, homeDir) {
  if (typeof homeDir !== 'string' || homeDir.length < 3) return text;
  const variants = new Set([homeDir, homeDir.replace(/\\/g, '/'), homeDir.replace(/\\/g, '\\\\')]);
  let out = text;
  for (const variant of [...variants].sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`${escapeRegExp(variant)}(?=$|[\\\\/"'\\s:;,)\\]])`, process.platform === 'win32' ? 'gi' : 'g');
    out = out.replace(re, '~');
  }
  return out;
}

function maskPaths(text, paths) {
  const values = [...new Set((paths || []).filter((value) => typeof value === 'string' && value.length >= 3))]
    .flatMap((value) => [value, value.replace(/\\/g, '/'), value.replace(/\//g, '\\')])
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const value of values) {
    const re = new RegExp(`${escapeRegExp(value)}(?=$|[\\\\/"'\\s:;,)\\]])`, 'gi');
    out = out.replace(re, '[路径]');
  }
  return out;
}

/**
 * 把一段外部文本变成可以显示的诊断输出。
 * @param text          原文
 * @param secrets       已知凭据值（逐字遮住）
 * @param homeDir       主目录（折成 `~`）
 * @param headTruncated 原文头部被截过时丢掉首行（可能是半截凭据）
 * @returns {{text: string, truncated: boolean} | null} 没有可显示内容时为 null
 */
export function redactMcpOutput(text, { secrets = [], homeDir = '', paths = [], headTruncated = false } = {}) {
  if (typeof text !== 'string' || !text.trim()) return null;
  let body = normalize(text);
  let truncated = false;
  if (headTruncated) {
    const nl = body.indexOf('\n');
    body = nl < 0 ? '' : body.slice(nl + 1);
    truncated = true;
  }
  body = maskKnown(body, secrets);
  let lines = body.split('\n').map(maskLine).map((l) => l.replace(/\s+$/, ''));
  lines = maskPaths(foldHome(lines.join('\n'), homeDir), paths).split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length > MCP_OUTPUT_MAX_LINES) {
    lines = lines.slice(-MCP_OUTPUT_MAX_LINES);
    truncated = true;
  }
  let out = lines.join('\n');
  if (out.length > MCP_OUTPUT_MAX_CHARS) {
    out = out.slice(-MCP_OUTPUT_MAX_CHARS);
    const nl = out.indexOf('\n');
    out = nl < 0 ? '' : out.slice(nl + 1);
    truncated = true;
  }
  return out.trim() ? { text: out, truncated } : null;
}

/* ---------- Pi 配置值的模板解析 ----------
 *
 * 照抄 Pi 1.11.0 `dist/core/resolve-config-value.js` 的 `parseConfigValueTemplate`
 * 与 `resolveTemplate`：`$NAME` / `${NAME}` 取环境变量，`$$` → `$`，`$!` → `!`，
 * 变量缺失或为空串都算解析失败（上游用的是 `||`）。以 `!` 开头的值在 Pi 里会
 * 作为 shell 命令执行 —— 这里**不执行**，只报告 `command-value`。 */
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_VAR_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

function parseConfigTemplate(config) {
  const parts = [];
  const literal = (value) => {
    if (!value) return;
    const last = parts[parts.length - 1];
    if (last && last.type === 'literal') last.value += value;
    else parts.push({ type: 'literal', value });
  };
  let index = 0;
  while (index < config.length) {
    const dollar = config.indexOf('$', index);
    if (dollar < 0) { literal(config.slice(index)); break; }
    literal(config.slice(index, dollar));
    const next = config[dollar + 1];
    if (next === '$' || next === '!') { literal(next); index = dollar + 2; continue; }
    if (next === '{') {
      const end = config.indexOf('}', dollar + 2);
      if (end < 0) { literal('$'); index = dollar + 1; continue; }
      const name = config.slice(dollar + 2, end);
      if (ENV_VAR_NAME_RE.test(name)) parts.push({ type: 'env', name });
      else literal(config.slice(dollar, end + 1));
      index = end + 1;
      continue;
    }
    const match = config.slice(dollar + 1).match(ENV_VAR_NAME_PREFIX_RE);
    if (match) { parts.push({ type: 'env', name: match[0] }); index = dollar + 1 + match[0].length; continue; }
    literal('$');
    index = dollar + 1;
  }
  return parts;
}

/** Windows 的环境变量名不分大小写；普通对象副本需要自己补这一层。 */
function envLookup(env, name, platform) {
  if (!env) return undefined;
  if (Object.hasOwn(env, name)) return env[name];
  if (platform !== 'win32') return undefined;
  const upper = name.toUpperCase();
  const key = Object.keys(env).find((k) => k.toUpperCase() === upper);
  return key === undefined ? undefined : env[key];
}

/**
 * 按 Pi 的规则解析一个 env / header 值。
 * @returns {{value: string} | {code: 'command-value'} | {code: 'env-missing', names: string[]}}
 */
export function resolveMcpConfigValue(value, env, platform = process.platform) {
  if (typeof value !== 'string') return { code: 'env-missing', names: [] };
  if (value.startsWith('!')) return { code: 'command-value' };
  const parts = parseConfigTemplate(value);
  const missing = [];
  let out = '';
  for (const part of parts) {
    if (part.type === 'literal') { out += part.value; continue; }
    const v = envLookup(env, part.name, platform);
    if (!v) { if (!missing.includes(part.name)) missing.push(part.name); continue; }
    out += v;
  }
  return missing.length ? { code: 'env-missing', names: missing } : { value: out };
}

/**
 * 从一条 mcp.json 条目收集已知凭据值，供 `redactMcpOutput` 逐字遮住。
 * 引用 `${VAR}` 的值按 Pi 规则解析后整体收集；解析不了（缺变量、`!command`）就跳过。
 */
export function mcpEntrySecretValues(raw, env, platform = process.platform) {
  const out = [];
  if (!raw || typeof raw !== 'object') return out;
  const collect = (record, header) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return;
    for (const [key, value] of Object.entries(record)) {
      if (typeof value !== 'string' || !value) continue;
      const referenced = value.includes('$') && !value.startsWith('!');
      const resolved = referenced ? resolveMcpConfigValue(value, env, platform) : null;
      const candidate = resolved ? (typeof resolved.value === 'string' ? resolved.value : null) : value;
      if (candidate === null) continue;
      if (referenced || looksSensitiveKey(key) || looksSecretValue(candidate) || (header && /^(?:bearer|basic)\s/i.test(candidate))) {
        out.push(candidate);
        const scheme = /^(?:bearer|basic|token)\s+(\S+)$/i.exec(candidate);
        if (scheme) out.push(scheme[1]);
      }
    }
  };
  collect(raw.env, false);
  collect(raw.headers, true);
  let sensitiveFlag = false;
  for (const arg of Array.isArray(raw.args) ? raw.args : []) {
    if (typeof arg !== 'string') continue;
    const pair = /^-{0,2}([A-Za-z_][A-Za-z0-9_.-]*)=(.+)$/.exec(arg);
    if (pair && looksSensitiveKey(pair[1])) {
      out.push(pair[2]);
      sensitiveFlag = false;
    } else if (sensitiveFlag) {
      const resolved = arg.includes('$') && !arg.startsWith('!') ? resolveMcpConfigValue(arg, env, platform) : null;
      if (resolved && typeof resolved.value === 'string') out.push(resolved.value);
      else out.push(arg);
      sensitiveFlag = false;
    } else if (looksSecretValue(arg)) {
      out.push(arg);
      sensitiveFlag = false;
    } else {
      const flag = /^[-–—]{1,2}([A-Za-z][A-Za-z0-9_.-]*)$/.exec(arg);
      sensitiveFlag = Boolean(flag && looksSensitiveKey(flag[1]));
    }
  }
  return out;
}
