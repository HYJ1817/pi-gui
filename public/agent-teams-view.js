import { uiText as t } from './ui-language.js';
import { actions, button, teamElement as el, field, hint, stack, warning } from './agent-teams-controls.js';
import { comparison } from './agent-teams-comparison.js';

export function reason(code) {
  switch (code) {
    case 'read_only': return t('当前入口只能查看。', 'View only.');
    case 'stale_parent':
    case 'stale_workspace': return t('项目或任务已切换，请重新打开团队。', 'The task changed. Reopen Teams.');
    case 'no_conflict': return t('没有符合条件的分歧，请刷新核对。', 'No eligible dispute. Refresh to check.');
    case 'unmatched': return t('引文与材料不符，请复制本轮摘录里的原文。', 'Copy the exact quote from this excerpt.');
    case 'git_unavailable': return t('暂时无法复核 Git 材料。请重新选择并确认。', 'Git material could not be verified. Select it again and confirm.');
    case 'no_delegate': return t('未接入受控只读委派，无法调用模型。', 'Controlled read-only delegation is unavailable.');
    case 'unqualified': return t('只读隔离或授权未核实，请重新授权。', 'Verify read-only isolation and renew access.');
    case 'material_incomplete':
    case 'material_changed':
    case 'material_unverified': return t('材料不完整或已变化，请重新选择快照。', 'Select a complete, current snapshot.');
    case 'input_limit': return t('发送内容过长，请缩小材料范围。', 'Select less material to fit the input limit.');
    case 'sensitive_input': return t('请移除主张或预设里的敏感内容。', 'Remove sensitive text from the claim or preset.');
    case 'command_conflict': return t('请求编号已使用，请刷新核对。', 'Request ID already used. Refresh to check.');
    case 'denied': return t('无权操作，请核对当前任务权限。', 'Check access to this task.');
    case 'unavailable': return t('模型不可用，请核对预设。', 'Model unavailable. Check the preset.');
    case 'conflict': return t('记录已变化。请保留草稿，刷新后核对。', 'Records changed. Keep your draft and refresh.');
    case 'storage': return t('存储未核实，请检查后刷新。', 'Check storage and refresh.');
    case 'budget': return t('预算已用尽或余量未知，本轮结束。', 'Budget exhausted or unknown. This round has ended.');
    case 'no_evidence': return t('没有可收录的意见。', 'No opinion to record.');
    case 'invalid': return t('请检查必填项、长度和敏感信息。', 'Check required fields, length and sensitive text.');
    case 'capacity': return t('研究记录达到容量上限。', 'Research storage is full.');
    case 'challenge_disabled': return t('单轮质疑未开启。', 'Challenge is off.');
    default: return t('无法确认结果，请刷新核对。', 'Result unknown. Refresh to check.');
  }
}

function status(item) {
  switch (item?.status) {
    case 'returned':
      return item.verdict === 'supports' ? t('支持', 'Supports') : item.verdict === 'disputes'
        ? t('反对', 'Disputes') : t('未确定', 'Inconclusive');
    case 'absent': return t('缺席', 'Absent');
    case 'refused': return t('拒绝继续', 'Declined');
    case 'partial': return t('结果不完整', 'Partial result');
    case 'stopped': return t('本机已停止，远端结果未知', 'Stopped locally. Remote outcome unknown.');
    case 'cleanup_pending': return t('清理未确认', 'Cleanup unconfirmed');
    case 'not_sent': return t('未派发', 'Not sent');
    case 'timeout': return t('等待超时，停止未确认', 'Timed out, stop unconfirmed');
    case 'unavailable': return t('模型不可用', 'Unavailable');
    case 'budget_unknown': return t('用量未核实', 'Usage unverified');
    case 'denied': return t('授权失效', 'Access denied');
    case 'isolation_unknown': return t('隔离未核实', 'Isolation unverified');
    default: return t('结果未知', 'Outcome unknown');
  }
}

export const origin = mode => mode === 'manual' ? t('手工盲审 · 用户自填', 'Manual review · User-entered')
  : mode === 'review' ? t('自动盲审 · 独立首答', 'Automatic review · Independent replies')
  : mode === 'fixture' ? t('离线模拟', 'Simulation') : t('只读委派', 'Read-only delegation');

