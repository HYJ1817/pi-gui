import { uiText as t } from './ui-language.js';
import { actions, button, field, hint, stack, teamElement as el, warning } from './agent-teams-controls.js';
import { reviewForm } from './agent-teams-review.js';

export function newTask(tasks) {
  let i = 1;
  // A missing dependency must stay invalid until explicitly edited.
  // Reusing its key would silently assign work to a new member.
  const reserved = new Set(tasks.flatMap(item => [item.key, ...item.dependsOn]));
  while (reserved.has('task-' + i)) i++;
  return { key: 'task-' + i, directories: [], dependsOn: [], acceptance: '' };
}

export function workflowEditor(draft, ui, readOnly, redraw) {
  const flow = draft.workflow;
  const pane = ui.fold('workflow', t('任务依赖与验收', 'Dependencies and acceptance'), !!flow);
  const { body } = pane;
  body.append(hint(t('只读审阅。所有成员使用同一份核对过的材料，目录仅用于限制范围。', 'Read-only review. Scopes restrict the shared, verified material.')));
  if (!flow) {
    body.append(actions(button('enable-workflow', t('配置任务', 'Configure tasks'), () => {
      const tasks = [];
      for (const role of draft.roles) tasks.push(newTask(tasks));
      draft.workflow = { leader: tasks[0].key, maxConcurrency: 1, maxAttempts: 1, tasks };
      redraw('workflow');
    }, 'ghost', readOnly)));
    return pane.details;
  }
  body.append(ui.picker('leader', t('负责人', 'Lead'), flow.tasks.map(({ key }, i) => ({
    value: key, label: key + ' · ' + draft.roles[i].name,
  })), flow.leader, key => { flow.leader = key; }, readOnly),
  field(flow, 'maxConcurrency', t('并发上限（1–8）', 'Concurrency (1–8)'), 8, true, readOnly),
  field(flow, 'maxAttempts', t('每项最多尝试次数（1–3，含首次）', 'Attempts per task (1–3, including first)'), 3, true, readOnly));
  flow.tasks.forEach((task, index) => {
    const part = ui.fold('task-' + index, task.key + ' · ' + draft.roles[index].name, !task.acceptance);
    const list = (key, label) => {
      const row = field({ [key]: task[key].join(', ') }, key, label, 1024, false, readOnly);
      const input = row.querySelector('input');
      input.addEventListener('input', () => { task[key] = input.value.split(/[,，]/).map(x => x.trim()).filter(Boolean); });
      return row;
    };
    part.body.append(list('dependsOn', t('依赖的任务编号，逗号分隔', 'Required task IDs, comma separated')),
      list('directories', t('相对目录，逗号分隔（留空不限）', 'Relative directories, comma separated (blank for all)')),
      field(task, 'acceptance', t('验收条件', 'Acceptance criteria'), 180, false, readOnly));
    body.append(part.details);
  });
  if (!readOnly) body.append(actions(button('disable-workflow', t('移除任务配置', 'Remove task configuration'),
    () => { draft.workflow = null; redraw('workflow'); }, 'ghost')));
  return pane.details;
}

const states = {
  running: ['进行中', 'Running'], paused: ['已暂停', 'Paused'], stopped: ['已停止', 'Stopped'],
  needs_attention: ['待核对', 'Needs review'], completed: ['已完成', 'Completed'],
  queued: ['排队中', 'Queued'], blocked: ['等待依赖', 'Waiting for dependency'], returned: ['已返回', 'Returned'],
  failed: ['失败', 'Failed'], unknown: ['待对账', 'Unconfirmed'], accepted: ['验收通过', 'Accepted'],
  rejected: ['待返工', 'Rejected'], pending: ['待验收', 'Pending acceptance'],
};
const status = value => t(...(states[value] || states.unknown));

