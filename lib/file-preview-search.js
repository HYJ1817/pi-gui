/* Workspace-only filename/path search. No content reads or external grants.
 * opendir bounds enumeration memory even for a single enormous directory. */
import fs from 'node:fs';
import path from 'node:path';
import { directoryIdentityOf, sameStatIdentity } from './file-identity.js';
import { assertPreviewPath } from './file-preview-reader.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage', 'target', 'vendor', '.cache']);
const SCOPE_CHECK_DIRS = 32;
const SCOPE_CHECK_ENTRIES = 128;
const fail = (code) => Object.assign(new Error(code), { code });

// Check the whole opened chain after an asynchronous read. A junction can
// lead back to the same child, so the child's identity alone isn't enough.
function assertDirectory(current) {
  if (current.parent) assertDirectory(current.parent);
  const stat = fs.lstatSync(current.abs);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !sameStatIdentity(current.identity, stat)) throw fail('unsafe_path');
}

export async function searchPreviewFiles({ root, query, hidden = false, includeLinks = false, assertAccess, assertStep, excluded = () => false,
  maxEntries = 4000, maxDepth = 8, maxResults = 100 }) {
  const queue = excluded(root) ? [] : [{ abs: root, rel: '', depth: 0 }];
  const candidates = [];
  const wanted = query.toLocaleLowerCase();
  let visited = 0;
  let incomplete = false;
  let moreMatches = false;
  // The caller just authorized this root. Bound the gap between full scope
  // checks for both many empty directories and one very wide directory.
  let checkedHead = 0, checkedVisited = 0, checkingAccess = false;
  const checkAccess = async (head, force = false) => {
    checkingAccess = true;
    assertStep?.();
    if (force || head - checkedHead >= SCOPE_CHECK_DIRS || visited - checkedVisited >= SCOPE_CHECK_ENTRIES) {
      await assertAccess();
      assertStep?.();
      checkedHead = head;
      checkedVisited = visited;
    }
    checkingAccess = false;
  };
  for (let head = 0; head < queue.length; head++) {
    // Callers without a synchronous step guard still authorize each directory.
    await checkAccess(head, !assertStep);
    const current = queue[head];
    let dir;
    try {
      assertPreviewPath(root, current.abs);
      current.identity ??= directoryIdentityOf(fs.lstatSync(current.abs));
      assertDirectory(current);
      dir = await fs.promises.opendir(current.abs, { bufferSize: 32 });
      await checkAccess(head);
      assertPreviewPath(root, current.abs);
      assertDirectory(current);
      for (;;) {
        if (visited >= maxEntries) { incomplete = true; break; }
        const entry = await dir.read();
        if (!entry) break;
        visited++;
        await checkAccess(head);
        assertDirectory(current);
        if (!hidden && entry.name.startsWith('.')) continue;
        const link = entry.isSymbolicLink();
        if (link && !includeLinks) continue;
        const rel = current.rel ? current.rel + '/' + entry.name : entry.name;
        const abs = path.join(current.abs, entry.name);
        if (excluded(abs)) continue;
        let stat;
        try {
          // lstat every visible entry so unreadable paths still mark the scan
          // incomplete. Canonicalize directories at open and files on a hit.
          stat = fs.lstatSync(abs);
          if (!link && stat.isFile() && rel.toLocaleLowerCase().includes(wanted)) assertPreviewPath(root, abs);
        } catch {
          // Even one unreadable directory can hide the only matching file.
          incomplete = true;
          continue;
        }
        if (stat.isSymbolicLink() !== link || (!link && !stat.isDirectory() && !stat.isFile())) continue;
        if (stat.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
        if ((link || stat.isFile()) && rel.toLocaleLowerCase().includes(wanted)) {
          if (link && (entry.name.includes('\\') || /[\u0000-\u001f\u007f]/.test(entry.name))) continue;
          // A full page alone isn't proof that another match exists. Keep
          // looking within the same walk budget, without retaining a 101st.
          if (candidates.length >= maxResults) { moreMatches = true; break; }
          candidates.push({ name: entry.name, path: rel, abs, parent: current, link, identity: directoryIdentityOf(stat) });
        }
        if (stat.isDirectory()) {
          if (current.depth >= maxDepth) { incomplete = true; continue; }
          queue.push({ abs, rel, depth: current.depth + 1, parent: current, identity: directoryIdentityOf(stat) });
        }
      }
      assertDirectory(current);
    } catch (error) {
      // A rejected scope lookup must never turn into a partial success.
      if (checkingAccess || error?.code === 'unsafe_path') throw error;
      // Unreadable/missing directories give an explicitly incomplete search.
      incomplete = true;
    } finally {
      if (dir) await dir.close().catch(() => {}); // only this traversal's handle
    }
    if (visited >= maxEntries || moreMatches) break;
  }
  await checkAccess(queue.length, true);
  // The last authority lookup may itself wait for a lock. Do not publish a
  // removed/replaced file or follow a link that appeared during that wait.
  const entries = [];
  for (const { name, path: rel, abs, parent, link, identity } of candidates) {
    try {
      assertDirectory(parent);
      assertPreviewPath(root, link ? parent.abs : abs);
      const stat = fs.lstatSync(abs);
      if (!sameStatIdentity(identity, stat) || (link ? !stat.isSymbolicLink() : !stat.isFile())) {
        incomplete = true;
        continue;
      }
      entries.push({ name, path: rel, type: link ? 'symlink' : 'file', bytes: link ? null : stat.size });
    } catch {
      incomplete = true;
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path, 'zh'));
  return { matches: entries, truncated: incomplete || moreMatches, moreMatches, visited };
}
