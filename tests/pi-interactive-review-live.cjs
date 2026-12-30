'use strict';
// Explicit opt-in only. Two synthetic turns plus one interrupted synthetic turn.
// No project files, captured RPC frames, actual answers, keys or paths in reports.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const provider = 'magpie', modelId = 'workbuddy/deepseek-v4.1-flash', model = provider + '/' + modelId;
const hash = value => createHash('sha256').update(value).digest('hex');
const enabled = process.env.PI_GUI_REVIEW_LIVE === model;
const material = 'Synthetic data only. The two sample labels in order are ORCHID and COBALT.';
const questions = [
  'Return only the first label from the following sample.\n' + material,
  'Return only the second label in the sample from the previous turn.',
  'Write 150 numbered fictional observations about this sample.\n' + material,
];

async function exercise(t, cancel) {
  const { createPiReviewProfile } = await import('../server/agents/pi-review-profile.js');
  const { createPiInteractive } = await import('../server/agents/pi-interactive.js');
  const { createStorePermissions } = await import('../server/subagents/store-permissions.js');
  const { createRpcBridge } = await import('../server/rpc-bridge.js');
  const { createPiSupervisor } = await import('../server/pi-supervisor.js');
  const { launchOwnedProcess } = await import('../server/process-runner.js');
  const modelsFile = path.join(os.homedir(), '.pi', 'agent', 'models.json');
  const instanceId = randomUUID(), materialDigest = hash(material);
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'pi-review-live-'));
  let profile, driver, index = cancel ? 2 : 0, accepted = 0, terminal = 0, interruption;
  const actions = new Set();
  try {
    createStorePermissions().check(root, true, true);
    const qualify = proof => {
      actions.add(proof.action);
      return proof.instanceId === instanceId && proof.version === '1.12.0' && proof.model === model &&
        proof.provider === provider && proof.materialDigest === materialDigest && proof.scope === 'dedicated' &&
        (proof.action !== 'turn' || proof.inputDigest === hash(questions[index]));
    };
    profile = createPiReviewProfile({ root, provider, modelId, modelsFile, materialDigest, qualify });
    const authorize = proof => proof.identity === profile.identity && proof.instanceId === instanceId;
    driver = createPiInteractive({ cwd: profile.cwd, instanceId, profile: profile.claim({ authorize }),
      onEvent(event) {
        if (event.type === 'accepted') {
          accepted++;
          if (cancel) {
            interruption = driver.interrupt();
            interruption.catch(() => {});
          }
        }
        if (event.type === 'terminal') terminal++;
      } }, { createRpcBridge, createPiSupervisor, launchOwnedProcess });
    const catalog = await driver.probe();
    assert.equal(catalog.available, true, catalog.reason);
    assert.deepEqual(catalog.models, [{ id: model, name: model }]);
    assert.equal(catalog.evidence.version, '1.12.0');
    const binding = await driver.start({ model });
    assert.equal(binding.model, model);
    assert.ok(binding.threadId);
    assert.throws(() => profile.dispose(), { code: 'profile_busy' });
    const first = await driver.turn({ text: questions[index] });
    if (cancel) {
      const stopped = await interruption;
      assert.equal(stopped?.status, 'interrupted');
      assert.equal(first.status, 'interrupted');
      assert.ok(first.turnId && stopped.turnId === first.turnId && !first.text);
    } else {
      assert.ok(first.status === 'completed' && first.text.trim() === 'ORCHID');
      const continued = await driver.start(binding);
      assert.ok(continued.threadId === binding.threadId);
      const second = await driver.turn({ text: questions[++index] });
      assert.ok(second.status === 'completed' && second.text.trim() === 'COBALT');
      assert.ok(first.turnId && second.turnId && first.turnId !== second.turnId);
    }
    assert.equal(accepted, cancel ? 1 : 2);
    assert.equal(terminal, accepted);
    assert.equal(fs.readdirSync(profile.cwd).length, 0);
    const home = path.join(root, 'home');
    const config = JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'));
    assert.ok(config.providers.magpie.apiKey === '$PI_REVIEW_MAGPIE_API_KEY');
    const auth = path.join(home, 'auth.json');
    if (fs.existsSync(auth)) assert.ok(Object.keys(JSON.parse(fs.readFileSync(auth, 'utf8'))).length === 0);
    assert.ok(!fs.existsSync(path.join(home, 'sessions')) || !fs.readdirSync(path.join(home, 'sessions')).length);
    assert.ok(['launch', 'handshake', 'start', 'turn'].every(action => actions.has(action)));
    t.diagnostic('Pi 1.12.0, accepted=' + accepted + ', ' + (cancel ? 'interrupted=1' : 'completed=2, context verified'));
  } finally {
    if (driver) {
      const receipt = await driver.close();
      assert.ok(receipt.instanceId === instanceId && receipt.cleanup === 'confirmed' && receipt.exited);
      t.diagnostic('owned process exited, cleanup confirmed');
    }
    if (profile) profile.dispose();
    else fs.rmdirSync(root);
    assert.ok(!fs.existsSync(root));
    t.diagnostic('private root removed');
  }
}

test('live Pi review RPC, exact model and two turns', { skip: !enabled }, t => exercise(t, false));
test('live Pi review RPC, accepted prompt interrupted and reaped', { skip: !enabled }, t => exercise(t, true));
