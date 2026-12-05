'use strict';
// Заместник на <audio id="radio-audio"> за телефона: радиото свири в родния плейър (RadioService),
// който продължава при заключен екран, след разговор и при прекъсната връзка.
// radio.js го ползва като обикновен audio елемент (src, play, pause, volume, събития).
const native = require('./native');

function create() {
  const el = document.createElement('span');   // само за събитията
  let src = '', paused = true, volume = 1, muted = false;
  const fire = (t) => el.dispatchEvent(new Event(t));
  const send = () => native.call('radioVolume', { volume: muted ? 0 : volume });
  const title = () => (ra.station && ra.station.name) || 'Радио';
  const slug = () => (ra.station && ra.station.slug) || '';

  const ra = {
    native: true,
    station: null,   // радиото, което се пуска (radio.js го задава)
    song: null,      // името на песента от потока, ако радиото го дава
    get src() { return src; },
    set src(u) { src = String(u || ''); },
    getAttribute: (k) => (k === 'src' && src ? src : null),
    removeAttribute: (k) => { if (k === 'src') src = ''; },
    load() {},
    get paused() { return paused; },
    get volume() { return volume; },
    set volume(v) { volume = Math.min(1, Math.max(0, +v || 0)); send(); fire('volumechange'); },
    get muted() { return muted; },
    set muted(m) { muted = !!m; send(); fire('volumechange'); },
    play() {
      if (!src) return Promise.reject(new Error('no src'));
      ra.song = null;
      paused = false;
      fire('play');
      native.call('radioPlay', { url: src, title: title(), slug: slug() });
      fire('waiting');
      return Promise.resolve();
    },
    pause() {
      if (paused) return;
      paused = true;
      native.call('radioStop');
      fire('pause');
    },
    addEventListener: (t, fn, o) => el.addEventListener(t, fn, o),
    removeEventListener: (t, fn, o) => el.removeEventListener(t, fn, o),
    // радиото свири, но страницата е заредена наново (напр. след изчерпана памет)
    adopt(song) { paused = false; ra.song = song || null; },
  };

  if (native.Kino) {
    native.Kino.addListener('radio', (e) => {
      const st = e && e.state;
      if (st === 'meta') { ra.song = e.detail || null; fire('meta'); }
      else if (st === 'next' || st === 'prev') fire(st);
      else if (st === 'station') { ra.slugFromNative = e.slug; paused = false; ra.song = null; fire('station'); }
      else if (st === 'playing') { if (paused) paused = false; fire('playing'); }
      else if (st === 'waiting') { if (!paused) fire('waiting'); }
      else if (st === 'reconnecting') { if (!paused) { fire('waiting'); fire('reconnecting'); } }
      else if (st === 'interrupted') fire('interrupted');
      else if (st === 'error') { if (!paused) fire('error'); }
      else if (st === 'stopped') { if (!paused) { paused = true; fire('pause'); } }
    });
  }
  return ra;
}

module.exports = { create };