export function workflowRun({ run, view, ui, send, material, pending }) {
  const c = run.coordination, flow = run.preset.workflow;
  const box = stack();
  const { needsYou, inProgress, completed } = c.summary;
  const frozen = c.state === 'stopped' || !!run.recordId;
  const control = (type, label, extra = {}, disabled = false) => button(type, label, node => send(node, {
    type, runId: run.id, generation: c.generation, commandId: crypto.randomUUID(), ...extra,
  }), 'tiny ghost', disabled);
  box.append(el('strong', status(c.state) + ' · ' + t('负责人 ', 'Lead ') + c.leader + ' · ' + t('第 ', 'Generation ') + c.generation + t(' 代', '')),
    hint(t('需要你 ', 'Needs you ') + needsYou.length + t(' · 进行中 ', ' · Running ') + inProgress.length + t(' · 已完成 ', ' · Completed ') + completed.length));
  const controls = actions();
  if (c.canRecover) {
    box.append(warning(t('上次运行未确认。对账不会重发任务。', 'Previous run unconfirmed. Reconciliation never resends tasks.')));
    controls.append(control('recoverTeam', t('核对未决任务', 'Reconcile tasks')));
  }
  if (!frozen && !c.canRecover && c.state === 'running') controls.append(control('pauseTeam', t('暂停新派发', 'Pause dispatch')));
  if (!frozen && c.state !== 'completed') controls.append(control('stopTeam', t('永久停止本批', 'Stop batch permanently')));
  if (!frozen && c.state === 'paused' && !c.canRecover && !c.tasks.some(task => ['running', 'unknown'].includes(task.status))) {
    for (const task of c.tasks) if (task.key !== c.leader) {
      controls.append(control('transferTeam', t('转交给 ', 'Transfer to ') + task.key, { leader: task.key }));
    }
  }
  if (controls.childElementCount) box.append(controls);
  c.tasks.forEach((task, i) => {
    const spec = flow.tasks[i];
    const row = ui.fold('details-' + task.key, task.key + ' · ' + run.preset.roles[i].name + ' · ' + status(task.status)
      + (run.sealed && task.status === 'returned' ? ' · ' + status(task.acceptance) : ''), false);
    row.body.append(hint(spec.acceptance));
    if (spec.dependsOn.length) row.body.append(hint(t('依赖 ', 'Depends on ') + spec.dependsOn.join(', ')));
    if (spec.directories.length) row.body.append(hint(spec.directories.join(', ')));
    for (const attempt of task.attempts) {
      row.body.append(el('code', attempt.commandId));
      if (run.sealed && attempt.evidenceRef) row.body.append(hint(attempt.evidenceRef));
    }
    if (!frozen && run.sealed && task.status === 'returned' && task.evidenceRef) {
      const decide = (decision, label, disabled) => control('decideTask', label, { key: task.key, decision }, disabled);
      if (task.acceptance === 'pending') {
        const blocked = spec.dependsOn.some(key => !completed.includes(key));
        row.body.append(actions(decide('accept', t('验收通过', 'Accept'), blocked), decide('reject', t('退回', 'Reject'))));
        if (blocked) row.body.append(hint(t('请先验收依赖项。', 'Accept dependencies first.')));
      }
      if (task.acceptance === 'accepted') row.body.append(task.adopted ? hint(t('已采纳', 'Adopted'))
        : actions(decide('adopt', t('采纳意见', 'Adopt review'))));
    }
    box.append(row.details);
  });
  if (!pending && view.review && material && (c.canResume || c.canRework)) {
    const preset = view.presets.find(p => p.id === run.preset.id && p.version === run.preset.version);
    if (preset) for (const operation of ['resume', 'rework']) {
      if (operation === 'resume' ? !c.canResume : !c.canRework) continue;
      const topic = { issue: run.issue };
      const form = reviewForm({ ui, preset, draft: preset, review: view.review, material, topic,
        continuation: { runId: run.id, generation: c.generation, operation }, send });
      form.querySelector('summary').textContent = operation === 'resume'
        ? t('继续未派发任务', 'Continue unsent tasks') : t('返工失败项并继续后续任务', 'Retry failed tasks and continue dependencies');
      box.append(form);
    }
  }
  return box;
}
