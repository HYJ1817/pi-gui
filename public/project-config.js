import { createIcon } from './ui/icons.js';
/* 当前项目的偏好设置（`<project>/.pi-gui/config.json`）。
 *
 * ---------- 这个模块做两件事 ----------
 *
 *   1. 设置界面：读 / 写当前项目的偏好（模型、思考档位、项目指令、忽略规则、常用命令）
 *   2. 恢复偏好：pi 就绪后，把配置里保存的模型落到当前会话上
 *
 * ---------- 为什么模型走 set_model 而不是启动参数 ----------
 *
 * 后端的 project-config 已经能算出一份「给 pi 的启动参数」，但里面**只有**
 * --thinking 与 --append-system-prompt，没有 --provider / --model。
 * 原因是实测出来的：pi 在非交互模式（含 --mode rpc）下，任何 type:"error"
 * 级别的启动诊断都会直接 process.exit(1)，而「provider 不存在」正是 error 级。
 * 真把项目配置里的模型当启动参数传，一旦那个引用过期，pi 就会退出 →
 * 后端每 1.2 秒重启一次 → 这个项目彻底打不开。这正是本轮要避免的。
 *
 * 所以模型改成：pi 起来之后，先拿 get_available_models 核对这个模型**还在不在**，
 * 在就用 RPC 的 set_model 落下去。set_model 失败只回 { success:false, error }，
 * 不退出、不动当前模型 —— 天然的可失败路径。核对不过就沿用当前模型 + 一次轻提示。
 *
 * 思考档位不走这条路：它当启动参数是安全的（实测非法值只打一条 warning），
 * 而且那样切项目时档位在 pi 启动前就定了，不会出现「先起来再改」的中间态。
 *
 * ---------- 为什么「当前生效值」不从这里来 ----------
 *
 * 生效值只有 pi 的 get_state 说了算（不支持的档位会被 pi 自己夹到邻近档位）。
 * 这里只拿它做对比展示，绝不缓存成另一份状态。 */
import { S, ownsWorkspace } from './state.js';
import { fetchProjectConfig, saveProjectConfig, fetchDraftModelOptions, gitConversationScope } from './api.js';
import { settingsModelCatalog } from './settings-model-catalog.js';
import { createWorkflowTemplates } from './workflow-templates.js';
import { runtimeStore } from './runtime-state.js';
import { projectDisplayName } from './util.js';
import { openModal } from './ui/modal.js';
import { toast } from './ui/toast.js';
import { createPicker } from './ui/picker.js';
import { setModel } from './rpc.js';
import { createFallbackSettings } from './ui/fallback-settings.js';
import { copyButton } from './ui/capability-setup.js';
import { modelIdentity } from './model-capabilities.js';
import { pickerProviderEnabled, pickerProvidersNotice, retryPickerProviders } from './provider-management/picker-visibility.js';
import { whenModels } from './usage.js';
import { uiText } from './ui-language.js';

/** 已经提示过「模型不可用」的那个「项目 + 模型」，避免每次重启都弹一遍。
 *
 * 键里带上 cwd 是有意的：切项目后同一个失效模型要重新提示一次，
 * 否则 B 项目会继承 A 项目「说过了」的记忆，用户看到的是「换了项目一声不吭」。 */
let warnedMissingModel = '';
let runtimeModelsApi = null;
/** Runtime 会话自己的模型目录。Classic 的 S.models 不能拿来填另一个项目的设置。 */
export function setRuntimeModelCatalog(api) { runtimeModelsApi = api; }

/* ---------- 为什么这里**不**缓存配置 ----------
 *
 * 早先这里存了一份 cfgData 做缓存，结果是个真实的坑：切换项目时
 * 前端只是等 pi 重启（见 projects.js 的 activateProject），没有任何地方
 * 会清掉这份缓存 —— 于是切到 B 项目之后，applyProjectPreferences 读到的
 * 还是 A 项目的配置，把 A 的模型按到 B 的会话上。
 *
 * 现在每次应用偏好都重新 GET 一次。代价是一次 HTTP 请求（切项目时本来就
 * 在等 pi 重启，这点开销看不见），换来的是「前端不持有项目状态的副本」——
 * 配置的唯一权威始终是后端那份文件，与 runtime 是唯一 cwd 权威同一个道理。 */

/** 读当前项目的配置。失败返回 null（调用方一律按「没配置」处理）。 */
export async function loadProjectConfig(generation = S.workspaceGeneration) {
  const j = await fetchProjectConfig();
  return ownsWorkspace(generation) && j && j.ok !== false ? j : null;
}

/* ---------- 恢复偏好 ---------- */

