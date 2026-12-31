'use strict';

async function references({ load, click, key, fill, check, evaluate, cdp, shot, focus }) {
  await load(1320, 820);
  const invite = async id => { await click('#invite'); await click('[data-kind=role][data-id=' + id + ']'); };
  const insert = text => cdp.send('Input.insertText', { text });
  const remove = async () => {
    for (const type of ['keyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    }
  };
  await click('#newChat');
  await invite('ui');
  await click('#lang');
  await invite('ui');
  await check('document.querySelector("#input").value === "@前端工程师 @Frontend engineer "');
  await click('#btnSend');
  await check('document.querySelector("#progress").innerText.includes("1 collaborator") && !!document.querySelector("#reply")');
  await fill('#reply', 'UI only');
  await click('#parent');
  await check('document.querySelectorAll(".p-member").length === 1 && !document.querySelector("#discuss")');
  await invite('qa');
  await click('#btnSend');
  await check('document.querySelector("#reply").value === ""');
  await fill('#reply', 'QA only');
  await click('#parent'); await click('#discuss');
  await fill('#reply', 'Board only');
  await fill('#input', 'Main only');
  await click('#lang');
  await check('document.querySelector("#reply").value === "Board only" && document.querySelector("#input").value === "Main only"');
  await click('#parent'); await click('[data-member=qa]');
  await check('document.querySelector("#reply").value === "QA only"');
  await click('#parent'); await click('[data-member=ui]');
  await check('document.querySelector("#reply").value === "UI only"');
  await shot('1320-isolated-drafts');
  await click('#collapse'); await click('#newChat');
  await check('!document.querySelector("#input").value && !document.querySelector("#progress")');
  await click('.p-chat:not(.selected)');
  await check('document.querySelector("#input").value === "Main only"');
  await click('#progress'); await click('[data-member=ui]');
  await check('document.querySelector("#reply").value === "UI only"');
  await click('#collapse');

  // Edit only the occurrence issued by the menu. An earlier literal has the
  // same spelling and is intentionally left in the draft in all three cases.
  for (const edit of ['delete', 'suffix', 'overwrite', 'prefix']) {
    await click('#newChat');
    await fill('#input', '@前端工程师 只是举例，实际请 ');
    await invite('ui');
    await focus('#input');
    const locate = range => evaluate('(() => { const n=document.querySelector("#input"), p=n.value.lastIndexOf("@"); n.setSelectionRange(' + range + '); })()');
    if (edit === 'delete') {
      await locate('p,n.value.length'); await remove();
    } else if (edit === 'suffix') {
      await locate('n.value.length-1,n.value.length-1'); await insert('甲');
    } else if (edit === 'overwrite') {
      await fill('#input', '@前端工程师 只是举例，实际请 @前端工程师 重写');
    } else {
      await locate('0,0'); await insert('补充说明： ');
    }
    await check('document.querySelector("#input").value.includes("@前端工程师")');
    await click('#btnSend');
    if (edit === 'prefix') {
      await check('document.querySelector(".p-dock .p-mine").innerText.startsWith("补充说明") && !!document.querySelector("#reply")');
      await click('#parent');
      await check('document.querySelectorAll(".p-member").length === 1 && !!document.querySelector("[data-member=ui]")');
      await click('#collapse');
    } else {
      await check('!document.querySelector(".p-dock,#progress") && !!document.querySelector(".p-answer")', 'Unbound mention stays text after ' + edit);
    }
  }
  await click('#newChat'); await fill('#input', '@');
  await check('[...document.querySelectorAll("#composerPopover button")].every(n=>["role","file"].includes(n.dataset.kind))');
  await fill('#input', '@团队');
  await check('document.querySelector("#composerPopover").hidden');
  await key('Enter');
  await check('!document.querySelector(".p-dock,#progress")');
}

async function history({ load, click, fill, key, check, shot, focus, resize, visible }) {
  await load(1320, 820);
  await click('#progress'); await click('[data-member=review]');
  const question = '如果同一个模型能由两个 Agent 使用，窄窗里也需要保留图标来区分吗？';
  const english = 'Should we keep the agent icon when two agents use the same model on a narrow screen?';
  const original = text => check('document.querySelector(".p-note > div").innerText === ' + JSON.stringify(text));
  await original(question);
  await fill('#reply', '是，请保留。'); await key('Enter');
  await original(question);
  await check('document.querySelector(".p-notes .p-mine").innerText === "是，请保留。" && document.querySelector(".p-meta").innerText.includes("进行中")');
  await click('#lang'); await original(english);
  await check('document.querySelector(".p-notes .p-mine").innerText === "是，请保留。"');
  await shot('1320-question-after-reply-en');
  await click('#lang'); await original(question);
  await click('#collapse');
  await click('#invite'); await click('[data-kind=member][data-id=review]'); await click('#btnSend');
  await original(question);
  await check('document.querySelectorAll(".p-notes .p-mine").length === 2');
  await fill('#reply', '保留这条草稿');
  await resize(901, 600); await visible('#btnModel');
  await resize(900, 600); await focus('#reply');
  await check('document.querySelector(".p-main").inert && document.querySelector("#reply").value === "保留这条草稿"');
  await shot('900-overlay-reply');
  await key('Escape'); await focus('[data-member=review]', true);
  await key('Escape'); await focus('#input', true);
  await resize(700, 600);
  await fill('#input', '主输入草稿');
  for (const entry of [null, '[data-member=review]', '#discuss']) {
    await click('#collab');
    if (entry) await click(entry);
    await check('document.querySelector(".p-main").inert && !document.querySelector(".p-nav")');
    await key('Tab'); await check('!!document.activeElement.closest(".p-dock")');
    await click('#collapse'); await focus('#input');
    await check('!document.querySelector(".p-main").inert && document.querySelector("#input").value === "主输入草稿"');
    await visible('#btnModel'); await visible('#btnSend');
  }
  await click('#collab'); await click('[data-member=review]');
  await check('document.querySelector("#reply").value === "保留这条草稿"');
  await original(question);
}

async function sidebarKeyboard({ load, key, check, focus, shot, evaluate }) {
  await load(700, 600);
  await check('!!document.querySelector("#showNav")');
  await evaluate('document.querySelector("#showNav").focus()');
  await focus('#showNav');
  await key('Enter'); await focus('#hideNav', true);
  await check('!!document.querySelector("#hideNav") && !document.querySelector("#showNav")');
  await key('Enter'); await focus('#showNav', true);
  await check('!!document.querySelector("#showNav") && !document.querySelector("#hideNav")');
  await key('Enter'); await focus('#hideNav', true); await shot('700-sidebar-keyboard-open');
  await key('Enter'); await focus('#showNav', true); await shot('700-sidebar-keyboard-closed');
}

async function sameRouteAndNull({ load, click, fill, check, shot }) {
  await load(1320, 820); await click('#newChat');
  await fill('#input', 'First same-agent turn'); await click('#btnSend');
  await fill('#input', 'Second same-agent turn'); await click('#btnSend');
  await check('!document.body.innerText.includes("false") && !document.body.innerText.includes("null")');
  await check('document.querySelectorAll(".p-answer").length === 2 && document.querySelectorAll(".p-transfer").length === 0');
  await click('#configure'); await click('#addRole'); await fill('#roleName', 'Gemini role');
  await fill('.p-form textarea', 'No reasoning role');
  await click('.ds-picker-trigger[aria-label^="模型"]'); await click('.ds-picker-menu .ds-picker-option:last-child');
  await check('!document.querySelector("#effortSetting") && !document.body.innerText.includes("null")');
  await click('#saveRole'); await click('#exitSettings');
  await check('!document.body.innerText.includes("false") && !document.body.innerText.includes("null")');
  await shot('1320-same-agent-no-null');
}

async function modelKeys({ load, click, fill, key, focus, check, shot, settle }) {
  await load(1320, 820);
  await click('#btnModel'); await focus('.ui3-model-search');
  await key('ArrowDown'); await focus('.choice.chosen', true);
  await key('ArrowLeft'); await focus('[data-agent=pi]', true);
  await key('ArrowDown'); await key('ArrowRight'); await focus('.choice', true);
  await check('document.querySelector(".model-rail .on").dataset.agent==="codex" && document.activeElement.title.startsWith("Codex")');
  await key('End'); await key('ArrowLeft'); await focus('[data-agent=codex]', true);
  await key('End'); await key('ArrowRight');
  await check('document.activeElement.title.startsWith("Claude Code") && document.querySelectorAll(".choice").length===2');
  await key('ArrowLeft'); await focus('[data-agent=claude]', true);
  await fill('.ui3-model-search', 'gpt');
  await check('document.querySelectorAll(".choice").length===4 && [...document.querySelectorAll(".choice small")].every(n=>{const parts=n.textContent.split(" · ");return parts.length===new Set(parts).size})');
  await check('new Set([...document.querySelectorAll(".choice")].filter(n=>n.textContent.startsWith("GPT-5.5")).map(n=>n.querySelector("small").innerText)).size===3');
  await shot('1320-search-sources');
  await key('ArrowDown'); await key('ArrowLeft'); await focus('[data-agent=claude]', true);
  await key('ArrowRight');
  await check('document.activeElement.title.startsWith("Claude Code") && !document.querySelector(".ui3-model-search").value');
  await key('Escape'); await focus('#btnModel', true);
  await key('Enter'); await settle(); await key('Tab', true); await focus('#btnModel', true);
  await check('document.querySelector("#composerPopover").hidden');
  await click('#btnModel'); await settle();
  await click('#input'); await focus('#input');
  await check('document.querySelector("#composerPopover").hidden');
  await click('#btnModel'); await settle();
  await click('.pick-row:nth-child(3) .bookmark');
  await focus('.pick-row:nth-child(3) .bookmark.saved');
  await check('!document.querySelector(".pick-row:nth-child(2) .bookmark.saved")');
  await click('[data-agent=favorites]');
  await check('document.querySelectorAll(".choice").length===3 && !!document.querySelector(".choice[title*=Magpie]") && !document.querySelector(".choice[title^=Pi][title*=OpenAI]")');
  await click('.choice[title*=Magpie]'); await focus('#btnModel');
  await check('document.querySelector("#btnModel").title === "Pi · GPT-5.5 · Magpie"');
  await click('#btnModel'); await settle();
  await check('document.querySelector(".choice.chosen").title.includes("Magpie") && document.querySelectorAll(".choice.chosen").length===1');
  await click('.choice[title*=Gemini]'); await focus('#btnModel');
  await check('!document.querySelector("#btnThink") && document.querySelector("#btnModel").innerText==="Gemini Pro"');
  await shot('1320-no-reasoning');
}

async function profiles({ load, click, fill, key, focus, check, shot, settle }) {
  await load(1320, 820);
  await click('#newChat'); await click('#configure'); await click('#addRole');
  await fill('#roleName', 'Reviewer'); await fill('.p-form textarea', '撰写说明'); await click('#saveRole');
  await check('document.querySelector("[role=status]").innerText==="名称已存在"');
  await fill('#roleName', 'Codex');
  const model = '.ds-picker-trigger[aria-label^="模型"]';
  const choose = async position => {
    await click(model); await settle(); await key(position); await key('Enter'); await settle();
  };
  await choose('End');
  await check('document.querySelectorAll(".p-form .ds-picker-trigger").length===2 && !document.querySelector("#effortSetting") && !document.querySelector(".p-form").innerText.includes("推理强度")');
  await shot('1320-profile-no-reasoning');
  await choose('Home');
  await check('!!document.querySelector("#effortSetting .ds-picker-trigger")');
  await choose('End'); await click('#saveRole');
  await check('document.querySelector("[role=status]").innerText.includes("已保存")');
  await click('#exitSettings'); await click('#btnModel'); await settle();
  const profile = '[data-agent^=custom]';
  await check('document.querySelector("[data-agent=codex]").title==="Codex" && document.querySelector(".p-profile-name").innerText.includes("角色")');
  await fill('.ui3-model-search', 'codex');
  await check('document.querySelectorAll(".choice").length===4 && !!document.querySelector(".choice[title*=角色]")');
  await shot('1320-profile-collision');
  await click(profile); await click('.bookmark');
  await click('.choice'); await focus('#btnModel');
  await check('document.querySelector("#btnModel").getAttribute("aria-label").includes("Codex（角色） · Pi · Gemini Pro") && !!document.querySelector("#btnModel [data-icon=spark]") && !document.querySelector("#btnThink")');
  await click('#lang');
  await check('document.querySelector("#btnModel").title.startsWith("Codex (profile)") && document.querySelector("#btnModel").innerText==="Gemini Pro"');
  await click('#configure'); await click('[data-role^=custom]'); await click('.p-pin input');
  await click('#saveRole'); await click('#exitSettings'); await click('#btnModel'); await settle();
  await check('!!document.querySelector("[data-agent^=custom].on") && !!document.querySelector(".choice.chosen") && !!document.querySelector(".bookmark.saved") && !document.querySelector(".model-menu-empty")');
  await shot('1320-unpinned-current');
  await click('[data-agent=pi]'); await click('.choice');
  await click('#btnModel'); await settle();
  await check('!document.querySelector("[data-agent^=custom]")');
  await click('[data-agent=favorites]');
  await check('document.querySelectorAll(".choice").length===3 && !!document.querySelector(".choice[title*=profile]")');
  await click('.pick-row:last-child .bookmark'); await key('Enter'); await key('Enter');
  await check('!!document.querySelector(".model-menu-empty") && !document.querySelector(".choice")');
  await focus('.ui3-model-search');
  await shot('1320-empty-favorites');
  await key('Escape'); await focus('#btnModel', true);
}

async function ime({ load, cdp, click, check, key, focus, results, shot, evaluate }) {
  await load(700, 600);
  const compose = text => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  const commit = text => cdp.send('Input.insertText', { text });
  await evaluate('window.imeEvents=[]; for(const name of ["compositionstart","compositionend","keydown"]) document.addEventListener(name,e=>imeEvents.push({type:e.type,composing:e.isComposing,key:e.key}),true)');
  await click('#btnModel'); await focus('.ui3-model-search');
  await compose('拼'); await key('ArrowDown'); await key('Escape');
  await check('document.activeElement.matches(".ui3-model-search") && document.activeElement.value==="拼" && document.activeElement.selectionStart===1 && document.querySelectorAll(".choice").length===6');
  await commit('gpt');
  await check('document.activeElement.matches(".ui3-model-search") && document.activeElement.value==="gpt" && document.querySelectorAll(".choice").length===4');
  await key('Escape'); await focus('#btnModel', true);
  await click('#input'); await commit('@'); await compose('审');
  await check('document.querySelector("#composerPopover").hidden && document.activeElement.id==="input"');
  await commit('审查');
  await check('document.querySelectorAll("#composerPopover button").length===1 && !!document.querySelector("[data-kind=member][data-id=review]")');
  await key('ArrowDown'); await focus('[data-kind=member]', true);
  await key('Enter'); await focus('#input');
  await check('document.querySelector("#input").value==="@审查员 "');
  await key('Enter'); await click('#reply');
  await compose('保');
  await cdp.send('Input.dispatchKeyEvent', { type:'rawKeyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
  await cdp.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
  await key('Escape');
  await check('document.activeElement.id==="reply" && document.querySelectorAll(".p-notes .p-mine").length===1');
  await commit('保留');
  await check('document.querySelector("#reply").value==="保留"');
  results.ime = await evaluate('imeEvents');
  await check('imeEvents.filter(e=>e.type==="compositionend").length===3 && imeEvents.some(e=>e.composing && e.key==="Enter")');
  await shot('700-ime-committed');
}

async function interactions(context) {
  for (const test of [references, history, sidebarKeyboard, sameRouteAndNull, modelKeys, profiles, ime]) {
    console.log(test.name);
    await test(context);
  }
}
module.exports = { interactions };
