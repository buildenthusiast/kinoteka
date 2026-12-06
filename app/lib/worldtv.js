'use strict';
// World TV: публичният списък с канали на iptv-org (https://github.com/iptv-org/iptv).
// Плейлистата се тегли веднъж и се пази в папката с данни; обновява се на всеки 12 часа или с бутон.
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PLAYLIST_URL = 'https://iptv-org.github.io/iptv/index.m3u';
const MAX_AGE = 12 * 3600 * 1000;

function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    mod.get(url, { headers: { 'User-Agent': 'Kinoteka', 'Cache-Control': 'no-cache' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) { res.resume(); return resolve(get(new URL(res.headers.location, url).href, redirects - 1)); }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => res.statusCode === 200 ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Error('HTTP ' + res.statusCode)));
    }).on('error', reject).setTimeout(60000, function () { this.destroy(new Error('timeout')); });
  });
}

const attr = (line, name) => { const m = line.match(new RegExp('\\b' + name + '="([^"]*)"', 'i')); return m ? m[1].trim() : ''; };
const httpUrl = (u) => { try { const x = new URL(String(u).trim()); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };

// държавата от tvg-id: "BNT1.bg@SD" -> "BG" (iptv-org пише "uk" за Обединеното кралство)
function countryOf(id) {
  const m = String(id || '').match(/\.([a-z]{2})(?:@|$)/i);
  if (!m) return '';
  const c = m[1].toUpperCase();
  return c === 'UK' ? 'GB' : c;
}

function parse(text) {
  const out = [];
  let cur = null, opts = {};
  for (let line of String(text).split(/\r?\n/)) {
    line = line.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      // #EXTINF:-1 tvg-id="…" tvg-logo="…" group-title="…",Име на канала
      const head = line.match(/^#EXTINF:\s*-?[\d.]*((?:\s*[\w-]+="[^"]*")*)\s*,/i);
      let name = head ? line.slice(head[0].length) : line.slice(line.indexOf(',') + 1);
      const tags = [];
      name = name.replace(/\[([^\]]+)\]/g, (_m, t) => { tags.push(t.trim()); return ''; });
      const qm = name.match(/\((\d{3,4}[pi])\)/);
      if (qm) name = name.replace(qm[0], '');
      const tvgId = attr(line, 'tvg-id');
      cur = {
        name: name.replace(/\s+/g, ' ').trim(),
        tvgId,
        logo: httpUrl(attr(line, 'tvg-logo')) || '',
        groups: attr(line, 'group-title').split(';').map(s => s.trim()).filter(Boolean),
        country: countryOf(tvgId),
        quality: qm ? qm[1] : '',
        tags,
        referrer: attr(line, 'http-referrer'),
        ua: attr(line, 'http-user-agent')
      };
      opts = {};
    } else if (line.startsWith('#EXTVLCOPT:')) {
      const [k, ...v] = line.slice(11).split('=');
      opts[k.trim().toLowerCase()] = v.join('=').trim();
    } else if (!line.startsWith('#') && cur) {
      const url = httpUrl(line);
      if (url && cur.name) {
        if (opts['http-referrer']) cur.referrer = opts['http-referrer'];
        if (opts['http-user-agent']) cur.ua = opts['http-user-agent'];
        if (!cur.groups.length) cur.groups = ['Undefined'];
        cur.url = url;
        if (!cur.groups.includes('XXX')) out.push(cur);
      }
      cur = null; opts = {};
    }
  }
  return out;
}

// връща { channels, updated, fromCache, error? }
async function load(dataDir, force = false) { return withPaid(withSportBG(withOfficial(withHome(await loadRaw(dataDir, force))))); }
async function loadRaw(dataDir, force) {
  const file = path.join(dataDir, 'worldtv.m3u');
  let st = null;
  try { st = fs.statSync(file); } catch {}
  if (!force && st && Date.now() - st.mtimeMs < MAX_AGE) {
    return { channels: parse(fs.readFileSync(file, 'utf8')), updated: st.mtimeMs, fromCache: true };
  }
  try {
    const text = await get(PLAYLIST_URL);
    const channels = parse(text);
    if (!channels.length) throw new Error('празна плейлиста');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file);
    return { channels, updated: Date.now(), fromCache: false };
  } catch (e) {
    if (st) return { channels: parse(fs.readFileSync(file, 'utf8')), updated: st.mtimeMs, fromCache: true, error: e.message };
    return { channels: [], updated: 0, error: e.message };
  }
}

