'use strict';

// Every value exercised here belongs to the synthetic preview in a fresh tab.
async function addRole({ click, fill, check }, name) {
  await click('#addRole');
  await fill('#roleName', name);
  await fill('.p-form textarea', 'Check release notes.');
  await click('#saveRole');
  await check('/已保存|Saved/.test(document.querySelector("[role=status]").innerText)');
}

async function rename({ click, fill, check }, id, name) {
  await click('[data-role="' + id + '"]');
  await fill('#roleName', name);
  await click('#saveRole');
  await check('/已保存|Saved/.test(document.querySelector("[role=status]").innerText)');
}

async function labels(ctx, selector, attr = 'textContent') {
  return ctx.evaluate('Array.from(document.querySelectorAll(' + JSON.stringify(selector) +
    '),n=>n[' + JSON.stringify(attr) + '].trim())');
}

const unique = values => values.length > 0 && values.every(Boolean) &&
  new Set(values.map(s => s.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase())).size === values.length;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function collision(ctx, lang) {
  const { load, click, check, fill, expect, key, shot, settle, results } = ctx;
  await load(1320, 820);
  await click('#newChat');
  if (lang === 'en') { await click('#lang'); await click('#theme'); }
  await click('#configure');
  const raw = ['Pi', 'Pi（角色）', 'Pi (profile)', 'Pi（角色） 2'];
  for (const name of raw) await addRole(ctx, name);
  const settings = await labels(ctx, '[data-role^=custom]');
  await check('document.querySelector("#roleName").value==="Pi（角色） 2"');
  await click('#teamPreset');
  const assignments = (await labels(ctx, '.settings-row-title')).slice(-raw.length);
  const toggles = await ctx.evaluate('Array.from(document.querySelectorAll(".p-checks input"),n=>n.getAttribute("aria-label"))');
  expect(same(toggles.slice(-raw.length), settings), 'I-03 ' + lang + ' assignment controls use the same accessible labels');
  await click('#exitSettings');
  await click('#btnModel'); await settle();
  const rail = await labels(ctx, '[data-agent^=custom]');
  const all = await labels(ctx, '.model-rail-item', 'title');
  await fill('.ui3-model-search', 'grok');
  const search = await labels(ctx, '.choice', 'title');
  const sources = await labels(ctx, '.choice small');
  results.review[lang] = { settings, assignments, rail, search, sources };
  await shot('1320-r2-' + lang + '-names');
  expect(rail.length === raw.length && unique(all), 'I-03 ' + lang + ' unique rail after repeated suffix collisions');
  expect(same(settings, rail) && same(assignments, rail) && same(rail, all.slice(-raw.length)),
    'I-03 ' + lang + ' consistent names across profiles, team assignments and agent rail');
  expect(search.length === raw.length + 2 && unique(search) && unique(sources) &&
    rail.every(name => search.some(title => title.startsWith(name + ' · Pi · Grok 4.7'))),
  'I-03 ' + lang + ' distinct same-model search labels');
  await key('Escape');
  const titles = [];
  for (const [index, name] of rail.entries()) {
    await click('#btnModel'); await settle();
    await click('[data-agent="custom-' + (index + 3) + '"]');
    await click('.bookmark');
    await click('.choice');
    const title = (await labels(ctx, '#btnModel', 'title'))[0];
    expect(title.startsWith(name + ' · Pi · Grok 4.7'), 'I-03 ' + lang + ' selected ' + name);
    await check('document.querySelector("#btnModel").getAttribute("aria-label")===document.querySelector("#btnModel").title');
    titles.push(title);
    await fill('#input', 'Turn ' + (index + 1)); await key('Enter');
  }
  const history = await labels(ctx, '.p-identity', 'title');
  expect(same(history, titles) && unique(history), 'I-03 ' + lang + ' immutable route attribution');
  await check('[...document.querySelectorAll(".p-identity")].every(n=>n.getAttribute("aria-label")===n.title && n.textContent.includes(n.title.split(" · ")[0]))');
  await shot('1320-r2-' + lang + '-history');
  await click('#btnModel'); await settle(); await click('[data-agent=favorites]');
  expect(titles.every(title => search.includes(title)) && same((await labels(ctx, '.choice', 'title')).slice(-4), titles),
    'I-03 ' + lang + ' favorites retain exact custom route names');
  await key('Escape');
  await click('#invite'); await settle();
  expect(same(await labels(ctx, '[data-kind=role][data-id^=custom]'), rail), 'I-03 ' + lang + ' invitation labels');
  await key('Escape');
  await click('#configure');
  await rename(ctx, 'custom-6', 'Editor');
  await addRole(ctx, raw.at(-1));
  await addRole(ctx, rail[1]);
  await addRole(ctx, 'Pi · QA');
  await click('#exitSettings');
  await check('document.querySelector("#btnModel").title.startsWith("Editor · Pi")');
  expect(same(await labels(ctx, '.p-identity', 'title'), history), 'I-03 ' + lang + ' rename leaves old turns unchanged');
  await click('#btnModel'); await settle();
  const reused = (await labels(ctx, '[data-agent=custom-7]', 'title'))[0];
  expect(unique([...rail, reused]), 'I-03 ' + lang + ' new profile cannot impersonate a previous turn');
  expect(unique(await labels(ctx, '.model-rail-item', 'title')), 'I-03 ' + lang + ' generated suffix cannot shadow another profile');
  const repeated = (await labels(ctx, '[data-agent=custom-8]', 'title'))[0];
  expect(!/#\d+\s*#\d+$/.test(repeated), 'I-03 ' + lang + ' repeated collision advances the number only once');
  await fill('.ui3-model-search', 'grok');
  expect((await labels(ctx, '.choice small')).at(-1) === 'Pi · QA', 'I-03 ' + lang + ' name containing separator stays one source');
  await key('Escape');
  await click('#lang'); await click('#btnModel'); await settle();
  await check('document.querySelector(".model-rail-item.on").title==="Editor" && document.querySelector(".choice.chosen").title===document.querySelector("#btnModel").title');
  await key('Escape');
  expect(unique(await labels(ctx, '.p-identity', 'title')), 'I-03 ' + lang + ' translated history remains unique');
  await click('#btnModel'); await settle(); await click('[data-agent=custom-9]'); await click('.choice');
  await click('#btnModel'); await shot('1320-r2-' + lang + '-selected');
  await ctx.visible('[data-agent=custom-9].on');
  await check('document.querySelector(".choice.chosen").title===document.querySelector("#btnModel").title');
}

async function mention(ctx, id) {
  await ctx.click('#invite'); await ctx.settle();
  await ctx.click('[data-id="' + id + '"]');
}

async function draft(ctx) {
  const { load, click, check, key, fill, shot, evaluate, cdp, results, expect } = ctx;
  await load(1320, 820);
  await click('#newChat');
  await fill('#input', '@审查员 只是文本 ');
  await mention(ctx, 'review'); await mention(ctx, 'qa');
  await click('#lang'); await mention(ctx, 'review');
  await evaluate('document.querySelector("#input").setSelectionRange(0,0)');
  await cdp.send('Input.insertText', { text: '📝 ' });
  await click('#lang');
  await check('document.querySelector("#input").value==="📝 @审查员 只是文本 @审查员 @测试工程师 @Reviewer "');
  await click('#configure'); await rename(ctx, 'review', '校对'); await addRole(ctx, '审查员');
  await click('#exitSettings');
  const before = await evaluate('document.querySelector("#input").value');
  await mention(ctx, 'custom-3');
  const after = await evaluate('document.querySelector("#input").value');
  results.review.draft = { before, after };
  await shot('1320-r2-renamed-draft');
  expect(before === '📝 @审查员 只是文本 @校对 @测试工程师 @校对 ', 'R2-01 refresh only bound names and keep literal text');
  expect(after.startsWith(before + '@审查员') && after.endsWith(' '), 'R2-01 new role appends its own binding');
  await evaluate('document.querySelector("#input").setSelectionRange(0,0)');
  await cdp.send('Input.insertText', { text: '请处理 ' });
  await key('Enter');
  await check('document.querySelectorAll(".p-member").length===3 && ["review","qa","custom-3"].every(id=>[...document.querySelectorAll(".p-member")].some(n=>n.dataset.member===id))');
  await check('document.querySelector("[data-member=review] strong").innerText==="校对" && document.querySelector("[data-member=custom-3] strong").innerText.startsWith("审查员")');
  await shot('1320-r2-distinct-recipients');
  await click('#collapse');
  await click('#newChat'); await mention(ctx, 'review'); await mention(ctx, 'qa');
  await evaluate('document.querySelector("#input").setSelectionRange(1,3)');
  await cdp.send('Input.insertText', { text: '校对' });
  await click('#newChat'); await click('#configure'); await rename(ctx, 'review', '终审专家');
  await click('#exitSettings'); await click('.p-chat:not(.selected)');
  await check('document.querySelector("#input").value==="@校对 @测试工程师 "');
  await click('#btnSend');
  await check('document.querySelector(".p-dock .p-head strong").innerText==="测试工程师" && document.querySelector("#progress").innerText.includes("1 位")');
}

async function editedDraft(ctx) {
  const { load, click, fill, evaluate, cdp, check, key, shot } = ctx;
  await load(1320, 820);
  await click('#newChat'); await fill('#input', '@审查员 ');
  await mention(ctx, 'review');
  await evaluate('document.querySelector("#input").setSelectionRange(4,10)');
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type, key:'Backspace', code:'Backspace', windowsVirtualKeyCode:8 });
  }
  await check('document.querySelector("#input").value==="@审查员"');
  await key('Enter');
  await check('!!document.querySelector(".p-answer") && !document.querySelector("#progress,#reply")',
    'R2-01 deleting a selection next to identical text must not rebind on Enter');
  await click('#newChat'); await mention(ctx, 'review'); await mention(ctx, 'qa');
  await click('#newChat'); await click('#lang'); await click('#configure');
  await rename(ctx, 'review', 'Pi'); await addRole(ctx, 'Pi (profile)');
  await key('Escape'); await click('.p-chat:not(.selected)');
  await check('document.querySelector("#input").value==="@Pi（角色） @测试工程师 "');
  await mention(ctx, 'review'); await mention(ctx, 'custom-3');
  await check('document.querySelector("#input").value.startsWith("@Pi（角色） @测试工程师 @Pi (profile) @Pi (profile)")');
  await key('Enter');
  await check('document.querySelectorAll(".p-member").length===3 && document.querySelectorAll("[data-member=review]").length===1');
  await shot('1320-r2-hidden-draft');
}

