'use strict';
// Opt-in Windows Pi RPC check. The only provider is a loopback fixture.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { installation } = require('../server/agents/pi-interactive-profile.js');
const { tool, requestId } = require('../server/agents/pi-delegation-extension.js');
const { createPiDelegationHook } = require('../server/agents/pi-delegation.js');
const { createReviewPermits } = require('../server/agent-platform/permits.js');
const { activePath } = require('../server/session-edit-target.js');
const { commandOf, parentScope, digest } = require('../server/agent-delegations/contract.js');
const { projectRuntimeEvent } = require('../server/session-runtime.js');

test('installed Pi registers and executes the opt-in review tool, native evidence consumes a permit once',
  { skip: !process.argv.includes('--local-pi'), timeout: 45000 }, async t => {
    const entry = installation();
    const root = testTemp('pi-delegation-tool-'), home = path.join(root, 'agent'), cwd = path.join(root, 'project');
    fs.mkdirSync(home); fs.mkdirSync(cwd);
    const id = randomUUID(), seen = [];
    const provider = http.createServer(async (req, res) => {
      let body = '';
      for await (const bytes of req) body += bytes;
      const { tools } = JSON.parse(body);
      seen.push(tools?.map(item => item.function.name) ?? []);
      const data = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
        id: 'fixture-' + seen.length, object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      data({ role: 'assistant' });
      if (seen.length === 1) {
        data({ tool_calls: [{ index: 0, id: 'fixture-call', type: 'function',
          function: { name: tool, arguments: JSON.stringify({ requestId: id }) } }] });
        data({}, 'tool_calls');
      } else { data({ content: 'done' }); data({}, 'stop'); }
      res.end('data: [DONE]\n\n');
    });
    await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
    t.after(() => { provider.closeAllConnections(); provider.close(); });
    fs.writeFileSync(path.join(home, 'models.json'), JSON.stringify({ providers: { loopback: {
      baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', api: 'openai-completions',
      apiKey: 'unused', models: [{ id: 'fixture', input: ['text'], reasoning: false }],
    } } }));
    const child = spawn(entry.executable, [...entry.args, '--mode', 'rpc', '--agent-dir', home,
      '--offline', '--no-session', '--model', 'loopback/fixture', '--tools', tool, '--no-extensions', '--no-mcp',
      '--no-skills', '--no-context-files', '--no-prompt-templates', '--no-themes', '--extension',
      path.resolve(__dirname, '../server/agents/pi-delegation-extension.js')], {
      windowsHide: true, cwd, stdio: ['pipe', 'pipe', 'ignore'],
      env: { HOME: home, USERPROFILE: home, PI_OFFLINE: '1', APPDATA: home, LOCALAPPDATA: home,
        TEMP: home, TMP: home, PI_CODING_AGENT_DIR: home, SystemRoot: process.env.SystemRoot },
    });
    const closed = once(child, 'close');
    t.after(async () => { child.kill(); await closed; });
    const pending = new Map(), settled = Promise.withResolvers(), calls = [];
    let session;
    const timeout = setTimeout(() => {
      for (const p of pending.values()) p.reject(Error('RPC timeout'));
      settled.resolve(null);
    }, 30000);
    t.after(() => clearTimeout(timeout));
    createInterface({ input: child.stdout }).on('line', line => {
      const event = JSON.parse(line);
      if (event.type === 'response') {
        const p = pending.get(event.id);
        if (event.success) p?.resolve(event.data);
        else p?.reject(Error('RPC refusal: ' + event.command));
        pending.delete(event.id);
      } else if (session && ['tool_execution_end', 'agent_settled'].includes(event.type)) {
        const result = session.observe(projectRuntimeEvent({ ...event, bridgeRun: 1 }));
        if (event.type === 'agent_settled') settled.resolve(result);
      }
    });
    function read(type, extra = {}) {
      const id = randomUUID(), p = Promise.withResolvers();
      pending.set(id, p);
      child.stdin.write(JSON.stringify({ type, id, ...extra }) + '\n');
      return p.promise;
    }
    const { sessionId } = await read('get_state');
    const owner = { conversationId: 'parent', sessionId };
    const permits = createReviewPermits({ commandOf, requestId, createHook: options =>
      createPiDelegationHook({ ...options, digest, activePath, commandOf, parentScope }) });
    session = permits.attach({ owner, getOwner: () => owner, isCurrent: () => true }, {
      getState: () => ({ state: 'ready', bridgeRun: 1 }),
      readBranchState: () => read('get_state'), readInitialEntries: () => read('get_entries'),
    });
    t.after(session.dispose);
    const material = { text: 'line', included: ['selected'], excluded: [], truncated: false, digest: 'a'.repeat(64) };
    const member = { target: 'pi', model: 'fixture', prompt: 'check' };
    permits.permit({ parent: { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch',
      conversationId: owner.conversationId, nativeSessionId: sessionId, branchId: 'b'.repeat(64) }, owner,
      params: { commandId: id, members: [member] }, material, current: () => true, verify: () => material,
      service: { read: () => ({ items: [] }), act: (_, cmd) => calls.push(cmd) },
      profiles: [{ id: 'pi', viaPi: true, available: true, models: [{ id: 'fixture' }] }],
    });
    await read('prompt', { message: 'Use the approved review tool once for ' + id });
    const result = await settled.promise;
    assert.deepEqual(seen, [[tool], [tool]]);
    assert.deepEqual(result, [{ status: 'recorded', requestId: id }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].commandId, id);
    assert.deepEqual(calls[0].members, [member]);
    assert.deepEqual(fs.readdirSync(cwd), []);
  });