/**
 * pi 就绪后调用：把项目配置里保存的模型落到当前会话上。
 *
 * 不碰思考档位与项目指令 —— 那两个在 pi 启动时就通过启动参数确定了
 * （见 server/project-config.js 的 launchArgs）。
 *
 * @param preloaded 已经读好的配置（刚保存完那种「手上就有」的场景传进来，
 *                  省掉一次重复 GET）。不传就现读。
 */
export async function applyProjectPreferences(preloaded = null) {
  const generation = S.workspaceGeneration;
  const bridgeRun = S.bridgeRun;
  const j = preloaded || (await loadProjectConfig(generation));
  if (!ownsWorkspace(generation) || bridgeRun !== S.bridgeRun || S.bridgeState !== 'ready') return;
  if (!j || !j.hasProject || !j.config) return;
  if (j.cwd && S.cwd && j.cwd !== S.cwd) return;

  const cfg = j.config;
  const pins = j.env || {};

  // 环境变量显式钉住了模型 → 项目配置不参与（优先级：环境变量 > 项目配置）
  if (!cfg.model || pins.model || pins.provider) return;

  // 拿不到可用模型列表就沿用当前模型，不猜一个出来
  const models = await whenModels();
  if (!ownsWorkspace(generation) || bridgeRun !== S.bridgeRun || S.bridgeState !== 'ready') return;
  if (!models.length) return;

  const want = `${cfg.model.provider}/${cfg.model.id}`;
  const hit = models.find((m) => m.provider === cfg.model.provider && m.id === cfg.model.id);

  if (!hit) {
    // 静默降级 + 一次轻提示（同一个项目里的同一个失效模型只提示一次，
    // 免得 pi 每重启一次就弹一遍）
    const key = `${j.cwd || ''}|${want}`;
    if (warnedMissingModel !== key) {
      warnedMissingModel = key;
      toast(`项目配置里的模型 ${want} 已不可用，本次沿用当前模型。可在「项目设置」里改。`, 'warn');
    }
    return;
  }

  const cur = S.state && S.state.model;
  if (cur && cur.provider === hit.provider && cur.id === hit.id) return; // 已经是它，不用发命令

  setModel(hit.provider, hit.id, hit.name || hit.id);
}

/* ---------- 设置界面 ---------- */

const sameOwner = (a, b) => a === b || Boolean(a && b
  && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => a[key] === b[key]));

function settingsTarget() {
  const conversationId = gitConversationScope();
  if (conversationId) {
    const record = runtimeStore.get(conversationId), workspace = record?.item?.workspace;
    if (!workspace?.cwd || !workspace.workspaceId || !workspace.workspaceEpoch) return null;
    const label = projectDisplayName(workspace.cwd) || '所选项目';
    return { kind: 'runtime', cwd: workspace.cwd, label, scope: { conversationId, workspaceId: workspace.workspaceId,
      workspaceEpoch: workspace.workspaceEpoch, owner: record.owner ? { ...record.owner } : null } };
  }
  return S.hasProject && S.cwd ? { kind: 'classic', cwd: S.cwd, generation: S.workspaceGeneration,
    owner: S.legacyOwner ? { ...S.legacyOwner } : null } : null;
}

/** Navigation intent, not the Classic bridge's retained cwd, selects settings. */
export function hasProjectSettingsTarget() { return Boolean(settingsTarget()); }

function targetCurrent(target) {
  if (target.kind === 'classic') return ownsWorkspace(target.generation) && S.cwd === target.cwd && sameOwner(target.owner, S.legacyOwner || null);
  const record = runtimeStore.get(target.scope.conversationId), workspace = record?.item?.workspace;
  return workspace?.cwd === target.cwd && workspace.workspaceId === target.scope.workspaceId
    && workspace.workspaceEpoch === target.scope.workspaceEpoch && sameOwner(target.scope.owner, record.owner);
}

function field(label, hint) {
  const box = document.createElement('div');
  box.className = 'field cfg-field';
  const l = document.createElement('label');
  l.textContent = label;
  box.appendChild(l);
  if (hint) {
    const h = document.createElement('div');
    h.className = 'hint';
    h.textContent = hint;
    box.appendChild(h);
  }
  return box;
}

function note(text, kind = '') {
  const n = document.createElement('div');
  n.className = 'cfg-note plain' + (kind ? ' ' + kind : '');
  n.textContent = text;
  return n;
}

