// HTTP confirms dispatch only. Register before fetch so Pi's response can
// arrive first. Neither an echo nor a generation result is a command receipt.
export function createTurnReceipt(command, current, { timeoutMs = 15000 } = {}) {
  let finish, done = false;
  const result = new Promise(resolve => { finish = resolve; });
  function settle(status) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    finish(status);
  }
  const timer = setTimeout(() => settle('unknown'), timeoutMs);
  return {
    result,
    cancel: () => settle('unknown'),
    observe(event) {
      if (done || event?._replay || event?.type !== 'response' || event.command !== command.type
        || !command.id || event.id !== command.id || !current()) return;
      if (event.success === false) settle('rejected');
      else if (event.success === true && ['started', 'queued', 'handled'].includes(event.data?.disposition)) {
        settle(event.data.disposition);
      }
    },
  };
}