async function existingMember(ctx) {
  const { load, click, expect, check, fill, shot, results, settle } = ctx;
  await load(1320, 820);
  await click('#progress'); await click('[data-member=review]');
  await fill('#reply', '只给原成员'); await click('#collapse');
  await mention(ctx, 'review');
  await click('#configure'); await rename(ctx, 'review', '校对'); await addRole(ctx, '审查员');
  await click('#exitSettings');
  await click('#invite'); await settle();
  const names = await labels(ctx, '[data-kind=member],[data-kind=role]');
  results.review.members = names;
  await shot('1320-r2-member-invite');
  expect(names.length === 4 && unique(names), 'I-03 previous member and new profile cannot share an invitation name');
  await click('[data-id=custom-3]'); await click('#btnSend');
  await check('document.querySelectorAll(".p-member").length===4');
  const rows = await labels(ctx, '.p-member strong');
  expect(unique(rows) && names.every(s => rows.includes(s)), 'I-03 member list uses invitation identities');
  await click('[data-member=review]');
  await check('document.querySelector("#reply").value==="只给原成员" && document.querySelector(".p-note .p-author").innerText===document.querySelector(".p-dock .p-head strong").innerText');
  await click('#parent'); await click('[data-member=custom-3]');
  await check('!document.querySelector("#reply").value && !document.querySelector(".p-note")');
  await click('#parent'); await click('#discuss');
  expect((await labels(ctx, '.p-author'))[1] === names[1], 'I-03 discussion keeps the original author');
  await click('#collapse'); await mention(ctx, 'review');
  await ctx.evaluate('document.querySelector("#input").setSelectionRange(4,4)');
  await ctx.cdp.send('Input.insertText', { text: names.at(-1).slice(names[1].length) });
  expect(await ctx.evaluate('document.querySelector("#input").value') === '@' + names.at(-1) + ' ',
    'R2-01 manual edit reproduces the new name literally');
  await ctx.key('Enter');
  await check('document.querySelectorAll(".p-answer").length===3 && !document.querySelector(".p-dock")',
    'R2-01 appending the new suffix by hand cannot target the old member or bind the new profile');
}

