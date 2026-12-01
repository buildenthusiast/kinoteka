'use strict';
// Пускане на телевизор („📺 Към ТВ“).
//  • DLNA / UPnP — почти всички смарт телевизори от ~2009 насам (Samsung, LG, Sony, Philips, Panasonic,
//    Hisense, TCL, Toshiba, Grundig…), както и много приемници и конзоли. Откриване през SSDP.
//  • Chromecast и телевизори с вграден Chromecast (Android / Google TV). Откриване през mDNS.
// Програмата вдига малък HTTP сървър в домашната мрежа и казва на телевизора да тегли видеото оттам.
// Какво получава телевизорът (по ред на опитите, ако някое не тръгне — следващото):
//   direct — самият файл (MP4 с H.264/AAC), без прекодиране, с превъртане от телевизора;
//   ts     — H.264 + AAC в MPEG-TS (стандартът на повечето DLNA телевизори);
//   mpeg2  — MPEG-2 + AC3 в MPEG-PS 720×576 (DLNA профил MPEG_PS_PAL — задължителен за всеки
//            DLNA телевизор, затова тръгва и на най-старите);
//   fmp4   — H.264 + AAC във фрагментиран MP4 (за Chromecast).
// Субтитрите се „изгарят“ в картината, за да ги показва всеки телевизор.
const dgram = require('dgram');
const http = require('http');
const tls = require('tls');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const media = require('./media');

// ---- общи помощници -------------------------------------------------------
function lanAddrs() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || /^169\.254\./.test(a.address)) continue;
      out.push({ name, address: a.address, netmask: a.netmask });
    }
  }
  return out;
}
const ip2n = (ip) => ip.split('.').reduce((n, x) => (n * 256) + (+x), 0);
// адресът на компютъра, през който се стига до телевизора
function localIpFor(host) {
  const addrs = lanAddrs();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host || '')) {
    for (const a of addrs) {
      const m = ip2n(a.netmask);
      if (((ip2n(a.address) & m) >>> 0) === ((ip2n(host) & m) >>> 0)) return a.address;
    }
  }
  const priv = addrs.find(a => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address));
  return (priv || addrs[0] || { address: '127.0.0.1' }).address;
}
const isOwnIp = (ip) => lanAddrs().some(a => a.address === ip);

function httpReq(url, { method = 'GET', headers = {}, body = null, timeout = 6000 } = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (e) { return reject(e); }
    if (u.protocol !== 'http:') return reject(new Error('само http'));
    const data = body == null ? null : Buffer.from(body, 'utf8');
    const h = { 'User-Agent': 'Kinoteka/1.0 UPnP/1.0 DLNADOC/1.50', Connection: 'close', ...headers };
    if (data) h['Content-Length'] = data.length;
    const req = http.request({ hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method, headers: h }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size < 2e6) chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}
const xmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const xmlUnesc = (s) => String(s ?? '').replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
  const k = e.toLowerCase();
  if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'quot') return '"'; if (k === 'apos') return "'"; if (k === 'amp') return '&';
  return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
});
function tag(xml, name) {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(xml || '');
  return m ? xmlUnesc(m[1].trim()) : '';
}
const hms = (t) => { t = Math.max(0, Math.floor(t || 0)); return `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const parseHms = (s) => { const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?/.exec(String(s || '').trim()); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : NaN; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---- откриване: DLNA (SSDP) ----------------------------------------------
const SSDP_ADDR = '239.255.255.250';
const SSDP_ST = ['urn:schemas-upnp-org:device:MediaRenderer:1', 'urn:schemas-upnp-org:service:AVTransport:1', 'upnp:rootdevice'];

function ssdpSearch(ms, onLocation) {
  return new Promise((resolve) => {
    const socks = [];
    const binds = [...lanAddrs().map(a => a.address), null];
    for (const addr of binds) {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('error', () => { try { s.close(); } catch {} });
      s.on('message', (buf, rinfo) => {
        const txt = buf.toString('utf8');
        const loc = /^location:\s*(\S+)/im.exec(txt);
        if (loc) onLocation(loc[1].trim(), rinfo.address, txt);
      });
      s.bind({ address: addr || undefined, port: 0 }, () => {
        try { s.setMulticastTTL(4); } catch {}
        if (addr) { try { s.setMulticastInterface(addr); } catch {} }
        const send = () => {
          for (const st of SSDP_ST) {
            const m = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\nUSER-AGENT: Windows/10 UPnP/1.0 Kinoteka/1.0\r\n\r\n`);
            s.send(m, 0, m.length, 1900, SSDP_ADDR, () => {});
          }
        };
        send(); setTimeout(send, 800); setTimeout(send, 1800);
      });
      socks.push(s);
    }
    setTimeout(() => { for (const s of socks) { try { s.close(); } catch {} } resolve(); }, ms);
  });
}

async function describeDlna(location) {
  const r = await httpReq(location, { timeout: 4000 });
  if (r.status !== 200) return null;
  const xml = r.body;
  const services = [...xml.matchAll(/<(?:[\w-]+:)?service>([\s\S]*?)<\/(?:[\w-]+:)?service>/gi)].map(m => ({ type: tag(m[1], 'serviceType'), control: tag(m[1], 'controlURL') }));
  const av = services.find(s => /:service:AVTransport:\d/i.test(s.type));
  if (!av) return null;
  const base = tag(xml, 'URLBase') || location;
  const abs = (u) => { try { return new URL(u, base).href; } catch { return null; } };
  const svc = (re) => { const s = services.find(x => re.test(x.type)); return s && abs(s.control) ? { type: s.type, url: abs(s.control) } : null; };
  const host = new URL(location).hostname;
  const udn = tag(xml, 'UDN') || location;
  return {
    id: 'dlna:' + udn.replace(/^uuid:/i, ''),
    kind: 'dlna', host,
    name: tag(xml, 'friendlyName') || tag(xml, 'modelName') || host,
    model: [tag(xml, 'manufacturer'), tag(xml, 'modelName')].filter(Boolean).join(' '),
    av: svc(/:service:AVTransport:/i), rc: svc(/:service:RenderingControl:/i), cm: svc(/:service:ConnectionManager:/i)
  };
}

