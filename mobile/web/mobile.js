'use strict';
// =========================================================================
// Кинотека за телефон: настройва интерфейса на компютърната версия (app.js,
// worldtv.js, radio.js, online.js) за сензорен екран. Зарежда се последен.
// =========================================================================
(() => {
  const api = window.api;
  document.body.classList.add('mobile');

  // ---- раздели долу -------------------------------------------------------
  const TABS = { online: ['🍿', 'Филми'], wtv: ['🌍', 'World TV'], radio: ['📻', 'Радио'], settings: ['⚙️', 'Настройки'] };
  const nav = $('#nav');
  for (const [v, [ic, label]] of Object.entries(TABS)) {
    const b = nav.querySelector(`[data-view="${v}"]`);
    if (b) { b.innerHTML = `<span class="ic">${ic}</span><span>${label}</span>`; nav.appendChild(b); }
  }
  const last = localStorage.getItem('kino-tab');
  view = { name: TABS[last] ? last : 'online' };
  nav.addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b && TABS[b.dataset.view]) localStorage.setItem('kino-tab', b.dataset.view); }, true);

  // няма локална библиотека: „Начало“ води към онлайн филмите
  renderHome = function () { view = { name: 'online' }; return renderOnline(); };

  // ---- настройки: същите като на компютъра, без папки/TMDB/OpenSubtitles ----
  renderSettings = function () {
    const s = lib.settings;
    api.version().then(v => { const el = $('#app-ver'); if (el) el.textContent = v; });
    return `<div class="settings"><h2>Настройки</h2>
    ${profilesBox()}
    <div class="box"><b>Обновления</b>
      <div class="hint" style="margin:6px 0 10px">Приложението само проверява в GitHub за нова версия при пускане и на всеки 3 часа и предлага да я инсталира. Версия: <span id="app-ver"></span></div>
      <div class="actions"><button data-action="check-update">↻ Провери сега</button></div></div>
    <div class="box"><b>Плейър</b>
      <label class="chk"><input type="checkbox" id="auto-next" ${s.autoNext ? 'checked' : ''}> Пускай следващия епизод автоматично</label>
      <label class="chk"><input type="checkbox" id="prefer-bg" ${s.preferBg !== false ? 'checked' : ''}> Предпочитай български звук; ако няма — български субтитри</label>
      <label class="chk">Размер на субтитрите <input type="range" id="sub-size" min="60" max="180" step="10" value="${s.subSize || 100}"> <span id="sub-size-v">${s.subSize || 100}%</span></label></div>
    <div class="box"><b>Телефон</b>
      <div class="hint" style="margin:6px 0 10px">Радиото и телевизията продължават и при загасен екран — тогава в лентата горе стои известие „Кинотека“. На Android 13 и по-нови трябва да разрешиш известията.</div>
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
    if (r && r.needPermission) return toast('Разреши „Инсталиране на непознати приложения“ за Кинотека, върни се и натисни „Инсталирай“ пак.', 8000);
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
  const ra = $('#radio-audio');
  ra.addEventListener('playing', () => api.native('playback', { on: true, title: (R.cur && R.cur.name) || 'Радио', text: 'Радио · на живо' }));
  ra.addEventListener('pause', () => { if (wtvActive()) return; api.native('playback', { on: false }); });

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
    if (view.name === 'odetail') { view = { name: 'online' }; return render(); }
    if (view.name === 'online' && O.panel === 'addons') { O.panel = 'browse'; return render(); }
    api.minimize();   // към началния екран — радиото продължава
  });
})();
