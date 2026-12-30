import { isDeepStrictEqual as same } from 'node:util';
import { json, readJsonObject } from '../http-utils.js';
import { check, privateJournal } from './journal.js';
import { createConversations } from './conversations.js';

const allowed = new Set(('invalid_request stale_workspace native_rejected unavailable qualification_required model_unavailable '
  + 'profile_changed history_mismatch material_changed material_incomplete invalid_material invalid_digest sensitive_input '
  + 'invalid_command invalid_scope input_limit secret unsafe_path stopped cleanup_pending conflict missing capacity storage '
  + 'privacy_unavailable not_installed unsupported_platform login_required version_mismatch scope_changed denied unknown '
  + 'invalid_selection sensitive_path git_unavailable workspace_changed').split(' '));
const object = v => v && Object.getPrototypeOf(v) === Object.prototype;
function fields(value, keys) {
  check(object(value) && Object.keys(value).every(k => keys.includes(k)));
}
const methods = {
  conversations: ['read', 'probe', 'submit', 'interrupt', 'cleanup'],
  material: ['preview'],
};
// Only backend composition can provide an independently qualified driver and
// budget. Neither a detector result nor renderer input can mint this capability.
export function createAgentPlatform({ dataDir, protectedRoots, taskScope, projectDirectory, registry,
  classicOwner, closing, drivers, createMaterial, screen, createStoreDisk, qualification }) {
  function resolve(conversationId) {
    check(!closing(), 'stale_workspace');
    const target = taskScope(conversationId);
    check(target && !target.workspaceUnverified, 'stale_workspace');
    const workspace = projectDirectory(target.scope.cwd);
    check(workspace.cwd === target.scope.cwd && (!conversationId || same(workspace, target.scope)), 'stale_workspace');
    const owner = conversationId ? registry.getOwner(conversationId) : classicOwner();
    check(owner && owner.conversationId === (conversationId || 'classic-chat')
      && owner.workspaceEpoch === target.scope.workspaceEpoch, 'stale_workspace');
    return { ...workspace, owner, conversationId, workspace: target.scope };
  }
  function current(scope) {
    try { return same(resolve(scope.conversationId), scope); }
    catch { return false; }
  }
  const journal = privateJournal({ dataDir, protectedRoots, current, createStoreDisk });
  const chats = createConversations({ journal, registry, current, createDriver: drivers.codex,
    enabled: scope => qualification?.enabled(scope, 'codex') === true,
    profileFor: (scope, chat) => qualification?.chat(scope, chat) });

  async function invoke(conversationId, request) {
    fields(request, ['area', 'method', 'params', 'owner', 'workspace', 'branchEpoch']);
    const { area, method, params, workspace } = request;
    check(typeof area === 'string' && Object.hasOwn(methods, area) && methods[area].includes(method) && object(params));
    const scope = resolve(conversationId);
    fields(workspace, ['cwd', 'projectId', 'workspaceId', 'workspaceEpoch']);
    check(same(scope.owner, request.owner) && scope.workspace.cwd === workspace.cwd &&
      scope.workspace.workspaceEpoch === workspace.workspaceEpoch &&
      (!conversationId || same(scope.workspace, workspace)), 'stale_workspace');
    journal.verify(scope);
    const { cwd } = scope;
    async function verified(material) {
      fields(material, ['selection', 'digest']);
      const result = await createMaterial({ cwd }).verify(material.selection, material.digest);
      journal.verify(scope);
      return result;
    }
    async function execute() {
      if (area === 'material') {
        fields(params, ['selection']);
        return createMaterial({ cwd }).preview(params.selection);
      }
      if (area === 'conversations') {
        if (method === 'submit') {
          fields(params, ['id', 'revision', 'commandId', 'prompt', 'confirm', 'model', 'material']);
          screen(params.prompt);
          return chats.submit(scope, params, params.material == null ? null : await verified(params.material));
        }
        fields(params, method === 'probe' ? [] : method === 'interrupt' ? ['id', 'commandId'] : ['id']);
        const result = await chats[method](scope, params.id, params.commandId);
        if (method === 'probe' && !result.available && result.reason === 'qualification_required') {
          const reason = qualification?.chatProfile?.(scope)?.reason ?? 'dedicated_profile_missing';
          if (['dedicated_profile_missing', 'stale_workspace', 'profile_changed', 'invalid_configuration',
            'storage_unverified'].includes(reason)) return { ...result, reason };
        }
        return result;
      }
    }
    const result = await execute();
    check(current(scope), 'stale_workspace');
    return result;
  }

  async function handle(req, res) {
    if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'invalid_request' });
    try {
      const key = 'x-pi-gui-planner-conversation';
      const id = Object.hasOwn(req.headers, key) ? req.headers[key] : null;
      check(id === null || typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id) && id !== 'classic-chat');
      const body = await readJsonObject(req, 1024 * 1024);
      const result = await invoke(id, body);
      return json(res, 200, { ok: true, result });
    } catch (error) {
      const code = allowed.has(error?.code) ? error.code : 'unavailable';
      return json(res, code === 'invalid_request' ? 400 : 409, { ok: false, code });
    }
  }
  return { handle };
}
