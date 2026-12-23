'use strict';
// Deterministic model protocol only. Pi, its extensions, backend and renderer
// remain production implementations. No external model or credentials are used.
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http');
const h = require('./visual-replies-support.cjs');
const html = `<main>
  <p id="submission-status">LOCAL_WIDGET_INITIAL</p>
  <label><input id="done" type="checkbox">Saved checklist</label>
  <label>Note <input id="note"></label>
  <button id="save">Save</button><button id="send">Send</button><output id="receipt"></output>
  <svg id="chart" width="100" height="30"><rect width="70" height="20" fill="var(--chart-1)"></rect></svg>
  <output id="chart-value">3</output>
</main>
<script>
(async () => {
  await pi.ready;
  const done = document.querySelector('#done'), note = document.querySelector('#note');
  const receipt = document.querySelector('#receipt');
  const draw = state => { done.checked = !!state.done; note.value = state.note || ''; };
  draw(pi.state.get());
  pi.state.subscribe(draw);
  done.onchange = () => pi.state.update({ done: done.checked });
  document.querySelector('#save').onclick = async () => {
    try {
      await pi.state.update({ note: note.value });
      receipt.textContent = 'NOTE_SAVED';
    } catch { receipt.textContent = 'SAVE_REJECTED'; }
  };
  let attempts = 0;
  document.querySelector('#send').onclick = async () => {
    const marker = note.value;
    const request = pi.send({ marker }, { summary: 'Local requirement ' + marker });
    receipt.dataset.attempts = String(++attempts);
    try { receipt.textContent = (await request).status; }
    catch { receipt.textContent = 'SEND_REJECTED'; }
  };
  document.documentElement.dataset.fullClientReady = 'true';
})();
</script>`;
async function prepare(world, piBin) {
  if (process.env.PI_GUI_WIDGET_FULL_CLIENT !== '1') throw Error('full_client_opt_in_required');
  if (!piBin || !path.isAbsolute(piBin) || !fs.statSync(piBin).isFile()) throw Error('absolute_pi_bin_required');
  const { createPiLaunch } = await import('../../server/pi-launch.js');
  const launch = createPiLaunch({ piBin, env: h.childEnvironment(world), getCwd: () => path.join(world, 'project-a') });
  const entry = launch.cliEntry();
  if (!entry?.ok || entry.kind !== 'node') throw Error('official_node_entry_required');
  const env = h.childEnvironment(world);
  const requests = [];
  let requestNumber = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => {
      raw += c;
      if (raw.length > 4 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        res.writeHead(400).end();
        return;
      }
      const messages = body.messages || [],
        index = messages.findLastIndex(m => m.role === 'user'),
        last = messages[index];
      const text =
        typeof last?.content === 'string'
          ? last.content
          : (last?.content || [])
              .filter(part => part.type === 'text')
              .map(part => part.text || '')
              .join('\n');
      const label = /LOCAL_[A-Z_]+/.exec(text)?.[0] || 'LOCAL_SUMMARY';
      const fact = { number: ++requestNumber, label, startedAt: Date.now(), tool: false };
      requests.push(fact);
      if (text === 'LOCAL_PROVIDER_ERROR') {
        fact.failed503 = true;
        res
          .writeHead(503, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: { message: 'Synthetic fixture service unavailable', type: 'server_error' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const chunk = (delta, finish_reason = null) =>
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'local-' + fact.number,
              object: 'chat.completion.chunk',
              created: 1,
              model: 'widget-local',
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n'
        );
      const finish = content => {
        if (res.destroyed) return;
        chunk({ content });
        chunk({}, 'stop');
        res.end('data: [DONE]\n\n');
        fact.finishedAt = Date.now();
      };
      const call = (action, args = {}) => {
        fact.tool = true;
        fact.action = action;
        chunk({
          tool_calls: [
            {
              index: 0,
              id: 'local_call_' + fact.number + '|native_' + fact.number,
              type: 'function',
              function: { name: 'html_widget', arguments: JSON.stringify({ action, ...args }) },
            },
          ],
        });
        chunk({}, 'tool_calls');
        res.end('data: [DONE]\n\n');
        fact.finishedAt = Date.now();
      };
      if (!(body.tools || []).some(tool => tool.function?.name === 'html_widget')) {
        fact.summary = true;
        finish('Synthetic context summary. Preserve local widget references and saved checklist state.');
        return;
      }
      const tail = messages.slice(index + 1),
        called = action =>
          tail.some(
            m =>
              m.role === 'assistant' &&
              m.tool_calls?.some(c => {
                try {
                  return JSON.parse(c.function.arguments).action === action;
                } catch {
                  return false;
                }
              })
          );
      const results = tail
        .filter(m => m.role === 'tool')
        .map(m => {
          try {
            return JSON.parse(m.content);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      if (['LOCAL_CHANGE_STATE', 'LOCAL_RESTORE_WIDGET'].includes(text)) {
        if (!called('list')) return call('list');
        const id = results.find(r => Array.isArray(r.widgets))?.widgets?.[0]?.id;
        if (id && !called('state')) return call('state', { id });
        const current = results.find(r => r.widget?.id === id && r.state);
        if (current && text === 'LOCAL_CHANGE_STATE' && !called('change_state')) {
          return call('change_state', { id, expectedRevision: current.state.revision, patch: { done: true } });
        }
        if (current && text === 'LOCAL_RESTORE_WIDGET' && !called('restore')) {
          return call('restore', { id, baseVersion: current.baseVersion, version: current.widget.versions[0].id });
        }
      }
      if (text.includes('LOCAL_HOLD')) {
        chunk({ content: 'LOCAL_HOLD_STREAMING ' });
        fs.writeFileSync(path.join(world, 'local-model-holding'), 'ready');
        const timer = setTimeout(() => finish('LOCAL_HOLD_FINISHED'), 120000);
        res.on('close', () => {
          clearTimeout(timer);
          fact.aborted = !fact.finishedAt;
        });
        return;
      }
      if (text.includes('LOCAL_CREATE_WIDGET') && !called('make')) {
        call('make', {
          title: 'Full Client Requirements',
          height: 220,
          state: { done: false, parameter: 3, note: '' },
          stateSchema: '1',
          html,
        });
        return;
      }
      if (text.includes('LOCAL_OPEN_WIDGET') && !called('list')) {
        call('list');
        return;
      }
      if (text.includes('LOCAL_OPEN_WIDGET') && !called('open')) {
        const widgets = results.find(r => Array.isArray(r.widgets))?.widgets;
        const id = widgets?.[0]?.id;
        if (id) {
          call('open', { id });
          return;
        }
      }
      if (text.startsWith('[pi-gui-widget-submission:v1]') && !called('read')) {
        let value;
        try {
          value = JSON.parse(text.slice(text.indexOf('\n') + 1));
        } catch {}
        if (value) {
          call('read', { id: value.widgetId });
          return;
        }
      }
      if (text.startsWith('[pi-gui-widget-submission:v1]') && !called('write')) {
        let value;
        try {
          value = JSON.parse(text.slice(text.indexOf('\n') + 1));
        } catch {}
        const read = results.find(r => r.html && r.baseVersion);
        if (value && read) {
          const updated = read.html.replace(
            /(<p id="submission-status">)[^<]*/,
            (_all, start) => start + String(value.data.marker).replace(/[<>&]/g, '')
          );
          call('write', { id: value.widgetId, baseVersion: read.baseVersion, html: updated });
          return;
        }
      }
      if (index < 0 || (/summar|compac/i.test(text) && !text.includes('LOCAL_')))
        finish('Synthetic context summary. Preserve the local widget references and saved checklist.');
      else finish(label + '_DONE');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const modelFile = path.join(world, 'agent/models.json'),
    settingsFile = path.join(world, 'agent/settings.json');
  const close = async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  };
  try {
    fs.writeFileSync(
      modelFile,
      JSON.stringify({
        providers: {
          'widget-local-fixture': {
            baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
            api: 'openai-completions',
            apiKey: 'synthetic-unused',
            models: [
              {
                id: 'widget-local',
                name: 'Local widget fixture',
                api: 'openai-completions',
                reasoning: false,
                input: ['text'],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128000,
                maxTokens: 2048,
                compat: { supportsDeveloperRole: false, supportsStore: false },
              },
            ],
          },
        },
      }),
      { flag: 'wx' }
    );
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        defaultProvider: 'widget-local-fixture',
        defaultModel: 'widget-local',
        defaultThinkingLevel: 'off',
        packages: [],
        extensions: [],
        skills: [],
        promptTemplates: [],
        themes: [],
        retry: { enabled: false },
        quietStartup: true,
        compaction: { enabled: false, keepRecentTokens: 256, reserveTokens: 512 },
      }),
      { flag: 'wx' }
    );
    Object.assign(env, {
      PI_BIN: piBin,
      PI_PROVIDER: 'widget-local-fixture',
      PI_MODEL: 'widget-local',
      PI_THINKING: 'off',
      PI_GUI_FULL_CLIENT_OBSERVER: '1',
      PI_GUI_FULL_CLIENT_LOCAL: '1',
    });
    return {
      env,
      keys: [],
      identity: {
        provider: 'widget-local-fixture',
        model: 'widget-local',
        externalModel: false,
        realPi: true,
        credentialRead: false,
        piVersion: JSON.parse(fs.readFileSync(path.join(launch.packageDir(), 'package.json'), 'utf8')).version,
        piEntrySha256: h.digest(entry.entryPath),
      },
      requests,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
async function appendLongHistory(world, piBin) {
  const { createPiLaunch } = await import('../../server/pi-launch.js');
  const launch = createPiLaunch({ piBin, env: h.childEnvironment(world), getCwd: () => path.join(world, 'project-a') });
  const { SessionManager } = await import(
    require('node:url').pathToFileURL(path.join(launch.packageDir(), 'dist/index.js')).href
  );
  const checkpoint = JSON.parse(fs.readFileSync(path.join(world, 'full-client-checkpoint.json'), 'utf8'));
  const root = path.join(world, 'agent/sessions'),
    name = fs.readdirSync(root, { recursive: true }).find(n => n.endsWith('_' + checkpoint.sessionId + '.jsonl'));
  if (!name) throw Error('local_session_missing');
  const native = SessionManager.open(path.join(root, name));
  for (let i = 1; i <= 140; i++) {
    native.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'LOCAL_HISTORY_QUESTION_' + i }],
      timestamp: Date.now(),
    });
    native.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'LOCAL_HISTORY_RESPONSE_' + i }],
      api: 'openai-completions',
      provider: 'widget-local-fixture',
      model: 'widget-local',
      stopReason: 'stop',
      timestamp: Date.now(),
      usage: {
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
  }
  return {
    appendMethod: 'official-public-SessionManager.appendMessage',
    syntheticTurns: 140,
    sessionId: checkpoint.sessionId,
  };
}
module.exports = { prepare, appendLongHistory };
