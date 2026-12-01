'use strict';
// 📺 Към ТВ — пускане на филма, епизода или канала на телевизор в домашната мрежа (DLNA или Chromecast).
// Докато се гледа на телевизора, бутоните на плейъра (пауза, превъртане, звук, аудио, субтитри,
// следващ епизод) управляват телевизора.
const C = { devices: [], searching: false, scannedAt: 0, dev: null, ctx: null, st: { active: false }, at: 0, lastPos: 0, startT: null, saveAt: 0, err: '' };

const castOn = (ctx) => !!C.dev && (!ctx || C.ctx === ctx);
const castFmt = () => (lib.settings && lib.settings.castFormat) || 'auto';
const CAST_FMTS = [['auto', 'Автоматично (препоръчително)'], ['direct', 'Оригиналният файл, ако може'], ['h264', 'H.264 — повечето телевизори'], ['mpeg2', 'MPEG-2 — стари телевизори']];

// позиция на телевизора (с плавно броене между отговорите му)
function castPos() {
  if (!castOn('vod')) return null;
  if (!C.st.active) return C.lastPos;
  let p = C.st.pos || 0;
  if (C.st.state === 'playing') p += (Date.now() - C.at) / 1000;
  if (C.st.dur) p = Math.min(p, C.st.dur);
  return p;
}

// ---- банер върху плейъра ---------------------------------------------------
const banner = document.createElement('div');
banner.id = 'cast-banner';
banner.className = 'hidden';
document.body.appendChild(banner);
function castBanner() {
  const host = C.ctx === 'live' ? $('#wtv-player') : $('#player');
  if (!C.dev && !C.err) { banner.classList.add('hidden'); return; }
  if (banner.parentNode !== host) host.appendChild(banner);
  const st = C.st;
  const name = C.dev ? C.dev.name : (st.device && st.device.name) || 'телевизора';
  let status = '';
  if (C.err) status = C.err;
  else if (!st.active || st.state === 'loading') status = st.msg || 'Свързвам се с телевизора… (първия път може да отнеме до половин минута)';
  else if (st.state === 'playing') status = '▶ Върви на телевизора';
  else if (st.state === 'paused') status = '❚❚ Пауза';
  else if (st.state === 'buffering') status = '⏳ Зарежда…';
  if (st.active && st.modeLabel && !C.err) status += ` · ${st.modeLabel}`;
  banner.innerHTML = `<div class="cb-ico">📺</div>
    <div class="cb-title">${C.err ? 'Не успях да пусна на' : 'Гледаш на'} <b>${esc(name)}</b></div>
    <div class="cb-st${C.err ? ' err' : ''}">${esc(status)}</div>
    <div class="cb-btns">
      ${C.err ? '<button data-cb="retry" class="primary">↻ Опитай пак</button><button data-cb="fw">🛡 Разреши в защитната стена</button>' : ''}
      <button data-cb="here">💻 Продължи на компютъра</button>
      ${C.err ? '<button data-cb="close">✕</button>' : '<button data-cb="stop">⏹ Спри</button>'}
    </div>`;
  banner.classList.remove('hidden');
}
banner.addEventListener('click', async (e) => {
  e.stopPropagation();
  const b = e.target.closest('[data-cb]'); if (!b) return;
  const a = b.dataset.cb;
  if (a === 'here') return castBack(true);
  if (a === 'stop') return castBack(false);
  if (a === 'close') { C.err = ''; castBanner(); return; }
  if (a === 'fw') return castFirewall();
  if (a === 'retry') { const id = C.lastDevId; C.err = ''; if (id) castTo(id); }
});
banner.addEventListener('dblclick', (e) => e.stopPropagation());

