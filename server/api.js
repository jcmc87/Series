'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const log = require('./logger');
const L = log.make('api');
const settings = require('./settings');
const library = require('./library');
const ff = require('./ffmpeg');
const playback = require('./playback');
const subtitles = require('./subtitles');
const prepare = require('./prepare');
const userdata = require('./userdata');
const realtime = require('./realtime');
const security = require('./security');
const network = require('./network');
const tunnel = require('./tunnel');
const tc = require('./transcode');
const testmedia = require('./testmedia');
const tmdb = require('./tmdb');
const { paths } = require('./config');
const pkg = require('../package.json');

const ctx = { port: 8080, netHints: [] };

function wrap(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((e) => {
      const status = e.status || 500;
      if (status >= 500) L.error((req.method + ' ' + req.path) + ': ' + (e.stack || e));
      else L.warn(req.method + ' ' + req.path + ': ' + e.message);
      if (!res.headersSent) res.status(status).json({ error: e.message || 'Error interno', code: e.code || 'error' });
    });
  };
}

function bad(msg, status) { const e = new Error(msg); e.status = status || 400; return e; }
function pid(req) { return String(req.headers['x-profile'] || req.query.profile || (req.body && req.body.profileId) || ''); }
function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
function int(v, d) { const n = parseInt(v, 10); return isNaN(n) ? d : n; }

function viewList(ids) {
  return ids.map((id) => library.getSeries(id)).filter(Boolean).map((s) => library.viewSeries(s, false));
}

function sendImage(res, img) {
  if (!img) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=3600');
  if (img.svg) { res.type('image/svg+xml'); return res.send(img.svg); }
  res.setHeader('Content-Type', img.mime);
  const rs = fs.createReadStream(img.file);
  rs.on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  res.on('close', () => rs.destroy());
  rs.pipe(res);
}

