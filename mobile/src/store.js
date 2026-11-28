'use strict';
// Малко хранилище върху IndexedDB (ключ -> стойност), за данни, които не стават за localStorage.
const DB = 'kinoteka', ST = 'kv';
let dbp = null;
function open() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(ST, mode);
    const out = fn(t.objectStore(ST));
    t.oncomplete = () => res(out && out.result);
    t.onerror = () => rej(t.error);
  });
}
const get = (k) => tx('readonly', s => s.get(k));
const set = (k, v) => tx('readwrite', s => s.put(v, k));
const del = (k) => tx('readwrite', s => s.delete(k));
async function all() {
  const db = await open();
  return new Promise((res, rej) => {
    const out = {};
    const t = db.transaction(ST, 'readonly');
    const c = t.objectStore(ST).openCursor();
    c.onsuccess = () => { const cur = c.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
  });
}
module.exports = { get, set, del, all };
