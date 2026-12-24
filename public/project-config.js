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
import { runtimeStore } from './runtime-state.js';
import { projectDisplayName } from './util.js';
import { openModal } from './ui/modal.js';
import { toast } from './ui/toast.js';
import { createPicker } from './ui/picker.js';
import { setModel } from './rpc.js';
import { createFallbackSettings } from './ui/fallback-settings.js';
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
  box.className = 'field';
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
  n.className = 'cfg-note' + (kind ? ' ' + kind : '');
  n.textContent = text;
  return n;
}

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
  try { j = await fetchProjectConfig(target); }
  catch { return showSettingsProblem('读取项目配置失败。请重试。'); }
  if (!active) return;
  if (!targetCurrent(target) || !j || j.ok === false || !j.hasProject || !j.config) {
    return showSettingsProblem('读取项目配置失败或设置已失效。请重新打开项目设置。');
  }

  const cfg = j.config;
  const limits = j.limits || {};
  const instrLimit = limits.instructions || 32 * 1024;

  let fetchedModels = [];
  if (target.kind === 'runtime') {
    const live = runtimeModelsApi?.get(target.scope.conversationId)?.models;
    if (!Array.isArray(live) || !live.length) {
      const loading = card.querySelector('.cfg-note');
      if (loading) loading.textContent = '正在读取可用模型…';
      let options = null;
      try { options = await fetchDraftModelOptions(target.scope); }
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
  openModal((card, close) => {
    card.classList.add('wide');

    const h = document.createElement('h3');
    h.textContent = '项目设置';
    card.appendChild(h);

    const desc = document.createElement('div');
    desc.className = 'modal-desc';
    desc.textContent = target.kind === 'runtime'
      ? `正在编辑「${target.label}」的项目配置，保存在项目内的 .pi-gui/config.json。普通会话的指令与思考档位只在该会话首次启动时套用，之后以会话内已记录的设置为准；模型偏好已保存，现有会话仍使用当前模型。不会保存任何密钥。`
      : '这些偏好只对当前项目生效，保存在项目内的 .pi-gui/config.json，切换项目时会自动恢复。不会保存任何密钥（API Key、访问令牌都不会写进去）。';
    card.appendChild(desc);

    // 配置读不出来的原因（非法 JSON、版本不认识、权限…）—— 用户必须看到，
    // 否则他只会觉得「我明明设过，怎么没了」。
    if (j.configReadIssue === 'secure_files_unsupported') {
      card.appendChild(note(uiText('当前平台不支持安全读取项目配置，已使用默认值。请在 Windows 端管理项目设置。',
        'This platform cannot safely read project configuration. Defaults are in use. Manage project settings in Pi GUI on Windows.'), 'warn'));
    } else {
      for (const w of j.warnings || []) card.appendChild(note(w, 'warn'));
    }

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
      ? '此项目的新会话会使用这个模型。'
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
    const fIgnore = field('忽略规则', '每行一条。本轮只保存与展示，还没有接入 Git / 文件树消费。');
    const taIgnore = document.createElement('textarea');
    taIgnore.rows = 3;
    taIgnore.placeholder = 'node_modules\ndist\n*.log';
    taIgnore.value = (cfg.ignore || []).join('\n');
    fIgnore.insertBefore(taIgnore, fIgnore.querySelector('.hint'));
    card.appendChild(fIgnore);

    /* ---- 常用命令 ---- */
    const fCmds = field('常用命令', '本轮只保存与展示，不提供运行按钮 —— 现有可用的执行通道只有 pi 的 bash 命令，它会把这行命令与输出写进会话记录，等于替用户污染对话。');
    const cmdBox = document.createElement('div');
    cmdBox.className = 'cfg-cmds';

    function addCmdRow(name = '', command = '') {
      const row = document.createElement('div');
      row.className = 'cfg-cmd';

      const iName = document.createElement('input');
      iName.className = 'cfg-cmd-name';
      iName.placeholder = '名称';
      iName.value = name;

      const iCmd = document.createElement('input');
      iCmd.className = 'cfg-cmd-text';
      iCmd.placeholder = 'npm test';
      iCmd.value = command;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'cfg-cmd-del';
      del.title = '删除这一条';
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
    btnAddCmd.textContent = '添加一条';
    btnAddCmd.onclick = () => addCmdRow();

    fCmds.insertBefore(cmdBox, fCmds.querySelector('.hint'));
    fCmds.insertBefore(btnAddCmd, fCmds.querySelector('.hint'));
    card.appendChild(fCmds);

    /* ---- 动作 ---- */
    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    const btnReset = document.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'btn';
    btnReset.textContent = '恢复默认';
    btnReset.title = '把表单填回默认值，点「保存」才真正生效';
    btnReset.onclick = () => {
      // 只改表单，不直接写盘 —— 「恢复默认」误点的代价太大，多一步确认
      const d = j.defaults || { model: null, thinking: null, instructions: '', ignore: [], commands: [] };
      modelPicker.setValue('0');
      fallbackEditor.reset(d.fallback);
      thinkingPicker.setValue(d.thinking || '');
      taInstr.value = d.instructions || '';
      syncInstrHint();
      taIgnore.value = (d.ignore || []).join('\n');
      cmdBox.innerHTML = '';
      for (const c of d.commands || []) addCmdRow(c.name, c.command);
      if (!(d.commands || []).length) addCmdRow();
      toast('已填回默认值，点「保存」才会生效', 'info');
    };

    const btnCancel = document.createElement('button');
    btnCancel.type = 'button';
    btnCancel.className = 'btn';
    btnCancel.textContent = '取消';
    btnCancel.onclick = close;

    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'btn primary';
    btnSave.textContent = '保存';
    fallbackEditor.onChange(valid => { btnSave.disabled = !valid; });
    btnSave.onclick = async () => {
      if (!fallbackEditor.valid()) return toast('请先修正备用模型配置。', 'warn');
      const picked = choices[Number(modelPicker._state().value)] || choices[0];

      const commands = [];
      for (const row of cmdBox.querySelectorAll('.cfg-cmd')) {
        const name = row.querySelector('.cfg-cmd-name').value.trim();
        const command = row.querySelector('.cfg-cmd-text').value.trim();
        if (name && command) commands.push({ name, command });
      }

      const payload = {
        fallback: fallbackEditor.value(),
        model: picked.value,
        thinking: thinkingPicker._state().value || null,
        instructions: taInstr.value,
        ignore: taIgnore.value
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        commands,
      };

      if (!targetCurrent(target)) {
        toast('项目会话已变化，设置未保存。请重新打开项目设置。', 'warn');
        return;
      }
      btnSave.disabled = true;
      btnSave.textContent = '保存中…';
      const r = await saveProjectConfig(payload, target);
      btnSave.disabled = false;
      btnSave.textContent = '保存';
      if (!targetCurrent(target)) {
        toast('项目会话已变化；请重新打开项目设置确认保存状态。', 'warn');
        return;
      }

      if (!r || r.ok !== true) {
        // 保存失败就把弹层留着，用户的输入不能丢
        toast((r && r.error) || '保存失败', 'error');
        return;
      }

      close();
      for (const w of r.warnings || []) toast(w, 'warn');
      if (target.kind === 'runtime') {
        toast(r.applyOnNextStart
          ? '项目设置已保存；指令与思考档位将在此会话下次启动或重启时生效。模型偏好已保存，但现有会话不会自动切换模型。'
          : '项目设置已保存；现有会话的模型不会自动切换。', 'info');
        return;
      }
      // Classic retains the existing model-RPC and launch-restart behavior.
      await applyProjectPreferences(await fetchProjectConfig(target));
      if (r.restartRequired) toast('pi 正在按新配置重启…', 'info');
      else toast('项目设置已保存', 'info');
    };

    actions.append(btnReset, btnCancel, btnSave);
    card.appendChild(actions);
  }, () => {
    active = false;
    if (refreshModelChoices) document.removeEventListener('pi-gui:provider-visibility-change', refreshModelChoices);
    modelPicker?.destroy();
    thinkingPicker?.destroy();
    fallbackEditor?.dispose();
  });
}