// ---- менюто „📺 Към ТВ“ ----------------------------------------------------
function castMenuHtml() {
  const rows = [];
  rows.push('<div class="lbl">Пусни на телевизор в домашната мрежа</div>');
  for (const d of C.devices) {
    const on = C.dev && C.dev.id === d.id;
    rows.push(`<div data-cast-dev="${esc(d.id)}" class="${on ? 'sel' : ''}" title="${esc(d.model || '')} · ${esc(d.host || '')}">${d.kind === 'cast' ? '📡' : '📺'} ${esc(d.name)} <small class="cast-kind">${d.kind === 'cast' ? 'Chromecast' : 'DLNA'}</small></div>`);
  }
  if (C.searching) rows.push('<div class="lbl">🔎 Търся телевизори…</div>');
  else if (!C.devices.length) rows.push(`<div class="lbl cast-help">Не намерих телевизор. Провери:<br>• телевизорът е включен и е на същия рутер (Wi-Fi или кабел) като компютъра;<br>• на телевизора е включено споделянето — според марката: „AllShare / Smart View“ (Samsung), „Споделяне на съдържание / DLNA“ (LG), „Renderer“ (Sony), „DMR / Media Renderer“ (Philips, Panasonic, Hisense), или има Chromecast;<br>• ако Windows е питал за мрежата — разреши (бутона долу).</div>`);
  rows.push('<div class="sep"></div><div data-cast-act="rescan">🔄 Търси пак</div>');
  rows.push('<div class="lbl">Формат за телевизора</div>');
  const f = castFmt();
  for (const [k, l] of CAST_FMTS) rows.push(`<div data-cast-fmt="${k}" class="${f === k ? 'sel' : ''}">${l}</div>`);
  rows.push('<div class="sep"></div><div data-cast-act="fw">🛡 Разреши в защитната стена на Windows</div>');
  if (C.dev) rows.push('<div data-cast-act="here">💻 Върни на компютъра</div><div data-cast-act="stop">⏹ Спри на телевизора</div>');
  return rows.join('');
}
let castMenuEl = null;
function castMenuRender() { if (castMenuEl && !castMenuEl.classList.contains('hidden')) castMenuEl.innerHTML = castMenuHtml(); }
async function castScan() {
  if (C.searching) return;
  C.searching = true; castMenuRender();
  try { const r = await window.api.castDiscover(); C.devices = (r && r.devices) || []; C.scannedAt = Date.now(); } catch {}
  C.searching = false; castMenuRender();
}
function castMenuToggle(menu, btn) {
  const open = menu.classList.contains('hidden');
  document.querySelectorAll('.menu').forEach(m => m.classList.add('hidden'));
  if (!open) return;
  castMenuEl = menu;
  menu.innerHTML = castMenuHtml();
  menu.classList.remove('hidden');
  window.api.castDevices().then(d => { if (d && d.length) { C.devices = d; castMenuRender(); } }).catch(() => {});
  if (!C.devices.length || Date.now() - C.scannedAt > 60000) castScan();
}
function castMenuClick(e) {
  e.stopPropagation();
  const menu = e.currentTarget;
  const d = e.target.closest('[data-cast-dev],[data-cast-act],[data-cast-fmt]');
  if (!d) return;
  if (d.dataset.castAct === 'rescan') return castScan();
  if (d.dataset.castAct === 'fw') { menu.classList.add('hidden'); return castFirewall(); }
  if (d.dataset.castAct === 'here') { menu.classList.add('hidden'); return castBack(true); }
  if (d.dataset.castAct === 'stop') { menu.classList.add('hidden'); return castBack(false); }
  if (d.dataset.castFmt) {
    window.api.setSettings({ castFormat: d.dataset.castFmt }).then(s => { lib.settings = s; castMenuRender(); if (C.dev) castRestart(); });
    return;
  }
  if (d.dataset.castDev) { menu.classList.add('hidden'); castTo(d.dataset.castDev); }
}
for (const [btn, menu] of [['#p-cast', '#p-cast-menu'], ['#wtv-cast', '#wtv-cast-menu']]) {
  const b = $(btn), m = $(menu);
  if (!b || !m) continue;
  b.addEventListener('click', (e) => { e.stopPropagation(); castMenuToggle(m, b); });
  m.addEventListener('click', castMenuClick);
}
document.addEventListener('click', (e) => { if (castMenuEl && !e.target.closest('.cast-menu') && !e.target.closest('#p-cast,#wtv-cast')) castMenuEl.classList.add('hidden'); });

async function castFirewall() {
  toast('Windows ще поиска разрешение (като администратор) — натисни „Да“.', 6000);
  const r = await window.api.castFirewall();
  toast(r && r.ok ? '✓ Кинотека е разрешена в защитната стена. Опитай пак.' : 'Не успях да добавя правилото в защитната стена.', 6000);
}