// Only display editable settings. No paths, request metadata or file witnesses.
function referenceField(title, config, rows = 7) {
  const box = field(title);
  const text = document.createElement('textarea');
  text.readOnly = true;
  text.rows = rows;
  text.setAttribute('aria-label', title);
  const none = uiText('未指定', 'Not set');
  const model = config.model ? config.model.provider + ' / ' + config.model.id : none;
  const fallback = config.fallback?.enabled ? uiText('开', 'On') : uiText('关', 'Off');
  text.value = [
    uiText('默认模型', 'Model') + ' · ' + model,
    uiText('思考强度', 'Thinking') + ' · ' + (config.thinking || none),
    uiText('项目指令', 'Instructions'), config.instructions || none,
    uiText('自动备用', 'Fallback') + ' · ' + fallback,
    ...(config.fallback?.chain || []).map((m, i) => (i + 1) + '. ' + m.providerId + ' / ' + m.modelId),
    uiText('忽略规则', 'Ignore'), (config.ignore || []).join('\n') || none,
    uiText('常用命令', 'Commands'), (config.commands || []).map(c => c.name + ' · ' + c.command).join('\n') || none,
  ].join('\n');
  text.setSelectionRange(0, 0);
  box.append(text, copyButton(text.value, uiText('复制内容', 'Copy text')));
  return box;
}

function hasRevision(data) {
  return typeof data?.revision === 'string' && data.revision.length > 0;
}

// Bound both the response and its body. A timed out PUT may have committed.
const settingsRequest = () => ({ signal: AbortSignal.timeout(30_000) });

export async function openProjectSettings() {
  const target = settingsTarget();
  if (!target) {
    toast('还没有选择项目：先在左侧选择项目会话，或添加文件夹。', 'info');
    return;
  }

  // Own the loading dialog before awaiting HTTP, so a late read cannot replace
  // a newer modal. The target stays B when navigation moves to C meanwhile.
  let active = true, card, close;
  openModal((node, dismiss) => {
    card = node; close = dismiss;
    const title = document.createElement('h3'); title.textContent = '项目设置';
    const loading = note('正在读取项目配置…'); loading.setAttribute('role', 'status');
    card.append(title, loading);
  }, () => { active = false; });
  function showSettingsProblem(message) {
    if (!active) return;
    card.replaceChildren();
    const title = document.createElement('h3'); title.textContent = '项目设置';
    const error = note(message, 'warn');
    error.setAttribute('role', 'alert');
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'btn primary'; retry.textContent = '重试';
    retry.onclick = () => { close(); openProjectSettings(); };
    card.append(title, error, retry);
  }
  let j;
  try { j = await fetchProjectConfig(target, settingsRequest()); }
  catch { return showSettingsProblem('读取项目配置失败。请重试。'); }
  if (!active) return;
  if (!targetCurrent(target) || !j || j.ok === false || !j.hasProject || !j.config || (j.cwd && j.cwd !== target.cwd)) {
    return showSettingsProblem('读取项目配置失败或设置已失效。请重新打开项目设置。');
  }

  // The server returned defaults, not a verified file. Never start an editor
  // or request a model catalog for a draft that cannot be saved.
  if (j.configReadIssue === 'secure_files_unsupported') {
    const project = target.label || projectDisplayName(target.cwd);
    const title = document.createElement('h3');
    title.id = 'projectSettingsTitle';
    title.textContent = uiText('项目设置（只读）', 'Project settings (read-only)');
    const reason = note(uiText('当前平台无法安全读写项目配置。请在 Windows 端管理项目设置。',
      'This platform cannot safely read or write project configuration. Manage project settings on Windows.'), 'warn');
    reason.id = 'projectSettingsReason';
    reason.setAttribute('role', 'status');
    const defaults = referenceField(uiText(`「${project}」的默认值`, `Defaults for “${project}”`), j.config, 9);
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const done = document.createElement('button');
    done.type = 'button'; done.className = 'btn'; done.textContent = uiText('关闭', 'Close');
    done.onclick = close;
    actions.appendChild(done);
    card.setAttribute('aria-labelledby', title.id);
    card.setAttribute('aria-describedby', reason.id);
    card.replaceChildren(title, reason, defaults, actions);
    done.focus();
    return;
  }

  let fetchedModels = [];
  if (target.kind === 'runtime') {
    const live = runtimeModelsApi?.get(target.scope.conversationId)?.models;
    if (!Array.isArray(live) || !live.length) {
      const loading = card.querySelector('.cfg-note');
      if (loading) loading.textContent = '正在读取可用模型…';
      let options = null;
      try { options = await fetchDraftModelOptions(target.scope, settingsRequest()); }
      catch { return showSettingsProblem('读取可用模型失败。请重试。'); }
      if (!active) return;
      if (!targetCurrent(target)) return showSettingsProblem('会话已变化，请重新打开项目设置。');
      if (options?.ok && Array.isArray(options.models)) fetchedModels = options.models;
    }
  }
  if (!active) return;
  if (!targetCurrent(target)) return showSettingsProblem('会话已变化，请重新打开项目设置。');
  card.replaceChildren();
  const catalog = settingsModelCatalog({
    kind: target.kind,
    live: target.kind === 'runtime' ? runtimeModelsApi?.get(target.scope.conversationId)?.models : [],
    fetched: fetchedModels,
    classic: S.models,
  });
  editProjectSettings(target, j, catalog);
}

