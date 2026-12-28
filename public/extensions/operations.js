/* 包操作在两个页签之间共用。确认前后都检查项目身份，结果只更新对应页面。 */
import { S, ownsWorkspace } from '../state.js';
import { extensionPackageAction, gitConversationScope } from '../api.js';
import { runtimeStore } from '../runtime-state.js';
import { confirmModal, confirmSurfaceMeta, dismissConfirm } from '../ui/modal.js';
import { extensionOperationOutcome } from './market-model.js';

/** 当前扩展页的数据作用域：Classic / 普通项目 / 独立 Worktree 不能共用一份缓存。 */
export function extensionScopeKey() {
  const conversationId = gitConversationScope() || '';
  const workspace = conversationId ? runtimeStore.get(conversationId)?.item?.workspace : null;
  return JSON.stringify([S.workspaceGeneration, conversationId, workspace?.workspaceId || '', workspace?.workspaceEpoch || '']);
}

// Pi startup evidence belongs to one instance. Package operations and the
// marketplace remain scoped to the workspace across a Runtime restart.
export function extensionInstanceKey() {
  const conversationId = gitConversationScope();
  if (!conversationId) return '';
  const record = runtimeStore.get(conversationId);
  const owner = record?.owner;
  return JSON.stringify([runtimeStore.backendEpoch(), conversationId, owner?.backendInstance,
    owner?.runtimeId, owner?.runtimeGeneration, owner?.sessionId, record?.item?.lifecycle]);
}

export function createExtensionOperations({ isLive, onChange }) {
  const owner = {};
  let pending = null;
  let receipt = null;

  const owns = (operation) => isLive() && pending === operation
    && ownsWorkspace(operation.generation) && operation.scope === extensionScopeKey();

  async function run({ action, id, name, confirmation }) {
    if (pending || !isLive() || S.switching) return;
    const operation = { action, id, name, generation: S.workspaceGeneration, scope: extensionScopeKey(), phase: 'confirm' };
    pending = operation;
    const confirmed = await confirmModal({ ...confirmation, surface: 'extensions-package', meta: { owner } });
    if (!owns(operation) || S.switching || confirmed !== true) {
      if (pending === operation) pending = null;
      return;
    }
    operation.phase = 'running';
    receipt = null;
    onChange();
    const result = await extensionPackageAction(action, id);
    if (!owns(operation)) {
      if (pending === operation) pending = null;
      onChange();
      return;
    }
    receipt = { ...operation, outcome: extensionOperationOutcome(action, result, { hasProject: Boolean(S.hasProject || gitConversationScope()) }) };
    try {
      await onChange({ reload: true, animate: result?.ok === true });
    } finally {
      if (owns(operation)) {
        pending = null;
        onChange();
      }
    }
  }

  return {
    run,
    rediscover: () => onChange({ reload: true }),
    busyFor(id, serverRunning = false) {
      if (pending?.phase === 'running') return { ...pending, own: pending.id === id };
      return serverRunning ? { own: false } : null;
    },
    receipt: () => receipt,
    dismiss() {
      receipt = null;
      onChange();
    },
    invalidate() {
      pending = null;
      receipt = null;
      if (confirmSurfaceMeta()?.owner === owner) dismissConfirm();
    },
  };
}
