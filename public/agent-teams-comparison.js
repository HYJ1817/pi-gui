import { uiText as t } from './ui-language.js';
import { actions, button, teamElement as el, field, hint, stack } from './agent-teams-controls.js';

const names = () => ({
  single: t('单人深查', 'Single reviewer'), independent: t('独立汇总', 'Independent summary'),
  extraBlind: t('追加盲审', 'Extra blind review'), challenge: t('定向质疑', 'Challenge'),
});
const outcomes = () => ({
  correct: t('正确', 'Correct'), wrong: t('错误', 'Incorrect'),
  unknown: t('未知', 'Unknown'), timeout: t('超时', 'Timed out'),
});

function numbers(entry, key, title, min = 0) {
  const row = field(entry, key, title, 1_000_000, true);
  const input = row.querySelector('input');
  input.min = min;
  if (key === 'costUsd') input.step = 'any';
  return row;
}

function armForm(ui, name, title, entry) {
  const pane = ui.fold('arm-' + name, title);
  const grid = el('div', '', 'at-grid');
  grid.append(ui.picker('outcome-' + name, t('盲评结果', 'Blind assessment'),
    Object.entries(outcomes()).map(([value, label]) => ({ value, label })), entry.outcome,
    value => { entry.outcome = value; }),
  numbers(entry, 'elapsedMs', t('总耗时（毫秒，必填）', 'Elapsed ms (required)'), 1),
  numbers(entry, 'tokens', t('总用量（Token）', 'Total tokens')),
  numbers(entry, 'costUsd', t('总费用（美元）', 'Cost (USD)')),
  numbers(entry, 'falsePositives', t('误报', 'False positives')),
  numbers(entry, 'omissions', t('漏报', 'Omissions')),
  numbers(entry, 'evidence', t('有效证据数', 'Valid sources')));
  pane.body.append(grid);
  return pane.details;
}

function commandFor(run, form, arms) {
  const command = { type: 'compareManual', runId: run.id, maxTokens: form.maxTokens, durationMs: form.durationMs,
    blinded: form.blinded, judgeRef: form.judgeRef };
  for (const name of arms) {
    const { outcome, ...values } = form[name];
    command[name] = { ...values, timeout: outcome === 'timeout',
      correct: outcome === 'correct' ? true : outcome === 'wrong' ? false : null };
  }
  return command;
}

const value = number => number ?? t('未知', 'Unknown');
function metrics(entry) {
  return [t('误报 ', 'False positives ') + value(entry.falsePositives), t('漏报 ', 'Omissions ') + value(entry.omissions),
    t('有效证据 ', 'Valid sources ') + value(entry.evidence), value(entry.tokens) + ' tokens',
    t('费用（美元）', 'Cost (USD) ') + value(entry.costUsd)].join(' · ');
}

function renderForm(body, run, ui, send, form) {
  const arms = Object.keys(names()).filter(key => key !== 'challenge' || run.followup);
  const budget = el('div', '', 'at-grid');
  budget.append(numbers(form, 'maxTokens', t('每组 Token 上限', 'Token limit per arm'), 1),
    numbers(form, 'durationMs', t('每组时限（毫秒）', 'Time limit per arm (ms)'), 1));
  body.append(hint(t('填写已完成的人工盲评。各组使用同一题面、材料和预算，追加组计入首轮用量。未知留空，超时仍计入分母。',
    'Enter completed human assessments with identical prompts, material and budgets. Include first-round usage. Leave unknown values blank. Timeouts count.')),
  budget, field(form, 'judgeRef', t('盲评依据或记录编号', 'Assessment reference'), 240));
  for (const name of arms) {
    form[name] ??= { outcome: 'unknown', costUsd: null, tokens: null, falsePositives: null, omissions: null, evidence: null };
    body.append(armForm(ui, name, names()[name], form[name]));
  }
  const confirm = el('label', '', 'at-confirm');
  const check = el('input');
  check.type = 'checkbox';
  check.dataset.team = 'blinded';
  check.checked = Boolean(form.blinded);
  confirm.append(check, t('已隐藏组别盲评，追加组复用本轮封存意见。', 'Groups were masked and follow-ups reused these sealed answers.'));
  const save = button('save-comparison', t('保存一次对照', 'Save comparison'),
    node => send(node, commandFor(run, form, arms)), '', !check.checked);
  check.addEventListener('change', () => { form.blinded = check.checked; save.disabled = !check.checked; });
  body.append(confirm, actions(save));
}

