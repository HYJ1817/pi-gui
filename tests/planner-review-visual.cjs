'use strict';
// Opt-in renderer acceptance. Public modules and CSS, synthetic plan and no Pi.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { fixture } = require('./fixtures/planner-review.cjs');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');

async function main() {
  const f = await fixture();
  await f.run();
  await f.review();
  const plan = await f.view();
  const prepared = await f.req('PUT', f.route, f.prepare(plan, '补齐空值分支'));
  assert.equal(prepared.body.ok, true);
  const world = testTemp('pi-planner-review-ui-', { evidence: true });
  const out = path.join(world, 'evidence');
  fs.mkdirSync(out);
  console.log(out);
  const server = spawn(process.execPath, [path.join(__dirname, 'visual-harness.cjs')], {
    cwd: world, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, VISUAL_PUBLIC_ROOT: path.resolve(__dirname, '../public'), HARNESS_PORT: '0',
      VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
  });
  let driver;
  try {
    const baseUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('harness timeout')), 15000);
      server.stdout.on('data', chunk => {
        const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (url) { clearTimeout(timer); resolve(url); }
      });
      server.once('exit', () => { clearTimeout(timer); reject(Error('harness exited')); });
    });
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: process.env, baseUrl });
    const { cdp, evaluate: js, wait, click, fill, screenshot, key } = driver;
    const errors = [];
    cdp.on('Runtime.exceptionThrown', e => { errors.push(e.exceptionDetails.text); console.error(e.exceptionDetails.exception?.description); });
    const source = '(' + install + ')(' + JSON.stringify({ plan, prepared: prepared.body }) + ')';
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
    await cdp.send('Page.navigate', { url: baseUrl + '/' });
    await wait('document.readyState==="complete" && window.readyForReview', 'page');
    await js(`(async () => {
      const {S} = await import('/state.js');
      Object.assign(S,{cwd: sample.projectRoot, hasProject:true, switching:false});
      const {openPlanner} = await import('/planner.js');
      window.openReview = () => openPlanner({planId:'demo',taskId:'a',attempt:1,returnToTasks:()=>{}});
      openReview();
    })()`);
    const has = selector => 'Boolean(document.querySelector(' + JSON.stringify(selector) + '))';
    const shot = name => screenshot(path.join(out, name + '.png'));
    await wait(has('.planner-revision-new'), 'revision available');
    assert.match(await js('document.querySelector(".planner-list .ext-item-desc").innerText'), /3 个任务 · 成功 1 · 失败 0/);
    await js('document.documentElement.dataset.theme="light"');
    await click('.planner-verify-row .planner-mini');
    await wait('!document.querySelector("#confirmLayer").hidden','verification confirmation');
    assert.match(await js('document.querySelector("#confirmCard").innerText'), /fixture --check[\s\S]*写入文件/);
    await shot('command');
    await key('Escape');
    await wait('document.querySelector("#confirmLayer").hidden','cancel');
    await click('.planner-revision-new');
    await wait(has('.planner-revision-current'), 'revision editor');
    assert.equal(await js('document.activeElement.matches(".planner-revision-current")'), true);
    const input = '.planner-revision-current';
    assert.match(await js('document.activeElement.value'), /保留原文[\s\S]*补充空值检查/);
    assert.match(await js('document.querySelector(".planner-detail").innerText'), /回归检查、整理记录/);
    assert.deepEqual(await js('writes'), []);
    await fill(input, '补齐空值分支');
    await shot('draft');
    await click('.planner-revision-prepare');
    await wait('document.body.innerText.includes("意见已变化")','conflict');
    assert.equal(await js('document.querySelector(".planner-revision-current").value'), '补齐空值分支');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 780, height: 700, deviceScaleFactor: 1, mobile: false });
    await js('document.documentElement.dataset.theme="dark";document.querySelector(".planner-revision-prepare").scrollIntoView({block:"center"})');
    await shot('conflict-dark');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth+1'), true);
    assert.equal(await js('document.querySelector(".planner-revision-current").getBoundingClientRect().right<=innerWidth'), true);
    await js('window.conflict=false');
    await click('.planner-revision-prepare');
    await wait('!document.querySelector(".planner-revision-current") && writes.length===2','prepare');
    assert.deepEqual(await js('writes.map(w=>[w.path,w.text])'), Array(2).fill(['/api/plans/demo','补齐空值分支']));
    assert.equal(await js('document.querySelector(".planner-task textarea").value'), '补齐空值分支');
    assert.equal(await js('document.activeElement.matches(".planner-task-desc")'), true);
    await shot('prepared');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 820, deviceScaleFactor: 1, mobile: false });
    await js(`(() => {
      const task = sample.tasks[0], a = task.attempts[0];
      delete a.agent;
      delete a.resultId;
      a.verificationResult = { status:'passed', command:'fixture --check', exitCode:0,
        outputSummary:'retained proof', source:'local-shell', resultVersion:a.resultVersion,
        beforeTree:'b'.repeat(40), afterTree:'b'.repeat(40) };
      openReview();
    })()`);
    await wait(has('.planner-revision-new:disabled'), 'legacy read-only revision');
    assert.match(await js('document.querySelector(".planner-attempt-source").innerText'), /执行者 未知/);
    assert.match(await js('document.querySelector(".planner-attempt-body").innerText'), /验证运行在其他工作区版本/);
    assert.equal(await js('document.querySelector(".planner-att-verify").textContent'), '验证待核对');
    assert.equal(await js('document.querySelector(".planner-att-verify.ok")'), null);
    await js('document.querySelector(".planner-verify-row").scrollIntoView({block:"center"})');
    await shot('legacy-version');
    await js(`(() => {
      const a = sample.tasks[0].attempts[0];
      a.verificationResult = null;
      a.verificationUnconfirmed = true;
      openReview();
    })()`);
    await wait('document.querySelector(".planner-verify-row")?.textContent.includes("待核对")','unconfirmed result');
    assert.equal(await js('document.querySelector(".planner-verify-row button")'), null);
    await js('document.querySelector(".planner-verify-row").scrollIntoView({block:"center"})');
    await shot('unconfirmed');
    // Two windows open the same result. The other one saves first.
    const pair = await fixture();
    await pair.run();
    const original = await pair.view();
    const target = original.tasks[0].attempts[0];
    const opinion = { taskId: 'a', attempt: 1, expectedVersion: target.resultVersion, expectedCount: 0,
      source: 'Pi #1', note: '独立建议补充失败测试', status: 'needs_changes' };
    const submit = appendOpinion => pair.req('PUT', pair.route, { expectedStructure: original.structureVersion, appendOpinion });
    const first = await submit(opinion);
    const second = { ...opinion, source: 'Codex #2', note: 'Checked the fallback <img src=x>', status: 'agree' };
    const race = await submit(second);
    assert.equal(race.status, 409);
    const both = await submit({ ...second, expectedCount: 1 });
    assert.equal(both.body.ok, true);
    await js('window.sample=' + JSON.stringify(original) + ';window.replies=' +
      JSON.stringify([{ result: race.body, plan: first.body.plan }, { result: both.body, plan: both.body.plan }]) +
      ';window.opinionWrites=[];openReview()');
    await wait(has('.planner-opinion-new'), 'opinion entry');
    await click('.planner-opinion-new');
    assert.equal(await js('document.activeElement.matches(".planner-opinion-source")'), true);
    assert.equal(await js('document.querySelector(".planner-opinion-agree").disabled'), true);
    await fill('.planner-opinion-source', second.source);
    await key('Tab');
    assert.equal(await js('document.activeElement.matches(".planner-opinion-note")'), true);
    await fill('.planner-opinion-note', second.note);
    await key('Tab');
    assert.equal(await js('document.activeElement.matches(".planner-opinion-agree:focus-visible")'), true);
    await key('Enter');
    await wait(has('.planner-opinion-refresh'), 'opinion conflict');
    await shot('opinion-conflict');
    await click('.planner-opinion-refresh');
    await wait('document.querySelector(".planner-opinions")?.innerText.includes("1/2")', 'first saved');
    assert.equal(await js('document.querySelector(".planner-opinion-source").value'), second.source);
    assert.equal(await js('document.querySelector(".planner-opinion-note").value'), second.note);
    assert.equal(await js('document.body.innerText.includes("独立建议补充失败测试")'), false);
    await click('.planner-opinion-agree');
    await wait(has('.planner-opinion-history[open]'), 'two opinions');
    assert.deepEqual(await js('opinionWrites'), [second, { ...second, expectedCount: 1 }]);
    assert.equal(await js('document.querySelector(".planner-opinion-history img")'), null);
    assert.match(await js('document.querySelector(".planner-opinion-history").innerText'), /Pi #1[\s\S]*Codex #2/);
    assert.equal(await js('sample.tasks[0].attempts[0].review.status'), 'pending');
    assert.equal(await js('sample.tasks[1].status'), 'blocked');
    for (const width of [1320, 700]) for (const theme of ['light', 'dark']) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
      await js('document.documentElement.dataset.theme="' + theme + '";document.querySelector(".planner-opinions").scrollIntoView({block:"center"})');
      assert.equal(await js('document.querySelector(".planner-opinions").getBoundingClientRect().right <= innerWidth + 1'), true);
      assert.equal(await js('document.querySelector(".planner-opinions").scrollWidth <= document.querySelector(".planner-opinions").clientWidth + 1'), true);
      await shot('opinions-' + width + '-' + theme);
    }
    await click('.planner-revision-new');
    await wait(has('.planner-revision-current'), 'revision from independent opinion');
    const revision = await js('document.querySelector(".planner-revision-current").value');
    assert.match(revision, /Pi #1[\s\S]*独立建议补充失败测试/);
    assert.doesNotMatch(revision, /Codex #2/);
    await shot('opinion-draft');
    assert.equal(await js('writes.length'), 2);
    await checkRecovery({ js, click, key, fill, wait, shot, cdp, out });
    await require('./planner-review-selection.cjs')({ driver, world, baseUrl, source, out });
    assert.deepEqual(errors, []);
    assert.deepEqual(driver.blocked, []);
    console.log('PASS', (await cdp.send('Browser.getVersion')).product);
  } catch (e) {
    if (driver) {
      console.error(e.waitLabel, await driver.evaluate('document.querySelector("#workSurface")?.innerText?.slice(-450)'));
      await driver.screenshot(path.join(out,'failed.png')).catch(()=>{});
    }
    throw e;
  } finally { try { await driver?.close(); } finally { server.kill(); } }
}