// A fresh edit always mounts a complete snapshot, including unavailable models,
// empty fields and the ordered fallback chain. A preview never changes j.
function editProjectSettings(target, j, catalog, previousDraft = null) {
  const cfg = j.config;
  const instrLimit = j.limits?.instructions || 32 * 1024;
  let active = true;

  /* 模型下拉的可选项。用下标当 value —— 模型 id 里可能带 `/`
   * （OpenRouter 那类），拼成 "provider/id" 再切回来会切错。
   * 按供应商分组：这台机器上 get_available_models 能返回 400 多个模型，
   * 平铺一个 select 是没法用的。 */
  const choices = [{ value: null, label: '（不指定，跟随 pi 的默认）' }];
  const groups = new Map();
  for (const m of catalog) {
    const key = modelIdentity(m).providerId || '默认';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  for (const [provider, list] of groups) {
    for (const m of list) {
      const { providerId, modelId } = modelIdentity(m);
      choices.push({ value: { provider: providerId, id: modelId || m.name }, label: m.name || modelId, group: provider });
    }
  }
  // 配置里存的模型当前不在可用列表里（供应商删了模型、没配 key…）——
  // 补一个占位项，否则一打开设置就会被下拉框悄悄改成别的模型。
  const savedKey = cfg.model ? `${cfg.model.provider}/${cfg.model.id}` : '';
  const savedIdx = cfg.model ? choices.findIndex((c) => c.value && c.value.provider === cfg.model.provider && c.value.id === cfg.model.id) : -1;
  if (cfg.model && savedIdx === -1) {
    choices.splice(1, 0, { value: cfg.model, label: `${savedKey}（当前不可用）`, group: '', stale: true });
  }
  const modelValue = cfg.model ? String(choices.findIndex((c) => c.value && c.value.provider === cfg.model.provider && c.value.id === cfg.model.id)) : '0';

  // 不重排 choices 的稳定下标。已选值即使停用也保留为不可点的占位，
  // 因此编辑项目的其他字段不会把原偏好覆盖成另一模型或“不指定”。
  function modelOptions(selected) {
    return choices.flatMap((choice, index) => {
      const blocked = choice.value && !pickerProviderEnabled(choice.value.provider);
      if (blocked && String(index) !== selected) return [];
      const status = blocked ? (pickerProvidersNotice() ? '状态待确认' : '服务已停用') : '';
      const label = choice.group ? choice.group + ' · ' + choice.label : choice.label;
      return [{ value: String(index), label: status ? label + '（' + status + '）' : label,
        title: status || (choice.stale ? '当前不可用' : ''), disabled: Boolean(blocked) }];
    });
  }

  let refreshModelChoices = null;
  let modelPicker = null;
  let thinkingPicker = null;
  let fallbackEditor = null;
  let workflows = null;
  openModal((dialog, close) => {
    dialog.classList.add('wide');
    const card = document.createElement('div');
    dialog.appendChild(card);

    const h = document.createElement('h3');
    h.id = 'projectSettingsTitle';
    h.textContent = uiText('项目设置', 'Project settings');
    dialog.setAttribute('aria-labelledby', h.id);
    const header = document.createElement('div');
    header.className = 'workflow-heading';
    // Keep both drafts in this dialog. Only readForm() may supply a config PUT.
    workflows = createWorkflowTemplates({
      dialog, settings: card, title: h, target, catalog, levels: j.thinkingLevels,
      project: target.label || projectDisplayName(target.cwd),
      current: () => active && targetCurrent(target),
    });
    header.append(h, workflows.entry);
    card.appendChild(header);

    const desc = document.createElement('div');
    desc.className = 'modal-desc';
    desc.textContent = target.kind === 'runtime'
      ? uiText(`正在编辑「${target.label}」的 .pi-gui/config.json。项目指令在会话下次启动时加载。已有的会话偏好和环境变量优先于项目的模型与思考档位。不会保存任何密钥。`,
        `Editing .pi-gui/config.json for “${target.label}”. Instructions load on the next start. Saved session preferences and environment variables take precedence over the project model and thinking level. No credentials are saved.`)
      : '这些偏好只对当前项目生效，保存在项目内的 .pi-gui/config.json，切换项目时会自动恢复。不会保存任何密钥（API Key、访问令牌都不会写进去）。';
    card.appendChild(desc);

    if (previousDraft) {
      card.appendChild(note(uiText('已载入最新设置。请重新选择要改的项，上一份草稿仅供对照。',
        'Latest settings loaded. Reapply your changes using the previous draft for reference.')));
      const reference = referenceField(uiText('上一份草稿（只读）', 'Previous draft (read-only)'), previousDraft);
      const toggle = document.createElement('button');
      toggle.type = 'button'; toggle.className = 'btn tiny';
      function showDraft(visible) {
        reference.hidden = !visible;
        toggle.setAttribute('aria-expanded', String(visible));
        toggle.textContent = visible ? uiText('收起草稿', 'Hide draft') : uiText('查看上一份草稿', 'View previous draft');
      }
      toggle.onclick = () => showDraft(reference.hidden);
      showDraft(false);
      card.append(toggle, reference);
    }

    // 配置读不出来的原因（非法 JSON、版本不认识、权限…）—— 用户必须看到，
    // 否则他只会觉得「我明明设过，怎么没了」。
    for (const w of j.warnings || []) card.appendChild(note(w, 'warn'));
    if (j.instructionsMissing) card.appendChild(note(uiText('项目指令还在，启动所需的指令文件缺失。可以在这里重建。',
      'Your instructions are intact. Rebuild the missing file used to start pi.'), 'warn'));

    // 环境变量把某个开关钉住了：说了比不说好，否则改完没反应最难查
    if (j.env && j.env.model) card.appendChild(note('环境变量已固定模型（PI_MODEL / PI_PROVIDER），这里的模型不会生效。', 'dim'));

    /* 已保存值 vs 当前生效值。
     * 两个来源不同、可能不一致，摊开写清楚比只显示一个更诚实：
     *   已保存 = 这个项目希望用的（本文件）
     *   生效中 = pi 现在真的在用的（get_state 回读） */
    // The Classic Pi state is unrelated to a selected ordinary conversation;
    // never project its model/thinking values into another project's settings.
    const cur = target.kind === 'runtime' ? {} : (S.state || {});
    const effModel = cur.model ? `${cur.model.provider || '?'}/${cur.model.id || cur.model.name || '?'}` : '';
    const effThink = cur.thinkingLevel || '';
    const bits = [];
    if (effModel) bits.push(`生效中的模型 ${effModel}`);
    if (effThink) bits.push(`思考档位 ${effThink}`);
    if (bits.length) card.appendChild(note(bits.join('　·　'), 'dim'));

    /* ---- 默认模型 ---- */
    const fModel = field('默认模型', target.kind === 'runtime'
      ? uiText('未指定模型时，会话启动时会尝试使用此模型。', 'Sessions with no model preference try this model on startup.')
      : '切换到这个项目时自动使用。模型失效时会沿用当前模型并提示一次，不会让项目打不开。');
    modelPicker = createPicker({
      value: modelValue,
      options: modelOptions(modelValue),
      label: '默认模型',
      fallbackLabel: '（不指定，跟随 pi 的默认）',
      tabBehavior: 'advance',
      className: 'project-config-picker',
      onSelect: value => {
        const target = choices[Number(value)]?.value;
        if (target && !pickerProviderEnabled(target.provider)) return false;
        fallbackEditor.refresh();
      },
    });
    fModel.insertBefore(modelPicker.element, fModel.querySelector('.hint'));
    card.appendChild(fModel);
    if (!catalog.length) {
      card.appendChild(note(target.kind === 'runtime'
        ? '还没有读到这个会话的可用模型。等会话就绪后重新打开这个窗口。'
        : '可用模型列表还没到手，下拉里暂时只有「不指定」—— 稍后重新打开这个窗口就有完整列表了。', 'dim'));
    }

    fallbackEditor = createFallbackSettings(cfg.fallback, () => choices[Number(modelPicker._state().value)]?.value || cur.model, catalog);
    card.appendChild(fallbackEditor.element);
    const providerNotice = note('');
    providerNotice.setAttribute('role', 'status');
    fModel.appendChild(providerNotice);
    function showProviderNotice() {
      const notice = pickerProvidersNotice();
      providerNotice.hidden = !notice;
      providerNotice.textContent = notice?.message || '';
      if (notice?.retryable) {
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'btn tiny'; retry.textContent = '重试';
        retry.onclick = retryPickerProviders;
        providerNotice.appendChild(retry);
      }
    }
    showProviderNotice();
    refreshModelChoices = () => {
      if (!modelPicker.element.isConnected || !targetCurrent(target)) return;
      modelPicker.setOptions(modelOptions(modelPicker._state().value));
      workflows.refreshModels();
      fallbackEditor.refresh();
      showProviderNotice();
    };
    document.addEventListener('pi-gui:provider-visibility-change', refreshModelChoices);

    /* ---- 思考强度 ---- */
    // 用 pi 的**完整**档位列表，而不是当前模型支持的那几个 ——
    // 这是项目偏好，换个模型还要用；具体落到哪一档由 pi 按当时的模型决定。
    const fThink = field('思考强度', '不同模型支持的档位不同，pi 会把它夹到该模型支持的档位；实际生效值看界面上的「思考 …」。');
    const thinkOpts = [{ v: '', t: '（不指定，跟随 pi 的默认）' }];
    for (const lv of j.thinkingLevels || []) thinkOpts.push({ v: lv, t: lv });
    thinkingPicker = createPicker({
      value: cfg.thinking || '',
      options: thinkOpts.map(option => ({ value: option.v, label: option.t })),
      label: '思考强度',
      tabBehavior: 'advance',
      className: 'project-config-picker',
    });
    fThink.insertBefore(thinkingPicker.element, fThink.querySelector('.hint'));
    card.appendChild(fThink);

    /* ---- 项目指令 ---- */
    const fInstr = field('项目指令');
    const taInstr = document.createElement('textarea');
    taInstr.rows = 5;
    taInstr.placeholder = '例如：\n这个项目用 TypeScript\n不要修改 generated/\n提交前先跑 npm test';
    taInstr.value = cfg.instructions || '';
    const instrHint = document.createElement('div');
    instrHint.className = 'hint';
    const syncInstrHint = () => {
      const n = taInstr.value.length;
      instrHint.textContent =
        `作为系统提示词的附加段注入 pi（pi 的 --append-system-prompt），不改写对话内容。` +
        `保存后需要重启 pi 才生效。${n} / ${instrLimit} 字`;
      instrHint.classList.toggle('over', n > instrLimit);
    };
    taInstr.addEventListener('input', syncInstrHint);
    syncInstrHint();
    fInstr.append(taInstr, instrHint);
    card.appendChild(fInstr);

    /* ---- 忽略规则 ---- */
    const fIgnore = field(uiText('忽略规则', 'Ignore rules'), uiText('每行一条。仅保存在项目设置中，不影响 Git 或文件树。',
      'One rule per line. Saved here only. Git and the file tree are unaffected.'));
    const taIgnore = document.createElement('textarea');
    taIgnore.rows = 3;
    taIgnore.placeholder = 'node_modules\ndist\n*.log';
    taIgnore.value = (cfg.ignore || []).join('\n');
    fIgnore.insertBefore(taIgnore, fIgnore.querySelector('.hint'));
    card.appendChild(fIgnore);

    /* ---- 常用命令 ---- */
    const fCmds = field(uiText('常用命令', 'Saved commands'), uiText('这里仅保存命令。需要运行时，请复制到终端。',
      'Commands are saved here. Copy a command to the terminal to run it.'));
    const cmdBox = document.createElement('div');
    cmdBox.className = 'cfg-cmds';
    const readCommand = new WeakMap();

    function commandField(value, className, label, placeholder) {
      const input = document.createElement('textarea');
      input.className = className;
      input.setAttribute('aria-label', label);
      input.placeholder = placeholder;
      input.value = value;
      const fit = () => { input.rows = Math.min(4, input.value.split('\n').length); };
      fit();
      input.addEventListener('input', fit);
      return input;
    }

    function addCmdRow(name = '', command = '') {
      const row = document.createElement('div');
      row.className = 'cfg-cmd';

      const nameLabel = uiText('名称', 'Name');
      const iName = commandField(name, 'cfg-cmd-name', nameLabel, nameLabel);
      const iCmd = commandField(command, 'cfg-cmd-text', uiText('命令', 'Command'), 'npm test');
      // Textareas show LF. Keep exact originals with the row, even if a
      // preceding row is removed or only the other field is edited.
      const initialName = iName.value, initialCommand = iCmd.value;
      readCommand.set(row, () => ({ name: iName.value === initialName ? name : iName.value,
        command: iCmd.value === initialCommand ? command : iCmd.value }));

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'cfg-cmd-del';
      del.title = uiText('删除这一条', 'Remove command');
      del.setAttribute('aria-label', del.title);
      del.append(createIcon('close'));
      del.onclick = () => row.remove();

      row.append(iName, iCmd, del);
      cmdBox.appendChild(row);
      return row;
    }
    for (const c of cfg.commands || []) addCmdRow(c.name, c.command);
    if (!(cfg.commands || []).length) addCmdRow();

    const btnAddCmd = document.createElement('button');
    btnAddCmd.type = 'button';
    btnAddCmd.className = 'btn tiny';
    btnAddCmd.textContent = uiText('添加一条', 'Add command');
    btnAddCmd.onclick = () => addCmdRow();

    fCmds.insertBefore(cmdBox, fCmds.querySelector('.hint'));
    fCmds.insertBefore(btnAddCmd, fCmds.querySelector('.hint'));
    card.appendChild(fCmds);

    /* ---- 动作 ---- */
    const feedback = document.createElement('div');
    feedback.className = 'cfg-feedback';
    card.appendChild(feedback);
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    let saving = false, needsReview = false, reset = false;

    const btnReset = document.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'btn';
    btnReset.textContent = '恢复默认';
    btnReset.title = '把表单填回默认值，点「保存」才真正生效';
    btnReset.onclick = () => {
      reset = true;
      // 只改表单，不直接写盘 —— 「恢复默认」误点的代价太大，多一步确认
      const d = j.defaults || { model: null, thinking: null, instructions: '', ignore: [], commands: [] };
      modelPicker.setValue('0');
      fallbackEditor.reset(d.fallback);
      thinkingPicker.setValue(d.thinking || '');
      taInstr.value = d.instructions || '';
      syncInstrHint();
      taIgnore.value = (d.ignore || []).join('\n');
      cmdBox.replaceChildren();
      for (const c of d.commands || []) addCmdRow(c.name, c.command);
      if (!(d.commands || []).length) addCmdRow();
      toast('已填回默认值，点「保存」才会生效', 'info');
    };

    const btnCancel = document.createElement('button');
    btnCancel.type = 'button';
    btnCancel.className = 'btn';
    btnCancel.textContent = uiText('取消', 'Cancel');
    btnCancel.onclick = close;

    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'btn primary';
    const repair = Boolean((j.warnings?.length || j.instructionsMissing) && hasRevision(j));
    const saveText = j.unsupportedVersion ? uiText('覆盖新版配置', 'Replace newer settings')
      : repair ? uiText('修复并保存', 'Repair and save') : uiText('保存', 'Save');
    btnSave.textContent = saveText;
    function updateActions() {
      btnSave.disabled = saving || needsReview || !fallbackEditor.valid() || !hasRevision(j);
      btnReset.disabled = saving || needsReview || !hasRevision(j);
      btnReset.hidden = btnSave.hidden = needsReview;
      btnCancel.disabled = saving;
    }
    actions.append(btnReset, btnCancel, btnSave);
    card.appendChild(actions);
    fallbackEditor.onChange(updateActions);
    const initialInstructions = taInstr.value, initialIgnore = taIgnore.value;
    function readForm() {
      const commands = [...cmdBox.children].map(row => readCommand.get(row)()).filter(row => row.name || row.command);
      return {
        fallback: fallbackEditor.value(),
        model: choices[Number(modelPicker._state().value)]?.value || null,
        thinking: thinkingPicker._state().value || null,
        // The browser normalizes CRLF in textareas. Editing another field must
        // not rewrite the original instructions or make an untouched form dirty.
        instructions: taInstr.value === initialInstructions ? cfg.instructions : taInstr.value,
        ignore: taIgnore.value === initialIgnore ? cfg.ignore : taIgnore.value.split('\n').map(s => s.trim()).filter(Boolean),
        commands,
      };
    }
    const initialForm = JSON.stringify(readForm());

    function report(message) {
      const problem = note(message, 'warn');
      problem.setAttribute('role', 'alert');
      feedback.replaceChildren(problem);
      actions.replaceChildren(btnReset, btnCancel, btnSave);
      problem.tabIndex = -1;
      problem.focus();
      return problem;
    }
    const invalidTarget = uiText('项目会话已变化。请复制需要保留的内容，再重新打开项目设置。',
      'The session changed. Copy your edits and reopen project settings.');
    function review(message, failedRead = false) {
      needsReview = true;
      updateActions();
      const problem = report(failedRead
        ? message + ' ' + uiText('暂时无法读取最新版，请重试。', 'Could not read the latest settings. Try again.') : message);
      const view = document.createElement('button');
      view.type = 'button'; view.className = 'btn primary';
      view.textContent = uiText('查看最新设置', 'View latest settings');
      actions.prepend(view);
      actions.scrollIntoView?.({ block: 'end' });
      view.onclick = async () => {
        if (!active || view.disabled) return;
        if (!targetCurrent(target)) return report(invalidTarget);
        view.disabled = true;
        view.textContent = uiText('正在读取…', 'Reading…');
        const latest = await fetchProjectConfig(target, settingsRequest());
        if (!active) return;
        if (!targetCurrent(target)) return report(invalidTarget);
        if (!latest?.ok || !latest.hasProject || latest.cwd !== target.cwd || !latest.config || !hasRevision(latest)) {
          return review(message, true);
        }
        problem.textContent = message;
        const reference = referenceField(uiText('最新设置（只读）', 'Latest settings (read-only)'), latest.config);
        const back = document.createElement('button');
        back.type = 'button'; back.className = 'btn'; back.textContent = uiText('返回草稿', 'Back to draft');
        back.onclick = () => { review(message); taInstr.focus(); };
        const adopt = document.createElement('button');
        adopt.type = 'button'; adopt.className = 'btn primary';
        adopt.textContent = uiText('按最新版重新编辑', 'Edit from latest');
        adopt.onclick = () => {
          if (!active) return;
          if (!targetCurrent(target)) return report(invalidTarget);
          editProjectSettings(target, latest, catalog, readForm());
        };
        const details = [];
        if (latest.exists === false) details.push(note(uiText('配置文件不存在，以下为默认值。', 'No settings file exists. Showing defaults.')));
        for (const warning of latest.warnings || []) details.push(note(warning, 'warn'));
        feedback.replaceChildren(problem, ...details, reference);
        view.remove();
        actions.append(back, adopt);
        reference.querySelector('textarea').focus();
        actions.scrollIntoView?.({ block: 'end' });
      };
    }
    if (!hasRevision(j)) {
      review(uiText('无法核对打开时的版本。草稿不会写入，请先查看最新设置。',
        'The original version is unavailable. Review the latest settings before saving.'));
    }

    btnSave.onclick = async () => {
      if (!active || btnSave.disabled) return;
      if (!targetCurrent(target)) return report(invalidTarget);
      for (const row of cmdBox.children) {
        const name = row.querySelector('.cfg-cmd-name'), command = row.querySelector('.cfg-cmd-text');
        if (Boolean(name.value.trim()) === Boolean(command.value.trim())) continue;
        report(uiText('请补全常用命令的名称和命令内容，或删除这一行。',
          'Fill in both the name and command or remove this row.'));
        (name.value.trim() ? command : name).focus();
        return;
      }
      const form = readForm();
      const untouched = !reset && JSON.stringify(form) === initialForm;
      if (untouched && !repair) {
        close();
        return toast(uiText('设置没有改动', 'No settings changed'), 'info');
      }
      // A missing launch file alone needs only a revision-checked repair.
      // Never republish browser-projected settings for this operation.
      const rebuildOnly = untouched && j.instructionsMissing && !j.warnings?.length;
      const payload = rebuildOnly ? {} : form;
      if (!rebuildOnly) payload.commands = form.commands.map(c => ({ name: c.name.trim(), command: c.command.trim() }))
        .filter(c => c.name && c.command);
      payload.expectedRevision = j.revision;
      if (reset || repair) payload.saveIntent = reset ? 'reset' : 'repair';
      saving = true;
      dialog.setAttribute('aria-busy', 'true');
      workflows.entry.disabled = true;
      updateActions();
      feedback.replaceChildren();
      const fields = [...card.querySelectorAll('.field')];
      for (const field of fields) field.inert = true;
      btnSave.textContent = uiText('保存中…', 'Saving…');
      const r = await saveProjectConfig(payload, target, settingsRequest());
      if (!active) return;
      saving = false;
      dialog.removeAttribute('aria-busy');
      workflows.entry.disabled = false;
      for (const field of fields) field.inert = false;
      updateActions();
      btnSave.textContent = saveText;
      if (typeof r?.ok !== 'boolean' || r.network || r.commitState === 'unknown') {
        return review(uiText('保存结果尚未确认。你的修改还在，请先核对最新设置。系统不会自动重试。',
          'Save result unknown. Your draft is here. Check the latest settings before trying again.'));
      }
      if (r.code === 'project_config_changed') {
        return review(uiText('项目设置已在别处更新。这次没有保存，你的修改还在。',
          'Settings changed elsewhere. Nothing was saved. Your draft is here.'));
      }
      if (r.ok !== true) {
        const message = r.error || uiText('保存失败', 'Save failed');
        report(message);
        return toast(message, 'error');
      }

      close();
      if (r.applicationPending || (r.restartRequired && !r.restarted)) {
        const pending = uiText('项目设置已保存，本次运行尚未确认应用新设置。',
          'Settings saved. Changes may not have taken effect in this session.');
        return toast([pending, ...(r.warnings || [])].join(' '), 'warn');
      }
      for (const w of r.warnings || []) toast(w, 'warn');
      if (r.unchanged) return toast(uiText('设置没有改动', 'No settings changed'), 'info');
      if (target.kind === 'runtime') {
        toast(r.applyOnNextStart
          ? uiText('项目设置已保存，下次启动时加载。已有会话偏好和环境变量优先。',
            'Project settings saved for next startup. Session preferences and environment variables take precedence.')
          : uiText('项目设置已保存，当前会话的模型不变。', 'Project settings saved. The current session keeps its model.'), 'info');
        return;
      }
      if (r.restarted) return toast(uiText('项目设置已保存，已请求重启 pi。', 'Settings saved. Restart requested.'), 'info');
      if (targetCurrent(target)) {
        const latest = await fetchProjectConfig(target, settingsRequest());
        if (targetCurrent(target) && latest?.ok) await applyProjectPreferences(latest);
      }
      toast(uiText('项目设置已保存', 'Project settings saved'), 'info');
    };

  }, () => {
    active = false;
    if (refreshModelChoices) document.removeEventListener('pi-gui:provider-visibility-change', refreshModelChoices);
    workflows?.dispose();
    modelPicker?.destroy();
    thinkingPicker?.destroy();
    fallbackEditor?.dispose();
  });
}
