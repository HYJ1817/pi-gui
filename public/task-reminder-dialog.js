import { resourceEl as node } from './ui/resource-dom.js';
import { uiText as t } from './ui-language.js';

const clock = at => new Date(at).toLocaleString();
export function reminderLabel(kind) {
  return ({
    reminder: t('提醒到期', 'Reminder due'),
    stall: t('长时间未观察到进展', 'No recent progress observed'),
    budget: t('已达备用模型尝试上限', 'Fallback attempt limit reached'),
    limited: t('限流后已暂停自动备用', 'Automatic fallback paused after rate limit'),
  })[kind];
}

function statusText(state) {
  if (!state) return t('会话已变化或连接未就绪，请恢复后重新打开。', 'Session or connection changed. Reopen after recovery.');
  const lines = [];
  if (state.limited) lines.push(t('已限流，供应商恢复时间未知。', 'Rate limited. Provider reset time unknown.'));
  if (state.waiting) {
    const seconds = Math.ceil((state.retryAt - Date.now()) / 1000);
    lines.push(seconds > 0 ? t(`Pi 预计在 ${clock(state.retryAt)} 重试（${seconds} 秒）。`,
      `Pi expects to retry at ${clock(state.retryAt)} (${seconds}s).`)
      : t('正在等待 Pi 重试，具体时间未确认。', 'Waiting for Pi to retry. Time unconfirmed.'));
  }
  if (state.due) lines.push(t(`提醒时间 ${clock(state.due)}`, `Reminder at ${clock(state.due)}`));
  return lines.join(' ');
}

export function openTaskReminderDialog({ key, service, openModal, selected, notify }) {
  const current = () => selected() === key?.id && service.available(key);
  if (!current()) return notify(statusText(null), 'warn');
  let tick;
  openModal((card, close) => {
    const state = service.read(key);
    const title = node('h3', '', t('任务预算与提醒', 'Task budget and reminders'));
    title.id = 'task-reminder-title';
    const status = node('div', 'task-reminder-note');
    card.append(title, node('div', 'task-reminder-note', t(
      '仅对当前窗口中的本次会话生效。刷新、重启或切换分支后清除。提醒不会停止任务或重发消息。',
      'Applies to this session in this window until reload, restart or a branch change. Reminders never stop or resend work.')), status);
    function number(label, min, max, initial) {
      const row = node('label', 'task-reminder-field', label);
      const input = node('input', 'modal-input');
      input.type = 'number';
      input.min = String(min);
      input.max = String(max);
      input.step = '1';
      input.value = initial ?? '';
      input.placeholder = min + '–' + max;
      row.append(input);
      card.append(row);
      return input;
    }
    const limit = number(t('每次请求最多尝试几个备用模型', 'Fallback attempts per request'), 0, 20, state.limit);
    const row = node('label', 'task-reminder-toggle');
    const pause = node('input');
    pause.type = 'checkbox';
    pause.checked = state.pause;
    row.append(pause, t('遇到限流时暂停自动备用', 'Pause automatic fallback on rate limits'));
    card.append(row, node('div', 'task-reminder-note', t('上限留空沿用项目配置。Pi 自身的重试不受影响。',
      'Leave blank to use project settings. Native Pi retries are unchanged.')));
    const stall = number(t('运行中无进展提醒（分钟）', 'No progress while running (min)'), 1, 1440, state.stall);
    const minutes = number(state.due ? t('重新计时（分钟，留空保留）', 'Replace timer (min, blank to keep)')
      : t('从现在起提醒我（分钟）', 'Remind me in (min)'), 1, 10080);
    const actions = node('div', 'modal-actions');
    const button = (text, cb, cls = '') => {
      const b = node('button', 'btn' + cls, text);
      b.type = 'button';
      b.onclick = cb;
      actions.append(b);
      return b;
    };
    const apply = values => {
      if (!current() || !service.save(key, values)) { status.textContent = statusText(null); return; }
      close();
      notify(values.clear ? t('已清除任务预算与提醒', 'Budget and reminders cleared')
        : t('已保存任务预算与提醒', 'Budget and reminders saved'), 'info');
    };
    const reset = button(t('全部清除', 'Clear all'), () => apply({ clear: true }), ' ghost');
    button(t('取消', 'Cancel'), close);
    const save = button(t('保存', 'Save'), () => {
      for (const input of [limit, stall, minutes]) if (!input.reportValidity()) return;
      const value = input => input.value === '' ? null : input.valueAsNumber;
      apply({ limit: value(limit), pause: pause.checked, stall: value(stall), minutes: value(minutes) });
    }, ' primary');
    card.append(actions);
    const refresh = () => {
      const next = current() ? service.read(key) : null;
      status.textContent = statusText(next);
      save.disabled = reset.disabled = !next;
    };
    refresh();
    tick = setInterval(refresh, 1000);
  }, () => clearInterval(tick), { className: 'task-reminder-dialog', labelledBy: 'task-reminder-title' });
}
