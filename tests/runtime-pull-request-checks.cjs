const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { once, EventEmitter } = require('node:events');

module.exports = async function runPullRequestChecks(check) {
  const { createPullRequestObserver, localPullRequestRepository } = await import('../server/runtime-pull-request.js');
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { githubPullRequest } = await import('../public/session-pull-request.js');
  const url = 'https://github.com/example/project/pull/42';
  const start = { type: 'tool_execution_start', toolName: 'bash', toolCallId: 'call-pr', bridgeRun: 1,
    args: { command: 'gh pr create --base main --head work --title "Review: fixture; no shell" --body-file /tmp/body.md' } };
  const end = { type: 'tool_execution_end', toolName: 'bash', toolCallId: 'call-pr', bridgeRun: 1, isError: false,
    result: { content: [{ type: 'text', text: '\n' + url + '\n' }] } };
  const owner = { conversationId: 'one', sessionId: 'native-one', runtimeGeneration: 'one' };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-pr-badge-'));
  try {
    await check('PR 只从精确配对的成功创建工具结算得出', () => {
      const observe = createPullRequestObserver();
      assert.equal(observe(start, owner), null);
      assert.deepEqual(observe(end, owner), { url, number: 42, repository: 'example/project' });
      assert.equal(observe(end, owner), null, 'same completion cannot link twice');
      const explicit = { ...start, args: { command: 'gh pr create --fill --repo example/project' } };
      observe(explicit, owner);
      assert.equal(observe(end, owner)?.url, url);
    });
    await check('PR 拒绝查询、组合命令、动态参数、别名和歧义结果', () => {
      const negative = (begin, finish, actualOwner = owner) => {
        const observe = createPullRequestObserver();
        observe(begin, owner);
        assert.equal(observe(finish, actualOwner), null);
      };
      for (const command of ['echo "gh pr create"', 'gh pr view', 'gh alias create', 'gpr',
        'git push && gh pr create', 'gh pr create --fill | tee /tmp/out', 'gh pr create --fill; true',
        'gh pr create --title "$title"', 'gh pr create --title "$(echo fake)"',
        'alias gh=printf; gh pr create', 'gh --pager cat pr create', 'gh pr create --fill > /tmp/stolen-output',
        'gh pr create --repo another/project', 'gh pr create --web']) {
        negative({ ...start, args: { command } }, end);
      }
      for (const text of [url + '\n' + url, 'created: ' + url, 'Warning: a CLI stderr line\n' + url, url + '?x=1', url + '#body',
        url.replace('github.com', 'github.com.evil.example'), url.replace('https:', 'file:'),
        'https://github.com@evil.example/example/project/pull/42', 'https://github.com/example%2fproject/pull/42',
        'https://github.com:443/example/project/pull/42', 'https://github.com/example/../pull/42']) {
        negative(start, { ...end, result: { content: [{ type: 'text', text }] } });
        assert.equal(githubPullRequest(text), null);
      }
      negative(start, { ...end, result: { content: [{ type: 'text', text: 'not a PR receipt' }], _meta: { url } } });
      const actual = createPullRequestObserver();
      actual(start, owner);
      assert.deepEqual(actual({ ...end, result: { ...end.result, _meta: { token: 'not published', url: 'https://other.example/' } } }, owner),
        { url, number: 42, repository: 'example/project' });
      negative(start, { ...end, isError: true });
      negative(start, { ...end, isError: undefined });
      negative(start, { ...end, result: { ...end.result, exitCode: 1 } });
      negative(start, { ...end, result: { ...end.result, details: { exitCode: 1 } } });
      negative(start, { ...end, result: { ...end.result, details: { truncation: true } } });
      negative(start, { ...end, bridgeRun: 2 });
      negative(start, { ...end, toolCallId: 'second' });
      negative(start, { ...end, parentToolCallId: 'outer' });
      negative(start, end, { ...owner, sessionId: 'different' });
      negative(start, end, { ...owner, runtimeGeneration: 'different' });
      const observe = createPullRequestObserver();
      observe(start, owner); observe(start, owner);
      assert.equal(observe(end, owner), null, 'duplicate start is ambiguous');
      observe(start, owner); observe({ type: 'stop_state' }, owner);
      assert.equal(observe(end, owner), null, 'a stopped tool no longer owns a receipt');
    });
    const dirs = ['A', 'B'].map(id => {
      const dir = path.join(root, id);
      fs.mkdirSync(dir);
      execFileSync('git', ['init', '-q'], { cwd: dir });
      execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:EXAMPLE/project.git'], { cwd: dir });
      return dir;
    });
    execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/example/upstream.git'], { cwd: dirs[0] });
    execFileSync('git', ['remote', 'add', 'office.origin', 'https://github.com/example/office.git'], { cwd: dirs[0] });
    execFileSync('git', ['remote', 'add', 'office.alias', 'https://github-work/example/office-alias.git'], { cwd: dirs[0] });
    execFileSync('git', ['remote', 'add', 'ssh-alias', 'git@github-work:example/ssh-alias.git'], { cwd: dirs[0] });
    await check('PR 仅读取已绑定工作区的本地 remote，拒绝不同仓库', async () => {
      assert.equal(await localPullRequestRepository(dirs[0], 'example/project'), true);
      assert.equal(await localPullRequestRepository(dirs[0], 'example/upstream'), true);
      assert.equal(await localPullRequestRepository(dirs[0], 'example/ssh-alias'), false);
      assert.equal(await localPullRequestRepository(dirs[0], 'example/office'), true);
      assert.equal(await localPullRequestRepository(dirs[0], 'example/office-alias'), false);
      assert.equal(await localPullRequestRepository(dirs[1], 'example/office'), false);
      assert.equal(await localPullRequestRepository(dirs[1], 'example/upstream'), false);
      assert.equal(await localPullRequestRepository(dirs[0], 'foreign/project'), false);
    });
    await check('PR 链接只发布到返回该链接的会话，且同一后端快照可恢复，不从其他工作区或文本猜测', async () => {
      const emitter = new EventEmitter(), adapters = new Map();
      const registry = createRuntimeRegistry({
        dataDir: path.join(root, 'registry'),
        resolveWorkspace: ({ id }) => {
          const cwd = dirs[id === 'A' ? 0 : 1];
          return { projectId: 'p', repoId: 'repo', workspaceId: id, workspaceEpoch: 'epoch', cwd, root: cwd, branch: 'work' };
        },
        publish: frame => emitter.emit('frame', frame),
        factory: async (context, emit) => {
          let closed = false;
          const adapter = { emit, context, start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
            request: async () => ({ sessionId: 'native-' + context.owner.workspaceId }),
            getState: () => ({ state: 'ready', stop: null }), send() {},
            dispose: async () => { closed = true; }, cleanupConfirmed: () => closed };
          adapters.set(context.owner.workspaceId, adapter);
          return adapter;
        }
      });
      try {
        for (const id of ['A', 'B']) await registry.start({ id, epoch: 'epoch' });
        const items = () => registry.snapshot().items;
        const { emit, context } = adapters.get('A');
        const observe = createPullRequestObserver();
        assert.ok(items().every(item => item.nativeSessionId), 'fixtures are bound before receipt');
        emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: url }] }, bridgeRun: 1 });
        assert.ok(items().every(item => !item.pullRequestUrl), 'assistant text is not action evidence');
        const events = AbortSignal.timeout(3000);
        const published = async () => {
          while (true) {
            const [frame] = await once(emitter, 'frame', { signal: events });
            if (frame.item?.pullRequestUrl) return frame;
          }
        };
        const state = published(), exact = context.getOwner();
        observe(start, exact);
        const pr = observe(end, exact);
        emit({ type: 'runtime_pull_request_observed', bridgeRun: 1, url: pr.url });
        const frame = await state;
        assert.equal(frame.type, 'runtime_state');
        assert.equal(frame.owner.conversationId, exact.conversationId);
        assert.equal(frame.item.pullRequestUrl, url);
        assert.equal(frame.event, undefined, 'raw tool data and repo config never published');
        assert.equal(items().find(item => item.workspace.workspaceId === 'B').pullRequestUrl, undefined);
        assert.equal(items().find(item => item.workspace.workspaceId === 'A').pullRequestUrl, url);
        await registry.close(exact);
        const dormant = items().find(item => item.workspace.workspaceId === 'A');
        assert.equal(dormant.owner, null);
        assert.equal(dormant.pullRequestUrl, url, 'same-backend dormant snapshot keeps observed metadata');
      } finally { await registry.dispose(); }
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
};
