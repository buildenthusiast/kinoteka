'use strict';
// =========================================================================
// WORLD TV — каналите от iptv-org, пускани в програмата (hls.js, а при нужда през ffmpeg)
// Използва $, esc, toast, view, render, lib и isFs от app.js.
// =========================================================================
const W = { data: null, loading: false, q: '', country: '', cat: '', favOnly: false, limit: 240, list: [], shown: [], health: {}, byUrl: new Map(), deadHidden: 0, mine: false, mineCh: [], mineLists: [], minePl: '', cur: -1, hls: null, stage: 0, timer: null, token: 0 };

const WTV_CAT = { Animation: 'Анимация', Auto: 'Авто', Business: 'Бизнес', Classic: 'Класика', Comedy: 'Комедия', Cooking: 'Кулинария', Culture: 'Култура',
  Documentary: 'Документални', Education: 'Образование', Entertainment: 'Развлекателни', Family: 'Семейни', General: 'Общи', Kids: 'Детски', Legislative: 'Парламент',
  Lifestyle: 'Лайфстайл', Movies: 'Филми', Music: 'Музика', News: 'Новини', Outdoor: 'Природа и лов', Relax: 'Релакс', Religious: 'Религия', Science: 'Наука',
  Series: 'Сериали', Shop: 'Пазаруване', Sports: 'Спорт', Travel: 'Пътешествия', Weather: 'Времето', Public: 'Обществени', Interactive: 'Интерактивни', Undefined: 'Без категория', HomeReno: '🏠 Дом и ремонт (HGTV)' };
const wtvCat = (c) => WTV_CAT[c] || c;
let regionNames = null;
try { regionNames = new Intl.DisplayNames(['bg'], { type: 'region' }); } catch {}
const wtvCountry = (c) => { if (!c) return 'Неизвестна'; try { return (regionNames && regionNames.of(c)) || c; } catch { return c; } };

// търсене и на кирилица: „бнт“ намира „BNT“
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: 'y', ю: 'yu', я: 'ya' };
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_.:'’!]+/g, '');
const latin = (s) => s.replace(/[а-я]/g, c => CYR[c] ?? c);

const favs = () => new Set(lib.settings.wtvFavs || []);
const hideDead = () => lib.settings.wtvHideDead !== false;
// детски профил: само детски и семейни канали
const KIDS_CATS = ['Kids', 'Animation', 'Family', 'Education'];
const kidsOnly = () => !!(typeof curProfile === 'function' && curProfile().kids);

function wtvLoad(force) {
  if (W.loading) return;
  W.loading = true;
  if (force) toast('Тегля списъка с канали…');
  window.api.wtvList(!!force).then(d => {
    W.loading = false;
    for (const c of d.channels) c._n = norm(c.name + ' ' + (c.tvgId || '').split('.')[0] + ' ' + (c.aka || ''));
    W.data = d;
    wtvIndex();
    wtvMineLoad();
    window.api.wtvHealth().then(h => { W.health = h || {}; if (view.name === 'wtv') wtvUpdateGrid(); });
    if (d.error && !d.channels.length) toast('Не мога да изтегля списъка с канали: ' + d.error, 6000);
    else if (d.error && force) toast('Не мога да обновя списъка — показвам запазения.', 5000);
    else if (force) toast(`Списъкът е обновен: ${d.channels.length} канала.`);
    if (view.name === 'wtv') render();
    if (view.name === 'rec') recFormChannels();
  }).catch(e => { W.loading = false; toast('Грешка: ' + e.message); });
}

