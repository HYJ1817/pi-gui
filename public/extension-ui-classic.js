import { createExtensionUiState, consumeExtensionUi } from './extension-ui-model.js';
import { mountExtensionUi } from './extension-ui.js';
import { handleExtensionNotification } from './extension-notices.js';
import { draftEditRevision } from './draft.js';
import { onUiLanguageChange } from './ui-language.js';

const same = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(key => Object.hasOwn(b, key) && a[key] === b[key]);

// Non-blocking input is never evidence for switching the Classic owner.
export function mountClassicExtensionUi({ input, session, visible, legacyStatus }) {
  const S = session;
  let record = {}, state = createExtensionUiState(), branch = null;
  const identity = () => JSON.stringify([S.workspaceGeneration, S.bridgeInstance, S.bridgeRun,
    S.legacyOwner?.backendInstance, S.legacyOwner?.projectId, S.legacyOwner?.repoId,
    S.legacyOwner?.workspaceId, S.legacyOwner?.workspaceEpoch, S.legacyOwner?.conversationId,
    S.legacyOwner?.runtimeId, S.legacyOwner?.runtimeGeneration, S.legacyOwner?.sessionId]);
  let scopeKey = identity();
  const view = mountExtensionUi({ input, editRecord: () => record, scope: () => {
    if (!visible() || S.switching || S.openingRuntimeChat || !S.hasProject || !S.transportOnline
      || S.transportRecovering || scopeKey !== identity()) return null;
    return { record, state, revision: draftEditRevision(), attachments: S.attachments.length,
      busy: S.submitting || S.stopping, editable: S.bridgeState === 'ready',
      canSuggest: S.bridgeState === 'ready' && !!S.legacyOwner?.sessionId && S.legacyOwner.sessionId === S.state?.sessionId };
  } });
  function reset() {
    view.leave();
    record = {};
    state = createExtensionUiState();
    branch = null;
    scopeKey = identity();
  }
  function reconcile() {
    if (scopeKey !== identity()) reset();
  }
  function observeBranch(event) {
    const epoch = event.executionClassic?.branchEpoch;
    if (event._replay || !Number.isSafeInteger(epoch) || !same(event.legacyOwner, S.legacyOwner)) return;
    if (branch !== null && epoch > branch) reset();
    if (branch === null || epoch > branch) branch = epoch;
  }
  function receive(event) {
    if (event._replay || S.switching || event.bridgeInstance && event.bridgeInstance !== S.bridgeInstance) return;
    // Older hosts emitted these display-only events without request identity.
    // In particular the host's file-capture warning still has this shape.
    if (event.id === undefined && !event.legacyOwner) {
      if (event.method === 'notify') return handleExtensionNotification(event);
      if (event.method === 'setStatus' && event.statusKey === undefined && visible() && typeof event.statusText === 'string') {
        return legacyStatus(event.statusText.slice(0, 512));
      }
      return;
    }
    const owner = event.legacyOwner;
    if (!S.hasProject || !same(owner, S.legacyOwner) || owner.conversationId !== 'classic-chat'
      || owner.runtimeId !== S.bridgeInstance || Number(owner.runtimeGeneration) !== S.bridgeRun
      || event.bridgeRun !== S.bridgeRun || !Number.isSafeInteger(S.bridgeRun)) return;
    const epoch = event.executionClassic?.branchEpoch;
    if (Number.isSafeInteger(epoch) && branch !== null && epoch < branch) return;
    if (event.executionClassic?.sessionId && event.executionClassic.sessionId !== owner.sessionId) return;
    // A matching bridge alone does not prove the session during a native
    // switch. Only the host's current execution witness may populate a draft.
    if (event.method === 'set_editor_text' && (!Number.isSafeInteger(epoch) || epoch < 0
      || !owner.sessionId || event.executionClassic.sessionId !== owner.sessionId)) return;
    reconcile();
    observeBranch(event);
    const item = consumeExtensionUi(state, event);
    if (!item) return;
    if (item.method === 'notify') {
      if (visible() || item.notifyType !== 'error') handleExtensionNotification(item);
      // Errors may also have a toast. The inline notice stays near this owner.
    }
    view.refresh();
    if (item.method === 'set_editor_text') view.offer(item, draftEditRevision());
  }
  for (const name of ['pi-gui:workspace-generation', 'pi-gui:session-switch']) document.addEventListener(name, reset);
  document.addEventListener('pi-gui:session-evidence-context', reconcile);
  document.addEventListener('pi-gui:workspace-view', view.refresh);
  document.addEventListener('pi-gui:classic-transport', view.refresh);
  document.addEventListener('pi-gui:classic-prompt-sent', () => { if (!input.value) view.clean(record); });
  onUiLanguageChange(view.refresh);
  return { receive, reset, observeBranch };
}
