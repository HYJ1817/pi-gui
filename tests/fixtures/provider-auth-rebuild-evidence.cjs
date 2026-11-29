/* Read-only source identity for shared-worktree acceptance. Reports keep hashes,
 * never a raw diff, environment, credential file, or SDK payload. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
function sourceIdentity() {
  const files = [];
  function visit(relative) {
    const absolute = path.join(ROOT, relative);
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files.push(name);
      // Do not follow junctions or links into unrelated/real user data.
    }
  }
  visit('public'); visit('server'); visit('lib');
  files.push('package.json', 'tests/esm-bundle.cjs', 'tests/visual-harness.cjs', 'scripts/test-group-plan.mjs');
  for (const relative of ['tests', 'tests/fixtures']) {
    for (const name of fs.readdirSync(path.join(ROOT, relative))) {
      const file = path.join(ROOT, relative, name);
      if (/^provider-/u.test(name) && fs.lstatSync(file).isFile()) files.push(path.join(relative, name));
    }
  }
  const entries = [...new Set(files)].sort().map(file => ({ file: file.replace(/\\/gu, '/'), sha256: sha256(fs.readFileSync(path.join(ROOT, file))) }));
  return { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim(),
    digest: sha256(JSON.stringify(entries)), files: entries };
}
module.exports = { sourceIdentity, sha256 };
