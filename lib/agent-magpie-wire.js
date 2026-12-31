// Shared by conversation admission and the loopback relay. Keep this
// projection independent of the HTTP listener and any native process.
export const relayLimit = 512 * 1024;

export function relayHistory(turns) {
  return turns.flatMap(turn => {
    const completed = turn.status === 'completed';
    if (turn.messages[0]?.role !== 'user' ||
        !turn.messages.slice(1).every(m => m.role === 'assistant') ||
        (completed ? turn.messages.length < 2 : !['interrupted', 'failed'].includes(turn.status))) {
      throw Object.assign(Error('history_mismatch'), { code: 'history_mismatch', acceptance: 'not_sent' });
    }
    // Native IDs and incomplete turns stay in the verified local timeline.
    return completed ? turn.messages.map(({ role, text }) => ({ role, content: text })) : [];
  });
}

export function relayBody(model, history, text) {
  const input = [...history, { role: 'user', content: text }];
  return JSON.stringify({ model, input, stream: true, store: false });
}
