import { openModal, closeModal, confirmModal, confirmSurfaceMeta, dismissConfirm } from '../ui/modal.js';
import { registerUiText, uiText } from '../ui-language.js';
import { beginFileEdit, fetchFileMetadata, saveFileEdit } from '../api.js';

const drafts = new Map();
const MAX_DRAFTS = 4;
const EDIT_CONFLICT_CODES = new Set(['edit_conflict', 'file_changed', 'stale_workspace', 'workspace_changed']);
let editorSequence = 0;

function translation(node, chinese, english, disposers) {
  node.textContent = uiText(chinese, english);
  disposers.push(registerUiText(node, chinese, english));
  return node;
}

/* The preview endpoint exposes an opaque `{ id, generation }` object while the
 * edit endpoints accept the same values as the flat `workspace` and
 * `generation` binding. Keep that translation in one place so open, save and
 * reload cannot accidentally send the public object as `workspace`. */
function editBinding(metadata) {
  const workspace = metadata?.editWorkspace;
  if (!workspace || typeof workspace.id !== 'string' || !workspace.id
    || (typeof workspace.generation !== 'string' && typeof workspace.generation !== 'number')) return null;
  return {
    workspace: workspace.id,
    generation: workspace.generation,
    fileId: typeof metadata.fileId === 'string' ? metadata.fileId : '',
  };
}

function draftKey(request, binding) {
  return [request.conversationId || 'classic', binding.workspace, binding.generation,
    request.path].join('\0');
}

function updateDrafts(key, content, original, identity) {
  drafts.delete(key);
  drafts.set(key, { content, original, identity });
  while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
}

