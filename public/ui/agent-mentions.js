// Only a menu selection creates a binding. Keep positions in the owning draft,
// never search free text for an agent name, even when a name is unique.
export function createAgentMentions(input, getContext, getHost) {
  const drafts = new Map();
  // Owner generation belongs to the request fence. A replacement owner can
  // inherit the visible draft, but never its entitlement to send or clear it.
  const key = () => {
    const ctx = getContext();
    return ctx.mentionDraftKey ?? ctx.contextKey;
  };
  let edit;
  function beforeInput() {
    edit = { id: key(), text: input.value, start: input.selectionStart, end: input.selectionEnd };
  }
  function reconcile(inputEvent) {
    const id = key(), draft = drafts.get(id);
    const selection = inputEvent && edit;
    edit = undefined;
    if (!draft) return;
    const before = draft.text, after = input.value;
    const delta = after.length - before.length;
    let head = 0, tail = 0;
    if (selection && selection.id === id && selection.text === before &&
        selection.end + delta >= selection.start &&
        before.slice(0, selection.start) === after.slice(0, selection.start) &&
        before.slice(selection.end) === after.slice(selection.end + delta)) {
      head = selection.start;
      tail = before.length - selection.end;
    } else {
      if (before === after) return draft;
      // With repeated text a longest prefix alone can preserve a deleted
      // invitation on a pasted copy. Keep only unambiguous positions.
      while (head < before.length && before[head] === after[head]) head++;
      while (tail < before.length && tail < after.length &&
        before[before.length - tail - 1] === after[after.length - tail - 1]) tail++;
      const limit = Math.min(before.length, after.length);
      [head, tail] = [Math.min(head, limit - tail), Math.min(tail, limit - head)];
    }
    const spans = draft.spans.map(span => ({ ...span })).filter(span => {
      if (span.start >= before.length - tail) span.start += delta;
      else if (span.start + span.label.length > head) return false;
      return /^(?:[\s(（：，、])?$/u.test(after[span.start - 1] || '') &&
        /^(?:[\s，。、：])?$/u.test(after[span.start + span.label.length] || '');
    });
    if (spans.length) {
      const next = { text: after, spans };
      drafts.set(id, next);
      return next;
    }
    drafts.delete(id);
  }
  function bind(item, trigger, replace) {
    if (!item.current()) return;
    const label = '@【' + item.title + '】';
    const id = key();
    replace(trigger, label + ' ');
    if (id !== key() || input.value.slice(trigger.start, trigger.start + label.length) !== label) return;
    const draft = reconcile() || { text: input.value, spans: [] };
    if (draft.spans.length >= 64) {
      // Never leave an unbound marker behind on overflow.
      replace({ start: trigger.start, end: trigger.start + label.length + 1 }, '@' + trigger.query);
      return;
    }
    draft.spans.push({ item, start: trigger.start, label });
    drafts.set(id, draft);
  }
  function submit() {
    const draft = reconcile();
    if (!draft) return false;
    const id = key(), host = getHost(), text = draft.text;
    const spans = [...draft.spans].sort((a, b) => b.start - a.start);
    const valid = () => !draft.recorded && key() === id && !getContext().attachments && input.value === text && drafts.get(id) === draft &&
      spans.every(({ item }) => item.current() && item.branch === spans[0].item.branch);
    let task = text;
    const targets = new Map();
    for (const { item, start, label } of spans) {
      task = task.slice(0, start) + task.slice(start + label.length);
      targets.set(item.id, item);
    }
    const accepted = () => {
      if (!valid()) {
        // A late receipt may retire only its own draft. Never clear another
        // conversation or resubmit the old text on return.
        draft.recorded = true;
        return;
      }
      drafts.delete(id);
      input.value = '';
      input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true }));
    };
    host?.stage({ task: task.trim(), targets: [...targets.values()].reverse(), valid, accepted,
      attachments: getContext().attachments === true });
    return true;
  }
  return { bind, beforeInput, reconcile, submit, clear: () => { edit = undefined; drafts.clear(); } };
}
