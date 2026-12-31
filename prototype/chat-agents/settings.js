import { createPicker } from '../../public/ui/picker.js';
import { createSettingsRow } from '../../public/ui/primitives.js';
import { h, t, mark, button, tool, input, roles, drivers, entries, effortName, effortFor, profileName, assignProfileNames } from './ui.js';

const pool = { skills: ['frontend-design', 'webapp-testing'], tools: ['Read', 'Edit', 'Browser'], mcp: ['Figma'], extensions: ['Project UI'] };
const team = { mode: 'parallel', name: ['产品开发', 'Product development'], members: roles.map(r => r.id) };
// Only Save publishes edits. Drafts live in this preview, keyed by the actual
// profile (or preset) so navigating away cannot mix two forms.
const drafts = new Map();
let newRole;
let pickers = [];
export function resetPickers() {
  for (const picker of pickers) picker.destroy();
  pickers = [];
}
function select(label, value, items, onSelect) {
  const picker = createPicker({ label, value, options: items.map(([value, label]) => ({ value, label })),
    tabBehavior: 'advance', onSelect });
  pickers.push(picker);
  return picker.element;
}
function choices(items, chosen, assignment = false) {
  const box = h('div', 'p-checks');
  for (const [id, label] of items) {
    const field = h('input', '');
    field.type = 'checkbox';
    field.checked = chosen.includes(id);
    field.onchange = () => {
      if (field.checked) chosen.push(id); else chosen.splice(chosen.indexOf(id), 1);
    };
    if (assignment) field.setAttribute('aria-label', label);
    box.append(assignment ? h('label', 'p-assignment', field) : h('label', '', field, label));
  }
  return box;
}
const row = (label, control, detail = null) => createSettingsRow({
  label, control, detail, flat: true, divider: false,
});
export function settings(start, close) {
  const box = h('section', 'p-settings');
  function open(record) {
    resetPickers();
    const isTeam = record === team;
    const draft = drafts.get(record) || { data: structuredClone(record) };
    drafts.set(record, draft);
    const { data } = draft;
    const rail = h('nav', 'p-sidenav', button('p-line', t('返回会话', 'Back to chat'), close, mark('chevronLeft'), t('返回会话', 'Back to chat')),
      h('div', 'p-caption', t('专业角色', 'Agent profiles')));
    for (const item of roles) {
      const label = profileName(item);
      const b = button('p-line' + (record === item ? ' selected' : ''), label, () => open(item), mark(item.icon), h('span', 'cut', label));
      b.dataset.role = item.id;
      rail.append(b);
    }
    const add = button('p-line ' + (record === newRole ? 'selected' : 'muted'), t('新建角色', 'New profile'), () => {
      newRole ??= { id: 'custom-' + roles.length, entry: entries[0], icon: 'spark', name: ['', ''], brief: ['', ''],
        skills: [], tools: ['Read'], mcp: [], extensions: [], pinned: true };
      open(newRole);
    }, mark('plus'), t('新建角色', 'New profile'));
    add.id = 'addRole';
    const preset = button('p-line' + (isTeam ? ' selected' : ''), t(...team.name), () => open(team), mark('people'), h('span', 'cut', t(...team.name)));
    preset.id = 'teamPreset';
    rail.append(add, h('div', 'p-caption', t('团队预设', 'Team presets')), preset);
    const name = input('input', t('名称', 'Name'), draft.name ?? t(...record.name));
    name.oninput = () => { draft.name = name.value; };
    name.maxLength = 48;
    name.id = 'roleName';
    const brief = input('textarea', t('职责', 'Responsibilities'), isTeam ? '' : draft.brief ?? t(...data.brief));
    brief.oninput = () => { draft.brief = brief.value; };
    brief.rows = 3;
    const state = h('span', 'muted');
    state.setAttribute('role', 'status');
    const save = button('btn primary', t('保存', 'Save'), () => {
      if (!name.value.trim() || !isTeam && !brief.value.trim() || isTeam && data.members.length < 2) {
        state.textContent = isTeam ? t('填写名称并至少选择两人', 'Name the team and pick two members') : t('请填写名称和职责', 'Name and responsibilities required');
        return;
      }
      if (!isTeam && roles.some(r => r.id !== data.id && r.name.some(v => v.toLowerCase() === name.value.trim().toLowerCase()))) {
        state.textContent = t('名称已存在', 'Name already exists'); return;
      }
      if (name.value.trim() !== t(...data.name)) data.name = [name.value.trim(), name.value.trim()];
      if (!isTeam && brief.value !== t(...data.brief)) data.brief = [brief.value.trim(), brief.value.trim()];
      Object.assign(record, data);
      if (!isTeam) {
        assignProfileNames(record);
        if (!roles.includes(record)) roles.push(record);
      }
      drafts.delete(record);
      if (record === newRole) newRole = null;
      open(record);
      box.querySelector('[role=status]').textContent = t('已保存到本次预览', 'Saved for this preview');
      box.querySelector('#saveRole').focus();
    }, t('保存', 'Save'));
    save.id = 'saveRole';
    const body = h('div', 'p-form', h('div', 'p-form-title', mark(isTeam ? 'people' : data.icon, 23),
      h('h2', 'grow cut', isTeam ? t(...team.name) : record === newRole ? t('新建角色', 'New profile') : profileName(record)), save), state,
    row(t('名称', 'Name'), name));
    if (isTeam) {
      body.append(row(t('执行方式', 'Execution'), select(t('执行方式', 'Execution'), data.mode,
        [['parallel', t('分区并行', 'Parallel')], ['sequence', t('按序接力', 'Sequential')], ['race', t('独立竞选', 'Competing')], ['review', t('逐步审查', 'Step by step')]],
        value => { data.mode = value; })), h('h3', '', t('成员与分工', 'Assignments')));
      for (const role of roles) {
        const label = profileName(role);
        body.append(row(label, choices([[role.id, label]], data.members, true), t(...role.brief)));
      }
    } else {
      const models = h('div', '');
      const effort = h('div', '');
      const effortRow = row(t('推理强度', 'Reasoning'), effort);
      effortRow.id = 'effortSetting';
      let lastModel, lastEffort;
      function updateEffort() {
        lastEffort?.destroy();
        data.effort = effortFor(data.entry, data.effort);
        if (!data.effort) {
          effort.replaceChildren();
          effortRow.remove();
          lastEffort = null;
          return;
        }
        models.parentElement?.after(effortRow);
        effort.replaceChildren(select(t('推理强度', 'Reasoning'), data.effort,
          data.entry.levels.map(key => [key, effortName(key)]), value => { data.effort = value; }));
        lastEffort = pickers.at(-1);
      }
      function updateModels() {
        lastModel?.destroy();
        const available = entries.filter(e => e.driver.id === data.entry.driver.id);
        const model = select(t('模型', 'Model'), data.entry.key,
          available.map(e => [e.key, e.row.name + (available.filter(a => a.row.name === e.row.name).length > 1 ? ` · ${e.provider.name}` : '')]),
          key => { data.entry = entries.find(e => e.key === key); updateEffort(); });
        lastModel = pickers.at(-1);
        models.replaceChildren(model);
        updateEffort();
      }
      updateModels();
      const pin = h('input', ''); pin.type = 'checkbox'; pin.checked = !!data.pinned;
      pin.onchange = () => { data.pinned = pin.checked; };
      body.append(row(t('执行器', 'Agent'), select(t('执行器', 'Agent'), data.entry.driver.id, drivers.map(d => [d.id, d.name]), id => {
        data.entry = entries.find(e => e.driver.id === id); updateModels();
      })), row(t('模型', 'Model'), models), ...(data.effort ? [effortRow] : []),
      row(t('职责', 'Responsibilities'), brief), h('label', 'p-pin', pin, t('固定到模型菜单', 'Pin to model picker')),
      h('h3', '', t('能力', 'Capabilities')));
      for (const [key, label] of [['skills', t('技能', 'Skills')], ['extensions', t('扩展', 'Extensions')], ['mcp', 'MCP'], ['tools', t('工具', 'Tools')]]) {
        body.append(row(label, choices(pool[key].map(v => [v, v]), data[key])));
      }
    }
    box.replaceChildren(rail, h('div', 'p-settings-main', h('div', 'p-head', h('strong', 'grow', t('设置  /  Agent', 'Settings  /  Agents')),
      tool('close', t('关闭设置', 'Close settings'), close, 'exitSettings')), body));
    if (box.isConnected) name.focus({ preventScroll: true });
  }
  open(start === 'team' ? team : roles[0]);
  return box;
}
