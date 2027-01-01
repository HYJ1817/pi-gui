'use strict';

// The browser uses the production shell, Runtime store, native task store and
// Planner. Only the transport is replaced, before public/app.js starts.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const shell = require('./extension-ui-fixture.cjs');

async function buildFixture(world, { verification = false, onBranch } = {}) {
  const model = await import('../server/planner/model.js');
  const { projectTask } = await import('../server/subagents/protocol.js');
  const { projectBranchMessages } = await import('../server/session-history.js');
  const { createOrdinarySessions } = await import('../server/ordinary-sessions.js');
  const uuid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const now = Date.now() - 600000;
  const scopes = {};
  for (const [i, name] of ['A', 'B', 'classic'].entries()) {
    const cwd = path.join(world, 'Project-' + name);
    fs.mkdirSync(cwd);
    const id = createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex');
    scopes[name] = name === 'classic' ? { cwd, projectId: id, workspaceId: id, workspaceEpoch: String(7 + i) }
      : createOrdinarySessions({ getProjects: () => [{ path: cwd }] }).projectDirectory(cwd);
  }
  function makePlan(name, index, state, title) {
    const review = state === 'review', success = review || state === 'accepted';
    const at = now - index * 90000;
    const { plan, errors } = model.normalizePlan({
      title: name + ' · 消息提醒与去重 #' + index, goal: '确认批量提醒不重复，切换会话后仍保留阅读位置。',
      tasks: [{ id: 'alerts', title, agent: 'pi', reviewGate: true, description: '复核事件归属和分页读取的边界。' }],
    }, { projectRoot: scopes[name].cwd, agentIds: ['pi'], now: at });
    if (!plan) throw Error(errors.join(' '));
    const task = plan.tasks[0];
    plan.status = review ? 'paused' : success ? 'completed' : 'failed';
    task.status = success ? 'success' : 'failed';
    task.attempt = review ? 2 : 1;
    for (let attempt = 1; attempt <= task.attempt; attempt++) {
      const ok = success && attempt === task.attempt;
      task.attempts.push(model.normalizeAttempt({
        attempt, agent: 'pi', sessionId: model.taskSessionId(plan.id, task.id, attempt), sessionAvailable: false,
        startedAt: at + attempt * 10000, endedAt: at + attempt * 10000 + 9000,
        success: ok, outcomeStatus: ok ? 'success' : 'failed', filesChanged: ['src/alerts.js'],
        summary: ok ? '已修复重复提醒，等待核对本次结果。' : '会话切换回归失败',
        review: { status: state === 'accepted' ? 'accepted' : 'pending', revision: 0 },
      }));
    }
    task.startedAt = plan.startedAt = task.attempts[0].startedAt;
    task.endedAt = plan.endedAt = task.attempts.at(-1).endedAt;
    plan.updatedAt = plan.endedAt;
    task.gateState = model.reviewGateState(task);
    plan.reviewGateSummary = model.reviewGateSummary(plan);
    plan.workflowReason = model.planWorkflowState(plan).reason;
    return { plan, counts: model.summarizePlan(plan) };
  }
  const plans = {};
  for (const name of Object.keys(scopes)) plans[name] = [
    makePlan(name, 1, 'review', '修复重复提醒'),
    makePlan(name, 2, 'failed', '回归重连时的提醒状态 · ' + 'CrossWorkspaceNotificationDelivery'.repeat(5)),
    makePlan(name, 3, 'accepted', '整理消息历史与分页结果'),
  ];
  const many = Array.from({ length: 501 }, (_, i) => i === 500
    ? makePlan('A', 501, 'review', '末页待审 501 · Final delivery')
    : makePlan('A', i + 1, 'accepted', '核对历史消息 #' + (i + 1)));
  const native = (offset, name) => projectTask({ taskId: uuid(offset), rootJobId: uuid(offset + 1),
    childConversationId: uuid(offset + 2), parentTaskId: null, revision: 1, name,
    task: '只读检查分页和审阅状态', state: 'running', cleanup: 'confirmed',
    progress: { currentTool: 'read', toolCount: 2, turnCount: 1, durationMs: 6700 } });
  const entries = Array.from({ length: 36 }, (_, i) => {
    const stamp = now + i * 100;
    const text = i % 2 ? '已核对该页的事件顺序，保留原会话中的未读位置。' : '检查消息列表第 ' + (i / 2 + 1) + ' 页。';
    return { type: 'message', id: 'm' + i, parentId: i ? 'm' + (i - 1) : null, timestamp: new Date(stamp).toISOString(),
      message: { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text }], timestamp: stamp,
        ...(i % 2 ? { stopReason: 'stop' } : {}) } };
  });
  onBranch?.(entries);
  if (verification) {
    const { attemptVersion } = await import('../server/planner/review.js');
    for (const [index, { plan }] of plans.classic.entries()) {
      const task = plan.tasks[0], a = task.attempts.at(-1);
      a.sessionId = 'classic';
      a.verificationResult = { status: 'passed' };
      if (index === 1) continue; // legacy command with no version
      a.resultTree = 'a'.repeat(40);
      a.resultId = 'fixture-' + index;
      a.resultVersion = attemptVersion(plan, task, a);
      const tree = index === 0 ? 'b'.repeat(40) : a.resultTree;
      Object.assign(a.verificationResult, { source: 'local-shell', runId: 'check-' + index,
        resultVersion: a.resultVersion, beforeTree: tree, afterTree: tree });
    }
  }
  const { createProjectTasks } = await import('../server/planner/project-tasks.js');
  const ids = { A: uuid(1), B: uuid(2) };
  const pages = {};
  for (const name of ['A', 'B', 'classic', 'many', 'empty']) {
    const project = name === 'many' ? 'A' : name === 'empty' ? 'B' : name;
    const records = name === 'many' ? many : name === 'empty' ? [] : plans[project];
    const scope = { ...scopes[project], ...(project === 'classic' ? { projectId: null, workspaceId: null } : {}) };
    const query = createProjectTasks({ taskScope: () => ({ scope, workspaceUnverified: false }),
      store: { scanProject: async (_, project) => ({ partial: false, items: records.map(({ plan }) => project({ schemaVersion: 1, ...plan })) }) },
      scheduler: { activePlanId: () => null }, verifier: { hasRunning: () => name !== 'empty' } });
    const page = cursor => query(ids[project] || null, undefined, new URLSearchParams(cursor ? { cursor } : {}));
    const first = await page();
    if (!first.ok) throw Error(first.code);
    pages[name] = [first];
    if (first.hasMore) pages[name].push(await page(first.nextCursor));
  }
  const data = { scopes, verification, plans: { ...plans, many }, pages, history: projectBranchMessages(entries, 4096),
    classicMessages: entries.map(e => e.message), ids,
    native: { A: native(101, '原生任务 · 核对分页'), classic: native(201, '原生任务 · 复核事件') } };
  return '(' + shell + ')(); (' + install + ')(' + JSON.stringify(data) + ')';
}

