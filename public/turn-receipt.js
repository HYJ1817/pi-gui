// HTTP confirms dispatch only. Register before fetch so Pi's response can
// arrive first. Neither an echo nor a generation result is a command receipt.
export function createTurnReceipt(command, current, { timeoutMs = 15000 } = {}) {
  let finish, disposition;
  const result = new Promise(resolve => { finish = resolve; });
  function settle(status) {
    if (disposition) return;
    disposition = status;
    clearTimeout(timer);
    finish(status);
  }
  const timer = setTimeout(() => settle('unknown'), timeoutMs);
  return {
    result,
    get status() { return disposition; },
    cancel: () => settle('unknown'),
    observe(event) {
      if (disposition || event?._replay || event?.type !== 'response' || event.command !== command.type
        || !command.id || event.id !== command.id || !current()) return;
      if (event.success === false) settle('rejected');
      else if (event.success === true && (command.type === 'prompt' && event.data?.disposition === 'started'
        || ['queued', 'handled'].includes(event.data?.disposition))) {
        settle(event.data.disposition);
      }
    },
  };
}