export async function openFileEditor(ctx, metadata) {
  let binding = editBinding(metadata);
  if (!ctx.resources.isCurrent() || !binding || ctx.request.source || ctx.request.external) return;
  const owner = Symbol(`file-editor-${++editorSequence}`);
  const abort = new AbortController();
  let dialogOpen = false;
  ctx.resources.own(() => {
    if (confirmSurfaceMeta()?.owner === owner) dismissConfirm();
    abort.abort();
    if (dialogOpen) { dialogOpen = false; closeModal(); }
  });
  let key = draftKey(ctx.request, binding);
  const prior = drafts.get(key);
  if (drafts.size && !prior) {
    const discard = await confirmModal({
      title: uiText('放弃另一份未保存草稿？', 'Discard another unsaved draft?'),
      message: uiText('另一份文件仍有未保存的编辑内容。继续会丢弃那份草稿。', 'Another file has an unsaved draft. Continuing will discard it.'),
      okText: uiText('放弃并继续', 'Discard and continue'), cancelText: uiText('返回', 'Go back'), danger: true,
      meta: { owner },
    });
    if (!discard || !ctx.resources.isCurrent()) return;
    drafts.clear();
  }

  let opened = await beginFileEdit(ctx.request.path, ctx.request.conversationId, binding, { signal: abort.signal });
  if (!ctx.resources.isCurrent() || !opened?.ok) {
    if (ctx.resources.isCurrent()) ctx.error(opened?.error || uiText('无法打开编辑器，请重试。', 'Unable to open the editor. Try again.'));
    return;
  }
  if (typeof opened.file?.fileId === 'string' && opened.file.fileId) binding.fileId = opened.file.fileId;

  const state = prior || { content: opened.content, original: opened.content };
  let openedIdentity = { fileId: binding.fileId, revision: opened.revision };
  let conflictLocked = Boolean(prior && (prior.identity?.fileId !== openedIdentity.fileId
    || prior.identity?.revision !== openedIdentity.revision || prior.original !== opened.content));
  let conflictContent = conflictLocked ? state.content : null;
  const disposers = [];
  const title = document.createElement('h2');
  title.id = 'fileEditorTitle';
  translation(title, '编辑文件', 'Edit file', disposers);
  const name = document.createElement('p');
  name.className = 'fp-editor-name';
  name.textContent = ctx.request.path;
  const label = document.createElement('label');
  label.htmlFor = 'fileEditorContent';
  translation(label, 'UTF-8 文本', 'UTF-8 text', disposers);
  const textarea = document.createElement('textarea');
  textarea.id = 'fileEditorContent';
  textarea.className = 'ds-input fp-editor-textarea';
  textarea.spellcheck = false;
  textarea.autocomplete = 'off';
  textarea.wrap = 'off';
  textarea.maxLength = opened.maxBytes * 4;
  textarea.value = state.content;
  textarea.readOnly = conflictLocked;
  const description = document.createElement('p');
  description.className = 'fp-editor-description';
  translation(description, `最多 ${Math.round(opened.maxBytes / 1024)} KiB。保存会保留原有换行格式。`,
    `Up to ${Math.round(opened.maxBytes / 1024)} KiB. Existing line endings are preserved.`, disposers);
  const status = document.createElement('p');
  status.className = 'fp-editor-status';
  status.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'fp-editor-actions';
  const reloadButton = document.createElement('button');
  reloadButton.type = 'button';
  reloadButton.className = 'btn ghost tiny fp-editor-reload';
  translation(reloadButton, '载入磁盘版本', 'Load disk version', disposers);
  reloadButton.hidden = !conflictLocked;
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'btn ghost tiny';
  translation(closeButton, '关闭', 'Close', disposers);
  const saveButton = document.createElement('button');
  saveButton.type = 'button';
  saveButton.className = 'btn primary';
  translation(saveButton, '保存', 'Save', disposers);
  saveButton.disabled = conflictLocked;
  actions.append(closeButton, reloadButton, saveButton);

  let saving = false;
  let reloading = false;
  let discarded = false;
  let discardOnClose = false;
  const setStatus = (message, error = false) => {
    status.textContent = message;
    status.dataset.tone = error ? 'error' : 'info';
    status.setAttribute('role', error ? 'alert' : 'status');
  };
  const rememberDraft = () => {
    if (discarded) return;
    const identity = conflictLocked && prior?.identity ? prior.identity : openedIdentity;
    updateDrafts(key, textarea.value, state.original, identity);
  };
  const dirty = () => textarea.value !== state.original;
  const closeWhenClean = async () => {
    if (saving) return;
    if (dirty()) {
      rememberDraft();
      const discard = await confirmModal({
        title: uiText('放弃未保存的编辑？', 'Discard unsaved edits?'),
        message: uiText('关闭前的更改尚未保存。', 'Your changes have not been saved.'),
        okText: uiText('放弃更改', 'Discard changes'), cancelText: uiText('继续编辑', 'Keep editing'), danger: true,
        meta: { owner },
      });
      if (!discard || !dialogOpen) return;
      discarded = true;
      drafts.delete(key);
      discardOnClose = true;
    } else drafts.delete(key);
    dialogOpen = false;
    closeModal();
  };
  const lockConflict = () => {
    if (conflictLocked) return;
    conflictLocked = true;
    conflictContent = textarea.value;
    textarea.readOnly = true;
    reloadButton.hidden = false;
    saveButton.disabled = true;
  };
  ctx.onFileChange?.(message => {
    if (!dialogOpen || (!dirty() && !conflictLocked && !saving && !reloading)) return false;
    if (confirmSurfaceMeta()?.owner === owner) dismissConfirm();
    lockConflict();
    if (!saving && !reloading) setStatus(message, true);
    return true;
  });
  const save = async () => {
    if (saving || conflictLocked || !dirty() || !ctx.resources.isCurrent()) return;
    rememberDraft();
    const confirmed = await confirmModal({
      title: uiText('确认保存文件？', 'Save file changes?'),
      message: uiText(`将覆盖工作区中的 ${ctx.request.path}。`, `This will update ${ctx.request.path} in the workspace.`),
      okText: uiText('保存文件', 'Save file'), cancelText: uiText('返回编辑', 'Return to editor'),
      meta: { owner },
    });
    if (!confirmed || conflictLocked || !dialogOpen || !ctx.resources.isCurrent()) return;
    saving = true;
    const controls = [textarea, closeButton, reloadButton, saveButton];
    for (const control of controls) control.disabled = true;
    const busyLabel = uiText('正在安全保存…', 'Saving securely…');
    saveButton.textContent = busyLabel;
    const body = { path: ctx.request.path, ...binding,
      revision: opened.revision, content: textarea.value, confirmed: true };
    try {
      const result = await saveFileEdit(body, ctx.request.conversationId, { signal: abort.signal });
      if (!dialogOpen || !ctx.resources.isCurrent()) return;
      if (!result?.ok) {
        if (EDIT_CONFLICT_CODES.has(result?.code)) {
          /* A failed compare is a terminal state for this editor instance.
           * Keep the draft visible, disable overwrite, and require a fresh
           * backend read before another save can be attempted. */
          lockConflict();
        }
        setStatus(result?.error || uiText('保存失败。草稿仍保留，可重试或复制。', 'Save failed. Your draft is preserved so you can retry or copy it.'), true);
        return;
      }
      drafts.delete(key);
      state.original = textarea.value;
      dialogOpen = false;
      closeModal();
      ctx.onSaved?.(result.file);
    } catch {
      if (dialogOpen) setStatus(uiText('保存失败。草稿仍保留，可重试或复制。', 'Save failed. Your draft is preserved so you can retry or copy it.'), true);
    } finally {
      saving = false;
      if (dialogOpen) {
        for (const control of controls) control.disabled = false;
        saveButton.disabled = conflictLocked;
        saveButton.textContent = uiText('保存', 'Save');
      }
    }
  };

  textarea.addEventListener('input', () => {
    if (conflictLocked) {
      if (textarea.value !== conflictContent) textarea.value = conflictContent;
      return;
    }
    if (dirty()) {
      rememberDraft();
      setStatus(uiText('有未保存的更改。', 'Unsaved changes.'));
    } else {
      drafts.delete(key);
      setStatus(uiText('已与磁盘内容一致。', 'Matches the file on disk.'));
    }
  });
  textarea.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault(); void save();
    }
  });
  closeButton.addEventListener('click', () => void closeWhenClean());
  reloadButton.addEventListener('click', async () => {
    if (!conflictLocked || saving || reloading || !dialogOpen || !ctx.resources.isCurrent()) return;
    const accepted = await confirmModal({
      title: uiText('载入磁盘版本？', 'Load disk version?'),
      message: uiText('当前临时草稿将被丢弃。', 'The temporary draft will be discarded.'),
      okText: uiText('载入磁盘版本', 'Load disk version'), cancelText: uiText('返回', 'Go back'), danger: true,
      meta: { owner },
    });
    if (!accepted || !dialogOpen || !ctx.resources.isCurrent()) return;
    reloading = true;
    const controls = [textarea, closeButton, reloadButton, saveButton];
    for (const control of controls) control.disabled = true;
    setStatus(uiText('正在载入磁盘版本…', 'Loading the disk version…'));
    try {
      const latestMetadata = await fetchFileMetadata(ctx.request.path, ctx.request.conversationId, {
        root: ctx.request.cwd || '',
        workspace: { id: binding.workspace },
        generation: binding.generation,
        signal: abort.signal,
      });
      if (!latestMetadata?.ok || !latestMetadata.file) {
        setStatus(latestMetadata?.error || uiText('无法载入磁盘版本，请重新打开文件。', 'Unable to load the disk version. Reopen the file and try again.'), true);
        return;
      }
      const latestBinding = editBinding(latestMetadata.file);
      if (!latestBinding) {
        setStatus(uiText('工作区已变化，请重新打开文件。', 'The workspace changed. Reopen the file and try again.'), true);
        return;
      }
      const latest = await beginFileEdit(ctx.request.path, ctx.request.conversationId, latestBinding, { signal: abort.signal });
      if (!dialogOpen || !ctx.resources.isCurrent()) return;
      if (!latest?.ok) {
        setStatus(latest?.error || uiText('无法载入磁盘版本，请重新打开文件。', 'Unable to load the disk version. Reopen the file and try again.'), true);
        return;
      }
      opened = latest;
      drafts.delete(key);
      binding = { ...latestBinding, ...(typeof latest.file?.fileId === 'string' && latest.file.fileId ? { fileId: latest.file.fileId } : {}) };
      key = draftKey(ctx.request, binding);
      openedIdentity = { fileId: binding.fileId, revision: latest.revision };
      conflictLocked = false;
      conflictContent = null;
      textarea.value = latest.content;
      state.original = latest.content;
      textarea.readOnly = false;
      reloadButton.hidden = true;
      saveButton.disabled = false;
      setStatus(uiText('已载入磁盘版本。', 'Loaded the disk version.'));
    } catch {
      if (dialogOpen) setStatus(uiText('无法载入磁盘版本，请重新打开文件。', 'Unable to load the disk version. Reopen the file and try again.'), true);
    } finally {
      reloading = false;
      if (dialogOpen) {
        for (const control of controls) control.disabled = false;
        saveButton.disabled = conflictLocked;
      }
    }
  });
  saveButton.addEventListener('click', () => void save());
  const onClose = () => {
    dialogOpen = false;
    ctx.onFileChange?.(null);
    abort.abort();
    for (const dispose of disposers) dispose();
    if (discardOnClose) {
      drafts.delete(key);
      discardOnClose = false;
      discarded = false;
    } else if (dirty()) rememberDraft();
  };
  openModal((card, close) => {
    card.append(title, name, label, textarea, description, status, actions);
  }, onClose, {
    className: 'fp-file-editor', surface: 'file-editor', labelledBy: title.id, initialFocus: textarea,
    meta: { owner },
    onCancel: () => void closeWhenClean(),
  });
  dialogOpen = true;
  if (prior) setStatus(conflictLocked
    ? uiText('磁盘内容已有变化，草稿保留。先复制需要的文字，再载入磁盘版本。', 'The file changed on disk. Your draft is preserved. Copy needed text before loading the disk version.')
    : uiText('已恢复此文件的临时草稿。', 'Restored this file’s temporary draft.'));
}
