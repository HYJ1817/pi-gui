'use strict';
const fs = require('node:fs'), path = require('node:path');
module.exports = async ({ win, world, report, save, check, shot, until, click, key, read, visible }) => {
  const enter = async (selector, text) => {
    await click(selector);
    await key('A', ['control']);
    await win.webContents.debugger.sendCommand('Input.insertText', { text });
  };
  const keyValue = 'synthetic-' + require('node:crypto').randomUUID();
  const storage = path.join(world, 'agent/auth.json');
  const sibling = path.join(world, 'scratch-sibling');
  let cycles = 0;
  const churn = setInterval(() => { fs.mkdirSync(sibling); fs.rmdirSync(sibling); cycles++; }, 20);
  try {
    await read("document.querySelector('#navProviders').click();true");
    await click('.prov-btn-main');
    await click('.pm-service-tile[data-service-id="custom"]');
    await until(() => visible('[data-provider-api-key]:enabled'), 'inline credential input', 20000);
    await enter('[aria-label="服务名称"]', 'Fixture Local');
    await enter('[data-connection-base-url]', process.env.MOTION_MODEL_ORIGIN + '/v1');
    await enter('[data-custom-model-input]', 'fixture-model');
    await click('.pm-add-custom-model');
    await enter('[data-provider-api-key]', keyValue);
    await click('.pm-dialog-actions .pm-primary:enabled');
    await until(() => {
      try { return Object.values(JSON.parse(fs.readFileSync(storage, 'utf8'))).some(item => item.key === keyValue); }
      catch { return false; }
    }, 'native credential commit', 45000);
    check(cycles > 5, 'production native credential saved during sibling churn');
    check(!fs.readFileSync(path.join(world, 'agent/models.json'), 'utf8').includes(keyValue), 'synthetic key absent from models.json');
    await until(async () => !await visible('.pm-dialog-card'), 'saved dialog closes');
    await shot('credential-saved');
  } finally {
    clearInterval(churn);
    report.siblingCycles = cycles;
    save();
  }
};
