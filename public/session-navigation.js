/* Viewing a native history is separate from handing Pi another session/cwd.
 * The classic stream stays mounted; independent execution uses existing Runtime
 * workspaces. No background task is stopped by any operation in this view. */
import { S } from './state.js';
import { fetchSessionHistory, fetchSessions } from './api.js';
import { runtimeStore } from './runtime-state.js';
import { openWorkSurface, showChat } from './ui/workspace-surface.js';
import { iconMarkup } from './ui/icons.js';
import { samePath } from './util.js';
import { draftKey, hashKey, readDraftText, writeDraftText, removeDraft, DRAFT_MAX_CHARS } from './draft.js';

const node = (tag, cls, text) => { const element = document.createElement(tag); if (cls) element.className = cls; if (text != null) element.textContent = text; return element; };
const primaryBusy = () => Boolean(S.streaming || S.submitting || S.stopping || S.fallbackActive);

export function createSessionNavigation({ continueSession, newSession, createParallel, openRuntime = null, sendNewDraft = null,
  configureNewDraft = null, reviewNewDraft = null, focusExisting = null, restoreNewDraft = () => {},
  readHistory = fetchSessionHistory, readSessions = fetchSessions,
  busy = primaryBusy, background = null } = {}) {
  const hasBackground = background || (() => busy() || runtimeStore.values().some(record => record.owner));
  const drafts = new Map();
  const newDrafts = new Map();
  let viewed = null;
  let draftView = null;
  let pendingNewDraft = null, requestSequence = 0;
  const projectOf = project => {
    const path = project?.path || S.cwd;
    return { path, name: project?.name || path?.split(/[\\/]/).filter(Boolean).at(-1) || path };
  };
  const button = (text, run) => { const element = node('button', 'btn', text); element.type = 'button'; element.onclick = run; return element; };

  function showNewDraft(project) {
    const path = project.path;
    if (draftView?.project.path === path) { draftView.input.focus(); return; }
    let draft = newDrafts.get(path);
    if (!draft) {
      draft = { text: '', pending: false, error: '', key: null, review: '', recover: false, edited: false, hydrated: false,
        intent: { isCurrent: () => draftView?.draft === draft } };
      newDrafts.set(path, draft);
      // Keep paths out of storage keys and isolate drafts even when two project paths collide under FNV.
      const digest = globalThis.crypto?.subtle?.digest('SHA-256', new TextEncoder().encode(path));
      void Promise.resolve(digest).then(bytes => {
        if (!bytes || newDrafts.get(path) !== draft) return;
        const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
        draft.key = draftKey(hash, 'new-project');
        draft.reviewKey = draftKey(hash, 'new-project-review');
        draft.requestKey = draftKey(hash, 'new-project-request');
        if (draft.edited) saveNewDraft();
        else draft.text = readDraftText(draft.key);
        if (draft.review) writeDraftText(draft.reviewKey, draft.review);
        else draft.review = readDraftText(draft.reviewKey);
        const requestId = readDraftText(draft.requestKey);
        if (requestId) { draft.intent.requestId = requestId; draft.recover = true; }
      }).catch(() => {}).finally(() => {
        draft.hydrated = true;
        if (draft.intent.isCurrent()) draftView.render();
      });
    }
    function saveNewDraft() {
      if (draft.text.trim()) writeDraftText(draft.key, draft.text);
      else removeDraft(draft.key);
    }
    viewed = { project, session: null };
    openWorkSurface('draft', (card, instance) => {
      card.classList.add('new-session-surface');
      const body = node('div', 'runtime-conversation new-session-body');
      const title = node('h2', 'new-session-project', project.name);
      title.title = project.name;
      const form = node('form', 'rtc-composer ds-composer-field');
      form.dataset.material = 'glass'; form.dataset.materialKind = 'composer';
      const input = node('textarea'); input.placeholder = '输入第一条消息…'; input.maxLength = DRAFT_MAX_CHARS;
      input.setAttribute('aria-label', '新对话消息');
      const status = node('p', 'rtc-notice new-session-status'); status.setAttribute('role', 'status');
      const actions = node('div', 'rtc-composer-actions');
      const send = node('button', 'btn primary rtc-send'); send.type = 'submit';
      send.setAttribute('aria-label', '发送'); send.title = '发送';
      send.innerHTML = iconMarkup('paperPlane') + '<span>发送</span>';
      const configure = configureNewDraft && button('选择模型…', () => submit('configure'));
      const review = reviewNewDraft && button('查看会话', () => submit('review'));
      for (const action of [configure, review]) if (action) { action.classList.add('ghost', 'tiny'); actions.append(action); }
      actions.append(send);
      const bar = node('div', 'rtc-composer-bar'); bar.append(actions);
      form.append(input, bar, node('div', 'rtc-composer-note', 'Enter 发送 · Shift+Enter 换行'));
      body.append(title, status, form); card.append(body);
      const render = () => {
        const needsReview = Boolean(draft.review || draft.recover);
        if (input.value !== draft.text) input.value = draft.text;
        input.readOnly = !draft.hydrated || draft.pending || needsReview;
        send.disabled = input.readOnly || !draft.text.trim();
        if (configure) { configure.hidden = needsReview; configure.disabled = !draft.hydrated || draft.pending; }
        if (review) { review.hidden = !needsReview; review.disabled = draft.pending; }
        send.setAttribute('aria-busy', String(draft.pending));
        status.textContent = draft.pending ? '正在打开会话…' : draft.error || (needsReview ? '发送结果待确认，请打开会话检查。' : '');
        status.classList.toggle('is-error', Boolean(!draft.pending && (needsReview || draft.error)));
      };
      draftView = { project, draft, input, render };
      instance.onDispose(() => { draftView = null; });
      input.oninput = () => {
        if (input.readOnly) return;
        draft.text = input.value;
        draft.edited = true;
        draft.error = '';
        saveNewDraft();
        render();
      };
      input.onkeydown = event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (!send.disabled) form.requestSubmit();
      };
      form.onsubmit = event => {
        event.preventDefault();
        void submit('send');
      };
      async function submit(kind) {
        const needsReview = Boolean(draft.review || draft.recover);
        if (!instance.isCurrent() || !draft.hydrated || draft.pending || (kind === 'review' ? !needsReview : needsReview)
          || (kind === 'send' && !draft.text.trim())) return;
        draft.pending = true; draft.error = ''; render();
        try {
          if (kind !== 'review') {
            draft.intent.requestId ||= crypto.randomUUID();
            // Persist before any backend action: a reload must inspect this request,
            // never create another runtime and repeat a possibly accepted first prompt.
            if (!writeDraftText(draft.requestKey, draft.intent.requestId)) {
              draft.error = '无法保存发送状态，请恢复本地存储后重试。';
              return;
            }
          }
          const result = kind === 'review' ? draft.review
            ? await reviewNewDraft(project, draft.review, draft.text, draft.intent)
            : await configureNewDraft(project, draft.text, draft.intent)
            : kind === 'configure' ? await configureNewDraft(project, draft.text, draft.intent)
              : await sendNewDraft(project, draft.text.trim(), draft.intent);
          if (result?.ok === true) {
            draft.text = '';
            draft.review = '';
            draft.recover = false;
            draft.edited = true;
            removeDraft(draft.key); removeDraft(draft.reviewKey); removeDraft(draft.requestKey);
            delete draft.intent.requestId;
            if (!draft.intent.isCurrent()) newDrafts.delete(path);
          } else if (result?.unconfirmed && result.conversationId) {
            draft.review = result.conversationId;
            writeDraftText(draft.reviewKey, draft.review);
          } else if (!result?.cancelled) draft.error = result?.error || '消息未获确认，草稿已保留。';
        } catch { draft.error = '消息未获确认，草稿已保留。'; }
        finally {
          draft.pending = false;
          if (draft.intent.isCurrent()) { draftView.render(); draftView.input.focus(); }
        }
      }
      render();
    });
    // The work surface restores navigation focus when it replaces an existing form.
    draftView?.input.focus();
  }

  function open(session, project, locateUserIndex = null) {
    project = projectOf(project);
    // This row still owns the untouched classic DOM and its pending approvals.
    if (session?.current && samePath(project.path, S.cwd)) { viewed = null; showChat({ focusComposer: true }); return true; }
    if (focusExisting?.(session,project)) return true;
    if (!hasBackground()) return false;
    showHistory(session, project, locateUserIndex);
    return true;
  }

  function showHistory(session, project, locateUserIndex = null, resolved = null) {
    const key = JSON.stringify([project.path, session?.id || 'new']);
    const persistedKey = draftKey(hashKey(project.path), session?.sessionId ? hashKey(session.sessionId)
      : session?.id ? 'history-' + hashKey(session.id) : 'background-new');
    viewed = { session, project };
    openWorkSurface('history', (card, instance) => {
      const bar = node('div', 'ext-bar');
      const backToMain = button('返回主会话', () => { viewed = null; showChat({ focusComposer: true }); }); backToMain.classList.add('ghost'); bar.append(node('h3', '', session?.title || '新会话草稿'), backToMain);
      card.append(bar, node('p', 'modal-desc', project.name));
      const status = node('p', 'cfg-note'); status.setAttribute('role', 'status');
      status.textContent = '其它会话继续在后台执行。此页只查看历史，不切换 Pi 的会话或工作目录。';
      const output = node('div', 'session-history-output');
      card.append(status, output);
      if (session) {
        output.textContent = '正在读取历史…';
        void (resolved ? Promise.resolve(resolved) : readHistory(session.id, project.path)).then(result => {
          if (!instance.isCurrent()) return;
          output.replaceChildren();
          if (!result?.ok) { status.textContent = '历史读取失败。可以重新打开此会话重试，后台任务未受影响。'; return; }
          // Bounded native history provides text only; do not invent tools/usage.
          for (const message of result.messages || []) {
            const row = node('article', 'msg ' + (message.role === 'user' ? 'user' : 'assistant'));
            row.append(node('div', 'msg-role', message.role === 'user' ? '你' : 'Pi'), node('div', 'msg-body', message.text));
            row.dataset.userIndex = String(message.userIndex);
            output.append(row);
          }
          status.textContent = result.truncated ? '历史已按读取预算截断；此页只含正文，工具、思考与用量仍归属各自执行会话。' : '只读历史（正文）。后台输出、工具、用量和审批仍保留在原会话。';
          if (Number.isInteger(locateUserIndex)) [...output.children].find(row => row.dataset.userIndex === String(locateUserIndex))?.scrollIntoView?.({ block: 'nearest' });
        }).catch(() => { if (instance.isCurrent()) { output.textContent = ''; status.textContent = '历史读取失败，后台任务未受影响。'; } });
      }
      if (session?.readOnly) return;
      const label = node('label', 'wt-field', '会话草稿');
      const input = node('textarea', 'modal-input'); input.rows = 3; input.maxLength = DRAFT_MAX_CHARS;
      input.value = drafts.get(key) ?? readDraftText(persistedKey) ?? '';
      input.setAttribute('aria-label', '会话草稿'); input.oninput = () => {
        drafts.set(key, input.value); writeDraftText(persistedKey, input.value);
        while (drafts.size > 32) drafts.delete(drafts.keys().next().value);
      };
      label.append(input); card.append(label);
      const actions = node('div', 'ext-bar');
      const runtimeIntent = {isCurrent:()=>instance.isCurrent(),getDraft:()=>input.value};
      const resume = button(session ? '继续此会话' : '创建此会话', async () => {
        if (openRuntime) {
          resume.disabled = true;
          try {
            const result = await openRuntime(session,project,input.value,runtimeIntent);
            if (instance.isCurrent() && result?.ok === false) status.textContent = result.error || '会话未能打开，输入已保留，请重试。';
          } catch { if (instance.isCurrent()) status.textContent = '会话未能打开，输入已保留，请重试。'; }
          finally { if (instance.isCurrent()) resume.disabled = false; }
          return;
        }
        if (busy()) { status.textContent = '同一工作目录仍有后台任务。可先保留草稿，或在独立工作区新建并行会话。'; return; }
        resume.disabled = true;
        let transfer = null;
        try {
          const requestId = 'navigation-new-' + (++requestSequence);
          transfer = session ? null : { requestId, oldId: S.state?.sessionId, project: project.path, generation: S.workspaceGeneration, text: input.value, acknowledged: false };
          if (transfer) pendingNewDraft = transfer;
          const result = session ? await continueSession?.(session, project, input.value) : await newSession?.(project, input.value, requestId);
          if (session && result?.ok && result.sessionId) writeDraftText(draftKey(hashKey(project.path), hashKey(result.sessionId)), input.value);
          if (result === false && pendingNewDraft === transfer) pendingNewDraft = null;
          if (instance.isCurrent()) status.textContent = result === false ? '执行交接未完成，后台会话和草稿已保留。' : '正在打开会话…';
        } catch { if (pendingNewDraft === transfer) pendingNewDraft = null; if (instance.isCurrent()) status.textContent = '打开会话失败，草稿已保留。'; }
        finally { if (instance.isCurrent()) resume.disabled = false; }
      });
      const parallel = button('在独立工作区新建并行会话', () => createParallel?.(project));
      resume.classList.add('primary'); actions.append(resume, parallel); card.append(actions);
      if (!session) input.focus();
      if (openRuntime) queueMicrotask(()=>{if(instance.isCurrent())resume.click();});
    });
  }

  function openProject(project) {
    if (!hasBackground()) return false;
    project = projectOf(project); viewed = { project, session: null };
    openWorkSurface('history', (card, instance) => {
      card.append(node('h3', '', project.name), node('p', 'cfg-note', '查看项目不会改变后台任务的工作目录。'),
        (()=>{const b=button('返回主会话', () => showChat());b.classList.add('ghost');return b;})(), button('新会话草稿', () => newDraft(project)),
        button('在独立工作区新建并行会话', () => createParallel?.(project)));
      const list = node('div', 'ext-list'); list.textContent = '正在读取会话…'; card.append(list);
      void readSessions(project.path).then(result => {
        if (!instance.isCurrent()) return;
        list.replaceChildren();
        if (!result?.ok) { list.textContent = '会话读取失败，请重新打开项目重试。'; return; }
        for (const session of result.sessions || []) {
          if (session.pending) continue;
          const item = button(session.title || '未命名会话', () => showHistory(session, project));
          item.classList.add('ghost');
          list.append(item);
        }
        if (!list.childElementCount) list.textContent = '还没有会话';
      }).catch(() => { if (instance.isCurrent()) list.textContent = '会话读取失败'; });
    });
    return true;
  }

  function newDraft(project = null) {
    if (!sendNewDraft && !hasBackground()) return false;
    const target = projectOf(project || draftView?.project || (!sendNewDraft ? viewed?.project : null));
    if (!target.path) return false;
    if (sendNewDraft) showNewDraft(target);
    else showHistory(null, target);
    return true;
  }

  return { open, openProject, newDraft,
    openResolvedHistory(result, project) { showHistory({ id: result.id, sessionId: result.sessionId, title: result.title, readOnly: true }, projectOf(project), null, result); },
    observeResponse(event) {
      const transfer = pendingNewDraft;
      if (!transfer || event._replay) return;
      if (event.command === 'new_session' && event.id === transfer.requestId) {
        if (!event.success) { pendingNewDraft = null; return; }
        transfer.acknowledged = true;
      }
      if (!transfer.acknowledged || event.command !== 'get_state' || !event.success) return;
      const nativeId = S.state?.sessionId;
      if (!nativeId || nativeId === transfer.oldId || !samePath(S.cwd, transfer.project) || S.workspaceGeneration !== transfer.generation) return;
      pendingNewDraft = null;
      writeDraftText(draftKey(hashKey(transfer.project), hashKey(nativeId)), transfer.text);
      if (readDraftText(draftKey(hashKey(transfer.project), 'background-new')) === transfer.text) removeDraft(draftKey(hashKey(transfer.project), 'background-new'));
      const key = JSON.stringify([transfer.project, 'new']);
      if (drafts.get(key) === transfer.text) drafts.delete(key);
      restoreNewDraft(transfer.text);
    },
    get viewed() { return viewed; } };
}
