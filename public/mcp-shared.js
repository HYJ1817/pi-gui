import { createIcon } from './ui/icons.js';
import { noteUnknownEnum } from './schema-drift.js';
/* MCP 管理页与市场页共用的展示层工具。
 *
 * 这个模块只做三件事：把后端的安全投影翻译成人能读的状态、生成静态图标、
 * 提供不依赖 innerHTML 的 DOM 小工具。它不 fetch、不缓存服务端状态，
 * 也不把任何上游字符串直接塞进 DOM。
 */

/* 服务端还会拒绝 `__proto__` 等保留键；前端提前用同一条判据，
 * 避免用户填完表单才在请求里拿到 bad-name。 */
export const MCP_NAME_RE = /^(?!__proto__$|prototype$|constructor$)[A-Za-z0-9_-]{1,64}$/;

/* 运行时状态闭集（与 Pi 的 ServerState 对齐）。后端已经把未知值折成
 * `unknown`；这里仍保留兜底，未知值不原样显示。 */
const RUNTIME_LABELS = {
  connected: '已连接',
  connecting: '连接中…',
  'needs-auth': '需要授权',
  disconnected: '已断开',
  failed: '连接失败',
  closed: '已关闭',
  disabled: '已停用',
  unknown: '状态未知',
};

/** 闭集外的运行状态显示「状态未知」，同时记一条 schema 漂移（只记来源 / 字段 / 类型，不记值）。
 *  这条上报原在旧「Skills 与扩展 › MCP」标签里，标签移除后由管理页承接。 */
export function runtimeLabel(state) {
  if (Object.hasOwn(RUNTIME_LABELS, state)) return RUNTIME_LABELS[state];
  if (state) noteUnknownEnum('mcp-runtime', 'server.state', state);
  return '状态未知';
}

export function scopeLabel(scope) {
  if (scope === 'project') return '项目';
  if (scope === 'user') return '全局';
  if (scope === 'extension') return '扩展注册';
  return '未知';
}

export function transportLabel(server) {
  if (!server) return '未知';
  if (server.transportType === 'http') return 'HTTP';
  if (server.transportType === 'stdio') return 'stdio';
  if (server.transportType === 'inherited') return '继承全局';
  return '未知';
}

export function relativeTime(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '';
  const delta = Math.max(0, Date.now() - then);
  if (delta < 60_000) return '刚刚';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  try {
    return new Date(then).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return '';
  }
}

/* ---------- DOM ---------- */

export function node(tag, className = '', text = '') {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== '' && text !== null && text !== undefined) n.textContent = String(text);
  return n;
}

export function button(className, text, { label = '', title = '', type = 'button' } = {}) {
  const b = node('button', className, text);
  b.type = type;
  if (label) b.setAttribute('aria-label', label);
  if (title) b.title = title;
  return b;
}

export function badge(text, tone = '') {
  return node('span', 'mcp-badge' + (tone ? ` is-${tone}` : ''), text);
}

