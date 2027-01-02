// Planner uses the native Claude CLI in print mode. Independent review
// and primary chat have their own session lifecycle in interactive-adapter.
import fs from 'node:fs';
import path from 'node:path';
import { isInside } from '../../lib/safe-path.js';
import { nativeAgentEnv } from '../child-env.js';
import { DEFAULT_MAX_STDOUT, DEFAULT_TIMEOUT_MS, resolveEntry, runCli } from './cli.js';
import { createAdapterInteractive } from './interactive-adapter.js';
import { probeClaudeConfiguration } from './claude-config.js';

const PKG = '@anthropic-ai/claude-code';
const BIN = 'claude';

// The standalone Windows installer does not register an npm bin. Use the
// same user installation or explicit host path as native chat.
function resolveClaude(env) {
  const home = env.HOME || env.USERPROFILE;
  const explicit = env.PI_GUI_CLAUDE_EXE;
  const prefix = env.PI_GUI_CLAUDE_PREFIX;
  if (prefix !== undefined) {
    const invalid = { ok: false, reason: 'invalid_configuration', detail: '请指定 Claude 的绝对安装目录并检查包入口' };
    if (explicit !== undefined || !path.isAbsolute(prefix)) return invalid;
    try {
      const entry = resolveEntry({ pkgName: PKG, binName: BIN, env: { PREFIX: prefix } });
      if (!entry.ok) return entry;
      // Resolve before runCli changes cwd. A global fallback or a shim must
      // not substitute a different program for the configured installation.
      const packageDir = fs.realpathSync.native(entry.packageDir);
      const entryPath = fs.realpathSync.native(entry.entryPath);
      if (!isInside(fs.realpathSync.native(prefix), packageDir) || !isInside(packageDir, entryPath) ||
          !fs.statSync(entryPath).isFile() || entry.kind === 'exe' && entry.baseArgs.length) return invalid;
      return { ...entry, packageDir, entryPath, cmd: entry.kind === 'node' ? process.execPath : entryPath,
        baseArgs: entry.kind === 'node' ? [entryPath] : [] };
    } catch { return invalid; }
  }
  if (process.platform === 'win32' && (explicit !== undefined || home)) {
    const binary = explicit ?? path.join(home, '.local', 'bin', 'claude.exe');
    try {
      if (path.isAbsolute(binary) && path.basename(binary).toLowerCase() === 'claude.exe') {
        const entryPath = fs.realpathSync.native(binary);
        if (fs.statSync(entryPath).isFile() && path.basename(entryPath).toLowerCase() === 'claude.exe') {
          return { ok: true, kind: 'exe', cmd: entryPath, baseArgs: [], packageDir: path.dirname(entryPath), version: '', entryPath };
        }
      }
    } catch { /* No standalone installation. Check the npm bin next. */ }
    if (explicit !== undefined) return { ok: false, reason: 'entry-missing', detail: '未找到指定的 Claude 可执行文件' };
  }
  return resolveEntry({ pkgName: PKG, binName: BIN, env });
}

function brief(value, max = 400) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  if (!s) return '';
  return s.length > max ? s.slice(0, max) + '…' : s;
}