// ---- „Мои плейлисти“: .m3u/.m3u8 и потоци, добавени от потребителя ------------
function wtvIndex() { W.byUrl = new Map([...(W.data ? W.data.channels : []), ...W.mineCh].map(c => [c.url, c])); }
function wtvMineLoad() {
  if (!window.api.myPlList) return Promise.resolve();
  return window.api.myPlList().then(r => {
    W.mineLists = (r && r.lists) || [];
    W.mineCh = (r && r.channels) || [];
    for (const c of W.mineCh) c._n = norm(c.name + ' ' + (c.tvgId || '').split('.')[0] + ' ' + (c.mineName || ''));
    if (W.minePl && !W.mineLists.some(l => l.id === W.minePl)) W.minePl = '';
    wtvIndex();
    if (view.name === 'wtv' && W.mine) render();
    if (view.name === 'rec') recFormChannels();
  }).catch(() => {});
}
const wtvBase = () => W.mine ? W.mineCh.filter(c => !W.minePl || c.mine === W.minePl) : (W.data ? W.data.channels : []);
function wtvMineHtml() {
  const when = (t) => t ? new Date(t).toLocaleString('bg-BG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const chips = W.mineLists.map(l => `<div class="mypl-item${W.minePl === l.id ? ' on' : ''}${l.error ? ' err' : ''}" title="${esc([l.url || l.file, l.updated ? 'обновена ' + when(l.updated) : '', l.error ? 'последна грешка: ' + l.error : ''].filter(Boolean).join('\n'))}">
      <button class="mypl-name" data-wtv-act="mypl-pick" data-id="${esc(l.id)}">${l.stream ? '📡' : l.url ? '🔗' : '📄'} ${esc(l.name)} <small>${l.stream ? 'поток' : l.count + ' канала'}</small></button>
      ${l.url && !l.stream ? `<button data-wtv-act="mypl-refresh" data-id="${esc(l.id)}" title="Изтегли наново от адреса">⟳</button>` : ''}
      <button data-wtv-act="mypl-remove" data-id="${esc(l.id)}" title="Махни">✕</button></div>`).join('');
  const mobile = !!window.api.nativePlayer;
  return `<div class="mypl">
    <div class="mypl-add">
      <input id="mypl-url" type="url" placeholder="Адрес на плейлиста (.m3u / .m3u8) или на поток: https://…" autocomplete="off">
      <input id="mypl-name" type="text" placeholder="Име (по желание)" autocomplete="off">
      <button class="primary" data-wtv-act="mypl-add">＋ Добави</button>
      <button data-wtv-act="mypl-file">📄 От файл…</button>
      <input id="mypl-file" type="file" ${mobile ? '' : 'accept=".m3u,.m3u8,audio/x-mpegurl,audio/mpegurl,application/vnd.apple.mpegurl,application/x-mpegurl"'} hidden>
    </div>
    ${chips ? `<div class="mypl-list">${chips}</div>` : ''}
    <div class="hint">Добави свой списък с канали (.m3u / .m3u8) по адрес или от файл, или адрес на един поток — както във VLC. Пазят се в програмата; плейлистите по адрес се обновяват с ⟳.
      Програмата не идва с готови списъци — добавяй само такива, които имаш право да гледаш.</div>
  </div>`;
}
async function wtvMineAdd(o) {
  toast(o.url ? 'Проверявам адреса…' : 'Чета файла…');
  let r;
  try { r = await window.api.myPlAdd(o); } catch (e) { r = { error: e.message }; }
  if (!r || r.error) return toast((r && r.error) || 'Неуспешно добавяне.', 6000);
  toast(r.count > 1 ? `Добавена: ${r.count} канала.` : 'Добавено.');
  W.minePl = r.id; W.limit = 240;
  const u = $('#mypl-url'), n = $('#mypl-name'); if (u) u.value = ''; if (n) n.value = '';
  await wtvMineLoad();
}
document.addEventListener('change', (ev) => {
  if (ev.target.id !== 'mypl-file') return;
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  if (f.size > 20 * 1024 * 1024) return toast('Файлът е твърде голям (над 20 MB).', 5000);
  const rd = new FileReader();
  rd.onload = () => wtvMineAdd({ text: String(rd.result || ''), fileName: f.name, name: ($('#mypl-name') || {}).value || '' });
  rd.onerror = () => toast('Не мога да прочета файла.', 5000);
  rd.readAsText(f);
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && (ev.target.id === 'mypl-url' || ev.target.id === 'mypl-name') && $('#mypl-url').value.trim()) { ev.preventDefault(); wtvMineAdd({ url: $('#mypl-url').value.trim(), name: $('#mypl-name').value }); }
}, true);

function wtvFilter() {
  const all = wtvBase();
  const q = norm(W.q), ql = latin(q), f = favs(), hd = hideDead(), kids = kidsOnly();
  W.deadHidden = 0;
  W.shown = all.filter(c => {
    if (W.country && c.country !== W.country) return false;
    if (W.cat && !c.groups.includes(W.cat)) return false;
    if (kids && !c.groups.some(g => KIDS_CATS.includes(g))) return false;
    if (W.favOnly && !f.has(c.url)) return false;
    if (q && !c._n.includes(q) && !c._n.includes(ql)) return false;
    if (hd && W.health[c.url] === false) { W.deadHidden++; return false; }
    return true;
  });
  if (q) {   // първо тези, които започват с търсеното
    const starts = (c) => c._n.startsWith(q) || c._n.startsWith(ql) ? 0 : 1;
    W.shown.sort((a, b) => starts(a) - starts(b));
  }
  return W.shown;
}

function wtvCard(c, i, f, attr = 'data-wtv-i') {
  const sub = [wtvCountry(c.country), c.groups.map(wtvCat).join(', ')].filter(Boolean).join(' · ');
  const badges = [c.quality, ...c.tags.map(t => /geo/i.test(t) ? '🌍 само в някои държави' : /24\/7/i.test(t) ? 'не денонощно' : t)].filter(Boolean);
  return `<div class="wtv-card${W.health[c.url] === false ? ' dead' : ''}${c.external ? ' paid' : ''}" ${attr}="${i}" data-url="${esc(c.url)}" title="${esc(c.name)}">
    <div class="wtv-logo">${c.logo ? `<img src="${esc(c.logo)}" loading="lazy" referrerpolicy="no-referrer" data-fallback="hide">` : ''}<span>${esc(c.name.slice(0, 2).toUpperCase())}</span></div>
    <div class="wtv-meta"><div class="t">${esc(c.name)}</div><div class="s">${esc(sub)}</div>${badges.length ? `<div class="b">${badges.map(b => `<i>${esc(b)}</i>`).join('')}</div>` : ''}</div>
    ${attr === 'data-wtv-i' ? `<button class="wtv-star${f.has(c.url) ? ' on' : ''}" data-wtv-fav="${i}" title="Любим">${f.has(c.url) ? '★' : '☆'}</button>` : ''}
    <i class="wtv-dead">не работи</i>
  </div>`;
}
function wtvRecent() { return (lib.settings.wtvRecent || []).map(u => W.byUrl.get(u)).filter(c => c && (!kidsOnly() || c.groups.some(g => KIDS_CATS.includes(g)))); }
function wtvRecentHtml() {
  if (W.q || W.country || W.cat || W.favOnly || W.mine) return '';
  const r = wtvRecent(); if (!r.length) return '';
  return `<h3 class="wtv-h">🕒 Наскоро гледани</h3><div class="wtv-row-recent">${r.map((c, i) => wtvCard(c, i, null, 'data-wtv-r')).join('')}</div>`;
}
// проверява на заден план показаните канали, които още не са проверени
async function wtvCheckVisible() {
  if (W.checking || view.name !== 'wtv' || !$('#wtv-grid')) return;
  W.checking = true;
  try {
    while (view.name === 'wtv') {
      const cards = [...document.querySelectorAll('#wtv-grid .wtv-card[data-url]')].map(el => el.dataset.url).filter(u => !(u in W.health));
      const batch = [...new Set(cards)].slice(0, 40).map(u => W.byUrl.get(u)).filter(Boolean);
      if (!batch.length) break;
      const r = await window.api.wtvCheck(batch.map(c => ({ url: c.url, ua: c.ua, referrer: c.referrer })));
      for (const c of batch) W.health[c.url] = r && c.url in r ? r[c.url] : true;
      for (const el of document.querySelectorAll('#wtv-grid .wtv-card[data-url]')) if (W.health[el.dataset.url] === false) el.classList.add('dead');
    }
  } catch {} finally { W.checking = false; }
}

function wtvGridHtml() {
  const list = wtvFilter(), f = favs();
  const dead = W.deadHidden ? ` · ${W.deadHidden} неработещи са скрити` : '';
  if (!list.length) return wtvRecentHtml() + `<div class="empty">${W.mine && !W.mineLists.length ? 'Още нямаш свои плейлисти — добави адрес или файл отгоре.' : W.favOnly && !favs().size ? 'Нямаш любими канали още — натисни ☆ на някой канал.' : 'Няма канали с тези филтри.'}${dead}</div>`;
  const shown = list.slice(0, W.limit);
  setTimeout(wtvCheckVisible, 50);
  return wtvRecentHtml() + `<div class="wtv-count">${list.length} канала${list.length > shown.length ? ` · показани ${shown.length}` : ''}${dead}</div>
    <div class="wtv-grid">${shown.map((c, i) => wtvCard(c, i, f)).join('')}</div>
    ${list.length > shown.length ? '<div class="wtv-more"><button data-wtv-act="more">Покажи още</button></div>' : ''}`;
}
function wtvUpdateGrid() { const g = $('#wtv-grid'); if (g) g.innerHTML = wtvGridHtml(); }

// избраната държава, категория и „★ Любими“ се помнят и след рестарт, докато не ги смениш
function wtvRestoreFilters() {
  if (W.restored) return;
  W.restored = true;
  const f = (lib.settings && lib.settings.wtvFilter) || {};
  W.country = f.country || ''; W.cat = f.cat || ''; W.favOnly = !!f.favOnly; W.mine = !!f.mine;
}
function wtvSaveFilters() {
  window.api.setSettings({ wtvFilter: { country: W.country, cat: W.cat, favOnly: W.favOnly, mine: W.mine } }).then(st => { if (st) lib.settings = st; }).catch(() => {});
}

function renderWtv() {
  if (!W.data) { wtvLoad(false); return '<h2>🌍 World TV</h2><div class="hint">Тегля списъка с каналите от iptv-org… (първия път може да отнеме няколко секунди)</div>'; }
  wtvRestoreFilters();
  const all = wtvBase();
  const count = (key) => { const m = new Map(); for (const c of all) for (const k of key(c)) m.set(k, (m.get(k) || 0) + 1); return m; };
  const countries = [...count(c => [c.country]).entries()].map(([k, n]) => ({ k, n, name: wtvCountry(k) }))
    .sort((a, b) => (b.k === 'BG') - (a.k === 'BG') || (!a.k) - (!b.k) || a.name.localeCompare(b.name, 'bg'));
  const cats = [...count(c => c.groups).entries()].map(([k, n]) => ({ k, n, name: wtvCat(k) })).sort((a, b) => (b.k === 'HomeReno') - (a.k === 'HomeReno') || a.name.localeCompare(b.name, 'bg'));
  // запазена държава/категория, която вече я няма в списъка — не оставяме празен екран
  if (W.country && !countries.some(c => c.k === W.country)) W.country = '';
  if (W.cat && !cats.some(c => c.k === W.cat)) W.cat = '';
  const when = W.data.updated ? new Date(W.data.updated).toLocaleString('bg-BG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return `<div class="wtv"><h2>🌍 World TV <small>${W.mine ? `Мои плейлисти · ${all.length} канала` : `${all.length} канала от цял свят`}</small></h2>
    <div class="wtv-bar">
      <input id="wtv-q" type="search" placeholder="Търси канал по име…" value="${esc(W.q)}" autocomplete="off">
      <select id="wtv-country"><option value="">Всички държави</option>${countries.map(c => `<option value="${esc(c.k)}"${c.k && c.k === W.country ? ' selected' : ''}>${esc(c.name)} (${c.n})</option>`).join('')}</select>
      <select id="wtv-cat"><option value="">Всички категории</option>${cats.map(c => `<option value="${esc(c.k)}"${c.k === W.cat ? ' selected' : ''}>${esc(c.name)} (${c.n})</option>`).join('')}</select>
      ${W.mine ? '' : `<button id="wtv-home" class="${W.cat === 'HomeReno' ? 'on' : ''}" data-wtv-act="home" title="HGTV и още канали за ремонти, имоти и дом">🏠 HGTV и ремонти</button>`}
      <button id="wtv-mine" class="${W.mine ? 'on' : ''}" data-wtv-act="mine" title="Твои плейлисти .m3u / .m3u8 и потоци, добавени по адрес или от файл">📂 Мои плейлисти</button>
      <button id="wtv-favs" class="${W.favOnly ? 'on' : ''}" data-wtv-act="favs">★ Любими</button>
      <button class="${hideDead() ? 'on' : ''}" data-wtv-act="dead" title="Каналите се проверяват на заден план; неработещите (или спрени за България) се скриват за 24 часа">🚫 Скрий неработещите</button>
      <button data-wtv-act="reload" title="Изтегли списъка наново">⟳ Обнови</button>
    </div>
    ${W.mine ? wtvMineHtml() : `<div class="hint">Публичен списък с безплатни канали (iptv-org), обновен ${esc(when)}. Каналите са от външни сървъри — някои може да не работят, да са спрени в България или да вървят само в определени часове.
      В плейъра: <b>Page Up / Page Down</b> — друг канал, <b>L</b> — списък с каналите, <b>F</b> — цял екран, <b>Esc</b> или <b>←</b> — смалява канала в ъгъла, за да разглеждаш менюто, без да спира.</div>`}
    <div id="wtv-grid">${wtvGridHtml()}</div></div>`;
}

// ---- събития в списъка ---------------------------------------------------
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'wtv-q') { W.q = ev.target.value; W.limit = 240; clearTimeout(W.qT); W.qT = setTimeout(wtvUpdateGrid, 120); }
  if (ev.target.id === 'wtv-pq') { W.pq = ev.target.value; wtvSideList(); }
});
document.addEventListener('change', (ev) => {
  if (ev.target.id === 'wtv-country') { W.country = ev.target.value; W.limit = 240; wtvSaveFilters(); wtvUpdateGrid(); }
  if (ev.target.id === 'wtv-cat') { W.cat = ev.target.value; W.limit = 240; const hb = $('#wtv-home'); if (hb) hb.classList.toggle('on', W.cat === 'HomeReno'); wtvSaveFilters(); wtvUpdateGrid(); }
});
async function wtvToggleFav(ch) {
  const f = favs();
  if (f.has(ch.url)) f.delete(ch.url); else f.add(ch.url);
  lib.settings = await window.api.setSettings({ wtvFavs: [...f] });
  return f.has(ch.url);
}
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-wtv-i],[data-wtv-r],[data-wtv-fav],[data-wtv-act]');
  if (!t || !t.closest('#view')) return;
  const d = t.dataset;
  if (d.wtvFav !== undefined) { ev.stopPropagation(); await wtvToggleFav(W.shown[+d.wtvFav]); if (W.favOnly) return wtvUpdateGrid(); const on = favs().has(W.shown[+d.wtvFav].url); t.classList.toggle('on', on); t.textContent = on ? '★' : '☆'; return; }
  if (d.wtvAct === 'more') { W.limit += 480; return wtvUpdateGrid(); }
  if (d.wtvAct === 'home') { W.cat = W.cat === 'HomeReno' ? '' : 'HomeReno'; W.limit = 240; t.classList.toggle('on', W.cat === 'HomeReno'); const sel = $('#wtv-cat'); if (sel) sel.value = W.cat; wtvSaveFilters(); return wtvUpdateGrid(); }
  if (d.wtvAct === 'favs') { W.favOnly = !W.favOnly; t.classList.toggle('on', W.favOnly); W.limit = 240; wtvSaveFilters(); return wtvUpdateGrid(); }
  if (d.wtvAct === 'reload') return W.mine ? wtvMineLoad().then(() => toast('Списъкът е обновен.')) : wtvLoad(true);
  if (d.wtvAct === 'mine') { W.mine = !W.mine; W.limit = 240; W.cat = ''; W.country = ''; wtvSaveFilters(); return render(); }
  if (d.wtvAct === 'mypl-add') { const u = $('#mypl-url').value.trim(); if (!u) { $('#mypl-url').focus(); return toast('Въведи адрес или избери файл.'); } return wtvMineAdd({ url: u, name: $('#mypl-name').value }); }
  if (d.wtvAct === 'mypl-file') return $('#mypl-file').click();
  if (d.wtvAct === 'mypl-pick') { W.minePl = W.minePl === d.id ? '' : d.id; W.limit = 240; return render(); }
  if (d.wtvAct === 'mypl-refresh') { toast('Тегля плейлистата…'); const r = await window.api.myPlRefresh(d.id); toast(r && r.error ? 'Не мога да я обновя: ' + r.error : `Обновена: ${r.count} канала.`, r && r.error ? 6000 : 3000); return wtvMineLoad(); }
  if (d.wtvAct === 'mypl-remove') { const l = W.mineLists.find(x => x.id === d.id); if (!l || !confirm(`Да махна ли „${l.name}“?`)) return; await window.api.myPlRemove(d.id); if (W.minePl === d.id) W.minePl = ''; await wtvMineLoad(); return render(); }
  if (d.wtvAct === 'dead') { lib.settings = await window.api.setSettings({ wtvHideDead: !hideDead() }); t.classList.toggle('on', hideDead()); return wtvUpdateGrid(); }
  // платените (Диема Спорт) не се пускат тук — отварят официалния сайт; в плейъра се прескачат
  const pick = (arr, i) => {
    const ch = arr[i];
    if (ch && ch.external) { window.api.openExternal(ch.url.split('#')[0]); toast(`${ch.name} е платен канал — отварям Diema Xtra, влез с абонамента си.`, 6000); return; }
    W.list = arr.filter(c => !c.external); return wtvOpen(W.list.indexOf(ch));
  };
  if (d.wtvR !== undefined) return pick(wtvRecent(), +d.wtvR);
  if (d.wtvI !== undefined) return pick(W.shown, +d.wtvI);
});

// ---- плейър --------------------------------------------------------------
const wv = $('#wtv-video');
const wtvMsg = (html) => { const m = $('#wtv-msg'); m.innerHTML = html || ''; m.classList.toggle('hidden', !html); };
const wtvSpin = (on) => $('#wtv-spinner').classList.toggle('hidden', !on);

function wtvStopMedia() {
  clearTimeout(W.timer);
  if (W.hls) { try { W.hls.destroy(); } catch {} W.hls = null; }
  wv.pause(); wv.removeAttribute('src'); wv.load();
}

async function wtvOpen(i) {
  if (!W.list.length) return;
  i = (i + W.list.length) % W.list.length;
  const ch = W.list[i];
  W.cur = i; W.token++;
  const tok = W.token;
  $('#wtv-player').classList.remove('hidden', 'mini');
  $('#wtv-title').textContent = ch.name;
  $('#wtv-mini-title').textContent = ch.name;
  $('#wtv-sub').textContent = [wtvCountry(ch.country), ch.groups.map(wtvCat).join(', '), ch.quality].filter(Boolean).join(' · ');
  $('#wtv-fav').textContent = favs().has(ch.url) ? '★' : '☆';
  $('#wtv-rec-menu').classList.add('hidden'); recBtn();
  $('#wtv-logo').innerHTML = ch.logo ? `<img src="${esc(ch.logo)}" referrerpolicy="no-referrer" data-fallback="remove">` : '';
  wtvMsg(''); wtvSpin(true); wtvShowControls();
  wtvStopMedia();
  const r = await window.api.wtvPlay(ch);
  if (tok !== W.token) return;
  W.liveUrl = r && r.liveUrl;
  // ред на опитите: hls.js -> директно от браузъра -> през ffmpeg (като VLC)
  const isHls = /\.m3u8?(\?|#|$)/i.test(ch.url) || !/\.(mp4|webm|mkv|ts|mp3|aac)(\?|#|$)/i.test(ch.url);
  W.stages = [...(isHls && window.Hls && Hls.isSupported() ? ['hls'] : []), 'direct', ...(W.liveUrl ? ['ffmpeg'] : [])];
  W.stage = -1;
  wtvAdUI();
  wtvNextStage(tok);
  if (!$('#wtv-side').classList.contains('hidden')) wtvSideList();
  wtvEpgLoad(ch, tok);
}

// ---- програма (какво върви сега и после) ------------------------------------
const hm = (t) => new Date(t).toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' });
async function wtvEpgLoad(ch, tok) {
  clearInterval(W.epgT);
  W.epg = null; wtvEpgUI();
  try { W.epg = await window.api.wtvEpg({ tvgId: ch.tvgId, name: ch.name, country: ch.country }); } catch {}
  if (tok !== W.token) return;
  wtvEpgUI();
  W.epgT = setInterval(wtvEpgUI, 30000);
}
function wtvEpgUI() {
  const el = $('#wtv-epg');
  const e = W.epg, now = Date.now();
  if (e) {   // минава на следващото предаване, когато текущото свърши
    const all = [e.now, ...(e.next || [])].filter(Boolean);
    const i = all.findIndex(p => p.stop > now);
    if (i > 0) { const rest = all.slice(i); e.now = rest[0].start <= now ? rest[0] : null; e.next = e.now ? rest.slice(1) : rest; }
  }
  if (!e || (!e.now && !(e.next || []).length)) { el.innerHTML = ''; el.classList.add('hidden'); $('#wtv-mini-title').title = ''; return; }
  const p = e.now, nx = (e.next || []).slice(0, 3);
  const pct = p ? Math.min(100, Math.max(0, (now - p.start) / (p.stop - p.start) * 100)) : 0;
  el.innerHTML = (p ? `<div class="now" title="${esc(p.desc || '')}"><b>Сега:</b> ${esc(p.title)} <span>${hm(p.start)}–${hm(p.stop)}</span><div class="epg-bar"><div style="width:${pct}%"></div></div></div>` : '') +
    (nx.length ? `<div class="next">${nx.map(x => `<span>${hm(x.start)} ${esc(x.title)}</span>`).join('')}</div>` : '');
  el.classList.remove('hidden');
  $('#wtv-mini-title').title = p ? 'Сега: ' + p.title : '';
}

function wtvNextStage(tok, why) {
  if (tok !== W.token) return;
  wtvStopMedia();
  W.stage++;
  const how = W.stages[W.stage];
  const ch = W.list[W.cur];
  if (!how) {
    wtvSpin(false);
    if (ch) { W.health[ch.url] = false; window.api.wtvMark({ url: ch.url, ok: false }); }
    return wtvMsg(`<b>Каналът не работи в момента.</b><div>${esc(why || 'Сървърът не отговаря или не позволява гледане оттук.')}</div>
      <div class="actions"><button class="primary" data-wtv-p="next">Следващ канал ⏭</button><button data-wtv-p="retry">Опитай пак</button></div>`);
  }
  wtvSpin(true);
  wtvMsg(how === 'ffmpeg' && !window.api.nativePlayer ? '<div>Пробвам през ffmpeg (по-бавно тръгва)…</div>' : '');
  W.timer = setTimeout(() => wtvNextStage(tok, 'Няма картина след дълго чакане.'), how === 'ffmpeg' ? 30000 : 15000);
  if (how === 'hls') {
    // на телефона: по-голям буфер — пускаме малко по-назад от живото, за да има запас при слаб интернет
    const big = window.api.nativePlayer ? { liveSyncDurationCount: 5, liveMaxLatencyDurationCount: 10, maxBufferLength: 30, maxMaxBufferLength: 60, maxBufferSize: 60 * 1000 * 1000, backBufferLength: 10 } : {};
    const hls = new Hls({ ...big, ...(wtvAdOn() ? { pLoader: adLoaderClass() } : {}), enableWorker: false, lowLatencyMode: false, backBufferLength: 30, ...(big.backBufferLength ? { backBufferLength: big.backBufferLength } : {}), manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 2, fragLoadingMaxRetry: 3 });
    W.hls = hls;
    let recovered = false;
    hls.on(Hls.Events.MANIFEST_PARSED, () => { wv.play().catch(() => {}); });
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal || W.hls !== hls) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; return hls.recoverMediaError(); }
      const code = data.response && data.response.code;
      // плейлистата изобщо не се отваря — пряко към ffmpeg няма смисъл само при 403/404
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && (code === 403 || code === 404 || code === 410) && /manifest/i.test(data.details)) {
        W.stage = W.stages.length - 1;
        return wtvNextStage(tok, code === 404 || code === 410 ? 'Потокът вече не съществува (грешка ' + code + ').' : 'Достъпът е отказан (403) — вероятно каналът е само за своята държава.');
      }
      wtvNextStage(tok, data.details);
    });
    hls.loadSource(ch.url);
    hls.attachMedia(wv);
  } else if (how === 'ffmpeg' && window.api.nativePlayer) {
    // на телефона вместо ffmpeg: вграденият плейър на Android (ExoPlayer)
    clearTimeout(W.timer); wtvSpin(false);
    wtvMsg('<div>Пускам канала във вградения плейър на телефона…</div>');
    window.api.nativePlayer({ url: ch.url, title: ch.name, referrer: ch.referrer, ua: ch.ua, hls: /\.m3u8?(\?|#|$)/i.test(ch.url) }).then((r) => {
      if (tok !== W.token) return;
      if (r && r.error) return wtvNextStage(tok, r.error);
      W.health[ch.url] = true; window.api.wtvMark({ url: ch.url, ok: true });
      wtvClose();
    });
  } else {
    wv.src = how === 'ffmpeg' ? W.liveUrl : ch.url;
    wv.play().catch(() => {});
  }
}

// ---- блокиране на рекламите ------------------------------------------------
// Много безплатни канали вмъкват реклами в самия поток (SSAI). Където потокът ги отбелязва
// (EXT-X-CUE-OUT/IN, SCTE-35) или идват от рекламни сървъри, сегментите се маркират като GAP —
// hls.js не ги тегли и не ги показва. Рекламите на живо не могат да се „превъртят“: каналът
// просто изчаква (без реклама) да продължи програмата.
const AD_URL = /(doubleclick\.net|googlesyndication|imasdk|dai\.google|fwmrm\.net|freewheel|springserve|innovid|tremorhub|spotx|adsrvr|unicornmedia|\/ads?\/|adbreak|ad_break|\/creatives?\/|[_\-/]ads?[_\-]\d|\/vast\/)/i;
function stripAds(text) {
  if (!text.includes('#EXTINF')) return { text, n: 0 };
  const out = [];
  let inAd = false, n = 0, block = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (/^#EXT-X-CUE-OUT(?!-CONT)/i.test(l) || (/^#EXT-X-DATERANGE/i.test(l) && /SCTE35-OUT/i.test(l)) || /^#EXT-X-SCTE35:.*CUE-OUT/i.test(l)) inAd = true;
    if (/^#EXT-X-CUE-OUT-CONT/i.test(l)) inAd = true;
    if (/^#EXT-X-CUE-IN/i.test(l) || (/^#EXT-X-DATERANGE/i.test(l) && /SCTE35-IN/i.test(l))) inAd = false;
    if (!l || l.startsWith('#')) { (block.length || l.startsWith('#EXTINF') || /^#EXT-X-(BYTERANGE|DISCONTINUITY|PROGRAM-DATE-TIME|KEY|MAP|GAP|BITRATE)/i.test(l) ? block : out).push(raw); continue; }
    // ред с адрес на сегмент
    if ((inAd || AD_URL.test(l)) && !block.some(b => /^#EXT-X-GAP/i.test(b))) { block.push('#EXT-X-GAP'); n++; }
    out.push(...block, raw); block = [];
  }
  out.push(...block);
  return { text: out.join('\n'), n };
}
function adLoaderClass() {
  const Base = Hls.DefaultConfig.loader;
  return class extends Base {
    load(context, config, callbacks) {
      const ok = callbacks.onSuccess;
      super.load(context, config, { ...callbacks, onSuccess: (resp, stats, ctx, net) => {
        if (typeof resp.data === 'string') {
          const r = stripAds(resp.data);
          if (r.n) { resp.data = r.text; wtvAdsSeen(r.n); }
        }
        ok(resp, stats, ctx, net);
      } });
    }
  };
}
const wtvAdOn = () => lib.settings.wtvAdblock !== false;
function wtvAdsSeen() {
  W.adNow = Date.now();
  const b = $('#wtv-ad'); b.classList.add('hit'); b.title = 'Блокирах реклами в този канал. Натисни, за да ги изключиш/включиш.';
}
function wtvAdUI() { const b = $('#wtv-ad'); b.textContent = wtvAdOn() ? '🛡 Без реклами' : '🛡 Реклами: да'; b.classList.toggle('off', !wtvAdOn()); b.classList.remove('hit'); }

wv.addEventListener('playing', () => {
  clearTimeout(W.timer); wtvSpin(false); wtvMsg(''); wtvUpdateUI();
  const ch = W.list[W.cur];
  if (ch && W.recentFor !== W.token) {
    W.recentFor = W.token;
    if (W.health[ch.url] !== true) { W.health[ch.url] = true; window.api.wtvMark({ url: ch.url, ok: true }); }
    const rec = [ch.url, ...(lib.settings.wtvRecent || []).filter(u => u !== ch.url)].slice(0, 20);
    window.api.setSettings({ wtvRecent: rec }).then(st => { lib.settings = st; });
  }
  wtvAudioCheck(W.token);
});
// на телефона: ако WebView пуска картина, но не може да декодира звука (AC3, MP2 и др.),
// минаваме към вградения плейър на Android, който има собствени аудио декодери
function wtvAudioCheck(tok) {
  if (!window.api.nativePlayer || W.audioChecked === tok) return;
  W.audioChecked = tok;
  setTimeout(() => {
    if (tok !== W.token || wv.paused || W.stages[W.stage] === 'ffmpeg') return;
    if (typeof wv.webkitAudioDecodedByteCount !== 'number' || wv.webkitAudioDecodedByteCount > 0) return;
    const i = W.stages.indexOf('ffmpeg');
    if (i < 0) return;
    W.stage = i - 1;
    wtvNextStage(tok);
  }, 5000);
}
wv.addEventListener('waiting', () => wtvSpin(true));
wv.addEventListener('pause', wtvUpdateUI);
wv.addEventListener('volumechange', wtvUpdateUI);
wv.addEventListener('error', () => {
  if (W.hls || !wv.getAttribute('src')) return;   // при hls.js грешките идват от него
  wtvNextStage(W.token, 'Форматът не се поддържа.');
});

// смаляване в ъгъла: каналът продължава, докато разглеждаш менюто, и спира чак когато пуснеш нещо друго
function wtvMinimize() {
  if (isFs) window.api.fullscreen(false);
  $('#wtv-side').classList.add('hidden'); $('#wtv-pq').blur();
  $('#wtv-player').classList.add('mini');
  $('#wtv-player').classList.remove('idle');
  if (view.name === 'wtv') wtvUpdateGrid();
}
function wtvExpand() { $('#wtv-player').classList.remove('mini'); wtvShowControls(); }
const wtvActive = () => !$('#wtv-player').classList.contains('hidden');

function wtvClose() {
  clearInterval(W.epgT);
  if (window.api.liveSubsStop) lsubOff();
  $('#wtv-player').classList.remove('mini');
  W.token++;
  wtvStopMedia();
  window.api.wtvPlay(null);
  if (isFs) window.api.fullscreen(false);
  $('#wtv-player').classList.add('hidden');
  $('#wtv-side').classList.add('hidden');
  if (view.name === 'wtv') wtvUpdateGrid();
}

function wtvUpdateUI() {
  $('#wtv-play').textContent = wv.paused ? '▶' : '❚❚';
  $('#wtv-mute').textContent = $('#wtv-mute2').textContent = wv.muted || wv.volume === 0 ? '🔇' : '🔊';
  $('#wtv-vol').value = wv.muted ? 0 : wv.volume;
}

function wtvSideList() {
  const q = norm(W.pq || ''), ql = latin(q);
  const rows = [];
  W.list.forEach((c, i) => { if (!q || c._n.includes(q) || c._n.includes(ql)) rows.push(i); });
  const shown = q ? rows.slice(0, 400) : rows.slice(Math.max(0, W.cur - 150), Math.max(0, W.cur - 150) + 400);
  $('#wtv-side-list').innerHTML = shown.map(i => `<div class="wtv-row${i === W.cur ? ' cur' : ''}" data-wtv-p-i="${i}">${esc(W.list[i].name)}<small>${esc(wtvCountry(W.list[i].country))}</small></div>`).join('') ||
    '<div class="hint" style="padding:12px">Няма такъв канал.</div>';
  const cur = $('#wtv-side-list .cur'); if (cur && !q) cur.scrollIntoView({ block: 'center' });
}
function wtvToggleSide() {
  const s = $('#wtv-side');
  s.classList.toggle('hidden');
  if (s.classList.contains('hidden')) $('#wtv-pq').blur();
  else { W.pq = ''; $('#wtv-pq').value = ''; wtvSideList(); $('#wtv-pq').focus(); }
}

$('#wtv-player').addEventListener('click', async (ev) => {
  const t = ev.target.closest('button,[data-wtv-p-i]');
  if (!t) return;
  if (t.dataset.wtvPI !== undefined) return wtvOpen(+t.dataset.wtvPI);
  const a = t.dataset.wtvP || t.id;
  if (a === 'wtv-back') wtvMinimize();
  else if (a === 'wtv-close' || a === 'wtv-close2') wtvClose();
  else if (a === 'wtv-expand') wtvExpand();
  else if (a === 'wtv-rec') recMenuToggle();
  else if (a === 'wtv-ad') { lib.settings = await window.api.setSettings({ wtvAdblock: !wtvAdOn() }); toast(wtvAdOn() ? 'Блокирането на реклами е включено.' : 'Блокирането на реклами е изключено.'); wtvOpen(W.cur); }
  else if (a === 'wtv-mute2') { wv.muted = !wv.muted; if (!wv.muted && wv.volume === 0) wv.volume = 0.5; }
  else if (a === 'wtv-play') wv.paused ? wv.play().catch(() => {}) : wv.pause();
  else if (a === 'wtv-prev') wtvOpen(W.cur - 1);
  else if (a === 'wtv-next' || a === 'next') wtvOpen(W.cur + 1);
  else if (a === 'retry') wtvOpen(W.cur);
  else if (a === 'wtv-mute') { wv.muted = !wv.muted; if (!wv.muted && wv.volume === 0) wv.volume = 0.5; }
  else if (a === 'wtv-fs') window.api.fullscreen();
  else if (a === 'wtv-list') wtvToggleSide();
  else if (a === 'wtv-fav') { const on = await wtvToggleFav(W.list[W.cur]); t.textContent = on ? '★' : '☆'; toast(on ? 'Добавен в любими.' : 'Махнат от любими.'); }
});
$('#wtv-vol').addEventListener('input', (e) => { wv.volume = +e.target.value; wv.muted = wv.volume === 0; });
wv.addEventListener('dblclick', () => { if (!$('#wtv-player').classList.contains('mini')) window.api.fullscreen(); });
wv.addEventListener('click', () => {
  if ($('#wtv-player').classList.contains('mini')) return wtvExpand();
  wv.paused ? wv.play().catch(() => {}) : wv.pause();
});
// пускаш филм, сериал или радио — телевизията спира
$('#video').addEventListener('play', () => { if (wtvActive()) wtvClose(); });
{ const ra = $('#radio-audio'); if (ra) ra.addEventListener('play', () => { if (wtvActive()) wtvClose(); }); }

let wtvIdleT;
function wtvShowControls() {
  const p = $('#wtv-player');
  p.classList.remove('idle');
  clearTimeout(wtvIdleT);
  wtvIdleT = setTimeout(() => { if (!p.classList.contains('mini') && !wv.paused && $('#wtv-side').classList.contains('hidden') && $('#wtv-rec-menu').classList.contains('hidden')) p.classList.add('idle'); }, 2800);
}
$('#wtv-player').addEventListener('mousemove', wtvShowControls);

document.addEventListener('keydown', (e) => {
  if ($('#wtv-player').classList.contains('hidden') || $('#wtv-player').classList.contains('mini')) return;
  e.stopImmediatePropagation();
  if (e.target.id === 'wtv-pq' && !$('#wtv-side').classList.contains('hidden')) {
    if (e.key === 'Escape') wtvToggleSide();
    else if (e.key === 'Enter') { const first = $('#wtv-side-list [data-wtv-p-i]'); if (first) wtvOpen(+first.dataset.wtvPI); }
    else return;
    return e.preventDefault();
  }
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'k') wv.paused ? wv.play().catch(() => {}) : wv.pause();
  else if (k === 'pagedown' || k === 'n' || k === 'н') wtvOpen(W.cur + 1);
  else if (k === 'pageup' || k === 'p' || k === 'п') wtvOpen(W.cur - 1);
  else if (k === 'arrowup') { wv.volume = Math.min(1, wv.volume + 0.05); wv.muted = false; }
  else if (k === 'arrowdown') wv.volume = Math.max(0, wv.volume - 0.05);
  else if (k === 'f' || k === 'ф') window.api.fullscreen();
  else if (k === 'm' || k === 'м') wv.muted = !wv.muted;
  else if (k === 'l' || k === 'л') wtvToggleSide();
  else if (k === 'escape') { if (!$('#wtv-side').classList.contains('hidden')) wtvToggleSide(); else if (isFs) window.api.fullscreen(false); else wtvMinimize(); }
  else return;
  e.preventDefault(); wtvShowControls();
}, true);

// ---- 🇧🇬 AI субтитри на живо (само на компютъра) ------------------------------
// Звукът на канала се взима с captureStream() (така звукът в колоните не се пипа),
// свежда се до 16 kHz и отива към локалния модел, който връща български текст.
// Работи за каналите, пуснати през hls.js; закъснява няколко секунди спрямо говора.
const L = { on: false, ac: null, node: null, src: null, stream: null, acc: [], accN: 0, hideT: null, ready: false };
const lsubEl = () => $('#wtv-lsub');
function lsubStatus(s) { $('#wtv-lsub-st').textContent = s || ''; lsubEl().classList.toggle('hidden', !L.on); }
function lsubText(s) {
  clearTimeout(L.hideT);
  $('#wtv-lsub-text').textContent = s || '';
  if (s) L.hideT = setTimeout(() => { $('#wtv-lsub-text').textContent = ''; }, Math.min(9000, 3500 + s.length * 60));
}
function lsubDetach() {
  try { if (L.node) L.node.disconnect(); } catch {}
  try { if (L.src) L.src.disconnect(); } catch {}
  L.node = L.src = L.stream = null; L.acc = []; L.accN = 0;
}
function lsubAttach() {
  if (!L.on || !L.ready) return;
  lsubDetach();
  if (W.stages && W.stages[W.stage] !== 'hls') { lsubStatus('AI субтитрите работят само за канали, пуснати директно (не през ffmpeg).'); return; }
  let stream;
  try { stream = wv.captureStream ? wv.captureStream() : null; } catch { stream = null; }
  if (!stream || !stream.getAudioTracks().length) { lsubStatus('Не мога да чуя звука на този канал.'); return; }
  if (!L.ac) L.ac = new AudioContext();
  L.ac.resume().catch(() => {});
  const ratio = L.ac.sampleRate / 16000;
  L.stream = stream;
  L.src = L.ac.createMediaStreamSource(stream);
  L.node = L.ac.createScriptProcessor(4096, 1, 1);
  L.node.onaudioprocess = (e) => {
    if (!L.on || wv.paused) return;
    const x = e.inputBuffer.getChannelData(0);
    const n = Math.floor(x.length / ratio);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {   // средно от съседните отчети (прост нискочестотен филтър) и разреждане до 16 kHz
      const j = Math.floor(i * ratio), k = Math.max(j + 1, Math.min(x.length, Math.floor((i + 1) * ratio)));
      let s = 0; for (let m = j; m < k; m++) s += x[m];
      y[i] = s / (k - j);
    }
    L.acc.push(y); L.accN += n;
    if (L.accN >= 16000) {   // по ~1 сек
      const all = new Float32Array(L.accN); let o = 0;
      for (const b of L.acc) { all.set(b, o); o += b.length; }
      L.acc = []; L.accN = 0;
      window.api.liveSubsPush(all.buffer, wv.currentTime);
    }
  };
  // ScriptProcessor работи само ако е вързан към изхода; връща тишина, така че нищо не се чува двойно
  const mute = L.ac.createGain(); mute.gain.value = 0;
  L.src.connect(L.node); L.node.connect(mute); mute.connect(L.ac.destination);
  lsubStatus('');
}
function lsubOff() {
  if (!L.on && !L.ready) return;
  L.on = false; L.ready = false;
  $('#wtv-bgsub').classList.remove('on');
  lsubDetach(); lsubText(''); lsubStatus('');
  window.api.liveSubsStop();
}
async function lsubToggle() {
  L.on = !L.on;
  const b = $('#wtv-bgsub'); b.classList.toggle('on', L.on);
  if (!L.on) return lsubOff();
  lsubStatus('Пускам AI субтитрите…');
  const r = await window.api.liveSubsStart({});
  if (r && r.ready) { L.ready = true; lsubAttach(); }
}
if (window.api.liveSubsStart && window.api.on) {
  $('#wtv-bgsub').classList.remove('hidden');
  window.api.on('lsub:msg', (m) => {
    if (!m) return;
    if (m.status) lsubStatus(L.on ? m.status : '');
    if (m.ready) { L.ready = true; lsubStatus(''); lsubAttach(); toast('🇧🇬 AI субтитрите са готови. Закъсняват няколко секунди спрямо говора.'); }
    if (m.cue && L.on) lsubText(m.cue.text);
    if (m.error) { lsubStatus(m.error); }
    if (m.stopped) { L.ready = false; lsubDetach(); }
  });
  $('#wtv-bgsub').addEventListener('click', (ev) => { ev.stopPropagation(); lsubToggle(); });
  wv.addEventListener('playing', () => { if (L.on && L.ready && !L.node) lsubAttach(); });
  wv.addEventListener('emptied', () => { if (L.on) { lsubDetach(); lsubText(''); if (L.ready) window.api.liveSubsReset(); } });
}
