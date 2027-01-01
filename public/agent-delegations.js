import { resourceEl as el } from './ui/resource-dom.js';
import { uiText as t, onUiLanguageChange } from './ui-language.js';
import { createPicker } from './ui/picker.js';
import { createSettingsToggle } from './ui/primitives.js';
import { createDisclosureMotion } from './ui/disclosure-motion.js';
import { reviewerIds, reviewerName } from './agent-model-list.js';
import { taskReceipt, receiptProgress, reviewLimits } from './agent-task-receipt.js';

const mounted = new WeakMap();
const permitWindow = 5 * 60 * 1000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const valid = value => typeof value === 'string' && !!value.trim();
const stack = () => el('div', 'ad-stack');
const hint = text => el('div', 'ad-hint', text);
const warning = text => el('div', 'ad-warning', text);
const codeOf = error => error?.code || error?.message;
const accessLost = code => code === 'denied' || code === 'stale_workspace';
const statuses = {
  completed: ['已返回', 'Returned'], partial: ['部分返回', 'Partial results'],
  unknown: ['结果未知，请核对', 'Outcome unknown. Check the source.'],
  dispatching: ['执行中', 'In progress'], stop_requested: ['已请求停止，尚未确认退出', 'Stop requested. Exit unconfirmed.'],
};
const receipts = {
  pending: ['待带回', 'Ready to return'], waiting: ['等待成员结果', 'Waiting for replies'],
  sending: ['带回中', 'Returning'], withheld: ['暂不可带回', 'Return withheld'],
  accepted: ['父会话已接收，未核实收录', 'Accepted by parent. Recording unverified.'],
  unknown: ['带回状态未知，请勿重发', 'Return unconfirmed. Do not resend.'],
};
const label = (map, key) => t(...(Object.hasOwn(map, key) ? map[key] : map.unknown));
const commandStamp = (command, digest) => JSON.stringify([command, digest]);

function receiptStatus(item, receipt) {
  if (!receipt.retryReturn) return label(receipts, item.receipt.state);
  return item.receipt.reason === 'stop_in_progress'
    ? t('父会话正在停止，结果未发送。请稍后重试。', 'Parent is stopping. Results were not sent. Retry later.')
    : t('父会话正忙，结果未发送。请稍后重试。', 'Parent is busy. Results were not sent. Retry later.');
}

function batchStatus(receipt) {
  return receipt.state === 'stopped' ? t('本机已停止', 'Stopped locally') : label(statuses, receipt.state);
}

function reason(code) {
  switch (code) {
    case 'unavailable': case 'not_installed': case 'not-installed':
      return t('驱动不可用', 'Driver unavailable');
    case 'no_models': return t('没有可用模型', 'No models available');
    case 'dedicated_profile_missing': return t('尚未配置专用 Codex 账号。', 'No dedicated Codex profile configured.');
    case 'dedicated_auth_missing': case 'login_required': return t('专用账号需要登录。', 'Sign in to the dedicated account.');
    case 'delegation_disabled': return t('此配置未启用委派。', 'Delegation is disabled for this profile.');
    case 'unsupported_platform': return t('当前系统不支持此驱动。', 'Driver unsupported on this platform.');
    case 'version_mismatch': return t('驱动版本不匹配。', 'Driver version mismatch.');
    case 'pi_installation_unverified': return t('无法核实 Pi 的安装，请检查后重启。',
      'Pi installation could not be verified. Check it and restart.');
    case 'pi_gateway_unverified': return t('无法核实 Pi 审阅网关配置，请检查后重启。',
      'Pi review gateway configuration could not be verified. Check it and restart.');
    case 'evidence_expired': return t('审阅资格已过期。', 'Reviewer qualification expired.');
    case 'network_consent_required': return t('尚未授权外发材料。', 'Sending material is not authorized.');
    case 'budget': return t('尚未确认审阅预算。', 'Review budget unconfirmed.');
    case 'storage_unverified': return t('专用存储权限未核实。', 'Profile storage permissions unverified.');
    case 'history_mismatch': case 'thread_mismatch': case 'duplicate_result':
      return t('子会话或历史不匹配，未采用本次回复。', 'Child history mismatch. Reply excluded.');
    case 'input_limit': return t('任务和材料过长，请缩短后再试。', 'Shorten the instructions or material.');
    case 'cleanup_pending': return t('尚未确认子进程清理，请核对。', 'Child cleanup unconfirmed. Check the process.');
    case 'stopped': return t('本机审阅进程已退出，远端结果未确认。', 'Local reviewer exited. Remote outcome unconfirmed.');
    case 'cancel_unconfirmed': case 'stop_requested':
      return t('已请求停止，等待核对。', 'Stop requested. Confirmation pending.');
    case 'dispatch_unconfirmed': case 'result_unverified':
      return t('没有可核对的完整回执，请勿重发。', 'No verified receipt. Do not resend.');
    case 'profile_changed': case 'reference_unavailable': case 'model_unavailable':
      return t('角色或模型已变化，请重新选择。', 'Role or model changed. Select again.');
    case 'conflict': case 'command_conflict': case 'turn_consumed': case 'already_claimed':
      return t('记录已变化，草稿已保留。请刷新后核对。', 'Record changed. Draft kept. Refresh and check.');
    case 'not_found':
      return t('该批次已不在运行。请刷新后核对。', 'This batch is no longer running. Refresh to check.');
    case 'material_changed': case 'material_incomplete':
      return t('材料已变更或不完整，草稿已保留。请重新核对。', 'Material changed or incomplete. Review it again. Draft kept.');
    case 'stale_workspace': case 'stale_parent': case 'denied':
      return t('原会话或权限已变化，请重新打开。', 'Parent or access changed. Reopen this view.');
    case 'sensitive_input': return t('可能包含敏感内容，已阻止发送。', 'Possible sensitive content. Sending blocked.');
    case 'delivery_unavailable': return t('当前无法带回，请核对父会话。', 'Cannot return results. Check the parent.');
    case 'ledger_busy': return t('记录正在写入，请刷新核对。', 'Ledger busy. Refresh to check.');
    case 'ledger_corrupt': case 'ledger_unavailable': case 'privacy_unavailable':
      return t('无法安全读取委派记录。', 'Cannot safely access delegation records.');
    case 'qualification_required': case 'permission_denied': case 'unqualified': case 'isolation_unverified': case 'dispatch_unavailable':
    case 'target_unavailable':
      return t('未核实只读隔离或授权', 'Read-only isolation or authorization unverified');
    default: return t('状态未确认，草稿已保留。请刷新核对，避免重复发送。',
      'Unconfirmed. Draft kept. Refresh before sending again.');
  }
}