function build() {
  const r = express.Router();
  r.use(express.json({ limit: '200kb', type: ['application/json', 'text/plain'] }));

  // ---------- arranque ----------
  r.get('/api/boot', (req, res) => {
    const s = settings.get();
    res.json({
      version: pkg.version, serverTime: Date.now(),
      ffmpeg: { ready: ff.status.ready, problem: ff.status.problem, installHint: ff.status.installHint },
      settings: { uiMode: s.uiMode, autoNextSeconds: s.autoNextSeconds },
      adminPinSet: !!s.adminPinHash,
      hasLibraries: s.libraries.length > 0,
      roots: library.rootsView().map((x) => ({ name: x.name, available: x.available })),
      scanning: library.state.scanning, libraryVersion: library.state.version
    });
  });

  r.post('/api/auth/login', security.login);

  // ---------- perfiles ----------
  r.get('/api/profiles', (req, res) => res.json({ profiles: userdata.list() }));

  r.post('/api/profiles', wrap((req, res) => {
    const out = userdata.create(req.body || {});
    if (out.error) throw bad(out.error);
    res.json(out);
  }));

  function profileAuth(req, id) {
    const p = userdata.find(id);
    if (!p) throw bad('Perfil no encontrado.', 404);
    if (!p.pinHash) return;
    const wait = security.profilePinBlocked(req, id);
    if (wait) throw bad('Demasiados intentos. Espera ' + wait + ' s.', 429);
    const ok = userdata.verifyPin(id, String(req.headers['x-profile-pin'] || ''));
    security.profilePinAttempt(req, id, ok);
    if (!ok) throw bad('PIN incorrecto.', 401);
  }

  r.put('/api/profiles/:id', wrap((req, res) => {
    profileAuth(req, req.params.id);
    const out = userdata.update(req.params.id, req.body || {});
    if (out.error) throw bad(out.error, out.status);
    res.json(out);
  }));

  r.delete('/api/profiles/:id', wrap((req, res) => {
    profileAuth(req, req.params.id);
    const out = userdata.remove(req.params.id);
    if (out.error) throw bad(out.error, out.status);
    res.json(out);
  }));

  r.post('/api/profiles/:id/verify', wrap((req, res) => {
    const id = req.params.id;
    const p = userdata.find(id);
    if (!p) throw bad('Perfil no encontrado.', 404);
    const wait = security.profilePinBlocked(req, id);
    if (wait) throw bad('Demasiados intentos. Espera ' + wait + ' s.', 429);
    const ok = userdata.verifyPin(id, String((req.body && req.body.pin) || ''));
    security.profilePinAttempt(req, id, ok);
    if (!ok) throw bad('PIN incorrecto.', 401);
    res.json({ ok: true });
  }));

  // ---------- biblioteca ----------
  r.get('/api/library', (req, res) => res.json({ items: library.listView(), roots: library.rootsView().map((x) => ({ name: x.name, available: x.available })), scanning: library.state.scanning, version: library.state.version }));

  r.get('/api/home', wrap((req, res) => {
    const p = pid(req);
    const all = library.listView();
    const byTitle = (a, b) => a.title.localeCompare(b.title);
    const series = all.filter((s) => s.kind === 'series').sort(byTitle);
    const movies = all.filter((s) => s.kind === 'movie').sort(byTitle);
    const recent = all.slice().sort((a, b) => b.added - a.added).slice(0, 20);
    const cont = userdata.find(p) ? userdata.continueWatching(p).map((c) => Object.assign(c, {
      cover: '/api/cover/' + c.seriesId, thumb: '/api/thumb/' + c.episodeId, percent: c.dur ? Math.min(100, Math.round((c.pos / c.dur) * 100)) : 0
    })) : [];
    const myList = userdata.find(p) ? viewList(userdata.favorites(p)) : [];
    let hero = null;
    if (cont.length) {
      const c = cont[0];
      const s = library.getSeries(c.seriesId);
      hero = { seriesId: c.seriesId, title: c.seriesTitle, overview: (library.viewSeries(s).overview) || '', cover: c.cover, thumb: c.thumb, episodeId: c.episodeId, label: c.label, resume: c.resume, pos: c.pos, kind: c.kind, continue: true };
    } else if (recent.length) {
      const s = recent[0];
      hero = { seriesId: s.id, title: s.title, overview: s.overview, cover: s.cover, thumb: s.firstEpisodeId ? '/api/thumb/' + s.firstEpisodeId : s.cover, episodeId: s.firstEpisodeId, label: s.kind === 'movie' ? '' : 'T1:E1', resume: 0, pos: 0, kind: s.kind, continue: false };
    }
    res.json({ hero, continue: cont, myList, series, movies, recent, total: all.length, scanning: library.state.scanning, roots: library.rootsView().map((x) => ({ name: x.name, available: x.available })) });
  }));

  r.get('/api/series/:id', wrap((req, res) => {
    const s = library.getSeries(req.params.id);
    if (!s) throw bad('Serie no encontrada (¿se movio o borro la carpeta?).', 404);
    const p = pid(req);
    const v = library.viewSeries(s, true);
    const out = { series: v, progress: {}, favorite: false, prefs: {}, prepare: prepare.seriesStatus(s.id), continue: null };
    if (userdata.find(p)) {
      out.progress = userdata.seriesProgress(p, s);
      out.favorite = userdata.favorites(p).indexOf(s.id) >= 0;
      out.prefs = userdata.prefs(p, s.id);
      const c = userdata.continueWatching(p).find((x) => x.seriesId === s.id);
      if (c) out.continue = { episodeId: c.episodeId, label: c.label, resume: c.resume, pos: c.pos };
    }
    if (!out.continue && s.episodes.length) out.continue = { episodeId: s.episodes[0].id, label: s.kind === 'movie' ? '' : library.epLabel(s, s.episodes[0]), resume: 0, pos: 0, fresh: true };
    res.json(out);
  }));

  r.get('/api/episode/:id', wrap((req, res) => {
    const ep = library.getEpisode(req.params.id);
    if (!ep) throw bad('Capitulo no encontrado.', 404);
    const n = library.neighbors(ep.id);
    const s = n.series;
    res.json({
      id: ep.id, title: ep.title || ep.name, label: s ? library.epLabel(s, ep) : '', seriesId: ep.seriesId, seriesTitle: s ? s.title : '',
      next: n.next ? { id: n.next.id, label: library.epLabel(s, n.next), title: n.next.title } : null,
      prev: n.prev ? { id: n.prev.id, label: library.epLabel(s, n.prev), title: n.prev.title } : null,
      resume: userdata.resumePosition(pid(req), ep.id)
    });
  }));

  r.get('/api/search', (req, res) => {
    const q = norm(req.query.q).trim();
    if (!q) return res.json({ items: [] });
    const items = library.listView().filter((s) => norm(s.title).indexOf(q) >= 0).sort((a, b) => a.title.localeCompare(b.title)).slice(0, 80);
    res.json({ items });
  });

  r.post('/api/rescan', wrap(async (req, res) => {
    await library.scan('manual');
    tmdb.refresh().catch(() => {});
    res.json({ ok: true, version: library.state.version });
  }));

  r.get('/api/cover/:id', wrap(async (req, res) => sendImage(res, await library.getCover(req.params.id))));
  r.get('/api/thumb/:id', wrap(async (req, res) => sendImage(res, await library.getThumb(req.params.id))));

  // ---------- reproduccion ----------
  r.get('/direct/:id', wrap((req, res) => {
    const ep = library.getEpisode(req.params.id);
    if (!ep) throw bad('Capitulo no encontrado.', 404);
    let file = ep.file, mime = playback.MIME[ep.ext] || 'application/octet-stream';
    if (req.query.v === 'prepared') {
      const pf = prepare.preparedFor(ep);
      if (pf) { file = pf; mime = 'video/mp4'; }
    }
    playback.serveFile(req, res, file, mime);
  }));
  r.get('/hls/:sid/:gen/:file', playback.serveHls);
  r.get('/fmp4/:sid', playback.streamFmp4);

  r.post('/api/play', wrap(async (req, res) => {
    const b = req.body || {};
    const ep = library.getEpisode(String(b.episodeId || ''));
    if (!ep) throw bad('Capitulo no encontrado (¿se movio o borro el archivo?).', 404);
    if (ep.virtual) await testmedia.ensure(ep.id);
    const deviceId = realtime.validId(b.deviceId) ? b.deviceId : 'anon-' + security.clientIp(req);
    const kind = ['tv', 'mobile', 'pc'].indexOf(b.kind) >= 0 ? b.kind : 'pc';
    if (realtime.validId(b.deviceId)) realtime.touch(deviceId, { ua: req.headers['user-agent'], kind });
    const devName = realtime.nameOf(deviceId);
    const probe = await ff.probe(ep.file, ep.size, ep.mtime);
    if (!probe.ok) {
      L.error('Archivo no reproducible "' + ep.name + '": ' + probe.error);
      throw bad(probe.error || 'No se puede leer el archivo.', 422);
    }
    const profileId = String(b.profileId || '');
    const prefs = userdata.find(profileId) ? userdata.prefs(profileId, ep.seriesId) : {};
    const audioIdx = (b.audio !== undefined && b.audio !== null && probe.audio[int(b.audio, -1)]) ? int(b.audio, 0) : tc.pickAudio(probe, prefs);
    let startAt = b.startAt !== undefined && b.startAt !== null ? Math.max(0, Number(b.startAt) || 0) : userdata.resumePosition(profileId, ep.id);
    if (probe.duration > 0 && startAt > probe.duration - 5) startAt = 0;
    const sig = playback.signature(probe);
    const failed = b.failed || null;
    if (failed) L.warn('[' + devName + '] fallo el modo "' + failed + '" en "' + ep.name + '"' + (b.failReason ? ': ' + String(b.failReason).slice(0, 300) : '') + ' -> se prueba el siguiente modo');
    const remembered = (!failed && !b.force) ? realtime.getWorks(deviceId, sig) : null;
    const out = await playback.start({
      ep, probe, deviceId, deviceName: devName, kind, caps: b.caps, audioIdx, startAt, failed, failedSource: b.failedSource,
      remembered, force: b.force
    });
    const n = library.neighbors(ep.id);
    const s = n.series;
    const tracks = subtitles.tracks(ep, probe);
    let subDefault = null;
    if (prefs.subKey && tracks.some((t) => t.key === prefs.subKey && t.supported)) subDefault = prefs.subKey;
    res.json(Object.assign({
      ok: true, episodeId: ep.id, title: ep.title || ep.name, seriesId: ep.seriesId, seriesTitle: s ? s.title : '', label: s ? library.epLabel(s, ep) : '',
      isMovie: !!(s && s.kind === 'movie'),
      startAt, sig, audioTracks: tc.audioList(probe), subtitles: tracks, subDefault,
      video: probe.video ? { codec: probe.video.codec, width: probe.video.width, height: probe.video.height, bitDepth: probe.video.bitDepth, hdr: probe.video.hdr } : null,
      container: probe.container, audioCodec: probe.audio[audioIdx] ? probe.audio[audioIdx].codec : null,
      next: n.next ? { id: n.next.id, label: library.epLabel(s, n.next), title: n.next.title } : null,
      prev: n.prev ? { id: n.prev.id, label: library.epLabel(s, n.prev), title: n.prev.title } : null
    }, out, { audioIndex: audioIdx }));
  }));

  r.post('/api/play/ok', wrap((req, res) => {
    const b = req.body || {};
    if (realtime.validId(b.deviceId) && b.sig && ['direct', 'remux', 'audio', 'full', 'fmp4'].indexOf(b.mode) >= 0) {
      realtime.rememberWorks(b.deviceId, String(b.sig).slice(0, 80), b.mode);
    }
    res.json({ ok: true });
  }));

  r.post('/api/play/seek', wrap(async (req, res) => {
    const b = req.body || {};
    const out = await playback.seek(String(b.sessionId || ''), Number(b.t) || 0, b.audio !== undefined ? int(b.audio, undefined) : undefined);
    res.json(out);
  }));

  r.post('/api/play/stop', (req, res) => {
    const b = req.body || {};
    if (b.sessionId) playback.stop(String(b.sessionId));
    res.json({ ok: true });
  });

  r.get('/api/subs/:id/:key', wrap(async (req, res) => {
    const ep = library.getEpisode(req.params.id);
    if (!ep) throw bad('Capitulo no encontrado.', 404);
    const probe = await ff.probe(ep.file, ep.size, ep.mtime);
    if (!probe.ok) throw bad(probe.error, 422);
    let f;
    try { f = await subtitles.getVtt(ep, req.params.key, probe); } catch (e) { throw bad(e.message, 422); }
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    const offset = parseFloat(req.query.offset) || 0;
    const raw = fs.readFileSync(f, 'utf8');
    if (offset > 0) {
      res.setHeader('Cache-Control', 'no-cache');
      res.send(subtitles.shiftVtt(raw, offset));
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(raw);
    }
  }));

  // ---------- progreso, favoritos, preferencias ----------
  r.post('/api/progress', wrap((req, res) => {
    const b = req.body || {};
    const out = userdata.saveProgress(String(b.profileId || ''), String(b.episodeId || ''), b.pos, b.dur);
    if (out.error) throw bad(out.error);
    res.json({ ok: true, visto: out.entry ? out.entry.visto : false });
  }));

  r.get('/api/progress', wrap((req, res) => {
    const e = userdata.getEntry(String(req.query.profile || ''), String(req.query.episode || ''));
    res.json({ entry: e });
  }));

  r.post('/api/watched', wrap((req, res) => {
    const b = req.body || {};
    if (!userdata.find(b.profileId)) throw bad('Perfil desconocido.');
    let ids = Array.isArray(b.episodeIds) ? b.episodeIds : [];
    if (b.seriesId) { const s = library.getSeries(b.seriesId); if (s) ids = s.episodes.map((e) => e.id); }
    userdata.setWatched(b.profileId, ids, !!b.watched);
    res.json({ ok: true });
  }));

  r.post('/api/favorite', wrap((req, res) => {
    const b = req.body || {};
    if (!userdata.find(b.profileId)) throw bad('Perfil desconocido.');
    userdata.setFavorite(b.profileId, String(b.seriesId), !!b.on);
    res.json({ ok: true });
  }));

  r.post('/api/prefs', wrap((req, res) => {
    const b = req.body || {};
    if (!userdata.find(b.profileId)) return res.json({ ok: true });
    userdata.setPrefs(b.profileId, String(b.seriesId), b);
    res.json({ ok: true });
  }));

  // ---------- preparar para TV ----------
  r.get('/api/prepare/:id', wrap((req, res) => res.json({ status: prepare.seriesStatus(req.params.id) })));
  r.post('/api/prepare/:id', wrap((req, res) => {
    const a = (req.body && req.body.action) || 'start';
    if (a === 'start') { const o = prepare.enqueueSeries(req.params.id); if (o.error) throw bad(o.error, 404); }
    else if (a === 'cancel') prepare.cancelSeries(req.params.id);
    else if (a === 'remove') prepare.removeSeries(req.params.id);
    res.json({ status: prepare.seriesStatus(req.params.id) });
  }));

  // ---------- dispositivos ----------
  r.get('/api/devices', (req, res) => res.json({ devices: realtime.list() }));
  r.put('/api/devices/:id', wrap((req, res) => {
    if (!realtime.validId(req.params.id)) throw bad('Dispositivo invalido.');
    realtime.touch(req.params.id);
    realtime.setCustomName(req.params.id, (req.body && req.body.name) || '');
    res.json({ ok: true });
  }));
  r.delete('/api/devices/:id', security.adminGuard, wrap((req, res) => res.json({ ok: realtime.forget(req.params.id) })));
  r.get('/api/rt/poll', realtime.poll);
  r.post('/api/rt/send', realtime.pollSend);

  // ---------- red ----------
  r.get('/api/network', wrap(async (req, res) => {
    const list = network.urls(ctx.port);
    const urls = [];
    for (const u of list.slice(0, 4)) urls.push({ name: u.name, url: u.url, qr: await network.qrDataUrl(u.url) });
    const t = tunnel.status();
    res.json({ port: ctx.port, urls, hints: ctx.netHints, tips: network.generalTips(ctx.port), remote: { enabled: settings.get().remote.enabled, url: t.url, error: t.error } });
  }));

  // ---------- ajustes (PIN de administrador) ----------
  r.post('/api/admin/verify', security.verifyAdmin);

  r.get('/api/settings', security.adminGuard, (req, res) => {
    res.json({ settings: settings.publicView(), roots: library.rootsView(), ffmpeg: ff.status.ready, port: ctx.port });
  });

  r.put('/api/settings', security.adminGuard, wrap(async (req, res) => {
    const before = JSON.stringify(settings.get().libraries) + settings.get().autoScan + JSON.stringify(settings.get().extensions);
    const errors = settings.update(req.body || {});
    const after = JSON.stringify(settings.get().libraries) + settings.get().autoScan + JSON.stringify(settings.get().extensions);
    if (before !== after) await library.applySettingsChange();
    if (req.body && req.body.remote) tunnel.start(ctx.port);
    if (req.body && req.body.tmdb) tmdb.refresh().catch(() => {});
    res.json({ ok: !errors.length, errors, settings: settings.publicView(), roots: library.rootsView() });
  }));

  r.get('/api/fs', security.adminGuard, wrap(async (req, res) => {
    let p = String(req.query.path || '');
    const out = { path: p, parent: null, dirs: [] };
    if (!p) {
      if (process.platform === 'win32') {
        for (let c = 67; c <= 90; c++) { const d = String.fromCharCode(c) + ':\\'; try { if (fs.existsSync(d)) out.dirs.push({ name: d, path: d }); } catch (e) { /* */ } }
        for (const a of [65, 66]) { /* disqueteras: se omiten */ void a; }
      } else out.dirs.push({ name: '/', path: '/' });
      return res.json(out);
    }
    p = path.resolve(p);
    out.path = p;
    const parent = path.dirname(p);
    out.parent = parent !== p ? parent : '';
    let entries;
    try { entries = await fs.promises.readdir(p, { withFileTypes: true }); } catch (e) { throw bad('No se puede abrir la carpeta: ' + (e.code === 'ENOENT' ? 'no existe o el disco no esta disponible' : e.code === 'EPERM' || e.code === 'EACCES' ? 'sin permisos' : e.message)); }
    entries.forEach((en) => { if (en.isDirectory() && !/^\$|^System Volume Information$/i.test(en.name)) out.dirs.push({ name: en.name, path: path.join(p, en.name) }); });
    out.dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    res.json(out);
  }));

  r.post('/api/cache/clear', security.adminGuard, wrap((req, res) => {
    const what = (req.body && req.body.what) || 'all';
    const out = {};
    if (what === 'images' || what === 'all') out.images = library.clearImageCache();
    if (what === 'subs' || what === 'all') { let n = 0; try { for (const f of fs.readdirSync(paths.SUB_DIR)) { fs.unlinkSync(path.join(paths.SUB_DIR, f)); n++; } } catch (e) { /* */ } out.subs = n; }
    if (what === 'hls' || what === 'all') { playback.cleanCache(); out.hls = true; }
    if (what === 'prepared') out.prepared = prepare.clearAll();
    L.info('Cache limpiada: ' + JSON.stringify(out));
    res.json({ ok: true, cleared: out });
  }));

  r.get('/api/logs', security.adminGuard, (req, res) => res.json({ lines: log.tail(Math.min(1000, int(req.query.n, 200))) }));

  r.get('/api/status', security.adminGuard, (req, res) => {
    const s = settings.get();
    res.json({
      version: pkg.version, node: process.version, uptimeSec: Math.round(process.uptime()), port: ctx.port,
      ffmpeg: { ready: ff.status.ready, path: ff.status.ffmpeg, source: ff.status.source, version: ff.status.version, encoders: ff.status.encoders, hwWorking: ff.status.hwWorking, filters: ff.status.filters, problem: ff.status.problem, installHint: ff.status.installHint },
      sessions: playback.listSessions(), maxSessions: s.transcode.maxSessions, runningTranscodes: playback.runningCount(),
      devices: realtime.list(), prepare: prepare.overview(),
      library: { roots: library.rootsView(), series: library.state.series.size, episodes: library.state.episodes.size, scanning: library.state.scanning, lastScan: library.state.lastScan },
      tunnel: tunnel.status(), hints: ctx.netHints, platform: process.platform
    });
  });

  // ---------- diagnostico ----------
  r.get('/api/diag/tests', (req, res) => {
    res.json({ tests: Object.keys(testmedia.KINDS).map((id) => ({ id, title: testmedia.KINDS[id].title })) });
  });

  r.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada: ' + req.path }));
  return r;
}

module.exports = { build, ctx };
