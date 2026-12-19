'use strict';

// The same isolated Pi read and Markdown answer as the T3 comparison.
// Use the visible Appearance controls, including when switching back from English.
module.exports = async function comparison(t) {
  const { win, report, save, check, shot, until, click, key, read, visible, newChat, send,
    selected, settled, outputHas, sleep, journal, interceptRuntime, api, facts, inputValue } = t;
  const head = '#runtimeView .execution-activity-group > .execution-head';
  const root = '#runtimeView .rtc-output';
  const settings = async (language, scale) => {
    win.setContentSize(1320, 820);
    await click('#navGlobalMore');
    await click('#navAppearance');
    await click('.appearance-size-row button[data-value="' + scale + '"]');
    const previous = language === 'en' ? 'zh-CN' : 'en';
    await click('.appearance-conversation-card .ds-picker-trigger[data-value="' + previous + '"]');
    await click('.ds-picker-option[data-value="' + language + '"]');
    await until(() => read(`document.documentElement.lang === '${language}'`), 'language ' + language);
    await click('#settingsReturn');
    await until(() => visible(head), 'return to same work group');
    if (!report.baseline) check(await read("document.activeElement?.matches('#runtimeView .rtc-composer textarea')"),
      'settings restore the ' + language + ' composer focus');
  };
  const isOpen = () => read(`document.querySelector('${head}')?.getAttribute('aria-expanded') === 'true'`);
  const metrics = report.layouts = [];
  async function inspect(name, width, theme, english = false) {
    const height = width === 700 ? 600 : 820;
    win.setContentSize(width, height);
    await sleep(160);
    const native = await read('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
    // At 150% Windows can round the minimum window up to 701x602. Exercise
    // the exact CSS breakpoint too, without changing the display's DPR.
    const override = native.width !== width || native.height !== height;
    if (override) await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
      { width, height, deviceScaleFactor: native.dpr, mobile: false });
    await shot(name, width, height, theme);
    const item = await read(`(()=>{
      const h=document.querySelector('${head}'), o=document.querySelector('${root}'),
        title=h.querySelector('.execution-head-title'), summary=h.querySelector('.execution-activity-summary'),
        arrow=h.querySelector('.execution-chevron'), box=node=>node.getBoundingClientRect();
      const pixel=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
      const luminance=color=>{
        pixel.fillStyle=color; pixel.fillRect(0,0,1,1);
        const [r,g,b]=[...pixel.getImageData(0,0,1,1).data].slice(0,3).map(c=>c/255)
          .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      };
      const bg=luminance(getComputedStyle(o).getPropertyValue('--ds-bg-primary').trim());
      const contrast=node=>{
        const ink=luminance(getComputedStyle(node).color);
        return (Math.max(bg,ink)+.05)/(Math.min(bg,ink)+.05);
      };
      const rail=document.querySelector('#runtimeView .rtc-convo-nav'), mark=rail.querySelector('.cn-marker');
      return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,language:document.documentElement.lang,
        titleContrast:contrast(title),summaryContrast:contrast(summary),answerContrast:contrast(o.querySelector('li')),
        scrollable:o.scrollHeight>o.clientHeight+1,markerVisible:!!mark?.checkVisibility({visibilityProperty:true}),
        markerLabel:mark?.getAttribute('aria-label'),
        fontScale:getComputedStyle(document.documentElement).getPropertyValue('--font-scale'),
        summary:summary.textContent,title:title.textContent,expanded:h.getAttribute('aria-expanded'),
        titleColor:getComputedStyle(title).color,summaryColor:getComputedStyle(summary).color,
        titleSize:getComputedStyle(title).fontSize,summarySize:getComputedStyle(summary).fontSize,
        summaryWidth:box(summary).width,arrowGap:box(arrow).left-box(summary).right,
        rightInset:box(o).right-box(arrow).right,overflow:Math.max(o.scrollWidth-o.clientWidth,document.documentElement.scrollWidth-innerWidth),
        focusVisible:h.matches(':focus-visible'),outline:getComputedStyle(h).outlineStyle,
        details:[...o.querySelectorAll('.execution-activity-item > .execution-head .execution-head-title')].map(n=>n.textContent)};
    })()`);
    if (override) await win.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    metrics.push({ name, theme, native, override, ...item }); save();
    check(item.width === width && item.height === height && item.overflow <= 1 && item.rightInset >= 0,
      name + ' fits the actual viewport', item);
    if (!report.baseline) {
      check(item.titleContrast >= 4.5 && item.summaryContrast >= 4.5
        && item.titleContrast < item.answerContrast && item.summaryContrast < item.answerContrast,
        name + ' readable secondary text keeps the answer prominent', item);
      check((item.scrollable || !item.markerVisible) && item.markerLabel?.startsWith(english ? 'Go to: ' : '跳转到：'),
        name + ' localized question marker stays out of the way when the transcript fits', item);
      check(item.summaryWidth > 10 && item.arrowGap >= 0 && item.arrowGap < 16
        && (english ? /^Worked for/.test(item.title) && item.summary === '1 read'
          : item.title.includes('执行了') && item.summary.includes('读取')), name + ' localized work label and adjacent disclosure', item);
    }
    return item;
  }
  const id = await newChat();
  await until(() => read("document.querySelector('#runtimeView .rtc-model-trigger')?.innerText.includes('Motion')"), 'default model');
  await shot('draft-dark');
  const prompt = 'Read fixture.txt and summarize the task.';
  if (report.baseline) await send(prompt);
  else {
    await interceptRuntime(body => body.action === 'resume' && body.conversationId === id, 'guard', async () => {
      await send(prompt);
      await until(() => read("document.querySelector('#runtimeView .rtc-notice')?.textContent.includes('再次发送')"),
        'startup rejection points to Send');
      await shot('start-refused-dark');
      const item = (await api()).items.find(row => row.conversationId === id);
      check(item?.lifecycle === 'dormant' && !item.owner && await selected() === id
        && await inputValue() === prompt && await visible('#runtimeView .rtc-send:enabled')
        && !(await facts()).some(row => row.tag === 'REFERENCE')
        && !await read("document.querySelector('#runtimeView .rtc-notice').textContent.includes('重启')"),
      'guard refusal keeps the editable draft without starting a model request or offering Restart');
    });
    await click('#runtimeView .rtc-send:enabled');
  }
  await until(() => read("!!document.querySelector('#runtimeView .thinking-float-text[data-tf-active=true]')"), 'live thinking', 30000);
  await shot('thinking-dark');
  await until(() => read("!!document.querySelector('#runtimeView .execution-activity-item[data-status=running]')"), 'live Pi read', 20000);
  await shot('reading-dark');
  await until(() => outputHas('Review the draft.'), 'answer from actual tool result', 30000);
  await settled(id); await sleep(500);
  if (!report.baseline) {
    const calls = (await facts()).filter(row => row.tag === 'REFERENCE');
    check(calls.length === 2 && calls[0].toolResults === 0 && calls[1].toolResults === 1
      && await selected() === id && await inputValue() === ''
      && !await read("document.querySelector('#runtimeView .rtc-notice').textContent.includes('再次发送')"),
    'one manual retry dispatches exactly one prompt and one continuation with its read result');
  }
  check(journal().some(e => e.event === 'end' && e.name === 'read' && !e.error) && !await isOpen()
    && await read(`document.querySelector('${root} strong')?.textContent === 'one' && !!document.querySelector('${root} li')`),
  'real read folds on success, with bold text and list outside the fold');
  await inspect('done-dark', 1320, 'dark');
  await inspect('done-light', 1320, 'light');
  await inspect('narrow-light', 700, 'light');
  await inspect('narrow-dark', 700, 'dark');
  await click(head);
  await until(isOpen, 'open by pointer');
  await shot('expanded-dark');
  check(await read(`document.activeElement === document.querySelector('${head}')`), 'pointer disclosure keeps focus through resize');
  await key('Space');
  await until(async () => !await isOpen(), 'close by keyboard', 3000);
  await settings('en', 130);
  check(await selected() === id, 'language and scale changes preserve the selected session');
  await inspect('english-wide', 1320, 'light', true);
  await inspect('english-narrow', 700, 'dark', true);
  await click(head);
  if (!report.baseline) check(await read(`(()=>{
    const h=document.querySelector('${head}');
    return h.matches(':hover') && getComputedStyle(h.querySelector('.execution-head-title')).color
      ===getComputedStyle(document.querySelector('${root} li')).color;
  })()`), 'hover brings the disclosure into the foreground');
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved',x:30,y:100});
  await key('Tab'); await key('Tab', ['shift']);
  const expanded = await inspect('english-expanded', 700, 'light', true);
  if (!report.baseline) check(expanded.expanded === 'true' && expanded.details.includes('Read file')
    && expanded.focusVisible && expanded.outline !== 'none' && Number(expanded.fontScale) === 1.3,
  'localized detail, visible keyboard focus and 130 percent font scale', expanded);
  await settings('zh-CN', 100);
  check(await selected() === id && await outputHas('Review the draft.'), 'return to Chinese without losing the answer');
};
