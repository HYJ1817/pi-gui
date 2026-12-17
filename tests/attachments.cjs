/* Compact attachments: real DOM modules plus the actual HTTP upload/parser.
 * No real projects, model calls, downloaded fixtures or external converters. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { crc32 } = require('../lib/zip.cjs');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const { documentFiles, audioFiles, archiveFiles, tinyPng, tinyBmp, TINY_PNG_BASE64 } = require('./fixtures/attachment-files.cjs');
let passed = 0, failed = 0;
async function check(name, run) {
  try { await run(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.stack); }
}
const tick = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

function largePng() {
  // Add a valid private ancillary chunk before IEND. This grows a valid PNG
  // without allocating a large decoded image in this HTTP-only regression.
  const original = tinyPng();
  const payloadSize = 9 * 1024 * 1024;
  const ancillary = Buffer.alloc(payloadSize + 12);
  ancillary.writeUInt32BE(payloadSize);
  ancillary.write('piGu', 4, 'ascii');
  ancillary.writeUInt32BE(crc32(ancillary.subarray(4, -4)), ancillary.length - 4);
  return Buffer.concat([original.subarray(0, -12), ancillary, original.subarray(-12)]);
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function main() {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  const created = [], revoked = [];
  w.URL.createObjectURL = file => { const url = 'blob:http://fixture.invalid/' + created.length; created.push({ url, file }); return url; };
  w.URL.revokeObjectURL = url => revoked.push(url);
  w.eval(bundle(path.join(__dirname, '../public/rpc.js')).code);
  Object.assign(w.S, { hasProject: true, bridgeState: 'ready', switching: false, modelSwitchPending: false, submitting: false, stopping: false, fallbackActive: false, streaming: true, attachments: [], state: { sessionId: 'fixture', model: { input: ['text', 'image'] } } });
  const tray = d.getElementById('attachTray'), input = d.getElementById('input'), send = d.getElementById('btnSend');
  let requestCount = 0;
  const success = (file, name) => ({ ok: true, id: 'server-' + ++requestCount, name, size: file.size, path: 'C:/temp/fixture/' + name, kind: /\.png$/i.test(name) ? 'image' : /\.md$/i.test(name) ? 'text' : 'binary', ...(/\.md$/i.test(name) ? { text: '# fixture', chars: 9 } : {}) });
  w.fetch = async (url, options) => ({ json: async () => success(options.body, new URL(url, w.location.href).searchParams.get('name')) });
  const file = (name, type = '', content = 'fixture bytes') => new w.File([content], name, { type });
  try {
    await check('Classic warns before refresh while an unscoped attachment is present', async () => {
      await w.handleFiles([file('临时附件.txt')]);
      const hint = d.getElementById('classicAttachmentNotice');
      assert.ok(hint && !hint.hidden && hint.textContent.includes('刷新') && hint.textContent.includes('重新添加'));
      tray.querySelector('.att-x').click(); assert.equal(hint.hidden, true);
    });
    await check('successful files show only real filename/size with no ready/unreadable status', async () => {
      await w.handleFiles([file('说明.md', 'text/markdown'), file('归档.zip', 'application/zip')]);
      assert.equal(tray.querySelectorAll('.att').length, 2);
      assert.ok(!/已就绪|读不了|无法解析|二进制/.test(tray.textContent));
      assert.ok(tray.textContent.includes('13 B'));
      assert.equal(tray.querySelectorAll('.att-meta:not([hidden])').length, 0);
      const first = tray.querySelector('.att[data-attachment-id]');
      w.renderAttachments();
      assert.equal(tray.querySelector('.att[data-attachment-id]'), first, 'status-only redraw preserves the real attachment row node');
    });
    await check('video is an ordinary preserved file reference, not ImageContent', async () => {
      await w.handleFiles([file('演示.MP4')]);
      const video = w.S.attachments.at(-1);
      const item = tray.querySelector('[data-file-type="video"]');
      assert.ok(item);
      assert.ok(item.querySelector('.att-preview'));
      assert.ok(item.querySelector('[data-icon="play"]'));
      assert.ok(w.buildMessage('').includes(video.path));
      assert.equal(w.attachmentImages().length, 0);
      assert.ok(!w.buildMessage('').includes('无法解析'));
    });
    await check('file type icons distinguish PDF, Word, slides, sheets, Markdown and archives', () => {
      w.S.attachments = documentFiles().map((item, index) => ({ id: String(index), name: item.name, size: item.body.length, mimeType: item.type, kind: 'binary', path: 'C:/temp/' + item.name }));
      w.renderAttachments();
      assert.equal([...tray.children].map(item => item.dataset.fileType).join(','), 'pdf,word,slides,sheet,markdown,archive');
      assert.equal(new Set([...tray.querySelectorAll('.att-ic svg')].map(item => item.innerHTML)).size, 6);
    });
    await check('mainstream formats classify correctly from declared MIME or extension', () => {
      const cases = [
        ['report.pdf', 'application/pdf', 'pdf'], ['report.doc', '', 'word'], ['report.docx', '', 'word'],
        ['deck.ppt', '', 'slides'], ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'slides'],
        ['book.xls', '', 'sheet'], ['book.xlsx', '', 'sheet'], ['table.csv', '', 'sheet'], ['table.tsv', '', 'sheet'],
        ['notes.md', '', 'markdown'], ['archive.zip', '', 'archive'], ['archive.rar', '', 'archive'],
        ['archive.7z', '', 'archive'], ['archive.tar', '', 'archive'], ['archive.tar.gz', '', 'archive'],
        ['photo.png', '', 'image'], ['photo.jpeg', '', 'image'], ['photo.webp', '', 'image'],
        ['photo.avif', '', 'image'], ['vector.svg', 'image/svg+xml', 'image'],
        ['clip.mp4', '', 'video'], ['clip.mov', '', 'video'], ['clip.mkv', '', 'video'], ['clip.wmv', '', 'video'],
        ['song.mp3', '', 'audio'], ['song.wav', 'audio/wav', 'audio'], ['song.m4a', '', 'audio'],
        ['song.aac', '', 'audio'], ['song.flac', '', 'audio'], ['song.ogg', '', 'audio'], ['song.opus', '', 'audio'],
        ['readme.txt', '', 'text'], ['data.json', 'application/json', 'text'], ['unknown.bin', '', 'file'],
      ];
      for (const [name, mime, expected] of cases) assert.equal(w.attachmentFileType(name, mime), expected, name);
      assert.equal(w.ATTACHMENT_LABELS.audio, '音频'); assert.equal(w.ATTACHMENT_ICONS.audio, 'audio');
    });
    await check('audio formats keep an accurate icon/label and send as file references', () => {
      const files = audioFiles();
      w.S.attachments = files.map((item, index) => ({ id: 'audio-' + index, name: item.name, size: item.body.length, mimeType: item.type, kind: 'binary', path: 'C:/temp/' + item.name }));
      w.renderAttachments();
      assert.equal(tray.querySelectorAll('[data-file-type="audio"]').length, files.length);
      assert.equal(tray.querySelectorAll('.att-file').length, files.length);
      assert.ok(tray.querySelector('.att-ic [data-icon="audio"]'));
      const first = tray.querySelector('.att-info');
      assert.equal(first.tagName, 'DIV'); assert.ok(first.title.includes(files[0].name));
      const message = w.buildMessage('音频任务');
      for (const item of files) assert.ok(message.includes(item.name), item.name);
      assert.ok(message.includes('C:/temp/'));
      assert.ok(message.includes('文件内容未内联到消息中'));
      assert.ok(!/已解析|解析完成|已提取|已就绪|音频内容已/.test(message));
      assert.equal(w.attachmentImages().length, 0);
    });
    await check('file info hover carries the summary and click does not duplicate it in a popover', () => {
      w.S.attachments = [{ id: 'plain', name: 'report.pdf', size: 13, mimeType: 'application/pdf', kind: 'binary', path: 'C:/temp/report.pdf' }];
      w.renderAttachments();
      const info = tray.querySelector('.att-info');
      assert.equal(info.tagName, 'DIV'); assert.equal(info.getAttribute('role'), null); assert.equal(info.tabIndex, -1);
      assert.ok(info.title.includes('PDF')); assert.ok(info.title.includes('report.pdf')); assert.ok(info.title.includes('13 B'));
      w.closePop(); const pop = d.getElementById('composerPopover');
      info.click();
      assert.equal(pop.hidden, true); assert.equal(pop.innerHTML, '');
    });
    await check('binary-only formats are never described as parsed just because of their extension', () => {
      w.S.attachments = [
        { id: 'slides', name: 'review.pptx', size: 13, kind: 'binary', path: 'C:/temp/review.pptx' },
        { id: 'sheet', name: 'budget.xlsx', size: 13, kind: 'binary', path: 'C:/temp/budget.xlsx' },
        { id: 'zip', name: 'bundle.zip', size: 13, kind: 'binary', path: 'C:/temp/bundle.zip' },
        { id: 'audio', name: 'voice.opus', size: 13, kind: 'binary', path: 'C:/temp/voice.opus' },
      ];
      w.renderAttachments();
      const text = tray.textContent + '\n' + w.buildMessage('任务');
      assert.ok(!/已解析|解析完成|已提取|已就绪|内容已读取/.test(text));
      const message = w.buildMessage('任务');
      for (const name of ['review.pptx', 'budget.xlsx', 'bundle.zip', 'voice.opus']) assert.ok(message.includes(name));
      assert.ok(message.includes('文件内容未内联到消息中'));
    });
    await check('long original filenames survive server storage sanitization and keep full hover text', async () => {
      const name = '中文与English'.repeat(30) + '.pdf';
      w.S.attachments = [];
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'safe', name: name.slice(0, 120), kind: 'binary', path: 'C:/temp/safe.pdf', size: 13 }) });
      await w.handleFiles([file(name, 'application/pdf')]);
      const label = tray.querySelector('.att-name');
      assert.equal(label.textContent, name); assert.equal(label.title, name);
      assert.ok(tray.querySelector('.att-info').title.includes(name));
    });
    await check('uploads register the entire selected batch before any asynchronous work', async () => {
      w.S.attachments = [];
      const pending = [];
      w.fetch = (url, options) => new Promise(resolve => pending.push(() => resolve({ json: async () => success(options.body, new URL(url, w.location.href).searchParams.get('name')) })));
      const upload = w.handleFiles([file('one.md'), file('two.md'), file('three.md')]);
      try { assert.equal(w.S.attachments.length, 3); assert.equal(send.disabled, true); }
      finally { while (pending.length) { pending.shift()(); await tick(); } await upload; }
    });
    await check('upload failure cannot send a phantom unknown path or clear the draft', async () => {
      w.S.attachments = []; input.value = 'keep my text'; let calls = 0;
      w.fetch = async url => ({ json: async () => { if (String(url).startsWith('/api/upload')) return { ok: false, error: '文件超过上限 32 MB' }; calls++; return { ok: true }; } });
      await w.handleFiles([file('failed.zip')]);
      assert.equal(send.disabled, true); await w.submit(); assert.equal(calls, 0); assert.equal(input.value, 'keep my text');
      assert.ok(tray.textContent.includes('文件超过上限 32 MB'));
      assert.ok(!w.buildMessage('').includes('本机路径：未知'));
      w.removeAttachment(w.S.attachments[0].id); assert.equal(send.disabled, false);
    });
    await check('parse failure retains a valid original-file reference and remains sendable', async () => {
      w.S.attachments = [];
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'retained', name: 'scan.pdf', kind: 'binary', path: 'C:/temp/scan.pdf', size: 13, error: 'PDF 里没有可提取的文字（可能是扫描件，需要 OCR）' }) });
      await w.handleFiles([file('scan.pdf')]);
      assert.equal(send.disabled, false); assert.ok(w.buildMessage('task').includes('C:/temp/scan.pdf'));
      assert.ok(w.buildMessage('task').includes('PDF 里没有可提取的文字'));
      assert.ok(!/已就绪|读不了/.test(tray.textContent));
    });
    await check('removing an in-flight file cannot resurrect it or change the next attachment identity', async () => {
      w.S.attachments = []; let finish;
      w.fetch = () => new Promise(resolve => { finish = payload => resolve({ json: async () => payload }); });
      const upload = w.handleFiles([file('removed.mp4')]);
      await tick(); const item = w.S.attachments[0]; w.removeAttachment(item.id);
      finish({ ok: true, id: 'late-server-id', name: item.name, path: 'C:/temp/removed.mp4', kind: 'binary' }); await upload;
      assert.equal(w.S.attachments.length, 0); assert.equal(tray.hidden, true);
      assert.ok(revoked.length > 0);
    });
    await check('upload completion keeps the focused client attachment identity', async () => {
      w.S.attachments = []; let finish;
      w.fetch = () => new Promise(resolve => { finish = payload => resolve({ json: async () => payload }); });
      const upload = w.handleFiles([file('focus.md')]); await tick();
      const id = w.S.attachments[0].id; tray.querySelector('.att-x').focus();
      finish({ ok: true, id: 'different-server-id', name: 'focus.md', kind: 'text', text: 'body', chars: 4, path: 'C:/temp/focus.md' }); await upload;
      assert.equal(w.S.attachments[0].id, id); assert.equal(d.activeElement.dataset.attachmentId, id);
    });
    await check('workspace changes invalidate pending batch without leaking files into the new workspace', async () => {
      w.S.attachments = []; let finish, calls = 0;
      w.fetch = () => ++calls === 1 ? new Promise(resolve => { finish = payload => resolve({ json: async () => payload }); })
        : Promise.resolve({ json: async () => ({ ok: true, id: 'second', kind: 'text', text: 'old', path: 'C:/temp/old-two.md' }) });
      const upload = w.handleFiles([file('old-one.md'), file('old-two.md')]); await tick();
      w.beginWorkspaceSwitch('C:/temp/next');
      finish({ ok: true, id: 'old-response', kind: 'text', text: 'old', path: 'C:/temp/old.md' }); await upload;
      assert.equal(w.S.attachments.length, 0); assert.equal(tray.hidden, true);
      Object.assign(w.S, { switching: false, modelSwitchPending: false, bridgeState: 'ready' });
    });
    await check('image with no MIME uses its real extension for ImageContent', async () => {
      w.S.attachments = [];
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'image', name: 'picture.PNG', size: 13, kind: 'image', path: 'C:/temp/image.png' }) });
      await w.handleFiles([file('picture.PNG', '', tinyPng())]);
      assert.equal(w.attachmentImages()[0].mimeType, 'image/png');
      assert.ok(tray.querySelector('.att-preview'));
    });
    await check('clipboardData.items exposes pasted image files when files is empty', () => {
      const image = file('pasted.png', 'image/png', tinyPng());
      const text = { kind: 'string', getAsFile: () => null };
      const imageItem = { kind: 'file', getAsFile: () => image };
      const fromItems = Array.from(w.filesFromDataTransfer({ files: [], items: [text, imageItem] }));
      const fromFiles = Array.from(w.filesFromDataTransfer({ files: [image], items: [] }));
      const empty = Array.from(w.filesFromDataTransfer({ files: [], items: [{ kind: 'string' }] }));
      assert.equal(fromItems.length, 1); assert.equal(fromItems[0], image);
      assert.equal(fromFiles.length, 1); assert.equal(fromFiles[0], image);
      assert.deepEqual(empty, []);
    });
    await check('shared Files preview handles Escape, releases its controller and restores work-panel focus without sending', async () => {
      const button = tray.querySelector('.att-preview'), original = w.S.attachments[0].file;
      const draft = [...w.S.attachments], text = input.value;
      let opened, disposed = false, requests = 0;
      const fetch = w.fetch;
      w.fetch = async () => { requests++; throw new Error('An attachment preview cannot read paths or send a prompt'); };
      button.focus();
      const pane = w.initRightPane(); w.configureSecondaryPane(pane);
      // Use the real common surface and Files ownership with a controller spy:
      // plugin decoding is covered by its dedicated suites, not jsdom eval.
      w.openFilesPanel({
        transport: { list: async () => ({ ok: true, workspace: { id: 'fixture', generation: '1' }, entries: [] }) },
        previewMount(host, request) {
          opened = request; host.textContent = request.name;
          return { ready: Promise.resolve(), getState: () => ({}), dispose() { disposed = true; host.replaceChildren(); } };
        },
      });
      try {
        button.click(); await tick();
        assert.equal(pane.isOpen(), true); assert.equal(pane.surface(), 'files');
        assert.equal(d.getElementById('modal').hidden, true);
        assert.equal(opened.source, 'attachment'); assert.equal(opened.file, original);
        assert.equal(opened.path, undefined);
        const filesHost = d.querySelector('.files-surface');
        const close = d.getElementById('workPanelClose'); close.focus();
        close.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(pane.isOpen(), false); assert.equal(disposed, true);
        assert.equal(filesHost.isConnected, true, 'hiding releases the preview, not the Files tab');
        assert.equal(d.activeElement, d.getElementById('btnWorkPanel') || button);
        d.querySelector('.work-surface-tab[data-surface="files"] .work-surface-tab-close').click();
        assert.equal(filesHost.isConnected, false, 'explicit tab close retires the Files owner');
        assert.equal(requests, 0); assert.deepEqual(w.S.attachments, draft); assert.equal(w.S.attachments[0].file, original); assert.equal(input.value, text);
      } finally { pane.close(); w.fetch = fetch; }
    });
    await check('untrusted file names and parse messages stay inert', () => {
      w.S.attachments = [{ id: 'inert', name: '<img src=x onerror=alert(1)>.pdf', size: 4, kind: 'binary', path: 'C:/temp/safe.pdf', error: '<b>解析失败</b>' }];
      w.renderAttachments(); assert.equal(tray.querySelector('img,b'), null);
      assert.ok(tray.textContent.includes('<b>解析失败</b>'));
      const message = w.buildMessage(''); w.FILE_BLOCK_RE.lastIndex = 0;
      const match = w.FILE_BLOCK_RE.exec(message); assert.ok(match); assert.ok(!match[1].includes('<'));
    });
    await check('zero-byte selection is a visible failure rather than silently discarded', async () => {
      w.S.attachments = []; w.fetch = async () => ({ json: async () => ({ ok: false, error: '文件内容为空' }) });
      await w.handleFiles([new w.File([], 'empty.txt')]); assert.equal(w.S.attachments.length, 1);
      assert.ok(tray.textContent.includes('0 B')); assert.ok(tray.textContent.includes('文件内容为空')); assert.equal(send.disabled, true);
    });
    await check('only genuine image bytes produce an image-provided claim', () => {
      w.S.attachments = [{ id: 'ref-image', name: 'image.png', kind: 'image', path: 'C:/temp/image.png', error: '图片数据读取失败' }];
      assert.equal(w.attachmentImages().length, 0); const message = w.buildMessage('');
      assert.ok(!message.includes('已作为图像内容提供')); assert.ok(message.includes('C:/temp/image.png'));
    });
    await check('file attributes cannot break the existing pi-file message envelope', () => {
      w.S.attachments = [{ id: 'quoted', name: 'report "A&B".md', kind: 'text', text: 'original body', chars: 13 }];
      const message = w.buildMessage('task'); w.FILE_BLOCK_RE.lastIndex = 0;
      const match = w.FILE_BLOCK_RE.exec(message); assert.ok(match);
      assert.equal(match[1], 'report &quot;A&amp;B&quot;.md'); assert.equal(match[3], 'original body');
      assert.ok(/^<pi-file name="report &quot;A&amp;B&quot;.md" meta="13 字" esc="1">/.test(match[0]));
    });
    await check('legacy unmarked pi-file attributes are captured verbatim', () => {
      w.FILE_BLOCK_RE.lastIndex = 0;
      const match = w.FILE_BLOCK_RE.exec('<pi-file name="A &amp; B.txt" meta="文件引用">\nold\n</pi-file>');
      assert.ok(match); assert.equal(match[1], 'A &amp; B.txt'); assert.ok(!match[0].startsWith('<pi-file name="A &amp; B.txt" meta="文件引用" esc='));
    });
    await check('a text file renamed to .png stays a file reference, never ImageContent', async () => {
      w.S.attachments = [];
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'fake', name: 'fake.png', kind: 'image', path: 'C:/temp/fake.png', size: 13 }) });
      await w.handleFiles([file('fake.png', 'image/png', 'PNGDATA')]);
      const fake = w.S.attachments[0];
      assert.equal(fake.kind, 'binary'); assert.equal(w.attachmentImages().length, 0);
      assert.ok(w.buildMessage('').includes('C:/temp/fake.png'));
      assert.ok(!w.buildMessage('').includes('已作为图像内容提供'));
      assert.ok(tray.textContent.includes('图片格式不符')); assert.equal(send.disabled, false);
    });
    await check('failed image read falls back to a path reference for text-only models', async () => {
      w.S.attachments = []; w.S.state.model = { input: ['text', 'image'] };
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'read-fail', name: 'read-fail.png', kind: 'image', path: 'C:/temp/read-fail.png', size: 13 }) });
      const OriginalReader = w.FileReader;
      w.FileReader = class { readAsDataURL() { setTimeout(() => this.onerror?.(new w.Event('error')), 0); } };
      try { await w.handleFiles([file('read-fail.png', 'image/png', tinyPng())]); }
      finally { w.FileReader = OriginalReader; }
      assert.equal(w.S.attachments[0].kind, 'binary');
      w.S.state.model = { input: ['text'] }; w.updateSendState();
      assert.equal(w.imageInputBlocked(), true); assert.equal(send.disabled, false);
      assert.ok(w.buildMessage('').includes('C:/temp/read-fail.png'));
    });
    for (const switchDuringRead of [false, true]) {
      const when = switchDuringRead ? 'during image read' : 'at paste';
      await check(`items-only clipboard image rejected ${when} shows feedback without uploading`, async () => {
        const image = file('pasted.png', 'image/png', tinyPng());
        const files = w.filesFromDataTransfer({ files: [], items: [{ kind: 'file', type: image.type, getAsFile: () => image }] });
        const before = d.querySelectorAll('#toasts [role="status"]').length;
        let uploads = 0;
        w.fetch = async () => { uploads++; return { json: async () => ({ ok: false }) }; };
        w.S.attachments = [];
        w.S.state.model = { input: switchDuringRead ? ['text', 'image'] : ['text'] };
        try {
          if (switchDuringRead) w.setUiLanguage('en');
          const pending = w.handleFiles(files);
          if (switchDuringRead) w.S.state.model = { input: ['text'] };
          await pending;
          assert.equal(uploads, 0);
          assert.equal(w.S.attachments.length, 0);
          assert.equal(tray.querySelector('.att'), null);
          const notices = d.querySelectorAll('#toasts [role="status"]');
          assert.equal(notices.length, before + 1);
          assert.match(notices[before].textContent, switchDuringRead
            ? /Image not added.*does not support images/ : /图片未添加.*不支持图片/);
        } finally { w.setUiLanguage('zh-CN'); }
      });
    }
    await check('pagehide invalidates in-flight intake and marks incomplete items as real failures', async () => {
      w.S.attachments = []; w.S.state.model = { input: ['text', 'image'] }; let finish, calls = 0;
      w.fetch = () => { calls++; return new Promise(resolve => { finish = payload => resolve({ json: async () => payload }); }); };
      const upload = w.handleFiles([file('leaving-one.md'), file('leaving-two.md')]);
      await tick();
      w.dispatchEvent(new w.Event('pagehide'));
      finish({ ok: true, id: 'late', name: 'leaving-one.md', kind: 'text', text: 'late', chars: 4, path: 'C:/temp/late.md' });
      await upload; w.renderAttachments(); w.updateSendState();
      assert.equal(calls, 1); assert.equal(w.S.attachments.length, 2);
      assert.ok(w.S.attachments.every(attachment => !attachment.loading && attachment.uploadFailed && !attachment.path));
      assert.ok(tray.textContent.includes('页面已离开')); assert.equal(send.disabled, true);
      w.S.attachments.forEach(attachment => w.removeAttachment(attachment.id));
    });
    await check('a two-byte BM prefix without a bitmap header stays a file reference', async () => {
      w.S.attachments = [];
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'bmw', name: 'fake.bmp', kind: 'image', path: 'C:/temp/fake.bmp', size: 13 }) });
      await w.handleFiles([file('fake.bmp', 'image/bmp', 'BMW is a car maker, not a bitmap image.')]);
      const fake = w.S.attachments[0];
      assert.equal(fake.kind, 'binary'); assert.equal(w.attachmentImages().length, 0);
      assert.ok(w.buildMessage('').includes('C:/temp/fake.bmp'));
      assert.ok(tray.textContent.includes('图片格式不符')); assert.equal(send.disabled, false);
    });
    await check('a structurally valid BMP is sent as image/bmp ImageContent', async () => {
      w.S.attachments = [];
      const bmp = tinyBmp();
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'bmp', name: 'pixel.bmp', kind: 'image', path: 'C:/temp/pixel.bmp', size: bmp.length }) });
      await w.handleFiles([file('pixel.bmp', 'image/bmp', bmp)]);
      const [image] = w.attachmentImages();
      assert.equal(image.mimeType, 'image/bmp'); assert.equal(image.data, bmp.toString('base64'));
      assert.equal(w.S.attachments[0].kind, 'image');
    });
    await check('pagehide aborts the in-flight upload instead of leaving a server-side orphan', async () => {
      w.S.attachments = []; let signal;
      w.fetch = (url, options) => new Promise((resolve, reject) => {
        signal = options.signal;
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
      const upload = w.handleFiles([file('abort-me.md')]);
      await tick(); assert.equal(signal.aborted, false);
      w.dispatchEvent(new w.Event('pagehide')); await upload;
      assert.equal(signal.aborted, true); assert.equal(w.S.attachments.length, 1);
      w.renderAttachments();
      assert.ok(w.S.attachments[0].uploadFailed); assert.ok(tray.textContent.includes('页面已离开'));
      w.S.attachments = []; w.renderAttachments();
    });
    await check('removing an in-flight attachment aborts its upload request', async () => {
      w.S.attachments = []; let signal;
      w.fetch = (url, options) => new Promise((resolve, reject) => {
        signal = options.signal;
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
      const upload = w.handleFiles([file('remove-abort.md')]);
      await tick();
      w.removeAttachment(w.S.attachments[0].id);
      assert.equal(signal.aborted, true); await upload;
      assert.equal(w.S.attachments.length, 0); assert.equal(tray.hidden, true);
    });
    await check('removing the last image leaves focus on a remaining file control', () => {
      w.S.attachments = [
        { id: 'focus-image', name: 'pic.png', size: 68, mimeType: 'image/png', kind: 'image', dataUrl: 'data:image/png;base64,' + TINY_PNG_BASE64 },
        { id: 'focus-file', name: 'notes.md', size: 3, kind: 'text', text: 'abc', chars: 3 },
      ];
      w.renderAttachments();
      tray.querySelector('.att-preview').focus();
      w.removeAttachment('focus-image');
      assert.ok(tray.contains(d.activeElement)); assert.ok(d.activeElement.matches('.att-x'));
    });
    await check('removing the last file keeps focus on a remaining media control', () => {
      w.S.attachments = [
        { id: 'focus-image-2', name: 'pic.png', size: 68, mimeType: 'image/png', kind: 'image', dataUrl: 'data:image/png;base64,' + TINY_PNG_BASE64 },
        { id: 'focus-file-2', name: 'notes.md', size: 3, kind: 'text', text: 'abc', chars: 3 },
      ];
      w.renderAttachments();
      tray.querySelectorAll('.att-x')[1].focus();
      w.removeAttachment('focus-file-2');
      assert.ok(tray.contains(d.activeElement)); assert.ok(d.activeElement.matches('.att-x'));
    });
    await check('a disabled media item cannot swallow focus when the last file is removed', () => {
      w.S.attachments = [
        { id: 'broken-image', name: 'broken.png', size: 13, mimeType: 'image/png', kind: 'binary', path: 'C:/temp/broken.png' },
        { id: 'focus-file-3', name: 'notes.md', size: 3, kind: 'text', text: 'abc', chars: 3 },
      ];
      w.renderAttachments();
      assert.equal(tray.querySelector('.att-preview').disabled, true);
      tray.querySelectorAll('.att-x')[1].focus();
      w.removeAttachment('focus-file-3');
      assert.ok(tray.contains(d.activeElement)); assert.ok(d.activeElement.matches('.att-x'));
    });
    await check('non-native image formats stay local previews plus file references, not invented model inputs', async () => {
      w.S.attachments = [];
      w.fetch = async () => ({ json: async () => ({ ok: true, id: 'vector', kind: 'binary', path: 'C:/temp/vector.svg', size: 13 }) });
      await w.handleFiles([file('vector.svg', 'image/svg+xml')]);
      assert.equal(tray.firstElementChild.dataset.fileType, 'image'); assert.equal(w.attachmentImages().length, 0);
      assert.ok(w.buildMessage('').includes('C:/temp/vector.svg')); assert.ok(!w.buildMessage('').includes('已作为图像内容提供'));
    });
    await check('local preview refuses unowned remote URLs or raw local paths', () => {
      const fetch = w.fetch, urls = created.length; let requests = 0;
      w.fetch = async () => { requests++; throw new Error('Unowned URLs must not be read'); };
      try {
        for (const previewUrl of ['https://example.invalid/leak.png', 'file:///private/video.mp4', 'javascript:alert(1)']) {
          w.S.attachments = [{ id: 'unowned', name: 'private.mp4', kind: 'binary', previewUrl, path: 'C:/temp/private.mp4' }];
          w.renderAttachments(); const button = tray.querySelector('.att-preview');
          assert.equal(button.disabled, true); button.click();
          assert.equal(d.getElementById('rightPane').hidden, true);
          assert.equal(d.querySelector('.fp-media-player'), null);
          assert.equal(d.getElementById('modal').hidden, true);
        }
        assert.equal(requests, 0); assert.equal(created.length, urls);
      } finally { w.fetch = fetch; }
    });
    await check('explicit draft message and ImageContent assembly never borrow Classic or another draft', async () => {
      const classic = { id: 'classic-only', name: 'classic.png', mimeType: 'image/png', kind: 'image', dataUrl: 'data:image/png;base64,' + TINY_PNG_BASE64 };
      w.S.attachments = [classic];
      const a = [], b = [];
      const intake = draft => ({ attachments: draft, owned: () => true, redraw: () => {}, imageBlocked: () => false,
        remove: id => w.discardAttachment(draft, id), previewScope: draft,
        uploadFileForDraft: async () => ({ ok: true, kind: 'image', id: 'scoped-image', path: 'C:/temp/scoped-image' }) });
      await w.intakeAttachments([file('A.png', 'image/png', tinyPng())], intake(a));
      await w.intakeAttachments([file('B.png', 'image/png', tinyPng())], intake(b));
      try {
        assert.equal(w.attachmentImages(a).length, 1); assert.equal(w.attachmentImages(b).length, 1);
        assert.ok(w.buildMessage('', a).includes('A.png')); assert.ok(!w.buildMessage('', a).includes('B.png'));
        assert.ok(!w.buildMessage('', a).includes('classic.png'));
        assert.ok(w.buildMessage('', b).includes('B.png')); assert.ok(!w.buildMessage('', b).includes('A.png'));
        assert.equal(w.S.attachments.length, 1); assert.equal(w.S.attachments[0], classic);
        assert.equal(w.attachmentImages([]).length, 0); assert.equal(w.buildMessage('plain', []), 'plain');
        a[0].loading = true; assert.equal(w.attachmentImages(a).length, 0);
      } finally { for (const draft of [a, b]) for (const item of [...draft]) w.discardAttachment(draft, item.id); }
    });
    await check('Classic preview reconciliation cannot revoke another draft; discard releases only its own URL', async () => {
      const a = [], b = [];
      const intake = draft => ({ attachments: draft, owned: () => true, redraw: () => {}, imageBlocked: () => false,
        remove: id => w.discardAttachment(draft, id), previewScope: draft,
        uploadFileForDraft: async () => ({ ok: true, kind: 'image', id: 'scoped-preview' }) });
      await w.intakeAttachments([file('preview-A.png', 'image/png', tinyPng())], intake(a));
      await w.intakeAttachments([file('preview-B.png', 'image/png', tinyPng())], intake(b));
      const urlA = w.localPreviewSource(a[0]), urlB = w.localPreviewSource(b[0]);
      assert.ok(urlA.startsWith('blob:')); assert.notEqual(urlA, urlB);
      w.S.attachments = []; w.renderAttachments();
      assert.ok(!revoked.includes(urlA)); assert.ok(!revoked.includes(urlB));
      w.discardAttachment(a, a[0].id); assert.ok(revoked.includes(urlA)); assert.ok(!revoked.includes(urlB));
      w.discardAttachment(b, b[0].id); assert.ok(revoked.includes(urlB));
    });
  } finally { dom.window.close(); }

  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-attachment-http-'));
  const { createUploads } = await import('../server/uploads.js');
  const uploads = createUploads({ dataDir: world });
  const server = http.createServer((req, res) => uploads.handle(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await check('raw upload over the byte cap returns 413 and later legal uploads recover', async () => {
      const { maxBytes } = await import('../lib/extract.js');
      const base = `http://127.0.0.1:${server.address().port}/api/upload?name=budget.txt`;
      const response = await fetch(base, { method: 'POST', body: Buffer.alloc(maxBytes() + 1, 65) });
      assert.equal(response.status, 413);
      const error = await response.json();
      assert.equal(error.code, 'request_too_large');
      assert.ok(!JSON.stringify(error).includes('AAA'));
      const valid = await fetch(base, { method: 'POST', body: 'recovered after rejection' });
      assert.equal(valid.status, 200);
      assert.equal((await valid.json()).text, 'recovered after rejection');
    });
    await check('Unicode upload IDs are well-formed and retain the extension at both filename limits', async () => {
      const names = ['a'.repeat(118) + '表🌱.txt', '附件'.repeat(65) + '🌱.txt'];
      for (const name of names) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/upload?name=${encodeURIComponent(name)}`,
          { method: 'POST', body: '完整正文' });
        const result = await response.json();
        assert.equal(result.ok, true);
        assert.equal(result.name, name);
        assert.equal(result.id.isWellFormed(), true);
        assert.equal(path.extname(result.path), '.txt');
        assert.ok(Buffer.byteLength(result.id) <= 255);
        assert.equal(fs.readFileSync(result.path, 'utf8'), '完整正文');
        assert.equal(result.text, '完整正文');
      }
    });
    for (const fixture of documentFiles()) await check('real upload preserves original bytes and reference: ' + fixture.name, async () => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/upload?name=${encodeURIComponent(fixture.name)}`, { method: 'POST', body: fixture.body });
      const result = await response.json(); assert.equal(result.ok, true); assert.equal(result.size, fixture.body.length);
      assert.deepEqual(fs.readFileSync(result.path), fixture.body); assert.ok(result.path.startsWith(world + path.sep));
      if (/\.(pdf|docx|md)$/.test(fixture.name)) { assert.equal(result.kind, 'text'); assert.ok(result.text.length > 0); }
      else { assert.equal(result.kind, 'binary'); assert.equal(result.error, undefined); }
    });
    for (const fixture of [...audioFiles(), ...archiveFiles()]) await check('real upload preserves non-inlined format reference: ' + fixture.name, async () => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/upload?name=${encodeURIComponent(fixture.name)}`, { method: 'POST', body: fixture.body });
      const result = await response.json(); assert.equal(result.ok, true); assert.equal(result.size, fixture.body.length);
      assert.deepEqual(fs.readFileSync(result.path), fixture.body); assert.ok(result.path.startsWith(world + path.sep));
      assert.equal(result.kind, /\.(csv|tsv)$/.test(fixture.name) ? 'text' : 'binary', fixture.name);
      if (result.kind === 'text') assert.ok(result.text.length > 0);
      else assert.equal(result.error, undefined);
    });
    await check('invalid OOXML bytes stay a reported binary reference, never a parsed document', async () => {
      const body = Buffer.from('this is not a zip or a docx');
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/upload?name=${encodeURIComponent('损坏.docx')}`, { method: 'POST', body });
      const result = await response.json();
      assert.equal(result.ok, true); assert.equal(result.kind, 'binary'); assert.ok(result.error);
      assert.deepEqual(fs.readFileSync(result.path), body);
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(world, { recursive: true, force: true }); }
  await scopedUploads();
  console.log(`Attachments: ${passed}/${passed + failed}; failed=${failed}; skipped=0`); process.exitCode = failed ? 1 : 0;
}
async function scopedUploads() {
  const { createUploads, createUploadConversationGuard } = await import('../server/uploads.js');
  const { createRouter } = await import('../server/router.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-draft-upload-'));
  const scope = { conversationId: 'dormant-A', workspaceId: 'workspace-A', workspaceEpoch: 'epoch-1' };
  const otherScope = { ...scope, conversationId: 'same-workspace-B' };
  const classic = { backendInstance: 'classic-B' };
  const workspace = { id: scope.workspaceId, epoch: scope.workspaceEpoch };
  let identity = workspace, leaseCalls = 0, onLease = null, beforeLease = null;
  const guard = createUploadConversationGuard({
    registry: { workspaceIdentityOf: id => id === scope.conversationId ? identity : id === otherScope.conversationId ? workspace : null },
    withWorkspace: async (expected, action) => {
      leaseCalls++; onLease?.(); beforeLease?.();
      assert.deepEqual(expected, workspace);
      return action({ cwd: root });
    },
  });
  let uploads, server;
  const start = async () => {
    uploads = createUploads({ dataDir: root });
    const route = createRouter({ uploads, currentUploadConversation: guard,
      auth: { denyRequest: req => req.headers['x-test-auth'] === 'fixture-only' ? null : { code: 403, error: 'Forbidden' } },
      requireLegacyScope: () => true, legacyScope: () => classic });
    server = http.createServer(route);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  };
  const stop = async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  };
  await start();
  const url = (pathname, query = {}) => `http://127.0.0.1:${server.address().port}${pathname}?${new URLSearchParams(query)}`;
  const endpoint = () => url('/api/upload', { name: 'draft.md' });
  const headers = (value, extra = {}) => ({ 'x-test-auth': 'fixture-only',
    'X-Pi-Gui-Upload-Conversation': typeof value === 'string' ? value : JSON.stringify(value), ...extra });
  const count = () => fs.existsSync(uploads.uploadDir) ? fs.readdirSync(uploads.uploadDir).length : 0;
  const post = (value, extra = {}) => fetch(endpoint(), { method: 'POST', body: 'draft fixture bytes', headers: headers(value, extra) });
  const upload = async ({ name, body }, value = scope) => {
    const response = await fetch(url('/api/upload', { name }), { method: 'POST', body, headers: headers(value) });
    assert.equal(response.status, 200);
    const entry = await response.json();
    assert.equal(entry.ok, true);
    return entry;
  };
  const getContent = (serverId, value = scope, extra = {}) => fetch(url('/api/upload/content', { serverId }), { headers: headers(value, extra) });
  const retire = (serverId, value = scope, extra = {}) => fetch(url('/api/upload', { serverId }), { method: 'DELETE', headers: headers(value, extra) });
  try {
    await check('dormant draft upload uses only registry workspace identity and preserves bytes', async () => {
      const response = await post(scope), result = await response.json();
      assert.equal(response.status, 200); assert.equal(result.ok, true); assert.equal(leaseCalls, 3);
      assert.deepEqual(fs.readFileSync(result.path), Buffer.from('draft fixture bytes'));
      assert.ok(result.path.startsWith(root + path.sep)); assert.equal(count(), 2);
    });
    await check('invalid/stale draft headers never fall back to a valid Classic owner or write bytes', async () => {
      const before = count();
      for (const invalid of ['{', 'null', '[]', '{}', { ...scope, conversationId: 'unknown' },
        { ...scope, workspaceId: 'other' }, { ...scope, workspaceEpoch: 'epoch-old' },
        { ...scope, conversationId: '' }, { ...scope, workspaceEpoch: 1 }, { ...scope, cwd: root }]) {
        const response = await post(invalid, { 'X-Pi-Gui-Owner': JSON.stringify(classic) });
        assert.equal(response.status, 409); assert.equal((await response.json()).code, 'stale_workspace');
        assert.equal(count(), before);
      }
    });
    await check('upload authentication runs before workspace resolution', async () => {
      const before = leaseCalls, files = count();
      const response = await post(scope, { 'x-test-auth': 'denied' });
      assert.equal(response.status, 403); await response.arrayBuffer();
      assert.equal(leaseCalls, before); assert.equal(count(), files);
    });
    await check('workspace replacement while acquiring authority refuses draft upload', async () => {
      const before = count(); beforeLease = () => { identity = { ...identity, epoch: 'epoch-2' }; };
      try { const response = await post(scope); assert.equal(response.status, 409); await response.arrayBuffer(); assert.equal(count(), before); }
      finally { beforeLease = null; identity = { id: scope.workspaceId, epoch: scope.workspaceEpoch }; }
    });
    await check('epoch invalidation during streamed body refuses storage after intake', async () => {
      const before = count(); let admitted;
      const ready = new Promise(resolve => { admitted = resolve; }); onLease = admitted;
      const request = http.request(endpoint(), { method: 'POST', headers: {
        'x-test-auth': 'fixture-only', 'X-Pi-Gui-Upload-Conversation': JSON.stringify(scope), 'Content-Length': '13' } });
      const received = new Promise((resolve, reject) => {
        request.on('error', reject); request.on('response', response => { const chunks = [];
          response.on('data', chunk => chunks.push(chunk)); response.on('error', reject);
          response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks)) })); });
      });
      request.write('draft-');
      try {
        await ready; identity = null; onLease = null; request.end('fixture');
        const response = await received; assert.equal(response.status, 409); assert.equal(response.body.code, 'stale_workspace');
        assert.equal(count(), before);
      } finally { request.destroy(); onLease = null; identity = { id: scope.workspaceId, epoch: scope.workspaceEpoch }; }
    });
    await check('workspace loss before ownership commit removes provisional upload', async () => {
      const before = count(), finalLease = leaseCalls + 3;
      beforeLease = () => { if (leaseCalls === finalLease) identity = null; };
      try {
        const response = await post(scope);
        assert.equal(response.status, 409);
        assert.equal((await response.json()).code, 'stale_workspace');
        assert.equal(leaseCalls, finalLease);
        assert.equal(count(), before);
      } finally { beforeLease = null; identity = workspace; }
    });
    await check('missing draft resolver refuses upload rather than falling back to Classic', async () => {
      const unavailable = createRouter({ uploads, auth: { denyRequest: () => null } });
      const { Readable } = require('node:stream');
      const req = Readable.from([Buffer.from('unused')]); Object.assign(req, { method: 'POST', url: '/api/upload',
        headers: { 'x-pi-gui-upload-conversation': JSON.stringify(scope), 'x-pi-gui-owner': JSON.stringify(classic) } });
      let code, body;
      await unavailable(req, { writeHead: status => { code = status; }, end: value => { body = JSON.parse(value); } });
      assert.equal(code, 503); assert.equal(body.code, 'uploads_unavailable');
    });
    await check('draft guard handles deleted workspaces, invalid header types and authority errors fail closed', async () => {
      identity = null; assert.equal(await guard(JSON.stringify(scope)), false);
      for (const value of [null, [], {}, 1, true]) assert.equal(await guard(value), false);
      identity = { id: scope.workspaceId, epoch: scope.workspaceEpoch };
      beforeLease = () => { throw Error('private fixture path'); };
      try { assert.equal(await guard(JSON.stringify(scope)), false); } finally { beforeLease = null; }
    });
    /* P2 附件草稿恢复：rehydrate 走与上传完全相同的会话守卫，服务端文件缺失时
     * 逐条如实降级（ok:false + code），不让客户端把不存在的附件摆回托盘。 */
    const postRehydrate = (items, value = scope, extra = {}) => fetch(url('/api/upload/rehydrate'), { method: 'POST',
      body: JSON.stringify({ items }), headers: headers(value, { 'Content-Type': 'application/json', ...extra }) });
    await check('rehydrate rejects non-object and over-limit bodies before ownership access', async () => {
      const before = leaseCalls;
      for (const body of ['null', '[]', '1', 'true', '"text"']) {
        const response = await fetch(url('/api/upload/rehydrate'), { method: 'POST', body, headers: headers(scope) });
        assert.equal(response.status, 400);
      }
      const response = await fetch(url('/api/upload/rehydrate'), { method: 'POST',
        body: ' '.repeat(1024 * 1024 + 1), headers: headers(scope) });
      assert.equal(response.status, 413);
      assert.equal((await response.json()).code, 'request_too_large');
      assert.equal(leaseCalls, before);
      assert.equal((await postRehydrate([])).status, 400);
    });
    await check('rehydrate returns native image metadata and separate exact bytes under the original conversation', async () => {
      const uploaded = await upload({ name: 'picture.png', body: tinyPng() });
      assert.equal(uploaded.kind, 'image');
      const response = await postRehydrate([{ serverId: uploaded.id }]);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.ok, true); assert.equal(result.results.length, 1);
      const entry = result.results[0];
      assert.equal(entry.ok, true); assert.equal(entry.kind, 'image'); assert.equal(entry.name, 'picture.png');
      assert.equal(entry.size, tinyPng().length);
      assert.equal(entry.mimeType, 'image/png');
      assert.equal('dataUrl' in entry, false);
      const original = await getContent(uploaded.id);
      assert.equal(original.status, 200);
      assert.equal(original.headers.get('content-type'), 'image/png');
      assert.equal(original.headers.get('cache-control'), 'no-store');
      assert.deepEqual(Buffer.from(await original.arrayBuffer()), tinyPng());
    });
    await check('rehydrate returns text extraction for text-like uploads', async () => {
      const uploaded = await upload({ name: 'note.md', body: '# 标题\n正文内容' });
      assert.equal(uploaded.kind, 'text');
      const result = await (await postRehydrate([{ serverId: uploaded.id }])).json();
      const entry = result.results[0];
      assert.equal(entry.ok, true); assert.equal(entry.kind, 'text');
      assert.ok(entry.text.includes('正文内容')); assert.ok(entry.chars > 0); assert.equal(entry.truncated, false);
    });
    await check('rehydrate reports missing server files per item without failing the batch', async () => {
      const missing = await upload({ name: 'gone.md', body: 'removed fixture bytes' });
      fs.unlinkSync(missing.path);
      const uploaded = await upload({ name: 'keep.md', body: 'still here' });
      const response = await postRehydrate([{ serverId: missing.id }, { serverId: uploaded.id }]);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.results.length, 2);
      assert.equal(result.results[0].ok, false); assert.equal(result.results[0].code, 'upload_unavailable');
      assert.equal(result.results[1].ok, true);
    });
    await check('rehydrate rejects malformed serverIds and empty batches before any authorization', async () => {
      const before = leaseCalls;
      for (const items of [null, [], 'garbage', [{ serverId: '../escape' }], [{ serverId: 'nothex_x.md' }],
        [{ serverId: 'a1b2c3d4e5f60718293a4b5c_反斜\\杠.md' }], [{}], [{ serverId: '' }]]) {
        const response = await postRehydrate(items);
        assert.equal(response.status, 400, JSON.stringify(items)); await response.arrayBuffer();
      }
      assert.equal(leaseCalls, before);
    });
    await check('rehydrate refuses stale or foreign scopes without reading bytes', async () => {
      for (const bad of [{ ...scope, workspaceEpoch: 'epoch-old' }, { ...scope, conversationId: 'unknown' }, '{']) {
        const response = await postRehydrate([{ serverId: 'a1b2c3d4e5f60718293a4b5c_x.md' }], bad);
        assert.equal(response.status, 409); assert.equal((await response.json()).code, 'stale_workspace');
      }
    });
    await check('rehydrate authentication runs before workspace resolution', async () => {
      const before = leaseCalls;
      const response = await postRehydrate([{ serverId: 'a1b2c3d4e5f60718293a4b5c_x.md' }], scope, { 'x-test-auth': 'denied' });
      assert.equal(response.status, 403); await response.arrayBuffer();
      assert.equal(leaseCalls, before);
    });
    await check('rehydrate stays inside the upload directory even for crafted names', async () => {
      const response = await postRehydrate([{ serverId: 'a1b2c3d4e5f60718293a4b5c_....md' }]);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.results[0].ok, false);
    });
    await check('two valid conversations in a shared workspace can only restore, read or retire their own drafts', async () => {
      assert.deepEqual(await guard(JSON.stringify(scope)), scope);
      assert.deepEqual(await guard(JSON.stringify(otherScope)), otherScope);
      const draftA = await upload({ name: 'owner-a.md', body: 'first conversation fixture' });
      const draftB = await upload({ name: 'owner-b.md', body: 'second conversation fixture' }, otherScope);
      for (const [owner, own, foreign] of [[scope, draftA, draftB], [otherScope, draftB, draftA]]) {
        const response = await postRehydrate([{ serverId: foreign.id }, { serverId: own.id }], owner);
        assert.equal(response.status, 200);
        const { results } = await response.json();
        assert.deepEqual(results[0], { ok: false, serverId: foreign.id, code: 'upload_unavailable' });
        assert.equal(results[1].text, own.text);
        for (const operation of [getContent, retire]) {
          const denied = await operation(foreign.id, owner);
          assert.equal(denied.status, 404);
          const result = await denied.json();
          assert.equal(result.code, 'upload_unavailable');
          assert.deepEqual(Object.keys(result).sort(), ['code', 'error', 'ok']);
        }
        const admitted = await getContent(own.id, owner);
        assert.equal(admitted.status, 200);
        assert.equal(await admitted.text(), own.text);
      }
      for (const operation of [getContent, retire]) {
        const denied = await operation(draftA.id, scope, { 'x-test-auth': 'denied' });
        assert.equal(denied.status, 403);
        await denied.arrayBuffer();
      }
      const removed = await retire(draftA.id);
      assert.equal(removed.status, 200);
      assert.equal((await removed.json()).ok, true);
      assert.equal(fs.readFileSync(draftA.path, 'utf8'), draftA.text);
      const afterRetire = await postRehydrate([{ serverId: draftA.id }]);
      assert.deepEqual((await afterRetire.json()).results, [
        { ok: false, serverId: draftA.id, code: 'upload_unavailable' },
      ]);
      const byteAccess = await getContent(draftA.id);
      assert.equal(byteAccess.status, 404);
      await byteAccess.arrayBuffer();
      const unaffected = await getContent(draftB.id, otherScope);
      assert.equal(unaffected.status, 200);
      assert.equal(await unaffected.text(), draftB.text);
    });
    await check('legacy history paths keep original bytes without granting draft access', async () => {
      const body = 'legacy original fixture bytes';
      const response = await fetch(url('/api/upload', { name: 'legacy.txt' }), {
        method: 'POST', body, headers: { 'x-test-auth': 'fixture-only', 'X-Pi-Gui-Owner': JSON.stringify(classic) },
      });
      assert.equal(response.status, 200);
      const historical = await response.json();
      assert.equal(historical.ok, true);
      for (const owner of [scope, otherScope]) {
        const result = await postRehydrate([{ serverId: historical.id }], owner);
        assert.equal(result.status, 200);
        assert.deepEqual((await result.json()).results, [
          { ok: false, serverId: historical.id, code: 'upload_unavailable' },
        ]);
        for (const operation of [getContent, retire]) {
          const denied = await operation(historical.id, owner);
          assert.equal(denied.status, 404);
          assert.equal((await denied.json()).code, 'upload_unavailable');
        }
      }
      assert.equal(fs.readFileSync(historical.path, 'utf8'), body);
    });
    await check('rehydrate rejects duplicate identifiers without repeating extraction', async () => {
      const entry = await upload({ name: 'unique.txt', body: 'one attachment' });
      const response = await postRehydrate([{ serverId: entry.id }, { serverId: entry.id }]);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'duplicate_upload');
    });
    await check('server recreation restores every mixed attachment in order, including a signed image above 8 MiB', async () => {
      const image = largePng();
      assert.ok(image.length > 8 * 1024 * 1024 && image.length <= 32 * 1024 * 1024);
      const video = Buffer.from('00000018667479706d703432000000006d70343269736f6d000000086d646174', 'hex');
      const fixtures = [
        { name: 'large.png', body: image, kind: 'image', mime: 'image/png' },
        ...documentFiles().slice(0, 2).map(fixture => ({ ...fixture, kind: 'text' })),
        { name: 'video.mp4', body: video, kind: 'binary' },
        { name: 'raw.bin', body: Buffer.from([0, 1, 127, 255]), kind: 'binary' },
        { name: 'renamed.png', body: Buffer.from('ordinary bytes, not an image'), kind: 'binary', signatureMismatch: true },
        ...Array.from({ length: 5 }, (_, i) => ({ name: `note-${i}.txt`, body: Buffer.from(`attachment ${i}`), kind: 'text' })),
      ];
      const uploaded = [];
      for (const fixture of fixtures) {
        const entry = await upload(fixture);
        assert.equal(entry.kind, fixture.kind);
        if (fixture.signatureMismatch) assert.ok(entry.error);
        uploaded.push(entry);
      }
      const prior = uploads;
      await stop();
      await start();
      assert.notEqual(uploads, prior);
      const response = await postRehydrate(uploaded.map(({ id }) => ({ serverId: id })));
      assert.equal(response.status, 200);
      const { results } = await response.json();
      assert.equal(results.length, fixtures.length);
      assert.deepEqual(results.map(result => result.serverId), uploaded.map(result => result.id));
      for (const [i, result] of results.entries()) {
        const fixture = fixtures[i];
        const { id, ...saved } = uploaded[i];
        assert.deepEqual(result, { ...saved, id, serverId: id });
        assert.equal('dataUrl' in result, false);
        const original = await getContent(id);
        assert.equal(original.status, 200);
        assert.equal(original.headers.get('content-type'), fixture.mime || 'application/octet-stream');
        assert.equal(Number(original.headers.get('content-length')), fixture.body.length);
        assert.equal(sha256(Buffer.from(await original.arrayBuffer())), sha256(fixture.body));
      }
    });
    await check('rehydrate suppresses a completed text result when workspace identity changes before the response', async () => {
      const uploaded = await upload({ name: 'lease-at-rehydrate.md', body: 'fixture metadata extraction' });
      const finalLease = leaseCalls + 2;
      beforeLease = () => { if (leaseCalls === finalLease) identity = null; };
      try {
        const response = await postRehydrate([{ serverId: uploaded.id }]);
        assert.equal(response.status, 409);
        const result = await response.json();
        assert.equal(result.code, 'stale_workspace');
        assert.equal('results' in result, false);
      } finally { beforeLease = null; identity = workspace; }
    });
  } finally { await stop(); fs.rmSync(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
