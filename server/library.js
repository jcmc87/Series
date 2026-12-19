'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const chokidar = require('chokidar');
const log = require('./logger').make('biblioteca');
const settings = require('./settings');
const ff = require('./ffmpeg');
const { paths } = require('./config');
const { JsonStore } = require('./jsonstore');

const meta = new JsonStore(path.join(paths.DATA_DIR, 'meta.json'), { series: {} });

const state = {
  series: new Map(),     // id -> serie/pelicula
  episodes: new Map(),   // id -> capitulo
  roots: [],             // {name, path, available, kind}
  scanning: false,
  lastScan: 0,
  version: 0
};

let watcher = null;
let rescanTimer = null;
let rescanQueued = false;
let availTimer = null;
const listeners = [];

function onChange(fn) { listeners.push(fn); }

function hid(s) { return crypto.createHash('sha1').update(s).digest('hex').slice(0, 12); }

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function natural(a, b) { return collator.compare(a, b); }

// ---------- limpieza de nombres ----------
const TAGS = /\b(2160p|1080p|1080i|720p|480p|4k|uhd|hdr10?|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|web|hdtv|dvdrip|x264|x265|h264|h265|hevc|xvid|divx|aac|ac3|eac3|dts|dual|latino|castellano|multi|remux|10bit|repack|proper|extended)\b/i;