// ---- пускане ----------------------------------------------------------------
function castCtx() {
  if (!$('#player').classList.contains('hidden') && P.item) return 'vod';
  if (typeof wtvActive === 'function' && wtvActive() && W.list[W.cur]) return 'live';
  return null;
}
async function castTo(devId) {
  const ctx = castCtx();
  if (!ctx) return toast('Първо пусни филм, епизод или канал.');
  const dev = C.devices.find(d => d.id === devId) || { id: devId, name: 'телевизора' };
  const t = ctx === 'vod' ? (curTime() || 0) : 0;
  C.dev = dev; C.ctx = ctx; C.err = ''; C.lastDevId = devId; C.lastPos = t;
  C.st = { active: false, state: 'loading' };
  if (ctx === 'vod') { video.pause(); }
  else { W.token++; wtvStopMedia(); wtvSpin(false); wtvMsg(''); if (window.api.liveSubsStop && typeof lsubOff === 'function') lsubOff(); }
  castBanner();
  castSend(t);
}
let castSendT = null;
function castSend(t) {
  clearTimeout(castSendT);
  castSendT = setTimeout(() => castSendNow(t), 250);   // бързи последователни превъртания → едно пускане
}
async function castSendNow(t) {
  if (!C.dev) return;
  const dev = C.dev;
  let o;
  if (C.ctx === 'vod') {
    if (!P.item) return;
    C.lastPos = t || 0;
    o = { deviceId: dev.id, kind: 'lib', id: P.item.id, title: ($('#p-title').textContent || '').replace(/^🎲 /, ''), t: t || 0, audio: P.audio || 0,
      cues: (P.cues || []).map(c => ({ start: c.start, end: c.end, text: c.text })), subDelay: P.subDelay || 0 };
    C.subsKey = castSubsKey();
  } else {
    const ch = W.list[W.cur]; if (!ch) return;
    o = { deviceId: dev.id, kind: 'live', ch: { url: ch.url, referrer: ch.referrer || '', ua: ch.ua || '' }, title: ch.name };
  }
  C.st = { ...C.st, active: false, state: 'loading', msg: '' }; castBanner();
  const r = await window.api.castStart(o);
  if (C.dev !== dev) return;
  if (r && r.error && r.error !== 'cancelled') {
    C.err = r.error; C.dev = null; castBanner(); castUI();
  }
}
function castRestart() { if (C.dev) castSend(C.ctx === 'vod' ? (castPos() || 0) : 0); }

// приемаме зареждането от плейъра (нов епизод, друга аудио пътечка, превъртане при прекодиране)
function castTakeover(t) {
  if (!castOn('vod')) return false;
  $('#spinner').classList.add('hidden');
  C.lastPos = t || 0; C.st = { ...C.st, pos: t || 0, state: 'loading' }; C.at = Date.now();
  castSend(t || 0);
  return true;
}
function castSeek(t) {
  if (!castOn('vod')) return false;
  const d = C.st.dur || P.dur || 0;
  t = Math.max(0, d ? Math.min(d - 1, t) : t);
  C.lastPos = t;
  if (!C.st.active) { castSend(t); return true; }
  C.st = { ...C.st, pos: t }; C.at = Date.now(); castUI();
  clearTimeout(C.seekT);
  C.seekT = setTimeout(async () => {
    const r = await window.api.castControl('seek', t);
    if (r && r.restart) castSend(t);
  }, 300);
  return true;
}
// канал при гледане на телевизора — сменяме канала там
function castLive(ch) {
  if (!castOn('live')) return false;
  castSend(0);
  castBanner();
  return true;
}
// излизане от плейъра — спираме и телевизора
function castLeave(ctx) {
  if (!castOn(ctx)) { if (C.err) { C.err = ''; castBanner(); } return; }
  C.dev = null; C.err = '';
  window.api.castStop();
  castBanner();
}
// връщане на компютъра (resume = пусни веднага)
async function castBack(resume) {
  const ctx = C.ctx;
  const pos = ctx === 'vod' ? (castPos() ?? C.lastPos) : 0;
  C.dev = null; C.err = '';
  castBanner();
  await window.api.castStop();
  if (ctx === 'vod' && P.item) {
    saveProgress(true);
    load(pos);
    if (!resume) { const stop = () => video.pause(); video.addEventListener('playing', stop, { once: true }); setTimeout(() => video.removeEventListener('playing', stop), 8000); }
  } else if (ctx === 'live') {
    if (resume) wtvOpen(W.cur); else wtvClose();
  }
  castUI();
}

// ---- състояние от телевизора --------------------------------------------------
const castSubsKey = () => P.item ? `${P.item.id}|${(P.cues || []).length}|${P.cues && P.cues[0] ? P.cues[0].start : ''}|${P.subDelay || 0}` : '';
window.api.on('cast:state', (st) => {
  if (!st) return;
  if (st.active) {
    if (!C.dev) return;
    C.st = st; C.at = Date.now();
    if (C.ctx === 'vod') {
      C.lastPos = st.pos;
      if (Date.now() - C.saveAt > 5000 && st.state === 'playing') { C.saveAt = Date.now(); saveProgress(); }
    }
    castBanner(); castUI();
    return;
  }
  // приключи
  if (!C.dev) return;
  if (st.state === 'error') return;   // показва го castSendNow
  const ctx = C.ctx;
  if (ctx === 'vod' && st.pos != null) C.lastPos = st.pos;
  if (st.state === 'ended' && ctx === 'vod') {
    saveProgress(true, true);
    if (P.found && P.found.next && lib.settings.autoNext && !(typeof sleepBlocksNext === 'function' && sleepBlocksNext())) { toast('Следващият епизод тръгва на телевизора…'); return playNext(); }
    toast('Свърши на телевизора.');
    C.dev = null; castBanner(); castUI();
    return closePlayer();
  }
  if (st.state === 'stopped' || st.state === 'ended') {
    toast(st.msg || 'Спряно на телевизора.', 4000);
    const pos = C.lastPos;
    C.dev = null; castBanner(); castUI();
    if (ctx === 'vod' && P.item) { saveProgress(true); load(pos); const stop = () => video.pause(); video.addEventListener('playing', stop, { once: true }); }
    if (ctx === 'live') wtvClose();
  }
});