const details = () => [
  ['trigger', t('复现步骤', 'Steps to reproduce')], ['impact', t('影响', 'Impact')],
  ['counterexample', t('反例', 'Counterexample')], ['gaps', t('待核实', 'Open questions')],
];

function showCitation(body, member) {
  const { evidenceRef, evidenceLocation: location } = member;
  if (!location) {
    body.append(el('code', evidenceRef),
      hint(t('旧记录未保存文件定位。', 'This older review did not save the source location.')));
    return;
  }
  const { kind, path, line, startLine, endLine, version, base } = location;
  if (kind === 'note') {
    body.append(el('code', evidenceRef), hint(t('文本摘录 · 第 ', 'Text excerpt · Line ') + line + t(' 行', '')));
    return;
  }
  const kindLabel = kind === 'section' ? t('规范选区', 'Spec excerpt')
    : kind === 'patch' ? t('补丁', 'Patch')
      : kind === 'commit' ? t('提交说明', 'Commit message') : t('文件', 'File');
  const versionLabel = version === 'working' ? t('工作区', 'Working tree')
    : version === 'staged' ? t('暂存区', 'Staged')
      : version === 'untracked' ? t('未跟踪', 'Untracked') : null;
  const parts = [kindLabel];
  if (kind === 'section') parts.push(t('选区 ', 'Selection ') + startLine + '–' + endLine);
  if (kind === 'patch' || kind === 'commit') parts.push(t('第 ', 'Line ') + line + t(' 行', ''));
  if (versionLabel) parts.push(versionLabel);
  const meta = hint(parts.join(' · '));
  if (!versionLabel) meta.append(' · ', el('code', version));
  if (base) meta.append(t(' · 基线 ', ' · Base '), el('code', base));
  body.append(el('code', path ? path + (kind === 'patch' ? '' : ':' + line) + ' · ' + evidenceRef : evidenceRef), meta);
}

function showMember(body, member, role) {
  body.classList.add('at-evidence');
  const source = member.source;
  if (member.cleanupPending) body.append(warning(t('本机清理未确认。', 'Local cleanup unconfirmed.')));
  if (member.cleanupConfirmed) body.append(hint(t('本机清理已确认，执行结果仍以原回执为准。',
    'Local cleanup confirmed. The original execution receipt still applies.')));
  if (member.claim) body.append(el('div', member.claim));
  if (member.evidenceRef) {
    if (source?.kind === 'review') showCitation(body, member);
    else body.append(el('code', member.evidenceRef));
  }
  if (source?.kind === 'manual') {
    if (member.quote) body.append(hint(t('摘录首次匹配行 ', 'First matching line ') + member.quoteLine),
      el('div', member.quote, 'at-excerpt'));
    for (const [key, title] of details()) if (member[key]) body.append(el('div', title + ' · ' + member[key]));
    body.append(hint([role.duty, role.output].join(' · ')),
      hint(t('用户自填，来源未核验。', 'User-entered, source unverified.')));
    return;
  }
  body.append(hint([role.duty, role.output, role.thinking].join(' · ')), el('code', role.profile + ' / ' + role.model));
  if (source?.kind === 'review') {
    if (member.quote) body.append(el('div', member.quote, 'at-excerpt'));
    if (member.status === 'partial') body.append(hint(t('答复格式或引文未通过核对。', 'Reply format or quote could not be verified.')));
    body.append(hint(t('请求编号 · 回执摘要', 'Request ID · Receipt digest')),
      el('code', [source.attemptId, source.resultRef].join(' · ')));
    return;
  }
  if (source) body.append(hint(t('委派 · 尝试 · 结果', 'Delegation · attempt · result')),
    el('code', [source.delegationId, source.attemptId, source.resultRef].join(' · ')));
  else body.append(hint(t('请按请求编号核对来源', 'Check the request with the source')), el('code', member.commandId));
}

