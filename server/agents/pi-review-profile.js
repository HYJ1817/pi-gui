import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInside } from '../../lib/safe-path.js';
import { check, fault, hash, stamp } from './pi-interactive-scope.js';

const provider = 'magpie';
export const reviewModels = Object.freeze(['workbuddy/deepseek-v4.1-flash', 'grok/grok-4.7']
  .map(modelId => Object.freeze({ provider, modelId, model: provider + '/' + modelId })));
export const [reviewModel] = reviewModels;
const baseUrl = 'http://127.0.0.1:3425/v1', api = 'openai-completions';
const claims = new WeakMap();

function valid(ok) { check(ok, 'invalid_profile'); }
function local(file) {
  return typeof file === 'string' && path.isAbsolute(file) && path.resolve(file) === file &&
    !file.startsWith('\\\\') && file !== path.parse(file).root;
}

// Only this fixed local deployment is qualified. Never copy provider objects,
// routing overrides, commands, arbitrary headers or inherited environment names.
function validateSource(file, witness, modelId) {
  valid(stamp(file, false) === witness && fs.statSync(file).size <= 4 * 1024 * 1024);
  const bytes = fs.readFileSync(file);
  valid(stamp(file, false) === witness);
  const source = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).providers?.magpie;
  valid(source?.baseUrl === baseUrl && source.api === api && source.headers === undefined &&
    source.modelOverrides === undefined && Array.isArray(source.models));
  const matches = source.models.filter(m => m?.id === modelId);
  const m = matches[0];
  valid(matches.length === 1 && m.headers === undefined && m.apiKey === undefined &&
    (m.api === undefined || m.api === api || modelId === 'grok/grok-4.7' && m.api === 'openai-responses') &&
    (m.baseUrl === undefined || m.baseUrl === baseUrl));
  const key = source.apiKey;
  valid(typeof key === 'string' && /^[\x21-\x7e]{1,4096}$/.test(key) && !key.startsWith('!') && !key.includes('$'));
  return { fingerprint: hash(bytes), wire: m.api ?? api };
}

// The output is constant for the approved model. Pi 1.12 interpolates $NAME
// from its own environment. No original configuration bytes go to the fixture.
const configFor = (modelId, wire) => JSON.stringify({ providers: { magpie: { api: wire, baseUrl, apiKey: '$PI_REVIEW_MAGPIE_API_KEY',
  models: [{ id: modelId, input: ['text'], reasoning: true }] } } });

// Pin the configured provider file at host startup. Editing it invalidates the
// grant, even if the selected model keeps its display name.
export function pinReviewSource(file, modelId = reviewModel.modelId) {
  valid(reviewModels.some(entry => entry.modelId === modelId));
  valid(local(file) && path.basename(file) === 'models.json');
  const witness = stamp(file, false);
  const { fingerprint } = validateSource(file, witness, modelId);
  return () => {
    try { return stamp(file, false) === witness && validateSource(file, witness, modelId).fingerprint === fingerprint; }
    catch { return false; }
  };
}

export function createPiReviewProfile(options = {}) {
  try {
    const { root, modelsFile, materialDigest, qualify, modelId } = options;
    const route = reviewModels.find(entry => entry.modelId === modelId);
    valid(options.provider === provider && route && typeof qualify === 'function' &&
      typeof materialDigest === 'string' && /^[a-f0-9]{64}$/.test(materialDigest));
    valid(local(root) && local(modelsFile) && path.basename(modelsFile) === 'models.json' &&
      isInside(os.tmpdir(), root) && !isInside(root, os.tmpdir()) &&
      !isInside(process.cwd(), root) && !isInside(root, process.cwd()) &&
      !isInside(root, os.homedir()) && !isInside(root, modelsFile));
    const rootId = stamp(root);
    valid(!fs.readdirSync(root).length);
    if (process.platform !== 'win32') valid((fs.statSync(root).mode & 0o077) === 0);
    const sourceId = stamp(modelsFile, false);
    const { fingerprint: sourceDigest, wire } = validateSource(modelsFile, sourceId, modelId);
    const config = configFor(modelId, wire), model = route.model;

    // The backend owns root's ACL and validates the project boundary on each
    // authorization. Pin all three directories before handing cwd to Registry.
    const cwd = path.join(root, 'empty'), home = path.join(root, 'home');
    const file = path.join(home, 'models.json');
    let cwdId, homeId, fileId, capability, busy = false, revoked = false, removal;
    let removedCwdId;
    function dispose() {
      if (removal) return removal;
      check(!busy, 'profile_busy');
      revoked = true;
      claims.delete(capability);
      try {
        check(stamp(root) === rootId && (!cwdId || stamp(cwd) === cwdId) &&
          (!homeId || stamp(home) === homeId), 'scope_changed');
        check(fs.readdirSync(root).length === Number(!!cwdId) + Number(!!homeId), 'scope_changed');
        // Preserve the pinned witness only after our own successful rmdir.
        // A later home/root failure can then resume without trusting ENOENT.
        if (cwdId) { fs.rmdirSync(cwd); removedCwdId = cwdId; cwdId = undefined; }
        if (homeId) { fs.rmSync(home, { recursive: true, maxRetries: 3 }); homeId = undefined; }
        fs.rmdirSync(root);
        removal = Object.freeze({ temporaryRemoved: true, cwdIdentity: removedCwdId });
        return removal;
      } catch { throw fault('cleanup_unconfirmed'); }
    }
    try {
      fs.mkdirSync(cwd, { mode: 0o700 });
      cwdId = stamp(cwd);
      fs.mkdirSync(home, { mode: 0o700 });
      homeId = stamp(home);
      fs.writeFileSync(file, config, { flag: 'wx', mode: 0o600 });
      fileId = stamp(file, false);
    } catch {
      dispose();
      throw fault('invalid_profile');
    }
    const identity = hash(JSON.stringify([root, rootId, cwdId, homeId, fileId, sourceId, model, materialDigest]));
    function verify(action) {
      try {
        check(!revoked && stamp(root) === rootId && stamp(cwd) === cwdId && stamp(home) === homeId &&
          fs.readdirSync(root).length === 2 && !fs.readdirSync(cwd).length && stamp(file, false) === fileId &&
          fs.readFileSync(file, 'utf8') === config && stamp(modelsFile, false) === sourceId, 'scope_changed');
        if (action === 'launch') check(fs.readdirSync(home).length === 1, 'scope_changed');
      } catch { throw fault('scope_changed'); }
    }
    const review = {
      model, verify,
      acquire() { verify('launch'); busy = true; },
      release() { busy = false; revoked = true; },
      modelsFile,
      confirm(bytes) {
        check(busy && hash(bytes) === sourceDigest, 'scope_changed');
        verify('launch');
      },
    };
    function claim({ authorize, resumeThreadId } = {}) {
      valid(!capability && !revoked && typeof authorize === 'function' && resumeThreadId === undefined);
      verify('launch');
      capability = Object.freeze({ identity });
      claims.set(capability, { identity, root, cwd, home, provider, materialDigest, authorize, qualify, review });
      return capability;
    }
    return Object.freeze({ cwd, identity, materialDigest, model, claim, dispose });
  } catch { throw fault('invalid_profile'); }
}

export function consumeReviewProfile(capability, cwd) {
  const profile = claims.get(capability);
  if (!profile || profile.cwd !== cwd) return;
  claims.delete(capability);
  return profile;
}
