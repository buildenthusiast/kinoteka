'use strict';
// Сглобява www/ за Capacitor от компютърната версия (app/renderer + app/lib) и мобилните добавки (web/, src/).
//   node build.js
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = __dirname, APP = path.join(ROOT, '..', 'app'), OUT = path.join(ROOT, 'www');
const R = (...p) => path.join(APP, 'renderer', ...p);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 1) интерфейсът на компютърната версия — без промени
for (const f of ['app.js', 'worldtv.js', 'rec.js', 'radio.js', 'online.js', 'style.css', 'hls.min.js', 'hls.LICENSE.txt']) fs.copyFileSync(R(f), path.join(OUT, f));
for (const f of ['mobile.js', 'mobile.css']) fs.copyFileSync(path.join(ROOT, 'web', f), path.join(OUT, f));
// store.js казва коя версия е: github (по подразбиране). Play версията го подменя с
// android/app/src/play/assets/public/store.js (без онлайн филми и без самообновяване).
fs.writeFileSync(path.join(OUT, 'store.js'), "window.KINO_STORE = 'github';\n" +
  "// BE Stream стил: виолетов акцент, злато само за знака BE.\n" +
  "document.documentElement.style.setProperty('--accent', '#a78bfa');\n" +
  "document.documentElement.style.setProperty('--accent2', '#7c5cf0');\n");

// 2) index.html: същият, с мобилни стилове и window.api преди app.js
let html = fs.readFileSync(R('index.html'), 'utf8');
const csp = "default-src 'self' https://localhost; img-src 'self' data: blob: http: https:; media-src 'self' http: https: blob: data:; connect-src 'self' http: https: blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; worker-src 'self' blob:";
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
html = html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">');
html = html.replace('<link rel="stylesheet" href="style.css">', '<link rel="stylesheet" href="style.css">\n<link rel="stylesheet" href="mobile.css">');
if (!html.includes('<script src="app.js"></script>')) throw new Error('index.html: няма app.js');
html = html.replace('<script src="app.js"></script>', '<script src="store.js"></script>\n<script src="api.js"></script>\n<script src="app.js"></script>');
html = html.replace('</body>', '<script src="mobile.js"></script>\n</body>');
fs.writeFileSync(path.join(OUT, 'index.html'), html);

// 3) api.js: app/lib/*.js с заместители на модулите на Node
const shim = (n) => path.join(ROOT, 'src', 'shims', n);
esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'api.js')],
  outfile: path.join(OUT, 'api.js'),
  bundle: true, format: 'iife', platform: 'browser', target: ['chrome90'],
  alias: {
    fs: shim('fs.js'), https: shim('http.js'), http: shim('http.js'), zlib: shim('zlib.js'), crypto: shim('crypto.js'),
    child_process: shim('empty.js'), path: 'path-browserify'
  },
  inject: [shim('globals.js')],
  define: { __dirname: '"/app/lib"' },
  legalComments: 'none', logLevel: 'warning'
});
console.log('www/ е готова:', fs.readdirSync(OUT).join(', '));
