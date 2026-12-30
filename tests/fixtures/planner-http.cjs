'use strict';

function mkReq(method, urlStr, body, headers) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  return {
    method,
    url: urlStr,
    headers: { ...headers },
    on(ev, fn) {
      if (ev === 'data') for (const c of chunks) fn(c);
      else if (ev === 'end') fn();
      return this;
    },
  };
}
async function hit(planner, method, urlStr, body, headers) {
  const out = { status: 0, body: null };
  const res = {
    writeHead(code) {
      out.status = code;
      return this;
    },
    end(chunk) {
      try {
        out.body = JSON.parse(String(chunk));
      } catch {
        out.body = String(chunk);
      }
    },
  };
  await planner.handle(mkReq(method, urlStr, body, headers), res, new URL('http://127.0.0.1' + urlStr));
  return out;
}

module.exports = { hit };
