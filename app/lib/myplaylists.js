'use strict';
// „Мои плейлисти“: плейлисти (.m3u / .m3u8) и единични потоци, които потребителят добавя сам —
// по адрес или от файл, както във VLC. Програмата не идва с никакви такива списъци; пазят се в
// myplaylists.json в папката с данни (заедно с последно изтегленото съдържание, за да работят и офлайн).
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const worldtv = require('./worldtv');

const MAX_TEXT = 20 * 1024 * 1024;
const MAX_LISTS = 50;
const FILE = (dataDir) => path.join(dataDir, 'myplaylists.json');

function read(dataDir) {
  try { const d = JSON.parse(fs.readFileSync(FILE(dataDir), 'utf8')); return Array.isArray(d.lists) ? d.lists : []; } catch { return []; }
}
function write(dataDir, lists) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(FILE(dataDir) + '.tmp', JSON.stringify({ lists })); fs.renameSync(FILE(dataDir) + '.tmp', FILE(dataDir));
}

// HLS поток (а не списък с канали): има тагове #EXT-X-… и няма #EXTINF с имена на канали
const isHlsStream = (text) => /^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE|VERSION|INDEPENDENT-SEGMENTS)/m.test(text);
const nameFromUrl = (u) => { try { const x = new URL(u); const f = decodeURIComponent(x.pathname.split('/').filter(Boolean).pop() || ''); return (f && !/^(index|playlist|master|live|stream|chunklist|mono)\.m3u8?$/i.test(f) ? f.replace(/\.[a-z0-9]{2,5}$/i, '') + ' · ' : '') + x.hostname; } catch { return String(u).slice(0, 60); } };

// превръща текста в канали; редовете с адрес без #EXTINF също стават канали, относителните адреси
// се допълват спрямо адреса на плейлистата
function parseText(text, base) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/);
  const out = [];
  let hasInf = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#')) { if (l.startsWith('#EXTINF')) hasInf = true; out.push(l); continue; }
    let u = l;
    if (base && !/^[a-z][a-z0-9+.-]*:/i.test(l)) { try { u = new URL(l, base).href; } catch {} }
    if (!hasInf) out.push('#EXTINF:-1,' + nameFromUrl(u));
    out.push(u); hasInf = false;
  }
  return worldtv.parse(out.join('\n'));
}

function cleanName(s, fallback) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 80) || fallback; }

// { url } или { text, fileName }; name е по желание
async function add(dataDir, o = {}) {
  const lists = read(dataDir);
  if (lists.length >= MAX_LISTS) return { error: `Може да има най-много ${MAX_LISTS} плейлисти.` };
  const id = 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let item;
  if (o.url) {
    const url = worldtv.httpUrl(o.url);
    if (!url) return { error: 'Адресът трябва да започва с http:// или https://' };
    if (lists.some(l => l.url === url)) return { error: 'Този адрес вече е добавен.' };
    item = { id, url, name: cleanName(o.name, nameFromUrl(url)), added: Date.now() };
    const r = await fetchInto(item);
    if (r.error) return { error: r.error };
  } else if (typeof o.text === 'string') {
    if (o.text.length > MAX_TEXT) return { error: 'Файлът е твърде голям (над 20 MB).' };
    if (isHlsStream(o.text) && !/#EXTINF:[^\n]*,\s*\S/.test(o.text.replace(/#EXT-X-[^\n]*/g, '')))
      return { error: 'Това е файл от самия поток, не списък с канали. Добави го по адрес (https://…/….m3u8).' };
    const channels = parseText(o.text);
    if (!channels.length) return { error: 'Във файла няма канали с адреси http(s).' };
    item = { id, file: cleanName(o.fileName, 'плейлиста.m3u'), name: cleanName(o.name, cleanName(o.fileName, 'Моя плейлиста').replace(/\.m3u8?$/i, '')), text: o.text, updated: Date.now(), added: Date.now() };
  } else return { error: 'Няма какво да добавя.' };
  lists.push(item);
  write(dataDir, lists);
  return { ok: true, id, count: channelsOf(item).length };
}

// тегли най-много MAX_TEXT байта; видео/аудио отговор не се тегли (това е поток, не списък)
const STREAM_EXT = /\.(mpd|mp4|m4v|ts|webm|mkv|mov|mp3|aac|m4a|ogg|flv)(\?|#|$)/i;
function getText(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' }, timeout: 30000, maxBytes: MAX_TEXT + 1 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) { res.resume(); return resolve(getText(new URL(res.headers.location, url).href, redirects - 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const type = String(res.headers['content-type'] || '').toLowerCase();
      if (/^(video|audio)\//.test(type) && !/mpegurl/.test(type)) { res.destroy(); return resolve({ media: true }); }
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n > MAX_TEXT) { res.destroy(); return reject(new Error('над 20 MB')); } chunks.push(c); });
      res.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('няма отговор')));
    req.on('error', reject);
  });
}