// бутоните на плейъра → телевизора
function castUI() {
  const on = !!C.dev;
  $('#player').classList.toggle('casting', on && C.ctx === 'vod');
  $('#wtv-player').classList.toggle('casting', on && C.ctx === 'live');
  for (const b of ['#p-cast', '#wtv-cast']) { const el = $(b); if (el) el.classList.toggle('on', on); }
  if (!on) return;
  const playing = C.st.state === 'playing' || C.st.state === 'buffering';
  if (C.ctx === 'vod') {
    updateUI();
    $('#p-play').textContent = playing ? '❚❚' : '▶';
    if (C.st.volume != null && !C.volDrag) { $('#p-vol').value = C.st.volume; $('#p-mute').textContent = C.st.volume === 0 ? '🔇' : '🔊'; }
  } else {
    $('#wtv-play').textContent = playing ? '❚❚' : '▶';
    if (C.st.volume != null && !C.volDrag) $('#wtv-vol').value = C.st.volume;
  }
}
setInterval(() => {
  if (!castOn()) return;
  if (C.ctx === 'vod' && C.st.active) {
    castUI();
    // сменени субтитри или закъснение → пускаме наново със субтитрите
    if (C.subsKey !== castSubsKey() && P.item) { C.subsKey = castSubsKey(); castSend(castPos() || 0); }
  }
}, 1000);

function castToggle() {
  if (!C.st.active) return;
  const a = C.st.state === 'playing' || C.st.state === 'buffering' ? 'pause' : 'play';
  C.st = { ...C.st, pos: C.ctx === 'vod' ? castPos() : C.st.pos, state: a === 'pause' ? 'paused' : 'playing' }; C.at = Date.now();
  castBanner(); castUI();
  window.api.castControl(a);
}
function castVol(v) {
  v = Math.max(0, Math.min(1, v));
  if (C.st.active) C.st.volume = v;
  clearTimeout(C.volT);
  C.volT = setTimeout(() => window.api.castControl('volume', v), 150);
  castUI();
}
function castMute() {
  const v = C.st.volume || 0;
  if (v > 0) { C.unmuteVol = v; castVol(0); } else castVol(C.unmuteVol || 0.3);
}
document.addEventListener('click', (e) => {
  if (!castOn()) return;
  const t = e.target.closest('#p-play,#p-mute,#video,#wtv-play,#wtv-mute,#wtv-mute2,#wtv-video');
  if (!t) return;
  const ctxOk = t.id.startsWith('wtv') ? C.ctx === 'live' : C.ctx === 'vod';
  if (!ctxOk) return;
  if (t.id === 'wtv-video' && $('#wtv-player').classList.contains('mini')) return;
  e.stopImmediatePropagation(); e.preventDefault();
  if (/mute/.test(t.id)) castMute(); else castToggle();
}, true);
for (const id of ['#p-vol', '#wtv-vol']) {
  const el = $(id); if (!el) continue;
  el.addEventListener('input', (e) => {
    if (!castOn(id === '#p-vol' ? 'vod' : 'live')) return;
    e.stopImmediatePropagation();
    C.volDrag = true; clearTimeout(C.volDragT); C.volDragT = setTimeout(() => { C.volDrag = false; }, 1500);
    castVol(+e.target.value);
  }, true);
}
window.addEventListener('keydown', (e) => {
  if (!castOn() || (e.target.tagName === 'INPUT' && e.target.type !== 'range')) return;
  const vis = C.ctx === 'vod' ? !$('#player').classList.contains('hidden') : (wtvActive() && !$('#wtv-player').classList.contains('mini'));
  if (!vis) return;
  const k = e.key.toLowerCase();
  let done = true;
  if (k === ' ' || k === 'k') castToggle();
  else if (k === 'arrowup') castVol((C.st.volume || 0) + 0.05);
  else if (k === 'arrowdown') castVol((C.st.volume || 0) - 0.05);
  else if (k === 'm' || k === 'м') castMute();
  else done = false;
  if (done) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
