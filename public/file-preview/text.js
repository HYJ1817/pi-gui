import { node, navigationButton, toolbarMenu, searchControl, decodeText } from './common.js';
import { highlightSource } from '../ui/source-highlight.js';

const MAX_LINES = 100000;
const WINDOW_LINES = 180;
const MAX_MATCHES = 10000;

export async function mount(ctx) {
  let disposed = false, sourceText = '', lines = [], query = String(ctx.state?.search || '').slice(0, 256), matches = [], matchIndex = -1;
  let wrap = ctx.state?.wrap === true, lineNumbers = ctx.state?.lineNumbers !== false;
  let encoding = ctx.state?.encoding || 'auto', lastGoodEncoding, bytes;
  const referenceLine = Math.max(0, Math.trunc(Number(ctx.request.line) || 0));
  const referenceEnd = Math.max(referenceLine, Math.trunc(Number(ctx.request.endLine) || referenceLine));
  let target = referenceLine, endTarget = referenceEnd;
  let offsets = [0], widths = [], rowHeight = 20, charWidth = 8, measuredWidth = 0;
  let renderedFirst = -1, renderedLast = -1;
  const live = () => !disposed && !ctx.resources.signal.aborted && ctx.resources.isCurrent();
  const view = node('div', 'fp-text');
  const scroller = node('div', 'fp-text-scroll files-preview-scroll');
  scroller.tabIndex = 0; scroller.setAttribute('aria-label', '文件文本预览');
  const code = node('div', 'fp-text-code');
  const top = node('div', 'fp-text-spacer'), rows = node('div', 'fp-text-rows'), bottom = node('div', 'fp-text-spacer');
  code.append(top, rows, bottom); scroller.append(code); view.append(scroller); ctx.host.append(view);
  const count = node('span', 'fp-text-count'); count.setAttribute('role', 'status');
  const previous = navigationButton('上一个匹配项', event => move(-1, event.detail > 0));
  const next = navigationButton('下一个匹配项', event => move(1, event.detail > 0));
  const location = node('input', 'ds-input fp-line-input'); location.type = 'number'; location.min = '1'; location.step = '1'; location.placeholder = '行'; location.setAttribute('aria-label', '跳到行');
  location.addEventListener('change', () => goTo(Number(location.value)));
  const encodings = [['auto', '自动编码'], ['utf-8', 'UTF-8'], ['gb18030', 'GB18030'], ['utf-16le', 'UTF-16 LE'], ['utf-16be', 'UTF-16 BE']];
  function copyRange() {
    const first = Math.max(0, referenceLine - 1), last = Math.min(lines.length - 1, referenceEnd - 1);
    const parts = lines.slice(first, last + 1);
    if (!parts.length) return;
    const startColumn = Math.max(0, (Number(ctx.request.column) || 1) - 1);
    const endColumn = Number(ctx.request.endColumn);
    if (parts.length === 1) parts[0] = parts[0].slice(startColumn, endColumn > 0 ? endColumn : undefined);
    else { if (endColumn > 0) parts[parts.length - 1] = parts.at(-1).slice(0, endColumn); parts[0] = parts[0].slice(startColumn); }
    void copyText(parts.join('\n'));
  }
  const options = toolbarMenu(ctx, () => {
    const choices = encodings.map(([value, label]) => ({ label: `${label}${encoding === value ? ' ✓' : ''}`, onClick: () => { encoding = value; decode(); } }));
    if (!lines.length) return choices;
    return [
      { label: wrap ? '关闭自动换行' : '自动换行', onClick: () => { wrap = !wrap; measure(); render(); } },
      { label: lineNumbers ? '隐藏行号' : '显示行号', onClick: () => { lineNumbers = !lineNumbers; measure(); render(); } },
      { separator: true },
      { label: '复制全文', onClick: () => void copyText(sourceText) },
      ...(referenceLine ? [{ label: '复制引用区间', onClick: copyRange }] : []),
      { separator: true },
      ...choices,
    ];
  });
  const search = searchControl(ctx.toolbar, value => { query = value; find(); });
  search.value = query;
  options.disabled = search.disabled = previous.disabled = next.disabled = location.disabled = true;
  search.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); search.value = ''; query = ''; find(); }
  });
  ctx.toolbar.append(previous, next, location, count, options);
  async function copyText(text) {
    const current = lines;
    try { await navigator.clipboard.writeText(text); if (live() && lines === current) count.textContent = '已复制'; }
    catch { if (live() && lines === current) count.textContent = '无法访问剪贴板'; }
  }
  function measure() {
    view.classList.toggle('is-wrapped', wrap); view.classList.toggle('no-line-numbers', !lineNumbers);
    const style = scroller.ownerDocument.defaultView.getComputedStyle(scroller);
    rowHeight = Math.max(16, parseFloat(style.lineHeight) || 20);
    charWidth = Math.max(6, (parseFloat(style.fontSize) || 13) * .62);
    measuredWidth = scroller.clientWidth || 640;
    const available = Math.max(80, measuredWidth - (lineNumbers ? 68 : 24));
    offsets = new Float64Array(lines.length + 1);
    for (let i = 0; i < lines.length; i++) offsets[i + 1] = offsets[i] + rowHeight * (wrap ? Math.max(1, Math.ceil(widths[i] * charWidth / available)) : 1);
    code.style.minWidth = wrap ? '' : `${Math.min(16 * 1024 * 1024, widths.reduce((max, width) => Math.max(max, width), 0) * charWidth + 72)}px`;
  }
  function indexAt(position) {
    let low = 0, high = lines.length;
    while (low < high) { const mid = (low + high) >>> 1; if (offsets[mid + 1] <= position) low = mid + 1; else high = mid; }
    return low;
  }
  function goTo(value, rangeEnd = value) {
    if (!lines.length || !Number.isFinite(value)) return;
    target = Math.max(1, Math.min(lines.length, Math.trunc(value))); endTarget = Math.min(lines.length, Math.max(target, rangeEnd));
    location.value = String(target); scroller.scrollTop = Math.max(0, offsets[target - 1] - rowHeight * 2); render();
  }
  function render(force = true) {
    if (!live() || !lines.length) return;
    const first = Math.max(0, indexAt(scroller.scrollTop) - 12), last = Math.min(lines.length, first + WINDOW_LINES);
    // Programmatic line/search jumps deliver a later native scroll event. Do
    // not replace the same text nodes and destroy the just-created selection.
    if (!force && first === renderedFirst && last === renderedLast) return;
    renderedFirst = first; renderedLast = last;
    const hitLines = new Set(matches.map(item => item.line));
    const fragment = document.createDocumentFragment();
    for (let i = first; i < last; i++) {
      const targeted = target > 0 && i + 1 >= target && i + 1 <= endTarget;
      const row = node('div', `fp-text-line${targeted ? ' is-target files-line-highlight' : ''}${hitLines.has(i) ? ' has-match' : ''}`);
      row.dataset.line = String(i + 1);
      if (targeted) { row.dataset.lineFrom = String(target); row.dataset.lineTo = String(endTarget); row.classList.add('files-line-highlight'); row.hidden = false; }
      const gutter = node('span', 'fp-text-gutter files-preview-gutter', String(i + 1)); gutter.dataset.line = String(i + 1); gutter.setAttribute('aria-hidden', 'true');
      const text = node('span', 'fp-text-source');
      text.innerHTML = highlightSource(lines[i], ctx.meta.name || ctx.request.name || ctx.request.path).html;
      row.append(gutter, text); fragment.append(row);
    }
    rows.replaceChildren(fragment);
    // A document Selection steals Chromium's input caret. Highlight only the
    // active slice, even across syntax tokens, without selecting it while typing.
    const item = matches[matchIndex];
    if (item && item.line >= first && item.line < last) {
      const range = columnRange(item.line + 1, item.column + 1, query.length);
      if (range && !range.collapsed) {
        const hit = node('mark', 'fp-md-hit is-current');
        hit.append(range.extractContents()); range.insertNode(hit);
      }
    }
    // Browser measurements refine wrap estimates without ever mounting the file
    // in full. Search/line jumps work against the same bounded prefix index.
    let adjusted = false;
    if (wrap) for (const row of rows.children) {
      const i = Number(row.dataset.line) - 1, actual = row.getBoundingClientRect().height;
      if (actual > 0 && Math.abs(actual - (offsets[i + 1] - offsets[i])) > .5) {
        const delta = actual - (offsets[i + 1] - offsets[i]);
        for (let j = i + 1; j < offsets.length; j++) offsets[j] += delta;
        adjusted = true;
      }
    }
    top.style.height = `${offsets[first] || 0}px`; bottom.style.height = `${Math.max(0, offsets[lines.length] - (offsets[last] || 0))}px`;
    if (adjusted) scroller.setAttribute('aria-rowcount', String(lines.length));
  }
  function columnRange(line, column, length = 1) {
    const element = rows.querySelector(`[data-line="${line}"] .fp-text-source`);
    if (!element) return;
    const doc = element.ownerDocument, walker = doc.createTreeWalker(element, doc.defaultView.NodeFilter.SHOW_TEXT);
    const nodes = []; let text, total = 0;
    while ((text = walker.nextNode())) { nodes.push({ text, from: total }); total += text.length; }
    if (!nodes.length) return;
    const start = Math.min(total, Math.max(0, column - 1)), end = Math.min(total, start + length);
    const a = nodes.find(item => start <= item.from + item.text.length) || nodes.at(-1);
    const b = nodes.find(item => end <= item.from + item.text.length) || nodes.at(-1);
    const range = doc.createRange(); range.setStart(a.text, start - a.from); range.setEnd(b.text, end - b.from);
    return range;
  }
  function selectColumn(line, column, length) {
    const range = columnRange(line, column, length);
    if (!range) return;
    const selection = rows.ownerDocument.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
  }
  function find() {
    matches = []; matchIndex = -1;
    const needle = query.toLocaleLowerCase();
    if (needle) for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
      const lower = lines[i].toLocaleLowerCase(); let at = 0;
      while ((at = lower.indexOf(needle, at)) >= 0 && matches.length < MAX_MATCHES) { matches.push({ line: i, column: at }); at += Math.max(1, needle.length); }
    }
    previous.disabled = next.disabled = matches.length === 0;
    count.textContent = needle ? `${matches.length}${matches.length === MAX_MATCHES ? '+' : ''} 处` : `${lines.length} 行`;
    if (matches.length) { matchIndex = 0; showMatch(); } else render();
  }
  function showMatch(select = false) {
    const item = matches[matchIndex];
    goTo(item.line + 1);
    rows.querySelector('mark.is-current')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', container: 'nearest' });
    if (select) selectColumn(item.line + 1, item.column + 1, query.length);
    count.textContent = `${matchIndex + 1}/${matches.length}${matches.length === MAX_MATCHES ? '+' : ''}`;
  }
  function move(delta, select = false) {
    if (!matches.length) return;
    matchIndex = (matchIndex + delta + matches.length) % matches.length;
    showMatch(select);
  }
  function decode() {
    let text, decoded;
    try {
      text = decodeText(bytes, encoding);
      decoded = text.split(/\r\n|\r|\n/, MAX_LINES + 1);
      if (decoded.length > MAX_LINES) throw new Error('line_budget');
    } catch (error) {
      if (!lastGoodEncoding) {
        if (encoding !== 'auto') { encoding = 'auto'; return decode(); }
        ctx.error(error?.message === 'binary_text' ? '此二进制文件无法作为文本预览。' : '文本编码不受支持，或文件超过 100,000 行的预览范围。');
        return false;
      }
      // ctx.error disposes the reader and its only encoding menu. Keep the
      // already-authorized bytes, but no stale text, copy or navigation state.
      sourceText = ''; lines = []; widths = []; offsets = [0]; matches = []; matchIndex = -1;
      rows.replaceChildren(); count.textContent = ''; location.value = '';
      search.disabled = previous.disabled = next.disabled = location.disabled = true;
      const reason = error?.message === 'line_budget' ? '当前编码下超过 100,000 行' : '当前编码无法读取此文件';
      const notice = node('p', 'files-preview-note fp-fallback', `${reason}，请在“阅读选项”中切换编码。`);
      notice.setAttribute('role', 'alert'); view.replaceChildren(notice);
      return false;
    }
    lastGoodEncoding = encoding; sourceText = text; lines = decoded;
    if (scroller.parentNode !== view) view.replaceChildren(scroller);
    options.disabled = search.disabled = location.disabled = false;
    widths = lines.map(line => { let width = 0; for (const char of line) width += char === '\t' ? 4 : char.codePointAt(0) > 255 ? 2 : 1; return width; });
    measure();
    // Establish the new scroll extent before jumping to a restored search hit.
    if (query) { matches = []; matchIndex = -1; render(); }
    find();
    return true;
  }
  const onScroll = () => render(false); scroller.addEventListener('scroll', onScroll, { passive: true });
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (live() && lines.length && scroller.clientWidth !== measuredWidth) { measure(); render(); } }) : null;
  observer?.observe(scroller);
  const dispose = () => { if (disposed) return; disposed = true; observer?.disconnect(); scroller.removeEventListener('scroll', onScroll); bytes = null; sourceText = ''; lines = []; widths = []; };
  ctx.resources.own(dispose);
  const getState = () => ({ scrollTop: scroller.scrollTop, scrollLeft: scroller.scrollLeft, wrap, lineNumbers, encoding: lastGoodEncoding || 'auto', line: target, search: query });
  try {
    bytes = await ctx.access.bytes(4 * 1024 * 1024);
    if (!live()) return { dispose, getState };
    if (!decode()) return { dispose, getState };
    scroller.scrollTop = Math.max(0, Number(ctx.state?.scrollTop) || 0); scroller.scrollLeft = Math.max(0, Number(ctx.state?.scrollLeft) || 0); render();
    if (target && !Object.hasOwn(ctx.state || {}, 'scrollTop')) {
      goTo(target, endTarget);
      if (ctx.request.column) {
        const endColumn = Number(ctx.request.endColumn);
        selectColumn(target, Number(ctx.request.column), target === endTarget && endColumn >= Number(ctx.request.column) ? endColumn - Number(ctx.request.column) + 1 : 1);
      }
    }
  } catch (error) { if (live()) ctx.error(error?.code === 'binary_text' ? '此二进制文件无法作为文本预览。' : '此文件无法作为文本预览。'); }
  return { dispose, getState };
}
