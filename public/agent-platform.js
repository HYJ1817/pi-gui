import { mountConversations } from './agent-conversations.js';
import { mountDelegations } from './agent-delegations.js';
import { mountAgentTeams } from './agent-teams.js';
import { mountAgentIntegration } from './agent-integration.js';
import { mountAgentProfiles } from './agent-profiles.js';
import { createSegmentedControl, createSettingsToggle } from './ui/primitives.js';
import { createIcon } from './ui/icons.js';
import { resourceEl as el } from './ui/resource-dom.js';
import { uiText as t, onUiLanguageChange } from './ui-language.js';

const owners = new WeakMap();
const labels = {
  conversations: ['对话', 'Chat'], delegations: ['委派', 'Delegate'],
  teams: ['团队', 'Teams'], profiles: ['Agent 角色', 'Agent profiles'], integration: ['隔离预览', 'Preview'],
};
const areas = Object.keys(labels);
const row = () => el('div', 'ap-row');
const message = code => {
  switch (code) {
    case 'mixed_note': return t('文本摘录和项目文件请分开附加。', 'Attach either a text excerpt or project files.');
    case 'invalid_commit': return t('请填写 HEAD 或完整提交哈希。', 'Enter HEAD or a full commit hash.');
    case 'invalid_section': return t('请按 SPEC.md:2-8 的格式填写行号范围。', 'Use line ranges such as SPEC.md:2-8.');
    case 'invalid_selection': return t('请选择材料，文件和片段合计不超过 24 项。', 'Select up to 24 files and excerpts.');
    case 'patch_files': return t('附加差异前请先填写文件路径。', 'Specify files before adding changes.');
    case 'secret': case 'sensitive_input': case 'sensitive': return t('可能含敏感信息，已排除。', 'Potential sensitive data excluded.');
    case 'limit': return t('超出材料上限', 'Material limit exceeded');
    case 'missing': return t('文件不存在', 'File missing');
    case 'git_scope': case 'git_unavailable': return t('无法核实 Git 版本。', 'Git version unavailable.');
    case 'workspace_changed': case 'denied': return t('权限或工作区已变化，请重新打开。', 'Access or workspace changed. Reopen the panel.');
    default: return t('无法核实材料，请检查路径和权限。', 'Cannot verify material. Check paths and permissions.');
  }
};
function button(key, text, run, style = 'tiny') {
  const node = el('button', 'btn ' + style, text);
  node.type = 'button';
  node.dataset.platform = key;
  node.onclick = () => { if (!node.disabled && node.isConnected) run(); };
  return node;
}

