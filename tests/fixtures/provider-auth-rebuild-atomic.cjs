/* TEMP fixture replacement only. The delay/Atomics pattern follows
 * scripts/ci-results.mjs; unlike its evidence writer, EACCES is not retryable.
 * Never unlink/rewrite/redirect a failed replacement or replay a native action.
 */
'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const DELAYS = Object.freeze([10, 25, 50, 100, 200]);
const TRANSIENT = new Set(['EPERM', 'EBUSY']);
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function replaceFixtureFile(pending, file, { io = fs, platform = process.platform, wait = pause, observe = () => {} } = {}) {
  function witness(name) {
    let stat;
    try { stat = io.lstatSync(name); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(Error('fixture_file_identity'), { code: 'fixture_file_identity' });
    return JSON.stringify([stat.dev, stat.ino, createHash('sha256').update(io.readFileSync(name)).digest('hex')]);
  }
  const source = witness(pending), target = witness(file);
  const diagnostic = { attempts: 0, retries: 0, waitMs: 0, codes: [], state: 'failed' };
  try {
    for (let attempt = 0; ; attempt++) {
      diagnostic.attempts++;
      try { io.renameSync(pending, file); diagnostic.state = 'replaced'; return; }
      catch (error) {
        diagnostic.codes.push(typeof error.code === 'string' && TRANSIENT.has(error.code) ? error.code : 'non-transient');
        if (platform !== 'win32' || !TRANSIENT.has(error.code) || attempt >= DELAYS.length) throw error;
        diagnostic.retries++; diagnostic.waitMs += DELAYS[attempt];
        wait(DELAYS[attempt]);
        // Another writer must not turn a delayed fault-control update into a
        // stale overwrite. Identity/bytes changes abort with the original error.
        if (witness(pending) !== source || witness(file) !== target) {
          diagnostic.state = 'identity-changed'; throw error;
        }
      }
    }
  } finally { observe(diagnostic); }
}
module.exports = { replaceFixtureFile, DELAYS };