// тегли адреса: списък с канали -> пазим текста; поток (HLS/видео) -> единичен канал
async function fetchInto(item) {
  if (STREAM_EXT.test(item.url)) { item.stream = true; item.updated = Date.now(); return {}; }
  let r;
  try { r = await getText(item.url); } catch (e) { return { error: 'Не мога да изтегля адреса: ' + e.message }; }
  const text = r.text || '';
  const head = text.slice(0, 8192);
  // HLS поток или видео — добавя се като един канал
  if (r.media || isHlsStream(head) || !/#EXTM3U|#EXTINF|^\s*https?:\/\//im.test(head)) {
    if (!r.media && !isHlsStream(head) && /<html|<!doctype/i.test(head)) return { error: 'Адресът е уеб страница, а не плейлиста или поток.' };
    item.stream = true; delete item.text; item.updated = Date.now(); return {};
  }
  const ch = parseText(text, item.url);
  if (!ch.length) return { error: 'В плейлистата няма канали с адреси http(s).' };
  item.stream = false; item.text = text; item.updated = Date.now();
  return {};
}

async function refresh(dataDir, id) {
  const lists = read(dataDir), item = lists.find(l => l.id === id);
  if (!item) return { error: 'Няма такава плейлиста.' };
  if (!item.url) return { ok: true };   // от файл — няма откъде да се обнови
  const r = await fetchInto(item);
  if (r.error) item.error = r.error; else delete item.error;
  write(dataDir, lists);
  return r.error ? { error: r.error } : { ok: true, count: channelsOf(item).length };
}

function remove(dataDir, id) { write(dataDir, read(dataDir).filter(l => l.id !== id)); return { ok: true }; }
function rename(dataDir, id, name) {
  const lists = read(dataDir), item = lists.find(l => l.id === id);
  if (item) { item.name = cleanName(name, item.name); write(dataDir, lists); }
  return { ok: !!item };
}

function channelsOf(item) {
  if (item.stream) return [{ name: item.name, tvgId: '', logo: '', groups: ['Undefined'], country: '', quality: '', tags: [], referrer: '', ua: '', url: item.url }];
  return item.text ? parseText(item.text, item.url) : [];
}

// за интерфейса: плейлистите (без текста) и всичките им канали, отбелязани с mine = id
function list(dataDir) {
  const lists = read(dataDir), channels = [];
  const out = lists.map(l => {
    let ch = [];
    try { ch = channelsOf(l); } catch {}
    const seen = new Set();
    for (const c of ch) { if (seen.has(c.url)) continue; seen.add(c.url); c.mine = l.id; c.mineName = l.name; channels.push(c); }
    return { id: l.id, name: l.name, url: l.url || '', file: l.file || '', stream: !!l.stream, count: ch.length, updated: l.updated || 0, error: l.error || '' };
  });
  return { lists: out, channels };
}

module.exports = { list, add, refresh, remove, rename, parseText, isHlsStream };