// ---- откриване: Chromecast (mDNS) ----------------------------------------
function dnsName(buf, off) {
  const labels = []; let jumped = false, end = off, guard = 0;
  while (off < buf.length && guard++ < 64) {
    const len = buf[off];
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) { if (!jumped) end = off + 2; off = ((len & 0x3f) << 8) | buf[off + 1]; jumped = true; continue; }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len)); off += len + 1;
  }
  return { name: labels.join('.'), end };
}
function parseDns(buf) {
  const out = [];
  if (buf.length < 12) return out;
  const qd = buf.readUInt16BE(4), n = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let off = 12;
  for (let i = 0; i < qd; i++) { off = dnsName(buf, off).end + 4; }
  for (let i = 0; i < n && off < buf.length; i++) {
    const nm = dnsName(buf, off); off = nm.end;
    if (off + 10 > buf.length) break;
    const type = buf.readUInt16BE(off), rdlen = buf.readUInt16BE(off + 8); off += 10;
    const rd = off; off += rdlen;
    const r = { name: nm.name, type };
    if (type === 12) r.ptr = dnsName(buf, rd).name;
    else if (type === 33) { r.port = buf.readUInt16BE(rd + 4); r.target = dnsName(buf, rd + 6).name; }
    else if (type === 1 && rdlen === 4) r.a = `${buf[rd]}.${buf[rd + 1]}.${buf[rd + 2]}.${buf[rd + 3]}`;
    else if (type === 16) {
      r.txt = {}; let p = rd;
      while (p < rd + rdlen) { const l = buf[p]; const s = buf.toString('utf8', p + 1, p + 1 + l); p += l + 1; const k = s.indexOf('='); if (k > 0) r.txt[s.slice(0, k).toLowerCase()] = s.slice(k + 1); }
    }
    out.push(r);
  }
  return out;
}
function mdnsQuery(name) {
  const parts = name.split('.').filter(Boolean);
  const q = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...parts.map(p => Buffer.concat([Buffer.from([Buffer.byteLength(p)]), Buffer.from(p)])), Buffer.from([0, 0, 12, 0x80, 1])]);
  return q;   // PTR, клас IN с бит „отговори ми директно“
}
function mdnsSearch(ms, onDevice) {
  return new Promise((resolve) => {
    const recs = { ptr: new Set(), srv: {}, txt: {}, a: {}, from: {} };
    const flush = () => {
      for (const inst of recs.ptr) {
        const srv = recs.srv[inst], txt = recs.txt[inst] || {};
        const host = (srv && recs.a[srv.target]) || recs.from[inst];
        if (!host) continue;
        onDevice({ id: 'cast:' + (txt.id || inst), kind: 'cast', host, port: (srv && srv.port) || 8009, name: txt.fn || inst.split('._googlecast')[0], model: txt.md || 'Chromecast' });
      }
    };
    const handle = (buf, rinfo) => {
      for (const r of parseDns(buf)) {
        if (r.type === 12 && /_googlecast\._tcp\.local$/i.test(r.name) && r.ptr) { recs.ptr.add(r.ptr); recs.from[r.ptr] = rinfo.address; }
        if (r.type === 33) recs.srv[r.name] = r;
        if (r.type === 16) recs.txt[r.name] = r.txt;
        if (r.type === 1 && r.a) recs.a[r.name] = r.a;
      }
      flush();
    };
    const q = mdnsQuery('_googlecast._tcp.local');
    const socks = [];
    for (const a of [...lanAddrs().map(x => x.address), null]) {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('error', () => { try { s.close(); } catch {} });
      s.on('message', handle);
      s.bind({ address: a || undefined, port: 0 }, () => {
        if (a) { try { s.setMulticastInterface(a); } catch {} }
        const send = () => s.send(q, 0, q.length, 5353, '224.0.0.251', () => {});
        send(); setTimeout(send, 1000); setTimeout(send, 2200);
      });
      socks.push(s);
    }
    // и слушане на самия 5353 (ако е свободен) — някои устройства отговарят само по мултикаст
    const l = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    l.on('error', () => { try { l.close(); } catch {} });
    l.on('message', handle);
    l.bind(5353, () => { for (const a of lanAddrs()) { try { l.addMembership('224.0.0.251', a.address); } catch {} } });
    socks.push(l);
    setTimeout(() => { for (const s of socks) { try { s.close(); } catch {} } resolve(); }, ms);
  });
}

// ---- Chromecast протокол (CASTV2: TLS + protobuf) -------------------------
const NS = { conn: 'urn:x-cast:com.google.cast.tp.connection', hb: 'urn:x-cast:com.google.cast.tp.heartbeat', recv: 'urn:x-cast:com.google.cast.receiver', media: 'urn:x-cast:com.google.cast.media' };
const DEFAULT_APP = 'CC1AD845';
function varint(n) { const a = []; while (n > 127) { a.push((n & 127) | 128); n >>>= 7; } a.push(n); return Buffer.from(a); }
function pbStr(field, s) { const b = Buffer.from(String(s), 'utf8'); return Buffer.concat([Buffer.from([(field << 3) | 2]), varint(b.length), b]); }
function encodeCast(src, dst, ns, json) {
  const body = Buffer.concat([Buffer.from([0x08, 0x00]), pbStr(2, src), pbStr(3, dst), pbStr(4, ns), Buffer.from([0x28, 0x00]), pbStr(6, json)]);
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
}
function decodeCast(buf) {
  const m = {}; let off = 0;
  const rv = () => { let r = 0, s = 0, b; do { b = buf[off++]; r += (b & 127) * Math.pow(2, s); s += 7; } while (b & 128 && off < buf.length); return r; };
  while (off < buf.length) {
    const key = rv(), f = key >> 3, w = key & 7;
    if (w === 0) { const v = rv(); if (f === 5) m.payloadType = v; }
    else if (w === 2) { const l = rv(); const s = buf.slice(off, off + l); off += l; if (f === 2) m.src = s.toString(); else if (f === 3) m.dst = s.toString(); else if (f === 4) m.ns = s.toString(); else if (f === 6) m.data = s.toString('utf8'); }
    else break;
  }
  return m;
}