function install({ scopes, verification, plans, pages, history, classicMessages, ids, native }) {
  const { sessions, emit, legacyOwner } = window.extensionTest;
  const original = window.fetch;
  let sequence = 0;
  const names = ['A', 'B'];
  for (const [i, session] of sessions.entries()) {
    const name = names[i], scope = scopes[name], conversationId = ids[name];
    Object.assign(session, { kind: 'project', conversationId, title: name + ' · 通知回归',
      nativeSessionId: session.owner.sessionId, hasHistory: true });
    Object.assign(session.workspace, scope);
    Object.assign(session.owner, { conversationId, projectId: scope.projectId,
      workspaceId: scope.workspaceId, workspaceEpoch: scope.workspaceEpoch });
  }
  Object.assign(legacyOwner, { projectId: scopes.classic.projectId, workspaceId: scopes.classic.workspaceId,
    workspaceEpoch: scopes.classic.workspaceEpoch });
  const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const f = window.pt = { mode: 'success', phase: 'setup', calls: [], held: [], ids,
    view: () => document.querySelector('#workspace')?.dataset.workspaceView,
    body: () => [document.querySelector('.project-tasks')?.innerText,
      document.querySelector('.agent-platform')?.innerText].filter(Boolean).join('\n'),
    focus: async name => (await import('/runtime-nav.js')).focusRuntimeById(ids[name]),
    approval() {
      const item = sessions[0];
      emit({ type: 'runtime_event', owner: item.owner, execution: item.execution,
        eventSequence: ++item.eventSequence, event: { type: 'extension_ui_request', method: 'confirm',
          id: 'approval-1', title: '核对本次操作', message: '此提示只应在原会话中可见' } });
    },
    async sleepB() {
      Object.assign(sessions[1], { owner: null, lifecycle: 'dormant', activity: 'idle', revision: sessions[1].revision + 1 });
      const { seedRuntimeSnapshot, runtimeStore } = await import('/runtime-state.js');
      seedRuntimeSnapshot({ backendInstance: 'backend', items: structuredClone(sessions) });
      return runtimeStore.get(ids.B)?.item.lifecycle === 'dormant';
    },
    async cold() {
      // A previously unseen parent in B has no verified child inventory.
      const item = structuredClone(sessions[1]);
      item.conversationId = item.owner.conversationId = ids.B.slice(0, -1) + '3';
      item.owner.sessionId = item.nativeSessionId = 's-cold';
      item.owner.runtimeId = 'rt-cold';
      const { seedRuntimeSnapshot } = await import('/runtime-state.js');
      return seedRuntimeSnapshot({ backendInstance: 'backend', items: [...sessions, item] });
    },
    release(i) { const callback = f.held[i]; f.held[i] = null; callback(); },
    think(name) {
      const item = sessions.find(s => s.conversationId === ids[name]);
      if (item) {
        item.revision++;
        item.activity = 'running';
        emit({ type: 'runtime_state', item, owner: item.owner });
      }
      for (const event of [{ type: 'agent_start' }, { type: 'message_start', message: { role: 'assistant', content: [] } },
        { type: 'message_update', assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } },
        { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '正在核对消息顺序和任务状态' } }]) {
        if (item) emit({ type: 'runtime_event', owner: item.owner, execution: item.execution,
          eventSequence: ++item.eventSequence, event });
        else emit({ ...event, bridgeRun: 1, legacyOwner, _seq: ++sequence,
          executionClassic: { branchEpoch: 2, sessionId: 'classic', observedAt: Date.now() } });
      }
    },
  };
  window.fetch = async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url, location.href);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : {};
    const method = options.method || 'GET';
    const header = new Headers(options.headers).get('x-pi-gui-planner-conversation');
    const name = header ? names.find(n => ids[n] === header) : 'classic';
    const call = { phase: f.phase, method, pathname, action: body.action || body.type,
      command: body.command?.type, scope: name, mode: f.mode };
    f.calls.push(call);
    if (pathname === '/api/logs/events') call.failureReport = body.events?.every(e => e.event === 'network.request_failed');
    if (pathname === '/api/projects') return response({ ok: true, active: scopes.classic.cwd, cwd: scopes.classic.cwd,
      items: names.map(name => ({ path: scopes[name].cwd, name: 'Project-' + name })) });
    if (pathname === '/api/runtime-sessions' && method === 'GET' && searchParams.has('conversationId')) {
      const session = sessions.find(item => item.conversationId === searchParams.get('conversationId'));
      if (!session || session.lifecycle !== 'dormant') return response({ ok: false, code: 'history_unavailable' }, 409);
      const { conversationId, nativeSessionId } = session;
      const { projectId, workspaceId, workspaceEpoch } = session.workspace;
      return response({ ...history, ok: true, sessionId: nativeSessionId,
        locator: { conversationId, nativeSessionId, projectId, workspaceId, workspaceEpoch } });
    }
    if (pathname === '/api/status') return response({ ...await (await original(url, options)).json(),
      cwd: scopes.classic.cwd, workspaceGeneration: scopes.classic.workspaceEpoch });
    if (pathname === '/api/command' && body.type === 'get_messages') {
      setTimeout(() => emit({ type: 'response', id: body.id, command: body.type, success: true,
        bridgeRun: 1, legacyOwner, data: { messages: classicMessages } }), 0);
      return response({ ok: true });
    }
    if (pathname === '/api/runtime-sessions' && ['branch-history', 'execution-history'].includes(body.action)) {
      const { conversationId, projectId, workspaceId, workspaceEpoch, sessionId } = body.owner;
      return response({ ok: true, ...history, owner: body.owner, cursor: 0, sessionId, branchEpoch: 2,
        locator: { conversationId, projectId, workspaceId, workspaceEpoch, nativeSessionId: sessionId } });
    }
    if (pathname === '/api/subagents/query') {
      const key = body.parent?.kind === 'classic' ? 'classic' : names.find(n => ids[n] === body.parent?.conversationId);
      return response({ ok: true, version: 1, tasks: native[key] ? [native[key]] : [], cursor: null });
    }
    if (pathname === '/api/agents') return response({ ok: true, agents: [], available: [], hasProject: true });
    if (verification && pathname === '/api/git/status') return response({ ok: true, isRepo: true, files: [], truncated: false });
    if (verification && pathname === '/api/session-revert/query') return response({ ok: false, code: 'no_evidence' });
    if (verification && pathname === '/api/plans/relations' && searchParams.get('sessionId') === 'classic') {
      return response({ ok: true, hasProject: true, sessionId: 'classic', matches: plans.classic.map(({ plan }) =>
        ({ planId: plan.id, taskId: plan.tasks[0].id, attempt: plan.tasks[0].attempt })) });
    }
    if (!pathname.startsWith('/api/plans')) return original(url, options);
    if (!name || method !== 'GET') return response({ ok: false }, 403);
    const mode = f.mode;
    const source = mode === 'empty' ? [] : mode === 'many' && name === 'A' ? plans.many : plans[name];
    if (pathname === '/api/plans/project-tasks/list') {
      const [first, next] = pages[mode === 'many' || mode === 'empty' ? mode : name];
      const cursor = searchParams.get('cursor');
      const page = !cursor ? first : cursor === first.nextCursor ? next : null;
      const scope = JSON.parse(decodeURIComponent(new Headers(options.headers).get('x-pi-gui-task-scope')));
      call.scopeMatches = !!scope && scope.cwd === first.scope.cwd && scope.workspaceEpoch === first.scope.workspaceEpoch
        && (name === 'classic' || scope.workspaceId === first.scope.workspaceId && scope.projectId === first.scope.projectId);
      if (!page || !call.scopeMatches) return response({ ok: false, code: 'stale_workspace' }, 409);
      Object.assign(call, { start: cursor ? first.items.length : 0, count: page.items.length, hasMore: page.hasMore });
      if (mode === 'hold' || mode === 'fresh') {
        // Deliberately deliver late, including when the caller aborted.
        await new Promise(resolve => f.held.push(resolve));
        call.aborted = !!options.signal?.aborted;
      }
      call.returned = true;
      if (mode === 'stale') return response({ ok: false, code: 'stale_workspace', workspaceUnverified: true }, 409);
      if (mode === 'error') return response({ ok: false, code: 'plans_unavailable', error: '无法读取项目任务，请重试。' }, 503);
      const items = page.items.slice();
      if (mode === 'hold' || mode === 'fresh') items[0] = { ...items[0], tasks: [{ ...items[0].tasks[0],
        title: mode === 'hold' ? '迟到记录-' + name : '当前记录-' + name }] };
      return response({ ...page, items, partial: mode === 'partial' || page.partial, workspaceUnverified: mode === 'unverified' });
    }
    if (pathname === '/api/plans') return response({ ok: true, hasProject: true, broken: [], activePlanId: null,
      verificationActive: null, plans: source.map(({ plan, counts }) => {
        const { id, title, goal, status, projectRoot, createdAt, updatedAt, startedAt, endedAt } = plan;
        return { id, title, goal, status, projectRoot, createdAt, updatedAt, startedAt, endedAt, counts, recoveryNotes: [] };
      }) });
    if (pathname === '/api/plans/relations') return response({ ok: true, matches: [] });
    const target = source.find(({ plan }) => plan.id === pathname.split('/').at(-1));
    return target ? response({ ...target, ok: true, agents: [], activePlanId: null }) : response({ ok: false }, 404);
  };
}

module.exports = { buildFixture };
