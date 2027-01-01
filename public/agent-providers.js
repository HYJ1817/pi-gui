import { agentDirectory, chatProfile, reasonText, accountName } from './agent-selector.js';
import { agentVisible, setAgentVisible } from './agent-visibility.js';
import { reviewerIds, reviewerName, modelName } from './agent-model-list.js';
import { agentGlyph } from './agent-model-menu.js';
import { createSettingsRow, createSettingsToggle, createSettingsCard } from './ui/primitives.js';
import { createIcon } from './ui/icons.js';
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
    let selected, directory;
    const row = (label, detail, control) => createSettingsRow({ label, detail, control, flat: true, divider: false });
    const nameOf = id => id === 'pi-runtime' ? t('项目 Pi', 'Project Pi') :
      id === 'pi' ? t('隔离 Pi', 'Isolated Pi') : reviewerName(id);
    const statusOf = id => {
      if (id === 'pi-runtime') return t('当前项目', 'Current project');
      const agent = directory.agents.find(item => item.id === id);
      return directory.entries.some(item => item.driver.id === id && item.available)
        ? t('已配置', 'Configured') : reasonText(agent?.reason || 'dedicated_profile_missing');
    };
    function show(id) {
      selected = id;
      for (const node of nav.children) node.setAttribute('aria-pressed', String(node.dataset.agent === id));
      details.replaceChildren();
      const agent = directory.agents.find(item => item.id === id);
      const models = directory.entries.filter(item => item.driver.id === id && item.available);
      const fullAccess = models.some(item => item.row.permission === 'full');
      const isolated = models.some(item => item.row.permission === 'isolated');
      const name = nameOf(id), state = statusOf(id);
      if (id === 'pi-runtime') {
        const manage = el('button', 'btn tiny', t('管理模型', 'Manage models'));
        manage.type = 'button';
        manage.onclick = () => document.getElementById('navProviders').click();
        details.append(row(name, t('使用当前项目的模型和工具。', 'Uses project models and tools.'), manage));
        return;
      }
      details.append(row(name, [state, agent?.version && 'v' + agent.version].filter(Boolean).join(' · ')));
      const label = t('在模型菜单中显示', 'Show in model menu');
      const visible = createSettingsToggle({ ariaLabel: name + ' · ' + label, checked: agentVisible(id),
        onChange(value) {
          try { setAgentVisible(id, value); feedback.textContent = ''; }
          catch {
            visible.setChecked(!value);
            feedback.textContent = t('未能保存显示偏好。', 'Could not save this preference.');
          }
        } });
      details.append(row(label, t('适用于本机，已选模型保持不变。', 'On this device. Current selections are kept.'), visible),
        row(t('账户', 'Account'), accountName(agent?.account)),
        row(t('权限', 'Permissions'), fullAccess ?
          t('最大权限，可读写文件和运行命令', 'Maximum access: file reads, writes and commands') :
          isolated ? t('隔离文本，仅使用已确认材料', 'Isolated text with confirmed material only') :
            t('由执行器原生配置决定', 'Determined by native executor configuration')));
      if (['codex', 'claude', 'gemini', 'opencode'].includes(id)) {
        const command = id;
        details.append(row(t('启动命令', 'Command'), command),
          row(t('启动设置', 'Launch settings'), isolated && !fullAccess ?
            t('隔离任务使用已确认材料与原有启动配置。', 'Isolated tasks use confirmed material and their existing launch configuration.') : t(
            '在当前项目中运行，使用 CLI 原生账号、配置、技能、扩展和 MCP。原生默认沿用 CLI 模型设置。',
            'Runs in this project using native CLI accounts, configuration, skills, extensions and MCP. Native default follows the CLI model settings.')));
      }
      if (models.length) details.append(row(t('模型', 'Models'), models.map(({ row }) =>
        row.id === 'native/default' ? t('原生默认', 'Native default') :
          modelName(row) === row.id ? row.id : modelName(row) + ' · ' + row.id).join(', ')));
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
        const result = await probe();
        if (!alive) return;
        const { models } = chatProfile(result);
        if (!result.catalog) throw Error('catalog');
        directory = agentDirectory(result.catalog, null, new Set(models.map(model => model.id)));
        nav.replaceChildren();
        for (const id of ['pi-runtime', ...reviewerIds]) {
          const button = el('button', 'btn ghost');
          button.type = 'button';
          button.dataset.agent = id;
          const info = el('span', 'agent-provider-name', nameOf(id));
          const version = directory.agents.find(item => item.id === id)?.version;
          const status = statusOf(id);
          info.append(el('span', 'settings-description', [version && 'v' + version, status].filter(Boolean).join(' · ')));
          button.title = nameOf(id) + ' · ' + status;
          button.append(createIcon(agentGlyph(id), { size: 16 }), info);
          button.onclick = () => show(id);
          nav.append(button);
        }
        show(selected || directory.entries.find(item => item.available)?.driver.id || 'codex');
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
