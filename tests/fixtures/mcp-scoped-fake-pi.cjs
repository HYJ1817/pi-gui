// tests/fixtures/mcp-scoped-fake-pi.cjs
// scoped-MCP 回归套件专用假 Pi：复制进隔离的假包后替代真实 cli 入口。
//
// 它做三件事：
//   1. 任何调用都把 argv 追加进 PI_FAKE_PI_TRACE（JSONL）—— 测试据此判定
//      login/logout/remove 这些 CLI 动作到底有没有被真正 spawn；
//   2. RPC 模式实现会话启动所需的最小协议（会话文件 v3 头、扩展加载、
//      get_state / get_messages / abort），让 Runtime 会话真正活起来 ——
//      F1 的 liveCount 守卫只有会话真的存活才有意义；
//   3. 其余 CLI 动作（mcp login/logout/remove …）安静退出 0，不碰网络、
//      不读模型、不写任何凭据文件。
//
// 不实现 model / prompt 能力：这套件只关心 MCP 作用域链，不生成任何内容。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const readline = require('node:readline');

if (process.env.PI_FAKE_PI_TRACE) {
  try { fs.appendFileSync(process.env.PI_FAKE_PI_TRACE, JSON.stringify({ argv: process.argv.slice(2) }) + '\n'); } catch { /* 追踪失败不影响行为 */ }
}
if (process.argv.includes('--version')) { console.log('1.6.0'); process.exit(0); }
if (!process.argv.includes('--mode')) process.exit(0);

const cwd = process.cwd();
const native = randomUUID();
const dir = path.join(process.env.PI_CODING_AGENT_DIR, 'sessions', '--' + cwd.replace(/[\\/:]/g, '-') + '--');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '_' + native + '.jsonl');
fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: native, cwd, timestamp: new Date().toISOString() }) + '\n');
let streaming = false;
const hooks = new Map();
const tools = new Map();
const ctx = { cwd, sessionManager: { getSessionId: () => native, getLeafId: () => null, getBranch: () => [] } };
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const response = (c, data = {}) => send({ type: 'response', id: c.id, command: c.type, success: true, data });
const api = {
  on(type, fn) { const handlers = hooks.get(type) || []; handlers.push(fn); hooks.set(type, handlers); },
  registerTool(tool) { tools.set(tool.name, tool); },
  getAllTools: () => [],
};
const notify = async (type, event = {}) => { for (const fn of hooks.get(type) || []) await fn(event, ctx); };
const ready = (async () => {
  for (let i = 0; i < process.argv.length - 1; i++) {
    if (process.argv[i] !== '--extension' || !/pi-gui-[a-z-]+[\\/]/.test(process.argv[i + 1])) continue;
    try {
      const extension = await import(pathToFileURL(process.argv[++i]).href);
      extension.default(api);
    } catch { /* 单个扩展加载失败不影响会话存活判定 */ }
  }
  await notify('session_start');
})().catch(() => {});
readline.createInterface({ input: process.stdin }).on('line', line => { void (async () => {
  await ready;
  let c;
  try { c = JSON.parse(line); } catch { return; }
  if (c.type === 'get_state') return response(c, { sessionId: native, sessionFile: file, isStreaming: streaming, isCompacting: false });
  if (c.type === 'get_messages') return response(c, { messages: [] });
  if (c.type === 'get_entries') return response(c, { entries: [], leafId: null });
  if (c.type === 'get_available_models') return response(c, { models: [] });
  if (c.type === 'get_commands') return response(c, { commands: [] });
  if (c.type === 'abort') { streaming = false; send({ type: 'agent_settled', aborted: true }); return response(c); }
  // prompt 等其余命令在这个套件里不该出现；出现即失败，让测试红而不是沉默。
  if (c.type === 'prompt' || c.type === 'steer' || c.type === 'follow_up')
    return send({ type: 'response', id: c.id, command: c.type, success: false, error: 'mcp-scoped fixture does not generate' });
  response(c);
})().catch(() => {}) });