// ---- „Дом и ремонт (HGTV)“ -----------------------------------------------------
// Подбрани законни безплатни канали за ремонти, имоти и дом: HGTV Италия (безплатният
// ефирен канал на Warner Bros. Discovery) и официални FAST канали (Samsung TV Plus, Rakuten TV,
// Roku, Vizio, Xumo, Tubi), проверени, че тръгват от България. Слагат се в отделна категория
// HomeReno; ако iptv-org махне някой от тях, той пак се показва оттук.
const HOME_CAT = 'HomeReno';
const HOME = [
  ['HGTV (Italia)', 'https://streaming.aurora.enhanced.live/live/mpc/enl0eG1mLmVncmVzcy5mZDJ2eHI=/out/v1/IT_SIMULCAST/HGTV/CMAF/index.m3u8', 'HGTV.it@SD', 'IT'],
  ['Property Brothers', 'https://linear-684.frequency.stream/mt/vizio/684/hls/master/playlist.m3u8', '', 'US'],
  ['Property & Reno', 'https://linear-476.frequency.stream/dist/xumo/476/hls/master/playlist.m3u8', '', 'US'],
  ['Property & Reno', 'https://linear-476.frequency.stream/dist/glewedtv/476/hls/master/playlist.m3u8', '', 'US'],
  ['Flipping Nation', 'https://d3795432.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/U2Ftc3VuZy1nYl9GbGlwcGluZ05hdGlvbl9ITFM/playlist.m3u8', '', 'GB'],
  ['Flipping Nation', 'https://a64543d5.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/UmFrdXRlblRWLWdiX0ZsaXBwaW5nTmF0aW9uX0hMUw/playlist.m3u8', '', 'GB'],
  ['Flipping Nation', 'https://d21mkcgtx2frod.cloudfront.net/v1/aenetworks_flippingnation_1/samsungheadend_us/latest/main/hls/playlist.m3u8', '', 'US'],
  ['Tiny House Nation', 'https://adf47c43.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/U2Ftc3VuZy1nYl9UaW55SG91c2VOYXRpb25fSExT/playlist.m3u8', 'TinyHouseNation.us@SD', 'GB'],
  ['Tiny House Nation', 'https://42bea5f2.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/Vml6aW9fVGlueUhvdXNlTmF0aW9uX0hMUw/playlist.m3u8', 'TinyHouseNation.us@SD', 'US'],
  ['Homes Under the Hammer', 'https://all3media-homes-under-the-hammer-1-gb.samsung.wurl.tv/playlist.m3u8', 'HomesUnderHammer.us@UK', 'GB'],
  ['Homes Under the Hammer', 'https://all3media-homes-under-the-hammer-1-gb.rakuten.wurl.tv/playlist.m3u8', 'HomesUnderHammer.us@UK', 'GB'],
  ['This Old House', 'https://thisoldhouse-2-us.roku.wurl.tv/playlist.m3u8', 'ThisOldHouse.us@SD', 'US'],
  ['Home.Made.Nation', 'https://3cfa9d89.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/Vml6aW9fTGl2ZWx5UGxhY2VfSExT/playlist.m3u8', 'HomeMadeNation.us@SD', 'US'],
  ['At Home with Family Handyman', 'https://4279a62a.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/Vml6aW9fQXRIb21ld2l0aEZhbWlseUhhbmR5bWFuX0hMUw/playlist.m3u8', 'AtHomewithFamilyHandyman.us@SD', 'US'],
  ['At Home with Family Handyman', 'https://linear-458.frequency.stream/dist/xumo/458/hls/master/playlist.m3u8', 'AtHomewithFamilyHandyman.us@SD', 'US'],
  ['Homeful', 'https://amg01515-blueskyeenterta-homefulusa-vizious-lreuq.amagi.tv/playlist/amg01515-blueskyeenterta-homefulusa-vizious/playlist.m3u8', 'Homeful.ca@US', 'US'],
  ['Homeful', 'https://amg00090-blueantllc-homefull-xumo-rn9cd.amagi.tv/playlist.m3u8', 'Homeful.ca@US', 'US'],
  ['Homeful', 'https://aegis-cloudfront-1.tubi.video/9f31e187-3d43-4ed0-81ba-63bd3bc560aa/playlist.m3u8', 'Homeful.ca@US', 'US'],
  ['Gardening with Monty Don', 'https://all3media-gardening-with-monty-don-us.vizio.wurl.tv/playlist.m3u8', '', 'US'],
  ['Gardening with Monty Don', 'https://aegis-cloudfront-1.tubi.video/b82a751c-18e0-417c-92c1-d476319da423/playlist.m3u8', '', 'US']
];
// и всички други канали с такива имена, които идват от официалните FAST платформи
const HOME_NAME = /\b(hgtv|property brothers|property & reno|flipping nation|tiny house nation|homes under (the )?hammer|this old house|home\.made\.nation|family handyman|homeful|monty don|home refresh|million dollar dream home|ultimate builds|home crashers|magnolia|tastemade home|bbc home|epic gardening)\b/i;
const FAST_HOST = /(\.amagi\.tv|\.wurl\.(tv|com)|\.frequency\.stream|\.fast\.nbcuni\.com|tubi\.(video|io)|streaming\.aurora\.enhanced\.live)$/i;
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
function withHome(r) {
  if (!r || !Array.isArray(r.channels)) return r;
  const byUrl = new Map(r.channels.map(c => [c.url, c]));
  const extra = [];
  for (const [name, url, tvgId, country] of HOME) {
    let c = byUrl.get(url);
    if (!c) { c = { name, tvgId, logo: '', groups: ['Lifestyle'], country, quality: '', tags: [], referrer: '', ua: '', url }; extra.push(c); byUrl.set(url, c); }
    c.home = true;
  }
  for (const c of r.channels) if (!c.home && HOME_NAME.test(c.name) && FAST_HOST.test(hostOf(c.url))) c.home = true;
  for (const c of [...r.channels, ...extra]) if (c.home && !c.groups.includes(HOME_CAT)) c.groups = [HOME_CAT, ...c.groups];
  return { ...r, channels: [...extra, ...r.channels] };
}

