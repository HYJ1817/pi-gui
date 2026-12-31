'use strict';

const { contrast } = require('./verify-contrast.cjs');

async function fonts({ cdp, results, expect }) {
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  results.fonts = {};
  for (const selector of ['.p-mine', '.p-plus']) {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    results.fonts[selector] = fonts;
  }
  for (const family of ['Allo', 'MiSans', 'OpenMono']) {
    const faces = results.fonts[family === 'OpenMono' ? '.p-plus' : '.p-mine'];
    expect(faces.some(f => (f.familyName + f.postScriptName).includes(family) && f.isCustomFont && f.glyphCount > 0),
      'Rendered font ' + family + ' ' + JSON.stringify(faces));
  }
}

async function themes(ctx) {
  const { load, click, hover, press, release, key, check, fill, focus, shot, settle } = ctx;
  for (const theme of ['light', 'dark']) {
    await load(1320, 820);
    if (theme === 'dark') await click('#theme');
    await click('.p-changes summary');
    await shot('1320-' + theme + '-changes');
    if (theme === 'light') await fonts(ctx);
    await contrast(ctx, 'expanded', '.p-plus', '.p-minus', '.p-details summary', '#progress .muted', '#input');
    await click('#btnModel');
    await contrast(ctx, 'search', '.ui3-model-search', '.p-choice-text small');
    await hover('.pick-row:nth-child(2) .choice');
    await contrast(ctx, 'model-hover', '.pick-row:nth-child(2) small');
    await fill('.ui3-model-search', 'no-match');
    await contrast(ctx, 'empty', '.model-menu-empty');
    await key('Escape');
    await click('#collab');
    await contrast(ctx, 'members', '.p-members .p-caption', '.p-members .p-caption span', '.p-member .muted');
    await key('Tab'); await focus('[data-member=review]', true);
    await contrast(ctx, 'member-focus', '[data-member=review] .muted');
    await hover('[data-member=review]');
    await contrast(ctx, 'member-hover', '[data-member=review] .muted');
    const position = await press('[data-member=review]');
    await check('document.querySelector("[data-member=review]").matches(":active")');
    await contrast(ctx, 'member-pressed', '[data-member=review] .muted');
    await release(position);
    await contrast(ctx, 'question', '.p-meta', '#reply');
    await fill('#reply', '保留图标'); await key('Enter');
    await contrast(ctx, 'replied', '.p-meta', '#reply', '.p-foot .p-line');
    await click('.p-dock .p-foot .p-line');
    await contrast(ctx, 'stopped', '.p-meta', '#reply');
    await click('#parent'); await click('#discuss');
    await contrast(ctx, 'discussion', '#reply');
    await click('#collapse');
    await click('#newChat + button');
    await contrast(ctx, 'chat-filter', '#filter');
    await key('Escape');
    await click('#configure'); await click('#addRole'); await click('#saveRole');
    await contrast(ctx, 'validation', '#roleName', '.p-form textarea', '.p-form [role=status]');
    await fill('#roleName', 'Technical writer'); await fill('.p-form textarea', 'Check labels.');
    await click('#saveRole'); await settle();
    await contrast(ctx, 'saved', '.p-form [role=status]');
  }
}

async function layout({ evaluate, results, expect, settle }, name, selector) {
  await settle();
  const boxes = await evaluate('Array.from(document.querySelectorAll(' + JSON.stringify(selector) + '), n => {' +
    'const r=n.getBoundingClientRect();return { id:n.id || n.className, rect:r.toJSON(), size:getComputedStyle(n).fontSize,' +
    'hit:n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)), scroll:n.scrollWidth, width:n.clientWidth,' +
    'height:n.clientHeight, content:n.scrollHeight };})');
  results.layout.push({ name, selector, boxes });
  expect(boxes.length && boxes.every(b => b.hit && b.width > 0 && b.scroll <= b.width + 1 && b.content <= b.height + 1),
    'Layout and hit test ' + name + ' ' + selector);
}

