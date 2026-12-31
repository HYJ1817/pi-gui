'use strict';
// Offline, single page preview. Load only an explicit set of local UI resources.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildSync } = require('esbuild');
const ui = path.resolve(__dirname, '../../public');
function build(out) {
  fs.mkdirSync(out, { recursive: true });
  const css = ['tokens', 'ui/surface-materials', 'ui/primitives', 'styles', 'ui3-composer', 'ui3-model']
    .map(name => fs.readFileSync(path.join(ui, name + '.css'), 'utf8')).join('\n')
    .replaceAll('url("/fonts/', 'url("fonts/');
  for (const [, relative] of css.matchAll(/url\("(fonts\/[\w./-]+\.woff2)"\)/g)) {
    const file = path.join(out, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(path.join(ui, relative), file);
  }
  for (const name of ['allo/OFL.txt', 'misans/MiSans-License.pdf', 'openmono/OFL.txt']) {
    fs.copyFileSync(path.join(ui, 'fonts', name), path.join(out, 'fonts', name));
  }
  const js = buildSync({ entryPoints: [path.join(__dirname, 'main.js')], bundle: true,
    write: false, target: 'chrome120', format: 'iife', charset: 'utf8' }).outputFiles[0].text;
  const page = `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src 'self' file:; connect-src 'none'">
<title>pi-GUI · 聊天与协作 · 离线原型</title>
<style>${css}\n${fs.readFileSync(path.join(__dirname, 'preview.css'), 'utf8')}</style></head>
<body><div id="preview"></div><script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
  const target = path.join(out, 'index.html');
  fs.writeFileSync(target, page, { flag: 'wx' });
  return target;
}
if (require.main === module) console.log(build(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-chat-preview-'))));
module.exports = { build };
