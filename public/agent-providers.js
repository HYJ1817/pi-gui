import { primaryDirectory, customModels, saveCustomModels, validCustomModel, reasonText, accountName } from './agent-selector.js';
import { agentVisible, setAgentVisible } from './agent-visibility.js';
import { externalAgent, mainChatAgent, mainChatEntry, reviewerIds, reviewerName, modelName } from './agent-model-list.js';
import { createSettingsRow, createSettingsToggle, createSettingsCard } from './ui/primitives.js';
import { resourceEl as el } from './ui/resource-dom.js';
import { uiText as t } from './ui-language.js';

export function showAgentProviders(present, probe) {
  let alive = true;
  present(card => {
    const refresh = el('button', 'btn tiny ghost', t('刷新', 'Refresh'));
    refresh.type = 'button';
    const feedback = el('div', 'settings-description');
    feedback.setAttribute('role', 'status');
    const grid = el('div', 'agent-provider-layout');
    const nav = el('div', 'agent-provider-list');
    const details = el('div', 'agent-provider-details');
    grid.append(nav, details);
    card.append(createSettingsCard({ title: t('智能体提供方', 'Agent providers'), action: refresh, children: [feedback, grid] }));
    let selected, directory, result;
    const entries = id => directory.entries.filter(entry =>
      entry.available && mainChatEntry(entry) && entry.driver.id === id);
    const row = (label, detail, control) => createSettingsRow({ label, detail, control, flat: true, divider: false });
    const nameOf = id => id === 'pi-runtime' ? t('项目 Pi', 'Project Pi') : reviewerName(id);
    const statusOf = id => {
      if (id === 'pi-runtime') return t('当前项目', 'Current project');
      const agent = directory.agents.find(item => item.id === id);
      if (entries(id).length) return ['yes', 'local'].includes(agent.account) ? accountName(agent.account) : t('已安装', 'Installed');
      return reasonText(agent?.reason || 'model_unavailable');
    };
    function show(id) {
      selected = id;
      feedback.textContent = '';
      for (const node of nav.children) node.setAttribute('aria-pressed', String(node.dataset.agent === id));
      details.replaceChildren();
      const agent = directory.agents.find(item => item.id === id);
      const models = entries(id);
      const name = nameOf(id), state = statusOf(id);
      if (id === 'pi-runtime') {
        const manage = el('button', 'btn tiny', t('管理模型', 'Manage models'));
        manage.type = 'button';
        manage.onclick = () => document.getElementById('navProviders').click();
        details.append(row(name, t('使用当前项目的模型和工具。', 'Uses project models and tools.'), manage));
        return;
      }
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
      details.append(row(name, [state, agent?.version && 'v' + agent.version].filter(Boolean).join(' · '), visible),
        row(t('账户', 'Account'), accountName(agent?.account)),
        row(t('权限', 'Permissions'), t('最大权限，可读写文件和运行命令', 'Maximum access: file reads, writes and commands')),
        el('h3', 'agent-provider-heading', t('启动设置', 'Launch settings')),
        row(t('命令', 'Command'), null, el('code', 'agent-provider-command', id)),
        row(t('工作目录', 'Working directory'), t('当前项目', 'Current project')),
        row(t('配置', 'Configuration'), t('沿用原生账号、配置、工具、技能、扩展和 MCP。',
          'Uses native CLI accounts, configuration, tools, skills, extensions and MCP.')));
      if (!models.length) return;
      const heading = el('h3', 'agent-provider-heading', t('模型', 'Models'));
      details.append(heading);
      const saved = customModels(id);
      function update(next) {
        try {
          saveCustomModels(id, next);
          feedback.textContent = '';
          directory = primaryDirectory(result);
          show(id);
          details.querySelector('input')?.focus();
        } catch {
          feedback.textContent = t('无法保存模型列表。', 'Could not save models.');
        }
      }
      if (externalAgent(id)) {
        const form = el('form', 'agent-provider-add');
        const input = el('input', 'ds-input');
        input.placeholder = id === 'opencode' ? 'provider/model' : t('模型 ID', 'Model ID');
        input.setAttribute('aria-label', t('自定义模型 ID', 'Custom model ID'));
        input.autocomplete = 'off';
        input.spellcheck = false;
        const add = el('button', 'btn tiny', t('添加模型', 'Add model'));
        add.type = 'submit';
        form.append(input, add);
        form.onsubmit = event => {
          event.preventDefault();
          const model = input.value.trim();
          if (!validCustomModel(model) || models.some(entry => entry.row.id === model)) {
            feedback.textContent = t('请输入有效且未添加的模型 ID。', 'Enter a valid model ID that is not already listed.');
            input.focus();
            return;
          }
          update([...saved, model]);
        };
        details.append(form);
      }
      for (const { row: model } of models) {
        const label = modelName(model);
        let remove;
        if (saved.includes(model.id)) {
          remove = el('button', 'btn tiny ghost', t('移除', 'Remove'));
          remove.type = 'button';
          remove.setAttribute('aria-label', remove.textContent + ' ' + model.id);
          remove.onclick = () => update(saved.filter(value => value !== model.id));
        }
        const item = row(label, null, remove);
        item.title = model.id;
        details.append(item);
      }
    }
    async function load() {
      if (!probe) {
        feedback.textContent = t('请先打开项目，再查看提供方。', 'Open a project to view providers.');
        refresh.disabled = true;
        return;
      }
      refresh.disabled = true;
      grid.setAttribute('aria-busy', 'true');
      feedback.textContent = '';
      try {
        result = await probe();
        if (!alive) return;
        directory = primaryDirectory(result);
        nav.replaceChildren();
        for (const id of [...reviewerIds.filter(mainChatAgent), 'pi-runtime']) {
          const button = el('button', 'btn ghost');
          button.type = 'button';
          button.dataset.agent = id;
          const info = el('span', 'agent-provider-name', nameOf(id));
          const version = directory.agents.find(item => item.id === id)?.version;
          const status = statusOf(id);
          info.append(el('span', 'settings-description', [version && 'v' + version, status].filter(Boolean).join(' · ')));
          button.title = nameOf(id) + ' · ' + status;
          button.dataset.available = String(id === 'pi-runtime' || !!entries(id).length);
          button.append(info);
          button.onclick = () => show(id);
          nav.append(button);
        }
        show(selected || directory.entries.find(item => item.available && mainChatEntry(item))?.driver.id || 'pi-runtime');
      } catch {
        nav.replaceChildren();
        details.replaceChildren();
        feedback.textContent = t('未能读取提供方，请刷新。', 'Could not load providers. Refresh to retry.');
      } finally {
        refresh.disabled = false;
        grid.removeAttribute('aria-busy');
      }
    }
    refresh.onclick = load;
    void load();
  }, () => { alive = false; }, { className: 'agent-providers' });
}