function cleanTitle(name) {
  let t = name;
  if (t.indexOf(' ') < 0) t = t.replace(/[._]+/g, ' ');
  t = t.replace(/_/g, ' ');
  const yearM = t.match(/[\s(\[.]((?:19|20)\d{2})[\s)\].]?/);
  let year = null;
  const tagM = t.match(TAGS);
  let cut = t.length;
  if (yearM && yearM.index > 0) { year = yearM[1]; cut = Math.min(cut, yearM.index); }
  if (tagM && tagM.index > 0) cut = Math.min(cut, tagM.index);
  t = t.slice(0, cut).replace(/[\s\-\[(]+$/g, '').trim();
  return { title: t || name, year };
}

function stripExt(f) { return f.replace(/\.[^.]+$/, ''); }

function seasonFromFolder(name) {
  let m = name.match(/(?:temporada|temp|season|sea)\s*\.?\s*(\d{1,2})/i);
  if (m) return parseInt(m[1], 10);
  m = name.match(/^(?:s|t)\s*(\d{1,2})$/i);
  if (m) return parseInt(m[1], 10);
  if (/^(especiales|specials)$/i.test(name.trim())) return 0;
  return null;
}

function parseEpisode(file, folders) {
  const base = stripExt(file);
  let m, season = null, number = null, rest = '';
  const grab = (re, sIdx, eIdx) => {
    m = base.match(re);
    if (!m) return false;
    season = sIdx ? parseInt(m[sIdx], 10) : null;
    number = parseInt(m[eIdx], 10);
    rest = base.slice(m.index + m[0].length);
    return true;
  };
  const found = grab(/s(\d{1,2})\s*[ ._-]?\s*e(\d{1,3})/i, 1, 2)
    || grab(/(?:^|[^\d])(\d{1,2})x(\d{1,3})(?!\d)/i, 1, 2)
    || grab(/temporada\s*(\d{1,2}).{0,20}?(?:cap[ií]tulo|cap|episodio|ep)\.?\s*(\d{1,3})/i, 1, 2)
    || grab(/(?:cap[ií]tulo|cap|episodio|episode|ep)\.?\s*[-_#]?\s*(\d{1,3})/i, 0, 1)
    || grab(/(?:^|[\s._\-\[(])e(\d{1,3})(?![\d\w])/i, 0, 1)
    || grab(/^\s*(\d{1,3})\s*[-_. ]\s*(?=\D)/, 0, 1);
  if (season === null) {
    for (let i = folders.length - 1; i >= 0; i--) {
      const s = seasonFromFolder(folders[i]);
      if (s !== null) { season = s; break; }
    }
  }
  let title = '';
  if (found) {
    title = rest.replace(/^[\s._\-:]+/, '');
    if (title.indexOf(' ') < 0) title = title.replace(/[._]+/g, ' ');
    const t = title.match(TAGS);
    if (t) title = title.slice(0, t.index);
    title = title.replace(/[\s\-\[(]+$/g, '').trim();
    if (!/[a-zA-ZÀ-ÿ]{2,}/.test(title)) title = '';
  }
  return { season, number: found ? number : null, title };
}

// ---------- escaneo del disco ----------
const POSTER_NAMES = ['poster', 'folder', 'cover'];
const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp'];
const SKIP_DIRS = /^(extras?|featurettes?|sample|samples|subs?|subtitles?|trailers?|\.@__thumb|@eadir|\$recycle\.bin|system volume information)$/i;

async function walk(dir, depth, out) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) {
    log.warn('No se pudo leer la carpeta "' + dir + '": ' + e.code);
    return;
  }
  const exts = settings.get().extensions;
  for (const en of entries) {
    const p = path.join(dir, en.name);
    if (en.isDirectory()) {
      if (depth < 6 && !SKIP_DIRS.test(en.name) && en.name[0] !== '.') await walk(p, depth + 1, out);
    } else if (en.isFile() || en.isSymbolicLink()) {
      const ext = path.extname(en.name).slice(1).toLowerCase();
      if (exts.indexOf(ext) >= 0) {
        try {
          const st = await fs.promises.stat(p);
          if (/sample/i.test(en.name) && st.size < 60 * 1024 * 1024) continue;
          out.push({ abs: p, size: st.size, mtime: st.mtimeMs, name: en.name, ext });
        } catch (e) { /* archivo desaparecio */ }
      }
    }
  }
}

async function findPoster(dir) {
  try {
    const names = await fs.promises.readdir(dir);
    for (const base of POSTER_NAMES) {
      for (const n of names) {
        const m = n.match(/^(.*)\.([a-z0-9]+)$/i);
        if (m && m[1].toLowerCase() === base && IMG_EXT.indexOf(m[2].toLowerCase()) >= 0) return path.join(dir, n);
      }
    }
  } catch (e) { /* sin acceso */ }
  return null;
}

async function findSiblingPoster(file) {
  const dir = path.dirname(file);
  const base = stripExt(path.basename(file)).toLowerCase();
  try {
    for (const n of await fs.promises.readdir(dir)) {
      const m = n.match(/^(.*)\.([a-z0-9]+)$/i);
      if (!m || IMG_EXT.indexOf(m[2].toLowerCase()) < 0) continue;
      const b = m[1].toLowerCase();
      if (b === base || b === base + '-poster' || b === base + '.poster') return path.join(dir, n);
    }
  } catch (e) { /* ignorar */ }
  return null;
}

function relOf(root, abs) { return path.relative(root.path, abs).split(path.sep).join('/'); }

function makeEpisode(root, seriesId, f, parsed, defaultTitle) {
  const rel = relOf(root, f.abs);
  return {
    id: hid('e|' + root.name + '|' + rel),
    seriesId,
    season: parsed.season,
    number: parsed.number,
    title: parsed.title || defaultTitle || '',
    file: f.abs,
    ext: f.ext,
    size: f.size,
    mtime: f.mtime,
    name: f.name
  };
}

async function buildFromRoot(root, items) {
  let entries;
  try { entries = await fs.promises.readdir(root.path, { withFileTypes: true }); } catch (e) {
    log.warn('Carpeta no disponible: ' + root.path + ' (' + e.code + ')');
    root.available = false;
    return;
  }
  root.available = true;
  const exts = settings.get().extensions;
  // Archivos sueltos en la raiz = peliculas
  for (const en of entries) {
    if (!en.isFile()) continue;
    const ext = path.extname(en.name).slice(1).toLowerCase();
    if (exts.indexOf(ext) < 0) continue;
    const abs = path.join(root.path, en.name);
    let st;
    try { st = await fs.promises.stat(abs); } catch (e) { continue; }
    const f = { abs, size: st.size, mtime: st.mtimeMs, name: en.name, ext };
    const ct = cleanTitle(stripExt(en.name));
    const sid = hid('s|' + root.name + '|' + relOf(root, abs));
    const ep = makeEpisode(root, sid, f, { season: 1, number: 1, title: '' }, ct.title);
    items.push({ id: sid, title: ct.title, year: ct.year, kind: 'movie', root: root.name, dir: root.path, posterFile: await findSiblingPoster(abs), episodes: [ep], added: st.mtimeMs });
  }
  // Carpetas
  for (const en of entries) {
    if (!en.isDirectory() || SKIP_DIRS.test(en.name) || en.name[0] === '.') continue;
    const dir = path.join(root.path, en.name);
    const vids = [];
    await walk(dir, 0, vids);
    if (!vids.length) continue;
    vids.sort((a, b) => natural(a.abs, b.abs));
    const dirRel = relOf(root, dir);
    const sid = hid('s|' + root.name + '|' + dirRel);
    const poster = await findPoster(dir);
    const ct = cleanTitle(en.name);

    const asMovie = root.kind === 'movies' ? 'each' : (root.kind === 'series' ? null : (vids.length === 1 && parseEpisode(vids[0].name, []).number === null ? 'one' : null));
    if (asMovie === 'one') {
      const ep = makeEpisode(root, sid, vids[0], { season: 1, number: 1, title: '' }, ct.title);
      items.push({ id: sid, title: ct.title, year: ct.year, kind: 'movie', root: root.name, dir, posterFile: poster, episodes: [ep], added: vids[0].mtime });
      continue;
    }
    if (asMovie === 'each') {
      for (const f of vids) {
        const t = cleanTitle(stripExt(f.name));
        const msid = vids.length === 1 ? sid : hid('s|' + root.name + '|' + relOf(root, f.abs));
        const ep = makeEpisode(root, msid, f, { season: 1, number: 1, title: '' }, t.title);
        items.push({ id: msid, title: vids.length === 1 ? ct.title : t.title, year: vids.length === 1 ? ct.year : t.year, kind: 'movie', root: root.name, dir, posterFile: poster || await findSiblingPoster(f.abs), episodes: [ep], added: f.mtime });
      }
      continue;
    }
    // Serie
    const eps = [];
    const unnumbered = [];
    for (const f of vids) {
      const folders = path.relative(dir, path.dirname(f.abs)).split(path.sep).filter(Boolean);
      const parsed = parseEpisode(f.name, folders);
      const ep = makeEpisode(root, sid, f, parsed, '');
      if (ep.season === null) ep.season = 1;
      if (parsed.number === null) unnumbered.push(ep); else eps.push(ep);
    }
    // Sin numero: orden alfabetico natural, continuando la numeracion de su temporada
    const maxBy = {};
    eps.forEach((e) => { maxBy[e.season] = Math.max(maxBy[e.season] || 0, e.number); });
    unnumbered.sort((a, b) => natural(a.name, b.name));
    unnumbered.forEach((e) => {
      maxBy[e.season] = (maxBy[e.season] || 0) + 1;
      e.number = maxBy[e.season];
      e.title = e.title || cleanTitle(stripExt(e.name)).title;
    });
    const all = eps.concat(unnumbered);
    all.sort((a, b) => (a.season - b.season) || (a.number - b.number) || natural(a.name, b.name));
    items.push({ id: sid, title: ct.title, year: ct.year, kind: 'series', root: root.name, dir, posterFile: poster, episodes: all, added: Math.max.apply(null, vids.map((v) => v.mtime)) });
  }
}

function uniqueRoots() {
  const used = {};
  return settings.get().libraries.map((l) => {
    const name = l.name || path.basename(l.path) || l.path;
    let n = name, i = 2;
    while (used[n]) n = name + '~' + (i++);
    used[n] = true;
    return { name: n, path: l.path, kind: l.kind || 'auto', available: false };
  });
}

async function scan(reason) {
  if (state.scanning) { rescanQueued = true; return; }
  state.scanning = true;
  const t0 = Date.now();
  try {
    const roots = uniqueRoots();
    const items = [];
    for (const r of roots) {
      try { await buildFromRoot(r, items); } catch (e) { log.error('Error escaneando "' + r.path + '": ' + e.stack); }
    }
    const series = new Map();
    const episodes = new Map();
    for (const it of items) {
      if (series.has(it.id)) continue; // evita IDs duplicados
      series.set(it.id, it);
      it.episodes.forEach((e) => { episodes.set(e.id, e); });
    }
    // conserva episodios virtuales (diagnostico)
    state.episodes.forEach((e, id) => { if (e.virtual) episodes.set(id, e); });
    state.series = series;
    state.episodes = episodes;
    state.roots = roots;
    state.lastScan = Date.now();
    state.version++;
    let epCount = 0; series.forEach((s) => { epCount += s.episodes.length; });
    log.info('Biblioteca (' + (reason || 'manual') + '): ' + series.size + ' titulos, ' + epCount + ' capitulos, ' + (Date.now() - t0) + ' ms. ' +
      roots.map((r) => r.name + (r.available ? '' : ' [NO DISPONIBLE]')).join(', '));
    listeners.forEach((fn) => { try { fn(); } catch (e) { /* ignorar */ } });
  } finally {
    state.scanning = false;
    if (rescanQueued) { rescanQueued = false; setTimeout(() => scan('cola'), 500); }
  }
}

function scheduleScan(reason) {
  clearTimeout(rescanTimer);
  rescanTimer = setTimeout(() => scan(reason), 3000);
}

async function startWatching() {
  stopWatching();
  const s = settings.get();
  const avail = [];
  for (const l of s.libraries) { try { if ((await fs.promises.stat(l.path)).isDirectory()) avail.push(l.path); } catch (e) { /* no disponible */ } }
  if (s.autoScan && avail.length) {
    try {
      const exts = s.extensions;
      watcher = chokidar.watch(avail, {
        ignoreInitial: true, depth: 6, persistent: true,
        awaitWriteFinish: { stabilityThreshold: 2500, pollInterval: 500 },
        ignored: (p, stats) => {
          if (stats && stats.isFile()) return exts.indexOf(path.extname(p).slice(1).toLowerCase()) < 0 && !/\.(jpe?g|png|srt|vtt|ass|ssa)$/i.test(p);
          return false;
        }
      });
      watcher.on('all', (ev) => { if (/add|unlink|addDir|unlinkDir|change/.test(ev)) scheduleScan('cambio en disco'); });
      watcher.on('error', (e) => log.warn('Vigilancia de carpetas: ' + e.message));
    } catch (e) { log.warn('No se pudo vigilar las carpetas: ' + e.message); }
  }
  // comprobacion periodica de disponibilidad (discos que se conectan / desconectan)
  availTimer = setInterval(async () => {
    let changed = false;
    for (const r of state.roots) {
      let ok = false;
      try { ok = (await fs.promises.stat(r.path)).isDirectory(); } catch (e) { /* no */ }
      if (ok !== r.available) changed = true;
    }
    if (changed) { log.info('Cambio en la disponibilidad de carpetas; reescaneando'); await scan('disponibilidad'); startWatching(); }
  }, 30000);
  availTimer.unref();
}

function stopWatching() {
  if (watcher) { try { watcher.close(); } catch (e) { /* */ } watcher = null; }
  clearInterval(availTimer);
}

// ---------- consultas ----------
function getEpisode(id) { return state.episodes.get(id) || null; }
function getSeries(id) { return state.series.get(id) || null; }

function neighbors(epId) {
  const ep = state.episodes.get(epId);
  if (!ep) return {};
  const s = state.series.get(ep.seriesId);
  if (!s) return {};
  const i = s.episodes.findIndex((e) => e.id === epId);
  return { prev: i > 0 ? s.episodes[i - 1] : null, next: i >= 0 && i < s.episodes.length - 1 ? s.episodes[i + 1] : null, series: s, index: i };
}

function cachedDuration(ep) {
  const it = ff.probeCache.data.items[ep.file + '|' + ep.size + '|' + Math.floor(ep.mtime || 0)];
  return it ? it.duration : 0;
}

function epLabel(s, ep) {
  if (s.kind === 'movie') return s.title;
  return 'T' + ep.season + ':E' + ep.number;
}

function viewEpisode(ep) {
  return {
    id: ep.id, season: ep.season, number: ep.number,
    title: ep.title || ('Capítulo ' + ep.number),
    thumb: '/api/thumb/' + ep.id,
    duration: cachedDuration(ep) || 0,
    ext: ep.ext
  };
}

function viewSeries(s, full) {
  const m = meta.data.series[s.id] || {};
  const v = {
    id: s.id, title: m.title || s.title, year: s.year || m.year || null, kind: s.kind,
    cover: '/api/cover/' + s.id, added: s.added,
    episodeCount: s.episodes.length,
    seasonCount: s.kind === 'movie' ? 0 : new Set(s.episodes.map((e) => e.season)).size,
    overview: m.overview || '', rating: m.rating || null,
    firstEpisodeId: s.episodes.length ? s.episodes[0].id : null
  };
  if (full) {
    const seasons = {};
    s.episodes.forEach((e) => { (seasons[e.season] = seasons[e.season] || []).push(viewEpisode(e)); });
    v.seasons = Object.keys(seasons).map((n) => ({ number: parseInt(n, 10), episodes: seasons[n] })).sort((a, b) => a.number - b.number);
  }
  return v;
}

function listView() {
  const out = [];
  state.series.forEach((s) => out.push(viewSeries(s, false)));
  return out;
}

function rootsView() {
  return state.roots.map((r) => ({ name: r.name, path: r.path, kind: r.kind, available: r.available }));
}

// ---------- portadas y miniaturas ----------
function limiter(n) {
  let active = 0;
  const q = [];
  const next = () => {
    if (active >= n || !q.length) return;
    active++;
    const t = q.shift();
    t.fn().then(t.res, t.rej).then(() => { active--; next(); });
  };
  return (fn) => new Promise((res, rej) => { q.push({ fn, res, rej }); next(); });
}
const imgQueue = limiter(2);
const failedImg = new Map();

function colorFor(str) {
  const h = parseInt(hid(str).slice(0, 6), 16) % 360;
  return [h, (h + 40) % 360];
}

function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function placeholderSvg(title, id, wide) {
  const c = colorFor(id || title);
  const words = String(title || '?').split(/[\s._-]+/).filter(Boolean);
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
  const w = wide ? 480 : 300, h = wide ? 270 : 450;
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(' + c[0] + ',55%,32%)"/><stop offset="1" stop-color="hsl(' + c[1] + ',60%,14%)"/></linearGradient></defs>' +
    '<rect width="100%" height="100%" fill="url(#g)"/>' +
    '<text x="50%" y="' + (wide ? '56%' : '48%') + '" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="bold" font-size="' + (wide ? 90 : 110) + '" fill="rgba(255,255,255,0.88)">' + esc(initials) + '</text>' +
    (wide ? '' : '<text x="50%" y="62%" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="22" fill="rgba(255,255,255,0.7)">' + esc(String(title).slice(0, 26)) + '</text>') +
    '</svg>';
}

function exists(f) { try { const st = fs.statSync(f); return st.isFile() && st.size > 0; } catch (e) { return false; } }

async function extractFrame(ep, out, width) {
  const p = await ff.probe(ep.file, ep.size, ep.mtime);
  let t = 5;
  if (p.ok && p.duration > 0) t = p.duration < 40 ? p.duration / 2 : Math.min(p.duration * 0.12, 180);
  const tmp = out + '.tmp.jpg';
  for (const ss of [t, 1, 0]) {
    const r = await ff.run(ff.status.ffmpeg, ['-hide_banner', '-v', 'error', '-ss', String(ss), '-i', ep.file, '-frames:v', '1', '-vf', 'scale=' + width + ':-2', '-q:v', '4', '-y', tmp], { timeout: 40000 });
    if (r.code === 0 && exists(tmp)) { try { fs.renameSync(tmp, out); } catch (e) { return false; } return true; }
  }
  try { fs.unlinkSync(tmp); } catch (e) { /* */ }
  return false;
}

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
function mimeOf(f) { return MIME[path.extname(f).slice(1).toLowerCase()] || 'application/octet-stream'; }

async function getCover(id) {
  const s = state.series.get(id);
  if (!s) return null;
  if (s.posterFile && exists(s.posterFile)) return { file: s.posterFile, mime: mimeOf(s.posterFile) };
  const tm = path.join(paths.TMDB_DIR, id + '.jpg');
  if (exists(tm)) return { file: tm, mime: 'image/jpeg' };
  const cf = path.join(paths.COVER_DIR, id + '.jpg');
  if (exists(cf)) return { file: cf, mime: 'image/jpeg' };
  if (!failedImg.get('c' + id) && ff.status.ready && s.episodes.length) {
    const ok = await imgQueue(() => extractFrame(s.episodes[0], cf, 480));
    if (ok) return { file: cf, mime: 'image/jpeg' };
    failedImg.set('c' + id, Date.now());
  }
  return { svg: placeholderSvg(s.title, id, false) };
}

async function getThumb(epId) {
  const ep = state.episodes.get(epId);
  if (!ep) return null;
  const tf = path.join(paths.THUMB_DIR, epId + '.jpg');
  if (exists(tf)) return { file: tf, mime: 'image/jpeg' };
  const s = state.series.get(ep.seriesId);
  if (!failedImg.get('t' + epId) && ff.status.ready) {
    const ok = await imgQueue(() => extractFrame(ep, tf, 480));
    if (ok) return { file: tf, mime: 'image/jpeg' };
    failedImg.set('t' + epId, Date.now());
  }
  return { svg: placeholderSvg(ep.title || (s && s.title) || '?', epId, true) };
}

function registerVirtual(ep) { ep.virtual = true; state.episodes.set(ep.id, ep); }

async function init() {
  await scan('inicio');
  await startWatching();
}

async function applySettingsChange() {
  await scan('ajustes');
  await startWatching();
}

function clearImageCache() {
  let n = 0;
  for (const d of [paths.THUMB_DIR, paths.COVER_DIR]) {
    try { for (const f of fs.readdirSync(d)) { fs.unlinkSync(path.join(d, f)); n++; } } catch (e) { /* */ }
  }
  failedImg.clear();
  return n;
}

module.exports = {
  state, init, scan, scheduleScan, onChange, getEpisode, getSeries, neighbors, viewSeries, viewEpisode, listView, rootsView,
  getCover, getThumb, epLabel, cachedDuration, registerVirtual, applySettingsChange, stopWatching, meta, clearImageCache,
  cleanTitle, parseEpisode, hid, placeholderSvg
};
