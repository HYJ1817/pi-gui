/* 扩展与技能的项目作用域。
 *
 * 没有 X-Pi-Gui-Conversation 时保持 Classic cwd / rpc。
 * 有会话 id 时，cwd 与 get_commands 都解析到该 Runtime 的工作区，
 * 不接受渲染进程传来的路径。 */
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();
const CONVERSATION_ID = /^[a-f\d-]{36}$/i;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export function createCapabilityScope({ runtime, rpc, registry, withWorkspace }) {
  const currentRuntime = {
    getCurrentCwd() {
      const scope = storage.getStore();
      if (!scope) return runtime.getCurrentCwd();
      return scope.current() ? scope.cwd : null;
    },
    getWorkspaceGeneration() {
      const scope = storage.getStore();
      return scope ? scope.epoch : runtime.getWorkspaceGeneration?.();
    },
  };
  const currentRpc = {
    request(command) {
      const scope = storage.getStore();
      if (!scope) return rpc.request(command);
      if (!scope.owner || !scope.current()) return Promise.resolve(null);
      return Promise.resolve().then(() => registry().read(scope.owner, command)).catch(() => null);
    },
    getState() {
      const scope = storage.getStore();
      if (!scope) return rpc.getState();
      try {
        const state = scope.owner && scope.current() && registry().getAdapter(scope.owner)?.getState();
        if (!state) return { piRunning: false };
        return { ...state, bridgeState: state.state, bridgeRun: scope.owner.runtimeId, piRunning: state.state === 'ready' };
      } catch { return { piRunning: false }; }
    },
  };

  async function run(req, action) {
    const header = req?.headers?.['x-pi-gui-conversation'];
    if (header === undefined || header === '') return action();
    if (typeof header !== 'string' || !CONVERSATION_ID.test(header)) throw fail('invalid_scope');
    const current = registry();
    const identity = current?.workspaceIdentityOf?.(header);
    if (!identity?.id || identity.epoch === undefined || identity.epoch === null) throw fail('unknown_conversation');
    // 只在生命周期锁里核对并复制工作区。锁必须在读取 get_commands 之前放开：
    // registry.read 会再次进入同一个 Worktree 队列，外层不放锁就会死锁。
    const admitted = await withWorkspace(identity, value => ({
      cwd: value?.cwd, workspaceEpoch: value?.workspaceEpoch,
    }));
    const now = current.workspaceIdentityOf?.(header);
    if (!admitted?.cwd || now?.id !== identity.id || now?.epoch !== identity.epoch) throw fail('stale_workspace');
    const owner = current.getOwner?.(header) || null;
    return storage.run({
      cwd: admitted.cwd,
      epoch: admitted.workspaceEpoch,
      owner,
      current: () => {
        const next = current.workspaceIdentityOf?.(header);
        return next?.id === identity.id && next?.epoch === identity.epoch;
      },
    }, action);
  }

  return { runtime: currentRuntime, rpc: currentRpc, run };
}
