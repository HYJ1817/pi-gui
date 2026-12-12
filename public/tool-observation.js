/* 每个 feature 独立持有观察集。收到工具事件不代表 Extension 已加载。 */
const TOOL_EVENT = /^tool_execution_(start|update|end)$/;
const RESET_STATES = ['starting', 'restarting', 'exited', 'error', 'no-project', 'maintenance'];

function replayInstance(event) {
  if (!event?._replay || !TOOL_EVENT.test(event.type)) return null;
  return event.legacyOwner?.runtimeId || event.bridgeInstance;
}

// SSE 先发送 backlog，再发送 bridge_snapshot。与服务端 800 帧上限对齐，
// 只暂存工具观察所需的字段，不保留参数、响应、会话或原始帧。
export function createToolReplay() {
  const pending = [];
  function capture(event, scope) {
    const instance = replayInstance(event);
    if (!instance || scope.switching || pending.length >= 800 || !Number.isInteger(event.bridgeRun)
      || typeof instance !== 'string' || instance.length > 128
      || typeof event.toolName !== 'string' || event.toolName.length > 1024
      || (event.bridgeInstance && event.bridgeInstance !== instance)
      || (instance === scope.bridgeInstance && event._seq <= scope.seq)) return;
    pending.push({ generation: scope.workspaceGeneration, bridgeInstance: instance,
      bridgeRun: event.bridgeRun, type: event.type, toolName: event.toolName });
  }
  function confirm(snapshot, scope, observe) {
    if (scope.switching || !scope.hasProject || (snapshot.bridgeState || snapshot.state) !== 'ready') return;
    for (const item of pending) {
      if (item.generation === scope.workspaceGeneration && item.bridgeInstance === snapshot.bridgeInstance
        && item.bridgeRun === snapshot.bridgeRun) observe(item);
    }
  }
  return { capture, confirm, clear() { pending.length = 0; } };
}

export function acceptToolEvent(event, scope) {
  if (!TOOL_EVENT.test(event?.type || '')) return true;
  return !scope.switching && (!Number.isInteger(event.bridgeRun) || event.bridgeRun === scope.bridgeRun);
}

// 只有通过 app.js 身份校验的 bridge_status 能切换实例。后端重启后可能
// 直接收到 ready，且工作区代次和 run 数字都与之前相同。
export function createObservationSet() {
  let generation, run, instance;
  const observed = new Set();
  return function selectRun(nextGeneration, nextRun, event) {
    if (replayInstance(event)) return null;
    const status = event?.type === 'bridge_status';
    // Classic 工具帧的 legacyOwner.runtimeId 就是 bridgeInstance。
    // 仅排除旧观察，不影响 SSE 回放、消息渲染或审批事件路由。
    if (!status && instance && event) {
      if (event.bridgeInstance && event.bridgeInstance !== instance) return null;
      if (event.legacyOwner?.runtimeId && event.legacyOwner.runtimeId !== instance) return null;
    }
    const nextInstance = status && typeof event.bridgeInstance === 'string' ? event.bridgeInstance : instance;
    if (generation !== nextGeneration || run !== nextRun || instance !== nextInstance
      || (status && RESET_STATES.includes(event.state))) observed.clear();
    generation = nextGeneration;
    run = nextRun;
    instance = nextInstance;
    return observed;
  };
}

function createObservation(keyFor, project) {
  const selectRun = createObservationSet();
  function snapshot(generation, run) {
    return project(selectRun(generation, run));
  }

  function observe(event, generation, run) {
    const observed = selectRun(generation, run, event);
    if (!observed || !TOOL_EVENT.test(event?.type || '') || event.bridgeRun !== run) return;
    const name = keyFor(event.toolName);
    if (name) observed.add(name);
  }
  return { snapshot, observe };
}

export function createFixedObservation(tools) {
  return createObservation(
    name => tools.includes(name) ? name : null,
    observed => Object.fromEntries(tools.map(name => [name, observed.has(name)])),
  );
}

// 首次观察顺序倒序展示，重复调用不提升排名。
export function createRecentObservation(keyFor, limit) {
  return createObservation(keyFor, observed => ({
    any: observed.size > 0,
    count: observed.size,
    names: [...observed].slice(-limit).reverse(),
  }));
}
