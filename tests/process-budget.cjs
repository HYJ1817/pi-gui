const assert = require('node:assert/strict'), { EventEmitter } = require('node:events'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
(async () => {
  const { createManagedProcesses } = await import('../server/managed-processes.js');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'p32-process-budget-')), managers = [];
  const canStart = () => managers.reduce((n, m) => n + (m.snapshot().activeCount || 0), 0) <= 8;
  const launch = () => { const h = new EventEmitter(); h.stop = async () => { h.emit('close'); }; return h; };
  for (const workspace of ['A', 'B']) managers.push(createManagedProcesses({ context: () => ({ cwd, workspace }), launch, canStart }));
  let checks = 0;
  try {
    const generations = managers.map(m => m.snapshot().generation);
    await Promise.all(managers.map((m, i) => m.enable(true, generations[i])));
    for (let i = 0; i < 8; i++) await managers[0].action('start', { command: 'fixture', args: [String(i)] }, generations[0]);
    await assert.rejects(() => managers[1].action('start', { command: 'fixture', args: ['ninth'] }, generations[1]), e => e.code === 'process_limit'); checks++;
    assert.equal(managers.reduce((n, m) => n + m.snapshot().activeCount, 0), 8); checks++;
    const history = createManagedProcesses({ context: () => ({ cwd, workspace: 'history' }), launch });
    managers.push(history);
    const historyGeneration = history.snapshot().generation;
    await history.enable(true, historyGeneration);
    for (let i = 0; i < 700; i++) {
      const item = await history.action('start', { command: 'fixture', args: [String(i), 'x'.repeat(4000)] }, historyGeneration);
      await history.action('stop', { id: item.process.id, revision: item.process.revision }, historyGeneration);
    }
    const historyState = history.snapshot();
    assert.ok(historyState.processes.length <= 64); checks++;
    assert.ok(Buffer.byteLength(JSON.stringify(historyState)) < 131072); checks++;
    console.log(`Completed history: 700, retained ${historyState.processes.length}, status bytes ${Buffer.byteLength(JSON.stringify(historyState))}`);
    await history.dispose(); managers.pop();
    const first = managers[0].snapshot().processes[0]; await managers[0].action('stop', { id: first.id, revision: first.revision }, generations[0]);
    await managers[1].action('start', { command: 'fixture', args: ['after close'] }, generations[1]);
    assert.equal(managers.reduce((n, m) => n + m.snapshot().activeCount, 0), 8); checks++;
    await assert.rejects(() => managers[1].action('stop', { id: first.id, revision: first.revision }, generations[1]), e => e.code === 'stale_process'); checks++;
    const started = performance.now();
    for (let i = 0; i < 700; i++) {
      await assert.rejects(() => managers[1].action('start', { command: 'fixture', args: ['denied', String(i)] }, generations[1]), e => e.code === 'process_limit');
    }
    const bytes = Buffer.byteLength(JSON.stringify(managers[1].snapshot()));
    assert.ok(bytes < 131072, `status bytes ${bytes}`); checks++;
    assert.equal(managers[1].snapshot().processes.length, 1); checks++;
    console.log(`Admission rejection: 700, status bytes ${bytes}, elapsed ${Math.round(performance.now() - started)}ms`);
    const replacement = managers[1].snapshot().processes[0];
    await managers[1].action('stop', { id: replacement.id, revision: replacement.revision }, generations[1]);
    await managers[1].action('start', { command: 'fixture', args: ['after rejection burst'] }, generations[1]);
    assert.equal(managers.reduce((n, m) => n + m.snapshot().activeCount, 0), 8); checks++;
  } finally { await Promise.all(managers.map(m => m.dispose())); fs.rmSync(cwd, { recursive: true, force: true }); }
  console.log(`Global Process budget: ${checks}/${checks}`);
})().catch(e => { console.error(e); process.exitCode = 1; });