async function checkRecovery({ js, click, key, fill, wait, shot, cdp, out }) {
  // Hold the real UI request until the test has edited again. Resolve with
  // the actual Planner handler response (including 409), not a made-up version.
  const f = await fixture();
  await f.run();
  const initial = await f.view();
  await js(`window.sample=${JSON.stringify(initial)};window.captured=[];window.releases=[];
    const origFetch=window.fetch;
    window.fetch=async(url,init={})=>{
      if (!url.startsWith('/api/plans/') || !['PUT','POST'].includes(init.method)) return origFetch(url,init);
      captured.push({body:JSON.parse(init.body),path:url,headers:Object.fromEntries(new Headers(init.headers))});
      const r=await new Promise(resolve=>releases.push(resolve));
      if(r.body.plan) window.sample=r.body.plan;
      return new Response(JSON.stringify(r.body),{status:r.status,headers:{'Content-Type':'application/json'}});
    };openReview()`);
  const press = async label => {
    assert.ok(await js(`(() => {
      const b = [...document.querySelectorAll('.planner-detail button')].find(b=>b.textContent===${JSON.stringify(label)});
      if(!b) return false;
      b.dataset.fixturePress='yes'; return true;
    })()`), label);
    await click('[data-fixture-press=yes]');
    await js('document.querySelector("[data-fixture-press=yes]")?.removeAttribute("data-fixture-press")');
  };
  const receive = async () => {
    await wait('releases.length===1', 'one pending request');
    return js('captured.at(-1)');
  };
  const reply = r => js('releases.shift()(' + JSON.stringify(r) + ')');
  await wait('document.querySelector(".planner-title")?.value===sample.title && !document.querySelector(".planner-opinion-history")', 'edit plan');
  await press('+ 添加任务');
  await fill('.planner-title', 'first');
  await press('保存修改');
  const sent = await receive();
  const first = await f.req('PUT', sent.path, sent.body);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.plan.title, 'first');
  await press('+ 添加任务');
  await fill('[data-task-id="task-4"] .planner-task-desc', '继续编辑已提交的任务');
  await fill('.planner-title', 'second');
  await reply(first);
  await wait('document.body.innerText.includes("已保存上一版")', 'preserve newer input');
  assert.equal(await js('document.activeElement.matches(".planner-title") && document.activeElement.value'), 'second');
  await shot('newer-input');
  await click('.ui4-feedback-toast-close');
  await wait('!document.querySelector(".ui4-feedback-toast-close")', 'dismiss previous save notification');
  await js('window.beforeRefresh=document.querySelector(".planner-title")');
  await press('刷新');
  await wait('!beforeRefresh.isConnected && document.querySelector(".planner-title")?.value==="second"', 'retain title on refresh');
  await press('保存修改');
  const next = await receive();
  assert.equal(next.body.expectedStructure, first.body.plan.structureVersion);
  assert.equal(next.body.tasks.length, 5);
  const second = await f.req('PUT', next.path, next.body);
  assert.equal(second.status, 200);
  assert.equal(f.load().title, 'second');
  assert.equal(f.load().tasks[3].description, '继续编辑已提交的任务');
  await reply(second);
  await wait('!document.querySelector(".planner-detail > .ext-acts button:nth-child(2).primary")', 'saved latest input');
  await press('需要修改');
  await fill('.planner-rv-note-in', 'keep-this-draft');
  assert.equal((await f.review('needs_changes', 0, 'other window')).body.ok, true);
  await press('保存');
  const note = await receive();
  const conflict = await f.req('PUT', note.path, note.body);
  assert.equal(conflict.status, 409);
  await reply(conflict);
  await wait('document.querySelector(".planner-rv-msg.err")?.innerText.includes("重新加载")', 'review conflict');
  await press('验收结果');
  await wait('document.activeElement.matches(".planner-rv-note-in")', 'return to existing review');
  assert.equal(await js('document.activeElement.value'), 'keep-this-draft');
  assert.equal(await js('document.querySelector(".planner-rv-opt.on").textContent'), '需要修改');
  assert.match(await js('document.querySelector(".planner-rv-msg.err").innerText'), /重新加载/);
  await js('document.querySelector(".planner-rv-acts").scrollIntoView({block:"center"})');
  await shot('reopened-conflict');
  await press('保存');
  const stale = await receive();
  assert.deepEqual(stale.body, note.body);
  await reply(await f.req('PUT', stale.path, stale.body));
  assert.equal(f.load().tasks[0].attempts[0].review.note, 'other window');
  await wait('document.querySelector(".planner-rv-msg.err")?.innerText.includes("重新加载")', 'still conflicted');
  await press('取消');

  f.state.shell = async () => {
    f.store.save = () => { throw Error('failed finish'); };
    return { ok: true, exitCode: 0 };
  };
  assert.equal(f.verifier.start(f.target).ok, true);
  await f.idle();
  const restart = await fixture({ restart: f });
  const recovered = await restart.view();
  await js('window.sample=' + JSON.stringify(recovered) + ';openReview()');
  const retry = '.planner-verify-retry';
  await wait('document.querySelector(".planner-verify-retry")', 'recovered verification');
  const measurements = [];
  for (const width of [1320, 700]) for (const theme of ['light', 'dark']) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
    const info = await js(`(async () => {
      document.documentElement.dataset.theme='${theme}';
      const n=document.querySelector('.planner-verify-retry');
      n.scrollIntoView({block:'center'});
      await Promise.all(n.getAnimations().map(a => a.finished.catch(()=>{})));
      const r=n.getBoundingClientRect(), style=getComputedStyle(n);
      const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
      const layers=[];
      for(let p=n;p;p=p.parentElement) layers.unshift(getComputedStyle(p).backgroundColor);
      const paint=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1)};
      paint('white');
      layers.forEach(paint);
      const rgb=()=>Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
      const background=rgb();
      paint(style.color);
      const color=rgb();
      const lum=rgb=>rgb.reduce((sum,c,i)=>{
        c/=255;return sum+[.2126,.7152,.0722][i]*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
      },.05);
      const ratio=lum(color)/lum(background);
      return { width:innerWidth, height:innerHeight, dpr:devicePixelRatio, theme:'${theme}', color,
        background, contrast:Math.max(ratio,1/ratio), visible:r.right<=innerWidth && r.left>=0 &&
        document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===n && n.scrollWidth<=n.clientWidth+1 };
    })()`);
    assert.ok(info.visible);
    assert.ok(info.contrast>=4.5, JSON.stringify(info));
    measurements.push(info);
    await shot('recovered-' + width + '-' + theme);
  }
  fs.writeFileSync(path.join(out, 'measurements.json'), JSON.stringify(measurements, null, 2));
  await click(retry);
  await wait('!document.querySelector("#confirmLayer").hidden', 'confirm retry');
  assert.match(await js('document.querySelector("#confirmCard").innerText'), /进程已结束[\s\S]*fixture --check/);
  await shot('checked-retry');
  await key('Escape');
  await wait('document.querySelector("#confirmLayer").hidden', 'cancel retry');
  assert.equal(await js('captured.length'), 4);
  assert.equal(await js('document.activeElement.matches(".planner-verify-retry")'), true);
  await key('Enter');
  await click('#confirmCard .btn.primary');
  const run = await receive();
  assert.equal(run.path, restart.base + '/verify');
  assert.equal(run.headers['x-pi-gui-verification-version'], recovered.tasks[0].attempts[0].verificationVersion);
  const response = await restart.verify(run.headers);
  assert.equal(response.body.ok, true);
  await reply(response);
  await restart.idle();
  await wait('document.querySelector(".planner-verify-row")?.innerText.includes("停止验证")', 'live retry');
  await js('window.sample=' + JSON.stringify(await restart.view()));
  await press('刷新');
  await wait('document.querySelector(".planner-verify-row")?.innerText.includes("重新运行验证")', 'verified result');
  assert.equal(f.calls.filter(c => c.shell).length, 2);
  assert.equal(await js('captured.length'), 5);

  // Real prepare response arrives after fresh input. Cover both a same-plan
  // refresh before the response and a subsequent save without any refresh.
  for (const more of [false, true]) {
    const g = await fixture();
    await g.run();
    await g.review();
    const initial = await g.view();
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: more ? 700 : 1320, height: more ? 600 : 820, deviceScaleFactor: 1, mobile: false });
    await js('document.documentElement.dataset.theme=' + JSON.stringify(more ? 'dark' : 'light') +
      ';window.sample=' + JSON.stringify(initial) + ';openReview()');
    await wait('document.querySelector(".planner-revision-new:not(:disabled)") && document.querySelector(".planner-title").value===sample.title', 'new revision');
    await click('.planner-revision-new');
    await fill('.planner-revision-current', 'prepared-description');
    await click('.planner-revision-prepare');
    const submitted = await receive();
    const result = await g.req('PUT', submitted.path, submitted.body);
    assert.equal(result.status, 200);
    assert.equal(result.body.plan.tasks[0].status, 'ready');
    if (more) {
      await js('window.prevTitle=document.querySelector(".planner-title")');
      await press('刷新');
      await wait('!prevTitle.isConnected', 'same plan refresh');
      await press('+ 添加任务');
      await fill('[data-task-id="task-4"] .planner-task-desc', 'added during prepare');
      await fill('[data-task-id="b"] .planner-task-title', 'new downstream title');
      await click('[data-task-id="b"] .planner-gate-toggle input');
    }
    await fill('.planner-title', 'typed-while-preparing');
    await reply(result);
    await wait('!document.querySelector(".planner-revision-current")', 'retire revision');
    assert.equal(await js('document.querySelector(".planner-task-desc").value'), 'prepared-description');
    assert.equal(await js('document.activeElement.matches(".planner-title") && document.activeElement.value'), 'typed-while-preparing');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth+1'), true);
    await shot(more ? 'prepare-narrow-dark' : 'prepare-wide-light');
    if (more) {
      await js('window.prevTitle=document.querySelector(".planner-title")');
      await press('刷新');
      await wait('!prevTitle.isConnected && document.querySelector(".planner-title").value==="typed-while-preparing"', 'refresh prepared edits');
    }
    await press('保存修改');
    const edit = await receive();
    assert.equal(edit.body.expectedStructure, result.body.plan.structureVersion);
    assert.deepEqual(edit.body.tasks.map(t => t.status).slice(0, 3), result.body.plan.tasks.map(t => t.status));
    assert.equal(edit.body.tasks[0].description, 'prepared-description');
    const saved = await g.req('PUT', edit.path, edit.body);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.ok, true);
    assert.equal(g.load().title, 'typed-while-preparing');
    assert.equal(g.load().tasks[0].description, 'prepared-description');
    assert.deepEqual(g.load().tasks[0].revisionSource, result.body.plan.tasks[0].revisionSource);
    if (more) {
      assert.equal(g.load().tasks[1].title, 'new downstream title');
      assert.equal(g.load().tasks[1].reviewGate, true);
      assert.equal(g.load().tasks[3].description, 'added during prepare');
    }
    await reply(saved);
    await wait('!document.querySelector(".planner-detail > .ext-acts button:nth-child(2).primary")', 'saved prepared edits');
    assert.equal(g.calls.length, 1);
  }

  // Confirm against the directory from GET. Hold POST while the path is
  // replaced, then use the real handler to reject and refresh the target.
  const h = await fixture();
  const sub = path.join(h.root, 'sub');
  fs.mkdirSync(sub);
  const p = h.load();
  p.tasks[0].workingDirectory = 'sub';
  h.store.save(p);
  await h.run();
  await h.review();
  const opened = await h.view();
  const a = opened.tasks[0].attempts[0];
  await js('window.sample=' + JSON.stringify(opened) + ';openReview()');
  await wait('document.querySelector(".planner-revision-new:not(:disabled)") && document.querySelector(".planner-title").value===sample.title', 'fresh attempt');
  await click('.planner-verify-row .planner-mini');
  await wait('!document.querySelector("#confirmLayer").hidden', 'first run');
  assert.match(await js('document.querySelector("#confirmCard").innerText'), /执行时目录 · sub/);
  await click('#confirmCard .btn.primary');
  const pending = await receive();
  assert.equal(pending.path, h.base + '/verify');
  assert.equal(pending.headers['x-pi-gui-attempt-version'], a.resultVersion);
  assert.equal(pending.headers['x-pi-gui-verification-version'], a.verificationVersion);
  fs.renameSync(sub, sub + '-old');
  fs.mkdirSync(sub);
  const denied = await h.verify(pending.headers);
  assert.equal(denied.body.code, 'stale-verification');
  assert.equal(h.calls.filter(c => c.shell).length, 0);
  fs.renameSync(sub, sub + '-replacement');
  const missing = await h.view();
  assert.equal(missing.tasks[0].attempts[0].verificationVersion, null);
  await js('window.sample=' + JSON.stringify(missing) + ';window.oldRow=document.querySelector(".planner-verify-row")');
  await reply(denied);
  await wait('!oldRow.isConnected && document.querySelector(".planner-verify-row")', 'reload missing directory');
  const unavailable = await js('document.querySelector(".planner-verify-row").innerText');
  const canLaunch = await js('!!document.querySelector(".planner-verify-row button:enabled")');
  if (await js('!!document.querySelector(".ui4-feedback-toast-close")')) {
    await click('.ui4-feedback-toast-close');
    await wait('!document.querySelector(".ui4-feedback-toast-close")', 'dismiss stale target notification');
  }
  const checkLayout = async (selector, name) => {
    let regular;
    for (const [width, theme] of [[1320, 'light'], [700, 'dark']]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
      const layout = await js(`(async () => {
        const root = document.documentElement;
        root.dataset.theme = '${theme}';
        root.style.setProperty('--font-scale', '${width === 700 ? 1.25 : 1}');
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const n = document.querySelector('${selector}');
        n.scrollIntoView({block:'center'});
        const r = n.getBoundingClientRect();
        return {width:innerWidth, height:innerHeight, theme:root.dataset.theme, dpr:devicePixelRatio,
          font:getComputedStyle(n).fontSize, visible:r.left>=0 && r.right<=innerWidth+1 &&
            n.scrollWidth<=n.clientWidth+1 && root.scrollWidth<=innerWidth+1 &&
            [r.top+2,r.bottom-2].every(y=>n.contains(document.elementFromPoint(r.x+r.width/2,y)))};
      })()`);
      assert.ok(layout.visible, JSON.stringify(layout));
      if (width === 1320) regular = parseFloat(layout.font);
      else assert.ok(Math.abs(parseFloat(layout.font) - regular * 1.25) < 0.1, JSON.stringify(layout));
      console.log(name, JSON.stringify(layout));
      await shot(name + '-' + width + '-' + theme);
    }
    await js('document.documentElement.style.removeProperty("--font-scale")');
  };
  await checkLayout('.planner-verify-row .planner-verify-msg', 'directory-unavailable');
  fs.renameSync(sub + '-replacement', sub);
  await js('window.sample=' + JSON.stringify(await h.view()) + ';window.oldRow=document.querySelector(".planner-verify-row")');
  await press('刷新');
  await wait('!oldRow.isConnected && document.querySelector(".planner-verify-row button:enabled")', 'restored directory');
  await click('.planner-verify-row .planner-mini');
  await click('#confirmCard .btn.primary');
  const fresh = await receive();
  assert.notEqual(fresh.headers['x-pi-gui-verification-version'], a.verificationVersion);
  const started = await h.verify(fresh.headers);
  assert.equal(started.body.ok, true);
  await reply(started);
  await h.idle();
  await wait('document.querySelector(".planner-verify-row")?.innerText.includes("停止验证")', 'confirmed first run');
  assert.equal(h.calls.filter(c => c.shell).length, 1);
  await js('window.sample=' + JSON.stringify(await h.view()));
  await press('刷新');
  await wait('document.querySelector(".planner-revision-new:not(:disabled)")', 'can prepare');
  await click('.planner-revision-new');
  await fill('.planner-title', '未保存的计划修改');
  await fill('.planner-revision-current', '保留修改草稿');
  assert.deepEqual({ canLaunch, canPrepare: await js('!document.querySelector(".planner-revision-prepare").disabled') },
    { canLaunch: false, canPrepare: false });
  assert.match(unavailable, /目录.*刷新/);
  assert.match(await js('document.querySelector(".planner-detail").innerText'), /先保存计划修改/);
  assert.equal(await js('document.activeElement.value'), '保留修改草稿');
  await key('Tab');
  assert.equal(await js('document.activeElement.textContent'), '放弃修改草稿');
  await checkLayout('.planner-revision-current ~ .planner-rv-msg', 'dirty-before-prepare');
  await press('放弃修改草稿');
  assert.equal(await js('document.querySelector(".planner-revision-new").disabled'), true);
  assert.equal(await js('releases.length'), 0);
}

