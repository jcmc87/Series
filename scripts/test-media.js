'use strict';
// npm run test:media
// Genera videos de prueba con FFmpeg, arranca el servidor con una biblioteca temporal y verifica que
// el pipeline elige el modo correcto y produce una salida reproducible para cada formato.
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'series-test-'));
process.env.SERIES_DATA_DIR = path.join(TMP, 'data');
process.env.SERIES_CACHE_DIR = path.join(TMP, 'cache');
process.env.SERIES_LOG_DIR = path.join(TMP, 'logs');
const LIB = path.join(TMP, 'biblioteca');
const SERIE = path.join(LIB, 'Serie Prueba', 'Temporada 1');
fs.mkdirSync(SERIE, { recursive: true });
fs.mkdirSync(process.env.SERIES_DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.SERIES_DATA_DIR, 'settings.json'), JSON.stringify({ libraries: [{ path: LIB, name: 'Prueba' }], autoScan: false }));

const ff = require('../server/ffmpeg');
const settings = require('../server/settings');

let pass = 0, fail = 0;
const rows = [];
function ok(name, cond, detail) {
  if (cond) { pass++; rows.push(['OK  ', name, detail || '']); } else { fail++; rows.push(['FALLO', name, detail || '']); }
  console.log((cond ? '  [OK]    ' : '  [FALLO] ') + name + (detail ? '  -> ' + detail : ''));
}

async function ffm(args) {
  const r = await ff.run(ff.status.ffmpeg, ['-hide_banner', '-v', 'error', '-y'].concat(args), { timeout: 120000 });
  if (r.code !== 0) throw new Error('ffmpeg fallo: ' + r.stderr.slice(0, 300));
}

const V = ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=6'];
const A = (f) => ['-f', 'lavfi', '-i', 'sine=frequency=' + f + ':sample_rate=48000:duration=6'];

