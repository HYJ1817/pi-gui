import { pop, openPop, closePop, currentAnchor, popVisible, isPopoverComposing } from '../../public/ui/popover.js';
import { modelList } from '../../public/agent-model-list.js';
import { h, t, button, icon, mark, input, entries, drivers, favorites, roles, profileName, profileEntry, routeLabel } from './ui.js';

export const dismiss = () => closePop({ immediate: true });
function toggle(target) {
  const open = popVisible() && currentAnchor() === target;
  dismiss();
  pop.replaceChildren();
  pop.onkeydown = null;
  pop.onfocusout = null;
  return !open;
}
function move(e, nodes) {
  if (e.isComposing || !nodes.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  if (e.target.matches('input,textarea') && ['Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const index = nodes.indexOf(e.target);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? nodes.length - 1 : e.key === 'ArrowDown'
    ? (index + 1) % nodes.length : index <= 0 ? nodes.length - 1 : index - 1;
  nodes[next].focus();
}
function protectTab(anchor) {
  pop.onfocusout = e => {
    if (e.relatedTarget && !pop.contains(e.relatedTarget) && e.relatedTarget !== anchor && currentAnchor() === anchor) dismiss();
  };
}
function leaveMenu(e, anchor, first, last) {
  if (e.key !== 'Tab' || e.target !== (e.shiftKey ? first : last)) return false;
  e.preventDefault();
  dismiss();
  const next = anchor.nextElementSibling || document.querySelector('#btnSend:enabled');
  (e.shiftKey ? anchor : next || anchor).focus();
  return true;
}
export function showModels(target, selected, select) {
  if (!toggle(target)) return;
  const profiles = roles.map(profileEntry);
  // An unpinned current profile stays navigable. A star saves an exact route
  // independently of whether its profile is pinned to the left column.
  const listed = p => p.role.pinned || p.role.id === selected.role?.id;
  const sources = [{ id: 'favorites', name: t('收藏', 'Favorites'), icon: 'star' }, ...drivers,
    ...profiles.filter(listed).map(p => ({ ...p.driver, icon: p.role.icon, profile: true }))];
  let agent = selected.driver.id;
  const search = input('input', t('搜索所有模型…', 'Search all models…'));
  search.className = 'ui3-model-search';
  const rail = h('div', 'model-rail p-agents');
  const list = h('div', 'model-pane-list');
  for (const [group, label] of [[rail, t('选择 Agent', 'Agents')], [list, t('选择模型', 'Models')]]) {
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
  }
  const currentGroup = () => [...rail.children].find(row => row.dataset.agent === agent);
  function switchGroup(id) {
    search.value = '';
    agent = id;
    paint();
    list.scrollTop = 0;
  }
  function paint() {
    const query = search.value.trim();
    rail.replaceChildren(...sources.map(source => {
      const active = agent === source.id && !query;
      const row = button('model-rail-item' + (active ? ' on' : ''), source.name, () => {
        switchGroup(source.id);
        currentGroup().focus();
      }, mark(source.icon || source.id, 15), h('span', source.profile ? 'p-profile-name' : 'model-rail-name', source.name));
      row.dataset.agent = source.id;
      row.setAttribute('aria-pressed', String(active));
      return row;
    }));
    const visible = profiles.filter(p => listed(p) || favorites.has(p.key));
    const rows = modelList([...entries, ...visible], { agent, query, favorites: [...favorites] });
    list.replaceChildren(...rows.map(({ entry, label, source, favorite }) => {
      const active = selected.key === entry.key;
      const title = routeLabel(entry);
      const mixed = !!query || agent === 'favorites';
      const agentName = entry.driver.name;
      // A user-supplied profile name can itself contain the separator.
      const includesAgent = source === agentName || source.endsWith(' · ' + agentName);
      const detail = mixed && !includesAgent ? [agentName, source].filter(Boolean).join(' · ') : source;
      const text = h('span', 'p-choice-text', h('span', 'cut', label), detail ? h('small', '', detail) : null);
      const selectRow = button('choice' + (active ? ' chosen' : ''), title, () => {
        closePop({ restoreFocus: true });
        select(entry);
      }, text, active ? icon('check', 14) : null);
      if (mixed) text.classList.add('stacked');
      selectRow.setAttribute('aria-pressed', String(active));
      const star = button('bookmark' + (favorite ? ' saved' : ''), (favorite ? t('取消收藏 ', 'Remove from favorites: ') : t('收藏 ', 'Add to favorites: ')) + title, () => {
        const pos = [...list.children].indexOf(star.parentNode);
        if (favorite) favorites.delete(entry.key); else favorites.add(entry.key);
        paint();
        (list.children[Math.min(pos, list.children.length - 1)]?.querySelector('button.bookmark') || search).focus();
      }, mark('star', 14));
      star.setAttribute('aria-pressed', String(favorite));
      return h('div', 'pick-row', selectRow, star);
    }));
    if (!rows.length) list.append(h('div', 'model-menu-empty', query ? t('没有匹配的模型', 'No matching models') : t('点击模型旁的星标即可收藏', 'Star a model to save it here')));
  }
  pop.append(h('div', 'model-menu-search', icon('search', 15), search),
    h('div', 'model-menu-body', rail, h('div', 'model-pane', list)));
  search.oninput = e => { if (!isPopoverComposing(e)) paint(); };
  search.addEventListener('compositionend', paint);
  paint();
  pop.onkeydown = e => {
    if (isPopoverComposing(e)) return;
    const inRail = rail.contains(e.target);
    const choices = [...list.querySelectorAll(e.target.matches('.bookmark') ? '.bookmark' : '.choice')];
    if (leaveMenu(e, target, search, list.querySelector('.pick-row:last-child .bookmark') || rail.lastElementChild)) return;
    if (e.key === 'Enter' && e.target === search) { e.preventDefault(); choices[0]?.click(); }
    else if (e.key === 'ArrowRight' && inRail) {
      e.preventDefault();
      if (search.value || agent !== e.target.dataset.agent) switchGroup(e.target.dataset.agent);
      (list.querySelector('.chosen') || list.querySelector('.choice') || currentGroup()).focus();
    } else if (e.key === 'ArrowLeft' && list.contains(e.target)) {
      e.preventDefault();
      currentGroup()?.focus();
    } else move(e, inRail ? [...rail.children] : choices);
  };
  openPop(target, { model: true, align: 'left', focus: false });
  currentGroup()?.scrollIntoView({ block: 'nearest' });
  list.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' });
  pop.setAttribute('aria-label', t('选择 Agent 和模型', 'Choose an agent and model'));
  protectTab(target);
  search.focus();
}

export function options(target, rows) {
  if (!toggle(target)) return;
  for (const [title, glyph, action, selected] of rows) {
    const option = button('pop-item' + (selected ? ' on' : ''), title, () => {
      closePop({ restoreFocus: true });
      action();
    }, mark(glyph, 15), h('span', 'pi-text', title), selected ? icon('check', 14) : null);
    option.setAttribute('aria-pressed', String(selected));
    pop.append(option);
  }
  pop.onkeydown = e => {
    if (!isPopoverComposing(e) && !leaveMenu(e, target, pop.firstElementChild, pop.lastElementChild)) move(e, [...pop.children]);
  };
  openPop(target, { align: 'left', motion: true });
  pop.setAttribute('aria-label', t('推理强度', 'Reasoning'));
  protectTab(target);
}
export function complete(editor, chat, added) {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(editor.value.slice(0, editor.selectionStart));
  if (!match) {
    if (currentAnchor() === editor) dismiss();
    return;
  }
  const query = match[1].toLowerCase();
  const end = editor.selectionStart;
  const groups = [
    [t('会话成员', 'Participants'), chat.members.map(m => ({ label: profileName(m), icon: m.icon, member: m }))],
    [t('邀请角色', 'Invite'), roles.filter(r => !chat.members.some(m => m.id === r.id)).map(r => ({ label: profileName(r), icon: r.icon, role: r }))],
    [t('项目文件', 'Files'), ['public/ui3-model.css', 'public/ui3-model-picker.js', 'docs/ui/design-system.md'].map(label => ({ label, icon: 'file' }))],
  ];
  dismiss();
  pop.replaceChildren();
  pop.onfocusout = null;
  for (const [group, items] of groups) {
    const results = items.filter(item => item.label.toLowerCase().includes(query));
    if (!results.length) continue;
    pop.append(h('div', 'suggest-title', group));
    for (const item of results) {
      const row = button('pop-item', item.label, () => {
        dismiss();
        if (editor.selectionStart !== end || editor.selectionEnd !== end) return;
        const token = (item.member || item.role ? '@' : '') + item.label;
        editor.setRangeText(token + ' ', end - match[1].length - 1, end, 'end');
        editor.focus();
        editor.dispatchEvent(new Event('input'));
        if (item.member || item.role) added({ role: item.role, member: item.member, language: document.documentElement.lang,
          token, start: end - match[1].length - 1 });
      }, mark(item.icon, 15), h('span', 'pi-text', item.label));
      row.dataset.kind = item.member ? 'member' : item.role ? 'role' : 'file';
      if (item.member || item.role) row.dataset.id = (item.member || item.role).id;
      pop.append(row);
    }
  }
  if (!pop.children.length) return;
  pop.onkeydown = e => move(e, [...pop.querySelectorAll('button')]);
  openPop(editor, { align: 'left', motion: true, focus: false });
  pop.setAttribute('aria-label', t('引用或邀请', 'Reference or invite'));
  protectTab(editor);
}
export function completionKey(e) {
  if (currentAnchor() !== e.target || !popVisible() || e.isComposing) return false;
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) dismiss();
  if (['ArrowUp', 'ArrowDown', 'Tab', 'Enter'].includes(e.key)) {
    e.preventDefault();
    const choices = [...pop.querySelectorAll('button')];
    if (e.key === 'Tab' || e.key === 'Enter') choices[0]?.click();
    else move(e, choices);
    return true;
  }
  return false;
}
