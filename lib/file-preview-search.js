/* Workspace-only filename/path search. No content reads or external grants.
 * opendir bounds enumeration memory even for a single enormous directory. */
import fs from 'node:fs';
import path from 'node:path';
import { directoryIdentityOf, sameStatIdentity } from './file-identity.js';
import { assertPreviewPath } from './file-preview-reader.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage', 'target', 'vendor', '.cache']);
const fail = (code) => Object.assign(new Error(code), { code });

export async function searchPreviewFiles({ root, query, hidden = false, includeLinks = false, assertAccess, excluded = () => false,
  maxEntries = 4000, maxDepth = 8, maxResults = 100 }) {
  const queue = excluded(root) ? [] : [{ abs: root, rel: '', depth: 0 }];
  const entries = [];
  const wanted = query.toLocaleLowerCase();
  let visited = 0;
  let incomplete = false;
  let moreMatches = false;
  for (let head = 0; head < queue.length; head++) {
    await assertAccess();
    const current = queue[head];
    let dir;
    try {
      assertPreviewPath(root, current.abs);
      const before = directoryIdentityOf(fs.lstatSync(current.abs));
      dir = await fs.promises.opendir(current.abs, { bufferSize: 32 });
      assertPreviewPath(root, current.abs);
      if (!sameStatIdentity(before, fs.lstatSync(current.abs))) throw fail('unsafe_path');
      for (;;) {
        if (visited >= maxEntries) { incomplete = true; break; }
        const entry = await dir.read();
        if (!entry) break;
        visited++;
        // Also check between asynchronous Dir.read calls: a queued directory may
        // have become a junction, including one pointing back inside the root.
        assertPreviewPath(root, current.abs);
        if (!sameStatIdentity(before, fs.lstatSync(current.abs))) throw fail('unsafe_path');
        if (!hidden && entry.name.startsWith('.')) continue;
        const link = entry.isSymbolicLink();
        if (link && !includeLinks) continue;
        const rel = current.rel ? current.rel + '/' + entry.name : entry.name;
        const abs = path.join(current.abs, entry.name);
        if (excluded(abs)) continue;
        let stat;
        try {
          // The parent was checked above. Never resolve a link leaf or
          // enqueue it as a directory, even if its target is a directory.
          if (!link) assertPreviewPath(root, abs);
          stat = fs.lstatSync(abs);
        } catch { continue; }
        if (stat.isSymbolicLink() !== link || (!link && !stat.isDirectory() && !stat.isFile())) continue;
        if (stat.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
        if ((link || stat.isFile()) && rel.toLocaleLowerCase().includes(wanted)) {
          if (link && (entry.name.includes('\\') || /[\u0000-\u001f\u007f]/.test(entry.name))) continue;
          // A full page alone isn't proof that another match exists. Keep
          // looking within the same walk budget, without retaining a 101st.
          if (entries.length >= maxResults) { moreMatches = true; break; }
          entries.push({ name: entry.name, path: rel, type: link ? 'symlink' : 'file', bytes: link ? null : stat.size });
        }
        if (stat.isDirectory()) {
          if (current.depth >= maxDepth) { incomplete = true; continue; }
          queue.push({ abs, rel, depth: current.depth + 1 });
        }
      }
      assertPreviewPath(root, current.abs);
      if (!sameStatIdentity(before, fs.lstatSync(current.abs))) throw fail('unsafe_path');
    } catch (error) {
      if (error?.code === 'unsafe_path') throw error;
      // Unreadable/missing directories give an explicitly incomplete search.
      incomplete = true;
    } finally {
      if (dir) await dir.close().catch(() => {}); // only this traversal's handle
    }
    if (visited >= maxEntries || moreMatches) break;
  }
  await assertAccess();
  entries.sort((a, b) => a.path.localeCompare(b.path, 'zh'));
  return { matches: entries, truncated: incomplete || moreMatches, moreMatches, visited };
}