async function generate() {
  const f = (n) => path.join(SERIE, 'Serie Prueba S01E0' + n);
  const srt1 = path.join(TMP, 's1.srt'), srt2 = path.join(TMP, 's2.srt');
  fs.writeFileSync(srt1, '1\n00:00:01,000 --> 00:00:03,000\nHola, ¿cómo estás?\n\n2\n00:00:03,500 --> 00:00:05,000\nSegundo subtítulo\n');
  fs.writeFileSync(srt2, '1\n00:00:01,000 --> 00:00:03,000\nHello there\n');
  await ffm(V.concat(A(440), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', f(1) + '.mp4']));
  await ffm(V.concat(A(440), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f(2) + '.mkv']));
  await ffm(V.concat(A(440), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'ac3', f(3) + '.mkv']));
  await ffm(V.concat(A(440), ['-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-c:a', 'aac', f(4) + '.mkv']));
  await ffm(V.concat(A(440), ['-c:v', 'libvpx-vp9', '-b:v', '400k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', f(5) + '.webm']));
  await ffm(V.concat(A(440), ['-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'libmp3lame', f(6) + '.avi']));
  await ffm(V.concat(A(440), A(880), ['-i', srt1, '-i', srt2, '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3', '-map', '4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'srt',
    '-metadata:s:a:0', 'language=spa', '-metadata:s:a:1', 'language=eng', '-metadata:s:s:0', 'language=spa', '-metadata:s:s:1', 'language=eng', f(7) + '.mkv']));
  // subtitulo externo en Latin-1 (tildes y ñ) junto al capitulo 1
  fs.writeFileSync(f(1) + '.es.srt', Buffer.from('1\r\n00:00:01,000 --> 00:00:02,500\r\nPequeña niña, canción\r\n', 'latin1'));
}

let base = '';
async function J(method, url, body, headers) {
  const r = await fetch(base + url, { method, headers: Object.assign(body ? { 'Content-Type': 'application/json' } : {}, headers || {}), body: body ? JSON.stringify(body) : undefined });
  let j = null;
  try { j = await r.json(); } catch (e) { /* no JSON */ }
  return { status: r.status, body: j };
}

async function probeUrl(url) {
  const r = await ff.run(ff.status.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', url], { timeout: 60000 });
  try { return JSON.parse(r.stdout); } catch (e) { return null; }
}

async function decodeOk(url) {
  const r = await ff.run(ff.status.ffmpeg, ['-v', 'error', '-i', url, '-f', 'null', '-'], { timeout: 120000 });
  return { ok: r.code === 0 && !r.stderr.trim(), err: r.stderr.trim().slice(0, 200) };
}

// Frecuencia aproximada (Hz) del audio por cruces por cero (asincrono para no bloquear el servidor HTTP)
function audioFreq(url) {
  return new Promise((resolve) => {
    const chunks = [];
    const child = require('child_process').spawn(ff.status.ffmpeg, ['-v', 'error', '-i', url, '-vn', '-t', '3', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) {} resolve(0); }, 20000);
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', () => { clearTimeout(t); resolve(0); });
    child.on('close', () => {
      clearTimeout(t);
      const buf = Buffer.concat(chunks);
      let cross = 0, prev = 0;
      const n = buf.length >> 1;
      if (n < 100) return resolve(0);
      for (let i = 0; i < n; i++) { const v = buf.readInt16LE(i * 2); if ((v >= 0) !== (prev >= 0)) cross++; prev = v; }
      resolve(Math.round(cross / 2 / (n / 16000)));
    });
  });
}

async function waitEnd(url, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const r = await fetch(base + url);
    const txt = await r.text();
    if (txt.indexOf('#EXT-X-ENDLIST') >= 0) return txt;
    await new Promise((res) => setTimeout(res, 500));
  }
  return null;
}

const TV = { h264: true, aac: true, mp3: true, mp4: true, webm: true, vp9: true, opus: true, hlsjs: true, mse: true, hevc: false, ac3: false, eac3: false, hlsNative: false };
const LEGACY = { h264: true, aac: true, mp4: true, hlsjs: false, mse: false, hlsNative: false };

async function checkPlay(label, epId, caps, expected, extra) {
  const dev = 'testdev' + Math.random().toString(36).slice(2, 10);
  const r = await J('POST', '/api/play', Object.assign({ episodeId: epId, deviceId: dev, kind: 'tv', caps, profileId: '', startAt: 0 }, extra || {}));
  if (r.status !== 200) { ok(label + ': elige modo ' + expected, false, 'HTTP ' + r.status + ' ' + JSON.stringify(r.body)); return null; }
  const p = r.body;
  ok(label + ': elige modo ' + expected, p.mode === expected, 'modo real = ' + p.mode);
  if (p.mode !== expected) return p;
  if (p.type === 'direct') {
    const rr = await fetch(base + p.url, { headers: { Range: 'bytes=0-99' } });
    const buf = await rr.arrayBuffer();
    ok(label + ': Range -> 206 + Content-Range + Accept-Ranges', rr.status === 206 && /^bytes 0-99\//.test(rr.headers.get('content-range') || '') && rr.headers.get('accept-ranges') === 'bytes' && buf.byteLength === 100,
      'status ' + rr.status + ', tipo ' + rr.headers.get('content-type'));
    const full = await probeUrl(base + p.url);
    ok(label + ': archivo directo legible por ffprobe', !!(full && full.streams && full.streams.length));
  } else if (p.type === 'hls') {
    const pl = await waitEnd(p.url, 90000);
    ok(label + ': HLS completo generado (ENDLIST)', !!pl);
    const dec = await decodeOk(base + p.url);
    ok(label + ': salida HLS se decodifica sin errores', dec.ok, dec.err);
    const pr = await probeUrl(base + p.url);
    const vs = pr && pr.streams.find((s) => s.codec_type === 'video');
    const as = pr && pr.streams.find((s) => s.codec_type === 'audio');
    ok(label + ': video H.264 + audio AAC/MP3 compatibles', !!(vs && vs.codec_name === 'h264' && vs.pix_fmt === 'yuv420p' && as && /aac|mp3/.test(as.codec_name)), (vs ? vs.codec_name + '/' + vs.pix_fmt : '?') + ' + ' + (as ? as.codec_name : '?'));
    const dur = pr && parseFloat(pr.format.duration);
    ok(label + ': duracion ~6 s', dur > 4.5 && dur < 8, 'duracion ' + dur);
    if (as) p._freq = await audioFreq(base + p.url);
  } else if (p.type === 'fmp4') {
    const rr = await fetch(base + p.url);
    const buf = Buffer.from(await rr.arrayBuffer());
    const file = path.join(TMP, 'fmp4-' + epId + '.mp4');
    fs.writeFileSync(file, buf);
    ok(label + ': MP4 fragmentado recibido', rr.status === 200 && buf.length > 5000 && buf.slice(4, 8).toString() === 'ftyp', buf.length + ' bytes');
    const dec = await decodeOk(file);
    ok(label + ': MP4 fragmentado se decodifica', dec.ok, dec.err);
  }
  return p;
}

async function main() {
  console.log('Carpeta temporal: ' + TMP);
  await ff.init(settings.get());
  if (!ff.status.ready) { console.error('FFmpeg no disponible: ' + ff.status.problem); process.exit(2); }
  console.log('FFmpeg: ' + ff.status.version);
  console.log('\nGenerando videos de prueba...');
  await generate();

  const srv = await require('../server/index').start({ port: 0, quiet: true });
  base = 'http://127.0.0.1:' + srv.port;
  try {
    const lib = await J('GET', '/api/library');
    const item = lib.body.items.find((i) => i.title === 'Serie Prueba');
    ok('biblioteca: detecta la serie con estructura Temporada 1', !!item && item.kind === 'series' && item.episodeCount === 7, item ? item.episodeCount + ' capitulos' : 'no encontrada');
    const det = await J('GET', '/api/series/' + item.id);
    const eps = det.body.series.seasons[0].episodes;
    ok('biblioteca: interpreta S01E01..S01E07 en orden', eps.length === 7 && eps.map((e) => e.number).join(',') === '1,2,3,4,5,6,7');
    const raw = JSON.stringify(det.body);
    ok('seguridad: no se exponen rutas absolutas al cliente', raw.indexOf(TMP.replace(/\\/g, '\\\\')) < 0 && raw.indexOf('biblioteca') < 0);
    const id = (n) => eps[n - 1].id;

    console.log('\n== Perfil de dispositivo: Android TV (H.264/AAC, MSE + hls.js) ==');
    await checkPlay('1 MP4 H.264/AAC', id(1), TV, 'direct');
    await checkPlay('2 MKV H.264/AAC', id(2), TV, 'remux');
    await checkPlay('3 MKV H.264/AC3', id(3), TV, 'audio');
    await checkPlay('4 MKV HEVC 10-bit', id(4), TV, 'full');
    await checkPlay('5 WebM VP9/Opus', id(5), TV, 'direct');
    await checkPlay('6 AVI MPEG-4/MP3', id(6), TV, 'full');
    const p7 = await checkPlay('7 MKV 2 audios + 2 subs SRT', id(7), TV, 'remux');
    if (p7) {
      ok('7: lista 2 pistas de audio y 2 de subtitulos', p7.audioTracks.length === 2 && p7.subtitles.length === 2, p7.audioTracks.map((a) => a.label).join(' | '));
      ok('7: audio por defecto = espanol', p7.audioIndex === 0 && /Espa/.test(p7.audioTracks[0].label));
      const p7b = await checkPlay('7 (audio ingles elegido)', id(7), TV, 'remux', { audio: 1 });
      if (p7b) ok('7: se entrega la pista de audio elegida (880 Hz = pista 2)', p7b.audioIndex === 1 && Math.abs(p7b._freq - 880) < 40 && Math.abs(p7._freq - 440) < 25, 'pista por defecto ' + p7._freq + ' Hz, elegida ' + p7b._freq + ' Hz');
      const sub = await fetch(base + '/api/subs/' + id(7) + '/e0');
      const txt = await sub.text();
      ok('7: subtitulo incrustado extraido a WebVTT', sub.status === 200 && txt.indexOf('WEBVTT') === 0 && /c.mo est.s/.test(txt), txt.replace(/\n/g, ' ').slice(0, 80));
    }
    // subtitulo externo Latin-1
    const play1 = await J('POST', '/api/play', { episodeId: id(1), deviceId: 'testdevext1', kind: 'tv', caps: TV, startAt: 0 });
    const ext = play1.body.subtitles.find((t) => t.source === 'external');
    ok('1: detecta subtitulo .srt externo', !!ext, ext ? ext.label : '');
    if (ext) {
      const sub = await fetch(base + '/api/subs/' + id(1) + '/' + ext.key);
      const txt = await sub.text();
      ok('1: subtitulo Latin-1 convertido a UTF-8 (tildes y ñ)', txt.indexOf('Pequeña niña, canción') >= 0, txt.replace(/\n/g, ' ').slice(0, 80));
    }

    console.log('\n== Seek: reinicio de FFmpeg en una posicion fuera de lo generado ==');
    {
      const dev = 'testdevseek1';
      const r = await J('POST', '/api/play', { episodeId: id(4), deviceId: dev, kind: 'tv', caps: TV, startAt: 0 });
      const s = await J('POST', '/api/play/seek', { sessionId: r.body.sessionId, t: 3 });
      ok('seek: la sesion se reinicia con el desplazamiento correcto', s.status === 200 && Math.abs(s.body.offset - 3) < 0.01 && s.body.url.indexOf('/g2/') > 0, JSON.stringify(s.body));
      const pl = await waitEnd(s.body.url, 60000);
      const pr = pl ? await probeUrl(base + s.body.url) : null;
      const dur = pr && parseFloat(pr.format.duration);
      ok('seek: la nueva salida cubre ~3 s restantes y es reproducible', dur > 1.5 && dur < 5, 'duracion ' + dur);
    }

    console.log('\n== Perfil de dispositivo antiguo (sin MSE ni HLS) ==');
    await checkPlay('2 MKV H.264/AAC (sin HLS)', id(2), LEGACY, 'fmp4');
    await checkPlay('4 MKV HEVC (sin HLS)', id(4), LEGACY, 'fmp4');
    await checkPlay('1 MP4 (sin HLS)', id(1), LEGACY, 'direct');

    console.log('\n== Cadena de respaldo automatica y modo compatible ==');
    {
      const r1 = await J('POST', '/api/play', { episodeId: id(1), deviceId: 'testdevfb0001', kind: 'tv', caps: TV, failed: 'direct', failReason: 'prueba' });
      ok('respaldo: directo falla -> remux', r1.body && r1.body.mode === 'remux', r1.body && r1.body.mode);
      const r2 = await J('POST', '/api/play', { episodeId: id(1), deviceId: 'testdevfb0001', kind: 'tv', caps: TV, failed: 'remux' });
      ok('respaldo: remux falla -> transcodificacion completa', r2.body && r2.body.mode === 'full', r2.body && r2.body.mode);
      const r3 = await J('POST', '/api/play', { episodeId: id(1), deviceId: 'testdevfb0001', kind: 'tv', caps: TV, force: 'compat' });
      ok('boton "Problemas para reproducir": fuerza transcodificacion completa', r3.body && r3.body.mode === 'full', r3.body && r3.body.mode);
      const mem = await J('POST', '/api/play/ok', { deviceId: 'testdevfb0002', sig: 'sig-x', mode: 'remux' });
      ok('modo que funciono se recuerda por dispositivo', mem.status === 200);
      // el modo recordado se aplica
      const sigPlay = await J('POST', '/api/play', { episodeId: id(2), deviceId: 'testdevmem001', kind: 'tv', caps: TV });
      await J('POST', '/api/play/ok', { deviceId: 'testdevmem001', sig: sigPlay.body.sig, mode: 'full' });
      const again = await J('POST', '/api/play', { episodeId: id(2), deviceId: 'testdevmem001', kind: 'tv', caps: TV });
      ok('modo recordado: siguiente reproduccion arranca en "full"', again.body.mode === 'full', again.body.mode);
    }

    console.log('\n== Limite de sesiones concurrentes ==');
    {
      const playback = require('../server/playback');
      settings.update({ transcode: { maxSessions: 1 } });
      playback.sessions.set('falsa', { id: 'falsa', deviceId: 'otro', proc: { exitCode: null, kill() {} }, lastReq: Date.now() });
      const r = await J('POST', '/api/play', { episodeId: id(4), deviceId: 'testdevlimit01', kind: 'tv', caps: TV });
      ok('limite: la sesion extra se rechaza con mensaje claro (429)', r.status === 429 && /limite/i.test((r.body && r.body.error) || ''), (r.body && r.body.error) || '');
      playback.sessions.delete('falsa');
      settings.update({ transcode: { maxSessions: 3 } });
    }

    console.log('\n== Progreso ==');
    {
      const prof = (await J('GET', '/api/profiles')).body.profiles[0];
      await J('POST', '/api/progress', { profileId: prof.id, episodeId: id(1), pos: 100, dur: 360 });
      const e = await J('GET', '/api/progress?profile=' + prof.id + '&episode=' + id(1));
      ok('progreso: guarda posicionSeg/duracionSeg/visto', e.body.entry && e.body.entry.posicionSeg === 100 && e.body.entry.visto === false);
      const rp = await J('GET', '/api/episode/' + id(1) + '?profile=' + prof.id);
      ok('progreso: al volver reanuda 5 s antes (95 s)', Math.abs(rp.body.resume - 95) < 0.01, 'resume ' + rp.body.resume);
      await J('POST', '/api/progress', { profileId: prof.id, episodeId: id(1), pos: 340, dur: 360 });
      const e2 = await J('GET', '/api/progress?profile=' + prof.id + '&episode=' + id(1));
      ok('progreso: marca visto en los ultimos 90 s', e2.body.entry.visto === true);
      const home = await J('GET', '/api/home?profile=' + prof.id);
      ok('"Continuar viendo" propone el siguiente capitulo', home.body.continue.length === 1 && home.body.continue[0].episodeId === id(2), home.body.continue[0] && home.body.continue[0].label);
    }
  } catch (e) {
    ok('ejecucion de pruebas', false, e.stack || String(e));
  }
  await srv.close();
  console.log('\n==== Resultado: ' + pass + ' correctas, ' + fail + ' con fallo ====');
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { /* */ }
  setTimeout(() => process.exit(fail ? 1 : 0), 500);
}

main().catch((e) => { console.error(e); process.exit(2); });
