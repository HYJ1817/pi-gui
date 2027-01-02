import { primaryDirectory, customModels, saveCustomModels, validCustomModel, reasonText, accountName } from './agent-selector.js';
import { agentVisible, setAgentVisible, modelVisibility, setModelsVisible } from './agent-visibility.js';
import { externalAgent, mainChatAgent, mainChatEntry, reviewerIds, reviewerName, modelName } from './agent-model-list.js';
import { createSettingsRow, createSettingsToggle, createSettingsCard } from './ui/primitives.js';
import { resourceEl as el } from './ui/resource-dom.js';
import { uiText as t } from './ui-language.js';
import { modelIdentity } from './model-capabilities.js';
import { EMPTY_API_KEY_NOTICE, EMPTY_API_KEY_NOTICE_EN } from './model-config-status.js';
import { createAgentIcon } from './agent-model-menu.js';
import { createIcon } from './ui/icons.js';
import { providerUpdates } from './agent-provider-updates.js';

function button(label, className = 'btn tiny ghost') {
  const node = el('button', className, label);
  node.type = 'button';
  return node;
}

function iconButton(icon, label) {
  const node = button('');
  node.append(createIcon(icon, { size: 16 }));
  node.title = label;
  node.setAttribute('aria-label', label);
  return node;
}

function providerIcon(id, size) {
  const icon = createAgentIcon(id, size);
  icon.classList.add('agent-provider-icon');
  icon.dataset.agent = id;
  return icon;
}

function launchSettings(agent, feedback) {
  const configuration = agent?.configuration;
  const fields = [
    ['command', t('启动命令', 'Command')],
    ['configDirectory', t('配置文件夹', 'Configuration folder')],
  ].filter(([key]) => typeof configuration?.[key] === 'string' && configuration[key]);
  if (!fields.length) return null;
  const launch = el('section', 'agent-provider-launch');
  launch.append(el('h3', 'agent-provider-heading', t('启动设置', 'Launch settings')));
  for (const [key, label] of fields) {
    const value = configuration[key];
    const field = el('div', 'agent-provider-path');
    const code = el('code', 'agent-provider-command', value);
    code.title = value;
    code.tabIndex = 0;
    const copy = iconButton('copy', t('复制', 'Copy ') + label);
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(value);
        if (!copy.isConnected) return;
        feedback.textContent = '';
        copy.replaceChildren(createIcon('check', { size: 16 }));
        setTimeout(() => {
          if (copy.isConnected) copy.replaceChildren(createIcon('copy', { size: 16 }));
        }, 1500);
      } catch {
        if (copy.isConnected) feedback.textContent = t('复制失败，请手动选择路径。', 'Copy failed. Select the path manually.');
      }
    };
    field.append(code, copy);
    launch.append(createSettingsRow({ label, control: field, flat: true, divider: false }));
  }
  return launch;
}

