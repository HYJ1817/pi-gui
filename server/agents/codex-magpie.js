import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { MAGPIE_MODELS } from '../../lib/agent-versions.js';
import { fault } from './codex-stdio.js';

const gateway = 'http://127.0.0.1:3425/v1';
function check(ok, code = 'binding_mismatch') { if (!ok) throw fault(code); }

export function relayHistory(turns) {
  return turns.flatMap(turn => {
    check(turn.messages[0]?.role === 'user' &&
      turn.messages.slice(1).every(m => m.role === 'assistant'), 'history_mismatch');
    // Keep native IDs and interrupted turns in the verified local timeline.
    // Only completed exchanges may be resent as model context.
    if (turn.status === 'interrupted' || turn.status === 'failed') return [];
    check(turn.status === 'completed' && turn.messages.length > 1, 'history_mismatch');
    return turn.messages.map(({ role, text }) => ({ role, content: text }));
  });
}

export const relayLimit = 512 * 1024;
export function relayBody(model, history, text) {
  const input = [...history, { role: 'user', content: text }];
  return JSON.stringify({ model, input, stream: true, store: false });
}

async function bounded(stream, limit) {
  const chunks = [];
  for await (const chunk of stream) {
    limit -= chunk.length;
    check(limit >= 0, 'input_limit');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

// Allow the same bounded, public loopback catalog to qualify an isolated Pi
// route even when a Codex profile is unavailable.
export async function readMagpieCatalog(signal = AbortSignal.timeout(5000)) {
  const result = await fetch(gateway + '/models', { redirect: 'error', signal });
  check(result.ok, 'models_unavailable');
  const { data } = JSON.parse(await bounded(result.body, 1024 * 1024));
  check(Array.isArray(data), 'catalog_incomplete');
  const models = MAGPIE_MODELS.filter(id => data.filter(m => m?.id === id).length === 1);
  check(models.length, 'models_unavailable');
  return models.map(id => ({ id, name: id }));
}

// Codex includes session metadata, project instructions and built-in tools in
// native requests. Only the approved conversation crosses this local boundary.
// No copy or import of a signed-in home, provider headers or upstream secrets.
export async function openMagpie(guard) {
  const token = randomUUID(), lifetime = new AbortController();
  let pending, history = [], closing;
  const supports = model => MAGPIE_MODELS.includes(model);
  async function catalog() {
    guard('models');
    return readMagpieCatalog(AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]));
  }
  function restore(turns) { history = relayHistory(turns); }
  function admit(model, text) {
    check(!pending && supports(model) && !lifetime.signal.aborted);
    const body = relayBody(model, history, text);
    check(Buffer.byteLength(body) <= relayLimit, 'input_limit');
    pending = { model, text, body };
  }
  async function handle(req, res) {
    check(req.method === 'POST' && req.url === '/v1/responses' && !req.headers.origin &&
      req.headers.authorization === 'Bearer ' + token && pending);
    const work = pending;
    const body = JSON.parse(await bounded(req, 2 * 1024 * 1024));
    const user = body.input?.findLast(m => m.role === 'user');
    check(pending === work && body.model === work.model &&
      user?.content?.some(part => part.type === 'input_text' && part.text === work.text));
    pending = null;
    guard('current');
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    const upstream = await fetch(gateway + '/responses', {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: work.body,
      signal: AbortSignal.any([lifetime.signal, abort.signal, AbortSignal.timeout(150000)]),
    });
    check(upstream.ok && upstream.headers.get('content-type')?.startsWith('text/event-stream'));
    const raw = await bounded(upstream.body, 4 * 1024 * 1024);
    const events = raw.split(/\r?\n/).filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    const final = events.at(-1)?.response;
    check(events.at(-1)?.type === 'response.completed' && final?.model === work.model &&
      final.status === 'completed' && Array.isArray(final.output));
    const messages = final.output.filter(item => item.type !== 'reasoning');
    check(messages.length === 1 && messages[0].type === 'message' && messages[0].role === 'assistant'
      && messages[0].content.every(p => p.type === 'output_text' && typeof p.text === 'string'));
    const text = messages[0].content.map(p => p.text).join('');
    check(text.trim() && Buffer.byteLength(text) <= 32768);
    guard('current');
    // Publish only the verified final assistant text. Never pass through a
    // tool call, reasoning, provider ID, response header or arbitrary SSE field.
    const item = { type: 'message', role: 'assistant', id: 'msg_' + randomUUID(), status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }] };
    const response = { id: 'resp_' + randomUUID(), model: work.model, object: 'response' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const event = (type, fields) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    event('response.created', { response: { ...response, status: 'in_progress', output: [] } });
    event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
    event('response.output_text.delta', { output_index: 0, content_index: 0, item_id: item.id, delta: text });
    event('response.output_item.done', { output_index: 0, item });
    event('response.completed', { response: { ...response, status: 'completed', output: [item] } });
    res.end();
    history = [...history, { role: 'user', content: work.text }, { role: 'assistant', content: text }];
  }
  const server = http.createServer({ requestTimeout: 10000 }, (req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const args = ['model_provider="magpie"', 'model_providers.magpie.name="Magpie"',
    'model_providers.magpie.base_url="' + url + '"', 'model_providers.magpie.wire_api="responses"',
    'model_providers.magpie.env_key="PI_GUI_LOCAL_REVIEW"', 'model_providers.magpie.requires_openai_auth=false',
    'model_providers.magpie.request_max_retries=0', 'model_providers.magpie.stream_max_retries=0',
    'features.plugins=false', 'features.hooks=false', 'features.in_app_browser=false',
    'features.external_agent_memory_import=false'].flatMap(setting => ['-c', setting]);
  function close() {
    closing ??= new Promise(resolve => {
      lifetime.abort();
      pending = null;
      server.close(resolve);
      server.closeAllConnections();
    });
    return closing;
  }
  return { args, env: { PI_GUI_LOCAL_REVIEW: token }, supports, catalog, admit, restore, close };
}
