'use strict';
// "Preparar para TV": convierte en segundo plano a MP4 H.264/AAC (solo si el usuario lo pide).
// Cola de una conversion a la vez. Nunca toca los originales.
const fs = require('fs');
const path = require('path');
const log = require('./logger').make('preparar');
const ff = require('./ffmpeg');
const library = require('./library');
const settings = require('./settings');
const tc = require('./transcode');
const { paths } = require('./config');
const { JsonStore } = require('./jsonstore');

const store = new JsonStore(path.join(paths.DATA_DIR, 'prepared.json'), { items: {} });
const queue = [];          // epIds
const errors = {};         // epId -> mensaje
let current = null;        // {epId, percent, proc}
let working = false;

function fileFor(epId) { return path.join(paths.PREPARED_DIR, epId + '.mp4'); }

function preparedFor(ep, audioIdx) {
  const it = store.data.items[ep.id];
  if (!it) return null;
  const f = fileFor(ep.id);
  try {
    if (!fs.statSync(f).size) return null;
    if (it.srcSize !== ep.size || Math.floor(it.srcMtime) !== Math.floor(ep.mtime)) return null; // el original cambio
  } catch (e) { return null; }
  if (audioIdx !== undefined && audioIdx !== null && audioIdx !== it.audioIndex) return null;
  return f;
}

function enqueueSeries(seriesId) {
  const s = library.getSeries(seriesId);
  if (!s) return { error: 'Serie no encontrada.' };
  let n = 0;
  s.episodes.forEach((e) => {
    if (preparedFor(e)) return;
    if (queue.indexOf(e.id) >= 0 || (current && current.epId === e.id)) return;
    delete errors[e.id];
    queue.push(e.id);
    n++;
  });
  log.info('Preparar para TV: "' + s.title + '" -> ' + n + ' capitulos en cola');
  work();
  return { queued: n };
}

function cancelSeries(seriesId) {
  const s = library.getSeries(seriesId);
  if (!s) return;
  const ids = s.episodes.map((e) => e.id);
  for (let i = queue.length - 1; i >= 0; i--) if (ids.indexOf(queue[i]) >= 0) queue.splice(i, 1);
  if (current && ids.indexOf(current.epId) >= 0) { current.cancelled = true; try { current.proc.kill('SIGKILL'); } catch (e) { /* */ } }
}

function removeSeries(seriesId) {
  cancelSeries(seriesId);
  const s = library.getSeries(seriesId);
  if (!s) return;
  s.episodes.forEach((e) => {
    try { fs.unlinkSync(fileFor(e.id)); } catch (x) { /* */ }
    delete store.data.items[e.id];
  });
  store.save();
}

function seriesStatus(seriesId) {
  const s = library.getSeries(seriesId);
  if (!s) return null;
  const ids = s.episodes.map((e) => e.id);
  const ready = s.episodes.filter((e) => preparedFor(e)).length;
  const queued = queue.filter((id) => ids.indexOf(id) >= 0).length;
  const running = current && ids.indexOf(current.epId) >= 0 ? { epId: current.epId, percent: Math.round(current.percent) } : null;
  const errs = ids.filter((id) => errors[id]).map((id) => errors[id]);
  const active = queued > 0 || !!running;
  const pct = ids.length ? Math.round(((ready + (running ? current.percent / 100 : 0)) / ids.length) * 100) : 0;
  return { total: ids.length, ready, queued, running, active, percent: pct, errors: errs.slice(0, 3) };
}

function overview() {
  return { queued: queue.length, current: current ? { epId: current.epId, percent: Math.round(current.percent) } : null };
}

async function work() {
  if (working) return;
  working = true;
  try {
    while (queue.length) {
      const id = queue.shift();
      const ep = library.getEpisode(id);
      if (!ep) continue;
      try { await convert(ep); } catch (e) { errors[id] = (ep.title || ep.name) + ': ' + e.message; log.error('Preparar fallo para "' + ep.name + '": ' + e.message); }
    }
  } finally { working = false; current = null; }
}

