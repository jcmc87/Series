'use strict';
// Pipeline de reproduccion: decide el modo (directo / remux / audio / completa / mp4 fragmentado)
// y gestiona las sesiones de FFmpeg (HLS con seek por reinicio, MP4 fragmentado, limites, limpieza).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const log = require('./logger').make('reproduccion');
const ff = require('./ffmpeg');
const settings = require('./settings');
const prepare = require('./prepare');
const tc = require('./transcode');
const subtitles = require('./subtitles');
const { paths } = require('./config');

const MODE_LABEL = {
  direct: 'Directo', remux: 'Remux (sin recodificar)', audio: 'Audio transcodificado',
  full: 'Transcodificando', fmp4: 'MP4 fragmentado (ultimo recurso)'
};
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', ts: 'video/mp2t', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg' };

class PlayError extends Error {
  constructor(msg, status, code) { super(msg); this.status = status || 500; this.code = code || 'error'; }
}

const sessions = new Map();

// ---------- capacidades ----------
function normCaps(c) {
  c = c || {};
  const b = (k, d) => (c[k] === undefined ? d : !!c[k]);
  return {
    h264: b('h264', true), hevc: b('hevc', false), vp9: b('vp9', false), av1: b('av1', false),
    aac: b('aac', true), mp3: b('mp3', true), ac3: b('ac3', false), eac3: b('eac3', false), opus: b('opus', false),
    mp4: b('mp4', true), webm: b('webm', false), hlsNative: b('hlsNative', false), mse: b('mse', false), hlsjs: b('hlsjs', true)
  };
}

function limitsFor(kind) {
  const t = settings.get().transcode;
  return t[kind] || t.pc;
}

// ---------- decision del modo ----------
function directCheck(probe, caps, audioIdx) {
  const v = probe.video;
  if (!v) return null;
  const ext = probe.ext;
  const a = audioIdx >= 0 ? probe.audio[audioIdx] : null;
  const isMp4 = ['mp4', 'm4v', 'mov'].indexOf(ext) >= 0 && (probe.container === 'mp4' || probe.container === 'mov');
  const isWebm = ext === 'webm' && probe.container === 'webm';
  if (!isMp4 && !isWebm) return null;
  if (isMp4 && !caps.mp4) return null;
  if (isWebm && !caps.webm) return null;
  if (probe.audio.length > 1 && audioIdx !== 0) return null; // el navegador solo reproduce la pista por defecto
  let vOk = false;
  if (isMp4) {
    vOk = (v.codec === 'h264' && v.bitDepth === 8 && caps.h264 && /^yuvj?420p$/.test(v.pixFmt || 'yuv420p'))
      || (v.codec === 'hevc' && caps.hevc && v.bitDepth <= 10) || (v.codec === 'vp9' && caps.vp9) || (v.codec === 'av1' && caps.av1);
  } else {
    vOk = (v.codec === 'vp8') || (v.codec === 'vp9' && caps.vp9) || (v.codec === 'av1' && caps.av1);
  }
  if (!vOk) return null;
  let aOk = true;
  if (a) {
    if (isMp4) aOk = (a.codec === 'aac' && caps.aac) || (a.codec === 'mp3' && caps.mp3) || (a.codec === 'ac3' && caps.ac3) || (a.codec === 'eac3' && caps.eac3) || (a.codec === 'opus' && caps.opus);
    else aOk = (a.codec === 'opus' && caps.opus) || a.codec === 'vorbis';
  }
  if (!aOk) return null;
  return 'Contenedor ' + probe.container.toUpperCase() + ' con ' + v.codec.toUpperCase() + (a ? '/' + a.codec.toUpperCase() : '') + ' compatible con este dispositivo.';
}

