'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

if (process.argv.includes('--check-driver')) {
  new (require('node:vm').Script)(fs.readFileSync(__filename, 'utf8'), { filename: __filename });
  console.log('Execution step float Chromium driver: 1/1');
  process.exit(0);
}

const root = path.resolve(__dirname, '../public');
const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-execution-float-chromium-'));
const profile = path.join(scratch, 'profile');
fs.mkdirSync(profile);

async function probe() {
  const { updateThinkingFloatText, setThinkingFloatPaused } = await import('/thinking-float.js');
  const { renderEntry, updateEntry } = await import('/tool-view.js');
  const { makeEntry } = await import('/tool-model.js');
  const { iconMarkup } = await import('/ui/icons.js');
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const assertions = [];
  const check = (name, condition) => { if (!condition) throw new Error(name); assertions.push(name); };
  document.body.replaceChildren();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;overflow:auto;padding:32px;background:var(--ds-surface-base);color:var(--ds-text-primary)';
  const heading = document.createElement('h2'); heading.textContent = '执行步骤浮字 · 原位字宽与状态检查'; host.append(heading);
  const thread = document.createElement('div'); thread.className = 'thread'; host.append(thread);
  document.body.append(host);
  await document.fonts.ready;
  const cases = ['AV office ffi fi  two  spaces e\u0301 👩‍💻，中文标点。', '读取 src/文件.ts · 第 1–120 行',
    'Review architecture and execution details in office/AV.ts: 123–456',
    '长路径 src/工程/执行时间线/真实活动步骤/保留单行截断及标点.ts '.repeat(7)];
  const measure = element => {
    const rect = element.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(element);
    return { width: rect.width, height: rect.height, top: rect.top, left: rect.left,
      textWidth: range.getBoundingClientRect().width, scrollWidth: element.scrollWidth,
      lineHeight: getComputedStyle(element).lineHeight, whiteSpace: getComputedStyle(element).whiteSpace,
      textOverflow: getComputedStyle(element).textOverflow };
  };
  const results = [];
  for (const [index, text] of cases.entries()) {
    const entry = { ...makeEntry({ toolCallId: 'case-' + index, toolName: index % 2 ? 'read' : 'bash', args: {} }),
      summary: text, fromHistory: true };
    const node = renderEntry(entry); thread.append(node);
    await document.fonts.ready;
    const before = measure(node._tl.arg), beforeRow = measure(node);
    updateEntry(node, { ...entry, fromHistory: false });
    await frame();
    const after = measure(node._tl.arg), afterRow = measure(node);
    for (const key of ['width', 'height', 'left', 'top']) {
      check('case ' + index + ' unchanged ' + key, Math.abs(before[key] - after[key]) < .02);
    }
    check('case ' + index + ' original text/white-space retained', node._tl.arg.textContent === text && before.whiteSpace === after.whiteSpace);
    check('case ' + index + ' original row dimensions retained', beforeRow.width === afterRow.width && beforeRow.height === afterRow.height);
    check('case ' + index + ' original truncation retained', before.textOverflow === after.textOverflow
      && (before.textWidth > before.width) === (after.textWidth > after.width));
    results.push({ text, before, after, rowHeight: beforeRow.height });
  }
  const node = thread.querySelector('.tl-item');
  const arg = node._tl.arg;
  const glyphs = [...arg.children];
  const animation = glyphs[0].getAnimations()[0];
  check('inline original text has real CSS animation', Boolean(animation));
  const initialTime = animation.currentTime;
  await new Promise(resolve => setTimeout(resolve, 160));
  updateThinkingFloatText(arg, arg.textContent + ' streamed continuation', true);
  await frame();
  check('streaming preserves all original glyph DOM identities', glyphs.every((glyph, index) => arg.children[index] === glyph));
  check('streaming preserves CSSAnimation identity and increasing time', glyphs[0].getAnimations()[0] === animation && animation.currentTime > initialTime);
  const selected = document.createRange();
  selected.setStart(glyphs[1].firstChild, 0); selected.setEnd(glyphs[9].firstChild, glyphs[9].textContent.length);
  const selection = getSelection(); selection.removeAllRanges(); selection.addRange(selected);
  const selectedText = selection.toString();
  updateThinkingFloatText(arg, arg.textContent + ' selected continuation', true);
  check('real Chromium selection survives stream increment', selection.toString() === selectedText);
  const link = document.createElement('a'); link.href = '#fixture-file'; link.textContent = 'fixture.ts';
  const linked = document.createElement('div'); linked.append('读取 ', link, ' 文件'); thread.append(linked);
  const preceding = document.createElement('span'); preceding.textContent = '读取 '; linked.firstChild.replaceWith(preceding);
  updateThinkingFloatText(preceding, preceding.textContent, true);
  check('inline file link retains original node/href and text', linked.querySelector('a') === link && link.getAttribute('href') === '#fixture-file' && linked.textContent === '读取 fixture.ts 文件');
  const think = document.createElement('details');
  think.className = 'ui2-runtime-thinking';
  const summary = document.createElement('summary'); summary.className = 'ui2-runtime-thinking-head';
  const icon = document.createElement('span'); icon.className = 'think-icon'; icon.innerHTML = iconMarkup('brain');
  const preview = document.createElement('span'); preview.className = 'ui2-runtime-thinking-preview';
  const reasoning = '分析 AV office、读取边界及多字节 e\u0301 👩‍💻';
  preview.textContent = reasoning; summary.append(icon, preview); think.append(summary); thread.append(think);
  updateThinkingFloatText(preview, reasoning, true);
  window.__floatAccessibleReasoning = reasoning;
  setThinkingFloatPaused(host, true);
  await frame();
  check('approval pause stops all CSS animation immediately', host.querySelectorAll('.thinking-float-ch').length > 0
    && [...host.querySelectorAll('.thinking-float-ch')].every(glyph => getComputedStyle(glyph).animationName === 'none' && getComputedStyle(glyph).top === '0px'));
  setThinkingFloatPaused(host, false);
  await frame();
  const perfLabel = document.createElement('span'); thread.append(perfLabel);
  updateThinkingFloatText(perfLabel, 'long stream ', true);
  const perfGlyph = perfLabel.firstChild;
  const started = performance.now();
  for (let index = 0; index < 2000; index++) updateThinkingFloatText(perfLabel, 'long stream ' + '内容 '.repeat(index % 60 + 1), true);
  const duration = performance.now() - started;
  check('2000 stream updates retain original leading glyph', perfLabel.firstChild === perfGlyph);
  check('2000 bounded preview updates finish under 3000ms', duration < 3000);
  perfLabel.remove();
  selection.removeAllRanges();
  window.__floatProbe = { host, preview };
  return { assertions, cases: results, durationMs: duration, animationCurrentTime: animation.currentTime,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio }, selection: selectedText };
}

