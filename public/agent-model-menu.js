import { currentAnchor, openPop, closePop, isPopoverComposing, pop } from './ui/popover.js';
import { createIcon } from './ui/icons.js';
import { uiText as t } from './ui-language.js';
import { modelList } from './agent-model-list.js';
import { createAgentCatalogIcon } from './provider-management/brand-icon.js';

// Only exact route keys are preferences. Catalog rows, prompts, live
// capabilities and session identities must always come from the current host.
const storageKey = 'pi-gui.agent-model-favorites.v1';
const session = new WeakMap();
function favorites(doc) {
  if (session.has(doc)) return new Set(session.get(doc));
  try {
    const values = JSON.parse(doc.defaultView.localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(values)) return new Set(values.filter(v => typeof v === 'string' && v.length <= 1024).slice(0, 128));
  } catch { /* Storage can be disabled. Keep the menu usable in this window. */ }
  return new Set();
}

function store(doc, saved) {
  try {
    doc.defaultView.localStorage.setItem(storageKey, JSON.stringify([...saved]));
    session.delete(doc);
  } catch { session.set(doc, [...saved]); }
}

export function agentGlyph(agent) {
  return ({ 'pi-runtime': 'piBrand', pi: 'piBrand', codex: 'codexBrand', claude: 'claudeBrand',
    gemini: 'geminiBrand', opencode: 'opencodeBrand' })[agent] || 'layers';
}

export function createAgentIcon(id, size, ownerDocument = document) {
  return createAgentCatalogIcon(id, { ownerDocument, size }) || createIcon(agentGlyph(id), { size, ownerDocument });
}

