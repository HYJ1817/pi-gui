import path from 'node:path';
import { isInside, normalizeForCompare, realPathOrNull } from '../lib/safe-path.js';
import { MUTATING_TOOLS } from '../lib/execution-tool-contract.js';

/* Only the live Runtime owns this bounded, in-memory tool ledger. It is not
 * capture/revert evidence. Keep arguments and paths off the event stream; Git
 * alone supplies the authorized rows, including collapsed untracked folders. */
export function createRuntimeGitEdits({ cwd, workspace }) {
  const base = realPathOrNull(cwd);
  const root = workspace?.root ? realPathOrNull(workspace.root) : base;
  const touched = new Set();
  return {
    clear: () => touched.clear(),
    candidate(event) {
      if (!base || !root || !MUTATING_TOOLS.has(event.toolName) || event.parentToolCallId != null || event.recovered) return;
      const { path: file, file_path: alternate } = event.args || {};
      if (file != null && alternate != null && file !== alternate) return;
      const value = file ?? alternate;
      if (typeof value !== 'string' || !value || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)
        || /^(?:~(?:[\\/]|$)|@|[A-Za-z]:[^\\/])/.test(value)) return;
      const target = path.resolve(base, value);
      // The launch cwd may be an alias (notably a Windows short path).
      if (isInside(root, target) || isInside(cwd, target)) return target;
    },
    complete(target, event) {
      const details = event.result?.details;
      if (!target || event.parentToolCallId != null || event.isError !== false || event.result?.isError
        || event.aborted || event.blocked || event.recovered || event.success === false
        || details?.changed === false || details?.diff === '') return;
      const real = realPathOrNull(target);
      if (!real || !isInside(root, real)) return;
      const relative = normalizeForCompare(path.relative(root, real));
      if (!relative || relative.split('/').some(part => part === '..' || part === '.git')) return;
      touched.delete(relative);
      if (touched.size >= 4096) touched.delete(touched.keys().next().value);
      touched.add(relative);
    },
    markStatus(status, protectedRoots = []) {
      if (!root || normalizeForCompare(root) !== normalizeForCompare(status.projectRoot)) return;
      const rows = new Map(status.files.map(row => [normalizeForCompare(row.path), row]));
      status.sessionEditCount = 0;
      for (const relative of touched) {
        if (protectedRoots.some(excluded => isInside(excluded, path.resolve(root, relative)))) continue;
        status.sessionEditCount++;
        const file = rows.get(relative);
        if (file) { file.sessionEdited = true; continue; }
        for (let i = relative.indexOf('/'); i !== -1; i = relative.indexOf('/', i + 1)) {
          const folder = rows.get(relative.slice(0, i));
          if (folder?.isDir && folder.untracked) { folder.sessionEdited = true; break; }
        }
      }
    },
  };
}
