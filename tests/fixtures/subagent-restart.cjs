'use strict';
// Replace only the parent HTTP transport. Load the production service, workspace
// ownership checks and RPC disposal while the hook is scoped to this module.
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

const tick = () => new Promise(resolve => setImmediate(resolve));

async function until(predicate) {
  const limit = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > limit) throw Error('fixture_timeout');
    await tick();
  }
}

const modules = (async () => {
  const parent = pathToFileURL(require.resolve('../../server/subagents/parent.js')).href;
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === parent && specifier === './bridge.js') {
      const source = 'export function createSubagentBridge(options) { return options.launch.bind(options); }';
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    }
    return next(specifier, context);
  } });
  try {
    const loaded = await Promise.all([import('../../server/subagents/orchestration.js'), import('../../server/subagents/store.js'),
      import('../../server/subagents/conversation.js'), import('../../server/subagents/conversation-store.js'),
      import('../../server/subagents/authority.js'), import('../../server/rpc-bridge.js')]);
    return Object.assign({}, ...loaded);
  } finally { hook.deregister(); }
})();

module.exports = { tick, until, modules };