function plan(probe, capsIn, kind, audioIdx) {
  const caps = normCaps(capsIn);
  const limits = limitsFor(kind);
  const v = probe.video;
  const a = audioIdx >= 0 ? probe.audio[audioIdx] : null;
  const hlsOk = caps.hlsNative || caps.hlsjs;
  const vidCopy = !!(v && v.codec === 'h264' && v.bitDepth === 8 && caps.h264 && /^yuvj?420p$/.test(v.pixFmt || 'yuv420p') && v.height <= limits.maxHeight * 1.5);
  const audCopy = !a || ((a.codec === 'aac' || a.codec === 'mp3') && a.channels <= 2);
  const modes = [];
  const d = directCheck(probe, caps, audioIdx);
  if (d) modes.push({ mode: 'direct', reason: d });
  if (hlsOk) {
    const why = [];
    if (v && v.codec !== 'h264') why.push('video ' + v.codec.toUpperCase());
    if (v && v.bitDepth > 8) why.push(v.bitDepth + '-bit');
    if (v && v.hdr) why.push('HDR');
    if (a && !audCopy) why.push('audio ' + a.codec.toUpperCase() + (a.channels > 2 ? ' ' + a.channels + 'ch' : ''));
    if (vidCopy && audCopy) modes.push({ mode: 'remux', reason: 'El contenedor ' + String(probe.container).toUpperCase() + ' no es reproducible aqui; video y audio son compatibles: se reempaqueta a HLS sin recodificar.' });
    if (vidCopy && !audCopy) modes.push({ mode: 'audio', reason: 'Video H.264 compatible (se copia); el audio (' + (a ? a.codec.toUpperCase() : '?') + ') se convierte a AAC estereo.' });
    if (v) modes.push({ mode: 'full', reason: 'Se recodifica a H.264 ' + limits.maxHeight + 'p / AAC' + (why.length ? ' porque: ' + why.join(', ') : '') + '.' });
  }
  modes.push({ mode: 'fmp4', reason: hlsOk ? 'Ultimo recurso: MP4 fragmentado por streaming.' : 'El dispositivo no soporta MSE/HLS: MP4 fragmentado por streaming.' });
  return { modes, vidCopy, audCopy, hlsOk, caps, limits };
}

function signature(probe) {
  const v = probe.video;
  const a = probe.audio[0];
  return [probe.container, v ? v.codec + v.bitDepth : '-', a ? a.codec : '-'].join('|');
}

// ---------- sesiones ----------
function runningCount(excludeDevice) {
  let n = 0;
  sessions.forEach((s) => { if (s.proc && s.proc.exitCode === null && s.deviceId !== excludeDevice) n++; });
  return n;
}

function checkLimit(deviceId) {
  const max = settings.get().transcode.maxSessions;
  if (runningCount(deviceId) >= max) {
    throw new PlayError('Se alcanzo el limite de ' + max + ' transcodificaciones simultaneas. Detén otra reproduccion o sube el limite en Ajustes > Servidor.', 429, 'limit');
  }
}

function killProc(s) {
  if (s.proc) {
    s.proc.__killed = true;
    try { s.proc.kill('SIGKILL'); } catch (e) { /* ya terminado */ }
    s.proc = null;
  }
}

function rmDir(dir) {
  fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }, () => {});
}

function destroy(s, reason) {
  killProc(s);
  sessions.delete(s.id);
  rmDir(path.join(paths.HLS_DIR, s.id));
  log.debug('Sesion ' + s.id + ' cerrada (' + reason + ')');
}

function stopDevice(deviceId, exceptId) {
  sessions.forEach((s) => { if (s.deviceId === deviceId && s.id !== exceptId) destroy(s, 'dispositivo inicio otra reproduccion'); });
}

function stop(sid) { const s = sessions.get(sid); if (s) destroy(s, 'detenida'); }

function explain(tail) {
  const t = tail || '';
  if (/Invalid data found|moov atom not found|corrupt/i.test(t)) return 'El archivo parece corrupto o incompleto.';
  if (/No such file|Permission denied|I\/O error/i.test(t)) return 'No se puede leer el archivo (¿disco desconectado o sin permisos?).';
  if (/Unknown encoder|Encoder .* not found/i.test(t)) return 'Esta version de FFmpeg no incluye el codificador necesario.';
  if (/nvcuda|CUDA|NVENC|qsv|amf/i.test(t)) return 'Fallo el codificador por hardware.';
  return 'FFmpeg termino con error.';
}

