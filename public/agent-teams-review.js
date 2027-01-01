import { uiText as t } from './ui-language.js';
import { actions, button, teamElement as el, field, hint, stack, warning } from './agent-teams-controls.js';

const recipient = role => (role.profile === 'pi' ? 'Pi' : role.profile === 'codex' ? 'Codex' : role.profile)
  + ' / ' + role.model;
const matches = (role, p) => role.profile === p.id && role.model === p.model && role.thinking === 'default';

export function reviewPicker(ui, profiles, role, index, readOnly) {
  const current = profiles.findIndex(p => matches(role, p));
  const manual = !role.profile && !role.model;
  const options = [{ value: '', label: t('仅手工录入', 'Manual only') },
    ...profiles.map(({ id, model }, i) => ({ value: String(i), label: recipient({ profile: id, model }) }))];
  if (!manual && current < 0) options.push({ value: '-1', disabled: true,
    label: t('不可用 · ', 'Unavailable · ') + recipient(role) + ' · ' + role.thinking });
  return ui.picker('reviewer-' + index, t('独立审阅模型', 'Independent reviewer'), options,
    manual ? '' : String(current), value => {
      const item = value === '' ? null : profiles[Number(value)];
      role.profile = item?.id || '';
      role.model = item?.model || '';
      role.thinking = 'default';
    }, readOnly);
}

// A confirmation belongs only to this render and this attached preview.
// Never rebase an old confirmation onto a different request or saved roster.
export function reviewForm({ ui, preset, draft, review, material, topic, continuation, send }) {
  const pane = ui.fold(continuation?.operation || 'automatic', t('自动盲审 · 单轮', 'Automatic review · One round'));
  const { body } = pane;
  const missing = preset.roles.filter(role => !review.profiles.some(p => matches(role, p)));
  if (missing.length) {
    body.append(hint(t('请在预设中为以下角色选择可用模型并保存。', 'Choose an available model for each role and save the preset.')),
      el('div', missing.map(role => role.name).join(' · ')));
    return pane.details;
  }
  const result = stack();
  const issue = field(topic, 'issue', t('要核对的主张', 'Claim to check'), 360);
  const input = issue.querySelector('input');
  input.dataset.team = 'review-issue';
  input.readOnly = !!continuation;
  input.addEventListener('input', () => result.replaceChildren());
  const error = message => {
    const alert = el('div', message, 'at-error');
    alert.setAttribute('role', 'alert');
    result.replaceChildren(alert);
    alert.scrollIntoView?.({ block: 'nearest' });
  };
  const changed = () => error(t('请在本页预览并确认附加材料，再重新核对。',
    'Preview and attach material on this tab, then check again.'));
  const dirty = () => JSON.stringify(preset) !== JSON.stringify(draft);
  const saveFirst = () => error(t('分工有未保存的改动，请先保存，再核对接收方。',
    'Save the edited preset before checking recipients.'));
  function preview() {
    if (dirty()) return saveFirst();
    if (!topic.issue.trim()) {
      error(t('请填写要核对的主张。', 'Enter a claim to check.'));
      input.focus();
      return;
    }
    const snapshot = material();
    if (!snapshot?.text || !snapshot.included?.length || snapshot.excluded?.length !== 0 ||
      snapshot.truncated !== false || !snapshot.digest) return changed();
    const claim = topic.issue.trim();
    const excerpt = el('div', snapshot.text, 'at-excerpt');
    excerpt.tabIndex = 0;
    const label = el('label', '', 'at-confirm');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.team = 'approve-review';
    label.append(checkbox, t('同意向以上模型发送本轮内容并承担可能的费用。',
      'I agree to send this content to the listed models and accept possible charges.'));
    const confirm = button('send-review', t('确认派发', 'Send for review'), node => {
      if (!checkbox.checked || !result.contains(node)) return;
      if (dirty()) return saveFirst();
      const latest = material();
      if (latest?.digest !== snapshot.digest || latest.text !== snapshot.text || claim !== topic.issue.trim()) return changed();
      node.disabled = true;
      checkbox.disabled = true;
      send(node, { type: 'startReview', commandId: crypto.randomUUID(), confirm: true, ...(continuation && { continuation }),
        presetId: preset.id, presetVersion: preset.version, issue: claim, materialDigest: snapshot.digest });
    }, '', true);
    checkbox.addEventListener('change', () => { confirm.disabled = !checkbox.checked; });
    const heading = el('strong', preset.name + ' v' + preset.version + ' · ' + claim);
    heading.tabIndex = -1;
    result.replaceChildren(heading);
    for (const [i, role] of preset.roles.entries()) {
      const task = preset.workflow?.tasks[i];
      result.append(el('div', role.name + ' · ' + recipient(role)),
        hint(t('职责 · ', 'Duty · ') + role.duty), hint(t('输出 · ', 'Output · ') + role.output));
      if (task) result.append(hint(task.key + ' · ' + task.acceptance +
        (task.directories.length ? ' · ' + task.directories.join(', ') : '')));
    }
    result.append(hint(t('每位只收到自己的角色说明、共同主张、引文格式要求和以下材料。独立新会话，无工具。',
      'Each fresh session gets only its role, the claim, citation instructions and the material below. No tools.')),
    el('code', snapshot.digest), excerpt,
    warning(t('没有 Token 或费用硬上限。超时仅停止等待，无法保证停止计费。',
      'No hard token or spending limit. A timeout ends the wait. Charges may continue.')),
    label, actions(confirm));
    heading.focus();
    heading.scrollIntoView?.({ block: 'nearest' });
  }
  if (preset.workflow) body.append(hint(t('按依赖顺序执行，最多调用 ', 'Dependency order. Up to ') + preset.roles.length +
    t(' 次，本轮并发上限 ', ' calls, concurrency ') + preset.workflow.maxConcurrency +
    t('。未确认的请求不会重发。', '. Unconfirmed tasks will not be resent.')), issue,
    actions(button('preview-review', t('核对发送内容', 'Check what will be sent'), preview)), result);
  else body.append(hint(t('使用已保存的预设，每个角色独立调用一次。', 'One independent call per saved role.')
    + ' · ' + preset.roles.length + t(' 次调用', ' calls') + ' · ' + review.limitMs / 60000 + t(' 分钟', ' min')),
  issue, actions(button('preview-review', t('核对发送内容', 'Check what will be sent'), preview)), result);
  return pane.details;
}
