// Trusted startup composition only. The driver owns catalog and connection
// checks. This module never passes configuration bytes or routes to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MAGPIE_MODELS } from '../../lib/agent-versions.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const digest = value => hash(JSON.stringify(value));
const token = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const fingerprint = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const keys = ['projectId', 'workspaceId', 'workspaceEpoch'];
const discovery = ['launch', 'current', 'handshake', 'account', 'models', 'interactive'];
const disabled = (id, reason = 'qualification_required') => ({ id, name: id === 'pi' ? 'Pi' : 'Codex',
  available: false, models: [], reason });
function closed(reason) {
  return Object.freeze({ enabled: () => false, chat: () => null, delegation: () => false, review: () => null,
    chatProfile: () => disabled('codex', reason), profiles: () => [disabled('pi'), disabled('codex', reason)] });
}
function check(ok) { if (!ok) throw Error('invalid_configuration'); }
function exact(input, names) {
  check(Object.getPrototypeOf(input) === Object.prototype && Reflect.ownKeys(input).every(key => {
    const field = Object.getOwnPropertyDescriptor(input, key);
    return names.includes(key) && field.enumerable && Object.hasOwn(field, 'value');
  }));
}

// A bounded TOML subset. Track strings, comments and nested values so a
// provider-looking line inside another value cannot grant access. Reject
// ambiguous dotted/inline definitions instead of merging tables or overrides.
function validateConfig(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replaceAll('\r\n', '\n');
  check(!/[\x00-\x08\x0b-\x1f\x7f]/.test(text));
  let pos = 0, table = [], found = false;
  const required = new Map([['base_url', 'http://127.0.0.1:3425/v1'], ['wire_api', 'responses']]);
  const space = () => { while (text[pos] === ' ' || text[pos] === '\t') pos++; };
  const comment = () => { while (pos < text.length && text[pos] !== '\n') pos++; };
  function string(key) {
    const start = pos, q = text[pos++];
    const multi = !key && text.startsWith(q + q, pos);
    if (multi) pos += 2;
    while (pos < text.length) {
      const c = text[pos++];
      if (c === q) {
        if (multi) {
          if (!text.startsWith(q + q, pos)) continue;
          pos += 2;
          for (let i = 0; i < 2 && text[pos] === q; i++) pos++;
        }
        if (!key) return;
        const raw = text.slice(start, pos);
        return q === '"' ? JSON.parse(raw) : raw.slice(1, -1);
      }
      if (c === '\\' && q === '"') {
        check(multi || text[pos] !== '\n');
        pos++;
      } else check(multi || c !== '\n');
    }
    check(false);
  }
  function keyPath() {
    const parts = [];
    do {
      space();
      if (text[pos] === '"' || text[pos] === "'") parts.push(string(true));
      else {
        const start = pos;
        while (pos < text.length && /[\w-]/.test(text[pos])) pos++;
        check(pos > start);
        parts.push(text.slice(start, pos));
      }
      space();
      if (text[pos] !== '.') return parts;
      pos++;
    } while (parts.length < 64);
    check(false);
  }
  function value() {
    const stack = [], start = pos;
    while (pos < text.length) {
      const c = text[pos];
      if (!stack.length && (c === '\n' || c === '#')) break;
      if (c === '"' || c === "'") { string(false); continue; }
      if (c === '#') { comment(); continue; }
      if (c === '[' || c === '{') stack.push(c === '[' ? ']' : '}');
      if (c === ']' || c === '}') check(stack.pop() === c);
      check(stack.length < 64);
      pos++;
    }
    check(!stack.length && pos > start);
  }
  while (pos < text.length) {
    space();
    if (text[pos] === '[') {
      pos++;
      const array = text[pos] === '[';
      if (array) pos++;
      table = keyPath();
      check(text[pos++] === ']' && (!array || text[pos++] === ']'));
      if (table[0] === 'model_providers') {
        check(!array || table.length > 1 && table[1] !== 'magpie');
        if (table[1] === 'magpie' && table.length === 2) {
          check(!found);
          found = true;
        }
        if (table[1] === 'magpie' && table.length > 2) check(!['base_url', 'wire_api'].includes(table[2]));
      }
    } else if (pos < text.length && text[pos] !== '#' && text[pos] !== '\n') {
      const parts = keyPath();
      check(text[pos++] === '=');
      space();
      const start = pos;
      value();
      const [section, provider, field] = [...table, ...parts];
      if (section === 'model_providers') {
        check(provider !== undefined);
        if (provider === 'magpie') {
          check(table.length >= 2);
          if (field === 'base_url' || field === 'wire_api') {
            check(table.length === 2 && parts.length === 1 && required.has(field));
            const expected = required.get(field), raw = text.slice(start, pos).trimEnd();
            check(raw === '"' + expected + '"' || raw === "'" + expected + "'");
            required.delete(field);
          }
        }
      }
    }
    space();
    if (text[pos] === '#') comment();
    if (pos < text.length) check(text[pos++] === '\n');
  }
  check(found && required.size === 0);
}