export function comparison(body, run, view, ui, send, draft) {
  const row = run.comparison;
  if (!row && !view.canManual) return;
  const pane = ui.fold('comparison', t('等预算对照 · 人工自填', 'Equal budgets · Self-reported'));
  body.append(pane.details);
  if (!row && run.pairs.length && !run.followup) {
    pane.body.append(hint(t('本轮有分歧，缺少质疑回应，无法比较四组。可直接收录结论。',
      'No challenge reply for this dispute. Four-way comparison is unavailable. You can still record a decision.')));
    return;
  }
  if (!run.followup) pane.body.append(hint(t('无分歧，不追加质疑。质疑组沿用独立汇总结果。',
    'No dispute. The challenge arm retains the independent result.')));
  if (!row) {
    const form = draft.comparison ??= {};
    const mount = () => {
      if (!pane.details.open || formNode.childElementCount || !pane.details.isConnected) return;
      renderForm(formNode, run, ui, send, form);
    };
    const formNode = stack();
    pane.body.append(formNode);
    pane.details.addEventListener('toggle', mount);
    return;
  }
  pane.body.append(hint([row.judgeRef, row.single.maxTokens + ' tokens', row.single.durationMs + ' ms'].join(' · ')));
  for (const [key, title] of Object.entries(names())) {
    const item = row[key];
    const outcome = item.timeout ? 'timeout' : item.correct === null ? 'unknown' : item.correct ? 'correct' : 'wrong';
    pane.body.append(el('strong', [title, outcomes()[outcome], item.elapsedMs + ' ms'].join(' · ')), hint(metrics(item)));
  }
}

export function taskReport(report, ui) {
  const pane = ui.fold('report', t('本任务对照结果 · 自填', 'Task comparisons · Self-reported') + ' · ' + report.all.count);
  pane.body.append(hint(t('仅统计已录入的对照。盲评与预算未经核验，未知和超时均保留，不自动启用质疑。',
    'Recorded comparisons only. Masking and budgets are unverified. Unknowns and timeouts count. Challenges stay opt-in.')));
  for (const [title, group] of [[t('全部', 'All'), report.all], [t('实际质疑', 'Challenged'), report.triggered]]) {
    pane.body.append(el('strong', title + ' · ' + group.count));
    if (!group.count) continue;
    for (const [key, name] of Object.entries(names())) {
      const arm = group.byArm[key], delta = group.comparisons[key];
      pane.body.append(el('div', [name, 'P95 ' + arm.p95Ms + ' ms', t('超时 ', 'Timeouts ') + arm.timeouts,
        t('未知 ', 'Unknown ') + arm.unknown].join(' · ')), hint(metrics(arm)));
      if (delta) pane.body.append(hint([t('质疑相对本组', 'Challenge vs this arm'),
        t('纠错 ', 'Corrected ') + delta.corrected, t('误纠 ', 'Regressed ') + delta.regressed,
        t('未决 ', 'Unresolved ') + delta.unresolved, t('净增益 ', 'Net gain ') + (delta.netGain * 100).toFixed(1) + '%',
        delta.interval95 ? '95% CI ' + delta.interval95.map(n => (n * 100).toFixed(1) + '%').join(' – ') : ''].filter(Boolean).join(' · ')));
    }
  }
  return pane.details;
}
