// The transport can ignore abort, including while parsing the response body.
// Settle our own waiter and keep both late fulfillment and rejection inert.
export function recoveryRead(controller, timeoutMs, start) {
  const { signal } = controller;
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + timeoutMs;
    const timeout = () => controller.abort('read_timeout');
    const timer = setTimeout(timeout, timeoutMs);
    const aborted = () => finish(reject, signal.reason);
    function finish(settle, value) {
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      if (!signal.aborted && performance.now() >= deadline) timeout();
      if (signal.aborted) reject(signal.reason);
      else settle(value);
    }
    if (signal.aborted) return aborted();
    signal.addEventListener('abort', aborted, { once: true });
    try {
      Promise.resolve(start(signal)).then(value => finish(resolve, value), error => finish(reject, error));
    } catch (error) { finish(reject, error); }
  });
}
