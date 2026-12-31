import path from 'node:path';
import { localGit } from './git.js';
import { directory, hash, inspect, MaterialError, readLocal, requireFact, safeName, screen, stamp } from './files.js';

// For composition-root injection into delegation input validation. This is
// only a conservative secret screen, never an authorization decision.
export { screen };

const OUTPUT_LIMIT = 256 * 1024;
const MAX_ITEMS = 24;
const closed = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).every(key => keys.includes(key));
const asError = error => error instanceof MaterialError ? error : new MaterialError('material_unavailable');

function parse(request) {
  requireFact(closed(request, ['files', 'sections', 'commit', 'patch']));
  const { files = [], sections = [], commit = null, patch = false } = request;
  requireFact(Array.isArray(files) && Array.isArray(sections) && typeof patch === 'boolean'
    && (!patch || files.length) && files.length + sections.length <= MAX_ITEMS);
  requireFact(commit === null || typeof commit === 'string' && /^(?:HEAD|[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit),
    'invalid_commit');
  requireFact(files.length || sections.length || commit);
  const items = [];
  const seen = new Set();
  for (const [index, name] of files.entries()) {
    requireFact(typeof name === 'string' && name.length <= 320 && !seen.has(name.toLowerCase()));
    seen.add(name.toLowerCase());
    items.push({ kind: 'file', index, path: name });
  }
  for (const [index, section] of sections.entries()) {
    requireFact(closed(section, ['path', 'startLine', 'endLine']));
    const { path: name, startLine, endLine } = section;
    requireFact(typeof name === 'string' && name.length <= 320 && !seen.has(name.toLowerCase())
      && Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine) && startLine >= 1 && endLine >= startLine);
    requireFact(!items.some(other => other.path.toLowerCase() === name.toLowerCase()
      && (other.path !== name || startLine <= other.endLine && endLine >= other.startLine)));
    items.push({ kind: 'section', index, path: name, startLine, endLine });
  }
  return { items, commit, patch };
}

function sectionText(text, item) {
  const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
  requireFact(item.endLine <= lines.length, 'section_range');
  return lines.slice(item.startLine - 1, item.endLine).join('');
}

