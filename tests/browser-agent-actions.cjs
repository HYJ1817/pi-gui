'use strict';
const assert = require('node:assert/strict');
const { createRuntimeBrowserActions } = require('../electron/browser-agent-actions.cjs');
const { validRuntimeAction } = require('../electron/browser-tool-contract.cjs');

(async () => {
  const calls = [];
  const file = 'trusted-picker-file';
  let permit = false;
  let value = 'normal';
  const run = createRuntimeBrowserActions({
    cdp: async (method, args) => {
      calls.push([method, args]);
      if (method === 'Runtime.evaluate') return { result: { value: 'normal' } };
      if (method === 'DOM.getNodeForLocation') return { backendNodeId: 2 };
      return {};
    },
    frameCdp: async (session, method, args) => {
      calls.push([method, args, session]);
      if (method === 'Runtime.callFunctionOn') return { result: { value } };
      if (method === 'DOM.describeNode') return { node: { nodeName: 'INPUT', attributes: ['type', 'file'] } };
      return {};
    },
    getNode: () => ({ backendNodeId: 4, sessionId: 'child-frame' }),
    getPoint: async () => ({ x: 80, y: 200 }),
    withObject: async (_node, action) => action('element'),
    authorize: async kind => {
      calls.push(['authorize', kind]);
      return permit && (kind === 'upload' ? {files:[file]} : {});
    },
    check() {}, fault: code => Object.assign(Error(code), {code}),
    browser: {getWebContents: () => ({getURL: () => 'https://example.test/path'})},
    allowedUrl: () => true,
  });
  assert.equal(validRuntimeAction('act',{operation:{name:'upload',ref:'e1',paths:['bad']}}),false);
  assert.equal(validRuntimeAction('act',{tabId:'tab-1',operation:{name:'mouse',ref:'e1',count:2}}),true);
  assert.equal(validRuntimeAction('act',{operation:{name:'raw_protocol',method:'ignored'}}),false);
  await assert.rejects(run({name:'evaluate',expression:'42'}),{code:'user_confirmation_required'});
  assert.ok(!calls.some(([name]) => name === 'Runtime.evaluate'));
  await assert.rejects(run({name:'download',url:'https://other.test/something'}),{code:'invalid_arguments'});
  value = 'sensitive';
  await assert.rejects(run({name:'mouse',x:10,y:10}),{code:'element_not_allowed'});
  assert.ok(!calls.some(([name]) => name === 'Input.dispatchMouseEvent'));
  value = 'submit';
  await assert.rejects(run({name:'mouse',ref:'e1'}),{code:'user_confirmation_required'});
  assert.ok(!calls.some(([name]) => name === 'Input.dispatchMouseEvent'));
  permit = true;
  value = 'normal';
  assert.ok((await run({name:'mouse',ref:'e1',count:2,button:'right'})).ok);
  assert.deepEqual(calls.filter(([method,args]) => method === 'Input.dispatchMouseEvent' && args.type === 'mouseReleased')
    .map(([,args]) => [args.button,args.clickCount]), [['right',1],['right',2]]);
  assert.equal((await run({name:'upload',ref:'e1'})).count,1);
  assert.deepEqual(calls.find(([method]) => method === 'DOM.setFileInputFiles'), ['DOM.setFileInputFiles',{backendNodeId:4,files:[file]},'child-frame']);
  console.log('Runtime browser action policy and CDP dispatch: 14/14');
})().catch(error => { console.error(error); process.exitCode = 1; });