const stat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const id = s => [s.dev, s.ino, s.birthtimeNs].join(':');
function local(file) {
  check(typeof file === 'string' && path.isAbsolute(file) && path.resolve(file) === file &&
    !file.startsWith('\\\\') && file !== path.parse(file).root);
  return file;
}
function witness(file, directory = true) {
  const s = stat(local(file));
  check(s && s.ino !== 0n && (directory ? s.isDirectory() : s.isFile() && s.nlink === 1n)
    && fs.realpathSync.native(file) === file);
  return id(s);
}
function readPinned(file, limit, expected) {
  const before = witness(file, false);
  const fd = fs.openSync(file, 'r');
  try {
    const marker = s => {
      check(id(s) === before && s.isFile() && s.nlink === 1n && s.size > 0 && s.size <= limit);
      return [before, s.size, s.mtimeNs, s.ctimeNs].join(':');
    };
    const initial = fs.fstatSync(fd, { bigint: true });
    const stamp = marker(initial);
    if (expected) check(stamp === expected.stamp);
    const bytes = Buffer.alloc(Number(initial.size));
    for (let size = 0; size < bytes.length;) {
      const count = fs.readSync(fd, bytes, size, bytes.length - size);
      check(count > 0);
      size += count;
    }
    check(marker(fs.fstatSync(fd, { bigint: true })) === stamp && witness(file, false) === before);
    const checksum = hash(bytes);
    if (expected) check(expected.checksum === checksum);
    return { bytes, pin: { stamp, checksum } };
  } finally { fs.closeSync(fd); }
}
function pinConfig(file) {
  check(path.basename(local(file)) === 'config.toml');
  const { bytes, pin } = readPinned(file, 1024 * 1024);
  validateConfig(bytes);
  return pin;
}

