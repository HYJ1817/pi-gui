'use strict';

const fs = require('node:fs');
const path = require('node:path');

const packaged = path.join(__dirname, 'lib', 'browser-runtime-contract.cjs');
module.exports = fs.existsSync(packaged) ? require(packaged) : require('../lib/browser-runtime-contract.cjs');
