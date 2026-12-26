import { createHash, randomUUID } from 'node:crypto';
import { htmlReferencesInPath } from './html-artifact-projection.js';
import { htmlArtifactToolDetails, isHtmlArtifactId, normalizeHtmlArtifactHeight, HTML_ARTIFACT_MAX_BYTES } from '../public/html-artifact-model.js';

const fail = code => { throw Object.assign(Error(code), { code }); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const keyOf = (sessionId, id) => JSON.stringify([sessionId, id]);
const safeText = (value, max) => typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
export const widgetReferences = entries => htmlReferencesInPath(entries).filter(ref => ref.widgetId);
export function widgetVersions(entries, id) {
  const versions = new Map();
  for (const ref of widgetReferences(entries)) if (ref.widgetId === id) versions.set(ref.id, ref);
  return [...versions.values()];
}

// Native branch results own source history. The state store owns business data;
// observations and debug requests are deliberately short-lived, bounded data.
export function createHtmlWidgetService({ artifacts, stateStore, prepareHtml = null } = {}) {
  const observations = new Map(), runs = new Map(), publications = new Map(), writing = new Set();
  function observation(sessionId, ref) {
    const key = keyOf(sessionId, ref.id);
    if (!observations.has(key)) {
      if (observations.size >= 1024) observations.delete(observations.keys().next().value);
      observations.set(key, { errors: [], frames: new Map() });
    }
    return observations.get(key);
  }
  function select(entries, id, artifactId) {
    if (!isHtmlArtifactId(id)) fail('invalid_request');
    const versions = widgetVersions(entries, id), latest = versions.at(-1);
    const reference = artifactId === undefined ? latest : versions.find(ref => ref.id === artifactId);
    if (!reference || !latest) fail('reference_pending');
    return { versions, latest, reference };
  }
  async function view({ entries, sessionId, id, artifactId }) {
    const { versions, latest, reference } = select(entries, id, artifactId);
    return { widget: { id, title: latest.title, latest, versions },
      state: await stateStore.read(sessionId, id, reference.stateSchema) };
  }
  function frames(sessionId, ref) {
    const data = observation(sessionId, ref), now = Date.now();
    for (const [id, frame] of data.frames) if (now - frame.lastSeen > 15000) data.frames.delete(id);
    return [...data.frames.values()].map(({ instanceId, lastSeen }) => ({ instanceId, artifactId: ref.id, version: ref.widgetVersion, lastSeen }));
  }
  function sync({ sessionId, reference, instanceId }) {
    if (typeof instanceId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(instanceId)) fail('invalid_request');
    const data = observation(sessionId, reference);
    frames(sessionId, reference);
    if (!data.frames.has(instanceId) && data.frames.size >= 16) fail('widget_instance_limit');
    data.frames.set(instanceId, { instanceId, lastSeen: Date.now() });
    const commands = [];
    for (const run of runs.values()) if (run.sessionId === sessionId && run.artifactId === reference.id
      && run.instanceId === instanceId && !run.delivered) {
      run.delivered = true; commands.push({ requestId: run.requestId, code: run.code });
    }
    return commands;
  }
  function telemetry({ sessionId, reference, errors }) {
    if (!Array.isArray(errors) || errors.length > 20) fail('invalid_request');
    const data = observation(sessionId, reference);
    for (const error of errors) {
      if (!object(error) || !safeText(error.message, 1000) || !error.message
        || error.stack !== undefined && !safeText(error.stack, 3000)
        || error.kind !== undefined && !['error', 'rejection', 'resource', 'initialization'].includes(error.kind)) fail('invalid_request');
      const row = { kind: error.kind || 'error', message: error.message, ...(error.stack ? { stack: error.stack } : {}) };
      const signature = hash(JSON.stringify(row)), previous = data.errors.find(item => item.signature === signature);
      if (previous) { previous.count = Math.min(9999, previous.count + 1); continue; }
      data.errors.push({ ...row, signature, count: 1, at: new Date().toISOString() });
      if (data.errors.length > 20) data.errors.shift();
    }
  }
  async function change({ entries, sessionId, id, artifactId, expectedRevision, patch, value, check = () => {} }) {
    const { latest, reference } = select(entries, id, artifactId);
    if (reference.id !== latest.id) fail('widget_historical_readonly');
    await check();
    const result = await stateStore.change(sessionId, id, reference.stateSchema, { expectedRevision,
      ...(patch !== undefined ? { patch } : { value }) }, { check });
    await check(); return result;
  }
  function runResult({ sessionId, reference, instanceId, requestId, result }) {
    const run = runs.get(requestId);
    if (!run || run.sessionId !== sessionId || run.artifactId !== reference.id || run.instanceId !== instanceId || !run.delivered) fail('widget_run_expired');
    let encoded;
    try { encoded = JSON.stringify(result); } catch { fail('invalid_request'); }
    if (!encoded || Buffer.byteLength(encoded) > 16384) fail('invalid_request');
    run.finish({ result: JSON.parse(encoded) });
  }
  async function run(sessionId, reference, input, { signal, check }) {
    if (!safeText(input.code, 8192) || Buffer.byteLength(input.code) > 8192 || !input.code.trim()) fail('invalid_request');
    const available = frames(sessionId, reference);
    const frame = input.instanceId ? available.find(item => item.instanceId === input.instanceId) : available[0];
    if (!frame) fail('widget_no_active_frame');
    if (runs.size >= 16 || [...runs.values()].some(item => item.instanceId === frame.instanceId)) fail('widget_run_busy');
    check();
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      let timer;
      const cancel = () => finish(null, 'html_cancelled');
      const finish = (value, code) => {
        clearTimeout(timer); signal?.removeEventListener('abort', cancel); runs.delete(requestId);
        if (code) reject(Object.assign(Error(code), { code }));
        else { try { check(); resolve(value); } catch (error) { reject(error); } }
      };
      runs.set(requestId, { requestId, sessionId, artifactId: reference.id, instanceId: frame.instanceId, code: input.code, delivered: false, finish });
      timer = setTimeout(() => finish(null, 'widget_run_timeout'), 6000);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  }
  async function operation(input, { entries, check = () => {}, signal } = {}) {
    const allowed = ['sessionId', 'messageId', 'toolCallId', 'action', 'id', 'html', 'title', 'height', 'resources',
      'baseVersion', 'version', 'edits', 'state', 'stateSchema', 'expectedRevision', 'patch', 'value', 'code', 'instanceId'];
    if (!object(input) || Object.keys(input).some(key => !allowed.includes(key))) fail('invalid_request');
    const { action, sessionId } = input, visible = widgetReferences(entries);
    if (action === 'list') {
      const widgets = new Map(visible.map(ref => [ref.widgetId, ref]));
      return { widgets: [...widgets.values()].map(ref => ({ id: ref.widgetId, title: ref.title, version: ref.widgetVersion, baseVersion: ref.id, stateSchema: ref.stateSchema })) };
    }
    let versions = [], latest = null, reference = null;
    if (action !== 'make') ({ versions, latest, reference } = select(entries, input.id, input.version));
    if (action === 'read') {
      const snapshot = await artifacts.read(reference.id); check();
      return { ...await view({ entries, sessionId, id: input.id, artifactId: reference.id }), html: snapshot.html, baseVersion: latest.id };
    }
    if (action === 'state') return { ...await view({ entries, sessionId, id: input.id }), baseVersion: latest.id };
    if (action === 'change_state') return { state: await change({ entries, sessionId, id: input.id, artifactId: reference.id,
      expectedRevision: input.expectedRevision, patch: input.patch, value: input.value, check }) };
    if (action === 'errors') return { artifactId: reference.id, errors: observation(sessionId, reference).errors.map(({ signature, ...row }) => row) };
    if (action === 'frames') return { frames: frames(sessionId, reference) };
    if (action === 'run') return run(sessionId, reference, input, { signal, check });
    if (action === 'open') {
      await stateStore.read(sessionId, input.id, latest.stateSchema); check();
      return { id: input.id, baseVersion: latest.id,
        details: { ...htmlArtifactToolDetails(latest), reopened: true }, reopened: true };
    }
    if (!['make', 'write', 'edit', 'restore'].includes(action)) fail('invalid_request');
    if (latest && input.baseVersion !== latest.id) fail('widget_version_conflict');
    if (versions.length >= 128) fail('widget_version_limit');
    let html = input.html;
    if (action === 'edit' || action === 'restore') {
      const snapshot = await artifacts.read(reference.id); check(); html = snapshot.html;
      if (action === 'edit') {
        if (!Array.isArray(input.edits) || !input.edits.length || input.edits.length > 16) fail('invalid_request');
        for (const edit of input.edits) {
          if (!object(edit) || Object.keys(edit).some(key => !['oldText', 'newText'].includes(key))
            || typeof edit.oldText !== 'string' || !edit.oldText || typeof edit.newText !== 'string'
            || !html.includes(edit.oldText) || html.indexOf(edit.oldText) !== html.lastIndexOf(edit.oldText)) fail('widget_edit_mismatch');
          html = html.replace(edit.oldText, () => edit.newText);
        }
      }
    }
    if (typeof html !== 'string' || !html.trim() || Buffer.byteLength(html) > HTML_ARTIFACT_MAX_BYTES) fail('html_too_large');
    const title = input.title ?? latest?.title, height = input.height ?? reference?.height ?? 320;
    const stateSchema = input.stateSchema ?? reference?.stateSchema ?? '1';
    if (!safeText(title, 160) || !title.trim() || /[\r\n\t]/.test(title)
      || normalizeHtmlArtifactHeight(height) === null || typeof stateSchema !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(stateSchema)) fail('invalid_request');
    const id = latest?.widgetId ?? hash(JSON.stringify(['pi-gui:widget:v1', sessionId, input.messageId, input.toolCallId]));
    if (prepareHtml && action !== 'restore') html = await prepareHtml(html, input.resources, { signal });
    if (signal?.aborted) fail('html_cancelled');
    check();
    // Every viewer must hydrate before executing any HTML, even when the
    // tool omitted initial state. Never publish a card that cannot load it.
    const state = await stateStore.read(sessionId, id, stateSchema); check();
    if (input.state !== undefined) {
      if (state.revision !== 0) {
        const canonical = value => JSON.stringify(value, (_key, item) => object(item)
          ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
        if (canonical(state.state) !== canonical(input.state)) fail('widget_state_exists');
      } else await stateStore.change(sessionId, id, stateSchema, { expectedRevision: 0, value: input.state }, { check });
      check();
    }
    if (latest) {
      const current = await artifacts.read(latest.id);check();
      if (html === current.html && title === latest.title && height === latest.height && stateSchema === latest.stateSchema) {
        return { id, baseVersion: latest.id, unchanged: true };
      }
    }
    const artifact = await artifacts.publish({ sessionId, messageId: input.messageId, toolCallId: input.toolCallId,
      title, height, html, widgetId: id, widgetVersion: (latest?.widgetVersion ?? 0) + 1, stateSchema });
    check();
    return { id, version: artifact.widgetVersion, baseVersion: artifact.id, stateSchema, details: htmlArtifactToolDetails(artifact) };
  }
  async function publicationInvalidated(previous, entries) {
    const ref = previous.result.details.artifact;
    const index = entries.findIndex(entry => entry.id === ref.messageId), message = entries[index]?.message;
    // These are the verified native entries used by the private bridge. A
    // removed declaration or a later native turn can no longer own its result.
    if (message?.role !== 'assistant' || !message.content?.some(part => part.type === 'toolCall'
      && part.name === 'html_widget' && part.id === ref.toolCallId)) return true;
    if (entries.slice(index + 1).some(entry => ['assistant', 'user'].includes(entry.message?.role)
      || entry.message?.role === 'toolResult' && entry.message.toolCallId === ref.toolCallId)) return true;
    try { await previous.check?.(); } catch (error) {
      if (error?.code === 'stale_runtime') return true;
      // The bridge also aborts on normal HTTP response close. Cancellation
      // alone cannot prove that a completed result will not enter native history.
    }
    return false;
  }
  async function execute(input, context) {
    if (!['make', 'write', 'edit', 'restore'].includes(input?.action)) return operation(input, context);
    const id = input.action === 'make' ? hash(JSON.stringify(['pi-gui:widget:v1', input.sessionId, input.messageId, input.toolCallId])) : input.id;
    const key = keyOf(input.sessionId, id);
    if (writing.has(key)) fail('widget_version_conflict');
    writing.add(key);
    try {
      await context.check?.();
      const previous = publications.get(key);
      if (previous && widgetVersions(context.entries, id).some(ref => ref.id === previous.result.details.artifact.id)) publications.delete(key);
      else if (previous) {
        const ref = previous.result.details.artifact;
        if (ref.messageId === input.messageId && ref.toolCallId === input.toolCallId) return previous.result;
        const invalidated = await publicationInvalidated(previous, context.entries);
        await context.check?.();
        if (!invalidated) fail('widget_version_conflict');
        publications.delete(key);
      }
      if (publications.size >= 1024) fail('widget_version_limit');
      const result = await operation(input, context);
      if (result.details?.artifact) publications.set(key, { result, check: context.check });
      return result;
    } finally { writing.delete(key); }
  }
  return { execute, view, select, sync, change, telemetry, runResult, frames };
}
