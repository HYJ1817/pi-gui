import { createIcon } from './ui/icons.js';
import { toast } from './ui/toast.js';
import { createSelectionMotion } from './ui/selection-motion.js';
import { createPicker } from './ui/picker.js';

export function browserProfileName(profile) {
  if (profile.id === 'default') return '默认';
  if (profile.id === 'incognito') return '临时浏览';
  return profile.name;
}

function iconButton(icon, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(createIcon(icon));
  return button;
}

function titleOf(tab) {
  if (tab.title) return tab.title;
  try { return new URL(tab.url).hostname || '新标签页'; }
  catch { return '新标签页'; }
}

export function createBrowserTabsToolbar(bridge, viewport) {
  const row = document.createElement('div');
  row.className = 'runtime-browser-tabs';
  const list = document.createElement('div');
  list.className = 'runtime-browser-tablist';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', '网页标签页');
  const add = iconButton('plus', '新建标签页');
  add.classList.add('runtime-browser-add');
  row.append(list, add);
  viewport.setAttribute('role', 'tabpanel');

  const profilePicker = createPicker({
    label: '浏览器 Profile',
    fallbackLabel: 'Profile 不可用',
    disabled: true,
    tabBehavior: 'advance',
    className: 'runtime-browser-profile',
    triggerClassName: 'runtime-browser-profile-trigger',
    onSelect: async (profileId) => {
      const current = tabs.find(tab => tab.id === activeId);
      await create(profileId, current?.url);
      return false;
    },
  });
  const profile = profilePicker.element;
  profile.title = '选择 Profile 会用它打开新标签页';
  const items = new Map();
  let tabs = [], activeId = null, profileData = null, creating = false, disposed = false;
  const selectionMotion = createSelectionMotion(list, {
    selectedSelector: '.runtime-browser-tab.is-active',
    kind: 'browser',
  });

  function paintProfile() {
    const current = tabs.find(tab => tab.id === activeId);
    const id = current?.profileId ?? profileData?.defaultProfileId;
    profilePicker.setOptions(
      (profileData?.profiles || []).map(item => ({ value: item.id, label: browserProfileName(item) })),
      { value: id || '', disabled: creating || profileData?.available !== true },
    );
    add.disabled = creating;
  }

  async function run(operation, message) {
    try {
      if ((await operation())?.ok) return true;
    } catch { /* Show a localized action error. */ }
    if (!disposed) toast(message, 'warn');
    return false;
  }

  async function create(profileId, url) {
    if (creating) return;
    creating = true;
    paintProfile();
    try {
      const result = await bridge.createTab(profileId);
      if (!result?.ok) throw Error();
      if (url && !disposed) await run(() => bridge.navigate(url, result.tabId), '无法打开网页');
    } catch {
      if (!disposed) toast('无法新建标签页', 'warn');
    } finally {
      creating = false;
      if (!disposed) paintProfile();
    }
  }

  function select(id) {
    return run(() => bridge.selectTab(id), '无法切换标签页');
  }

  function close(id) {
    return run(() => bridge.closeTab(id), '无法关闭标签页');
  }

  function makeItem(id) {
    const group = document.createElement('div');
    group.className = 'runtime-browser-tab';
    group.setAttribute('role', 'presentation');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'runtime-browser-tab-label';
    button.id = `runtime-browser-tab-${id}`;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', viewport.id);
    const icon = document.createElement('span');
    icon.className = 'runtime-browser-favicon';
    const label = document.createElement('span');
    label.className = 'runtime-browser-tab-title';
    button.append(icon, label);
    button.onclick = () => { void select(id); };
    const remove = iconButton('close', '关闭标签页');
    remove.onclick = () => { void close(id); };
    group.append(button, remove);
    list.append(group);
    return { group, button, icon, label, remove, favicon: null };
  }

  function update({ tabs: next = [], activeTabId } = {}) {
    const oldActive = activeId;
    selectionMotion.capture();
    activeId = activeTabId;
    tabs = next;
    let needsFocus = false;
    for (const [id, item] of items) {
      if (tabs.some(tab => tab.id === id)) continue;
      needsFocus ||= item.group.contains(document.activeElement);
      item.group.remove();
      items.delete(id);
    }
    for (const tab of tabs) {
      const item = items.get(tab.id) || makeItem(tab.id);
      items.set(tab.id, item);
      const title = titleOf(tab);
      if (item.label.textContent !== title) item.label.textContent = title;
      item.button.title = title;
      item.remove.setAttribute('aria-label', `关闭 ${title}`);
      const selected = tab.id === activeId;
      item.button.setAttribute('aria-selected', String(selected));
      item.button.tabIndex = selected ? 0 : -1;
      item.group.classList.toggle('is-active', selected);
      item.group.classList.toggle('is-loading', tab.loading === true);
      const favicon = /^data:image\/(?:png|x-icon|vnd\.microsoft\.icon|webp|jpeg|gif);base64,/.test(tab.favicon || '') ? tab.favicon : '';
      if (item.favicon !== favicon) {
        item.favicon = favicon;
        const image = favicon ? document.createElement('img') : createIcon('globe');
        if (favicon) {
          image.alt = '';
          image.onerror = () => { if (image.parentNode === item.icon) item.icon.replaceChildren(createIcon('globe')); };
          image.src = favicon;
        }
        item.icon.replaceChildren(image);
      }
    }
    const selected = items.get(activeId)?.button;
    if (selected) viewport.setAttribute('aria-labelledby', selected.id);
    else viewport.removeAttribute('aria-labelledby');
    if (needsFocus) (selected || add).focus({ preventScroll: true });
    if (oldActive !== activeId) selected?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    selectionMotion.sync({ animate: oldActive !== null && oldActive !== activeId });
    paintProfile();
  }

  list.onkeydown = async event => {
    const ids = tabs.map(tab => tab.id);
    const index = ids.findIndex(id => items.get(id).button === event.target);
    if (index < 0) return;
    if (event.key === 'Delete') {
      event.preventDefault();
      await close(ids[index]);
      return;
    }
    const offsets = { ArrowLeft: -1, ArrowRight: 1 };
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1
      : event.key in offsets ? (index + offsets[event.key] + ids.length) % ids.length : -1;
    if (next < 0) return;
    event.preventDefault();
    if (await select(ids[next])) items.get(ids[next])?.button.focus();
  };
  add.onclick = () => { void create(tabs.find(tab => tab.id === activeId)?.profileId); };

  return {
    row, profile, update, activeId: () => activeId,
    setProfiles(data) {
      profileData = data;
      paintProfile();
    },
    dispose() { disposed = true; selectionMotion.dispose(); profilePicker.destroy(); },
  };
}
