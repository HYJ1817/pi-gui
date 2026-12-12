/* MCP 与技能市场共用的线路判定和直连参数。只询问注入的代理桥；
 * URL 准入、DNS 校验、错误投影及请求生命周期由各市场负责。 */
import net from 'node:net';
import { hostnameOf } from '../lib/market-network-policy.cjs';
import { hasSystemProxyCapability } from './system-network-agent.js';

/* 市场只允许 HTTPS。不同工具对 HTTP_PROXY / HTTPS_PROXY 的语义并不完全
 * 一致；为避免“环境里有代理、系统却 DIRECT”时静默直连，任一代理变量都
 * 视为代理意图，必须由代理桥确认 proxied。NO_PROXY 是唯一明确的排除。 */
const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'];

export function noProxyMatches(host, port, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    if (entry === '*') return true;
    let entryHost = entry;
    let entryPort = '';
    const bracket = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
    if (bracket) {
      entryHost = bracket[1];
      entryPort = bracket[2] || '';
    } else {
      const plain = /^([^:]+)(?::(\d+))?$/.exec(entry);
      if (plain) {
        entryHost = plain[1];
        entryPort = plain[2] || '';
      }
    }
    if (entryPort && entryPort !== String(port || '443')) continue;
    entryHost = entryHost.replace(/^\*?\./, '').toLowerCase();
    if (!entryHost) continue;
    if (h === entryHost || h.endsWith(`.${entryHost}`)) return true;
  }
  return false;
}

export function proxyEnvKeys(env) {
  const safeEnv = env || {};
  return PROXY_ENV_KEYS.filter((key) => typeof safeEnv[key] === 'string' && safeEnv[key].trim());
}

export function usableNetworkBridge(network) {
  return Boolean(network
    && typeof network.resolveRoute === 'function'
    && typeof network.fetchProxied === 'function');
}

/**
 * 判断这条 URL 会走哪条线路。
 *
 * 优先级（从高到低）：
 *   1. `NO_PROXY` 命中 → 直连（仍走完整地址校验）。
 *   2. 任一环境变量代理（HTTPS_PROXY / https_proxy / ALL_PROXY /
 *      all_proxy / HTTP_PROXY / http_proxy）→ 必须由 Electron 代理桥给出
 *      `proxied`。桥给出 `direct` 或 `unknown` 都拒绝，不能静默绕过环境
 *      变量代理；没有桥则 `unsupported`，也不偷偷直连。市场只允许 HTTPS，
 *      这里保守地把所有代理变量都当作代理意图，避免工具间语义差异造成
 *      静默直连。
 *   3. 没有环境变量代理 → 以 Electron 代理桥的 `resolveProxy` 为准：
 *      `direct` / `proxied` / `unknown`。
 *   4. 没有桥且没有环境变量代理 → 直连（独立后端没有代理配置）。
 *
 * 任何解析超时、异常、非法值都收敛为 `unknown`；调用方必须在发起 DNS
 * 或 HTTP 之前拒绝，不能把 unknown 当成 direct。
 */
export async function resolveMarketRoute(parsed, { network = null, env = process.env } = {}) {
  const host = hostnameOf(parsed);
  const port = parsed.port || '443';
  const safeEnv = env || {};
  if (noProxyMatches(host, port, safeEnv.NO_PROXY || safeEnv.no_proxy)) {
    return { route: 'direct', source: 'no-proxy' };
  }
  const bridge = usableNetworkBridge(network) ? network : null;
  // Main's own compatibility gateway is not a second user proxy intent. Its
  // upstream can legitimately be DIRECT or a PAC bypass for this hostname.
  const internal = Boolean(bridge && safeEnv.PI_GUI_DESKTOP === '1' && hasSystemProxyCapability(safeEnv));
  const envKeys = proxyEnvKeys(safeEnv).filter(key => !internal || safeEnv[key] !== safeEnv.PI_GUI_SYSTEM_PROXY);
  if (!bridge) {
    if (network) {
      return {
        route: 'unsupported',
        source: envKeys.length ? 'env-proxy' : 'system-proxy',
        reason: 'bridge-incomplete',
        ...(envKeys.length ? { proxyKey: envKeys[0] } : {}),
      };
    }
    if (envKeys.length) return { route: 'unsupported', source: 'env-proxy', proxyKey: envKeys[0] };
    return { route: 'direct', source: 'no-proxy-stack' };
  }

  let route = 'unknown';
  let reason = '';
  try {
    route = await bridge.resolveRoute(parsed.toString());
  } catch {
    route = 'unknown';
    reason = 'resolve-failed';
  }
  if (route !== 'direct' && route !== 'proxied') {
    route = 'unknown';
    reason = reason || 'invalid-route';
  }
  if (envKeys.length) {
    if (route === 'proxied') {
      return { route, source: 'system-proxy', proxyKey: envKeys[0] };
    }
    return {
      route: 'unknown',
      source: 'env-proxy',
      reason: route === 'direct' ? 'env-proxy-bypassed' : 'env-proxy-route-unknown',
      proxyKey: envKeys[0],
    };
  }
  return { route, source: 'system-proxy', ...(reason ? { reason } : {}) };
}

function pinnedLookupFor(address, family) {
  const fam = family === 4 || family === 6 ? family : (net.isIPv6(address) ? 6 : 4);
  return (hostname, options, callback) => {
    if (options && options.all) return callback(null, [{ address, family: fam }]);
    return callback(null, address, fam);
  };
}

/** 真实连接参数：hostname 保持原域名（SNI / 证书校验），lookup 只回已校验 IP。 */
export function pinnedRequestOptions(url, address, family, headers = {}, agent = null) {
  const hostname = hostnameOf(url);
  const port = url.port ? Number(url.port) : 443;
  const options = {
    method: 'GET',
    protocol: 'https:',
    hostname,
    port,
    path: `${url.pathname || '/'}${url.search || ''}`,
    headers: { ...headers, host: url.host },
    /* 默认 agent:false：每个市场请求单独建连，不复用别的请求留下的连接。
     * 只有整份 Registry 目录抓取会传入自己的 keep-alive agent（见
     * fetchRegistryCatalog）；它仍走同一条固定 IP / 证书校验路径。 */
    agent: agent || false,
    rejectUnauthorized: true,
    lookup: pinnedLookupFor(address, family),
  };
  /* IP 字面量不能作为 TLS ServerName（Node 会直接拒绝）；此时证书按
   * IP SAN 校验。域名则显式保留 SNI，证书仍按域名校验。 */
  if (!net.isIP(hostname)) options.servername = hostname;
  return options;
}