export function createClaudeAdapter({ env = process.env, externalRuntime } = {}) {
  let cache = null;

  function detect() {
    if (cache) return cache;
    const entry = resolveClaude(env);
    if (!entry.ok) {
      cache = {
        id: 'claude',
        name: 'Claude Code',
        description: 'Anthropic Claude Code CLI',
        available: false,
        version: entry.version || '',
        reason: entry.reason,
        detail: entry.detail,
        entry: null,
        capabilities: { streaming: false, cancellation: true, resume: false, toolEvents: false, sessionLinking: false },
        notes: entry.reason === 'entry-missing' ? ['安装不完整：包在但可执行入口缺失，重装 @anthropic-ai/claude-code 即可恢复'] : [],
      };
      return cache;
    }
    cache = {
      id: 'claude',
      name: 'Claude Code',
      description: 'Anthropic Claude Code CLI',
      available: true,
      version: entry.version,
      reason: '',
      detail: '',
      entry,
      /* P7：claude 的 stream-json 事件里带 `session_id`，所以这次运行**能被关联**
       * 到一个会话。注意它只是「能报回来」，我们并不能指定一个 id 给它 ——
       * 所以调度器传进来的期望 id 会被忽略，实际记下的是 claude 自己报的那个。
       * 事件里没有这个字段时降级成 null，不伪造（规格 §16 的 C 情形）。 */
      capabilities: { streaming: true, cancellation: true, resume: false, toolEvents: true, sessionLinking: true },
      notes: [],
    };
    return cache;
  }

  function buildArgs({ prompt, model }) {
    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
      '--no-session-persistence',
    ];
    if (model) args.push('--model', model);
    args.push('--', prompt);
    return args;
  }

  async function start({ prompt, cwd, signal = null, onEvent = () => {}, timeoutMs = DEFAULT_TIMEOUT_MS, maxStdoutBytes = DEFAULT_MAX_STDOUT, model = null }) {
    const info = detect();
    if (!info.available) {
      return { success: false, exitCode: null, summary: '', error: `${info.name} 不可用：${info.detail}`, rawResult: null, toolCalls: 0, truncated: false, timedOut: false, cancelled: false };
    }

    let summary = '';
    let errorMessage = '';
    let sessionId = '';
    let toolCalls = 0;
    let events = 0;
    const unknown = [];

    const handleLine = (line) => {
      let evt;
      try {
        evt = JSON.parse(line);
      } catch {
        onEvent({ type: 'agent_output', data: { text: line, raw: true } });
        return;
      }
      events++;
      const type = String(evt.type || '');

      if (evt.session_id) sessionId = String(evt.session_id);
      if (type === 'result') {
        if (evt.is_error) {
          errorMessage = brief(evt.result || evt.error || '执行失败');
          onEvent({ type: 'agent_output', data: { text: errorMessage, level: 'error' } });
        } else if (typeof evt.result === 'string' && evt.result) {
          summary = brief(evt.result, 8000);
          onEvent({ type: 'agent_output', data: { text: summary } });
        }
        return;
      }
      if (type === 'assistant') {
        const content = evt.message && evt.message.content;
        const parts = Array.isArray(content) ? content : [];
        for (const part of parts) {
          if (part && part.type === 'text' && part.text) {
            summary = brief(part.text, 8000);
            onEvent({ type: 'agent_output', data: { text: part.text } });
          } else if (part && part.type === 'tool_use') {
            toolCalls++;
            onEvent({ type: 'agent_tool', data: { phase: 'start', toolName: String(part.name || ''), detail: brief(part.input, 200) } });
          }
        }
        return;
      }
      if (type === 'user') {
        // 工具结果回灌：只记数量，不把结果正文塞进 Timeline（可能很大）
        const content = evt.message && evt.message.content;
        if (Array.isArray(content)) {
          for (const part of content) {
            if (part && part.type === 'tool_result') {
              onEvent({ type: 'agent_tool', data: { phase: 'end', toolName: String(part.tool_use_id || 'tool'), isError: Boolean(part.is_error) } });
            }
          }
        }
        return;
      }
      unknown.push(type || '(无 type)');
      onEvent({ type: 'agent_output', data: { text: brief(evt, 500), raw: true } });
    };

    const result = await runCli({
      entry: info.entry,
      args: buildArgs({ prompt, model }),
      cwd,
      inheritEnv: false,
      env: nativeAgentEnv(env),
      timeoutMs,
      maxStdoutBytes,
      signal,
      onLine: handleLine,
    });

    const success = result.ok && !errorMessage && events > 0;
    let error = '';
    if (result.timedOut) error = result.error || '超时';
    else if (result.cancelled) error = '已取消';
    else if (result.spawnFailed) error = result.error || '无法启动';
    else if (errorMessage) error = errorMessage;
    else if (result.exitCode !== 0) error = `退出码 ${result.exitCode}${result.stderr ? '：' + result.stderr.slice(0, 300) : ''}`;
    else if (events === 0) error = '没有收到任何事件';

    return {
      success,
      exitCode: result.exitCode,
      summary,
      error,
      /* P7：把观察到的会话 id 提到顶层，调度器只认这一个字段（不再去翻 rawResult）。 */
      sessionId,
      rawResult: { events, toolCalls, sessionId, unknownTypes: [...new Set(unknown)].slice(0, 10), stdoutBytes: result.stdoutBytes, stderr: result.stderr.slice(0, 4000) },
      toolCalls,
      truncated: result.truncated,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
    };
  }

  return {
    id: 'claude',
    name: 'Claude Code',
    description: 'Anthropic Claude Code CLI（-p --output-format stream-json）',
    detect,
    invalidateDetection() { cache = null; },
    start,
    createInteractive: options => createAdapterInteractive('claude', options, externalRuntime),
    probeConfiguration: probeClaudeConfiguration,
    _buildArgs: buildArgs,
  };
}