function showDispute(body, run, view, ui, send, draft) {
  const { picker, fold } = ui;
  const { pairs, members, preset, followup } = run;
  if (run.mode === 'manual') {
    if (!pairs.length) {
      body.append(hint(t('没有同时支持和反对的意见。', 'No opposing verdicts.')));
      return;
    }
    const names = verdict => members.flatMap((m, i) => m.verdict === verdict ? [preset.roles[i].name] : []).join(' · ');
    body.append(warning(t('意见分歧', 'Conflicting opinions') + ' · ' + pairs.length),
      hint(t('支持 · ', 'Supports · ') + names('supports')), hint(t('反对 · ', 'Disputes · ') + names('disputes')));
    if (!followup) {
      if (run.recordId) return;
      if (!view.canManual || !view.manualChallengeEnabled) {
        body.append(hint(reason(view.canManual ? 'challenge_disabled' : 'read_only')));
        return;
      }
      return manualChallenge(body, run, ui, send, draft);
    }
  }
  if (!pairs.length) {
    body.append(hint(t('未发现可核对的分歧。', 'No verifiable conflict found.')));
    return;
  }
  if (run.mode !== 'manual') body.append(warning(t('证据分歧', 'Conflicting evidence') + ' · ' + pairs.length));
  if (followup) {
    const title = followup.kind === 'challenge' ? t('单轮质疑', 'Challenge') : t('追加盲审', 'Extra blind review');
    const role = preset.roles[followup.to];
    const disputed = members[followup.from];
    if (followup.kind === 'challenge') body.append(hint(t('所选主张', 'Selected claim')),
      el('div', disputed.claim), el('code', disputed.evidenceRef));
    if (followup.pending) body.append(warning(title + ' · ' + t('结果待核对', 'Unconfirmed')));
    else {
      const more = fold('response', title + ' · ' + role.name + ' · ' + status(followup.answer));
      showMember(more.body, followup.answer, role);
      body.append(more.details, hint(followup.newEvidence ? t('有新出处，请核查。', 'New source to check.')
        : t('无可核实的新证据，保留原分歧。', 'No verified new evidence. Dissent retained.')));
    }
    return;
  }
  if (run.blocked) {
    if (run.blocked !== 'closed') body.append(warning(reason(run.blocked)));
    return;
  }
  let pair = pairs[0];
  const selected = stack();
  function preview() {
    const a = members[pair.from], b = members[pair.to];
    selected.replaceChildren(el('div', a.claim), el('code', a.evidenceRef), hint(t('反方意见', 'Counterclaim')),
      el('div', b.claim), el('code', b.evidenceRef));
  }
  if (pairs.length > 1) body.append(picker('conflict', t('主张方 → 复核方', 'Claimant → reviewer'),
    pairs.map(({ from, to }, i) => ({ value: String(i), label: preset.roles[from].name + ' → ' + preset.roles[to].name })),
    '0', value => { pair = pairs[Number(value)]; preview(); }));
  else body.append(hint(preset.roles[pair.from].name + ' → ' + preset.roles[pair.to].name));
  preview();
  const submit = type => node => send(node, { type, runId: run.id, ...pair });
  body.append(selected, hint(view.challengeEnabled
    ? t('质疑仅分享第一条主张及出处。两种方式只能追加一次。', 'Only the first claim and source are shared for a challenge. Choose one follow-up.')
    : reason('challenge_disabled')),
    actions(button('extra', t('追加盲审', 'Extra blind review'), submit('extraBlind')),
      button('challenge', t('质疑一次', 'Challenge once'), submit('challenge'), '', !view.challengeEnabled)));
}

function showUsage(body, run, ui) {
  const { usage } = run;
  const info = ui.fold('usage', t('材料与首轮用量', 'Material and first-round usage'));
  const unknown = t('未知', 'Unknown');
  info.body.append(el('code', run.material.digest), hint([
    usage.models + t(' 种模型', ' models'), run.mode === 'review' ? t('Token 用量未知', 'Token usage unknown')
      : (usage.tokens ?? unknown) + ' / ' + run.maxTokens + ' tokens',
    run.elapsedMs + ' ms', t('费用 ', 'Cost ') + (usage.costUsd === null ? unknown : '$' + usage.costUsd),
  ].join(' · ')));
  if (run.combined) info.body.append(hint(t('含追加轮次 · ', 'Including follow-up · ') + [
    (run.combined.tokens ?? unknown) + ' tokens', (run.elapsedMs + run.followup.elapsedMs) + ' ms',
    t('费用 ', 'Cost ') + (run.combined.costUsd === null ? unknown : '$' + run.combined.costUsd),
  ].join(' · ')));
  body.append(info.details);
}

