import { uiText as t, onUiLanguageChange } from './ui-language.js';
import { taskReport } from './agent-teams-comparison.js';
import { actions, button, controls, teamElement as el, field, hint, stack, warning } from './agent-teams-controls.js';
import { origin, reason, showRun } from './agent-teams-view.js';
import { workflowEditor, workflowRun, newTask } from './agent-team-workflow.js';
import { reviewForm, reviewPicker } from './agent-teams-review.js';
import { taskReceipt, receiptProgress, reviewLimits, eligibleReviewer } from './agent-task-receipt.js';

const mounted = new WeakMap();
const newPreset = () => ({ name: '', roles: [newRole()] });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const newRole = () => ({ name: '', profile: '', model: '', thinking: 'default', toolLimit: 0,
  duty: '', output: t('结论、出处与缺口', 'Claim, source and gaps') });

function editor(view, ui, draft, send, redraw) {
  const pane = ui.fold('edit', t('团队预设', 'Team preset') + (draft.version ? ' · v' + draft.version : ''), !view.presets.length);
  const { body } = pane;
  const readOnly = !view.canEdit;
  const conflict = draft.id && draft.version !== view.presets.find(p => p.id === draft.id)?.version;
  if (conflict) body.append(warning(t('已保留旧版草稿。请改名另存，当前版本不受影响。',
    'Older draft retained. Rename it to save a copy. The current version is unchanged.')));
  body.append(hint(view.canManual
    ? t('手工盲审只需填写角色、职责和输出要求。', 'Manual review needs only roles, responsibilities and output formats.')
    : t('仅用选定快照，独立上下文，禁用所有工具。', 'Selected snapshot only. Fresh contexts, no tools.')),
    field(draft, 'name', t('预设名称', 'Preset name'), 64, false, readOnly));
  draft.roles.forEach((role, index) => {
    const part = ui.fold('role-' + index, (index + 1) + ' · ' + (role.name || t('新角色', 'New role')), !role.name);
    const grid = el('div', '', 'at-grid');
    part.body.append(field(role, 'name', t('角色', 'Role'), 64, false, readOnly));
    if (view.review) part.body.append(reviewPicker(ui, view.review.profiles, role, index, readOnly));
    else grid.append(field(role, 'profile', t('Agent 配置引用', 'Agent profile ID'), 160, false, readOnly),
      field(role, 'model', t('模型引用', 'Model ID'), 160, false, readOnly),
      ui.picker('thinking-' + index, t('思考偏好', 'Thinking preference'),
        [{ value: 'default', label: t('跟随配置', 'Profile default') },
          ...['low', 'medium', 'high'].map(value => ({ value, label: value }))],
        role.thinking, value => { role.thinking = value; }, readOnly));
    if (!view.review && view.canManual) {
      const agent = ui.fold('agent-' + index, t('模型委派设置（选填）', 'Model delegation (optional)'));
      agent.body.append(hint(t('配置和模型引用需同时填写，或都留空并使用默认偏好。',
        'Provide both IDs or leave both blank with the default preference.')), grid);
      part.body.append(agent.details);
    } else if (!view.review) part.body.append(grid);
    part.body.append(field(role, 'duty', t('职责', 'Responsibility'), 220, false, readOnly),
      field(role, 'output', t('输出要求', 'Output format'), 180, false, readOnly));
    if (!readOnly && draft.roles.length > 1) part.body.append(actions(button('remove', t('移除角色', 'Remove role'),
      () => {
        draft.roles.splice(index, 1);
        const flow = draft.workflow;
        if (flow) {
          const [removed] = flow.tasks.splice(index, 1);
          if (flow.leader === removed.key) flow.leader = flow.tasks[0].key;
        }
        redraw('add');
      }, 'danger ghost')));
    body.append(part.details);
  });
  if (view.review || draft.workflow) body.append(workflowEditor(draft, ui, readOnly, redraw));
  if (!readOnly) body.append(actions(button('add', t('添加角色', 'Add role'), () => {
    draft.roles.push(newRole());
    if (draft.workflow) draft.workflow.tasks.push(newTask(draft.workflow.tasks));
    redraw('role-' + (draft.roles.length - 1));
  }, 'ghost', draft.roles.length >= 16),
  button('save-preset', conflict ? t('另存预设', 'Save a copy') : t('保存预设', 'Save preset'), node => send(node,
    { type: 'savePreset', presetId: conflict ? undefined : draft.id, name: draft.name, roles: draft.roles,
      ...(draft.workflow !== undefined && { workflow: draft.workflow }) }))));
  return pane.details;
}