function inside(a, b) {
  const rel = path.relative(a, b);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
const overlap = (a, b) => inside(a, b) || inside(b, a);
function physical(file) {
  if (stat(file)) return fs.realpathSync.native(file);
  const parent = path.dirname(file);
  check(parent !== file);
  return path.join(physical(parent), path.basename(file));
}

// Keep the ownership record outside the driver's two-child namespace. An
// interrupted first creation or an unowned directory never enters repair mode.
function storage({ dataDir, protectedRoots, projectDirectory, codexConfig, createStorePermissions,
  createCodexProfile }, project) {
  const dataId = witness(dataDir), projectId = witness(project.cwd);
  const root = path.join(dataDir, 'agent-magpie-' + hash(project.projectId));
  const record = root + '.owner', home = path.join(root, 'home'), cwd = path.join(root, 'empty');
  const profile = { root, home, cwd, magpie: true, accountId: 'magpie-local' };
  const directories = [root, home, cwd], pinned = new Map(), permissions = new Map();
  let identity, ownerPin;

  function boundary() {
    check(witness(dataDir) === dataId && witness(project.cwd) === projectId);
    const current = projectDirectory(project.cwd);
    check(current.cwd === project.cwd && keys.every(key => current[key] === project[key]));
    const projects = protectedRoots();
    check(Array.isArray(projects) && projects.length);
    for (const dir of new Set([...projects, project.cwd])) {
      const resolved = physical(local(dir));
      check(!overlap(dataDir, dir) && !overlap(dataDir, resolved) && !inside(resolved, codexConfig));
    }
    for (const dir of [os.homedir(), process.env.HOME, process.env.USERPROFILE]) {
      if (!dir) continue;
      check(!inside(dataDir, path.resolve(dir)));
      for (const name of ['.codex', '.pi']) check(!overlap(dataDir, physical(path.resolve(dir, name))));
    }
    for (const dir of [process.env.CODEX_HOME, process.env.PI_CODING_AGENT_DIR]) {
      if (dir) check(!overlap(dataDir, physical(path.resolve(dir))));
    }
    check(!inside(dataDir, os.tmpdir()) && !overlap(root, process.cwd()) && !inside(dataDir, codexConfig));
    for (const [dir, original] of pinned) check(witness(dir, dir !== record) === original);
  }
  function privacy(file, initialize = false, fresh = false) {
    // Each native verifier caches one directory identity. Always renew the
    // ACL proof before launch, without changing an existing directory's ACL.
    const acl = (!fresh && permissions.get(file)) || createStorePermissions();
    const result = acl.check(file, file !== record, initialize);
    check(result === undefined || result === true);
    permissions.set(file, acl);
  }
  function owner() {
    return digest(['magpie-v1', dataId, projectId, ...keys.map(key => project[key]), ...pinned.values()]);
  }
  function validate(action) {
    boundary();
    for (const file of pinned.keys()) privacy(file, false, action === 'launch');
    boundary();
    readPinned(codexConfig, 1024 * 1024, config);
    readPinned(record, 256, ownerPin);
    check(!fs.readdirSync(cwd).length && !fs.readdirSync(home).some(name => /^auth\.json$/i.test(name)));
    if (action === 'profile' || action === 'enabled' || action === 'delegation') {
      check(createCodexProfile({ ...profile, identity, authorize: () => false }).identity === identity);
    }
  }

  local(codexConfig);
  boundary();
  let config;
  try { config = pinConfig(codexConfig); }
  catch { return null; }
  const existing = !!stat(record);
  check(existing === !!stat(root));
  for (const dir of directories) {
    boundary();
    if (!existing) fs.mkdirSync(dir, { mode: 0o700 });
    pinned.set(dir, witness(dir));
    privacy(dir, !existing);
    boundary();
  }
  if (existing) {
    pinned.set(record, witness(record, false));
    privacy(record);
    const saved = readPinned(record, 256);
    const parts = saved.bytes.toString('utf8').split('\n');
    check(parts.length === 2 && parts[0] === owner() && fingerprint(parts[1]));
    identity = parts[1];
    ownerPin = saved.pin;
  } else {
    check([home, cwd].every(dir => !fs.readdirSync(dir).length));
    identity = createCodexProfile({ ...profile, authorize: () => false }).identity;
    check(fingerprint(identity));
    boundary();
    const fd = fs.openSync(record, 'wx', 0o600);
    try {
      pinned.set(record, id(fs.fstatSync(fd, { bigint: true })));
      boundary();
      privacy(record, true);
      boundary();
      fs.writeFileSync(fd, owner() + '\n' + identity);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    ownerPin = readPinned(record, 256).pin;
  }
  validate('profile');
  return { profile, identity, validate };
}

function matches(scope, project) {
  return scope?.cwd === project.cwd && keys.every(key => scope[key] === project[key]);
}
function parent(scope, project) {
  return token(scope?.conversationId) && scope.owner?.conversationId === scope.conversationId &&
    token(scope.owner.sessionId) && keys.every(key => scope.owner[key] === project[key]);
}
function decision(fn, proof) {
  const result = fn(Object.freeze(proof));
  if (result?.then) Promise.resolve(result).catch(() => {});
  return result === true;
}

export function createMagpieHost(options = {}) {
  let failure = 'invalid_configuration';
  try {
    exact(options, ['dataDir', 'protectedRoots', 'projectDirectory', 'reviewProject', 'codexConfig',
      'createStorePermissions', 'createCodexProfile']);
    const { reviewProject, codexConfig, projectDirectory, createCodexProfile } = options;
    if (!reviewProject || !codexConfig) return null;
    check([projectDirectory, createCodexProfile, options.createStorePermissions, options.protectedRoots]
      .every(fn => typeof fn === 'function'));
    failure = 'stale_workspace';
    const project = { ...projectDirectory(local(reviewProject)) };
    check(project.cwd === reviewProject && keys.every(key => token(project[key])) &&
      project.workspaceId === 'project-' + project.projectId);
    const probeId = 'probe-' + digest(keys.map(key => project[key]));
    failure = 'storage_unverified';
    const namespace = storage(options, project);
    if (!namespace) return closed('invalid_configuration');
    const { profile, identity, validate } = namespace;

    function refusal(scope, action, review = false) {
      try {
        if (!matches(scope, project)) return 'stale_workspace';
        if (review && !parent(scope, project)) return 'stale_parent';
        validate(action);
        return '';
      } catch { return 'profile_changed'; }
    }
    function describe(reason) {
      return reason ? disabled('codex', reason) : { ...disabled('codex', ''), available: true,
        models: MAGPIE_MODELS.map(id => ({ id, name: id })) };
    }
    function issue(scope, kind, threadId, details) {
      const review = kind === 'review';
      const conversation = scope.conversationId, session = scope.owner?.sessionId;
      const permitted = action => !refusal(scope, action, review) && (!review ||
        scope.conversationId === conversation && scope.owner.sessionId === session);
      if (!permitted('profile')) return null;
      let claimed = false;
      function claim(input) {
        try {
          exact(input, ['authorize', 'resumeThreadId']);
          check(!claimed);
          const { authorize, resumeThreadId } = input;
          check(typeof authorize === 'function' && resumeThreadId === threadId && permitted('claim'));
          claimed = true;
          const capability = createCodexProfile({ ...profile, identity, resumeThreadId, authorize(request) {
            try {
              const { action, instanceId } = request;
              if (request.scope !== 'dedicated' || request.identity !== identity || request.cwd !== profile.cwd ||
                request.resumeThreadId !== threadId || !token(instanceId)) return false;
              if (!discovery.includes(action) && !(kind !== 'probe' &&
                ['history', threadId ? 'resume' : 'start', 'turn'].includes(action))) return false;
              return decision(authorize, request) && permitted(action);
            } catch { return false; }
          } });
          check(capability.identity === identity);
          return capability;
        } catch { throw Object.assign(Error('qualification_required'), { code: 'qualification_required' }); }
      }
      return Object.freeze({ cwd: profile.cwd, identity, claim, ...details });
    }
    function chat(scope, row) {
      try {
        const { id, model, threadId } = row;
        if (id === probeId && model === undefined && threadId === undefined && row.identity === undefined)
          return issue(scope, 'probe');
        check(token(id) && MAGPIE_MODELS.includes(model));
        check(threadId === undefined ? row.revision === 0 && row.identity === undefined :
          token(threadId) && row.identity === identity && row.driverScope === 'dedicated');
        return issue(scope, 'chat', threadId);
      } catch { return null; }
    }
    function review(scope, target, task) {
      try {
        const { model, prompt, material, history } = task;
        const threadId = task.threadId ?? undefined;
        check(target === 'codex' && task.target === target && MAGPIE_MODELS.includes(model) &&
          token(task.id) && token(task.commandId));
        // Only the backend's parent-scoped ledger supplies history. Dispatch
        // independently reconciles the complete native transcript before turn.
        if (threadId !== undefined) {
          check(token(threadId) && Array.isArray(history) && history.length > 0);
          for (const turn of history) check(turn.profileIdentity === identity && token(turn.turnId) &&
            fingerprint(turn.inputDigest) && fingerprint(turn.resultDigest));
        } else check(history === undefined);
        check(fingerprint(material.digest) && material.truncated === false && Array.isArray(material.excluded)
          && !material.excluded.length && Array.isArray(material.included) && material.included.length &&
          typeof material.text === 'string' && material.text.length);
        check(typeof prompt === 'string' && prompt.trim() && !/^\s*[/!@]/.test(prompt) &&
          Buffer.byteLength(prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + material.text) <= 64000);
        return issue(scope, 'review', threadId, { model, threadId, materialDigest: material.digest });
      } catch { return null; }
    }
    return Object.freeze({ chat, review,
      enabled: (scope, target) => target === 'codex' && !refusal(scope, 'enabled'),
      chatProfile: scope => describe(refusal(scope, 'enabled')),
      delegation: scope => !refusal(scope, 'delegation', true),
      profiles: scope => [disabled('pi'), describe(refusal(scope, 'delegation', true))],
    });
  } catch { return closed(failure); }
}
