import { uiText as t, onUiLanguageChange } from './ui-language.js';
import { createProposalPanel } from './agent-integration.proposals.js';

const mounts = new WeakMap();
const sides = ['left', 'right'];
const label = side => side === 'left' ? t('方案 A', 'Version A') : t('方案 B', 'Version B');
const lf = text => text.replace(/\r\n/g, '\n');

function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
const hint = text => el('div', text, 'ai-hint');
function group(...children) {
  const row = el('div', '', 'ai-actions');
  row.append(...children);
  return row;
}
function code(text) {
  const node = el('pre', lf(text), 'ai-code');
  node.tabIndex = 0;
  return node;
}
function fold(title, body) {
  const more = el('details');
  more.append(el('summary', title), body);
  return more;
}
function field(name, title, value, update, rows = 6) {
  const node = el('label', title, 'ai-field');
  const input = el('textarea', '', 'ds-input ai-input');
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.rows = rows;
  input.value = value;
  input.maxLength = name === 'paths' ? 1500 : 32768;
  input.dataset.integration = name;
  input.addEventListener('input', () => update(input.value));
  node.append(input);
  return node;
}

function coverageNote(info) {
  const count = info.omittedTracked;
  const changed = info.differentFromIndex.length;
  const note = hint(t('未纳入 ' + count + ' 个其他索引文件。未跟踪和忽略文件未扫描。所选文件中有 ' + changed + ' 个与索引字节不同。',
    count + ' other indexed files omitted. Untracked and ignored files not scanned. ' + changed + ' selected files differ from index bytes.'));
  if (changed) note.append(fold(t('与索引不同的文件', 'Files differing from index'), code(info.differentFromIndex.join('\n'))));
  return note;
}

function reason(key) {
  const messages = {
    untracked_or_unsupported: ['仅支持 Git 已跟踪的普通文本文件。请检查路径和大小写。', 'Use tracked, regular Git text files. Check path spelling and case.'],
    selection_required: ['请填写 1 到 8 个文件路径。', 'Enter 1 to 8 paths.'],
    path_conflict: ['文件路径重复，请检查大小写。', 'Duplicate paths. Check letter case.'],
    unsupported_text: ['需要 UTF-8 文本和一致的换行符。', 'Use UTF-8 text with consistent line endings.'],
    material_limit: ['单个文件不能超过 32 KiB。', 'Each file must fit within 32 KiB.'],
    sensitive_material: ['已阻止可能包含凭据的内容。', 'Potential credentials blocked.'],
    unsafe_path: ['请使用项目内的普通相对路径。', 'Use a regular project-relative path.'],
    unsafe_file: ['找不到文件，或文件类型、链接不受支持。', 'File missing or unsupported file type or link.'],
    resource_reserved: ['已有隔离副本，请先恢复。', 'Copies already exist. Resume first.'],
    resource_busy: ['存储正在使用或上次写入中断，请核对后重试。', 'Storage busy or interrupted. Check before retrying.'],
    run_missing: ['副本已归档或无法找到，请重新恢复。', 'Copies archived or missing. Resume to check again.'],
    directory_changed: ['工作目录或副本目录已更换，请核对原目录。', 'Workspace or copy directory replaced. Check its identity.'],
    owner_mismatch: ['副本与当前工作区不匹配，已保留原目录。', 'Copies belong to a different workspace. Directory retained.'],
    baseline_changed: ['基线已变化，请重新预览或恢复后归档。', 'Baseline changed. Preview again or resume and archive.'],
    stale_run: ['副本已更新，当前版本已过期。', 'Copies changed. This version is out of date.'],
    permission_denied: ['没有当前工作区权限。', 'Current workspace permission required.'],
    privacy_unavailable: ['无法确认隔离副本的私有权限，操作已停止。请检查存储权限。', 'Cannot verify private access to copies. Check storage permissions.'],
    wrong_repository: ['请打开有 Git 索引的仓库根目录。', 'Open a Git repository root with an index.'],
    git_busy: ['Git 正在更新，请稍后重试。', 'Git is busy. Try again later.'],
    index_conflict: ['Git 索引仍有冲突。请先在原项目中处理。', 'Resolve index conflicts in the source project first.'],
    unsupported_index: ['无法核对当前 Git 索引。请检查仓库格式和索引状态。', 'Cannot verify the Git index. Check its format and state.'],
    unsupported_head: ['无法核对 Git 基线，请检查当前分支。', 'Cannot verify the Git baseline. Check the current branch.'],
    unsupported_lfs: ['不支持 Git LFS 指针，请改选普通文本。', 'Choose plain text instead of a Git LFS pointer.'],
    stale_workspace: ['工作区已变化。请从当前项目重新打开。', 'Workspace changed. Reopen from the current project.'],
    invalid_evidence: ['副本记录无法核验，已保留原目录。', 'Cannot verify saved records. Directory retained.'],
    recovery_required: ['副本记录不完整，已保留原目录供核对。', 'Incomplete records. Directory retained for inspection.'],
    candidate_changed: ['候选已改变，请恢复后重新核对。', 'Candidate changed. Resume and review again.'],
    tree_changed: ['隔离副本或候选已变化，无法核验。', 'A copy or candidate changed. Verification blocked.'],
    invalid_root: ['需要独立于项目的私有存储目录。', 'Private storage outside the project required.'],
    confirmation_or_revision_required: ['已达到版本上限，请归档后重新准备。', 'Revision limit reached. Archive and start again.'],
  };
  return t(...(Object.hasOwn(messages, key) ? messages[key] :
    ['操作未完成。请检查所选路径、工作区权限和存储状态。', 'Action failed. Check paths, workspace permission and storage.']));
}