function stderrTail(s) { return (s.stderr || '').trim().split('\n').slice(-4).join(' | ').slice(0, 500); }

function buildArgs(s, startAt, outputKind, outDir, encoder) {
  const probe = s.probe;
  const args = ['-hide_banner', '-nostdin', '-v', 'warning'];
  if (startAt > 0) args.push('-ss', startAt.toFixed(3));
  args.push('-fflags', '+genpts', '-i', s.file);
  args.push('-map', '0:v:0');
  if (s.audioIdx >= 0) args.push('-map', '0:a:' + s.audioIdx);
  args.push('-sn', '-dn', '-map_metadata', '-1');
  const copyVideo = s.mode === 'remux' || s.mode === 'audio' || (s.mode === 'fmp4' && s.vidCopy);
  if (copyVideo) args.push('-c:v', 'copy', '-avoid_negative_ts', 'make_zero');
  else {
    args.push.apply(args, tc.videoEncodeArgs(encoder, probe, s.limits));
    args.push.apply(args, tc.KEYFRAME_ARGS);
  }
  const copyAudio = s.mode === 'remux' || (s.mode === 'fmp4' && s.audCopy);
  if (s.audioIdx >= 0) { if (copyAudio) args.push('-c:a', 'copy'); else args.push.apply(args, tc.AUDIO_AAC_ARGS); }
  args.push('-max_muxing_queue_size', '2048');
  if (outputKind === 'hls') {
    args.push('-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'event', '-hls_list_size', '0',
      '-hls_flags', 'independent_segments+temp_file', '-hls_segment_type', 'mpegts',
      '-hls_segment_filename', path.join(outDir, 'seg_%05d.ts'), path.join(outDir, 'index.m3u8'));
  } else {
    args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  }
  return args;
}

function waitReady(dir, proc, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      try {
        const txt = fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8');
        if (txt.indexOf('#EXTINF') >= 0) { clearInterval(iv); return resolve(); }
      } catch (e) { /* aun no existe */ }
      if (proc.exitCode !== null || proc.__killed) { clearInterval(iv); return reject(new Error('ffmpeg termino antes de generar el primer segmento (codigo ' + proc.exitCode + ')')); }
      if (Date.now() - t0 > timeoutMs) { clearInterval(iv); reject(new Error('Tiempo de espera agotado generando el primer segmento (' + Math.round(timeoutMs / 1000) + ' s).')); }
    }, 200);
  });
}

async function startHls(s, startAt) {
  killProc(s);
  if (s.probe.duration > 0) startAt = Math.max(0, Math.min(startAt, s.probe.duration - 3));
  s.gen++;
  s.offset = startAt;
  s.idleStopped = false;
  const dir = path.join(paths.HLS_DIR, s.id, 'g' + s.gen);
  fs.mkdirSync(dir, { recursive: true });
  let encoder = s.mode === 'full' ? ff.pickEncoder(settings.get().transcode.hwAccel) : null;
  s.encoder = encoder;
  for (let attempt = 0; attempt < 2; attempt++) {
    const args = buildArgs(s, startAt, 'hls', dir, encoder);
    log.debug('ffmpeg ' + args.join(' '));
    s.stderr = '';
    const proc = ff.spawnFf(args, { stdio: ['ignore', 'ignore', 'pipe'] });
    s.proc = proc;
    proc.stderr.on('data', (d) => { s.stderr += d; if (s.stderr.length > 6000) s.stderr = s.stderr.slice(-3000); });
    proc.on('close', (code) => {
      if (!proc.__killed && code !== 0 && code !== null) log.error('[' + s.deviceName + '] ffmpeg (' + s.mode + ') salio con codigo ' + code + ' en "' + s.title + '": ' + stderrTail(s));
    });
    s.lastReq = Date.now();
    try {
      await waitReady(dir, proc, 90000);
      return;
    } catch (e) {
      const tail = stderrTail(s);
      killProc(s);
      if (encoder && encoder !== 'libx264' && attempt === 0) {
        log.warn('Fallo ' + encoder + ' (' + tail + '); reintentando con libx264');
        ff.disableEncoder(encoder);
        encoder = 'libx264';
        s.encoder = encoder;
        try { for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f)); } catch (x) { /* */ }
        continue;
      }
      throw new PlayError(explain(s.stderr) + ' (' + e.message + ')' + (tail ? ' Detalle: ' + tail : ''), 500, 'ffmpeg');
    }
  }
}

