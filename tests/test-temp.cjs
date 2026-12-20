'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-fixture-lifetime-'));
const env = { ...process.env, TEMP: parent, TMP: parent, TMPDIR: parent };
try {
  const sibling = path.join(parent, 'pi-model-motion-other');
  fs.mkdirSync(sibling);
  fs.writeFileSync(path.join(sibling, 'sentinel'), 'safe');
  const run = (args, status) => {
    const child = spawnSync(process.execPath, args, { cwd: __dirname, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(child.status, status, child.stderr);
  };
  run(['external-files.cjs'], 0);
  assert.deepEqual(fs.readdirSync(parent), [path.basename(sibling)]);
  const setup = `
    const fs = require('node:fs');
    const { testTemp } = require('./fixtures/test-temp.cjs');
    const root = testTemp('pi-model-motion-', { evidence: true });
    fs.mkdirSync(root + '/application');
    fs.writeFileSync(root + '/application/readonly', 'fixture');
    fs.chmodSync(root + '/application/readonly', 0o444);
    fs.mkdirSync(root + '/evidence');
    fs.writeFileSync(root + '/evidence/report.json', '{}');
    fs.symlinkSync(${JSON.stringify(sibling)}, root + '/link', 'junction');
  `;
  for (const status of [0, 7]) {
    run(['-e', setup + 'process.exit(' + status + ')'], status);
    for (const name of fs.readdirSync(parent).filter(name => name !== path.basename(sibling))) {
      assert.deepEqual(fs.readdirSync(path.join(parent, name)), ['evidence']);
      assert.equal(fs.readFileSync(path.join(parent, name, 'evidence/report.json'), 'utf8'), '{}');
    }
  }
  assert.equal(fs.readdirSync(parent).length, 3);
  run(['-e', setup + `
    fs.renameSync(root, root + '-old');
    fs.mkdirSync(root);
    fs.writeFileSync(root + '/replacement', 'safe');
  `], 1);
  assert.ok(fs.readdirSync(parent).some(name => fs.existsSync(path.join(parent, name, 'replacement'))));
  run(['-e', setup + `
    fs.renameSync(root, root + '-old');
    fs.symlinkSync(${JSON.stringify(sibling)}, root, 'junction');
  `], 1);
  assert.equal(fs.readFileSync(path.join(sibling, 'sentinel'), 'utf8'), 'safe');
  run(['-e', `
    const { createWorld } = require('./fixtures/visual-replies-support.cjs');
    createWorld();
    createWorld({ manualCleanup: true });
  `], 0);
  const retained = fs.readdirSync(parent).filter(name => name.startsWith('pi-visual-replies-'));
  assert.equal(retained.length, 1);
  assert.ok(fs.existsSync(path.join(parent, retained[0], 'project-a')));
  run(['-e', `
    const root = require('./fixtures/test-temp.cjs').testTemp('pi-failed-setup-');
    require('node:fs').writeFileSync(root + '/partial', 'partial');
    throw Error('intentional setup failure');
  `], 1);
  assert.ok(!fs.readdirSync(parent).some(name => name.startsWith('pi-failed-setup-')));
  console.log('Test TEMP lifecycle passed');
} finally {
  fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
}
