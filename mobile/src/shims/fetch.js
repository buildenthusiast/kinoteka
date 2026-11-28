// fetch за lib/stremio.js и lib/freetv.js — през родната заявка (без CORS, с произволни заглавки)
const native = require('../native');
export async function fetch(url, opts = {}) {
  const sig = opts.signal;
  const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
  if (sig && sig.aborted) throw abortErr();
  let headers = opts.headers || {};
  if (typeof Headers !== 'undefined' && headers instanceof Headers) { const o = {}; headers.forEach((v, k) => { o[k] = v; }); headers = o; }
  const p = native.request(String(url), { method: opts.method || 'GET', headers, body: opts.body, timeout: 30000, follow: opts.redirect !== 'manual' });
  const r = await (sig ? Promise.race([p, new Promise((_, rej) => sig.addEventListener('abort', () => rej(abortErr()), { once: true }))]) : p);
  const text = () => new TextDecoder().decode(r.body);
  return {
    ok: r.status >= 200 && r.status < 300, status: r.status, url: r.url, redirected: r.url !== String(url),
    headers: { get: (k) => { const v = r.headers[String(k).toLowerCase()]; return v === undefined ? null : v; }, has: (k) => String(k).toLowerCase() in r.headers },
    json: async () => JSON.parse(text()), text: async () => text(),
    arrayBuffer: async () => r.body.buffer.slice(r.body.byteOffset, r.body.byteOffset + r.body.byteLength)
  };
}
