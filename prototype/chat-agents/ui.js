import { createIcon } from '../../public/ui/icons.js';

export const $ = selector => document.querySelector(selector);
export const t = (zh, en) => document.documentElement.lang === 'en' ? en : zh;
export function h(tag, cls, ...children) {
  const el = document.createElement(tag);
  el.className = cls;
  el.append(...children.flat().filter(x => x != null));
  return el;
}
export const icon = (name, size = 16) => createIcon(name, { size });
export function button(cls, title, action, ...content) {
  const el = h('button', cls, ...content);
  el.type = 'button';
  el.title = title;
  el.setAttribute('aria-label', title);
  el.addEventListener('click', action);
  return el;
}
export function tool(glyph, title, action, id) {
  const el = button('icon-btn', title, action, icon(glyph));
  if (id) el.id = id;
  return el;
}
export function input(tag, label, value = '') {
  const el = h(tag, '');
  el.setAttribute('aria-label', label);
  el.placeholder = label;
  el.value = value;
  return el;
}
// Local marks distinguish the synthetic routes. No runtime-provided SVG.
const marks = {
  pi: 'M4 19V6h16v13h-4v-9H8v9z M10 12h4v7h-4z',
  codex: 'M7 4h10l5 8-5 8H7l-5-8z M8.5 9l3 3-3 3 M13 15h3',
  claude: 'M12 2v20 M2 12h20 M5 5l14 14 M5 19 19 5 M3 8l18 8 M3 16l18-8 M8 3l8 18 M16 3 8 21',
  people: 'M3 20v-2c0-5 12-5 12 0v2 M9 4a3.5 3.5 0 1 0 .01 0 M16 4a3.5 3.5 0 0 1 0 7 M18 14q4 1 3 6',
  star: 'M12 2.5l3 6 6.5 1-4.7 4.7L18 21l-6-3-6 3 1.2-6.8-4.7-4.7L9 8.5z',
  moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
};
export function mark(id, size = 16) {
  if (!Object.hasOwn(marks, id)) return icon(id, size);
  const svg = icon('close', size);
  svg.removeAttribute('data-icon');
  svg.setAttribute('class', 'mark ' + id);
  svg.firstElementChild.setAttribute('d', marks[id]);
  return svg;
}
export const drivers = [
  { id: 'pi', name: 'Pi', models: [['grok', 'Grok 4.7'], ['openai', 'GPT-5.5'], ['magpie', 'GPT-5.5'],
    ['anthropic', 'Claude Opus'], ['workbuddy', 'DeepSeek V4.1 Flash'], ['google', 'Gemini Pro', []]] },
  { id: 'codex', name: 'Codex', models: [['openai', 'GPT-5.5'], ['openai', 'GPT-5.4 Mini', ['low', 'medium']], ['grok', 'Grok 4.7']] },
  { id: 'claude', name: 'Claude Code', models: [['anthropic', 'Claude Opus'], ['anthropic', 'Claude Sonnet']] },
];
export const entries = drivers.flatMap(driver => driver.models.map(([provider, name, levels = ['medium', 'high']]) => {
  const id = name.toLowerCase().replaceAll(' ', '-');
  return { key: JSON.stringify([provider, driver.id, id]), driver, levels, available: true,
    row: { agent: driver.id, provider, id, name, available: true }, provider: { id: provider,
      name: ({ openai: 'OpenAI', magpie: 'Magpie', anthropic: 'Anthropic', grok: 'Grok', workbuddy: 'WorkBuddy', google: 'Google' })[provider] } };
}));
export const effortName = key => ({ low: t('低', 'Low'), medium: t('中', 'Medium'), high: t('高', 'High') })[key];
export const effortFor = (entry, requested) => entry.levels.includes(requested) ? requested : entry.levels.at(-1);
export const favorites = new Set([entries[0].key, entries[6].key]);
// Both languages share one namespace. Keep old labels owned by the same ID
// for the life of the preview: earlier turns and participants still use them.
const nameKey = s => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const reserved = new Set([...drivers.map(d => d.name), '收藏', 'Favorites'].map(nameKey));
const owners = new Map();
export function assignProfileNames(role) {
  role.labels = role.name.map((name, index) => {
    const base = reserved.has(nameKey(name)) ? name + ['（角色）', ' (profile)'][index] : name;
    // A generated suffix is part of the mention, without a word boundary.
    // If a later profile uses that exact label, advance the original counter.
    const stem = owners.get(nameKey(base))?.stem ?? base;
    let label = base;
    for (let n = 2; ; n++) {
      const key = nameKey(label);
      const owner = owners.get(key);
      if (!owner || owner.id === role.id) {
        owners.set(key, { id: role.id, stem });
        return label;
      }
      label = stem + '#' + n;
    }
  });
}
export const profileName = (role, language = document.documentElement.lang) => role.labels[language === 'en' ? 1 : 0];
export function profileEntry(role) {
  return { ...role.entry, key: 'role:' + role.id + ':' + role.entry.key, role: structuredClone(role),
    driver: { id: role.id, name: profileName(role) }, row: { ...role.entry.row, agent: role.id } };
}
export function routeLabel(entry) {
  const name = entry.role ? profileName(entry.role) : entry.driver.name;
  return [name, entry.role?.entry.driver.name, entry.row.name, entry.provider.name].filter(Boolean).join(' · ');
}
export const roles = [
  { id: 'ui', icon: 'layers', name: ['前端工程师', 'Frontend engineer'], entry: entries[0],
    brief: ['负责界面开发与视觉验收。复用已有组件，检查明暗主题、窄窗和键盘操作。', 'Implement and review UI using shared components. Check themes, narrow windows and keyboard controls.'],
    skills: ['frontend-design', 'webapp-testing'], tools: ['Read', 'Edit', 'Browser'], mcp: ['Figma'], extensions: ['Project UI'] },
  { id: 'review', icon: 'scan', name: ['审查员', 'Reviewer'], entry: entries[6],
    brief: ['独立检查变更，报告可复现问题和影响范围。', 'Review changes independently and report reproducible issues.'],
    skills: ['webapp-testing'], tools: ['Read'], mcp: [], extensions: [] },
  { id: 'qa', icon: 'test', name: ['测试工程师', 'Test engineer'], entry: entries[9],
    brief: ['覆盖典型流程和失败分支，记录验收证据。', 'Verify typical flows and failures and capture evidence.'],
    skills: ['webapp-testing'], tools: ['Read', 'Browser'], mcp: [], extensions: [] },
];
roles.forEach(assignProfileNames);
export function makeChat(title, sample = false) {
  const chat = { title, sample, entry: entries[0], effort: 'high', draft: '', messages: [],
    mentions: [], seen: new Map(), members: [], board: { messages: [], draft: '' } };
  if (sample) {
    chat.seen.set(chat.entry.driver.id, 2);
    chat.members = roles.map((role, index) => ({ ...role, draft: '', state: ['done', 'question', 'active'][index],
      summary: [['已整理模型选择器', 'Picker updated'], ['窄窗口中保留图标吗？', 'Keep the icons?'],
        ['正在检查键盘导航', 'Testing navigation']][index], messages: [] }));
    for (const member of chat.members) member.initial = member.state === 'question'
      ? ['如果同一个模型能由两个 Agent 使用，窄窗里也需要保留图标来区分吗？', 'Should we keep the agent icon when two agents use the same model on a narrow screen?']
      : member.summary;
  }
  return chat;
}
