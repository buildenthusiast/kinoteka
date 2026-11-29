'use strict';
// Български AI субтитри на живо (само за компютъра): пуска lib/livesubs.py през uv
// (същия Python инструмент като за AI войсоувъра, в %LOCALAPPDATA%\KinotekaTools\uv).
// Звукът идва от плейъра на World TV, текстът се връща към него. Всичко върви локално.
const { spawn, execFile } = require('child_process');
const https = require('https');
const fs = require('fs');
const path = require('path');

const UV_URL = 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip';
const DEPS = ['faster-whisper', 'transformers', 'sentencepiece', 'torch', 'numpy'];

function uvDir() { return path.join(process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local'), 'KinotekaTools', 'uv'); }
function uvExe() { return path.join(uvDir(), process.platform === 'win32' ? 'uv.exe' : 'uv'); }

function download(url, file, redirects = 6) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Kinoteka' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) { res.resume(); return resolve(download(new URL(res.headers.location, url).href, file, redirects - 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const w = fs.createWriteStream(file);
      res.pipe(w); w.on('finish', () => w.close(resolve)); w.on('error', reject);
    }).on('error', reject);
  });
}

async function ensureUv(onStatus) {
  const exe = uvExe();
  if (fs.existsSync(exe)) return exe;
  if (process.platform !== 'win32') throw new Error('Нужен е uv (https://docs.astral.sh/uv/) в ' + exe);
  onStatus('Тегля Python инструмента (еднократно, ~20 MB)…');
  fs.mkdirSync(uvDir(), { recursive: true });
  const zip = path.join(uvDir(), 'uv.zip');
  await download(UV_URL, zip);
  await new Promise((res, rej) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -Force -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${uvDir().replace(/'/g, "''")}'`], { windowsHide: true }, (e) => e ? rej(e) : res()));
  try { fs.unlinkSync(zip); } catch {}
  if (!fs.existsSync(exe)) throw new Error('Не успях да изтегля uv.exe');
  return exe;
}

class LiveSubs {
  constructor(onMsg) { this.onMsg = onMsg; this.proc = null; this.ready = false; this.starting = null; }
  status(s) { this.onMsg({ status: s }); }
  async start(opts = {}) {
    if (this.proc) return { ok: true, ready: this.ready };
    if (this.starting) return this.starting;
    this.starting = (async () => {
      try {
        const uv = await ensureUv((s) => this.status(s));
        this.status('Подготвям Python и библиотеките (първия път ~1 GB, няколко минути)…');
        const args = ['run', '--python', '3.12', ...DEPS.flatMap(d => ['--with', d]), path.join(__dirname, 'livesubs.py')];
        const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', HF_HUB_DISABLE_SYMLINKS_WARNING: '1', TOKENIZERS_PARALLELISM: 'false' };
        if (opts.model) env.KINOTEKA_LSUB_MODEL = String(opts.model);
        const p = spawn(uv, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        this.proc = p; this.ready = false;
        let outBuf = '', errTail = '';
        p.stdout.on('data', (d) => {
          outBuf += d.toString('utf8');
          let i;
          while ((i = outBuf.indexOf('\n')) >= 0) {
            const line = outBuf.slice(0, i).trim(); outBuf = outBuf.slice(i + 1);
            if (!line) continue;
            let m; try { m = JSON.parse(line); } catch { continue; }
            if (m.ready) this.ready = true;
            this.onMsg(m);
          }
        });
        p.stderr.on('data', (d) => {
          errTail = (errTail + d.toString('utf8')).slice(-2000);
          const last = d.toString('utf8').split(/\r?\n|\r/).map(s => s.trim()).filter(Boolean).pop();
          // напредък на тегленето (uv / Hugging Face), за да не изглежда, че е забило
          if (!this.ready && last && /(Downloading|Downloaded|Installed|Prepared|Resolved|\d+%)/.test(last)) this.status('Подготвям: ' + last.slice(0, 120));
        });
        p.on('exit', (code) => {
          if (this.proc !== p) return;
          this.proc = null; this.ready = false;
          if (code) this.onMsg({ error: 'AI субтитрите спряха (код ' + code + '). ' + (errTail.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 300)) });
          this.onMsg({ stopped: true });
        });
        p.stdin.on('error', () => {});
        return { ok: true, ready: false };
      } catch (e) {
        this.onMsg({ error: 'Не мога да пусна AI субтитрите: ' + e.message });
        return { ok: false, error: e.message };
      } finally { this.starting = null; }
    })();
    return this.starting;
  }
  push(buf, t) {
    if (!this.proc || !this.ready || !buf) return;
    const b = Buffer.from(buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf);
    if (!b.length || b.length > 16000 * 4 * 10) return;
    this.proc.stdin.write(JSON.stringify({ a: b.toString('base64'), t: +t || 0 }) + '\n');
  }
  reset() { if (this.proc && this.ready) this.proc.stdin.write('{"cmd":"reset"}\n'); }
  stop() {
    const p = this.proc; this.proc = null; this.ready = false;
    if (!p) return;
    try { p.stdin.end(); } catch {}
    try { if (process.platform === 'win32') execFile('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {}); else p.kill(); } catch {}
  }
}

module.exports = { LiveSubs };
