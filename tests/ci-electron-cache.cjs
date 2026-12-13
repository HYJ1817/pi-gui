/* CI Electron 缓存的离线回归。
 *
 * 只验证纯逻辑：zip 名称、嵌套缓存查找、SHA256 校验、安装失败重试。
 * 不下载 Electron，不启动构建，也不依赖这台机器是否装过 Electron。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  const mod = await import(pathToFileURL(path.join(ROOT, 'scripts', 'prepare-electron-ci.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-ci-electron-cache-'));
  const name = mod.electronZipName('44.4.3', { platform: 'win32', arch: 'x64' });
  assert.equal(name, 'electron-v44.4.3-win32-x64.zip');

  try {
    const nested = path.join(tmp, 'cache', 'a', 'b');
    fs.mkdirSync(nested, { recursive: true });
    const zip = path.join(nested, name);
    fs.writeFileSync(zip, 'fixture-zip');
    assert.equal(mod.findElectronZip([tmp], name), zip);
    assert.equal(mod.findElectronZip([path.join(tmp, 'missing')], name), null);

    const digest = createHash('sha256').update('fixture-zip').digest('hex');
    assert.equal(mod.verifyElectronZip(zip, { [name]: digest }), true);
    assert.throws(() => mod.verifyElectronZip(zip, { [name]: '0'.repeat(64) }), /SHA256 mismatch/);
    assert.throws(() => mod.verifyElectronZip(zip, {}), /checksum is missing/);

    const repo = path.join(tmp, 'repo');
    const electron = path.join(repo, 'node_modules', 'electron');
    fs.mkdirSync(path.join(electron, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(electron, 'package.json'), JSON.stringify({ version: '44.4.3' }));
    fs.writeFileSync(path.join(electron, 'path.txt'), process.platform === 'win32' ? 'electron.exe' : 'electron');
    fs.writeFileSync(path.join(electron, 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), 'fixture');
    fs.writeFileSync(path.join(electron, 'checksums.json'), JSON.stringify({ [name]: digest }));

    // 构建入口按 lock 文件选取 Windows x64 原包，并只消费已校验的副本。
    const lock = path.join(repo, 'package-lock.json');
    fs.writeFileSync(lock, JSON.stringify({ packages: { 'node_modules/electron': { version: '44.4.3' } } }));
    const offline = { root: repo, zipDir: nested };
    let staged;
    const packed = await mod.withElectronZip(offline, dir => {
      staged = dir;
      assert.notEqual(dir, nested);
      fs.writeFileSync(zip, 'changed');
      return fs.readFileSync(path.join(dir, name), 'utf8');
    });
    assert.equal(packed, 'fixture-zip');
    assert.equal(fs.existsSync(staged), false);
    const rejectPack = () => assert.fail('invalid zip must not reach packager');
    await assert.rejects(mod.withElectronZip(offline, rejectPack), /SHA256 mismatch/);
    fs.renameSync(zip, path.join(nested, name.replace('x64', 'arm64')));
    await assert.rejects(mod.withElectronZip(offline, rejectPack), /ENOENT/);
    fs.writeFileSync(zip, 'fixture-zip');
    fs.writeFileSync(path.join(electron, 'checksums.json'), '{}');
    await assert.rejects(mod.withElectronZip(offline, rejectPack), /checksum is missing/);
    fs.writeFileSync(path.join(electron, 'checksums.json'), JSON.stringify({ [name]: digest }));
    fs.writeFileSync(lock, JSON.stringify({ packages: { 'node_modules/electron': { version: '40.0.0' } } }));
    await assert.rejects(mod.withElectronZip(offline, rejectPack), /version mismatch/);
    fs.writeFileSync(lock, JSON.stringify({ packages: { 'node_modules/electron': { version: '44.4.3' } } }));
    await assert.rejects(mod.withElectronZip(offline, async dir => {
      staged = dir;
      throw Error('packager failed');
    }), /packager failed/);
    assert.equal(fs.existsSync(staged), false);
    const cache = path.join(tmp, 'cache');
    const noCache = { root: repo, cacheRoot: path.join(tmp, 'empty'), defaultCache: null, log: () => {} };
    await assert.rejects(mod.prepareElectronRuntime(noCache), /fresh install/);
    const hostName = mod.electronZipName('44.4.3');
    const hostZip = path.join(nested, hostName);
    fs.writeFileSync(hostZip, 'fixture-zip');
    fs.writeFileSync(path.join(electron, 'checksums.json'), JSON.stringify({ [hostName]: digest }));
    const result = await mod.prepareElectronRuntime({
      root: repo,
      cacheRoot: cache,
      mirror: '',
      run: () => { throw new Error('installed Electron must not be downloaded again'); },
      sleep: async () => {},
      log: () => {},
    });
    assert.equal(result.zip, hostZip);
    assert.equal(result.zipDir, path.dirname(zip));

    const bare = path.join(tmp, 'bare');
    fs.mkdirSync(path.join(bare, 'node_modules', 'electron'), { recursive: true });
    fs.writeFileSync(path.join(bare, 'node_modules', 'electron', 'package.json'), JSON.stringify({ version: '44.4.3' }));
    fs.writeFileSync(path.join(bare, 'node_modules', 'electron', 'checksums.json'), JSON.stringify({ [name]: digest }));
    let attempts = 0;
    const waits = [];
    await assert.rejects(() => mod.prepareElectronRuntime({
      root: bare,
      cacheRoot: path.join(tmp, 'empty-cache'),
      attempts: 3,
      mirror: '',
      run: () => { attempts += 1; return { status: 1 }; },
      sleep: async ms => { waits.push(ms); },
      log: () => {},
    }), /已重试 3 次/);
    assert.equal(attempts, 3);
    assert.deepEqual(waits, [5000, 10000]);

    const mirrorRepo = path.join(tmp, 'mirror-repo');
    const mirrorElectron = path.join(mirrorRepo, 'node_modules', 'electron');
    fs.mkdirSync(path.join(mirrorElectron, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(mirrorElectron, 'package.json'), JSON.stringify({ version: '44.4.3' }));
    const mirrorCache = path.join(tmp, 'mirror-cache');
    fs.mkdirSync(mirrorCache, { recursive: true });
    const mirrorZip = path.join(mirrorCache, hostName);
    fs.writeFileSync(mirrorZip, 'mirror-zip');
    fs.writeFileSync(path.join(mirrorElectron, 'checksums.json'), JSON.stringify({
      [hostName]: createHash('sha256').update('mirror-zip').digest('hex'),
    }));
    const mirrorEnv = [];
    let mirrorAttempts = 0;
    const mirrorRun = (command, args, options) => {
      mirrorAttempts += 1;
      const keys = Object.keys(options.env).map(key => key.toLowerCase());
      assert.equal(keys.some(key => key.endsWith('electron_use_remote_checksums')), false);
      assert.equal(keys.includes('electron_override_dist_path'), false);
      assert.equal(keys.filter(key => key === 'electron_install_arch').length, 1);
      assert.equal(options.env.ELECTRON_INSTALL_ARCH, process.arch);
      assert.equal(options.env.electron_config_cache, mirrorCache);
      if (!options.env.ELECTRON_MIRROR) return { status: 1 };
      mirrorEnv.push(options.env.ELECTRON_MIRROR);
      const executable = process.platform === 'win32' ? 'electron.exe' : 'electron';
      fs.writeFileSync(path.join(mirrorElectron, 'path.txt'), executable);
      fs.writeFileSync(path.join(mirrorElectron, 'dist', executable), 'fixture');
      return { status: 0 };
    };
    const mirrored = await mod.prepareElectronRuntime({
      root: mirrorRepo,
      cacheRoot: mirrorCache,
      env: { ELECTRON_USE_REMOTE_CHECKSUMS: 'true', NPM_CONFIG_ELECTRON_USE_REMOTE_CHECKSUMS: '1',
        electron_override_dist_path: tmp, electron_install_arch: 'arm64', ELECTRON_CONFIG_CACHE: tmp },
      attempts: 2,
      mirror: 'https://mirror.invalid/electron/',
      run: mirrorRun,
      sleep: async () => {},
      log: () => {},
    });
    assert.equal(mirrorAttempts, 3);
    assert.deepEqual(mirrorEnv, ['https://mirror.invalid/electron/']);
    assert.equal(mirrored.zip, mirrorZip);

    if (process.platform === 'win32' && process.arch === 'x64') {
      const dist = path.join(electron, 'dist');
      const install = async machine => {
        fs.rmSync(dist, { recursive: true, force: true });
        fs.rmSync(path.join(electron, 'path.txt'), { force: true });
        return mod.prepareElectronRuntime({
          ...noCache, cacheRoot: fs.mkdtempSync(path.join(tmp, 'clean-')),
          run() {
            fs.mkdirSync(dist);
            const pe = Buffer.alloc(256);
            pe.write('MZ');
            pe.writeUInt32LE(128, 60);
            pe.write('PE', 128);
            pe.writeUInt16LE(machine, 132);
            fs.writeFileSync(path.join(dist, 'electron.exe'), pe);
            fs.writeFileSync(path.join(dist, 'version'), '44.4.3');
            fs.writeFileSync(path.join(electron, 'path.txt'), 'electron.exe');
            return { status: 0 };
          },
        });
      };
      await assert.rejects(install(0xaa64), /x64/);
      const rebuilt = await install(0x8664);
      await mod.withElectronZip({ root: repo, zipDir: rebuilt.zipDir }, dir => {
        assert.equal(fs.readFileSync(path.join(dir, name)).subarray(0, 2).toString(), 'PK');
      });
      fs.appendFileSync(rebuilt.zip, 'tampered');
      await assert.rejects(mod.withElectronZip({ root: repo, zipDir: rebuilt.zipDir }, rejectPack), /SHA256 mismatch/);
    }

    console.log('ci-electron-cache: zip discovery, checksum guard, retry and mirror fallback verified');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
