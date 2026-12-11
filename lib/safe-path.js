/* 项目内路径校验 —— 安全边界上最关键的一环。
 *
 * 单独成模块（而不是塞进 lib/git.js）的理由：这里的每一条分支都对应一个
 * 真实的越权手法，是 review 和测试时最该一眼看到的东西。它同时被
 * 「打开文件」「查看 diff」「撤销改动」三条链路共用，放一处才不会各写一遍、
 * 各漏一种情况。
 *
 * 被挡住的手法：
 *   1. `../` 相对逃逸              —— 字符串层先挡一次
 *   2. 绝对路径（`C:\Windows\…`）   —— 直接拒，Git 返回的永远是相对路径，没有正当用途
 *   3. 符号链接 / junction 逃逸     —— 必须用 realpath 解析后再比一次
 *   4. Windows 大小写 / 分隔符差异  —— 比较前归一，否则 `C:\Proj` 与 `c:\proj\x` 判不出包含关系
 *   5. 前缀伪装（`/proj-evil`）     —— 比的是「root + 分隔符」而不是裸前缀
 *
 * 注意第 3 条不能省：只做字符串归一的话，项目里一个指向 `C:\` 的 junction
 * 就能让 `link\Windows\win.ini` 通过校验。 */

import fs from 'node:fs';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';
/* Windows 与 macOS 的文件系统默认不区分大小写。比较时统一小写，
 * 否则同一个路径换个大小写就会被判成「在外面」。 */
const CASE_INSENSITIVE = IS_WIN || process.platform === 'darwin';

/** 归一成可比较的形式：统一分隔符、折叠重复斜杠、去尾斜杠、按平台决定是否小写。
 *
 * 只在 Windows 把反斜杠当分隔符。POSIX 上反斜杠是合法文件名字符：
 * 若也折叠成 `/`，与授权目录同级的 `reports\evil` 会被误判成
 * `reports` 的子目录，目录授权就能越界读到同级文件。 */
export function normalizeForCompare(p) {
  let t = String(p ?? '');
  if (IS_WIN) {
    t = t.replace(/\\/g, '/');
    // Windows 的长路径前缀（\\?\C:\…）在归一后是 //?/C:/…，去掉它才好比
    t = t.replace(/^\/\?\/?/, '');
  }
  t = t.replace(/\/{2,}/g, '/');
  if (t.length > 1) t = t.replace(/\/+$/, '');
  return CASE_INSENSITIVE ? t.toLowerCase() : t;
}

/** 取路径的**最终规范形式**：解析符号链接 / junction，并在 Windows 上展开 8.3 短名。
 *
 * 为什么不能直接用 `fs.realpathSync`：Windows 的 `realpathSync` **不展开短名**，
 * 而 git 与系统 API 返回的是长名。于是「临时目录是 `…\RUNNER~1\…`」这类环境里，
 * 同一个目录会得到两个不同字符串，`samePath` / `isInside` 一律判不出包含关系。
 *
 * 这不是理论问题：GitHub Actions 的 Windows 运行器临时目录正是短名形状，
 * tests/worktrees.cjs 因此在那上面必然红，而长名机器上全绿。
 *
 * 允许**尾部不存在**（如 `…/worktrees/unknown`）：这类路径同样要参与「是否落在受控根内」
 * 的判定，不能因为 realpath 抛错就退化成未归一的字符串。做法是归一到最深的已存在前缀，
 * 再把不存在的尾巴原样拼回去。 */
export function canonicalPath(target) {
  const final = p => (IS_WIN && typeof fs.realpathSync.native === 'function') ? fs.realpathSync.native(p) : fs.realpathSync(p);
  let current = path.resolve(target);
  const tail = [];
  for (;;) {
    try { const base = final(current); return tail.length ? path.join(base, ...tail) : base; }
    catch (e) {
      const parent = path.dirname(current);
      if (parent === current) throw e;
      tail.unshift(path.basename(current)); current = parent;
    }
  }
}

/** target 是否位于 root 之内（含 root 本身）。
 *
 * 必须比「root + '/'」而不是裸前缀：否则 `/proj-evil/x` 会被当成在 `/proj` 里面。 */
export function isInside(root, target) {
  const r = normalizeForCompare(root);
  const t = normalizeForCompare(target);
  if (!r || !t) return false;
  if (t === r) return true;
  return t.startsWith(r + '/');
}

