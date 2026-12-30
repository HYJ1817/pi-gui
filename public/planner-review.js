import { resourceEl as el } from './ui/resource-dom.js';
import { sendJSON } from './api.js';

export function versionedAction(planId, action, conversationId, header, version, extraHeaders = {}) {
  return sendJSON('/api/plans/' + encodeURIComponent(planId) + '/' + action, {
    headers: { ...extraHeaders, [header]: version, ...(conversationId ? { 'X-Pi-Gui-Planner-Conversation': conversationId } : {}) },
    applicationScoped: Boolean(conversationId),
  });
}

export function downstream(plan, id) {
  const affected = new Set([id]);
  for (const key of affected) {
    for (const t of plan.tasks) if (t.dependsOn?.includes(key)) affected.add(t.id);
  }
  return plan.tasks.filter(t => t.id !== id && affected.has(t.id)).map(t => t.title || t.id);
}

export function verificationWarning(a) {
  if (a.verificationResult?.needsConfirmation) return '上次命令可能已执行。请核对进程是否已结束及工作区变化，再决定是否重试。';
  if (a.verificationUnconfirmed) return '验证结果待核对，请检查存储并重启后核对本机执行结果。';
  const v = a.verificationResult;
  if (!v || v.status === 'running') return '';
  if (v.source !== 'local-shell' || !v.resultVersion || v.resultVersion !== a.resultVersion) return '验证来源或对应结果未核实';
  if (!a.resultTree || !v.beforeTree || !v.afterTree) return '验证时的工作区版本未核实';
  if (v.beforeTree !== a.resultTree) return '验证运行在其他工作区版本';
  if (v.beforeTree !== v.afterTree) return '验证期间工作区发生变化';
  return '';
}

export function evidenceLabel(a) {
  const tree = a.resultTree?.slice?.(0, 12);
  const v = a.verificationResult;
  return ['执行者 ' + (a.agent || '未知'), '结果版本 ' + (tree || '未知'),
    v?.source === 'local-shell' ? '本机命令 · ' + (v.beforeTree?.slice(0, 12) || '版本未知') : '',
    a.revisionSource ? '按第 ' + a.revisionSource.attempt + ' 次意见修改' : ''].filter(Boolean).join(' · ');
}

export function revisionText(task, attempt, human) {
  const notes = [];
  if (human.status === 'needs_changes' && human.note) notes.push(human.note);
  for (const o of attempt.opinions || []) {
    if (o.status === 'needs_changes') notes.push(o.source + '\n' + o.note);
  }
  return [task.description, '第 ' + attempt.attempt + ' 次审阅意见', ...notes].filter(Boolean).join('\n\n');
}

// Keep the other opinion out of the entry form. Sources are manually
// attributed and do not imply an authenticated connection to any provider.
export function opinionPanel({ attempt, draft, reason, btn, open, cancel, save, change, refresh }) {
  const rows = attempt.opinions || [];
  const wrap = el('div', 'planner-rv planner-opinions');
  const line = el('div', 'planner-rv-view');
  line.append(el('span', 'planner-lbl', '独立复核'));
  wrap.append(line);
  if (attempt.opinionsUnconfirmed) {
    line.append(el('span', 'planner-rv-msg err', '复核记录与结果版本不符，请核对原始计划。'));
  } else {
    line.append(el('span', 'planner-rv-hint', '手动录入 ' + rows.length + '/2 · 不替代人工验收'));
  }
  if (!draft) {
    if (rows.length < 2 && !reason) line.append(btn('录入独立结论', 'tiny planner-opinion-new', open));
    if (rows.length) {
      const history = el('details', 'planner-opinion-history');
      history.open = rows.length === 2;
      history.append(el('summary', '', '查看来源与结论'));
      for (const o of rows) {
        history.append(el('div', 'planner-rv-note', o.source + ' · ' +
          (o.status === 'agree' ? '无异议' : '建议修改') + '\n' + o.note));
      }
      wrap.append(history);
    }
    return wrap;
  }
  const source = el('input', 'ds-input planner-opinion-source');
  source.setAttribute('aria-label', '审阅来源及实例标识');
  source.placeholder = '来源及实例标识，如 Pi #1、Codex #2';
  source.value = draft.source;
  const note = el('textarea', 'planner-rv-note-in planner-opinion-note');
  note.setAttribute('aria-label', '独立审阅意见');
  note.placeholder = '粘贴该来源对本次结果的独立意见';
  note.rows = 3;
  note.value = draft.note;
  source.disabled = note.disabled = draft.saving;
  const actions = el('div', 'planner-rv-acts');
  const agree = btn('记录无异议', 'tiny planner-opinion-agree', () => save('agree'));
  const revise = btn('记录建议修改', 'tiny planner-opinion-revise', () => save('needs_changes'));
  const discard = btn('取消', 'tiny ghost', cancel);
  discard.disabled = draft.saving;
  actions.append(agree, revise, discard);
  const message = el('div', 'planner-rv-msg err');
  message.setAttribute('role', 'alert');
  const validate = () => {
    const error = reason || (draft.source.length > 80 || draft.note.length > 1000 ? '来源最多 80 字，意见最多 1000 字。' : '');
    message.textContent = error || draft.error || '';
    message.hidden = !message.textContent;
    agree.disabled = revise.disabled = Boolean(error || draft.saving || !draft.source.trim() || !draft.note.trim());
  };
  source.oninput = note.oninput = () => {
    draft.source = source.value;
    draft.note = note.value;
    change();
    validate();
  };
  if (draft.conflict) actions.append(btn('刷新并保留输入', 'tiny planner-opinion-refresh', refresh));
  validate();
  wrap.append(source, note, actions, message);
  return wrap;
}