function install({ plan, prepared }) {
  window.sample = plan;
  window.conflict = true;
  window.writes = [];
  window.EventSource = class { addEventListener() {} removeEventListener() {} close() {} };
  window.fetch = async (url, init = {}) => {
    const path = new URL(url, location.href).pathname;
    let data = { ok: true, items: [], sessions: [], agents: [], providers: [], models: [], plans: [], files: [], hasProject: false };
    if (path === '/api/plans') {
      const { id, title, projectRoot, status, tasks } = window.sample;
      const count = (...states) => tasks.filter(t => states.includes(t.status)).length;
      const counts = { total: tasks.length, success: count('success'), failed: count('failed', 'interrupted'),
        cancelled: count('cancelled'), skipped: count('skipped') };
      data = { ok: true, hasProject: true, plans: [{ id, title, projectRoot, status, counts }] };
    }
    if (path === '/api/plans/demo') data = { ok: true, plan: window.sample };
    if (init.method && init.method !== 'GET' && path.startsWith('/api/plans')) {
      const body = JSON.parse(init.body);
      if (body.appendOpinion) {
        opinionWrites.push(body.appendOpinion);
        const reply = replies.shift();
        window.sample = reply.plan;
        return new Response(JSON.stringify(reply.result), {status: reply.result.ok ? 200 : 409});
      }
      writes.push({ path, text: body.prepareRevision?.description });
      data = conflict ? { ok: false, code: 'review-conflict', error: '意见已变化' } : prepared;
      if (data.ok) window.sample = data.plan;
    }
    return new Response(JSON.stringify(data), { status: data.ok ? 200 : 409, headers: { 'Content-Type': 'application/json' } });
  };
  window.readyForReview = true;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
