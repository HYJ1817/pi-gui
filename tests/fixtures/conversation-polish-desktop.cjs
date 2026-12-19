'use strict';
/* Normal-sandbox production Electron + Pi, isolated profiles, loopback only. */
module.exports = async ({ win, read, api, until, click, key, shot, requireCheck: check,
  report, appReady, sendText, ready, awaitSelected, newOrdinary, focus, projects, hasOutput, sleep, dropAttachments, control }) => {
  const root = '#runtimeView .runtime-conversation';
  const output = `${root} .rtc-output`;
  const picker = '#composerPopover.model-menu';
  const textarea = `${root} .rtc-composer textarea`;
  const marker = `${root} .cn-marker`;
  const readyImage = `${root} .rtc-message-image[data-image-state="ready"] img`;
  const line = `${root} .rtc-assistant-text .md-file-link`;
  let selectedId;
  const current = async () => (await api()).items.find(item => item.conversationId === selectedId);
  const cdpKey = async (key, windowsVirtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode });
  };
  const dismissNotices = async () => {
    const toast = '.ui4-feedback-toast:not(.ui4-feedback-toast-leaving)';
    for (let i = 0; i < 6 && await read(`!!document.querySelector('${toast} .ui4-feedback-toast-close')`); i++) {
      await click(`${toast} .ui4-feedback-toast-close`);
      await sleep(220);
    }
    await until(() => read(`!document.querySelector('.ui4-feedback-toast')`), 'notices_dismissed', 8000);
  };
  await appReady();
  const item = await newOrdinary(projects[1]);
  selectedId = item.conversationId;
  await until(async () => { const draft = await current(); return draft?.provisional === true && !draft.owner; }, 'new_draft');
  await until(() => read(`document.querySelector('${root} .model-chip-badge')?.textContent==='medium'`), 'read_draft_defaults');
  await dismissNotices();
  await read(`(()=>{window.__polishPickerEvents=[];for(const type of ['click','focusin','resize','scroll','blur','pi-gui:popover-close'])window.addEventListener(type,e=>{const t=e.target;window.__polishPickerEvents.push([e.type,t?.id||t?.className||'',document.querySelector('#composerPopover').hidden,window.scrollY]);if(window.__polishPickerEvents.length>25)window.__polishPickerEvents.shift();},true);})()`);
  const formats = [['dark', 1320, 820], ['light', 1320, 820], ['dark', 700, 600], ['light', 700, 600]];
  for (const [theme, width, height] of formats) {
    win.setContentSize(width, height);
    await read(`import('/theme.js').then(m=>m.setThemePreference(${JSON.stringify(theme)}))`);
    await sleep(150);
    await dismissNotices();
    await click(`${root} .rtc-model-trigger`);
    await sleep(250);
    const menuProbe = await read(`(()=>{const b=document.querySelector('${root} .rtc-model-trigger');const p=document.querySelector('#composerPopover');
      const r=b.getBoundingClientRect();return {disabled:b.disabled,expanded:b.getAttribute('aria-expanded'),hidden:p.hidden,levels:[...p.querySelectorAll('[data-level]')].map(e=>e.dataset.level),target:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.className,focus:document.activeElement?.className};})()`);
    (report.facts.pickerProbes ||= []).push(menuProbe);
    if (menuProbe.hidden) {
      await read(`document.querySelector('${root} .rtc-model-trigger').focus({preventScroll:true})`);
      await cdpKey('Enter', 13);
    }
    try { await until(() => read(`!!document.querySelector('${picker}:not([hidden]) [data-level="medium"]:enabled')`), 'preview_notch', 6000); }
    catch (error) { report.facts.pickerEvents = await read('window.__polishPickerEvents'); throw error; }
    const geometry = await read(`(()=>{const r=document.querySelector('${picker}').getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight};})()`);
    check(geometry.x >= 0 && geometry.y >= 0 && geometry.right <= geometry.width + 1 && geometry.bottom <= geometry.height + 1,
      `${theme} ${width}: original draft notch remains in viewport`, geometry);
    await shot(`draft-thinking-${theme}-${width}`, width, height, theme, { preserveWindow: true });
    if (theme === 'light' && width === 700) {
      await click(`${picker} [data-level="high"]`);
      await until(() => read(`document.querySelector('${picker} [data-level="high"]').getAttribute('aria-checked')==='true'`), 'preview_choice');
      check(!(await current()).owner, 'choosing high before send starts no Runtime');
    }
    await cdpKey('Escape', 27);
    await until(() => read(`document.querySelector('#composerPopover').hidden`), 'picker_dismissed', 6000);
  }

  win.setContentSize(1320, 820);
  await read(`import('/theme.js').then(m=>m.setThemePreference('dark'))`);
  await dropAttachments(['preview-fixture.png', '第二张.png']);
  const tray = await read(`(()=>{const box=document.querySelector('${root} .rtc-attachment-tray');
    const children=[...box.querySelectorAll('.att-media')].map(e=>e.getBoundingClientRect().toJSON());
    return {display:getComputedStyle(box).display,children,resize:getComputedStyle(document.querySelector('${textarea}')).resize};})()`);
  check(tray.display === 'flex' && tray.children.length === 2 && Math.abs(tray.children[0].y - tray.children[1].y) < 2
    && tray.children[0].x < tray.children[1].x && tray.resize === 'none', 'two draft images share a row and there is no native resize grip', tray);
  await shot('draft-attachments');
  await sendText('UNIFIED_ONCE_FILELINK');
  const owner = await ready(selectedId);
  await until(() => hasOutput('FILELINK_DONE'), 'live_reply');
  await until(async () => (await current())?.activity === 'idle', 'live_settled');
  const native = await api({ action: 'read', owner, command: { type: 'get_state' } });
  check(native.data?.thinkingLevel === 'high', 'first prompt used the selected native high level');
  await until(() => read(`[...document.querySelectorAll('${readyImage}')].filter(e=>e.naturalWidth===128).length===2`), 'two_native_image_previews', 20000);
  check(await read(`!/(已作为图像内容提供|附件暂不可恢复)/.test(document.querySelector('${output}').innerText)`),
    'attachment instructions stay out of displayed user text');
  check(await read(`getComputedStyle(document.querySelector('${line}')).color!==getComputedStyle(document.querySelector('${root} .rtc-assistant-text')).color`), 'file ink differs from answer text');
  await shot('sent-images-and-file-link');
  await click(`${root} .rtc-message-image`);
  await until(() => read(`document.querySelector('#rightPane .fp-image-content')?.naturalWidth===650`), 'full_native_bytes_open');
  await shot('sent-image-original');

  const cdp = win.webContents.debugger;
  const point = await read(`(()=>{const e=document.querySelector('${line}');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await until(() => read(`document.querySelector('.file-link-tip:not([hidden])')?.textContent.includes('seed.txt')`), 'file_path_tooltip');
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'right', clickCount: 1 });
  await until(() => read(`document.querySelector('#actionMenu:not([hidden])')?.textContent.includes('复制完整路径')`), 'file_menu');
  check(await read(`document.querySelector('#actionMenu').textContent.includes('在文件管理器中显示')`), 'right click exposes copy path and reveal');
  await shot('file-link-context-menu');
  await cdpKey('Escape', 27);
  await click(line);
  await until(() => read(`document.querySelector('#rightPane')?.textContent.includes('SYNTHETIC_UNIFIED_INPUT')`), 'source_file_preview');
  await shot('file-link-preview');

  for (const label of ['NAV1', 'NAV2']) {
    await sendText(`UNIFIED_ONCE_${label} ${'a longer offline prompt to provide an actual scroll range · '.repeat(55)}`);
    await until(() => hasOutput(label + '_DONE'), 'nav_answer_' + label);
    await until(async () => (await current())?.activity === 'idle', 'nav_settled_' + label);
  }
  await until(() => read(`document.querySelectorAll('${marker}').length>=3`), 'runtime_nav_markers');
  const overMarker = await read(`(()=>{
    const m=document.querySelector('${marker}'),r=m.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    return {x,y,hit:m.contains(document.elementFromPoint(x,y)),top:document.querySelector('${output}').scrollTop};
  })()`);
  check(overMarker.hit && overMarker.top > 120, 'real wheel gesture starts over the first question marker', overMarker);
  await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x:overMarker.x, y:overMarker.y, deltaX:0, deltaY:-96 });
  await sleep(400);
  const afterWheel = await read(`document.querySelector('${output}').scrollTop`);
  check(afterWheel < overMarker.top - 45, 'wheel over a compact question rail scrolls the transcript', {before:overMarker.top, afterWheel});
  await click(marker);
  await until(() => read(`document.querySelector('${output}').scrollTop<60`), 'runtime_nav_reached_first_input');
  check(await read(`!!document.querySelector('${marker}[aria-current=true]')`), 'Runtime user rail tracks its own scroller');
  await shot('runtime-navigation');

  await sendText('UNIFIED_HOLD_POLISH');
  await until(() => read(`!!document.querySelector('${output} .thinking-float-text[data-tf-active="true"]')`), 'native_thinking_started');
  await click(marker);
  await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 50, y: 100 });
  const frames = [];
  for (let i = 0; i < 5; i++) {
    await sleep(110);
    frames.push(await read(`(()=>{const b=document.querySelector('${root} .scroll-bottom');
      const dot=b.querySelector('.thinking-dots>span');const glyph=document.querySelector('${output} [data-tf-active="true"] .thinking-float-ch');
      return {at:performance.now(),dots:b.dataset.running,visible:b.classList.contains('is-visible'),dot:getComputedStyle(dot).transform,
        glyph:glyph&&getComputedStyle(glyph).top,answerActions:document.querySelectorAll('${root} [data-role="assistant"] .message-actions').length};})()`));
  }
  report.facts.motionFrames = frames;
  check(frames.every(frame => frame.visible && frame.dots === 'true') && new Set(frames.map(frame => frame.dot)).size > 1
    && new Set(frames.map(frame => frame.glyph)).size > 1, 'real thinking emits moving dot and text frames', frames);
  await shot('thinking-dots-while-reading');
  await cdp.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check(await read(`!document.querySelector('${root} [data-tf-active="true"] .thinking-float-ch').getAnimations().length`), 'reduced motion disables glyph animation');
  await cdp.sendCommand('Emulation.setEmulatedMedia', { features: [] });
  await control('/control/release/POLISH');
  await until(async () => (await current())?.activity === 'idle', 'hold_settled');
  check(await read(`document.querySelector('${root} .scroll-bottom').dataset.running==='false'`), 'end of thinking restores the arrow');

  const first = selectedId;
  const another = await newOrdinary(projects[0]);
  check(another.conversationId !== first && await awaitSelected() === another.conversationId && !await read(`!!document.querySelector('${root} .rtc-message-image')`), 'switching sessions removes previous image nodes');
  await api({ action: 'close', owner });
  await focus(first);
  await until(() => read(`[...document.querySelectorAll('${readyImage}')].some(e=>e.naturalWidth===128)`), 'history_native_image', 20000);
  check(await hasOutput('UNIFIED_ONCE_FILELINK'), 'reopening from history restores the correct original message image');
  await shot('history-image-restored');
};
