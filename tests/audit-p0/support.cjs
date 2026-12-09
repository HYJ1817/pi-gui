'use strict';
// P0 probes are opt-in observations of known defects, not canonical safety tests.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

function inside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function fixture(label) {
  assert.match(label, /^[a-zA-Z0-9-]+$/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-audit-p0-' + label + '-'));
  assert.ok(inside(os.tmpdir(), root));
  assert.equal(fs.lstatSync(root).isSymbolicLink(), false);
  const resolve = (...parts) => {
    const target = path.resolve(root, ...parts);
    assert.ok(inside(root, target), 'fixture path must stay below its unique TEMP root');
    return target;
  };
  const mkdir = (...parts) => { const target = resolve(...parts); fs.mkdirSync(target, { recursive: true }); return target; };
  const write = (relative, data) => {
    const target = resolve(relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    return target;
  };
  // Preserve evidence in TEMP. Deliberately avoid recursive removal across test junctions.
  return { root, resolve, mkdir, write };
}

function snapshot(file) {
  try {
    const data = fs.readFileSync(file);
    return { exists: true, bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false };
    throw error;
  }
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

module.exports = { assert, fs, os, path, fixture, inside, snapshot, deferred };
