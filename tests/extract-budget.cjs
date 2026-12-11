// Production DOCX extraction and upload entry points, deterministic TEMP bytes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { zipSync } = require('fflate');
const { zipParts } = require('./fixtures/attachment-files.cjs');

const document = text => '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + text + '</w:body></w:document>';
const paragraph = text => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
const zip = xml => zipParts([['word/document.xml', xml]]);
const stored = xml => Buffer.from(zipSync({ 'word/document.xml': [Buffer.from(xml), { level: 0 }] }));
const central = bytes => bytes.readUInt32LE(bytes.length - 6);
function fixtureBytes(length) {
  const bytes = Buffer.alloc(length);
  let state = 0x31415926;
  for (let index = 0; index < bytes.length; index++) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    bytes[index] = state & 255;
  }
  return bytes;
}
function declaredSizes(bytes, size) {
  const result = Buffer.from(bytes);
  let offset = central(result);
  while (result.readUInt32LE(offset) === 0x02014b50) {
    result.writeUInt32LE(size, offset + 24);
    result.writeUInt32LE(size, result.readUInt32LE(offset + 42) + 22);
    offset += 46 + result.readUInt16LE(offset + 28) + result.readUInt16LE(offset + 30) + result.readUInt16LE(offset + 32);
  }
  return result;
}
let passed = 0, failed = 0;
async function check(label, run) {
  try { await run(); passed++; console.log('PASS ' + label); }
  catch (error) { failed++; console.error('FAIL ' + label + '\n' + error.stack); }
}