function describe(s, extra) {
  const o = {
    sessionId: s.id, mode: s.mode, modeLabel: MODE_LABEL[s.mode], reason: s.reason, offset: s.offset, gen: s.gen,
    encoder: s.encoder || null, audioIndex: s.audioIdx
  };
  return Object.assign(o, extra || {});
}

// ---------- API principal ----------
// p: {ep, probe, deviceId, deviceName, kind, caps, audioIdx, startAt, failed, failedSource, remembered, force}
async function start(p) {
  const ep = p.ep, probe = p.probe;
  if (!ff.status.ready) throw new PlayError('FFmpeg no esta disponible. ' + (ff.status.problem || ''), 503, 'noffmpeg');
  if (!probe.ok) throw new PlayError(probe.error || 'No se puede reproducir este archivo.', 422, 'badfile');
  if (!probe.video) throw new PlayError('El archivo no contiene pista de video.', 422, 'badfile');
  const pl = plan(probe, p.caps, p.kind, p.audioIdx);
  const all = pl.modes.map((m) => m.mode);
  let modes = all.slice();
  let source = 'original';

  if (p.force === 'compat') {
    modes = pl.hlsOk ? ['full', 'fmp4'] : ['fmp4'];
  } else if (p.failed) {
    const i = all.indexOf(p.failed);
    modes = i >= 0 ? all.slice(i + 1) : all.slice();
    if (p.failed === 'direct' && p.failedSource === 'prepared') modes = all.slice(all.indexOf('direct') >= 0 ? all.indexOf('direct') : 0);
  } else if (p.remembered && all.indexOf(p.remembered) >= 0) {
    modes = all.slice(all.indexOf(p.remembered));
  }
  if (!modes.length) throw new PlayError('Ya se probaron todos los modos de reproduccion para este archivo en este dispositivo. Revisa el registro del servidor (logs/).', 422, 'exhausted');
  const mode = modes[0];
  const reason = (pl.modes.find((m) => m.mode === mode) || {}).reason || '';
  const info = { chain: modes, duration: probe.duration, source };

  // Modo directo (original o version preparada)
  if (mode === 'direct') {
    stopDevice(p.deviceId);
    let file = null;
    const capsOk = pl.caps.mp4 && pl.caps.h264 && pl.caps.aac;
    if (capsOk && p.failedSource !== 'prepared' && p.force !== 'compat') file = prepare.preparedFor(ep, p.audioIdx >= 0 ? p.audioIdx : undefined);
    if (file) source = 'preparada';
    const ext = file ? 'mp4' : ep.ext;
    return Object.assign(info, {
      mode: 'direct', modeLabel: MODE_LABEL.direct + (file ? ' (version preparada)' : ''), type: 'direct',
      url: '/direct/' + ep.id + (file ? '?v=prepared' : ''), mime: MIME[ext] || 'video/mp4', offset: 0, source,
      reason: file ? 'Existe una version preparada para TV (MP4 H.264/AAC).' : reason, sessionId: null, audioIndex: p.audioIdx
    });
  }

  // Modos con FFmpeg
  stopDevice(p.deviceId);
  checkLimit(p.deviceId);
  const s = {
    id: crypto.randomBytes(8).toString('hex'), deviceId: p.deviceId, deviceName: p.deviceName || p.deviceId, epId: ep.id, title: ep.title || ep.name,
    file: ep.file, probe, mode, reason, audioIdx: p.audioIdx, kind: p.kind, limits: pl.limits, vidCopy: pl.vidCopy, audCopy: pl.audCopy,
    gen: 0, offset: 0, proc: null, stderr: '', lastReq: Date.now(), created: Date.now(), idleStopped: false, encoder: null
  };
  sessions.set(s.id, s);
  const startAt = Math.max(0, p.startAt || 0);
  try {
    if (mode === 'fmp4') {
      s.offset = startAt;
      s.encoder = pl.vidCopy ? null : ff.pickEncoder(settings.get().transcode.hwAccel);
      return Object.assign(info, describe(s, { type: 'fmp4', mime: 'video/mp4', url: '/fmp4/' + s.id + '?start=' + startAt.toFixed(2) }));
    }
    await startHls(s, startAt);
    log.info('[' + s.deviceName + '] "' + s.title + '" -> ' + MODE_LABEL[mode] + (s.encoder ? ' (' + s.encoder + ')' : '') + ' desde ' + startAt.toFixed(0) + ' s');
    return Object.assign(info, describe(s, { type: 'hls', mime: 'application/vnd.apple.mpegurl', url: '/hls/' + s.id + '/g' + s.gen + '/index.m3u8' }));
  } catch (e) {
    destroy(s, 'error al iniciar');
    throw e;
  }
}

