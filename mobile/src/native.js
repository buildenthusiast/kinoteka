'use strict';
// Мост към родната част (KinoPlugin.java). В обикновен браузър (за проби) пада на window.fetch.
// registerPlugin идва от @capacitor/core — родният мост (native-bridge.js) не го дава сам.
const { Capacitor, registerPlugin } = require('@capacitor/core');
const isNative = Capacitor.isNativePlatform();
const Kino = isNative ? registerPlugin('Kino') : null;
const App = isNative ? registerPlugin('App') : null;

function b64ToBytes(b64) {
  const bin = atob(b64 || '');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// -> { status, url, headers (малки букви), body: Uint8Array }
async function request(url, { method = 'GET', headers = {}, body, timeout = 30000, maxBytes, follow = true } = {}) {
  const h = {};
  for (const [k, v] of Object.entries(headers || {})) if (v !== undefined && v !== null && v !== '') h[k] = String(v);
  if (Kino) {
    const r = await Kino.request({ url, method, headers: h, body: body == null ? undefined : String(body), timeout, maxBytes, follow });
    return { status: r.status, url: r.url || url, headers: r.headers || {}, body: b64ToBytes(r.data) };
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await window.fetch(url, { method, headers: h, body, redirect: follow ? 'follow' : 'manual', signal: ctl.signal });
    let buf = new Uint8Array(await r.arrayBuffer());
    if (maxBytes && buf.length > maxBytes) buf = buf.slice(0, maxBytes);
    const hh = {}; r.headers.forEach((v, k) => { hh[k.toLowerCase()] = v; });
    return { status: r.status, url: r.url || url, headers: hh, body: buf };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('timeout');
    throw e;
  } finally { clearTimeout(t); }
}

const call = (name, arg) => Kino ? Kino[name](arg || {}).catch(() => null) : Promise.resolve(null);

module.exports = { isNative, Kino, App, request, call };