// ---- безплатни канали от официалните сайтове на телевизиите ----------------------
// Канали, които ги няма в iptv-org, но телевизията сама ги излъчва безплатно на сайта си.
// [име, поток, tvg-id, държава, категория, други имена за търсачката, официална страница]
const OFFICIAL = [
  ['Евроком', 'https://ektzarevets.invivo.bg/EVROKOM_HD/video.m3u8', 'Evrokom.bg@SD', 'BG', 'General', 'Evrokom Eurocom', 'https://eurocom.bg/live/']
];
// други имена на канали, които вече са в списъка (за да се намират и по старото име)
const AKA = [
  [/^NOW$/i, 'TR', 'FOX TV Fox Turkiye']
];
function withOfficial(r) {
  if (!r || !Array.isArray(r.channels)) return r;
  const have = new Set(r.channels.map(c => c.url));
  const extra = OFFICIAL.filter(([, url]) => !have.has(url)).map(([name, url, tvgId, country, cat, aka, site]) =>
    ({ name, tvgId, logo: '', groups: [cat], country, quality: '', tags: [], referrer: '', ua: '', url, aka, site }));
  for (const c of r.channels) for (const [re, country, aka] of AKA) if (c.country === country && re.test(c.name)) c.aka = aka;
  return { ...r, channels: [...extra, ...r.channels] };
}

// ---- спорт на български -------------------------------------------------------------
// Единственият безплатен и законен спортен канал на български е БНТ 3 (обществената телевизия,
// безплатно по ефира и на tv.bnt.bg/bnt3, само от България). iptv-org го води като „общ“, затова тук
// се слага и в категория Спорт. Каналите на БНТ се намират и като „БНТ“ на кирилица.
const BNT_AKA = { 'BNT1.bg': 'БНТ 1', 'BNT2.bg': 'БНТ 2', 'BNT3.bg': 'БНТ 3 спорт', 'BNT4.bg': 'БНТ 4' };
const BNT_SITE = { 'BNT1.bg': 'https://tv.bnt.bg/bnt1', 'BNT2.bg': 'https://tv.bnt.bg/bnt2', 'BNT3.bg': 'https://tv.bnt.bg/bnt3', 'BNT4.bg': 'https://tv.bnt.bg/bnt4' };
// Платените спортни канали (Диема Спорт, Max Sport, RING, Vivacom Arena) нямат безплатен законен поток.
// Адресите им в iptv-org са чужди препредавания без лиценз, затова не се показват.
const PAY_SPORT_BG = /^(DiemaSport\d?|MaxSport\d?|RING|VivacomArena|NovaSport)\.bg(@|$)/i;
function withSportBG(r) {
  if (!r || !Array.isArray(r.channels)) return r;
  const channels = r.channels.filter(c => !(c.country === 'BG' && PAY_SPORT_BG.test(c.tvgId || '')));
  for (const c of channels) {
    const key = String(c.tvgId || '').split('@')[0];
    if (!BNT_AKA[key]) continue;
    c.aka = [c.aka, BNT_AKA[key]].filter(Boolean).join(' ');
    c.site = c.site || BNT_SITE[key];
    if (key === 'BNT3.bg' && !c.groups.includes('Sports')) c.groups = ['Sports', ...c.groups];
  }
  return { ...r, channels };
}

