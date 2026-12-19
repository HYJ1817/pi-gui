'use strict';

// The Registry can acknowledge a close before the sidebar finishes moving the
// history row. Click only its measured center, once, then let each driver verify
// the selected conversation before taking another action.
module.exports = async function clickSessionRow({ read, until, win }, selector) {
  let point, misses = 0;
  await until(async () => {
    point = await read(`(async () => {
      const selector = ${JSON.stringify(selector)};
      const row = document.querySelector(selector);
      if (!row?.matches('button:enabled')) return null;
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const before = row.getBoundingClientRect();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = row.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      if (document.querySelector(selector) !== row || row.disabled || row.closest('[inert]')
        || rect.width < 1 || rect.height < 1
        || Math.abs(x - (before.x + before.width / 2)) >= .5
        || Math.abs(y - (before.y + before.height / 2)) >= .5
        || !row.contains(document.elementFromPoint(x, y))) return null;
      return { x, y };
    })()`);
    if (!point) misses++;
    return Boolean(point);
  }, 'sidebar_row_stable');
  for (const type of ['mousePressed', 'mouseReleased']) {
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type, ...point, button: 'left', clickCount: 1,
    });
  }
  return misses;
};
