// Runs in the fixture page before app.js. Browser and jsdom exercise the same
// EventSource listener, composer mounts, session selection and transport gates.
module.exports = function extensionUiFixture() {
  const cwd = 'C:/fixture', sources = [], commands = [], legacyOwner = {
    backendInstance: 'backend', projectId: 'project', repoId: null, workspaceId: 'project', workspaceEpoch: '1',
    conversationId: 'classic-chat', runtimeId: 'bridge', runtimeGeneration: '1', sessionId: 'classic',
  };
  const sessions = ['A', 'B'].map(id => ({ conversationId: id, title: 'Session ' + id,
    lifecycle: 'ready', activity: 'idle', eventSequence: 0, revision: 1, execution: { branchEpoch: 2 },
    workspace: { projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', branch: id },
    owner: { backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id,
      workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: 'one', sessionId: 's-' + id } }));
  let serial = 0;
  const emit = event => sources.at(-1).onmessage({ data: JSON.stringify(event) });
  const rpc = (method, fields) => ({ type: 'extension_ui_request', method, id: 'ui-' + ++serial, bridgeRun: 1, ...fields });
  const classic = (method, fields) => emit({ ...rpc(method, fields), legacyOwner,
    executionClassic: { branchEpoch: 2, sessionId: 'classic' }, ...fields });
  const runtime = (id, method, fields) => {
    const item = sessions.find(s => s.conversationId === id);
    emit({ type: 'runtime_event', owner: item.owner, execution: item.execution,
      eventSequence: ++item.eventSequence, event: rpc(method, fields) });
  };
  window.extensionTest = { classic, runtime, sources, commands, legacyOwner, sessions, emit };
  window.EventSource = class {
    constructor() { sources.push(this); queueMicrotask(() => this.onopen?.()); }
    close() {}
  };
  window.fetch = async (url, options = {}) => {
    const target = String(url).split('?')[0];
    let data = { ok: true };
    if (target === '/api/status') data = { ...data, cwd, bridgeInstance: 'bridge', bridgeRun: 1, bridgeRevision: 1,
      bridgeState: 'ready', hasProject: true, legacyOwner };
    if (target === '/api/projects') data = { ...data, items: [] };
    if (target === '/api/sessions') data = { ...data, hasProject: true, sessions: [] };
    if (target === '/api/runtime-sessions') {
      const body = options.body && JSON.parse(options.body);
      if (!body) data = { ...data, backendInstance: 'backend', items: sessions };
      if (body?.action === 'events') {
        const item = sessions.find(s => s.conversationId === body.owner.conversationId);
        data = item ? { ...data, item, owner: item.owner, cursor: item.eventSequence, events: [], approvals: [] }
          : { ok: false, code: 'stale_runtime' };
      }
      if (body?.action === 'execution-history') {
        const { conversationId, projectId, workspaceId, workspaceEpoch, sessionId } = body.owner;
        data = { ...data, owner: body.owner, sessionId, cursor: 0, branchEpoch: 2, messages: [], execution: { timeline: [] },
          locator: { conversationId, projectId, workspaceId, workspaceEpoch, nativeSessionId: sessionId } };
      }
      if (body?.action === 'read') {
        const session = sessions.find(s => s.owner.sessionId === body.owner?.sessionId);
        if (!session) throw Error('Unknown fixture session');
        const model = { provider: 'demo', id: 'm1', name: 'Demo M1', reasoning: true };
        const reply = { get_state: { sessionId: session.owner.sessionId, model, thinkingLevel: 'medium' },
          get_available_models: { models: [model] }, get_available_thinking_levels: { levels: ['off', 'low', 'medium', 'high'] },
          get_messages: { messages: [] }, get_tree: { entries: [] }, get_commands: { commands: [] } };
        data = { ...data, data: reply[body.command?.type] || {} };
      }
      if (body?.command) commands.push(body.command);
    }
    if (target === '/api/command') {
      const cmd = JSON.parse(options.body);
      commands.push(cmd);
      const reply = { get_state: { sessionId: 'classic' }, get_messages: { messages: [] },
        get_tree: { entries: [] }, get_available_models: { models: [] }, get_commands: { commands: [] },
        ...window.extensionTest.classicModelReplies };
      setTimeout(() => {
        if (sources.length) emit({ type: 'response', id: cmd.id, command: cmd.type, success: true,
          bridgeRun: 1, legacyOwner, data: reply[cmd.type] || {} });
      }, 0);
    }
    return { ok: true, json: async () => JSON.parse(JSON.stringify(data)) };
  };
};