function modelSection(models, feedback, { remove, form, editing } = {}) {
  const section = el('section', 'agent-provider-catalog');
  const bar = el('div', 'agent-provider-toolbar');
  const count = el('span', 'agent-provider-count');
  const heading = el('h3', 'agent-provider-heading', t('模型', 'Models'));
  heading.append(count);
  bar.append(heading);
  const batch = button('');
  if (models.length > 1) bar.append(batch);
  if (form) {
    const add = button(t('添加模型', 'Add model'), 'btn tiny');
    add.prepend(createIcon('plus', { size: 14 }));
    form.hidden = !editing?.draft;
    if (!form.hidden) form.querySelector('input').value = editing.draft.value;
    const expand = open => {
      form.hidden = !open;
      add.setAttribute('aria-expanded', String(open));
      if (open) form.querySelector('input').focus();
      else add.focus();
    };
    add.setAttribute('aria-expanded', String(!form.hidden));
    add.onclick = () => expand(form.hidden);
    form.onkeydown = event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        expand(false);
      }
    };
    bar.append(add);
  }
  section.append(bar);
  const search = el('input', 'ds-input agent-provider-search');
  search.type = 'search';
  search.placeholder = t('搜索模型名称或 ID', 'Search by model name or ID');
  search.setAttribute('aria-label', search.placeholder);
  if (editing?.search) search.value = editing.search.value;
  if (models.length >= 8 || search.value || editing?.searchFocused) section.append(search);
  if (form) section.append(form);
  const list = el('div', 'agent-provider-models');
  list.setAttribute('role', 'list');
  const empty = el('div', 'settings-description', t('没有匹配的模型', 'No matching models'));
  section.append(list, empty);
  const rows = [];
  const update = () => {
    const visible = modelVisibility();
    const query = search.value.trim().toLowerCase();
    for (const row of rows) {
      row.toggle.setChecked(visible(row.model));
      row.item.hidden = !row.text.includes(query);
    }
    const matches = rows.filter(row => !row.item.hidden);
    const shown = matches.filter(row => row.toggle.isChecked()).length;
    count.textContent = shown + ' / ' + matches.length;
    empty.hidden = !!matches.length;
    batch.hidden = !matches.length;
    const hide = shown === matches.length;
    batch.textContent = query
      ? hide ? t('隐藏匹配项', 'Hide matches') : t('显示匹配项', 'Show matches')
      : hide ? t('全部隐藏', 'Hide all') : t('全部显示', 'Show all');
    batch.onclick = () => save(matches.map(row => row.model), !hide);
  };
  function save(affected, visible) {
    try {
      setModelsVisible(affected, visible);
      feedback.textContent = '';
    } catch {
      feedback.textContent = t('未能保存显示偏好。', 'Could not save this preference.');
    }
    update();
  }
  const sources = new Map([
    ['configuration', t('配置', 'Configured')], ['alias', t('CLI 别名', 'CLI alias')], ['custom', t('自定义', 'Custom')],
  ]);
  for (const model of models) {
    const item = el('div', 'agent-provider-model');
    item.setAttribute('role', 'listitem');
    item.title = model.id;
    const copy = el('div', 'agent-provider-model-copy');
    const label = modelName(model);
    copy.append(el('span', 'agent-provider-model-name', label));
    const target = model.aliasTarget || model.id;
    if (target !== 'native/default' && label !== target) copy.append(el('code', 'agent-provider-model-id', target));
    if (model.agent === 'pi-runtime' && model.provider) copy.append(el('span', 'agent-provider-source', model.provider));
    if (model.source === 'alias') copy.title = sources.get(model.source) + ' · ' + model.id;
    else if (sources.has(model.source)) copy.append(el('span', 'agent-provider-source', sources.get(model.source)));
    item.append(copy);
    const action = remove?.(model);
    if (action) item.append(action);
    const toggle = createSettingsToggle({
      ariaLabel: [t('在模型菜单中显示', 'Show in model menu'), label, model.provider, model.id].join(' · '),
      onChange: value => save([model], value),
    });
    item.append(toggle.element);
    list.append(item);
    rows.push({ model, item, toggle, text: [label, model.id, model.provider, target].join(' ').toLowerCase() });
  }
  search.oninput = update;
  update();
  return section;
}

