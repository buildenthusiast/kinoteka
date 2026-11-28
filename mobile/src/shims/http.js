'use strict';
// http/https.get за lib/*.js върху родната заявка (без CORS). Отговорът идва наведнъж.
const native = require('../native');

class Emitter {
  constructor() { this._h = {}; }
  on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; }
  once(ev, fn) { const w = (...a) => { this.off(ev, w); fn.apply(this, a); }; return this.on(ev, w); }
  off(ev, fn) { this._h[ev] = (this._h[ev] || []).filter(f => f !== fn); return this; }
  emit(ev, ...a) { for (const f of (this._h[ev] || []).slice()) f.apply(this, a); return (this._h[ev] || []).length > 0; }
}

function get(url, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  opts = opts || {};
  const req = new Emitter();
  let dead = false, timeout = opts.timeout || 0;
  req.setTimeout = (ms, fn) => { timeout = ms; if (fn) req.on('timeout', fn); return req; };
  req.destroy = (err) => { if (dead) return req; dead = true; if (err) setTimeout(() => req.emit('error', err), 0); return req; };
  req.end = () => req;
  setTimeout(async () => {
    let r;
    try {
      r = await native.request(String(url), { headers: opts.headers || {}, timeout: timeout || 60000, maxBytes: opts.maxBytes || 64 * 1024 * 1024, follow: true });
    } catch (e) {
      if (dead) return;
      dead = true;
      const err = new Error(e && e.message || 'network');
      if (/timeout/i.test(err.message) && req.emit('timeout')) return;
      return req.emit('error', err);
    }
    if (dead) return;
    const res = new Emitter();
    res.statusCode = r.status;
    res.headers = r.headers || {};
    res.url = r.url;
    let stopped = false;
    res.resume = () => res;
    res.setEncoding = () => res;
    res.destroy = () => { stopped = true; return res; };
    if (cb) cb(res);
    setTimeout(() => {
      if (stopped || dead) return;
      if (r.body.length) res.emit('data', Buffer.from(r.body.buffer, r.body.byteOffset, r.body.byteLength));
      if (!stopped && !dead) res.emit('end');
    }, 0);
  }, 0);
  return req;
}
const request = (url, opts, cb) => get(url, opts, cb);
module.exports = { get, request, Agent: function () {} };
