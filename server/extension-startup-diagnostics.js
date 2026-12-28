import { createHash } from 'node:crypto';
import path from 'node:path';

export function extensionIdOf(file) {
  const absolute = path.resolve(file);
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  return createHash('sha256').update(key).digest('hex').slice(0, 20);
}

// Pi 1.12 exits before runRpcMode. Its CLI wraps the loader's message, then
// Jiti may print a Windows drive root and a second line with the source location.
// Never relay free text, a source excerpt, an identifier or an unmatched path.
const HEADER = /^(?:Error: )?Failed to load extension "([^"\x00-\x1f]{1,4096})": (?:Failed to load extension: )?(.*)$/;
const SYNTAX = /^(ParseError|SyntaxError): (?:[A-Za-z]:[\\/]: )?(.{1,100}?)(?: \(([1-9]\d{0,5}):(\d{1,5})\))?$/;
const SAFE_REASONS = new Set([
  'Unexpected token', 'Unexpected end of input', 'Invalid or unexpected token', 'Missing semicolon.',
  'Unterminated string constant.', 'Unterminated comment.', 'Unterminated regular expression.',
]);
const PUNCTUATION_ERROR = /^Unexpected token(?:, expected "[,;:=(){}\[\]]"| '[,;:=(){}\[\]]')$/;
const LOCATION = /^(.{1,4096}):([1-9]\d{0,5}):(\d{1,5})$/;
const MAX_STDERR = 64 * 1024;
const MAX_LINE = 8192;

// Parse completed lines immediately. Only a bounded unfinished line can span
// chunks. Never treat a truncated prefix as a complete allowlisted diagnostic.
function startupLines() {
  const failures = new Map();
  let remaining = MAX_STDERR, tail = '', pendingId = null;
  function parse(raw) {
    const line = raw.replace(/\x1b\[[0-9;]{0,24}m/g, '').trimEnd();
    if (pendingId) {
      const location = LOCATION.exec(line.trimStart());
      if (location && path.isAbsolute(location[1]) && extensionIdOf(location[1]) === pendingId) {
        failures.get(pendingId).message += ' (' + location[2] + ':' + location[3] + ')';
      }
      pendingId = null;
    }
    const header = HEADER.exec(line);
    if (!header || !path.isAbsolute(header[1]) || failures.size >= 16) return;
    const id = extensionIdOf(header[1]);
    const syntax = SYNTAX.exec(header[2]);
    if (syntax && (SAFE_REASONS.has(syntax[2]) || PUNCTUATION_ERROR.test(syntax[2]))) {
      const location = syntax[3] ? ' (' + syntax[3] + ':' + syntax[4] + ')' : '';
      failures.set(id, { phase: 'load', code: 'startup-syntax', message: syntax[1] + ': ' + syntax[2] + location });
      if (!location) pendingId = id;
    } else if (!failures.has(id)) {
      failures.set(id, { phase: 'load', code: 'startup-load', message: 'Pi 启动时未能加载此扩展，请检查扩展后重试。' });
    }
  }
  function push(chunk) {
    if (!remaining) return;
    const parts = (tail + chunk.slice(0, remaining)).split('\n');
    remaining = Math.max(0, remaining - chunk.length);
    tail = parts.pop();
    for (const line of parts) {
      if (line.length <= MAX_LINE) parse(line);
      else pendingId = null;
    }
    if (tail.length > MAX_LINE) remaining = 0;
    if (!remaining) tail = '';
  }
  return { push, finish() { if (tail) parse(tail); return failures; } };
}

/** A normal RPC session (including later extension_error) is not a startup failure. */
export function createExtensionStartupObserver() {
  let run = null, lines = null;
  return event => {
    if (event.type === 'bridge_status' && event.state === 'starting') {
      run = event.bridgeRun;
      lines = startupLines();
    } else if (event.type === 'bridge_status' && ['restarting', 'no-project', 'maintenance'].includes(event.state)) {
      lines = null;
    } else if (lines && run != null && event.bridgeRun === run) {
      if (event.type === 'bridge_stderr' && typeof event.text === 'string') {
        lines.push(event.text);
      } else if (event.type === 'bridge_status') {
        const failed = ['exited', 'error'].includes(event.state) && event.code === 1;
        const failures = failed ? lines.finish() : null;
        lines = null;
        return failures;
      }
    }
    return null;
  };
}

// Ordinary runners are retired on exit. Keep only entry IDs and safe messages
// for the scoped extension GET after retirement. No raw event, log or disk copy.
const failuresByConversation = new Map();

export function runtimeExtensionObserver(context) {
  const { conversationId, runtimeId, workspaceEpoch } = context.owner || {};
  if (!conversationId || !runtimeId || workspaceEpoch == null) return null;
  const observe = createExtensionStartupObserver();
  failuresByConversation.delete(conversationId);
  return (event, rpc) => {
    if (event.type === 'bridge_status' && ['starting', 'restarting', 'ready'].includes(event.state)) {
      failuresByConversation.delete(conversationId);
    }
    const failures = observe(event);
    if (!failures?.size || !rpc.lostRunner(event.bridgeRun)) return;
    failuresByConversation.set(conversationId, { cwd: context.cwd, workspaceEpoch, runtimeId, failures });
    if (failuresByConversation.size > 64) failuresByConversation.delete(failuresByConversation.keys().next().value);
  };
}

export function runtimeExtensionFailures(conversationId, cwd, epoch, runtimeId) {
  const receipt = failuresByConversation.get(conversationId);
  if (!receipt || receipt.cwd !== cwd || receipt.workspaceEpoch !== epoch
    || (runtimeId != null && runtimeId !== receipt.runtimeId)) return null;
  return receipt.failures;
}
