// OpenCode batch jobs remain detection-only. Isolated chat has a separate
// one-shot JSON driver, with its own pinned installation and startup grant.
import { resolveEntry } from './cli.js';
import { createAdapterInteractive } from './interactive-adapter.js';

/** opencode 的 npm 包名有几个候选，逐个试。 */
const CANDIDATES = [
  { pkgName: 'opencode-ai', binName: 'opencode' },
  { pkgName: 'opencode', binName: 'opencode' },
];

export function createOpencodeAdapter({ env = process.env, externalRuntime } = {}) {
  let cache = null;

  function detect() {
    if (cache) return cache;
    let last = null;
    for (const c of CANDIDATES) {
      const entry = resolveEntry({ ...c, env });
      if (entry.ok || entry.reason === 'entry-missing') {
        last = { entry, cand: c };
        break;
      }
      last = last || { entry, cand: c };
    }
    const entry = last ? last.entry : { ok: false, reason: 'not-installed', detail: '找不到 opencode 包' };

    if (!entry.ok) {
      cache = {
        id: 'opencode',
        name: 'OpenCode',
        description: 'OpenCode CLI',
        available: false,
        version: entry.version || '',
        reason: entry.reason,
        detail: entry.detail,
        entry: null,
        capabilities: { streaming: false, cancellation: true, resume: false, toolEvents: false, sessionLinking: false },
        notes: ['批处理暂不可用'],
      };
      return cache;
    }
    cache = {
      id: 'opencode',
      name: 'OpenCode',
      description: 'OpenCode CLI',
      available: false, // 包在，但调用方式未适配 —— 不假装能跑
      version: entry.version,
      reason: 'not-adapted',
      detail: `检测到 opencode@${entry.version}，但本适配器尚未适配它的非交互调用方式`,
      entry: null,
      capabilities: { streaming: false, cancellation: true, resume: false, toolEvents: false, sessionLinking: false },
      notes: ['批处理暂不可用，独立对话请在聊天内检测'],
    };
    return cache;
  }

  async function start() {
    const info = detect();
    return {
      success: false,
      exitCode: null,
      summary: '',
      error: `${info.name} 不可用：${info.detail}`,
      rawResult: null,
      toolCalls: 0,
      truncated: false,
      timedOut: false,
      cancelled: false,
    };
  }

  return { id: 'opencode', name: 'OpenCode',
    invalidateDetection() { cache = null; },
    createInteractive: options => createAdapterInteractive('opencode', options, externalRuntime),
    description: 'OpenCode CLI（批处理仅探测）', detect, start };
}