// One exact unified hunk over raw bytes between common line prefix and suffix.
// Does not consult Git attributes, invoke any diff drivers, or follow a rename
// into the other leg. Staged and working are always separate and ordered.
function difference(name, before, after) {
  if (before?.digest === after?.digest && before?.mode === after?.mode) return '';
  const a = before?.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const b = after?.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const lines = ['diff --git a/' + name + ' b/' + name];
  if (!before) lines.push('new file mode ' + after.mode);
  else if (!after) lines.push('deleted file mode ' + before.mode);
  else if (before.mode !== after.mode) lines.push('old mode ' + before.mode, 'new mode ' + after.mode);
  if (before?.digest === after?.digest || !a.length && !b.length) return lines.join('\n') + '\n';
  let prefix = 0, suffix = 0;
  const min = Math.min(a.length, b.length);
  while (prefix < min && a[prefix] === b[prefix]) prefix++;
  while (suffix < min - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++;
  const start = Math.max(0, prefix - 3), tail = Math.max(0, suffix - 3);
  function range(list) {
    const count = list.length - start - tail;
    return (count ? start + 1 : start) + ',' + count;
  }
  lines.push('--- ' + (before ? 'a/' + name : '/dev/null'), '+++ ' + (after ? 'b/' + name : '/dev/null'),
    '@@ -' + range(a) + ' +' + range(b) + ' @@');
  const chunk = (mark, list) => list.map(line => mark + line + (line.endsWith('\n') ? '' : '\n\\ No newline at end of file\n')).join('');
  return lines.join('\n') + '\n' + chunk(' ', a.slice(start, prefix)) + chunk('-', a.slice(prefix, a.length - suffix))
    + chunk('+', b.slice(prefix, b.length - suffix)) + chunk(' ', b.slice(b.length - suffix, b.length - tail));
}

async function collect(item, root, git, snapshot, selection) {
  const name = item.path;
  const withPatch = item.kind === 'file' && selection.patch;
  const before = item.before;
  requireFact(!snapshot?.ignored.includes(name), 'ignored');
  const local = (!selection.commit || withPatch) && before.exists ? await readLocal(root, name, before) : null;
  const source = selection.commit ? await git.blob(snapshot.tree.get(name)) : local;
  const result = [];
  const proof = [before.witness, source?.digest];
  if (source) {
    const range = item.kind === 'section' ? { startLine: item.startLine, endLine: item.endLine } : {};
    const text = item.kind === 'section' ? sectionText(source.text, item) : source.text;
    result.push({ kind: item.kind, path: name, ...range, version: snapshot?.oid ?? 'working', text });
  } else requireFact(withPatch && !selection.commit, 'missing');
  if (withPatch) {
    const base = await git.blob(snapshot.base.get(name));
    const staged = await git.blob(snapshot.index.get(name));
    requireFact(local || base || staged, 'missing');
    if (local && process.platform === 'win32') local.mode = staged?.mode ?? '100644';
    const working = difference(name, staged, local);
    const cached = difference(name, base, staged);
    proof.push(base?.digest, staged?.digest, local?.digest);
    const pair = { kind: 'patch', path: name, base: snapshot.head };
    if (cached) result.push({ ...pair, version: 'staged', text: cached });
    if (working) result.push({ ...pair, version: staged ? 'working' : 'untracked', text: working });
    if (!cached && !working) result.push({ ...pair, version: 'unchanged', text: '' });
  }
  return { result, proof };
}

// All sections are one-based inclusive lines in SPEC.md or specs/**/*.md
// (also .markdown). commit pins selected sources, patch adds selected files'
// current HEAD -> index -> working bytes independently. No automatic expansion.
export function createAgentMaterial({ cwd } = {}) {
  let root, owner;
  try {
    requireFact(typeof cwd === 'string' && path.isAbsolute(cwd) && !/^[\\/]{2}/.test(cwd), 'workspace_unavailable');
    root = path.resolve(cwd);
    owner = directory(root);
  } catch { throw new MaterialError('workspace_unavailable'); }

  async function build(request) {
    // A pasted excerpt is an independent source. It can never replace
    // file contents or be cited as a path, commit or patch.
    if (closed(request, ['note']) && Object.hasOwn(request, 'note')) {
      const { note } = request;
      requireFact(typeof note === 'string' && note.trim() && note.length <= 32000 && note.isWellFormed());
      requireFact(directory(root) === owner, 'workspace_changed');
      screen(note);
      const info = { kind: 'note', bytes: Buffer.byteLength(note), digest: hash(note) };
      const text = JSON.stringify(info) + '\n' + note + '\n';
      return { digest: stamp([1, owner, info]), text, included: [info], excluded: [], truncated: false };
    }
    const selection = parse(request);
    const { items, commit, patch } = selection;
    requireFact(directory(root) === owner, 'workspace_changed');
    const included = [], excluded = [], blocks = [], proofs = [], selected = [];
    let size = 0, truncated = false;
    function exclude(item, error) {
      const reason = asError(error).code;
      if (reason === 'limit') truncated = true;
      excluded.push({ kind: item.kind, index: item.index, reason });
    }
    function add(parts) {
      // Body lengths delimit untrusted source text; render as plain text only.
      const entries = parts.map(({ text, ...metadata }) => {
        screen(text);
        const info = { ...metadata, bytes: Buffer.byteLength(text), digest: hash(text) };
        return { info, block: JSON.stringify(info) + '\n' + text + '\n' };
      });
      const bytes = entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.block), 0);
      requireFact(bytes + size <= OUTPUT_LIMIT && included.length + entries.length <= 64, 'limit');
      size += bytes;
      for (const entry of entries) { included.push(entry.info); blocks.push(entry.block); }
    }
    for (const item of items) {
      try {
        const name = safeName(item.path);
        if (item.kind === 'section') requireFact(name === 'SPEC.md'
          || name.startsWith('specs/') && /\.(?:md|markdown)$/i.test(name)
          && name.split('/').every(part => !part.startsWith('.')), 'not_spec');
        selected.push({ ...item, before: inspect(root, name) });
      } catch (error) { exclude(item, error); }
    }
    const names = [...new Set(selected.map(item => item.path))];
    const files = selected.filter(item => item.kind === 'file').map(item => item.path);
    const git = localGit(root);
    requireFact(git || !commit && !patch, 'git_unavailable');
    const snapshot = await git?.snapshot(selection, names, files);
    if (commit) {
      try { add([{ kind: 'commit', version: snapshot.oid, text: await git.message(snapshot.oid) }]); }
      catch (error) { exclude({ kind: 'commit', index: 0 }, error); }
    }
    for (const item of selected) {
      try {
        const { result, proof } = await collect(item, root, git, snapshot, selection);
        add(result);
        proofs.push(proof);
      } catch (error) { exclude(item, error); }
    }
    if (git) {
      git.verify();
      const after = await git.snapshot(selection, names, files);
      requireFact(after.witness === snapshot.witness, 'material_changed');
    } else requireFact(!localGit(root), 'material_changed');
    requireFact(directory(root) === owner, 'workspace_changed');
    for (const item of selected) {
      requireFact(inspect(root, item.path).witness === item.before.witness, 'material_changed');
    }
    const text = blocks.join('');
    const digest = stamp([1, owner, selection, snapshot?.witness, proofs, included, excluded, truncated, hash(text)]);
    return { digest, text, included, excluded, truncated };
  }

  async function preview(request) {
    try { return await build(request); }
    catch (error) { throw asError(error); }
  }

  // Call immediately before authorized dispatch and consume only this frozen
  // text. Matching a digest proves neither identity of the recipient nor consent.
  async function verify(selection, expectedDigest) {
    requireFact(typeof expectedDigest === 'string' && /^[a-f0-9]{64}$/.test(expectedDigest), 'invalid_digest');
    const fresh = await preview(selection);
    requireFact(fresh.digest === expectedDigest, 'material_changed');
    requireFact(fresh.included.length && !fresh.excluded.length && !fresh.truncated, 'material_incomplete');
    return fresh;
  }
  return { preview, verify };
}
