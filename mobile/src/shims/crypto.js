'use strict';
const rnd = () => (globalThis.crypto && globalThis.crypto.randomUUID) ? globalThis.crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
// прост (не криптографски) хеш — само за идентификатори
function createHash() {
  let s = '';
  const h = { update(x) { s += String(x); return h; }, digest() {
    let a = 0x811c9dc5, b = 0x12345678;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619) >>> 0; b = Math.imul(b ^ c, 2246822519) >>> 0; }
    return (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')).repeat(3);
  } };
  return h;
}
module.exports = { randomUUID: rnd, createHash };