function collectManual(body, run, view, ui, send, draft) {
  const index = run.members.findIndex(m => m.status === 'pending');
  const role = run.preset.roles[index];
  body.append(hint(t('已封存 ', 'Sealed ') + index + '/' + run.members.length),
    el('strong', role.name), el('div', role.duty), hint(role.output));
  if (!view.canManual) {
    body.append(hint(reason('read_only')));
    return;
  }
  body.append(hint(t('每个角色只能提交一次。全部提交后才显示意见，缺席也需确认。',
    'Submit once per role. Answers stay hidden until every role submits or is marked absent.')));
  const answer = draft.answer ??= { index, verdict: 'unknown', claim: '', evidenceRef: '' };
  answerForm(body, run, ui, answer, (node, entry) => send(node, {
    type: 'submitManual', runId: run.id, index, ...entry,
  }));
}

function manualChallenge(body, run, ui, send, draft) {
  const pane = ui.fold('manual-challenge', t('可选 · 定向质疑一次', 'Optional · One targeted challenge'));
  const { pairs, members, preset } = run;
  const label = ({ from, to }) => preset.roles[from].name + ' → ' + preset.roles[to].name;
  const selected = stack();
  const editor = stack();
  draft.replies ??= {};
  function preview(value) {
    draft.pair = value;
    const pair = pairs[Number(value)];
    const member = members[pair.from];
    selected.replaceChildren(el('div', member.claim), el('code', member.evidenceRef));
    if (member.quote) selected.append(el('div', member.quote, 'at-excerpt'));
    selected.append(el('div', t('请核对这条主张，给出反例和出处，未找到也请说明。',
      'Check this claim. Cite a counterexample or explain if none was found.')));
    for (const child of editor.children) child.hidden = child.dataset.pair !== value;
    if ([...editor.children].some(child => child.dataset.pair === value)) return;
    const form = stack();
    form.dataset.pair = value;
    const reply = draft.replies[value] ??= { verdict: 'unknown' };
    answerForm(form, run, ui, reply, (node, entry) => send(node, {
      type: 'challengeManual', runId: run.id, ...pair, ...entry,
    }), value);
    editor.append(form);
  }
  pane.body.append(hint(t('仅在反例可能改变决定时使用。只将下列主张和出处交给复核方，手工录入回应。首答不变。',
    'Use only for a decision-changing counterexample. Share only the claim and source below. Enter one reply locally. First answers stay intact.')));
  if (pairs.length > 1) pane.body.append(ui.picker('manual-pair', t('主张方 → 复核方', 'Claimant → reviewer'),
    pairs.map((pair, i) => ({ value: String(i), label: label(pair) })), draft.pair ?? '0', preview));
  else pane.body.append(hint(label(pairs[0])));
  preview(draft.pair ?? '0');
  selected.classList.add('at-evidence');
  pane.body.append(selected, editor);
  body.append(pane.details);
}

function answerForm(body, run, ui, answer, send, pair) {
  const reply = pair !== undefined;
  const claim = field(answer, 'claim', t('独立意见', 'Independent opinion'), 360);
  if (reply) claim.firstChild.textContent = t('复核回应', 'Reviewer reply');
  const evidence = field(answer, 'evidenceRef', t('证据出处或摘录', 'Source or excerpt'), 240);
  const more = ui.fold(reply ? 'reply-details-' + pair : 'answer-details-' + answer.index,
    t('补充引文与复现信息', 'Add a quote and reproduction details'));
  more.body.append(field(answer, 'quote', t('原文引文（须与摘录一致）', 'Exact quote from excerpt'), 360));
  for (const [key, label] of details()) more.body.append(field(answer, key, label, 240));
  const submit = button(reply ? 'submit-challenge' : 'submit-manual', '', node => {
    const { index, ...entry } = answer;
    send(node, entry.verdict === 'absent' ? { verdict: 'absent' } : entry);
  }, 'primary');
  function select(value) {
    answer.verdict = value;
    const absent = value === 'absent';
    claim.hidden = evidence.hidden = more.details.hidden = absent;
    submit.textContent = absent ? t('确认缺席', 'Confirm absence') : reply
      ? t('记录回应并结束质疑', 'Save reply and close challenge') : t('封存意见', 'Seal opinion');
  }
  select(answer.verdict);
  body.append(ui.picker(reply ? 'reply-' + pair : 'verdict-' + run.id, t('判断', 'Verdict'),
    ['supports', 'disputes', 'unknown', 'absent'].map(value => ({
      value, label: status(value === 'absent' ? { status: value } : { status: 'returned', verdict: value }),
    })), answer.verdict, select), claim, evidence, more.details, actions(submit));
}