async function seek(sid, t, audioIdx) {
  const s = sessions.get(sid);
  if (!s) throw new PlayError('La sesion de reproduccion ya no existe (el servidor pudo reiniciarse).', 410, 'gone');
  s.lastReq = Date.now();
  if (audioIdx !== undefined && audioIdx !== null && audioIdx >= 0 && s.probe.audio[audioIdx]) s.audioIdx = audioIdx;
  if (s.mode === 'fmp4') {
    s.offset = Math.max(0, t);
    return { type: 'fmp4', url: '/fmp4/' + s.id + '?start=' + s.offset.toFixed(2), offset: s.offset, gen: s.gen };
  }
  checkLimit(s.deviceId);
  await startHls(s, Math.max(0, t));
  log.info('[' + s.deviceName + '] seek/reinicio de "' + s.title + '" en ' + s.offset.toFixed(0) + ' s (gen ' + s.gen + ')');
  return { type: 'hls', url: '/hls/' + s.id + '/g' + s.gen + '/index.m3u8', offset: s.offset, gen: s.gen };
}

// ---------- entrega de archivos ----------
function silent(stream) { stream.on('error', () => {}); }

function serveHls(req, res) {
  const s = sessions.get(req.params.sid);
  if (!s) return res.status(404).type('text').send('Sesion no encontrada o expirada.');
  const file = req.params.file;
  if (!/^g\d+$/.test(req.params.gen) || !/^(index\.m3u8|seg_\d{5}\.ts)$/.test(file)) return res.status(400).end();
  s.lastReq = Date.now();
  const full = path.join(paths.HLS_DIR, s.id, req.params.gen, file);
  if (file.endsWith('.m3u8')) {
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache, no-store');
  } else {
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Cache-Control', 'no-cache');
  }
  fs.stat(full, (err, st) => {
    if (err) return res.status(404).end();
    res.setHeader('Content-Length', st.size);
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(full);
    silent(rs);
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  });
}

