/* CSS typography belongs to the parallel typography owner. This check compares
 * explicit declaration ownership rather than snapshotting any font value. The
 * product-independent source audit itself is optional, not a git-dependent CI
 * test. --check-driver validates only its parser with synthetic CSS. */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const typographyProperty = /^(?:font(?:-[\w-]+)?|line-height|letter-spacing|--(?:font(?:-[\w-]+)?|text-[\w-]+|leading-[\w-]+|tracking-[\w-]+|ui-font-[\w-]+))$/;
function declarations(css) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)(?=;|})/g)]
    .filter(match => typographyProperty.test(match[1])).map(match => [match[1], match[2].trim()]);
}
function checkDriver() {
  const checks = [
    () => assert.deepEqual(declarations('.a{font-size:var(--text-sm);color:red;font-weight:400}'), [['font-size', 'var(--text-sm)'], ['font-weight', '400']]),
    () => assert.deepEqual(declarations(':root{--font-sans:"Fixture", sans-serif;--text-sm:12px;--ds-text-primary:#fff}'), [['--font-sans', '"Fixture", sans-serif'], ['--text-sm', '12px']]),
    () => assert.deepEqual(declarations('/* font: invalid */ .a{font:inherit;line-height:1.4;letter-spacing:0;background:red}'), [['font', 'inherit'], ['line-height', '1.4'], ['letter-spacing', '0']]),
    () => assert.notDeepEqual(declarations('.a{font-weight:400}'), declarations('.a{font-weight:500}')),
    () => assert.deepEqual(declarations('.a{background:var(--ds-material-background);backdrop-filter:none}'), []),
  ];
  checks.forEach(check => check());
  console.log(`Presentation typography audit parser: ${checks.length}/${checks.length}`);
}
function audit(base) {
  if (!/^[a-f\d]{40}$/.test(base || '')) throw new Error('--base requires an exact commit');
  const root = path.resolve(__dirname, '..');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const tracked = git('diff', '--name-only', base, '--', 'public').split(/\r?\n/).filter(file => file.endsWith('.css'));
  const added = git('ls-files', '--others', '--exclude-standard', '--', 'public').split(/\r?\n/).filter(file => file.endsWith('.css'));
  const baseFiles = new Set(git('ls-tree', '-r', '--name-only', base, '--', 'public').split(/\r?\n/));
  const rows = [];
  for (const file of [...new Set([...tracked, ...added])]) {
    // A newly committed file is tracked now but may not exist in the base tree.
    const before = baseFiles.has(file) ? git('show', `${base}:${file}`) : '';
    const after = fs.readFileSync(path.join(root, file), 'utf8');
    assert.deepEqual(declarations(after), declarations(before), `${file}: typography declaration changed`);
    rows.push({ file, typographyDeclarations: declarations(after).length, unchanged: true });
  }
  console.log(JSON.stringify({ base, cssFiles: rows.length, unchangedTypographyDeclarations: rows.reduce((sum, row) => sum + row.typographyDeclarations, 0), rows }, null, 2));
}
if (require.main === module) {
  try {
    if (process.argv.includes('--check-driver')) checkDriver();
    else { const at = process.argv.indexOf('--base'); audit(at >= 0 ? process.argv[at + 1] : null); }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { declarations };