export function showRun(run, view, ui, send, draft) {
  const body = stack();
  body.dataset.runId = run.id;
  const { usage, preset, members } = run;
  body.append(el('strong', run.issue), hint([origin(run.mode), preset.name + ' v' + preset.version, run.material.id].join(' · ')));
  const manual = run.mode === 'manual';
  if (manual) {
    body.append(el('div', run.excerpt, 'at-excerpt'), hint(t('材料与意见均为自填，未核验来源或独立性。仅保存在本地，不调用模型。',
      'Local entries only. Sources and independence are unverified. No model calls.')));
    if (!run.sealed) {
      collectManual(body, run, view, ui, send, draft);
      return body;
    }
  }
  if (!run.sealed) {
    body.append(warning(t('首答尚未封存，请刷新核对。', 'First answers unconfirmed. Refresh to check.')));
    if (run.mode === 'review') body.append(hint(t('不会自动重发，原请求可能仍在执行。', 'No automatic retry. Requests may still be running.')),
      el('code', run.commandId));
    return body;
  }
  body.append(el('div', (manual ? t('已录入 ', 'Entered ') : t('已返回 ', 'Returned ')) + usage.returned + '/' + members.length
    + t(' · 缺口 ', ' · Gaps ') + usage.gaps + t(' · 证据出处 ', ' · Sources ') + usage.evidence));
  if (!manual) showUsage(body, run, ui);
  else if (!usage.returned) body.append(warning(reason('no_evidence')));
  if (run.mode === 'review' && !usage.returned) body.append(warning(reason('no_evidence')));
  else showDispute(body, run, view, ui, send, draft);
  const opinions = ui.fold('opinions', t('独立意见与来源', 'Independent opinions and sources') + ' · ' + usage.returned);
  members.forEach((m, i) => {
    const role = preset.roles[i];
    const gap = m.status !== 'returned';
    const row = ui.fold('member-' + i, role.name + ' · ' + status(m), gap);
    showMember(row.body, m, role);
    (gap ? body : opinions.body).append(row.details);
  });
  if (usage.returned) body.append(opinions.details);
  if (manual && usage.returned && members.length > 1) comparison(body, run, view, ui, send, draft);
  if (!view.canRecord && !run.recordId) body.append(hint(t('没有收录权限。', 'You cannot record decisions.')));
  if (run.recordId) body.append(hint(t('已收录至项目研究记录', 'Saved in project research')));
  else if (view.canRecord && usage.returned && !run.followup?.pending && (!run.coordination || run.coordination.state === 'completed')) {
    const form = ui.fold('record', t('收录研究结论', 'Record a conclusion'));
    form.body.append(hint(t('收录后，本项目各任务可查看结论、异议与重审条件。本轮不再接受质疑。',
      'The decision, dissent and revisit criteria will be visible across this project. Recording closes challenges.')),
      field(draft, 'summary', t('结论与依据', 'Decision and rationale'), 600),
      field(draft, 'dissent', run.pairs.length ? t('反对意见与未决项（必填）', 'Dissent and open issues (required)')
        : t('反对意见与未决项', 'Dissent and open issues'), 360),
      field(draft, 'revisit', t('重审条件', 'Revisit when'), 360));
    const history = view.records.filter(record => record.mode === run.mode);
    if (history.length) form.body.append(ui.picker('prior', t('引用历史决策', 'Prior decision'),
      [{ value: '', label: t('不引用', 'None') }, ...history.map(r => ({ value: r.id, label: r.summary }))],
      draft.priorId || '', value => { draft.priorId = value; }));
    form.body.append(actions(button('save-record', t('收录到项目', 'Save to project'),
      node => send(node, { type: 'record', runId: run.id, summary: draft.summary, dissent: draft.dissent,
        revisit: draft.revisit, priorId: draft.priorId }))));
    body.append(form.details);
  }
  return body;
}