class CastClient extends EventEmitter {
  constructor(host, port) { super(); this.host = host; this.port = port || 8009; this.id = 'sender-' + crypto.randomBytes(4).toString('hex'); this.reqId = 1; this.wait = new Map(); this.buf = Buffer.alloc(0); }
  connect() {
    return new Promise((resolve, reject) => {
      const s = this.sock = tls.connect({ host: this.host, port: this.port, rejectUnauthorized: false, timeout: 8000 }, () => {
        s.setTimeout(0);
        this.send(NS.conn, { type: 'CONNECT' }, 'receiver-0');
        this.hb = setInterval(() => this.send(NS.hb, { type: 'PING' }, 'receiver-0'), 5000);
        resolve();
      });
      s.on('timeout', () => s.destroy(new Error('Chromecast не отговаря')));
      s.on('error', (e) => { reject(e); this.emit('close', e); });
      s.on('close', () => { clearInterval(this.hb); this.closed = true; this.emit('close'); });
      s.on('data', (d) => {
        this.buf = Buffer.concat([this.buf, d]);
        while (this.buf.length >= 4) {
          const len = this.buf.readUInt32BE(0);
          if (this.buf.length < 4 + len) break;
          const msg = decodeCast(this.buf.slice(4, 4 + len)); this.buf = this.buf.slice(4 + len);
          let j = null; try { j = JSON.parse(msg.data || 'null'); } catch {}
          if (!j) continue;
          if (msg.ns === NS.hb && j.type === 'PING') { this.send(NS.hb, { type: 'PONG' }, msg.src); continue; }
          if (j.requestId && this.wait.has(j.requestId)) { const w = this.wait.get(j.requestId); this.wait.delete(j.requestId); w(j); }
          this.emit('msg', msg.ns, j, msg.src);
        }
      });
    });
  }
  send(ns, obj, dst) { if (this.sock && !this.closed) this.sock.write(encodeCast(this.id, dst, ns, JSON.stringify(obj))); }
  request(ns, obj, dst, ms = 10000) {
    const requestId = this.reqId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.wait.delete(requestId); reject(new Error('Chromecast не отговори')); }, ms);
      this.wait.set(requestId, (j) => { clearTimeout(t); resolve(j); });
      this.send(ns, { ...obj, requestId }, dst);
    });
  }
  close() { clearInterval(this.hb); try { this.sock.destroy(); } catch {} }
}

