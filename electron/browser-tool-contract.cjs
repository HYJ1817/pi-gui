'use strict';

const fs = require('node:fs');
const path = require('node:path');

const packaged = path.join(__dirname, 'extensions', 'pi-gui-browser', 'runtime-contract.cjs');
module.exports = fs.existsSync(packaged) ? require(packaged) : require('../extensions/pi-gui-browser/runtime-contract.cjs');