function profilesOf(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(p => reviewerIds.includes(p?.id) && list.filter(x => x?.id === p.id).length === 1)
    .map(p => {
      const models = Array.isArray(p.models) ? p.models.filter(m => valid(m?.id) && valid(m.name)
        && p.models.filter(other => other?.id === m.id).length === 1) : [];
      return { id: p.id, name: valid(p.name) ? p.name : p.id, models,
        available: p.available, enabled: p.available === true && !!models.length, viaPi: p.viaPi === true, reason: p.reason };
    });
}

function snapshot(get) {
  try {
    const value = get?.();
    if (!value || !Array.isArray(value.included) || !Array.isArray(value.excluded)) return null;
    return structuredClone(value);
  } catch { return null; }
}
const complete = m => m && /^[a-f0-9]{64}$/.test(m.digest) && valid(m.text)
  && m.included.length > 0 && !m.excluded.length && m.truncated === false;

function records(value) {
  const ids = new Set();
  function unique(id) {
    if (!valid(id) || ids.has(id)) throw Error('invalid');
    ids.add(id);
  }
  if (!Array.isArray(value?.items)) throw Error('invalid');
  for (const item of value.items) {
    unique(item.id);
    if (!Number.isSafeInteger(item.revision) || item.revision < 1 || !Array.isArray(item.members)
      || !item.members.length || !item.receipt || !Object.hasOwn(statuses, item.status)) throw Error('invalid');
    for (const member of item.members) {
      unique(member.id);
      if (!valid(member.target) || !valid(member.model) || !Object.hasOwn(statuses, member.status)
        || member.status === 'completed' && !valid(member.text)) throw Error('invalid');
    }
  }
  return value.items;
}

function stopIds(value) {
  const ids = new Set();
  if (!Array.isArray(value?.items)) throw Error('invalid');
  for (const { id } of value.items) {
    if (typeof id !== 'string' || !uuid.test(id) || ids.has(id)) throw Error('invalid');
    ids.add(id);
  }
  return ids;
}

// One host instance per captured parent. Never read a composer, cache content
// in browser storage, or include preview text in a renderer command.
export function mountDelegations(container, { invoke, material, profiles } = {}) {
  return mount(container, { invoke, material, profiles });
}