async function main() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const target = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!target.startsWith(root + path.sep) || !fs.statSync(target, { throwIfNoEntry: false })?.isFile()) {
      response.writeHead(404); response.end(); return;
    }
    const extension = path.extname(target);
    response.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' })[extension] || 'application/octet-stream');
    const content = fs.readFileSync(target);
    response.end(extension === '.html' ? content.toString().replace('<script type="module" src="/app.js"></script>', '') : content);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync',
    '--disable-component-update', '--disable-background-networking', '--disable-default-apps', '--metrics-recording-only',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, origin], { stdio: 'ignore', windowsHide: true });
  let socket;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 100 && !fs.existsSync(portFile); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    const port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    let sequence = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!pending.has(message.id)) return;
      const task = pending.get(message.id); pending.delete(message.id);
      if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result?.value;
    };
    await send('Page.enable');
    const reports = [];
    for (const width of [700, 1320]) for (const theme of ['light', 'dark']) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
      await send('Page.navigate', { url: origin });
      for (let attempt = 0; attempt < 80; attempt++) {
        if (await evaluate('document.readyState === "complete"').catch(() => false)) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      await evaluate('document.documentElement.dataset.theme = ' + JSON.stringify(theme));
      const report = await evaluate('(' + probe.toString() + ')()');
      const accessibility = await send('Accessibility.getFullAXTree');
      assert.ok(accessibility.nodes.some(node => node.role?.value === 'DisclosureTriangle'
        && node.name?.value.includes('分析 AV office、读取边界及多字节 e\u0301 👩‍💻')), 'thinking summary retains the full accessible sentence');
      report.assertions.push('thinking summary retains whole accessible sentence');
      report.theme = theme;
      const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(scratch, width + '-' + theme + '.png'), Buffer.from(image.data, 'base64'));
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      const reduced = await evaluate('[...document.querySelectorAll(".thinking-float-text > .thinking-float-ch")].every(node => getComputedStyle(node).animationName === "none" && getComputedStyle(node).top === "0px")');
      assert.equal(reduced, true, 'reduced-motion stops all float glyphs'); report.assertions.push('reduced-motion stops all float glyphs');
      await send('Emulation.setEmulatedMedia', { features: [] });
      reports.push(report);
    }
    const result = { browser: await send('Browser.getVersion'), source: root, reports,
      assertions: reports.reduce((count, report) => count + report.assertions.length, 0), scratch };
    fs.writeFileSync(path.join(scratch, 'report.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ checks: result.assertions, scratch, timings: reports.map(report => report.durationMs) }));
    await send('Browser.close').catch(() => {});
  } finally {
    socket?.close();
    if (chrome.exitCode === null) chrome.kill();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); console.error('Evidence: ' + scratch); process.exitCode = 1; });