const lines = value => value.split('\n').map(item => item.trim()).filter(Boolean);
function selectionOf(draft) {
  if (draft.note?.trim()) {
    if (draft.files.trim() || draft.sections.trim() || draft.commit.trim() || draft.patch) throw Error('mixed_note');
    return { note: draft.note };
  }
  const files = lines(draft.files);
  const sections = lines(draft.sections).map(line => {
    const match = /^(.+):(\d+)-(\d+)$/.exec(line);
    const startLine = Number(match?.[2]), endLine = Number(match?.[3]);
    if (!match || !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
      startLine < 1 || endLine < startLine) throw Error('invalid_section');
    return { path: match[1].trim(), startLine, endLine };
  });
  const commit = draft.commit.trim() || null;
  if (commit && !/^(HEAD|[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw Error('invalid_commit');
  if (draft.patch && !files.length) throw Error('patch_files');
  if ((!commit && !files.length && !sections.length) || files.length + sections.length > 24) throw Error('invalid_selection');
  return { files, sections, commit, patch: draft.patch };
}

// A file reference never carries file bytes. Pasted notes carry only the explicit excerpt.
function materialPicker(host, invoke, active, changed, readDraft) {
  const draft = { note: '', files: '', sections: '', commit: '', patch: false };
  const box = el('details', 'ap-material');
  const title = el('summary');
  const form = el('div', 'ap-stack');
  const result = el('div', 'ap-stack');
  const status = el('div', 'ap-note');
  const actions = row();
  const preview = button('preview', '', request);
  const clear = button('clear', '', () => {
    for (const key of Object.keys(fields)) fields[key].input.value = draft[key] = '';
    patch.setChecked(false);
    draft.patch = false;
    invalidate();
    fields.files.input.focus();
  }, 'tiny ghost');
  let current, confirmed, version = 0;
  function field(name, rows) {
    const label = el('label', 'ap-field');
    const caption = el('span');
    const input = el(rows ? 'textarea' : 'input', 'ds-input');
    if (rows) input.rows = rows;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = rows ? 8500 : 64;
    input.dataset.platform = name;
    input.oninput = () => { draft[name] = input.value; invalidate(); };
    label.append(caption, input);
    return { label, caption, input };
  }
  const fields = { files: field('files', 2), sections: field('sections', 2), commit: field('commit') };
  let copy;
  if (readDraft) {
    fields.note = field('note', 3);
    fields.note.input.maxLength = 32000;
    copy = button('use-draft', '', () => {
      const text = readDraft();
      if (!text || text.length > 32000 || draft.note) {
        notice(t('需要一段不超过 32000 字符的 Pi 草稿和空白摘录。', 'Use a Pi draft of up to 32,000 characters and an empty excerpt.'), true);
        return;
      }
      fields.note.input.value = draft.note = text;
      invalidate();
      fields.note.input.focus();
    }, 'tiny ghost');
    form.append(fields.note.label, copy);
  }
  const advanced = el('details', 'ap-stack');
  const more = el('summary');
  const patch = createSettingsToggle({ onChange(value) { draft.patch = value; invalidate(); } });
  patch.element.dataset.platform = 'patch';
  const patchRow = row(), patchTitle = el('span');
  patchRow.append(patch.element, patchTitle);
  advanced.append(more, fields.sections.label, fields.commit.label, patchRow);
  actions.append(preview, clear);
  form.append(fields.files.label, advanced, actions, status, result);
  box.append(title, form);
  host.append(box);
  function notice(text, error = false) {
    status.hidden = !text;
    status.setAttribute('role', error ? 'alert' : 'status');
    status.className = error ? 'ap-error' : 'ap-note';
    status.textContent = text;
  }
  function summary() {
    title.textContent = confirmed
      ? t('已附加材料', 'Attached material') + ' · ' + confirmed.view.included.length
      : t('选择材料', 'Choose material');
  }
  function invalidate(notify = true) {
    version++;
    const wasConfirmed = !!confirmed;
    current = confirmed = null;
    preview.disabled = false;
    preview.removeAttribute('aria-busy');
    notice('');
    result.replaceChildren();
    summary();
    if (wasConfirmed && notify) changed();
  }
  function show() {
    result.replaceChildren();
    if (!current) return;
    const { view, selection } = current;
    const { included, excluded, truncated, text } = view;
    const complete = included.length && !excluded.length && !truncated && text.trim();
    result.append(el('strong', '', t('已包含 ', 'Included ') + included.length + t(' 项，排除 ', ' · Excluded ') + excluded.length +
      (truncated ? t(' · 已截断', ' · Truncated') : '')));
    for (const entry of excluded) {
      const source = entry.kind === 'section' ? selection.sections[entry.index]?.path :
        entry.kind === 'commit' ? selection.commit : selection.files[entry.index];
      result.append(el('div', 'ap-error', [source, message(entry.reason)].filter(Boolean).join(' · ')));
    }
    if (text) {
      const body = el('pre', 'ap-text', text);
      body.tabIndex = 0;
      result.append(body);
    }
    if (!complete) result.append(el('div', 'ap-error', t('材料不完整，无法附加。', 'Incomplete material cannot be attached.')));
    else if (!confirmed) {
      const attach = button('attach', t('确认附加', 'Attach material'), () => {
        if (!active() || !current || !result.contains(attach)) return;
        confirmed = current;
        summary();
        show();
        changed();
        box.open = false;
        title.focus();
      }, 'tiny primary');
      result.append(el('div', 'ap-note', t('附加后将在此页发送时使用，直到清除或更改选择。', 'Used for sends in this tab until cleared or edited.')), attach);
    } else result.append(el('div', 'ap-note', t('已确认。更改选择会取消附加。', 'Confirmed. Editing the selection detaches it.')));
  }
  async function request() {
    if (!active()) return;
    invalidate();
    const ticket = version;
    preview.disabled = true;
    preview.setAttribute('aria-busy', 'true');
    notice(t('正在读取所选材料…', 'Reading selected material…'));
    try {
      const selection = selectionOf(draft);
      const value = await invoke('material', 'preview', { selection: structuredClone(selection) });
      if (!active() || ticket !== version) return;
      if (!value || value.ok === false || typeof value.text !== 'string' || typeof value.digest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(value.digest) || !Array.isArray(value.included) || !Array.isArray(value.excluded) ||
        typeof value.truncated !== 'boolean') throw Error(value?.code || 'invalid_preview');
      const { digest, text, included, excluded, truncated } = value;
      current = { selection, view: structuredClone({ digest, text, included, excluded, truncated }) };
      notice('');
      show();
    } catch (error) {
      if (active() && ticket === version) {
        current = null;
        result.replaceChildren();
        notice(message(error?.code || error?.message), true);
      }
    } finally {
      if (ticket === version) { preview.disabled = false; preview.removeAttribute('aria-busy'); }
    }
  }
  function localize() {
    summary();
    if (copy) {
      fields.note.caption.textContent = t('粘贴文本摘录，或在下方选择文件', 'Paste an excerpt or select files below');
      copy.textContent = t('复制 Pi 草稿', 'Copy Pi draft');
    }
    fields.files.caption.textContent = t('项目相对路径，每行一个文件', 'Project-relative files, one per line');
    fields.files.input.placeholder = 'src/main.js';
    fields.sections.caption.textContent = t('规范片段，每行一个范围', 'Spec excerpts, one range per line');
    fields.sections.input.placeholder = 'SPEC.md:2-8\nspecs/design.md:10-20';
    fields.commit.caption.textContent = t('读取提交版本，留空使用工作区', 'Commit version, blank for working files');
    fields.commit.input.placeholder = t('HEAD 或完整提交哈希', 'HEAD or full commit hash');
    more.textContent = t('规范片段、提交与差异', 'Excerpts, commit and changes');
    patchTitle.textContent = t('附加所选文件相对 HEAD 的差异', 'Include selected file changes since HEAD');
    patch.element.setAttribute('aria-label', patchTitle.textContent);
    preview.textContent = t('预览材料', 'Preview material');
    clear.textContent = t('清除', 'Clear');
    show();
  }
  localize();
  notice('');
  return {
    localize,
    hasDraft: () => Boolean(draft.note || draft.files || draft.sections || draft.commit || draft.patch),
    leave() { if (preview.disabled) invalidate(); },
    rebind() { invalidate(false); },
    snapshot: () => confirmed ? structuredClone(confirmed.view) : null,
    reference: () => confirmed ? { selection: structuredClone(confirmed.selection), digest: confirmed.view.digest } : null,
  };
}


// The host binds one project/workspace generation and disposes on departure.
// Switching tools keeps their independent editors alive, never moving a draft
// or a profile response between tools. No probe is performed during mounting.
export function mountAgentPlatform(container, { invoke, onBack, onPi, mode = 'tasks', initialArea, onHistory, readDraft, projectPi }) {
  const chat = mode === 'chat', side = mode === 'side';
  const tools = chat ? ['conversations'] : mode === 'settings' ? ['profiles', 'teams'] : side || mode === 'collaboration' ? areas.slice(1) : areas;
  owners.get(container)?.dispose();
  const root = el('section', 'agent-platform');
  const toolbar = el('div', 'ap-header');
  const back = button('back', '', () => { if (alive()) onBack(); }, 'tiny ghost');
  const pi = button('pi', '', () => { if (alive()) onPi(); });
  pi.hidden = !onPi;
  const heading = el('h2');
  const navigation = el('div', 'ap-nav');
  const body = el('div', 'ap-body');
  const views = new Map();
  let disposed = false, selected = tools.includes(initialArea) ? initialArea : tools[0], nav;
  const alive = () => !disposed && owners.get(container) === api && root.parentNode === container;
  toolbar.append(heading, back, pi);
  navigation.hidden = chat;
  if (chat) root.classList.add('ap-chat');
  root.append(toolbar, navigation, body);
  container.append(root);

  function open(area) {
    if (!alive() || !tools.includes(area)) return;
    nav?.setValue(area);
    const previous = views.get(selected);
    if (previous && area !== selected) {
      previous.leave();
      previous.node.hidden = true;
      previous.node.inert = true;
    }
    selected = area;
    if (!views.has(area)) views.set(area, build(area));
    const next = views.get(area);
    next.node.hidden = false;
    next.node.inert = false;
    return next.owner.ready;
  }

  function build(area) {
    const node = el('section', 'ap-pane');
    node.dataset.area = area;
    const host = el('div', 'ap-component');
    body.append(node);
    const active = () => alive() && selected === area && !node.hidden;
    let generation = 0, instance = 0, pending = 0, picker, profileCheck, profileNote;
    const view = {
      node, owner: null,
      hasDraft: () => picker?.hasDraft() || view.owner?.hasDraft?.(),
      leave() {
        generation++;
        if (area === 'conversations' || area === 'profiles') view.owner?.leave?.();
        picker?.leave();
        if (profileCheck?.disabled) {
          host.inert = false;
          profileCheck.disabled = false;
          profileCheck.removeAttribute('aria-busy');
          profileNote.textContent = t('检测已过期，请重新检测。', 'Check expired. Check again.');
        }
      },
      rebind() {
        view.leave();
        picker?.rebind();
        if (area === 'delegations') view.owner = view.owner.rebind();
        else if (area === 'teams' || area === 'profiles') view.owner.rebind();
        else {
          view.owner?.materialChanged?.();
          view.owner?.refresh?.();
        }
      },
      localize() {
        node.setAttribute('aria-label', t(...labels[area]));
        picker?.localize();
        if (area === 'profiles') view.owner?.localize();
        if (profileCheck) profileCheck.textContent = t('检测委派能力', 'Check reviewers');
      },
    };
    function syncMaterial() {
      view.owner?.materialChanged?.();
    }
    function childInvoke(bound) {
      return async (method, params = {}) => {
        const read = ['read', 'capabilities', 'activeStops', 'pendingPermit'].includes(method);
        if (!alive() || bound !== instance || (!active() && !read)) throw Error('stale_workspace');
        const stamp = generation;
        const command = { ...params };
        delete command.material;
        if ((area === 'conversations' && ['submit', 'prepareHandoff'].includes(method)) ||
          (area === 'teams' && method === 'act' && command.type === 'startReview') ||
          (area === 'delegations' && method === 'act' && ['delegate', 'followup', 'invite', 'permit'].includes(command.type))) {
          command.material = picker.reference();
        }
        pending++;
        try {
          const result = await invoke(area, method, command);
          if (!alive() || bound !== instance || (method === 'probe' && stamp !== generation)) throw Error('stale_workspace');
          return result;
        } catch (error) {
          // Teams expects error.code, conversations expects Error.message.
          const code = error?.code || error?.message || 'failed';
          throw Object.assign(Error(code), { code, ...(error?.accepted === false && { accepted: false }) });
        } finally {
          pending--;
        }
      };
    }
    function mount(profiles = []) {
      view.owner?.dispose();
      const call = childInvoke(++instance);
      const material = () => picker.snapshot();
      if (area === 'conversations') view.owner = mountConversations(host, { invoke: call, material, chat, onHistory, projectPi });
      if (area === 'delegations') view.owner = mountDelegations(host, { invoke: call, material, profiles });
      if (area === 'teams') view.owner = mountAgentTeams(host, { material, read: () => call('read'), act: cmd => call('act', cmd) });
      if (area === 'profiles') view.owner = mountAgentProfiles(host, { invoke: call, readDraft });
      if (area === 'integration') {
        const current = () => alive() && views.get(area) === view && active();
        async function request(section, method, params) {
          const stamp = generation;
          if (!current()) throw Error('stale_workspace');
          const result = await invoke(section, method, params);
          if (!current() || stamp !== generation) throw Error('stale_workspace');
          return result;
        }
        view.owner = mountAgentIntegration(host, { invoke: call, proposals: {
          profiles: async () => (await request('delegations', 'profiles', {})).profiles,
          preview: path => request('material', 'preview', { selection: { files: [path] } }),
          async generate({ commandId, material, members }) {
            const { item } = await request('delegations', 'act', { type: 'delegate', commandId, material, members });
            const { items } = await request('delegations', 'read', {});
            const recorded = items.find(row => row.id === item.id && row.commandId === commandId &&
              row.materialDigest === material.digest);
            if (!recorded) throw Error('unknown');
            return recorded;
          },
        } });
      }
    }
    if (area === 'conversations' || area === 'delegations' || area === 'teams') {
      picker = materialPicker(node, invoke, active, syncMaterial, side ? readDraft : null);
    }
    if (area === 'delegations') {
      const controls = el('div', 'ap-profiles');
      profileNote = el('div', 'ap-note', t('检测可能启动本机工具。', 'Checking may start local tools.'));
      profileNote.setAttribute('role', 'status');
      const hasDraft = () => [...host.querySelectorAll('textarea')].some(input => input.value);
      profileCheck = button('profiles', '', async () => {
        if (!active()) return;
        if (pending || hasDraft() || view.owner?.hasInvitation?.()) {
          profileNote.textContent = t('请先处理未完成的请求或草稿，再重新检测。', 'Finish requests or drafts before checking again.');
          return;
        }
        const stamp = generation;
        profileCheck.disabled = true;
        profileCheck.setAttribute('aria-busy', 'true');
        profileNote.textContent = t('正在检测…', 'Checking…');
        host.inert = true;
        try {
          const result = await invoke('delegations', 'profiles', {});
          if (!active() || stamp !== generation) return;
          if (!Array.isArray(result?.profiles) || result.ok === false) throw Error('unavailable');
          const profiles = result.profiles;
          if (hasDraft() || pending || view.owner?.hasInvitation?.()) throw Error('busy');
          mount(profiles);
          profileNote.textContent = profiles.some(p => p.available && p.models?.length) ? t('仅可选择已核实的模型。', 'Only verified models can be selected.') :
            t('没有可用配置。', 'No profiles available.');
        } catch {
          if (active() && stamp === generation) {
            if (!hasDraft() && !pending && !view.owner?.hasInvitation?.()) mount();
            profileNote.textContent = t('检测未完成，无法确认委派能力。', 'Reviewer availability unconfirmed. Try again.');
          }
        } finally {
          if (stamp === generation && alive()) {
            host.inert = false;
            profileCheck.disabled = false;
            profileCheck.removeAttribute('aria-busy');
          }
        }
      });
      controls.append(profileCheck, profileNote);
      node.append(controls);
    }
    node.append(host);
    view.localize();
    mount();
    return view;
  }

  function localize() {
    back.textContent = chat ? t('返回 Pi', 'Back to Pi') : side ? t('收起', 'Hide') : mode === 'settings' ? t('返回设置', 'Back to settings') : t('返回项目任务', 'Back to project tasks');
    back.prepend(createIcon('chevronLeft', { size: 16 }));
    pi.textContent = t('返回 Pi', 'Back to Pi');
    heading.textContent = chat ? t('独立对话', 'Independent chat') : t('Agent 协作', 'Agent workspace');
    nav?.dispose();
    if (!chat) nav = createSegmentedControl({
      ariaLabel: heading.textContent, value: selected, options: tools.map(value => ({ value, label: t(...labels[value]) })),
      onChange: open,
    });
    if (nav) navigation.replaceChildren(nav.element);
    for (const view of views.values()) view.localize();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    nav?.dispose();
    for (const view of views.values()) {
      view.leave();
      view.owner.dispose();
    }
    views.clear();
    root.remove();
    if (owners.get(container) === api) owners.delete(container);
  }
  const api = { dispose, open, rebind() {
    if (!alive()) return;
    for (const view of views.values()) view.rebind();
  }, ready: null,
    invite: draft => views.get('delegations')?.owner?.invite(draft),
    leaveChat: () => views.get('conversations')?.leave(),
    refreshProject: () => views.get('conversations')?.owner.refreshProject(),
    refresh: area => views.get(area)?.owner?.refresh?.(),
    selectRoute: (route, result, currentVisit) => chat && alive() &&
      views.get('conversations')?.owner.selectRoute(route, result, currentVisit),
    selectChat: id => views.get('conversations')?.owner.selectChat(id),
    hasDraft: () => [...views.values()].some(view => view.hasDraft()) };
  owners.set(container, api);
  const unsubscribe = onUiLanguageChange(localize);
  localize();
  api.ready = open(selected);
  return api;
}