export function statusDot(tone = 'dim') {
  const dot = node('span', `mcp-status-dot is-${tone}`);
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

const MCP_ICONS = 'server globe folder search plus market scan refresh edit trash test key info warning check close chevron external clock list terminal box lock'.split(' ');

export function icon(name, className = 'mcp-icon') {
  const span = document.createElement('span');
  span.className = className;
  span.setAttribute('aria-hidden', 'true');
  span.append(createIcon(name === 'chevron' ? 'chevronRight' : name, { fallback: 'server' }));
  return span;
}

/** 静态图标名是否受支持（给测试用，避免拼错时静默退回 server）。 */
export function iconNames() {
  return [...MCP_ICONS];
}

/* ---------- 状态推导 ---------- */

/** 在运行时报告里找一台 server。不能用同名的其他范围或范围不明的行代答。 */
export function runtimeServerFor(runtime, name, scope) {
  if (!runtime || !Array.isArray(runtime.servers)) return null;
  return runtime.servers.find(s => s && s.name === name
    && (s.scope === scope || scope === 'user' && s.scope === 'global')) || null;
}

/** 只根据稳定的动作码定位失败阶段，不能从 Pi 的人类文本推测原因。 */
export function runtimeFailureHint(result) {
  if (!result || result.network) return '本地请求未完成，请确认 Pi GUI 后端可用后重试。';
  switch (result.code) {
    case 'workspace-stale': return '工作区或 Pi 已切换，请在当前项目重新测试。';
    case 'no-proven-entry': return '无法确认当前 Pi 的入口，请先检查 Pi 运行状态。';
    case 'no-runner': case 'not-wired': return '本地执行器不可用，请检查 Pi 运行环境。';
    case 'spawn-failed': return '未能启动 Pi 连接检查，请确认 Pi 可用后重试。';
    case 'list-timeout': return '等待 pi mcp list 返回超时，请稍后重试。';
    case 'bad-json': case 'bad-shape': return '无法解析 Pi 的服务列表，请核对 Pi 版本。';
    case 'pi-error': return 'pi mcp list 执行失败，请检查 Pi 运行状态后重试。';
    case 'config-changed': return '配置已经变化，请重新测试。';
    case 'not-configured': return '当前范围的配置已不存在，请刷新列表。';
    case 'not-loaded': return '列表未返回此范围的服务，请核对配置与启用状态。';
    default: return '未取得有效的 Pi 服务列表，请重试。';
  }
}

function listDiagnostic(exitCode) {
  return Number.isSafeInteger(exitCode)
    ? `pi mcp list 退出码 ${exitCode}（不是单个服务的退出码）。` : '';
}

const STDIO_HINTS = {
  'module-missing': 'stderr 提示找不到模块，请检查启动路径和依赖。',
  permission: 'stderr 提示权限不足，请检查执行和文件访问权限。',
  'file-missing': 'stderr 提示找不到文件或目录，请检查启动路径。',
  'address-in-use': 'stderr 提示地址已占用，请检查端口配置。',
  stderr: '连接已关闭，stderr 输出见详情。',
  closed: '连接已关闭，服务没有 stderr 输出。',
};

/* Pi 的 list 报告没有服务退出码：行内只说明列表进程的退出码，并指向能取得
 * 服务退出码的「诊断启动」。stderr 原文（已脱敏）在详情里显示。
 * 返回 { text, modal }：详情窗口里 stderr 输出和「诊断启动」按钮都在状态下方，
 * 那里用 modal 这句，不再叫人“去详情”。 */
function connectionHint(server, entry, listExitCode) {
  const list = listDiagnostic(listExitCode);
  const same = text => ({ text, modal: text });
  if (server.transportType === 'http') return same(list + '请在“编辑”中核对服务地址和访问配置后重试。');
  if (server.transportType !== 'stdio') return same(list + '请核对该服务的配置后重试。');
  const hint = entry.stdioHint;
  if (!Object.hasOwn(STDIO_HINTS, hint)) return same(list + '请在“编辑”中核对启动命令、参数和本地依赖后重试。');
  const exit = Number.isSafeInteger(listExitCode) ? `pi mcp list 退出码 ${listExitCode}。` : '';
  return {
    text: STDIO_HINTS[hint] + exit + '服务退出码可在详情中“诊断启动”查看。',
    modal: (hint === 'stderr' ? '连接已关闭，stderr 输出见下方。' : STDIO_HINTS[hint])
      + exit + '服务退出码可点下方“诊断启动”查看。',
  };
}

/** 后端已脱敏的错误显示面；形状不对就当没有。 */
export function errorDetailOf(entry) {
  const d = entry && entry.errorDetail;
  return d && typeof d === 'object' && typeof d.text === 'string' && d.text
    ? { text: d.text, truncated: d.truncated === true } : null;
}

const DIAGNOSE_REFUSALS = {
  busy: '另一项诊断启动还在进行，请稍后重试。',
  'stale-config': '配置在打开详情后发生了变化，请关闭详情、刷新后重试。',
  'missing-revision': '配置版本未知，请关闭详情、刷新后重试。',
  'project-untrusted': '项目未信任，不能启动项目配置中的命令。',
  'no-project': '当前没有打开项目。',
  'not-stdio': '只有本地命令（stdio）服务可以诊断启动。',
  'not-found': '当前范围的配置里没有这台服务，请刷新列表。',
  'invalid-config': 'Pi 不会加载这条配置，请先修正配置。',
  'config-unreadable': '读不到 mcp.json，请检查文件后重试。',
  coordinating: '子任务仍在使用工作区，请先停止并确认清理。',
  'workspace-stale': '工作区已切换，请在当前项目重新诊断。',
  'workspace-busy': '工作区正在回退，请稍后重试。',
  'not-available': 'Pi GUI 正在退出。',
};

/**
 * 诊断启动结果 → 展示文字。只按后端的闭集字段推导，不显示后端没给的东西。
 * @returns {{tone: string, label: string, detail: string, stderr: object|null, stdout: object|null}}
 */
export function diagnosisView(result) {
  const out = (tone, label, detail = '') => ({
    tone, label, detail,
    stderr: errorDetailOf({ errorDetail: result?.stderr }),
    stdout: errorDetailOf({ errorDetail: result?.stdout }),
  });
  if (!result || result.network) return out('warn', '诊断未完成', '本地请求未完成，请确认 Pi GUI 后端可用后重试。');
  if (result.ok !== true) {
    if (result.code === 'command-value') {
      const key = typeof result.key === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(result.key) ? `环境变量 ${result.key} ` : '有环境变量';
      return out('warn', '未运行诊断', `${key}使用 !命令 取值，诊断启动不会执行这类命令。请在终端运行 pi，用 /mcp 查看完整错误。`);
    }
    return out('warn', '未运行诊断', Object.hasOwn(DIAGNOSE_REFUSALS, result.code) ? DIAGNOSE_REFUSALS[result.code] : '诊断启动未完成，请重试。');
  }
  const secs = Number.isFinite(result.elapsedMs) ? `${(result.elapsedMs / 1000).toFixed(1)} 秒` : '';
  const waitSecs = Number.isFinite(result.waitMs) ? `${Math.round(result.waitMs / 1000)} 秒` : '观察时间';
  if (result.outcome === 'exited') {
    if (result.signal) return out('err', `进程被信号 ${result.signal} 结束`, secs ? `启动后 ${secs}结束。` : '');
    if (result.exitCode === 0) {
      return out('warn', '进程退出，退出码 0', `${secs ? `启动后 ${secs}` : ''}正常退出，没有等待 Pi 的 MCP 握手，所以 Pi 无法连接。`);
    }
    if (Number.isSafeInteger(result.exitCode)) {
      return out('err', `进程退出，退出码 ${result.exitCode}`, secs ? `启动后 ${secs}退出。` : '');
    }
    return out('err', '进程已退出', '没有拿到退出码。');
  }
  if (result.outcome === 'running') {
    return result.stopped
      ? out('ok', `${waitSecs}内没有退出`, '启动阶段没有出错，诊断进程已结束。连接失败可能发生在 MCP 握手阶段，请对照上面 Pi 报告的错误。')
      : out('warn', '未能确认诊断进程已结束', '请在任务管理器中检查这条命令启动的进程。');
  }
  if (result.outcome === 'not-started') {
    switch (result.startError) {
      case 'not-found': return out('err', '未能启动：找不到命令', '请确认命令已安装并在 PATH 中，或在“编辑”中填写完整路径。');
      case 'permission': return out('err', '未能启动：没有执行权限', '请检查命令文件的执行权限。');
      case 'cwd-missing': return out('err', '未能启动：工作目录不存在', '请在“编辑”中检查 cwd。');
      case 'invalid-args': return out('err', '未能启动：参数含有换行', '经 cmd.exe 启动时参数不能包含换行，请在“编辑”中修改参数。');
      case 'env-missing': {
        const names = Array.isArray(result.missingEnv)
          ? result.missingEnv.filter((n) => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(n)).slice(0, 10) : [];
        return out('err', '未能启动：缺少环境变量',
          `${names.length ? names.join('、') : '配置引用的环境变量'} 没有设置。Pi 启动这台服务时同样会失败。`);
      }
      default: return out('err', '未能启动', '请检查启动命令后重试。');
    }
  }
  return out('warn', '诊断结果无法识别', '请重试。');
}

/** 独立测试只回答所点的那行；不把未查询到、查询失败或会话加载当成连接失败。 */
export function connectionTestStatus(server, result, context) {
  const unknown = detail => ({ tone: 'warn', label: '连接状态未知', detail, state: 'unknown' });
  const config = serverStatus(server, null, context);
  if (config.state !== 'untested') return config;
  const entry = runtimeServerFor({ servers: [result?.server] }, server.name, server.scope);
  if (!entry) return unknown(result?.server ? '测试结果与所选服务或范围不符，请刷新后重试。'
    : runtimeFailureHint(result) + listDiagnostic(result?.listExitCode));
  const state = entry.state;
  if (result.state && result.state !== state) return unknown('测试结果不一致，请重新测试。');
  if (result.connected === true && result.ok === true && state === 'connected') {
    const count = Number.isSafeInteger(entry.tools) && entry.tools >= 0 ? `${entry.tools} 个工具。` : '';
    return { tone: 'ok', label: '已连接', detail: count + '连接来自独立的 pi mcp list，不代表会话已加载。', state };
  }
  if (result.connected === false && (state === 'failed' || state === 'error')) {
    const hint = connectionHint(server, entry, result.listExitCode);
    return { tone: 'err', label: '连接失败', detail: hint.text, modalDetail: hint.modal, state: 'failed' };
  }
  if ((result.connected === false && ['needs-auth', 'disabled', 'disconnected'].includes(state))
      || (result.connected == null && ['closed', 'connecting'].includes(state))) {
    const { tone, label, detail } = serverStatus(server, { ok: true, servers: [entry] }, context);
    return { tone, label, detail, state };
  }
  return unknown(state === 'unknown' && result.code === 'state-unknown'
    ? 'Pi 未给出可确认的状态，请稍后重新测试。' : runtimeFailureHint(result));
}

/**
 * 把「配置事实 + 运行时事实 + 信任事实」合成一个展示状态。
 *
 * 绝不合流：
 *   configured → 文件里写了（summary 一定为真）
 *   connected  → 只有 runtime state === 'connected' 才是
 *   loaded     → 本界面拿不到 Agent 会话的加载状态，永远单独说明
 *
 * 原生层的全局状态（replaced / disabled / unsupported）属于整页事实：
 * 页面只在页头或一条横幅里说一次。这里不再把它复制到每一行 ——
 * `replaced` 尤其不是错误，server 仍按运行时事实显示。
 */
export function serverStatus(server, runtime, { trust, nativeState = null } = {}) {
  if (!server || typeof server !== 'object') {
    return { tone: 'dim', label: '状态未知', detail: '', state: 'unknown' };
  }
  const eff = server.effective || {};
  if (server.scope === 'project' && trust !== true) {
    return {
      tone: 'warn',
      label: trust === false ? '项目未信任' : '信任未知 · 未生效',
      detail: 'Pi 在非交互模式下不会读取未信任项目的 .pi/mcp.json',
      state: 'untrusted',
    };
  }
  if (server.scope === 'user' && eff.reason === 'overridden') {
    return {
      tone: 'dim',
      label: '已被项目覆盖',
      detail: '项目里有同名条目，当前项目内使用项目那份配置',
      state: 'overridden',
    };
  }
  if (server.enabled === false) {
    return { tone: 'dim', label: '已停用', detail: '配置仍在，Pi 不会加载它', state: 'disabled' };
  }
  /* 原生层整体不可用时，每一行都显示同一条原因只是重复。页头/横幅已经
   * 说明「这里的配置不会被加载」，这里只给一个安静的结果标记。 */
  if (nativeState === 'disabled' || nativeState === 'unsupported') {
    return { tone: 'dim', label: '未生效', detail: '', state: nativeState };
  }
  if (!runtime) {
    return { tone: 'dim', label: '未测试', detail: '连接状态未知；点「测试连接」或「刷新状态」', state: 'untested' };
  }
  if (runtime.ok === false) {
    /* 整次刷新失败是页面级事实（页顶一条横幅带原因）；逐行再写“刷新失败”
     * 只是把同一条错误复制 N 遍。行内只保留“这台的连接状态未验证”。 */
    return { tone: 'dim', label: '未验证', detail: '', state: 'refresh-failed' };
  }
  const entry = runtimeServerFor(runtime, server.name, server.scope);
  if (!entry) {
    return {
      tone: 'warn',
      label: '未列出',
      detail: '本次 pi mcp list 未返回此范围的服务，连接状态未知',
      state: 'not-loaded',
    };
  }
  const state = entry.state || 'unknown';
  if (state === 'connected') {
    const count = typeof entry.toolCount === 'number'
      ? entry.toolCount
      : Array.isArray(entry.tools) ? entry.tools.length : null;
    const tools = count === null ? '工具数未知' : `${count} 个工具`;
    return { tone: 'ok', label: '已连接', detail: tools, state, entry };
  }
  if (state === 'connecting') {
    return { tone: 'run', label: '连接中…', detail: 'pi 正在启动或握手', state, entry };
  }
  if (state === 'needs-auth') {
    return { tone: 'warn', label: '需要授权', detail: '需要完成 OAuth 登录后才会连接', state, entry };
  }
  if (state === 'failed') {
    const hint = connectionHint(server, entry, runtime.exitCode);
    return { tone: 'err', label: '连接失败', detail: hint.text, modalDetail: hint.modal, state, entry };
  }
  if (state === 'disabled') {
    return { tone: 'dim', label: '已停用', detail: '运行时没有启动它', state, entry };
  }
  if (state === 'closed' || state === 'disconnected') {
    return { tone: 'err', label: runtimeLabel(state), detail: '当前没有活动连接，请重新测试。', state, entry };
  }
  // 闭集外的值经 runtimeLabel：仍显示「状态未知」，同时留一条漂移记录（不回显上游原文）。
  return { tone: 'dim', label: runtimeLabel(state), detail: '', state, entry };
}
