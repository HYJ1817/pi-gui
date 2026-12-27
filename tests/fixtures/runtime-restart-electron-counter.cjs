'use strict';
// Copied into the isolated workspace under a fresh name for each managed run.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const name = path.basename(__filename, '.cjs');
assert.match(name, /^restart-[a-f0-9-]{36}$/);
assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(__dirname));
const writer = randomUUID();
const pipe = net.createConnection('\\\\.\\pipe\\' + name, () => pipe.write(writer));
pipe.on('error', () => process.exit(2));
const file = name + '.jsonl';
const write = n => fs.appendFileSync(file, JSON.stringify({ writer, n }) + '\n');
let count = 0;
const timer = setInterval(() => {
  write(++count);
  console.log('tick ' + count);
  if (count === 60) {
    clearInterval(timer);
    write('done');
    pipe.end();
    pipe.unref();
  }
}, 140);
