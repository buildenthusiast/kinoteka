'use strict';
// =========================================================================
// window.api за телефона — същите методи като preload.js на компютърната версия,
// но вместо Electron/main.js работят направо тук, с кода от app/lib.
// Няма локална библиотека (филми/сериали от папки), записи и ffmpeg.
// =========================================================================
const fs = require('fs');
const native = require('./native');
const store = require('./store');
const radio = require('../../app/lib/radio');
const worldtv = require('../../app/lib/worldtv');
const myPl = require('../../app/lib/myplaylists');
const epg = require('../../app/lib/epg');
// телефонът има малко памет: най-много 2 разчетени файла с програмата, до 12 MB, без копие в паметта
epg.setLimits({ maxFiles: 2, maxBytes: 12 * 1024 * 1024, diskCache: false });
const stremio = require('../../app/lib/stremio');
const media = require('../../app/lib/media');
const stations = require('../../app/lib/radio-stations.json');
const updater = require('./updater');

const DATA = '/data';
fs.seed('/app/lib/radio-stations.json', JSON.stringify(stations));

// ---- данни ------------------------------------------------------------------
let db = { progress: {}, stats: { total: 0, byItem: {}, byDay: {} }, settings: {} };
function normalize() {
  db.settings = Object.assign({ autoNext: true, subSize: 100, favs: [], watch: [] }, db.settings);
  db.stats = Object.assign({ total: 0, byItem: {}, byDay: {} }, db.stats);
  db.progress = db.progress || {};
  if (!Array.isArray(db.profiles) || !db.profiles.length) db.profiles = [{ id: 'main', name: 'Аз', color: '#f5b83d' }];
  if (!db.profiles.some(p => p.id === db.curProfile)) db.curProfile = db.profiles[0].id;
  db.profileData = db.profileData || {};
}
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => store.set('db', JSON.parse(JSON.stringify(db))).catch(() => {}), 300); }
const domReady = new Promise(r => document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', r, { once: true }) : r());
const ready = (async () => {
  await fs.preload();
  try { const d = await store.get('db'); if (d) db = d; } catch {}
  normalize();
})();
const whenReady = () => Promise.all([ready, domReady]);

// ---- събития към интерфейса -------------------------------------------------
const listeners = {};
function notify(ch, payload) { for (const f of (listeners[ch] || []).slice()) { try { f(payload); } catch (e) { console.error(e); } } }

function libraryForRenderer() {
  return { folders: [], movies: [], series: [], settings: db.settings, stats: db.stats, progress: db.progress, profiles: db.profiles, curProfile: db.curProfile, mobile: true };
}

// ---- профили (както в main.js) ---------------------------------------------
const PROFILE_KEYS = ['favs', 'watch', 'contHidden', 'wtvFavs', 'wtvRecent', 'radioFavs'];
function stashProfile() {
  const d = { progress: db.progress, stats: db.stats };
  for (const k of PROFILE_KEYS) d[k] = db.settings[k];
  db.profileData[db.curProfile] = d;
}
function loadProfile(id) {
  const d = db.profileData[id] || {};
  db.progress = d.progress || {};
  db.stats = Object.assign({ total: 0, byItem: {}, byDay: {} }, d.stats);
  for (const k of PROFILE_KEYS) db.settings[k] = d[k] !== undefined ? d[k] : (k === 'contHidden' ? {} : []);
  delete db.profileData[id];
  db.curProfile = id;
}

// ---- онлайн видео -----------------------------------------------------------
const webItems = new Map();
const LANGS3 = { bul: 'Български', eng: 'Английски', rus: 'Руски', ger: 'Немски', fre: 'Френски', spa: 'Испански', ita: 'Италиански', tur: 'Турски', gre: 'Гръцки', ell: 'Гръцки', srp: 'Сръбски', scc: 'Сръбски', mac: 'Македонски', rum: 'Румънски', ron: 'Румънски' };
const hashId = (s) => require('crypto').createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const stOut = () => ({ addons: stremio.all(db).map(stremio.summary), catalogs: stremio.catalogs(db) });
const setStreamHeaders = (h) => native.call('setStreamHeaders', { headers: h || {} });

// ---- World TV ---------------------------------------------------------------
let wtvCache = null;

// ---- обновления -------------------------------------------------------------
let updateInfo = null;
async function checkUpdate(manual) {
  // Play версията се обновява само през Google Play.
  if (typeof window !== 'undefined' && window.KINO_STORE === 'play') return { update: false };
  try {
    const cur = await version();
    const r = await updater.check(cur);
    if (r.update) { updateInfo = r; notify('apk-update', r); }
    else if (manual) notify('toast', `Имаш последната версия (${cur}).`);
    return r;
  } catch (e) {
    if (manual) notify('toast', 'Не мога да проверя за обновления: ' + e.message);
    return { update: false, error: e.message };
  }
}
let verP = null;
function version() {
  if (!verP) verP = native.call('appInfo').then(r => (r && r.version) || require('../package.json').version);
  return verP;
}

let fsOn = false;
async function fullscreen(v) {
  const on = v === undefined ? !fsOn : !!v;
  if (on === fsOn) return fsOn;
  fsOn = on;
  await native.call('setFullscreen', { on });
  notify('fullscreen', fsOn);
  return fsOn;
}

const api = {
  // библиотека / настройки
  getLibrary: async () => { await whenReady(); return libraryForRenderer(); },
  addFolder: async () => false,
  removeFolder: async () => true,
  rescan: async () => true,
  setSettings: async (s) => { await ready; db.settings = Object.assign(db.settings, s || {}); save(); return db.settings; },
  profileSwitch: async (id) => {
    await ready;
    if (id !== db.curProfile && db.profiles.some(p => p.id === id)) { stashProfile(); loadProfile(id); save(); }
    return libraryForRenderer();
  },
  profileSave: async (p) => {
    await ready;
    const name = String((p && p.name) || '').trim().slice(0, 30);
    if (!name) return { error: 'Въведи име.' };
    const ex = db.profiles.find(x => x.id === p.id);
    if (ex) Object.assign(ex, { name, kids: !!p.kids });
    else db.profiles.push({ id: 'p' + Date.now().toString(36), name, kids: !!p.kids, color: ['#5aa9e6', '#7fc8a9', '#e86a92', '#b28dff', '#ff9f43'][db.profiles.length % 5] });
    save();
    return libraryForRenderer();
  },
  profileRemove: async (id) => {
    await ready;
    if (db.profiles.length < 2 || !db.profiles.some(p => p.id === id)) return libraryForRenderer();
    if (id === db.curProfile) loadProfile(db.profiles.find(p => p.id !== id).id);
    db.profiles = db.profiles.filter(p => p.id !== id);
    delete db.profileData[id];
    save();
    return libraryForRenderer();
  },
  setProgress: async ({ id, pos, dur, done }) => {
    const p = db.progress[id] || {};
    if (pos !== undefined) p.pos = pos;
    if (dur) p.dur = dur;
    if (done !== undefined) p.done = done;
    p.at = Date.now();
    db.progress[id] = p; save();
    return p;
  },
  addStats: async ({ id, secs }) => {
    if (!(secs > 0) || secs > 600) return;
    const day = new Date().toISOString().slice(0, 10);
    db.stats.total += secs;
    db.stats.byItem[id] = (db.stats.byItem[id] || 0) + secs;
    db.stats.byDay[day] = (db.stats.byDay[day] || 0) + secs;
    save();
  },

  // плейър (само онлайн видео)
  open: async (id) => {
    const w = webItems.get(id); if (!w) return null;
    const isHls = /\.m3u8(\?|$)/i.test(w.url);
    await setStreamHeaders(w.headers);
    native.call('keepAwake', { on: true });
    return {
      id, file: w.url, name: w.title, web: true, headers: w.headers,
      info: { duration: 0, format: isHls ? 'hls' : '', video: {}, audio: [], subs: [], unknown: true },
      hls: isHls ? w.url : null,
      direct: !isHls,
      directUrl: w.url,
      streamUrl: 'data:text/plain,unsupported?',
      externalSubs: w.subs.map((s, i) => ({ i, label: s.label, lang: s.lang }))
    };
  },
  subs: async ({ id, kind, index }) => {
    const w = webItems.get(id), s = w && kind === 'ext' && w.subs[index];
    if (!s) return [];
    try {
      const r = await native.request(s.url, { timeout: 20000 });
      if (r.status !== 200) return [];
      let buf = Buffer.from(r.body.buffer, r.body.byteOffset, r.body.byteLength);
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = require('zlib').gunzipSync(buf);
      const text = media.decodeText(buf);
      return /^\s*\[Script Info\]/i.test(text) ? media.parseAss(text) : media.parseSrtVtt(text);
    } catch { return []; }
  },
  loadSubFile: async () => null,
  stop: async () => { setStreamHeaders({}); native.call('keepAwake', { on: false }); return true; },
  intro: async () => null,
  searchSubs: async () => ({ error: 'Субтитрите за онлайн филмите идват от добавките (напр. OpenSubtitles v3).' }),
  downloadSubs: async () => ({ error: 'не се поддържа на телефона' }),
  autosyncSubs: async () => ({ error: 'не работи за онлайн филми — използвай закъснението в менюто' }),
  showFile: async () => {},
  openExternal: async (url) => { if (/^https?:\/\//.test(url)) { if (native.isNative) native.call('openUrl', { url }); else window.open(url, '_blank'); } },
  fullscreen,
  restart: async () => location.reload(),
  version,
  checkUpdate: () => checkUpdate(true),
  installUpdate: async () => {
    if (!updateInfo) return { error: 'няма обновление' };
    if (!native.isNative) { window.open(updateInfo.page, '_blank'); return {}; }
    try { return (await native.Kino.installApk({ url: updateInfo.apk })) || {}; } catch (e) { return { error: e.message }; }
  },

  // World TV
  wtvList: async (force) => {
    await ready;
    if (!wtvCache || force) {
      const r = await worldtv.load(DATA, !!force);
      if (r.channels.length || !wtvCache) wtvCache = r;
      else wtvCache = { ...wtvCache, error: r.error };
    }
    return wtvCache;
  },
  wtvPlay: async (ch) => {
    if (!ch) { await setStreamHeaders({}); native.call('keepAwake', { on: false }); native.call('playback', { on: false }); return null; }
    const h = {};
    const ref = worldtv.httpUrl(ch.referrer);
    if (ref) h.Referer = ref;
    if (ch.ua) h['User-Agent'] = String(ch.ua).slice(0, 300);
    await setStreamHeaders(h);
    native.call('keepAwake', { on: true });
    native.call('playback', { on: true, title: ch.name || 'World TV', text: 'World TV' });
    return { liveUrl: 'native' };   // последен опит: вграденият плейър (вж. nativePlayer)
  },
  wtvCheck: async (chans) => { await ready; return worldtv.check(DATA, Array.isArray(chans) ? chans.slice(0, 200) : []); },
  wtvHealth: async () => { await ready; return worldtv.known(DATA); },
  wtvMark: async ({ url, ok }) => { await ready; return worldtv.mark(DATA, String(url), !!ok); },
  wtvEpg: async (ch) => { try { await ready; return await epg.forChannel(DATA, ch || {}); } catch { return null; } },
  myPlList: async () => { await ready; return myPl.list(DATA); },
  myPlAdd: async (o) => { await ready; return myPl.add(DATA, o || {}); },
  myPlRefresh: async (id) => { await ready; return myPl.refresh(DATA, String(id)); },
  myPlRemove: async (id) => { await ready; return myPl.remove(DATA, String(id)); },
  myPlRename: async (id, name) => { await ready; return myPl.rename(DATA, String(id), name); },

  // записи — няма на телефона
  recState: async () => ({ recs: [], rules: [], upcoming: [], once: [], dir: '' }),
  recNow: async () => ({ error: 'Записът не се поддържа на телефона.' }),
  recStop: async () => true, recAddRule: async () => ({}), recRemoveRule: async () => ({}), recRuleRepeats: async () => ({}),
  recOnce: async () => ({}), recSkip: async () => ({}), recRefresh: async () => ({ recs: [], rules: [], upcoming: [] }), recRemove: async () => ({}),
  recCut: async () => ({}), recShow: async () => {}, recPlay: async () => null, recDir: async () => null, recTitles: async () => [],

  // онлайн филми (добавки на Stremio + Plex/Pluto TV/Tubi)
  stAddons: async () => { await ready; await stremio.ensureDefaults(db, save); return stOut(); },
  stAdd: async (url) => { await ready; try { await stremio.add(db, save, url); } catch (e) { return { error: e.message }; } return stOut(); },
  stRemove: async (url) => { stremio.remove(db, save, url); return stOut(); },
  stDefaults: async () => { await stremio.restoreDefaults(db, save); return stOut(); },
  stRefresh: async () => { await stremio.refreshManifests(db, save); return stOut(); },
  stCatalog: async (q) => { try { return { metas: await stremio.catalog(db, q || {}) }; } catch (e) { return { error: e.message, metas: [] }; } },
  stMeta: async (q) => { try { return { meta: await stremio.meta(db, q || {}) }; } catch (e) { return { error: e.message }; } },
  stStreams: async (q) => { try { return await stremio.streams(db, q || {}); } catch (e) { return { error: e.message, results: [] }; } },
  stPrepare: async (o) => {
    if (!o || !/^https?:\/\//i.test(o.url || '')) return { error: 'Невалиден адрес.' };
    const id = 'web:' + hashId(o.videoId || o.url);
    let subs = [];
    if (o.type && o.videoId) { try { subs = await stremio.subtitles(db, { type: o.type, id: o.videoId }); } catch {} }
    subs = [...(o.subtitles || []).map(s => ({ ...s, addon: 'Потокът' })), ...subs].filter(s => s && /^https?:\/\//i.test(s.url || ''));
    const bg = (s) => /^(bul|bg)$/i.test(s.lang) ? 0 : 1;
    subs.sort((a, b) => bg(a) - bg(b));
    const seen = {};
    subs = subs.slice(0, 60).map(s => { const l = LANGS3[(s.lang || '').toLowerCase()] || s.lang || 'Субтитри'; seen[l] = (seen[l] || 0) + 1; return { url: s.url, lang: /^(bul|bg)$/i.test(s.lang) ? 'bul' : s.lang, label: `${l} ${seen[l]}${s.addon ? ' · ' + s.addon : ''}` }; });
    webItems.set(id, { url: o.url, headers: o.headers && typeof o.headers === 'object' ? o.headers : {}, title: String(o.title || ''), subs });
    return { id };
  },

  // радио
  radioList: async () => ({ stations: radio.list() }),
  radioResolve: async (slug, force) => { await ready; const r = await radio.resolve(DATA, String(slug || ''), !!force); r.live = []; return r; },

  on: (ch, fn) => { (listeners[ch] = listeners[ch] || []).push(fn); return () => { listeners[ch] = (listeners[ch] || []).filter(f => f !== fn); }; },
  // само за телефона
  // вграденият плейър на Android (ExoPlayer) за потоци, които WebView не пуска
  nativePlayer: async ({ url, title, referrer, ua, headers, hls, startMs }) => {
    if (window.radioAudio && !window.radioAudio.paused) window.radioAudio.pause();   // филм/телевизия → радиото спира
    if (!native.isNative) return { error: 'Вграденият плейър е само на телефона.' };
    const h = { ...(headers || {}) };
    const ref = worldtv.httpUrl(referrer);
    if (ref) h.Referer = ref;
    if (ua) h['User-Agent'] = String(ua).slice(0, 300);
    try { return (await native.Kino.playNative({ url, title: title || '', headers: h, hls: !!hls, startMs: Math.max(0, Math.round(startMs || 0)) })) || {}; }
    catch (e) { return { error: e.message || 'грешка' }; }
  },
  native: native.call,
  isNative: native.isNative,
  onNative: (ev, fn) => { if (native.Kino) native.Kino.addListener(ev, fn); },
  onBack: (fn) => { if (native.App) native.App.addListener('backButton', fn); },
  minimize: () => native.App ? native.App.minimizeApp().catch(() => {}) : null
};
window.api = api;
// радиото на телефона свири в родния плейър (вижте radio-audio.js)
if (native.isNative) window.radioAudio = require('./radio-audio').create();

// проверка за нова версия при пускане и на всеки 3 часа
setTimeout(() => checkUpdate(false), 6000);
setInterval(() => checkUpdate(false), 3 * 3600 * 1000);
