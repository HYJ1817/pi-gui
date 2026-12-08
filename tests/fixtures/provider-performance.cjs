/* Opt-in offline provider timing: real ACL/config/transport, deterministic SDK double.
 * All writes remain in TEMP; no default-user Electron acceptance claim. */
"use strict";
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http"), cp = require("node:child_process");
const { Worker } = require("node:worker_threads"), { pathToFileURL } = require("node:url"), { syncBuiltinESMExports } = require("node:module");
const { randomUUID } = require("node:crypto"), { monitorEventLoopDelay } = require("node:perf_hooks");
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const source = path.resolve(process.argv.includes("--source") ? arg("--source") : path.join(__dirname, "../.."));
const world = fs.mkdtempSync(path.join(os.tmpdir(), "provider-performance-"));
const output = path.resolve(process.argv.includes("--out") ? arg("--out") : path.join(world, "measurements.json"));
const iterations = process.argv.includes("--iterations") ? Number(arg("--iterations")) : 3;
const processes = [];
let operation = "setup", qualificationCalls = 0;
for (const name of ["spawnSync", "execFileSync"]) {
  const original = cp[name];
  cp[name] = function(file, ...args) {
    const started = performance.now();
    try {
      return original.call(this, file, ...args);
    } finally {
      processes.push({ operation, method: name, executable: path.basename(String(file)), elapsedMs: performance.now() - started });
    }
  };
}
for (const name of ["spawn", "execFile"]) {
  const original = cp[name];
  cp[name] = function(file, ...args) {
    const started = performance.now();
    const record = { operation, method: name, executable: path.basename(String(file)), elapsedMs: null };
    processes.push(record);
    try {
      const child = original.call(this, file, ...args);
      child.once("close", () => {
        record.elapsedMs = performance.now() - started;
      });
      return child;
    } catch (error) {
      record.elapsedMs = performance.now() - started;
      throw error;
    }
  };
}
syncBuiltinESMExports();
async function main() {
  const load = (rel) => import(pathToFileURL(path.join(source, rel)).href);
  const [{ createProviderConfigStore }, { createProviderCredentialBridge }, { createProviderManagement }, { createProviderManagementDiscovery }, { createProviderConfigSync }] = await Promise.all(["server/provider-config-store.js", "server/provider-credential-bridge.js", "server/provider-management.js", "server/provider-management-discovery.js", "server/provider-config-sync.js"].map(load));
  const agent = path.join(world, "agent");
  fs.mkdirSync(agent, { mode: 448 });
  if (process.platform === "win32") {
    const who = cp.spawnSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
    const sid = who.stdout?.match(/S-1-[\d-]+/u)?.[0];
    if (who.status !== 0 || !sid) throw Error("fixture_sid_unavailable");
    cp.execFileSync("icacls.exe", [agent, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`], { windowsHide: true, stdio: "ignore" });
  }
  const modelsJson = path.join(agent, "models.json"), authPath = path.join(agent, "auth.json");
  const store = createProviderConfigStore({ modelsJson, metadataPath: path.join(world, "metadata.json") });
  const qualify = () => {
    qualificationCalls++;
    return (store.qualifyCredentialStorage ?? store.prepareCredentialStorage)({ authPath });
  };
  const draft = { draftId: "perf-draft", draftRevision: 1, connectionRevision: 1, providerId: "perf-provider", authMode: "pi-credential", expires: Date.now() + 12e5, connection: { baseUrl: "https://fixture.invalid/v1", api: "openai-completions" } };
  const sdk = { qualified: async () => true, inspect: async () => ({ ok: true, present: false, type: null, builtIn: false, credentialRevision: "fixture-credential-revision", workerEpoch: "fixture-worker" }), stageNativeLogin: async () => ({ ok: true, stagedRevision: "fixture-stage", expires: Date.now() + 6e4, workerEpoch: "fixture-worker" }), stageClear: async () => ({ ok: true, stagedRevision: "fixture-clear", expires: Date.now() + 6e4, workerEpoch: "fixture-worker" }), currentWorkerEpoch: () => "fixture-worker", discardStage: async () => ({ ok: true }), disposeDraft: async () => ({ ok: true }) };
  const bridge = createProviderCredentialBridge({ sdk, draftLookup: () => draft, nativePersistence: qualify, enabled: true });
  const handshake = () => bridge.handle({ type: "provider-credential", action: "capability", requestId: randomUUID(), backendEpoch: "handshake" });
  const auth = { capability: { sdkAvailable: true, piVersion: "1.8.0" }, readbackFresh: true, providers: [] };
  const sync = createProviderConfigSync({ store });
  const management = createProviderManagement({ store, inspectCredential: sdk.inspect, readAuth: () => auth, refreshAuth: async () => auth, desktopCapabilities: () => bridge.desktopCapability(), runtimeSync: sync, enabled: true });
  const snapshot = () => new Promise((resolve) => management.handle({ method: "GET" }, { writeHead() {
  }, end: (text) => resolve(JSON.parse(text)) }, new URL("http://localhost/api/provider-management")));
  let supplierWorkMs = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/ping") {
      res.end("ok");
      return;
    }
    const start = performance.now();
    setTimeout(() => {
      supplierWorkMs += performance.now() - start;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    }, 35);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const pinger = new Worker(`const {parentPort,workerData}=require('node:worker_threads');const http=require('node:http');let samples=[],pending=false;const timer=setInterval(()=>{if(pending)return;pending=true;const start=performance.now();http.get(workerData.url,res=>{res.resume();res.on('end',()=>{samples.push(performance.now()-start);pending=false;});}).on('error',()=>{pending=false;});},10);parentPort.on('message',msg=>{if(msg==='drain'){parentPort.postMessage(samples);samples=[];}if(msg==='stop'){clearInterval(timer);process.exit(0);}});parentPort.postMessage('ready');`, { eval: true, workerData: { url: `http://127.0.0.1:${port}/ping` } });
  await new Promise((resolve) => pinger.once("message", resolve));
  const drain = () => new Promise((resolve) => {
    pinger.once("message", resolve);
    pinger.postMessage("drain");
  });
  const histogram = monitorEventLoopDelay({ resolution: 5 });
  histogram.enable();
  const samples = [];
  async function measure(name, run) {
    await wait(20);
    await drain();
    histogram.reset();
    const before = processes.length, qBefore = qualificationCalls;
    operation = name;
    let result, error;
    const started = performance.now();
    let timeoutDelayMs = 0;
    const probe = new Promise((resolve) => setTimeout(() => {
      timeoutDelayMs = Math.max(0, performance.now() - started - 5);
      resolve();
    }, 5));
    try {
      result = await run();
    } catch (e) {
      error = e?.code || e?.message || "unknown";
    }
    const elapsedMs = performance.now() - started;
    await probe;
    await wait(30);
    const ping = await drain();
    const sample = { operation: name, elapsedMs, ok: result?.ok ?? (typeof result === "boolean" ? result : !error), ...result?.code ? { code: result.code } : {}, ...error ? { error } : {}, externalProcesses: processes.slice(before).map(({ method, executable, elapsedMs: elapsedMs2 }) => ({ method, executable, elapsedMs: elapsedMs2 })), qualificationCalls: qualificationCalls - qBefore, eventLoopMaxMs: Math.max(timeoutDelayMs, histogram.max / 1e6), concurrentHttpMaxMs: Math.max(0, ...ping), concurrentHttpSamples: ping.length, ...result?.perf || {} };
    samples.push(sample);
    console.log(JSON.stringify(sample));
    return result;
  }
  try {
    await measure("capability-handshake", handshake);
    for (let i = 0; i < iterations; i++) {
      await measure("storage-qualification", qualify);
      await measure("management-snapshot", snapshot);
      await measure("credential-stage", () => bridge.stageInline({ requestId: randomUUID(), draftId: draft.draftId, draftRevision: 1, mode: "set", input: "fixture-only-no-value-key" }));
      const localDraft = { ...draft, authMode: "none", connection: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions" } };
      const discovery = createProviderManagementDiscovery({ draftLookup: () => localDraft });
      let seq = 0;
      const discover = async () => {
        const netBefore = supplierWorkMs;
        const accepted = await discovery.post("discover", null, { requestId: randomUUID(), draftId: localDraft.draftId, draftRevision: 1, confirm: true, dialogGeneration: 1, requestSeq: ++seq, force: true });
        if (!accepted.ok) return accepted;
        for (let n = 0; n < 4e3; n++) {
          const current = await discovery.get(accepted.operationId);
          if (!["pending", "running"].includes(current.state)) return { ok: current.state === "success", code: current.error?.code, perf: { controlledSupplierWorkMs: supplierWorkMs - netBefore, modelCount: current.result?.count } };
          await wait(1);
        }
        throw Error("discovery_timeout");
      };
      await measure("model-discovery", discover);
      await measure("model-directory-refresh", discover);
      await measure("save-configuration", () => store.transact({ requestId: randomUUID(), fingerprint: "a".repeat(64), apply({ config, metadata }) {
        config.providers["perf-provider"] = { baseUrl: localDraft.connection.baseUrl, api: "openai-completions", models: [{ id: "fixture-model", name: `Fixture ${i}` }] };
        metadata.services["perf-provider"] = { displayName: "Fixture" };
        return { ok: true, saved: true, serviceId: "perf-provider", credentialSaved: null, credentialState: "none", operationId: null, sync: { state: "pending", reason: "runtime_sync_pending" } };
      } }));
      await measure("runtime-sync-readback", () => sync.retry({ retryErrors: true }));
    }
    let memoryQualifiers = 0;
    const memory = createProviderCredentialBridge({ sdk, draftLookup: () => draft, nativePersistence: () => {
      memoryQualifiers++;
      return true;
    }, enabled: true });
    await memory.handle({ type: "provider-credential", action: "capability", requestId: randomUUID(), backendEpoch: "handshake" });
    memoryQualifiers = 0;
    await measure("memory-stage-orchestration", async () => {
      const result = await memory.stageInline({ requestId: randomUUID(), draftId: draft.draftId, draftRevision: 1, mode: "set", input: "fixture-only-no-value-key" });
      return { ...result, perf: { syntheticQualificationVerdict: true, persistencePredicateCalls: memoryQualifiers } };
    });
    memory.dispose();
    const report = { source, world, platform: process.platform, node: process.version, capturedAt: (/* @__PURE__ */ new Date()).toISOString(), scope: "offline-modules-real-ACL-config-write-loopback-transport-SDK-double", limitations: ["not Electron UI or default user profile", "unsafe TEMP ancestry can deny actual credential staging", "memory-stage-orchestration uses synthetic successful qualification; no credential writes"], samples };
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
    console.log(`PERFORMANCE_REPORT=${output}`);
  } finally {
    histogram.disable();
    bridge.dispose();
    pinger.postMessage("stop");
    await pinger.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
