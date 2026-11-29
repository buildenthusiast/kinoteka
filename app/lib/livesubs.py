# -*- coding: utf-8 -*-
"""
Български AI субтитри на живо за World TV (Кинотека).

Кинотека праща звука на канала (16 kHz, моно, float32) на редове през stdin:
  {"a": "<base64>", "t": <време във видеото в края на парчето>}
  {"cmd": "reset"}            — смяна на канала
Отговаря на редове в stdout:
  {"status": "..."}  {"ready": true, "model": "small"}  {"cue": {"t0":..,"t1":..,"text":"..","lang":"en"}}

Разпознаване на говора: faster-whisper (локално, на процесора).
Превод на български: Helsinki-NLP/opus-mt-tc-big-en-bg (локално). Ако каналът не е на английски
(напр. HGTV Италия), whisper първо превежда на английски, после — на български.
Нищо не се праща в интернет; първия път се теглят моделите (~800 MB).
"""
import base64, json, os, queue, sys, threading, time

import numpy as np

SR = 16000
OUT_LOCK = threading.Lock()


def out(obj):
    with OUT_LOCK:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
        sys.stdout.flush()


def status(s):
    out({'status': s})


threads = max(2, (os.cpu_count() or 4) // 2)
os.environ.setdefault('OMP_NUM_THREADS', str(threads))

status('Зареждам разпознаването на говор (първия път се тегли ~500 MB)…')
from faster_whisper import WhisperModel  # noqa: E402

MODEL_NAME = os.environ.get('KINOTEKA_LSUB_MODEL', 'small')


def load_whisper(name):
    return WhisperModel(name, device='cpu', compute_type='int8', cpu_threads=threads)


wm = load_whisper(MODEL_NAME)

status('Зареждам превода на български (първия път се тегли ~300 MB)…')
import torch  # noqa: E402
from transformers import MarianMTModel, MarianTokenizer  # noqa: E402
torch.set_num_threads(threads)
MT_NAME = 'Helsinki-NLP/opus-mt-tc-big-en-bg'
tok = MarianTokenizer.from_pretrained(MT_NAME)
mt = MarianMTModel.from_pretrained(MT_NAME).eval()


def to_bg(text):
    with torch.no_grad():
        b = tok([text], return_tensors='pt', truncation=True, max_length=256)
        g = mt.generate(**b, num_beams=2, max_new_tokens=200)
    return tok.decode(g[0], skip_special_tokens=True).strip()


out({'ready': True, 'model': MODEL_NAME})

jobs = queue.Queue()
gen = 0            # брояч на канала: старите парчета след смяна се изхвърлят
lang_votes = []    # езикът на канала: първите няколко разпознавания гласуват


def worker():
    global wm, MODEL_NAME
    prev = ''
    slow = 0
    while True:
        g, audio, t1 = jobs.get()
        # ако изоставаме — пропускаме по-старите парчета, за да не закъсняват субтитрите
        while jobs.qsize() > 1:
            g, audio, t1 = jobs.get()
        if g != gen:
            prev = ''
            continue
        dur = len(audio) / SR
        t0 = t1 - dur
        start = time.time()
        lang = None
        if len(lang_votes) >= 3:
            lang = max(set(lang_votes), key=lang_votes.count)
        task = 'transcribe' if lang in (None, 'en', 'bg') else 'translate'
        try:
            segs, info = wm.transcribe(audio, language=lang, task=task, beam_size=1, vad_filter=True,
                                       condition_on_previous_text=False, initial_prompt=prev[-200:] or None,
                                       without_timestamps=True)
            text = ' '.join(s.text.strip() for s in segs).strip()
        except Exception as e:  # noqa: BLE001
            status('Грешка при разпознаването: ' + str(e)[:200])
            continue
        if lang is None and info and info.language_probability > 0.6:
            lang_votes.append(info.language)
            if len(lang_votes) == 3:
                status('Езикът на канала: ' + max(set(lang_votes), key=lang_votes.count))
        src = lang or (info.language if info else '')
        if lang is None and src not in ('en', 'bg') and text:
            # езикът още не е заключен, а парчето не е на английски — превеждаме го отделно
            try:
                segs, _ = wm.transcribe(audio, language=src, task='translate', beam_size=1, vad_filter=True,
                                        without_timestamps=True)
                text = ' '.join(s.text.strip() for s in segs).strip()
            except Exception:  # noqa: BLE001
                pass
        if g != gen or not text or len(text) < 2:
            continue
        prev = text
        try:
            bg = text if src == 'bg' else to_bg(text)
        except Exception as e:  # noqa: BLE001
            status('Грешка при превода: ' + str(e)[:200])
            continue
        if g != gen:
            continue
        out({'cue': {'t0': round(t0, 2), 't1': round(t1, 2), 'text': bg, 'lang': src,
                     'lag': round(time.time() - start, 2)}})
        # бавен компютър: минаваме на по-малкия модел
        took = time.time() - start
        slow = slow + 1 if took > dur * 0.9 else max(0, slow - 1)
        if slow >= 4 and MODEL_NAME != 'base':
            status('Компютърът не смогва — минавам на по-лекия модел (по-бързо, малко по-неточно).')
            MODEL_NAME = 'base'
            wm = load_whisper('base')
            slow = 0


threading.Thread(target=worker, daemon=True).start()

# ---- нарязване на звука на изречения: по паузите, но най-много ~7 сек ----
buf = np.zeros(0, dtype=np.float32)
buf_t = 0.0
noise = 0.003
FRAME = int(SR * 0.03)


def cut_point(x):
    """Къде да срежем: последната пауза (>=0.35 сек) след първите 2 сек, или -1."""
    global noise
    n = len(x) // FRAME
    if n == 0:
        return -1
    e = np.sqrt(np.mean(x[:n * FRAME].reshape(n, FRAME) ** 2, axis=1))
    noise = 0.95 * noise + 0.05 * float(np.percentile(e, 20))
    quiet = e < max(noise * 2.5, 0.004)
    need = int(0.35 / 0.03)
    run = 0
    for i in range(n - 1, int(2.0 / 0.03), -1):
        run = run + 1 if quiet[i] else 0
        if run >= need:
            return (i + need // 2) * FRAME
    return -1


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        m = json.loads(line)
    except ValueError:
        continue
    if m.get('cmd') == 'reset':
        gen += 1
        lang_votes.clear()
        buf = np.zeros(0, dtype=np.float32)
        continue
    if 'a' not in m:
        continue
    a = np.frombuffer(base64.b64decode(m['a']), dtype='<f4')
    buf = np.concatenate([buf, a])
    buf_t = float(m.get('t', 0))
    dur = len(buf) / SR
    if dur < 2.5:
        continue
    k = cut_point(buf)
    if k < 0 and dur < 7.0:
        continue
    if k < 0:
        k = len(buf)
    chunk, buf = buf[:k], buf[k:]
    end_t = buf_t - len(buf) / SR
    if float(np.sqrt(np.mean(chunk ** 2))) < 0.002:
        continue   # тишина
    jobs.put((gen, chunk.copy(), end_t))
