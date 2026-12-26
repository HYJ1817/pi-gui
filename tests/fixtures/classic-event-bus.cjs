// Use the actual server composition. A raw rpc.getState() and /api/status
// need not have the same fields as the snapshot sent after replay.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

module.exports = function classicEventBus({ createEventBus, rpc, piActivity, primaryOwner }) {
  const source = fs.readFileSync(path.resolve(__dirname, '../../server.js'), 'utf8');
  const [setup] = source.match(/const sse = createEventBus\([\s\S]*?\);/);
  return vm.runInNewContext(setup + '\nsse;', { createEventBus, rpc, piActivity, primaryOwner });
};
