const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Both suites repeat the same clean main checkout. Keep its seed private to
// this process and copy the entire repository before any task can mutate it.
// No shared worktree metadata, hard links, or Git object alternates.
function createRepositoryFixture(git, { includeSource = false } = {}) {
  const seed = fs.mkdtempSync(path.join(os.tmpdir(), 'native-subagent-seed-'));
  process.once('exit', () => fs.rmSync(seed, { recursive: true, force: true }));
  git(seed, 'init', '-b', 'main');
  git(seed, 'config', 'core.autocrlf', 'false');
  git(seed, 'config', 'user.name', 'Fixture');
  git(seed, 'config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(seed, 'file.txt'), 'base\n');
  fs.writeFileSync(path.join(seed, '.gitignore'), '*.local\n');
  if (includeSource) {
    fs.mkdirSync(path.join(seed, 'src'));
    fs.writeFileSync(path.join(seed, 'src/keep.txt'), 'source\n');
  }
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'base');
  const base = git(seed, 'rev-parse', 'HEAD');
  return function copyRepository(repo) {
    fs.cpSync(seed, repo, { recursive: true, force: false, errorOnExist: true });
    // A copied index carries the seed's stat cache. Refresh it now so a later
    // status read cannot change the index bytes during a preservation check.
    git(repo, 'update-index', '--refresh');
    return base;
  };
}

module.exports = { createRepositoryFixture };
