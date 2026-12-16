// Closed display metadata shared by the Runtime adapter and the sidebar.
// Rebuild the URL from the allowlisted path; no URL parameters or markup.
const REPOSITORY = '[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}';
const PATH = new RegExp('^(' + REPOSITORY + ')/pull/([1-9][0-9]{0,14})$');

export function githubPullRequest(value) {
  if (typeof value !== 'string' || !value.startsWith('https://github.com/') || value.length > 200) return null;
  const match = PATH.exec(value.slice('https://github.com/'.length));
  if (!match || match[0].length !== value.length - 'https://github.com/'.length) return null;
  const [owner, repo] = match[1].split('/');
  if (repo === '.' || repo === '..') return null;
  const number = Number(match[2]);
  return { url: 'https://github.com/' + owner + '/' + repo + '/pull/' + number, repository: match[1], number };
}

export function githubRepository(value) {
  if (typeof value !== 'string' || value.length > 250) return null;
  const path = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)(.+)$/i.exec(value)?.[1];
  if (!path || /[\r\n\s]/.test(path)) return null;
  const repo = path.replace(/\.git$/i, '');
  return new RegExp('^' + REPOSITORY + '$').test(repo) && !/(?:^|\/)\.{1,2}$/.test(repo) ? repo : null;
}
