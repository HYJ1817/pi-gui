'use strict';
// Only register roots minted here. Never discover old fixtures by prefix or
// accept a caller's existing path. One exit hook also covers early setup errors.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const owned = new Map();

function cleanup() {
  for (const [root, { identity, evidence }] of owned) {
    try {
      const current = fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
      if (!current) continue;
      if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino ||
          current.birthtimeNs !== identity.birthtimeNs || fs.realpathSync(root) !== root) {
        throw Error('fixture identity changed');
      }
      const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
      if (!evidence) {
        fs.rmSync(root, options);
        continue;
      }
      // Desktop drivers publish these paths for independent review.
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const file = path.join(root, entry.name);
        if (entry.isDirectory() && entry.name === 'evidence' && fs.readdirSync(file).length) continue;
        if (entry.isFile() && ['report.json', 'results.json', 'safety.json'].includes(entry.name)) continue;
        fs.rmSync(file, options);
      }
      if (!fs.readdirSync(root).length) fs.rmdirSync(root);
    } catch (error) {
      console.error('Test TEMP cleanup failed:', path.basename(root), error.code || 'identity_changed');
      process.exitCode ||= 1;
    }
  }
}

function testTemp(prefix, { evidence = false } = {}) {
  if (!/^pi-[a-z0-9-]+-$/.test(prefix)) throw Error('invalid test prefix');
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, prefix));
  const identity = fs.lstatSync(root, { bigint: true });
  if (!identity.isDirectory() || fs.realpathSync(root) !== root) throw Error('invalid fixture root');
  if (!owned.size) process.once('exit', cleanup);
  owned.set(root, { identity, evidence });
  return root;
}

module.exports = { testTemp };
