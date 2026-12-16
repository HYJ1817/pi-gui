import { runGit } from '../lib/git.js';
import { githubPullRequest, githubRepository } from '../public/session-pull-request.js';

const ARGS = new Set(['--base', '-B', '--head', '-H', '--title', '-t', '--body', '-b', '--body-file', '-F',
  '--assignee', '-a', '--label', '-l', '--reviewer', '-r', '--milestone', '-m', '--project', '-p', '--repo', '-R']);
const FLAGS = new Set(['--fill', '--fill-first', '--fill-verbose', '--draft', '-d', '--no-maintainer-edit']);
const MAX = 16384;

// This is a recognizer, never shell evaluation. Deliberately don't guess the
// meaning of wrappers, pipelines, expansions, other commands or aliases.
function creation(command) {
  if (typeof command !== 'string' || command.length > MAX || !/^gh[ \t]+pr[ \t]+create(?:[ \t]|$)/.test(command)
    || /[\x00-\x08\x0b-\x1f\x7f\x60$\\]/.test(command)) return null;
  const words = [];
  let word = '', quoted = '', present = false;
  for (const c of command) {
    if (quoted) {
      if (c === quoted) quoted = '';
      else word += c;
    } else if (c === '"' || c === "'") { quoted = c; present = true; }
    else if (c === ' ' || c === '\t') {
      if (present) words.push(word);
      word = ''; present = false;
    } else if (/^[\w./:@=,+-]$/.test(c)) { word += c; present = true; }
    else return null;
  }
  if (quoted) return null;
  if (present) words.push(word);
  let repository = null;
  for (let i = 3; i < words.length; i++) {
    const token = words[i], split = token.indexOf('=');
    if (FLAGS.has(token)) continue;
    const key = split === -1 ? token : token.slice(0, split);
    if (!ARGS.has(key)) return null;
    const value = split === -1 ? words[++i] : token.slice(split + 1);
    if (value === undefined || value.startsWith('-')) return null;
    if (key === '--repo' || key === '-R') {
      if (repository !== null) return null;
      repository = githubRepository('https://github.com/' + value);
      if (!repository) return null;
    }
  }
  return { repository };
}

export function createPullRequestObserver() {
  const pending = new Map();
  return function observe(event, owner) {
    if (!owner || event?.type === 'bridge_status' || event?.type === 'agent_settled' || event?.type === 'stop_state') {
      pending.clear();
      return null;
    }
    if (!Number.isSafeInteger(event?.bridgeRun) || event.toolName !== 'bash'
      || event.parentToolCallId != null || typeof event.toolCallId !== 'string'
      || !/^[\w.:/#-]{1,160}$/.test(event.toolCallId)) return null;
    if (event.type === 'tool_execution_start') {
      const command = creation(event.args?.command);
      if (pending.has(event.toolCallId)) pending.set(event.toolCallId, null);
      else if (command && pending.size < 16) pending.set(event.toolCallId, { ...command, owner: { ...owner }, bridgeRun: event.bridgeRun });
      return null;
    }
    if (event.type !== 'tool_execution_end') return null;
    const call = pending.get(event.toolCallId);
    pending.delete(event.toolCallId);
    if (!call || call.bridgeRun !== event.bridgeRun || Object.keys(call.owner).some(key => owner[key] !== call.owner[key])
      || event.isError !== false || event.result?.isError === true || event.result?.details?.truncation
      || [event.result?.exitCode, event.result?.details?.exitCode].some(code => code != null && code !== 0)) return null;
    const content = event.result?.content;
    if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text'
      || typeof content[0].text !== 'string' || content[0].text.length > MAX) return null;
    const pr = githubPullRequest(content[0].text.trim());
    return pr && (!call.repository || call.repository.toLowerCase() === pr.repository.toLowerCase()) ? pr : null;
  };
}

export async function localPullRequestRepository(cwd, repository) {
  // Read only the workspace's local remote settings. Escape include files,
  // inherited Git overrides, additional commands and any network access.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' });
  const result = await runGit(cwd, ['config', '--local', '--no-includes', '--null', '--get-regexp', '^remote\\.[a-zA-Z0-9_.-]+\\.url$'],
    { env, timeout: 2000, maxBytes: 32768 });
  if (!result.ok || !result.stdout.endsWith('\0')) return false;
  return result.stdout.split('\0').some(row => {
    const match = /^remote\.[a-zA-Z0-9_.-]+\.(?:url)\n([^\r\n]+)$/.exec(row);
    return match && githubRepository(match[1])?.toLowerCase() === repository.toLowerCase();
  });
}