async function convert(ep) {
  if (!ff.status.ready) throw new Error('FFmpeg no disponible.');
  const p = await ff.probe(ep.file, ep.size, ep.mtime);
  if (!p.ok) throw new Error(p.error || 'archivo ilegible');
  const audioIdx = tc.pickAudio(p, {});
  const limits = settings.get().transcode.tv;
  const v = p.video;
  const copyV = v && v.codec === 'h264' && v.bitDepth === 8 && /yuv420p|yuvj420p/.test(v.pixFmt) && !v.interlaced && v.height <= limits.maxHeight;
  const a = audioIdx >= 0 ? p.audio[audioIdx] : null;
  const copyA = !a || (a.codec === 'aac' && a.channels <= 2);
  const out = fileFor(ep.id);
  const part = out + '.part';
  let encoder = ff.pickEncoder(settings.get().transcode.hwAccel);
  for (let attempt = 0; attempt < 2; attempt++) {
    const args = ['-hide_banner', '-nostdin', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-fflags', '+genpts', '-i', ep.file, '-map', '0:v:0'];
    if (audioIdx >= 0) args.push('-map', '0:a:' + audioIdx);
    args.push('-sn', '-dn');
    if (copyV) args.push('-c:v', 'copy'); else args.push.apply(args, tc.videoEncodeArgs(encoder, p, limits));
    if (copyA) { if (a) args.push('-c:a', 'copy'); } else args.push.apply(args, tc.AUDIO_AAC_ARGS);
    args.push('-movflags', '+faststart', '-f', 'mp4', '-y', part);
    log.info('Preparando "' + ep.name + '" (video ' + (copyV ? 'copia' : encoder) + ', audio ' + (copyA ? 'copia' : 'AAC') + ')');
    current = { epId: ep.id, percent: 0, proc: null, cancelled: false };
    const res = await new Promise((resolve) => {
      const proc = ff.spawnFf(args, { stdio: ['ignore', 'pipe', 'pipe'] });
      current.proc = proc;
      let err = '';
      proc.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-2000); });
      proc.stdout.on('data', (d) => {
        const m = String(d).match(/out_time_(?:us|ms)=(\d+)/g);
        if (m && p.duration > 0) {
          const last = parseInt(m[m.length - 1].split('=')[1], 10);
          current.percent = Math.min(99, (last / 1e6 / p.duration) * 100);
        }
      });
      proc.on('close', (code) => resolve({ code, err }));
    });
    if (current.cancelled) { try { fs.unlinkSync(part); } catch (e) { /* */ } current = null; return; }
    if (res.code === 0) {
      fs.renameSync(part, out);
      store.data.items[ep.id] = { srcSize: ep.size, srcMtime: ep.mtime, audioIndex: audioIdx, created: Date.now() };
      store.save();
      log.info('Preparado: "' + ep.name + '"');
      current = null;
      return;
    }
    try { fs.unlinkSync(part); } catch (e) { /* */ }
    if (encoder !== 'libx264' && !copyV && attempt === 0) { ff.disableEncoder(encoder); encoder = 'libx264'; continue; }
    current = null;
    throw new Error('FFmpeg termino con error: ' + res.err.trim().split('\n').slice(-2).join(' | '));
  }
}

function clearAll() {
  let n = 0;
  try { for (const f of fs.readdirSync(paths.PREPARED_DIR)) { fs.unlinkSync(path.join(paths.PREPARED_DIR, f)); n++; } } catch (e) { /* */ }
  store.data.items = {};
  store.save();
  return n;
}

function cancelAll() {
  queue.length = 0;
  if (current) { current.cancelled = true; try { current.proc.kill('SIGKILL'); } catch (e) { /* */ } }
}

module.exports = { preparedFor, enqueueSeries, cancelSeries, removeSeries, seriesStatus, overview, clearAll, cancelAll };
