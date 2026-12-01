/* Local byte scanning; never prints a filename, content, key, or SDK payload. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const fail = code => { throw Object.assign(Error(code), { safeCode: code }); };
function contained(root, file) {
  const rel = path.relative(root, file);
  return rel === '' || !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}
function assertLocalPath(root, file) {
  root = path.resolve(root); file = path.resolve(file);
  if (!contained(root, file) || fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== root) fail('fixture_path_unverified');
  let current = root;
  for (const part of path.relative(root, file).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink() || !contained(root, fs.realpathSync(current))) fail('fixture_link_rejected');
  }
  return file;
}
function readLocal(root, file, maxBytes = 32 * 1024 * 1024) {
  file = assertLocalPath(root, file);
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.size > maxBytes || before.nlink > 1) fail('fixture_file_unreadable');
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd);
    if (before.ino !== opened.ino || before.dev !== opened.dev || !opened.isFile() || opened.size > maxBytes) fail('fixture_file_changed');
    const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd);
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || bytes.length !== opened.size) fail('fixture_file_changed');
    return bytes;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function scanIsolation(root, key, provider, { io = fs, maxFileBytes = 64 * 1024 * 1024, maxBytes = 512 * 1024 * 1024, maxFiles = 10000 } = {}) {
  const result = { regularFiles: 0, bytesScanned: 0, matches: 0, unknown: 0, linksRejected: 0, confirmed: false, publicProviderSentinel: key === provider };
  const needle = typeof key === 'string' && key && key !== provider ? Buffer.from(key) : null;
  const isSameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
  function visit(file) {
    let fd;
    try {
      const stat = io.lstatSync(file);
      if (stat.isSymbolicLink()) { result.linksRejected++; result.unknown++; return; }
      if (!contained(root, io.realpathSync(file))) { result.unknown++; return; }
      if (stat.isDirectory()) {
        const before = io.readdirSync(file).sort();
        for (const name of before) visit(path.join(file, name));
        if (JSON.stringify(before) !== JSON.stringify(io.readdirSync(file).sort())) result.unknown++;
        return;
      }
      if (!stat.isFile() || stat.nlink > 1 || stat.size > maxFileBytes || result.regularFiles >= maxFiles || result.bytesScanned + stat.size > maxBytes) { result.unknown++; return; }
      fd = io.openSync(file, io.constants.O_RDONLY | (io.constants.O_NOFOLLOW || 0));
      const opened = io.fstatSync(fd);
      if (!opened.isFile() || !isSameFile(stat, opened)) { result.unknown++; return; }
      const buffer = Buffer.alloc(65536);
      let previous = Buffer.alloc(0), bytes = 0, matched = false;
      for (;;) {
        const n = io.readSync(fd, buffer, 0, buffer.length, null);
        if (!n) break;
        bytes += n;
        if (bytes > maxFileBytes || result.bytesScanned + bytes > maxBytes) { result.unknown++; return; }
        if (needle) {
          const part = Buffer.concat([previous, buffer.subarray(0, n)]);
          if (part.includes(needle)) matched = true;
          previous = Buffer.from(part.subarray(Math.max(0, part.length - needle.length + 1)));
        }
      }
      result.regularFiles++; result.bytesScanned += bytes;
      if (matched) result.matches++;
      if (bytes !== opened.size || !isSameFile(opened, io.fstatSync(fd)) || !isSameFile(opened, io.lstatSync(file))) result.unknown++;
    } catch { result.unknown++; }
    finally { if (fd !== undefined) { try { io.closeSync(fd); } catch { result.unknown++; } } }
  }
  root = path.resolve(root);
  try {
    if (io.realpathSync(root) !== root || io.lstatSync(root).isSymbolicLink()) result.unknown++;
    else visit(root);
  } catch { result.unknown++; }
  result.confirmed = result.regularFiles > 0 && result.unknown === 0 && result.matches === 0;
  return result;
}
function safeReport(report, key, provider) {
  if (typeof key === 'string' && key && key !== provider && JSON.stringify(report).includes(key)) {
    // Never delete one property and keep the original possibly secret-bearing
    // object. Even detail/transition/model/error fields may contain the key.
    const minimal = { version: 2, completed: false, failure: { code: 'evidence_secret_leak' }, privacy: { secretLeak: true, publicProviderSentinel: false } };
    return JSON.stringify(minimal).includes(key) ? {} : minimal;
  }
  return report;
}
function writeEvidence(world, report, key, provider, options) {
  const directory = assertLocalPath(world, path.join(world, 'evidence'));
  const file = path.join(directory, 'summary.json');
  if (fs.existsSync(file)) readLocal(world, file);
  let out = safeReport(report, key, provider);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
  const scan = scanIsolation(world, key, provider, options);
  if (scan.matches) out = safeReport({ ...out, secret: key }, key, provider);
  if (out !== report) out = { ...out, completed: false };
  out.privacy = { ...(out.privacy || {}), scan, publicProviderSentinel: key === provider };
  out.completed = out.completed === true && scan.confirmed;
  out = safeReport(out, key, provider);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
  return out;
}
module.exports = { contained, assertLocalPath, readLocal, scanIsolation, safeReport, writeEvidence };
