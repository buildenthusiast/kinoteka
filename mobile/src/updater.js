'use strict';
// Обновяване на телефона: последното издание в GitHub Releases с етикет android-v<версия> и .apk файл.
const native = require('./native');
const REPO = 'buildenthusiast/kinoteka';
const newer = (a, b) => {   // a > b ?
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
};
async function latest() {
  const r = await native.request(`https://api.github.com/repos/${REPO}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Kinoteka-android' }, timeout: 20000 });
  if (r.status !== 200) throw new Error('GitHub върна ' + r.status);
  const list = JSON.parse(new TextDecoder().decode(r.body));
  let best = null;
  for (const rel of list) {
    if (rel.draft || rel.prerelease) continue;
    const m = String(rel.tag_name || '').match(/^android-v(\d+\.\d+\.\d+)$/);
    const apk = (rel.assets || []).find(a => /\.apk$/i.test(a.name));
    if (!m || !apk) continue;
    if (!best || newer(m[1], best.version)) best = { version: m[1], apk: apk.browser_download_url, size: apk.size, notes: String(rel.body || '').split('\n')[0].slice(0, 200), page: rel.html_url };
  }
  return best;
}
async function check(cur) {
  const l = await latest();
  if (l && newer(l.version, cur)) return { update: true, ...l, from: cur };
  return { update: false, version: cur };
}
module.exports = { check, latest, newer };