// ---- ffmpeg за телевизора -------------------------------------------------
const FORMATS = {
  direct: { label: 'оригиналния файл' },
  ts: { mime: 'video/mpeg', ext: 'ts', label: 'H.264 (MPEG-TS)', features: 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000' },
  mpeg2: { mime: 'video/mpeg', ext: 'mpg', label: 'MPEG-2 (за стари телевизори)', features: 'DLNA.ORG_PN=MPEG_PS_PAL;DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000' },
  fmp4: { mime: 'video/mp4', ext: 'mp4', label: 'H.264 (MP4)' }
};

function castArgs(s, burn) {
  const v = s.info && s.info.video;
  const fmt = s.mode;
  const args = ['-v', 'error', '-nostdin'];
  if (s.live) {
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-rw_timeout', '15000000');
    if (s.ua) args.push('-user_agent', s.ua);
    if (s.ref) args.push('-headers', 'Referer: ' + s.ref + '\r\n');
    args.push('-i', s.input);
  } else {
    if (s.t0 > 0) args.push('-ss', s.t0.toFixed(3));
    args.push(...media.netArgs(s.input, s.headers), '-i', s.input);
  }
  const nEmb = s.info ? s.info.audio.length : 0;
  const ext = !s.live && s.audio >= nEmb ? (s.extAudio || [])[s.audio - nEmb] : null;
  if (ext) { if (s.t0 > 0) args.push('-ss', s.t0.toFixed(3)); args.push('-i', ext.path); }
  args.push('-map', '0:v:0?');
  if (ext) args.push('-map', '1:a:0'); else args.push('-map', `0:a:${s.live ? 0 : Math.min(s.audio, Math.max(0, nEmb - 1))}?`);
  args.push('-sn', '-dn');
  const sub = burn ? `subtitles=cast-sub.srt:charenc=UTF-8${s.fontsDir ? ':fontsdir=fonts' : ''}:force_style='FontName=Arial,FontSize=22,Outline=2,Shadow=1,MarginV=28'` : null;
  if (fmt === 'mpeg2') {
    // DLNA MPEG_PS_PAL: 720×576, 25 к/с, 16:9 (с черни ленти при други пропорции), AC3 звук
    const vf = [sub, 'scale=w=1024:h=576:force_original_aspect_ratio=decrease', 'pad=1024:576:(ow-iw)/2:(oh-ih)/2', 'scale=720:576', 'setsar=64/45', 'fps=25'].filter(Boolean);
    args.push('-c:v', 'mpeg2video', '-q:v', '3', '-maxrate', '8000k', '-bufsize', '1835k', '-g', '12', '-bf', '2', '-vf', vf.join(','), '-aspect', '16:9', '-pix_fmt', 'yuv420p');
    args.push('-c:a', 'ac3', '-b:a', '192k', '-ac', '2', '-ar', '48000');
    args.push('-f', 'dvd', '-muxrate', '10080000', 'pipe:1');
    return args;
  }
  const copy = !burn && v && v.codec === 'h264' && !/10|12|422|444/.test(v.pix || '') && (v.height || 0) <= 1088 && !/High 10|4:2:2|4:4:4/i.test(v.profile || '') && !s.live;
  if (copy) args.push('-c:v', 'copy');
  else {
    const vf = [sub, 'scale=w=min(1920\\,iw):h=-2', 'format=yuv420p'].filter(Boolean);
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', s.live ? '23' : '21', '-maxrate', '10M', '-bufsize', '16M', '-profile:v', 'high', '-level', '4.1', '-vf', vf.join(','), '-g', '50');
    if (s.live) args.push('-tune', 'zerolatency');
  }
  args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-ar', '48000');
  if (fmt === 'ts') args.push('-f', 'mpegts', '-mpegts_flags', '+resend_headers', '-muxdelay', '0', 'pipe:1');
  else args.push('-avoid_negative_ts', 'make_zero', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  return args;
}

function srtTime(t) { t = Math.max(0, t); const ms = Math.round(t * 1000); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; }
function buildSrt(cues, shift) {
  let n = 0;
  return cues.map(c => ({ s: c.start + shift, e: c.end + shift, x: String(c.text || '').replace(/<(?!\/?(i|b|u)>)[^>]+>/g, '').trim() }))
    .filter(c => c.e > 0 && c.x).map(c => `${++n}\n${srtTime(c.s)} --> ${srtTime(c.e)}\n${c.x}\n`).join('\n');
}

// Може ли телевизорът да получи самия файл?
function directOk(s, kind) {
  if (s.live || s.remote || s.burn || !s.info || !s.info.video) return false;
  const v = s.info.video, a = s.info.audio;
  const ext = path.extname(s.input).toLowerCase();
  if (s.audio !== 0 || a.length > 1) return false;
  if (kind === 'cast' && ext === '.webm') return ['vp8', 'vp9'].includes(v.codec) && (!a.length || ['opus', 'vorbis'].includes(a[0].codec));
  if (!['.mp4', '.m4v'].includes(ext)) return false;
  return v.codec === 'h264' && !/10/.test(v.pix || '') && (v.height || 0) <= 1088 && (!a.length || ['aac', 'mp3'].includes(a[0].codec));
}

// ---- главният клас ------------------------------------------------------
class Caster {
  constructor({ notify, tmpDir, getPrefs, setPrefs }) {
    this.notify = notify; this.tmpDir = tmpDir; this.getPrefs = getPrefs; this.setPrefs = setPrefs;
    this.devices = new Map();    // id -> устройство
    this.sess = null;            // текущото пускане
    this.gen = 0;
    this.ff = null;
    this.srv = null;
  }

  // HTTP сървър в домашната мрежа (порт 52690, ако е свободен)
  ensureServer() {
    if (this.srv) return this.srv;
    this.srv = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handle(req, res));
      server.keepAliveTimeout = 5000;
      const tryPort = (p) => {
        server.once('error', (e) => { if (p) tryPort(0); else { this.srv = null; reject(e); } });
        server.listen(p, '0.0.0.0', () => resolve({ server, port: server.address().port }));
      };
      tryPort(52690);
    });
    return this.srv;
  }

  handle(req, res) {
    const s = this.sess;
    const m = /^\/tv\/([0-9a-f]+)\/(\d+)\.(\w+)$/.exec(req.url.split('?')[0]);
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (!s || !m || m[1] !== s.token) { res.writeHead(404); return res.end(); }
    if (+m[2] !== s.gen) { res.writeHead(410); return res.end(); }
    s.fetched = true;
    const head = req.method === 'HEAD';
    if (s.mode === 'direct') return this.serveFile(s, req, res, cors);
    const f = FORMATS[s.mode];
    const h = { ...cors, 'Content-Type': f.mime, 'Cache-Control': 'no-store', 'Accept-Ranges': 'none', Connection: 'close' };
    if (s.kind === 'dlna') { h['transferMode.dlna.org'] = 'Streaming'; h['contentFeatures.dlna.org'] = f.features; }
    // без chunked: някои стари телевизори не го разбират — тялото свършва със затваряне на връзката
    res.useChunkedEncodingByDefault = false;
    res.shouldKeepAlive = false;
    // поиск от средата на поток, който няма дължина — няма как; връщаме 416, за да не се обърка телевизорът
    const rg = /bytes=(\d+)-/.exec(req.headers.range || '');
    if (rg && +rg[1] > 0) { res.writeHead(416, cors); return res.end(); }
    res.writeHead(200, h);
    if (head) return res.end();
    if (this.ff) { try { this.ff.kill('SIGKILL'); } catch {} }
    const burn = s.burn && this.canBurn;
    const ff = spawn(media.FFMPEG, castArgs(s, burn), { windowsHide: true, cwd: this.tmpDir });
    this.ff = ff;
    let err = '';
    ff.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    ff.stdout.pipe(res);
    ff.on('error', () => res.end());
    const kill = () => { try { ff.kill('SIGKILL'); } catch {} };
    req.on('close', kill); res.on('close', kill);
    ff.on('close', (code) => { if (this.ff === ff) this.ff = null; if (code && err) console.warn('cast ffmpeg:', err.slice(0, 500)); res.end(); });
  }

  serveFile(s, req, res, cors) {
    let size; try { size = fs.statSync(s.input).size; } catch { res.writeHead(404); return res.end(); }
    const type = /\.webm$/i.test(s.input) ? 'video/webm' : 'video/mp4';
    const h = { ...cors, 'Content-Type': type, 'Accept-Ranges': 'bytes' };
    if (s.kind === 'dlna') { h['transferMode.dlna.org'] = 'Streaming'; h['contentFeatures.dlna.org'] = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000'; }
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    let start = 0, end = size - 1, code = 200;
    if (m) {
      start = m[1] ? +m[1] : Math.max(0, size - (+m[2] || 0));
      end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      if (start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      code = 206; h['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    h['Content-Length'] = end - start + 1;
    res.writeHead(code, h);
    if (req.method === 'HEAD') return res.end();
    const st = fs.createReadStream(s.input, { start, end });
    st.pipe(res); res.on('close', () => st.destroy());
  }

  async discover(ms = 4500) {
    await this.ensureServer().catch(() => {});   // първото слушане в мрежата показва въпроса на защитната стена на Windows
    const seen = new Set(), jobs = [];
    const add = (d) => { if (!d || (isOwnIp(d.host) && !process.env.KINOTEKA_CAST_SELF)) return; d.seen = Date.now(); const old = this.devices.get(d.id); this.devices.set(d.id, old && old.caps !== undefined ? { ...d, caps: old.caps } : d); };
    await Promise.all([
      ssdpSearch(ms, (loc, from, txt) => {
        if (seen.has(loc) || seen.size > 60) return; seen.add(loc);
        if (/^st:\s*upnp:rootdevice/im.test(txt) && /chromecast|googlecast/i.test(txt)) return;
        jobs.push(describeDlna(loc).then(add).catch(() => {}));
      }),
      mdnsSearch(ms, (d) => add(d))
    ]);
    await Promise.all(jobs);
    return this.list();
  }
  list() {
    const now = Date.now();
    return [...this.devices.values()].filter(d => now - d.seen < 30 * 60e3)
      .map(d => ({ id: d.id, kind: d.kind, name: d.name, model: d.model, host: d.host }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  state(extra = {}) {
    const s = this.sess;
    const st = s ? { active: true, device: { id: s.dev.id, name: s.dev.name, kind: s.dev.kind }, state: s.state, pos: this.pos(), dur: s.dur, live: s.live, mode: s.mode, modeLabel: FORMATS[s.mode] ? FORMATS[s.mode].label : s.mode, volume: s.volume, msg: s.msg || '' } : { active: false };
    return { ...st, ...extra };
  }
  emit(extra) { this.notify('cast:state', this.state(extra)); }
  pos() {
    const s = this.sess; if (!s) return 0;
    let p = s.devPos;
    if (!(p >= 0) || s.noPos) p = s.wallBase + (s.state === 'playing' && s.wallAt ? (Date.now() - s.wallAt) / 1000 : 0);
    return (s.mode === 'direct' ? 0 : s.t0) + p;
  }

  // o: { deviceId, src: { input, headers, live, ref, ua, info, extAudio, remote, title }, t, audio, cues, subDelay, format }
  async start(o) {
    const dev = this.devices.get(o.deviceId);
    if (!dev) return { error: 'Телевизорът не е намерен. Натисни „Търси пак“.' };
    const prev = this.sess;
    const same = prev && prev.dev.id === dev.id;
    if (prev && !same) await this.stop(true);
    await this.ensureServer();
    if (this.canBurn === undefined) this.canBurn = await new Promise(r => execFile(media.FFMPEG, ['-hide_banner', '-filters'], { windowsHide: true, maxBuffer: 4e6 }, (e, out) => r(!e && /\bsubtitles\b/.test(out || ''))));
    fs.mkdirSync(this.tmpDir, { recursive: true });
    const src = o.src;
    const s = {
      dev, kind: dev.kind, token: (prev && same && prev.token) || crypto.randomBytes(8).toString('hex'), gen: ++this.gen,
      input: src.input, headers: src.headers || {}, live: !!src.live, ref: src.ref || '', ua: src.ua || '', remote: !!src.remote,
      info: src.info, extAudio: src.extAudio || [], title: src.title || 'Кинотека', dur: src.live ? 0 : ((src.info && src.info.duration) || 0),
      t0: src.live ? 0 : Math.max(0, +o.t || 0), audio: +o.audio || 0, state: 'loading', devPos: NaN, wallBase: 0, wallAt: 0,
      volume: prev && same ? prev.volume : null, cast: prev && same ? prev.cast : null
    };
    // субтитри — изгорени в картината
    const cues = Array.isArray(o.cues) ? o.cues.filter(c => c && isFinite(c.start) && isFinite(c.end)) : [];
    if (cues.length && !s.live) {
      fs.writeFileSync(path.join(this.tmpDir, 'cast-sub.srt'), buildSrt(cues, (+o.subDelay || 0) - s.t0), 'utf8');
      s.burn = true;
      s.fontsDir = this.prepFonts();
    }
    if (prev && same) { prev.dead = true; }
    this.sess = s;
    if (this.ff) { try { this.ff.kill('SIGKILL'); } catch {} this.ff = null; }

    // ред на форматите
    const prefs = this.getPrefs() || {};
    const want = prefs.castFormat || 'auto';
    const remembered = (prefs.castOk || {})[dev.id];
    let chain;
    const dOk = directOk(s, dev.kind);
    if (dev.kind === 'cast') chain = [...(dOk && want !== 'h264' ? ['direct'] : []), 'fmp4'];
    else {
      const caps = await this.dlnaCaps(dev);
      if (want === 'mpeg2') chain = ['mpeg2'];
      else if (want === 'h264') chain = ['ts', 'mpeg2'];
      else if (want === 'direct') chain = [...(dOk ? ['direct'] : []), 'ts', 'mpeg2'];
      else {
        chain = [];
        if (dOk && (!caps || caps.mp4)) chain.push('direct');
        if (caps && !caps.avc && caps.mpeg) chain.push('mpeg2', 'ts'); else chain.push('ts', 'mpeg2');
        if (remembered && remembered !== 'direct' && chain.includes(remembered)) chain = [...chain.filter(x => x === 'direct'), remembered, ...chain.filter(x => x !== remembered && x !== 'direct')];
      }
    }
    if (same && prev.mode && chain.includes(prev.mode) && !(prev.mode === 'direct' && !dOk)) chain = [prev.mode, ...chain.filter(x => x !== prev.mode)];

    this.emit();
    let lastErr = '';
    let anyFetch = false;
    for (let i = 0; i < chain.length; i++) {
      if (this.sess !== s) return { error: 'cancelled' };
      s.mode = chain[i]; s.gen = ++this.gen; s.fetched = false; s.castError = false; s.state = 'loading'; s.devPos = NaN;
      s.msg = i ? `Пробвам ${FORMATS[s.mode].label}…` : '';
      this.emit();
      try {
        const ok = await (dev.kind === 'cast' ? this.castLoad(s) : this.dlnaLoad(s));
        anyFetch = anyFetch || s.fetched;
        if (ok) {
          s.msg = '';
          if (dev.kind === 'dlna' && want === 'auto' && s.mode !== 'direct') this.setPrefs({ castOk: { ...(prefs.castOk || {}), [dev.id]: s.mode } });
          this.watch(s);
          this.emit();
          return { ok: true, mode: s.mode };
        }
        lastErr = 'телевизорът не пусна видеото';
      } catch (e) { anyFetch = anyFetch || s.fetched; lastErr = e.message; }
    }
    if (this.sess !== s) return { error: 'cancelled' };
    const why = !anyFetch
      ? 'Телевизорът не успя да изтегли видеото от компютъра. Най-често го спира защитната стена на Windows — натисни „🛡 Разреши в защитната стена“ и опитай пак.'
      : 'Телевизорът не приема този формат (' + lastErr + '). В менюто „📺 Към ТВ“ избери „MPEG-2 (стари телевизори)“ и опитай пак.';
    await this.stop(true);
    this.emit({ state: 'error', msg: why });
    return { error: why };
  }

  url(s) {
    const ip = localIpFor(s.dev.host);
    return this.srv.then(({ port }) => `http://${ip}:${port}/tv/${s.token}/${s.gen}.${s.mode === 'direct' ? (/\.webm$/i.test(s.input) ? 'webm' : 'mp4') : FORMATS[s.mode].ext}`);
  }

  prepFonts() {
    if (process.platform !== 'win32') return false;
    try {
      const dir = path.join(this.tmpDir, 'fonts'); fs.mkdirSync(dir, { recursive: true });
      const win = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
      let any = false;
      for (const f of ['arial.ttf', 'arialbd.ttf']) {
        const src = path.join(win, f), dst = path.join(dir, f);
        if (fs.existsSync(dst)) { any = true; continue; }
        if (fs.existsSync(src)) { fs.copyFileSync(src, dst); any = true; }
      }
      return any;
    } catch { return false; }
  }

  // ---- DLNA ----
  async soap(svc, action, args = {}, timeout = 8000) {
    if (!svc) throw new Error('няма услуга');
    const inner = Object.entries(args).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join('');
    const body = `<?xml version="1.0" encoding="utf-8"?>\r\n<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${svc.type}">${inner}</u:${action}></s:Body></s:Envelope>`;
    const r = await httpReq(svc.url, { method: 'POST', body, timeout, headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${svc.type}#${action}"` } });
    if (r.status !== 200) { const c = tag(r.body, 'errorCode'), d = tag(r.body, 'errorDescription'); throw new Error(`${action} ${c || r.status}${d ? ' ' + d : ''}`); }
    return r.body;
  }
  async dlnaCaps(dev) {
    if (dev.caps !== undefined) return dev.caps;
    let sink = '';
    try { sink = tag(await this.soap(dev.cm, 'GetProtocolInfo', {}, 5000), 'Sink').toLowerCase(); } catch {}
    dev.caps = sink ? {
      mp4: /video\/mp4/.test(sink),
      avc: /avc_|h264|h\.264|video\/mp4|matroska|x-mkv|mp2t|mpeg-tts|video\/vnd\.dlna\.mpeg-tts/.test(sink),
      mpeg: /mpeg_ps|mpeg_ts_sd|mpeg_ts_hd|video\/mpeg|mpeg1|mpeg2/.test(sink),
      tsMime: /\bvideo\/mpeg\b/.test(sink) ? 'video/mpeg' : /video\/mp2t/.test(sink) ? 'video/mp2t' : /video\/vnd\.dlna\.mpeg-tts/.test(sink) ? 'video/vnd.dlna.mpeg-tts' : null
    } : null;
    return dev.caps;
  }
  didl(s, url) {
    const direct = s.mode === 'direct';
    const mime = direct ? (/\.webm$/i.test(s.input) ? 'video/webm' : 'video/mp4') : s.mode === 'ts' && s.dev.caps && s.dev.caps.tsMime ? s.dev.caps.tsMime : FORMATS[s.mode].mime;
    const feat = direct ? 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000' : FORMATS[s.mode].features;
    const dur = direct && s.dur ? ` duration="${hms(s.dur)}.000"` : '';
    return `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/">`
      + `<item id="kinoteka" parentID="0" restricted="1"><dc:title>${xmlEsc(s.title)}</dc:title><upnp:class>object.item.videoItem${s.live ? '.videoBroadcast' : ''}</upnp:class>`
      + `<res protocolInfo="http-get:*:${mime}:${feat}"${dur}>${xmlEsc(url)}</res></item></DIDL-Lite>`;
  }
  async dlnaLoad(s) {
    const dev = s.dev, url = await this.url(s);
    try { await this.soap(dev.av, 'Stop', { InstanceID: 0 }, 4000); } catch {}
    try { await this.soap(dev.av, 'SetAVTransportURI', { InstanceID: 0, CurrentURI: url, CurrentURIMetaData: this.didl(s, url) }); }
    catch (e) {
      // някои телевизори не харесват описанието — без него
      await this.soap(dev.av, 'SetAVTransportURI', { InstanceID: 0, CurrentURI: url, CurrentURIMetaData: '' });
    }
    await sleep(300);
    try { await this.soap(dev.av, 'Play', { InstanceID: 0, Speed: 1 }); } catch (e) { if (!/701|transition/i.test(e.message)) throw e; }
    if (s.volume == null && dev.rc) { try { s.volume = (+tag(await this.soap(dev.rc, 'GetVolume', { InstanceID: 0, Channel: 'Master' }, 4000), 'CurrentVolume')) / 100; } catch {} }
    // чакаме PLAYING
    const t0 = Date.now(); let stopped = 0, replayed = false;
    const limit = s.mode === 'direct' ? 25000 : 45000;
    while (Date.now() - t0 < limit) {
      await sleep(1000);
      if (this.sess !== s || s.dead) return false;
      let st = '';
      try { st = tag(await this.soap(dev.av, 'GetTransportInfo', { InstanceID: 0 }, 4000), 'CurrentTransportState').toUpperCase(); } catch {}
      if (st === 'PLAYING' || st === 'PAUSED_PLAYBACK') {
        s.state = st === 'PLAYING' ? 'playing' : 'paused'; s.wallBase = 0; s.wallAt = Date.now();
        if (s.mode === 'direct' && s.t0 > 2) {   // самият файл почва от началото — превъртаме до мястото
          try { await this.soap(dev.av, 'Seek', { InstanceID: 0, Unit: 'REL_TIME', Target: hms(s.t0) }); s.devPos = s.t0; s.wallBase = s.t0; s.cmdAt = Date.now(); } catch {}
        }
        return true;
      }
      if (st === 'STOPPED' || st === 'NO_MEDIA_PRESENT') {
        // някои телевизори искат второ Play, след като са прочели адреса
        if (!replayed && Date.now() - t0 > 2500) { replayed = true; try { await this.soap(dev.av, 'Play', { InstanceID: 0, Speed: 1 }); } catch {} continue; }
        if (Date.now() - t0 > 6000 && ++stopped >= 3) return false;
      } else stopped = 0;
    }
    return false;
  }

  // ---- Chromecast ----
  async castLoad(s) {
    let c = s.cast;
    if (!c || c.closed) {
      c = s.cast = new CastClient(s.dev.host, s.dev.port);
      await c.connect();
      c.on('msg', (ns, j) => this.castMsg(c, ns, j));
      c.on('close', () => { const cur = this.sess; if (cur && cur.cast === c && !cur.dead && cur.state !== 'loading') { this.sess = null; this.killFf(); this.emit({ state: 'stopped', msg: 'Връзката с Chromecast прекъсна.' }); } });
    }
    let st = await c.request(NS.recv, { type: 'GET_STATUS' }, 'receiver-0');
    let app = ((st.status && st.status.applications) || []).find(a => a.appId === DEFAULT_APP);
    if (!app) {
      st = await c.request(NS.recv, { type: 'LAUNCH', appId: DEFAULT_APP }, 'receiver-0', 20000);
      app = ((st.status && st.status.applications) || []).find(a => a.appId === DEFAULT_APP);
      for (let i = 0; !app && i < 10; i++) { await sleep(1000); st = await c.request(NS.recv, { type: 'GET_STATUS' }, 'receiver-0'); app = ((st.status && st.status.applications) || []).find(a => a.appId === DEFAULT_APP); }
      if (!app) throw new Error('Chromecast не стартира плейъра');
    }
    if (st.status && st.status.volume && s.volume == null) s.volume = st.status.volume.level;
    c.transport = app.transportId; c.appSession = app.sessionId;
    c.send(NS.conn, { type: 'CONNECT' }, c.transport);
    const url = await this.url(s);
    const direct = s.mode === 'direct';
    const r = await c.request(NS.media, {
      type: 'LOAD', autoplay: true, currentTime: direct ? s.t0 : 0,
      media: { contentId: url, contentUrl: url, contentType: direct && /\.webm$/i.test(s.input) ? 'video/webm' : 'video/mp4', streamType: s.live ? 'LIVE' : 'BUFFERED',
        ...(s.dur && direct ? { duration: s.dur } : {}), metadata: { metadataType: 0, title: s.title } }
    }, c.transport, 60000);
    if (r.type !== 'MEDIA_STATUS') throw new Error((r.type || 'грешка') + (r.reason ? ' ' + r.reason : ''));
    const ms = (r.status || [])[0];
    if (ms) c.mediaSession = ms.mediaSessionId;
    // чакаме да тръгне
    const t0 = Date.now();
    while (Date.now() - t0 < 40000) {
      if (this.sess !== s || s.dead) return false;
      if (s.state === 'playing' || s.state === 'paused' || s.state === 'buffering') { s.wallAt = Date.now(); return true; }
      if (s.castError) return false;
      await sleep(500);
    }
    return false;
  }
  castMsg(c, ns, j) {
    const s = this.sess;
    if (!s || s.cast !== c) return;
    if (ns === NS.recv && j.type === 'RECEIVER_STATUS' && j.status) {
      if (j.status.volume) s.volume = j.status.volume.muted ? 0 : j.status.volume.level;
      const app = (j.status.applications || []).find(a => a.appId === DEFAULT_APP);
      if (!app && s.state !== 'loading') { this.sess = null; this.killFf(); c.close(); this.emit({ state: 'stopped', msg: 'Спряно от телевизора.' }); }
      return;
    }
    if (ns !== NS.media || j.type !== 'MEDIA_STATUS') return;
    const ms = (j.status || [])[0];
    if (!ms) return;
    c.mediaSession = ms.mediaSessionId;
    if (ms.media && ms.media.duration && s.mode === 'direct' && !s.live) s.dur = ms.media.duration;
    if (isFinite(ms.currentTime)) s.devPos = ms.currentTime;
    const ps = ms.playerState;
    if (ps === 'PLAYING') s.state = 'playing';
    else if (ps === 'PAUSED') s.state = 'paused';
    else if (ps === 'BUFFERING') s.state = s.state === 'loading' ? 'loading' : 'buffering';
    else if (ps === 'IDLE') {
      if (s.state === 'loading') { if (ms.idleReason === 'ERROR') s.castError = true; return; }
      const why = ms.idleReason;
      this.endSession(s, why === 'FINISHED' ? 'ended' : why === 'ERROR' ? 'error' : 'stopped', why === 'ERROR' ? 'Телевизорът спря с грешка.' : '');
      return;
    }
    if (s.state !== 'loading') this.emit();
  }

  // следене на позицията и края
  watch(s) {
    clearInterval(this.watchT);
    let misses = 0;
    const timer = this.watchT = setInterval(async () => {
      if (this.sess !== s || s.dead) { clearInterval(timer); return; }
      if (s.kind === 'cast') { if (s.cast && s.cast.mediaSession) s.cast.send(NS.media, { type: 'GET_STATUS', mediaSessionId: s.cast.mediaSession, requestId: 0 }, s.cast.transport); return; }
      if (s.busy) return;
      s.busy = true;
      try {
        const ti = await this.soap(s.dev.av, 'GetTransportInfo', { InstanceID: 0 }, 4000);
        const st = tag(ti, 'CurrentTransportState').toUpperCase();
        misses = 0;
        if (this.sess !== s) return;
        const was = s.state;
        if (st === 'PLAYING') { if (was !== 'playing') { s.wallBase = this.pos() - (s.mode === 'direct' ? 0 : s.t0); s.wallAt = Date.now(); } s.state = 'playing'; }
        else if (st === 'PAUSED_PLAYBACK') { if (was === 'playing') { s.wallBase = this.pos() - (s.mode === 'direct' ? 0 : s.t0); s.wallAt = 0; } s.state = 'paused'; }
        else if (st === 'TRANSITIONING') s.state = 'buffering';
        else if (st === 'STOPPED' || st === 'NO_MEDIA_PRESENT') {
          if (Date.now() - (s.cmdAt || 0) < 4000) return;   // току-що превъртяно/пуснато
          const p = this.pos();
          return this.endSession(s, !s.live && s.dur && p > s.dur - 90 ? 'ended' : 'stopped', '');
        }
        try {
          const pi = await this.soap(s.dev.av, 'GetPositionInfo', { InstanceID: 0 }, 4000);
          const rel = parseHms(tag(pi, 'RelTime'));
          const td = parseHms(tag(pi, 'TrackDuration'));
          if (s.mode === 'direct' && td > 0 && !s.dur) s.dur = td;
          // потоците без дължина: някои телевизори връщат 0 или глупости — тогава броим по часовника
          if (rel > 0 && (s.mode === 'direct' || !s.dur || rel < s.dur + 60)) { s.devPos = rel; s.noPos = false; }
          else if (s.state === 'playing' && Date.now() - s.wallAt > 8000) s.noPos = true;
        } catch { s.noPos = true; }
        this.emit();
      } catch {
        if (++misses >= 8 && this.sess === s) this.endSession(s, 'stopped', 'Телевизорът спря да отговаря.');
      } finally { s.busy = false; }
    }, 1500);
  }

  endSession(s, state, msg) {
    if (this.sess !== s) return;
    const pos = this.pos();
    this.sess = null; s.dead = true;
    clearInterval(this.watchT);
    this.killFf();
    if (s.cast) { try { s.cast.close(); } catch {} }
    this.notify('cast:state', { active: false, state, msg, pos, device: { id: s.dev.id, name: s.dev.name, kind: s.dev.kind } });
  }
  killFf() { if (this.ff) { try { this.ff.kill('SIGKILL'); } catch {} this.ff = null; } }

  async control(action, value) {
    const s = this.sess;
    if (!s || s.state === 'loading') return this.state();
    s.cmdAt = Date.now();
    try {
      if (s.kind === 'cast') {
        const c = s.cast;
        const m = (type, extra = {}) => c.send(NS.media, { type, mediaSessionId: c.mediaSession, requestId: c.reqId++, ...extra }, c.transport);
        if (action === 'pause') { m('PAUSE'); s.state = 'paused'; }
        else if (action === 'play') { m('PLAY'); s.state = 'playing'; }
        else if (action === 'seek') { if (s.mode === 'direct') { m('SEEK', { currentTime: Math.max(0, +value || 0) }); s.devPos = +value; } else return { restart: true }; }
        else if (action === 'volume') { s.volume = Math.max(0, Math.min(1, +value)); c.send(NS.recv, { type: 'SET_VOLUME', volume: { level: s.volume }, requestId: c.reqId++ }, 'receiver-0'); }
      } else {
        const av = s.dev.av;
        if (action === 'pause') { s.wallBase = this.pos() - (s.mode === 'direct' ? 0 : s.t0); s.wallAt = 0; s.state = 'paused'; await this.soap(av, 'Pause', { InstanceID: 0 }); }
        else if (action === 'play') { s.state = 'playing'; s.wallAt = Date.now(); await this.soap(av, 'Play', { InstanceID: 0, Speed: 1 }); }
        else if (action === 'seek') {
          if (s.mode !== 'direct') return { restart: true };
          await this.soap(av, 'Seek', { InstanceID: 0, Unit: 'REL_TIME', Target: hms(value) });
          s.devPos = +value; s.wallBase = +value; s.wallAt = s.state === 'playing' ? Date.now() : 0;
        }
        else if (action === 'volume') { s.volume = Math.max(0, Math.min(1, +value)); if (s.dev.rc) await this.soap(s.dev.rc, 'SetVolume', { InstanceID: 0, Channel: 'Master', DesiredVolume: Math.round(s.volume * 100) }); }
      }
    } catch (e) {
      if (action === 'seek') return { restart: true };
      this.emit({ msg: 'Телевизорът не прие командата.' });
    }
    this.emit();
    return this.state();
  }

  async stop(silent) {
    const s = this.sess;
    clearInterval(this.watchT);
    this.killFf();
    if (!s) return { active: false };
    this.sess = null; s.dead = true;
    const pos = this.pos.call({ sess: s });
    try {
      if (s.kind === 'cast' && s.cast) {
        const c = s.cast;
        if (c.mediaSession) c.send(NS.media, { type: 'STOP', mediaSessionId: c.mediaSession, requestId: c.reqId++ }, c.transport);
        if (c.appSession) c.send(NS.recv, { type: 'STOP', sessionId: c.appSession, requestId: c.reqId++ }, 'receiver-0');
        setTimeout(() => c.close(), 500);
      } else if (s.dev.av) await this.soap(s.dev.av, 'Stop', { InstanceID: 0 }, 4000);
    } catch {}
    if (!silent) this.notify('cast:state', { active: false, state: 'stopped', pos, device: { id: s.dev.id, name: s.dev.name, kind: s.dev.kind } });
    return { active: false, pos };
  }

  // правило в защитната стена на Windows (иска права на администратор — Windows пита)
  allowFirewall() {
    if (process.platform !== 'win32') return Promise.resolve({ ok: false });
    const exe = process.execPath.replace(/'/g, "''");
    const cmd = `Start-Process -FilePath netsh -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList 'advfirewall firewall delete rule name=\\"Kinoteka TV\\"' ; `
      + `Start-Process -FilePath netsh -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList 'advfirewall firewall add rule name=\\"Kinoteka TV\\" dir=in action=allow program=\\"${exe}\\" enable=yes profile=any'`;
    return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { windowsHide: true, timeout: 120000 }, (e) => resolve({ ok: !e })));
  }
}

module.exports = { Caster, castArgs, buildSrt, parseDns, mdnsQuery, encodeCast, decodeCast, directOk, localIpFor, describeDlna, tag, FORMATS };