/** 解析真实路径。用 native 版本 —— 它会把 junction / 符号链接一路解到底。
 *  路径不存在（例如文件已被删除）时返回 null，由调用方决定怎么办。 */
export function realPathOrNull(p) {
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** 绝对路径判定，含 Windows 盘符与 UNC 形式。 */
export function isAbsoluteAny(p) {
  const s = String(p ?? '');
  return path.isAbsolute(s) || /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('//');
}

/**
 * 把一个「相对项目根的路径」解析成绝对路径，并确认它没有跑出项目。
 *
 * @param {string} projectRoot 项目根目录（绝对路径）
 * @param {string} relativePath 来自客户端的相对路径
 * @returns {{ok:true, abs:string, rel:string, missing:boolean} | {ok:false, code:string, error:string}}
 *
 * code 取值（便于测试与前端区分）：
 *   'no-root'   项目根不可用
 *   'empty'     没给路径
 *   'illegal'   含 NUL 等非法字符
 *   'absolute'  传了绝对路径
 *   'escape'    字符串层就跑到项目外了（`../`）
 *   'symlink'   realpath 之后跑到项目外了（符号链接 / junction）
 */
export function resolveProjectPath(projectRoot, relativePath) {
  const rootReal = realPathOrNull(projectRoot);
  if (!rootReal) return { ok: false, code: 'no-root', error: '项目目录不可用' };

  const raw = String(relativePath ?? '').trim();
  if (!raw) return { ok: false, code: 'empty', error: '缺少文件路径' };
  if (raw.includes('\0')) return { ok: false, code: 'illegal', error: '路径包含非法字符' };

  // Git 返回的路径永远是相对的。收绝对路径没有任何正当场景，一律拒。
  if (isAbsoluteAny(raw)) {
    return { ok: false, code: 'absolute', error: '不接受绝对路径，请使用相对项目根的路径' };
  }

  const joined = path.resolve(rootReal, raw);

  // 第一层：字符串归一后必须仍在项目内。这一步能挡掉绝大多数 `../` 手法，
  // 而且即使后面 realpath 失败（文件不存在）也已经安全了。
  if (!isInside(rootReal, joined)) {
    return { ok: false, code: 'escape', error: '路径越出项目目录' };
  }

  // 第二层：解析真实路径，挡符号链接 / junction 逃逸。
  const realJoined = realPathOrNull(joined);
  if (realJoined) {
    if (!isInside(rootReal, realJoined)) {
      return { ok: false, code: 'symlink', error: '路径经符号链接指向项目之外' };
    }
    return { ok: true, abs: realJoined, rel: path.relative(rootReal, realJoined), missing: false };
  }

  /* 文件不存在（删除后查看、撤销删除等场景会走到这里）。
   * 不存在的路径本身不可能是符号链接，但它的**父目录**可能是，
   * 所以仍然要校验最近的真实祖先。Git restore 会按需重建缺失的父目录链，
   * 因此「中间几层都不存在」不是拒绝理由；但缺失链里如果夹着已经存在的
   * symlink / junction，realpath 必须能解析并留在项目内。存在却无法解析
   * （例如悬空链接、权限或瞬时文件系统错误）一律 fail-closed。 */
  const unavailable = () => ({ ok: false, code: 'no-root', error: '路径不可用（父目录不存在或不可解析）' });
  let current = path.dirname(joined), anchorReal = null;
  for (;;) {
    const real = realPathOrNull(current);
    if (real) { anchorReal = real; break; }
    try {
      /* realpath 失败但 lstat 成功，说明这个组件不是普通的“尚未创建”。
       * 最常见的例子是悬空 symlink：它确实存在，却不能当成可安全重建的
       * 缺失父目录向上跳过。 */
      fs.lstatSync(current);
      return unavailable();
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) return unavailable();
    }
    const parent = path.dirname(current);
    if (parent === current) return unavailable();
    current = parent;
  }
  if (!isInside(rootReal, anchorReal)) {
    return { ok: false, code: 'symlink', error: '路径经符号链接指向项目之外' };
  }
  try {
    if (!fs.statSync(anchorReal).isDirectory()) return unavailable();
  } catch {
    return unavailable();
  }
  return { ok: true, abs: joined, rel: path.relative(rootReal, joined), missing: true };
}
