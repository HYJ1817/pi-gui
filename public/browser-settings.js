import { fetchProjects } from './api.js';
import { browserProfileName } from './browser-tabs-toolbar.js';
import { openActionMenu, closeActionMenu } from './ui/action-menu.js';
import { createIcon } from './ui/icons.js';
import { confirmModal, openModal } from './ui/modal.js';
import { createSettingsCard, createSettingsRow, createSettingsToggle } from './ui/primitives.js';
import { createPicker } from './ui/picker.js';

const accessOptions = [['inherit', '继承'], ['on', '开启'], ['off', '关闭']];
const readAccess = value => value === null ? 'inherit' : value ? 'on' : 'off';
const errors = {
  profile_in_use: '请先关闭使用此 Profile 的所有标签页。',
  profile_busy: '此 Profile 正在清理，请稍后重试。',
  invalid_profile: '请输入有效的 Profile 名称。',
  cdp_unavailable: '会话尚未连接，暂时无法授权。',
  stale_runtime: '会话已变化，请重新打开浏览器设置。',
};

function text(tag, copy = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = copy;
  node.className = className;
  return node;
}

function button(label, action, className = 'btn') {
  const node = text('button', label, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function picker(label, options, change, field) {
  const picker = createPicker({
    label,
    value: options[0]?.[0] || '',
    options: options.map(([value, copy]) => ({ value, label: copy })),
    disabled: true,
    field,
    className: 'browser-settings-picker',
    tabBehavior: 'advance',
    onSelect: change,
  });
  picker.trigger.id = field;
  return picker;
}

export function openBrowserSettings({ present, project: initialProject, session, api = window.piGuiDesktop?.runtimeBrowser, getProjects = fetchProjects }) {
  let active = true;
  const off = [];
  return present(card => {
    card.append(text('h2', '浏览器', 'settings-page-title'));
    if (!api) {
      card.append(text('p', '浏览器设置仅在桌面版可用。', 'settings-description'));
      return;
    }
    let profileData, preferences, access, sessionAccess, connected = false, projectId = initialProject || '';
    let saving = false, accessRevision = 0, profileRevision = 0, preferenceRevision = 0;
    const feedback = text('p', '', 'browser-settings-feedback');
    feedback.setAttribute('role', 'status');
    const sessionProject = session?.projectId || initialProject;
    const projectNames = new Map();
    const projectDetail = text('span', '');
    const sessionDetail = text('span', session ? '正在读取…' : '打开会话后可授权');
    const global = createSettingsToggle({ ariaLabel: '全局默认 Agent 浏览权限', disabled: true,
      onChange: value => { void setAccess('global', value); } });
    const projectPicker = picker('项目', [], value => {
      projectId = value;
      access = null;
      paintAccess();
      void loadAccess();
      return true;
    }, 'browserSettingsProject');
    const project = picker('项目权限覆盖', accessOptions, changeOverride('project'), 'browserSettingsProjectAccess');
    const temporary = picker('当前会话临时授权', accessOptions, changeOverride('session'), 'browserSettingsSessionAccess');
    const linkTarget = picker('会话网页链接', [['system', '系统浏览器'], ['workbench', '浏览器工作台']],
      value => savePreference('linkTarget', value), 'browserSettingsLinkTarget');
    const reveal = createSettingsToggle({ ariaLabel: 'Agent 打开网页时自动展示', disabled: true,
      onChange: value => { void savePreference('autoShowAgent', value); } });
    const previewAutoShow = createSettingsToggle({ ariaLabel: '自动显示实时小窗', disabled: true,
      id: 'browserSettingsLivePreviewAutoShow', onChange: value => { void savePreference('livePreviewAutoShow', value); } });
    const previewExpanded = picker('实时小窗默认状态', [['expanded', '展开'], ['collapsed', '收起']],
      value => savePreference('livePreviewDefaultExpanded', value === 'expanded'), 'browserSettingsLivePreviewDefaultExpanded');
    const previewSize = picker('实时小窗尺寸', [['small', '小'], ['medium', '中'], ['large', '大']],
      value => savePreference('livePreviewSize', value), 'browserSettingsLivePreviewSize');
    const previewRetain = createSettingsToggle({ ariaLabel: '任务结束保留画面', disabled: true,
      id: 'browserSettingsLivePreviewRetainLastFrame', onChange: value => { void savePreference('livePreviewRetainLastFrame', value); } });
    const previewReopen = picker('收起后自动恢复', [['next-task', '下一任务'], ['never', '不自动恢复']],
      value => savePreference('livePreviewReopen', value), 'browserSettingsLivePreviewReopen');
    for (const picker of [projectPicker, project, temporary, linkTarget, previewExpanded, previewSize, previewReopen]) {
      off.push(() => picker.destroy());
    }
    const profileRows = document.createElement('div');
    const profileStatus = text('p', '正在读取…', 'browser-settings-feedback');
    profileStatus.setAttribute('role', 'status');
    const create = button('新建 Profile', () => editProfile());
    create.id = 'browserSettingsCreateProfile';
    create.disabled = true;
    const row = (label, control, detail) => createSettingsRow({ label, control, detail, flat: true, divider: false });
    card.append(
      createSettingsCard({ title: 'Agent 浏览权限', children: [
        row('全局默认', global),
        row('项目', projectPicker),
        row('项目覆盖', project, projectDetail),
        row('当前会话临时授权', temporary, sessionDetail),
      ] }),
      createSettingsCard({ title: 'Profile', action: create, children: [profileRows, profileStatus] }),
      createSettingsCard({ title: '浏览行为', children: [row('会话网页链接', linkTarget), row('Agent 打开网页时自动展示', reveal)] }),
      createSettingsCard({ title: '实时小窗', children: [row('自动显示', previewAutoShow), row('默认状态', previewExpanded),
        row('尺寸', previewSize), row('任务结束保留画面', previewRetain), row('收起后自动恢复', previewReopen)] }),
      feedback,
    );

    async function call(method, ...args) {
      try { return await api[method](...args); }
      catch { return { ok: false }; }
    }
    function show(message, failed = false) {
      feedback.textContent = message;
      feedback.classList.toggle('is-error', failed);
    }
    function paintAccess() {
      global.setChecked(access?.global === true);
      global.setDisabled(saving || access?.available !== true);
      projectPicker.setDisabled(saving);
      project.setDisabled(saving || !projectId || access?.available !== true);
      if (access) project.setValue(readAccess(access.project));
      temporary.setOptions(accessOptions.map(([value, label]) => ({
        value, label, disabled: value === 'on' && !connected,
      })), { disabled: saving || !sessionAccess });
      if (sessionAccess) temporary.setValue(readAccess(sessionAccess.session));
      const selected = projectNames.get(projectId) || '所选项目';
      projectDetail.textContent = !projectId ? '未选择项目' : !access?.available ? selected
        : `${selected} · ${access.project == null ? '继承全局默认' : '覆盖全局默认'}`;
      if (!sessionAccess) {
        sessionDetail.textContent = session ? '会话当前不可用' : '打开会话后可授权';
        return;
      }
      // 配置选择器只切换上方项目覆盖。临时权限始终属于打开设置时捕获的会话。
      const owner = projectNames.get(sessionProject) || '原会话所在项目';
      const source = sessionAccess.session != null ? '仅本次会话，选「继承」可恢复'
        : sessionAccess.project != null ? '继承项目设置' : '继承全局默认';
      const effective = !connected ? 'Agent 尚未连接' : sessionAccess.effective ? '已开启' : '已关闭';
      sessionDetail.textContent = `${owner} · ${effective} · ${source}`;
    }
    async function loadAccess() {
      const revision = ++accessRevision;
      const result = await call('access', null, projectId);
      if (!active || revision !== accessRevision) return;
      access = result?.ok ? result : null;
      if (!access?.available) show('无法读取浏览权限。', true);
      paintAccess();
    }
    function changeOverride(level) {
      return value => setAccess(level, value === 'inherit' ? null : value === 'on');
    }
    async function setAccess(level, value) {
      if (saving) return false;
      const control = document.activeElement;
      saving = true;
      show('');
      paintAccess();
      paintPreferences();
      const result = await call('setAccess', level === 'session' ? session : null, level, value, projectId);
      if (!active) return false;
      if (result?.ok) {
        if (level === 'session') sessionAccess = result.access;
        else access = result;
      } else show(errors[result?.code] || '无法保存浏览权限。', true);
      saving = false;
      paintAccess();
      paintPreferences();
      if (document.activeElement === document.body) control?.focus();
      return result?.ok === true;
    }
    function paintPreferences() {
      linkTarget.setDisabled(saving || !preferences);
      if (preferences) linkTarget.setValue(preferences.linkTarget);
      reveal.setChecked(preferences?.autoShowAgent === true);
      reveal.setDisabled(saving || !preferences);
      previewAutoShow.setChecked(preferences?.livePreviewAutoShow === true);
      previewAutoShow.setDisabled(saving || !preferences);
      previewRetain.setChecked(preferences?.livePreviewRetainLastFrame === true);
      previewRetain.setDisabled(saving || !preferences);
      for (const field of [previewExpanded, previewSize, previewReopen]) field.setDisabled(saving || !preferences);
      if (preferences) {
        previewExpanded.setValue(preferences.livePreviewDefaultExpanded ? 'expanded' : 'collapsed');
        previewSize.setValue(preferences.livePreviewSize);
        previewReopen.setValue(preferences.livePreviewReopen);
      }
    }
    async function savePreference(key, value) {
      if (saving) return false;
      const control = document.activeElement;
      saving = true;
      show('');
      paintPreferences();
      paintAccess();
      const revision = preferenceRevision;
      const result = await call('preferences', { key, value });
      if (!active) return false;
      if (result?.ok) { if (revision === preferenceRevision) preferences = result; }
      else show('无法保存浏览偏好。', true);
      saving = false;
      paintPreferences();
      paintAccess();
      if (document.activeElement === document.body) control?.focus();
      return result?.ok === true;
    }

    function paintProfiles(data) {
      // Lease changes are reported independently of page loading or title updates.
      if (JSON.stringify(data) === JSON.stringify(profileData)) return;
      profileData = data;
      create.disabled = !data?.available;
      const anchor = document.activeElement?.closest('[data-profile-action]') ||
        profileRows.querySelector('[data-profile-action][aria-expanded="true"]');
      if (anchor?.getAttribute('aria-expanded') === 'true') closeActionMenu({ restoreFocus: false });
      const rows = (data?.profiles || []).filter(item => item.id !== 'incognito').map(item => {
        const name = browserProfileName(item);
        const selected = data.defaultProfileId === item.id;
        const menu = button('', () => openActionMenu(menu, [
          { label: '设为默认', disabled: selected || item.temporary, onClick: () => profileAction({ action: 'selectDefault', id: item.id }) },
          { label: '重命名…', disabled: item.id === 'default', onClick: () => editProfile(item) },
          { label: '清除浏览数据…', disabled: item.inUse, onClick: () => removeData(item, false) },
          { label: '删除…', danger: true, disabled: item.id === 'default' || item.inUse, onClick: () => removeData(item, true) },
        ]), 'icon-btn');
        menu.disabled = !data.available;
        menu.dataset.profileAction = item.id;
        menu.setAttribute('aria-label', `${name} 的操作`);
        menu.setAttribute('aria-haspopup', 'menu');
        menu.title = 'Profile 操作';
        menu.append(createIcon('more'));
        const detail = [selected && item.id !== 'default' && '默认 Profile', item.temporary && '临时', item.inUse && '使用中'].filter(Boolean).join(' · ');
        return row(name, menu, detail);
      });
      profileRows.replaceChildren(...rows);
      if (anchor) {
        const next = [...profileRows.querySelectorAll('[data-profile-action]')].find(node => node.dataset.profileAction === anchor.dataset.profileAction);
        (next || create).focus({ preventScroll: true });
      }
      profileStatus.textContent = data?.available ? '' : '无法读取 Profile。';
    }
    async function profileAction(request, failure = '无法保存 Profile。') {
      const result = await call('profile', request);
      if (active && !result?.ok) show(errors[result?.code] || failure, true);
      return result?.ok === true;
    }
    function editProfile(item) {
      openModal((modal, close) => {
        const title = item ? '重命名 Profile' : '新建 Profile';
        const form = document.createElement('form');
        const name = document.createElement('input');
        name.className = 'ds-input';
        name.setAttribute('aria-label', 'Profile 名称');
        name.placeholder = 'Profile 名称';
        name.required = true;
        name.maxLength = 80;
        name.value = item ? browserProfileName(item) : '';
        const temporaryType = createSettingsToggle({ ariaLabel: '临时 Profile' });
        const status = text('p', '', 'browser-settings-feedback is-error');
        status.setAttribute('role', 'status');
        const actions = text('div', '', 'modal-actions');
        const save = text('button', '保存', 'btn primary');
        save.type = 'submit';
        actions.append(button('取消', close), save);
        form.append(name);
        if (!item) form.append(row('临时 Profile', temporaryType));
        form.append(status, actions);
        modal.append(text('h3', title), form);
        form.onsubmit = async event => {
          event.preventDefault();
          if (!active || save.disabled) return;
          if (!name.value.trim()) { status.textContent = '请输入 Profile 名称。'; name.focus(); return; }
          save.disabled = true;
          const result = await call('profile', item ? { action: 'rename', id: item.id, name: name.value }
            : { action: 'create', name: name.value, temporary: temporaryType.isChecked() });
          if (!active || !form.isConnected) return;
          if (result?.ok) close();
          else { status.textContent = errors[result?.code] || '无法保存 Profile。'; save.disabled = false; }
        };
        name.focus();
      });
    }
    async function removeData(item, remove) {
      const name = browserProfileName(item);
      const title = remove ? '删除 Profile？' : '清除浏览数据？';
      const ok = await confirmModal({ title, danger: true, okText: remove ? '删除' : '清除',
        message: `将清除「${name}」的登录状态和网站数据。` });
      if (!active || !ok) return;
      const result = await profileAction({ action: remove ? 'remove' : 'clear', id: item.id }, '无法清除浏览数据。');
      if (active && result) show(remove ? 'Profile 已删除。' : '浏览数据已清除。');
    }

    void getProjects().then(result => {
      if (!active) return;
      const options = (result?.items || []).filter(entry => entry.worktreeProjectId).map(entry => ({
        label: entry.name || entry.path,
        title: entry.path || '',
        value: entry.worktreeProjectId,
      }));
      for (const option of options) projectNames.set(option.value, option.label);
      projectPicker.setOptions(options, { value: projectId, disabled: saving });
      if (!options.some(option => option.value === projectId)) {
        projectId = options[0]?.value || projectId;
        void loadAccess();
      }
      projectPicker.setValue(projectId);
      paintAccess();
    }).catch(() => {});
    if (session) {
      let updated = false;
      const adopt = state => {
        connected = state.available === true;
        sessionAccess = state.access;
        paintAccess();
      };
      off.push(api.onAgentState(frame => {
        if (!active || !Object.keys(session).every(key => key === 'sessionId' || session[key] === frame.scope[key])) return;
        updated = true;
        adopt(frame.state);
      }));
      void call('status', session).then(result => { if (active && !updated && result?.ok) adopt(result); });
    }
    off.push(api.onProfiles(data => { if (active) { profileRevision++; paintProfiles(data); } }));
    const revision = profileRevision;
    void call('profile', { action: 'list' }).then(result => {
      if (active && revision === profileRevision) paintProfiles(result?.ok ? result.value : null);
    });
    if (typeof api.onPreferences === 'function') off.push(api.onPreferences(result => {
      if (!active || !result?.ok) return;
      preferenceRevision++;
      preferences = result;
      paintPreferences();
    }));
    const initialPreferenceRevision = preferenceRevision;
    void call('preferences').then(result => {
      if (!active || initialPreferenceRevision !== preferenceRevision) return;
      if (result?.ok) preferences = result;
      else show('无法读取浏览偏好。', true);
      paintPreferences();
    });
    void loadAccess();
  }, () => {
    active = false;
    off.forEach(unsubscribe => unsubscribe());
  }, { className: 'browser-settings-card' });
}
