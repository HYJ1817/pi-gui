const assert = require('node:assert/strict');

(async () => {
  const { createTaskReminders } = await import('../public/task-reminders.js');
  const { createModelGeneration } = await import('../server/model-generation.js');
  let now = 1_000_000;
  let online = true;
  const listeners = new Set();
  const owner = {
    backendInstance: 'b', projectId: 'p', repoId: 'r', workspaceId: 'w',
    workspaceEpoch: 'we', conversationId: 'A', runtimeId: 'rt', runtimeGeneration: 'g',
    sessionId: 's',
  };
  const record = {
    owner: { ...owner }, branchEpoch: 2,
    item: { conversationId: 'A', nativeSessionId: 's', lifecycle: 'ready', activity: 'idle' },
    retry: null, generationFailure: null,
  };
  const store = {
    get: id => id === 'A' ? record : null,
    backendInstance: () => 'b',
    backendEpoch: () => 3,
  };
  const navigated = [];
  const service = createTaskReminders({
    store,
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    transport: () => ({ online, recovering: false, failed: false, readOnly: false }),
    navigate: async id => { navigated.push(id); return true; },
    now: () => now,
  });
  const emit = frame => listeners.forEach(fn => fn(frame));
  const key = service.capture('A');
  assert.ok(key);
  assert.equal(service.save(key, { minutes: 1, pause: false, limit: null, stall: null }), true);
  now += 60_000;
  service.wake();
  assert.equal(service.entries().length, 1);
  await service.entries()[0].open();
  assert.deepEqual(navigated, ['A']);
  assert.equal(service.entries().length, 0);

  record.retry = { attempt: 1, waiting: true };
  const retry = createModelGeneration().observe({
    type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 5_000, errorMessage: '429: private error',
  });
  assert.ok(!JSON.stringify(retry).includes('private error'));
  const frame = { type: 'runtime_event', owner: { ...owner }, event: retry };
  emit({ ...frame, _replay: true });
  assert.equal(service.read(key).retryAt, undefined);
  emit(frame);
  const state = service.read(key);
  assert.equal(state.waiting, true);
  assert.equal(state.limited, true);
  assert.equal(state.retryAt, now + 5000);
  now += 200;
  emit(frame);
  assert.equal(service.read(key).retryAt, state.retryAt);

  online = false;
  emit({ type: 'runtime_transport' });
  assert.equal(service.entries().length, 0);
  assert.equal(service.allowFallback('A', { class: 'rate_limited' }, 1), false);
  online = true;
  record.retry = null;
  emit({ type: 'runtime_event', owner: { ...owner }, event: { type: 'agent_start' } });
  assert.equal(service.read(key)?.waiting, false);

  record.item.activity = 'idle';
  assert.equal(service.save(key, { minutes: null, pause: true, limit: 1, stall: null }), true);
  assert.equal(service.allowFallback('A', { class: 'rate_limited' }, 1), false);
  assert.equal(service.allowFallback('A', { class: 'provider_unavailable' }, 1), true);
  assert.equal(service.allowFallback('A', { class: 'provider_unavailable' }, 2), false);
  assert.equal(service.save(key, { limit: -1 }), false);
  assert.equal(service.save(key, { minutes: 0.5 }), false);
  assert.deepEqual(service.entries().map(e => e.kind), ['limited', 'budget']);
  assert.ok(service.save(key, { clear: true }));
  assert.equal(service.entries().length, 0);
  record.item.activity = 'running';
  assert.ok(service.save(key, { minutes: 2, stall: 1 }));
  now += 50_000;
  emit({ ...frame, event: { type: 'message_update' } });
  now += 20_000;
  service.wake();
  assert.equal(service.entries().length, 0);
  now += 40_000;
  service.wake();
  assert.deepEqual(service.entries().map(e => e.kind), ['stall']);
  const original = service.entries()[0];
  online = false;
  emit({ type: 'runtime_transport' });
  now += 20_000;
  service.wake();
  assert.equal(service.entries().length, 0);
  online = true;
  emit({ type: 'runtime_transport' });
  service.wake();
  service.wake();
  assert.deepEqual(service.entries().map(e => e.kind), ['stall', 'reminder']);
  const due = service.entries()[1];
  assert.ok(service.save(key, { limit: 1, stall: 1 }));
  assert.equal(service.entries()[0], original);
  assert.equal(service.entries()[1], due);
  await due.open();
  assert.equal(service.entries().length, 1);
  assert.equal(navigated.length, 2);
  record.branchEpoch++;
  emit({ ...frame, event: { type: 'execution_branch' } });
  await original.open();
  assert.equal(navigated.length, 2);
  assert.equal(service.entries().length, 0);
  assert.equal(service.save(key, { limit: 0 }), false);
  const branch = service.capture('A');
  assert.ok(service.save(branch, { limit: 0 }));
  assert.equal(service.allowFallback('A', { class: 'provider_unavailable' }, 1), false);
  record.owner.runtimeGeneration = 'g2';
  emit();
  assert.equal(service.available(branch), false);
  assert.equal(service.entries().length, 0);
  assert.equal(service.allowFallback('A', { class: 'provider_unavailable' }, 1), true);
  service.dispose();
  assert.equal(listeners.size, 0);
  console.log('task-reminders: deadlines, retries, budgets and owner boundaries passed');
})();
