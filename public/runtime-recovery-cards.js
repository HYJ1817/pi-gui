import { uiText } from './ui-language.js';
import { hashKey } from './draft.js';

// Presentation only. Neither this tab's disclosure preference nor a successful
// unrelated turn can authorize delivery, discard or any change to the journal.
function foldId(entry) {
  if (!entry.source || entry.held) return null;
  const { slot, writer } = JSON.parse(entry.source);
  return JSON.stringify([slot, writer, entry.index, hashKey(entry.source)]);
}

function foldedEntries(snapshot) {
  try {
    const ids = JSON.parse(window.sessionStorage.getItem(snapshot.key + ':folded'));
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) return new Set(ids);
  } catch { /* Unreadable preferences leave every card visible. */ }
  return new Set();
}

export function foldPreviousInputs(snapshot) {
  const ids = snapshot.entries.map(foldId).filter(Boolean);
  if (!ids.length) return;
  try { window.sessionStorage.setItem(snapshot.key + ':folded', JSON.stringify(ids)); }
  catch { /* A full store must never hide the original. */ }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Cards are separate from the transcript, even when their text is identical.
// Keep the nodes (including focus and selection) through streaming redraws.
export function createRecoveryCards(output, act) {
  let rendered, cards = [], toggle;
  return (snapshot, { canSend, canEdit, queued }) => {
    if (snapshot !== rendered) {
      for (const { card } of cards) card.remove();
      toggle?.remove();
      toggle = null;
      rendered = snapshot;
      const folded = snapshot?.key ? foldedEntries(snapshot) : new Set();
      cards = (snapshot?.entries || []).map((entry, index) => {
        const card = element('section', 'rtc-recovery-record');
        // A crash can leave the original hold on disk but lose the newer
        // attempt marker. A missing local record is not proof of non-delivery.
        const title = entry.held ? uiText('本地排队 · 未见提交记录，执行状态未确认', 'Queued locally · No submission recorded, delivery unconfirmed')
          : uiText('暂存输入 · 执行状态未确认，未自动重发', 'Saved input · Delivery unconfirmed, not resent');
        card.setAttribute('aria-label', title + ' ' + (index + 1));
        card.append(element('p', 'rtc-recovery-record-title', title), element('div', 'rtc-recovery-record-text', entry.text));
        const actions = element('div', 'rtc-recovery-actions');
        function action(name, label, variant) {
          const button = element('button', ('btn tiny rtc-recovery-' + name + ' ' + variant).trim(), label);
          button.type = 'button';
          button.onclick = () => {
            if (card.parentNode === output && rendered === snapshot && !button.disabled) void act(name, snapshot, entry);
          };
          actions.append(button);
          return button;
        }
        const discard = action('discard', uiText('丢弃', 'Discard'), 'danger ghost');
        const edit = action('edit', uiText('恢复编辑', 'Edit in composer'), 'ghost');
        const send = action('resend', entry.held ? uiText('发送', 'Send') : uiText('重新发送', 'Resend'), '');
        if (!entry.source) card.append(element('p', 'rtc-recovery-record-title',
          uiText('暂存状态不可读，请复制原文后重试。', 'Could not read saved status. Copy the text and try again.')));
        card.append(actions);
        return { card, discard, edit, send, entry, folded: folded.has(foldId(entry)) };
      });
      const previous = cards.filter(row => row.folded);
      if (previous.length) {
        toggle = element('button', 'btn ghost tiny rtc-recovery-toggle');
        toggle.type = 'button';
        const expand = open => {
          toggle.setAttribute('aria-expanded', String(open));
          toggle.textContent = (open ? uiText('收起暂存输入', 'Hide saved inputs') : uiText('查看暂存输入', 'Show saved inputs'))
            + ' (' + previous.length + ')';
          for (const { card } of previous) card.hidden = !open;
        };
        toggle.onclick = () => expand(toggle.getAttribute('aria-expanded') !== 'true');
        expand(false);
      }
    }
    if (toggle && toggle.parentNode !== output) output.append(toggle);
    for (const { card, discard, edit, send, entry } of cards) {
      const available = !!entry.source && !queued(entry);
      if (card.parentNode !== output) output.append(card);
      discard.disabled = !available;
      edit.disabled = !available || !canEdit;
      send.disabled = !available || !canSend;
    }
  };
}