export function openAgentModels({ anchor, el, directory, selected, onChoose, searchText, unavailable }) {
  if (currentAnchor() === anchor) return closePop({ restoreFocus: true });
  closePop({ immediate: true });
  const doc = anchor.ownerDocument;
  const icon = (name, size = 15) => createIcon(name, { size, ownerDocument: doc });
  const agentIcon = (id, size = 15) => createAgentIcon(id, size, doc);
  const menu = el('div', 'ac-model-menu');
  const current = () => currentAnchor() === anchor && menu.parentElement === pop && anchor.isConnected && !anchor.disabled;
  const button = (cls, title, action) => {
    const node = el('button', cls);
    node.type = 'button';
    node.title = title;
    node.setAttribute('aria-label', title);
    node.addEventListener('click', () => { if (current() && menu.contains(node)) action(); });
    return node;
  };
  const header = el('div', 'model-menu-search');
  const search = el('input', 'ui3-model-search ds-readable-placeholder');
  search.type = 'text';
  search.setAttribute('role', 'searchbox');
  search.dataset.conversation = 'search';
  search.placeholder = t('搜索模型或 Agent', 'Search models or agents');
  search.setAttribute('aria-label', search.placeholder);
  const clear = button('model-search-clear', t('清空搜索', 'Clear search'), () => reset());
  clear.append(icon('close', 13));
  header.append(icon('search'), search, clear);
  const body = el('div', 'model-menu-body');
  const rail = el('div', 'model-rail');
  const pane = el('div', 'model-pane');
  const status = el('div', 'ac-results');
  status.setAttribute('role', 'status');
  const list = el('div', 'model-pane-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', t('模型', 'Models'));
  pane.append(status, list);
  body.append(rail, pane);
  menu.append(header, body);
  const saved = favorites(doc);
  const all = modelList(directory.entries);
  menu.classList.toggle('ac-compact-menu', all.length <= 6);
  const available = new Set(all.map(item => item.entry.key));
  const sources = directory.agents.filter(a => all.some(item => item.entry.driver === a));
  let agent = available.has(selected?.key) ? selected.driver.id : sources[0]?.id || 'favorites';
  const items = () => [...list.querySelectorAll('.ac-model-option')];
  const focus = node => {
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'nearest' });
  };
  function reset(next = agent) {
    agent = next;
    search.value = '';
    render();
    focus(search);
  }
  for (const source of [{ id: 'favorites', name: t('收藏', 'Favorites') }, ...sources]) {
    const name = source.id === 'pi' ? t('隔离 Pi', 'Isolated Pi') : source.name;
    const node = button('model-rail-item', name, () => {
      reset(source.id);
      focus(node);
    });
    node.dataset.agent = source.id;
    node.append(source.id === 'favorites' ? icon('star') : agentIcon(source.id), el('span', 'model-rail-name', name));
    rail.append(node);
  }

  function render() {
    const query = search.value.trim();
    clear.hidden = !search.value;
    for (const node of rail.children) {
      const on = !query && node.dataset.agent === agent;
      node.classList.toggle('on', on);
      node.setAttribute('aria-pressed', String(on));
    }
    const rows = modelList(directory.entries, { agent, query, favorites: saved, searchText });
    const missing = query && unavailable(query);
    status.hidden = !query;
    status.textContent = query ? [rows.length ? t('匹配模型 ', 'Matching models ') + rows.length :
      t('没有匹配模型', 'No matching models'), missing].filter(Boolean).join(' · ') : '';
    const mixed = query || agent === 'favorites';
    list.replaceChildren();
    for (const { entry, favorite, source, label } of rows) {
      const { row, driver } = entry;
      const on = entry === selected;
      const line = el('div', 'ac-model-row');
      const title = [...new Set([driver.name, label, entry.provider?.name, row.id].filter(Boolean))].join(' · ');
      const pick = button('pop-item ui3-model-item ac-model-option' + (on ? ' on' : ''), title, () => {
        closePop({ restoreFocus: true });
        onChoose(entry);
      });
      pick.dataset.value = entry.value;
      pick.dataset.provider = row.provider;
      pick.dataset.agent = driver.id;
      pick.setAttribute('aria-current', String(on));
      const name = el('span', 'pi-text', label);
      pick.append(name);
      if (source) pick.append(el('span', 'pi-sub', source));
      if (mixed) line.append(agentIcon(driver.id));
      if (on) {
        const check = icon('check', 14);
        check.classList.add('pi-check');
        pick.append(check);
      }
      const star = button('icon-btn ac-favorite', (favorite ? t('取消收藏 ', 'Unpin ') : t('收藏 ', 'Pin ')) + title, () => {
        const index = [...list.children].indexOf(line);
        if (favorite) saved.delete(entry.key);
        else if (saved.size >= 128 || entry.key.length > 1024) {
          status.hidden = false;
          status.textContent = t('无法添加此收藏，请核对模型标识或收藏数量。', 'Check the model identifier or number of favorites.');
          return;
        } else saved.add(entry.key);
        store(doc, saved);
        render();
        focus((list.children[index] || list.lastElementChild)?.querySelector('.ac-favorite') || search);
      });
      star.setAttribute('aria-pressed', String(favorite));
      star.append(icon('star', 14));
      line.append(pick, star);
      list.append(line);
    }
    if (!query && agent === 'favorites') {
      const stale = [...saved].filter(key => !available.has(key));
      if (stale.length) {
        const label = t('移除当前不可用的收藏', 'Remove unavailable favorites') + ' (' + stale.length + ')';
        const remove = button('btn tiny ghost ac-remove-stale', label, () => {
          stale.forEach(key => saved.delete(key));
          store(doc, saved);
          reset();
        });
        remove.textContent = label;
        list.append(remove);
      }
      if (!rows.length) list.append(el('div', 'model-menu-empty', all.length
        ? t('点模型旁的星标收藏', 'Star a model to add it here')
        : t('没有可用模型，请重新检测或查看参数与能力。', 'No models available. Check again or review capabilities.')));
    }
  }

  const filter = event => { if (current() && !isPopoverComposing(event)) render(); };
  search.addEventListener('input', filter);
  search.addEventListener('compositionend', filter);
  menu.addEventListener('keydown', event => {
    if (!current()) return;
    const { key, target } = event;
    if (isPopoverComposing(event)) {
      if (key === 'Escape') event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (key === 'Escape' && search.value) {
      event.preventDefault();
      event.stopPropagation();
      reset();
      return;
    }
    const inRail = rail.contains(target);
    const rows = inRail ? [...rail.children] : target.matches('.ac-favorite')
      ? [...list.querySelectorAll('.ac-favorite')] : items();
    const index = rows.indexOf(target);
    let next;
    if (target === search && key === 'Enter') {
      event.preventDefault();
      rows[0]?.click();
      return;
    }
    if (key === 'ArrowDown') next = rows[(index + 1) % rows.length];
    else if (key === 'ArrowUp') next = index <= 0 ? rows.at(-1) : rows[index - 1];
    else if (target === search) return;
    else if (key === 'Home') next = rows[0];
    else if (key === 'End') next = rows.at(-1);
    else if (key === 'ArrowLeft') next = target.matches('.ac-favorite') ? target.previousElementSibling
      : rail.querySelector('.on') || rail.firstElementChild;
    else if (key === 'ArrowRight') {
      if (inRail && (target.dataset.agent !== agent || search.value)) reset(target.dataset.agent);
      next = inRail ? items()[0] || list.querySelector('button') || target : target.nextElementSibling;
    }
    else return;
    event.preventDefault();
    event.stopPropagation();
    focus(next);
  });
  render();
  pop.replaceChildren(menu);
  openPop(anchor, { model: true, align: 'left', focus: false });
  pop.setAttribute('aria-label', search.placeholder);
  search.focus({ preventScroll: true });
  list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}

export function closeAgentModels(anchor) {
  if (currentAnchor() === anchor) {
    closePop({ immediate: true, restoreFocus: pop.contains(anchor.ownerDocument.activeElement) });
  }
}