// One mount per host-authorized task. Replacing the owner disposes its drafts,
// pickers and pending paints. Closing a view never cancels a delegation.
export function mountAgentTeams(container, { read, act, material } = {}) {
  mounted.get(container)?.dispose();
  const root = el('section', '', 'agent-teams');
  const heading = el('h3');
  const refreshButton = button('refresh', '', () => refresh(), 'ghost tiny');
  const header = el('div', '', 'at-header');
  const status = el('div', '', 'at-hint');
  status.setAttribute('role', 'status');
  const content = stack();
  header.append(heading, refreshButton);
  root.append(header, status, content);
  container.append(root);
  const drafts = new Map(), notesByScope = new Map();
  let notes = new Map();
  const unconfirmed = new Set();
  const manualTopic = { issue: '', excerpt: '' };
  const reviewTopics = new Map();
  let reviewTopic;
  const topic = { issue: '', maxTokens: 12000, minutes: 10 };
  let selected, view, disposed = false, busy = false, cleanup = [], generation = 0;
  const clear = () => { cleanup.splice(0).forEach(fn => fn()); };

  function notice(message, error = false) {
    status.hidden = !message;
    status.className = error ? 'at-error' : 'at-hint';
    status.setAttribute('role', error ? 'alert' : 'status');
    status.textContent = message;
  }

  function automatic(ui, preset, draft) {
    if (reviewTopic.pending) {
      const row = stack();
      row.append(warning(t('派发回执待核对。请刷新记录，勿重复发送。', 'Dispatch unconfirmed. Refresh before sending again.')),
        el('code', reviewTopic.pending.commandId));
      return row;
    }
    if (preset.roles.some(role => role.toolLimit !== 0)) return warning(reason('unqualified'));
    const form = reviewForm({ ui, preset, draft, review: view.review, material, topic: reviewTopic, send });
    const preview = form.querySelector('[data-team=preview-review]');
    if (!preview) return form;
    const targets = preset.roles.map(role => role.profile);
    const limits = hint(reviewLimits(targets));
    limits.classList.add('at-limits');
    preview.parentElement.before(limits);
    // The confirmation lives in reviewForm. Cancelling only drops that
    // render and its checkbox, never the draft, material or an active run.
    preview.addEventListener('click', () => {
      const confirm = form.querySelector('[data-team=send-review]');
      if (!confirm) return;
      confirm.after(button('cancel-review', t('取消派发', 'Cancel send'), () => {
        if (!busy) redraw('preview-review');
      }, 'ghost'));
    });
    return form;
  }

  function compose(ui) {
    const pane = ui.fold('compose', t('发起独立盲审', 'Start a blind review'), !view.runs.length);
    const { body } = pane;
    const preset = view.presets.find(p => p.id === selected);
    const cap = view.capability;
    const options = view.presets.map(p => ({ value: p.id, label: p.name + ' · v' + p.version }));
    if (view.canEdit) options.push({ value: '', label: t('新建预设', 'New preset') });
    if (view.review && !view.review.profiles.length) body.append(hint(t(
      '暂无已获授权的只读模型，可继续手工盲审。', 'No authorized read-only models. Manual review is available.')));
    else if (view.reason && view.canManual && !view.review) body.append(hint(reason(view.reason)));
    if (options.length) body.append(ui.picker('preset', t('选择预设', 'Preset'), options, selected, value => {
      selected = value;
      queueMicrotask(() => redraw('preset'));
    }));
    else body.append(hint(t('没有可用的预设。', 'No presets available.')));
    if (!drafts.has(selected)) drafts.set(selected, preset ? structuredClone(preset) : newPreset());
    const draft = drafts.get(selected);
    const profiles = view.review?.profiles || [];
    const pi = profiles.find(p => p.id === 'pi');
    const codex = profiles.find(p => p.id === 'codex' && pi?.model === 'magpie/' + p.model)
      || profiles.find(p => p.id === 'codex');
    if (!preset && view.canEdit && pi && codex) {
      const empty = () => !draft.workflow && !draft.name && draft.roles.length === 1 && JSON.stringify(draft.roles[0]) === JSON.stringify(newRole());
      const starter = button('pair', t('填入 Pi + Codex 分工', 'Set up Pi + Codex'), () => {
        if (!empty()) return;
        draft.name = 'Pi + Codex';
        draft.roles = [pi, codex].map(({ id, model }, i) => ({
          ...newRole(), profile: id, model, name: i ? 'Codex' : 'Pi',
          duty: i ? t('独立检查反例和遗漏。', 'Check for counterexamples and omissions.')
            : t('核对主张与原始材料。', 'Check the claim against the source.'),
        }));
        redraw('name');
      }, 'tiny', !empty());
      body.append(actions(starter));
      body.addEventListener('input', () => { starter.disabled = !empty(); });
    }
    const selection = view.teamSelection;
    const forPreset = (type, label, target) => button(type, label, node => send(node, {
      type, presetId: target.id, presetVersion: target.version,
    }), 'tiny ghost');
    if (selection?.bound) {
      const { preset: bound, available } = selection.bound;
      body.append(hint(t('本会话已绑定 ', 'Bound to ') + bound.name + ' · v' + bound.version),
        hint(bound.roles.map(role => role.name).join(' · ')));
      if (!available) body.append(warning(t('绑定已失效，请解绑后重新核对。', 'Binding expired. Unbind and review again.')));
      if (view.canEdit) body.append(actions(forPreset('unbindTeam', t('解除绑定', 'Unbind'), bound)));
    } else if (selection?.enabled && preset && view.canEdit && selection.choices.some(p => p.id === preset.id && p.version === preset.version)) {
      body.append(actions(forPreset('bindTeam', t('绑定到本会话', 'Bind to this chat'), preset)));
    }
    if (options.length) body.append(editor(view, ui, draft, send, redraw));
    if (!view.canEdit && options.length) body.append(hint(t('预设只读。', 'Presets are read-only.')));
    if (!preset) return pane.details;
    if (view.canEdit && same(draft, preset)) {
      const deletion = ui.fold('remove-options', t('删除预设', 'Delete preset'));
      deletion.body.append(warning(t('已保存的审阅历史将保留。使用该版本的绑定将失效。', 'Saved reviews remain. This version will become unavailable to bound chats.')),
        actions(forPreset('removePreset', t('确认删除预设', 'Confirm deletion'), preset)));
      body.append(deletion.details);
    }
    if (view.review?.profiles.length && typeof material === 'function' && typeof act === 'function' && view.scopeKey) {
      body.append(automatic(ui, preset, draft));
    }
    if (preset.workflow) return pane.details;
    if (view.canManual) {
      body.append(hint(t('按已保存的角色顺序录入 · ', 'Enter in saved role order · ')
        + preset.roles.map(r => r.name).join(' · ')),
      field(manualTopic, 'issue', t('待核对的事实主张', 'Claim to verify'), 360),
      field(manualTopic, 'excerpt', t('本轮固定材料摘录（自填）', 'Fixed excerpt for this round (user-entered)'), 1200),
      hint(t('仅保存到本地，不外发、不调用模型，也不执行预算。请勿输入敏感信息。',
        'Saved locally. No external sharing, model calls or budget enforcement. Omit sensitive details.')),
      actions(button('start-manual', t('创建手工盲审', 'Start manual review'), node => send(node, {
        type: 'startManual', presetId: preset.id, issue: manualTopic.issue, excerpt: manualTopic.excerpt,
      }), 'primary')));
      if (!cap) return pane.details;
    }
    const missing = cap ? preset.roles.filter(r => !cap.profiles.some(p => p.id === r.profile && p.model === r.model)) : [];
    body.append(hint(t('按已保存的分工并行只读', 'Read-only, using saved roles') + ' · '
      + preset.roles.map(r => r.model ? r.name + ' / ' + r.model : r.name).join(' · ')));
    if (missing.length) body.append(warning(reason('unavailable') + ' ' + missing.map(m => m.name).join(' · ')));
    if (cap) {
      const material = ui.fold('snapshot', [origin(cap.mode), cap.material.id, cap.material.digest.slice(0, 12)].join(' · '));
      material.body.append(el('code', cap.material.digest));
      body.append(material.details);
    }
    const budget = el('div', '', 'at-grid');
    budget.append(field(topic, 'maxTokens', t('Token 总上限', 'Token limit'), 1_000_000, true),
      field(topic, 'minutes', t('时限（分钟）', 'Minutes'), 60, true));
    const claim = field(topic, 'issue', t('委派核对的事实主张', 'Claim for delegated review'), 360);
    if (view.canManual) claim.querySelector('input').dataset.team = 'delegated-issue';
    body.append(claim);
    body.append(budget,
      actions(button('start', t('开始盲审', 'Start review'), node => send(node, {
        type: 'start', presetId: preset.id, issue: topic.issue, maxTokens: topic.maxTokens,
        durationMs: topic.minutes * 60000, materialDigest: cap.material.digest, mode: cap.mode,
      }), view.canManual ? '' : 'primary', !cap || missing.length > 0 || typeof act !== 'function')));
    return pane.details;
  }

  function prepareRetry(run, roles) {
    if (busy || disposed || !view?.canEdit || !view.runs.includes(run)) return;
    if (reviewTopic.issue || (drafts.has('') && !same(drafts.get(''), newPreset()))) {
      notice(t('请先处理未保存的预设或审阅主张。', 'Finish the unsaved preset or review claim first.'), true);
      return;
    }
    const snapshot = material();
    if (!snapshot || snapshot.digest !== run.material.digest || snapshot.truncated !== false ||
        !snapshot.included?.length || snapshot.excluded?.length !== 0 || !snapshot.text) {
      notice(t('请重新附加原轮次的完整材料，再准备重试。', 'Attach the same complete material before preparing a retry.'), true);
      return;
    }
    // startReview accepts a saved preset only. Never mutate the original,
    // copy another role's answer, or submit from the retry button.
    const name = t('补审', 'Retry') + ' · ' + run.id.slice(0, 8);
    selected = '';
    drafts.set(selected, { name, roles: structuredClone(roles) });
    reviewTopic.issue = run.issue;
    redraw();
    for (const key of ['compose', 'edit']) {
      const summary = content.querySelector('[data-team=' + key + ']');
      if (!summary.parentElement.open) summary.click();
    }
    const input = content.querySelector('[data-team=name]');
    input.focus();
    input.scrollIntoView?.({ block: 'nearest' });
    notice(t('已填入未派发的角色。保存新预设后，请重新核对主张、材料和费用。原轮次保留。',
      'Unsent roles filled in. Save the new preset and check the claim, material and charges again. The original review is preserved.'));
  }

  function stopButton(commandId, scopeKey) {
    const stamp = generation;
    return button('stop-review', t('停止本轮审阅', 'Stop this review'), async node => {
      if (disposed || stamp !== generation || scopeKey !== view?.scopeKey) return;
      const relevant = () => node.isConnected && !disposed && stamp === generation && view?.scopeKey === scopeKey;
      node.disabled = true;
      try {
        const result = await act({ type: 'stopReview', commandId, scopeKey });
        if (!relevant()) return;
        const run = result?.scopeKey === scopeKey && result.runs?.find(r => r.commandId === commandId);
        const stopped = result?.scopeKey === scopeKey && result.commandId === commandId && result.stopRequested === true;
        if (!stopped && !run?.stopRequested && !run?.sealed) throw Error('unconfirmed');
        notice(t('已请求停止。请等候本机清理，已产生的费用可能保留。',
          'Stop requested. Waiting for local cleanup. Charges may still apply.'));
        if (!busy) await refresh();
      } catch {
        if (!relevant()) return;
        notice(t('停止未确认，请重试或刷新本轮记录。', 'Stop unconfirmed. Retry or refresh this review.'), true);
        node.disabled = false;
      }
    }, 'ghost tiny');
  }

  function cleanupButton(commandId, memberId, title) {
    return button('retry-cleanup', t('重试清理 · ', 'Retry cleanup · ') + title,
      node => send(node, { type: 'cleanupReview', commandId, memberId }), 'tiny');
  }

  // The control endpoint confirms just one release. It cannot refresh a
  // private task. Keep only controller identifiers until a verified read.
  function controlView(cleaned) {
    const runs = view.runs.filter(run => run.mode === 'review' && (run.canStop || run.cleanup?.length))
      .map(run => ({ mode: 'review', commandId: run.commandId, canStop: run.canStop,
        cleanup: (run.cleanup || []).filter(id => id !== cleaned) }));
    return { controlsOnly: true, scopeKey: view.scopeKey, revision: view.revision, runs, presets: [] };
  }

  function pauseButton(command, scopeKey, stamp) {
    const current = () => !disposed && generation === stamp && reviewTopic?.pending === command && view?.scopeKey === scopeKey;
    return button('pause-active', t('暂停新派发', 'Pause dispatch'), async node => {
      if (!current()) return;
      node.disabled = true;
      try {
        const snapshot = await read();
        if (!current()) return;
        const run = snapshot.scopeKey === scopeKey && matchReview(snapshot, command);
        if (!run?.coordination || run.coordination.state !== 'running') throw Error('conflict');
        await act({ type: 'pauseTeam', runId: run.id, generation: run.coordination.generation,
          commandId: crypto.randomUUID(), revision: snapshot.revision, scopeKey });
        if (current()) notice(t('已暂停新派发，等待在途任务结束。', 'Paused new dispatches. Waiting for active tasks.'));
      } catch {
        if (current()) {
          node.disabled = false;
          notice(t('暂停未确认，请核对最新进度。', 'Pause unconfirmed. Check progress.'), true);
        }
      }
    }, 'ghost tiny');
  }

  function renderRun(run, ui) {
    if (unconfirmed.has(run.id)) return warning(t('封存结果待核对，刷新后再继续。', 'Seal unconfirmed. Refresh before continuing.'));
    if (!notes.has(run.id)) notes.set(run.id, {});
    const body = showRun(run, view, ui, send, notes.get(run.id));
    if (run.mode === 'manual') return body;
    if (run.mode === 'review' && typeof act === 'function') {
      if (run.canStop) body.append(actions(stopButton(run.commandId, view.scopeKey)));
      if (run.stopRequested) body.append(hint(t('已请求停止，等待清理。', 'Stop requested. Waiting for cleanup.')));
      for (const [i, member] of run.members.entries()) {
        if (!run.cleanup?.includes(member.commandId)) continue;
        const title = run.preset.roles[i].name;
        body.append(actions(cleanupButton(run.commandId, member.commandId, title)));
      }
    }
    if (run.coordination) {
      body.prepend(workflowRun({ run, view, ui, send, material, pending: !!reviewTopic.pending }));
      return body;
    }
    const receipt = taskReceipt('team', run);
    body.dataset.taskState = receipt.state;
    const roles = receipt.retryRoles;
    if (roles.length && view.canEdit && !reviewTopic.pending && typeof material === 'function'
      && roles.every(role => eligibleReviewer(role, view.review))) {
      const retry = button('retry-unsent', t('准备重试未派发角色', 'Prepare retry for unsent roles'),
        () => prepareRetry(run, roles), 'tiny');
      const controls = actions(retry);
      controls.classList.add('at-retry');
      controls.prepend(hint(roles.map(role => role.name).join(' · ')));
      body.append(controls);
    }
    return body;
  }

  function redraw(focus, reset = false) {
    if (disposed) return;
    heading.textContent = t('团队研究', 'Team research');
    refreshButton.textContent = t('刷新', 'Refresh');
    if (!view) return;
    if (content.contains(status)) root.insertBefore(status, content);
    const keyFor = n => (n.closest('[data-run-id]')?.dataset.runId || '') + '/' + n.dataset.team;
    const open = reset ? [] : [...content.querySelectorAll('details[open] > summary')].map(keyFor);
    clear();
    content.replaceChildren();
    if (view.controlsOnly) {
      content.append(hint(t('刷新后查看审阅记录。清理操作不重新派发任务。',
        'Refresh to see review records. Cleanup does not resend a task.')));
      for (const run of view.runs) {
        if (run.canStop) content.append(actions(stopButton(run.commandId, view.scopeKey)));
        for (const id of run.cleanup) content.append(actions(cleanupButton(run.commandId, id, id.slice(0, 8))));
      }
      return;
    }
    const ui = controls(cleanup);
    if (view.reason && !view.canManual) content.append(warning(reason(view.reason)));
    if (!view.runs.length) content.append(hint(t('本任务还没有独立意见。', 'No reviews yet for this task.')));
    const runs = [...view.runs].reverse();
    const render = run => renderRun(run, ui);
    if (runs.length) content.append(render(runs[0]));
    if (runs.length > 1) {
      const older = ui.fold('older', t('历史轮次', 'Previous reviews') + ' · ' + (runs.length - 1));
      for (const run of runs.slice(1)) {
        const progress = run.mode === 'review' ? ' · ' + receiptProgress(taskReceipt('team', run))
          : run.sealed ? '' : t(' · 待完成', ' · Pending');
        const row = ui.fold('run-' + run.id, run.issue + ' · ' + run.material.id + progress);
        row.details.addEventListener('toggle', () => {
          if (!disposed && row.details.isConnected && row.details.open && !row.body.childElementCount) row.body.append(render(run));
        });
        if (open.includes('/run-' + run.id)) row.body.append(render(run));
        older.body.append(row.details);
      }
      content.append(older.details);
    }
    content.append(compose(ui));
    if (view.manualReport) content.append(taskReport(view.manualReport, ui));
    if (view.records.length) {
      const history = ui.fold('history', t('项目研究记录', 'Project decisions') + ' · ' + view.records.length);
      for (const r of [...view.records].reverse()) {
        const prior = view.records.find(record => record.id === r.priorId);
        const row = ui.fold('decision-' + r.id, origin(r.mode) + ' · ' + r.summary);
        row.body.append(hint([r.material.id, r.runId ? t('本任务', 'This task') : t('项目共享', 'Project-wide'),
          t('缺口 ', 'Gaps ') + r.gaps, new Date(r.createdAt).toLocaleString()].join(' · ')),
          el('code', r.material.digest), el('div', r.dissent), hint(t('重审条件 · ', 'Revisit · ') + r.revisit));
        if (r.runId) row.body.append(actions(button('source-' + r.id, t('查看本轮意见', 'View source opinions'), () => {
          const target = [...content.querySelectorAll('summary')].find(n => n.dataset.team === 'run-' + r.runId);
          const older = content.querySelector('[data-team=older]');
          for (const item of target ? [older, target] : []) if (!item.parentElement.open) item.click();
          const focus = target || content.querySelector('[data-team=opinions]');
          focus?.focus();
          focus?.scrollIntoView?.({ block: 'center' });
        }, 'ghost tiny')));
        if (prior) row.body.append(hint(t('引用 · ', 'Prior · ') + prior.summary));
        history.body.append(row.details);
      }
      content.append(history.details);
    }
    for (const summary of content.querySelectorAll('summary')) {
      if (open.includes(keyFor(summary))) {
        summary.parentElement.open = true;
        summary.nextElementSibling.hidden = false;
        summary.setAttribute('aria-expanded', 'true');
      }
    }
    if (focus) {
      const target = [...content.querySelectorAll('[data-team], [data-field]')].find(n =>
        n.dataset.team === focus || n.dataset.field === 'team-' + focus);
      (target || refreshButton).focus({ preventScroll: true });
      if (focus.startsWith('verdict-')) (target || refreshButton).scrollIntoView?.({ block: 'nearest' });
    }
  }

  function matchReview(next, command, includePrior = false) {
    return next.runs.find(run => run.mode === 'review' && (run.commandId === command.commandId ||
      includePrior && run.coordination?.batches?.some(batch => batch.commandId === command.commandId))
      && run.preset.id === command.presetId && run.preset.version === command.presetVersion
      && run.material.digest === command.materialDigest && run.issue === command.issue);
  }

  async function request(node, command) {
    if (disposed || busy) return;
    if (['removePreset', 'bindTeam'].includes(command?.type) &&
        !same(drafts.get(selected), view.presets.find(p => p.id === command.presetId))) {
      notice(t('请先处理未保存的编辑。', 'Resolve unsaved changes first.'), true);
      return;
    }
    const stamp = generation;
    const reviewing = command?.type === 'startReview';
    let stop, pause;
    if (reviewing && (reviewTopic.pending || !view.scopeKey)) return;
    busy = true;
    const focused = root.contains(document.activeElement);
    const mayRestore = () => focused && (document.activeElement === document.body || root.contains(document.activeElement));
    root.insertBefore(status, content);
    node.setAttribute('aria-busy', 'true');
    content.inert = true;
    refreshButton.disabled = true;
    notice(command ? t('等待确认…', 'Awaiting confirmation…') : t('正在读取…', 'Loading…'));
    try {
      if (reviewing) {
        reviewTopic.pending = command;
        stop = stopButton(command.commandId, view.scopeKey);
        header.append(stop);
        if (view.presets.find(p => p.id === command.presetId)?.workflow) {
          pause = pauseButton(command, view.scopeKey, stamp);
          header.append(pause);
        }
        node.parentElement.querySelector('[data-team=cancel-review]')?.remove();
        notice(t('正在独立核对，全部结束后显示首答。关闭面板不会停止审阅。',
          'Reviewing independently. Results appear together. Closing the panel does not stop the review.'));
        status.scrollIntoView?.({ block: 'nearest' });
      }
      let next;
      try {
        next = command ? await act(structuredClone({ ...command, revision: view.revision,
          ...(view.scopeKey ? { scopeKey: view.scopeKey } : {}) })) : await read();
        if (disposed || stamp !== generation) return;
        if (command?.type === 'cleanupReview' && next?.cleaned === command.memberId &&
          next.commandId === command.commandId && next.scopeKey === view.scopeKey) {
          view = controlView(command.memberId);
          redraw();
          notice(t('本机清理已确认。', 'Local cleanup confirmed.'));
          if (mayRestore()) refreshButton.focus({ preventScroll: true });
          return;
        }
      } catch (error) {
        if (disposed || stamp !== generation) return;
        if (!reviewing || error?.accepted === false) {
          if (reviewing) delete reviewTopic.pending;
          throw error;
        }
        if (['denied', 'permission_denied', 'stale_workspace', 'stale_parent', 'stale_runtime', 'scope_changed']
          .includes(error?.code)) throw error;
        // A lost acknowledgement is not evidence of non-delivery. Read once
        // under the same binding, never call act again or use the latest run.
        next = await read();
      }
      if (disposed || stamp !== generation) return;
      if (!Number.isSafeInteger(next?.revision) || !Array.isArray(next.presets)
        || !Array.isArray(next.runs) || !Array.isArray(next.records)) throw Error();
      if (view?.scopeKey && view.scopeKey !== next.scopeKey) throw Object.assign(Error(), { code: 'stale_parent' });
      unconfirmed.clear();
      // Keep local edits when a different client changes a preset. Never rebase
      // a dirty draft silently onto somebody else's revision.
      for (const old of view?.presets ?? []) {
        if (same(drafts.get(old.id), old)) drafts.delete(old.id);
      }
      view = typeof act === 'function' ? next : { ...next, canEdit: false, canRecord: false, canManual: false,
        capability: null, review: null, reason: 'read_only', runs: next.runs.map(run => ({ ...run, blocked: 'closed' })) };
      // A different branch has no authority to reconcile another task's
      // private answers. Only its own fresh roles can retire those drafts.
      reviewTopic = reviewTopics.get(view.scopeKey) ?? { issue: '' };
      reviewTopics.set(view.scopeKey, reviewTopic);
      const pending = reviewTopic.pending;
      const matching = pending && matchReview(view, pending, true);
      if (matching && (matching.commandId !== pending.commandId || matching.sealed ||
          matching.coordination?.canResume || matching.coordination?.canRework)) {
        if (reviewTopic.issue.trim() === pending.issue) reviewTopic.issue = '';
        delete reviewTopic.pending;
      }
      notes = notesByScope.get(view.scopeKey) ?? new Map();
      notesByScope.set(view.scopeKey, notes);
      // Never carry a submitted or stale draft into another role, including
      // after a lost response and a later refresh from another window.
      for (const [id, draft] of notes) {
        const run = view.runs.find(r => r.id === id);
        if (draft.answer && (!view.canManual || run?.members[draft.answer.index]?.status !== 'pending')) {
          delete draft.answer;
        }
        if (!view.canManual || run?.followup || run?.recordId) delete draft.replies;
        if (!view.canManual || run?.comparison) delete draft.comparison;
        if (run?.recordId) for (const key of ['summary', 'dissent', 'revisit', 'priorId']) delete draft[key];
      }
      if (command?.type === 'removePreset') {
        drafts.delete(command.presetId);
        selected = undefined;
      }
      if (command?.type === 'savePreset') {
        drafts.delete(selected);
        selected = view.presets.find(p => p.name === command.name.trim())?.id;
      }
      if (selected === undefined) selected = view.presets[0]?.id ?? '';
      content.inert = false;
      refreshButton.disabled = false;
      const started = command?.type === 'startManual';
      if (started) manualTopic.issue = manualTopic.excerpt = '';
      const manualId = started ? view.runs.at(-1)?.id : command?.type === 'submitManual' ? command.runId : null;
      const focus = manualId ? 'verdict-' + manualId : command?.type === 'savePreset' ? 'preset' : 'refresh';
      redraw(mayRestore() ? focus : null, started || ['start', 'startReview'].includes(command?.type));
      if (command?.type === 'startReview' && mayRestore()) header.scrollIntoView?.({ block: 'nearest' });
      const saved = { removePreset: t('预设已删除。', 'Preset deleted.'), savePreset: t('预设已保存。', 'Preset saved.'), record: t('研究结论已收录。', 'Decision recorded.'),
        challengeManual: t('已记录回应，本轮质疑结束。', 'Reply recorded. Challenge closed.'),
        compareManual: t('对照已保存。', 'Comparison saved.') };
      if (reviewTopic.pending) notice(t('审阅回执待核对。请刷新记录，勿重复发送。',
        'Review unconfirmed. Refresh to check. Do not resend.'), true);
      else notice(saved[command?.type] || '');
    } catch (error) {
      if (disposed || stamp !== generation) return;
      if (error?.code === 'stale_parent' && view?.runs.some(run => run.canStop || run.cleanup?.length)) {
        view = controlView();
        redraw();
      } else if (['denied', 'permission_denied', 'stale_workspace', 'stale_parent', 'stale_runtime', 'scope_changed'].includes(error?.code)) {
        view = null;
        clear();
        content.replaceChildren();
        if (error.code !== 'stale_parent') {
          selected = undefined;
          reviewTopics.clear();
          topic.issue = manualTopic.issue = manualTopic.excerpt = '';
          drafts.clear();
          notesByScope.clear();
        }
        notes = new Map();
        unconfirmed.clear();
      } else if (command?.type === 'startReview') {
        redraw();
      } else if (command?.type === 'submitManual' && !['invalid', 'unmatched', 'capacity'].includes(error?.code)) {
        // Until the next authoritative read, keep the draft private in memory.
        unconfirmed.add(command.runId);
        redraw();
      }
      if (command && content.contains(node)) node.parentElement.after(status);
      notice(command?.type === 'compareManual' && error?.code === 'budget'
        ? t('请核对各组耗时、用量和共同上限。', 'Check elapsed time, usage and common limits for each arm.')
        : reason(error?.code), true);
      if (mayRestore()) {
        content.inert = false;
        if (['submitManual', 'challengeManual'].includes(command?.type) && ['invalid', 'unmatched'].includes(error?.code)) {
          const key = error.code === 'unmatched' ? 'quote' : command.claim?.trim() && !command.evidenceRef?.trim() ? 'evidenceRef' : 'claim';
          node.closest('.at-stack')?.querySelector('[data-team="' + key + '"]')?.focus({ preventScroll: true });
        }
        status.scrollIntoView?.({ block: 'nearest' });
      }
    } finally {
      stop?.remove();
      pause?.remove();
      if (stamp === generation) {
        busy = false;
        content.inert = false;
        node.removeAttribute('aria-busy');
        refreshButton.disabled = false;
      }
    }
  }
  function send(node, command) { return request(node, command); }
  function refresh() { return request(refreshButton); }
  function rebind() {
    if (disposed) return;
    generation++;
    header.querySelector('[data-team=stop-review]')?.remove();
    header.querySelector('[data-team=pause-active]')?.remove();
    busy = false;
    for (const old of view?.presets ?? []) {
      if (same(drafts.get(old.id), old)) drafts.delete(old.id);
    }
    view = null;
    clear();
    content.replaceChildren();
    return refresh();
  }
  function materialChanged() {
    if (!disposed && view && content.querySelector('[data-team=approve-review]')) redraw();
  }
  const unsubscribe = onUiLanguageChange(() => redraw());
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    clear();
    drafts.clear();
    notesByScope.clear();
    reviewTopics.clear();
    root.remove();
    mounted.delete(container);
  }
  function hasDraft() {
    if (manualTopic.issue || manualTopic.excerpt || topic.issue ||
      [...reviewTopics.values()].some(value => value.issue || value.pending)) return true;
    for (const [id, draft] of drafts) {
      const saved = id ? view?.presets.find(p => p.id === id) : newPreset();
      if (!same(draft, saved)) return true;
    }
    const edited = value => value && typeof value === 'object'
      ? Object.entries(value).some(([key, child]) => !['index', 'pair'].includes(key) &&
        !(['verdict', 'outcome'].includes(key) && child === 'unknown') && edited(child))
      : value === 0 || Boolean(value);
    return [...notesByScope.values()].some(group => [...group.values()].some(edited));
  }
  const owner = { refresh, rebind, dispose, hasDraft, materialChanged };
  mounted.set(container, owner);
  redraw();
  const ready = refresh();
  return { ...owner, ready };
}
