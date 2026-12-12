/* 每个 feature 独立持有观察集。收到工具事件不代表 Extension 已加载。 */
const TOOL_EVENT = /^tool_execution_(start|update|end)$/;
const RESET_STATES = ['starting', 'restarting', 'exited', 'error', 'no-project', 'maintenance'];

export function acceptToolEvent(event, scope) {
  if (!TOOL_EVENT.test(event?.type || '')) return true;
  return !scope.switching && (!Number.isInteger(event.bridgeRun) || event.bridgeRun === scope.bridgeRun);
}

function createObservation(keyFor, project) {
  let key = '';
  const observed = new Set();

  function selectRun(generation, run) {
    const next = `${generation}/${run}`;
    if (next !== key) {
      key = next;
      observed.clear();
    }
  }

  function snapshot(generation, run) {
    selectRun(generation, run);
    return project(observed);
  }

  function observe(event, generation, run) {
    selectRun(generation, run);
    // maintenance 表示 Pi 正在被替换，旧 run 的观察也必须清空。
    if (event?.type === 'bridge_status' && RESET_STATES.includes(event.state)) observed.clear();
    if (!TOOL_EVENT.test(event?.type || '') || event.bridgeRun !== run) return;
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