async function composition(ctx) {
  const { load, click, key, cdp, evaluate, check, shot } = ctx;
  await load(1320, 820);
  for (const replace of [true, false]) {
    await click('#newChat'); await mention(ctx, 'review'); await mention(ctx, 'qa');
    await evaluate('document.querySelector("#input").setSelectionRange(' + (replace ? '1,4' : '0,0') + ')');
    await cdp.send('Input.imeSetComposition', { text: replace ? '审查' : '参考', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: replace ? '审查员' : '参考 ' });
    await check('document.querySelector("#composerPopover").hidden', 'R2-01 no implicit rebind on IME commit');
    await key('Enter');
    if (replace) {
      await check('document.querySelector(".p-dock .p-head strong")?.innerText==="测试工程师" && document.querySelector("#progress").innerText.includes("1 位")');
    } else {
      await check('document.querySelectorAll(".p-member").length===2 && document.querySelector(".p-mine").innerText==="参考 @审查员 @测试工程师"',
        'R2-01 preserve both references when IME prefix ends with a space');
      await shot('1320-r2-ime-prefix');
    }
    await click('#collapse');
  }
}

async function longLabels(ctx) {
  const { load, click, key, evaluate, expect, check, shot, results, settle, resize } = ctx;
  await load(700, 600);
  await evaluate('document.documentElement.style.setProperty("--font-scale","1.2")');
  await click('#lang'); await click('#showNav'); await click('#newChat');
  await click('#showNav'); await click('#configure');
  const metrics = results.review.longLabels = [];
  const measure = async selector => {
    await settle();
    const boxes = await evaluate('Array.from(document.querySelectorAll(' + JSON.stringify(selector) +
      '),n=>({label:n.innerText, width:n.clientWidth,scroll:n.scrollWidth,height:n.clientHeight,content:n.scrollHeight}))');
    expect(boxes.length > 0, 'I-03 visible labels ' + selector);
    metrics.push({ selector, boxes });
  };
  const base = 'Interface and keyboard accessibility reviewer ';
  await addRole(ctx, base + 'A'); await addRole(ctx, base + 'B');
  await measure('.p-form-title h2,[data-role^=custom] span');
  await shot('700-r2-long-profile');
  await click('#teamPreset');
  await evaluate('document.querySelector(".p-form .settings-row:last-child").scrollIntoView()');
  await measure('.p-form .settings-row,.p-form .p-checks label');
  await shot('700-r2-long-team');
  await click('#exitSettings');
  await click('#btnModel'); await measure('.p-profile-name');
  await key('Escape');
  await click('#invite'); await measure('[data-id^=custom] .pi-text');
  await shot('700-r2-long-invite');
  await click('[data-id=custom-3]'); await mention(ctx, 'custom-4');
  await key('Enter'); await measure('.p-member strong');
  expect(same(await labels(ctx, '.p-member strong'), [base + 'A', base + 'B']), 'I-03 similar long names remain distinct');
  await shot('700-r2-long-members');
  await click('[data-member=custom-4]'); await measure('.p-dock .p-head strong');
  await check('document.querySelector("#reply").placeholder.includes("reviewer B")');
  await shot('700-r2-long-title');
  await resize(901, 600);
  await measure('.p-dock .p-head strong,#reply');
  await shot('901-r2-long-title');
  await key('Escape'); await measure('.p-member strong');
  await shot('901-r2-long-members');
  expect(metrics.every(group => group.boxes.every(b => b.width > 0 && b.height > 0 &&
    b.scroll <= b.width + 1 && b.content <= b.height + 1)), 'I-03 distinguishing suffix always readable at 120%');
}

