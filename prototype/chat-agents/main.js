import { $, t, h, input, button, tool, mark, icon, entries, makeChat, effortName, effortFor,
  roles, profileEntry, profileName, routeLabel } from './ui.js';
import { groupStatus, panel } from './panel.js';
import { dismiss, showModels, options, complete, completionKey } from './menus.js';
import { settings, resetPickers } from './settings.js';

const root = $('#preview');
const html = document.documentElement;
const narrow = matchMedia('(max-width: 900px)');
const projects = [
  { name: 'pi-GUI', chats: [makeChat(['精简模型选择器', 'Simplify model selection'], true),
    makeChat(['新会话', 'New chat']), makeChat(['调整侧栏布局', 'Sidebar spacing'])] },
  { name: 'Studio', chats: [makeChat(['首页动效', 'Homepage transitions']), makeChat(['整理设计规范', 'Design guidelines'])] },
];
let project = projects[0], chat = project.chats[0], page = '', sidebar = !narrow.matches;
let menuSearch = false, query = '';
function clearSearch() {
  menuSearch = false;
  query = '';
}
function setSearch(open) {
  if (open) {
    menuSearch = true;
    project.closed = false;
  } else clearSearch();
  $('.p-nav').replaceWith(nav());
  $(open ? '#filter' : '#searchChats').focus();
}
function setSidebar(open) {
  dismiss();
  sidebar = open;
  if (open) root.prepend(nav());
  else {
    clearSearch();
    $('.p-nav').remove();
  }
  const main = $('.p-main');
  main.inert = narrow.matches && !!(page || sidebar);
  main.querySelector('header').replaceWith(header());
  $(open ? '#hideNav' : '#showNav').focus({ preventScroll: true });
}
function choose(p, item) {
  project = p;
  chat = item;
  page = '';
  if (narrow.matches) sidebar = false;
  clearSearch();
  draw();
  $('#input').focus();
}
function newChat(p) {
  const item = makeChat(['新会话', 'New chat']);
  p.chats.unshift(item);
  p.closed = false;
  choose(p, item);
}
function configure() {
  dismiss();
  if (narrow.matches) { sidebar = false; clearSearch(); }
  chat.top = $('.p-scroll')?.scrollTop || 0;
  chat.source = null;
  root.replaceChildren(settings('agent', () => {
    resetPickers();
    for (const p of projects) p.chats.forEach(refreshProfiles);
    draw();
    $(narrow.matches && page ? '#collapse' : '#input').focus();
  }));
  $('#exitSettings').focus();
}
function nav() {
  const list = h('div', 'p-projects');
  function filter(refocus) {
    list.replaceChildren();
    for (const p of projects) {
      const items = p.chats.filter(c => t(...c.title).toLowerCase().includes(query.toLowerCase()));
      if (!items.length) continue;
      const label = button('p-line grow', p.name, () => {
        p.closed = !p.closed;
        if (p.closed && p === project && menuSearch) {
          clearSearch();
          search.value = '';
          search.replaceWith(find);
        }
        filter(p);
      },
        icon(p.closed ? 'chevronRight' : 'chevronDown', 12), icon('folder', 15), p.name);
      label.setAttribute('aria-expanded', String(!p.closed));
      list.append(h('div', 'p-project', label, tool('plus', t('新建会话', 'New chat'), () => newChat(p))));
      if (p === refocus) label.focus();
      if (p.closed) continue;
      for (const c of items) {
        const name = t(...c.title);
        const select = button('p-line p-chat' + (chat === c ? ' selected' : ''), name, () => choose(p, c),
          h('span', 'cut grow', name), c.members.some(m => m.state === 'question') ? h('i', 'p-dot question') : null);
        if (chat === c) select.setAttribute('aria-current', 'page');
        list.append(select);
      }
    }
    if (!list.children.length) list.append(h('p', 'p-empty', t('没有匹配的会话', 'No matching chats')));
  }
  const search = input('input', t('搜索会话…', 'Search chats…'), query);
  search.id = 'filter';
  search.oninput = () => { query = search.value; filter(); };
  const title = t('新建会话', 'New chat');
  const create = button('p-line', title, () => newChat(project), icon('edit'), title);
  create.id = 'newChat';
  const find = button('p-line', t('搜索会话', 'Search chats'), () => setSearch(true), icon('search'), t('搜索会话', 'Search chats'));
  find.id = 'searchChats';
  filter();
  const gear = button('p-line grow', t('设置', 'Settings'), configure, icon('settings'), t('设置', 'Settings'));
  gear.id = 'configure';
  return h('nav', 'p-nav', h('div', 'p-head', mark('pi', 19), h('strong', 'grow', 'pi-GUI'),
    tool('sidebarCollapse', t('收起侧栏', 'Hide projects'), () => setSidebar(false), 'hideNav')),
  create, menuSearch ? search : find, h('div', 'p-caption', t('项目', 'Projects')), list,
  h('div', 'p-bottom', gear, h('small', 'muted', t('离线原型', 'Offline preview'))));
}
function show(pageId) {
  const prior = page;
  page = pageId;
  if (narrow.matches) sidebar = false;
  draw();
  const target = page === 'list' ? $(`[data-member="${prior}"]`) || (prior === 'board' && $('#discuss')) || $('#collapse')
    : page ? $('#parent') : $(narrow.matches ? '#input' : '#collab');
  target?.focus({ preventScroll: true });
}
function header() {
  const theme = button('icon-btn', t('切换主题', 'Toggle theme'), () => {
    html.dataset.theme = html.dataset.theme === 'dark' ? 'light' : 'dark';
    theme.replaceChildren(mark(html.dataset.theme === 'dark' ? 'sun' : 'moon'));
  }, mark(html.dataset.theme === 'dark' ? 'sun' : 'moon'));
  theme.id = 'theme';
  const lang = button('p-lang', t('English', '中文'), () => {
    html.lang = t('en', 'zh-CN'); draw(); $('#lang').focus();
  }, t('EN', '中'));
  lang.id = 'lang';
  const collab = button('icon-btn' + (page ? ' selected' : ''), t('协作', 'Collaborate'), () => show(page ? '' : 'list'), mark('people', 18));
  collab.id = 'collab';
  collab.setAttribute('aria-expanded', String(!!page));
  return h('header', 'p-head', sidebar ? null : tool('sidebarExpand', t('项目', 'Projects'), () => setSidebar(true), 'showNav'),
    h('strong', 'cut', t(...chat.title)), h('span', 'p-path muted', '/', project.name), h('div', 'grow'), lang, theme, collab);
}
function disclosure(label, ...content) {
  const details = h('details', 'p-details', h('summary', '', icon('chevronRight', 13), label), ...content);
  return details;
}
function answer(route, ...blocks) {
  const label = route.role ? profileName(route.role) + ' · ' + route.row.name : route.row.name;
  const avatar = h('div', 'p-identity', mark(route.role?.icon || route.driver.id, 17), label);
  avatar.title = routeLabel(route);
  avatar.setAttribute('aria-label', avatar.title);
  return h('article', 'p-answer', avatar, ...blocks);
}
function sample() {
  const changes = h('details', 'p-changes', h('summary', '', icon('changes'), h('span', 'grow', t('修改了 2 个文件', 'Edited 2 files')),
    h('span', 'p-plus', '+24'), h('span', 'p-minus', '−38'), icon('chevronRight', 14)),
  ...['public/ui3-model-picker.js', 'public/ui3-model.css'].map((file, i) => h('div', 'p-file', icon('file', 14),
    h('span', 'grow cut', file), h('span', 'p-plus', i ? '+8' : '+16'), h('span', 'p-minus', i ? '−15' : '−23'))));
  return [h('div', 'p-mine', t('精简模型选择器。输入框里用图标区分 Agent，保留键盘操作。',
    'Simplify the model picker. Identify agents by icon and keep keyboard controls.')),
  answer(entries[0], disclosure(t('检查了 3 个文件 · 18 秒', 'Read 3 files · 18s'),
    h('code', '', 'ui3-model-picker.js · ui3-model.css · ui3-composer.css')),
  h('p', '', t('已把执行器和模型合并到一个菜单。输入框只显示图标、模型名和推理强度。',
    'Agents and models now share a menu. The composer shows an icon, model name and reasoning level.')),
  h('ul', '', h('li', '', t('左侧切换 Agent，右侧只列出它可用的模型。', 'Select an agent on the left to see its models.')),
    h('li', '', t('搜索覆盖全部 Agent，同名模型会标出来源。', 'Search across agents. Matching names include their source.'))), changes),
  h('div', 'p-mine', t('再看看窄窗口下的效果，找人一起检查。', 'Check the narrow layout with the team.')),
  answer(entries[0], h('p', '', t('已请审查员和测试工程师检查。你可以打开协作面板，直接回复他们。',
    'The reviewer and test engineer are checking it. Open collaboration to reply directly.')))];
}
function timeline() {
  const items = h('div', 'p-items', chat.sample ? sample() : []);
  if (!chat.sample && !chat.messages.length) {
    items.append(h('div', 'p-welcome', mark(chat.entry.role?.icon || chat.entry.driver.id, 30), h('h2', '', t('从哪里开始？', 'Where should we start?')),
      h('p', 'muted', t('选择模型，或输入 @ 邀请协作者。', 'Choose a model or type @ to invite a collaborator.'))));
  }
  for (const message of chat.messages) {
    items.append(h('div', 'p-mine', message.text));
    if (message.route) {
      const info = message.transfer ? disclosure(message.transfer, h('p', '', message.coverage)) : null;
      if (info) info.classList.add('p-transfer');
      items.append(answer(message.route, info, h('p', '', message.reply)));
    }
  }
  if (chat.members.length) {
    const label = t(`${chat.members.length} 位协作者`, chat.members.length === 1 ? '1 collaborator' : `${chat.members.length} collaborators`);
    const faces = h('span', 'p-faces', chat.members.slice(0, 3).map(m => h('span', '', mark(m.icon, 13))));
    const progress = button('p-summary', label + ' · ' + groupStatus(chat), () => show('list'), faces, h('strong', '', label),
      h('span', 'muted cut', groupStatus(chat)), icon('chevronRight', 13));
    progress.id = 'progress';
    items.append(progress);
  }
  return h('div', 'p-scroll', items);
}
// Only a selection from the menu binds an occurrence. Plain text is inert.
function intact(value, { start, token }) {
  const end = start + token.length;
  return value.slice(start, end) === token && (!start || /\s/.test(value[start - 1])) &&
    (end === value.length || /[\s,.:!?，。！？：]/u.test(value[end]));
}
// Refresh live selections, never sent routes or existing participant snapshots.
// Build from the old offsets so a longer name cannot move a later replacement.
function refreshProfiles(item) {
  if (item.entry.role) {
    const role = roles.find(r => r.id === item.entry.role.id);
    item.entry = profileEntry(role);
    item.effort = effortFor(item.entry, item.effort);
  }
  if (!item.mentions.length) return;
  let draft = '', cursor = 0;
  item.mentions = item.mentions.filter(m => intact(item.draft, m)).sort((a, b) => a.start - b.start);
  for (const m of item.mentions) {
    draft += item.draft.slice(cursor, m.start);
    cursor = m.start + m.token.length;
    m.start = draft.length;
    if (m.role) m.token = '@' + profileName(m.role, m.language);
    draft += m.token;
  }
  item.draft = draft + item.draft.slice(cursor);
}
function rebaseMentions(value, cursor, selection) {
  if (!chat.mentions.length) return;
  const old = chat.draft;
  // Anchor the unchanged suffix at the caret. An identical pasted prefix must
  // never take over an occurrence that was inside the replaced selection.
  const end = old.length - (value.length - cursor);
  if (end < (selection?.end ?? 0) || old.slice(end) !== value.slice(cursor)) {
    chat.mentions = [];
    return;
  }
  const limit = Math.min(selection?.start ?? cursor, cursor, end);
  let start = 0;
  while (start < limit && old[start] === value[start]) start++;
  chat.mentions = chat.mentions.filter(item => {
    if (item.start >= end) item.start += value.length - old.length;
    else if (item.start + item.token.length > start) return false;
    return intact(value, item);
  });
}
function submit() {
  const text = chat.draft.trim();
  if (!text) return;
  const route = chat.entry;
  const targets = [...new Map(chat.mentions.filter(item => intact(chat.draft, item))
    .map(item => [(item.member || item.role).id, item])).values()];
  if (!chat.sample && !chat.messages.length) chat.title = [text, text];
  if (targets.length) {
    for (const { member, role } of targets) {
      if (member) {
        member.messages.push(text); member.state = 'active'; member.summary = ['已收到补充说明', 'Follow-up received'];
      } else chat.members.push({ ...role, summary: ['正在阅读任务', 'Reading the task'], state: 'active',
        request: text, draft: '', messages: [] });
    }
    chat.messages.push({ text });
    page = targets.length > 1 ? 'list' : (targets[0].member || targets[0].role).id;
  } else {
    const previous = chat.messages.findLast(m => m.route)?.route || (chat.sample ? entries[0] : null);
    const count = chat.messages.length + (chat.sample ? 2 : 0);
    const seen = chat.seen.get(route.driver.id);
    const switched = previous && previous.driver.id !== route.driver.id;
    const transfer = switched && (seen === undefined ? t('已交接上下文', 'Context transferred') : t('已增量交接', 'Changes transferred'));
    const source = previous?.role ? profileName(previous.role) : previous?.driver.name;
    const coverage = t(`来自 ${source} 的 ${count - (seen || 0)} 轮对话。仅演示历史范围，未向模型发送数据。`,
      `${count - (seen || 0)} turns since last visit. This preview never sends data to a model.`);
    chat.messages.push({ text, route, transfer, coverage, reply: switched
      ? t('我会接着前面的讨论继续，保留已有的要求和分工。', 'I’ll continue with the existing requirements and assignments.')
      : t('已记录这条消息。当前为离线演示，没有调用真实模型。', 'Message recorded in this offline preview. No model was called.') });
    chat.seen.set(route.driver.id, count + 1);
  }
  chat.draft = ''; chat.mentions = [];
  draw(true);
  $(narrow.matches && page ? '#collapse' : '#input').focus();
}
function composer() {
  const editor = input('textarea', t('输入消息，@ 引用文件或邀请成员', 'Message, @ for files or collaborators'), chat.draft);
  editor.id = 'input'; editor.rows = 2;
  const send = button('mic-btn', t('发送', 'Send'), submit, icon('arrowUp'));
  send.id = 'btnSend'; send.disabled = !chat.draft.trim();
  const model = button('chip model-chip', routeLabel(chat.entry), () => showModels(model, chat.entry, entry => {
    chat.entry = entry;
    chat.effort = effortFor(entry, entry.role?.effort || chat.effort);
    draw(); $('#btnModel').focus({ preventScroll: true });
  }), mark(chat.entry.role?.icon || chat.entry.driver.id), h('span', 'cut', chat.entry.row.name), icon('chevronDown', 12));
  model.id = 'btnModel';
  model.setAttribute('aria-haspopup', 'dialog');
  let think;
  if (chat.entry.levels.length) {
    const current = effortName(chat.effort);
    think = button('chip', t('推理强度', 'Reasoning') + ' · ' + current, () => options(think,
      chat.entry.levels.map(key => [effortName(key), 'brain', () => {
        chat.effort = key; draw(); $('#btnThink').focus();
      }, key === chat.effort])), current, icon('chevronDown', 12));
    think.id = 'btnThink';
  }
  const plus = tool('plus', t('引用或邀请', 'Reference or invite'), () => {
    editor.focus();
    editor.setRangeText(editor.value && !/\s$/.test(editor.value) ? ' @' : '@', editor.value.length, editor.value.length, 'end');
    editor.dispatchEvent(new Event('input'));
  }, 'invite');
  let selection, composing;
  editor.onbeforeinput = () => { selection = { start: editor.selectionStart, end: editor.selectionEnd }; };
  const suggest = () => complete(editor, chat, item => {
    if (intact(chat.draft, item)) chat.mentions.push(item);
  });
  // Intermediate IME text may temporarily touch a token. Rebase once against
  // the original selection and the committed value, just like a single paste.
  editor.addEventListener('compositionstart', () => {
    dismiss();
    composing = { start: editor.selectionStart, end: editor.selectionEnd };
  });
  editor.addEventListener('compositionend', () => {
    selection = composing;
    composing = null;
    applyEdit();
  });
  editor.oninput = e => {
    if (!e.isComposing && !composing) applyEdit(e.inputType);
  };
  function applyEdit(inputType) {
    const prior = chat.mentions.length;
    rebaseMentions(editor.value, editor.selectionStart, selection);
    selection = null;
    chat.draft = editor.value;
    send.disabled = !chat.draft.trim();
    // Removing a binding can leave the caret at an unrelated literal @name.
    // Enter must not silently select that occurrence again.
    if (chat.mentions.length < prior || inputType?.startsWith('delete')) dismiss();
    else suggest();
  }
  editor.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229 || completionKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  };
  const el = h('div', 'p-composer composer', h('div', 'composer-box ds-composer-field', editor,
    h('div', 'composer-bar', h('div', 'cb-left', plus, model, think), h('div', 'cb-right', send))));
  el.id = 'chatComposer';
  return el;
}
function draw(bottom = false) {
  const top = chat.source === $('.p-scroll') ? chat.source?.scrollTop : chat.top;
  if ($('.p-scroll')) {
    const old = projects.flatMap(p => p.chats).find(c => c.source === $('.p-scroll'));
    if (old) { old.top = old.source.scrollTop; old.source = null; }
  }
  dismiss();
  const main = h('main', 'p-main', header(), timeline(), composer());
  root.replaceChildren(...(sidebar ? [nav()] : []), main);
  if (page) root.append(panel(chat, page, show, () => show(''), configure));
  main.inert = narrow.matches && !!(page || sidebar);
  chat.source = $('.p-scroll');
  chat.source.scrollTop = bottom ? chat.source.scrollHeight : top || 0;
}
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.key !== 'Escape') return;
  if ($('#exitSettings')) $('#exitSettings').click();
  else if (menuSearch && sidebar && (!page || e.target.closest('.p-nav'))) setSearch(false);
  else if (page) show(page === 'list' ? '' : 'list');
  else if (narrow.matches && sidebar) setSidebar(false);
});
narrow.addEventListener('change', () => {
  sidebar = !narrow.matches;
  if (!sidebar) clearSearch();
  if ($('.p-settings')) return;
  const focused = document.activeElement;
  const leavingNav = !sidebar && focused.closest('.p-nav');
  draw();
  const previous = focused.id && document.getElementById(focused.id);
  const fallback = page ? '#collapse' : leavingNav ? '#showNav' : focused.id === 'showNav' ? '#hideNav' : '#input';
  const target = previous && !previous.closest('[inert]') ? previous : $(fallback);
  target.focus({ preventScroll: true });
  if (target === previous && target.matches('textarea,input')) {
    target.setSelectionRange(focused.selectionStart, focused.selectionEnd, focused.selectionDirection);
  }
});
draw();
