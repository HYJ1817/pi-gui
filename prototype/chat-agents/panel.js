import { $, h, t, icon, mark, button, tool, input, profileName } from './ui.js';

const statuses = {
  question: ['等你回复', 'Needs you'], active: ['进行中', 'Working'], done: ['已完成', 'Done'], paused: ['已停止', 'Stopped'],
};
export function groupStatus(chat) {
  if (chat.members.some(m => m.state === 'question')) return t('有问题待确认', 'Needs you');
  const active = chat.members.filter(m => m.state === 'active').length;
  if (active) return t(`${active} 人进行中`, `${active} working`);
  return chat.members.some(m => m.state === 'paused') ? t('部分已停止', 'Some stopped') : t('全部完成', 'All done');
}
export function panel(chat, page, navigate, back, settings) {
  const board = page === 'board';
  const member = chat.members.find(m => m.id === page);
  const title = board ? t('团队讨论', 'Discussion') : member ? profileName(member) : t('协作', 'Collaboration');
  const head = h('div', 'p-head', page !== 'list' ? tool('chevronLeft', t('返回成员列表', 'Back to participants'), () => navigate('list'), 'parent') : null,
    member ? mark(member.icon) : null, h('strong', 'cut grow', title),
    tool('close', t('关闭协作', 'Close panel'), back, 'collapse'));
  const dock = h('aside', 'p-dock', head);
  dock.id = 'rightPane';
  dock.setAttribute('aria-label', title);
  if (page === 'list') {
    const list = h('div', 'p-members');
    if (!chat.members.length) list.append(h('p', 'p-empty', t('在主对话输入 @ 邀请成员。', 'Type @ in chat to invite someone.')));
    for (const [state, label] of Object.entries(statuses)) {
      const group = chat.members.filter(m => m.state === state);
      if (!group.length) continue;
      list.append(h('div', 'p-caption', t(...label), h('span', '', String(group.length))));
      for (const m of group) {
        const name = profileName(m);
        const row = button('p-member', [name, t(...label), t(...m.summary)].join(' · '), () => navigate(m.id),
          h('span', 'p-avatar ' + state, mark(m.icon, 17)),
          h('span', 'grow', h('strong', 'cut', name), h('span', 'cut muted', t(...m.summary))), icon('chevronRight', 14));
        row.dataset.member = m.id;
        list.append(row);
      }
    }
    const bottom = h('div', 'p-foot');
    if (chat.members.length > 1) {
      const group = button('p-line', t('团队讨论', 'Discussion'), () => navigate('board'), mark('people', 17),
        h('span', 'grow', t('团队讨论', 'Discussion')), icon('chevronRight', 14));
      group.id = 'discuss';
      bottom.append(group);
    }
    bottom.append(button('p-line muted', t('管理角色', 'Manage roles'), settings, icon('settings'), t('管理角色', 'Manage roles')));
    dock.append(list, bottom);
    return dock;
  }
  const channel = member || chat.board;
  const body = h('div', 'p-notes grow');
  function post(name, text, mine = false) {
    body.append(h('div', mine ? 'p-mine' : 'p-note', mine ? null : h('strong', 'p-author', name), h('div', '', text)));
  }
  if (board && chat.sample) {
    post(profileName(chat.members[0]), t('模型菜单已合并，收藏可以跨 Agent 使用。', 'The picker now shares favorites across agents.'));
    post(profileName(chat.members[1]), t('窄窗只显示图标和模型名。大家对图标的最小尺寸有建议吗？', 'Any suggestions for the minimum icon size on narrow screens?'));
    post(profileName(chat.members[2]), t('我来检查 700 像素宽度下的键盘导航。', 'I will check keyboard navigation at 700 pixels.'));
  } else if (member) {
    body.append(h('div', 'p-meta', mark(member.entry.driver.id), member.entry.row.name, ' · ', t(...statuses[member.state])));
    if (member.request) post('', member.request, true);
    else post(title, t(...member.initial));
  }
  for (const text of channel.messages) post('', text, true);
  const editor = input('textarea', board ? t('发送到团队讨论…', 'Send to discussion…') : t(`给${title}发消息…`, `Message ${title}…`), channel.draft);
  editor.rows = 2;
  editor.id = 'reply';
  function submit() {
    const text = editor.value.trim();
    if (!text) return;
    channel.messages.push(text);
    channel.draft = '';
    if (member) {
      member.state = 'active';
      member.summary = [ '已收到补充说明', 'Follow-up received' ];
    }
    navigate(page);
    $('#reply').focus();
  }
  const send = tool('arrowUp', t('发送回复', 'Send reply'), submit, 'replySend');
  send.disabled = !editor.value.trim();
  editor.oninput = () => { channel.draft = editor.value; send.disabled = !editor.value.trim(); };
  editor.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !e.shiftKey) { e.preventDefault(); submit(); }
  };
  const bottom = h('div', 'p-foot');
  if (member && member.state === 'active') bottom.append(button('p-line muted', t('停止任务', 'Stop task'), () => {
    member.state = 'paused'; member.summary = ['可发送消息继续', 'Send a message to continue']; navigate(page);
  }, icon('stop', 14), t('停止任务', 'Stop task')));
  bottom.append(h('div', 'p-reply ds-composer-field', editor, send));
  dock.append(body, bottom);
  requestAnimationFrame(() => { body.scrollTop = body.scrollHeight; });
  return dock;
}