function mount(container, { invoke, material, profiles }, previous) {
  mounted.get(container)?.dispose();
  const root = el('section', 'agent-delegations');
  container.append(root);
  const choices = profilesOf(profiles);
  const first = choices.find(p => p.enabled);
  const selected = previous?.selected ?? new Map(choices.map(p => [p.id, { checked: first === p, model: p.models[0]?.id }]));
  const drafts = new Map(previous?.drafts), expanded = new Set(), flights = new Set(), keys = new Map();
  const awaitingBatch = new Set(), recordedCommands = new Set(), confirmedStops = new Set(), failedStops = new Set();
  let lookupTimer, reloadAfterExplicit = false;
  let permit, permitTimer, permitOutcome = '', permitReadFailed = false, branchUnavailable = false;
  let permitVersion = 0, permitChecking = false, explicitRead = 0, confirmedExplicitRead = 0;
  let disposed = false, version = 0, known = false, loading = false, items = [], revoked = false;
  let stoppable = new Set(), stopCheck;
  let invitation;
  let preview = snapshot(material), readError = '', notice = '', cleanups = [], gates = [];
  let refresh, message, historyError, composer, log, updatePermit;
  let historyCleanup = [], historyGates = [];
  const alive = () => !disposed && mounted.get(container) === owner;
  function button(key, title, run, variant = '') {
    const node = el('button', ('btn ' + variant).trim(), title);
    node.type = 'button';
    node.dataset.ad = key;
    node.onclick = () => {
      if (alive() && root.contains(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true') run(node);
    };
    return node;
  }
  function fold(key, caption, body, dispose) {
    const box = el('details', 'ad-fold'), summary = el('summary', '', caption);
    summary.dataset.ad = 'fold-' + key;
    box.append(summary, body);
    const motion = createDisclosureMotion(body, { anchor: summary, container: box, details: box });
    function show(open) {
      box.open = open;
      body.hidden = !open;
      summary.setAttribute('aria-expanded', String(open));
      if (open) expanded.add(key);
      else expanded.delete(key);
    }
    show(expanded.has(key));
    summary.onclick = e => {
      e.preventDefault();
      motion.run(() => show(!box.open), { animate: globalThis.CSS?.supports?.('selector(details::details-content)') === true });
    };
    dispose.push(() => motion.cancel());
    return box;
  }
  function editor(key, title, placeholder) {
    const input = el('textarea', 'ds-input ad-editor');
    input.rows = 2;
    input.dataset.ad = key;
    input.value = drafts.get(key) || '';
    input.placeholder = placeholder;
    input.maxLength = 16384;
    input.setAttribute('aria-label', title);
    input.oninput = () => { drafts.set(key, input.value); sync(); };
    return input;
  }
  function sync() {
    if (!alive()) return;
    refresh.disabled = revoked;
    refresh.setAttribute('aria-disabled', String(loading || revoked));
    refresh.setAttribute('aria-busy', String(loading));
    historyError.textContent = readError;
    historyError.hidden = !readError;
    message.textContent = notice;
    message.hidden = !message.textContent;
    updatePermit?.();
    for (const update of [...gates, ...historyGates]) update();
  }
  function alert(text) {
    notice = text;
    sync();
  }
  function revokeAccess(code) {
    if (!alive() || revoked) return;
    readError = reason(code);
    version++;
    permitVersion++;
    permitChecking = false;
    explicitRead = 0;
    reloadAfterExplicit = false;
    loading = false;
    clearPermit();
    clearTimeout(lookupTimer);
    awaitingBatch.clear();
    recordedCommands.clear();
    confirmedStops.clear();
    revoked = true;
    hideHistory();
    clearLiveStops();
    preview = null;
    drafts.clear();
    keys.clear();
    render();
  }
  // Owner-only read. Do not wait for the native history or a profile probe to
  // offer revocation, and never let an older read undo a concurrent revoke.
  async function recoverPermit(token) {
    if (flights.has('permit')) return;
    permitChecking = true;
    sync();
    const prior = permit;
    const current = () => alive() && token === permitVersion && !flights.has('permit') && permit === prior;
    try {
      const { permit: saved } = await invoke('pendingPermit', {});
      if (!current()) return;
      permitReadFailed = false;
      if (saved === null) {
        if (permit) clearPermit('missing');
      } else {
        if (typeof saved.requestId !== 'string' || !uuid.test(saved.requestId)
          || !reviewerIds.includes(saved.target) || !valid(saved.model)
          || !Number.isSafeInteger(saved.expiresAt) || saved.expiresAt > Date.now() + permitWindow) throw Error('invalid');
        if (recordedCommands.has(saved.requestId)) {
          if (!prior || prior.commandId === saved.requestId) clearPermit('recorded');
        } else {
          permit = { commandId: saved.requestId, name: reviewerName(saved.target),
            model: saved.model, expiresAt: saved.expiresAt, confirmed: true, branchChanged: saved.branchChanged === true };
          permitOutcome = '';
          scheduleExpiry();
        }
      }
    } catch (error) {
      const code = codeOf(error);
      if (accessLost(code)) return revokeAccess(code);
      if (!current()) return;
      permitReadFailed = true;
      if (permit) permit.confirmed = false;
    } finally {
      if (alive() && token === permitVersion) {
        permitChecking = false;
        sync();
      }
    }
  }
  function hideHistory() {
    known = false;
    items = [];
  }
  function acknowledgeStop(id) {
    confirmedStops.add(id);
    failedStops.delete(id);
    stoppable.delete(id);
  }
  function clearLiveStops() {
    stopCheck = null;
    stoppable.clear();
  }
  async function readLiveStops() {
    // This owner-bound lookup does not use the native history or its version.
    const check = stopCheck = {};
    const current = () => alive() && stopCheck === check;
    try {
      const result = await invoke('activeStops', {});
      if (current()) {
        stoppable = stopIds(result);
        // This snapshot may have been taken before the Stop was acknowledged.
        for (const id of stoppable) if (confirmedStops.has(id)) stoppable.delete(id);
      }
    } catch (error) {
      if (accessLost(codeOf(error))) revokeAccess(codeOf(error));
      if (current()) stoppable.clear();
    } finally {
      if (current()) {
        stopCheck = null;
        renderHistory();
        sync();
      }
    }
  }
  function enterDegradedHistory() {
    const entering = !branchUnavailable;
    branchUnavailable = true;
    hideHistory();
    readError = t('分支记录读取失败，请刷新或重新打开。', 'Could not read branch history. Refresh or reopen this view.');
    if (entering) renderComposer();
    return readLiveStops();
  }
  function loseHistory(startedAt) {
    if (branchUnavailable || confirmedExplicitRead > startedAt) return;
    // A refresh the user started after this action can establish history
    // again. An automatic read during dispatch cannot overrule the failure.
    if (!explicitRead) {
      version++;
      loading = false;
    }
    clearTimeout(lookupTimer);
    void enterDegradedHistory();
    renderHistory();
    sync();
  }
  function scheduleRead() {
    // The reservation precedes dispatch. After it appears, one member can
    // finish long before the command returns. Read only while work is live.
    if (!known || !awaitingBatch.size && !items.some(item => item.members.some(m =>
      m.status === 'dispatching' || m.cleanupReason === 'cleanup_in_progress'))) return;
    lookupTimer = setTimeout(() => {
      if (!alive() || revoked) return;
      if (document.hidden || !root.isConnected || root.closest('[hidden], [inert]')) scheduleRead();
      else void reload(false, true);
    }, awaitingBatch.size ? 500 : 2500);
  }
  async function reload(explicit = false, polling = false) {
    if (!alive() || revoked) return;
    if (!explicit && explicitRead) {
      // The manual response can establish access, but may have sampled the
      // ledger before a concurrent action settled. Reconcile after it wins.
      reloadAfterExplicit = true;
      return;
    }
    if (!explicit && branchUnavailable) return;
    clearTimeout(lookupTimer);
    const token = ++version;
    if (explicit) explicitRead = token;
    loading = !polling;
    sync();
    let repaint = true;
    const lookup = explicit && !flights.has('permit') && recoverPermit(++permitVersion);
    let liveStops;
    const current = () => alive() && version === token;
    const priorId = permit?.commandId;
    try {
      const result = await invoke('read', {});
      if (!current()) return;
      const next = records(result);
      // Keep focus, selection and scroll position on an unchanged read. Live
      // controller/receipt visibility can change without a ledger revision.
      if (polling && next.length === items.length && next.every((item, i) => {
        const old = items[i];
        return item.id === old.id && item.revision === old.revision && item.status === old.status
          && item.receipt.state === old.receipt.state && item.members.length === old.members.length
          && item.members.every((m, j) => {
            const prior = old.members[j];
            return ['id', 'status', 'cleanupPending', 'cleanupRetryable', 'cleanupReason', 'cleanupConfirmed',
              'settlementPending', 'canFollowUp'].every(field => m[field] === prior[field])
              && m.cleanupRequest?.commandId === prior.cleanupRequest?.commandId
              && m.cleanupRequest?.revision === prior.cleanupRequest?.revision;
          });
      })) repaint = false;
      items = next;
      if (explicit) confirmedExplicitRead = token;
      clearLiveStops();
      // The branch ledger is bounded and append-only within this mount.
      // Keep command IDs when the accessible history projection is cleared.
      for (const item of items) {
        if (typeof item.commandId === 'string' && uuid.test(item.commandId)) recordedCommands.add(item.commandId);
        if (item.stopRequested === true) acknowledgeStop(item.id);
      }
      const id = permit?.commandId || (permitOutcome === 'missing' && priorId);
      if (recordedCommands.has(id)) clearPermit('recorded');
      if (invitation?.requestId && recordedCommands.has(invitation.requestId)) {
        acceptInvitation(invitation.requestId);
      }
      known = true;
      readError = '';
      if (branchUnavailable) {
        branchUnavailable = false;
        renderComposer();
      }
    } catch (error) {
      const code = codeOf(error);
      if (accessLost(code)) return revokeAccess(code);
      if (!current()) return;
      if (code === 'stale_parent') liveStops = enterDegradedHistory();
      else {
        const running = items.some(item => item.status === 'dispatching');
        hideHistory();
        readError = t('读取失败。', 'Read failed. ') + reason(code);
        if ((running || explicit && branchUnavailable) && !stopCheck && !stoppable.size) liveStops = readLiveStops();
      }
    } finally {
      if (current()) {
        if (explicit) explicitRead = 0;
        loading = false;
        if (repaint) renderHistory();
        sync();
        for (const item of items) awaitingBatch.delete(item.commandId);
        if (explicit && reloadAfterExplicit) {
          reloadAfterExplicit = false;
          if (!branchUnavailable) void reload();
        } else scheduleRead();
      }
    }
    await Promise.all([lookup, liveStops]);
  }
  function rereadMaterial(warn = true) {
    const next = snapshot(material);
    if (JSON.stringify(preview) === JSON.stringify(next)) return true;
    if (invitation) delete invitation.requestId;
    preview = next;
    if (warn) notice = reason('material_changed');
    renderComposer();
    renderHistory();
    sync();
    return false;
  }
  function draftCommand(key) {
    if (!complete(preview)) return null;
    if (key === 'delegate') {
      const members = choices.filter(p => selected.get(p.id).checked).map(p => ({
        target: p.id, model: selected.get(p.id).model, prompt: drafts.get(p.id)?.trim(),
      }));
      return members.length && members.every(m => valid(m.prompt)) ? { type: 'delegate', members } : null;
    }
    const prompt = drafts.get(key)?.trim();
    return valid(prompt) ? { type: 'followup', id: key, prompt } : null;
  }

  // Keep one outstanding request on this parent. No polling or implicit
  // dispatch: the tool and the manual history read share its command ID.
  function clearPermit(outcome = '') {
    clearTimeout(permitTimer);
    permit = null;
    permitOutcome = outcome;
  }
  function expirePermit() {
    if (permit?.expiresAt <= Date.now()) clearPermit(permit.confirmed ? 'expired' : 'unconfirmed');
  }
  function scheduleExpiry() {
    clearTimeout(permitTimer);
    const remaining = permit.expiresAt - Date.now();
    if (remaining <= 0) return expirePermit();
    permitTimer = setTimeout(() => {
      if (!alive() || !permit) return;
      scheduleExpiry();
      sync();
    }, Math.min(remaining, permitWindow));
  }
  function toolRecipient() {
    const checked = choices.filter(p => selected.get(p.id).checked);
    return checked.length === 1 && checked[0].enabled && checked[0].viaPi ? checked[0] : null;
  }
  async function changePermit(cancel) {
    if (!alive() || revoked || flights.has('permit')) return;
    expirePermit();
    let command;
    if (cancel) {
      if (!permit) return sync();
      command = { type: 'revoke', commandId: permit.commandId };
    } else {
      const target = toolRecipient(), draft = draftCommand('delegate');
      if (!canCreatePermit(draft) || !target || !rereadMaterial()) return;
      const commandId = crypto.randomUUID();
      command = { type: 'permit', commandId, members: draft.members };
      permit = { commandId, name: target.name, model: draft.members[0].model };
      permitOutcome = '';
    }
    const current = permit;
    const startedAt = version;
    const keyboard = document.activeElement?.matches('[data-ad]:focus-visible');
    permitVersion++;
    permitChecking = false;
    flights.add('permit');
    alert('');
    try {
      const result = await invoke('act', command);
      if (!alive() || revoked || permit !== current) return;
      if (result?.ok !== true) throw Error(result?.code || 'unconfirmed');
      if (cancel) clearPermit('cancelled');
      else {
        if (result.requestId !== current.commandId || !Number.isSafeInteger(result.expiresAt)
          || result.expiresAt > Date.now() + permitWindow) throw Error('unconfirmed');
        current.expiresAt = result.expiresAt;
        current.confirmed = true;
      }
    } catch (error) {
      const code = codeOf(error);
      if (accessLost(code)) return revokeAccess(code);
      if (!alive() || revoked || permit !== current) return;
      if (!cancel && code === 'stale_parent') {
        clearPermit();
        notice = reason(code);
        void loseHistory(startedAt);
      } else if (cancel && code === 'not_found') {
        clearPermit('missing');
      } else if (!cancel && ['conflict', 'command_conflict'].includes(code)) {
        clearPermit('conflict');
      } else if (!cancel && ['material_changed', 'material_incomplete', 'sensitive_input', 'qualification_required',
        'permission_denied', 'target_unavailable'].includes(code)) {
        clearPermit();
        notice = reason(code);
      } else {
        // A lost reply may still have created a grant. Only offer revocation
        // with our original ID; never display unverified instructions.
        current.expiresAt ??= Date.now() + permitWindow;
        current.confirmed = false;
        current.cancelFailed = cancel;
      }
    } finally {
      flights.delete('permit');
      if (alive() && !revoked) {
        if (permit === current) scheduleExpiry();
        sync();
        if (keyboard && document.activeElement === document.body) {
          const next = root.querySelector('[data-ad=instruction], [data-ad=revoke], [data-ad=permit]:enabled');
          if (next) next.focus({ preventScroll: true });
          else refresh.focus();
        }
      }
    }
  }

  function alreadyRecorded(draft) {
    return draft && recordedCommands.has(keys.get(commandStamp(draft, preview.digest)));
  }
  function blockedByCleanup(draft) {
    return draft?.members.some(({ target }) => items.some(item =>
      item.members.some(m => m.target === target && m.cleanupPending)));
  }
  function canCreatePermit(draft) {
    return known && !loading && !permit && !permitChecking && !permitReadFailed &&
      !flights.has('delegate') && !flights.has('permit') && !!draft && !alreadyRecorded(draft) && !blockedByCleanup(draft);
  }

  function permitPanel() {
    const panel = stack();
    panel.setAttribute('aria-live', 'polite');
    let previous, control, revokeId;
    updatePermit = () => {
      expirePermit();
      const target = permit || branchUnavailable ? null : toolRecipient(), busy = flights.has('permit');
      const disabled = !canCreatePermit(draftCommand('delegate'));
      const state = [target?.id, permit?.commandId, permit?.confirmed, permit?.branchChanged,
        permit?.cancelFailed, permitReadFailed, permitOutcome, busy].join('/');
      if (state === previous) {
        if (control && !permit) control.disabled = disabled;
        return;
      }
      previous = state;
      const nextRevokeId = busy ? null : permit?.commandId;
      const restoreRevoke = nextRevokeId && nextRevokeId === revokeId && document.activeElement === control;
      revokeId = nextRevokeId;
      panel.replaceChildren();
      panel.hidden = !permit && !target && !permitOutcome && !permitReadFailed;
      control = null;
      if (panel.hidden) return;
      if (permitReadFailed) panel.append(warning(t('未能核对 Pi 授权，请刷新重试。',
        'Could not check Pi permission. Refresh to retry.')));
      if (permitOutcome === 'expired') panel.append(warning(t('授权已过期。请刷新记录核对是否已执行。',
        'Permission expired. Refresh history to check for execution.')));
      if (permitOutcome === 'unconfirmed') panel.append(warning(t('授权状态未确认。请刷新记录核对是否已执行。',
        'Permission unconfirmed. Refresh history to check for execution.')));
      if (permitOutcome === 'missing') panel.append(warning(t('未找到可撤销的授权，可能已使用或过期。请刷新记录。',
        'No unused permission found. It may have been used or expired. Refresh history.')));
      if (permitOutcome === 'conflict') panel.append(warning(t('原会话已有请求。请刷新记录，或等已有授权过期后再试。',
        'The original chat already has a request. Refresh history or wait for permission to expire.')));
      if (permitOutcome === 'recorded') panel.append(hint(t('已找到这次请求，请查看本分支记录。', 'Request found in branch history.')));
      if (permitOutcome === 'cancelled') panel.append(hint(t('已撤销未使用的授权，已执行的请求不受影响。',
        'Unused permission revoked. Requests already started are unaffected.')));
      const actions = el('div', 'ad-actions');
      if (permit) {
        panel.append(el('strong', 'ad-name', permit.name + ' · ' + permit.model));
        if (busy) {
          panel.append(hint(permit.expiresAt ? t('正在撤销授权…', 'Revoking permission…') : t('正在授权…', 'Granting permission…')));
          return;
        }
        if (permit.branchChanged) {
          panel.append(warning(t('原分支已变化，请撤销旧授权。', 'The original branch changed. Revoke the old permission.')));
        } else if (permit.confirmed) {
          const time = new Date(permit.expiresAt).toTimeString().slice(0, 8);
          panel.append(hint(t('请在 ' + time + ' 前将以下指令交给原 Pi 会话。授权后修改草稿不会改变本次请求。',
            'Give this instruction to the original Pi chat before ' + time + '. Later edits won’t change this request.')));
          const instruction = el('pre', 'ad-text ad-instruction', t('调用 gui_request_readonly_review 工具，requestId 为 ',
            'Call the gui_request_readonly_review tool with requestId ') + permit.commandId);
          instruction.dataset.ad = 'instruction';
          instruction.tabIndex = 0;
          panel.append(instruction, hint(t('请手动刷新记录，结果需手动带回。撤销仅对未使用的授权生效。',
            'Refresh history and return results manually. Revocation only affects unused permission.')));
        } else panel.append(warning(permit.cancelFailed
          ? t('撤销未确认。请重试撤销并刷新记录。', 'Revocation unconfirmed. Retry revocation and refresh history.')
          : t('授权状态未确认。请先撤销，避免重复授权。', 'Permission unconfirmed. Revoke before trying again.')));
        control = button('revoke', t('撤销授权', 'Revoke permission'), () => void changePermit(true), 'tiny');
      } else if (target) {
        panel.append(hint(t('授权本身不调用模型。5 分钟内，原会话的 Pi 可请求一次审查，只将已选材料和问题发送给 ' + target.name + '。请自行将指令交给原会话，手动刷新记录并带回结果。',
          'Granting permission makes no model call. For 5 minutes, Pi can request one review. Only the selected material and question go to ' + target.name + '. Give the instruction to the original chat, then refresh history and return results manually.')));
        control = button('permit', t('授权 Pi 请求', 'Authorize Pi request'), () => void changePermit(false));
        control.disabled = disabled;
      }
      if (control) {
        actions.append(control);
        panel.append(actions);
        if (restoreRevoke && document.activeElement === document.body) control.focus({ preventScroll: true });
      }
    };
    return panel;
  }

  async function act(key, command, batchId, retryId) {
    const stopping = command.type === 'stop', cleaning = command.type === 'cleanup';
    const one = stopping && command.memberId;
    const fallbackStop = stopping && !one && !known && stoppable.has(command.id);
    // An unrelated history refresh must not strand the last verified Stop.
    // The service checks the live owner, batch identity and revision again.
    if (!alive() || revoked || (!known && !fallbackStop) || (loading && !stopping) || flights.has(key)
      || stopping && confirmedStops.has(command.id)) return;
    const writing = ['delegate', 'followup', 'invite'].includes(command.type);
    if (writing && (!rereadMaterial() || alreadyRecorded(command))) return;
    const startedAt = version;
    const stamp = commandStamp(command, writing ? preview.digest : null);
    // A different window can win the durable cleanup claim. Always use
    // the server's original key and revision after rereading that member.
    if (retryId || !keys.has(stamp)) keys.set(stamp, retryId ?? crypto.randomUUID());
    const commandId = keys.get(stamp);
    if (command.type === 'invite') invitation.requestId = commandId;
    const sent = command.members?.map(m => [m.target, drafts.get(m.target)])
      || (writing ? [[key, drafts.get(key)]] : []);
    const restoreStopFocus = stopping && document.activeElement?.matches('[data-ad="stop"]:focus-visible');
    permitOutcome = '';
    flights.add(key);
    alert('');
    let historyLost = false;
    try {
      const pending = fallbackStop ? invoke('stopActive', { id: command.id, commandId })
        : invoke('act', { ...command, commandId });
      // A slow dispatch can be stopped using its durable ID before it resolves.
      if (writing) {
        awaitingBatch.add(commandId);
        void reload();
      }
      const result = await pending;
      if (!alive() || revoked) return;
      if (fallbackStop) {
        if (!result?.ok || result.id !== command.id) throw Error('unconfirmed');
        notice = label(statuses, 'stop_requested');
        acknowledgeStop(command.id);
        return;
      }
      const item = result?.item;
      if (!result?.ok || !item || (writing ? item.commandId !== commandId : item.id !== (cleaning ? batchId : command.id))) throw Error('unconfirmed');
      const cleaned = cleaning && item.members?.find(m => m.id === command.id);
      const savedOnly = cleaned?.cleanupPending && !cleaned.settlementPending && cleaned.cleanupReason === 'cleanup_unconfirmed';
      if (cleaning && !savedOnly && (cleaned?.cleanupConfirmed !== true || cleaned.cleanupPending)) throw Error('unconfirmed');
      if (one && !item.members.some(m => m.id === one && m.stopRequested)) throw Error('unconfirmed');
      if (stopping && !one && item.stopRequested !== true) throw Error('unconfirmed');
      if (writing) recordedCommands.add(commandId);
      if (command.type === 'invite') acceptInvitation(commandId);
      if (writing && item.status === 'completed') {
        for (const [name, value] of sent) {
          if (drafts.get(name) !== value) continue;
          drafts.delete(name);
          for (const input of root.querySelectorAll('textarea')) if (input.dataset.ad === name) input.value = '';
        }
        keys.delete(stamp);
      }
      if (stopping && !one) acknowledgeStop(command.id);
      const receipt = taskReceipt('delegation', item, { stopConfirmed: confirmedStops.has(item.id) });
      notice = savedOnly ? t('结果已保存，清理状态仍待核对。', 'Result saved. Cleanup remains unconfirmed.')
        : cleaning ? t('已确认清理。', 'Cleanup confirmed.')
        : result.replayed && command.type !== 'deliver' ? t('已查回原回执。', 'Existing receipt retrieved.')
        : command.type === 'deliver' ? receiptStatus(item, receipt) : batchStatus(receipt);
    } catch (error) {
      if (!alive() || revoked) return;
      const code = codeOf(error);
      if (accessLost(code)) return revokeAccess(code);
      if (stopping && !one && !confirmedStops.has(command.id)) failedStops.add(command.id);
      notice = reason(code);
      if (code === 'stale_parent' && !fallbackStop) {
        // A branch read can fail while the exact owner can still stop an
        // active batch or revoke its unused permit.
        historyLost = true;
        void loseHistory(startedAt);
      }
    } finally {
      flights.delete(key);
      awaitingBatch.delete(commandId);
      if (alive() && !revoked) {
        if (stopping) renderHistory();
        if (stopping && branchUnavailable && !historyLost) void readLiveStops();
        sync();
        if (restoreStopFocus && alive() && !revoked && document.activeElement === document.body) {
          (log.querySelector('article[data-batch="' + command.id + '"] [data-ad="stop"]:enabled') || refresh)
            .focus({ preventScroll: true });
        }
        if (!historyLost) void reload();
      }
    }
  }
  function recipient(profile) {
    const state = selected.get(profile.id);
    const block = stack(), row = el('div', 'ad-row');
    const toggle = createSettingsToggle({
      ariaLabel: t('委派给 ', 'Delegate to ') + profile.name, disabled: !profile.enabled,
      checked: state.checked, onChange(next) { state.checked = next; sync(); },
    });
    toggle.element.dataset.ad = 'target-' + profile.id;
    row.append(toggle.element, el('strong', 'ad-name', profile.name));
    block.append(row);
    if (!profile.enabled) {
      const message = profile.id === 'pi' && profile.reason === 'not_installed' ? t('未安装 Pi。', 'Pi is not installed.')
        : profile.available && !profile.models.length ? reason('no_models')
        : ['not_installed', 'not-installed', 'no_models', 'unavailable', 'dedicated_profile_missing',
          'dedicated_auth_missing', 'login_required', 'delegation_disabled', 'unsupported_platform', 'version_mismatch',
          'pi_installation_unverified', 'pi_gateway_unverified',
          'evidence_expired', 'network_consent_required', 'budget', 'storage_unverified'].includes(profile.reason)
          ? reason(profile.reason) : reason('unqualified');
      block.append(warning(message));
      return block;
    }
    const picker = createPicker({
      label: profile.name + t(' 模型', ' model'), field: 'ad-' + profile.id,
      options: profile.models.map(m => ({ value: m.id, label: m.name, title: m.id })),
      value: state.model, className: 'ad-picker', tabBehavior: 'advance',
      onSelect(value) { state.model = value; sync(); },
    });
    row.append(picker.element);
    cleanups.push(() => picker.destroy());
    const question = editor(profile.id, t('给 ', 'Instructions for ') + profile.name + t(' 的任务', ''),
      t('请说明要检查的问题', 'What should this reviewer check?'));
    const modelId = el('code', 'ad-id');
    block.append(modelId, question);
    if (profile.id !== 'codex') block.append(hint(reviewerName(profile.id) + t(' 仅审阅一次，结束后无法续聊。',
      ' reviews once. This session cannot be resumed.')));
    gates.push(() => {
      question.hidden = !state.checked;
      // The shared picker truncates long model IDs on narrow panels.
      modelId.hidden = !state.checked || state.model.length < 24;
      modelId.textContent = state.model;
      picker.setDisabled(!state.checked);
    });
    return block;
  }

  function previewBlock() {
    const block = stack();
    if (!preview) {
      block.append(warning(t('请先在上方选择并预览材料。', 'Select and preview material first.')));
      return block;
    }
    const { included, excluded, truncated, digest, text } = preview;
    const names = included.map(entry => typeof entry === 'string' ? entry : entry?.path || entry?.kind).filter(valid);
    const body = stack();
    body.append(hint(names.join(' · ')), el('code', 'ad-id', digest), el('pre', 'ad-text', text));
    const title = t('选定材料', 'Selected material') + ' · ' + included.length
      + (names[0] ? ' · ' + names[0] : '');
    block.append(fold('preview', title, body, cleanups));
    if (!complete(preview)) block.append(warning(t('材料未核实', 'Material unverified')
      + ' · ' + t('已排除 ', 'Excluded ') + excluded.length + (truncated ? t(' · 已截断', ' · Truncated') : '')));
    return block;
  }

  function historyMember(item, member, projection, hasNext) {
    const section = stack(), row = el('div', 'ad-row');
    const profile = choices.find(p => p.id === projection.driver);
    const name = (member.role ? member.role.name + ' · v' + member.role.version + ' · ' : '') + (profile?.name || projection.driver) + ' · ' + projection.model;
    row.append(el('strong', 'ad-name', name), hint(label(statuses, member.status)));
    section.append(row);
    if (member.stopRequested) section.append(hint(t('已请求停止，迟到的结果不会带回。', 'Stop requested. Late results will stay here.')));
    else if (member.status === 'dispatching' && item.members.length > 1 && !item.stopRequested && !member.cleanupPending) {
      const key = 'stop-member-' + member.id;
      const stop = button('stop-member', t('停止此成员', 'Stop member'), () => void act(key,
        { type: 'stop', id: item.id, revision: item.revision, memberId: member.id }), 'tiny danger ghost');
      row.append(stop);
      historyGates.push(() => { stop.disabled = !known || flights.has(key) || confirmedStops.has(item.id); });
    }
    if (member.cleanupPending) {
      const retryable = member.cleanupRetryable === true;
      const saveOnly = member.settlementPending && !retryable && member.cleanupReason === 'cleanup_unconfirmed';
      const message = saveOnly ? t('结果尚未保存。保存后仍需核对原进程。', 'Result not saved. Check the original process after saving.')
        : member.settlementPending
        ? t('结果尚未保存。重试将补写记录并核对清理状态。', 'Result not saved. Retry to save the record and check cleanup.')
        : member.cleanupReason === 'cleanup_in_progress'
        ? t('正在清理执行环境。', 'Cleaning up the execution environment.')
        : retryable ? t('清理未完成。重试只释放资源，不会重新派发。', 'Cleanup pending. Retrying only releases resources.')
          : t('尚未确认原执行实例已清理，请核对原进程。', 'Cleanup unconfirmed. Check the original process.');
      section.append(warning(message));
      if (retryable || saveOnly) {
        const key = 'cleanup-' + member.id;
        const retry = button(key, saveOnly ? t('保存结果', 'Save result') : t('重试清理', 'Retry cleanup'), () => {
          const request = member.cleanupRequest;
          void act(key, { type: 'cleanup', id: member.id, revision: request ? request.revision : item.revision },
            item.id, request?.commandId);
        }, 'tiny');
        const actions = el('div', 'ad-actions');
        actions.append(retry);
        section.append(actions);
        historyGates.push(() => {
          retry.disabled = loading || !known || flights.has(key);
          retry.setAttribute('aria-busy', String(flights.has(key)));
        });
      }
    }
    if (member.status !== 'completed') {
      if (projection.state === 'stopped') section.append(warning(reason('stopped')));
      else if (member.reason === 'sensitive_input') section.append(warning(t(
        '回复可能含敏感内容，未显示或保存。请核对外发和费用。',
        'The reply may contain sensitive content. It was not shown or saved. Check delivery and charges.')));
      else if (member.reason && !(member.cleanupPending && member.reason === 'cleanup_pending')) section.append(warning(reason(member.reason)));
      return section;
    }
    section.append(el('pre', 'ad-text', member.text));
    if (member.target !== 'codex') {
      const label = reviewerName(member.target);
      section.append(hint(t(label + ' 为一次性审阅。如需再查，请新建委派。',
        'One-time ' + label + ' review. Start a new delegation to check again.')));
      return section;
    }
    const permitted = profile?.enabled && profile.models.some(model => model.id === member.model);
    const matches = complete(preview) && preview.digest === item.materialDigest;
    const locked = hasNext || !projection.canFollowUp || !permitted || !matches;
    if (!locked || drafts.has(member.id)) {
      const body = stack();
      const question = editor(member.id, t('追问 ', 'Ask ') + name, t('只发给这位成员', 'Only this reviewer receives your question'));
      const send = button('followup', t('发送追问', 'Send follow-up'), () => {
        const cmd = draftCommand(member.id);
        if (cmd && !locked) void act(member.id, cmd);
      }, 'tiny');
      const actions = el('div', 'ad-actions');
      actions.append(send);
      body.append(question, hint(t('问题和原材料将外发给该成员，可能产生费用。',
        'Your question and the original material go to this reviewer. Charges may apply.')), actions);
      section.append(fold(member.id, t('追问 ', 'Ask ') + name, body, historyCleanup));
      historyGates.push(() => {
        const draft = draftCommand(member.id);
        send.disabled = locked || loading || flights.has('stop-' + item.id) || flights.has(member.id)
          || !draft || alreadyRecorded(draft);
        send.setAttribute('aria-busy', String(flights.has(member.id)));
      });
    }
    if (hasNext || locked && projection.canFollowUp) {
      section.append(hint(hasNext ? t('已有后续追问，请查看最新回复。', 'See the latest follow-up.')
        : !profile ? t('请先检测委派能力，核对是否可以追问。', 'Check reviewer availability before following up.')
        : !permitted ? t('原驱动或模型不可用。', 'Original driver or model unavailable.')
          : t('追问需重新选择同一份材料。', 'Select the same material to follow up.')));
    }
    return section;
  }

  function stopLabel(id) {
    return failedStops.has(id) ? t('重试停止', 'Retry stop') : t('停止本批', 'Stop batch');
  }

  function renderHistory() {
    if (!log) return;
    const focused = log.contains(document.activeElement) ? document.activeElement : null;
    const selection = focused?.tagName === 'TEXTAREA' ? [focused.selectionStart, focused.selectionEnd] : null;
    const focusKey = focused?.dataset.ad;
    const batchId = focused?.closest('article')?.dataset.batch;
    historyCleanup.splice(0).forEach(fn => fn());
    historyGates = [];
    log.replaceChildren();
    if (!known) {
      if (!readError) log.append(hint(t('正在读取委派记录…', 'Loading delegations…')));
      for (const id of [...stoppable].reverse()) {
        const box = el('article', 'ad-stack'), actions = el('div', 'ad-actions');
        box.dataset.batch = id;
        const key = 'stop-' + id;
        const control = button('stop', stopLabel(id),
          () => void act(key, { type: 'stop', id }), 'tiny danger ghost');
        control.setAttribute('aria-label', control.textContent + ' · ' + id);
        actions.append(control);
        box.append(hint(t('正在运行的委派批次', 'Delegation in progress')),
          el('code', 'ad-id', id), actions);
        historyGates.push(() => {
          control.disabled = flights.has(key);
          control.setAttribute('aria-busy', String(flights.has(key)));
        });
        log.append(box);
      }
    } else if (!items.length) log.append(hint(t('本分支还没有委派。', 'No delegations on this branch.')));
    const continued = new Set(items.map(item => item.previousMemberId));
    for (const item of [...items].reverse()) {
      const box = el('article', 'ad-stack'), head = el('div', 'ad-row');
      box.dataset.batch = item.id;
      const receipt = taskReceipt('delegation', item, { stopConfirmed: confirmedStops.has(item.id) });
      box.dataset.taskState = receipt.state;
      const delivery = confirmedStops.has(item.id) ? 'withheld' : item.receipt.state;
      head.append(el('strong', 'ad-name', (item.previousMemberId ? t('追问', 'Follow-up') : t('委派', 'Delegation'))
        + ' · ' + batchStatus(receipt)), hint(label(receipts, delivery)));
      box.append(head);
      if (receipt.total > 1) {
        const progress = hint(receiptProgress(receipt));
        progress.classList.add('ad-progress');
        box.append(progress);
      }
      item.members.forEach((member, i) => box.append(historyMember(item, member, receipt.members[i], continued.has(member.id))));
      const source = stack();
      source.append(el('code', 'ad-id', [item.id, item.materialDigest, item.receipt.deliveryId,
        ...item.members.map(m => [m.target, m.threadId, m.turnId, m.resultDigest].filter(Boolean).join(' · '))]
        .filter(Boolean).join('\n')));
      box.append(fold(item.id, t('来源与回执', 'Source and receipt'), source, historyCleanup));
      const { canStop: stopping, canReturn: returning, retryReturn: retry } = receipt;
      if (stopping || returning) {
        const type = stopping ? 'stop' : 'deliver', key = type + '-' + item.id;
        const actions = el('div', 'ad-actions');
        const partial = receipt.state === 'partial';
        const title = stopping ? stopLabel(item.id) : retry ? t('重试带回', 'Retry return')
          : partial ? t('带回部分结果', 'Return partial results') : t('带回原会话', 'Return to parent');
        const control = button(type, title,
          () => void act(key, { type, id: item.id, revision: item.revision, ...(returning ? { mode: 'manual' } : {}) }),
          stopping ? 'tiny danger ghost' : 'tiny');
        if (returning) box.append(hint(!first
          ? t('请先检测委派能力，确认当前有权带回。', 'Check reviewers before returning results.')
          : partial ? t('只带回已返回的 ' + receipt.returned + ' 份结果和其余成员的状态，可能产生费用。',
            'Send only the ' + receipt.returned + ' available replies and the other members’ statuses. Charges may apply.')
            : t('将本批已返回的结果发送到父会话，可能产生费用。', 'Send available results to the parent. Charges may apply.')));
        if (retry) box.append(warning(receiptStatus(item, receipt)));
        if (stopping) head.append(control);
        else {
          actions.append(control);
          box.append(actions);
        }
        historyGates.push(() => {
          control.disabled = flights.has(key) || (returning && (loading || !first));
          control.setAttribute('aria-busy', String(flights.has(key)));
        });
      }
      log.append(box);
    }
    if (focused && focusKey && document.activeElement === document.body) {
      const article = [...log.children].find(node => node.dataset.batch === batchId);
      const next = [...(article?.querySelectorAll('[data-ad]') || [])].find(n => n.dataset.ad === focusKey);
      for (const update of historyGates) update();
      if (next && !next.disabled) {
        next.focus({ preventScroll: true });
        if (selection) next.setSelectionRange(...selection);
      } else if (!revoked) refresh.focus({ preventScroll: true });
    }
  }

  function acceptInvitation(commandId) {
    if (invitation?.requestId !== commandId) return;
    const sent = invitation;
    invitation = null;
    sent.accepted();
    renderComposer();
  }
  function invite(draft) {
    if (!alive() || revoked || flights.size || branchUnavailable) return false;
    const current = invitation?.valid();
    if (current && JSON.stringify(invitation.command) !== JSON.stringify(draft.command)) return false;
    // Enter can reopen this draft before the first ledger read sees the
    // accepted request. Keep its identity even if the response was lost.
    invitation = { ...draft, requestId: current ? invitation.requestId : undefined };
    if (recordedCommands.has(invitation.requestId)) acceptInvitation(invitation.requestId);
    renderComposer();
    sync();
    return true;
  }
  function renderInvitation(draft) {
    const { command, targets } = draft;
    const summary = hint(t('确认后将向下列成员外发任务和已核对的材料，可能产生费用。', 'Confirmation sends the task and verified material to these members. Charges may apply.'));
    const cancel = button('cancel-invite', t('取消邀请', 'Cancel invitation'), () => {
      invitation = null;
      renderComposer();
      sync();
    }, 'tiny ghost');
    const confirm = button('invite', t('确认邀请', 'Confirm invitation'), () => {
      if (invitation !== draft || !draft.valid()) return alert(t('草稿、附件或会话已变化，请重新提交。', 'Draft, attachments or conversation changed. Submit again.'));
      if (complete(preview)) void act('invite', command);
    }, 'primary');
    const actions = el('div', 'ad-actions');
    actions.append(cancel, confirm);
    composer.append(summary, hint(reviewLimits(targets.map(item => item.target))));
    for (const item of targets) {
      composer.append(el('strong', 'ad-name', item.title + ' · ' + item.hint));
      if (item.duty) composer.append(hint(item.duty));
    }
    composer.append(el('pre', 'ad-text', command.task), previewBlock(), actions);
    gates.push(() => {
      cancel.disabled = flights.has('invite');
      confirm.disabled = cancel.disabled || !known || loading || !complete(preview) || alreadyRecorded(command);
      confirm.setAttribute('aria-busy', String(cancel.disabled));
      if (complete(preview) && alreadyRecorded(command)) {
        summary.textContent = t('此次邀请已有回执，请查看分支记录。', 'Invitation recorded. Check branch history.');
      }
    });
  }

  function renderComposer() {
    const focused = composer.contains(document.activeElement);
    cleanups.splice(0).forEach(fn => fn());
    gates = [];
    composer.replaceChildren();
    composer.hidden = revoked || branchUnavailable;
    if (!composer.hidden && invitation) renderInvitation(invitation);
    else if (!composer.hidden) {
      if (!first) {
        const unavailable = warning(t('没有已核实的只读驱动，当前只能查看记录。',
          'No verified read-only driver. Records only.'));
        composer.append(unavailable);
        gates.push(() => { unavailable.hidden = !!permit; });
      }
      for (const choice of choices) composer.append(recipient(choice));
      const selection = previewBlock();
      composer.append(selection);
      const actions = el('div', 'ad-actions');
      const send = button('delegate', t('确认委派', 'Confirm delegation'), () => {
        const cmd = draftCommand('delegate');
        if (cmd) void act('delegate', cmd);
      }, 'primary');
      const summary = hint(''), limits = hint('');
      actions.append(send);
      composer.append(limits, summary, actions);
      gates.push(() => {
        selection.hidden = summary.hidden = actions.hidden = !first && !!permit;
        const destinations = choices.filter(p => selected.get(p.id).checked);
        limits.hidden = !destinations.length;
        limits.textContent = limits.hidden ? '' : reviewLimits(destinations.map(p => p.id));
        summary.textContent = destinations.length ? t('任务和选定材料将外发给 ', 'Send instructions and selected material to ')
          + destinations.map(p => p.name).join('、') + t('，可能产生费用。', '. Charges may apply.')
          : first ? t('请选择至少一位成员。', 'Select at least one reviewer.') : '';
        const draft = draftCommand('delegate'), recorded = alreadyRecorded(draft);
        send.disabled = loading || !known || flights.has('delegate') || flights.has('permit') || !draft || recorded || blockedByCleanup(draft);
        if (blockedByCleanup(draft)) summary.textContent = reason('cleanup_pending');
        if (recorded) summary.textContent = t('这次委派已有记录。请核对成员回执，避免重复发送。',
          'This request is already recorded. Check the member receipts before sending again.');
        send.setAttribute('aria-busy', String(flights.has('delegate')));
        if (flights.has('delegate')) summary.textContent = t('正在委派，请在本分支记录中查看或停止。',
          'Dispatching. Check branch history to view or stop the batch.');
      });
    }
    if (focused && document.activeElement === document.body && !revoked) refresh.focus({ preventScroll: true });
  }

  function render() {
    if (!alive()) return;
    root.replaceChildren();
    updatePermit = null;
    const header = el('div', 'ad-row');
    refresh = button('refresh', t('刷新', 'Refresh'), () => {
      notice = '';
      rereadMaterial();
      void reload(true);
    }, 'tiny ghost');
    header.append(el('h3', 'ad-name', t('只读委派', 'Read-only delegation')), refresh);
    message = el('div', 'ad-message');
    message.setAttribute('role', 'status');
    historyError = el('div', 'ad-message');
    historyError.setAttribute('role', 'status');
    composer = el('div', 'ad-composer');
    root.append(header, message, historyError, composer);
    renderComposer();
    if (!revoked) root.append(permitPanel());
    log = stack();
    root.append(el('h3', '', t('本分支记录', 'Branch history')), log);
    renderHistory();
    sync();
  }

  const unsubscribe = onUiLanguageChange(render);
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearPermit();
    clearTimeout(lookupTimer);
    awaitingBatch.clear();
    recordedCommands.clear();
    confirmedStops.clear();
    version++;
    unsubscribe();
    for (const fn of [...historyCleanup, ...cleanups]) fn();
    drafts.clear();
    keys.clear();
    items = [];
    clearLiveStops();
    preview = null;
    root.remove();
    mounted.delete(container);
  }
  const owner = { dispose };
  mounted.set(container, owner);
  render();
  return { dispose, invite, hasInvitation: () => !!invitation, ready: reload(true), refresh: () => reload(true), hasDraft: () => !!invitation || !!permit || [...drafts.values()].some(Boolean),
    // Retain local input only. Rebuild the controls with no history, live
    // stops, permit, command IDs or pending callbacks from the old branch.
    rebind: () => mount(container, { invoke, material, profiles }, {
      selected: structuredClone(selected), drafts: [...drafts],
    }),
    materialChanged() { if (alive() && !revoked) rereadMaterial(false); } };
}
