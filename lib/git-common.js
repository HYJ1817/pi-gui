/* 同步的 Git 公共目录探测 —— **只用于协调键**，不是 Git 真相。
 *
 * 为什么存在：执行闸门（Planner ↔ 运行时会话的互斥）是同步的，而
 * `repository()` / `resolveToolCommonDir()` 需要异步 spawn git。
 * 协调键不需要精确复刻 git 的解析，只需要**两侧一致** —— 同一份算法用在
 * 运行时启动捕获与闸门检查上，同一仓库的所有工作树必然得到同一个键，
 * 不同仓库必然不同。写路径一律 realpath；结果只做相等比较，不做路径推导。
 *
 * 返回值：
 *   null   —— 已证明不是 Git 仓库（祖先链上没有任何 .git / bare 元数据）
 *   字符串 —— 规范化后的比较键；'error' 前缀表示读取失败/形状未知
 *             （调用方必须按「保守阻塞」处理，绝不当作非 Git 放行）
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeForCompare } from './safe-path.js';

function markerText(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw Error('invalid_git_marker');
  const text = fs.readFileSync(file, 'utf8').trimEnd();
  if (!text || /[\r\n\0]/.test(text)) throw Error('invalid_git_marker');
  return text;
}

function readGitdirFile(file) {
  // `.git` 文件形：linked worktree / submodule。格式 `gitdir: <path>`，
  // 相对路径相对于 `.git` 文件所在目录。gitdir 指向 per-worktree 私有目录，
  // 其内的 `commondir` 文件给出共享对象库；没有 commondir 时 gitdir 本身就是键。
  const match = /^gitdir: (.+)$/.exec(markerText(file));
  if (!match) return { error: true };
  const gitdir = path.resolve(path.dirname(file), match[1]);
  return { gitdir };
}

function commonOfGitdir(gitdir) {
  // per-worktree gitdir 里 commondir 文件一行指向共享目录（通常相对）。
  const commonFile = path.join(gitdir, 'commondir');
  if (fs.lstatSync(commonFile, { throwIfNoEntry: false })) {
    return { gitdir, common: path.resolve(gitdir, markerText(commonFile)) };
  }
  return { gitdir, common: gitdir };
}

function probeDir(dir) {
  const dotgit = path.join(dir, '.git');
  const stat = fs.lstatSync(dotgit, { throwIfNoEntry: false });
  if (stat?.isFile()) {
    const read = readGitdirFile(dotgit);
    if (read.error) return { error: true };
    return commonOfGitdir(read.gitdir);
  }
  if (stat?.isDirectory() || stat?.isSymbolicLink()) {
    const real = fs.realpathSync(dotgit);
    if (!fs.statSync(real).isDirectory()) return { error: true };
    return commonOfGitdir(real);
  }
  if (stat) return { error: true };
  // bare 仓库：目录自身就是对象库（HEAD + objects + refs 并存）。
  if (['HEAD', 'objects', 'refs'].every(name => fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false }))) {
    return { gitdir: dir, common: dir };
  }
  return null;
}

// A linked checkout may be redirected to another private Git directory
// without changing the common key. Preserve both for lifecycle witnesses.
export function syncGitCoordination(root) {
  try {
    const real = fs.realpathSync.native(root);
    for (let dir = real;; dir = path.dirname(dir)) {
      const found = probeDir(dir);
      if (found?.error) break;
      if (found) {
        const gitdir = fs.realpathSync.native(found.gitdir);
        const common = fs.realpathSync.native(found.common);
        if (!fs.statSync(gitdir).isDirectory() || !fs.statSync(common).isDirectory()) break;
        return { key: normalizeForCompare(common), gitdir, common };
      }
      if (path.dirname(dir) === dir) return { key: null };
    }
  } catch { /* Invalid or unreadable metadata is not a non-Git root. */ }
  return { key: 'error:' + normalizeForCompare(String(root)) };
}

export const syncGitCommonKey = root => syncGitCoordination(root).key;
export const gitCoordinationUnknown = key => typeof key === 'string' && key.startsWith('error:');