export function showAgentProviders(present, captureProject, confirm) {
  let alive = true;
  let unwatch, updates;
  present(card => {
    const refresh = iconButton('refresh', t('刷新', 'Refresh'));
    const checked = el('span', 'agent-provider-checked');
    const actions = el('div', 'agent-provider-actions');
    actions.append(checked, refresh);
    const feedback = el('div', 'settings-description');
    feedback.setAttribute('role', 'status');
    const notice = el('div', 'settings-description');
    notice.setAttribute('role', 'status');
    const grid = el('div', 'agent-provider-layout');
    const nav = el('div', 'agent-provider-list');
    const details = el('div', 'agent-provider-details');
    grid.append(nav, details);
    card.append(createSettingsCard({ title: t('智能体提供方', 'Agent providers'), action: actions, children: [feedback, notice, grid] }));
    updates = providerUpdates({ actions, nav, details, refresh, notice, confirm, reload: message => load(false, message) });
    let selected, directory, result, project, waiting;
    let discoveryError = '';
    const entries = id => directory.entries.filter(entry =>
      entry.available && mainChatEntry(entry) && entry.driver.id === id);
    function accountOf(agent) {
      const labels = {
        chatgpt: ['ChatGPT', agent?.plan].filter(Boolean).join(' '), apiKey: t('API 密钥', 'API key'),
        customEndpoint: t('自定义 API 端点', 'Custom API endpoint'),
        claudeAi: 'Claude', bedrock: 'Amazon Bedrock', amazonBedrock: 'Amazon Bedrock',
        vertex: 'Google Vertex AI', gcp: 'Google Cloud', foundry: 'Microsoft Foundry',
        gateway: t('API 网关', 'API gateway'),
      };
      return labels[agent?.accountType] || accountName(agent?.account);
    }
    function heading(id, status, control) {
      const header = el('div', 'agent-provider-header');
      header.dataset.provider = id;
      const copy = el('div', 'agent-provider-identity');
      const title = el('div', 'agent-provider-title');
      title.append(el('h2', '', nameOf(id)));
      const agent = directory?.agents.find(item => item.id === id);
      const signedIn = agent?.account === 'yes' && !agent.probeReason && ['chatgpt', 'claudeAi'].includes(agent.accountType);
      const line = el('div', 'settings-description', [
        signedIn && t('已登录', 'Signed in'), status, agent?.version && 'v' + agent.version,
      ].filter(Boolean).join(' · '));
      copy.append(title, line);
      header.append(providerIcon(id, 20), copy, el('div', 'agent-provider-upgrade'));
      if (control) header.append(control);
      details.append(header);
      updates.paint();
    }
    function followResume() {
      if (!alive || refresh.disabled) return;
      const state = project.resumeState?.();
      // Only rebind once the old probe has released. A failed resume can
      // return the same history entry to its inactive project defaults.
      if (state === 'ready' || waiting && state === 'dormant') return void load();
      if (waiting && state !== 'starting') {
        feedback.textContent = t('会话恢复未完成，请刷新。', 'The session could not be resumed. Refresh to retry.');
      }
    }
    function stale() {
      updates.clear();
      checked.textContent = '';
      nav.replaceChildren();
      details.replaceChildren();
      const state = project.resumeState?.();
      waiting = !!state;
      feedback.textContent = state === 'starting' ? t('正在恢复会话…', 'Resuming session…') :
        t('当前会话已变化，请刷新。', 'The current session changed. Refresh to retry.');
      followResume();
    }
    async function showProject() {
      const manage = el('button', 'btn tiny', t('管理模型', 'Manage models'));
      manage.type = 'button';
      manage.onclick = () => document.getElementById('navProviders').click();
      heading('pi-runtime', t('当前项目', 'Current project'), manage);
      const loading = el('div', 'settings-description', t('正在读取…', 'Loading…'));
      loading.setAttribute('role', 'status');
      details.append(loading);
      let data;
      try { data = await project.read(); } catch { /* Pi can fail independently of the external drivers. */ }
      if (!alive || !details.contains(loading)) return;
      if (!project.current()) return stale();
      const notice = data?.configurationIssue === 'empty_api_key' || data?.notice === EMPTY_API_KEY_NOTICE
        ? t(EMPTY_API_KEY_NOTICE, EMPTY_API_KEY_NOTICE_EN) : data?.notice;
      if (!data || data.configurationIssue || data.pending || data.preparing || data.writeUnconfirmed ||
          !data.catalogValid || !Array.isArray(data.models)) {
        loading.textContent = notice || t('尚未确认当前配置，请刷新。', 'Configuration unconfirmed. Refresh to retry.');
        return;
      }
      loading.textContent = notice || '';
      loading.hidden = !notice;
      const models = data.models.map(model => {
        const { providerId, modelId } = modelIdentity(model);
        return { id: modelId, name: model.name || modelId, provider: providerId, agent: 'pi-runtime' };
      }).filter(model => model.id);
      if (models.length) details.append(modelSection(models, feedback));
      else details.append(el('div', 'settings-description', t('没有可用模型', 'No models available')));
    }
    const nameOf = id => id === 'pi-runtime' ? 'Pi' : reviewerName(id);
    const statusOf = id => {
      if (id === 'pi-runtime') return t('当前项目', 'Current project');
      const agent = directory.agents.find(item => item.id === id);
      if (agent?.probeReason) return [agent.accountType === 'customEndpoint' && accountOf(agent),
        reasonText(agent.probeReason)].filter(Boolean).join(' · ');
      if (entries(id).length) return (agent?.accountType || ['yes', 'local'].includes(agent?.account))
        ? accountOf(agent) : t('已安装', 'Installed');
      return reasonText(agent?.reason || 'model_unavailable');
    };
    function show(id, editing) {
      if (!project.current()) return stale();
      selected = id;
      project.remember?.(id);
      for (const node of nav.children) node.setAttribute('aria-pressed', String(node.dataset.agent === id));
      details.replaceChildren();
      details.scrollTop = 0;
      feedback.textContent = discoveryError;
      if (id === 'pi-runtime') return void showProject();
      const agent = directory.agents.find(item => item.id === id);
      const models = entries(id);
      const name = nameOf(id), state = statusOf(id);
      const label = t('在模型菜单中显示', 'Show in model menu');
      const visible = createSettingsToggle({ ariaLabel: name + ' · ' + label, checked: agentVisible(id),
        onChange(value) {
          try { setAgentVisible(id, value); feedback.textContent = ''; }
          catch {
            visible.setChecked(!value);
            feedback.textContent = t('未能保存显示偏好。', 'Could not save this preference.');
          }
        } });
      visible.element.title = label;
      const visibility = el('div', 'agent-provider-visibility');
      visibility.append(visible.element);
      heading(id, state, visibility);
      const launch = launchSettings(agent, feedback);
      if (launch) details.append(launch);
      if (!models.length) return;
      let form;
      const saved = customModels(id);
      function update(next, added) {
        try {
          if (added) setModelsVisible([{ agent: id, provider: id, id: added }], true);
          saveCustomModels(id, next);
          feedback.textContent = '';
          directory = primaryDirectory(result);
          show(id);
          details.querySelector('.agent-provider-toolbar .btn:not(.ghost)')?.focus();
        } catch {
          feedback.textContent = t('无法保存模型列表。', 'Could not save models.');
        }
      }
      if (externalAgent(id)) {
        form = el('form', 'agent-provider-add');
        const input = el('input', 'ds-input');
        input.placeholder = id === 'opencode' ? 'provider/model' : t('模型 ID', 'Model ID');
        input.setAttribute('aria-label', t('自定义模型 ID', 'Custom model ID'));
        input.autocomplete = 'off';
        input.spellcheck = false;
        const add = el('button', 'btn tiny', t('添加', 'Add'));
        add.type = 'submit';
        form.append(input, add);
        form.onsubmit = event => {
          event.preventDefault();
          const model = input.value.trim();
          if (!validCustomModel(model, id) || models.some(entry => entry.row.id === model)) {
            feedback.textContent = t('请输入有效且未添加的模型 ID。', 'Enter a valid model ID that is not already listed.');
            input.focus();
            return;
          }
          update([...saved, model], model);
        };
      }
      details.append(modelSection(models.map(entry => entry.row), feedback, { form, editing, remove(model) {
        if (!saved.includes(model.id)) return;
        const remove = button(model.source === 'custom' ? t('移除', 'Remove') : t('清除本机记录', 'Clear saved ID'));
        remove.type = 'button';
        remove.setAttribute('aria-label', remove.textContent + ' ' + model.id);
        remove.onclick = () => update(saved.filter(value => value !== model.id));
        return remove;
      } }));
    }
    function displayProvider(button, id, pending) {
      const status = pending ? '' : statusOf(id);
      const info = el('span', 'agent-provider-name');
      const version = !pending && directory?.agents.find(item => item.id === id)?.version;
      const title = el('span', 'agent-provider-list-title', nameOf(id));
      if (version) title.append(el('span', 'settings-description', 'v' + version));
      info.append(title, el('span', 'settings-description', status));
      button.title = [nameOf(id), status].filter(Boolean).join(' · ');
      button.dataset.summary = button.title;
      button.dataset.status = status;
      button.setAttribute('aria-label', button.title);
      const agent = directory?.agents.find(item => item.id === id);
      button.dataset.available = String(id !== 'pi-runtime' && !pending && !agent?.probeReason && !!entries(id).length);
      button.disabled = pending;
      button.replaceChildren(providerIcon(id, 18), info);
    }
    function checkedAt(time) {
      checked.textContent = t('检查时间 ', 'Checked ') + new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    function initialProvider() {
      return selected || directory.entries.find(item => item.available && mainChatEntry(item))?.driver.id || 'pi-runtime';
    }
    function selectedContent() {
      return JSON.stringify([directory.agents.find(agent => agent.id === selected), entries(selected).map(entry => entry.row)]);
    }
    function redrawSelection() {
      const scroll = details.scrollTop;
      const search = details.querySelector('.agent-provider-search');
      const draft = details.querySelector('.agent-provider-add:not([hidden]) input');
      const focus = document.activeElement;
      const searchFocused = !!search && focus === search;
      const input = searchFocused || !!draft && focus === draft;
      const range = input && [focus.selectionStart, focus.selectionEnd, focus.selectionDirection];
      show(selected, { search, draft, searchFocused });
      if (input) {
        const next = details.querySelector(searchFocused ? '.agent-provider-search' : '.agent-provider-add input');
        next?.focus({ preventScroll: true });
        next?.setSelectionRange(...range);
      }
      details.scrollTop = scroll;
    }
    async function load(force = false, summary = '') {
      if (updates.busy()) return;
      updates.clear();
      notice.textContent = summary;
      unwatch?.();
      unwatch = null;
      nav.replaceChildren();
      details.replaceChildren();
      checked.textContent = '';
      discoveryError = '';
      directory = null;
      waiting = false;
      project = captureProject();
      if (project && updates.rejoin(project)) return;
      if (!project) {
        feedback.textContent = t('请先打开项目，再查看提供方。', 'Open a project to view providers.');
        return;
      }
      refresh.disabled = true;
      // A history entry can transition through a provisional owner before
      // the original session ID is confirmed, even after the probe finishes.
      unwatch = project.watchResume?.(followResume);
      feedback.textContent = '';
      const preview = !force && !summary && project.preview?.();
      if (preview) {
        result = preview.result;
        directory = primaryDirectory(result);
        selected = preview.selected;
        checkedAt(preview.checkedAt);
      }
      // Pi is already bound to this project. Slow CLI discovery must not
      // delay its readback or replace a selection made while waiting.
      for (const id of [...reviewerIds.filter(mainChatAgent), 'pi-runtime']) {
        const button = el('button', 'btn ghost');
        button.type = 'button';
        button.dataset.agent = id;
        button.setAttribute('aria-pressed', String(id === selected));
        displayProvider(button, id, !preview && id !== 'pi-runtime');
        button.onclick = () => show(id);
        nav.append(button);
      }
      if (preview) show(initialProvider());
      else if (selected === 'pi-runtime') show(selected);
      else {
        const loading = el('div', 'settings-description', t('正在读取提供方…', 'Loading providers…'));
        loading.setAttribute('role', 'status');
        details.append(loading);
      }
      if (preview && !preview.stale) {
        refresh.disabled = false;
        void updates.check(project, false);
        followResume();
        return;
      }
      grid.setAttribute('aria-busy', 'true');
      try {
        result = await project.probe();
        if (!alive) return;
        if (!project.current()) return stale();
        const previous = preview && selected !== 'pi-runtime' && selectedContent();
        directory = primaryDirectory(result);
        checkedAt(Date.now());
        for (const button of nav.children) displayProvider(button, button.dataset.agent, false);
        if (selected !== 'pi-runtime') {
          if (!preview) show(initialProvider());
          else if (previous !== selectedContent()) redrawSelection();
        }
        void updates.check(project, force);
      } catch (error) {
        if (!alive) return;
        if (!project.current()) return stale();
        if (preview && error?.message !== 'probe_rejected') {
          notice.textContent = t('刷新失败，仍显示上次读取的提供方。', 'Refresh failed. Showing the last known providers.');
          return;
        }
        checked.textContent = '';
        for (const button of [...nav.children]) if (button.dataset.agent !== 'pi-runtime') button.remove();
        if (selected !== 'pi-runtime') show('pi-runtime');
        discoveryError = t('未能读取提供方，请刷新。', 'Could not load providers. Refresh to retry.');
        feedback.textContent = discoveryError;
      } finally {
        refresh.disabled = false;
        grid.removeAttribute('aria-busy');
        followResume();
      }
    }
    refresh.onclick = () => load(true);
    void load();
  }, () => { alive = false; updates?.clear(); unwatch?.(); }, { className: 'agent-providers' });
}