(async () => {
  const { extractDocx, MAX_INLINE_CHARS } = await import('../lib/extract.js');
  const { inspectZip, ZIP_LIMITS } = await import('../public/file-preview/zip-policy.js');
  const { inspectOffice, OFFICE_LIMITS } = await import('../public/file-preview/office-policy.js');
  const good = zip(document(paragraph('有效文档 &amp; 😀')));
  const highRatio = zip(document(paragraph('x'.repeat(8 * 1024 * 1024))));
  await check('high compression is rejected by both upload and preview before inflate', () => {
    assert.throws(() => extractDocx(highRatio));
    assert.throws(() => inspectZip(highRatio));
    assert.equal(extractDocx(good).text, '有效文档 & 😀');
  });
  await check('forged output size cannot hide actual decompression growth', () => {
    const forged = Buffer.from(highRatio);
    forged.writeUInt32LE(128, 22); forged.writeUInt32LE(128, central(forged) + 24);
    assert.throws(() => extractDocx(forged));
    assert.throws(() => inspectZip(forged).read('word/document.xml'));
  });
  await check('entry count is rejected even when unused entries have zero output', () => {
    const entries = Array.from({ length: ZIP_LIMITS.maxEntries }, (_, index) => ['unused/' + index, '']);
    const bytes = zipParts([['word/document.xml', document(paragraph('text'))], ...entries]);
    assert.throws(() => extractDocx(bytes));
  });
  await check('single and total declarations are checked before document expansion', () => {
    const payload = fixtureBytes(100000);
    for (const bytes of [
      declaredSizes(zipParts([['word/document.xml', payload]]), ZIP_LIMITS.maxEntryBytes + 1),
      declaredSizes(zipParts(Array.from({ length: 5 }, (_, index) => [index ? 'unused/' + index : 'word/document.xml', payload])), 14 * 1024 * 1024),
    ]) {
      assert.throws(() => inspectZip(bytes), error => error.code === 'zip_budget');
      assert.throws(() => extractDocx(bytes));
    }
  });
  await check('corruption and malformed XML reject with safe errors and preserve later extraction', () => {
    const corrupt = Buffer.from(good); corrupt[30 + Buffer.byteLength('word/document.xml') + 2] ^= 255;
    for (const bytes of [corrupt, good.subarray(0, -5), zip(document('<w:p><w:r><w:t>broken</w:p>')), zip(document(paragraph('&#x110000;')))]) {
      assert.throws(() => extractDocx(bytes), error => !error.message.includes('word/document.xml') && !error.message.includes('110000'));
    }
    assert.equal(extractDocx(good).text, '有效文档 & 😀');
  });
  await check('DTD and entity declarations are refused before XML parsing', () => {
    assert.throws(() => extractDocx(zip('<!DOCTYPE d [<!ENTITY x "expanded">]>' + document(paragraph('&x;')))));
  });
  await check('node and nesting budgets precede DOM allocation', () => {
    const nodeBytes = stored(document('<w:p>' + '<w:r/>'.repeat(OFFICE_LIMITS.xmlNodes + 1) + '</w:p>'));
    assert.doesNotThrow(() => inspectZip(nodeBytes).read('word/document.xml'));
    assert.throws(() => extractDocx(nodeBytes));
    assert.throws(() => extractDocx(stored(document('<w:p>'.repeat(102) + paragraph('x') + '</w:p>'.repeat(102)))));
    let calls = 0;
    assert.throws(() => inspectOffice(zip(document('<w:p>'.repeat(102) + paragraph('x') + '</w:p>'.repeat(102))), 'docx', { validateXml() { calls++; } }));
    assert.equal(calls, 0);
  });
  await check('plain text budget is enforced independently of byte and ZIP limits', () => {
    const bytes = stored(document(paragraph('a'.repeat(OFFICE_LIMITS.textChars + 1))));
    assert.doesNotThrow(() => inspectZip(bytes).read('word/document.xml'));
    assert.throws(() => extractDocx(bytes));
  });
  await check('XML byte budget precedes parser and does not depend on compression ratio', () => {
    const bytes = stored(document('<!--' + ' '.repeat(OFFICE_LIMITS.xmlBytes) + '-->' + paragraph('valid')));
    assert.doesNotThrow(() => inspectZip(bytes).read('word/document.xml'));
    assert.throws(() => extractDocx(bytes));
  });
  await check('alternate namespace prefixes, UTF-16 and CDATA preserve normal text', () => {
    const xml = document(paragraph('UTF-16')).replaceAll('w:', 'word:').replace('xmlns:w=', 'xmlns:word=');
    assert.equal(extractDocx(zipParts([['word/document.xml', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')])]])).text, 'UTF-16');
    assert.equal(extractDocx(zip(document(paragraph('<![CDATA[<literal>&data]]>')))).text, '<literal>&data');
  });
  await check('nested paragraphs do not multiply extracted text', () => {
    const text = 'nested once';
    const result = extractDocx(zip(document('<w:p>'.repeat(75) + '<w:r><w:t>' + text + '</w:t></w:r>' + '</w:p>'.repeat(75))));
    assert.equal(result.text, text);
  });
  await check('nested text runs cannot repeatedly project one subtree past the output budget', () => {
    const xml = document('<w:p><w:r>' + '<w:t>'.repeat(75) + 'x'.repeat(60000) + '</w:t>'.repeat(75) + '</w:r></w:p>');
    assert.throws(() => extractDocx(stored(xml)));
    assert.equal(extractDocx(good).text, '有效文档 & 😀');
  });
  const rejectionStart = performance.now(), rejectionRss = process.memoryUsage().rss;
  for (let index = 0; index < 100; index++) assert.throws(() => extractDocx(highRatio));
  console.log(JSON.stringify({ rejectedDocuments: 100, archiveBytes: highRatio.length, declaredXmlBytes: 8 * 1024 * 1024 + 146,
    elapsedMs: Number((performance.now() - rejectionStart).toFixed(2)), rssDelta: process.memoryUsage().rss - rejectionRss }));
  const text = fixtureBytes(900000).toString('hex');
  const large = zip(document(paragraph(text)));
  const start = performance.now(), before = process.memoryUsage();
  await check('normal large document retains all text beyond inline display cap', () => {
    const result = extractDocx(large);
    assert.equal(result.text, text);
    assert.ok(result.text.length > MAX_INLINE_CHARS * 10);
  });
  const singleMs = performance.now() - start;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-extract-budget-'));
  const { createUploads } = await import('../server/uploads.js');
  const uploads = createUploads({ dataDir: root });
  const server = http.createServer((req, res) => uploads.handle(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const concurrentStart = performance.now();
  try {
    await check('concurrent upload rejection stays isolated and normal DOCX uploads recover', async () => {
      const bodies = [large, highRatio, large, highRatio, good, good];
      const results = await Promise.all(bodies.map(async (body, index) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/upload?name=${index}.docx`, { method: 'POST', body });
        assert.equal(response.status, 200);
        return response.json();
      }));
      assert.deepEqual(results.map(result => result.kind), ['text', 'binary', 'text', 'binary', 'text', 'text']);
      assert.ok(results.filter(result => result.kind === 'binary').every(result => result.error));
      assert.ok(results.every(result => result.ok && fs.existsSync(result.path)));
      assert.equal(results[0].text.length, MAX_INLINE_CHARS);
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
  const after = process.memoryUsage();
  console.log(JSON.stringify({ archiveBytes: large.length, xmlBytes: Buffer.byteLength(document(paragraph(text))), textChars: text.length,
    singleMs: Number(singleMs.toFixed(2)), concurrentMs: Number((performance.now() - concurrentStart).toFixed(2)),
    rssBefore: before.rss, rssAfter: after.rss, rssDelta: after.rss - before.rss, maxRSSKiB: process.resourceUsage().maxRSS }));
  console.log(`Extract budget: ${passed}/${passed + failed}; failed=${failed}; skipped=0`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
