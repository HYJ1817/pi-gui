'use strict';
// All content and input values are synthetic; no user site or credentials enter evidence.
module.exports = function pageHtml(id) {
  const color = { A:'#def5e5', B:'#e1ebff', C:'#fff0d7', D:'#f8e1ef' }[id];
  return `<!doctype html><html><head><meta charset="utf-8"><title>Browser ${id} · 中文长标题与 English browsing task ${'continuous '.repeat(9)}</title>
  <style>body{font:24px system-ui;margin:30px;background:${color}}h1{font-size:54px}input,button{font:inherit;margin:8px;padding:10px}.tail{margin-top:1200px}</style></head><body>
  <h1 id="identity">Browser ${id}</h1><p>Same Runtime · same Chromium page</p><div id="clock" style="position:fixed;top:8px;right:8px;height:36px;width:360px;max-width:100%;contain:strict;background:${color};z-index:2"></div>
  <label>Nickname<input aria-label="Nickname" oninput="document.querySelector('#typed').textContent=this.value"></label>
  <button type="button" onclick="document.querySelector('#result').textContent='Click delivered'">Apply</button>
  <div id="typed"></div><div id="result"></div><a href="/slow?id=${id}">Navigate</a>
  <p class="tail">Scroll reached ${id}</p><script>
  localStorage.setItem('p3-owner','${id}');let ticks=0;window.fixtureTicks=0;window.fixtureAnimation='requestAnimationFrame';
  const clock=document.querySelector('#clock');let lastPaint=-Infinity;
  // Keep the original 80 ms visual cadence, now driven by genuine rAF. The
  // fixed paint region cannot relayout the whole page on every animation tick.
  function paint(timestamp){window.fixtureTicks=++ticks;if(timestamp-lastPaint>=80){lastPaint=timestamp;clock.textContent='${id} · '+ticks+' · '+Math.round(timestamp);}requestAnimationFrame(paint);}
  requestAnimationFrame(paint);
  </script></body></html>`;
};
