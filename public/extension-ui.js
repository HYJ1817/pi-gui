import { getUiLanguage, uiText } from './ui-language.js';
import { projectExtensionUi } from './extension-ui-model.js';

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function action(label, run, weak = false) {
  const button = node('button', weak ? 'btn tiny ghost' : 'btn tiny', label);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

// One mount per composer. The store owns persistent display data. This view
// alone owns the short-lived proposal and cannot send a command or an approval.
export function mountExtensionUi({ input, scope, editRecord }) {
  const above = node('div', 'extension-ui extension-ui-above');
  const below = node('div', 'extension-ui extension-ui-below');
  const suggestion = node('div', 'extension-ui-suggestion');
  const header = node('div', 'extension-ui-header');
  const content = node('div', 'extension-ui-content');
  above.append(suggestion, header, content);
  input.before(above);
  input.after(below);
  above.hidden = below.hidden = suggestion.hidden = true;
  let presented = null, revision = -1, language = '', proposal = null, composing = false;
  let priorTitle = null, shownTitle = null, disposed = false;
  const dirty = new WeakSet();
  const current = () => !disposed && input.isConnected && !input.closest('[hidden], [inert]') ? scope() : null;
  const writable = context => context?.editable && !composing && !input.disabled && !input.readOnly
    && (context.text === undefined || context.text === input.value);
  function title(text) {
    if (!text) {
      if (shownTitle && document.title === shownTitle) document.title = priorTitle;
      priorTitle = shownTitle = null;
      return;
    }
    if (shownTitle === null) priorTitle = document.title;
    shownTitle = text + ' · Pi GUI';
    if (document.title !== shownTitle) document.title = shownTitle;
  }
  function hideProposal() {
    proposal = null;
    suggestion.replaceChildren();
    suggestion.hidden = true;
    above.hidden = !header.childElementCount && !content.childElementCount;
  }
  function leave() {
    presented = null;
    revision = -1;
    hideProposal();
    title('');
    header.replaceChildren();
    content.replaceChildren();
    below.replaceChildren();
    above.hidden = below.hidden = true;
  }
  function canAppend(text) {
    return input.maxLength < 0 || text.length <= input.maxLength;
  }
  function apply(candidate, mode) {
    const context = current();
    if (!context?.canSuggest || proposal !== candidate || context.state !== candidate.state) return;
    if (mode !== 'ignore') {
      if (!writable(context)) return;
      const next = mode === 'append' && input.value ? input.value + '\n' + candidate.text : candidate.text;
      if (!canAppend(next)) return;
      hideProposal();
      input.value = next;
      // Both existing draft coordinators observe input, including identical
      // retyping. No synthetic key event, focus change or attachment mutation.
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    } else hideProposal();
    if (mode !== 'auto') input.focus({ preventScroll: true });
  }
  function updateActions() {
    if (!proposal) return;
    const context = current();
    const blocked = !writable(context) || context?.state !== proposal.state;
    proposal.adopt.disabled = blocked || !canAppend(proposal.text);
    proposal.append.disabled = blocked || !canAppend(input.value ? input.value + '\n' + proposal.text : proposal.text);
  }
  function showProposal(candidate) {
    const preview = node('div', 'extension-ui-text', candidate.text);
    preview.setAttribute('dir', 'auto');
    const label = node('span', 'extension-ui-label', uiText('扩展建议稿', 'Extension draft'));
    const actions = node('div', 'extension-ui-actions');
    candidate.adopt = action(uiText('采用', 'Use'), () => apply(candidate, 'adopt'));
    candidate.adopt.title = uiText('替换当前文字，保留附件', 'Replace text and keep attachments');
    candidate.append = action(uiText('追加', 'Append'), () => apply(candidate, 'append'));
    actions.append(candidate.adopt, candidate.append, action(uiText('忽略', 'Ignore'), () => apply(candidate, 'ignore'), true));
    const bar = node('div', 'extension-ui-bar');
    bar.append(label, actions);
    suggestion.replaceChildren(bar, preview);
    above.hidden = suggestion.hidden = false;
    updateActions();
  }
  function offer(event, expectedRevision) {
    const context = current();
    const item = projectExtensionUi(event);
    if (!context?.state || !context.canSuggest || item?.method !== 'set_editor_text') return;
    hideProposal();
    if (!item.text) return;
    const candidate = proposal = { state: context.state, text: item.text };
    const pristine = check => writable(check) && !input.value && !check.attachments && !check.busy
      && expectedRevision === check.revision && !dirty.has(check.record)
      && !document.querySelector('.modal:not([hidden])');
    if (!pristine(context)) return showProposal(candidate);
    // A later keystroke (even insert then delete), an IME composition or an
    // owner change in the same dispatch must win over automatic insertion.
    queueMicrotask(() => {
      if (proposal !== candidate) return;
      const latest = current();
      if (!latest?.canSuggest || latest.state !== candidate.state) return hideProposal();
      if (pristine(latest)) apply(candidate, 'auto');
      else showProposal(candidate);
    });
  }
  function refresh() {
    const context = current(), state = context?.state;
    if (state !== presented && presented) leave();
    if (!state) return;
    if (!context.canSuggest && proposal) hideProposal();
    const locale = getUiLanguage();
    if (proposal && proposal.adopt) {
      if (locale !== language) showProposal(proposal);
      else updateActions();
    }
    if (state === presented && revision === state.revision && locale === language) return;
    presented = state;
    revision = state.revision;
    language = locale;
    title(state.title);
    header.replaceChildren();
    content.replaceChildren();
    below.replaceChildren();
    if (state.title || state.statuses.size || state.widgets.size || state.notice) {
      header.append(node('span', 'extension-ui-label', uiText('扩展', 'Extension')));
    }
    if (state.title) header.append(node('strong', 'extension-ui-title', state.title));
    for (const text of state.statuses.values()) header.append(node('span', 'extension-ui-status', text));
    if (state.notice) {
      const notice = state.notice, row = node('div', 'extension-ui-notice');
      const kind = row.dataset.kind = notice.notifyType || 'info';
      row.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      const label = kind === 'error' ? uiText('错误', 'Error') : kind === 'warning' ? uiText('警告', 'Warning') : uiText('提示', 'Info');
      row.append(node('span', 'extension-ui-label', label), node('span', 'extension-ui-text', notice.message),
        action(uiText('关闭', 'Dismiss'), () => {
          if (current()?.state !== state || state.notice !== notice) return;
          state.notice = null;
          state.revision++;
          refresh();
        }, true));
      content.append(row);
    }
    for (const item of state.widgets.values()) {
      const host = item.widgetPlacement === 'belowEditor' ? below : content;
      const widget = node('div', 'extension-ui-widget', item.widgetLines.join('\n'));
      widget.setAttribute('dir', 'auto');
      host.append(widget);
    }
    above.hidden = suggestion.hidden && !header.childElementCount && !content.childElementCount;
    below.hidden = !below.childElementCount;
  }
  function edited() {
    // Offline text is still editable. Remember edits separately from the
    // online authority required for receiving or applying an extension draft.
    const record = editRecord();
    if (record) dirty.add(record);
    if (proposal?.adopt) updateActions();
  }
  function workspaceChanged() {
    if (input.closest('[hidden]')) leave();
  }
  const start = () => { composing = true; edited(); };
  const end = () => { composing = false; edited(); };
  input.addEventListener('input', edited);
  input.addEventListener('compositionstart', start);
  input.addEventListener('compositionend', end);
  document.addEventListener('pi-gui:workspace-view', workspaceChanged);
  return {
    refresh, leave, offer,
    clean(record) { if (record) dirty.delete(record); },
    dispose() {
      disposed = true;
      leave();
      input.removeEventListener('input', edited);
      input.removeEventListener('compositionstart', start);
      input.removeEventListener('compositionend', end);
      document.removeEventListener('pi-gui:workspace-view', workspaceChanged);
      above.remove();
      below.remove();
    },
  };
}
