/* Offline presentation/fault fixture in a separate sandboxed window. It loads
 * production HTML/CSS/modules; its explicitly synthetic bridge never writes
 * preferences or invokes native IPC. Native behavior is tested by desktop.cjs. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function contrastSample(selector, property = 'color', outside = false) {
  const element = document.querySelector(selector), style = getComputedStyle(element);
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = css => {
    context.clearRect(0, 0, 1, 1); context.fillStyle = css; context.fillRect(0, 0, 1, 1);
    const values = [...context.getImageData(0, 0, 1, 1).data]; values[3] /= 255; return values;
  };
  const over = (top, bottom) => top.slice(0, 3).map((value, index) => value * top[3] + bottom[index] * (1 - top[3])).concat(1);
  const chain = []; for (let node = outside ? element.parentElement : element; node; node = node.parentElement) chain.unshift(node);
  let background = [255, 255, 255, 1];
  for (const node of chain) background = over(rgba(getComputedStyle(node).backgroundColor), background);
  const foreground = over(rgba(style[property]), background);
  const luminance = color => color.slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
  const a = luminance(foreground), b = luminance(background);
  return { selector, property, css: style[property], foreground, background, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
}

async function runSystemStates({ BrowserWindow, origin, out, report, check }) {
  const window = new BrowserWindow({ show: true, width: 900, height: 700,
    webPreferences: { partition: 'system-settings-presentation', sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const read = expression => window.webContents.executeJavaScript(expression, true);
  async function until(expression) {
    for (let n = 0; n < 200; n++) { if (await read(expression)) return; await sleep(40); }
    throw Error('presentation fixture did not settle: ' + expression);
  }
  async function point(selector, down = false) {
    window.show(); window.focus(); window.webContents.focus();
    const point = await read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point }); await sleep(180);
    if (down) window.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
    return point;
  }
  async function click(selector) {
    const position = await point(selector, true);
    window.webContents.sendInputEvent({ type: 'mouseUp', ...position, button: 'left', clickCount: 1 }); await sleep(80);
  }
  async function key(keyCode, modifiers = []) {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await sleep(70);
  }
  async function shot(name) {
    const image = await window.webContents.capturePage(); assert.ok(!image.isEmpty());
    const file = name + '.png'; fs.writeFileSync(path.join(out, file), image.toPNG());
    report.screenshots.push({ file, fixture: 'synthetic-bridge-production-css', pixels: image.getSize() });
  }
  const sample = (selector, property, outside) => read(`(${contrastSample.toString()})(${JSON.stringify(selector)},${JSON.stringify(property || 'color')},${Boolean(outside)})`);
  const awake = 'button[aria-label="保持电脑唤醒"]', refresh = '#system-cache-actions button:first-child';
  const storageSummary = '#system-storage-details > summary';
  const bucketIds = ['default-session-http-cache', 'default-session-code-cache', 'browser-memory-http-cache', 'runtime-memory-http-cache'];
  const bucketLabels = ['主窗口 HTTP 磁盘缓存', '主窗口编译代码缓存', '内置浏览器 HTTP 内存缓存', 'Runtime 浏览器 HTTP 内存缓存'];
  const measure = (status, bytes, diskBytes, memoryBytes, sizes) => ({
    ok: status !== 'unknown', scope: 'system-cache-p2', status, bytes, diskBytes, memoryBytes,
    buckets: sizes.map((size, index) => ({ id: bucketIds[index], bytes: size, cacheBytes: size,
      status: size === null ? 'unknown' : size === 0 ? 'empty' : 'ready' })),
    ...(status === 'unknown' ? { error: '缓存统计失败，请重试。' } : { ticket: 'offline-presentation-ticket' }),
  });
  const readyCache = measure('ready', 4096, 3072, 1024, [2048, 1024, 1024, 0]);
  const zeroCache = measure('empty', 0, 0, 0, [0, 0, 0, 0]);
  const cases = [
    { result: measure('unknown', null, null, null, [null, null, null, null]),
      summary: '统计失败', sizes: Array(4).fill('统计失败') },
    { result: measure('unknown', null, null, 0, [null, 4096, 0, 0]),
      summary: '部分不可用 · 磁盘 大小未知 · 内存 0 B', sizes: ['统计失败', '4 KiB', '0 B', '0 B'] },
    { result: zeroCache, summary: '0 B', sizes: Array(4).fill('0 B') },
  ];
  const cacheSummary = "document.querySelector('#system-cache-size').textContent";
  const cacheRows = "[...document.querySelectorAll('#system-storage-details[open] .system-cache-breakdown > p')].slice(0,4).map(row=>row.innerText)";
  async function checkBuckets(label, sizes) {
    assert.deepEqual(await read(cacheRows), sizes.map((size, index) => `${bucketLabels[index]}：${size}`), label);
    check(label + ' shows the four cache buckets in expanded storage details', true);
  }
  report.presentation = { contrasts: [], states: [], sharedComparison: [], nonTextObservations: [] };
  try {
    await window.loadURL(origin);
    await until("typeof document.querySelector('#navSystem')?.onclick === 'function'");
    await read(`window.systemFixture={cache:${JSON.stringify(readyCache)},failSave:false,pending:false,clears:0,
      snapshot:{persistence:'saved',effective:{keepAwake:false,preventDisplaySleep:false,closeBehavior:'quit'},capabilities:{power:true,tray:true,cache:true},browserDirectory:'C:\\Offline fixture\\Electron profile',error:''}};
      window.piGuiDesktop={systemSettings:{
        state:async()=>({ok:true,snapshot:systemFixture.snapshot}),
        set:async(key,value)=>{if(systemFixture.pending)await new Promise(resolve=>systemFixture.release=resolve);
          if(systemFixture.failSave){systemFixture.snapshot.error='系统设置未保存，请重试。';return{ok:false,snapshot:systemFixture.snapshot};}
          systemFixture.snapshot.error='';systemFixture.snapshot.effective[key]=value;return{ok:true,snapshot:systemFixture.snapshot};},
        measureCache:async()=>systemFixture.cache,
        clearCache:async()=>{systemFixture.clears++;systemFixture.cache=${JSON.stringify(zeroCache)};return{ok:true,status:'cleared',bytes:0};},quit:async()=>({ok:true})}};
      const fetchFromServer=window.fetch.bind(window);
      window.fetch=(url,options)=>{
        if(url==='/api/system/storage') return Promise.resolve(Response.json({ok:true,storage:{
          dataDirectory:'C:/Offline fixture/App data',source:'environment',
          piAgentDirectory:'C:/Offline fixture/Pi Agent',piAgentSource:'environment'}}));
        if(url==='/api/diagnostics') return Promise.resolve(Response.json({ok:true,diagnostics:{
          system:{platform:'win32',arch:'x64',node:'Fixture Node'},bridge:{piRunning:true},checks:[]}}));
        return fetchFromServer(url,options);
      };
      document.querySelector('#navGlobalMore').click();document.querySelector('#navSystem').click();`);
    await until("!!document.querySelector('.system-settings-card') && !document.querySelector('button[aria-label=\"保持电脑唤醒\"]').disabled");
    window.setContentSize(700, 600);
    for (const theme of ['dark', 'light']) {
      await read(`document.documentElement.dataset.theme=${JSON.stringify(theme)};systemFixture.failSave=false;systemFixture.cache=${JSON.stringify(readyCache)};`);
      await click(refresh);
      check(theme + ' collapsed storage displays the measured cache total', await read(`${cacheSummary}==='4 KiB' && !document.querySelector('#system-storage-details').open`));
      await click(storageSummary);
      await checkBuckets(theme + ' measured cache', ['2 KiB', '1 KiB', '1 KiB', '0 B']);
      for (const selector of ['.system-heading h2', '#system-runtime-diagnostics > summary', '.ds-settings-row-label', '.system-path', '.system-path-detail span', '#system-cache-actions .danger']) {
        const value = { theme, state: 'default', ...await sample(selector) }; report.presentation.contrasts.push(value);
        check(theme + ' composited text AA ' + selector, value.ratio >= 4.5);
      }
      await point(refresh);
      check(theme + ' real pointer Hover uses shared action', await read(`document.querySelector('${refresh}').matches(':hover')`));
      report.presentation.contrasts.push({ theme, state: 'hover', ...await sample(refresh) });
      const position = await point(refresh, true); await sleep(160);
      check(theme + ' real pointer Pressed has active feedback', await read(`document.querySelector('${refresh}').matches(':active') && getComputedStyle(document.querySelector('${refresh}')).transform!=='none'`));
      report.presentation.contrasts.push({ theme, state: 'pressed', ...await sample(refresh) });
      window.webContents.sendInputEvent({ type: 'mouseUp', ...position, button: 'left', clickCount: 1 });
      await click(awake); await key('Tab', ['shift']);
      const focusSelector = 'button[aria-label="保持电脑唤醒提示"]';
      await until(`document.activeElement.matches(${JSON.stringify(focusSelector)})`);
      const ring = { theme, state: 'keyboard-focus', ...await sample(focusSelector, 'outlineColor', true) };
      report.presentation.contrasts.push(ring);
      check(theme + ' real keyboard focus has composited non-text AA', ring.ratio >= 3 && await read("document.activeElement.matches(':focus-visible')"));
      const off = await sample('button[aria-label="阻止屏幕休眠"]', 'borderTopColor', true);
      report.presentation.nonTextObservations.push({ theme, state: 'shared-switch-off-border', ...off, meetsAA: off.ratio >= 3 });
      await read('systemFixture.pending=true'); await click(awake);
      await until("!!systemFixture.release && document.querySelector('#system-preference-feedback').textContent.includes('正在保存')");
      check(theme + ' Loading preserves authoritative value and disables repeat', await read(`document.querySelector(${JSON.stringify(awake)}).disabled && document.querySelector(${JSON.stringify(awake)}).getAttribute('aria-checked')==='true'`));
      await shot('system-' + theme + '-loading');
      await read('systemFixture.pending=false;systemFixture.release()');
      await until("document.querySelector('#system-preference-feedback').textContent==='已保存。'");
      check(theme + ' Success follows confirmed state', await read(`document.querySelector(${JSON.stringify(awake)}).getAttribute('aria-checked')==='false'`));
      await read('systemFixture.failSave=true'); await click(awake);
      await until("document.querySelector('#system-preference-feedback').classList.contains('is-error')");
      const error = { theme, state: 'error', ...await sample('#system-preference-feedback') }; report.presentation.contrasts.push(error);
      check(theme + ' persistent Error has text AA and retry', error.ratio >= 4.5 && await read(`!document.querySelector(${JSON.stringify(awake)}).disabled && document.querySelector(${JSON.stringify(awake)}).getAttribute('aria-checked')==='false'`));
      await shot('system-' + theme + '-error'); await read('systemFixture.failSave=false');
      await click(storageSummary);
      for (const { result, summary, sizes } of cases) {
        await read(`window.systemFixture.cache=${JSON.stringify(result)}`);
        await click(refresh);
        check(theme + ' collapsed cache displays ' + summary + ' with retry and cleanup disabled', await read(`
          ${cacheSummary} === ${JSON.stringify(summary)} && !document.querySelector('#system-storage-details').open &&
          !document.querySelector('${refresh}').disabled && document.querySelector('#system-cache-actions .danger').disabled &&
          document.querySelector('#system-cache-feedback').classList.contains('is-error') === ${!result.ok}`));
        await click(storageSummary);
        await checkBuckets(theme + ' ' + summary, sizes);
        await click(storageSummary);
      }
      report.presentation.states.push({ theme, covered: ['default','hover','pressed','pointer-focus','focus-visible','disabled','loading','error','empty','success','selected'] });
    }
    // Explicit offline English labels, not a claim of product localization.
    await click(storageSummary);
    for (const theme of ['dark', 'light']) {
      await read(`{document.documentElement.dataset.theme=${JSON.stringify(theme)};
        document.querySelector('.system-heading h2').textContent='System';
        document.querySelector('${storageSummary}').textContent='Storage paths and cache details';
        const labels=new Map([['代理','Proxy configuration'],['代理地址','Custom proxy address'],['绕过列表','Proxy bypass addresses'],['网络宽松模式','Relaxed network mode'],['数据保存路径','Application data storage location'],['可清理缓存','Clearable browser cache'],['Electron 浏览器数据目录','Electron browser profile directory'],['Pi Agent 配置目录','Pi Agent configuration directory'],['用户项目目录','User project directories'],['保持电脑唤醒','Keep this computer awake'],['阻止屏幕休眠','Prevent automatic display sleep'],['关闭主窗口时','When closing the main window']]);
        document.querySelectorAll('.ds-settings-row-label > span:first-child').forEach(e=>{e.textContent=labels.get(e.textContent)||e.textContent});
        document.querySelector('#system-cache-actions button').textContent='Recalculate cache size';
        document.querySelector('#system-cache-actions .danger').textContent='Clear cache…';
        document.querySelector('[data-value="tray"] .ds-segment-label').textContent='Close to tray';
        document.querySelector('[data-value="quit"] .ds-segment-label').textContent='Quit application';
        document.querySelector('.settings-detail').scrollTop=0;}`);
      const bounds = await read(`(()=>{const host=document.querySelector('.settings-detail');return{overflow:host.scrollWidth>host.clientWidth+1,bad:[...document.querySelectorAll('.ds-settings-row')].filter(row=>{const r=row.getBoundingClientRect();return [...row.querySelectorAll('button,.system-path')].some(e=>{const b=e.getBoundingClientRect();return b.left<r.left-1||b.right>r.right+1})}).length}})()`);
      check(theme + ' narrow English long-label fixture keeps action bounds', !bounds.overflow && !bounds.bad);
      await shot('system-' + theme + '-english-top');
      await read("document.querySelector('.settings-detail').scrollTop=10000"); await shot('system-' + theme + '-english-bottom');
    }
    const geometry = selector => read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),s=getComputedStyle(e),r=e.getBoundingClientRect();return{height:r.height,font:s.fontSize,weight:s.fontWeight,radius:s.borderRadius}})()`);
    const systemSwitch = await geometry(awake), systemSegment = await geometry('[data-value="quit"]');
    await read("document.querySelector('#navAppearance').click()");
    await until("!!document.querySelector('.appearance-size-control .ds-segment-item') && !!document.querySelector('.ds-switch')");
    const otherSwitch = await geometry('.ds-switch'), otherSegment = await geometry('.appearance-size-control .ds-segment-item.is-active');
    report.presentation.sharedComparison.push({ systemSwitch, otherSwitch, systemSegment, otherSegment });
    check('System and General reuse equal switch/segment geometry and typography', JSON.stringify(systemSwitch) === JSON.stringify(otherSwitch) && JSON.stringify(systemSegment) === JSON.stringify(otherSegment));
  } finally { window.destroy(); }
}
module.exports = { runSystemStates, contrastSample };