// A mount owns one authorized context. Never persist text in browser storage.
export function mountAgentIntegration(container, { invoke, proposals }) {
  mounts.get(container)?.dispose();
  const root = el('section', '', 'agent-integration');
  const title = el('h3'), note = hint(''), content = el('div', '', 'ai-stack');
  const status = el('div', '', 'ai-hint');
  root.append(title, note, content, status);
  container.append(root);
  let disposed = false, busy = false, capability, inspection, run, paths = '', index = 0;
  let compared = false, archiveConfirm = false, reloadConfirm = false;
  let needsRecovery = false;
  const drafts = new Map();
  const key = () => ({ id: run.id, revision: run.revision });
  const find = name => root.querySelector('[data-integration="' + name + '"]');
  const dirty = () => drafts.size > 0;
  const panel = createProposalPanel({
    proposals, invoke, el, hint, code, fold, field, button, group,
    context: () => !disposed && !dirty() && !needsRecovery && !archiveConfirm && !reloadConfirm,
    apply(answers) {
      sides.forEach((side, i) => {
        if (answers[i] !== lf(run[side][index].text)) drafts.set(side + index, answers[i]);
      });
      render();
      root.dispatchEvent(new Event('input', { bubbles: true }));
      if (document.activeElement === document.body) find('proposals')?.querySelector('pre')?.focus();
      notify(dirty() ? t('建议已载入，尚未保存。', 'Proposals loaded. Nothing saved.') :
        t('两份建议均与基线一致。', 'Both proposals match the baseline.'));
    },
  });
  function notify(message = '', error = false) {
    status.hidden = !message;
    status.className = error ? 'ai-error' : 'ai-hint';
    status.setAttribute('role', error ? 'alert' : 'status');
    status.textContent = message;
    if (error && root.isConnected) status.scrollIntoView({ block: 'nearest' });
  }
  function button(name, text, click, variant = '', disabled = false) {
    const node = el('button', text, ('btn ' + variant).trim());
    node.type = 'button';
    node.disabled = disabled;
    node.dataset.integration = name;
    node.addEventListener('click', () => {
      if (!busy && !disposed && !node.disabled && node.isConnected) click();
    });
    return node;
  }
  async function request(method, params, accept, focus) {
    if (busy || disposed) return;
    panel?.edited();
    busy = true;
    content.inert = true;
    root.setAttribute('aria-busy', 'true');
    notify(t('处理中…', 'Working…'));
    try {
      const result = await invoke(method, params);
      if (disposed) return;
      if (!result || result.ok === false) throw new Error(result?.code);
      notify();
      archiveConfirm = false;
      accept(result);
      render();
    } catch (error) {
      if (!disposed) {
        const code = error?.code || error?.message;
        if (method === 'capabilities') { capability = { manual: false, manualReason: 'unavailable' }; render(); }
        if (method === 'prepare') { inspection = null; render(); }
        const inputError = (method === 'save' || method === 'preview') &&
          ['material_limit', 'unsupported_text', 'sensitive_material', 'unsupported_lfs', 'unchanged'].includes(code);
        if (run && !inputError) {
          // A failed recheck or lost save receipt invalidates the displayed
          // decision. Keep local drafts available until explicit recovery.
          needsRecovery = true;
          reloadConfirm = archiveConfirm = false;
          render();
        }
        notify(reason(code), true);
      }
    } finally {
      busy = false;
      if (!disposed) {
        content.inert = false;
        root.removeAttribute('aria-busy');
        const target = needsRecovery ? find('resume') : find(focus) ?? find('archive') ?? find('paths');
        if (target && !target.disabled && (!document.activeElement || document.activeElement === document.body)) target.focus();
      }
    }
  }
  const refresh = () => request('capabilities', {}, result => { capability = result; }, 'paths');
  function resume() {
    if ((dirty() || panel?.hasDraft()) && !reloadConfirm) { reloadConfirm = true; render(); find('resume').focus(); return; }
    return request('recover', {}, result => {
      run = result.state === 'empty' ? null : result;
      panel?.reset(run);
      inspection = null;
      drafts.clear();
      index = 0;
      needsRecovery = false;
      compared = !!run?.conflicts?.length;
      archiveConfirm = reloadConfirm = false;
      if (!run) notify(t('没有待处理的副本。', 'No pending copies.'));
    }, 'left');
  }
  function select() {
    const inspect = button('inspect', t('预览基线', 'Preview baseline'), () => {
      inspection = null;
      find('baseline')?.remove();
      const files = paths.split('\n').map(p => p.trim()).filter(Boolean);
      request('inspect', { files }, result => { inspection = { ...result, paths: files }; }, 'prepare');
    }, inspection ? '' : 'primary', !paths.trim());
    const input = field('paths', t('项目相对路径，每行一个', 'Project-relative paths, one per line'), paths, value => {
      paths = value;
      inspect.disabled = !paths.trim();
      inspect.classList.add('primary');
      inspection = null;
      find('baseline')?.remove();
      notify();
    }, 3);
    content.append(hint(t('选 1–8 个 Git 已跟踪的 UTF-8 文本文件，每个最多 32 KiB。读取当前工作区内容。',
      'Select 1–8 tracked UTF-8 files, up to 32 KiB each. Reads current working copies.')), input,
    group(inspect, button('resume', t('恢复已有副本', 'Resume copies'), resume)));
    if (!inspection) return;
    const pane = el('div', '', 'ai-stack');
    pane.dataset.integration = 'baseline';
    pane.append(el('strong', t('待复制的文件', 'Files to copy')));
    inspection.files.forEach((file, i) => {
      const details = fold(file.path + ' · ' + inspection.baseline.find(f => f.path === file.path).size + ' B', code(file.text));
      details.open = i === 0;
      pane.append(details);
    });
    if (inspection.coverage) pane.append(coverageNote(inspection.coverage));
    pane.append(hint(t('准备后在本机私有目录保留基线与两份副本，归档也会保留内容。',
      'Preparation stores the baseline and both copies privately on this device. Archiving retains the files.')),
    group(button('prepare', t('准备两个隔离 Git 工作树', 'Prepare two Git worktrees'), () =>
      request('prepare', { files: inspection.paths, baselineId: inspection.baselineId, confirm: true },
        result => { run = result; inspection = null; index = 0; compared = false; }, 'left'), 'primary')));
    content.append(pane);
  }

  function editor(side) {
    const original = lf(run[side][index].text), id = side + index;
    const pane = el('div', '', 'ai-stack');
    const restore = button('previous-' + side, t('取回上次修改前的内容', 'Load prior version as draft'), () =>
      request('compare', { ...key(), previous: side }, ({ edit }) => {
        index = edit.index;
        drafts.set(side + index, lf(edit.text));
        root.dispatchEvent(new Event('input', { bubbles: true }));
        reloadConfirm = archiveConfirm = false;
        notify(t('已取回为草稿，保存后会生成新版本。', 'Loaded as a draft. Save to create a new revision.'));
      }, side), 'ghost', needsRecovery || dirty());
    const save = button('save-' + side, t('保存', 'Save') + ' ' + label(side), () => {
      request('save', { ...key(), side, index, text: drafts.get(id), confirm: true }, result => {
        run = result;
        drafts.delete(id);
        compared = false;
        notify(t('已保存到隔离副本。', 'Saved to isolated copy.'));
      }, side);
    }, '', needsRecovery || !drafts.has(id));
    const input = field(side, label(side), drafts.get(id) ?? original, value => {
      if (reloadConfirm || archiveConfirm) {
        reloadConfirm = archiveConfirm = false;
        find('resume').textContent = t('恢复已保存版本', 'Resume saved version');
        find('archive').textContent = t('归档', 'Archive');
        find('cancel')?.remove();
        find('archive-note')?.remove();
      }
      if (value === original) drafts.delete(id);
      else drafts.set(id, value);
      panel?.edited();
      save.disabled = needsRecovery || !drafts.has(id);
      for (const other of sides) {
        const previous = find('previous-' + other);
        if (previous) previous.disabled = needsRecovery || dirty();
      }
      find('compare').disabled = needsRecovery || dirty();
      find('archive').disabled = needsRecovery || dirty();
      if (find('analysis')) find('analysis').hidden = dirty();
      find('file-' + index).textContent = fileLabel(index);
      if (!needsRecovery) notify(dirty() ? t('请先保存有 * 标记的草稿再比较。', 'Save drafts marked * before comparing.') : '');
    });
    const actions = group(save);
    if (run.implementations.some(item => item.side === side && item.status === 'observed')) actions.append(restore);
    pane.append(input, actions);
    return pane;
  }
  const fileLabel = n => run.baseline[n].path + (sides.some(side => drafts.has(side + n)) ? ' *' : '');
  function candidateActions(pane) {
    const { candidateId, decision } = run.candidate;
    const retest = button('retest', t('重测候选', 'Recheck candidate'), () =>
      request('retest', { ...key(), candidateId }, result => { run = result; }, 'retest'));
    const row = group(retest);
    if (decision) {
      const accepted = decision === 'accepted';
      const result = el('strong', accepted ? t('人工验收通过', 'Accepted manually') :
        t('人工验收要求修改', 'Changes requested'), accepted ? 'ai-accepted' : '');
      result.setAttribute('role', 'status');
      pane.append(result, hint(t('保存新修改将使本次验收失效。', 'Saving edits invalidates this decision.')));
    } else if (run.retested) {
      const review = value => request('save', { ...key(), candidateId, decision: value, confirm: true },
        result => { run = result; }, 'retest');
      pane.append(hint(t('核对上方候选后记录人工结论。不会写回、提交或合并。',
        'Review the candidate above. Recording a decision will not apply, commit or merge it.')));
      row.append(button('accept', t('人工验收通过', 'Accept candidate'), () => review('accepted'), 'primary'),
        button('revise', t('要求修改', 'Request changes'), () => review('changes_requested')));
    } else pane.append(hint(t('先重测候选，再记录人工结论。', 'Recheck the candidate before recording your decision.')));
    pane.append(row);
  }
  function conflictRow(conflict) {
    const n = run.baseline.findIndex(file => file.path === conflict.path);
    const { lines, totalLines } = conflict;
    const row = el('div', '', 'ai-stack');
    const detail = el('div', '', 'ai-error');
    detail.setAttribute('role', 'status');
    const values = [run.baseline, run.left, run.right].map(files => lf(files[n].text).split('\n'));
    let cursor = 0;
    const actions = group();
    row.append(detail);
    if (!lines) {
      detail.textContent = conflict.path + ' · ' + t('结构变动重叠，请手动协调', 'Overlapping structural changes. Reconcile manually.');
    } else {
      const excerpt = code('');
      function showLine() {
        const line = lines[cursor];
        detail.textContent = conflict.path + ' · ' + t('第 ' + line + ' 行有冲突', 'Conflict on line ' + line) +
          ' · ' + (cursor + 1) + ' / ' + (totalLines || lines.length);
        excerpt.textContent = values.map((text, i) => [t('基线', 'Base'), 'A', 'B'][i] + '  ' + text[line - 1]).join('\n');
        excerpt.scrollTop = 0;
      }
      showLine();
      row.append(excerpt);
      if (totalLines) row.append(hint(t('仅定位前 100 处冲突。其余请在编辑区核对。',
        'Showing the first 100 conflicts. Review the rest in the editors.')));
      const step = (name, title, delta) => button(name + '-' + n, title, () => {
        cursor = (cursor + delta + lines.length) % lines.length;
        showLine();
      }, 'ghost');
      if (lines.length > 1) actions.append(step('back', t('上一行', 'Previous line'), -1), step('next', t('下一行', 'Next line'), 1));
    }
    for (const side of sides) {
      actions.append(button('locate-' + side + '-' + n, t('定位到', 'Go to ') + label(side), () => {
        index = n;
        archiveConfirm = false;
        render();
        const target = find(side);
        target.focus();
        if (lines) {
          const text = values[side === 'left' ? 1 : 2];
          const line = lines[cursor] - 1;
          const start = line ? text.slice(0, line).join('\n').length + 1 : 0;
          target.setSelectionRange(start, start + text[line].length);
        }
        target.scrollIntoView({ block: 'center' });
      }));
    }
    row.append(actions);
    return row;
  }
  function analysis() {
    const pane = el('div', '', 'ai-stack');
    pane.dataset.integration = 'analysis';
    pane.hidden = dirty();
    const counts = run.implementations.map(item => item.changes.length);
    pane.append(el('strong', t('修改文件', 'Changed files') + ' · A ' + counts[0] + ' · B ' + counts[1] +
      ' · ' + t('重叠', 'Overlap') + ' ' + run.overlaps.length + ' · ' + t('冲突', 'Conflicts') + ' ' + run.conflicts.length));
    if (run.overlaps.length) pane.append(fold(t('共同修改的文件', 'Files changed by both'), code(run.overlaps.join('\n'))));
    for (const conflict of run.conflicts) pane.append(conflictRow(conflict));
    for (const item of run.implementations) {
      for (const change of item.changes) {
        const diff = el('div', '', 'ai-stack');
        diff.append(hint(t('修改前', 'Before')), code(change.removed), hint(t('修改后', 'After')), code(change.added));
        if (change.truncated) diff.append(hint(t('仅显示片段，全文见上方编辑区。', 'Excerpt only. Full text in editor.')));
        pane.append(fold(label(item.side) + ' · ' + change.path + ' · L' + change.line, diff));
      }
    }
    if (run.candidate) {
      const order = run.candidate.order?.[0] === 'right' ? 'B → A' : 'A → B';
      pane.append(el('strong', t('组合候选 · ', 'Candidate · ') + order));
      for (const file of run.candidate.files) {
        const item = fold(file.path, code(file.text));
        item.dataset.integration = 'candidate-' + run.baseline.findIndex(f => f.path === file.path);
        pane.append(item);
      }
      pane.append(hint(run.retested ? t('重测通过，候选字节与重新组合结果一致。未运行项目测试。',
        'Verified candidate bytes match recomposition. Project tests not run.') :
        t('仅核对文本内容，未执行项目测试。', 'Text verification only. Project tests not run.')));
      candidateActions(pane);
    } else if (!run.conflicts.length && counts.every(Boolean)) {
      const preview = order => request('preview', { ...key(), comparisonId: run.comparisonId, order, confirm: true },
        result => { run = result; }, 'retest');
      pane.append(group(
        button('preview', t('试组合 A → B', 'Try A → B'), () => preview(sides), 'primary'),
        button('reverse', t('试组合 B → A', 'Try B → A'), () => preview(['right', 'left']))));
    } else if (!run.conflicts.length) pane.append(hint(t('两份方案都需有改动才能试组合。', 'Edit both copies to try a combination.')));
    return pane;
  }
  function workspace() {
    if (run.state === 'stale') content.append(el('div', run.reason === 'baseline_changed' ?
      t('基线已变化。归档后可按新基线重新准备副本。', 'Baseline changed. Archive these copies to start from the new baseline.') :
      reason(run.reason), 'ai-error'));
    else {
      if (run.privateGit) content.append(hint(t('A、B 使用独立 Git 工作树，索引固定为所选基线。',
        'A and B use separate Git worktrees indexed against the selected baseline.')));
      if (run.coverage) content.append(coverageNote(run.coverage));
      const tabs = group();
      run.baseline.forEach((file, n) => {
        const tab = button('file-' + n, fileLabel(n), () => { index = n; render(); find('file-' + n).focus(); }, 'tiny');
        tab.setAttribute('aria-pressed', String(index === n));
        tabs.append(tab);
      });
      const columns = el('div', '', 'ai-columns');
      columns.append(editor('left'), editor('right'));
      content.append(tabs, fold(t('查看原始基线', 'View baseline') + ' · ' + run.baseline[index].path, code(run.baseline[index].text)));
      panel?.mount(run, index, content);
      content.append(columns, group(button('compare', t('比较两份方案', 'Compare copies'), () =>
          request('compare', key(), result => { run = result; compared = true; }, 'compare'),
        compared || run.candidate ? '' : 'primary', needsRecovery || dirty())));
      if (!needsRecovery && (compared || run.candidate)) content.append(analysis());
    }
    if (needsRecovery) content.append(hint(dirty() ?
      t('请先复制带 * 的草稿。恢复已保存版本会舍弃这些草稿。', 'Copy drafts marked * before resuming. Resuming discards these drafts.') :
      t('请恢复已保存版本，再核对候选。', 'Resume the saved version to review the candidate again.')));
    const archive = button('archive', archiveConfirm ? t('确认归档', 'Confirm archive') : t('归档', 'Archive'), () => {
      if (!archiveConfirm) { archiveConfirm = true; render(); find('archive').focus(); return; }
      request('archive', { ...key(), confirm: true }, () => {
        run = null;
        panel?.clear();
        archiveConfirm = compared = reloadConfirm = false;
        notify(t('已归档，副本保留在本机。', 'Archived. Copies retained locally.'));
      }, 'paths');
    }, '', needsRecovery || dirty());
    if (archiveConfirm) {
      const message = hint(t('归档后无法继续编辑，所有已保存副本仍保留在本机。', 'Archiving ends editing. Saved copies stay on this device.'));
      message.dataset.integration = 'archive-note';
      content.append(message);
    }
    const row = group(button('resume', reloadConfirm ? t('舍弃草稿并恢复', 'Discard drafts and resume') :
      t('恢复已保存版本', 'Resume saved version'), resume, 'ghost'), archive);
    if (archiveConfirm || reloadConfirm) row.append(button('cancel', t('取消', 'Cancel'), () => {
      archiveConfirm = reloadConfirm = false;
      render();
      find('resume').focus();
    }));
    content.append(row);
  }
  function render() {
    panel?.invalidate();
    title.textContent = t('隔离预览', 'Isolated preview');
    note.textContent = t('手动编辑，仅保存到本机副本。不会执行代码或写回项目。', 'Manual edits stay in local copies. No code execution or project writes.');
    content.replaceChildren();
    if (!capability && busy) return;
    if (!capability?.manual) content.append(hint(reason(capability?.manualReason)), group(button('retry', t('重试', 'Retry'), refresh)));
    else if (run) workspace();
    else select();
    content.append(hint(t('自动 Agent 写入已关闭，尚未验证全部写入者的互斥和进程清理。',
      'Agent writes disabled. Writer coordination and process cleanup remain unverified.')));
  }
  const unsubscribe = onUiLanguageChange(() => { if (!busy && !disposed) render(); });
  const mounted = { dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    panel?.clear();
    drafts.clear();
    root.remove();
    mounts.delete(container);
  } };
  mounts.set(container, mounted);
  mounted.hasDraft = () => dirty() || !!panel?.hasDraft() || Boolean(!run && paths);
  mounted.ready = refresh();
  mounted.refresh = refresh;
  render();
  return mounted;
}