async function scaling(ctx) {
  const { cdp, load, click, check, evaluate, key, focus, shot, fill, visible, settle } = ctx;
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  for (const width of [1320, 700, 901]) {
    for (const theme of ['light', 'dark']) {
      await load(width, width === 1320 ? 820 : 600);
      await evaluate('document.documentElement.style.setProperty("--font-scale","1.2")');
      if (theme === 'dark') await click('#theme');
      await click('#lang');
      const name = width + '-' + theme + '-120';
      await check('matchMedia("(prefers-reduced-motion: reduce)").matches && getComputedStyle(document.querySelector("#input")).fontSize==="16.8px"');
      if (width === 901) await click('#collab');
      await click('#btnModel');
      await check('document.querySelector("#composerPopover").getAnimations({subtree:true}).every(a=>a.effect.getTiming().duration===0)');
      await layout(ctx, name, '.model-rail-name,.p-choice-text .cut,.bookmark.saved,.p-choice-text small');
      await check('document.querySelector("[data-agent=claude] span").innerText==="Claude Code"');
      await shot(name + '-menu');
      await key('ArrowDown'); await focus('.choice.chosen', true);
      await key('Escape');
      await check('!document.querySelector("[data-motion-exit-copy]") && document.querySelector("#composerPopover").hidden');
      await focus('#btnModel', true);
      await click('#btnModel'); await click('.choice[title*=DeepSeek]');
      await click('#btnThink'); await key('Home'); await key('Enter');
      await check('document.querySelector("#btnThink").innerText==="Medium"');
      await fill('#input', 'Check the long model label');
      await layout(ctx, name, '#btnModel,#btnModel span,#btnThink,#invite,#btnSend');
      await check('document.querySelector("#btnModel").getBoundingClientRect().right<=document.querySelector("#btnThink").getBoundingClientRect().left && document.querySelector("#btnThink").getBoundingClientRect().right<document.querySelector("#btnSend").getBoundingClientRect().left');
      if (width !== 901) await click('#collab');
      await layout(ctx, name, '.p-member .cut,#collapse,#discuss');
      if (width !== 700) {
        await layout(ctx, name, '#configure,.p-bottom small');
        await check('document.querySelector("#configure").getBoundingClientRect().right < document.querySelector(".p-bottom small").getBoundingClientRect().left');
      }
      await shot(name + '-list');
      await click('[data-member=review]');
      await visible('#reply'); await visible('#collapse');
      if (width === 700) await shot(name + '-question');
      await click('#collapse'); await focus(width === 700 ? '#input' : '#collab');
      if (width === 700) {
        await click('#showNav'); await click('#configure');
        await click('.ds-picker-trigger[aria-label^="Model"]'); await settle();
        await focus('.ds-picker-option.is-selected');
        await shot(name + '-settings');
        await key('Escape'); await focus('.ds-picker-trigger[aria-label^="Model"]', true);
        await key('Enter'); await key('Tab'); await focus('#effortSetting .ds-picker-trigger', true);
        await click('#teamPreset'); await shot(name + '-team');
        await click('#exitSettings');
        await check('document.querySelector("#input").value==="Check the long model label"');
      }
    }
  }
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
  // 700 x 600 physical pixels, browser-zoom equivalent. Separate from the
  // application font-scale setting and from native Windows display scaling.
  await load(700, 600);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 583, height: 500, deviceScaleFactor: 1.2, mobile: false });
  await click('#lang'); await click('#btnModel');
  await shot('583-zoom-equivalent-menu');
  await layout(ctx, '583-zoom-equivalent', '.model-rail-name,.p-choice-text .cut');
  await key('Escape'); await click('#collab'); await click('[data-member=review]');
  await shot('583-zoom-equivalent-member');
  await key('Escape'); await key('Escape'); await focus('#input', true);
}

async function visuals(context) {
  console.log('contrast');
  await themes(context);
  console.log('scale and reduced motion');
  await scaling(context);
}

module.exports = { visuals };
