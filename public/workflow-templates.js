/* Project settings subview. The owning dialog keeps its original form mounted
 * and owns disposal, including portaled menus and in-flight clipboard feedback. */
import { createSettingsRow, createSegmentedControl } from './ui/primitives.js';
import { createPicker } from './ui/picker.js';
import { uiText as t } from './ui-language.js';
import { modelIdentity } from './model-capabilities.js';
import { pickerProviderEnabled, pickerProvidersNotice } from './provider-management/picker-visibility.js';
import { workflowPresets, workflowFields, workflowDefaults, workflowPlan, workflowStore,
  validWorkflowLevel, validWorkflowModel } from './workflow-template-model.js';

function element(tag, className, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(action, label, variant = '') {
  const node = element('button', 'btn' + (variant ? ' ' + variant : ''), label);
  node.type = 'button';
  node.dataset.workflow = action;
  return node;
}

const modelKey = model => model ? JSON.stringify([model.providerId, model.modelId]) : '';

function modelOptions(catalog, selected) {
  const items = [{ value: '', model: null, label: t('跟随项目偏好', 'Project preference') }];
  const seen = new Set();
  for (const entry of catalog) {
    const model = modelIdentity(entry);
    if (!validWorkflowModel(model) || !pickerProviderEnabled(model.providerId)) continue;
    const value = modelKey(model);
    if (seen.has(value)) continue;
    seen.add(value);
    items.push({ value, model, label: model.providerId + ' · ' + model.modelId });
  }
  if (selected && !seen.has(modelKey(selected))) {
    items.push({ value: modelKey(selected), model: selected, disabled: true,
      label: t('待核对', 'Check availability') + ' · ' + selected.providerId + ' · ' + selected.modelId });
  }
  return items;
}

function thinkingOptions(levels, selected) {
  const items = [{ value: '', label: t('跟随项目偏好', 'Project preference') }];
  for (const value of levels) if (validWorkflowLevel(value)) items.push({ value, label: value });
  if (selected && !items.some(item => item.value === selected)) {
    items.push({ value: selected, label: t('待核对', 'Check availability') + ' · ' + selected, disabled: true });
  }
  return items;
}

function storageMessage(reason) {
  switch (reason) {
    case 'identity': return t('项目身份不完整，无法保存。请重新打开项目设置。',
      'Project identity unavailable. Reopen project settings to save.');
    case 'invalid': return t('模板格式异常，未覆盖本地记录。仍可审阅和复制计划。',
      'Invalid template data. Local records are unchanged. You can still review and copy the plan.');
    case 'read': return t('无法读取本地模板。请先复制计划，检查存储权限后重新打开。',
      'Cannot read local templates. Copy the plan, check storage access and reopen.');
    case 'conflict': return t('模板已在别处更改，未覆盖。请复制计划后重新打开。',
      'Templates changed elsewhere. No overwrite. Copy the plan and reopen.');
    case 'unconfirmed': return t('无法确认保存结果。请复制计划后重新打开核对。',
      'Save unconfirmed. Copy the plan and reopen to check.');
    case 'write': return t('本地保存失败，草稿仍在。请检查存储空间或权限后重试。',
      'Local save failed. Your draft is here. Check storage space or access and retry.');
    case 'stale': return t('项目会话已变化，未保存。请复制计划后重新打开。',
      'Session changed. Nothing saved. Copy the plan and reopen.');
    default: return '';
  }
}

function createEditor({ target, current, project, catalog, levels, back }) {
  const store = workflowStore(target);
  const drafts = new Map();
  const choices = workflowPresets();
  let id = store.saved?.active || 'standard';
  let disposed = false, copyGeneration = 0;
  const draft = () => drafts.get(id) || store.saved?.templates[id] || workflowDefaults(id);

  const pane = element('section', 'workflow-pane');
  pane.id = 'workflowTemplates';
  const header = element('div', 'workflow-heading');
  const heading = element('h3', '', t('Agent 工作流模板', 'Agent workflow templates'));
  heading.id = 'workflowTemplatesTitle';
  const goBack = button('back', t('返回项目设置', 'Back to settings'), 'tiny');
  header.append(heading, goBack);
  const context = element('div', 'workflow-context',
    t('仅保存在本机，不改项目配置，不执行或授权。', 'Local only. No project file changes, execution or permissions.'));
  const name = element('strong', 'workflow-project', project);
  context.prepend(name);
  const body = element('div', 'workflow-body');
  const presets = createSegmentedControl({
    options: choices, value: id, ariaLabel: t('工作流预设', 'Workflow preset'),
    onChange(next) {
      id = next;
      body.scrollTop = 0;
      loadDraft();
    },
  });
  const group = element('div', 'workflow-presets');
  group.append(presets.element);
  const fields = element('div', 'workflow-fields');
  const notice = element('div', 'workflow-notice');
  const pickers = new Map();
  const plan = element('textarea', 'ds-input workflow-plan');
  plan.readOnly = true;
  plan.spellcheck = false;
  plan.setAttribute('aria-label', t('执行计划（只读）', 'Execution plan (read-only)'));
  plan.hidden = true;
  const result = element('div', 'workflow-result');
  result.setAttribute('role', 'status');
  const error = element('div', 'workflow-error');
  error.setAttribute('role', 'alert');
  const copyStatus = element('div', 'workflow-copy-status');
  copyStatus.setAttribute('role', 'status');
  const actions = element('div', 'modal-actions workflow-actions');
  const reset = button('reset', t('恢复预设', 'Reset preset'), 'ghost');
  const review = button('review', t('审阅计划', 'Review plan'));
  const copy = button('copy', t('复制计划', 'Copy plan'));
  const save = button('save', t('保存模板', 'Save template'), 'primary');
  copy.hidden = true;
  save.disabled = Boolean(store.error);
  actions.append(reset, review, copy, save);
  body.append(group, fields, plan);
  pane.append(header, context, body, error, result, copyStatus, actions);

  let models = [], thinking = [];
  function addPicker(field, label, options) {
    const picker = createPicker({
      label, field: 'workflow-' + field, className: 'workflow-picker', options, tabBehavior: 'advance',
      onSelect(value) {
        const option = field === 'model' ? models.find(item => item.value === value) : null;
        if (field === 'model' && (!option || option.disabled || (option.model && !pickerProviderEnabled(option.model.providerId)))) return false;
        drafts.set(id, { ...draft(), [field]: field === 'model' ? option.model : value });
        refreshPlan();
        showState();
      },
    });
    pickers.set(field, picker);
    fields.append(createSettingsRow({ label, control: picker, flat: true, divider: false }));
  }
  addPicker('model', t('模型', 'Model'), []);
  fields.append(notice);
  addPicker('thinking', t('思考强度', 'Thinking'), []);
  for (const { field, label, options } of workflowFields()) addPicker(field, label, options);

  function showState() {
    const saved = store.saved?.templates[id];
    const dirty = drafts.has(id) && JSON.stringify(saved) !== JSON.stringify(draft());
    error.textContent = storageMessage(store.error);
    result.textContent = store.error ? '' : dirty
      ? t('当前模板有未保存的修改。', 'This template has unsaved edits.')
      : saved ? t('已保存在本机。', 'Saved locally.') : t('内置预设，尚未保存。', 'Built-in preset. Not saved yet.');
  }

  function refreshPlan() {
    const selected = models.find(item => item.value === modelKey(draft().model));
    const level = thinking.find(item => item.value === draft().thinking);
    if (selected?.disabled || level?.disabled) {
      notice.textContent = t('已保留原选项，当前目录无法确认。执行前请重新核对模型和档位。',
        'Saved choice retained. Check model and level availability before use.');
    } else {
      notice.textContent = pickerProvidersNotice()?.message || (models.length === 1
        ? t('暂无可选模型，可先使用项目偏好。', 'No models available. You can use project preferences.') : '');
    }
    const text = workflowPlan(id, draft(), selected.label, level.label);
    if (text !== plan.value) {
      clearCopy();
      plan.value = text;
      plan.setSelectionRange(0, 0);
      plan.scrollTop = 0;
    }
  }

  function refreshModels() {
    const { model } = draft();
    models = modelOptions(catalog, model);
    pickers.get('model').setOptions(models, { value: modelKey(model) });
    refreshPlan();
  }

  function loadDraft() {
    const settings = draft();
    thinking = thinkingOptions(levels, settings.thinking);
    pickers.get('thinking').setOptions(thinking, { value: settings.thinking });
    for (const [field, picker] of pickers) {
      if (field !== 'model' && field !== 'thinking') picker.setValue(settings[field]);
    }
    refreshModels();
    showState();
  }

  function clearCopy() {
    copyGeneration++;
    copy.removeAttribute('aria-busy');
    copyStatus.textContent = '';
  }

  function showPlan(visible) {
    clearCopy();
    fields.hidden = visible;
    plan.hidden = copy.hidden = !visible;
    reset.hidden = visible;
    review.textContent = visible ? t('继续编辑', 'Edit template') : t('审阅计划', 'Review plan');
    body.scrollTop = 0;
    if (visible) plan.focus();
    else group.querySelector('[aria-checked=true]').focus();
  }

  goBack.onclick = () => {
    clearCopy();
    for (const picker of pickers.values()) picker.close();
    back();
  };
  reset.onclick = () => {
    drafts.set(id, workflowDefaults(id));
    loadDraft();
    body.scrollTop = 0;
  };
  review.onclick = () => showPlan(plan.hidden);
  copy.onclick = async () => {
    if (disposed || pane.hidden || plan.hidden || copy.hasAttribute('aria-busy')) return;
    const request = ++copyGeneration;
    copy.setAttribute('aria-busy', 'true');
    let copied = false;
    try { await navigator.clipboard.writeText(plan.value); copied = true; }
    catch { /* Keep the selectable preview as a manual copy path. */ }
    if (disposed || request !== copyGeneration) return;
    copy.removeAttribute('aria-busy');
    copyStatus.textContent = copied ? t('计划已复制。', 'Plan copied.')
      : t('复制失败，请手动复制计划。', 'Copy failed. Copy the plan manually.');
    if (!copied && document.activeElement === copy) { plan.focus(); plan.select(); }
  };
  save.onclick = () => {
    if (disposed || pane.hidden || save.disabled) return;
    const problem = current() ? store.save(id, draft()) : 'stale';
    if (problem) {
      error.textContent = storageMessage(problem);
      result.textContent = '';
      return;
    }
    drafts.delete(id);
    showState();
  };
  loadDraft();
  return {
    pane, heading, refreshModels,
    focus() { group.querySelector('[aria-checked=true]').focus(); },
    dispose() {
      disposed = true;
      clearCopy();
      presets.dispose();
      for (const picker of pickers.values()) picker.destroy();
    },
  };
}

export function createWorkflowTemplates({ dialog, settings, title, target, catalog, levels = [], project, current }) {
  const entry = button('open', t('Agent 工作流模板', 'Agent workflow templates'), 'tiny');
  let editor;
  function back() {
    editor.pane.hidden = true;
    settings.hidden = false;
    dialog.setAttribute('aria-labelledby', title.id);
    entry.focus();
  }
  entry.onclick = () => {
    if (!entry.isConnected || entry.disabled) return;
    if (!editor) {
      editor = createEditor({ target, catalog, levels, project, current, back });
      dialog.append(editor.pane);
    }
    settings.hidden = true;
    editor.pane.hidden = false;
    dialog.setAttribute('aria-labelledby', editor.heading.id);
    dialog.scrollTop = 0;
    editor.focus();
  };
  return {
    entry,
    refreshModels() { editor?.refreshModels(); },
    dispose() { editor?.dispose(); },
  };
}