function streamFmp4(req, res) {
  const s = sessions.get(req.params.sid);
  if (!s || s.mode !== 'fmp4') return res.status(404).type('text').send('Sesion no encontrada o expirada.');
  const start = Math.max(0, parseFloat(req.query.start) || 0);
  killProc(s);
  try { checkLimit(s.deviceId); } catch (e) { return res.status(e.status || 500).type('text').send(e.message); }
  s.offset = start;
  s.lastReq = Date.now();
  const args = buildArgs(s, start, 'fmp4', null, s.encoder || ff.pickEncoder(settings.get().transcode.hwAccel));
  s.stderr = '';
  const proc = ff.spawnFf(args, { stdio: ['ignore', 'pipe', 'pipe'] });
  s.proc = proc;
  proc.stderr.on('data', (d) => { s.stderr += d; if (s.stderr.length > 6000) s.stderr = s.stderr.slice(-3000); });
  proc.stdout.on('error', () => {});
  res.on('error', () => {});
  res.status(200);
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Accept-Ranges', 'none');
  proc.stdout.pipe(res);
  proc.on('close', (code) => {
    if (!proc.__killed && code !== 0 && code !== null) log.error('[' + s.deviceName + '] ffmpeg (mp4 fragmentado) salio con codigo ' + code + ': ' + stderrTail(s));
    try { res.end(); } catch (e) { /* */ }
  });
  const keepAlive = setInterval(() => { s.lastReq = Date.now(); }, 5000);
  res.on('close', () => { clearInterval(keepAlive); if (s.proc === proc) killProc(s); else { proc.__killed = true; try { proc.kill('SIGKILL'); } catch (e) { /* */ } } });
}

function serveFile(req, res, file, mime) {
  fs.stat(file, (err, st) => {
    if (err) return res.status(404).json({ error: 'El archivo ya no esta disponible (¿disco o carpeta desconectada?).' });
    const size = st.size;
    let start = 0, end = size - 1;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mime);
    res.setHeader('Last-Modified', st.mtime.toUTCString());
    res.setHeader('Cache-Control', 'no-cache');
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
      if (!m || (m[1] === '' && m[2] === '')) { res.setHeader('Content-Range', 'bytes */' + size); return res.status(416).end(); }
      if (m[1] === '') { start = Math.max(0, size - parseInt(m[2], 10)); }
      else { start = parseInt(m[1], 10); if (m[2] !== '') end = Math.min(parseInt(m[2], 10), size - 1); }
      if (start >= size || start > end) { res.setHeader('Content-Range', 'bytes */' + size); return res.status(416).end(); }
      res.status(206);
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    }
    res.setHeader('Content-Length', end - start + 1);
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
    silent(rs);
    res.on('error', () => {});
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  });
}

// ---------- mantenimiento ----------
function janitor() {
  const now = Date.now();
  sessions.forEach((s) => {
    const running = s.proc && s.proc.exitCode === null;
    if (running && now - s.lastReq > 60000) {
      log.info('[' + s.deviceName + '] sin peticiones por 60 s: se detiene FFmpeg de "' + s.title + '"');
      killProc(s);
      s.idleStopped = true;
    }
    if (now - s.lastReq > 30 * 60000) destroy(s, 'inactiva 30 min');
  });
}
const janitorTimer = setInterval(janitor, 5000);
janitorTimer.unref();

function cleanCache() {
  try { fs.rmSync(paths.HLS_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (e) { log.warn('No se pudo limpiar la cache HLS: ' + e.message); }
  try { fs.mkdirSync(paths.HLS_DIR, { recursive: true }); } catch (e) { /* */ }
}

function shutdown() {
  sessions.forEach((s) => killProc(s));
  sessions.clear();
  ff.killAll();
  cleanCache();
}

function listSessions() {
  const out = [];
  sessions.forEach((s) => out.push({
    id: s.id, device: s.deviceName, title: s.title, mode: s.mode, modeLabel: MODE_LABEL[s.mode], encoder: s.encoder,
    running: !!(s.proc && s.proc.exitCode === null), idleStopped: s.idleStopped, ageSec: Math.round((Date.now() - s.created) / 1000), offset: Math.round(s.offset)
  }));
  return out;
}

module.exports = {
  PlayError, MODE_LABEL, MIME, plan, normCaps, signature, start, seek, serveHls, streamFmp4, serveFile, stop, stopDevice,
  shutdown, cleanCache, listSessions, runningCount, sessions
};
