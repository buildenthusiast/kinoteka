'use strict';
// Синхронна файлова система в паметта за lib/*.js. Файловете под /data (без /data/epg)
// се пазят в IndexedDB и се зареждат преди старта на приложението (preload).
const store = require('../store');
const files = new Map();   // path -> { data: Uint8Array, mtimeMs }
const enc = new TextEncoder();
const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+/g, '/');
const persisted = (p) => p.startsWith('/data/') && !p.startsWith('/data/epg/') && !p.endsWith('.tmp') && !p.endsWith('.new');
const KEY = 'fs:';
const saveT = new Map();
function persist(p) {
  if (!persisted(p)) return;
  clearTimeout(saveT.get(p));
  saveT.set(p, setTimeout(() => {
    saveT.delete(p);
    const f = files.get(p);
    (f ? store.set(KEY + p, f) : store.del(KEY + p)).catch(() => {});
  }, 500));
}
function enoent(p) { const e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; return e; }
const toBytes = (d) => typeof d === 'string' ? enc.encode(d) : d instanceof Uint8Array ? d : new Uint8Array(d);

async function preload() {
  try {
    const all = await store.all();
    for (const [k, v] of Object.entries(all)) if (k.startsWith(KEY) && v && v.data) files.set(k.slice(KEY.length), { data: toBytes(v.data), mtimeMs: v.mtimeMs || 0 });
  } catch {}
}
function seed(p, data) { files.set(norm(p), { data: toBytes(data), mtimeMs: Date.now() }); }

function readFileSync(p, opt) {
  const f = files.get(norm(p));
  if (!f) throw enoent(p);
  const e = typeof opt === 'string' ? opt : opt && opt.encoding;
  const B = globalThis.Buffer;
  const buf = B ? B.from(f.data.buffer, f.data.byteOffset, f.data.byteLength) : f.data;
  return e ? new TextDecoder(e === 'utf16le' ? 'utf-16le' : 'utf-8').decode(f.data) : buf;
}
function writeFileSync(p, data) { p = norm(p); files.set(p, { data: toBytes(data), mtimeMs: Date.now() }); persist(p); }
function renameSync(a, b) { a = norm(a); b = norm(b); const f = files.get(a); if (!f) throw enoent(a); files.delete(a); files.set(b, f); persist(a); persist(b); }
function statSync(p) { const f = files.get(norm(p)); if (!f) throw enoent(p); return { mtimeMs: f.mtimeMs, size: f.data.length, isFile: () => true, isDirectory: () => false }; }
function existsSync(p) { return files.has(norm(p)); }
function unlinkSync(p) { p = norm(p); files.delete(p); persist(p); }
function mkdirSync() {}
function readdirSync(dir) { dir = norm(dir).replace(/\/$/, '') + '/'; const out = new Set(); for (const k of files.keys()) if (k.startsWith(dir)) out.add(k.slice(dir.length).split('/')[0]); return [...out]; }

module.exports = { preload, seed, readFileSync, writeFileSync, renameSync, statSync, existsSync, unlinkSync, mkdirSync, readdirSync, promises: {} };
