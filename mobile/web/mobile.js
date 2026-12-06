'use strict';
// =========================================================================
// Кинотека за телефон: настройва интерфейса на компютърната версия (app.js,
// worldtv.js, radio.js, online.js) за сензорен екран. Зарежда се последен.
// =========================================================================
(() => {
  const api = window.api;
  document.body.classList.add('mobile');

  // ---- раздели долу -------------------------------------------------------
  // Play версията (BE Stream) е без онлайн филми и без самообновяване.
  const PLAY = window.KINO_STORE === 'play';
  const TABS = PLAY
    ? { wtv: ['🌍', 'World TV'], radio: ['📻', 'Радио'], settings: ['⚙️', 'Настройки'] }
    : { online: ['🍿', 'Филми'], wtv: ['🌍', 'World TV'], radio: ['📻', 'Радио'], settings: ['⚙️', 'Настройки'] };
  const HOME = PLAY ? 'radio' : 'online';
  const nav = $('#nav');
  if (PLAY) { const b = nav.querySelector('[data-view="online"]'); if (b) b.remove(); }
  for (const [v, [ic, label]] of Object.entries(TABS)) {
    const b = nav.querySelector(`[data-view="${v}"]`);
    if (b) { b.innerHTML = `<span class="ic">${ic}</span><span>${label}</span>`; nav.appendChild(b); }
  }
  const last = localStorage.getItem('kino-tab');
  view = { name: TABS[last] ? last : HOME };
  nav.addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b && TABS[b.dataset.view]) localStorage.setItem('kino-tab', b.dataset.view); }, true);

  // няма локална библиотека: „Начало“ води към онлайн филмите (в Play версията — към радиото)
  renderHome = PLAY
    ? function () { view = { name: 'radio' }; return renderRadio(); }
    : function () { view = { name: 'online' }; return renderOnline(); };

  // ---- настройки: същите като на компютъра, без папки/TMDB/OpenSubtitles ----
  renderSettings = function () {
    const s = lib.settings;
    api.version().then(v => { const el = $('#app-ver'); if (el) el.textContent = v; });
    return `<div class="settings"><h2>Настройки</h2>
    ${profilesBox()}
    ${PLAY ? `<div class="box"><b>Версия</b>
      <div class="hint" style="margin:6px 0 10px"><span style="color:#f5b323;font-weight:700">BE</span> Stream <span id="app-ver"></span>. Обновява се през Google Play.</div></div>`
    : `<div class="box"><b>Обновления</b>
      <div class="hint" style="margin:6px 0 10px">Приложението само проверява в GitHub за нова версия при пускане и на всеки 3 часа и предлага да я инсталира. Версия: <span id="app-ver"></span></div>
      <div class="actions"><button data-action="check-update">↻ Провери сега</button></div></div>`}
    <div class="box"><b>Плейър</b>
      <label class="chk"><input type="checkbox" id="auto-next" ${s.autoNext ? 'checked' : ''}> Пускай следващия епизод автоматично</label>
      <label class="chk"><input type="checkbox" id="prefer-bg" ${s.preferBg !== false ? 'checked' : ''}> Предпочитай български звук; ако няма — български субтитри</label>
      <label class="chk">Размер на субтитрите <input type="range" id="sub-size" min="60" max="180" step="10" value="${s.subSize || 100}"> <span id="sub-size-v">${s.subSize || 100}%</span></label></div>
    <div class="box"><b>Телефон</b>
      <div class="hint" style="margin:6px 0 10px">Радиото и телевизията продължават и при загасен екран — тогава в лентата горе стои известие на приложението. На Android 13 и по-нови трябва да разрешиш известията.</div>
      <div class="actions"><button data-action="notif">🔔 Разреши известията</button></div></div>
    </div>`;
  };
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-action="notif"]');
    if (t) { api.native('requestNotifications'); toast('Готово.'); }
  });

  // ---- обновяване на приложението ------------------------------------------
  let upd = null;
  api.on('apk-update', (u) => {
    upd = u;
    $('#update-text').textContent = `✨ Има нова версия ${u.version}.${u.notes ? ' ' + u.notes : ''}`;
    $('#update-restart').textContent = 'Инсталирай';
    $('#update-restart').disabled = false;
    $('#update-bar').classList.remove('hidden');
  });
  $('#update-restart').onclick = async () => {
    if (!upd) return;
    const b = $('#update-restart');
    b.disabled = true; b.textContent = 'Тегля…';
    const r = await api.installUpdate();
    b.disabled = false; b.textContent = 'Инсталирай';
    if (r && r.needPermission) return toast('Разреши „Инсталиране на непознати приложения“ за BE Stream, върни се и натисни „Инсталирай“ пак.', 8000);
    if (r && r.error) return toast('Не успях да изтегля обновлението: ' + r.error, 6000);
  };
  api.onNative('updateProgress', (p) => { if (p && p.pct >= 0) $('#update-restart').textContent = `Тегля… ${p.pct}%`; });

  // ---- плейъри: допир показва контролите, вместо да спира видеото -------------
  const tapGuard = (box, show) => {
    box.addEventListener('click', (e) => {
      if (e.target.tagName === 'VIDEO' && box.classList.contains('idle')) { e.stopPropagation(); e.preventDefault(); show(); }
    }, true);
    box.addEventListener('touchstart', () => show(), { passive: true });
  };
  tapGuard($('#player'), () => showControls());
  tapGuard($('#wtv-player'), () => { if (!$('#wtv-player').classList.contains('mini')) wtvShowControls(); });

  // филмът се пуска на цял екран, хоризонтално
  new MutationObserver(() => {
    const open = !$('#player').classList.contains('hidden');
    if (open !== tapGuard.open) { tapGuard.open = open; if (open) api.fullscreen(true); }
  }).observe($('#player'), { attributes: true, attributeFilter: ['class'] });
  // World TV: смален или спрян — излиза от цял екран
  new MutationObserver(() => {
    const p = $('#wtv-player');
    if ((p.classList.contains('hidden') || p.classList.contains('mini')) && isFs) api.fullscreen(false);
  }).observe($('#wtv-player'), { attributes: true, attributeFilter: ['class'] });

  // ---- онлайн видео, което WebView не пуска -> вграденият плейър на Android ----
  // app.js минава към „stream“ (ffmpeg на компютъра), когато hls.js или <video> се откажат.
  const origLoad = load;
  load = function (t) {
    if (P.mode !== 'stream' || !P.media || !P.media.web || !api.isNative) return origLoad(t);
    const m = P.media, title = $('#p-title').textContent, id = P.item && P.item.id;
    if (P.hls) { try { P.hls.destroy(); } catch {} P.hls = null; }
    video.pause(); video.removeAttribute('src'); video.load();
    $('#spinner').classList.add('hidden');
    toast('Пускам във вградения плейър на телефона…');
    api.nativePlayer({ url: m.directUrl, title, headers: m.headers, hls: !!m.hls, startMs: (t || 0) * 1000 }).then((r) => {
      if (!P.item || P.item.id !== id) return;
      if (r && r.error) toast('Не става и във вградения плейър: ' + r.error, 6000);
      else if (r && r.positionMs > 20000) { lib.progress[id] = Object.assign(lib.progress[id] || {}, { pos: r.positionMs / 1000, at: Date.now() }); api.setProgress({ id, pos: r.positionMs / 1000 }); }
      P.item = null;   // да не презапише прогреса с 0
      closePlayer();
    });
  };

  // ---- радио при загасен екран -----------------------------------------------
  // (на телефона радиото свири в родния плейър със собствена услуга — window.radioAudio)
  if (!ra.native) {
    ra.addEventListener('playing', () => api.native('playback', { on: true, title: (R.cur && R.cur.name) || 'Радио', text: 'Радио · на живо' }));
    ra.addEventListener('pause', () => { if (wtvActive()) return; api.native('playback', { on: false }); });
  }

  const radioShowBar = (s) => {
    R.cur = s; ra.station = s;
    $('#radio-bar').classList.remove('hidden');
    document.body.classList.add('radio-on');
    $('#radio-title').textContent = s.name;
    $('#radio-logo').innerHTML = s.logo ? `<img src="${esc(s.logo)}" referrerpolicy="no-referrer" data-fallback="remove">` : '📻';
  };
  const stations = async () => (R.data || await api.radioList().catch(() => null) || { stations: [] }).stations;

  // при отваряне: ако радиото още свири — показваме го; иначе последното радио чака в лентата с ▶
  (async () => {
    if (!ra.native) return;
    const st = await api.native('radioState');
    const l = await api.getLibrary().catch(() => null);
    const slug = (st && st.playing && st.slug) || (l && l.settings && l.settings.radioLast);
    if (!slug || R.cur) return;
    const s = (await stations()).find(x => x.slug === slug);
    if (!s || R.cur) return;
    radioShowBar(s);
    if (st && st.playing) { ra.adopt(st.song); radioLive(); } else radioStatus('Натисни ▶ за последното радио');
    radioBarUI();
  })();

  // радиото смени станцията само (бутон от заключения екран, слушалките, колата, будилника)
  if (ra.native) ra.addEventListener('station', async () => {
    const s = (await stations()).find(x => x.slug === ra.slugFromNative);
    if (!s) return;
    R.token++; clearTimeout(R.timer);
    radioShowBar(s);
    radioStatus('Свързвам…'); radioBarUI(); radioUpdateGrid();
    api.setSettings({ radioLast: s.slug }).then(st => { lib.settings = st; });
  });

  // списъкът с радиата и любимите — за колата, будилника и „следваща станция“ при заключен екран
  const sendCatalog = async () => {
    if (!ra.native) return;
    const list = await stations();
    api.native('radioCatalog', { stations: list.map(s => ({ slug: s.slug, name: s.name, logo: s.logo || '', streams: s.streams || [] })), favs: (lib.settings && lib.settings.radioFavs) || [] });
  };
  setTimeout(sendCatalog, 1500);
  const origFav = radioToggleFav;
  radioToggleFav = async function (slug) { const r = await origFav(slug); sendCatalog(); return r; };

  // ---- будилник с радио ------------------------------------------------------
  const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
  const pad = (n) => String(n).padStart(2, '0');
  const alarmText = (a) => {
    if (!a || !a.on || !a.next) return 'Изключен.';
    const d = new Date(a.next);
    return 'Следващото събуждане: ' + d.toLocaleDateString('bg-BG', { weekday: 'long', day: 'numeric', month: 'long' }) + ' в ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + '.';
  };
  const alarmBox = () => `<div class="box" id="alarm-box"><b>⏰ Будилник с радио</b>
      <div class="hint" style="margin:6px 0 10px">В зададения час телефонът пуска избраното радио със силата на будилника и плавно го усилва. Ако няма интернет, звъни с обикновения звук. Спира се от известието.</div>
      <div id="alarm-form" class="hint">Зареждам…</div></div>`;
  const alarmFill = async () => {
    const box = $('#alarm-form');
    if (!box) return;
    if (!ra.native) { box.textContent = 'Само в приложението за телефон.'; return; }
    const a = (await api.native('alarmGet')) || { on: false, hour: 7, minute: 0, days: 31 };
    const list = await stations(), f = new Set((lib.settings && lib.settings.radioFavs) || []);
    const sorted = [...list].sort((x, y) => (f.has(y.slug) - f.has(x.slug)));
    const sel = a.slug || (R.cur && R.cur.slug) || (lib.settings && lib.settings.radioLast) || '';
    box.innerHTML = `
      <label class="chk"><input type="checkbox" id="al-on" ${a.on ? 'checked' : ''}> Включен</label>
      <div class="actions" style="margin:8px 0"><input type="time" id="al-time" value="${pad(a.hour)}:${pad(a.minute)}">
        <select id="al-st">${sorted.map(s => `<option value="${esc(s.slug)}" ${s.slug === sel ? 'selected' : ''}>${f.has(s.slug) ? '★ ' : ''}${esc(s.name)}</option>`).join('')}</select></div>
      <div class="actions al-days">${DAYS.map((d, i) => `<label class="chk"><input type="checkbox" data-al-day="${i}" ${a.days & (1 << i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
      <div class="hint">Без отметнат ден — звъни веднъж.</div>
      <div class="actions" style="margin-top:8px"><button class="primary" data-action="al-save">Запази</button></div>
      <div class="hint" id="al-next" style="margin-top:6px">${alarmText(a)}</div>
      ${a.exact === false ? `<div class="hint" style="margin-top:8px">За да звъни точно в часа, разреши „Будилници и напомняния“ за приложението.</div>
      <div class="actions"><button data-action="al-exact">⏰ Разреши точния час</button></div>` : ''}`;
  };
  const origSettings = renderSettings;
  renderSettings = function () { setTimeout(alarmFill, 0); return origSettings().replace(/<\/div>\s*$/, alarmBox() + '</div>'); };
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="al-exact"]')) api.native('alarmExactSettings');
  });
  document.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-action="al-save"]')) return;
    const [h, m] = ($('#al-time').value || '07:00').split(':').map(Number);
    let days = 0;
    document.querySelectorAll('[data-al-day]').forEach(c => { if (c.checked) days |= 1 << +c.dataset.alDay; });
    const slug = $('#al-st').value;
    const s = (await stations()).find(x => x.slug === slug);
    await sendCatalog();
    const a = await api.native('alarmSet', { on: $('#al-on').checked, hour: h || 0, minute: m || 0, days, slug, title: s ? s.name : 'Радио' });
    $('#al-next').textContent = alarmText(a);
    toast(a && a.on ? alarmText(a) : 'Будилникът е изключен.');
  });

  // ---- бутон „Назад“ на Android ----------------------------------------------
  api.onBack(() => {
    const menu = document.querySelector('.menu:not(.hidden)');
    if (menu) return menu.classList.add('hidden');
    if (!$('#player').classList.contains('hidden')) return closePlayer();
    const wp = $('#wtv-player');
    if (!wp.classList.contains('hidden') && !wp.classList.contains('mini')) {
      if (!$('#wtv-side').classList.contains('hidden')) return wtvToggleSide();
      return wtvMinimize();
    }
    if (!PLAY && view.name === 'odetail') { view = { name: 'online' }; return render(); }
    if (view.name === 'online' && O.panel === 'addons') { O.panel = 'browse'; return render(); }
    api.minimize();   // към началния екран — радиото продължава
  });
})();