async function searchExit(ctx, collapse) {
  const { load, click, key, focus, check, shot, cdp, resize } = ctx;
  await load(700, 600);
  await key('Tab'); await focus('#showNav', true);
  await key('Enter'); await focus('#hideNav', true);
  await key('Tab'); await key('Tab'); await focus('#newChat + button', true);
  await key('Enter'); await focus('#filter', true);
  await cdp.send('Input.imeSetComposition', { text:'模', selectionStart:1, selectionEnd:1 });
  await key('Escape'); await focus('#filter', true);
  await cdp.send('Input.insertText', { text:'模型' });
  await check('document.querySelectorAll(".p-chat").length===1');
  if (collapse) {
    await key('Tab', true); await key('Tab', true); await focus('#hideNav', true);
    await key('Space'); await focus('#showNav', true);
    await key('Escape'); await shot('700-r2-folded-escape');
    await focus('#showNav', true);
    await key('Enter'); await check('!document.querySelector("#filter") && document.querySelectorAll(".p-chat").length===5');
    await click('#newChat + button'); await resize(901, 600); await focus('#filter');
    await resize(700, 600); await focus('#showNav');
  } else {
    await key('Escape'); await shot('700-r2-search-escape');
    await focus('#newChat + button', true);
    await check('document.querySelector(".p-main").inert && document.querySelectorAll(".p-chat").length===5');
    await key('Tab'); await focus('.p-project .p-line', true);
    await key('Enter'); await focus('.p-project .p-line[aria-expanded=false]', true);
    await key('Space'); await focus('.p-project .p-line[aria-expanded=true]', true);
    await key('Escape'); await focus('#showNav', true);
    await resize(1320, 820);
    await click('#collab'); await click('.p-changes summary');
    await click('#newChat + button'); await key('Escape');
    await focus('#newChat + button', true);
    await check('!!document.querySelector(".p-dock") && !document.querySelector("#filter")');
    await check('document.querySelector(".p-changes").open', 'R2-02 search leaves expanded conversation details intact');
    await key('Enter'); await key('Tab'); await key('Space');
    await focus('.p-project .p-line[aria-expanded=false]', true);
    await check('!document.querySelector("#filter")', 'R2-02 folding the current project also clears its search');
    await click('#hideNav'); await focus('#showNav');
    await key('Enter'); await focus('#hideNav', true);
    await check('document.querySelector(".p-changes").open', 'R2-02 toggling projects keeps the conversation mounted');
  }
}

// Cases own separate page loads so one failing scenario cannot hide the others.
async function review(context) {
  const { results } = context;
  results.review = { failures: [] };
  const cases = [
    ['zh', () => collision(context, 'zh')], ['en', () => collision(context, 'en')],
    ['draft', () => draft(context)], ['edited', () => editedDraft(context)], ['composition', () => composition(context)],
    ['member', () => existingMember(context)],
    ['long', () => longLabels(context)], ['open', () => searchExit(context, false)], ['folded', () => searchExit(context, true)],
  ];
  for (const [name, run] of cases) {
    try { await run(); }
    catch (error) {
      console.error(name, error.stack);
      results.review.failures.push({ name, message: error.message });
    }
  }
  if (results.review.failures.length) throw Error('Review regressions: ' + results.review.failures.map(f => f.name).join(', '));
}
module.exports = { review };
