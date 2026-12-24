/* Runtime 作用域修复：Worktree 生命周期锁不能在扩展读取期间重入；
 * 未登记的 Worktree 目录仍是当前技能上下文，任意其他路径的 id 不是后门。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log('  ok  ' + name); };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: {
  ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(cwd, '..', 'fixture-git-config'), GIT_TERMINAL_PROMPT: '0',
} }).trim();
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms)),
]);

(async () => {
  const { createWorktrees } = await import('../server/worktrees.js');
  const { createCapabilityScope } = await import('../server/capability-scope.js');
  const { createSkills } = await import('../server/skills.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-runtime-scope-'));
  const repo = path.join(root, 'repo');
  const data = path.join(root, 'data');
  const home = path.join(root, 'home');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(root, 'fixture-git-config'), '');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'fixture@example.invalid');
  git(repo, 'config', 'user.name', 'Fixture');
  fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const manager = createWorktrees({
    dataDir: data,
    getProjects: () => [{ path: repo, name: 'Main' }],
    getContext: () => ({ cwd: repo, generation: 1 }),
  });
  try {
    const created = await manager.create({ nonce: (await manager.prepare({ project: repo, branch: 'pi-gui/scope' })).nonce });
    const workspace = created.workspace;
    const conversationId = '11111111-1111-4111-8111-111111111111';
    let nested = 0;
    const scope = createCapabilityScope({
      runtime: { getCurrentCwd: () => null, getWorkspaceGeneration: () => 0 },
      rpc: { request: async () => { throw new Error('classic'); }, getState: () => ({ bridgeRun: 0 }) },
      registry: () => ({
        workspaceIdentityOf: () => ({ id: workspace.id, epoch: workspace.epoch }),
        getOwner: () => ({ runtimeId: 'runtime-1' }),
        getAdapter: () => ({ getState: () => ({ state: 'ready' }) }),
        read: async () => {
          nested++;
          await manager.withWorkspace({ id: workspace.id, epoch: workspace.epoch }, () => {});
          return { commands: [{ name: 'skill:demo', source: 'skill' }] };
        },
      }),
      withWorkspace: (identity, action) => manager.withWorkspace(identity, action),
    });
    await check('扩展读取不再卡住 Worktree 生命周期锁', async () => {
      const commands = await withTimeout(scope.run(
        { headers: { 'x-pi-gui-conversation': conversationId } },
        () => scope.rpc.request({ type: 'get_commands' }),
      ), 3000, 'deadlock');
      assert.equal(commands.commands.length, 1);
      assert.equal(nested, 1);
      const listed = await withTimeout(manager.list({ project: repo }), 3000, 'queue stuck');
      assert.ok(listed.items.some(item => item.id === workspace.id));
    });

    const worktree = workspace.cwd;
    fs.mkdirSync(path.join(worktree, '.pi', 'skills', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.pi', 'skills', 'demo', 'SKILL.md'), '---\nname: worktree-skill\ndescription: Visible only in this worktree.\n---\n\nWorktree.\n');
    fs.mkdirSync(path.join(repo, '.pi', 'skills', 'main'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.pi', 'skills', 'main', 'SKILL.md'), '---\nname: main-skill\ndescription: Visible only in the main project.\n---\n\nMain.\n');
    const calls = [];
    const skills = createSkills({
      runtime: { getCurrentCwd: () => worktree, getWorkspaceGeneration: () => 1 },
      rpc: { request: async command => { calls.push(command.type); return { commands: [] }; }, getState: () => ({ piRunning: true, bridgeRun: 1 }) },
      env: { HOME: home, PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent') },
      getProjects: () => [{ path: repo, name: 'Main' }],
      dataDir: data,
    });
    const skillId = skills._internals.skillId;
    const ask = async (search) => {
      let payload = null, status = 0;
      const res = {
        headersSent: false,
        writeHead(code) { status = code; },
        end(text) { payload = JSON.parse(text); },
      };
      await skills.handle({ method: 'GET', headers: {} }, res, new URL('http://127.0.0.1/api/skills' + search));
      return { status: res.statusCode || status, body: payload };
    };
    await check('当前 Worktree 目录能列出自己的项目技能并向 Pi 查询', async () => {
      calls.length = 0;
      const listed = await ask('');
      assert.equal(listed.body.ok, true);
      assert.equal(listed.body.context.live, true);
      assert.ok(listed.body.skills.some(skill => skill.name === 'worktree-skill' && skill.scope === 'project'));
      assert.equal(listed.body.skills.some(skill => skill.name === 'main-skill'), false);
      assert.deepEqual(calls, ['get_commands']);
      assert.equal(listed.body.projects.some(project => project.id === skillId(worktree) && project.path === worktree), true);
      assert.equal(listed.body.projects.some(project => project.path === repo), true);
    });
    await check('显式使用当前 Worktree 的技能 id 仍然可写上下文', async () => {
      const listed = await ask('?project=' + skillId(worktree));
      assert.equal(listed.body.context.project, skillId(worktree));
      assert.equal(listed.body.context.live, true);
      assert.ok(listed.body.skills.some(skill => skill.name === 'worktree-skill'));
    });
    await check('未登记且不是当前工作区的 id 仍然拒绝', async () => {
      const stray = path.join(root, 'stray');
      fs.mkdirSync(stray);
      const listed = await ask('?project=' + skillId(stray));
      assert.equal(listed.body.ok, false);
      assert.equal(listed.body.code, 'project-gone');
    });

    // 市场目录只缓存公共条目；已安装状态必须跟随当前会话的真实工作区。
    const { createExtensionPackages } = await import('../server/extension-packages.js');
    const { createExtensionMarket } = await import('../server/extension-market.js');
    const marketRoot = path.join(root, 'market-scope');
    const marketHome = path.join(marketRoot, 'home');
    const marketAgent = path.join(marketHome, '.pi', 'agent');
    const marketMain = path.join(marketRoot, 'main');
    const marketWorktree = path.join(marketRoot, 'worktree');
    const putFile = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
    const putPkg = (rootDir, name, version) => putFile(path.join(rootDir, 'npm', 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
    putFile(path.join(marketAgent, 'settings.json'), JSON.stringify({ packages: ['npm:pi-browser-harness'] }));
    putPkg(marketAgent, 'pi-browser-harness', '1.0.0');
    putFile(path.join(marketMain, '.pi', 'settings.json'), JSON.stringify({ packages: ['npm:pi-web-access'] }));
    putPkg(path.join(marketMain, '.pi'), 'pi-web-access', '1.0.0');
    putFile(path.join(marketWorktree, '.pi', 'settings.json'), JSON.stringify({ packages: ['npm:pi-memory'] }));
    putPkg(path.join(marketWorktree, '.pi'), 'pi-memory', '1.0.0');
    const marketConversation = { main: '22222222-2222-4222-8222-222222222222', worktree: '33333333-3333-4333-8333-333333333333' };
    const marketScope = createCapabilityScope({
      runtime: { getCurrentCwd: () => null, getWorkspaceGeneration: () => 0 },
      rpc: { request: async () => { throw new Error('classic'); }, getState: () => ({ bridgeRun: 0 }) },
      registry: () => ({
        workspaceIdentityOf(id) {
          if (id === marketConversation.main) return { id: 'project-market-main', epoch: 'e1' };
          if (id === marketConversation.worktree) return { id: 'worktree-market', epoch: 'e2' };
          return null;
        },
      }),
      withWorkspace: (identity, action) => action({
        cwd: identity.id === 'project-market-main' ? marketMain : marketWorktree,
        workspaceEpoch: identity.epoch,
      }),
    });
    fs.mkdirSync(path.join(marketRoot, 'data'), { recursive: true });
    const packages = createExtensionPackages({ runtime: marketScope.runtime, env: { HOME: marketHome }, operations: null });
    const market = createExtensionMarket({ dataDir: path.join(marketRoot, 'data'), readInstalled: () => packages.installedIndex() });
    const marketList = async conversationId => {
      let payload = null;
      const res = {
        headersSent: false,
        writeHead() {},
        end(text) { payload = JSON.parse(text); },
      };
      await marketScope.run(
        { headers: { 'x-pi-gui-conversation': conversationId } },
        () => market.handle({ method: 'GET' }, res, new URL('http://127.0.0.1/api/extensions/market')),
      );
      return payload;
    };
    await check('插件市场按当前会话工作区计算项目包，不把主项目的工作区装法带给 Worktree', async () => {
      const main = await marketList(marketConversation.main);
      assert.equal(main.ok, true);
      const byName = (payload, name) => payload.items.find(entry => entry.name === name);
      assert.equal(byName(main, 'pi-web-access').installed.state, 'installed');
      assert.equal(byName(main, 'pi-web-access').installed.scope, 'project');
      assert.equal(byName(main, 'pi-browser-harness').installed.scope, 'global');
      assert.equal(byName(main, 'pi-memory').installed.state, 'none');
      const wt = await marketList(marketConversation.worktree);
      assert.equal(byName(wt, 'pi-memory').installed.state, 'installed');
      assert.equal(byName(wt, 'pi-memory').installed.scope, 'project');
      assert.equal(byName(wt, 'pi-web-access').installed.state, 'none');
      assert.equal(byName(wt, 'pi-browser-harness').installed.scope, 'global');
    });
    console.log(`\n${passed}/${passed} 通过`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
