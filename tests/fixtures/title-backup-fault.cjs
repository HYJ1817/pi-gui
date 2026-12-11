'use strict';
const fs = require('node:fs');
const path = require('node:path');

function failBackupRename(code, observed = () => {}) {
  const rename = fs.renameSync, read = fs.readFileSync;
  const helper = path.resolve(__dirname, '../../server/secure-files-native.ps1');
  const status = { EIO: '0x45d', EACCES: '0x5', EPERM: '0xc0000022', EEXIST: '0xc0000035' };
  const gate = '/* SECURE_FILES_BACKUP_BEFORE_RENAME */';
  fs.readFileSync = (file, ...args) => {
    const original = read(file, ...args);
    if (file !== helper) return original;
    const source = original.toString('utf8');
    if (!source.includes(gate)) return original;
    observed();
    return Buffer.from(source.replace(gate, `if(destination!=null)Refuse("secure_files_refused","fixture_backup_rename",${status[code]});` + gate));
  };
  fs.renameSync = (source, destination) => {
    if (String(destination).includes('.corrupt-')) {
      observed();
      throw Object.assign(new Error(code), { code });
    }
    return rename(source, destination);
  };
  return () => { fs.renameSync = rename; fs.readFileSync = read; };
}

module.exports = { failBackupRename };