// ---- платени канали с официален сайт ----------------------------------------------
// Диема Спорт 1/2/3 нямат законен безплатен поток. Показват се в БГ списъка, но не се пускат
// в програмата: натискането отваря официалната услуга Diema Xtra, където се влиза с абонамент.
const DIEMA_XTRA = 'https://diemaxtra.nova.bg/';
const PAID = [
  ['Диема Спорт', 'DiemaSport.bg@SD', 'diema-sport'],
  ['Диема Спорт 2', 'DiemaSport2.bg@SD', 'diema-sport-2'],
  ['Диема Спорт 3', 'DiemaSport3.bg@SD', 'diema-sport-3']
];
function withPaid(r) {
  if (!r || !Array.isArray(r.channels)) return r;
  const paid = PAID.map(([name, tvgId, key]) => ({ name, tvgId, logo: '', groups: ['Sports'], country: 'BG', quality: '', tags: ['абонамент · Diema Xtra'],
    referrer: '', ua: '', url: DIEMA_XTRA + '#' + key, external: true }));
  return { ...r, channels: [...paid, ...r.channels] };
}

// ---- проверка дали каналът отговаря (за скриване на мъртвите) -----------------
// Резултатите се пазят 24 часа. „Мъртъв“ = грешка/отказ (вкл. 403 — най-често блокиран за държавата).
const HEALTH_AGE = 24 * 3600 * 1000;
let health = null, healthFile = null, healthSaveT = null;
function healthLoad(dataDir) {
  if (health) return health;
  healthFile = path.join(dataDir, 'worldtv-health.json');
  try { health = JSON.parse(fs.readFileSync(healthFile, 'utf8')); } catch { health = {}; }
  const now = Date.now();
  for (const k in health) if (now - health[k].t > HEALTH_AGE) delete health[k];
  return health;
}
function healthSave() {
  clearTimeout(healthSaveT);
  healthSaveT = setTimeout(() => { try { fs.writeFileSync(healthFile, JSON.stringify(health)); } catch {} }, 2000);
}
function probe(ch) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (ok) => { if (!done) { done = true; resolve(ok); } };
    const go = (url, left) => {
      let req;
      try {
        const headers = { 'User-Agent': ch.ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' };
        if (ch.referrer) headers.Referer = ch.referrer;
        req = (url.startsWith('https:') ? https : http).get(url, { headers, timeout: 8000 }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && left > 0) { res.resume(); return go(new URL(res.headers.location, url).href, left - 1); }
          if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return fin(false); }
          let got = '';
          res.on('data', (c) => { got += c.toString('latin1'); if (got.length > 2048) { res.destroy(); fin(!/\.m3u8?(\?|$)/i.test(url) || got.includes('#EXTM3U')); } });
          res.on('end', () => fin(got.length > 0 && (!/\.m3u8?(\?|$)/i.test(url) || got.includes('#EXTM3U'))));
          res.on('error', () => fin(got.length > 0));
        });
      } catch { return fin(false); }
      req.on('timeout', () => { req.destroy(); fin(false); });
      req.on('error', () => fin(false));
    };
    go(ch.url, 4);
  });
}
// chans: [{url, ua, referrer}] -> { url: true/false }
async function check(dataDir, chans) {
  const h = healthLoad(dataDir), out = {}, todo = [];
  for (const c of chans) { const u = httpUrl(c.url); if (!u) continue; if (u.startsWith(DIEMA_XTRA)) { out[u] = true; continue; } if (h[u]) out[u] = h[u].ok; else todo.push({ ...c, url: u }); }
  let i = 0;
  const worker = async () => { while (i < todo.length) { const c = todo[i++]; const ok = await probe(c); h[c.url] = { ok, t: Date.now() }; out[c.url] = ok; } };
  await Promise.all(Array.from({ length: 10 }, worker));
  if (todo.length) healthSave();
  return out;
}
function known(dataDir) { const h = healthLoad(dataDir), out = {}; for (const k in h) out[k] = h[k].ok; return out; }
function mark(dataDir, url, ok) { const h = healthLoad(dataDir); h[url] = { ok, t: Date.now() }; healthSave(); }

module.exports = { parse, load, withHome, withSportBG, HOME, HOME_CAT, countryOf, httpUrl, check, known, mark, PLAYLIST_URL };
