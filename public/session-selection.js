/** A view selection is a renderer intent. An HTTP startup/focus receipt never
 * becomes a second selected session or changes the target of an earlier send. */
export function createSessionSelection({ lookup, register, present, failed = () => {}, pendingDraftSubmission = () => null,
  pendingRecovery = () => null, onDraftOpening = () => {}, requestId = () => crypto.randomUUID() }) {
  let intent = 0;
  let registrationEpoch = 0;
  let selected = null;
  let selectedAt = null;
  let openingProject = null, openingPhase = null;
  const pendingDrafts = new Map();
  const pendingOpens = new Map();

  function setDraftOpening(path, phase = null) {
    if (openingProject === path && openingPhase === phase) return;
    openingProject = path;
    openingPhase = phase;
    onDraftOpening(phase);
  }

  function nextIntent(keepOpeningFor = null) {
    const token = ++intent, epoch = registrationEpoch;
    if (openingProject !== keepOpeningFor) setDraftOpening(null);
    return () => token === intent && epoch === registrationEpoch;
  }

  function show(id, userIndex = null, focusComposer = false, history = false) {
    selected = id;
    selectedAt = intent;
    present({ id, userIndex, ...(history ? { history: true } : {}), ...(focusComposer ? { focusComposer: true } : {}) });
    return true;
  }

  async function registerSession(args) {
    try { return await register(args); }
    catch { return { ok: false, code: 'session_unavailable' }; }
  }

  function presentRegistered(result, userIndex, current, focusComposer = false, draftProject = null) {
    if (!current()) return false;
    if (result?.ok === true && lookup(result.conversationId)) return show(result.conversationId, userIndex, focusComposer);
    failed(result, draftProject);
    return false;
  }

  async function open(project, session, userIndex, current, readOnly = false) {
    const recovery = pendingRecovery();
    if (recovery && (!await recovery || !current())) return false;
    if (session) {
      const key = `${project.path}\u0000${session.id}`;
      let pending = pendingOpens.get(key);
      if (!pending) {
        pending = registerSession({ project: project.path, session: session.id, readOnly: true })
          .finally(() => { if (pendingOpens.get(key) === pending) pendingOpens.delete(key); });
        pendingOpens.set(key, pending);
      }
      return presentRegistered(await pending, userIndex, current);
    }
    const args = { project: project.path, requestId: requestId(), ...(readOnly ? { readOnly: true } : {}) };
    return presentRegistered(await registerSession(args), userIndex, current);
  }

  async function openDraft(project, focusComposer = true) {
    const current = nextIntent(project.path);
    try {
      const recovery = pendingRecovery();
      if (recovery) {
        if (focusComposer) setDraftOpening(project.path, 'opening');
        if (!await recovery || !current()) return false;
      }
      for (let submitting; (submitting = pendingDraftSubmission(project.path));) {
        if (focusComposer) setDraftOpening(project.path, 'waiting');
        await submitting;
        if (!current()) return false;
      }
      if (focusComposer) setDraftOpening(project.path, 'opening');
      let pending = pendingDrafts.get(project.path);
      if (!pending) {
        const previous = lookup(selected)?.item;
        const fresh = focusComposer && previous?.projectDraft === true && previous.workspace?.cwd === project.path;
        pending = registerSession({ project: project.path, requestId: requestId(), readOnly: true, ...(fresh ? { freshDraft: true } : { reuseDraft: true }) })
          .finally(() => { if (pendingDrafts.get(project.path) === pending) pendingDrafts.delete(project.path); });
        pendingDrafts.set(project.path, pending);
      }
      const result = await pending;
      // The next view can focus its editable composer immediately. This is
      // synchronous with presentation: no user event can hit the old target.
      if (current()) setDraftOpening(null);
      return presentRegistered(result, null, current, focusComposer, project);
    } finally {
      if (current()) setDraftOpening(null);
    }
  }

  return {
    get selected() { return selected; },
    captureIntent() {
      const token = intent;
      return () => token === intent;
    },
    cancelPending() { nextIntent(); },
    // Retire the whole open chain, including a listing or first-send wait
    // before registration. Keep the visible selection and user intent intact.
    invalidateRegistrations() {
      registrationEpoch++;
      pendingDrafts.clear();
      pendingOpens.clear();
      setDraftOpening(null);
    },
    selectionIsLatest() { return selectedAt === intent; },
    forget(id) {
      if (!id || selected !== id) return false;
      selected = null;
      return true;
    },
    select(id, userIndex = null, { focusComposer = false, history = false } = {}) {
      const record = lookup(id);
      if (record?.item?.kind === 'subagent') return false;
      nextIntent();
      return record ? show(id, userIndex, focusComposer, history) : false;
    },
    clear() {
      nextIntent();
      selected = null;
      present(null);
    },
    open(project, session = null, userIndex = null) {
      return open(project, session, userIndex, nextIntent());
    },
    openDraft,
    async openLatest(project, readLatest) {
      const current = nextIntent();
      let latest;
      try { latest = await readLatest(); }
      catch {
        if (current()) failed({ ok: false, code: 'session_unavailable' });
        return false;
      }
      if (!current()) return false;
      return latest ? open(project, latest, null, current, true) : openDraft(project, false);
    },
  };
}

const sameOwner = (a, b) => a === b || Boolean(a && b
  && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => a[key] === b[key]));

/** Resource focus is advisory and serial: an old HTTP reply cannot re-select
 * a view. Coalesce rapid navigation and compare owner values, not store objects. */
export function createSessionFocus({ focus, blur }) {
  let wanted = null, attempted = null, pending = null, dirty = false;
  return owner => {
    wanted = owner;
    if (!pending && (dirty || !sameOwner(wanted, attempted))) {
      pending = Promise.resolve().then(async () => {
        try {
          while (dirty || !sameOwner(wanted, attempted)) {
            const target = wanted, previous = attempted;
            attempted = target;
            let result;
            try { result = target ? await focus(target) : previous ? await blur(previous) : { ok: true }; }
            catch { /* A subsequent owner change or view intent can retry. */ }
            if (!target && previous && result?.ok !== true && result?.code !== 'stale_runtime') attempted = previous;
            dirty = result?.ok !== true && (target !== null || attempted !== null);
            if (dirty && sameOwner(wanted, target)) return;
          }
        } finally {
          // Release inside the drain: an intent queued after it exits must be
          // able to start another drain, before the returned promise settles.
          pending = null;
        }
      });
    }
    return pending;
  };
}

// A provisional draft disappears from the registry on restart. Remember
// the explicit view, not a path or a substitute Classic cwd.
export const sessionSelectionKey = 'pi-gui.selected-conversation.v1';
const draftProjectKey = 'pi-gui.selected-draft-project.v1';

export function rememberProjectView(storage, item, project) {
  if (item?.kind !== 'project' || !item.conversationId) return;
  const projectKey = project?.skillsProjectId;
  storage.setItem(sessionSelectionKey, item.conversationId);
  storage.setItem(draftProjectKey, item.projectDraft === true && item.independentDraft !== true && projectKey
    ? JSON.stringify([item.conversationId, projectKey]) : '');
}

export function rememberedProjectDraft(storage, projects) {
  try {
    const saved = JSON.parse(storage.getItem(draftProjectKey));
    if (!Array.isArray(saved) || saved.length !== 2 || !saved[0] || !saved[1]
      || saved[0] !== storage.getItem(sessionSelectionKey)) return null;
    const matches = projects.filter(project => project.skillsProjectId === saved[1]);
    return matches.length === 1 ? matches[0] : null;
  } catch { return null; }
}
